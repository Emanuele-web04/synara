import * as NodeServices from "@effect/platform-node/NodeServices";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Acp from "@agentclientprotocol/sdk";
import {
  ProviderInstanceId,
  ProviderRuntimeEvent,
  RuntimeTaskId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  PubSub,
  Queue,
  Schema,
  Scope,
  ServiceMap,
  Sink,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AcpRequestError, AcpTransportError } from "../acp/AcpErrors.ts";
import { ProviderAdapterProcessError } from "../Errors.ts";
import { ServerConfig } from "../../config.ts";
import * as AcpErrors from "../acp/AcpErrors.ts";
import { scopeAcpRuntimeItemIdForTurn } from "../acp/AcpAdapterSessionSupport.ts";
import type { AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime.ts";
import { AcpSessionRuntime } from "../acp/AcpSessionRuntime.ts";
import * as DevinPlanFiles from "../acp/DevinPlanFiles.ts";
import { makeFakeAcpSessionRuntime } from "../acp/testing/fakeAcpSessionRuntime.ts";
import type { DevinAcpRuntimeInput } from "../acp/DevinAcpSupport.ts";
import type { AcpParsedSessionEvent, AcpToolCallState } from "../acp/AcpRuntimeModel.ts";
import { resolveAcpTurnIdleTimeoutMs } from "../acp/AcpTurnIdleWatchdog.ts";
import {
  AgentGatewayCredentials,
  type AgentGatewayCredentialsShape,
} from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import { DevinAdapter } from "../Services/DevinAdapter.ts";
import { PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY } from "../Services/ProviderAdapter.ts";
import {
  applyDevinModelConfigOptions,
  applyDevinSessionConfiguration,
  buildDevinPromptMeta,
  buildDevinStaticModelDescriptors,
  canRecoverDevinWedge,
  evaluateDevinWedgeSignal,
  makeCachedDevinModelDiscovery,
  mergeDevinModelDescriptors,
  makeDevinAdapterLive,
  normalizeDevinLiveSessionSelection,
  parseDevinCliModelList,
  pruneDevinToolCallTurnIds,
  resolveDevinOptionalTimeoutMs,
  resolveDevinLiveSessionModelUid,
  resolveDevinStartModel,
  resolveDevinToolCallUpdatedTurnId,
  resolveRequestedModeId,
  scopeDevinRuntimeItemIdForTurn,
  takeDevinSynaraHarnessPolicyTextPart,
} from "./DevinAdapter.ts";

vi.mock("effect", async (importOriginal) => {
  const actual = await importOriginal<typeof import("effect")>();
  return { ...actual, PubSub: { ...actual.PubSub, publish: vi.fn(actual.PubSub.publish) } };
});

const asTurnId = (value: string): TurnId => TurnId.makeUnsafe(value);

function makeFakeAcpRuntime(initialModeState?: {
  currentModeId: string;
  availableModes: Array<{ id: string; name: string }>;
}): {
  readonly runtime: Pick<AcpSessionRuntimeShape, "getModeState" | "setMode">;
  readonly calls: Array<{ method: string; args: ReadonlyArray<unknown> }>;
} {
  const calls: Array<{ method: string; args: ReadonlyArray<unknown> }> = [];
  let modeState = initialModeState;

  const runtime = {
    getModeState: Effect.sync(() =>
      modeState
        ? {
            currentModeId: modeState.currentModeId,
            availableModes: modeState.availableModes,
          }
        : undefined,
    ),
    setMode: (modeId: string) =>
      Effect.sync(() => {
        calls.push({ method: "setMode", args: [modeId] });
        if (modeState) {
          modeState = { ...modeState, currentModeId: modeId };
        }
        return {} as Acp.SetSessionModeResponse;
      }),
  };
  return { runtime, calls };
}

function makeLifecycleAcpRuntime(
  prompt?: AcpSessionRuntimeShape["prompt"],
): AcpSessionRuntimeShape {
  return makeFakeAcpSessionRuntime({
    sessionId: "devin-test-session",
    ...(prompt ? { prompt } : {}),
  });
}

function makeEventAcpRuntime(prompt: AcpSessionRuntimeShape["prompt"]) {
  type EventEnvelope = {
    readonly event: AcpParsedSessionEvent;
    readonly processed: Deferred.Deferred<void>;
  };
  const events = Effect.runSync(Queue.unbounded<EventEnvelope>());
  const pendingCompletions: Array<Deferred.Deferred<void>> = [];
  const runtime = makeLifecycleAcpRuntime(prompt);
  const emit = (event: AcpParsedSessionEvent) =>
    Effect.gen(function* () {
      const processed = yield* Deferred.make<void>();
      yield* Queue.offer(events, { event, processed });
      yield* flushTimers();
      yield* Deferred.await(processed);
    });
  return {
    runtime: {
      ...runtime,
      getEvents: () =>
        Stream.fromQueue(events).pipe(
          Stream.map(({ event, processed }) => {
            pendingCompletions.push(processed);
            return event;
          }),
        ),
    } as AcpSessionRuntimeShape,
    emitToolCall: (
      toolCallId: string,
      status: "pending" | "inProgress" | "completed" | "failed",
      extra?: Partial<AcpToolCallState>,
      replayed = false,
    ) =>
      emit({
        _tag: "ToolCallUpdated",
        ...(replayed ? { replayed: true } : {}),
        toolCall: { toolCallId, status, data: {}, ...extra },
        rawPayload: { toolCallId, status },
      }),
    emitProgress: (text = "progress", metadata?: Record<string, unknown>, itemId?: string) =>
      emit({
        _tag: "ContentDelta",
        ...(itemId ? { itemId } : {}),
        text,
        ...(metadata ? { metadata } : {}),
        rawPayload: { text },
      }),
    emitAssistantCompleted: (itemId: string) => emit({ _tag: "AssistantItemCompleted", itemId }),
    emitSessionInfo: (metadata: Record<string, unknown>) =>
      emit({ _tag: "SessionInfoUpdated", metadata }),
    completeProcessedEvent: () => {
      const processed = pendingCompletions.shift();
      if (processed !== undefined) {
        Effect.runSync(Deferred.succeed(processed, undefined));
      }
    },
  };
}

function advanceTimers(ms: number): Effect.Effect<void> {
  return Effect.promise(() => vi.advanceTimersByTimeAsync(ms));
}

function flushTimers(): Effect.Effect<void> {
  return vi.isFakeTimers() ? advanceTimers(0) : Effect.void;
}

function makeDevinAdapterTestLayer(
  runtime: AcpSessionRuntimeShape,
  onSessionUpdateProcessed?: () => void,
  timeouts: { turnIdleMs: number; toolIdleMs: number } = { turnIdleMs: 30, toolIdleMs: 60 },
  wedgeRecovery?: {
    stallFuseMs: number;
    spawnStallTimeoutMs: number;
    checkIntervalMs: number;
    maxPerThread: number;
    windowMs: number;
  },
) {
  return makeDevinAdapterLive(
    {},
    {
      makeAcpRuntime: () => Effect.succeed(runtime),
      timeouts,
      ...(wedgeRecovery ? { wedgeRecovery } : {}),
      ...(onSessionUpdateProcessed ? { onSessionUpdateProcessed } : {}),
    },
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-adapter-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );
}

interface WedgeRuntimePlan {
  readonly prompts: ReadonlyArray<AcpSessionRuntimeShape["prompt"]>;
  readonly failStartAtIndex?: number;
  readonly beforeCreate?: (index: number) => Effect.Effect<void, never, Scope.Scope>;
  readonly cancel?: (index: number) => Effect.Effect<void>;
}

function makeWedgeRuntimeFactory(plan: WedgeRuntimePlan) {
  const promptInputs: Array<string> = [];
  const stderrTaps: Array<(line: string) => void> = [];
  const launchedAgentTypes: Array<string | undefined> = [];
  let callIndex = 0;
  let promptCallIndex = 0;
  let current: ReturnType<typeof makeEventAcpRuntime> | undefined;
  const makeAcpRuntime = (input: DevinAcpRuntimeInput) => {
    const index = callIndex++;
    launchedAgentTypes.push(input.devinSettings?.agentType);
    if (plan.failStartAtIndex === index) {
      return Effect.fail(
        new AcpErrors.AcpSpawnError({ command: "devin", cause: new Error("start failed") }),
      );
    }
    const handles = makeEventAcpRuntime((params) => {
      promptInputs.push(
        (params.prompt ?? [])
          .map((part: { type: string; text?: string }) => (part.type === "text" ? part.text : ""))
          .join(""),
      );
      const behavior = plan.prompts[Math.min(promptCallIndex, plan.prompts.length - 1)]!;
      promptCallIndex++;
      return behavior(params);
    });
    if (input.onChildStderrLine) stderrTaps.push(input.onChildStderrLine);
    current = handles;
    return (plan.beforeCreate?.(index) ?? Effect.void).pipe(
      Effect.as({ ...handles.runtime, cancel: plan.cancel?.(index) ?? handles.runtime.cancel }),
    );
  };
  return {
    makeAcpRuntime,
    promptInputs,
    stderrTaps,
    launchedAgentTypes,
    emitToolCall: (...args: Parameters<ReturnType<typeof makeEventAcpRuntime>["emitToolCall"]>) =>
      current!.emitToolCall(...args),
    completeProcessedEvent: () => current!.completeProcessedEvent(),
  };
}

const WEDGE_TEST_OPTIONS = {
  stallFuseMs: 90,
  spawnStallTimeoutMs: 30,
  checkIntervalMs: 5,
  maxPerThread: 3,
  windowMs: 60_000,
};

const STALL_WATCH_LINE =
  "2026-09-02T04:02:26.184938Z  WARN affogato::stall_watch: waited_secs=30 what=emit(Subagent) to agent event channel Agent pipeline await still pending";
const SPAWN_START_LINE =
  "2026-09-02T04:43:31.297484Z  INFO toolbox::tools::exec::session_manager: session_id=abc123 [create_session] starting";
const SPAWN_READY_LINE =
  "2026-09-02T04:43:31.297623Z  INFO toolbox::tools::exec::session_manager: session_id=abc123 [create_session] waiting for shell ready";

const stripHarnessPrefix = (text: string): string =>
  text.replace(/^<synara_host_context>[\s\S]*?<\/synara_host_context>/, "");

function advanceThroughRecovery(): Effect.Effect<void> {
  return advanceTimers(
    WEDGE_TEST_OPTIONS.stallFuseMs + WEDGE_TEST_OPTIONS.checkIntervalMs * 2 + 2_000,
  );
}

function makeWedgeTestLayer(factory: ReturnType<typeof makeWedgeRuntimeFactory>) {
  return makeDevinAdapterLive(
    {},
    {
      makeAcpRuntime: factory.makeAcpRuntime,
      onSessionUpdateProcessed: factory.completeProcessedEvent,
      timeouts: { turnIdleMs: 3_600_000, toolIdleMs: 3_600_000 },
      wedgeRecovery: WEDGE_TEST_OPTIONS,
    },
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-adapter-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );
}

describe("resolveDevinOptionalTimeoutMs", () => {
  it("falls back to the default when unset or invalid", () => {
    expect(resolveDevinOptionalTimeoutMs({ envVar: "X", defaultMs: 100, env: {} })).toBe(100);
    expect(resolveDevinOptionalTimeoutMs({ envVar: "X", defaultMs: 100, env: { X: "   " } })).toBe(
      100,
    );
    expect(resolveDevinOptionalTimeoutMs({ envVar: "X", defaultMs: 100, env: { X: "abc" } })).toBe(
      100,
    );
    expect(resolveDevinOptionalTimeoutMs({ envVar: "X", defaultMs: 100, env: { X: "-5" } })).toBe(
      100,
    );
  });

  it("treats zero as an explicit disable and passes positive values through", () => {
    expect(resolveDevinOptionalTimeoutMs({ envVar: "X", defaultMs: 100, env: { X: "0" } })).toBe(0);
    expect(resolveDevinOptionalTimeoutMs({ envVar: "X", defaultMs: 100, env: { X: "250" } })).toBe(
      250,
    );
  });
});

describe("evaluateDevinWedgeSignal", () => {
  const base = {
    activeTurnId: "turn-1",
    awaitingHuman: false,
    stallWatchDetectedAt: undefined,
    spawnStalls: new Map<string, number>(),
    now: 10_000,
    stallFuseMs: 90,
    spawnStallTimeoutMs: 30,
  };

  it("is silent without an active turn or while awaiting a human", () => {
    expect(evaluateDevinWedgeSignal({ ...base, activeTurnId: undefined })).toBeUndefined();
    expect(evaluateDevinWedgeSignal({ ...base, awaitingHuman: true })).toBeUndefined();
  });

  it("fires the stall-watch signal only after the fuse elapses", () => {
    expect(evaluateDevinWedgeSignal({ ...base, stallWatchDetectedAt: 9_990 })).toBeUndefined();
    expect(evaluateDevinWedgeSignal({ ...base, stallWatchDetectedAt: 9_000 })).toEqual({
      kind: "stall-watch",
      silentMs: 1_000,
    });
  });

  it("ignores the stall-watch path when the fuse is disabled", () => {
    expect(
      evaluateDevinWedgeSignal({ ...base, stallWatchDetectedAt: 0, stallFuseMs: 0 }),
    ).toBeUndefined();
  });

  it("fires the spawn-stall signal for the oldest un-ready spawn", () => {
    const spawnStalls = new Map([
      ["aaa", 9_000],
      ["bbb", 9_990],
    ]);
    expect(evaluateDevinWedgeSignal({ ...base, spawnStalls })).toEqual({
      kind: "spawn-stall",
      spawnSessionId: "aaa",
      stalledMs: 1_000,
    });
  });

  it("ignores spawns inside the budget and respects the disable flag", () => {
    expect(
      evaluateDevinWedgeSignal({ ...base, spawnStalls: new Map([["aaa", 9_990]]) }),
    ).toBeUndefined();
    expect(
      evaluateDevinWedgeSignal({
        ...base,
        spawnStalls: new Map([["aaa", 0]]),
        spawnStallTimeoutMs: 0,
      }),
    ).toBeUndefined();
  });
});

describe("canRecoverDevinWedge", () => {
  const base = { now: 100_000, maxPerWindow: 3, windowMs: 30_000 };

  it("allows recoveries inside the budget and blocks beyond it", () => {
    expect(canRecoverDevinWedge({ ...base, recoveryAt: [] })).toBe(true);
    expect(canRecoverDevinWedge({ ...base, recoveryAt: [90_000, 95_000] })).toBe(true);
    expect(canRecoverDevinWedge({ ...base, recoveryAt: [80_000, 90_000, 95_000] })).toBe(false);
  });

  it("forgets recoveries that fell out of the rolling window", () => {
    expect(canRecoverDevinWedge({ ...base, recoveryAt: [0, 1_000, 2_000] })).toBe(true);
  });
});

describe("Devin wedge auto-recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["fiber-interrupt", "cancel-response", "natural-response"] as const)(
    "handles a stall-watch recovery with %s",
    async (settlement) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const promptResponse = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const restarted = settlement !== "natural-response";
      const factory = makeWedgeRuntimeFactory({
        prompts: [
          () => (settlement === "fiber-interrupt" ? Effect.never : Deferred.await(promptResponse)),
          () => Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse),
        ],
        cancel: () =>
          settlement === "fiber-interrupt"
            ? Effect.void
            : Deferred.succeed(promptResponse, {
                stopReason: restarted ? "cancelled" : "end_turn",
              }).pipe(Effect.andThen(flushTimers())),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-wedge-stall");
          const providerInstanceId = ProviderInstanceId.makeUnsafe("devin-work");
          const runtimeEvents: Array<{
            type: string;
            turnId?: string | undefined;
            payload?: Record<string, unknown> | undefined;
          }> = [];
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() =>
                runtimeEvents.push({
                  type: event.type,
                  ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
                  payload: event.payload as Record<string, unknown> | undefined,
                }),
              ),
            ),
            Effect.forkScoped,
          );
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            providerInstanceId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            providerOptions: {
              devin: {
                agentType: "review",
                binaryPath: join(process.cwd(), "missing-devin-binary"),
              },
            },
          });
          const wedgedTurn = yield* adapter.sendTurn({
            threadId,
            input: "do the task",
            attachments: [],
            modelSelection: {
              provider: "devin",
              model: "swe-2.1",
              options: { modelVariant: "swe-2-1-medium", agentType: "codemap" },
            },
          });
          yield* flushTimers();
          expect(factory.stderrTaps.length).toBe(1);
          factory.stderrTaps[0]!(STALL_WATCH_LINE);
          yield* advanceThroughRecovery();
          expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(
            restarted ? ["do the task", "continue"] : ["do the task"],
          );
          expect(factory.stderrTaps.length).toBe(restarted ? 2 : 1);
          expect(factory.launchedAgentTypes).toEqual(restarted ? ["review", "review"] : ["review"]);
          const session = (yield* adapter.listSessions()).find((s) => s.threadId === threadId);
          expect(session).toMatchObject({ status: "ready", providerInstanceId, model: "swe-2.1" });
          const warning = runtimeEvents.find((event) => event.type === "runtime.warning");
          expect(String(warning?.payload?.message)).toContain(
            "restarting this session automatically",
          );
          const settled = runtimeEvents.find(
            (event) =>
              event.type === "turn.completed" && event.turnId === String(wedgedTurn.turnId),
          );
          expect(settled?.payload).toMatchObject({
            state: restarted ? "cancelled" : "completed",
            stopReason: restarted ? "synara.devin.wedge-recovery" : "end_turn",
          });
        }).pipe(Effect.scoped, Effect.provide(makeWedgeTestLayer(factory))),
      );
    },
  );

  it("reconciles live child tasks onto their original turn when wedge recovery replaces the session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let factory: ReturnType<typeof makeWedgeRuntimeFactory>;
    factory = makeWedgeRuntimeFactory({
      prompts: [() => Effect.never],
      beforeCreate: (index) =>
        index === 1
          ? Effect.gen(function* () {
              yield* factory
                .emitToolCall("recovery-agent-call", "completed", {
                  metadata: {
                    "cognition.ai/subagent_started": {
                      agentId: "recovery-agent",
                      task: "Inspect API",
                    },
                    "cognition.ai/subagent_completed": { agentId: "recovery-agent", success: true },
                  },
                })
                .pipe(Effect.forkScoped);
              yield* factory
                .emitToolCall("recovery-shell-call", "completed", {
                  metadata: {
                    "cognition.ai/background": true,
                    "cognition.ai/backgroundShellId": "recovery-shell",
                    "cognition.ai/exitCode": 0,
                  },
                })
                .pipe(Effect.forkScoped);
            })
          : Effect.void,
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-wedge-tasks");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "run tasks", attachments: [] });
        yield* factory.emitToolCall("recovery-agent-call", "inProgress", {
          metadata: {
            "cognition.ai/subagent_started": { agentId: "recovery-agent", task: "Inspect API" },
          },
        });
        yield* factory.emitToolCall("recovery-shell-call", "inProgress", {
          metadata: {
            "cognition.ai/background": true,
            "cognition.ai/backgroundShellId": "recovery-shell",
          },
        });
        factory.stderrTaps[0]!(STALL_WATCH_LINE);
        yield* advanceThroughRecovery();
        expect(factory.stderrTaps).toHaveLength(2);
        for (const taskId of ["recovery-agent", "recovery-shell"]) {
          const completions = events.filter(
            (event) => event.type === "task.completed" && event.payload.taskId === taskId,
          );
          expect(completions).toHaveLength(2);
          expect(completions[0]?.payload).toMatchObject({
            status: "stopped",
            awaitingProviderConfirmation: true,
          });
          expect(completions[1]).toMatchObject({
            turnId: turn.turnId,
            payload: { status: "completed", reconcilesStop: true },
          });
        }
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item.completed",
            turnId: turn.turnId,
            itemId: scopeAcpRuntimeItemIdForTurn("devin", turn.turnId, "recovery-agent-call"),
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(makeWedgeTestLayer(factory))),
    );
  });

  it("recovers a spawn-stall wedge when a command never reaches shell-ready", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const factory = makeWedgeRuntimeFactory({
      prompts: [
        () => Effect.never,
        () => Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse),
      ],
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-wedge-spawn");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "run it", attachments: [] });
        yield* flushTimers();
        factory.stderrTaps[0]!(SPAWN_START_LINE);
        yield* advanceTimers(WEDGE_TEST_OPTIONS.checkIntervalMs);
        expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(["run it"]);
        yield* advanceThroughRecovery();
        expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(["run it", "continue"]);
      }).pipe(Effect.provide(makeWedgeTestLayer(factory))),
    );
  });

  it("does not recover when the spawn reaches shell-ready or progress resumes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const factory = makeWedgeRuntimeFactory({
      prompts: [() => Effect.never],
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-wedge-quiet");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });
        yield* flushTimers();
        factory.stderrTaps[0]!(SPAWN_START_LINE);
        factory.stderrTaps[0]!(SPAWN_READY_LINE);
        yield* advanceTimers(10_000);
        expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(["work"]);
        expect(factory.stderrTaps.length).toBe(1);
        factory.stderrTaps[0]!(STALL_WATCH_LINE);
        yield* factory.emitToolCall("tool-1", "inProgress");
        factory.completeProcessedEvent();
        yield* advanceTimers(10_000);
        expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(["work"]);
      }).pipe(Effect.provide(makeWedgeTestLayer(factory))),
    );
  });

  it("fails the turn instead of recovering once the thread budget is exhausted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const wedged = () => Effect.never;
    const healthy = () => Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse);
    const factory = makeWedgeRuntimeFactory({
      prompts: [wedged, healthy, wedged, healthy, wedged, healthy, wedged],
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-wedge-budget");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        for (let wedge = 0; wedge < 4; wedge++) {
          yield* adapter.sendTurn({ threadId, input: `task ${wedge}`, attachments: [] });
          yield* flushTimers();
          factory.stderrTaps[factory.stderrTaps.length - 1]!(STALL_WATCH_LINE);
          yield* advanceThroughRecovery();
        }
        expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual([
          "task 0",
          "continue",
          "task 1",
          "continue",
          "task 2",
          "continue",
          "task 3",
        ]);
        const session = (yield* adapter.listSessions()).find((s) => s.threadId === threadId);
        expect(session?.status).toBe("error");
      }).pipe(Effect.provide(makeWedgeTestLayer(factory))),
    );
  });

  it.each([
    "interrupt",
    "interrupt-current",
    "stop",
    "stop-all",
    "restart",
    "targeted-interrupt",
  ] as const)(
    "honors %s while recovery is waiting to create the replacement session",
    async (action) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const entered = Effect.runSync(Deferred.make<void>());
      const release = Effect.runSync(Deferred.make<void>());
      const factory = makeWedgeRuntimeFactory({
        prompts: [() => Effect.never],
        beforeCreate: (index) =>
          index === 1
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe(`thread-wedge-cancel-${action}`);
          const input = {
            provider: "devin" as const,
            threadId,
            runtimeMode: "full-access" as const,
            cwd: process.cwd(),
          };
          const events: Array<{ type: string }> = [];
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) => Effect.sync(() => events.push(event))),
            Effect.forkScoped,
          );
          yield* adapter.startSession(input);
          const turn = yield* adapter.sendTurn({ threadId, input: "task", attachments: [] });
          yield* flushTimers();
          factory.stderrTaps[0]!(STALL_WATCH_LINE);
          yield* advanceTimers(100);
          yield* Deferred.await(entered);
          expect(yield* adapter.hasSession(threadId)).toBe(false);
          const actionFiber = yield* (
            action === "stop-all"
              ? adapter.stopAll()
              : action === "stop"
                ? adapter.stopSession(threadId)
                : action === "restart"
                  ? adapter.startSession(input).pipe(Effect.asVoid)
                  : adapter.interruptTurn(
                      threadId,
                      action === "interrupt" || action === "targeted-interrupt"
                        ? turn.turnId
                        : undefined,
                      action === "targeted-interrupt" ? "unavailable-child" : undefined,
                    )
          ).pipe(Effect.result, Effect.forkScoped);
          yield* flushTimers();
          yield* Deferred.succeed(release, undefined);
          yield* advanceThroughRecovery();
          const result = yield* Fiber.join(actionFiber);
          expect(result._tag).toBe(action === "targeted-interrupt" ? "Failure" : "Success");
          expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(
            action === "targeted-interrupt" ? ["task", "continue"] : ["task"],
          );
          expect(yield* adapter.hasSession(threadId)).toBe(
            action === "restart" || action === "targeted-interrupt",
          );
          expect(events.filter((event) => event.type === "runtime.error")).toEqual([]);
        }).pipe(Effect.scoped, Effect.provide(makeWedgeTestLayer(factory))),
      );
    },
  );

  it.each(["user-turn", "stale-interrupt", "interrupt"] as const)(
    "preserves %s ownership while the replacement is draining resume replay",
    async (action) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const factory = makeWedgeRuntimeFactory({
        prompts: [
          () => Effect.never,
          () => Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse),
        ],
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe(`thread-wedge-replay-${action}`);
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const turn = yield* adapter.sendTurn({ threadId, input: "task", attachments: [] });
          yield* flushTimers();
          factory.stderrTaps[0]!(STALL_WATCH_LINE);
          yield* advanceTimers(100);
          expect(factory.stderrTaps).toHaveLength(2);
          expect(yield* adapter.hasSession(threadId)).toBe(true);
          expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(["task"]);
          const userAction = yield* (
            action === "user-turn"
              ? adapter
                  .sendTurn({ threadId, input: "new user task", attachments: [] })
                  .pipe(Effect.asVoid)
              : adapter.interruptTurn(
                  threadId,
                  action === "interrupt" ? turn.turnId : asTurnId("unrelated-turn"),
                )
          ).pipe(Effect.forkScoped);
          yield* advanceThroughRecovery();
          yield* Fiber.join(userAction);
          expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(
            action === "interrupt"
              ? ["task"]
              : ["task", action === "user-turn" ? "new user task" : "continue"],
          );
          expect(yield* adapter.hasSession(threadId)).toBe(action !== "interrupt");
        }).pipe(Effect.scoped, Effect.provide(makeWedgeTestLayer(factory))),
      );
    },
  );

  it("honors user cancellation while the recovery cancel notification is pending", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const entered = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    const factory = makeWedgeRuntimeFactory({
      prompts: [() => Effect.never],
      cancel: () =>
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const completions: Array<unknown> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (event.type === "turn.completed") completions.push(event.payload);
            }),
          ),
          Effect.forkScoped,
        );
        const threadId = ThreadId.makeUnsafe("thread-wedge-cancel-notification");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "task", attachments: [] });
        yield* flushTimers();
        factory.stderrTaps[0]!(STALL_WATCH_LINE);
        yield* advanceTimers(100);
        yield* Deferred.await(entered);
        const cancelled = yield* adapter
          .interruptTurn(threadId, turn.turnId)
          .pipe(Effect.forkScoped);
        yield* flushTimers();
        yield* Deferred.succeed(release, undefined);
        yield* advanceThroughRecovery();
        yield* Fiber.join(cancelled);
        expect(completions).toEqual([
          expect.objectContaining({ state: "cancelled", stopReason: "cancelled" }),
        ]);
        expect(factory.stderrTaps).toHaveLength(1);
        expect(factory.promptInputs.map(stripHarnessPrefix)).toEqual(["task"]);
        expect((yield* adapter.listSessions())[0]?.status).toBe("ready");
      }).pipe(Effect.scoped, Effect.provide(makeWedgeTestLayer(factory))),
    );
  });

  it("leaves no session when the recovery restart itself fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const factory = makeWedgeRuntimeFactory({
      prompts: [() => Effect.never],
      failStartAtIndex: 1,
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-wedge-restart-fail");
        const events: Array<{
          type: string;
          turnId?: TurnId | undefined;
          payload: Record<string, unknown>;
        }> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() =>
              events.push({
                type: event.type,
                turnId: event.turnId,
                payload: event.payload as Record<string, unknown>,
              }),
            ),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "task", attachments: [] });
        yield* flushTimers();
        factory.stderrTaps[0]!(STALL_WATCH_LINE);
        yield* advanceTimers(
          WEDGE_TEST_OPTIONS.stallFuseMs + WEDGE_TEST_OPTIONS.checkIntervalMs * 2,
        );
        expect(
          (yield* adapter.listSessions()).find((s) => s.threadId === threadId),
        ).toBeUndefined();
        expect(
          events.filter((event) => event.type === "turn.completed" && event.turnId === turn.turnId),
        ).toEqual([
          expect.objectContaining({ payload: expect.objectContaining({ state: "cancelled" }) }),
        ]);
        expect(events.filter((event) => event.type === "runtime.error")).toEqual([
          expect.objectContaining({
            turnId: turn.turnId,
            payload: expect.objectContaining({
              message: expect.stringContaining("start failed"),
              detail: { reason: "synara.devin.wedge-recovery" },
            }),
          }),
        ]);
      }).pipe(Effect.scoped, Effect.provide(makeWedgeTestLayer(factory))),
    );
  });
});

