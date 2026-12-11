import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type Tool,
} from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { Effect, Layer, Schema, Stream } from "effect";
import { ApprovalRequestId, ThreadId, ProviderRuntimeEvent, type TurnId } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import {
  AgentGatewayCredentials,
  type AgentGatewayCredentialsShape,
} from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import type { AgentGatewayMcpFetch } from "../../agentGateway/mcpInjection.ts";
import { SYNARA_COMPUTER_TOOL_NAMES } from "../../agentGateway/computerToolPermission.ts";
import { deriveServerPaths, ServerConfig } from "../../config.ts";
import { PiAdapter, type PiAdapterShape } from "../Services/PiAdapter.ts";
import { makePiAdapterLive, makePiBuiltInExtensionFactories } from "./PiAdapter.ts";

// Lifecycle tests replace the selected CLI's transport here, while retaining the real SDK.
vi.mock("../piSdkImports.ts", async (importOriginal) => {
  const loader = await importOriginal<typeof import("../piSdkImports.ts")>();
  const importAi = loader.makePiPackageImporter(
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  );
  return {
    ...loader,
    resolvePiInstallation: async () => ({
      importPackage: (specifier: string) =>
        specifier === "@earendil-works/pi-coding-agent"
          ? import("@earendil-works/pi-coding-agent")
          : importAi(specifier),
    }),
  };
});

const captured = vi.hoisted(() => ({
  sessions: [] as AgentSession[],
  modelSystemPrompts: [] as string[],
  modelTools: [] as Tool[][],
  extensions: [] as InlineExtension[],
  resourceLoaderOptions: [] as unknown[],
  events: [] as AgentSessionEvent[],
  stream: undefined as StreamFn | undefined,
}));

// Keep the real SDK session, agent loop, retry timers and cancellation. Replace
// only model transport, and keep session files inside the test's isolated cwd.
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();
  return {
    ...sdk,
    SessionManager: {
      ...sdk.SessionManager,
      create: (cwd: string) => sdk.SessionManager.create(cwd, path.join(cwd, "sessions")),
      open: (...args: Parameters<typeof sdk.SessionManager.open>) =>
        sdk.SessionManager.open(...args),
    },
    createAgentSessionServices: async (
      options: Parameters<typeof sdk.createAgentSessionServices>[0],
    ) => {
      captured.resourceLoaderOptions.push(options.resourceLoaderOptions);
      return sdk.createAgentSessionServices({
        ...options,
        resourceLoaderOptions: { extensionFactories: captured.extensions },
      });
    },
    createAgentSessionFromServices: async (
      input: Parameters<typeof sdk.createAgentSessionFromServices>[0],
    ) => {
      const result = await sdk.createAgentSessionFromServices(input);
      result.session.agent.streamFunction = (...args) => captured.stream!(...args);
      result.session.subscribe((event) => captured.events.push(event));
      captured.sessions.push(result.session);
      return result;
    },
  };
});

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  captured.sessions.length = 0;
  captured.modelSystemPrompts.length = 0;
  captured.modelTools.length = 0;
  captured.extensions.length = 0;
  captured.resourceLoaderOptions.length = 0;
  captured.events.length = 0;
  captured.stream = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type ResponseKind = "success" | "error" | "overflow" | "partial-error" | "tool" | "until-abort";
function responses(...kinds: ResponseKind[]) {
  let calls = 0;
  captured.stream = (model, context, options) => {
    captured.modelSystemPrompts.push(getCurrentSystemPrompt(context.messages));
    captured.modelTools.push(getCurrentTools(context.messages));
    const kind = kinds[calls++] ?? "success";
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: [],
      usage: {
        input: 10,
        output: 3,
        cacheRead: 2,
        cacheWrite: 0,
        totalTokens: 15,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    stream.push({ type: "start", partial: message });
    if (kind === "error" || kind === "overflow") {
      message.stopReason = "error";
      message.errorMessage =
        kind === "overflow"
          ? "maximum context length exceeded"
          : "[rate_limit_exceeded] Rate limit exceeded";
      stream.push({ type: "error", reason: "error", error: message });
    } else {
      message.content.push({ type: "thinking", thinking: "Considered" });
      stream.push({
        type: "thinking_delta",
        contentIndex: 0,
        delta: "Considered",
        partial: message,
      });
      message.content.push({ type: "text", text: "Answer" });
      stream.push({ type: "text_delta", contentIndex: 1, delta: "Answer", partial: message });
      if (kind === "partial-error") {
        message.stopReason = "error";
        message.errorMessage = "[rate_limit_exceeded] Rate limit exceeded";
        stream.push({ type: "error", reason: "error", error: message });
      } else if (kind === "tool") {
        message.content.push({
          type: "toolCall",
          id: "read-settings",
          name: "read",
          arguments: { path: "settings.json" },
        });
        message.stopReason = "toolUse";
        stream.push({ type: "done", reason: "toolUse", message });
      } else if (kind === "until-abort") {
        const abort = () => {
          message.stopReason = "aborted";
          message.errorMessage = "Request was aborted";
          stream.push({ type: "error", reason: "aborted", error: message });
        };
        if (options?.signal?.aborted) abort();
        else options?.signal?.addEventListener("abort", abort, { once: true });
      } else {
        stream.push({ type: "done", reason: "stop", message });
      }
    }
    return stream;
  };
  return () => calls;
}

const threadId = ThreadId.makeUnsafe("pi-lifecycle-test");
const waitFor = (assertion: () => void) => vi.waitFor(assertion, { interval: 5, timeout: 3_000 });
const completions = (events: ProviderRuntimeEvent[]) =>
  events.filter((event) => event.type === "turn.completed");

async function withAdapter(
  run: (adapter: PiAdapterShape, events: ProviderRuntimeEvent[], cwd: string) => Promise<void>,
  delayMs = 100,
  credentials?: AgentGatewayCredentialsShape,
  startSessionOverrides?: { readonly enableComputerControl?: boolean },
  gatewayFetchOverride?: AgentGatewayMcpFetch,
) {
  vi.stubEnv("PI_OFFLINE", "1");
  const cwd = mkdtempSync(path.join(tmpdir(), "synara-pi-lifecycle-"));
  dirs.push(cwd);
  writeFileSync(
    path.join(cwd, "auth.json"),
    JSON.stringify({ openai: { type: "api_key", key: "test-only" } }),
  );
  writeFileSync(
    path.join(cwd, "settings.json"),
    JSON.stringify({
      retry: { enabled: true, maxRetries: 1, baseDelayMs: delayMs },
      compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 100 },
    }),
  );
  const gatewayFetch = async (_input: string | URL | Request, init?: RequestInit) =>
    Response.json({
      jsonrpc: "2.0",
      id: JSON.parse(String(init?.body)).id,
      result: {
        tools: [
          {
            name: "synara_list_threads",
            description: "List threads",
            inputSchema: { type: "object", properties: {} },
          },
          ...(startSessionOverrides?.enableComputerControl === true
            ? ["computer_get_state", "computer_click", "computer_press_key", "computer_run"].map(
                (name) => ({
                  name,
                  description: name,
                  inputSchema: { type: "object", properties: {} },
                }),
              )
            : []),
        ],
      },
    });
  let layer = makePiAdapterLive({ agentGatewayFetch: gatewayFetchOverride ?? gatewayFetch }).pipe(
    Layer.provideMerge(ServerConfig.layerTest(cwd, path.join(cwd, "server"))),
    Layer.provideMerge(NodeServices.layer),
  );
  if (credentials)
    layer = layer.pipe(Layer.provide(Layer.succeed(AgentGatewayCredentials, credentials)));
  await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* PiAdapter;
      const events: ProviderRuntimeEvent[] = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }),
        ),
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId,
        cwd,
        runtimeMode: "full-access",
        providerOptions: { pi: { agentDir: cwd } },
        modelSelection: { provider: "pi", model: "openai/gpt-4o" },
        ...(startSessionOverrides?.enableComputerControl !== undefined
          ? { enableComputerControl: startSessionOverrides.enableComputerControl }
          : {}),
      });
      yield* Effect.promise(() => run(adapter, events, cwd));
    }).pipe(Effect.provide(layer), Effect.scoped),
  );
}

