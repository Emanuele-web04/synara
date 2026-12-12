import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import {
  DESIGN_CANVAS_PRO_REQUIRED_MESSAGE,
  ProjectId,
  ProviderKind,
  ThreadId,
  TurnId,
  type OrchestrationThreadShell,
} from "@synara/contracts";
import {
  SYNARA_DESKTOP_BUNDLE_ID_ENV,
  SYNARA_PRODUCTION_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import { Deferred, Effect, Fiber, Option } from "effect";
import { vi } from "vitest";

import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { buildPiAgentGatewayCustomTools } from "../provider/Layers/PiAdapter.ts";
import { makeAgentGatewayBrowserTools } from "./browserTools.ts";
import { BrowserHostRpcError } from "../browserAutomation/browserHostRpcClient.ts";
import { makeAgentGatewayKanbanTools } from "./kanbanTools.ts";
import { makeAgentGatewaySessionRegistry } from "./Layers/AgentGatewaySessionRegistry.ts";
import type { AgentGatewayCredentialsShape } from "./Services/AgentGatewayCredentials.ts";
import { makeAgentGatewayInFlightRequestRegistry } from "./inFlightRequestRegistry.ts";
import { makeAgentGatewayMcpTransport } from "./mcpTransport.ts";
import { RUN_CODE_TOOL_NAME } from "./codeModeTool.ts";
import {
  CALL_TOOL_TOOL_NAME,
  FIND_TOOLS_TOOL_NAME,
  TOOL_FALLBACK_DEFINITIONS,
} from "./toolFallback.ts";
import { FALLBACK_OBJECT_DESCRIPTION } from "./sanitizeToolInputSchema.ts";
import { countSchemaKeyOccurrences, isJsonRecord } from "./schemaTestUtils.ts";
import {
  acquireAgentGatewaySessionLease,
  AGENT_GATEWAY_NO_CAPABILITIES,
  type AgentGatewayCapabilityInput,
  type AgentGatewaySessionLease,
  type AgentGatewaySessionLeaseOptions,
} from "./sessionLease.ts";
import { GatewayToolError, type ToolEntry } from "./toolRuntime.ts";
import { makeCanvasLibraryTools } from "./canvasLibraryTools.ts";
import { DESIGN_CANVAS_OPT_IN_ENV } from "../designCanvasAccess.ts";
import { registerProEntitlement } from "../proEntitlementRegistry.ts";

const NOW = "2026-07-22T03:00:00.000Z";

const WORKSPACE_PATHS = { homeDir: "/home/tester", chatWorkspaceRoot: "/home/tester/chats" };

/** Minimal ordinary-project row for the board snapshot fixtures. */
const projectRow = (projectId: string) => ({
  id: ProjectId.makeUnsafe(projectId),
  title: "Project A",
  kind: "project" as const,
  workspaceRoot: "/repos/Project A",
});

/**
 * Wire a kanban tool against the transport harness with the standard test
 * helpers; `helpers` overrides only what a scenario needs to observe.
 */
function makeKanbanTool(
  name: string,
  threads: ReadonlyArray<OrchestrationThreadShell>,
  helpers: Partial<Parameters<typeof makeAgentGatewayKanbanTools>[0]["helpers"]> = {},
): ToolEntry {
  return makeAgentGatewayKanbanTools({
    snapshotQuery: {
      getShellSnapshot: () =>
        Effect.succeed({ projects: [projectRow("project-a")], threads: [...threads] }),
    } as unknown as ProjectionSnapshotQueryShape,
    workspacePaths: WORKSPACE_PATHS,
    now: () => Date.parse(NOW),
    helpers: {
      requireThreadShell: (threadId) =>
        Effect.succeed(threads.find((thread) => String(thread.id) === threadId) ?? threads[0]!),
      assertCallerMayDriveThread: () => Effect.void,
      runCreateThreads: (() => Effect.succeed({ content: [] })) as never,
      startTurn: (() => Effect.succeed({})) as never,
      interruptTurn: (() => Effect.succeed({ sequence: 7 })) as never,
      ...helpers,
    },
  }).find((entry) => entry.definition.name === name)!;
}

function makeThread(threadId: string, provider: ProviderKind = "codex"): OrchestrationThreadShell {
  return {
    id: ThreadId.makeUnsafe(threadId),
    projectId: ProjectId.makeUnsafe("project-mcp-cancellation"),
    title: threadId,
    modelSelection: {
      provider,
      model: "gpt-5.6-sol",
    } as OrchestrationThreadShell["modelSelection"],
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: null,
    worktreePath: null,
    associatedWorktreePath: null,
    associatedWorktreeBranch: null,
    associatedWorktreeRef: null,
    createBranchFlowCompleted: false,
    isPinned: false,
    parentThreadId: null,
    subagentAgentId: null,
    subagentNickname: null,
    subagentRole: null,
    forkSourceThreadId: null,
    sidechatSourceThreadId: null,
    lastKnownPr: null,
    latestTurn: {
      turnId: TurnId.makeUnsafe(`turn-${threadId}`),
      state: "running",
      requestedAt: NOW,
      startedAt: NOW,
      completedAt: null,
      assistantMessageId: null,
    },
    latestUserMessageAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    handoff: null,
    session: null,
  };
}

export interface McpTransportTestDenial {
  readonly toolName: string;
  readonly requiredCapability: string;
  readonly callerThreadId: string;
  readonly callerTurnId: string | null;
}

function makeTransport(input: {
  readonly tools: ReadonlyArray<ToolEntry>;
  readonly threads: ReadonlyArray<OrchestrationThreadShell>;
  readonly leaseCapabilities?: AgentGatewayCapabilityInput;
  /** Thread ids that hold a session lease but no longer exist in the snapshot. */
  readonly ghostThreads?: ReadonlyArray<string>;
  /** Computer family names threaded to the transport (absent from tools). */
  readonly computerToolNames?: ReadonlyArray<string>;
  readonly onCapabilityDenied?: (denial: McpTransportTestDenial) => Effect.Effect<void>;
  readonly provider?: ProviderKind;
  readonly agentCodeMode?: boolean;
}) {
  const threads = new Map(input.threads.map((thread) => [String(thread.id), thread]));
  let nextSession = 0;
  let nextRandomPartIsSession = true;
  const sessionRegistry = makeAgentGatewaySessionRegistry({
    randomId: () => {
      if (nextRandomPartIsSession) {
        nextSession += 1;
        nextRandomPartIsSession = false;
        return `session-${nextSession}`;
      }
      nextRandomPartIsSession = true;
      return `token-${nextSession}`;
    },
  });
  const inFlightRequests = makeAgentGatewayInFlightRequestRegistry();
  const credentials = {
    verifySession: sessionRegistry.verify,
    bindWriteAuthority: sessionRegistry.bindWriteAuthority,
    verifyWriteAuthority: sessionRegistry.verifyWriteAuthority,
    registerInFlightRequest: inFlightRequests.register,
    cancelInFlightRequests: inFlightRequests.cancel,
    cancelSessionTurnRequests: (token: string, turnId: string) => {
      const session = sessionRegistry.verify(token);
      return session
        ? inFlightRequests.cancelTurn(session.sessionKey, turnId).settled
        : Promise.resolve();
    },
    retireSessionTurn: (token: string, turnId: string) => {
      const session = sessionRegistry.verify(token);
      if (!session) return Promise.resolve();
      sessionRegistry.retireWriteAuthority(token, turnId);
      return inFlightRequests.cancelTurn(session.sessionKey, turnId).settled;
    },
    revokeSessionToken: (token: string) => {
      const session = sessionRegistry.verify(token);
      sessionRegistry.revoke(token);
      if (session) inFlightRequests.revokeSession(session.sessionKey);
    },
    connectionForThread: (
      threadId: ThreadId,
      _provider: unknown,
      options?: AgentGatewaySessionLeaseOptions,
    ) => {
      const issued = sessionRegistry.issue(threadId, input.provider ?? "codex", options);
      return {
        url: "http://127.0.0.1:48123/mcp",
        bearerToken: issued.token,
      };
    },
  } as unknown as AgentGatewayCredentialsShape;
  const tokenAliases = new Map<string, string>();
  const sessionKeyAliases = new Map<string, string>();
  const leases = new Map<string, AgentGatewaySessionLease>();
  const startRuntime = (threadId: string, tokenAlias: string): AgentGatewaySessionLease => {
    const lease = acquireAgentGatewaySessionLease(
      credentials,
      ThreadId.makeUnsafe(threadId),
      input.provider ?? "codex",
      input.leaseCapabilities ?? AGENT_GATEWAY_NO_CAPABILITIES,
    );
    if (!lease) throw new Error("Expected gateway session lease");
    tokenAliases.set(tokenAlias, lease.connection.bearerToken);
    const session = sessionRegistry.verify(lease.connection.bearerToken);
    if (!session) throw new Error("Expected registered gateway session");
    sessionKeyAliases.set(`session-${leases.size + 1}`, session.sessionKey);
    leases.set(threadId, lease);
    return lease;
  };
  input.threads.forEach((thread, index) => {
    startRuntime(String(thread.id), `token-${index + 1}`);
  });
  (input.ghostThreads ?? []).forEach((threadId, index) => {
    startRuntime(threadId, `token-ghost-${index + 1}`);
  });
  const snapshotQuery = {
    getThreadShellById: (threadId: ThreadId) =>
      Effect.succeed(Option.fromNullishOr(threads.get(String(threadId)))),
  } as unknown as ProjectionSnapshotQueryShape;

  const transport = makeAgentGatewayMcpTransport({
    credentials,
    snapshotQuery,
    tools: input.tools,
    instructions: "test",
    agentCodeMode: input.agentCodeMode,
    requireThreadShell: (threadId) => {
      const thread = threads.get(threadId);
      return thread ? Effect.succeed(thread) : Effect.fail(new Error("missing thread"));
    },
    ...(input.onCapabilityDenied ? { onCapabilityDenied: input.onCapabilityDenied } : {}),
    ...(input.computerToolNames
      ? {
          isComputerToolName: (toolName: string) => input.computerToolNames!.includes(toolName),
          computerControlCapability: "computer:control" as const,
        }
      : {}),
  });
  return Object.assign(transport, {
    resolveToken: (token: string) => tokenAliases.get(token) ?? token,
    cancelTurn: (sessionKey: string, turnId: string) =>
      inFlightRequests.cancelTurn(sessionKeyAliases.get(sessionKey) ?? sessionKey, turnId),
    setThreadTurnState: (
      threadId: string,
      state: "running" | "completed" | "error" | "interrupted",
    ) => {
      const thread = threads.get(threadId);
      if (!thread?.latestTurn) return;
      threads.set(threadId, {
        ...thread,
        latestTurn: {
          ...thread.latestTurn,
          state,
          completedAt: state === "running" ? null : NOW,
        },
      });
    },
    completeTurnAndRestartRuntime: async (
      threadId: string,
      completedTurnId: string,
      replacementTokenAlias: string,
    ) => {
      const outgoing = leases.get(threadId);
      if (!outgoing) throw new Error("Expected outgoing gateway session lease");
      await outgoing.retireTurn(completedTurnId);
      outgoing.release();
      startRuntime(threadId, replacementTokenAlias);
    },
    setThreadTurn: (threadId: string, turnId: string) => {
      const thread = threads.get(threadId);
      if (!thread?.latestTurn) return;
      threads.set(threadId, {
        ...thread,
        latestTurn: {
          ...thread.latestTurn,
          turnId: TurnId.makeUnsafe(turnId),
          state: "running",
          completedAt: null,
        },
      });
    },
  });
}

const post = (transport: ReturnType<typeof makeTransport>, token: string, body: unknown) =>
  transport({ authorizationHeader: `Bearer ${transport.resolveToken(token)}`, body });

describe("makeAgentGatewayMcpTransport cancellation", () => {
  it.effect(
    "rejects turn A's credential after production completion and restart admit turn B",
    () =>
      Effect.gen(function* () {
        let handlerCalls = 0;
        const transport = makeTransport({
          threads: [makeThread("thread-rotated")],
          tools: [
            {
              definition: {
                name: "browser_click",
                description: "test",
                inputSchema: { type: "object" },
              },
              requiredCapability: "browser:control",
              requiresActiveTurn: true,
              handler: () => {
                handlerCalls += 1;
                return Effect.succeed({ content: [{ type: "text" as const, text: "ok" }] });
              },
            },
          ],
        });
        yield* Effect.promise(() =>
          transport.completeTurnAndRestartRuntime(
            "thread-rotated",
            "turn-thread-rotated",
            "token-b",
          ),
        );
        transport.setThreadTurn("thread-rotated", "turn-b");
        const body = {
          jsonrpc: "2.0",
          id: "browser-click",
          method: "tools/call",
          params: { name: "browser_click", arguments: {} },
        };

        const lateA = yield* post(transport, "token-1", body);
        assert.equal(lateA.status, 401);
        const turnB = yield* post(transport, "token-b", body);
        assert.equal(turnB.status, 200);
        assert.equal(handlerCalls, 1);
      }),
  );

  it.effect(
    "cancels a detached MCP call by gateway session and turn without a client notification",
    () =>
      Effect.gen(function* () {
        const hostStarted = yield* Deferred.make<void>();
        const hostAbortObserved = yield* Deferred.make<void>();
        let hostCalls = 0;
        const browserRun = makeAgentGatewayBrowserTools({
          available: true,
          execute: () => {
            hostCalls += 1;
            return Effect.tryPromise({
              try: (signal) => {
                return new Promise<never>((_resolve, reject) => {
                  signal.addEventListener(
                    "abort",
                    () => {
                      Deferred.doneUnsafe(hostAbortObserved, Effect.void);
                      reject(new Error("browser host request aborted"));
                    },
                    { once: true },
                  );
                  // Wake the Stop path before tryPromise returns, reproducing
                  // the re-entrant window where a direct interrupt would miss
                  // Effect's not-yet-installed AbortController finalizer.
                  Deferred.doneUnsafe(hostStarted, Effect.void);
                });
              },
              catch: (error) => new BrowserHostRpcError("transport", String(error)),
            });
          },
        }).find((tool) => tool.definition.name === "browser_run");
        assert.isDefined(browserRun);
        const transport = makeTransport({
          threads: [makeThread("thread-detached")],
          tools: [browserRun!],
        });
        const body = {
          jsonrpc: "2.0",
          id: "detached-browser-wait",
          method: "tools/call",
          params: {
            name: "browser_run",
            arguments: {
              tabId: "53756993-1de8-47a5-82c9-e00766199802",
              code: 'await page.getByText("STOP_SENTINEL_NEVER_APPEARS").waitFor(); return true;',
              timeoutMs: 30_000,
            },
          },
        };

        const request = yield* post(transport, "token-1", body).pipe(Effect.forkChild);
        yield* Deferred.await(hostStarted);

        const cancellation = transport.cancelTurn("session-1", "turn-thread-detached");
        assert.equal(cancellation.count, 1);
        yield* Effect.promise(() => cancellation.settled);
        yield* Deferred.await(hostAbortObserved);
        assert.deepEqual(yield* Fiber.join(request), { status: 202 });

        // A detached cell can race and issue the request after Stop. The turn
        // tombstone must reject it before the handler starts.
        assert.deepEqual(yield* post(transport, "token-1", { ...body, id: "late-request" }), {
          status: 202,
        });
        transport.setThreadTurnState("thread-detached", "interrupted");
        const afterProjectionSettled = yield* post(transport, "token-1", {
          ...body,
          id: "after-turn-terminal",
        });
        assert.equal(afterProjectionSettled.status, 200);
        assert.equal(hostCalls, 1);
      }).pipe(Effect.timeout("2 seconds")),
  );

  it.effect("cleans a completed request before the same JSON-RPC id is reused", () =>
    Effect.gen(function* () {
      const transport = makeTransport({
        threads: [makeThread("thread-reuse")],
        tools: [
          {
            definition: {
              name: "unused",
              description: "unused",
              inputSchema: { type: "object" },
            },
            requiredCapability: "thread:read",
            handler: () => Effect.never,
          },
        ],
      });
      const ping = { jsonrpc: "2.0", id: "reusable", method: "ping" };

      for (let iteration = 0; iteration < 25; iteration += 1) {
        const response = yield* post(transport, "token-1", ping);
        assert.deepEqual(response, {
          status: 200,
          body: { jsonrpc: "2.0", id: "reusable", result: {} },
        });
      }
    }).pipe(Effect.timeout("2 seconds")),
  );

  it.effect(
    "interrupts only the matching session request and keeps a following ping responsive",
    () =>
      Effect.gen(function* () {
        const startedOne = yield* Deferred.make<void>();
        const startedTwo = yield* Deferred.make<void>();
        const interruptedOne = yield* Deferred.make<void>();
        const interruptedTwo = yield* Deferred.make<void>();
        const releaseFirstCleanup = yield* Deferred.make<void>();
        const tool: ToolEntry = {
          definition: {
            name: "slow",
            description: "Wait until cancelled",
            inputSchema: { type: "object" },
          },
          requiredCapability: "thread:read",
          handler: (_args, context) => {
            const first = context.callerSessionKey.endsWith(":session-1");
            return Deferred.succeed(first ? startedOne : startedTwo, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.gen(function* () {
                  yield* Deferred.succeed(first ? interruptedOne : interruptedTwo, undefined);
                  if (first) yield* Deferred.await(releaseFirstCleanup);
                }),
              ),
            );
          },
        };
        const transport = makeTransport({
          tools: [tool],
          threads: [makeThread("thread-one"), makeThread("thread-two")],
        });
        const slowBody = {
          jsonrpc: "2.0",
          id: "shared-id",
          method: "tools/call",
          params: { name: "slow", arguments: {} },
        };
        const requestOne = yield* post(transport, "token-1", slowBody).pipe(Effect.forkChild);
        const requestTwo = yield* post(transport, "token-2", slowBody).pipe(Effect.forkChild);
        yield* Deferred.await(startedOne);
        yield* Deferred.await(startedTwo);

        const cancellation = yield* post(transport, "token-1", {
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: "shared-id", reason: "test" },
        });
        assert.deepEqual(cancellation, { status: 202 });
        yield* Deferred.await(interruptedOne);
        assert.isUndefined(yield* Deferred.poll(interruptedTwo));

        const ping = yield* post(transport, "token-1", {
          jsonrpc: "2.0",
          id: "ping-after-cancel",
          method: "ping",
        });
        assert.equal(ping.status, 200);
        assert.deepEqual(ping.body, {
          jsonrpc: "2.0",
          id: "ping-after-cancel",
          result: {},
        });
        assert.isUndefined(requestOne.pollUnsafe());
        yield* Deferred.succeed(releaseFirstCleanup, undefined);

        yield* post(transport, "token-2", {
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: "shared-id" },
        });
        yield* Deferred.await(interruptedTwo);
        assert.deepEqual(yield* Fiber.join(requestOne), { status: 202 });
        assert.deepEqual(yield* Fiber.join(requestTwo), { status: 202 });
      }).pipe(Effect.timeout("2 seconds")),
  );

  it.effect(
    "runs batch requests concurrently and applies cancellation without head-of-line blocking",
    () =>
      Effect.gen(function* () {
        const interrupted = yield* Deferred.make<void>();
        const transport = makeTransport({
          threads: [makeThread("thread-batch")],
          tools: [
            {
              definition: {
                name: "slow",
                description: "Wait until cancelled",
                inputSchema: { type: "object" },
              },
              requiredCapability: "thread:read",
              handler: () =>
                Effect.never.pipe(
                  Effect.onInterrupt(() =>
                    Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
                  ),
                ),
            },
          ],
        });

        const response = yield* post(transport, "token-1", [
          {
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: "slow-batch" },
          },
          {
            jsonrpc: "2.0",
            id: "slow-batch",
            method: "tools/call",
            params: { name: "slow", arguments: {} },
          },
          { jsonrpc: "2.0", id: "fast-batch", method: "ping" },
        ]);

        yield* Deferred.await(interrupted);
        assert.equal(response.status, 200);
        assert.deepEqual(response.body, [{ jsonrpc: "2.0", id: "fast-batch", result: {} }]);
      }).pipe(Effect.timeout("2 seconds")),
  );
});

