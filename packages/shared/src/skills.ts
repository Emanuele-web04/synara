// FILE: skills.ts
// Purpose: Pure visibility helpers shared by the server filters and the settings UI.
// Layer: Shared runtime utility

import type { SkillsServerSettings } from "@synara/contracts";

export function normalizeSkillName(name: string): string {
  return name.trim().toLowerCase();
}

export function disabledSkillNamesForCwd(
  settings: SkillsServerSettings,
  cwd: string | null | undefined,
): string[] {
  const names = new Set<string>();
  for (const name of settings.disabled) {
    const normalized = normalizeSkillName(name);
    if (normalized.length > 0) names.add(normalized);
  }
  if (cwd) {
    for (const name of settings.projectDisabled[cwd] ?? []) {
      const normalized = normalizeSkillName(name);
      if (normalized.length > 0) names.add(normalized);
    }
  }
  return [...names].toSorted();
}

export function isSkillNameDisabled(
  settings: SkillsServerSettings,
  name: string,
  cwd: string | null | undefined,
): boolean {
  const normalized = normalizeSkillName(name);
  if (settings.disabled.some((entry) => normalizeSkillName(entry) === normalized)) {
    return true;
  }
  if (!cwd) return false;
  return (settings.projectDisabled[cwd] ?? []).some(
    (entry) => normalizeSkillName(entry) === normalized,
  );
}

export function setSkillNameDisabled(
  names: ReadonlyArray<string>,
  name: string,
  disabled: boolean,
): string[] {
  const key = normalizeSkillName(name);
  const next = new Set(names.map(normalizeSkillName).filter((entry) => entry.length > 0));
  if (disabled) next.add(key);
  else next.delete(key);
  return [...next].toSorted();
}
