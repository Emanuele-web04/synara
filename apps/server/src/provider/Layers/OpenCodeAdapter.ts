import { freshMappedRuntimeEvents } from "../providerRuntimeTextBatch.ts";
import { createHash, randomUUID } from "node:crypto";

import {
  forgetOpenCodeMessage,
  forgetOpenCodePart,
  openCodeSnapshotKey,
  type OpenCodeMessageState,
  OpenCodePartIndex,
} from "../openCodeMessageState.ts";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  type ProviderInteractionMode,
  type ProviderKind,
  type ProviderComposerCapabilities,
  type ProviderListCommandsResult,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type RuntimeMode,
  RuntimeItemId,
  RuntimeRequestId,
  RuntimeTaskId,
  type ThreadTokenUsageSnapshot,
  ThreadId,
  type ToolLifecycleItemType,
  TurnId,
  type UserInputQuestion,
} from "@synara/contracts";
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Ref,
  Scope,
  Stream,
} from "effect";
import * as Semaphore from "effect/Semaphore";
import type {
  AssistantMessage,
  OpencodeClient,
  Part,
  PermissionRequest,
  QuestionRequest,
  Todo,
} from "@opencode-ai/sdk/v2";

import { resolveProviderAttachmentPath } from "../providerAttachmentPaths.ts";
import { ServerConfig } from "../../config.ts";
import { isLoopbackHost } from "../../startupAccess.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import {
  SYNARA_HARNESS_POLICY_VERSION,
  takeSynaraHarnessPolicyForProviderSession,
} from "../../agentGateway/harnessPolicy.ts";
import {
  isSynaraGatewayToolCall,
  shouldAllowSynaraComputerProviderTool,
} from "../../agentGateway/computerToolPermission.ts";
import {
  buildOpenCodeConnectorMcpServers,
  buildOpenCodeMcpServer,
  SYNARA_MCP_SERVER_NAME,
} from "../../agentGateway/mcpInjection.ts";
import { AgentGatewayCredentials } from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import {
  acquireAgentGatewaySessionLease,
  cancelAgentGatewayTurn,
  type AgentGatewaySessionLease,
  withAgentGatewayTurnCancellation,
} from "../../agentGateway/sessionLease.ts";
import { OpenCodeAdapter, type OpenCodeAdapterShape } from "../Services/OpenCodeAdapter.ts";
import {
  PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
  resolveProviderSessionInstanceId,
} from "../Services/ProviderAdapter.ts";
import {
  buildOpenCodePermissionRules,
  type OpenCodeCliModelDescriptor,
  type OpenCodeCompatibleCliSpec,
  type OpenCodeInventory,
  OPENCODE_CLI_SPEC,
  type OpenCodeRuntimeShape,
  OpenCodeRuntime,
  OpenCodeRuntimeLive,
  OpenCodeRuntimeError,
  openCodeQuestionId,
  openCodeRuntimeErrorDetail,
  parseOpenCodeModelSlug,
  runOpenCodeSdk,
  toOpenCodeFileParts,
  toOpenCodePermissionReply,
  toOpenCodeQuestionAnswers,
  type OpenCodePoolEntryState,
  type OpenCodeServerConnection,
} from "../opencodeRuntime.ts";
import { appendFileAttachmentsPromptBlock } from "../attachmentProjection.ts";
import { canUseDefaultOpenCodeServerPassword } from "../openCodeServerPassword.ts";
import { extractProposedPlanMarkdown, withProviderPlanModePrompt } from "../planMode.ts";
import { makeRuntimeTaskListItem, nonEmptyRuntimeTaskListPayload } from "../runtimeTaskList.ts";
import {
  detectOpenCodeBackgroundShell,
  detectOpenCodeBackgroundShellFromToolResult,
  detectOpenCodeBackgroundTaskSettlement,
  detectOpenCodeBackgroundTaskStart,
  detectOpenCodeBackgroundTaskStartFromToolResult,
  type OpenCodeBackgroundShellStart,
  type OpenCodeBackgroundTaskStart,
} from "../openCodeBackgroundTasks.ts";
import {
  buildOpenCodeModelContextLimitMap,
  emptyOpenCodeModelInventory,
  flattenOpenCodeAgents,
  flattenOpenCodeCommands,
  flattenOpenCodeCliModels,
  flattenOpenCodeModels,
  isUnsupportedOpenCodeCommandListError,
  mergeOpenCodeCliModelDescriptors,
  resolvePreferredOpenCodeModelProviders,
} from "../OpenCodeDiscovery.ts";
import { nonNegativeFiniteNumber, nonNegativeInteger, positiveInteger } from "../tokenUsage.ts";
import type { NormalizedOpenCodeEvent, OpenCodeShellSettlement } from "../openCodeV2Messages.ts";
import {
  isOpenCodeV2Client,
  openCodeV2ExecutionOutcome,
  openCodeV2ShellSettlement,
} from "../openCodeV2Client.ts";

export { flattenOpenCodeCliModels, flattenOpenCodeModels, resolvePreferredOpenCodeModelProviders };

export function resolveOpenCodePermissionPolicyReply(input: {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly activeTurn: boolean;
  readonly computerControlEnabled: boolean;
  readonly autoApproveSynaraTools?: boolean;
  readonly gatewaySessionActive?: boolean;
  readonly permission: unknown;
  readonly metadata: unknown;
}): "once" | "reject" | undefined {
  if (input.interactionMode === undefined || input.interactionMode === "plan") {
    return "reject";
  }
  if (
    shouldAllowSynaraComputerProviderTool({
      computerControlEnabled: input.computerControlEnabled,
      activeTurn: input.activeTurn,
      interactionMode: input.interactionMode,
      runtimeMode: input.runtimeMode,
      permission: { name: input.permission, metadata: input.metadata },
    })
  ) {
    return "once";
  }
  // Gateway tools are server-authorized by the session token; a session opted
  // into `autoApproveSynaraTools` (e.g. a group coordinator) must not stall on
  // an interactive prompt for them. Everything else keeps the ordinary path.
  if (
    input.autoApproveSynaraTools === true &&
    input.gatewaySessionActive === true &&
    isSynaraGatewayToolCall({ name: input.permission, metadata: input.metadata })
  ) {
    return "once";
  }
  return input.runtimeMode === "full-access" ? "once" : undefined;
}

type OpenCodeCompatibleProvider = Extract<ProviderKind, "opencode">;

interface OpenCodeCompatibleAdapterConfig {
  readonly provider: OpenCodeCompatibleProvider;
  readonly displayName: string;
  readonly defaultBinaryPath: string;
  readonly providerOptionsKey: OpenCodeCompatibleProvider;
  readonly runtimeEventSource: "opencode.sdk.event";
  readonly turnIdPrefix: string;
  readonly cliModelSource: string;
  readonly fallbackModelSource: string;
  readonly defaultAgent: string;
  readonly planAgent: string;
  readonly cliSpec: OpenCodeCompatibleCliSpec;
}

const OPENCODE_ADAPTER_CONFIG: OpenCodeCompatibleAdapterConfig = {
  provider: "opencode",
  displayName: "OpenCode",
  defaultBinaryPath: "opencode",
  providerOptionsKey: "opencode",
  runtimeEventSource: "opencode.sdk.event",
  turnIdPrefix: "opencode-turn",
  cliModelSource: "opencode-cli",
  fallbackModelSource: "opencode",
  defaultAgent: "build",
  planAgent: "plan",
  cliSpec: OPENCODE_CLI_SPEC,
};

const OPENCODE_PROMPT_SUBMISSION_INLINE_WAIT_MS = 500;
const OPENCODE_EVENT_RECONNECT_DELAYS_MS = [250, 1_000, 2_500, 5_000] as const;
const OPENCODE_PERMISSION_REPLY_ACK_DELAYS_MS = [50, 150, 300, 500] as const;
const OPENCODE_MAX_RELATED_SESSIONS = 256;
export const resolveOpenCodeStartInstanceId = resolveProviderSessionInstanceId;

type OpenCodeSubscribedEvent = NormalizedOpenCodeEvent;

interface OpenCodeHarnessPolicyDelivery {
  readonly sessionId: string;
  readonly policyVersion: string;
  readonly gatewayControlAvailable: boolean;
  readonly enableComputerControl?: boolean;
}

interface OpenCodeResumeCursor {
  readonly openCodeSessionId: string;
  readonly cwd: string;
  readonly harnessPolicyDelivery?: OpenCodeHarnessPolicyDelivery;
}

interface OpenCodeNativeAbortTarget {
  readonly client: OpencodeClient;
  readonly server: OpenCodeServerConnection;
  readonly openCodeSessionId: string;
}

interface OpenCodeNativeAbortState {
  // Native sessions a shared or external server has not confirmed aborted.
  // A later stop or restart retries them instead of replaying the old failure.
  pending: ReadonlyArray<OpenCodeNativeAbortTarget>;
  readonly retryLock: Semaphore.Semaphore;
  readonly timeoutMs: number;
}

const OPENCODE_NATIVE_ABORT_TIMEOUT_MS = 10_000;

interface OpenCodeSessionContext extends OpenCodeMessageState<Part> {
  harnessPolicyDelivered?: boolean;
  pendingHarnessPolicyTurnId: TurnId | undefined;
  readonly gatewayControlAvailable: boolean;
  readonly enableComputerControl?: boolean;
  readonly autoApproveSynaraTools?: boolean;
  gatewaySessionLease?: AgentGatewaySessionLease;
  session: ProviderSession;
  readonly lifecycleGeneration?: string;
  readonly client: OpencodeClient;
  readonly server: OpenCodeServerConnection;
  readonly ownsServerProcess: boolean;
  readonly directory: string;
  readonly discoveryEnvironmentKey: string;
  readonly openCodeSessionId: string;
  readonly pendingPermissions: Map<string, PermissionRequest>;
  readonly replyingPermissions: Map<string, "once" | "always" | "reject">;
  readonly settlingPermissions: Map<string, Deferred.Deferred<boolean>>;
  /** Permission request ids resolved by Synara policy and never surfaced to the UI. */
  readonly policyResolvedPermissionIds: Set<string>;
  /** Human replies settled from permission.list while their permission.replied echo is pending. */
  readonly locallyResolvedPermissionIds: Set<string>;
  readonly pendingQuestions: Map<string, QuestionRequest>;
  // An early child request can be shown on the root before child registration.
  // Its resolution must follow the context that originally projected it.
  readonly pendingPermissionOwners: Map<string, OpenCodeSessionContext>;
  readonly pendingQuestionOwners: Map<string, OpenCodeSessionContext>;
  readonly relatedSessionIds: Set<string>;
  // Background subagent tasks launched via OpenCode's task tool (or the retired
  // delegate plugin). Unlike relatedSessionIds these outlive the owning turn so
  // child-session lifecycle events keep routing after the parent turn settles.
  readonly backgroundTasks: Map<
    string,
    {
      readonly childSessionId: string | null;
      readonly toolUseId: string;
      readonly launchContext: OpenCodeSessionContext;
      readonly launchTurnId: TurnId | undefined;
      // Set only for a task launched by a native subagent: the turn the child
      // recorded for this work, so a later authoritative failure can correct the
      // child's outcome.
      readonly childTurnId?: TurnId | undefined;
      readonly shell?: true;
      settled: boolean;
      settlementStatus?: "completed" | "failed" | "stopped";
    }
  >;
  readonly backgroundTaskIdBySessionId: Map<string, string>;
  // One child can be named by more than one id (the launcher's job id, the
  // child's session id, the id in its task tag). The first launch owns the row;
  // a later id for the same live child aliases to it so either settlement
  // closes the same task instead of opening a second one.
  readonly backgroundTaskIdAliases: Map<string, string>;
  // A shell can exit before its task row exists: the launch part is recovered
  // by a snapshot after a reconnect, and the live V2 mapper's own replay only
  // covers one subscription. Keep the terminal by shell id (bounded) so
  // registration settles the row instead of leaving it running.
  readonly pendingShellExits: Map<string, OpenCodeShellSettlement>;
  // The launching call's tool name and input, kept from
  // `session.next.tool.called` until its result arrives: the legacy stream's
  // result event carries neither, and a background subagent row needs both.
  readonly toolInputByCallId: Map<
    string,
    { readonly tool: string; readonly input: Record<string, unknown> }
  >;
  // Native subagent sessions launched by OpenCode's task tool. The root context
  // owns the registry (keyed by the child OpenCode session id); each child gets
  // its own context with `subagentRefs`/`subagentRoot` and per-child turn and
  // message state, while sharing the root's registries (see ensureSubagentSession).
  readonly subagentSessions: Map<string, OpenCodeSessionContext>;
  // Set only on a child context: the provider refs ingestion turns into a child
  // thread, and the root context the child is attached to.
  readonly subagentRefs?: {
    readonly providerThreadId: string;
    readonly providerParentThreadId: string;
  };
  readonly subagentRoot?: OpenCodeSessionContext;
  readonly modelContextLimitBySlug: Map<string, number>;
  lastKnownTokenUsage: ThreadTokenUsageSnapshot | undefined;
  lastEmittedTokenUsageKey: string | undefined;
  latestTurnCostUsd: number | undefined;
  activeTurnId: TurnId | undefined;
  activeTurnEventSerial: number;
  activeTurnProviderActivitySerial: number;
  activeTurnCompletionActivitySerial: number;
  activeTurnSawToolCallFinish: boolean;
  activeTurnSawFinalAssistant: boolean;
  activeTurnFinalAssistantMessageId: string | undefined;
  activeTurnToolCallIdleWatchdogStarted: boolean;
  activeInteractionMode: ProviderInteractionMode | undefined;
  appliedPermissionInteractionMode: "default" | "plan";
  activeAgent: string | undefined;
  activeVariant: string | undefined;
  readonly stopped: Ref.Ref<boolean>;
  /** Local teardown result: event reader, session scope, and gateway lease. */
  readonly stopOutcome: Deferred.Deferred<void>;
  /** Shared with child contexts so a later stop retries the whole tree. */
  readonly nativeAbort: OpenCodeNativeAbortState;
  readonly eventsAbortController: AbortController;
  readonly eventsReady: Deferred.Deferred<void>;
  nativeTranscriptNeedsReconciliation: boolean;
  allowNativeContinuation: boolean;
  readonly sessionScope: Scope.Closeable;
}

function serverPasswordForOpenCodeClient(
  server: OpenCodeServerConnection,
  configuredServerPassword: string | undefined,
): string | undefined {
  return server.external ? configuredServerPassword : server.serverPassword;
}

function releaseOpenCodeGatewayLease(context: OpenCodeSessionContext): void {
  context.gatewaySessionLease?.release();
  delete context.gatewaySessionLease;
}

function normalizeDiscoveryEnvironment(
  environment: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  if (environment === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(environment)
      .map(([name, value]) => [name.trim(), value] as const)
      .filter(([name]) => name.length > 0)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => [
        name,
        createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16),
      ]),
  );
}

function openCodeDiscoveryEnvironmentKey(
  environment: Readonly<Record<string, string>> | undefined,
): string {
  return JSON.stringify(normalizeDiscoveryEnvironment(environment) ?? null);
}