const findToolOrThrow = (tools: ReadonlyArray<unknown>, name: string): Record<string, unknown> => {
  const found = tools.find((candidate) => isJsonRecord(candidate) && candidate.name === name);
  if (!isJsonRecord(found)) {
    throw new Error(`Expected tools/list to serve ${name}.`);
  }
  return found;
};

describe("makeAgentGatewayMcpTransport tools/list schema sanitization", () => {
  it.effect("serves sanitized schemas while keeping stored definitions dirty", () =>
    Effect.gen(function* () {
      const recursiveTool: ToolEntry = {
        definition: {
          name: "synara_recursive",
          description: "tool with a cyclic schema",
          inputSchema: {
            type: "object",
            properties: { payload: { $ref: "#/$defs/JsonValue" } },
            $defs: {
              JsonValue: {
                anyOf: [
                  { type: "string" },
                  { type: "array", items: { $ref: "#/$defs/JsonValue" } },
                ],
              },
            },
          },
        },
        requiredCapability: "thread:read",
        handler: () => Effect.succeed({ content: [{ type: "text" as const, text: "ok" }] }),
      };
      const transport = makeTransport({
        threads: [makeThread("thread-schema")],
        tools: [recursiveTool],
      });
      const response = yield* post(transport, "token-1", {
        jsonrpc: "2.0",
        id: "list-schemas",
        method: "tools/list",
      });
      assert.equal(response.status, 200);
      if (!isJsonRecord(response.body) || !isJsonRecord(response.body.result)) {
        throw new Error("Expected tools/list to answer with a result object.");
      }
      if (!Array.isArray(response.body.result.tools)) {
        throw new Error("Expected tools/list to answer with a tools array.");
      }
      const listed = findToolOrThrow(response.body.result.tools, "synara_recursive");
      assert.deepEqual(listed.inputSchema, {
        type: "object",
        properties: {
          payload: {
            type: "object",
            description: FALLBACK_OBJECT_DESCRIPTION,
          },
        },
      });
      assert.isAbove(countSchemaKeyOccurrences(recursiveTool.definition.inputSchema, "$ref"), 0);
    }),
  );
});

