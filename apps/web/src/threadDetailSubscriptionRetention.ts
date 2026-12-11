// FILE: threadDetailSubscriptionRetention.ts
// Purpose: Keep recently used thread-detail subscriptions warm across route/sidebar switches.
// Layer: Web subscription retention utility
// Exports: retain/release helpers, the connection lease selector, and a React listener.

import { WS_STREAM_LIMITS, type ThreadId } from "@synara/contracts";
import { useSyncExternalStore } from "react";
import { isSessionOrLatestTurnStartingOrRunning } from "./session-logic";
import { useStore } from "./store";
import type { AppState } from "./storeState";

export const THREAD_DETAIL_RETENTION_EVICTION_MS = 90 * 1000;
// This is a client-side memory cache, not a stream budget: concurrent server
// subscriptions stay capped at `WS_STREAM_LIMITS.threadPerClient` by
// `resolveThreadDetailSubscriptionLeaseIds`, so a larger cache never widens
// admission. Keep it large enough for split-view + recent thread switches +
// active subagents while tightly bounding idle background thread detail retention.
export const MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS = 6;

// Count alone cannot bound memory: the audit measured a mounted 5,000-message thread at
// ~1.09 KB per message (store + rows + DOM), so twelve of them hold ~65 MB while twelve
// short threads hold a few MB. This ceiling bounds the retained *transcript* instead of
// resident memory: 48 MB is ~37,800 estimated messages, about ten 3,600-message threads,
// which leaves the count cap binding for a typical thread and starts evicting only once
// the cache holds genuinely long conversations. Eviction stays MRU-ordered when only the
// count is exceeded, and drops the largest idle threads first when bytes are what tripped.
export const MAX_CACHED_THREAD_DETAIL_BYTES = 48 * 1024 * 1024;

// A message object, its keys and metadata, plus its text at the cost of a UTF-16 string.
// This is an estimate with a stated tolerance, not a guarantee. Against GC'd heap it
// measured 1.73x conservative on short ASCII chat (V8 stores ASCII in one byte per
// character while this charges two), 1.19x on realistic mixed payloads, and ~10% LOW on
// UTF-16-only text (CJK, emoji) — so a cache of such threads can hold ~53 MB at this
// ceiling. Tool payloads, attachments and rendered rows are not counted at all. Activities
// and turn diffs are far smaller per row but are counted so a tool-heavy thread does not
// read as weightless.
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
    }
  }
  const activities = state.activityByThreadId?.[threadId];
  if (activities) {
    for (const activity of Object.values(activities)) {
      bytes +=
        RETAINED_ACTIVITY_OVERHEAD_BYTES + activity.summary.length * UTF16_BYTES_PER_CHARACTER;
    }
  }
  const proposedPlans = state.proposedPlanByThreadId?.[threadId];
  if (proposedPlans) {
    bytes += Object.keys(proposedPlans).length * RETAINED_PROPOSED_PLAN_OVERHEAD_BYTES;
  }
  const turnDiffs = state.turnDiffSummaryByThreadId?.[threadId];
  if (turnDiffs) {
    bytes += Object.keys(turnDiffs).length * RETAINED_TURN_DIFF_OVERHEAD_BYTES;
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
    isSessionOrLatestTurnStartingOrRunning(
      session?.orchestrationStatus,
      turnState?.latestTurn?.state,
    ) || turnState?.pendingSourceProposedPlan !== undefined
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
    // Store writes and eviction notices can reconcile synchronously. Re-read
    // the live estimates after each removal so a nested eviction is counted.
    let bytes = 0;
    for (const entry of retainedThreadEntries.values()) {
      bytes += entry.estimatedBytes;
    }
    const overBytes = bytes > retentionByteBudget;
    if (!overBytes && retainedThreadEntries.size <= MAX_CACHED_THREAD_DETAIL_SUBSCRIPTIONS) {
      break;
    }

    // Reclaim the largest idle detail for the byte budget; preserve MRU
    // ordering when only the count is exceeded.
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
    // An earlier eviction can rerun reconciliation and remove this entry.
    if (retainedThreadEntries.get(threadId) !== entry) continue;
    if (shouldEvictEntry(threadId, entry)) {
      if (isThreadArchivedInStore(threadId)) {
        evictEntry(threadId, entry, { notify: false });
        evictedAny = true;
        continue;
      }
      if (entry.evictionTimeout === null) {
        // Detail can grow after its last handle was released while the thread
        // was visible or running. Sample again when it first becomes evictable.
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
    const wasUnheld = existing.refCount === 0;
    clearEvictionTimeout(existing);
    existing.refCount += 1;
    if (!options?.speculative) existing.speculativeOnly = false;
    existing.lastAccessedAt = Date.now();
    existing.lastAccessedSeq = nextAccessSeq += 1;
    if (wasUnheld) refreshRetainedThreadBytes(threadId, existing);
    // Promote re-accessed threads to the front of the MRU snapshot so they
    // reclaim a live stream lease ahead of stale idle entries.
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

  // Existing rows can grow without changing their count. Read their size as
  // they enter the cache, after the last caller lets go.
  refreshRetainedThreadBytes(threadId, entry);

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
  retentionByteBudget = MAX_CACHED_THREAD_DETAIL_BYTES;
  emitChange();
}

/** Test hook: shrink the byte ceiling so a small fixture can exercise the budget. */
export function setRetainedThreadDetailByteBudgetForTests(bytes: number | null): void {
  retentionByteBudget = bytes ?? MAX_CACHED_THREAD_DETAIL_BYTES;
}
