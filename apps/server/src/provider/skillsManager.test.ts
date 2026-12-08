// FILE: skillsManager.test.ts
// Purpose: Verifies the guarded read/write/create/delete/copy/import filesystem
//          operations of the skill manager against real temporary directories.
// Layer: Provider filesystem helper tests
// Depends on: skillsManager, temporary directory fixtures, and mkfifo for the
//             special-file check.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as nodePath from "node:path";
import { promisify } from "node:util";

import {
  SKILL_FILE_MAX_BYTES,
  SKILL_IMPORT_MAX_BYTES,
  SKILL_IMPORT_MAX_FILES,
  type SkillTarget,
} from "@synara/contracts";
import { afterEach, describe, expect, it } from "vitest";

import {
  copySkill,
  createSkill,
  deleteSkill,
  importSkill,
  readSkill,
  readSkillAtPath,
  SkillOperationError,
  writeSkill,
} from "./skillsManager.ts";
import { requireRegisteredSkillWorkspace } from "./skillsPaths.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

interface Environment {
  readonly root: string;
  readonly baseDir: string;
  readonly homeDir: string;
  readonly cwd: string;
  readonly skillsRoot: string;
  readonly projectSkillsRoot: string;
}

async function makeEnvironment(): Promise<Environment> {
  const root = await fs.mkdtemp(nodePath.join(os.tmpdir(), "synara-skills-manager-"));
  tempDirs.push(root);
  const baseDir = nodePath.join(root, "synara");
  const homeDir = nodePath.join(root, "home");
  const cwd = nodePath.join(root, "project");
  await fs.mkdir(baseDir, { recursive: true });
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(cwd, { recursive: true });
  return {
    root,
    baseDir,
    homeDir,
    cwd,
    skillsRoot: nodePath.join(baseDir, "skills"),
    projectSkillsRoot: nodePath.join(cwd, ".synara", "skills"),
  };
}

const SKILL_MARKDOWN = "---\nname: alpha\ndescription: Alpha skill\n---\n\nBody text.\n";

async function writeSkillFixture(
  directory: string,
  markdown: string = SKILL_MARKDOWN,
  files: Readonly<Record<string, string>> = {},
): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(nodePath.join(directory, "SKILL.md"), markdown);
  await Promise.all(
    Object.entries(files).map(async ([relativePath, contents]) => {
      const filePath = nodePath.join(directory, relativePath);
      await fs.mkdir(nodePath.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, contents);
    }),
  );
}

async function expectSkillError(
  promise: Promise<unknown>,
  code: SkillOperationError["code"],
): Promise<SkillOperationError> {
  try {
    await promise;
  } catch (cause) {
    expect(cause).toBeInstanceOf(SkillOperationError);
    const error = cause as SkillOperationError;
    expect({ name: error.name, code: error.code }).toEqual({ name: "SkillOperationError", code });
    return error;
  }
  throw new Error(`Expected SkillOperationError with code ${code}`);
}

function globalTarget(relativePath: string): SkillTarget {
  return { scope: "global", relativePath };
}