function listedTools(body: unknown): ReadonlyArray<Record<string, unknown>> {
  const result = (body as { result?: { tools?: ReadonlyArray<Record<string, unknown>> } }).result;
  return result?.tools ?? [];
}

describe("makeAgentGatewayMcpTransport tools/list", () => {
  const ok = () => Effect.succeed({ content: [{ type: "text" as const, text: "ok" }] });
  const catalog: ReadonlyArray<ToolEntry> = [
    {
      definition: {
        name: "synara_read_thread",
        description: "Read a thread",
        inputSchema: { type: "object" },
      },
      requiredCapability: "thread:read",
      handler: ok,
    },
    {
      definition: {
        name: "computer_click",
        description: "Click",
        inputSchema: { type: "object" },
        annotations: { title: "Click" },
        _meta: { "anthropic/alwaysLoad": true },
      },
      requiredCapability: "computer:control",
      handler: ok,
    },
  ];
  const listBody = { jsonrpc: "2.0", id: "list", method: "tools/list" };

  it.effect("advertises a compact catalog for every provider kind", () =>
    Effect.gen(function* () {
      for (const provider of ProviderKind.literals) {
        const transport = makeTransport({
          provider,
          threads: [makeThread("thread-code", provider)],
          tools: catalog,
          agentCodeMode: true,
        });
        const response = yield* post(transport, "token-1", listBody);
        const definitions = listedTools(response.body);
        assert.deepEqual(
          definitions.map((tool) => tool.name),
          [RUN_CODE_TOOL_NAME],
        );
        assert.isBelow(Buffer.byteLength(JSON.stringify(definitions)), 2_048);
      }
    }),
  );

  it.effect(
    "starts Pi Computer sessions with the compact catalog and preserves selected image results",
    () =>
      Effect.gen(function* () {
        const computerNames = [
          "computer_get_state",
          "computer_click",
          "computer_press_key",
          "computer_run",
        ];
        const toolCalls: string[] = [];
        const computerTools: ReadonlyArray<ToolEntry> = computerNames.map((name) => ({
          definition: { name, description: name, inputSchema: { type: "object" } },
          requiredCapability: "computer:control",
          handler: () =>
            Effect.sync(() => {
              toolCalls.push(name);
              return { content: [{ type: "image", data: "c3ludGhldGlj", mimeType: "image/png" }] };
            }),
        }));
        for (const enableComputerControl of [true, false]) {
          const transport = makeTransport({
            provider: "pi",
            threads: [makeThread("thread-code-pi", "pi")],
            tools: computerTools,
            leaseCapabilities: { enableComputerControl },
            agentCodeMode: true,
          });
          const fetch = async (_input: string | URL | Request, init?: RequestInit) => {
            const body: unknown = JSON.parse(String(init?.body));
            const response = await Effect.runPromise(
              transport({
                authorizationHeader: new Headers(init?.headers).get("Authorization") ?? undefined,
                body,
              }),
            );
            return Response.json(response.body, { status: response.status });
          };
          const build = () =>
            buildPiAgentGatewayCustomTools({
              connection: {
                url: "http://127.0.0.1:48123/mcp",
                bearerToken: transport.resolveToken("token-1"),
              },
              enableComputerControl: true,
              defineTool: (tool) => tool,
              fetch,
            });
          if (!enableComputerControl) {
            const denied = yield* Effect.flip(Effect.tryPromise(build));
            assert.include(String(denied.cause), "missing required Computer tools");
            continue;
          }
          const tools = yield* Effect.tryPromise(build);
          assert.deepEqual(
            tools.map((tool) => tool.name),
            [RUN_CODE_TOOL_NAME],
          );
          const codeTool = tools.find((tool) => tool.name === RUN_CODE_TOOL_NAME)!;
          const result = yield* Effect.tryPromise(() =>
            codeTool.execute(
              "call-image",
              { code: 'return (await tools.call("computer_get_state", {})).images;' },
              undefined,
              undefined,
              {} as never,
            ),
          );
          assert.equal(result.content.length, 2);
          assert.equal(result.content[0]?.type, "text");
          assert.deepEqual(result.content[1], {
            type: "image",
            data: "c3ludGhldGlj",
            mimeType: "image/png",
          });
        }
        assert.deepEqual(toolCalls, ["computer_get_state"]);
      }),
  );

  it.effect("returns a compact value after multiple calls through the ordinary dispatcher", () =>
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const read: ToolEntry = {
        ...catalog[0]!,
        handler: (args, context) =>
          Effect.sync(() => {
            calls.push({ args, id: context.jsonRpcRequestId, thread: context.callerThreadId });
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({ id: args.id, ignored: "x".repeat(2_000) }),
                },
              ],
            };
          }),
      };
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: [read],
        agentCodeMode: true,
      });
      const response = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: [
            'const a = await tools.call("synara_read_thread", { id: "a" });',
            'const b = await tools.call("synara_read_thread", { id: "b" });',
            "console.log(a.value.ignored);",
            "return [a.value.id, b.value.id];",
          ].join("\n"),
        }),
      );
      const result = (response.body as { result: { content: Array<{ text: string }> } }).result;
      assert.equal(result.content[0]?.text, '{"value":["a","b"]}');
      assert.deepEqual(calls, [
        { args: { id: "a" }, id: '["call-synara_run_code","code-mode",1]', thread: "thread-code" },
        { args: { id: "b" }, id: '["call-synara_run_code","code-mode",2]', thread: "thread-code" },
      ]);
    }),
  );

  it.effect("denies nested calls without the target capability or an active turn", () =>
    Effect.gen(function* () {
      let called = false;
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: [
          catalog[0]!,
          {
            ...catalog[1]!,
            requiresActiveTurn: true,
            handler: () =>
              Effect.sync(() => {
                called = true;
                return { content: [] };
              }),
          },
        ],
        agentCodeMode: true,
      });
      const response = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: 'const result = await tools.call("computer_click", {}); return result.value.error.code;',
        }),
      );
      assert.include(JSON.stringify(response.body), "capability_denied");
      assert.isFalse(called);

      transport.setThreadTurnState("thread-code", "completed");
      const retired = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: 'return await tools.call("computer_click", {});',
        }),
      );
      assert.include(JSON.stringify(retired.body), "caller_turn_inactive");
      assert.isFalse(called);
    }),
  );

  it.effect("drains only the retired turn's Code Mode program", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const cleanupStarted = yield* Deferred.make<void>();
      const releaseCleanup = yield* Deferred.make<void>();
      const otherStarted = yield* Deferred.make<void>();
      const releaseOther = yield* Deferred.make<void>();
      const read: ToolEntry = {
        ...catalog[0]!,
        handler: (_, context) =>
          context.callerThreadId === "thread-other-code"
            ? Deferred.succeed(otherStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseOther)),
                Effect.as({ content: [{ type: "text", text: "other turn finished" }] }),
              )
            : Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(
                  Deferred.succeed(cleanupStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseCleanup)),
                  ),
                ),
              ),
      };
      const transport = makeTransport({
        threads: [makeThread("thread-code"), makeThread("thread-other-code")],
        tools: [read],
        agentCodeMode: true,
      });
      const call = toolCallBody(RUN_CODE_TOOL_NAME, {
        code: 'return await tools.call("synara_read_thread", {});',
      });
      const pending = yield* post(transport, "token-1", call).pipe(Effect.forkChild);
      const other = yield* post(transport, "token-2", call).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Deferred.await(otherStarted);
      const mismatched = transport.cancelTurn("session-1", "turn-thread-other-code");
      const cancellation = transport.cancelTurn("session-1", "turn-thread-code");
      let acknowledged = false;
      const settled = cancellation.settled.then(() => {
        acknowledged = true;
      });
      yield* Deferred.await(cleanupStarted);
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
      const acknowledgedBeforeCleanup = acknowledged;
      yield* Deferred.succeed(releaseCleanup, undefined);
      yield* Effect.promise(() => settled);
      const otherWasRunning = other.pollUnsafe() === undefined;
      yield* Deferred.succeed(releaseOther, undefined);
      assert.equal(mismatched.count, 0);
      assert.equal(cancellation.count, 1);
      assert.isFalse(acknowledgedBeforeCleanup);
      assert.deepEqual(yield* Fiber.join(pending), { status: 202 });
      assert.isTrue(otherWasRunning);
      assert.include(JSON.stringify((yield* Fiber.join(other)).body), "other turn finished");
    }),
  );

  it.effect("limits the result delivered to the provider", () =>
    Effect.gen(function* () {
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: catalog,
        agentCodeMode: true,
      });
      const response = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, { code: 'return "x".repeat(30_000);' }),
      );
      assert.isBelow(Buffer.byteLength(JSON.stringify(response.body)), 9_216);
      assert.notInclude(JSON.stringify(response.body), "x".repeat(8_192));
    }),
  );

  it.effect("bounds the size and number of nested tool results", () =>
    Effect.gen(function* () {
      let calls = 0;
      const marker = "synthetic-private-value";
      const read: ToolEntry = {
        ...catalog[0]!,
        handler: (args) =>
          Effect.sync(() => {
            calls += 1;
            return {
              content: [
                {
                  type: "text",
                  text: args.large === true ? marker.repeat(9_000) : "ok",
                },
              ],
            };
          }),
      };
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: [read],
        agentCodeMode: true,
      });
      const oversized = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: 'return await tools.call("synara_read_thread", { large: true });',
        }),
      );
      assert.include(JSON.stringify(oversized.body), "Tool returned more than 128 KiB");
      assert.notInclude(JSON.stringify(oversized.body), marker);
      assert.equal(calls, 1);

      const limited = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: 'for (let i = 0; i < 65; i++) await tools.call("synara_read_thread", {});',
        }),
      );
      assert.include(
        JSON.stringify(limited.body),
        "A program can make at most 64 searches and calls.",
      );
      assert.equal(calls, 65);
    }),
  );

  it.effect("omits tools the caller's session was never granted", () =>
    Effect.gen(function* () {
      // A session without computer:control can never call these tools; listing
      // them would cost the model prompt tokens and a guaranteed denial.
      const transport = makeTransport({ threads: [makeThread("thread-plain")], tools: catalog });
      const response = yield* post(transport, "token-1", listBody);
      assert.equal(response.status, 200);
      assert.deepEqual(
        listedTools(response.body).map((tool) => tool.name),
        ["synara_read_thread"],
      );
    }),
  );

  it.effect("passes tool _meta through verbatim to a caller that holds the capability", () =>
    Effect.gen(function* () {
      const transport = makeTransport({
        threads: [makeThread("thread-computer")],
        tools: catalog,
        leaseCapabilities: { enableComputerControl: true },
      });
      const response = yield* post(transport, "token-1", listBody);
      assert.equal(response.status, 200);
      const tools = listedTools(response.body);
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ["synara_read_thread", "computer_click"],
      );
      assert.deepEqual(tools[1], {
        name: "computer_click",
        description: "Click",
        inputSchema: { type: "object" },
        annotations: { title: "Click" },
        _meta: { "anthropic/alwaysLoad": true },
      });
      // A tool that declares no _meta must not gain an empty one: an MCP client
      // is entitled to treat the key's absence as "no hints".
      assert.isFalse("_meta" in tools[0]!);
    }),
  );

  it.effect("withholds discovery-only tools from the list but still dispatches them", () =>
    Effect.gen(function* () {
      // The advertised catalog stays small on purpose: a tool marked
      // discoveryOnly is absent from tools/list yet reaches its handler on an
      // exact-name tools/call — capability and approval gates unchanged.
      const discoveryCatalog: ReadonlyArray<ToolEntry> = [
        ...catalog,
        {
          definition: {
            name: "computer_drag",
            description: "Drag",
            inputSchema: { type: "object" },
          },
          requiredCapability: "computer:control",
          discoveryOnly: true,
          handler: ok,
        },
      ];
      const transport = makeTransport({
        threads: [makeThread("thread-computer")],
        tools: discoveryCatalog,
        leaseCapabilities: { enableComputerControl: true },
      });
      const listResponse = yield* post(transport, "token-1", listBody);
      assert.equal(listResponse.status, 200);
      assert.deepEqual(
        listedTools(listResponse.body).map((tool) => tool.name),
        ["synara_read_thread", "computer_click"],
      );
      const callResponse = yield* post(transport, "token-1", toolCallBody("computer_drag"));
      assert.equal(callResponse.status, 200);
      assert.equal(
        (callResponse.body as { result: { content: Array<{ text: string }> } }).result.content[0]
          ?.text,
        "ok",
      );
    }),
  );
});

