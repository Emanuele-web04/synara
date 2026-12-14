// FILE: threadHierarchy.ts
// Purpose: Parent/child traversal over subagent and agent-created thread linkage shared by server and web.
// Exports: collectSubagentDescendants, collectThreadFamilyDescendants, isAgentCreatedChildThread,
//          canArchiveWithCreator, wasArchivedWithCreator, collectArchivedWithThread,
//          collectRestoredWithThread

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

// A thread a Synara agent created with synara_create_thread(s). The sidebar nests
// it under the thread that created it (`sourceThreadId`).
export function isAgentCreatedChildThread(thread: HierarchyThread): boolean {
  return (
    thread.creationSource === "synara_mcp" &&
    thread.sourceThreadId !== null &&
    thread.sourceThreadId !== undefined &&
    thread.sourceThreadId !== thread.id
  );
}

// Collects every thread reachable from `rootThreadId` through `parentThreadId`
// links, breadth-first, excluding the root itself. Subagent threads are only
// reachable through their parent thread, so lifecycle changes on a parent
// (archive, restore, delete) apply to this whole subtree. Visited tracking keeps
// corrupted self- or cyclic linkage from hanging the caller.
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

// Like `collectSubagentDescendants`, but also walks agent-created children
// (`sourceThreadId`) when `followAgentCreatedChild(child, creator)` accepts
// them. A rejected child keeps its whole subtree out, since that subtree is
// reached only through it. Subagent links are always followed.
export function collectThreadFamilyDescendants<T extends HierarchyThread>(
  threads: readonly T[],
  rootThreadId: T["id"],
  followAgentCreatedChild: (child: T, creator: T) => boolean,
): T[] {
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
}

/**
 * What the archive cascade reads about a thread. The server read model fits it
 * directly; the web sidebar uses the same eligibility rules for prediction.
 */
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

/**
 * An agent-created child follows its creator into the archive only when nothing
 * would be lost: it sits in the creator's project (where the sidebar nests it),
 * it has run a turn (a thread that never did is a Kanban draft waiting to be
 * started), the user has not pinned or snoozed it, and it is not working,
 * waiting on the user, or scheduled to resume. Archiving stops the session and
 * clears those.
 */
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

/**
 * Threads a `thread.archive` of `rootThreadId` archives along with it, nearest
 * first: its active subagent subtree and, for a user archive
 * (`includeAgentCreatedChildren`), the agent-created children that
 * `canArchiveWithCreator` accepts.
 */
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

/**
 * An archive cascade stamps every thread with one instant, so an agent-created
 * child that shares its creator's archive instant went into the archive with it.
 * One archived on its own carries a different instant.
 */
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

/**
 * Threads a `thread.unarchive` of `rootThreadId` restores along with it, nearest
 * first: its archived subagent subtree and the agent-created children that went
 * into the archive with their creator. Children archived on their own stay
 * archived.
 */
export function collectRestoredWithThread<T extends ArchiveCascadeThread>(
  threads: readonly T[],
  rootThreadId: T["id"],
): T[] {
  return collectThreadFamilyDescendants(threads, rootThreadId, wasArchivedWithCreator).filter(
    (thread) => thread.deletedAt == null && thread.archivedAt != null,
  );
}
