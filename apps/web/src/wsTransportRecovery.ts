// FILE: wsTransportRecovery.ts
// Purpose: Pure transitions for WsTransport's protocol-recovery state: the
//          recovery episode phase (ready / scheduled / recovering / tripped),
//          the failed-candidate marker, and the consecutive-defect breaker.
// Layer: Web transport helpers
// Exports: WsRecoveryState and one transition per recovery event.
//
// WsTransport owns every side effect (timers, microtasks, reconnect, console,
// state listeners, stream teardown) and every guard on its own fields
// (disposed, current feature session, session.failed, runtime identity). These
// functions only decide the next state and what the caller should do.
//
// The state keeps WsTransport's flat field layout: transport tests seed and
// inspect these exact fields (for example a "ready" state carrying an episode
// ref), so the encoding stays as-is and only the transitions live here.
//
// Field meaning per phase:
// - ready:      episodeRef, suppressedSessionId, firstFailureAt are null and
//               escalated is false (after a reset); candidate/defects may be set.
// - scheduled:  episodeRef, suppressedSessionId, firstFailureAt set; escalated false.
// - recovering: as scheduled; escalated flips once the diagnostic is logged.
// - tripped:    terminal; episodeRef is the tripping failure. Other episode
//               fields keep whatever the previous phase left (never read).
// candidateFailedSessionId and the defect counter live across phases.

export type WsRecoveryPhase = "ready" | "scheduled" | "recovering" | "tripped";

export interface WsRecoveryState {
  readonly phase: WsRecoveryPhase;
  readonly episodeRef: string | null;
  /** The failed session whose recovery is queued; a stale microtask is ignored. */
  readonly suppressedSessionId: number | null;
  /** A candidate that failed while a reconnect was in flight (any non-tripped phase). */
  readonly candidateFailedSessionId: number | null;
  readonly firstFailureAt: number | null;
  /** Whether the "still running" diagnostic was already logged for this episode. */
  readonly escalated: boolean;
  /** Sessions whose RpcClientDefect was already counted (one count per session). */
  readonly countedDefectSessions: ReadonlySet<number>;
  readonly consecutiveDefects: number;
}

export function createInitialWsRecoveryState(): WsRecoveryState {
  return {
    phase: "ready",
    episodeRef: null,
    suppressedSessionId: null,
    candidateFailedSessionId: null,
    firstFailureAt: null,
    escalated: false,
    countedDefectSessions: new Set(),
    consecutiveDefects: 0,
  };
}

export function isWsRecoveryTripped(state: WsRecoveryState): boolean {
  return state.phase === "tripped";
}

export function isWsRecoveryCandidateFailed(state: WsRecoveryState, sessionId: number): boolean {
  return state.candidateFailedSessionId === sessionId;
}

export type WsRecoveryFailureDecision =
  /** Recovery is tripped; the failure is not acted on. */
  | "ignore"
  /** The defect budget is exhausted: the caller trips the breaker. */
  | "trip"
  /** A reconnect is in flight: retry only after it settles, if still current. */
  | "await-reconnect"
  /** Schedule recovery now. */
  | "schedule";

/**
 * A protocol failure was classified for the current, not-yet-failed session.
 * Counts at most one defect per session, then decides how to recover.
 */
export function wsRecoveryOnProtocolFailure(
  state: WsRecoveryState,
  input: {
    readonly sessionId: number;
    readonly isDefect: boolean;
    readonly reconnectInFlight: boolean;
    readonly defectThreshold: number;
  },
): { readonly state: WsRecoveryState; readonly decision: WsRecoveryFailureDecision } {
  if (isWsRecoveryTripped(state)) return { state, decision: "ignore" };
  let next = state;
  if (input.isDefect && !state.countedDefectSessions.has(input.sessionId)) {
    const countedDefectSessions = new Set(state.countedDefectSessions);
    countedDefectSessions.add(input.sessionId);
    const consecutiveDefects = state.consecutiveDefects + 1;
    next = { ...state, countedDefectSessions, consecutiveDefects };
    if (consecutiveDefects >= input.defectThreshold) return { state: next, decision: "trip" };
  }
  if (input.reconnectInFlight) {
    return {
      state: { ...next, candidateFailedSessionId: input.sessionId },
      decision: "await-reconnect",
    };
  }
  return { state: next, decision: "schedule" };
}