async function send(adapter: PiAdapterShape) {
  return Effect.runPromise(adapter.sendTurn({ threadId, input: "Test this turn" }));
}

it("keeps idle snapshot activity stable across reads and advances it on completed work", async () => {
  responses("success");
  await withAdapter(async (adapter, events) => {
    const before = (await Effect.runPromise(adapter.listSessions()))[0]!;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await Effect.runPromise(adapter.listSessions()))[0]?.updatedAt).toBe(before.updatedAt);
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    const completed = (await Effect.runPromise(adapter.listSessions()))[0]!;
    expect(Date.parse(completed.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await Effect.runPromise(adapter.listSessions()))[0]?.updatedAt).toBe(
      completed.updatedAt,
    );
  });
});

it("passes the current Pi system prompt and tools to the model stream", async () => {
  responses("success");
  await withAdapter(async (adapter, events) => {
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(captured.modelSystemPrompts[0]).toBeTruthy();
    expect(captured.modelTools[0]?.some((tool) => tool.name === "read")).toBe(true);
  });
});

it("supplies Pi CLI built-in extension factories to SDK sessions", async () => {
  await withAdapter(async () => {
    expect(captured.resourceLoaderOptions.at(-1)).toMatchObject({
      extensionFactories: [
        expect.objectContaining({
          name: "codemode",
          factory: expect.any(Function),
          replaceable: true,
          builtin: true,
        }),
        expect.objectContaining({
          name: "tool-search",
          factory: expect.any(Function),
          replaceable: true,
          builtin: true,
        }),
        expect.objectContaining({
          name: "mcp",
          factory: expect.any(Function),
          replaceable: true,
          builtin: true,
        }),
      ],
    });
  });
});

it("connects configured MCP servers in SDK sessions", async () => {
  const mcpHome = mkdtempSync(path.join(tmpdir(), "synara-pi-mcp-home-"));
  dirs.push(mcpHome);
  const serverPath = path.join(mcpHome, "fake-mcp-server.mjs");
  writeFileSync(
    serverPath,
    `let pending = "";
process.stdin.on("data", (chunk) => {
  pending += chunk;
  for (;;) {
    const newline = pending.indexOf("\\n");
    if (newline < 0) return;
    const line = pending.slice(0, newline).trim();
    pending = pending.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    const respond = (result) => {
      if (message.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
    };
    if (message.method === "initialize") {
      respond({
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "probe", version: "0.1.0" },
      });
    } else if (message.method === "tools/list") {
      respond({
        tools: [{
          name: "echo",
          description: "Echo text",
          inputSchema: { type: "object", properties: { text: { type: "string" } } },
        }],
      });
    } else if (message.method === "ping") {
      respond({});
    }
  }
});
`,
  );
  writeFileSync(
    path.join(mcpHome, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        probe: {
          command: process.execPath,
          args: [serverPath],
          exposure: "direct",
        },
      },
    }),
  );
  vi.stubEnv("PI_CODING_AGENT_DIR", mcpHome);
  const sdk = await import("@earendil-works/pi-coding-agent");
  captured.extensions.push(...makePiBuiltInExtensionFactories(sdk));
  responses("success");

  await withAdapter(async (adapter, events) => {
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(captured.modelTools[0]?.some((tool) => tool.name === "mcp__probe__echo")).toBe(true);
  });
});

it("delivers the first prepared image to the real Pi model stream without a resend", async () => {
  responses("success");
  const modelStream = captured.stream!;
  const providerInputs: unknown[] = [];
  captured.stream = (model, context, options) => {
    providerInputs.push(context.messages.filter((message) => message.role === "user"));
    return modelStream(model, context, options);
  };
  await withAdapter(async (adapter, events, cwd) => {
    const image = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const { attachmentsDir } = await Effect.runPromise(
      deriveServerPaths(path.join(cwd, "server"), undefined).pipe(
        Effect.provide(NodeServices.layer),
      ),
    );
    writeFileSync(path.join(attachmentsDir, "pi-first-image.png"), image);
    await Effect.runPromise(
      adapter.sendTurn({
        threadId,
        input: "Inspect this pixel",
        attachments: [
          {
            type: "image",
            id: "pi-first-image",
            name: "pixel.png",
            mimeType: "image/png",
            sizeBytes: image.byteLength,
          },
        ],
      }),
    );
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(providerInputs).toHaveLength(1);
    expect(providerInputs[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: expect.arrayContaining([
            expect.objectContaining({
              type: "image",
              data: image.toString("base64"),
              mimeType: "image/png",
            }),
          ]),
        }),
      ]),
    );
  });
});

