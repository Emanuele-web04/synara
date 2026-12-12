// FILE: skillsProjectCwd.ts
// Purpose: Canonicalize a project cwd before matching project-scoped skill
//          visibility, so a symlinked or trailing-slash path uses the same key
//          as the manager and settings UI.
// Layer: Server provider helper

import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

import { ancestorsFromDeepest } from "./skillsCatalog.ts";

/**
 * The project a linked worktree belongs to, read from its `.git` file. A linked
 * worktree's `.git` is a file naming `<project>/.git/worktrees/<name>`; a nested
 * checkout's is a directory, and a submodule points into `.git/modules`. Both of
 * those are their own repository, so they answer null.
 */
async function linkedWorktreeOwner(directory: string): Promise<string | null> {
  const gitEntry = nodePath.join(directory, ".git");
  const entry = await fs.lstat(gitEntry).catch(() => null);
  if (!entry?.isFile()) return null;
  const contents = await fs.readFile(gitEntry, "utf8").catch(() => null);
  const target = /^gitdir:[ \t]*(.+?)[ \t]*$/mu.exec(contents ?? "")?.[1];
  if (!target) return null;
  const gitdir = await fs
    .realpath(nodePath.resolve(directory, target))
    .catch(() => nodePath.resolve(directory, target));
  return /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/u.exec(gitdir)?.[1] ?? null;
}

async function isLinkedWorktreeOfConfiguredProject(
  directory: string,
  projectDisabled: Readonly<Record<string, readonly string[] | undefined>>,
): Promise<boolean> {
  const owner = await linkedWorktreeOwner(directory);
  return owner !== null && Object.hasOwn(projectDisabled, owner);
}

export async function canonicalSkillProjectCwd(
  cwd: string | null | undefined,
  projectDisabled: Readonly<Record<string, readonly string[] | undefined>>,
): Promise<string | null> {
  const trimmed = cwd?.trim();
  if (!trimmed) return null;
  const resolved = await fs.realpath(trimmed).catch(() => nodePath.resolve(trimmed));
  if (Object.keys(projectDisabled).length === 0) return resolved;
  const ancestors = ancestorsFromDeepest(resolved);
  const match = ancestors.findIndex((dir) => Object.hasOwn(projectDisabled, dir));
  if (match < 0) {
    // No configured project contains this cwd. A linked worktree of one is still
    // that project — the worktree is checked out from it and carries its skills —
    // so the hide set on the project applies here too.
    for (const dir of ancestors) {
      const owner = await linkedWorktreeOwner(dir);
      if (owner !== null) {
        return Object.hasOwn(projectDisabled, owner) ? owner : resolved;
      }
      if (
        await fs.lstat(nodePath.join(dir, ".git")).then(
          () => true,
          () => false,
        )
      ) {
        return resolved;
      }
    }
    return resolved;
  }
  // A linked worktree of the configured project resolves to the project: it is the
  // same skills, and a worktree thread must read the hide the user set on it. A
  // genuinely unrelated nested checkout keeps its own path, because its visibility
  // settings belong to a repository the user did not configure here.
  for (const dir of ancestors.slice(0, match)) {
    if (await isLinkedWorktreeOfConfiguredProject(dir, projectDisabled)) continue;
    try {
      await fs.lstat(nodePath.join(dir, ".git"));
      return resolved;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") return resolved;
    }
  }
  return ancestors[match] ?? resolved;
}