const toolCallBody = (name: string, args: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id: `call-${name}`,
  method: "tools/call",
  params: { name, arguments: args },
});

const okText = (text: string) => ({ content: [{ type: "text" as const, text }] });

const replyText = (body: unknown): string | undefined =>
  (body as { result?: { content?: Array<{ text?: string }> } }).result?.content?.[0]?.text;

const toolResultErrorOf = (response: { body?: unknown }): Record<string, unknown> => {
  const body = response.body as { result: { content: Array<{ text: string }> } };
  return JSON.parse(body.result.content[0]!.text) as Record<string, unknown>;
};

const rpcErrorOf = (response: { body?: unknown }): { code: number; message: string } =>
  (response.body as { error: { code: number; message: string } }).error;

const authorityDataOf = (response: { body?: unknown }): { code: string; retry: string } =>
  (response.body as { data: { code: string; retry: string } }).data;

describe("makeAgentGatewayMcpTransport capability truth", () => {
  const computerClick: ToolEntry = {
    definition: {
      name: "computer_click",
      description: "Click",
      inputSchema: { type: "object" },
    },
    requiredCapability: "computer:control",
    requiresActiveTurn: true,
    handler: () => Effect.succeed({ content: [{ type: "text" as const, text: "clicked" }] }),
  };

  it.effect(
    "checks turn authority before capability and keeps the denial hook silent on inactive turns",
    () =>
      Effect.gen(function* () {
        let handlerCalls = 0;
        const denials: Array<McpTransportTestDenial> = [];
        const transport = makeTransport({
          threads: [makeThread("thread-order")],
          tools: [
            {
              ...computerClick,
              handler: () => {
                handlerCalls += 1;
                return Effect.succeed({ content: [{ type: "text" as const, text: "clicked" }] });
              },
            },
          ],
          onCapabilityDenied: (denial) =>
            Effect.sync(() => {
              denials.push(denial);
            }),
        });
        // Active turn, missing capability: deny and surface exactly once.
        const denied = yield* post(transport, "token-1", toolCallBody("computer_click"));
        assert.equal(denied.status, 200);
        assert.equal(
          (toolResultErrorOf(denied).error as { code: string }).code,
          "capability_denied",
        );
        assert.equal(denials.length, 1);
        assert.equal(handlerCalls, 0);
        // Inactive turn, same missing capability: authority wins, hook stays silent.
        transport.setThreadTurnState("thread-order", "completed");
        const inactive = yield* post(transport, "token-1", {
          ...toolCallBody("computer_click"),
          id: "call-computer_click-inactive",
        });
        assert.equal(inactive.status, 200);
        assert.equal(
          (toolResultErrorOf(inactive).error as { code: string }).code,
          "caller_turn_inactive",
        );
        assert.equal(denials.length, 1);
        assert.equal(handlerCalls, 0);
      }),
  );

  it.effect("denies an in-catalog computer name with the hook and explicit capability", () =>
    Effect.gen(function* () {
      const denials: Array<McpTransportTestDenial> = [];
      const transport = makeTransport({
        threads: [makeThread("thread-denied")],
        // The computer tool is known to the family but absent from this catalog.
        tools: [],
        computerToolNames: ["computer_click"],
        onCapabilityDenied: (denial) =>
          Effect.sync(() => {
            denials.push(denial);
          }),
      });
      const response = yield* post(transport, "token-1", toolCallBody("computer_click"));
      assert.equal(response.status, 200);
      const error = toolResultErrorOf(response).error as {
        code: string;
        details: { requiredCapability: string };
      };
      assert.equal(error.code, "capability_denied");
      assert.equal(error.details.requiredCapability, "computer:control");
      assert.deepEqual(denials, [
        {
          toolName: "computer_click",
          requiredCapability: "computer:control",
          callerThreadId: "thread-denied",
          callerTurnId: "turn-thread-denied",
        },
      ]);
    }),
  );

  it.effect("keeps the denial hook silent for an unknown computer tool on an inactive turn", () =>
    Effect.gen(function* () {
      const denials: Array<McpTransportTestDenial> = [];
      const transport = makeTransport({
        threads: [makeThread("thread-quiet")],
        tools: [],
        computerToolNames: ["computer_click"],
        onCapabilityDenied: (denial) =>
          Effect.sync(() => {
            denials.push(denial);
          }),
      });
      transport.setThreadTurnState("thread-quiet", "completed");
      const response = yield* post(transport, "token-1", toolCallBody("computer_click"));
      assert.equal(response.status, 200);
      assert.equal(
        (toolResultErrorOf(response).error as { code: string }).code,
        "caller_turn_inactive",
      );
      assert.deepEqual(denials, []);
    }),
  );

  it.effect("reports structured authority codes with retry rules and never fires the hook", () =>
    Effect.gen(function* () {
      const denials: Array<McpTransportTestDenial> = [];
      const transport = makeTransport({
        threads: [
          makeThread("thread-authority"),
          {
            ...makeThread("thread-mismatch"),
            session: {
              threadId: ThreadId.makeUnsafe("thread-mismatch"),
              status: "running",
              providerName: "claudeAgent",
              runtimeMode: "full-access",
              activeTurnId: TurnId.makeUnsafe("turn-thread-mismatch"),
              lastError: null,
              updatedAt: NOW,
            },
          },
        ],
        ghostThreads: ["thread-ghost"],
        tools: [computerClick],
        computerToolNames: ["computer_click"],
        onCapabilityDenied: (denial) =>
          Effect.sync(() => {
            denials.push(denial);
          }),
      });
      const listBody = { jsonrpc: "2.0", id: "list", method: "tools/list" };
      const missing = yield* transport({ authorizationHeader: undefined, body: listBody });
      assert.equal(missing.status, 401);
      assert.deepEqual(authorityDataOf(missing), {
        code: "revoked-token",
        retry: "reauthenticate",
      });
      assert.include(rpcErrorOf(missing).message, "Do not retry with this token");
      const invalid = yield* transport({ authorizationHeader: "Bearer nope", body: listBody });
      assert.equal(invalid.status, 401);
      assert.deepEqual(authorityDataOf(invalid), {
        code: "revoked-token",
        retry: "reauthenticate",
      });
      const gone = yield* post(transport, "token-ghost-1", listBody);
      assert.equal(gone.status, 401);
      assert.deepEqual(authorityDataOf(gone), { code: "thread-gone", retry: "do-not-retry" });
      assert.include(rpcErrorOf(gone).message, "Do not retry");
      // token-2 leases thread-mismatch as codex, but the live session names claudeAgent.
      const mismatch = yield* post(transport, "token-2", listBody);
      assert.equal(mismatch.status, 401);
      assert.deepEqual(authorityDataOf(mismatch), {
        code: "provider-mismatch",
        retry: "re-lease",
      });
      assert.include(rpcErrorOf(mismatch).message, "Do not retry with this token");
      assert.deepEqual(denials, []);
    }),
  );
});

