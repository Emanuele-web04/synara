import { Effect, Option, Schema, SchemaIssue, SchemaTransformation, Struct } from "effect";
import {
  FindProjectImportSessionsInput,
  FindProjectImportSessionsResult,
  LoadProjectImportHistoryInput,
  LoadProjectImportHistoryResult,
  ImportProjectInput,
  ImportProjectResult,
  ListProjectImportsInput,
  ListProjectImportsWireResult,
  ListProjectImportThreadsInput,
  ListProjectImportThreadsResult,
} from "./projectImport";
import {
  AntigravityModelOptions,
  ClaudeModelOptions,
  CodexModelOptions,
  CursorModelOptions,
  DevinModelOptions,
  DroidModelOptions,
  GrokModelOptions,
  OpenCodeModelOptions,
  OmpModelOptions,
  PiModelOptions,
  DEFAULT_MODEL_BY_PROVIDER,
} from "./model";
import { ProviderInstanceId } from "./providerInstance";
import {
  UsageLimitRecovery,
  UsageLimitRecoveryFields,
  UsageLimitRecoverySource,
} from "./usageLimit";
import { ProviderMentionReference, ProviderSkillReference } from "./providerDiscovery";
import { AsyncUserInput, AsyncUserInputQuestions, AsyncUserInputResponse } from "./asyncUserInput";
import { ProjectKind } from "./project";
import { ClaudeCacheObservation } from "./claudeCache";
import {
  OrchestrationGetInlineVisualInput,
  OrchestrationGetInlineVisualResult,
} from "./inlineVisual";
import {
  ApprovalRequestId,
  CheckpointRef,
  CommandId,
  EnvironmentId,
  EventId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProcessEnvRecord,
  ProjectId,
  SpaceId,
  ProviderItemId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas";

export const ORCHESTRATION_WS_METHODS = {
  getSnapshot: "orchestration.getSnapshot",
  getShellSnapshot: "orchestration.getShellSnapshot",
  getThreadDetailSnapshot: "orchestration.getThreadDetailSnapshot",
  searchThreads: "orchestration.searchThreads",
  dispatchCommand: "orchestration.dispatchCommand",
  settleTurnDispatch: "orchestration.settleTurnDispatch",
  importThread: "orchestration.importThread",
  listProjectImports: "orchestration.listProjectImports",
  listProjectImportThreads: "orchestration.listProjectImportThreads",
  findProjectImportSessions: "orchestration.findProjectImportSessions",
  importProject: "orchestration.importProject",
  loadProjectImportHistory: "orchestration.loadProjectImportHistory",
  regenerateThreadTitle: "orchestration.regenerateThreadTitle",
  repairState: "orchestration.repairState",
  getTurnDiff: "orchestration.getTurnDiff",
  getFullThreadDiff: "orchestration.getFullThreadDiff",
  getInlineVisual: "orchestration.getInlineVisual",
  replayEvents: "orchestration.replayEvents",
  listProviderDeliveryBlockers: "orchestration.listProviderDeliveryBlockers",
  reconcileProviderDelivery: "orchestration.reconcileProviderDelivery",
  prepareQuitResume: "orchestration.prepareQuitResume",
  subscribeShell: "orchestration.subscribeShell",
  unsubscribeShell: "orchestration.unsubscribeShell",
  subscribeThread: "orchestration.subscribeThread",
  unsubscribeThread: "orchestration.unsubscribeThread",
} as const;

export const ORCHESTRATION_WS_CHANNELS = {
  domainEvent: "orchestration.domainEvent",
  shellEvent: "orchestration.shellEvent",
  threadEvent: "orchestration.threadEvent",
} as const;

export const ProviderKind = Schema.Literals([
  "codex",
  "claudeAgent",
  "cursor",
  "antigravity",
  "grok",
  "droid",
  "opencode",
  "pi",
  "devin",
  "omp",
]);
export type ProviderKind = typeof ProviderKind.Type;

/**
 * Providers that no longer exist as `ProviderKind` members but may survive in
 * persisted data. Renamed providers map to their successor; removed providers
 * map to the runtime that hosted their sessions. Add an entry here whenever a
 * provider is renamed or removed so persisted payloads keep decoding.
 */
export const LEGACY_PROVIDER_MIGRATIONS: Readonly<Record<string, ProviderKind>> = {
  gemini: "antigravity",
  kilo: "opencode",
};

/**
 * Decodes a persisted provider value, mapping legacy provider names through
 * `LEGACY_PROVIDER_MIGRATIONS`. Use for durable payloads (handoffs, snapshots)
 * where a removed provider must not make the whole row undecodable.
 */
export const PersistedProviderKind = Schema.String.pipe(
  Schema.decodeTo(
    ProviderKind,
    SchemaTransformation.transform({
      // ProviderKind still validates the result, so unknown strings fail decode.
      decode: (provider) => (LEGACY_PROVIDER_MIGRATIONS[provider] ?? provider) as ProviderKind,
      encode: (provider: ProviderKind) => provider as string,
    }),
  ),
);
export const ProviderApprovalPolicy = Schema.Literals([
  "untrusted",
  "on-failure",
  "on-request",
  "never",
]);
export type ProviderApprovalPolicy = typeof ProviderApprovalPolicy.Type;
export const ProviderSandboxMode = Schema.Literals([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);
export type ProviderSandboxMode = typeof ProviderSandboxMode.Type;

const ProviderInstanceIdForDriver = (_provider: ProviderKind) =>
  Schema.optional(ProviderInstanceId);

const isProviderKindValue = Schema.is(ProviderKind);

function inferProviderFromInstanceId(instanceId: string): ProviderKind | undefined {
  if (isProviderKindValue(instanceId)) {
    return instanceId;
  }

  const lowerInstanceId = instanceId.toLowerCase();
  if (lowerInstanceId.startsWith("claude")) {
    return "claudeAgent";
  }
  if (lowerInstanceId.startsWith("codex")) {
    return "codex";
  }
  if (lowerInstanceId.startsWith("cursor")) {
    return "cursor";
  }
  if (lowerInstanceId.startsWith("antigravity") || lowerInstanceId.startsWith("gemini")) {
    return "antigravity";
  }
  if (lowerInstanceId.startsWith("grok")) {
    return "grok";
  }
  if (lowerInstanceId.startsWith("droid")) {
    return "droid";
  }
  if (lowerInstanceId.startsWith("kilo")) {
    return "opencode";
  }
  if (lowerInstanceId.startsWith("opencode") || lowerInstanceId.startsWith("open_code")) {
    return "opencode";
  }
  if (lowerInstanceId.startsWith("omp")) {
    return "omp";
  }
  if (lowerInstanceId.startsWith("pi")) {
    return "pi";
  }
  if (lowerInstanceId.startsWith("devin")) {
    return "devin";
  }
  return undefined;
}

function inferProviderFromModel(model: string): ProviderKind {
  const lowerModel = model.toLowerCase();
  if (
    lowerModel.includes("claude") ||
    lowerModel.includes("sonnet") ||
    lowerModel.includes("opus") ||
    lowerModel.includes("haiku")
  ) {
    return "claudeAgent";
  }
  if (lowerModel.includes("gemini")) {
    return "antigravity";
  }
  if (lowerModel.includes("grok")) {
    return "grok";
  }
  if (lowerModel.includes("devin")) {
    return "devin";
  }
  if (lowerModel.includes("opencode") || lowerModel.includes("open_code")) {
    return "opencode";
  }
  if (lowerModel.includes("kilo")) {
    return "opencode";
  }
  if (lowerModel.includes("cursor")) {
    return "cursor";
  }
  if (lowerModel.startsWith("pi/") || lowerModel.includes("/pi/")) {
    return "pi";
  }
  return "codex";
}

function inferProviderForModelSelection(input: {
  readonly provider?: unknown;
  readonly instanceId?: unknown;
  readonly model?: unknown;
}): ProviderKind | undefined {
  if (isProviderKindValue(input.provider)) {
    return input.provider;
  }
  if (typeof input.provider === "string") {
    const migrated = LEGACY_PROVIDER_MIGRATIONS[input.provider];
    if (migrated) {
      return migrated;
    }
  }
  if (typeof input.instanceId === "string") {
    const provider = inferProviderFromInstanceId(input.instanceId);
    if (provider) {
      return provider;
    }
  }
  return typeof input.model === "string" ? inferProviderFromModel(input.model) : undefined;
}

function defaultModelForProvider(provider: ProviderKind): string {
  // OMP has no static default model; an empty model fails the per-provider
  // schema below instead of inventing one.
  if (provider === "omp") return "";
  return provider === "pi" ? "openai/gpt-5.5" : DEFAULT_MODEL_BY_PROVIDER[provider];
}

export const CodexModelSelection = Schema.Struct({
  provider: Schema.Literal("codex"),
  instanceId: ProviderInstanceIdForDriver("codex"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(CodexModelOptions),
});
export type CodexModelSelection = typeof CodexModelSelection.Type;

export const ClaudeModelSelection = Schema.Struct({
  provider: Schema.Literal("claudeAgent"),
  instanceId: ProviderInstanceIdForDriver("claudeAgent"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(ClaudeModelOptions),
  supportsAutoMode: Schema.optional(Schema.Boolean),
});
export type ClaudeModelSelection = typeof ClaudeModelSelection.Type;

export const CursorModelSelection = Schema.Struct({
  provider: Schema.Literal("cursor"),
  instanceId: ProviderInstanceIdForDriver("cursor"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(CursorModelOptions),
});
export type CursorModelSelection = typeof CursorModelSelection.Type;

export const AntigravityModelSelection = Schema.Struct({
  provider: Schema.Literal("antigravity"),
  instanceId: ProviderInstanceIdForDriver("antigravity"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(AntigravityModelOptions),
});
export type AntigravityModelSelection = typeof AntigravityModelSelection.Type;

export const GrokModelSelection = Schema.Struct({
  provider: Schema.Literal("grok"),
  instanceId: ProviderInstanceIdForDriver("grok"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(GrokModelOptions),
});
export type GrokModelSelection = typeof GrokModelSelection.Type;

export const DroidModelSelection = Schema.Struct({
  provider: Schema.Literal("droid"),
  instanceId: ProviderInstanceIdForDriver("droid"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(DroidModelOptions),
});
export type DroidModelSelection = typeof DroidModelSelection.Type;

export const OpenCodeModelSelection = Schema.Struct({
  provider: Schema.Literal("opencode"),
  instanceId: ProviderInstanceIdForDriver("opencode"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(OpenCodeModelOptions),
});
export type OpenCodeModelSelection = typeof OpenCodeModelSelection.Type;

export const PiModelSelection = Schema.Struct({
  provider: Schema.Literal("pi"),
  instanceId: ProviderInstanceIdForDriver("pi"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(PiModelOptions),
});
export type PiModelSelection = typeof PiModelSelection.Type;
export const OmpModelSelection = Schema.Struct({
  provider: Schema.Literal("omp"),
  instanceId: ProviderInstanceIdForDriver("omp"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(OmpModelOptions),
});
export type OmpModelSelection = typeof OmpModelSelection.Type;

export const DevinModelSelection = Schema.Struct({
  provider: Schema.Literal("devin"),
  instanceId: ProviderInstanceIdForDriver("devin"),
  model: TrimmedNonEmptyString,
  options: Schema.optional(DevinModelOptions),
});
export type DevinModelSelection = typeof DevinModelSelection.Type;

const ModelSelectionByProvider = Schema.Union([
  CodexModelSelection,
  ClaudeModelSelection,
  CursorModelSelection,
  DevinModelSelection,
  AntigravityModelSelection,
  GrokModelSelection,
  DroidModelSelection,
  OpenCodeModelSelection,
  PiModelSelection,
  OmpModelSelection,
]);

// Keep persisted inputs loose so malformed or mixed legacy drafts reach the
// transform; the discriminated target union remains the canonical contract.
const ModelSelectionJsonValue: Schema.Codec<unknown, unknown> = Schema.Json.pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: (value): unknown => value,
      encode: (value): Schema.Json => value as Schema.Json,
    }),
  ),
);

const ModelSelectionSource = Schema.Struct({
  provider: Schema.optional(ModelSelectionJsonValue),
  instanceId: Schema.optional(ModelSelectionJsonValue),
  model: Schema.optional(ModelSelectionJsonValue),
  options: Schema.optional(ModelSelectionJsonValue),
  supportsAutoMode: Schema.optional(ModelSelectionJsonValue),
});

export const ModelSelection: Schema.Codec<typeof ModelSelectionByProvider.Type, unknown> =
  ModelSelectionSource.pipe(
    Schema.decodeTo(
      ModelSelectionByProvider,
      SchemaTransformation.transformOrFail({
        decode: (raw) => {
          const provider = inferProviderForModelSelection(raw) ?? "codex";
          const model =
            typeof raw.model === "string" && raw.model.trim().length > 0
              ? raw.model
              : defaultModelForProvider(provider);
          const instanceId =
            typeof raw.instanceId === "string" && raw.instanceId.trim().length > 0
              ? raw.instanceId.trim()
              : provider;
          const base: Record<string, unknown> = {
            provider,
            instanceId,
            model,
          };
          if (raw.options !== undefined) {
            base.options = raw.options;
          }
          if (raw.supportsAutoMode !== undefined) {
            base.supportsAutoMode = raw.supportsAutoMode;
          }
          return Effect.succeed(base as typeof ModelSelectionByProvider.Encoded);
        },
        encode: (value) => Effect.succeed(value as typeof ModelSelectionSource.Encoded),
      }),
    ),
  );
export type ModelSelection = typeof ModelSelection.Type;

export const CodexProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  homePath: Schema.optional(TrimmedNonEmptyString),
  shadowHomePath: Schema.optional(TrimmedNonEmptyString),
  accountId: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
});

export const ClaudeProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  homePath: Schema.optional(TrimmedNonEmptyString),
  permissionMode: Schema.optional(TrimmedNonEmptyString),
  maxThinkingTokens: Schema.optional(NonNegativeInt),
  enableArtifacts: Schema.optional(Schema.Boolean),
  environment: Schema.optional(ProcessEnvRecord),
});

export const AntigravityProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
});

export const CursorProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  apiEndpoint: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
});

export const GrokProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
});

export const DroidProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
});

export const OpenCodeProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  serverUrl: Schema.optional(TrimmedNonEmptyString),
  serverPassword: Schema.optional(TrimmedNonEmptyString),
  experimentalWebSockets: Schema.optional(Schema.Boolean),
  environment: Schema.optional(ProcessEnvRecord),
});

export const PiProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  agentDir: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
});
export const OmpProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  agentDir: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
});

