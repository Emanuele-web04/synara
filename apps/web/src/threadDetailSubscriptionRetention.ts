// FILE: threadDetailSubscriptionRetention.ts
// Purpose: Keep recently used thread-detail subscriptions warm across route/sidebar switches.
// Layer: Web subscription retention utility
// Exports: retain/release helpers, the connection lease selector, and a React listener.

import { WS_STREAM_LIMITS, type ThreadId } from "@synara/contracts";
import { useSyncExternalStore } from "react";
import {
  isSessionOpenOrLatestTurnRunning,
  isSessionOrLatestTurnStartingOrRunning,
} from "./session-logic";
import { useStore } from "./store";
import type { AppState } from "./storeState";

const THREAD_DETAIL_RETENTION_EVICTION_MS = 15 * 60 * 1000;
// This is a client-side memory cache, not a stream budget: concurrent server
// subscriptions stay capped at `WS_STREAM_LIMITS.threadPerClient` by
// `resolveThreadDetailSubscriptionLeaseIds`, so a larger cache never widens
// admission. Keep it large enough for sidebar prewarm + split-view + active
// subagents while bounding idle background thread detail retention.
export const MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS = 12;

type RetainedThreadEntry = {
  refCount: number;
  speculativeOnly: boolean;
  lastAccessedAt: number;
  lastAccessedSeq: number;
  evictionTimeout: ReturnType<typeof setTimeout> | null;
};

const retainedThreadEntries = new Map<ThreadId, RetainedThreadEntry>();
const listeners = new Set<() => void>();
const evictionListeners = new Set<(threadId: ThreadId) => void>();
const visibleThreadListeners = new Set<() => void>();
let cachedSnapshot: readonly ThreadId[] = [];
let visibleThreadIds: ReadonlySet<ThreadId> = new Set();
let nextAccessSeq = 0;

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
  // Emit in most-recently-accessed order (MRU) so the bounded live stream lease
  // budget always favors the threads the user switched between most recently
  // rather than the oldest entries still sitting in the 15-minute cache.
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

/**
 * Whether wiping this thread's detail would discard live or actionable state.
 * Visibility and active retain handles are checked separately; terminal hidden
 * children must remain evictable so completed subagents cannot leak forever.
 */
function isThreadDetailEvictionUnsafe(threadId: ThreadId): boolean {
  const state = useStore.getState();
  const sidebarThread = state.sidebarThreadSummaryById[threadId];

  if (sidebarThread) {
    if (
      sidebarThread.hasPendingApprovals ||
      sidebarThread.hasPendingUserInput ||
      sidebarThread.hasActionableProposedPlan ||
      sidebarThread.hasLiveTailWork
    ) {
      return true;
    }

    if (
      isSessionOpenOrLatestTurnRunning(
        sidebarThread.session?.orchestrationStatus,
        sidebarThread.latestTurn?.state,
      )
    ) {
      return true;
    }
  }

  const threadShell = state.threadShellById?.[threadId];
  if (!threadShell) {
    // Claude subagent children can have detail without a shell/sidebar row.
    // Their normalized lifecycle slices still tell us whether eviction would
    // discard live work. Once terminal, the retain timeout and capacity limit
    // must be allowed to reclaim them or every completed child leaks forever.
    const hiddenSession = state.threadSessionById?.[threadId];
    const hiddenTurnState = state.threadTurnStateById?.[threadId];
    return (
      isSessionOrLatestTurnStartingOrRunning(
        hiddenSession?.orchestrationStatus,
        hiddenTurnState?.latestTurn?.state,
      ) || hiddenTurnState?.pendingSourceProposedPlan !== undefined
    );
  }

  const session = state.threadSessionById?.[threadId];
  const turnState = state.threadTurnStateById?.[threadId];
  return (
    isSessionOpenOrLatestTurnRunning(session?.orchestrationStatus, turnState?.latestTurn?.state) ||
    turnState?.pendingSourceProposedPlan !== undefined
  );
}

/**
 * Narrower than the eviction predicate: work that is still producing thread
 * events. An idle "ready" session emits nothing, but a running turn or the
 * background tasks behind an "In Background" row will. A thread here that loses
 * its lease keeps deriving that status from frozen detail and never sees the
 * tasks end, so it leases ahead of threads that are merely alive.
 */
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

