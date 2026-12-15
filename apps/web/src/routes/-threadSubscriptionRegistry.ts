// FILE: -threadSubscriptionRegistry.ts
// Purpose: Owns EventRouter's per-thread subscription bookkeeping in one map:
//          lease membership, snapshot/replay cursors, in-flight request flags,
//          projection-reconcile scheduling, terminal fences and catch-up backoff.
// Layer: Root route utility
// Exports: ThreadSubscriptionRegistry, THREAD_SUBSCRIPTION_RESETS and the state types.
//
// Every lifecycle reset (begin, forget, reconnect, dispose) is one row of
// THREAD_SUBSCRIPTION_RESETS with an explicit decision per field, checked
// exhaustively at compile time: a new field cannot be added without deciding
// what each reset does with it. The begin, forget and dispose rows reproduce
// the call sites they replaced, including where those sites differ; the
// reconnect row additionally clears the two fields its call site used to leak.
//
// Semantics carried over from the separate collections this replaces:
// - A field's empty value (`undefined` / `false`) means "absent". Readers that
//   distinguish absence from a value (Map.has) compare against `undefined`.
// - State can exist for threads that are not subscribed (events buffered for
//   a thread before its lease, a terminal fence armed from a buffered event).
// - subscribedThreadIds() lists leases in the order they were taken, exactly
//   like the insertion-ordered Set it replaces: taking a lease moves the entry
//   to the end of the map, and a subscribed entry is never dropped as empty.
// - An entry whose fields are all empty is dropped so the map does not grow.

import type { OrchestrationEvent, ThreadId } from "@synara/contracts";

import type { PreSnapshotThreadEventBuffer } from "./-threadDetailSnapshotOrdering";

// Catch-up poll backoff, keyed by (threadId, turnId): a new turn resets the
// cadence so fresh activity repairs fast, while consecutive no-op polls
// during a healthy stream stretch toward their bounded caps. EventRouter
// mutates the stored object in place.
export interface ThreadCatchupBackoff {
  turnId: string | null;
  replayNoopStreak: number;
  nextReplayAt: number;
  reconcileNoopStreak: number;
  /** Monotonic count of detail events applied (live or replayed) for this entry. */
  appliedEventSerial: number;
  /** `appliedEventSerial` when the latest replay resolved empty; null until one does. */
  emptyReplayAtEventSerial: number | null;
  /** Time a full projection snapshot was last applied during this turn. */
  lastProjectionReconciledAt: number | null;
  /** First time a periodic projection reconcile was deferred while live events streamed. */
  liveDeferralAnchorAt: number | null;
}

/**
 * A terminal fence armed by a session-set / shell upsert. `sequence` and
 * `armedAt` are always armed and cleared together.
 */
export interface ThreadTerminalFence {
  /**
   * Sequence of the session-set / shell upsert that armed the fence. Cleared
   * only once a detail snapshot proves post-settle assistant finals have been
   * projected (see doesSnapshotSatisfyTerminalFence).
   */
  readonly sequence: number;
  readonly armedAt: number;
}

export interface ThreadSubscriptionState {
  /** The thread holds a stream lease. */
  subscribed: boolean;
  /** Applied detail cursor; absent until a snapshot or resume cursor seeds it. */
  snapshotSequence: number | undefined;
  /** Live events buffered until a snapshot lands. */
  pendingEvents: PreSnapshotThreadEventBuffer<OrchestrationEvent> | undefined;
  /**
   * Cached resume cursor the subscription started from, until a current
   * snapshot confirms the subscription. Before that, a lower snapshot can be a
   * server reset.
   */
  resumeSeedSequence: number | undefined;
  snapshotRequestInFlight: boolean;
  /** A snapshot refresh was requested while one was in flight; re-run it after. */
  snapshotRefreshPending: boolean;
  /**
   * Retention evicted the thread's detail while its lease stayed. The stream
   * restarts only if the thread is opened or retained again while still leased.
   */
  evictedLease: boolean;
  snapshotNotFoundRetryAttempted: boolean;
  replayRequestInFlight: boolean;
  /** Subscription generation of the projection reconcile in flight. */
  projectionReconcileInFlight: number | undefined;
  /** Subscription generation of a reconcile queued behind the one in flight. */
  projectionReconcilePending: number | undefined;
  terminalFence: ThreadTerminalFence | undefined;
  subscriptionGeneration: number | undefined;
  nextProjectionReconcileAt: number | undefined;
  catchupBackoff: ThreadCatchupBackoff | undefined;
  /** When the thread's own live stream last applied an event. */
  lastLiveEventAt: number | undefined;
}

