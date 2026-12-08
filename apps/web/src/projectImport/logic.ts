// FILE: logic.ts
// Purpose: Pure selection, filtering, counting and queue rules for project import:
//          which projects are listed, what a selection holds, and the one request per
//          conversation the importer sends.
// Layer: Web domain helper (no React, no I/O)

import type {
  ImportProjectInput,
  ProjectImportProject,
  ProjectImportProvider,
  ProjectImportSessionHit,
  ProjectImportSourceSummary,
  ProjectImportCatalogThread,
  ProviderInstanceId,
} from "@synara/contracts";
import { PROJECT_IMPORT_RECENT_WINDOW_MS } from "@synara/shared/projectImport";

export const IMPORT_PROVIDERS: readonly ProjectImportProvider[] = ["codex", "claudeAgent", "devin"];
export const IMPORT_PROVIDER_LABELS: Record<ProjectImportProvider, string> = {
  codex: "Codex",
  claudeAgent: "Claude Code",
  devin: "Devin",
};

/** "Claude Code", or "Claude Code · Work" for a non-default account. */
export function projectImportAccountName(entry: {
  readonly provider: ProjectImportProvider;
  readonly accountLabel?: string | undefined;
}): string {
  const provider = IMPORT_PROVIDER_LABELS[entry.provider];
  return entry.accountLabel ? `${provider} · ${entry.accountLabel}` : provider;
}

/**
 * The account each store's copies continue with, keyed by the account the
 * conversations were found in. Only choices that differ from that account.
 */
export type ProjectImportDestinations = ReadonlyMap<string, ProviderInstanceId>;

/** Whether a store offers a choice of account to continue with. */
export function hasProjectImportDestinationChoice(source: ProjectImportSourceSummary): boolean {
  return source.enabled && source.sessionCount > 0 && source.destinations.length > 1;
}

/** Keeps the choices the latest scan still allows; anything else falls back to the default. */
export function effectiveProjectImportDestinations(
  sources: readonly ProjectImportSourceSummary[],
  choices: ProjectImportDestinations,
): ProjectImportDestinations {
  const effective = new Map<string, ProviderInstanceId>();
  for (const source of sources) {
    const chosen = choices.get(source.providerInstanceId);
    if (
      chosen !== undefined &&
      chosen !== source.providerInstanceId &&
      source.destinations.some((destination) => destination.providerInstanceId === chosen)
    ) {
      effective.set(source.providerInstanceId, chosen);
    }
  }
  return effective;
}

export function projectImportItemKey(projectKey: string, threadKey: string | null): string {
  return JSON.stringify([projectKey, threadKey]);
}

/**
 * One project's selection. `all` holds every conversation left to import except
 * `keys`, including the ones not loaded yet; otherwise only the conversations in `keys`.
 */
export interface ProjectImportPick {
  readonly all: boolean;
  readonly keys: ReadonlySet<string>;
}
export type ProjectImportPicks = ReadonlyMap<string, ProjectImportPick>;

/** What the current filters let through: the checked accounts, and archived conversations. */
export interface ProjectImportScope {
  readonly sources: ReadonlySet<string>;
  readonly includeArchived: boolean;
}

export type ProjectImportView = "recent" | "all" | "archived";

const PICK_ALL: ProjectImportPick = { all: true, keys: new Set() };

/** A folder without conversations that is not in Synara yet: selecting it links the folder. */
export function isProjectImportLinkOnly(project: ProjectImportProject): boolean {
  return project.threadCount === 0 && project.existingProjectId === null;
}

export function isRecentProjectImport(project: ProjectImportProject, now: number): boolean {
  if (project.lastActiveAt === null) return false;
  const lastActive = Date.parse(project.lastActiveAt);
  return Number.isFinite(lastActive) && lastActive >= now - PROJECT_IMPORT_RECENT_WINDOW_MS;
}

export function isPendingProjectImportThread(
  thread: ProjectImportCatalogThread,
  scope: ProjectImportScope,
): boolean {
  return (
    !thread.alreadyImported &&
    scope.sources.has(thread.providerInstanceId) &&
    (scope.includeArchived || !thread.archived)
  );
}

/** Conversations (or the one folder link) still to import within the scope, loaded or not. */
export function pendingProjectImportCount(
  project: ProjectImportProject,
  scope: ProjectImportScope,
  completeThreads?: readonly ProjectImportCatalogThread[],
): number {
  if (isProjectImportLinkOnly(project)) return 1;
  if (completeThreads) {
    return completeThreads.filter((thread) => isPendingProjectImportThread(thread, scope)).length;
  }
  let count = 0;
  for (const account of project.pendingByAccount) {
    if (!scope.sources.has(account.providerInstanceId)) continue;
    count += account.active + (scope.includeArchived ? account.archived : 0);
  }
  return count;
}

export function isProjectImportThreadPicked(
  pick: ProjectImportPick | undefined,
  threadKey: string,
): boolean {
  if (!pick) return false;
  return pick.all ? !pick.keys.has(threadKey) : pick.keys.has(threadKey);
}