/**
 * Threads the app is currently rendering. The store keeps a thread's shell row
 * when its detail is evicted, so evicting a visible thread renders it as an empty
 * conversation until a fresh snapshot lands — never evict one.
 */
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
  // The store's detail-wipe transition also drops the thread's resume cursor,
  // so a resubscribe after this eviction fetches a fresh snapshot.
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
    const currentEntry = retainedThreadEntries.get(threadId);
    if (currentEntry) {
      currentEntry.evictionTimeout = null;
    }
    if (!currentEntry || !shouldEvictEntry(threadId, currentEntry)) {
      return;
    }
    evictEntry(threadId, currentEntry);
  }, remainingMs);
}

function evictIdleEntriesToCapacity(): void {
  if (retainedThreadEntries.size <= MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS) {
    return;
  }

  const idleEntries = [...retainedThreadEntries.entries()]
    .filter((entry): entry is [ThreadId, RetainedThreadEntry] =>
      shouldEvictEntry(entry[0], entry[1]),
    )
    .toSorted(
      (left, right) =>
        left[1].lastAccessedAt - right[1].lastAccessedAt ||
        left[1].lastAccessedSeq - right[1].lastAccessedSeq,
    );

  let changed = false;
  for (const [threadId] of idleEntries) {
    if (retainedThreadEntries.size <= MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS) {
      break;
    }
    const entry = retainedThreadEntries.get(threadId);
    if (!entry || !shouldEvictEntry(threadId, entry)) {
      continue;
    }
    evictEntry(threadId, entry, { notify: false });
    changed = true;
  }
  if (changed) {
    emitChange();
  }
}

function reconcileRetentionEntries(): void {
  let evictedAny = false;
  for (const [threadId, entry] of [...retainedThreadEntries.entries()]) {
    if (shouldEvictEntry(threadId, entry)) {
      if (isThreadArchivedInStore(threadId)) {
        evictEntry(threadId, entry, { notify: false });
        evictedAny = true;
        continue;
      }
      if (entry.evictionTimeout === null) {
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

// This reconcile is re-entrant by design: it can evict, and eviction writes to the
// store, which synchronously runs this subscriber again. It stays correct because
// `evictEntry` deletes its entry before touching the store, and every step re-reads
// the live map, so a nested pass can only evict entries the outer pass has not
// claimed. The eviction notice is the one part that must not run inline — lease
// owners answer it by queueing a stream refresh rather than writing state here.
useStore.subscribe((current, previous) => {
  if (!shouldReconcileThreadDetailRetention(current, previous)) {
    return;
  }
  reconcileRetentionEntries();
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
    clearEvictionTimeout(existing);
    existing.refCount += 1;
    if (!options?.speculative) existing.speculativeOnly = false;
    existing.lastAccessedAt = Date.now();
    existing.lastAccessedSeq = nextAccessSeq += 1;
    // Promote re-accessed threads to the front of the MRU snapshot so they
    // reclaim a live stream lease ahead of stale idle entries.
    if (cachedSnapshot[0] !== threadId) {
      emitChange();
    }
    return release;
  }

  retainedThreadEntries.set(threadId, {
    refCount: 1,
    speculativeOnly: options?.speculative === true,
    lastAccessedAt: Date.now(),
    lastAccessedSeq: (nextAccessSeq += 1),
    evictionTimeout: null,
  });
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
  if (entry.refCount > 0) {
    return;
  }

  // Replacing a cold prewarm releases the stream budget immediately unless
  // the user actually opened the thread or it now owns live work.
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

/**
 * Fires after a thread's detail slices were evicted from the store. Subscription
 * owners use this to refresh threads whose stream lease is still active, since an
 * eviction wipes messages without triggering a new snapshot on its own.
 */
export function subscribeThreadDetailEvictions(listener: (threadId: ThreadId) => void): () => void {
  evictionListeners.add(listener);
  return () => {
    evictionListeners.delete(listener);
  };
}

export function getRetainedThreadDetailIdsSnapshot(): readonly ThreadId[] {
  return cachedSnapshot;
}

/**
 * Whether retention still owns this thread's warm detail. Subscription owners
 * check this when a stream lease drops: detail that no retention entry owns and
 * no lease references would otherwise stay in the store for the session's
 * lifetime, because eviction only ever runs from a retention entry.
 */
export function isThreadDetailRetained(threadId: ThreadId): boolean {
  return retainedThreadEntries.has(threadId);
}

/**
 * Stream leases are capped below the retention cache, so retained threads
 * compete for the slots left after visible ones. Threads with live or
 * actionable work go first: a running thread that loses its lease freezes its
 * cached detail mid-turn, and reopening it later has to replay the whole gap.
 */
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
  // Work still producing events first, then the predicate that shields detail
  // from eviction (live or actionable work), then the rest.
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
  emitChange();
}