export type ThreadSubscriptionField = keyof ThreadSubscriptionState;
type SettableField = Exclude<ThreadSubscriptionField, "subscribed">;
type FlagField = {
  [F in SettableField]: ThreadSubscriptionState[F] extends boolean ? F : never;
}[SettableField];

const EMPTY_STATE: Readonly<ThreadSubscriptionState> = {
  subscribed: false,
  snapshotSequence: undefined,
  pendingEvents: undefined,
  resumeSeedSequence: undefined,
  snapshotRequestInFlight: false,
  snapshotRefreshPending: false,
  evictedLease: false,
  snapshotNotFoundRetryAttempted: false,
  replayRequestInFlight: false,
  projectionReconcileInFlight: undefined,
  projectionReconcilePending: undefined,
  terminalFence: undefined,
  subscriptionGeneration: undefined,
  nextProjectionReconcileAt: undefined,
  catchupBackoff: undefined,
  lastLiveEventAt: undefined,
};

const FIELDS = Object.keys(EMPTY_STATE) as readonly ThreadSubscriptionField[];

/** `clear` empties the field, `keep` leaves it, `init` sets it from the begin input. */
export type ThreadSubscriptionResetDecision = "clear" | "keep";
export type ThreadSubscriptionBeginDecision = ThreadSubscriptionResetDecision | "init";

/**
 * - begin: a lease starts or restarts (new addition, or a sync retry on a
 *   leased thread). Seeds the cursor, buffer, generation and reconcile clock.
 * - forget: a lease is dropped by the subscription reconcile.
 * - reconnect: the shell resubscribes after a transport reconnect; every
 *   thread, leased or not, is reset and every lease drops. Nothing survives:
 *   a re-leased thread starts over through `begin`, and a queued reconcile's
 *   generation can no longer match once the generation is cleared.
 * - dispose: the EventRouter effect is torn down.
 */
export const THREAD_SUBSCRIPTION_RESETS = {
  begin: {
    subscribed: "keep",
    snapshotSequence: "init",
    pendingEvents: "init",
    resumeSeedSequence: "init",
    snapshotRequestInFlight: "clear",
    snapshotRefreshPending: "clear",
    evictedLease: "keep",
    snapshotNotFoundRetryAttempted: "clear",
    replayRequestInFlight: "clear",
    projectionReconcileInFlight: "clear",
    projectionReconcilePending: "clear",
    terminalFence: "clear",
    subscriptionGeneration: "init",
    nextProjectionReconcileAt: "init",
    catchupBackoff: "clear",
    lastLiveEventAt: "clear",
  },
  forget: {
    subscribed: "clear",
    snapshotSequence: "clear",
    pendingEvents: "clear",
    resumeSeedSequence: "clear",
    snapshotRequestInFlight: "clear",
    snapshotRefreshPending: "clear",
    evictedLease: "clear",
    snapshotNotFoundRetryAttempted: "clear",
    replayRequestInFlight: "clear",
    projectionReconcileInFlight: "clear",
    projectionReconcilePending: "clear",
    terminalFence: "clear",
    subscriptionGeneration: "clear",
    nextProjectionReconcileAt: "clear",
    catchupBackoff: "clear",
    lastLiveEventAt: "clear",
  },
  reconnect: {
    subscribed: "clear",
    snapshotSequence: "clear",
    pendingEvents: "clear",
    resumeSeedSequence: "clear",
    snapshotRequestInFlight: "clear",
    snapshotRefreshPending: "clear",
    evictedLease: "clear",
    snapshotNotFoundRetryAttempted: "clear",
    replayRequestInFlight: "clear",
    projectionReconcileInFlight: "clear",
    projectionReconcilePending: "clear",
    terminalFence: "clear",
    subscriptionGeneration: "clear",
    nextProjectionReconcileAt: "clear",
    catchupBackoff: "clear",
    lastLiveEventAt: "clear",
  },
  dispose: {
    subscribed: "keep",
    snapshotSequence: "keep",
    pendingEvents: "keep",
    resumeSeedSequence: "keep",
    snapshotRequestInFlight: "keep",
    snapshotRefreshPending: "keep",
    evictedLease: "clear",
    snapshotNotFoundRetryAttempted: "keep",
    replayRequestInFlight: "clear",
    projectionReconcileInFlight: "clear",
    projectionReconcilePending: "keep",
    terminalFence: "clear",
    subscriptionGeneration: "clear",
    nextProjectionReconcileAt: "clear",
    catchupBackoff: "clear",
    lastLiveEventAt: "clear",
  },
} as const satisfies {
  readonly begin: Record<ThreadSubscriptionField, ThreadSubscriptionBeginDecision>;
  readonly forget: Record<ThreadSubscriptionField, ThreadSubscriptionResetDecision>;
  readonly reconnect: Record<ThreadSubscriptionField, ThreadSubscriptionResetDecision>;
  readonly dispose: Record<ThreadSubscriptionField, ThreadSubscriptionResetDecision>;
};