describe("Devin adapter lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("projects Devin subagents and background shells into native task controls", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const eventRuntime = makeEventAcpRuntime(() => Effect.never);
    const acpRequests: Array<{ method: string; payload: unknown }> = [];
    let acpInput: DevinAcpRuntimeInput | undefined;
    const runtime = {
      ...eventRuntime.runtime,
      request: (method: string, payload: unknown) =>
        Effect.sync(() => {
          acpRequests.push({ method, payload });
          return {};
        }),
    } as AcpSessionRuntimeShape;
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: (input) => {
          acpInput = input;
          return Effect.succeed(runtime);
        },
        onSessionUpdateProcessed: eventRuntime.completeProcessedEvent,
        timeouts: { turnIdleMs: 3_600_000, toolIdleMs: 3_600_000 },
      },
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-agent-test-" })),
      Layer.provideMerge(NodeServices.layer),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-agent-surfaces");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({
          threadId,
          input: "delegate and run a background command",
          attachments: [],
        });

        yield* eventRuntime.emitToolCall("agent-launch-call", "inProgress", {
          metadata: {
            "cognition.ai/subagent_started": {
              agentId: "agent-1",
              title: "API investigator",
              profile: "explorer",
              task: "Inspect the public API surface",
            },
          },
        });
        yield* adapter.backgroundTask(threadId, "agent-1");
        yield* eventRuntime.emitToolCall("agent-launch-call", "inProgress");
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.updated",
            payload: expect.objectContaining({
              taskId: "agent-1",
              isBackgrounded: true,
              toolUseId: "agent-launch-call",
            }),
          }),
        );
        yield* eventRuntime.emitProgress("Child agent output", {
          "cognition.ai/subagent_context": { parentAgentId: "agent-1" },
        });
        yield* adapter.interruptTurn(threadId, turn.turnId, "agent-1");

        yield* eventRuntime.emitToolCall("shell-stop-call", "inProgress", {
          metadata: {
            "cognition.ai/background": true,
            "cognition.ai/backgroundShellId": "shell-stop",
            "cognition.ai/backgroundCommand": "sleep 60",
          },
        });
        yield* adapter.stopTask(threadId, "shell-stop");

        yield* eventRuntime.emitToolCall("shell-done-call", "inProgress", {
          metadata: {
            "cognition.ai/background": true,
            "cognition.ai/backgroundShellId": "shell-done",
            "cognition.ai/backgroundCommand": "bun run check",
          },
        });
        yield* eventRuntime.emitToolCall("shell-done-call", "completed", {
          metadata: { "cognition.ai/exitCode": 0 },
        });

        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.started",
            payload: expect.objectContaining({ taskId: "agent-1", toolUseId: "agent-launch-call" }),
          }),
        );
        expect(acpInput?.clientCapabilities?._meta).toEqual({
          "cognition.ai/subagentSupport": true,
          "cognition.ai/subagentControl": true,
          "cognition.ai/fastContext": true,
          "cognition.ai/contextUsage": true,
          "cognition.ai/sessionStats": true,
        });
        expect(acpInput?.newSessionMeta).toEqual({ "cognition.ai/persistOnCreate": true });
        expect(acpRequests).toEqual([
          {
            method: "_cognition.ai/subagent/background",
            payload: { sessionId: "devin-test-session", agentId: "agent-1" },
          },
          {
            method: "_cognition.ai/subagent/cancel",
            payload: { sessionId: "devin-test-session", agentId: "agent-1" },
          },
          {
            method: "_cognition.ai/terminal/killBackgroundShell",
            payload: { sessionId: "devin-test-session", shellId: "shell-stop" },
          },
        ]);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item.updated",
            payload: expect.objectContaining({
              itemType: "collab_agent_tool_call",
              data: expect.objectContaining({
                receiverThreadIds: ["agent-1"],
                prompt: "Inspect the public API surface",
                agentsStates: { "agent-1": { status: "running" } },
              }),
            }),
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item.completed",
            payload: expect.objectContaining({
              data: expect.objectContaining({
                agentsStates: { "agent-1": { status: "stopped" } },
              }),
            }),
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item.updated",
            payload: expect.objectContaining({
              data: expect.objectContaining({
                background: true,
                agentsStates: { "agent-1": { status: "running" } },
              }),
            }),
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "content.delta",
            providerRefs: {
              providerThreadId: "agent-1",
              providerParentThreadId: "devin-test-session",
            },
          }),
        );
        expect(
          events.filter((event) => event.type === "task.completed").map((event) => event.payload),
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ taskId: "agent-1", status: "stopped" }),
            expect.objectContaining({ taskId: "shell-stop", status: "stopped" }),
            expect.objectContaining({ taskId: "shell-done", status: "completed" }),
          ]),
        );
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it("keeps stopped Devin tasks reconcilable across turns", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const secondPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const prompts = [
      Deferred.await(firstPrompt),
      Deferred.await(secondPrompt),
      Effect.never as Effect.Effect<Acp.PromptResponse>,
    ];
    const eventRuntime = makeEventAcpRuntime(() => prompts.shift() ?? Effect.never);
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: () => Effect.succeed(eventRuntime.runtime),
        onSessionUpdateProcessed: eventRuntime.completeProcessedEvent,
      },
    ).pipe(
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "devin-agent-turn-test-" }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-late-task");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const firstTurn = yield* adapter.sendTurn({ threadId, input: "first", attachments: [] });
        yield* eventRuntime.emitToolCall("old-shell-call", "inProgress", {
          metadata: {
            "cognition.ai/background": true,
            "cognition.ai/backgroundShellId": "late-shell",
            "cognition.ai/backgroundCommand": "bun run check",
          },
        });
        yield* adapter.stopTask(threadId, "late-shell");
        yield* Deferred.succeed(firstPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(1);
        const secondTurn = yield* adapter.sendTurn({ threadId, input: "second", attachments: [] });
        yield* Deferred.succeed(secondPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(1);
        const thirdTurn = yield* adapter.sendTurn({ threadId, input: "third", attachments: [] });
        yield* eventRuntime.emitToolCall("old-shell-call", "completed", {
          metadata: { "cognition.ai/exitCode": 0 },
        });
        yield* advanceTimers(1);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.started",
            turnId: firstTurn.turnId,
            payload: expect.objectContaining({ taskId: "late-shell" }),
          }),
        );
        expect(
          events.some(
            (event) =>
              event.type === "task.started" &&
              event.turnId === secondTurn.turnId &&
              event.payload.taskId === "late-shell",
          ),
        ).toBe(false);
        const lateShellCompletions = events.flatMap((event) =>
          event.type === "task.completed" && event.payload.taskId === "late-shell" ? [event] : [],
        );
        expect(lateShellCompletions.map((event) => event.payload.status)).toEqual([
          "stopped",
          "completed",
        ]);
        expect(lateShellCompletions).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              turnId: firstTurn.turnId,
              payload: expect.objectContaining({ status: "completed", reconcilesStop: true }),
            }),
          ]),
        );
        expect(
          events.some(
            (event) =>
              event.type === "task.completed" &&
              event.turnId !== firstTurn.turnId &&
              event.payload.taskId === "late-shell",
          ),
        ).toBe(false);
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it("projects a successful Devin background request before start metadata arrives", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const eventRuntime = makeEventAcpRuntime(() => Effect.never);
    const acpRequests: Array<{ method: string; payload: unknown }> = [];
    const runtime = {
      ...eventRuntime.runtime,
      request: (method: string, payload: unknown) =>
        Effect.sync(() => {
          acpRequests.push({ method, payload });
          return {};
        }),
    } as AcpSessionRuntimeShape;
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: () => Effect.succeed(runtime),
        onSessionUpdateProcessed: eventRuntime.completeProcessedEvent,
      },
    ).pipe(
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "devin-late-start-test-" }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-background-before-start");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* flushTimers();
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({
          threadId,
          input: "background the child",
          attachments: [],
          interactionMode: "default",
        });
        yield* adapter.backgroundTask(threadId, "late-agent");
        yield* flushTimers();

        expect(acpRequests).toEqual([
          {
            method: "_cognition.ai/subagent/background",
            payload: { sessionId: "devin-test-session", agentId: "late-agent" },
          },
        ]);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item.updated",
            payload: expect.objectContaining({
              itemType: "collab_agent_tool_call",
              data: expect.objectContaining({
                receiverThreadIds: ["late-agent"],
                background: true,
                agentsStates: { "late-agent": { status: "running" } },
              }),
            }),
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.updated",
            payload: expect.objectContaining({
              taskId: "late-agent",
              interactionMode: "default",
              status: "running",
              isBackgrounded: true,
            }),
          }),
        );
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it("preserves natural Devin completion when background and stop RPCs race it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const cancelStarted = Effect.runSync(Deferred.make<void>());
    const allowCancelToReturn = Effect.runSync(Deferred.make<void>());
    const killStarted = Effect.runSync(Deferred.make<void>());
    const allowKillToReturn = Effect.runSync(Deferred.make<void>());
    const backgroundStarted = Effect.runSync(Deferred.make<void>());
    const allowBackgroundToReturn = Effect.runSync(Deferred.make<void>());
    const eventRuntime = makeEventAcpRuntime(() => Effect.never);
    const acpRequests: Array<{ method: string; payload: unknown }> = [];
    const runtime = {
      ...eventRuntime.runtime,
      request: (method: string, payload: unknown) => {
        acpRequests.push({ method, payload });
        if (method === "_cognition.ai/subagent/cancel") {
          return Effect.gen(function* () {
            yield* Deferred.succeed(cancelStarted, undefined);
            yield* Deferred.await(allowCancelToReturn);
            return {};
          });
        }
        if (method === "_cognition.ai/terminal/killBackgroundShell") {
          return Effect.gen(function* () {
            yield* Deferred.succeed(killStarted, undefined);
            yield* Deferred.await(allowKillToReturn);
            return {};
          });
        }
        if (method === "_cognition.ai/subagent/background") {
          return Effect.gen(function* () {
            yield* Deferred.succeed(backgroundStarted, undefined);
            yield* Deferred.await(allowBackgroundToReturn);
            return {};
          });
        }
        return Effect.succeed({});
      },
    } as AcpSessionRuntimeShape;
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: () => Effect.succeed(runtime),
        onSessionUpdateProcessed: eventRuntime.completeProcessedEvent,
        timeouts: { turnIdleMs: 3_600_000, toolIdleMs: 3_600_000 },
      },
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-race-test-" })),
      Layer.provideMerge(NodeServices.layer),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-control-races");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "run concurrent work", attachments: [] });

        yield* eventRuntime.emitToolCall("agent-race-call", "inProgress", {
          metadata: {
            "cognition.ai/subagent_started": {
              agentId: "agent-race",
              title: "Race test",
              task: "Finish before cancel returns",
            },
          },
        });
        const cancelFiber = yield* adapter.stopTask(threadId, "agent-race").pipe(Effect.forkScoped);
        yield* flushTimers();
        yield* Deferred.await(cancelStarted);
        yield* eventRuntime.emitToolCall("agent-race-call", "completed", {
          metadata: {
            "cognition.ai/subagent_completed": { agentId: "agent-race", success: true },
          },
        });
        yield* Deferred.succeed(allowCancelToReturn, undefined);
        yield* Fiber.join(cancelFiber);

        yield* eventRuntime.emitToolCall("agent-late-call", "inProgress", {
          metadata: {
            "cognition.ai/subagent_started": {
              agentId: "agent-late",
              title: "Late completion test",
              task: "Complete after cancel returns",
            },
          },
        });
        yield* adapter.stopTask(threadId, "agent-late");
        yield* eventRuntime.emitToolCall("agent-late-call", "inProgress", {
          metadata: {
            "cognition.ai/subagent_started": {
              agentId: "agent-late",
              title: "Late completion test",
            },
          },
        });
        yield* eventRuntime.emitToolCall("agent-late-call", "completed", {
          metadata: {
            "cognition.ai/subagent_completed": {
              agentId: "agent-late",
              success: true,
            },
          },
        });

        yield* eventRuntime.emitToolCall("shell-race-call", "inProgress", {
          metadata: {
            "cognition.ai/background": true,
            "cognition.ai/backgroundShellId": "shell-race",
            "cognition.ai/backgroundCommand": "sleep 60",
          },
        });
        const killFiber = yield* adapter.stopTask(threadId, "shell-race").pipe(Effect.forkScoped);
        yield* flushTimers();
        yield* Deferred.await(killStarted);
        yield* eventRuntime.emitToolCall("shell-race-call", "completed", {
          metadata: { "cognition.ai/exitCode": 0 },
        });
        yield* Deferred.succeed(allowKillToReturn, undefined);
        yield* Fiber.join(killFiber);

        yield* eventRuntime.emitToolCall("shell-late-call", "inProgress", {
          metadata: {
            "cognition.ai/background": true,
            "cognition.ai/backgroundShellId": "shell-late",
            "cognition.ai/backgroundCommand": "bun run build",
          },
        });
        yield* adapter.stopTask(threadId, "shell-late");
        yield* eventRuntime.emitToolCall("shell-late-call", "completed", {
          metadata: { "cognition.ai/exitCode": 0 },
        });

        yield* eventRuntime.emitToolCall("agent-background-call", "inProgress", {
          metadata: {
            "cognition.ai/subagent_started": {
              agentId: "agent-background-race",
              title: "Background race test",
              task: "Finish before background returns",
            },
          },
        });
        const backgroundFiber = yield* adapter
          .backgroundTask(threadId, "agent-background-race")
          .pipe(Effect.forkScoped);
        yield* flushTimers();
        yield* Deferred.await(backgroundStarted);
        yield* eventRuntime.emitToolCall("agent-background-call", "completed", {
          metadata: {
            "cognition.ai/subagent_completed": {
              agentId: "agent-background-race",
              success: true,
            },
          },
        });
        yield* Deferred.succeed(allowBackgroundToReturn, undefined);
        yield* Fiber.join(backgroundFiber);

        expect(acpRequests.map((request) => request.method)).toEqual([
          "_cognition.ai/subagent/cancel",
          "_cognition.ai/subagent/cancel",
          "_cognition.ai/terminal/killBackgroundShell",
          "_cognition.ai/terminal/killBackgroundShell",
          "_cognition.ai/subagent/background",
        ]);
        for (const [taskId, status] of [
          ["agent-race", "completed"],
          ["shell-race", "completed"],
          ["agent-background-race", "completed"],
        ]) {
          expect(
            events.filter(
              (event) => event.type === "task.completed" && event.payload.taskId === taskId,
            ),
          ).toEqual([
            expect.objectContaining({ payload: expect.objectContaining({ taskId, status }) }),
          ]);
        }
        expect(
          events.some(
            (event) =>
              event.type === "task.updated" &&
              event.payload.taskId === "agent-background-race" &&
              event.payload.isBackgrounded === true,
          ),
        ).toBe(false);
        for (const [taskId, finalStatus] of [
          ["agent-late", "completed"],
          ["shell-late", "completed"],
        ]) {
          const completions = events.flatMap((event) =>
            event.type === "task.completed" && event.payload.taskId === taskId ? [event] : [],
          );
          expect(completions.map((event) => event.payload.status)).toEqual([
            "stopped",
            finalStatus,
          ]);
          expect(completions[0]?.payload).toMatchObject({ awaitingProviderConfirmation: true });
          expect(completions[1]?.payload).toMatchObject({ reconcilesStop: true });
        }
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it("restores background shell controls from suppressed session replay", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const eventRuntime = makeEventAcpRuntime(() => Effect.never);
    const acpRequests: Array<{ method: string; payload: unknown }> = [];
    const runtime = {
      ...eventRuntime.runtime,
      getModeState: eventRuntime.runtime.getModeState.pipe(Effect.delay(350)),
      request: (method: string, payload: unknown) =>
        Effect.sync(() => {
          acpRequests.push({ method, payload });
          return {};
        }),
    } as AcpSessionRuntimeShape;
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: () => Effect.succeed(runtime),
        onSessionUpdateProcessed: eventRuntime.completeProcessedEvent,
      },
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-replay-test-" })),
      Layer.provideMerge(NodeServices.layer),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-replayed-shell");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        const replayUpdate = yield* eventRuntime
          .emitToolCall("replayed-shell-call", "inProgress", {
            metadata: {
              "cognition.ai/background": true,
              "cognition.ai/backgroundShellId": "replayed-shell",
              "cognition.ai/backgroundCommand": "sleep 60",
            },
          })
          .pipe(Effect.forkScoped);
        const replayShellCompletion = yield* eventRuntime
          .emitToolCall("replayed-done-shell-call", "completed", {
            metadata: {
              "cognition.ai/background": true,
              "cognition.ai/backgroundShellId": "replayed-done-shell",
              "cognition.ai/backgroundCommand": "bun run build",
              "cognition.ai/exitCode": 0,
            },
          })
          .pipe(Effect.forkScoped);
        const replaySubagentCompletion = yield* eventRuntime
          .emitToolCall("replayed-done-agent-call", "completed", {
            metadata: {
              "cognition.ai/subagent_started": {
                agentId: "replayed-done-agent",
                title: "Completed during replay",
                task: "Recover its final state",
              },
              "cognition.ai/subagent_completed": {
                agentId: "replayed-done-agent",
                success: true,
              },
            },
          })
          .pipe(Effect.forkScoped);
        const replayOrdinaryCompletion = yield* eventRuntime
          .emitToolCall("replayed-ordinary-shell-call", "completed", {
            metadata: {
              "cognition.ai/background": true,
              "cognition.ai/backgroundShellId": "ordinary-done-shell",
              "cognition.ai/exitCode": 0,
            },
          })
          .pipe(Effect.forkScoped);
        const startSession = yield* adapter
          .startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            resumeCursor: { schemaVersion: 1, sessionId: "previous-session" },
            pendingTaskReconciliations: [
              {
                taskId: RuntimeTaskId.makeUnsafe("replayed-done-shell"),
                turnId: TurnId.makeUnsafe("original-replayed-turn"),
                toolUseId: "replayed-done-shell-call",
              },
              {
                taskId: RuntimeTaskId.makeUnsafe("replayed-done-agent"),
                turnId: TurnId.makeUnsafe("original-replayed-turn"),
                toolUseId: "replayed-done-agent-call",
              },
            ],
          })
          .pipe(Effect.forkScoped);
        yield* flushTimers();
        yield* advanceTimers(400);
        expect(startSession.pollUnsafe()?._tag).toBe("Success");
        yield* Fiber.join(startSession);
        yield* Fiber.join(replayUpdate);
        yield* Fiber.join(replayShellCompletion);
        yield* Fiber.join(replaySubagentCompletion);
        yield* Fiber.join(replayOrdinaryCompletion);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.updated",
            payload: expect.objectContaining({
              taskId: "replayed-shell",
              status: "running",
              reconcilesStop: true,
              isBackgrounded: true,
            }),
          }),
        );
        yield* adapter.stopTask(threadId, "replayed-shell");
        expect(acpRequests).toContainEqual({
          method: "_cognition.ai/terminal/killBackgroundShell",
          payload: { sessionId: "devin-test-session", shellId: "replayed-shell" },
        });
        expect(
          events.some(
            (event) => event.type === "task.started" && event.payload.taskId === "replayed-shell",
          ),
        ).toBe(false);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item.completed",
            turnId: "original-replayed-turn",
            itemId: scopeAcpRuntimeItemIdForTurn(
              "devin",
              TurnId.makeUnsafe("original-replayed-turn"),
              "replayed-done-agent-call",
            ),
          }),
        );
        for (const taskId of ["replayed-done-shell", "replayed-done-agent"]) {
          expect(events).toContainEqual(
            expect.objectContaining({
              type: "task.completed",
              payload: expect.objectContaining({
                taskId,
                status: "completed",
                reconcilesStop: true,
              }),
            }),
          );
          expect(
            events.some(
              (event) => event.type === "task.started" && event.payload.taskId === taskId,
            ),
          ).toBe(false);
        }
        expect(
          events.some(
            (event) =>
              event.type === "task.completed" && event.payload.taskId === "ordinary-done-shell",
          ),
        ).toBe(false);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item.completed",
            payload: expect.objectContaining({
              data: expect.objectContaining({
                agentsStates: {
                  "replayed-done-agent": expect.objectContaining({ status: "completed" }),
                },
              }),
            }),
          }),
        );
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it.each([false, true])(
    "settles duplicate late replay updates once (local stop %s)",
    async (stop) => {
      const eventRuntime = makeEventAcpRuntime(() => Effect.never);
      const layer = makeDevinAdapterTestLayer(
        { ...eventRuntime.runtime, request: () => Effect.succeed({}) },
        eventRuntime.completeProcessedEvent,
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-late-replay");
          const events: ProviderRuntimeEvent[] = [];
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) => Effect.sync(() => events.push(event))),
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            resumeCursor: { schemaVersion: 1, sessionId: "previous-session" },
          });
          for (const [index, status] of (
            ["inProgress", "inProgress", "completed", "completed"] as const
          ).entries()) {
            if (stop && index === 2) {
              yield* adapter.stopTask(threadId, "late-shell");
              yield* adapter.stopTask(threadId, "late-agent");
            }
            const done = status === "completed";
            yield* eventRuntime.emitToolCall(
              "late-shell-call",
              status,
              {
                metadata: {
                  "cognition.ai/background": true,
                  "cognition.ai/backgroundShellId": "late-shell",
                  ...(done ? { "cognition.ai/exitCode": 1 } : {}),
                },
              },
              true,
            );
            yield* eventRuntime.emitToolCall(
              "late-agent-call",
              status,
              {
                metadata: {
                  "cognition.ai/subagent_started": { agentId: "late-agent", task: "Review" },
                  ...(done
                    ? {
                        "cognition.ai/subagent_completed": { agentId: "late-agent", success: true },
                      }
                    : {}),
                },
              },
              true,
            );
          }
          yield* flushTimers();
          for (const [taskId, finalStatus] of [
            ["late-shell", "failed"],
            ["late-agent", "completed"],
          ]) {
            expect(
              events.flatMap((event) =>
                (event.type === "task.updated" || event.type === "task.completed") &&
                event.payload.taskId === taskId
                  ? [event.payload.status]
                  : [],
              ),
            ).toEqual(stop ? ["running", "stopped", finalStatus] : ["running", finalStatus]);
            expect(events).toContainEqual(
              expect.objectContaining({
                type: "task.completed",
                payload: expect.objectContaining({
                  taskId,
                  status: finalStatus,
                  ...(stop ? { reconcilesStop: true } : {}),
                }),
              }),
            );
          }
          yield* adapter.stopSession(threadId);
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );
    },
  );

  it("rejects an overlapping send without replacing the active turn", async () => {
    const promptStarted = await Effect.runPromise(Deferred.make<void>());
    const runtime = makeLifecycleAcpRuntime(() =>
      Deferred.succeed(promptStarted, undefined).pipe(Effect.andThen(Effect.never)),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-overlap");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const firstTurn = yield* adapter.sendTurn({ threadId, input: "first", attachments: [] });
        yield* Deferred.await(promptStarted);
        const duplicateError = yield* adapter
          .sendTurn({ threadId, input: "second", attachments: [] })
          .pipe(Effect.match({ onFailure: (error) => error, onSuccess: () => undefined }));
        expect(duplicateError).toMatchObject({
          _tag: "ProviderAdapterValidationError",
          operation: "sendTurn",
        });
        expect(
          (yield* adapter.listSessions()).find((session) => session.threadId === threadId),
        ).toMatchObject({ status: "running", activeTurnId: firstTurn.turnId });
        yield* adapter.interruptTurn(threadId, firstTurn.turnId);
        const readySession = (yield* adapter.listSessions()).find(
          (session) => session.threadId === threadId,
        );
        expect(readySession?.activeTurnId).toBeUndefined();
        expect(readySession?.status).toBe("ready");
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.provide(
          makeDevinAdapterTestLayer(runtime, undefined, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }),
        ),
      ),
    );
  });

  it("keeps tool budget for every active tool and ignores terminal regressions", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const { runtime, emitToolCall, completeProcessedEvent } = makeEventAcpRuntime(
      () => Effect.never,
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-tool-budget");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "run tools", attachments: [] });
        for (const [toolCallId, status] of [
          ["tool-a", "pending"],
          ["tool-b", "inProgress"],
          ["tool-a", "completed"],
          ["tool-a", "pending"],
        ] as const) {
          yield* emitToolCall(toolCallId, status);
        }
        yield* advanceTimers(30);
        expect(
          (yield* adapter.listSessions()).find((session) => session.threadId === threadId),
        ).toMatchObject({ status: "running", activeTurnId: turn.turnId });
        yield* emitToolCall("tool-b", "failed");
        yield* advanceTimers(30);
        expect(
          (yield* adapter.listSessions()).find((session) => session.threadId === threadId),
        ).toMatchObject({ status: "error" });
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.provide(makeDevinAdapterTestLayer(runtime, completeProcessedEvent))),
    );
  });

  it("does not let stale prior-turn tool updates refresh or extend the current turn", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const prompts = [
      Deferred.await(firstPrompt),
      Effect.never as Effect.Effect<Acp.PromptResponse>,
    ];
    const { runtime, emitToolCall, completeProcessedEvent } = makeEventAcpRuntime(
      () => prompts.shift() ?? Effect.never,
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-stale-tool");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "first", attachments: [] });
        yield* emitToolCall("old-tool", "pending");
        yield* Deferred.succeed(firstPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(1);
        const second = yield* adapter.sendTurn({ threadId, input: "second", attachments: [] });
        yield* emitToolCall("old-tool", "completed");
        yield* advanceTimers(15);
        yield* emitToolCall("old-tool", "inProgress");
        yield* advanceTimers(40);
        expect(
          (yield* adapter.listSessions()).find((session) => session.threadId === threadId),
        ).toMatchObject({ status: "error" });
        expect(second.turnId).toBeDefined();
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.provide(makeDevinAdapterTestLayer(runtime, completeProcessedEvent))),
    );
  });

  it("preserves all prompt history and earlier snapshots when another turn settles", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const secondPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const prompts = [Deferred.await(firstPrompt), Deferred.await(secondPrompt)];
    const { runtime, completeProcessedEvent } = makeEventAcpRuntime(
      () => prompts.shift() ?? Effect.never,
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-retained-turn-items");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const first = yield* adapter.sendTurn({ threadId, input: "first", attachments: [] });
        yield* Deferred.succeed(firstPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(1);
        const afterFirst = yield* adapter.readThread(threadId);
        expect(afterFirst.turns.map((turn) => turn.id)).toEqual([first.turnId]);
        expect(afterFirst.turns[0]?.items.length).toBeGreaterThan(0);

        const second = yield* adapter.sendTurn({ threadId, input: "second", attachments: [] });
        yield* Deferred.succeed(secondPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(1);
        const afterSecond = yield* adapter.readThread(threadId);
        expect(afterSecond.turns.map((turn) => turn.id)).toEqual([first.turnId, second.turnId]);
        expect(afterSecond.turns[0]?.items).toEqual(afterFirst.turns[0]?.items);
        expect(afterSecond.turns[1]?.items.length).toBeGreaterThan(0);
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.provide(makeDevinAdapterTestLayer(runtime, completeProcessedEvent))),
    );
  });

  it("resets the ordinary clock for other valid progress events", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const { runtime, emitProgress, completeProcessedEvent } = makeEventAcpRuntime(
      () => Effect.never,
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-progress-clock");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "progress", attachments: [] });
        yield* advanceTimers(15);
        yield* emitProgress();
        yield* advanceTimers(15);
        expect(
          (yield* adapter.listSessions()).find((session) => session.threadId === threadId),
        ).toMatchObject({ status: "running", activeTurnId: turn.turnId });
        yield* advanceTimers(30);
        expect(
          (yield* adapter.listSessions()).find((session) => session.threadId === threadId),
        ).toMatchObject({ status: "error" });
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.provide(makeDevinAdapterTestLayer(runtime, completeProcessedEvent))),
    );
  });

  it("clears active tool budget on normal settlement, interrupt, timeout, and teardown", async () => {
    const outcomes = ["settle", "interrupt", "timeout", "teardown"] as const;
    for (const outcome of outcomes) {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const promptResult = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const { runtime, emitToolCall, completeProcessedEvent } = makeEventAcpRuntime(() =>
        Deferred.await(promptResult),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe(`thread-devin-clear-${outcome}`);
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const turn = yield* adapter.sendTurn({ threadId, input: outcome, attachments: [] });
          yield* emitToolCall("tool", "pending");
          if (outcome === "settle") {
            yield* Deferred.succeed(promptResult, { stopReason: "end_turn" } as Acp.PromptResponse);
            yield* advanceTimers(1);
            expect(
              (yield* adapter.listSessions()).find((session) => session.threadId === threadId)
                ?.status,
            ).toBe("ready");
          } else if (outcome === "interrupt") {
            yield* adapter.interruptTurn(threadId, turn.turnId);
          } else if (outcome === "timeout") {
            yield* emitToolCall("tool", "completed");
            yield* advanceTimers(40);
            expect(
              (yield* adapter.listSessions()).find((session) => session.threadId === threadId)
                ?.status,
            ).toBe("error");
          }
          yield* adapter.stopSession(threadId);
          expect(
            (yield* adapter.listSessions()).find((session) => session.threadId === threadId),
          ).toBeUndefined();
        }).pipe(Effect.provide(makeDevinAdapterTestLayer(runtime, completeProcessedEvent))),
      );
      vi.useRealTimers();
    }
  });
});

describe("applyDevinSessionConfiguration", () => {
  it("sets plan mode when requested", async () => {
    const { runtime, calls } = makeFakeAcpRuntime({
      currentModeId: "default",
      availableModes: [
        { id: "default", name: "Default" },
        { id: "plan", name: "Plan" },
      ],
    });

    await Effect.runPromise(
      applyDevinSessionConfiguration({
        runtime,
        runtimeMode: "full-access",
        interactionMode: "plan",
      }),
    );

    expect(calls).toEqual([{ method: "setMode", args: ["plan"] }]);
  });

  it("does not touch config options for the model selection", async () => {
    const { runtime, calls } = makeFakeAcpRuntime();

    await Effect.runPromise(
      applyDevinSessionConfiguration({
        runtime,
        runtimeMode: "full-access",
        interactionMode: undefined,
      }),
    );

    expect(calls).toEqual([]);
  });

  it.each(["approval-required", "plan"] as const)(
    "fails closed for unavailable %s mode",
    async (mode) => {
      const { runtime, calls } = makeFakeAcpRuntime(
        mode === "plan"
          ? { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] }
          : undefined,
      );

      await expect(
        Effect.runPromise(
          applyDevinSessionConfiguration({
            runtime,
            runtimeMode: mode === "plan" ? "full-access" : "approval-required",
            interactionMode: mode === "plan" ? "plan" : undefined,
          }),
        ),
      ).rejects.toMatchObject({ _tag: "ProviderAdapterValidationError" });
      expect(calls).toEqual([]);
    },
  );

  it("rejects Auto even when Devin advertises Full Access", async () => {
    const { runtime, calls } = makeFakeAcpRuntime({
      currentModeId: "accept-edits",
      availableModes: [
        { id: "accept-edits", name: "Code" },
        { id: "bypass", name: "Full Access" },
      ],
    });

    await expect(
      Effect.runPromise(
        applyDevinSessionConfiguration({
          runtime,
          runtimeMode: "auto",
          interactionMode: "default",
        }),
      ),
    ).rejects.toMatchObject({ _tag: "ProviderAdapterValidationError" });
    expect(calls).toEqual([]);
  });
});

