import { it as effectIt } from "@effect/vitest";
import { TestClock } from "effect/testing";
import { ThreadId, TurnId, type ProviderSession } from "@synara/contracts";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  clearAcpActiveTurn,
  finalizeAcpActiveTurnCost,
  forkAcpAdapterTurnIdleWatchdog,
  recordAcpSessionCost,
  resolveAcpSessionCwd,
  readAcpResumeSessionId,
  setAcpDiscoveryCacheEntry,
  isRenderableAcpAssistantDelta,
  isAcpNestedTaskToolCall,
  shouldIgnoreAcpInterrupt,
  resolveRequestedAcpSessionModeId,
  resolveAcpTurnInteractionMode,
  scopeAcpRuntimeItemIdForTurn,
  scopeAcpToolCallStateForTurn,
  makeAcpSessionUpdateDrain,
  waitForAcpQueuedTurnEventsDrained,
  withAcpPlanModePrompt,
} from "./AcpAdapterSessionSupport.ts";

describe("ACP adapter session support", () => {
  it("resolves plan, approval, full-access, and fallback ACP modes in policy order", () => {
    const aliases = {
      plan: ["plan", "architect"],
      implement: ["code", "agent", "default", "chat", "implement"],
      approval: ["ask"],
    } as const;
    const modeState = {
      currentModeId: "current",
      availableModes: [
        { id: "architecture", name: "Architect", description: "Plan changes" },
        { id: "ask", name: "Ask" },
        { id: "code", name: "Code" },
      ],
    };

    expect(
      resolveRequestedAcpSessionModeId({
        interactionMode: "plan",
        runtimeMode: "full-access",
        modeState,
        aliases,
      }),
    ).toBe("architecture");
    expect(
      resolveRequestedAcpSessionModeId({
        interactionMode: "debug",
        runtimeMode: "approval-required",
        modeState,
        aliases,
      }),
    ).toBe("ask");
    expect(
      resolveRequestedAcpSessionModeId({
        interactionMode: "debug",
        runtimeMode: "full-access",
        modeState,
        aliases,
      }),
    ).toBe("code");
    expect(
      resolveRequestedAcpSessionModeId({
        interactionMode: "default",
        runtimeMode: "full-access",
        modeState: {
          currentModeId: "current",
          availableModes: [
            { id: "plan", name: "Plan" },
            { id: "custom", name: "Custom" },
          ],
        },
        aliases,
      }),
    ).toBe("custom");
    expect(
      resolveRequestedAcpSessionModeId({
        interactionMode: "default",
        runtimeMode: "full-access",
        modeState: {
          currentModeId: "current",
          availableModes: [{ id: "plan", name: "Plan" }],
        },
        aliases,
      }),
    ).toBe("current");
    expect(
      resolveRequestedAcpSessionModeId({
        interactionMode: "plan",
        runtimeMode: "full-access",
        modeState: undefined,
        aliases,
      }),
    ).toBeUndefined();
  });

  it("does not inherit Plan when the next turn omits its interaction mode", () => {
    const aliases = {
      plan: ["plan"],
      implement: ["code"],
      approval: ["ask"],
    } as const;
    const modeState = {
      currentModeId: "plan",
      availableModes: [
        { id: "plan", name: "Plan" },
        { id: "code", name: "Code" },
      ],
    };

    const interactionMode = resolveAcpTurnInteractionMode(undefined);
    expect(interactionMode).toBe("default");
    expect(
      resolveRequestedAcpSessionModeId({
        interactionMode,
        runtimeMode: "full-access",
        modeState,
        aliases,
      }),
    ).toBe("code");
  });

  it("scopes reused runtime and tool ids while preserving the provider id", () => {
    const turnId = TurnId.makeUnsafe("turn-1");
    expect(scopeAcpRuntimeItemIdForTurn("grok", turnId, "item-1")).toBe("grok:turn-1:item-1");
    expect(
      scopeAcpToolCallStateForTurn("grok", turnId, {
        toolCallId: "call-1",
        status: "completed",
        data: { toolCallId: "call-1" },
      }),
    ).toMatchObject({
      toolCallId: "grok:turn-1:call-1",
      data: { toolCallId: "call-1", providerToolCallId: "call-1" },
    });
  });

  it("clears only the matching active turn and removes it from the session snapshot", () => {
    const turnId = TurnId.makeUnsafe("turn-1");
    const context = {
      activeTurnId: turnId as TurnId | undefined,
      activeTurnHadAssistantContent: true,
      activeAssistantItemsWithContent: new Set(["item-1"]),
      activeTurnFailedToolDetail: "failed" as string | undefined,
      activePromptFiber: { id: "fiber" } as { id: string } | undefined,
      activeInteractionMode: "plan" as "plan" | "default" | undefined,
      session: {
        provider: "grok",
        status: "running",
        runtimeMode: "full-access",
        threadId: ThreadId.makeUnsafe("thread-1"),
        activeTurnId: turnId,
        createdAt: "2026-07-19T00:00:00.000Z",
        updatedAt: "2026-07-19T00:00:00.000Z",
      } satisfies ProviderSession,
    };

    expect(clearAcpActiveTurn(context, TurnId.makeUnsafe("other-turn"))).toBe(false);
    expect(clearAcpActiveTurn(context, turnId)).toBe(true);
    expect(context).toMatchObject({
      activeTurnId: undefined,
      activeTurnHadAssistantContent: false,
      activeTurnFailedToolDetail: undefined,
      activePromptFiber: undefined,
      activeInteractionMode: undefined,
    });
    expect(context.activeAssistantItemsWithContent.size).toBe(0);
    expect(Object.hasOwn(context.session, "activeTurnId")).toBe(false);
  });

  it("records only valid USD cost snapshots", () => {
    const context = { latestSessionCostUsd: undefined as number | undefined };
    recordAcpSessionCost(context, { amount: 1.25, currency: "USD" });
    expect(finalizeAcpActiveTurnCost(context)).toEqual({ cumulativeCostUsd: 1.25 });
    recordAcpSessionCost(context, { amount: 99, currency: "EUR" });
    expect(finalizeAcpActiveTurnCost(context)).toEqual({ cumulativeCostUsd: 1.25 });
  });

  it("wraps only Plan-mode prompts", () => {
    expect(
      withAcpPlanModePrompt({
        text: "  inspect this  ",
        interactionMode: "plan",
        promptPrefix: "PLAN",
      }),
    ).toBe("PLAN\n\nUser request:\ninspect this");
    expect(
      withAcpPlanModePrompt({
        text: "  preserve spacing  ",
        interactionMode: "default",
        promptPrefix: "PLAN",
      }),
    ).toBe("  preserve spacing  ");
  });

  it("resolves explicit, session, server and home working directories in order", () => {
    const server = { cwd: "/server", homeDir: "/home/test" };
    expect(resolveAcpSessionCwd("/explicit", server, "/session")).toBe("/explicit");
    expect(resolveAcpSessionCwd(undefined, server, "/session")).toBe("/session");
    expect(resolveAcpSessionCwd(undefined, server)).toBe("/server");
    expect(resolveAcpSessionCwd(" ", { ...server, cwd: "" })).toBe("/home/test");
  });

  it.each(["droid", "omp", "grok", "devin"])(
    "scopes reused %s item ids while preserving the original tool id",
    (provider) => {
      const id = `assistant:${provider}-session:segment:5`;
      for (const turn of ["turn-a", "turn-b"]) {
        expect(scopeAcpRuntimeItemIdForTurn(provider, TurnId.makeUnsafe(turn), id)).toBe(
          `${provider}:${turn}:${id}`,
        );
      }
      const scoped = scopeAcpToolCallStateForTurn(provider, TurnId.makeUnsafe("turn-a"), {
        toolCallId: "call-1",
        kind: "execute",
        status: "completed",
        title: "Ran command",
        data: { toolCallId: "call-1" },
      });
      expect(scoped.toolCallId).toBe(`${provider}:turn-a:call-1`);
      expect(scoped.data).toMatchObject({ toolCallId: "call-1", providerToolCallId: "call-1" });
    },
  );

  it.each([
    ["assistant_text", "done", true],
    ["assistant_text", "   ", false],
    ["reasoning_text", "thinking", false],
  ] as const)("checks visible content of %s %j", (streamKind, text, expected) => {
    expect(isRenderableAcpAssistantDelta({ streamKind, text })).toBe(expected);
  });

  it("recognizes parent task rows by title or nested task input", () => {
    const call = { toolCallId: "task-1", status: "pending" as const, data: {} };
    expect(isAcpNestedTaskToolCall({ ...call, title: "Task" })).toBe(true);
    expect(
      isAcpNestedTaskToolCall({ ...call, data: { rawInput: { subagent_type: "worker" } } }),
    ).toBe(true);
    expect(isAcpNestedTaskToolCall({ ...call, title: "Read" })).toBe(false);
  });

  it("ignores delayed stops while starting up or working on another turn", () => {
    const old = TurnId.makeUnsafe("turn-a");
    const active = TurnId.makeUnsafe("turn-b");
    expect(shouldIgnoreAcpInterrupt(old, active)).toBe(true);
    expect(shouldIgnoreAcpInterrupt(old, undefined)).toBe(true);
    expect(shouldIgnoreAcpInterrupt(active, active)).toBe(false);
    expect(shouldIgnoreAcpInterrupt(undefined, active)).toBe(false);
  });

  it("reads only nonempty session ids from matching resume cursor versions", () => {
    expect(readAcpResumeSessionId({ schemaVersion: 1, sessionId: " id " }, 1)).toBe("id");
    for (const cursor of [
      null,
      [],
      { schemaVersion: 1, sessionId: " " },
      { schemaVersion: 2, sessionId: "id" },
    ]) {
      expect(readAcpResumeSessionId(cursor, 1)).toBeUndefined();
    }
  });

  it("evicts the oldest discovery entry while preserving a refreshed key", () => {
    const cache = new Map<string, number>();
    for (let i = 0; i < 16; i++) setAcpDiscoveryCacheEntry(cache, String(i), i);
    setAcpDiscoveryCacheEntry(cache, "0", 20);
    setAcpDiscoveryCacheEntry(cache, "16", 16);
    expect(cache.size).toBe(16);
    expect(cache.get("0")).toBe(20);
    expect(cache.has("1")).toBe(false);
  });

  it("runs the shared turn watchdog from adapter lifecycle state", async () => {
    const idleMs = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
          Scope.close(scope, Exit.void),
        );
        const timedOut = yield* Deferred.make<number>();
        const turnId = TurnId.makeUnsafe("turn-watchdog");
        const pendingApprovals = new Map<string, unknown>([["approval", {}]]);
        const context = {
          scope,
          pendingApprovals,
          pendingUserInputs: new Map<string, unknown>(),
          activeTurnId: turnId as TurnId | undefined,
          lastTurnActivityAt: 0 as number | undefined,
          stopped: false,
        };

        yield* forkAcpAdapterTurnIdleWatchdog({
          context,
          turnId,
          idleTimeoutMs: 1,
          checkIntervalMs: 1,
          onIdleTimeout: (idleMs) => Deferred.succeed(timedOut, idleMs).pipe(Effect.asVoid),
        });
        yield* Effect.promise(() =>
          vi.waitFor(() => expect(context.lastTurnActivityAt).toBeGreaterThan(0)),
        );
        pendingApprovals.clear();
        context.lastTurnActivityAt = 0;
        return yield* Deferred.await(timedOut).pipe(Effect.timeout(1_000));
      }).pipe(Effect.scoped),
    );

    expect(idleMs).toBeGreaterThanOrEqual(1);
  });

  it("waits until the consumer catches up with enqueued session updates", async () => {
    let processed = 0;
    const drained = Effect.runPromise(
      waitForAcpQueuedTurnEventsDrained({
        sessionUpdatesEnqueuedCount: Effect.succeed(3),
        sessionUpdatesProcessed: () => processed,
        maxWaitMs: 1_000,
        pollMs: 1,
      }),
    );
    setTimeout(() => {
      processed = 3;
    }, 10);
    await drained;
    expect(processed).toBe(3);
  });

  it("returns immediately when the consumer already kept up", async () => {
    const startedAt = Date.now();
    await Effect.runPromise(
      waitForAcpQueuedTurnEventsDrained({
        sessionUpdatesEnqueuedCount: Effect.succeed(2),
        sessionUpdatesProcessed: () => 2,
        maxWaitMs: 1_000,
        pollMs: 25,
      }),
    );
    expect(Date.now() - startedAt).toBeLessThan(500);
  });

  it("bounds the wait so a stalled consumer cannot block settlement", async () => {
    await Effect.runPromise(
      waitForAcpQueuedTurnEventsDrained({
        sessionUpdatesEnqueuedCount: Effect.succeed(5),
        sessionUpdatesProcessed: () => 0,
        maxWaitMs: 20,
        pollMs: 1,
      }),
    );
  });
});

