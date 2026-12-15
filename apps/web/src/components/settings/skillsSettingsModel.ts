// FILE: skillsSettingsModel.ts
// Purpose: Groups duplicate skill copies for Settings -> Skills so shared names render once,
//          and builds the pure view model for the cross-provider skill manager.
// Layer: Settings UI logic

import type {
  ProviderSkillDescriptor,
  SkillCopy,
  SkillEntry,
  SkillInventoryResult,
  SkillIssue,
  SkillIssueCode,
  SkillRootOrigin,
  SkillScope,
} from "@synara/contracts";
import { PROVIDER_DISPLAY_NAMES } from "@synara/contracts";
import {
  disabledSkillNameSets,
  normalizeSkillName,
  SKILL_ORIGIN_PROVIDERS,
} from "@synara/shared/skills";
import {
  rankProviderDiscoveryItems,
  type ProviderDiscoverySearchField,
} from "~/lib/providerDiscovery";

const ORIGIN_SECTION_ORDER = [
  "synara",
  "codex",
  "claude",
  "cursor",
  "antigravity",
  "grok",
  "droid",
  "opencode",
  "pi",
  "devin",
  "omp",
  "agents",
  "project",
] as const;
const ORIGIN_LABELS: Record<SkillRootOrigin, string> = {
  synara: "Synara",
  codex: PROVIDER_DISPLAY_NAMES.codex,
  claude: PROVIDER_DISPLAY_NAMES.claudeAgent,
  cursor: PROVIDER_DISPLAY_NAMES.cursor,
  grok: PROVIDER_DISPLAY_NAMES.grok,
  factory: "Factory",
  opencode: PROVIDER_DISPLAY_NAMES.opencode,
  pi: PROVIDER_DISPLAY_NAMES.pi,
  devin: PROVIDER_DISPLAY_NAMES.devin,
  omp: PROVIDER_DISPLAY_NAMES.omp,
  agents: "Shared (.agents)",
  claudePlugin: "Claude plugins",
  project: "Project",
};

function originRank(origin: string): number {
  const index = (ORIGIN_SECTION_ORDER as readonly string[]).indexOf(origin);
  return index >= 0 ? index : ORIGIN_SECTION_ORDER.length;
}

// The Mate picker consumes one preferred descriptor for each normalized name.
export function buildSettingsSkillGroups(skills: ReadonlyArray<ProviderSkillDescriptor>) {
  const groups = new Map<string, ProviderSkillDescriptor>();
  for (const skill of skills.toSorted(
    (left, right) =>
      originRank(left.scope ?? "personal") - originRank(right.scope ?? "personal") ||
      left.path.localeCompare(right.path),
  )) {
    const key = normalizeSkillName(skill.name);
    if (!groups.has(key)) groups.set(key, skill);
  }
  return [...groups.values()]
    .map((primarySkill) => ({
      primarySkill,
      displayName: primarySkill.interface?.displayName ?? primarySkill.name,
    }))
    .toSorted((left, right) => left.displayName.localeCompare(right.displayName));
}

const NO_SKILL_DESCRIPTION = "No description.";
const SKILL_SEARCH_SECONDARY_WEIGHT = 200;
const SKILL_SEARCH_TERTIARY_WEIGHT = 400;

const SKILL_ISSUE_LABELS: Readonly<Record<SkillIssueCode, string>> = {
  "root-missing": "Skill folder missing",
  "root-not-directory": "Skill path is not a folder",
  "root-unreadable": "Skill folder is not readable",
  "broken-symlink": "Broken symlink",
  "missing-skill-md": "Missing SKILL.md",
  "unrecognized-folder": "Unrecognized skill folder",
  "missing-frontmatter": "Missing frontmatter",
  "missing-name": "Missing skill name",
  "missing-description": "Missing skill description",
  "oversized-skill": "Skill is too large",
  "stale-disabled": "Disabled skill no longer exists",
};

const SKILL_ISSUE_SEVERITY_RANK: Readonly<Record<SkillIssue["severity"], number>> = {
  error: 0,
  warning: 1,
  info: 2,
};

export type SkillManagerEntryStatus = "active" | "shadowed" | "hidden";

export interface SkillManagerCopy extends SkillCopy {
  readonly originLabel: string;
}

export interface SkillManagerEntry {
  readonly key: string;
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  readonly copies: ReadonlyArray<SkillManagerCopy>;
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly primaryCopy: SkillManagerCopy | null;
  readonly actionCopy: SkillManagerCopy | null;
  readonly issues: ReadonlyArray<SkillIssue>;
  readonly status: SkillManagerEntryStatus;
  readonly projectScoped: boolean;
}

export interface SkillManagerSection {
  readonly key: string;
  readonly title: string;
  readonly entries: ReadonlyArray<SkillManagerEntry>;
}

export interface SkillManagerViewOptions {
  readonly source?: string;
  readonly filter?: "all" | "editable" | "hidden" | "duplicates" | "visible";
  readonly query: string;
  readonly scope: SkillScope;
}