describe("resolveRequestedModeId", () => {
  const devin300067Modes = [
    { id: "accept-edits", name: "Code" },
    { id: "smart", name: "Smart" },
    { id: "ask", name: "Ask" },
    { id: "plan", name: "Plan" },
    { id: "bypass", name: "Full Access" },
  ];
  it("leaves default mode unchanged for non-plan turns", async () => {
    const modeId = await Effect.runPromise(
      resolveRequestedModeId({
        modeState: {
          currentModeId: "default",
          availableModes: [{ id: "default", name: "Default" }],
        },
        runtimeMode: "full-access",
        interactionMode: undefined,
      }),
    );
    expect(modeId).toBeUndefined();
  });

  it("rejects ambiguous partial mode matches", async () => {
    await expect(
      Effect.runPromise(
        resolveRequestedModeId({
          modeState: {
            currentModeId: "default",
            availableModes: [{ id: "planner", name: "Planner" }],
          },
          runtimeMode: "full-access",
          interactionMode: "plan",
        }),
      ),
    ).rejects.toMatchObject({ _tag: "ProviderAdapterValidationError" });
  });

  it("maps approval-required to Code in the real Devin 3000.6.7 catalog", async () => {
    await expect(
      Effect.runPromise(
        resolveRequestedModeId({
          modeState: { currentModeId: "smart", availableModes: devin300067Modes },
          runtimeMode: "approval-required",
          interactionMode: undefined,
        }),
      ),
    ).resolves.toBe("accept-edits");
    await expect(
      Effect.runPromise(
        resolveRequestedModeId({
          modeState: { currentModeId: "accept-edits", availableModes: devin300067Modes },
          runtimeMode: "approval-required",
          interactionMode: undefined,
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("maps Ask interaction mode to Devin's native ask mode", async () => {
    await expect(
      Effect.runPromise(
        resolveRequestedModeId({
          modeState: { currentModeId: "accept-edits", availableModes: devin300067Modes },
          runtimeMode: "approval-required",
          interactionMode: "ask",
        }),
      ),
    ).resolves.toBe("ask");
    await expect(
      Effect.runPromise(
        resolveRequestedModeId({
          modeState: { currentModeId: "ask", availableModes: devin300067Modes },
          runtimeMode: "approval-required",
          interactionMode: "ask",
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it.each(["full-access", "approval-required"] as const)(
    "requires the explicit Ask mode when the runtime is %s",
    async (runtimeMode) => {
      await expect(
        Effect.runPromise(
          resolveRequestedModeId({
            modeState: {
              currentModeId: "bypass",
              availableModes: [
                { id: "bypass", name: "Full Access" },
                { id: "ask-everytime", name: "Ask Everytime" },
              ],
            },
            runtimeMode,
            interactionMode: "ask",
          }),
        ),
      ).rejects.toMatchObject({ _tag: "ProviderAdapterValidationError" });
    },
  );

  it("keeps Plan precedence and rejects unrecognized approval modes", async () => {
    await expect(
      Effect.runPromise(
        resolveRequestedModeId({
          modeState: { currentModeId: "accept-edits", availableModes: devin300067Modes },
          runtimeMode: "approval-required",
          interactionMode: "plan",
        }),
      ),
    ).resolves.toBe("plan");

    for (const unavailableModes of [
      devin300067Modes.filter((mode) => mode.id !== "accept-edits"),
      [
        { id: "smart", name: "Smart" },
        { id: "ask", name: "Ask" },
        { id: "code-bypass", name: "Code Bypass" },
      ],
    ]) {
      await expect(
        Effect.runPromise(
          resolveRequestedModeId({
            modeState: { currentModeId: "smart", availableModes: unavailableModes },
            runtimeMode: "approval-required",
            interactionMode: undefined,
          }),
        ),
      ).rejects.toMatchObject({ _tag: "ProviderAdapterValidationError" });
    }
  });

  it("maps full-access to Full Access without weakening approval-required", async () => {
    await expect(
      Effect.runPromise(
        resolveRequestedModeId({
          modeState: { currentModeId: "accept-edits", availableModes: devin300067Modes },
          runtimeMode: "full-access",
          interactionMode: undefined,
        }),
      ),
    ).resolves.toBe("bypass");
  });

  it("applies Ask Everytime when Code is absent from the Devin catalog", async () => {
    const harness = makeFakeAcpRuntime({
      currentModeId: "full-access",
      availableModes: [
        { id: "full-access", name: "Full Access" },
        { id: "ask-everytime", name: "Ask Everytime" },
      ],
    });
    await Effect.runPromise(
      applyDevinSessionConfiguration({
        runtime: harness.runtime,
        runtimeMode: "approval-required",
        interactionMode: "default",
      }),
    );
    expect(harness.calls).toEqual([{ method: "setMode", args: ["ask-everytime"] }]);
  });
});

describe("resolveDevinStartModel", () => {
  it.each([
    {
      name: "prefers the concrete variant over the selection and explicit model",
      explicitModel: "default-model",
      modelSelection: { model: "gpt-5.6-sol", options: { modelVariant: "gpt-5-6-sol-high" } },
      expected: "gpt-5-6-sol-high",
    },
    {
      name: "prefers the selected model over explicit config",
      explicitModel: "default-model",
      modelSelection: { model: "gpt-5.6-sol" },
      expected: "gpt-5.6-sol",
    },
    {
      name: "falls back to explicit config without a selection",
      explicitModel: "default-model",
      modelSelection: undefined,
      expected: "default-model",
    },
    {
      name: "leaves an omitted model undefined",
      explicitModel: undefined,
      modelSelection: undefined,
      expected: undefined,
    },
    {
      name: "resolves static traits without a web-populated variant",
      explicitModel: undefined,
      modelSelection: { model: "swe-1-7", options: { fastMode: true } },
      expected: "swe-1-7-lightning",
    },
  ])("$name", async ({ explicitModel, modelSelection, expected }) => {
    const model = await Effect.runPromise(
      resolveDevinStartModel({
        explicitModel,
        modelSelection,
        discoverModels: () => Effect.succeed({ models: [], source: "devin-cli", cached: false }),
      }),
    );
    expect(model).toBe(expected);
  });

  it("skips discovery when an ordinary spawn variant is already pinned", async () => {
    const discoverModels = vi.fn(() =>
      Effect.succeed({
        models: [
          {
            slug: "swe-2.1",
            name: "SWE 2.1",
            defaultReasoningEffort: "medium",
            modelVariants: [{ model: "swe-2-1-medium", reasoningEffort: "medium" }],
          },
        ],
        source: "devin-cli",
        cached: false,
      }),
    );
    const model = await Effect.runPromise(
      resolveDevinStartModel({
        explicitModel: undefined,
        modelSelection: { model: "swe-2.1", options: { modelVariant: " swe-2-1-high " } },
        discoverModels,
      }),
    );

    expect(model).toBe("swe-2-1-high");
    expect(discoverModels).not.toHaveBeenCalled();
  });

  it("discovers once and caches the next non-web trait selection", async () => {
    let discoveryCalls = 0;
    const cachedFlags: Array<boolean | undefined> = [];
    const models = mergeDevinModelDescriptors([
      parseDevinCliModelList(
        JSON.stringify({
          families: [
            {
              family_uid: "gpt-5.6-sol",
              family_label: "GPT-5.6 Sol",
              slug: "gpt-5.6-sol",
              variants: [
                { model_uid: "gpt-5-6-sol-medium", label: "GPT-5.6 Sol Medium" },
                { model_uid: "gpt-5-6-sol-high", label: "GPT-5.6 Sol High" },
              ],
            },
          ],
        }),
      ),
    ]);

    const effectiveModels = await Effect.runPromise(
      Effect.gen(function* () {
        const discoverModels = yield* makeCachedDevinModelDiscovery(() =>
          Effect.sync(() => {
            discoveryCalls += 1;
            return { models, source: "devin-cli", cached: false };
          }),
        );
        const resolve = () =>
          resolveDevinStartModel({
            explicitModel: undefined,
            modelSelection: {
              model: "gpt-5.6-sol",
              options: { reasoningEffort: "high" },
            },
            discoverModels: () =>
              discoverModels(" /usr/local/bin/devin ").pipe(
                Effect.tap((result) =>
                  Effect.sync(() => {
                    cachedFlags.push(result.cached);
                  }),
                ),
              ),
          });
        return [yield* resolve(), yield* resolve()];
      }).pipe(Effect.scoped),
    );

    expect(discoveryCalls).toBe(1);
    expect(cachedFlags).toEqual([false, true]);
    expect(effectiveModels).toEqual(["gpt-5-6-sol-high", "gpt-5-6-sol-high"]);
  });

  it("retries model discovery after a fallback error", async () => {
    let discoveryCalls = 0;
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const discoverModels = yield* makeCachedDevinModelDiscovery(() =>
          Effect.sync(() => {
            discoveryCalls += 1;
            return discoveryCalls === 1
              ? { models: [], source: "devin.static", cached: false, error: "not ready" }
              : { models: [], source: "devin-cli", cached: false };
          }),
        );
        return [yield* discoverModels("devin"), yield* discoverModels("devin")];
      }).pipe(Effect.scoped),
    );

    expect(discoveryCalls).toBe(2);
    expect(results[0]?.error).toBe("not ready");
    expect(results[1]?.error).toBeUndefined();
  });

  it("coalesces concurrent model discovery for the same profile", async () => {
    let discoveryCalls = 0;
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const discoverModels = yield* makeCachedDevinModelDiscovery(() =>
          Effect.gen(function* () {
            discoveryCalls += 1;
            yield* Effect.sleep(10);
            return { models: [], source: "devin-cli", cached: false };
          }),
        );
        return yield* Effect.all([discoverModels("devin"), discoverModels("devin")], {
          concurrency: "unbounded",
        });
      }).pipe(Effect.scoped),
    );

    expect(discoveryCalls).toBe(1);
    expect(results.map((result) => result.cached)).toEqual([false, true]);
  });

  it("stops model discovery when the last caller leaves and permits a fresh lookup", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        let calls = 0;
        const discover = yield* makeCachedDevinModelDiscovery(() =>
          ++calls === 1
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() =>
                  Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
                ),
              )
            : Effect.succeed({ models: [], source: "devin-cli", cached: false }),
        );
        const first = yield* discover("devin").pipe(Effect.forkScoped);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(first);
        yield* Deferred.await(interrupted);
        expect((yield* discover("devin")).cached).toBe(false);
      }).pipe(Effect.scoped),
    );
  });

  it("shares a failed model refresh after caller cancellation and preserves the healthy catalog", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let calls = 0;
        const discover = yield* makeCachedDevinModelDiscovery(() =>
          Effect.gen(function* () {
            const id = ++calls;
            if (id === 2) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return { models: [], source: "devin.static", cached: false, error: "offline" };
            }
            return { models: [{ slug: `fixture-${id}`, name: "Fixture" }], source: "devin-cli" };
          }),
        );
        const initial = yield* discover("devin");
        const refresh = discover("devin", { forceReload: true });
        const first = yield* refresh.pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Deferred.await(started);
        const second = yield* refresh.pipe(Effect.forkScoped({ startImmediately: true }));
        const third = yield* refresh.pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Fiber.interrupt(first);
        expect(yield* discover("devin")).toEqual({ ...initial, cached: true });
        yield* Deferred.succeed(release, undefined);
        for (const waiter of [second, third]) {
          expect(yield* Fiber.join(waiter)).toMatchObject({ error: "offline", cached: false });
        }
        expect(calls).toBe(2);
        expect(yield* discover("devin")).toEqual({ ...initial, cached: true });
        expect((yield* refresh).models[0]?.slug).toBe("fixture-3");
      }).pipe(Effect.scoped),
    );
  });

  it("shares a completed model refresh with a queued refresh for the same profile", async () => {
    let calls = 0;
    await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const discoverModels = yield* makeCachedDevinModelDiscovery(() =>
          Effect.gen(function* () {
            const id = ++calls;
            if (id === 2) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }
            return { models: [{ slug: `fixture-${id}`, name: "Fixture" }], source: "devin-cli" };
          }),
        );
        yield* discoverModels("/fixture/devin");
        const refresh = discoverModels("/fixture/devin", { forceReload: true });
        const first = yield* refresh.pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Deferred.await(started);
        const second = yield* refresh.pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Deferred.succeed(release, undefined);

        const result = yield* Fiber.join(first);
        expect(result.models[0]?.slug).toBe("fixture-2");
        expect(yield* Fiber.join(second)).toEqual({ ...result, cached: true });
      }).pipe(Effect.scoped),
    );
    expect(calls).toBe(2);
  });

  it("lists models for a second profile while the first profile is stalled", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const firstStarted = yield* Deferred.make<void>();
        const discoverModels = yield* makeCachedDevinModelDiscovery((_binary, environment) =>
          environment?.DEVIN_TEST_PROFILE === "first"
            ? Deferred.succeed(firstStarted, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.succeed({ models: [], source: "devin-cli", cached: false }),
        );
        yield* discoverModels("devin", {
          instanceId: "first",
          environment: { DEVIN_TEST_PROFILE: "first" },
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(firstStarted);
        return yield* discoverModels("devin", {
          instanceId: "second",
          environment: { DEVIN_TEST_PROFILE: "second" },
        }).pipe(Effect.timeout("2 seconds"));
      }).pipe(Effect.scoped),
    );
    expect(result).toMatchObject({ source: "devin-cli", cached: false });
  });

  it("falls back to the bare selection when discovery finds no matching family", async () => {
    let discoveryCalls = 0;
    const effectiveModel = await Effect.runPromise(
      resolveDevinStartModel({
        explicitModel: undefined,
        modelSelection: { model: "gpt-5.6-sol" },
        discoverModels: () => {
          discoveryCalls += 1;
          return Effect.succeed({ models: [], source: "devin-cli", cached: false });
        },
      }),
    );

    expect(discoveryCalls).toBe(1);
    expect(effectiveModel).toBe("gpt-5.6-sol");
  });

  it("resolves a traitless selection to the family default variant uid", async () => {
    // Production regression: picking swe-2-flash without touching the effort
    // axis persists no explicit trait, and the resolver short-circuited to the
    // bare family slug — which the live session config enum rejects because
    // only compound '<family>-<effort>' uids are valid values.
    const effectiveModel = await Effect.runPromise(
      resolveDevinStartModel({
        explicitModel: undefined,
        modelSelection: { model: "swe-2-flash" },
        discoverModels: () =>
          Effect.succeed({
            source: "devin-cli",
            cached: false,
            models: [
              {
                slug: "swe-2-flash",
                name: "SWE 2 Flash",
                defaultReasoningEffort: "medium",
                modelVariants: [
                  { model: "swe-2-flash-medium", reasoningEffort: "medium" },
                  { model: "swe-2-flash-max", reasoningEffort: "high" },
                ],
              },
            ],
          }),
      }),
    );

    expect(effectiveModel).toBe("swe-2-flash-medium");
  });

  it("keeps bare family ids for variantless families even with discovery", async () => {
    const effectiveModel = await Effect.runPromise(
      resolveDevinStartModel({
        explicitModel: undefined,
        modelSelection: { model: "glm-5-2" },
        discoverModels: () =>
          Effect.succeed({
            source: "devin-cli",
            cached: false,
            models: [{ slug: "glm-5-2", name: "GLM 5.2" }],
          }),
      }),
    );

    expect(effectiveModel).toBe("glm-5-2");
  });

  it("falls back to the bare selection when discovery fails and no trait needs resolution", async () => {
    const effectiveModel = await Effect.runPromise(
      resolveDevinStartModel({
        explicitModel: undefined,
        modelSelection: { model: "swe-2-flash" },
        discoverModels: () => Effect.fail(new Error("discovery unavailable")),
      }),
    );

    expect(effectiveModel).toBe("swe-2-flash");
  });

  it("rejects requested traits that have no concrete model variant", async () => {
    await expect(
      Effect.runPromise(
        resolveDevinStartModel({
          explicitModel: undefined,
          modelSelection: {
            model: "gpt-5.6-sol",
            options: { reasoningEffort: "medium" },
          },
          discoverModels: () =>
            Effect.succeed({
              source: "devin-cli",
              cached: false,
              models: [
                {
                  slug: "gpt-5.6-sol",
                  name: "GPT-5.6 Sol",
                  modelVariants: [
                    { model: "gpt-5-6-sol-low", reasoningEffort: "low" },
                    { model: "gpt-5-6-sol-high", reasoningEffort: "high" },
                  ],
                },
              ],
            }),
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "ProviderAdapterValidationError",
      operation: "resolveDevinStartModel",
    });
  });

  it("resolves traits when the stored model is already a concrete variant", async () => {
    const effectiveModel = await Effect.runPromise(
      resolveDevinStartModel({
        explicitModel: undefined,
        modelSelection: {
          model: "gpt-5-6-sol-high",
          options: { reasoningEffort: "high" },
        },
        discoverModels: () =>
          Effect.succeed({
            source: "devin-cli",
            cached: false,
            models: [
              {
                slug: "gpt-5.6-sol",
                name: "GPT-5.6 Sol",
                modelVariants: [
                  { model: "gpt-5-6-sol-low", reasoningEffort: "low" },
                  { model: "gpt-5-6-sol-high", reasoningEffort: "high" },
                ],
              },
            ],
          }),
      }),
    );

    expect(effectiveModel).toBe("gpt-5-6-sol-high");
  });
});

describe("resolveDevinLiveSessionModelUid", () => {
  // Shape mirrors the enum a live `devin acp` session advertises in its
  // `model` config option (devin binary v3000.15.x): one `-medium` entry per
  // family, a few bare uids, tier-baked exceptions, never a `-low` effort
  // suffix — effort lives in the separate `thought_level` axis.
  const LIVE_ENUM = [
    "adaptive",
    "swe-2-1-medium",
    "swe-2-high",
    "swe-2-flash-medium",
    "claude-opus-5-5-medium",
    "gpt-5-6-sol-medium",
    "gpt-5-6-sol-high",
    "glm-5-2",
    "kimi-k2-6",
    "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
    "fusion-gpt-6-2-astra-high-sidekick-gpt-6-luna-high",
  ];

  it("resolves a sparse selection to the family's -medium enum entry", () => {
    // The production failure: picking swe-2-flash without touching effort
    // sent bare 'swe-2-flash', which the live enum rejects.
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "swe-2-flash" },
      }),
    ).toBe("swe-2-flash-medium");
  });

  it("normalizes dotted canonical slugs to dash-form uids", () => {
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "swe-2.1" },
      }),
    ).toBe("swe-2-1-medium");
  });

  it("never composes reasoning effort into the uid", () => {
    // Regression for the live rejection of 'swe-2-1-low': effort is the
    // separate thought_level axis, not part of the model uid.
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "swe-2.1", options: { reasoningEffort: "low" } },
      }),
    ).toBe("swe-2-1-medium");
  });

  it("prefers an exact bare uid over suffix expansion", () => {
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "glm-5-2" },
      }),
    ).toBe("glm-5-2");
  });

  it("falls back to the shortest family entry when no bare or -medium uid exists", () => {
    // 'swe-2' has neither a bare uid nor '-medium'; its own entry is the
    // tier-baked 'swe-2-high', and deeper sub-families ('swe-2-1-medium',
    // 'swe-2-flash-medium') must not capture the match.
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "swe-2" },
      }),
    ).toBe("swe-2-high");
  });

  it("keeps provider order for equally short variants and skips unrelated shorter IDs", () => {
    const variants = ["family-longer", "family-zzz", "other", "family-aaa"];
    expect(
      resolveDevinLiveSessionModelUid({ enumValues: variants, selection: { model: "family" } }),
    ).toBe("family-zzz");
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: variants.toReversed(),
        selection: { model: "family" },
      }),
    ).toBe("family-aaa");
  });

  it("honors an explicit variant pin present in the enum", () => {
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "gpt-5.6-sol", options: { modelVariant: "gpt-5-6-sol-high" } },
      }),
    ).toBe("gpt-5-6-sol-high");
  });

  it("falls through to family resolution when the pinned variant is absent", () => {
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "gpt-5.6-sol", options: { modelVariant: "gpt-5-6-sol-max" } },
      }),
    ).toBe("gpt-5-6-sol-medium");
  });

  it("honors an exact fusion pin", () => {
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: {
          model: "fusion",
          options: { modelVariant: "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium" },
        },
      }),
    ).toBe("fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium");
  });

  it("canonicalizes a legacy fusion matrix pin instead of falling back to another pairing", () => {
    const selection = normalizeDevinLiveSessionSelection({
      enumValues: LIVE_ENUM,
      selection: {
        model: "fusion",
        options: {
          modelVariant: "fusion-gpt-6-2-astra-high-fast-sidekick-gpt-6-luna-high",
        },
      },
    });

    expect(selection).toEqual({
      model: "fusion",
      options: {
        modelVariant: "fusion-gpt-6-2-astra-high-sidekick-gpt-6-luna-high",
        reasoningEffort: "high",
        speed: "ultrafast",
      },
    });
    expect(resolveDevinLiveSessionModelUid({ enumValues: LIVE_ENUM, selection })).toBe(
      "fusion-gpt-6-2-astra-high-sidekick-gpt-6-luna-high",
    );
  });

  it("fails closed for a fusion pin whose pair is absent instead of choosing another pair", () => {
    const modelVariant = "fusion-claude-fable-5-2-medium-fast-sidekick-gpt-6-luna-high";
    const selection = normalizeDevinLiveSessionSelection({
      enumValues: LIVE_ENUM,
      selection: { model: "fusion", options: { modelVariant } },
    });
    expect(selection.options?.modelVariant).toBe(modelVariant);
    expect(resolveDevinLiveSessionModelUid({ enumValues: LIVE_ENUM, selection })).toBeUndefined();
  });

  it("resolves a concrete legacy model id to its live family uid", () => {
    const selection = normalizeDevinLiveSessionSelection({
      enumValues: LIVE_ENUM,
      selection: { model: "gpt-5.6-sol-low-priority" },
    });

    expect(selection).toEqual({
      model: "gpt-5-6-sol",
      options: { reasoningEffort: "low", fastMode: true },
    });
    expect(resolveDevinLiveSessionModelUid({ enumValues: LIVE_ENUM, selection })).toBe(
      "gpt-5-6-sol-medium",
    );
  });

  it("returns undefined for a family the session does not offer", () => {
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: LIVE_ENUM,
        selection: { model: "nonexistent-family-9" },
      }),
    ).toBeUndefined();
  });

  it("returns undefined for an empty enum", () => {
    expect(
      resolveDevinLiveSessionModelUid({
        enumValues: [],
        selection: { model: "swe-2-flash" },
      }),
    ).toBeUndefined();
  });
});

describe("buildDevinPromptMeta", () => {
  it("maps plan to plan and default to agent", () => {
    expect(buildDevinPromptMeta("plan")).toEqual({ mode: "plan" });
    expect(buildDevinPromptMeta("default")).toEqual({ mode: "agent" });
  });
});

describe("buildDevinStaticModelDescriptors", () => {
  it("advertises SWE fast mode with concrete resolvable variants", () => {
    const descriptors = buildDevinStaticModelDescriptors();
    expect(descriptors.find((descriptor) => descriptor.slug === "swe-1-6")).toMatchObject({
      supportsFastMode: true,
      modelVariants: [
        { model: "swe-1-6", fastMode: false },
        { model: "swe-1-6-fast", fastMode: true },
      ],
    });
  });
});

describe("Devin CLI model discovery", () => {
  it("honors a manual refresh without replacing the last catalog on error", async () => {
    let spawns = 0;
    const spawner = ChildProcessSpawner.make(() => {
      const call = ++spawns;
      const failed = call === 3;
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(failed ? 1 : 0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: Stream.make(
            new TextEncoder().encode(
              JSON.stringify({ families: [{ slug: `fixture-${call}`, name: "Fixture" }] }),
            ),
          ),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    });
    const layer = makeDevinAdapterLive().pipe(
      Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-model-refresh-" })),
      Layer.provideMerge(NodeServices.layer),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const input = { provider: "devin", binaryPath: "/fixture/devin" } as const;
        const first = yield* adapter.listModels!(input);
        expect(first.models[0]?.slug).toBe("fixture-1");
        expect(yield* adapter.listModels!({ ...input, refresh: "if-stale" })).toEqual({
          ...first,
          cached: true,
        });

        const refreshed = yield* adapter.listModels!({ ...input, refresh: "now" });
        expect(refreshed.models[0]?.slug).toBe("fixture-2");
        expect(refreshed.cached).toBe(false);

        const failed = yield* adapter.listModels!({ ...input, refresh: "now" });
        expect(failed).toMatchObject({ source: "devin.static", error: expect.any(String) });
        expect(yield* adapter.listModels!(input)).toEqual({ ...refreshed, cached: true });
        expect(spawns).toBe(3);
      }).pipe(Effect.provide(layer)),
    );
  });

  it("publishes reasoning, fast, context, and concrete variant metadata", () => {
    const models = parseDevinCliModelList(
      JSON.stringify({
        families: [
          {
            family_uid: "gpt-5.6-sol",
            family_label: "GPT-5.6 Sol",
            slug: "gpt-5.6-sol",
            variants: [
              {
                model_uid: "gpt-5-6-sol-medium",
                label: "GPT-5.6 Sol Medium",
                max_context_tokens: 200_000,
              },
              {
                model_uid: "gpt-5-6-sol-low",
                label: "GPT-5.6 Sol Low",
                max_context_tokens: 200_000,
              },
              {
                model_uid: "gpt-5-6-sol-high",
                label: "GPT-5.6 Sol High",
                max_context_tokens: 200_000,
              },
              {
                model_uid: "gpt-5-6-sol-medium-priority",
                label: "GPT-5.6 Sol Medium Priority",
                max_context_tokens: 1_000_000,
              },
            ],
          },
        ],
      }),
    );

    const [model] = mergeDevinModelDescriptors([models]);
    if (!model) throw new Error("Expected GPT-5.6 Sol to be discovered");
    expect(model).toMatchObject({
      slug: "gpt-5.6-sol",
      name: "GPT-5.6 Sol",
      defaultReasoningEffort: "medium",
      supportsFastMode: true,
      defaultContextWindow: "200k",
    });
    expect(model.supportedReasoningEfforts?.map((effort) => effort.value)).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(model.contextWindowOptions?.map((option) => option.value)).toEqual(["200k", "1m"]);
    expect(model.modelVariants).toContainEqual({
      model: "gpt-5-6-sol-medium-priority",
      label: "GPT-5.6 Sol Medium Priority",
      reasoningEffort: "medium",
      contextWindow: "1m",
      fastMode: true,
    });
  });

  it("recognizes SWE lightning as a fast variant", () => {
    const [model] = mergeDevinModelDescriptors([
      parseDevinCliModelList(
        JSON.stringify({
          families: [
            {
              family_uid: "swe-1-7",
              family_label: "SWE 1.7",
              slug: "swe-1-7",
              variants: [
                { model_uid: "swe-1-7", label: "SWE 1.7" },
                { model_uid: "swe-1-7-lightning", label: "SWE 1.7 Lightning" },
              ],
            },
          ],
        }),
      ),
    ]);

    expect(model).toMatchObject({
      slug: "swe-1-7",
      supportsFastMode: true,
      modelVariants: [
        { model: "swe-1-7", fastMode: false },
        { model: "swe-1-7-lightning", fastMode: true },
      ],
    });
  });

  it("exposes thinking and long-context toggles for Claude-style variants", () => {
    const models = parseDevinCliModelList(
      JSON.stringify({
        families: [
          {
            family_uid: "claude-opus-4.6",
            family_label: "Claude Opus 4.6",
            slug: "claude-opus-4.6",
            variants: [
              {
                model_uid: "claude-opus-4-6",
                label: "Claude Opus 4.6",
                max_context_tokens: 200_000,
              },
              {
                model_uid: "claude-opus-4-6-thinking",
                label: "Claude Opus 4.6 Thinking",
                max_context_tokens: 200_000,
              },
              {
                model_uid: "claude-opus-4-6-1m",
                label: "Claude Opus 4.6 1M",
                max_context_tokens: 1_000_000,
              },
              {
                model_uid: "claude-opus-4-6-thinking-1m",
                label: "Claude Opus 4.6 Thinking 1M",
                max_context_tokens: 1_000_000,
              },
            ],
          },
        ],
      }),
    );

    const [model] = mergeDevinModelDescriptors([models]);
    if (!model) throw new Error("Expected Claude Opus 4.6 to be discovered");
    expect(model).toMatchObject({
      supportsThinkingToggle: true,
      defaultContextWindow: "200k",
    });
    expect(model.contextWindowOptions?.map((option) => option.value)).toEqual(["200k", "1m"]);
    expect(model.modelVariants).toContainEqual({
      model: "claude-opus-4-6-thinking-1m",
      label: "Claude Opus 4.6 Thinking 1M",
      contextWindow: "1m",
      thinking: true,
    });
    expect(model.modelVariants).toContainEqual({
      model: "claude-opus-4-6",
      label: "Claude Opus 4.6",
      contextWindow: "200k",
      thinking: false,
    });
  });

  it("returns no descriptors for non-JSON CLI output", () => {
    expect(parseDevinCliModelList("devin: not logged in")).toEqual([]);
  });
});

describe("resolveDevinToolCallUpdatedTurnId", () => {
  it("keeps a trailing update on its recorded older turn while a newer turn is active", () => {
    const toolCallTurnIds = new Map<string, TurnId>([["tc-1", asTurnId("turn-A")]]);

    expect(
      resolveDevinToolCallUpdatedTurnId({
        toolCallId: "tc-1",
        activeTurnId: asTurnId("turn-B"),
        resumeReplayReady: false,
        toolCallTurnIds,
      }),
    ).toBe(asTurnId("turn-A"));
  });

  it("routes same-turn updates to the active turn and suppresses during replay", () => {
    const toolCallTurnIds = new Map<string, TurnId>([["tc-1", asTurnId("turn-A")]]);

    expect(
      resolveDevinToolCallUpdatedTurnId({
        toolCallId: "tc-2",
        activeTurnId: asTurnId("turn-B"),
        resumeReplayReady: false,
        toolCallTurnIds,
      }),
    ).toBe(asTurnId("turn-B"));

    expect(
      resolveDevinToolCallUpdatedTurnId({
        toolCallId: "tc-1",
        activeTurnId: undefined,
        resumeReplayReady: false,
        toolCallTurnIds,
      }),
    ).toBe(asTurnId("turn-A"));

    expect(
      resolveDevinToolCallUpdatedTurnId({
        toolCallId: "tc-1",
        activeTurnId: asTurnId("turn-B"),
        resumeReplayReady: true,
        toolCallTurnIds,
      }),
    ).toBeUndefined();
  });
});

describe("pruneDevinToolCallTurnIds", () => {
  it("keeps only the kept turn's tool-call mappings", () => {
    const toolCallTurnIds = new Map<string, TurnId>([
      ["tc-a", asTurnId("turn-A")],
      ["tc-b", asTurnId("turn-B")],
      ["tc-c", asTurnId("turn-C")],
    ]);

    pruneDevinToolCallTurnIds(toolCallTurnIds, asTurnId("turn-B"));

    expect(toolCallTurnIds).toEqual(new Map([["tc-b", asTurnId("turn-B")]]));
  });

  it("drops every mapping when there is no kept turn", () => {
    const toolCallTurnIds = new Map<string, TurnId>([["tc-a", asTurnId("turn-A")]]);

    pruneDevinToolCallTurnIds(toolCallTurnIds, undefined);

    expect(toolCallTurnIds.size).toBe(0);
  });
});