function versionOf(contents: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(contents).digest("hex")}`;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe("project skill authority", () => {
  const directoryLink = process.platform === "win32" ? "junction" : "dir";

  it("matches the registered real workspace and rejects other directories", async () => {
    const env = await makeEnvironment();
    const alias = nodePath.join(env.root, "project-alias");
    const unrelated = nodePath.join(env.root, "another-folder");
    await fs.mkdir(unrelated);
    await fs.symlink(env.cwd, alias, directoryLink);
    await expect(requireRegisteredSkillWorkspace(alias, [env.cwd])).resolves.toBe(
      await fs.realpath(env.cwd),
    );
    await expectSkillError(requireRegisteredSkillWorkspace(unrelated, [env.cwd]), "FORBIDDEN");
  });

  it("does not create a project skill through a redirected .synara directory", async () => {
    const env = await makeEnvironment();
    const outside = nodePath.join(env.root, "different-folder");
    await fs.mkdir(outside);
    await fs.symlink(outside, nodePath.join(env.cwd, ".synara"), directoryLink);
    await expectSkillError(
      createSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        cwd: env.cwd,
        target: { scope: "project", relativePath: "alpha" },
        contents: SKILL_MARKDOWN,
      }),
      "FORBIDDEN",
    );
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("does not write a skill through a redirected project skills root", async () => {
    const env = await makeEnvironment();
    const outside = nodePath.join(env.root, "different-skills");
    const skill = nodePath.join(outside, "alpha");
    await writeSkillFixture(skill);
    await fs.mkdir(nodePath.dirname(env.projectSkillsRoot));
    await fs.symlink(outside, env.projectSkillsRoot, directoryLink);
    await expectSkillError(
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        cwd: env.cwd,
        target: { scope: "project", relativePath: "alpha" },
        contents: SKILL_MARKDOWN.replace("Body text.", "New body."),
      }),
      "FORBIDDEN",
    );
    expect(await fs.readFile(nodePath.join(skill, "SKILL.md"), "utf8")).toBe(SKILL_MARKDOWN);
  });
});

it("commits exactly one of two concurrent edits against the same skill version", async () => {
  const env = await makeEnvironment();
  const directory = nodePath.join(env.skillsRoot, "alpha");
  await writeSkillFixture(directory);
  const versions = ["First change.", "Second change."].map((body) =>
    SKILL_MARKDOWN.replace("Body text.", body),
  );
  const results = await Promise.allSettled(
    versions.map((contents) =>
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        contents,
        expectedVersion: versionOf(SKILL_MARKDOWN),
      }),
    ),
  );
  expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
  const stored = await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8");
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") expect(stored).toBe(versions[index]);
    else expect(result.reason).toMatchObject({ code: "CONFLICT" });
  }
});

describe("readSkill", () => {
  it("reads a global skill and reports its version and link state", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);

    const result = await readSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      target: globalTarget("alpha"),
    });

    const realDirectory = await fs.realpath(directory);
    expect(result.directory).toBe(realDirectory);
    expect(result.path).toBe(nodePath.join(realDirectory, "SKILL.md"));
    expect(result.realPath).toBe(nodePath.join(realDirectory, "SKILL.md"));
    expect(result.contents).toBe(SKILL_MARKDOWN);
    expect(result.version).toBe(versionOf(SKILL_MARKDOWN));
    expect(result.sizeBytes).toBe(Buffer.byteLength(SKILL_MARKDOWN, "utf8"));
    expect(result.link).toBe("real");
    expect(result.writable).toBe(true);
    expect(typeof result.modifiedAt).toBe("string");
  });

  it("reads a project skill from the workspace skills folder", async () => {
    const env = await makeEnvironment();
    await writeSkillFixture(nodePath.join(env.projectSkillsRoot, "alpha"));

    const result = await readSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      cwd: env.cwd,
      target: { scope: "project", relativePath: "alpha" },
    });
    expect(result.contents).toBe(SKILL_MARKDOWN);
    expect(result.directory).toBe(await fs.realpath(nodePath.join(env.projectSkillsRoot, "alpha")));
  });

  it("follows a symlinked skill folder that stays inside the root", async () => {
    const env = await makeEnvironment();
    await writeSkillFixture(nodePath.join(env.skillsRoot, "real-alpha"));
    await fs.symlink(
      nodePath.join(env.skillsRoot, "real-alpha"),
      nodePath.join(env.skillsRoot, "alpha"),
      "dir",
    );

    const result = await readSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      target: globalTarget("alpha"),
    });
    expect(result.contents).toBe(SKILL_MARKDOWN);
    expect(result.link).toBe("symlink");
    expect(result.writable).toBe(false);
  });

  it("refuses a symlinked skill folder that escapes the root", async () => {
    const env = await makeEnvironment();
    const outside = nodePath.join(env.root, "outside-alpha");
    await writeSkillFixture(outside);
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.skillsRoot, "alpha"), "dir");

    await expectSkillError(
      readSkill({ baseDir: env.baseDir, homeDir: env.homeDir, target: globalTarget("alpha") }),
      "FORBIDDEN",
    );
  });

  it("refuses a symlinked SKILL.md that escapes the root", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await fs.mkdir(directory, { recursive: true });
    const outsideFile = nodePath.join(env.root, "outside-SKILL.md");
    await fs.writeFile(outsideFile, SKILL_MARKDOWN);
    await fs.symlink(outsideFile, nodePath.join(directory, "SKILL.md"), "file");

    await expectSkillError(
      readSkill({ baseDir: env.baseDir, homeDir: env.homeDir, target: globalTarget("alpha") }),
      "FORBIDDEN",
    );
  });

  it("reports a broken symlinked skill folder as missing", async () => {
    const env = await makeEnvironment();
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(
      nodePath.join(env.root, "missing-target"),
      nodePath.join(env.skillsRoot, "alpha"),
      "dir",
    );

    await expectSkillError(
      readSkill({ baseDir: env.baseDir, homeDir: env.homeDir, target: globalTarget("alpha") }),
      "NOT_FOUND",
    );
  });

  it("reports a missing skill folder or file", async () => {
    const env = await makeEnvironment();
    await expectSkillError(
      readSkill({ baseDir: env.baseDir, homeDir: env.homeDir, target: globalTarget("alpha") }),
      "NOT_FOUND",
    );

    await fs.mkdir(nodePath.join(env.skillsRoot, "alpha"), { recursive: true });
    await expectSkillError(
      readSkill({ baseDir: env.baseDir, homeDir: env.homeDir, target: globalTarget("alpha") }),
      "NOT_FOUND",
    );
  });

  it("rejects traversal and absolute targets", async () => {
    const env = await makeEnvironment();
    for (const relativePath of ["../escape", "team/../../escape", "/etc/skills"]) {
      await expectSkillError(
        readSkill({
          baseDir: env.baseDir,
          homeDir: env.homeDir,
          target: globalTarget(relativePath),
        }),
        "INVALID",
      );
    }
  });

  it("reports an oversized SKILL.md", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(
      nodePath.join(directory, "SKILL.md"),
      Buffer.alloc(SKILL_FILE_MAX_BYTES + 1),
    );

    await expectSkillError(
      readSkill({ baseDir: env.baseDir, homeDir: env.homeDir, target: globalTarget("alpha") }),
      "TOO_LARGE",
    );
  });

  it("cannot reach a provider-native skill folder", async () => {
    const env = await makeEnvironment();
    const providerDirectory = nodePath.join(env.homeDir, ".claude", "skills", "provider-skill");
    await writeSkillFixture(providerDirectory);
    const providerFile = nodePath.join(providerDirectory, "SKILL.md");

    for (const relativePath of [
      "../.claude/skills/provider-skill",
      "..\\..\\home\\.claude\\skills\\provider-skill",
    ]) {
      await expectSkillError(
        readSkill({
          baseDir: env.baseDir,
          homeDir: env.homeDir,
          target: globalTarget(relativePath),
        }),
        "INVALID",
      );
    }
    expect(await fs.readFile(providerFile, "utf8")).toBe(SKILL_MARKDOWN);
  });
});

describe("writeSkill", () => {
  it("saves a version-checked skill and reports the new version", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    let changes = 0;

    const result = await writeSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      target: globalTarget("alpha"),
      contents: SKILL_MARKDOWN.replace("Body text.", "New body."),
      expectedVersion: versionOf(SKILL_MARKDOWN),
      onChanged: () => {
        changes += 1;
      },
    });

    expect(changes).toBe(1);
    expect(result.version).toBe(versionOf(SKILL_MARKDOWN.replace("Body text.", "New body.")));
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toBe(
      SKILL_MARKDOWN.replace("Body text.", "New body."),
    );
  });

  it("rejects a stale expectedVersion without partial writes", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);

    await expectSkillError(
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        contents: "replaced",
        expectedVersion: "sha256:0000",
      }),
      "CONFLICT",
    );
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toBe(SKILL_MARKDOWN);
    const entries = await fs.readdir(directory);
    expect(entries.filter((entry) => entry.endsWith(".tmp"))).toHaveLength(0);
  });

  it("refuses to write through a symlinked skill folder", async () => {
    const env = await makeEnvironment();
    await writeSkillFixture(nodePath.join(env.skillsRoot, "real-alpha"));
    await fs.symlink(
      nodePath.join(env.skillsRoot, "real-alpha"),
      nodePath.join(env.skillsRoot, "alpha"),
      "dir",
    );

    await expectSkillError(
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        contents: "replaced",
      }),
      "FORBIDDEN",
    );
    expect(await fs.readFile(nodePath.join(env.skillsRoot, "real-alpha", "SKILL.md"), "utf8")).toBe(
      SKILL_MARKDOWN,
    );
  });

  it("refuses a symlinked SKILL.md without touching its target", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await fs.mkdir(directory, { recursive: true });
    const outsideFile = nodePath.join(env.root, "outside-SKILL.md");
    await fs.writeFile(outsideFile, "outside");
    await fs.symlink(outsideFile, nodePath.join(directory, "SKILL.md"), "file");

    await expectSkillError(
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        contents: "replaced",
      }),
      "FORBIDDEN",
    );
    expect(await fs.readFile(outsideFile, "utf8")).toBe("outside");
  });

  it("refuses a symlinked parent below the root", async () => {
    const env = await makeEnvironment();
    const outside = nodePath.join(env.root, "outside-team");
    await writeSkillFixture(nodePath.join(outside, "alpha"));
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.skillsRoot, "team"), "dir");

    await expectSkillError(
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("team/alpha"),
        contents: "replaced",
      }),
      "FORBIDDEN",
    );
    expect(await fs.readFile(nodePath.join(outside, "alpha", "SKILL.md"), "utf8")).toBe(
      SKILL_MARKDOWN,
    );
  });

  it("reports a missing skill and oversized contents", async () => {
    const env = await makeEnvironment();
    await expectSkillError(
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        contents: "body",
      }),
      "NOT_FOUND",
    );

    await writeSkillFixture(nodePath.join(env.skillsRoot, "alpha"));
    await expectSkillError(
      writeSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        contents: "a".repeat(SKILL_FILE_MAX_BYTES + 1),
      }),
      "TOO_LARGE",
    );
  });
});

describe("createSkill", () => {
  it("creates a new skill folder and SKILL.md", async () => {
    const env = await makeEnvironment();
    let changes = 0;

    const result = await createSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      target: globalTarget("team/alpha"),
      contents: SKILL_MARKDOWN,
      onChanged: () => {
        changes += 1;
      },
    });

    expect(changes).toBe(1);
    expect(result.directory).toBe(
      await fs.realpath(nodePath.join(env.skillsRoot, "team", "alpha")),
    );
    expect(result.version).toBe(versionOf(SKILL_MARKDOWN));
    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
  });

  it("refuses an existing skill folder", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);

    await expectSkillError(
      createSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        contents: "replaced",
      }),
      "CONFLICT",
    );
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toBe(SKILL_MARKDOWN);
  });

  it("refuses to create through a symlinked parent without writing outside", async () => {
    const env = await makeEnvironment();
    const outside = nodePath.join(env.root, "outside-team");
    await fs.mkdir(outside, { recursive: true });
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.skillsRoot, "team"), "dir");

    await expectSkillError(
      createSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("team/alpha"),
        contents: SKILL_MARKDOWN,
      }),
      "FORBIDDEN",
    );
    expect(await fs.readdir(outside)).toHaveLength(0);
  });
});

describe("deleteSkill", () => {
  it("moves the skill folder into the trash and writes a manifest", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory, SKILL_MARKDOWN, { "notes.md": "notes" });
    let changes = 0;

    const result = await deleteSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      target: globalTarget("alpha"),
      expectedVersion: versionOf(SKILL_MARKDOWN),
      onChanged: () => {
        changes += 1;
      },
    });

    expect(changes).toBe(1);
    const trashedPath = await fs.realpath(result.trashedPath);
    const trashRoot = await fs.realpath(nodePath.join(env.baseDir, "trash", "skills"));
    expect(nodePath.dirname(trashedPath)).toBe(trashRoot);
    expect(await fs.readdir(trashedPath)).toEqual(
      expect.arrayContaining(["alpha", "manifest.json"]),
    );

    const manifest = JSON.parse(
      await fs.readFile(nodePath.join(trashedPath, "manifest.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      scope: "global",
      relativePath: "alpha",
      version: versionOf(SKILL_MARKDOWN),
    });
    expect(Number.isNaN(Date.parse(String(manifest.deletedAt)))).toBe(false);

    expect(await fs.readFile(nodePath.join(trashedPath, "alpha", "SKILL.md"), "utf8")).toBe(
      SKILL_MARKDOWN,
    );
    await expect(fs.lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("moves only a symlink and keeps its target", async () => {
    const env = await makeEnvironment();
    const outside = nodePath.join(env.root, "outside-alpha");
    await writeSkillFixture(outside, SKILL_MARKDOWN, { "notes.md": "notes" });
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.skillsRoot, "alpha"), "dir");

    const result = await deleteSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      target: globalTarget("alpha"),
    });

    const trashedLink = nodePath.join(result.trashedPath, "alpha");
    expect((await fs.lstat(trashedLink)).isSymbolicLink()).toBe(true);
    await expect(fs.lstat(outside)).resolves.toBeDefined();
    expect(await fs.readFile(nodePath.join(outside, "notes.md"), "utf8")).toBe("notes");
  });

  it("moves a broken symlink into the trash without touching anything else", async () => {
    const env = await makeEnvironment();
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(
      nodePath.join(env.root, "missing-target"),
      nodePath.join(env.skillsRoot, "alpha"),
      "dir",
    );

    const result = await deleteSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      target: globalTarget("alpha"),
    });
    expect((await fs.lstat(nodePath.join(result.trashedPath, "alpha"))).isSymbolicLink()).toBe(
      true,
    );
    await expect(fs.lstat(nodePath.join(env.skillsRoot, "alpha"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects a stale expectedVersion and keeps the folder", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);

    await expectSkillError(
      deleteSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
        expectedVersion: "sha256:0000",
      }),
      "CONFLICT",
    );
    await expect(fs.lstat(directory)).resolves.toBeDefined();
  });

  it("uses the project trash for project scope", async () => {
    const env = await makeEnvironment();
    await writeSkillFixture(nodePath.join(env.projectSkillsRoot, "alpha"));

    const result = await deleteSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      cwd: env.cwd,
      target: { scope: "project", relativePath: "alpha" },
    });

    expect(nodePath.dirname(await fs.realpath(result.trashedPath))).toBe(
      await fs.realpath(nodePath.join(env.cwd, ".synara", "trash", "skills")),
    );
  });

  it("refuses to move a skill through a symlinked trash directory", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    const outside = nodePath.join(env.root, "outside-trash");
    await fs.mkdir(outside, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.baseDir, "trash"), "dir");

    await expectSkillError(
      deleteSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("alpha"),
      }),
      "FORBIDDEN",
    );
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toContain("Alpha");
  });

  it("leaves the skill in place when the trash manifest cannot be written", async () => {
    if (process.platform === "win32") return;
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    const trashRoot = nodePath.join(env.baseDir, "trash", "skills");
    await fs.mkdir(trashRoot, { recursive: true });
    await fs.chmod(trashRoot, 0o500);
    try {
      await expectSkillError(
        deleteSkill({
          baseDir: env.baseDir,
          homeDir: env.homeDir,
          target: globalTarget("alpha"),
        }),
        "FORBIDDEN",
      );
      expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toContain("Alpha");
    } finally {
      await fs.chmod(trashRoot, 0o700);
    }
  });

  it("reports a missing skill and refuses the root itself", async () => {
    const env = await makeEnvironment();
    await expectSkillError(
      deleteSkill({ baseDir: env.baseDir, homeDir: env.homeDir, target: globalTarget("alpha") }),
      "NOT_FOUND",
    );
    for (const relativePath of [".", "", ".."]) {
      await expectSkillError(
        deleteSkill({
          baseDir: env.baseDir,
          homeDir: env.homeDir,
          target: globalTarget(relativePath),
        }),
        "INVALID",
      );
    }
  });
});

describe("copySkill", () => {
  it("copies a skill tree and skips hidden and vcs directories", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source, SKILL_MARKDOWN, {
      "notes.md": "notes",
      "reference/deep.md": "deep",
      ".git/config": "git",
      "node_modules/pkg/index.js": "module",
      ".hidden/secret.md": "secret",
      ".env": "SECRET=1",
      ".DS_Store": "store",
    });

    const result = await copySkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      sourcePath: source,
      target: globalTarget("alpha"),
    });

    expect(result.directory).toBe(await fs.realpath(nodePath.join(env.skillsRoot, "alpha")));
    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
    expect(await fs.readFile(nodePath.join(result.directory, "reference", "deep.md"), "utf8")).toBe(
      "deep",
    );
    expect(await fs.readdir(result.directory)).not.toEqual(
      expect.arrayContaining([".git", "node_modules", ".hidden", ".env", ".DS_Store"]),
    );
  });

  it("copies a project-owned skill into the portable library when its project is supplied", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.projectSkillsRoot, "project-alpha");
    await writeSkillFixture(source);

    const result = await copySkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      sourcePath: source,
      sourceCwd: env.cwd,
      target: globalTarget("project-alpha"),
    });

    expect(result.directory).toBe(
      await fs.realpath(nodePath.join(env.skillsRoot, "project-alpha")),
    );
  });

  it("refuses a source outside the home directory", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.root, "external", "alpha");
    await writeSkillFixture(source);

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("alpha"),
      }),
      "FORBIDDEN",
    );
  });

  it("rejects a symlink in the source tree without leaving a partial folder", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source, SKILL_MARKDOWN, { "notes.md": "notes" });
    await fs.symlink(nodePath.join(env.root, "outside.txt"), nodePath.join(source, "linked.md"));

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("alpha"),
      }),
      "INVALID",
    );
    const entries = await fs.readdir(env.skillsRoot);
    expect(entries).not.toContain("alpha");
    expect(entries.filter((entry) => entry.startsWith(".skill-stage-"))).toHaveLength(0);
  });

  it("rejects an oversized SKILL.md", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(
      nodePath.join(source, "SKILL.md"),
      Buffer.alloc(SKILL_FILE_MAX_BYTES + 1, 0x61),
    );

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("alpha"),
      }),
      "TOO_LARGE",
    );
  });

  it("rejects more files than the cap allows", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);
    for (let start = 0; start < SKILL_IMPORT_MAX_FILES; start += 200) {
      await Promise.all(
        Array.from({ length: Math.min(200, SKILL_IMPORT_MAX_FILES - start) }, (_, index) =>
          fs.writeFile(nodePath.join(source, `file-${start + index}.txt`), ""),
        ),
      );
    }

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("alpha"),
      }),
      "TOO_LARGE",
    );
    expect(await fs.readdir(env.skillsRoot)).not.toContain("alpha");
  });

  it("rejects a tree that exceeds the total byte cap", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);
    const bigFile = nodePath.join(source, "big.bin");
    await fs.writeFile(bigFile, "");
    await fs.truncate(bigFile, SKILL_IMPORT_MAX_BYTES + 1);

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("alpha"),
      }),
      "TOO_LARGE",
    );
  });

  it("rejects a case-insensitive name collision", async () => {
    const env = await makeEnvironment();
    await writeSkillFixture(nodePath.join(env.skillsRoot, "MySkill"));
    const source = nodePath.join(env.homeDir, "sources", "myskill");
    await writeSkillFixture(source);

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("myskill"),
        overwrite: true,
      }),
      "CONFLICT",
    );
  });

  it("refuses an existing destination unless overwrite is set, then moves the old copy to trash", async () => {
    const env = await makeEnvironment();
    const destination = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(destination, "old contents");
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("alpha"),
      }),
      "CONFLICT",
    );
    expect(await fs.readFile(nodePath.join(destination, "SKILL.md"), "utf8")).toBe("old contents");

    const result = await copySkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      sourcePath: source,
      target: globalTarget("alpha"),
      overwrite: true,
    });
    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);

    const trashEntries = await fs.readdir(nodePath.join(env.baseDir, "trash", "skills"));
    expect(trashEntries).toHaveLength(1);
    const manifest = JSON.parse(
      await fs.readFile(
        nodePath.join(env.baseDir, "trash", "skills", trashEntries[0]!, "manifest.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    expect(manifest).toMatchObject({ relativePath: "alpha", version: versionOf("old contents") });
  });

  it("rejects an over-deep source tree", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);
    let current = source;
    for (let index = 0; index < 18; index += 1) {
      current = nodePath.join(current, `level-${index}`);
      await fs.mkdir(current);
    }

    await expectSkillError(
      copySkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("alpha"),
      }),
      "TOO_LARGE",
    );
  });
});

describe("importSkill", () => {
  it("imports a folder from outside the home directory and reports skipped entries", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.root, "external", "beta");
    await writeSkillFixture(source, SKILL_MARKDOWN, {
      "notes.md": "notes",
      ".git/config": "git",
    });

    const result = await importSkill({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      sourcePath: source,
      target: globalTarget("beta"),
    });

    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
    expect(await fs.readFile(nodePath.join(result.directory, "notes.md"), "utf8")).toBe("notes");
    expect(result.warnings.some((warning) => warning.includes(".git"))).toBe(true);
  });

  it("leaves no partial destination or staging folder when a copy fails", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.root, "external", "beta");
    await writeSkillFixture(source);
    await fs.symlink(nodePath.join(env.root, "outside.txt"), nodePath.join(source, "linked.md"));

    await expectSkillError(
      importSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("beta"),
      }),
      "INVALID",
    );

    const entries = await fs.readdir(env.skillsRoot);
    expect(entries).not.toContain("beta");
    expect(entries.filter((entry) => entry.startsWith(".skill-stage-"))).toHaveLength(0);
  });

  it("rejects a folder without a regular SKILL.md", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.root, "external", "beta");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(nodePath.join(source, "README.md"), "no skill");

    await expectSkillError(
      importSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("beta"),
      }),
      "INVALID",
    );
  });

  it("rejects a relative source path", async () => {
    const env = await makeEnvironment();
    await expectSkillError(
      importSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: "external/beta",
        target: globalTarget("beta"),
      }),
      "INVALID",
    );
  });

  it("refuses to create a skill without name and description frontmatter", async () => {
    const env = await makeEnvironment();
    await expectSkillError(
      createSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        target: globalTarget("no-frontmatter"),
        contents: "# No frontmatter\n",
      }),
      "INVALID",
    );
  });

  const itPosix = process.platform === "win32" ? it.skip : it;
  itPosix("rejects special files such as a fifo", async () => {
    const env = await makeEnvironment();
    const source = nodePath.join(env.root, "external", "beta");
    await writeSkillFixture(source);
    await execFileAsync("mkfifo", [nodePath.join(source, "pipe")]);

    await expectSkillError(
      importSkill({
        baseDir: env.baseDir,
        homeDir: env.homeDir,
        sourcePath: source,
        target: globalTarget("beta"),
      }),
      "INVALID",
    );
  });
});

describe("readSkillAtPath", () => {
  it("reads a provider skill by absolute path without making it writable", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.homeDir, ".claude", "skills", "gamma");
    await writeSkillFixture(directory);

    const result = await readSkillAtPath({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      path: nodePath.join(directory, "SKILL.md"),
    });

    expect(result.contents).toContain("Alpha skill");
    expect(result.version).toBe(versionOf(SKILL_MARKDOWN));
    expect(result.writable).toBe(false);
  });

  it("rejects a path outside every known skill root", async () => {
    const env = await makeEnvironment();
    const outside = nodePath.join(env.root, "outside", "SKILL.md");
    await fs.mkdir(nodePath.dirname(outside), { recursive: true });
    await fs.writeFile(outside, SKILL_MARKDOWN);

    await expectSkillError(
      readSkillAtPath({ baseDir: env.baseDir, homeDir: env.homeDir, path: outside }),
      "FORBIDDEN",
    );
  });

  it("reads a project skill only when its cwd is supplied", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.projectSkillsRoot, "delta");
    await writeSkillFixture(directory);
    const path = nodePath.join(directory, "SKILL.md");

    await expectSkillError(
      readSkillAtPath({ baseDir: env.baseDir, homeDir: env.homeDir, path }),
      "FORBIDDEN",
    );
    const result = await readSkillAtPath({
      baseDir: env.baseDir,
      homeDir: env.homeDir,
      cwd: env.cwd,
      path,
    });
    expect(result.contents).toContain("Alpha skill");
    expect(result.writable).toBe(true);
  });

  it("rejects a non-markdown file inside a skill root", async () => {
    const env = await makeEnvironment();
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    const notes = nodePath.join(directory, "notes.txt");
    await fs.writeFile(notes, "notes\n");

    await expectSkillError(
      readSkillAtPath({ baseDir: env.baseDir, homeDir: env.homeDir, path: notes }),
      "INVALID",
    );
  });
});