describe("ACP session update drain", () => {
  effectIt.effect(
    "wakes each waiter on its last processed update without advancing the clock",
    () =>
      Effect.gen(function* () {
        let enqueued = 1;
        const drain = makeAcpSessionUpdateDrain(
          Effect.sync(() => enqueued),
          1000,
        );
        const first = yield* drain.wait.pipe(Effect.forkChild);
        yield* TestClock.adjust(0);
        enqueued = 2;
        const second = yield* drain.wait.pipe(Effect.forkChild);
        yield* TestClock.adjust(0);
        expect(first.pollUnsafe()).toBeUndefined();
        drain.markProcessed();
        yield* TestClock.adjust(0);
        expect(first.pollUnsafe()).toBeDefined();
        expect(second.pollUnsafe()).toBeUndefined();
        drain.markProcessed();
        yield* TestClock.adjust(0);
        expect(second.pollUnsafe()).toBeDefined();
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        yield* drain.wait;
      }),
  );

  effectIt.effect("preserves timeout and interruption without advancing the processed count", () =>
    Effect.gen(function* () {
      const drain = makeAcpSessionUpdateDrain(Effect.succeed(1), 1000);
      const abandoned = yield* drain.wait.pipe(Effect.forkChild);
      const stalled = yield* drain.wait.pipe(Effect.forkChild);
      yield* TestClock.adjust(999);
      yield* Fiber.interrupt(abandoned);
      expect(stalled.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      yield* Fiber.join(stalled);
      const next = yield* drain.wait.pipe(Effect.forkChild);
      yield* TestClock.adjust(0);
      expect(next.pollUnsafe()).toBeUndefined();
      drain.markProcessed();
      yield* Fiber.join(next);
    }),
  );
});