it.each([
  { toolName: "bash", args: { command: "printf hello \n" }, title: "printf hello" },
  { toolName: "bash", args: { command: " \n" }, title: "bash" },
  { toolName: "read", args: { path: "file.txt " }, title: "read file.txt" },
  { toolName: " custom_tool \n", args: { command: " raw input \n" }, title: "custom_tool" },
  { toolName: " \t", args: { command: " raw input \n" }, title: "Tool" },
])(
  "persists $toolName lifecycle titles without changing tool arguments: $title",
  async ({ toolName, args, title }) => {
    responses("until-abort");
    await withAdapter(async (adapter, events) => {
      const turn = await send(adapter);
      const session = captured.sessions[0]!;
      await waitFor(() => expect(session.isStreaming).toBe(true));
      const emit = (event: AgentSessionEvent) =>
        (session as unknown as { _emit(event: AgentSessionEvent): void })._emit(event);
      emit({ type: "tool_execution_start", toolCallId: "title-tool", toolName, args });
      emit({
        type: "tool_execution_update",
        toolCallId: "title-tool",
        toolName,
        args,
        partialResult: { content: [{ type: "text", text: "working" }], details: {} },
      });
      emit({
        type: "tool_execution_end",
        toolCallId: "title-tool",
        toolName,
        result: { content: [{ type: "text", text: "done" }], details: {} },
        isError: false,
      });
      const toolEvents = () =>
        events.filter(
          (event) =>
            (event.type === "item.started" ||
              event.type === "item.updated" ||
              event.type === "item.completed") &&
            event.itemId === "pi-tool-title-tool",
        );
      await waitFor(() => expect(toolEvents()).toHaveLength(3));
      for (const event of toolEvents()) {
        const encodable = await Effect.runPromise(
          Schema.encodeEffect(Schema.fromJsonString(ProviderRuntimeEvent))(event).pipe(
            Effect.match({ onFailure: () => false, onSuccess: () => true }),
          ),
        );
        expect(encodable).toBe(true);
        expect(event.payload).toMatchObject({ title, data: { toolName, args } });
      }
      const snapshot = await Effect.runPromise(adapter.readThread(threadId));
      expect(snapshot.turns.find((entry) => entry.id === turn.turnId)?.items).toContainEqual(
        expect.objectContaining({ callId: "title-tool", args }),
      );
      await Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId));
      await waitFor(() => expect(completions(events)).toHaveLength(1));
      const assistant = session.messages.find((message) => message.role === "assistant");
      if (!assistant) throw new Error("Expected the completed SDK assistant message");
      session.agent.state.messages = [
        {
          ...assistant,
          content: [{ type: "toolCall", id: "history-tool", name: toolName, arguments: args }],
          stopReason: "toolUse",
        },
        {
          role: "toolResult",
          toolCallId: "history-tool",
          toolName,
          content: [{ type: "text", text: "done" }],
          isError: false,
          timestamp: Date.now(),
        },
      ];
      const history = await Effect.runPromise(adapter.readThread(threadId));
      const historyItems = history.turns.flatMap((entry) => entry.items);
      expect(historyItems).toEqual([
        expect.objectContaining({
          callId: "history-tool",
          status: "started",
          title,
          toolName,
          args,
        }),
        expect.objectContaining({
          callId: "history-tool",
          status: "completed",
          title,
          toolName,
          data: expect.objectContaining({ args }),
        }),
      ]);
    });
  },
);

it("retains only the latest cumulative tool snapshot while preserving final output", async () => {
  responses("until-abort");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    const session = captured.sessions[0]!;
    await waitFor(() => expect(session.isStreaming).toBe(true));
    const emit = (event: AgentSessionEvent) =>
      (session as unknown as { _emit(event: AgentSessionEvent): void })._emit(event);
    emit({
      type: "tool_execution_start",
      toolCallId: "memory-tool",
      toolName: "bash",
      args: { command: "test" },
    });
    for (let update = 1; update <= 64; update++) {
      emit({
        type: "tool_execution_update",
        toolCallId: "memory-tool",
        toolName: "bash",
        args: { command: "test" },
        partialResult: {
          content: [{ type: "text", text: "x".repeat(update * 1024) }],
          details: {},
        },
      });
    }
    const active = await Effect.runPromise(adapter.readThread(threadId));
    const items = active.turns.find((entry) => entry.id === turn.turnId)!.items as Array<{
      type: string;
      output?: string;
    }>;
    expect(items.filter((item) => item.type === "tool_call")).toHaveLength(1);
    expect(items.find((item) => item.type === "tool_call")?.output).toHaveLength(64 * 1024);
    expect(items.find((item) => item.type === "tool_call")).toMatchObject({
      callId: "memory-tool",
      args: { command: "test" },
    });
    emit({
      type: "tool_execution_end",
      toolCallId: "memory-tool",
      toolName: "bash",
      result: { content: [{ type: "text", text: "final output" }], details: {} },
      isError: false,
    });
    const final = await Effect.runPromise(adapter.readThread(threadId));
    expect(final.turns.find((entry) => entry.id === turn.turnId)!.items).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        callId: "memory-tool",
        args: { command: "test" },
        status: "completed",
        output: "final output",
      }),
    );
    await Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId));
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    await expectNextTurn(adapter, events, turn.turnId);
  });
});

async function expectNextTurn(
  adapter: PiAdapterShape,
  events: ProviderRuntimeEvent[],
  previous: TurnId,
) {
  responses("success");
  const next = await send(adapter);
  expect(next.turnId).not.toBe(previous);
  await waitFor(() =>
    expect(completions(events).filter((event) => event.turnId === next.turnId)).toHaveLength(1),
  );
  expect(completions(events).filter((event) => event.turnId === previous)).toHaveLength(1);
}

it("does not turn extension footer status into transcript tool progress", async () => {
  responses("success");
  captured.extensions.push((pi) => {
    pi.on("agent_start", (_event, context) => {
      context.ui.setStatus("caveman", "\u001b[38;2;215;119;87m⠠\u001b[0m caveman level: FULL");
      context.ui.setStatus("caveman", "\u001b[38;2;215;119;87m⠔\u001b[0m caveman level: FULL");
      context.ui.setWorkingMessage("Working...");
      context.ui.setTitle("Pi terminal");
    });
  });

  await withAdapter(async (adapter, events) => {
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(events.filter((event) => event.type === "tool.progress")).toHaveLength(0);
  });
});

it("keeps extension notifications visible without inventing tool progress", async () => {
  responses("success");
  captured.extensions.push((pi) => {
    pi.on("agent_start", (_event, context) => {
      context.ui.notify("\u001b[31mEnabled [full] mode\u001b[0m");
      context.ui.notify("Configuration saved", "info");
      context.ui.notify("Please reconnect", "warning");
      context.ui.notify("Tool failed", "error");
    });
  });

  await withAdapter(async (adapter, events) => {
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    const notices = events.filter((event) => event.raw?.method === "extension/ui/notify");
    expect(notices.map((event) => ({ type: event.type, payload: event.payload }))).toEqual([
      {
        type: "runtime.warning",
        payload: { message: "Enabled [full] mode", detail: { type: "info" } },
      },
      {
        type: "runtime.warning",
        payload: { message: "Configuration saved", detail: { type: "info" } },
      },
      {
        type: "runtime.warning",
        payload: { message: "Please reconnect", detail: { type: "warning" } },
      },
      { type: "runtime.warning", payload: { message: "Tool failed", detail: { type: "error" } } },
    ]);
    expect(events.filter((event) => event.type === "tool.progress")).toHaveLength(0);
  });
});