const installOpenCodeGatewayMcp = Effect.fn("installOpenCodeGatewayMcp")(function* (input: {
  readonly client: OpencodeClient;
  readonly directory: string;
  readonly displayName: string;
  readonly connection: AgentGatewaySessionLease["connection"];
}) {
  const result = yield* runOpenCodeSdk("mcp.add", (signal) =>
    input.client.mcp.add(
      {
        directory: input.directory,
        name: SYNARA_MCP_SERVER_NAME,
        config: buildOpenCodeMcpServer(input.connection),
      },
      { signal },
    ),
  ).pipe(Effect.timeout("10 seconds"));
  const status = result.data?.[SYNARA_MCP_SERVER_NAME];
  if (status?.status === "connected") {
    // Connectors are optional: one that fails to start must not block the session.
    // Installed together, so slow vendors cost one timeout rather than one each.
    yield* Effect.forEach(
      buildOpenCodeConnectorMcpServers(input.connection),
      (connector) =>
        runOpenCodeSdk("mcp.add", (signal) =>
          input.client.mcp.add(
            { directory: input.directory, name: connector.name, config: connector.config },
            { signal },
          ),
        ).pipe(
          Effect.timeout("10 seconds"),
          Effect.flatMap((added) => {
            const connectorStatus = added.data?.[connector.name]?.status;
            return connectorStatus === "connected"
              ? Effect.void
              : Effect.logWarning("OpenCode connector MCP install failed", {
                  connector: connector.name,
                  detail: `status: ${connectorStatus ?? "missing"}`,
                });
          }),
          // Log the summarized detail only: the raw cause can echo request headers.
          Effect.catch((error) =>
            Effect.logWarning("OpenCode connector MCP install failed", {
              connector: connector.name,
              detail: error instanceof OpenCodeRuntimeError ? error.detail : "timed out",
            }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
    return;
  }
  return yield* new OpenCodeRuntimeError({
    operation: "mcp.add",
    detail:
      status?.status === "failed"
        ? `${input.displayName} Synara MCP connection failed: ${status.error}`
        : `${input.displayName} Synara MCP connection did not become ready.`,
  });
});

interface OpenCodeMessageSnapshot {
  readonly info: {
    readonly id: string;
    readonly role: "user" | "assistant";
    readonly time?: {
      readonly completed?: number;
    };
    readonly finish?: string;
  };
  readonly parts: ReadonlyArray<Part>;
}

export interface OpenCodeAdapterLiveOptions {
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  readonly runtime?: OpenCodeRuntimeShape;
  readonly adapterConfig?: OpenCodeCompatibleAdapterConfig;
  readonly promptSubmissionInlineWaitMs?: number;
  readonly nativeAbortTimeoutMs?: number;
  readonly permissionReplyAckDelaysMs?: ReadonlyArray<number>;
  readonly runtimeEventBufferCapacity?: number;
  readonly prematureIdleCompletionGraceMs?: number;
  readonly beforeSessionInstall?: Effect.Effect<void>;
  readonly resolveServerPassword?: (
    provider: OpenCodeCompatibleProvider,
  ) => Effect.Effect<string | undefined, ProviderAdapterValidationError>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function toRequestError(
  provider: OpenCodeCompatibleProvider,
  cause: OpenCodeRuntimeError,
): ProviderAdapterRequestError {
  return new ProviderAdapterRequestError({
    provider,
    method: cause.operation,
    detail: cause.detail,
    cause: cause.cause,
  });
}

type OpenCodeProcessErrorOptions = {
  readonly reason?: "startup-failed" | undefined;
  readonly diagnosticCause?: Cause.Cause<unknown>;
};

function toProcessError(
  provider: OpenCodeCompatibleProvider,
  threadId: ThreadId,
  primaryError: unknown,
  options?: OpenCodeProcessErrorOptions,
): ProviderAdapterProcessError {
  return new ProviderAdapterProcessError({
    provider,
    threadId,
    detail: openCodeRuntimeErrorDetail(primaryError),
    ...(options?.reason !== undefined ? { reason: options.reason } : {}),
    cause: options?.diagnosticCause ?? primaryError,
  });
}

function isOpenCodeServerTeardownError(cause: unknown): cause is OpenCodeRuntimeError {
  return OpenCodeRuntimeError.is(cause) && cause.operation === "stopOpenCodeServerProcess";
}

function asRuntimeItemId(value: string) {
  return RuntimeItemId.makeUnsafe(value);
}

function buildProviderEventBase(input: {
  readonly provider: OpenCodeCompatibleProvider;
  readonly runtimeEventSource: "opencode.sdk.event";
  readonly threadId: ThreadId;
  readonly turnId?: TurnId | undefined;
  readonly itemId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly raw?: unknown;
}): Pick<
  ProviderRuntimeEvent,
  "eventId" | "provider" | "threadId" | "createdAt" | "turnId" | "itemId" | "requestId" | "raw"
> {
  return {
    eventId: EventId.makeUnsafe(randomUUID()),
    provider: input.provider,
    threadId: input.threadId,
    createdAt: input.createdAt ?? nowIso(),
    ...(input.turnId ? { turnId: input.turnId } : {}),
    ...(input.itemId ? { itemId: asRuntimeItemId(input.itemId) } : {}),
    ...(input.requestId ? { requestId: RuntimeRequestId.makeUnsafe(input.requestId) } : {}),
    ...(input.raw !== undefined
      ? {
          raw: {
            source: input.runtimeEventSource,
            payload: input.raw,
          },
        }
      : {}),
  };
}

function toToolLifecycleItemType(toolName: string): ToolLifecycleItemType {
  const normalized = toolName.toLowerCase();
  if (normalized.includes("bash") || normalized.includes("command")) return "command_execution";
  if (
    normalized.includes("edit") ||
    normalized.includes("write") ||
    normalized.includes("patch") ||
    normalized.includes("multiedit")
  ) {
    return "file_change";
  }
  if (normalized.includes("web")) return "web_search";
  if (normalized.includes("mcp")) return "mcp_tool_call";
  if (normalized.includes("image")) return "image_view";
  if (
    normalized.includes("task") ||
    normalized.includes("agent") ||
    normalized.includes("subtask")
  ) {
    return "collab_agent_tool_call";
  }
  return "dynamic_tool_call";
}

function mapPermissionToRequestType(
  permission: string,
): "command_execution_approval" | "file_read_approval" | "file_change_approval" | "tool_approval" {
  switch (permission) {
    case "bash":
      return "command_execution_approval";
    case "read":
      return "file_read_approval";
    case "edit":
      return "file_change_approval";
    default:
      // Every other permission (MCP servers, provider-specific tools) is still an
      // approval the user must answer. "unknown" has no request kind, so the card
      // never renders and the turn hangs — classify it as a generic tool approval.
      return "tool_approval";
  }
}

function mapPermissionDecision(reply: "once" | "always" | "reject"): string {
  switch (reply) {
    case "once":
      return "accept";
    case "always":
      return "acceptForSession";
    case "reject":
    default:
      return "decline";
  }
}

function rememberOpenCodeMessageSnapshot(
  context: OpenCodeSessionContext,
  snapshot: OpenCodeMessageSnapshot,
): void {
  context.messageRoleById.set(snapshot.info.id, snapshot.info.role);
  context.messageSnapshotKeyById.set(snapshot.info.id, openCodeSnapshotKey(snapshot.info));

  for (const part of snapshot.parts) {
    context.partById.set(part.id, part);
    context.partSnapshotKeyById.set(part.id, openCodeSnapshotKey(part));

    const text = textFromPart(part);
    if (text !== undefined) {
      context.emittedTextByPartId.set(part.id, text);
    }
    if (
      part.type === "text" &&
      shouldProjectOpenCodeTextPart(part) &&
      part.time?.end !== undefined
    ) {
      context.completedAssistantPartIds.add(part.id);
    }
  }
}

function openCodeMessageSnapshotFromEntry(entry: {
  readonly info: {
    readonly id: string;
    readonly role: string;
    readonly time?: {
      readonly created?: number;
      readonly completed?: number;
    };
    readonly finish?: string;
  };
  readonly parts: ReadonlyArray<Part>;
}): OpenCodeMessageSnapshot | undefined {
  if (entry.info.role !== "user" && entry.info.role !== "assistant") {
    return undefined;
  }
  return {
    info: {
      ...entry.info,
      role: entry.info.role,
    },
    parts: entry.parts,
  };
}

function openCodeMessageSnapshotsFromResponse(
  entries: ReadonlyArray<{
    readonly info: {
      readonly id: string;
      readonly role: string;
      readonly time?: {
        readonly created?: number;
        readonly completed?: number;
      };
      readonly finish?: string;
    };
    readonly parts: ReadonlyArray<Part>;
  }>,
): ReadonlyArray<OpenCodeMessageSnapshot> {
  return entries.flatMap((entry) => {
    const snapshot = openCodeMessageSnapshotFromEntry(entry);
    return snapshot ? [snapshot] : [];
  });
}

function isFinalAssistantMessageSnapshot(snapshot: OpenCodeMessageSnapshot): boolean {
  return (
    snapshot.info.role === "assistant" &&
    typeof snapshot.info.time?.completed === "number" &&
    snapshot.info.finish !== "tool-calls"
  );
}

function ensureSessionContext(
  provider: OpenCodeCompatibleProvider,
  sessions: ReadonlyMap<ThreadId, OpenCodeSessionContext>,
  threadId: ThreadId,
): OpenCodeSessionContext {
  const session = sessions.get(threadId);
  if (!session) {
    throw new ProviderAdapterSessionNotFoundError({
      provider,
      threadId,
    });
  }
  if (Ref.getUnsafe(session.stopped)) {
    throw new ProviderAdapterSessionClosedError({
      provider,
      threadId,
    });
  }
  return session;
}

function normalizeQuestionRequest(request: QuestionRequest): ReadonlyArray<UserInputQuestion> {
  return request.questions.map((question, index) => ({
    id: openCodeQuestionId(index, question),
    header: question.header,
    question: question.question,
    options: question.options.map((option) => ({
      label: option.label,
      description: option.description,
    })),
    ...(question.multiple ? { multiSelect: true } : {}),
  }));
}

function normalizeOpenCodeTodoTasks(todos: ReadonlyArray<Todo>): {
  readonly tasks: ReadonlyArray<{
    readonly task: string;
    readonly status: "pending" | "inProgress" | "completed";
  }>;
} | null {
  const tasks = todos.flatMap((todo) => {
    const task = makeRuntimeTaskListItem(todo.content, todo.status);
    return task ? [task] : [];
  });

  return nonEmptyRuntimeTaskListPayload(tasks);
}

function resolveTextStreamKind(part: Part | undefined): "assistant_text" | "reasoning_text" {
  return part?.type === "reasoning" ? "reasoning_text" : "assistant_text";
}

function shouldProjectOpenCodeTextPart(part: Part): boolean {
  // Synthetic/ignored text parts carry local UI progress rather than assistant output.
  return part.type !== "text" || (!part.synthetic && !part.ignored);
}

function textFromPart(part: Part): string | undefined {
  switch (part.type) {
    case "text":
      return shouldProjectOpenCodeTextPart(part) ? part.text : undefined;
    case "reasoning":
      return part.text;
    default:
      return undefined;
  }
}

function commonPrefixLength(left: string, right: string): number {
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

function resolveLatestAssistantText(previousText: string | undefined, nextText: string): string {
  if (previousText && previousText.length > nextText.length && previousText.startsWith(nextText)) {
    return previousText;
  }
  return nextText;
}

function mergeOpenCodeAssistantText(
  previousText: string | undefined,
  nextText: string,
): { readonly latestText: string; readonly deltaToEmit: string } {
  const latestText = resolveLatestAssistantText(previousText, nextText);
  return {
    latestText,
    deltaToEmit: latestText.slice(commonPrefixLength(previousText ?? "", latestText)),
  };
}

export function appendOpenCodeAssistantTextDelta(
  previousText: string,
  delta: string,
): { readonly nextText: string; readonly deltaToEmit: string } {
  return {
    nextText: previousText + delta,
    deltaToEmit: delta,
  };
}

function bufferPendingTextDelta(
  context: OpenCodeSessionContext,
  partId: string,
  messageId: string,
  delta: string,
): void {
  if (delta.length === 0) {
    return;
  }
  const previous = context.pendingTextDeltasByPartId.get(partId);
  const knownPart = context.partById.get(partId);
  const baseText = previous?.baseText ?? (knownPart ? textFromPart(knownPart) : undefined);
  const { nextText } = appendOpenCodeAssistantTextDelta(previous?.text ?? "", delta);
  context.pendingTextDeltasByPartId.set(partId, {
    messageId,
    text: nextText,
    bufferedAfterKnownSnapshot:
      (previous?.bufferedAfterKnownSnapshot ?? false) || context.partById.has(partId),
    ...(baseText !== undefined ? { baseText } : {}),
  });
}

function applyPendingTextDeltaToPart(context: OpenCodeSessionContext, part: Part): Part {
  if (part.type !== "text" && part.type !== "reasoning") {
    context.pendingTextDeltasByPartId.delete(part.id);
    return part;
  }

  const pendingDelta = context.pendingTextDeltasByPartId.get(part.id);
  if (!pendingDelta || pendingDelta.text.length === 0) {
    // Before the role arrives, there is no emitted text to guard against stale snapshots.
    const previous = context.partById.get(part.id);
    if (!previous || previous === part || messageRoleForPart(context, part) !== undefined) {
      return part;
    }
    const text = resolveLatestAssistantText(textFromPart(previous), part.text);
    return text === part.text ? part : { ...part, text };
  }

  // Preserve the baseline of a known snapshot while role metadata is delayed.
  // A later cumulative snapshot can already contain the buffered delta; compare
  // it with baseline + delta instead of appending that delta a second time.
  // Comparing the whole accumulated value also preserves intentional repeats.
  let nextText = part.text;
  if (pendingDelta.baseText !== undefined) {
    nextText = resolveLatestAssistantText(pendingDelta.baseText + pendingDelta.text, part.text);
  } else if (pendingDelta.bufferedAfterKnownSnapshot) {
    nextText += pendingDelta.text;
  } else if (pendingDelta.text.startsWith(part.text)) {
    nextText = pendingDelta.text;
  } else if (!part.text.startsWith(pendingDelta.text) && !part.text.endsWith(pendingDelta.text)) {
    nextText += pendingDelta.text;
  }
  context.pendingTextDeltasByPartId.delete(part.id);
  return nextText === part.text ? part : { ...part, text: nextText };
}

function isoFromEpochMs(value: number | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return new Date(value).toISOString();
}

function messageRoleForPart(
  context: OpenCodeSessionContext,
  part: Pick<Part, "messageID" | "type">,
): "assistant" | "user" | undefined {
  const known = context.messageRoleById.get(part.messageID);
  if (known) {
    return known;
  }
  return part.type === "tool" ? "assistant" : undefined;
}

function detailFromToolPart(part: Extract<Part, { type: "tool" }>): string | undefined {
  switch (part.state.status) {
    case "completed":
      return part.state.output;
    case "error":
      return part.state.error;
    case "running":
      return part.state.title;
    default:
      return undefined;
  }
}

function toolStateCreatedAt(part: Extract<Part, { type: "tool" }>): string | undefined {
  switch (part.state.status) {
    case "running":
      return isoFromEpochMs(part.state.time.start);
    case "completed":
    case "error":
      return isoFromEpochMs(part.state.time.end);
    default:
      return undefined;
  }
}

function sessionErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object") {
    return "OpenCode session failed.";
  }
  const data = "data" in error && error.data && typeof error.data === "object" ? error.data : null;
  const message =
    data && "message" in data
      ? data.message
      : "message" in error
        ? error.message
        : "error" in error
          ? error.error
          : null;
  return typeof message === "string" && message.trim().length > 0
    ? message
    : "OpenCode session failed.";
}

function isOpenCodeContextOverflowError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  if ("name" in error && error.name === "ContextOverflowError") {
    return true;
  }
  const data = "data" in error && error.data && typeof error.data === "object" ? error.data : null;
  const message = data && "message" in data ? data.message : undefined;
  return (
    typeof message === "string" &&
    /context|token/i.test(message) &&
    /overflow|too large|maximum context|context length|size limit/i.test(message)
  );
}

function updateProviderSession(
  context: OpenCodeSessionContext,
  patch: Partial<ProviderSession>,
  options?: {
    readonly clearActiveTurnId?: boolean;
    readonly clearLastError?: boolean;
  },
): ProviderSession {
  const nextSession = {
    ...context.session,
    ...patch,
    updatedAt: nowIso(),
  } as ProviderSession & Record<string, unknown>;
  const mutableSession = nextSession as Record<string, unknown>;
  if (options?.clearActiveTurnId) {
    delete mutableSession.activeTurnId;
  }
  if (options?.clearLastError) {
    delete mutableSession.lastError;
  }
  context.session = nextSession;
  return nextSession;
}

const clearActiveTurnState = Effect.fn("clearOpenCodeActiveTurnState")(function* (
  context: OpenCodeSessionContext,
  options?: { readonly cancelGatewayTurn?: boolean },
) {
  if (options?.cancelGatewayTurn !== false) {
    yield* cancelAgentGatewayTurn(context.gatewaySessionLease, context.activeTurnId);
  }
  if (context.pendingHarnessPolicyTurnId === context.activeTurnId) {
    context.pendingHarnessPolicyTurnId = undefined;
  }
  if (context.activeTurnId) {
    forgetOpenCodePart(context, openCodeNextTextItemId(context.activeTurnId));
  }
  // Child tool parts are only observed while the parent owns the related
  // session. Release them before later child-removal events stop being routed.
  for (const [partId, part] of context.partById) {
    if (context.relatedSessionIds.has(part.sessionID)) {
      forgetOpenCodePart(context, partId);
      context.messageRoleById.delete(part.messageID);
      context.messageSnapshotKeyById.delete(part.messageID);
    }
  }
  context.activeTurnId = undefined;
  context.activeTurnEventSerial = 0;
  context.activeTurnProviderActivitySerial = 0;
  context.activeTurnCompletionActivitySerial = 0;
  context.activeTurnSawToolCallFinish = false;
  context.activeTurnSawFinalAssistant = false;
  context.activeTurnFinalAssistantMessageId = undefined;
  context.activeTurnToolCallIdleWatchdogStarted = false;
  context.toolInputByCallId.clear();
  context.activeInteractionMode = undefined;
  context.activeAgent = undefined;
  context.activeVariant = undefined;
  context.latestTurnCostUsd = undefined;
  context.relatedSessionIds.clear();
  // Deliberately NOT cleared here: a permission resolved by policy or permission.list at the
  // tail of a turn can have its permission.replied echo arrive after turn teardown. Dropping
  // the id first would misclassify that echo as a real resolution (an orphaned "Approval
  // resolved" in the UI). Ids are unique per request so stale entries are inert; the sets are
  // freed with the session context when the session is removed.
});

function markOpenCodeTurnProviderActivity(
  context: OpenCodeSessionContext,
  turnId: TurnId | undefined,
): void {
  if (!turnId || context.activeTurnId !== turnId) {
    return;
  }
  context.activeTurnProviderActivitySerial += 1;
}

function markOpenCodeTurnCompletionActivity(
  context: OpenCodeSessionContext,
  turnId: TurnId | undefined,
): void {
  if (!turnId || context.activeTurnId !== turnId) {
    return;
  }
  context.activeTurnCompletionActivitySerial += 1;
}

function openCodeNextTextItemId(turnId: TurnId): string {
  return `${turnId}-next-text`;
}

function isoFromOpenCodeTimestamp(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? new Date(value).toISOString()
    : undefined;
}

function openCodeToolContentText(content: unknown): string | undefined {
  if (!Array.isArray(content)) {
    return undefined;
  }
  const text = content
    .flatMap((item) =>
      item && typeof item === "object" && "type" in item && item.type === "text"
        ? [String((item as { text?: unknown }).text ?? "")]
        : [],
    )
    .join("\n")
    .trim();
  return text.length > 0 ? text : undefined;
}

function trimNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isOpenCodeTerminalStepFinish(value: unknown): boolean {
  const finish = trimNonEmptyString(value)?.toLowerCase().replace(/_/gu, "-");
  if (!finish) {
    return false;
  }
  return !["tool-call", "tool-calls", "function-call", "continue", "unknown"].includes(finish);
}

function isOpenCodeToolCallFinish(value: unknown): boolean {
  const finish = trimNonEmptyString(value)?.toLowerCase().replace(/_/gu, "-");
  return finish === "tool-call" || finish === "tool-calls" || finish === "function-call";
}

function isOpenCodeCompletedAssistantMessage(entry: OpenCodeMessageSnapshot): boolean {
  if (entry.info.role !== "assistant") {
    return false;
  }
  const finish = trimNonEmptyString(entry.info.finish);
  if (finish !== undefined && !isOpenCodeTerminalStepFinish(finish)) {
    return false;
  }
  const time = entry.info.time;
  if (
    time &&
    typeof time === "object" &&
    !Array.isArray(time) &&
    typeof (time as { completed?: unknown }).completed === "number"
  ) {
    return true;
  }
  return finish !== undefined;
}

function trackActiveTurnAssistantFinish(
  context: OpenCodeSessionContext,
  turnId: TurnId | undefined,
  entry: OpenCodeMessageSnapshot,
): void {
  if (!turnId || context.activeTurnId !== turnId || entry.info.role !== "assistant") {
    return;
  }
  if (isOpenCodeToolCallFinish(entry.info.finish)) {
    context.activeTurnSawToolCallFinish = true;
  }
  if (isOpenCodeCompletedAssistantMessage(entry)) {
    context.activeTurnSawFinalAssistant = true;
    context.activeTurnFinalAssistantMessageId = entry.info.id;
    markOpenCodeTurnCompletionActivity(context, turnId);
  }
}

function areOpenCodeAssistantTextPartsSettled(parts: ReadonlyArray<Part>): boolean {
  let sawTextPart = false;
  for (const part of parts) {
    if (part.type !== "text") {
      continue;
    }
    sawTextPart = true;
    if (!isCompletedOpenCodeAssistantTextPart(part)) {
      return false;
    }
  }
  return sawTextPart;
}

function isOpenCodeAssistantMessageTextSettled(
  context: OpenCodeSessionContext,
  messageId: string,
): boolean {
  const messageParts = context.partById.partsForMessage(messageId);
  return (
    areOpenCodeAssistantTextPartsSettled(messageParts) &&
    messageParts.every(
      (part) => part.type !== "text" || context.completedAssistantPartIds.has(part.id),
    )
  );
}

function isCompletedOpenCodeAssistantTextPart(part: Part): boolean {
  return part.type === "text" && part.time?.end !== undefined;
}

function extractResumeSessionId(resumeCursor: unknown): string | undefined {
  if (typeof resumeCursor === "string" && resumeCursor.trim().length > 0) {
    return resumeCursor.trim();
  }
  if (
    resumeCursor &&
    typeof resumeCursor === "object" &&
    "openCodeSessionId" in resumeCursor &&
    typeof resumeCursor.openCodeSessionId === "string" &&
    resumeCursor.openCodeSessionId.trim().length > 0
  ) {
    return resumeCursor.openCodeSessionId.trim();
  }
  return undefined;
}

function extractResumeCwd(resumeCursor: unknown): string | undefined {
  if (
    resumeCursor &&
    typeof resumeCursor === "object" &&
    "cwd" in resumeCursor &&
    typeof resumeCursor.cwd === "string" &&
    resumeCursor.cwd.trim().length > 0
  ) {
    return resumeCursor.cwd.trim();
  }
  return undefined;
}

function extractHarnessPolicyDelivery(
  resumeCursor: unknown,
): OpenCodeHarnessPolicyDelivery | undefined {
  if (
    resumeCursor &&
    typeof resumeCursor === "object" &&
    "harnessPolicyDelivery" in resumeCursor &&
    resumeCursor.harnessPolicyDelivery &&
    typeof resumeCursor.harnessPolicyDelivery === "object"
  ) {
    const delivery = resumeCursor.harnessPolicyDelivery;
    if (
      "sessionId" in delivery &&
      typeof delivery.sessionId === "string" &&
      delivery.sessionId.trim().length > 0 &&
      "policyVersion" in delivery &&
      typeof delivery.policyVersion === "string" &&
      delivery.policyVersion.trim().length > 0 &&
      "gatewayControlAvailable" in delivery &&
      typeof delivery.gatewayControlAvailable === "boolean"
    ) {
      return {
        sessionId: delivery.sessionId.trim(),
        policyVersion: delivery.policyVersion.trim(),
        gatewayControlAvailable: delivery.gatewayControlAvailable,
        enableComputerControl:
          "enableComputerControl" in delivery && delivery.enableComputerControl === true,
      };
    }
  }
  return undefined;
}

function isMatchingHarnessPolicyDelivery(
  delivery: OpenCodeHarnessPolicyDelivery | undefined,
  input: {
    readonly sessionId: string;
    readonly gatewayControlAvailable: boolean;
    readonly enableComputerControl?: boolean;
  },
): boolean {
  return (
    delivery?.sessionId === input.sessionId &&
    delivery.policyVersion === SYNARA_HARNESS_POLICY_VERSION &&
    delivery.gatewayControlAvailable === input.gatewayControlAvailable &&
    (delivery.enableComputerControl === true) === (input.enableComputerControl === true)
  );
}

function buildOpenCodeResumeCursor(input: {
  readonly openCodeSessionId: string;
  readonly cwd: string;
  readonly harnessPolicyDelivered?: boolean;
  readonly gatewayControlAvailable: boolean;
  readonly enableComputerControl?: boolean;
}): OpenCodeResumeCursor {
  return {
    openCodeSessionId: input.openCodeSessionId,
    cwd: input.cwd,
    ...(input.harnessPolicyDelivered
      ? {
          harnessPolicyDelivery: {
            sessionId: input.openCodeSessionId,
            policyVersion: SYNARA_HARNESS_POLICY_VERSION,
            gatewayControlAvailable: input.gatewayControlAvailable,
            enableComputerControl: input.enableComputerControl === true,
          },
        }
      : {}),
  };
}

function markOpenCodeHarnessPolicyDelivered(context: OpenCodeSessionContext, turnId: TurnId): void {
  if (context.pendingHarnessPolicyTurnId !== turnId) {
    return;
  }
  context.pendingHarnessPolicyTurnId = undefined;
  context.harnessPolicyDelivered = true;
  updateProviderSession(context, {
    resumeCursor: buildOpenCodeResumeCursor({
      openCodeSessionId: context.openCodeSessionId,
      cwd: context.directory,
      harnessPolicyDelivered: true,
      gatewayControlAvailable: context.gatewayControlAvailable,
      enableComputerControl: context.enableComputerControl === true,
    }),
  });
}

function openCodeRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function rememberRelatedOpenCodeSession(
  context: OpenCodeSessionContext,
  part: Extract<Part, { type: "tool" }>,
): void {
  const state = openCodeRecord(part.state);
  const metadata = openCodeRecord(state?.metadata) ?? openCodeRecord(part.metadata);
  const childSessionId =
    trimNonEmptyString(metadata?.sessionId) ?? trimNonEmptyString(metadata?.sessionID);
  if (!childSessionId || childSessionId === context.openCodeSessionId) {
    return;
  }
  context.relatedSessionIds.add(childSessionId);
}

const OPENCODE_BACKGROUND_TASK_ALIAS_LIMIT = 64;

function rememberOpenCodeBackgroundTaskAlias(
  context: OpenCodeSessionContext,
  aliasTaskId: string,
  owningTaskId: string,
): void {
  if (
    !context.backgroundTaskIdAliases.has(aliasTaskId) &&
    context.backgroundTaskIdAliases.size >= OPENCODE_BACKGROUND_TASK_ALIAS_LIMIT
  ) {
    const oldest = context.backgroundTaskIdAliases.keys().next().value;
    if (oldest !== undefined) {
      context.backgroundTaskIdAliases.delete(oldest);
    }
  }
  context.backgroundTaskIdAliases.set(aliasTaskId, owningTaskId);
}

// Shell exits are kept only until their launch part is registered. The bound is
// generous enough for a turn that backgrounds several commands.
const OPENCODE_PENDING_SHELL_EXIT_LIMIT = 64;

function rememberOpenCodePendingShellExit(
  context: OpenCodeSessionContext,
  shellId: string,
  settlement: OpenCodeShellSettlement,
): void {
  if (
    !context.pendingShellExits.has(shellId) &&
    context.pendingShellExits.size >= OPENCODE_PENDING_SHELL_EXIT_LIMIT
  ) {
    const oldest = context.pendingShellExits.keys().next().value;
    if (oldest !== undefined) {
      context.pendingShellExits.delete(oldest);
    }
  }
  context.pendingShellExits.set(shellId, settlement);
}

// The legacy stream's result events omit the launching input, so the call's
// input is kept from `session.next.tool.called` until its result arrives. The
// cache is bounded: only a launch's own brief is ever read from it.
const OPENCODE_TOOL_INPUT_CACHE_LIMIT = 32;

function rememberOpenCodeToolInput(
  context: OpenCodeSessionContext,
  callId: string,
  tool: string,
  input: unknown,
): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return;
  }
  if (
    !context.toolInputByCallId.has(callId) &&
    context.toolInputByCallId.size >= OPENCODE_TOOL_INPUT_CACHE_LIMIT
  ) {
    const oldest = context.toolInputByCallId.keys().next().value;
    if (oldest !== undefined) {
      context.toolInputByCallId.delete(oldest);
    }
  }
  context.toolInputByCallId.set(callId, { tool, input: input as Record<string, unknown> });
}

interface OpenCodeSubagentSpawn {
  readonly childSessionId: string;
  readonly description: string | undefined;
  readonly subagentType: string | undefined;
  readonly prompt: string | undefined;
  readonly background: boolean;
}

// A tool part that launched a native subagent session through OpenCode's task
// tool. It reads the child session id the same way rememberRelatedOpenCodeSession
// does, but also keeps the launch identity so Synara can create and title the
// child thread instead of flattening the work onto the parent.
function openCodeSubagentSpawnFromPart(
  part: Extract<Part, { type: "tool" }>,
): OpenCodeSubagentSpawn | null {
  if (toToolLifecycleItemType(part.tool) !== "collab_agent_tool_call") {
    return null;
  }
  const state = openCodeRecord(part.state);
  const metadata = openCodeRecord(state?.metadata) ?? openCodeRecord(part.metadata);
  const childSessionId =
    trimNonEmptyString(metadata?.sessionId) ?? trimNonEmptyString(metadata?.sessionID);
  if (!childSessionId) {
    return null;
  }
  const input = openCodeRecord(state?.input);
  return {
    childSessionId,
    description: trimNonEmptyString(state?.title) ?? trimNonEmptyString(input?.description),
    subagentType: trimNonEmptyString(input?.subagent_type) ?? trimNonEmptyString(input?.agent),
    prompt: trimNonEmptyString(input?.prompt) ?? trimNonEmptyString(input?.message),
    background: metadata?.background === true,
  };
}

function subscribedEventSessionId(event: OpenCodeSubscribedEvent): string | undefined {
  if (!("properties" in event)) {
    return undefined;
  }

  const properties = event.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return undefined;
  }

  const sessionId = (properties as { readonly sessionID?: unknown }).sessionID;
  return typeof sessionId === "string" ? sessionId : undefined;
}

function shouldHandleRelatedOpenCodeSessionEvent(event: OpenCodeSubscribedEvent): boolean {
  if (event.type.startsWith("session.next.tool.") || event.type.startsWith("session.next.shell.")) {
    return true;
  }
  if (event.type === "message.part.updated") {
    return event.properties.part.type === "tool";
  }
  return (
    event.type === "permission.asked" ||
    event.type === "permission.replied" ||
    event.type === "question.asked" ||
    event.type === "question.replied" ||
    event.type === "question.rejected" ||
    event.type === "message.removed" ||
    event.type === "message.part.removed" ||
    event.type === "session.error"
  );
}

function isOpenCodeBackgroundSessionLifecycleEvent(event: OpenCodeSubscribedEvent): boolean {
  return (
    event.type === "session.status" ||
    event.type === "synara.opencode.execution" ||
    event.type === "synara.opencode.execution.started" ||
    event.type === "session.idle" ||
    event.type === "session.error"
  );
}

type OpenCodeSubagentTurnSignal = "none" | "execution" | "prompt";

// A settled child can still receive transcript and permission updates. Wait
// for an execution signal before assigning another turn to the child. A busy
// status or an execution-started event can be a late continuation of work the
// user already stopped, so only an explicit new prompt may clear the stop
// fence; everything else must honor it.
function subagentTurnSignal(event: OpenCodeSubscribedEvent): OpenCodeSubagentTurnSignal {
  if (event.type === "session.next.prompted" || event.type === "synara.opencode.prompt.enqueued") {
    return "prompt";
  }
  if (event.type === "session.status") {
    return event.properties.status.type === "busy" || event.properties.status.type === "retry"
      ? "execution"
      : "none";
  }
  return event.type === "synara.opencode.execution.started" ||
    event.type === "session.next.step.started"
    ? "execution"
    : "none";
}

function shouldHandleSubscribedEvent(
  context: OpenCodeSessionContext,
  event: OpenCodeSubscribedEvent,
): boolean {
  const sessionId = subscribedEventSessionId(event);
  if (sessionId !== undefined) {
    return (
      sessionId === context.openCodeSessionId ||
      // A native subagent session is routed like the root's own session: every
      // event type is admitted, then handleSubscribedEvent resolves the child context.
      context.subagentSessions.has(sessionId) ||
      (context.relatedSessionIds.has(sessionId) &&
        shouldHandleRelatedOpenCodeSessionEvent(event)) ||
      (context.backgroundTaskIdBySessionId.has(sessionId) &&
        isOpenCodeBackgroundSessionLifecycleEvent(event))
    );
  }

  return (
    context.activeTurnId !== undefined &&
    (event.type === "session.error" || event.type === "session.idle")
  );
}

function isOpenCodeTurnProviderActivityEvent(
  context: OpenCodeSessionContext,
  event: OpenCodeSubscribedEvent,
): boolean {
  switch (event.type) {
    case "message.updated":
      return event.properties.info.role === "assistant";
    case "message.part.delta": {
      const part = context.partById.get(event.properties.partID);
      return part ? messageRoleForPart(context, part) === "assistant" : false;
    }
    case "message.part.updated":
      return messageRoleForPart(context, event.properties.part) === "assistant";
    case "session.status":
      return event.properties.status.type === "busy" || event.properties.status.type === "retry";
    case "permission.asked":
    case "question.asked":
    case "todo.updated":
    case "session.compacted":
    case "session.error":
    case "session.idle":
      return true;
    default:
      return event.type.startsWith("session.next.");
  }
}

type OpenCodeAssistantTokens = AssistantMessage["tokens"];

interface NormalizedOpenCodeTokens {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

function readOpenCodeTokens(tokens: unknown): NormalizedOpenCodeTokens | undefined {
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) {
    return undefined;
  }
  const tokenRecord = tokens as Partial<OpenCodeAssistantTokens>;
  const inputTokens = nonNegativeInteger(tokenRecord.input);
  const outputTokens = nonNegativeInteger(tokenRecord.output);
  const reasoningOutputTokens = nonNegativeInteger(tokenRecord.reasoning);
  const cacheReadTokens = nonNegativeInteger(tokenRecord.cache?.read);
  const cacheWriteTokens = nonNegativeInteger(tokenRecord.cache?.write);
  if (
    inputTokens === undefined ||
    outputTokens === undefined ||
    reasoningOutputTokens === undefined ||
    cacheReadTokens === undefined ||
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }

  return {
    inputTokens,
    outputTokens,
    reasoningOutputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

export function normalizeOpenCodeTokenUsage(
  tokens: unknown,
  maxTokens?: number | undefined,
): ThreadTokenUsageSnapshot | undefined {
  const normalizedTokens = readOpenCodeTokens(tokens);
  if (!normalizedTokens) {
    return undefined;
  }

  const { inputTokens, outputTokens, reasoningOutputTokens, cacheReadTokens, cacheWriteTokens } =
    normalizedTokens;
  const cachedInputTokens = cacheReadTokens + cacheWriteTokens;
  const totalProcessedTokens =
    inputTokens + cachedInputTokens + outputTokens + reasoningOutputTokens;
  if (totalProcessedTokens <= 0) {
    return undefined;
  }

  const normalizedMaxTokens = positiveInteger(maxTokens);
  const usedTokens =
    normalizedMaxTokens !== undefined
      ? Math.min(totalProcessedTokens, normalizedMaxTokens)
      : totalProcessedTokens;

  return {
    usedTokens,
    totalProcessedTokens,
    ...(normalizedMaxTokens !== undefined ? { maxTokens: normalizedMaxTokens } : {}),
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    lastUsedTokens: usedTokens,
    lastInputTokens: inputTokens,
    lastCachedInputTokens: cachedInputTokens,
    lastOutputTokens: outputTokens,
    lastReasoningOutputTokens: reasoningOutputTokens,
  };
}

function buildOpenCodeTokenUsageKey(input: {
  readonly messageId: string;
  readonly tokens: OpenCodeAssistantTokens;
  readonly maxTokens?: number | undefined;
}): string | undefined {
  const normalizedTokens = readOpenCodeTokens(input.tokens);
  if (!normalizedTokens) {
    return undefined;
  }

  const { inputTokens, outputTokens, reasoningOutputTokens, cacheReadTokens, cacheWriteTokens } =
    normalizedTokens;
  return [
    input.messageId,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningOutputTokens,
    positiveInteger(input.maxTokens) ?? "",
  ].join(":");
}

function replaceModelContextLimits(
  context: OpenCodeSessionContext,
  limits: ReadonlyMap<string, number>,
): void {
  context.modelContextLimitBySlug.clear();
  for (const [slug, limit] of limits) {
    context.modelContextLimitBySlug.set(slug, limit);
  }
}

function buildOpenCodeThreadSnapshot(input: {
  readonly threadId: ThreadId;
  readonly messages: ReadonlyArray<OpenCodeMessageSnapshot>;
  readonly cwd?: string | null;
}) {
  return {
    threadId: input.threadId,
    turns: input.messages.map((entry) => ({
      id: TurnId.makeUnsafe(entry.info.id),
      items: [entry],
    })),
    cwd: input.cwd ?? null,
  };
}

const releaseOpenCodeSessionResources = Effect.fn("releaseOpenCodeSessionResources")(function* (
  context: OpenCodeSessionContext,
  beforeRelease?: Effect.Effect<void>,
) {
  // Abort the network reader before closing the scope whose fibers await it.
  context.eventsAbortController.abort();
  yield* Effect.gen(function* () {
    if (beforeRelease !== undefined) {
      yield* beforeRelease;
    }
    yield* clearActiveTurnState(context);
    context.backgroundTasks.clear();
    context.backgroundTaskIdBySessionId.clear();
    context.backgroundTaskIdAliases.clear();
    context.pendingShellExits.clear();
    context.subagentSessions.clear();
  }).pipe(
    Effect.ensuring(
      Scope.close(context.sessionScope, Exit.void).pipe(
        Effect.ensuring(Effect.sync(() => releaseOpenCodeGatewayLease(context))),
      ),
    ),
  );
});

const retireOpenCodeContext = (
  context: OpenCodeSessionContext,
  whileRetiring: Effect.Effect<void>,
  beforeRelease?: Effect.Effect<void>,
  options?: {
    readonly waitForCurrentRelease?: boolean;
  },
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      if (yield* Ref.getAndSet(context.stopped, true)) {
        // The stopped flag blocks sends as soon as teardown starts. Only the
        // teardown result authorizes another caller to report a stop.
        if (options?.waitForCurrentRelease !== false) {
          yield* restore(Deferred.await(context.stopOutcome));
        }
        return false;
      }
      yield* restore(whileRetiring).pipe(
        // Cancellation of the provider request must still close the local scope.
        Effect.onExit(() =>
          releaseOpenCodeSessionResources(context, beforeRelease).pipe(
            // Native abort failures stay out of this one-shot result: they are
            // retried through `nativeAbort`, while a failed release cannot be.
            Effect.onExit((releaseExit) =>
              Deferred.done(context.stopOutcome, releaseExit).pipe(Effect.asVoid),
            ),
          ),
        ),
      );
      return true;
    }),
  );

