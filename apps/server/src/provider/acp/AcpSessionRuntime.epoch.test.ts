import * as OfficialAcp from "@agentclientprotocol/sdk";
import { Deferred, Effect, Fiber, Layer, Option, Queue, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { describe, expect, it } from "vitest";

import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";
import { AcpSessionRuntime } from "./AcpSessionRuntime.ts";

const FINAL_SESSION_ID = "session-epoch-final";
const PENDING_EVENT_CAPACITY = 2_048;

function makeInMemoryAgentSpawner(
  setConfigOption?: (
    request: OfficialAcp.SetSessionConfigOptionRequest,
  ) => OfficialAcp.SetSessionConfigOptionResponse,
  configOptions?: OfficialAcp.SessionConfigOption[],
) {
  const clientToAgent = Effect.runSync(Queue.unbounded<Uint8Array>());
  const agentToClient = Effect.runSync(Queue.unbounded<Uint8Array>());

  let agentConnection: OfficialAcp.AgentConnection | undefined;

  const agentInput = new ReadableStream<Uint8Array>({
    pull(controller) {
      return Effect.runPromise(Queue.take(clientToAgent)).then((chunk) => {
        controller.enqueue(chunk);
      });
    },
  });
  const agentOutput = new WritableStream<Uint8Array>({
    write(chunk) {
      return Effect.runPromise(Queue.offer(agentToClient, chunk)).then(() => undefined);
    },
  });

  const agentApp = OfficialAcp.agent({ name: "epoch-test-agent" })
    .onRequest(OfficialAcp.methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: {},
      authMethods: [],
    }))
    .onRequest(OfficialAcp.methods.agent.session.new, () => ({
      sessionId: FINAL_SESSION_ID,
      ...(configOptions ? { configOptions } : {}),
    }));
  if (setConfigOption) {
    agentApp.onRequest(OfficialAcp.methods.agent.session.setConfigOption, ({ params }) =>
      setConfigOption(params),
    );
  }

  const connectAgent = () => {
    agentConnection = agentApp.connect(OfficialAcp.ndJsonStream(agentOutput, agentInput));
    return agentConnection;
  };

  const spawnerLayer = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        connectAgent();
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(0x7ff_f_fffe),

          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          stdin: Sink.forEach((chunk: Uint8Array) => Queue.offer(clientToAgent, chunk)),
          stdout: Stream.fromQueue(agentToClient),
          stderr: Stream.never,
          all: Stream.never,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.never,
        });
      }),
    ),
  );

  return {
    spawnerLayer,
    getAgentConnection: () => {
      if (!agentConnection) throw new Error("agent connection not established");
      return agentConnection;
    },
  };
}

