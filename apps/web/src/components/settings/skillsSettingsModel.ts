// FILE: skillsSettingsModel.ts
// Purpose: Groups duplicate skill copies for Settings -> Skills so shared names render once,
//          and builds the pure view model for the cross-provider skill manager.
// Layer: Settings UI logic
// Exports: origin metadata, canonical skill grouping, section ordering, and manager view helpers.

import type {
  ProviderKind,
  ProviderSkillDescriptor,
  SkillCopy,
  SkillEntry,
  SkillInventoryResult,
  SkillIssue,
  SkillIssueCode,
  SkillRootOrigin,
  SkillRootStatus,
  SkillScope,
} from "@synara/contracts";
import { PROVIDER_DISPLAY_NAMES } from "@synara/contracts";
import { formatBytes } from "@synara/shared/formatBytes";
import { DEFAULT_PROVIDER_ORDER } from "~/providerOrdering";
import {
  rankProviderDiscoveryItems,
  type ProviderDiscoverySearchField,
} from "~/lib/providerDiscovery";

export interface SkillOriginInfo {
  readonly label: string;
  readonly provider: ProviderKind | null;
}

export interface SettingsSkillSource {
  readonly skill: ProviderSkillDescriptor;
  readonly origin: string;
  readonly originInfo: SkillOriginInfo;
}

export interface SettingsSkillGroup {
  readonly key: string;
  readonly displayName: string;
  readonly description: string;
  readonly primarySkill: ProviderSkillDescriptor;
  readonly providers: ReadonlyArray<ProviderKind>;
  readonly sources: ReadonlyArray<SettingsSkillSource>;
  readonly section: string;
}

export interface SettingsSkillSection {
  readonly key: string;
  readonly title: string;
  readonly groups: ReadonlyArray<SettingsSkillGroup>;
}