export type ThreadSubscriptionReset = keyof typeof THREAD_SUBSCRIPTION_RESETS;

type BeginInitField = {
  [F in ThreadSubscriptionField]: (typeof THREAD_SUBSCRIPTION_RESETS)["begin"][F] extends "init"
    ? F
    : never;
}[ThreadSubscriptionField];

export interface ThreadSubscriptionBeginInput {
  /** Cached resume cursor; absent requests a snapshot. */
  readonly resumeCursor: number | undefined;
  readonly pendingEvents: PreSnapshotThreadEventBuffer<OrchestrationEvent>;
  readonly subscriptionGeneration: number;
  readonly nextProjectionReconcileAt: number;
}

// Exactly the fields the begin row marks `init`: adding or removing one is a compile error.
function beginInitValues(input: ThreadSubscriptionBeginInput): {
  [F in BeginInitField]: ThreadSubscriptionState[F];
} {
  return {
    snapshotSequence: input.resumeCursor,
    resumeSeedSequence: input.resumeCursor,
    pendingEvents: input.pendingEvents,
    subscriptionGeneration: input.subscriptionGeneration,
    nextProjectionReconcileAt: input.nextProjectionReconcileAt,
  };
}

function clearField(state: ThreadSubscriptionState, field: ThreadSubscriptionField): void {
  (state as unknown as Record<ThreadSubscriptionField, unknown>)[field] = EMPTY_STATE[field];
}

function applyReset(
  state: ThreadSubscriptionState,
  decisions: Readonly<Record<ThreadSubscriptionField, ThreadSubscriptionBeginDecision>>,
): void {
  for (const field of FIELDS) {
    if (decisions[field] !== "keep") clearField(state, field);
  }
}

function isEmptyState(state: ThreadSubscriptionState): boolean {
  for (const field of FIELDS) {
    if (state[field] !== EMPTY_STATE[field]) return false;
  }
  return true;
}

export class ThreadSubscriptionRegistry {
  private readonly states = new Map<ThreadId, ThreadSubscriptionState>();

  /** Number of threads with any state; empty entries are dropped. */
  get size(): number {
    return this.states.size;
  }

  get<F extends ThreadSubscriptionField>(threadId: ThreadId, field: F): ThreadSubscriptionState[F] {
    const state = this.states.get(threadId);
    return state === undefined ? EMPTY_STATE[field] : state[field];
  }