it("cleans input prompt formatting while preserving the user's answer", async () => {
  responses("success");
  const answer = "items[0]; \u001b[31m";
  let received: string | undefined;
  captured.extensions.push((pi) => {
    pi.on("agent_start", async (_event, context) => {
      received = await context.ui.input("\u001b[31mExpression [code]\u001b[0m");
    });
  });

  await withAdapter(async (adapter, events) => {
    const sent = send(adapter);
    await waitFor(() =>
      expect(events.some((event) => event.type === "user-input.requested")).toBe(true),
    );
    const request = events.find((event) => event.type === "user-input.requested")!;
    expect(request.payload.questions[0]?.question).toBe("Expression [code]");
    await Effect.runPromise(
      adapter.respondToUserInput(threadId, ApprovalRequestId.makeUnsafe(request.requestId!), {
        input: answer,
      }),
    );
    await sent;
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(received).toBe(answer);
  });
});

it("keeps one turn through a real SDK retry and settles text, reasoning and usage once", async () => {
  const calls = responses("error", "success");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    await waitFor(() =>
      expect(events.some((event) => event.type === "runtime.warning")).toBe(true),
    );
    expect(completions(events)).toHaveLength(0);
    expect((await Effect.runPromise(adapter.listSessions()))[0]?.activeTurnId).toBe(turn.turnId);
    expect(
      (await Effect.runPromise(adapter.readThread(threadId))).turns.some(
        (entry) => entry.id === turn.turnId,
      ),
    ).toBe(true);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(calls()).toBe(2);
    expect(completions(events)[0]).toMatchObject({
      turnId: turn.turnId,
      payload: { state: "completed", usage: { tokens: { input: 20, output: 6, cacheRead: 4 } } },
    });
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
    expect(
      events.filter((event) => event.type === "turn.started").map((event) => event.turnId),
    ).toEqual([turn.turnId, turn.turnId]);
    expect(
      events
        .filter((event) => event.type === "item.completed")
        .map((event) => event.payload.status),
    ).toEqual(["completed", "completed"]);
    expect(
      events.filter(
        (event) => event.type === "thread.token-usage.updated" && event.turnId === turn.turnId,
      ),
    ).toHaveLength(1);
    await expectNextTurn(adapter, events, turn.turnId);
  });
});

it("reports exhausted SDK retries once, without a late unscoped failure warning", async () => {
  responses("error", "error");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({
      turnId: turn.turnId,
      payload: { state: "failed", stopReason: "error" },
    });
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(1);
    const warnings = events.filter((event) => event.type === "runtime.warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.turnId).toBe(turn.turnId);
    await expectNextTurn(adapter, events, turn.turnId);
  }, 1);
});

it.each(["adapter", "extension"] as const)(
  "settles cancellation in retry backoff through %s abort without another agent_end",
  async (source) => {
    responses("error");
    await withAdapter(async (adapter, events) => {
      const turn = await send(adapter);
      const session = captured.sessions[0]!;
      await waitFor(() => expect(session.isRetrying).toBe(true));
      if (source === "adapter")
        await Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId));
      else session.extensionRunner.createCommandContext().abort();
      await waitFor(() => expect(completions(events)).toHaveLength(1));
      expect(captured.events.filter((event) => event.type === "agent_end")).toHaveLength(1);
      expect(
        captured.events.some(
          (event) => event.type === "auto_retry_end" && event.finalError === "Retry cancelled",
        ),
      ).toBe(true);
      expect(completions(events)[0]).toMatchObject({
        turnId: turn.turnId,
        payload: { state: "interrupted", stopReason: "aborted" },
      });
      expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
      expect(session.isIdle).toBe(true);
      await expectNextTurn(adapter, events, turn.turnId);
    }, 60_000);
  },
);

it("cancels a live retry attempt and closes its streaming items", async () => {
  const calls = responses("error", "until-abort");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    await waitFor(() => expect(calls()).toBe(2));
    await Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId));
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({ payload: { state: "interrupted" } });
    expect(events.filter((event) => event.type === "item.completed")).toHaveLength(2);
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
    await expectNextTurn(adapter, events, turn.turnId);
  }, 1);
});

it("waits for prompt rejection even when the SDK has finished its agent cycle", async () => {
  responses("success");
  await withAdapter(async (adapter, events) => {
    const session = captured.sessions[0]!;
    const emit = session.extensionRunner.emit.bind(session.extensionRunner);
    const spy = vi.spyOn(session.extensionRunner, "emit").mockImplementation(async (event) => {
      if (event.type === "agent_settled") throw new Error("settled extension failed");
      return emit(event);
    });
    const turn = await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({
      payload: { state: "failed", errorMessage: "settled extension failed" },
    });
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(1);
    spy.mockRestore();
    await expectNextTurn(adapter, events, turn.turnId);
  });
});

it("keeps steering during backoff inside the same logical turn", async () => {
  responses("error", "success", "success");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    const session = captured.sessions[0]!;
    await waitFor(() => expect(session.isRetrying).toBe(true));
    const steered = await Effect.runPromise(
      adapter.steerTurn!({ threadId, input: "Also check this" }),
    );
    expect(steered.turnId).toBe(turn.turnId);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({
      turnId: turn.turnId,
      payload: { state: "completed" },
    });
    expect(
      session.messages.some(
        (message) =>
          message.role === "user" && JSON.stringify(message.content).includes("Also check this"),
      ),
    ).toBe(true);
  });
});

it("queues a send during an active turn as an SDK follow-up instead of erroring", async () => {
  const calls = responses("error", "success", "success");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    const session = captured.sessions[0]!;
    await waitFor(() => expect(session.isRetrying).toBe(true));
    const queued = await Effect.runPromise(
      adapter.sendTurn({ threadId, input: "Queued while running" }),
    );
    expect(queued.turnId).toBe(turn.turnId);
    expect(
      session.getFollowUpMessages().some((text) => text.includes("Queued while running")),
    ).toBe(true);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({
      turnId: turn.turnId,
      payload: { state: "completed" },
    });
    expect(calls()).toBe(3);
    expect(
      session.messages.some(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("Queued while running"),
      ),
    ).toBe(true);
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
    await expectNextTurn(adapter, events, turn.turnId);
  });
});

