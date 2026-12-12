// FILE: skillsProjectCwd.ts
// Purpose: Canonicalize a project cwd before matching project-scoped skill
//          visibility, so a symlinked or trailing-slash path uses the same key
//          as the manager and settings UI.
// Layer: Server provider helper

import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

import { ancestorsFromDeepest } from "./skillsCatalog.ts";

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
  if (match <= 0) return resolved;
  // A nested checkout or linked worktree owns its own visibility settings.
  for (const dir of ancestors.slice(0, match)) {
    try {
      await fs.lstat(nodePath.join(dir, ".git"));
      return resolved;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") return resolved;
    }
  }
  return ancestors[match] ?? resolved;
}