export interface SkillVisibility {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly reason?: "global" | "project";
}

export interface SkillIssueSummaryItem {
  readonly code: SkillIssueCode;
  readonly label: string;
  readonly count: number;
  readonly paths: ReadonlyArray<string>;
}

export function formatSkillOriginLabel(origin: SkillRootOrigin): string {
  return ORIGIN_LABELS[origin];
}

function isProjectScopedCopy(copy: Pick<SkillCopy, "scope" | "origin">): boolean {
  return copy.scope === "project" || copy.origin === "project";
}

function copyAppliesToScope(copy: Pick<SkillCopy, "scope" | "origin">, scope: SkillScope): boolean {
  // Project view also shows global skills because they apply inside a project.
  return scope === "project" || !isProjectScopedCopy(copy);
}

function issueIdentity(issue: SkillIssue): string {
  return [issue.code, issue.path ?? "", issue.skillName ?? "", issue.message].join("\u0000");
}

function dedupeIssues(issues: ReadonlyArray<SkillIssue>): SkillIssue[] {
  const seen = new Set<string>();
  const result: SkillIssue[] = [];
  for (const issue of issues) {
    const identity = issueIdentity(issue);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(issue);
  }
  return result;
}

export function buildSkillIssueSummary(inventory: SkillInventoryResult): SkillIssueSummaryItem[] {
  const allIssues = dedupeIssues([
    ...inventory.diagnostics,
    ...inventory.entries.flatMap((entry) => [
      ...entry.issues,
      ...entry.copies.flatMap((c) => c.issues),
    ]),
  ]);

  const groups = new Map<SkillIssueCode, SkillIssue[]>();
  for (const issue of allIssues) {
    const group = groups.get(issue.code);
    if (group) group.push(issue);
    else groups.set(issue.code, [issue]);
  }

  return [...groups.entries()]
    .map(([code, issues]): SkillIssueSummaryItem => {
      const paths = [...new Set(issues.flatMap((issue) => (issue.path ? [issue.path] : [])))];
      return { code, label: SKILL_ISSUE_LABELS[code], count: issues.length, paths };
    })
    .toSorted((left, right) => {
      const leftSeverity = groups.get(left.code)?.[0]?.severity;
      const rightSeverity = groups.get(right.code)?.[0]?.severity;
      const severityDelta =
        (leftSeverity ? SKILL_ISSUE_SEVERITY_RANK[leftSeverity] : 9) -
        (rightSeverity ? SKILL_ISSUE_SEVERITY_RANK[rightSeverity] : 9);
      return severityDelta || right.count - left.count || left.code.localeCompare(right.code);
    });
}

function copySortKey(copy: SkillManagerCopy): string {
  const activeRank = copy.visible ? 0 : 1;
  const activeCopyRank = copy.active ? 0 : 1 + activeRank;
  return `${activeCopyRank.toString()}\u0000${originRank(copy.origin)
    .toString()
    .padStart(2, "0")}\u0000${copy.path}`;
}

// Keep preview, reveal and mutations on the same physical copy.
export function skillCopySelection(primaryCopy: SkillManagerCopy | null) {
  return {
    primaryCopy,
    actionCopy: primaryCopy?.writable ? primaryCopy : null,
  };
}

function buildManagerEntry(entry: SkillEntry, scope: SkillScope): SkillManagerEntry {
  const copies = entry.copies
    .map((copy) => ({
      ...copy,
      originLabel: formatSkillOriginLabel(copy.origin),
      description: copy.description?.trim() || NO_SKILL_DESCRIPTION,
    }))
    .toSorted((left, right) => copySortKey(left).localeCompare(copySortKey(right)));
  const applicableCopies = copies.filter((copy) => copyAppliesToScope(copy, scope));
  const visible = applicableCopies.some((copy) => copy.visible);
  const primaryCopy = applicableCopies[0] ?? null;

  const status: SkillManagerEntryStatus = !visible
    ? "hidden"
    : applicableCopies.some((copy) => copy.active && copy.visible)
      ? "active"
      : "shadowed";

  return {
    key: entry.key,
    name: entry.name,
    displayName: entry.displayName?.trim() || entry.name,
    description: entry.description?.trim() || NO_SKILL_DESCRIPTION,
    copies,
    visible,
    disabled: !visible,
    ...skillCopySelection(primaryCopy),
    issues: dedupeIssues([...entry.issues, ...copies.flatMap((copy) => copy.issues)]),
    status,
    projectScoped: copies.some((copy) => isProjectScopedCopy(copy)),
  };
}

