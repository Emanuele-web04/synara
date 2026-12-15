export type WsRecoveryPhase = "ready" | "scheduled" | "recovering" | "tripped";

export interface WsRecoveryState {
  readonly phase: WsRecoveryPhase;
  readonly episodeRef: string | null;
  readonly suppressedSessionId: number | null;
  readonly candidateFailedSessionId: number | null;
  readonly firstFailureAt: number | null;
  readonly escalated: boolean;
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

export type WsRecoveryFailureDecision = "ignore" | "trip" | "await-reconnect" | "schedule";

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

/** The consecutive defect count survives adoption: only a successful application RPC resets it. */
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

export function wsRecoveryOnApplicationSuccess(state: WsRecoveryState): WsRecoveryState {
  if (state.phase !== "ready") return state;
  if (state.consecutiveDefects === 0 && state.countedDefectSessions.size === 0) return state;
  return { ...state, consecutiveDefects: 0, countedDefectSessions: new Set() };
}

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

export function wsRecoveryOnTripped(
  state: WsRecoveryState,
  episodeRef: string,
): { readonly state: WsRecoveryState; readonly tripped: boolean } {
  if (isWsRecoveryTripped(state)) return { state, tripped: false };
  return { state: { ...state, phase: "tripped", episodeRef }, tripped: true };
}

export function wsRecoveryOnReconnectAttempt(state: WsRecoveryState): WsRecoveryState {
  if (state.candidateFailedSessionId === null) return state;
  return { ...state, candidateFailedSessionId: null };
}