const SHARED_SKILLS_SECTION = "shared";
const PERSONAL_ORIGIN = "personal";
export const ORIGIN_SECTION_ORDER = [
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
export function skillOriginInfo(scope: string | undefined): SkillOriginInfo {
  switch (scope) {
    case "synara":
      return { label: "Synara", provider: null };
    case "codex":
      return { label: PROVIDER_DISPLAY_NAMES.codex, provider: "codex" };
    case "claude":
      return { label: PROVIDER_DISPLAY_NAMES.claudeAgent, provider: "claudeAgent" };
    case "cursor":
      return { label: PROVIDER_DISPLAY_NAMES.cursor, provider: "cursor" };
    case "devin":
      return { label: PROVIDER_DISPLAY_NAMES.devin, provider: "devin" };
    case "antigravity":
      return { label: PROVIDER_DISPLAY_NAMES.antigravity, provider: "antigravity" };
    case "grok":
      return { label: PROVIDER_DISPLAY_NAMES.grok, provider: "grok" };
    case "droid":
      return { label: PROVIDER_DISPLAY_NAMES.droid, provider: "droid" };
    case "opencode":
      return { label: PROVIDER_DISPLAY_NAMES.opencode, provider: "opencode" };
    case "pi":
      return { label: PROVIDER_DISPLAY_NAMES.pi, provider: "pi" };
    case "omp":
      return { label: PROVIDER_DISPLAY_NAMES.omp, provider: "omp" };
    case "agents":
      return { label: "Shared (.agents)", provider: null };
    case "project":
      return { label: "Project", provider: null };
    default:
      return { label: scope ?? "Personal", provider: null };
  }
}

export function providersForSkillOrigin(origin: string): ProviderKind[] {
  const provider = skillOriginInfo(origin).provider;
  return provider ? [provider] : [];
}

export function settingsSkillNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function skillDisplayName(skill: ProviderSkillDescriptor): string {
  return skill.interface?.displayName ?? skill.name;
}

export function providerDisplayName(provider: ProviderKind): string {
  return PROVIDER_DISPLAY_NAMES[provider];
}

export function sortProviderStack(providers: ReadonlyArray<ProviderKind>): ProviderKind[] {
  return providers.toSorted(
    (left, right) => DEFAULT_PROVIDER_ORDER.indexOf(left) - DEFAULT_PROVIDER_ORDER.indexOf(right),
  );
}

function originRank(origin: string): number {
  const index = (ORIGIN_SECTION_ORDER as readonly string[]).indexOf(origin);
  return index >= 0 ? index : ORIGIN_SECTION_ORDER.length;
}

function sourceSortKey(source: SettingsSkillSource): string {
  return `${originRank(source.origin).toString().padStart(2, "0")}\u0000${source.skill.path}`;
}

function sectionTitle(section: string): string {
  if (section === SHARED_SKILLS_SECTION) {
    return "Shared skills";
  }
  return `From ${skillOriginInfo(section).label}`;
}

function sectionRank(section: string): number {
  if (section === SHARED_SKILLS_SECTION) {
    return -1;
  }
  return originRank(section);
}

// Creates one canonical row per normalized skill name. Duplicate provider copies
// stay visible as sources instead of letting the first origin hide the rest.
export function buildSettingsSkillGroups(
  skills: ReadonlyArray<ProviderSkillDescriptor>,
): SettingsSkillGroup[] {
  const groups = new Map<string, SettingsSkillSource[]>();
  for (const skill of skills) {
    const key = settingsSkillNameKey(skill.name);
    const origin = skill.scope ?? PERSONAL_ORIGIN;
    const source: SettingsSkillSource = {
      skill,
      origin,
      originInfo: skillOriginInfo(origin),
    };
    groups.set(key, [...(groups.get(key) ?? []), source]);
  }

  return [...groups.entries()]
    .map(([key, unsortedSources]): SettingsSkillGroup | null => {
      const sources = unsortedSources.toSorted((left, right) =>
        sourceSortKey(left).localeCompare(sourceSortKey(right)),
      );
      const primarySkill = sources[0]?.skill;
      if (!primarySkill) {
        return null;
      }
      const providers = sortProviderStack(
        sources
          .flatMap((source) => providersForSkillOrigin(source.origin))
          .filter((provider, index, all) => all.indexOf(provider) === index),
      );
      const section =
        sources.length > 1 ? SHARED_SKILLS_SECTION : (sources[0]?.origin ?? PERSONAL_ORIGIN);
      const description =
        primarySkill.interface?.shortDescription ?? primarySkill.description ?? "No description.";
      return {
        key,
        displayName: skillDisplayName(primarySkill),
        description,
        primarySkill,
        providers,
        sources,
        section,
      } satisfies SettingsSkillGroup;
    })
    .filter((group): group is SettingsSkillGroup => group !== null)
    .toSorted((left, right) => left.displayName.localeCompare(right.displayName));
}

/** Sections from already-built groups, so callers that need both do not run the grouping twice. */
export function buildSettingsSkillSectionsFromGroups(
  groups: ReadonlyArray<SettingsSkillGroup>,
): SettingsSkillSection[] {
  const sections = new Map<string, SettingsSkillGroup[]>();
  for (const group of groups) {
    sections.set(group.section, [...(sections.get(group.section) ?? []), group]);
  }

  return [...sections.entries()]
    .map(([key, groups]) => ({
      key,
      title: sectionTitle(key),
      groups,
    }))
    .toSorted((left, right) => sectionRank(left.key) - sectionRank(right.key));
}

// ── Skill manager view model ─────────────────────────────────────────
// Pure helpers for the cross-provider skill manager. No React state and no
// inventory fetching here: callers pass SkillInventoryResult and render the view.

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

export interface SkillManagerCopy {
  readonly id: string;
  readonly rootId: string;
  readonly name: string;
  readonly path: string;
  readonly directory: string;
  readonly scope: SkillScope;
  readonly origin: SkillRootOrigin;
  readonly originLabel: string;
  readonly provider: ProviderKind | null;
  readonly providerLabel: string | null;
  readonly active: boolean;
  readonly label: "Active" | "Shadowed";
  readonly visible: boolean;
  readonly enabled: boolean;
  readonly writable: boolean;
  readonly version: string | null;
  readonly link: SkillCopy["link"];
  readonly sizeBytes: number;
  readonly sizeLabel: string;
  readonly shadowedBy: string | null;
  readonly issues: ReadonlyArray<SkillIssue>;
}

export interface SkillManagerEntry {
  readonly key: string;
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  readonly copies: ReadonlyArray<SkillManagerCopy>;
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly writable: boolean;
  readonly primaryCopy: SkillManagerCopy | null;
  readonly actionCopy: SkillManagerCopy | null;
  readonly providers: ReadonlyArray<ProviderKind>;
  readonly origins: ReadonlyArray<SkillRootOrigin>;
  readonly issues: ReadonlyArray<SkillIssue>;
  readonly status: SkillManagerEntryStatus;
  readonly projectScoped: boolean;
  readonly sizeLabel: string;
}

export interface SkillManagerSection {
  readonly key: string;
  readonly title: string;
  readonly entries: ReadonlyArray<SkillManagerEntry>;
}

export interface SkillManagerCounts {
  readonly total: number;
  readonly visible: number;
  readonly hidden: number;
  readonly issues: number;
  readonly copies: number;
}

export interface SkillManagerView {
  readonly entries: ReadonlyArray<SkillManagerEntry>;
  readonly sections: ReadonlyArray<SkillManagerSection>;
  readonly counts: SkillManagerCounts;
  readonly diagnostics: ReadonlyArray<SkillIssue>;
  readonly empty: boolean;
}

export interface SkillManagerViewOptions {
  readonly query: string;
  readonly scope: SkillScope;
  readonly selectedProvider?: ProviderKind | undefined;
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
  switch (origin) {
    case "synara":
      return "Synara";
    case "codex":
      return PROVIDER_DISPLAY_NAMES.codex;
    case "claude":
      return PROVIDER_DISPLAY_NAMES.claudeAgent;
    case "cursor":
      return PROVIDER_DISPLAY_NAMES.cursor;
    case "grok":
      return PROVIDER_DISPLAY_NAMES.grok;
    case "factory":
      return "Factory";
    case "opencode":
      return PROVIDER_DISPLAY_NAMES.opencode;
    case "pi":
      return PROVIDER_DISPLAY_NAMES.pi;
    case "devin":
      return PROVIDER_DISPLAY_NAMES.devin;
    case "omp":
      return PROVIDER_DISPLAY_NAMES.omp;
    case "agents":
      return "Shared (.agents)";
    case "claudePlugin":
      return "Claude plugins";
    case "project":
      return "Project";
  }
}

export function formatSkillRootLabel(root: Pick<SkillRootStatus, "origin" | "scope">): string {
  return `${formatSkillOriginLabel(root.origin)} (${root.scope})`;
}

function copyProvider(copy: Pick<SkillCopy, "origin" | "provider">): ProviderKind | null {
  return copy.provider ?? skillOriginInfo(copy.origin).provider;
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

function issueLocationKey(issue: SkillIssue): string {
  if (issue.path) return `path:${issue.path}`;
  if (issue.skillName) return `skill:${settingsSkillNameKey(issue.skillName)}`;
  if (issue.rootId) return `root:${issue.rootId}`;
  return `message:${issue.code}:${issue.message}`;
}

function staleDisabledIssues(inventory: SkillInventoryResult): SkillIssue[] {
  const knownNames = new Set(inventory.entries.map((entry) => settingsSkillNameKey(entry.name)));
  const reportedNames = new Set(
    inventory.diagnostics
      .filter((issue) => issue.code === "stale-disabled" && issue.skillName)
      .map((issue) => settingsSkillNameKey(issue.skillName!)),
  );
  const issues: SkillIssue[] = [];
  for (const scope of ["global", "project"] as const) {
    for (const name of inventory.disabled[scope]) {
      const trimmed = name.trim();
      const key = settingsSkillNameKey(trimmed);
      if (!trimmed || knownNames.has(key) || reportedNames.has(key)) continue;
      issues.push({
        code: "stale-disabled",
        severity: "warning",
        message: `Disabled skill "${trimmed}" no longer exists in the ${scope} scope.`,
        skillName: trimmed,
      });
    }
  }
  return issues;
}

export function buildSkillIssueSummary(inventory: SkillInventoryResult): SkillIssueSummaryItem[] {
  const allIssues = dedupeIssues([
    ...inventory.diagnostics,
    ...inventory.entries.flatMap((entry) => [
      ...entry.issues,
      ...entry.copies.flatMap((c) => c.issues),
    ]),
    ...staleDisabledIssues(inventory),
  ]);

  const groups = new Map<SkillIssueCode, SkillIssue[]>();
  for (const issue of allIssues) {
    groups.set(issue.code, [...(groups.get(issue.code) ?? []), issue]);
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

function dedupeCopies(copies: ReadonlyArray<SkillCopy>): SkillCopy[] {
  const seen = new Set<string>();
  const result: SkillCopy[] = [];
  for (const copy of copies) {
    const identity = `${copy.id}\u0000${copy.path}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(copy);
  }
  return result;
}

// The server already groups copies by name; merge only when a split row shows up
// so the manager never renders the same skill twice.
function mergeInventoryEntries(entries: ReadonlyArray<SkillEntry>): SkillEntry[] {
  const byName = new Map<string, SkillEntry>();
  for (const entry of entries) {
    const key = settingsSkillNameKey(entry.name);
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, entry);
      continue;
    }
    const displayName = existing.displayName ?? entry.displayName;
    const description = existing.description ?? entry.description;
    const activeCopyId = existing.activeCopyId ?? entry.activeCopyId;
    byName.set(key, {
      key: existing.key,
      name: existing.name,
      disabled: existing.disabled && entry.disabled,
      copies: dedupeCopies([...existing.copies, ...entry.copies]),
      issues: dedupeIssues([...existing.issues, ...entry.issues]),
      ...(displayName !== undefined ? { displayName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(activeCopyId !== undefined ? { activeCopyId } : {}),
    });
  }
  return [...byName.values()];
}

function copySortKey(copy: SkillManagerCopy): string {
  const activeRank = copy.visible ? 0 : 1;
  const activeCopyRank = copy.active ? 0 : activeRank;
  return `${activeCopyRank.toString()}\u0000${originRank(copy.origin)
    .toString()
    .padStart(2, "0")}\u0000${copy.path}`;
}

// Edit and delete act on one writable copy. Prefer a real file, then the copy
// that belongs to the scope the user is looking at, so a project view never
// silently edits the global copy of the same skill (or the reverse).
function pickActionCopy(
  copies: ReadonlyArray<SkillManagerCopy>,
  scope: SkillScope,
): SkillManagerCopy | null {
  const scopeRank = (copy: SkillManagerCopy): number => {
    if (scope === "project") return copy.scope === "project" ? 0 : 1;
    return copy.scope === "global" ? 0 : 1;
  };
  const writable = copies
    .filter((copy) => copy.writable)
    .toSorted(
      (left, right) =>
        (left.link === "real" ? 0 : 1) - (right.link === "real" ? 0 : 1) ||
        scopeRank(left) - scopeRank(right),
    );
  return writable[0] ?? null;
}

function buildManagerCopy(copy: SkillCopy): SkillManagerCopy {
  const provider = copyProvider(copy);
  return {
    id: copy.id,
    rootId: copy.rootId,
    name: copy.name,
    path: copy.path,
    directory: copy.directory,
    scope: copy.scope,
    origin: copy.origin,
    originLabel: formatSkillOriginLabel(copy.origin),
    provider,
    providerLabel: provider ? providerDisplayName(provider) : null,
    active: copy.active,
    label: copy.active ? "Active" : "Shadowed",
    visible: copy.visible,
    enabled: copy.enabled,
    writable: copy.writable,
    version: copy.version ?? null,
    link: copy.link,
    sizeBytes: copy.sizeBytes,
    sizeLabel: formatBytes(copy.sizeBytes),
    shadowedBy: copy.shadowedBy ?? null,
    issues: copy.issues,
  };
}

function pickPrimaryCopy(
  copies: ReadonlyArray<SkillManagerCopy>,
  scope: SkillScope,
  selectedProvider: ProviderKind | undefined,
): SkillManagerCopy | null {
  const inScope = copies.filter((copy) => copyAppliesToScope(copy, scope));
  const pool = inScope.length > 0 ? inScope : copies;
  const providerMatches = selectedProvider
    ? pool.filter((copy) => copy.provider === selectedProvider)
    : [];
  const ranked = providerMatches.length > 0 ? providerMatches : pool;
  return (
    ranked.find((copy) => copy.active) ?? ranked.find((copy) => copy.visible) ?? ranked[0] ?? null
  );
}

function buildManagerEntry(
  entry: SkillEntry,
  scope: SkillScope,
  selectedProvider?: ProviderKind,
): SkillManagerEntry {
  const copies = entry.copies
    .map(buildManagerCopy)
    .toSorted((left, right) => copySortKey(left).localeCompare(copySortKey(right)));
  const applicableCopies = copies.filter((copy) => copyAppliesToScope(copy, scope));
  const visible = applicableCopies.some((copy) => copy.visible);
  const primaryCopy = pickPrimaryCopy(copies, scope, selectedProvider);
  const actionCopy = pickActionCopy(copies, scope);
  const providers = sortProviderStack(
    copies
      .flatMap((copy) => (copy.provider ? [copy.provider] : []))
      .filter((provider, index, all) => all.indexOf(provider) === index),
  );
  const origins = copies
    .map((copy) => copy.origin)
    .filter((origin, index, all) => all.indexOf(origin) === index)
    .toSorted((left, right) => originRank(left) - originRank(right));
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
    writable: primaryCopy?.writable ?? false,
    primaryCopy,
    actionCopy,
    providers,
    origins,
    issues: dedupeIssues([...entry.issues, ...copies.flatMap((copy) => copy.issues)]),
    status,
    projectScoped: copies.some((copy) => isProjectScopedCopy(copy)),
    sizeLabel: formatBytes(copies.reduce((total, copy) => total + copy.sizeBytes, 0)),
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
    {
      value: entry.copies.map((copy) => copy.path).join(" "),
      weight: SKILL_SEARCH_TERTIARY_WEIGHT,
    },
    {
      value: entry.copies.map((copy) => copy.directory).join(" "),
      weight: SKILL_SEARCH_TERTIARY_WEIGHT,
    },
    {
      value: entry.origins.map((origin) => formatSkillOriginLabel(origin)).join(" "),
      weight: SKILL_SEARCH_TERTIARY_WEIGHT,
    },
    {
      value: entry.providers.map((provider) => providerDisplayName(provider)).join(" "),
      weight: SKILL_SEARCH_TERTIARY_WEIGHT,
    },
    ...entry.copies.map((copy) => ({
      value: copy.name,
      weight: SKILL_SEARCH_TERTIARY_WEIGHT,
    })),
  ];
}

export function filterSkillEntries(
  entries: ReadonlyArray<SkillManagerEntry>,
  query: string,
): SkillManagerEntry[] {
  return rankProviderDiscoveryItems(entries, query, buildEntrySearchFields);
}

export function skillVisibilityForScope(
  inventory: SkillInventoryResult,
  entry: SkillManagerEntry,
  scope: SkillScope,
): SkillVisibility {
  const key = settingsSkillNameKey(entry.name);
  const globalDisabled = inventory.disabled.global.some(
    (name) => settingsSkillNameKey(name) === key,
  );
  const projectDisabled = inventory.disabled.project.some(
    (name) => settingsSkillNameKey(name) === key,
  );
  const scopeCopies = entry.copies.filter((copy) => copyAppliesToScope(copy, scope));
  if (scopeCopies.length === 0) {
    return { checked: false, disabled: true, reason: scope === "global" ? "project" : "global" };
  }
  if (scope === "global") {
    return { checked: !globalDisabled, disabled: false };
  }
  // A global hide cannot be undone by a project-only override when the skill
  // really has a global copy. A stale global name must not trap a project-only
  // skill; the project toggle clears that stale entry instead.
  const hasGlobalCopy = entry.copies.some((copy) => copy.scope !== "project");
  if (globalDisabled) {
    if (hasGlobalCopy) {
      return { checked: false, disabled: true, reason: "global" };
    }
    // The skill has no global copy. Its stale global name still hides the
    // project copy, so show it off and let the project toggle clear the name.
    return { checked: false, disabled: false };
  }
  return { checked: !projectDisabled, disabled: false };
}

export function canEditEntry(entry: SkillManagerEntry): boolean {
  return entry.actionCopy !== null && entry.actionCopy.link === "real";
}

export function canDeleteEntry(entry: SkillManagerEntry): boolean {
  return entry.actionCopy !== null;
}

export function canCopyEntry(entry: SkillManagerEntry): boolean {
  return entry.primaryCopy !== null && entry.primaryCopy.link !== "broken";
}

export function canRevealEntry(entry: SkillManagerEntry): boolean {
  return entry.primaryCopy !== null;
}

interface ManagerSectionDefinition {
  readonly key: string;
  readonly title: string;
  readonly rank: number;
}

function managerSectionForEntry(
  entry: SkillManagerEntry,
  scope: SkillScope,
): ManagerSectionDefinition {
  if (entry.issues.length > 0) {
    return { key: "issues", title: "Needs attention", rank: 0 };
  }
  if (scope === "project" && entry.projectScoped) {
    return { key: "project", title: "Project skills", rank: 10_000 };
  }
  const origin = entry.primaryCopy?.origin ?? entry.origins[0];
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
  const sections = new Map<string, { title: string; rank: number; entries: SkillManagerEntry[] }>();
  for (const entry of entries) {
    const definition = managerSectionForEntry(entry, scope);
    const existing = sections.get(definition.key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      sections.set(definition.key, {
        title: definition.title,
        rank: definition.rank,
        entries: [entry],
      });
    }
  }

  return [...sections.entries()]
    .map(([key, section]) => ({
      key,
      title: section.title,
      rank: section.rank,
      entries: section.entries.toSorted(
        (left, right) =>
          left.displayName.localeCompare(right.displayName) || left.key.localeCompare(right.key),
      ),
    }))
    .toSorted((left, right) => left.rank - right.rank || left.title.localeCompare(right.title))
    .map((section) => ({ key: section.key, title: section.title, entries: section.entries }));
}

export function buildSkillManagerView(
  inventory: SkillInventoryResult,
  options: SkillManagerViewOptions,
): SkillManagerView {
  const allEntries = mergeInventoryEntries(inventory.entries)
    .map((entry) => buildManagerEntry(entry, options.scope, options.selectedProvider))
    .filter((entry) => entry.copies.length > 0);

  const scopeEntries =
    options.scope === "project"
      ? allEntries
      : allEntries.filter((entry) => entry.copies.some((copy) => !isProjectScopedCopy(copy)));

  const providerEntries = options.selectedProvider
    ? scopeEntries.filter((entry) =>
        entry.copies.some((copy) => copy.provider === options.selectedProvider),
      )
    : scopeEntries;

  const entries = filterSkillEntries(providerEntries, options.query);

  const diagnostics = dedupeIssues([
    ...inventory.diagnostics,
    ...staleDisabledIssues(inventory),
    ...providerEntries.flatMap((entry) => entry.issues),
  ]);
  const uniqueIssueLocations = new Set(diagnostics.map(issueLocationKey));

  return {
    entries,
    sections: buildManagerSections(entries, options.scope),
    counts: {
      total: providerEntries.length,
      visible: entries.length,
      hidden: entries.filter((entry) => entry.disabled).length,
      issues: uniqueIssueLocations.size,
      copies: providerEntries.reduce((total, entry) => total + entry.copies.length, 0),
    },
    diagnostics,
    empty: entries.length === 0,
  };
}