/**
 * Devin execution target: `local` spawns the local agent; `cloud` relays the
 * ACP transport to Devin Cloud (`devin acp --cloud`). Cloud ignores `--agent-type`
 * and drops `--model` at spawn — a configured model is instead applied live
 * through the session config-option channel on the first turn.
 */
export const DevinExecutionTarget = Schema.Literals(["local", "cloud"]);
export type DevinExecutionTarget = typeof DevinExecutionTarget.Type;

/** Where local Devin agents run. `daemon` is opt-in; `in-process` is the safe default. */
export const DevinProcessModel = Schema.Literals(["in-process", "daemon"]);
export type DevinProcessModel = typeof DevinProcessModel.Type;

/** Specialized Devin agent types accepted by `devin acp --agent-type`. */
export const DevinAgentType = Schema.Literals(["default", "review", "codemap", "summarizer"]);
export type DevinAgentType = typeof DevinAgentType.Type;

/**
 * Spawn-time permission policy. The CLI accepts it as a top-level concern
 * rather than an `acp` flag, so the adapter maps it onto the ACP session
 * interaction modes (`accept-edits`/`smart`/`ask`/`plan`/`bypass`) negotiated
 * live per session instead of passing it through the environment.
 */
export const DevinPermissionMode = Schema.Literals(["auto", "accept-edits", "smart", "dangerous"]);
export type DevinPermissionMode = typeof DevinPermissionMode.Type;

/** CLI verbosity levels (`--verbosity`/`DEVIN_VERBOSITY` 0-3), named for configuration. */
export const DevinVerbosity = Schema.Literals(["quiet", "compact", "detailed", "verbose"]);
export type DevinVerbosity = typeof DevinVerbosity.Type;

export const DevinProviderStartOptions = Schema.Struct({
  binaryPath: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optional(ProcessEnvRecord),
  execution: Schema.optional(DevinExecutionTarget),
  processModel: Schema.optional(DevinProcessModel),
  agentType: Schema.optional(DevinAgentType),
  permissionMode: Schema.optional(DevinPermissionMode),
  sandbox: Schema.optional(Schema.Boolean),
  refusalFallback: Schema.optional(Schema.mutable(Schema.Array(TrimmedNonEmptyString))),
  verbosity: Schema.optional(DevinVerbosity),
});
export type DevinProviderStartOptions = typeof DevinProviderStartOptions.Type;

export const ProviderStartOptions = Schema.Struct({
  codex: Schema.optional(CodexProviderStartOptions),
  claudeAgent: Schema.optional(ClaudeProviderStartOptions),
  cursor: Schema.optional(CursorProviderStartOptions),
  devin: Schema.optional(DevinProviderStartOptions),
  antigravity: Schema.optional(AntigravityProviderStartOptions),
  grok: Schema.optional(GrokProviderStartOptions),
  droid: Schema.optional(DroidProviderStartOptions),
  opencode: Schema.optional(OpenCodeProviderStartOptions),
  pi: Schema.optional(PiProviderStartOptions),
  omp: Schema.optional(OmpProviderStartOptions),
});
export type ProviderStartOptions = typeof ProviderStartOptions.Type;

export const RuntimeMode = Schema.Literals(["approval-required", "auto", "full-access"]);
export type RuntimeMode = typeof RuntimeMode.Type;
export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";
export const ProviderInteractionMode = Schema.Literals(["default", "plan", "debug", "ask"]);
export type ProviderInteractionMode = typeof ProviderInteractionMode.Type;
export const DEFAULT_PROVIDER_INTERACTION_MODE: ProviderInteractionMode = "default";
const SidechatSourceThreadId = Schema.optional(Schema.NullOr(ThreadId)).pipe(
  Schema.withDecodingDefault(() => null),
);
const SidechatLifecycleTimestamp = Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
  Schema.withDecodingDefault(() => null),
);
/**
 * What a standalone sidechat is about. A sidechat either forks a source thread
 * (`sidechatSourceThreadId`) or, with no source thread, carries this context: today only a
 * GitHub pull request or issue asked about from the inbox. Identifiers only; the item's
 * title, body and comments reach the provider as untrusted data in the user's own message.
 */
export const ThreadSidechatContext = Schema.Struct({
  kind: Schema.Literal("github-item"),
  // Same literals as `GitHubInboxItemKind`; importing it here would create a module cycle.
  itemKind: Schema.Literals(["pullRequest", "issue"]),
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  url: TrimmedNonEmptyString,
});
export type ThreadSidechatContext = typeof ThreadSidechatContext.Type;
// Absent on every event and projection written before standalone sidechats existed.
const SidechatContextField = Schema.optional(Schema.NullOr(ThreadSidechatContext)).pipe(
  Schema.withDecodingDefault(() => null),
);
export const ProviderRequestKind = Schema.Literals([
  "command",
  "file-read",
  "file-change",
  "permissions",
  "tool",
]);
export type ProviderRequestKind = typeof ProviderRequestKind.Type;
export const AssistantDeliveryMode = Schema.Literals(["buffered", "streaming"]);
export type AssistantDeliveryMode = typeof AssistantDeliveryMode.Type;
// Queue is the default "send message" behavior; steer is an urgent redirect.
export const TurnDispatchMode = Schema.Literals(["queue", "steer"]);
export type TurnDispatchMode = typeof TurnDispatchMode.Type;
export const DEFAULT_TURN_DISPATCH_MODE: TurnDispatchMode = "queue";
// Marks who dispatched a user turn: a person typing, an automation run, or
// another agent through the Synara agent gateway (MCP tools).
// Absent is treated as "user"; only server-dispatched turns carry the flag.
export const MessageDispatchOrigin = Schema.Literals(["user", "automation", "agent"]);
export type MessageDispatchOrigin = typeof MessageDispatchOrigin.Type;
// "automation_run" marks only the per-run throwaway threads standalone automations
// create. Dedicated automations' own threads stay unmarked: they are persistent
// conversations the user keeps, not run artifacts.
export const ThreadCreationSource = Schema.Literals([
  "synara_mcp",
  "external_mcp",
  "provider_native",
  "automation_run",
]);
export type ThreadCreationSource = typeof ThreadCreationSource.Type;
export const ProviderReviewTarget = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("uncommittedChanges"),
  }),
  Schema.Struct({
    type: Schema.Literal("baseBranch"),
    branch: TrimmedNonEmptyString,
  }),
]);
export type ProviderReviewTarget = typeof ProviderReviewTarget.Type;
export const ProviderApprovalDecision = Schema.Literals([
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
]);
export type ProviderApprovalDecision = typeof ProviderApprovalDecision.Type;
export const ProviderUserInputAnswer = Schema.NullOr(
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
);
export type ProviderUserInputAnswer = typeof ProviderUserInputAnswer.Type;
export const ProviderUserInputAnswers = Schema.Record(Schema.String, ProviderUserInputAnswer);
export type ProviderUserInputAnswers = typeof ProviderUserInputAnswers.Type;
export const ThreadHandoffBootstrapStatus = Schema.Literals(["pending", "completed"]);
export type ThreadHandoffBootstrapStatus = typeof ThreadHandoffBootstrapStatus.Type;
export const ThreadEnvironmentMode = Schema.Literals(["local", "worktree"]);
export type ThreadEnvironmentMode = typeof ThreadEnvironmentMode.Type;

export const OrchestrationMessageSource = Schema.Literals([
  "native",
  "async-user-input",
  "handoff-import",
  "fork-import",
]);
export type OrchestrationMessageSource = typeof OrchestrationMessageSource.Type;

export const PROVIDER_SEND_TURN_MAX_INPUT_CHARS = 120_000;
export const PROVIDER_SEND_TURN_MAX_ATTACHMENTS = 20;
export const PROVIDER_SEND_TURN_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// Raw local images may exceed the provider-safe payload limit when they can be
// normalized on-device before upload (for example Retina PNG screenshots).
export const PROVIDER_SEND_TURN_MAX_IMAGE_IMPORT_BYTES = 32 * 1024 * 1024;
export const PROVIDER_SEND_TURN_MAX_FILE_BYTES = 25 * 1024 * 1024;
// A downscaled copy of a sent image that clients show in the transcript instead
// of downloading the original. It is optional: hosts serve the original when no
// thumbnail was stored.
export const ATTACHMENT_THUMBNAIL_MAX_BYTES = 256 * 1024;
export const MAX_PINNED_PROJECTS = 3;
const CHAT_ATTACHMENT_ID_MAX_CHARS = 128;
export const CHAT_ASSISTANT_SELECTION_TEXT_MAX_CHARS = 4_000;
export const THREAD_NOTES_MAX_CHARS = 16_384;
// Goals travel the same transport budget as turn input; anything longer than
// THREAD_GOAL_INLINE_MAX_CHARS is materialized to an on-disk file server-side
// and persisted as a "read this file" reference (Codex-style large-input
// handling), so the cap exists only to bound the wire payload.
export const THREAD_GOAL_MAX_CHARS = PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
export const THREAD_GOAL_INLINE_MAX_CHARS = 1_000;
export const PINNED_MESSAGES_MAX_COUNT = 100;
export const PINNED_MESSAGE_LABEL_MAX_CHARS = 60;
// Correlation id is command id by design in this model.
export const CorrelationId = CommandId;
export type CorrelationId = typeof CorrelationId.Type;

const ChatAttachmentId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CHAT_ATTACHMENT_ID_MAX_CHARS),
  Schema.isPattern(/^[a-z0-9_-]+$/i),
);
export type ChatAttachmentId = typeof ChatAttachmentId.Type;

export const ChatImageAttachment = Schema.Struct({
  type: Schema.Literal("image"),
  // Server-owned snapshots retain the original inline Markdown reference.
  sourcePath: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100), Schema.isPattern(/^image\//i)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
});
export type ChatImageAttachment = typeof ChatImageAttachment.Type;

export const ChatFileAttachment = Schema.Struct({
  type: Schema.Literal("file"),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
});
export type ChatFileAttachment = typeof ChatFileAttachment.Type;

export const ChatAssistantSelectionAttachment = Schema.Struct({
  type: Schema.Literal("assistant-selection"),
  id: ChatAttachmentId,
  assistantMessageId: MessageId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(CHAT_ASSISTANT_SELECTION_TEXT_MAX_CHARS)),
});
export type ChatAssistantSelectionAttachment = typeof ChatAssistantSelectionAttachment.Type;

export const UploadChatAssistantSelectionAttachment = Schema.Struct({
  type: Schema.Literal("assistant-selection"),
  assistantMessageId: MessageId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(CHAT_ASSISTANT_SELECTION_TEXT_MAX_CHARS)),
});
export type UploadChatAssistantSelectionAttachment =
  typeof UploadChatAssistantSelectionAttachment.Type;

export const ChatAttachment = Schema.Union([
  ChatImageAttachment,
  ChatFileAttachment,
  ChatAssistantSelectionAttachment,
]);
export type ChatAttachment = typeof ChatAttachment.Type;
const ChatAttachmentList = Schema.Array(ChatAttachment).check(
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
);
const UploadChatAttachment = Schema.Union([
  ChatImageAttachment,
  ChatFileAttachment,
  UploadChatAssistantSelectionAttachment,
]);
export type UploadChatAttachment = typeof UploadChatAttachment.Type;
const UploadChatAttachmentList = Schema.Array(UploadChatAttachment).check(
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
);
const TurnMessageContentCheck = Schema.makeFilter(
  (input: { readonly text: string; readonly attachments: ReadonlyArray<unknown> }) =>
    input.text.trim().length > 0 ||
    input.attachments.length > 0 ||
    new SchemaIssue.InvalidValue(Option.some(input.text), {
      message: "Turn input must include text or attachments.",
    }),
  { identifier: "TurnMessageContent" },
);

export const ProjectScriptIcon = Schema.Literals([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
]);
export type ProjectScriptIcon = typeof ProjectScriptIcon.Type;

export const ProjectScript = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  icon: ProjectScriptIcon,
  runOnWorktreeCreate: Schema.Boolean,
});
export type ProjectScript = typeof ProjectScript.Type;

export const SPACE_NAME_MAX_LENGTH = 32;
export const SPACES_MAX_COUNT = 50;
/** Reserved client-side identity for the virtual collection of unassigned projects. */
export const RESERVED_VOID_SPACE_ID = "void";
/** Per-command cap for bulk assignment; clients chunk larger selections. */
export const SPACE_PROJECTS_ASSIGN_MAX_COUNT = 200;
export const SPACE_ICON_NAMES = [
  "bag",
  "home",
  "code-brackets",
  "rocket",
  "light-bulb",
  "color-palette",
  "book",
  "lab",
  "heart",
  "star",
  "globe",
  "cloud",
  "hammer",
  "chart-2",
  "gamecontroller",
  "camera-1",
  "target",
  "tree",
  "school",
  "backpack",
] as const;
export const SpaceIconName = Schema.Literals(SPACE_ICON_NAMES);
export type SpaceIconName = typeof SpaceIconName.Type;
export const SpaceName = TrimmedNonEmptyString.check(Schema.isMaxLength(SPACE_NAME_MAX_LENGTH));
export type SpaceName = typeof SpaceName.Type;

