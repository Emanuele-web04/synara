// FILE: skillsManagerTrashRecovery.test.ts
// Purpose: Verifies skill import conflicts and recovery from filesystem failures.
// Layer: Provider filesystem helper tests

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as nodePath from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const failure = vi.hoisted(() => ({
  failStageRename: false,
  failRestoreRename: false,
  failMoveToTrash: false,
  beforeStageRename: undefined as ((destination: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const rename: typeof actual.rename = async (from, to) => {
    const fromPath = String(from);
    if (fromPath.includes(".skill-stage-")) {
      if (failure.failStageRename) {
        throw Object.assign(new Error("simulated stage rename failure"), { code: "EACCES" });
      }
      await failure.beforeStageRename?.(String(to));
    }
    if (failure.failRestoreRename && fromPath.includes(`${nodePath.sep}trash${nodePath.sep}`)) {
      throw Object.assign(new Error("simulated restore failure"), { code: "EACCES" });
    }
    if (failure.failMoveToTrash && String(to).includes(`${nodePath.sep}trash${nodePath.sep}`)) {
      throw Object.assign(new Error("simulated trash move failure"), { code: "EACCES" });
    }
    return actual.rename(from, to);
  };
  return { ...actual, rename };
});

import { deleteSkill, importSkill, SkillOperationError } from "./skillsManager.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  failure.failStageRename = false;
  failure.failRestoreRename = false;
  failure.failMoveToTrash = false;
  failure.beforeStageRename = undefined;
  await Promise.all(
    tempDirs.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

async function writeSkill(directory: string, contents: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(nodePath.join(directory, "SKILL.md"), contents);
}

const SOURCE_MARKDOWN = "---\nname: alpha\ndescription: New alpha\n---\n\nNew body.\n";
const OLD_MARKDOWN = "---\nname: alpha\ndescription: Old alpha\n---\n\nOld body.\n";

it("removes an uncommitted trash entry when moving the skill fails", async () => {
  const root = await fs.mkdtemp(nodePath.join(os.tmpdir(), "synara-skills-trash-"));
  tempDirs.push(root);
  const baseDir = nodePath.join(root, "synara");
  const homeDir = nodePath.join(root, "home");
  const source = nodePath.join(baseDir, "skills", "alpha");
  await writeSkill(source, OLD_MARKDOWN);
  failure.failMoveToTrash = true;

  await expect(
    deleteSkill({ baseDir, homeDir, target: { scope: "global", relativePath: "alpha" } }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await fs.readFile(nodePath.join(source, "SKILL.md"), "utf8")).toBe(OLD_MARKDOWN);
  expect(await fs.readdir(nodePath.join(baseDir, "trash", "skills"))).toEqual([]);
});

describe("installSkillFolder overwrite recovery", () => {
  it("rejects concurrent imports of one skill name", async () => {
    const root = await fs.mkdtemp(nodePath.join(os.tmpdir(), "synara-skills-import-"));
    tempDirs.push(root);
    const baseDir = nodePath.join(root, "synara");
    const homeDir = nodePath.join(root, "home");
    const skillsRoot = nodePath.join(baseDir, "skills");
    const firstSource = nodePath.join(root, "first", "alpha");
    const secondSource = nodePath.join(root, "second", "alpha");
    await Promise.all([
      writeSkill(firstSource, OLD_MARKDOWN),
      writeSkill(secondSource, SOURCE_MARKDOWN),
    ]);

    const firstCommitting = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    failure.beforeStageRename = async (destination) => {
      if (nodePath.basename(destination) === "alpha") {
        firstCommitting.resolve();
        await releaseFirst.promise;
      }
    };
    const first = importSkill({
      baseDir,
      homeDir,
      sourcePath: firstSource,
      target: { scope: "global", relativePath: "alpha" },
    });

    await Promise.race([firstCommitting.promise, first]);
    const second = importSkill({
      baseDir,
      homeDir,
      sourcePath: secondSource,
      target: { scope: "global", relativePath: "alpha" },
    });
    const outcomes = Promise.allSettled([first, second]);
    try {
      await vi.waitFor(
        async () => {
          const entries = await fs.readdir(skillsRoot);
          // The second call must pass its initial check before the first rename.
          expect(
            entries.filter((name) => name.startsWith(".skill-stage-") || name === "alpha"),
          ).toHaveLength(2);
        },
        { timeout: 10_000 },
      );
    } finally {
      releaseFirst.resolve();
    }

    const [firstResult, secondResult] = await outcomes;
    expect(firstResult).toMatchObject({ status: "fulfilled" });
    expect(secondResult).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
    // The loser of the race must not tear the winner's folder, and the case-alias
    // collision itself is covered by skillsManager.test.ts.
    expect(await fs.readdir(skillsRoot)).toEqual(["alpha"]);
    expect(await fs.readFile(nodePath.join(skillsRoot, "alpha", "SKILL.md"), "utf8")).toBe(
      OLD_MARKDOWN,
    );
  }, 15_000);

  it("keeps the previous skill in trash when the overwrite and its restore both fail", async () => {
    const root = await fs.mkdtemp(nodePath.join(os.tmpdir(), "synara-skills-trash-"));
    tempDirs.push(root);
    const baseDir = nodePath.join(root, "synara");
    const homeDir = nodePath.join(root, "home");
    const destination = nodePath.join(baseDir, "skills", "alpha");
    const source = nodePath.join(root, "source", "alpha");
    await fs.mkdir(homeDir, { recursive: true });
    await writeSkill(destination, OLD_MARKDOWN);
    await writeSkill(source, SOURCE_MARKDOWN);

    failure.failStageRename = true;
    failure.failRestoreRename = true;

    const error = await importSkill({
      baseDir,
      homeDir,
      sourcePath: source,
      target: { scope: "global", relativePath: "alpha" },
      overwrite: true,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(SkillOperationError);
    expect((error as SkillOperationError).code).toBe("IO");
    await expect(fs.lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });

    // The failed overwrite must leave the previous copy restorable, not delete it.
    const trashEntries = await fs.readdir(nodePath.join(baseDir, "trash", "skills"));
    expect(trashEntries).toHaveLength(1);
    const entryDirectory = nodePath.join(baseDir, "trash", "skills", trashEntries[0]!);
    expect(await fs.readFile(nodePath.join(entryDirectory, "alpha", "SKILL.md"), "utf8")).toBe(
      OLD_MARKDOWN,
    );
    const manifest = JSON.parse(
      await fs.readFile(nodePath.join(entryDirectory, "manifest.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(manifest).toMatchObject({ relativePath: "alpha" });
  });
});