  set<F extends SettableField>(
    threadId: ThreadId,
    field: F,
    value: NonNullable<ThreadSubscriptionState[F]>,
  ): void {
    const state = this.ensure(threadId);
    state[field] = value;
    this.dropIfEmpty(threadId, state);
  }

  clear(threadId: ThreadId, field: SettableField): void {
    const state = this.states.get(threadId);
    if (state === undefined) return;
    clearField(state, field);
    this.dropIfEmpty(threadId, state);
  }

  /** Clears a flag and reports whether it was set (Set.delete semantics). */
  take(threadId: ThreadId, field: FlagField): boolean {
    const wasSet = this.get(threadId, field);
    if (wasSet) this.clear(threadId, field);
    return wasSet;
  }

  isSubscribed(threadId: ThreadId): boolean {
    return this.get(threadId, "subscribed");
  }

  /** Leased threads in the order their leases were taken. */
  subscribedThreadIds(): ThreadId[] {
    const threadIds: ThreadId[] = [];
    for (const [threadId, state] of this.states) {
      if (state.subscribed) threadIds.push(threadId);
    }
    return threadIds;
  }

  /** A point-in-time set of the leased threads. */
  leasedThreadIds(): ReadonlySet<ThreadId> {
    return new Set(this.subscribedThreadIds());
  }

  /** Takes a lease. A thread that already holds one keeps its position. */
  markSubscribed(threadId: ThreadId): void {
    const existing = this.states.get(threadId);
    if (existing?.subscribed) return;
    const state = existing ?? { ...EMPTY_STATE };
    this.states.delete(threadId);
    state.subscribed = true;
    this.states.set(threadId, state);
  }

  countProjectionReconcilesInFlight(): number {
    let count = 0;
    for (const state of this.states.values()) {
      if (state.projectionReconcileInFlight !== undefined) count += 1;
    }
    return count;
  }

  /**
   * Arms the terminal fence, keeping the earliest arming sequence and clock: a
   * later ready upsert must not raise the bar past finals that already landed
   * after the first settle.
   */
  armTerminalFence(threadId: ThreadId, sequence: number, now: number): void {
    const previous = this.get(threadId, "terminalFence");
    if (previous === undefined) {
      this.set(threadId, "terminalFence", { sequence, armedAt: now });
      return;
    }
    if (sequence < previous.sequence) {
      this.set(threadId, "terminalFence", { sequence, armedAt: previous.armedAt });
    }
  }

  beginSubscription(threadId: ThreadId, input: ThreadSubscriptionBeginInput): void {
    const state = this.ensure(threadId);
    applyReset(state, THREAD_SUBSCRIPTION_RESETS.begin);
    Object.assign(state, beginInitValues(input));
    this.dropIfEmpty(threadId, state);
  }

  forget(threadId: ThreadId): void {
    const state = this.states.get(threadId);
    if (state === undefined) return;
    applyReset(state, THREAD_SUBSCRIPTION_RESETS.forget);
    this.dropIfEmpty(threadId, state);
  }

  /** Resets every thread for a reconnect and returns the dropped leases in lease order. */
  resetForReconnect(): ThreadId[] {
    const previousThreadIds = this.subscribedThreadIds();
    this.resetAll(THREAD_SUBSCRIPTION_RESETS.reconnect);
    return previousThreadIds;
  }

  resetForDispose(): void {
    this.resetAll(THREAD_SUBSCRIPTION_RESETS.dispose);
  }

  private resetAll(
    decisions: Readonly<Record<ThreadSubscriptionField, ThreadSubscriptionResetDecision>>,
  ): void {
    for (const [threadId, state] of this.states) {
      applyReset(state, decisions);
      this.dropIfEmpty(threadId, state);
    }
  }

  private ensure(threadId: ThreadId): ThreadSubscriptionState {
    let state = this.states.get(threadId);
    if (state === undefined) {
      state = { ...EMPTY_STATE };
      this.states.set(threadId, state);
    }
    return state;
  }

  private dropIfEmpty(threadId: ThreadId, state: ThreadSubscriptionState): void {
    if (isEmptyState(state)) this.states.delete(threadId);
  }
}
