// Live end-to-end verification for the OMP adapter against a real `omp` binary.
// Skipped unless SYNARA_LIVE_OMP=1 is set; CI never runs it. Run locally:
//   SYNARA_LIVE_OMP=1 bunx vitest run src/provider/Layers/OmpAdapter.live.test.ts
// Requires `omp` on PATH (or OMP_LIVE_BINARY) with working provider credentials.

import { ApprovalRequestId, ThreadId, type ProviderRuntimeEvent } from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as OfficialAcp from "@agentclientprotocol/sdk";
import { Effect, Layer, Queue, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { describe, expect, it } from "vitest";

import { ServerConfig } from "../../config.ts";
import type { OmpAdapterShape } from "../Services/OmpAdapter.ts";
import { OmpAdapter } from "../Services/OmpAdapter.ts";
import { ProviderAdapterValidationError } from "../Errors.ts";
import type { OmpAcpRuntimeSettings } from "../acp/OmpAcpSupport.ts";
import { makeOmpAdapterLive } from "./OmpAdapter.ts";

const LIVE = process.env.SYNARA_LIVE_OMP === "1";
const BINARY = process.env.OMP_LIVE_BINARY ?? "omp";
const FAST_MODEL = process.env.OMP_LIVE_MODEL ?? "deepseek/deepseek-v4-flash";

const THINKING_LEVEL =
  process.env.OMP_LIVE_THINKING === "low" ? ("low" as const) : ("off" as const);

const modelSelection = {
  provider: "omp" as const,
  model: FAST_MODEL,
  options: { thinkingLevel: THINKING_LEVEL },
};

const adapterLayer = (
  settings: OmpAcpRuntimeSettings,
  extraDeps?: Layer.Layer<ChildProcessSpawner.ChildProcessSpawner>,
) => {
  const configLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "synara-omp-live-",
  }).pipe(Layer.provide(NodeServices.layer));
  return makeOmpAdapterLive(settings).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, configLayer, ...(extraDeps ? [extraDeps] : [])),
    ),
  );
};

const withAdapter = <A, E>(
  settings: OmpAcpRuntimeSettings,
  run: (adapter: OmpAdapterShape, events: ProviderRuntimeEvent[]) => Effect.Effect<A, E>,
  extraDeps?: Layer.Layer<ChildProcessSpawner.ChildProcessSpawner>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const adapter = yield* OmpAdapter;
        const events: ProviderRuntimeEvent[] = [];
        yield* Stream.runForEach(adapter.streamEvents, (event) =>
          Effect.sync(() => {
            events.push(event);
          }),
        ).pipe(Effect.forkScoped);
        return yield* run(adapter, events);
      }).pipe(Effect.provide(adapterLayer(settings, extraDeps))),
    ),
  );

const waitForEvent = (
  events: ProviderRuntimeEvent[],
  match: (event: ProviderRuntimeEvent) => boolean,
  timeoutMs: number,
  label: string,
) =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = events.find(match);
      if (hit) return hit;
      yield* Effect.sleep(200);
    }
    return yield* Effect.fail(
      new Error(
        `timed out waiting for ${label}; seen: ${events.map((e) => e.type).join(", ") || "(none)"}`,
      ),
    );
  });

const startSession = (
  adapter: OmpAdapterShape,
  threadId: ThreadId,
  extra?: { resumeCursor?: unknown; agentDir?: string },
) =>
  adapter.startSession({
    threadId,
    provider: "omp",
    cwd: "/tmp",
    runtimeMode: "full-access",
    approvalPolicy: "never",
    modelSelection,
    // binaryPath/agentDir come from the adapter-layer settings; providerOptions
    // only carries agentDir when a test overrides it per-session.
    ...(extra?.agentDir ? { providerOptions: { omp: { agentDir: extra.agentDir } } } : undefined),
    ...(extra?.resumeCursor !== undefined ? { resumeCursor: extra.resumeCursor } : undefined),
  });

const sendTurn = (adapter: OmpAdapterShape, threadId: ThreadId, text: string) =>
  adapter.sendTurn({ threadId, input: text, modelSelection });