const failOnAnyOpenCodeExitFailure = <E>(
  exits: ReadonlyArray<Exit.Exit<unknown, E>>,
): Effect.Effect<void, E> => {
  const failures = exits.flatMap((exit) => (Exit.isFailure(exit) ? exit.cause.reasons : []));
  return failures.length > 0 ? Effect.failCause(Cause.fromReasons(failures)) : Effect.void;
};

// The address key of an external server. One server spelled differently
// (loopback alias, default port, trailing slash) must still count as reachable.
function openCodeServerAddressKey(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const url = new URL(trimmed);
    const host = isLoopbackHost(url.hostname) ? "loopback" : url.hostname;
    const defaultPort = url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "";
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${host}:${url.port || defaultPort}${path}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

// Transport errors can name the server address. Keep it out of the detail
// that Stop, Stop all, and shutdown report.
function redactOpenCodeServerAddress(detail: string, serverUrl: string): string {
  let redacted = detail;
  try {
    const url = new URL(serverUrl.trim());
    for (const spelling of [url.href, url.origin, url.host, url.hostname]) {
      if (spelling) redacted = redacted.split(spelling).join("<server>");
    }
  } catch {
    redacted = redacted.split(serverUrl.trim()).join("<server>");
  }
  return redacted;
}

/** A Stop's whole abort phase shares one deadline, so timeouts do not add up. */
const openCodeNativeAbortDeadline = (state: OpenCodeNativeAbortState) =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => now + state.timeoutMs));

// A provider that accepts the request and never answers must not hang Stop,
// restart, or shutdown. A timed-out abort is unconfirmed, never a success.
const abortOpenCodeNativeSession = (target: OpenCodeNativeAbortTarget, deadlineMs: number) =>
  Effect.gen(function* () {
    const remainingMs = Math.max(0, deadlineMs - (yield* Clock.currentTimeMillis));
    const result = yield* runOpenCodeSdk("session.abort", (signal) =>
      target.client.session.abort({ sessionID: target.openCodeSessionId }, { signal }),
    ).pipe(
      Effect.mapError(
        (error) =>
          new OpenCodeRuntimeError({
            operation: "session.abort",
            detail: redactOpenCodeServerAddress(error.detail, target.server.url),
          }),
      ),
      Effect.timeoutOrElse({
        duration: remainingMs,
        onTimeout: () =>
          Effect.fail(
            new OpenCodeRuntimeError({
              operation: "session.abort",
              detail: "The provider did not answer the abort before the stop deadline.",
            }),
          ),
      }),
    );
    if (result.data === true) return;
    const cause = {
      data: result.data === false ? false : null,
      response: { status: result.response?.status },
      ...(result.error !== undefined ? { error: result.error } : {}),
    };
    return yield* new OpenCodeRuntimeError({
      operation: "session.abort",
      detail: redactOpenCodeServerAddress(openCodeRuntimeErrorDetail(cause), target.server.url),
      cause,
    });
  });

function isOpenCodeNativeAbortError(cause: unknown): cause is OpenCodeRuntimeError {
  return OpenCodeRuntimeError.is(cause) && cause.operation === "session.abort";
}

const openCodeNativeAbortServerState = (target: OpenCodeNativeAbortTarget) =>
  target.server.poolEntryState ?? Effect.succeed<OpenCodePoolEntryState>("serving");

// The native session runs inside the server root. A root proven exited ended
// it, even when reparented descendants may have escaped the tree snapshot.
const isOpenCodeNativeWorkEndedBy = (state: OpenCodePoolEntryState) =>
  state === "stopped" || state === "root-stopped";

// A fresh start may leave an unconfirmed native session behind only when it
// cannot reach the server that owns it: an external server at another address,
// or a managed pool entry that was retired. Serving pool entries can be reused.
const isOpenCodeNativeAbortTargetUnreachableFrom = (
  target: OpenCodeNativeAbortTarget,
  nextExternalServerUrl: string | undefined,
) =>
  target.server.external
    ? Effect.succeed(
        nextExternalServerUrl === undefined ||
          openCodeServerAddressKey(target.server.url) !==
            openCodeServerAddressKey(nextExternalServerUrl),
      )
    : openCodeNativeAbortServerState(target).pipe(Effect.map((state) => state !== "serving"));

const forgetOpenCodeNativeAbortTarget = (
  state: OpenCodeNativeAbortState,
  target: OpenCodeNativeAbortTarget,
) =>
  Effect.sync(() => {
    state.pending = state.pending.filter((pending) => pending !== target);
  });

// A shared or external process can keep running native work after its client
// connection closes, so only the provider's acknowledgement, or the pool's
// proof that the server root exited, retires a target. Every other target
// stays pending for the next stop or restart.
const requireOpenCodeNativeAbortAcknowledgement = (
  state: OpenCodeNativeAbortState,
  targets: ReadonlyArray<OpenCodeNativeAbortTarget>,
  deadlineMs: number,
) =>
  Effect.forEach(
    targets,
    (target) =>
      Effect.gen(function* () {
        if (isOpenCodeNativeWorkEndedBy(yield* openCodeNativeAbortServerState(target))) {
          return yield* forgetOpenCodeNativeAbortTarget(state, target);
        }
        yield* abortOpenCodeNativeSession(target, deadlineMs);
        return yield* forgetOpenCodeNativeAbortTarget(state, target);
      }).pipe(Effect.orDie, Effect.exit),
    { concurrency: "unbounded" },
  ).pipe(Effect.flatMap(failOnAnyOpenCodeExitFailure));

const retryPendingOpenCodeNativeAborts = (state: OpenCodeNativeAbortState, deadlineMs: number) =>
  state.retryLock.withPermits(1)(
    Effect.suspend(() => {
      const pending = state.pending;
      if (pending.length === 0) return Effect.succeed(false);
      return requireOpenCodeNativeAbortAcknowledgement(state, pending, deadlineMs).pipe(
        Effect.as(true),
      );
    }),
  );

/**
 * Retires a context and its native sessions. Resolves `true` only when this
 * call confirmed a native abort that an earlier stop could not. Every abort
 * request ends by `deadline` (default: now plus the configured abort timeout).
 */
const stopOpenCodeContext = Effect.fn("stopOpenCodeContext")(function* (
  context: OpenCodeSessionContext,
  beforeRelease?: Effect.Effect<void>,
  deadline?: number,
) {
  const deadlineMs = deadline ?? (yield* openCodeNativeAbortDeadline(context.nativeAbort));
  const children: ReadonlyArray<OpenCodeNativeAbortTarget> = [...context.subagentSessions.values()];
  if (context.ownsServerProcess) {
    // Closing the private process scope stops its native work; abort is best effort.
    const abort = (target: OpenCodeNativeAbortTarget) =>
      abortOpenCodeNativeSession(target, deadlineMs).pipe(Effect.ignore({ log: true }));
    yield* retireOpenCodeContext(
      context,
      Effect.gen(function* () {
        yield* Effect.forEach(children, abort, { concurrency: "unbounded", discard: true });
        yield* abort(context);
      }),
      beforeRelease,
    );
    return false;
  }

  const state = context.nativeAbort;
  let retiredByThisCall = false;
  const retired = yield* Effect.exit(
    retireOpenCodeContext(
      context,
      Effect.suspend(() => {
        retiredByThisCall = true;
        const targets = [...children, context];
        state.pending = targets;
        // Every abort is sent at once inside the one deadline, so a child abort
        // that hangs until the deadline cannot leave the root abort no time.
        return requireOpenCodeNativeAbortAcknowledgement(state, targets, deadlineMs);
      }),
      beforeRelease,
    ),
  );
  if (Exit.isFailure(retired) && Cause.hasInterrupts(retired.cause)) {
    return yield* Effect.failCause(retired.cause);
  }
  // The first stop reports its own abort failures. A later stop or restart
  // retries them so one rejected abort cannot retain the thread forever. A
  // failed local teardown is still reported, since nothing here can retry it.
  const retried = retiredByThisCall
    ? Exit.succeed(false)
    : yield* Effect.exit(retryPendingOpenCodeNativeAborts(state, deadlineMs));
  yield* failOnAnyOpenCodeExitFailure([retired, retried]);
  return Exit.isSuccess(retried) && retried.value;
});

