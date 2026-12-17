import { describe, expect, it } from "vitest";

import {
  createInitialWsRecoveryState,
  isWsRecoveryCandidateFailed,
  isWsRecoveryTripped,
  wsRecoveryOnApplicationSuccess,
  wsRecoveryOnEscalationCheck,
  wsRecoveryOnProtocolFailure,
  wsRecoveryOnReconnectAttempt,
  wsRecoveryOnScheduled,
  wsRecoveryOnScheduledRunStart,
  wsRecoveryOnSessionAdopted,
  wsRecoveryOnTripped,
  type WsRecoveryPhase,
  type WsRecoveryState,
} from "./wsTransportRecovery";

const THRESHOLD = 2;

const READY = createInitialWsRecoveryState();
const SCHEDULED: WsRecoveryState = {
  ...READY,
  phase: "scheduled",
  episodeRef: "sock-0001",
  suppressedSessionId: 1,
  firstFailureAt: 1_000,
};
const RECOVERING: WsRecoveryState = { ...SCHEDULED, phase: "recovering" };
const TRIPPED: WsRecoveryState = { ...RECOVERING, phase: "tripped", episodeRef: "sock-0002" };

const BY_PHASE: Record<WsRecoveryPhase, WsRecoveryState> = {
  ready: READY,
  scheduled: SCHEDULED,
  recovering: RECOVERING,
  tripped: TRIPPED,
};

function inPhase(phase: WsRecoveryPhase, overrides: Partial<WsRecoveryState> = {}) {
  return { ...BY_PHASE[phase], ...overrides };
}

function failure(
  state: WsRecoveryState,
  input: Partial<{ sessionId: number; isDefect: boolean; reconnectInFlight: boolean }> = {},
) {
  return wsRecoveryOnProtocolFailure(state, {
    sessionId: 1,
    isDefect: false,
    reconnectInFlight: false,
    defectThreshold: THRESHOLD,
    ...input,
  });
}

