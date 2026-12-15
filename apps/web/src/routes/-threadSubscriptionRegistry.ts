import type { OrchestrationEvent, ThreadId } from "@synara/contracts";

import type { PreSnapshotThreadEventBuffer } from "./-threadDetailSnapshotOrdering";

export interface ThreadCatchupBackoff {
  turnId: string | null;
  replayNoopStreak: number;
  nextReplayAt: number;
  reconcileNoopStreak: number;
  appliedEventSerial: number;
  emptyReplayAtEventSerial: number | null;
  lastProjectionReconciledAt: number | null;
  /** First time a periodic projection reconcile was deferred while live events streamed. */
  liveDeferralAnchorAt: number | null;
}

export interface ThreadTerminalFence {
  readonly sequence: number;
  readonly armedAt: number;
}

export interface ThreadSubscriptionState {
  subscribed: boolean;
  snapshotSequence: number | undefined;
  pendingEvents: PreSnapshotThreadEventBuffer<OrchestrationEvent> | undefined;
  /** Before a current snapshot confirms the subscription, a lower snapshot can be a server reset. */
  resumeSeedSequence: number | undefined;
  snapshotRequestInFlight: boolean;
  snapshotRefreshPending: boolean;
  evictedLease: boolean;
  snapshotNotFoundRetryAttempted: boolean;
  replayRequestInFlight: boolean;
  projectionReconcileInFlight: number | undefined;
  projectionReconcilePending: number | undefined;
  terminalFence: ThreadTerminalFence | undefined;
  subscriptionGeneration: number | undefined;
  nextProjectionReconcileAt: number | undefined;
  catchupBackoff: ThreadCatchupBackoff | undefined;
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

export type ThreadSubscriptionResetDecision = "clear" | "keep";
export type ThreadSubscriptionBeginDecision = ThreadSubscriptionResetDecision | "init";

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
  readonly resumeCursor: number | undefined;
  readonly pendingEvents: PreSnapshotThreadEventBuffer<OrchestrationEvent>;
  readonly subscriptionGeneration: number;
  readonly nextProjectionReconcileAt: number;
}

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

  take(threadId: ThreadId, field: FlagField): boolean {
    const wasSet = this.get(threadId, field);
    if (wasSet) this.clear(threadId, field);
    return wasSet;
  }

  isSubscribed(threadId: ThreadId): boolean {
    return this.get(threadId, "subscribed");
  }

  subscribedThreadIds(): ThreadId[] {
    const threadIds: ThreadId[] = [];
    for (const [threadId, state] of this.states) {
      if (state.subscribed) threadIds.push(threadId);
    }
    return threadIds;
  }

  leasedThreadIds(): ReadonlySet<ThreadId> {
    return new Set(this.subscribedThreadIds());
  }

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

  /** Keep the earliest arming sequence: a later ready upsert must not raise the bar past finals that landed after the first settle. */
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