export function makeOpenCodeAdapterLive(options?: OpenCodeAdapterLiveOptions) {
  const adapterConfig = options?.adapterConfig ?? OPENCODE_ADAPTER_CONFIG;
  return Layer.effect(
    OpenCodeAdapter,
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig;
      const openCodeRuntime = yield* OpenCodeRuntime;
      const agentGatewayCredentials = Option.getOrUndefined(
        yield* Effect.serviceOption(AgentGatewayCredentials),
      );
      const provider = adapterConfig.provider;
      const buildEventBase = (
        input: Omit<
          Parameters<typeof buildProviderEventBase>[0],
          "provider" | "runtimeEventSource"
        >,
      ) =>
        buildProviderEventBase({
          provider,
          runtimeEventSource: adapterConfig.runtimeEventSource,
          ...input,
        });
      const toAdapterRequestError = (cause: OpenCodeRuntimeError) =>
        toRequestError(provider, cause);
      const toAdapterProcessError = (
        threadId: ThreadId,
        primaryError: unknown,
        options?: OpenCodeProcessErrorOptions,
      ) => toProcessError(provider, threadId, primaryError, options);
      const ensureAdapterSessionContext = (threadId: ThreadId) =>
        ensureSessionContext(provider, sessions, threadId);
      const promptSubmissionInlineWaitMs =
        options?.promptSubmissionInlineWaitMs ?? OPENCODE_PROMPT_SUBMISSION_INLINE_WAIT_MS;
      const nativeAbortTimeoutMs =
        options?.nativeAbortTimeoutMs ?? OPENCODE_NATIVE_ABORT_TIMEOUT_MS;
      const permissionReplyAckDelaysMs =
        options?.permissionReplyAckDelaysMs?.filter(
          (delayMs) => Number.isFinite(delayMs) && delayMs > 0,
        ) ?? OPENCODE_PERMISSION_REPLY_ACK_DELAYS_MS;
      const prematureIdleCompletionGraceMs = options?.prematureIdleCompletionGraceMs ?? 10_000;
      const nativeEventLogger =
        options?.nativeEventLogger ??
        (options?.nativeEventLogPath !== undefined
          ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
              stream: "native",
            })
          : undefined);
      const managedNativeEventLogger =
        options?.nativeEventLogger === undefined ? nativeEventLogger : undefined;
      const runtimeEvents = yield* Queue.bounded<ProviderRuntimeEvent>(
        options?.runtimeEventBufferCapacity ?? PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
      );
      const sessions = new Map<ThreadId, OpenCodeSessionContext>();

      // The child turns belong to separate threads and need their own terminal events.
      const settleActiveSubagentTurns = (
        children: Iterable<OpenCodeSessionContext>,
        outcome: {
          readonly raw: unknown;
          readonly interrupted?: boolean;
          readonly errorMessage?: string;
        },
      ) =>
        Effect.forEach(
          children,
          (child) => {
            const turnId = child.activeTurnId;
            return turnId === undefined
              ? Effect.void
              : completeOpenCodeTurn(child, { turnId, ...outcome });
          },
          { concurrency: "unbounded", discard: true },
        );

      const stopOpenCodeContextTree = (
        context: OpenCodeSessionContext,
        beforeRelease?: Effect.Effect<void>,
        deadlineMs?: number,
      ) =>
        Effect.gen(function* () {
          yield* settleActiveSubagentTurns([...context.subagentSessions.values()], {
            raw: { source: "synara.opencode.stop", reason: "Session stopped." },
            interrupted: true,
          });
          // A child that still owns a pending approval or question loses its
          // transport with the root. Its turn.completed cannot settle a child
          // interaction that lives on the child's own thread, so retire those
          // children explicitly, as the unexpected-exit path does.
          yield* retireInteractionOwningChildren(context, "Session stopped.");
          return yield* stopOpenCodeContext(context, beforeRelease, deadlineMs);
        });

      // Native sessions a fresh start left behind on a server it could not
      // reach. They stay reported, and Stop all retries them.
      const unconfirmedNativeAborts = new Set<OpenCodeNativeAbortState>();

      const emitGracefulSessionStop = (context: OpenCodeSessionContext) =>
        emit(context, {
          ...buildEventBase({ threadId: context.session.threadId }),
          type: "session.exited",
          payload: {
            reason: "Session stopped.",
            recoverable: false,
            exitKind: "graceful",
          },
        });

      const stopAllOpenCodeSessions = Effect.fn("stopAllOpenCodeSessions")(function* () {
        // Every abort request in this pass, live or left behind, shares one
        // deadline, so shutdown waits about one abort timeout at most.
        const deadlineMs = (yield* Clock.currentTimeMillis) + nativeAbortTimeoutMs;
        const stopLive = Effect.forEach(
          [...sessions.values()],
          (context) =>
            stopOpenCodeContextTree(
              context,
              settleAllOpenCodeBackgroundTasks(context, { status: "stopped" }),
              deadlineMs,
            ).pipe(
              Effect.flatMap((confirmedRetainedAbort) =>
                Effect.gen(function* () {
                  const { threadId } = context.session;
                  if (sessions.get(threadId) !== context) return;
                  sessions.delete(threadId);
                  // Match stopSession: the failed stop that retained this
                  // context reported no exit.
                  if (confirmedRetainedAbort) yield* emitGracefulSessionStop(context);
                }),
              ),
              Effect.exit,
            ),
          { concurrency: "unbounded" },
        );
        const retryLeftBehind = Effect.forEach(
          [...unconfirmedNativeAborts],
          (state) =>
            retryPendingOpenCodeNativeAborts(state, deadlineMs).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (state.pending.length === 0) unconfirmedNativeAborts.delete(state);
                }),
              ),
              Effect.exit,
            ),
          { concurrency: "unbounded" },
        );
        const [stopped, leftBehind] = yield* Effect.all([stopLive, retryLeftBehind], {
          concurrency: "unbounded",
        });
        yield* failOnAnyOpenCodeExitFailure([...stopped, ...leftBehind]);
      });

      yield* Effect.addFinalizer(() =>
        stopAllOpenCodeSessions().pipe(
          Effect.ensuring(managedNativeEventLogger?.close() ?? Effect.void),
        ),
      );

      // Emits a child-scoped session exit for every child the retired transport
      // can no longer answer, so its pending interaction is settled on the
      // child's own thread before the registry is released.
      const retireInteractionOwningChildren = (context: OpenCodeSessionContext, reason: string) => {
        const owningChildren = new Set<OpenCodeSessionContext>();
        for (const request of [
          ...context.pendingPermissions.values(),
          ...context.pendingQuestions.values(),
        ]) {
          const owner = context.pendingPermissionOwners.get(request.id);
          if (owner !== undefined && owner !== context && owner.subagentRefs !== undefined) {
            owningChildren.add(owner);
          }
          const child = context.subagentSessions.get(request.sessionID);
          if (child !== undefined) owningChildren.add(child);
        }
        return Effect.gen(function* () {
          // Ingestion skips child-scoped turn-interaction cleanup, so a child's
          // own pending rows are settled through its exit and then released.
          yield* Effect.forEach(
            owningChildren,
            (child) =>
              emit(child, {
                ...buildEventBase({ threadId: child.session.threadId }),
                type: "session.exited",
                payload: { reason, recoverable: false, exitKind: "error" },
              }),
            { concurrency: "unbounded", discard: true },
          );
          yield* Effect.sync(() => {
            for (const child of owningChildren) {
              child.pendingPermissions.clear();
              child.pendingQuestions.clear();
              child.pendingPermissionOwners.clear();
            }
            context.pendingPermissions.clear();
            context.pendingQuestions.clear();
            context.pendingPermissionOwners.clear();
            context.pendingQuestionOwners.clear();
          });
        });
      };

      const emit = (context: OpenCodeSessionContext, event: ProviderRuntimeEvent) =>
        Queue.offer(runtimeEvents, {
          ...event,
          // A child context routes its events to the child thread by stamping the
          // provider refs ingestion keys on; the threadId stays the root thread.
          ...(context.subagentRefs
            ? {
                providerRefs: {
                  ...context.subagentRefs,
                  ...event.providerRefs,
                },
              }
            : {}),
          ...(context.session.providerInstanceId &&
          event.providerInstanceId !== context.session.providerInstanceId
            ? { providerInstanceId: context.session.providerInstanceId }
            : {}),
          ...(context.lifecycleGeneration !== undefined
            ? { lifecycleGeneration: context.lifecycleGeneration }
            : {}),
        }).pipe(Effect.asVoid);
      const writeNativeEvent = (
        threadId: ThreadId,
        event: {
          readonly observedAt: string;
          readonly event: Record<string, unknown>;
        },
      ) => (nativeEventLogger ? nativeEventLogger.write(event, threadId) : Effect.void);
      const writeNativeEventBestEffort = (
        threadId: ThreadId,
        event: {
          readonly observedAt: string;
          readonly event: Record<string, unknown>;
        },
      ) => writeNativeEvent(threadId, event).pipe(Effect.catchCause(() => Effect.void));

      const settleOpenCodeBackgroundTask = Effect.fn("settleOpenCodeBackgroundTask")(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly taskId: string;
          readonly status: "completed" | "failed" | "stopped";
          readonly summary?: string | undefined;
          readonly raw?: unknown;
        },
      ) {
        const taskId = context.backgroundTasks.has(input.taskId)
          ? input.taskId
          : (context.backgroundTaskIdAliases.get(input.taskId) ?? input.taskId);
        const task = context.backgroundTasks.get(taskId);
        if (
          task === undefined ||
          (task.settled && !(task.settlementStatus === "completed" && input.status === "failed"))
        ) {
          return false;
        }
        // Child idle can precede task.ts checking its final tool result. Keep
        // a later authoritative failure visible instead of freezing success.
        task.settled = true;
        task.settlementStatus = input.status;
        yield* emit(task.launchContext, {
          ...buildEventBase({
            threadId: task.launchContext.session.threadId,
            turnId: task.launchTurnId,
            raw: input.raw,
          }),
          type: "task.completed",
          payload: {
            taskId: RuntimeTaskId.makeUnsafe(taskId),
            status: input.status,
            ...(input.summary !== undefined ? { summary: input.summary } : {}),
          },
        });
        // A late failure belongs to the child turn that launched the task, even
        // if the same child session has since started another turn.
        const childContext = task.launchContext;
        if (input.status === "failed" && childContext.subagentRefs !== undefined) {
          const childTurnId = task.childTurnId;
          const errorMessage = input.summary ?? "Background task failed.";
          if (childTurnId !== undefined && childContext.activeTurnId === childTurnId) {
            yield* completeOpenCodeTurn(childContext, {
              turnId: childTurnId,
              raw: input.raw,
              errorMessage,
            });
          } else if (childTurnId !== undefined) {
            // Correct the settled turn and explain why its outcome changed.
            yield* emit(childContext, {
              ...buildEventBase({
                threadId: childContext.session.threadId,
                turnId: childTurnId,
                raw: input.raw,
              }),
              type: "runtime.error",
              payload: {
                message: errorMessage,
                class: "provider_error",
              },
            });
            yield* emit(childContext, {
              ...buildEventBase({
                threadId: childContext.session.threadId,
                turnId: childTurnId,
                raw: input.raw,
              }),
              type: "turn.completed",
              payload: {
                state: "failed",
                errorMessage,
              },
            });
          }
        }
        return true;
      });

      // A launch is announced once per call. OpenCode re-publishes the same task
      // part while the child runs and again when it is moved to the background,
      // so only a settled task with a new launching call starts another row.
      const registerOpenCodeBackgroundTask = Effect.fn("registerOpenCodeBackgroundTask")(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly start: OpenCodeBackgroundTaskStart;
          readonly toolUseId: string;
          readonly turnId: TurnId | undefined;
          readonly raw: unknown;
        },
      ) {
        const previous = context.backgroundTasks.get(input.start.taskId);
        if (
          previous !== undefined &&
          (!previous.settled || previous.toolUseId === input.toolUseId)
        ) {
          return false;
        }
        // A second id for the same live child is the same task, not a new one.
        // The lookup is only by a session id some launch established from
        // metadata — never by an id this launch alone claims — so an unverified
        // id cannot absorb a different child's row.
        const owningTaskId =
          input.start.childSessionId !== null
            ? context.backgroundTaskIdBySessionId.get(input.start.childSessionId)
            : context.backgroundTaskIdBySessionId.get(input.start.taskId);
        const owner =
          owningTaskId === undefined ? undefined : context.backgroundTasks.get(owningTaskId);
        if (owningTaskId !== undefined && owner !== undefined && !owner.settled) {
          // A late announcement must preserve the identity of an existing task.
          if (previous === undefined) {
            rememberOpenCodeBackgroundTaskAlias(context, input.start.taskId, owningTaskId);
          }
          return false;
        }
        // A resumed child can report its former alias as the new launch's id.
        // Settle that id against the new launch instead of the earlier job.
        context.backgroundTaskIdAliases.delete(input.start.taskId);
        context.backgroundTasks.set(input.start.taskId, {
          childSessionId: input.start.childSessionId,
          toolUseId: input.toolUseId,
          launchContext: context,
          launchTurnId: input.turnId,
          // A background task the launching child starts is that child's own
          // work, and a later failure must correct the child's recorded turn
          // rather than only the task row.
          ...(context.subagentRefs !== undefined ? { childTurnId: input.turnId } : {}),
          settled: false,
        });
        if (input.start.childSessionId !== null) {
          context.relatedSessionIds.add(input.start.childSessionId);
          context.backgroundTaskIdBySessionId.set(input.start.childSessionId, input.start.taskId);
        }
        const taskId = RuntimeTaskId.makeUnsafe(input.start.taskId);
        yield* emit(context, {
          ...buildEventBase({
            threadId: context.session.threadId,
            turnId: input.turnId,
            raw: input.raw,
          }),
          type: "task.started",
          payload: {
            taskId,
            ...(input.start.description !== undefined
              ? { description: input.start.description }
              : {}),
            // A native task tool always launches its own child session; only
            // the retired delegate plugin reports a task without one.
            taskType: input.start.childSessionId !== null ? "local_agent" : "subagent",
            ...(input.start.subagentType !== undefined
              ? { subagentType: input.start.subagentType }
              : {}),
            toolUseId: input.toolUseId,
          },
        });
        yield* emit(context, {
          ...buildEventBase({
            threadId: context.session.threadId,
            turnId: input.turnId,
            raw: input.raw,
          }),
          type: "task.updated",
          payload: {
            taskId,
            status: "running",
            isBackgrounded: true,
            toolUseId: input.toolUseId,
          },
        });
        return true;
      });

      // Only the server keeps a shell's terminal across a reconnect, and only a
      // V2 server has shell records. A recovered snapshot still reports the
      // hand-off as running, so this is the authoritative check.
      const settleOpenCodeBackgroundShellFromServer = Effect.fn(
        "settleOpenCodeBackgroundShellFromServer",
      )(function* (context: OpenCodeSessionContext, taskId: string) {
        if (!isOpenCodeV2Client(context.client)) return false;
        const settlementExit = yield* Effect.exit(
          runOpenCodeSdk("shell.get", (signal) =>
            openCodeV2ShellSettlement(context.client, taskId, signal),
          ).pipe(Effect.timeout("3 seconds")),
        );
        if (Exit.isFailure(settlementExit)) {
          yield* Effect.logWarning(
            `${adapterConfig.displayName} background shell reconciliation failed`,
            Cause.squash(settlementExit.cause),
          );
          return false;
        }
        const settlement = settlementExit.value;
        if (settlement === undefined) return false;
        return yield* settleOpenCodeBackgroundTask(context, {
          taskId,
          status: settlement.status,
          ...(settlement.summary !== undefined ? { summary: settlement.summary } : {}),
          raw: { source: "synara.opencode.shell.reconciled" },
        });
      });

      // Runs on every (re)subscription: an exit that happened while the stream
      // was down was never delivered, so each live shell row is checked once.
      const reconcileOpenCodeBackgroundShellTasks = Effect.fn(
        "reconcileOpenCodeBackgroundShellTasks",
      )(function* (context: OpenCodeSessionContext) {
        const liveShellTaskIds = [...context.backgroundTasks]
          .filter(([, task]) => task.shell === true && !task.settled)
          .map(([taskId]) => taskId);
        yield* Effect.forEach(
          liveShellTaskIds,
          (taskId) => settleOpenCodeBackgroundShellFromServer(context, taskId),
          { discard: true },
        );
      });

      const registerOpenCodeBackgroundShellTask = Effect.fn("registerOpenCodeBackgroundShellTask")(
        function* (
          context: OpenCodeSessionContext,
          input: {
            readonly shell: OpenCodeBackgroundShellStart;
            readonly toolUseId: string;
            readonly turnId: TurnId | undefined;
            readonly raw: unknown;
          },
        ) {
          const taskId = input.shell.taskId;
          const existing = context.backgroundTasks.get(taskId);
          if (existing !== undefined) {
            return false;
          }
          context.backgroundTasks.set(taskId, {
            childSessionId: null,
            toolUseId: input.toolUseId,
            launchContext: context,
            launchTurnId: input.turnId,
            shell: true,
            settled: false,
          });
          const runtimeTaskId = RuntimeTaskId.makeUnsafe(taskId);
          yield* emit(context, {
            ...buildEventBase({
              threadId: context.session.threadId,
              turnId: input.turnId,
              raw: input.raw,
            }),
            type: "task.started",
            payload: {
              taskId: runtimeTaskId,
              description: input.shell.command,
              taskType: "local_bash",
              toolUseId: input.toolUseId,
            },
          });
          yield* emit(context, {
            ...buildEventBase({
              threadId: context.session.threadId,
              turnId: input.turnId,
              raw: input.raw,
            }),
            type: "task.updated",
            payload: {
              taskId: runtimeTaskId,
              status: "running",
              isBackgrounded: true,
              toolUseId: input.toolUseId,
            },
          });
          // The launch part can arrive after its shell already exited: a
          // reconnect drops the exit event, and a recovered snapshot still
          // reports the hand-off as running. Settle from the retained exit or,
          // failing that, from the server's own shell record.
          const pendingShellExit = context.pendingShellExits.get(taskId);
          if (pendingShellExit !== undefined) {
            context.pendingShellExits.delete(taskId);
            yield* settleOpenCodeBackgroundTask(context, {
              taskId,
              status: pendingShellExit.status,
              ...(pendingShellExit.summary !== undefined
                ? { summary: pendingShellExit.summary }
                : {}),
              raw: { source: "synara.opencode.shell.early-exit" },
            });
          } else {
            yield* settleOpenCodeBackgroundShellFromServer(context, taskId);
          }
          return true;
        },
      );

      const settleAllOpenCodeBackgroundTasks = (
        context: OpenCodeSessionContext,
        input: { readonly status: "stopped" | "failed"; readonly raw?: unknown },
      ) =>
        Effect.forEach(
          context.backgroundTasks,
          ([taskId, task]) =>
            task.settled
              ? Effect.void
              : settleOpenCodeBackgroundTask(context, {
                  taskId,
                  status: input.status,
                  raw: input.raw,
                }),
          { discard: true },
        );

      const emitContextCompactionProgress = Effect.fn("emitContextCompactionProgress")(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly turnId?: TurnId | undefined;
          readonly detail?: string | undefined;
          readonly raw?: unknown;
          readonly data?: unknown;
        },
      ) {
        yield* emit(context, {
          ...buildEventBase({
            threadId: context.session.threadId,
            turnId: input.turnId,
            raw: input.raw,
          }),
          type: "item.updated",
          payload: {
            itemType: "context_compaction",
            status: "inProgress",
            detail: input.detail ?? "Compacting context",
            ...(input.data !== undefined ? { data: input.data } : {}),
          },
        });
      });

      const emitContextCompacted = Effect.fn("emitContextCompacted")(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly turnId?: TurnId | undefined;
          readonly raw?: unknown;
        },
      ) {
        updateProviderSession(
          context,
          {
            status: context.activeTurnId ? "running" : "ready",
          },
          { clearLastError: true },
        );
        yield* emit(context, {
          ...buildEventBase({
            threadId: context.session.threadId,
            turnId: input.turnId,
            raw: input.raw,
          }),
          type: "thread.state.changed",
          payload: {
            state: "compacted",
            detail: { source: provider },
          },
        });
      });

      const emitUnexpectedExit = Effect.fn("emitUnexpectedExit")(function* (
        context: OpenCodeSessionContext,
        message: string,
      ) {
        const retired = yield* retireOpenCodeContext(
          context,
          Effect.gen(function* () {
            const turnId = context.activeTurnId;
            // A dead server cannot report its children again. Retire every live
            // background task now so no row is left "running" forever after the
            // transport that owned it is gone; clients must not be able to reopen
            // it by replaying the thread.
            yield* settleAllOpenCodeBackgroundTasks(context, {
              status: "failed",
              raw: { source: "synara.opencode.server-exit", reason: message },
            });
            const pendingInteractionSessions = new Set(
              [...context.pendingPermissions.values(), ...context.pendingQuestions.values()].map(
                (request) => request.sessionID,
              ),
            );
            // Leave already-settled children in their final state unless they still
            // own an interaction that the retired transport can no longer answer.
            const lostChildren = [...context.subagentSessions.values()].filter(
              (child) =>
                child.activeTurnId !== undefined ||
                pendingInteractionSessions.has(child.openCodeSessionId),
            );
            yield* settleActiveSubagentTurns(lostChildren, {
              raw: { source: "synara.opencode.server-exit", reason: message },
              errorMessage: message,
            });
            yield* Effect.forEach(
              lostChildren,
              (child) =>
                emit(child, {
                  ...buildEventBase({ threadId: child.session.threadId }),
                  type: "session.exited",
                  payload: { reason: message, recoverable: false, exitKind: "error" },
                }),
              { discard: true },
            );
            yield* emit(context, {
              ...buildEventBase({ threadId: context.session.threadId, turnId }),
              type: "runtime.error",
              payload: {
                message,
                class: "transport_error",
              },
            }).pipe(Effect.ignore);
            yield* emit(context, {
              ...buildEventBase({ threadId: context.session.threadId, turnId }),
              type: "session.exited",
              payload: {
                reason: message,
                recoverable: false,
                exitKind: "error",
              },
            }).pipe(Effect.ignore);
            // Bounded: local teardown runs only after this returns.
            yield* abortOpenCodeNativeSession(
              context,
              yield* openCodeNativeAbortDeadline(context.nativeAbort),
            ).pipe(Effect.ignore({ log: true }));
          }),
          settleAllOpenCodeBackgroundTasks(context, { status: "stopped" }),
          // This watcher belongs to the scope the explicit stop may be closing.
          { waitForCurrentRelease: false },
        );
        if (retired && sessions.get(context.session.threadId) === context) {
          sessions.delete(context.session.threadId);
        }
      });

      const emitAssistantTextDelta = Effect.fn("emitAssistantTextDelta")(function* (
        context: OpenCodeSessionContext,
        part: Part,
        turnId: TurnId | undefined,
        raw: unknown,
      ) {
        const text = textFromPart(part);
        if (text === undefined) {
          return;
        }
        const nextTextItemId =
          turnId && part.type === "text" ? openCodeNextTextItemId(turnId) : undefined;
        const itemId =
          nextTextItemId && context.emittedTextByPartId.has(nextTextItemId)
            ? nextTextItemId
            : part.id;
        const previousText = context.emittedTextByPartId.get(itemId);
        const { latestText, deltaToEmit } = mergeOpenCodeAssistantText(previousText, text);
        context.emittedTextByPartId.set(itemId, latestText);
        if (itemId !== part.id) {
          context.emittedTextByPartId.set(part.id, latestText);
        }
        if (latestText !== text) {
          context.partById.set(
            part.id,
            (part.type === "text" || part.type === "reasoning"
              ? { ...part, text: latestText }
              : part) satisfies Part,
          );
        }
        if (deltaToEmit.length > 0) {
          markOpenCodeTurnCompletionActivity(context, turnId);
          yield* emit(context, {
            ...buildEventBase({
              threadId: context.session.threadId,
              turnId,
              itemId,
              createdAt:
                part.type === "text" || part.type === "reasoning"
                  ? isoFromEpochMs(part.time?.start)
                  : undefined,
              raw,
            }),
            type: "content.delta",
            payload: {
              streamKind: resolveTextStreamKind(part),
              delta: deltaToEmit,
            },
          });
        }

        if (
          part.type === "text" &&
          part.time?.end !== undefined &&
          !context.completedAssistantPartIds.has(itemId)
        ) {
          context.completedAssistantPartIds.add(itemId);
          if (itemId !== part.id) {
            context.completedAssistantPartIds.add(part.id);
          }
          const proposedPlanMarkdown =
            context.activeInteractionMode === "plan"
              ? extractProposedPlanMarkdown(latestText)
              : undefined;
          if (proposedPlanMarkdown && turnId) {
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId,
                createdAt: isoFromEpochMs(part.time.end),
                raw,
              }),
              type: "turn.proposed.completed",
              payload: {
                planMarkdown: proposedPlanMarkdown,
              },
            });
          }
          yield* emit(context, {
            ...buildEventBase({
              threadId: context.session.threadId,
              turnId,
              itemId,
              createdAt: isoFromEpochMs(part.time.end),
              raw,
            }),
            type: "item.completed",
            payload: {
              itemType: "assistant_message",
              status: "completed",
              title: "Assistant message",
              ...(latestText.length > 0 ? { detail: latestText } : {}),
            },
          });
        }
      });

      const emitRecoveredAssistantTextDelta = Effect.fn("emitRecoveredAssistantTextDelta")(
        function* (context: OpenCodeSessionContext, part: Part, turnId: TurnId, raw: unknown) {
          const text = textFromPart(part);
          const nextTextItemId = openCodeNextTextItemId(turnId);
          if (
            text === undefined ||
            part.type !== "text" ||
            !context.emittedTextByPartId.has(nextTextItemId)
          ) {
            yield* emitAssistantTextDelta(context, part, turnId, raw);
            return;
          }

          const previousText = context.emittedTextByPartId.get(nextTextItemId);
          const { latestText, deltaToEmit } = mergeOpenCodeAssistantText(previousText, text);
          context.emittedTextByPartId.set(nextTextItemId, latestText);
          context.emittedTextByPartId.set(part.id, latestText);
          context.partById.set(part.id, { ...part, text: latestText });
          if (deltaToEmit.length > 0) {
            markOpenCodeTurnCompletionActivity(context, turnId);
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: nextTextItemId,
                createdAt: isoFromEpochMs(part.time?.start),
                raw,
              }),
              type: "content.delta",
              payload: {
                streamKind: "assistant_text",
                delta: deltaToEmit,
              },
            });
          }

          if (part.time?.end !== undefined) {
            if (context.completedAssistantPartIds.has(nextTextItemId)) {
              context.completedAssistantPartIds.add(part.id);
              return;
            }
            context.completedAssistantPartIds.add(nextTextItemId);
            context.completedAssistantPartIds.add(part.id);
            const proposedPlanMarkdown =
              context.activeInteractionMode === "plan"
                ? extractProposedPlanMarkdown(latestText)
                : undefined;
            if (proposedPlanMarkdown) {
              yield* emit(context, {
                ...buildEventBase({
                  threadId: context.session.threadId,
                  turnId,
                  itemId: nextTextItemId,
                  createdAt: isoFromEpochMs(part.time.end),
                  raw,
                }),
                type: "turn.proposed.completed",
                payload: {
                  planMarkdown: proposedPlanMarkdown,
                },
              });
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: nextTextItemId,
                createdAt: isoFromEpochMs(part.time.end),
                raw,
              }),
              type: "item.completed",
              payload: {
                itemType: "assistant_message",
                status: "completed",
                title: "Assistant message",
                ...(latestText.length > 0 ? { detail: latestText } : {}),
              },
            });
          }
        },
      );

      const completeOpenCodeTurn = Effect.fn("completeOpenCodeTurn")(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly turnId: TurnId;
          readonly raw: unknown;
          readonly totalCostUsd?: number | undefined;
          readonly errorMessage?: string | undefined;
          readonly interrupted?: boolean;
        },
      ) {
        if (context.activeTurnId !== input.turnId) {
          return false;
        }
        yield* clearActiveTurnState(context, {
          cancelGatewayTurn: context.subagentRefs === undefined,
        });
        updateProviderSession(
          context,
          input.errorMessage
            ? { status: "error", lastError: input.errorMessage }
            : { status: "ready" },
          { clearActiveTurnId: true },
        );
        yield* emit(context, {
          ...buildEventBase({
            threadId: context.session.threadId,
            turnId: input.turnId,
            raw: input.raw,
          }),
          type: "turn.completed",
          payload: input.errorMessage
            ? {
                state: "failed",
                errorMessage: input.errorMessage,
              }
            : {
                state: input.interrupted ? "interrupted" : "completed",
                ...(input.totalCostUsd !== undefined ? { totalCostUsd: input.totalCostUsd } : {}),
              },
        });
        return true;
      });

      const waitForOpenCodeTurnCompletionQuiet = Effect.fn("waitForOpenCodeTurnCompletionQuiet")(
        function* (context: OpenCodeSessionContext, turnId: TurnId, quietMs: number) {
          let observedActivitySerial = context.activeTurnCompletionActivitySerial;
          while (true) {
            yield* Effect.sleep(quietMs);
            if ((yield* Ref.get(context.stopped)) || context.activeTurnId !== turnId) {
              return false;
            }
            const currentActivitySerial = context.activeTurnCompletionActivitySerial;
            if (currentActivitySerial === observedActivitySerial) {
              return true;
            }
            observedActivitySerial = currentActivitySerial;
          }
        },
      );

      const deferPrematureIdleCompletion = Effect.fn("deferPrematureIdleCompletion")(function* (
        context: OpenCodeSessionContext,
        turnId: TurnId,
        raw: unknown,
      ) {
        const idleBeforeAssistantActivity = context.activeTurnCompletionActivitySerial === 0;
        const idleAfterToolCalls =
          context.activeTurnSawToolCallFinish && !context.activeTurnSawFinalAssistant;
        const finalAssistantMessageId = context.activeTurnFinalAssistantMessageId;
        const idleBeforeFinalAssistantParts =
          context.activeTurnSawFinalAssistant &&
          finalAssistantMessageId !== undefined &&
          !isOpenCodeAssistantMessageTextSettled(context, finalAssistantMessageId);
        const idleAfterFinalAssistant =
          context.activeTurnSawFinalAssistant && finalAssistantMessageId !== undefined;
        if (!idleBeforeAssistantActivity && !idleAfterToolCalls && !idleAfterFinalAssistant) {
          return false;
        }
        if (!context.activeTurnToolCallIdleWatchdogStarted) {
          context.activeTurnToolCallIdleWatchdogStarted = true;
          yield* Effect.gen(function* () {
            // A normal final response only needs a short event-stream quiet
            // window. Early idle with no completed part keeps the longer grace
            // period used for delayed provider recovery.
            const needsRecoveryGrace =
              idleBeforeAssistantActivity || idleAfterToolCalls || idleBeforeFinalAssistantParts;
            const initialQuietMs = needsRecoveryGrace
              ? prematureIdleCompletionGraceMs
              : Math.min(prematureIdleCompletionGraceMs, 250);
            if (!(yield* waitForOpenCodeTurnCompletionQuiet(context, turnId, initialQuietMs))) {
              return;
            }

            // Some OpenCode versions emit idle before the final assistant event
            // and never emit idle again. A completed assistant message is enough
            // to settle that deferred idle instead of leaving the turn running.
            if (context.activeTurnSawFinalAssistant) {
              // Re-read the id after the grace period: the final metadata may have
              // arrived after the idle event that scheduled this watchdog.
              const deferredFinalAssistantMessageId = context.activeTurnFinalAssistantMessageId;
              if (
                deferredFinalAssistantMessageId !== undefined &&
                (yield* recoverOpenCodeTurnFromMessageId(context, {
                  turnId,
                  messageId: deferredFinalAssistantMessageId,
                  raw: {
                    source: "synara.opencode.deferred-idle-completion",
                    event: raw,
                  },
                }))
              ) {
                return;
              }
              if (
                deferredFinalAssistantMessageId !== undefined &&
                isOpenCodeAssistantMessageTextSettled(context, deferredFinalAssistantMessageId)
              ) {
                // The event stream can be ahead of session.messages. Completion
                // activity has now stayed quiet for a full grace window, so all
                // locally delivered parts belong to this final response.
                yield* completeOpenCodeTurn(context, {
                  turnId,
                  raw: {
                    source: "synara.opencode.deferred-idle-local-part",
                    event: raw,
                  },
                  totalCostUsd: context.latestTurnCostUsd,
                });
                return;
              }

              // A final message snapshot may be visible before its parts. Keep
              // one additional bounded window for the SSE part or a fresher
              // snapshot instead of failing a response that is still arriving.
              if (
                !(yield* waitForOpenCodeTurnCompletionQuiet(
                  context,
                  turnId,
                  prematureIdleCompletionGraceMs,
                ))
              ) {
                return;
              }
              const retriedFinalAssistantMessageId = context.activeTurnFinalAssistantMessageId;
              if (
                retriedFinalAssistantMessageId !== undefined &&
                (yield* recoverOpenCodeTurnFromMessageId(context, {
                  turnId,
                  messageId: retriedFinalAssistantMessageId,
                  raw: {
                    source: "synara.opencode.deferred-idle-completion-retry",
                    event: raw,
                  },
                }))
              ) {
                return;
              }
              if (
                retriedFinalAssistantMessageId !== undefined &&
                isOpenCodeAssistantMessageTextSettled(context, retriedFinalAssistantMessageId)
              ) {
                yield* completeOpenCodeTurn(context, {
                  turnId,
                  raw: {
                    source: "synara.opencode.deferred-idle-local-part-retry",
                    event: raw,
                  },
                  totalCostUsd: context.latestTurnCostUsd,
                });
                return;
              }
            }

            const message = idleAfterToolCalls
              ? `${adapterConfig.displayName} became idle after tool calls without producing a final assistant response.`
              : `${adapterConfig.displayName} became idle before producing an assistant response.`;
            const completed = yield* completeOpenCodeTurn(context, {
              turnId,
              raw: {
                source: "synara.opencode.idle-after-tool-calls",
                event: raw,
              },
              errorMessage: message,
            });
            if (!completed) return;
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                raw: {
                  source: "synara.opencode.idle-after-tool-calls",
                  event: raw,
                },
              }),
              type: "runtime.error",
              payload: {
                message,
                class: "provider_error",
              },
            });
          }).pipe(Effect.forkIn(context.sessionScope), Effect.asVoid);
        }
        return true;
      });

      const recoverOpenCodeTurnFromAssistantMessage = Effect.fn(
        "recoverOpenCodeTurnFromAssistantMessage",
      )(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly turnId: TurnId;
          readonly assistantEntry: OpenCodeMessageSnapshot;
          readonly raw: unknown;
        },
      ) {
        if (context.activeTurnId !== input.turnId) {
          return false;
        }
        if (!areOpenCodeAssistantTextPartsSettled(input.assistantEntry.parts)) {
          return false;
        }
        context.messageRoleById.set(input.assistantEntry.info.id, "assistant");
        trackActiveTurnAssistantFinish(context, input.turnId, input.assistantEntry);
        for (const part of input.assistantEntry.parts) {
          if (context.activeTurnId !== input.turnId) {
            return false;
          }
          context.partById.set(part.id, part);
          yield* emitRecoveredAssistantTextDelta(context, part, input.turnId, input.raw);
        }

        if (context.activeTurnId !== input.turnId) {
          return false;
        }

        const selectedModel = context.session.model;
        const maxTokens =
          selectedModel !== undefined
            ? context.modelContextLimitBySlug.get(selectedModel)
            : undefined;
        const normalizedUsage = normalizeOpenCodeTokenUsage(
          (input.assistantEntry.info as Partial<AssistantMessage>).tokens,
          maxTokens,
        );
        if (normalizedUsage !== undefined) {
          context.lastKnownTokenUsage = normalizedUsage;
          yield* emit(context, {
            ...buildEventBase({
              threadId: context.session.threadId,
              turnId: input.turnId,
              raw: input.raw,
            }),
            type: "thread.token-usage.updated",
            payload: {
              usage: normalizedUsage,
            },
          });
        }
        if (context.activeTurnId !== input.turnId) {
          return false;
        }
        const cost = nonNegativeFiniteNumber(
          (input.assistantEntry.info as Partial<AssistantMessage>).cost,
        );
        context.latestTurnCostUsd = cost;
        yield* completeOpenCodeTurn(context, {
          turnId: input.turnId,
          raw: input.raw,
          totalCostUsd: cost,
        });
        return true;
      });

      const recoverOpenCodeTurnFromMessageId = Effect.fn("recoverOpenCodeTurnFromMessageId")(
        function* (
          context: OpenCodeSessionContext,
          input: {
            readonly turnId: TurnId;
            readonly messageId: string;
            readonly raw: unknown;
          },
        ) {
          const messagesResponse = yield* runOpenCodeSdk("session.messages", () =>
            context.client.session.messages({
              sessionID: context.openCodeSessionId,
            }),
          ).pipe(
            Effect.catchCause(() =>
              Effect.succeed(
                null as Awaited<ReturnType<OpencodeClient["session"]["messages"]>> | null,
              ),
            ),
          );
          if (context.activeTurnId !== input.turnId) {
            return false;
          }
          const assistantEntry = (messagesResponse?.data ?? []).find((entry) => {
            if (entry.info.id !== input.messageId || entry.info.role !== "assistant") {
              return false;
            }
            // The generated SDK response keeps `info` typed as the broad Message union
            // even after its role discriminator is checked.
            return isOpenCodeCompletedAssistantMessage(entry as unknown as OpenCodeMessageSnapshot);
          });
          if (!assistantEntry || assistantEntry.info.role !== "assistant") {
            return false;
          }
          return yield* recoverOpenCodeTurnFromAssistantMessage(context, {
            turnId: input.turnId,
            assistantEntry: assistantEntry as unknown as OpenCodeMessageSnapshot,
            raw: input.raw,
          });
        },
      );

      const submitOpenCodePromptAsync = Effect.fn("submitOpenCodePromptAsync")(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly turnId: TurnId;
          readonly promptInput: Parameters<OpencodeClient["session"]["promptAsync"]>[0];
        },
      ) {
        const settled = yield* Deferred.make<ProviderAdapterRequestError | null, never>();
        yield* runOpenCodeSdk("session.promptAsync", (signal) =>
          context.client.session.promptAsync(input.promptInput, { signal }),
        ).pipe(
          Effect.mapError(toAdapterRequestError),
          Effect.tap(() =>
            Effect.sync(() => markOpenCodeHarnessPolicyDelivered(context, input.turnId)),
          ),
          Effect.as(null),
          Effect.catch((requestError) =>
            Effect.gen(function* () {
              if (yield* Ref.get(context.stopped)) {
                return requestError;
              }
              if (context.activeTurnId !== input.turnId) {
                return requestError;
              }
              yield* clearActiveTurnState(context);
              updateProviderSession(
                context,
                {
                  status: "ready",
                  model: context.session.model,
                  lastError: requestError.detail,
                },
                { clearActiveTurnId: true },
              );
              yield* emit(context, {
                ...buildEventBase({ threadId: context.session.threadId, turnId: input.turnId }),
                type: "turn.aborted",
                payload: {
                  reason: requestError.detail,
                },
              });
              return requestError;
            }),
          ),
          Effect.flatMap((result) => Deferred.succeed(settled, result)),
          Effect.forkIn(context.sessionScope),
        );

        const quickResult = yield* Deferred.await(settled).pipe(
          Effect.timeoutOption(promptSubmissionInlineWaitMs),
        );
        if (quickResult._tag === "Some" && quickResult.value) {
          return yield* quickResult.value;
        }
      });

      const refreshRelatedOpenCodeSessions = Effect.fn("refreshRelatedOpenCodeSessions")(function* (
        context: OpenCodeSessionContext,
      ) {
        const discovered = new Set<string>();
        const pending = [context.openCodeSessionId];
        while (pending.length > 0 && discovered.size < OPENCODE_MAX_RELATED_SESSIONS) {
          const parentSessionId = pending.shift();
          if (!parentSessionId) {
            break;
          }
          const response = yield* runOpenCodeSdk("session.children", () =>
            context.client.session.children({ sessionID: parentSessionId }),
          );
          for (const child of response.data ?? []) {
            if (
              child.id === context.openCodeSessionId ||
              discovered.has(child.id) ||
              discovered.size >= OPENCODE_MAX_RELATED_SESSIONS
            ) {
              continue;
            }
            discovered.add(child.id);
            pending.push(child.id);
          }
        }
        for (const sessionId of discovered) {
          context.relatedSessionIds.add(sessionId);
        }
      });

      const settlePendingHumanPermission = Effect.fn("settlePendingHumanPermission")(function* (
        context: OpenCodeSessionContext,
        input: {
          readonly requestId: string;
          readonly decision: string;
          readonly raw?: unknown;
          readonly suppressLateRuntimeEvents: boolean;
        },
      ) {
        while (true) {
          const settlement = yield* Deferred.make<boolean>();
          const claim = yield* Effect.sync(() => {
            const request = context.pendingPermissions.get(input.requestId);
            if (!request) {
              return { _tag: "missing" } as const;
            }
            const existing = context.settlingPermissions.get(input.requestId);
            if (existing) {
              return { _tag: "waiting", settlement: existing } as const;
            }
            context.settlingPermissions.set(input.requestId, settlement);
            return { _tag: "claimed", request } as const;
          });

          if (claim._tag === "missing") {
            return false;
          }
          if (claim._tag === "waiting") {
            const settled = yield* Deferred.await(claim.settlement);
            if (settled) {
              return false;
            }
            continue;
          }

          return yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              // Child registration can change native event routing after an approval is shown.
              const owner = context.pendingPermissionOwners.get(input.requestId) ?? context;
              const emitted = yield* restore(
                emit(owner, {
                  ...buildEventBase({
                    threadId: owner.session.threadId,
                    turnId: owner.activeTurnId,
                    requestId: input.requestId,
                    raw: input.raw,
                  }),
                  type: "request.resolved",
                  payload: {
                    requestType: mapPermissionToRequestType(claim.request.permission),
                    decision: input.decision,
                  },
                }),
              ).pipe(Effect.exit);

              if (Exit.isFailure(emitted)) {
                yield* Effect.sync(() => {
                  if (context.settlingPermissions.get(input.requestId) === settlement) {
                    context.settlingPermissions.delete(input.requestId);
                  }
                });
                yield* Deferred.succeed(settlement, false);
                return yield* Effect.failCause(emitted.cause);
              }

              yield* Effect.sync(() => {
                if (context.settlingPermissions.get(input.requestId) === settlement) {
                  context.settlingPermissions.delete(input.requestId);
                  context.pendingPermissions.delete(input.requestId);
                  context.pendingPermissionOwners.delete(input.requestId);
                  if (input.suppressLateRuntimeEvents) {
                    context.locallyResolvedPermissionIds.add(input.requestId);
                  }
                }
              });
              yield* Deferred.succeed(settlement, true);
              return true;
            }),
          );
        }
      });

      const settlePendingQuestion = Effect.fn("settlePendingQuestion")(function* (
        context: OpenCodeSessionContext,
        requestId: string,
        answers: Readonly<Record<string, string>>,
        raw?: unknown,
      ) {
        const owner = context.pendingQuestionOwners.get(requestId) ?? context;
        context.pendingQuestions.delete(requestId);
        context.pendingQuestionOwners.delete(requestId);
        yield* emit(owner, {
          ...buildEventBase({
            threadId: owner.session.threadId,
            turnId: owner.activeTurnId,
            requestId,
            raw,
          }),
          type: "user-input.resolved",
          payload: { answers },
        });
      });

      // Registers (or returns) the child context for a native subagent session.
      // The child shares the root's provider connection and shared registries but
      // owns its turn, message and related-session state.
      const ensureSubagentSession = (
        rootContext: OpenCodeSessionContext,
        childSessionId: string,
      ): OpenCodeSessionContext => {
        const existing = rootContext.subagentSessions.get(childSessionId);
        if (existing !== undefined) {
          return existing;
        }
        const childContext: OpenCodeSessionContext = {
          ...rootContext,
          openCodeSessionId: childSessionId,
          subagentRefs: {
            providerThreadId: childSessionId,
            providerParentThreadId: rootContext.session.threadId,
          },
          subagentRoot: rootContext,
          relatedSessionIds: new Set(),
          toolInputByCallId: new Map(),
          pendingTextDeltasByPartId: new Map(),
          partById: new OpenCodePartIndex(),
          partSnapshotKeyById: new Map(),
          emittedTextByPartId: new Map(),
          messageRoleById: new Map(),
          messageSnapshotKeyById: new Map(),
          completedAssistantPartIds: new Set(),
          lastKnownTokenUsage: undefined,
          lastEmittedTokenUsageKey: undefined,
          latestTurnCostUsd: undefined,
          activeTurnId: undefined,
          activeTurnEventSerial: 0,
          activeTurnProviderActivitySerial: 0,
          activeTurnCompletionActivitySerial: 0,
          activeTurnSawToolCallFinish: false,
          activeTurnSawFinalAssistant: false,
          activeTurnFinalAssistantMessageId: undefined,
          activeTurnToolCallIdleWatchdogStarted: false,
          activeInteractionMode: undefined,
          activeAgent: undefined,
          activeVariant: undefined,
          // A child can produce its reply before the parent's task metadata
          // registers it here, and ingestion drops events for unknown sessions.
          // Load its history from the provider before its first terminal
          // completes the turn, or the child keeps only its brief.
          nativeTranscriptNeedsReconciliation: true,
        };
        rootContext.subagentSessions.set(childSessionId, childContext);
        return childContext;
      };

      // Opens the child's synthetic turn on its first activity so ingestion tracks
      // the child thread's status like any other provider turn.
      const ensureSubagentTurn = Effect.fn("ensureSubagentTurn")(function* (
        context: OpenCodeSessionContext,
      ) {
        if (context.activeTurnId !== undefined) return;
        const turnId = TurnId.makeUnsafe(`${adapterConfig.turnIdPrefix}-${randomUUID()}`);
        context.activeTurnId = turnId;
        context.activeInteractionMode = context.appliedPermissionInteractionMode;
        yield* emit(context, {
          ...buildEventBase({ threadId: context.session.threadId, turnId }),
          type: "turn.started",
          payload: { model: context.session.model },
        });
        // Native child turns also need snapshot recovery after they resume.
        yield* startTurnSnapshotWatchdog(context, turnId, new Set(context.messageRoleById.keys()));
      });

      // A native child whose continuation the user stopped must stay stopped
      // until an explicit new prompt. A late execution signal is aborted at the
      // provider instead of being converted into a fresh child turn.
      const abortStoppedNativeContinuation = Effect.fn("abortStoppedNativeContinuation")(function* (
        context: OpenCodeSessionContext,
        raw: unknown,
      ) {
        yield* runOpenCodeSdk("session.abort", (signal) =>
          context.client.session.abort({ sessionID: context.openCodeSessionId }, { signal }),
        ).pipe(Effect.ignore({ log: true }));
        yield* writeNativeEventBestEffort(context.session.threadId, {
          observedAt: nowIso(),
          event: {
            provider,
            threadId: context.session.threadId,
            providerThreadId: context.openCodeSessionId,
            type: "synara.opencode.stopped_continuation_aborted",
            payload: raw,
          },
        });
      });

      const handleSubscribedEvent = Effect.fn("handleSubscribedEvent")(function* (
        rootContext: OpenCodeSessionContext,
        event: OpenCodeSubscribedEvent,
        snapshotTurnId?: TurnId,
      ) {
        if (event.type === "synara.opencode.shell.ended") {
          const { shellId, status, summary } = event.properties;
          // The server emits shell events for every session. This map is shared
          // with child contexts, so a shell a subagent launched is found too.
          if (rootContext.backgroundTasks.get(shellId)?.shell === true) {
            yield* settleOpenCodeBackgroundTask(rootContext, {
              taskId: shellId,
              status,
              summary,
              raw: event,
            });
          } else {
            // The launch part is not registered yet: keep the terminal so
            // registration settles the row instead of emitting it as running.
            rememberOpenCodePendingShellExit(rootContext, shellId, {
              status,
              ...(summary !== undefined ? { summary } : {}),
            });
          }
          return;
        }

        const eventSessionId = subscribedEventSessionId(event);
        if (!shouldHandleSubscribedEvent(rootContext, event)) {
          const canBelongToUndiscoveredChild =
            eventSessionId !== undefined &&
            (event.type === "permission.asked" || event.type === "question.asked");
          if (!canBelongToUndiscoveredChild) {
            return;
          }
          const refreshExit = yield* Effect.exit(refreshRelatedOpenCodeSessions(rootContext));
          if (Exit.isFailure(refreshExit)) {
            yield* Effect.logWarning(
              `${adapterConfig.displayName} failed to reconcile child sessions`,
              Cause.squash(refreshExit.cause),
            );
          }
          if (!shouldHandleSubscribedEvent(rootContext, event)) {
            return;
          }
        }

        // A native subagent session has its own context; route its events through
        // that context so its transcript, turn and provider refs stay separate
        // from the launching thread.
        const context =
          eventSessionId !== undefined
            ? (rootContext.subagentSessions.get(eventSessionId) ?? rootContext)
            : rootContext;
        // A child turn starts from that child's own activity. A stop fence the
        // user set with a targeted interrupt survives every signal except an
        // explicit new prompt, so a late continuation cannot reopen it.
        if (context.subagentRefs !== undefined) {
          const signal = subagentTurnSignal(event);
          if (signal === "execution" && !context.allowNativeContinuation) {
            yield* abortStoppedNativeContinuation(context, event);
            return;
          }
          if (signal === "prompt") {
            context.allowNativeContinuation = true;
          }
          // V2 can queue a prompt without running it. Start on execution.
          if (signal !== "none" && event.type !== "synara.opencode.prompt.enqueued") {
            yield* ensureSubagentTurn(context);
          }
        }

        const turnId = context.activeTurnId;
        const backgroundTaskId =
          eventSessionId !== undefined
            ? context.backgroundTaskIdBySessionId.get(eventSessionId)
            : undefined;
        if (turnId) {
          context.activeTurnEventSerial += 1;
          // User-message echoes should not disable prompt recovery; track provider-side
          // activity separately for the "accepted but nothing started" watchdog.
          if (isOpenCodeTurnProviderActivityEvent(context, event)) {
            markOpenCodeHarnessPolicyDelivered(context, turnId);
            markOpenCodeTurnProviderActivity(context, turnId);
          }
        }
        yield* writeNativeEventBestEffort(context.session.threadId, {
          observedAt: nowIso(),
          event: {
            provider,
            threadId: context.session.threadId,
            providerThreadId: context.openCodeSessionId,
            type: event.type,
            ...(turnId ? { turnId } : {}),
            payload: event,
          },
        });

        // Logging can yield while the live stream completes or replaces this turn.
        if (snapshotTurnId !== undefined && context.activeTurnId !== snapshotTurnId) return;

        switch (event.type) {
          case "synara.opencode.execution.started": {
            if (backgroundTaskId !== undefined || turnId) break;
            if (!context.allowNativeContinuation) {
              // A late background report after Stop must not restart work.
              yield* runOpenCodeSdk("session.abort", (signal) =>
                context.client.session.abort({ sessionID: context.openCodeSessionId }, { signal }),
              ).pipe(Effect.ignore({ log: true }));
              break;
            }
            const continuationId = TurnId.makeUnsafe(
              `${adapterConfig.turnIdPrefix}-${randomUUID()}`,
            );
            context.activeTurnId = continuationId;
            context.activeInteractionMode = context.appliedPermissionInteractionMode;
            updateProviderSession(context, { status: "running", activeTurnId: continuationId });
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId: continuationId,
                raw: event,
              }),
              type: "turn.started",
              payload: { model: context.session.model },
            });
            yield* startTurnSnapshotWatchdog(
              context,
              continuationId,
              new Set(context.messageRoleById.keys()),
            );
            break;
          }
          case "synara.opencode.execution": {
            const outcome = event.properties.outcome;
            if (backgroundTaskId !== undefined) {
              yield* settleOpenCodeBackgroundTask(context, {
                taskId: backgroundTaskId,
                status:
                  outcome === "succeeded"
                    ? "completed"
                    : outcome === "failed"
                      ? "failed"
                      : "stopped",
                ...(event.properties.message ? { summary: event.properties.message } : {}),
                raw: event,
              });
            }
            if (turnId && (backgroundTaskId === undefined || context.subagentRefs !== undefined)) {
              if (context.nativeTranscriptNeedsReconciliation) {
                const loadSnapshots = loadCurrentMessageSnapshots(context);
                const snapshotsExit = yield* Effect.exit(
                  context.subagentRefs === undefined
                    ? loadSnapshots
                    : loadSnapshots.pipe(Effect.timeout("2 seconds"), Effect.retry({ times: 1 })),
                );
                if (Exit.isFailure(snapshotsExit)) {
                  yield* Effect.logWarning(
                    `${adapterConfig.displayName} terminal transcript reconciliation failed`,
                    Cause.squash(snapshotsExit.cause),
                  );
                  // The root watchdog can retry the read. A child keeps the flag
                  // too: its own watchdog retries before the turn settles.
                  if (context.subagentRefs === undefined) break;
                } else {
                  if (context.activeTurnId !== turnId) break;
                  yield* replayOpenCodeMessageSnapshots(context, snapshotsExit.value, turnId);
                }
                if (context.activeTurnId !== turnId) break;
                context.nativeTranscriptNeedsReconciliation = false;
              }
              // V2 has an authoritative execution terminal. Step/text completion
              // can precede tools, retries, and later steps and must not settle it.
              yield* completeOpenCodeTurn(context, {
                turnId,
                raw: event,
                totalCostUsd: context.latestTurnCostUsd,
                ...(outcome === "failed"
                  ? { errorMessage: event.properties.message ?? "OpenCode execution failed." }
                  : {}),
                interrupted: outcome === "interrupted",
              });
            }
            break;
          }
          case "message.updated": {
            context.messageRoleById.set(event.properties.info.id, event.properties.info.role);
            context.messageSnapshotKeyById.set(
              event.properties.info.id,
              openCodeSnapshotKey(event.properties.info),
            );
            if (event.properties.info.role === "assistant") {
              const assistantMessage = event.properties.info;
              trackActiveTurnAssistantFinish(context, turnId, {
                info: {
                  ...assistantMessage,
                  role: "assistant",
                },
                parts: [],
              });
              const selectedModel = context.session.model;
              const maxTokens =
                selectedModel !== undefined
                  ? context.modelContextLimitBySlug.get(selectedModel)
                  : undefined;
              const normalizedUsage = normalizeOpenCodeTokenUsage(
                assistantMessage.tokens,
                maxTokens,
              );
              const usageKey =
                normalizedUsage !== undefined
                  ? buildOpenCodeTokenUsageKey({
                      messageId: assistantMessage.id,
                      tokens: assistantMessage.tokens,
                      maxTokens,
                    })
                  : undefined;
              const cost = nonNegativeFiniteNumber(assistantMessage.cost);
              if (cost !== undefined) {
                context.latestTurnCostUsd = cost;
              }
              if (
                normalizedUsage !== undefined &&
                usageKey !== undefined &&
                usageKey !== context.lastEmittedTokenUsageKey
              ) {
                context.lastKnownTokenUsage = normalizedUsage;
                context.lastEmittedTokenUsageKey = usageKey;
                yield* emit(context, {
                  ...buildEventBase({
                    threadId: context.session.threadId,
                    turnId,
                    raw: event,
                  }),
                  type: "thread.token-usage.updated",
                  payload: {
                    usage: normalizedUsage,
                  },
                });
              }

              for (const part of context.partById.partsForMessage(event.properties.info.id)) {
                const resolvedPart = applyPendingTextDeltaToPart(context, part);
                if (resolvedPart !== part) {
                  context.partById.set(resolvedPart.id, resolvedPart);
                }
                yield* emitAssistantTextDelta(context, resolvedPart, turnId, event);
              }
            }
            break;
          }

          case "message.removed": {
            forgetOpenCodeMessage(context, event.properties.messageID);
            break;
          }

          case "message.part.removed": {
            forgetOpenCodePart(context, event.properties.partID);
            break;
          }

          case "message.part.delta": {
            const delta = event.properties.delta;
            if (delta.length === 0) {
              break;
            }
            const existingPart = context.partById.get(event.properties.partID);
            if (!existingPart) {
              bufferPendingTextDelta(
                context,
                event.properties.partID,
                event.properties.messageID,
                delta,
              );
              break;
            }
            const resolvedPart = applyPendingTextDeltaToPart(context, existingPart);
            if (resolvedPart !== existingPart) {
              context.partById.set(event.properties.partID, resolvedPart);
            }
            const role = messageRoleForPart(context, resolvedPart);
            if (role !== "assistant") {
              bufferPendingTextDelta(
                context,
                event.properties.partID,
                event.properties.messageID,
                delta,
              );
              break;
            }
            if (!shouldProjectOpenCodeTextPart(resolvedPart)) {
              break;
            }
            const streamKind = resolveTextStreamKind(resolvedPart);
            const previousText =
              context.emittedTextByPartId.get(event.properties.partID) ??
              textFromPart(resolvedPart) ??
              "";
            const { nextText, deltaToEmit } = appendOpenCodeAssistantTextDelta(previousText, delta);
            if (deltaToEmit.length === 0) {
              break;
            }
            markOpenCodeTurnCompletionActivity(context, turnId);
            context.emittedTextByPartId.set(event.properties.partID, nextText);
            if (resolvedPart.type === "text" || resolvedPart.type === "reasoning") {
              const nextPart = {
                ...resolvedPart,
                text: nextText,
              } satisfies Part;
              context.partById.set(event.properties.partID, nextPart);
              context.partSnapshotKeyById.set(
                event.properties.partID,
                openCodeSnapshotKey(nextPart),
              );
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.partID,
                raw: event,
              }),
              type: "content.delta",
              payload: {
                streamKind,
                delta: deltaToEmit,
              },
            });
            break;
          }

          case "message.part.updated": {
            const part = applyPendingTextDeltaToPart(context, event.properties.part);
            context.partById.set(part.id, part);
            context.partSnapshotKeyById.set(part.id, openCodeSnapshotKey(part));
            const messageRole = messageRoleForPart(context, part);

            // OpenCode injects background-task settlement into the parent
            // session as a synthetic user text part. Read it before the
            // synthetic-text filter drops it from the transcript.
            if (part.type === "text" && part.synthetic === true && messageRole !== "assistant") {
              const settlement = detectOpenCodeBackgroundTaskSettlement(part.text);
              if (settlement !== null) {
                yield* settleOpenCodeBackgroundTask(context, {
                  taskId: settlement.taskId,
                  status: settlement.status,
                  summary: settlement.summary,
                  raw: event,
                });
              }
            }

            if (messageRole === "assistant") {
              if (
                turnId !== undefined &&
                context.activeTurnId === turnId &&
                context.activeTurnFinalAssistantMessageId === part.messageID
              ) {
                // Any final-message part restarts the deferred-idle quiet window.
                // OpenCode may publish several completed text parts for one
                // assistant message, especially around tool calls.
                markOpenCodeTurnCompletionActivity(context, turnId);
              }
              yield* emitAssistantTextDelta(context, part, turnId, event);
            }

            if (part.type === "tool") {
              rememberRelatedOpenCodeSession(context, part);
              const subagentSpawn = openCodeSubagentSpawnFromPart(part);
              const isSubagentChild =
                subagentSpawn !== null &&
                subagentSpawn.childSessionId !== context.openCodeSessionId;
              {
                const backgroundTaskStart = detectOpenCodeBackgroundTaskStart(part);
                if (backgroundTaskStart !== null) {
                  yield* registerOpenCodeBackgroundTask(context, {
                    start: backgroundTaskStart,
                    toolUseId: part.callID,
                    turnId,
                    raw: event,
                  });
                }
                const backgroundShell = detectOpenCodeBackgroundShell(part);
                if (backgroundShell !== null) {
                  yield* registerOpenCodeBackgroundShellTask(context, {
                    shell: backgroundShell,
                    toolUseId: part.callID,
                    turnId,
                    raw: event,
                  });
                }
              }
              const itemType = toToolLifecycleItemType(part.tool);
              const title =
                part.state.status === "running" ? part.state.title?.trim() || part.tool : part.tool;
              const detail = detailFromToolPart(part);
              const payload = {
                itemType,
                ...(part.state.status === "error"
                  ? { status: "failed" as const }
                  : part.state.status === "completed"
                    ? { status: "completed" as const }
                    : { status: "inProgress" as const }),
                ...(title ? { title } : {}),
                ...(detail ? { detail } : {}),
                data: {
                  tool: part.tool,
                  toolName: part.tool,
                  toolCallId: part.callID,
                  callID: part.callID,
                  ...("input" in part.state ? { input: part.state.input } : {}),
                  state: part.state,
                  ...(isSubagentChild && subagentSpawn
                    ? {
                        receiverThreadId: subagentSpawn.childSessionId,
                        receiverAgents: [
                          {
                            threadId: subagentSpawn.childSessionId,
                            ...(subagentSpawn.description !== undefined
                              ? { nickname: subagentSpawn.description }
                              : {}),
                            ...(subagentSpawn.subagentType !== undefined
                              ? { agentType: subagentSpawn.subagentType }
                              : {}),
                            ...(subagentSpawn.prompt !== undefined
                              ? { prompt: subagentSpawn.prompt }
                              : {}),
                          },
                        ],
                      }
                    : {}),
                },
              };
              const runtimeEvent: ProviderRuntimeEvent = {
                ...buildEventBase({
                  threadId: context.session.threadId,
                  turnId,
                  itemId: part.callID,
                  createdAt: toolStateCreatedAt(part),
                  raw: event,
                }),
                type:
                  part.state.status === "pending"
                    ? "item.started"
                    : part.state.status === "completed" || part.state.status === "error"
                      ? "item.completed"
                      : "item.updated",
                payload,
              };
              yield* emit(context, runtimeEvent);
              if (isSubagentChild && !context.subagentSessions.has(subagentSpawn.childSessionId)) {
                // Ingestion needs the launch item before the first child event
                // to record the launching thread and turn.
                const childContext = ensureSubagentSession(context, subagentSpawn.childSessionId);
                // An explicit launch clears any stop fence left by an earlier
                // targeted interrupt of the same child.
                childContext.allowNativeContinuation = true;
                yield* ensureSubagentTurn(childContext);
                if (subagentSpawn.prompt !== undefined) {
                  yield* emit(childContext, {
                    ...buildEventBase({
                      threadId: childContext.session.threadId,
                      itemId: `subagent-brief:${subagentSpawn.childSessionId}`,
                      raw: event,
                    }),
                    type: "item.completed",
                    payload: {
                      itemType: "user_message",
                      status: "completed",
                      title: "Subagent brief",
                      detail: subagentSpawn.prompt,
                    },
                  });
                }
              }
            }

            if (part.type === "compaction") {
              yield* emitContextCompactionProgress(context, {
                turnId,
                raw: event,
                detail: part.overflow
                  ? "Compacting context after provider context overflow"
                  : "Compacting context",
                data: {
                  auto: part.auto,
                  ...(part.overflow !== undefined ? { overflow: part.overflow } : {}),
                  ...(part.tail_start_id ? { tailStartId: part.tail_start_id } : {}),
                },
              });
            }
            break;
          }

          case "permission.asked": {
            if (
              context.pendingPermissions.has(event.properties.id) ||
              context.policyResolvedPermissionIds.has(event.properties.id) ||
              context.locallyResolvedPermissionIds.has(event.properties.id)
            ) {
              break;
            }
            // A permission recovered without an active turn has no trustworthy interaction
            // mode. Fail closed so a request left by an interrupted Plan turn can never be
            // reinterpreted as Full Access after a process restart or reconnect.
            const policyReply = resolveOpenCodePermissionPolicyReply({
              runtimeMode: context.session.runtimeMode,
              interactionMode: context.activeInteractionMode,
              activeTurn: turnId !== undefined && context.activeTurnId === turnId,
              computerControlEnabled: context.enableComputerControl === true,
              autoApproveSynaraTools: context.autoApproveSynaraTools === true,
              gatewaySessionActive: context.gatewaySessionLease !== undefined,
              permission: event.properties.permission,
              metadata: event.properties.metadata,
            });
            if (policyReply !== undefined) {
              context.policyResolvedPermissionIds.add(event.properties.id);
              const replyExit = yield* Effect.exit(
                runOpenCodeSdk("permission.reply", () =>
                  context.client.permission.reply({
                    requestID: event.properties.id,
                    reply: policyReply,
                  }),
                ),
              );
              if (Exit.isSuccess(replyExit)) {
                break;
              }
              context.policyResolvedPermissionIds.delete(event.properties.id);
              const detail = openCodeRuntimeErrorDetail(Cause.squash(replyExit.cause));
              yield* Effect.logWarning(
                `${adapterConfig.displayName} permission policy reply failed`,
                Cause.squash(replyExit.cause),
              );
              // A Full-access or Plan turn must never degrade into a human approval. Abort the
              // provider turn and surface an actionable failure instead.
              yield* runOpenCodeSdk("session.abort", () =>
                context.client.session.abort({ sessionID: context.openCodeSessionId }),
              ).pipe(Effect.ignore({ log: true }));
              if (turnId !== undefined && context.activeTurnId === turnId) {
                yield* completeOpenCodeTurn(context, {
                  turnId,
                  raw: event,
                  errorMessage: `${adapterConfig.displayName} could not apply ${policyReply === "reject" ? "Plan-mode" : context.session.runtimeMode === "full-access" ? "Full-access" : "Computer"} permission policy: ${detail}`,
                });
              } else {
                yield* emit(context, {
                  ...buildEventBase({ threadId: context.session.threadId, raw: event }),
                  type: "runtime.warning",
                  payload: {
                    message: `${adapterConfig.displayName} could not apply its permission policy.`,
                    detail,
                  },
                });
              }
              break;
            }
            context.pendingPermissions.set(event.properties.id, event.properties);
            context.pendingPermissionOwners.set(event.properties.id, context);
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                requestId: event.properties.id,
                raw: event,
              }),
              type: "request.opened",
              payload: {
                requestType: mapPermissionToRequestType(event.properties.permission),
                detail:
                  event.properties.patterns.length > 0
                    ? event.properties.patterns.join("\n")
                    : event.properties.permission,
                args: event.properties.metadata,
              },
            });
            break;
          }

          case "permission.replied": {
            if (context.policyResolvedPermissionIds.has(event.properties.requestID)) {
              // Synara policy resolved this request; nothing was surfaced to the UI.
              break;
            }
            if (context.locallyResolvedPermissionIds.has(event.properties.requestID)) {
              // permission.list already confirmed this reply and projected the resolution.
              break;
            }
            yield* settlePendingHumanPermission(context, {
              requestId: event.properties.requestID,
              decision: mapPermissionDecision(event.properties.reply),
              raw: event,
              suppressLateRuntimeEvents: false,
            });
            break;
          }

          case "question.asked": {
            if (context.pendingQuestions.has(event.properties.id)) {
              break;
            }
            context.pendingQuestions.set(event.properties.id, event.properties);
            context.pendingQuestionOwners.set(event.properties.id, context);
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                requestId: event.properties.id,
                raw: event,
              }),
              type: "user-input.requested",
              payload: {
                questions: normalizeQuestionRequest(event.properties),
              },
            });
            break;
          }

          case "question.replied":
          case "question.rejected": {
            const request = context.pendingQuestions.get(event.properties.requestID);
            const replies = event.type === "question.replied" ? event.properties.answers : [];
            const answers =
              event.type === "question.replied"
                ? Object.fromEntries(
                    (request?.questions ?? []).map((question, index) => [
                      openCodeQuestionId(index, question),
                      replies[index]?.join(", ") ?? "",
                    ]),
                  )
                : {};
            yield* settlePendingQuestion(context, event.properties.requestID, answers, event);
            break;
          }

          case "todo.updated": {
            const tasksPayload = normalizeOpenCodeTodoTasks(event.properties.todos);
            if (!tasksPayload) {
              break;
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                raw: event,
              }),
              type: "turn.tasks.updated",
              payload: tasksPayload,
            });
            break;
          }

          case "session.status": {
            if (backgroundTaskId !== undefined) {
              // A background subagent's session going idle means the task is
              // done; it must never complete the parent turn below.
              if (event.properties.status.type === "idle") {
                yield* settleOpenCodeBackgroundTask(context, {
                  taskId: backgroundTaskId,
                  status: "completed",
                  raw: event,
                });
                if (context.subagentRefs !== undefined && turnId) {
                  yield* completeOpenCodeTurn(context, {
                    turnId,
                    raw: event,
                    totalCostUsd: context.latestTurnCostUsd,
                  });
                }
              }
              break;
            }
            if (event.properties.status.type === "busy") {
              updateProviderSession(context, {
                status: "running",
                activeTurnId: turnId,
              });
            }

            if (event.properties.status.type === "retry") {
              yield* emit(context, {
                ...buildEventBase({
                  threadId: context.session.threadId,
                  turnId,
                  raw: event,
                }),
                type: "runtime.warning",
                payload: {
                  // Constant text (the attempt counter lives in detail) lets repeats merge.
                  message: `${adapterConfig.displayName} is retrying the request.`,
                  willRetry: true,
                  detail: event.properties.status,
                },
              });
              break;
            }

            if (event.properties.status.type === "idle" && turnId) {
              if (yield* deferPrematureIdleCompletion(context, turnId, event)) {
                break;
              }
              yield* completeOpenCodeTurn(context, {
                turnId,
                raw: event,
                totalCostUsd: context.latestTurnCostUsd,
              });
            }
            break;
          }

          case "session.idle": {
            if (backgroundTaskId !== undefined) {
              yield* settleOpenCodeBackgroundTask(context, {
                taskId: backgroundTaskId,
                status: "completed",
                raw: event,
              });
              // The same session can be a native subagent thread: its own turn
              // settles alongside the background-task bookkeeping, never the
              // parent turn's.
              if (context.subagentRefs !== undefined && turnId) {
                yield* completeOpenCodeTurn(context, {
                  turnId,
                  raw: event,
                  totalCostUsd: context.latestTurnCostUsd,
                });
              }
              break;
            }
            if (turnId) {
              if (yield* deferPrematureIdleCompletion(context, turnId, event)) {
                break;
              }
              yield* completeOpenCodeTurn(context, {
                turnId,
                raw: event,
                totalCostUsd: context.latestTurnCostUsd,
              });
            }
            break;
          }

          // Newer OpenCode servers can emit session.next.* events for the active
          // agent loop. Mirror them into Synara's canonical transcript stream.
          case "session.next.text.delta": {
            if (!turnId || event.properties.delta.length === 0) {
              break;
            }
            const itemId = openCodeNextTextItemId(turnId);
            const previousText = context.emittedTextByPartId.get(itemId) ?? "";
            const { nextText, deltaToEmit } = appendOpenCodeAssistantTextDelta(
              previousText,
              event.properties.delta,
            );
            if (deltaToEmit.length === 0) {
              break;
            }
            context.emittedTextByPartId.set(itemId, nextText);
            markOpenCodeTurnCompletionActivity(context, turnId);
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "content.delta",
              payload: {
                streamKind: "assistant_text",
                delta: deltaToEmit,
              },
            });
            break;
          }

          case "session.next.text.ended": {
            if (!turnId) {
              break;
            }
            const itemId = openCodeNextTextItemId(turnId);
            const text = event.properties.text;
            const previousText = context.emittedTextByPartId.get(itemId) ?? "";
            const { latestText, deltaToEmit } = mergeOpenCodeAssistantText(previousText, text);
            context.emittedTextByPartId.set(itemId, latestText);
            if (deltaToEmit.length > 0) {
              markOpenCodeTurnCompletionActivity(context, turnId);
              yield* emit(context, {
                ...buildEventBase({
                  threadId: context.session.threadId,
                  turnId,
                  itemId,
                  createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                  raw: event,
                }),
                type: "content.delta",
                payload: {
                  streamKind: "assistant_text",
                  delta: deltaToEmit,
                },
              });
            }
            if (!context.completedAssistantPartIds.has(itemId)) {
              context.completedAssistantPartIds.add(itemId);
              yield* emit(context, {
                ...buildEventBase({
                  threadId: context.session.threadId,
                  turnId,
                  itemId,
                  createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                  raw: event,
                }),
                type: "item.completed",
                payload: {
                  itemType: "assistant_message",
                  status: "completed",
                  title: "Assistant message",
                  ...(latestText.length > 0 ? { detail: latestText } : {}),
                },
              });
            }
            break;
          }

          case "session.next.reasoning.delta": {
            if (!turnId || event.properties.delta.length === 0) {
              break;
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.reasoningID,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "content.delta",
              payload: {
                streamKind: "reasoning_text",
                delta: event.properties.delta,
              },
            });
            break;
          }

          case "session.next.reasoning.ended": {
            if (!turnId) {
              break;
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.reasoningID,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "item.completed",
              payload: {
                itemType: "reasoning",
                status: "completed",
                title: "Reasoning",
                ...(event.properties.text ? { detail: event.properties.text } : {}),
              },
            });
            break;
          }

          case "session.next.shell.started": {
            if (!turnId) {
              break;
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.callID,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "item.started",
              payload: {
                itemType: "command_execution",
                status: "inProgress",
                title: "Ran command",
                detail: event.properties.command,
                data: {
                  tool: "shell",
                  toolName: "shell",
                  toolCallId: event.properties.callID,
                  callID: event.properties.callID,
                  command: event.properties.command,
                  sessionID: event.properties.sessionID,
                },
              },
            });
            break;
          }

          case "session.next.shell.ended": {
            if (!turnId) {
              break;
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.callID,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "item.completed",
              payload: {
                itemType: "command_execution",
                status: "completed",
                title: "Ran command",
                ...(event.properties.output ? { detail: event.properties.output } : {}),
                data: {
                  tool: "shell",
                  toolName: "shell",
                  toolCallId: event.properties.callID,
                  callID: event.properties.callID,
                  output: event.properties.output,
                  sessionID: event.properties.sessionID,
                },
              },
            });
            break;
          }

          case "session.next.tool.called": {
            if (!turnId) {
              break;
            }
            rememberOpenCodeToolInput(
              context,
              event.properties.callID,
              event.properties.tool,
              event.properties.input,
            );
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.callID,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "item.started",
              payload: {
                itemType: toToolLifecycleItemType(event.properties.tool),
                status: "inProgress",
                title: event.properties.tool,
                data: {
                  tool: event.properties.tool,
                  toolName: event.properties.tool,
                  toolCallId: event.properties.callID,
                  callID: event.properties.callID,
                  input: event.properties.input,
                  provider: event.properties.provider,
                },
              },
            });
            break;
          }

          case "session.next.tool.progress":
          case "session.next.tool.success": {
            if (!turnId) {
              break;
            }
            const detail = openCodeToolContentText(event.properties.content);
            // This stream reports a subagent launch as a tool result, never as
            // a tool part, so the background hand-off has to be read here or
            // the task stays invisible and the runtime never learns it is busy.
            const toolCallId = event.properties.callID;
            const toolLaunch = context.toolInputByCallId.get(toolCallId);
            if (event.type === "session.next.tool.success") {
              context.toolInputByCallId.delete(toolCallId);
              // Without the launching call only the result's own markers count.
              const backgroundTaskStart = detectOpenCodeBackgroundTaskStartFromToolResult({
                tool: toolLaunch?.tool,
                input: toolLaunch?.input,
                structured: event.properties.structured,
                outputText: detail,
              });
              if (backgroundTaskStart !== null) {
                yield* registerOpenCodeBackgroundTask(context, {
                  start: backgroundTaskStart,
                  toolUseId: toolCallId,
                  turnId,
                  raw: event,
                });
              }
              const backgroundShell = detectOpenCodeBackgroundShellFromToolResult({
                tool: toolLaunch?.tool,
                input: toolLaunch?.input,
                structured: event.properties.structured,
                outputText: detail,
              });
              if (backgroundShell !== null) {
                yield* registerOpenCodeBackgroundShellTask(context, {
                  shell: backgroundShell,
                  toolUseId: toolCallId,
                  turnId,
                  raw: event,
                });
              }
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.callID,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: event.type === "session.next.tool.success" ? "item.completed" : "item.updated",
              payload: {
                itemType: "dynamic_tool_call",
                status: event.type === "session.next.tool.success" ? "completed" : "inProgress",
                ...(detail ? { detail } : {}),
                data: {
                  toolCallId: event.properties.callID,
                  callID: event.properties.callID,
                  structured: event.properties.structured,
                  content: event.properties.content,
                  ...("provider" in event.properties
                    ? { provider: event.properties.provider }
                    : {}),
                },
              },
            });
            break;
          }

          case "session.next.tool.failed": {
            if (!turnId) {
              break;
            }
            context.toolInputByCallId.delete(event.properties.callID);
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: event.properties.callID,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "item.completed",
              payload: {
                itemType: "dynamic_tool_call",
                status: "failed",
                detail: event.properties.error.message,
                data: {
                  toolCallId: event.properties.callID,
                  callID: event.properties.callID,
                  error: event.properties.error,
                  provider: event.properties.provider,
                },
              },
            });
            break;
          }

          case "session.next.step.ended": {
            if (!turnId) {
              break;
            }
            const selectedModel = context.session.model;
            const maxTokens =
              selectedModel !== undefined
                ? context.modelContextLimitBySlug.get(selectedModel)
                : undefined;
            const normalizedUsage = normalizeOpenCodeTokenUsage(event.properties.tokens, maxTokens);
            if (normalizedUsage !== undefined) {
              context.lastKnownTokenUsage = normalizedUsage;
              yield* emit(context, {
                ...buildEventBase({
                  threadId: context.session.threadId,
                  turnId,
                  createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                  raw: event,
                }),
                type: "thread.token-usage.updated",
                payload: {
                  usage: normalizedUsage,
                },
              });
            }
            context.latestTurnCostUsd = nonNegativeFiniteNumber(event.properties.cost);
            if (isOpenCodeToolCallFinish(event.properties.finish)) {
              context.activeTurnSawToolCallFinish = true;
            }
            if (isOpenCodeTerminalStepFinish(event.properties.finish)) {
              yield* completeOpenCodeTurn(context, {
                turnId,
                raw: event,
                totalCostUsd: context.latestTurnCostUsd,
              });
            }
            break;
          }

          case "session.next.step.failed": {
            const message = event.properties.error.message || "OpenCode session failed.";
            if (turnId) {
              yield* completeOpenCodeTurn(context, {
                turnId,
                raw: event,
                errorMessage: message,
              });
            } else {
              updateProviderSession(
                context,
                {
                  status: "error",
                  lastError: message,
                },
                { clearActiveTurnId: true },
              );
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                raw: event,
              }),
              type: "runtime.error",
              payload: {
                message,
                class: "provider_error",
                detail: event.properties.error,
              },
            });
            break;
          }

          case "session.next.retried": {
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                turnId,
                createdAt: isoFromOpenCodeTimestamp(event.properties.timestamp),
                raw: event,
              }),
              type: "runtime.warning",
              payload: {
                message: `${adapterConfig.displayName} is retrying the request.`,
                willRetry: true,
                detail: event.properties,
              },
            });
            break;
          }

          case "session.compacted": {
            yield* emitContextCompacted(context, { turnId, raw: event });
            break;
          }

          case "session.error": {
            if (backgroundTaskId !== undefined) {
              yield* settleOpenCodeBackgroundTask(context, {
                taskId: backgroundTaskId,
                status: "failed",
                summary: sessionErrorMessage(event.properties.error),
                raw: event,
              });
              // The same session can be a native subagent thread: its own turn
              // must fail alongside the background-task bookkeeping, or the
              // child thread stays "running" forever.
              if (context.subagentRefs !== undefined && turnId) {
                yield* completeOpenCodeTurn(context, {
                  turnId,
                  raw: event,
                  errorMessage: sessionErrorMessage(event.properties.error),
                });
              }
              break;
            }
            const message = sessionErrorMessage(event.properties.error);
            if (isOpenCodeContextOverflowError(event.properties.error)) {
              updateProviderSession(
                context,
                {
                  status: "running",
                },
                { clearLastError: true },
              );
              yield* emitContextCompactionProgress(context, {
                turnId,
                raw: event,
                detail: message,
                data: {
                  state: "context_overflow",
                },
              });
              break;
            }
            const activeTurnId = context.activeTurnId;
            yield* clearActiveTurnState(context);
            updateProviderSession(
              context,
              {
                status: "error",
                lastError: message,
              },
              { clearActiveTurnId: true },
            );
            if (activeTurnId) {
              yield* emit(context, {
                ...buildEventBase({
                  threadId: context.session.threadId,
                  turnId: activeTurnId,
                  raw: event,
                }),
                type: "turn.completed",
                payload: {
                  state: "failed",
                  errorMessage: message,
                },
              });
            }
            yield* emit(context, {
              ...buildEventBase({
                threadId: context.session.threadId,
                raw: event,
              }),
              type: "runtime.error",
              payload: {
                message,
                class: "provider_error",
                detail: event.properties.error,
              },
            });
            break;
          }

          default:
            break;
        }
      });

      const reconcilePendingOpenCodeInteractions = Effect.fn(
        "reconcilePendingOpenCodeInteractions",
      )(function* (context: OpenCodeSessionContext) {
        yield* refreshRelatedOpenCodeSessions(context).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `${adapterConfig.displayName} pending child-session reconciliation failed`,
              Cause.squash(cause),
            ),
          ),
        );
        const [permissions, questions] = yield* Effect.all([
          runOpenCodeSdk("permission.list", () => context.client.permission.list()).pipe(
            Effect.map((response) => response.data ?? []),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                `${adapterConfig.displayName} pending permission reconciliation failed`,
                Cause.squash(cause),
              ).pipe(Effect.as([] as ReadonlyArray<PermissionRequest>)),
            ),
          ),
          runOpenCodeSdk("question.list", () => context.client.question.list()).pipe(
            Effect.map((response) => response.data ?? []),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                `${adapterConfig.displayName} pending question reconciliation failed`,
                Cause.squash(cause),
              ).pipe(Effect.as([] as ReadonlyArray<QuestionRequest>)),
            ),
          ),
        ]);
        const belongsToSessionTree = (sessionId: string) =>
          sessionId === context.openCodeSessionId || context.relatedSessionIds.has(sessionId);

        for (const request of permissions) {
          if (!belongsToSessionTree(request.sessionID)) {
            continue;
          }
          yield* handleSubscribedEvent(context, {
            type: "permission.asked",
            properties: request,
          } as OpenCodeSubscribedEvent);
        }
        for (const request of questions) {
          if (!belongsToSessionTree(request.sessionID)) {
            continue;
          }
          yield* handleSubscribedEvent(context, {
            type: "question.asked",
            properties: request,
          } as OpenCodeSubscribedEvent);
        }
      });

      const loadCurrentMessageSnapshots = Effect.fn("loadCurrentMessageSnapshots")(function* (
        context: OpenCodeSessionContext,
      ) {
        const messages = yield* runOpenCodeSdk("session.messages", (signal) =>
          context.client.session.messages({ sessionID: context.openCodeSessionId }, { signal }),
        );
        return openCodeMessageSnapshotsFromResponse(messages.data ?? []);
      });

      const rememberCurrentMessageSnapshots = Effect.fn("rememberCurrentMessageSnapshots")(
        function* (context: OpenCodeSessionContext) {
          const snapshots = yield* loadCurrentMessageSnapshots(context);
          for (const snapshot of snapshots) {
            rememberOpenCodeMessageSnapshot(context, snapshot);
          }
          return new Set(snapshots.map((snapshot) => snapshot.info.id));
        },
      );

      const collectKnownMessageIds = (context: OpenCodeSessionContext): Set<string> =>
        new Set(context.messageRoleById.keys());

      const captureTurnSnapshotWatchdogBaseline = Effect.fn("captureTurnSnapshotWatchdogBaseline")(
        function* (context: OpenCodeSessionContext) {
          const knownMessageIds = collectKnownMessageIds(context);
          const snapshotsExit = yield* Effect.exit(rememberCurrentMessageSnapshots(context));
          if (Exit.isSuccess(snapshotsExit)) {
            // Preserve already observed ids even if OpenCode returns a partial message list.
            for (const messageId of snapshotsExit.value) {
              knownMessageIds.add(messageId);
            }
            return {
              canStartWatchdog: true,
              messageIds: knownMessageIds,
            } as const;
          }

          if (knownMessageIds.size > 0) {
            return {
              canStartWatchdog: true,
              messageIds: knownMessageIds,
            } as const;
          }

          // Without a pre-turn or remembered baseline, old completed assistant messages
          // are indistinguishable from this turn's final response.
          yield* writeNativeEventBestEffort(context.session.threadId, {
            observedAt: nowIso(),
            event: {
              provider,
              threadId: context.session.threadId,
              providerThreadId: context.openCodeSessionId,
              type: "turn.snapshot-watchdog.disabled",
              detail: openCodeRuntimeErrorDetail(Cause.squash(snapshotsExit.cause)),
            },
          });
          return {
            canStartWatchdog: false,
            messageIds: knownMessageIds,
          } as const;
        },
      );

      const replayOpenCodeMessageSnapshots: (
        context: OpenCodeSessionContext,
        snapshots: ReadonlyArray<OpenCodeMessageSnapshot>,
        turnId: TurnId,
      ) => Effect.Effect<void> = Effect.fn("replayOpenCodeMessageSnapshots")(function* (
        context: OpenCodeSessionContext,
        snapshots: ReadonlyArray<OpenCodeMessageSnapshot>,
        turnId: TurnId,
      ) {
        for (const snapshot of snapshots) {
          if (context.activeTurnId !== turnId) return;
          const messageKey = openCodeSnapshotKey(snapshot.info);
          if (context.messageSnapshotKeyById.get(snapshot.info.id) !== messageKey) {
            yield* handleSubscribedEvent(
              context,
              {
                type: "message.updated",
                properties: {
                  sessionID: context.openCodeSessionId,
                  info: snapshot.info,
                },
              } as OpenCodeSubscribedEvent,
              turnId,
            );
          }

          for (const part of snapshot.parts) {
            if (context.activeTurnId !== turnId) return;
            const partKey = openCodeSnapshotKey(part);
            if (context.partSnapshotKeyById.get(part.id) === partKey) {
              continue;
            }
            yield* handleSubscribedEvent(
              context,
              {
                type: "message.part.updated",
                properties: {
                  sessionID: context.openCodeSessionId,
                  part,
                },
              } as OpenCodeSubscribedEvent,
              turnId,
            );
          }
        }

        if (context.activeTurnId !== turnId) {
          return;
        }
      });

      // Completion backstop: the SSE stream can drop or delay the terminal
      // `session.idle` event (child-session gating, reconnects, provider-specific
      // final-message shapes), which leaves a turn stuck in "working" even though
      // the provider already finished. This independent fiber polls session status
      // and, once the session looks idle with a fresh final assistant message,
      // synthesizes the idle event so the turn completes. Messages are only pulled
      // once the session is no longer busy — fetching a large transcript every
      // 500ms would be wasteful on big turns.
      const startTurnSnapshotWatchdog: (
        context: OpenCodeSessionContext,
        turnId: TurnId,
        baselineMessageIds: ReadonlySet<string>,
      ) => Effect.Effect<void> = Effect.fn("startTurnSnapshotWatchdog")(function* (
        context: OpenCodeSessionContext,
        turnId: TurnId,
        baselineMessageIds: ReadonlySet<string>,
      ) {
        yield* Effect.gen(function* () {
          let idlePollsWithFinalMessage = 0;

          while (!(yield* Ref.get(context.stopped)) && context.activeTurnId === turnId) {
            yield* Effect.sleep(500);
            if (context.activeTurnId !== turnId) return;

            const statusExit = yield* Effect.exit(
              runOpenCodeSdk("session.status", () =>
                context.client.session.status({
                  directory: context.directory,
                }),
              ),
            );

            if (context.activeTurnId !== turnId) return;
            const statusKnown = Exit.isSuccess(statusExit);
            const status = statusKnown
              ? statusExit.value.data?.[context.openCodeSessionId]
              : undefined;
            const sessionBusy = status?.type === "busy" || status?.type === "retry";

            let hasFinalAssistantMessage = false;
            if (statusKnown && !sessionBusy) {
              const snapshotsExit = yield* Effect.exit(loadCurrentMessageSnapshots(context));
              if (Exit.isSuccess(snapshotsExit)) {
                yield* replayOpenCodeMessageSnapshots(context, snapshotsExit.value, turnId);
                hasFinalAssistantMessage = snapshotsExit.value.some(
                  (snapshot) =>
                    !baselineMessageIds.has(snapshot.info.id) &&
                    isFinalAssistantMessageSnapshot(snapshot),
                );
              }
            }

            if (!statusKnown || sessionBusy) {
              idlePollsWithFinalMessage = 0;
              continue;
            }

            if (isOpenCodeV2Client(context.client)) {
              if (context.activeTurnId !== turnId) return;
              const outcome = yield* runOpenCodeSdk("session.outcome", (signal) =>
                openCodeV2ExecutionOutcome(context.client, context.openCodeSessionId, signal),
              ).pipe(Effect.catch(() => Effect.succeed(undefined)));
              if (context.activeTurnId !== turnId) return;
              if (outcome) yield* handleSubscribedEvent(context, outcome, turnId);
              continue;
            }

            idlePollsWithFinalMessage = hasFinalAssistantMessage
              ? idlePollsWithFinalMessage + 1
              : 0;
            if (idlePollsWithFinalMessage < 1 || context.activeTurnId !== turnId) {
              continue;
            }

            yield* handleSubscribedEvent(
              context,
              {
                type: "session.status",
                properties: {
                  sessionID: context.openCodeSessionId,
                  status: { type: "idle" },
                },
              } as OpenCodeSubscribedEvent,
              turnId,
            );
            return;
          }
        }).pipe(
          Effect.catchCause((cause) =>
            writeNativeEventBestEffort(context.session.threadId, {
              observedAt: nowIso(),
              event: {
                provider,
                threadId: context.session.threadId,
                providerThreadId: context.openCodeSessionId,
                type: "turn.snapshot-watchdog.error",
                turnId,
                detail: openCodeRuntimeErrorDetail(Cause.squash(cause)),
              },
            }),
          ),
          Effect.forkIn(context.sessionScope),
        );
      });

      const startEventPump = Effect.fn("startEventPump")(function* (
        context: OpenCodeSessionContext,
      ) {
        const eventsAbortController = context.eventsAbortController;
        yield* Scope.addFinalizer(
          context.sessionScope,
          Effect.sync(() => eventsAbortController.abort()),
        );

        yield* Effect.gen(function* () {
          let reconnectAttempt = 0;
          // A single dropped stream recovers silently; only back-to-back failures
          // (no event delivered in between) are worth a transcript row.
          let consecutiveDisconnects = 0;
          let deliveredEvent = false;
          while (!eventsAbortController.signal.aborted && !(yield* Ref.get(context.stopped))) {
            const subscriptionExit = yield* Effect.exit(
              Effect.gen(function* () {
                const subscription = yield* runOpenCodeSdk("event.subscribe", () =>
                  context.client.event.subscribe(undefined, {
                    signal: eventsAbortController.signal,
                  }),
                );
                yield* Deferred.succeed(context.eventsReady, undefined);
                yield* reconcilePendingOpenCodeInteractions(context).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      `${adapterConfig.displayName} pending interaction reconciliation failed`,
                      Cause.squash(cause),
                    ),
                  ),
                );
                // A shell that exited while this stream was down has no exit
                // event left to deliver; its row would otherwise stay running.
                yield* reconcileOpenCodeBackgroundShellTasks(context).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      `${adapterConfig.displayName} background shell reconciliation failed`,
                      Cause.squash(cause),
                    ),
                  ),
                );
                yield* Stream.fromAsyncIterable(
                  subscription.stream,
                  (cause) =>
                    new OpenCodeRuntimeError({
                      operation: "event.subscribe",
                      detail: openCodeRuntimeErrorDetail(cause),
                      cause,
                    }),
                ).pipe(
                  Stream.runForEach((event) => {
                    deliveredEvent = true;
                    return handleSubscribedEvent(context, event);
                  }),
                );
              }),
            );
            if (eventsAbortController.signal.aborted || (yield* Ref.get(context.stopped))) {
              return;
            }

            // A new V2 subscription has no mapper state for pre-disconnect messages,
            // and events may also have been missed while disconnected.
            context.nativeTranscriptNeedsReconciliation = true;
            for (const child of context.subagentSessions.values()) {
              if (child.activeTurnId !== undefined) {
                child.nativeTranscriptNeedsReconciliation = true;
              }
            }
            const delayMs =
              OPENCODE_EVENT_RECONNECT_DELAYS_MS[
                Math.min(reconnectAttempt, OPENCODE_EVENT_RECONNECT_DELAYS_MS.length - 1)
              ] ?? OPENCODE_EVENT_RECONNECT_DELAYS_MS[0];
            reconnectAttempt += 1;
            consecutiveDisconnects = deliveredEvent ? 1 : consecutiveDisconnects + 1;
            deliveredEvent = false;
            yield* Effect.sleep(delayMs);
            if (eventsAbortController.signal.aborted || (yield* Ref.get(context.stopped))) {
              return;
            }
            const detail = Exit.isFailure(subscriptionExit)
              ? openCodeRuntimeErrorDetail(Cause.squash(subscriptionExit.cause))
              : `${adapterConfig.displayName} event stream ended.`;
            if (consecutiveDisconnects < 2) {
              continue;
            }
            // The message stays constant so the transcript merges repeats into one row.
            yield* emit(context, {
              ...buildEventBase({ threadId: context.session.threadId }),
              type: "runtime.warning",
              payload: {
                message: `${adapterConfig.displayName} event stream disconnected; reconnecting.`,
                detail,
              },
            });
          }
        }).pipe(Effect.forkIn(context.sessionScope));

        if (!context.server.external && context.server.exitCode !== null) {
          yield* context.server.exitCode.pipe(
            Effect.flatMap((code) =>
              Effect.gen(function* () {
                if (yield* Ref.get(context.stopped)) {
                  return;
                }
                yield* emitUnexpectedExit(
                  context,
                  `${adapterConfig.displayName} server exited unexpectedly (${code}).`,
                );
              }),
            ),
            Effect.forkIn(context.sessionScope),
          );
        }
      });

      const applyPermissionInteractionMode = Effect.fn("applyPermissionInteractionMode")(function* (
        context: OpenCodeSessionContext,
        interactionMode: "default" | "plan",
      ) {
        if (context.appliedPermissionInteractionMode === interactionMode) {
          return;
        }
        yield* runOpenCodeSdk("session.update", () =>
          context.client.session.update({
            sessionID: context.openCodeSessionId,
            permission: buildOpenCodePermissionRules(context.session.runtimeMode, interactionMode),
          }),
        ).pipe(Effect.mapError(toAdapterRequestError));
        context.appliedPermissionInteractionMode = interactionMode;
      });

      const startSession: OpenCodeAdapterShape["startSession"] = Effect.fn("startSession")(
        function* (input) {
          const resolvedProviderInstanceId = resolveOpenCodeStartInstanceId(input);
          const providerOptions = input.providerOptions?.[adapterConfig.providerOptionsKey];
          const binaryPath = providerOptions?.binaryPath?.trim() || adapterConfig.defaultBinaryPath;
          const serverUrl = providerOptions?.serverUrl?.trim();
          if (input.enableComputerControl === true && serverUrl) {
            return yield* new ProviderAdapterValidationError({
              provider,
              operation: "session/start",
              issue: `Computer Use requires a Synara-managed ${adapterConfig.displayName} server with a thread-scoped gateway. It is unavailable with an external server URL.`,
            });
          }
          const serverPassword =
            providerOptions?.serverPassword?.trim() ||
            (options?.resolveServerPassword &&
            canUseDefaultOpenCodeServerPassword(provider, resolvedProviderInstanceId)
              ? yield* options.resolveServerPassword(provider)
              : undefined);
          const environment = providerOptions?.environment;
          const experimentalWebSockets = providerOptions?.experimentalWebSockets;
          const resumeDirectory = extractResumeCwd(input.resumeCursor);
          const directory = input.cwd ?? resumeDirectory ?? serverConfig.cwd;
          const initialParsedModel =
            input.modelSelection?.provider === adapterConfig.provider
              ? parseOpenCodeModelSlug(input.modelSelection.model)
              : null;
          const initialAgent =
            input.modelSelection?.provider === adapterConfig.provider
              ? input.modelSelection.options?.agent
              : undefined;
          const initialVariant =
            input.modelSelection?.provider === adapterConfig.provider
              ? input.modelSelection.options?.variant
              : undefined;
          const resumedSessionId = extractResumeSessionId(input.resumeCursor);
          const persistedHarnessPolicyDelivery = extractHarnessPolicyDelivery(input.resumeCursor);
          const existing = sessions.get(input.threadId);
          if (existing) {
            // A fresh start can use a new server after the failed pool entry
            // detaches. Resuming the prior native session requires proof that
            // the previous process can no longer own it.
            yield* stopOpenCodeContextTree(
              existing,
              settleAllOpenCodeBackgroundTasks(existing, { status: "stopped" }),
            ).pipe(
              // The server-teardown wrapper funnels every teardown exception into
              // one operation, so tolerate exactly that failure and re-propagate
              // every other cause instead of collapsing it into a log line.
              Effect.catchCause((cause) =>
                Effect.gen(function* () {
                  const failure = Cause.squash(cause);
                  const defects = cause.reasons.map((reason) =>
                    Cause.isDieReason(reason) ? reason.defect : undefined,
                  );
                  if (
                    resumedSessionId !== undefined ||
                    !defects.every(
                      (defect) =>
                        isOpenCodeServerTeardownError(defect) || isOpenCodeNativeAbortError(defect),
                    )
                  ) {
                    return yield* Effect.failCause(cause);
                  }
                  // An unconfirmed native session blocks a restart only while
                  // the restart could reach the server that still owns it.
                  const abortUnconfirmed = defects.some(isOpenCodeNativeAbortError);
                  if (abortUnconfirmed) {
                    const unreachable = yield* Effect.forEach(
                      existing.nativeAbort.pending,
                      (target) => isOpenCodeNativeAbortTargetUnreachableFrom(target, serverUrl),
                    );
                    if (unreachable.length === 0 || unreachable.includes(false)) {
                      return yield* Effect.failCause(cause);
                    }
                    unconfirmedNativeAborts.add(existing.nativeAbort);
                  }
                  yield* Effect.logWarning(
                    `${adapterConfig.displayName} could not prove the previous session stopped before restart`,
                    {
                      threadId: input.threadId,
                      // Abort transport errors can name the server address.
                      cause: isOpenCodeServerTeardownError(failure)
                        ? failure.detail
                        : "The provider did not confirm the native abort.",
                      ...(abortUnconfirmed
                        ? { unconfirmedNativeSessions: existing.nativeAbort.pending.length }
                        : {}),
                    },
                  );
                }),
              ),
            );
            if (sessions.get(input.threadId) === existing) {
              sessions.delete(input.threadId);
            }
          }

          // OpenCode's MCP registry is process/directory scoped, not session
          // scoped. Issue a gateway token only for a managed server isolated to
          // this exact Synara thread.
          const agentGatewaySessionLease = serverUrl
            ? undefined
            : acquireAgentGatewaySessionLease(
                agentGatewayCredentials,
                input.threadId,
                provider,
                input,
              );
          const agentGatewayConnection = agentGatewaySessionLease?.connection;
          if (input.enableComputerControl === true && !agentGatewayConnection) {
            return yield* new ProviderAdapterRequestError({
              provider,
              method: "session/start",
              detail:
                "Computer Use could not start because the thread-scoped Synara gateway is unavailable.",
            });
          }
          const poolIsolationKey = agentGatewayConnection ? randomUUID() : undefined;

          let sessionScopeTransferred = false;
          const installed = yield* Effect.acquireUseRelease(
            Scope.make(),
            (sessionScope) =>
              Effect.gen(function* () {
                let acquiredSharedServer = false;
                const startedExit = yield* Effect.exit(
                  Effect.gen(function* () {
                    const server = yield* openCodeRuntime.connectToOpenCodeServer({
                      binaryPath,
                      cliSpec: adapterConfig.cliSpec,
                      cwd: directory,
                      homeDir: serverConfig.homeDir,
                      isolationRootDir: serverConfig.stateDir,
                      ...(resolvedProviderInstanceId !== undefined
                        ? { instanceId: resolvedProviderInstanceId }
                        : {}),
                      ...(serverUrl ? { serverUrl } : {}),
                      ...(environment !== undefined ? { environment } : {}),
                      ...(experimentalWebSockets ? { experimentalWebSockets: true } : {}),
                      ...(poolIsolationKey ? { poolIsolationKey } : {}),
                    });
                    acquiredSharedServer = !server.external && poolIsolationKey === undefined;
                    const clientServerPassword = serverPasswordForOpenCodeClient(
                      server,
                      serverPassword,
                    );
                    const client = openCodeRuntime.createOpenCodeSdkClient({
                      baseUrl: server.url,
                      ...(server.external ? { external: true } : {}),
                      directory,
                      cliSpec: adapterConfig.cliSpec,
                      ...(clientServerPassword ? { serverPassword: clientServerPassword } : {}),
                    });
                    let gatewayControlAvailable = false;
                    if (agentGatewayConnection) {
                      gatewayControlAvailable = yield* installOpenCodeGatewayMcp({
                        client,
                        directory,
                        displayName: adapterConfig.displayName,
                        connection: agentGatewayConnection,
                      }).pipe(
                        Effect.as(true),
                        Effect.mapError((cause) =>
                          input.enableComputerControl === true
                            ? new OpenCodeRuntimeError({
                                operation: "mcp.add",
                                detail: `Computer Use could not start because the thread-scoped Synara MCP connection is not ready: ${openCodeRuntimeErrorDetail(cause)}`,
                              })
                            : cause,
                        ),
                        Effect.catchCause((cause) =>
                          input.enableComputerControl === true
                            ? Effect.failCause(cause)
                            : Effect.sync(() => agentGatewaySessionLease?.release()).pipe(
                                Effect.andThen(
                                  Effect.logWarning(
                                    `${adapterConfig.displayName} could not install thread-scoped Synara MCP control`,
                                    Cause.squash(cause),
                                  ),
                                ),
                                Effect.as(false),
                              ),
                        ),
                      );
                    }
                    const createSessionId = resumedSessionId
                      ? // A resumed provider may still be executing an interrupted Plan turn.
                        // Install the read-only ruleset until Synara dispatches a new turn with a
                        // known interaction mode. This must succeed before the event pump starts:
                        // otherwise an already-running Full Access session could mutate state
                        // without ever emitting a permission request for Synara to reject.
                        runOpenCodeSdk("session.update", () =>
                          client.session.update({
                            sessionID: resumedSessionId,
                            permission: buildOpenCodePermissionRules(input.runtimeMode, "plan"),
                          }),
                        ).pipe(
                          Effect.tapError(() =>
                            runOpenCodeSdk("session.abort", () =>
                              client.session.abort({ sessionID: resumedSessionId }),
                            ).pipe(Effect.ignore({ log: true })),
                          ),
                          Effect.as(resumedSessionId),
                        )
                      : runOpenCodeSdk("session.create", () => {
                          const sessionCreateInput = {
                            ...(initialParsedModel
                              ? {
                                  model: {
                                    providerID: initialParsedModel.providerID,
                                    id: initialParsedModel.modelID,
                                    ...(initialVariant ? { variant: initialVariant } : {}),
                                  },
                                }
                              : {}),
                            ...(initialAgent ? { agent: initialAgent } : {}),
                            permission: buildOpenCodePermissionRules(input.runtimeMode),
                            title: `Synara ${input.threadId}`,
                          };
                          return client.session.create(
                            sessionCreateInput as unknown as Parameters<
                              typeof client.session.create
                            >[0],
                          );
                        }).pipe(
                          Effect.flatMap((sessionResult) =>
                            sessionResult.data?.id
                              ? Effect.succeed(sessionResult.data.id)
                              : Effect.fail(
                                  new OpenCodeRuntimeError({
                                    operation: "session.create",
                                    detail: `${adapterConfig.displayName} session.create returned no session payload.`,
                                  }),
                                ),
                          ),
                        );
                    const modelContextLimitBySlug = new Map<string, number>();
                    // Context metadata is optional. A slow discovery endpoint
                    // must not hold a usable session behind the startup deadline.
                    yield* openCodeRuntime.loadOpenCodeInventory(client).pipe(
                      Effect.map(buildOpenCodeModelContextLimitMap),
                      Effect.timeoutOption("10 seconds"),
                      Effect.map(Option.getOrElse(() => new Map<string, number>())),
                      Effect.catchCause(() => Effect.succeed(new Map<string, number>())),
                      Effect.tap((limits) =>
                        Effect.sync(() => {
                          for (const [slug, limit] of limits) {
                            modelContextLimitBySlug.set(slug, limit);
                          }
                        }),
                      ),
                      Effect.forkIn(sessionScope),
                    );
                    const openCodeSessionId = yield* createSessionId;

                    return {
                      sessionScope,
                      server,
                      client,
                      openCodeSessionId,
                      modelContextLimitBySlug,
                      gatewayControlAvailable,
                    };
                  }).pipe(Effect.provideService(Scope.Scope, sessionScope)),
                );
                if (Exit.isFailure(startedExit)) {
                  if (Cause.hasInterruptsOnly(startedExit.cause)) {
                    return yield* Effect.interrupt;
                  }
                  const startError = Cause.squash(startedExit.cause);
                  const stopped = yield* Effect.exit(Scope.close(sessionScope, Exit.void));
                  if (Exit.isFailure(stopped)) {
                    return yield* toAdapterProcessError(
                      input.threadId,
                      Cause.squash(stopped.cause),
                      { diagnosticCause: Cause.combine(startedExit.cause, stopped.cause) },
                    );
                  }
                  // The server scope can fail before the caller scope acquired
                  // anything. An empty caller scope is not stop evidence.
                  const startupTeardownError = startedExit.cause.reasons
                    .filter(Cause.isDieReason)
                    .map((reason) => reason.defect)
                    .find(isOpenCodeServerTeardownError);
                  if (startupTeardownError) {
                    return yield* toAdapterProcessError(input.threadId, startupTeardownError, {
                      diagnosticCause: startedExit.cause,
                    });
                  }
                  if (
                    resumedSessionId &&
                    OpenCodeRuntimeError.is(startError) &&
                    startError.operation === "session.update"
                  ) {
                    return yield* toAdapterRequestError(startError);
                  }
                  // Releasing a shared connection leaves its pool alive. It
                  // cannot stand in for proof that an owned process stopped.
                  return yield* toAdapterProcessError(input.threadId, startError, {
                    reason:
                      !acquiredSharedServer &&
                      !Cause.hasDies(startedExit.cause) &&
                      !isOpenCodeServerTeardownError(startError)
                        ? "startup-failed"
                        : undefined,
                  });
                }

                const started = startedExit.value;
                // A session id alone is not enough: policy revisions or a changed gateway
                // capability require a fresh, truthful host-policy delivery.
                const harnessPolicyDelivered =
                  resumedSessionId === started.openCodeSessionId &&
                  isMatchingHarnessPolicyDelivery(persistedHarnessPolicyDelivery, {
                    sessionId: started.openCodeSessionId,
                    gatewayControlAvailable: started.gatewayControlAvailable,
                    enableComputerControl: input.enableComputerControl === true,
                  });
                if (options?.beforeSessionInstall) {
                  yield* options.beforeSessionInstall;
                }

                const raceWinner = sessions.get(input.threadId);
                if (raceWinner) {
                  yield* runOpenCodeSdk("session.abort", () =>
                    started.client.session.abort({
                      sessionID: started.openCodeSessionId,
                    }),
                  ).pipe(Effect.ignore);
                  return {
                    kind: "race-winner" as const,
                    session: raceWinner.session,
                  };
                }

                const createdAt = nowIso();
                const session: ProviderSession = {
                  provider,
                  ...(resolvedProviderInstanceId
                    ? { providerInstanceId: resolvedProviderInstanceId }
                    : {}),
                  status: "ready",
                  runtimeMode: input.runtimeMode,
                  cwd: directory,
                  ...(input.modelSelection ? { model: input.modelSelection.model } : {}),
                  threadId: input.threadId,
                  resumeCursor: buildOpenCodeResumeCursor({
                    openCodeSessionId: started.openCodeSessionId,
                    cwd: directory,
                    harnessPolicyDelivered,
                    gatewayControlAvailable: started.gatewayControlAvailable,
                    enableComputerControl: input.enableComputerControl === true,
                  }),
                  createdAt,
                  updatedAt: createdAt,
                };

                const context: OpenCodeSessionContext = {
                  ...(harnessPolicyDelivered ? { harnessPolicyDelivered: true } : {}),
                  pendingHarnessPolicyTurnId: undefined,
                  session,
                  gatewayControlAvailable: started.gatewayControlAvailable,
                  enableComputerControl: input.enableComputerControl === true,
                  autoApproveSynaraTools: input.autoApproveSynaraTools === true,
                  ...(started.gatewayControlAvailable && agentGatewaySessionLease
                    ? {
                        gatewaySessionLease: agentGatewaySessionLease,
                      }
                    : {}),
                  ...(input.lifecycleGeneration !== undefined
                    ? { lifecycleGeneration: input.lifecycleGeneration }
                    : {}),
                  client: started.client,
                  server: started.server,
                  ownsServerProcess: !started.server.external && poolIsolationKey !== undefined,
                  directory,
                  discoveryEnvironmentKey: openCodeDiscoveryEnvironmentKey(environment),
                  openCodeSessionId: started.openCodeSessionId,
                  pendingPermissions: new Map(),
                  pendingPermissionOwners: new Map(),
                  replyingPermissions: new Map(),
                  settlingPermissions: new Map(),
                  policyResolvedPermissionIds: new Set(),
                  locallyResolvedPermissionIds: new Set(),
                  pendingQuestions: new Map(),
                  pendingQuestionOwners: new Map(),
                  pendingTextDeltasByPartId: new Map(),
                  partById: new OpenCodePartIndex(),
                  partSnapshotKeyById: new Map(),
                  emittedTextByPartId: new Map(),
                  messageRoleById: new Map(),
                  messageSnapshotKeyById: new Map(),
                  completedAssistantPartIds: new Set(),
                  relatedSessionIds: new Set(),
                  backgroundTasks: new Map(),
                  backgroundTaskIdBySessionId: new Map(),
                  backgroundTaskIdAliases: new Map(),
                  pendingShellExits: new Map(),
                  toolInputByCallId: new Map(),
                  subagentSessions: new Map(),
                  modelContextLimitBySlug: started.modelContextLimitBySlug,
                  lastKnownTokenUsage: undefined,
                  lastEmittedTokenUsageKey: undefined,
                  latestTurnCostUsd: undefined,
                  activeTurnId: undefined,
                  activeTurnEventSerial: 0,
                  activeTurnProviderActivitySerial: 0,
                  activeTurnCompletionActivitySerial: 0,
                  activeTurnSawToolCallFinish: false,
                  activeTurnSawFinalAssistant: false,
                  activeTurnFinalAssistantMessageId: undefined,
                  activeTurnToolCallIdleWatchdogStarted: false,
                  activeInteractionMode: undefined,
                  appliedPermissionInteractionMode: resumedSessionId ? "plan" : "default",
                  activeAgent: undefined,
                  activeVariant: undefined,
                  stopped: yield* Ref.make(false),
                  stopOutcome: yield* Deferred.make<void>(),
                  nativeAbort: {
                    pending: [],
                    retryLock: yield* Semaphore.make(1),
                    timeoutMs: nativeAbortTimeoutMs,
                  },
                  sessionScope: started.sessionScope,
                  eventsAbortController: new AbortController(),
                  eventsReady: yield* Deferred.make<void>(),
                  nativeTranscriptNeedsReconciliation: false,
                  allowNativeContinuation: false,
                };
                sessions.set(input.threadId, context);
                sessionScopeTransferred = true;
                return {
                  kind: "installed" as const,
                  session,
                  context,
                };
              }),
            (sessionScope) =>
              sessionScopeTransferred
                ? Effect.void
                : Scope.close(sessionScope, Exit.void).pipe(
                    Effect.ignore,
                    Effect.ensuring(Effect.sync(() => agentGatewaySessionLease?.release())),
                  ),
          );

          if (installed.kind === "race-winner") {
            return installed.session;
          }

          const { context, session } = installed;
          yield* startEventPump(context);

          yield* emit(context, {
            ...buildEventBase({ threadId: input.threadId }),
            type: "session.started",
            payload: {
              message: resumedSessionId
                ? `${adapterConfig.displayName} session resumed`
                : `${adapterConfig.displayName} session started`,
              resume: { openCodeSessionId: context.openCodeSessionId },
            },
          });
          yield* emit(context, {
            ...buildEventBase({ threadId: input.threadId }),
            type: "thread.started",
            payload: {
              providerThreadId: context.openCodeSessionId,
            },
          });

          return session;
        },
      );

      const sendTurnImpl = Effect.fn("sendTurn")(function* (
        input: Parameters<OpenCodeAdapterShape["sendTurn"]>[0],
        turnId: TurnId,
      ) {
        const context = ensureAdapterSessionContext(input.threadId);
        if (isOpenCodeV2Client(context.client)) {
          // V2 admits a prompt asynchronously. Subscribe first so a fast
          // execution cannot finish before the session-owned reader exists.
          yield* Deferred.await(context.eventsReady).pipe(
            Effect.timeout("10 seconds"),
            Effect.mapError((cause) =>
              toAdapterRequestError(
                new OpenCodeRuntimeError({
                  operation: "event.subscribe",
                  detail:
                    "OpenCode event subscription is not ready. Retry when the connection recovers.",
                  cause,
                }),
              ),
            ),
          );
        }
        const modelSelection =
          input.modelSelection ??
          (context.session.model ? { provider, model: context.session.model } : undefined);
        const parsedModel = parseOpenCodeModelSlug(modelSelection?.model);
        if (!parsedModel) {
          return yield* new ProviderAdapterValidationError({
            provider,
            operation: "sendTurn",
            issue: `${adapterConfig.displayName} model selection must use the 'provider/model' format.`,
          });
        }

        const baseText = withProviderPlanModePrompt({
          text: input.input?.trim() ?? "",
          interactionMode: input.interactionMode,
        }).trim();
        const text =
          appendFileAttachmentsPromptBlock({
            text: baseText,
            attachments: input.attachments,
            attachmentsDir: serverConfig.attachmentsDir,
            include: "all-files",
          })?.trim() ?? "";
        const fileParts = toOpenCodeFileParts({
          attachments: input.attachments,
          resolveAttachmentPath: (attachment) =>
            resolveProviderAttachmentPath({
              attachmentsDir: serverConfig.attachmentsDir,
              attachment,
            }),
        });
        if ((!text || text.length === 0) && fileParts.length === 0) {
          return yield* new ProviderAdapterValidationError({
            provider,
            operation: "sendTurn",
            issue: `${adapterConfig.displayName} turns require text input or at least one attachment.`,
          });
        }
        const harnessPolicy = takeSynaraHarnessPolicyForProviderSession(
          {
            ...(context.harnessPolicyDelivered ? { harnessPolicyDelivered: true } : {}),
            enableComputerControl: context.enableComputerControl === true,
          },
          {
            provider,
            scopedGatewayConnectionAvailable: context.gatewayControlAvailable,
          },
        );
        const nativeV2 = isOpenCodeV2Client(context.client);
        const providerText = nativeV2 ? text : [harnessPolicy, text].filter(Boolean).join("\n\n");

        const requestedAgent =
          input.modelSelection?.provider === provider
            ? input.modelSelection.options?.agent
            : undefined;
        const variant =
          input.modelSelection?.provider === provider
            ? input.modelSelection.options?.variant
            : undefined;

        const interactionMode = input.interactionMode ?? "default";
        const permissionInteractionMode = interactionMode === "plan" ? "plan" : "default";
        yield* applyPermissionInteractionMode(context, permissionInteractionMode);

        context.activeTurnId = turnId;
        context.allowNativeContinuation = true;
        context.pendingHarnessPolicyTurnId = harnessPolicy === null ? undefined : turnId;
        context.activeTurnEventSerial = 0;
        context.activeTurnProviderActivitySerial = 0;
        context.activeTurnCompletionActivitySerial = 0;
        context.activeTurnSawToolCallFinish = false;
        context.activeTurnSawFinalAssistant = false;
        context.activeTurnFinalAssistantMessageId = undefined;
        context.activeTurnToolCallIdleWatchdogStarted = false;
        context.activeInteractionMode = interactionMode;
        // Always pin Synara's interaction mode to OpenCode's primary agent.
        // Otherwise a user config with default agent=plan (or a stale options.agent=plan
        // after leaving Synara plan mode) can trap default turns in plan mode.
        const modePinnedAgent =
          interactionMode === "plan" ? adapterConfig.planAgent : adapterConfig.defaultAgent;
        context.activeAgent =
          interactionMode !== "plan" && requestedAgent === adapterConfig.planAgent
            ? adapterConfig.defaultAgent
            : (requestedAgent ?? modePinnedAgent);
        context.activeVariant = variant;
        updateProviderSession(
          context,
          {
            status: "running",
            activeTurnId: turnId,
            model: modelSelection?.model ?? context.session.model,
            resumeCursor: buildOpenCodeResumeCursor({
              openCodeSessionId: context.openCodeSessionId,
              cwd: context.directory,
              ...(context.harnessPolicyDelivered ? { harnessPolicyDelivered: true } : {}),
              gatewayControlAvailable: context.gatewayControlAvailable,
              enableComputerControl: context.enableComputerControl === true,
            }),
          },
          { clearLastError: true },
        );

        yield* emit(context, {
          ...buildEventBase({ threadId: input.threadId, turnId }),
          type: "turn.started",
          payload: {
            model: modelSelection?.model ?? context.session.model,
            ...(variant ? { effort: variant } : {}),
          },
        });

        // Capture the pre-turn message ids before submitting so the watchdog can
        // distinguish this turn's final assistant message from prior ones.
        const snapshotWatchdogBaseline = yield* captureTurnSnapshotWatchdogBaseline(context);
        yield* submitOpenCodePromptAsync(context, {
          turnId,
          promptInput: {
            sessionID: context.openCodeSessionId,
            ...(nativeV2 && harnessPolicy ? { system: harnessPolicy } : {}),
            model: parsedModel,
            ...(context.activeAgent ? { agent: context.activeAgent } : {}),
            ...(context.activeVariant ? { variant: context.activeVariant } : {}),
            parts: [
              ...(providerText ? [{ type: "text" as const, text: providerText }] : []),
              ...fileParts,
            ],
          },
        });
        // The completion backstop covers dropped/delayed idle events. Keep the
        // poll cheap (status-first) so large turns are not penalized.
        if (snapshotWatchdogBaseline.canStartWatchdog) {
          yield* startTurnSnapshotWatchdog(context, turnId, snapshotWatchdogBaseline.messageIds);
        }

        return {
          threadId: input.threadId,
          turnId,
          resumeCursor: buildOpenCodeResumeCursor({
            openCodeSessionId: context.openCodeSessionId,
            cwd: context.directory,
            ...(context.harnessPolicyDelivered ? { harnessPolicyDelivered: true } : {}),
            gatewayControlAvailable: context.gatewayControlAvailable,
            enableComputerControl: context.enableComputerControl === true,
          }),
        };
      });

      const sendTurn: OpenCodeAdapterShape["sendTurn"] = (input) => {
        const turnId = TurnId.makeUnsafe(`${adapterConfig.turnIdPrefix}-${randomUUID()}`);
        return sendTurnImpl(input, turnId).pipe(
          Effect.onError(() => {
            const context = sessions.get(input.threadId);
            if (!context) {
              return Effect.void;
            }
            if (context.activeTurnId === turnId) {
              return clearActiveTurnState(context).pipe(
                Effect.tap(() =>
                  Effect.sync(() =>
                    updateProviderSession(
                      context,
                      { status: "ready" },
                      { clearActiveTurnId: true },
                    ),
                  ),
                ),
              );
            }
            return Effect.void;
          }),
        );
      };

      const interruptTurn: OpenCodeAdapterShape["interruptTurn"] = Effect.fn("interruptTurn")(
        function* (threadId, turnId, providerThreadId) {
          const rootContext = ensureAdapterSessionContext(threadId);
          const context =
            providerThreadId === undefined
              ? rootContext
              : rootContext.subagentSessions.get(providerThreadId);
          if (context === undefined) {
            return yield* new ProviderAdapterRequestError({
              provider,
              method: "session.abort",
              detail: `Unknown OpenCode child session: ${providerThreadId}`,
            });
          }
          if (providerThreadId !== undefined && context.activeTurnId === undefined) return;
          if (turnId !== undefined && turnId !== context.activeTurnId) {
            if (providerThreadId !== undefined) {
              return yield* new ProviderAdapterRequestError({
                provider,
                method: "session.abort",
                detail: `The active turn changed for OpenCode child session ${providerThreadId}.`,
              });
            }
            yield* Effect.logWarning("opencode.stale_interrupt_ignored", {
              provider,
              threadId,
              requestedTurnId: turnId,
              activeTurnId: context.activeTurnId,
            });
            return;
          }
          const activeTurnId = turnId ?? context.activeTurnId;
          // Abort can emit a terminal before acknowledging. Keep the requests
          // this stop owns even if that terminal clears the active child turn.
          const permissions =
            providerThreadId === undefined
              ? []
              : [...context.pendingPermissions.values()].filter(
                  (request) => request.sessionID === providerThreadId,
                );
          const questions =
            providerThreadId === undefined
              ? []
              : [...context.pendingQuestions.values()].filter(
                  (request) => request.sessionID === providerThreadId,
                );
          context.allowNativeContinuation = false;
          // Child work shares the parent's MCP lease and gateway turn.
          const interrupted = yield* withAgentGatewayTurnCancellation(
            rootContext.gatewaySessionLease,
            rootContext.activeTurnId,
            Effect.gen(function* () {
              yield* abortOpenCodeNativeSession(
                context,
                yield* openCodeNativeAbortDeadline(context.nativeAbort),
              ).pipe(Effect.mapError(toAdapterRequestError));
              const turnStillActive = context.activeTurnId === activeTurnId;
              if (turnStillActive) {
                yield* clearActiveTurnState(context, { cancelGatewayTurn: false });
                updateProviderSession(context, { status: "ready" }, { clearActiveTurnId: true });
                if (providerThreadId !== undefined) {
                  const taskId = rootContext.backgroundTaskIdBySessionId.get(providerThreadId);
                  if (taskId !== undefined) {
                    yield* settleOpenCodeBackgroundTask(rootContext, { taskId, status: "stopped" });
                  }
                }
              }
              for (const request of permissions) {
                yield* settlePendingHumanPermission(context, {
                  requestId: request.id,
                  decision: "cancel",
                  suppressLateRuntimeEvents: true,
                });
              }
              for (const request of questions) {
                if (context.pendingQuestions.has(request.id)) {
                  yield* settlePendingQuestion(context, request.id, {});
                }
              }
              return turnStillActive;
            }),
          );
          if (interrupted && activeTurnId) {
            yield* emit(context, {
              ...buildEventBase({ threadId, turnId: activeTurnId }),
              type: "turn.aborted",
              payload: {
                reason: "Interrupted by user.",
              },
            });
          }
        },
      );

      const acknowledgeHumanPermissionReply = Effect.fn("acknowledgeHumanPermissionReply")(
        function* (
          context: OpenCodeSessionContext,
          input: {
            readonly requestId: string;
            readonly reply: "once" | "always" | "reject";
          },
        ) {
          let lastListError: unknown;
          const attemptCount = permissionReplyAckDelaysMs.length + 1;

          for (let attempt = 0; attempt < attemptCount; attempt += 1) {
            if (!context.pendingPermissions.has(input.requestId)) {
              // The subscription processed permission.replied while the reply was in flight.
              return;
            }
            if (attempt > 0) {
              const delayMs = permissionReplyAckDelaysMs[attempt - 1];
              if (delayMs !== undefined) {
                yield* Effect.sleep(delayMs);
              }
              if (!context.pendingPermissions.has(input.requestId)) {
                return;
              }
            }

            const listExit = yield* Effect.exit(
              runOpenCodeSdk("permission.list", () => context.client.permission.list()),
            );
            if (Exit.isFailure(listExit)) {
              lastListError = Cause.squash(listExit.cause);
              continue;
            }
            lastListError = undefined;
            if (!context.pendingPermissions.has(input.requestId)) {
              return;
            }
            const stillPending = (listExit.value.data ?? []).some(
              (request) => request.id === input.requestId,
            );
            if (stillPending) {
              continue;
            }

            yield* settlePendingHumanPermission(context, {
              requestId: input.requestId,
              decision: mapPermissionDecision(input.reply),
              raw: {
                type: "permission.reply.acknowledged",
                properties: {
                  sessionID: context.openCodeSessionId,
                  requestID: input.requestId,
                  reply: input.reply,
                },
              },
              suppressLateRuntimeEvents: true,
            });
            return;
          }

          if (!context.pendingPermissions.has(input.requestId)) {
            // The final permission.list result was stale and the subscription won the race.
            return;
          }

          return yield* new ProviderAdapterRequestError({
            provider,
            method: "permission.reply.acknowledge",
            detail: lastListError
              ? `${adapterConfig.displayName} could not verify that permission ${input.requestId} was resolved: ${openCodeRuntimeErrorDetail(lastListError)}`
              : `${adapterConfig.displayName} still reports permission ${input.requestId} as pending after ${String(attemptCount)} acknowledgement attempts.`,
            ...(lastListError !== undefined ? { cause: lastListError } : {}),
          });
        },
      );

      const respondToRequest: OpenCodeAdapterShape["respondToRequest"] = Effect.fn(
        "respondToRequest",
      )(function* (threadId, requestId, decision) {
        const context = ensureAdapterSessionContext(threadId);
        const reply = toOpenCodePermissionReply(decision);
        const request = context.pendingPermissions.get(requestId);
        if (request === undefined) {
          return yield* new ProviderAdapterRequestError({
            provider,
            method: "permission.reply",
            detail: `Unknown pending permission request: ${requestId}`,
          });
        }
        const responseInFlight = context.replyingPermissions.get(requestId);
        if (responseInFlight !== undefined) {
          return yield* new ProviderAdapterRequestError({
            provider,
            method: "permission.reply",
            detail: `Permission request ${requestId} already has a ${responseInFlight} response in flight.`,
          });
        }
        context.replyingPermissions.set(requestId, reply);
        const acknowledgementContext = context.subagentSessions.get(request.sessionID) ?? context;

        yield* Effect.gen(function* () {
          yield* runOpenCodeSdk("permission.reply", () =>
            context.client.permission.reply({
              requestID: requestId,
              reply,
            }),
          ).pipe(Effect.mapError(toAdapterRequestError));
          yield* acknowledgeHumanPermissionReply(acknowledgementContext, { requestId, reply });
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (context.replyingPermissions.get(requestId) === reply) {
                context.replyingPermissions.delete(requestId);
              }
            }),
          ),
        );
      });

      const respondToUserInput: OpenCodeAdapterShape["respondToUserInput"] = Effect.fn(
        "respondToUserInput",
      )(function* (threadId, requestId, answers) {
        const context = ensureAdapterSessionContext(threadId);
        const request = context.pendingQuestions.get(requestId);
        const isCancellation = Object.keys(answers).length === 0;
        if (!request) {
          return yield* new ProviderAdapterRequestError({
            provider,
            method: isCancellation ? "question.reject" : "question.reply",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }

        if (isCancellation) {
          yield* runOpenCodeSdk("question.reject", () =>
            context.client.question.reject({
              requestID: requestId,
              directory: context.directory,
            }),
          ).pipe(Effect.mapError(toAdapterRequestError));
          return;
        }

        yield* runOpenCodeSdk("question.reply", () =>
          context.client.question.reply({
            requestID: requestId,
            directory: context.directory,
            answers: toOpenCodeQuestionAnswers(request, answers),
          }),
        ).pipe(Effect.mapError(toAdapterRequestError));
      });

      const stopSession: OpenCodeAdapterShape["stopSession"] = Effect.fn("stopSession")(
        function* (threadId) {
          const context = sessions.get(threadId);
          if (!context) return;
          const wasStopped = yield* Ref.get(context.stopped);
          // A stop whose native abort failed retained the context without an
          // exit event. The retry that confirms the abort reports the exit.
          const confirmedRetainedAbort = yield* stopOpenCodeContextTree(
            context,
            settleAllOpenCodeBackgroundTasks(context, { status: "stopped" }),
          );
          if (sessions.get(threadId) !== context) return;
          sessions.delete(threadId);
          if (!wasStopped || confirmedRetainedAbort) {
            yield* emitGracefulSessionStop(context);
          }
        },
      );

      const listSessions: OpenCodeAdapterShape["listSessions"] = () =>
        Effect.sync(() => [...sessions.values()].map((context) => context.session));

      const hasSession: OpenCodeAdapterShape["hasSession"] = (threadId) =>
        Effect.sync(() => {
          const context = sessions.get(threadId);
          return context !== undefined && !Ref.getUnsafe(context.stopped);
        });

      const readThread: OpenCodeAdapterShape["readThread"] = Effect.fn("readThread")(
        function* (threadId) {
          const context = ensureAdapterSessionContext(threadId);
          const messages = yield* runOpenCodeSdk("session.messages", () =>
            context.client.session.messages({
              sessionID: context.openCodeSessionId,
            }),
          ).pipe(Effect.mapError(toAdapterRequestError));

          return buildOpenCodeThreadSnapshot({
            threadId,
            messages: (messages.data ?? []).flatMap((entry) =>
              entry.info.role === "user" || entry.info.role === "assistant"
                ? [
                    {
                      info: {
                        id: entry.info.id,
                        role: entry.info.role,
                      },
                      parts: entry.parts,
                    } satisfies OpenCodeMessageSnapshot,
                  ]
                : [],
            ),
            cwd: context.directory,
          });
        },
      );

      const readExternalThread: NonNullable<OpenCodeAdapterShape["readExternalThread"]> = (input) =>
        Effect.scoped(
          Effect.gen(function* () {
            const directory = input.cwd ?? serverConfig.cwd;
            const providerOptions = input.providerOptions?.[adapterConfig.providerOptionsKey];
            const binaryPath =
              providerOptions?.binaryPath?.trim() || adapterConfig.defaultBinaryPath;
            const serverUrl = providerOptions?.serverUrl?.trim();
            const serverPassword = providerOptions?.serverPassword?.trim();
            const environment = providerOptions?.environment;
            const experimentalWebSockets =
              adapterConfig.providerOptionsKey === "opencode"
                ? input.providerOptions?.opencode?.experimentalWebSockets
                : undefined;
            const server = yield* openCodeRuntime
              .connectToOpenCodeServer({
                binaryPath,
                cliSpec: adapterConfig.cliSpec,
                cwd: directory,
                homeDir: serverConfig.homeDir,
                isolationRootDir: serverConfig.stateDir,
                ...(input.providerInstanceId !== undefined
                  ? { instanceId: input.providerInstanceId }
                  : {}),
                ...(serverUrl ? { serverUrl } : {}),
                ...(environment !== undefined ? { environment } : {}),
                ...(provider === "opencode" && experimentalWebSockets
                  ? { experimentalWebSockets: true }
                  : {}),
              })
              .pipe(Effect.mapError(toAdapterRequestError));
            // Managed servers carry their generated password; external servers
            // authenticate with the instance-configured one.
            const clientServerPassword = server.external ? serverPassword : server.serverPassword;
            const client = openCodeRuntime.createOpenCodeSdkClient({
              baseUrl: server.url,
              directory,
              cliSpec: adapterConfig.cliSpec,
              ...(clientServerPassword ? { serverPassword: clientServerPassword } : {}),
            });
            const session = yield* runOpenCodeSdk("session.get", () =>
              client.session.get({
                sessionID: input.externalThreadId,
              }),
            ).pipe(Effect.mapError(toAdapterRequestError));
            const messages = yield* runOpenCodeSdk("session.messages", () =>
              client.session.messages({
                sessionID: input.externalThreadId,
              }),
            ).pipe(Effect.mapError(toAdapterRequestError));

            return buildOpenCodeThreadSnapshot({
              threadId: ThreadId.makeUnsafe(input.externalThreadId),
              messages: (messages.data ?? []).flatMap((entry) =>
                entry.info.role === "user" || entry.info.role === "assistant"
                  ? [
                      {
                        info: {
                          id: entry.info.id,
                          role: entry.info.role,
                        },
                        parts: entry.parts,
                      } satisfies OpenCodeMessageSnapshot,
                    ]
                  : [],
              ),
              cwd: session.data?.directory ?? directory,
            });
          }),
        );

      const rollbackThread: OpenCodeAdapterShape["rollbackThread"] = Effect.fn("rollbackThread")(
        function* (threadId, numTurns) {
          const context = ensureAdapterSessionContext(threadId);
          const messages = yield* runOpenCodeSdk("session.messages", () =>
            context.client.session.messages({
              sessionID: context.openCodeSessionId,
            }),
          ).pipe(Effect.mapError(toAdapterRequestError));

          const assistantMessages = (messages.data ?? []).filter(
            (entry) => entry.info.role === "assistant",
          );
          const targetIndex = assistantMessages.length - numTurns - 1;
          // A V2 execution may contain many assistant steps. Rollback counts
          // user turns, including interrupted turns with no assistant message.
          const userMessages = (messages.data ?? []).filter((entry) => entry.info.role === "user");
          const target = isOpenCodeV2Client(context.client)
            ? userMessages[Math.max(0, userMessages.length - numTurns)]
            : targetIndex >= 0
              ? assistantMessages[targetIndex]
              : null;
          yield* runOpenCodeSdk("session.revert", () =>
            context.client.session.revert({
              sessionID: context.openCodeSessionId,
              ...(target ? { messageID: target.info.id } : {}),
            }),
          ).pipe(Effect.mapError(toAdapterRequestError));

          return yield* readThread(threadId);
        },
      );

      const compactThread: NonNullable<OpenCodeAdapterShape["compactThread"]> = (threadId) =>
        Effect.gen(function* () {
          const context = ensureAdapterSessionContext(threadId);
          if (isOpenCodeV2Client(context.client)) context.allowNativeContinuation = true;
          const parsedModel = parseOpenCodeModelSlug(context.session.model);
          if (!parsedModel) {
            return yield* new ProviderAdapterValidationError({
              provider,
              operation: "compactThread",
              issue: `${adapterConfig.displayName} compaction requires a current 'provider/model' selection.`,
            });
          }

          yield* runOpenCodeSdk("session.summarize", () =>
            context.client.session.summarize({
              sessionID: context.openCodeSessionId,
              providerID: parsedModel.providerID,
              modelID: parsedModel.modelID,
            }),
          ).pipe(Effect.mapError(toAdapterRequestError));
        });

      const forkThread: NonNullable<OpenCodeAdapterShape["forkThread"]> = (input) =>
        Effect.gen(function* () {
          const sourceContext = sessions.get(input.sourceThreadId);
          const providerInstanceId =
            sourceContext?.session.providerInstanceId ?? input.modelSelection?.instanceId;
          // Forking mid-turn would branch from incomplete in-flight state, so
          // let the retained-transcript fallback handle busy sources.
          if (sourceContext?.activeTurnId !== undefined) {
            return yield* new ProviderAdapterValidationError({
              provider,
              operation: "forkThread",
              issue: `The source ${adapterConfig.displayName} session has a turn in flight; Synara will rebuild the fork from its retained transcript.`,
            });
          }
          const sourceSessionId =
            sourceContext?.openCodeSessionId ?? extractResumeSessionId(input.sourceResumeCursor);
          if (!sourceSessionId) {
            return yield* new ProviderAdapterValidationError({
              provider,
              operation: "forkThread",
              issue: `${adapterConfig.displayName} native fork requires a resumable source session id.`,
            });
          }

          const providerOptions = input.providerOptions?.[adapterConfig.providerOptionsKey];
          const binaryPath = providerOptions?.binaryPath?.trim() || adapterConfig.defaultBinaryPath;
          const serverUrl = providerOptions?.serverUrl?.trim();
          const serverPassword =
            providerOptions?.serverPassword?.trim() ||
            (options?.resolveServerPassword &&
            canUseDefaultOpenCodeServerPassword(provider, providerInstanceId)
              ? yield* options.resolveServerPassword(provider)
              : undefined);
          const environment = providerOptions?.environment;
          const persistedSourceDirectory =
            sourceContext?.directory ??
            input.sourceCwd ??
            extractResumeCwd(input.sourceResumeCursor);
          const targetDirectory = input.cwd ?? persistedSourceDirectory ?? serverConfig.cwd;
          const sourceDirectory = persistedSourceDirectory ?? targetDirectory;
          if (sourceDirectory !== targetDirectory) {
            return yield* new ProviderAdapterValidationError({
              provider,
              operation: "forkThread",
              issue: `${adapterConfig.displayName} native fork cannot cross cwd boundaries.`,
            });
          }

          let client: OpencodeClient;
          if (sourceContext) {
            client = sourceContext.client;
          } else {
            client = yield* Effect.scoped(
              Effect.gen(function* () {
                const server = yield* openCodeRuntime
                  .connectToOpenCodeServer({
                    binaryPath,
                    cliSpec: adapterConfig.cliSpec,
                    cwd: sourceDirectory,
                    homeDir: serverConfig.homeDir,
                    isolationRootDir: serverConfig.stateDir,
                    ...(providerInstanceId !== undefined ? { instanceId: providerInstanceId } : {}),
                    ...(serverUrl ? { serverUrl } : {}),
                    ...(environment !== undefined ? { environment } : {}),
                  })
                  .pipe(Effect.mapError(toAdapterRequestError));
                const clientServerPassword = serverPasswordForOpenCodeClient(
                  server,
                  serverPassword,
                );
                return openCodeRuntime.createOpenCodeSdkClient({
                  baseUrl: server.url,
                  directory: sourceDirectory,
                  cliSpec: adapterConfig.cliSpec,
                  ...(clientServerPassword ? { serverPassword: clientServerPassword } : {}),
                });
              }),
            );
          }

          const forked = yield* runOpenCodeSdk("session.fork", () =>
            client.session.fork({
              sessionID: sourceSessionId,
            }),
          ).pipe(Effect.mapError(toAdapterRequestError));

          const forkedSessionId = forked.data?.id?.trim();
          if (!forkedSessionId) {
            return yield* new ProviderAdapterRequestError({
              provider,
              method: "session.fork",
              detail: `${adapterConfig.displayName} session.fork returned no session payload.`,
            });
          }

          // Return only the cursor: ProviderService registers the binding under
          // a committed lifecycle lease and the target's first turn resumes it
          // there. Starting the runtime here would capture an undefined
          // lifecycle generation, orphaning the fork's approval requests.
          return {
            threadId: input.threadId,
            resumeCursor: { openCodeSessionId: forkedSessionId, cwd: targetDirectory },
          };
        });

      const withDiscoveryClient = <A>(
        input: {
          readonly threadId?: string | null;
          readonly instanceId?: string | null;
          readonly binaryPath?: string | null;
          readonly cwd?: string | null;
          readonly serverUrl?: string | null;
          readonly serverPassword?: string | null;
          readonly experimentalWebSockets?: boolean;
          readonly environment?: Readonly<Record<string, string>>;
          readonly reuseAnyActiveContext?: boolean;
          readonly poolIsolationKey?: string;
        },
        fn: (input: {
          readonly client: OpencodeClient;
          readonly activeContext?: OpenCodeSessionContext;
        }) => Effect.Effect<A, ProviderAdapterRequestError>,
      ): Effect.Effect<A, ProviderAdapterRequestError> =>
        Effect.gen(function* () {
          const requestedCwd = input.cwd?.trim();
          const requestedServerUrl = input.serverUrl?.trim();
          const requestedEnvironmentKey = openCodeDiscoveryEnvironmentKey(input.environment);
          const activeContext = input.threadId
            ? sessions.get(ThreadId.makeUnsafe(input.threadId))
            : input.reuseAnyActiveContext
              ? [...sessions.values()].find(
                  (context) =>
                    !input.instanceId || context.session.providerInstanceId === input.instanceId,
                )
              : undefined;
          if (
            activeContext &&
            (!input.instanceId || activeContext.session.providerInstanceId === input.instanceId) &&
            (!requestedCwd || requestedCwd === activeContext.directory) &&
            (!requestedServerUrl || requestedServerUrl === activeContext.server.url) &&
            requestedEnvironmentKey === activeContext.discoveryEnvironmentKey
          ) {
            return yield* fn({
              client: activeContext.client,
              activeContext,
            });
          }

          return yield* Effect.scoped(
            Effect.gen(function* () {
              const serverUrl = input.serverUrl?.trim();
              const serverPassword =
                input.serverPassword?.trim() ||
                (options?.resolveServerPassword &&
                canUseDefaultOpenCodeServerPassword(provider, input.instanceId ?? undefined)
                  ? yield* options.resolveServerPassword(provider).pipe(
                      Effect.mapError(
                        (cause) =>
                          new ProviderAdapterRequestError({
                            provider,
                            method: cause.operation,
                            detail: cause.issue,
                            cause,
                          }),
                      ),
                    )
                  : undefined);
              const server = yield* openCodeRuntime
                .connectToOpenCodeServer({
                  binaryPath: input.binaryPath?.trim() || adapterConfig.defaultBinaryPath,
                  cliSpec: adapterConfig.cliSpec,
                  cwd: input.cwd?.trim() || serverConfig.cwd,
                  homeDir: serverConfig.homeDir,
                  isolationRootDir: serverConfig.stateDir,
                  ...(input.instanceId != null ? { instanceId: input.instanceId } : {}),
                  ...(serverUrl ? { serverUrl } : {}),
                  ...(input.environment !== undefined ? { environment: input.environment } : {}),
                  ...(input.experimentalWebSockets ? { experimentalWebSockets: true } : {}),
                  ...(input.poolIsolationKey ? { poolIsolationKey: input.poolIsolationKey } : {}),
                })
                .pipe(Effect.mapError(toAdapterRequestError));
              const clientServerPassword = serverPasswordForOpenCodeClient(server, serverPassword);
              const client = openCodeRuntime.createOpenCodeSdkClient({
                baseUrl: server.url,
                ...(server.external ? { external: true } : {}),
                directory: input.cwd?.trim() || serverConfig.cwd,
                cliSpec: adapterConfig.cliSpec,
                ...(clientServerPassword ? { serverPassword: clientServerPassword } : {}),
              });
              return yield* fn({ client });
            }),
          );
        });

      const withDiscoveryInventory = <A>(
        input: {
          readonly instanceId?: string | null;
          readonly binaryPath?: string | null;
          readonly cwd?: string | null;
          readonly serverUrl?: string | null;
          readonly serverPassword?: string | null;
          readonly experimentalWebSockets?: boolean;
          readonly environment?: Readonly<Record<string, string>>;
          readonly poolIsolationKey?: string;
        },
        fn: (input: {
          readonly client: OpencodeClient;
          readonly inventory: OpenCodeInventory;
          readonly credentialProviderIDs: ReadonlyArray<string>;
        }) => Effect.Effect<A, ProviderAdapterRequestError>,
      ): Effect.Effect<A, ProviderAdapterRequestError> =>
        withDiscoveryClient(
          {
            ...input,
            reuseAnyActiveContext: input.poolIsolationKey === undefined,
          },
          ({ activeContext, client }) =>
            Effect.gen(function* () {
              const inventory = yield* openCodeRuntime
                .loadOpenCodeInventory(client)
                .pipe(Effect.mapError(toAdapterRequestError));
              if (activeContext) {
                replaceModelContextLimits(
                  activeContext,
                  buildOpenCodeModelContextLimitMap(inventory),
                );
              }
              const credentialProviderIDs =
                yield* openCodeRuntime.loadOpenCodeCredentialProviderIDs(
                  client,
                  inventory.providerList,
                  adapterConfig.cliSpec,
                );
              return yield* fn({
                client,
                inventory,
                credentialProviderIDs,
              });
            }),
        );

      const listModels: NonNullable<OpenCodeAdapterShape["listModels"]> = (input) => {
        const binaryPath = input.binaryPath?.trim() || adapterConfig.defaultBinaryPath;
        return Effect.gen(function* () {
          const external = Boolean(input.serverUrl?.trim());
          let cliDiscoveryFailed = false;
          const cliModelsEffect = openCodeRuntime
            .listOpenCodeCliModels({
              binaryPath,
              cliSpec: adapterConfig.cliSpec,
              homeDir: serverConfig.homeDir,
              isolationRootDir: serverConfig.stateDir,
              ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
              ...(input.cwd ? { cwd: input.cwd } : {}),
              ...(input.environment !== undefined ? { environment: input.environment } : {}),
            })
            .pipe(
              Effect.catch((error) => {
                cliDiscoveryFailed = true;
                return Effect.logDebug(`${adapterConfig.displayName} CLI model discovery failed`, {
                  binaryPath,
                  detail: openCodeRuntimeErrorDetail(error),
                }).pipe(Effect.as([] as ReadonlyArray<OpenCodeCliModelDescriptor>));
              }),
            );
          const inventoryEffect = withDiscoveryInventory(
            {
              ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
              binaryPath,
              ...(input.cwd ? { cwd: input.cwd } : {}),
              ...(input.serverUrl ? { serverUrl: input.serverUrl } : {}),
              ...(input.serverPassword ? { serverPassword: input.serverPassword } : {}),
              ...(input.experimentalWebSockets !== undefined
                ? { experimentalWebSockets: input.experimentalWebSockets }
                : {}),
              ...(input.environment !== undefined ? { environment: input.environment } : {}),
              // A running session can retain the previous model catalog. Read
              // this revision from a discovery-only server on a cache miss.
              ...(input.localConfigRevision !== undefined
                ? { poolIsolationKey: `model-catalog:${input.localConfigRevision}` }
                : {}),
            },
            ({ client, inventory, credentialProviderIDs }) =>
              Effect.succeed({
                inventory,
                credentialProviderIDs,
                nativeV2: isOpenCodeV2Client(client),
              }),
          ).pipe(Effect.exit);
          const [cliModels, inventoryExit] = yield* external
            ? inventoryEffect.pipe(
                Effect.flatMap((inventoryExit) =>
                  // External V2 owns its enabled catalog. Read local CLI models
                  // only when native inventory failed or the server is V1.
                  Exit.isSuccess(inventoryExit) && inventoryExit.value.nativeV2
                    ? Effect.succeed([[], inventoryExit] as const)
                    : cliModelsEffect.pipe(
                        Effect.map((cliModels) => [cliModels, inventoryExit] as const),
                      ),
                ),
              )
            : Effect.all([cliModelsEffect, inventoryEffect], { concurrency: "unbounded" });

          if (Exit.isSuccess(inventoryExit)) {
            const { inventory, credentialProviderIDs, nativeV2 } = inventoryExit.value;
            const inventoryModels = flattenOpenCodeModels({
              inventory,
              credentialProviderIDs,
            });
            const models = mergeOpenCodeCliModelDescriptors({
              inventory,
              models: inventoryModels,
              cliModels,
            });
            const inventoryByProvider = new Map(
              inventory.providerList.all.map((provider) => [provider.id, provider.models]),
            );
            const missingConfiguredProviders = credentialProviderIDs.filter(
              (providerID) => !inventoryByProvider.has(providerID),
            );
            // Managed V2 CLI-only models may have lost native variant metadata.
            const missingNativeModel =
              nativeV2 &&
              cliModels.some(
                ({ providerID, modelID }) =>
                  !Object.hasOwn(inventoryByProvider.get(providerID) ?? {}, modelID),
              );
            const inventoryMissing =
              (nativeV2 && inventory.providerList.modelCatalogUnsettled === true) ||
              (cliModels.length > 0 &&
                (inventoryByProvider.size === 0 ||
                  missingConfiguredProviders.length > 0 ||
                  missingNativeModel));
            yield* Effect.logDebug(`${adapterConfig.displayName} model discovery resolved`, {
              binaryPath,
              connectedProviders: inventory.providerList.connected,
              inventoryModelCount: inventoryModels.length,
              cliModelCount: cliModels.length,
              modelCount: models.length,
              inventoryMissing,
              ...(missingConfiguredProviders.length > 0 ? { missingConfiguredProviders } : {}),
              sampleModels: models.slice(0, 12).map((model) => model.slug),
            });
            return {
              models,
              source:
                cliModels.length > 0
                  ? adapterConfig.cliModelSource
                  : adapterConfig.fallbackModelSource,
              cached: false,
              degraded: cliDiscoveryFailed || inventoryMissing,
            };
          }

          // Keep OpenCode's authoritative CLI list usable even if the local server
          // cannot start; otherwise the web picker falls back to one static model.
          if (cliModels.length > 0) {
            const models = mergeOpenCodeCliModelDescriptors({
              inventory: emptyOpenCodeModelInventory(),
              models: [],
              cliModels,
            });
            yield* Effect.logDebug(
              `${adapterConfig.displayName} model discovery resolved from CLI only`,
              {
                binaryPath,
                cliModelCount: cliModels.length,
                modelCount: models.length,
                sampleModels: models.slice(0, 12).map((model) => model.slug),
              },
            );
            return {
              models,
              source: adapterConfig.cliModelSource,
              cached: false,
              degraded: true,
            };
          }

          const inventoryFailure = Cause.squash(inventoryExit.cause);
          return yield* new ProviderAdapterRequestError({
            provider,
            method: "listModels",
            detail: openCodeRuntimeErrorDetail(inventoryFailure),
            cause: inventoryFailure,
          });
        });
      };

      const listAgents: NonNullable<OpenCodeAdapterShape["listAgents"]> = (input) => {
        const binaryPath = input.binaryPath?.trim() || adapterConfig.defaultBinaryPath;
        return withDiscoveryInventory(
          {
            ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
            binaryPath,
            ...(input.cwd ? { cwd: input.cwd } : {}),
            ...(input.serverUrl ? { serverUrl: input.serverUrl } : {}),
            ...(input.serverPassword ? { serverPassword: input.serverPassword } : {}),
            ...(input.experimentalWebSockets !== undefined
              ? { experimentalWebSockets: input.experimentalWebSockets }
              : {}),
            ...(input.environment !== undefined ? { environment: input.environment } : {}),
          },
          ({ inventory }) =>
            Effect.succeed({
              agents: flattenOpenCodeAgents(inventory.agents),
              source: adapterConfig.fallbackModelSource,
              cached: false,
            }),
        );
      };

      const listCommands: NonNullable<OpenCodeAdapterShape["listCommands"]> = (input) => {
        const discoveryInput = {
          ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
          ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
          ...(input.binaryPath !== undefined ? { binaryPath: input.binaryPath } : {}),
          cwd: input.cwd,
          ...(input.serverUrl !== undefined ? { serverUrl: input.serverUrl } : {}),
          ...(input.serverPassword !== undefined ? { serverPassword: input.serverPassword } : {}),
          ...(input.experimentalWebSockets !== undefined
            ? { experimentalWebSockets: input.experimentalWebSockets }
            : {}),
          ...(input.environment !== undefined ? { environment: input.environment } : {}),
        };

        return withDiscoveryClient(discoveryInput, ({ client }) =>
          runOpenCodeSdk("command.list", () => client.command.list()).pipe(
            Effect.map(
              (commands) =>
                ({
                  commands: flattenOpenCodeCommands(commands.data ?? []),
                  source: adapterConfig.fallbackModelSource,
                  cached: false,
                }) satisfies ProviderListCommandsResult,
            ),
            Effect.catch((cause) =>
              isUnsupportedOpenCodeCommandListError(cause)
                ? Effect.succeed({
                    commands: [],
                    source: "unsupported",
                    cached: false,
                  } satisfies ProviderListCommandsResult)
                : Effect.fail(cause),
            ),
            Effect.mapError(toAdapterRequestError),
          ),
        );
      };

      const getComposerCapabilities: NonNullable<
        OpenCodeAdapterShape["getComposerCapabilities"]
      > = () =>
        Effect.succeed({
          provider,
          supportsSkillMentions: false,
          supportsSkillDiscovery: false,
          supportsNativeSlashCommandDiscovery: true,
          supportsPluginMentions: false,
          supportsPluginDiscovery: false,
          supportsRuntimeModelList: true,
          supportsThreadCompaction: true,
          supportsThreadImport: true,
        } satisfies ProviderComposerCapabilities);

      const didResumeSession: NonNullable<OpenCodeAdapterShape["didResumeSession"]> = (
        input,
        session,
      ) => {
        const requestedSessionId = extractResumeSessionId(input.resumeCursor);
        return (
          requestedSessionId !== undefined &&
          extractResumeSessionId(session.resumeCursor) === requestedSessionId
        );
      };

      return {
        provider,
        capabilities: {
          sessionModelSwitch: "in-session",
          supportsRuntimeModelList: true,
          supportsNativeSlashCommandDiscovery: true,
        },
        startSession,
        didResumeSession,
        sendTurn,
        interruptTurn,
        respondToRequest,
        respondToUserInput,
        stopSession,
        listSessions,
        hasSession,
        hasRetainedSession: (threadId) => Effect.sync(() => sessions.has(threadId)),
        readThread,
        readExternalThread,
        rollbackThread,
        compactThread,
        forkThread,
        stopAll: stopAllOpenCodeSessions,
        listModels,
        listAgents,
        listCommands,
        getComposerCapabilities,
        ...freshMappedRuntimeEvents(Stream.fromQueue(runtimeEvents), "opencode.sdk.event"),
      } as OpenCodeAdapterShape;
    }),
  ).pipe(
    Layer.provide(
      options?.runtime ? Layer.succeed(OpenCodeRuntime, options.runtime) : OpenCodeRuntimeLive,
    ),
    Layer.provide(NodeServices.layer),
  );
}