describe.skipIf(!LIVE)("OmpAdapter live E2E against real `omp acp`", () => {
  it("covers thread lifecycle: create -> stream turn -> concurrent-send guard -> interrupt -> resume -> fork", async () => {
    await withAdapter({ binaryPath: BINARY }, (adapter, events) =>
      Effect.gen(function* () {
        const threadA = ThreadId.makeUnsafe(crypto.randomUUID());

        // 1. Thread create
        const sessionA = yield* startSession(adapter, threadA);
        expect(sessionA.status).toBe("ready");
        expect(sessionA.resumeCursor).toBeDefined();
        const cursor = sessionA.resumeCursor;

        // 2. Turn + streaming
        const turn1 = yield* sendTurn(adapter, threadA, "Reply with exactly: OK");
        const completed1 = yield* waitForEvent(
          events,
          (e) => e.type === "turn.completed" && e.turnId === turn1.turnId,
          90_000,
          "turn 1 completion",
        );
        if (completed1.type !== "turn.completed") {
          return yield* Effect.fail(new Error("unexpected event type"));
        }
        expect(completed1.payload.state).toBe("completed");
        const streamed = events.some(
          (e) => e.type === "item.updated" || e.type === "item.completed",
        );
        expect(streamed).toBe(true);

        // 3. Concurrent sendTurn is rejected while a turn is in flight.
        // sendTurn resolves once the prompt fiber is dispatched, so a second
        // send immediately after is the tightest in-flight race window.
        const turn2 = yield* sendTurn(
          adapter,
          threadA,
          "Write a 3000-word essay about the history of computing. Do not summarize; write the full essay.",
        );
        const concurrentError = yield* Effect.flip(
          sendTurn(adapter, threadA, "ignore this prompt"),
        );
        expect(concurrentError).toBeInstanceOf(ProviderAdapterValidationError);

        // 4. Interrupt the in-flight turn before the provider can finish it
        yield* adapter.interruptTurn(threadA, turn2.turnId);
        const cancelled = yield* waitForEvent(
          events,
          (e) => e.type === "turn.completed" && e.turnId === turn2.turnId,
          60_000,
          "turn 2 cancellation",
        );
        if (cancelled.type !== "turn.completed") {
          return yield* Effect.fail(new Error("unexpected event type"));
        }
        expect(["cancelled", "interrupted"]).toContain(cancelled.payload.state);

        // 5. Stop + resume via cursor
        yield* adapter.stopSession(threadA);
        const threadB = ThreadId.makeUnsafe(crypto.randomUUID());
        const sessionB = yield* startSession(adapter, threadB, { resumeCursor: cursor });
        expect(sessionB.status).toBe("ready");
        if (adapter.didResumeSession !== undefined) {
          expect(
            adapter.didResumeSession(
              { threadId: threadB, runtimeMode: "full-access", resumeCursor: cursor },
              sessionB,
            ),
          ).toBe(true);
        }
        const turnB = yield* sendTurn(adapter, threadB, "Reply with exactly: RESUMED");
        yield* waitForEvent(
          events,
          (e) => e.type === "turn.completed" && e.turnId === turnB.turnId,
          90_000,
          "resumed turn completion",
        );

        // 6. Fork the resumed session into a new thread
        const threadC = ThreadId.makeUnsafe(crypto.randomUUID());
        const forkThread = adapter.forkThread;
        if (forkThread === undefined) {
          return yield* Effect.fail(new Error("omp adapter must implement forkThread"));
        }
        const forked = yield* forkThread({
          sourceThreadId: threadB,
          threadId: threadC,
          sourceResumeCursor: cursor,
          cwd: "/tmp",
          runtimeMode: "full-access",
        });
        expect(forked.threadId).toBe(threadC);
        expect(forked.resumeCursor).toBeDefined();

        yield* adapter.stopAll();
      }),
    );
  }, 300_000);

  it("implements the plan in the same turn after the user approves it", async () => {
    const cwd = mkdtempSync(nodePath.join(tmpdir(), "omp-plan-live-"));
    const approvedFile = nodePath.join(cwd, "approved.txt");
    await withAdapter({ binaryPath: BINARY }, (adapter, events) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
        yield* adapter.startSession({
          threadId,
          provider: "omp",
          cwd,
          runtimeMode: "full-access",
          approvalPolicy: "never",
          modelSelection,
        });
        const turn = yield* adapter.sendTurn({
          threadId,
          input:
            "Use a shell command to create a file named approved.txt that contains the word done.",
          modelSelection,
          interactionMode: "plan",
        });
        const requested = yield* waitForEvent(
          events,
          (e) => e.type === "user-input.requested",
          240_000,
          "plan approval question",
        );
        expect(existsSync(approvedFile)).toBe(false);
        yield* adapter.respondToUserInput(
          threadId,
          ApprovalRequestId.makeUnsafe(String(requested.requestId)),
          { value: "Approve and execute" },
        );
        yield* waitForEvent(
          events,
          (e) => e.type === "turn.completed" && e.turnId === turn.turnId,
          240_000,
          "turn completion",
        );
        expect(resolvedPayloads(events)).toEqual([
          { answers: { value: "Approve and execute" }, planApproved: true },
        ]);
        expect(readFileSync(approvedFile, "utf8")).toContain("done");
        yield* adapter.stopAll();
      }),
    );
  }, 600_000);

  it("surfaces a hard failure for a nonexistent binary", async () => {
    await withAdapter({ binaryPath: "/nonexistent-omp-live-bin" }, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
        const error = yield* Effect.flip(startSession(adapter, threadId));
        expect(error).toBeInstanceOf(Error);
        yield* adapter.stopAll();
      }),
    );
  }, 90_000);

  it("surfaces failure when the ACP child dies during session setup", async () => {
    // Fake omp: answers initialize, then dies on the next request.
    const dir = mkdtempSync(nodePath.join(tmpdir(), "omp-fake-"));
    const fake = nodePath.join(dir, "omp");
    writeFileSync(
      fake,
      [
        "#!/bin/sh",
        "IFS= read -r line",
        'echo \'{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"name":"oh-my-pi","version":"0.0.0"},"authMethods":[{"id":"agent"}],"agentCapabilities":{"promptCapabilities":{}}}}\'',
        "exit 1",
      ].join("\n"),
    );
    chmodSync(fake, 0o755);

    await withAdapter({ binaryPath: fake }, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
        const error = yield* Effect.flip(startSession(adapter, threadId));
        expect(error).toBeInstanceOf(Error);
        yield* adapter.stopAll();
      }),
    );
  }, 90_000);

  it("discovers models and native commands through the real binary", async () => {
    await withAdapter({ binaryPath: BINARY }, (adapter) =>
      Effect.gen(function* () {
        const listModels = adapter.listModels;
        const listCommands = adapter.listCommands;
        if (listModels === undefined || listCommands === undefined) {
          return yield* Effect.fail(new Error("omp adapter must implement discovery"));
        }
        const models = yield* listModels({ provider: "omp", binaryPath: BINARY });
        expect(models.models.length).toBeGreaterThan(0);
        expect(models.source).toContain("omp");

        const commands = yield* listCommands({
          provider: "omp",
          cwd: "/tmp",
          binaryPath: BINARY,
        });
        expect(commands.source).toBe("omp-acp");
        expect(commands.commands.length).toBeGreaterThan(0);
      }),
    );
  }, 120_000);
});