export const OrchestrationSpace = Schema.Struct({
  id: SpaceId,
  name: SpaceName,
  icon: SpaceIconName,
  sortOrder: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestrationSpace = typeof OrchestrationSpace.Type;

export const OrchestrationSpaceShell = Schema.Struct({
  id: SpaceId,
  name: SpaceName,
  icon: SpaceIconName,
  sortOrder: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationSpaceShell = typeof OrchestrationSpaceShell.Type;

/** Upper bound on extra source folders a project may list next to its primary `workspaceRoot`. */
export const PROJECT_ADDITIONAL_FOLDERS_MAX_COUNT = 16;

/**
 * Extra source folders a project spans besides its primary `workspaceRoot`, in display
 * order. Absolute, canonical paths. Empty for an ordinary single-folder project.
 */
export const ProjectAdditionalFolders = Schema.Array(TrimmedNonEmptyString).check(
  Schema.isMaxLength(PROJECT_ADDITIONAL_FOLDERS_MAX_COUNT),
);
export type ProjectAdditionalFolders = typeof ProjectAdditionalFolders.Type;

const ProjectAdditionalFoldersField = Schema.optional(ProjectAdditionalFolders).pipe(
  Schema.withDecodingDefault(() => []),
);

export const OrchestrationProject = Schema.Struct({
  id: ProjectId,
  kind: Schema.optional(ProjectKind).pipe(Schema.withDecodingDefault(() => "project")),
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  defaultModelSelection: Schema.NullOr(ModelSelection),
  scripts: Schema.Array(ProjectScript),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)).pipe(Schema.withDecodingDefault(() => null)),
  additionalFolders: ProjectAdditionalFoldersField,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestrationProject = typeof OrchestrationProject.Type;

export const OrchestrationProjectShell = Schema.Struct({
  id: ProjectId,
  kind: Schema.optional(ProjectKind).pipe(Schema.withDecodingDefault(() => "project")),
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  defaultModelSelection: Schema.NullOr(ModelSelection),
  scripts: Schema.Array(ProjectScript),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)).pipe(Schema.withDecodingDefault(() => null)),
  additionalFolders: ProjectAdditionalFoldersField,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProjectShell = typeof OrchestrationProjectShell.Type;

export const OrchestrationMessageRole = Schema.Literals(["user", "assistant", "system"]);
export type OrchestrationMessageRole = typeof OrchestrationMessageRole.Type;

export const OrchestrationMessageTextSegment = Schema.Struct({
  /** Causal orchestration-event order; disambiguates equal timestamps. */
  sequence: NonNegativeInt,
  startedAt: IsoDateTime,
  endedAt: IsoDateTime,
  text: Schema.String,
});
export type OrchestrationMessageTextSegment = typeof OrchestrationMessageTextSegment.Type;

// One contiguous run of assistant text deltas between row-making provider
// events (tool calls, warnings, ...). The web timeline interleaves these
// segments with tool rows so streamed reasoning renders in execution order
// instead of one block above every tool call.
export const OrchestrationMessage = Schema.Struct({
  id: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  textSegments: Schema.optional(Schema.Array(OrchestrationMessageTextSegment)),
  asyncUserInput: Schema.optional(AsyncUserInput),
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  skills: Schema.optional(Schema.Array(ProviderSkillReference)),
  mentions: Schema.optional(Schema.Array(ProviderMentionReference)),
  dispatchMode: Schema.optional(TurnDispatchMode),
  dispatchOrigin: Schema.optional(MessageDispatchOrigin),
  startsNewTurn: Schema.optional(Schema.Boolean),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  source: OrchestrationMessageSource.pipe(Schema.withDecodingDefault(() => "native")),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationMessage = typeof OrchestrationMessage.Type;

export const ThreadHandoff = Schema.Struct({
  sourceThreadId: ThreadId,
  sourceEnvironmentId: Schema.optional(EnvironmentId),
  // Handoff metadata is durable: a removed source provider must not make the
  // whole thread row (and with it the thread list) undecodable.
  sourceProvider: PersistedProviderKind,
  importedAt: IsoDateTime,
  bootstrapStatus: ThreadHandoffBootstrapStatus,
});
export type ThreadHandoff = typeof ThreadHandoff.Type;

export const OrchestrationProposedPlanId = TrimmedNonEmptyString;
export type OrchestrationProposedPlanId = typeof OrchestrationProposedPlanId.Type;

export const OrchestrationProposedPlan = Schema.Struct({
  id: OrchestrationProposedPlanId,
  turnId: Schema.NullOr(TurnId),
  planMarkdown: TrimmedNonEmptyString,
  implementedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(() => null)),
  implementationThreadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(() => null)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProposedPlan = typeof OrchestrationProposedPlan.Type;

const SourceProposedPlanReference = Schema.Struct({
  threadId: ThreadId,
  planId: OrchestrationProposedPlanId,
});

export const OrchestrationSessionStatus = Schema.Literals([
  "idle",
  "starting",
  "running",
  "ready",
  "interrupted",
  "stopped",
  "error",
]);
export type OrchestrationSessionStatus = typeof OrchestrationSessionStatus.Type;

export const OrchestrationSession = Schema.Struct({
  threadId: ThreadId,
  status: OrchestrationSessionStatus,
  providerName: Schema.NullOr(TrimmedNonEmptyString),
  providerInstanceId: Schema.optional(ProviderInstanceId),
  supportsNativeTurnSteering: Schema.optional(Schema.Boolean),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(() => DEFAULT_RUNTIME_MODE)),
  activeTurnId: Schema.NullOr(TurnId),
  lastError: Schema.NullOr(TrimmedNonEmptyString),
  /** Last provider-runtime activity of any kind observed on the thread
   * (streamed output, tool lifecycle, messages, requests). Maintained by
   * runtime ingestion, not by session lifecycle events. */
  lastActivityAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** Last activity that produced real work (agent output, tool lifecycle,
   * turn boundaries) — a steer/nudge echo does not advance it. */
  lastProgressAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  updatedAt: IsoDateTime,
});
export type OrchestrationSession = typeof OrchestrationSession.Type;

export const OrchestrationCheckpointFile = Schema.Struct({
  path: TrimmedNonEmptyString,
  kind: TrimmedNonEmptyString,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type OrchestrationCheckpointFile = typeof OrchestrationCheckpointFile.Type;

export const OrchestrationCheckpointStatus = Schema.Literals(["ready", "missing", "error"]);
export type OrchestrationCheckpointStatus = typeof OrchestrationCheckpointStatus.Type;

export const OrchestrationCheckpointSummary = Schema.Struct({
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  /** When the provider started the turn; lets clients report its real duration. */
  startedAt: Schema.optional(IsoDateTime),
  completedAt: IsoDateTime,
});
export type OrchestrationCheckpointSummary = typeof OrchestrationCheckpointSummary.Type;

export const OrchestrationThreadActivityTone = Schema.Literals([
  "info",
  "tool",
  "approval",
  "error",
]);
export type OrchestrationThreadActivityTone = typeof OrchestrationThreadActivityTone.Type;

// Activity payloads arrive via JSON.parse (SQLite payload_json and WebSocket JSON
// RPC frames), where nested JSON validity is already guaranteed by the parser.
// Validating the top-level value in O(1) instead of recursively walking every
// nested node via Schema.Json avoids ~15–20 ms of redundant traversal per large
// thread snapshot while keeping the exact Schema.Json type and wire codec.
const ActivityPayloadJson: Schema.Codec<Schema.Json, Schema.Json> = Schema.declare(
  (input): input is Schema.Json =>
    input === null ||
    typeof input === "string" ||
    typeof input === "boolean" ||
    (typeof input === "number" && Number.isFinite(input)) ||
    typeof input === "object",
  {
    identifier: "ActivityPayloadJson",
    toCodecJson: () => Schema.link<Schema.Json>()(Schema.Any, SchemaTransformation.passthrough()),
    toJsonSchema: () => ({}),
  },
);

export const OrchestrationThreadActivity = Schema.Struct({
  id: EventId,
  tone: OrchestrationThreadActivityTone,
  kind: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  payload: ActivityPayloadJson,
  turnId: Schema.NullOr(TurnId),
  /** Provider runtime sequence, or the orchestration event sequence when `sequenceSource` says so. */
  sequence: Schema.optional(NonNegativeInt),
  /**
   * "orchestration" when the activity was created by the server and `sequence`
   * fell back to the orchestration event sequence. That counter is unrelated to
   * provider runtime sequences, so the two must not be compared for ordering.
   */
  sequenceSource: Schema.optional(Schema.Literal("orchestration")),
  createdAt: IsoDateTime,
});
export type OrchestrationThreadActivity = typeof OrchestrationThreadActivity.Type;

const OrchestrationLatestTurnState = Schema.Literals([
  "running",
  "interrupted",
  "completed",
  "error",
]);
export type OrchestrationLatestTurnState = typeof OrchestrationLatestTurnState.Type;

export const OrchestrationLatestTurn = Schema.Struct({
  turnId: TurnId,
  state: OrchestrationLatestTurnState,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  // The user message that requested this turn. A turn can terminate before it
  // produces any assistant message (provider/model failure), so this is the only
  // durable link from that message to the turn it started.
  pendingMessageId: Schema.optional(Schema.NullOr(MessageId)),
  assistantMessageId: Schema.NullOr(MessageId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
});
export type OrchestrationLatestTurn = typeof OrchestrationLatestTurn.Type;

export const OrchestrationThreadPullRequest = Schema.Struct({
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  url: Schema.String,
  baseBranch: TrimmedNonEmptyString,
  headBranch: TrimmedNonEmptyString,
  state: Schema.Literals(["open", "closed", "merged"]),
  // Optional so `last_known_pr_json` rows persisted before these fields existed still
  // decode. Literals stay inline: importing git.ts here would create an import cycle.
  isDraft: Schema.optional(Schema.Boolean),
  mergeability: Schema.optional(Schema.Literals(["mergeable", "conflicting", "unknown"])),
  additions: Schema.optional(Schema.NullOr(NonNegativeInt)),
  deletions: Schema.optional(Schema.NullOr(NonNegativeInt)),
  changedFiles: Schema.optional(Schema.NullOr(NonNegativeInt)),
});
export type OrchestrationThreadPullRequest = typeof OrchestrationThreadPullRequest.Type;

/**
 * Who associated a pull request with a thread. Explicit sources (`created`, `agent`, `user`,
 * `checkout`) are never removed by branch discovery; `discovered` links follow the thread's
 * branch, and `legacy` marks the single pre-link `lastKnownPr` slot, which kept the
 * branch-managed behavior it had before links existed.
 *
 * Links are persisted in events and `projection_threads.pull_requests_json`. Adding a source or a
 * required link field therefore needs a migration bump, so an older build refuses the database
 * ("database too new") instead of reading links it cannot decode.
 */
export const OrchestrationThreadPullRequestLinkSource = Schema.Literals([
  "created",
  "agent",
  "user",
  "checkout",
  "discovered",
  "legacy",
]);
export type OrchestrationThreadPullRequestLinkSource =
  typeof OrchestrationThreadPullRequestLinkSource.Type;

export const OrchestrationThreadPullRequestExplicitLinkSource = Schema.Literals([
  "created",
  "agent",
  "user",
  "checkout",
]);
export type OrchestrationThreadPullRequestExplicitLinkSource =
  typeof OrchestrationThreadPullRequestExplicitLinkSource.Type;

/**
 * One pull request associated with a thread. The link (identity + provenance) is the thread's
 * decision; `pullRequest` is only the last state observed on GitHub and is refreshed in place.
 * `dismissedAt` keeps an unlinked entry as a tombstone so automatic sources do not re-add it.
 */
export const OrchestrationThreadPullRequestLink = Schema.Struct({
  pullRequest: OrchestrationThreadPullRequest,
  source: OrchestrationThreadPullRequestLinkSource,
  linkedAt: IsoDateTime,
  dismissedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type OrchestrationThreadPullRequestLink = typeof OrchestrationThreadPullRequestLink.Type;

/**
 * A message the user pinned to the chat's sidebar checklist. `label` is an
 * optional user override; when null the UI derives a label from the message
 * text. `done` tracks the checklist "addressed" state. Decoding defaults keep
 * older/partial persisted entries decodable as the shape evolves.
 */
export const ThreadNotes = Schema.String.check(Schema.isMaxLength(THREAD_NOTES_MAX_CHARS));
export type ThreadNotes = typeof ThreadNotes.Type;
export const ThreadGoal = Schema.String.check(Schema.isMaxLength(THREAD_GOAL_MAX_CHARS));
export type ThreadGoal = typeof ThreadGoal.Type;
// The visible start atomically records the goal message and its first turn intent.
export const ThreadGoalStartBehavior = Schema.Literals([
  "start-if-idle",
  "start-with-message",
  "defer",
]);
export type ThreadGoalStartBehavior = typeof ThreadGoalStartBehavior.Type;
export const ThreadGoalContinuationTrigger = Schema.Literals([
  "goal-updated",
  "interaction-mode-updated",
  "turn-completed",
  "startup-recovery",
  // `thread.turn.resume`: continue an interrupted or failed turn (Resume,
  // Continue task, quit resume) without adding a chat message. No goal needed.
  "manual-resume",
]);
export type ThreadGoalContinuationTrigger = typeof ThreadGoalContinuationTrigger.Type;
/**
 * Goal pursuit timing. `goalStartedAt` is (re)stamped by the decider whenever a
 * non-empty goal is set and rebased on resume so `now - goalStartedAt` is always
 * the active pursuit duration. A non-null `goalPausedAt` means the goal is
 * paused: injection stops and the elapsed clock freezes at `goalPausedAt`.
 */
export const ThreadGoalTimingFields = {
  goalStartedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  goalPausedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
};
/**
 * A completed goal, recorded when the decider processes a `goalAchieved` intent.
 * `elapsedMs` is the pause-adjusted pursuit duration (null for legacy goals with
 * no recorded start) and `turnId` anchors the transcript "Goal achieved" badge to
 * the turn that was live when the goal completed.
 */
export const ThreadGoalAchievement = Schema.Struct({
  goal: ThreadGoal,
  achievedAt: IsoDateTime,
  elapsedMs: Schema.NullOr(Schema.Number),
  turnId: Schema.NullOr(TurnId),
});
export type ThreadGoalAchievement = typeof ThreadGoalAchievement.Type;
export const THREAD_GOAL_ACHIEVEMENTS_MAX_COUNT = 20;
export const ThreadGoalAchievements = Schema.Array(ThreadGoalAchievement).check(
  Schema.isMaxLength(THREAD_GOAL_ACHIEVEMENTS_MAX_COUNT),
);
export type ThreadGoalAchievements = typeof ThreadGoalAchievements.Type;
export const PinnedMessageLabel = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PINNED_MESSAGE_LABEL_MAX_CHARS),
);
export type PinnedMessageLabel = typeof PinnedMessageLabel.Type;
export const PinnedMessage = Schema.Struct({
  messageId: MessageId,
  label: Schema.optional(Schema.NullOr(PinnedMessageLabel)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  done: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  pinnedAt: IsoDateTime,
});
export type PinnedMessage = typeof PinnedMessage.Type;
export const ThreadPinnedMessages = Schema.Array(PinnedMessage).check(
  Schema.isMaxLength(PINNED_MESSAGES_MAX_COUNT),
);
export type ThreadPinnedMessages = typeof ThreadPinnedMessages.Type;

export const ProjectionPendingInteractionKind = Schema.Literals(["approval", "userInput"]);
export type ProjectionPendingInteractionKind = typeof ProjectionPendingInteractionKind.Type;

export const ProjectionPendingInteractionStatus = Schema.Literals([
  "pending",
  "responding",
  "confirmed",
  "retryable",
  "uncertain",
]);
export type ProjectionPendingInteractionStatus = typeof ProjectionPendingInteractionStatus.Type;

export const ProjectionPendingInteractionDecision = Schema.NullOr(ProviderApprovalDecision);
export type ProjectionPendingInteractionDecision = typeof ProjectionPendingInteractionDecision.Type;

/** Unresolved provider interaction settlement exposed to thread-detail consumers. */
export const OrchestrationPendingInteraction = Schema.Struct({
  interactionKind: ProjectionPendingInteractionKind,
  requestId: ApprovalRequestId,
  threadId: ThreadId,
  turnId: Schema.NullOr(TurnId),
  lifecycleGeneration: Schema.NullOr(TrimmedNonEmptyString),
  status: ProjectionPendingInteractionStatus,
  decision: ProjectionPendingInteractionDecision,
  responseCommandId: Schema.NullOr(CommandId),
  responseRequestedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestrationPendingInteraction = typeof OrchestrationPendingInteraction.Type;

export const PendingClaudeCacheReview = Schema.Struct({
  reviewId: TrimmedNonEmptyString,
  messageId: MessageId,
  sourceEventSequence: PositiveInt,
  assessment: ClaudeCacheObservation,
  status: Schema.Literals(["pending", "responding", "compacting", "failed", "uncertain"]),
  compactionTurnId: Schema.optional(TurnId),
  compactionResponseEventSequence: Schema.optional(PositiveInt),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  requestedAt: Schema.optional(IsoDateTime),
  error: Schema.optional(Schema.String),
  createdAt: IsoDateTime,
});
export type PendingClaudeCacheReview = typeof PendingClaudeCacheReview.Type;

export const OrchestrationThread = Schema.Struct({
  ...UsageLimitRecoveryFields,
  /** Durable project-import provenance; ordinary chats never request imported history. */
  isProjectImport: Schema.optional(Schema.Boolean),
  claudeCacheReview: Schema.optional(Schema.NullOr(PendingClaudeCacheReview)),
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  envMode: Schema.optional(ThreadEnvironmentMode).pipe(Schema.withDecodingDefault(() => "local")),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  parentThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  creationSource: Schema.optional(Schema.NullOr(ThreadCreationSource)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  sourceThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  sourceTurnId: Schema.optional(Schema.NullOr(TurnId)).pipe(Schema.withDecodingDefault(() => null)),
  gatewayOperationId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  gatewayOperationIndex: Schema.optional(Schema.NullOr(NonNegativeInt)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentNickname: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentRole: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  forkSourceThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  /**
   * Source message a fork was taken from ("Fork from this turn"). The provider
   * fork must not carry native history past it. Null/absent = whole thread.
   */
  forkSourceMessageId: Schema.optional(Schema.NullOr(MessageId)),
  sidechatSourceThreadId: SidechatSourceThreadId,
  sidechatContext: SidechatContextField,
  sidechatLastActivityAt: SidechatLifecycleTimestamp,
  sidechatExpiredAt: SidechatLifecycleTimestamp,
  lastKnownPr: Schema.optional(Schema.NullOr(OrchestrationThreadPullRequest)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  /** Every PR linked to the thread; `lastKnownPr` is the current one derived from this list. */
  pullRequests: Schema.optional(Schema.Array(OrchestrationThreadPullRequestLink)).pipe(
    Schema.withDecodingDefault(() => []),
  ),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  latestUserMessageAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  latestHumanMessageAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  hasPendingApprovals: Schema.optional(Schema.Boolean),
  hasPendingUserInput: Schema.optional(Schema.Boolean),
  hasActionableProposedPlan: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  settledAt: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  snoozeReminderAt: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  deletedAt: Schema.NullOr(IsoDateTime),
  handoff: Schema.NullOr(ThreadHandoff).pipe(Schema.withDecodingDefault(() => null)),
  pinnedMessages: Schema.optional(ThreadPinnedMessages),
  notes: Schema.optional(ThreadNotes),
  goal: Schema.optional(ThreadGoal),
  ...ThreadGoalTimingFields,
  goalAchievements: Schema.optional(ThreadGoalAchievements),
  messages: Schema.Array(OrchestrationMessage),
  proposedPlans: Schema.Array(OrchestrationProposedPlan).pipe(Schema.withDecodingDefault(() => [])),
  activities: Schema.Array(OrchestrationThreadActivity),
  pendingInteractions: Schema.optional(Schema.Array(OrchestrationPendingInteraction)),
  checkpoints: Schema.Array(OrchestrationCheckpointSummary),
  session: Schema.NullOr(OrchestrationSession),
});
export type OrchestrationThread = typeof OrchestrationThread.Type;

/** Upper bound, in UTF-16 code units and including the trailing "…", of `latestReplyPreview`. */
export const THREAD_LATEST_REPLY_PREVIEW_MAX_LENGTH = 240;

export const OrchestrationThreadShell = Schema.Struct({
  ...UsageLimitRecoveryFields,
  /** Durable project-import provenance; ordinary chats never request imported history. */
  isProjectImport: Schema.optional(Schema.Boolean),
  claudeCacheReview: Schema.optional(Schema.NullOr(PendingClaudeCacheReview)),
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  envMode: Schema.optional(ThreadEnvironmentMode).pipe(Schema.withDecodingDefault(() => "local")),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  parentThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  creationSource: Schema.optional(Schema.NullOr(ThreadCreationSource)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  sourceThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  sourceTurnId: Schema.optional(Schema.NullOr(TurnId)).pipe(Schema.withDecodingDefault(() => null)),
  gatewayOperationId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  gatewayOperationIndex: Schema.optional(Schema.NullOr(NonNegativeInt)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentNickname: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentRole: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  forkSourceThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  forkSourceMessageId: Schema.optional(Schema.NullOr(MessageId)),
  sidechatSourceThreadId: SidechatSourceThreadId,
  sidechatContext: SidechatContextField,
  sidechatLastActivityAt: SidechatLifecycleTimestamp,
  sidechatExpiredAt: SidechatLifecycleTimestamp,
  lastKnownPr: Schema.optional(Schema.NullOr(OrchestrationThreadPullRequest)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  /** Every PR linked to the thread; `lastKnownPr` is the current one derived from this list. */
  pullRequests: Schema.optional(Schema.Array(OrchestrationThreadPullRequestLink)).pipe(
    Schema.withDecodingDefault(() => []),
  ),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  latestUserMessageAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  latestHumanMessageAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  hasPendingApprovals: Schema.optional(Schema.Boolean),
  hasPendingUserInput: Schema.optional(Schema.Boolean),
  hasActionableProposedPlan: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  settledAt: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  snoozeReminderAt: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  handoff: Schema.NullOr(ThreadHandoff).pipe(Schema.withDecodingDefault(() => null)),
  goal: Schema.optional(ThreadGoal),
  ...ThreadGoalTimingFields,
  session: Schema.NullOr(OrchestrationSession),
  /**
   * Server-authoritative count of background tasks still outstanding anywhere
   * in the thread while its session can finish them (session present and not
   * stopped/errored); 0 otherwise. Absent from older servers.
   */
  pendingBackgroundTaskCount: Schema.optional(NonNegativeInt),
  /**
   * Plain-text start of the thread's newest finished assistant message that has text, for list
   * rows: Markdown and code-fence markup removed (code kept as text), whitespace and newlines
   * collapsed to single spaces, trimmed, at most `THREAD_LATEST_REPLY_PREVIEW_MAX_LENGTH` UTF-16
   * code units ending in "…" when cut on a grapheme boundary. Server-derived; absent when the
   * thread has no such message, when it is archived, and from older servers. Changes when an
   * assistant message finishes, never per streamed delta.
   */
  latestReplyPreview: Schema.optional(Schema.String),
});
export type OrchestrationThreadShell = typeof OrchestrationThreadShell.Type;

export const OrchestrationReadModel = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  spaces: Schema.Array(OrchestrationSpace),
  projects: Schema.Array(OrchestrationProject),
  threads: Schema.Array(OrchestrationThread),
  updatedAt: IsoDateTime,
});
export type OrchestrationReadModel = typeof OrchestrationReadModel.Type;

export const OrchestrationShellSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  requiresEmptyProjectShellRepair: Schema.optional(Schema.Boolean),
  emptyThreadShellVerified: Schema.optional(Schema.Boolean),
  spaces: Schema.Array(OrchestrationSpaceShell),
  projects: Schema.Array(OrchestrationProjectShell),
  threads: Schema.Array(OrchestrationThreadShell),
  updatedAt: IsoDateTime,
});
export type OrchestrationShellSnapshot = typeof OrchestrationShellSnapshot.Type;

export const OrchestrationShellStreamEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("space-upserted"),
    sequence: NonNegativeInt,
    space: OrchestrationSpaceShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("space-removed"),
    sequence: NonNegativeInt,
    spaceId: SpaceId,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({
    kind: Schema.Literal("space-order-updated"),
    sequence: NonNegativeInt,
    orderedSpaceIds: Schema.Array(SpaceId),
  }),
  Schema.Struct({
    kind: Schema.Literal("project-upserted"),
    sequence: NonNegativeInt,
    project: OrchestrationProjectShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("project-removed"),
    sequence: NonNegativeInt,
    projectId: ProjectId,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-upserted"),
    sequence: NonNegativeInt,
    thread: OrchestrationThreadShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-removed"),
    sequence: NonNegativeInt,
    threadId: ThreadId,
  }),
]);
export type OrchestrationShellStreamEvent = typeof OrchestrationShellStreamEvent.Type;

export const OrchestrationShellStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: OrchestrationShellSnapshot,
  }),
  OrchestrationShellStreamEvent,
]);
export type OrchestrationShellStreamItem = typeof OrchestrationShellStreamItem.Type;

export const SpaceCreateCommand = Schema.Struct({
  type: Schema.Literal("space.create"),
  commandId: CommandId,
  spaceId: SpaceId,
  name: SpaceName,
  icon: SpaceIconName,
  createdAt: IsoDateTime,
});

export const SpaceMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("space.meta.update"),
  commandId: CommandId,
  spaceId: SpaceId,
  name: Schema.optional(SpaceName),
  icon: Schema.optional(SpaceIconName),
});

export const SpaceReorderCommand = Schema.Struct({
  type: Schema.Literal("space.reorder"),
  commandId: CommandId,
  spaceId: SpaceId,
  orderedSpaceIds: Schema.Array(SpaceId).check(Schema.isMaxLength(SPACES_MAX_COUNT)),
});

export const SpaceDeleteCommand = Schema.Struct({
  type: Schema.Literal("space.delete"),
  commandId: CommandId,
  spaceId: SpaceId,
});

/**
 * Bulk assignment into one target space, applied atomically in a single transaction.
 * Moving projects out to Void stays per-project via `project.meta.update` — the only
 * bulk surface in the app files projects *into* a space.
 */
export const SpaceProjectsAssignCommand = Schema.Struct({
  type: Schema.Literal("space.projects.assign"),
  commandId: CommandId,
  spaceId: SpaceId,
  projectIds: Schema.Array(ProjectId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(SPACE_PROJECTS_ASSIGN_MAX_COUNT),
  ),
});

export const ProjectCreateCommand = Schema.Struct({
  type: Schema.Literal("project.create"),
  commandId: CommandId,
  projectId: ProjectId,
  kind: Schema.optional(ProjectKind).pipe(Schema.withDecodingDefault(() => "project")),
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  /** Importing into an existing folder must preserve even an empty project shell. */
  preserveExistingProject: Schema.optional(Schema.Boolean),
  createWorkspaceRootIfMissing: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  /**
   * Space the project is born into (usually the client's active space). Best-effort:
   * an unusable target (deleted space, non-ordinary kind) degrades to Void rather
   * than failing creation.
   */
  spaceId: Schema.optional(Schema.NullOr(SpaceId)),
  /**
   * Extra source folders for a multi-folder project; `workspaceRoot` stays the primary
   * folder. Only ordinary projects accept them, and each one must already exist.
   */
  additionalFolders: Schema.optional(ProjectAdditionalFolders),
  createdAt: IsoDateTime,
});

const ProjectMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("project.meta.update"),
  commandId: CommandId,
  projectId: ProjectId,
  kind: Schema.optional(ProjectKind),
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  createWorkspaceRootIfMissing: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  isPinned: Schema.optional(Schema.Boolean),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)),
  /**
   * Replaces the extra source folders of an ordinary project; `[]` makes it single-folder
   * again. Each folder must already exist; the primary stays `workspaceRoot`.
   */
  additionalFolders: Schema.optional(ProjectAdditionalFolders),
});

const ProjectDeleteCommand = Schema.Struct({
  type: Schema.Literal("project.delete"),
  commandId: CommandId,
  projectId: ProjectId,
});

const ThreadCreateCommand = Schema.Struct({
  type: Schema.Literal("thread.create"),
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  envMode: Schema.optional(ThreadEnvironmentMode).pipe(Schema.withDecodingDefault(() => "local")),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  parentThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  creationSource: Schema.optional(ThreadCreationSource),
  sourceThreadId: Schema.optional(ThreadId),
  sourceTurnId: Schema.optional(TurnId),
  gatewayOperationId: Schema.optional(TrimmedNonEmptyString),
  gatewayOperationIndex: Schema.optional(NonNegativeInt),
  subagentAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentNickname: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentRole: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  lastKnownPr: Schema.optional(Schema.NullOr(OrchestrationThreadPullRequest)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  /** Makes the thread a standalone sidechat (no source thread). */
  sidechatContext: Schema.optional(ThreadSidechatContext),
  createdAt: IsoDateTime,
});

export const ThreadHandoffImportedMessage = Schema.Struct({
  messageId: MessageId,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  // Who wrote an imported user message. "agent" marks a subagent's brief from
  // the agent that launched it, so it never counts as a human message.
  dispatchOrigin: Schema.optional(MessageDispatchOrigin),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ThreadHandoffImportedMessage = typeof ThreadHandoffImportedMessage.Type;

const ThreadHandoffCreateCommand = Schema.Struct({
  type: Schema.Literal("thread.handoff.create"),
  commandId: CommandId,
  threadId: ThreadId,
  sourceThreadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  envMode: Schema.optional(ThreadEnvironmentMode).pipe(Schema.withDecodingDefault(() => "local")),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  importedMessages: Schema.Array(ThreadHandoffImportedMessage),
  createdAt: IsoDateTime,
});

// Only the checked handoff receiver may create a thread with foreign provenance.
const ThreadRemoteHandoffCreateCommand = Schema.Struct({
  ...ThreadHandoffCreateCommand.fields,
  type: Schema.Literal("thread.remote-handoff.create"),
  sourceEnvironmentId: EnvironmentId,
  sourceProvider: PersistedProviderKind,
});

const ThreadForkCreateCommand = Schema.Struct({
  type: Schema.Literal("thread.fork.create"),
  commandId: CommandId,
  threadId: ThreadId,
  sourceThreadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  envMode: Schema.optional(ThreadEnvironmentMode).pipe(Schema.withDecodingDefault(() => "local")),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  sidechatSourceThreadId: SidechatSourceThreadId,
  /** Fork from a specific turn: the source message the imported transcript ends at. */
  throughMessageId: Schema.optional(MessageId),
  /** Side chats can copy the complete stored transcript without uploading it over RPC. */
  importedMessages: Schema.Union([
    Schema.Array(ThreadHandoffImportedMessage),
    Schema.Literal("source-thread"),
  ]),
  createdAt: IsoDateTime,
});

const ThreadDeleteCommand = Schema.Struct({
  type: Schema.Literal("thread.delete"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadArchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.archive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUnarchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.unarchive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("thread.meta.update"),
  commandId: CommandId,
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  /** Apply the title only while no newer durable title event exists. */
  expectedTitleSequence: Schema.optional(NonNegativeInt),
  modelSelection: Schema.optional(ModelSelection),
  /** A handoff may restore its source only while this target still owns the selection. */
  expectedModelSelection: Schema.optional(ModelSelection),
  envMode: Schema.optional(ThreadEnvironmentMode),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean),
  isPinned: Schema.optional(Schema.Boolean),
  // Desired settled state; the decider stamps the authoritative settledAt timestamp.
  isSettled: Schema.optional(Schema.Boolean),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** A matching due deadline authorizes the server to deliver the reminder. */
  expectedSnoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  parentThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  subagentAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  subagentNickname: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  subagentRole: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  handoff: Schema.optional(Schema.NullOr(ThreadHandoff)),
  lastKnownPr: Schema.optional(Schema.NullOr(OrchestrationThreadPullRequest)),
  pinnedMessages: Schema.optional(ThreadPinnedMessages),
  notes: Schema.optional(ThreadNotes),
  goal: Schema.optional(ThreadGoal),
  goalStartBehavior: Schema.optional(ThreadGoalStartBehavior),
  // Desired paused state; the decider stamps the authoritative goal timestamps.
  goalPaused: Schema.optional(Schema.Boolean),
  // Marks the active goal accomplished: the decider records a ThreadGoalAchievement
  // (with pause-adjusted elapsed time) and clears the goal in the same event.
  goalAchieved: Schema.optional(Schema.Boolean),
  expectedGoalAchievement: Schema.optional(
    Schema.Struct({ goal: ThreadGoal, turnId: TurnId, goalStartedAt: Schema.NullOr(IsoDateTime) }),
  ),
  // Applies `modelSelection` as a same-thread provider handoff: the server starts
  // the target session now and records the handoff (or reverts) in the timeline.
  providerHandoff: Schema.optional(Schema.Boolean),
  // With `providerHandoff`: the user agreed to stop the source runtime's
  // background tasks. Without it, live background tasks refuse the handoff.
  providerHandoffStopsBackgroundTasks: Schema.optional(Schema.Boolean),
});

/** Adds (or refreshes) an explicit PR link. Linking an already-linked PR is a no-op. */
const ThreadPullRequestLinkCommand = Schema.Struct({
  type: Schema.Literal("thread.pull-request.link"),
  commandId: CommandId,
  threadId: ThreadId,
  pullRequest: OrchestrationThreadPullRequest,
  /** Provenance only; clients that omit it link as `user`. */
  source: Schema.optional(OrchestrationThreadPullRequestExplicitLinkSource),
});

/** Removes a PR link and keeps a tombstone; the PR itself is not closed. */
const ThreadPullRequestUnlinkCommand = Schema.Struct({
  type: Schema.Literal("thread.pull-request.unlink"),
  commandId: CommandId,
  threadId: ThreadId,
  url: TrimmedNonEmptyString,
});

/**
 * Server-only PR observations. `discovered` replaces the branch-managed link (null clears it)
 * and never touches explicit links; `snapshots` refresh the stored state of PRs that are
 * already linked and never add new links.
 */
const ThreadPullRequestSyncCommand = Schema.Struct({
  type: Schema.Literal("thread.pull-request.sync"),
  commandId: CommandId,
  threadId: ThreadId,
  discovered: Schema.optional(Schema.NullOr(OrchestrationThreadPullRequest)),
  snapshots: Schema.optional(Schema.Array(OrchestrationThreadPullRequest)),
});

const ThreadPinnedMessageAddCommand = Schema.Struct({
  type: Schema.Literal("thread.pinned-message.add"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
});

const ThreadPinnedMessageRemoveCommand = Schema.Struct({
  type: Schema.Literal("thread.pinned-message.remove"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
});

const ThreadPinnedMessageDoneSetCommand = Schema.Struct({
  type: Schema.Literal("thread.pinned-message.done.set"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  done: Schema.Boolean,
});

const ThreadPinnedMessageLabelSetCommand = Schema.Struct({
  type: Schema.Literal("thread.pinned-message.label.set"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  label: Schema.NullOr(PinnedMessageLabel),
});

const ThreadRuntimeModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.runtime-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  createdAt: IsoDateTime,
});

const ThreadInteractionModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.interaction-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});

export const ComputerControlMode = Schema.Literals(["off", "request", "chat"]);
export type ComputerControlMode = typeof ComputerControlMode.Type;

export const TURN_RESUME_MAX_PROMPT_CHARS = 2_000;
const TurnResumePrompt = TrimmedNonEmptyString.check(
  Schema.isMaxLength(TURN_RESUME_MAX_PROMPT_CHARS),
);

const ThreadResumePreconditionSchema = Schema.Struct({
  /** Turn in flight when the chat was recorded; null while the provider was still connecting. */
  recordedTurnId: Schema.NullOr(TurnId),
  recordedAt: IsoDateTime,
});

export const ThreadTurnStartCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.start"),
  asyncUserInputResponse: Schema.optional(AsyncUserInputResponse),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
    attachments: ChatAttachmentList,
    skills: Schema.optional(Schema.Array(ProviderSkillReference)),
    mentions: Schema.optional(Schema.Array(ProviderMentionReference)),
  }).check(TurnMessageContentCheck),
  modelSelection: Schema.optional(ModelSelection),
  providerOptions: Schema.optional(ProviderStartOptions),
  enableComputerControl: Schema.optional(Schema.Boolean),
  computerControlMode: Schema.optional(ComputerControlMode),
  computerControlGeneration: Schema.optional(NonNegativeInt),
  reviewTarget: Schema.optional(ProviderReviewTarget),
  assistantDeliveryMode: Schema.optional(AssistantDeliveryMode),
  dispatchMode: Schema.optional(TurnDispatchMode).pipe(
    Schema.withDecodingDefault(() => DEFAULT_TURN_DISPATCH_MODE),
  ),
  // Set by the automation engine when it dispatches a turn. Clients cannot set it:
  // ClientThreadTurnStartCommand omits the field, so decoding strips any spoofed value.
  dispatchOrigin: Schema.optional(MessageDispatchOrigin),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(() => DEFAULT_RUNTIME_MODE)),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  // Server-only (quit resume): accept the turn only while the thread is not archived,
  // has nothing in flight, and no turn finished on its own since the record was
  // taken (the recorded turn itself, or any later one). Clients cannot set it:
  // ClientThreadTurnStartCommand omits the field, so decoding strips a spoofed value.
  resumePrecondition: Schema.optional(ThreadResumePreconditionSchema),
  // Server-only conditional dispatch for a completed wave of delegated work.
  gatewayCompletionPrecondition: Schema.optional(
    Schema.Struct({
      sourceTurnId: TurnId,
      provider: ProviderKind,
      instanceId: Schema.optional(ProviderInstanceId),
      runtimeMode: RuntimeMode,
      latestUserMessageAt: Schema.NullOr(IsoDateTime),
    }),
  ),
  createdAt: IsoDateTime,
});

