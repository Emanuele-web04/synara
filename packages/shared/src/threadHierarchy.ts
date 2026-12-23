import {
  threadHasInFlightTurn,
  type GroupThreadLatestTurnView,
  type GroupThreadSessionView,
} from "./groupThreadState";

interface HierarchyThread {
  readonly id: string;
  readonly parentThreadId?: string | null | undefined;
  readonly creationSource?: string | null | undefined;
  readonly sourceThreadId?: string | null | undefined;
}

export function isAgentCreatedChildThread(thread: HierarchyThread): boolean {
  return (
    thread.creationSource === "synara_mcp" &&
    thread.sourceThreadId !== null &&
    thread.sourceThreadId !== undefined &&
    thread.sourceThreadId !== thread.id
  );
}

// Subagent threads are reachable only through their parent; visited tracking keeps corrupted self- or cyclic links from hanging the caller.
export function collectSubagentDescendants<T extends HierarchyThread>(
  threads: readonly T[],
  rootThreadId: T["id"],
): T[] {
  return collectThreadFamilyDescendants(threads, rootThreadId, () => false);
}

function link<T>(index: Map<string, T[]>, key: string, thread: T): void {
  const siblings = index.get(key);
  if (siblings === undefined) {
    index.set(key, [thread]);
  } else {
    siblings.push(thread);
  }
}

export function collectThreadFamilyDescendants<T extends HierarchyThread>(
  threads: readonly T[],
  rootThreadId: T["id"],
  followAgentCreatedChild: (child: T, creator: T) => boolean,
): T[] {
  return createThreadFamilyCollector(threads, followAgentCreatedChild)(rootThreadId);
}

export function createThreadFamilyCollector<T extends HierarchyThread>(
  threads: readonly T[],
  followAgentCreatedChild: (child: T, creator: T) => boolean,
): (rootThreadId: T["id"]) => T[] {
  const threadById = new Map<string, T>();
  const subagentsByParentId = new Map<string, T[]>();
  const agentCreatedByCreatorId = new Map<string, T[]>();
  for (const thread of threads) {
    threadById.set(thread.id, thread);
    const parentThreadId = thread.parentThreadId ?? null;
    if (parentThreadId !== null) {
      link(subagentsByParentId, parentThreadId, thread);
    } else if (isAgentCreatedChildThread(thread) && thread.sourceThreadId) {
      link(agentCreatedByCreatorId, thread.sourceThreadId, thread);
    }
  }

  return (rootThreadId) => {
    const descendants: T[] = [];
    const visitedThreadIds = new Set<string>([rootThreadId]);
    const queue: string[] = [rootThreadId];
    const visit = (child: T) => {
      if (visitedThreadIds.has(child.id)) {
        return;
      }
      visitedThreadIds.add(child.id);
      descendants.push(child);
      queue.push(child.id);
    };
    for (let index = 0; index < queue.length; index += 1) {
      const parentThreadId = queue[index];
      if (parentThreadId === undefined) {
        break;
      }
      for (const child of subagentsByParentId.get(parentThreadId) ?? []) {
        visit(child);
      }
      const creator = threadById.get(parentThreadId);
      if (creator === undefined) {
        continue;
      }
      for (const child of agentCreatedByCreatorId.get(parentThreadId) ?? []) {
        if (!visitedThreadIds.has(child.id) && followAgentCreatedChild(child, creator)) {
          visit(child);
        }
      }
    }
    return descendants;
  };
}

export interface ArchiveCascadeThread extends HierarchyThread {
  readonly projectId: string;
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly isPinned?: boolean | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly usageLimitRecovery?: unknown;
  readonly hasUsageLimitRecovery?: boolean | undefined;
  readonly claudeCacheReview?: unknown;
  readonly hasClaudeCacheReview?: boolean | undefined;
  readonly session: GroupThreadSessionView | null | undefined;
  readonly latestTurn: Pick<GroupThreadLatestTurnView, "state"> | null | undefined;
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly pendingBackgroundWorkCount?: number | undefined;
}

/** Archiving stops the session and clears pins, snoozes and resume schedules, so a child follows its creator only when nothing is lost. */
export function canArchiveWithCreator(
  child: ArchiveCascadeThread,
  creator: ArchiveCascadeThread,
  backgroundTaskThreadIds?: ReadonlySet<string>,
): boolean {
  return (
    child.projectId === creator.projectId &&
    child.deletedAt == null &&
    child.archivedAt == null &&
    child.latestTurn != null &&
    child.isPinned !== true &&
    child.snoozedUntil == null &&
    child.usageLimitRecovery == null &&
    child.hasUsageLimitRecovery !== true &&
    child.claudeCacheReview == null &&
    child.hasClaudeCacheReview !== true &&
    !threadHasInFlightTurn(child) &&
    child.hasPendingApprovals !== true &&
    child.hasPendingUserInput !== true &&
    (child.pendingBackgroundWorkCount ?? 0) === 0 &&
    backgroundTaskThreadIds?.has(child.id) !== true
  );
}

export function collectArchivedWithThread<T extends ArchiveCascadeThread>(
  threads: readonly T[],
  rootThreadId: T["id"],
  includeAgentCreatedChildren: boolean,
  backgroundTaskThreadIds?: ReadonlySet<string>,
): T[] {
  return collectThreadFamilyDescendants(
    threads,
    rootThreadId,
    (child, creator) =>
      includeAgentCreatedChildren && canArchiveWithCreator(child, creator, backgroundTaskThreadIds),
  ).filter((thread) => thread.deletedAt == null && thread.archivedAt == null);
}

/** An archive cascade stamps every thread with one instant, so a child sharing its creator's instant went into the archive with it. */
export function wasArchivedWithCreator(
  child: Pick<ArchiveCascadeThread, "archivedAt">,
  creator: Pick<ArchiveCascadeThread, "archivedAt">,
): boolean {
  return (
    child.archivedAt != null &&
    creator.archivedAt != null &&
    Date.parse(child.archivedAt) === Date.parse(creator.archivedAt)
  );
}

export function collectRestoredWithThread<T extends ArchiveCascadeThread>(
  threads: readonly T[],
  rootThreadId: T["id"],
): T[] {
  return collectThreadFamilyDescendants(threads, rootThreadId, wasArchivedWithCreator).filter(
    (thread) => thread.deletedAt == null && thread.archivedAt != null,
  );
}