describe("makeAgentGatewayMcpTransport runtime availability", () => {
  const ok = () => Effect.succeed({ content: [{ type: "text" as const, text: "ok" }] });

  it.effect("withholds an unavailable tool from tools/list and refuses it by name", () =>
    Effect.gen(function* () {
      let available = false;
      let handlerCalls = 0;
      const transport = makeTransport({
        threads: [makeThread("thread-availability")],
        tools: [
          {
            definition: {
              name: "synara_paid",
              description: "paid",
              inputSchema: { type: "object" },
            },
            requiredCapability: "thread:read",
            unavailable: () =>
              available ? null : new GatewayToolError("pro_required", "Requires a plan."),
            handler: () => {
              handlerCalls += 1;
              return ok();
            },
          },
        ],
      });
      const list = { jsonrpc: "2.0", id: "list", method: "tools/list" };
      assert.deepEqual(listedTools((yield* post(transport, "token-1", list)).body), []);
      const refused = yield* post(transport, "token-1", toolCallBody("synara_paid"));
      assert.deepEqual(toolResultErrorOf(refused), {
        error: { code: "pro_required", message: "Requires a plan." },
      });
      assert.equal(handlerCalls, 0);

      available = true;
      assert.deepEqual(
        listedTools((yield* post(transport, "token-1", list)).body).map((tool) => tool.name),
        ["synara_paid"],
      );
      yield* post(transport, "token-1", toolCallBody("synara_paid"));
      assert.equal(handlerCalls, 1);
    }),
  );

  it.effect("offers agents the canvas tools only with Synara Pro or the development opt-in", () =>
    Effect.gen(function* () {
      const stateDir = yield* Effect.promise(() =>
        mkdtemp(path.join(tmpdir(), "synara-canvas-tools-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          vi.unstubAllEnvs();
          registerProEntitlement(undefined);
          await rm(stateDir, { recursive: true, force: true });
        }),
      );
      const thread = makeThread("thread-canvas");
      const tools = makeCanvasLibraryTools({
        stateDir,
        requireThreadShell: () => Effect.succeed(thread),
        resolveWorkspaceRoot: () => Effect.succeed(null),
      });
      const canvasNames = tools.map((tool) => tool.definition.name);
      assert.isAbove(canvasNames.length, 10);
      const transport = makeTransport({ threads: [thread], tools });
      const list = { jsonrpc: "2.0", id: "list", method: "tools/list" };

      vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "");
      assert.deepEqual(listedTools((yield* post(transport, "token-1", list)).body), []);
      const refused = yield* post(transport, "token-1", toolCallBody("synara_list_canvases"));
      assert.deepEqual(toolResultErrorOf(refused), {
        error: { code: "pro_required", message: DESIGN_CANVAS_PRO_REQUIRED_MESSAGE },
      });

      // A confirmed subscription offers them on a Stable host, where the opt-in is ignored.
      vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, SYNARA_PRODUCTION_BUNDLE_ID);
      vi.stubEnv(DESIGN_CANVAS_OPT_IN_ENV, "1");
      assert.deepEqual(listedTools((yield* post(transport, "token-1", list)).body), []);
      registerProEntitlement({
        current: () => ({ pro: true, reason: "pro", validUntil: null }),
        refresh: async () => {},
        signedOut: () => {},
        observe: () => {},
      });
      assert.sameMembers(
        listedTools((yield* post(transport, "token-1", list)).body).map((tool) => tool.name),
        canvasNames,
      );
      const listed = yield* post(transport, "token-1", toolCallBody("synara_list_canvases"));
      assert.notProperty(toolResultErrorOf(listed), "error");
    }).pipe(Effect.scoped),
  );
});