/**
 * Continues the thread's interrupted work without adding a chat message: the
 * newest request is delivered again when it never reached the provider,
 * otherwise an interrupted or failed latest turn continues from the
 * conversation.
 */
const ThreadTurnResumeCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.resume"),
  commandId: CommandId,
  threadId: ThreadId,
  computerControlGeneration: Schema.optional(NonNegativeInt),
  // Server-only (quit resume), stripped from clients by ClientThreadTurnResumeCommand:
  // the same atomic re-check `thread.turn.start` applies, and the recorded prompt.
  resumePrecondition: Schema.optional(ThreadResumePreconditionSchema),
  continuationPrompt: Schema.optional(TurnResumePrompt),
  createdAt: IsoDateTime,
});

const ClientThreadTurnResumeCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.resume"),
  commandId: CommandId,
  threadId: ThreadId,
  /**
   * The resuming person's current computer-control generation: their consent
   * to restore the computer access a resent message asked for. Without it (a
   * remote device, an automatic resume) the resend runs without computer access.
   */
  computerControlGeneration: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});

const ClientThreadTurnStartCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.start"),
  asyncUserInputResponse: Schema.optional(AsyncUserInputResponse),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
    attachments: UploadChatAttachmentList,
    skills: Schema.optional(Schema.Array(ProviderSkillReference)),
    mentions: Schema.optional(Schema.Array(ProviderMentionReference)),
  }).check(TurnMessageContentCheck),
  modelSelection: Schema.optional(ModelSelection),
  providerOptions: Schema.optional(ProviderStartOptions),
  enableComputerControl: Schema.optional(Schema.Boolean),
  computerControlMode: Schema.optional(ComputerControlMode),
  computerControlGeneration: Schema.optional(NonNegativeInt),
  reviewTarget: Schema.optional(ProviderReviewTarget),
  assistantDeliveryMode: Schema.optional(AssistantDeliveryMode),
  dispatchMode: Schema.optional(TurnDispatchMode).pipe(
    Schema.withDecodingDefault(() => DEFAULT_TURN_DISPATCH_MODE),
  ),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

const ThreadClaudeCacheRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.claude-cache.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  reviewId: TrimmedNonEmptyString,
  decision: Schema.Literals(["continue", "compact", "cancel"]),
  createdAt: IsoDateTime,
});

const ThreadClaudeCacheSetCommand = Schema.Struct({
  type: Schema.Literal("thread.claude-cache.set"),
  commandId: CommandId,
  threadId: ThreadId,
  review: Schema.NullOr(PendingClaudeCacheReview),
  expectedReviewId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  hold: Schema.optional(
    Schema.Struct({ sourceEventSequence: PositiveInt, session: OrchestrationSession }),
  ),
  createdAt: IsoDateTime,
});

const ThreadClaudeCacheCompactedCommand = Schema.Struct({
  type: Schema.Literal("thread.claude-cache.compacted"),
  commandId: CommandId,
  threadId: ThreadId,
  reviewId: TrimmedNonEmptyString,
  turnId: TurnId,
  createdAt: IsoDateTime,
});

const TurnInterruptRequestedBy = Schema.Literals(["user", "agent", "system"]);

const ThreadTurnInterruptCommand = Schema.Struct({
  usageLimitRecoveryId: Schema.optional(TrimmedNonEmptyString),
  type: Schema.Literal("thread.turn.interrupt"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  // Explicit intent provenance. Historical/automatic requests may omit it.
  requestedBy: Schema.optional(TurnInterruptRequestedBy),
  createdAt: IsoDateTime,
});

const ThreadTaskStopCommand = Schema.Struct({
  type: Schema.Literal("thread.task.stop"),
  commandId: CommandId,
  threadId: ThreadId,
  taskId: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

const ThreadTaskBackgroundCommand = Schema.Struct({
  type: Schema.Literal("thread.task.background"),
  commandId: CommandId,
  threadId: ThreadId,
  toolUseId: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

const ThreadDispatchQueuedTurnCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.dispatch-queued"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  initialGoalStartedAt: Schema.optional(IsoDateTime),
  modelSelection: Schema.optional(ModelSelection),
  providerOptions: Schema.optional(ProviderStartOptions),
  enableComputerControl: Schema.optional(Schema.Boolean),
  computerControlMode: Schema.optional(ComputerControlMode),
  computerControlGeneration: Schema.optional(NonNegativeInt),
  reviewTarget: Schema.optional(ProviderReviewTarget),
  assistantDeliveryMode: Schema.optional(AssistantDeliveryMode),
  dispatchMode: Schema.optional(TurnDispatchMode).pipe(
    Schema.withDecodingDefault(() => DEFAULT_TURN_DISPATCH_MODE),
  ),
  dispatchOrigin: Schema.optional(MessageDispatchOrigin),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(() => DEFAULT_RUNTIME_MODE)),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

const ThreadApprovalRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.approval.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  lifecycleGeneration: Schema.optional(TrimmedNonEmptyString),
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

const ThreadUserInputRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.user-input.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  lifecycleGeneration: Schema.optional(TrimmedNonEmptyString),
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

const ThreadCheckpointRevertCommand = Schema.Struct({
  type: Schema.Literal("thread.checkpoint.revert"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  scope: Schema.optional(Schema.Literals(["thread", "files"])),
  createdAt: IsoDateTime,
});

const ThreadConversationRollbackCommand = Schema.Struct({
  type: Schema.Literal("thread.conversation.rollback"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  numTurns: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadMessageEditAndResendCommand = Schema.Struct({
  type: Schema.Literal("thread.message.edit-and-resend"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  modelSelection: Schema.optional(ModelSelection),
  providerOptions: Schema.optional(ProviderStartOptions),
  enableComputerControl: Schema.optional(Schema.Boolean),
  computerControlMode: Schema.optional(ComputerControlMode),
  computerControlGeneration: Schema.optional(NonNegativeInt),
  assistantDeliveryMode: Schema.optional(AssistantDeliveryMode),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});

const ThreadSessionStopCommand = Schema.Struct({
  type: Schema.Literal("thread.session.stop"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

const ThreadActivityAppendCommand = Schema.Struct({
  requireUnarchived: Schema.optional(Schema.Boolean),
  type: Schema.Literal("thread.activity.append"),
  commandId: CommandId,
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
  createdAt: IsoDateTime,
});

const DispatchableClientOrchestrationCommand = Schema.Union([
  SpaceCreateCommand,
  SpaceMetaUpdateCommand,
  SpaceReorderCommand,
  SpaceDeleteCommand,
  SpaceProjectsAssignCommand,
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadHandoffCreateCommand,
  ThreadForkCreateCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadMetaUpdateCommand,
  ThreadPullRequestLinkCommand,
  ThreadPullRequestUnlinkCommand,
  ThreadPinnedMessageAddCommand,
  ThreadPinnedMessageRemoveCommand,
  ThreadPinnedMessageDoneSetCommand,
  ThreadPinnedMessageLabelSetCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ThreadTurnStartCommand,
  ThreadTurnResumeCommand,
  ThreadClaudeCacheRespondCommand,
  ThreadTurnInterruptCommand,
  ThreadTaskStopCommand,
  ThreadTaskBackgroundCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadMessageEditAndResendCommand,
  ThreadActivityAppendCommand,
  ThreadSessionStopCommand,
]);
export type DispatchableClientOrchestrationCommand =
  typeof DispatchableClientOrchestrationCommand.Type;

export const ClientOrchestrationCommand = Schema.Union([
  SpaceCreateCommand,
  SpaceMetaUpdateCommand,
  SpaceReorderCommand,
  SpaceDeleteCommand,
  SpaceProjectsAssignCommand,
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadHandoffCreateCommand,
  ThreadForkCreateCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadMetaUpdateCommand,
  ThreadPullRequestLinkCommand,
  ThreadPullRequestUnlinkCommand,
  ThreadPinnedMessageAddCommand,
  ThreadPinnedMessageRemoveCommand,
  ThreadPinnedMessageDoneSetCommand,
  ThreadPinnedMessageLabelSetCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ClientThreadTurnStartCommand,
  ClientThreadTurnResumeCommand,
  ThreadClaudeCacheRespondCommand,
  ThreadTurnInterruptCommand,
  ThreadTaskStopCommand,
  ThreadTaskBackgroundCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadMessageEditAndResendCommand,
  ThreadActivityAppendCommand,
  ThreadSessionStopCommand,
]);
export type ClientOrchestrationCommand = typeof ClientOrchestrationCommand.Type;

const ThreadSessionSetCommand = Schema.Struct({
  usageLimitRecovery: Schema.optional(UsageLimitRecovery),
  type: Schema.Literal("thread.session.set"),
  commandId: CommandId,
  threadId: ThreadId,
  session: OrchestrationSession,
  // Server-only identity of a starting resume that has no visible user message.
  pendingResumeMessageId: Schema.optional(MessageId),
  expectedSessionStatus: Schema.optional(OrchestrationSessionStatus),
  expectedSessionUpdatedAt: Schema.optional(IsoDateTime),
  createdAt: IsoDateTime,
});

const ThreadGoalContinueCommand = Schema.Struct({
  type: Schema.Literal("thread.goal.continue"),
  commandId: CommandId,
  threadId: ThreadId,
  goalStartedAt: Schema.NullOr(IsoDateTime),
  trigger: ThreadGoalContinuationTrigger,
  sourceTurnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadMessagesImportCommand = Schema.Struct({
  type: Schema.Literal("thread.messages.import"),
  commandId: CommandId,
  threadId: ThreadId,
  messages: Schema.Array(ThreadHandoffImportedMessage),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantDeltaCommand = Schema.Struct({
  type: Schema.Literal("thread.message.assistant.delta"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  delta: Schema.String,
  // Internal late-finalization snapshots; the decider requires an already settled assistant row.
  attachments: Schema.optional(
    Schema.Array(ChatImageAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
  turnId: Schema.optional(TurnId),
  // Present only when this delta starts a NEW text segment: a row-making
  // provider event (tool call, warning, ...) intervened since the previous
  // assistant delta. Positions the segment in the merged timeline.
  segmentStartedAt: Schema.optional(IsoDateTime),
  segmentSequence: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantCompleteCommand = Schema.Struct({
  attachments: Schema.optional(
    Schema.Array(ChatImageAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
  asyncQuestions: Schema.optional(AsyncUserInputQuestions),
  type: Schema.Literal("thread.message.assistant.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadMessageUserBindTurnCommand = Schema.Struct({
  type: Schema.Literal("thread.message.user.bind-turn"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  turnId: TurnId,
  createdAt: IsoDateTime,
});

const ThreadMessageUserSetTurnBoundaryCommand = Schema.Struct({
  type: Schema.Literal("thread.message.user.set-turn-boundary"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  startsNewTurn: Schema.Boolean,
  createdAt: IsoDateTime,
});

const ThreadProposedPlanUpsertCommand = Schema.Struct({
  type: Schema.Literal("thread.proposed-plan.upsert"),
  commandId: CommandId,
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
  createdAt: IsoDateTime,
});

const ThreadTurnDiffCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.diff.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: TurnId,
  completedAt: IsoDateTime,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.optional(MessageId),
  checkpointTurnCount: NonNegativeInt,
  providerTurnSucceeded: Schema.optional(Schema.Literal(true)),
  providerTurnFailed: Schema.optional(Schema.Literal(true)),
  preserveLatestTurn: Schema.optional(Schema.Boolean),
  checkpointRevertTurnCount: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});

const ThreadRevertCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.revert.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadConversationRollbackCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.conversation.rollback.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  numTurns: NonNegativeInt,
  removedTurnIds: Schema.optional(Schema.Array(TurnId)),
  skipAttachmentPrune: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
});

const ThreadSidechatActivityRecordCommand = Schema.Struct({
  type: Schema.Literal("thread.sidechat.activity.record"),
  commandId: CommandId,
  threadId: ThreadId,
  activityAt: IsoDateTime,
});

const ThreadSidechatExpireCommand = Schema.Struct({
  type: Schema.Literal("thread.sidechat.expire"),
  commandId: CommandId,
  threadId: ThreadId,
  expectedLastActivityAt: IsoDateTime,
  expiredAt: IsoDateTime,
});

const ThreadUsageLimitAdmitCommand = Schema.Struct({
  recoveryId: Schema.optional(TrimmedNonEmptyString),
  type: Schema.Literal("thread.usage-limit.admit"),
  commandId: CommandId,
  threadId: ThreadId,
  admissionSequence: NonNegativeInt,
  policyEpoch: NonNegativeInt,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitSourceCommand = Schema.Struct({
  expectedBindingKey: Schema.optional(Schema.String),
  type: Schema.Literal("thread.usage-limit.source"),
  commandId: CommandId,
  threadId: ThreadId,
  source: UsageLimitRecoverySource,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitScheduleCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.schedule"),
  commandId: CommandId,
  threadId: ThreadId,
  recovery: UsageLimitRecovery,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitResumeCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.resume"),
  commandId: CommandId,
  threadId: ThreadId,
  recoveryId: TrimmedNonEmptyString,
  policyEpoch: NonNegativeInt,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitDeferCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.defer"),
  commandId: CommandId,
  threadId: ThreadId,
  recoveryId: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitStartedCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.started"),
  commandId: CommandId,
  threadId: ThreadId,
  recoveryId: TrimmedNonEmptyString,
  turnId: TurnId,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitFinishCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.finish"),
  commandId: CommandId,
  threadId: ThreadId,
  recoveryId: TrimmedNonEmptyString,
  turnId: TurnId,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitCancelTurnCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.cancel-turn"),
  commandId: CommandId,
  threadId: ThreadId,
  recoveryId: TrimmedNonEmptyString,
  sourceTurnId: TurnId,
  turnId: TurnId,
  createdAt: IsoDateTime,
});
const ThreadUsageLimitCancelCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.cancel"),
  commandId: CommandId,
  threadId: ThreadId,
  recoveryId: Schema.optional(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});

const InternalOrchestrationCommand = Schema.Union([
  ThreadRemoteHandoffCreateCommand,
  ThreadUsageLimitAdmitCommand,
  ThreadUsageLimitSourceCommand,
  ThreadUsageLimitScheduleCommand,
  ThreadUsageLimitDeferCommand,
  ThreadUsageLimitStartedCommand,
  ThreadUsageLimitFinishCommand,
  ThreadUsageLimitResumeCommand,
  ThreadUsageLimitCancelCommand,
  ThreadUsageLimitCancelTurnCommand,
  ThreadClaudeCacheCompactedCommand,
  ThreadClaudeCacheSetCommand,
  ThreadSessionSetCommand,
  ThreadGoalContinueCommand,
  ThreadMessagesImportCommand,
  ThreadMessageAssistantDeltaCommand,
  ThreadMessageAssistantCompleteCommand,
  ThreadMessageUserBindTurnCommand,
  ThreadMessageUserSetTurnBoundaryCommand,
  ThreadProposedPlanUpsertCommand,
  ThreadTurnDiffCompleteCommand,
  ThreadActivityAppendCommand,
  ThreadRevertCompleteCommand,
  ThreadConversationRollbackCommand,
  ThreadConversationRollbackCompleteCommand,
  ThreadDispatchQueuedTurnCommand,
  ThreadSidechatActivityRecordCommand,
  ThreadSidechatExpireCommand,
  ThreadPullRequestSyncCommand,
]);
export type InternalOrchestrationCommand = typeof InternalOrchestrationCommand.Type;

export const OrchestrationCommand = Schema.Union([
  DispatchableClientOrchestrationCommand,
  InternalOrchestrationCommand,
]);
export type OrchestrationCommand = typeof OrchestrationCommand.Type;

export const OrchestrationEventType = Schema.Literals([
  "space.created",
  "space.meta-updated",
  "space.order-updated",
  "space.deleted",
  "project.created",
  "project.meta-updated",
  "project.deleted",
  "thread.created",
  "thread.deleted",
  // Legacy desktop installs can still contain these rows in orchestration_events.
  "thread.archived",
  "thread.unarchived",
  "thread.meta-updated",
  "thread.pinned-message-added",
  "thread.pinned-message-removed",
  "thread.pinned-message-done-set",
  "thread.pinned-message-label-set",
  "thread.runtime-mode-set",
  "thread.interaction-mode-set",
  "thread.message-sent",
  "thread.async-user-input-answered",
  "thread.turn-queued",
  "thread.turn-start-requested",
  "thread.claude-cache-set",
  "thread.claude-cache-response-requested",
  "thread.goal-continuation-requested",
  "thread.turn-interrupt-requested",
  "thread.task-stop-requested",
  "thread.task-background-requested",
  "thread.approval-response-requested",
  "thread.user-input-response-requested",
  "thread.checkpoint-revert-requested",
  "thread.reverted",
  "thread.conversation-rollback-requested",
  "thread.conversation-rolled-back",
  "thread.message-edit-resend-requested",
  "thread.session-stop-requested",
  "thread.session-set",
  "thread.proposed-plan-upserted",
  "thread.turn-diff-completed",
  "thread.activity-appended",
  "thread.sidechat-activity-recorded",
  "thread.sidechat-expired",
]);
export type OrchestrationEventType = typeof OrchestrationEventType.Type;

export const OrchestrationAggregateKind = Schema.Literals(["space", "project", "thread"]);
export type OrchestrationAggregateKind = typeof OrchestrationAggregateKind.Type;
export const OrchestrationActorKind = Schema.Literals(["client", "server", "provider"]);

export const SpaceCreatedPayload = Schema.Struct({
  spaceId: SpaceId,
  name: SpaceName,
  icon: SpaceIconName,
  sortOrder: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const SpaceMetaUpdatedPayload = Schema.Struct({
  spaceId: SpaceId,
  name: Schema.optional(SpaceName),
  icon: Schema.optional(SpaceIconName),
  updatedAt: IsoDateTime,
});

export const SpaceOrderUpdatedPayload = Schema.Struct({
  spaceId: SpaceId,
  orderedSpaceIds: Schema.Array(SpaceId).check(Schema.isMaxLength(SPACES_MAX_COUNT)),
  updatedAt: IsoDateTime,
});

export const SpaceDeletedPayload = Schema.Struct({
  spaceId: SpaceId,
  deletedAt: IsoDateTime,
});

export const ProjectCreatedPayload = Schema.Struct({
  projectId: ProjectId,
  kind: Schema.optional(ProjectKind).pipe(Schema.withDecodingDefault(() => "project")),
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  defaultModelSelection: Schema.NullOr(ModelSelection),
  scripts: Schema.Array(ProjectScript),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)).pipe(Schema.withDecodingDefault(() => null)),
  additionalFolders: ProjectAdditionalFoldersField,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ProjectMetaUpdatedPayload = Schema.Struct({
  projectId: ProjectId,
  kind: Schema.optional(ProjectKind),
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  isPinned: Schema.optional(Schema.Boolean),
  spaceId: Schema.optional(Schema.NullOr(SpaceId)),
  additionalFolders: Schema.optional(ProjectAdditionalFolders),
  updatedAt: IsoDateTime,
});

export const ProjectDeletedPayload = Schema.Struct({
  projectId: ProjectId,
  deletedAt: IsoDateTime,
});

export const ThreadCreatedPayload = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(() => DEFAULT_RUNTIME_MODE)),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  envMode: Schema.optional(ThreadEnvironmentMode).pipe(Schema.withDecodingDefault(() => "local")),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(() => false),
  ),
  isPinned: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  parentThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  creationSource: Schema.optional(Schema.NullOr(ThreadCreationSource)),
  sourceThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  sourceTurnId: Schema.optional(Schema.NullOr(TurnId)),
  gatewayOperationId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  gatewayOperationIndex: Schema.optional(Schema.NullOr(NonNegativeInt)),
  subagentAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentNickname: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  subagentRole: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  forkSourceThreadId: Schema.optional(Schema.NullOr(ThreadId)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  /**
   * Source message a fork was taken from ("Fork from this turn"). The provider
   * fork must not carry native history past it. Null/absent = whole thread.
   */
  forkSourceMessageId: Schema.optional(Schema.NullOr(MessageId)),
  sidechatSourceThreadId: SidechatSourceThreadId,
  sidechatContext: SidechatContextField,
  sidechatLastActivityAt: SidechatLifecycleTimestamp,
  sidechatExpiredAt: SidechatLifecycleTimestamp,
  lastKnownPr: Schema.optional(Schema.NullOr(OrchestrationThreadPullRequest)).pipe(
    Schema.withDecodingDefault(() => null),
  ),
  /** Absent on events written before PR links; replay derives them from `lastKnownPr`. */
  pullRequests: Schema.optional(Schema.Array(OrchestrationThreadPullRequestLink)),
  handoff: Schema.NullOr(ThreadHandoff).pipe(Schema.withDecodingDefault(() => null)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadDeletedPayload = Schema.Struct({
  threadId: ThreadId,
  deletedAt: IsoDateTime,
});

export const ThreadSidechatActivityRecordedPayload = Schema.Struct({
  threadId: ThreadId,
  lastActivityAt: IsoDateTime,
});

export const ThreadSidechatExpiredPayload = Schema.Struct({
  threadId: ThreadId,
  expectedLastActivityAt: IsoDateTime,
  expiredAt: IsoDateTime,
});

export const ThreadArchivedPayload = Schema.Struct({
  threadId: ThreadId,
  // Required for new events, optional for legacy events
  archivedAt: Schema.optional(IsoDateTime),
  updatedAt: Schema.optional(IsoDateTime),
});

export const ThreadUnarchivedPayload = Schema.Struct({
  threadId: ThreadId,
  // Legacy field - kept for backward compatibility with old events
  unarchivedAt: Schema.optional(IsoDateTime),
  // Required for new events
  updatedAt: Schema.optional(IsoDateTime),
});

export const ThreadProviderHandoff = Schema.Struct({
  sourceModelSelection: ModelSelection,
  stopBackgroundTasks: Schema.optional(Schema.Boolean),
});
export type ThreadProviderHandoff = typeof ThreadProviderHandoff.Type;

export const ThreadMetaUpdatedPayload = Schema.Struct({
  ...UsageLimitRecoveryFields,
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  envMode: Schema.optional(ThreadEnvironmentMode),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workingDirectory: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  associatedWorktreeRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  createBranchFlowCompleted: Schema.optional(Schema.Boolean),
  isPinned: Schema.optional(Schema.Boolean),
  settledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozeReminderAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  parentThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  subagentAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  subagentNickname: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  subagentRole: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  handoff: Schema.optional(Schema.NullOr(ThreadHandoff)),
  lastKnownPr: Schema.optional(Schema.NullOr(OrchestrationThreadPullRequest)),
  /**
   * The thread's full PR link list after this event. Written together with the derived
   * `lastKnownPr`; events written before links carry only `lastKnownPr`, which replay
   * interprets as the old single-slot replacement.
   */
  pullRequests: Schema.optional(Schema.Array(OrchestrationThreadPullRequestLink)),
  pinnedMessages: Schema.optional(ThreadPinnedMessages),
  notes: Schema.optional(ThreadNotes),
  goal: Schema.optional(ThreadGoal),
  goalStartBehavior: Schema.optional(ThreadGoalStartBehavior),
  goalStartedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  goalPausedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  goalAchievements: Schema.optional(ThreadGoalAchievements),
  providerHandoff: Schema.optional(ThreadProviderHandoff),
  updatedAt: IsoDateTime,
});

export const ThreadPinnedMessageAddedPayload = Schema.Struct({
  threadId: ThreadId,
  pin: PinnedMessage,
  updatedAt: IsoDateTime,
});

export const ThreadPinnedMessageRemovedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  updatedAt: IsoDateTime,
});

export const ThreadPinnedMessageDoneSetPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  done: Schema.Boolean,
  updatedAt: IsoDateTime,
});

export const ThreadPinnedMessageLabelSetPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  label: Schema.NullOr(PinnedMessageLabel),
  updatedAt: IsoDateTime,
});

export const ThreadRuntimeModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  updatedAt: IsoDateTime,
});

export const ThreadInteractionModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  previousInteractionMode: Schema.optional(ProviderInteractionMode),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  updatedAt: IsoDateTime,
});

export const ThreadMessageSentPayload = Schema.Struct({
  asyncUserInput: Schema.optional(AsyncUserInput),
  threadId: ThreadId,
  messageId: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  // Mirrors ThreadMessageAssistantDeltaCommand.segmentStartedAt: set on the
  // first delta of a new text segment (after a row-making event). The message
  // projection persists segment boundaries into the message's textSegments.
  segmentStartedAt: Schema.optional(IsoDateTime),
  segmentSequence: Schema.optional(NonNegativeInt),
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  skills: Schema.optional(Schema.Array(ProviderSkillReference)),
  mentions: Schema.optional(Schema.Array(ProviderMentionReference)),
  dispatchMode: Schema.optional(TurnDispatchMode),
  dispatchOrigin: Schema.optional(MessageDispatchOrigin),
  startsNewTurn: Schema.optional(Schema.Boolean),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  source: OrchestrationMessageSource.pipe(Schema.withDecodingDefault(() => "native")),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadAsyncUserInputAnsweredPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  response: AsyncUserInputResponse,
});

export const ThreadClaudeCacheSetPayload = Schema.Struct({
  threadId: ThreadId,
  review: Schema.NullOr(PendingClaudeCacheReview),
  updatedAt: IsoDateTime,
});
export const ThreadClaudeCacheResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  review: PendingClaudeCacheReview,
  decision: Schema.Literals(["continue", "compact", "cancel"]),
  createdAt: IsoDateTime,
});

export const ThreadTurnStartRequestedPayload = Schema.Struct({
  usageLimitRecovery: Schema.optional(UsageLimitRecovery),
  threadId: ThreadId,
  messageId: MessageId,
  // Server-owned pursuit identity for the visible first goal turn, retained by queue replay.
  initialGoalStartedAt: Schema.optional(IsoDateTime),
  modelSelection: Schema.optional(ModelSelection),
  providerOptions: Schema.optional(ProviderStartOptions),
  enableComputerControl: Schema.optional(Schema.Boolean),
  computerControlMode: Schema.optional(ComputerControlMode),
  computerControlGeneration: Schema.optional(NonNegativeInt),
  reviewTarget: Schema.optional(ProviderReviewTarget),
  assistantDeliveryMode: Schema.optional(AssistantDeliveryMode),
  dispatchMode: TurnDispatchMode.pipe(Schema.withDecodingDefault(() => DEFAULT_TURN_DISPATCH_MODE)),
  dispatchOrigin: Schema.optional(MessageDispatchOrigin),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(() => DEFAULT_RUNTIME_MODE)),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

export const ThreadTurnQueuedPayload = ThreadTurnStartRequestedPayload;

export const ThreadGoalContinuationRequestedPayload = Schema.Struct({
  usageLimitRecovery: Schema.optional(UsageLimitRecovery),
  threadId: ThreadId,
  goalStartedAt: Schema.NullOr(IsoDateTime),
  trigger: ThreadGoalContinuationTrigger,
  sourceTurnId: Schema.optional(TurnId),
  /** "manual-resume" only: provider input for the continuation; a default otherwise. */
  resumePrompt: Schema.optional(TurnResumePrompt),
  /** "manual-resume" only: consent to restore a resent message's computer access. */
  resumeComputerControlGeneration: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});

export const ThreadTurnInterruptRequestedPayload = Schema.Struct({
  usageLimitRecoveryCancelledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  usageLimitRecoveryCancelledTurnId: Schema.optional(Schema.NullOr(TurnId)),
  usageLimitRecoveryId: Schema.optional(TrimmedNonEmptyString),
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  requestedBy: Schema.optional(TurnInterruptRequestedBy),
  createdAt: IsoDateTime,
});

export const ThreadTaskStopRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  taskId: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

export const ThreadTaskBackgroundRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  toolUseId: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

export const ThreadApprovalResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  lifecycleGeneration: Schema.optional(TrimmedNonEmptyString),
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

const ThreadUserInputResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  lifecycleGeneration: Schema.optional(TrimmedNonEmptyString),
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

export const ThreadCheckpointRevertRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  scope: Schema.optional(Schema.Literals(["thread", "files"])).pipe(
    Schema.withDecodingDefault(() => "thread"),
  ),
  createdAt: IsoDateTime,
});

export const ThreadRevertedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
});

export const ThreadConversationRollbackRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  numTurns: NonNegativeInt,
  createdAt: IsoDateTime,
});

export const ThreadConversationRolledBackPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  numTurns: NonNegativeInt,
  removedTurnIds: Schema.optional(Schema.Array(TurnId)),
  skipAttachmentPrune: Schema.optional(Schema.Boolean),
});

export const ThreadMessageEditResendRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  rollbackTurnCount: Schema.optional(NonNegativeInt),
  removedTurnIds: Schema.optional(Schema.Array(TurnId)),
  modelSelection: Schema.optional(ModelSelection),
  providerOptions: Schema.optional(ProviderStartOptions),
  enableComputerControl: Schema.optional(Schema.Boolean),
  computerControlMode: Schema.optional(ComputerControlMode),
  computerControlGeneration: Schema.optional(NonNegativeInt),
  assistantDeliveryMode: Schema.optional(AssistantDeliveryMode),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});

export const ThreadSessionStopRequestedPayload = Schema.Struct({
  usageLimitRecoveryCancelledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  usageLimitRecoveryCancelledTurnId: Schema.optional(Schema.NullOr(TurnId)),
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

export const ThreadSessionSetPayload = Schema.Struct({
  threadId: ThreadId,
  session: OrchestrationSession,
  pendingResumeMessageId: Schema.optional(MessageId),
});

export const ThreadProposedPlanUpsertedPayload = Schema.Struct({
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
});

export const ThreadTurnDiffCompletedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
  /** Canonical capture of a successful provider turn whose Git baseline was unavailable. */
  providerTurnSucceeded: Schema.optional(Schema.Literal(true)),
  /** Canonical capture driven by a failed provider turn rather than a file diff error. */
  providerTurnFailed: Schema.optional(Schema.Literal(true)),
  preserveLatestTurn: Schema.optional(Schema.Boolean),
});

export const ThreadActivityAppendedPayload = Schema.Struct({
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
});

export const OrchestrationEventMetadata = Schema.Struct({
  checkpointRuntimeSequence: Schema.optional(NonNegativeInt),
  providerTurnId: Schema.optional(TrimmedNonEmptyString),
  providerItemId: Schema.optional(ProviderItemId),
  adapterKey: Schema.optional(TrimmedNonEmptyString),
  requestId: Schema.optional(ApprovalRequestId),
  ingestedAt: Schema.optional(IsoDateTime),
});
export type OrchestrationEventMetadata = typeof OrchestrationEventMetadata.Type;

const EventBaseFields = {
  sequence: NonNegativeInt,
  eventId: EventId,
  aggregateKind: OrchestrationAggregateKind,
  aggregateId: Schema.Union([SpaceId, ProjectId, ThreadId]),
  occurredAt: IsoDateTime,
  commandId: Schema.NullOr(CommandId),
  causationEventId: Schema.NullOr(EventId),
  correlationId: Schema.NullOr(CommandId),
  metadata: OrchestrationEventMetadata,
} as const;

export const OrchestrationEvent = Schema.Union([
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("space.created"),
    payload: SpaceCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("space.meta-updated"),
    payload: SpaceMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("space.order-updated"),
    payload: SpaceOrderUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("space.deleted"),
    payload: SpaceDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.created"),
    payload: ProjectCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.meta-updated"),
    payload: ProjectMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.deleted"),
    payload: ProjectDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.created"),
    payload: ThreadCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.deleted"),
    payload: ThreadDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.archived"),
    payload: ThreadArchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unarchived"),
    payload: ThreadUnarchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.meta-updated"),
    payload: ThreadMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pinned-message-added"),
    payload: ThreadPinnedMessageAddedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pinned-message-removed"),
    payload: ThreadPinnedMessageRemovedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pinned-message-done-set"),
    payload: ThreadPinnedMessageDoneSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pinned-message-label-set"),
    payload: ThreadPinnedMessageLabelSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.runtime-mode-set"),
    payload: ThreadRuntimeModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.interaction-mode-set"),
    payload: ThreadInteractionModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.message-sent"),
    payload: ThreadMessageSentPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.async-user-input-answered"),
    payload: ThreadAsyncUserInputAnsweredPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.claude-cache-set"),
    payload: ThreadClaudeCacheSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.claude-cache-response-requested"),
    payload: ThreadClaudeCacheResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-queued"),
    payload: ThreadTurnQueuedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-start-requested"),
    payload: ThreadTurnStartRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.goal-continuation-requested"),
    payload: ThreadGoalContinuationRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-interrupt-requested"),
    payload: ThreadTurnInterruptRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.task-stop-requested"),
    payload: ThreadTaskStopRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.task-background-requested"),
    payload: ThreadTaskBackgroundRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.approval-response-requested"),
    payload: ThreadApprovalResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.user-input-response-requested"),
    payload: ThreadUserInputResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.checkpoint-revert-requested"),
    payload: ThreadCheckpointRevertRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.reverted"),
    payload: ThreadRevertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.conversation-rollback-requested"),
    payload: ThreadConversationRollbackRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.conversation-rolled-back"),
    payload: ThreadConversationRolledBackPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.message-edit-resend-requested"),
    payload: ThreadMessageEditResendRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-stop-requested"),
    payload: ThreadSessionStopRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-set"),
    payload: ThreadSessionSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.proposed-plan-upserted"),
    payload: ThreadProposedPlanUpsertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-diff-completed"),
    payload: ThreadTurnDiffCompletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.activity-appended"),
    payload: ThreadActivityAppendedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.sidechat-activity-recorded"),
    payload: ThreadSidechatActivityRecordedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.sidechat-expired"),
    payload: ThreadSidechatExpiredPayload,
  }),
]);
export type OrchestrationEvent = typeof OrchestrationEvent.Type;

export const OrchestrationThreadDetailSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  thread: OrchestrationThread,
  /** Latest projected rollback/revert; lets recovery discard removed local messages. */
  historyRevisionSequence: Schema.optional(NonNegativeInt),
});
export type OrchestrationThreadDetailSnapshot = typeof OrchestrationThreadDetailSnapshot.Type;