it("serializes a concurrent send dispatching behind a committing prompt", async () => {
  responses("until-abort");
  await withAdapter(async (adapter, events) => {
    const first = Effect.runPromise(adapter.sendTurn({ threadId, input: "First prompt" }));
    const second = Effect.runPromise(
      adapter.sendTurn({ threadId, input: "Second while first commits" }),
    );
    const session = captured.sessions[0]!;
    const [firstTurn, secondTurn] = await Promise.all([first, second]);
    expect(secondTurn.turnId).toBe(firstTurn.turnId);
    await waitFor(() => expect(session.isStreaming).toBe(true));
    expect(
      session.getFollowUpMessages().some((text) => text.includes("Second while first commits")),
    ).toBe(true);
    await Effect.runPromise(adapter.interruptTurn(threadId, firstTurn.turnId));
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
  });
});

it("does not strand a concurrent send when the committing prompt is an extension command", async () => {
  let markCommandStarted!: () => void;
  const commandStarted = new Promise<void>((resolve) => {
    markCommandStarted = resolve;
  });
  let releaseCommand!: () => void;
  const commandGate = new Promise<void>((resolve) => {
    releaseCommand = resolve;
  });
  captured.extensions.push((pi) => {
    pi.registerCommand("pause", {
      description: "Pause without inference",
      handler: async () => {
        markCommandStarted();
        await commandGate;
      },
    });
  });
  const calls = responses("success", "success");
  await withAdapter(async (adapter, events) => {
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    const command = Effect.runPromise(adapter.sendTurn({ threadId, input: "/pause" }));
    await commandStarted;
    const prompt = Effect.runPromise(
      adapter.sendTurn({ threadId, input: "Run after the command" }),
    );
    releaseCommand();
    const [commandTurn, promptTurn] = await Promise.all([command, prompt]);
    expect(promptTurn.turnId).not.toBe(commandTurn.turnId);
    await waitFor(() => expect(completions(events)).toHaveLength(3));
    expect(calls()).toBe(2);
    expect(captured.sessions[0]!.pendingMessageCount).toBe(0);
    expect(
      captured.sessions[0]!.messages.some(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("Run after the command"),
      ),
    ).toBe(true);
  });
});

it("starts a concurrent send cleanly after the committing prompt rejects preflight", async () => {
  responses("success");
  await withAdapter(async (adapter, events) => {
    const session = captured.sessions[0]!;
    const realPrompt = session.prompt.bind(session);
    let rejectPrompt!: (cause: Error) => void;
    vi.spyOn(session, "prompt")
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectPrompt = reject;
          }),
      )
      .mockImplementation(realPrompt);
    const first = await Effect.runPromise(
      adapter.sendTurn({ threadId, input: "Rejected in preflight" }),
    );
    const secondPromise = Effect.runPromise(
      adapter.sendTurn({ threadId, input: "Run after rejection" }),
    );
    rejectPrompt(new Error("preflight rejected"));
    const second = await secondPromise;
    expect(second.turnId).not.toBe(first.turnId);
    await waitFor(() => expect(completions(events)).toHaveLength(2));
    expect(completions(events)[0]).toMatchObject({
      turnId: first.turnId,
      payload: { state: "failed", errorMessage: "preflight rejected" },
    });
    expect(completions(events)[1]).toMatchObject({
      turnId: second.turnId,
      payload: { state: "completed" },
    });
    expect(session.pendingMessageCount).toBe(0);
  });
});

it("aborts a turn interrupted while its prompt is still committing", async () => {
  responses("until-abort");
  await withAdapter(async (adapter, events) => {
    const session = captured.sessions[0]!;
    const realPrompt = session.prompt.bind(session);
    let releasePrompt!: () => void;
    const promptGate = new Promise<void>((resolve) => {
      releasePrompt = resolve;
    });
    const spy = vi.spyOn(session, "prompt").mockImplementation(async (text, options) => {
      await promptGate;
      return realPrompt(text, options);
    });
    const turn = await send(adapter);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    // prompt() is gated in preflight — nothing exists for abort() to reach.
    expect(session.isStreaming).toBe(false);
    await Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId));
    releasePrompt();
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({
      turnId: turn.turnId,
      payload: { state: "interrupted" },
    });
    spy.mockRestore();
    await expectNextTurn(adapter, events, turn.turnId);
  });
});

it("rejects a send to a turn whose interrupt is pending while still committing", async () => {
  responses("until-abort");
  await withAdapter(async (adapter, events) => {
    const session = captured.sessions[0]!;
    const realPrompt = session.prompt.bind(session);
    let releasePrompt!: () => void;
    const promptGate = new Promise<void>((resolve) => {
      releasePrompt = resolve;
    });
    const spy = vi.spyOn(session, "prompt").mockImplementation(async (text, options) => {
      await promptGate;
      return realPrompt(text, options);
    });
    const turn = await send(adapter);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId));
    const outcome = await Effect.runPromise(
      adapter
        .sendTurn({ threadId, input: "Would be dropped" })
        .pipe(Effect.match({ onFailure: (error) => error, onSuccess: () => null })),
    );
    expect(outcome).toMatchObject({
      _tag: "ProviderAdapterValidationError",
      operation: "sendTurn",
    });
    releasePrompt();
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({ payload: { state: "interrupted" } });
    spy.mockRestore();
    await expectNextTurn(adapter, events, turn.turnId);
  });
});

it("rejects steering into an untracked SDK run instead of orphaning a queued turn", async () => {
  responses("success");
  await withAdapter(async (adapter, events) => {
    const session = captured.sessions[0]!;
    const streamingSpy = vi.spyOn(session, "isStreaming", "get").mockReturnValue(true);
    const steerSpy = vi.spyOn(session, "steer").mockResolvedValue("queued");
    const promptSpy = vi.spyOn(session, "prompt");
    const outcome = await Effect.runPromise(
      adapter.steerTurn!({ threadId, input: "Fresh turn during untracked run" }).pipe(
        Effect.match({ onFailure: (error) => error, onSuccess: () => null }),
      ),
    );
    expect(outcome).toMatchObject({
      _tag: "ProviderAdapterValidationError",
      operation: "steerTurn",
    });
    expect(steerSpy).not.toHaveBeenCalled();
    expect(promptSpy).not.toHaveBeenCalled();
    expect(session.pendingMessageCount).toBe(0);
    expect(completions(events)).toHaveLength(0);
    expect((await Effect.runPromise(adapter.listSessions()))[0]?.activeTurnId).toBeUndefined();
    streamingSpy.mockRestore();
  });
});