describe("Devin startup timeout recovery", () => {
  it.each([false, true])(
    "requires successful cleanup before rejecting startup (cleanup fails: %s)",
    async (cleanupFails) => {
      const timeout = new AcpRequestError({
        code: -32001,
        errorMessage: "ACP agent did not respond to initialize within 20s.",
        data: { reason: "acp-startup-timeout", step: "initialize", timeoutMs: 20_000 },
      });
      let cleanedUp = false;
      const cleanupError = new Error("process exit unproven");
      const runtime = { ...makeLifecycleAcpRuntime(), start: () => Effect.fail(timeout) };
      const layer = makeDevinAdapterLive(
        {},
        {
          makeAcpRuntime: () =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  if (cleanupFails) throw cleanupError;
                  cleanedUp = true;
                }),
              );
              return runtime;
            }),
        },
      ).pipe(
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "devin-startup-test-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("devin-startup-timeout");
          const exit = yield* adapter
            .startSession({
              provider: "devin",
              threadId,
              runtimeMode: "full-access",
              cwd: process.cwd(),
            })
            .pipe(Effect.exit);
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            if (cleanupFails) {
              expect(Cause.pretty(exit.cause)).toContain("process exit unproven");
            } else {
              expect(Cause.squash(exit.cause)).toMatchObject({
                _tag: "ProviderAdapterProcessError",
                reason: "startup-failed",
                cause: timeout,
              });
            }
          }
          expect(cleanedUp).toBe(!cleanupFails);
          expect(yield* adapter.hasSession(threadId)).toBe(false);
        }).pipe(Effect.provide(layer)),
      );
    },
  );
});

describe("Devin stale resume classification", () => {
  it.each([
    {
      name: "authentication with a legacy load message",
      method: "authenticate",
      resume: true,
      message: "Failed to load session data",
      recoverable: false,
    },
    {
      name: "initialization with a missing session kind and spoofed method",
      method: "initialize",
      resume: true,
      message: "Session not found",
      data: { "cognition.ai/errorKind": "session_not_found", method: "session/load" },
      recoverable: false,
    },
    {
      name: "unattributed missing session",
      method: null,
      resume: true,
      message: "Failed to load session data",
      recoverable: false,
    },
    {
      name: "native resume rejection",
      method: "session/resume",
      resume: true,
      message: "Session not found",
      data: { "cognition.ai/errorKind": "session_not_found" },
      recoverable: true,
    },
    {
      name: "native session not found",
      resume: true,
      code: -32016,
      message: "Session not found",
      data: { "cognition.ai/errorKind": "session_not_found", "cognition.ai/retryable": false },
      recoverable: true,
    },
    {
      name: "unrelated native request rejection",
      resume: true,
      code: -32016,
      message: "Session not found",
      data: { "cognition.ai/errorKind": "permission_denied", "cognition.ai/retryable": false },
      recoverable: false,
    },
    {
      name: "permission denial with a legacy load message",
      resume: true,
      message: "Failed to load session data",
      data: { "cognition.ai/errorKind": "permission_denied", "cognition.ai/retryable": false },
      recoverable: false,
    },
    {
      name: "retryable legacy load rejection",
      resume: true,
      message: "Failed to load session data",
      data: { "cognition.ai/retryable": true },
      recoverable: false,
    },
    {
      name: "temporarily missing native session",
      resume: true,
      code: -32016,
      message: "Session not found",
      data: { "cognition.ai/errorKind": "session_not_found", "cognition.ai/retryable": true },
      recoverable: false,
    },
    {
      name: "malformed retry hint",
      resume: true,
      message: "Failed to load session data",
      data: { "cognition.ai/retryable": "false" },
      recoverable: false,
    },
    {
      name: "native missing session without a retry hint",
      resume: true,
      message: "Session no longer exists",
      data: { "cognition.ai/errorKind": "session_not_found" },
      recoverable: true,
    },
    {
      name: "exact resume rejection",
      resume: true,
      message: "Failed to load session data",
      recoverable: true,
    },
    {
      name: "normalized resume rejection",
      resume: true,
      message: " FAILED TO LOAD SESSION DATA ",
      recoverable: true,
    },
    {
      name: "fresh startup failure",
      resume: false,
      message: "Failed to load session data",
      recoverable: false,
    },
    {
      name: "auth error containing the phrase",
      resume: true,
      message: "Authentication failed: failed to load session data",
      recoverable: false,
    },
    {
      name: "transport failure",
      resume: true,
      message: "Failed to load session data",
      transport: true,
      recoverable: false,
    },
  ])("classifies $name without leaving a live session", async (testCase) => {
    const cause = testCase.transport
      ? new AcpTransportError({ detail: testCase.message, cause: new Error(testCase.message) })
      : new AcpRequestError({
          code: testCase.code ?? -32603,
          ...(testCase.method !== null ? { requestMethod: testCase.method ?? "session/load" } : {}),
          errorMessage: testCase.message,
          data: testCase.data,
        });
    const runtime = { ...makeLifecycleAcpRuntime(), start: () => Effect.fail(cause) };
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-classify-stale");
        const error = yield* adapter
          .startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            ...(testCase.resume
              ? { resumeCursor: { schemaVersion: 1, sessionId: "old-session" } }
              : {}),
          })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(ProviderAdapterProcessError);
        expect(error).toMatchObject({ cause });
        expect((error as ProviderAdapterProcessError).reason).toBe(
          testCase.recoverable ? "resume-state-unavailable" : undefined,
        );
        expect(yield* adapter.hasSession(threadId)).toBe(false);
      }).pipe(Effect.provide(makeDevinAdapterTestLayer(runtime))),
    );
  });
});

describe("Devin resume model pinning", () => {
  const sessionId = "devin-test-session";
  const startWith = (input: {
    resumeCursor?: unknown;
    modelVariant?: string;
    selectedModel?: string;
    liveModel?: string;
    liveModelConfigId?: string;
    liveModelValues?: ReadonlyArray<string>;
    agentType?: "review" | "codemap";
    defaults?: NonNullable<DevinAcpRuntimeInput["devinSettings"]>;
    execution?: "local" | "cloud";
    processModel?: "in-process" | "daemon";
    additionalDirectories?: ReadonlyArray<string>;
  }) => {
    const spawns: Array<
      Pick<
        DevinAcpRuntimeInput,
        "devinSettings" | "resumeSessionId" | "additionalDirectories" | "newSessionMeta"
      >
    > = [];
    const layer = makeDevinAdapterLive(input.defaults ?? {}, {
      makeAcpRuntime: (runtimeInput) =>
        Effect.sync(() => {
          spawns.push(runtimeInput);
          const runtime = makeLifecycleAcpRuntime();
          const liveModel = input.liveModel;
          if (liveModel === undefined) return runtime;
          const configOptions = [
            {
              id: input.liveModelConfigId ?? "model",
              ...(input.liveModelConfigId ? { category: "model" as const } : {}),
              type: "select" as const,
              name: "Model",
              currentValue: liveModel,
              options: (input.liveModelValues ?? [liveModel]).map((value) => ({
                value,
                name: value,
              })),
            },
          ] satisfies ReadonlyArray<Acp.SessionConfigOption>;
          return {
            ...runtime,
            start: () =>
              runtime.start().pipe(
                Effect.map((started) => ({
                  ...started,
                  sessionSetupResult: { ...started.sessionSetupResult, configOptions },
                })),
              ),
            getConfigOptions: Effect.succeed(configOptions),
          };
        }),
      timeouts: { turnIdleMs: 30, toolIdleMs: 60 },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-resume-model-" })),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-resume-model");
        const result = yield* adapter
          .startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            ...(input.modelVariant
              ? {
                  modelSelection: {
                    provider: "devin",
                    model: input.selectedModel ?? "gpt-6-astra",
                    options: { modelVariant: input.modelVariant },
                  },
                }
              : {}),
            ...(input.resumeCursor !== undefined ? { resumeCursor: input.resumeCursor } : {}),
            ...(input.execution || input.agentType || input.processModel
              ? {
                  providerOptions: {
                    devin: {
                      ...(input.processModel ? { processModel: input.processModel } : {}),
                      ...(input.execution ? { execution: input.execution } : {}),
                      ...(input.agentType ? { agentType: input.agentType } : {}),
                    },
                  },
                }
              : {}),
            ...(input.additionalDirectories
              ? { additionalDirectories: input.additionalDirectories }
              : {}),
          })
          .pipe(Effect.result);
        const live = yield* adapter.hasSession(threadId);
        yield* adapter.stopAll();
        return { result, live, spawns };
      }).pipe(Effect.provide(layer)),
    );
  };

  it("keeps a Cloud adapter on Cloud when the resume request omits execution", async () => {
    const { result, spawns } = await startWith({
      defaults: { execution: "cloud", model: "local-only" },
      resumeCursor: { schemaVersion: 1, sessionId, agentType: "review" },
      additionalDirectories: [tmpdir()],
    });
    expect(result._tag).toBe("Success");
    expect(spawns[0]?.devinSettings?.execution).toBe("cloud");
    expect(spawns[0]?.devinSettings?.model).toBeUndefined();
    expect(spawns[0]?.devinSettings?.agentType).toBeUndefined();
    expect(spawns[0]?.additionalDirectories).toBeUndefined();
    expect(spawns[0]?.newSessionMeta).toBeUndefined();
  });

  it("uses the configured process model unless the session overrides it", async () => {
    const defaults = { processModel: "in-process" } as const;
    const fresh = await startWith({ defaults });
    expect(fresh.spawns[0]?.devinSettings?.processModel).toBe("in-process");
    const resumed = await startWith({
      defaults,
      processModel: "daemon",
      resumeCursor: { schemaVersion: 1, sessionId },
    });
    expect(resumed.spawns[0]?.devinSettings?.processModel).toBe("daemon");
    const cloud = await startWith({ defaults, execution: "cloud" });
    expect(cloud.spawns[0]?.devinSettings?.execution).toBe("cloud");
    expect(cloud.spawns[0]?.devinSettings?.processModel).toBeUndefined();
    const incompatible = await startWith({ defaults, execution: "cloud", processModel: "daemon" });
    expect(incompatible.result._tag).toBe("Failure");
    expect(incompatible.spawns).toEqual([]);
  });

  it("records the concrete model and reloads only a session created for it", async () => {
    const fresh = await startWith({ modelVariant: "gpt-6-astra-xhigh-priority" });
    expect(fresh.result._tag).toBe("Success");
    const cursor = fresh.result._tag === "Success" ? fresh.result.success.resumeCursor : undefined;
    expect(cursor).toEqual({
      schemaVersion: 1,
      sessionId,
      model: "gpt-6-astra-xhigh-priority",
    });

    const reloaded = await startWith({
      modelVariant: "gpt-6-astra-xhigh-priority",
      resumeCursor: cursor,
    });
    expect(reloaded.result._tag).toBe("Success");
    expect(reloaded.spawns.map((spawn) => spawn.resumeSessionId)).toEqual([sessionId]);
    expect(reloaded.result._tag === "Success" && reloaded.result.success.resumeCursor).toEqual(
      cursor,
    );
  });

  it.each([
    {
      name: "a session created for another variant (Fast turned off)",
      resumeCursor: { schemaVersion: 1, sessionId, model: "gpt-6-astra-xhigh-priority" },
    },
    {
      name: "a legacy cursor that never recorded its model",
      resumeCursor: { schemaVersion: 1, sessionId },
    },
  ])("refuses to reload $name before spawning Devin", async ({ resumeCursor }) => {
    const { result, live, spawns } = await startWith({
      modelVariant: "gpt-6-astra-xhigh",
      resumeCursor,
    });
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toBeInstanceOf(ProviderAdapterProcessError);
      expect(result.failure).toMatchObject({ reason: "resume-state-unavailable" });
    }
    expect(spawns).toEqual([]);
    expect(live).toBe(false);
  });

  it("keeps reloading a legacy cursor when no model is requested", async () => {
    const additionalDirectories = [tmpdir()];
    const { result, spawns } = await startWith({
      resumeCursor: { schemaVersion: 1, sessionId },
      additionalDirectories,
    });
    expect(result._tag).toBe("Success");
    expect(spawns.map((spawn) => spawn.resumeSessionId)).toEqual([sessionId]);
    expect(spawns[0]?.additionalDirectories).toEqual(additionalDirectories);
  });

  it("overlaps alias confirmation with the resume replay quiet window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const model = "swe-2-1-medium";
    const runtime = {
      ...makeLifecycleAcpRuntime(),
      getConfigOptions: Effect.succeed([
        {
          id: "model",
          type: "select",
          name: "Model",
          currentValue: model,
          options: [{ value: model, name: model }],
        },
      ] satisfies ReadonlyArray<Acp.SessionConfigOption>).pipe(Effect.delay(350)),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-resume-alias");
        const start = yield* adapter
          .startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            modelSelection: {
              provider: "devin",
              model: "swe-2.1",
              options: { modelVariant: "swe-2-1-high" },
            },
            resumeCursor: { schemaVersion: 1, sessionId, model },
          })
          .pipe(Effect.forkScoped);
        yield* flushTimers();
        yield* advanceTimers(349);
        expect(start.pollUnsafe()).toBeUndefined();
        yield* advanceTimers(2);
        expect(start.pollUnsafe()?._tag).toBe("Success");
        yield* Fiber.join(start);
        yield* adapter.stopSession(threadId);
      }).pipe(Effect.scoped, Effect.provide(makeDevinAdapterTestLayer(runtime))),
    );
  });

  it.each([undefined, "provider-model"])(
    "keeps a confirmed model alias on resume (config ID=%s)",
    async (liveModelConfigId) => {
      const model = {
        selectedModel: "swe-2.1",
        modelVariant: "swe-2-1-high",
        liveModel: "swe-2-1-medium",
        ...(liveModelConfigId ? { liveModelConfigId } : {}),
      };
      const resumeCursor = { schemaVersion: 1, sessionId, model: "swe-2-1-medium" };
      const fresh = await startWith(model);
      expect(fresh.result._tag).toBe("Success");
      if (fresh.result._tag !== "Success") throw new Error("Expected a fresh Devin session");
      expect(fresh.result.success).toMatchObject({ model: "swe-2.1", resumeCursor });
      expect(fresh.spawns[0]?.devinSettings?.model).toBe("swe-2-1-high");
      const { result, spawns } = await startWith({
        ...model,
        resumeCursor: fresh.result.success.resumeCursor,
      });
      expect(result._tag === "Success" && result.success.resumeCursor).toEqual(resumeCursor);
      expect(spawns.map((spawn) => spawn.resumeSessionId)).toEqual([sessionId]);
    },
  );

  it("rejects a possible alias when native ACP reports a different model", async () => {
    const { result, live } = await startWith({
      selectedModel: "swe-2.1",
      modelVariant: "swe-2-1-high",
      liveModel: "swe-2-flash-medium",
      resumeCursor: { schemaVersion: 1, sessionId, model: "swe-2-1-medium" },
    });
    expect(result._tag === "Failure" && result.failure).toMatchObject({
      reason: "resume-state-unavailable",
    });
    expect(live).toBe(false);
  });

  it("retains the explicitly requested review agent type across local resume", async () => {
    const fresh = await startWith({ agentType: "review" });
    if (fresh.result._tag !== "Success") throw new Error("Expected a fresh Devin session");
    expect(fresh.result.success.resumeCursor).toEqual({
      schemaVersion: 1,
      sessionId,
      agentType: "review",
    });

    const resumed = await startWith({
      agentType: "codemap",
      resumeCursor: fresh.result.success.resumeCursor,
    });
    expect(resumed.result._tag).toBe("Success");
    expect(resumed.spawns[0]).toMatchObject({
      resumeSessionId: sessionId,
      devinSettings: { agentType: "review" },
    });
  });

  it("ignores a cursor agent type that Devin does not support", async () => {
    const { result, spawns } = await startWith({
      agentType: "codemap",
      resumeCursor: { schemaVersion: 1, sessionId, agentType: "unknown" },
    });
    expect(result._tag).toBe("Success");
    expect(spawns[0]?.devinSettings?.agentType).toBe("codemap");
  });

  it("preserves cloud resume even when a local spawn UID would differ", async () => {
    const resumeCursor = { schemaVersion: 1, sessionId, model: "swe-2-1-medium" };
    const { result, spawns } = await startWith({
      execution: "cloud",
      selectedModel: "swe-2-flash",
      modelVariant: "swe-2-flash-high",
      resumeCursor: { ...resumeCursor, agentType: "review" },
      additionalDirectories: [tmpdir()],
    });
    expect(result._tag === "Success" && result.success.resumeCursor).toEqual(resumeCursor);
    expect(spawns.map((spawn) => spawn.resumeSessionId)).toEqual([sessionId]);
    expect(spawns[0]?.devinSettings?.model).toBeUndefined();
    expect(spawns[0]?.devinSettings?.agentType).toBeUndefined();
    expect(spawns[0]?.additionalDirectories).toBeUndefined();
    expect(spawns[0]?.newSessionMeta).toBeUndefined();
  });

  it("records the Cloud model reported at creation without any model choices or prompt", async () => {
    const { result } = await startWith({
      execution: "cloud",
      liveModel: "cloud-default",
      liveModelConfigId: "provider-model",
      liveModelValues: [],
    });
    expect(result._tag === "Success" && result.success.resumeCursor).toEqual({
      schemaVersion: 1,
      sessionId,
      model: "cloud-default",
    });
  });

  it.each(["cloud-current", ""])(
    "uses the Cloud model reported at resume instead of the saved model (%j)",
    async (liveModel) => {
      const { result, spawns } = await startWith({
        execution: "cloud",
        liveModel,
        liveModelValues: [],
        resumeCursor: { schemaVersion: 1, sessionId, model: "cloud-previous" },
      });
      expect(result._tag === "Success" && result.success.resumeCursor).toEqual({
        schemaVersion: 1,
        sessionId,
        ...(liveModel === "" ? {} : { model: liveModel }),
      });
      expect(spawns.map((spawn) => spawn.resumeSessionId)).toEqual([sessionId]);
    },
  );
});