/** Selected items of one project; `threads` are the conversations loaded so far. */
export function selectedProjectImportCount(
  project: ProjectImportProject,
  threads: readonly ProjectImportCatalogThread[],
  pick: ProjectImportPick | undefined,
  scope: ProjectImportScope,
  scan?: {
    readonly project: ProjectImportProject;
    readonly threads: readonly ProjectImportCatalogThread[];
  } | null,
): number {
  if (!pick) return 0;
  if (isProjectImportLinkOnly(project)) return 1;
  const pending = threads.filter((thread) => isPendingProjectImportThread(thread, scope));
  const picked = pending.filter((thread) => isProjectImportThreadPicked(pick, thread.key)).length;
  if (!pick.all || scan === null) return picked;
  // Exact hits may be outside the scan. Until paging finishes, subtract only
  // exclusions we can match to a scanned row, and count known checked rows.
  const scanned = scan?.threads ?? threads;
  const excluded = scanned.filter(
    (thread) => isPendingProjectImportThread(thread, scope) && pick.keys.has(thread.key),
  ).length;
  return Math.max(picked, pendingProjectImportCount(scan?.project ?? project, scope) - excluded);
}

/** Recommended projects start selected as a whole; every other project starts unselected. */
export function recommendedProjectImportPicks(
  projects: readonly ProjectImportProject[],
): ProjectImportPicks {
  return new Map(
    projects.flatMap((project) => (project.recommended ? [[project.key, PICK_ALL] as const] : [])),
  );
}

export function setProjectImportPicked(
  picks: ProjectImportPicks,
  projectKey: string,
  checked: boolean,
): ProjectImportPicks {
  const next = new Map(picks);
  if (checked) next.set(projectKey, PICK_ALL);
  else next.delete(projectKey);
  return next;
}

export function setProjectImportThreadPicked(
  picks: ProjectImportPicks,
  projectKey: string,
  threadKey: string,
  checked: boolean,
): ProjectImportPicks {
  const current = picks.get(projectKey) ?? { all: false, keys: new Set<string>() };
  const keys = new Set(current.keys);
  // In an "all" pick the keys are exclusions, so checking removes one.
  if (checked === current.all) keys.delete(threadKey);
  else keys.add(threadKey);
  const next = new Map(picks);
  if (!current.all && keys.size === 0) next.delete(projectKey);
  else next.set(projectKey, { all: current.all, keys });
  return next;
}

/** Drops picks for projects that are no longer listed, keeping the rest unchanged. */
export function retainProjectImportPicks(
  picks: ProjectImportPicks,
  projects: readonly ProjectImportProject[],
): ProjectImportPicks {
  const keys = new Set(projects.map((project) => project.key));
  return new Map([...picks].filter(([projectKey]) => keys.has(projectKey)));
}

/** The accounts a project's conversations came from, as far as the catalog shows. */
function projectImportAccounts(project: ProjectImportProject): ReadonlySet<string> {
  return new Set([
    ...project.threads.map((thread) => thread.providerInstanceId as string),
    ...project.pendingByAccount.map((account) => account.providerInstanceId as string),
  ]);
}

export function visibleProjectImports(
  projects: readonly ProjectImportProject[],
  options: {
    readonly view: ProjectImportView;
    readonly sources: ReadonlySet<string>;
    readonly query: string;
    /** Projects a conversation-ID lookup resolved to; null when the query is not an ID. */
    readonly matchedProjectKeys: ReadonlySet<string> | null;
    readonly now: number;
  },
): ProjectImportProject[] {
  const needle = options.query.trim().toLocaleLowerCase();
  return projects.filter((project) => {
    const accounts = projectImportAccounts(project);
    if (accounts.size > 0 && ![...accounts].some((account) => options.sources.has(account)))
      return false;
    if (options.view === "recent" && !isRecentProjectImport(project, options.now)) return false;
    if (options.view === "archived" && project.archivedCount === 0) return false;
    if (options.matchedProjectKeys) return options.matchedProjectKeys.has(project.key);
    return (
      !needle || `${project.title} ${project.workspaceRoot}`.toLocaleLowerCase().includes(needle)
    );
  });
}

export interface ProjectImportQueueItem {
  readonly key: string;
  readonly projectKey: string;
  readonly projectTitle: string;
  /** Empty for a folder link or an untitled conversation; the caller names it. */
  readonly threadTitle: string | null;
  readonly workspaceRoot: string;
  readonly input: ImportProjectInput;
}

/** One request: one conversation, or the folder link of a project without conversations. */
export function projectImportQueueItem(
  project: ProjectImportProject,
  thread: ProjectImportCatalogThread | null,
  relinkedRoot?: string,
  destinations?: ProjectImportDestinations,
): ProjectImportQueueItem {
  const workspaceRoot = relinkedRoot?.trim();
  const destination = thread ? destinations?.get(thread.providerInstanceId) : undefined;
  return {
    key: projectImportItemKey(project.key, thread?.key ?? null),
    projectKey: project.key,
    projectTitle: project.title,
    threadTitle: thread ? thread.title : null,
    workspaceRoot: workspaceRoot || project.workspaceRoot,
    input: {
      projectKey: project.key,
      threadKey: thread?.key ?? null,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      spaceId: null,
      // Lets a server whose catalog expired re-resolve this one conversation.
      ...(thread?.externalId
        ? {
            session: {
              provider: thread.provider,
              providerInstanceId: thread.providerInstanceId,
              externalId: thread.externalId,
            },
          }
        : {}),
      ...(destination !== undefined ? { destinationProviderInstanceId: destination } : {}),
    },
  };
}

