import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as Acp from "@agentclientprotocol/sdk";
import { ApprovalRequestId, ThreadId, type ProviderRuntimeEvent } from "@synara/contracts";
import { Deferred, Effect, Fiber, FileSystem, Layer, Queue, Scope, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { ServerConfig } from "../../config.ts";
import { waitFor } from "../../orchestration/testing/providerCommandReactorHarness.ts";
import * as AcpErrors from "../acp/AcpErrors.ts";
import type { AcpParsedSessionEvent } from "../acp/AcpRuntimeModel.ts";
import type { AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime.ts";
import { makeFakeAcpSessionRuntime } from "../acp/testing/fakeAcpSessionRuntime.ts";
import type { MistralVibeAcpRuntimeInput } from "../acp/MistralVibeAcpSupport.ts";
import {
  MistralVibeAdapter,
  type MistralVibeAdapterShape,
} from "../Services/MistralVibeAdapter.ts";
import type { ProviderAdapterSessionStartInput } from "../Services/ProviderAdapter.ts";
import {
  makeMistralVibeAdapterLive,
  type MistralVibeAdapterLiveOptions,
} from "./MistralVibeAdapter.ts";

const SESSION_ID = "vibe-session-1";

const modelConfig = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "mistral-small-latest",
  options: [
    { value: "mistral-small-latest", name: "Mistral Small" },
    {
      value: "mistral-large-latest",
      name: "Mistral Large",
      _meta: { thinking_levels: ["medium", "high"] },
    },
  ],
} satisfies Acp.SessionConfigOption;

const thinkingConfig = {
  id: "thinking",
  name: "Thinking",
  category: "thought_level",
  type: "select",
  currentValue: "high",
  options: [
    { value: "low", name: "Low" },
    { value: "high", name: "High" },
  ],
} satisfies Acp.SessionConfigOption;

function makeControllableRuntime(
  options: {
    readonly sessionSetupMethod?: "new" | "load" | "resume";
    readonly configOptions?: ReadonlyArray<Acp.SessionConfigOption>;
  } = {},
) {
  const events = Effect.runSync(Queue.unbounded<AcpParsedSessionEvent>());
  const runtimeInputs: MistralVibeAcpRuntimeInput[] = [];
  const prompts: Array<ReadonlyArray<Acp.ContentBlock>> = [];
  const pendingPrompts: Array<Deferred.Deferred<Acp.PromptResponse, AcpErrors.AcpError>> = [];
  const calls: Array<{ readonly id: string; readonly value: string | boolean }> = [];
  let configOptions: ReadonlyArray<Acp.SessionConfigOption> = options.configOptions ?? [
    modelConfig,
    thinkingConfig,
  ];
  let enqueued = 0;
  let cancels = 0;
  let permissionHandler:
    | Parameters<AcpSessionRuntimeShape["handleRequestPermission"]>[0]
    | undefined;
  let elicitationHandler: Parameters<AcpSessionRuntimeShape["handleElicitation"]>[0] | undefined;

  const runtime: AcpSessionRuntimeShape = {
    ...makeFakeAcpSessionRuntime({ sessionId: SESSION_ID }),
    start: () =>
      Effect.succeed({
        sessionId: SESSION_ID,
        initializeResult: { protocolVersion: 1 } as Acp.InitializeResponse,
        sessionSetupResult: {
          sessionId: SESSION_ID,
          configOptions,
        } as Acp.NewSessionResponse,
        modelConfigId: "model",
        sessionSetupMethod: options.sessionSetupMethod ?? "new",
      }),
    getEvents: () => Stream.fromQueue(events),
    sessionUpdatesEnqueuedCount: Effect.sync(() => enqueued),
    getConfigOptions: Effect.sync(() => configOptions),
    setConfigOption: (id, value) =>
      Effect.sync(() => {
        calls.push({ id, value });
        configOptions = configOptions.map((option) =>
          option.id === id && option.type === "select" && typeof value === "string"
            ? { ...option, currentValue: value }
            : option,
        );
        return { configOptions } as Acp.SetSessionConfigOptionResponse;
      }),
    handleRequestPermission: (handler) =>
      Effect.sync(() => {
        permissionHandler = handler;
      }),
    handleElicitation: (handler) =>
      Effect.sync(() => {
        elicitationHandler = handler;
      }),
    prompt: (payload) =>
      Effect.gen(function* () {
        prompts.push(payload.prompt);
        const pending = yield* Deferred.make<Acp.PromptResponse, AcpErrors.AcpError>();
        pendingPrompts.push(pending);
        return yield* Deferred.await(pending);
      }),
    cancel: Effect.sync(() => {
      cancels += 1;
      for (const pending of pendingPrompts) {
        Effect.runSync(Deferred.succeed(pending, { stopReason: "cancelled" }));
      }
    }),
  };

  const makeRuntime = ((input: MistralVibeAcpRuntimeInput) =>
    Effect.sync(() => {
      runtimeInputs.push(input);
      return runtime;
    })) as unknown as NonNullable<MistralVibeAdapterLiveOptions["makeRuntime"]>;

  return {
    makeRuntime,
    runtimeInputs,
    prompts,
    calls,
    cancels: () => cancels,
    currentModel: () => {
      const config = configOptions.find((option) => option.id === "model");
      return config?.type === "select" ? config.currentValue : undefined;
    },
    emit: (event: AcpParsedSessionEvent) => {
      enqueued += 1;
      Effect.runSync(Queue.offer(events, event));
    },
    finishPrompt: (stopReason: Acp.StopReason = "end_turn") => {
      const pending = pendingPrompts.at(-1);
      if (!pending) throw new Error("No prompt is pending");
      Effect.runSync(Deferred.succeed(pending, { stopReason }));
    },
    requestPermission: (request: Acp.RequestPermissionRequest) =>
      Effect.suspend(() => {
        if (!permissionHandler) throw new Error("Permission handler is not registered");
        return permissionHandler(request);
      }),
    elicit: (request: Acp.CreateElicitationRequest) =>
      Effect.suspend(() => {
        if (!elicitationHandler) throw new Error("Elicitation handler is not registered");
        return elicitationHandler(request);
      }),
  };
}

interface MistralVibeRuntimeFixture {
  readonly makeRuntime: NonNullable<MistralVibeAdapterLiveOptions["makeRuntime"]>;
}

const runWithAdapter = <A>(
  fake: MistralVibeRuntimeFixture,
  body: (
    adapter: MistralVibeAdapterShape,
  ) => Effect.Effect<A, unknown, FileSystem.FileSystem | Scope.Scope | ServerConfig>,
) => {
  const layer = makeMistralVibeAdapterLive(
    {},
    { makeRuntime: fake.makeRuntime, readTurnIdleTimeout: () => "off" },
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "mistral-vibe-acp-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* MistralVibeAdapter;
      return yield* body(adapter);
    }).pipe(Effect.provide(layer), Effect.scoped) as Effect.Effect<A>,
  );
};