describe("makeAgentGatewayMcpTransport find-and-call fallback", () => {
  const listBody = { jsonrpc: "2.0", id: "list", method: "tools/list" };
  const handled: Array<Record<string, unknown>> = [];
  const catalog: ReadonlyArray<ToolEntry> = [
    {
      definition: {
        name: "synara_create_threads",
        description: "Create an exact batch of Synara threads.",
        inputSchema: { type: "object", properties: { threads: { type: "array" } } },
      },
      requiredCapability: "thread:read",
      handler: (args) =>
        Effect.sync(() => {
          handled.push(args);
          return { content: [{ type: "text" as const, text: "created" }] };
        }),
    },
    {
      definition: {
        name: "synara_wait_for_threads",
        description: "Wait for threads.",
        inputSchema: { type: "object" },
      },
      requiredCapability: "thread:read",
      handler: () => Effect.succeed({ content: [{ type: "text" as const, text: "waited" }] }),
    },
    {
      definition: { name: "computer_click", description: "Click", inputSchema: { type: "object" } },
      requiredCapability: "computer:control",
      handler: () => Effect.succeed({ content: [{ type: "text" as const, text: "clicked" }] }),
    },
  ];
  const textOf = (response: { body?: unknown }) =>
    (response.body as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
  const antigravity = (
    onCapabilityDenied?: (denial: McpTransportTestDenial) => Effect.Effect<void>,
  ) =>
    makeTransport({
      threads: [makeThread("thread-agy", "antigravity")],
      tools: catalog,
      provider: "antigravity",
      ...(onCapabilityDenied ? { onCapabilityDenied } : {}),
    });

  it.effect("advertises the fallback only to tool-budget providers, with small definitions", () =>
    Effect.gen(function* () {
      const agyNames = listedTools((yield* post(antigravity(), "token-1", listBody)).body).map(
        (tool) => tool.name,
      );
      assert.deepEqual(agyNames, [
        "synara_create_threads",
        "synara_wait_for_threads",
        FIND_TOOLS_TOOL_NAME,
        CALL_TOOL_TOOL_NAME,
      ]);
      const codex = makeTransport({ threads: [makeThread("thread-codex")], tools: catalog });
      const codexNames = listedTools((yield* post(codex, "token-1", listBody)).body).map(
        (tool) => tool.name,
      );
      assert.notInclude(codexNames, FIND_TOOLS_TOOL_NAME);
      assert.notInclude(codexNames, CALL_TOOL_TOOL_NAME);
      // Antigravity declares the smallest tools first until its budget is
      // spent; live runs kept tools up to ~690 bytes alongside connectors.
      for (const definition of TOOL_FALLBACK_DEFINITIONS) {
        assert.isBelow(JSON.stringify(definition).length, 600, definition.name);
      }
    }),
  );

  it.effect("finds names and schemas the caller may use, never ungranted ones", () =>
    Effect.gen(function* () {
      const transport = antigravity();
      const all = yield* post(transport, "token-1", toolCallBody(FIND_TOOLS_TOOL_NAME));
      assert.deepEqual(JSON.parse(textOf(all).content[0]!.text), {
        names: ["synara_create_threads", "synara_wait_for_threads"],
      });
      const exact = yield* post(
        transport,
        "token-1",
        toolCallBody(FIND_TOOLS_TOOL_NAME, { query: "synara_create_threads" }),
      );
      const tools = JSON.parse(textOf(exact).content[0]!.text).tools as Array<{
        name: string;
        inputSchema: { properties?: Record<string, unknown> };
      }>;
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ["synara_create_threads"],
      );
      assert.property(tools[0]!.inputSchema.properties, "threads");
      const words = yield* post(
        transport,
        "token-1",
        toolCallBody(FIND_TOOLS_TOOL_NAME, { query: "wait threads" }),
      );
      assert.deepEqual(
        (JSON.parse(textOf(words).content[0]!.text).tools as Array<{ name: string }>).map(
          (tool) => tool.name,
        ),
        ["synara_wait_for_threads"],
      );
      const hidden = yield* post(
        transport,
        "token-1",
        toolCallBody(FIND_TOOLS_TOOL_NAME, { query: "computer_click" }),
      );
      assert.isTrue(textOf(hidden).isError);
    }),
  );

  it.effect("dispatches by name through the ordinary gates", () =>
    Effect.gen(function* () {
      handled.length = 0;
      const denials: Array<McpTransportTestDenial> = [];
      const transport = antigravity((denial) =>
        Effect.sync(() => {
          denials.push(denial);
        }),
      );
      const created = yield* post(
        transport,
        "token-1",
        toolCallBody(CALL_TOOL_TOOL_NAME, {
          name: "synara_create_threads",
          arguments: { threads: [{ title: "one" }] },
        }),
      );
      assert.equal(textOf(created).content[0]!.text, "created");
      assert.deepEqual(handled, [{ threads: [{ title: "one" }] }]);

      // The capability check and denial hook see the real tool name.
      const denied = yield* post(
        transport,
        "token-1",
        toolCallBody(CALL_TOOL_TOOL_NAME, { name: "computer_click" }),
      );
      assert.equal((toolResultErrorOf(denied).error as { code: string }).code, "capability_denied");
      assert.deepEqual(
        denials.map((denial) => denial.toolName),
        ["computer_click"],
      );

      const unknown = yield* post(
        transport,
        "token-1",
        toolCallBody(CALL_TOOL_TOOL_NAME, { name: "synara_nope" }),
      );
      assert.isTrue(textOf(unknown).isError);
      assert.include(textOf(unknown).content[0]!.text, "Unknown tool");

      for (const name of [CALL_TOOL_TOOL_NAME, FIND_TOOLS_TOOL_NAME]) {
        const nested = yield* post(
          transport,
          "token-1",
          toolCallBody(CALL_TOOL_TOOL_NAME, { name }),
        );
        assert.isTrue(textOf(nested).isError);
      }
      const missing = yield* post(transport, "token-1", toolCallBody(CALL_TOOL_TOOL_NAME));
      assert.isTrue(textOf(missing).isError);
      assert.equal(handled.length, 1);
    }),
  );

  it.effect("rejects a fallback call from an inactive turn like a direct write", () =>
    Effect.gen(function* () {
      const transport = makeTransport({
        threads: [makeThread("thread-agy-idle", "antigravity")],
        provider: "antigravity",
        tools: [{ ...catalog[0]!, requiresActiveTurn: true }],
      });
      transport.setThreadTurnState("thread-agy-idle", "completed");
      const response = yield* post(
        transport,
        "token-1",
        toolCallBody(CALL_TOOL_TOOL_NAME, { name: "synara_create_threads" }),
      );
      assert.equal(
        (toolResultErrorOf(response).error as { code: string }).code,
        "caller_turn_inactive",
      );
    }),
  );
});