async function flushTransport(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

describe("AcpSessionRuntime session epoch transition", () => {
  it.each([
    { configId: "provider-model", category: "model" },
    { configId: "model", category: undefined },
  ])(
    "sets a model option advertised after session startup ($configId)",
    async ({ configId, category }) => {
      const modelOption = {
        id: configId,
        name: "Model",
        ...(category ? { category } : {}),
        type: "select",
        currentValue: "balanced",
        options: [
          { value: "balanced", name: "Balanced" },
          { value: "fast", name: "Fast" },
        ],
      } satisfies OfficialAcp.SessionConfigOption;
      const requests: OfficialAcp.SetSessionConfigOptionRequest[] = [];
      const { spawnerLayer, getAgentConnection } = makeInMemoryAgentSpawner((request) => {
        requests.push(request);
        return { configOptions: [{ ...modelOption, currentValue: "fast" }] };
      });
      const layer = AcpSessionRuntime.layer({
        spawn: { command: "in-memory-acp-agent", args: [] },
        cwd: process.cwd(),
        clientInfo: { name: "synara-test", version: "0.0.0" },
        authPolicy: "on-demand",
        teardownProcessTree: async () => ({ escalated: false, signalErrors: [] }),
      }).pipe(Layer.provide(spawnerLayer));

      await Effect.runPromise(
        Effect.gen(function* () {
          const runtime = yield* AcpSessionRuntime;
          const started = yield* runtime.start();
          expect(started.sessionSetupResult.configOptions).toBeUndefined();

          yield* Effect.promise(() =>
            getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
              sessionId: FINAL_SESSION_ID,
              update: { sessionUpdate: "config_option_update", configOptions: [modelOption] },
            }),
          );
          yield* Effect.promise(() => flushTransport());
          expect(yield* runtime.getConfigOptions).toEqual([modelOption]);

          yield* runtime.setModel("fast");

          expect(requests).toEqual([
            expect.objectContaining({
              sessionId: FINAL_SESSION_ID,
              configId,
              value: "fast",
            }),
          ]);
          expect(yield* runtime.getConfigOptions).toEqual([
            { ...modelOption, currentValue: "fast" },
          ]);
        }).pipe(Effect.provide(layer), Effect.scoped),
      );
    },
  );

  it("retains other options when an empty reply is confirmed by a later sparse update", async () => {
    const effort = {
      id: "thought_level",
      name: "Effort",
      type: "select",
      currentValue: "high",
      options: [{ value: "high", name: "High" }],
    } satisfies OfficialAcp.SessionConfigOption;
    const speed = {
      id: "speed",
      name: "Speed",
      type: "select",
      currentValue: "standard",
      options: [
        { value: "standard", name: "Standard" },
        { value: "ultrafast", name: "Ultrafast" },
      ],
    } satisfies OfficialAcp.SessionConfigOption;
    const confirmedSpeed = { ...speed, currentValue: "ultrafast" };
    const requestReceived = Deferred.makeUnsafe<void>();
    const { spawnerLayer, getAgentConnection } = makeInMemoryAgentSpawner(() => {
      Effect.runSync(Deferred.succeed(requestReceived, undefined));
      // Older agents can acknowledge a write with an empty JSON-RPC result.
      return {} as OfficialAcp.SetSessionConfigOptionResponse;
    }, [effort, speed]);
    const layer = AcpSessionRuntime.layer({
      spawn: { command: "in-memory-acp-agent", args: [] },
      cwd: process.cwd(),
      clientInfo: { name: "synara-test", version: "0.0.0" },
      authPolicy: "on-demand",
      teardownProcessTree: async () => ({ escalated: false, signalErrors: [] }),
    }).pipe(Layer.provide(spawnerLayer));

    await Effect.runPromise(
      Effect.gen(function* () {
        const runtime = yield* AcpSessionRuntime;
        yield* runtime.start();
        expect(yield* runtime.getConfigOptions).toEqual([effort, speed]);

        const write = yield* runtime.setConfigOption("speed", "ultrafast").pipe(Effect.forkChild);
        yield* Deferred.await(requestReceived);
        yield* Effect.promise(() => flushTransport());
        yield* Effect.promise(() =>
          getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
            sessionId: FINAL_SESSION_ID,
            update: { sessionUpdate: "config_option_update", configOptions: [confirmedSpeed] },
          }),
        );

        const response = yield* Fiber.join(write);
        const cached = yield* runtime.getConfigOptions;
        expect(response.configOptions?.map((option) => option.id)).toEqual(
          expect.arrayContaining(["thought_level", "speed"]),
        );
        expect(response.configOptions).toEqual(cached);
        expect(cached).toEqual(expect.arrayContaining([effort, confirmedSpeed]));
      }).pipe(Effect.provide(layer), Effect.scoped),
    );
  });

  it("applies a session/update that arrives during the setSessionEpoch transition window exactly once", async () => {
    const { spawnerLayer, getAgentConnection } = makeInMemoryAgentSpawner();

    const transitionReached = Deferred.makeUnsafe<void>();
    const transitionPause = Deferred.makeUnsafe<void>();

    const runtimeLayer = AcpSessionRuntime.layer({
      spawn: { command: "in-memory-acp-agent", args: [] },
      cwd: process.cwd(),
      clientInfo: { name: "synara-test", version: "0.0.0" },
      authPolicy: "on-demand",
      teardownProcessTree: async () => ({ escalated: false, signalErrors: [] }),
      __testTransitionReached: Deferred.succeed(transitionReached, undefined).pipe(Effect.asVoid),
      __testTransitionPause: Deferred.await(transitionPause),
    }).pipe(Layer.provide(spawnerLayer));

    const program = Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;

      const startFiber = yield* runtime.start().pipe(Effect.forkChild);

      yield* Deferred.await(transitionReached);

      yield* Effect.promise(() =>
        getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
          sessionId: FINAL_SESSION_ID,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [
              { name: "epoch-window-command", description: "delivered mid-transition" },
            ],
          },
        }),
      );
      yield* Effect.promise(() => flushTransport());

      yield* Deferred.succeed(transitionPause, undefined);
      const started = yield* Fiber.join(startFiber);
      expect(started.sessionId).toBe(FINAL_SESSION_ID);

      yield* Effect.promise(() => flushTransport());

      const commands = yield* runtime.getAvailableCommands;
      const delivered = commands.filter((command) => command.name === "epoch-window-command");
      expect(delivered).toHaveLength(1);
      expect(commands).toHaveLength(1);

      const epoch = yield* runtime.getSessionEpoch();
      expect(Option.isSome(epoch.activeSessionId)).toBe(true);
      expect(Option.getOrThrow(epoch.activeSessionId)).toBe(FINAL_SESSION_ID);

      const pending = yield* runtime.getPendingSessionNotificationCount();
      expect(pending).toBe(0);
    }).pipe(Effect.provide(runtimeLayer), Effect.scoped);

    await Effect.runPromise(program);
  }, 15_000);

  it("retains the newest pending events and delivers them before live events", async () => {
    const { spawnerLayer, getAgentConnection } = makeInMemoryAgentSpawner();
    const runtimeLayer = AcpSessionRuntime.layer({
      spawn: { command: "in-memory-acp-agent", args: [] },
      cwd: process.cwd(),
      clientInfo: { name: "synara-test", version: "0.0.0" },
      authPolicy: "on-demand",
      teardownProcessTree: async () => ({ escalated: false, signalErrors: [] }),
    }).pipe(Layer.provide(spawnerLayer));

    const program = Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      yield* runtime.start();

      yield* Effect.promise(async () => {
        for (let index = 0; index < PENDING_EVENT_CAPACITY + 2; index++) {
          await getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
            sessionId: FINAL_SESSION_ID,
            update: {
              sessionUpdate: "agent_thought_chunk",
              messageId: `pending-${String(index)}`,
              content: { type: "text", text: `pending-${String(index)}` },
            },
          });
        }
        await getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
          sessionId: FINAL_SESSION_ID,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [{ name: "overflow-settled", description: "sentinel" }],
          },
        });
      });

      yield* Effect.gen(function* () {
        for (let attempt = 0; attempt < 10_000; attempt++) {
          const commands = yield* runtime.getAvailableCommands;
          if (commands.some((command) => command.name === "overflow-settled")) return;
          yield* Effect.sleep(1);
        }
        return yield* Effect.die("Timed out waiting for pending events to settle");
      });

      expect(yield* runtime.sessionUpdatesEnqueuedCount).toBe(PENDING_EVENT_CAPACITY);

      const events = Array.from(
        yield* runtime.getEvents().pipe(
          Stream.tap((event) =>
            event._tag === "ContentDelta" && event.text === "pending-2"
              ? Effect.promise(() =>
                  getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
                    sessionId: FINAL_SESSION_ID,
                    update: {
                      sessionUpdate: "agent_thought_chunk",
                      messageId: "live",
                      content: { type: "text", text: "live" },
                    },
                  }),
                )
              : Effect.void,
          ),
          Stream.take(PENDING_EVENT_CAPACITY + 1),
          Stream.runCollect,
        ),
      );
      expect(events).toHaveLength(PENDING_EVENT_CAPACITY + 1);
      expect(events[0]).toMatchObject({ _tag: "ContentDelta", text: "pending-2" });
      expect(events[PENDING_EVENT_CAPACITY - 1]).toMatchObject({
        _tag: "ContentDelta",
        text: `pending-${String(PENDING_EVENT_CAPACITY + 1)}`,
      });
      expect(events[PENDING_EVENT_CAPACITY]).toMatchObject({ _tag: "ContentDelta", text: "live" });
      expect(yield* runtime.sessionUpdatesEnqueuedCount).toBe(PENDING_EVENT_CAPACITY + 1);
    }).pipe(Effect.provide(runtimeLayer), Effect.scoped);

    await Effect.runPromise(program);
  }, 30_000);
});

