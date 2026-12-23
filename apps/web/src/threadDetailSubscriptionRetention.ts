import { WS_STREAM_LIMITS, type ThreadId } from "@synara/contracts";
import { estimateJsonChars } from "@synara/shared/schemaJson";
import { useSyncExternalStore } from "react";
import { isSessionOrLatestTurnStartingOrRunning } from "./session-logic";
import { registerIdleCacheReclaimer } from "./lib/rendererIdleCacheRegistry";
import { useStore } from "./store";
import { sourceProposedPlansEqual } from "./storeNormalization";
import type { AppState } from "./storeState";

export const THREAD_DETAIL_RETENTION_EVICTION_MS = 5 * 60 * 1000;
// Memory cache, not a stream budget: concurrent subscriptions stay capped by resolveThreadDetailSubscriptionLeaseIds.
export const MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS = 10;

// Count cannot bound memory: a mounted 5,000-message thread measured ~1.09 KB per message; 48 MB is ~37,800 estimated messages.
export const MAX_CACHED_THREAD_DETAIL_BYTES = 48 * 1024 * 1024;

// Estimate measured 1.73x conservative on short ASCII and ~10% low on UTF-16-only text; attachments and rows are uncounted.
const RETAINED_MESSAGE_OVERHEAD_BYTES = 640;
const RETAINED_ACTIVITY_OVERHEAD_BYTES = 480;
const RETAINED_PROPOSED_PLAN_OVERHEAD_BYTES = 480;
const RETAINED_TURN_DIFF_OVERHEAD_BYTES = 320;
const UTF16_BYTES_PER_CHARACTER = 2;

type RetainedThreadEntry = {
  refCount: number;
  speculativeOnly: boolean;
  lastAccessedAt: number;
  lastAccessedSeq: number;
  evictionTimeout: ReturnType<typeof setTimeout> | null;
  estimatedBytes: number;
};

const retainedThreadEntries = new Map<ThreadId, RetainedThreadEntry>();
const listeners = new Set<() => void>();
const evictionListeners = new Set<(threadId: ThreadId) => void>();
const visibleThreadListeners = new Set<() => void>();
let cachedSnapshot: readonly ThreadId[] = [];
let visibleThreadIds: ReadonlySet<ThreadId> = new Set();
let nextAccessSeq = 0;
let retentionByteBudget = MAX_CACHED_THREAD_DETAIL_BYTES;

function estimateThreadDetailBytes(state: AppState, threadId: ThreadId): number {
  let bytes = 0;
  const messages = state.messageByThreadId?.[threadId];
  if (messages) {
    for (const message of Object.values(messages)) {
      bytes +=
        RETAINED_MESSAGE_OVERHEAD_BYTES +
        (message.id.length + message.text.length) * UTF16_BYTES_PER_CHARACTER;
      if (message.textSegments) {
        for (const segment of message.textSegments) {
          bytes += segment.text.length * UTF16_BYTES_PER_CHARACTER;
        }
      }
      if (message.attachments) {
        for (const attachment of message.attachments) {
          const previewLen =
            "previewUrl" in attachment && typeof attachment.previewUrl === "string"
              ? attachment.previewUrl.length
              : 0;
          bytes += 256 + previewLen * UTF16_BYTES_PER_CHARACTER;
        }
      }
    }
  }
  const activities = state.activityByThreadId?.[threadId];
  if (activities) {
    for (const activity of Object.values(activities)) {
      if (bytes > retentionByteBudget) return bytes;
      const remainingChars = (retentionByteBudget - bytes) / UTF16_BYTES_PER_CHARACTER;
      bytes +=
        RETAINED_ACTIVITY_OVERHEAD_BYTES +
        (activity.summary.length + estimateJsonChars(activity.payload, remainingChars)) *
          UTF16_BYTES_PER_CHARACTER;
    }
  }
  const proposedPlans = state.proposedPlanByThreadId?.[threadId];
  if (proposedPlans) {
    for (const plan of Object.values(proposedPlans)) {
      bytes +=
        RETAINED_PROPOSED_PLAN_OVERHEAD_BYTES +
        plan.planMarkdown.length * UTF16_BYTES_PER_CHARACTER;
    }
  }
  const turnDiffs = state.turnDiffSummaryByThreadId?.[threadId];
  if (turnDiffs) {
    for (const diff of Object.values(turnDiffs)) {
      bytes += RETAINED_TURN_DIFF_OVERHEAD_BYTES + diff.files.length * 160;
    }
  }
  return bytes;
}

