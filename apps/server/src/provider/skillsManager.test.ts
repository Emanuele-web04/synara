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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createSkill,
  deleteSkill,
  listSkillTrash,
  restoreSkill,
  importSkill,
  readSkillAtPath,
  SkillOperationError,
  writeSkill,
} from "./skillsManager.ts";
import { requireRegisteredSkillWorkspace } from "./skillsPaths.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];
const directoryLink = process.platform === "win32" ? "junction" : "dir";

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

function projectTarget(relativePath: string): SkillTarget {
  return { scope: "project", relativePath };
}

function versionOf(contents: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(contents).digest("hex")}`;
}

type MutationOptions = { expectedVersion?: string; onChanged?: () => void };

const baseOptions = (env: Environment) => ({ baseDir: env.baseDir, homeDir: env.homeDir });

function writeGlobal(
  env: Environment,
  relativePath: string,
  contents: string,
  opts: MutationOptions = {},
) {
  return writeSkill({
    ...baseOptions(env),
    target: globalTarget(relativePath),
    contents,
    ...opts,
  });
}

function createGlobal(
  env: Environment,
  relativePath: string,
  contents: string,
  onChanged?: () => void,
) {
  return createSkill({
    ...baseOptions(env),
    target: globalTarget(relativePath),
    contents,
    ...(onChanged === undefined ? {} : { onChanged }),
  });
}

function deleteGlobal(env: Environment, relativePath: string, opts: MutationOptions = {}) {
  return deleteSkill({ ...baseOptions(env), target: globalTarget(relativePath), ...opts });
}

function importGlobal(
  env: Environment,
  sourcePath: string,
  target: string,
  opts: { overwrite?: boolean } = {},
) {
  return importSkill({ ...baseOptions(env), sourcePath, target: globalTarget(target), ...opts });
}

function readPath(env: Environment, path: string, opts: { cwd?: string } = {}) {
  return readSkillAtPath({ ...baseOptions(env), path, ...opts });
}

let env!: Environment;

beforeEach(async () => {
  env = await makeEnvironment();
});

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe("project skill authority", () => {
  it("matches the registered real workspace and rejects other directories", async () => {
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
    const outside = nodePath.join(env.root, "different-folder");
    await fs.mkdir(outside);
    await fs.symlink(outside, nodePath.join(env.cwd, ".synara"), directoryLink);
    await expectSkillError(
      createSkill({
        ...baseOptions(env),
        cwd: env.cwd,
        target: projectTarget("alpha"),
        contents: SKILL_MARKDOWN,
      }),
      "FORBIDDEN",
    );
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("does not write a skill through a redirected project skills root", async () => {
    const outside = nodePath.join(env.root, "different-skills");
    const skill = nodePath.join(outside, "alpha");
    await writeSkillFixture(skill);
    await fs.mkdir(nodePath.dirname(env.projectSkillsRoot));
    await fs.symlink(outside, env.projectSkillsRoot, directoryLink);
    await expectSkillError(
      writeSkill({
        ...baseOptions(env),
        cwd: env.cwd,
        target: projectTarget("alpha"),
        contents: SKILL_MARKDOWN.replace("Body text.", "New body."),
      }),
      "FORBIDDEN",
    );
    expect(await fs.readFile(nodePath.join(skill, "SKILL.md"), "utf8")).toBe(SKILL_MARKDOWN);
  });
});

it("commits exactly one of two concurrent edits against the same skill version", async () => {
  const directory = nodePath.join(env.skillsRoot, "alpha");
  await writeSkillFixture(directory);
  const versions = ["First change.", "Second change."].map((body) =>
    SKILL_MARKDOWN.replace("Body text.", body),
  );
  const results = await Promise.allSettled(
    versions.map((contents) =>
      writeGlobal(env, "alpha", contents, { expectedVersion: versionOf(SKILL_MARKDOWN) }),
    ),
  );
  expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
  const stored = await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8");
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") expect(stored).toBe(versions[index]);
    else expect(result.reason).toMatchObject({ code: "CONFLICT" });
  }
});

describe("writeSkill", () => {
  it("saves a version-checked skill and reports the new version", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    let changes = 0;
    const next = SKILL_MARKDOWN.replace("Body text.", "New body.");

    const result = await writeGlobal(env, "alpha", next, {
      expectedVersion: versionOf(SKILL_MARKDOWN),
      onChanged: () => {
        changes += 1;
      },
    });

    expect(changes).toBe(1);
    expect(result.version).toBe(versionOf(next));
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toBe(next);
  });

  it("rejects a stale expectedVersion without partial writes", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);

    await expectSkillError(
      writeGlobal(env, "alpha", "replaced", { expectedVersion: "sha256:0000" }),
      "CONFLICT",
    );
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toBe(SKILL_MARKDOWN);
    const entries = await fs.readdir(directory);
    expect(entries.filter((entry) => entry.endsWith(".tmp"))).toHaveLength(0);
  });

  it("refuses to write through a symlinked skill folder", async () => {
    await writeSkillFixture(nodePath.join(env.skillsRoot, "real-alpha"));
    await fs.symlink(
      nodePath.join(env.skillsRoot, "real-alpha"),
      nodePath.join(env.skillsRoot, "alpha"),
      "dir",
    );

    await expectSkillError(writeGlobal(env, "alpha", "replaced"), "FORBIDDEN");
    expect(await fs.readFile(nodePath.join(env.skillsRoot, "real-alpha", "SKILL.md"), "utf8")).toBe(
      SKILL_MARKDOWN,
    );
  });

  it("refuses a symlinked SKILL.md without touching its target", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await fs.mkdir(directory, { recursive: true });
    const outsideFile = nodePath.join(env.root, "outside-SKILL.md");
    await fs.writeFile(outsideFile, "outside");
    await fs.symlink(outsideFile, nodePath.join(directory, "SKILL.md"), "file");

    await expectSkillError(writeGlobal(env, "alpha", "replaced"), "FORBIDDEN");
    expect(await fs.readFile(outsideFile, "utf8")).toBe("outside");
  });

  it("refuses a symlinked parent below the root", async () => {
    const outside = nodePath.join(env.root, "outside-team");
    await writeSkillFixture(nodePath.join(outside, "alpha"));
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.skillsRoot, "team"), "dir");

    await expectSkillError(writeGlobal(env, "team/alpha", "replaced"), "FORBIDDEN");
    expect(await fs.readFile(nodePath.join(outside, "alpha", "SKILL.md"), "utf8")).toBe(
      SKILL_MARKDOWN,
    );
  });

  it("reports a missing skill and oversized contents", async () => {
    await expectSkillError(writeGlobal(env, "alpha", "body"), "NOT_FOUND");

    await writeSkillFixture(nodePath.join(env.skillsRoot, "alpha"));
    await expectSkillError(
      writeGlobal(env, "alpha", "a".repeat(SKILL_FILE_MAX_BYTES + 1)),
      "TOO_LARGE",
    );
  });
});

describe("createSkill", () => {
  it("creates a new skill folder and SKILL.md", async () => {
    let changes = 0;

    const result = await createGlobal(env, "team/alpha", SKILL_MARKDOWN, () => {
      changes += 1;
    });

    expect(changes).toBe(1);
    expect(result.directory).toBe(
      await fs.realpath(nodePath.join(env.skillsRoot, "team", "alpha")),
    );
    expect(result.version).toBe(versionOf(SKILL_MARKDOWN));
    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
  });

  it("refuses an existing skill folder", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);

    await expectSkillError(createGlobal(env, "alpha", "replaced"), "CONFLICT");
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toBe(SKILL_MARKDOWN);
  });

  it("refuses to create through a symlinked parent without writing outside", async () => {
    const outside = nodePath.join(env.root, "outside-team");
    await fs.mkdir(outside, { recursive: true });
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.skillsRoot, "team"), "dir");

    await expectSkillError(createGlobal(env, "team/alpha", SKILL_MARKDOWN), "FORBIDDEN");
    expect(await fs.readdir(outside)).toHaveLength(0);
  });
});

describe("deleteSkill", () => {
  it("moves the skill folder into the trash and writes a manifest", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory, SKILL_MARKDOWN, { "notes.md": "notes" });
    let changes = 0;

    const result = await deleteGlobal(env, "alpha", {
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
    const outside = nodePath.join(env.root, "outside-alpha");
    await writeSkillFixture(outside, SKILL_MARKDOWN, { "notes.md": "notes" });
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.skillsRoot, "alpha"), "dir");

    const result = await deleteGlobal(env, "alpha");

    const trashedLink = nodePath.join(result.trashedPath, "alpha");
    expect((await fs.lstat(trashedLink)).isSymbolicLink()).toBe(true);
    await expect(fs.lstat(outside)).resolves.toBeDefined();
    expect(await fs.readFile(nodePath.join(outside, "notes.md"), "utf8")).toBe("notes");
  });

  it("moves a broken symlink into the trash without touching anything else", async () => {
    await fs.mkdir(env.skillsRoot, { recursive: true });
    await fs.symlink(
      nodePath.join(env.root, "missing-target"),
      nodePath.join(env.skillsRoot, "alpha"),
      "dir",
    );

    const result = await deleteGlobal(env, "alpha");
    expect((await fs.lstat(nodePath.join(result.trashedPath, "alpha"))).isSymbolicLink()).toBe(
      true,
    );
    await expect(fs.lstat(nodePath.join(env.skillsRoot, "alpha"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects a stale expectedVersion and keeps the folder", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);

    await expectSkillError(
      deleteGlobal(env, "alpha", { expectedVersion: "sha256:0000" }),
      "CONFLICT",
    );
    await expect(fs.lstat(directory)).resolves.toBeDefined();
  });

  it("uses the project trash for project scope", async () => {
    await writeSkillFixture(nodePath.join(env.projectSkillsRoot, "alpha"));

    const result = await deleteSkill({
      ...baseOptions(env),
      cwd: env.cwd,
      target: projectTarget("alpha"),
    });

    expect(nodePath.dirname(await fs.realpath(result.trashedPath))).toBe(
      await fs.realpath(nodePath.join(env.cwd, ".synara", "trash", "skills")),
    );
  });

  it("refuses to move a skill through a symlinked trash directory", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    const outside = nodePath.join(env.root, "outside-trash");
    await fs.mkdir(outside, { recursive: true });
    await fs.symlink(outside, nodePath.join(env.baseDir, "trash"), "dir");

    await expectSkillError(deleteGlobal(env, "alpha"), "FORBIDDEN");
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toContain("Alpha");
  });

  it("leaves the skill in place when the trash manifest cannot be written", async () => {
    if (process.platform === "win32") return;
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    const trashRoot = nodePath.join(env.baseDir, "trash", "skills");
    await fs.mkdir(trashRoot, { recursive: true });
    await fs.chmod(trashRoot, 0o500);
    try {
      await expectSkillError(deleteGlobal(env, "alpha"), "FORBIDDEN");
      expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toContain("Alpha");
    } finally {
      await fs.chmod(trashRoot, 0o700);
    }
  });

  it("reports a missing skill and refuses the root itself", async () => {
    await expectSkillError(deleteGlobal(env, "alpha"), "NOT_FOUND");
    for (const relativePath of [".", "", ".."]) {
      await expectSkillError(deleteGlobal(env, relativePath), "INVALID");
    }
  });
});

describe("importSkill", () => {
  it("copies one standalone descriptor without siblings or replacement", async () => {
    const env = await makeEnvironment();
    const sourcePath = nodePath.join(env.homeDir, "alpha.md");
    await fs.writeFile(sourcePath, SKILL_MARKDOWN);
    await fs.writeFile(nodePath.join(env.homeDir, "other.md"), "other");
    const input = {
      ...baseOptions(env),
      sourcePath,
      target: globalTarget("alpha"),
      standalone: true,
    };
    await expectSkillError(importGlobal(env, sourcePath, "alpha"), "INVALID");
    await importSkill(input);
    const directory = nodePath.join(env.skillsRoot, "alpha");
    expect(await fs.readdir(directory)).toEqual(["SKILL.md"]);
    expect(await fs.readFile(nodePath.join(directory, "SKILL.md"), "utf8")).toBe(SKILL_MARKDOWN);
    await expectSkillError(importSkill(input), "CONFLICT");
    await expectSkillError(importSkill({ ...input, overwrite: true }), "INVALID");
  });

  it.skipIf(process.platform === "win32")(
    "retains owner execute permission for imported helpers",
    async () => {
      const env = await makeEnvironment();
      const source = nodePath.join(env.homeDir, "alpha");
      await writeSkillFixture(source, SKILL_MARKDOWN, { "scripts/run.sh": "#!/bin/sh\nexit 0\n" });
      await fs.chmod(nodePath.join(source, "scripts/run.sh"), 0o755);
      await importGlobal(env, source, "alpha");
      const directory = nodePath.join(env.skillsRoot, "alpha");
      expect((await fs.stat(nodePath.join(directory, "scripts/run.sh"))).mode & 0o777).toBe(0o700);
      expect((await fs.stat(nodePath.join(directory, "SKILL.md"))).mode & 0o777).toBe(0o600);
    },
  );

  it("imports a folder from outside the home directory and reports skipped entries", async () => {
    const source = nodePath.join(env.root, "external", "beta");
    await writeSkillFixture(source, SKILL_MARKDOWN, {
      "notes.md": "notes",
      ".git/config": "git",
    });

    const result = await importGlobal(env, source, "beta");

    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
    expect(await fs.readFile(nodePath.join(result.directory, "notes.md"), "utf8")).toBe("notes");
    expect(result.warnings.some((warning) => warning.includes(".git"))).toBe(true);
  });

  it("leaves no partial destination or staging folder when a copy fails", async () => {
    const source = nodePath.join(env.root, "external", "beta");
    await writeSkillFixture(source);
    await fs.symlink(nodePath.join(env.root, "outside.txt"), nodePath.join(source, "linked.md"));

    await expectSkillError(importGlobal(env, source, "beta"), "INVALID");

    const entries = await fs.readdir(env.skillsRoot);
    expect(entries).not.toContain("beta");
    expect(entries.filter((entry) => entry.startsWith(".skill-stage-"))).toHaveLength(0);
  });

  it("rejects a folder without a regular SKILL.md", async () => {
    const source = nodePath.join(env.root, "external", "beta");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(nodePath.join(source, "README.md"), "no skill");

    await expectSkillError(importGlobal(env, source, "beta"), "INVALID");
  });

  it("rejects a relative source path", async () => {
    await expectSkillError(importGlobal(env, "external/beta", "beta"), "INVALID");
  });

  it("refuses to create a skill without name and description frontmatter", async () => {
    await expectSkillError(createGlobal(env, "no-frontmatter", "# No frontmatter\n"), "INVALID");
  });

  it("installs a skill tree and skips hidden and vcs directories", async () => {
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

    const result = await importGlobal(env, source, "alpha");

    expect(result.directory).toBe(await fs.realpath(nodePath.join(env.skillsRoot, "alpha")));
    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
    expect(await fs.readFile(nodePath.join(result.directory, "reference", "deep.md"), "utf8")).toBe(
      "deep",
    );
    expect(await fs.readdir(result.directory)).not.toEqual(
      expect.arrayContaining([".git", "node_modules", ".hidden", ".env", ".DS_Store"]),
    );
  });

  it("copies a plugin-provided skill under its portable folder name", async () => {
    // A plugin skill is invoked as `document-skills:pdf`. The colon belongs to the
    // invocation namespace, not to the folder, and this is the rule that refuses it.
    const source = nodePath.join(env.root, "external", "document-skills:pdf");
    await writeSkillFixture(source);

    await expectSkillError(importGlobal(env, source, "document-skills:pdf"), "INVALID");

    const result = await importGlobal(env, source, "pdf");
    expect(result.directory).toBe(await fs.realpath(nodePath.join(env.skillsRoot, "pdf")));
    expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
  });

  it("installs a project-owned skill into the portable library", async () => {
    const source = nodePath.join(env.projectSkillsRoot, "project-alpha");
    await writeSkillFixture(source);

    const result = await importGlobal(env, source, "project-alpha");

    expect(result.directory).toBe(
      await fs.realpath(nodePath.join(env.skillsRoot, "project-alpha")),
    );
  });

  it("rejects an oversized SKILL.md", async () => {
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(
      nodePath.join(source, "SKILL.md"),
      Buffer.alloc(SKILL_FILE_MAX_BYTES + 1, 0x61),
    );

    await expectSkillError(importGlobal(env, source, "alpha"), "TOO_LARGE");
  });

  it("rejects more files than the cap allows", async () => {
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);
    for (let start = 0; start < SKILL_IMPORT_MAX_FILES; start += 200) {
      await Promise.all(
        Array.from({ length: Math.min(200, SKILL_IMPORT_MAX_FILES - start) }, (_, index) =>
          fs.writeFile(nodePath.join(source, `file-${start + index}.txt`), ""),
        ),
      );
    }

    await expectSkillError(importGlobal(env, source, "alpha"), "TOO_LARGE");
    expect(await fs.readdir(env.skillsRoot)).not.toContain("alpha");
  });

  it("rejects a tree that exceeds the total byte cap", async () => {
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);
    const bigFile = nodePath.join(source, "big.bin");
    await fs.writeFile(bigFile, "");
    await fs.truncate(bigFile, SKILL_IMPORT_MAX_BYTES + 1);

    await expectSkillError(importGlobal(env, source, "alpha"), "TOO_LARGE");
  });

  it("rejects a case-insensitive name collision", async () => {
    await writeSkillFixture(nodePath.join(env.skillsRoot, "MySkill"));
    const source = nodePath.join(env.homeDir, "sources", "myskill");
    await writeSkillFixture(source);

    await expectSkillError(importGlobal(env, source, "myskill"), "CONFLICT");
  });

  it("refuses an existing destination unless overwrite is set, then moves the old copy to trash", async () => {
    const destination = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(destination, "old contents");
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);

    await expectSkillError(importGlobal(env, source, "alpha"), "CONFLICT");
    expect(await fs.readFile(nodePath.join(destination, "SKILL.md"), "utf8")).toBe("old contents");

    const result = await importGlobal(env, source, "alpha", { overwrite: true });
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
    const source = nodePath.join(env.homeDir, "sources", "alpha");
    await writeSkillFixture(source);
    let current = source;
    for (let index = 0; index < 18; index += 1) {
      current = nodePath.join(current, `level-${index}`);
      await fs.mkdir(current);
    }

    await expectSkillError(importGlobal(env, source, "alpha"), "TOO_LARGE");
  });

  const itPosix = process.platform === "win32" ? it.skip : it;
  itPosix("rejects special files such as a fifo", async () => {
    const source = nodePath.join(env.root, "external", "beta");
    await writeSkillFixture(source);
    await execFileAsync("mkfifo", [nodePath.join(source, "pipe")]);

    await expectSkillError(importGlobal(env, source, "beta"), "INVALID");
  });
});

describe("skill name validation", () => {
  const invalid = ["MySkill", "my skill", "_lead", "-lead", "", "team/My Skill", "../escape"];
  const reserved = ["con", "CON", "Con", "prn", "aux", "nul", "com1", "lpt9", "con/my-skill"];

  it.each([...invalid, ...reserved])(
    "refuses %j on create and import before writing",
    async (name) => {
      const source = nodePath.join(env.root, "external", "good-source");
      await writeSkillFixture(source);
      await expectSkillError(createGlobal(env, name, SKILL_MARKDOWN), "INVALID");
      await expectSkillError(importGlobal(env, source, name), "INVALID");
      expect(await fs.readdir(env.skillsRoot).catch(() => [])).toEqual([]);
    },
  );

  it("accepts portable names including names that only contain a device name", async () => {
    const portable = ["a", "a-b", "my--skill", "my-skill-", "9lives"];
    const lookalikes = ["console", "my-con", "com0", "lpt10", "team/con-radar"];
    for (const name of [...portable, ...lookalikes]) {
      const result = await createGlobal(env, name, SKILL_MARKDOWN);
      expect(await fs.readFile(result.path, "utf8")).toBe(SKILL_MARKDOWN);
    }
  });
});

describe("readSkillAtPath", () => {
  it("reads a provider skill by absolute path without making it writable", async () => {
    const directory = nodePath.join(env.homeDir, ".claude", "skills", "gamma");
    await writeSkillFixture(directory);

    const result = await readPath(env, nodePath.join(directory, "SKILL.md"));

    expect(result.contents).toContain("Alpha skill");
    expect(result.version).toBe(versionOf(SKILL_MARKDOWN));
    expect(result.writable).toBe(false);
  });

  it("rejects a path outside every known skill root", async () => {
    const outside = nodePath.join(env.root, "outside", "SKILL.md");
    await fs.mkdir(nodePath.dirname(outside), { recursive: true });
    await fs.writeFile(outside, SKILL_MARKDOWN);

    await expectSkillError(readPath(env, outside), "FORBIDDEN");
  });

  it("reads a project skill only when its cwd is supplied", async () => {
    const directory = nodePath.join(env.projectSkillsRoot, "delta");
    await writeSkillFixture(directory);
    const path = nodePath.join(directory, "SKILL.md");

    await expectSkillError(readPath(env, path), "FORBIDDEN");
    const result = await readPath(env, path, { cwd: env.cwd });
    expect(result.contents).toContain("Alpha skill");
    expect(result.writable).toBe(true);
  });

  it("rejects a non-markdown file inside a skill root", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await writeSkillFixture(directory);
    const notes = nodePath.join(directory, "notes.txt");
    await fs.writeFile(notes, "notes\n");

    await expectSkillError(readPath(env, notes), "INVALID");
  });

  it("follows a symlinked skill folder that stays inside the root", async () => {
    await writeSkillFixture(nodePath.join(env.skillsRoot, "real-alpha"));
    await fs.symlink(
      nodePath.join(env.skillsRoot, "real-alpha"),
      nodePath.join(env.skillsRoot, "alpha"),
      directoryLink,
    );

    const result = await readPath(env, nodePath.join(env.skillsRoot, "alpha", "SKILL.md"));
    expect(result.contents).toBe(SKILL_MARKDOWN);
    expect(result.link).toBe("symlink");
    expect(result.writable).toBe(false);
  });

  it("rejects a symlinked SKILL.md that escapes the root", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await fs.mkdir(directory, { recursive: true });
    const outsideFile = nodePath.join(env.root, "outside-SKILL.md");
    await fs.writeFile(outsideFile, SKILL_MARKDOWN);
    await fs.symlink(outsideFile, nodePath.join(directory, "SKILL.md"), "file");

    await expectSkillError(readPath(env, nodePath.join(directory, "SKILL.md")), "FORBIDDEN");
  });

  it("reports an oversized SKILL.md", async () => {
    const directory = nodePath.join(env.skillsRoot, "alpha");
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(
      nodePath.join(directory, "SKILL.md"),
      Buffer.alloc(SKILL_FILE_MAX_BYTES + 1),
    );

    await expectSkillError(readPath(env, nodePath.join(directory, "SKILL.md")), "TOO_LARGE");
  });
});

describe("skill trash restore", () => {
  it.each(["global", "project"] as const)(
    "restores %s folders intact and only once",
    async (scope) => {
      const cwd = scope === "project" ? env.cwd : undefined;
      const opts = {
        ...baseOptions(env),
        target: { scope, relativePath: "team/alpha", ...(cwd ? { cwd } : {}) },
      };
      const directory = nodePath.join(
        cwd ? env.projectSkillsRoot : env.skillsRoot,
        "team",
        "alpha",
      );
      await writeSkillFixture(directory, SKILL_MARKDOWN, { "docs/a": "A", ".notes": "private" });
      await deleteSkill(opts);
      const owner = { baseDir: env.baseDir, cwd };
      const { items } = await listSkillTrash(owner);
      expect(items).toHaveLength(1);
      expect((await listSkillTrash({ ...owner, cwd: cwd ? undefined : env.cwd })).items).toEqual(
        [],
      );
      const attempts = await Promise.allSettled(
        [1, 2].map(() => restoreSkill({ ...opts, item: items[0]! })),
      );
      expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
      expect(await fs.readFile(nodePath.join(directory, "docs/a"), "utf8")).toBe("A");
      expect(await fs.readFile(nodePath.join(directory, ".notes"), "utf8")).toBe("private");
      expect(await listSkillTrash(owner)).toEqual({ items: [], unavailable: 0 });
    },
  );
  it("preserves a new destination and rejects modified and redirected records", async () => {
    await createGlobal(env, "alpha", SKILL_MARKDOWN);
    const { trashedPath } = await deleteGlobal(env, "alpha");
    const owner = { baseDir: env.baseDir, cwd: undefined };
    const item = (await listSkillTrash(owner)).items[0]!;
    const opts = { ...baseOptions(env), target: globalTarget("alpha"), item };
    await expectSkillError(
      restoreSkill({ ...opts, item: { ...item, id: "../escape" } }),
      "INVALID",
    );
    await createGlobal(env, "alpha", SKILL_MARKDOWN + "New");
    await expectSkillError(restoreSkill(opts), "CONFLICT");
    expect(await fs.readFile(nodePath.join(env.skillsRoot, "alpha", "SKILL.md"), "utf8")).toBe(
      SKILL_MARKDOWN + "New",
    );
    await fs.writeFile(nodePath.join(trashedPath, "alpha", "SKILL.md"), "changed");
    await expectSkillError(restoreSkill(opts), "CONFLICT");
    await fs.writeFile(
      nodePath.join(trashedPath, "manifest.json"),
      JSON.stringify({ ...item, scope: "global", relativePath: "../alpha" }),
    );
    expect(await listSkillTrash(owner)).toEqual({ items: [], unavailable: 1 });
  });
  it("refuses a nested link before putting a folder back into discovery", async () => {
    await createGlobal(env, "alpha", SKILL_MARKDOWN);
    const { trashedPath } = await deleteGlobal(env, "alpha");
    const item = (await listSkillTrash({ baseDir: env.baseDir, cwd: undefined })).items[0]!;
    await fs.symlink(env.homeDir, nodePath.join(trashedPath, "alpha", "linked"), directoryLink);
    await expectSkillError(
      restoreSkill({ ...baseOptions(env), target: globalTarget("alpha"), item }),
      "FORBIDDEN",
    );
  });
});

describe("skill namespace integrity", () => {
  it("protects namespaces on overwrite and delete", async () => {
    const nested = await createGlobal(env, "team/alpha", SKILL_MARKDOWN);
    const source = nodePath.join(env.root, "incoming");
    await writeSkillFixture(source);
    await expectSkillError(importGlobal(env, source, "team", { overwrite: true }), "CONFLICT");
    await expectSkillError(deleteGlobal(env, "team"), "CONFLICT");
    expect(await fs.readFile(nested.path, "utf8")).toBe(SKILL_MARKDOWN);
  });
  it("refuses to hide nested installs inside a skill or a reserved directory", async () => {
    await createGlobal(env, "team", SKILL_MARKDOWN);
    const source = nodePath.join(env.root, "incoming");
    await writeSkillFixture(source);
    await expectSkillError(createGlobal(env, "team/alpha", SKILL_MARKDOWN), "CONFLICT");
    await expectSkillError(importGlobal(env, source, "team/alpha"), "CONFLICT");
    await expectSkillError(createGlobal(env, ".git/alpha", SKILL_MARKDOWN), "INVALID");
    await expectSkillError(importGlobal(env, source, "node_modules/alpha"), "INVALID");
    await expect(fs.stat(nodePath.join(env.skillsRoot, "node_modules"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("does not install two case variants on case-sensitive filesystems", async () => {
    await writeSkillFixture(nodePath.join(env.skillsRoot, "Alpha"));
    await expectSkillError(createGlobal(env, "alpha", SKILL_MARKDOWN), "CONFLICT");
  });
  it("does not let restore hide a skill under a replacement parent", async () => {
    await createGlobal(env, "team/alpha", SKILL_MARKDOWN);
    await deleteGlobal(env, "team/alpha");
    await writeSkillFixture(nodePath.join(env.skillsRoot, "team"));
    const owner = { baseDir: env.baseDir, cwd: undefined };
    const item = (await listSkillTrash(owner)).items[0]!;
    await expectSkillError(
      restoreSkill({ ...baseOptions(env), target: globalTarget("team/alpha"), item }),
      "CONFLICT",
    );
    expect((await listSkillTrash(owner)).items).toEqual([item]);
  });
});