it("separates owner streams with implicit and reused message IDs and completes each segment", async () => {
  const { spawnerLayer, getAgentConnection } = makeInMemoryAgentSpawner();
  const layer = AcpSessionRuntime.layer({
    spawn: { command: "in-memory-acp-agent", args: [] },
    cwd: process.cwd(),
    clientInfo: { name: "owner-test", version: "0.0.0" },
    authPolicy: "on-demand",
    assistantItemScope: (meta) => (typeof meta?.owner === "string" ? meta.owner : undefined),
    teardownProcessTree: async () => ({ escalated: false, signalErrors: [] }),
  }).pipe(Layer.provide(spawnerLayer));
  await Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime;
      yield* runtime.start();
      const events: AcpParsedSessionEvent[] = [];
      yield* runtime.getEvents().pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
        Effect.forkChild,
      );
      for (const [owner, text, messageId, thought] of [
        ["first", "One"],
        ["second", "Two"],
        ["first", "Three"],
        ["first", "Four", "shared"],
        ["second", " ", "shared"],
        ["first", "\n", "different"],
        ["first", "Thought A", "shared", true],
        ["second", "Thought B", "shared", true],
        [undefined, "Root thought", "shared", true],
        ["first", " "],
        ["first", "continued", "shared"],
        ["second", "Five", "shared"],
        [undefined, "Six", "shared"],
        ["first", "Seven", "shared"],
      ] as const) {
        yield* Effect.promise(() =>
          getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
            sessionId: FINAL_SESSION_ID,
            update: {
              sessionUpdate: thought ? "agent_thought_chunk" : "agent_message_chunk",
              content: { type: "text", text },
              ...(messageId ? { messageId } : {}),
              ...(owner ? { _meta: { owner } } : {}),
            },
          }),
        );
        yield* Effect.promise(() => flushTransport());
      }
      yield* Effect.promise(() =>
        getAgentConnection().client.notify(OfficialAcp.methods.client.session.update, {
          sessionId: FINAL_SESSION_ID,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "boundary",
            status: "completed",
            title: "Boundary",
            kind: "other",
            content: [],
          },
        }),
      );
      yield* Effect.promise(() => flushTransport());
      const deltas = events.filter((event) => event._tag === "ContentDelta");
      const messages = deltas.filter((event) => event.streamKind === "assistant_text");
      expect(messages.map((event) => event.text)).toEqual([
        "One",
        "Two",
        "Three",
        "Four",
        " ",
        "continued",
        "Five",
        "Six",
        "Seven",
      ]);
      const ids = messages.map((event) => event.itemId);
      const [one, two, three, first, space, continuation, second, root, resumed] = ids;
      expect(ids.every((id) => typeof id === "string")).toBe(true);
      expect(new Set(ids).size).toBe(6);
      expect([space, continuation, resumed]).toEqual([first, first, first]);
      expect(root).toBe("shared");
      expect(
        deltas
          .filter((event) => event.streamKind === "reasoning_text")
          .map((event) => event.itemId),
      ).toEqual([first, second, root]);
      const segments = [one, two, three, first, second, root, resumed];
      for (const tag of ["AssistantItemStarted", "AssistantItemCompleted"] as const) {
        expect(events.flatMap((event) => (event._tag === tag ? [event.itemId] : []))).toEqual(
          segments,
        );
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
}, 15_000);
