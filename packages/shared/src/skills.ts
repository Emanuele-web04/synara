// FILE: skills.ts
// Purpose: Pure visibility helpers shared by the server filters and the settings UI.
// Layer: Shared runtime utility

import type {
  ProviderKind,
  SkillRootOrigin,
  ProviderSkillDescriptor,
  ProviderSkillReference,
  SkillsServerSettings,
  SkillDisabledNames,
} from "@synara/contracts";

export const SKILL_ORIGIN_PROVIDERS: Readonly<Partial<Record<SkillRootOrigin, ProviderKind>>> = {
  codex: "codex",
  claude: "claudeAgent",
  claudePlugin: "claudeAgent",
  cursor: "cursor",
  grok: "grok",
  factory: "droid",
  opencode: "opencode",
  pi: "pi",
  devin: "devin",
  omp: "omp",
};

export function normalizeSkillName(name: string): string {
  return name.trim().toLowerCase();
}

export function disabledSkillNameSets(names: SkillDisabledNames) {
  return {
    global: new Set(names.global.map(normalizeSkillName)),
    project: new Set(names.project.map(normalizeSkillName)),
  };
}

/**
 * A skill counts as a global copy unless it is a project copy the name dedupe kept
 * alone. A project copy of a name that still has a global copy carries
 * `hasGlobalCopy`, so a global hide reaches it too.
 */
export function skillHasGlobalCopy(skill: {
  readonly scope?: string | undefined;
  readonly hasGlobalCopy?: boolean | undefined;
}): boolean {
  return skill.scope !== "project" || skill.hasGlobalCopy === true;
}

/**
 * The one visibility rule, whether the catalog is deciding what to offer or the
 * server is re-checking an explicit pick: a project-scoped hide always applies, and
 * a global hide reaches a name only while a global copy of it still exists — a stale
 * global name no longer drops the project copy that replaced it. Callers resolve
 * `hasGlobalCopy` from what they hold: the catalog from the copies it kept, an
 * attached pick from the scope it was attached with.
 */
export function isSkillHiddenForPick(
  settings: SkillsServerSettings,
  cwd: string | null | undefined,
  name: string,
  hasGlobalCopy: boolean,
): boolean {
  const key = normalizeSkillName(name);
  if (cwd) {
    const projectNames = settings.projectDisabled[cwd] ?? [];
    if (projectNames.some((entry) => normalizeSkillName(entry) === key)) return true;
  }
  if (!hasGlobalCopy) return false;
  return settings.disabled.some((entry) => normalizeSkillName(entry) === key);
}

/** The copy a descriptor names, as the reference a menu pick carries with it. */
export function skillReferenceForPick(
  skill: Pick<ProviderSkillDescriptor, "name" | "path" | "scope" | "hasGlobalCopy">,
): ProviderSkillReference {
  return {
    name: skill.name,
    path: skill.path,
    ...(skill.scope ? { scope: skill.scope } : {}),
    ...(skill.hasGlobalCopy === true ? { hasGlobalCopy: true } : {}),
  };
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
  return setSkillNamesDisabled(names, [name], disabled);
}

export function setSkillNamesDisabled(
  names: ReadonlyArray<string>,
  changes: ReadonlyArray<string>,
  disabled: boolean,
): string[] {
  const next = new Set(names.map(normalizeSkillName).filter(Boolean));
  for (const name of changes) {
    const key = normalizeSkillName(name);
    if (!key) continue;
    if (disabled) next.add(key);
    else next.delete(key);
  }
  return [...next].toSorted();
}