/** The decision a consent gate hands a parked call; resolved by the test. */
type ApprovalDecision = {
  readonly promise: Promise<unknown>;
  readonly resolve: (answer: unknown) => void;
};

/**
 * A nested call that needs approval parks the program: codeModeTool.ts suspends
 * the interpreter, then resumes it when the decision arrives. These tests drive
 * the decision by hand — no timers, no sleeps — and assert one resume for an
 * approve, a finished program for a deny, and no surviving request for a cancel.
 */
describe("makeAgentGatewayMcpTransport code mode approval pause", () => {
  const program = [
    'const result = await tools.call("computer_click", {});',
    "return { ok: result.ok, value: result.value };",
  ].join("\n");

  const approvalTool = (
    decision: ApprovalDecision,
    calls: { count: number },
    entered: Deferred.Deferred<void>,
  ): ToolEntry => ({
    definition: {
      name: "computer_click",
      description: "Click",
      inputSchema: { type: "object" },
    },
    requiredCapability: "computer:control",
    handler: (_args, context) =>
      Effect.gen(function* () {
        calls.count += 1;
        context.onApprovalWait?.(decision.promise);
        yield* Deferred.succeed(entered, undefined);
        const answer = yield* Effect.promise(() => decision.promise);
        return answer === "accept"
          ? { content: [{ type: "text" as const, text: "clicked" }] }
          : { content: [{ type: "text" as const, text: "denied" }], isError: true };
      }),
  });

  const pausedTransport = (
    decision: ApprovalDecision,
    calls: { count: number },
    entered: Deferred.Deferred<void>,
  ) =>
    makeTransport({
      threads: [makeThread("thread-code")],
      tools: [approvalTool(decision, calls, entered)],
      leaseCapabilities: { enableComputerControl: true },
      computerToolNames: ["computer_click"],
      agentCodeMode: true,
    });

  /** Let the interpreter reach its park point: the code schedules one immediate. */
  const reachParkPoint = () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
    });

  it.effect("parks the program, keeps its request in flight, and resumes exactly once", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const decision = Promise.withResolvers<unknown>();
      const calls = { count: 0 };
      const transport = pausedTransport(decision, calls, entered);
      const running = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, { code: program }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      yield* reachParkPoint();
      // Parked: the tool is parked on its decision and the request that owns it
      // is still in flight, which is the barrier a turn drain waits on.
      assert.isUndefined(running.pollUnsafe());
      assert.equal(calls.count, 1);

      decision.resolve("accept");
      const response = yield* Fiber.join(running);
      assert.equal(replyText(response.body), '{"value":{"ok":true,"value":"clicked"}}');
      // One invocation across the suspension: the interpreter resumed, so
      // nothing written before the paused call ran a second time.
      assert.equal(calls.count, 1);
      assert.equal(transport.cancelTurn("session-1", "turn-thread-code").count, 0);
    }),
  );

  it.effect("ends the program on a deny without a second resume", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const decision = Promise.withResolvers<unknown>();
      const calls = { count: 0 };
      const transport = pausedTransport(decision, calls, entered);
      const running = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, { code: program }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      yield* reachParkPoint();

      decision.resolve("deny");
      const response = yield* Fiber.join(running);
      // The refusal reaches the program as an ordinary tool result; it finishes
      // rather than retrying or resuming a second time.
      assert.equal(replyText(response.body), '{"value":{"ok":false,"value":"denied"}}');
      assert.equal(calls.count, 1);
      assert.equal(transport.cancelTurn("session-1", "turn-thread-code").count, 0);
    }),
  );

  it.effect("cancels a parked program and resumes nothing when the decision lands", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const decision = Promise.withResolvers<unknown>();
      const calls = { count: 0 };
      const transport = pausedTransport(decision, calls, entered);
      const running = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, { code: program }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      yield* reachParkPoint();

      const cancellation = transport.cancelTurn("session-1", "turn-thread-code");
      assert.equal(cancellation.count, 1);
      yield* Effect.promise(() => cancellation.settled);
      const drained = yield* Fiber.join(running);
      assert.equal(drained.status, 202);

      // The decision arrives after the program was cancelled: no resume, no
      // second tool run, and no request left holding a reference to the turn.
      decision.resolve("accept");
      yield* reachParkPoint();
      assert.equal(calls.count, 1);
      assert.equal(transport.cancelTurn("session-1", "turn-thread-code").count, 0);
    }),
  );
});

/**
 * Stopping is narrower than "any failure", and the tool description and
 * docs/code-mode.md say so: an ordinary failed call is a normal result the
 * program can inspect and continue past, while a failed input or observation
 * stops later mutations — even when the program ignores the failure or a denial
 * and keeps going.
 */
