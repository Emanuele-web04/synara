import { ThreadId, type OrchestrationSession } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { canAdoptFirstTurnProvider, deriveTurnStartSession } from "./turnStartSession.ts";

const THREAD_ID = ThreadId.makeUnsafe("thread-turn-start-session");
const REQUESTED_AT = "2026-07-21T00:00:00.000Z";

function makeSession(status: OrchestrationSession["status"]): OrchestrationSession {
  return {
    threadId: THREAD_ID,
    status,
    providerName: "codex",
    providerInstanceId: "codex",
    runtimeMode: "approval-required",
    activeTurnId: null,
    lastError: status === "error" ? "runtime exploded" : null,
    updatedAt: "2026-07-20T00:00:00.000Z",
  };
}

function derive(currentSession: OrchestrationSession | null) {
  return deriveTurnStartSession({
    threadId: THREAD_ID,
    currentSession,
    providerName: "pi",
    requestedRuntimeMode: "full-access",
    requestedAt: REQUESTED_AT,
  });
}

describe("deriveTurnStartSession", () => {
  it("ignores imported history when deciding first-turn provider adoption", () => {
    expect(
      canAdoptFirstTurnProvider({
        hasLatestTurn: false,
        hasSession: false,
        messages: [{ source: "fork-import" }, { source: "handoff-import" }, { source: "native" }],
      }),
    ).toBe(true);

    expect(
      canAdoptFirstTurnProvider({
        hasLatestTurn: false,
        hasSession: false,
        messages: [{ source: "fork-import" }, { source: "native" }, { source: "native" }],
      }),
    ).toBe(false);

    expect(
      canAdoptFirstTurnProvider({
        hasLatestTurn: true,
        hasSession: false,
        messages: [{ source: "fork-import" }],
      }),
    ).toBe(false);
  });

  it("preserves established provider settings when restarting an idle session", () => {
    expect(derive(makeSession("ready"))).toMatchObject({
      status: "starting",
      providerName: "codex",
      runtimeMode: "approval-required",
      activeTurnId: null,
      lastError: null,
    });
  });

  it.each(["starting", "running"] as const)("does not replace a %s session", (status) => {
    expect(derive(makeSession(status))).toBeNull();
  });

  it("clears terminal error details when a new turn starts", () => {
    expect(derive(makeSession("error"))).toMatchObject({
      status: "starting",
      activeTurnId: null,
      lastError: null,
    });
  });

  it("carries negotiated native turn steering forward with the provider binding", () => {
    // Regression: a turn-start upsert that drops the flag rewrites the session
    // row without it, so the composer can never route a native steer for the
    // rest of the thread's life (observed live: mid-turn messages interrupted
    // the running turn instead of steering it).
    const session: OrchestrationSession = {
      ...makeSession("ready"),
      supportsNativeTurnSteering: true,
    };
    expect(derive(session)).toMatchObject({
      status: "starting",
      supportsNativeTurnSteering: true,
    });
  });

  it("does not carry steering across an unestablished provider binding", () => {
    const session: OrchestrationSession = {
      ...makeSession("ready"),
      supportsNativeTurnSteering: true,
    };
    const derived = deriveTurnStartSession({
      threadId: THREAD_ID,
      currentSession: session,
      providerName: "pi",
      requestedRuntimeMode: "full-access",
      requestedAt: REQUESTED_AT,
      sessionProviderEstablished: false,
    });
    expect(derived?.supportsNativeTurnSteering).toBeUndefined();
  });
});