// The whole cursor-resume gap in one item, sent only when the subscriber
// opted in with `batchReplay`. Clients apply it as one store update, so a
// stale cached turn jumps straight to its current state instead of
// rendering every intermediate step of the catch-up. The named interface
// keeps declaration emit from inlining the event union into the RPC groups,
// which otherwise exceeds the compiler's serialization limit (TS7056).
export interface OrchestrationThreadReplayItemSchema extends Schema.Struct<{
  readonly kind: Schema.Literal<"replay">;
  readonly events: Schema.$Array<typeof OrchestrationEvent>;
}> {}
export const OrchestrationThreadReplayItem: OrchestrationThreadReplayItemSchema = Schema.Struct({
  kind: Schema.Literal("replay"),
  events: Schema.Array(OrchestrationEvent),
});
export type OrchestrationThreadReplayItem = typeof OrchestrationThreadReplayItem.Type;

export const OrchestrationThreadStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: OrchestrationThreadDetailSnapshot,
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    event: OrchestrationEvent,
  }),
  OrchestrationThreadReplayItem,
]);
export type OrchestrationThreadStreamItem = typeof OrchestrationThreadStreamItem.Type;

export const OrchestrationCommandReceiptStatus = Schema.Literals(["accepted", "rejected"]);
export type OrchestrationCommandReceiptStatus = typeof OrchestrationCommandReceiptStatus.Type;