/**
 * Queue recovery for a failed session. Starts a new episode from any
 * non-tripped phase (including replacing a scheduled or running one) and resets
 * the escalation diagnostic.
 */
export function wsRecoveryOnScheduled(
  state: WsRecoveryState,
  input: { readonly sessionId: number; readonly episodeRef: string; readonly now: number },
): { readonly state: WsRecoveryState; readonly scheduled: boolean } {
  if (isWsRecoveryTripped(state)) return { state, scheduled: false };
  return {
    state: {
      ...state,
      phase: "scheduled",
      suppressedSessionId: input.sessionId,
      episodeRef: input.episodeRef,
      firstFailureAt: input.now,
      escalated: false,
    },
    scheduled: true,
  };
}

/**
 * The queued recovery microtask runs. It starts only if the same episode is
 * still scheduled and its failed session is still the current one. Returns the
 * episode clock; the caller falls back to its own clock when it is unset.
 */
export function wsRecoveryOnScheduledRunStart(
  state: WsRecoveryState,
  input: { readonly episodeRef: string; readonly currentSessionId: number | undefined },
):
  | { readonly state: WsRecoveryState; readonly start: false }
  | {
      readonly state: WsRecoveryState;
      readonly start: true;
      readonly firstFailureAt: number | null;
    } {
  if (isWsRecoveryTripped(state)) return { state, start: false };
  if (state.episodeRef !== input.episodeRef || state.phase !== "scheduled") {
    return { state, start: false };
  }
  if (input.currentSessionId !== state.suppressedSessionId) return { state, start: false };
  return {
    state: { ...state, phase: "recovering", candidateFailedSessionId: null },
    start: true,
    firstFailureAt: state.firstFailureAt,
  };
}

/**
 * A candidate session was adopted. Ends a scheduled/recovering episode, clears
 * the failed-candidate marker and the per-session defect set. The consecutive
 * defect count survives: only a successful application RPC resets it. No-op
 * while ready (the candidate marker is kept) or tripped (terminal).
 */
export function wsRecoveryOnSessionAdopted(state: WsRecoveryState): WsRecoveryState {
  if (state.phase === "tripped" || state.phase === "ready") return state;
  return {
    ...state,
    phase: "ready",
    episodeRef: null,
    suppressedSessionId: null,
    candidateFailedSessionId: null,
    firstFailureAt: null,
    escalated: false,
    countedDefectSessions: new Set(),
  };
}

/** A healthy runtime answered an application RPC: reset the defect budget while ready. */
export function wsRecoveryOnApplicationSuccess(state: WsRecoveryState): WsRecoveryState {
  if (state.phase !== "ready") return state;
  if (state.consecutiveDefects === 0 && state.countedDefectSessions.size === 0) return state;
  return { ...state, consecutiveDefects: 0, countedDefectSessions: new Set() };
}

/**
 * Checks whether the "recovery is still running" diagnostic is due. Logs once
 * per recovering episode, `thresholdMs` after the episode's first failure. The
 * caller computes the logged duration from its own clock read.
 */
export function wsRecoveryOnEscalationCheck(
  state: WsRecoveryState,
  input: { readonly now: number; readonly thresholdMs: number },
):
  | { readonly state: WsRecoveryState; readonly log: false }
  | {
      readonly state: WsRecoveryState;
      readonly log: true;
      readonly episodeRef: string | null;
      readonly firstFailureAt: number;
    } {
  if (state.phase !== "recovering" || state.escalated) return { state, log: false };
  const firstFailureAt = state.firstFailureAt;
  if (firstFailureAt === null || input.now - firstFailureAt < input.thresholdMs) {
    return { state, log: false };
  }
  return {
    state: { ...state, escalated: true },
    log: true,
    episodeRef: state.episodeRef,
    firstFailureAt,
  };
}

/** Trip the breaker. Terminal; a second trip is ignored. */
export function wsRecoveryOnTripped(
  state: WsRecoveryState,
  episodeRef: string,
): { readonly state: WsRecoveryState; readonly tripped: boolean } {
  if (isWsRecoveryTripped(state)) return { state, tripped: false };
  return { state: { ...state, phase: "tripped", episodeRef }, tripped: true };
}

/** Each reconnect attempt starts with a fresh candidate: forget the previous failed one. */
export function wsRecoveryOnReconnectAttempt(state: WsRecoveryState): WsRecoveryState {
  if (state.candidateFailedSessionId === null) return state;
  return { ...state, candidateFailedSessionId: null };
}