/** Sample at retention boundaries, never on each streaming update. */
function refreshRetainedThreadBytes(threadId: ThreadId, entry: RetainedThreadEntry): void {
  entry.estimatedBytes = estimateThreadDetailBytes(useStore.getState(), threadId);
}

function isThreadArchivedInStore(threadId: ThreadId): boolean {
  const state = useStore.getState();
  const sidebarThread = state.sidebarThreadSummaryById[threadId];
  if (sidebarThread && sidebarThread.archivedAt != null) {
    return true;
  }
  const threadShell = state.threadShellById?.[threadId];
  return threadShell?.archivedAt != null;
}

export function isThreadDetailVisible(threadId: ThreadId): boolean {
  return visibleThreadIds.has(threadId);
}

export function subscribeVisibleThreadDetailIds(listener: () => void): () => void {
  visibleThreadListeners.add(listener);
  return () => {
    visibleThreadListeners.delete(listener);
  };
}

function emitChange(): void {
  cachedSnapshot = [...retainedThreadEntries.entries()]
    .toSorted((left, right) => right[1].lastAccessedSeq - left[1].lastAccessedSeq)
    .map(([threadId]) => threadId);
  for (const listener of listeners) {
    listener();
  }
}

function emitEviction(threadId: ThreadId): void {
  for (const listener of evictionListeners) {
    try {
      listener(threadId);
    } catch {
      // Eviction listeners must not break retention bookkeeping.
    }
  }
}

/** Snapshots keep the pending plan set after its turn starts, so only a plan no turn has picked up is still pending. */
function isAwaitingPlanTurnStart(
  turnState: NonNullable<AppState["threadTurnStateById"]>[ThreadId] | undefined,
): boolean {
  return (
    turnState?.pendingSourceProposedPlan !== undefined &&
    !sourceProposedPlansEqual(
      turnState.pendingSourceProposedPlan,
      turnState.latestTurn?.sourceProposedPlan,
    )
  );
}

function isThreadDetailEvictionUnsafe(threadId: ThreadId): boolean {
  const state = useStore.getState();
  const sidebarThread = state.sidebarThreadSummaryById[threadId];

  if (sidebarThread) {
    if (
      sidebarThread.hasPendingApprovals ||
      sidebarThread.hasPendingUserInput ||
      sidebarThread.hasLiveTailWork ||
      (sidebarThread.pendingBackgroundWorkCount ?? 0) > 0
    ) {
      return true;
    }

    if (
      isSessionOrLatestTurnStartingOrRunning(
        sidebarThread.session?.orchestrationStatus,
        sidebarThread.latestTurn?.state,
      )
    ) {
      return true;
    }
  }

  const threadShell = state.threadShellById?.[threadId];
  if (!threadShell) {
    // Claude subagent children can have detail without a shell row; once terminal they must be evictable or they leak forever.
    const hiddenSession = state.threadSessionById?.[threadId];
    const hiddenTurnState = state.threadTurnStateById?.[threadId];
    return (
      isSessionOrLatestTurnStartingOrRunning(
        hiddenSession?.orchestrationStatus,
        hiddenTurnState?.latestTurn?.state,
      ) || isAwaitingPlanTurnStart(hiddenTurnState)
    );
  }

  const session = state.threadSessionById?.[threadId];
  const turnState = state.threadTurnStateById?.[threadId];
  return (
    isSessionOrLatestTurnStartingOrRunning(
      session?.orchestrationStatus,
      turnState?.latestTurn?.state,
    ) || isAwaitingPlanTurnStart(turnState)
  );
}

