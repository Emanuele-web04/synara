// FILE: skillsProjectCwd.test.ts
// Purpose: Verifies that a cwd resolves to the project-scope visibility key the user
//          actually set: a symlinked or nested path folds into its project, a linked
//          worktree of that project is that project, and an unrelated nested checkout
//          keeps its own path.
// Layer: Server provider tests

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { canonicalSkillProjectCwd } from "./skillsProjectCwd.ts";

let root: string;
let project: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(await realpath(os.tmpdir()), "synara-skills-project-cwd-"));
  project = path.join(root, "repo");
  await mkdir(path.join(project, ".git", "worktrees"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The on-disk shape git leaves for a linked worktree: a `.git` file naming the
 *  owning repository's private worktree directory. */
async function writeLinkedWorktree(directory: string, name: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, ".git"),
    `gitdir: ${path.join(project, ".git", "worktrees", name)}\n`,
  );
}

describe("canonicalSkillProjectCwd", () => {
  it("folds a subdirectory of the configured project into the project key", async () => {
    const nested = path.join(project, "packages", "app");
    await mkdir(nested, { recursive: true });

    await expect(canonicalSkillProjectCwd(nested, { [project]: ["hidden"] })).resolves.toBe(
      project,
    );
  });

  it("resolves a linked worktree of the project to the project key", async () => {
    // A worktree checked out inside the project: the walk finds the project, then
    // meets the worktree's own `.git` file on the way down.
    const worktree = path.join(project, ".worktrees", "feature");
    await writeLinkedWorktree(worktree, "feature");

    await expect(canonicalSkillProjectCwd(worktree, { [project]: ["hidden"] })).resolves.toBe(
      project,
    );
    await expect(
      canonicalSkillProjectCwd(path.join(worktree, "apps", "web"), {
        [project]: ["hidden"],
      }),
    ).resolves.toBe(project);
  });

  it("resolves a worktree that lives outside the project path to the project key", async () => {
    // The layout this app uses: the worktree is not lexically under the project, so
    // only its `.git` file names the project.
    const worktree = path.join(root, "worktrees", "jam", "repo");
    await writeLinkedWorktree(worktree, "jam");

    await expect(canonicalSkillProjectCwd(worktree, { [project]: ["hidden"] })).resolves.toBe(
      project,
    );
  });

  it("keeps an unrelated nested checkout on its own path", async () => {
    // A real nested repository owns its own visibility settings: it is not the
    // configured project, so the hide set on that project must not reach it.
    const nested = path.join(project, "vendor", "other");
    await mkdir(path.join(nested, ".git"), { recursive: true });

    await expect(canonicalSkillProjectCwd(nested, { [project]: ["hidden"] })).resolves.toBe(nested);
  });

  it("keeps a worktree of a different project on its own path", async () => {
    const other = path.join(root, "other-repo");
    await mkdir(path.join(other, ".git", "worktrees"), { recursive: true });
    const worktree = path.join(root, "worktrees", "other");
    await mkdir(worktree, { recursive: true });
    await writeFile(
      path.join(worktree, ".git"),
      `gitdir: ${path.join(other, ".git", "worktrees", "wt")}\n`,
    );

    await expect(canonicalSkillProjectCwd(worktree, { [project]: ["hidden"] })).resolves.toBe(
      worktree,
    );
  });

  it("returns the resolved cwd when nothing is configured for it", async () => {
    const nested = path.join(project, "packages", "app");
    await mkdir(nested, { recursive: true });

    await expect(canonicalSkillProjectCwd(nested, {})).resolves.toBe(nested);
    await expect(canonicalSkillProjectCwd(nested, { [path.join(root, "x")]: ["a"] })).resolves.toBe(
      nested,
    );
  });
});

it("uses the worktree owner even when checked out under another configured project", async () => {
  const other = path.join(root, "other");
  const worktree = path.join(other, "branches", "feature");
  await writeLinkedWorktree(worktree, "feature");
  expect(
    await canonicalSkillProjectCwd(worktree, { [project]: ["owner"], [other]: ["unrelated"] }),
  ).toBe(project);
});