it("keeps the turn alive through SDK overflow compaction and its continuation", async () => {
  // Pi summarizes history and the split-turn prefix separately before retrying.
  const calls = responses("success", "overflow", "success", "success", "success");
  await withAdapter(async (adapter, events) => {
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    const session = captured.sessions[0]!;
    session.setAutoCompactionEnabled(true);
    const turn = await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(2));
    expect(
      captured.events.some((event) => event.type === "compaction_end" && event.willRetry),
    ).toBe(true);
    expect(calls()).toBe(5);
    expect(completions(events)[1]).toMatchObject({
      turnId: turn.turnId,
      payload: { state: "completed" },
    });
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
  });
});

it("does not let an old prompt rejection settle a replacement session's turn", async () => {
  responses("until-abort");
  await withAdapter(async (adapter, events, cwd) => {
    const oldSession = captured.sessions[0]!;
    let rejectOld!: (cause: Error) => void;
    vi.spyOn(oldSession, "prompt").mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectOld = reject;
        }),
    );
    const oldTurn = await send(adapter);
    await Effect.runPromise(adapter.stopSession(threadId));
    await Effect.runPromise(
      adapter.startSession({
        threadId,
        cwd,
        runtimeMode: "full-access",
        providerOptions: { pi: { agentDir: cwd } },
        modelSelection: { provider: "pi", model: "openai/gpt-4o" },
      }),
    );
    const next = await send(adapter);
    await waitFor(() =>
      expect(
        events.some((event) => event.type === "content.delta" && event.turnId === next.turnId),
      ).toBe(true),
    );
    rejectOld(new Error("late old prompt failure"));
    await Promise.resolve();
    await Promise.resolve();
    expect(completions(events)).toHaveLength(0);
    expect((await Effect.runPromise(adapter.listSessions()))[0]?.activeTurnId).toBe(next.turnId);
    await Effect.runPromise(adapter.interruptTurn(threadId, next.turnId));
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]?.turnId).toBe(next.turnId);
    expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
    expect(oldTurn.turnId).not.toBe(next.turnId);
  });
});

it("retains a failed-stop context without reporting a live session", async () => {
  responses("success");
  await withAdapter(async (adapter) => {
    const dispose = vi.spyOn(captured.sessions[0]!, "dispose").mockImplementationOnce(() => {
      throw new Error("runtime disposal failed");
    });
    expect(await Effect.runPromise(adapter.hasSession(threadId))).toBe(true);
    expect(await Effect.runPromise(adapter.hasSession(ThreadId.makeUnsafe("missing")))).toBe(false);
    expect(await Effect.runPromise(adapter.hasRetainedSession!(threadId))).toBe(true);
    expect(
      await Effect.runPromise(adapter.hasRetainedSession!(ThreadId.makeUnsafe("missing"))),
    ).toBe(false);

    const stopped = await Effect.runPromise(Effect.result(adapter.stopSession(threadId)));
    expect(stopped._tag).toBe("Failure");
    expect(await Effect.runPromise(adapter.listSessions())).toMatchObject([
      { threadId, status: "closed" },
    ]);
    expect(await Effect.runPromise(adapter.hasSession(threadId))).toBe(false);
    expect(await Effect.runPromise(adapter.hasRetainedSession!(threadId))).toBe(true);

    await Effect.runPromise(adapter.stopSession(threadId));
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(await Effect.runPromise(adapter.listSessions())).toEqual([]);
    expect(await Effect.runPromise(adapter.hasSession(threadId))).toBe(false);
    expect(await Effect.runPromise(adapter.hasRetainedSession!(threadId))).toBe(false);
  });
});

it("disposes during SDK backoff without a resumed request or late turn completion", async () => {
  const calls = responses("error", "until-abort");
  await withAdapter(async (adapter, events) => {
    await send(adapter);
    const session = captured.sessions[0]!;
    await waitFor(() => expect(session.isRetrying).toBe(true));
    await Effect.runPromise(adapter.stopSession(threadId));
    await waitFor(() => expect(events.some((event) => event.type === "session.exited")).toBe(true));
    expect(session.isIdle).toBe(true);
    expect(calls()).toBe(1);
    expect(completions(events)).toHaveLength(0);
    expect(await Effect.runPromise(adapter.hasSession(threadId))).toBe(false);
  }, 60_000);
});

it.each(["adapter", "extension"] as const)(
  "does not start queued steering after %s abort during backoff",
  async (source) => {
    const calls = responses("error", "until-abort");
    await withAdapter(async (adapter, events) => {
      const turn = await send(adapter);
      const session = captured.sessions[0]!;
      await waitFor(() => expect(session.isRetrying).toBe(true));
      await Effect.runPromise(adapter.steerTurn!({ threadId, input: "Queued steering" }));
      let resumed!: (result: string) => void;
      const resumedRun = new Promise<string>((resolve) => {
        resumed = resolve;
      });
      const unsubscribe = session.subscribe((event) => {
        if (event.type === "agent_start") resumed("continued");
      });
      const interrupt =
        source === "adapter"
          ? Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId))
          : (session.extensionRunner.createCommandContext().abort(), session.waitForIdle());
      const outcome = await Promise.race([interrupt.then(() => "stopped"), resumedRun]);
      unsubscribe();
      if (outcome === "continued") {
        await waitFor(() => expect(calls()).toBe(2));
        await session.abort();
      }
      await interrupt;
      expect(outcome).toBe("stopped");
      expect(calls()).toBe(1);
      await waitFor(() => expect(completions(events)).toHaveLength(1));
    }, 60_000);
  },
);

it("closes failed message items before retrying with separate items", async () => {
  responses("partial-error", "success");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    await waitFor(() => expect(captured.sessions[0]!.isRetrying).toBe(true));
    await waitFor(() =>
      expect(events.filter((event) => event.type === "item.completed")).toHaveLength(2),
    );
    expect(completions(events)).toHaveLength(0);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    for (const itemType of ["assistant_message", "reasoning"] as const) {
      const started = events.filter(
        (event) => event.type === "item.started" && event.payload.itemType === itemType,
      );
      const completed = events.filter(
        (event) => event.type === "item.completed" && event.payload.itemType === itemType,
      );
      expect(started).toHaveLength(2);
      expect(completed).toHaveLength(2);
      expect(completed[0]).toMatchObject({
        itemId: started[0]!.itemId,
        turnId: turn.turnId,
        payload: { status: "failed" },
      });
      expect(
        events.filter(
          (event) => event.type === "content.delta" && event.itemId === started[0]!.itemId,
        ),
      ).toHaveLength(1);
      expect(completed[1]).toMatchObject({
        itemId: started[1]!.itemId,
        payload: { status: "completed" },
      });
      expect(started[1]!.itemId).not.toBe(started[0]!.itemId);
    }
  });
});