/** Work still producing events: a thread losing its lease keeps a frozen "In Background" status and never sees tasks end. */
function isThreadWorkInFlight(threadId: ThreadId): boolean {
  const state = useStore.getState();
  const sidebarThread = state.sidebarThreadSummaryById[threadId];
  if ((sidebarThread?.pendingBackgroundWorkCount ?? 0) > 0) {
    return true;
  }
  const orchestrationStatus = state.threadSessionById?.[threadId]?.orchestrationStatus;
  return (
    orchestrationStatus === "starting" ||
    orchestrationStatus === "running" ||
    sidebarThread?.latestTurn?.state === "running" ||
    state.threadTurnStateById?.[threadId]?.latestTurn?.state === "running"
  );
}

export function shouldReconcileThreadDetailRetention(
  current: AppState,
  previous: AppState,
): boolean {
  return (
    current.sidebarThreadSummaryById !== previous.sidebarThreadSummaryById ||
    current.threadShellById !== previous.threadShellById ||
    current.threadSessionById !== previous.threadSessionById ||
    current.threadTurnStateById !== previous.threadTurnStateById
  );
}

function shouldEvictEntry(threadId: ThreadId, entry: RetainedThreadEntry): boolean {
  return (
    entry.refCount === 0 &&
    !visibleThreadIds.has(threadId) &&
    !isThreadDetailEvictionUnsafe(threadId)
  );
}

/** The store keeps the shell row on eviction, so evicting a visible thread renders it empty until a snapshot lands. */
export function setVisibleThreadDetailIds(threadIds: readonly ThreadId[]): void {
  if (
    visibleThreadIds.size === threadIds.length &&
    threadIds.every((threadId) => visibleThreadIds.has(threadId))
  ) {
    return;
  }
  visibleThreadIds = new Set(threadIds);
  for (const listener of visibleThreadListeners) {
    try {
      listener();
    } catch {
      // Visibility listeners must not break retention bookkeeping.
    }
  }
  reconcileRetentionEntries();
}

function clearEvictionTimeout(entry: RetainedThreadEntry): void {
  if (entry.evictionTimeout === null) {
    return;
  }
  clearTimeout(entry.evictionTimeout);
  entry.evictionTimeout = null;
}

function evictEntry(
  threadId: ThreadId,
  entry: RetainedThreadEntry,
  options?: { readonly notify?: boolean },
): void {
  clearEvictionTimeout(entry);
  if (!retainedThreadEntries.delete(threadId)) {
    return;
  }
  useStore.getState().evictThreadDetail(threadId);
  emitEviction(threadId);
  if (options?.notify !== false) {
    emitChange();
  }
}

function scheduleEviction(threadId: ThreadId, entry: RetainedThreadEntry): void {
  clearEvictionTimeout(entry);
  if (!shouldEvictEntry(threadId, entry)) {
    return;
  }
  const remainingMs = Math.max(
    0,
    entry.lastAccessedAt + THREAD_DETAIL_RETENTION_EVICTION_MS - Date.now(),
  );
  entry.evictionTimeout = setTimeout(() => {
    if (retainedThreadEntries.get(threadId) !== entry) {
      return;
    }
    entry.evictionTimeout = null;
    if (shouldEvictEntry(threadId, entry)) evictEntry(threadId, entry);
  }, remainingMs);
}