const startInput = (
  threadId: ThreadId,
  extra: Partial<ProviderAdapterSessionStartInput> = {},
): ProviderAdapterSessionStartInput => ({
  provider: "mistralVibe",
  threadId,
  runtimeMode: "approval-required",
  cwd: process.cwd(),
  ...extra,
});

const collectTurn = (adapter: MistralVibeAdapterShape) =>
  adapter.streamEvents.pipe(
    Stream.takeUntil((event) => event.type === "turn.completed"),
    Stream.runCollect,
    Effect.map((events) => Array.from(events)),
    Effect.forkChild,
  );

describe("Mistral Vibe ACP adapter", () => {
  it("preserves Vibe's current model and honors binary/environment overrides", async () => {
    const fake = makeControllableRuntime({
      configOptions: [{ ...modelConfig, currentValue: "mistral-large-latest" }, thinkingConfig],
    });
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-start");
        const session = yield* adapter.startSession(
          startInput(threadId, {
            providerInstanceId: "account-two",
            modelSelection: { provider: "mistralVibe", model: "auto" },
            providerOptions: {
              mistralVibe: {
                binaryPath: "/opt/mistral/vibe-acp",
                environment: { VIBE_ADAPTER_TEST_VALUE: "configured" },
              },
            },
          }),
        );

        expect(session.provider).toBe("mistralVibe");
        expect(session.providerInstanceId).toBe("account-two");
        expect(session.model).toBe("mistral-large-latest");
        expect(session.resumeCursor).toEqual({ schemaVersion: 1, sessionId: SESSION_ID });
        expect(fake.calls).toEqual([]);
        expect(fake.runtimeInputs[0]?.mistralVibeSettings).toMatchObject({
          binaryPath: "/opt/mistral/vibe-acp",
          environment: { VIBE_ADAPTER_TEST_VALUE: "configured" },
          instanceId: "account-two",
          homeDir: expect.any(String),
          isolationRootDir: expect.any(String),
        });
        expect(adapter.capabilities.sessionModelSwitch).toBe("in-session");
        const composer = yield* adapter.getComposerCapabilities!();
        expect(composer.supportsRuntimeModelList).toBe(true);
        expect(composer.supportsThreadImport).toBe(false);
      }),
    );
  });

  it("applies an explicit model and thinking selection at start", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const session = yield* adapter.startSession(
          startInput(ThreadId.makeUnsafe("thread-vibe-explicit-model"), {
            modelSelection: {
              provider: "mistralVibe",
              model: "mistral-large-latest",
              options: { thinkingLevel: "low" },
            },
          }),
        );

        expect(fake.calls).toEqual([
          { id: "model", value: "mistral-large-latest" },
          { id: "thinking", value: "low" },
        ]);
        expect(session.model).toBe("mistral-large-latest");
      }),
    );
  });

  it("passes a resume cursor to Vibe and refuses a fresh-session fallback", async () => {
    const resumed = makeControllableRuntime({ sessionSetupMethod: "resume" });
    await runWithAdapter(resumed, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-resume");
        yield* adapter.startSession(
          startInput(threadId, {
            resumeCursor: { schemaVersion: 1, sessionId: "native-vibe-session" },
          }),
        );
        expect(resumed.runtimeInputs[0]?.resumeSessionId).toBe("native-vibe-session");
      }),
    );

    const fallback = makeControllableRuntime({ sessionSetupMethod: "new" });
    await runWithAdapter(fallback, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-resume-fallback");
        const error = yield* adapter
          .startSession(
            startInput(threadId, {
              resumeCursor: { schemaVersion: 1, sessionId: "missing-native-session" },
            }),
          )
          .pipe(Effect.flip);
        expect(error.message).toContain("refusing a fresh-session fallback");
        expect(yield* adapter.hasSession(threadId)).toBe(false);
      }),
    );
  });

  it("discovers the authoritative model catalog through ACP", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const catalog = yield* adapter.listModels!({
          provider: "mistralVibe",
          cwd: process.cwd(),
        });
        expect(catalog.models.map((model) => model.slug)).toEqual([
          "mistral-small-latest",
          "mistral-large-latest",
        ]);
        expect(catalog.models[1]?.supportedReasoningEfforts?.map((level) => level.value)).toEqual([
          "medium",
          "high",
        ]);
        expect(fake.runtimeInputs[0]?.allowInteractiveAuth).toBe(false);
      }),
    );
  });

  it("streams content and tool lifecycle events before completing the turn", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-stream");
        yield* adapter.startSession(startInput(threadId));
        const collected = yield* collectTurn(adapter);
        const turn = yield* adapter.sendTurn({ threadId, input: "Hello", attachments: [] });
        yield* Effect.promise(() => waitFor(() => fake.prompts.length === 1));

        fake.emit({
          _tag: "ContentDelta",
          itemId: "assistant-1",
          text: "Hello from Vibe",
          streamKind: "assistant_text",
          rawPayload: {},
        });
        fake.emit({
          _tag: "ToolCallUpdated",
          toolCall: {
            toolCallId: "tool-1",
            kind: "execute",
            title: "Run test",
            status: "pending",
            data: { rawInput: { command: "vitest" } },
          },
          rawPayload: {},
        });
        fake.emit({
          _tag: "ToolCallUpdated",
          toolCall: {
            toolCallId: "tool-1",
            kind: "execute",
            title: "Run test",
            status: "completed",
            data: { rawInput: { command: "vitest" } },
          },
          rawPayload: {},
        });
        fake.finishPrompt();
        const events = yield* Fiber.join(collected);

        expect(
          fake.prompts[0]?.some((part) => part.type === "text" && part.text.includes("Hello")),
        ).toBe(true);
        expect(events.some((event) => event.type === "content.delta")).toBe(true);
        expect(events.some((event) => event.type === "item.started")).toBe(true);
        expect(events.some((event) => event.type === "item.completed")).toBe(true);
        const completed = events.find((event) => event.type === "turn.completed");
        expect(completed).toMatchObject({
          turnId: turn.turnId,
          payload: { state: "completed", stopReason: "end_turn" },
        });
      }),
    );
  });

  it("switches models in-session and preserves the current model for auto", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-model-switch");
        yield* adapter.startSession(
          startInput(threadId, {
            modelSelection: { provider: "mistralVibe", model: "auto" },
          }),
        );

        const explicitEvents = yield* collectTurn(adapter);
        yield* adapter.sendTurn({
          threadId,
          input: "Use the large model",
          attachments: [],
          modelSelection: {
            provider: "mistralVibe",
            model: "mistral-large-latest",
            options: { thinkingLevel: "low" },
          },
        });
        yield* Effect.promise(() => waitFor(() => fake.prompts.length === 1));
        fake.finishPrompt();
        yield* Fiber.join(explicitEvents);
        expect(fake.calls).toEqual([
          { id: "model", value: "mistral-large-latest" },
          { id: "thinking", value: "low" },
        ]);
        expect(fake.currentModel()).toBe("mistral-large-latest");

        const autoEvents = yield* collectTurn(adapter);
        yield* adapter.sendTurn({
          threadId,
          input: "Keep the current model",
          attachments: [],
          modelSelection: { provider: "mistralVibe", model: "auto" },
        });
        yield* Effect.promise(() => waitFor(() => fake.prompts.length === 2));
        fake.finishPrompt();
        yield* Fiber.join(autoEvents);
        expect(fake.calls).toEqual([
          { id: "model", value: "mistral-large-latest" },
          { id: "thinking", value: "low" },
        ]);
        expect(fake.currentModel()).toBe("mistral-large-latest");
      }),
    );
  });

  it("routes permission approvals back to the ACP option", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-approval");
        yield* adapter.startSession(startInput(threadId));
        yield* adapter.sendTurn({ threadId, input: "Run", attachments: [] });
        const opened =
          yield* Deferred.make<Extract<ProviderRuntimeEvent, { type: "request.opened" }>>();
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            event.type === "request.opened" ? Deferred.succeed(opened, event) : Effect.void,
          ),
          Effect.forkChild,
        );
        const permissionFiber = yield* fake
          .requestPermission({
            sessionId: SESSION_ID,
            toolCall: { toolCallId: "tool-approval", title: "Run tests", kind: "execute" },
            options: [
              { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject-once", name: "Reject", kind: "reject_once" },
            ],
          })
          .pipe(Effect.forkChild);
        const request = yield* Deferred.await(opened);
        const requestId = request.requestId;
        if (!requestId) throw new Error("Approval request id is missing");
        yield* adapter.respondToRequest(
          threadId,
          ApprovalRequestId.makeUnsafe(requestId),
          "accept",
        );

        expect(yield* Fiber.join(permissionFiber)).toEqual({
          outcome: { outcome: "selected", optionId: "allow-once" },
        });
        yield* Fiber.interrupt(eventsFiber);
        yield* adapter.interruptTurn(threadId);
      }),
    );
  });

  it("supports Vibe form elicitation as user input", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-input");
        yield* adapter.startSession(startInput(threadId));
        yield* adapter.sendTurn({ threadId, input: "Ask", attachments: [] });
        const opened =
          yield* Deferred.make<Extract<ProviderRuntimeEvent, { type: "user-input.requested" }>>();
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            event.type === "user-input.requested" ? Deferred.succeed(opened, event) : Effect.void,
          ),
          Effect.forkChild,
        );
        const elicitationFiber = yield* fake
          .elicit({
            mode: "form",
            sessionId: SESSION_ID,
            message: "User input required",
            requestedSchema: {
              type: "object",
              properties: {
                answer: { type: "string", title: "Answer", description: "Your answer" },
              },
              required: ["answer"],
            },
          })
          .pipe(Effect.forkChild);
        const request = yield* Deferred.await(opened);
        const requestId = request.requestId;
        if (!requestId) throw new Error("User-input request id is missing");
        yield* adapter.respondToUserInput(threadId, ApprovalRequestId.makeUnsafe(requestId), {
          answer: "42",
        });

        expect(yield* Fiber.join(elicitationFiber)).toEqual({
          action: "accept",
          content: { answer: "42" },
        });
        yield* Fiber.interrupt(eventsFiber);
        yield* adapter.interruptTurn(threadId);
      }),
    );
  });

  it("cancels a pending Vibe elicitation instead of accepting empty answers", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-input-cancel");
        yield* adapter.startSession(startInput(threadId));
        yield* adapter.sendTurn({ threadId, input: "Ask", attachments: [] });
        const opened =
          yield* Deferred.make<Extract<ProviderRuntimeEvent, { type: "user-input.requested" }>>();
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            event.type === "user-input.requested" ? Deferred.succeed(opened, event) : Effect.void,
          ),
          Effect.forkChild,
        );
        const elicitationFiber = yield* fake
          .elicit({
            mode: "form",
            sessionId: SESSION_ID,
            message: "User input required",
            requestedSchema: {
              type: "object",
              properties: { answer: { type: "string", title: "Answer" } },
              required: ["answer"],
            },
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(opened);

        yield* adapter.interruptTurn(threadId);

        expect(yield* Fiber.join(elicitationFiber)).toEqual({ action: "cancel" });
        yield* Fiber.interrupt(eventsFiber);
        yield* adapter.stopSession(threadId);
      }),
    );
  });

  it("cancels an active prompt and tears down the session", async () => {
    const fake = makeControllableRuntime();
    await runWithAdapter(fake, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe("thread-vibe-cancel");
        yield* adapter.startSession(startInput(threadId));
        const collected = yield* collectTurn(adapter);
        const turn = yield* adapter.sendTurn({ threadId, input: "Wait", attachments: [] });
        yield* Effect.promise(() => waitFor(() => fake.prompts.length === 1));
        yield* adapter.interruptTurn(threadId, turn.turnId);
        const events = yield* Fiber.join(collected);

        expect(fake.cancels()).toBe(1);
        expect(events.find((event) => event.type === "turn.completed")).toMatchObject({
          turnId: turn.turnId,
          payload: { state: "cancelled" },
        });
        yield* adapter.stopSession(threadId);
        expect(yield* adapter.hasSession(threadId)).toBe(false);
      }),
    );
  });
});
