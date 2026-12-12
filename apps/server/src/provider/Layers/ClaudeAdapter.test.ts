import { MixedScheduler, MaxOpsBeforeYield } from "effect/Scheduler";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  Options as ClaudeQueryOptions,
  HookInput,
  ModelInfo,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  ApprovalRequestId,
  ProviderItemId,
  ProviderRuntimeEvent,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { assert, describe, it } from "@effect/vitest";
import { assessClaudeCache } from "@synara/shared/claudeCache";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Queue,
  Random,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, vi } from "vitest";

import { attachmentRelativePath } from "../../attachmentStore.ts";
import { SYNARA_HARNESS_POLICY_MARKER } from "../../agentGateway/harnessPolicy.ts";
import {
  AgentGatewayCredentials,
  type AgentGatewayCredentialsShape,
} from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import { ServerConfig } from "../../config.ts";
import { MINIMUM_CLAUDE_AUTO_MODE_CLI_VERSION } from "../claudeCliVersion.ts";
import { claudeCacheForModel } from "../claudeCacheObservation.ts";
import { CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS } from "../claudeProcessEnv.ts";
import { ProviderAdapterRequestError, ProviderAdapterValidationError } from "../Errors.ts";
import {
  makeProviderModelDiscoveryCache,
  providerModelDiscoveryCacheKey,
} from "../providerModelDiscoveryCache.ts";
import { ClaudeAdapter, type ClaudeAdapterShape } from "../Services/ClaudeAdapter.ts";
import {
  buildEmbeddedClaudeSystemPromptAppend,
  claudeHomeEnvironment,
  makeClaudeAdapterLive as makeClaudeAdapterLiveBase,
  type ClaudeAdapterLiveOptions,
  type ClaudeOwnedProcess,
} from "./ClaudeAdapter.ts";
import { claudeIsolatedHomePath } from "../claudeEnvironment.ts";

vi.mock("effect", async (importOriginal) => {
  const actual = await importOriginal<typeof import("effect")>();
  return { ...actual, Queue: { ...actual.Queue } };
});

function makeClaudeAdapterLive(options?: ClaudeAdapterLiveOptions) {
  return makeClaudeAdapterLiveBase({
    readClaudeCliVersion: async () => MINIMUM_CLAUDE_AUTO_MODE_CLI_VERSION,
    ...options,
  });
}

class FakeClaudeQuery implements AsyncIterable<SDKMessage> {
  private readonly queue: Array<SDKMessage> = [];
  private readonly waiters: Array<{
    readonly resolve: (value: IteratorResult<SDKMessage>) => void;
    readonly reject: (reason: unknown) => void;
  }> = [];
  private done = false;
  private failure: unknown | undefined;
  private pendingNext: Promise<IteratorResult<SDKMessage>> | undefined;

  public readonly interruptCalls: Array<void> = [];
  public readonly stopTaskCalls: Array<string> = [];
  public readonly backgroundTasksCalls: Array<string | undefined> = [];
  public readonly setModelCalls: Array<string | undefined> = [];
  public readonly setPermissionModeCalls: Array<string> = [];
  public readonly setMaxThinkingTokensCalls: Array<number | null> = [];
  public readonly applyFlagSettingsCalls: Array<Record<string, unknown>> = [];
  public getContextUsageCalls = 0;
  public getContextUsageDetails: Array<"summary" | "full" | undefined> = [];
  public iteratorNextCalls = 0;
  private contextUsageResponse: SDKControlGetContextUsageResponse | undefined;
  private contextUsageNeverResolves = false;
  public closeCalls = 0;
  public supportedCommandList: Array<{ name: string; description: string; argumentHint: string }> =
    [];
  public supportedCommandsNeverResolves = false;

  emit(message: SDKMessage): void {
    if (this.done) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ done: false, value: message });
      return;
    }
    this.queue.push(message);
  }

  fail(cause: unknown): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.failure = cause;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(cause);
    }
  }

  finish(): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.failure = undefined;
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined });
    }
  }

  readonly interrupt = async (): Promise<void> => {
    this.interruptCalls.push(undefined);
  };

  readonly stopTask = async (taskId: string): Promise<void> => {
    this.stopTaskCalls.push(taskId);
  };

  readonly backgroundTasks = async (toolUseId?: string): Promise<boolean> => {
    this.backgroundTasksCalls.push(toolUseId);
    return true;
  };

  readonly setModel = async (model?: string): Promise<void> => {
    this.setModelCalls.push(model);
  };

  readonly setPermissionMode = async (mode: PermissionMode): Promise<void> => {
    this.setPermissionModeCalls.push(mode);
  };

  readonly setMaxThinkingTokens = async (maxThinkingTokens: number | null): Promise<void> => {
    this.setMaxThinkingTokensCalls.push(maxThinkingTokens);
  };

  readonly applyFlagSettings = async (settings: Record<string, unknown>): Promise<void> => {
    this.applyFlagSettingsCalls.push(settings);
  };

  setContextUsageResponse(response: SDKControlGetContextUsageResponse): void {
    this.contextUsageResponse = response;
  }

  setContextUsageNeverResolves(): void {
    this.contextUsageNeverResolves = true;
  }

  readonly getContextUsage = async (options?: {
    readonly detail?: "summary" | "full";
  }): Promise<SDKControlGetContextUsageResponse> => {
    this.getContextUsageCalls += 1;
    this.getContextUsageDetails.push(options?.detail);
    if (this.contextUsageNeverResolves) {
      return new Promise<SDKControlGetContextUsageResponse>(() => {});
    }
    if (!this.contextUsageResponse) {
      throw new Error("Context usage unavailable in this test.");
    }
    return this.contextUsageResponse;
  };

  readonly supportedCommands = async (): Promise<
    Array<{ name: string; description: string; argumentHint: string }>
  > => {
    if (this.supportedCommandsNeverResolves) return new Promise(() => {});
    return this.supportedCommandList;
  };

  readonly supportedModels = async (): Promise<Array<ModelInfo>> => {
    return [
      {
        value: "claude-sonnet-5",
        displayName: "Claude Sonnet 5",
        description: "Default supported test model",
        supportsEffort: true,
        supportsAdaptiveThinking: true,
        supportsFastMode: false,
        supportsAutoMode: true,
      },
    ];
  };

  readonly supportedAgents = async (): Promise<[]> => {
    return [];
  };

  readonly close = (): void => {
    this.closeCalls += 1;
    this.finish();
  };

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        this.iteratorNextCalls += 1;
        if (this.queue.length > 0) {
          const value = this.queue.shift();
          if (value) {
            return Promise.resolve({
              done: false,
              value,
            });
          }
        }
        if (this.failure !== undefined) {
          const failure = this.failure;
          this.failure = undefined;
          return Promise.reject(failure);
        }
        if (this.done) {
          return Promise.resolve({
            done: true,
            value: undefined,
          });
        }
        const pending = new Promise<IteratorResult<SDKMessage>>((resolve, reject) => {
          this.waiters.push({
            resolve,
            reject,
          });
        });
        this.pendingNext = pending;
        return pending;
      },
      // The SDK query is an async generator: `return()` settles only after the pending
      // `next()` does, so a consumer that awaits it while Claude is idle waits until
      // something else (close, a message) settles that read.
      return: async () => {
        await this.pendingNext?.catch(() => undefined);
        return { done: true, value: undefined };
      },
    };
  }
}

function setSupportedModels(query: FakeClaudeQuery, models: Array<ModelInfo>): void {
  (query as { supportedModels: () => Promise<Array<ModelInfo>> }).supportedModels = async () =>
    models;
}

function makeClaudeModelCatalogHarness(models: Array<ModelInfo>) {
  const query = new FakeClaudeQuery();
  setSupportedModels(query, models);
  const layer = makeClaudeAdapterLive({ createQuery: () => query }).pipe(
    Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
    Layer.provideMerge(NodeServices.layer),
  );
  return { query, layer };
}

function providerValidationIssue(error: unknown): string {
  if (!(error instanceof ProviderAdapterValidationError)) {
    assert.fail("Expected a provider adapter validation error.");
  }
  return error.issue;
}

type ClaudeAutoSessionStartExpectation =
  | { readonly status: "started"; readonly model: string }
  | { readonly status: "rejected"; readonly issue: RegExp };

type ClaudeAutoSessionStartCase = {
  readonly name: string;
  readonly models: Array<ModelInfo>;
  readonly requestedModel: string;
  readonly expected: ClaudeAutoSessionStartExpectation;
};

const CLAUDE_AUTO_SESSION_START_CASES: Array<ClaudeAutoSessionStartCase> = [
  {
    name: "starts Auto when Claude discovers only supported context-window variants",
    requestedModel: "claude-opus-5",
    models: [
      {
        value: "default",
        resolvedModel: "claude-opus-5[1m]",
        displayName: "Default (recommended)",
        description: "Default Claude model",
        supportsAutoMode: true,
      },
      {
        value: "opus[1m]",
        resolvedModel: "claude-opus-5[1m]",
        displayName: "Claude Opus 5 (1M context)",
        description: "Claude Opus 5",
        supportsAutoMode: true,
      },
    ],
    expected: { status: "started", model: "claude-opus-5" },
  },
  {
    name: "keeps exact Claude Auto capability matches authoritative",
    requestedModel: "claude-opus-5",
    models: [
      {
        value: "claude-opus-5",
        displayName: "Claude Opus 5",
        description: "Claude Opus 5",
        supportsAutoMode: true,
      },
      {
        value: "claude-opus-5[1m]",
        displayName: "Claude Opus 5 (1M context)",
        description: "Claude Opus 5",
        supportsAutoMode: false,
      },
    ],
    expected: { status: "started", model: "claude-opus-5" },
  },
  {
    name: "rejects conflicting normalized Claude Auto capability matches",
    requestedModel: "claude-opus-5",
    models: [
      {
        value: "opus[1m]",
        resolvedModel: "claude-opus-5[1m]",
        displayName: "Claude Opus 5 (1M context)",
        description: "Claude Opus 5",
        supportsAutoMode: true,
      },
      {
        value: "claude-opus-5[200k]",
        displayName: "Claude Opus 5 (200K context)",
        description: "Claude Opus 5",
        supportsAutoMode: false,
      },
    ],
    expected: { status: "rejected", issue: /conflicting Auto mode capability metadata/u },
  },
  {
    name: "rejects false Auto capability after context-window normalization",
    requestedModel: "claude-opus-5",
    models: [
      {
        value: "opus[1m]",
        resolvedModel: "claude-opus-5[1m]",
        displayName: "Claude Opus 5 (1M context)",
        description: "Claude Opus 5",
        supportsAutoMode: false,
      },
    ],
    expected: {
      status: "rejected",
      issue: /^Claude model "Claude Opus 5 \(1M context\)" does not support Auto mode\.$/u,
    },
  },
  {
    name: "reports a model absent when only an unsupported qualifier resembles it",
    requestedModel: "claude-opus-5",
    models: [
      {
        value: "claude-opus-5[preview]",
        displayName: "Claude Opus 5 Preview",
        description: "Claude Opus 5 preview",
        supportsAutoMode: true,
      },
    ],
    expected: { status: "rejected", issue: /was not returned by Claude model discovery/u },
  },
  {
    name: "does not normalize an explicit context-window request to a bare model",
    requestedModel: "claude-opus-5[1m]",
    models: [
      {
        value: "claude-opus-5",
        displayName: "Claude Opus 5",
        description: "Claude Opus 5",
        supportsAutoMode: true,
      },
    ],
    expected: { status: "rejected", issue: /was not returned by Claude model discovery/u },
  },
];

function verifyClaudeAutoSessionStart(input: ClaudeAutoSessionStartCase) {
  const { layer } = makeClaudeModelCatalogHarness(input.models);
  return Effect.gen(function* () {
    const adapter = yield* ClaudeAdapter;
    const startSession = () =>
      adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "auto",
        modelSelection: {
          provider: "claudeAgent",
          model: input.requestedModel,
        },
      });

    if (input.expected.status === "started") {
      const session = yield* startSession();
      assert.equal(session.model, input.expected.model);
      assert.equal(yield* adapter.hasSession(THREAD_ID), true);
      return;
    }

    const result = yield* startSession().pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.match(providerValidationIssue(result.failure), input.expected.issue);
    }
    assert.equal(yield* adapter.hasSession(THREAD_ID), false);
  }).pipe(
    Effect.provideService(Random.Random, makeDeterministicRandomService()),
    Effect.provide(layer),
  );
}

function makeHarness(config?: {
  readonly hasResumeTranscript?: ClaudeAdapterLiveOptions["hasResumeTranscript"];
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: ClaudeAdapterLiveOptions["nativeEventLogger"];
  readonly cwd?: string;
  readonly baseDir?: string;
  readonly workflowRuntimePollIntervalMs?: number;
  readonly edgeBlockRetryDelaysMs?: ReadonlyArray<number>;
  readonly refreshClaudeCredential?: ClaudeAdapterLiveOptions["refreshClaudeCredential"];
  readonly onCreate?: (options: ClaudeQueryOptions) => void;
}) {
  const query = new FakeClaudeQuery();
  let createInput:
    | {
        readonly prompt: AsyncIterable<SDKUserMessage>;
        readonly options: ClaudeQueryOptions;
      }
    | undefined;

  const adapterOptions: ClaudeAdapterLiveOptions = {
    hasResumeTranscript: config?.hasResumeTranscript ?? (async () => true),
    createQuery: (input) => {
      createInput = input;
      config?.onCreate?.(input.options);
      return query;
    },
    ...(config?.nativeEventLogger
      ? {
          nativeEventLogger: config.nativeEventLogger,
        }
      : {}),
    ...(config?.nativeEventLogPath
      ? {
          nativeEventLogPath: config.nativeEventLogPath,
        }
      : {}),
    ...(config?.workflowRuntimePollIntervalMs !== undefined
      ? {
          workflowRuntimePollIntervalMs: config.workflowRuntimePollIntervalMs,
        }
      : {}),
    ...(config?.edgeBlockRetryDelaysMs !== undefined
      ? { edgeBlockRetryDelaysMs: config.edgeBlockRetryDelaysMs }
      : {}),
    ...(config?.refreshClaudeCredential
      ? { refreshClaudeCredential: config.refreshClaudeCredential }
      : {}),
  };

  return {
    layer: makeClaudeAdapterLive(adapterOptions).pipe(
      Layer.provideMerge(
        ServerConfig.layerTest(
          config?.cwd ?? "/tmp/claude-adapter-test",
          config?.baseDir ?? "/tmp",
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
    ),
    query,
    getLastCreateQueryInput: () => createInput,
  };
}

function makeMultiQueryHarness(config?: {
  readonly baseDir?: string;
  readonly failCreateAt?: number;
  readonly gatewayCredentials?: AgentGatewayCredentialsShape;
  readonly onCreate?: (options: ClaudeQueryOptions) => void;
}) {
  const queries: Array<FakeClaudeQuery> = [];
  const createInputs: Array<{
    readonly prompt: AsyncIterable<SDKUserMessage>;
    readonly options: ClaudeQueryOptions;
  }> = [];
  let layer = makeClaudeAdapterLive({
    hasResumeTranscript: async () => true,
    createQuery: (input) => {
      if (queries.length === config?.failCreateAt) {
        throw new Error("simulated Claude spawn failure");
      }
      const query = new FakeClaudeQuery();
      queries.push(query);
      createInputs.push(input);
      config?.onCreate?.(input.options);
      return query;
    },
  }).pipe(
    Layer.provideMerge(
      ServerConfig.layerTest(
        config?.baseDir ?? "/tmp/claude-adapter-test",
        config?.baseDir ?? "/tmp",
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  if (config?.gatewayCredentials) {
    layer = layer.pipe(
      Layer.provideMerge(Layer.succeed(AgentGatewayCredentials, config.gatewayCredentials)),
    );
  }

  return { layer, queries, createInputs };
}

function makeGatewayCredentialsHarness(options?: {
  readonly cancelSessionTurnRequests?: (token: string, turnId: string) => Promise<void>;
}) {
  let sequence = 0;
  const revokedTokens: string[] = [];
  const leasedCapabilities: Array<readonly string[]> = [];
  const cancelledTurns: Array<{ readonly token: string; readonly turnId: string }> = [];
  const credentials = {
    mcpEndpointUrl: "http://127.0.0.1:48123/mcp",
    setListeningPort: () => undefined,
    issueSessionToken: () => `gateway-token-${++sequence}`,
    verifySessionToken: () => null,
    verifySession: () => null,
    issueStdioBootstrapToken: () => "gateway-bootstrap",
    exchangeStdioBootstrapToken: () => null,
    bindWriteAuthority: () => null,
    verifyWriteAuthority: () => false,
    registerInFlightRequest: () => () => undefined,
    cancelInFlightRequests: () => ({ count: 0, settled: Promise.resolve() }),
    cancelSessionTurnRequests: (token, turnId) => {
      cancelledTurns.push({ token, turnId });
      return options?.cancelSessionTurnRequests?.(token, turnId) ?? Promise.resolve();
    },
    retireSessionTurn: (token, turnId) => {
      cancelledTurns.push({ token, turnId });
      return options?.cancelSessionTurnRequests?.(token, turnId) ?? Promise.resolve();
    },
    revokeSessionToken: (token: string) => {
      revokedTokens.push(token);
    },
    connectionForThread: (_threadId, _provider, leaseOptions) => {
      leasedCapabilities.push(leaseOptions?.additionalCapabilities ?? []);
      return {
        url: "http://127.0.0.1:48123/mcp",
        bearerToken: `gateway-token-${++sequence}`,
      };
    },
    stdioProxy: { command: "node", args: ["/state/proxy.mjs"] },
  } satisfies AgentGatewayCredentialsShape;
  return { cancelledTurns, credentials, leasedCapabilities, revokedTokens };
}

function makeDeterministicRandomService(seed = 0x1234_5678): {
  nextIntUnsafe: () => number;
  nextDoubleUnsafe: () => number;
} {
  let state = seed >>> 0;
  const nextIntUnsafe = (): number => {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return state;
  };

  return {
    nextIntUnsafe,
    nextDoubleUnsafe: () => nextIntUnsafe() / 0x1_0000_0000,
  };
}

function emitAssistantUsage(
  query: FakeClaudeQuery,
  sessionId: string,
  uuid: string,
  text: string,
  usage: Record<string, number>,
  messageId = uuid,
): void {
  query.emit({
    type: "assistant",
    session_id: sessionId,
    uuid,
    parent_tool_use_id: null,
    message: {
      id: messageId,
      content: [{ type: "text", text }],
      usage,
    },
  } as unknown as SDKMessage);
}

function emitStreamEvent(
  query: FakeClaudeQuery,
  sessionId: string,
  uuid: string,
  event: Record<string, unknown>,
): void {
  query.emit({
    type: "stream_event",
    session_id: sessionId,
    uuid,
    parent_tool_use_id: null,
    event,
  } as unknown as SDKMessage);
}

function emitSuccessResult(
  query: FakeClaudeQuery,
  sessionId: string,
  uuid: string,
  usage?: Record<string, number>,
): void {
  query.emit({
    type: "result",
    subtype: "success",
    is_error: false,
    errors: [],
    session_id: sessionId,
    uuid,
    ...(usage ? { usage } : {}),
  } as unknown as SDKMessage);
}

// One request leg Claude Code reports as `authentication_failed`, then its result.
function emitAuthenticationFailedLeg(
  query: FakeClaudeQuery,
  input: {
    readonly key: string;
    readonly text: string;
    readonly usage?: Record<string, number>;
    readonly resultFields?: Record<string, unknown>;
  },
): void {
  query.emit({
    type: "assistant",
    error: "authentication_failed",
    session_id: "sdk-edge-block",
    uuid: `assistant-${input.key}`,
    parent_tool_use_id: null,
    message: {
      id: `message-${input.key}`,
      content: [{ type: "text", text: input.text }],
    },
  } as unknown as SDKMessage);
  query.emit({
    type: "result",
    subtype: "success",
    is_error: true,
    errors: [],
    session_id: "sdk-edge-block",
    uuid: `result-${input.key}`,
    usage: input.usage ?? {},
    ...input.resultFields,
  } as unknown as SDKMessage);
}

function emitCloudflareBlockedLeg(
  query: FakeClaudeQuery,
  leg: number,
  usage: Record<string, number> = {},
  resultFields: Record<string, unknown> = {},
): void {
  emitAuthenticationFailedLeg(query, {
    key: `edge-block-${leg}`,
    text: "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare",
    usage,
    resultFields,
  });
}

function emitExpiredLoginLeg(
  query: FakeClaudeQuery,
  leg: number,
  usage: Record<string, number> = {},
): void {
  emitAuthenticationFailedLeg(query, {
    key: `expired-login-${leg}`,
    text: "Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.",
    usage,
  });
}

function emitCompactionBoundary(query: FakeClaudeQuery, sessionId: string, uuid: string): void {
  query.emit({
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: { trigger: "manual", pre_tokens: 150_000 },
    session_id: sessionId,
    uuid,
  } as unknown as SDKMessage);
}

function isCompactionUsageEvent(event: ProviderRuntimeEvent): boolean {
  return (
    event.type === "thread.token-usage.updated" ||
    (event.type === "thread.state.changed" && event.payload.state === "compacted")
  );
}

function observeCompactionUsageEvents(adapter: ClaudeAdapterShape, expectedEventCount: number) {
  return Effect.gen(function* () {
    const events: Array<ProviderRuntimeEvent> = [];
    const turnCompleted = yield* Deferred.make<void>();
    const eventsObserved = yield* Deferred.make<void>();
    yield* adapter.streamEvents.pipe(
      Stream.runForEach((event) => {
        if (event.type === "turn.completed") {
          return Deferred.succeed(turnCompleted, undefined);
        }
        if (!isCompactionUsageEvent(event)) {
          return Effect.void;
        }
        events.push(event);
        return events.length >= expectedEventCount
          ? Deferred.succeed(eventsObserved, undefined)
          : Effect.void;
      }),
      Effect.forkChild,
    );
    return { events, eventsObserved, turnCompleted };
  });
}

function assertTokenUsageEvent(
  event: ProviderRuntimeEvent | undefined,
): asserts event is Extract<ProviderRuntimeEvent, { type: "thread.token-usage.updated" }> {
  assert.equal(event?.type, "thread.token-usage.updated");
}

async function readFirstPromptText(
  input:
    | {
        readonly prompt: AsyncIterable<SDKUserMessage>;
      }
    | undefined,
): Promise<string | undefined> {
  const iterator = input?.prompt[Symbol.asyncIterator]();
  if (!iterator) {
    return undefined;
  }
  const next = await iterator.next();
  if (next.done) {
    return undefined;
  }
  const content = next.value.message.content[0];
  if (!content || typeof content === "string" || content.type !== "text") {
    return undefined;
  }
  return content.text;
}

async function readFirstPromptMessage(
  input:
    | {
        readonly prompt: AsyncIterable<SDKUserMessage>;
      }
    | undefined,
): Promise<SDKUserMessage | undefined> {
  const iterator = input?.prompt[Symbol.asyncIterator]();
  if (!iterator) {
    return undefined;
  }
  const next = await iterator.next();
  if (next.done) {
    return undefined;
  }
  return next.value;
}

function autoCompactWindowFromOptions(options: ClaudeQueryOptions | undefined): number | undefined {
  const settings = options?.settings;
  return settings && typeof settings === "object" ? settings.autoCompactWindow : undefined;
}

function effortLevelFromOptions(options: ClaudeQueryOptions | undefined): string | undefined {
  const settings = options?.settings;
  return settings && typeof settings === "object" ? settings.effortLevel : undefined;
}

const THREAD_ID = ThreadId.makeUnsafe("thread-claude-1");
const RESUME_THREAD_ID = ThreadId.makeUnsafe("thread-claude-resume");

// `name` or `name:alias`.
function fakeSlashCommand(entry: string) {
  const [name = entry, alias] = entry.split(":");
  const command = { name, description: name, argumentHint: "" };
  return alias ? Object.assign(command, { aliases: [alias] }) : command;
}

describe("Claude Synara harness policy", () => {
  it.each([true, false])("keeps the harness marker and truthful MCP availability (%s)", (mcp) => {
    const text = buildEmbeddedClaudeSystemPromptAppend(mcp);
    assert.include(text, SYNARA_HARNESS_POLICY_MARKER);
    assert.include(text, "Final responses must restate every needed scope");
    assert.include(text, "include all decision context");
    assert.equal(text.includes("Synara MCP control is unavailable"), !mcp);
    if (mcp) assert.include(text, "Use the synara_* tools");
  });
});

describe("ClaudeAdapterLive", () => {
  it.effect("grants a multi-folder project's extra folders as additional directories", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        cwd: "/tmp/repos/web",
        additionalDirectories: ["/tmp/repos/api", "/tmp/repos/shared"],
        runtimeMode: "full-access",
      });

      assert.deepEqual(harness.getLastCreateQueryInput()?.options.additionalDirectories, [
        "/tmp/repos/web",
        "/tmp/repos/api",
        "/tmp/repos/shared",
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("passes provider instance environment to temporary command discovery", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      if (!adapter.listCommands) {
        assert.fail("Expected ClaudeAdapter to expose command discovery");
      }
      yield* adapter.listCommands({
        provider: "claudeAgent",
        cwd: "/tmp/claude-work",
        homePath: "/tmp/claude-home-work",
        environment: { ANTHROPIC_AUTH_TOKEN: "work-token" },
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.env?.ANTHROPIC_AUTH_TOKEN, "work-token");
      assert.equal(createInput?.options.env?.HOME, "/tmp/claude-home-work");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "keeps command discovery caches and account directories isolated by provider instance id",
    () => {
      const harness = makeMultiQueryHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        if (!adapter.listCommands) {
          assert.fail("Expected ClaudeAdapter to expose command discovery");
        }
        const sharedInput = {
          provider: "claudeAgent" as const,
          cwd: "/tmp/claude-work",
          environment: { ANTHROPIC_AUTH_TOKEN: "shared-token" },
        };
        yield* adapter.listCommands({ ...sharedInput, instanceId: "claude_work_a" });
        yield* adapter.listCommands({ ...sharedInput, instanceId: "claude_work_b" });

        assert.equal(harness.createInputs.length, 2);
        for (const [index, instanceId] of ["claude_work_a", "claude_work_b"].entries()) {
          const env = harness.createInputs[index]?.options.env;
          const accountHome = claudeIsolatedHomePath({
            isolationRootDir: "/tmp/userdata",
            providerInstanceId: instanceId,
          });
          if (process.platform === "darwin") {
            assert.equal(env?.CLAUDE_CONFIG_DIR, path.join(accountHome, ".claude"));
            assert.equal(env?.CLAUDE_SECURESTORAGE_CONFIG_DIR, env?.CLAUDE_CONFIG_DIR);
            assert.notEqual(env?.HOME, accountHome);
          } else {
            assert.equal(env?.HOME, accountHome);
          }
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("starts an environment-only runtime with its Synara-scoped account directories", () => {
    const harness = makeHarness();
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const previous = process.env.CLAUDE_CONFIG_DIR;
        process.env.CLAUDE_CONFIG_DIR = "/tmp/default-claude-config";
        return previous;
      }),
      () =>
        Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          yield* adapter.startSession({
            threadId: THREAD_ID,
            provider: "claudeAgent",
            providerInstanceId: "claude_work",
            modelSelection: {
              provider: "claudeAgent",
              instanceId: "claude_work",
              model: "claude-sonnet-4-5",
            },
            providerOptions: {
              claudeAgent: {
                environment: { ANTHROPIC_AUTH_TOKEN: "work-token" },
              },
            },
            runtimeMode: "full-access",
          });

          const queryEnv = harness.getLastCreateQueryInput()?.options.env;
          const accountHome = claudeIsolatedHomePath({
            isolationRootDir: "/tmp/userdata",
            providerInstanceId: "claude_work",
          });
          if (process.platform === "darwin") {
            assert.equal(queryEnv?.CLAUDE_CONFIG_DIR, path.join(accountHome, ".claude"));
            assert.equal(queryEnv?.CLAUDE_SECURESTORAGE_CONFIG_DIR, queryEnv?.CLAUDE_CONFIG_DIR);
            assert.notEqual(queryEnv?.HOME, accountHome);
          } else {
            assert.equal(queryEnv?.HOME, accountHome);
            assert.equal(queryEnv?.CLAUDE_CONFIG_DIR, undefined);
          }
          assert.equal(queryEnv?.ANTHROPIC_AUTH_TOKEN, "work-token");
        }),
      (previous) =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
          else process.env.CLAUDE_CONFIG_DIR = previous;
        }),
    ).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it("sets Windows profile variables for configured Claude homes", () => {
    assert.deepEqual(claudeHomeEnvironment("C:\\Users\\work\\.claude-work", "win32"), {
      HOME: "C:\\Users\\work\\.claude-work",
      USERPROFILE: "C:\\Users\\work\\.claude-work",
      APPDATA: "C:\\Users\\work\\.claude-work\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\work\\.claude-work\\AppData\\Local",
      HOMEDRIVE: "C:",
      HOMEPATH: "\\Users\\work\\.claude-work",
    });
  });

  it.effect("returns validation error for non-claude provider on startSession", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter
        .startSession({ threadId: THREAD_ID, provider: "codex", runtimeMode: "full-access" })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") {
        return;
      }
      assert.deepEqual(
        result.failure,
        new ProviderAdapterValidationError({
          provider: "claudeAgent",
          operation: "startSession",
          issue: "Expected provider 'claudeAgent' but received 'codex'.",
        }),
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each([
    {
      label: "full-access bypasses permissions",
      runtimeMode: "full-access",
      expectedMode: "bypassPermissions",
      expectedSkip: true,
    },
    {
      label: "auto never bypasses permission safeguards",
      runtimeMode: "auto",
      expectedMode: "auto",
      expectedSkip: undefined,
    },
    {
      label: "an explicit Claude permission mode wins over the runtime default",
      runtimeMode: "full-access",
      providerOptions: { claudeAgent: { permissionMode: "plan" } },
      expectedMode: "plan",
      expectedSkip: undefined,
    },
  ] as const)("permission mode: $label", ({ expectedMode, expectedSkip, ...input }) => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        ...input,
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.permissionMode, expectedMode);
      assert.equal(createInput?.options.allowDangerouslySkipPermissions, expectedSkip);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each([true, false])(
    "leases computer control with the session when enableComputerControl is %s",
    (enableComputerControl) => {
      const gateway = makeGatewayCredentialsHarness();
      const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
          enableComputerControl,
        });

        assert.deepEqual(gateway.leasedCapabilities, [
          enableComputerControl ? ["computer:control", "turn:plan"] : ["turn:plan"],
        ]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("injects the canonical Synara browser MCP into an Opus 4.8 session", () => {
    const gateway = makeGatewayCredentialsHarness();
    const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-8",
        },
      });

      const options = harness.createInputs[0]?.options;
      assert.equal(options?.model, "claude-opus-4-8");
      assert.deepEqual(options?.mcpServers, {
        synara: {
          type: "http",
          url: "http://127.0.0.1:48123/mcp",
          headers: { Authorization: "Bearer gateway-token-1" },
        },
      });

      const systemPrompt = options?.systemPrompt;
      if (
        systemPrompt === undefined ||
        typeof systemPrompt === "string" ||
        Array.isArray(systemPrompt) ||
        systemPrompt.type !== "preset"
      ) {
        return assert.fail("Expected Claude preset system prompt.");
      }
      assert.include(systemPrompt.append ?? "", "use browser_* autonomously");
      assert.include(systemPrompt.append ?? "", "canonical, complete control surface");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "pre-approves Synara group tools for an opted-in coordinator session while Bash still asks",
    () => {
      const gateway = makeGatewayCredentialsHarness();
      const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "approval-required",
          autoApproveSynaraTools: true,
        });

        const canUseTool = harness.createInputs[0]?.options.canUseTool;
        if (!canUseTool) {
          return assert.fail("Expected a canUseTool hook on the query options.");
        }

        for (const [index, toolName] of [
          "mcp__synara__synara_create_thread",
          "synara_project_link_repository",
        ].entries()) {
          const result = (yield* Effect.promise(() =>
            canUseTool(
              toolName,
              {},
              {
                signal: new AbortController().signal,
                toolUseID: `tool-use-synara-${index}`,
                requestId: `request-synara-${index}`,
              },
            ),
          )) as PermissionResult;
          assert.equal(result.behavior, "allow");
        }

        const bashPermission = canUseTool(
          "Bash",
          { command: "pwd" },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-use-bash-1",
            requestId: "request-bash-1",
          },
        );
        const requested = yield* Stream.filter(
          adapter.streamEvents,
          (event) => event.type === "request.opened",
        ).pipe(Stream.runHead);
        if (requested._tag !== "Some" || requested.value.type !== "request.opened") {
          return assert.fail("Bash must still open an approval request.");
        }
        if (!requested.value.requestId) {
          return assert.fail("The approval request must carry a request id.");
        }
        yield* adapter.respondToRequest(
          THREAD_ID,
          ApprovalRequestId.makeUnsafe(requested.value.requestId),
          "decline",
        );
        yield* Stream.runHead(adapter.streamEvents);
        const bashResult = (yield* Effect.promise(() => bashPermission)) as PermissionResult;
        assert.equal(bashResult.behavior, "deny");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("keeps Synara group tools on the approval path when the session did not opt in", () => {
    const gateway = makeGatewayCredentialsHarness();
    const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      const canUseTool = harness.createInputs[0]?.options.canUseTool;
      if (!canUseTool) {
        return assert.fail("Expected a canUseTool hook on the query options.");
      }

      const pending = canUseTool(
        "mcp__synara__synara_create_thread",
        {},
        {
          signal: new AbortController().signal,
          toolUseID: "tool-use-synara-no-opt-in",
          requestId: "request-synara-no-opt-in",
        },
      );
      const requested = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "request.opened",
      ).pipe(Stream.runHead);
      if (requested._tag !== "Some" || requested.value.type !== "request.opened") {
        return assert.fail("A non-opted-in session must still ask for gateway tools.");
      }
      if (!requested.value.requestId) {
        return assert.fail("The approval request must carry a request id.");
      }
      yield* adapter.respondToRequest(
        THREAD_ID,
        ApprovalRequestId.makeUnsafe(requested.value.requestId),
        "decline",
      );
      yield* Stream.runHead(adapter.streamEvents);
      const result = (yield* Effect.promise(() => pending)) as PermissionResult;
      assert.equal(result.behavior, "deny");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("rejects Auto on an unsupported selected Claude binary before session startup", () => {
    const query = new FakeClaudeQuery();
    let createQueryCalls = 0;
    const layer = makeClaudeAdapterLiveBase({
      readClaudeCliVersion: async ({ binaryPath }) => {
        assert.equal(binaryPath, "/custom/bin/claude");
        return "2.1.110";
      },
      createQuery: () => {
        createQueryCalls += 1;
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* Effect.exit(
        adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "auto",
          providerOptions: {
            claudeAgent: {
              binaryPath: "/custom/bin/claude",
            },
          },
        }),
      );

      assert.ok(Exit.isFailure(result));
      assert.equal(createQueryCalls, 0);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  for (const failure of ["unsupported", "missing"] as const) {
    it.effect(`preserves an idle session when Auto preparation fails: ${failure}`, () => {
      const query = new FakeClaudeQuery();
      const layer = makeClaudeAdapterLiveBase({
        readClaudeCliVersion: async ({ binaryPath }) => {
          assert.equal(binaryPath, "/custom/bin/claude");
          if (failure === "missing") throw new Error("ENOENT");
          return "2.1.110";
        },
        createQuery: () => query,
      }).pipe(
        Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
        Layer.provideMerge(NodeServices.layer),
      );
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
        const prepared = yield* adapter.prepareSessionReplacement!({
          threadId: THREAD_ID,
          runtimeMode: "auto",
          providerOptions: { claudeAgent: { binaryPath: "/custom/bin/claude" } },
        }).pipe(Effect.result);
        assert.equal(prepared._tag, "Failure");
        assert.equal(query.closeCalls, 0);
        assert.isTrue(yield* adapter.hasSession(THREAD_ID));
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "still usable", attachments: [] });
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(layer),
      );
    });
  }

  it.effect("bounds a stalled Auto preflight without retiring the usable session", () => {
    const query = new FakeClaudeQuery();
    const requested = vi.fn(() => new Promise<string>(() => {}));
    const layer = makeClaudeAdapterLiveBase({
      readClaudeCliVersion: requested,
      createQuery: () => query,
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
      const preparing = yield* adapter.prepareSessionReplacement!({
        threadId: THREAD_ID,
        runtimeMode: "auto",
      }).pipe(Effect.result, Effect.forkChild);
      yield* Effect.yieldNow;
      assert.equal(requested.mock.calls.length, 1);
      yield* TestClock.adjust("61 seconds");
      assert.isDefined(preparing.pollUnsafe());
      assert.equal((yield* Fiber.join(preparing))._tag, "Failure");
      assert.equal(query.closeCalls, 0);
      assert.isTrue(yield* adapter.hasSession(THREAD_ID));
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "still usable", attachments: [] });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("rechecks background work that arrives during the Auto version probe", () => {
    const query = new FakeClaudeQuery();
    let releaseProbe: (() => void) | undefined;
    const probe = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const versionRequested = vi.fn(async () => {
      await probe;
      return "2.1.274";
    });
    const layer = makeClaudeAdapterLiveBase({
      readClaudeCliVersion: versionRequested,
      createQuery: () => query,
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
      const preparing = yield* adapter.prepareSessionReplacement!({
        threadId: THREAD_ID,
        runtimeMode: "auto",
      }).pipe(Effect.result, Effect.forkChild);
      yield* Effect.yieldNow;
      assert.equal(versionRequested.mock.calls.length, 1);
      const noticed = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "runtime.warning"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      query.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "late-work", task_type: "local_agent", description: "Still working" }],
        session_id: "late-work-session",
        uuid: "late-work-event",
      } as unknown as SDKMessage);
      yield* Fiber.join(noticed);
      releaseProbe!();
      assert.equal((yield* Fiber.join(preparing))._tag, "Failure");
      assert.equal(query.closeCalls, 0);
      assert.isTrue(yield* adapter.hasSession(THREAD_ID));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("reuses the successful Auto preflight for only its prepared start", () => {
    const queries: FakeClaudeQuery[] = [];
    let probes = 0;
    const layer = makeClaudeAdapterLiveBase({
      readClaudeCliVersion: async () => {
        probes += 1;
        if (probes > 1) throw new Error("must not probe after retirement");
        return "2.1.274";
      },
      createQuery: () => {
        const query = new FakeClaudeQuery();
        queries.push(query);
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
      const input = { threadId: THREAD_ID, runtimeMode: "auto" as const };
      const prepared = yield* adapter.prepareSessionReplacement!(input);
      assert.ok(prepared);
      assert.equal(queries[0]?.closeCalls, 1);
      yield* prepared.startSession(input);
      assert.equal(probes, 1);
      assert.equal(queries.length, 2);
      assert.isTrue(yield* adapter.hasSession(THREAD_ID));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("loads Claude filesystem settings sources for SDK sessions", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.deepEqual(createInput?.options.settingSources, ["user", "project", "local"]);
      // Pinned, so a settings `permissions.defaultMode` cannot silently stop the prompts.
      assert.equal(createInput?.options.permissionMode, "default");
      assert.equal(createInput?.options.allowDangerouslySkipPermissions, undefined);
      const systemPrompt = createInput?.options.systemPrompt;
      if (
        systemPrompt === undefined ||
        typeof systemPrompt === "string" ||
        Array.isArray(systemPrompt) ||
        systemPrompt.type !== "preset"
      ) {
        return assert.fail("Expected Claude preset system prompt.");
      }
      assert.equal(systemPrompt.preset, "claude_code");
      assert.equal(systemPrompt.excludeDynamicSections, true);
      assert.include(systemPrompt.append ?? "", SYNARA_HARNESS_POLICY_MARKER);
      // This characterization harness intentionally omits gateway credentials.
      assert.include(systemPrompt.append ?? "", "Synara MCP control is unavailable");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("leaves the Auto window to Claude without forcing a restart", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        modelSelection: { provider: "claudeAgent", model: "claude-fable-5-1" },
        runtimeMode: "full-access",
      });
      const originalQuery = harness.getLastCreateQueryInput();
      assert.isDefined(originalQuery);
      assert.isUndefined(autoCompactWindowFromOptions(originalQuery?.options));
      // Auto stays Auto: the next turn must not hit the spawn-fixed window guard.
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "still auto",
        attachments: [],
        modelSelection: { provider: "claudeAgent", model: "claude-fable-5-1" },
      });
      assert.strictEqual(harness.getLastCreateQueryInput(), originalQuery);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("passes an explicitly selected 400k auto-compact window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-fable-5-1",
          options: { autoCompactWindow: "400k" },
        },
        runtimeMode: "full-access",
      });
      assert.equal(
        autoCompactWindowFromOptions(harness.getLastCreateQueryInput()?.options),
        400_000,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("forwards the 1m Claude auto-compact budget and selects extended context", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: {
            autoCompactWindow: "1m",
          },
        },
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.model, "claude-opus-4-6[1m]");
      assert.equal(autoCompactWindowFromOptions(createInput?.options), 1_000_000);
      assert.isUndefined(createInput?.options.betas);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("forwards every Sonnet 5 API effort unchanged", () =>
    Effect.gen(function* () {
      for (const effort of ["low", "medium", "high", "xhigh", "max"] as const) {
        const harness = makeHarness();
        yield* Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          yield* adapter.startSession({
            threadId: THREAD_ID,
            provider: "claudeAgent",
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-sonnet-5",
              options: { effort },
            },
            runtimeMode: "full-access",
          });

          const createInput = harness.getLastCreateQueryInput();
          assert.equal(createInput?.options.model, "claude-sonnet-5");
          // Non-max effort rides in flag settings so it can change live;
          // `max` has no Settings equivalent and stays a spawn option.
          if (effort === "max") {
            assert.equal(createInput?.options.effort, "max");
            assert.equal(effortLevelFromOptions(createInput?.options), undefined);
          } else {
            assert.equal(createInput?.options.effort, undefined);
            assert.equal(effortLevelFromOptions(createInput?.options), effort);
          }
        }).pipe(Effect.provide(harness.layer));
      }
    }).pipe(Effect.provideService(Random.Random, makeDeterministicRandomService())),
  );

  it.effect.each([
    {
      label: "Sonnet 5 ultracode becomes xhigh plus the Claude Code setting",
      model: "claude-sonnet-5",
      options: { effort: "ultracode" },
      settings: { effortLevel: "xhigh", ultracode: true },
    },
    {
      label: "adaptive effort is ignored for Haiku 4.5",
      model: "claude-haiku-4-5",
      options: { effort: "high" },
    },
    {
      label: "thinking toggle reaches SDK settings for Haiku 4.5",
      model: "claude-haiku-4-5",
      options: { thinking: false },
      settings: { alwaysThinkingEnabled: false },
    },
    {
      label: "thinking toggle is ignored for non-Haiku models",
      model: "claude-sonnet-4-6",
      options: { thinking: false },
      settings: {},
    },
    {
      label: "fast mode reaches SDK settings for Opus",
      model: "claude-opus-4-6",
      options: { fastMode: true },
      settings: { fastMode: true },
    },
    {
      label: "fast mode is ignored for non-Opus models",
      model: "claude-sonnet-4-6",
      options: { fastMode: true },
      settings: {},
    },
  ] as const)("model options: $label", ({ model, options, ...expected }) => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        modelSelection: { provider: "claudeAgent", model, options },
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.model, model);
      assert.equal(createInput?.options.effort, undefined);
      if ("settings" in expected) {
        assert.deepEqual(createInput?.options.settings, expected.settings);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("publishes the effective fast mode state when a result changes it", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const fastModeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "session.configured" &&
            (event.payload.config as { fast_mode_state?: unknown }).fast_mode_state !== undefined,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: { fastMode: true },
        },
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId: session.threadId, input: "hello", attachments: [] });

      const emitResult = (uuid: string, fastMode: Record<string, string>) =>
        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-1",
          uuid,
          ...fastMode,
        } as unknown as SDKMessage);
      const blocked = { fast_mode_state: "off", fast_mode_disabled_reason: "extra_usage_disabled" };
      emitResult("result-1", blocked);
      // An unchanged state is not republished.
      emitResult("result-2", blocked);
      emitResult("result-3", { fast_mode_state: "cooldown" });

      const events = Array.from(yield* Fiber.join(fastModeEventsFiber));
      assert.deepEqual(
        events.map((event) => (event.type === "session.configured" ? event.payload.config : null)),
        [blocked, { fast_mode_state: "cooldown" }],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("treats ultrathink as a prompt keyword instead of a session effort", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-sonnet-4-6",
          options: {
            effort: "ultrathink",
          },
        },
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Investigate the edge cases",
        attachments: [],
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-sonnet-4-6",
          options: {
            effort: "ultrathink",
          },
        },
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, undefined);
      const promptText = yield* Effect.promise(() => readFirstPromptText(createInput));
      assert.equal(promptText, "Ultrathink:\nInvestigate the edge cases");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("re-sends setPermissionMode on a second turn with the same desired mode", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      // First full-access turn: desired mode equals the spawn mode, so the
      // redundant control request is skipped (provable first-turn state).
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "First turn",
        attachments: [],
      });
      assert.deepEqual(harness.query.setPermissionModeCalls, []);

      // Second turn wants the SAME desired mode, but the CLI's mode is no longer
      // provable once a prompt has run, so the request is sent unconditionally
      // (the pre-optimization behavior, with no equality skip against a tracked
      // mode).
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Second turn",
        attachments: [],
      });
      assert.deepEqual(harness.query.setPermissionModeCalls, ["bypassPermissions"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("steers a live turn through the prompt queue without opening a new turn", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "turn.started" || event.type === "turn.steered"),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Start the work",
        attachments: [],
      });

      const steered = yield* adapter.steerTurn({
        threadId: session.threadId,
        input: "Actually, focus on the tests",
        attachments: [],
      });

      // The steer rides the live turn: same turn id, no new turn boundary.
      assert.equal(String(steered.turnId), String(turn.turnId));

      const createInput = harness.getLastCreateQueryInput();
      const iterator = createInput?.prompt[Symbol.asyncIterator]();
      const firstPrompt = yield* Effect.promise(() => iterator!.next());
      const secondPrompt = yield* Effect.promise(() => iterator!.next());
      const promptText = (message: IteratorResult<SDKUserMessage>): string | undefined => {
        if (message.done) {
          return undefined;
        }
        const content = message.value.message.content[0];
        return typeof content === "string" || content?.type !== "text" ? undefined : content.text;
      };
      assert.equal(promptText(firstPrompt), "Start the work");
      assert.equal(promptText(secondPrompt), "Actually, focus on the tests");

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        ["turn.started", "turn.steered"],
      );
      const steeredEvent = runtimeEvents[1];
      assert.equal(steeredEvent?.type, "turn.steered");
      if (steeredEvent?.type === "turn.steered") {
        assert.equal(String(steeredEvent.turnId), String(turn.turnId));
        assert.equal(steeredEvent.payload.message, "Actually, focus on the tests");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each([
    { transition: "completed", preparation: "permissions", outcome: "resolve" },
    { transition: "stopped", preparation: "permissions", outcome: "resolve" },
    { transition: "replacement", preparation: "permissions", outcome: "resolve" },
    { transition: "next-turn", preparation: "permissions", outcome: "resolve" },
    { transition: "completed", preparation: "attachment", outcome: "resolve" },
    { transition: "replacement", preparation: "permissions", outcome: "reject" },
    { transition: "next-turn", preparation: "attachment", outcome: "reject" },
  ] as const)(
    "rejects a prepared steer after its original turn is $transition during $preparation without queueing its text ($outcome)",
    ({ transition, preparation, outcome }) => {
      const baseDir = mkdtempSync(path.join(os.tmpdir(), "claude-stale-steer-"));
      const harness = makeMultiQueryHarness({ baseDir });
      let releaseControl!: () => void;
      const controlReply = new Promise<void>((resolve) => {
        releaseControl = resolve;
      });
      const offered = vi.spyOn(Queue, "offer");
      const restore = [() => offered.mockRestore()];
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
        });
        const first = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "Original work",
        });
        const query = harness.queries[0]!;
        const controlEntered = yield* Deferred.make<void>();
        const attachment = {
          type: "image" as const,
          id: "stale-steer-image-12345678-1234-1234-1234-123456789abc",
          name: "synthetic.png",
          mimeType: "image/png",
          sizeBytes: 4,
        };
        if (preparation === "permissions") {
          vi.spyOn(query, "setPermissionMode").mockImplementationOnce(async (mode) => {
            query.setPermissionModeCalls.push(mode);
            Effect.runSync(Deferred.succeed(controlEntered, undefined));
            await controlReply;
            if (outcome === "reject") throw new Error("Synthetic delayed control rejection");
          });
        } else {
          const fileSystem = yield* FileSystem.FileSystem;
          const originalRead = fileSystem.readFile;
          const { attachmentsDir } = yield* ServerConfig;
          const attachmentPath = path.join(attachmentsDir, attachmentRelativePath(attachment));
          const read = vi
            .spyOn(fileSystem, "readFile")
            .mockImplementation((filePath) =>
              filePath === attachmentPath
                ? Deferred.succeed(controlEntered, undefined).pipe(
                    Effect.andThen(Effect.promise(() => controlReply)),
                    Effect.andThen(
                      outcome === "reject"
                        ? originalRead(path.join(baseDir, "missing-after-turn"))
                        : Effect.succeed(Uint8Array.of(1, 2, 3, 4)),
                    ),
                  )
                : originalRead(filePath),
            );
          restore.push(() => read.mockRestore());
        }
        const steerText = "Late redirect";
        const steering = yield* adapter
          .steerTurn({
            threadId: session.threadId,
            input: steerText,
            interactionMode: "plan",
            ...(preparation === "attachment" ? { attachments: [attachment] } : {}),
          })
          .pipe(Effect.exit, Effect.forkChild);
        const preparing = yield* Deferred.await(controlEntered).pipe(
          Effect.as("entered"),
          Effect.raceFirst(Fiber.await(steering).pipe(Effect.as("finished"))),
        );
        if (preparing === "finished") {
          const finished = yield* Fiber.join(steering);
          if (Exit.isFailure(finished)) return yield* Effect.failCause(finished.cause);
        }
        assert.equal(preparing, "entered", "The controlled preparation must be suspended");
        if (transition === "completed" || transition === "next-turn") {
          const terminal = yield* adapter.streamEvents.pipe(
            Stream.filter(
              (event) => event.type === "turn.completed" && event.turnId === first.turnId,
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkChild,
          );
          emitSuccessResult(query, "synthetic-stale-steer", "synthetic-terminal", {});
          yield* Fiber.join(terminal);
        } else {
          yield* adapter.stopSession(session.threadId);
        }
        let replacementTurn: TurnId | undefined;
        if (transition === "replacement" || transition === "next-turn") {
          if (transition === "replacement") {
            yield* adapter.startSession({ threadId: session.threadId, runtimeMode: "full-access" });
          }
          replacementTurn = (yield* adapter.sendTurn({
            threadId: session.threadId,
            input: "New owner",
          })).turnId;
        }
        releaseControl();
        const result = yield* Fiber.join(steering);
        assert.isTrue(
          Exit.isFailure(result),
          "A stale preparation must be rejected, never re-admitted",
        );
        if (Exit.isFailure(result)) {
          const error = Option.getOrUndefined(Cause.findErrorOption(result.cause));
          assert.instanceOf(error, ProviderAdapterValidationError);
          assert.equal((error as ProviderAdapterValidationError).operation, "turn/steer.stale");
        }
        const latePrompts = offered.mock.calls.filter(([, item]) => {
          const entry = item as { type?: string; message?: SDKUserMessage };
          const content = entry.message?.message.content;
          return (
            entry.type === "message" &&
            Array.isArray(content) &&
            content.some(
              (block) =>
                typeof block === "object" && block.type === "text" && block.text === steerText,
            )
          );
        });
        assert.equal(latePrompts.length, 0);
        const current = (yield* adapter.listSessions()).find(
          (entry) => entry.threadId === session.threadId,
        );
        if (transition === "completed") {
          assert.equal(current?.status, "ready");
          assert.equal(current?.activeTurnId, undefined);
        } else if (transition === "stopped") {
          assert.equal(current, undefined);
        } else {
          assert.equal(current?.activeTurnId, replacementTurn);
          if (transition === "replacement") {
            assert.equal(harness.queries[1]?.setPermissionModeCalls.length, 0);
          } else {
            assert.equal(harness.queries.length, 1);
          }
        }
      }).pipe(
        Effect.ensuring(Effect.sync(releaseControl)),
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
        Effect.ensuring(
          Effect.sync(() => {
            restore.forEach((cleanup) => cleanup());
            rmSync(baseDir, { recursive: true, force: true });
          }),
        ),
      );
    },
  );

  it.effect("dispatches a steer as a normal turn when no turn is live", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "turn.started" || event.type === "turn.steered"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const steered = yield* adapter.steerTurn({
        threadId: session.threadId,
        input: "Steer with nothing running",
        attachments: [],
      });

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const started = runtimeEvents[0];
      assert.equal(started?.type, "turn.started");
      if (started?.type === "turn.started") {
        assert.equal(String(started.turnId), String(steered.turnId));
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("sends setPermissionMode on each turn of a plan then default sequence", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      // Plan differs from the spawn mode (bypassPermissions) -> request is sent
      // even though this is the first turn.
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Plan this",
        attachments: [],
        interactionMode: "plan",
      });
      assert.deepEqual(harness.query.setPermissionModeCalls, ["plan"]);

      // A following default turn auto-closes the stale plan turn and restores the
      // base bypassPermissions mode -> request is sent again.
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Now build it",
        attachments: [],
        interactionMode: "default",
      });
      assert.deepEqual(harness.query.setPermissionModeCalls, ["plan", "bypassPermissions"]);

      // The first-turn skip window has closed, so a third identical default turn
      // re-sends unconditionally rather than skipping.
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Keep going",
        attachments: [],
        interactionMode: "default",
      });
      assert.deepEqual(harness.query.setPermissionModeCalls, [
        "plan",
        "bypassPermissions",
        "bypassPermissions",
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each([
    {
      label: "embeds a supported image as base64",
      attachment: {
        type: "image" as const,
        id: "thread-claude-attachment-12345678-1234-1234-1234-123456789abc",
        name: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 4,
      },
      bytes: Uint8Array.from([1, 2, 3, 4]),
      input: "What's in this image?",
      attachedBlock: (_attachmentPath: string) => ({
        type: "image",
        source: { type: "base64", media_type: "image/png", data: "AQIDBA==" },
      }),
    },
    {
      label: "projects an unsupported image type as a readable file attachment",
      attachment: {
        type: "image" as const,
        id: "thread-claude-svg-12345678-1234-1234-1234-123456789abc",
        name: "diagram.svg",
        mimeType: "image/svg+xml",
        sizeBytes: 11,
      },
      bytes: new TextEncoder().encode("<svg></svg>"),
      input: "Inspect this diagram",
      attachedBlock: (attachmentPath: string) => ({
        type: "text",
        text: [
          "<attached_files>",
          "The user attached the following file(s), saved on disk. Read/extract them with your tools as needed; do not assume their contents.",
          `- "diagram.svg" - image/svg+xml - 11 B - ${attachmentPath}`,
          "</attached_files>",
        ].join("\n"),
      }),
    },
  ])("image attachment: $label", ({ attachment, bytes, input, attachedBlock }) => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), "claude-attachments-"));
    const harness = makeHarness({ cwd: "/tmp/project-claude-attachments", baseDir });
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(baseDir, { recursive: true, force: true })),
      );

      const adapter = yield* ClaudeAdapter;
      const { attachmentsDir } = yield* ServerConfig;
      const attachmentPath = path.join(attachmentsDir, attachmentRelativePath(attachment));
      mkdirSync(path.dirname(attachmentPath), { recursive: true });
      writeFileSync(attachmentPath, bytes);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input,
        attachments: [attachment],
      });

      const promptMessage = yield* Effect.promise(() =>
        readFirstPromptMessage(harness.getLastCreateQueryInput()),
      );
      assert.deepEqual<unknown>(promptMessage?.message.content, [
        { type: "text", text: input },
        attachedBlock(attachmentPath),
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "omits images from runtime events, retains no snapshot bodies, and leaves SDK messages unchanged",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "Inspect the screenshot",
          attachments: [],
        });
        const data = Buffer.alloc(512 * 1024, 123).toString("base64");
        const image = { type: "image", source: { type: "base64", media_type: "image/png", data } };
        const assistant = {
          type: "assistant",
          session_id: "sdk-session-images",
          uuid: "assistant-images",
          parent_tool_use_id: null,
          message: {
            id: "assistant-message-images",
            content: [
              {
                type: "tool_use",
                id: "tool-images",
                name: "mcp__computer__screenshot",
                input: { reference: image },
              },
            ],
          },
        };
        const user = {
          type: "user",
          session_id: "sdk-session-images",
          uuid: "user-images",
          parent_tool_use_id: null,
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "tool-images", content: [image] }],
          },
        };
        harness.query.emit({
          type: "stream_event",
          session_id: "sdk-session-images",
          uuid: "stream-images",
          parent_tool_use_id: null,
          event: {
            type: "content_block_start",
            index: 0,
            content_block: assistant.message.content[0],
          },
        } as unknown as SDKMessage);
        harness.query.emit(assistant as unknown as SDKMessage);
        harness.query.emit(user as unknown as SDKMessage);
        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-images",
          uuid: "result-images",
        } as unknown as SDKMessage);
        const events = Array.from(yield* Fiber.join(eventsFiber));
        const snapshot = yield* adapter.readThread(session.threadId);
        assert.lengthOf(snapshot.turns, 1);
        assert.deepEqual(snapshot.turns[0]!.items, []);
        const eventJson = JSON.stringify(events);
        assert.include(eventJson, '"synaraImageOmitted":true');
        assert.notInclude(eventJson, data);
        assert.isBelow(eventJson.length, 30_000);
        assert.equal(image.source.data, data);
        assert.strictEqual(assistant.message.content[0]!.input.reference, image);
        assert.strictEqual(user.message.content[0]!.content[0], image);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("classifies exact image generation tools while preserving other tool kinds", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed"),
        Stream.runCollect,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Exercise image tool classification",
        attachments: [],
      });
      const cases = [
        ["generate_image", "image_generation"],
        ["image_gen", "image_generation"],
        ["image_edit", "image_generation"],
        ["mcp__visuals__generate_image", "image_generation"],
        ["mcp__agent_image__image_edit", "image_generation"],
        ["mcp__agentmail__send_message", "mcp_tool_call"],
        ["mcp__image_gen__view_image", "mcp_tool_call"],
        ["mcp__visuals__render__generate_image", "mcp_tool_call"],
        ["view_image", "image_view"],
        ["generate_image_thumbnail", "image_view"],
        ["Edit", "file_change"],
        ["Bash", "command_execution"],
      ] as const;
      const input = { prompt: "Generate an image", path: "/tmp/example.png" };
      for (const [index, [name]] of cases.entries()) {
        harness.query.emit({
          type: "stream_event",
          session_id: "sdk-session-image-kinds",
          uuid: `stream-image-kind-${index}`,
          parent_tool_use_id: null,
          event: {
            type: "content_block_start",
            index,
            content_block: { type: "tool_use", id: `image-kind-${index}`, name, input },
          },
        } as unknown as SDKMessage);
      }
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-image-kinds",
        uuid: "assistant-image-kinds",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-image-kinds",
          content: cases.map(([name], index) => ({
            type: "tool_use",
            id: `image-kind-${index}`,
            name,
            input,
          })),
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "user",
        session_id: "sdk-session-image-kinds",
        uuid: "user-image-kinds",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: cases.map(([name], index) => ({
            type: "tool_result",
            tool_use_id: `image-kind-${index}`,
            content: name === "image_edit" ? "Image edit failed" : "Tool finished",
            is_error: name === "image_edit",
          })),
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-image-kinds",
        uuid: "result-image-kinds",
      } as unknown as SDKMessage);
      const events = Array.from(yield* Fiber.join(eventsFiber));
      for (const [index, [name, itemType]] of cases.entries()) {
        const toolEvents = events.filter(
          (event) =>
            (event.type === "item.started" || event.type === "item.completed") &&
            event.itemId === `image-kind-${index}`,
        );
        assert.lengthOf(toolEvents, 2, name);
        for (const event of toolEvents) {
          if (event.type !== "item.started" && event.type !== "item.completed") {
            assert.fail("expected a tool lifecycle event");
            continue;
          }
          assert.equal(event.payload.itemType, itemType, name);
          assert.deepInclude(event.payload.data, { toolName: name, input });
          if (itemType === "image_generation") {
            assert.equal(event.payload.title, "Image generation");
          }
          if (event.type === "item.completed") {
            assert.equal(event.payload.status, name === "image_edit" ? "failed" : "completed");
          }
        }
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("maps Claude stream/runtime messages to canonical provider runtime events", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 10).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-sonnet-4-5",
        },
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });
      const commandWhoseTruncationEndsInWhitespace = `${"x".repeat(399)} \nignored`;

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-1",
        uuid: "stream-0",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "text",
            text: "",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-1",
        uuid: "stream-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "Hi",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-1",
        uuid: "stream-2",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 0,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-1",
        uuid: "stream-3",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool-1",
            name: "Bash",
            input: {
              command: commandWhoseTruncationEndsInWhitespace,
            },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-1",
        uuid: "stream-4",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 1,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-1",
        uuid: "assistant-1",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-1",
          content: [{ type: "text", text: "Hi" }],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-1",
        uuid: "result-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.completed",
          "item.started",
          "item.completed",
          "turn.completed",
        ],
      );

      const turnStarted = runtimeEvents[3];
      assert.equal(turnStarted?.type, "turn.started");
      if (turnStarted?.type === "turn.started") {
        assert.equal(String(turnStarted.turnId), String(turn.turnId));
      }

      const deltaEvent = runtimeEvents.find((event) => event.type === "content.delta");
      assert.equal(deltaEvent?.type, "content.delta");
      if (deltaEvent?.type === "content.delta") {
        assert.equal(deltaEvent.payload.delta, "Hi");
        assert.equal(String(deltaEvent.turnId), String(turn.turnId));
        assert.deepEqual(deltaEvent.raw?.payload, {});
      }

      const toolStarted = runtimeEvents.find((event) => event.type === "item.started");
      assert.equal(toolStarted?.type, "item.started");
      if (toolStarted?.type === "item.started") {
        assert.equal(toolStarted.payload.itemType, "command_execution");
        assert.equal(toolStarted.payload.detail, `Bash: ${"x".repeat(399)}`);
      }

      const assistantCompletedIndex = runtimeEvents.findIndex(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "assistant_message",
      );
      const toolStartedIndex = runtimeEvents.findIndex((event) => event.type === "item.started");
      assert.equal(
        assistantCompletedIndex >= 0 &&
          toolStartedIndex >= 0 &&
          assistantCompletedIndex < toolStartedIndex,
        true,
      );

      const turnCompleted = runtimeEvents[runtimeEvents.length - 1];
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "completed");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("maps Claude reasoning deltas, streamed tool inputs, and tool results", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed"),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "thinking-message-start",
        parent_tool_use_id: null,
        event: { type: "message_start", message: { id: "thinking-message" } },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "thinking-block-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 2,
          content_block: { type: "thinking", thinking: "First ", signature: "never-display" },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-thinking",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 2,
          delta: {
            type: "thinking_delta",
            thinking: "Let",
          },
        },
      } as unknown as SDKMessage);

      for (let snapshot = 0; snapshot < 2; snapshot += 1) {
        harness.query.emit({
          type: "assistant",
          session_id: "sdk-session-tool-streams",
          uuid: `thinking-snapshot-${snapshot}`,
          parent_tool_use_id: null,
          message: {
            id: "thinking-message",
            role: "assistant",
            content: [
              { type: "thinking", thinking: "First Let us check", signature: "never-display" },
            ],
          },
        } as unknown as SDKMessage);
      }
      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "thinking-stop",
        parent_tool_use_id: null,
        event: { type: "content_block_stop", index: 2 },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "second-message-start",
        parent_tool_use_id: null,
        event: { type: "message_start", message: { id: "second-message" } },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "second-thinking",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 2,
          delta: { type: "thinking_delta", thinking: "Next" },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "second-thinking-stop",
        parent_tool_use_id: null,
        event: { type: "content_block_stop", index: 2 },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-tool-streams",
        uuid: "second-thinking-snapshot",
        parent_tool_use_id: null,
        message: {
          id: "second-message",
          role: "assistant",
          content: [{ type: "thinking", thinking: "Next revised", signature: "never-display" }],
        },
      } as unknown as SDKMessage);
      for (const uuid of ["snapshot-only", "snapshot-only-repeat"]) {
        harness.query.emit({
          type: "assistant",
          session_id: "sdk-session-tool-streams",
          uuid,
          parent_tool_use_id: null,
          message: {
            id: "snapshot-only-message",
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Snapshot only", signature: "never-display" },
              { type: "redacted_thinking", data: "never-display" },
            ],
          },
        } as unknown as SDKMessage);
      }

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-tool-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool-grep-1",
            name: "Grep",
            input: {},
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-tool-input-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 1,
          delta: {
            type: "input_json_delta",
            partial_json: '{"pattern":"foo","path":"src"}',
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-tool-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 1,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-tool-streams",
        uuid: "user-tool-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-grep-1",
              content: "src/example.ts:1:foo",
            },
          ],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-tool-streams",
        uuid: "result-tool-streams",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "item.started",
          "content.delta",
          "content.delta",
          "content.delta",
          "item.completed",
          "item.started",
          "content.delta",
          "item.completed",
          "content.delta",
          "item.completed",
          "item.started",
          "content.delta",
          "item.completed",
          "item.started",
          "item.updated",
          "item.updated",
          "item.completed",
          "turn.completed",
        ],
      );

      const reasoningDelta = runtimeEvents.find(
        (event) => event.type === "content.delta" && event.payload.streamKind === "reasoning_text",
      );
      assert.equal(reasoningDelta?.type, "content.delta");
      if (reasoningDelta?.type === "content.delta") {
        assert.equal(reasoningDelta.payload.delta, "First ");
        assert.equal(String(reasoningDelta.turnId), String(turn.turnId));
      }

      const reasoningStarted = runtimeEvents.find(
        (event) => event.type === "item.started" && event.payload.itemType === "reasoning",
      );
      const reasoningCompleted = runtimeEvents.find(
        (event) => event.type === "item.completed" && event.payload.itemType === "reasoning",
      );
      assert.equal(reasoningDelta?.itemId, reasoningStarted?.itemId);
      assert.equal(reasoningCompleted?.itemId, reasoningStarted?.itemId);
      if (reasoningCompleted?.type === "item.completed") {
        assert.equal(reasoningCompleted.payload.detail, "First Let us check");
      }
      const completedReasoning = runtimeEvents.filter(
        (event): event is Extract<ProviderRuntimeEvent, { type: "item.completed" }> =>
          event.type === "item.completed" && event.payload.itemType === "reasoning",
      );
      assert.deepEqual(
        completedReasoning.map((event) => event.payload.detail),
        ["First Let us check", "Next", "Next revised", "Snapshot only"],
      );
      assert.equal(new Set(completedReasoning.map((event) => event.itemId)).size, 3);
      const toolStarted = runtimeEvents.find(
        (event) => event.type === "item.started" && event.payload.itemType === "dynamic_tool_call",
      );
      assert.equal(toolStarted?.type, "item.started");
      if (toolStarted?.type === "item.started") {
        assert.equal(toolStarted.payload.itemType, "dynamic_tool_call");
      }

      const toolInputUpdated = runtimeEvents.find(
        (event) =>
          event.type === "item.updated" &&
          (event.payload.data as { input?: { pattern?: string; path?: string } } | undefined)?.input
            ?.pattern === "foo",
      );
      assert.equal(toolInputUpdated?.type, "item.updated");
      if (toolInputUpdated?.type === "item.updated") {
        assert.deepEqual(toolInputUpdated.payload.data, {
          toolCallId: "tool-grep-1",
          callId: "tool-grep-1",
          toolName: "Grep",
          input: {
            pattern: "foo",
            path: "src",
          },
        });
      }

      const toolResultUpdated = runtimeEvents.find(
        (event) =>
          event.type === "item.updated" &&
          (event.payload.data as { result?: { tool_use_id?: string } } | undefined)?.result
            ?.tool_use_id === "tool-grep-1",
      );
      assert.equal(toolResultUpdated?.type, "item.updated");
      if (toolResultUpdated?.type === "item.updated") {
        assert.equal(
          (
            toolResultUpdated.payload.data as {
              result?: { content?: string };
            }
          ).result?.content,
          "src/example.ts:1:foo",
        );
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("emits a turn diff update when Claude finishes a file-change tool", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 13).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "edit the file",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-file-edit",
        uuid: "stream-text-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "text",
            text: "",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-file-edit",
        uuid: "stream-text-delta",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "Updated it.",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-file-edit",
        uuid: "stream-text-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 0,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-file-edit",
        uuid: "stream-edit-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool-edit-1",
            name: "Edit",
            input: {
              file_path: "src/example.ts",
              old_string: "before",
              new_string: "after",
            },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-file-edit",
        uuid: "stream-edit-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 1,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-file-edit",
        uuid: "user-edit-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-edit-1",
              content: "Updated src/example.ts",
            },
          ],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-file-edit",
        uuid: "result-file-edit",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const diffUpdatedIndex = runtimeEvents.findIndex(
        (event) => event.type === "turn.diff.updated",
      );
      const turnCompletedIndex = runtimeEvents.findIndex(
        (event) => event.type === "turn.completed",
      );

      assert.equal(diffUpdatedIndex >= 0, true);
      assert.equal(turnCompletedIndex >= 0, true);
      assert.equal(diffUpdatedIndex < turnCompletedIndex, true);

      const diffUpdated = runtimeEvents[diffUpdatedIndex];
      assert.equal(diffUpdated?.type, "turn.diff.updated");
      if (diffUpdated?.type === "turn.diff.updated") {
        assert.equal(String(diffUpdated.turnId), String(turn.turnId));
        assert.equal(diffUpdated.payload.unifiedDiff, "");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("attributes late task messages to the turn that started the task", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const taskEvents: Array<ProviderRuntimeEvent> = [];
      const firstTurnCompleted = yield* Deferred.make<void>();
      const taskCompleted = yield* Deferred.make<void>();
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => {
          if (event.type === "turn.completed") {
            return Deferred.succeed(firstTurnCompleted, undefined);
          }
          if (!event.type.startsWith("task.")) return Effect.void;
          taskEvents.push(event);
          return event.type === "task.completed"
            ? Deferred.succeed(taskCompleted, undefined)
            : Effect.void;
        }),
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const firstTurn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Run sleep 60 in the background",
        attachments: [],
      });
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "late-task",
        task_type: "local_bash",
        description: "Run sleep 60",
        session_id: "sdk-session-late-task",
        uuid: "late-task-started",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-late-task",
        uuid: "late-task-first-result",
      } as unknown as SDKMessage);
      yield* Deferred.await(firstTurnCompleted);

      const secondTurn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Something else",
        attachments: [],
      });
      assert.notEqual(String(secondTurn.turnId), String(firstTurn.turnId));
      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "late-task",
        description: "Run sleep 60",
        session_id: "sdk-session-late-task",
        uuid: "late-task-progress",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "late-task",
        status: "stopped",
        output_file: "",
        summary: "Stopped",
        session_id: "sdk-session-late-task",
        uuid: "late-task-notification",
      } as unknown as SDKMessage);

      yield* Deferred.await(taskCompleted);
      assert.deepEqual(
        taskEvents.map((event) => [event.type, String(event.turnId)]),
        [
          ["task.started", String(firstTurn.turnId)],
          ["task.progress", String(firstTurn.turnId)],
          ["task.completed", String(firstTurn.turnId)],
        ],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("reports a subagent's resolved model once per distinct model", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn.completed" && event.providerRefs?.providerThreadId === undefined,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "delegate this",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-subagent-model",
        uuid: "stream-subagent-model-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-task-model",
            name: "Task",
            input: {
              description: "Review the database layer",
              prompt: "Audit the SQL changes",
              subagent_type: "code-reviewer",
            },
          },
        },
      } as unknown as SDKMessage);

      const emitSubagentAssistant = (uuid: string, model: string) =>
        harness.query.emit({
          type: "assistant",
          session_id: "sdk-session-subagent-model",
          uuid,
          parent_tool_use_id: "tool-task-model",
          message: {
            id: `message-${uuid}`,
            model,
            content: [{ type: "text", text: "Reviewing." }],
            usage: { input_tokens: 10, output_tokens: 5 },
          },
        } as unknown as SDKMessage);
      emitSubagentAssistant("assistant-subagent-model-1", "claude-haiku-5-5");
      emitSubagentAssistant("assistant-subagent-model-2", "claude-haiku-5-5");
      emitSubagentAssistant("assistant-subagent-model-3", "claude-haiku-5-5[1m]");
      emitSubagentAssistant("assistant-subagent-model-4", "claude-sonnet-5-5[1m]");
      emitSubagentAssistant("assistant-subagent-model-5", "<synthetic>");
      emitSubagentAssistant("assistant-subagent-model-6", "");

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-subagent-model",
        uuid: "result-subagent-model-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const modelEvents = runtimeEvents.filter((event) => event.type === "thread.metadata.updated");
      assert.deepEqual(
        modelEvents.map((event) => event.payload),
        [{ metadata: { model: "claude-haiku-5-5" } }, { metadata: { model: "claude-sonnet-5-5" } }],
      );
      assert.equal(
        modelEvents.every((event) => event.providerRefs?.providerThreadId === "tool-task-model"),
        true,
      );
      assert.equal(
        modelEvents.every((event) => event.providerRefs?.providerParentThreadId === THREAD_ID),
        true,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("routes subagent-tagged messages to a child provider thread", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn.completed" && event.providerRefs?.providerThreadId === undefined,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "delegate this",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-subagent",
        uuid: "stream-subagent-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-task-1",
            name: "Task",
            input: {
              description: "Review the database layer",
              prompt: "Audit the SQL changes",
              subagent_type: "code-reviewer",
            },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-1",
        tool_use_id: "tool-task-1",
        subagent_type: "code-reviewer",
        description: "Review the database layer",
        session_id: "sdk-session-subagent",
        uuid: "task-started-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-subagent",
        uuid: "assistant-subagent-1",
        parent_tool_use_id: "tool-task-1",
        message: {
          id: "assistant-message-subagent-1",
          content: [{ type: "text", text: "Reviewing the migration now." }],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-subagent",
        uuid: "assistant-subagent-block-2",
        parent_tool_use_id: "tool-task-1",
        message: {
          id: "assistant-message-subagent-1",
          content: [{ type: "text", text: "The migration looks correct." }],
          usage: { input_tokens: 10, output_tokens: 8 },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "tool_progress",
        tool_use_id: "tool-subagent-heartbeat-1",
        tool_name: "Grep",
        parent_tool_use_id: "tool-task-1",
        elapsed_time_seconds: 5,
        heartbeat: true,
        session_id: "sdk-session-subagent",
        uuid: "tool-progress-subagent-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "task-1",
        tool_use_id: "tool-task-1",
        description: "Review the database layer",
        usage: { total_tokens: 123, tool_uses: 4, duration_ms: 987 },
        session_id: "sdk-session-subagent",
        uuid: "task-progress-subagent-1",
        summary: "  Reviewing the migration.\n",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "task-1",
        tool_use_id: "tool-task-1",
        status: "completed",
        output_file: "/tmp/task-1-output.md",
        summary: "  Reviewed the migration.\n",
        session_id: "sdk-session-subagent",
        uuid: "task-notification-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-subagent",
        uuid: "result-subagent-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const childEvents = runtimeEvents.filter(
        (event) => event.providerRefs?.providerThreadId === "tool-task-1",
      );
      assert.deepEqual(
        childEvents
          .filter((event) => event.type === "thread.token-usage.updated")
          .map((event) => event.payload.usage.totalProcessedTokens),
        [15, 18, undefined, 18],
      );
      assert.equal(
        childEvents.every((event) => event.providerRefs?.providerParentThreadId === THREAD_ID),
        true,
      );
      assert.equal(
        childEvents.some((event) => event.type === "turn.started"),
        true,
      );
      assert.equal(
        childEvents.some(
          (event) => event.type === "tool.progress" && event.payload.toolName === "Grep",
        ),
        true,
      );

      const collabStarted = runtimeEvents.find(
        (event) =>
          event.type === "item.started" && event.payload.itemType === "collab_agent_tool_call",
      );
      assert.equal(collabStarted?.type, "item.started");
      if (collabStarted?.type === "item.started") {
        const data = collabStarted.payload.data as Record<string, unknown>;
        assert.equal(data.receiverThreadId, "tool-task-1");
        assert.equal(data.agentType, "code-reviewer");
        assert.equal(data.nickname, "Review the database layer");
      }

      // The subagent's assistant text streams on the child thread, never the parent.
      const textDeltas = runtimeEvents.filter(
        (event) =>
          event.type === "content.delta" && event.payload.delta.includes("Reviewing the migration"),
      );
      assert.equal(textDeltas.length > 0, true);
      assert.equal(
        textDeltas.every((event) => event.providerRefs?.providerThreadId === "tool-task-1"),
        true,
      );

      // Subagent usage (assistant per-call + task_progress) feeds only the child meter.
      const usageEvents = runtimeEvents.filter(
        (event) => event.type === "thread.token-usage.updated",
      );
      assert.equal(usageEvents.length > 0, true);
      assert.equal(
        usageEvents.every((event) => event.providerRefs?.providerThreadId === "tool-task-1"),
        true,
      );
      const taskUsage = usageEvents.find(
        (event) =>
          event.type === "thread.token-usage.updated" && event.payload.usage.usedTokens === 123,
      );
      assert.equal(taskUsage?.type, "thread.token-usage.updated");

      const taskProgress = runtimeEvents.find((event) => event.type === "task.progress");
      assert.equal(taskProgress?.type, "task.progress");
      if (taskProgress?.type === "task.progress") {
        assert.equal(taskProgress.payload.summary, "Reviewing the migration.");
      }
      const taskCompleted = runtimeEvents.find((event) => event.type === "task.completed");
      assert.equal(taskCompleted?.type, "task.completed");
      if (taskCompleted?.type === "task.completed") {
        assert.equal(taskCompleted.payload.summary, "Reviewed the migration.");
      }

      const childTurnCompleted = childEvents.find((event) => event.type === "turn.completed");
      assert.equal(childTurnCompleted?.type, "turn.completed");
      if (childTurnCompleted?.type === "turn.completed") {
        assert.equal(childTurnCompleted.payload.state, "completed");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps async Bash progress on the parent thread", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn.completed" && event.providerRefs?.providerThreadId === undefined,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "run the browser tests",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-async-bash",
        uuid: "stream-async-bash-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-bash-1",
            name: "Bash",
            input: { command: "bun run test:browser" },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-bash-1",
        task_type: "local_bash",
        tool_use_id: "tool-bash-1",
        description: "Run browser tests",
        session_id: "sdk-session-async-bash",
        uuid: "task-started-async-bash-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "tool_progress",
        tool_use_id: "tool-bash-1-heartbeat-0",
        tool_name: "Bash",
        parent_tool_use_id: "tool-bash-1",
        elapsed_time_seconds: 30,
        heartbeat: true,
        session_id: "sdk-session-async-bash",
        uuid: "tool-progress-async-bash-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-async-bash",
        uuid: "user-async-bash-result-1",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-bash-1",
              content: "Tests passed",
            },
          ],
        },
      } as unknown as SDKMessage);

      // A heartbeat already in flight when the command finished.
      harness.query.emit({
        type: "tool_progress",
        tool_use_id: "tool-bash-1-heartbeat-1",
        tool_name: "Bash",
        parent_tool_use_id: "tool-bash-1",
        elapsed_time_seconds: 60,
        heartbeat: true,
        session_id: "sdk-session-async-bash",
        uuid: "tool-progress-async-bash-2",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-async-bash",
        uuid: "result-async-bash-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.equal(
        runtimeEvents.some((event) => event.providerRefs?.providerThreadId !== undefined),
        false,
      );
      // Heartbeats report on the Bash call itself, so they update its row
      // instead of opening one row per heartbeat; a late one cannot reopen it.
      const progress = runtimeEvents.flatMap((event) =>
        event.type === "tool.progress" ? [event.payload] : [],
      );
      assert.deepEqual(progress, [
        { toolUseId: "tool-bash-1", toolName: "Bash", elapsedSeconds: 30 },
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  // Subagent conversations arrive as complete assistant/user messages only — the CLI
  // forwards no stream events for them — so every message after the first, and every
  // tool call, must project from the snapshots alone.
  it.effect("projects a complete-message subagent conversation onto the child thread", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn.completed" && event.providerRefs?.providerThreadId === undefined,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "delegate this",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-subagent",
        uuid: "stream-subagent-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-task-1",
            name: "Task",
            input: {
              description: "Explore the codebase",
              prompt: "Find the relevant modules",
              subagent_type: "explore",
            },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-subagent",
        uuid: "assistant-subagent-1",
        parent_tool_use_id: "tool-task-1",
        message: {
          id: "assistant-message-subagent-1",
          content: [{ type: "text", text: "First update from the subagent." }],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-subagent",
        uuid: "assistant-subagent-2",
        parent_tool_use_id: "tool-task-1",
        message: {
          id: "assistant-message-subagent-2",
          content: [
            {
              type: "tool_use",
              id: "tool-grep-1",
              name: "Bash",
              input: { command: "rg foo" },
            },
          ],
          usage: { input_tokens: 20, output_tokens: 8 },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-subagent",
        uuid: "user-subagent-1",
        parent_tool_use_id: "tool-task-1",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-grep-1",
              content: [{ type: "text", text: "2 matches" }],
            },
          ],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-subagent",
        uuid: "assistant-subagent-3",
        parent_tool_use_id: "tool-task-1",
        message: {
          id: "assistant-message-subagent-3",
          content: [{ type: "text", text: "Final summary: everything checks out." }],
          usage: { input_tokens: 30, output_tokens: 12 },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-subagent",
        uuid: "result-subagent-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const childEvents = runtimeEvents.filter(
        (event) => event.providerRefs?.providerThreadId === "tool-task-1",
      );
      assert.equal(
        childEvents.every((event) => event.providerRefs?.providerParentThreadId === THREAD_ID),
        true,
      );

      // Every assistant message's text projects — not just the first one.
      const childDeltaText = childEvents
        .filter((event) => event.type === "content.delta")
        .map((event) => (event.type === "content.delta" ? event.payload.delta : ""))
        .join("");
      assert.equal(childDeltaText.includes("First update from the subagent."), true);
      assert.equal(childDeltaText.includes("Final summary: everything checks out."), true);
      const childMessageCompletions = childEvents.filter(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "assistant_message",
      );
      assert.equal(childMessageCompletions.length, 2);

      // Tool calls from complete assistant messages open on the child thread and
      // complete when the matching tool_result arrives.
      const toolStarted = childEvents.find(
        (event) =>
          event.type === "item.started" && event.providerRefs?.providerItemId === "tool-grep-1",
      );
      assert.equal(toolStarted?.type, "item.started");
      if (toolStarted?.type === "item.started") {
        const data = toolStarted.payload.data as Record<string, unknown>;
        assert.equal(data.toolName, "Bash");
        assert.deepEqual(data.input, { command: "rg foo" });
      }
      const toolCompleted = childEvents.find(
        (event) =>
          event.type === "item.completed" && event.providerRefs?.providerItemId === "tool-grep-1",
      );
      assert.equal(toolCompleted?.type, "item.completed");
      if (toolCompleted?.type === "item.completed") {
        assert.equal(toolCompleted.payload.status, "completed");
      }

      // The subagent's internal tool never leaks onto the parent thread.
      assert.equal(
        runtimeEvents.some(
          (event) =>
            event.providerRefs?.providerThreadId === undefined &&
            event.providerRefs?.providerItemId === "tool-grep-1",
        ),
        false,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("announces newly backgrounded tasks once with a background notice", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const warningsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "runtime.warning"),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "bg-1", task_type: "local_bash", description: "sleep 120" }],
        session_id: "sdk-session-bg",
        uuid: "bg-change-1",
      } as unknown as SDKMessage);
      // Same task again plus additions: only the non-ambient addition is
      // announced, and the ambient task is left out of the notice's task list.
      harness.query.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [
          { task_id: "bg-1", task_type: "local_bash", description: "sleep 120" },
          { task_id: "bg-2", task_type: "subagent", description: "beta" },
          { task_id: "bg-amb", task_type: "monitor", description: "watch logs", ambient: true },
        ],
        session_id: "sdk-session-bg",
        uuid: "bg-change-2",
      } as unknown as SDKMessage);
      // An ambient-only addition announces nothing.
      harness.query.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [
          { task_id: "bg-1", task_type: "local_bash", description: "sleep 120" },
          { task_id: "bg-2", task_type: "subagent", description: "beta" },
          { task_id: "bg-amb", task_type: "monitor", description: "watch logs", ambient: true },
          { task_id: "bg-amb-2", task_type: "local_bash", description: "index", ambient: true },
        ],
        session_id: "sdk-session-bg",
        uuid: "bg-change-ambient",
      } as unknown as SDKMessage);
      // Removal-only change announces nothing.
      harness.query.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "bg-2", task_type: "subagent", description: "beta" }],
        session_id: "sdk-session-bg",
        uuid: "bg-change-3",
      } as unknown as SDKMessage);
      // Sentinel unknown subtype closes the collection window; its warning
      // arriving third proves the removal produced no notice.
      harness.query.emit({
        type: "system",
        subtype: "permission_denied",
        tool_name: "Sentinel",
        decision_reason: "end of stream",
        session_id: "sdk-session-bg",
        uuid: "bg-sentinel",
      } as unknown as SDKMessage);

      const warnings = Array.from(yield* Fiber.join(warningsFiber));
      assert.deepEqual(
        warnings.map((event) => (event.type === "runtime.warning" ? event.payload.message : "")),
        ["sleep 120", "beta", "Sentinel was denied: end of stream"],
      );
      const firstNotice = warnings[0];
      assert.equal(firstNotice?.type, "runtime.warning");
      if (firstNotice?.type === "runtime.warning") {
        // The SDK message rides on detail so ingestion can tell background
        // notices apart from plain runtime warnings.
        const detail = firstNotice.payload.detail as Record<string, unknown>;
        assert.equal(detail.subtype, "background_tasks_changed");
      }
      const secondNotice = warnings[1];
      if (secondNotice?.type === "runtime.warning") {
        const detail = secondNotice.payload.detail as { tasks?: Array<{ task_id: string }> };
        assert.deepEqual(
          detail.tasks?.map((task) => task.task_id),
          ["bg-1", "bg-2"],
        );
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const { subtype, message, expectedPayload } of [
    {
      subtype: "vcs_state_changed",
      message: { kind: "commit", cwd: "/repo/worktree" },
      expectedPayload: { kind: "commit", cwd: "/repo/worktree" },
    },
    {
      subtype: "code_change_published",
      message: {
        provider: "github-enterprise",
        url: "https://unverified.example/other/repo/pull/42",
        repo: "other/repo",
        identifier: "42",
        action: "created",
        branch: "unverified-branch",
        cwd: "/unverified/workspace",
      },
      expectedPayload: { kind: "code_change_published" },
    },
  ]) {
    it.effect(`projects ${subtype} system messages as vcs.state.changed events`, () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "vcs.state.changed" ||
              event.type === "runtime.warning" ||
              event.type.startsWith("item."),
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });

        harness.query.emit({
          type: "system",
          subtype,
          ...message,
          session_id: "sdk-session-vcs",
          uuid: "vcs-1",
        } as unknown as SDKMessage);
        // The sentinel proves known Git notifications do not become warnings;
        // publication URLs and branches never become trusted metadata either.
        harness.query.emit({
          type: "system",
          subtype: "permission_denied",
          tool_name: "Sentinel",
          decision_reason: "end of stream",
          session_id: "sdk-session-vcs",
          uuid: "vcs-sentinel",
        } as unknown as SDKMessage);

        const events = Array.from(yield* Fiber.join(eventsFiber));
        assert.equal(events[0]?.type, "vcs.state.changed");
        if (events[0]?.type === "vcs.state.changed") {
          assert.deepEqual(events[0].payload, expectedPayload);
          assert.equal(events[0].threadId, THREAD_ID);
        }
        assert.equal(events[1]?.type, "runtime.warning");
        if (events[1]?.type === "runtime.warning") {
          assert.equal(events[1].payload.message, "Sentinel was denied: end of stream");
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect("still announces a task backgrounded via task_updated before the snapshot", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const warningsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "runtime.warning"),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      // The SDK can patch the individual task before the aggregate snapshot
      // lands. The patch must not pre-seed the announce diff, or the snapshot
      // would treat the task as already known and never emit the notice.
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "bg-race-1",
        patch: { is_backgrounded: true },
        session_id: "sdk-session-bg-race",
        uuid: "bg-race-update-1",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "bg-race-1", task_type: "local_bash", description: "sleep 5" }],
        session_id: "sdk-session-bg-race",
        uuid: "bg-race-change-1",
      } as unknown as SDKMessage);
      // Sentinel unknown subtype closes the collection window; the notice must
      // arrive before it.
      harness.query.emit({
        type: "system",
        subtype: "permission_denied",
        tool_name: "Sentinel",
        decision_reason: "end of stream",
        session_id: "sdk-session-bg-race",
        uuid: "bg-race-sentinel",
      } as unknown as SDKMessage);

      const warnings = Array.from(yield* Fiber.join(warningsFiber));
      assert.deepEqual(
        warnings.map((event) => (event.type === "runtime.warning" ? event.payload.message : "")),
        ["sleep 5", "Sentinel was denied: end of stream"],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("announces a task again after a foreground patch", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const warningsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "runtime.warning"),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const backgroundSnapshot = (uuid: string, description: string) =>
        harness.query.emit({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [{ task_id: "bg-returning", task_type: "local_bash", description }],
          session_id: "sdk-session-bg-returning",
          uuid,
        } as unknown as SDKMessage);

      backgroundSnapshot("bg-returning-change-1", "first background run");
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "bg-returning",
        patch: { is_backgrounded: false },
        session_id: "sdk-session-bg-returning",
        uuid: "bg-returning-update-foreground",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "bg-returning",
        patch: { is_backgrounded: true },
        session_id: "sdk-session-bg-returning",
        uuid: "bg-returning-update-background",
      } as unknown as SDKMessage);
      backgroundSnapshot("bg-returning-change-2", "second background run");
      harness.query.emit({
        type: "system",
        subtype: "permission_denied",
        tool_name: "Sentinel",
        decision_reason: "end of stream",
        session_id: "sdk-session-bg-returning",
        uuid: "bg-returning-sentinel",
      } as unknown as SDKMessage);

      const warnings = Array.from(yield* Fiber.join(warningsFiber));
      assert.deepEqual(
        warnings.map((event) => (event.type === "runtime.warning" ? event.payload.message : "")),
        ["first background run", "second background run", "Sentinel was denied: end of stream"],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("surfaces Claude Auto permission denials as a specific warning", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const warningFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "runtime.warning"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "auto",
      });

      harness.query.emit({
        type: "system",
        subtype: "permission_denied",
        tool_name: "Bash",
        tool_use_id: "tool-denied-1",
        decision_reason_type: "classifier",
        decision_reason: "The command could modify system settings.",
        message: "Permission denied",
        session_id: "sdk-session-denial",
        uuid: "denial-1",
      } as unknown as SDKMessage);

      const warning = yield* Fiber.join(warningFiber);
      assert.equal(warning._tag, "Some");
      if (warning._tag !== "Some" || warning.value.type !== "runtime.warning") return;
      assert.equal(
        warning.value.payload.message,
        "Bash was denied: The command could modify system settings.",
      );
      assert.equal(
        (warning.value.payload.detail as Record<string, unknown>).tool_use_id,
        "tool-denied-1",
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("drops zombie-tagged messages after a subagent task settles", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn.completed" && event.providerRefs?.providerThreadId === undefined,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "delegate this",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-zombie",
        uuid: "stream-zombie-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-task-zombie",
            name: "Task",
            input: {
              description: "Sleep repeatedly",
              prompt: "Sleep in a loop",
              subagent_type: "worker-low",
            },
          },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-zombie",
        tool_use_id: "tool-task-zombie",
        subagent_type: "worker-low",
        description: "Sleep repeatedly",
        session_id: "sdk-session-zombie",
        uuid: "task-started-zombie",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-zombie",
        uuid: "assistant-zombie-1",
        parent_tool_use_id: "tool-task-zombie",
        message: {
          id: "assistant-message-zombie-1",
          content: [{ type: "text", text: "Sleeping now." }],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      } as unknown as SDKMessage);
      // The user stopped the task; the SDK settles it — in the real stream a
      // terminal task_updated patch lands first (retiring the run), then the
      // task_notification follows.
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "task-zombie",
        patch: { status: "killed" },
        session_id: "sdk-session-zombie",
        uuid: "task-updated-zombie",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "task-zombie",
        tool_use_id: "tool-task-zombie",
        status: "stopped",
        output_file: "/tmp/task-zombie-output.md",
        summary: "Stopped.",
        session_id: "sdk-session-zombie",
        uuid: "task-notification-zombie",
      } as unknown as SDKMessage);
      // ...but a message already in flight arrives with the same tag. It must
      // not resurrect the settled child (a new synthetic turn would pin the
      // strip row on "Running" forever).
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-zombie",
        uuid: "assistant-zombie-2",
        parent_tool_use_id: "tool-task-zombie",
        message: {
          id: "assistant-message-zombie-2",
          content: [{ type: "text", text: "Still going." }],
          usage: { input_tokens: 4, output_tokens: 2 },
        },
      } as unknown as SDKMessage);
      // The Task tool_result for a stopped task arrives error-shaped; the
      // settled status must stamp a "stopped" agent state onto the item.
      harness.query.emit({
        type: "user",
        session_id: "sdk-session-zombie",
        uuid: "tool-result-zombie",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-task-zombie",
              content: "Task was aborted",
              is_error: true,
            },
          ],
        },
      } as unknown as SDKMessage);

      // Second subagent settles via task_notification alone (no terminal
      // task_updated) — the other real-world settle order.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-zombie2",
        tool_use_id: "tool-task-zombie2",
        subagent_type: "worker-low",
        description: "Sleep repeatedly too",
        session_id: "sdk-session-zombie",
        uuid: "task-started-zombie2",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-zombie",
        uuid: "assistant-zombie2-1",
        parent_tool_use_id: "tool-task-zombie2",
        message: {
          id: "assistant-message-zombie2-1",
          content: [{ type: "text", text: "Napping." }],
          usage: { input_tokens: 3, output_tokens: 2 },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "task-zombie2",
        tool_use_id: "tool-task-zombie2",
        status: "stopped",
        output_file: "/tmp/task-zombie2-output.md",
        summary: "Stopped.",
        session_id: "sdk-session-zombie",
        uuid: "task-notification-zombie2",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-zombie",
        uuid: "assistant-zombie2-2",
        parent_tool_use_id: "tool-task-zombie2",
        message: {
          id: "assistant-message-zombie2-2",
          content: [{ type: "text", text: "Napping again." }],
          usage: { input_tokens: 3, output_tokens: 2 },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-zombie",
        uuid: "result-zombie-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      for (const toolUseId of ["tool-task-zombie", "tool-task-zombie2"]) {
        const childEvents = runtimeEvents.filter(
          (event) => event.providerRefs?.providerThreadId === toolUseId,
        );
        // Exactly one child turn: started once, completed once at settle, and
        // the zombie tail neither streams text nor reopens a turn.
        assert.equal(childEvents.filter((event) => event.type === "turn.started").length, 1);
        assert.equal(childEvents.filter((event) => event.type === "turn.completed").length, 1);
        const lastChildEvent = childEvents.at(-1);
        assert.equal(lastChildEvent?.type, "turn.completed");
      }
      assert.equal(
        runtimeEvents.some(
          (event) =>
            event.type === "content.delta" &&
            (event.payload.delta.includes("Still going") ||
              event.payload.delta.includes("Napping again")),
        ),
        false,
      );
      const stoppedItemCompleted = runtimeEvents.find(
        (event) =>
          event.type === "item.completed" &&
          event.providerRefs?.providerItemId === "tool-task-zombie",
      );
      assert.equal(stoppedItemCompleted?.type, "item.completed");
      if (stoppedItemCompleted?.type === "item.completed") {
        const data = stoppedItemCompleted.payload.data as Record<string, unknown>;
        assert.deepEqual(data.agentStates, {
          "tool-task-zombie": { status: "stopped" },
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("stops a targeted subagent task instead of interrupting the whole turn", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "task.started"),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      assert.equal(harness.getLastCreateQueryInput()?.options.forwardSubagentText, true);

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-stop-1",
        tool_use_id: "tool-task-stop-1",
        subagent_type: "code-reviewer",
        description: "Long-running review",
        session_id: "sdk-session-stop",
        uuid: "task-started-stop-1",
      } as unknown as SDKMessage);
      yield* Fiber.join(runtimeEventsFiber);

      yield* adapter.interruptTurn(session.threadId, undefined, "tool-task-stop-1");
      assert.deepEqual(harness.query.stopTaskCalls, ["task-stop-1"]);
      assert.equal(harness.query.interruptCalls.length, 0);
      assert.equal(harness.query.backgroundTasksCalls.length, 0);

      // Without a known task id (task_started not seen yet) the stop is queued —
      // never backgrounded — and fires the moment task_started maps the tool use.
      yield* adapter.interruptTurn(session.threadId, undefined, "tool-task-pending");
      assert.equal(harness.query.backgroundTasksCalls.length, 0);
      assert.deepEqual(harness.query.stopTaskCalls, ["task-stop-1"]);

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-pending-1",
        tool_use_id: "tool-task-pending",
        subagent_type: "code-reviewer",
        description: "Stopped before task_started",
        session_id: "sdk-session-stop",
        uuid: "task-started-pending-1",
      } as unknown as SDKMessage);
      // Wait for the stream handler to process the mapping and fire the queued stop.
      for (let i = 0; i < 10_000 && harness.query.stopTaskCalls.length < 2; i += 1) {
        yield* Effect.yieldNow;
      }
      assert.deepEqual(harness.query.stopTaskCalls, ["task-stop-1", "task-pending-1"]);
      assert.equal(harness.query.backgroundTasksCalls.length, 0);
      assert.equal(harness.query.interruptCalls.length, 0);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "revokes the shared gateway on child stop and still routes an exact whole-turn interrupt",
    () => {
      let releaseGateway!: () => void;
      const gatewayBarrier = new Promise<void>((resolve) => {
        releaseGateway = resolve;
      });
      const gateway = makeGatewayCredentialsHarness({
        cancelSessionTurnRequests: () => gatewayBarrier,
      });
      const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });

      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });
        const turn = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "wait in the visible browser",
          attachments: [],
        });
        const query = harness.queries[0]!;

        // The child shares the parent's MCP transport. Stop only the child
        // provider task, but tombstone/drain the parent gateway turn so an
        // indistinguishable late child browser request cannot survive Stop.
        const childStopFiber = yield* adapter
          .interruptTurn(session.threadId, undefined, "tool-task-pending")
          .pipe(Effect.forkChild);
        for (let i = 0; i < 10_000 && gateway.cancelledTurns.length === 0; i += 1) {
          yield* Effect.yieldNow;
        }
        assert.deepEqual(gateway.cancelledTurns, [
          { token: "gateway-token-1", turnId: turn.turnId },
        ]);
        assert.equal(childStopFiber.pollUnsafe(), undefined);
        assert.equal(query.interruptCalls.length, 0);

        releaseGateway();
        yield* Fiber.join(childStopFiber);
        assert.deepEqual(gateway.revokedTokens, ["gateway-token-1"]);

        yield* adapter.interruptTurn(session.threadId, TurnId.makeUnsafe("stale-turn"));
        assert.equal(gateway.cancelledTurns.length, 1);
        assert.equal(query.interruptCalls.length, 0);

        const interruptFiber = yield* adapter
          .interruptTurn(session.threadId, turn.turnId)
          .pipe(Effect.forkChild);
        for (let i = 0; i < 10_000 && query.interruptCalls.length === 0; i += 1) {
          yield* Effect.yieldNow;
        }
        assert.deepEqual(gateway.cancelledTurns, [
          { token: "gateway-token-1", turnId: turn.turnId },
        ]);
        assert.equal(query.interruptCalls.length, 1);
        yield* Fiber.join(interruptFiber);
        assert.deepEqual(gateway.revokedTokens, ["gateway-token-1"]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("still interrupts the CLI when Stop names a turn that already settled", () => {
    const harness = makeMultiQueryHarness();

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const completed = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed"),
        Stream.runDrain,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "answer at length",
        attachments: [],
      });
      const query = harness.queries[0]!;
      // The result clears the adapter turn before ProviderService persists the
      // terminal event, so a Stop in that window still names the turn.
      emitSuccessResult(query, "sdk-session-settled-stop", "result-settled-stop", {
        input_tokens: 1,
      });
      yield* Fiber.join(completed);

      yield* adapter.interruptTurn(session.threadId, turn.turnId);
      assert.equal(query.interruptCalls.length, 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("revokes the shared gateway when a background child outlives its parent turn", () => {
    const gateway = makeGatewayCredentialsHarness();
    const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const completed = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed"),
        Stream.runDrain,
        Effect.forkChild,
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "leave the child running in the background",
        attachments: [],
      });
      const query = harness.queries[0]!;
      query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-background-after-parent",
        tool_use_id: "tool-background-after-parent",
        subagent_type: "code-reviewer",
        description: "Background review",
        session_id: "sdk-session-background-after-parent",
        uuid: "task-started-background-after-parent",
      } as unknown as SDKMessage);
      query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-background-after-parent",
        uuid: "result-background-after-parent",
      } as unknown as SDKMessage);
      yield* Fiber.join(completed);

      assert.deepEqual(gateway.cancelledTurns, [{ token: "gateway-token-1", turnId: turn.turnId }]);
      assert.deepEqual(gateway.revokedTokens, []);
      yield* adapter.interruptTurn(session.threadId, undefined, "tool-background-after-parent");
      assert.deepEqual(query.stopTaskCalls, ["task-background-after-parent"]);
      assert.deepEqual(gateway.revokedTokens, ["gateway-token-1"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("delivers queued subagent steers through the PreToolUse hook", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.steered"),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const hook = harness.getLastCreateQueryInput()?.options.hooks?.PreToolUse?.[0]?.hooks[0];
      assert.isDefined(hook);
      const invokeHook = (agentId: string | undefined) =>
        Effect.promise(() =>
          hook!(
            {
              hook_event_name: "PreToolUse",
              tool_name: "Read",
              tool_input: {},
              tool_use_id: "tool-read-1",
              session_id: "sdk-session-steer",
              transcript_path: "/tmp/transcript",
              cwd: "/tmp",
              ...(agentId ? { agent_id: agentId } : {}),
            } as HookInput,
            "tool-read-1",
            { signal: new AbortController().signal },
          ),
        );

      const nextCallsBeforeTaskStart = harness.query.iteratorNextCalls;
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-steer-1",
        tool_use_id: "tool-task-steer-1",
        subagent_type: "worker-high",
        description: "Long-running task",
        session_id: "sdk-session-steer",
        uuid: "task-started-steer-1",
      } as unknown as SDKMessage);
      // Wait for the stream handler to register the subagent run before steering it:
      // it pulls the next SDK message only after handling this one.
      for (
        let i = 0;
        i < 10_000 && harness.query.iteratorNextCalls <= nextCallsBeforeTaskStart;
        i += 1
      ) {
        yield* Effect.yieldNow;
      }

      // No pending steer: the hook stays a clean passthrough.
      assert.deepEqual(yield* invokeHook("task-steer-1"), {});

      yield* adapter.steerSubagent(session.threadId, "tool-task-steer-1", {
        input: "Focus on the tests",
      });

      // Main-thread hook calls carry no agent_id and must never drain the queue.
      assert.deepEqual(yield* invokeHook(undefined), {});

      const delivered = yield* invokeHook("task-steer-1");
      assert.deepEqual(delivered, {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          additionalContext:
            "The user sent you a message mid-task: Focus on the tests. Address it and adjust your work accordingly.",
        },
      });

      // The queue drained: a second delivery attempt passes through untouched.
      assert.deepEqual(yield* invokeHook("task-steer-1"), {});

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const steered = runtimeEvents.find((event) => event.type === "turn.steered");
      assert.equal(steered?.type, "turn.steered");
      if (steered?.type === "turn.steered") {
        assert.equal(steered.payload.message, "Focus on the tests");
        assert.equal(steered.providerRefs?.providerThreadId, "tool-task-steer-1");
        assert.equal(steered.providerRefs?.providerParentThreadId, THREAD_ID);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("projects attachment-only steer messages as disk-path references", () => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), "claude-steer-attachments-"));
    const harness = makeHarness({ baseDir });
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() =>
          rmSync(baseDir, {
            recursive: true,
            force: true,
          }),
        ),
      );

      const adapter = yield* ClaudeAdapter;
      const { attachmentsDir } = yield* ServerConfig;

      const attachment = {
        type: "file" as const,
        id: "thread-claude-steer-attachment-12345678-1234-1234-1234-123456789abc",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 4,
      };
      const attachmentPath = path.join(attachmentsDir, attachmentRelativePath(attachment));
      mkdirSync(path.dirname(attachmentPath), { recursive: true });
      writeFileSync(attachmentPath, Uint8Array.from([1, 2, 3, 4]));

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const nextCallsBeforeTaskStart = harness.query.iteratorNextCalls;
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-steer-attach-1",
        tool_use_id: "tool-task-steer-attach-1",
        subagent_type: "worker-high",
        description: "Long-running task",
        session_id: "sdk-session-steer-attach",
        uuid: "task-started-steer-attach-1",
      } as unknown as SDKMessage);
      // Wait for the stream handler to register the subagent run before steering it:
      // it pulls the next SDK message only after handling this one.
      for (
        let i = 0;
        i < 10_000 && harness.query.iteratorNextCalls <= nextCallsBeforeTaskStart;
        i += 1
      ) {
        yield* Effect.yieldNow;
      }

      const hook = harness.getLastCreateQueryInput()?.options.hooks?.PreToolUse?.[0]?.hooks[0];
      assert.isDefined(hook);
      const invokeHook = () =>
        Effect.promise(() =>
          hook!(
            {
              hook_event_name: "PreToolUse",
              tool_name: "Read",
              tool_input: {},
              tool_use_id: "tool-read-steer-attach-1",
              session_id: "sdk-session-steer-attach",
              transcript_path: "/tmp/transcript",
              cwd: "/tmp",
              agent_id: "task-steer-attach-1",
            } as HookInput,
            "tool-read-steer-attach-1",
            { signal: new AbortController().signal },
          ),
        );

      // Drains the microtask queue so the stream fiber ingests task_started
      // (and registers the subagent run) before the steer is queued.
      assert.deepEqual(yield* invokeHook(), {});

      yield* adapter.steerSubagent(session.threadId, "tool-task-steer-attach-1", {
        input: "",
        attachments: [attachment],
      });

      const hookOutput = yield* invokeHook();
      const additionalContext =
        "hookSpecificOutput" in hookOutput &&
        hookOutput.hookSpecificOutput?.hookEventName === "PreToolUse"
          ? hookOutput.hookSpecificOutput.additionalContext
          : undefined;
      assert.isDefined(additionalContext);
      assert.include(additionalContext, "<attached_files>");
      assert.include(additionalContext, attachmentPath);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("surfaces task_updated backgrounded patches with the run's tool use id", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "task.updated"),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-bg-2",
        tool_use_id: "tool-task-bg-2",
        subagent_type: "code-reviewer",
        description: "Backgroundable review",
        session_id: "sdk-session-bg",
        uuid: "task-started-bg-2",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "task-bg-2",
        patch: { is_backgrounded: true },
        session_id: "sdk-session-bg",
        uuid: "task-updated-bg-2",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const taskUpdated = runtimeEvents.find((event) => event.type === "task.updated");
      assert.equal(taskUpdated?.type, "task.updated");
      if (taskUpdated?.type === "task.updated") {
        assert.equal(taskUpdated.payload.isBackgrounded, true);
        assert.equal(taskUpdated.payload.toolUseId, "tool-task-bg-2");
        assert.equal(taskUpdated.payload.status, undefined);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("stamps worker-tier effort and background hints on subagent spawn items", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "item.started" && event.payload.itemType === "collab_agent_tool_call",
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "delegate this",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-effort",
        uuid: "stream-effort-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-task-effort-1",
            name: "Agent",
            input: {
              description: "Deep audit",
              prompt: "Audit the changes",
              subagent_type: "worker-high",
              model: "sonnet",
              run_in_background: true,
            },
          },
        },
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const collabStarted = runtimeEvents.find(
        (event) =>
          event.type === "item.started" && event.payload.itemType === "collab_agent_tool_call",
      );
      assert.equal(collabStarted?.type, "item.started");
      if (collabStarted?.type === "item.started") {
        const data = collabStarted.payload.data as Record<string, unknown>;
        assert.equal(data.receiverThreadId, "tool-task-effort-1");
        assert.equal(data.agentType, "worker-high");
        assert.equal(data.model, "sonnet");
        assert.equal(data.effort, "high");
        assert.equal(data.background, true);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("tags workflow member tasks with the live workflow run and stops it by task id", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) => event.type === "task.started" && event.payload.taskId === "wf-agent-2",
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      // Workflow run itself: no tool_use_id, identified by task_type/workflow_name.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-1",
        task_type: "local_workflow",
        workflow_name: "spec",
        description: "Draft the feature spec",
        session_id: "sdk-session-workflow",
        uuid: "workflow-started-1",
      } as unknown as SDKMessage);

      // Member agent spawned by the workflow: no Task tool call, so no tool_use_id.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-agent-1",
        subagent_type: "researcher",
        description: "Research prior art",
        session_id: "sdk-session-workflow",
        uuid: "workflow-agent-started-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "wf-agent-1",
        description: "Research prior art",
        usage: { total_tokens: 321, tool_uses: 2, duration_ms: 4_500 },
        session_id: "sdk-session-workflow",
        uuid: "workflow-agent-progress-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "wf-agent-1",
        patch: { status: "paused" },
        session_id: "sdk-session-workflow",
        uuid: "workflow-agent-updated-1",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "wf-agent-1",
        status: "completed",
        output_file: "/tmp/wf-agent-1-output.md",
        summary: "Research finished.",
        usage: { total_tokens: 500, tool_uses: 3, duration_ms: 9_000 },
        session_id: "sdk-session-workflow",
        uuid: "workflow-agent-notification-1",
      } as unknown as SDKMessage);

      // Ambient shell tasks (each Bash call an agent makes) are not workflow
      // members even while exactly one workflow is live.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "ambient-bash-1",
        tool_use_id: "toolu-ambient-bash-1",
        task_type: "local_bash",
        description: "Sleep call 3 of 40",
        session_id: "sdk-session-workflow",
        uuid: "ambient-bash-started-1",
      } as unknown as SDKMessage);

      // Task-tool subagent spawns (tool_use_id + subagent_type) belong to the
      // subagent strip; they must not double as workflow member rows.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "strip-subagent-1",
        tool_use_id: "toolu-strip-subagent-1",
        subagent_type: "worker-low",
        description: "phi",
        session_id: "sdk-session-workflow",
        uuid: "strip-subagent-started-1",
      } as unknown as SDKMessage);

      // A second concurrent workflow makes membership ambiguous: later agent
      // tasks must stay untagged instead of guessing.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-2",
        task_type: "local_workflow",
        workflow_name: "review",
        description: "Review the feature spec",
        session_id: "sdk-session-workflow",
        uuid: "workflow-started-2",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-agent-2",
        subagent_type: "reviewer",
        description: "Review the draft",
        session_id: "sdk-session-workflow",
        uuid: "workflow-agent-started-2",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));

      const workflowStarted = runtimeEvents.find(
        (event) => event.type === "task.started" && event.payload.taskId === "wf-1",
      );
      assert.equal(workflowStarted?.type, "task.started");
      if (workflowStarted?.type === "task.started") {
        assert.equal(workflowStarted.payload.taskType, "local_workflow");
        assert.equal(workflowStarted.payload.workflowName, "spec");
        assert.equal(workflowStarted.payload.workflowTaskId, undefined);
      }

      const agentStarted = runtimeEvents.find(
        (event) => event.type === "task.started" && event.payload.taskId === "wf-agent-1",
      );
      assert.equal(agentStarted?.type, "task.started");
      if (agentStarted?.type === "task.started") {
        assert.equal(agentStarted.payload.subagentType, "researcher");
        assert.equal(agentStarted.payload.workflowTaskId, "wf-1");
      }

      const agentProgress = runtimeEvents.find(
        (event) => event.type === "task.progress" && event.payload.taskId === "wf-agent-1",
      );
      assert.equal(agentProgress?.type, "task.progress");
      if (agentProgress?.type === "task.progress") {
        assert.equal(agentProgress.payload.workflowTaskId, "wf-1");
        assert.deepEqual(agentProgress.payload.usage, {
          total_tokens: 321,
          tool_uses: 2,
          duration_ms: 4_500,
        });
      }

      const agentUpdated = runtimeEvents.find(
        (event) => event.type === "task.updated" && event.payload.taskId === "wf-agent-1",
      );
      assert.equal(agentUpdated?.type, "task.updated");
      if (agentUpdated?.type === "task.updated") {
        assert.equal(agentUpdated.payload.status, "paused");
        assert.equal(agentUpdated.payload.workflowTaskId, "wf-1");
      }

      const agentCompleted = runtimeEvents.find(
        (event) => event.type === "task.completed" && event.payload.taskId === "wf-agent-1",
      );
      assert.equal(agentCompleted?.type, "task.completed");
      if (agentCompleted?.type === "task.completed") {
        assert.equal(agentCompleted.payload.status, "completed");
        assert.equal(agentCompleted.payload.workflowTaskId, "wf-1");
      }

      const ambiguousAgentStarted = runtimeEvents.find(
        (event) => event.type === "task.started" && event.payload.taskId === "wf-agent-2",
      );
      assert.equal(ambiguousAgentStarted?.type, "task.started");
      if (ambiguousAgentStarted?.type === "task.started") {
        assert.equal(ambiguousAgentStarted.payload.workflowTaskId, undefined);
      }

      const ambientBashStarted = runtimeEvents.find(
        (event) => event.type === "task.started" && event.payload.taskId === "ambient-bash-1",
      );
      assert.equal(ambientBashStarted?.type, "task.started");
      if (ambientBashStarted?.type === "task.started") {
        assert.equal(ambientBashStarted.payload.workflowTaskId, undefined);
      }

      const stripSubagentStarted = runtimeEvents.find(
        (event) => event.type === "task.started" && event.payload.taskId === "strip-subagent-1",
      );
      assert.equal(stripSubagentStarted?.type, "task.started");
      if (stripSubagentStarted?.type === "task.started") {
        assert.equal(stripSubagentStarted.payload.workflowTaskId, undefined);
      }

      yield* adapter.stopTask(session.threadId, "wf-1");
      assert.deepEqual(harness.query.stopTaskCalls, ["wf-1"]);
      assert.equal(harness.query.interruptCalls.length, 0);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("trims task event strings so untrimmed SDK descriptions stay journalable", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) => event.type === "task.updated" && event.payload.taskId === "bash-untrimmed",
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "bash-untrimmed",
        tool_use_id: "toolu-bash-untrimmed",
        task_type: "local_bash",
        description: "bun run test\n",
        session_id: "sdk-session-untrimmed",
        uuid: "bash-untrimmed-started",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "bash-untrimmed",
        description: "  bun run test \n",
        last_tool_name: "Bash ",
        session_id: "sdk-session-untrimmed",
        uuid: "bash-untrimmed-progress",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "bash-untrimmed",
        patch: { status: "failed", error: "exit code 1\n" },
        session_id: "sdk-session-untrimmed",
        uuid: "bash-untrimmed-updated",
      } as unknown as SDKMessage);

      const taskEvents = Array.from(yield* Fiber.join(runtimeEventsFiber)).filter(
        (event) =>
          (event.type === "task.started" ||
            event.type === "task.progress" ||
            event.type === "task.updated") &&
          event.payload.taskId === "bash-untrimmed",
      );
      assert.deepEqual(
        taskEvents.map((event) => event.type),
        ["task.started", "task.progress", "task.updated"],
      );
      for (const event of taskEvents) {
        const encoded = yield* Schema.encodeEffect(ProviderRuntimeEvent)(event).pipe(Effect.exit);
        assert.equal(Exit.isSuccess(encoded), true, `${event.type} must encode`);
        if (event.type === "task.started" || event.type === "task.progress") {
          assert.equal(event.payload.description, "bun run test");
        }
        if (event.type === "task.progress") {
          assert.equal(event.payload.lastToolName, "Bash");
        }
        if (event.type === "task.updated") {
          assert.equal(event.payload.error, "exit code 1");
        }
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("retires paused workflows from live task association", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) => event.type === "task.started" && event.payload.taskId === "agent-after-pause",
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-paused",
        task_type: "local_workflow",
        workflow_name: "paused workflow",
        description: "Pause before the next task",
        session_id: "sdk-session-workflow-paused",
        uuid: "workflow-paused-started",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "wf-paused",
        patch: { status: "paused" },
        session_id: "sdk-session-workflow-paused",
        uuid: "workflow-paused-updated",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "agent-after-pause",
        subagent_type: "researcher",
        description: "Unrelated task",
        session_id: "sdk-session-workflow-paused",
        uuid: "agent-after-pause-started",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const unrelatedAgent = runtimeEvents.find(
        (event) => event.type === "task.started" && event.payload.taskId === "agent-after-pause",
      );
      assert.equal(unrelatedAgent?.type, "task.started");
      if (unrelatedAgent?.type === "task.started") {
        assert.equal(unrelatedAgent.payload.workflowTaskId, undefined);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("surfaces workflow meta, launch identifiers, and final agents on task events", () => {
    const outputDir = mkdtempSync(path.join(os.tmpdir(), "claude-workflow-output-"));
    const harness = makeHarness();
    const workflowScript = `export const meta = {
  name: "spec",
  description: "Draft the feature spec",
  phases: [
    { title: "One", detail: "Research" },
    { title: "Two" },
  ],
};

const research = await agent("Research prior art", { label: "gamma-agent", phase: "One" });
await agent("Draft the spec", { label: "delta-agent", phase: "Two" });
`;
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() =>
          rmSync(outputDir, {
            recursive: true,
            force: true,
          }),
        ),
      );
      const outputFile = path.join(outputDir, "wf-real-1-output.json");
      writeFileSync(
        outputFile,
        JSON.stringify({
          workflowProgress: [
            { type: "workflow_phase", title: "One" },
            {
              type: "workflow_agent",
              label: "gamma-agent",
              phaseIndex: 0,
              agentId: "agent-1",
              model: "haiku",
              state: "completed",
            },
            { type: "workflow_agent", label: "delta-agent", phaseIndex: 1, state: "completed" },
          ],
        }),
      );

      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) => event.type === "task.completed" && event.payload.taskId === "wf-real-1",
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-workflow-meta",
        uuid: "stream-workflow-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-workflow-1",
            name: "Workflow",
            input: { script: workflowScript },
          },
        },
      } as unknown as SDKMessage);

      // task_started carries the full script text as `prompt`.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-real-1",
        task_type: "local_workflow",
        workflow_name: "spec",
        tool_use_id: "tool-workflow-1",
        description: "Draft the feature spec",
        prompt: workflowScript,
        session_id: "sdk-session-workflow-meta",
        uuid: "workflow-meta-started",
      } as unknown as SDKMessage);

      // Member agents emit no task events of their own; the workflow's own
      // progress carries "<phase>: <label>" descriptions.
      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "wf-real-1",
        tool_use_id: "tool-workflow-1",
        description: "One: gamma-agent",
        usage: { total_tokens: 900, tool_uses: 4, duration_ms: 5_000 },
        session_id: "sdk-session-workflow-meta",
        uuid: "workflow-meta-progress",
      } as unknown as SDKMessage);

      // Older Workflow results omit taskType but still carry the launch
      // identifiers needed for resume and transcript polling.
      harness.query.emit({
        type: "user",
        session_id: "sdk-session-workflow-meta",
        uuid: "workflow-meta-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-workflow-1",
              content: "Workflow running in background",
            },
          ],
        },
        tool_use_result: {
          status: "async_launched",
          taskId: "wf-real-1",
          workflowName: "spec",
          runId: "wf_abc123",
          summary: "Launched",
          transcriptDir: outputDir,
          scriptPath: "/sessions/abc/workflow-spec.ts",
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "wf-real-1",
        patch: { status: "completed" },
        session_id: "sdk-session-workflow-meta",
        uuid: "workflow-meta-updated",
      } as unknown as SDKMessage);

      // The final notification can arrive after the terminal status patch. It
      // must still backfill authoritative per-agent state from output_file.
      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "wf-real-1",
        tool_use_id: "tool-workflow-1",
        status: "completed",
        output_file: outputFile,
        summary: "Workflow finished.",
        usage: { total_tokens: 2_000, tool_uses: 9, duration_ms: 60_000 },
        session_id: "sdk-session-workflow-meta",
        uuid: "workflow-meta-notification",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));

      const workflowStarted = runtimeEvents.find(
        (event) => event.type === "task.started" && event.payload.taskId === "wf-real-1",
      );
      assert.equal(workflowStarted?.type, "task.started");
      if (workflowStarted?.type === "task.started") {
        assert.equal(workflowStarted.payload.workflowName, "spec");
        assert.deepEqual(workflowStarted.payload.workflowPhases, [
          { title: "One", detail: "Research" },
          { title: "Two" },
        ]);
        assert.deepEqual(workflowStarted.payload.workflowAgentPhases, {
          "gamma-agent": "One",
          "delta-agent": "Two",
        });
      }

      const workflowProgress = runtimeEvents.find(
        (event) => event.type === "task.progress" && event.payload.taskId === "wf-real-1",
      );
      assert.equal(workflowProgress?.type, "task.progress");
      if (workflowProgress?.type === "task.progress") {
        assert.equal(workflowProgress.payload.description, "One: gamma-agent");
      }

      const workflowLaunch = runtimeEvents.find(
        (event) => event.type === "task.updated" && event.payload.taskId === "wf-real-1",
      );
      assert.equal(workflowLaunch?.type, "task.updated");
      if (workflowLaunch?.type === "task.updated") {
        assert.equal(workflowLaunch.payload.workflowRunId, "wf_abc123");
        assert.equal(workflowLaunch.payload.workflowScriptPath, "/sessions/abc/workflow-spec.ts");
      }

      const workflowCompleted = runtimeEvents.find(
        (event) => event.type === "task.completed" && event.payload.taskId === "wf-real-1",
      );
      assert.equal(workflowCompleted?.type, "task.completed");
      if (workflowCompleted?.type === "task.completed") {
        assert.deepEqual(workflowCompleted.payload.workflowAgents, [
          {
            label: "gamma-agent",
            phaseIndex: 0,
            agentId: "agent-1",
            model: "haiku",
            state: "completed",
          },
          { label: "delta-agent", phaseIndex: 1, state: "completed" },
        ]);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("polls the workflow transcript directory into live agent snapshots", () => {
    const transcriptDir = mkdtempSync(path.join(os.tmpdir(), "claude-workflow-transcripts-"));
    const harness = makeHarness({ workflowRuntimePollIntervalMs: 25 });
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(transcriptDir, { recursive: true, force: true })),
      );
      writeFileSync(
        path.join(transcriptDir, "journal.jsonl"),
        `${JSON.stringify({ type: "started", key: "v2:abc", agentId: "agent-live-1" })}\n`,
      );
      writeFileSync(
        path.join(transcriptDir, "agent-agent-live-1.jsonl"),
        [
          JSON.stringify({
            type: "user",
            message: { role: "user", content: "Research prior art in depth." },
            timestamp: "2026-07-14T22:48:58.400Z",
          }),
          JSON.stringify({
            type: "assistant",
            message: {
              id: "msg_1",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [{ type: "tool_use", id: "toolu_1", name: "WebSearch", input: {} }],
              usage: {
                input_tokens: 3,
                cache_creation_input_tokens: 17_276,
                cache_read_input_tokens: 0,
                output_tokens: 97,
              },
            },
            timestamp: "2026-07-14T22:49:14.490Z",
          }),
          "",
        ].join("\n"),
      );

      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) => event.type === "task.progress" && event.payload.workflowAgents !== undefined,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-workflow-poll",
        uuid: "stream-workflow-poll-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-workflow-poll",
            name: "Workflow",
            input: { script: "export const meta = { name: 'spec' };" },
          },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-poll-1",
        task_type: "local_workflow",
        workflow_name: "spec",
        tool_use_id: "tool-workflow-poll",
        description: "Draft the feature spec",
        session_id: "sdk-session-workflow-poll",
        uuid: "workflow-poll-started",
      } as unknown as SDKMessage);
      // Progress description supplies the label the poller zips onto the
      // journal's first started agent.
      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "wf-poll-1",
        tool_use_id: "tool-workflow-poll",
        description: "One: gamma-agent",
        usage: { total_tokens: 900, tool_uses: 4, duration_ms: 5_000 },
        session_id: "sdk-session-workflow-poll",
        uuid: "workflow-poll-progress",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "user",
        session_id: "sdk-session-workflow-poll",
        uuid: "workflow-poll-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-workflow-poll",
              content: "Workflow running in background",
            },
          ],
        },
        tool_use_result: {
          status: "async_launched",
          taskId: "wf-poll-1",
          taskType: "local_workflow",
          workflowName: "spec",
          runId: "wf_poll123",
          summary: "Launched",
          transcriptDir,
          scriptPath: "/sessions/abc/workflow-spec.ts",
        },
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));

      // Settle the workflow so the poller fiber is interrupted.
      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "wf-poll-1",
        tool_use_id: "tool-workflow-poll",
        status: "completed",
        summary: "Workflow finished.",
        session_id: "sdk-session-workflow-poll",
        uuid: "workflow-poll-notification",
      } as unknown as SDKMessage);

      const snapshotEvent = runtimeEvents.findLast(
        (event) => event.type === "task.progress" && event.payload.workflowAgents !== undefined,
      );
      assert.equal(snapshotEvent?.type, "task.progress");
      if (snapshotEvent?.type === "task.progress") {
        assert.equal(snapshotEvent.payload.taskId, "wf-poll-1");
        assert.deepEqual(snapshotEvent.payload.workflowAgents, [
          {
            agentId: "agent-live-1",
            label: "gamma-agent",
            model: "claude-sonnet-4-6",
            state: "running",
            tokens: 17_376,
            toolCalls: 1,
            recentToolNames: ["WebSearch"],
            promptPreview: "Research prior art in depth.",
            startedAt: "2026-07-14T22:48:58.400Z",
            lastActivityAt: "2026-07-14T22:49:14.490Z",
          },
        ]);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("backfills live-observed effort into the settled workflow snapshots", () => {
    const transcriptDir = mkdtempSync(path.join(os.tmpdir(), "claude-workflow-effort-"));
    const harness = makeHarness({ workflowRuntimePollIntervalMs: 25 });
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(transcriptDir, { recursive: true, force: true })),
      );
      writeFileSync(
        path.join(transcriptDir, "journal.jsonl"),
        `${JSON.stringify({ type: "started", key: "v2:abc", agentId: "agent-live-1" })}\n`,
      );
      // The transcript is the only place effort appears: assistant lines carry
      // it as a top-level field next to `message`.
      writeFileSync(
        path.join(transcriptDir, "agent-agent-live-1.jsonl"),
        `${JSON.stringify({
          type: "assistant",
          effort: "xhigh",
          message: {
            id: "msg_1",
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [{ type: "tool_use", id: "toolu_1", name: "WebSearch", input: {} }],
          },
          timestamp: "2026-07-14T22:49:14.490Z",
        })}\n`,
      );
      // The settled output file carries model/state but no effort.
      const outputFile = path.join(transcriptDir, "workflow-output.json");
      writeFileSync(
        outputFile,
        JSON.stringify({
          workflowProgress: [
            {
              type: "workflow_agent",
              label: "gamma-agent",
              agentId: "agent-live-1",
              model: "claude-sonnet-4-6",
              state: "done",
            },
          ],
        }),
      );

      const adapter = yield* ClaudeAdapter;
      const seen: Array<ProviderRuntimeEvent> = [];
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.tap((event) => Effect.sync(() => seen.push(event))),
        Stream.takeUntil((event) => event.type === "task.completed"),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-workflow-effort",
        uuid: "stream-workflow-effort-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-workflow-effort",
            name: "Workflow",
            input: { script: "export const meta = { name: 'spec' };" },
          },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "wf-effort-1",
        task_type: "local_workflow",
        workflow_name: "spec",
        tool_use_id: "tool-workflow-effort",
        description: "Draft the feature spec",
        session_id: "sdk-session-workflow-effort",
        uuid: "workflow-effort-started",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "user",
        session_id: "sdk-session-workflow-effort",
        uuid: "workflow-effort-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-workflow-effort",
              content: "Workflow running in background",
            },
          ],
        },
        tool_use_result: {
          status: "async_launched",
          taskId: "wf-effort-1",
          taskType: "local_workflow",
          workflowName: "spec",
          runId: "wf_effort123",
          summary: "Launched",
          transcriptDir,
          scriptPath: "/sessions/abc/workflow-spec.ts",
        },
      } as unknown as SDKMessage);

      // Wait for the poller to fold the transcript (and its effort) into the
      // runtime state before the run settles. Real-time wait: the poller runs
      // on the live runtime, while this test body is on the test clock.
      while (
        !seen.some(
          (event) => event.type === "task.progress" && event.payload.workflowAgents !== undefined,
        )
      ) {
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10)));
      }

      // Regression: a terminal task_updated tears the poller down first; the
      // later task_notification must still see the runtime state to backfill.
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "wf-effort-1",
        patch: { status: "completed" },
        session_id: "sdk-session-workflow-effort",
        uuid: "workflow-effort-updated",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "wf-effort-1",
        tool_use_id: "tool-workflow-effort",
        status: "completed",
        output_file: outputFile,
        summary: "Workflow finished.",
        session_id: "sdk-session-workflow-effort",
        uuid: "workflow-effort-notification",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const workflowCompleted = runtimeEvents.find(
        (event) => event.type === "task.completed" && event.payload.taskId === "wf-effort-1",
      );
      assert.equal(workflowCompleted?.type, "task.completed");
      if (workflowCompleted?.type === "task.completed") {
        assert.deepEqual(workflowCompleted.payload.workflowAgents, [
          {
            label: "gamma-agent",
            agentId: "agent-live-1",
            model: "claude-sonnet-4-6",
            effort: "xhigh",
            state: "done",
          },
        ]);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("maps task_updated status patches onto the subagent thread", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "session.state.changed" &&
            event.providerRefs?.providerThreadId === "tool-task-2",
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-2",
        tool_use_id: "tool-task-2",
        subagent_type: "code-reviewer",
        description: "Pausable review",
        session_id: "sdk-session-updated",
        uuid: "task-started-2",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "task-2",
        patch: { status: "paused" },
        session_id: "sdk-session-updated",
        uuid: "task-updated-2",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const stateChanged = runtimeEvents.find(
        (event) =>
          event.type === "session.state.changed" &&
          event.providerRefs?.providerThreadId === "tool-task-2",
      );
      assert.equal(stateChanged?.type, "session.state.changed");
      if (stateChanged?.type === "session.state.changed") {
        assert.equal(stateChanged.payload.state, "waiting");
        assert.equal(stateChanged.providerRefs?.providerParentThreadId, THREAD_ID);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("retires a subagent on a terminal task_updated without task_notification", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-terminal-update",
        tool_use_id: "tool-task-terminal-update",
        subagent_type: "code-reviewer",
        description: "Terminal patch only",
        session_id: "sdk-session-terminal-update",
        uuid: "task-started-terminal-update",
      } as unknown as SDKMessage);

      yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
      yield* adapter.steerSubagent(session.threadId, "tool-task-terminal-update", {
        input: "queued before completion",
      });
      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "task-terminal-update",
        patch: { status: "completed" },
        session_id: "sdk-session-terminal-update",
        uuid: "task-updated-terminal-update",
      } as unknown as SDKMessage);

      yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
      const result = yield* adapter
        .steerSubagent(session.threadId, "tool-task-terminal-update", { input: "too late" })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.instanceOf(result.failure, ProviderAdapterValidationError);
        if (result.failure instanceof ProviderAdapterValidationError) {
          assert.equal(result.failure.operation, "turn/steerSubagent");
          assert.match(result.failure.issue, /already finished/);
        }
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  // A success envelope can still carry an error; assistant.error is optional in the SDK contract.
  it.effect.each([
    { label: "plain success", isError: false, assistantError: undefined, expected: "completed" },
    {
      label: "structured assistant error",
      isError: true,
      assistantError: "invalid_request",
      expected: "failed",
    },
    {
      label: "error flag without assistant error",
      isError: true,
      assistantError: undefined,
      expected: "failed",
    },
  ] as const)(
    "vendor result is_error boundary: $label",
    ({ isError, assistantError, expected }) => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });
        const turn = yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "Synthetic boundary fixture",
          attachments: [],
        });
        harness.query.emit({
          type: "assistant",
          session_id: "vendor-error-flag-session",
          uuid: "vendor-error-flag-assistant",
          parent_tool_use_id: null,
          ...(assistantError !== undefined ? { error: assistantError } : {}),
          message: {
            id: "vendor-error-flag-message",
            content: [{ type: "text", text: "Synthetic boundary fixture" }],
          },
        } as unknown as SDKMessage);
        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: isError,
          stop_reason: "stop_sequence",
          session_id: "vendor-error-flag-session",
          uuid: "vendor-error-flag-result",
          duration_ms: 0,
          duration_api_ms: 0,
          num_turns: 1,
          total_cost_usd: 0,
          usage: {},
          result: "Synthetic boundary fixture",
        } as unknown as SDKMessage);
        const events = Array.from(yield* Fiber.join(eventsFiber));
        const completed = events.find((event) => event.type === "turn.completed");
        assert.equal(completed?.type, "turn.completed");
        if (completed?.type === "turn.completed") {
          assert.equal(String(completed.turnId), String(turn.turnId));
          assert.equal(completed.payload.state, expected);
        }
        assert.equal(
          events.some((event) => event.type === "runtime.error"),
          expected === "failed",
        );
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  for (const [error, messagePattern] of [
    ["authentication_failed", /claude auth login --claudeai/i],
  ] as const) {
    it.effect(`restarts the Claude process after ${error}`, () => {
      const harness = makeMultiQueryHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "session.exited"),
          Stream.runCollect,
          Effect.forkChild,
        );

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });
        const resumeCursor = session.resumeCursor;

        const turn = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "hello",
          attachments: [],
        });
        const firstQuery = harness.queries[0];
        assert.ok(firstQuery);

        firstQuery.emit({
          type: "assistant",
          error,
          session_id: "sdk-session-auth-failure",
          uuid: "assistant-auth-failure",
          parent_tool_use_id: null,
          message: {
            id: "assistant-message-auth-failure",
            content: [{ type: "text", text: "Not logged in · Please run /login" }],
          },
        } as unknown as SDKMessage);

        // Claude Agent SDK currently follows the structured assistant error with a
        // nominal success result. The structured error must remain authoritative.
        firstQuery.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-auth-failure",
          uuid: "result-auth-failure",
        } as unknown as SDKMessage);

        const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
        const runtimeError = runtimeEvents.find((event) => event.type === "runtime.error");
        assert.equal(runtimeError?.type, "runtime.error");
        if (runtimeError?.type === "runtime.error") {
          assert.equal(runtimeError.payload.class, "provider_error");
          assert.match(runtimeError.payload.message, messagePattern);
        }

        const turnCompleted = runtimeEvents.find((event) => event.type === "turn.completed");
        assert.equal(turnCompleted?.type, "turn.completed");
        if (turnCompleted?.type === "turn.completed") {
          assert.equal(String(turnCompleted.turnId), String(turn.turnId));
          assert.equal(turnCompleted.payload.state, "failed");
          assert.match(turnCompleted.payload.errorMessage ?? "", messagePattern);
        }

        const sessionExited = runtimeEvents.find((event) => event.type === "session.exited");
        assert.equal(sessionExited?.type, "session.exited");
        assert.ok(
          runtimeEvents.findIndex((event) => event.type === "turn.completed") <
            runtimeEvents.findIndex((event) => event.type === "session.exited"),
        );
        assert.equal(yield* adapter.hasSession(THREAD_ID), false);
        assert.equal((yield* adapter.listSessions()).length, 0);
        assert.equal(firstQuery.closeCalls, 1);

        const resumedSession = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
          resumeCursor,
        });
        const secondQuery = harness.queries[1];
        assert.ok(secondQuery);
        assert.equal(
          harness.createInputs[1]?.options.resume,
          (resumeCursor as { readonly resume?: string } | undefined)?.resume,
        );

        const retryCompletedFiber = yield* Stream.filter(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runHead, Effect.forkChild);
        const retry = yield* adapter.sendTurn({
          threadId: resumedSession.threadId,
          input: "retry after login",
          attachments: [],
        });
        assert.notEqual(String(retry.turnId), String(turn.turnId));

        secondQuery.emit({
          type: "assistant",
          session_id: "sdk-session-auth-retry",
          uuid: "assistant-auth-retry",
          parent_tool_use_id: null,
          message: {
            id: "assistant-message-auth-retry",
            content: [{ type: "text", text: "Authenticated and ready." }],
          },
        } as unknown as SDKMessage);
        secondQuery.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-auth-retry",
          uuid: "result-auth-retry",
        } as unknown as SDKMessage);

        const retryCompleted = yield* Fiber.join(retryCompletedFiber);
        assert.equal(retryCompleted._tag, "Some");
        if (retryCompleted._tag === "Some" && retryCompleted.value.type === "turn.completed") {
          assert.equal(String(retryCompleted.value.turnId), String(retry.turnId));
          assert.equal(retryCompleted.value.payload.state, "completed");
        }
        assert.equal(yield* adapter.hasSession(THREAD_ID), true);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  // streamEvents is one queue: a single consumer records every event and lets
  // the test wait for the next event of a type.
  const observeRuntimeEvents = (adapter: ClaudeAdapterShape) =>
    Effect.gen(function* () {
      const events: Array<ProviderRuntimeEvent> = [];
      const arrivals = yield* Queue.unbounded<ProviderRuntimeEvent>();
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => events.push(event)).pipe(Effect.andThen(Queue.offer(arrivals, event))),
        ),
        Effect.forkChild,
      );
      const next = (type: ProviderRuntimeEvent["type"]) =>
        Effect.gen(function* () {
          while (true) {
            const event = yield* Queue.take(arrivals);
            if (event.type === type) return event;
          }
        });
      return { events, next };
    });

  const startInPlaceRetryTurn = (harness: ReturnType<typeof makeHarness>) =>
    Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const observed = yield* observeRuntimeEvents(adapter);
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });
      const prompts = harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]();
      yield* Effect.promise(() => prompts.next());
      const nextPrompt = Effect.promise(() => prompts.next()).pipe(
        Effect.map((result) => (result.done ? undefined : result.value)),
      );
      return { adapter, observed, turn, nextPrompt };
    });

  const promptText = (message: SDKUserMessage | undefined) => {
    const block = message?.message.content[0];
    return typeof block === "object" && block.type === "text" ? block.text : undefined;
  };

  it.effect("retries a Cloudflare-blocked turn in place and completes it", () => {
    const harness = makeHarness({ edgeBlockRetryDelaysMs: [5, 5, 5] });
    return Effect.gen(function* () {
      const { adapter, observed, turn, nextPrompt } = yield* startInPlaceRetryTurn(harness);

      emitAssistantUsage(
        harness.query,
        "sdk-edge-block",
        "work-block",
        "working",
        { input_tokens: 100 },
        "work-call",
      );
      emitCloudflareBlockedLeg(harness.query, 1, { input_tokens: 100 });
      const warning = yield* observed.next("runtime.warning");
      assert.equal(
        warning.type === "runtime.warning" ? warning.payload.message : undefined,
        "Request retry 1/3 in 1s (HTTP 403 Cloudflare block).",
      );

      const resumed = yield* nextPrompt;
      assert.equal(resumed?.isSynthetic, true);
      assert.match(promptText(resumed) ?? "", /Continue the task from where you left off/);

      emitAssistantUsage(
        harness.query,
        "sdk-edge-block",
        "resume-block",
        "done",
        { input_tokens: 30 },
        "resume-call",
      );
      emitSuccessResult(harness.query, "sdk-edge-block", "result-resumed", { input_tokens: 30 });
      const completed = yield* observed.next("turn.completed");

      assert.equal(completed.type, "turn.completed");
      if (completed.type === "turn.completed") {
        assert.equal(String(completed.turnId), String(turn.turnId));
        assert.equal(completed.payload.state, "completed");
        // The blocked leg's work still belongs to this turn.
        assert.equal(completed.payload.mainLoopTokens, 130);
      }
      const events = observed.events;
      assert.equal(events.filter((event) => event.type === "turn.completed").length, 1);
      assert.isFalse(events.some((event) => event.type === "runtime.error"));
      assert.isFalse(
        events.some(
          (event) =>
            event.type === "content.delta" && /Failed to authenticate/.test(event.payload.delta),
        ),
      );
      assert.equal(harness.query.closeCalls, 0);
      assert.isTrue(yield* adapter.hasSession(THREAD_ID));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "reports a temporary block, not a login problem, once Cloudflare retries run out",
    () => {
      const harness = makeHarness({ edgeBlockRetryDelaysMs: [5, 5, 5] });
      return Effect.gen(function* () {
        const { adapter, observed, turn, nextPrompt } = yield* startInPlaceRetryTurn(harness);

        for (const leg of [1, 2, 3]) {
          emitCloudflareBlockedLeg(harness.query, leg);
          yield* observed.next("runtime.warning");
          assert.equal((yield* nextPrompt)?.isSynthetic, true);
        }
        emitCloudflareBlockedLeg(harness.query, 4);
        const completed = yield* observed.next("turn.completed");

        const events = observed.events;
        assert.deepEqual(
          events.flatMap((event) =>
            event.type === "runtime.warning" ? [event.payload.message] : [],
          ),
          [
            "Request retry 1/3 in 1s (HTTP 403 Cloudflare block).",
            "Request retry 2/3 in 1s (HTTP 403 Cloudflare block).",
            "Request retry 3/3 in 1s (HTTP 403 Cloudflare block).",
          ],
        );
        const runtimeError = events.find((event) => event.type === "runtime.error");
        assert.equal(
          runtimeError?.type === "runtime.error" ? runtimeError.payload.errorCode : undefined,
          "edge_blocked",
        );
        assert.equal(completed.type, "turn.completed");
        if (completed.type === "turn.completed") {
          assert.equal(String(completed.turnId), String(turn.turnId));
          assert.equal(completed.payload.state, "failed");
          assert.equal(completed.payload.errorCode, "edge_blocked");
          assert.equal(completed.payload.httpStatus, 403);
          assert.match(
            completed.payload.errorMessage ?? "",
            /temporarily blocked the request \(HTTP 403\), still blocked after 3 automatic retries/,
          );
          assert.notMatch(completed.payload.errorMessage ?? "", /auth login/);
        }
        // The login is fine, so the session stays up for the next message.
        assert.isFalse(events.some((event) => event.type === "session.exited"));
        assert.equal(harness.query.closeCalls, 0);
        assert.isTrue(yield* adapter.hasSession(THREAD_ID));
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("settles a Cloudflare-blocked turn stopped while its retry waits", () => {
    const harness = makeHarness({ edgeBlockRetryDelaysMs: [1_000] });
    return Effect.gen(function* () {
      const { adapter, observed, turn, nextPrompt } = yield* startInPlaceRetryTurn(harness);

      // Process-cumulative cost and model usage, as Claude reports them on results.
      const cumulative = (cost: number) => ({
        total_cost_usd: cost,
        modelUsage: {
          "claude-fable-5-2": {
            inputTokens: cost * 100,
            outputTokens: cost * 10,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: cost,
            webSearchRequests: 0,
          },
        },
      });
      emitCloudflareBlockedLeg(harness.query, 1, {}, cumulative(2));
      yield* observed.next("runtime.warning");
      yield* adapter.interruptTurn(THREAD_ID, turn.turnId);
      const completed = yield* observed.next("turn.completed");
      assert.equal(completed.type, "turn.completed");
      if (completed.type === "turn.completed") {
        assert.equal(String(completed.turnId), String(turn.turnId));
        assert.equal(completed.payload.state, "interrupted");
        // The stop settles the blocked result, so its cost stays with this turn.
        assert.equal(completed.payload.claudeResultObserved, true);
        assert.equal(completed.payload.totalCostUsd, 2);
      }

      // The cancelled retry never re-prompts; the next prompt is the user's.
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 1_500)));
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "next", attachments: [] });
      assert.equal(promptText(yield* nextPrompt), "next");
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-edge-block",
        uuid: "result-after-stop",
        usage: {},
        ...cumulative(3),
      } as unknown as SDKMessage);
      const next = yield* observed.next("turn.completed");
      // The next turn pays only for itself.
      assert.equal(next.type === "turn.completed" ? next.payload.totalCostUsd : undefined, 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  describe("expired login", () => {
    // A direct credential in the runner's environment would disable the retry.
    beforeEach(() => {
      for (const key of CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS) vi.stubEnv(key, "");
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const recordRefreshes = () => {
      const refreshes: Array<{ readonly binaryPath: string; readonly env: NodeJS.ProcessEnv }> = [];
      const refreshClaudeCredential: NonNullable<
        ClaudeAdapterLiveOptions["refreshClaudeCredential"]
      > = async ({ binaryPath, env }) => {
        refreshes.push({ binaryPath, env });
      };
      return { refreshes, refreshClaudeCredential };
    };

    it.effect("refreshes the login and retries the turn in place", () => {
      const { refreshes, refreshClaudeCredential } = recordRefreshes();
      const harness = makeHarness({ refreshClaudeCredential });
      return Effect.gen(function* () {
        const { adapter, observed, turn, nextPrompt } = yield* startInPlaceRetryTurn(harness);

        emitAssistantUsage(
          harness.query,
          "sdk-edge-block",
          "work-block",
          "working",
          { input_tokens: 100 },
          "work-call",
        );
        emitExpiredLoginLeg(harness.query, 1, { input_tokens: 100 });

        const resumed = yield* nextPrompt;
        assert.equal(resumed?.isSynthetic, true);
        assert.match(promptText(resumed) ?? "", /login has been refreshed/);
        assert.equal(refreshes.length, 1);
        assert.equal(refreshes[0]?.binaryPath, "claude");

        emitAssistantUsage(
          harness.query,
          "sdk-edge-block",
          "resume-block",
          "done",
          { input_tokens: 30 },
          "resume-call",
        );
        emitSuccessResult(harness.query, "sdk-edge-block", "result-resumed", { input_tokens: 30 });
        const completed = yield* observed.next("turn.completed");

        assert.equal(completed.type, "turn.completed");
        if (completed.type === "turn.completed") {
          assert.equal(String(completed.turnId), String(turn.turnId));
          assert.equal(completed.payload.state, "completed");
          // The failed leg's work still belongs to this turn.
          assert.equal(completed.payload.mainLoopTokens, 130);
        }
        const events = observed.events;
        assert.equal(events.filter((event) => event.type === "turn.completed").length, 1);
        assert.isFalse(events.some((event) => event.type === "runtime.error"));
        assert.isFalse(
          events.some(
            (event) =>
              event.type === "content.delta" && /Failed to authenticate/.test(event.payload.delta),
          ),
        );
        assert.equal(harness.query.closeCalls, 0);
        assert.isTrue(yield* adapter.hasSession(THREAD_ID));
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });

    it.effect("delivers queued steers after renewing credentials without a synthetic retry", () => {
      const refreshStarted = Promise.withResolvers<AbortSignal>();
      const finishRefresh = Promise.withResolvers<void>();
      const harness = makeHarness({
        refreshClaudeCredential: ({ signal }) => {
          refreshStarted.resolve(signal);
          return finishRefresh.promise;
        },
      });
      return Effect.gen(function* () {
        const { adapter, observed, turn, nextPrompt } = yield* startInPlaceRetryTurn(harness);

        emitExpiredLoginLeg(harness.query, 1);
        const signal = yield* Effect.promise(() => refreshStarted.promise);
        const nextSdkMessage = yield* nextPrompt.pipe(Effect.forkChild);
        for (const input of ["Use the new target", "Keep its existing tests"]) {
          const steer = yield* adapter.steerTurn({ threadId: THREAD_ID, input, attachments: [] });
          assert.equal(steer.turnId, turn.turnId);
        }

        assert.isFalse(signal.aborted, "steering must let the login refresh finish");
        assert.isUndefined(nextSdkMessage.pollUnsafe(), "the SDK must wait for fresh credentials");
        finishRefresh.resolve();
        const first = yield* Fiber.join(nextSdkMessage);
        const second = yield* nextPrompt;
        assert.equal(promptText(first), "Use the new target");
        assert.equal(promptText(second), "Keep its existing tests");
        assert.notEqual(first?.isSynthetic, true);
        assert.notEqual(second?.isSynthetic, true);

        emitSuccessResult(harness.query, "sdk-edge-block", "result-steered", { input_tokens: 30 });
        const completed = yield* observed.next("turn.completed");
        if (completed.type !== "turn.completed") throw new Error("expected turn completion");
        assert.equal(completed.turnId, turn.turnId);
        assert.equal(completed.payload.state, "completed");
      }).pipe(
        Effect.ensuring(Effect.sync(() => finishRefresh.resolve())),
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });

    it.effect("fails the turn and restarts Claude when the retry also fails", () => {
      const { refreshes, refreshClaudeCredential } = recordRefreshes();
      const harness = makeHarness({ refreshClaudeCredential });
      return Effect.gen(function* () {
        const { adapter, observed, turn, nextPrompt } = yield* startInPlaceRetryTurn(harness);

        emitExpiredLoginLeg(harness.query, 1);
        assert.equal((yield* nextPrompt)?.isSynthetic, true);
        emitExpiredLoginLeg(harness.query, 2);
        const completed = yield* observed.next("turn.completed");
        yield* observed.next("session.exited");

        assert.equal(refreshes.length, 1);
        assert.equal(completed.type, "turn.completed");
        if (completed.type === "turn.completed") {
          assert.equal(String(completed.turnId), String(turn.turnId));
          assert.equal(completed.payload.state, "failed");
          assert.equal(completed.payload.errorCode, "authentication_failed");
          assert.equal(completed.payload.httpStatus, 401);
          assert.match(completed.payload.errorMessage ?? "", /claude auth login --claudeai/);
        }
        // The final failure reads exactly as it did without the retry.
        assert.equal(
          observed.events.filter(
            (event) =>
              event.type === "content.delta" && /Failed to authenticate/.test(event.payload.delta),
          ).length,
          1,
        );
        assert.equal(harness.query.closeCalls, 1);
        assert.isFalse(yield* adapter.hasSession(THREAD_ID));
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });

    it.effect("settles the turn stopped while the login refreshes", () => {
      let markRefreshStarted!: () => void;
      const refreshStarted = new Promise<void>((resolve) => {
        markRefreshStarted = resolve;
      });
      let refreshAborted = false;
      const harness = makeHarness({
        refreshClaudeCredential: ({ signal }) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              refreshAborted = true;
              reject(signal.reason);
            });
            markRefreshStarted();
          }),
      });
      return Effect.gen(function* () {
        const { adapter, observed, turn, nextPrompt } = yield* startInPlaceRetryTurn(harness);

        emitExpiredLoginLeg(harness.query, 1);
        yield* Effect.promise(() => refreshStarted);
        yield* adapter.steerTurn({
          threadId: THREAD_ID,
          input: "discard on stop",
          attachments: [],
        });
        yield* adapter.interruptTurn(THREAD_ID, turn.turnId);
        const completed = yield* observed.next("turn.completed");

        assert.equal(completed.type, "turn.completed");
        if (completed.type === "turn.completed") {
          assert.equal(String(completed.turnId), String(turn.turnId));
          assert.equal(completed.payload.state, "interrupted");
        }
        assert.isTrue(refreshAborted);
        // The cancelled retry never re-prompts; the next prompt is the user's.
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "next", attachments: [] });
        assert.equal(promptText(yield* nextPrompt), "next");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  });

  it.effect(
    "settles a user-aborted result as interrupted and suppresses ede_diagnostic text",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 6).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });

        const turn = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "hello",
          attachments: [],
        });

        harness.query.emit({
          type: "assistant",
          session_id: "sdk-session-abort",
          uuid: "assistant-abort-diagnostic",
          parent_tool_use_id: null,
          message: {
            id: "assistant-message-abort-diagnostic",
            content: [
              {
                type: "text",
                text: "[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null",
              },
            ],
          },
        } as unknown as SDKMessage);

        harness.query.emit({
          type: "result",
          subtype: "error_during_execution",
          is_error: false,
          errors: ["Error: Request was aborted."],
          stop_reason: "tool_use",
          session_id: "sdk-session-abort",
          uuid: "result-abort",
        } as unknown as SDKMessage);

        const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
        assert.deepEqual(
          runtimeEvents.map((event) => event.type),
          [
            "session.started",
            "session.configured",
            "session.state.changed",
            "turn.started",
            "thread.started",
            "turn.completed",
          ],
        );

        const turnCompleted = runtimeEvents[runtimeEvents.length - 1];
        assert.equal(turnCompleted?.type, "turn.completed");
        if (turnCompleted?.type === "turn.completed") {
          assert.equal(String(turnCompleted.turnId), String(turn.turnId));
          assert.equal(turnCompleted.payload.state, "interrupted");
          assert.equal(turnCompleted.payload.errorMessage, "Error: Request was aborted.");
          assert.equal(turnCompleted.payload.stopReason, "tool_use");
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("closes the session when the Claude stream aborts after a turn starts", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEvents: Array<ProviderRuntimeEvent> = [];

      const runtimeEventsFiber = Effect.runFork(
        Stream.runForEach(adapter.streamEvents, (event) =>
          Effect.sync(() => {
            runtimeEvents.push(event);
          }),
        ),
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        lifecycleGeneration: "generation-claude-a",
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.fail(new Error("All fibers interrupted without error"));

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      runtimeEventsFiber.interruptUnsafe();
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "turn.completed",
          "session.exited",
        ],
      );
      assert.equal(
        runtimeEvents.every((event) => event.lifecycleGeneration === "generation-claude-a"),
        true,
      );

      const turnCompleted = runtimeEvents[4];
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "interrupted");
        assert.equal(turnCompleted.payload.errorMessage, "Claude runtime interrupted.");
      }

      const sessionExited = runtimeEvents[5];
      assert.equal(sessionExited?.type, "session.exited");

      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
      const sessions = yield* adapter.listSessions();
      assert.equal(sessions.length, 0);
      assert.equal(harness.query.closeCalls, 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("treats an external SIGTERM (exit code 143) as a benign suspend", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEvents: Array<ProviderRuntimeEvent> = [];

      const runtimeEventsFiber = Effect.runFork(
        Stream.runForEach(adapter.streamEvents, (event) =>
          Effect.sync(() => {
            runtimeEvents.push(event);
          }),
        ),
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      // The Claude SDK surfaces an external SIGTERM as this error string.
      harness.query.fail(new Error("Claude Code process exited with code 143"));

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      runtimeEventsFiber.interruptUnsafe();

      // A graceful termination must not surface a runtime.error toast.
      assert.equal(
        runtimeEvents.some((event) => event.type === "runtime.error"),
        false,
      );

      const turnCompleted = runtimeEvents.find((event) => event.type === "turn.completed");
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "interrupted");
        assert.equal(
          turnCompleted.payload.errorMessage,
          "Claude runtime stopped and will resume on your next message.",
        );
      }

      // The session is torn down so the next message resumes from the cursor.
      assert.equal(
        runtimeEvents.some((event) => event.type === "session.exited"),
        true,
      );
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
      assert.equal(harness.query.closeCalls, 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("reports a missing native transcript as a fresh start before sending the turn", () => {
    const harness = makeHarness({ hasResumeTranscript: async () => false });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const input = {
        threadId: THREAD_ID,
        provider: "claudeAgent" as const,
        runtimeMode: "full-access" as const,
        resumeCursor: {
          resume: "44c0b890-8775-4f30-b47f-0709d29cc9e1",
          resumeSessionAt: "stale",
          turnCount: 3,
        },
      };
      const session = yield* adapter.startSession(input);
      const launch = harness.getLastCreateQueryInput()!.options;
      assert.isUndefined(launch.resume);
      assert.isString(launch.sessionId);
      assert.equal(adapter.didResumeSession!(input, session), false);
      assert.notProperty(session.resumeCursor, "resumeSessionAt");
      assert.equal((session.resumeCursor as { turnCount: number }).turnCount, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("invalidates a missing resumed conversation reported by the async stream", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 7).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        resumeCursor: {
          threadId: THREAD_ID,
          resume: "44c0b890-8775-4f30-b47f-0709d29cc9e1",
          resumeSessionAt: "assistant-stale",
          turnCount: 2,
        },
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "continue",
        attachments: [],
      });

      harness.query.fail(
        new Error("No conversation found with session ID: 44c0b890-8775-4f30-b47f-0709d29cc9e1"),
      );

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "runtime.error",
          "turn.completed",
          "session.exited",
        ],
      );
      const turnCompleted = runtimeEvents[5];
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "failed");
        assert.equal(turnCompleted.providerRefs?.providerThreadId, undefined);
      }
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("retains Claude session ownership until subprocess-tree exit is proven", () => {
    const query = new FakeClaudeQuery();
    let proveExit: (() => void) | undefined;
    const exitProof = new Promise<void>((resolve) => {
      proveExit = resolve;
    });
    let teardownCalls = 0;
    const ownedProcess = {
      pid: 73_311,
      exitCode: 0,
      signalCode: null,
    } as unknown as ClaudeOwnedProcess;
    const layer = makeClaudeAdapterLive({
      spawnClaudeCodeProcess: () => ownedProcess,
      teardownProcessTree: async () => {
        teardownCalls += 1;
        await exitProof;
        return { escalated: false, signalErrors: [] };
      },
      createQuery: (input) => {
        input.options.spawnClaudeCodeProcess?.({
          command: "claude",
          args: [],
          env: {},
          signal: new AbortController().signal,
        });
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const noticed = yield* Deferred.make<void>();
      const observed: ProviderRuntimeEvent[] = [];
      const exited = yield* adapter.streamEvents.pipe(
        Stream.tap((event) => {
          observed.push(event);
          return event.type === "runtime.warning"
            ? Deferred.succeed(noticed, undefined)
            : Effect.void;
        }),
        Stream.takeUntil((event) => event.type === "session.exited"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      query.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "retired-agent", task_type: "local_agent", description: "Working" }],
        session_id: "sdk-session-retired",
        uuid: "retired-agent-backgrounded",
      } as unknown as SDKMessage);
      yield* Deferred.await(noticed);

      const stopping = yield* adapter.stopSession(THREAD_ID).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      assert.equal(query.closeCalls, 1);
      assert.equal(teardownCalls, 1);
      assert.equal((yield* adapter.listSessions()).length, 1);
      assert.deepEqual(
        observed.filter((event) => event.type === "task.completed"),
        [],
      );

      proveExit?.();
      yield* Fiber.join(stopping);
      yield* Fiber.join(exited);
      assert.equal((yield* adapter.listSessions()).length, 0);
      const completions = observed.filter((event) => event.type === "task.completed");
      assert.equal(completions.length, 1);
      assert.equal(completions[0]?.threadId, THREAD_ID);
      assert.equal(String(completions[0]?.payload.taskId), "retired-agent");
      assert.equal(completions[0]?.payload.status, "stopped");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("stops an idle session without waiting on the SDK query's pending read", () => {
    // Regression: quit left Claude running. Interrupting the stream awaited the SDK
    // generator's return(), which queues behind a read that never settles while
    // Claude is idle, so teardown never reached query.close() or the process tree.
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      for (let i = 0; i < 10_000 && harness.query.iteratorNextCalls === 0; i += 1) {
        yield* Effect.yieldNow;
      }

      const stopping = yield* adapter.stopSession(THREAD_ID).pipe(Effect.forkChild);
      for (let i = 0; i < 10_000 && stopping.pollUnsafe() === undefined; i += 1) {
        yield* Effect.yieldNow;
      }

      assert.notEqual(stopping.pollUnsafe(), undefined, "stopSession must not hang");
      assert.equal(harness.query.closeCalls, 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("retains Claude ownership and retries when teardown proof fails", () => {
    const query = new FakeClaudeQuery();
    let teardownCalls = 0;
    const ownedProcess = {
      pid: 73_312,
      exitCode: 0,
      signalCode: null,
    } as unknown as ClaudeOwnedProcess;
    const layer = makeClaudeAdapterLive({
      spawnClaudeCodeProcess: () => ownedProcess,
      teardownProcessTree: async () => {
        teardownCalls += 1;
        if (teardownCalls === 1) {
          throw new Error("rootExited=false; surviving process remains");
        }
        return { escalated: true, signalErrors: [] };
      },
      createQuery: (input) => {
        input.options.spawnClaudeCodeProcess?.({
          command: "claude",
          args: [],
          env: {},
          signal: new AbortController().signal,
        });
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const failedStop = yield* Effect.exit(adapter.stopSession(THREAD_ID));
      assert.isTrue(Exit.isFailure(failedStop));
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
      assert.equal((yield* adapter.listSessions()).length, 1);

      yield* adapter.stopSession(THREAD_ID);
      assert.equal(teardownCalls, 2);
      assert.equal((yield* adapter.listSessions()).length, 0);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("retains an uninstalled Auto process through failed cleanup and explicit stop", () => {
    const query = new FakeClaudeQuery();
    (
      query as unknown as {
        supportedModels: () => Promise<
          Array<{ value: string; displayName: string; supportsAutoMode: boolean }>
        >;
      }
    ).supportedModels = async () => [
      { value: "claude-sonnet-5", displayName: "Sonnet", supportsAutoMode: false },
    ];
    let createCalls = 0;
    let teardownCalls = 0;
    const ownedProcess = {
      pid: 73_314,
      exitCode: 0,
      signalCode: null,
    } as unknown as ClaudeOwnedProcess;
    const layer = makeClaudeAdapterLive({
      spawnClaudeCodeProcess: () => ownedProcess,
      teardownProcessTree: async () => {
        if (++teardownCalls < 3) throw new Error("descendant remains");
        return { escalated: true, signalErrors: [] };
      },
      createQuery: (input) => {
        createCalls++;
        input.options.spawnClaudeCodeProcess?.({
          command: "claude",
          args: [],
          env: {},
          signal: new AbortController().signal,
        });
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const input = {
        threadId: THREAD_ID,
        provider: "claudeAgent" as const,
        runtimeMode: "auto" as const,
        modelSelection: { provider: "claudeAgent" as const, model: "claude-sonnet-5" },
      };
      assert.isTrue(Exit.isFailure(yield* Effect.exit(adapter.startSession(input))));
      assert.equal(teardownCalls, 1);
      assert.isTrue(Exit.isFailure(yield* Effect.exit(adapter.startSession(input))));
      assert.equal(teardownCalls, 2);
      assert.equal(createCalls, 1);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
      yield* adapter.stopSession(THREAD_ID);
      assert.equal(teardownCalls, 3);
      yield* adapter.stopSession(THREAD_ID);
      assert.equal(teardownCalls, 3);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("blocks a retry when createQuery spawned before failing cleanup", () => {
    const query = new FakeClaudeQuery();
    let allowStart = false;
    let createCalls = 0;
    let spawnCalls = 0;
    let teardownCalls = 0;
    const ownedProcess = {
      pid: 73_313,
      exitCode: null,
      signalCode: null,
      once: () => undefined,
      removeListener: () => undefined,
    } as unknown as ClaudeOwnedProcess;
    const layer = makeClaudeAdapterLive({
      spawnClaudeCodeProcess: () => {
        spawnCalls += 1;
        return ownedProcess;
      },
      teardownProcessTree: async () => {
        teardownCalls += 1;
        if (teardownCalls < 3) {
          throw new Error("rootExited=false; surviving process remains");
        }
        return { escalated: true, signalErrors: [] };
      },
      createQuery: (input) => {
        createCalls += 1;
        input.options.spawnClaudeCodeProcess?.({
          command: "claude",
          args: [],
          env: {},
          signal: new AbortController().signal,
        });
        if (!allowStart) {
          throw new Error("simulated failure after spawn");
        }
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const input = {
        threadId: THREAD_ID,
        provider: "claudeAgent" as const,
        runtimeMode: "full-access" as const,
      };

      assert.isTrue(Exit.isFailure(yield* Effect.exit(adapter.startSession(input))));
      assert.equal(createCalls, 1);
      assert.equal(spawnCalls, 1);
      assert.equal(teardownCalls, 1);

      // The second attempt retries teardown and fails before createQuery can
      // spawn another process.
      assert.isTrue(Exit.isFailure(yield* Effect.exit(adapter.startSession(input))));
      assert.equal(createCalls, 1);
      assert.equal(spawnCalls, 1);
      assert.equal(teardownCalls, 2);

      allowStart = true;
      yield* adapter.startSession(input);
      assert.equal(createCalls, 2);
      assert.equal(spawnCalls, 2);
      assert.equal(teardownCalls, 3);

      yield* adapter.stopSession(THREAD_ID);
      assert.equal(teardownCalls, 4);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("blocks command rediscovery until an unproven process tree is reaped", () => {
    const query = new FakeClaudeQuery();
    let spawnCalls = 0;
    let teardownCalls = 0;
    const ownedProcess = {
      pid: 73_314,
      exitCode: null,
      signalCode: null,
      once: () => undefined,
      removeListener: () => undefined,
    } as unknown as ClaudeOwnedProcess;
    const layer = makeClaudeAdapterLive({
      spawnClaudeCodeProcess: () => {
        spawnCalls += 1;
        return ownedProcess;
      },
      teardownProcessTree: async () => {
        teardownCalls += 1;
        if (teardownCalls < 3) {
          throw new Error("rootExited=false; discovery process remains");
        }
        return { escalated: true, signalErrors: [] };
      },
      createQuery: (input) => {
        input.options.spawnClaudeCodeProcess?.({
          command: "claude",
          args: [],
          env: {},
          signal: new AbortController().signal,
        });
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const listCommands = adapter.listCommands;
      if (!listCommands) {
        assert.fail("Expected Claude adapter to support command discovery.");
      }
      const input = {
        provider: "claudeAgent" as const,
        cwd: "/tmp/project",
        forceReload: true,
      };

      assert.isTrue(Exit.isFailure(yield* Effect.exit(listCommands(input))));
      assert.equal(spawnCalls, 1);
      assert.equal(teardownCalls, 1);

      // The retry must fail while reaping the retained owner, before another
      // temporary process can be spawned.
      assert.isTrue(Exit.isFailure(yield* Effect.exit(listCommands(input))));
      assert.equal(spawnCalls, 1);
      assert.equal(teardownCalls, 2);

      yield* adapter.stopAll();
      assert.equal(teardownCalls, 3);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "retains command discovery ownership when query construction throws after spawn",
    () => {
      let spawnCalls = 0;
      let createCalls = 0;
      let teardownCalls = 0;
      const ownedProcess = {
        pid: 73_315,
        exitCode: null,
        signalCode: null,
        once: () => undefined,
        removeListener: () => undefined,
      } as unknown as ClaudeOwnedProcess;
      const layer = makeClaudeAdapterLive({
        spawnClaudeCodeProcess: () => {
          spawnCalls += 1;
          return ownedProcess;
        },
        teardownProcessTree: async () => {
          teardownCalls += 1;
          if (teardownCalls < 3) {
            throw new Error("rootExited=false; discovery construction process remains");
          }
          return { escalated: true, signalErrors: [] };
        },
        createQuery: (input) => {
          createCalls += 1;
          input.options.spawnClaudeCodeProcess?.({
            command: "claude",
            args: [],
            env: {},
            signal: new AbortController().signal,
          });
          throw new Error("simulated discovery construction failure after spawn");
        },
      }).pipe(
        Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const listCommands = adapter.listCommands;
        if (!listCommands) {
          assert.fail("Expected Claude adapter to support command discovery.");
        }
        const input = {
          provider: "claudeAgent" as const,
          cwd: "/tmp/project",
          forceReload: true,
        };

        assert.isTrue(Exit.isFailure(yield* Effect.exit(listCommands(input))));
        assert.equal(createCalls, 1);
        assert.equal(spawnCalls, 1);
        assert.equal(teardownCalls, 1);

        assert.isTrue(Exit.isFailure(yield* Effect.exit(listCommands(input))));
        assert.equal(createCalls, 1);
        assert.equal(spawnCalls, 1);
        assert.equal(teardownCalls, 2);

        yield* adapter.stopAll();
        assert.equal(teardownCalls, 3);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("keeps the catalog default on native CLI effort ladders", () => {
    const layer = makeClaudeAdapterLive({
      createQuery: () => {
        const query = new FakeClaudeQuery();
        setSupportedModels(query, [
          {
            value: "claude-fable-5-1",
            displayName: "Claude Fable 5.1",
            description: "Fixture",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            supportsAdaptiveThinking: true,
            supportsFastMode: false,
          },
        ]);
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const catalog = yield* adapter.listModels!({ provider: "claudeAgent", cwd: "/tmp/project" });
      const effort = catalog.models[0]!.optionDescriptors?.find(
        (descriptor) => descriptor.id === "effort",
      );
      assert.equal(effort?.type, "select");
      if (effort?.type !== "select") return;
      assert.deepEqual(
        effort.options.filter((option) => option.isDefault).map((option) => option.id),
        ["high"],
      );
      assert.equal(effort.currentValue, "high");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect(
    "uses native CLI effort metadata for discovery, default spawn and live dispatch",
    () => {
      const queries: FakeClaudeQuery[] = [];
      const inputs: ClaudeQueryOptions[] = [];
      const layer = makeClaudeAdapterLive({
        createQuery: (input) => {
          const query = new FakeClaudeQuery();
          setSupportedModels(query, [
            {
              value: "runtime-fixture-model",
              displayName: "Runtime fixture",
              description: "Fixture",
              supportsEffort: true,
              supportedEffortLevels: ["low", "xhigh", "max"],
              supportsAdaptiveThinking: true,
              supportsFastMode: false,
            },
          ]);
          queries.push(query);
          inputs.push(input.options);
          return query;
        },
      }).pipe(
        Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
        Layer.provideMerge(NodeServices.layer),
      );
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const catalog = yield* adapter.listModels!({
          provider: "claudeAgent",
          cwd: "/tmp/project",
        });
        const model = catalog.models[0]!;
        assert.deepEqual(
          model.supportedReasoningEfforts?.map((level) => level.value),
          ["low", "xhigh", "max"],
        );
        assert.equal(model.defaultReasoningEffort, undefined);
        assert.equal(model.supportedReasoningEfforts?.[0]?.label, "Low");
        assert.equal(model.supportsThinkingToggle, false);
        assert.equal(model.supportsFastMode, false);
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "approval-required",
          cwd: "/tmp/project",
          modelSelection: { provider: "claudeAgent", model: "runtime-fixture-model" },
        });
        assert.equal((inputs[1]!.settings as Record<string, unknown>).effortLevel, undefined);
        assert.equal(inputs[1]!.effort, undefined);
        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "Fixture request",
          attachments: [],
          modelSelection: {
            provider: "claudeAgent",
            model: "runtime-fixture-model",
            options: { effort: "xhigh" },
          },
        });
        assert.deepInclude(queries[1]!.applyFlagSettingsCalls, { effortLevel: "xhigh" });
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(layer),
      );
    },
  );

  it.effect("reuses startup Claude capabilities for a runtime model's extended context", () => {
    const options: ClaudeQueryOptions[] = [];
    const queries: FakeClaudeQuery[] = [];
    let discoveryCalls = 0;
    const layer = makeClaudeAdapterLive({
      createQuery: (input) => {
        const query = new FakeClaudeQuery();
        options.push(input.options);
        queries.push(query);
        Object.assign(query, {
          supportedModels: async (): Promise<ModelInfo[]> => {
            discoveryCalls++;
            assert.isAbove(query.iteratorNextCalls, 0, "SDK handshake was not started");
            return [
              {
                value: "runtime-opus",
                resolvedModel: "claude-opus-4-6",
                displayName: "Runtime Opus",
                description: "Provider capability fixture",
                supportedEffortLevels: ["low"],
              },
            ];
          },
        });
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const selection = {
        provider: "claudeAgent" as const,
        model: "runtime-opus",
        options: { effort: "low" as const, autoCompactWindow: "400k" as const },
      };
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
        modelSelection: selection,
      });
      assert.equal(discoveryCalls, 2);
      assert.lengthOf(options, 2);
      assert.isFalse(options[0]?.persistSession);
      assert.equal(queries[0]?.closeCalls, 1);
      assert.equal(options[1]?.model, "claude-opus-4-6[1m]");
      assert.equal(autoCompactWindowFromOptions(options[1]), 400_000);
      assert.equal(effortLevelFromOptions(options[1]), "low");
      assert.isFalse(yield* adapter.requiresModelSelectionRestart!(THREAD_ID, selection));
      assert.isTrue(
        yield* adapter.requiresModelSelectionRestart!(THREAD_ID, {
          ...selection,
          options: { ...selection.options, autoCompactWindow: "1m" },
        }),
      );
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "Fixture request",
        modelSelection: selection,
      });
      assert.equal(discoveryCalls, 2);
      assert.deepEqual(queries[1]?.setModelCalls, []);
      assert.deepEqual(queries[1]?.applyFlagSettingsCalls, []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("retains the launched max effort when live metadata is unavailable", () => {
    const harness = makeHarness();
    Object.assign(harness.query, {
      supportedModels: async (): Promise<ModelInfo[]> => {
        throw new Error("SDK catalog unavailable");
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const selection = {
        provider: "claudeAgent" as const,
        model: "fixture-runtime-model",
        options: { effort: "max" as const },
      };
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
        modelSelection: selection,
      });
      assert.equal(harness.getLastCreateQueryInput()?.options.effort, "max");
      assert.isFalse(yield* adapter.requiresModelSelectionRestart!(THREAD_ID, selection));
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "go", modelSelection: selection });
      assert.deepEqual(harness.query.applyFlagSettingsCalls, []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("verifies Auto against the dispatched extended variant before marking ready", () => {
    const { query, layer } = makeClaudeModelCatalogHarness([
      {
        value: "claude-opus-4-6",
        displayName: "Base fixture",
        description: "Unqualified model",
        supportsAutoMode: true,
      },
      {
        value: "claude-opus-4-6[1m]",
        displayName: "Extended fixture",
        description: "Qualified model",
        supportsAutoMode: false,
      },
    ]);
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter
        .startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "auto",
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-opus-4-6",
            options: { autoCompactWindow: "400k" },
          },
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.include(
          providerValidationIssue(result.failure),
          '"Extended fixture" does not support Auto mode',
        );
      }
      assert.equal(query.closeCalls, 1);
      assert.isFalse(yield* adapter.hasSession(THREAD_ID));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("keeps an idle predecessor when replacement window discovery fails", () => {
    const harness = makeMultiQueryHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
        modelSelection: { provider: "claudeAgent", model: "claude-sonnet-5" },
      });
      const result = yield* adapter.prepareSessionReplacement!({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
        modelSelection: {
          provider: "claudeAgent",
          model: "unadvertised-fixture-model",
          options: { autoCompactWindow: "400k" },
        },
      }).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.lengthOf(harness.queries, 2);
      assert.equal(harness.queries[0]?.closeCalls, 0);
      assert.equal(harness.queries[1]?.closeCalls, 1);
      assert.isTrue(yield* adapter.hasSession(THREAD_ID));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps known Claude models usable when effort metadata cannot be read", () => {
    const harness = makeHarness();
    let discoveryCalls = 0;
    Object.assign(harness.query, {
      supportedModels: async (): Promise<ModelInfo[]> => {
        discoveryCalls++;
        throw new Error("SDK catalog unavailable");
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-sonnet-5",
          options: { effort: "high" },
        },
      });
      assert.equal(discoveryCalls, 1);
      assert.equal(effortLevelFromOptions(harness.getLastCreateQueryInput()?.options), "high");
      assert.isTrue(yield* adapter.hasSession(THREAD_ID));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "rejects an advertised incompatible Claude startup effort before publishing ready",
    () => {
      const harness = makeHarness();
      setSupportedModels(harness.query, [
        {
          value: "claude-sonnet-5",
          displayName: "Runtime Sonnet",
          description: "Provider capability fixture",
          supportedEffortLevels: [],
        },
      ]);
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const result = yield* adapter
          .startSession({
            threadId: THREAD_ID,
            provider: "claudeAgent",
            runtimeMode: "approval-required",
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-sonnet-5",
              options: { effort: "high" },
            },
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.include(providerValidationIssue(result.failure), 'does not support effort "high"');
        }
        assert.isFalse(yield* adapter.hasSession(THREAD_ID));
        assert.equal(harness.query.closeCalls, 1);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("rejects unsupported Claude effort before changing the live model or flags", () => {
    const harness = makeHarness();
    setSupportedModels(harness.query, [
      {
        value: "claude-opus-4-6",
        displayName: "Runtime fixture",
        description: "Fixture",
        supportsEffort: true,
        supportedEffortLevels: ["low"],
        supportsAdaptiveThinking: true,
      },
    ]);
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-sonnet-4-6",
        },
      });
      const initialModelCalls = harness.query.setModelCalls.length;
      const initialFlagCalls = harness.query.applyFlagSettingsCalls.length;
      const result = yield* adapter
        .sendTurn({
          threadId: THREAD_ID,
          input: "Fixture request",
          attachments: [],
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-opus-4-6",
            options: { effort: "high" },
          },
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure")
        assert.include(providerValidationIssue(result.failure), 'does not support effort "high"');
      assert.lengthOf(harness.query.setModelCalls, initialModelCalls);
      assert.lengthOf(harness.query.applyFlagSettingsCalls, initialFlagCalls);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "keeps native max spawn-fixed on a runtime-only model without prior UI discovery",
    () => {
      const harness = makeHarness();
      setSupportedModels(harness.query, [
        {
          value: "runtime-fixture-model",
          displayName: "Runtime fixture",
          description: "Fixture",
          supportsEffort: true,
          supportedEffortLevels: ["low", "max"],
          supportsAdaptiveThinking: true,
        },
      ]);
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "approval-required",
          modelSelection: {
            provider: "claudeAgent",
            model: "runtime-fixture-model",
            options: { effort: "max" },
          },
        });
        assert.equal(harness.getLastCreateQueryInput()!.options.effort, "max");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("discovers Claude model capabilities before a session starts", () => {
    const query = new FakeClaudeQuery();
    let createQueryCalls = 0;
    (
      query as unknown as {
        supportedModels: () => Promise<
          Array<{
            value: string;
            resolvedModel: string;
            displayName: string;
            description: string;
            supportsAutoMode: boolean;
          }>
        >;
      }
    ).supportedModels = async () => {
      assert.ok(query.iteratorNextCalls > 0, "model discovery must drive the SDK handshake");
      return [
        {
          value: "claude-fable-5[1m]",
          resolvedModel: "claude-fable-5[1m]",
          displayName: "Fable",
          description: "Claude Fable 5",
          supportsAutoMode: true,
        },
      ];
    };
    const layer = makeClaudeAdapterLive({
      createQuery: () => {
        createQueryCalls += 1;
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const listModels = adapter.listModels;
      if (!listModels) {
        assert.fail("Expected Claude adapter to support model discovery.");
      }

      const discovered = yield* listModels({
        provider: "claudeAgent",
        cwd: "/tmp/project",
      });
      assert.equal(discovered.source, "sdk");
      assert.equal(discovered.cached, false);
      assert.lengthOf(discovered.models, 1);
      const { optionDescriptors, ...model } = discovered.models[0]!;
      assert.deepEqual(model, {
        slug: "claude-fable-5[1m]",
        resolvedModel: "claude-fable-5[1m]",
        name: "Fable",
        supportsAutoMode: true,
      });
      assert.deepEqual(
        optionDescriptors?.map((option) => option.id),
        ["effort", "autoCompactWindow"],
      );
      assert.deepEqual(
        optionDescriptors?.find((option) => option.id === "autoCompactWindow"),
        {
          id: "autoCompactWindow",
          label: "Auto-compact",
          type: "select",
          currentValue: "auto",
          options: [
            { id: "auto", label: "Auto (Claude Code)", isDefault: true },
            { id: "200k", label: "200k" },
            { id: "400k", label: "400k" },
            { id: "1m", label: "1M" },
          ],
        },
      );
      assert.equal(query.closeCalls, 1);
      assert.equal(createQueryCalls, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refreshes Claude models while an older session remains active", () => {
    const queries: FakeClaudeQuery[] = [];
    const layer = makeClaudeAdapterLive({
      createQuery: () => {
        const query = new FakeClaudeQuery();
        setSupportedModels(query, [
          {
            value: "sonnet",
            resolvedModel: queries.length < 2 ? "claude-sonnet-5" : "claude-sonnet-5-5",
            displayName: "Sonnet",
            description: "Sonnet model",
          },
        ]);
        queries.push(query);
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    let now = 0;
    const cache = makeProviderModelDiscoveryCache({ now: () => now, freshTtlMs: 1_000 });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });
      const input = { provider: "claudeAgent" as const, cwd: "/tmp/project" };
      const key = providerModelDiscoveryCacheKey(input);
      const discover = Effect.suspend(() => adapter.listModels!(input));

      const first = yield* cache.lookup(key, discover);
      assert.equal(first.models[0]?.resolvedModel, "claude-sonnet-5");
      const fresh = yield* cache.lookup(key, discover);
      assert.equal(fresh.cached, true);

      now = 2_000;
      const stale = yield* cache.lookup(key, discover);
      assert.equal(stale.models[0]?.resolvedModel, "claude-sonnet-5");
      yield* Effect.promise(() =>
        vi.waitFor(async () => {
          const refreshed = await Effect.runPromise(cache.lookup(key, discover));
          assert.equal(refreshed.models[0]?.resolvedModel, "claude-sonnet-5-5");
        }),
      );
      assert.equal(yield* adapter.hasSession(THREAD_ID), true);
      assert.equal(queries[0]?.closeCalls, 0);
      assert.equal(queries[1]?.closeCalls, 1);
      assert.equal(queries[2]?.closeCalls, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stopSession does not throw into the SDK prompt consumer", () => {
    // The SDK consumes user messages via `for await (... of prompt)`.
    // Stopping a session must end that loop cleanly — not throw an error.
    //
    // FakeClaudeQuery.close() masks this by resolving pending iterators
    // before the shutdown propagates. Override it to match real SDK behavior
    // where close() does not resolve the prompt consumer.
    const query = new FakeClaudeQuery();
    (query as { close: () => void }).close = () => {
      query.closeCalls += 1;
    };

    let promptConsumerError: unknown = undefined;

    const layer = makeClaudeAdapterLive({
      createQuery: (input) => {
        // Simulate the SDK consuming the prompt iterable
        (async () => {
          try {
            for await (const _message of input.prompt) {
              /* SDK processes user messages */
            }
          } catch (error) {
            promptConsumerError = error;
          }
        })();
        return query;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = Effect.runFork(
        Stream.runForEach(adapter.streamEvents, () => Effect.void),
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.stopSession(THREAD_ID);

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 50)));

      runtimeEventsFiber.interruptUnsafe();

      assert.equal(
        promptConsumerError,
        undefined,
        `Prompt consumer should not receive a thrown error on session stop, ` +
          `but got: "${promptConsumerError instanceof Error ? promptConsumerError.message : String(promptConsumerError)}"`,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect(
    "keeps Claude bookkeeping, early retries and unknown subtypes out of the transcript",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "task.progress"),
          Stream.runCollect,
          Effect.forkChild,
        );

        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });

        // High-frequency reasoning telemetry — must never reach the timeline.
        for (let i = 0; i < 3; i += 1) {
          harness.query.emit({
            type: "system",
            subtype: "thinking_tokens",
            estimated_tokens: 50 * (i + 1),
            estimated_tokens_delta: 50,
            session_id: "sdk-session-thinking",
            uuid: `thinking-${i}`,
          } as unknown as SDKMessage);
        }

        // Slash-command list refresh: menu bookkeeping, never a transcript warning.
        harness.query.emit({
          type: "system",
          subtype: "commands_changed",
          commands: [{ name: "review", description: "Review changes", argumentHint: "" }],
          session_id: "sdk-session-commands",
          uuid: "00000000-0000-4000-8000-000000000001",
        } as SDKMessage);

        // Incremental task patches we intentionally drop — must not warn either.
        for (let i = 0; i < 3; i += 1) {
          harness.query.emit({
            type: "system",
            subtype: "task_updated",
            session_id: "sdk-session-task-updated",
            uuid: `task-updated-${i}`,
          } as unknown as SDKMessage);
        }

        // Early retries pass unseen, like Claude Code's transient retry line; from
        // the third attempt (or on a rate limit) one stable line names the cause.
        for (const attempt of [1, 2, 3]) {
          harness.query.emit({
            type: "system",
            subtype: "api_retry",
            attempt,
            max_retries: 3,
            retry_delay_ms: 1500,
            error_status: 503,
            error: "overloaded",
            session_id: "sdk-session-retry",
            uuid: `retry-${attempt}`,
          } as SDKMessage);
        }
        harness.query.emit({
          type: "system",
          subtype: "api_retry",
          attempt: 1,
          max_retries: 10,
          retry_delay_ms: 1500,
          error_status: 429,
          error: "rate_limit",
          session_id: "sdk-session-retry",
          uuid: "retry-rate-limit",
        } as unknown as SDKMessage);

        // Loop status lines: `info` and an unblocking Stop hook's feedback stay
        // out; a warning-level line and a Stop hook that blocked the turn show.
        for (const [index, line] of [
          { level: "info", content: "Checking hooks" },
          { level: "notice", content: "Stop says: all good" },
          { level: "warning", content: "PostToolUse hook flagged lint errors" },
          { level: "notice", content: "Stop says: tests still fail", prevent_continuation: true },
        ].entries()) {
          harness.query.emit({
            type: "system",
            subtype: "informational",
            ...line,
            session_id: "sdk-session-informational",
            uuid: `informational-${index}`,
          } as unknown as SDKMessage);
        }

        // Footer toasts, memory and UI bookkeeping never reach the transcript.
        for (const subtype of ["notification", "memory_recall", "ui_state", "turn_duration"]) {
          harness.query.emit({
            type: "system",
            subtype,
            text: "toast",
            session_id: `sdk-session-${subtype}`,
            uuid: `${subtype}-quiet`,
          } as unknown as SDKMessage);
        }

        harness.query.emit({
          type: "system",
          subtype: "mirror_error",
          error: "SessionStore append failed",
          key: { projectKey: "test", sessionId: "sdk-session-mirror" },
          session_id: "sdk-session-mirror",
          uuid: "00000000-0000-4000-8000-000000000002",
        } satisfies SDKMessage);
        for (const subtype of [
          "instruction_size_warning",
          "session_writes_lost",
          "file_attachments_missing",
        ]) {
          harness.query.emit({
            type: "system",
            subtype,
            session_id: "sdk-session-mirror",
            uuid: `${subtype}-warning`,
          } as unknown as SDKMessage);
        }

        // A refusal nothing retried ends the reply, so it says why.
        harness.query.emit({
          type: "system",
          subtype: "model_refusal_no_fallback",
          original_model: "claude-fable-5-2",
          request_id: null,
          content: "The model declined this request.",
          session_id: "sdk-session-refusal",
          uuid: "refusal-no-fallback",
        } as unknown as SDKMessage);

        // Unknown subtypes go to the server log, not the transcript.
        for (const subtype of ["future_unknown_subtype", "another_unknown_subtype"]) {
          for (let i = 0; i < 2; i += 1) {
            harness.query.emit({
              type: "system",
              subtype,
              session_id: `sdk-session-${subtype}`,
              uuid: `${subtype}-${i}`,
            } as unknown as SDKMessage);
          }
        }

        // Sentinel that produces a real event so the collector terminates.
        harness.query.emit({
          type: "system",
          subtype: "task_progress",
          task_id: "task-sentinel",
          description: "sentinel",
          usage: { total_tokens: 1, tool_uses: 0, duration_ms: 1 },
          session_id: "sdk-session-sentinel",
          uuid: "task-progress-sentinel",
        } as unknown as SDKMessage);

        const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
        const warningMessages = runtimeEvents.flatMap((event) =>
          event.type === "runtime.warning" ? [event.payload.message] : [],
        );

        assert.deepEqual(warningMessages, [
          "Claude API error (HTTP 503), retrying.",
          "Claude API error (rate limited), retrying.",
          "PostToolUse hook flagged lint errors",
          "Stop says: tests still fail",
          "Claude could not sync part of this session's transcript.",
          "Some Claude instructions exceeded the size limit.",
          "Claude reported that some session data could not be saved.",
          "Claude reported that some file attachments are missing.",
          "The model declined this request.",
        ]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("maps Claude TodoWrite tool input into shared turn plan updates", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 7).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "build the feature",
        attachments: [],
      });

      emitStreamEvent(harness.query, "sdk-session-todo-start", "stream-todo-start", {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "tool-todo-1",
          name: "TodoWrite",
          input: {
            todos: [
              {
                content: "Inspect files",
                activeForm: "Inspecting files",
                status: "in_progress",
              },
              {
                content: "Patch UI",
                status: "pending",
              },
              {
                content: "Run checks",
                status: "completed",
              },
            ],
          },
        },
      });

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const taskEvent = runtimeEvents.find((event) => event.type === "turn.tasks.updated");
      assert.equal(taskEvent?.type, "turn.tasks.updated");
      if (taskEvent?.type === "turn.tasks.updated") {
        assert.deepEqual(taskEvent.payload.tasks, [
          { task: "Inspecting files", status: "inProgress" },
          { task: "Patch UI", status: "pending" },
          { task: "Run checks", status: "completed" },
        ]);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("updates shared turn task lists from Claude TodoWrite json deltas", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 8).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "ship the patch",
        attachments: [],
      });

      emitStreamEvent(harness.query, "sdk-session-todo-delta", "stream-todo-delta-start", {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "tool-todo-delta-1",
          name: "TodoWrite",
          input: {},
        },
      });

      emitStreamEvent(harness.query, "sdk-session-todo-delta", "stream-todo-delta-update", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json:
            '{"todos":[{"content":"Inspect files","status":"pending"},{"content":"Patch UI","activeForm":"Patching UI","status":"in_progress"}]}',
        },
      });

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const taskEvent = runtimeEvents.findLast((event) => event.type === "turn.tasks.updated");
      assert.equal(taskEvent?.type, "turn.tasks.updated");
      if (taskEvent?.type === "turn.tasks.updated") {
        assert.deepEqual(taskEvent.payload.tasks, [
          { task: "Inspect files", status: "pending" },
          { task: "Patching UI", status: "inProgress" },
        ]);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("tracks Claude TaskCreate and TaskUpdate results as a shared task list", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 13).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "build the feature",
        attachments: [],
      });

      emitStreamEvent(harness.query, "sdk-session-task-create", "stream-task-create", {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "tool-task-create-1",
          name: "TaskCreate",
          input: {
            subject: "Inspect files",
            description: "Find the relevant files",
            activeForm: "Inspecting files",
          },
        },
      });

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-task-create",
        uuid: "user-task-create-result",
        parent_tool_use_id: null,
        tool_use_result: {
          task: { id: "task-1", subject: "Inspect files" },
        },
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-task-create-1",
              content: "Task created successfully",
            },
          ],
        },
      } as unknown as SDKMessage);

      emitStreamEvent(harness.query, "sdk-session-task-update", "stream-task-update", {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "tool_use",
          id: "tool-task-update-1",
          name: "TaskUpdate",
          input: {
            task_id: "task-1",
            status: "in_progress",
          },
        },
      });

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-task-update",
        uuid: "user-task-update-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-task-update-1",
              content: JSON.stringify({
                success: true,
                taskId: "task-1",
                updatedFields: ["status"],
              }),
            },
          ],
        },
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const taskEvents = runtimeEvents.filter((event) => event.type === "turn.tasks.updated");
      assert.equal(taskEvents.length, 2);
      assert.deepEqual(taskEvents[0]?.payload.tasks, [
        { task: "Inspect files", status: "pending" },
      ]);
      assert.deepEqual(taskEvents[1]?.payload.tasks, [
        { task: "Inspecting files", status: "inProgress" },
      ]);

      const taskCreateStarted = runtimeEvents.find(
        (event) => event.type === "item.started" && event.itemId === "tool-task-create-1",
      );
      assert.equal(taskCreateStarted?.type, "item.started");
      if (taskCreateStarted?.type === "item.started") {
        assert.equal(taskCreateStarted.payload.itemType, "plan");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("shows accepted synara_update_plan calls as the shared turn plan", () => {
    const harness = makeHarness();
    const emitPlanCall = (
      toolUseId: string,
      index: number,
      items: ReadonlyArray<{ content: string; status: string }>,
      result: { isError: boolean },
    ) => {
      emitStreamEvent(harness.query, "sdk-session-update-plan", `stream-${toolUseId}`, {
        type: "content_block_start",
        index,
        content_block: {
          type: "tool_use",
          id: toolUseId,
          name: "mcp__synara__synara_update_plan",
          input: { items },
        },
      });
      harness.query.emit({
        type: "user",
        session_id: "sdk-session-update-plan",
        uuid: `user-${toolUseId}`,
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: toolUseId,
              content: result.isError ? "Refused" : "Plan shown",
              ...(result.isError ? { is_error: true } : {}),
            },
          ],
        },
      } as unknown as SDKMessage);
    };
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "turn.tasks.updated" ||
            (event.type === "item.started" && event.itemId === "tool-plan-1"),
        ),
        Stream.take(4),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "fix the bug",
        attachments: [],
      });

      emitPlanCall(
        "tool-plan-1",
        0,
        [
          { content: "Find the cause", status: "in_progress" },
          { content: "Fix it", status: "pending" },
        ],
        { isError: false },
      );
      // The gateway refused this one (say, a retired turn): nothing may show.
      emitPlanCall("tool-plan-2", 1, [{ content: "Refused step", status: "pending" }], {
        isError: true,
      });
      emitPlanCall(
        "tool-plan-3",
        2,
        [
          { content: "Find the cause", status: "completed" },
          { content: "Fix it", status: "in_progress" },
        ],
        { isError: false },
      );
      // The model leaves its last step in_progress; a normal end checks it off.
      emitSuccessResult(harness.query, "sdk-session-update-plan", "result-update-plan", {
        input_tokens: 1,
        output_tokens: 1,
      });

      const events = Array.from(yield* Fiber.join(eventsFiber));
      const started = events.find((event) => event.type === "item.started");
      assert.equal(started?.type === "item.started" ? started.payload.itemType : undefined, "plan");
      const taskEvents = events.filter((event) => event.type === "turn.tasks.updated");
      assert.deepEqual(
        taskEvents.map((event) => event.payload.tasks),
        [
          [
            { task: "Find the cause", status: "inProgress" },
            { task: "Fix it", status: "pending" },
          ],
          [
            { task: "Find the cause", status: "completed" },
            { task: "Fix it", status: "inProgress" },
          ],
          [
            { task: "Find the cause", status: "completed" },
            { task: "Fix it", status: "completed" },
          ],
        ],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("rebuilds Claude tasks from TaskList and refreshes them from TaskGet", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 13).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue the work",
        attachments: [],
      });

      emitStreamEvent(harness.query, "sdk-session-task-list", "stream-task-list", {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "tool-task-list-1",
          name: "TaskList",
          input: {},
        },
      });

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-task-list",
        uuid: "user-task-list-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-task-list-1",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    tasks: [
                      {
                        id: "task-1",
                        subject: "Inspect files",
                        status: "completed",
                        blockedBy: [],
                      },
                      {
                        id: "task-2",
                        subject: "Patch UI",
                        status: "pending",
                        blockedBy: ["task-1"],
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        },
      } as unknown as SDKMessage);

      emitStreamEvent(harness.query, "sdk-session-task-get", "stream-task-get", {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "tool_use",
          id: "tool-task-get-1",
          name: "TaskGet",
          input: { id: "task-2" },
        },
      });

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-task-get",
        uuid: "user-task-get-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-task-get-1",
              content: {
                task: {
                  id: "task-2",
                  subject: "Patch the UI",
                  description: "Render Claude tasks",
                  status: "in_progress",
                  blocks: [],
                  blockedBy: [],
                },
              },
            },
          ],
        },
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const taskEvents = runtimeEvents.filter((event) => event.type === "turn.tasks.updated");
      assert.equal(taskEvents.length, 2);
      assert.deepEqual(taskEvents[0]?.payload.tasks, [
        { task: "Inspect files", status: "completed" },
        { task: "Patch UI", status: "pending" },
      ]);
      assert.deepEqual(taskEvents[1]?.payload.tasks, [
        { task: "Inspect files", status: "completed" },
        { task: "Patch the UI", status: "inProgress" },
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("restores unfinished Claude tasks from the resume cursor on the next turn", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const taskEventFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "turn.tasks.updated"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        resumeCursor: {
          threadId: THREAD_ID,
          trackedTasks: [
            {
              id: "task-1",
              subject: "Inspect files",
              description: "Find the relevant files",
              activeForm: "Inspecting files",
              status: "in_progress",
              owner: null,
              blockedBy: [],
            },
            {
              id: "task-2",
              subject: "Patch UI",
              status: "pending",
              blockedBy: ["task-1"],
            },
          ],
        },
      });

      assert.deepEqual((session.resumeCursor as { trackedTasks?: unknown })?.trackedTasks, [
        {
          id: "task-1",
          subject: "Inspect files",
          description: "Find the relevant files",
          activeForm: "Inspecting files",
          status: "in_progress",
          owner: undefined,
          blockedBy: [],
        },
        {
          id: "task-2",
          subject: "Patch UI",
          description: undefined,
          activeForm: undefined,
          status: "pending",
          owner: undefined,
          blockedBy: ["task-1"],
        },
      ]);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        attachments: [],
      });

      const taskEvents = Array.from(yield* Fiber.join(taskEventFiber));
      assert.deepEqual(taskEvents[0]?.payload.tasks, [
        { task: "Inspecting files", status: "inProgress" },
        { task: "Patch UI", status: "pending" },
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("clears a completed Claude task group before the next turn", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const taskEventFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "turn.tasks.updated"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        resumeCursor: {
          threadId: THREAD_ID,
          trackedTasks: [
            {
              id: "old-task",
              subject: "Old completed work",
              status: "completed",
              blockedBy: [],
            },
          ],
        },
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "start unrelated work",
        attachments: [],
      });
      assert.equal("trackedTasks" in (turn.resumeCursor as Record<string, unknown>), false);

      emitStreamEvent(harness.query, "sdk-session-new-task-group", "stream-new-task-create", {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "tool-new-task-create",
          name: "TaskCreate",
          input: {
            subject: "New work",
            description: "Handle the new request",
          },
        },
      });

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-new-task-group",
        uuid: "user-new-task-create-result",
        parent_tool_use_id: null,
        tool_use_result: {
          task: { id: "new-task", subject: "New work" },
        },
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-new-task-create",
              content: "Task created successfully",
            },
          ],
        },
      } as unknown as SDKMessage);

      const taskEvents = Array.from(yield* Fiber.join(taskEventFiber));
      assert.deepEqual(taskEvents[0]?.payload.tasks, [{ task: "New work", status: "pending" }]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("emits thread token usage updates from Claude task progress", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 6).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "task-usage-1",
        description: "Thinking through the patch",
        summary: "Code reviewer checked the migration edge cases.",
        usage: {
          total_tokens: 321,
          tool_uses: 2,
          duration_ms: 654,
        },
        session_id: "sdk-session-task-usage",
        uuid: "task-usage-progress-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const usageEvent = runtimeEvents.find((event) => event.type === "thread.token-usage.updated");
      const progressEvent = runtimeEvents.find((event) => event.type === "task.progress");
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload, {
          usage: {
            usedTokens: 321,
            lastUsedTokens: 321,
            maxTokens: 1_000_000,
            toolUses: 2,
            durationMs: 654,
          },
        });
      }
      assert.equal(progressEvent?.type, "task.progress");
      if (progressEvent?.type === "task.progress") {
        assert.equal(
          progressEvent.payload.summary,
          "Code reviewer checked the migration edge cases.",
        );
      }
      if (usageEvent && progressEvent) {
        assert.notStrictEqual(usageEvent.eventId, progressEvent.eventId);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("emits Claude context window on result completion usage snapshots", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 7).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1234,
        duration_api_ms: 1200,
        num_turns: 1,
        result: "done",
        stop_reason: "end_turn",
        session_id: "sdk-session-result-usage",
        usage: {
          input_tokens: 4,
          cache_creation_input_tokens: 2715,
          cache_read_input_tokens: 21144,
          output_tokens: 679,
        },
        modelUsage: {
          "claude-opus-4-6": {
            contextWindow: 200000,
            maxOutputTokens: 64000,
          },
        },
      } as unknown as SDKMessage);
      harness.query.finish();

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const usageEvent = runtimeEvents.find((event) => event.type === "thread.token-usage.updated");
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload, {
          usage: {
            tokenAccountingVersion: 1,
            usedTokens: 24542,
            lastUsedTokens: 24542,
            inputTokens: 23863,
            outputTokens: 679,
            maxTokens: 1_000_000,
            totalProcessedTokens: 24542,
          },
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("clamps oversized Claude usage to the reported context window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 7).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
      });

      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1234,
        duration_api_ms: 1200,
        num_turns: 1,
        result: "done",
        stop_reason: "end_turn",
        session_id: "sdk-session-result-usage-clamped",
        usage: {
          total_tokens: 535000,
        },
        modelUsage: {
          "claude-opus-4-6": {
            contextWindow: 200000,
            maxOutputTokens: 64000,
          },
        },
      } as unknown as SDKMessage);
      harness.query.finish();

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const usageEvent = runtimeEvents.find((event) => event.type === "thread.token-usage.updated");
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload, {
          usage: {
            tokenAccountingVersion: 1,
            usedTokens: 200000,
            lastUsedTokens: 200000,
            totalProcessedTokens: 535000,
            maxTokens: 200000,
          },
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "preserves oversized Claude result totals after task progress snapshots are recorded",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 9).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );

        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
          modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
        });

        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "hello",
          attachments: [],
        });

        harness.query.emit({
          type: "system",
          subtype: "task_progress",
          task_id: "task-usage-clamped",
          description: "Thinking through the patch",
          usage: {
            total_tokens: 190000,
          },
          session_id: "sdk-session-task-usage-clamped",
          uuid: "task-usage-progress-clamped",
        } as unknown as SDKMessage);

        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          duration_ms: 1234,
          duration_api_ms: 1200,
          num_turns: 1,
          result: "done",
          stop_reason: "end_turn",
          session_id: "sdk-session-result-usage-clamped-after-progress",
          usage: {
            total_tokens: 535000,
          },
          modelUsage: {
            "claude-opus-4-6": {
              contextWindow: 200000,
              maxOutputTokens: 64000,
            },
          },
        } as unknown as SDKMessage);
        harness.query.finish();

        const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
        const usageEvents = runtimeEvents.filter(
          (event) => event.type === "thread.token-usage.updated",
        );
        const finalUsageEvent = usageEvents.at(-1);
        assert.equal(finalUsageEvent?.type, "thread.token-usage.updated");
        if (finalUsageEvent?.type === "thread.token-usage.updated") {
          assert.deepEqual(finalUsageEvent.payload, {
            usage: {
              tokenAccountingVersion: 1,
              usedTokens: 190000,
              lastUsedTokens: 190000,
              totalProcessedTokens: 535000,
              maxTokens: 200000,
            },
          });
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect(
    "emits completion only after turn result when assistant frames arrive before deltas",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 8).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });

        const turn = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "hello",
          attachments: [],
        });

        harness.query.emit({
          type: "assistant",
          session_id: "sdk-session-early-assistant",
          uuid: "assistant-early",
          parent_tool_use_id: null,
          message: {
            id: "assistant-message-early",
            content: [
              { type: "tool_use", id: "tool-early", name: "Read", input: { path: "a.ts" } },
            ],
          },
        } as unknown as SDKMessage);

        emitStreamEvent(harness.query, "sdk-session-early-assistant", "stream-early", {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "Late text",
          },
        });

        emitSuccessResult(harness.query, "sdk-session-early-assistant", "result-early");

        const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
        assert.deepEqual(
          runtimeEvents.map((event) => event.type),
          [
            "session.started",
            "session.configured",
            "session.state.changed",
            "turn.started",
            "thread.started",
            "content.delta",
            "item.completed",
            "turn.completed",
          ],
        );

        const deltaIndex = runtimeEvents.findIndex((event) => event.type === "content.delta");
        const completedIndex = runtimeEvents.findIndex((event) => event.type === "item.completed");
        assert.equal(deltaIndex >= 0 && completedIndex >= 0 && deltaIndex < completedIndex, true);

        const deltaEvent = runtimeEvents[deltaIndex];
        assert.equal(deltaEvent?.type, "content.delta");
        if (deltaEvent?.type === "content.delta") {
          assert.equal(deltaEvent.payload.delta, "Late text");
          assert.equal(String(deltaEvent.turnId), String(turn.turnId));
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("creates a fresh assistant message when Claude reuses a text block index", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 9).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      emitStreamEvent(harness.query, "sdk-session-reused-text-index", "stream-reused-start-1", {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "text",
          text: "",
        },
      });

      emitStreamEvent(harness.query, "sdk-session-reused-text-index", "stream-reused-delta-1", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: "First",
        },
      });

      emitStreamEvent(harness.query, "sdk-session-reused-text-index", "stream-reused-stop-1", {
        type: "content_block_stop",
        index: 0,
      });

      emitStreamEvent(harness.query, "sdk-session-reused-text-index", "stream-reused-start-2", {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "text",
          text: "",
        },
      });

      emitStreamEvent(harness.query, "sdk-session-reused-text-index", "stream-reused-delta-2", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: "Second",
        },
      });

      emitStreamEvent(harness.query, "sdk-session-reused-text-index", "stream-reused-stop-2", {
        type: "content_block_stop",
        index: 0,
      });

      emitSuccessResult(harness.query, "sdk-session-reused-text-index", "result-reused-text-index");

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.completed",
          "content.delta",
          "item.completed",
        ],
      );

      const assistantDeltas = runtimeEvents.filter(
        (event) => event.type === "content.delta" && event.payload.streamKind === "assistant_text",
      );
      assert.equal(assistantDeltas.length, 2);
      if (assistantDeltas.length !== 2) {
        return;
      }
      const [firstAssistantDelta, secondAssistantDelta] = assistantDeltas;
      assert.equal(firstAssistantDelta?.type, "content.delta");
      assert.equal(secondAssistantDelta?.type, "content.delta");
      if (
        firstAssistantDelta?.type !== "content.delta" ||
        secondAssistantDelta?.type !== "content.delta"
      ) {
        return;
      }
      assert.equal(firstAssistantDelta.payload.delta, "First");
      assert.equal(secondAssistantDelta.payload.delta, "Second");
      assert.notEqual(firstAssistantDelta.itemId, secondAssistantDelta.itemId);

      const assistantCompletions = runtimeEvents.filter(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "assistant_message",
      );
      assert.equal(assistantCompletions.length, 2);
      assert.equal(String(assistantCompletions[0]?.itemId), String(firstAssistantDelta.itemId));
      assert.equal(String(assistantCompletions[1]?.itemId), String(secondAssistantDelta.itemId));
      assert.notEqual(
        String(assistantCompletions[0]?.itemId),
        String(assistantCompletions[1]?.itemId),
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("falls back to assistant payload text when stream deltas are absent", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 8).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-fallback-text",
        uuid: "assistant-fallback",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-fallback",
          content: [{ type: "text", text: "Fallback hello" }],
        },
      } as unknown as SDKMessage);

      emitSuccessResult(harness.query, "sdk-session-fallback-text", "result-fallback");

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.completed",
          "turn.completed",
        ],
      );

      const deltaEvent = runtimeEvents.find((event) => event.type === "content.delta");
      assert.equal(deltaEvent?.type, "content.delta");
      if (deltaEvent?.type === "content.delta") {
        assert.equal(deltaEvent.payload.delta, "Fallback hello");
        assert.equal(String(deltaEvent.turnId), String(turn.turnId));
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("does not fabricate provider thread ids before first SDK session_id", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 5).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      assert.equal(session.threadId, THREAD_ID);

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });
      assert.equal(turn.threadId, THREAD_ID);

      emitStreamEvent(harness.query, "sdk-thread-real", "stream-thread-real", {
        type: "message_start",
        message: {
          id: "msg-thread-real",
        },
      });

      emitSuccessResult(harness.query, "sdk-thread-real", "result-thread-real");

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
        ],
      );

      const sessionStarted = runtimeEvents[0];
      assert.equal(sessionStarted?.type, "session.started");
      if (sessionStarted?.type === "session.started") {
        assert.equal(sessionStarted.threadId, THREAD_ID);
      }

      const threadStarted = runtimeEvents[4];
      assert.equal(threadStarted?.type, "thread.started");
      if (threadStarted?.type === "thread.started") {
        assert.equal(threadStarted.threadId, THREAD_ID);
        assert.deepEqual(threadStarted.payload, {
          providerThreadId: "sdk-thread-real",
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps Auto reviewer-gated after accepting one request for the session", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "auto",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "approve this",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      emitStreamEvent(harness.query, "sdk-session-approval-1", "stream-approval-thread", {
        type: "message_start",
        message: {
          id: "msg-approval-thread",
        },
      });

      const threadStarted = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(threadStarted._tag, "Some");
      if (threadStarted._tag !== "Some" || threadStarted.value.type !== "thread.started") {
        return;
      }

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const permissionPromise = canUseTool(
        "Bash",
        { command: "pwd" },
        {
          signal: new AbortController().signal,
          suggestions: [
            {
              type: "setMode",
              mode: "default",
              destination: "session",
            },
          ],
          toolUseID: "tool-use-1",
          requestId: "request-tool-use-1",
        },
      );

      const requested = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requested._tag, "Some");
      if (requested._tag !== "Some") {
        return;
      }
      assert.equal(requested.value.type, "request.opened");
      if (requested.value.type !== "request.opened") {
        return;
      }
      assert.deepEqual(requested.value.providerRefs, {
        providerItemId: ProviderItemId.makeUnsafe("tool-use-1"),
      });
      assert.deepEqual(requested.value.payload.args, {
        toolName: "Bash",
        input: { command: "pwd" },
        sessionApprovalAvailable: true,
        toolUseId: "tool-use-1",
      });
      const runtimeRequestId = requested.value.requestId;
      assert.equal(typeof runtimeRequestId, "string");
      if (runtimeRequestId === undefined) {
        return;
      }

      yield* adapter.respondToRequest(
        session.threadId,
        ApprovalRequestId.makeUnsafe(runtimeRequestId),
        "acceptForSession",
      );

      const resolved = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolved._tag, "Some");
      if (resolved._tag !== "Some") {
        return;
      }
      assert.equal(resolved.value.type, "request.resolved");
      if (resolved.value.type !== "request.resolved") {
        return;
      }
      assert.equal(resolved.value.requestId, requested.value.requestId);
      assert.equal(resolved.value.payload.decision, "acceptForSession");
      assert.deepEqual(resolved.value.providerRefs, {
        providerItemId: ProviderItemId.makeUnsafe("tool-use-1"),
      });

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      const allowedPermissionResult = permissionResult as {
        readonly behavior?: string;
        readonly updatedPermissions?: unknown;
      } | null;
      assert.equal(allowedPermissionResult?.behavior, "allow");
      assert.deepEqual(allowedPermissionResult?.updatedPermissions, [
        {
          type: "setMode",
          mode: "default",
          destination: "session",
        },
      ]);

      const secondPermissionPromise = canUseTool(
        "Bash",
        { command: "git status" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-use-2",
          requestId: "request-tool-use-2",
        },
      );
      const secondRequested = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(secondRequested._tag, "Some");
      if (secondRequested._tag !== "Some" || secondRequested.value.type !== "request.opened") {
        return;
      }
      assert.equal(secondRequested.value.payload.detail, "Bash: git status");
      const secondRuntimeRequestId = secondRequested.value.requestId;
      if (secondRuntimeRequestId === undefined) {
        return;
      }
      yield* adapter.respondToRequest(
        session.threadId,
        ApprovalRequestId.makeUnsafe(secondRuntimeRequestId),
        "decline",
      );
      yield* Stream.runHead(adapter.streamEvents);
      const secondPermissionResult = yield* Effect.promise(() => secondPermissionPromise);
      assert.equal((secondPermissionResult as PermissionResult).behavior, "deny");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each(["mcp__docs__search", "image_edit"])(
    "keeps later command prompts supervised after always allowing %s for the session",
    (toolName) => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "approval-required",
        });

        yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

        const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
        assert.equal(typeof canUseTool, "function");
        if (!canUseTool) {
          return;
        }

        const toolSuggestions: PermissionUpdate[] = [
          {
            type: "addRules",
            rules: [{ toolName }],
            behavior: "allow",
            destination: "session",
          },
        ];
        const toolPermissionPromise = canUseTool(
          toolName,
          { query: "release notes" },
          {
            signal: new AbortController().signal,
            suggestions: toolSuggestions,
            toolUseID: "tool-use-mcp-1",
            requestId: "request-tool-use-mcp-1",
          },
        );
        const toolRequested = yield* Stream.runHead(adapter.streamEvents);
        if (toolRequested._tag !== "Some" || toolRequested.value.type !== "request.opened") {
          assert.fail("expected the MCP tool approval to open");
          return;
        }
        assert.equal(toolRequested.value.payload.requestType, "tool_approval");

        yield* adapter.respondToRequest(
          session.threadId,
          ApprovalRequestId.makeUnsafe(String(toolRequested.value.requestId)),
          "acceptForSession",
        );
        yield* Stream.runHead(adapter.streamEvents);
        const toolPermissionResult = (yield* Effect.promise(
          () => toolPermissionPromise,
        )) as PermissionResult & { readonly updatedPermissions?: unknown };
        assert.equal(toolPermissionResult.behavior, "allow");
        assert.deepEqual(toolPermissionResult.updatedPermissions, toolSuggestions);

        const bashPermissionPromise = canUseTool(
          "Bash",
          { command: "rm -rf build" },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-use-bash-1",
            requestId: "request-tool-use-bash-1",
          },
        );
        // Before the fix the tool grant auto-allowed this call without a prompt.
        const bashRequested = yield* Effect.raceFirst(
          Stream.runHead(adapter.streamEvents),
          Effect.promise(() => bashPermissionPromise).pipe(
            Effect.flatMap(() =>
              Effect.sync(() => assert.fail("Bash ran without an approval prompt")),
            ),
          ),
        );
        if (bashRequested._tag !== "Some" || bashRequested.value.type !== "request.opened") {
          assert.fail("expected the Bash command to still require approval");
          return;
        }
        assert.equal(bashRequested.value.payload.requestType, "command_execution_approval");

        yield* adapter.respondToRequest(
          session.threadId,
          ApprovalRequestId.makeUnsafe(String(bashRequested.value.requestId)),
          "decline",
        );
        yield* Stream.runHead(adapter.streamEvents);
        const bashPermissionResult = yield* Effect.promise(() => bashPermissionPromise);
        assert.equal((bashPermissionResult as PermissionResult).behavior, "deny");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("always allows later requests after a command is allowed for the session", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const firstPermissionPromise = canUseTool(
        "Bash",
        { command: "pwd" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-use-bash-1",
          requestId: "request-tool-use-bash-1",
        },
      );
      const firstRequested = yield* Stream.runHead(adapter.streamEvents);
      if (firstRequested._tag !== "Some" || firstRequested.value.type !== "request.opened") {
        assert.fail("expected the first Bash command to require approval");
        return;
      }

      yield* adapter.respondToRequest(
        session.threadId,
        ApprovalRequestId.makeUnsafe(String(firstRequested.value.requestId)),
        "acceptForSession",
      );
      yield* Stream.runHead(adapter.streamEvents);
      const firstPermissionResult = yield* Effect.promise(() => firstPermissionPromise);
      assert.equal((firstPermissionResult as PermissionResult).behavior, "allow");

      const secondPermissionResult = yield* Effect.promise(() =>
        canUseTool(
          "Edit",
          { file_path: "src/index.ts", old_string: "a", new_string: "b" },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-use-edit-1",
            requestId: "request-tool-use-edit-1",
          },
        ),
      );
      assert.equal((secondPermissionResult as PermissionResult).behavior, "allow");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("registers shared Claude subagent definitions with the SDK query options", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.isDefined(createInput?.options.agents);
      assert.deepEqual(Object.keys(createInput?.options.agents ?? {}).toSorted(), [
        "build",
        "explore",
        "plan",
        "review",
        "worker-high",
        "worker-low",
        "worker-medium",
        "worker-xhigh",
      ]);

      // Worker tiers carry only an effort override (model inherits so the Agent
      // tool's `model` input composes), and the system prompt teaches the model
      // to pick them per task complexity.
      const workerHigh = createInput?.options.agents?.["worker-high"];
      assert.equal(workerHigh?.effort, "high");
      assert.equal(workerHigh?.model, undefined);
      const systemPrompt = createInput?.options.systemPrompt;
      const append =
        systemPrompt &&
        !Array.isArray(systemPrompt) &&
        typeof systemPrompt === "object" &&
        systemPrompt.type === "preset"
          ? systemPrompt.append
          : undefined;
      assert.include(append ?? "", "worker-xhigh");
      assert.include(append ?? "", "`model` parameter");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "rewrites inline Claude subagent mentions into explicit Agent-tool instructions",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });

        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input:
            "Compare the migration and @review(check regressions) then @explore(find related files)",
          attachments: [],
        });

        const createInput = harness.getLastCreateQueryInput();
        const promptText = yield* Effect.promise(() => readFirstPromptText(createInput));
        assert.isDefined(promptText);
        assert.include(promptText ?? "", 'Use the "review" agent for this task:');
        assert.include(promptText ?? "", "check regressions");
        assert.include(promptText ?? "", 'Use the "explore" agent for this task:');
        assert.include(promptText ?? "", "Original user prompt:");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("keeps credential values out of the tool approval detail", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const permissionPromise = canUseTool(
        "mcp__github__create_issue",
        { repo: "synara", apiKey: "ghp_live_secret" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-use-secret-1",
          requestId: "request-tool-use-secret-1",
        },
      );
      const requested = yield* Stream.runHead(adapter.streamEvents);
      if (requested._tag !== "Some" || requested.value.type !== "request.opened") {
        assert.fail("expected the tool approval to open");
        return;
      }
      assert.equal(
        requested.value.payload.detail,
        'mcp__github__create_issue: {"repo":"synara","apiKey":"[redacted]"}',
      );

      yield* adapter.respondToRequest(
        session.threadId,
        ApprovalRequestId.makeUnsafe(String(requested.value.requestId)),
        "decline",
      );
      yield* Stream.runHead(adapter.streamEvents);
      yield* Effect.promise(() => permissionPromise);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "lets active approval-required Computer tools reach the authoritative gateway gate",
    () => {
      const gateway = makeGatewayCredentialsHarness();
      const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "approval-required",
          enableComputerControl: true,
        });

        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "Click the target",
          attachments: [],
        });

        const canUseTool = harness.createInputs[0]?.options.canUseTool;
        assert.equal(typeof canUseTool, "function");
        if (!canUseTool) {
          return;
        }

        const result = yield* Effect.promise(() =>
          canUseTool(
            "mcp__synara__computer_click",
            { x: 12, y: 34 },
            {
              signal: new AbortController().signal,
              toolUseID: "tool-use-computer-click",
              requestId: "request-computer-click",
            },
          ),
        );

        assert.deepEqual(result, {
          behavior: "allow",
          updatedInput: { x: 12, y: 34 },
        });
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("classifies generic and MCP tool approvals as canonical tool approvals", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const requestTypeFor = (toolName: string, input: Record<string, unknown>) =>
        Effect.gen(function* () {
          const permissionPromise = canUseTool(toolName, input, {
            signal: new AbortController().signal,
            toolUseID: `tool-use-${toolName}`,
            requestId: `request-${toolName}`,
          });
          const requested = yield* Stream.runHead(adapter.streamEvents);
          assert.equal(requested._tag, "Some");
          if (requested._tag !== "Some" || requested.value.type !== "request.opened") {
            return undefined;
          }
          const opened = requested.value;
          yield* adapter.respondToRequest(
            session.threadId,
            ApprovalRequestId.makeUnsafe(String(opened.requestId)),
            "accept",
          );
          yield* Stream.runHead(adapter.streamEvents);
          yield* Effect.promise(() => permissionPromise);
          return opened;
        });

      // MCP tools are the case that regressed: they classify as `mcp_tool_call`
      // item-wise, and the approval must still carry the canonical request type.
      const mcpOpened = yield* requestTypeFor("mcp__synara__computer_launch_app", {
        app: "kcalc",
      });
      assert.equal(mcpOpened?.payload.requestType, "tool_approval");
      assert.deepEqual(mcpOpened?.payload.args as Record<string, unknown> | undefined, {
        toolName: "mcp__synara__computer_launch_app",
        input: { app: "kcalc" },
        sessionApprovalAvailable: false,
        toolUseId: "tool-use-mcp__synara__computer_launch_app",
      });

      const genericOpened = yield* requestTypeFor("WebFetch", { url: "https://example.com" });
      assert.equal(genericOpened?.payload.requestType, "tool_approval");

      const bashOpened = yield* requestTypeFor("Bash", { command: "ls" });
      assert.equal(bashOpened?.payload.requestType, "command_execution_approval");

      const editOpened = yield* requestTypeFor("Edit", { file_path: "/tmp/a.ts" });
      assert.equal(editOpened?.payload.requestType, "file_change_approval");

      const readOpened = yield* requestTypeFor("Read", { file_path: "/tmp/a.ts" });
      assert.equal(readOpened?.payload.requestType, "file_read_approval");

      const grepOpened = yield* requestTypeFor("Grep", { pattern: "foo", path: "src" });
      assert.equal(grepOpened?.payload.requestType, "file_read_approval");

      const agentOpened = yield* requestTypeFor("Agent", {});
      assert.equal(agentOpened?.payload.requestType, "tool_approval");
      assert.equal(
        (agentOpened?.payload.args as Record<string, unknown>).sessionApprovalAvailable,
        false,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("passes Claude resume ids without pinning a stale assistant checkpoint", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: RESUME_THREAD_ID,
        provider: "claudeAgent",
        resumeCursor: {
          threadId: "resume-thread-1",
          resume: "550e8400-e29b-41d4-a716-446655440000",
          resumeSessionAt: "assistant-99",
          turnCount: 3,
        },
        runtimeMode: "full-access",
      });

      assert.equal(session.threadId, RESUME_THREAD_ID);
      assert.deepEqual(session.resumeCursor, {
        threadId: RESUME_THREAD_ID,
        resume: "550e8400-e29b-41d4-a716-446655440000",
        resumeSessionAt: "assistant-99",
        turnCount: 3,
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.resume, "550e8400-e29b-41d4-a716-446655440000");
      assert.equal(createInput?.options.sessionId, undefined);
      assert.equal(createInput?.options.resumeSessionAt, undefined);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("preserves durable resume ids across Claude resume hooks", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const durableSessionId = "550e8400-e29b-41d4-a716-446655440000";
      const transientHookSessionId = "7368d0c7-40a3-4d8a-bcc1-ac80c49f2719";

      const threadStartedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "thread.started",
      ).pipe(Stream.runHead, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: RESUME_THREAD_ID,
        provider: "claudeAgent",
        resumeCursor: {
          threadId: RESUME_THREAD_ID,
          resume: durableSessionId,
          resumeSessionAt: "assistant-99",
          turnCount: 3,
        },
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        attachments: [],
      });

      harness.query.emit({
        type: "system",
        subtype: "hook_started",
        hook_id: "resume-hook-1",
        hook_name: "SessionStart:resume",
        hook_event: "SessionStart",
        session_id: transientHookSessionId,
        uuid: "resume-hook-started",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "hook_response",
        hook_id: "resume-hook-1",
        hook_name: "SessionStart:resume",
        hook_event: "SessionStart",
        output: "",
        stdout: "",
        stderr: "",
        outcome: "success",
        session_id: transientHookSessionId,
        uuid: "resume-hook-response",
      } as unknown as SDKMessage);

      emitStreamEvent(harness.query, durableSessionId, "resume-stream-durable", {
        type: "message_start",
        message: {
          id: "msg-resume-durable",
        },
      });

      const threadStarted = yield* Fiber.join(threadStartedFiber);
      assert.equal(threadStarted._tag, "Some");
      if (threadStarted._tag === "Some" && threadStarted.value.type === "thread.started") {
        const rawPayload =
          threadStarted.value.raw?.payload &&
          typeof threadStarted.value.raw.payload === "object" &&
          "session_id" in threadStarted.value.raw.payload
            ? threadStarted.value.raw.payload.session_id
            : undefined;
        assert.equal(threadStarted.value.payload?.providerThreadId ?? rawPayload, durableSessionId);
      }

      const activeSessions = yield* adapter.listSessions();
      const resumeCursor = activeSessions[0]?.resumeCursor as
        | {
            readonly resume?: string;
          }
        | undefined;
      assert.equal(resumeCursor?.resume, durableSessionId);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("restarts unused Claude sessions fresh before native history exists", () => {
    const harness = makeMultiQueryHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const startInput = {
        threadId: THREAD_ID,
        provider: "claudeAgent" as const,
        runtimeMode: "full-access" as const,
      };
      const session = yield* adapter.startSession(startInput);
      const createInput = harness.createInputs[0];
      const sessionResumeCursor = session.resumeCursor as {
        threadId?: string;
        resume?: string;
        turnCount?: number;
      };
      assert.equal(sessionResumeCursor.threadId, THREAD_ID);
      assert.equal(sessionResumeCursor.resume, undefined);
      assert.equal(sessionResumeCursor.turnCount, 0);
      assert.match(
        createInput?.options.sessionId ?? "",
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      assert.equal(createInput?.options.resume, undefined);

      const restartInput = {
        ...startInput,
        enableComputerControl: true,
        resumeCursor: session.resumeCursor,
      };
      const restarted = yield* adapter.startSession(restartInput);
      assert.equal(harness.queries[0]?.closeCalls, 1);
      assert.equal(harness.createInputs[1]?.options.resume, undefined);
      const nativeSessionId = harness.createInputs[1]?.options.sessionId;
      assert.ok(nativeSessionId);
      assert.notEqual(nativeSessionId, createInput?.options.sessionId);
      assert.equal(adapter.didResumeSession?.(restartInput, restarted), false);

      const completed = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "continue", attachments: [] });
      const query = harness.queries[1]!;
      emitAssistantUsage(query, nativeSessionId, "assistant-confirmed", "Hello", {});
      emitSuccessResult(query, nativeSessionId, "result-confirmed", {});
      yield* Fiber.join(completed);

      const confirmed = (yield* adapter.listSessions())[0]!;
      assert.equal((confirmed.resumeCursor as { resume: string }).resume, nativeSessionId);
      const resumeInput = { ...restartInput, resumeCursor: confirmed.resumeCursor };
      const resumed = yield* adapter.startSession(resumeInput);
      assert.equal(harness.createInputs[2]?.options.resume, nativeSessionId);
      assert.equal(harness.createInputs[2]?.options.sessionId, undefined);
      assert.equal(adapter.didResumeSession?.(resumeInput, resumed), true);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("reports Claude rollback as restart-owned instead of mutating only local turns", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const firstTurn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "first",
        attachments: [],
      });

      const firstCompletedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      emitSuccessResult(harness.query, "sdk-session-rollback", "result-first");

      const firstCompleted = yield* Fiber.join(firstCompletedFiber);
      assert.equal(firstCompleted._tag, "Some");
      if (firstCompleted._tag === "Some" && firstCompleted.value.type === "turn.completed") {
        assert.equal(String(firstCompleted.value.turnId), String(firstTurn.turnId));
      }

      const secondTurn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "second",
        attachments: [],
      });

      const secondCompletedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      emitSuccessResult(harness.query, "sdk-session-rollback", "result-second");

      const secondCompleted = yield* Fiber.join(secondCompletedFiber);
      assert.equal(secondCompleted._tag, "Some");
      if (secondCompleted._tag === "Some" && secondCompleted.value.type === "turn.completed") {
        assert.equal(String(secondCompleted.value.turnId), String(secondTurn.turnId));
      }

      const threadBeforeRollback = yield* adapter.readThread(session.threadId);
      assert.equal(threadBeforeRollback.turns.length, 2);

      const rolledBack = yield* Effect.exit(adapter.rollbackThread(session.threadId, 1));
      assert.ok(Exit.isFailure(rolledBack));

      const threadAfterRollback = yield* adapter.readThread(session.threadId);
      assert.equal(threadAfterRollback.turns.length, 2);
      assert.equal(threadAfterRollback.turns[0]?.id, firstTurn.turnId);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps turn ids but retains no SDK message bodies across many turns", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const runTurn = (input: string, suffix: string) =>
        Effect.gen(function* () {
          const turn = yield* adapter.sendTurn({
            threadId: session.threadId,
            input,
            attachments: [],
          });
          const completedFiber = yield* Stream.filter(
            adapter.streamEvents,
            (event) => event.type === "turn.completed",
          ).pipe(Stream.runHead, Effect.forkChild);
          harness.query.emit({
            type: "assistant",
            session_id: "sdk-session-retained-items",
            uuid: `assistant-${suffix}`,
            parent_tool_use_id: null,
            message: {
              id: `assistant-message-${suffix}`,
              content: [{ type: "text", text: "x".repeat(64 * 1024) }],
            },
          } as unknown as SDKMessage);
          emitSuccessResult(harness.query, "sdk-session-retained-items", `result-${suffix}`);
          const completed = yield* Fiber.join(completedFiber);
          assert.equal(completed._tag, "Some");
          return turn;
        });

      const turnIds: string[] = [];
      for (let index = 0; index < 12; index += 1) {
        const turn = yield* runTurn(`turn ${index}`, String(index));
        turnIds.push(String(turn.turnId));
      }

      // Each turn carried a 64 KiB assistant message; none of it may stay resident.
      const snapshot = yield* adapter.readThread(session.threadId);
      assert.deepEqual(
        snapshot.turns.map((turn) => String(turn.id)),
        turnIds,
      );
      assert.isTrue(snapshot.turns.every((turn) => turn.items.length === 0));
      assert.isBelow(JSON.stringify(snapshot).length, 4096);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("rejects unsupported live model switches before changing an Auto session", () => {
    const query = new FakeClaudeQuery();
    (
      query as unknown as {
        supportedModels: () => Promise<
          Array<{ value: string; displayName: string; supportsAutoMode: boolean }>
        >;
      }
    ).supportedModels = async () => [
      {
        value: "claude-opus-4-6",
        displayName: "Claude Opus 4.6",
        supportsAutoMode: true,
      },
      {
        value: "claude-haiku-4-5",
        displayName: "Claude Haiku 4.5",
        supportsAutoMode: false,
      },
      {
        value: "claude-fable-5",
        displayName: "Claude Fable 5",
        supportsAutoMode: true,
      },
    ];
    const layer = makeClaudeAdapterLive({ createQuery: () => query }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "auto",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
        },
      });

      const unsupportedSwitch = yield* Effect.exit(
        adapter.sendTurn({
          threadId: session.threadId,
          input: "switch to Haiku",
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-haiku-4-5",
          },
          attachments: [],
        }),
      );

      assert.ok(Exit.isFailure(unsupportedSwitch));
      assert.deepEqual(query.setModelCalls, []);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "switch to Fable",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-fable-5",
        },
        attachments: [],
      });
      assert.deepEqual(query.setModelCalls, ["claude-fable-5"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("matches a supported context-window qualifier during an Auto model switch", () => {
    const { query, layer } = makeClaudeModelCatalogHarness([
      {
        value: "claude-sonnet-5",
        displayName: "Claude Sonnet 5",
        description: "Claude Sonnet 5",
        supportsAutoMode: true,
      },
      {
        value: "opus[1m]",
        resolvedModel: "claude-opus-5[1m]",
        displayName: "Claude Opus 5 (1M context)",
        description: "Claude Opus 5",
        supportsAutoMode: true,
      },
    ]);

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "auto",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-sonnet-5",
        },
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "switch to Opus",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-5",
        },
        attachments: [],
      });

      assert.deepEqual(query.setModelCalls, ["claude-opus-5"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("rejects retirement while a send is awaiting model controls", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        modelSelection: { provider: "claudeAgent", model: "claude-fable-5-1" },
      });
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      vi.spyOn(harness.query, "setModel").mockImplementationOnce(() =>
        Effect.runPromise(
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
        ),
      );
      const sending = yield* adapter
        .sendTurn({
          threadId: THREAD_ID,
          input: "continue",
          attachments: [],
          modelSelection: { provider: "claudeAgent", model: "claude-opus-4-8" },
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      const replacement = yield* adapter.prepareSessionReplacement!({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
      }).pipe(Effect.result);
      assert.equal(replacement._tag, "Failure");
      assert.equal(harness.query.closeCalls, 0);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(sending);
      const steered = yield* adapter
        .steerTurn({
          threadId: THREAD_ID,
          input: "must not steer",
          attachments: [],
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-opus-4-8",
            options: { autoCompactWindow: "200k" },
          },
        })
        .pipe(Effect.result);
      assert.equal(steered._tag, "Failure");
      assert.deepEqual(harness.query.applyFlagSettingsCalls, []);
      assert.equal(harness.query.closeCalls, 0);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("uses the same blank/legacy override normalization at spawn and dispatch", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-fable-5-1",
          options: { autoCompactWindow: "", contextWindow: "200k" },
        },
      });
      assert.equal(
        autoCompactWindowFromOptions(harness.getLastCreateQueryInput()?.options),
        200_000,
      );
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "same setting",
        attachments: [],
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-fable-5-1",
          options: { autoCompactWindow: "200k" },
        },
      });
      assert.deepEqual(harness.query.applyFlagSettingsCalls, []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const [previous, next] of [
    [undefined, "200k"],
    ["200k", undefined],
  ] as const) {
    it.effect(`rejects direct auto-compact changes ${previous} -> ${next} before mutation`, () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-fable-5-1",
            ...(previous ? { options: { autoCompactWindow: previous } } : {}),
          },
        });
        const result = yield* adapter
          .sendTurn({
            threadId: THREAD_ID,
            input: "must not send",
            attachments: [],
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-opus-4-8",
              ...(next ? { options: { autoCompactWindow: next } } : {}),
            },
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        assert.deepEqual(harness.query.setModelCalls, []);
        assert.deepEqual(harness.query.applyFlagSettingsCalls, []);
        assert.equal(harness.query.closeCalls, 0);
        assert.isUndefined((yield* adapter.listSessions())[0]?.activeTurnId);
        // The original profile remains usable after the rejected request.
        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "continue",
          attachments: [],
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-fable-5-1",
            ...(previous ? { options: { autoCompactWindow: previous } } : {}),
          },
        });
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect("follows the model's native window across an unpinned live switch", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const configuredEventsFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "session.configured",
      ).pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
        },
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "switch to Fable 1M",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-fable-5-1[1m]",
        },
        attachments: [],
      });

      // Neither model is pinned, so no flag setting is sent, but the effective
      // budget still changes with the model and must be re-announced.
      assert.deepEqual(harness.query.setModelCalls, ["claude-fable-5-1[1m]"]);
      assert.deepEqual(harness.query.applyFlagSettingsCalls, []);
      const configuredEvents = Array.from(yield* Fiber.join(configuredEventsFiber));
      const switchedEvent = configuredEvents[1];
      assert.equal(switchedEvent?.type, "session.configured");
      if (switchedEvent?.type === "session.configured") {
        assert.deepEqual(switchedEvent.payload.config, {
          autoCompactWindow: null,
          model: "claude-fable-5-1[1m]",
          apiModelId: "claude-fable-5-1[1m]",
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("updates the thinking toggle live instead of restarting the session", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-haiku-4-5",
          options: { thinking: false },
        },
      });
      const settings = harness.getLastCreateQueryInput()?.options.settings;
      assert.ok(settings && typeof settings === "object");
      assert.equal((settings as { alwaysThinkingEnabled?: boolean }).alwaysThinkingEnabled, false);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-haiku-4-5",
          options: { thinking: true },
        },
        attachments: [],
      });
      assert.deepEqual(harness.query.applyFlagSettingsCalls, [{ alwaysThinkingEnabled: true }]);

      // The same toggle value on the next turn stays quiet.
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-haiku-4-5",
          options: { thinking: true },
        },
        attachments: [],
      });
      assert.deepEqual(harness.query.applyFlagSettingsCalls, [{ alwaysThinkingEnabled: true }]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("applies effort, fast mode, and ultracode live instead of restarting", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-8",
          options: { effort: "high" },
        },
      });
      assert.equal(effortLevelFromOptions(harness.getLastCreateQueryInput()?.options), "high");

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-8",
          options: { effort: "ultracode", fastMode: true },
        },
        attachments: [],
      });
      assert.deepEqual(harness.query.applyFlagSettingsCalls, [
        { effortLevel: "xhigh", ultracode: true, fastMode: true },
      ]);

      // The same selection on the next turn stays quiet.
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-8",
          options: { effort: "ultracode", fastMode: true },
        },
        attachments: [],
      });
      assert.deepEqual(harness.query.applyFlagSettingsCalls, [
        { effortLevel: "xhigh", ultracode: true, fastMode: true },
      ]);

      // Returning to defaults clears the keys from the flag-settings layer.
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "wrap up",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-8",
        },
        attachments: [],
      });
      assert.deepEqual(harness.query.applyFlagSettingsCalls, [
        { effortLevel: "xhigh", ultracode: true, fastMode: true },
        { effortLevel: null, ultracode: null, fastMode: null },
      ]);

      // No restart happened at any point: the original spawn is the only one.
      assert.deepEqual(harness.query.setModelCalls, []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const boundary of [
    "same query",
    "new session identity",
    "conversation reset",
    "zero reset result",
    "resumed process",
  ] as const) {
    it.effect("keeps result accounting scoped to " + boundary, () => {
      const harness = makeMultiQueryHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const oldSessionId = "21d6c45d-b52f-4d3b-a7b1-dcb6bc8d8ba1";
        const newSessionId = "51406530-67fa-4864-9061-871ba03e9aed";
        const startInput = {
          threadId: THREAD_ID,
          provider: "claudeAgent" as const,
          runtimeMode: "full-access" as const,
        };
        yield* adapter.startSession(startInput);
        const systemPrompt = structuredClone(harness.createInputs[0]!.options.systemPrompt);
        let query = harness.queries[0]!;
        const collectCompletion = () =>
          adapter.streamEvents.pipe(
            Stream.takeUntil((event) => event.type === "turn.completed"),
            Stream.runCollect,
            Effect.forkChild,
          );
        const emitResult = (
          sessionId: string,
          uuid: string,
          input: number,
          output: number,
          reads: number,
          writes: number,
          cost: number,
        ) =>
          query.emit({
            type: "result",
            subtype: "success",
            is_error: false,
            errors: [],
            session_id: sessionId,
            uuid,
            total_cost_usd: cost,
            modelUsage: {
              "claude-sonnet-5": {
                inputTokens: input,
                outputTokens: output,
                cacheReadInputTokens: reads,
                cacheCreationInputTokens: writes,
                costUSD: cost,
                contextWindow: 200000,
                maxOutputTokens: 64000,
                webSearchRequests: 0,
              },
            },
          } as unknown as SDKMessage);
        const first = yield* collectCompletion();
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "first", attachments: [] });
        emitResult(oldSessionId, "first-accounting-result", 100, 100, 100, 100, 1);
        yield* Fiber.join(first);

        if (boundary === "resumed process") {
          const resumeCursor = (yield* adapter.listSessions())[0]!.resumeCursor;
          yield* adapter.stopSession(THREAD_ID);
          yield* adapter.startSession({ ...startInput, resumeCursor });
          query = harness.queries[1]!;
          assert.equal(harness.createInputs[1]!.options.resume, oldSessionId);
        }
        if (boundary === "conversation reset" || boundary === "zero reset result") {
          // Reset is authoritative even if a message still carries the old identity.
          query.emit({
            type: "conversation_reset",
            new_conversation_id: newSessionId,
            session_id: oldSessionId,
            uuid: "fcb9a8a0-a7d8-4c73-96a2-2a29ea26b515",
          });
        }
        if (boundary === "zero reset result") {
          const cleared = yield* collectCompletion();
          yield* adapter.sendTurn({ threadId: THREAD_ID, input: "/clear", attachments: [] });
          emitResult(newSessionId, "zero-accounting-result", 0, 0, 0, 0, 0);
          yield* Fiber.join(cleared);
        }
        const next = yield* collectCompletion();
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "next", attachments: [] });
        const sameQuery = boundary === "same query";
        const sessionId =
          boundary === "new session identity" || boundary === "zero reset result"
            ? newSessionId
            : oldSessionId;
        emitResult(
          sessionId,
          "next-accounting-result",
          150,
          sameQuery ? 120 : 20,
          sameQuery ? 150 : 50,
          200,
          2,
        );
        const events = Array.from(yield* Fiber.join(next));
        const completed = events.find((event) => event.type === "turn.completed");
        assert.equal(completed?.type, "turn.completed");
        if (completed?.type === "turn.completed" && boundary === "resumed process") {
          // Claude Code may restore the session's saved totals into a resumed
          // process's first result, so it only becomes the baseline.
          assert.isUndefined(completed.payload.modelUsage);
          assert.isUndefined(completed.payload.totalCostUsd);
          const after = yield* collectCompletion();
          yield* adapter.sendTurn({ threadId: THREAD_ID, input: "after", attachments: [] });
          emitResult(oldSessionId, "after-accounting-result", 200, 50, 80, 260, 3);
          const afterCompleted = Array.from(yield* Fiber.join(after)).find(
            (event) => event.type === "turn.completed",
          );
          assert.equal(afterCompleted?.type, "turn.completed");
          if (afterCompleted?.type === "turn.completed") {
            assert.equal(afterCompleted.payload.totalCostUsd, 1);
            assert.deepEqual(afterCompleted.payload.modelUsage?.["claude-sonnet-5"], {
              inputTokens: 50,
              outputTokens: 30,
              cacheReadInputTokens: 30,
              cacheCreationInputTokens: 60,
              costUSD: 1,
              contextWindow: 200000,
              maxOutputTokens: 64000,
              webSearchRequests: 0,
            });
          }
          // A later native identity change starts fresh accounting, not another
          // restored baseline: the resume flag is a one-result obligation.
          const changed = yield* collectCompletion();
          yield* adapter.sendTurn({ threadId: THREAD_ID, input: "new identity", attachments: [] });
          emitResult(newSessionId, "identity-accounting-result", 10, 20, 30, 40, 1);
          const changedCompleted = Array.from(yield* Fiber.join(changed)).find(
            (event) => event.type === "turn.completed",
          );
          assert.equal(changedCompleted?.type, "turn.completed");
          if (changedCompleted?.type === "turn.completed") {
            assert.equal(changedCompleted.payload.totalCostUsd, 1);
            assert.deepInclude(changedCompleted.payload.modelUsage?.["claude-sonnet-5"], {
              inputTokens: 10,
            });
          }
        } else if (completed?.type === "turn.completed") {
          assert.equal(completed.payload.totalCostUsd, sameQuery ? 1 : 2);
          assert.deepEqual(completed.payload.modelUsage?.["claude-sonnet-5"], {
            inputTokens: sameQuery ? 50 : 150,
            outputTokens: 20,
            cacheReadInputTokens: 50,
            cacheCreationInputTokens: sameQuery ? 100 : 200,
            costUSD: sameQuery ? 1 : 2,
            contextWindow: 200000,
            maxOutputTokens: 64000,
            webSearchRequests: 0,
          });
        }
        assert.isFalse(
          events.some(
            (event) =>
              event.type === "runtime.warning" &&
              event.payload.message.includes("conversation_reset"),
          ),
        );
        // Session identities and turn content never enter the appended prefix.
        for (const input of harness.createInputs) {
          assert.deepEqual(input.options.systemPrompt, systemPrompt);
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect("restores the selected model once a safeguard-rerouted turn completes", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const reroutedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "model.rerouted",
      ).pipe(Stream.runHead, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-fable-5",
        },
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-fable-5",
        },
        attachments: [],
      });

      harness.query.emit({
        type: "system",
        subtype: "model_refusal_fallback",
        content: "Fable 5's safeguards flagged this message. Switched to Opus 4.8.",
        original_model: "claude-fable-5",
        fallback_model: "claude-opus-4-8",
        request_id: "fallback-request-1",
        session_id: "sdk-session-fallback",
        uuid: "fallback-1",
      } as unknown as SDKMessage);

      const rerouted = yield* Fiber.join(reroutedFiber);
      assert.equal(rerouted._tag, "Some");
      if (rerouted._tag === "Some" && rerouted.value.type === "model.rerouted") {
        assert.equal(rerouted.value.payload.fromModel, "claude-fable-5");
        assert.equal(rerouted.value.payload.toModel, "claude-opus-4-8");
      }

      const turnCompletedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);
      emitSuccessResult(harness.query, "sdk-session-fallback", "result-1");
      yield* Fiber.join(turnCompletedFiber);

      // The reroute only covers the completed turn: completion switches the
      // session back so the fallback cannot pin every subsequent turn to Opus.
      assert.deepEqual(harness.query.setModelCalls, ["claude-fable-5"]);

      // The next turn already runs on the selection; no extra control request.
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-fable-5",
        },
        attachments: [],
      });
      assert.deepEqual(harness.query.setModelCalls, ["claude-fable-5"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("resumes with the selected model instead of a prior reroute fallback", () => {
    const harness = makeMultiQueryHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const reroutedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "model.rerouted",
      ).pipe(Stream.runHead, Effect.forkChild);

      const firstSession = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-fable-5",
          options: { autoCompactWindow: "1m" },
        },
      });
      const firstQuery = harness.queries[0];
      assert.ok(firstQuery);

      firstQuery.emit({
        type: "system",
        subtype: "model_refusal_fallback",
        original_model: "claude-fable-5",
        fallback_model: "claude-opus-4-8",
        request_id: "fallback-request-resume",
        session_id: "sdk-session-fallback-resume",
        uuid: "fallback-resume-1",
      } as unknown as SDKMessage);
      yield* Fiber.join(reroutedFiber);

      const activeAfterFallback = (yield* adapter.listSessions()).find(
        (session) => session.threadId === firstSession.threadId,
      );
      assert.ok(activeAfterFallback?.resumeCursor);

      const resumedSession = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-fable-5",
          options: { autoCompactWindow: "1m" },
        },
        resumeCursor: activeAfterFallback?.resumeCursor,
      });
      const secondQuery = harness.queries[1];
      assert.ok(secondQuery);
      assert.equal(firstQuery.closeCalls, 1);
      assert.equal(harness.createInputs[1]?.options.model, "claude-fable-5[1m]");
      assert.equal(autoCompactWindowFromOptions(harness.createInputs[1]?.options), 1_000_000);
      assert.equal(yield* adapter.hasSession(THREAD_ID), true);
      assert.equal((yield* adapter.listSessions()).length, 1);

      yield* adapter.sendTurn({
        threadId: resumedSession.threadId,
        input: "continue after resume",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-fable-5",
          options: { autoCompactWindow: "1m" },
        },
        attachments: [],
      });
      assert.deepEqual(secondQuery.setModelCalls, []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("leaves no Claude runtime when replacement spawn fails", () => {
    const harness = makeMultiQueryHarness({ failCreateAt: 1 });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          instanceId: "claudeAgent",
          model: "claude-opus-4-8",
        },
      });
      const firstQuery = harness.queries[0];
      assert.ok(firstQuery);

      const replacement = yield* Effect.exit(
        adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
          modelSelection: {
            provider: "claudeAgent",
            instanceId: "claudeAgent",
            model: "claude-opus-4-8",
            options: { effort: "max" },
          },
        }),
      );

      assert.ok(Exit.isFailure(replacement));
      assert.equal(firstQuery.closeCalls, 1);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
      assert.equal((yield* adapter.listSessions()).length, 0);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("releases old and failed-replacement gateway leases exactly once", () => {
    const gateway = makeGatewayCredentialsHarness();
    const harness = makeMultiQueryHarness({
      failCreateAt: 1,
      gatewayCredentials: gateway.credentials,
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const replacement = yield* Effect.exit(
        adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-opus-4-8",
            options: { effort: "max" },
          },
        }),
      );

      assert.ok(Exit.isFailure(replacement));
      assert.deepEqual(gateway.revokedTokens, ["gateway-token-1", "gateway-token-2"]);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("releases the gateway lease when the Claude stream aborts spontaneously", () => {
    const gateway = makeGatewayCredentialsHarness();
    const harness = makeMultiQueryHarness({ gatewayCredentials: gateway.credentials });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.queries[0]?.fail(new Error("All fibers interrupted without error"));
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      assert.deepEqual(gateway.revokedTokens, ["gateway-token-1"]);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("closes an uninstalled Claude query when post-spawn setup fails", () => {
    const query = new FakeClaudeQuery();
    (query as unknown as { supportedAgents: () => Promise<[]> }).supportedAgents = () => {
      throw new Error("simulated post-spawn setup failure");
    };
    const layer = makeClaudeAdapterLive({ createQuery: () => query }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* Effect.exit(
        adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        }),
      );

      assert.ok(Exit.isFailure(result));
      assert.equal(query.closeCalls, 1);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
      assert.equal((yield* adapter.listSessions()).length, 0);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect.each(CLAUDE_AUTO_SESSION_START_CASES)("$name", (input) =>
    verifyClaudeAutoSessionStart(input),
  );

  it.effect("rejects Auto when the selected Claude model omits capability metadata", () => {
    const query = new FakeClaudeQuery();
    (
      query as unknown as {
        supportedModels: () => Promise<Array<{ value: string; displayName: string }>>;
      }
    ).supportedModels = async () => [
      {
        value: "claude-sonnet-5",
        displayName: "Claude Sonnet 5",
      },
    ];
    const layer = makeClaudeAdapterLive({ createQuery: () => query }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* Effect.exit(
        adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "auto",
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-sonnet-5",
          },
        }),
      );

      assert.ok(Exit.isFailure(result));
      assert.equal(query.closeCalls, 1);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("rejects Auto when Claude model capability discovery fails", () => {
    const query = new FakeClaudeQuery();
    (query as unknown as { supportedModels: () => Promise<never> }).supportedModels = async () => {
      throw new Error("simulated model discovery failure");
    };
    const layer = makeClaudeAdapterLive({ createQuery: () => query }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter
        .startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "auto",
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.include(
          providerValidationIssue(result.failure),
          "Claude model capability discovery failed",
        );
      }
      assert.equal(query.closeCalls, 1);
      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("counts repeated Claude content blocks once and reconciles provisional output", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const collectTurn = () =>
        adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
      const observed = yield* collectTurn();
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "first", attachments: [] });
      const emitBlock = (uuid: string, output: number, id = "request-1") => {
        harness.query.emit({
          type: "assistant",
          session_id: "sdk-block-accounting",
          uuid,
          parent_tool_use_id: null,
          request_id: id,
          message: {
            id,
            content: [{ type: "text", text: uuid }],
            usage: {
              input_tokens: 32,
              cache_creation_input_tokens: 419,
              cache_read_input_tokens: 26_816,
              output_tokens: output,
            },
          },
        } as unknown as SDKMessage);
      };
      emitBlock("thinking-block", 59);
      emitBlock("text-block", 59);
      emitBlock("text-block", 59);
      emitBlock("later-output", 100);
      emitBlock("distinct-request", 59, "request-2");
      emitSuccessResult(harness.query, "sdk-block-accounting", "result-1", {
        total_tokens: 54_700,
      });
      const events = Array.from(yield* Fiber.join(observed));
      assert.deepEqual(
        events
          .filter((event) => event.type === "thread.token-usage.updated")
          .map((event) => event.payload.usage.totalProcessedTokens),
        [27_326, 27_326, 27_326, 27_367, 54_693, 54_700],
      );

      const next = yield* collectTurn();
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "second", attachments: [] });
      emitBlock("next-request", 59, "request-3");
      emitSuccessResult(harness.query, "sdk-block-accounting", "result-2", {
        total_tokens: 27_320,
      });
      const nextEvents = Array.from(yield* Fiber.join(next));
      const usage = nextEvents.filter((event) => event.type === "thread.token-usage.updated");
      assert.deepEqual(
        usage.map((event) => event.payload.usage.totalProcessedTokens),
        [82_026, 82_020],
      );
      const zero = yield* collectTurn();
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "zero-usage command",
        attachments: [],
      });
      emitBlock("synthetic-output", 0, "request-4");
      emitSuccessResult(harness.query, "sdk-block-accounting", "result-zero", {
        input_tokens: 0,
        output_tokens: 0,
      });
      const zeroEvents = Array.from(yield* Fiber.join(zero));
      assert.equal(
        zeroEvents.find((event) => event.type === "turn.completed")?.payload.mainLoopTokens,
        0,
      );
      assert.equal(
        zeroEvents.findLast((event) => event.type === "thread.token-usage.updated")?.payload.usage
          .totalProcessedTokens,
        82_020,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("shows the Monitor event that woke the agent into a synthetic turn", () => {
    // The SDK stream never forwards the notification turn; the CLI only writes it
    // to the session transcript under CLAUDE_CONFIG_DIR.
    const configDir = mkdtempSync(path.join(os.tmpdir(), "claude-monitor-transcript-"));
    const sessionId = "a77129eb-d5c5-4fb7-b76f-a535378bad2b";
    const projectDir = path.join(configDir, "projects", "-tmp-claude-adapter-test");
    mkdirSync(projectDir, { recursive: true });
    const transcript = path.join(projectDir, `${sessionId}.jsonl`);
    writeFileSync(transcript, "");
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const events: ProviderRuntimeEvent[] = [];
      const firstCompleted = yield* Deferred.make<void>();
      const secondCompleted = yield* Deferred.make<void>();
      const monitorEventSeen = yield* Deferred.make<void>();
      const isMonitorEvent = (event: ProviderRuntimeEvent) =>
        event.type === "runtime.warning" &&
        (event.payload.detail as { subtype?: unknown } | undefined)?.subtype === "monitor_event";
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => {
          events.push(event);
          if (isMonitorEvent(event)) return Deferred.succeed(monitorEventSeen, undefined);
          if (event.type !== "turn.completed") return Effect.void;
          return Deferred.succeed(
            events.filter((entry) => entry.type === "turn.completed").length === 1
              ? firstCompleted
              : secondCompleted,
            undefined,
          );
        }),
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        providerOptions: { claudeAgent: { environment: { CLAUDE_CONFIG_DIR: configDir } } },
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "watch CI", attachments: [] });
      emitAssistantUsage(harness.query, sessionId, "first-block", "watching", {});
      emitSuccessResult(harness.query, sessionId, "first-result", {});
      yield* Deferred.await(firstCompleted);

      writeFileSync(
        transcript,
        `${JSON.stringify({
          type: "user",
          uuid: "notification-1",
          timestamp: "2026-10-09T15:03:38.414Z",
          isSidechain: false,
          origin: { kind: "task-notification", producer: "session-task" },
          message: {
            role: "user",
            content:
              '<task-notification>\n<task-id>bu336ro2k</task-id>\n<summary>Monitor event: "CI checks"</summary>\n<event>Lint: pass</event>\n</task-notification>',
          },
        })}\n`,
      );
      emitAssistantUsage(harness.query, sessionId, "woken-block", "Still running.", {});
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: sessionId,
        uuid: "woken-result",
        usage: {},
        origin: { kind: "task-notification" },
      } as unknown as SDKMessage);
      // The transcript read runs beside the stream and may land after the turn ends.
      yield* Deferred.await(secondCompleted);
      yield* Deferred.await(monitorEventSeen);

      const syntheticTurnId = events.findLast((event) => event.type === "turn.started")?.turnId;
      const notices = events.filter(isMonitorEvent);
      assert.equal(notices.length, 1);
      assert.deepInclude(notices[0], {
        type: "runtime.warning",
        createdAt: "2026-10-09T15:03:38.414Z",
        turnId: syntheticTurnId,
        payload: {
          message: "CI checks — Lint: pass",
          detail: {
            type: "system",
            subtype: "monitor_event",
            task_id: "bu336ro2k",
            notificationId: "notification-1",
            name: "CI checks",
            output: "Lint: pass",
            outcome: "updated",
          },
        },
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
      Effect.ensuring(Effect.sync(() => rmSync(configDir, { recursive: true, force: true }))),
    );
  });

  it.effect("preserves resultless synthetic-turn usage across the next result and resume", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const events: ProviderRuntimeEvent[] = [];
      const firstCompleted = yield* Deferred.make<void>();
      const syntheticStarted = yield* Deferred.make<void>();
      const allCompleted = yield* Deferred.make<void>();
      let completedCount = 0;
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => {
          events.push(event);
          if (event.type === "turn.completed") {
            completedCount += 1;
            if (completedCount === 1) return Deferred.succeed(firstCompleted, undefined);
            if (completedCount === 3) return Deferred.succeed(allCompleted, undefined);
          }
          if (event.type === "turn.started" && completedCount === 1) {
            return Deferred.succeed(syntheticStarted, undefined);
          }
          return Effect.void;
        }),
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "first", attachments: [] });
      emitAssistantUsage(
        harness.query,
        "sdk-resultless-accounting",
        "first-block",
        "first",
        { input_tokens: 40, cache_read_input_tokens: 60 },
        "first-call",
      );
      emitSuccessResult(harness.query, "sdk-resultless-accounting", "first-result", {
        input_tokens: 40,
        cache_read_input_tokens: 60,
      });
      yield* Deferred.await(firstCompleted);

      // Background output opens a synthetic UI turn. The next user prompt closes
      // that turn before Claude emits an SDK result for it.
      emitAssistantUsage(
        harness.query,
        "sdk-resultless-accounting",
        "background-block",
        "background",
        { input_tokens: 2, cache_read_input_tokens: 8 },
        "background-call",
      );
      yield* Deferred.await(syntheticStarted);
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "next", attachments: [] });

      // A larger late snapshot from the closed request must stay quarantined.
      emitAssistantUsage(
        harness.query,
        "sdk-resultless-accounting",
        "background-tail",
        "late",
        { input_tokens: 15 },
        "background-call",
      );
      emitAssistantUsage(
        harness.query,
        "sdk-resultless-accounting",
        "next-block",
        "next",
        { input_tokens: 20 },
        "next-call",
      );
      emitSuccessResult(harness.query, "sdk-resultless-accounting", "next-result", {
        input_tokens: 20,
      });
      yield* Deferred.await(allCompleted);
      assert.equal(
        events.filter((event) => event.type === "turn.completed")[1]?.payload.mainLoopTokens,
        10,
      );
      assert.deepEqual(
        events
          .filter((event) => event.type === "turn.completed")
          .map((event) => (event.payload as Record<string, unknown>).claudeResultObserved),
        [true, false, true],
      );
      // A result settles its turn's cache reads; a resultless turn sums its requests'.
      assert.deepEqual(
        events.flatMap((event) =>
          event.type === "turn.completed" ? [event.payload.mainLoopCacheReadTokens] : [],
        ),
        [60, 8, 0],
      );
      assert.deepEqual(
        events
          .filter((event) => event.type === "thread.token-usage.updated")
          .map((event) => event.payload.usage.totalProcessedTokens),
        [100, 100, 110, 110, 110, 130, 130],
      );
      const resumeCursor = (yield* adapter.listSessions())[0]!.resumeCursor as
        | { processedTokenTotal?: number }
        | undefined;
      assert.equal(resumeCursor?.processedTokenTotal, 130);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "keeps request accounting across interruption, late delivery, clear, and resume",
    () => {
      const harness = makeMultiQueryHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const start = {
          threadId: THREAD_ID,
          provider: "claudeAgent" as const,
          runtimeMode: "full-access" as const,
        };
        yield* adapter.startSession(start);
        let query = harness.queries[0]!;
        const collect = () =>
          adapter.streamEvents.pipe(
            Stream.takeUntil((event) => event.type === "turn.completed"),
            Stream.runCollect,
            Effect.forkChild,
          );
        const first = yield* collect();
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "first", attachments: [] });
        emitAssistantUsage(
          query,
          "sdk-lifecycle",
          "block-1",
          "partial",
          { input_tokens: 100 },
          "call-1",
        );
        emitAssistantUsage(
          query,
          "sdk-lifecycle",
          "block-2",
          "partial",
          { input_tokens: 100 },
          "call-1",
        );
        yield* adapter.interruptTurn(THREAD_ID);
        const failed = {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          errors: ["interrupted"],
          session_id: "sdk-lifecycle",
          uuid: "failed-result",
          usage: { input_tokens: 0, output_tokens: 0 },
          modelUsage: {},
          total_cost_usd: 0,
        } as unknown as SDKMessage;
        query.emit(failed);
        const firstEvents = Array.from(yield* Fiber.join(first));
        assert.equal(
          firstEvents.find((event) => event.type === "turn.completed")?.payload.mainLoopTokens,
          100,
        );
        assert.equal(
          firstEvents.find((event) => event.type === "turn.completed")?.payload.state,
          "interrupted",
        );

        const next = yield* collect();
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "next", attachments: [] });
        query.emit(failed);
        emitAssistantUsage(
          query,
          "sdk-lifecycle",
          "late-block",
          "tail",
          { input_tokens: 100 },
          "call-1",
        );
        emitAssistantUsage(
          query,
          "sdk-lifecycle",
          "new-block",
          "next",
          { input_tokens: 20 },
          "call-2",
        );
        emitSuccessResult(query, "sdk-lifecycle", "next-result", { input_tokens: 20 });
        const nextEvents = Array.from(yield* Fiber.join(next));
        assert.deepEqual(
          nextEvents
            .filter((event) => event.type === "thread.token-usage.updated")
            .map((event) => event.payload.usage.totalProcessedTokens),
          [100, 120, 120],
        );

        const cleared = yield* collect();
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "/clear", attachments: [] });
        query.emit({
          type: "conversation_reset",
          new_conversation_id: "new-lifecycle",
          session_id: "sdk-lifecycle",
          uuid: "clear",
        } as unknown as SDKMessage);
        emitAssistantUsage(
          query,
          "new-lifecycle",
          "after-clear",
          "cleared",
          { input_tokens: 20 },
          "call-2",
        );
        emitSuccessResult(query, "new-lifecycle", "clear-result", { input_tokens: 20 });
        yield* Fiber.join(cleared);
        const resumeCursor = (yield* adapter.listSessions())[0]!.resumeCursor;
        assert.equal((resumeCursor as { processedTokenTotal?: number }).processedTokenTotal, 140);
        yield* adapter.stopSession(THREAD_ID);
        yield* adapter.startSession({ ...start, resumeCursor });
        query = harness.queries[1]!;
        const resumed = yield* collect();
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "resumed", attachments: [] });
        emitAssistantUsage(query, "new-lifecycle", "resumed-block", "resumed", {
          input_tokens: 10,
        });
        emitSuccessResult(query, "new-lifecycle", "resumed-result", { input_tokens: 10 });
        const events = Array.from(yield* Fiber.join(resumed));
        assert.deepEqual(
          events
            .filter((event) => event.type === "thread.token-usage.updated")
            .map((event) => event.payload.usage.totalProcessedTokens),
          [150, 150],
        );
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect.each([
    { boundary: true, expected: ["item.updated"] },
    { boundary: false, expected: ["item.updated", "item.completed"] },
  ])("publishes native compaction progress (boundary: $boundary)", ({ boundary, expected }) => {
    const harness = makeHarness();
    const nativeSessionId = "550e8400-e29b-41d4-a716-446655440000";
    harness.query.supportedCommandList = [
      { name: "compact", description: "Compact context", argumentHint: "" },
    ];
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const events: Array<ProviderRuntimeEvent> = [];
      const turnCompleted = yield* Deferred.make<void>();
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => {
          if (event.type === "turn.completed") return Deferred.succeed(turnCompleted, undefined);
          if (
            (event.type === "item.updated" || event.type === "item.completed") &&
            event.payload.itemType === "context_compaction"
          ) {
            events.push(event);
          }
          return Effect.void;
        }),
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        resumeCursor: { resume: nativeSessionId },
      });
      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "/compact",
        attachments: [],
      });
      harness.query.emit({
        type: "system",
        subtype: "status",
        status: "compacting",
        session_id: nativeSessionId,
        uuid: "status-compacting-progress",
      } as unknown as SDKMessage);
      if (boundary) {
        emitCompactionBoundary(harness.query, nativeSessionId, "progress-boundary");
      }
      emitSuccessResult(harness.query, nativeSessionId, "progress-result", {
        total_tokens: 1,
        input_tokens: 1,
        output_tokens: 0,
      });
      yield* Deferred.await(turnCompleted);

      assert.deepEqual(
        events.map((event) => event.type),
        expected,
      );
      assert.equal(events[0]?.turnId, turn.turnId);
      const terminal = events[1];
      if (terminal?.type === "item.completed") {
        assert.equal(terminal.payload.status, "failed");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("invalidates compaction-call usage until the next assistant response", () => {
    const harness = makeHarness();
    const nativeSessionId = "550e8400-e29b-41d4-a716-446655440000";
    harness.query.supportedCommandList = [
      { name: "compact", description: "Compact context", argumentHint: "" },
    ];
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const observation = yield* observeCompactionUsageEvents(adapter, 4);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        resumeCursor: {
          resume: nativeSessionId,
          processedTokenTotal: 0,
          tokenAccountingVersion: 1,
        },
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "/compact",
        attachments: [],
      });

      emitAssistantUsage(
        harness.query,
        nativeSessionId,
        "assistant-before-compact",
        "Preparing to compact",
        { input_tokens: 1, cache_read_input_tokens: 149_999, output_tokens: 0 },
      );
      harness.query.emit({
        type: "system",
        subtype: "status",
        status: "compacting",
        session_id: nativeSessionId,
        uuid: "status-compacting",
      } as unknown as SDKMessage);
      emitCompactionBoundary(harness.query, nativeSessionId, "compact-boundary");
      emitAssistantUsage(harness.query, nativeSessionId, "assistant-compaction-call", "Compacted", {
        input_tokens: 1,
        cache_read_input_tokens: 189_999,
        output_tokens: 0,
      });
      emitAssistantUsage(
        harness.query,
        nativeSessionId,
        "another-compaction-block",
        "Compacted text block",
        { input_tokens: 1, cache_read_input_tokens: 189_999, output_tokens: 0 },
        "assistant-compaction-call",
      );
      emitSuccessResult(harness.query, nativeSessionId, "result-compact", {
        total_tokens: 350_000,
        input_tokens: 2,
        cache_read_input_tokens: 339_998,
        output_tokens: 0,
      });
      yield* Deferred.await(observation.turnCompleted);

      const nextTurn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        attachments: [],
      });
      emitAssistantUsage(
        harness.query,
        nativeSessionId,
        "assistant-after-compact",
        "Fresh response",
        { input_tokens: 1, cache_read_input_tokens: 19_999, output_tokens: 0 },
      );

      yield* Deferred.await(observation.eventsObserved);
      const { events } = observation;
      assert.deepEqual(
        events.map((event) => event.type),
        [
          "thread.token-usage.updated",
          "thread.state.changed",
          "thread.token-usage.updated",
          "thread.token-usage.updated",
        ],
      );
      const firstUsage = events[0];
      assertTokenUsageEvent(firstUsage);
      assert.equal(firstUsage.payload.usage.usedTokens, 150_000);
      const compaction = events[1];
      assert.equal(compaction?.type, "thread.state.changed");
      if (compaction?.type === "thread.state.changed") {
        assert.equal(compaction.payload.state, "compacted");
      }
      const accountingUsage = events[2];
      assertTokenUsageEvent(accountingUsage);
      assert.deepEqual(accountingUsage.payload.usage, {
        usedTokens: 0,
        tokenAccountingVersion: 1,
        totalProcessedTokens: 350_000,
      });
      const freshUsage = events[3];
      assertTokenUsageEvent(freshUsage);
      assert.equal(freshUsage.turnId, nextTurn.turnId);
      assert.equal(freshUsage.payload.usage.usedTokens, 20_000);
      assert.equal(freshUsage.payload.usage.totalProcessedTokens, 370_000);
      const resumeCursor = (yield* adapter.listSessions()).find(
        (candidate) => candidate.threadId === session.threadId,
      )?.resumeCursor as Record<string, unknown> | undefined;
      assert.equal(resumeCursor?.processedTokenTotal, 370_000);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("resumes cumulative token accounting from the durable cursor", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const usageFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "thread.token-usage.updated",
      ).pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        resumeCursor: {
          threadId: THREAD_ID,
          processedTokenTotal: 350_000,
          tokenAccountingVersion: 1,
        },
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        attachments: [],
      });
      emitAssistantUsage(
        harness.query,
        "sdk-session-resumed-accounting",
        "assistant-resumed-accounting",
        "Fresh response",
        { input_tokens: 1, cache_read_input_tokens: 19_999, output_tokens: 0 },
      );
      emitSuccessResult(
        harness.query,
        "sdk-session-resumed-accounting",
        "result-resumed-accounting",
        { total_tokens: 50_000 },
      );

      const usageEvents = Array.from(yield* Fiber.join(usageFiber));
      assertTokenUsageEvent(usageEvents[0]);
      const { claudeCache, ...resumedUsage } = usageEvents[0].payload.usage;
      assert.equal(claudeCache?.source, "request-usage");
      assert.deepEqual(resumedUsage, {
        usedTokens: 20_000,
        tokenAccountingVersion: 1,
        lastUsedTokens: 20_000,
        totalProcessedTokens: 370_000,
        maxTokens: 1_000_000,
        inputTokens: 20_000,
      });
      assertTokenUsageEvent(usageEvents[1]);
      assert.equal(usageEvents[1].payload.usage.totalProcessedTokens, 400_000);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("does not promote partial accounting from a legacy resume cursor", () => {
    const harness = makeHarness();
    const nativeSessionId = "550e8400-e29b-41d4-a716-446655440000";
    harness.query.supportedCommandList = [
      { name: "compact", description: "Compact context", argumentHint: "" },
    ];
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const observation = yield* observeCompactionUsageEvents(adapter, 3);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        resumeCursor: {
          threadId: THREAD_ID,
          resume: nativeSessionId,
          turnCount: 1,
          processedTokenTotal: 999_999,
        },
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "/compact",
        attachments: [],
      });
      emitCompactionBoundary(harness.query, nativeSessionId, "legacy-compact-boundary");
      emitAssistantUsage(harness.query, nativeSessionId, "legacy-compaction-call", "Compacted", {
        total_tokens: 190_000,
      });
      emitSuccessResult(harness.query, nativeSessionId, "legacy-result-compact", {
        total_tokens: 190_000,
      });

      yield* Deferred.await(observation.turnCompleted);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "continue",
        attachments: [],
      });
      emitAssistantUsage(
        harness.query,
        nativeSessionId,
        "legacy-fresh-assistant",
        "Fresh response",
        { total_tokens: 20_000 },
      );
      emitSuccessResult(harness.query, nativeSessionId, "legacy-fresh-result", {
        total_tokens: 50_000,
      });

      yield* Deferred.await(observation.eventsObserved);
      const { events } = observation;
      assert.deepEqual(
        events.map((event) => event.type),
        ["thread.state.changed", "thread.token-usage.updated", "thread.token-usage.updated"],
      );
      for (const event of events) {
        if (event.type === "thread.token-usage.updated") {
          assert.equal(event.payload.usage.totalProcessedTokens, undefined);
        }
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("warns once when the per-request prompt nears the context window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const warningsFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "runtime.warning",
      ).pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-sonnet-5",
          options: { autoCompactWindow: "200k" },
        },
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      const bigUsageAssistant = (uuid: string) =>
        ({
          type: "assistant",
          session_id: "sdk-session-context",
          uuid,
          parent_tool_use_id: null,
          message: {
            id: `assistant-${uuid}`,
            content: [{ type: "text", text: "working" }],
            usage: {
              input_tokens: 2,
              cache_read_input_tokens: 170_000,
              output_tokens: 5,
            },
          },
        }) as unknown as SDKMessage;

      harness.query.emit(bigUsageAssistant("ctx-1"));
      harness.query.emit(bigUsageAssistant("ctx-2"));
      emitSuccessResult(harness.query, "sdk-session-context", "result-ctx");

      const warnings = Array.from(yield* Fiber.join(warningsFiber));
      assert.equal(warnings.length, 1);
      const warning = warnings[0];
      assert.equal(warning?.type, "runtime.warning");
      if (warning?.type === "runtime.warning") {
        assert.ok(warning.payload.message.includes("80%"));
      }

      // The second oversized request must not emit another warning; the turn
      // completed without a second runtime.warning in the stream.
      const thread = yield* adapter.readThread(session.threadId);
      assert.ok(thread.turns.length >= 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("uses the opted-in 1M capacity for progress usage", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "thread.token-usage.updated",
      ).pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: { autoCompactWindow: "1m" },
        },
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          options: {
            autoCompactWindow: "1m",
          },
        },
        attachments: [],
      });

      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "task-usage-1m",
        description: "Thinking through the larger context",
        usage: {
          total_tokens: 23_000,
        },
        session_id: "sdk-session-task-usage-1m",
        uuid: "task-usage-progress-1m",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const usageEvent = runtimeEvents.find((event) => event.type === "thread.token-usage.updated");
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload, {
          usage: {
            usedTokens: 23_000,
            lastUsedTokens: 23_000,
            maxTokens: 1_000_000,
          },
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("uses the SDK's live context usage and auto-compact threshold at completion", () => {
    const harness = makeHarness();
    harness.query.setContextUsageResponse({
      categories: [],
      totalTokens: 120_000,
      maxTokens: 1_000_000,
      rawMaxTokens: 1_000_000,
      percentage: 12,
      gridRows: [],
      model: "claude-sonnet-5",
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      autoCompactThreshold: 200_000,
      isAutoCompactEnabled: true,
      apiUsage: {
        input_tokens: 10_000,
        output_tokens: 2_000,
        cache_creation_input_tokens: 5_000,
        cache_read_input_tokens: 105_000,
      },
    });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const usageFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "thread.token-usage.updated",
      ).pipe(Stream.runHead, Effect.forkChild);

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: { provider: "claudeAgent", model: "claude-sonnet-5" },
      });
      emitSuccessResult(harness.query, "sdk-session-context-usage", "result-context-usage");

      const usageEvent = yield* Fiber.join(usageFiber);
      assert.equal(usageEvent._tag, "Some");
      if (usageEvent._tag === "Some" && usageEvent.value.type === "thread.token-usage.updated") {
        assert.equal(usageEvent.value.payload.usage.usedTokens, 120_000);
        assert.equal(usageEvent.value.payload.usage.maxTokens, 200_000);
        assert.equal(usageEvent.value.payload.usage.inputTokens, 120_000);
        assert.equal(usageEvent.value.payload.usage.cachedInputTokens, 105_000);
        assert.equal(usageEvent.value.payload.usage.compactsAutomatically, true);
      }
      assert.equal(harness.query.getContextUsageCalls, 1);
      assert.deepEqual(harness.query.getContextUsageDetails, ["summary"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const [nextModel, expectedBudget] of [
    ["claude-sonnet-5", 150_000],
    ["claude-fable-5-1", 1_000_000],
  ] as const) {
    it.effect(`keeps live context only for the same model before ${nextModel}`, () => {
      const harness = makeHarness();
      harness.query.setContextUsageResponse({
        categories: [],
        totalTokens: 100,
        maxTokens: 200_000,
        rawMaxTokens: 200_000,
        percentage: 0,
        gridRows: [],
        model: "claude-sonnet-5",
        memoryFiles: [],
        mcpTools: [],
        agents: [],
        autoCompactThreshold: 150_000,
        isAutoCompactEnabled: true,
        apiUsage: {
          input_tokens: 100,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const firstUsage = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.type === "thread.token-usage.updated"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
          modelSelection: { provider: "claudeAgent", model: "claude-sonnet-5" },
        });
        emitSuccessResult(harness.query, "context-switch", "context-switch-result");
        yield* Fiber.join(firstUsage);
        const nextUsage = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.type === "thread.token-usage.updated"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "continue",
          attachments: [],
          modelSelection: { provider: "claudeAgent", model: nextModel },
        });
        harness.query.emit({
          type: "system",
          subtype: "task_progress",
          task_id: "context-progress",
          description: "Working",
          usage: { total_tokens: 1000 },
          session_id: "context-switch",
          uuid: "context-progress",
        } as unknown as SDKMessage);
        const usage = yield* Fiber.join(nextUsage);
        assert.equal(usage._tag, "Some");
        if (usage._tag === "Some" && usage.value.type === "thread.token-usage.updated") {
          assert.equal(usage.value.payload.usage.maxTokens, expectedBudget);
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect("completes turns when the Claude context-usage control request hangs", () => {
    const harness = makeHarness();
    harness.query.setContextUsageNeverResolves();

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const completedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });
      emitSuccessResult(harness.query, "sdk-session-context-timeout", "result-context-timeout");

      const completed = yield* Fiber.join(completedFiber);
      assert.equal(completed._tag, "Some");
      assert.equal(harness.query.getContextUsageCalls, 1);
      assert.deepEqual(harness.query.getContextUsageDetails, ["summary"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("sets plan permission mode on sendTurn when interactionMode is plan", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this for me",
        interactionMode: "plan",
        attachments: [],
      });

      assert.deepEqual(harness.query.setPermissionModeCalls, ["plan"]);
      const promptText = yield* Effect.promise(() =>
        readFirstPromptText(harness.getLastCreateQueryInput()),
      );
      assert.include(promptText ?? "", "Synara plan mode is active.");
      assert.include(promptText ?? "", "<proposed_plan>");
      assert.include(promptText ?? "", "User request:\nplan this for me");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("preserves Claude settings permission mode when no base mode is known", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      assert.deepEqual(harness.query.setPermissionModeCalls, []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("resets Claude plan mode to default when settings provided the base mode", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this",
        interactionMode: "plan",
        attachments: [],
      });

      const turnCompletedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      emitSuccessResult(
        harness.query,
        "sdk-session-plan-settings-base",
        "result-plan-settings-base",
      );

      yield* Fiber.join(turnCompletedFiber);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "now build it",
        attachments: [],
      });

      assert.deepEqual(harness.query.setPermissionModeCalls, ["plan", "default"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each([
    { label: "omits interactionMode", interactionMode: undefined },
    { label: "switches to Debug", interactionMode: "debug" },
  ] as const)(
    "does not leave Claude in plan mode when a follow-up $label",
    ({ interactionMode }) => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "plan this",
          interactionMode: "plan",
          attachments: [],
        });

        const turnCompletedFiber = yield* Stream.filter(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runHead, Effect.forkChild);

        emitSuccessResult(
          harness.query,
          "sdk-session-plan-omitted-reset",
          "result-plan-omitted-reset",
        );

        yield* Fiber.join(turnCompletedFiber);

        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "now build it",
          ...(interactionMode ? { interactionMode } : {}),
          attachments: [],
        });

        assert.deepEqual(harness.query.setPermissionModeCalls, ["plan", "bypassPermissions"]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("captures ExitPlanMode as a proposed plan and denies auto-exit", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this",
        interactionMode: "plan",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const permissionPromise = canUseTool(
        "ExitPlanMode",
        {
          plan: "# Ship it\n\n- one\n- two",
          allowedPrompts: [{ tool: "Bash", prompt: "run tests" }],
        },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-exit-1",
          requestId: "request-tool-exit-1",
        },
      );

      const proposedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(proposedEvent._tag, "Some");
      if (proposedEvent._tag !== "Some") {
        return;
      }
      assert.equal(proposedEvent.value.type, "turn.proposed.completed");
      if (proposedEvent.value.type !== "turn.proposed.completed") {
        return;
      }
      assert.equal(proposedEvent.value.payload.planMarkdown, "# Ship it\n\n- one\n- two");
      assert.deepEqual(proposedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.makeUnsafe("tool-exit-1"),
      });

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "deny");
      const deniedResult = permissionResult as PermissionResult & {
        message?: string;
      };
      assert.equal(deniedResult.message?.includes("captured your proposed plan"), true);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("extracts proposed plans from assistant ExitPlanMode snapshots", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this",
        interactionMode: "plan",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      const proposedEventFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.proposed.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-exit-plan",
        uuid: "assistant-exit-plan",
        parent_tool_use_id: null,
        message: {
          model: "claude-opus-4-6",
          id: "msg-exit-plan",
          type: "message",
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "tool-exit-2",
              name: "ExitPlanMode",
              input: {
                plan: "# Final plan\n\n- capture it",
              },
            },
          ],
          stop_reason: null,
          stop_sequence: null,
          usage: {},
        },
      } as unknown as SDKMessage);

      const proposedEvent = yield* Fiber.join(proposedEventFiber);
      assert.equal(proposedEvent._tag, "Some");
      if (proposedEvent._tag !== "Some") {
        return;
      }
      assert.equal(proposedEvent.value.type, "turn.proposed.completed");
      if (proposedEvent.value.type !== "turn.proposed.completed") {
        return;
      }
      assert.equal(proposedEvent.value.payload.planMarkdown, "# Final plan\n\n- capture it");
      assert.deepEqual(proposedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.makeUnsafe("tool-exit-2"),
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("extracts proposed plans from assistant tagged markdown snapshots", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this",
        interactionMode: "plan",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      const proposedEventFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.proposed.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-tagged-plan",
        uuid: "assistant-tagged-plan",
        parent_tool_use_id: null,
        message: {
          model: "claude-opus-4-6",
          id: "msg-tagged-plan",
          type: "message",
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Here is the plan.\n<proposed_plan>\n# Tagged plan\n\n- capture it\n</proposed_plan>",
            },
          ],
          stop_reason: null,
          stop_sequence: null,
          usage: {},
        },
      } as unknown as SDKMessage);

      const proposedEvent = yield* Fiber.join(proposedEventFiber);
      assert.equal(proposedEvent._tag, "Some");
      if (proposedEvent._tag !== "Some") {
        return;
      }
      assert.equal(proposedEvent.value.type, "turn.proposed.completed");
      if (proposedEvent.value.type !== "turn.proposed.completed") {
        return;
      }
      assert.equal(proposedEvent.value.payload.planMarkdown, "# Tagged plan\n\n- capture it");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("handles AskUserQuestion via user-input.requested/resolved lifecycle", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      // Start session in approval-required mode so canUseTool fires.
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      // Drain the session startup events (started, configured, state.changed).
      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "question turn",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-user-input-1",
        uuid: "stream-user-input-thread",
        parent_tool_use_id: null,
        event: {
          type: "message_start",
          message: {
            id: "msg-user-input-thread",
          },
        },
      } as unknown as SDKMessage);

      const threadStarted = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(threadStarted._tag, "Some");
      if (threadStarted._tag !== "Some" || threadStarted.value.type !== "thread.started") {
        return;
      }

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      // Simulate Claude calling AskUserQuestion with structured questions.
      const askInput = {
        questions: [
          {
            question: "Which framework?",
            header: "Framework",
            options: [
              { label: "React", description: "React.js" },
              { label: "Vue", description: "Vue.js" },
            ],
            multiSelect: false,
          },
        ],
      };

      const permissionPromise = canUseTool("AskUserQuestion", askInput, {
        signal: new AbortController().signal,
        toolUseID: "tool-ask-1",
        requestId: "request-tool-ask-1",
      });

      // The adapter should emit a user-input.requested event.
      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requestedEvent._tag, "Some");
      if (requestedEvent._tag !== "Some") {
        return;
      }
      assert.equal(requestedEvent.value.type, "user-input.requested");
      if (requestedEvent.value.type !== "user-input.requested") {
        return;
      }
      const requestId = requestedEvent.value.requestId;
      assert.equal(typeof requestId, "string");
      assert.equal(requestedEvent.value.payload.questions.length, 1);
      assert.equal(requestedEvent.value.payload.questions[0]?.question, "Which framework?");
      assert.deepEqual(requestedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.makeUnsafe("tool-ask-1"),
      });

      // Respond with the user's answers.
      yield* adapter.respondToUserInput(
        session.threadId,
        ApprovalRequestId.makeUnsafe(requestId!),
        { Framework: "React" },
      );

      // The adapter should emit a user-input.resolved event.
      const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolvedEvent._tag, "Some");
      if (resolvedEvent._tag !== "Some") {
        return;
      }
      assert.equal(resolvedEvent.value.type, "user-input.resolved");
      if (resolvedEvent.value.type !== "user-input.resolved") {
        return;
      }
      assert.deepEqual(resolvedEvent.value.payload.answers, {
        "Which framework?": "React",
      });
      assert.deepEqual(resolvedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.makeUnsafe("tool-ask-1"),
      });

      // The canUseTool promise should resolve with the answers in SDK format.
      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "allow");
      const updatedInput = (permissionResult as { updatedInput: Record<string, unknown> })
        .updatedInput;
      assert.deepEqual(updatedInput.answers, { "Which framework?": "React" });
      // Original questions should be passed through.
      assert.deepEqual(updatedInput.questions, askInput.questions);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("coerces multi-select array answers into comma-separated strings", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "multi-select turn",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-user-input-multi",
        uuid: "stream-user-input-multi",
        parent_tool_use_id: null,
        event: {
          type: "message_start",
          message: {
            id: "msg-user-input-multi",
          },
        },
      } as unknown as SDKMessage);

      const threadStarted = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(threadStarted._tag, "Some");
      if (threadStarted._tag !== "Some" || threadStarted.value.type !== "thread.started") {
        return;
      }

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      if (!canUseTool) {
        assert.fail("Expected canUseTool to be defined");
        return;
      }

      const askInput = {
        questions: [
          {
            question: "Which features do you use most?",
            header: "Features",
            options: [
              { label: "CLI scaffolding", description: "Generate boilerplate" },
              { label: "Type checking", description: "Static analysis" },
              { label: "Hot reload", description: "Live updates" },
            ],
            multiSelect: true,
          },
        ],
      };

      const permissionPromise = canUseTool("AskUserQuestion", askInput, {
        signal: new AbortController().signal,
        toolUseID: "tool-ask-multi",
        requestId: "request-tool-ask-multi",
      });

      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }
      const requestId = requestedEvent.value.requestId;

      yield* adapter.respondToUserInput(
        session.threadId,
        ApprovalRequestId.makeUnsafe(requestId!),
        { Features: ["CLI scaffolding", "Type checking"] },
      );

      yield* Stream.runHead(adapter.streamEvents);

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "allow");
      const updatedInput = (permissionResult as { updatedInput: Record<string, unknown> })
        .updatedInput;
      assert.deepEqual(updatedInput.answers, {
        "Which features do you use most?": "CLI scaffolding, Type checking",
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("routes AskUserQuestion through user-input flow even in full-access mode", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      // In full-access mode, regular tools are auto-approved.
      // AskUserQuestion should still go through the user-input flow.
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const askInput = {
        questions: [
          {
            question: "Deploy to which env?",
            header: "Env",
            options: [
              { label: "Staging", description: "Staging environment" },
              { label: "Production", description: "Production environment" },
            ],
            multiSelect: false,
          },
        ],
      };

      const permissionPromise = canUseTool("AskUserQuestion", askInput, {
        signal: new AbortController().signal,
        toolUseID: "tool-ask-2",
        requestId: "request-tool-ask-2",
      });

      // Should still get user-input.requested even in full-access mode.
      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requestedEvent._tag, "Some");
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }
      const requestId = requestedEvent.value.requestId;

      yield* adapter.respondToUserInput(
        session.threadId,
        ApprovalRequestId.makeUnsafe(requestId!),
        { "Deploy to which env?": "Staging" },
      );

      // Drain the resolved event.
      yield* Stream.runHead(adapter.streamEvents);

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "allow");
      const updatedInput = (permissionResult as { updatedInput: Record<string, unknown> })
        .updatedInput;
      assert.deepEqual(updatedInput.answers, { "Deploy to which env?": "Staging" });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("denies an already aborted AskUserQuestion without publishing a prompt", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);
      const canUseTool = harness.getLastCreateQueryInput()!.options.canUseTool!;
      const questions = [
        {
          id: "Q",
          header: "Q",
          question: "Continue?",
          options: [{ label: "Yes", description: "Proceed" }],
        },
      ];
      const denied = yield* Effect.promise(() =>
        canUseTool(
          "AskUserQuestion",
          { questions },
          {
            signal: AbortSignal.abort(),
            toolUseID: "aborted-ask",
            requestId: "aborted-ask",
          },
        ),
      );
      assert.equal(denied?.behavior, "deny");
      const next = canUseTool(
        "AskUserQuestion",
        { questions },
        {
          signal: new AbortController().signal,
          toolUseID: "live-ask",
          requestId: "live-ask",
        },
      );
      const event = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(event._tag, "Some");
      if (event._tag !== "Some" || event.value.type !== "user-input.requested")
        return assert.fail("Expected live question");
      assert.equal(event.value.providerRefs?.providerItemId, "live-ask");
      yield* adapter.respondToUserInput(
        THREAD_ID,
        ApprovalRequestId.makeUnsafe(event.value.requestId!),
        { Q: "Yes" },
      );
      assert.equal((yield* Effect.promise(() => next))?.behavior, "allow");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("denies AskUserQuestion when the waiting turn is aborted", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const controller = new AbortController();
      const permissionPromise = canUseTool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Continue?",
              header: "Continue",
              options: [{ label: "Yes", description: "Proceed" }],
              multiSelect: false,
            },
          ],
        },
        {
          signal: controller.signal,
          toolUseID: "tool-ask-abort",
          requestId: "request-tool-ask-abort",
        },
      );

      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requestedEvent._tag, "Some");
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }
      assert.equal(requestedEvent.value.threadId, session.threadId);

      controller.abort();

      const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolvedEvent._tag, "Some");
      if (resolvedEvent._tag !== "Some" || resolvedEvent.value.type !== "user-input.resolved") {
        assert.fail("Expected user-input.resolved event");
        return;
      }
      assert.deepEqual(resolvedEvent.value.payload.answers, {});

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.deepEqual(permissionResult, {
        behavior: "deny",
        message: "User cancelled tool execution.",
      } satisfies PermissionResult);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("settles unanswered AskUserQuestion exactly once before terminal turn state", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "ask a question",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      if (!canUseTool) {
        assert.fail("Expected canUseTool to be defined");
        return;
      }

      const permissionPromise = canUseTool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Continue?",
              header: "Continue",
              options: [{ label: "Yes", description: "Proceed" }],
              multiSelect: false,
            },
          ],
        },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-ask-terminal",
          agentID: "foreground-agent-terminal",
          requestId: "request-tool-ask-terminal",
        },
      );

      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }
      const rawRequestId = requestedEvent.value.requestId;
      if (!rawRequestId) {
        assert.fail("Expected user-input request id");
        return;
      }
      const requestId = ApprovalRequestId.makeUnsafe(rawRequestId);

      const terminalLifecycleFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "user-input.resolved" || event.type === "turn.completed",
      ).pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

      harness.query.emit({
        type: "system",
        subtype: "task_updated",
        task_id: "foreground-agent-terminal",
        patch: { status: "completed" },
        session_id: "sdk-session-user-input-terminal",
        uuid: "task-updated-user-input-terminal",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-user-input-terminal",
        uuid: "result-user-input-terminal",
      } as unknown as SDKMessage);

      const terminalLifecycle = Array.from(yield* Fiber.join(terminalLifecycleFiber));
      assert.deepEqual(
        terminalLifecycle.map((event) => event.type),
        ["user-input.resolved", "turn.completed"],
      );
      const resolvedEvent = terminalLifecycle[0];
      if (resolvedEvent?.type !== "user-input.resolved") {
        assert.fail("Expected user-input.resolved before turn.completed");
        return;
      }
      assert.equal(resolvedEvent.requestId, rawRequestId);
      assert.deepEqual(resolvedEvent.payload.answers, {});
      assert.equal(resolvedEvent.turnId, terminalLifecycle[1]?.turnId);

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.deepEqual(permissionResult, {
        behavior: "deny",
        message: "User cancelled tool execution.",
      } satisfies PermissionResult);

      const lateResponse = yield* Effect.exit(
        adapter.respondToUserInput(session.threadId, requestId, {
          Continue: "Yes",
        }),
      );
      assert.equal(Exit.isFailure(lateResponse), true);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "keeps background-agent questions actionable when the background marker arrives late",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
        });
        yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "start a background task",
          attachments: [],
        });
        yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

        const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
        if (!canUseTool) {
          assert.fail("Expected canUseTool to be defined");
          return;
        }

        const permissionPromise = canUseTool(
          "AskUserQuestion",
          {
            questions: [
              {
                question: "Which environment?",
                header: "Environment",
                options: [{ label: "Staging", description: "Use staging" }],
                multiSelect: false,
              },
            ],
          },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-background-question",
            agentID: "background-agent-1",
            requestId: "request-background-question",
          },
        );

        const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
        if (
          requestedEvent._tag !== "Some" ||
          requestedEvent.value.type !== "user-input.requested"
        ) {
          assert.fail("Expected user-input.requested event");
          return;
        }

        const completedEventFiber = yield* Stream.filter(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runHead, Effect.forkChild);
        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-background-question",
          uuid: "result-background-question",
        } as unknown as SDKMessage);

        const completedEvent = yield* Fiber.join(completedEventFiber);
        assert.equal(completedEvent._tag, "Some");
        assert.equal(completedEvent._tag === "Some" && completedEvent.value.type, "turn.completed");

        harness.query.emit({
          type: "system",
          subtype: "task_updated",
          task_id: "background-agent-1",
          patch: { is_backgrounded: true },
          session_id: "sdk-session-background-question",
          uuid: "task-updated-background-question",
        } as unknown as SDKMessage);
        const backgroundedEvent = yield* Stream.runHead(adapter.streamEvents);
        assert.equal(backgroundedEvent._tag, "Some");
        assert.equal(
          backgroundedEvent._tag === "Some" && backgroundedEvent.value.type,
          "task.updated",
        );

        yield* adapter.respondToUserInput(
          session.threadId,
          ApprovalRequestId.makeUnsafe(requestedEvent.value.requestId!),
          { Environment: "Staging" },
        );
        const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
        assert.equal(resolvedEvent._tag, "Some");
        assert.equal(
          resolvedEvent._tag === "Some" && resolvedEvent.value.type,
          "user-input.resolved",
        );

        const permissionResult = yield* Effect.promise(() => permissionPromise);
        assert.equal((permissionResult as PermissionResult).behavior, "allow");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("accepts exactly one of two concurrent user-input responses", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
      if (!canUseTool) {
        assert.fail("Expected canUseTool to be defined");
        return;
      }
      const permissionPromise = canUseTool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Choose a mode",
              header: "Mode",
              options: [
                { label: "Safe", description: "Use safe mode" },
                { label: "Fast", description: "Use fast mode" },
              ],
              multiSelect: false,
            },
          ],
        },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-racing-question",
          requestId: "request-racing-question",
        },
      );
      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }
      const requestId = ApprovalRequestId.makeUnsafe(requestedEvent.value.requestId!);

      const responses = yield* Effect.all(
        [
          Effect.exit(adapter.respondToUserInput(session.threadId, requestId, { Mode: "Safe" })),
          Effect.exit(adapter.respondToUserInput(session.threadId, requestId, { Mode: "Fast" })),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(responses.filter(Exit.isSuccess).length, 1);
      assert.equal(responses.filter(Exit.isFailure).length, 1);

      const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolvedEvent._tag, "Some");
      assert.equal(
        resolvedEvent._tag === "Some" && resolvedEvent.value.type,
        "user-input.resolved",
      );
      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "allow");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("accepts exactly one of two concurrent approval decisions", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "approval-required",
      });
      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
      if (!canUseTool) {
        assert.fail("Expected canUseTool to be defined");
        return;
      }
      const permissionPromise = canUseTool(
        "Bash",
        { command: "pwd" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-racing-approval",
          requestId: "request-racing-approval",
        },
      );
      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "request.opened") {
        assert.fail("Expected request.opened event");
        return;
      }
      const requestId = ApprovalRequestId.makeUnsafe(requestedEvent.value.requestId!);

      const responses = yield* Effect.all(
        [
          Effect.exit(adapter.respondToRequest(session.threadId, requestId, "accept")),
          Effect.exit(adapter.respondToRequest(session.threadId, requestId, "decline")),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(responses.filter(Exit.isSuccess).length, 1);
      assert.equal(responses.filter(Exit.isFailure).length, 1);

      const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
      if (resolvedEvent._tag !== "Some" || resolvedEvent.value.type !== "request.resolved") {
        assert.fail("Expected request.resolved event");
        return;
      }
      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal(
        (permissionResult as PermissionResult).behavior,
        resolvedEvent.value.payload.decision === "accept" ? "allow" : "deny",
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("writes provider-native observability records when enabled", () => {
    const nativeEvents: Array<{
      event?: {
        provider?: string;
        method?: string;
        threadId?: string;
        turnId?: string;
      };
    }> = [];
    const nativeThreadIds: Array<string | null> = [];
    const harness = makeHarness({
      nativeEventLogger: {
        filePath: "memory://claude-native-events",
        write: (event, threadId) => {
          nativeEvents.push(event as (typeof nativeEvents)[number]);
          nativeThreadIds.push(threadId ?? null);
          return Effect.void;
        },
        close: () => Effect.void,
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      const turnCompletedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-native-log",
        uuid: "stream-native-log",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "hi",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-native-log",
        uuid: "result-native-log",
      } as unknown as SDKMessage);

      const turnCompleted = yield* Fiber.join(turnCompletedFiber);
      assert.equal(turnCompleted._tag, "Some");

      assert.equal(nativeEvents.length > 0, true);
      assert.equal(
        nativeEvents.some((record) => record.event?.provider === "claudeAgent"),
        true,
      );
      assert.equal(
        nativeEvents.some(
          (record) =>
            String(
              (record.event as { readonly providerThreadId?: string } | undefined)
                ?.providerThreadId,
            ) === "sdk-session-native-log",
        ),
        true,
      );
      assert.equal(
        nativeEvents.some((record) => String(record.event?.turnId) === String(turn.turnId)),
        true,
      );
      assert.equal(
        nativeEvents.some(
          (record) => record.event?.method === "claude/stream_event/content_block_delta/text_delta",
        ),
        true,
      );
      assert.equal(
        nativeThreadIds.every((threadId) => threadId === String(THREAD_ID)),
        true,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
});

describe("ClaudeAdapterLive forkThread", () => {
  let configDir: string;
  beforeEach(() => {
    configDir = mkdtempSync(path.join(os.tmpdir(), "claude-fork-config-"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(configDir, { recursive: true, force: true });
  });
  const SOURCE_SESSION_ID = "7f9c2f60-1111-4a2b-9c3d-8e5f6a7b8c9d";

  it.effect.each([
    { stopReason: "end_turn", selected: false },
    { stopReason: "max_tokens", selected: false },
    { stopReason: undefined, selected: false },
    { stopReason: "end_turn", selected: true },
  ])("pins external imports to the completed assistant uuid (%j)", ({ stopReason, selected }) => {
    const forkNativeSession = vi.fn(async () => ({ sessionId: "independent-copy" }));
    const layer = makeClaudeAdapterLive({
      forkNativeSession,
      readNativeSessionMessages: async () => [
        {
          type: "assistant",
          uuid: "completed-uuid",
          session_id: SOURCE_SESSION_ID,
          message: {
            ...(stopReason === undefined ? {} : { stop_reason: stopReason }),
            content: [{ type: "text", text: "Finished" }],
          },
          parent_tool_use_id: null,
          parent_agent_id: null,
        },
        ...(selected
          ? [
              {
                type: "assistant" as const,
                uuid: "future-uuid",
                session_id: SOURCE_SESSION_ID,
                message: {
                  stop_reason: "end_turn",
                  content: [{ type: "text", text: "Unseen later response" }],
                },
                parent_tool_use_id: null,
                parent_agent_id: null,
              },
            ]
          : []),
      ],
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const copied = yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        sourceCwd: "/repo/source",
        ...(selected ? { throughTurnId: TurnId.makeUnsafe("selected-turn") } : {}),
        sourceResumeCursor: {
          resume: SOURCE_SESSION_ID,
          ...(selected
            ? {
                turnBoundaries: [
                  {
                    turnId: "selected-turn",
                    sessionId: SOURCE_SESSION_ID,
                    assistantUuid: "completed-uuid",
                  },
                ],
              }
            : {}),
        },
        runtimeMode: "full-access",
        requireCompletedSource: true,
      });
      assert.deepEqual(forkNativeSession.mock.calls[0], [
        SOURCE_SESSION_ID,
        { dir: "/repo/source", upToMessageId: "completed-uuid" },
      ]);
      assert.equal((copied.resumeCursor as { resume: string }).resume, "independent-copy");
      assert.equal((yield* adapter.listSessions()).length, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    { stopReason: "max_tokens", content: [{ type: "tool_use", id: "pending" }] },
    { stopReason: null, content: [{ type: "text", text: "Still streaming" }] },
    { stopReason: undefined, content: [] },
  ])("rejects external import at an unfinished boundary (%j)", ({ stopReason, content }) => {
    const forkNativeSession = vi.fn(async () => ({ sessionId: "unexpected" }));
    const layer = makeClaudeAdapterLive({
      forkNativeSession,
      readNativeSessionMessages: async () => [
        {
          type: "assistant",
          uuid: "unfinished-uuid",
          session_id: SOURCE_SESSION_ID,
          message: { stop_reason: stopReason, content },
          parent_tool_use_id: null,
          parent_agent_id: null,
        },
      ],
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* Effect.result(
        adapter.forkThread!({
          sourceThreadId: THREAD_ID,
          threadId: RESUME_THREAD_ID,
          sourceCwd: "/repo/source",
          sourceResumeCursor: { resume: SOURCE_SESSION_ID },
          runtimeMode: "full-access",
          requireCompletedSource: true,
        }),
      );
      assert.equal(result._tag, "Failure");
      assert.equal(forkNativeSession.mock.calls.length, 0);
    }).pipe(Effect.provide(layer));
  });

  function makeForkLayer(
    forkNativeSession: NonNullable<ClaudeAdapterLiveOptions["forkNativeSession"]>,
  ) {
    return makeClaudeAdapterLive({ forkNativeSession }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );
  }

  it.effect("forks natively from the persisted cursor and drops source uuid pins", () => {
    const forkCalls: Array<{
      readonly sessionId: string;
      readonly options: { readonly dir?: string; readonly upToMessageId?: string } | undefined;
    }> = [];
    const layer = makeForkLayer(async (sessionId, options) => {
      forkCalls.push({ sessionId, options });
      return { sessionId: "forked-session-1" };
    });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
        sourceCwd: "/repo/source",
        sourceResumeCursor: {
          threadId: String(THREAD_ID),
          resume: SOURCE_SESSION_ID,
          resumeSessionAt: "assistant-uuid-9",
          turnCount: 4,
        },
      });

      assert.deepEqual(forkCalls, [
        {
          sessionId: SOURCE_SESSION_ID,
          options: { dir: "/repo/source", upToMessageId: "assistant-uuid-9" },
        },
      ]);
      // The SDK fork remaps message uuids, so the fork cursor must resume the
      // new session id without inheriting `resumeSessionAt` or tracked tasks.
      assert.deepEqual(result, {
        threadId: RESUME_THREAD_ID,
        resumeCursor: {
          threadId: RESUME_THREAD_ID,
          resume: "forked-session-1",
          turnCount: 4,
          processedTokenTotal: 0,
          tokenAccountingVersion: 1,
        },
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("refuses a native fork while the source turn is in flight", () => {
    const query = new FakeClaudeQuery();
    let forkCalls = 0;
    const layer = makeClaudeAdapterLive({
      createQuery: () => query,
      forkNativeSession: async () => {
        forkCalls += 1;
        return { sessionId: "unexpected" };
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "Long-running work",
        attachments: [],
      });

      const result = yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
        sourceResumeCursor: {
          threadId: String(THREAD_ID),
          resume: SOURCE_SESSION_ID,
        },
      }).pipe(Effect.result);

      assert.equal(forkCalls, 0);
      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") {
        return;
      }
      assert.instanceOf(result.failure, ProviderAdapterValidationError);
      if (result.failure instanceof ProviderAdapterValidationError) {
        assert.include(result.failure.issue, "turn in flight");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("forks through the chosen turn's native boundary instead of the latest point", () => {
    const forkCalls: Array<{ readonly upToMessageId?: string } | undefined> = [];
    const layer = makeForkLayer(async (_sessionId, options) => {
      forkCalls.push(options);
      return { sessionId: "forked-through-turn" };
    });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
        throughTurnId: TurnId.makeUnsafe("turn-apple"),
        sourceResumeCursor: {
          threadId: String(THREAD_ID),
          resume: SOURCE_SESSION_ID,
          resumeSessionAt: "assistant-banana",
          turnBoundaries: [
            {
              turnId: "turn-apple",
              sessionId: SOURCE_SESSION_ID,
              assistantUuid: "assistant-apple",
            },
            {
              turnId: "turn-banana",
              sessionId: SOURCE_SESSION_ID,
              assistantUuid: "assistant-banana",
            },
          ],
        },
      });

      assert.deepEqual(
        forkCalls.map((options) => options?.upToMessageId),
        ["assistant-apple"],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("refuses to fork at the latest point when the chosen turn has no boundary", () => {
    let forkCalls = 0;
    const layer = makeForkLayer(async () => {
      forkCalls += 1;
      return { sessionId: "unexpected" };
    });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
        throughTurnId: TurnId.makeUnsafe("turn-apple"),
        sourceResumeCursor: {
          threadId: String(THREAD_ID),
          resume: SOURCE_SESSION_ID,
          resumeSessionAt: "assistant-banana",
          // A boundary from another native session (e.g. before /clear) is not usable.
          turnBoundaries: [
            { turnId: "turn-apple", sessionId: "older-session", assistantUuid: "assistant-apple" },
          ],
        },
      }).pipe(Effect.result);

      assert.equal(forkCalls, 0);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.instanceOf(result.failure, ProviderAdapterValidationError);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("records completed turn boundaries for a later fork from an earlier turn", () => {
    const query = new FakeClaudeQuery();
    const forkCalls: Array<{ readonly upToMessageId?: string } | undefined> = [];
    const layer = makeClaudeAdapterLive({
      createQuery: () => query,
      forkNativeSession: async (_sessionId, options) => {
        forkCalls.push(options);
        return { sessionId: "forked-live" };
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const runTurn = (input: string, assistantUuid: string) =>
        Effect.gen(function* () {
          const completed = yield* adapter.streamEvents.pipe(
            Stream.takeUntil((event) => event.type === "turn.completed"),
            Stream.runCollect,
            Effect.forkChild,
          );
          const turn = yield* adapter.sendTurn({ threadId: THREAD_ID, input, attachments: [] });
          emitAssistantUsage(query, SOURCE_SESSION_ID, assistantUuid, "ok", { input_tokens: 1 });
          emitSuccessResult(query, SOURCE_SESSION_ID, `${assistantUuid}-result`, {
            input_tokens: 1,
          });
          yield* Fiber.join(completed);
          return turn.turnId;
        });
      const appleTurnId = yield* runTurn("Remember APPLE", "assistant-apple");
      const bananaTurnId = yield* runTurn("Remember BANANA", "assistant-banana");

      const thirdCompleted = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "Command with no assistant message",
        attachments: [],
      });
      emitSuccessResult(query, SOURCE_SESSION_ID, "no-assistant-result", { input_tokens: 0 });
      yield* Fiber.join(thirdCompleted);

      const cursor = (yield* adapter.listSessions())[0]?.resumeCursor as
        | { readonly turnBoundaries?: unknown }
        | undefined;
      assert.deepEqual(cursor?.turnBoundaries, [
        { turnId: appleTurnId, sessionId: SOURCE_SESSION_ID, assistantUuid: "assistant-apple" },
        { turnId: bananaTurnId, sessionId: SOURCE_SESSION_ID, assistantUuid: "assistant-banana" },
      ]);

      yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
        throughTurnId: appleTurnId,
      });
      assert.deepEqual(
        forkCalls.map((options) => options?.upToMessageId),
        ["assistant-apple"],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("keeps the larger persisted turnCount over a freshly resumed live context", () => {
    const query = new FakeClaudeQuery();
    const layer = makeClaudeAdapterLive({
      createQuery: () => query,
      forkNativeSession: async () => ({ sessionId: "forked-session-2" }),
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      // A live context restarts its turn log at [] on resume; the persisted
      // cumulative count must win.
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });

      const result = yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
        sourceResumeCursor: {
          threadId: String(THREAD_ID),
          resume: SOURCE_SESSION_ID,
          turnCount: 4,
        },
      });

      assert.deepEqual(result.resumeCursor, {
        threadId: RESUME_THREAD_ID,
        resume: "forked-session-2",
        turnCount: 4,
        processedTokenTotal: 0,
        tokenAccountingVersion: 1,
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("fails validation when the source has no resumable native cursor", () => {
    let forkCalls = 0;
    const layer = makeForkLayer(async () => {
      forkCalls += 1;
      return { sessionId: "unexpected" };
    });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
      }).pipe(Effect.result);

      assert.equal(forkCalls, 0);
      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") {
        return;
      }
      assert.deepEqual(
        result.failure,
        new ProviderAdapterValidationError({
          provider: "claudeAgent",
          operation: "forkThread",
          issue: "The source Claude session has no resumable native cursor.",
        }),
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect(
    "falls back for stopped account-scoped sessions instead of using the default store",
    () => {
      let forkCalls = 0;
      const layer = makeForkLayer(async () => {
        forkCalls += 1;
        return { sessionId: "unexpected" };
      });

      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const result = yield* adapter.forkThread!({
          sourceThreadId: THREAD_ID,
          threadId: RESUME_THREAD_ID,
          runtimeMode: "full-access",
          modelSelection: {
            provider: "claudeAgent",
            instanceId: "work",
            model: "claude-opus-4-8",
          },
          providerOptions: {
            claudeAgent: { homePath: "/tmp/claude-work" },
          },
          sourceResumeCursor: {
            threadId: String(THREAD_ID),
            resume: SOURCE_SESSION_ID,
          },
        }).pipe(Effect.result);

        assert.equal(forkCalls, 0);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure" && result.failure instanceof ProviderAdapterValidationError) {
          assert.include(result.failure.issue, "default SDK store");
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(layer),
      );
    },
  );

  it.effect("maps a native fork failure to a session/fork request error", () => {
    const layer = makeForkLayer(async () => {
      throw new Error("session file missing");
    });

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter.forkThread!({
        sourceThreadId: THREAD_ID,
        threadId: RESUME_THREAD_ID,
        runtimeMode: "full-access",
        sourceResumeCursor: {
          threadId: String(THREAD_ID),
          resume: SOURCE_SESSION_ID,
        },
      }).pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") {
        return;
      }
      assert.instanceOf(result.failure, ProviderAdapterRequestError);
      if (result.failure instanceof ProviderAdapterRequestError) {
        assert.equal(result.failure.method, "session/fork");
        assert.include(result.failure.detail, "session file missing");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });
});

describe("Claude explicit native compaction", () => {
  it.effect("discovery failure is provably rejected before dispatch", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
      vi.spyOn(harness.query, "supportedCommands").mockRejectedValue(
        new Error("Transient command discovery RPC failure"),
      );
      const failure = yield* adapter.startClaudeCompaction!({
        threadId: THREAD_ID,
        turnId: TurnId.makeUnsafe("review-compact"),
      }).pipe(Effect.flip);
      assert.isUndefined((yield* adapter.listSessions())[0]?.activeTurnId);
      assert.equal(failure._tag, "ProviderAdapterValidationError");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  const nativeSessionId = "21d6c45d-b52f-4d3b-a7b1-dcb6bc8d8ba1";
  const compactionTurnId = TurnId.makeUnsafe("native-compact-turn");

  for (const firstTurnKind of ["ordinary", "compaction"] as const) {
    it.effect(`settles ${firstTurnKind} state before publishing its terminal event`, () => {
      const harness = makeHarness();
      harness.query.supportedCommandList = [
        { name: "compact", description: "Compact context", argumentHint: "" },
      ];
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          resumeCursor: { resume: nativeSessionId },
        });
        const first = yield* firstTurnKind === "compaction"
          ? adapter.startClaudeCompaction!({ threadId: THREAD_ID, turnId: compactionTurnId })
          : adapter.sendTurn({ threadId: THREAD_ID, input: "First turn", attachments: [] });
        const nextTurnStarted = yield* Deferred.make<void>();
        const offer = Queue.offer;
        const publication = vi.spyOn(Queue, "offer").mockImplementation((queue, message) => {
          const offered = offer(queue, message);
          if (
            typeof message === "object" &&
            message !== null &&
            "type" in message &&
            message.type === "turn.completed" &&
            "turnId" in message &&
            message.turnId === first.turnId
          ) {
            // Publish the terminal, then hold its producer until its consumer
            // has inspected the session and dispatched the following turn.
            return offered.pipe(Effect.tap(() => Deferred.await(nextTurnStarted)));
          }
          return offered;
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => publication.mockRestore()));
        const continuation = yield* adapter.streamEvents.pipe(
          Stream.filter(
            (event) => event.type === "turn.completed" && event.turnId === first.turnId,
          ),
          Stream.take(1),
          Stream.runCollect,
          Effect.flatMap(([terminal]) =>
            Effect.gen(function* () {
              assert.equal(terminal?.type, "turn.completed");
              assert.equal(
                terminal?.type === "turn.completed" ? terminal.payload.contextCompacted : undefined,
                firstTurnKind === "compaction" ? true : undefined,
              );
              const [session] = yield* adapter.listSessions();
              assert.equal(session?.status, "ready");
              assert.isUndefined(session?.activeTurnId);
              assert.equal((session?.resumeCursor as { turnCount?: number })?.turnCount, 1);
              return yield* adapter.sendTurn({
                threadId: THREAD_ID,
                input: "Continue after the completed turn",
                attachments: [],
              });
            }),
          ),
          Effect.ensuring(Deferred.succeed(nextTurnStarted, undefined)),
          Effect.forkChild,
        );
        if (firstTurnKind === "compaction") {
          emitCompactionBoundary(harness.query, nativeSessionId, "settled-boundary");
        }
        emitSuccessResult(harness.query, nativeSessionId, "settled-first", {
          input_tokens: 11,
          output_tokens: 2,
        });
        const next = yield* Fiber.join(continuation);
        const completion = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.type === "turn.completed"),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        emitSuccessResult(harness.query, nativeSessionId, "settled-second", {});
        const [terminal] = yield* Fiber.join(completion);
        assert.equal(terminal?.turnId, next.turnId);
        const [session] = yield* adapter.listSessions();
        assert.equal(session?.status, "ready");
        assert.isUndefined(session?.activeTurnId);
        assert.equal((session?.resumeCursor as { turnCount?: number })?.turnCount, 2);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  for (const command of ["/compact", "/compact preserve the current investigation"]) {
    it.effect(
      `dispatches ordinary ${command} as a native command in Plan mode with Ultrathink`,
      () => {
        const harness = makeHarness();
        harness.query.supportedCommandList = [
          { name: "compact", description: "Compact context", argumentHint: "" },
        ];
        return Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          yield* adapter.startSession({
            threadId: THREAD_ID,
            runtimeMode: "full-access",
            resumeCursor: { resume: nativeSessionId },
          });
          const events = yield* adapter.streamEvents.pipe(
            Stream.filter((event) => event.type === "turn.completed"),
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          const started = yield* adapter.sendTurn({
            threadId: THREAD_ID,
            input: command,
            attachments: [],
            interactionMode: "plan",
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-sonnet-4-6",
              options: { effort: "ultrathink" },
            },
          });
          const prompt = yield* Effect.promise(() =>
            harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]().next(),
          );
          assert.deepEqual(prompt.value?.message.content, [{ type: "text", text: command }]);
          assert.deepEqual(harness.query.setPermissionModeCalls, []);
          emitCompactionBoundary(harness.query, nativeSessionId, "ordinary-boundary");
          emitSuccessResult(harness.query, nativeSessionId, "ordinary-result", {});
          const [completed] = yield* Fiber.join(events);
          assert.equal(completed?.turnId, started.turnId);
          assert.equal(completed?.payload.contextCompacted, true);
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
        );
      },
    );
  }

  it.effect("keeps concurrent discoveries for different Artifact opt-ins apart", () => {
    const harness = makeHarness();
    harness.query.supportedCommandList = [fakeSlashCommand("design"), fakeSlashCommand("slides")];
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const discover = (enableArtifacts: boolean) =>
        adapter.listCommands!({ provider: "claudeAgent", cwd: "/tmp/project", enableArtifacts });
      const [off, on] = yield* Effect.all([discover(false), discover(true)], {
        concurrency: "unbounded",
      });
      assert.equal(off.artifacts, "disabled");
      assert.equal(on.artifacts, "available");
      // A later lookup still answers for its own opt-in.
      assert.equal((yield* discover(false)).artifacts, "disabled");
      assert.equal((yield* discover(true)).artifacts, "available");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("does not borrow a session spawned with a different Artifact opt-in", () => {
    const harness = makeHarness();
    harness.query.supportedCommandList = [fakeSlashCommand("design"), fakeSlashCommand("slides")];
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        providerOptions: { claudeAgent: { enableArtifacts: true } },
      });
      // The setting was turned off afterwards: a thread-less lookup describes a
      // new session, which would not get Artifacts.
      const result = yield* adapter.listCommands!({
        provider: "claudeAgent",
        cwd: "/tmp/project",
        enableArtifacts: false,
      });
      assert.equal(result.artifacts, "disabled");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const enableArtifacts of [false, true]) {
    it.effect(`reports Claude artifact availability (setting ${enableArtifacts})`, () => {
      // One session per harness: the fake query is shared, so stopping a first
      // session would end the stream of a second one.
      const harness = makeHarness();
      harness.query.supportedCommandList = [fakeSlashCommand("design"), fakeSlashCommand("slides")];
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const discover = () =>
          adapter.listCommands!({
            provider: "claudeAgent",
            cwd: "/tmp/project",
            threadId: THREAD_ID,
          });
        yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          providerOptions: { claudeAgent: { enableArtifacts } },
        });
        assert.equal(
          harness.getLastCreateQueryInput()?.options.env?.CLAUDE_CODE_ARTIFACT,
          enableArtifacts ? "1" : undefined,
        );
        assert.equal((yield* discover()).artifacts, enableArtifacts ? "available" : "disabled");
        harness.query.supportedCommandList = [fakeSlashCommand("design")];
        const withoutSlides = yield* discover();
        assert.equal(withoutSlides.artifacts, enableArtifacts ? "unavailable" : "disabled");
        // Claude stopped listing `/slides`; it stays discoverable so the composer can
        // explain why, without duplicating the `/design` Claude still reports.
        assert.deepEqual(
          withoutSlides.commands.map((command) => command.name),
          ["design", "slides"],
        );
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  for (const { input, native, known } of [
    { input: "/design a settings screen", native: true, known: ["design"] },
    { input: "/stats", native: true, known: ["usage:stats"] },
    { input: "/frontend-design:frontend-design hero", native: true, known: [] },
    { input: "/etc is an odd directory", native: false, known: ["design"] },
    { input: "/Users/me/app.ts is broken", native: false, known: [] },
  ]) {
    it.effect(
      `keeps native slash commands at the payload start in Plan mode: ${input} (${known.length} known)`,
      () => {
        const harness = makeHarness();
        harness.query.supportedCommandList = known.map(fakeSlashCommand);
        return Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
          yield* adapter.sendTurn({
            threadId: THREAD_ID,
            input,
            attachments: [],
            interactionMode: "plan",
          });
          const prompt = yield* Effect.promise(() =>
            harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]().next(),
          );
          const text = prompt.value?.message.content[0]?.text ?? "";
          if (native) {
            assert.equal(text, input);
          } else {
            assert.include(text, "Synara plan mode is active.");
          }
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
        );
      },
    );
  }

  for (const scenario of [
    "success",
    "no-boundary",
    "foreign-boundary",
    "failed",
    "interrupted",
  ] as const) {
    it.effect(`verifies terminal compaction outcome: ${scenario}`, () => {
      const harness = makeHarness();
      harness.query.supportedCommandList = [
        { name: "compact", description: "Compact context", argumentHint: "" },
      ];
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          resumeCursor: { resume: nativeSessionId },
        });
        const events = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.type === "turn.completed"),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        const started = yield* adapter.startClaudeCompaction!({
          threadId: THREAD_ID,
          turnId: compactionTurnId,
        });
        assert.equal(started.turnId, compactionTurnId);
        const prompt = yield* Effect.promise(() =>
          harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]().next(),
        );
        assert.deepEqual(prompt.value?.message.content, [{ type: "text", text: "/compact" }]);
        if (scenario !== "no-boundary")
          emitCompactionBoundary(
            harness.query,
            scenario === "foreign-boundary" ? "foreign-session" : nativeSessionId,
            "explicit-boundary",
          );
        if (scenario === "failed") {
          harness.query.emit({
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            errors: ["Compaction failed"],
            session_id: nativeSessionId,
            uuid: "failed-compact",
            usage: {},
          } as unknown as SDKMessage);
        } else if (scenario === "interrupted") {
          yield* adapter.stopSession(THREAD_ID);
        } else emitSuccessResult(harness.query, nativeSessionId, "explicit-result", {});
        const [completed] = yield* Fiber.join(events);
        assert.equal(completed?.turnId, compactionTurnId);
        assert.equal(completed?.payload.contextCompacted, scenario === "success");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect("does not queue a prompt when native command discovery omits compact", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
      const result = yield* adapter.startClaudeCompaction!({
        threadId: THREAD_ID,
        turnId: compactionTurnId,
      }).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.isUndefined((yield* adapter.listSessions())[0]?.activeTurnId);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const discoveryOutcome of [
    "ready",
    "stop",
    "cancel",
    "cancel-before-discovery",
    "direct-cancel-before-discovery",
    "steer-cancel-before-discovery",
    "cancel-after-discovery",
    "cancel-during-progress",
    "cancel-with-followup",
    "cancel-with-followup-stop",
    "interrupt-publication",
  ] as const) {
    it.effect(
      discoveryOutcome === "stop"
        ? "does not dispatch compaction after a session stops during command discovery"
        : discoveryOutcome === "cancel"
          ? "cancels only compaction discovery and allows a retry in the same session"
          : discoveryOutcome === "steer-cancel-before-discovery"
            ? "honors steered compaction cancellation before adapter preparation registers"
            : discoveryOutcome === "direct-cancel-before-discovery"
              ? "honors direct compaction cancellation before adapter preparation registers"
              : discoveryOutcome === "cancel-before-discovery"
                ? "honors cancellation supplied before compaction discovery starts"
                : discoveryOutcome === "cancel-after-discovery"
                  ? "cancels compaction before enqueue while turn-start publication is delayed"
                  : discoveryOutcome === "cancel-during-progress"
                    ? "cancels compaction while its progress publication is stalled"
                    : discoveryOutcome === "cancel-with-followup"
                      ? "delivers the follow-up after cancelled compaction publication drains"
                      : discoveryOutcome === "cancel-with-followup-stop"
                        ? "cancels the follow-up publication wait when its session stops"
                        : discoveryOutcome === "interrupt-publication"
                          ? "settles a reserved compaction when its dispatch fiber is interrupted"
                          : "waits for cold Claude initialization before native compaction",
      () => {
        const harness = makeHarness();
        return Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          const discovery = yield* Deferred.make<ReturnType<typeof fakeSlashCommand>[]>();
          const publicationEntered = yield* Deferred.make<void>();
          const publicationReleased = yield* Deferred.make<void>();
          const delayedPublication =
            discoveryOutcome === "cancel-after-discovery" ||
            discoveryOutcome === "cancel-during-progress" ||
            discoveryOutcome === "cancel-with-followup" ||
            discoveryOutcome === "cancel-with-followup-stop" ||
            discoveryOutcome === "interrupt-publication";
          if (delayedPublication) {
            const offer = Queue.offer;
            const publication = vi.spyOn(Queue, "offer").mockImplementation((queue, event) => {
              const offered = offer(queue, event);
              if (
                typeof event === "object" &&
                event !== null &&
                "type" in event &&
                event.type ===
                  (discoveryOutcome === "cancel-during-progress" ||
                  discoveryOutcome === "cancel-with-followup" ||
                  discoveryOutcome === "cancel-with-followup-stop"
                    ? "item.updated"
                    : "turn.started")
              ) {
                return Deferred.succeed(publicationEntered, undefined).pipe(
                  Effect.andThen(Deferred.await(publicationReleased)),
                  Effect.andThen(offered),
                );
              }
              return offered;
            });
            yield* Effect.addFinalizer(() => Effect.sync(() => publication.mockRestore()));
          }
          vi.spyOn(harness.query, "supportedCommands").mockImplementation(() =>
            Effect.runPromise(Deferred.await(discovery)),
          );
          yield* adapter.startSession({
            threadId: THREAD_ID,
            runtimeMode: "full-access",
            resumeCursor: { resume: nativeSessionId },
          });
          const cancellationTerminal = delayedPublication
            ? yield* adapter.streamEvents.pipe(
                Stream.filter(
                  (event) => event.type === "turn.completed" && event.turnId === compactionTurnId,
                ),
                Stream.take(1),
                Stream.runHead,
                Effect.forkChild,
              )
            : undefined;
          const cancellation = yield* Deferred.make<void>();
          const cancelledBeforeDiscovery =
            discoveryOutcome === "cancel-before-discovery" ||
            discoveryOutcome === "direct-cancel-before-discovery" ||
            discoveryOutcome === "steer-cancel-before-discovery";
          if (cancelledBeforeDiscovery) {
            yield* Deferred.succeed(cancellation, undefined);
          }
          const input = {
            threadId: THREAD_ID,
            turnId: compactionTurnId,
            cancellation,
          };
          const operation = yield* (
            discoveryOutcome === "steer-cancel-before-discovery"
              ? adapter.steerTurn!(
                  {
                    threadId: THREAD_ID,
                    input: "/compact Preserve project decisions",
                    attachments: [],
                  },
                  { claudeCompactionCancellation: cancellation },
                )
              : discoveryOutcome === "direct-cancel-before-discovery"
                ? adapter.sendTurn(
                    {
                      threadId: THREAD_ID,
                      input: "/compact Preserve project decisions",
                      attachments: [],
                    },
                    { claudeCompactionCancellation: cancellation },
                  )
                : adapter.startClaudeCompaction!(input)
          ).pipe(Effect.result, Effect.forkChild);
          yield* TestClock.adjust("2 seconds");
          if (discoveryOutcome !== "ready") {
            if (delayedPublication) {
              yield* Deferred.succeed(discovery, [fakeSlashCommand("compact")]);
              yield* Deferred.await(publicationEntered);
            }
            if (discoveryOutcome === "stop") {
              yield* adapter.stopSession(THREAD_ID);
            } else if (discoveryOutcome === "interrupt-publication") {
              yield* Fiber.interrupt(operation);
            } else if (!cancelledBeforeDiscovery) {
              yield* adapter.cancelClaudeCompactionDiscovery?.(THREAD_ID) ?? Effect.void;
            }
            const stoppedOperation = yield* (
              discoveryOutcome === "interrupt-publication"
                ? Fiber.await(operation).pipe(Effect.asVoid)
                : Fiber.join(operation).pipe(Effect.asVoid)
            ).pipe(Effect.timeoutOption("1 second"), Effect.forkChild);
            yield* TestClock.adjust("1 second");
            const stoppedResult = yield* Fiber.join(stoppedOperation);
            if (delayedPublication && Option.isSome(stoppedResult)) {
              const pendingRetry = yield* adapter.startClaudeCompaction!({
                threadId: THREAD_ID,
                turnId: compactionTurnId,
              }).pipe(Effect.result);
              assert.equal(pendingRetry._tag, "Failure");
            }
            const followup =
              discoveryOutcome === "cancel-with-followup" ||
              discoveryOutcome === "cancel-with-followup-stop"
                ? yield* adapter
                    .sendTurn({
                      threadId: THREAD_ID,
                      input: "Continue the active task",
                      attachments: [],
                    })
                    .pipe(Effect.result, Effect.forkChild)
                : undefined;
            yield* TestClock.adjust(10);
            const settledBeforePublication = followup?.pollUnsafe();
            if (discoveryOutcome === "cancel-with-followup-stop") {
              yield* adapter.stopSession(THREAD_ID);
              const stoppedFollowup = yield* Fiber.join(followup!);
              assert.equal(stoppedFollowup._tag, "Failure");
              assert.lengthOf(yield* adapter.listSessions(), 0);
            }
            yield* Deferred.succeed(publicationReleased, undefined);
            yield* Deferred.succeed(discovery, [fakeSlashCommand("compact")]);
            assert.isTrue(Option.isSome(stoppedResult), "Compaction must settle without discovery");
            if (followup) {
              const result = yield* Fiber.join(followup);
              assert.isUndefined(settledBeforePublication);
              if (discoveryOutcome === "cancel-with-followup-stop") return;
              assert.equal(result._tag, "Success");
              assert.equal((yield* Fiber.join(operation))._tag, "Failure");
              if (cancellationTerminal) yield* Fiber.join(cancellationTerminal);
              const prompt = yield* Effect.promise(() =>
                harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]().next(),
              );
              assert.deepEqual(prompt.value?.message.content, [
                { type: "text", text: "Continue the active task" },
              ]);
              return;
            }
          } else {
            yield* Deferred.succeed(discovery, [fakeSlashCommand("compact")]);
          }
          const result =
            discoveryOutcome === "interrupt-publication" ? undefined : yield* Fiber.join(operation);
          if (discoveryOutcome === "interrupt-publication") {
            assert.isTrue(Exit.isFailure(yield* Fiber.await(operation)));
            assert.isUndefined((yield* adapter.listSessions())[0]?.activeTurnId);
          }
          if (cancellationTerminal) {
            const terminal = yield* Fiber.join(cancellationTerminal);
            assert.isTrue(Option.isSome(terminal));
            assert.deepInclude(Option.getOrUndefined(terminal), {
              type: "turn.completed",
              turnId: compactionTurnId,
            });
            if (Option.isSome(terminal) && terminal.value.type === "turn.completed") {
              assert.deepInclude(terminal.value.payload, {
                state: "interrupted",
                contextCompacted: false,
              });
            }
          }
          if (discoveryOutcome !== "ready") {
            if (result) assert.equal(result._tag, "Failure");
            if (result?._tag === "Failure") {
              assert.include(
                providerValidationIssue(result.failure),
                discoveryOutcome === "stop" ? "session changed" : "cancelled",
              );
            }
            if (discoveryOutcome === "stop") {
              assert.lengthOf(yield* adapter.listSessions(), 0);
              return;
            }
            const [session] = yield* adapter.listSessions();
            assert.equal(
              (session?.resumeCursor as { resume?: string } | undefined)?.resume,
              nativeSessionId,
            );
            assert.isUndefined(session?.activeTurnId);
            const retry = yield* adapter.startClaudeCompaction!({
              threadId: THREAD_ID,
              turnId: compactionTurnId,
            });
            assert.equal(retry.turnId, compactionTurnId);
          }
          if (discoveryOutcome === "ready") {
            assert.isDefined(result);
            assert.equal(
              result!._tag,
              "Success",
              result!._tag === "Failure" ? providerValidationIssue(result!.failure) : undefined,
            );
            if (result!._tag === "Success") assert.equal(result!.success.turnId, compactionTurnId);
          }
          const prompt = yield* Effect.promise(() =>
            harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]().next(),
          );
          assert.deepEqual(prompt.value?.message.content, [{ type: "text", text: "/compact" }]);
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
        );
      },
    );
  }

  it.effect("dispatches compaction using the first command discovery result", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        resumeCursor: { resume: nativeSessionId },
      });
      const repeatedLookup = yield* Deferred.make<ReturnType<typeof fakeSlashCommand>[]>();
      vi.spyOn(harness.query, "supportedCommands")
        .mockResolvedValueOnce([fakeSlashCommand("compact")])
        .mockImplementation(() => Effect.runPromise(Deferred.await(repeatedLookup)));
      const progress = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "item.updated" && event.payload.itemType === "context_compaction",
        ),
        Stream.take(1),
        Stream.runHead,
        Effect.forkChild,
      );
      const operation = yield* adapter.startClaudeCompaction!({
        threadId: THREAD_ID,
        turnId: compactionTurnId,
      }).pipe(Effect.forkChild);
      yield* Fiber.join(progress);
      const bounded = yield* Fiber.join(operation).pipe(
        Effect.timeoutOption("1 second"),
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(bounded);
      yield* Deferred.succeed(repeatedLookup, [fakeSlashCommand("compact")]);
      yield* Fiber.join(operation);
      assert.isTrue(Option.isSome(result), "Validated compaction must not wait on a second lookup");
      const prompt = yield* Effect.promise(() =>
        harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]().next(),
      );
      assert.deepEqual(prompt.value?.message.content, [{ type: "text", text: "/compact" }]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("bounds native command discovery without queueing a prompt", () => {
    const harness = makeHarness();
    harness.query.supportedCommandsNeverResolves = true;
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
      const operation = yield* adapter.startClaudeCompaction!({
        threadId: THREAD_ID,
        turnId: compactionTurnId,
      }).pipe(Effect.result, Effect.forkChild);
      yield* TestClock.adjust("5 seconds");
      const result = yield* Fiber.join(operation);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure")
        assert.include(providerValidationIssue(result.failure), "command discovery timed out");
      assert.isUndefined((yield* adapter.listSessions())[0]?.activeTurnId);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const entryPoint of ["cache-review", "direct", "steer"] as const) {
    it.effect(`preserves established settings during ${entryPoint} compaction`, () => {
      const harness = makeHarness();
      harness.query.supportedCommandList = [
        { name: "compact", description: "Compact context", argumentHint: "" },
      ];
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          resumeCursor: { resume: nativeSessionId },
          modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
        });
        const completed = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.type === "turn.completed"),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "Plan",
          attachments: [],
          interactionMode: "plan",
        });
        const prompts = harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]();
        yield* Effect.promise(() => prompts.next());
        emitSuccessResult(harness.query, nativeSessionId, "planned", {});
        yield* Fiber.join(completed);
        const permissionsBefore = [...harness.query.setPermissionModeCalls];
        const settingsBefore = [...harness.query.applyFlagSettingsCalls];
        const modelsBefore = [...harness.query.setModelCalls];
        const setModel = vi
          .spyOn(harness.query, "setModel")
          .mockRejectedValue(new Error("Native compaction must preserve the model"));
        const applySettings = vi
          .spyOn(harness.query, "applyFlagSettings")
          .mockRejectedValue(new Error("Native compaction must preserve settings"));
        const input = {
          threadId: THREAD_ID,
          input: "/compact Keep the active task",
          attachments: [],
          modelSelection: {
            provider: "claudeAgent" as const,
            model: "claude-sonnet-4-6",
            options: { thinking: true, effort: "max" as const, autoCompactWindow: "200k" },
          },
        };
        const result = yield* (
          entryPoint === "cache-review"
            ? adapter.startClaudeCompaction!({ threadId: THREAD_ID, turnId: compactionTurnId })
            : entryPoint === "direct"
              ? adapter.sendTurn(input)
              : adapter.steerTurn!(input)
        ).pipe(Effect.result);
        assert.equal(result._tag, "Success");
        assert.equal(setModel.mock.calls.length, 0);
        assert.equal(applySettings.mock.calls.length, 0);
        const prompt = yield* Effect.promise(() => prompts.next());
        assert.deepEqual(prompt.value?.message.content, [
          {
            type: "text",
            text: entryPoint === "cache-review" ? "/compact" : "/compact Keep the active task",
          },
        ]);
        assert.equal(harness.query.setModelCalls.length, modelsBefore.length);
        assert.deepEqual(harness.query.setPermissionModeCalls, permissionsBefore);
        assert.deepEqual(harness.query.applyFlagSettingsCalls, settingsBefore);
        assert.deepEqual(harness.query.setModelCalls, modelsBefore);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect(
    "rejects attachments on native compaction before creating a turn or reading files",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
        const result = yield* adapter
          .sendTurn({
            threadId: THREAD_ID,
            input: "/compact retain the plan",
            attachments: [
              {
                type: "image",
                id: "missing-image-12345678-1234-1234-1234-123456789abc",
                name: "diagram.png",
                mimeType: "image/png",
                sizeBytes: 4,
              },
            ],
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.instanceOf(result.failure, ProviderAdapterValidationError);
          assert.include(String(result.failure), "does not accept attachments");
        }
        assert.isUndefined((yield* adapter.listSessions())[0]?.activeTurnId);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  for (const pendingKind of ["approval", "user-input"] as const) {
    it.effect(`blocks ordinary compaction while a ${pendingKind} is pending`, () => {
      const harness = makeHarness();
      harness.query.supportedCommandList = [
        { name: "compact", description: "Compact context", argumentHint: "" },
      ];
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "approval-required" });
        const pending = yield* adapter.streamEvents.pipe(
          Stream.filter(
            (event) => event.type === "request.opened" || event.type === "user-input.requested",
          ),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        const callback = harness.getLastCreateQueryInput()!.options.canUseTool!;
        const permission = callback(
          pendingKind === "approval" ? "Bash" : "AskUserQuestion",
          pendingKind === "approval"
            ? { command: "pwd" }
            : {
                questions: [
                  {
                    question: "Continue?",
                    header: "Continue",
                    options: [
                      { label: "Yes", description: "Continue" },
                      { label: "No", description: "Stop" },
                    ],
                    multiSelect: false,
                  },
                ],
              },
          {
            signal: new AbortController().signal,
            toolUseID: "pending-tool",
            requestId: "pending-request",
          },
        );
        yield* Fiber.join(pending);
        const result = yield* adapter
          .sendTurn({ threadId: THREAD_ID, input: "/compact", attachments: [] })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        assert.isUndefined((yield* adapter.listSessions())[0]?.activeTurnId);
        const replacement = yield* adapter
          .startSession({
            threadId: THREAD_ID,
            runtimeMode: "approval-required",
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-fable-5-1",
              options: { autoCompactWindow: "200k" },
            },
          })
          .pipe(Effect.result);
        assert.equal(replacement._tag, "Failure");
        assert.equal(harness.query.closeCalls, 0);
        yield* adapter.stopSession(THREAD_ID);
        yield* Effect.promise(() => permission);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  for (const activeWork of [
    "turn",
    "tracked-task",
    "pending-todo",
    "workflow",
    "background",
  ] as const) {
    it.effect(`rejects compaction while shared work is active: ${activeWork}`, () => {
      const harness = makeHarness();
      harness.query.supportedCommandList = [
        { name: "compact", description: "Compact context", argumentHint: "" },
      ];
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          resumeCursor: {
            resume: nativeSessionId,
            ...(activeWork === "tracked-task" || activeWork === "pending-todo"
              ? {
                  trackedTasks: [
                    {
                      id: "shared-task",
                      subject: "Working",
                      status: activeWork === "pending-todo" ? "pending" : "in_progress",
                      blockedBy: [],
                    },
                  ],
                }
              : {}),
          },
        });
        const active =
          activeWork === "turn"
            ? yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Working", attachments: [] })
            : undefined;
        if (activeWork === "workflow") {
          const workflowStarted = yield* adapter.streamEvents.pipe(
            Stream.filter((event) => event.type === "task.started"),
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          harness.query.emit({
            type: "system",
            subtype: "task_started",
            task_id: "shared-workflow",
            task_type: "local_workflow",
            workflow_name: "spec",
            description: "Work in progress",
            session_id: nativeSessionId,
            uuid: "workflow-start",
          } as unknown as SDKMessage);
          yield* Fiber.join(workflowStarted);
        }
        if (activeWork === "background") {
          const noticed = yield* adapter.streamEvents.pipe(
            Stream.filter((event) => event.type === "runtime.warning"),
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          harness.query.emit({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [
              { task_id: "background-1", task_type: "local_agent", description: "Still working" },
            ],
            session_id: nativeSessionId,
            uuid: "background-start",
          } as unknown as SDKMessage);
          yield* Fiber.join(noticed);
        }
        const result = yield* adapter.startClaudeCompaction!({
          threadId: THREAD_ID,
          turnId: compactionTurnId,
        }).pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        const ordinaryResult = yield* adapter
          .sendTurn({ threadId: THREAD_ID, input: "/compact retain active work", attachments: [] })
          .pipe(Effect.result);
        assert.equal(ordinaryResult._tag, "Failure");
        if (activeWork === "turn") {
          const steerResult = yield* adapter.steerTurn!({
            threadId: THREAD_ID,
            input: "/compact",
            attachments: [],
          }).pipe(Effect.result);
          assert.equal(steerResult._tag, "Failure");
        }
        const replacement = yield* adapter
          .startSession({
            threadId: THREAD_ID,
            runtimeMode: "full-access",
            resumeCursor: (yield* adapter.listSessions())[0]?.resumeCursor,
            modelSelection: {
              provider: "claudeAgent",
              model: "claude-fable-5-1",
              options: { autoCompactWindow: "200k" },
            },
          })
          .pipe(Effect.result);
        assert.equal(
          replacement._tag,
          activeWork === "tracked-task" || activeWork === "pending-todo" ? "Success" : "Failure",
        );
        assert.equal(
          harness.query.closeCalls,
          activeWork === "tracked-task" || activeWork === "pending-todo" ? 1 : 0,
        );
        if (activeWork === "tracked-task" || activeWork === "pending-todo") {
          const cursor = (yield* adapter.listSessions())[0]?.resumeCursor as {
            resume: string;
            trackedTasks: unknown[];
          };
          assert.equal(cursor.resume, nativeSessionId);
          assert.equal(cursor.trackedTasks.length, 1);
          assert.include(cursor.trackedTasks[0], {
            id: "shared-task",
            subject: "Working",
            status: activeWork === "pending-todo" ? "pending" : "in_progress",
          });
        }
        assert.equal((yield* adapter.listSessions())[0]?.activeTurnId, active?.turnId);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }
});

describe("Claude cache preflight", () => {
  const nativeSessionId = "21d6c45d-b52f-4d3b-a7b1-dcb6bc8d8ba1";
  type SessionStartHook = NonNullable<
    NonNullable<ClaudeQueryOptions["hooks"]>["SessionStart"]
  >[number]["hooks"][number];
  const sessionStartHookOf = (options: ClaudeQueryOptions) =>
    options.hooks!.SessionStart![0]!.hooks[0]!;
  const callSessionStart = (
    hook: SessionStartHook,
    fields: Record<string, unknown> = {},
  ): Promise<unknown> =>
    hook(
      {
        hook_event_name: "SessionStart",
        session_id: nativeSessionId,
        source: "resume",
        transcript_path: "/tmp/fixture.jsonl",
        cwd: "/tmp",
        ...fields,
      } as Parameters<SessionStartHook>[0],
      undefined,
      { signal: new AbortController().signal },
    );
  const WARM_HOOK_FIELDS = {
    context_tokens: 120_000,
    seconds_since_last_response: 0,
    prompt_cache_likely_expired: false,
  };
  const resumedObservation = {
    nativeSessionId,
    lifecycleGeneration: "previous-generation",
    observedAt: "1970-01-01T00:00:00.000Z",
    lastResponseAt: "1970-01-01T00:00:00.000Z",
    contextTokens: 896542,
    ttlSeconds: 3600,
    state: "likely-warm" as const,
    source: "request-usage" as const,
  };

  for (const timing of ["early", "late"] as const) {
    for (const response of ["newer", "same"] as const) {
      it.effect(`reconciles ${timing} native warmth with the ${response} saved response`, () => {
        let hookResult: Promise<unknown> | undefined;
        const reportWarmCache = (options: ClaudeQueryOptions) =>
          callSessionStart(sessionStartHookOf(options), WARM_HOOK_FIELDS);
        const harness = makeMultiQueryHarness({
          onCreate: (options) => {
            if (timing === "early") hookResult = reportWarmCache(options);
          },
        });
        return Effect.gen(function* () {
          yield* TestClock.adjust("2 hours");
          const adapter = yield* ClaudeAdapter;
          const lastResponseAt =
            response === "same" ? "1970-01-01T02:00:00.000Z" : resumedObservation.lastResponseAt;
          yield* adapter.startSession({
            threadId: THREAD_ID,
            runtimeMode: "full-access",
            resumeCursor: {
              resume: nativeSessionId,
              claudeCache: {
                ...resumedObservation,
                observedAt: lastResponseAt,
                lastResponseAt,
                cacheReferenceAt: resumedObservation.observedAt,
                state: "likely-expired",
              },
            },
          });
          if (timing === "late") {
            hookResult = reportWarmCache(harness.createInputs[0]!.options);
          }
          yield* Effect.promise(() => hookResult!);
          const observation = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
          assert.equal(observation?.contextTokens, 120_000);
          assert.equal(
            assessClaudeCache(observation, Date.parse(observation!.observedAt) + 1000).state ===
              "likely-expired",
            response === "same",
          );
          const cursor = (yield* adapter.listSessions())[0]!.resumeCursor;
          yield* adapter.stopSession(THREAD_ID);
          yield* adapter.startSession({
            threadId: THREAD_ID,
            runtimeMode: "full-access",
            resumeCursor: cursor,
          });
          const restored = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
          assert.equal(
            assessClaudeCache(restored, Date.parse(restored!.observedAt) + 1000).state ===
              "likely-expired",
            response === "same",
          );
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
        );
      });
    }
  }

  for (const timing of ["early", "late"] as const) {
    for (const model of [undefined, "claude-opus-4-6"]) {
      it.effect(
        `identifies ${timing} model-less cache evidence using configured model ${model}`,
        () => {
          let hookResult: Promise<unknown> | undefined;
          const reportWarmCache = (options: ClaudeQueryOptions) =>
            callSessionStart(sessionStartHookOf(options), WARM_HOOK_FIELDS);
          const harness = makeHarness({
            onCreate: (options) => {
              if (timing === "early") hookResult = reportWarmCache(options);
            },
          });
          return Effect.gen(function* () {
            const adapter = yield* ClaudeAdapter;
            yield* adapter.startSession({
              threadId: THREAD_ID,
              runtimeMode: "full-access",
              ...(model ? { modelSelection: { provider: "claudeAgent" as const, model } } : {}),
              resumeCursor: { resume: nativeSessionId },
            });
            if (timing === "late") {
              hookResult = reportWarmCache(harness.getLastCreateQueryInput()!.options);
            }
            yield* Effect.promise(() => hookResult!);
            const observation = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
            assert.equal(observation?.model, model);
            assert.equal(observation?.contextTokens, 120_000);
            assert.equal(observation?.state, "likely-warm");
            const now = Date.parse(observation!.observedAt);
            assert.isFalse(
              assessClaudeCache(claudeCacheForModel(observation, model), now).requiresConfirmation,
            );
            assert.equal(
              assessClaudeCache(claudeCacheForModel(observation, "claude-sonnet-4-6"), now)
                .state === "likely-expired",
              model !== undefined,
            );
            assert.deepEqual(harness.query.setModelCalls, []);
            assert.deepEqual(harness.query.getContextUsageDetails, ["summary"]);
            const cursor = (yield* adapter.listSessions())[0]!.resumeCursor as Record<
              string,
              unknown
            >;
            assert.deepEqual(cursor.claudeCache, observation);
          }).pipe(
            Effect.provideService(Random.Random, makeDeterministicRandomService()),
            Effect.provide(harness.layer),
          );
        },
      );
    }
  }

  for (const update of ["early-hook", "late-hook", "model-change"] as const) {
    it.effect(`persists ${update} cache evidence across a restart before SDK messages`, () => {
      let created = 0;
      let hookResult: Promise<unknown> | undefined;
      const reportNativeCache = (options: ClaudeQueryOptions) =>
        callSessionStart(sessionStartHookOf(options), {
          context_tokens: 123456,
          prompt_cache_likely_expired: true,
        });
      const harness = makeMultiQueryHarness({
        onCreate: (options) => {
          created += 1;
          if (created === 1 && update === "early-hook") hookResult = reportNativeCache(options);
        },
      });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const modelSelection = {
          provider: "claudeAgent" as const,
          model: update === "model-change" ? "claude-sonnet-4-6" : "claude-opus-4-6",
        };
        const savedMetadata = {
          resume: nativeSessionId,
          resumeSessionAt: "21d6c45d-b52f-4d3b-a7b1-dcb6bc8d8ba2",
          turnCount: 7,
          processedTokenTotal: 1_000_000,
          tokenAccountingVersion: 1,
        };
        const started = yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          modelSelection,
          lifecycleGeneration: "first-generation",
          resumeCursor: {
            ...savedMetadata,
            claudeCache: { ...resumedObservation, model: "claude-opus-4-6" },
          },
        });
        if (update === "early-hook") yield* Effect.promise(() => hookResult!);
        if (update === "late-hook") {
          yield* Effect.promise(() => reportNativeCache(harness.createInputs[0]!.options));
        }
        const listed = (yield* adapter.listSessions())[0]!;
        const cursor = listed.resumeCursor as Record<string, unknown>;
        const expectedCache = {
          state: "likely-expired",
          source: update === "model-change" ? "local-estimate" : "session-start",
          contextTokens: update === "model-change" ? resumedObservation.contextTokens : 123456,
          lifecycleGeneration: "first-generation",
        };
        assert.deepInclude(cursor, savedMetadata);
        assert.deepInclude(cursor.claudeCache, expectedCache);
        if (update !== "late-hook") assert.deepEqual(started.resumeCursor, listed.resumeCursor);
        assert.equal(harness.queries[0]!.getContextUsageCalls, 0);

        yield* adapter.stopSession(THREAD_ID);
        const restarted = yield* adapter.startSession({
          threadId: THREAD_ID,
          runtimeMode: "full-access",
          modelSelection,
          lifecycleGeneration: "second-generation",
          resumeCursor: cursor,
        });
        const restartedCursor = restarted.resumeCursor as Record<string, unknown>;
        assert.deepInclude(restartedCursor, savedMetadata);
        const previousProcess = (cursor.claudeCache as { processId?: string }).processId;
        const restartedProcess = (restartedCursor.claudeCache as { processId?: string }).processId;
        assert.isString(previousProcess);
        assert.isString(restartedProcess);
        assert.notEqual(restartedProcess, previousProcess);

        assert.deepInclude(restartedCursor.claudeCache, {
          ...expectedCache,
          lifecycleGeneration: "second-generation",
        });
        assert.equal(harness.queries[1]!.getContextUsageCalls, 0);
        const observation = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
        assert.equal(observation?.state, "likely-expired");
        assert.deepInclude((yield* adapter.listSessions())[0]!.resumeCursor, savedMetadata);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect(
    "buffers an early startup hook without injecting context or replacing PreToolUse",
    () => {
      let hookResult: Promise<unknown> | undefined;
      const harness = makeHarness({
        onCreate: (options) => {
          const hook = options.hooks?.SessionStart?.[0]?.hooks[0];
          assert.ok(hook);
          assert.ok(options.hooks?.PreToolUse?.[0]?.hooks[0]);
          hookResult = callSessionStart(hook, {
            session_id: options.sessionId!,
            context_tokens: 896542,
            seconds_since_last_response: 15000,
            prompt_cache_likely_expired: true,
          });
        },
      });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
        assert.deepEqual(yield* Effect.promise(() => hookResult!), {});
        let delivered = false;
        const iterator = harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]();
        void iterator.next().then(() => {
          delivered = true;
        });
        const observation = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
        assert.equal(observation?.state, "likely-expired");
        assert.equal(observation?.contextTokens, 896542);
        assert.equal(delivered, false);
        assert.deepEqual(harness.query.getContextUsageDetails, ["summary"]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("keeps one query identity across hook-less estimates, requests and compaction", () => {
    const harness = makeHarness();
    harness.query.setContextUsageResponse({
      apiUsage: null,
      categories: [],
      totalTokens: 120,
      maxTokens: 200000,
      rawMaxTokens: 200000,
      percentage: 0.06,
      gridRows: [],
      model: "claude-sonnet-5",
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      autoCompactThreshold: 160000,
      isAutoCompactEnabled: true,
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        lifecycleGeneration: "reused-generation",
        resumeCursor: { resume: nativeSessionId },
      });
      const initial = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
      assert.equal(initial?.source, "local-estimate");
      assert.isString(initial?.processId);
      const requestUsage = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "thread.token-usage.updated"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Continue", attachments: [] });
      emitAssistantUsage(
        harness.query,
        nativeSessionId,
        "fallback-request",
        "reply",
        { input_tokens: 10 },
        "fallback-message",
      );
      const [request] = yield* Fiber.join(requestUsage);
      if (request?.type === "thread.token-usage.updated") {
        assert.equal(request.payload.usage.claudeCache?.processId, initial?.processId);
      }
      const boundary = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) => event.type === "thread.state.changed" && event.payload.state === "compacted",
        ),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      emitCompactionBoundary(harness.query, nativeSessionId, "fallback-compact");
      yield* Fiber.join(boundary);
      const afterCompaction = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
      assert.equal(afterCompaction?.source, "local-estimate");
      assert.equal(afterCompaction?.processId, initial?.processId);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("uses durable response evidence after a restart when SessionStart is absent", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        lifecycleGeneration: "current-generation",
        resumeCursor: { resume: nativeSessionId, claudeCache: resumedObservation },
      });
      const observation = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
      assert.equal(observation?.nativeSessionId, nativeSessionId);
      assert.equal(observation?.lifecycleGeneration, "current-generation");
      assert.equal(observation?.lastResponseAt, resumedObservation.lastResponseAt);
      assert.equal(observation?.ttlSeconds, 3600);
      const cursor = (yield* adapter.listSessions())[0]!.resumeCursor as { claudeCache?: unknown };
      assert.deepEqual(cursor.claudeCache, observation);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("accepts fresh native resume metadata over restored request evidence", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        resumeCursor: { resume: nativeSessionId, claudeCache: resumedObservation },
      });
      const hook = sessionStartHookOf(harness.getLastCreateQueryInput()!.options);
      yield* Effect.promise(() =>
        callSessionStart(hook, { context_tokens: 800001, prompt_cache_likely_expired: true }),
      );
      const observation = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
      assert.equal(observation?.source, "session-start");
      assert.equal(observation?.contextTokens, 800001);
      assert.equal(observation?.state, "likely-expired");
      assert.equal(observation?.ttlSeconds, 3600);
      const processId = (observation as unknown as Record<string, unknown>).processId;
      assert.isString(processId);
      yield* TestClock.adjust("1 second");
      yield* Effect.promise(() => callSessionStart(hook, { context_tokens: 800002 }));
      const repeated = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
      assert.notEqual(repeated?.observedAt, observation?.observedAt);
      assert.equal((repeated as unknown as Record<string, unknown>).processId, processId);
      assert.equal(repeated?.contextTokens, 800002);
      const requestUsage = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "thread.token-usage.updated"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Continue", attachments: [] });
      emitAssistantUsage(
        harness.query,
        nativeSessionId,
        "process-identity",
        "reply",
        { input_tokens: 10 },
        "process-request",
      );
      const [request] = yield* Fiber.join(requestUsage);
      assert.equal(request?.type, "thread.token-usage.updated");
      if (request?.type === "thread.token-usage.updated") {
        assert.equal(request.payload.usage.claudeCache?.processId, processId);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("does not restore pre-compaction cache metadata from a sparse startup hook", () => {
    const harness = makeHarness();
    harness.query.supportedCommandList = [
      { name: "compact", description: "Compact context", argumentHint: "" },
    ];
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        resumeCursor: {
          resume: nativeSessionId,
          claudeCache: resumedObservation,
          processedTokenTotal: 0,
          tokenAccountingVersion: 1,
        },
      });
      const beforeCompaction = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "/compact", attachments: [] });
      const boundary = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) => event.type === "thread.state.changed" && event.payload.state === "compacted",
        ),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      emitCompactionBoundary(harness.query, nativeSessionId, "cache-boundary");
      yield* Fiber.join(boundary);
      const hook = sessionStartHookOf(harness.getLastCreateQueryInput()!.options);
      yield* Effect.promise(() => callSessionStart(hook, { source: "compact" }));
      const observation = yield* adapter.getClaudeCacheObservation!(THREAD_ID);
      assert.equal(observation?.state, "unknown");
      assert.isUndefined(observation?.contextTokens);
      assert.isUndefined(observation?.lastResponseAt);
      assert.isUndefined(observation?.ttlSeconds);
      assert.isString(observation?.processId);
      assert.equal(observation?.processId, beforeCompaction?.processId);
      const settledUsage = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "thread.token-usage.updated"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      emitSuccessResult(harness.query, nativeSessionId, "compact-result", {
        input_tokens: 11,
        output_tokens: 2,
      });
      const [usage] = yield* Fiber.join(settledUsage);
      assert.equal(usage?.type, "thread.token-usage.updated");
      if (usage?.type === "thread.token-usage.updated") {
        // The sparse hook is still persisted by the accounting-only result.
        // Stats must distinguish this same-process hook from a native restart.
        assert.deepInclude(usage.payload.usage.claudeCache, {
          source: "session-start",
          processId: observation?.processId,
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("ignores a retired process's late hook and mismatched persisted identity", () => {
    const harness = makeMultiQueryHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        resumeCursor: { resume: nativeSessionId },
      });
      const oldHook = sessionStartHookOf(harness.createInputs[0]!.options);
      yield* adapter.startSession({
        threadId: THREAD_ID,
        runtimeMode: "full-access",
        resumeCursor: {
          resume: nativeSessionId,
          claudeCache: { ...resumedObservation, nativeSessionId: "another-session" },
        },
      });
      yield* Effect.promise(() =>
        callSessionStart(oldHook, { context_tokens: 999999, prompt_cache_likely_expired: true }),
      );
      assert.isUndefined(yield* adapter.getClaudeCacheObservation!(THREAD_ID));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
});

function trackingToolResult(toolUseId: string, text: string) {
  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    content: [{ type: "text", text }],
  };
}

function isRootEvent(event: ProviderRuntimeEvent): boolean {
  return event.providerRefs?.providerThreadId === undefined;
}

function onChild(event: ProviderRuntimeEvent, toolUseId: string): boolean {
  return event.providerRefs?.providerThreadId === toolUseId;
}

function payloadRecord(event: ProviderRuntimeEvent): Record<string, unknown> {
  return event.payload as unknown as Record<string, unknown>;
}

function detailTaskIds(event: ProviderRuntimeEvent): string[] {
  const detail = payloadRecord(event).detail as { tasks?: Array<{ task_id: string }> };
  return (detail?.tasks ?? []).map((task) => task.task_id);
}

function taskIdOf(event: ProviderRuntimeEvent): string {
  return String(payloadRecord(event).taskId ?? "");
}

function startTrackingSession(adapter: ClaudeAdapterShape) {
  return Effect.gen(function* () {
    const session = yield* adapter.startSession({
      threadId: THREAD_ID,
      provider: "claudeAgent",
      runtimeMode: "full-access",
    });
    yield* adapter.sendTurn({ threadId: session.threadId, input: "delegate", attachments: [] });
    return session;
  });
}

describe("Claude subagent tracking", () => {
  const SESSION = "sdk-session-subagent-tracking";
  let uuidCounter = 0;
  const nextUuid = () => `tracking-${(uuidCounter += 1)}`;

  const rootToolUse = (index: number, id: string, name: string, input: Record<string, unknown>) =>
    ({
      type: "stream_event",
      session_id: SESSION,
      uuid: nextUuid(),
      parent_tool_use_id: null,
      event: {
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id, name, input },
      },
    }) as unknown as SDKMessage;

  const system = (subtype: string, fields: Record<string, unknown>) =>
    ({
      type: "system",
      subtype,
      session_id: SESSION,
      uuid: nextUuid(),
      ...fields,
    }) as unknown as SDKMessage;

  const subagentAssistant = (parent: string, content: ReadonlyArray<Record<string, unknown>>) =>
    ({
      type: "assistant",
      session_id: SESSION,
      uuid: nextUuid(),
      parent_tool_use_id: parent,
      message: {
        id: `msg-${nextUuid()}`,
        content,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    }) as unknown as SDKMessage;

  const userMessage = (
    parent: string | null,
    content: ReadonlyArray<Record<string, unknown>>,
    toolUseResult?: Record<string, unknown>,
  ) =>
    ({
      type: "user",
      session_id: SESSION,
      uuid: nextUuid(),
      parent_tool_use_id: parent,
      message: { role: "user", content },
      ...(toolUseResult ? { tool_use_result: toolUseResult } : {}),
    }) as unknown as SDKMessage;

  const success = () =>
    ({
      type: "result",
      subtype: "success",
      is_error: false,
      errors: [],
      session_id: SESSION,
      uuid: nextUuid(),
    }) as unknown as SDKMessage;

  it.effect("keeps a subagent's background work and nested subagents off the parent thread", () => {
    const harness = makeHarness();
    const OUTER = "toolu_outer";
    const INNER = "toolu_inner";
    const BG_BASH = "toolu_outer_bg_bash";
    const INNER_BASH = "toolu_inner_bash";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);

      for (const message of [
        rootToolUse(0, OUTER, "Agent", {
          description: "Outer worker",
          prompt: "Run the background command, then spawn Inner.",
          subagent_type: "worker-low",
        }),
        system("task_started", {
          task_id: "task-outer",
          tool_use_id: OUTER,
          task_type: "local_agent",
          subagent_type: "worker-low",
          spawn_depth: 1,
          is_backgrounded: false,
          description: "Outer worker",
        }),
        userMessage(OUTER, [
          { type: "text", text: "Run the background command, then spawn Inner." },
        ]),
        subagentAssistant(OUTER, [
          {
            type: "tool_use",
            id: BG_BASH,
            name: "Bash",
            input: {
              command: "sleep 3 && echo bg",
              description: "Sleep briefly then echo bg",
              run_in_background: true,
            },
          },
        ]),
        system("task_progress", {
          task_id: "task-outer",
          tool_use_id: OUTER,
          description: "Running Sleep briefly then echo bg",
          last_tool_name: "Bash",
          usage: { total_tokens: 10, tool_uses: 1, duration_ms: 100 },
        }),
        subagentAssistant(OUTER, [
          {
            type: "tool_use",
            id: INNER,
            name: "Agent",
            input: { description: "Inner worker", prompt: "Run echo nested." },
          },
        ]),
        system("background_tasks_changed", {
          tasks: [{ task_id: "task-inner", task_type: "local_agent", description: "Inner worker" }],
        }),
        system("task_started", {
          task_id: "task-inner",
          tool_use_id: INNER,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          spawn_depth: 2,
          is_backgrounded: true,
          description: "Inner worker",
        }),
        userMessage(OUTER, [trackingToolResult(INNER, "Async agent launched successfully.")], {
          status: "async_launched",
          agentId: "task-inner",
        }),
        userMessage(INNER, [{ type: "text", text: "Run echo nested." }]),
        subagentAssistant(INNER, [
          {
            type: "tool_use",
            id: INNER_BASH,
            name: "Bash",
            input: { command: "echo nested", description: "Echo the word nested" },
          },
        ]),
        system("task_progress", {
          task_id: "task-inner",
          tool_use_id: INNER,
          description: "Running Echo the word nested",
          last_tool_name: "Bash",
          usage: { total_tokens: 10, tool_uses: 1, duration_ms: 100 },
        }),
        system("background_tasks_changed", {
          tasks: [
            { task_id: "task-inner", task_type: "local_agent", description: "Inner worker" },
            {
              task_id: "bash-bg",
              task_type: "local_bash",
              description: "Sleep briefly then echo bg",
            },
          ],
        }),
        system("task_started", {
          task_id: "bash-bg",
          tool_use_id: BG_BASH,
          task_type: "local_bash",
          is_backgrounded: true,
          description: "Sleep briefly then echo bg",
        }),
        userMessage(OUTER, [
          trackingToolResult(BG_BASH, "Command running in background with ID: bash-bg."),
        ]),
        userMessage(INNER, [trackingToolResult(INNER_BASH, "nested")]),
        subagentAssistant(INNER, [{ type: "text", text: "The output is nested." }]),
        system("task_updated", { task_id: "task-inner", patch: { status: "completed" } }),
        system("task_notification", {
          task_id: "task-inner",
          tool_use_id: INNER,
          status: "completed",
          output_file: "/tmp/inner.out",
          summary: "The output is nested.",
        }),
        system("background_tasks_changed", {
          tasks: [
            {
              task_id: "bash-bg",
              task_type: "local_bash",
              description: "Sleep briefly then echo bg",
            },
          ],
        }),
        system("task_updated", { task_id: "bash-bg", patch: { status: "completed" } }),
        system("task_notification", {
          task_id: "bash-bg",
          tool_use_id: BG_BASH,
          status: "completed",
          output_file: "/tmp/bash.out",
          summary: "Background command completed.",
        }),
        system("background_tasks_changed", { tasks: [] }),
        subagentAssistant(OUTER, [{ type: "text", text: "Both outputs are in." }]),
        system("task_updated", { task_id: "task-outer", patch: { status: "completed" } }),
        system("task_notification", {
          task_id: "task-outer",
          tool_use_id: OUTER,
          status: "completed",
          output_file: "/tmp/outer.out",
          summary: "Both outputs are in.",
        }),
        userMessage(null, [trackingToolResult(OUTER, "Both outputs are in.")], {
          status: "completed",
          agentId: "task-outer",
        }),
        success(),
      ]) {
        harness.query.emit(message);
      }

      const events = Array.from(yield* Fiber.join(eventsFiber));
      const rootEvents = events.filter(isRootEvent);
      const outerEvents = events.filter((event) => onChild(event, OUTER));
      const innerEvents = events.filter((event) => onChild(event, INNER));

      // The parent only hears about its own subagent's lifecycle.
      assert.deepEqual(
        rootEvents.filter((event) => event.type === "runtime.warning").map(detailTaskIds),
        [],
      );
      assert.deepEqual(
        rootEvents
          .filter((event) => event.type.startsWith("task."))
          .map((event) => taskIdOf(event))
          .filter((taskId) => taskId !== "task-outer"),
        [],
      );
      const outerProgress = rootEvents.find((event) => event.type === "task.progress");
      assert.isDefined(outerProgress);
      assert.equal(payloadRecord(outerProgress!).toolUseId, OUTER);
      assert.equal(payloadRecord(outerProgress!).subagentTitle, "Outer worker");
      assert.equal(
        rootEvents.some(
          (event) =>
            event.type === "content.delta" && String(payloadRecord(event).delta).includes("nested"),
        ),
        false,
      );
      assert.equal(
        rootEvents.some((event) => event.providerRefs?.providerItemId === INNER_BASH),
        false,
      );

      // The outer subagent's own background work and nested spawn land on its thread.
      assert.deepEqual(
        outerEvents
          .filter((event) => event.type === "runtime.warning")
          .map((event) => payloadRecord(event).message),
        ["Inner worker", "Sleep briefly then echo bg"],
      );
      assert.deepEqual(
        outerEvents
          .filter((event) => event.type === "task.started" || event.type === "task.completed")
          .map((event) => `${event.type}:${taskIdOf(event)}`),
        [
          "task.started:task-inner",
          "task.started:bash-bg",
          "task.completed:task-inner",
          "task.completed:bash-bg",
        ],
      );
      assert.equal(
        outerEvents.some(
          (event) => event.type === "task.progress" && payloadRecord(event).toolUseId === INNER,
        ),
        true,
      );
      // Briefs are surfaced on each child thread as user messages from the launcher.
      const briefOf = (childEvents: ProviderRuntimeEvent[]) =>
        childEvents
          .filter(
            (event) =>
              event.type === "item.completed" && payloadRecord(event).itemType === "user_message",
          )
          .map((event) => payloadRecord(event).detail);
      assert.deepEqual(briefOf(outerEvents), ["Run the background command, then spawn Inner."]);
      assert.deepEqual(briefOf(innerEvents), ["Run echo nested."]);

      // The nested subagent's own conversation runs on its own child thread.
      assert.equal(
        innerEvents.some(
          (event) =>
            event.type === "content.delta" &&
            String(payloadRecord(event).delta).includes("The output is nested."),
        ),
        true,
      );
      assert.equal(
        innerEvents.some(
          (event) =>
            event.type === "item.started" && event.providerRefs?.providerItemId === INNER_BASH,
        ),
        true,
      );
      assert.equal(
        innerEvents.every((event) => event.providerRefs?.providerParentThreadId === THREAD_ID),
        true,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "routes a subagent's descriptionless background Bash notice to its child thread via parent_task_id or raw command and retires it there on Stop",
    () => {
      const harness = makeHarness();
      const OUTER = "toolu_outer_bash_owner";
      const BG_WITH_PARENT = "toolu_bg_with_parent";
      const BG_BY_COMMAND = "toolu_bg_by_command";
      const cmdWithParent = "cd /repo/apple && xcodebuild build";
      const cmdByFallback = "cd /repo/apple && swift test";
      return Effect.gen(function* () {
        const events = yield* eventsThroughStop(
          harness,
          [
            rootToolUse(0, OUTER, "Agent", {
              description: "Outer worker",
              prompt: "Run two background commands without descriptions.",
            }),
            system("task_started", {
              task_id: "task-outer-bash",
              tool_use_id: OUTER,
              task_type: "local_agent",
              subagent_type: "worker-high",
              spawn_depth: 1,
              is_backgrounded: true,
              description: "Outer worker",
            }),
            system("background_tasks_changed", {
              tasks: [
                {
                  task_id: "task-outer-bash",
                  task_type: "local_agent",
                  description: "Outer worker",
                },
              ],
            }),
            userMessage(OUTER, [
              { type: "text", text: "Run two background commands without descriptions." },
            ]),
            subagentAssistant(OUTER, [
              {
                type: "tool_use",
                id: BG_WITH_PARENT,
                name: "Bash",
                input: { command: cmdWithParent, run_in_background: true },
              },
            ]),
            // SDK emits background_tasks_changed before task_started with parent_task_id
            // and the raw command as description (no tool.input.description set).
            system("background_tasks_changed", {
              tasks: [
                {
                  task_id: "task-outer-bash",
                  task_type: "local_agent",
                  description: "Outer worker",
                },
                {
                  task_id: "bash-parent-id",
                  task_type: "local_bash",
                  description: cmdWithParent,
                  parent_task_id: "task-outer-bash",
                },
              ],
            }),
            system("task_started", {
              task_id: "bash-parent-id",
              tool_use_id: BG_WITH_PARENT,
              task_type: "local_bash",
              is_backgrounded: true,
              description: cmdWithParent,
            }),
            userMessage(OUTER, [
              trackingToolResult(BG_WITH_PARENT, "Command running in background."),
            ]),
            // Also verify matching by raw command when parent_task_id is omitted.
            subagentAssistant(OUTER, [
              {
                type: "tool_use",
                id: BG_BY_COMMAND,
                name: "Bash",
                input: { command: cmdByFallback, run_in_background: true },
              },
            ]),
            system("background_tasks_changed", {
              tasks: [
                {
                  task_id: "task-outer-bash",
                  task_type: "local_agent",
                  description: "Outer worker",
                },
                {
                  task_id: "bash-parent-id",
                  task_type: "local_bash",
                  description: cmdWithParent,
                  parent_task_id: "task-outer-bash",
                },
                {
                  task_id: "bash-cmd-fallback",
                  task_type: "local_bash",
                  description: cmdByFallback,
                },
              ],
            }),
            system("task_started", {
              task_id: "bash-cmd-fallback",
              tool_use_id: BG_BY_COMMAND,
              task_type: "local_bash",
              is_backgrounded: true,
              description: cmdByFallback,
            }),
          ],
          (event) => event.type === "task.started" && taskIdOf(event) === "bash-cmd-fallback",
        );

        const rootWarnings = events
          .filter((event) => isRootEvent(event) && event.type === "runtime.warning")
          .flatMap(detailTaskIds);
        assert.deepEqual(rootWarnings, ["task-outer-bash"]);

        const outerWarnings = events
          .filter((event) => onChild(event, OUTER) && event.type === "runtime.warning")
          .map((event) => payloadRecord(event).message);
        assert.deepEqual(outerWarnings, [cmdWithParent, cmdByFallback]);

        // On Stop, the subagent's own background Bash tasks retire on the subagent's
        // child thread rather than leaking or leaving open entries there.
        assert.deepEqual(taskCompletions(events), [
          { taskId: "task-outer-bash", status: "stopped", toolUseId: OUTER, onRoot: true },
          { taskId: "bash-parent-id", status: "stopped", toolUseId: undefined, onRoot: false },
          { taskId: "bash-cmd-fallback", status: "stopped", toolUseId: undefined, onRoot: false },
        ]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("records a background subagent's failure on its launching tool call", () => {
    const harness = makeHarness();
    const BG = "toolu_background_agent";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && onChild(event, BG)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);

      for (const message of [
        rootToolUse(0, BG, "Agent", {
          description: "Background job",
          prompt: "Do the slow thing.",
          run_in_background: true,
        }),
        system("task_started", {
          task_id: "task-bg",
          tool_use_id: BG,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          is_backgrounded: true,
          description: "Background job",
        }),
        userMessage(null, [trackingToolResult(BG, "Async agent launched successfully.")], {
          status: "async_launched",
          agentId: "task-bg",
        }),
        success(),
        subagentAssistant(BG, [{ type: "text", text: "Working on it." }]),
        system("task_notification", {
          task_id: "task-bg",
          tool_use_id: BG,
          status: "failed",
          output_file: "/tmp/bg.out",
          summary: "It broke.",
        }),
      ]) {
        harness.query.emit(message);
      }

      const events = Array.from(yield* Fiber.join(eventsFiber));
      const rootTurnId = events.find(
        (event) => event.type === "turn.started" && isRootEvent(event),
      )?.turnId;
      const finalState = events
        .filter(
          (event) =>
            isRootEvent(event) &&
            event.type === "item.updated" &&
            event.providerRefs?.providerItemId === BG,
        )
        .map((event) => {
          const data = payloadRecord(event).data as {
            agentStates?: Record<string, { status: string }>;
          };
          return { status: data.agentStates?.[BG]?.status, turnId: event.turnId };
        })
        .find((entry) => entry.status !== undefined);
      assert.deepEqual(finalState, { status: "failed", turnId: rootTurnId });
      const childCompleted = events.find(
        (event) => event.type === "turn.completed" && onChild(event, BG),
      );
      assert.equal(payloadRecord(childCompleted!).state, "failed");
      // A background spawn never forwards its prompt; the launching call supplies the brief.
      assert.deepEqual(
        events
          .filter(
            (event) =>
              onChild(event, BG) &&
              event.type === "item.completed" &&
              payloadRecord(event).itemType === "user_message",
          )
          .map((event) => payloadRecord(event).detail),
        ["Do the slow thing."],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  // Feeds `messages`, waits for the event `ready` names (the one the last
  // message produces), then stops the session and returns every event.
  const eventsThroughStop = (
    harness: ReturnType<typeof makeHarness>,
    messages: ReadonlyArray<SDKMessage>,
    ready: (event: ProviderRuntimeEvent) => boolean,
  ) =>
    Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const settled = yield* Deferred.make<void>();
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.tap((event) => (ready(event) ? Deferred.succeed(settled, undefined) : Effect.void)),
        Stream.takeUntil((event) => event.type === "session.exited"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);
      for (const message of messages) {
        harness.query.emit(message);
      }
      yield* Deferred.await(settled);
      yield* adapter.stopSession(THREAD_ID);
      return Array.from(yield* Fiber.join(eventsFiber));
    });

  const taskCompletions = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
    events
      .filter((event) => event.type === "task.completed")
      .map((event) => ({
        taskId: taskIdOf(event),
        status: payloadRecord(event).status,
        toolUseId: payloadRecord(event).toolUseId,
        onRoot: isRootEvent(event),
      }));

  const isRootTurnCompleted = (event: ProviderRuntimeEvent) =>
    event.type === "turn.completed" && isRootEvent(event);

  // A background Agent whose launching call returned, ending the root turn.
  const backgroundLaunch = (toolUseId: string, taskId: string, announced: boolean) => [
    rootToolUse(0, toolUseId, "Agent", {
      description: "Background job",
      prompt: "Do the slow thing.",
      run_in_background: true,
    }),
    system("task_started", {
      task_id: taskId,
      tool_use_id: toolUseId,
      task_type: "local_agent",
      subagent_type: "general-purpose",
      is_backgrounded: true,
      description: "Background job",
    }),
    ...(announced
      ? [
          system("background_tasks_changed", {
            tasks: [{ task_id: taskId, task_type: "local_agent", description: "Background job" }],
          }),
        ]
      : []),
    userMessage(null, [trackingToolResult(toolUseId, "Async agent launched successfully.")], {
      status: "async_launched",
      agentId: taskId,
    }),
    success(),
  ];

  // Without the background snapshot, only the live run still knows the task:
  // async_launched took it out of the foreground.
  for (const announced of [true, false]) {
    it.effect(
      `names a background subagent's launching tool call when Stop retires it (announced: ${announced})`,
      () => {
        const harness = makeHarness();
        const BG = "toolu_background_agent_stopped";
        return Effect.gen(function* () {
          const events = yield* eventsThroughStop(
            harness,
            backgroundLaunch(BG, "task-bg-stopped", announced),
            isRootTurnCompleted,
          );
          assert.deepEqual(taskCompletions(events), [
            { taskId: "task-bg-stopped", status: "stopped", toolUseId: BG, onRoot: true },
          ]);
          const rootTurnId = events.find(
            (event) => event.type === "turn.started" && isRootEvent(event),
          )?.turnId;
          const finalStates = events
            .filter(
              (event) =>
                isRootEvent(event) &&
                event.type === "item.updated" &&
                event.providerRefs?.providerItemId === BG,
            )
            .map((event) => {
              const data = payloadRecord(event).data as {
                agentStates?: Record<string, { status: string }>;
              };
              return { status: data.agentStates?.[BG]?.status, turnId: event.turnId };
            })
            .filter((entry) => entry.status !== undefined);
          assert.deepEqual(finalStates, [{ status: "stopped", turnId: rootTurnId }]);
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
        );
      },
    );
  }

  it.effect("retires a foreground subagent in flight at Stop exactly once", () => {
    const harness = makeHarness();
    const FG = "toolu_foreground_agent_stopped";
    return Effect.gen(function* () {
      const events = yield* eventsThroughStop(
        harness,
        [
          rootToolUse(0, FG, "Agent", { description: "Foreground job", prompt: "Look around." }),
          system("task_started", {
            task_id: "task-fg-stopped",
            tool_use_id: FG,
            task_type: "local_agent",
            subagent_type: "general-purpose",
            is_backgrounded: false,
            description: "Foreground job",
          }),
        ],
        (event) => event.type === "task.started" && taskIdOf(event) === "task-fg-stopped",
      );
      assert.deepEqual(taskCompletions(events), [
        { taskId: "task-fg-stopped", status: "stopped", toolUseId: FG, onRoot: true },
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "keeps a notified background task's outcome when a lagging snapshot re-lists it",
    () => {
      const harness = makeHarness();
      const BG = "toolu_background_agent_notified";
      const TASK = "task-bg-notified";
      const LIVE_TASK = "task-bg-still-live";
      return Effect.gen(function* () {
        const events = yield* eventsThroughStop(
          harness,
          [
            ...backgroundLaunch(BG, TASK, false),
            system("task_notification", {
              task_id: TASK,
              tool_use_id: BG,
              status: "completed",
              output_file: "/tmp/bg.out",
              summary: "Done.",
            }),
            system("background_tasks_changed", {
              tasks: [
                { task_id: TASK, task_type: "local_agent", description: "Background job" },
                { task_id: LIVE_TASK, task_type: "local_bash", description: "Still-running shell" },
              ],
            }),
          ],
          // The completed task is suppressed; the live sibling proves the snapshot drained.
          (event) => event.type === "runtime.warning" && detailTaskIds(event).includes(LIVE_TASK),
        );
        assert.deepEqual(
          events.filter((event) => event.type === "runtime.warning").flatMap(detailTaskIds),
          [LIVE_TASK],
        );
        assert.deepEqual(taskCompletions(events), [
          { taskId: TASK, status: "completed", toolUseId: BG, onRoot: true },
          { taskId: LIVE_TASK, status: "stopped", toolUseId: undefined, onRoot: true },
        ]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect(
    "retires a nested background subagent on the root and marks it on its launcher's thread",
    () => {
      const harness = makeHarness();
      const OUTER = "toolu_outer_stopped";
      const INNER = "toolu_inner_background_stopped";
      return Effect.gen(function* () {
        const events = yield* eventsThroughStop(
          harness,
          [
            rootToolUse(0, OUTER, "Agent", { description: "Outer worker", prompt: "Spawn Inner." }),
            system("task_started", {
              task_id: "task-outer-stopped",
              tool_use_id: OUTER,
              task_type: "local_agent",
              subagent_type: "general-purpose",
              is_backgrounded: false,
              description: "Outer worker",
            }),
            userMessage(OUTER, [{ type: "text", text: "Spawn Inner." }]),
            subagentAssistant(OUTER, [
              {
                type: "tool_use",
                id: INNER,
                name: "Agent",
                input: {
                  description: "Inner worker",
                  prompt: "Do the slow thing.",
                  run_in_background: true,
                },
              },
            ]),
            system("task_started", {
              task_id: "task-inner-stopped",
              tool_use_id: INNER,
              task_type: "local_agent",
              subagent_type: "general-purpose",
              is_backgrounded: true,
              description: "Inner worker",
            }),
            userMessage(OUTER, [trackingToolResult(INNER, "Async agent launched successfully.")], {
              status: "async_launched",
              agentId: "task-inner-stopped",
            }),
          ],
          (event) =>
            event.type === "item.completed" &&
            onChild(event, OUTER) &&
            event.providerRefs?.providerItemId === INNER,
        );
        assert.deepEqual(taskCompletions(events), [
          { taskId: "task-outer-stopped", status: "stopped", toolUseId: OUTER, onRoot: true },
          { taskId: "task-inner-stopped", status: "stopped", toolUseId: INNER, onRoot: true },
        ]);
        const innerFinalStates = events
          .filter(
            (event) =>
              event.type === "item.updated" && event.providerRefs?.providerItemId === INNER,
          )
          .map((event) => ({
            status: (
              payloadRecord(event).data as { agentStates?: Record<string, { status: string }> }
            ).agentStates?.[INNER]?.status,
            onLauncher: onChild(event, OUTER),
          }))
          .filter((entry) => entry.status !== undefined);
        assert.deepEqual(innerFinalStates, [{ status: "stopped", onLauncher: true }]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("closes a foreground subagent's child turn on its hand-back tool result", () => {
    const harness = makeHarness();
    const FG = "toolu_foreground_agent";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);

      for (const message of [
        rootToolUse(0, FG, "Agent", { description: "Foreground job", prompt: "Look around." }),
        system("task_started", {
          task_id: "task-fg",
          tool_use_id: FG,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          is_backgrounded: false,
          description: "Foreground job",
        }),
        subagentAssistant(FG, [{ type: "text", text: "Looked around." }]),
        userMessage(null, [trackingToolResult(FG, "Looked around.")], {
          status: "completed",
          agentId: "task-fg",
        }),
        success(),
      ]) {
        harness.query.emit(message);
      }

      const events = Array.from(yield* Fiber.join(eventsFiber));
      const childCompleted = events.find(
        (event) => event.type === "turn.completed" && onChild(event, FG),
      );
      assert.isDefined(childCompleted);
      assert.equal(payloadRecord(childCompleted!).state, "completed");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("closes a foreground subagent's child turn when the parent turn is aborted", () => {
    const harness = makeHarness();
    const FG = "toolu_aborted_agent";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);

      for (const message of [
        rootToolUse(0, FG, "Agent", { description: "Aborted job", prompt: "Wait forever." }),
        system("task_started", {
          task_id: "task-aborted",
          tool_use_id: FG,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          is_backgrounded: false,
          description: "Aborted job",
        }),
        subagentAssistant(FG, [{ type: "text", text: "Waiting." }]),
        {
          type: "result",
          subtype: "error_during_execution",
          is_error: false,
          errors: ["Error: Request was aborted."],
          session_id: SESSION,
          uuid: nextUuid(),
        } as unknown as SDKMessage,
      ]) {
        harness.query.emit(message);
      }

      const events = Array.from(yield* Fiber.join(eventsFiber));
      const childCompleted = events.find(
        (event) => event.type === "turn.completed" && onChild(event, FG),
      );
      assert.isDefined(childCompleted);
      assert.equal(payloadRecord(childCompleted!).state, "interrupted");
      // The parent's launching call ends with the subagent stopped, not done.
      const launchClosed = events.find(
        (event) =>
          isRootEvent(event) &&
          event.type === "item.completed" &&
          event.providerRefs?.providerItemId === FG,
      );
      const agentStates = (
        payloadRecord(launchClosed!).data as {
          agentStates?: Record<string, { status: string }>;
        }
      ).agentStates;
      assert.deepEqual(agentStates, { [FG]: { status: "stopped" } });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const returnedToForeground of [false, true]) {
    it.effect(
      `settles a foreground task left open by a turn that hit the usage limit (returned: ${returnedToForeground})`,
      () => {
        const harness = makeHarness();
        const FG = "toolu_limited_agent";
        const BASH = "toolu_limited_bash";
        return Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          const eventsFiber = yield* adapter.streamEvents.pipe(
            Stream.takeUntil(
              (event) =>
                event.type === "task.completed" && payloadRecord(event).summary === "Late notice.",
            ),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* startTrackingSession(adapter);

          for (const message of [
            rootToolUse(0, BASH, "Bash", { command: "make", description: "Build" }),
            system("task_started", {
              task_id: "task-limited-bash",
              tool_use_id: BASH,
              task_type: "local_bash",
              is_backgrounded: false,
              description: "Build",
            }),
            rootToolUse(1, FG, "Agent", { description: "Limited job", prompt: "Dig in." }),
            system("task_started", {
              task_id: "task-limited",
              tool_use_id: FG,
              task_type: "local_agent",
              subagent_type: "general-purpose",
              is_backgrounded: false,
              description: "Limited job",
            }),
            subagentAssistant(FG, [{ type: "text", text: "Digging." }]),
            ...(returnedToForeground
              ? [
                  system("task_updated", {
                    task_id: "task-limited-bash",
                    patch: { is_backgrounded: true },
                  }),
                  system("task_updated", {
                    task_id: "task-limited",
                    patch: { is_backgrounded: true },
                  }),
                  system("task_updated", {
                    task_id: "task-limited-bash",
                    patch: { is_backgrounded: false },
                  }),
                  system("task_updated", {
                    task_id: "task-limited",
                    patch: { is_backgrounded: false },
                  }),
                ]
              : []),
            {
              type: "assistant",
              session_id: SESSION,
              uuid: nextUuid(),
              parent_tool_use_id: null,
              error: "rate_limit",
              message: {
                id: `msg-${nextUuid()}`,
                content: [{ type: "text", text: "You've hit your limit." }],
                usage: { input_tokens: 0, output_tokens: 0 },
              },
            } as unknown as SDKMessage,
            {
              type: "result",
              subtype: "success",
              is_error: true,
              result: "You've hit your limit.",
              errors: [],
              session_id: SESSION,
              uuid: nextUuid(),
            } as unknown as SDKMessage,
            // Zombie tail, then a real notification that arrives after all.
            system("task_progress", {
              task_id: "task-limited",
              tool_use_id: FG,
              description: "Still digging",
              usage: { total_tokens: 1, tool_uses: 0, duration_ms: 1 },
            }),
            system("task_notification", {
              task_id: "task-limited",
              tool_use_id: FG,
              status: "stopped",
              output_file: "/tmp/limited.out",
              summary: "Late notice.",
            }),
          ]) {
            harness.query.emit(message);
          }

          const events = Array.from(yield* Fiber.join(eventsFiber));
          const rootTurnId = events.find(
            (event) => event.type === "turn.started" && isRootEvent(event),
          )?.turnId;
          const turnCompletedIndex = events.findIndex(
            (event) => event.type === "turn.completed" && isRootEvent(event),
          );
          assert.equal(payloadRecord(events[turnCompletedIndex]!).state, "failed");
          const settled = events
            .slice(0, turnCompletedIndex)
            .filter((event) => isRootEvent(event) && event.type === "task.completed")
            .map((event) => ({
              taskId: taskIdOf(event),
              status: payloadRecord(event).status,
              toolUseId: payloadRecord(event).toolUseId,
              turnId: event.turnId,
            }));
          assert.deepEqual(settled, [
            {
              taskId: "task-limited-bash",
              status: "failed",
              toolUseId: undefined,
              turnId: rootTurnId,
            },
            { taskId: "task-limited", status: "failed", toolUseId: FG, turnId: rootTurnId },
          ]);
          // Late progress cannot mark the settled task live again.
          assert.equal(
            events
              .slice(turnCompletedIndex)
              .some(
                (event) => event.type === "task.progress" && taskIdOf(event) === "task-limited",
              ),
            false,
          );
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
        );
      },
    );
  }

  it.effect("leaves background tasks open when the launching turn ends", () => {
    const harness = makeHarness();
    const BG = "toolu_bg_at_turn_end";
    const MOVED = "toolu_moved_bash";
    const LISTED = "toolu_listed_bash";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);

      for (const message of [
        rootToolUse(0, BG, "Agent", {
          description: "Background job",
          prompt: "Take your time.",
          run_in_background: true,
        }),
        system("task_started", {
          task_id: "task-bg-open",
          tool_use_id: BG,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          is_backgrounded: true,
          description: "Background job",
        }),
        userMessage(null, [trackingToolResult(BG, "Async agent launched successfully.")], {
          status: "async_launched",
          agentId: "task-bg-open",
        }),
        rootToolUse(1, MOVED, "Bash", { command: "serve", description: "Serve" }),
        system("task_started", {
          task_id: "task-moved",
          tool_use_id: MOVED,
          task_type: "local_bash",
          is_backgrounded: false,
          description: "Serve",
        }),
        system("task_updated", { task_id: "task-moved", patch: { is_backgrounded: true } }),
        userMessage(null, [trackingToolResult(MOVED, "Moved to background.")]),
        rootToolUse(2, LISTED, "Bash", { command: "watch", description: "Watch" }),
        system("task_started", {
          task_id: "task-listed",
          tool_use_id: LISTED,
          task_type: "local_bash",
          is_backgrounded: false,
          description: "Watch",
        }),
        system("background_tasks_changed", {
          tasks: [
            { task_id: "task-bg-open", task_type: "local_agent", description: "Background job" },
            { task_id: "task-moved", task_type: "local_bash", description: "Serve" },
            { task_id: "task-listed", task_type: "local_bash", description: "Watch" },
          ],
        }),
        userMessage(null, [trackingToolResult(LISTED, "Moved to background.")]),
        success(),
      ]) {
        harness.query.emit(message);
      }

      const events = Array.from(yield* Fiber.join(eventsFiber));
      assert.deepEqual(events.filter((event) => event.type === "task.completed").map(taskIdOf), []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("does not repeat terminal evidence a foreground task already reported", () => {
    const harness = makeHarness();
    const FG = "toolu_reported_agent";
    const BASH = "toolu_reported_bash";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);

      for (const message of [
        rootToolUse(0, FG, "Agent", { description: "Reported job", prompt: "Report back." }),
        system("task_started", {
          task_id: "task-reported",
          tool_use_id: FG,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          is_backgrounded: false,
          description: "Reported job",
        }),
        subagentAssistant(FG, [{ type: "text", text: "Reported." }]),
        system("task_updated", { task_id: "task-reported", patch: { status: "completed" } }),
        system("task_notification", {
          task_id: "task-reported",
          tool_use_id: FG,
          status: "completed",
          output_file: "/tmp/reported.out",
          summary: "Reported.",
        }),
        userMessage(null, [trackingToolResult(FG, "Reported.")], {
          status: "completed",
          agentId: "task-reported",
        }),
        rootToolUse(1, BASH, "Bash", { command: "false", description: "Fail" }),
        system("task_started", {
          task_id: "task-reported-bash",
          tool_use_id: BASH,
          task_type: "local_bash",
          is_backgrounded: false,
          description: "Fail",
        }),
        system("task_updated", {
          task_id: "task-reported-bash",
          patch: { status: "failed", error: "exit code 1" },
        }),
        userMessage(null, [trackingToolResult(BASH, "exit code 1")]),
        success(),
      ]) {
        harness.query.emit(message);
      }

      const events = Array.from(yield* Fiber.join(eventsFiber));
      assert.deepEqual(
        events
          .filter((event) => event.type === "task.completed")
          .map((event) => `${taskIdOf(event)}:${String(payloadRecord(event).summary)}`),
        ["task-reported:Reported."],
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const terminalSource of ["task_updated", "task_notification"] as const) {
    it.effect(
      `ignores settled background task telemetry until a real restart (${terminalSource})`,
      () => {
        const harness = makeHarness();
        const BG = "toolu_settled_background";
        const taskId = "task-settled-background";
        const task = { task_id: taskId, task_type: "local_bash", description: "Background check" };
        const other = {
          task_id: "task-still-live",
          task_type: "local_bash",
          description: "Other work",
        };
        return Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          const eventsFiber = yield* adapter.streamEvents.pipe(
            Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* startTrackingSession(adapter);

          for (const message of [
            rootToolUse(0, BG, "Bash", { command: "check", description: task.description }),
            system("task_started", { ...task, tool_use_id: BG, is_backgrounded: true }),
            system("background_tasks_changed", { tasks: [task] }),
            userMessage(null, [trackingToolResult(BG, "Moved to background.")]),
            terminalSource === "task_updated"
              ? system("task_updated", { task_id: taskId, patch: { status: "completed" } })
              : system("task_notification", {
                  task_id: taskId,
                  status: "completed",
                  summary: "Done.",
                }),
            // Queued telemetry can arrive after the terminal event. It must not
            // keep the runtime alive or put a finished task back into Working.
            system("task_progress", { task_id: taskId, description: "Stale progress" }),
            system("task_updated", {
              task_id: taskId,
              patch: { status: "running", is_backgrounded: true },
            }),
            system("background_tasks_changed", { tasks: [] }),
            system("background_tasks_changed", { tasks: [task, other] }),
            // The same native id can be resumed. Only a new start reopens it.
            system("task_started", { ...task, tool_use_id: BG, is_backgrounded: true }),
            system("task_progress", { task_id: taskId, description: "Resumed progress" }),
            system("task_updated", {
              task_id: taskId,
              patch: { status: "running", is_backgrounded: true },
            }),
            system("background_tasks_changed", { tasks: [task] }),
            system("task_notification", {
              task_id: taskId,
              status: "completed",
              summary: "Resumed done.",
            }),
            success(),
          ]) {
            harness.query.emit(message);
          }

          const events = Array.from(yield* Fiber.join(eventsFiber));
          assert.deepEqual(
            events
              .filter((event) => event.type === "task.progress")
              .map((event) => payloadRecord(event).description),
            ["Resumed progress"],
          );
          const reopened = events.filter(
            (event) => event.type === "task.updated" && payloadRecord(event).status === "running",
          );
          assert.equal(reopened.length, 1);
          const notices = events.filter(
            (event) => event.type === "runtime.warning" && detailTaskIds(event).includes(taskId),
          );
          assert.equal(notices.length, 2);
          const starts = events.filter(
            (event) => event.type === "task.started" && taskIdOf(event) === taskId,
          );
          assert.equal(starts.length, 2);
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
        );
      },
    );
  }

  it.effect("tells the user when a queued steer never reached the subagent", () => {
    const harness = makeHarness();
    const STEERED = "toolu_steered_agent";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
        Stream.runCollect,
        Effect.forkChild,
      );
      const session = yield* startTrackingSession(adapter);

      const before = harness.query.iteratorNextCalls;
      harness.query.emit(
        rootToolUse(0, STEERED, "Agent", { description: "Short job", prompt: "Be quick." }),
      );
      harness.query.emit(
        system("task_started", {
          task_id: "task-steered",
          tool_use_id: STEERED,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          description: "Short job",
        }),
      );
      harness.query.emit(subagentAssistant(STEERED, [{ type: "text", text: "Almost done." }]));
      for (let i = 0; i < 10_000 && harness.query.iteratorNextCalls <= before + 2; i += 1) {
        yield* Effect.yieldNow;
      }
      yield* adapter.steerSubagent(session.threadId, STEERED, { input: "Also check the docs" });

      harness.query.emit(
        system("task_notification", {
          task_id: "task-steered",
          tool_use_id: STEERED,
          status: "completed",
          output_file: "/tmp/steered.out",
          summary: "Done.",
        }),
      );
      harness.query.emit(
        userMessage(null, [trackingToolResult(STEERED, "Done.")], {
          status: "completed",
          agentId: "task-steered",
        }),
      );
      harness.query.emit(success());

      const events = Array.from(yield* Fiber.join(eventsFiber));
      const notice = events.find(
        (event) => event.type === "runtime.warning" && onChild(event, STEERED),
      );
      assert.isDefined(notice);
      assert.include(String(payloadRecord(notice!).message), "not delivered");
      assert.equal(
        (payloadRecord(notice!).detail as { undeliveredMessage?: string }).undeliveredMessage,
        "Also check the docs",
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "bounds settled ownership history without losing live children or routing retired tails to the parent",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* startTrackingSession(adapter);
        const LIVE = "toolu_live_history";
        harness.query.emit(
          rootToolUse(0, LIVE, "Agent", { description: "Live owner", run_in_background: true }),
        );
        harness.query.emit(
          system("task_started", {
            task_id: "task-live-history",
            tool_use_id: LIVE,
            task_type: "local_agent",
            subagent_type: "general-purpose",
            is_backgrounded: true,
          }),
        );
        harness.query.emit(
          userMessage(null, [trackingToolResult(LIVE, "Started")], {
            agentId: "task-live-history",
            status: "running",
          }),
        );
        const OWNER = "toolu_settled_owner";
        const NESTED = "toolu_live_nested";
        const BASH = "toolu_owner_bash";
        harness.query.emit(rootToolUse(900, OWNER, "Agent", { description: "Settled launcher" }));
        harness.query.emit(
          system("task_started", {
            task_id: "task-settled-owner",
            tool_use_id: OWNER,
            task_type: "local_agent",
            subagent_type: "general-purpose",
          }),
        );
        harness.query.emit(
          subagentAssistant(OWNER, [
            {
              type: "tool_use",
              id: NESTED,
              name: "Agent",
              input: { description: "Nested worker", run_in_background: true },
            },
            {
              type: "tool_use",
              id: BASH,
              name: "Bash",
              input: { command: "sleep 1", run_in_background: true },
            },
          ]),
        );
        harness.query.emit(
          system("task_started", {
            task_id: "task-nested-history",
            tool_use_id: NESTED,
            task_type: "local_agent",
            subagent_type: "general-purpose",
            is_backgrounded: true,
          }),
        );
        harness.query.emit(
          system("task_started", {
            task_id: "task-bash-history",
            tool_use_id: BASH,
            task_type: "local_bash",
            description: "Pinned background task",
          }),
        );
        harness.query.emit(
          userMessage(
            OWNER,
            [trackingToolResult(NESTED, "Started"), trackingToolResult(BASH, "Started")],
            { status: "async_launched" },
          ),
        );
        harness.query.emit(
          system("task_notification", {
            task_id: "task-settled-owner",
            tool_use_id: OWNER,
            status: "completed",
            output_file: "/tmp/history.out",
            summary: "Done",
          }),
        );
        harness.query.emit(
          userMessage(null, [trackingToolResult(OWNER, "Done")], {
            agentId: "task-settled-owner",
            status: "completed",
          }),
        );
        for (let i = 0; i < 205; i += 1) {
          const id = `toolu_retained_${i}`;
          const taskId = `task-retained-${i}`;
          harness.query.emit(rootToolUse(i + 1, id, "Agent", { description: `Worker ${i}` }));
          harness.query.emit(
            system("task_started", {
              task_id: taskId,
              tool_use_id: id,
              task_type: "local_agent",
              subagent_type: "general-purpose",
            }),
          );
          harness.query.emit(subagentAssistant(id, [{ type: "text", text: `worker ${i}` }]));
          harness.query.emit(
            userMessage(null, [trackingToolResult(id, "Done")], {
              agentId: taskId,
              status: "completed",
            }),
          );
        }
        // Contexts can expire before their compact task identity mapping: SDK
        // launches without task_started still create contexts from their traffic.
        for (let i = 0; i < 205; i += 1) {
          const id = `toolu_no_task_start_${i}`;
          harness.query.emit(
            rootToolUse(1000 + i, id, "Agent", { description: "Unmapped worker" }),
          );
          harness.query.emit(subagentAssistant(id, [{ type: "text", text: "Unmapped work" }]));
          harness.query.emit(
            userMessage(null, [trackingToolResult(id, "Done")], { status: "completed" }),
          );
        }
        // A retired identity is no longer safe to attribute from a late tail alone.
        harness.query.emit(
          subagentAssistant("toolu_retained_0", [{ type: "text", text: "RETIRED TAIL" }]),
        );
        harness.query.emit(
          system("task_progress", {
            task_id: "task-retained-0",
            tool_use_id: "toolu_retained_0",
            description: "RETIRED PROGRESS",
            usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 },
          }),
        );
        // Recent resumes keep their original identity; explicit native identity on
        // an older SendMessage recovers safely without reusing its unrelated tool id.
        for (const i of [204, 0]) {
          const alias = `toolu_resume_history_${i}`;
          harness.query.emit(
            rootToolUse(300 + i, alias, "SendMessage", {
              to: `task-retained-${i}`,
              message: "Resume",
            }),
          );
          harness.query.emit(
            system("task_started", {
              task_id: `task-retained-${i}`,
              tool_use_id: alias,
              task_type: "local_agent",
              subagent_type: "general-purpose",
              is_backgrounded: true,
            }),
          );
          harness.query.emit(subagentAssistant(alias, [{ type: "text", text: `RESUMED ${i}` }]));
          harness.query.emit(
            system("task_notification", {
              task_id: `task-retained-${i}`,
              tool_use_id: alias,
              status: "completed",
              output_file: "/tmp/history.out",
              summary: "Done",
            }),
          );
          harness.query.emit(userMessage(null, [trackingToolResult(alias, "Done")]));
          if (i === 204) {
            const latestAlias = "toolu_latest_resume";
            harness.query.emit(
              rootToolUse(600, latestAlias, "SendMessage", {
                to: "task-retained-204",
                message: "Again",
              }),
            );
            harness.query.emit(
              system("task_started", {
                task_id: "task-retained-204",
                tool_use_id: latestAlias,
                task_type: "local_agent",
                subagent_type: "general-purpose",
                is_backgrounded: true,
              }),
            );
            harness.query.emit(subagentAssistant(alias, [{ type: "text", text: "RETIRED ALIAS" }]));
            harness.query.emit(
              system("task_progress", {
                task_id: "task-retained-204",
                tool_use_id: alias,
                description: "RETIRED TASK ALIAS",
                usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 },
              }),
            );
            harness.query.emit(
              subagentAssistant(latestAlias, [{ type: "text", text: "LATEST ALIAS" }]),
            );
            harness.query.emit(
              system("task_notification", {
                task_id: "task-retained-204",
                tool_use_id: latestAlias,
                status: "completed",
                output_file: "/tmp/history.out",
                summary: "Done",
              }),
            );
            harness.query.emit(userMessage(null, [trackingToolResult(latestAlias, "Done")]));
          }
        }
        harness.query.emit(subagentAssistant(NESTED, [{ type: "text", text: "NESTED OWNER" }]));
        harness.query.emit(
          system("task_progress", {
            task_id: "task-bash-history",
            tool_use_id: BASH,
            description: "PINNED BACKGROUND",
            usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 },
          }),
        );
        harness.query.emit(
          system("task_notification", {
            task_id: "task-bash-history",
            tool_use_id: BASH,
            status: "completed",
            output_file: "/tmp/history.out",
            summary: "Done",
          }),
        );
        harness.query.emit(
          system("task_notification", {
            task_id: "task-nested-history",
            tool_use_id: NESTED,
            status: "completed",
            output_file: "/tmp/history.out",
            summary: "Done",
          }),
        );
        harness.query.emit(subagentAssistant(LIVE, [{ type: "text", text: "LIVE OWNER" }]));
        harness.query.emit(
          system("task_notification", {
            task_id: "task-live-history",
            tool_use_id: LIVE,
            status: "completed",
            output_file: "/tmp/history.out",
            summary: "Done",
          }),
        );
        harness.query.emit(success());
        const events = Array.from(yield* Fiber.join(eventsFiber));
        assert.equal(
          events.some((event) => JSON.stringify(event.payload).includes("RETIRED")),
          false,
        );
        assert.equal(
          events.filter(
            (event) =>
              event.type === "turn.completed" &&
              event.providerRefs?.providerThreadId?.startsWith("toolu_no_task_start_"),
          ).length,
          205,
        );
        const resumed = (i: number) =>
          events.find(
            (event) =>
              event.type === "content.delta" &&
              String(payloadRecord(event).delta).includes(`RESUMED ${i}`),
          );
        assert.equal(resumed(204)?.providerRefs?.providerThreadId, "toolu_retained_204");
        assert.equal(resumed(0)?.providerRefs?.providerThreadId, "task:task-retained-0");
        assert.equal(
          events.some(
            (event) =>
              event.type === "content.delta" &&
              onChild(event, NESTED) &&
              String(payloadRecord(event).delta).includes("NESTED OWNER"),
          ),
          true,
        );
        const background = events.find(
          (event) =>
            event.type === "task.progress" &&
            String(payloadRecord(event).description).includes("PINNED BACKGROUND"),
        );
        assert.equal(background?.providerRefs?.providerThreadId, OWNER);
        const nestedDone = events.find(
          (event) => event.type === "task.completed" && taskIdOf(event) === "task-nested-history",
        );
        assert.equal(nestedDone?.providerRefs?.providerThreadId, OWNER);
        assert.equal(
          events.some(
            (event) =>
              event.type === "content.delta" &&
              onChild(event, LIVE) &&
              String(payloadRecord(event).delta).includes("LIVE OWNER"),
          ),
          true,
        );
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("resumes a subagent on its existing child thread", () => {
    const harness = makeHarness();
    const ORIGINAL = "toolu_original_agent";
    const RESUME = "toolu_send_message";
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "turn.completed" && isRootEvent(event)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* startTrackingSession(adapter);

      for (const message of [
        rootToolUse(0, ORIGINAL, "Agent", {
          description: "Sleeper",
          prompt: "Sleep, then report.",
        }),
        system("task_started", {
          task_id: "task-resumable",
          tool_use_id: ORIGINAL,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          description: "Sleeper",
        }),
        subagentAssistant(ORIGINAL, [{ type: "text", text: "First pass." }]),
        system("task_notification", {
          task_id: "task-resumable",
          tool_use_id: ORIGINAL,
          status: "completed",
          output_file: "/tmp/resumable.out",
          summary: "First pass.",
        }),
        userMessage(null, [trackingToolResult(ORIGINAL, "First pass.")], {
          status: "completed",
          agentId: "task-resumable",
        }),
        rootToolUse(1, RESUME, "SendMessage", { to: "task-resumable", message: "Keep going." }),
        system("task_started", {
          task_id: "task-resumable",
          tool_use_id: RESUME,
          task_type: "local_agent",
          subagent_type: "general-purpose",
          is_backgrounded: true,
          description: "Sleeper",
        }),
        userMessage(null, [trackingToolResult(RESUME, "Message delivered.")]),
        system("task_progress", {
          task_id: "task-resumable",
          tool_use_id: RESUME,
          description: "Reading output",
          usage: { total_tokens: 30, tool_uses: 2, duration_ms: 200 },
        }),
        userMessage(RESUME, [{ type: "text", text: "Keep going." }]),
        subagentAssistant(RESUME, [{ type: "text", text: "Second pass." }]),
        system("task_notification", {
          task_id: "task-resumable",
          tool_use_id: RESUME,
          status: "completed",
          output_file: "/tmp/resumable.out",
          summary: "Second pass.",
        }),
        success(),
      ]) {
        harness.query.emit(message);
      }

      const events = Array.from(yield* Fiber.join(eventsFiber));
      assert.equal(
        events.some((event) => onChild(event, RESUME)),
        false,
      );
      const originalEvents = events.filter((event) => onChild(event, ORIGINAL));
      assert.equal(
        originalEvents.some(
          (event) =>
            event.type === "content.delta" &&
            String(payloadRecord(event).delta).includes("Second pass."),
        ),
        true,
      );
      assert.equal(
        originalEvents.some(
          (event) =>
            event.type === "item.completed" &&
            payloadRecord(event).itemType === "user_message" &&
            payloadRecord(event).detail === "Keep going.",
        ),
        true,
      );
      assert.equal(
        events.filter(
          (event) =>
            event.type === "turn.completed" &&
            onChild(event, ORIGINAL) &&
            payloadRecord(event).state === "completed",
        ).length,
        2,
      );
      const resumedProgress = events.find(
        (event) => event.type === "task.progress" && isRootEvent(event),
      );
      assert.isDefined(resumedProgress);
      assert.equal(payloadRecord(resumedProgress!).toolUseId, ORIGINAL);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  describe("steer delivery", () => {
    // Yields until `done` holds; a small limit just lets forked work run.
    const yieldUntil = (done: () => boolean, limit = 10_000) =>
      Effect.gen(function* () {
        for (let i = 0; i < limit && !done(); i += 1) yield* Effect.yieldNow;
      });

    // The stream fiber pulls the next SDK message only after handling this one.
    const emitAndSettle = (
      harness: ReturnType<typeof makeHarness>,
      messages: ReadonlyArray<SDKMessage>,
    ) =>
      Effect.gen(function* () {
        const before = harness.query.iteratorNextCalls;
        for (const message of messages) harness.query.emit(message);
        yield* yieldUntil(() => harness.query.iteratorNextCalls >= before + messages.length);
      });

    const foregroundBash = (index: number, toolUseId: string, taskId: string) => [
      rootToolUse(index, toolUseId, "Bash", { command: "bun run test" }),
      system("task_started", {
        task_id: taskId,
        tool_use_id: toolUseId,
        task_type: "local_bash",
        is_backgrounded: false,
        description: "bun run test",
      }),
    ];

    const commandLifecycle = (commandUuid: string, state: string) =>
      ({
        type: "command_lifecycle",
        command_uuid: commandUuid,
        state,
        session_id: SESSION,
        uuid: nextUuid(),
      }) as unknown as SDKMessage;

    // The second prompt is the steer; the first started the turn.
    const steerCommandUuid = (harness: ReturnType<typeof makeHarness>) =>
      Effect.promise(async () => {
        const prompts = harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]();
        await prompts.next();
        const steer = await prompts.next();
        return steer.done ? undefined : (steer.value as { readonly uuid?: string }).uuid;
      });

    it.effect("moves running foreground work to the background when a steer is queued", () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const session = yield* startTrackingSession(adapter);
        yield* emitAndSettle(harness, foregroundBash(0, "toolu_running_bash", "task-running"));
        assert.deepEqual(harness.query.backgroundTasksCalls, []);

        yield* adapter.steerTurn({
          threadId: session.threadId,
          input: "Stop the tests and fix the lint first",
          attachments: [],
        });
        yield* yieldUntil(() => harness.query.backgroundTasksCalls.length > 0);

        // No tool use id: every foreground task moves, like the CLI's Ctrl+B.
        assert.deepEqual(harness.query.backgroundTasksCalls, [undefined]);
        assert.isString(yield* steerCommandUuid(harness));
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });

    it.effect("moves work started after a steer aside until Claude reads the steer", () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const session = yield* startTrackingSession(adapter);
        yield* adapter.steerTurn({
          threadId: session.threadId,
          input: "Use the staging database",
          attachments: [],
        });
        assert.deepEqual(harness.query.backgroundTasksCalls, []);

        yield* emitAndSettle(harness, foregroundBash(0, "toolu_before_read", "task-before-read"));
        yield* yieldUntil(() => harness.query.backgroundTasksCalls.length > 0);
        assert.deepEqual(harness.query.backgroundTasksCalls, ["toolu_before_read"]);

        const commandUuid = yield* steerCommandUuid(harness);
        assert.isString(commandUuid);
        yield* emitAndSettle(harness, [
          commandLifecycle(commandUuid!, "queued"),
          ...foregroundBash(1, "toolu_still_queued", "task-still-queued"),
        ]);
        yield* yieldUntil(() => harness.query.backgroundTasksCalls.length > 1);
        assert.deepEqual(harness.query.backgroundTasksCalls, [
          "toolu_before_read",
          "toolu_still_queued",
        ]);

        // Work Claude starts after reading the steer is its answer to it.
        yield* emitAndSettle(harness, [
          commandLifecycle(commandUuid!, "started"),
          ...foregroundBash(2, "toolu_after_read", "task-after-read"),
        ]);
        yield* yieldUntil(() => harness.query.backgroundTasksCalls.length > 2, 200);
        assert.deepEqual(harness.query.backgroundTasksCalls, [
          "toolu_before_read",
          "toolu_still_queued",
        ]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });

    it.effect("drops an unread steer when its turn ends", () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const session = yield* startTrackingSession(adapter);
        yield* adapter.steerTurn({
          threadId: session.threadId,
          input: "Also update the changelog",
          attachments: [],
        });
        yield* emitAndSettle(harness, [success()]);

        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "Next task",
          attachments: [],
        });
        yield* emitAndSettle(harness, foregroundBash(0, "toolu_next_turn", "task-next-turn"));
        yield* yieldUntil(() => harness.query.backgroundTasksCalls.length > 0, 200);
        assert.deepEqual(harness.query.backgroundTasksCalls, []);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  });
});

it.effect("keeps steer admission and turn ownership atomic across cooperative yielding", () => {
  return Effect.gen(function* () {
    for (const budget of [8, 9, 10, 11, 12, 13, 14, 15]) {
      for (let pauseAfter = 1; pauseAfter <= 32; pauseAfter++) {
        const baseDir = mkdtempSync(path.join(os.tmpdir(), "claude-steer-admission-"));
        const harness = makeHarness({ baseDir, cwd: baseDir });
        const outcome = yield* Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          yield* adapter.startSession({ threadId: THREAD_ID, runtimeMode: "full-access" });
          const first = yield* adapter.sendTurn({
            threadId: THREAD_ID,
            input: "original",
            attachments: [],
          });
          const prompts = harness.getLastCreateQueryInput()!.prompt[Symbol.asyncIterator]();
          yield* Effect.promise(() => prompts.next());
          const scheduled: Array<() => void> = [];
          const scheduler = new MixedScheduler("async", (task) => {
            scheduled.push(task);
            return () => {
              const index = scheduled.indexOf(task);
              if (index >= 0) scheduled.splice(index, 1);
            };
          });
          const services = yield* Effect.services<never>();
          const steering = Effect.runForkWith(services)(
            adapter
              .steerTurn({ threadId: THREAD_ID, input: "redirect", attachments: [] })
              .pipe(Effect.provideService(MaxOpsBeforeYield, budget)),
            { scheduler },
          );
          let slices = 0;
          const tick = () =>
            Effect.gen(function* () {
              if (scheduled.length === 0) {
                yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
              }
              const task = scheduled.shift();
              if (task) {
                task();
                slices++;
              }
            });
          while (slices < pauseAfter && steering.pollUnsafe() === undefined) yield* tick();
          const pausedBeforeTransition = steering.pollUnsafe() === undefined;
          const terminal = yield* adapter.streamEvents.pipe(
            Stream.filter(
              (event) => event.type === "turn.completed" && event.turnId === first.turnId,
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkChild,
          );
          emitSuccessResult(harness.query, "scheduler-synthetic", "terminal", {});
          yield* Fiber.join(terminal);
          const next = yield* adapter.sendTurn({
            threadId: THREAD_ID,
            input: "replacement",
            attachments: [],
          });
          let idleTicks = 0;
          while (steering.pollUnsafe() === undefined && slices < 256 && idleTicks < 32) {
            const before = slices;
            yield* tick();
            idleTicks = before === slices ? idleTicks + 1 : 0;
          }
          const result = steering.pollUnsafe();
          if (result === undefined) {
            steering.interruptUnsafe();
            while (scheduled.length > 0) scheduled.shift()!();
            return { budget, pauseAfter, slices, setupFailure: "scheduler did not drain" };
          }
          const messages: string[] = [];
          for (let i = 0; i < (Exit.isSuccess(result) ? 2 : 1); i++) {
            const message = yield* Effect.promise(() => prompts.next());
            const block = message.value?.message.content[0];
            messages.push(
              typeof block === "object" && block?.type === "text" ? block.text : "other",
            );
          }
          const staleAdmission =
            Exit.isSuccess(result) &&
            result.value.turnId === first.turnId &&
            messages[0] === "replacement" &&
            messages[1] === "redirect";
          assert.equal((yield* adapter.listSessions())[0]?.activeTurnId, next.turnId);
          if (Exit.isFailure(result)) {
            const error = Option.getOrUndefined(Cause.findErrorOption(result.cause));
            assert.instanceOf(error, ProviderAdapterValidationError);
            assert.equal((error as ProviderAdapterValidationError).operation, "turn/steer.stale");
            const remaining = yield* Effect.promise(() => prompts.next()).pipe(
              Effect.timeoutOption("1 millis"),
              Effect.forkChild,
            );
            yield* TestClock.adjust("1 millis");
            assert.isTrue(
              Option.isNone(yield* Fiber.join(remaining)),
              "stale text must not be queued",
            );
          }
          const row = {
            budget,
            pauseAfter,
            slices,
            pausedBeforeTransition,
            outcome: result._tag,
            firstTurnId: first.turnId,
            nextTurnId: next.turnId,
            steeredTurnId: Exit.isSuccess(result) ? result.value.turnId : undefined,
            messages,
            staleAdmission,
          };
          yield* adapter.stopSession(THREAD_ID);
          return row;
        }).pipe(
          Effect.provideService(Random.Random, makeDeterministicRandomService()),
          Effect.provide(harness.layer),
          Effect.scoped,
          Effect.ensuring(Effect.sync(() => rmSync(baseDir, { recursive: true, force: true }))),
        );
        if ("setupFailure" in outcome)
          assert.fail(`native scheduler must make progress: ${outcome.setupFailure}`);
        assert.isFalse(outcome.staleAdmission, JSON.stringify(outcome));
        if (outcome.pausedBeforeTransition === false) break;
      }
    }
  });
});

it.effect(
  "retains Claude terminal rate-limit identity and turn-local nested quota evidence",
  () => {
    const harness = makeHarness({ cwd: os.tmpdir(), baseDir: os.tmpdir() });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
      });
      const reset = Math.floor(Date.now() / 1_000) + 3_600;
      for (const round of [0, 1, 2]) {
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.sendTurn({ threadId: session.threadId, input: "Continue", attachments: [] });
        if (round === 0)
          harness.query.emit({
            type: "rate_limit_event",
            session_id: "sdk-quota-session",
            uuid: "00000000-0000-4000-8000-000000000001",
            rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: reset },
          } as SDKMessage);
        harness.query.emit({
          type: "assistant",
          session_id: "sdk-quota-session",
          uuid: `quota-assistant-${round}`,
          parent_tool_use_id: null,
          error: "rate_limit",
          ...(round === 2
            ? {
                api_error_params: {
                  rate_limit_info: {
                    status: "rejected",
                    rateLimitType: "five_hour",
                    resetsAt: reset,
                  },
                },
              }
            : {}),
          message: {
            id: `quota-message-${round}`,
            content: [],
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        } as unknown as SDKMessage);
        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: true,
          result: "You've hit your limit.",
          errors: [],
          session_id: "sdk-quota-session",
          uuid: `quota-result-${round}`,
        } as unknown as SDKMessage);
        const events = yield* Fiber.join(eventsFiber);
        const completion = events.find((event) => event.type === "turn.completed");
        assert.equal(completion?.type, "turn.completed");
        if (completion?.type === "turn.completed") {
          assert.equal(completion.payload.state, "failed");
          assert.equal(completion.payload.errorCode, "rate_limit");
          assert.deepEqual(completion.payload.usageLimit, {
            resetAt: round === 1 ? null : new Date(reset * 1_000).toISOString(),
          });
        }
        assert.ok(events.every((event) => event.type !== "runtime.error"));
        assert.ok(events.some((event) => event.type === "runtime.warning"));
        assert.ok(
          events
            .filter((event) => event.type !== "turn.completed")
            .every((event) => !("usageLimit" in event.payload)),
        );
      }
    }).pipe(Effect.provide(harness.layer), Effect.scoped);
  },
);

it.effect(
  "skips blocking getContextUsage and supportedModels RPCs on a fresh first turn using spawn defaults",
  () => {
    let resolveModels!: (models: Array<ModelInfo>) => void;
    const pendingModels = new Promise<Array<ModelInfo>>((resolve) => {
      resolveModels = resolve;
    });
    const harness = makeHarness();
    (
      harness.query as unknown as { supportedModels: () => Promise<Array<ModelInfo>> }
    ).supportedModels = () => pendingModels;

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "claudeAgent",
        runtimeMode: "full-access",
        modelSelection: {
          provider: "claudeAgent",
          model: "claude-opus-4-6",
        },
      });

      // Fresh zero-turn session skips blocking getContextUsage completely.
      const observation = yield* adapter.getClaudeCacheObservation!(session.threadId);
      assert.equal(observation, undefined);
      assert.equal(harness.query.getContextUsageCalls, 0);

      // First sendTurn must enqueue the prompt immediately without blocking on supportedModels().
      const turn = yield* adapter
        .sendTurn({
          threadId: session.threadId,
          input: "hello",
          modelSelection: {
            provider: "claudeAgent",
            model: "claude-opus-4-6",
          },
        })
        .pipe(Effect.timeoutOption("500 millis"));
      assert.ok(Option.isSome(turn));
      resolveModels([]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  },
);