// Deterministic regression coverage for the settled-turn straggler fix: a
// session/update that lands after the prompt response settles must be
// attributed to the just-settled turn instead of dropped as an orphan. Runs an
// in-memory ACP agent through a fake ChildProcessSpawner, so it needs no real
// `omp` binary and is not gated on SYNARA_LIVE_OMP.
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) + "\n");

const connectInMemoryOmp = (
  agentApp: OfficialAcp.AgentApp,
  agentToClient = Effect.runSync(Queue.unbounded<Uint8Array>()),
) => {
  const clientToAgent = Effect.runSync(Queue.unbounded<Uint8Array>());
  let agentConnection: OfficialAcp.AgentConnection | undefined;
  const spawnerLayer = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        const input = new ReadableStream<Uint8Array>({
          pull: (controller) =>
            Effect.runPromise(Queue.take(clientToAgent))
              .then((chunk) => {
                try {
                  controller.enqueue(chunk);
                } catch {
                  // Stream already closed during teardown.
                }
              })
              .catch(() => undefined),
        });
        const output = new WritableStream<Uint8Array>({
          write: (chunk) =>
            Effect.runPromise(Queue.offer(agentToClient, chunk)).then(() => undefined),
        });
        agentConnection = agentApp.connect(OfficialAcp.ndJsonStream(output, input));
        return ChildProcessSpawner.makeHandle({
          // Must be a pid no real process can have: stopAll runs the real
          // process-tree teardown, which captures every descendant of this
          // pid and signals it — a small pid like 1 (launchd) makes teardown
          // SIGTERM the whole user session, killing the vitest worker.
          pid: ChildProcessSpawner.ProcessId(0x7fff_fffe),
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
  const close = async () => {
    agentConnection?.close();
    await Effect.runPromise(Queue.shutdown(clientToAgent));
    await Effect.runPromise(Queue.shutdown(agentToClient));
  };
  const client = () => {
    if (agentConnection === undefined) throw new Error("In-memory OMP is not connected yet.");
    return agentConnection.client;
  };
  return { spawnerLayer, close, client };
};

describe("OmpAdapter model selection and late updates (in-memory ACP)", () => {
  it.each(["late update", "stale role at startup", "stale role at send"] as const)(
    "handles %s without substituting a model or prompting after rejection",
    async (scenario) => {
      const agentToClient = Effect.runSync(Queue.unbounded<Uint8Array>());
      const sessionUpdate = (text: string) =>
        encode({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "fake-omp-session",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text },
            },
          },
        });

      let prompts = 0;
      const configWrites: unknown[] = [];
      const agentApp = OfficialAcp.agent({ name: "fake-omp" })
        .onRequest(OfficialAcp.methods.agent.initialize, () => ({
          protocolVersion: 1,
          agentInfo: { name: "fake-omp", version: "0.0.0" },
          agentCapabilities: {},
          authMethods: [{ id: "agent", name: "Agent authentication" }],
        }))
        .onRequest(OfficialAcp.methods.agent.authenticate, () => ({}))
        .onRequest(OfficialAcp.methods.agent.session.new, () => ({
          sessionId: "fake-omp-session",
          // currentValue already matches the test's modelSelection, so the
          // adapter's set_config_option calls short-circuit without an RPC.
          configOptions: [
            {
              id: "model",
              name: "Model",
              type: "select",
              category: "model",
              currentValue: FAST_MODEL,
              options: [{ value: FAST_MODEL, name: FAST_MODEL }],
            },
            {
              id: "thinking",
              name: "Thinking",
              type: "select",
              category: "thinking",
              currentValue: "off",
              options: [{ value: "off", name: "Off" }],
            },
          ],
        }))
        .onRequest(OfficialAcp.methods.agent.session.setConfigOption, (params) => {
          configWrites.push(params);
          return { configOptions: [] };
        })
        .onRequest(OfficialAcp.methods.agent.session.prompt, () => {
          prompts += 1;
          // The turn's normal chunk is written before the response so the one
          // offered after turn.completed below is the straggler under test.
          Effect.runPromise(Queue.offer(agentToClient, sessionUpdate("EARLY")));
          return { stopReason: "end_turn" };
        });
      const { spawnerLayer, close } = connectInMemoryOmp(agentApp, agentToClient);

      try {
        await withAdapter(
          {},
          (adapter, events) =>
            Effect.gen(function* () {
              const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
              if (scenario !== "late update") {
                const staleSelection = { ...modelSelection, model: " role:smol " };
                if (scenario === "stale role at send") {
                  yield* startSession(adapter, threadId);
                }
                const error = yield* scenario === "stale role at startup"
                  ? Effect.flip(
                      adapter.startSession({
                        threadId,
                        provider: "omp",
                        cwd: "/tmp",
                        runtimeMode: "full-access",
                        modelSelection: staleSelection,
                      }),
                    )
                  : Effect.flip(
                      adapter.sendTurn({
                        threadId,
                        input: "Must not send",
                        modelSelection: staleSelection,
                      }),
                    );
                expect(error).toMatchObject({
                  provider: "omp",
                  detail:
                    "This saved OMP role is no longer supported. Choose an OMP model before sending.",
                });
                expect(prompts).toBe(0);
                expect(configWrites).toEqual([]);
                yield* adapter.stopAll();
                return;
              }
              yield* startSession(adapter, threadId);
              const turn = yield* sendTurn(adapter, threadId, "hi");
              yield* waitForEvent(
                events,
                (e) => e.type === "turn.completed" && e.turnId === turn.turnId,
                30_000,
                "turn completion",
              );
              // Settlement has fully finished: activeTurnId is cleared and the
              // drain is closed. This chunk can only land via the late path.
              yield* Queue.offer(agentToClient, sessionUpdate("LATE-CHUNK"));
              yield* waitForEvent(
                events,
                (e) =>
                  e.type === "content.delta" &&
                  e.turnId === turn.turnId &&
                  JSON.stringify(e.payload).includes("LATE-CHUNK"),
                10_000,
                "late content.delta attribution",
              );
              yield* adapter.stopAll();
            }),
          spawnerLayer,
        );
      } finally {
        await close();
      }
    },
    45_000,
  );
});

