import {
  CommandId,
  OrchestrationCommand,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationSession,
  type OrchestrationThreadShell,
  type ProviderSession,
} from "@synara/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  planProviderRuntimeReconciliation,
  type ProviderRuntimeReconciliationPlan,
} from "./providerRuntimeReconciliation.ts";
import type { ProviderRuntimeBinding } from "./Services/ProviderSessionDirectory.ts";

const NOW = Date.parse("2026-07-23T20:00:30.000Z");
const THREAD_ID = ThreadId.makeUnsafe("thread-reconcile");
const OLD_TURN_ID = TurnId.makeUnsafe("turn-old");
const LIVE_TURN_ID = TurnId.makeUnsafe("turn-live");

function threadShell(overrides: Partial<OrchestrationThreadShell> = {}): OrchestrationThreadShell {
  return {
    id: THREAD_ID,
    projectId: ProjectId.makeUnsafe("project-reconcile"),
    title: "Runtime reconciliation",
    modelSelection: { provider: "codex", model: "gpt-5.6" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    associatedWorktreePath: null,
    associatedWorktreeBranch: null,
    associatedWorktreeRef: null,
    createBranchFlowCompleted: false,
    isPinned: false,
    parentThreadId: null,
    creationSource: null,
    sourceThreadId: null,
    sourceTurnId: null,
    gatewayOperationId: null,
    gatewayOperationIndex: null,
    subagentAgentId: null,
    subagentNickname: null,
    subagentRole: null,
    forkSourceThreadId: null,
    sidechatSourceThreadId: null,
    lastKnownPr: null,
    latestTurn: {
      turnId: OLD_TURN_ID,
      state: "running",
      requestedAt: "2026-07-23T20:00:00.000Z",
      startedAt: "2026-07-23T20:00:00.000Z",
      completedAt: null,
      assistantMessageId: null,
    },
    createdAt: "2026-07-23T19:00:00.000Z",
    updatedAt: "2026-07-23T20:00:00.000Z",
    archivedAt: null,
    handoff: null,
    session: {
      threadId: THREAD_ID,
      status: "running",
      providerName: "codex",
      runtimeMode: "full-access",
      activeTurnId: OLD_TURN_ID,
      lastError: null,
      updatedAt: "2026-07-23T20:00:00.000Z",
    },
    ...overrides,
  };
}

function binding(
  activeTurnId: string | null = OLD_TURN_ID,
  provider: ProviderRuntimeBinding["provider"] = "codex",
): ProviderRuntimeBinding {
  return {
    threadId: THREAD_ID,
    provider,
    providerInstanceId: provider,
    status: activeTurnId === null ? "stopped" : "running",
    lastSeenAt: "2026-07-23T20:00:00.000Z",
    runtimePayload: { activeTurnId },
  };
}

function liveSession(input: {
  readonly status: ProviderSession["status"];
  readonly activeTurnId?: TurnId;
  readonly provider?: ProviderSession["provider"];
  readonly lastError?: string;
}): ProviderSession {
  return {
    provider: input.provider ?? "codex",
    status: input.status,
    runtimeMode: "full-access",
    threadId: THREAD_ID,
    ...(input.activeTurnId !== undefined ? { activeTurnId: input.activeTurnId } : {}),
    ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
    createdAt: "2026-07-23T19:00:00.000Z",
    updatedAt: "2026-07-23T20:00:25.000Z",
  };
}

describe("planProviderRuntimeReconciliation", () => {
  it("preserves a live manual turn beyond the abandonment deadline", () => {
    // Assistant messages and tool progress do not advance the thread shell's
    // updatedAt. A long turn can have an old shell while its adapter is live.
    expect(
      planProviderRuntimeReconciliation({
        threads: [threadShell()],
        bindings: [binding()],
        liveSessions: [liveSession({ status: "running", activeTurnId: OLD_TURN_ID })],
        pumpHealth: [],
        nowMs: NOW + 46 * 60_000,
      }),
    ).toEqual([]);
  });

  it("checks for a recoverable row only for an exact missing root provider route", () => {
    const plan = (thread: OrchestrationThreadShell, session: ProviderSession) =>
      planProviderRuntimeReconciliation({
        threads: [thread],
        bindings: [],
        liveSessions: [session],
        pumpHealth: [],
        nowMs: NOW,
      });
    const thread = threadShell();
    const live = liveSession({ status: "running", activeTurnId: OLD_TURN_ID });
    expect(plan(thread, live)).toEqual([
      expect.objectContaining({
        action: "restore-missing-running-binding",
        providerInstanceId: "codex",
        runtimeTurnId: OLD_TURN_ID,
      }),
    ]);
    expect(plan(thread, { ...live, activeTurnId: LIVE_TURN_ID })).toEqual([]);
    expect(plan(thread, { ...live, providerInstanceId: "previous-instance" })).toEqual([]);
    expect(plan({ ...thread, creationSource: "provider_native" }, live)).toEqual([]);
  });

  it("repairs an empty active-turn binding only when the live and projected turns agree", () => {
    const live = liveSession({ status: "running", activeTurnId: OLD_TURN_ID });
    const currentBinding = { ...binding(), lifecycleGeneration: "local-generation" };
    const missingTurn = { ...currentBinding, runtimePayload: { activeTurnId: null } };
    const plan = (runtimeBinding: ProviderRuntimeBinding) =>
      planProviderRuntimeReconciliation({
        threads: [threadShell()],
        bindings: [runtimeBinding],
        liveSessions: [live],
        pumpHealth: [],
        nowMs: NOW,
      });

    expect(plan(missingTurn)).toEqual([
      expect.objectContaining({
        action: "restore-running-binding",
        runtimeTurnId: OLD_TURN_ID,
        lifecycleGeneration: "local-generation",
      }),
    ]);
    expect(plan({ ...missingTurn, status: "stopped" })).toEqual([]);
    expect(plan({ ...missingTurn, providerInstanceId: "other-instance" })).toEqual([]);
    expect(plan({ ...currentBinding, runtimePayload: { activeTurnId: LIVE_TURN_ID } })).toEqual([]);
  });

  it("realigns an aged automation startup with the still-live manual turn", () => {
    const thread = threadShell({
      latestTurn: {
        ...threadShell().latestTurn!,
        state: "interrupted",
        completedAt: "2026-07-23T20:00:10.000Z",
      },
      session: { ...threadShell().session!, status: "starting", activeTurnId: null },
    });
    expect(
      planProviderRuntimeReconciliation({
        threads: [thread],
        bindings: [binding(null)],
        liveSessions: [liveSession({ status: "running", activeTurnId: OLD_TURN_ID })],
        pumpHealth: [],
        nowMs: NOW + 46 * 60_000,
      }),
    ).toEqual([
      expect.objectContaining({ action: "align-running-turn", runtimeTurnId: OLD_TURN_ID }),
    ]);
  });

  it.each(["completed", "error"] as const)(
    "does not repeatedly reopen a final %s turn",
    (state) => {
      expect(
        planProviderRuntimeReconciliation({
          threads: [
            threadShell({
              latestTurn: {
                ...threadShell().latestTurn!,
                state,
                completedAt: "2026-07-23T20:00:10.000Z",
              },
            }),
          ],
          bindings: [binding()],
          liveSessions: [liveSession({ status: "running", activeTurnId: OLD_TURN_ID })],
          pumpHealth: [],
          nowMs: NOW + 46 * 60_000,
        }),
      ).toEqual([]);
    },
  );

  it("settles an abandoned starting session without a binding or live turn", () => {
    expect(
      planProviderRuntimeReconciliation({
        threads: [
          threadShell({
            latestTurn: {
              ...threadShell().latestTurn!,
              state: "interrupted",
              completedAt: "2026-07-23T20:00:10.000Z",
            },
            session: { ...threadShell().session!, status: "starting", activeTurnId: null },
          }),
        ],
        bindings: [],
        liveSessions: [],
        pumpHealth: [],
        nowMs: NOW + 46 * 60_000,
      }),
    ).toEqual([expect.objectContaining({ action: "settle-interrupted", projectedTurnId: null })]);
  });

  it("settles a stale projection when the live Adapter is ready with no active turn", () => {
    expect(
      planProviderRuntimeReconciliation({
        threads: [threadShell()],
        bindings: [binding(null)],
        liveSessions: [liveSession({ status: "ready" })],
        pumpHealth: [],
        nowMs: NOW,
        staleAfterMs: 10_000,
      }),
    ).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        threadId: THREAD_ID,
        projectedTurnId: OLD_TURN_ID,
        runtimeTurnId: null,
      }),
    ]);
  });

  it("trusts a terminal live error over stale active-turn metadata", () => {
    expect(
      planProviderRuntimeReconciliation({
        threads: [threadShell()],
        bindings: [binding()],
        liveSessions: [
          liveSession({
            status: "error",
            activeTurnId: OLD_TURN_ID,
            lastError: "Provider process exited.",
          }),
        ],
        pumpHealth: [],
        nowMs: NOW,
        staleAfterMs: 10_000,
      }),
    ).toEqual([
      expect.objectContaining({
        action: "settle-error",
        projectedTurnId: OLD_TURN_ID,
        runtimeTurnId: null,
        errorMessage: "Provider process exited.",
      }),
    ]);
  });

  it("realigns the projection when the live Adapter owns a newer turn", () => {
    expect(
      planProviderRuntimeReconciliation({
        threads: [threadShell()],
        bindings: [binding(LIVE_TURN_ID)],
        liveSessions: [liveSession({ status: "running", activeTurnId: LIVE_TURN_ID })],
        pumpHealth: [],
        nowMs: NOW,
        staleAfterMs: 10_000,
      }),
    ).toEqual([
      expect.objectContaining({
        action: "align-running-turn",
        projectedTurnId: OLD_TURN_ID,
        runtimeTurnId: LIVE_TURN_ID,
      }),
    ]);
  });

  it("does not second-guess matching, fresh, or shared child runtime state", () => {
    const matching = planProviderRuntimeReconciliation({
      threads: [threadShell()],
      bindings: [binding()],
      liveSessions: [liveSession({ status: "running", activeTurnId: OLD_TURN_ID })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });
    const fresh = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          session: {
            ...threadShell().session!,
            updatedAt: "2026-07-23T20:00:29.000Z",
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [liveSession({ status: "ready" })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });
    const childWithoutBinding = planProviderRuntimeReconciliation({
      threads: [threadShell({ parentThreadId: ThreadId.makeUnsafe("parent") })],
      bindings: [],
      liveSessions: [],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });
    const settledWithoutSession = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          session: null,
          latestTurn: {
            ...threadShell().latestTurn!,
            state: "completed",
            completedAt: "2026-07-23T20:00:05.000Z",
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(matching).toEqual([]);
    expect(fresh).toEqual([]);
    expect(childWithoutBinding).toEqual([]);
    expect(settledWithoutSession).toEqual([]);
  });

  it("does not recover a queued startup that has no concrete in-flight turn", () => {
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          latestTurn: {
            ...threadShell().latestTurn!,
            state: "completed",
            completedAt: "2026-07-23T20:00:05.000Z",
          },
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [liveSession({ status: "ready" })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([]);
  });

  it("aligns a queued startup when the live provider has acquired a turn", () => {
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          latestTurn: {
            ...threadShell().latestTurn!,
            state: "completed",
            completedAt: "2026-07-23T20:00:05.000Z",
          },
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
          },
        }),
      ],
      bindings: [binding(LIVE_TURN_ID)],
      liveSessions: [liveSession({ status: "running", activeTurnId: LIVE_TURN_ID })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "align-running-turn",
        projectedTurnId: null,
        runtimeTurnId: LIVE_TURN_ID,
      }),
    ]);
  });

  it("retains a running latest turn when its starting session update was partial", () => {
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [liveSession({ status: "ready" })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        projectedTurnId: OLD_TURN_ID,
        runtimeTurnId: null,
      }),
    ]);
  });

  it("settles a running latest turn projected under an idle session", () => {
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          session: {
            ...threadShell().session!,
            status: "idle",
            activeTurnId: null,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [liveSession({ status: "ready" })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        projectedTurnId: OLD_TURN_ID,
        runtimeTurnId: null,
      }),
    ]);
  });

  it.each(["ready", "error"] as const)(
    "settles a stale running turn without reopening its %s session",
    (status) => {
      const terminalSession = {
        ...threadShell().session!,
        status,
        activeTurnId: null,
      };
      const plans = planProviderRuntimeReconciliation({
        threads: [
          threadShell({
            session: terminalSession,
          }),
        ],
        bindings: [binding(null)],
        liveSessions: [liveSession({ status: "ready" })],
        pumpHealth: [],
        nowMs: NOW,
        staleAfterMs: 10_000,
      });

      expect(plans).toEqual([
        expect.objectContaining({
          action: "settle-terminal-projection",
          projectedTurnId: OLD_TURN_ID,
          runtimeTurnId: null,
          terminalSession,
        }),
      ]);
    },
  );

  it("does not let stale readiness complete a turn after a live provider error", () => {
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          session: {
            ...threadShell().session!,
            status: "ready",
            activeTurnId: null,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [
        liveSession({
          status: "error",
          lastError: "Provider stream failed.",
        }),
      ],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        projectedTurnId: OLD_TURN_ID,
        runtimeTurnId: null,
      }),
    ]);
  });

  it("does not attribute a live provider error to a different projected turn", () => {
    const plans = planProviderRuntimeReconciliation({
      threads: [threadShell()],
      bindings: [binding(LIVE_TURN_ID)],
      liveSessions: [
        liveSession({
          status: "error",
          activeTurnId: LIVE_TURN_ID,
          lastError: "Newer provider turn failed.",
        }),
      ],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        projectedTurnId: OLD_TURN_ID,
        runtimeTurnId: null,
      }),
    ]);
    expect(plans[0]?.reason).toContain(LIVE_TURN_ID);
  });

  it("prefers a recovered live session over a stale durable binding error", () => {
    const terminalSession = {
      ...threadShell().session!,
      status: "ready" as const,
      activeTurnId: null,
    };
    const plans = planProviderRuntimeReconciliation({
      threads: [threadShell({ session: terminalSession })],
      bindings: [
        {
          ...binding(null),
          status: "error",
          runtimePayload: {
            activeTurnId: null,
            lastError: "Previous provider failure.",
          },
        },
      ],
      liveSessions: [liveSession({ status: "ready" })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-terminal-projection",
        projectedTurnId: OLD_TURN_ID,
        terminalSession,
      }),
    ]);
  });

  /**
   * A plan is only ever consumed by building `thread.session.set` and
   * `thread.activity.append` from it (ProviderRuntimeReconciler.applyPlan). Those
   * commands are built in code and never decoded, so nothing but this check
   * enforces the schema-only refinements on what the plan carries - and this is
   * the stuck-thread recovery path, so a rejected command breaks exactly the
   * mechanism meant to un-stick the thread.
   */
  const commandsFromPlan = (
    plan: ProviderRuntimeReconciliationPlan,
    thread: OrchestrationThreadShell,
  ): ReadonlyArray<unknown> => {
    const now = new Date(NOW).toISOString();
    const runtimeMode = thread.session?.runtimeMode ?? thread.runtimeMode;
    const session: OrchestrationSession = {
      threadId: plan.threadId,
      status:
        plan.action === "align-running-turn"
          ? "running"
          : plan.action === "settle-error"
            ? "error"
            : plan.action === "settle-terminal-projection"
              ? plan.terminalSession.status
              : "interrupted",
      providerName:
        plan.action === "settle-terminal-projection"
          ? plan.terminalSession.providerName
          : plan.provider,
      runtimeMode:
        plan.action === "settle-terminal-projection"
          ? plan.terminalSession.runtimeMode
          : runtimeMode,
      activeTurnId:
        plan.action === "align-running-turn"
          ? plan.runtimeTurnId
          : plan.action === "settle-error"
            ? plan.projectedTurnId
            : plan.action === "settle-terminal-projection" &&
                plan.terminalSession.status === "error"
              ? plan.terminalSession.activeTurnId
              : null,
      lastError:
        plan.action === "settle-error"
          ? plan.errorMessage
          : plan.action === "settle-terminal-projection"
            ? plan.terminalSession.lastError
            : null,
      updatedAt: now,
    };
    return [
      {
        type: "thread.session.set",
        commandId: CommandId.makeUnsafe("cmd-session-set"),
        threadId: plan.threadId,
        session,
        createdAt: now,
      },
      {
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe("cmd-activity-append"),
        threadId: plan.threadId,
        activity: {
          id: "provider-runtime-reconcile:activity",
          tone: "info",
          kind: "provider.runtime.reconciled",
          summary: "Synara recovered a stale running state",
          payload: {
            provider: plan.provider,
            action: plan.action,
            reason: plan.reason,
            projectedTurnId: plan.projectedTurnId,
            runtimeTurnId: plan.runtimeTurnId,
          },
          turnId: plan.projectedTurnId,
          createdAt: now,
        },
        createdAt: now,
      },
    ];
  };

  const expectSchemaValidPlans = (
    plans: ReadonlyArray<ProviderRuntimeReconciliationPlan>,
    thread: OrchestrationThreadShell,
  ): void => {
    expect(plans.length).toBeGreaterThan(0);
    for (const command of plans.flatMap((plan) => commandsFromPlan(plan, thread))) {
      expect(() => Schema.decodeUnknownSync(OrchestrationCommand)(command)).not.toThrow();
    }
  };

  describe("plans only carry values their commands' schema accepts", () => {
    it("falls back to a real message when the live session reports a blank error", () => {
      const thread = threadShell();
      expectSchemaValidPlans(
        planProviderRuntimeReconciliation({
          threads: [thread],
          bindings: [binding()],
          liveSessions: [
            liveSession({ status: "error", activeTurnId: OLD_TURN_ID, lastError: "   " }),
          ],
          pumpHealth: [],
          nowMs: NOW,
          staleAfterMs: 10_000,
        }),
        thread,
      );
    });

    it("treats a blank projected turn id as absent instead of settling turn ''", () => {
      const thread = threadShell({
        session: { ...threadShell().session!, activeTurnId: "" as unknown as TurnId },
      });
      const plans = planProviderRuntimeReconciliation({
        threads: [thread],
        bindings: [binding(null)],
        liveSessions: [],
        pumpHealth: [],
        nowMs: NOW,
        staleAfterMs: 10_000,
      });
      expectSchemaValidPlans(plans, thread);
      // Absent, so it falls through to the latest running turn like a missing id.
      expect(plans[0]?.projectedTurnId).toBe(OLD_TURN_ID);
    });

    it("normalizes blank fields copied off a terminal projected session", () => {
      const thread = threadShell({
        session: {
          ...threadShell().session!,
          status: "error",
          providerName: "",
          lastError: "  ",
        },
      });
      expectSchemaValidPlans(
        planProviderRuntimeReconciliation({
          threads: [thread],
          bindings: [binding(null)],
          liveSessions: [],
          pumpHealth: [],
          nowMs: NOW,
          staleAfterMs: 10_000,
        }),
        thread,
      );
    });

    it("never aligns onto a blank live turn id", () => {
      const plans = planProviderRuntimeReconciliation({
        threads: [threadShell()],
        bindings: [binding()],
        liveSessions: [liveSession({ status: "running", activeTurnId: "" as unknown as TurnId })],
        pumpHealth: [],
        nowMs: NOW,
        staleAfterMs: 10_000,
      });
      // A live session that claims to be running but names no turn is evidence of
      // nothing. Aligning onto '' would write a session command the schema rejects.
      expect(plans).toEqual([]);
    });
  });

  it("does not settle while the provider's runtime-event pump is unhealthy", () => {
    // A quiet projection plus a missing/settled-looking live session is exactly
    // what a stalled event stream produces for a turn that is in fact
    // progressing. Settling on evidence the process cannot observe kills live
    // turns; the abandoned clock is the only escape hatch.
    const plans = planProviderRuntimeReconciliation({
      threads: [threadShell()],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [
        {
          provider: "codex",
          status: "recovering",
          consecutiveFailures: 2,
          updatedAt: "2026-07-23T20:00:29.000Z",
        },
      ],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([]);
  });

  it("does not settle while the runtime journal has uningested rows", () => {
    // Persisted-but-uningested rows starve the projection: its staleness is
    // manufactured, and a completed turn's terminal events may be sitting in
    // the queue. Settling here "recovers" a turn that finished normally.
    const plans = planProviderRuntimeReconciliation({
      threads: [threadShell()],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [],
      runtimeJournalLagging: true,
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([]);
  });

  it("still settles an abandoned thread despite a lagging runtime journal", () => {
    const abandonedAt = "2026-07-23T19:00:00.000Z";
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: abandonedAt,
          session: {
            ...threadShell().session!,
            updatedAt: abandonedAt,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [],
      runtimeJournalLagging: true,
      nowMs: NOW,
      staleAfterMs: 10_000,
      maxTurnAgeMs: 30 * 60_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        threadId: THREAD_ID,
        projectedTurnId: OLD_TURN_ID,
      }),
    ]);
  });

  it("still settles an abandoned thread despite an unhealthy pump, recording pump evidence", () => {
    const abandonedAt = "2026-07-23T19:00:00.000Z";
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: abandonedAt,
          session: {
            ...threadShell().session!,
            updatedAt: abandonedAt,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [
        {
          provider: "codex",
          status: "recovering",
          consecutiveFailures: 2,
          updatedAt: "2026-07-23T20:00:29.000Z",
        },
      ],
      nowMs: NOW,
      staleAfterMs: 10_000,
      maxTurnAgeMs: 30 * 60_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        threadId: THREAD_ID,
        projectedTurnId: OLD_TURN_ID,
      }),
    ]);
    expect(plans[0]?.reason).toContain("runtime-event pump is recovering");
  });

  it("does not abandon a turn past the max age while assistant messages still advance", () => {
    // The reconciliation query overlays the latest message activity onto the
    // shell timestamp. A streaming turn must not become a settle candidate just
    // because the persisted thread/session lifecycle rows have stayed quiet.
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: "2026-07-23T20:00:28.000Z",
          session: {
            ...threadShell().session!,
            updatedAt: "2026-07-23T19:00:00.000Z",
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [liveSession({ status: "ready" })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
      maxTurnAgeMs: 30 * 60_000,
    });

    expect(plans).toEqual([]);
  });

  it("settles a start stranded without a turn on the shorter stalled-start bound", () => {
    // Ten minutes of `starting` with no turn is not a live turn: the turn start
    // is already bounded elsewhere, so the projection must recover before the
    // full max turn age.
    const stalledAt = "2026-07-23T19:50:00.000Z";
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: stalledAt,
          latestTurn: {
            ...threadShell().latestTurn!,
            state: "completed",
            completedAt: stalledAt,
          },
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
            updatedAt: stalledAt,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        threadId: THREAD_ID,
        projectedTurnId: null,
        runtimeTurnId: null,
      }),
    ]);
    expect(plans[0]?.reason).toContain("stranded with no turn");
  });

  it.each(["starting", "running"] as const)(
    "preserves a live connection while a %s projection has no turn",
    (status) => {
      const stalledAt = "2026-07-23T19:50:00.000Z";
      const plans = planProviderRuntimeReconciliation({
        threads: [
          threadShell({
            updatedAt: stalledAt,
            latestTurn: null,
            session: {
              ...threadShell().session!,
              status,
              activeTurnId: null,
              updatedAt: stalledAt,
            },
          }),
        ],
        bindings: [binding(null)],
        // This adapter is still connecting now. The old projection is not
        // evidence that this live connection has exhausted its owned timeout.
        liveSessions: [liveSession({ status: "connecting" })],
        pumpHealth: [],
        nowMs: NOW,
        staleAfterMs: 10_000,
      });

      expect(plans).toEqual([]);
    },
  );

  it("realigns a start without a projected turn when the live provider owns one", () => {
    const stalledAt = "2026-07-23T19:50:00.000Z";
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: stalledAt,
          latestTurn: null,
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
            updatedAt: stalledAt,
          },
        }),
      ],
      bindings: [binding(LIVE_TURN_ID)],
      liveSessions: [liveSession({ status: "running", activeTurnId: LIVE_TURN_ID })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "align-running-turn",
        projectedTurnId: null,
        runtimeTurnId: LIVE_TURN_ID,
      }),
    ]);
  });

  it("retains the abandoned escape for a connection with no projected progress", () => {
    const abandonedAt = "2026-07-23T19:00:00.000Z";
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: abandonedAt,
          latestTurn: null,
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
            updatedAt: abandonedAt,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [liveSession({ status: "connecting" })],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([
      expect.objectContaining({
        action: "settle-interrupted",
        projectedTurnId: null,
        runtimeTurnId: null,
      }),
    ]);
    expect(plans[0]?.reason).toContain("over 45 minutes");
  });

  it("does not settle a fresh start that has no provider turn yet", () => {
    const freshAt = "2026-07-23T20:00:00.000Z";
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: freshAt,
          latestTurn: {
            ...threadShell().latestTurn!,
            state: "interrupted",
            completedAt: freshAt,
          },
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
            updatedAt: freshAt,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [],
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([]);
  });

  it("honors a lagging runtime journal for a stalled start until the max turn age", () => {
    // Rows sitting in the journal may hold the turn.started for this start, so
    // the stalled-start clock must not preempt ingestion catching up.
    const stalledAt = "2026-07-23T19:50:00.000Z";
    const plans = planProviderRuntimeReconciliation({
      threads: [
        threadShell({
          updatedAt: stalledAt,
          latestTurn: {
            ...threadShell().latestTurn!,
            state: "completed",
            completedAt: stalledAt,
          },
          session: {
            ...threadShell().session!,
            status: "starting",
            activeTurnId: null,
            updatedAt: stalledAt,
          },
        }),
      ],
      bindings: [binding(null)],
      liveSessions: [],
      pumpHealth: [],
      runtimeJournalLagging: true,
      nowMs: NOW,
      staleAfterMs: 10_000,
    });

    expect(plans).toEqual([]);
  });
});