function evictIdleEntriesToCapacity(): void {
  let changed = false;
  while (true) {
    // Store writes and eviction notices can reconcile synchronously; re-read live estimates so a nested eviction is counted.
    let bytes = 0;
    for (const entry of retainedThreadEntries.values()) {
      bytes += entry.estimatedBytes;
    }
    const overBytes = bytes > retentionByteBudget;
    if (!overBytes && retainedThreadEntries.size <= MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS) {
      break;
    }

    const next = [...retainedThreadEntries.entries()]
      .filter(([threadId, entry]) => shouldEvictEntry(threadId, entry))
      .toSorted(
        (left, right) =>
          (overBytes ? right[1].estimatedBytes - left[1].estimatedBytes : 0) ||
          left[1].lastAccessedAt - right[1].lastAccessedAt ||
          left[1].lastAccessedSeq - right[1].lastAccessedSeq,
      )[0];
    if (!next) break;
    evictEntry(next[0], next[1], { notify: false });
    changed = true;
  }
  if (changed) {
    emitChange();
  }
}

function reconcileRetentionEntries(): void {
  let evictedAny = false;
  for (const [threadId, entry] of [...retainedThreadEntries.entries()]) {
    if (retainedThreadEntries.get(threadId) !== entry) continue;
    if (shouldEvictEntry(threadId, entry)) {
      if (isThreadArchivedInStore(threadId)) {
        evictEntry(threadId, entry, { notify: false });
        evictedAny = true;
        continue;
      }
      if (entry.evictionTimeout === null) {
        refreshRetainedThreadBytes(threadId, entry);
        scheduleEviction(threadId, entry);
      }
    } else {
      clearEvictionTimeout(entry);
    }
  }
  if (evictedAny) {
    emitChange();
  }
  evictIdleEntriesToCapacity();
}

// Re-entrant by design: evictEntry deletes its entry before touching the store, and eviction notices must not run inline.
useStore.subscribe((current, previous) => {
  let refreshedDetail = false;
  const activitiesChanged = current.activityByThreadId !== previous.activityByThreadId;
  const messagesChanged = current.messageByThreadId !== previous.messageByThreadId;
  if (activitiesChanged || messagesChanged) {
    for (const [threadId, entry] of retainedThreadEntries) {
      const threadDetailChanged =
        (activitiesChanged &&
          current.activityByThreadId?.[threadId] !== previous.activityByThreadId?.[threadId]) ||
        (messagesChanged &&
          current.messageByThreadId?.[threadId] !== previous.messageByThreadId?.[threadId]);
      if (!threadDetailChanged) continue;
      // A snapshot can arrive after release, while the original eviction timer is already armed.
      if (entry.evictionTimeout !== null) {
        refreshRetainedThreadBytes(threadId, entry);
        refreshedDetail = true;
      }
    }
  }
  if (shouldReconcileThreadDetailRetention(current, previous)) {
    reconcileRetentionEntries();
  } else if (refreshedDetail) {
    evictIdleEntriesToCapacity();
  }
});

registerIdleCacheReclaimer(() => {
  evictIdleEntriesToCapacity();
});

export function retainThreadDetailSubscription(
  threadId: ThreadId,
  options?: { readonly speculative?: boolean },
): () => void {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseThreadDetailSubscription(threadId);
  };
  const existing = retainedThreadEntries.get(threadId);
  if (existing) {
    const wasUnheld = existing.refCount === 0;
    clearEvictionTimeout(existing);
    existing.refCount += 1;
    if (!options?.speculative) existing.speculativeOnly = false;
    existing.lastAccessedAt = Date.now();
    existing.lastAccessedSeq = nextAccessSeq += 1;
    if (wasUnheld) refreshRetainedThreadBytes(threadId, existing);
    if (cachedSnapshot[0] !== threadId) {
      emitChange();
    }
    if (wasUnheld) evictIdleEntriesToCapacity();
    return release;
  }

  const entry: RetainedThreadEntry = {
    refCount: 1,
    speculativeOnly: options?.speculative === true,
    lastAccessedAt: Date.now(),
    lastAccessedSeq: (nextAccessSeq += 1),
    evictionTimeout: null,
    estimatedBytes: estimateThreadDetailBytes(useStore.getState(), threadId),
  };
  retainedThreadEntries.set(threadId, entry);
  emitChange();
  evictIdleEntriesToCapacity();

  return release;
}