const resolvedPayloads = (events: ProviderRuntimeEvent[]) =>
  events.filter((e) => e.type === "user-input.resolved").map((e) => e.payload);

describe("OmpAdapter plan approval (in-memory ACP)", () => {
  const sessionId = "fake-omp-session";
  const approvalMessage = 'Approve plan "demo" and start implementation?\n\n# Demo plan';
  const approvalForm = {
    value: { type: "string" as const, enum: ["Approve and execute", "Refine plan"] },
  };

  const makeFakeOmp = (
    script: {
      readonly message?: string;
      readonly properties?: Record<string, OfficialAcp.ElicitationPropertySchema>;
      readonly answerArrivesAfterTurnEnds?: boolean;
    } = {},
  ) => {
    let mode = "default";
    let answer: Promise<OfficialAcp.CreateElicitationResponse> | undefined;
    const prompts: string[] = [];
    const permissionOutcomes: Array<OfficialAcp.RequestPermissionResponse["outcome"]> = [];
    const configOptions = (): OfficialAcp.SessionConfigOption[] => [
      {
        id: "model",
        name: "Model",
        type: "select",
        category: "model",
        currentValue: FAST_MODEL,
        options: [{ value: FAST_MODEL, name: FAST_MODEL }],
      },
      {
        id: "thinking",
        name: "Thinking",
        type: "select",
        category: "thinking",
        currentValue: THINKING_LEVEL,
        options: [{ value: THINKING_LEVEL, name: THINKING_LEVEL }],
      },
      {
        id: "mode",
        name: "Mode",
        type: "select",
        category: "mode",
        currentValue: mode,
        options: [
          { value: "default", name: "Default" },
          { value: "plan", name: "Plan" },
        ],
      },
    ];
    const agentApp = OfficialAcp.agent({ name: "fake-omp" })
      .onRequest(OfficialAcp.methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentInfo: { name: "fake-omp", version: "0.0.0" },
        agentCapabilities: {},
        authMethods: [{ id: "agent", name: "Agent authentication" }],
      }))
      .onRequest(OfficialAcp.methods.agent.authenticate, () => ({}))
      .onRequest(OfficialAcp.methods.agent.session.new, () => ({
        sessionId,
        configOptions: configOptions(),
      }))
      .onRequest(OfficialAcp.methods.agent.session.setConfigOption, ({ params }) => {
        if (params.configId === "mode") mode = String(params.value);
        return { configOptions: configOptions() };
      })
      .onNotification(OfficialAcp.methods.agent.session.cancel, () => undefined)
      .onRequest(OfficialAcp.methods.agent.session.prompt, async ({ params }) => {
        prompts.push(
          params.prompt.map((block) => (block.type === "text" ? block.text : "")).join("\n"),
        );
        const client = connection.client();
        const firstPrompt = answer === undefined;
        answer ??= client.request(OfficialAcp.methods.client.elicitation.create, {
          mode: "form",
          sessionId,
          message: script.message ?? approvalMessage,
          requestedSchema: {
            type: "object",
            properties: script.properties ?? approvalForm,
            required: ["value"],
          },
        });
        if (firstPrompt && script.answerArrivesAfterTurnEnds) {
          return { stopReason: "end_turn" as const };
        }
        const response = await answer;
        const content: unknown = response.action === "accept" ? response.content : undefined;
        if (
          typeof content === "object" &&
          content !== null &&
          "value" in content &&
          content.value === "Approve and execute"
        ) {
          mode = "default";
          await client.notify(OfficialAcp.methods.client.session.update, {
            sessionId,
            update: { sessionUpdate: "current_mode_update", currentModeId: mode },
          });
          await client.notify(OfficialAcp.methods.client.session.update, {
            sessionId,
            update: { sessionUpdate: "config_option_update", configOptions: configOptions() },
          });
        }
        const permission = await client.request(
          OfficialAcp.methods.client.session.requestPermission,
          {
            sessionId,
            toolCall: {
              toolCallId: `call-${prompts.length}`,
              title: "bash",
              kind: "execute",
              status: "pending",
              rawInput: { command: "touch approved.txt" },
            },
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
        );
        permissionOutcomes.push(permission.outcome);
        return { stopReason: "end_turn" as const };
      });
    const connection = connectInMemoryOmp(agentApp);
    return { ...connection, prompts, permissionOutcomes };
  };

  const sendPlanTurn = (adapter: OmpAdapterShape, threadId: ThreadId) =>
    adapter.sendTurn({
      threadId,
      input: "Plan the change",
      modelSelection,
      interactionMode: "plan",
    });

  const waitForQuestion = (events: ProviderRuntimeEvent[]) =>
    waitForEvent(events, (e) => e.type === "user-input.requested", 10_000, "plan question");

  const waitForTurnEnd = (events: ProviderRuntimeEvent[], turnId: string) =>
    waitForEvent(
      events,
      (e) => e.type === "turn.completed" && e.turnId === turnId,
      20_000,
      "turn completion",
    );

  it.each([
    {
      form: "OMP's approval form",
      properties: approvalForm,
      choice: "Approve and execute",
      optionId: "allow",
      resolved: { answers: { value: "Approve and execute" }, planApproved: true },
    },
    {
      form: "OMP's approval form",
      properties: approvalForm,
      choice: "Refine plan",
      optionId: "reject",
      resolved: { answers: { value: "Refine plan" } },
    },
    {
      form: "a form with a different second option",
      properties: { value: { type: "string", enum: ["Approve and execute", "Skip"] } },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form with an extra field",
      properties: { ...approvalForm, note: { type: "string" } },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form with reversed options",
      properties: { value: { type: "string", enum: ["Refine plan", "Approve and execute"] } },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form with a repeated option",
      properties: {
        value: { type: "string", enum: ["Approve and execute", "Refine plan", "Refine plan"] },
      },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form that shows reversed options",
      properties: {
        value: {
          ...approvalForm.value,
          oneOf: [
            { const: "Refine plan", title: "Refine plan" },
            { const: "Approve and execute", title: "Approve and execute" },
          ],
        },
      },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form that shows a different second option",
      properties: {
        value: {
          ...approvalForm.value,
          oneOf: [
            { const: "Approve and execute", title: "Approve and execute" },
            { const: "Skip", title: "Skip" },
          ],
        },
      },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form that shows a repeated option",
      properties: {
        value: {
          ...approvalForm.value,
          oneOf: [
            { const: "Approve and execute", title: "Approve and execute" },
            { const: "Refine plan", title: "Refine plan" },
            { const: "Refine plan", title: "Refine plan" },
          ],
        },
      },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form that shows OMP's options over a different enum",
      properties: {
        value: {
          type: "string",
          enum: ["Approve and execute", "Skip"],
          oneOf: [
            { const: "Approve and execute", title: "Approve and execute" },
            { const: "Refine plan", title: "Refine plan" },
          ],
        },
      },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form that shows another option under the approve name",
      properties: {
        value: {
          ...approvalForm.value,
          oneOf: [
            { const: "Skip", title: "Approve and execute" },
            { const: "Refine plan", title: "Refine plan" },
          ],
        },
      },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
    {
      form: "a form that shows the approve option under another name",
      properties: {
        value: {
          ...approvalForm.value,
          oneOf: [
            { const: "Approve and execute", title: "Keep planning" },
            { const: "Refine plan", title: "Refine plan" },
          ],
        },
      },
      choice: "Approve and execute",
      optionId: "reject",
      resolved: { answers: { value: "Approve and execute" } },
    },
  ] as const)(
    "answers the next shell request with $optionId after '$choice' on $form",
    async ({ properties, choice, optionId, resolved }) => {
      const fake = makeFakeOmp({ properties });
      try {
        await withAdapter(
          {},
          (adapter, events) =>
            Effect.gen(function* () {
              const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
              yield* startSession(adapter, threadId);
              const turn = yield* sendPlanTurn(adapter, threadId);
              const question = yield* waitForQuestion(events);
              yield* adapter.respondToUserInput(
                threadId,
                ApprovalRequestId.makeUnsafe(String(question.requestId)),
                { value: choice },
              );
              yield* waitForTurnEnd(events, turn.turnId);
              expect(fake.permissionOutcomes).toEqual([{ outcome: "selected", optionId }]);
              expect(resolvedPayloads(events)).toEqual([resolved]);
              yield* adapter.stopAll();
            }),
          fake.spawnerLayer,
        );
      } finally {
        await fake.close();
      }
    },
    45_000,
  );

  it("keeps Plan when the approval answer arrives after its turn ended", async () => {
    const fake = makeFakeOmp({ answerArrivesAfterTurnEnds: true });
    try {
      await withAdapter(
        {},
        (adapter, events) =>
          Effect.gen(function* () {
            const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
            yield* startSession(adapter, threadId);
            const first = yield* sendPlanTurn(adapter, threadId);
            const question = yield* waitForQuestion(events);
            yield* waitForTurnEnd(events, first.turnId);
            const second = yield* sendPlanTurn(adapter, threadId);
            yield* adapter.respondToUserInput(
              threadId,
              ApprovalRequestId.makeUnsafe(String(question.requestId)),
              { value: "Approve and execute" },
            );
            yield* waitForTurnEnd(events, second.turnId);
            expect(fake.permissionOutcomes).toEqual([{ outcome: "selected", optionId: "reject" }]);
            expect(resolvedPayloads(events)).toEqual([
              { answers: { value: "Approve and execute" } },
            ]);
            yield* adapter.stopAll();
          }),
        fake.spawnerLayer,
      );
    } finally {
      await fake.close();
    }
  }, 45_000);

  it("keeps Plan when the turn is stopped while the approval question is open", async () => {
    const fake = makeFakeOmp();
    try {
      await withAdapter(
        {},
        (adapter, events) =>
          Effect.gen(function* () {
            const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
            yield* startSession(adapter, threadId);
            const turn = yield* sendPlanTurn(adapter, threadId);
            yield* waitForQuestion(events);
            yield* adapter.interruptTurn(threadId, turn.turnId);
            yield* waitForTurnEnd(events, turn.turnId);
            expect(resolvedPayloads(events)).toEqual([{ answers: {} }]);
            expect(fake.permissionOutcomes).not.toContainEqual({
              outcome: "selected",
              optionId: "allow",
            });
            yield* adapter.stopAll();
          }),
        fake.spawnerLayer,
      );
    } finally {
      await fake.close();
    }
  }, 45_000);

  it("keeps the approval question when the plan ends with a newline", async () => {
    const fake = makeFakeOmp({ message: `${approvalMessage}\n` });
    try {
      await withAdapter(
        {},
        (adapter, events) =>
          Effect.gen(function* () {
            const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
            yield* startSession(adapter, threadId);
            yield* sendPlanTurn(adapter, threadId);
            const question = yield* waitForQuestion(events);
            expect(question.payload).toMatchObject({ questions: [{ question: approvalMessage }] });
            yield* adapter.stopAll();
          }),
        fake.spawnerLayer,
      );
    } finally {
      await fake.close();
    }
  }, 45_000);

  it("tells the agent to implement once the approval prompt returns an approval", async () => {
    const fake = makeFakeOmp();
    try {
      await withAdapter(
        {},
        (adapter, events) =>
          Effect.gen(function* () {
            const threadId = ThreadId.makeUnsafe(crypto.randomUUID());
            yield* startSession(adapter, threadId);
            yield* sendPlanTurn(adapter, threadId);
            yield* waitForQuestion(events);
            expect(fake.prompts).toHaveLength(1);
            expect(fake.prompts[0]).toContain("Synara OMP plan mode is active.");
            expect(fake.prompts[0]).not.toContain("Do not implement or mutate files in this turn.");
            expect(fake.prompts[0]).toContain("implement the plan at once");
            yield* adapter.stopAll();
          }),
        fake.spawnerLayer,
      );
    } finally {
      await fake.close();
    }
  }, 45_000);
});
