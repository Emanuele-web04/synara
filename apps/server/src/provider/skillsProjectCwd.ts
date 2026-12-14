// FILE: skillsProjectCwd.ts
// Purpose: Canonicalize a project cwd before matching project-scoped skill
//          visibility, so a symlinked or trailing-slash path uses the same key
//          as the manager and settings UI.
// Layer: Server provider helper

import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

import { ancestorsFromDeepest, readDiscoveryFile } from "./skillsCatalog.ts";

/**
 * The project a linked worktree belongs to, read from its `.git` file. A linked
 * worktree's `.git` is a file naming `<project>/.git/worktrees/<name>`; a nested
 * checkout's is a directory, and a submodule points into `.git/modules`. Both of
 * those are their own repository, so they answer null.
 */
async function linkedWorktreeOwner(directory: string): Promise<string | null> {
  const gitEntry = nodePath.join(directory, ".git");
  const contents = (await readDiscoveryFile(gitEntry, 16 * 1024))?.bytes.toString("utf8");
  const target = /^gitdir:[ \t]*(.+?)[ \t]*$/mu.exec(contents ?? "")?.[1];
  if (!target) return null;
  const gitdir = await fs
    .realpath(nodePath.resolve(directory, target))
    .catch(() => nodePath.resolve(directory, target));
  return /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/u.exec(gitdir)?.[1] ?? null;
}

export async function canonicalSkillProjectCwd(
  cwd: string | null | undefined,
  projectDisabled: Readonly<Record<string, readonly string[] | undefined>>,
): Promise<string | null> {
  const trimmed = cwd?.trim();
  if (!trimmed) return null;
  const resolved = await fs.realpath(trimmed).catch(() => nodePath.resolve(trimmed));
  if (Object.keys(projectDisabled).length === 0) return resolved;
  // A worktree may be checked out below another configured repository.
  // Stop at the nearest repository boundary, including an unconfigured one.
  for (const dir of ancestorsFromDeepest(resolved)) {
    if (Object.hasOwn(projectDisabled, dir)) return dir;
    try {
      const entry = await fs.lstat(nodePath.join(dir, ".git"));
      if (!entry.isFile()) return resolved;
      const owner = await linkedWorktreeOwner(dir);
      return owner && Object.hasOwn(projectDisabled, owner) ? owner : resolved;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") return resolved;
    }
  }
  return resolved;
}
