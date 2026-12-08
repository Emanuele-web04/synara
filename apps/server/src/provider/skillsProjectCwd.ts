// FILE: skillsProjectCwd.ts
// Purpose: Canonicalize a project cwd before matching project-scoped skill
//          visibility, so a symlinked or trailing-slash path uses the same key
//          as the manager and settings UI.
// Layer: Server provider helper

import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

export async function canonicalSkillProjectCwd(
  cwd: string | null | undefined,
): Promise<string | null> {
  const trimmed = cwd?.trim();
  if (!trimmed) return null;
  try {
    return await fs.realpath(trimmed);
  } catch {
    return nodePath.resolve(trimmed);
  }
}