function gatewayCredentials() {
  let sequence = 0;
  return {
    mcpEndpointUrl: "http://127.0.0.1:3773/mcp",
    setListeningPort: () => undefined,
    issueSessionToken: () => `unused-${++sequence}`,
    verifySessionToken: () => null,
    verifySession: () => null,
    issueStdioBootstrapToken: () => null,
    exchangeStdioBootstrapToken: () => null,
    bindWriteAuthority: () => null,
    verifyWriteAuthority: () => false,
    registerInFlightRequest: () => () => undefined,
    cancelInFlightRequests: () => ({ count: 0, settled: Promise.resolve() }),
    cancelSessionTurnRequests: vi.fn<AgentGatewayCredentialsShape["cancelSessionTurnRequests"]>(
      () => Promise.resolve(),
    ),
    retireSessionTurn: vi.fn<AgentGatewayCredentialsShape["retireSessionTurn"]>(() =>
      Promise.resolve(),
    ),
    revokeSessionToken: vi.fn((_token: string) => undefined),
    connectionForThread: vi.fn(() => ({
      url: "http://127.0.0.1:3773/mcp",
      bearerToken: `lease-${++sequence}`,
    })),
    stdioProxy: { command: process.execPath, args: [] },
  } satisfies AgentGatewayCredentialsShape;
}

it.each(["request failure", "empty catalog", "ordinary-only catalog"] as const)(
  "rejects enabled Computer startup with %s before creating a Pi runtime",
  async (failure) => {
    const modelCalls = responses("success");
    const credentials = gatewayCredentials();
    const run = vi.fn();
    const fetch: AgentGatewayMcpFetch = async (_input, init) => {
      if (failure === "request failure") return new Response("Unavailable", { status: 503 });
      return Response.json({
        jsonrpc: "2.0",
        id: JSON.parse(String(init?.body)).id,
        result: {
          tools:
            failure === "empty catalog"
              ? []
              : [
                  {
                    name: "synara_list_threads",
                    description: "List threads",
                    inputSchema: { type: "object", properties: {} },
                  },
                ],
        },
      });
    };

    await expect(
      withAdapter(run, 1, credentials, { enableComputerControl: true }, fetch),
    ).rejects.toThrow("Computer Use could not start");
    expect(run).not.toHaveBeenCalled();
    expect(captured.sessions).toHaveLength(0);
    expect(modelCalls()).toBe(0);
    expect(credentials.revokeSessionToken).toHaveBeenCalledExactlyOnceWith("lease-1");

    // Ordinary chats retain the existing fallback and do not acquire Computer
    // descriptors merely because gateway registration failed or was partial.
    await withAdapter(
      async (adapter, events) => {
        await send(adapter);
        await waitFor(() => expect(completions(events)).toHaveLength(1));
        expect(captured.modelTools.at(-1)?.some((tool) => tool.name.startsWith("computer_"))).toBe(
          false,
        );
      },
      1,
      gatewayCredentials(),
      { enableComputerControl: false },
      fetch,
    );
    expect(modelCalls()).toBe(1);
  },
);

it("rejects enabled Computer startup when no gateway credentials are available", async () => {
  const modelCalls = responses("success");
  await expect(
    withAdapter(async () => undefined, 1, undefined, { enableComputerControl: true }),
  ).rejects.toThrow("Pi did not receive a thread-scoped Synara gateway connection");
  expect(captured.sessions).toHaveLength(0);
  expect(modelCalls()).toBe(0);
});

it.each(["success", "failure", "cancel", "rejection"] as const)(
  "retires or revokes the gateway turn authority once on %s",
  async (outcome) => {
    const credentials = gatewayCredentials();
    responses(...((outcome === "success" ? ["success"] : ["error", "error"]) as ResponseKind[]));
    await withAdapter(
      async (adapter, events) => {
        if (outcome === "rejection")
          vi.spyOn(captured.sessions[0]!, "prompt").mockRejectedValueOnce(
            new Error("prompt rejected"),
          );
        const turn = await send(adapter);
        if (outcome === "cancel") {
          await waitFor(() => expect(captured.sessions[0]!.isRetrying).toBe(true));
          await Effect.runPromise(adapter.interruptTurn(threadId, turn.turnId));
        }
        await waitFor(() => expect(completions(events)).toHaveLength(1));
        if (outcome === "cancel") {
          expect(credentials.cancelSessionTurnRequests).toHaveBeenCalledExactlyOnceWith(
            "lease-1",
            turn.turnId,
          );
          // Interrupt already revoked this lease; terminal retirement is idempotent.
          expect(credentials.retireSessionTurn).not.toHaveBeenCalled();
        } else {
          expect(credentials.retireSessionTurn).toHaveBeenCalledExactlyOnceWith(
            "lease-1",
            turn.turnId,
          );
        }
        expect(credentials.revokeSessionToken).toHaveBeenCalledExactlyOnceWith("lease-1");
        expect(credentials.connectionForThread).toHaveBeenCalledTimes(2);
        await expectNextTurn(adapter, events, turn.turnId);
        expect(credentials.retireSessionTurn).toHaveBeenLastCalledWith(
          "lease-2",
          completions(events)[1]!.turnId,
        );
        expect(
          credentials.revokeSessionToken.mock.calls.filter(([token]) => token === "lease-1"),
        ).toHaveLength(1);
      },
      outcome === "cancel" ? 60_000 : 1,
      credentials,
    );
  },
);

it("does not reuse a previous provider error for a handled extension command", async () => {
  captured.extensions.push((pi) => {
    pi.registerCommand("noop", { description: "No inference", handler: async () => {} });
  });
  const calls = responses("error", "error");
  await withAdapter(async (adapter, events) => {
    await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(completions(events)[0]).toMatchObject({ payload: { state: "failed" } });
    const command = await Effect.runPromise(adapter.sendTurn({ threadId, input: "/noop" }));
    await waitFor(() => expect(completions(events)).toHaveLength(2));
    expect(completions(events)[1]).toMatchObject({
      turnId: command.turnId,
      payload: { state: "completed" },
    });
    expect(calls()).toBe(2);
  }, 1);
});