export const TurnCountRange = Schema.Struct({
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
}).check(
  Schema.makeFilter(
    (input) =>
      input.fromTurnCount <= input.toTurnCount ||
      new SchemaIssue.InvalidValue(Option.some(input.fromTurnCount), {
        message: "fromTurnCount must be less than or equal to toTurnCount",
      }),
    { identifier: "OrchestrationTurnDiffRange" },
  ),
);

export const ThreadTurnDiff = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    diff: Schema.String,
  }),
  { unsafePreserveChecks: true },
);

export const ProviderSessionRuntimeStatus = Schema.Literals([
  "starting",
  "running",
  "stopped",
  "error",
]);
export type ProviderSessionRuntimeStatus = typeof ProviderSessionRuntimeStatus.Type;

const ProjectionThreadTurnStatus = Schema.Literals([
  "running",
  "completed",
  "interrupted",
  "error",
]);
export type ProjectionThreadTurnStatus = typeof ProjectionThreadTurnStatus.Type;

const ProjectionCheckpointRow = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type ProjectionCheckpointRow = typeof ProjectionCheckpointRow.Type;

export const DispatchResult = Schema.Struct({
  sequence: NonNegativeInt,
});
export type DispatchResult = typeof DispatchResult.Type;

// Resolves a lost turn-start acknowledgement without starting a new turn. If
// the command was never accepted, the server durably rejects late arrivals.
export const OrchestrationSettleTurnDispatchInput = Schema.Struct({
  command: ClientThreadTurnStartCommand,
});
export const OrchestrationSettleTurnDispatchResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("accepted"), sequence: NonNegativeInt }),
  Schema.Struct({ status: Schema.Literal("rejected"), message: Schema.String }),
]);
export type OrchestrationSettleTurnDispatchResult =
  typeof OrchestrationSettleTurnDispatchResult.Type;