describe("Devin sandbox and discovery settings forwarding", () => {
  const captureSpawnsLayer = (
    spawns: Array<Pick<DevinAcpRuntimeInput, "devinSettings">>,
    adapterSettings: Parameters<typeof makeDevinAdapterLive>[0] = {},
  ) =>
    makeDevinAdapterLive(adapterSettings, {
      makeAcpRuntime: (runtimeInput) =>
        Effect.sync(() => {
          spawns.push(runtimeInput);
          return makeLifecycleAcpRuntime();
        }),
      timeouts: { turnIdleMs: 30, toolIdleMs: 60 },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-sandbox-fwd-" })),
      Layer.provideMerge(NodeServices.layer),
    );

  const startSessionCapturingSpawn = (input: {
    readonly adapterSettings?: Parameters<typeof makeDevinAdapterLive>[0];
    readonly providerOptions?: { readonly devin: { readonly sandbox: boolean } };
  }) => {
    const spawns: Array<Pick<DevinAcpRuntimeInput, "devinSettings">> = [];
    return Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-sandbox-forwarding");
        const result = yield* adapter
          .startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            ...(input.providerOptions !== undefined
              ? { providerOptions: input.providerOptions }
              : {}),
          })
          .pipe(Effect.result);
        yield* adapter.stopAll();
        return { result, spawns };
      }).pipe(Effect.provide(captureSpawnsLayer(spawns, input.adapterSettings ?? {}))),
    );
  };

  it("forwards an explicit sandbox: false instead of dropping it", async () => {
    const { result, spawns } = await startSessionCapturingSpawn({
      providerOptions: { devin: { sandbox: false } },
    });

    expect(result._tag).toBe("Success");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.devinSettings?.sandbox).toBe(false);
  });

  it("inherits the adapter-level devinSettings.sandbox when provider options leave it unset", async () => {
    const { result, spawns } = await startSessionCapturingSpawn({
      adapterSettings: { sandbox: true },
    });

    expect(result._tag).toBe("Success");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.devinSettings?.sandbox).toBe(true);
  });

  it("lets an explicit provider sandbox win over the adapter-level setting", async () => {
    const { result, spawns } = await startSessionCapturingSpawn({
      adapterSettings: { sandbox: true },
      providerOptions: { devin: { sandbox: false } },
    });

    expect(result._tag).toBe("Success");
    expect(spawns[0]?.devinSettings?.sandbox).toBe(false);
  });

  it("spawns command discovery in-process and merges adapter and input environments", async () => {
    const spawns: Array<Pick<DevinAcpRuntimeInput, "devinSettings">> = [];
    const layer = captureSpawnsLayer(spawns, {
      environment: {
        ADAPTER_ONLY: "adapter-value",
        SHARED_KEY: "adapter-shared",
        WINDSURF_API_KEY: "adapter-fixture-key",
        WINDSURF_API_SERVER_URL: "https://default.example.test",
      },
    });

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        if (!adapter.listCommands) {
          return yield* Effect.die("expected Devin adapter to expose listCommands");
        }
        const input = {
          provider: "devin",
          cwd: process.cwd(),
          environment: {
            INPUT_ONLY: "input-value",
            SHARED_KEY: "input-shared",
            DEVIN_API_KEY: "profile-fixture-key",
          },
        } as const;
        const commands = yield* adapter.listCommands(input);
        const next = yield* adapter.listCommands(input);
        expect(next.cached).toBe(false);
        yield* adapter.stopAll();
        return commands;
      }).pipe(Effect.provide(layer)),
    );

    expect(spawns).toHaveLength(2);
    const settings = spawns[0]?.devinSettings;
    expect(settings?.processModel).toBe("in-process");
    expect(settings?.environment).toEqual({
      ADAPTER_ONLY: "adapter-value",
      INPUT_ONLY: "input-value",
      SHARED_KEY: "input-shared",
      DEVIN_API_KEY: "profile-fixture-key",
    });
    expect(result.source).toBe("devin-acp");
  });

  it("can resolve the model catalog while command discovery is still starting", async () => {
    const starting = Effect.runSync(Deferred.make<void>());
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: () =>
          Effect.succeed({
            ...makeLifecycleAcpRuntime(),
            start: () => Deferred.succeed(starting, undefined).pipe(Effect.andThen(Effect.never)),
          }),
      },
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-discovery-" })),
      Layer.provideMerge(NodeServices.layer),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        yield* adapter.listCommands!({ provider: "devin", cwd: process.cwd() }).pipe(
          Effect.forkScoped,
        );
        yield* Deferred.await(starting);
        const inventory = yield* adapter.listModels!({
          provider: "devin",
          binaryPath: join(process.cwd(), "missing-devin-binary"),
        }).pipe(Effect.timeout(2_000));
        expect(inventory.source).toBe("devin.static");
        expect(inventory.models.length).toBeGreaterThan(0);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it.each([
    { defaults: {}, execution: undefined, otherExecution: "cloud" as const },
    { defaults: {}, execution: "cloud" as const, otherExecution: undefined },
    {
      defaults: { execution: "cloud" as const },
      execution: undefined,
      otherExecution: "local" as const,
    },
    {
      defaults: { execution: "cloud" as const },
      execution: "local" as const,
      otherExecution: undefined,
    },
  ])(
    "uses live Devin commands only for the matching account and execution ($execution, defaults $defaults)",
    async ({ defaults, execution, otherExecution }) => {
      let starts = 0;
      const executions: Array<DevinAcpRuntimeInput["devinSettings"]> = [];
      const layer = makeDevinAdapterLive(defaults, {
        makeAcpRuntime: ({ devinSettings }) =>
          Effect.sync(() => {
            executions.push(devinSettings);
            starts++;
            return {
              ...makeLifecycleAcpRuntime(),
              getAvailableCommands: Effect.succeed([
                { name: starts === 1 ? "recap" : "share", description: "Native command" },
              ]),
            };
          }),
      }).pipe(
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "devin-live-commands-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("devin-live-commands");
          const instanceId = ProviderInstanceId.makeUnsafe("devin-work");
          const cwd = process.cwd();
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            cwd,
            providerInstanceId: instanceId,
            runtimeMode: "full-access",
            ...(execution === undefined ? {} : { providerOptions: { devin: { execution } } }),
          });
          const request = { provider: "devin" as const, cwd, threadId, instanceId };
          const liveRequest = {
            ...request,
            ...(execution === undefined ? {} : { execution }),
          };
          const commands = yield* adapter.listCommands!(liveRequest);
          expect(commands.commands.map((command) => command.name)).toEqual(["recap"]);
          expect(starts).toBe(1);
          for (const equivalent of [cwd + "/", cwd + "/."]) {
            expect(yield* adapter.listCommands!({ ...liveRequest, cwd: equivalent })).toEqual(
              commands,
            );
          }
          expect(starts).toBe(1);
          const otherTarget = {
            ...request,
            ...(otherExecution === undefined ? {} : { execution: otherExecution }),
          };
          const differentExecution = yield* adapter.listCommands!(otherTarget);
          expect(differentExecution.commands.map((command) => command.name)).toEqual(["share"]);
          expect(starts).toBe(2);
          expect(executions[1]?.execution).toBeUndefined();
          const repeated = yield* adapter.listCommands!(otherTarget);
          expect(repeated).toMatchObject({ commands: [{ name: "share" }], cached: true });
          expect(starts).toBe(2);
          const differentAccount = yield* adapter.listCommands!({
            provider: "devin",
            cwd,
            threadId,
          });
          expect(differentAccount.commands.map((command) => command.name)).toEqual(["share"]);
          expect(starts).toBe(3);
          const otherDirectory = yield* adapter.listCommands!({
            ...liveRequest,
            cwd: join(cwd, "src"),
          });
          expect(otherDirectory.commands.map((command) => command.name)).toEqual(["share"]);
          expect(starts).toBe(4);
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );
    },
  );

  it("keeps command catalogs separate for environment values with the same legacy hash", async () => {
    const firstScope = "fixture-1pklqcv";
    const secondScope = "fixture-1hx5apc";
    const cwd = process.cwd();
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: ({ devinSettings }) =>
          Effect.succeed({
            ...makeLifecycleAcpRuntime(),
            getAvailableCommands: Effect.succeed([
              {
                name:
                  devinSettings?.environment?.DEVIN_TEST_SCOPE === firstScope ? "recap" : "share",
                description: "Native command",
              },
            ]),
          }),
      },
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(cwd, { prefix: "devin-command-env-key-" })),
      Layer.provideMerge(NodeServices.layer),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        for (const [scope, name] of [
          [firstScope, "recap"],
          [secondScope, "share"],
        ] as const) {
          const result = yield* adapter.listCommands!({
            provider: "devin",
            cwd,
            environment: { DEVIN_TEST_SCOPE: scope },
          });
          expect(result.commands.map((command) => command.name)).toEqual([name]);
          expect(result.cached).toBe(false);
        }
      }).pipe(Effect.provide(layer)),
    );
  });

  it("shares concurrent command probes for one workspace without blocking another", async () => {
    const pending = Effect.runSync(Deferred.make<void>());
    let release = Effect.runSync(Deferred.make<void>());
    const firstCwd = process.cwd();
    const secondCwd = tmpdir();
    const spawns: string[] = [];
    const environment = { DEVIN_API_KEY: "fixture-profile", REGION: "test" };
    const layer = makeDevinAdapterLive(
      { environment },
      {
        makeAcpRuntime: ({ cwd }) =>
          Effect.sync(() => {
            spawns.push(cwd);
            const runtime = makeLifecycleAcpRuntime();
            return {
              ...runtime,
              start: () =>
                cwd === firstCwd
                  ? Deferred.succeed(pending, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                      Effect.andThen(runtime.start()),
                    )
                  : runtime.start(),
              getAvailableCommands: Effect.succeed([
                { name: cwd === firstCwd ? "recap" : "share", description: "Native command" },
              ]),
            };
          }),
      },
    ).pipe(
      Layer.provideMerge(
        ServerConfig.layerTest(firstCwd, { prefix: "devin-concurrent-commands-" }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const input = { provider: "devin", cwd: firstCwd } as const;
        const first = yield* adapter.listCommands!(input).pipe(Effect.forkScoped);
        yield* Deferred.await(pending);
        const duplicate = yield* adapter.listCommands!({ ...input, environment }).pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        const other = yield* adapter.listCommands!({ ...input, cwd: secondCwd }).pipe(
          Effect.timeout("2 seconds"),
        );
        expect(other.commands.map(({ name }) => name)).toEqual(["share"]);
        expect(spawns).toEqual([firstCwd, secondCwd]);

        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.join(first);
        expect(result.commands.map(({ name }) => name)).toEqual(["recap"]);
        expect(result.cached).toBe(false);
        expect(yield* Fiber.join(duplicate)).toEqual({ ...result, cached: true });
        expect(yield* adapter.listCommands!(input)).toEqual({ ...result, cached: true });
        expect(spawns).toEqual([firstCwd, secondCwd]);

        const explicit = yield* adapter.listCommands!({
          ...input,
          environment: { REGION: "test" },
        });
        expect(explicit).toEqual({ ...result, cached: true });
        expect(spawns).toEqual([firstCwd, secondCwd]);

        release = yield* Deferred.make<void>();
        const refresh = () =>
          adapter.listCommands!({ ...input, forceReload: true }).pipe(
            Effect.forkScoped({ startImmediately: true }),
          );
        const owner = yield* refresh();
        const joined = yield* refresh();
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(owner)).toEqual(result);
        expect(yield* Fiber.join(joined)).toEqual({ ...result, cached: true });
        expect(spawns).toEqual([firstCwd, secondCwd, firstCwd]);

        const switched = yield* adapter.listCommands!({
          ...input,
          environment: { DEVIN_API_KEY: "other-fixture-profile" },
        });
        expect(switched.cached).toBe(false);
        expect(spawns).toEqual([firstCwd, secondCwd, firstCwd, firstCwd]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it("waits for the ACP command announcement after an empty initial snapshot", async () => {
    const waiting = Effect.runSync(Deferred.make<void>());
    const announced = Effect.runSync(Deferred.make<ReadonlyArray<Acp.AvailableCommand>>());
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: () =>
          Effect.succeed({
            ...makeLifecycleAcpRuntime(),
            awaitAvailableCommands: Deferred.succeed(waiting, undefined).pipe(
              Effect.andThen(Deferred.await(announced)),
            ),
          }),
      },
    ).pipe(
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "devin-command-announce-" }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const listing = yield* adapter.listCommands!({
          provider: "devin",
          cwd: process.cwd(),
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(waiting);
        yield* Deferred.succeed(announced, [
          { name: "recap", description: "Summarize the session" },
        ]);
        const result = yield* Fiber.join(listing);
        expect(result.commands.map(({ name }) => name)).toEqual(["recap"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });
});

function makePermissionRuntime(prompt: AcpSessionRuntimeShape["prompt"] = () => Effect.never) {
  let permissionHandler:
    | ((
        request: Acp.RequestPermissionRequest,
      ) => Effect.Effect<Acp.RequestPermissionResponse, AcpErrors.AcpError>)
    | undefined;
  const handles = makeEventAcpRuntime(prompt);
  let modeId = "code";
  const runtime = {
    ...handles.runtime,
    getModeState: Effect.sync(() => ({
      currentModeId: modeId,
      availableModes: [
        { id: "code", name: "Accept Edits" },
        { id: "bypass", name: "Full Access" },
      ],
    })),
    setMode: (next: string) =>
      Effect.sync(() => {
        modeId = next;
        return {} as Acp.SetSessionModeResponse;
      }),
    handleRequestPermission: (
      handler: (
        request: Acp.RequestPermissionRequest,
      ) => Effect.Effect<Acp.RequestPermissionResponse, AcpErrors.AcpError>,
    ) =>
      Effect.sync(() => {
        permissionHandler = handler;
      }),
  } as AcpSessionRuntimeShape;
  return {
    runtime,
    emitToolCall: handles.emitToolCall,
    emitProgress: handles.emitProgress,
    emitAssistantCompleted: handles.emitAssistantCompleted,
    completeProcessedEvent: handles.completeProcessedEvent,
    requestPermission: (request: Acp.RequestPermissionRequest) =>
      permissionHandler === undefined
        ? Effect.fail(
            new AcpRequestError({
              code: -32603,
              errorMessage: "permission handler was not registered",
            }),
          )
        : permissionHandler(request),
  };
}

const subagentContextMeta = (parentAgentId: string) => ({
  "cognition.ai/subagent_context": { parentAgentId },
});

const makePermissionParams = (
  toolCallId: string,
  toolCall?: Partial<Acp.RequestPermissionRequest["toolCall"]>,
): Acp.RequestPermissionRequest => ({
  sessionId: "devin-test-session",
  toolCall: { toolCallId, kind: "other", ...toolCall },
  options: [
    { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
    { optionId: "allow-always", kind: "allow_always", name: "Always allow" },
    { optionId: "reject-once", kind: "reject_once", name: "Reject" },
  ],
});

function makeFakeAgentGatewayCredentials(): AgentGatewayCredentialsShape {
  return {
    mcpEndpointUrl: "http://127.0.0.1:9/mcp",
    setListeningPort: () => undefined,
    issueSessionToken: () => "session-token",
    verifySessionToken: () => null,
    verifySession: () => null,
    issueStdioBootstrapToken: () => "bootstrap-token",
    exchangeStdioBootstrapToken: () => null,
    bindWriteAuthority: () => null,
    verifyWriteAuthority: () => false,
    registerInFlightRequest: () => () => undefined,
    cancelInFlightRequests: () => ({ count: 0, settled: Promise.resolve() }),
    cancelSessionTurnRequests: () => Promise.resolve(),
    retireSessionTurn: () => Promise.resolve(),
    revokeSessionToken: () => undefined,
    connectionForThread: () => ({
      url: "http://127.0.0.1:9/mcp",
      bearerToken: "bearer-token",
    }),
    stdioProxy: { command: "/bin/true", args: [] },
  };
}

it("reopens Devin with the thread's gateway and connector over ACP", async () => {
  const handles = makePermissionRuntime();
  let runtimeInput: DevinAcpRuntimeInput | undefined;
  const credentials = {
    ...makeFakeAgentGatewayCredentials(),
    connectionForThread: () => ({
      url: "http://127.0.0.1:9/mcp",
      bearerToken: "thread-bearer",
      connectors: [{ name: "notion", url: "http://127.0.0.1:9/mcp/connectors/notion" }],
    }),
  };
  const adapterLayer = makeDevinAdapterLive(
    {},
    {
      makeAcpRuntime: (input) => {
        runtimeInput = input;
        return Effect.succeed(handles.runtime);
      },
    },
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-adapter-test-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(AgentGatewayCredentials, credentials)),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("devin-resume-with-mcp");
      yield* adapter.startSession({
        provider: "devin",
        threadId,
        runtimeMode: "full-access",
        resumeCursor: { schemaVersion: 1, sessionId: "devin-test-session" },
      });
      expect(runtimeInput?.resumeSessionId).toBe("devin-test-session");
      expect(
        runtimeInput?.buildMcpServers?.({
          protocolVersion: 1,
          authMethods: [],
          agentCapabilities: { mcpCapabilities: { http: true } },
        }),
      ).toEqual([
        {
          type: "http",
          name: "synara",
          url: "http://127.0.0.1:9/mcp",
          headers: [{ name: "Authorization", value: "Bearer thread-bearer" }],
        },
        {
          type: "http",
          name: "notion",
          url: "http://127.0.0.1:9/mcp/connectors/notion",
          headers: [{ name: "Authorization", value: "Bearer thread-bearer" }],
        },
      ]);
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.provide(adapterLayer), Effect.scoped),
  );
});

describe("Devin permission requests", () => {
  it("labels the approval card with the tracked tool name and arguments", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makePermissionRuntime();
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-permission-detail");
        const runtimeEvents: Array<{
          type: string;
          requestId?: unknown;
          payload?: Record<string, unknown>;
        }> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              runtimeEvents.push({
                type: event.type,
                requestId: event.requestId,
                payload: event.payload as Record<string, unknown>,
              });
            }),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "approval-required",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });
        yield* handles.emitToolCall("call-1", "pending", {
          title: "synara_list_threads",
          kind: "other",
          data: {
            rawInput: {
              _toolName: "synara_list_threads",
              arguments: { limit: 5 },
            },
          },
        });
        handles.completeProcessedEvent();

        const pending = yield* handles
          .requestPermission(makePermissionParams("call-1"))
          .pipe(Effect.forkChild);
        yield* flushTimers();
        const opened = runtimeEvents.find((event) => event.type === "request.opened");
        expect(opened).toBeDefined();
        expect(opened?.payload?.requestType).toBe("tool_approval");
        expect(opened?.payload?.detail).toBe('synara_list_threads: {"limit":5}');
        const openedArgs = opened?.payload?.args as Record<string, unknown> | undefined;
        expect(openedArgs?.toolName).toBe("synara_list_threads");
        expect(openedArgs?.input).toEqual({ limit: 5 });

        yield* adapter.respondToRequest(threadId, opened!.requestId as never, "accept");
        const response = yield* Fiber.join(pending);
        expect(response).toEqual({
          outcome: { outcome: "selected", optionId: "allow-once" },
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }),
        ),
      ),
    );
  });

  it("sticks 'Always allow this session' to the exact command or tool approved", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makePermissionRuntime();
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-session-allow");
        const runtimeEvents: Array<{
          type: string;
          requestId?: unknown;
          payload?: Record<string, unknown>;
        }> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              runtimeEvents.push({
                type: event.type,
                requestId: event.requestId,
                payload: event.payload as Record<string, unknown>,
              });
            }),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "approval-required",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });

        const openedCount = () =>
          runtimeEvents.filter((event) => event.type === "request.opened").length;

        const first = yield* handles
          .requestPermission(
            makePermissionParams("call-1", {
              kind: "execute",
              rawInput: { command: "ls" },
            }),
          )
          .pipe(Effect.forkChild);
        yield* flushTimers();
        const opened = runtimeEvents.find((event) => event.type === "request.opened");
        expect(opened?.payload?.requestType).toBe("exec_command_approval");
        yield* adapter.respondToRequest(threadId, opened!.requestId as never, "acceptForSession");
        expect(yield* Fiber.join(first)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });

        const second = yield* handles.requestPermission(
          makePermissionParams("call-2", {
            kind: "execute",
            rawInput: { command: "ls" },
          }),
        );
        expect(second).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });
        expect(openedCount()).toBe(1);

        const destructive = yield* handles
          .requestPermission(
            makePermissionParams("call-3", {
              kind: "execute",
              rawInput: { command: "rm -rf x" },
            }),
          )
          .pipe(Effect.forkChild);
        yield* flushTimers();
        expect(openedCount()).toBe(2);
        const rmOpened = runtimeEvents.findLast((event) => event.type === "request.opened");
        yield* adapter.respondToRequest(threadId, rmOpened!.requestId as never, "acceptForSession");
        expect(yield* Fiber.join(destructive)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });

        const unnamed = yield* handles
          .requestPermission(makePermissionParams("call-4", { kind: "execute" }))
          .pipe(Effect.forkChild);
        yield* flushTimers();
        expect(openedCount()).toBe(3);
        const unnamedOpened = runtimeEvents.findLast((event) => event.type === "request.opened");
        yield* adapter.respondToRequest(
          threadId,
          unnamedOpened!.requestId as never,
          "acceptForSession",
        );
        expect(yield* Fiber.join(unnamed)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });
        const unnamedAgain = yield* handles
          .requestPermission(makePermissionParams("call-5", { kind: "execute" }))
          .pipe(Effect.forkChild);
        yield* flushTimers();
        expect(openedCount()).toBe(4);
        const unnamedAgainOpened = runtimeEvents.findLast(
          (event) => event.type === "request.opened",
        );
        yield* adapter.respondToRequest(threadId, unnamedAgainOpened!.requestId as never, "cancel");
        expect(yield* Fiber.join(unnamedAgain)).toEqual({
          outcome: { outcome: "cancelled" },
        });

        const firstMcp = yield* handles
          .requestPermission(
            makePermissionParams("call-6", {
              kind: "other",
              rawInput: { _toolName: "mcp__github__list_issues", arguments: {} },
            }),
          )
          .pipe(Effect.forkChild);
        yield* flushTimers();
        const firstMcpOpened = runtimeEvents.findLast((event) => event.type === "request.opened");
        yield* adapter.respondToRequest(
          threadId,
          firstMcpOpened!.requestId as never,
          "acceptForSession",
        );
        expect(yield* Fiber.join(firstMcp)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });

        const otherMcp = yield* handles
          .requestPermission(
            makePermissionParams("call-7", {
              kind: "other",
              rawInput: { _toolName: "mcp__github__create_issue", arguments: {} },
            }),
          )
          .pipe(Effect.forkChild);
        yield* flushTimers();
        expect(runtimeEvents.filter((event) => event.type === "request.opened").length).toBe(6);
        const otherMcpOpened = runtimeEvents.findLast((event) => event.type === "request.opened");
        yield* adapter.respondToRequest(threadId, otherMcpOpened!.requestId as never, "cancel");
        expect(yield* Fiber.join(otherMcp)).toEqual({ outcome: { outcome: "cancelled" } });

        const sameMcp = yield* handles.requestPermission(
          makePermissionParams("call-8", {
            kind: "other",
            rawInput: { _toolName: "mcp__github__list_issues", arguments: {} },
          }),
        );
        expect(sameMcp).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });
        expect(runtimeEvents.filter((event) => event.type === "request.opened").length).toBe(6);

        const sparseMcp = yield* handles
          .requestPermission(
            makePermissionParams("call-9", {
              _meta: { "cognition.ai/permissionRule": "mcp__synara__synara_wait_for_threads" },
            }),
          )
          .pipe(Effect.forkChild);
        yield* flushTimers();
        expect(runtimeEvents.filter((event) => event.type === "request.opened").length).toBe(7);
        const sparseOpened = runtimeEvents.findLast((event) => event.type === "request.opened");
        expect(sparseOpened?.payload?.detail).toBe("mcp__synara__synara_wait_for_threads");
        yield* adapter.respondToRequest(
          threadId,
          sparseOpened!.requestId as never,
          "acceptForSession",
        );
        expect(yield* Fiber.join(sparseMcp)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });

        const sameSparseMcp = yield* handles.requestPermission(
          makePermissionParams("call-10", {
            _meta: { "cognition.ai/permissionRule": "mcp__synara__synara_wait_for_threads" },
          }),
        );
        expect(sameSparseMcp).toEqual({
          outcome: { outcome: "selected", optionId: "allow-always" },
        });
        expect(runtimeEvents.filter((event) => event.type === "request.opened").length).toBe(7);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }),
        ),
      ),
    );
  });

  it("never remembers destructive or network request kinds for the session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makePermissionRuntime();
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-session-no-memory");
        const runtimeEvents: Array<{ type: string; requestId?: unknown }> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              runtimeEvents.push({ type: event.type, requestId: event.requestId });
            }),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "approval-required",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });

        for (const kind of ["delete", "move", "fetch"] as const) {
          const before = runtimeEvents.filter((event) => event.type === "request.opened").length;
          const first = yield* handles
            .requestPermission(
              makePermissionParams(`${kind}-1`, {
                kind,
                rawInput: { _toolName: `mcp__fs__${kind}_file`, arguments: {} },
              }),
            )
            .pipe(Effect.forkChild);
          yield* flushTimers();
          const opened = runtimeEvents.findLast((event) => event.type === "request.opened");
          expect(opened).toBeDefined();
          yield* adapter.respondToRequest(threadId, opened!.requestId as never, "acceptForSession");
          expect(yield* Fiber.join(first)).toEqual({
            outcome: { outcome: "selected", optionId: "allow-always" },
          });

          const second = yield* handles
            .requestPermission(
              makePermissionParams(`${kind}-2`, {
                kind,
                rawInput: { _toolName: `mcp__fs__${kind}_file`, arguments: {} },
              }),
            )
            .pipe(Effect.forkChild);
          yield* flushTimers();
          expect(runtimeEvents.filter((event) => event.type === "request.opened").length).toBe(
            before + 2,
          );
          const secondOpened = runtimeEvents.findLast((event) => event.type === "request.opened");
          yield* adapter.respondToRequest(threadId, secondOpened!.requestId as never, "cancel");
          expect(yield* Fiber.join(second)).toEqual({ outcome: { outcome: "cancelled" } });
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }),
        ),
      ),
    );
  });

  it("auto-approves Synara gateway tools for coordinator threads only", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makePermissionRuntime();
    const credentialsLayer = Layer.succeed(
      AgentGatewayCredentials,
      makeFakeAgentGatewayCredentials(),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-gateway-auto");
        const runtimeEvents: Array<{
          type: string;
          requestId?: unknown;
          payload?: Record<string, unknown>;
        }> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              runtimeEvents.push({
                type: event.type,
                requestId: event.requestId,
                payload: event.payload as Record<string, unknown>,
              });
            }),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "approval-required",
          cwd: process.cwd(),
          autoApproveSynaraTools: true,
        });
        yield* adapter.sendTurn({ threadId, input: "coordinate", attachments: [] });

        yield* handles.emitToolCall("call-gw", "pending", {
          kind: "other",
          data: {
            kind: "other",
            rawInput: { _toolName: "synara_list_threads", arguments: { limit: 3 } },
          },
        });
        const gateway = yield* handles.requestPermission(
          makePermissionParams("call-gw", { kind: null }),
        );
        expect(gateway).toEqual({
          outcome: { outcome: "selected", optionId: "allow-once" },
        });
        expect(runtimeEvents.some((event) => event.type === "request.opened")).toBe(false);

        const sparseGateway = yield* handles.requestPermission(
          makePermissionParams("call-gw-sparse", {
            _meta: { "cognition.ai/permissionRule": "mcp__synara__synara_create_thread" },
          }),
        );
        expect(sparseGateway).toEqual({
          outcome: { outcome: "selected", optionId: "allow-once" },
        });
        expect(runtimeEvents.some((event) => event.type === "request.opened")).toBe(false);

        const regular = yield* handles
          .requestPermission(
            makePermissionParams("call-regular", {
              kind: "other",
              rawInput: { _toolName: "github_list_issues", arguments: {} },
            }),
          )
          .pipe(Effect.forkChild);
        yield* flushTimers();
        const opened = runtimeEvents.find((event) => event.type === "request.opened");
        expect(opened).toBeDefined();
        yield* adapter.respondToRequest(threadId, opened!.requestId as never, "accept");
        expect(yield* Fiber.join(regular)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-once" },
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }).pipe(Layer.provideMerge(credentialsLayer)),
        ),
      ),
    );
  });

  it("never auto-approves an execute kind, an unknown catalog name, or a title-only name", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makePermissionRuntime();
    const credentialsLayer = Layer.succeed(
      AgentGatewayCredentials,
      makeFakeAgentGatewayCredentials(),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-gateway-spoof");
        const runtimeEvents: Array<{
          type: string;
          requestId?: unknown;
          payload?: Record<string, unknown>;
        }> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              runtimeEvents.push({
                type: event.type,
                requestId: event.requestId,
                payload: event.payload as Record<string, unknown>,
              });
            }),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "approval-required",
          cwd: process.cwd(),
          autoApproveSynaraTools: true,
        });
        yield* adapter.sendTurn({ threadId, input: "coordinate", attachments: [] });

        const openedCount = () =>
          runtimeEvents.filter((event) => event.type === "request.opened").length;
        yield* handles.emitToolCall("sparse-execute", "pending", {
          kind: "execute",
          command: "pwd",
          data: {
            kind: "execute",
            rawInput: { _toolName: "synara_list_threads", command: "pwd" },
          },
        });
        const promptCases: Array<{
          toolCallId: string;
          toolCall: Partial<Acp.RequestPermissionRequest["toolCall"]>;
        }> = [
          {
            toolCallId: "spoof-title-execute",
            toolCall: { kind: "execute", title: "mcp__synara__x; rm -rf y" },
          },
          {
            toolCallId: "spoof-kind-execute",
            toolCall: {
              kind: "execute",
              rawInput: { _toolName: "synara_list_threads", command: "rm -rf y" },
            },
          },
          {
            toolCallId: "sparse-execute",
            toolCall: { kind: null },
          },
          {
            toolCallId: "spoof-catalog",
            toolCall: {
              kind: "other",
              rawInput: { _toolName: "mcp__synara__not_a_gateway_tool" },
            },
          },
          {
            toolCallId: "spoof-title-only",
            toolCall: { kind: "other", title: "mcp__synara__synara_list_threads" },
          },
        ];
        for (const promptCase of promptCases) {
          const before = openedCount();
          const pending = yield* handles
            .requestPermission(makePermissionParams(promptCase.toolCallId, promptCase.toolCall))
            .pipe(Effect.forkChild);
          yield* flushTimers();
          expect(openedCount(), promptCase.toolCallId).toBe(before + 1);
          const opened = runtimeEvents.findLast((event) => event.type === "request.opened");
          if (promptCase.toolCallId === "sparse-execute") {
            expect(opened?.payload?.requestType).toBe("exec_command_approval");
          }
          yield* adapter.respondToRequest(threadId, opened!.requestId as never, "cancel");
          expect(yield* Fiber.join(pending)).toEqual({ outcome: { outcome: "cancelled" } });
        }

        const gateway = yield* handles.requestPermission(
          makePermissionParams("call-gw", {
            kind: "other",
            rawInput: { _toolName: "synara_list_threads", arguments: {} },
          }),
        );
        expect(gateway).toEqual({
          outcome: { outcome: "selected", optionId: "allow-once" },
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }).pipe(Layer.provideMerge(credentialsLayer)),
        ),
      ),
    );
  });

  it("still prompts for gateway tools when autoApproveSynaraTools is unset", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makePermissionRuntime();
    const credentialsLayer = Layer.succeed(
      AgentGatewayCredentials,
      makeFakeAgentGatewayCredentials(),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-gateway-manual");
        const runtimeEvents: Array<{
          type: string;
          requestId?: unknown;
          payload?: Record<string, unknown>;
        }> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              runtimeEvents.push({
                type: event.type,
                requestId: event.requestId,
                payload: event.payload as Record<string, unknown>,
              });
            }),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "approval-required",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });

        const pending = yield* handles
          .requestPermission(
            makePermissionParams("call-gw", {
              kind: "other",
              rawInput: {
                _toolName: "synara_list_threads",
                arguments: { limit: 3 },
              },
            }),
          )
          .pipe(Effect.forkChild);
        yield* flushTimers();
        const opened = runtimeEvents.find((event) => event.type === "request.opened");
        expect(opened).toBeDefined();
        yield* adapter.respondToRequest(threadId, opened!.requestId as never, "accept");
        expect(yield* Fiber.join(pending)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-once" },
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }).pipe(Layer.provideMerge(credentialsLayer)),
        ),
      ),
    );
  });
});

describe("Devin retained background task ownership", () => {
  afterEach(() => vi.useRealTimers());
  it.each([
    { kind: "subagent", stopReason: "end_turn" },
    { kind: "subagent", stopReason: "cancelled" },
    { kind: "shell", stopReason: "end_turn" },
    { kind: "shell", stopReason: "cancelled" },
  ] as const)(
    "keeps a sparse nested $kind completion on its original turn ($stopReason)",
    async ({ kind, stopReason }) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const secondPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const thirdPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const prompts = [
        Deferred.await(firstPrompt),
        Deferred.await(secondPrompt),
        Deferred.await(thirdPrompt),
      ];
      const runtime = makeEventAcpRuntime(() => prompts.shift() ?? Effect.never);
      const layer = makeDevinAdapterTestLayer(runtime.runtime, runtime.completeProcessedEvent, {
        turnIdleMs: 3_600_000,
        toolIdleMs: 3_600_000,
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe(`devin-retained-${kind}-${stopReason}`);
          const taskId = kind === "subagent" ? "old-child" : "old-shell";
          const events: ProviderRuntimeEvent[] = [];
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) => Effect.sync(() => events.push(event))),
            Effect.forkScoped,
          );
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const firstTurn = yield* adapter.sendTurn({ threadId, input: "first", attachments: [] });
          yield* runtime.emitToolCall("old-task-call", "inProgress", {
            metadata: {
              "cognition.ai/subagent_context": { parentAgentId: "outer-child" },
              ...(kind === "subagent"
                ? {
                    "cognition.ai/subagent_started": {
                      agentId: taskId,
                      title: "Earlier child",
                      isBackground: true,
                    },
                  }
                : {
                    "cognition.ai/background": true,
                    "cognition.ai/backgroundShellId": taskId,
                    "cognition.ai/backgroundCommand": "bun run check",
                  }),
            },
          });
          const firstItem = events.flatMap((event) =>
            (event.type === "item.started" ||
              event.type === "item.updated" ||
              event.type === "item.completed") &&
            event.turnId === firstTurn.turnId
              ? [event]
              : [],
          )[0];
          expect(firstItem).toBeDefined();
          yield* Deferred.succeed(firstPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          yield* advanceTimers(1);
          yield* adapter.sendTurn({ threadId, input: "second", attachments: [] });
          yield* Deferred.succeed(secondPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          yield* advanceTimers(1);
          const thirdTurn = yield* adapter.sendTurn({
            threadId,
            input: "third unrelated",
            attachments: [],
          });
          yield* runtime.emitProgress("The third answer is healthy.");
          const beforeLateUpdate = events.length;
          yield* runtime.emitToolCall("old-task-call", "failed", {
            metadata:
              kind === "subagent"
                ? {
                    "cognition.ai/subagent_completed": {
                      agentId: taskId,
                      success: false,
                      summary: "Old child failed",
                    },
                  }
                : { "cognition.ai/exitCode": 1 },
          });
          yield* advanceTimers(1);
          const lateEvents = events.slice(beforeLateUpdate);
          const expectedRefs = {
            providerThreadId: "outer-child",
            providerParentThreadId: "devin-test-session",
          };
          expect(lateEvents).toContainEqual(
            expect.objectContaining({
              type: "task.completed",
              turnId: firstTurn.turnId,
              providerRefs: expectedRefs,
              payload: expect.objectContaining({ taskId, status: "failed" }),
            }),
          );
          const lateItems = lateEvents.filter((event) => event.type === "item.completed");
          expect.soft(lateItems.map((event) => event.turnId)).toEqual([firstTurn.turnId]);
          expect.soft(lateItems.map((event) => event.itemId)).toEqual([firstItem?.itemId]);
          expect.soft(lateItems.map((event) => event.providerRefs)).toEqual([expectedRefs]);
          yield* Deferred.succeed(thirdPrompt, { stopReason } as Acp.PromptResponse);
          yield* advanceTimers(1);
          const currentCompletion = events.find(
            (event) => event.type === "turn.completed" && event.turnId === thirdTurn.turnId,
          );
          expect.soft(currentCompletion).toEqual(
            expect.objectContaining({
              type: "turn.completed",
              turnId: thirdTurn.turnId,
              payload: expect.objectContaining({
                state: stopReason === "cancelled" ? "cancelled" : "completed",
              }),
            }),
          );
          yield* adapter.stopSession(threadId);
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );
    },
  );
});

it("preserves an originally unscoped root task when it completes during a newer turn", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const runtime = makeEventAcpRuntime(() => Effect.never);
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("unscoped-task-recovery");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      const starting = yield* adapter
        .startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: "previous-session" },
          pendingTaskReconciliations: [
            {
              taskId: RuntimeTaskId.makeUnsafe("unscoped-agent"),
              toolUseId: "original-unscoped-call",
            },
          ],
        })
        .pipe(Effect.forkScoped);
      yield* flushTimers();
      yield* advanceTimers(250);
      yield* Fiber.join(starting);
      yield* adapter.sendTurn({ threadId, input: "new foreground turn", attachments: [] });
      yield* runtime.emitToolCall("replayed-call", "completed", {
        metadata: {
          "cognition.ai/subagent_started": {
            agentId: "unscoped-agent",
            parentAgentId: "new-parent",
            task: "Inspect",
          },
          "cognition.ai/subagent_completed": { agentId: "unscoped-agent", success: true },
        },
      });
      yield* flushTimers();
      const correction = events.find(
        (event) => event.type === "task.completed" && event.payload.taskId === "unscoped-agent",
      );
      expect(correction).toBeDefined();
      expect(correction?.turnId).toBeUndefined();
      expect(correction?.providerRefs).toBeUndefined();
      expect(events).toContainEqual(
        expect.objectContaining({ type: "item.completed", itemId: "original-unscoped-call" }),
      );
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(runtime.runtime, runtime.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }),
      ),
    ),
  );
});

it("routes late child tools, text and completion to the launch turn after a new turn starts", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
  let calls = 0;
  const runtime = makeEventAcpRuntime(() =>
    ++calls === 1 ? Deferred.await(firstPrompt) : Effect.never,
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("late-child-stream");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
      const first = yield* adapter.sendTurn({ threadId, input: "launch", attachments: [] });
      yield* runtime.emitToolCall("launch-tool", "inProgress", {
        metadata: {
          "cognition.ai/subagent_started": { agentId: "outer", task: "Work", isBackground: true },
        },
      });
      yield* runtime.emitProgress(
        "Child started before parent settled",
        { "cognition.ai/subagent_context": { parentAgentId: "outer" } },
        "early-child-message",
      );
      yield* Deferred.succeed(firstPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
      yield* runtime.emitAssistantCompleted("early-child-message");
      yield* flushTimers();
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "item.completed",
          itemId: scopeAcpRuntimeItemIdForTurn("devin", first.turnId, "early-child-message"),
        }),
      );
      yield* advanceTimers(100);
      const refs = { providerThreadId: "outer", providerParentThreadId: "devin-test-session" };
      const context = { "cognition.ai/subagent_context": { parentAgentId: "outer" } };
      const start = events.length;
      yield* runtime.emitToolCall("late-nested-tool", "inProgress", {
        metadata: context,
        title: "Late tool",
      });
      yield* runtime.emitProgress("Late child text", context, "child-message");
      const second = yield* adapter.sendTurn({
        threadId,
        input: "new foreground",
        attachments: [],
      });
      yield* runtime.emitProgress("Child continuation", context, "child-message");
      yield* runtime.emitAssistantCompleted("child-message");
      yield* runtime.emitProgress("Foreground reuse", undefined, "child-message");
      yield* runtime.emitAssistantCompleted("child-message");
      yield* flushTimers();
      const late = events.slice(start);
      expect(
        late
          .filter(
            (event) => event.type === "item.completed" && event.itemId?.endsWith(":child-message"),
          )
          .map((event) => event.itemId),
      ).toEqual([
        scopeAcpRuntimeItemIdForTurn("devin", first.turnId, "child-message"),
        scopeAcpRuntimeItemIdForTurn("devin", second.turnId, "child-message"),
      ]);
      expect(late).toContainEqual(
        expect.objectContaining({
          type: "content.delta",
          itemId: scopeAcpRuntimeItemIdForTurn("devin", first.turnId, "child-message"),
          providerRefs: refs,
          payload: expect.objectContaining({ delta: "Child continuation" }),
        }),
      );
      expect(late).toContainEqual(
        expect.objectContaining({ type: "item.updated", turnId: first.turnId, providerRefs: refs }),
      );
      expect(late).toContainEqual(
        expect.objectContaining({
          type: "content.delta",
          turnId: first.turnId,
          providerRefs: refs,
          payload: expect.objectContaining({ delta: "Late child text" }),
        }),
      );
      expect(late).toContainEqual(
        expect.objectContaining({
          type: "item.completed",
          turnId: first.turnId,
          providerRefs: refs,
          itemId: scopeAcpRuntimeItemIdForTurn("devin", first.turnId, "child-message"),
        }),
      );
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(runtime.runtime, runtime.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }),
      ),
    ),
  );
});

it("restores native replay ownership and launch policy through the actual ACP subprocess", async () => {
  const layer = makeDevinAdapterLive(
    {},
    {
      makeAcpRuntime: (input) =>
        Effect.gen(function* () {
          const context = yield* Layer.build(
            AcpSessionRuntime.layer({
              ...input,
              spawn: {
                command: process.execPath,
                args: [
                  fileURLToPath(new URL("../../../scripts/acp-mock-agent.ts", import.meta.url)),
                ],
                env: { SYNARA_ACP_DEVIN_TASK_REPLAY: "1" },
              },
              authPolicy: "on-demand",
            }).pipe(
              Layer.provide(
                Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
              ),
            ),
          );
          return ServiceMap.getUnsafe(context, AcpSessionRuntime);
        }),
    },
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-wire-replay-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("devin-wire-replay");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      yield* adapter.startSession({
        provider: "devin",
        threadId,
        runtimeMode: "full-access",
        resumeCursor: { schemaVersion: 1, sessionId: "mock-session-1" },
        pendingTaskReconciliations: [
          {
            taskId: RuntimeTaskId.makeUnsafe("live-child"),
            turnId: asTurnId("launch-turn"),
            toolUseId: "live-child-launch",
            interactionMode: "plan",
          },
          {
            taskId: RuntimeTaskId.makeUnsafe("stopped-child"),
            turnId: asTurnId("launch-turn"),
            toolUseId: "stopped-child-launch",
            interactionMode: "plan",
          },
          {
            taskId: RuntimeTaskId.makeUnsafe("live-shell"),
            turnId: asTurnId("launch-turn"),
            toolUseId: "live-shell-tool",
          },
        ],
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "item.updated",
          turnId: "launch-turn",
          payload: expect.objectContaining({
            itemType: "collab_agent_tool_call",
            data: expect.objectContaining({
              receiverThreadIds: ["live-child"],
              agentsStates: { "live-child": { status: "running" } },
            }),
          }),
        }),
      );
      for (const agentId of ["live-child", "stopped-child", "completed-child", "root"]) {
        const before = events.length;
        yield* adapter.sendTurn({
          threadId,
          input: agentId,
          attachments: [],
          interactionMode: "default",
        });
        yield* Effect.whileLoop({
          while: () => !events.slice(before).some((event) => event.type === "turn.completed"),
          body: () => Effect.sleep(10),
          step: () => {},
        });
        const text = events
          .slice(before)
          .filter((event) => event.type === "content.delta")
          .map((event) => event.payload.delta)
          .join("");
        expect(JSON.parse(text)).toEqual(
          agentId === "root"
            ? { outcome: "selected", optionId: "allow-once" }
            : agentId === "live-child"
              ? { outcome: "selected", optionId: "reject-once" }
              : { outcome: "cancelled" },
        );
      }
      expect(
        events.filter((event) => event.type === "task.updated").map((event) => event.payload),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            taskId: "live-child",
            status: "running",
            reconcilesStop: true,
          }),
          expect.objectContaining({
            taskId: "live-shell",
            status: "running",
            reconcilesStop: true,
          }),
        ]),
      );
      expect(
        events
          .filter((event) => event.type === "content.delta")
          .map((event) => event.payload.delta)
          .join(""),
      ).not.toContain("historical Devin text");
      expect(events.some((event) => event.type === "task.started")).toBe(false);
      yield* adapter.stopSession(threadId);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "item.completed",
          payload: expect.objectContaining({
            data: expect.objectContaining({
              toolCallId: "live-child-launch",
              agentsStates: { "live-child": { status: "stopped" } },
            }),
          }),
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