export function releaseThreadDetailSubscription(threadId: ThreadId): void {
  const entry = retainedThreadEntries.get(threadId);
  if (!entry) {
    return;
  }

  entry.refCount = Math.max(0, entry.refCount - 1);
  entry.lastAccessedAt = Date.now();

  if (entry.refCount > 0) return;

  refreshRetainedThreadBytes(threadId, entry);

  if (entry.speculativeOnly && shouldEvictEntry(threadId, entry)) {
    evictEntry(threadId, entry);
    return;
  }
  scheduleEviction(threadId, entry);
  evictIdleEntriesToCapacity();
}

export function subscribeRetainedThreadDetailIds(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeThreadDetailEvictions(listener: (threadId: ThreadId) => void): () => void {
  evictionListeners.add(listener);
  return () => {
    evictionListeners.delete(listener);
  };
}

export function getRetainedThreadDetailIdsSnapshot(): readonly ThreadId[] {
  return cachedSnapshot;
}

/** Eviction only runs from a retention entry, so detail owned by no entry or lease would stay in the store for the session. */
export function isThreadDetailRetained(threadId: ThreadId): boolean {
  return retainedThreadEntries.has(threadId);
}

/** A running thread that loses its lease freezes cached detail mid-turn and reopening replays the whole gap, so it leases first. */
export function resolveThreadDetailSubscriptionLeaseIds(input: {
  readonly visibleThreadIds: readonly ThreadId[];
  readonly retainedThreadIds: readonly ThreadId[];
  readonly serverThreadIds: ReadonlySet<ThreadId>;
  readonly retentionExcludedThreadIds?: ReadonlySet<ThreadId>;
}): ThreadId[] {
  const threadIds = new Set<ThreadId>();
  for (const threadId of input.visibleThreadIds) {
    if (threadIds.size >= WS_STREAM_LIMITS.threadPerClient) break;
    // A visible draft needs a lease before its shell row exists so its first
    // provider events cannot outrun promotion into the server snapshot.
    threadIds.add(threadId);
  }
  const leasableRetainedThreadIds = input.retainedThreadIds.filter(
    (threadId) =>
      !input.retentionExcludedThreadIds?.has(threadId) && input.serverThreadIds.has(threadId),
  );
  for (const threadId of [
    ...leasableRetainedThreadIds.filter((threadId) => isThreadWorkInFlight(threadId)),
    ...leasableRetainedThreadIds.filter((threadId) => isThreadDetailEvictionUnsafe(threadId)),
    ...leasableRetainedThreadIds,
  ]) {
    if (threadIds.size >= WS_STREAM_LIMITS.threadPerClient) break;
    threadIds.add(threadId);
  }
  return [...threadIds];
}

export function useRetainedThreadDetailIds(): readonly ThreadId[] {
  return useSyncExternalStore(
    subscribeRetainedThreadDetailIds,
    getRetainedThreadDetailIdsSnapshot,
    getRetainedThreadDetailIdsSnapshot,
  );
}

export function resetRetainedThreadDetailSubscriptionsForTests(): void {
  for (const entry of retainedThreadEntries.values()) {
    clearEvictionTimeout(entry);
  }
  retainedThreadEntries.clear();
  visibleThreadIds = new Set();
  nextAccessSeq = 0;
  retentionByteBudget = MAX_CACHED_THREAD_DETAIL_BYTES;
  emitChange();
}

export function setRetainedThreadDetailByteBudgetForTests(bytes: number | null): void {
  retentionByteBudget = bytes ?? MAX_CACHED_THREAD_DETAIL_BYTES;
}