function buildEntrySearchFields(entry: SkillManagerEntry): ProviderDiscoverySearchField[] {
  return [
    { value: entry.name },
    { value: entry.displayName },
    {
      value: entry.description === NO_SKILL_DESCRIPTION ? null : entry.description,
      weight: SKILL_SEARCH_SECONDARY_WEIGHT,
    },
    ...entry.copies.flatMap((copy) => {
      const provider = copy.provider ?? SKILL_ORIGIN_PROVIDERS[copy.origin];
      return [
        copy.name,
        copy.path,
        copy.directory,
        copy.originLabel,
        provider && PROVIDER_DISPLAY_NAMES[provider],
      ].map((value) => ({ value, weight: SKILL_SEARCH_TERTIARY_WEIGHT }));
    }),
  ];
}

export function filterSkillEntries(
  entries: ReadonlyArray<SkillManagerEntry>,
  query: string,
): SkillManagerEntry[] {
  return rankProviderDiscoveryItems(entries, query, buildEntrySearchFields);
}

/**
 * The toggle a row shows for the viewed scope. It reads the scope lists the server
 * returned rather than re-deriving visibility from names: a name in the viewed
 * scope's list is off, and a project row cannot undo a global hide that still has
 * a global copy. A stale global name no longer reaches here — the server treats it
 * as inert and reports the copy as visible.
 */
export function skillVisibilityForScope(
  inventory: SkillInventoryResult,
  entry: SkillManagerEntry,
  scope: SkillScope,
  disabled = disabledSkillNameSets(inventory.disabled),
): SkillVisibility {
  if (!entry.copies.some((copy) => copyAppliesToScope(copy, scope))) {
    return { checked: false, disabled: true, reason: scope === "global" ? "project" : "global" };
  }
  const key = normalizeSkillName(entry.name);
  const disabledHere = disabled[scope].has(key);
  if (scope === "global") return { checked: !disabledHere, disabled: false };
  const globalDisabled = disabled.global.has(key);
  const hasGlobalCopy = entry.copies.some((copy) => copy.scope !== "project");
  if (globalDisabled && hasGlobalCopy) {
    return { checked: false, disabled: true, reason: "global" };
  }
  return { checked: !disabledHere, disabled: false };
}

export function canEditEntry(entry: SkillManagerEntry): boolean {
  return entry.actionCopy !== null && entry.actionCopy.link === "real";
}

export function canDeleteEntry(entry: SkillManagerEntry): boolean {
  return entry.actionCopy !== null;
}

export function canCopyEntry(entry: SkillManagerEntry): boolean {
  return (
    entry.primaryCopy !== null &&
    entry.primaryCopy.readable !== false &&
    entry.primaryCopy.link !== "broken"
  );
}

export function canRevealEntry(entry: SkillManagerEntry): boolean {
  return entry.primaryCopy !== null;
}

function managerSectionForEntry(entry: SkillManagerEntry, scope: SkillScope) {
  if (entry.issues.length > 0) {
    return { key: "issues", title: "Needs attention", rank: 0 };
  }
  if (scope === "project" && entry.projectScoped) {
    return { key: "project", title: "Project skills", rank: 10_000 };
  }
  const origin = entry.primaryCopy?.origin;
  if (origin === "synara") {
    return { key: "portable", title: "Portable skills", rank: 1 };
  }
  const resolved = origin ?? "agents";
  return {
    key: `origin:${resolved}`,
    title: `From ${formatSkillOriginLabel(resolved)}`,
    rank: 2 + originRank(resolved),
  };
}

function buildManagerSections(
  entries: ReadonlyArray<SkillManagerEntry>,
  scope: SkillScope,
): SkillManagerSection[] {
  const sections = new Map<
    string,
    SkillManagerSection & { rank: number; entries: SkillManagerEntry[] }
  >();
  for (const entry of entries.toSorted(
    (left, right) =>
      left.displayName.localeCompare(right.displayName) || left.key.localeCompare(right.key),
  )) {
    const definition = managerSectionForEntry(entry, scope);
    const section = sections.get(definition.key);
    if (section) section.entries.push(entry);
    else sections.set(definition.key, { ...definition, entries: [entry] });
  }
  return [...sections.values()].toSorted(
    (left, right) => left.rank - right.rank || left.title.localeCompare(right.title),
  );
}

export function buildSkillManagerView(
  inventory: SkillInventoryResult,
  options: SkillManagerViewOptions,
) {
  // Inventory already resolves provider precedence and groups each name.
  const inScope = inventory.entries
    .map((entry) => buildManagerEntry(entry, options.scope))
    .filter((entry) => entry.primaryCopy !== null);
  const entries = filterSkillEntries(inScope, options.query).filter((entry) => {
    if (options.source && !entry.copies.some((copy) => copy.origin === options.source))
      return false;
    switch (options.filter) {
      case "editable":
        return entry.copies.some((copy) => copy.writable && copy.link === "real");
      case "duplicates":
        return entry.copies.length > 1;
      case "hidden":
        return entry.disabled;
      case "visible":
        return entry.visible;
      default:
        return true;
    }
  });

  return {
    entries,
    sections:
      options.query.trim() && entries.length
        ? [{ key: "results", title: "Search results", entries }]
        : buildManagerSections(entries, options.scope),
    empty: entries.length === 0,
  };
}