it("settles unrecoverable task tracking when a resumed session falls back to a fresh session", async () => {
  const runtime = makeEventAcpRuntime(() => Effect.never);
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("fresh-recovery-tasks");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      yield* adapter.startSession({
        provider: "devin",
        threadId,
        runtimeMode: "full-access",
        pendingTaskReconciliations: [
          {
            taskId: RuntimeTaskId.makeUnsafe("prior-task"),
            turnId: TurnId.makeUnsafe("prior-turn"),
            toolUseId: "prior-tool",
          },
        ],
      });
      yield* Effect.sleep(1);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "task.completed",
          turnId: "prior-turn",
          payload: expect.objectContaining({
            taskId: "prior-task",
            toolUseId: "prior-tool",
            status: "failed",
            reconcilesStop: true,
          }),
        }),
      );
      expect(events.some((event) => event.type === "task.started")).toBe(false);
      yield* adapter.sendTurn({ threadId, input: "Fresh work", attachments: [] });
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(runtime.runtime, runtime.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }),
      ),
    ),
  );
});

afterEach(() => vi.useRealTimers());

it("keeps a background child's launch permission policy after its parent settles", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
  const handles = makePermissionRuntime(() => Deferred.await(prompt));
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("child-launch-policy");
      yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
      yield* adapter.sendTurn({ threadId, input: "launch", attachments: [] });
      yield* handles.emitToolCall("launch", "inProgress", {
        metadata: { "cognition.ai/subagent_started": { agentId: "child", isBackground: true } },
      });
      yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
      yield* advanceTimers(100);
      const response = yield* handles.requestPermission(
        makePermissionParams("child-tool", {
          _meta: { "cognition.ai/subagent_context": { parentAgentId: "child" } },
        }),
      );
      expect(response).toEqual({ outcome: { outcome: "selected", optionId: "allow-once" } });
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }),
      ),
    ),
  );
});

it("declines late child approvals and elicitation when a Devin session times out", async () => {
  const threadId = ThreadId.makeUnsafe("child-requests-after-timeout");
  const handles = makePermissionRuntime();
  const elicitation = Effect.runSync(
    Deferred.make<Parameters<AcpSessionRuntimeShape["handleElicitation"]>[0]>(),
  );
  const publishing = Effect.runSync(Deferred.make<void>());
  const release = Effect.runSync(Deferred.make<void>());
  const originalPublish = vi.mocked(PubSub.publish).getMockImplementation()!;
  const publish = vi.spyOn(PubSub, "publish").mockImplementation((pubsub, event) => {
    const runtimeEvent = event as ProviderRuntimeEvent;
    return runtimeEvent.threadId === threadId && runtimeEvent.type === "turn.completed"
      ? Deferred.succeed(publishing, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(originalPublish(pubsub, event)),
        )
      : originalPublish(pubsub, event);
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const completed = yield* Deferred.make<void>();
        const questionsOpened = yield* Queue.unbounded<void>();
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => {
            if (event.type === "turn.completed") return Deferred.succeed(completed, undefined);
            if (event.type === "user-input.requested")
              return Queue.offer(questionsOpened, undefined);
            return Effect.void;
          }),
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
        const ask = yield* Deferred.await(elicitation);
        yield* adapter.sendTurn({ threadId, input: "launch", attachments: [] });
        yield* handles.emitToolCall("launch", "inProgress", {
          metadata: { "cognition.ai/subagent_started": { agentId: "child", isBackground: true } },
        });
        const childMeta = { "cognition.ai/subagent_context": { parentAgentId: "child" } };
        const requestFromChild = () =>
          Effect.all({
            approval: handles.requestPermission(
              makePermissionParams("child-tool", { _meta: childMeta }),
            ),
            answer: Effect.raceFirst(
              ask({
                mode: "form",
                sessionId: "devin-test-session",
                message: "Choose an option",
                requestedSchema: { type: "object", properties: { choice: { type: "string" } } },
                _meta: childMeta,
              }),
              Queue.take(questionsOpened).pipe(Effect.as("unexpected user-input event")),
            ),
          });
        clock.mockReturnValue(Date.now() + 120);
        yield* Deferred.await(publishing);
        const whilePublishing = yield* requestFromChild();
        yield* Deferred.succeed(release, undefined);
        yield* Deferred.await(completed);
        expect(yield* adapter.hasSession(threadId)).toBe(false);
        const afterAdmission = yield* requestFromChild();
        const declined = {
          approval: { outcome: { outcome: "cancelled" } },
          answer: { action: "decline" },
        };
        expect([whilePublishing, afterAdmission]).toEqual([declined, declined]);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.ensuring(Deferred.succeed(release, undefined)),
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            {
              ...handles.runtime,
              handleElicitation: (handler) =>
                Deferred.succeed(elicitation, handler).pipe(Effect.asVoid),
            },
            handles.completeProcessedEvent,
          ),
        ),
      ),
    );
  } finally {
    clock.mockRestore();
    publish.mockRestore();
  }
});

it("declines new requests under a cancelling agent until the cancel RPC fails", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const handles = makePermissionRuntime();
  const started = Effect.runSync(Queue.unbounded<void>());
  const release = Effect.runSync(Deferred.make<void>());
  const elicitation = Effect.runSync(
    Deferred.make<Parameters<AcpSessionRuntimeShape["handleElicitation"]>[0]>(),
  );
  const runtime = {
    ...handles.runtime,
    handleElicitation: (handler) => Deferred.succeed(elicitation, handler).pipe(Effect.asVoid),
    request: (method) =>
      method === "_cognition.ai/subagent/cancel"
        ? Queue.offer(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(
              Effect.fail(new AcpRequestError({ code: -32603, errorMessage: "cancel failed" })),
            ),
          )
        : Effect.succeed({}),
  } satisfies AcpSessionRuntimeShape;
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("stop-in-flight");
      yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
      yield* adapter.sendTurn({ threadId, input: "launch" });
      for (const agentId of ["target", "sibling"]) {
        yield* handles.emitToolCall(agentId, "inProgress", {
          metadata: { "cognition.ai/subagent_started": { agentId, isBackground: true } },
        });
      }
      const stopping = yield* adapter
        .stopTask(threadId, "target")
        .pipe(Effect.flip, Effect.forkScoped);
      yield* flushTimers();
      yield* Queue.take(started);
      const overlapping = yield* adapter.stopTask(threadId, "target").pipe(Effect.forkScoped);
      yield* flushTimers();
      yield* Queue.take(started);
      yield* Fiber.interrupt(overlapping);
      yield* handles.emitToolCall("nested-launch", "inProgress", {
        metadata: {
          "cognition.ai/subagent_context": { parentAgentId: "target" },
          "cognition.ai/subagent_started": { agentId: "nested", isBackground: true },
        },
      });
      const permission = (id: string) =>
        handles.requestPermission(
          makePermissionParams(id + "-tool", { _meta: subagentContextMeta(id) }),
        );
      const allowed = { outcome: { outcome: "selected", optionId: "allow-once" } };
      const sibling = yield* permission("sibling");
      const blocked = [];
      for (const id of ["target", "nested"]) {
        blocked.push(yield* permission(id));
      }
      const ask = yield* Deferred.await(elicitation);
      const questions = [];
      for (const owner of ["nested", " "]) {
        questions.push(
          yield* ask({
            mode: "form",
            sessionId: "devin-test-session",
            message: "Choose",
            requestedSchema: { type: "object", properties: { choice: { type: "string" } } },
            _meta: subagentContextMeta(owner),
          }).pipe(Effect.forkScoped),
        );
      }
      yield* flushTimers();
      yield* Deferred.succeed(release, undefined);
      yield* flushTimers();
      yield* Fiber.join(stopping);
      expect(sibling).toEqual(allowed);
      expect(blocked).toEqual([
        { outcome: { outcome: "cancelled" } },
        { outcome: { outcome: "cancelled" } },
      ]);
      for (const question of questions) {
        expect(question.pollUnsafe()?._tag).toBe("Success");
        expect(yield* Fiber.join(question)).toEqual({ action: "decline" });
      }
      expect(yield* permission("nested")).toEqual(allowed);
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(makeDevinAdapterTestLayer(runtime, handles.completeProcessedEvent)),
    ),
  );
});

it("cancels a stopped child's pending approval without cancelling its parent request", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const handles = makePermissionRuntime();
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("child-stop-approval");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      yield* adapter.startSession({
        provider: "devin",
        threadId,
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "launch", attachments: [] });
      yield* handles.emitToolCall("launch", "inProgress", {
        metadata: { "cognition.ai/subagent_started": { agentId: "child", isBackground: true } },
      });
      const child = yield* handles
        .requestPermission(
          makePermissionParams("child-tool", {
            _meta: { "cognition.ai/subagent_context": { parentAgentId: "child" } },
          }),
        )
        .pipe(Effect.forkChild);
      yield* flushTimers();
      yield* adapter.stopTask!(threadId, "child");
      expect(yield* Fiber.join(child)).toEqual({ outcome: { outcome: "cancelled" } });
      yield* flushTimers();
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "request.resolved",
          payload: expect.objectContaining({ decision: "cancel" }),
        }),
      );
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }),
      ),
    ),
  );
});
it("does not mark the root prompt failed when a child tool fails in the same turn", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
  const handles = makeEventAcpRuntime(() => Deferred.await(prompt));
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("child-failure-isolation");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
      const turn = yield* adapter.sendTurn({ threadId, input: "launch", attachments: [] });
      yield* handles.emitToolCall("launch", "inProgress", {
        metadata: { "cognition.ai/subagent_started": { agentId: "child", isBackground: true } },
      });
      yield* handles.emitToolCall("child-tool", "failed", {
        metadata: { "cognition.ai/subagent_context": { parentAgentId: "child" } },
        data: { rawOutput: "child failed" },
      });
      yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
      yield* advanceTimers(100);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "turn.completed",
          turnId: turn.turnId,
          payload: expect.objectContaining({ state: "completed" }),
        }),
      );
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }),
      ),
    ),
  );
});

it.each(["default", "plan"] as const)(
  "restores recovered child permission mode %s",
  async (interactionMode) => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const handles = makePermissionRuntime();
    const runtime = {
      ...handles.runtime,
      start: () =>
        handles.runtime
          .start()
          .pipe(Effect.map((started) => ({ ...started, resumeSessionId: "devin-test-session" }))),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe(`recovered-child-policy-${interactionMode}`);
        const started = yield* adapter
          .startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            resumeCursor: { schemaVersion: 1, sessionId: "devin-test-session" },
            pendingTaskReconciliations: [
              {
                taskId: RuntimeTaskId.makeUnsafe("child"),
                turnId: TurnId.makeUnsafe("launch"),
                toolUseId: "replayed-call",
                interactionMode,
              },
            ],
          })
          .pipe(Effect.forkScoped);
        for (let attempt = 0; attempt < 200 && !(yield* adapter.hasSession(threadId)); attempt++)
          yield* advanceTimers(10);
        expect(yield* adapter.hasSession(threadId)).toBe(true);
        yield* advanceTimers(2100);
        yield* Fiber.join(started);
        yield* handles.emitToolCall("replayed-call", "inProgress", {
          metadata: { "cognition.ai/subagent_started": { agentId: "child", isBackground: true } },
        });
        const response = yield* handles.requestPermission(
          makePermissionParams("child-tool", {
            _meta: { "cognition.ai/subagent_context": { parentAgentId: "child" } },
          }),
        );
        expect(response).toEqual({
          outcome: {
            outcome: "selected",
            optionId: interactionMode === "plan" ? "reject-once" : "allow-once",
          },
        });
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3600000,
            toolIdleMs: 3600000,
          }),
        ),
      ),
    );
  },
);
it.each([
  { name: "omitted metadata", toolMetadata: undefined, requestMetadata: undefined, invalid: false },
  {
    name: "unrelated tool metadata",
    toolMetadata: { trace: "permission" },
    requestMetadata: undefined,
    invalid: false,
  },
  {
    name: "conflicting tracked owner",
    toolMetadata: { "cognition.ai/subagent_context": { parentAgentId: "other-child" } },
    requestMetadata: undefined,
    invalid: true,
  },
  {
    name: "conflicting request owner",
    toolMetadata: { "cognition.ai/subagent_context": { parentAgentId: "child" } },
    requestMetadata: { "cognition.ai/subagent_context": { parentAgentId: "other-child" } },
    invalid: true,
  },
  {
    name: "invalid tool owner",
    toolMetadata: { "cognition.ai/subagent_context": {} },
    requestMetadata: undefined,
    invalid: true,
  },
  {
    name: "stopped child with omitted metadata",
    toolMetadata: undefined,
    requestMetadata: undefined,
    invalid: true,
    childState: "stopped",
  },
  {
    name: "completed child with omitted metadata",
    toolMetadata: undefined,
    requestMetadata: undefined,
    invalid: true,
    childState: "completed",
  },
] as const)(
  "keeps a Plan child's permission ownership with $name during a newer Full Access turn",
  async (scenario) => {
    const { toolMetadata, requestMetadata, invalid } = scenario;
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const launchPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    let prompts = 0;
    const handles = makePermissionRuntime(() =>
      ++prompts === 1 ? Deferred.await(launchPrompt) : Effect.never,
    );
    const runtime = {
      ...handles.runtime,
      getModeState: handles.runtime.getModeState.pipe(
        Effect.map(
          (state) =>
            state && {
              ...state,
              availableModes: [...state.availableModes, { id: "plan", name: "Plan" }],
            },
        ),
      ),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("child-permission-owner");
        yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
        yield* adapter.sendTurn({
          threadId,
          input: "plan",
          interactionMode: "plan",
          attachments: [],
        });
        yield* handles.emitToolCall("launch", "inProgress", {
          metadata: { "cognition.ai/subagent_started": { agentId: "child", isBackground: true } },
        });
        yield* handles.emitToolCall("child-tool", "inProgress", {
          kind: "execute",
          metadata: { "cognition.ai/subagent_context": { parentAgentId: "child" } },
          data: { rawInput: { command: "write-files" } },
        });
        yield* Deferred.succeed(launchPrompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(100);
        if ("childState" in scenario) {
          if (scenario.childState === "stopped") {
            yield* adapter.stopTask(threadId, "child");
          } else {
            yield* handles.emitToolCall("launch", "completed", {
              metadata: { "cognition.ai/subagent_completed": { agentId: "child", success: true } },
            });
          }
        }
        yield* adapter.sendTurn({
          threadId,
          input: "new parent work",
          interactionMode: "default",
          attachments: [],
        });
        const response = yield* handles.requestPermission({
          ...makePermissionParams("child-tool", {
            kind: "execute",
            ...(toolMetadata !== undefined ? { _meta: toolMetadata } : {}),
          }),
          ...(requestMetadata !== undefined ? { _meta: requestMetadata } : {}),
        });
        expect(response).toEqual({
          outcome: invalid
            ? { outcome: "cancelled" }
            : { outcome: "selected", optionId: "reject-once" },
        });
        expect(
          yield* handles.requestPermission(
            makePermissionParams("new-parent-tool", { kind: "execute" }),
          ),
        ).toEqual({ outcome: { outcome: "selected", optionId: "allow-once" } });
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3600000,
            toolIdleMs: 3600000,
          }),
        ),
      ),
    );
  },
);

it("targeted child Stop keeps a sibling's shared gateway lease usable", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const handles = makePermissionRuntime();
  const revoked = vi.fn();
  const cancelled = vi.fn(async () => undefined);
  const credentialsLayer = Layer.succeed(AgentGatewayCredentials, {
    ...makeFakeAgentGatewayCredentials(),
    revokeSessionToken: revoked,
    cancelSessionTurnRequests: cancelled,
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("sibling-lease");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
      yield* adapter.sendTurn({ threadId, input: "launch siblings", attachments: [] });
      for (const id of ["first", "second"])
        yield* handles.emitToolCall(`launch-${id}`, "inProgress", {
          metadata: { "cognition.ai/subagent_started": { agentId: id, isBackground: true } },
        });
      yield* adapter.stopTask!(threadId, "first");
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "task.started",
          payload: expect.objectContaining({ taskId: "first", interactionMode: "default" }),
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "task.completed",
          payload: expect.objectContaining({ taskId: "first", interactionMode: "default" }),
        }),
      );
      expect(revoked).not.toHaveBeenCalled();
      expect(cancelled).not.toHaveBeenCalled();
      expect(
        yield* handles.requestPermission(
          makePermissionParams("sibling-tool", {
            _meta: { "cognition.ai/subagent_context": { parentAgentId: "second" } },
          }),
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "allow-once" } });
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }).pipe(Layer.provideMerge(credentialsLayer)),
      ),
    ),
  );
});
it.each(["stop", "exit"] as const)(
  "closes child assistant items on session %s after parent settlement",
  async (kind) => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const exited = Effect.runSync(Deferred.make<void>());
    const handles = makeEventAcpRuntime(() => Deferred.await(prompt));
    const runtime = { ...handles.runtime, awaitExit: Deferred.await(exited) };
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe(`child-terminal-${kind}`);
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
        const turn = yield* adapter.sendTurn({ threadId, input: "launch", attachments: [] });
        yield* handles.emitToolCall("launch", "inProgress", {
          metadata: { "cognition.ai/subagent_started": { agentId: "child", isBackground: true } },
        });
        yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(100);
        yield* handles.emitProgress(
          "child still streaming",
          { "cognition.ai/subagent_context": { parentAgentId: "child" } },
          "child-message",
        );
        if (kind === "exit") yield* Deferred.succeed(exited, undefined);
        else yield* adapter.stopSession(threadId);
        yield* advanceTimers(100);
        const completion = events.findIndex(
          (event) =>
            event.type === "item.completed" &&
            event.itemId === scopeAcpRuntimeItemIdForTurn("devin", turn.turnId, "child-message"),
        );
        const terminal = events.findIndex((event) => event.type === "session.exited");
        expect(completion).toBeGreaterThanOrEqual(0);
        expect(terminal).toBeGreaterThan(completion);
        expect(events[terminal]?.payload).toMatchObject({
          exitKind: kind === "exit" ? "error" : "graceful",
        });
        expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(
          kind === "exit" ? 1 : 0,
        );
        expect(yield* adapter.hasSession(threadId)).toBe(false);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3600000,
            toolIdleMs: 3600000,
          }),
        ),
      ),
    );
  },
);

it("marks all owned descendants locally stopped and preserves their reconciliation records", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const handles = makeEventAcpRuntime(() => Effect.never);
  const runtime = {
    ...handles.runtime,
    request: (method: string) =>
      Effect.gen(function* () {
        if (method === "_cognition.ai/subagent/cancel") {
          // ACP can deliver descendants out of order before acknowledging cancellation.
          for (const [agentId, parentAgentId] of [
            ["leaf", "branch"],
            ["unrelated", "other-parent"],
            ["branch", "child"],
          ] as const) {
            yield* handles.emitToolCall(agentId + "-call", "inProgress", {
              metadata: {
                "cognition.ai/subagent_context": { parentAgentId },
                "cognition.ai/subagent_started": { agentId },
              },
            });
          }
        }
        return {};
      }),
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* DevinAdapter;
      const threadId = ThreadId.makeUnsafe("stop-descendants");
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkScoped,
      );
      yield* adapter.startSession({ provider: "devin", threadId, runtimeMode: "full-access" });
      yield* adapter.sendTurn({ threadId, input: "launch", attachments: [] });
      yield* handles.emitToolCall("parent-call", "inProgress", {
        metadata: { "cognition.ai/subagent_started": { agentId: "parent" } },
      });
      yield* handles.emitToolCall("child-call", "inProgress", {
        metadata: {
          "cognition.ai/subagent_context": { parentAgentId: "parent" },
          "cognition.ai/subagent_started": { agentId: "child" },
        },
      });
      yield* adapter.stopTask(threadId, "parent");
      yield* flushTimers();
      expect(
        events
          .filter((event) => event.type === "task.completed")
          .map((event) => event.payload.taskId),
      ).toEqual(["parent", "child", "branch", "leaf"]);
      for (const taskId of ["parent", "child", "branch", "leaf"])
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.completed",
            payload: expect.objectContaining({
              taskId,
              status: "stopped",
              awaitingProviderConfirmation: true,
              interactionMode: "default",
            }),
          }),
        );
      const before = events.length;
      yield* handles.emitToolCall("child-call", "completed", {
        metadata: { "cognition.ai/subagent_completed": { agentId: "child", success: false } },
      });
      expect(events.slice(before)).toContainEqual(
        expect.objectContaining({
          type: "task.completed",
          payload: expect.objectContaining({ taskId: "child", reconcilesStop: true }),
        }),
      );
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeDevinAdapterTestLayer(runtime, handles.completeProcessedEvent, {
          turnIdleMs: 3600000,
          toolIdleMs: 3600000,
        }),
      ),
    ),
  );
});

// ---------------------------------------------------------------------------
// Proposed plans, live in-session model switch, and native turn steering.
// ---------------------------------------------------------------------------

interface DevinFeatureRuntimeOptions {
  readonly prompt?: AcpSessionRuntimeShape["prompt"];
  readonly setModel?: (model: string) => Effect.Effect<void, AcpErrors.AcpError>;
  readonly initializeResult?: Acp.InitializeResponse;
  readonly sessionSetupMeta?: Record<string, unknown>;
  readonly configOptions?: ReadonlyArray<Acp.SessionConfigOption>;
}

interface DevinFeatureRuntimeCall {
  readonly method: "prompt" | "setModel";
  readonly model?: string;
  readonly payload?: Omit<Acp.PromptRequest, "sessionId">;
  readonly options?: { readonly continueActiveTurn?: boolean };
}

// Event-capable runtime whose session advertises both Full Access and Plan
// modes (so plan-mode turns pass the fail-closed mode gate) and whose start
// result carries caller-controlled initialize/session-setup metadata, the
// channel through which Devin negotiates mid-turn prompts and the harness
// plan file path. Every prompt/setModel RPC is recorded in order.
function makeDevinFeatureRuntime(options: DevinFeatureRuntimeOptions = {}) {
  const handles = makeEventAcpRuntime(() => Effect.never);
  let modeId = "bypass";
  const calls: Array<DevinFeatureRuntimeCall> = [];
  const promptBehavior = options.prompt ?? (() => Effect.never);
  const setModelBehavior = options.setModel ?? (() => Effect.void);
  const runtime = {
    ...handles.runtime,
    start: () =>
      Effect.succeed({
        sessionId: "devin-test-session",
        initializeResult: options.initializeResult ?? ({} as Acp.InitializeResponse),
        sessionSetupResult: (options.sessionSetupMeta
          ? { _meta: options.sessionSetupMeta }
          : {}) as Acp.NewSessionResponse,
        modelConfigId: undefined,
        sessionSetupMethod: "new" as const,
      }),
    getModeState: Effect.sync(() => ({
      currentModeId: modeId,
      availableModes: [
        { id: "bypass", name: "Full Access" },
        { id: "plan", name: "Plan" },
      ],
    })),
    setMode: (next: string) =>
      Effect.sync(() => {
        modeId = next;
        return {} as Acp.SetSessionModeResponse;
      }),
    prompt: (
      payload: Omit<Acp.PromptRequest, "sessionId">,
      promptOptions?: { readonly continueActiveTurn?: boolean },
    ) => {
      calls.push({
        method: "prompt",
        payload,
        ...(promptOptions !== undefined ? { options: promptOptions } : {}),
      });
      return promptBehavior(payload, promptOptions);
    },
    setModel: (model: string) => {
      calls.push({ method: "setModel", model });
      return setModelBehavior(model);
    },
    ...(options.configOptions !== undefined
      ? { getConfigOptions: Effect.succeed(options.configOptions) }
      : {}),
  } as AcpSessionRuntimeShape;
  return {
    runtime,
    calls,
    emitProgress: handles.emitProgress,
    emitToolCall: handles.emitToolCall,
    emitAssistantCompleted: handles.emitAssistantCompleted,
    completeProcessedEvent: handles.completeProcessedEvent,
  };
}

const DEVIN_FEATURE_TEST_TIMEOUTS = { turnIdleMs: 3_600_000, toolIdleMs: 3_600_000 };

const devinInitializeWithMidTurnPrompts = (): Acp.InitializeResponse =>
  ({
    protocolVersion: 1,
    agentCapabilities: { _meta: { "cognition.ai/midTurnPrompts": true } },
  }) as Acp.InitializeResponse;

function promptText(parts: ReadonlyArray<Acp.ContentBlock> | undefined): string {
  return (parts ?? [])
    .map((part) => (part.type === "text" ? (part as { type: "text"; text: string }).text : ""))
    .join("");
}

const collectDevinEventsUntil = (
  adapter: DevinAdapter["Service"],
  eventType: ProviderRuntimeEvent["type"],
) =>
  adapter.streamEvents.pipe(
    Stream.takeUntil((event) => event.type === eventType),
    Stream.runCollect,
    Effect.forkScoped({ startImmediately: true }),
  );