export const OrchestrationGetSnapshotInput = Schema.Struct({});
export type OrchestrationGetSnapshotInput = typeof OrchestrationGetSnapshotInput.Type;
const OrchestrationGetSnapshotResult = OrchestrationReadModel;
export type OrchestrationGetSnapshotResult = typeof OrchestrationGetSnapshotResult.Type;

export const OrchestrationGetShellSnapshotInput = Schema.Struct({});
export type OrchestrationGetShellSnapshotInput = typeof OrchestrationGetShellSnapshotInput.Type;
const OrchestrationGetShellSnapshotResult = OrchestrationShellSnapshot;
export type OrchestrationGetShellSnapshotResult = typeof OrchestrationGetShellSnapshotResult.Type;

export const OrchestrationRepairStateInput = Schema.Struct({});
export type OrchestrationRepairStateInput = typeof OrchestrationRepairStateInput.Type;
const OrchestrationRepairStateResult = OrchestrationReadModel;
export type OrchestrationRepairStateResult = typeof OrchestrationRepairStateResult.Type;

export const OrchestrationGetTurnDiffInput = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    ignoreWhitespace: Schema.optional(Schema.Boolean),
  }),
  { unsafePreserveChecks: true },
);
export type OrchestrationGetTurnDiffInput = typeof OrchestrationGetTurnDiffInput.Type;

export const OrchestrationGetTurnDiffResult = ThreadTurnDiff;
export type OrchestrationGetTurnDiffResult = typeof OrchestrationGetTurnDiffResult.Type;

export const OrchestrationGetFullThreadDiffInput = Schema.Struct({
  threadId: ThreadId,
  toTurnCount: NonNegativeInt,
  ignoreWhitespace: Schema.optional(Schema.Boolean),
});
export type OrchestrationGetFullThreadDiffInput = typeof OrchestrationGetFullThreadDiffInput.Type;

export const OrchestrationGetFullThreadDiffResult = ThreadTurnDiff;
export type OrchestrationGetFullThreadDiffResult = typeof OrchestrationGetFullThreadDiffResult.Type;

export const OrchestrationReplayEventsInput = Schema.Struct({
  fromSequenceExclusive: NonNegativeInt,
  threadId: Schema.optional(ThreadId),
});
export type OrchestrationReplayEventsInput = typeof OrchestrationReplayEventsInput.Type;

const OrchestrationReplayEventsResult = Schema.Array(OrchestrationEvent);
export type OrchestrationReplayEventsResult = typeof OrchestrationReplayEventsResult.Type;

export const ProviderDeliveryReconciliationOutcome = Schema.Literals([
  "accepted",
  "safe_retry",
  "abandon",
]);
export type ProviderDeliveryReconciliationOutcome =
  typeof ProviderDeliveryReconciliationOutcome.Type;

export const ProviderDeliveryBlockingEvidence = Schema.Struct({
  consumerName: Schema.String,
  eventSequence: NonNegativeInt,
  eventId: EventId,
  eventType: Schema.String,
  occurredAt: IsoDateTime,
  threadId: ThreadId,
  state: Schema.Literals(["dead", "uncertain"]),
  attemptCount: NonNegativeInt,
  lastError: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
  lastReconciliationOutcome: Schema.NullOr(ProviderDeliveryReconciliationOutcome),
  lastReconciledAt: Schema.NullOr(IsoDateTime),
  lastReconciledBy: Schema.NullOr(Schema.String),
  lastReconciliationNote: Schema.NullOr(Schema.String),
});
export type ProviderDeliveryBlockingEvidence = typeof ProviderDeliveryBlockingEvidence.Type;

export const OrchestrationListProviderDeliveryBlockersInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  limit: Schema.optional(PositiveInt),
});
export type OrchestrationListProviderDeliveryBlockersInput =
  typeof OrchestrationListProviderDeliveryBlockersInput.Type;

export const OrchestrationListProviderDeliveryBlockersResult = Schema.Array(
  ProviderDeliveryBlockingEvidence,
);
export type OrchestrationListProviderDeliveryBlockersResult =
  typeof OrchestrationListProviderDeliveryBlockersResult.Type;

export const OrchestrationReconcileProviderDeliveryInput = Schema.Struct({
  eventSequence: NonNegativeInt,
  threadId: ThreadId,
  expectedState: Schema.Literals(["dead", "uncertain"]),
  outcome: ProviderDeliveryReconciliationOutcome,
  note: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2_000))),
});
export type OrchestrationReconcileProviderDeliveryInput =
  typeof OrchestrationReconcileProviderDeliveryInput.Type;

export const OrchestrationReconcileProviderDeliveryResult = Schema.Struct({
  eventSequence: NonNegativeInt,
  threadId: ThreadId,
  outcome: ProviderDeliveryReconciliationOutcome,
  state: Schema.Literals(["retry", "succeeded", "dead", "uncertain"]),
  reconciledAt: IsoDateTime,
});
export type OrchestrationReconcileProviderDeliveryResult =
  typeof OrchestrationReconcileProviderDeliveryResult.Type;

/**
 * Desktop quit with "Resume chats automatically": the server durably records the
 * listed threads (plus their current turn) and interrupts them in one step, so
 * the renderer can reply to the quit request only after the record exists.
 */
export const QUIT_RESUME_MAX_THREADS = 256;
export const QUIT_RESUME_MAX_PROMPT_CHARS = TURN_RESUME_MAX_PROMPT_CHARS;

export const OrchestrationPrepareQuitResumeInput = Schema.Struct({
  threadIds: Schema.Array(ThreadId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(QUIT_RESUME_MAX_THREADS),
  ),
  /** False records an intentional shutdown without scheduling any continuation. */
  resume: Schema.optional(Schema.Boolean),
  /** User-turn text dispatched on each recorded thread at the next server start. */
  continuationPrompt: TrimmedNonEmptyString.check(Schema.isMaxLength(QUIT_RESUME_MAX_PROMPT_CHARS)),
});
export type OrchestrationPrepareQuitResumeInput = typeof OrchestrationPrepareQuitResumeInput.Type;

export const OrchestrationPrepareQuitResumeResult = Schema.Struct({
  /** Threads durably recorded for resume (unknown or deleted threads are dropped). */
  recordedThreadIds: Schema.Array(ThreadId),
  recordedAt: IsoDateTime,
});
export type OrchestrationPrepareQuitResumeResult = typeof OrchestrationPrepareQuitResumeResult.Type;

export const OrchestrationSubscribeShellInput = Schema.Struct({});
export type OrchestrationSubscribeShellInput = typeof OrchestrationSubscribeShellInput.Type;

export const OrchestrationUnsubscribeShellInput = Schema.Struct({});
export type OrchestrationUnsubscribeShellInput = typeof OrchestrationUnsubscribeShellInput.Type;

export const OrchestrationSubscribeThreadInput = Schema.Struct({
  threadId: ThreadId,
  // Cursor of the last event the client already applied. When present and the
  // gap fits the server's replay limit, the stream replays only the gap and
  // skips the full-history snapshot. Optional so older clients keep the
  // snapshot-first behavior unchanged.
  afterSequence: Schema.optional(NonNegativeInt),
  // Asks the server to deliver a cursor-resume gap as one `replay` stream item
  // instead of one `event` item per event. Opt-in so older clients, which do
  // not know the `replay` item, keep per-event replay.
  batchReplay: Schema.optional(Schema.Boolean),
});
export type OrchestrationSubscribeThreadInput = typeof OrchestrationSubscribeThreadInput.Type;

export const OrchestrationGetThreadDetailSnapshotInput = Schema.Struct({
  threadId: ThreadId,
});
export type OrchestrationGetThreadDetailSnapshotInput =
  typeof OrchestrationGetThreadDetailSnapshotInput.Type;

export const OrchestrationGetThreadDetailSnapshotResult = Schema.NullOr(
  OrchestrationThreadDetailSnapshot,
);
export type OrchestrationGetThreadDetailSnapshotResult =
  typeof OrchestrationGetThreadDetailSnapshotResult.Type;

// Exported so server and web enforce the same bounds the schema validates.
export const ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH = 2;
export const ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT = 50;
export const ORCHESTRATION_SEARCH_THREADS_MAX_EXCERPT_LENGTH = 320;

/** Message-content search over persisted history, independent of what a client has hydrated. */
export const OrchestrationSearchThreadsInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).check(
    Schema.isMinLength(ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH),
  ),
  limit: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT)),
  ),
});
export type OrchestrationSearchThreadsInput = typeof OrchestrationSearchThreadsInput.Type;

export const OrchestrationThreadSearchMatch = Schema.Struct({
  threadId: ThreadId,
  /** Text around the first hit of the thread's best matching message. */
  excerpt: Schema.String.check(Schema.isMaxLength(ORCHESTRATION_SEARCH_THREADS_MAX_EXCERPT_LENGTH)),
  matchCount: PositiveInt,
});
export type OrchestrationThreadSearchMatch = typeof OrchestrationThreadSearchMatch.Type;

export const OrchestrationSearchThreadsResult = Schema.Struct({
  matches: Schema.Array(OrchestrationThreadSearchMatch),
});
export type OrchestrationSearchThreadsResult = typeof OrchestrationSearchThreadsResult.Type;

export const OrchestrationImportThreadInput = Schema.Struct({
  threadId: ThreadId,
  externalId: TrimmedNonEmptyString,
});
export type OrchestrationImportThreadInput = typeof OrchestrationImportThreadInput.Type;

export const OrchestrationImportThreadResult = Schema.Struct({
  threadId: ThreadId,
});
export type OrchestrationImportThreadResult = typeof OrchestrationImportThreadResult.Type;

export const OrchestrationRegenerateThreadTitleInput = Schema.Struct({
  threadId: ThreadId,
});
export type OrchestrationRegenerateThreadTitleInput =
  typeof OrchestrationRegenerateThreadTitleInput.Type;

export const OrchestrationRegenerateThreadTitleResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literals(["renamed", "unchanged"]),
    title: TrimmedNonEmptyString,
  }),
  Schema.Struct({ status: Schema.Literals(["no-context", "stale"]), title: Schema.Null }),
]);
export type OrchestrationRegenerateThreadTitleResult =
  typeof OrchestrationRegenerateThreadTitleResult.Type;

export const OrchestrationUnsubscribeThreadInput = Schema.Struct({
  threadId: ThreadId,
});
export type OrchestrationUnsubscribeThreadInput = typeof OrchestrationUnsubscribeThreadInput.Type;

export const OrchestrationRpcSchemas = {
  getSnapshot: {
    input: OrchestrationGetSnapshotInput,
    output: OrchestrationGetSnapshotResult,
  },
  getShellSnapshot: {
    input: OrchestrationGetShellSnapshotInput,
    output: OrchestrationGetShellSnapshotResult,
  },
  getThreadDetailSnapshot: {
    input: OrchestrationGetThreadDetailSnapshotInput,
    output: OrchestrationGetThreadDetailSnapshotResult,
  },
  searchThreads: {
    input: OrchestrationSearchThreadsInput,
    output: OrchestrationSearchThreadsResult,
  },
  repairState: {
    input: OrchestrationRepairStateInput,
    output: OrchestrationRepairStateResult,
  },
  dispatchCommand: {
    input: ClientOrchestrationCommand,
    output: DispatchResult,
  },
  settleTurnDispatch: {
    input: OrchestrationSettleTurnDispatchInput,
    output: OrchestrationSettleTurnDispatchResult,
  },
  importThread: {
    input: OrchestrationImportThreadInput,
    output: OrchestrationImportThreadResult,
  },
  listProjectImports: { input: ListProjectImportsInput, output: ListProjectImportsWireResult },
  listProjectImportThreads: {
    input: ListProjectImportThreadsInput,
    output: ListProjectImportThreadsResult,
  },
  findProjectImportSessions: {
    input: FindProjectImportSessionsInput,
    output: FindProjectImportSessionsResult,
  },
  importProject: { input: ImportProjectInput, output: ImportProjectResult },
  loadProjectImportHistory: {
    input: LoadProjectImportHistoryInput,
    output: LoadProjectImportHistoryResult,
  },
  regenerateThreadTitle: {
    input: OrchestrationRegenerateThreadTitleInput,
    output: OrchestrationRegenerateThreadTitleResult,
  },
  getTurnDiff: {
    input: OrchestrationGetTurnDiffInput,
    output: OrchestrationGetTurnDiffResult,
  },
  getFullThreadDiff: {
    input: OrchestrationGetFullThreadDiffInput,
    output: OrchestrationGetFullThreadDiffResult,
  },
  getInlineVisual: {
    input: OrchestrationGetInlineVisualInput,
    output: OrchestrationGetInlineVisualResult,
  },
  replayEvents: {
    input: OrchestrationReplayEventsInput,
    output: OrchestrationReplayEventsResult,
  },
  listProviderDeliveryBlockers: {
    input: OrchestrationListProviderDeliveryBlockersInput,
    output: OrchestrationListProviderDeliveryBlockersResult,
  },
  reconcileProviderDelivery: {
    input: OrchestrationReconcileProviderDeliveryInput,
    output: OrchestrationReconcileProviderDeliveryResult,
  },
  prepareQuitResume: {
    input: OrchestrationPrepareQuitResumeInput,
    output: OrchestrationPrepareQuitResumeResult,
  },
  subscribeShell: {
    input: OrchestrationSubscribeShellInput,
    output: Schema.Void,
  },
  unsubscribeShell: {
    input: OrchestrationUnsubscribeShellInput,
    output: Schema.Void,
  },
  subscribeThread: {
    input: OrchestrationSubscribeThreadInput,
    output: Schema.Void,
  },
  unsubscribeThread: {
    input: OrchestrationUnsubscribeThreadInput,
    output: Schema.Void,
  },
} as const;