describe("wsTransportRecovery", () => {
  describe("initial state and accessors", () => {
    it("starts ready with no episode, candidate or defects", () => {
      expect(createInitialWsRecoveryState()).toEqual({
        phase: "ready",
        episodeRef: null,
        suppressedSessionId: null,
        candidateFailedSessionId: null,
        firstFailureAt: null,
        escalated: false,
        countedDefectSessions: new Set(),
        consecutiveDefects: 0,
      });
      expect(isWsRecoveryTripped(READY)).toBe(false);
      expect(isWsRecoveryTripped(TRIPPED)).toBe(true);
    });

    it("gives each initial state its own defect set", () => {
      expect(createInitialWsRecoveryState().countedDefectSessions).not.toBe(
        createInitialWsRecoveryState().countedDefectSessions,
      );
    });

    it("matches the failed candidate by session id only", () => {
      const state = inPhase("ready", { candidateFailedSessionId: 4 });
      expect(isWsRecoveryCandidateFailed(state, 4)).toBe(true);
      expect(isWsRecoveryCandidateFailed(state, 5)).toBe(false);
      expect(isWsRecoveryCandidateFailed(READY, 4)).toBe(false);
    });
  });

  describe("wsRecoveryOnProtocolFailure", () => {
    it("ignores every failure once tripped", () => {
      const state = inPhase("tripped", { consecutiveDefects: 1 });
      const step = failure(state, { isDefect: true, reconnectInFlight: true });
      expect(step.decision).toBe("ignore");
      expect(step.state).toBe(state);
    });

    it.each(["ready", "scheduled", "recovering"] as const)(
      "schedules a non-defect failure while %s without counting it",
      (phase) => {
        const state = inPhase(phase);
        const step = failure(state);
        expect(step.decision).toBe("schedule");
        expect(step.state).toBe(state);
      },
    );

    it.each(["ready", "scheduled", "recovering"] as const)(
      "marks the candidate failed while %s when a reconnect is in flight",
      (phase) => {
        const step = failure(inPhase(phase), { sessionId: 7, reconnectInFlight: true });
        expect(step.decision).toBe("await-reconnect");
        expect(step.state).toEqual({ ...inPhase(phase), candidateFailedSessionId: 7 });
      },
    );

    it("counts one defect per session without mutating the previous state", () => {
      const initial = createInitialWsRecoveryState();
      const first = failure(initial, { sessionId: 1, isDefect: true });
      expect(first.decision).toBe("schedule");
      expect(first.state.consecutiveDefects).toBe(1);
      expect([...first.state.countedDefectSessions]).toEqual([1]);
      expect(initial.countedDefectSessions.size).toBe(0);
      expect(initial.consecutiveDefects).toBe(0);

      const repeat = failure(first.state, { sessionId: 1, isDefect: true });
      expect(repeat.decision).toBe("schedule");
      expect(repeat.state).toBe(first.state);
    });

    it("trips at the threshold before marking the candidate or touching the phase", () => {
      const state = inPhase("recovering", {
        countedDefectSessions: new Set([1]),
        consecutiveDefects: 1,
      });
      const step = failure(state, { sessionId: 2, isDefect: true, reconnectInFlight: true });
      expect(step.decision).toBe("trip");
      expect(step.state.consecutiveDefects).toBe(2);
      expect([...step.state.countedDefectSessions]).toEqual([1, 2]);
      expect(step.state.candidateFailedSessionId).toBeNull();
      expect(step.state.phase).toBe("recovering");
    });

    it("trips on a count seeded without counted sessions", () => {
      const step = failure(inPhase("ready", { consecutiveDefects: 1 }), {
        sessionId: 2,
        isDefect: true,
      });
      expect(step.decision).toBe("trip");
    });

    it("counts a defect and then waits for an in-flight reconnect below the threshold", () => {
      const step = failure(READY, { sessionId: 3, isDefect: true, reconnectInFlight: true });
      expect(step.decision).toBe("await-reconnect");
      expect(step.state.consecutiveDefects).toBe(1);
      expect(step.state.candidateFailedSessionId).toBe(3);
    });
  });

  describe("wsRecoveryOnScheduled", () => {
    it.each(["ready", "scheduled", "recovering"] as const)(
      "starts a new scheduled episode from %s and keeps the candidate and defects",
      (phase) => {
        const state = inPhase(phase, {
          escalated: true,
          candidateFailedSessionId: 9,
          countedDefectSessions: new Set([9]),
          consecutiveDefects: 1,
        });
        const step = wsRecoveryOnScheduled(state, {
          sessionId: 5,
          episodeRef: "sock-0005",
          now: 42,
        });
        expect(step.scheduled).toBe(true);
        expect(step.state).toEqual({
          ...state,
          phase: "scheduled",
          episodeRef: "sock-0005",
          suppressedSessionId: 5,
          firstFailureAt: 42,
          escalated: false,
        });
        expect(step.state.countedDefectSessions).toBe(state.countedDefectSessions);
      },
    );

    it("refuses to schedule once tripped", () => {
      const step = wsRecoveryOnScheduled(TRIPPED, { sessionId: 1, episodeRef: "x", now: 1 });
      expect(step.scheduled).toBe(false);
      expect(step.state).toBe(TRIPPED);
    });
  });

  describe("wsRecoveryOnScheduledRunStart", () => {
    it("starts recovering for the same episode and session and clears the candidate", () => {
      const state = inPhase("scheduled", { candidateFailedSessionId: 1 });
      const step = wsRecoveryOnScheduledRunStart(state, {
        episodeRef: "sock-0001",
        currentSessionId: 1,
      });
      expect(step.start).toBe(true);
      if (!step.start) return;
      expect(step.firstFailureAt).toBe(1_000);
      expect(step.state).toEqual({ ...state, phase: "recovering", candidateFailedSessionId: null });
    });

    it("passes an unset episode clock through for the caller's fallback", () => {
      const step = wsRecoveryOnScheduledRunStart(inPhase("scheduled", { firstFailureAt: null }), {
        episodeRef: "sock-0001",
        currentSessionId: 1,
      });
      expect(step).toMatchObject({ start: true, firstFailureAt: null });
    });

    it.each([
      ["a different episode", { episodeRef: "sock-0009", currentSessionId: 1 }],
      ["a replaced session", { episodeRef: "sock-0001", currentSessionId: 2 }],
      ["no current session", { episodeRef: "sock-0001", currentSessionId: undefined }],
    ])("ignores %s", (_label, input) => {
      const step = wsRecoveryOnScheduledRunStart(SCHEDULED, input);
      expect(step.start).toBe(false);
      expect(step.state).toBe(SCHEDULED);
    });

    it.each(["ready", "recovering", "tripped"] as const)("ignores a run while %s", (phase) => {
      const state = inPhase(phase, { episodeRef: "sock-0001", suppressedSessionId: 1 });
      const step = wsRecoveryOnScheduledRunStart(state, {
        episodeRef: "sock-0001",
        currentSessionId: 1,
      });
      expect(step.start).toBe(false);
      expect(step.state).toBe(state);
    });
  });

  describe("wsRecoveryOnSessionAdopted", () => {
    it.each(["scheduled", "recovering"] as const)(
      "returns to ready from %s, keeping only the consecutive count",
      (phase) => {
        const counted = new Set([1, 3]);
        const state = inPhase(phase, {
          escalated: true,
          candidateFailedSessionId: 3,
          countedDefectSessions: counted,
          consecutiveDefects: 1,
        });
        const next = wsRecoveryOnSessionAdopted(state);
        expect(next).toEqual({ ...READY, consecutiveDefects: 1 });
        expect(counted.size).toBe(2);
      },
    );

    it.each(["ready", "tripped"] as const)("does nothing while %s", (phase) => {
      const state = inPhase(phase, {
        candidateFailedSessionId: 3,
        countedDefectSessions: new Set([3]),
        consecutiveDefects: 1,
      });
      expect(wsRecoveryOnSessionAdopted(state)).toBe(state);
    });
  });

  describe("wsRecoveryOnApplicationSuccess", () => {
    it("resets the defect budget while ready and keeps everything else", () => {
      const state = inPhase("ready", {
        episodeRef: "sock-1234",
        candidateFailedSessionId: 4,
        countedDefectSessions: new Set([1]),
        consecutiveDefects: 1,
      });
      const next = wsRecoveryOnApplicationSuccess(state);
      expect(next).toEqual({
        ...state,
        countedDefectSessions: new Set(),
        consecutiveDefects: 0,
      });
    });

    it.each([
      ["a count without counted sessions", { consecutiveDefects: 1 }],
      ["counted sessions without a count", { countedDefectSessions: new Set([1]) }],
    ])("resets %s", (_label, overrides) => {
      const next = wsRecoveryOnApplicationSuccess(inPhase("ready", overrides));
      expect(next.consecutiveDefects).toBe(0);
      expect(next.countedDefectSessions.size).toBe(0);
    });

    it("returns the same state when there is nothing to reset", () => {
      expect(wsRecoveryOnApplicationSuccess(READY)).toBe(READY);
    });

    it.each(["scheduled", "recovering", "tripped"] as const)("does nothing while %s", (phase) => {
      const state = inPhase(phase, { countedDefectSessions: new Set([1]), consecutiveDefects: 1 });
      expect(wsRecoveryOnApplicationSuccess(state)).toBe(state);
    });
  });

  describe("wsRecoveryOnEscalationCheck", () => {
    it("logs once the threshold has passed, then never again for the episode", () => {
      const step = wsRecoveryOnEscalationCheck(RECOVERING, { now: 21_000, thresholdMs: 20_000 });
      expect(step).toEqual({
        state: { ...RECOVERING, escalated: true },
        log: true,
        episodeRef: "sock-0001",
        firstFailureAt: 1_000,
      });

      const again = wsRecoveryOnEscalationCheck(step.state, { now: 50_000, thresholdMs: 20_000 });
      expect(again.log).toBe(false);
      expect(again.state).toBe(step.state);
    });

    it("logs exactly at the threshold", () => {
      const step = wsRecoveryOnEscalationCheck(RECOVERING, { now: 21_000, thresholdMs: 20_000 });
      expect(step.log).toBe(true);
    });

    it.each([
      ["before the threshold", RECOVERING, 20_999],
      ["without an episode clock", inPhase("recovering", { firstFailureAt: null }), 1e9],
    ])("does not log %s", (_label, state, now) => {
      const step = wsRecoveryOnEscalationCheck(state, { now, thresholdMs: 20_000 });
      expect(step.log).toBe(false);
      expect(step.state).toBe(state);
    });

    it.each(["ready", "scheduled", "tripped"] as const)("never logs while %s", (phase) => {
      const state = inPhase(phase, { firstFailureAt: 0 });
      const step = wsRecoveryOnEscalationCheck(state, { now: 1e9, thresholdMs: 20_000 });
      expect(step.log).toBe(false);
      expect(step.state).toBe(state);
    });
  });

  describe("wsRecoveryOnTripped", () => {
    it.each(["ready", "scheduled", "recovering"] as const)(
      "trips from %s and leaves every other field as it was",
      (phase) => {
        const state = inPhase(phase, {
          candidateFailedSessionId: 2,
          countedDefectSessions: new Set([1, 2]),
          consecutiveDefects: 2,
        });
        const step = wsRecoveryOnTripped(state, "sock-0007");
        expect(step.tripped).toBe(true);
        expect(step.state).toEqual({ ...state, phase: "tripped", episodeRef: "sock-0007" });
      },
    );

    it("is terminal: a second trip keeps the first ref", () => {
      const step = wsRecoveryOnTripped(TRIPPED, "sock-0008");
      expect(step.tripped).toBe(false);
      expect(step.state).toBe(TRIPPED);
    });
  });

  describe("wsRecoveryOnReconnectAttempt", () => {
    it.each(["ready", "scheduled", "recovering", "tripped"] as const)(
      "clears the failed candidate while %s without touching anything else",
      (phase) => {
        const state = inPhase(phase, { candidateFailedSessionId: 6 });
        expect(wsRecoveryOnReconnectAttempt(state)).toEqual({
          ...state,
          candidateFailedSessionId: null,
        });
      },
    );

    it("returns the same state when no candidate is marked", () => {
      expect(wsRecoveryOnReconnectAttempt(READY)).toBe(READY);
    });
  });
});