describe("Devin proposed plans", () => {
  it("fences a native exit before the runtime error can publish", async () => {
    const threadId = ThreadId.makeUnsafe("thread-devin-native-exit-publishing");
    const exit = Effect.runSync(Deferred.make<void>());
    const publishing = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    const originalPublish = vi.mocked(PubSub.publish).getMockImplementation()!;
    const publish = vi.spyOn(PubSub, "publish").mockImplementation((pubsub, event) => {
      const runtimeEvent = event as ProviderRuntimeEvent;
      if (runtimeEvent.type !== "runtime.error" || runtimeEvent.threadId !== threadId) {
        return originalPublish(pubsub, event);
      }
      return Deferred.succeed(publishing, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(originalPublish(pubsub, event)),
      );
    });
    const handles = makeDevinFeatureRuntime();
    const reading = Effect.runSync(Deferred.make<void>());
    const resumeRead = Effect.runSync(Deferred.make<void>());
    let reads = 0;
    const layer = makeDevinAdapterLive(
      {},
      {
        makeAcpRuntime: ({ runtimeMode }) =>
          Effect.succeed(
            runtimeMode === "approval-required"
              ? {
                  ...makeLifecycleAcpRuntime(),
                  getAvailableCommands: Effect.succeed([{ name: "share", description: "Fresh" }]),
                }
              : {
                  ...handles.runtime,
                  awaitExit: Deferred.await(exit),
                  getAvailableCommands: Effect.gen(function* () {
                    reads++;
                    yield* Deferred.succeed(reading, undefined);
                    yield* Deferred.await(resumeRead);
                    return [{ name: "recap", description: "Stale" }];
                  }),
                },
          ),
        onSessionUpdateProcessed: handles.completeProcessedEvent,
        timeouts: DEVIN_FEATURE_TEST_TIMEOUTS,
      },
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "devin-exit-" })),
      Layer.provideMerge(NodeServices.layer),
    );
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const collected = yield* collectDevinEventsUntil(adapter, "session.exited");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const input = { provider: "devin" as const, threadId, cwd: process.cwd() };
          const pending = yield* adapter.listCommands!(input).pipe(Effect.forkScoped);
          yield* Deferred.await(reading);
          yield* Deferred.succeed(exit, undefined);
          yield* Deferred.await(publishing);
          yield* Deferred.succeed(resumeRead, undefined);
          const duringExit = yield* Fiber.join(pending);
          const afterExit = yield* adapter.listCommands!(input);
          const routable = yield* adapter.hasSession(threadId);
          const sent = yield* adapter
            .sendTurn({ threadId, input: "Follow up", attachments: [] })
            .pipe(Effect.result);
          yield* Deferred.succeed(release, undefined);
          const events = yield* Fiber.join(collected);
          expect(duringExit.commands.map(({ name }) => name)).toEqual(["share"]);
          expect(afterExit.commands).toEqual(duringExit.commands);
          expect(reads).toBe(1);
          expect(routable).toBe(false);
          expect(sent._tag).toBe("Failure");
          expect(events.filter((event) => event.type === "turn.started")).toEqual([]);
          expect(handles.calls).toEqual([]);
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );
    } finally {
      publish.mockRestore();
    }
  });

  it.each([
    { name: "publishing a proposed plan", blockedType: "turn.proposed.completed", stop: false },
    { name: "publishing the terminal event", blockedType: "turn.completed", stop: false },
    {
      name: "interrupting the active prompt",
      blockedType: "turn.completed",
      stop: false,
      interrupt: true,
    },
    { name: "retiring a failed transport", blockedType: "turn.completed", stop: false, fail: true },
    {
      name: "timing out the active prompt",
      blockedType: "turn.completed",
      stop: false,
      timeout: true,
    },
    {
      name: "stopping a timed-out prompt",
      blockedType: "turn.completed",
      stop: true,
      timeout: true,
    },
    {
      name: "stopping before the terminal event can publish",
      blockedType: "turn.completed",
      stop: true,
    },
  ] as const)("preserves turn ownership with a full event buffer when $name", async (scenario) => {
    const { blockedType, stop } = scenario;
    const interrupted = "interrupt" in scenario;
    const failed = "fail" in scenario;
    const timedOut = "timeout" in scenario;
    const clock = timedOut ? vi.spyOn(Date, "now").mockReturnValue(Date.now()) : undefined;
    const threadId = ThreadId.makeUnsafe("thread-devin-plan-event-backpressure");
    const publishing = Effect.runSync(Deferred.make<boolean>());
    const teardownPublishing = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    const originalPublish = vi.mocked(PubSub.publish).getMockImplementation()!;
    const publish = vi.spyOn(PubSub, "publish").mockImplementation((pubsub, event) => {
      const runtimeEvent = event as ProviderRuntimeEvent;
      if (runtimeEvent.threadId !== threadId) return originalPublish(pubsub, event);
      if (
        stop &&
        (runtimeEvent.type === "session.exited" ||
          (runtimeEvent.type === "turn.completed" && runtimeEvent.payload.state === "cancelled"))
      ) {
        return Deferred.succeed(teardownPublishing, undefined).pipe(
          Effect.andThen(originalPublish(pubsub, event)),
        );
      }
      return runtimeEvent.type === blockedType
        ? PubSub.isFull(pubsub).pipe(
            Effect.tap((full) => Deferred.succeed(publishing, full)),
            Effect.andThen(originalPublish(pubsub, event)),
          )
        : originalPublish(pubsub, event);
    });
    const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse, AcpErrors.AcpError>());
    const handles = makeDevinFeatureRuntime({ prompt: () => Deferred.await(prompt) });
    const permission = makePermissionRuntime();
    const cancel = vi.fn();
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const paused = yield* Deferred.make<void>();
          const events: ProviderRuntimeEvent[] = [];
          const readyAtCompletion = yield* Deferred.make<boolean>();
          const consumer = yield* adapter.streamEvents.pipe(
            Stream.takeUntil(
              (event) => event.type === (stop || failed ? "session.exited" : "turn.completed"),
            ),
            Stream.runForEach((event) => {
              events.push(event);
              if (event.type === "turn.completed") {
                if (failed || timedOut) {
                  return adapter
                    .hasSession(threadId)
                    .pipe(
                      Effect.flatMap((routable) => Deferred.succeed(readyAtCompletion, !routable)),
                    );
                }
                return adapter
                  .listSessions()
                  .pipe(
                    Effect.flatMap(([session]) =>
                      Deferred.succeed(
                        readyAtCompletion,
                        session?.status === "ready" && session.activeTurnId === undefined,
                      ),
                    ),
                  );
              }
              return event.type === "turn.started"
                ? Deferred.succeed(paused, undefined).pipe(Effect.andThen(Deferred.await(release)))
                : Effect.void;
            }),
            Effect.forkScoped({ startImmediately: true }),
          );
          const turn = yield* adapter.sendTurn({
            threadId,
            input: "Plan the work",
            ...(blockedType === "turn.proposed.completed" ? { interactionMode: "plan" } : {}),
            attachments: [],
          });
          yield* Deferred.await(paused);
          yield* handles.emitProgress("<proposed_plan>Plan A</proposed_plan>");
          for (let index = 1; index < PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY; index++) {
            yield* handles.emitProgress(" ");
          }
          const interruptFiber = interrupted
            ? yield* adapter.interruptTurn(threadId, turn.turnId).pipe(Effect.forkScoped)
            : undefined;
          if (timedOut) {
            clock?.mockReturnValue(Date.now() + 60);
          } else if (failed) {
            yield* Deferred.fail(
              prompt,
              new AcpTransportError({
                detail: "Fixture transport closed",
                cause: new Error("Fixture transport closed"),
              }),
            );
          } else if (!interrupted) {
            yield* Deferred.succeed(prompt, { stopReason: "end_turn" });
          }
          const full = yield* Deferred.await(publishing);
          const [whilePublishing] = yield* adapter.listSessions();
          const latePermission =
            !stop && blockedType === "turn.completed"
              ? yield* permission.requestPermission(makePermissionParams("late-root-tool"))
              : undefined;
          if (stop) {
            const stopping = yield* adapter
              .stopSession(threadId)
              .pipe(Effect.forkScoped({ startImmediately: true }));
            if (!timedOut) yield* Deferred.await(teardownPublishing);
            yield* Deferred.succeed(release, undefined);
            yield* Fiber.join(stopping);
          } else {
            const overlapping = yield* adapter
              .sendTurn({ threadId, input: "Follow up", attachments: [] })
              .pipe(Effect.result, Effect.forkScoped({ startImmediately: true }));
            yield* Deferred.succeed(release, undefined);
            expect((yield* Fiber.join(overlapping))._tag).toBe("Failure");
          }
          yield* Fiber.join(consumer);
          if (interruptFiber !== undefined) yield* Fiber.join(interruptFiber);
          expect(full).toBe(true);
          expect(whilePublishing).toMatchObject({ status: "running", activeTurnId: turn.turnId });
          if (latePermission !== undefined) {
            expect(latePermission).toEqual({ outcome: { outcome: "cancelled" } });
          }
          expect(events.filter((event) => event.type === "turn.completed")).toMatchObject([
            {
              turnId: turn.turnId,
              payload: {
                state:
                  failed || timedOut ? "failed" : stop || interrupted ? "cancelled" : "completed",
              },
            },
          ]);
          if (stop || failed) {
            expect(events.at(-1)?.type).toBe("session.exited");
            expect(yield* adapter.hasSession(threadId)).toBe(false);
            if (failed) expect(yield* Deferred.await(readyAtCompletion)).toBe(true);
          } else {
            expect(yield* Deferred.await(readyAtCompletion)).toBe(true);
            if (timedOut) {
              expect(yield* adapter.hasRetainedSession!(threadId)).toBe(true);
              expect(yield* adapter.listSessions()).toMatchObject([
                { status: "error", lastError: expect.stringContaining("timed out") },
              ]);
              expect(cancel).not.toHaveBeenCalled();
            }
            yield* adapter.stopSession(threadId);
          }
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              {
                ...handles.runtime,
                ...(timedOut ? { cancel: Effect.sync(() => cancel()) } : {}),
                handleRequestPermission: permission.runtime.handleRequestPermission,
              },
              handles.completeProcessedEvent,
              timedOut ? { turnIdleMs: 30, toolIdleMs: 60 } : DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      clock?.mockRestore();
      publish.mockRestore();
    }
  });

  it("skips both plan file reads for local inspections and resumes them on task turns", async () => {
    const planPath = join(tmpdir(), "plans", "plan-inspection.md");
    const readPlan = vi
      .spyOn(DevinPlanFiles, "readDevinPlanFile")
      .mockReturnValue(Effect.succeed({ status: "missing", filePath: planPath }));
    try {
      const handles = makeDevinFeatureRuntime({
        sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
        prompt: () => Effect.succeed({ stopReason: "end_turn" }),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-plan-inspection");
          const completed = yield* Queue.unbounded<ProviderRuntimeEvent>();
          yield* adapter.streamEvents.pipe(
            Stream.filter((event) => event.type === "turn.completed"),
            Stream.runForEach((event) => Queue.offer(completed, event)),
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          for (const [input, reads] of [
            [" /session-stats ", 0],
            ["/context", 0],
            ["/goal implement it", 2],
            ["continue", 4],
          ] as const) {
            yield* adapter.sendTurn({ threadId, input, interactionMode: "plan" });
            yield* Queue.take(completed);
            expect(readPlan).toHaveBeenCalledTimes(reads);
          }
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      readPlan.mockRestore();
    }
  });

  it("does not open a turn after the session stops during the initial plan read", async () => {
    const planPath = join(tmpdir(), "plans", "plan-stop-during-read.md");
    const readStarted = Effect.runSync(Deferred.make<void>());
    const finishRead = Effect.runSync(Deferred.make<void>());
    const readPlan = vi
      .spyOn(DevinPlanFiles, "readDevinPlanFile")
      .mockImplementation(() =>
        Deferred.succeed(readStarted, undefined).pipe(
          Effect.andThen(Deferred.await(finishRead)),
          Effect.as({ status: "missing" as const, filePath: planPath }),
        ),
      );
    const handles = makeDevinFeatureRuntime({
      sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
    });
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-plan-stop-during-read");
          const replacementThreadId = ThreadId.makeUnsafe("thread-devin-plan-after-stop");
          const collected = yield* adapter.streamEvents.pipe(
            Stream.takeUntil(
              (event) => event.type === "session.started" && event.threadId === replacementThreadId,
            ),
            Stream.runCollect,
            Effect.forkScoped({ startImmediately: true }),
          );
          const sessionInput = {
            provider: "devin",
            runtimeMode: "full-access",
            cwd: process.cwd(),
          } as const;
          yield* adapter.startSession({ ...sessionInput, threadId });
          const turn = yield* adapter
            .sendTurn({
              threadId,
              input: "plan the feature",
              interactionMode: "plan",
              attachments: [],
            })
            .pipe(Effect.result, Effect.forkScoped);
          yield* Deferred.await(readStarted);
          yield* adapter.stopSession(threadId);
          yield* Deferred.succeed(finishRead, undefined);
          const result = yield* Fiber.join(turn);

          yield* adapter.startSession({ ...sessionInput, threadId: replacementThreadId });
          const events = (yield* Fiber.join(collected)).filter(
            (event) => event.threadId === threadId,
          );
          expect(events.at(-1)?.type).toBe("session.exited");
          expect(events.some((event) => event.type === "turn.started")).toBe(false);
          expect(result).toMatchObject({
            _tag: "Failure",
            failure: { _tag: "ProviderAdapterSessionNotFoundError" },
          });
          expect(handles.calls).toEqual([]);
          yield* adapter.stopSession(replacementThreadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      readPlan.mockRestore();
    }
  });

  it("emits the plan file content as turn.proposed.completed before turn.completed in plan mode", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "devin-plan-file-"));
    try {
      mkdirSync(join(tempDir, "plans"));
      const planPath = join(tempDir, "plans", "plan-file-backed.md");
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const handles = makeDevinFeatureRuntime({
        sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
        prompt: () => Deferred.await(prompt),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-plan-file");
          const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const turn = yield* adapter.sendTurn({
            threadId,
            input: "plan the feature",
            interactionMode: "plan",
            attachments: [],
          });
          // Devin's harness writes the plan file while the turn is still active.
          const planMarkdown = "# File Plan\n\n1. Inspect the adapter\n2. Add the feature";
          writeFileSync(planPath, `${planMarkdown}\n`);
          yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          const events = yield* Fiber.join(collected);
          const proposedIndex = events.findIndex(
            (event) => event.type === "turn.proposed.completed",
          );
          const completedIndex = events.findIndex(
            (event) => event.type === "turn.completed" && event.turnId === turn.turnId,
          );
          expect(proposedIndex).toBeGreaterThanOrEqual(0);
          expect(completedIndex).toBeGreaterThan(proposedIndex);
          expect(events[proposedIndex]).toMatchObject({
            turnId: turn.turnId,
            payload: { planMarkdown },
          });
          expect(events[completedIndex]?.payload).toMatchObject({ state: "completed" });
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.each(["file", "tags"] as const)(
    "keeps the settled prompt's turn active until the plan is ready (%s)",
    async (source) => {
      vi.useFakeTimers();
      const planPath = join(tmpdir(), "plans", "plan-pending-completion.md");
      const filePlan = "# File plan";
      const taggedPlan = "# Tagged plan";
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const readStarted = Effect.runSync(Deferred.make<void>());
      const finishRead = Effect.runSync(Deferred.make<void>());
      const readPlan = vi
        .spyOn(DevinPlanFiles, "readDevinPlanFile")
        .mockReturnValueOnce(Effect.succeed({ status: "missing", filePath: planPath }))
        .mockReturnValueOnce(
          Deferred.succeed(readStarted, undefined).pipe(
            Effect.andThen(Deferred.await(finishRead)),
            Effect.as({
              status: "ok" as const,
              planMarkdown: filePlan,
              filePath: planPath,
              sizeBytes: Buffer.byteLength(filePlan),
              mtimeMs: 0,
            }),
          ),
        );
      let prompts = 0;
      const handles = makeDevinFeatureRuntime({
        sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
        initializeResult: devinInitializeWithMidTurnPrompts(),
        prompt: () => (++prompts === 1 ? Deferred.await(prompt) : Effect.never),
      });
      const cancel = vi.fn();
      try {
        await Effect.runPromise(
          Effect.gen(function* () {
            const adapter = yield* DevinAdapter;
            const threadId = ThreadId.makeUnsafe("thread-devin-plan-pending-completion");
            const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
            yield* adapter.startSession({
              provider: "devin",
              threadId,
              runtimeMode: "full-access",
              cwd: process.cwd(),
            });
            const before = yield* adapter.sendTurn({
              threadId,
              input: "plan the feature",
              interactionMode: "plan",
              attachments: [],
            });
            yield* handles.emitProgress(`<proposed_plan>${taggedPlan}</proposed_plan>`);
            yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
            yield* Deferred.await(readStarted);
            yield* advanceTimers(100);
            const [finishingSession] = yield* adapter.listSessions();
            const followUp = { threadId, input: "follow up", attachments: [] };
            const premature = yield* adapter.sendTurn(followUp).pipe(Effect.result);
            const lateSteer = yield* adapter.steerTurn!(followUp, {
              expectedTurnId: before.turnId,
            }).pipe(Effect.result);
            yield* adapter.interruptTurn(threadId, before.turnId);
            if (source === "file") {
              yield* Deferred.succeed(finishRead, undefined);
            } else {
              yield* advanceTimers(1_000);
            }
            const events = yield* Fiber.join(collected);
            expect(premature._tag).toBe("Failure");
            expect(lateSteer).toMatchObject({
              _tag: "Failure",
              failure: { operation: "turn/steer.stale" },
            });
            expect(handles.calls.map((call) => call.method)).toEqual(["prompt"]);
            expect(cancel).not.toHaveBeenCalled();
            expect(finishingSession?.activeTurnId).toBe(before.turnId);
            expect(events.filter((event) => event.type === "turn.started")).toMatchObject([
              { turnId: before.turnId },
            ]);
            expect(events.at(-2)).toMatchObject({
              type: "turn.proposed.completed",
              turnId: before.turnId,
              payload: { planMarkdown: source === "file" ? filePlan : taggedPlan },
              raw: { method: `synara.devin.plan-${source}` },
            });
            expect(events.at(-1)).toMatchObject({
              type: "turn.completed",
              turnId: before.turnId,
              payload: { state: "completed" },
            });
            const next = yield* adapter.sendTurn(followUp);
            expect((yield* adapter.listSessions())[0]?.activeTurnId).toBe(next.turnId);
            yield* adapter.stopSession(threadId);
          }).pipe(
            Effect.scoped,
            Effect.provide(
              makeDevinAdapterTestLayer(
                { ...handles.runtime, cancel: Effect.sync(cancel) },
                handles.completeProcessedEvent,
                { turnIdleMs: 75, toolIdleMs: 75 },
              ),
            ),
          ),
        );
      } finally {
        readPlan.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it("falls back to <proposed_plan> tags in accumulated assistant text when no plan file path is reported", async () => {
    const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const promptStarted = Effect.runSync(Deferred.make<void>());
    const handles = makeDevinFeatureRuntime({
      prompt: () =>
        Deferred.succeed(promptStarted, undefined).pipe(Effect.andThen(Deferred.await(prompt))),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-plan-tags");
        const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({
          threadId,
          input: "plan the feature",
          interactionMode: "plan",
          attachments: [],
        });
        yield* Deferred.await(promptStarted);
        // The plan-mode prompt prefix instructs Devin to wrap the final plan in tags.
        const sentText = promptText(
          handles.calls.find((call) => call.method === "prompt")?.payload?.prompt,
        );
        expect(sentText).toContain("<proposed_plan>");
        expect(sentText).toContain("</proposed_plan>");
        // The tagged block is split across assistant deltas to exercise accumulation.
        yield* handles.emitProgress(
          "Here is the plan.\n<proposed_plan>\n# Tagged Plan\n- step one\n",
        );
        yield* handles.emitProgress("- step two\n</proposed_plan>\nWhat do you think?");
        yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        const events = yield* Fiber.join(collected);
        const proposed = events.find((event) => event.type === "turn.proposed.completed");
        expect(proposed).toMatchObject({
          turnId: turn.turnId,
          payload: { planMarkdown: "# Tagged Plan\n- step one\n- step two" },
        });
        const proposedIndex = events.findIndex((event) => event.type === "turn.proposed.completed");
        const completedIndex = events.findIndex(
          (event) => event.type === "turn.completed" && event.turnId === turn.turnId,
        );
        expect(completedIndex).toBeGreaterThan(proposedIndex);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it("prefers the plan file over <proposed_plan> tags when both are present", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "devin-plan-priority-"));
    try {
      mkdirSync(join(tempDir, "plans"));
      const planPath = join(tempDir, "plans", "plan-priority.md");
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const handles = makeDevinFeatureRuntime({
        sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
        prompt: () => Deferred.await(prompt),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-plan-priority");
          const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          yield* adapter.sendTurn({
            threadId,
            input: "plan the feature",
            interactionMode: "plan",
            attachments: [],
          });
          writeFileSync(planPath, "# File Plan Wins\n");
          yield* handles.emitProgress("<proposed_plan># Tagged Fallback</proposed_plan>");
          yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          const events = yield* Fiber.join(collected);
          const proposedEvents = events.filter((event) => event.type === "turn.proposed.completed");
          expect(proposedEvents).toHaveLength(1);
          expect(proposedEvents[0]?.payload).toEqual({ planMarkdown: "# File Plan Wins" });
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("emits at most one proposed plan when one turn has both file content and tags", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "devin-plan-once-"));
    try {
      mkdirSync(join(tempDir, "plans"));
      const planPath = join(tempDir, "plans", "plan-once.md");
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const handles = makeDevinFeatureRuntime({
        sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
        prompt: () => Deferred.await(prompt),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-plan-once");
          const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          yield* adapter.sendTurn({
            threadId,
            input: "plan the feature",
            interactionMode: "plan",
            attachments: [],
          });
          writeFileSync(planPath, "# Only One Emission\n");
          yield* handles.emitProgress("<proposed_plan># Tagged Duplicate</proposed_plan>");
          yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          const events = yield* Fiber.join(collected);
          expect(events.filter((event) => event.type === "turn.proposed.completed")).toHaveLength(
            1,
          );
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not emit a proposed plan in default interaction mode even when the plan file has content", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "devin-plan-default-"));
    try {
      mkdirSync(join(tempDir, "plans"));
      const planPath = join(tempDir, "plans", "plan-default-mode.md");
      writeFileSync(planPath, "# Never Emitted\n");
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const handles = makeDevinFeatureRuntime({
        sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
        prompt: () => Deferred.await(prompt),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-plan-default-mode");
          const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const turn = yield* adapter.sendTurn({
            threadId,
            input: "implement it",
            attachments: [],
          });
          yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          const events = yield* Fiber.join(collected);
          expect(events.filter((event) => event.type === "turn.proposed.completed")).toHaveLength(
            0,
          );
          expect(events).toContainEqual(
            expect.objectContaining({
              type: "turn.completed",
              turnId: turn.turnId,
              payload: expect.objectContaining({ state: "completed" }),
            }),
          );
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("skips the emission without failing the turn when the plan file is missing", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "devin-plan-missing-"));
    try {
      mkdirSync(join(tempDir, "plans"));
      // Deliberately never written: valid plan-path shape, absent file.
      const planPath = join(tempDir, "plans", "plan-missing.md");
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const handles = makeDevinFeatureRuntime({
        sessionSetupMeta: { "cognition.ai/planFilePath": planPath },
        prompt: () => Deferred.await(prompt),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-plan-missing");
          const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const turn = yield* adapter.sendTurn({
            threadId,
            input: "plan the feature",
            interactionMode: "plan",
            attachments: [],
          });
          yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          const events = yield* Fiber.join(collected);
          expect(events.filter((event) => event.type === "turn.proposed.completed")).toHaveLength(
            0,
          );
          expect(events).toContainEqual(
            expect.objectContaining({
              type: "turn.completed",
              turnId: turn.turnId,
              payload: expect.objectContaining({ state: "completed" }),
            }),
          );
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not emit a proposed plan when neither a plan file path nor tags are present", async () => {
    const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const handles = makeDevinFeatureRuntime({
      prompt: () => Deferred.await(prompt),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-plan-none");
        const collected = yield* collectDevinEventsUntil(adapter, "turn.completed");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({
          threadId,
          input: "plan the feature",
          interactionMode: "plan",
          attachments: [],
        });
        yield* handles.emitProgress("I inspected the code but produced no structured plan.");
        yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        const events = yield* Fiber.join(collected);
        expect(events.filter((event) => event.type === "turn.proposed.completed")).toHaveLength(0);
        expect(events.some((event) => event.type === "turn.completed")).toBe(true);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });
});

describe("Devin live model switch", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("advertises in-session model switching", async () => {
    const handles = makeDevinFeatureRuntime();
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        expect(adapter.capabilities.sessionModelSwitch).toBe("in-session");
        expect(adapter.capabilities.supportsTurnSteering).toBe(true);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it("applies a different resolved model through setModel before the prompt and updates the session projection", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const handles = makeDevinFeatureRuntime({
      prompt: () => Deferred.await(prompt),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-model-switch");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
          providerOptions: { devin: { agentType: "review" } },
          modelSelection: {
            provider: "devin",
            model: "gpt-6-astra",
            options: { modelVariant: "gpt-6-astra-xhigh-priority" },
          },
        });
        const turn = yield* adapter.sendTurn({
          threadId,
          input: "switch models",
          attachments: [],
          modelSelection: {
            provider: "devin",
            model: "gpt-6-astra",
            options: { modelVariant: "gpt-6-astra-xhigh" },
          },
        });
        yield* flushTimers();
        expect(handles.calls.map((call) => call.method)).toEqual(["setModel", "prompt"]);
        expect(handles.calls[0]).toMatchObject({ method: "setModel", model: "gpt-6-astra-xhigh" });
        expect(turn.resumeCursor).toEqual({
          schemaVersion: 1,
          sessionId: "devin-test-session",
          model: "gpt-6-astra-xhigh",
          agentType: "review",
        });
        const session = (yield* adapter.listSessions()).find(
          (candidate) => candidate.threadId === threadId,
        );
        expect(session?.model).toBe("gpt-6-astra");
        expect(session?.resumeCursor).toEqual({
          schemaVersion: 1,
          sessionId: "devin-test-session",
          model: "gpt-6-astra-xhigh",
          agentType: "review",
        });
        yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* advanceTimers(100);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it.each([
    { confirmed: true, configId: "model", category: undefined },
    { confirmed: false, configId: "model", category: undefined },
    { confirmed: true, configId: "provider-model", category: "model" },
    { confirmed: false, configId: "provider-model", category: "model" },
  ])(
    "checks the live enum model switch before prompting ($configId, confirmed=$confirmed)",
    async ({ confirmed, configId, category }) => {
      // Production regression: picking swe-2-flash in the picker without
      // touching effort sent bare 'swe-2-flash' (and effort-pinning sent
      // 'swe-2-1-low'), both rejected by the live session enum. The enum uses
      // per-family '-medium' entries and keeps effort on the separate
      // thought_level axis.
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const liveEnum = [
        "adaptive",
        "swe-2-1-medium",
        "swe-2-high",
        "swe-2-flash-medium",
        "gpt-6-astra-medium",
        "glm-5-2",
      ];
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      let currentModel = "swe-2-1-medium";
      const handles = makeDevinFeatureRuntime({
        prompt: () => Deferred.await(prompt),
        setModel: (model) =>
          Effect.sync(() => {
            if (confirmed) currentModel = model;
          }),
      });
      const runtime = {
        ...handles.runtime,
        getConfigOptions: Effect.sync(() => [
          {
            type: "select",
            id: configId,
            ...(category ? { category } : {}),
            name: "Model",
            currentValue: currentModel,
            options: liveEnum.map((value) => ({ value, name: value })),
          } as Acp.SessionConfigOption,
        ]),
      };
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-sparse-enum-switch");
          const initial = yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            modelSelection: {
              provider: "devin",
              model: "swe-2.1",
              options: { modelVariant: "swe-2-1-medium" },
            },
          });
          const result = yield* adapter
            .sendTurn({
              threadId,
              input: "switch models",
              attachments: [],
              modelSelection: {
                provider: "devin",
                model: "swe-2-flash",
              },
            })
            .pipe(Effect.result);
          yield* flushTimers();
          expect(handles.calls[0]).toMatchObject({
            method: "setModel",
            model: "swe-2-flash-medium",
          });
          if (confirmed) {
            expect(result).toMatchObject({
              _tag: "Success",
              success: { resumeCursor: { model: "swe-2-flash-medium" } },
            });
            expect(handles.calls.map((call) => call.method)).toEqual(["setModel", "prompt"]);
          } else {
            expect(result._tag).toBe("Failure");
            if (result._tag === "Failure")
              expect(result.failure.message).toContain("did not confirm");
            expect(handles.calls.map((call) => call.method)).toEqual(["setModel"]);
            const [session] = yield* adapter.listSessions();
            expect(session?.resumeCursor).toEqual(initial.resumeCursor);
          }
          yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          yield* advanceTimers(100);
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    },
  );

  it("fails closed when the live enum does not offer the requested family", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const handles = makeDevinFeatureRuntime({
      prompt: () => Deferred.await(prompt),
      configOptions: [
        {
          type: "select",
          id: "model",
          name: "Model",
          currentValue: "swe-2-1-medium",
          options: ["swe-2-1-medium", "swe-2-flash-medium"].map((value) => ({
            value,
            name: value,
          })),
        } as Acp.SessionConfigOption,
      ],
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-enum-miss");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
          modelSelection: {
            provider: "devin",
            model: "swe-2.1",
            options: { modelVariant: "swe-2-1-medium" },
          },
        });
        const exit = yield* Effect.exit(
          adapter.sendTurn({
            threadId,
            input: "switch models",
            attachments: [],
            modelSelection: {
              provider: "devin",
              model: "gpt-6-astra",
            },
          }),
        );
        expect(exit._tag).toBe("Failure");
        expect(handles.calls).toEqual([]);
        yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it.each(["local", "cloud"] as const)(
    "does not call setModel when the %s selection resolves to the active model",
    async (execution) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
      const handles = makeDevinFeatureRuntime({
        prompt: () => Deferred.await(prompt),
        ...(execution === "cloud"
          ? {
              configOptions: [
                {
                  type: "select" as const,
                  id: "model",
                  name: "Model",
                  currentValue: "gpt-6-astra-xhigh-priority",
                  options: [{ value: "gpt-6-astra-xhigh-priority", name: "Model" }],
                },
              ],
            }
          : {}),
      });
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-model-same");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            providerOptions: { devin: { execution } },
            modelSelection: {
              provider: "devin",
              model: "gpt-6-astra",
              options: { modelVariant: "gpt-6-astra-xhigh-priority" },
            },
          });
          yield* adapter.sendTurn({
            threadId,
            input: "same model",
            attachments: [],
            modelSelection: {
              provider: "devin",
              model: "gpt-6-astra",
              options: { modelVariant: "gpt-6-astra-xhigh-priority" },
            },
          });
          yield* flushTimers();
          expect(handles.calls.filter((call) => call.method === "setModel")).toHaveLength(0);
          expect(handles.calls.filter((call) => call.method === "prompt")).toHaveLength(1);
          yield* Deferred.succeed(prompt, { stopReason: "end_turn" } as Acp.PromptResponse);
          yield* advanceTimers(100);
          yield* adapter.stopSession(threadId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              handles.runtime,
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
    },
  );

  it.each([
    { name: "absent catalog", options: [], resume: false, succeeds: false },
    {
      name: "empty model enum",
      options: [
        {
          id: "model",
          name: "Model",
          type: "select",
          currentValue: "swe-2-flash-medium",
          options: [],
        },
      ],
      resume: false,
      succeeds: false,
    },
    { name: "matching resumed model", options: [], resume: true, succeeds: true },
    {
      name: "different live model after resume",
      options: [
        {
          id: "model",
          name: "Model",
          type: "select",
          currentValue: "swe-2-flash-medium",
          options: [],
        },
      ],
      resume: true,
      succeeds: false,
    },
  ] satisfies ReadonlyArray<{
    name: string;
    options: ReadonlyArray<Acp.SessionConfigOption>;
    resume: boolean;
    succeeds: boolean;
  }>)(
    "avoids local model discovery for Cloud with $name",
    async ({ options, resume, succeeds }) => {
      const prompted = Deferred.makeUnsafe<void>();
      const handles = makeDevinFeatureRuntime({
        prompt: () =>
          Deferred.succeed(prompted, undefined).pipe(Effect.as({ stopReason: "end_turn" })),
      });
      let liveConfig = options;
      const spawn = vi.fn(() => Effect.die("Unexpected local model discovery"));
      const spawner = ChildProcessSpawner.make(spawn);
      const layer = makeDevinAdapterLive(
        {},
        {
          makeAcpRuntime: () =>
            Effect.succeed({ ...handles.runtime, getConfigOptions: Effect.sync(() => liveConfig) }),
        },
      ).pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "devin-cloud-catalog-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-cloud-catalog");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            providerOptions: { devin: { execution: "cloud" } },
            ...(resume
              ? {
                  resumeCursor: {
                    schemaVersion: 1,
                    sessionId: "devin-test-session",
                    model: "swe-2-1-medium",
                  },
                }
              : {}),
          });
          const sendTurn = () =>
            adapter
              .sendTurn({
                threadId,
                input: "check the catalog",
                attachments: [],
                modelSelection: {
                  provider: "devin",
                  model: "swe-2.1",
                  ...(resume ? { options: { modelVariant: "swe-2-1-medium" } } : {}),
                },
              })
              .pipe(Effect.result);
          const result = yield* sendTurn();
          expect(spawn).not.toHaveBeenCalled();
          if (succeeds) {
            expect(result).toMatchObject({
              _tag: "Success",
              success: { resumeCursor: { model: "swe-2-1-medium" } },
            });
            yield* Deferred.await(prompted);
            expect(handles.calls.some((call) => call.method === "setModel")).toBe(false);
          } else {
            expect(result).toMatchObject({
              _tag: "Failure",
              failure: { issue: expect.stringContaining("live model list") },
            });
            if (resume) {
              liveConfig = [];
              expect(yield* sendTurn()).toMatchObject({
                _tag: "Failure",
                failure: { issue: expect.stringContaining("live model list") },
              });
              const [session] = yield* adapter.listSessions();
              expect(session?.resumeCursor).toMatchObject({ model: "swe-2-flash-medium" });
            }
            expect(handles.calls).toEqual([]);
          }
        }).pipe(Effect.scoped, Effect.provide(layer)),
      );
    },
  );

  it("fails the turn with a validation error and never prompts when setModel fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makeDevinFeatureRuntime({
      setModel: () =>
        Effect.fail(
          new AcpTransportError({
            detail: "session/set_model unsupported",
            cause: new Error("session/set_model unsupported"),
          }),
        ),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-model-switch-failure");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const failure = yield* adapter
          .sendTurn({
            threadId,
            input: "switch models",
            attachments: [],
            modelSelection: {
              provider: "devin",
              model: "gpt-6-astra",
              options: { modelVariant: "gpt-6-astra-xhigh" },
            },
          })
          .pipe(Effect.flip);
        expect(failure).toMatchObject({
          _tag: "ProviderAdapterValidationError",
          operation: "sendTurn",
        });
        expect(failure.message).toContain("could not switch the live session to model");
        expect(failure.message).toContain("gpt-6-astra-xhigh");
        yield* flushTimers();
        expect(handles.calls.filter((call) => call.method === "setModel")).toHaveLength(1);
        expect(handles.calls.filter((call) => call.method === "prompt")).toHaveLength(0);
        // The failed switch must not poison the session: an unselected turn still runs.
        const recovery = yield* adapter.sendTurn({
          threadId,
          input: "no model selection",
          attachments: [],
        });
        expect(recovery.turnId).toBeDefined();
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });
});

describe("Devin turn steering", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects steering with turn/steer.stale when no turn is active", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const handles = makeDevinFeatureRuntime({
      initializeResult: devinInitializeWithMidTurnPrompts(),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-steer-no-turn");
        const session = yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        expect(session.supportsNativeTurnSteering).toBe(true);
        const failure = yield* adapter.steerTurn!({
          threadId,
          input: "steer",
          attachments: [],
        }).pipe(Effect.flip);
        expect(failure).toMatchObject({
          _tag: "ProviderAdapterValidationError",
          operation: "turn/steer.stale",
        });
        expect(handles.calls.filter((call) => call.method === "prompt")).toHaveLength(0);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it("rejects steering with turn/steer.stale when the session never advertised mid-turn prompts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const prompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const handles = makeDevinFeatureRuntime({
      prompt: () => Deferred.await(prompt),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-steer-unsupported");
        const session = yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        expect(session.supportsNativeTurnSteering).not.toBe(true);
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });
        yield* flushTimers();
        const failure = yield* adapter.steerTurn!({
          threadId,
          input: "steer",
          attachments: [],
        }).pipe(Effect.flip);
        expect(failure).toMatchObject({
          _tag: "ProviderAdapterValidationError",
          operation: "turn/steer.stale",
        });
        // Only the original turn prompt was sent; the steer never reached the transport.
        expect(handles.calls.filter((call) => call.method === "prompt")).toHaveLength(1);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it("steers an active turn through session/prompt with continueActiveTurn and emits turn.steered", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    let promptCallCount = 0;
    const handles = makeDevinFeatureRuntime({
      initializeResult: devinInitializeWithMidTurnPrompts(),
      prompt: () =>
        ++promptCallCount === 1
          ? Deferred.await(firstPrompt)
          : Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-steer-happy");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        // Let the forked consumer attach before any emission; the broadcast
        // drops events published before subscription.
        yield* flushTimers();
        const session = yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        expect(session.supportsNativeTurnSteering).toBe(true);
        const turn = yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });
        yield* flushTimers();
        const steered = yield* adapter.steerTurn!(
          { threadId, input: "steer input", attachments: [] },
          { expectedTurnId: turn.turnId },
        );
        expect(steered.turnId).toBe(turn.turnId);
        yield* flushTimers();
        const promptCalls = handles.calls.filter((call) => call.method === "prompt");
        expect(promptCalls).toHaveLength(2);
        expect(promptCalls[1]?.options).toEqual({ continueActiveTurn: true });
        expect(promptText(promptCalls[1]?.payload?.prompt)).toContain("steer input");
        expect(promptCalls[1]?.payload?._meta).toEqual({ mode: "agent" });
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "turn.steered",
            turnId: turn.turnId,
            payload: { message: "steer input", target: "turn" },
          }),
        );
        // The ingestion layer treats turn.started payloads as authoritative for
        // every provider; dropping the flag here is what killed native steering
        // in production even when the negotiation itself was correct.
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "turn.started",
            turnId: turn.turnId,
            payload: expect.objectContaining({ supportsNativeTurnSteering: true }),
          }),
        );
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it("rejects steering with turn/steer.stale when expectedTurnId does not match the active turn", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const handles = makeDevinFeatureRuntime({
      initializeResult: devinInitializeWithMidTurnPrompts(),
      prompt: () => Deferred.await(firstPrompt),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-steer-mismatch");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });
        yield* flushTimers();
        const failure = yield* adapter.steerTurn!(
          { threadId, input: "steer", attachments: [] },
          { expectedTurnId: TurnId.makeUnsafe("turn-that-is-not-active") },
        ).pipe(Effect.flip);
        expect(failure).toMatchObject({
          _tag: "ProviderAdapterValidationError",
          operation: "turn/steer.stale",
        });
        expect(handles.calls.filter((call) => call.method === "prompt")).toHaveLength(1);
        expect(events.filter((event) => event.type === "turn.steered")).toHaveLength(0);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it("reports a steering transport failure through runtime.warning", async () => {
    const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    const promptStarted = Effect.runSync(Deferred.make<void>());
    let promptCallCount = 0;
    const handles = makeDevinFeatureRuntime({
      initializeResult: devinInitializeWithMidTurnPrompts(),
      prompt: () =>
        ++promptCallCount === 1
          ? Deferred.succeed(promptStarted, undefined).pipe(
              Effect.andThen(Deferred.await(firstPrompt)),
            )
          : Effect.fail(
              new AcpTransportError({
                detail: "connection closed",
                cause: new Error("connection closed"),
              }),
            ),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-steer-transport");
        const collected = yield* collectDevinEventsUntil(adapter, "runtime.warning");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });
        yield* Deferred.await(promptStarted);
        yield* adapter.steerTurn!({ threadId, input: "steer input", attachments: [] });
        const events = yield* Fiber.join(collected);
        const warning = events.find((event) => event.type === "runtime.warning");
        expect(warning).toMatchObject({
          turnId: turn.turnId,
          payload: {
            message: "Devin could not deliver the steering message.",
            detail: "connection closed",
          },
        });
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });

  it("routes a steering transport failure to onSteerDeliveryFailure instead of runtime.warning when provided", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const firstPrompt = Effect.runSync(Deferred.make<Acp.PromptResponse>());
    let promptCallCount = 0;
    const handles = makeDevinFeatureRuntime({
      initializeResult: devinInitializeWithMidTurnPrompts(),
      prompt: () =>
        ++promptCallCount === 1
          ? Deferred.await(firstPrompt)
          : Effect.fail(
              new AcpTransportError({
                detail: "connection closed",
                cause: new Error("connection closed"),
              }),
            ),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-steer-callback");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "work", attachments: [] });
        yield* flushTimers();
        const deliveryFailures: Array<string> = [];
        yield* adapter.steerTurn!(
          { threadId, input: "steer input", attachments: [] },
          {
            onSteerDeliveryFailure: (detail) =>
              Effect.sync(() => {
                deliveryFailures.push(detail);
              }),
          },
        );
        for (let step = 0; step < 40 && deliveryFailures.length === 0; step++) {
          yield* advanceTimers(50);
        }
        expect(deliveryFailures).toEqual(["connection closed"]);
        expect(events.filter((event) => event.type === "runtime.warning")).toHaveLength(0);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(
            handles.runtime,
            handles.completeProcessedEvent,
            DEVIN_FEATURE_TEST_TIMEOUTS,
          ),
        ),
      ),
    );
  });
});

const makeDevinConfigFixture = (
  effort = "medium",
  speed = "standard",
): Acp.SessionConfigOption[] => [
  {
    id: "thought_level",
    name: "Effort",
    type: "select",
    currentValue: effort,
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  },
  {
    id: "speed",
    name: "Speed",
    type: "select",
    currentValue: speed,
    options: [
      { value: "standard", name: "Standard" },
      { value: "ultrafast", name: "Ultrafast" },
    ],
  },
];

describe("Devin independent model config axes", () => {
  it.each([false, true])(
    "blocks the prompt when a config response omits the requested effort (after speed=%s)",
    async (afterSpeed) => {
      const configOptions: Acp.SessionConfigOption[] = [
        {
          id: "model",
          name: "Model",
          type: "select",
          currentValue: "swe-2-1-medium",
          options: [{ value: "swe-2-1-medium", name: "SWE 2.1" }],
        },
        ...makeDevinConfigFixture(),
      ];
      const handles = makeDevinFeatureRuntime({ configOptions });
      const setConfigOption = vi.fn((id: string) =>
        Effect.succeed({
          configOptions:
            id === "thought_level" && afterSpeed
              ? makeDevinConfigFixture("high")
              : makeDevinConfigFixture("medium", "ultrafast").filter(
                  (option) => option.id === "speed",
                ),
        }),
      );
      const modelSelection = {
        provider: "devin" as const,
        model: "swe-2.1",
        options: { modelVariant: "swe-2-1-medium" },
      };
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-missing-config-ack");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
            modelSelection,
          });
          return yield* adapter
            .sendTurn({
              threadId,
              input: "check settings",
              attachments: [],
              modelSelection: {
                ...modelSelection,
                options: { ...modelSelection.options, thought_level: "high", speed: "ultrafast" },
              },
            })
            .pipe(Effect.result);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeDevinAdapterTestLayer(
              { ...handles.runtime, setConfigOption },
              handles.completeProcessedEvent,
              DEVIN_FEATURE_TEST_TIMEOUTS,
            ),
          ),
        ),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { issue: "Devin did not confirm 'high' for the 'thought_level' config option." },
      });
      expect(setConfigOption).toHaveBeenCalledTimes(afterSpeed ? 2 : 1);
      expect(handles.calls).toEqual([]);
    },
  );

  it.each([true, false])(
    "uses the advertised option IDs and verifies earlier writes (confirmed=%s)",
    async (confirmed) => {
      const configOptions = (effort = "medium", speed = "standard"): Acp.SessionConfigOption[] =>
        makeDevinConfigFixture(effort, speed).map((option, index) =>
          Object.assign(option, {
            id: index === 0 ? "provider-effort" : "provider-speed",
            category: index === 0 ? "thought_level" : "speed",
          }),
        );
      const setConfigOption = vi.fn((id: string) =>
        Effect.succeed({
          configOptions:
            id === "provider-effort"
              ? configOptions("high")
              : configOptions(confirmed ? "high" : "medium", "ultrafast"),
        }),
      );

      const result = await Effect.runPromise(
        applyDevinModelConfigOptions({
          runtime: { getConfigOptions: Effect.succeed(configOptions()), setConfigOption },
          options: { thought_level: "high", speed: "ultrafast" },
          operation: "sendTurn",
        }).pipe(Effect.result),
      );

      expect(setConfigOption.mock.calls).toEqual([
        ["provider-effort", "high"],
        ["provider-speed", "ultrafast"],
      ]);
      if (confirmed) {
        expect(result._tag).toBe("Success");
      } else {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { issue: expect.stringContaining("provider-effort") },
        });
      }
    },
  );

  it("applies advertised thought_level and speed values through config options", async () => {
    const setConfigOption = vi.fn((id: string, value: string | boolean) =>
      Effect.succeed({
        configOptions:
          id === "thought_level"
            ? makeDevinConfigFixture(String(value))
            : makeDevinConfigFixture("high", String(value)),
      }),
    );

    await Effect.runPromise(
      applyDevinModelConfigOptions({
        runtime: { getConfigOptions: Effect.succeed(makeDevinConfigFixture()), setConfigOption },
        options: { thought_level: "high", speed: "ultrafast" },
        operation: "test",
      }),
    );
    expect(setConfigOption.mock.calls).toEqual([
      ["thought_level", "high"],
      ["speed", "ultrafast"],
    ]);
  });

  it.each([
    { options: { reasoningEffort: "low" }, effort: "low" },
    { options: { thought_level: "high", reasoningEffort: "low" }, effort: "high" },
  ])("resolves the legacy or explicit effort to $effort", async ({ options, effort }) => {
    const setConfigOption = vi.fn((_id: string, value: string | boolean) =>
      Effect.succeed({ configOptions: makeDevinConfigFixture(String(value)) }),
    );

    await Effect.runPromise(
      applyDevinModelConfigOptions({
        runtime: { getConfigOptions: Effect.succeed(makeDevinConfigFixture()), setConfigOption },
        options,
        operation: "test",
      }),
    );
    expect(setConfigOption.mock.calls).toEqual([["thought_level", effort]]);
  });

  it.each([
    { fastMode: true, speed: "ultrafast" },
    { fastMode: false, speed: "standard" },
  ])("resolves legacy fastMode to $speed", async ({ fastMode, speed }) => {
    const setConfigOption = vi.fn((_id: string, value: string | boolean) =>
      Effect.succeed({ configOptions: makeDevinConfigFixture("medium", String(value)) }),
    );

    await Effect.runPromise(
      applyDevinModelConfigOptions({
        runtime: { getConfigOptions: Effect.succeed(makeDevinConfigFixture()), setConfigOption },
        options: { fastMode },
        operation: "test",
      }),
    );
    expect(setConfigOption.mock.calls).toEqual([["speed", speed]]);
  });

  it.each(["first write was ignored", "second write reset the first"] as const)(
    "rejects a contradictory config response when the %s",
    async (scenario) => {
      const setConfigOption = vi.fn((id: string) =>
        Effect.succeed({
          configOptions:
            id === "thought_level" && scenario === "second write reset the first"
              ? makeDevinConfigFixture("high")
              : makeDevinConfigFixture("medium", id === "speed" ? "ultrafast" : "standard"),
        }),
      );
      const failure = await Effect.runPromise(
        applyDevinModelConfigOptions({
          runtime: {
            getConfigOptions: Effect.succeed(makeDevinConfigFixture()),
            setConfigOption,
          },
          options: { thought_level: "high", speed: "ultrafast" },
          operation: "sendTurn",
        }).pipe(Effect.flip),
      );
      expect(failure.issue).toContain("'thought_level'");
      expect(setConfigOption).toHaveBeenCalledTimes(scenario === "first write was ignored" ? 1 : 2);
    },
  );

  it.each(["missing", "empty", "standard-only"] as const)(
    "validates all settings before writing when speed is %s",
    async (speed) => {
      const configOptions: Acp.SessionConfigOption[] = [
        {
          id: "thought_level",
          name: "Effort",
          type: "select",
          currentValue: "medium",
          options: [
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
          ],
        },
      ];
      if (speed !== "missing") {
        configOptions.push({
          id: "speed",
          name: "Speed",
          type: "select",
          currentValue: "standard",
          options: speed === "empty" ? [] : [{ value: "standard", name: "Standard" }],
        });
      }
      const setConfigOption = vi.fn(() => Effect.succeed({ configOptions: [] }));
      const error = await Effect.runPromise(
        applyDevinModelConfigOptions({
          runtime: { getConfigOptions: Effect.succeed(configOptions), setConfigOption },
          options: { thought_level: "high", speed: "ultrafast" },
          operation: "test",
        }).pipe(Effect.flip),
      );
      expect(error.issue).toContain(
        speed === "missing" ? "'speed' config option" : "'ultrafast' for the 'speed'",
      );
      expect(setConfigOption).not.toHaveBeenCalled();
    },
  );
});