describe("makeAgentGatewayMcpTransport code mode failures", () => {
  const readTool = (input: { readonly onCall?: () => void } = {}): ToolEntry => ({
    definition: {
      name: "synara_read_thread",
      description: "Read a thread",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true },
    },
    requiredCapability: "thread:read",
    handler: (args) => {
      input.onCall?.();
      return Effect.succeed(
        args.fail === true
          ? { content: [{ type: "text" as const, text: "thread-not-found" }], isError: true }
          : { content: [{ type: "text" as const, text: "ok" }] },
      );
    },
  });

  const writeTool = (input: { readonly onCall: () => void }): ToolEntry => ({
    definition: {
      name: "synara_set_thread_title",
      description: "Rename a thread",
      inputSchema: { type: "object" },
    },
    requiredCapability: "thread:write",
    handler: () => {
      input.onCall();
      return Effect.succeed({ content: [{ type: "text" as const, text: "renamed" }] });
    },
  });

  const failingInputTool = (): ToolEntry => ({
    definition: {
      name: "computer_click",
      description: "Click",
      inputSchema: { type: "object" },
    },
    requiredCapability: "computer:control",
    handler: () =>
      Effect.succeed({
        content: [{ type: "text" as const, text: "no element at point" }],
        isError: true,
      }),
  });

  it.effect("continues after a failed ordinary call and reports it once", () =>
    Effect.gen(function* () {
      let calls = 0;
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: [readTool({ onCall: () => (calls += 1) })],
        agentCodeMode: true,
      });
      const response = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: [
            'const failed = await tools.call("synara_read_thread", { fail: true });',
            'const next = await tools.call("synara_read_thread", {});',
            "return { failed: failed.ok, error: failed.value, next: next.value };",
          ].join("\n"),
        }),
      );
      assert.equal(calls, 2);
      assert.equal(
        replyText(response.body),
        '{"value":{"failed":false,"error":"thread-not-found","next":"ok"}}',
      );
      assert.equal(replyText(response.body)?.split("thread-not-found").length, 2);
    }),
  );

  for (const failure of ["failed", "oversized"]) {
    it.effect(`stops later mutations after a ${failure} input result but still allows reads`, () =>
      Effect.gen(function* () {
        let writes = 0;
        let reads = 0;
        const transport = makeTransport({
          threads: [makeThread("thread-code")],
          tools: [
            readTool({ onCall: () => (reads += 1) }),
            writeTool({ onCall: () => (writes += 1) }),
            failure === "failed"
              ? failingInputTool()
              : {
                  ...failingInputTool(),
                  handler: () =>
                    Effect.succeed({
                      content: [{ type: "text" as const, text: "x".repeat(131072) }],
                    }),
                },
          ],
          leaseCapabilities: { enableComputerControl: true },
          computerToolNames: ["computer_click"],
          agentCodeMode: true,
        });
        const response = yield* post(
          transport,
          "token-1",
          toolCallBody(RUN_CODE_TOOL_NAME, {
            code: [
              'const click = await tools.call("computer_click", {});',
              'const read = await tools.call("synara_read_thread", {});',
              'const write = await tools.call("synara_set_thread_title", {});',
              "return { click: click.ok, read: read.value, write: write.value };",
            ].join("\n"),
          }),
        );
        assert.equal(reads, 1);
        // The mutation never reaches its handler: the failure invalidated the
        // state the click depended on, whether or not the program noticed.
        assert.equal(writes, 0);
        const value = JSON.parse(replyText(response.body)!) as {
          value: { click: boolean; read: string; write: string };
        };
        assert.isFalse(value.value.click);
        assert.equal(value.value.read, "ok");
        assert.include(value.value.write, "An earlier operation failed or consent was denied.");
      }),
    );
  }
  it.effect("stops later mutations after a denial the program ignores", () =>
    Effect.gen(function* () {
      const decision = Promise.withResolvers<unknown>();
      const entered = Promise.withResolvers<void>();
      let writes = 0;
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: [
          {
            definition: {
              name: "computer_click",
              description: "Click",
              inputSchema: { type: "object" },
            },
            requiredCapability: "computer:control",
            handler: (
              _args,
              context: { onApprovalWait?: (decision: Promise<unknown>) => void },
            ) => {
              context.onApprovalWait?.(decision.promise);
              entered.resolve();
              return Effect.promise(() => decision.promise).pipe(
                Effect.map(() => ({
                  content: [{ type: "text" as const, text: "denied" }],
                  isError: true,
                })),
              );
            },
          },
          writeTool({ onCall: () => (writes += 1) }),
        ],
        leaseCapabilities: { enableComputerControl: true },
        computerToolNames: ["computer_click"],
        agentCodeMode: true,
      });
      const running = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: [
            'await tools.call("computer_click", {});',
            'const write = await tools.call("synara_set_thread_title", {});',
            "return write.value;",
          ].join("\n"),
        }),
      ).pipe(Effect.forkChild);
      yield* Effect.promise(() => entered.promise);
      decision.resolve("deny");
      const response = yield* Fiber.join(running);
      assert.equal(writes, 0);
      assert.include(
        replyText(response.body),
        "An earlier operation failed or consent was denied.",
      );
    }),
  );
});

/**
 * A program reaches only the operations Synara owns. Provider-native spellings
 * (a shell, a patch writer, a provider's own task tool, a connector's tool) and
 * near-misses of a real Synara name are not skipped past the lookup: they are
 * refused with no handler behind them.
 */
describe("makeAgentGatewayMcpTransport code mode ownership", () => {
  it.effect("refuses provider-native names and never resolves an alias", () =>
    Effect.gen(function* () {
      const handled: string[] = [];
      const catalog: ReadonlyArray<ToolEntry> = [
        {
          definition: {
            name: "synara_read_thread",
            description: "Read a thread",
            inputSchema: { type: "object" },
          },
          requiredCapability: "thread:read",
          handler: () => {
            handled.push("synara_read_thread");
            return Effect.succeed(okText("ok"));
          },
        },
        {
          definition: {
            name: "computer_click",
            description: "Click",
            inputSchema: { type: "object" },
          },
          requiredCapability: "computer:control",
          handler: () => {
            handled.push("computer_click");
            return Effect.succeed(okText("clicked"));
          },
        },
      ];
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: catalog,
        leaseCapabilities: { enableComputerControl: true },
        computerToolNames: ["computer_click"],
        agentCodeMode: true,
      });
      const attempts = [
        "shell",
        "apply_patch",
        "bash",
        "Bash",
        "Read",
        "Edit",
        "update_plan",
        "mcp__github__create_issue",
        "synara_computer_click",
        "mcp__synara__computer_click",
        "SYNARA_READ_THREAD",
        "synara_read_thread ",
        "synara_shell",
      ];
      const response = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: [
            "const attempts = " + JSON.stringify(attempts) + ";",
            "const out = [];",
            "for (const name of attempts) {",
            "  const result = await tools.call(name, {});",
            "  out.push({ name, ok: result.ok, value: result.value });",
            "}",
            "return out;",
          ].join("\n"),
        }),
      );
      assert.deepEqual(handled, []);
      const results = JSON.parse(replyText(response.body)!) as {
        value: Array<{ name: string; ok: boolean; value: string }>;
      };
      for (const attempt of results.value) {
        assert.isFalse(attempt.ok, attempt.name);
        assert.include(attempt.value, "Unknown tool", attempt.name);
      }

      // Discovery cannot surface one either: an exact Synara name is the
      // positive control for the same search that finds no provider tool.
      const discovery = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: [
            'const native = await tools.find("shell");',
            'const real = await tools.find("synara_read_thread");',
            "return { native: native.value, real: real.value };",
          ].join("\n"),
        }),
      );
      const found = JSON.parse(replyText(discovery.body)!) as {
        value: {
          native: { tools?: ReadonlyArray<{ name: string }> };
          real: { tools?: ReadonlyArray<{ name: string }> };
        };
      };
      // Discovery in code mode answers with an empty list, not a near-miss, so a
      // provider-native name never enters a program's vocabulary.
      assert.deepEqual(found.value.native.tools, []);
      assert.equal(found.value.real.tools?.[0]?.name, "synara_read_thread");
      assert.deepEqual(handled, []);
    }),
  );

  it.effect("refuses recursion into the program's own tool", () =>
    Effect.gen(function* () {
      const transport = makeTransport({
        threads: [makeThread("thread-code")],
        tools: [
          {
            definition: {
              name: "synara_read_thread",
              description: "Read a thread",
              inputSchema: { type: "object" },
            },
            requiredCapability: "thread:read",
            handler: () => Effect.succeed(okText("ok")),
          },
        ],
        agentCodeMode: true,
      });
      const response = yield* post(
        transport,
        "token-1",
        toolCallBody(RUN_CODE_TOOL_NAME, {
          code: 'return await tools.call("synara_run_code", { code: "return 1;" });',
        }),
      );
      assert.include(
        replyText(response.body),
        "Use tools.find or call a catalog operation directly",
      );
    }),
  );
});