/** Whether importing a pick needs the project's conversations beyond the loaded ones. */
export function projectImportPickNeedsAllThreads(
  project: ProjectImportProject,
  threads: readonly ProjectImportCatalogThread[],
  pick: ProjectImportPick,
  scope: ProjectImportScope,
): boolean {
  const total = scope.includeArchived
    ? project.threadCount
    : project.threadCount - project.archivedCount;
  const loaded = scope.includeArchived
    ? threads.length
    : threads.filter((thread) => !thread.archived).length;
  return pick.all && loaded < total;
}

/** The queue for one project; `threads` must be complete when the pick is `all`. */
export function projectImportPickItems(
  project: ProjectImportProject,
  threads: readonly ProjectImportCatalogThread[],
  pick: ProjectImportPick | undefined,
  scope: ProjectImportScope,
  relinkedRoot?: string,
  destinations?: ProjectImportDestinations,
): ProjectImportQueueItem[] {
  if (!pick) return [];
  if (isProjectImportLinkOnly(project))
    return [projectImportQueueItem(project, null, relinkedRoot)];
  const seen = new Set<string>();
  return threads.flatMap((thread) => {
    if (seen.has(thread.key)) return [];
    seen.add(thread.key);
    return isPendingProjectImportThread(thread, scope) &&
      isProjectImportThreadPicked(pick, thread.key)
      ? [projectImportQueueItem(project, thread, relinkedRoot, destinations)]
      : [];
  });
}

/** Newest-first union of the inline conversations and later pages, without duplicates. */
export function mergeProjectImportThreads(
  ...lists: ReadonlyArray<readonly ProjectImportCatalogThread[]>
): ProjectImportCatalogThread[] {
  const seen = new Set<string>();
  return lists.flat().filter((thread) => {
    if (seen.has(thread.key)) return false;
    seen.add(thread.key);
    return true;
  });
}

/** Exact lookup may reach conversations outside both the inline preview and the capped scan. */
export function withExactProjectImportHits(
  projects: readonly ProjectImportProject[],
  hits: Iterable<ProjectImportSessionHit>,
): ProjectImportProject[] {
  const grouped = new Map<
    string,
    { project: ProjectImportSessionHit["project"]; threads: ProjectImportCatalogThread[] }
  >();
  for (const { project, thread } of hits) {
    const group = grouped.get(project.key);
    if (group) group.threads.push(thread);
    else grouped.set(project.key, { project, threads: [thread] });
  }
  const existing = new Map(projects.map((project) => [project.key, project]));
  for (const { project, threads: found } of grouped.values()) {
    const catalogProject = existing.get(project.key);
    const threads = mergeProjectImportThreads(catalogProject?.threads ?? [], found);
    const knownPending = new Map<ProviderInstanceId, { active: number; archived: number }>();
    for (const thread of threads) {
      if (thread.alreadyImported) continue;
      const count = knownPending.get(thread.providerInstanceId) ?? { active: 0, archived: 0 };
      count[thread.archived ? "archived" : "active"] += 1;
      knownPending.set(thread.providerInstanceId, count);
    }
    // Keep scan totals for unloaded rows, with exact matches as a known lower bound.
    for (const account of catalogProject?.pendingByAccount ?? []) {
      const known = knownPending.get(account.providerInstanceId);
      knownPending.set(account.providerInstanceId, {
        active: Math.max(account.active, known?.active ?? 0),
        archived: Math.max(account.archived, known?.archived ?? 0),
      });
    }
    let lastActiveAt = catalogProject?.lastActiveAt ?? null;
    for (const thread of threads) {
      if (lastActiveAt === null || thread.updatedAt > lastActiveAt) lastActiveAt = thread.updatedAt;
    }
    existing.set(project.key, {
      ...project,
      ...catalogProject,
      threads,
      lastActiveAt,
      providers: [
        ...new Set([
          ...(catalogProject?.providers ?? []),
          ...found.map(({ provider }) => provider),
        ]),
      ],
      threadCount: Math.max(catalogProject?.threadCount ?? 0, threads.length),
      archivedCount: Math.max(
        catalogProject?.archivedCount ?? 0,
        threads.filter((thread) => thread.archived).length,
      ),
      importedCount: Math.max(
        catalogProject?.importedCount ?? 0,
        threads.filter((thread) => thread.alreadyImported).length,
      ),
      pendingByAccount: [...knownPending].map(([providerInstanceId, count]) => ({
        providerInstanceId,
        ...count,
      })),
      worktreeCount: catalogProject?.worktreeCount ?? 0,
      recommended: catalogProject?.recommended ?? false,
      suggestedWorkspaceRoot: catalogProject?.suggestedWorkspaceRoot ?? null,
    });
  }
  return [...existing.values()];
}