it("cancels retry and queued steering before awaiting gateway teardown drainage", async () => {
  const credentials = gatewayCredentials();
  let drain!: () => void;
  credentials.cancelSessionTurnRequests.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        drain = resolve;
      }),
  );
  const calls = responses("error", "until-abort");
  await withAdapter(
    async (adapter, events) => {
      const turn = await send(adapter);
      const session = captured.sessions[0]!;
      await waitFor(() => expect(session.isRetrying).toBe(true));
      await Effect.runPromise(
        adapter.steerTurn!({ threadId, input: "Do not restart this queued work" }),
      );
      const stopped = Effect.runPromise(adapter.stopSession(threadId));
      try {
        await waitFor(() => expect(credentials.cancelSessionTurnRequests).toHaveBeenCalled());
        const sendDuringStop = Effect.runPromise(
          adapter
            .sendTurn({ threadId, input: "Must not restart during teardown" })
            .pipe(Effect.match({ onFailure: (error) => error, onSuccess: () => null })),
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        drain();
        await stopped;
        expect(await sendDuringStop).toMatchObject({
          _tag: "ProviderAdapterSessionNotFoundError",
        });
        await waitFor(() => expect(session.isIdle).toBe(true));
        expect(calls()).toBe(1);
        expect(session.pendingMessageCount).toBe(0);
      } finally {
        drain();
        await stopped;
      }
      await waitFor(() =>
        expect(events.some((event) => event.type === "session.exited")).toBe(true),
      );
      expect(completions(events)).toHaveLength(1);
      expect(completions(events)[0]).toMatchObject({
        turnId: turn.turnId,
        payload: { state: "interrupted" },
      });
    },
    100,
    credentials,
  );
});

it("keeps Computer schemas out of idle model requests and refreshes them on resume", async () => {
  responses("success", "success", "success", "success");
  const grants = new Map<string, boolean>();
  let sequence = 0;
  const credentials: AgentGatewayCredentialsShape = {
    ...gatewayCredentials(),
    connectionForThread: (_threadId, _provider, options) => {
      const bearerToken = `projection-${++sequence}`;
      grants.set(
        `Bearer ${bearerToken}`,
        options?.additionalCapabilities?.includes("computer:control") === true,
      );
      return { url: "http://127.0.0.1:3773/mcp", bearerToken };
    },
  };
  const computer = {
    name: "computer_run",
    description: "Run known desktop steps.",
    inputSchema: {
      type: "object",
      properties: { steps: { type: "array", items: { type: "object" } } },
      required: ["steps"],
    },
  };
  const requiredComputerTools = [
    computer,
    ...["computer_get_state", "computer_click", "computer_press_key"].map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: {} },
    })),
  ];
  const fetch: AgentGatewayMcpFetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    const enabled = grants.get(new Headers(init?.headers).get("Authorization") ?? "") === true;
    return Response.json({
      jsonrpc: "2.0",
      id: body.id,
      result: {
        tools: [
          {
            name: "synara_list_threads",
            description: "List threads",
            inputSchema: { type: "object", properties: {} },
          },
          ...(enabled ? requiredComputerTools : []),
        ],
      },
    });
  };
  await withAdapter(
    async (adapter, events, cwd) => {
      const sessionId = captured.sessions[0]!.sessionId;
      const sessionFile = captured.sessions[0]!.sessionFile;
      expect(sessionFile).toBeTruthy();
      for (const [index, enabled] of [false, true, true, false].entries()) {
        if (index === 1 || index === 3) {
          const session = (await Effect.runPromise(adapter.listSessions()))[0]!;
          await Effect.runPromise(adapter.stopSession(threadId));
          await Effect.runPromise(
            adapter.startSession({
              threadId,
              cwd,
              runtimeMode: "full-access",
              providerOptions: { pi: { agentDir: cwd } },
              modelSelection: { provider: "pi", model: "openai/gpt-4o" },
              resumeCursor: session.resumeCursor,
              enableComputerControl: enabled,
            }),
          );
          const resumed = captured.sessions.at(-1)!;
          expect(resumed.sessionId).toBe(sessionId);
          expect(resumed.sessionFile).toBe(sessionFile);
          expect(resumed.messages.filter((message) => message.role === "assistant")).toHaveLength(
            index,
          );
        }
        await send(adapter);
        await waitFor(() => expect(completions(events)).toHaveLength(index + 1));
        // This is the real SDK's model request, after tool installation and
        // credential rotation, rather than the gateway's tools/list response.
        const modelTools = captured.modelTools.at(-1)!;
        const computerTools = modelTools.filter((tool) => tool.name.startsWith("computer_"));
        const descriptorCharacters = computerTools
          .map((tool) => JSON.stringify(tool))
          .join("").length;
        expect(computerTools.map((tool) => tool.name)).toEqual(
          enabled
            ? [
                ...requiredComputerTools.map((tool) => tool.name),
                ...SYNARA_COMPUTER_TOOL_NAMES.filter(
                  (name) => !requiredComputerTools.some((tool) => tool.name === name),
                ),
              ]
            : [],
        );
        if (enabled) {
          expect(computerTools[0]!.parameters).toEqual(computer.inputSchema);
          expect(descriptorCharacters).toBeGreaterThan(0);
        } else {
          expect(descriptorCharacters).toBe(0);
        }
        expect(modelTools.some((tool) => tool.name === "synara_list_threads")).toBe(true);
      }
      expect(captured.sessions).toHaveLength(3);
      expect(events.filter((event) => event.type === "runtime.error")).toHaveLength(0);
      expect(
        events.filter(
          (event) =>
            event.type === "runtime.warning" &&
            event.payload.message.includes("gateway tool catalog changed after rotation"),
        ),
      ).toHaveLength(0);
    },
    1,
    credentials,
    { enableComputerControl: false },
    fetch,
  );
});

it("separates assistant and reasoning messages across a real SDK tool loop", async () => {
  const calls = responses("tool", "success");
  await withAdapter(async (adapter, events) => {
    const turn = await send(adapter);
    await waitFor(() => expect(completions(events)).toHaveLength(1));
    expect(calls()).toBe(2);
    const toolStart = events.findIndex(
      (event) => event.type === "item.started" && event.itemId === "pi-tool-read-settings",
    );
    expect(toolStart).toBeGreaterThan(-1);
    for (const itemType of ["assistant_message", "reasoning"] as const) {
      const started = events.filter(
        (event) => event.type === "item.started" && event.payload.itemType === itemType,
      );
      const completed = events.filter(
        (event) => event.type === "item.completed" && event.payload.itemType === itemType,
      );
      expect(started).toHaveLength(2);
      expect(completed).toHaveLength(2);
      expect(started[0]!.itemId).not.toBe(started[1]!.itemId);
      expect(events.indexOf(completed[0]!)).toBeLessThan(toolStart);
      expect(events.indexOf(started[1]!)).toBeGreaterThan(toolStart);
      for (const [index, start] of started.entries()) {
        expect(completed[index]).toMatchObject({
          itemId: start.itemId,
          turnId: turn.turnId,
          payload: { status: "completed" },
        });
        expect(
          events.filter((event) => event.type === "content.delta" && event.itemId === start.itemId),
        ).toHaveLength(1);
      }
    }
  });
});