describe("Devin fast-context harness policy", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("delivers the fast-context instruction once in the host context", () => {
    const state: { harnessPolicyDelivered?: boolean } = {};
    const first = takeDevinSynaraHarnessPolicyTextPart(state, false);

    expect(first?.text).toContain("use Devin fast context (`find_code_context`) first");
    expect(first?.text.indexOf("use Devin fast context") ?? -1).toBeGreaterThan(-1);
    expect(first?.text.indexOf("use Devin fast context") ?? 0).toBeLessThan(
      first?.text.indexOf("</synara_host_context>") ?? 0,
    );
    expect(takeDevinSynaraHarnessPolicyTextPart(state, false)).toBeNull();
  });

  it("sends a native goal verbatim in plan mode and reports completion only for its turn", async () => {
    const prompts: Array<Parameters<AcpSessionRuntimeShape["prompt"]>[0]> = [];
    const mode = makeFakeAcpRuntime({
      currentModeId: "bypass",
      availableModes: [
        { id: "bypass", name: "Full Access" },
        { id: "plan", name: "Plan" },
      ],
    });
    const handles = makeEventAcpRuntime((params): ReturnType<AcpSessionRuntimeShape["prompt"]> => {
      prompts.push(params);
      const result = { stopReason: "end_turn" } as const;
      return prompts.length === 1
        ? handles
            .emitSessionInfo({
              "cognition.ai/goal": {
                id: "0",
                objective: "complete the test",
                status: "complete",
                turns: 1,
              },
            })
            .pipe(Effect.as(result))
        : Effect.succeed(result);
    });
    const runtime = { ...handles.runtime, ...mode.runtime };

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-native-goal");
        const completed = yield* Queue.unbounded<ProviderRuntimeEvent>();
        yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.type === "turn.completed"),
          Stream.runForEach((event) => Queue.offer(completed, event)),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({
          threadId,
          input: "  /goal complete the test  ",
          interactionMode: "plan",
        });
        expect((yield* Queue.take(completed)).payload).toMatchObject({
          nativeGoalCompleted: "complete the test",
        });
        expect(prompts[0]).toMatchObject({
          prompt: [{ type: "text", text: "/goal complete the test" }],
          _meta: { mode: "plan" },
        });
        yield* adapter.sendTurn({ threadId, input: "/session-stats", interactionMode: "plan" });
        expect((yield* Queue.take(completed)).payload).not.toHaveProperty("nativeGoalCompleted");
        expect(prompts[1]?.prompt).toEqual([{ type: "text", text: "/session-stats" }]);
        yield* adapter.sendTurn({ threadId, input: "continue the test" });
        expect((yield* Queue.take(completed)).payload).not.toHaveProperty("nativeGoalCompleted");
        expect(prompts[2]?.prompt[0]).toMatchObject({
          type: "text",
          text: expect.stringContaining("<synara_host_context>"),
        });
        yield* adapter.sendTurn({
          threadId,
          input: "/session-stats",
          attachments: [
            {
              type: "file",
              id: "thread-devin-native-goal-00000000-0000-4000-8000-000000000001",
              name: "notes.txt",
              mimeType: "text/plain",
              sizeBytes: 5,
            },
          ],
        });
        yield* Queue.take(completed);
        expect(prompts[3]?.prompt).toEqual([
          {
            type: "text",
            text: expect.stringMatching(/\/session-stats\s+<attached_files>.*notes\.txt/s),
          },
        ]);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(runtime, handles.completeProcessedEvent, {
            turnIdleMs: 0,
            toolIdleMs: 0,
          }),
        ),
      ),
    );
  });
});

describe("Devin context compaction", () => {
  it.each(["late failure", "continuous progress"] as const)(
    "settles compaction after tool activity within the deadline (%s)",
    async (scenario) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const { runtime, emitToolCall, completeProcessedEvent } = makeEventAcpRuntime(() =>
        Effect.succeed({ stopReason: "end_turn" }),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-compact-late");
          yield* adapter.startSession({
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          });
          const compacting = yield* adapter.compactThread!(threadId).pipe(Effect.forkScoped);
          yield* flushTimers();
          if (scenario === "continuous progress") {
            for (let i = 0; i < 10; i++) {
              yield* advanceTimers(190);
              yield* emitToolCall("compact", "inProgress");
            }
            yield* advanceTimers(99);
            expect(compacting.pollUnsafe()).toBeUndefined();
            yield* advanceTimers(2);
            expect(compacting.pollUnsafe()?._tag).toBe("Success");
            return;
          }
          yield* advanceTimers(171);
          yield* emitToolCall("compact", "inProgress");
          yield* advanceTimers(80);
          expect(compacting.pollUnsafe()).toBeUndefined();
          yield* emitToolCall("compact", "failed", { detail: "Compaction failed" });
          yield* advanceTimers(199);
          expect(compacting.pollUnsafe()).toBeUndefined();
          yield* advanceTimers(2);
          expect(compacting.pollUnsafe()?._tag).toBe("Failure");
        }).pipe(
          Effect.scoped,
          Effect.provide(makeDevinAdapterTestLayer(runtime, completeProcessedEvent)),
        ),
      );
    },
  );

  it.each(["prompt", "quiet window"] as const)(
    "stops compaction during the %s without publishing success to a replacement session",
    async (phase) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      const runtime = makeLifecycleAcpRuntime(() =>
        phase === "prompt" ? Effect.never : Effect.succeed({ stopReason: "end_turn" }),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const adapter = yield* DevinAdapter;
          const threadId = ThreadId.makeUnsafe("thread-devin-compact-stop");
          const events: ProviderRuntimeEvent[] = [];
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) => Effect.sync(() => events.push(event))),
            Effect.forkScoped({ startImmediately: true }),
          );
          const input = {
            provider: "devin",
            threadId,
            runtimeMode: "full-access",
            cwd: process.cwd(),
          } as const;
          yield* adapter.startSession(input);
          const compacting = yield* adapter.compactThread!(threadId).pipe(Effect.forkScoped);
          yield* flushTimers();
          yield* advanceTimers(100);
          expect(compacting.pollUnsafe()).toBeUndefined();
          yield* adapter.stopSession(threadId);
          yield* adapter.startSession(input);
          yield* flushTimers();
          const exit = compacting.pollUnsafe();
          if (!exit || !Exit.isFailure(exit)) throw new Error("Expected compaction to stop");
          expect(Cause.squash(exit.cause)).toMatchObject({
            _tag: "ProviderAdapterSessionNotFoundError",
            threadId,
          });
          yield* advanceTimers(250);
          expect(events.filter((event) => event.type === "thread.state.changed")).toEqual([]);
          expect(yield* adapter.hasSession(threadId)).toBe(true);
        }).pipe(Effect.scoped, Effect.provide(makeDevinAdapterTestLayer(runtime))),
      );
    },
  );

  it("keeps the session usable when Devin confirms /compact cancellation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const runtime = makeLifecycleAcpRuntime(() => Effect.succeed({ stopReason: "cancelled" }));
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-compact-confirmed-cancel");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const compacting = yield* adapter.compactThread!(threadId).pipe(Effect.forkScoped);
        yield* flushTimers();
        yield* advanceTimers(201);
        expect(compacting.pollUnsafe()?._tag).toBe("Failure");
        expect(yield* adapter.hasSession(threadId)).toBe(true);
        yield* adapter.sendTurn({ threadId, input: "follow up" });
      }).pipe(Effect.scoped, Effect.provide(makeDevinAdapterTestLayer(runtime))),
    );
  });

  it.each(["timeout", "interrupt"])("retires transport on /compact %s", async (reason) => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const compactTimeoutMs = resolveAcpTurnIdleTimeoutMs({
      envVar: "SYNARA_DEVIN_TURN_IDLE_TIMEOUT_MS",
      defaultMs: 30 * 60 * 1_000,
    });
    const promptInputs: string[] = [];
    const runtime = {
      ...makeLifecycleAcpRuntime(({ prompt }) => {
        const text = prompt.find((part) => part.type === "text")?.text ?? "";
        promptInputs.push(text);
        return text === "/compact" ? Effect.never : Effect.succeed({ stopReason: "end_turn" });
      }),
      cancel: Effect.never,
    } satisfies AcpSessionRuntimeShape;

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-compact-timeout");
        const events: ProviderRuntimeEvent[] = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const compacting = yield* adapter.compactThread!(threadId).pipe(
          Effect.exit,
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* flushTimers();
        expect(promptInputs).toEqual(["/compact"]);
        if (reason === "timeout") {
          yield* advanceTimers(compactTimeoutMs);
          expect(Exit.isFailure(yield* Fiber.join(compacting))).toBe(true);
        } else {
          yield* Fiber.interrupt(compacting);
          yield* flushTimers();
        }

        expect(yield* adapter.hasSession(threadId)).toBe(false);
        const followUp = yield* adapter
          .sendTurn({ threadId, input: "follow up" })
          .pipe(Effect.exit);
        expect(Exit.isFailure(followUp)).toBe(true);
        expect(promptInputs).toEqual(["/compact"]);
        expect(
          events.filter(
            (event) => event.type === "item.completed" || event.type === "session.exited",
          ),
        ).toMatchObject([
          {
            type: "item.completed",
            payload: { itemType: "context_compaction", status: "failed" },
          },
          { type: "session.exited", payload: { exitKind: "error", recoverable: true } },
        ]);
      }).pipe(Effect.scoped, Effect.provide(makeDevinAdapterTestLayer(runtime))),
    );
  });
});

describe("Devin silent /context probe", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("publishes completion before refreshing context and serializes concurrent prompts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const contextUsageMeta = {
      "cognition.ai/contextUsage": {
        modelLabel: "Devin (Smart)",
        totalTokens: 42_500,
        maxTokens: 200_000,
        sections: [
          { kind: "systemPrompt", tokens: 12_000 },
          { kind: "messages", tokens: 30_500 },
        ],
      },
    };
    const handlesRef: { current?: ReturnType<typeof makeEventAcpRuntime> } = {};
    const releaseProbe = Effect.runSync(Deferred.make<void>());
    const promptInputs: Array<string> = [];
    const handles = makeEventAcpRuntime((params) => {
      const text = (params.prompt ?? [])
        .map((part: { type: string; text?: string }) => (part.type === "text" ? part.text : ""))
        .join("");
      promptInputs.push(text);
      if (text.trim() === "/context") {
        return Deferred.await(releaseProbe).pipe(
          Effect.andThen(
            handlesRef.current!.emitProgress("## Context usage table", contextUsageMeta),
          ),
          Effect.andThen(handlesRef.current!.emitAssistantCompleted("probe-item")),
          Effect.andThen(Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse)),
        );
      }
      if (text === "follow up") {
        return handlesRef
          .current!.emitProgress("follow-up output")
          .pipe(Effect.as({ stopReason: "end_turn" } as Acp.PromptResponse));
      }
      return Effect.succeed({
        stopReason: "end_turn",
        usage: {
          totalTokens: 42_500,
          inputTokens: 30_000,
          outputTokens: 12_000,
          cachedReadTokens: 4_000,
          cachedWriteTokens: 2_500,
          thoughtTokens: 1_000,
        },
      } as Acp.PromptResponse);
    });
    handlesRef.current = handles;
    const runtime = {
      ...handles.runtime,
      getAvailableCommands: Effect.succeed([
        { name: "context", description: "Show context usage", input: null },
      ]),
    } as AcpSessionRuntimeShape;

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-context-probe");
        const runtimeEvents: Array<{
          type: string;
          turnId?: string | undefined;
          payload?: Record<string, unknown> | undefined;
        }> = [];
        const fullRuntimeEvents: Array<ProviderRuntimeEvent> = [];
        yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              fullRuntimeEvents.push(event);
              runtimeEvents.push({
                type: event.type,
                ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
                payload: event.payload as Record<string, unknown> | undefined,
              });
            }),
          ),
          Effect.forkScoped,
        );
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        const turn = yield* adapter.sendTurn({
          threadId,
          input: "run the task",
          attachments: [],
        });
        yield* advanceTimers(50);
        expect(runtimeEvents).toContainEqual(
          expect.objectContaining({
            type: "turn.completed",
            turnId: String(turn.turnId),
            payload: expect.objectContaining({ state: "completed" }),
          }),
        );
        expect(promptInputs).toHaveLength(1);
        yield* advanceTimers(125);
        expect(promptInputs.at(-1)).toBe("/context");
        const queuedTurn = yield* adapter
          .sendTurn({ threadId, input: "follow up" })
          .pipe(Effect.forkScoped);
        yield* flushTimers();
        expect(promptInputs).toHaveLength(2);
        yield* Deferred.succeed(releaseProbe, undefined);
        yield* advanceTimers(50);
        const followUp = yield* Fiber.join(queuedTurn);
        yield* advanceTimers(50);
        expect(promptInputs.at(-1)).toBe("follow up");
        expect(runtimeEvents).toContainEqual(
          expect.objectContaining({
            type: "content.delta",
            turnId: String(followUp.turnId),
            payload: expect.objectContaining({ delta: "follow-up output" }),
          }),
        );

        const usageEvent = runtimeEvents.findLast(
          (event) =>
            event.type === "thread.token-usage.updated" && event.turnId === String(turn.turnId),
        );
        expect(usageEvent).toBeDefined();
        const usage = usageEvent?.payload?.usage as Record<string, unknown> | undefined;
        expect(usage).toMatchObject({
          usedTokens: 42_500,
          maxTokens: 200_000,
          inputTokens: 30_000,
          outputTokens: 12_000,
          cachedInputTokens: 4_000,
          cacheWriteTokens: 2_500,
          reasoningOutputTokens: 1_000,
          contextModelLabel: "Devin (Smart)",
          contextSections: [
            { kind: "systemPrompt", tokens: 12_000 },
            { kind: "messages", tokens: 30_500 },
          ],
        });

        // The synthesized event must survive a JSON journal round-trip:
        // persisted journals are decoded through the schema on restart.
        const fullUsageEvent = fullRuntimeEvents.findLast(
          (event) =>
            event.type === "thread.token-usage.updated" &&
            String(event.turnId) === String(turn.turnId),
        );
        expect(fullUsageEvent).toBeDefined();
        expect(() =>
          Schema.decodeUnknownSync(ProviderRuntimeEvent)(
            JSON.parse(JSON.stringify(fullUsageEvent)),
          ),
        ).not.toThrow();

        // The probe's assistant output is diagnostic, not transcript content.
        const probeLeaks = runtimeEvents.filter(
          (event) =>
            event.type === "content.delta" &&
            JSON.stringify(event.payload ?? {}).includes("Context usage table"),
        );
        expect(probeLeaks).toEqual([]);
        const itemEvents = runtimeEvents.filter(
          (event) =>
            (event.type === "item.started" || event.type === "item.completed") &&
            JSON.stringify(event).includes("probe-item"),
        );
        expect(itemEvents).toEqual([]);

        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }),
        ),
      ),
    );
  });

  it("skips the probe when the CLI does not advertise /context", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const promptInputs: Array<string> = [];
    const handles = makeEventAcpRuntime((params) => {
      promptInputs.push(
        (params.prompt ?? [])
          .map((part: { type: string; text?: string }) => (part.type === "text" ? part.text : ""))
          .join(""),
      );
      return Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse);
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-context-probe-absent");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "run the task", attachments: [] });
        yield* advanceTimers(200);
        // No /context command advertised: exactly one prompt (the turn itself).
        expect(promptInputs.length).toBe(1);
        yield* adapter.stopSession(threadId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeDevinAdapterTestLayer(handles.runtime, handles.completeProcessedEvent, {
            turnIdleMs: 3_600_000,
            toolIdleMs: 3_600_000,
          }),
        ),
      ),
    );
  });

  it("releases the session without overlapping a follow-up if the probe stalls", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const promptCount = vi.fn();
    const runtime = {
      ...makeLifecycleAcpRuntime((params) => {
        promptCount();
        const text = params.prompt[0];
        return text?.type === "text" && text.text === "/context"
          ? Effect.never
          : Effect.succeed({ stopReason: "end_turn" });
      }),
      getAvailableCommands: Effect.succeed([
        { name: "context", description: "Show context usage", input: null },
      ]),
    };

    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* DevinAdapter;
        const threadId = ThreadId.makeUnsafe("thread-devin-context-probe-stalled");
        yield* adapter.startSession({
          provider: "devin",
          threadId,
          runtimeMode: "full-access",
          cwd: process.cwd(),
        });
        yield* adapter.sendTurn({ threadId, input: "run the task" });
        yield* advanceTimers(200);
        expect(promptCount).toHaveBeenCalledTimes(2);
        const waiting = yield* adapter
          .sendTurn({ threadId, input: "follow up" })
          .pipe(Effect.exit, Effect.forkScoped);
        yield* advanceTimers(2_100);
        expect(Exit.isFailure(yield* Fiber.join(waiting))).toBe(true);
        expect(yield* adapter.hasSession(threadId)).toBe(false);
        expect(promptCount).toHaveBeenCalledTimes(2);
      }).pipe(Effect.scoped, Effect.provide(makeDevinAdapterTestLayer(runtime))),
    );
  });
});
