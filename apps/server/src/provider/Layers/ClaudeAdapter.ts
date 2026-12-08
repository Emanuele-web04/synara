import { providerProcessPriorityEnabled } from "../../providerProcessPriority";
import { claudeTurnResultUsage, type ClaudeResultUsageBaseline } from "../claudeResultUsage.ts";
import {
  CLAUDE_EDGE_BLOCK_CONTINUATION_PROMPT,
  CLAUDE_EDGE_BLOCK_RETRY_DELAYS_MS,
  CLAUDE_EDGE_BLOCKED_ERROR_CODE,
  claudeEdgeBlockedMessage,
  claudeEdgeBlockRetryWarning,
  isClaudeEdgeBlockedError,
} from "../claudeEdgeBlock.ts";
import {
  CLAUDE_AUTH_REFRESH_CONTINUATION_PROMPT,
  CLAUDE_AUTH_REFRESH_TIMEOUT_MS,
  claudeLoginIsRefreshable,
  isClaudeExpiredLoginError,
} from "../claudeAuthRefreshRetry.ts";
import { nudgeClaudeTokenRefresh } from "../claudeCredentialKeepalive.ts";
import {
  claudeUsageLimitWindows,
  usageLimitResetAt,
  type UsageLimitWindows,
} from "../usageLimit.ts";
import { claudeImportCopy } from "../claudeImportCopy.ts";
import {
  claudeAccountSessionStore,
  claudeConfigDirForEnvironment,
  hasClaudeResumeTranscript,
  ambientClaudeConfigDir,
  readClaudeSessionMessagesInEnvironment,
} from "../claudeSessionStore.ts";
/**
 * ClaudeAdapterLive - Scoped live implementation for the Claude Agent provider adapter.
 *
 * Wraps `@anthropic-ai/claude-agent-sdk` query sessions behind the generic
 * provider adapter contract and emits canonical runtime events.
 *
 * @module ClaudeAdapterLive
 */
import { execProcessFile, spawnProcess } from "@synara/shared/processRuntime";
import type {
  AgentInfo,
  CanUseTool,
  AgentDefinition,
  HookInput,
  HookJSONOutput,
  Options as ClaudeQueryOptions,
  ModelInfo,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  SDKAssistantMessageError,
  SDKMessage,
  SDKResultMessage,
  SDKControlGetContextUsageResponse,
  Settings,
  SettingSource,
  SDKUserMessage,
  SlashCommand,
  SpawnOptions as ClaudeSpawnOptions,
  SpawnedProcess as ClaudeSpawnedProcess,
  SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  ApprovalRequestId,
  type CanonicalItemType,
  type ClaudeApiEffort,
  type ModelCapabilities,
  type ModelSelection,
  type EffortOption,
  ClaudeCacheObservation,
  type CanonicalRequestType,
  EventId,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  ProviderItemId,
  type ProviderRuntimeEvent,
  type ProviderRuntimeTurnStatus,
  type ProviderSendTurnInput,
  type ProviderSession,
  type ThreadTokenUsageSnapshot,
  type ProviderUserInputAnswers,
  type RuntimeContentStreamKind,
  type RuntimeSessionState,
  type RuntimeTaskListItem,
  RuntimeItemId,
  RuntimeRequestId,
  RuntimeTaskId,
  ThreadId,
  TurnId,
  type UserInputQuestion,
  type ProviderComposerCapabilities,
  type ProviderListCommandsInput,
  type ProviderArtifactsState,
  type ProviderListCommandsResult,
  type ProviderListSkillsInput,
  type ProviderListSkillsResult,
  type ProviderListAgentsResult,
  type ProviderListModelsResult,
  getAgentMentionAliases,
} from "@synara/contracts";
import {
  applyClaudePromptEffortPrefix,
  EMPTY_MODEL_CAPABILITIES,
  getClaudeContextWindowSuffix,
  getDefaultEffort,
  getDefaultModel,
  getEffectiveClaudeCodeEffort,
  getModelCapabilities,
  getProviderOptionDescriptors,
  hasEffortLevel,
  normalizeClaudeModelOptions,
  resolveApiModelId,
  stripClaudeContextWindowSuffix,
  trimOrNull,
} from "@synara/shared/model";
import { buildClaudeSubagentPrompt } from "@synara/shared/agentMentions";
import { assessClaudeCache } from "@synara/shared/claudeCache";
import { approvalSessionGrantWidensSessionPolicy } from "@synara/shared/approvalSessionGrant";
import { approvalRequestKindFromRequestType } from "@synara/shared/threadSummary";
import { nonEmptyTrimmed } from "@synara/shared/text";
import {
  claudeCacheContextTokens,
  claudeCacheFromRequest,
  claudeCacheFromSessionStart,
  claudeCacheForModel,
} from "../claudeCacheObservation.ts";
import { compareSemverVersions } from "../providerMaintenance.ts";
import { isImageGenerationToolName } from "../imageGenerationTool.ts";
import { redactSensitiveJsonFields } from "../../sensitiveKeys.ts";
import {
  Cause,
  DateTime,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Fiber,
  Layer,
  Option,
  Queue,
  Random,
  Schema,
  Ref,
  Stream,
} from "effect";

import { buildClaudeMcpServers, SYNARA_MCP_SERVER_NAME } from "../../agentGateway/mcpInjection.ts";
import { SYNARA_UPDATE_PLAN_TOOL_NAME } from "../../agentGateway/turnPlanTools.ts";
import { renderSynaraHarnessPolicy } from "../../agentGateway/harnessPolicy.ts";
import {
  isSynaraGatewayToolName,
  shouldAllowSynaraComputerProviderTool,
} from "../../agentGateway/computerToolPermission.ts";
import { AgentGatewayCredentials } from "../../agentGateway/Services/AgentGatewayCredentials.ts";
import { PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY } from "../Services/ProviderAdapter.ts";
import {
  acquireAgentGatewaySessionLease,
  cancelAgentGatewayTurn,
  type AgentGatewaySessionLease,
  withAgentGatewayTurnCancellation,
} from "../../agentGateway/sessionLease.ts";
import { resolveProviderAttachmentPath } from "../providerAttachmentPaths.ts";
import { settleConcurrentTeardowns } from "../settleConcurrentTeardowns.ts";
import { stripDiagnosticImages } from "../stripDiagnosticImages.ts";
import { ServerConfig } from "../../config.ts";
import { buildFileAttachmentsPromptBlock } from "../attachmentProjection.ts";
import { loadClaudeAgentSdk } from "../claudeAgentSdk.ts";
import { withClaudeArtifactOptIn } from "../claudeProcessEnv.ts";
import { ClaudeRequestUsage } from "../claudeRequestUsage.ts";
import {
  CLAUDE_CONTEXT_WINDOW_MAX_TOKENS,
  decideClaudeContextUsageWarnings,
  maxClaudeContextWindowFromModelUsage,
  mergeClaudeTokenUsageSnapshot,
  normalizeClaudeTokenUsage,
  resolveClaudeApiModelIdContextWindowMaxTokens,
  resolveClaudeEffectiveContextBudget,
  resolveEffectiveClaudeContextWindow,
  resolveSelectedClaudeAutoCompactWindow,
  snapshotFromClaudeContextUsage,
} from "../claudeTokenUsage.ts";
import {
  applyClaudeTaskToolResult,
  claudeTrackedTasksPayload,
  hasOnlyCompletedClaudeTasks,
  hasUnfinishedClaudeTasks,
  normalizeClaudeTodoTasks,
  normalizeSynaraPlanTasks,
  parseClaudeTrackedTasks,
  type ClaudeTrackedTask,
} from "../claudeTaskTracker.ts";
import {
  extractClaudeWorkflowAgentPhases,
  extractClaudeWorkflowAgentPlans,
  parseClaudeWorkflowLaunch,
  parseClaudeWorkflowLaunchFromText,
  parseClaudeWorkflowProgressAgents,
  parseClaudeWorkflowScriptMeta,
} from "../claudeWorkflowScript.ts";
import {
  claudeWorkflowRuntimeSnapshots,
  collectClaudeWorkflowRuntime,
  makeClaudeWorkflowRuntimeState,
  readClaudeWorkflowOutputText,
  type ClaudeWorkflowRuntimeState,
} from "../claudeWorkflowRuntime.ts";
import {
  makeClaudeMonitorEventCursor,
  readClaudeMonitorEvents,
  type ClaudeMonitorEventCursor,
} from "../claudeMonitorEvents.ts";
import { buildClaudeInstanceProcessEnv } from "../claudeEnvironment.ts";
import { positiveFiniteNumber } from "../tokenUsage.ts";
import {
  isClaudeAutoModeCliVersionSupported,
  MINIMUM_CLAUDE_AUTO_MODE_CLI_VERSION,
} from "../claudeCliVersion.ts";
import { parseGenericCliVersion } from "../providerMaintenance.ts";
import { makeKeyedLock } from "../keyedLock.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../Errors.ts";
import { extractProposedPlanMarkdown, withProviderPlanModePrompt } from "../planMode.ts";
import { ClaudeAdapter, type ClaudeAdapterShape } from "../Services/ClaudeAdapter.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";
import {
  teardownChildProcessTree,
  teardownProviderProcessTree,
  type ProcessExitHandle,
} from "../supervisedProcessTeardown.ts";

export { claudeHomeEnvironment } from "../claudeEnvironment.ts";

const PROVIDER = "claudeAgent" as const;
const CLAUDE_DISCOVERY_THREAD_ID = ThreadId.makeUnsafe("claude:discovery");
type ClaudeToolResultStreamKind = Extract<
  RuntimeContentStreamKind,
  "command_output" | "file_change_output"
>;

type PromptQueueItem =
  | {
      readonly type: "message";
      readonly message: SDKUserMessage;
    }
  | {
      readonly type: "terminate";
    };

/**
 * The native message a completed Synara turn ended at, so "Fork from this
 * turn" can stop the SDK fork there. Synara assistant message ids are not
 * Claude message uuids, so the turn id is the only stable join.
 */
interface ClaudeTurnBoundary {
  readonly turnId: string;
  readonly sessionId: string;
  readonly assistantUuid: string;
}

// Bounds the resume cursor; forking from an older turn falls back to the
// imported transcript.
const CLAUDE_TURN_BOUNDARY_LIMIT = 64;

function parseClaudeTurnBoundaries(value: unknown): ReadonlyArray<ClaudeTurnBoundary> {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is ClaudeTurnBoundary =>
        entry !== null &&
        typeof entry === "object" &&
        typeof entry.turnId === "string" &&
        typeof entry.sessionId === "string" &&
        typeof entry.assistantUuid === "string",
    )
    .slice(-CLAUDE_TURN_BOUNDARY_LIMIT)
    .map(({ turnId, sessionId, assistantUuid }) => ({ turnId, sessionId, assistantUuid }));
}

interface ClaudeResumeState {
  readonly claudeCache?: ClaudeCacheObservation;
  readonly threadId?: ThreadId;
  readonly resume?: string;
  readonly resumeSessionAt?: string;
  readonly turnBoundaries?: ReadonlyArray<ClaudeTurnBoundary>;
  readonly turnCount?: number;
  readonly trackedTasks?: ReadonlyArray<ClaudeTrackedTask>;
  readonly processedTokenTotal?: number;
  readonly tokenAccountingVersion?: 1;
}

type ClaudeTurnErrorCode = SDKAssistantMessageError | typeof CLAUDE_EDGE_BLOCKED_ERROR_CODE;

interface ClaudeTurnState {
  readonly turnId: TurnId;
  readonly startedAt: string;
  readonly interactionMode: ProviderInteractionMode;
  // True for auto-started turns that wrap assistant output arriving without an
  // active turn (background agent/subagent responses between user prompts).
  // Synthetic turns are never steered: a sendTurn auto-closes them, and a
  // steerTurn falls back to a normal turn dispatch.
  readonly synthetic?: true;
  readonly explicitCompaction?: { readonly nativeSessionId: string; boundaryObserved: boolean };
  // Set while a "Compacting context" progress row awaits its compact boundary.
  compactionInProgress?: boolean;
  readonly assistantTextBlocks: Map<number, AssistantTextBlockState>;
  readonly reasoningBlocks: Map<
    string,
    { itemId: string; text: string; completed: boolean; snapshotReceived?: boolean }
  >;
  reasoningMessageId?: string;
  // Native fork boundaries must belong to this turn, never the prior session message.
  lastAssistantUuid?: string;
  readonly assistantTextBlockOrder: Array<AssistantTextBlockState>;
  readonly capturedProposedPlanKeys: Set<string>;
  readonly sawFileChange: boolean;
  // The last plan the gateway accepted from synara_update_plan this turn.
  synaraPlanTasks?: ReadonlyArray<RuntimeTaskListItem>;
  usageLimitWindows?: UsageLimitWindows;
  readonly assistantError?: {
    readonly code: ClaudeTurnErrorCode;
    readonly message: string;
    readonly httpStatus?: number;
  };
  // Result legs this turn already retried in place (after an edge block or an
  // expired login). Their result usage is not settled separately, so completion
  // folds it into the turn.
  readonly retriedLegs?: {
    readonly processedTokens: number;
    readonly cacheReadTokens: number;
    // The latest failed result; a Stop during the wait settles cost and model usage with it.
    readonly lastResult: SDKResultMessage;
  };
  readonly edgeBlockRetryAttempts?: number;
  // An expired login is refreshed and retried once per turn.
  readonly authRefreshRetried?: true;
  nextSyntheticAssistantBlockIndex: number;
  // Offset into assistantTextBlockOrder where the current assistant API
  // message's blocks begin. A turn spans many API messages (tool-use round
  // trips; a subagent's whole conversation shares one synthetic turn), while
  // snapshot backfill aligns by position within a single message.
  assistantMessageBlockBase: number;
}

interface AssistantTextBlockState {
  readonly itemId: string;
  readonly blockIndex: number;
  emittedTextDelta: boolean;
  fallbackText: string;
  streamClosed: boolean;
  completionEmitted: boolean;
}

interface PendingApproval {
  readonly requestType: CanonicalRequestType;
  readonly detail?: string;
  readonly suggestions?: ReadonlyArray<PermissionUpdate>;
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
  readonly settled: Deferred.Deferred<ProviderApprovalDecision>;
  readonly turnId?: TurnId;
  readonly providerItemId?: string;
  readonly agentId?: string;
  settlementStarted: boolean;
}

interface PendingUserInputResult {
  readonly answers: ProviderUserInputAnswers;
  readonly cancelled: boolean;
}

interface PendingUserInput {
  readonly questions: ReadonlyArray<UserInputQuestion>;
  readonly result: Deferred.Deferred<PendingUserInputResult>;
  readonly settled: Deferred.Deferred<PendingUserInputResult>;
  readonly turnId?: TurnId;
  readonly providerItemId?: string;
  readonly agentId?: string;
  settlementStarted: boolean;
}

function coerceClaudeAnswerValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string").join(", ");
  }
  return "";
}

// Claude's AskUserQuestion SDK expects answers keyed by question text; the web UI submits stable ids.
function remapAnswersToClaudeQuestionText(
  questions: ReadonlyArray<UserInputQuestion>,
  answers: ProviderUserInputAnswers,
): Record<string, string> {
  const remapped: Record<string, string> = {};
  for (const [key, value] of Object.entries(answers)) {
    remapped[key] = coerceClaudeAnswerValue(value);
  }

  for (const question of questions) {
    if (Object.hasOwn(remapped, question.question)) {
      continue;
    }

    if (Object.hasOwn(remapped, question.id)) {
      remapped[question.question] = remapped[question.id]!;
      delete remapped[question.id];
    }
  }

  return remapped;
}

interface ToolInFlight {
  readonly itemId: string;
  readonly itemType: CanonicalItemType;
  readonly toolName: string;
  readonly title: string;
  readonly detail?: string;
  readonly input: Record<string, unknown>;
  readonly partialInputJson: string;
  readonly lastEmittedInputFingerprint?: string;
}

// One live Task tool spawn. Subagent SDK traffic is keyed by the Task tool_use_id
// (parent_tool_use_id on forwarded messages); the task_id arrives later via
// task_started and is what query.stopTask needs.
interface ClaudeSubagentRun {
  readonly toolUseId: string;
  taskId: string | undefined;
  readonly context: ClaudeSessionContext;
  // Task tool_use_id of the subagent whose conversation launched this one
  // (a nested spawn). Absent when the main conversation launched it.
  readonly ownerToolUseId: string | undefined;
  // The launching Task tool_result returns before this subagent finishes:
  // run_in_background, a later move to the background, or a resume.
  background: boolean;
  // The launcher's turn when this run started. Late lifecycle corrections for
  // the launching tool call stay on that turn instead of the next one.
  launchTurnId: TurnId | undefined;
  // The launching Task tool call (final input once its tool_result arrived).
  launchTool: ToolInFlight | undefined;
  title: string | undefined;
  // The last brief surfaced on the child thread. A foreground spawn forwards
  // its prompt as a user message; a background spawn or resume does not, so
  // the launching call supplies it and a later forwarded copy is skipped.
  lastBrief: string | undefined;
  // The last resolved model id surfaced for this subagent (from its assistant
  // messages), so the child thread is updated once per distinct model.
  reportedModel: string | undefined;
}

type ClaudeTokenUsageState = "current" | "skip-compaction-call" | "awaiting-fresh-assistant";

interface ClaudeSessionContext {
  resultUsageBaseline?: ClaudeResultUsageBaseline;
  // Claude Code restores a resumed session's saved usage totals into the first
  // result of a new process. Until a baseline exists, a result is not one turn.
  resultUsageMayIncludeResumedTotals?: boolean;
  readonly gatewaySessionLease?: AgentGatewaySessionLease;
  session: ProviderSession;
  readonly lifecycleGeneration?: string;
  readonly cacheProcessId: string;
  readonly promptQueue: Queue.Queue<PromptQueueItem>;
  readonly query: ClaudeQueryRuntime;
  // Spawn-fixed: the Artifact opt-in is an environment variable of this process.
  readonly artifactsEnabled: boolean;
  // Tool names from Claude's `init` message, once the first turn has produced it.
  initToolNames?: ReadonlySet<string>;
  readonly commandDiscoveryKey: string;
  readonly accountDiscoveryKey: string;
  modelCatalog: ReadonlyArray<ModelInfo> | undefined;
  currentModelCapabilities: ModelCapabilities | undefined;
  readonly messageStream?: AsyncIterable<SDKMessage>;
  readonly processOwner: ClaudeProcessOwner;
  readonly stoppedSignal: Deferred.Deferred<void>;
  readonly pendingCompactionPreparations: Set<Deferred.Deferred<void>>;
  stopDeferred?: Deferred.Deferred<void, ProviderAdapterProcessError>;
  // Controls/attachment reads can yield before turnState is installed.
  pendingDispatches?: number;
  pendingCompactionPublication?: Deferred.Deferred<void>;
  streamFiber: Fiber.Fiber<void, Error> | undefined;
  readonly startedAt: string;
  readonly basePermissionMode: PermissionMode | undefined;
  // The mode the CLI provably spawned in (from queryOptions, or the SDK's
  // "default" when omitted). This is the ONLY permission mode we can prove the
  // running CLI is in: `canUseTool` is shadowed under bypassPermissions, so once
  // any prompt has run the CLI's mode is opaque (a future SDK adding a
  // mode-changing tool like EnterPlanMode would silently diverge from anything
  // we tracked). We therefore only skip the redundant first-turn
  // `setPermissionMode` while this spawn state is still authoritative.
  readonly spawnPermissionMode: PermissionMode;
  // True until the first prompt of the session has been dispatched. While true,
  // the CLI is provably still in `spawnPermissionMode`; once cleared we can no
  // longer prove the CLI's mode, so every turn re-sends `setPermissionMode`
  // unconditionally.
  firstTurnSpawnModeAuthoritative: boolean;
  lastInteractionMode: ProviderInteractionMode | undefined;
  currentApiModelId: string | undefined;
  resumeSessionId: string | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  // Supervised-mode "Always allow this session": later canUseTool prompts
  // auto-allow for this live session only. Auto must keep routing every SDK
  // "ask" outcome through its reviewer/user boundary.
  approvalsAlwaysAllowedForSession: boolean;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  // Completed turn ids only. SDK message bodies (tool results, file reads, edit
  // inputs) are not retained: nothing live reads them back, and keeping them made
  // memory grow with every turn of a long session. `readThread` reports each turn
  // with an empty `items` list; the durable transcript lives in Claude's own
  // session files and in Synara's runtime event log.
  readonly turns: Array<{ readonly id: TurnId }>;
  readonly inFlightTools: Map<number, ToolInFlight>;
  readonly trackedTasks: Map<string, ClaudeTrackedTask>;
  turnState: ClaudeTurnState | undefined;
  // Survives `turnState` being cleared so a terminal result that arrives with no
  // live turn still names the turn it settles. An id-less `turn.completed` is
  // dropped by runtime ingestion and leaves the projection running forever.
  lastTurnId: TurnId | undefined;
  interruptRequestedTurnId: TurnId | undefined;
  // An in-place retry (edge block or expired login) waiting to re-prompt the idle
  // CLI. The turn stays open meanwhile; whoever takes this entry first owns (or
  // cancels) the retry.
  pendingTurnRetry?:
    | {
        readonly turnId: TurnId;
        readonly steersWaitingForRefresh?: SDKUserMessage[];
        fiber?: Fiber.Fiber<void>;
      }
    | undefined;
  // The CLI and account environment `claude auth status` refreshes this
  // session's login with. Main sessions only; subagent contexts never retry.
  readonly credentialRefresh?: {
    readonly binaryPath: string;
    readonly env: NodeJS.ProcessEnv;
  };
  lastKnownContextWindow: number | undefined;
  currentAutoCompactWindow: number | undefined;
  currentAlwaysThinkingEnabled: boolean | undefined;
  currentEffort: ClaudeApiEffort | null;
  currentUltracode: boolean;
  currentFastMode: boolean;
  lastKnownAutoCompactThreshold: number | undefined;
  contextUsageControlEnabled: boolean;
  lastKnownTokenUsage: ThreadTokenUsageSnapshot | undefined;
  cacheObservation?: ClaudeCacheObservation | undefined;
  cacheRequestStartedAt?: { messageId: string; at: string };
  hasObservedCacheRequest?: boolean;
  tokenUsageState: ClaudeTokenUsageState;
  compactionMessageId: string | undefined;
  // Assistant snapshots report one API call at a time. Keep their processed-token
  // accounting separately from the current context size so compaction can clear
  // the meter without resetting the cumulative processed estimate.
  processedTokenTotal: number;
  processedTokenTurnBaseline: number;
  // Native results normally delimit SDK turns. A synthetic UI turn can close
  // before its result, so every logical completion must advance this baseline.
  processedTokenResultBaseline: number;
  processedTokenBaselineKnown: boolean;
  readonly requestUsage: ClaudeRequestUsage;
  lastResultUuid: string | undefined;
  // Last effective fast-mode state Claude Code reported, as `state:reason`.
  // `currentFastMode` is only what was requested; the account can still refuse it.
  lastFastModeSignature: string | undefined;
  lastAssistantUuid: string | undefined;
  // Completed-turn native boundaries, oldest first (see ClaudeTurnBoundary).
  turnBoundaries: Array<ClaudeTurnBoundary>;
  lastThreadStartedId: string | undefined;
  // Original API model id the runtime rerouted away from (safeguard refusal
  // fallback). Tracks the in-flight turn only; turn completion restores the
  // user-selected model via setModel so the fallback cannot pin later turns.
  rerouteOriginalApiModelId: string | undefined;
  // Context-size warnings already emitted for this session (once per threshold).
  readonly emittedContextUsageWarnings: Set<string>;
  stopped: boolean;
  // Unrecognized SDK message kinds already surfaced as a runtime warning. Newer
  // Claude SDKs stream high-frequency telemetry (e.g. `thinking_tokens`); de-duping
  // here keeps a single unknown kind from flooding the conversation timeline.
  readonly warnedUnhandledSdkKinds: Set<string>;
  // Live Task tool spawns keyed by tool_use_id. Each run owns a scoped context
  // whose events carry `subagentRefs`, so ingestion routes them to the child thread.
  readonly subagentRuns: Map<string, ClaudeSubagentRun>;
  // Mid-task user messages queued per subagent tool_use_id, drained by the
  // PreToolUse hook on the subagent's next tool call.
  readonly pendingSubagentSteers: Map<string, Array<string>>;
  // Stop requests that arrived before task_started mapped the tool_use_id to an
  // SDK task id; fired via query.stopTask the moment the mapping lands.
  readonly pendingSubagentStops: Set<string>;
  // Last background-task ids from background_tasks_changed (REPLACE
  // semantics); diffed so only newly backgrounded work gets announced.
  // Foreground/terminal patches may evict ids, but background patches never
  // seed the set because they can race the aggregate snapshot and suppress its
  // "Moved to background" notice entirely.
  readonly knownBackgroundTaskIds: Set<string>;
  // Turn that was running when each task started. Task messages can arrive
  // after that turn ended (a stopped turn's subagents report "stopped", a
  // background task finishes later) and must stay attributed to it rather
  // than to whatever turn is active by then.
  readonly taskTurnIds: Map<string, TurnId>;
  // Task ids with provider-terminal evidence. Agent-scoped human interactions
  // are cancelled only on this evidence (or whole-session stop), never merely
  // because their parent foreground turn completed.
  readonly terminalTaskIds: Set<string>;
  // Root only. Main-conversation tasks registered in the foreground (task id ->
  // the subagent's Task tool_use_id, if any) that have not published terminal
  // evidence. A foreground task cannot outlive its turn, but an aborted or
  // failed turn may never get a terminal task message for it; turn end
  // publishes that evidence so the task cannot stay live forever.
  readonly foregroundTasks: Map<string, string | undefined>;
  // Root only. Steers queued into a live turn that the CLI has not started
  // reading yet (command uuid -> steered turn id). The CLI reads a queued
  // message only when it builds its next model request, so a foreground Bash
  // call or subagent would hold the steer until it returns, often minutes.
  // While one is pending, that foreground work moves to the background.
  readonly pendingSteers: Map<string, TurnId>;
  // Root only. Foreground tasks settled at turn end. Late progress from the
  // aborted task is dropped so it cannot mark the task live again.
  readonly turnEndSettledTaskIds: Set<string>;
  // Final status per tool-use id whose task already settled (terminal
  // task_updated or task_notification). Late messages still tagged with them
  // must not resurrect a scoped run: the synthetic turn that would start on
  // the settled child thread never completes and pins the strip row on
  // "Running". The status also corrects the Task tool_result's error shape
  // (a user stop returns an error result that would otherwise read "Failed").
  readonly settledSubagentToolUseIds: Map<string, "completed" | "failed" | "stopped">;
  // Root only. Tool use id -> the Task tool_use_id of the subagent whose
  // conversation opened that tool. It routes task lifecycle events (which carry
  // no parent_tool_use_id) and nested subagents to the child thread that owns them.
  readonly subagentToolOwners: Map<string, string>;
  // Root only. Live/pinned owners and a bounded window of settled runs: work a
  // subagent left behind (a background Bash) can still report after it settles.
  readonly subagentRunHistory: Map<string, ClaudeSubagentRun>;
  // Root only. Task id -> its launching tool_use_id, and resume tool ids
  // (SendMessage to an existing agent) -> the original Task tool_use_id.
  readonly subagentToolUseIdByTaskId: Map<string, string>;
  readonly subagentToolUseIdAliases: Map<string, string>;
  // Root only. Non-subagent task id (Bash, Monitor) -> owning subagent's
  // Task tool_use_id; root tasks use the root thread id as owner.
  readonly subagentTaskOwners: Map<string, string>;
  // Live workflow runs (task_type "local_workflow") by task id. The SDK carries no
  // parent-task linkage, so agent tasks that start while exactly one workflow is
  // live get tagged with it (recorded in workflowTaskIdByMemberTaskId); with
  // concurrent workflows membership is ambiguous and stays untagged.
  readonly liveWorkflowTaskIds: Set<string>;
  // Workflow identity survives a terminal task_updated until task_notification
  // supplies the authoritative final output file.
  readonly knownWorkflowTaskIds: Set<string>;
  readonly workflowTaskIdByMemberTaskId: Map<string, string>;
  // Live transcript-directory pollers per workflow task id, plus the agent
  // labels seen so far (first-seen order from "<phase>: <label>" progress
  // descriptions) that the poller zips against journal start order.
  readonly workflowRuntimePollers: Map<string, Fiber.Fiber<void>>;
  readonly workflowAgentLabels: Map<string, Array<string>>;
  // Poller state per workflow task id, kept reachable so settle can backfill
  // runtime-only fields (effort) into the final output-file snapshots.
  readonly workflowRuntimeStates: Map<string, ClaudeWorkflowRuntimeState>;
  // Root contexts only: where the CLI writes this session's transcript, and the
  // read position for Monitor events the SDK stream does not forward.
  readonly claudeConfigDir?: string;
  readonly monitorEventCursor?: ClaudeMonitorEventCursor;
  // Set on subagent-scoped contexts only: stamps providerThreadId (the Task
  // tool_use_id) + providerParentThreadId on every runtime event this context emits.
  readonly subagentRefs?: {
    readonly providerThreadId: string;
    readonly providerParentThreadId: string;
  };
  // Set on subagent-scoped contexts only: the main conversation's context,
  // which owns every subagent run and the task routing maps.
  readonly subagentRoot?: ClaudeSessionContext;
}

interface ClaudeStopSessionOptions {
  readonly emitExitEvent?: boolean;
  // A terminal SDK message is handled on the stream fiber itself. In that
  // path, closing the query lets the stream finish naturally; interrupting the
  // current fiber would abort teardown before the session is removed.
  readonly interruptStream?: boolean;
}

interface ClaudeQueryRuntime extends AsyncIterable<SDKMessage> {
  readonly interrupt: () => Promise<void>;
  readonly stopTask: (taskId: string) => Promise<void>;
  readonly backgroundTasks: (toolUseId?: string) => Promise<boolean>;
  readonly setModel: (model?: string) => Promise<void>;
  readonly setPermissionMode: (mode: PermissionMode) => Promise<void>;
  readonly setMaxThinkingTokens: (maxThinkingTokens: number | null) => Promise<void>;
  readonly applyFlagSettings: (settings: {
    [K in keyof Settings]?: Settings[K] | null;
  }) => Promise<void>;
  readonly getContextUsage: (options?: {
    readonly detail?: "summary" | "full";
  }) => Promise<SDKControlGetContextUsageResponse>;
  readonly supportedCommands: () => Promise<SlashCommand[]>;
  readonly supportedModels: () => Promise<ModelInfo[]>;
  readonly supportedAgents: () => Promise<AgentInfo[]>;
  readonly reconnectMcpServer?: (serverName: string) => Promise<void>;
  readonly close: () => void;
}

function cancellableClaudeMessageStream(
  queryRuntime: AsyncIterable<SDKMessage>,
  options: { readonly prestart: boolean },
): AsyncIterable<SDKMessage> {
  // Stream interruption awaits the iterator's `return()`, and an SDK query is an async
  // generator: its `return()` queues behind the pending `next()`, which never settles
  // while Claude sits idle. Cancellation must win that race, or stopping an idle session
  // hangs before the process tree is torn down, and quit leaves Claude running.
  // SDK capability discovery waits for a handshake that only starts on the first
  // iterator read, so `prestart` issues that read now and keeps it for the consumer.
  const iterator = queryRuntime[Symbol.asyncIterator]();
  let firstResult = options.prestart ? iterator.next() : undefined;
  void firstResult?.catch(() => undefined);
  const doneResult: IteratorResult<SDKMessage> = { done: true, value: undefined };
  let resolveClosed!: (result: IteratorResult<SDKMessage>) => void;
  const closedResult = new Promise<IteratorResult<SDKMessage>>((resolve) => {
    resolveClosed = resolve;
  });
  let closed = false;

  const raceWithClose = (
    result: Promise<IteratorResult<SDKMessage>>,
  ): Promise<IteratorResult<SDKMessage>> => {
    void result.catch(() => undefined);
    return Promise.race([result, closedResult]);
  };

  const messageIterator: AsyncIterableIterator<SDKMessage> = {
    next: () => {
      if (closed) {
        return Promise.resolve(doneResult);
      }
      const result = firstResult ?? iterator.next();
      firstResult = undefined;
      return raceWithClose(result);
    },
    return: async () => {
      if (!closed) {
        closed = true;
        resolveClosed(doneResult);
        const returnResult = iterator.return?.();
        if (returnResult) {
          void returnResult.catch(() => undefined);
        }
      }
      return doneResult;
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
  return messageIterator;
}

export type ClaudeOwnedProcess = ClaudeSpawnedProcess & ProcessExitHandle;

interface ClaudeProcessOwner {
  process?: ClaudeOwnedProcess;
}

// A prewarmed CLI nobody adopted is reaped after this long, so none stays up at rest.
const CLAUDE_WARM_LAUNCH_IDLE = Duration.seconds(25);

// Exact identity of a launch: every start field except the ownership generation,
// which a draft does not have yet. Key order and absent-versus-undefined never matter.
function claudeWarmLaunchKey(input: Parameters<ClaudeAdapterShape["startSession"]>[0]): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([, entry]) => entry !== undefined)
              .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
              .map(([key, entry]) => [key, canonical(entry)]),
          )
        : value;
  const { lifecycleGeneration: _generation, ...launch } = input;
  return JSON.stringify(canonical(launch));
}

function spawnOwnedClaudeCodeProcess(
  options: ClaudeSpawnOptions,
  lowerPriority: boolean,
): ClaudeOwnedProcess {
  return spawnProcess(options.command, options.args, {
    lowerPriority,
    requireExecutable: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env,
    signal: options.signal,
    stdio: ["pipe", "pipe", "inherit"],
  }) as unknown as ClaudeOwnedProcess;
}

async function readInstalledClaudeCliVersion(input: {
  readonly binaryPath: string;
  readonly cwd?: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execProcessFile(
      input.binaryPath,
      ["--version"],
      {
        requireExecutable: true,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        env: input.env,
        timeout: 10_000,
        maxBuffer: 64 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(parseGenericCliVersion(`${stdout}\n${stderr}`));
      },
    );
  });
}

export interface ClaudeAdapterLiveOptions {
  readonly hasResumeTranscript?: typeof hasClaudeResumeTranscript;
  // Async because the default implementation lazily imports the Claude Agent
  // SDK; test doubles may still return a runtime synchronously.
  readonly createQuery?: (input: {
    readonly prompt: AsyncIterable<SDKUserMessage>;
    readonly options: ClaudeQueryOptions;
  }) => ClaudeQueryRuntime | Promise<ClaudeQueryRuntime>;
  readonly forkNativeSession?: (
    sessionId: string,
    options?: { readonly dir?: string; readonly upToMessageId?: string },
  ) => Promise<{ sessionId: string }>;
  readonly readNativeSessionMessages?: (
    sessionId: string,
    options?: { readonly dir?: string },
  ) => Promise<ReadonlyArray<SessionMessage>>;
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  // Interval for polling a live workflow's transcript directory. Tests shrink it.
  readonly workflowRuntimePollIntervalMs?: number;
  // Waits before each automatic retry of an edge-blocked turn. Tests shrink them.
  readonly edgeBlockRetryDelaysMs?: ReadonlyArray<number>;
  // Refreshes the stored Claude login before an expired-login turn is retried.
  // Defaults to `claude auth status` under the shared auth-status lock.
  readonly refreshClaudeCredential?: (input: {
    readonly binaryPath: string;
    readonly env: NodeJS.ProcessEnv;
    readonly signal: AbortSignal;
  }) => Promise<void>;
  readonly spawnClaudeCodeProcess?: (options: ClaudeSpawnOptions) => ClaudeOwnedProcess;
  readonly teardownProcessTree?: typeof teardownProviderProcessTree;
  readonly readClaudeCliVersion?: (input: {
    readonly binaryPath: string;
    readonly cwd?: string;
    readonly env: NodeJS.ProcessEnv;
  }) => Promise<string | null>;
}

const CLAUDE_NATIVE_COMMAND_LOOKUP_TIMEOUT_MS = 2_000;
const CLAUDE_ARTIFACT_TOOL_NAME = "Artifact";
// `/slides` registers only while the Artifact tool is live. Used until a session
// reports its real tool list; discovery processes never reach that message.
const CLAUDE_ARTIFACT_PROBE_COMMAND = "slides";

function resolveClaudeArtifactsState(input: {
  readonly artifactsEnabled: boolean;
  readonly commands: readonly SlashCommand[];
  readonly initToolNames?: ReadonlySet<string> | undefined;
}): ProviderArtifactsState {
  if (!input.artifactsEnabled) return "disabled";
  const available = input.initToolNames
    ? input.initToolNames.has(CLAUDE_ARTIFACT_TOOL_NAME)
    : input.commands.some((command) => command.name === CLAUDE_ARTIFACT_PROBE_COMMAND);
  return available ? "available" : "unavailable";
}

// Claude drops these while the Artifact tool is off, which would leave the composer
// no row to explain why. Listed only when Claude did not report them itself.
const CLAUDE_ARTIFACT_COMMANDS = [
  { name: "design", description: "Make a new Design artifact from a brief" },
  { name: "slides", description: "Make a new Slides deck artifact from a brief" },
] as const;

function mapSupportedCommands(
  commands: SlashCommand[],
  artifacts: ProviderArtifactsState,
): ProviderListCommandsResult {
  const missingArtifactCommands =
    artifacts === "available"
      ? []
      : CLAUDE_ARTIFACT_COMMANDS.filter(
          (known) => !commands.some((command) => command.name === known.name),
        );
  return {
    commands: [
      ...commands.map((cmd) => ({
        name: cmd.name,
        description: cmd.description || undefined,
      })),
      ...missingArtifactCommands,
    ],
    artifacts,
    source: "claudeAgent",
    cached: false,
  };
}

function neverResolvingUserMessageStream(): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
      return {
        next: async () => new Promise<IteratorResult<SDKUserMessage>>(() => {}),
      };
    },
  };
}

// Every SDK query must name an executable. The SDK falls back to its bundled
// platform binary only when this is empty, and desktop builds do not ship it.
function claudeExecutable(binaryPath: string | null | undefined): string {
  return nonEmptyTrimmed(binaryPath) ?? "claude";
}

function claudeDiscoveryKey(input: {
  readonly instanceId?: string | null | undefined;
  readonly binaryPath?: string | null | undefined;
  readonly homePath?: string | null | undefined;
  readonly environment?: Readonly<Record<string, string>> | undefined;
  readonly cwd?: string | null | undefined;
  readonly includeCwd?: boolean;
}): string {
  return JSON.stringify({
    instanceId: input.instanceId?.trim() || null,
    binaryPath: claudeExecutable(input.binaryPath),
    homePath: input.homePath?.trim() || null,
    environment: environmentFingerprint(input.environment),
    cwd: input.includeCwd === false ? null : input.cwd?.trim() || null,
  });
}

function environmentFingerprint(
  environment: Readonly<Record<string, string>> | undefined,
): Record<string, string> | null {
  if (!environment || Object.keys(environment).length === 0) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(environment)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => [name, hashCacheComponent(value)]),
  );
}

function hashCacheComponent(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function claudeEnvironment(
  homePath: string | null | undefined,
  fallbackHomePath?: string | undefined,
  environment?: Readonly<Record<string, string>> | undefined,
  providerInstanceId?: string,
  isolationRootDir?: string,
): NodeJS.ProcessEnv {
  return buildClaudeInstanceProcessEnv(homePath, environment, {
    ...(fallbackHomePath ? { homeDir: fallbackHomePath } : {}),
    ...(providerInstanceId ? { providerInstanceId } : {}),
    ...(isolationRootDir ? { isolationRootDir } : {}),
  });
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isSyntheticClaudeThreadId(value: string): boolean {
  return value.startsWith("claude-thread-");
}

// Claude hook system messages can carry transient session ids; only durable
// conversation messages should advance the resumable provider cursor.
function hasDurableClaudeSessionId(message: SDKMessage): boolean {
  if (message.type !== "system") {
    return true;
  }

  return (
    message.subtype !== "hook_started" &&
    message.subtype !== "hook_progress" &&
    message.subtype !== "hook_response"
  );
}

function toMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.length > 0) {
    return cause.message;
  }
  return fallback;
}

type ClaudeAutoModeModelResolution =
  | { readonly status: "matched"; readonly model: ModelInfo }
  | { readonly status: "absent" }
  | { readonly status: "conflicting" };

function stripSupportedClaudeContextWindowQualifier(modelId: string): string {
  const qualifier = getClaudeContextWindowSuffix(modelId);
  return qualifier && Object.hasOwn(CLAUDE_CONTEXT_WINDOW_MAX_TOKENS, qualifier)
    ? stripClaudeContextWindowSuffix(modelId)
    : modelId;
}

function claudeModelIdentifiers(model: ModelInfo): ReadonlyArray<string> {
  return model.resolvedModel === undefined ? [model.value] : [model.value, model.resolvedModel];
}

function resolveClaudeAutoModeModel(
  discoveredModels: ReadonlyArray<ModelInfo>,
  requestedModelIds: ReadonlySet<string>,
): ClaudeAutoModeModelResolution {
  const exactMatch = discoveredModels.find((model) =>
    claudeModelIdentifiers(model).some((identifier) => requestedModelIds.has(identifier)),
  );
  if (exactMatch) {
    return { status: "matched", model: exactMatch };
  }

  const unqualifiedRequestedModelIds = new Set(
    [...requestedModelIds].filter(
      (modelId) => stripSupportedClaudeContextWindowQualifier(modelId) === modelId,
    ),
  );
  const normalizedMatches = discoveredModels.filter((model) =>
    claudeModelIdentifiers(model).some((identifier) =>
      unqualifiedRequestedModelIds.has(stripSupportedClaudeContextWindowQualifier(identifier)),
    ),
  );
  const firstMatch = normalizedMatches[0];
  if (!firstMatch) {
    return { status: "absent" };
  }
  if (normalizedMatches.some((model) => model.supportsAutoMode !== firstMatch.supportsAutoMode)) {
    return { status: "conflicting" };
  }
  return { status: "matched", model: firstMatch };
}

function toError(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(toMessage(cause, fallback));
}

function normalizeClaudeStreamMessages(cause: Cause.Cause<Error>): ReadonlyArray<string> {
  const errors = Cause.prettyErrors(cause)
    .map((error) => error.message.trim())
    .filter((message) => message.length > 0);
  if (errors.length > 0) {
    return errors;
  }

  const squashed = toMessage(Cause.squash(cause), "").trim();
  return squashed.length > 0 ? [squashed] : [];
}

function isClaudeInterruptedMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("all fibers interrupted without error") ||
    normalized.includes("request was aborted") ||
    normalized.includes("interrupted by user")
  );
}

function isClaudeInterruptedCause(cause: Cause.Cause<Error>): boolean {
  return (
    Cause.hasInterruptsOnly(cause) ||
    normalizeClaudeStreamMessages(cause).some(isClaudeInterruptedMessage)
  );
}

function messageFromClaudeStreamCause(cause: Cause.Cause<Error>, fallback: string): string {
  return normalizeClaudeStreamMessages(cause)[0] ?? fallback;
}

function interruptionMessageFromClaudeCause(cause: Cause.Cause<Error>): string {
  const message = messageFromClaudeStreamCause(cause, "Claude runtime interrupted.");
  return isClaudeInterruptedMessage(message) ? "Claude runtime interrupted." : message;
}

// SIGINT (130) and SIGTERM (143) are graceful stop requests, not crashes. When the
// Claude subprocess receives one from outside our own stop path (an idle reaper, the
// OS, or a parent process tearing the process group down), the SDK stream throws
// "Claude Code process exited with code 143". Treat that as a suspend-and-resume,
// not a hard failure with an error toast. SIGKILL (137) is intentionally excluded:
// it usually signals an OOM/forced kill that is worth surfacing.
const CLAUDE_BENIGN_TERMINATION_EXIT_CODES = new Set([130, 143]);

const CLAUDE_BENIGN_TERMINATION_MESSAGE =
  "Claude runtime stopped and will resume on your next message.";

function isClaudeBenignTerminationMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  const exitCode = normalized.match(/exited with code (\d+)/)?.[1];
  if (exitCode !== undefined) {
    return CLAUDE_BENIGN_TERMINATION_EXIT_CODES.has(Number.parseInt(exitCode, 10));
  }
  return normalized.includes("signal sigterm") || normalized.includes("signal sigint");
}

function isClaudeBenignTerminationCause(cause: Cause.Cause<Error>): boolean {
  return normalizeClaudeStreamMessages(cause).some(isClaudeBenignTerminationMessage);
}

function isClaudeMissingResumeConversationCause(cause: Cause.Cause<Error>): boolean {
  return normalizeClaudeStreamMessages(cause).some((message) =>
    message.toLowerCase().includes("no conversation found with session id"),
  );
}

function resultErrorsText(result: SDKResultMessage): string {
  return "errors" in result && Array.isArray(result.errors)
    ? result.errors.join(" ").toLowerCase()
    : "";
}

function isInterruptedResult(result: SDKResultMessage): boolean {
  const errors = resultErrorsText(result);
  if (errors.includes("interrupt")) {
    return true;
  }

  return (
    result.subtype === "error_during_execution" &&
    result.is_error === false &&
    (errors.includes("request was aborted") ||
      errors.includes("interrupted by user") ||
      errors.includes("aborted"))
  );
}

function hasPendingUserInterrupt(context: ClaudeSessionContext): boolean {
  const activeTurnId = context.turnState?.turnId;
  return activeTurnId !== undefined && context.interruptRequestedTurnId === activeTurnId;
}

// An expired login this session can refresh and has not yet retried this turn.
function canRetryExpiredLogin(
  context: ClaudeSessionContext,
  error: ClaudeTurnErrorCode,
  httpStatus: number | undefined,
): boolean {
  return (
    context.credentialRefresh !== undefined &&
    context.turnState !== undefined &&
    context.turnState.authRefreshRetried !== true &&
    isClaudeExpiredLoginError(error, httpStatus) &&
    claudeLoginIsRefreshable(context.credentialRefresh.env)
  );
}

function asRuntimeItemId(value: string): RuntimeItemId {
  return RuntimeItemId.makeUnsafe(value);
}

// What one SDK result reports for its main loop: the normalized usage, its
// processed tokens (undefined when unknown) and its cache reads.
function claudeResultLegUsage(context: ClaudeSessionContext, result: SDKResultMessage | undefined) {
  const snapshot = normalizeClaudeTokenUsage(result?.usage, claudeEffectiveContextBudget(context));
  const reportedZeroUsage =
    result?.usage?.input_tokens === 0 &&
    result.usage.output_tokens === 0 &&
    (result.usage.cache_creation_input_tokens ?? 0) === 0 &&
    (result.usage.cache_read_input_tokens ?? 0) === 0;
  const cacheReadTokens = result?.usage?.cache_read_input_tokens;
  return {
    snapshot,
    processedTokens:
      snapshot?.totalProcessedTokens ?? snapshot?.usedTokens ?? (reportedZeroUsage ? 0 : undefined),
    cacheReadTokens:
      snapshot !== undefined &&
      typeof cacheReadTokens === "number" &&
      Number.isFinite(cacheReadTokens)
        ? Math.max(0, Math.round(cacheReadTokens))
        : undefined,
  };
}

function claudeEffectiveContextBudget(context: ClaudeSessionContext): number | undefined {
  return resolveClaudeEffectiveContextBudget(
    context.lastKnownAutoCompactThreshold,
    context.currentAutoCompactWindow,
    context.lastKnownContextWindow,
  );
}

// Safeguard reroutes (e.g. Fable 5 refusal -> Opus fallback) stream as an
// untyped system message; match it structurally so SDK type drift stays inert.
interface ClaudeModelRefusalFallback {
  readonly originalModel: string;
  readonly fallbackModel: string;
  readonly content?: string;
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function readClaudeModelRefusalFallback(message: unknown): ClaudeModelRefusalFallback | undefined {
  if (!message || typeof message !== "object") {
    return undefined;
  }
  const record = message as {
    type?: unknown;
    subtype?: unknown;
    original_model?: unknown;
    fallback_model?: unknown;
    originalModel?: unknown;
    fallbackModel?: unknown;
    content?: unknown;
  };
  if (record.type !== "system" || record.subtype !== "model_refusal_fallback") {
    return undefined;
  }
  // Claude Agent SDK 0.3.x emits snake_case fields. Accept camelCase too so a
  // future typed SDK projection cannot silently disable reroute protection.
  const originalModel =
    readNonEmptyString(record.original_model) ?? readNonEmptyString(record.originalModel);
  const fallbackModel =
    readNonEmptyString(record.fallback_model) ?? readNonEmptyString(record.fallbackModel);
  if (!originalModel || !fallbackModel) {
    return undefined;
  }
  return {
    originalModel,
    fallbackModel,
    ...(typeof record.content === "string" && record.content.trim().length > 0
      ? { content: record.content }
      : {}),
  };
}

// Git and published-change notifications stream as untyped system messages;
// match structurally so SDK type drift stays inert.
interface ClaudeVcsStateChange {
  readonly kind?: string;
  readonly cwd?: string;
}

function readClaudeVcsStateChange(message: unknown): ClaudeVcsStateChange | undefined {
  if (!message || typeof message !== "object") {
    return undefined;
  }
  const record = message as {
    type?: unknown;
    subtype?: unknown;
    kind?: unknown;
    cwd?: unknown;
  };
  if (record.type !== "system") {
    return undefined;
  }
  if (record.subtype === "code_change_published") {
    // Claude's publication fields are scraped, unverified hints. Trigger the
    // existing repo-scoped Git/forge lookup without trusting its URL or branch.
    return { kind: "code_change_published" };
  }
  if (record.subtype !== "vcs_state_changed") {
    return undefined;
  }
  const kind = readNonEmptyString(record.kind);
  const cwd = readNonEmptyString(record.cwd);
  return {
    ...(kind !== undefined ? { kind } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
  };
}

const DEFAULT_WORKFLOW_RUNTIME_POLL_INTERVAL_MS = 2_000;
// Synthetic description for poller-emitted task.progress events; consumers key
// off payload.workflowAgents, not this text.
const WORKFLOW_AGENTS_PROGRESS_DESCRIPTION = "Workflow agents";

function resolveSelectedClaudeThinkingToggle(
  model: string | null | undefined,
  selectedThinking: boolean | null | undefined,
  caps: ModelCapabilities = getModelCapabilities("claudeAgent", model),
): boolean | undefined {
  if (typeof selectedThinking !== "boolean") {
    return undefined;
  }
  return caps.supportsThinkingToggle ? selectedThinking : undefined;
}

function asCanonicalTurnId(value: TurnId): TurnId {
  return value;
}

// Task events belong to the turn that started the task, falling back to the
// active turn for tasks this session never saw start.
function taskTurnIdField(
  context: Pick<ClaudeSessionContext, "taskTurnIds" | "turnState">,
  taskId: string,
): { readonly turnId?: TurnId } {
  const turnId =
    context.taskTurnIds.get(taskId) ??
    (context.turnState ? asCanonicalTurnId(context.turnState.turnId) : undefined);
  return turnId ? { turnId } : {};
}

function asRuntimeRequestId(value: ApprovalRequestId): RuntimeRequestId {
  return RuntimeRequestId.makeUnsafe(value);
}

function toPermissionMode(value: unknown): PermissionMode | undefined {
  switch (value) {
    case "default":
    case "acceptEdits":
    case "bypassPermissions":
    case "plan":
    case "dontAsk":
      return value;
    default:
      return undefined;
  }
}

// CLI metadata is authoritative. Keep legacy fallbacks only for fields older CLIs omit.
function claudeModelCapabilities(model: ModelInfo): ModelCapabilities {
  const base = getModelCapabilities(PROVIDER, model.resolvedModel ?? model.value);
  const apiEfforts = model.supportsEffort === false ? [] : model.supportedEffortLevels;
  // The CLI lists levels without its default. Keep the catalog default, which an unset
  // effort resolves to, or menus show the first level while the default is dropped.
  const defaultEffort = getDefaultEffort(base);
  const nativeEfforts: EffortOption[] | undefined = apiEfforts?.map((value) => ({
    value,
    label:
      base.reasoningEffortLevels.find((level) => level.value === value)?.label ??
      (value === "xhigh" ? "Extra High" : value.charAt(0).toUpperCase() + value.slice(1)),
    controlSource: "api-effort",
    ...(value === defaultEffort ? { isDefault: true as const } : {}),
  }));
  const modes = nativeEfforts?.length
    ? base.reasoningEffortLevels.filter((level) =>
        level.controlSource === "provider-setting"
          ? level.apiEffortValue !== undefined &&
            apiEfforts?.some((value) => value === level.apiEffortValue)
          : level.controlSource === "prompt-prefix" && model.supportsAdaptiveThinking !== true,
      )
    : [];
  return {
    ...base,
    ...(nativeEfforts !== undefined
      ? {
          reasoningEffortLevels: [...nativeEfforts, ...modes],
          promptInjectedEffortLevels: modes
            .filter((level) => level.controlSource === "prompt-prefix")
            .map((level) => level.value),
        }
      : {}),
    ...(typeof model.supportsFastMode === "boolean"
      ? { supportsFastMode: model.supportsFastMode }
      : {}),
    ...(model.supportsAdaptiveThinking === true ? { supportsThinkingToggle: false } : {}),
  };
}

type ClaudeSelection = Extract<ModelSelection, { provider: "claudeAgent" }>;

function claudeCatalogSelection(
  models: ReadonlyArray<ModelInfo> | undefined,
  model: string,
  apiModelId?: string,
): ClaudeAutoModeModelResolution {
  if (!models) return { status: "absent" };
  if (apiModelId !== undefined && apiModelId !== model) {
    const dispatched = resolveClaudeAutoModeModel(models, new Set([apiModelId]));
    if (dispatched.status !== "absent") return dispatched;
  }
  return resolveClaudeAutoModeModel(models, new Set([model]));
}

function claudeDispatchSelection(selection: ClaudeSelection, nativeModel: ModelInfo | undefined) {
  const resolvedModel = nativeModel?.resolvedModel ?? nativeModel?.value ?? selection.model;
  const capabilities = nativeModel
    ? claudeModelCapabilities(nativeModel)
    : getModelCapabilities(PROVIDER, selection.model);
  const requestedWindow = normalizeClaudeModelOptions(
    resolvedModel,
    selection.options,
    capabilities,
  )?.autoCompactWindow;
  const useResolvedExtendedModel =
    nativeModel !== undefined &&
    getClaudeContextWindowSuffix(selection.model) === null &&
    (requestedWindow === "400k" || requestedWindow === "1m");
  return {
    capabilities,
    apiModelId: resolveApiModelId(
      useResolvedExtendedModel ? { ...selection, model: resolvedModel } : selection,
    ),
    autoCompactWindow: resolveSelectedClaudeAutoCompactWindow(resolvedModel, requestedWindow),
  };
}

function validateClaudeLiveAutoCompactWindow(
  requested: number | undefined,
  current: number | undefined,
): Effect.Effect<void, ProviderAdapterValidationError> {
  if (requested === current) return Effect.void;
  return Effect.fail(
    new ProviderAdapterValidationError({
      provider: PROVIDER,
      operation: "session/reconfigure",
      issue:
        "Claude's auto-compact setting requires an idle session restart with resume before sending.",
    }),
  );
}

function permitsClaudeMaxFallback(nativeModel: ModelInfo | undefined): boolean {
  return nativeModel?.supportsEffort !== false && nativeModel?.supportedEffortLevels === undefined;
}

function validateClaudeEffort(
  nativeModel: ModelInfo | undefined,
  model: string,
  requestedEffort: string | null,
  capabilities: ModelCapabilities,
  operation: "startSession" | "sendTurn",
): Effect.Effect<void, ProviderAdapterValidationError> {
  if (
    requestedEffort &&
    nativeModel &&
    !hasEffortLevel(capabilities, requestedEffort) &&
    (nativeModel.supportsEffort === false || nativeModel.supportedEffortLevels !== undefined)
  ) {
    return Effect.fail(
      new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation,
        issue: `The Claude CLI does not support effort "${requestedEffort}" for model "${model}". Refresh the model list and select a supported level.`,
      }),
    );
  }
  return Effect.void;
}

function mapClaudeModelInfo(model: ModelInfo): ProviderListModelsResult["models"][number] {
  const caps = claudeModelCapabilities(model);
  const optionDescriptors = getProviderOptionDescriptors({ provider: PROVIDER, caps });
  const hasNativeEfforts =
    model.supportsEffort === false || model.supportedEffortLevels !== undefined;
  return {
    slug: model.value,
    ...(model.resolvedModel ? { resolvedModel: model.resolvedModel } : {}),
    name: model.displayName,
    ...(optionDescriptors.length > 0 ? { optionDescriptors } : {}),
    ...(hasNativeEfforts
      ? {
          supportedReasoningEfforts: caps.reasoningEffortLevels.map(({ value, label }) => ({
            value,
            label,
          })),
        }
      : {}),
    ...(typeof model.supportsFastMode === "boolean"
      ? { supportsFastMode: model.supportsFastMode }
      : {}),
    ...(model.supportsAdaptiveThinking === true ? { supportsThinkingToggle: false } : {}),
    ...(typeof model.supportsAutoMode === "boolean"
      ? { supportsAutoMode: model.supportsAutoMode }
      : {}),
  };
}

function readClaudeResumeState(resumeCursor: unknown): ClaudeResumeState | undefined {
  if (!resumeCursor || typeof resumeCursor !== "object") {
    return undefined;
  }
  const cursor = resumeCursor as {
    threadId?: unknown;
    resume?: unknown;
    sessionId?: unknown;
    resumeSessionAt?: unknown;
    turnBoundaries?: unknown;
    turnCount?: unknown;
    trackedTasks?: unknown;
    processedTokenTotal?: unknown;
    tokenAccountingVersion?: unknown;
    claudeCache?: unknown;
  };

  const threadIdCandidate = typeof cursor.threadId === "string" ? cursor.threadId : undefined;
  const threadId =
    threadIdCandidate && !isSyntheticClaudeThreadId(threadIdCandidate)
      ? ThreadId.makeUnsafe(threadIdCandidate)
      : undefined;
  const resumeCandidate =
    typeof cursor.resume === "string"
      ? cursor.resume
      : typeof cursor.sessionId === "string"
        ? cursor.sessionId
        : undefined;
  const resume = resumeCandidate && isUuid(resumeCandidate) ? resumeCandidate : undefined;
  const resumeSessionAt =
    typeof cursor.resumeSessionAt === "string" ? cursor.resumeSessionAt : undefined;
  const turnBoundaries = parseClaudeTurnBoundaries(cursor.turnBoundaries);
  const turnCountValue = typeof cursor.turnCount === "number" ? cursor.turnCount : undefined;
  const trackedTasks = parseClaudeTrackedTasks(cursor.trackedTasks);
  const processedTokenTotal =
    typeof cursor.processedTokenTotal === "number" &&
    Number.isSafeInteger(cursor.processedTokenTotal) &&
    cursor.processedTokenTotal >= 0
      ? cursor.processedTokenTotal
      : undefined;

  return {
    ...(Schema.is(ClaudeCacheObservation)(cursor.claudeCache) &&
    cursor.claudeCache.nativeSessionId === resume
      ? { claudeCache: cursor.claudeCache }
      : {}),
    ...(threadId ? { threadId } : {}),
    ...(resume ? { resume } : {}),
    ...(resumeSessionAt ? { resumeSessionAt } : {}),
    ...(turnBoundaries.length > 0 ? { turnBoundaries } : {}),
    ...(turnCountValue !== undefined && Number.isInteger(turnCountValue) && turnCountValue >= 0
      ? { turnCount: turnCountValue }
      : {}),
    ...(trackedTasks.length > 0 ? { trackedTasks } : {}),
    ...(processedTokenTotal !== undefined && cursor.tokenAccountingVersion === 1
      ? { processedTokenTotal, tokenAccountingVersion: 1 as const }
      : {}),
  };
}

function withoutProcessedTokenTotal(snapshot: ThreadTokenUsageSnapshot): ThreadTokenUsageSnapshot {
  const { totalProcessedTokens: _totalProcessedTokens, ...contextUsage } = snapshot;
  return contextUsage;
}

function invalidateClaudeCache(context: ClaudeSessionContext): void {
  delete context.cacheObservation;
  delete context.cacheRequestStartedAt;
  context.hasObservedCacheRequest = false;
  if (context.lastKnownTokenUsage?.claudeCache) {
    const { claudeCache: _claudeCache, ...usage } = context.lastKnownTokenUsage;
    context.lastKnownTokenUsage = usage;
  }
}

function syncClaudeCacheResumeCursor(context: ClaudeSessionContext): void {
  const { claudeCache: _previous, ...resumeCursor } = context.session.resumeCursor as Record<
    string,
    unknown
  >;
  // Cache observations can precede the first SDK message. Preserve the saved
  // transcript counters rather than deriving them from unloaded local turns.
  context.session = {
    ...context.session,
    resumeCursor: {
      ...resumeCursor,
      ...(context.cacheObservation ? { claudeCache: context.cacheObservation } : {}),
    },
  };
}

function hasActiveClaudeRuntimeWork(context: ClaudeSessionContext): boolean {
  return (
    context.turnState !== undefined ||
    context.knownBackgroundTaskIds.size > 0 ||
    context.liveWorkflowTaskIds.size > 0 ||
    context.pendingApprovals.size > 0 ||
    context.pendingUserInputs.size > 0 ||
    Array.from(context.subagentRuns.values()).some((run) => run.context.turnState !== undefined)
  );
}

// Persistent TODOs block compaction but survive restart through the resume cursor.
function hasActiveClaudeCompactionWork(context: ClaudeSessionContext): boolean {
  return hasActiveClaudeRuntimeWork(context) || hasUnfinishedClaudeTasks(context.trackedTasks);
}

// Claude Code stopped offering its own task-list tools to current models; the
// turn plan now arrives through Synara's gateway tool under the SDK's MCP name.
const CLAUDE_SYNARA_UPDATE_PLAN_TOOL_NAME = `mcp__${SYNARA_MCP_SERVER_NAME}__${SYNARA_UPDATE_PLAN_TOOL_NAME}`;

function classifyToolItemType(toolName: string): CanonicalItemType {
  if (toolName === CLAUDE_SYNARA_UPDATE_PLAN_TOOL_NAME) {
    return "plan";
  }
  const normalized = toolName.toLowerCase();
  // Claude SDK qualifies MCP tools as mcp__<server>__<tool>. Match the exact
  // terminal tool name before server names and broad edit/image checks interfere.
  const mcpSeparator = toolName.startsWith("mcp__") ? toolName.indexOf("__", "mcp__".length) : -1;
  const nativeToolName =
    mcpSeparator > "mcp__".length ? toolName.slice(mcpSeparator + 2) : toolName;
  if (isImageGenerationToolName(nativeToolName)) {
    return "image_generation";
  }
  if (
    normalized === "todowrite" ||
    normalized.includes("todo") ||
    normalized === "taskcreate" ||
    normalized === "taskupdate" ||
    normalized === "taskget" ||
    normalized === "tasklist"
  ) {
    return "plan";
  }
  // Subagent launches are Claude's own tools. An MCP tool whose server or name
  // merely mentions "agent" never carries subagent routing data, so it would
  // render as an unrouted agent task instead of a plain tool call.
  const isMcpTool = mcpSeparator > "mcp__".length;
  if (!isMcpTool && normalized.includes("agent")) {
    return "collab_agent_tool_call";
  }
  if (
    normalized === "task" ||
    normalized === "agent" ||
    normalized.includes("subagent") ||
    normalized.includes("sub-agent")
  ) {
    return "collab_agent_tool_call";
  }
  if (
    normalized.includes("bash") ||
    normalized.includes("command") ||
    normalized.includes("shell") ||
    normalized.includes("terminal")
  ) {
    return "command_execution";
  }
  if (
    normalized.includes("edit") ||
    normalized.includes("write") ||
    normalized.includes("file") ||
    normalized.includes("patch") ||
    normalized.includes("replace") ||
    normalized.includes("create") ||
    normalized.includes("delete")
  ) {
    return "file_change";
  }
  if (normalized.includes("mcp")) {
    return "mcp_tool_call";
  }
  if (normalized.includes("websearch") || normalized.includes("web search")) {
    return "web_search";
  }
  if (normalized.includes("image")) {
    return "image_view";
  }
  return "dynamic_tool_call";
}

function isReadOnlyToolName(toolName: string): boolean {
  const normalized = toolName.toLowerCase();
  return (
    normalized === "read" ||
    normalized.includes("read file") ||
    normalized.includes("view") ||
    normalized.includes("grep") ||
    normalized.includes("glob") ||
    normalized.includes("search")
  );
}

function classifyRequestType(toolName: string): CanonicalRequestType {
  // MCP tools are always generic tool approvals, whatever their names contain
  // ("search", "create_file", "run_command"): a command or file kind would let
  // "Always allow this session" on one MCP tool widen the whole session.
  if (toolName.startsWith("mcp__")) {
    return "tool_approval";
  }
  if (isReadOnlyToolName(toolName)) {
    return "file_read_approval";
  }
  const itemType = classifyToolItemType(toolName);
  // Everything else — MCP tools, subagent launches, plain built-ins — is a generic
  // tool approval. This must be the canonical request type, not an item-type string:
  // the request kind mapping is keyed on approval types, and an unmapped value makes
  // the approval unrenderable, which hangs the turn with no way to respond.
  return itemType === "command_execution"
    ? "command_execution_approval"
    : itemType === "file_change"
      ? "file_change_approval"
      : "tool_approval";
}

function summarizeToolRequest(
  toolName: string,
  input: Record<string, unknown>,
  serializedInput = JSON.stringify(input),
): string {
  const commandValue = input.command ?? input.cmd;
  const command = typeof commandValue === "string" ? commandValue : undefined;
  if (command && command.trim().length > 0) {
    // Truncation can land on a space or newline even after trimming the full
    // command. Runtime-event display metadata must itself end trimmed.
    return `${toolName}: ${command.trim().slice(0, 400).trimEnd()}`;
  }
  if (serializedInput.length <= 400) {
    return `${toolName}: ${serializedInput}`;
  }
  return `${toolName}: ${serializedInput.slice(0, 397)}...`;
}

// Tools whose result is surfaced through a dedicated runtime channel — AskUserQuestion
// via the user-input request flow, ExitPlanMode via the proposed-plan flow — must NOT
// also emit a generic tool-call lifecycle item, or the timeline shows a redundant
// "ToolName: {json}" row alongside the real interaction surface.
function isClientSurfacedClaudeTool(toolName: string): boolean {
  return toolName === "AskUserQuestion" || toolName === "ExitPlanMode";
}

// SDK system subtypes that are Claude's own bookkeeping, footer toasts or
// housekeeping. Claude Code keeps them out of the transcript (toasts, debug-only
// lines), so they never become transcript rows here either. Includes subtypes
// newer CLIs emit that the SDK types do not list yet.
const QUIET_CLAUDE_SYSTEM_SUBTYPES: ReadonlySet<string> = new Set([
  "notification",
  "memory_recall",
  "memory_saved",
  "session_state_changed",
  "worker_shutting_down",
  "elicitation_complete",
  "control_request_progress",
  "plugin_install",
  "turn_duration",
  "agents_killed",
  "permission_retry",
]);

// SDK events about missing context or session data need a visible warning.
const CLAUDE_DATA_WARNINGS: ReadonlyMap<string, string> = new Map([
  ["mirror_error", "Claude could not sync part of this session's transcript."],
  ["instruction_size_warning", "Some Claude instructions exceeded the size limit."],
  ["session_writes_lost", "Claude reported that some session data could not be saved."],
  ["file_attachments_missing", "Claude reported that some file attachments are missing."],
]);

export function isQuietClaudeSystemSubtype(subtype: string): boolean {
  return QUIET_CLAUDE_SYSTEM_SUBTYPES.has(subtype) || subtype.startsWith("ui_");
}

// Stable per-call identity stamped on every tool lifecycle event's data so the client
// can collapse started/updated/completed (and dedupe parallel calls) by tool-call id
// instead of relying on row adjacency. Mirrors the shape other adapters emit (Pi/Grok).
function toolLifecycleEventData(
  tool: Pick<ToolInFlight, "itemId" | "toolName" | "input">,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    toolCallId: tool.itemId,
    callId: tool.itemId,
    toolName: tool.toolName,
    input: tool.input,
    ...(tool.toolName === "Task" || tool.toolName === "Agent" ? subagentReceiverData(tool) : {}),
    ...extra,
  };
}

// Receiver identity for the shared subagent-thread machinery: ingestion spawns a
// child thread per receiverThreadId on collab_agent_tool_call items and titles it
// from these hints (see extractSubagentIdentityHints in @synara/shared/subagents).
function subagentReceiverData(
  tool: Pick<ToolInFlight, "itemId" | "input">,
): Record<string, unknown> {
  const {
    subagent_type: subagentType,
    description,
    prompt,
    model,
    run_in_background: runInBackground,
  } = tool.input;
  const effort =
    typeof subagentType === "string" ? claudeWorkerEffortFromSubagentType(subagentType) : undefined;
  return {
    receiverThreadId: tool.itemId,
    ...(typeof subagentType === "string" ? { agentType: subagentType } : {}),
    ...(typeof description === "string" ? { nickname: description } : {}),
    ...(typeof prompt === "string" ? { prompt } : {}),
    ...(typeof model === "string" ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(runInBackground === true ? { background: true } : {}),
  };
}

function titleForTool(itemType: CanonicalItemType): string {
  switch (itemType) {
    case "plan":
      return "Plan";
    case "command_execution":
      return "Command run";
    case "file_change":
      return "File change";
    case "mcp_tool_call":
      return "MCP tool call";
    case "collab_agent_tool_call":
      return "Subagent task";
    case "web_search":
      return "Web search";
    case "image_view":
      return "Image view";
    case "image_generation":
      return "Image generation";
    case "dynamic_tool_call":
      return "Tool call";
    default:
      return "Item";
  }
}

const SUPPORTED_CLAUDE_IMAGE_MIME_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const CLAUDE_SETTING_SOURCES = [
  "user",
  "project",
  "local",
] as const satisfies ReadonlyArray<SettingSource>;
const CLAUDE_CONTEXT_USAGE_TIMEOUT_MS = 1_000;
// The SDK's interrupt resolves only once the CLI acknowledges it; a wedged CLI
// would otherwise stall the caller (and the provider command reactor) forever.
const CLAUDE_INTERRUPT_TIMEOUT = Duration.seconds(10);
// Moving foreground work aside for a steer is best effort: the steer is already
// queued, so a wedged CLI must not hold the stream handler that requested it.
const CLAUDE_STEER_BACKGROUND_TIMEOUT = Duration.seconds(10);
export const buildEmbeddedClaudeSystemPromptAppend = (
  gatewayControlAvailable: boolean,
  enableComputerControl = false,
) =>
  [
    "Running inside Synara (embeds Claude Agent SDK); do not present the host app as Claude Code unless explicitly asked.",
    "Treat cwd as the active workspace and inspect local files before asking where to look.",
    "Do the work yourself by default; spawn subagents only when asked or when independent tasks clearly benefit from parallelism (they share usage limits). Set the Agent `model` parameter and pick worker-low, worker-medium, worker-high, or worker-xhigh per task complexity (honor explicit user model/effort verbatim).",
    renderSynaraHarnessPolicy({
      gatewayControlAvailable,
      enableComputerControl,
      automationAuthoring: "tool-descriptions",
    }),
  ].join("\n");

const CLAUDE_WORKER_EFFORT_TIERS = ["low", "medium", "high", "xhigh"] as const;
const CLAUDE_WORKER_PROMPT =
  "You are a general-purpose worker agent. Complete the assigned task end to end with the available tools, then return a concise report covering what you did, key findings, and any remaining risks.";

function claudeWorkerEffortFromSubagentType(subagentType: string): string | undefined {
  return (CLAUDE_WORKER_EFFORT_TIERS as readonly string[]).find(
    (tier) => subagentType === `worker-${tier}`,
  );
}

function claudeSubagentSteerContext(message: string): string {
  return `The user sent you a message mid-task: ${message}. Address it and adjust your work accordingly.`;
}

function buildClaudeSdkSubagents(): Record<string, AgentDefinition> {
  const agents: Record<string, AgentDefinition> = {};

  for (const alias of getAgentMentionAliases("claudeAgent")) {
    if (alias.kind !== "claude-subagent" || agents[alias.agentName]) {
      continue;
    }

    agents[alias.agentName] = {
      description: alias.description,
      prompt: alias.prompt,
      ...(alias.tools ? { tools: [...alias.tools] } : {}),
      ...(alias.disallowedTools ? { disallowedTools: [...alias.disallowedTools] } : {}),
      ...(alias.model ? { model: alias.model } : {}),
    };
  }

  // Effort-tier worker variants: the Agent tool input has a `model` param but no
  // effort param, so effort is selected by picking the matching worker type.
  // Model stays unset (inherit) so the tool's `model` input composes with it.
  for (const tier of CLAUDE_WORKER_EFFORT_TIERS) {
    const agentName = `worker-${tier}`;
    if (agents[agentName]) {
      continue;
    }
    agents[agentName] = {
      description: `General-purpose worker at ${tier} reasoning effort; choose per task complexity`,
      prompt: CLAUDE_WORKER_PROMPT,
      effort: tier,
    };
  }

  return agents;
}

function isClaudeCompactionCommand(text: string | undefined): boolean {
  return /^\/compact(?:\s|$)/.test(text?.trim() ?? "");
}

// `/name` followed by whitespace or end of input. A path such as `/Users/me/x`
// continues with another slash and stays ordinary model input. When the session
// reported its commands, `/etc is odd` stays model input too; without that list
// (startup race, discovery failure) the shape alone decides.
function isClaudeNativeSlashCommand(
  text: string | undefined,
  nativeCommandNames?: ReadonlySet<string>,
): boolean {
  const name = /^\/([a-z][\w:-]*)(?:\s|$)/i.exec(text?.trim() ?? "")?.[1];
  if (name === undefined) return false;
  if (nativeCommandNames === undefined || nativeCommandNames.size === 0) return true;
  return nativeCommandNames.has(name) || isClaudeCompactionCommand(text);
}

function buildPromptText(
  input: ProviderSendTurnInput,
  nativeCommandNames?: ReadonlySet<string>,
  modelCapabilities?: ModelCapabilities,
): string {
  // Native slash commands (`/compact`, `/design`, plugin commands) must start
  // the payload, including in Plan mode or with a prompt-based effort option.
  // A prefix turns them into model input, which the model cannot invoke.
  if (isClaudeNativeSlashCommand(input.input, nativeCommandNames)) return input.input!.trim();
  const basePrompt = buildClaudeSubagentPrompt(input.input?.trim() ?? "").prompt;
  const rawEffort =
    input.modelSelection?.provider === "claudeAgent" ? input.modelSelection.options?.effort : null;
  const requestedEffort = trimOrNull(rawEffort);
  const claudeModel =
    input.modelSelection?.provider === "claudeAgent" ? input.modelSelection.model : undefined;
  const caps = modelCapabilities ?? getModelCapabilities("claudeAgent", claudeModel);
  const promptEffort =
    requestedEffort === "ultrathink" && caps.promptInjectedEffortLevels.includes("ultrathink")
      ? "ultrathink"
      : requestedEffort && hasEffortLevel(caps, requestedEffort)
        ? requestedEffort
        : null;
  return withProviderPlanModePrompt({
    text: applyClaudePromptEffortPrefix(basePrompt, promptEffort),
    interactionMode: input.interactionMode,
  });
}

function buildUserMessage(input: {
  readonly sdkContent: Array<Record<string, unknown>>;
}): SDKUserMessage {
  return {
    type: "user",
    session_id: "",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: input.sdkContent,
    },
  } as unknown as SDKUserMessage;
}

function buildClaudeImageContentBlock(input: {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}): Record<string, unknown> {
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: input.mimeType,
      data: Buffer.from(input.bytes).toString("base64"),
    },
  };
}

function buildUserMessageEffect(
  input: ProviderSendTurnInput,
  dependencies: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly attachmentsDir: string;
    readonly nativeCommandNames?: ReadonlySet<string> | undefined;
    readonly modelCapabilities?: ModelCapabilities | undefined;
  },
): Effect.Effect<SDKUserMessage, ProviderAdapterRequestError> {
  return Effect.gen(function* () {
    const text = buildPromptText(
      input,
      dependencies.nativeCommandNames,
      dependencies.modelCapabilities,
    );
    const sdkContent: Array<Record<string, unknown>> = [];

    if (text.length > 0) {
      sdkContent.push({ type: "text", text });
    }

    for (const attachment of input.attachments ?? []) {
      if (attachment.type !== "image") {
        continue;
      }

      if (!SUPPORTED_CLAUDE_IMAGE_MIME_TYPES.has(attachment.mimeType.toLowerCase())) {
        continue;
      }

      const attachmentPath = resolveProviderAttachmentPath({
        attachmentsDir: dependencies.attachmentsDir,
        attachment,
      });
      if (!attachmentPath) {
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "turn/start",
          detail: `Invalid attachment id '${attachment.id}'.`,
        });
      }

      const bytes = yield* dependencies.fileSystem.readFile(attachmentPath).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "turn/start",
              detail: toMessage(cause, "Failed to read attachment file."),
              cause,
            }),
        ),
      );

      sdkContent.push(
        buildClaudeImageContentBlock({
          mimeType: attachment.mimeType.toLowerCase(),
          bytes,
        }),
      );
    }

    const fileBlock = buildFileAttachmentsPromptBlock({
      attachments: input.attachments,
      attachmentsDir: dependencies.attachmentsDir,
      include: "all-files",
      includeImage: (attachment) =>
        !SUPPORTED_CLAUDE_IMAGE_MIME_TYPES.has(attachment.mimeType.toLowerCase()),
    });
    if (fileBlock) {
      sdkContent.push({ type: "text", text: fileBlock });
    }

    return buildUserMessage({ sdkContent });
  });
}

function turnStatusFromResult(result: SDKResultMessage): ProviderRuntimeTurnStatus {
  if (result.subtype === "success") {
    return result.is_error === true ? "failed" : "completed";
  }

  const errors = resultErrorsText(result);
  if (isInterruptedResult(result)) {
    return "interrupted";
  }
  if (errors.includes("cancel")) {
    return "cancelled";
  }
  return "failed";
}

function claudeFastModeSignature(message: {
  readonly fast_mode_state?: string | undefined;
  readonly fast_mode_disabled_reason?: string | undefined;
}): string | undefined {
  return message.fast_mode_state === undefined
    ? undefined
    : `${message.fast_mode_state}:${message.fast_mode_disabled_reason ?? ""}`;
}

function nativeProviderRefs(
  context: ClaudeSessionContext,
  options?: {
    readonly providerItemId?: string | undefined;
  },
): NonNullable<ProviderRuntimeEvent["providerRefs"]> {
  return {
    ...context.subagentRefs,
    ...(options?.providerItemId
      ? { providerItemId: ProviderItemId.makeUnsafe(options.providerItemId) }
      : {}),
  };
}

// True while a steer queued into the live turn has not reached the model.
function hasPendingSteer(context: ClaudeSessionContext): boolean {
  const liveTurnId = context.turnState?.turnId;
  if (liveTurnId === undefined) return false;
  for (const steeredTurnId of context.pendingSteers.values()) {
    if (steeredTurnId === liveTurnId) return true;
  }
  return false;
}

// The CLI reports a queued command's progress by the uuid it was sent with.
// Once it leaves "queued" the model has the steer (or the CLI dropped it).
function handleCommandLifecycleMessage(
  context: ClaudeSessionContext,
  message: { readonly command_uuid?: unknown; readonly state?: unknown },
): void {
  if (typeof message.command_uuid !== "string" || message.state === "queued") return;
  context.pendingSteers.delete(message.command_uuid);
}

function extractAssistantTextBlocks(message: SDKMessage): Array<string> {
  if (message.type !== "assistant") {
    return [];
  }

  const content = (message.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) {
    return [];
  }

  const fragments: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const candidate = block as { type?: unknown; text?: unknown };
    const sanitizedText =
      candidate.type === "text" && typeof candidate.text === "string"
        ? sanitizeClaudeDisplayText(candidate.text)
        : "";
    if (candidate.type === "text" && sanitizedText.length > 0) {
      fragments.push(sanitizedText);
    }
  }

  return fragments;
}

function sanitizeClaudeDisplayText(text: string): string {
  if (text.length === 0) {
    return text;
  }

  const lines = text.split(/\r?\n/);
  const filteredLines = lines.filter((line) => {
    const normalized = line.trim().toLowerCase();
    return !(
      normalized.startsWith("[ede_diagnostic]") &&
      normalized.includes("result_type=") &&
      normalized.includes("stop_reason=")
    );
  });

  if (
    filteredLines.length === 0 &&
    lines.some((line) => line.trim().toLowerCase().startsWith("[ede_diagnostic]"))
  ) {
    return "";
  }

  return filteredLines.join("\n");
}

function normalizeClaudeUserVisibleErrorMessage(
  text: string | undefined,
  status: ProviderRuntimeTurnStatus,
): string | undefined {
  if (typeof text !== "string") {
    return undefined;
  }

  const sanitized = sanitizeClaudeDisplayText(text).trim();
  if (sanitized.length === 0) {
    return undefined;
  }

  if (sanitized === "User interrupted response.") {
    return status === "interrupted" ? "Claude runtime interrupted." : undefined;
  }

  if (/^[\]})"'`.,;:!?_-]+$/.test(sanitized)) {
    return status === "interrupted" ? "Claude runtime interrupted." : "Claude turn failed.";
  }

  return sanitized;
}

// Claude Code prefixes API failures with "API Error: <status>"; keep only the status.
function claudeApiErrorStatus(text: string): number | undefined {
  const status = Number(/\bAPI Error: (\d{3})\b/.exec(text)?.[1]);
  return status >= 100 && status <= 599 ? status : undefined;
}

function claudeAssistantErrorMessage(error: SDKAssistantMessageError): string {
  switch (error) {
    case "authentication_failed":
      return "Claude is not authenticated. Run `claude auth login --claudeai`, then retry.";
    case "oauth_org_not_allowed":
      return "Claude authentication succeeded, but this organization does not allow Claude Code.";
    case "account_on_hold":
      return "The active Claude account is on hold. Resolve the account issue, then retry.";
    case "verification_required":
      return "Claude requires organization verification for this account. Complete it, then retry.";
    case "billing_error":
      return "Claude billing or subscription access failed. Check the active Claude account, then retry.";
    case "rate_limit":
      return "Claude rate limit reached. Wait briefly, then retry.";
    case "overloaded":
      return "Claude is temporarily overloaded. Retry in a moment.";
    case "invalid_request":
      return "Claude rejected the request as invalid.";
    case "model_not_found":
      return "The selected Claude model is unavailable for this account.";
    case "server_error":
      return "Claude returned a server error. Retry in a moment.";
    case "max_output_tokens":
      return "Claude reached the maximum output length before completing the turn.";
    case "unknown":
      return "Claude failed to complete the turn.";
    case "cloud_credential_error":
      return "Claude could not use the cloud provider credentials. Check or refresh them, then retry.";
  }
}

function claudeAssistantErrorRequiresProcessRestart(error: ClaudeTurnErrorCode): boolean {
  return (
    error === "authentication_failed" ||
    error === "oauth_org_not_allowed" ||
    error === "account_on_hold" ||
    error === "verification_required" ||
    error === "billing_error" ||
    error === "cloud_credential_error"
  );
}

function extractContentBlockText(block: unknown): string {
  if (!block || typeof block !== "object") {
    return "";
  }

  const candidate = block as { type?: unknown; text?: unknown };
  return candidate.type === "text" && typeof candidate.text === "string"
    ? sanitizeClaudeDisplayText(candidate.text)
    : "";
}

function extractTextContent(value: unknown): string {
  if (typeof value === "string") {
    return sanitizeClaudeDisplayText(value);
  }

  if (Array.isArray(value)) {
    return value.map((entry) => extractTextContent(entry)).join("");
  }

  if (!value || typeof value !== "object") {
    return "";
  }

  const record = value as {
    text?: unknown;
    content?: unknown;
  };

  if (typeof record.text === "string") {
    return sanitizeClaudeDisplayText(record.text);
  }

  return extractTextContent(record.content);
}

function extractExitPlanModePlan(value: unknown): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const record = value as {
    plan?: unknown;
  };
  return typeof record.plan === "string" && record.plan.trim().length > 0
    ? record.plan.trim()
    : undefined;
}

function exitPlanCaptureKey(input: {
  readonly toolUseId?: string | undefined;
  readonly planMarkdown: string;
}): string {
  return input.toolUseId && input.toolUseId.length > 0
    ? `tool:${input.toolUseId}`
    : `plan:${input.planMarkdown}`;
}

interface ParsedJsonRecord {
  readonly value: Record<string, unknown>;
  readonly serialized: string;
}

function tryParseCompleteJsonRecord(value: string): ParsedJsonRecord | undefined {
  if (!value.trimEnd().endsWith("}")) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    return {
      value: parsed as Record<string, unknown>,
      serialized: JSON.stringify(parsed),
    };
  } catch {
    return undefined;
  }
}

function toolInputFingerprint(input: Record<string, unknown>): string | undefined {
  try {
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

function toolResultStreamKind(itemType: CanonicalItemType): ClaudeToolResultStreamKind | undefined {
  switch (itemType) {
    case "command_execution":
      return "command_output";
    case "file_change":
      return "file_change_output";
    default:
      return undefined;
  }
}

function toolResultBlocksFromUserMessage(message: SDKMessage): Array<{
  readonly toolUseId: string;
  readonly block: Record<string, unknown>;
  readonly text: string;
  readonly isError: boolean;
  readonly structuredResult: unknown;
}> {
  if (message.type !== "user") {
    return [];
  }

  const content = (message.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) {
    return [];
  }

  const blocks: Array<{
    readonly toolUseId: string;
    readonly block: Record<string, unknown>;
    readonly text: string;
    readonly isError: boolean;
    readonly structuredResult: unknown;
  }> = [];

  for (const entry of content) {
    if (!entry || typeof entry !== "object") {
      continue;
    }

    const block = entry as Record<string, unknown>;
    if (block.type !== "tool_result") {
      continue;
    }

    const toolUseId = typeof block.tool_use_id === "string" ? block.tool_use_id : undefined;
    if (!toolUseId) {
      continue;
    }

    blocks.push({
      toolUseId,
      block,
      text: extractTextContent(block.content),
      isError: block.is_error === true,
      structuredResult: message.tool_use_result,
    });
  }

  return blocks;
}

function toSessionError(
  threadId: ThreadId,
  cause: unknown,
): ProviderAdapterSessionNotFoundError | ProviderAdapterSessionClosedError | undefined {
  const normalized = toMessage(cause, "").toLowerCase();
  if (normalized.includes("unknown session") || normalized.includes("not found")) {
    return new ProviderAdapterSessionNotFoundError({
      provider: PROVIDER,
      threadId,
      cause,
    });
  }
  if (normalized.includes("closed")) {
    return new ProviderAdapterSessionClosedError({
      provider: PROVIDER,
      threadId,
      cause,
    });
  }
  return undefined;
}

function toRequestError(threadId: ThreadId, method: string, cause: unknown): ProviderAdapterError {
  const sessionError = toSessionError(threadId, cause);
  if (sessionError) {
    return sessionError;
  }
  return new ProviderAdapterRequestError({
    provider: PROVIDER,
    method,
    detail: toMessage(cause, `${method} failed`),
    cause,
  });
}

function sdkMessageType(value: unknown): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as { type?: unknown };
  return typeof record.type === "string" ? record.type : undefined;
}

function sdkMessageSubtype(value: unknown): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as { subtype?: unknown };
  return typeof record.subtype === "string" ? record.subtype : undefined;
}

function sdkNativeMethod(message: SDKMessage): string {
  const subtype = sdkMessageSubtype(message);
  if (subtype) {
    return `claude/${message.type}/${subtype}`;
  }

  if (message.type === "stream_event") {
    const streamType = sdkMessageType(message.event);
    if (streamType) {
      const deltaType =
        streamType === "content_block_delta"
          ? sdkMessageType((message.event as { delta?: unknown }).delta)
          : undefined;
      if (deltaType) {
        return `claude/${message.type}/${streamType}/${deltaType}`;
      }
      return `claude/${message.type}/${streamType}`;
    }
  }

  return `claude/${message.type}`;
}

function sdkNativeItemId(message: SDKMessage): string | undefined {
  if (message.type === "assistant") {
    const maybeId = (message.message as { id?: unknown }).id;
    if (typeof maybeId === "string") {
      return maybeId;
    }
    return undefined;
  }

  if (message.type === "user") {
    return toolResultBlocksFromUserMessage(message)[0]?.toolUseId;
  }

  if (message.type === "stream_event") {
    const event = message.event as {
      type?: unknown;
      content_block?: { id?: unknown };
    };
    if (event.type === "content_block_start" && typeof event.content_block?.id === "string") {
      return event.content_block.id;
    }
  }

  return undefined;
}

// Claude reports each running main-agent tool's liveness every 30 s as a
// heartbeat `tool_progress`: its id is the synthetic `<tool id>-heartbeat-<n>`
// and its parent is the tool itself. It is progress of that tool, not of a
// child, so it routes and projects under the tool's own id.
function claudeHeartbeatOwnToolUseId(
  message: Extract<SDKMessage, { type: "tool_progress" }>,
): string | undefined {
  const toolUseId = message.parent_tool_use_id;
  return typeof toolUseId === "string" &&
    toolUseId.length > 0 &&
    message.tool_use_id.startsWith(`${toolUseId}-heartbeat-`)
    ? toolUseId
    : undefined;
}

function toolProgressToolUseId(message: Extract<SDKMessage, { type: "tool_progress" }>): string {
  return claudeHeartbeatOwnToolUseId(message) ?? message.tool_use_id;
}

function parentToolUseId(message: SDKMessage): string | undefined {
  if (
    message.type !== "assistant" &&
    message.type !== "user" &&
    message.type !== "stream_event" &&
    message.type !== "tool_progress"
  ) {
    return undefined;
  }
  if (message.type === "tool_progress" && claudeHeartbeatOwnToolUseId(message) !== undefined) {
    return undefined;
  }
  return typeof message.parent_tool_use_id === "string" && message.parent_tool_use_id.length > 0
    ? message.parent_tool_use_id
    : undefined;
}

// The root (main conversation) context owns every subagent run; subagent
// contexts point back at it.
function subagentRootContext(context: ClaudeSessionContext): ClaudeSessionContext {
  return context.subagentRoot ?? context;
}

// A resume (SendMessage to an existing agent) restarts the same task under a
// new tool use id; its traffic belongs to the original Task tool_use_id.
function resolveSubagentToolUseId(context: ClaudeSessionContext, toolUseId: string): string {
  return subagentRootContext(context).subagentToolUseIdAliases.get(toolUseId) ?? toolUseId;
}

function findInFlightTool(
  context: ClaudeSessionContext,
  toolUseId: string,
): ToolInFlight | undefined {
  for (const tool of context.inFlightTools.values()) {
    if (tool.itemId === toolUseId) {
      return tool;
    }
  }
  return undefined;
}

function isInFlightCollabTool(context: ClaudeSessionContext, toolUseId: string): boolean {
  return findInFlightTool(context, toolUseId)?.itemType === "collab_agent_tool_call";
}

function isRecognizedSubagentToolUseId(context: ClaudeSessionContext, toolUseId: string): boolean {
  if (context.subagentRuns.has(toolUseId) || context.settledSubagentToolUseIds.has(toolUseId)) {
    return true;
  }
  if (isInFlightCollabTool(context, toolUseId)) {
    return true;
  }
  // A nested spawn opens its Task tool inside a live subagent's conversation.
  for (const run of context.subagentRuns.values()) {
    if (isInFlightCollabTool(run.context, toolUseId)) {
      return true;
    }
  }
  return false;
}

// Match Codex's 200-entry native child routing window. Only inactive ownership
// is bounded: live runs, their ancestors and unfinished tasks keep their owners.
// Projected child history is durable and is never removed by this adapter cache.
const CLAUDE_SUBAGENT_HISTORY_MAX_ENTRIES = 200;

function pruneSubagentOwnershipHistory(root: ClaudeSessionContext): void {
  const liveTools = new Set<string>();
  for (const context of [
    root,
    ...Array.from(root.subagentRunHistory.values(), (run) => run.context),
  ]) {
    for (const tool of context.inFlightTools.values()) liveTools.add(tool.itemId);
  }
  const liveTask = (taskId: string) => !root.terminalTaskIds.has(taskId);
  const pinnedRuns = new Set(root.subagentRuns.keys());
  for (const [taskId, owner] of root.subagentTaskOwners) {
    if (liveTask(taskId)) pinnedRuns.add(owner);
  }
  for (const [taskId, toolId] of root.subagentToolUseIdByTaskId) {
    if (liveTask(taskId)) {
      liveTools.add(toolId);
      pinnedRuns.add(toolId);
    }
  }
  for (const toolId of liveTools) {
    const owner = root.subagentToolOwners.get(toolId);
    if (owner !== undefined) pinnedRuns.add(owner);
  }
  // A live nested child still reports through its settled launching ancestor.
  for (const toolId of pinnedRuns) {
    const owner = root.subagentRunHistory.get(toolId)?.ownerToolUseId;
    if (owner !== undefined) pinnedRuns.add(owner);
  }
  const trim = <Value>(map: Map<string, Value>, pinned: (key: string, value: Value) => boolean) => {
    let inactive = 0;
    for (const [key, value] of map) if (!pinned(key, value)) inactive += 1;
    for (const [key, value] of map) {
      if (inactive <= CLAUDE_SUBAGENT_HISTORY_MAX_ENTRIES) break;
      if (!pinned(key, value)) {
        map.delete(key);
        inactive -= 1;
      }
    }
  };
  trim(root.subagentRunHistory, (key) => pinnedRuns.has(key));
  trim(root.subagentToolOwners, (key) => liveTools.has(key));
  trim(root.subagentToolUseIdByTaskId, (key) => liveTask(key));
  trim(root.subagentTaskOwners, (key) => liveTask(key));
  trim(
    root.subagentToolUseIdAliases,
    (key, owner) => liveTools.has(key) || root.subagentRuns.has(owner),
  );
  trim(root.settledSubagentToolUseIds, (key) => pinnedRuns.has(key));
}

function recognizedSubagentParentToolUseId(
  context: ClaudeSessionContext,
  message: SDKMessage,
): string | undefined {
  const rawToolUseId = parentToolUseId(message);
  if (!rawToolUseId) {
    return undefined;
  }
  const toolUseId = resolveSubagentToolUseId(context, rawToolUseId);
  return isRecognizedSubagentToolUseId(context, toolUseId) ? toolUseId : undefined;
}

// Text a subagent conversation received as a user turn: its brief from the
// launching agent, or a later message delivered on resume. Tool results are
// not briefs.
function subagentUserMessageText(message: SDKMessage): string | undefined {
  if (message.type !== "user") {
    return undefined;
  }
  const content = (message.message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") {
    return nonEmptyTrimmed(content);
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const texts: string[] = [];
  for (const block of content) {
    const candidate = block as { type?: unknown; text?: unknown } | null;
    if (candidate?.type === "text" && typeof candidate.text === "string") {
      texts.push(candidate.text);
    }
  }
  return nonEmptyTrimmed(texts.join("\n\n"));
}

// The context that launched a subagent: the main conversation, or the
// subagent whose conversation spawned it. A subagent's own lifecycle
// (started, progress, finished) is reported there.
function subagentLauncherContext(
  root: ClaudeSessionContext,
  run: ClaudeSubagentRun,
): ClaudeSessionContext {
  return (
    (run.ownerToolUseId !== undefined
      ? root.subagentRunHistory.get(run.ownerToolUseId)?.context
      : undefined) ?? root
  );
}

function claudeTaskTurnStatus(
  status: "completed" | "failed" | "stopped",
): ProviderRuntimeTurnStatus {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "stopped":
      return "interrupted";
  }
}

function runtimeSessionStateFromClaudeTaskStatus(
  status: string | undefined,
): RuntimeSessionState | undefined {
  switch (status) {
    case "pending":
      return "starting";
    case "running":
      return "running";
    case "paused":
      return "waiting";
    case "completed":
      return "ready";
    case "failed":
      return "error";
    case "killed":
      return "stopped";
    default:
      return undefined;
  }
}

function subagentRunForTask(
  context: ClaudeSessionContext,
  toolUseId: string | undefined,
  taskId: string,
): ClaudeSubagentRun | undefined {
  const run = toolUseId
    ? context.subagentRuns.get(resolveSubagentToolUseId(context, toolUseId))
    : undefined;
  if (run) {
    run.taskId ??= taskId;
    return run;
  }
  for (const candidate of context.subagentRuns.values()) {
    if (candidate.taskId === taskId) {
      return candidate;
    }
  }
  return undefined;
}

function makeClaudeAdapter(options?: ClaudeAdapterLiveOptions) {
  return Effect.gen(function* () {
    const adapterScope = yield* Effect.scope;
    const fileSystem = yield* FileSystem.FileSystem;
    const serverConfig = yield* ServerConfig;
    // Optional so adapter tests can run without the gateway layer; when
    // present, every session gets the synara_* MCP tools.
    const agentGatewayCredentials = Option.getOrUndefined(
      yield* Effect.serviceOption(AgentGatewayCredentials),
    );
    const nativeEventLogger =
      options?.nativeEventLogger ??
      (options?.nativeEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
            stream: "native",
          })
        : undefined);

    // The Claude Agent SDK is imported on first query construction rather than at
    // module scope, so boots that never open a Claude session never pay for it.
    const createQuery = async (input: {
      readonly prompt: AsyncIterable<SDKUserMessage>;
      readonly options: ClaudeQueryOptions;
    }): Promise<ClaudeQueryRuntime> => {
      const override = options?.createQuery;
      if (override) {
        return override(input);
      }
      const { query } = await loadClaudeAgentSdk();
      return query({ prompt: input.prompt, options: input.options }) as ClaudeQueryRuntime;
    };
    const forkNativeSession = async (
      sessionId: string,
      forkOptions?: { readonly dir?: string; readonly upToMessageId?: string },
    ): Promise<{ sessionId: string }> => {
      const override = options?.forkNativeSession;
      if (override) {
        return override(sessionId, forkOptions);
      }
      const { forkSession } = await loadClaudeAgentSdk();
      return forkSession(sessionId, forkOptions);
    };
    const teardownProcessTree = options?.teardownProcessTree ?? teardownProviderProcessTree;
    const readClaudeCliVersion = options?.readClaudeCliVersion ?? readInstalledClaudeCliVersion;

    const sessions = new Map<ThreadId, ClaudeSessionContext>();
    const failedStartupProcessOwners = new Map<ThreadId, ClaudeProcessOwner>();
    const failedDiscoveryProcessOwners = new Set<ClaudeProcessOwner>();
    const sessionLifecycleLock = makeKeyedLock<ThreadId>();
    const cachedAgentsByKey = new Map<string, ProviderListAgentsResult>();
    // Latest native catalog observed by discovery, isolated by CLI/account identity.
    const discoveredModelsByKey = new Map<string, ReadonlyArray<ModelInfo>>();
    const readClaudeAutoModelCatalog = (queryRuntime: ClaudeQueryRuntime, requestedModel: string) =>
      Effect.tryPromise({
        try: () => queryRuntime.supportedModels(),
        catch: (cause) =>
          new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startSession",
            issue:
              `Claude model capability discovery failed while verifying Auto mode support for "${requestedModel}": ` +
              toMessage(cause, "unknown discovery error"),
          }),
      }).pipe(
        // ProviderService bounds startup to 60 seconds. Retain cleanup headroom.
        Effect.timeout(Duration.seconds(55)),
        Effect.mapError((cause) =>
          cause instanceof ProviderAdapterValidationError
            ? cause
            : new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "startSession",
                issue: `Could not verify that Claude model "${requestedModel}" supports Auto mode before the model discovery timeout.`,
              }),
        ),
      );
    const verifyClaudeAutoModelSupport = (
      resolution: ClaudeAutoModeModelResolution,
      requestedModel: string,
      operation: "startSession" | "sendTurn",
    ) => {
      const issue =
        resolution.status === "absent"
          ? `Claude model "${requestedModel}" was not returned by Claude model discovery, so Auto mode support cannot be verified.`
          : resolution.status === "conflicting"
            ? `Claude model "${requestedModel}" has conflicting Auto mode capability metadata across context-window variants.`
            : resolution.model.supportsAutoMode !== true
              ? `Claude model "${resolution.model.displayName}" does not support Auto mode.`
              : undefined;
      return issue === undefined
        ? Effect.void
        : Effect.fail(new ProviderAdapterValidationError({ provider: PROVIDER, operation, issue }));
    };
    const tryReadClaudeModelCatalog = (query: ClaudeQueryRuntime) =>
      Effect.tryPromise(() => query.supportedModels()).pipe(
        Effect.timeoutOption(Duration.seconds(5)),
        Effect.catch(() => Effect.succeed(Option.none<ReadonlyArray<ModelInfo>>())),
        Effect.map(Option.getOrUndefined),
      );
    const readClaudeTurnCatalog = (context: ClaudeSessionContext, shouldDiscover: boolean) =>
      Effect.gen(function* () {
        if (context.modelCatalog !== undefined) return context.modelCatalog;
        if (shouldDiscover) {
          // supportedModels describes this query's SDK initialization. Never use a
          // different process's catalog as permission evidence for an Auto switch.
          const models = yield* tryReadClaudeModelCatalog(context.query);
          if (models !== undefined) {
            context.modelCatalog = models;
            return models;
          }
          if (context.session.runtimeMode === "auto") return undefined;
        }
        return discoveredModelsByKey.get(context.accountDiscoveryKey);
      });
    const runtimeEventQueue = yield* Queue.bounded<ProviderRuntimeEvent>(
      PROVIDER_ADAPTER_RUNTIME_EVENT_BUFFER_CAPACITY,
    );

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const cacheClock = yield* Clock.Clock;
    const nextEventId = Effect.map(Random.nextUUIDv4, (id) => EventId.makeUnsafe(id));
    const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });
    const withSessionLifecycleLock = sessionLifecycleLock.withLock;
    const resolveClaudeSdkEnv = (
      homePath?: string | null,
      environment?: Readonly<Record<string, string>>,
      providerInstanceId?: string,
    ) =>
      Effect.sync(() =>
        claudeEnvironment(
          homePath,
          serverConfig.homeDir,
          environment,
          providerInstanceId,
          serverConfig.stateDir,
        ),
      );

    const bindClaudeProcessOwner =
      (owner: ClaudeProcessOwner, lowerPriority: boolean) =>
      (spawnOptions: ClaudeSpawnOptions): ClaudeSpawnedProcess => {
        const process = options?.spawnClaudeCodeProcess
          ? options.spawnClaudeCodeProcess(spawnOptions)
          : spawnOwnedClaudeCodeProcess(spawnOptions, lowerPriority);
        owner.process = process;
        return process;
      };

    const teardownClaudeProcess = (
      threadId: ThreadId,
      owner: ClaudeProcessOwner,
    ): Effect.Effect<void, ProviderAdapterProcessError> => {
      const process = owner.process;
      if (!process) {
        return Effect.void;
      }
      return Effect.tryPromise({
        try: () => teardownChildProcessTree(process, teardownProcessTree),
        catch: (cause) =>
          new ProviderAdapterProcessError({
            provider: PROVIDER,
            threadId,
            detail: toMessage(cause, "Failed to prove Claude process-tree exit."),
            cause,
          }),
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (owner.process === process) {
              delete owner.process;
            }
          }),
        ),
        Effect.asVoid,
      );
    };
    const teardownFailedStartupProcess = Effect.fnUntraced(function* (
      threadId: ThreadId,
      owner: ClaudeProcessOwner,
    ) {
      yield* teardownClaudeProcess(threadId, owner).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (owner.process) failedStartupProcessOwners.set(threadId, owner);
          }),
        ),
      );
      if (failedStartupProcessOwners.get(threadId) === owner) {
        failedStartupProcessOwners.delete(threadId);
      }
    });
    const teardownFailedDiscoveryProcesses = () =>
      Effect.forEach(
        failedDiscoveryProcessOwners,
        (owner) =>
          teardownClaudeProcess(CLAUDE_DISCOVERY_THREAD_ID, owner).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                failedDiscoveryProcessOwners.delete(owner);
              }),
            ),
          ),
        { discard: true },
      );
    const teardownDiscoveryProcess = (owner: ClaudeProcessOwner) =>
      teardownClaudeProcess(CLAUDE_DISCOVERY_THREAD_ID, owner).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (owner.process) {
              failedDiscoveryProcessOwners.add(owner);
            }
          }),
        ),
      );

    const offerRuntimeEvent = (
      context: ClaudeSessionContext,
      event: ProviderRuntimeEvent,
    ): Effect.Effect<void> =>
      Queue.offer(runtimeEventQueue, {
        ...(stripDiagnosticImages(event) as ProviderRuntimeEvent),
        ...(event.providerInstanceId === undefined && context.session.providerInstanceId
          ? { providerInstanceId: context.session.providerInstanceId }
          : {}),
        ...(context.lifecycleGeneration !== undefined
          ? { lifecycleGeneration: context.lifecycleGeneration }
          : {}),
      }).pipe(Effect.asVoid);

    const logNativeSdkMessage = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!nativeEventLogger) {
          return;
        }

        const observedAt = new Date().toISOString();
        const itemId = sdkNativeItemId(message);

        yield* nativeEventLogger.write(
          {
            observedAt,
            event: {
              id:
                "uuid" in message && typeof message.uuid === "string"
                  ? message.uuid
                  : crypto.randomUUID(),
              kind: "notification",
              provider: PROVIDER,
              createdAt: observedAt,
              method: sdkNativeMethod(message),
              ...(typeof message.session_id === "string"
                ? { providerThreadId: message.session_id }
                : {}),
              ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
              ...(itemId ? { itemId: ProviderItemId.makeUnsafe(itemId) } : {}),
              payload: message,
            },
          },
          context.session.threadId,
        );
      });

    const snapshotThread = (
      context: ClaudeSessionContext,
    ): Effect.Effect<
      {
        threadId: ThreadId;
        turns: ReadonlyArray<{
          id: TurnId;
          items: ReadonlyArray<unknown>;
        }>;
      },
      ProviderAdapterValidationError
    > =>
      Effect.gen(function* () {
        const threadId = context.session.threadId;
        if (!threadId) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "readThread",
            issue: "Session thread id is not initialized yet.",
          });
        }
        return {
          threadId,
          turns: context.turns.map((turn) => ({ id: turn.id, items: [] })),
        };
      });

    const updateResumeCursor = (
      context: ClaudeSessionContext,
      updatedAt?: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const timestamp = updatedAt ?? (yield* nowIso);
        const threadId = context.session.threadId;
        if (!threadId) return;

        const resumeCursor = {
          ...(context.cacheObservation ? { claudeCache: context.cacheObservation } : {}),
          threadId,
          ...(context.resumeSessionId ? { resume: context.resumeSessionId } : {}),
          ...(context.lastAssistantUuid ? { resumeSessionAt: context.lastAssistantUuid } : {}),
          ...(context.turnBoundaries.length > 0
            ? { turnBoundaries: [...context.turnBoundaries] }
            : {}),
          turnCount: context.turns.length,
          ...(context.trackedTasks.size > 0
            ? { trackedTasks: Array.from(context.trackedTasks.values()) }
            : {}),
          ...(context.processedTokenBaselineKnown
            ? { processedTokenTotal: context.processedTokenTotal, tokenAccountingVersion: 1 }
            : {}),
        };

        context.session = {
          ...context.session,
          resumeCursor,
          updatedAt: timestamp,
        };
      });

    const ensureAssistantTextBlock = (
      context: ClaudeSessionContext,
      blockIndex: number,
      options?: {
        readonly fallbackText?: string;
        readonly streamClosed?: boolean;
      },
    ): Effect.Effect<
      | {
          readonly blockIndex: number;
          readonly block: AssistantTextBlockState;
        }
      | undefined
    > =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        if (!turnState) {
          return undefined;
        }

        const existing = turnState.assistantTextBlocks.get(blockIndex);
        if (existing && !existing.completionEmitted) {
          if (existing.fallbackText.length === 0 && options?.fallbackText) {
            existing.fallbackText = options.fallbackText;
          }
          if (options?.streamClosed) {
            existing.streamClosed = true;
          }
          return { blockIndex, block: existing };
        }

        const block: AssistantTextBlockState = {
          itemId: yield* Random.nextUUIDv4,
          blockIndex,
          emittedTextDelta: false,
          fallbackText: options?.fallbackText ?? "",
          streamClosed: options?.streamClosed ?? false,
          completionEmitted: false,
        };
        turnState.assistantTextBlocks.set(blockIndex, block);
        turnState.assistantTextBlockOrder.push(block);
        return { blockIndex, block };
      });

    const createSyntheticAssistantTextBlock = (
      context: ClaudeSessionContext,
      fallbackText: string,
    ): Effect.Effect<
      | {
          readonly blockIndex: number;
          readonly block: AssistantTextBlockState;
        }
      | undefined
    > =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        if (!turnState) {
          return undefined;
        }

        const blockIndex = turnState.nextSyntheticAssistantBlockIndex;
        turnState.nextSyntheticAssistantBlockIndex -= 1;
        return yield* ensureAssistantTextBlock(context, blockIndex, {
          fallbackText,
          streamClosed: true,
        });
      });

    const completeAssistantTextBlock = (
      context: ClaudeSessionContext,
      block: AssistantTextBlockState,
      options?: {
        readonly force?: boolean;
        readonly rawMethod?: string;
        readonly rawPayload?: unknown;
      },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        if (!turnState || block.completionEmitted) {
          return;
        }

        if (!options?.force && !block.streamClosed) {
          return;
        }

        if (!block.emittedTextDelta && block.fallbackText.length > 0) {
          const deltaStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "content.delta",
            eventId: deltaStamp.eventId,
            provider: PROVIDER,
            createdAt: deltaStamp.createdAt,
            threadId: context.session.threadId,
            turnId: turnState.turnId,
            itemId: asRuntimeItemId(block.itemId),
            payload: {
              streamKind: "assistant_text",
              delta: block.fallbackText,
            },
            providerRefs: nativeProviderRefs(context),
            ...(options?.rawMethod || options?.rawPayload
              ? {
                  raw: {
                    source: "claude.sdk.message" as const,
                    ...(options.rawMethod ? { method: options.rawMethod } : {}),
                    payload: {},
                  },
                }
              : {}),
          });
        }

        block.completionEmitted = true;
        if (turnState.assistantTextBlocks.get(block.blockIndex) === block) {
          turnState.assistantTextBlocks.delete(block.blockIndex);
        }

        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "item.completed",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          itemId: asRuntimeItemId(block.itemId),
          threadId: context.session.threadId,
          turnId: turnState.turnId,
          payload: {
            itemType: "assistant_message",
            status: "completed",
            title: "Assistant message",
            ...(block.fallbackText.length > 0 ? { detail: block.fallbackText } : {}),
          },
          providerRefs: nativeProviderRefs(context),
          ...(options?.rawMethod || options?.rawPayload
            ? {
                raw: {
                  source: "claude.sdk.message" as const,
                  ...(options.rawMethod ? { method: options.rawMethod } : {}),
                  payload: options?.rawPayload,
                },
              }
            : {}),
        });
      });

    const backfillAssistantTextBlocksFromSnapshot = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        if (!turnState) {
          return;
        }

        const snapshotTextBlocks = extractAssistantTextBlocks(message);
        if (snapshotTextBlocks.length === 0) {
          return;
        }

        // Align against only the current API message's blocks: aligning from
        // position 0 would collide with completed blocks from earlier messages
        // in the same turn and silently drop this snapshot's text (subagent
        // conversations arrive as complete messages under one synthetic turn).
        const orderedBlocks = turnState.assistantTextBlockOrder
          .slice(turnState.assistantMessageBlockBase)
          .map((block) => ({
            blockIndex: block.blockIndex,
            block,
          }));

        for (const [position, text] of snapshotTextBlocks.entries()) {
          const existingEntry = orderedBlocks[position];
          const entry =
            existingEntry ??
            (yield* createSyntheticAssistantTextBlock(context, text).pipe(
              Effect.map((created) => {
                if (!created) {
                  return undefined;
                }
                orderedBlocks.push(created);
                return created;
              }),
            ));
          if (!entry) {
            continue;
          }

          if (entry.block.fallbackText.length === 0) {
            entry.block.fallbackText = text;
          }

          if (entry.block.streamClosed && !entry.block.completionEmitted) {
            yield* completeAssistantTextBlock(context, entry.block, {
              rawMethod: "claude/assistant",
              rawPayload: message,
            });
          }
        }

        // Without stream events there is no message_start to advance the base,
        // so move it past this snapshot's blocks once they are settled.
        turnState.assistantMessageBlockBase = turnState.assistantTextBlockOrder.length;
      });

    const ensureThreadId = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (typeof message.session_id !== "string" || message.session_id.length === 0) {
          return;
        }
        if (!hasDurableClaudeSessionId(message)) {
          return;
        }
        const nextThreadId = message.session_id;
        if (
          context.cacheObservation?.nativeSessionId !== undefined &&
          context.cacheObservation.nativeSessionId !== nextThreadId
        )
          invalidateClaudeCache(context);
        context.resumeSessionId = message.session_id;
        yield* updateResumeCursor(context);

        if (context.lastThreadStartedId !== nextThreadId) {
          delete context.resultUsageBaseline;
          context.lastThreadStartedId = nextThreadId;
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "thread.started",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: context.session.threadId,
            payload: {
              providerThreadId: nextThreadId,
            },
            providerRefs: {},
            raw: {
              source: "claude.sdk.message",
              method: "claude/thread/started",
              payload: {
                session_id: message.session_id,
              },
            },
          });
        }
      });

    const emitRuntimeError = (
      context: ClaudeSessionContext,
      message: string,
      cause?: unknown,
      errorCode?: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (cause !== undefined) {
          void cause;
        }
        const turnState = context.turnState;
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "runtime.error",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          ...(turnState ? { turnId: asCanonicalTurnId(turnState.turnId) } : {}),
          payload: {
            message,
            class: "provider_error",
            ...(errorCode ? { errorCode } : {}),
            ...(cause !== undefined ? { detail: cause } : {}),
          },
          providerRefs: nativeProviderRefs(context),
        });
      });

    const emitRuntimeWarning = (
      context: ClaudeSessionContext,
      message: string,
      detail?: unknown,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "runtime.warning",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          ...(turnState ? { turnId: asCanonicalTurnId(turnState.turnId) } : {}),
          payload: {
            message,
            ...(detail !== undefined ? { detail } : {}),
          },
          providerRefs: nativeProviderRefs(context),
        });
      });

    // Claude reports only the compact boundary, so publish the progress row the
    // transcript shows while native compaction is still running.
    const emitCompactionProgress = (
      context: ClaudeSessionContext,
      turnState = context.turnState,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!turnState || turnState.compactionInProgress) return;
        turnState.compactionInProgress = true;
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "item.updated",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          turnId: asCanonicalTurnId(turnState.turnId),
          itemId: asRuntimeItemId(`claude-compaction-${turnState.turnId}`),
          payload: {
            itemType: "context_compaction",
            status: "inProgress",
            title: "Compacting context",
          },
          providerRefs: nativeProviderRefs(context),
        });
      });

    const emitFailedCompactionProgress = (
      context: ClaudeSessionContext,
      turnState: ClaudeTurnState,
    ) =>
      Effect.gen(function* () {
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "item.completed",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          turnId: asCanonicalTurnId(turnState.turnId),
          itemId: asRuntimeItemId(`claude-compaction-${turnState.turnId}`),
          payload: {
            itemType: "context_compaction",
            status: "failed",
            title: "Context compaction failed",
          },
          providerRefs: nativeProviderRefs(context),
        });
      });

    const cancelReservedCompaction = (
      context: ClaudeSessionContext,
      turnState: ClaudeTurnState,
      publication: Fiber.Fiber<void>,
    ) =>
      Effect.gen(function* () {
        if (context.turnState !== turnState) return;
        const stamp = yield* makeEventStamp();
        context.turnState = undefined;
        context.session = {
          ...context.session,
          status: context.stopped ? context.session.status : "ready",
          activeTurnId: undefined,
          updatedAt: stamp.createdAt,
        };
        // Retain bounded, ordered publication after releasing the command. This
        // producer only owns the captured control turn and never mutates a later
        // turn or delivers a native prompt. Pending publication blocks another
        // dispatch/reconfiguration rather than accumulating detached producers.
        const publicationFinished = Deferred.makeUnsafe<void>();
        context.pendingCompactionPublication = publicationFinished;
        context.pendingDispatches = (context.pendingDispatches ?? 0) + 1;
        yield* Fiber.join(publication).pipe(
          Effect.andThen(emitFailedCompactionProgress(context, turnState)),
          Effect.andThen(
            offerRuntimeEvent(context, {
              type: "turn.completed",
              eventId: stamp.eventId,
              provider: PROVIDER,
              createdAt: stamp.createdAt,
              threadId: context.session.threadId,
              turnId: turnState.turnId,
              payload: {
                state: "interrupted",
                contextCompacted: false,
                errorMessage: "Compaction cancelled before dispatch.",
              },
              providerRefs: nativeProviderRefs(context),
            }),
          ),
          Effect.ensuring(
            Effect.gen(function* () {
              delete context.pendingCompactionPublication;
              context.pendingDispatches = (context.pendingDispatches ?? 1) - 1;
              yield* Deferred.succeed(publicationFinished, undefined);
            }),
          ),
          Effect.forkIn(adapterScope),
        );
      });

    // Warn once per session per threshold when the logical prompt is large. Cache
    // reads still count toward context size, but are materially cheaper than fresh
    // input, so the warning names both instead of equating all tokens with cost.
    const maybeEmitContextUsageWarning = (
      context: ClaudeSessionContext,
      rawUsage: Record<string, unknown>,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const warnings = decideClaudeContextUsageWarnings(
          rawUsage,
          claudeEffectiveContextBudget(context),
          context.emittedContextUsageWarnings,
        );
        if (!warnings) {
          return;
        }

        for (const warning of [warnings.first, warnings.second]) {
          if (!warning) continue;
          context.emittedContextUsageWarnings.add(warning.key);
          // How much input missed the cache is a diagnostic, not something to act on.
          if (warning.key === "uncached-ingestion") {
            yield* Effect.logInfo("claude.context.uncached_ingestion", {
              message: warning.message,
            });
            continue;
          }
          yield* emitRuntimeWarning(context, warning.message);
        }
      });

    const readClaudeContextUsage = (
      context: ClaudeSessionContext,
    ): Effect.Effect<SDKControlGetContextUsageResponse | undefined> => {
      if (!context.contextUsageControlEnabled) {
        return Effect.succeed(undefined);
      }
      return Effect.tryPromise({
        try: () => context.query.getContextUsage({ detail: "summary" }),
        catch: (cause) => toError(cause, "Failed to read Claude context usage."),
      }).pipe(
        Effect.timeoutOption(CLAUDE_CONTEXT_USAGE_TIMEOUT_MS),
        Effect.map(
          Option.match({
            onNone: () => {
              // A missing control response otherwise blocks every future turn.
              context.contextUsageControlEnabled = false;
              return undefined;
            },
            onSome: (usage) => usage,
          }),
        ),
        Effect.catch(() => Effect.succeed(undefined)),
      );
    };

    const emitClaudeCacheObservation = (context: ClaudeSessionContext): Effect.Effect<void> =>
      Effect.gen(function* () {
        const claudeCache = context.cacheObservation;
        if (!claudeCache || context.stopped || sessions.get(context.session.threadId) !== context)
          return;
        const usedTokens = context.lastKnownTokenUsage?.usedTokens ?? claudeCache.contextTokens;
        if (usedTokens === undefined) return;
        const usage = { ...context.lastKnownTokenUsage, usedTokens, claudeCache };
        context.lastKnownTokenUsage = usage;
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "thread.token-usage.updated",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          payload: { usage },
          providerRefs: nativeProviderRefs(context),
        });
      });

    // Logs each distinct unrecognized SDK message kind at most once per session.
    // Kinds the adapter does not model are Claude's own bookkeeping or features
    // newer than this adapter: Claude Code does not show them either, so they go
    // to the server log instead of the transcript (where they also split the
    // streamed reply into segments).
    const warnUnhandledSdkKind = (
      context: ClaudeSessionContext,
      kind: string,
      message: string,
      _detail: unknown,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (context.warnedUnhandledSdkKinds.has(kind)) {
          return;
        }
        context.warnedUnhandledSdkKinds.add(kind);
        yield* Effect.logWarning("claude.sdk.unhandled_kind", { kind, message });
      });

    const emitProposedPlanCompleted = (
      context: ClaudeSessionContext,
      input: {
        readonly planMarkdown: string;
        readonly toolUseId?: string | undefined;
        readonly rawSource: "claude.sdk.message" | "claude.sdk.permission";
        readonly rawMethod: string;
        readonly rawPayload: unknown;
      },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        const planMarkdown = input.planMarkdown.trim();
        if (!turnState || planMarkdown.length === 0) {
          return;
        }

        const captureKey = exitPlanCaptureKey({
          toolUseId: input.toolUseId,
          planMarkdown,
        });
        if (turnState.capturedProposedPlanKeys.has(captureKey)) {
          return;
        }
        turnState.capturedProposedPlanKeys.add(captureKey);

        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "turn.proposed.completed",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          turnId: turnState.turnId,
          payload: {
            planMarkdown,
          },
          providerRefs: nativeProviderRefs(context, {
            providerItemId: input.toolUseId,
          }),
          raw: {
            source: input.rawSource,
            method: input.rawMethod,
            payload: input.rawPayload,
          },
        });
      });

    // Emits a whole-list plan (TodoWrite, synara_update_plan) as the shared runtime task-list event.
    const emitTodoTasksUpdated = (
      context: ClaudeSessionContext,
      input: {
        readonly tasksPayload: { readonly tasks: ReadonlyArray<RuntimeTaskListItem> } | null;
        readonly toolUseId?: string | undefined;
        readonly rawMethod: string;
        readonly rawPayload: unknown;
      },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        if (!turnState) {
          return;
        }

        const tasksPayload = input.tasksPayload;
        if (!tasksPayload) {
          return;
        }

        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "turn.tasks.updated",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          turnId: turnState.turnId,
          payload: tasksPayload,
          providerRefs: nativeProviderRefs(context, {
            providerItemId: input.toolUseId,
          }),
          raw: {
            source: "claude.sdk.message",
            method: input.rawMethod,
            payload: input.rawPayload,
          },
        });
      });

    const emitTrackedTasksUpdated = (
      context: ClaudeSessionContext,
      input: {
        readonly toolUseId?: string | undefined;
        readonly rawPayload: unknown;
      },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        if (!turnState) {
          return;
        }

        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "turn.tasks.updated",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          turnId: turnState.turnId,
          payload: claudeTrackedTasksPayload(context.trackedTasks),
          providerRefs: nativeProviderRefs(context, {
            providerItemId: input.toolUseId,
          }),
          raw: {
            source: "claude.sdk.message",
            method: "claude/user/task-result",
            payload: input.rawPayload,
          },
        });
      });

    const settlePendingApproval = (
      context: ClaudeSessionContext,
      requestId: ApprovalRequestId,
      pending: PendingApproval,
      decision: ProviderApprovalDecision,
    ): Effect.Effect<ProviderApprovalDecision> =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const ownsSettlement = yield* Effect.sync(() => {
            if (context.pendingApprovals.get(requestId) !== pending) {
              return false;
            }
            if (pending.settlementStarted) {
              return false;
            }
            pending.settlementStarted = true;
            return true;
          });
          if (!ownsSettlement) {
            return yield* Deferred.await(pending.settled);
          }

          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "request.resolved",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: context.session.threadId,
            ...(pending.turnId ? { turnId: pending.turnId } : {}),
            requestId: asRuntimeRequestId(requestId),
            payload: {
              requestType: pending.requestType,
              decision,
            },
            providerRefs: nativeProviderRefs(context, {
              providerItemId: pending.providerItemId,
            }),
            raw: {
              source: "claude.sdk.permission",
              method: "canUseTool/decision",
              payload: { decision },
            },
          });
          context.pendingApprovals.delete(requestId);
          yield* Deferred.succeed(pending.decision, decision);
          yield* Deferred.succeed(pending.settled, decision);
          return decision;
        }),
      );

    const settlePendingUserInput = (
      context: ClaudeSessionContext,
      requestId: ApprovalRequestId,
      pending: PendingUserInput,
      result: PendingUserInputResult,
    ): Effect.Effect<PendingUserInputResult> =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const ownsSettlement = yield* Effect.sync(() => {
            if (context.pendingUserInputs.get(requestId) !== pending) {
              return false;
            }
            if (pending.settlementStarted) {
              return false;
            }
            pending.settlementStarted = true;
            return true;
          });
          if (!ownsSettlement) {
            return yield* Deferred.await(pending.settled);
          }

          const answers = remapAnswersToClaudeQuestionText(pending.questions, result.answers);
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "user-input.resolved",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: context.session.threadId,
            ...(pending.turnId ? { turnId: pending.turnId } : {}),
            requestId: asRuntimeRequestId(requestId),
            payload: { answers },
            providerRefs: nativeProviderRefs(context, {
              providerItemId: pending.providerItemId,
            }),
            raw: {
              source: "claude.sdk.permission",
              method: "canUseTool/AskUserQuestion/resolved",
              payload: { answers, cancelled: result.cancelled },
            },
          });
          context.pendingUserInputs.delete(requestId);
          yield* Deferred.succeed(pending.result, result);
          yield* Deferred.succeed(pending.settled, result);
          return result;
        }),
      );

    type PendingInteractionSettlementScope =
      | { readonly type: "session" }
      | { readonly type: "foregroundTurn"; readonly turnId: TurnId };

    const pendingBelongsToSettlementScope = (
      context: ClaudeSessionContext,
      pending: Pick<PendingApproval, "agentId" | "turnId">,
      scope: PendingInteractionSettlementScope,
    ): boolean =>
      scope.type === "session" ||
      (pending.turnId === scope.turnId &&
        (pending.agentId === undefined || context.terminalTaskIds.has(pending.agentId)));

    const settlePendingHumanInteractions = (
      context: ClaudeSessionContext,
      scope: PendingInteractionSettlementScope,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (const [requestId, pending] of context.pendingApprovals) {
          if (!pendingBelongsToSettlementScope(context, pending, scope)) {
            continue;
          }
          yield* settlePendingApproval(context, requestId, pending, "cancel");
        }
        for (const [requestId, pending] of context.pendingUserInputs) {
          if (!pendingBelongsToSettlementScope(context, pending, scope)) {
            continue;
          }
          yield* settlePendingUserInput(context, requestId, pending, {
            answers: {},
            cancelled: true,
          });
        }
      });

    const settlePendingHumanInteractionsForAgent = (
      context: ClaudeSessionContext,
      agentId: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (const [requestId, pending] of context.pendingApprovals) {
          if (pending.agentId === agentId) {
            yield* settlePendingApproval(context, requestId, pending, "cancel");
          }
        }
        for (const [requestId, pending] of context.pendingUserInputs) {
          if (pending.agentId === agentId) {
            yield* settlePendingUserInput(context, requestId, pending, {
              answers: {},
              cancelled: true,
            });
          }
        }
      });

    // A foreground task blocks the main conversation's tool call, so it has
    // ended once the main conversation's turn has. The CLI does not always say
    // so (a turn failing on a usage limit mid-subagent sends no terminal task
    // message), and a task left live blocks handoff and the idle stop.
    const settleForegroundTasksAtTurnEnd = (
      root: ClaudeSessionContext,
      status: ProviderRuntimeTurnStatus,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turnStatus =
          status === "completed" ? "completed" : status === "failed" ? "failed" : "stopped";
        for (const [taskId, toolUseId] of Array.from(root.foregroundTasks)) {
          root.foregroundTasks.delete(taskId);
          const run = toolUseId !== undefined ? root.subagentRunHistory.get(toolUseId) : undefined;
          // Background work settles through its own task_notification.
          if (run?.background === true || root.knownBackgroundTaskIds.has(taskId)) {
            continue;
          }
          // A subagent that already handed back keeps the outcome it settled with.
          const settledStatus =
            (toolUseId !== undefined ? root.settledSubagentToolUseIds.get(toolUseId) : undefined) ??
            turnStatus;
          root.terminalTaskIds.add(taskId);
          root.turnEndSettledTaskIds.add(taskId);
          yield* settlePendingHumanInteractionsForAgent(root, taskId);
          const turnId = root.taskTurnIds.get(taskId);
          root.taskTurnIds.delete(taskId);
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(root, {
            type: "task.completed",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: root.session.threadId,
            ...(turnId !== undefined ? { turnId } : {}),
            payload: {
              taskId: RuntimeTaskId.makeUnsafe(taskId),
              status: settledStatus,
              ...(toolUseId !== undefined ? { toolUseId } : {}),
            },
            providerRefs: nativeProviderRefs(root),
          });
        }
      });

    const completeTurn = (
      context: ClaudeSessionContext,
      status: ProviderRuntimeTurnStatus,
      errorMessage?: string,
      result?: SDKResultMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        // Only the live turn owns steers. One the CLI still holds runs as its
        // own next turn, where foreground work no longer delays it.
        context.pendingSteers.clear();
        // A terminal foreground turn cannot retain its root callbacks once the
        // UI can no longer answer them. Agent callbacks remain actionable until
        // their own task has provider-terminal evidence or the session stops;
        // background membership messages may race the callback itself.
        if (context.turnState) {
          yield* settlePendingHumanInteractions(context, {
            type: "foregroundTurn",
            turnId: context.turnState.turnId,
          });
        }

        // The first result after a resume may carry the session's restored
        // totals, so it only becomes the baseline; the turn keeps its main loop.
        const resultUsageUnattributable =
          result !== undefined &&
          context.resultUsageBaseline === undefined &&
          context.resultUsageMayIncludeResumedTotals === true;
        const turnResultUsage =
          result && !resultUsageUnattributable
            ? claudeTurnResultUsage(result, context.resultUsageBaseline)
            : undefined;
        if (result) {
          context.resultUsageBaseline = result;
          context.resultUsageMayIncludeResumedTotals = false;
        }
        const liveContextUsage = yield* readClaudeContextUsage(context);
        const resultContextWindow = maxClaudeContextWindowFromModelUsage(result?.modelUsage);
        const liveRawContextWindow = positiveFiniteNumber(liveContextUsage?.rawMaxTokens);
        const effectiveContextWindow =
          liveRawContextWindow ??
          resolveEffectiveClaudeContextWindow({
            reportedContextWindow: resultContextWindow,
            lastKnownContextWindow: context.lastKnownContextWindow,
          });
        if (effectiveContextWindow !== undefined) {
          context.lastKnownContextWindow = effectiveContextWindow;
        }
        const liveAutoCompactThreshold = positiveFiniteNumber(
          liveContextUsage?.autoCompactThreshold,
        );
        if (liveAutoCompactThreshold !== undefined) {
          context.lastKnownAutoCompactThreshold = liveAutoCompactThreshold;
        }

        // result.usage settles this turn's main loop, not the context size or
        // subagents. Successful results may correct provisional block output down.
        const {
          snapshot: accumulatedSnapshot,
          processedTokens: resultProcessedTokens,
          cacheReadTokens: resultCacheReadTokens,
        } = claudeResultLegUsage(context, result);
        // Legs retried in place (edge block, expired login) left their results unsettled.
        const retriedLegs = context.turnState?.retriedLegs;
        // Settling the retained failed result: the carry already holds its tokens.
        const resultCarried = result !== undefined && result === retriedLegs?.lastResult;
        if (resultProcessedTokens !== undefined && !resultCarried) {
          const reconciledTotal =
            context.processedTokenResultBaseline +
            (retriedLegs?.processedTokens ?? 0) +
            resultProcessedTokens;
          context.processedTokenTotal =
            status === "completed"
              ? reconciledTotal
              : Math.max(context.processedTokenTotal, reconciledTotal);
        }
        const totalProcessedTokens =
          context.processedTokenTotal > 0 ? context.processedTokenTotal : resultProcessedTokens;
        const accountedAccumulatedSnapshot = accumulatedSnapshot
          ? context.processedTokenBaselineKnown && totalProcessedTokens !== undefined
            ? { ...accumulatedSnapshot, totalProcessedTokens }
            : withoutProcessedTokenTotal(accumulatedSnapshot)
          : undefined;
        const liveSnapshot = liveContextUsage
          ? snapshotFromClaudeContextUsage(
              liveContextUsage,
              context.processedTokenBaselineKnown ? totalProcessedTokens : undefined,
            )
          : undefined;
        const lastGoodUsage = liveSnapshot ?? context.lastKnownTokenUsage;
        const maxTokens = claudeEffectiveContextBudget(context);
        if (context.tokenUsageState === "skip-compaction-call") {
          context.tokenUsageState = "awaiting-fresh-assistant";
        }
        const accountingOnlyUsage =
          context.processedTokenBaselineKnown && totalProcessedTokens !== undefined
            ? { usedTokens: 0, totalProcessedTokens }
            : undefined;
        const mergedUsageSnapshot: ThreadTokenUsageSnapshot | undefined =
          context.tokenUsageState !== "current"
            ? accountingOnlyUsage
            : !context.processedTokenBaselineKnown
              ? (lastGoodUsage ?? accountedAccumulatedSnapshot)
              : lastGoodUsage
                ? mergeClaudeTokenUsageSnapshot(
                    lastGoodUsage,
                    accountedAccumulatedSnapshot,
                    maxTokens,
                  )
                : accountedAccumulatedSnapshot;
        // The context merge preserves context size; accounting has its own final
        // value and must not inherit the merge's monotonic provisional maximum.
        let usageSnapshot = mergedUsageSnapshot
          ? {
              ...withoutProcessedTokenTotal(mergedUsageSnapshot),
              ...(context.cacheObservation ? { claudeCache: context.cacheObservation } : {}),
              tokenAccountingVersion: 1 as const,
              ...(context.processedTokenBaselineKnown && totalProcessedTokens !== undefined
                ? { totalProcessedTokens }
                : {}),
            }
          : undefined;
        const mainLoopTokens = Math.max(
          0,
          context.processedTokenTotal -
            (result ? context.processedTokenResultBaseline : context.processedTokenTurnBaseline),
        );
        // A completed result settles the main loop exactly; otherwise use the
        // cache reads of the requests observed since the last settled turn.
        const mainLoopCacheReadTokens = Math.min(
          mainLoopTokens,
          status === "completed" && resultCacheReadTokens !== undefined
            ? resultCacheReadTokens + (retriedLegs?.cacheReadTokens ?? 0)
            : context.requestUsage.unsettledCacheReadTokens(),
        );
        // A synthetic/background UI turn may be auto-closed before the SDK emits
        // a result. Its per-request usage is still final for this logical turn;
        // carry it into the next result baseline and quarantine late snapshots so
        // a later result cannot replace the cumulative total below these tokens.
        context.processedTokenResultBaseline = context.processedTokenTotal;
        context.requestUsage.settleTurn();

        // A safeguard reroute only applies to the turn that just finished.
        // Restore the user-selected model so subsequent turns do not silently
        // stay on the (heavier) fallback; the safeguard may reroute again.
        const reroutedFrom = context.rerouteOriginalApiModelId;
        if (reroutedFrom !== undefined) {
          const restoreExit = yield* Effect.exit(
            Effect.tryPromise({
              try: () => context.query.setModel(reroutedFrom),
              catch: (cause) => toError(cause, "Failed to restore Claude model after reroute."),
            }),
          );
          if (Exit.isSuccess(restoreExit)) {
            context.rerouteOriginalApiModelId = undefined;
            context.currentApiModelId = reroutedFrom;
            context.cacheObservation = claudeCacheForModel(context.cacheObservation, reroutedFrom);
            if (usageSnapshot && context.cacheObservation) {
              usageSnapshot = { ...usageSnapshot, claudeCache: context.cacheObservation };
              context.lastKnownTokenUsage = usageSnapshot;
            }
            context.lastKnownContextWindow =
              resolveClaudeApiModelIdContextWindowMaxTokens(reroutedFrom);
          }
        }

        // Auto-closing a stale synthetic turn (completed, no result) does not
        // end the CLI's own turn, so its foreground tasks may still be running.
        const settlesForegroundTasks =
          context.subagentRoot === undefined && (result !== undefined || status !== "completed");

        const turnState = context.turnState;
        if (!turnState) {
          if (settlesForegroundTasks) {
            yield* settleForegroundTasksAtTurnEnd(context, status);
          }
          if (usageSnapshot) {
            const usageStamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "thread.token-usage.updated",
              eventId: usageStamp.eventId,
              provider: PROVIDER,
              createdAt: usageStamp.createdAt,
              threadId: context.session.threadId,
              payload: {
                usage: usageSnapshot,
              },
              providerRefs: {},
            });
          }

          // Runtime ingestion drops a terminal event it cannot attribute to a
          // turn, which strands the projection in "running". The last turn this
          // session owned is the only turn this result can belong to, because a
          // newer one would still have live turn state.
          const settledTurnId = context.lastTurnId;
          if (settledTurnId === undefined) {
            yield* Effect.logWarning("claude turn result arrived with no attributable turn", {
              threadId: context.session.threadId,
              status,
            });
          }
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "turn.completed",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: context.session.threadId,
            ...(settledTurnId !== undefined ? { turnId: settledTurnId } : {}),
            payload: {
              state: status,
              ...(result?.stop_reason !== undefined ? { stopReason: result.stop_reason } : {}),
              ...(result?.usage ? { usage: result.usage } : {}),
              ...(turnResultUsage ? { modelUsage: turnResultUsage.modelUsage } : {}),
              tokenAccountingVersion: 1,
              mainLoopTokens,
              mainLoopCacheReadTokens,
              ...(typeof result?.total_cost_usd === "number" && !resultUsageUnattributable
                ? { totalCostUsd: turnResultUsage?.totalCostUsd ?? result.total_cost_usd }
                : {}),
              ...(errorMessage ? { errorMessage } : {}),
            },
            providerRefs: {},
          });
          return;
        }

        if (context.interruptRequestedTurnId !== turnState.turnId) {
          yield* cancelAgentGatewayTurn(context.gatewaySessionLease, turnState.turnId);
        }

        for (const [index, tool] of context.inFlightTools.entries()) {
          // A subagent whose launching call is still open when the launcher's
          // turn is interrupted or fails ends with it: record that outcome on
          // the call, so it never reads as a finished subagent.
          const abortedSubagentStatus =
            status !== "completed" &&
            (tool.toolName === "Task" || tool.toolName === "Agent") &&
            subagentRootContext(context).subagentRunHistory.get(tool.itemId)?.background !== true
              ? status === "failed"
                ? "failed"
                : "stopped"
              : undefined;
          const toolStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "item.completed",
            eventId: toolStamp.eventId,
            provider: PROVIDER,
            createdAt: toolStamp.createdAt,
            threadId: context.session.threadId,
            turnId: turnState.turnId,
            itemId: asRuntimeItemId(tool.itemId),
            payload: {
              itemType: tool.itemType,
              status: status === "completed" ? "completed" : "failed",
              title: tool.title,
              ...(tool.detail ? { detail: tool.detail } : {}),
              data: toolLifecycleEventData(
                tool,
                abortedSubagentStatus
                  ? { agentStates: { [tool.itemId]: { status: abortedSubagentStatus } } }
                  : undefined,
              ),
            },
            providerRefs: nativeProviderRefs(context, { providerItemId: tool.itemId }),
            raw: {
              source: "claude.sdk.message",
              method: "claude/result",
              payload: result ?? { status },
            },
          });
          if (tool.itemType === "file_change") {
            context.turnState = {
              ...turnState,
              sawFileChange: true,
            };
          }
          context.inFlightTools.delete(index);
          // An interrupted or failed launcher turn takes its foreground
          // subagents with it; close their child turns instead of leaving them
          // running forever. Background runs outlive the launching turn.
          if (abortedSubagentStatus) {
            const root = subagentRootContext(context);
            const run = root.subagentRuns.get(tool.itemId);
            if (run && !run.background) {
              run.launchTool = tool;
              yield* settleSubagentRun(root, run, abortedSubagentStatus);
            }
          }
        }
        // Clear any remaining stale entries (e.g. from interrupted content blocks)
        context.inFlightTools.clear();
        if (settlesForegroundTasks) {
          yield* settleForegroundTasksAtTurnEnd(context, status);
        }
        // synara_update_plan tells the model to leave its last step in_progress:
        // a turn that ends normally checks the plan off, while an interrupted or
        // failed one keeps the steps it never reached.
        const synaraPlanTasks = turnState.synaraPlanTasks;
        if (
          status === "completed" &&
          synaraPlanTasks?.some((task) => task.status !== "completed")
        ) {
          yield* emitTodoTasksUpdated(context, {
            tasksPayload: {
              tasks: synaraPlanTasks.map(({ task }) => ({ task, status: "completed" as const })),
            },
            rawMethod: "claude/result/synara-plan-finished",
            rawPayload: result ?? { status },
          });
        }

        for (const block of turnState.assistantTextBlockOrder) {
          yield* completeAssistantTextBlock(context, block, {
            force: true,
            rawMethod: "claude/result",
            rawPayload: result ?? { status },
          });
        }

        context.turns.push({ id: turnState.turnId });

        if (usageSnapshot) {
          const usageStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "thread.token-usage.updated",
            eventId: usageStamp.eventId,
            provider: PROVIDER,
            createdAt: usageStamp.createdAt,
            threadId: context.session.threadId,
            turnId: turnState.turnId,
            payload: {
              usage: usageSnapshot,
            },
            providerRefs: nativeProviderRefs(context),
          });
        }

        // Feed Claude edits into the same placeholder checkpoint flow used by Codex.
        if (status === "completed" && turnState.sawFileChange) {
          const diffStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "turn.diff.updated",
            eventId: diffStamp.eventId,
            provider: PROVIDER,
            createdAt: diffStamp.createdAt,
            threadId: context.session.threadId,
            turnId: turnState.turnId,
            payload: {
              unifiedDiff: "",
            },
            providerRefs: nativeProviderRefs(context),
            raw: {
              source: "claude.sdk.message",
              method: "claude/result",
              payload: result ?? { status },
            },
          });
        }

        // A compaction that ended without its boundary must not leave a spinner row.
        if (turnState.compactionInProgress) {
          yield* emitFailedCompactionProgress(context, turnState);
        }

        const stamp = yield* makeEventStamp();
        // Terminal consumers can immediately dispatch another turn. Settle the
        // live session and cursor first, with no mutation after publication.
        if (context.interruptRequestedTurnId === turnState.turnId) {
          context.interruptRequestedTurnId = undefined;
        }
        context.lastInteractionMode = turnState.interactionMode;
        context.turnState = undefined;
        context.session = {
          ...context.session,
          status: "ready",
          activeTurnId: undefined,
          updatedAt: stamp.createdAt,
          ...(status === "failed" && errorMessage ? { lastError: errorMessage } : {}),
        };
        // Only a completed turn ends at a self-contained native message; an
        // interrupted or failed one can stop on a tool_use without its result.
        if (status === "completed" && turnState.lastAssistantUuid && context.resumeSessionId) {
          context.turnBoundaries = [
            ...context.turnBoundaries.filter((entry) => entry.turnId !== turnState.turnId),
            {
              turnId: turnState.turnId,
              sessionId: context.resumeSessionId,
              assistantUuid: turnState.lastAssistantUuid,
            },
          ].slice(-CLAUDE_TURN_BOUNDARY_LIMIT);
        }
        yield* updateResumeCursor(context, stamp.createdAt);

        yield* offerRuntimeEvent(context, {
          type: "turn.completed",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          turnId: turnState.turnId,
          payload: {
            state: status,
            ...(turnState.explicitCompaction
              ? {
                  contextCompacted:
                    status === "completed" &&
                    turnState.explicitCompaction.boundaryObserved &&
                    result?.session_id === turnState.explicitCompaction.nativeSessionId,
                }
              : {}),
            ...(result?.stop_reason !== undefined ? { stopReason: result.stop_reason } : {}),
            ...(result?.usage ? { usage: result.usage } : {}),
            ...(turnResultUsage ? { modelUsage: turnResultUsage.modelUsage } : {}),
            claudeResultObserved: result !== undefined,
            ...(turnState.assistantError ? { errorCode: turnState.assistantError.code } : {}),
            ...(turnState.assistantError?.httpStatus !== undefined
              ? { httpStatus: turnState.assistantError.httpStatus }
              : {}),
            ...(status === "failed" && turnState.assistantError?.code === "rate_limit"
              ? {
                  usageLimit: {
                    resetAt: usageLimitResetAt(
                      turnState.usageLimitWindows,
                      Date.parse(stamp.createdAt),
                    ),
                  },
                }
              : {}),
            tokenAccountingVersion: 1,
            mainLoopTokens,
            mainLoopCacheReadTokens,
            ...(typeof result?.total_cost_usd === "number" && !resultUsageUnattributable
              ? { totalCostUsd: turnResultUsage?.totalCostUsd ?? result.total_cost_usd }
              : {}),
            ...(errorMessage ? { errorMessage } : {}),
          },
          providerRefs: nativeProviderRefs(context),
        });
      });

    // A subagent run gets its own scoped context sharing the parent session/query:
    // the same handlers project its messages, but every event carries subagentRefs
    // (providerThreadId = Task tool_use_id, providerParentThreadId = parent thread),
    // so ingestion's provider-ref path routes it to the `subagent:<parent>:<toolUseId>`
    // child thread and the reactor's interrupt decoding hands the toolUseId back here.
    //
    // Runs live flat on the root context. A nested spawn (a subagent launching
    // another) records its launcher in ownerToolUseId; its child thread still
    // hangs off the main thread, while its lifecycle reports to the launcher.
    const ensureSubagentRun = (
      context: ClaudeSessionContext,
      toolUseId: string,
    ): ClaudeSubagentRun => {
      const existing = context.subagentRuns.get(toolUseId);
      if (existing) {
        return existing;
      }
      // A resumed subagent continues on its existing run and child thread.
      const previous = context.subagentRunHistory.get(toolUseId);
      if (previous) {
        context.subagentRunHistory.delete(toolUseId);
        context.subagentRunHistory.set(toolUseId, previous);
        context.subagentRuns.set(toolUseId, previous);
        return previous;
      }
      const ownerToolUseId = context.subagentToolOwners.get(toolUseId);
      const launcher =
        (ownerToolUseId !== undefined
          ? context.subagentRunHistory.get(ownerToolUseId)?.context
          : undefined) ?? context;
      const launchTool = findInFlightTool(launcher, toolUseId);
      const run: ClaudeSubagentRun = {
        toolUseId,
        taskId: undefined,
        ownerToolUseId,
        background: launchTool?.input.run_in_background === true,
        launchTurnId: launcher.turnState?.turnId,
        launchTool,
        lastBrief: undefined,
        reportedModel: undefined,
        title:
          typeof launchTool?.input.description === "string"
            ? nonEmptyTrimmed(launchTool.input.description)
            : undefined,
        context: {
          session: context.session,
          commandDiscoveryKey: context.commandDiscoveryKey,
          accountDiscoveryKey: context.accountDiscoveryKey,
          modelCatalog: context.modelCatalog,
          currentModelCapabilities: context.currentModelCapabilities,
          ...(context.lifecycleGeneration === undefined
            ? {}
            : { lifecycleGeneration: context.lifecycleGeneration }),
          promptQueue: context.promptQueue,
          query: context.query,
          artifactsEnabled: context.artifactsEnabled,
          processOwner: context.processOwner,
          cacheProcessId: context.cacheProcessId,
          stoppedSignal: context.stoppedSignal,
          pendingCompactionPreparations: new Set(),
          streamFiber: undefined,
          startedAt: context.startedAt,
          basePermissionMode: context.basePermissionMode,
          spawnPermissionMode: context.spawnPermissionMode,
          // Subagent contexts only project events for an already-running CLI;
          // they never dispatch the first prompt, so spawn state is not theirs
          // to prove.
          firstTurnSpawnModeAuthoritative: false,
          lastInteractionMode: undefined,
          currentApiModelId: undefined,
          resumeSessionId: undefined,
          pendingApprovals: new Map(),
          approvalsAlwaysAllowedForSession: false,
          pendingUserInputs: new Map(),
          turns: [],
          inFlightTools: new Map(),
          trackedTasks: new Map(),
          turnState: undefined,
          lastTurnId: undefined,
          interruptRequestedTurnId: undefined,
          lastKnownContextWindow: context.lastKnownContextWindow,
          currentAutoCompactWindow: context.currentAutoCompactWindow,
          currentAlwaysThinkingEnabled: undefined,
          currentEffort: context.currentEffort,
          currentUltracode: context.currentUltracode,
          currentFastMode: context.currentFastMode,
          lastKnownAutoCompactThreshold: context.lastKnownAutoCompactThreshold,
          // Session-level context usage controls answer for the main conversation
          // only; subagent completion must not poll them.
          contextUsageControlEnabled: false,
          lastKnownTokenUsage: undefined,
          tokenUsageState: "current",
          compactionMessageId: undefined,
          processedTokenTotal: 0,
          processedTokenTurnBaseline: 0,
          processedTokenResultBaseline: 0,
          processedTokenBaselineKnown: true,
          requestUsage: new ClaudeRequestUsage(),
          lastResultUuid: undefined,
          lastFastModeSignature: undefined,
          lastAssistantUuid: undefined,
          turnBoundaries: [],
          lastThreadStartedId: undefined,
          rerouteOriginalApiModelId: undefined,
          emittedContextUsageWarnings: new Set(),
          stopped: false,
          warnedUnhandledSdkKinds: context.warnedUnhandledSdkKinds,
          subagentRuns: new Map(),
          pendingSubagentSteers: new Map(),
          pendingSubagentStops: new Set(),
          knownBackgroundTaskIds: new Set(),
          taskTurnIds: new Map(),
          terminalTaskIds: new Set(),
          foregroundTasks: new Map(),
          pendingSteers: new Map(),
          turnEndSettledTaskIds: new Set(),
          settledSubagentToolUseIds: new Map(),
          subagentToolOwners: new Map(),
          subagentRunHistory: new Map(),
          subagentToolUseIdByTaskId: new Map(),
          subagentToolUseIdAliases: new Map(),
          subagentTaskOwners: new Map(),
          liveWorkflowTaskIds: new Set(),
          knownWorkflowTaskIds: new Set(),
          workflowTaskIdByMemberTaskId: new Map(),
          workflowRuntimePollers: new Map(),
          workflowAgentLabels: new Map(),
          workflowRuntimeStates: new Map(),
          subagentRefs: {
            providerThreadId: toolUseId,
            providerParentThreadId: context.session.threadId,
          },
          subagentRoot: context,
        },
      };
      context.subagentRuns.set(toolUseId, run);
      context.subagentRunHistory.set(toolUseId, run);
      return run;
    };

    // Where a task lifecycle event belongs. SDK task messages carry no
    // parent_tool_use_id, so ownership comes from the spawning tool call:
    // - a subagent's own task reports to whoever launched it (`run` is set);
    // - work a subagent started itself (a background Bash, a Monitor) belongs on
    //   that subagent's child thread;
    // - everything else stays on the main thread.
    const resolveTaskEventOwner = (
      root: ClaudeSessionContext,
      taskId: string,
      toolUseId?: string,
    ): { readonly target: ClaudeSessionContext; readonly run?: ClaudeSubagentRun } => {
      const subagentToolUseId =
        root.subagentToolUseIdByTaskId.get(taskId) ??
        (toolUseId !== undefined ? resolveSubagentToolUseId(root, toolUseId) : undefined);
      const run =
        subagentToolUseId !== undefined
          ? root.subagentRunHistory.get(subagentToolUseId)
          : undefined;
      if (run) {
        return { target: subagentLauncherContext(root, run), run };
      }
      const ownerToolUseId =
        root.subagentTaskOwners.get(taskId) ??
        (toolUseId !== undefined ? root.subagentToolOwners.get(toolUseId) : undefined);
      const owner =
        ownerToolUseId !== undefined ? root.subagentRunHistory.get(ownerToolUseId) : undefined;
      return { target: owner?.context ?? root };
    };

    // background_tasks_changed is a level snapshot that usually precedes the
    // task_started of what it announces. Prefer the explicit parent_task_id
    // (a subagent's native task id) when present; otherwise match the still-open
    // tool call that launched it by description or raw Bash command.
    const resolveBackgroundTaskOwner = (
      root: ClaudeSessionContext,
      task: {
        readonly task_id: string;
        readonly description: string;
        readonly parent_task_id?: string;
      },
    ): ClaudeSessionContext => {
      const known = resolveTaskEventOwner(root, task.task_id);
      if (known.run || known.target !== root) {
        return known.target;
      }
      const parentTaskId =
        typeof task.parent_task_id === "string" ? task.parent_task_id.trim() : "";
      if (parentTaskId.length > 0) {
        const parentToolUseId = root.subagentToolUseIdByTaskId.get(parentTaskId);
        const parentRun =
          parentToolUseId !== undefined ? root.subagentRunHistory.get(parentToolUseId) : undefined;
        if (parentRun) {
          return parentRun.context;
        }
      }
      const description = task.description.trim();
      if (description.length === 0) {
        return root;
      }
      const launchedBy = (context: ClaudeSessionContext) =>
        Array.from(context.inFlightTools.values()).some((tool) => {
          const toolDescription =
            typeof tool.input.description === "string" ? tool.input.description.trim() : "";
          const toolCommand =
            typeof tool.input.command === "string" ? tool.input.command.trim() : "";
          return toolDescription === description || toolCommand === description;
        });
      if (launchedBy(root)) {
        return root;
      }
      for (const run of root.subagentRuns.values()) {
        if (launchedBy(run.context)) {
          return run.context;
        }
      }
      return root;
    };

    // Opens a tool item and emits item.started. Streaming turns key the entry
    // by stream block index; complete-message turns (subagent conversations
    // arrive without stream events) use synthetic negative keys that stream
    // deltas can never reference.
    const openInFlightTool = (
      context: ClaudeSessionContext,
      input: {
        readonly blockIndex: number;
        readonly toolName: string;
        readonly itemId: string;
        readonly toolInput: Record<string, unknown>;
        readonly rawMethod: string;
        readonly rawPayload: unknown;
      },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const itemType = classifyToolItemType(input.toolName);
        const serializedInput = toolInputFingerprint(input.toolInput);
        const inputFingerprint =
          Object.keys(input.toolInput).length > 0 ? serializedInput : undefined;
        const detail = summarizeToolRequest(
          input.toolName,
          input.toolInput,
          serializedInput ?? undefined,
        );

        const tool: ToolInFlight = {
          itemId: input.itemId,
          itemType,
          toolName: input.toolName,
          title: titleForTool(itemType),
          detail,
          input: input.toolInput,
          partialInputJson: "",
          ...(inputFingerprint ? { lastEmittedInputFingerprint: inputFingerprint } : {}),
        };
        context.inFlightTools.set(input.blockIndex, tool);
        if (context.subagentRefs && context.subagentRoot) {
          context.subagentRoot.subagentToolOwners.set(
            input.itemId,
            context.subagentRefs.providerThreadId,
          );
        }

        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "item.started",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
          itemId: asRuntimeItemId(tool.itemId),
          payload: {
            itemType: tool.itemType,
            status: "inProgress",
            title: tool.title,
            ...(tool.detail ? { detail: tool.detail } : {}),
            data: toolLifecycleEventData(tool),
          },
          providerRefs: nativeProviderRefs(context, { providerItemId: tool.itemId }),
          raw: {
            source: "claude.sdk.message",
            method: input.rawMethod,
            payload: input.rawPayload,
          },
        });
        if (tool.toolName === "TodoWrite") {
          yield* emitTodoTasksUpdated(context, {
            tasksPayload: normalizeClaudeTodoTasks(input.toolInput),
            toolUseId: tool.itemId,
            rawMethod: input.rawMethod,
            rawPayload: input.rawPayload,
          });
        }
      });

    // A turn contains several API messages, each of which reuses block indices.
    const emitReasoning = (
      context: ClaudeSessionContext,
      index: number,
      text: string,
      complete: boolean,
      snapshot?: { key: string },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const turn = context.turnState;
        if (!turn) return;
        const key = snapshot?.key ?? `${turn.reasoningMessageId ?? "partial"}:${index}`;
        let block = turn.reasoningBlocks.get(key);
        if ((!snapshot && block?.completed) || (!block && text.length === 0)) return;
        if (snapshot && block) {
          block.snapshotReceived = true;
          if (block.completed && block.text === text.slice(0, 8_000)) return;
        }
        if (!block) {
          block = { itemId: yield* Random.nextUUIDv4, text: "", completed: false };
          turn.reasoningBlocks.set(key, block);
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "item.started",
            ...stamp,
            provider: PROVIDER,
            threadId: context.session.threadId,
            turnId: turn.turnId,
            itemId: asRuntimeItemId(block.itemId),
            payload: { itemType: "reasoning", status: "inProgress", title: "Thinking" },
            providerRefs: nativeProviderRefs(context),
          });
        }
        const snapshotText = snapshot ? text.slice(0, 8_000) : undefined;
        const delta =
          snapshotText !== undefined
            ? snapshotText.startsWith(block.text)
              ? snapshotText.slice(block.text.length)
              : ""
            : text.slice(0, Math.max(0, 8_000 - block.text.length));
        if (snapshotText !== undefined) {
          block.text = snapshotText;
          block.snapshotReceived = true;
        } else {
          block.text += delta;
        }
        if (delta.length > 0) {
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "content.delta",
            ...stamp,
            provider: PROVIDER,
            threadId: context.session.threadId,
            turnId: turn.turnId,
            itemId: asRuntimeItemId(block.itemId),
            payload: { streamKind: "reasoning_text", delta },
            providerRefs: nativeProviderRefs(context),
          });
        }
        if (complete) {
          block.completed = true;
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "item.completed",
            ...stamp,
            provider: PROVIDER,
            threadId: context.session.threadId,
            turnId: turn.turnId,
            itemId: asRuntimeItemId(block.itemId),
            payload: {
              itemType: "reasoning",
              status: "completed",
              title: "Thinking",
              detail: block.text,
            },
            providerRefs: nativeProviderRefs(context),
          });
        }
      });

    const handleStreamEvent = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (message.type !== "stream_event") {
          return;
        }

        const { event } = message;
        if (event.type === "message_start" && context.turnState) {
          context.turnState.reasoningMessageId = event.message.id;
        }
        if (event.type === "content_block_start" && event.content_block.type === "thinking") {
          yield* emitReasoning(context, event.index, event.content_block.thinking, false);
          return;
        }
        if (event.type === "content_block_delta" && event.delta.type === "thinking_delta") {
          yield* emitReasoning(context, event.index, event.delta.thinking ?? "", false);
          return;
        }
        if (event.type === "content_block_stop") {
          yield* emitReasoning(context, event.index, "", true);
        }

        if (event.type === "message_start" && !context.subagentRefs) {
          context.cacheRequestStartedAt = { messageId: event.message.id, at: yield* nowIso };
        }

        if (event.type === "content_block_delta") {
          if (event.delta.type === "text_delta" && context.turnState) {
            const deltaText = event.delta.text;
            if (deltaText.length === 0) return;
            const streamKind = "assistant_text" as const;
            const assistantBlockEntry = yield* ensureAssistantTextBlock(context, event.index);
            if (assistantBlockEntry?.block) {
              assistantBlockEntry.block.emittedTextDelta = true;
            }
            const stamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "content.delta",
              eventId: stamp.eventId,
              provider: PROVIDER,
              createdAt: stamp.createdAt,
              threadId: context.session.threadId,
              turnId: context.turnState.turnId,
              ...(assistantBlockEntry?.block
                ? { itemId: asRuntimeItemId(assistantBlockEntry.block.itemId) }
                : {}),
              payload: {
                streamKind,
                delta: deltaText,
              },
              providerRefs: nativeProviderRefs(context),
              raw: {
                source: "claude.sdk.message",
                method: "claude/stream_event/content_block_delta",
                payload: {},
              },
            });
            return;
          }

          if (event.delta.type === "input_json_delta") {
            const tool = context.inFlightTools.get(event.index);
            if (!tool || typeof event.delta.partial_json !== "string") {
              return;
            }

            const partialInputJson = tool.partialInputJson + event.delta.partial_json;
            const parsedInput = tryParseCompleteJsonRecord(partialInputJson);
            const detail = parsedInput
              ? summarizeToolRequest(tool.toolName, parsedInput.value, parsedInput.serialized)
              : tool.detail;
            let nextTool: ToolInFlight = {
              ...tool,
              partialInputJson,
              ...(parsedInput ? { input: parsedInput.value } : {}),
              ...(detail ? { detail } : {}),
            };

            const nextFingerprint =
              parsedInput && Object.keys(parsedInput.value).length > 0
                ? parsedInput.serialized
                : undefined;
            context.inFlightTools.set(event.index, nextTool);

            if (
              !parsedInput ||
              !nextFingerprint ||
              tool.lastEmittedInputFingerprint === nextFingerprint
            ) {
              return;
            }

            nextTool = {
              ...nextTool,
              lastEmittedInputFingerprint: nextFingerprint,
            };
            context.inFlightTools.set(event.index, nextTool);

            const stamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "item.updated",
              eventId: stamp.eventId,
              provider: PROVIDER,
              createdAt: stamp.createdAt,
              threadId: context.session.threadId,
              ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
              itemId: asRuntimeItemId(nextTool.itemId),
              payload: {
                itemType: nextTool.itemType,
                status: "inProgress",
                title: nextTool.title,
                ...(nextTool.detail ? { detail: nextTool.detail } : {}),
                data: toolLifecycleEventData(nextTool),
              },
              providerRefs: nativeProviderRefs(context, { providerItemId: nextTool.itemId }),
              raw: {
                source: "claude.sdk.message",
                method: "claude/stream_event/content_block_delta/input_json_delta",
                payload: {},
              },
            });
            if (nextTool.toolName === "TodoWrite") {
              yield* emitTodoTasksUpdated(context, {
                tasksPayload: normalizeClaudeTodoTasks(nextTool.input),
                toolUseId: nextTool.itemId,
                rawMethod: "claude/stream_event/content_block_delta/input_json_delta",
                rawPayload: message,
              });
            }
          }
          return;
        }

        if (event.type === "content_block_start") {
          const { index, content_block: block } = event;
          if (block.type === "text") {
            yield* ensureAssistantTextBlock(context, index, {
              fallbackText: extractContentBlockText(block),
            });
            return;
          }
          if (
            block.type !== "tool_use" &&
            block.type !== "server_tool_use" &&
            block.type !== "mcp_tool_use"
          ) {
            return;
          }
          const toolName = block.name;
          // AskUserQuestion / ExitPlanMode are rendered by their own runtime channels;
          // emitting a generic tool item here would duplicate them as a raw row.
          if (isClientSurfacedClaudeTool(toolName)) {
            return;
          }
          yield* openInFlightTool(context, {
            blockIndex: index,
            toolName,
            itemId: block.id,
            toolInput:
              typeof block.input === "object" && block.input !== null
                ? (block.input as Record<string, unknown>)
                : {},
            rawMethod: "claude/stream_event/content_block_start",
            rawPayload: message,
          });
          return;
        }

        if (event.type === "content_block_stop") {
          const { index } = event;
          const assistantBlock = context.turnState?.assistantTextBlocks.get(index);
          if (assistantBlock) {
            assistantBlock.streamClosed = true;
            yield* completeAssistantTextBlock(context, assistantBlock, {
              rawMethod: "claude/stream_event/content_block_stop",
              rawPayload: message,
            });
            return;
          }
          const tool = context.inFlightTools.get(index);
          if (!tool) {
            return;
          }
        }
      });

    const handleUserMessage = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (message.type !== "user") {
          return;
        }

        // A subagent conversation's user turns are what its launcher sent it:
        // the brief, or a later message on resume.
        const subagentRoot = subagentRootContext(context);
        const subagentBrief = context.subagentRefs ? subagentUserMessageText(message) : undefined;
        const briefRun = context.subagentRefs
          ? subagentRoot.subagentRunHistory.get(context.subagentRefs.providerThreadId)
          : undefined;
        if (subagentBrief !== undefined && briefRun) {
          yield* emitSubagentBrief(briefRun, subagentBrief, message);
        }

        for (const toolResult of toolResultBlocksFromUserMessage(message)) {
          const toolEntry = Array.from(context.inFlightTools.entries()).find(
            ([, tool]) => tool.itemId === toolResult.toolUseId,
          );
          if (!toolEntry) {
            continue;
          }

          const [index, tool] = toolEntry;
          const itemStatus = toolResult.isError ? "failed" : "completed";
          const isSubagentLaunch = tool.toolName === "Task" || tool.toolName === "Agent";
          // A user-stopped task returns an error-shaped tool_result; the settled
          // status stamps a per-agent state so the row reads "Stopped" (or
          // "Failed"), not whatever the tool_result shape implies.
          const settledStatus = isSubagentLaunch
            ? subagentRoot.settledSubagentToolUseIds.get(tool.itemId)
            : undefined;
          const toolData = toolLifecycleEventData(tool, {
            result: toolResult.block,
            ...(settledStatus !== undefined && settledStatus !== "completed"
              ? { agentStates: { [tool.itemId]: { status: settledStatus } } }
              : {}),
          });

          const updatedStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "item.updated",
            eventId: updatedStamp.eventId,
            provider: PROVIDER,
            createdAt: updatedStamp.createdAt,
            threadId: context.session.threadId,
            ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
            itemId: asRuntimeItemId(tool.itemId),
            payload: {
              itemType: tool.itemType,
              status: toolResult.isError ? "failed" : "inProgress",
              title: tool.title,
              ...(tool.detail ? { detail: tool.detail } : {}),
              data: toolData,
            },
            providerRefs: nativeProviderRefs(context, { providerItemId: tool.itemId }),
            raw: {
              source: "claude.sdk.message",
              method: "claude/user",
              payload: message,
            },
          });

          const streamKind = toolResultStreamKind(tool.itemType);
          if (streamKind && toolResult.text.length > 0 && context.turnState) {
            const deltaStamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "content.delta",
              eventId: deltaStamp.eventId,
              provider: PROVIDER,
              createdAt: deltaStamp.createdAt,
              threadId: context.session.threadId,
              turnId: context.turnState.turnId,
              itemId: asRuntimeItemId(tool.itemId),
              payload: {
                streamKind,
                delta: toolResult.text,
              },
              providerRefs: nativeProviderRefs(context, { providerItemId: tool.itemId }),
              raw: {
                source: "claude.sdk.message",
                method: "claude/user",
                payload: {},
              },
            });
          }

          if (
            applyClaudeTaskToolResult(
              context.trackedTasks,
              tool,
              toolResult.block,
              toolResult.structuredResult,
              toolResult.isError,
            )
          ) {
            yield* updateResumeCursor(context);
            yield* emitTrackedTasksUpdated(context, {
              toolUseId: tool.itemId,
              rawPayload: message,
            });
          }

          // Shown only once the gateway accepted it, so a refused plan never
          // reaches the user while the model is told to resend it.
          if (tool.toolName === CLAUDE_SYNARA_UPDATE_PLAN_TOOL_NAME && !toolResult.isError) {
            const tasksPayload = normalizeSynaraPlanTasks(tool.input);
            if (tasksPayload && context.turnState) {
              context.turnState.synaraPlanTasks = tasksPayload.tasks;
            }
            yield* emitTodoTasksUpdated(context, {
              tasksPayload,
              toolUseId: tool.itemId,
              rawMethod: "claude/user/synara-plan-result",
              rawPayload: message,
            });
          }

          // The Workflow tool returns async_launched with the persisted script
          // path and runId; surfacing them on task.updated is what lets the
          // panel offer stop-then-resume.
          const workflowLaunch =
            tool.toolName === "Workflow"
              ? (parseClaudeWorkflowLaunch(toolResult.structuredResult) ??
                (toolResult.text.length > 0
                  ? parseClaudeWorkflowLaunchFromText(toolResult.text)
                  : undefined))
              : undefined;
          const workflowLaunchTaskId =
            workflowLaunch?.taskId ??
            (context.liveWorkflowTaskIds.size === 1
              ? Array.from(context.liveWorkflowTaskIds)[0]
              : undefined);
          if (workflowLaunch && workflowLaunchTaskId) {
            const launchStamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "task.updated",
              eventId: launchStamp.eventId,
              provider: PROVIDER,
              createdAt: launchStamp.createdAt,
              threadId: context.session.threadId,
              ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
              payload: {
                taskId: RuntimeTaskId.makeUnsafe(workflowLaunchTaskId),
                ...(workflowLaunch.runId ? { workflowRunId: workflowLaunch.runId } : {}),
                ...(workflowLaunch.scriptPath
                  ? { workflowScriptPath: workflowLaunch.scriptPath }
                  : {}),
              },
              providerRefs: nativeProviderRefs(context, { providerItemId: tool.itemId }),
              raw: {
                source: "claude.sdk.message",
                method: "claude/user",
                payload: message,
              },
            });
            if (workflowLaunch.transcriptDir) {
              startWorkflowRuntimePoller(
                context,
                workflowLaunchTaskId,
                workflowLaunch.transcriptDir,
              );
            }
          }

          const completedStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "item.completed",
            eventId: completedStamp.eventId,
            provider: PROVIDER,
            createdAt: completedStamp.createdAt,
            threadId: context.session.threadId,
            ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
            itemId: asRuntimeItemId(tool.itemId),
            payload: {
              itemType: tool.itemType,
              status: itemStatus,
              title: tool.title,
              ...(tool.detail ? { detail: tool.detail } : {}),
              data: toolData,
            },
            providerRefs: nativeProviderRefs(context, { providerItemId: tool.itemId }),
            raw: {
              source: "claude.sdk.message",
              method: "claude/user",
              payload: message,
            },
          });

          if (tool.itemType === "file_change" && context.turnState) {
            context.turnState = {
              ...context.turnState,
              sawFileChange: true,
            };
          }
          context.inFlightTools.delete(index);
          if (isSubagentLaunch) {
            yield* handleSubagentLaunchResult(context, tool, toolResult);
          }
        }
      });

    // The launching Task tool_result is a foreground subagent's hand-back: it
    // closes the child thread even when no terminal task event arrives.
    // Background launches (and moves to the background) return early and
    // settle later through task_notification.
    const handleSubagentLaunchResult = (
      launcher: ClaudeSessionContext,
      tool: ToolInFlight,
      toolResult: { readonly isError: boolean; readonly structuredResult: unknown },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const root = subagentRootContext(launcher);
        const run = root.subagentRunHistory.get(tool.itemId);
        if (!run) {
          return;
        }
        run.launchTool = tool;
        const structured = toolResult.structuredResult;
        const launchStatus =
          structured !== null && typeof structured === "object"
            ? (structured as { status?: unknown }).status
            : undefined;
        if (launchStatus === "async_launched" || launchStatus === "remote_launched") {
          run.background = true;
          if (run.taskId !== undefined) root.foregroundTasks.delete(run.taskId);
          return;
        }
        if (root.subagentRuns.get(run.toolUseId) !== run || run.background) {
          return;
        }
        if (launchStatus === "completed" || toolResult.isError) {
          yield* settleSubagentRun(root, run, toolResult.isError ? "failed" : "completed");
        }
      });

    // Surfaces what a subagent was told (its brief, or a resume message) on its
    // child thread; ingestion records it as a message from the launching agent.
    const emitSubagentBrief = (
      run: ClaudeSubagentRun,
      text: string,
      rawPayload: unknown,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (run.lastBrief === text) {
          return;
        }
        run.lastBrief = text;
        yield* ensureSyntheticTurn(run.context);
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(run.context, {
          type: "item.completed",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: run.context.session.threadId,
          ...(run.context.turnState
            ? { turnId: asCanonicalTurnId(run.context.turnState.turnId) }
            : {}),
          itemId: asRuntimeItemId(stamp.eventId),
          payload: {
            itemType: "user_message",
            status: "completed",
            title: "Subagent brief",
            detail: text,
          },
          providerRefs: nativeProviderRefs(run.context),
          raw: {
            source: "claude.sdk.message",
            method: "claude/user",
            payload: rawPayload,
          },
        });
      });

    // A queued steer is only delivered on the subagent's next tool call. When
    // the subagent settles first, tell the user instead of dropping it.
    const dropPendingSubagentSteers = (
      root: ClaudeSessionContext,
      run: ClaudeSubagentRun,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const pending = root.pendingSubagentSteers.get(run.toolUseId);
        root.pendingSubagentSteers.delete(run.toolUseId);
        if (!pending || pending.length === 0) {
          return;
        }
        const undelivered = pending.join("\n\n");
        yield* emitRuntimeWarning(
          run.context,
          "Message not delivered: the subagent finished before its next step, so it never read your message.",
          { reason: "subagent-steer-undelivered", undeliveredMessage: undelivered },
        );
      });

    // One terminal path for a subagent run, whatever reported it (terminal
    // task_updated, task_notification, the foreground hand-back, the launcher's
    // turn ending, or session stop). Idempotent: only a live run settles.
    const settleSubagentRun = (
      root: ClaudeSessionContext,
      run: ClaudeSubagentRun,
      status: "completed" | "failed" | "stopped",
      errorMessage?: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (root.subagentRuns.get(run.toolUseId) !== run) {
          return;
        }
        yield* dropPendingSubagentSteers(root, run);
        root.subagentRuns.delete(run.toolUseId);
        // Foreground hand-back can settle without a task_notification. Its
        // native task no longer pins an inactive routing/context cache entry.
        if (run.taskId !== undefined) root.terminalTaskIds.add(run.taskId);
        root.pendingSubagentStops.delete(run.toolUseId);
        root.settledSubagentToolUseIds.set(run.toolUseId, status);
        if (run.context.turnState) {
          yield* completeTurn(run.context, claudeTaskTurnStatus(status), errorMessage);
        }
      });

    // A background subagent's launching tool call completed long before the
    // subagent did. Re-publish that call with the subagent's final state so a
    // failed or stopped background run does not keep reading "Completed".
    // Session stop passes the launcher it resolved before clearing run history.
    const emitSubagentFinalState = (
      root: ClaudeSessionContext,
      run: ClaudeSubagentRun,
      status: "completed" | "failed" | "stopped",
      launcher: ClaudeSessionContext = subagentLauncherContext(root, run),
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const tool = run.launchTool;
        if (!tool || findInFlightTool(launcher, run.toolUseId)) {
          return;
        }
        const turnId = run.launchTurnId ?? launcher.turnState?.turnId;
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(launcher, {
          type: "item.updated",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: launcher.session.threadId,
          ...(turnId ? { turnId: asCanonicalTurnId(turnId) } : {}),
          itemId: asRuntimeItemId(tool.itemId),
          payload: {
            itemType: tool.itemType,
            status: "completed",
            title: tool.title,
            ...(tool.detail ? { detail: tool.detail } : {}),
            data: toolLifecycleEventData(tool, {
              agentStates: { [run.toolUseId]: { status } },
            }),
          },
          providerRefs: nativeProviderRefs(launcher, { providerItemId: tool.itemId }),
          raw: {
            source: "claude.sdk.message",
            method: "claude/system/task_notification",
            payload: { taskId: run.taskId, status },
          },
        });
      });

    // Shows the Monitor events that woke the agent into the current turn. The SDK
    // stream omits them, so they are read back from the session transcript. The
    // read runs beside the stream so file I/O never reorders stream handling.
    const emitMonitorEvents = (context: ClaudeSessionContext): Effect.Effect<void> =>
      Effect.gen(function* () {
        const cursor = context.monitorEventCursor;
        const sessionId = context.resumeSessionId;
        if (!cursor || !context.turnState || !sessionId) {
          return;
        }
        const turnId = asCanonicalTurnId(context.turnState.turnId);
        yield* Effect.gen(function* () {
          const events = yield* readClaudeMonitorEvents(fileSystem, cursor, {
            sessionId,
            configDir: context.claudeConfigDir,
            notBefore: context.startedAt,
          });
          for (const event of events) {
            if (context.stopped) return;
            const stamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "runtime.warning",
              eventId: stamp.eventId,
              provider: PROVIDER,
              // The notification time places the row above the reply it prompted.
              createdAt: event.createdAt,
              threadId: context.session.threadId,
              turnId,
              payload: {
                message: event.message,
                detail: {
                  type: "system",
                  subtype: "monitor_event",
                  task_id: event.taskId,
                  notificationId: event.id,
                  name: event.name,
                  output: event.output,
                  outcome: event.outcome,
                },
              },
              providerRefs: nativeProviderRefs(context),
            });
          }
        }).pipe(Effect.forkIn(adapterScope));
      });

    // Auto-start a synthetic turn for messages that arrive without an active turn
    // (e.g., background agent/subagent responses between user prompts).
    const ensureSyntheticTurn = (context: ClaudeSessionContext): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (context.turnState) {
          return;
        }
        const turnId = TurnId.makeUnsafe(yield* Random.nextUUIDv4);
        const startedAt = yield* nowIso;
        context.turnState = {
          turnId,
          startedAt,
          interactionMode: "default",
          synthetic: true,
          assistantTextBlocks: new Map(),
          reasoningBlocks: new Map(),
          assistantTextBlockOrder: [],
          capturedProposedPlanKeys: new Set(),
          sawFileChange: false,
          nextSyntheticAssistantBlockIndex: -1,
          assistantMessageBlockBase: 0,
        };
        context.processedTokenTurnBaseline = context.processedTokenTotal;
        context.lastTurnId = turnId;
        context.session = {
          ...context.session,
          status: "running",
          activeTurnId: turnId,
          updatedAt: startedAt,
        };
        const turnStartedStamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(context, {
          type: "turn.started",
          eventId: turnStartedStamp.eventId,
          provider: PROVIDER,
          createdAt: turnStartedStamp.createdAt,
          threadId: context.session.threadId,
          turnId,
          payload: {},
          providerRefs: {
            ...nativeProviderRefs(context),
            providerTurnId: turnId,
          },
          raw: {
            source: "claude.sdk.message",
            method: "claude/synthetic-turn-start",
            payload: {},
          },
        });
        // A turn without a user prompt may have been started by a Monitor event.
        yield* emitMonitorEvents(context);
      });

    // Transcript marker on the child thread, emitted only at actual delivery
    // (the PreToolUse hook fired inside the subagent), never on enqueue.
    const emitSubagentSteerDelivered = (
      run: ClaudeSubagentRun,
      message: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* ensureSyntheticTurn(run.context);
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(run.context, {
          type: "turn.steered",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: run.context.session.threadId,
          ...(run.context.turnState
            ? { turnId: asCanonicalTurnId(run.context.turnState.turnId) }
            : {}),
          payload: {
            message,
            target: "subagent",
          },
          providerRefs: nativeProviderRefs(run.context),
          raw: {
            source: "claude.sdk.hook",
            method: "hooks/PreToolUse",
            payload: {
              taskId: run.taskId,
              toolUseId: run.toolUseId,
            },
          },
        });
      });

    const handleAssistantMessage = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (message.type !== "assistant") {
          return;
        }

        yield* ensureSyntheticTurn(context);
        const errorText = message.error ? extractTextContent(message.message?.content) : "";
        const edgeBlocked =
          message.error !== undefined && isClaudeEdgeBlockedError(message.error, errorText);
        const httpStatus =
          message.error === undefined
            ? undefined
            : edgeBlocked
              ? 403
              : claudeApiErrorStatus(errorText);
        const expiredLoginRetry =
          message.error !== undefined &&
          !edgeBlocked &&
          canRetryExpiredLogin(context, message.error, httpStatus);
        if (message.error && context.turnState) {
          context.turnState = {
            ...context.turnState,
            assistantError: {
              ...(edgeBlocked
                ? {
                    code: CLAUDE_EDGE_BLOCKED_ERROR_CODE,
                    message: claudeEdgeBlockedMessage(
                      context.turnState.edgeBlockRetryAttempts ?? 0,
                    ),
                  }
                : { code: message.error, message: claudeAssistantErrorMessage(message.error) }),
              ...(httpStatus !== undefined ? { httpStatus } : {}),
            },
          };
        }
        if (message.error === "rate_limit" && context.turnState && "api_error_params" in message) {
          // The SDK can throttle unchanged rate_limit_event frames; a typed refusal
          // still carries its current structured limit info on the assistant error.
          const windows = claudeUsageLimitWindows(
            context.turnState.usageLimitWindows,
            message.api_error_params,
            Date.now(),
          );
          if (windows !== undefined) context.turnState.usageLimitWindows = windows;
        }
        const content = message.message?.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (!block || typeof block !== "object") {
              continue;
            }
            const toolUse = block as {
              type?: unknown;
              id?: unknown;
              name?: unknown;
              input?: unknown;
            };
            const isToolUseBlock =
              toolUse.type === "tool_use" ||
              toolUse.type === "server_tool_use" ||
              toolUse.type === "mcp_tool_use";
            if (
              isToolUseBlock &&
              context.subagentRefs !== undefined &&
              typeof toolUse.id === "string" &&
              typeof toolUse.name === "string" &&
              !isClientSurfacedClaudeTool(toolUse.name)
            ) {
              // Subagent conversations are forwarded as complete messages only
              // (no stream events), so this snapshot is the sole chance to open
              // their tool items. The parent thread always streams and opens
              // tools from content_block_start — which can arrive after this
              // snapshot, so registering here for the parent would duplicate
              // the item. Dedupe by tool-use id in case a subagent ever streams.
              const toolUseId = toolUse.id;
              const alreadyOpen = Array.from(context.inFlightTools.values()).some(
                (tool) => tool.itemId === toolUseId,
              );
              if (!alreadyOpen) {
                let syntheticIndex = -1;
                for (const key of context.inFlightTools.keys()) {
                  if (key <= syntheticIndex) {
                    syntheticIndex = key - 1;
                  }
                }
                yield* openInFlightTool(context, {
                  blockIndex: syntheticIndex,
                  toolName: toolUse.name,
                  itemId: toolUseId,
                  toolInput:
                    typeof toolUse.input === "object" && toolUse.input !== null
                      ? (toolUse.input as Record<string, unknown>)
                      : {},
                  rawMethod: "claude/assistant",
                  rawPayload: message,
                });
              }
            }
            if (toolUse.type !== "tool_use" || toolUse.name !== "ExitPlanMode") {
              continue;
            }
            const planMarkdown = extractExitPlanModePlan(toolUse.input);
            if (!planMarkdown) {
              continue;
            }
            yield* emitProposedPlanCompleted(context, {
              planMarkdown,
              toolUseId: typeof toolUse.id === "string" ? toolUse.id : undefined,
              rawSource: "claude.sdk.message",
              rawMethod: "claude/assistant",
              rawPayload: message,
            });
          }

          const taggedPlanMarkdown =
            context.turnState?.interactionMode === "plan"
              ? extractProposedPlanMarkdown(extractTextContent(content))
              : undefined;
          if (taggedPlanMarkdown) {
            yield* emitProposedPlanCompleted(context, {
              planMarkdown: taggedPlanMarkdown,
              rawSource: "claude.sdk.message",
              rawMethod: "claude/assistant/proposed-plan-block",
              rawPayload: message,
            });
          }
        }

        if (context.turnState) {
          if (Array.isArray(content)) {
            for (const [index, block] of content.entries()) {
              if (block.type !== "thinking" || typeof block.thinking !== "string") continue;
              const messageId = message.message.id ?? message.uuid;
              // Singleton snapshots omit the stream index. Reconcile them in
              // streamed block order, including blocks that have already stopped.
              // A repeated snapshot then matches its already-reconciled text.
              const candidates = Array.from(context.turnState.reasoningBlocks.entries()).filter(
                ([key]) => key.startsWith(`${messageId}:`),
              );
              const exact =
                candidates.find(
                  ([, value]) =>
                    !value.snapshotReceived && value.text === block.thinking.slice(0, 8_000),
                ) ?? candidates.find(([, value]) => value.text === block.thinking.slice(0, 8_000));
              const streamed = candidates.find(([, value]) => !value.snapshotReceived);
              yield* emitReasoning(context, index, block.thinking, true, {
                key:
                  content.length > 1
                    ? `${messageId}:${index}`
                    : (exact?.[0] ??
                      streamed?.[0] ??
                      `${messageId}:snapshot:${message.uuid}:${index}`),
              });
            }
          }
          // The CLI's "Failed to authenticate" text for an edge block, or for an
          // expired login about to be refreshed and retried, is not Claude's
          // reply; the retry or the turn error reports it instead.
          if (!edgeBlocked && !expiredLoginRetry) {
            yield* backfillAssistantTextBlocksFromSnapshot(context, message);
          }
        }

        // Capture per-API-call usage from the assistant response for accurate
        // context window tracking. Unlike task_progress (accumulated per-task),
        // this reflects the actual prompt + output size for this single API call.
        const perCallUsage = (message.message as { usage?: unknown } | undefined)?.usage;
        if (perCallUsage) {
          const messageId = message.message.id ?? message.request_id ?? message.uuid;
          const normalizedPerCallUsage = normalizeClaudeTokenUsage(
            perCallUsage as Record<string, unknown>,
            claudeEffectiveContextBudget(context),
          );
          let addedTokens = 0;
          if (normalizedPerCallUsage) {
            const cacheReadTokens = (perCallUsage as Record<string, unknown>)
              .cache_read_input_tokens;
            addedTokens = context.requestUsage.add(
              messageId,
              normalizedPerCallUsage.totalProcessedTokens ?? normalizedPerCallUsage.usedTokens,
              typeof cacheReadTokens === "number" && Number.isFinite(cacheReadTokens)
                ? Math.max(0, cacheReadTokens)
                : 0,
            );
            context.processedTokenTotal += addedTokens;
          }
          if (context.tokenUsageState === "skip-compaction-call") {
            context.compactionMessageId = messageId;
            context.tokenUsageState = "awaiting-fresh-assistant";
          } else if (context.compactionMessageId !== messageId) {
            if (addedTokens > 0 && !context.subagentRefs) {
              context.hasObservedCacheRequest = true;
              context.cacheObservation = {
                ...claudeCacheFromRequest({
                  usage: perCallUsage as Record<string, unknown>,
                  messageId,
                  observedAt: yield* nowIso,
                  ...(context.cacheRequestStartedAt?.messageId === messageId
                    ? { cacheReferenceAt: context.cacheRequestStartedAt.at }
                    : {}),
                  ...(context.resumeSessionId ? { nativeSessionId: context.resumeSessionId } : {}),
                  ...(context.lifecycleGeneration
                    ? { lifecycleGeneration: context.lifecycleGeneration }
                    : {}),
                  ...(context.currentApiModelId ? { model: context.currentApiModelId } : {}),
                  ...(context.cacheObservation ? { previous: context.cacheObservation } : {}),
                }),
                processId: context.cacheProcessId,
              };
            }
            yield* maybeEmitContextUsageWarning(context, perCallUsage as Record<string, unknown>);
            if (normalizedPerCallUsage) {
              const currentUsage = {
                ...withoutProcessedTokenTotal(normalizedPerCallUsage),
                ...(context.cacheObservation ? { claudeCache: context.cacheObservation } : {}),
                tokenAccountingVersion: 1 as const,
                ...(context.processedTokenBaselineKnown
                  ? { totalProcessedTokens: context.processedTokenTotal }
                  : {}),
              };
              context.lastKnownTokenUsage = currentUsage;
              context.tokenUsageState = "current";
              const usageStamp = yield* makeEventStamp();
              yield* offerRuntimeEvent(context, {
                type: "thread.token-usage.updated",
                eventId: usageStamp.eventId,
                provider: PROVIDER,
                createdAt: usageStamp.createdAt,
                threadId: context.session.threadId,
                ...(context.turnState
                  ? { turnId: asCanonicalTurnId(context.turnState.turnId) }
                  : {}),
                payload: { usage: currentUsage },
                providerRefs: nativeProviderRefs(context),
                raw: {
                  source: "claude.sdk.message",
                  method: "claude/assistant-usage",
                  payload: perCallUsage,
                },
              });
            }
          }
        }

        context.lastAssistantUuid = message.uuid;
        if (context.turnState) context.turnState.lastAssistantUuid = message.uuid;
        yield* updateResumeCursor(context);
      });

    // Keeps a failed turn open and re-prompts the idle CLI once `waitBeforeRetry`
    // ends. False when the turn cannot be retried in place.
    const retryTurnInPlace = (
      context: ClaudeSessionContext,
      result: SDKResultMessage,
      retry: {
        readonly retryState: Pick<ClaudeTurnState, "edgeBlockRetryAttempts" | "authRefreshRetried">;
        readonly waitBeforeRetry: Effect.Effect<void>;
        readonly waitForCredentialRefresh?: true;
        readonly continuationPrompt: string;
      },
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const turnState = context.turnState;
        if (
          turnState === undefined ||
          turnState.explicitCompaction !== undefined ||
          context.stopped ||
          hasPendingUserInterrupt(context)
        ) {
          return false;
        }

        // Settle the failed leg like a failed turn would, but carry it in the
        // turn instead of advancing the result baseline past it.
        const leg = claudeResultLegUsage(context, result);
        const retried = turnState.retriedLegs;
        context.processedTokenTotal = Math.max(
          context.processedTokenTotal,
          context.processedTokenResultBaseline +
            (retried?.processedTokens ?? 0) +
            (leg.processedTokens ?? 0),
        );
        const { assistantError: _retriedError, ...retryingTurn } = turnState;
        context.turnState = {
          ...retryingTurn,
          ...retry.retryState,
          retriedLegs: {
            processedTokens: context.processedTokenTotal - context.processedTokenResultBaseline,
            cacheReadTokens: (retried?.cacheReadTokens ?? 0) + (leg.cacheReadTokens ?? 0),
            lastResult: result,
          },
        };
        const pending: NonNullable<ClaudeSessionContext["pendingTurnRetry"]> = {
          turnId: turnState.turnId,
          ...(retry.waitForCredentialRefresh ? { steersWaitingForRefresh: [] } : {}),
        };
        context.pendingTurnRetry = pending;
        pending.fiber = yield* retry.waitBeforeRetry.pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (context.pendingTurnRetry !== pending || hasPendingUserInterrupt(context)) return;
              context.pendingTurnRetry = undefined;
              if (context.stopped || context.turnState?.turnId !== pending.turnId) return;
              // Real user input resumes the refreshed turn in place of the synthetic prompt.
              if (pending.steersWaitingForRefresh?.length) {
                for (const message of pending.steersWaitingForRefresh) {
                  Queue.offerUnsafe(context.promptQueue, { type: "message", message });
                }
                return;
              }
              Queue.offerUnsafe(context.promptQueue, {
                type: "message",
                message: {
                  ...buildUserMessage({
                    sdkContent: [{ type: "text", text: retry.continuationPrompt }],
                  }),
                  isSynthetic: true,
                },
              });
            }),
          ),
          Effect.forkIn(adapterScope),
        );
        return true;
      });

    // An edge block leaves the CLI idle with a healthy login. Keep the turn open
    // and re-prompt the CLI after a backoff; false once the retry budget is spent.
    const edgeBlockRetryDelaysMs =
      options?.edgeBlockRetryDelaysMs ?? CLAUDE_EDGE_BLOCK_RETRY_DELAYS_MS;
    const retryEdgeBlockedTurn = (
      context: ClaudeSessionContext,
      result: SDKResultMessage,
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const attempt = (context.turnState?.edgeBlockRetryAttempts ?? 0) + 1;
        const delayMs = edgeBlockRetryDelaysMs[attempt - 1];
        if (delayMs === undefined) return false;
        const retrying = yield* retryTurnInPlace(context, result, {
          retryState: { edgeBlockRetryAttempts: attempt },
          waitBeforeRetry: Effect.sleep(Duration.millis(delayMs)),
          continuationPrompt: CLAUDE_EDGE_BLOCK_CONTINUATION_PROMPT,
        });
        if (!retrying) return false;
        yield* emitRuntimeWarning(
          context,
          claudeEdgeBlockRetryWarning({
            attempt,
            maxRetries: edgeBlockRetryDelaysMs.length,
            delayMs,
          }),
          { errorCode: CLAUDE_EDGE_BLOCKED_ERROR_CODE, attempt },
        );
        return true;
      });

    // An expired login: `claude auth status` refreshes the stored token, then the
    // CLI is re-prompted and re-reads it after its 401. Once per turn; a second
    // failure fails the turn and retires the process like any login failure.
    const refreshClaudeCredential =
      options?.refreshClaudeCredential ??
      ((input) => nudgeClaudeTokenRefresh(input.binaryPath, undefined, input.signal, input.env));
    const retryExpiredLoginTurn = (
      context: ClaudeSessionContext,
      result: SDKResultMessage,
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const credentialRefresh = context.credentialRefresh;
        const turnId = context.turnState?.turnId;
        if (credentialRefresh === undefined || turnId === undefined) return false;
        const logFields = { threadId: context.session.threadId, turnId };
        const refresh = Effect.tryPromise((signal) =>
          refreshClaudeCredential({ ...credentialRefresh, signal }),
        ).pipe(
          Effect.timeoutOption(Duration.millis(CLAUDE_AUTH_REFRESH_TIMEOUT_MS)),
          Effect.flatMap((refreshed) =>
            Option.isNone(refreshed)
              ? Effect.logWarning("claude.auth_refresh.timed_out", logFields)
              : Effect.void,
          ),
          // The retry still runs: another process may have refreshed the token meanwhile.
          Effect.catch((error) =>
            Effect.logWarning("claude.auth_refresh.failed", {
              ...logFields,
              detail: toMessage(error, "claude auth status failed."),
            }),
          ),
        );
        const retrying = yield* retryTurnInPlace(context, result, {
          retryState: { authRefreshRetried: true },
          waitBeforeRetry: refresh,
          waitForCredentialRefresh: true,
          continuationPrompt: CLAUDE_AUTH_REFRESH_CONTINUATION_PROMPT,
        });
        if (retrying) yield* Effect.logInfo("claude.auth_refresh.retrying_turn", logFields);
        return retrying;
      });

    // Moves foreground work (a Bash call or a subagent) to the background so the
    // CLI reaches its next model request, where it reads the queued steer. The
    // work keeps running and reports through task_notification. Without a tool
    // use id every foreground task moves (the CLI's Ctrl+B). Forked: the steer
    // is already queued, and a failure only means it waits for the work instead.
    const releaseForegroundWorkForSteer = (
      context: ClaudeSessionContext,
      toolUseId?: string,
    ): Effect.Effect<void> =>
      Effect.tryPromise(() => context.query.backgroundTasks(toolUseId)).pipe(
        Effect.timeoutOption(CLAUDE_STEER_BACKGROUND_TIMEOUT),
        Effect.catch((error) =>
          Effect.logWarning("claude.steer.background_failed", {
            threadId: context.session.threadId,
            ...(toolUseId !== undefined ? { toolUseId } : {}),
            detail: toMessage(error, "Claude could not move foreground work to the background."),
          }),
        ),
        Effect.asVoid,
        Effect.forkIn(adapterScope),
        Effect.asVoid,
      );

    // Cancels a waiting in-place retry, optionally only for one turn. True
    // when a retry was waiting: the idle CLI then owes that turn no result.
    const cancelPendingTurnRetry = (
      context: ClaudeSessionContext,
      turnId?: TurnId,
      options?: { readonly preserveCredentialRefresh: true },
    ): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        const pending = context.pendingTurnRetry;
        if (
          !pending ||
          (turnId !== undefined && pending.turnId !== turnId) ||
          (options?.preserveCredentialRefresh && pending.steersWaitingForRefresh !== undefined)
        ) {
          return Effect.succeed(false);
        }
        context.pendingTurnRetry = undefined;
        return (pending.fiber ? Fiber.interrupt(pending.fiber) : Effect.void).pipe(Effect.as(true));
      });

    const handleResultMessage = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void, ProviderAdapterProcessError> =>
      Effect.gen(function* () {
        if (message.type !== "result") {
          return;
        }
        if (message.uuid && context.lastResultUuid === message.uuid) return;
        context.lastResultUuid = message.uuid;

        if (
          context.turnState?.assistantError?.code === CLAUDE_EDGE_BLOCKED_ERROR_CODE &&
          (yield* retryEdgeBlockedTurn(context, message))
        ) {
          return;
        }
        const failure = context.turnState?.assistantError;
        if (
          failure !== undefined &&
          canRetryExpiredLogin(context, failure.code, failure.httpStatus) &&
          (yield* retryExpiredLoginTurn(context, message))
        ) {
          return;
        }

        const assistantError = context.turnState?.assistantError;
        let status: ProviderRuntimeTurnStatus;
        if (hasPendingUserInterrupt(context) && message.subtype === "error_during_execution") {
          status = "interrupted";
        } else if (assistantError) {
          status = "failed";
        } else {
          status = turnStatusFromResult(message);
        }

        let errorMessage: string | undefined;
        if (assistantError) {
          errorMessage = assistantError.message;
        } else if (message.subtype !== "success") {
          errorMessage = normalizeClaudeUserVisibleErrorMessage(message.errors[0], status);
        }

        if (status === "failed") {
          // The terminal failure carries quota evidence atomically with recovery admission.
          // A preliminary session failure would let completion push outrun that decision.
          if (assistantError?.code === "rate_limit") {
            yield* emitRuntimeWarning(context, errorMessage ?? "Claude turn failed.", {
              errorCode: assistantError.code,
            });
          } else {
            yield* emitRuntimeError(
              context,
              errorMessage ?? "Claude turn failed.",
              undefined,
              assistantError?.code,
            );
          }
        }

        // Retry in case the CLI had not yet written the notification at turn start.
        if (message.origin?.kind === "task-notification") {
          yield* emitMonitorEvents(context);
        }

        yield* completeTurn(context, status, errorMessage, message);

        // Results carry the fast-mode state that actually served the turn. Publish
        // it when it moves (cooldown after a rate limit, a toggle between turns) so
        // the composer stops showing a requested speed the account did not get.
        const fastModeSignature = claudeFastModeSignature(message);
        if (
          fastModeSignature !== undefined &&
          fastModeSignature !== context.lastFastModeSignature
        ) {
          context.lastFastModeSignature = fastModeSignature;
          const fastModeStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "session.configured",
            eventId: fastModeStamp.eventId,
            provider: PROVIDER,
            createdAt: fastModeStamp.createdAt,
            threadId: context.session.threadId,
            payload: {
              config: {
                fast_mode_state: message.fast_mode_state,
                ...(message.fast_mode_disabled_reason !== undefined
                  ? { fast_mode_disabled_reason: message.fast_mode_disabled_reason }
                  : {}),
              },
            },
            providerRefs: nativeProviderRefs(context),
          });
        }

        // Claude Code caches account credentials in the live SDK process. An
        // auth/account failure cannot be recovered by reusing that query after
        // the user logs in, so retire it after publishing the failed turn. The
        // ProviderService keeps the refreshed resume cursor from turn.completed
        // and starts a fresh process for the next message.
        if (assistantError && claudeAssistantErrorRequiresProcessRestart(assistantError.code)) {
          yield* stopSessionInternal(context, {
            emitExitEvent: true,
            interruptStream: false,
          });
        }
      });

    // Task usage totals belong to the agent that spent them: subagent tasks feed the
    // child thread's token meter, everything else feeds the parent as before. This
    // also keeps per-task totals off the parent's context-window snapshot.
    const emitTaskUsageSnapshot = (
      context: ClaudeSessionContext,
      message: Extract<SDKMessage, { subtype: "task_progress" | "task_notification" }>,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!message.usage) {
          return;
        }
        const run = subagentRunForTask(context, message.tool_use_id, message.task_id);
        // Usage of work a subagent started (its background Bash) is that
        // subagent's, never the main conversation's.
        const owner = resolveTaskEventOwner(context, message.task_id, message.tool_use_id);
        const target = run?.context ?? owner.run?.context ?? owner.target;
        if (target.tokenUsageState !== "current") {
          return;
        }
        const normalizedUsage = normalizeClaudeTokenUsage(
          message.usage,
          claudeEffectiveContextBudget(target),
        );
        if (!normalizedUsage) {
          return;
        }
        target.lastKnownTokenUsage = normalizedUsage;
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(target, {
          type: "thread.token-usage.updated",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: target.session.threadId,
          ...(target.turnState ? { turnId: asCanonicalTurnId(target.turnState.turnId) } : {}),
          payload: {
            usage: normalizedUsage,
          },
          providerRefs: nativeProviderRefs(target),
          raw: {
            source: "claude.sdk.message",
            method: sdkNativeMethod(message),
            messageType: `${message.type}:${message.subtype}`,
            payload: message,
          },
        });
      });

    // Workflow scripts arrive inline: task_started.prompt carries the full text,
    // with the Workflow tool input (`script`, or a resume-style `scriptPath` read
    // best-effort) as fallback. Absence just means no parsed meta on the event.
    const resolveWorkflowScriptText = (
      context: ClaudeSessionContext,
      message: Extract<SDKMessage, { subtype: "task_started" }>,
    ): Effect.Effect<string | undefined> =>
      Effect.gen(function* () {
        if (typeof message.prompt === "string" && message.prompt.trim().length > 0) {
          return message.prompt;
        }
        const tool = message.tool_use_id
          ? Array.from(context.inFlightTools.values()).find(
              (candidate) => candidate.itemId === message.tool_use_id,
            )
          : undefined;
        if (typeof tool?.input.script === "string" && tool.input.script.trim().length > 0) {
          return tool.input.script;
        }
        if (typeof tool?.input.scriptPath === "string" && tool.input.scriptPath.length > 0) {
          return yield* fileSystem
            .readFileString(tool.input.scriptPath)
            .pipe(Effect.orElseSucceed(() => undefined));
        }
        return undefined;
      });

    const workflowRuntimePollInterval = Duration.millis(
      options?.workflowRuntimePollIntervalMs ?? DEFAULT_WORKFLOW_RUNTIME_POLL_INTERVAL_MS,
    );

    // Polls a live workflow's transcript directory (journal.jsonl + per-agent
    // transcripts) and emits task.progress events carrying per-agent runtime
    // snapshots. Runs detached like streamFiber; exits when the workflow
    // settles or the session stops, and is interrupted eagerly on both.
    const startWorkflowRuntimePoller = (
      context: ClaudeSessionContext,
      taskId: string,
      transcriptDir: string,
    ): void => {
      if (context.workflowRuntimePollers.has(taskId)) {
        return;
      }
      const state = makeClaudeWorkflowRuntimeState();
      context.workflowRuntimeStates.set(taskId, state);
      let lastEmitted = "";
      const loop = Effect.gen(function* () {
        while (!context.stopped && context.liveWorkflowTaskIds.has(taskId)) {
          yield* Effect.sleep(workflowRuntimePollInterval);
          const changed = yield* collectClaudeWorkflowRuntime(fileSystem, transcriptDir, state);
          if (!changed) {
            continue;
          }
          const snapshots = claudeWorkflowRuntimeSnapshots(
            state,
            context.workflowAgentLabels.get(taskId) ?? [],
          );
          if (snapshots.length === 0) {
            continue;
          }
          const fingerprint = JSON.stringify(snapshots);
          if (fingerprint === lastEmitted) {
            continue;
          }
          lastEmitted = fingerprint;
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "task.progress",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: context.session.threadId,
            ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
            payload: {
              taskId: RuntimeTaskId.makeUnsafe(taskId),
              description: WORKFLOW_AGENTS_PROGRESS_DESCRIPTION,
              workflowAgents: snapshots,
            },
            providerRefs: nativeProviderRefs(context),
          });
        }
      });
      const fiber = Effect.runFork(loop);
      context.workflowRuntimePollers.set(taskId, fiber);
      fiber.addObserver(() => {
        if (context.workflowRuntimePollers.get(taskId) === fiber) {
          context.workflowRuntimePollers.delete(taskId);
        }
      });
    };

    const stopWorkflowRuntimePoller = (
      context: ClaudeSessionContext,
      taskId: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        context.workflowAgentLabels.delete(taskId);
        // workflowRuntimeStates survives poller teardown: a terminal
        // task_updated stops the poller before task_notification backfills
        // effort into the final snapshots; the state is dropped there instead.
        const fiber = context.workflowRuntimePollers.get(taskId);
        if (!fiber) {
          return;
        }
        context.workflowRuntimePollers.delete(taskId);
        yield* Fiber.interrupt(fiber);
      });

    const handleSystemMessage = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (message.type !== "system") {
          return;
        }

        // Benign high-frequency telemetry we intentionally don't project. `thinking_tokens`
        // streams on every reasoning tick while extended thinking is active. Short-circuit
        // before allocating an event stamp so it can't flood the timeline (or churn
        // allocations) with "Runtime warning" entries.
        if (message.subtype === "thinking_tokens") {
          return;
        }
        if (isQuietClaudeSystemSubtype(message.subtype)) {
          return;
        }
        const dataWarning = CLAUDE_DATA_WARNINGS.get(message.subtype);
        if (dataWarning) {
          yield* emitRuntimeWarning(context, dataWarning);
          return;
        }
        if (
          (message.subtype === "task_progress" || message.subtype === "task_notification") &&
          message.tool_use_id
        ) {
          const currentToolId = context.subagentToolUseIdByTaskId.get(message.task_id);
          const resolvedToolId = resolveSubagentToolUseId(context, message.tool_use_id);
          // A prior SendMessage alias is retired when the same native task
          // resumes again. Its late progress/terminal must not settle that run.
          if (currentToolId !== undefined && currentToolId !== resolvedToolId) return;
          if (
            currentToolId === undefined &&
            !context.subagentTaskOwners.has(message.task_id) &&
            !findInFlightTool(context, message.tool_use_id)
          )
            return;
        }

        // `task_updated` is an incremental task patch. Status transitions surface as
        // `task.updated` on the parent thread (workflow panels track pause/kill through
        // them); tracked subagent runs additionally keep the child thread truthful via
        // `session.state.changed`. Non-status patches stay dropped.
        if (message.subtype === "task_updated") {
          const patch = message.patch;
          const status = patch?.status;
          const isBackgrounded = patch?.is_backgrounded;
          if (status === undefined && isBackgrounded === undefined) {
            return;
          }
          const isTerminalStatus =
            status === "completed" || status === "failed" || status === "killed";
          // Terminal evidence wins over queued progress/status patches. Only
          // task_started can reopen the same native id for a resumed run.
          if (!isTerminalStatus && context.terminalTaskIds.has(message.task_id)) {
            return;
          }
          if (isTerminalStatus) {
            context.terminalTaskIds.add(message.task_id);
            yield* settlePendingHumanInteractionsForAgent(context, message.task_id);
          }
          // Terminal or backgrounded work no longer ends with its turn.
          if (isTerminalStatus || isBackgrounded === true) {
            context.foregroundTasks.delete(message.task_id);
          }
          // A foreground/terminal patch can safely evict an id from the last
          // background snapshot. Do not add on `true`: that patch may arrive
          // before the aggregate snapshot whose newly-backgrounded notice we
          // still need to emit.
          if (isTerminalStatus || isBackgrounded === false) {
            context.knownBackgroundTaskIds.delete(message.task_id);
          }
          const isSettledRuntimeStatus = isTerminalStatus || status === "paused";
          if (isSettledRuntimeStatus && context.liveWorkflowTaskIds.has(message.task_id)) {
            context.liveWorkflowTaskIds.delete(message.task_id);
            yield* stopWorkflowRuntimePoller(context, message.task_id);
          }
          const workflowTaskId = context.workflowTaskIdByMemberTaskId.get(message.task_id);
          const run = subagentRunForTask(context, undefined, message.task_id);
          if (run && isBackgrounded !== undefined && !isTerminalStatus) {
            run.background = isBackgrounded;
          }
          const owner = resolveTaskEventOwner(context, message.task_id);
          // A task brought back to the foreground once again ends with its root turn.
          if (
            isBackgrounded === false &&
            !context.terminalTaskIds.has(message.task_id) &&
            owner.target === context &&
            context.subagentRoot === undefined &&
            context.turnState !== undefined
          ) {
            context.foregroundTasks.set(message.task_id, owner.run?.toolUseId);
          }
          const error = nonEmptyTrimmed(patch?.error);
          const raw = {
            source: "claude.sdk.message" as const,
            method: sdkNativeMethod(message),
            messageType: `${message.type}:${message.subtype}`,
            payload: message,
          };
          const taskStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(owner.target, {
            type: "task.updated",
            eventId: taskStamp.eventId,
            provider: PROVIDER,
            createdAt: taskStamp.createdAt,
            threadId: owner.target.session.threadId,
            ...(owner.target === context
              ? taskTurnIdField(context, message.task_id)
              : owner.target.turnState
                ? { turnId: asCanonicalTurnId(owner.target.turnState.turnId) }
                : {}),
            payload: {
              taskId: RuntimeTaskId.makeUnsafe(message.task_id),
              ...(status !== undefined ? { status } : {}),
              ...(error ? { error } : {}),
              ...(isBackgrounded !== undefined ? { isBackgrounded } : {}),
              ...(owner.run ? { toolUseId: owner.run.toolUseId } : {}),
              ...(workflowTaskId
                ? { workflowTaskId: RuntimeTaskId.makeUnsafe(workflowTaskId) }
                : {}),
            },
            providerRefs: nativeProviderRefs(owner.target),
            raw,
          });
          const state =
            status !== undefined ? runtimeSessionStateFromClaudeTaskStatus(status) : undefined;
          if (!run || state === undefined) {
            return;
          }
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(run.context, {
            type: "session.state.changed",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: run.context.session.threadId,
            ...(run.context.turnState
              ? { turnId: asCanonicalTurnId(run.context.turnState.turnId) }
              : {}),
            payload: {
              state,
              reason: `task:${status}`,
              detail: message,
            },
            providerRefs: nativeProviderRefs(run.context),
            raw,
          });
          if (isTerminalStatus) {
            const settledStatus =
              status === "completed" ? "completed" : status === "failed" ? "failed" : "stopped";
            yield* emitSubagentFinalState(context, run, settledStatus);
            yield* settleSubagentRun(context, run, settledStatus);
          }
          return;
        }

        const stamp = yield* makeEventStamp();
        const base = {
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
          providerRefs: nativeProviderRefs(context),
          raw: {
            source: "claude.sdk.message" as const,
            method: sdkNativeMethod(message),
            messageType: `${message.type}:${message.subtype}`,
            payload: message,
          },
        };
        // Task lifecycle events land on the context that owns the task (see
        // resolveTaskEventOwner), stamped with that context's thread and turn.
        const baseFor = (target: ClaudeSessionContext) =>
          target === context
            ? base
            : {
                eventId: base.eventId,
                provider: base.provider,
                createdAt: base.createdAt,
                threadId: target.session.threadId,
                ...(target.turnState ? { turnId: asCanonicalTurnId(target.turnState.turnId) } : {}),
                providerRefs: nativeProviderRefs(target),
                raw: base.raw,
              };

        // Safeguard reroute (e.g. Fable 5 refusal -> Opus fallback). Track the
        // fallback for the in-flight turn only; turn completion restores the
        // user-selected model so one refusal cannot pin later turns to Opus.
        const refusalFallback = readClaudeModelRefusalFallback(message);
        if (refusalFallback) {
          context.rerouteOriginalApiModelId ??= refusalFallback.originalModel;
          context.currentApiModelId = refusalFallback.fallbackModel;
          context.cacheObservation = claudeCacheForModel(
            context.cacheObservation,
            refusalFallback.fallbackModel,
          );
          context.lastKnownContextWindow = resolveClaudeApiModelIdContextWindowMaxTokens(
            refusalFallback.fallbackModel,
          );
          yield* updateResumeCursor(context);
          yield* offerRuntimeEvent(context, {
            ...base,
            type: "model.rerouted",
            payload: {
              fromModel: refusalFallback.originalModel,
              toModel: refusalFallback.fallbackModel,
              reason: refusalFallback.content ?? "Model safeguards rerouted this request.",
            },
          });
          return;
        }

        // VCS transitions let the thread git metadata reactor refresh the durable
        // branch/PR projection mid-turn instead of waiting for the turn boundary.
        const vcsStateChange = readClaudeVcsStateChange(message);
        if (vcsStateChange) {
          yield* offerRuntimeEvent(context, {
            ...base,
            type: "vcs.state.changed",
            payload: vcsStateChange,
          });
          return;
        }

        switch (message.subtype) {
          case "init":
            if (Array.isArray(message.tools)) {
              context.initToolNames = new Set(message.tools);
            }
            context.lastFastModeSignature = claudeFastModeSignature(message);
            yield* offerRuntimeEvent(context, {
              ...base,
              type: "session.configured",
              payload: {
                config: message as Record<string, unknown>,
              },
            });
            return;
          case "api_retry": {
            // Claude Code shows retries as a passing status line and names the
            // error only from the third attempt. The first ones usually recover
            // unnoticed; rate limits are worth knowing about right away.
            if (
              message.attempt < Math.min(3, message.max_retries) &&
              message.error !== "rate_limit"
            ) {
              return;
            }
            const reason =
              message.error === "rate_limit"
                ? "rate limited"
                : message.error_status === null
                  ? "connection error"
                  : `HTTP ${message.error_status}`;
            // One stable line per cause, so repeated attempts collapse into one row.
            yield* emitRuntimeWarning(context, `Claude API error (${reason}), retrying.`, {
              ...message,
              willRetry: true,
            });
            return;
          }
          case "informational": {
            // Claude Code shows `info` lines only in its verbose transcript view, and
            // a Stop hook's "Stop says:" feedback only when it blocked the turn.
            const content = message.content.trim();
            if (message.level === "info" || content.length === 0) return;
            if (/^stop says:/i.test(content) && message.prevent_continuation !== true) return;
            yield* emitRuntimeWarning(context, content, message);
            return;
          }
          case "model_refusal_no_fallback": {
            // Nothing was retried: the reply ends here and the user has to rephrase
            // or pick another model, so say why.
            const content = message.content.trim();
            if (content.length > 0) yield* emitRuntimeWarning(context, content, message);
            return;
          }
          case "permission_denied": {
            const reason =
              message.decision_reason?.trim() ||
              message.message?.trim() ||
              "Claude's automatic permission reviewer denied this action.";
            yield* emitRuntimeWarning(
              context,
              `${message.tool_name} was denied: ${reason}`,
              message,
            );
            return;
          }
          case "status":
            if (message.status === "compacting") yield* emitCompactionProgress(context);
            yield* offerRuntimeEvent(context, {
              ...base,
              type: "session.state.changed",
              payload: {
                state: message.status === "compacting" ? "waiting" : "running",
                reason: `status:${message.status ?? "active"}`,
                detail: message,
              },
            });
            return;
          case "compact_boundary":
            if (context.turnState?.explicitCompaction?.nativeSessionId === message.session_id) {
              context.turnState.explicitCompaction.boundaryObserved = true;
            }
            if (context.turnState) context.turnState.compactionInProgress = false;
            invalidateClaudeCache(context);
            context.lastKnownTokenUsage = undefined;
            context.tokenUsageState = "skip-compaction-call";
            yield* updateResumeCursor(context);
            yield* offerRuntimeEvent(context, {
              ...base,
              type: "thread.state.changed",
              payload: {
                state: "compacted",
                detail: message,
              },
            });
            return;
          case "hook_started":
            yield* offerRuntimeEvent(context, {
              ...base,
              type: "hook.started",
              payload: {
                hookId: message.hook_id,
                hookName: message.hook_name,
                hookEvent: message.hook_event,
              },
            });
            return;
          case "hook_progress":
            yield* offerRuntimeEvent(context, {
              ...base,
              type: "hook.progress",
              payload: {
                hookId: message.hook_id,
                output: message.output,
                stdout: message.stdout,
                stderr: message.stderr,
              },
            });
            return;
          case "hook_response":
            yield* offerRuntimeEvent(context, {
              ...base,
              type: "hook.completed",
              payload: {
                hookId: message.hook_id,
                outcome: message.outcome,
                output: message.output,
                stdout: message.stdout,
                stderr: message.stderr,
                ...(typeof message.exit_code === "number" ? { exitCode: message.exit_code } : {}),
              },
            });
            return;
          case "task_started": {
            context.terminalTaskIds.delete(message.task_id);
            context.foregroundTasks.delete(message.task_id);
            context.turnEndSettledTaskIds.delete(message.task_id);
            if (context.turnState && !context.taskTurnIds.has(message.task_id)) {
              context.taskTurnIds.set(message.task_id, asCanonicalTurnId(context.turnState.turnId));
            }
            // Resuming an existing agent (SendMessage) restarts its task id under
            // the new tool call. Alias that call to the original Task tool_use_id
            // so the resumed run reuses its child thread instead of a new one.
            const knownSubagentToolUseId = context.subagentToolUseIdByTaskId.get(message.task_id);
            if (
              knownSubagentToolUseId !== undefined &&
              context.subagentRunHistory.has(knownSubagentToolUseId)
            ) {
              for (const [alias, owner] of context.subagentToolUseIdAliases) {
                if (owner === knownSubagentToolUseId && alias !== message.tool_use_id) {
                  context.subagentToolUseIdAliases.delete(alias);
                }
              }
            }
            if (
              message.tool_use_id &&
              knownSubagentToolUseId !== undefined &&
              context.subagentRunHistory.has(knownSubagentToolUseId) &&
              knownSubagentToolUseId !== message.tool_use_id
            ) {
              context.subagentToolUseIdAliases.set(message.tool_use_id, knownSubagentToolUseId);
            }
            // Once an old context expired, explicit local-agent metadata plus
            // SendMessage's native task id safely recovers a child identity.
            // Never borrow the unrelated SendMessage call's identity/title.
            const resumeOwner = message.tool_use_id
              ? context.subagentToolOwners.get(message.tool_use_id)
              : undefined;
            const resumeLauncher = resumeOwner
              ? (context.subagentRunHistory.get(resumeOwner)?.context ?? context)
              : context;
            const resumeTool = message.tool_use_id
              ? findInFlightTool(resumeLauncher, message.tool_use_id)
              : undefined;
            const recoveringExpiredRun =
              (knownSubagentToolUseId === undefined ||
                !context.subagentRunHistory.has(knownSubagentToolUseId)) &&
              resumeTool?.toolName === "SendMessage" &&
              (message.subagent_type !== undefined || message.task_type === "local_agent");
            if (recoveringExpiredRun && message.tool_use_id) {
              const recoveredToolId =
                knownSubagentToolUseId !== undefined &&
                !context.subagentTaskOwners.has(message.task_id)
                  ? knownSubagentToolUseId
                  : `task:${message.task_id}`;
              context.subagentToolUseIdAliases.set(message.tool_use_id, recoveredToolId);
              if (resumeOwner !== undefined)
                context.subagentToolOwners.set(recoveredToolId, resumeOwner);
            }
            const startedToolUseId = message.tool_use_id
              ? resolveSubagentToolUseId(context, message.tool_use_id)
              : undefined;
            // Subagent tasks get a run entry so later task_progress/notification and
            // stopTask can be keyed by the Task tool_use_id ingestion routes on.
            if (
              startedToolUseId &&
              (message.subagent_type !== undefined ||
                recoveringExpiredRun ||
                context.subagentRuns.has(startedToolUseId) ||
                context.subagentRunHistory.has(startedToolUseId))
            ) {
              const resumed =
                context.settledSubagentToolUseIds.delete(startedToolUseId) || recoveringExpiredRun;
              const run = ensureSubagentRun(context, startedToolUseId);
              run.title ??= nonEmptyTrimmed(message.description);
              run.taskId = message.task_id;
              context.subagentToolUseIdByTaskId.delete(message.task_id);
              context.subagentToolUseIdByTaskId.set(message.task_id, startedToolUseId);
              if (message.is_backgrounded === true || resumed) {
                run.background = true;
              }
              if (resumed) {
                run.launchTurnId = subagentLauncherContext(context, run).turnState?.turnId;
              }
              // Background spawns and resumes do not forward what the subagent
              // was told; take it from the launching call (Agent prompt, or the
              // SendMessage message on resume).
              if (message.is_backgrounded === true || resumed) {
                const launchInput = resumed
                  ? findInFlightTool(
                      subagentLauncherContext(context, run),
                      message.tool_use_id ?? startedToolUseId,
                    )?.input
                  : run.launchTool?.input;
                const briefSource = resumed ? launchInput?.message : launchInput?.prompt;
                const brief =
                  typeof briefSource === "string" ? nonEmptyTrimmed(briefSource) : undefined;
                if (brief !== undefined) {
                  yield* emitSubagentBrief(run, brief, message);
                }
              }
              // A stop that raced the spawn window fires now that the task id exists.
              if (context.pendingSubagentStops.delete(startedToolUseId)) {
                yield* Effect.tryPromise(() => context.query.stopTask(message.task_id)).pipe(
                  Effect.catch((cause) =>
                    emitRuntimeError(
                      context,
                      `Failed to stop subagent task '${message.task_id}'.`,
                      cause,
                    ),
                  ),
                );
              }
            } else if (startedToolUseId) {
              // Work a subagent started itself (a background Bash, a Monitor):
              // its lifecycle belongs on that subagent's child thread.
              const ownerToolUseId = context.subagentToolOwners.get(startedToolUseId);
              context.subagentTaskOwners.set(
                message.task_id,
                ownerToolUseId ?? context.session.threadId,
              );
              context.subagentToolUseIdByTaskId.delete(message.task_id);
              context.subagentToolUseIdByTaskId.set(message.task_id, startedToolUseId);
            }
            const startedOwner = resolveTaskEventOwner(
              context,
              message.task_id,
              message.tool_use_id,
            );
            // Only the main conversation's own foreground work ends with its
            // turn; a background subagent's foreground Bash keeps running.
            // `is_backgrounded` is set only for agents and shells: other task
            // types (Monitor, workflows) can outlive the turn.
            if (
              message.is_backgrounded === false &&
              startedOwner.target === context &&
              startedOwner.run?.background !== true &&
              context.subagentRoot === undefined &&
              context.turnState !== undefined
            ) {
              context.foregroundTasks.set(message.task_id, startedOwner.run?.toolUseId);
              // Work that started after a steer would otherwise hold it until it returns.
              if (hasPendingSteer(context) && typeof message.tool_use_id === "string") {
                yield* releaseForegroundWorkForSteer(context, message.tool_use_id);
              }
            }
            if (message.task_type === "local_workflow") {
              context.liveWorkflowTaskIds.add(message.task_id);
              context.knownWorkflowTaskIds.add(message.task_id);
            } else if (
              context.liveWorkflowTaskIds.size === 1 &&
              // Ambient housekeeping tasks (each Bash call an agent makes
              // surfaces as its own local_bash task) are not workflow members;
              // tagging them floods the run panel with pseudo-agent rows.
              message.task_type !== "local_bash" &&
              message.skip_transcript !== true &&
              // Task-tool subagent spawns already surface in the subagent
              // strip via their collab item; tagging them too would list the
              // same agent twice (strip row + workflow member row).
              !(message.tool_use_id !== undefined && message.subagent_type !== undefined)
            ) {
              const [workflowTaskId] = context.liveWorkflowTaskIds;
              context.workflowTaskIdByMemberTaskId.set(message.task_id, workflowTaskId!);
            }
            const workflowTaskId = context.workflowTaskIdByMemberTaskId.get(message.task_id);
            const workflowScript =
              message.task_type === "local_workflow"
                ? yield* resolveWorkflowScriptText(context, message)
                : undefined;
            const workflowMeta = workflowScript
              ? parseClaudeWorkflowScriptMeta(workflowScript)
              : undefined;
            const workflowAgentPhases = workflowScript
              ? extractClaudeWorkflowAgentPhases(workflowScript)
              : undefined;
            const workflowAgentPlans = workflowScript
              ? extractClaudeWorkflowAgentPlans(workflowScript)
              : undefined;
            // The journal rejects untrimmed strings, and SDK task descriptions
            // (often a raw Bash command) can end in a newline or space.
            const description = nonEmptyTrimmed(message.description);
            const taskType = nonEmptyTrimmed(message.task_type);
            const subagentType = nonEmptyTrimmed(message.subagent_type);
            const workflowName = nonEmptyTrimmed(message.workflow_name ?? workflowMeta?.name);
            const startedTaskToolUseId = startedOwner.run?.toolUseId ?? message.tool_use_id;
            yield* offerRuntimeEvent(startedOwner.target, {
              ...baseFor(startedOwner.target),
              ...(startedOwner.target === context ? taskTurnIdField(context, message.task_id) : {}),
              type: "task.started",
              payload: {
                taskId: RuntimeTaskId.makeUnsafe(message.task_id),
                ...(description ? { description } : {}),
                ...(taskType ? { taskType } : {}),
                ...(subagentType ? { subagentType } : {}),
                ...(workflowName ? { workflowName } : {}),
                ...(workflowTaskId
                  ? { workflowTaskId: RuntimeTaskId.makeUnsafe(workflowTaskId) }
                  : {}),
                ...(workflowMeta?.phases ? { workflowPhases: workflowMeta.phases } : {}),
                ...(workflowAgentPhases ? { workflowAgentPhases } : {}),
                ...(workflowAgentPlans ? { workflowAgentPlans } : {}),
                ...(startedTaskToolUseId ? { toolUseId: startedTaskToolUseId } : {}),
              },
            });
            return;
          }
          case "task_progress": {
            // A late progress message cannot resurrect a terminal task, whether
            // it settled with its turn or through its own lifecycle notification.
            if (context.terminalTaskIds.has(message.task_id)) {
              return;
            }
            yield* emitTaskUsageSnapshot(context, message);
            // Workflow progress descriptions arrive as "<phase>: <label>" in agent
            // start order; the label list is what the transcript poller zips
            // against journal starts to attach labels to live snapshots.
            if (context.liveWorkflowTaskIds.has(message.task_id)) {
              const separator = message.description.indexOf(": ");
              const label = (
                separator > 0 ? message.description.slice(separator + 2) : message.description
              ).trim();
              if (label.length > 0) {
                const labels = context.workflowAgentLabels.get(message.task_id) ?? [];
                if (!labels.includes(label)) {
                  labels.push(label);
                  context.workflowAgentLabels.set(message.task_id, labels);
                }
              }
            }
            const workflowTaskId = context.workflowTaskIdByMemberTaskId.get(message.task_id);
            const lastToolName = nonEmptyTrimmed(message.last_tool_name);
            // A subagent's own progress reports to its launcher, attributed to
            // that subagent (it is not the launcher's reasoning).
            const progressOwner = resolveTaskEventOwner(
              context,
              message.task_id,
              message.tool_use_id,
            );
            const progressRun = progressOwner.run;
            yield* offerRuntimeEvent(progressOwner.target, {
              ...baseFor(progressOwner.target),
              ...(progressOwner.target === context
                ? taskTurnIdField(context, message.task_id)
                : {}),
              type: "task.progress",
              payload: {
                taskId: RuntimeTaskId.makeUnsafe(message.task_id),
                description: nonEmptyTrimmed(message.description) ?? "Task",
                ...(message.summary?.trim() ? { summary: message.summary.trim() } : {}),
                ...(message.usage ? { usage: message.usage } : {}),
                ...(lastToolName ? { lastToolName } : {}),
                ...(workflowTaskId
                  ? { workflowTaskId: RuntimeTaskId.makeUnsafe(workflowTaskId) }
                  : {}),
                ...(progressRun ? { toolUseId: progressRun.toolUseId } : {}),
                ...(progressRun?.title ? { subagentTitle: progressRun.title } : {}),
              },
            });
            return;
          }
          case "task_notification": {
            yield* emitTaskUsageSnapshot(context, message);
            context.terminalTaskIds.add(message.task_id);
            context.foregroundTasks.delete(message.task_id);
            context.turnEndSettledTaskIds.delete(message.task_id);
            yield* settlePendingHumanInteractionsForAgent(context, message.task_id);
            context.knownBackgroundTaskIds.delete(message.task_id);
            const workflowTaskId = context.workflowTaskIdByMemberTaskId.get(message.task_id);
            // Settled workflows: the output file's workflowProgress carries the
            // final per-agent states/models the live stream never surfaced.
            const workflowOutputText =
              context.knownWorkflowTaskIds.has(message.task_id) &&
              typeof message.output_file === "string" &&
              message.output_file.length > 0
                ? yield* readClaudeWorkflowOutputText(fileSystem, message.output_file)
                : undefined;
            const parsedWorkflowAgents = workflowOutputText
              ? parseClaudeWorkflowProgressAgents(workflowOutputText)
              : undefined;
            // The output file carries no reasoning effort; the live poller saw
            // it on the transcripts, so carry it over by agent id at settle.
            const runtimeEffortByAgentId = new Map(
              Array.from(
                context.workflowRuntimeStates.get(message.task_id)?.agents.values() ?? [],
                (agent) => [agent.agentId, agent.effort] as const,
              ).filter((entry): entry is [string, string] => entry[1] !== undefined),
            );
            const workflowAgents = parsedWorkflowAgents?.map((agent) => {
              const effort = agent.agentId ? runtimeEffortByAgentId.get(agent.agentId) : undefined;
              return agent.effort === undefined && effort !== undefined
                ? Object.assign({}, agent, { effort })
                : agent;
            });
            const completedOwner = resolveTaskEventOwner(
              context,
              message.task_id,
              message.tool_use_id,
            );
            yield* offerRuntimeEvent(completedOwner.target, {
              ...baseFor(completedOwner.target),
              ...(completedOwner.target === context
                ? taskTurnIdField(context, message.task_id)
                : {}),
              type: "task.completed",
              payload: {
                taskId: RuntimeTaskId.makeUnsafe(message.task_id),
                status: message.status,
                ...(message.summary?.trim() ? { summary: message.summary.trim() } : {}),
                ...(message.usage ? { usage: message.usage } : {}),
                ...(workflowTaskId
                  ? { workflowTaskId: RuntimeTaskId.makeUnsafe(workflowTaskId) }
                  : {}),
                ...(workflowAgents ? { workflowAgents } : {}),
                ...(completedOwner.run ? { toolUseId: completedOwner.run.toolUseId } : {}),
              },
            });
            context.taskTurnIds.delete(message.task_id);
            context.liveWorkflowTaskIds.delete(message.task_id);
            context.knownWorkflowTaskIds.delete(message.task_id);
            context.workflowTaskIdByMemberTaskId.delete(message.task_id);
            context.workflowRuntimeStates.delete(message.task_id);
            yield* stopWorkflowRuntimePoller(context, message.task_id);
            const run = subagentRunForTask(context, message.tool_use_id, message.task_id);
            if (run) {
              yield* emitSubagentFinalState(context, run, message.status);
              yield* settleSubagentRun(context, run, message.status);
            }
            return;
          }
          case "files_persisted":
            yield* offerRuntimeEvent(context, {
              ...base,
              type: "files.persisted",
              payload: {
                files: Array.isArray(message.files)
                  ? message.files.map((file: { filename: string; file_id: string }) => ({
                      filename: file.filename,
                      fileId: file.file_id,
                    }))
                  : [],
                ...(Array.isArray(message.failed)
                  ? {
                      failed: message.failed.map((entry: { filename: string; error: string }) => ({
                        filename: entry.filename,
                        error: entry.error,
                      })),
                    }
                  : {}),
              },
            });
            return;
          case "background_tasks_changed": {
            // REPLACE semantics: the payload is the full live background set.
            // Announce only newly backgrounded work with a one-line notice;
            // removals settle through their own task lifecycle events.
            const tasks = Array.isArray(message.tasks)
              ? message.tasks.filter((task) => !context.terminalTaskIds.has(task.task_id))
              : [];
            const added = tasks.filter((task) => !context.knownBackgroundTaskIds.has(task.task_id));
            context.knownBackgroundTaskIds.clear();
            for (const task of tasks) {
              context.knownBackgroundTaskIds.add(task.task_id);
              context.foregroundTasks.delete(task.task_id);
            }
            // Ambient tasks are Claude's own housekeeping, which Claude Code keeps
            // out of the transcript. They stay tracked above (turn-end settling
            // reads the known set) but are never announced or listed.
            const announced = added.filter((task) => task.ambient !== true);
            if (announced.length === 0) {
              return;
            }
            // Each notice lands on the thread that owns the work: a subagent's
            // background Bash belongs on its child thread, not the main one.
            const ownerByTaskId = new Map(
              tasks.map((task) => {
                const owner = resolveBackgroundTaskOwner(context, task);
                // Remember non-subagent child ownership before task_started arrives
                // so a stop or task_updated racing the notice settles on the child thread.
                if (
                  owner !== context &&
                  task.task_type !== "local_agent" &&
                  owner.subagentRefs?.providerThreadId &&
                  !context.subagentTaskOwners.has(task.task_id) &&
                  !context.subagentToolUseIdByTaskId.has(task.task_id)
                ) {
                  context.subagentTaskOwners.set(task.task_id, owner.subagentRefs.providerThreadId);
                }
                return [task.task_id, owner] as const;
              }),
            );
            const owners = new Set(announced.map((task) => ownerByTaskId.get(task.task_id)!));
            for (const owner of owners) {
              const ownedAdded = announced.filter(
                (task) => ownerByTaskId.get(task.task_id) === owner,
              );
              const ownedTasks = tasks.filter(
                (task) => ownerByTaskId.get(task.task_id) === owner && task.ambient !== true,
              );
              const labels = ownedAdded.map((task) =>
                task.description.trim().length > 0 ? task.description.trim() : task.task_type,
              );
              const notice =
                ownedAdded.length === 1
                  ? labels[0]!
                  : `${ownedAdded.length} tasks: ${labels.join(", ")}`.slice(0, 200);
              yield* emitRuntimeWarning(owner, notice, { ...message, tasks: ownedTasks });
            }
            return;
          }
          case "commands_changed":
            // The full slash-command list after a mid-session change (skills found as the
            // agent works in a subdirectory). The SDK already serves it from
            // `supportedCommands()`, which `listCommands` reads for a live session, and Claude
            // Code shows nothing for it: bookkeeping for the `/` menu, not transcript content.
            return;
          default:
            yield* warnUnhandledSdkKind(
              context,
              `system:${message.subtype}`,
              `Unhandled Claude system message subtype '${message.subtype}'.`,
              message,
            );
            return;
        }
      });

    const handleSdkTelemetryMessage = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const stamp = yield* makeEventStamp();
        const base = {
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: context.session.threadId,
          ...(context.turnState ? { turnId: asCanonicalTurnId(context.turnState.turnId) } : {}),
          providerRefs: nativeProviderRefs(context),
          raw: {
            source: "claude.sdk.message" as const,
            method: sdkNativeMethod(message),
            messageType: message.type,
            payload: message,
          },
        };

        if (message.type === "tool_progress") {
          yield* offerRuntimeEvent(context, {
            ...base,
            type: "tool.progress",
            payload: {
              toolUseId: toolProgressToolUseId(message),
              toolName: message.tool_name,
              elapsedSeconds: message.elapsed_time_seconds,
              ...(message.task_id ? { summary: `task:${message.task_id}` } : {}),
            },
          });
          return;
        }

        if (message.type === "tool_use_summary") {
          const summary = message.summary.trim();
          if (!summary) return;
          yield* offerRuntimeEvent(context, {
            ...base,
            type: "tool.summary",
            payload: {
              summary,
              ...(message.preceding_tool_use_ids.length > 0
                ? { precedingToolUseIds: message.preceding_tool_use_ids }
                : {}),
            },
          });
          return;
        }

        if (message.type === "auth_status") {
          yield* offerRuntimeEvent(context, {
            ...base,
            type: "auth.status",
            payload: {
              isAuthenticating: message.isAuthenticating,
              output: message.output,
              ...(message.error ? { error: message.error } : {}),
            },
          });
          return;
        }

        if (message.type === "rate_limit_event") {
          if (context.turnState) {
            const windows = claudeUsageLimitWindows(
              context.turnState.usageLimitWindows,
              message,
              Date.parse(stamp.createdAt),
            );
            if (windows === undefined) delete context.turnState.usageLimitWindows;
            else context.turnState.usageLimitWindows = windows;
          }
          yield* offerRuntimeEvent(context, {
            ...base,
            type: "account.rate-limits.updated",
            payload: {
              rateLimits: message,
            },
          });
          return;
        }
      });

    // The SDK resolves a subagent's model from its agent definition, env or the
    // Agent tool input; the assistant messages carry the id that actually ran.
    const reportSubagentResolvedModel = (
      run: ClaudeSubagentRun,
      message: Extract<SDKMessage, { type: "assistant" }>,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const rawModel = message.message.model;
        if (typeof rawModel !== "string" || rawModel.length === 0 || rawModel === "<synthetic>") {
          return;
        }
        const model = stripClaudeContextWindowSuffix(rawModel);
        if (model.length === 0 || model === run.reportedModel) {
          return;
        }
        run.reportedModel = model;
        const stamp = yield* makeEventStamp();
        yield* offerRuntimeEvent(run.context, {
          type: "thread.metadata.updated",
          eventId: stamp.eventId,
          provider: PROVIDER,
          createdAt: stamp.createdAt,
          threadId: run.context.session.threadId,
          ...(run.context.turnState
            ? { turnId: asCanonicalTurnId(run.context.turnState.turnId) }
            : {}),
          payload: { metadata: { model } },
          providerRefs: nativeProviderRefs(run.context),
        });
      });

    const handleSdkMessage = (
      context: ClaudeSessionContext,
      message: SDKMessage,
    ): Effect.Effect<void, ProviderAdapterProcessError> =>
      Effect.gen(function* () {
        yield* logNativeSdkMessage(context, message);

        // Claude also sets parent_tool_use_id on async Bash progress, so route only
        // ids already recognized as Task/Agent tools onto child threads.
        const subagentToolUseId = recognizedSubagentParentToolUseId(context, message);
        if (subagentToolUseId !== undefined) {
          // A settled task's zombie tail (messages already in flight when the
          // stop landed) is dropped, not projected onto the settled child.
          if (context.settledSubagentToolUseIds.has(subagentToolUseId)) {
            return;
          }
          const run = ensureSubagentRun(context, subagentToolUseId);
          yield* ensureSyntheticTurn(run.context);
          switch (message.type) {
            case "stream_event":
              yield* handleStreamEvent(run.context, message);
              return;
            case "user":
              yield* handleUserMessage(run.context, message);
              return;
            case "assistant":
              yield* reportSubagentResolvedModel(run, message);
              yield* handleAssistantMessage(run.context, message);
              return;
            default:
              yield* handleSdkTelemetryMessage(run.context, message);
              return;
          }
        }

        // Progress of a tool a subagent opened (async Bash progress carries the
        // Bash id, not the Task id) belongs on that subagent's child thread.
        if (message.type === "tool_progress") {
          const progressToolUseId = toolProgressToolUseId(message);
          const ownerToolUseId =
            context.subagentToolOwners.get(progressToolUseId) ??
            (typeof message.parent_tool_use_id === "string"
              ? context.subagentToolOwners.get(message.parent_tool_use_id)
              : undefined);
          const owner =
            ownerToolUseId !== undefined
              ? context.subagentRunHistory.get(ownerToolUseId)
              : undefined;
          if (owner) {
            if (!context.settledSubagentToolUseIds.has(owner.toolUseId)) {
              yield* handleSdkTelemetryMessage(owner.context, message);
            }
            return;
          }
          // A heartbeat only beats while its call runs: one that lands after the
          // call finished is stale and must not reopen its row.
          if (
            !findInFlightTool(context, progressToolUseId) &&
            (claudeHeartbeatOwnToolUseId(message) !== undefined ||
              (!parentToolUseId(message) &&
                !Array.from(context.subagentToolUseIdByTaskId.values()).includes(
                  progressToolUseId,
                )))
          ) {
            return;
          }
        }

        const unrecognizedParent = parentToolUseId(message);
        const rootParentTool = unrecognizedParent
          ? findInFlightTool(context, unrecognizedParent)
          : undefined;
        if (
          unrecognizedParent &&
          (!rootParentTool || rootParentTool.toolName === "SendMessage") &&
          !Array.from(context.subagentToolUseIdByTaskId.values()).includes(unrecognizedParent)
        ) {
          return;
        }

        yield* ensureThreadId(context, message);

        // Not in the SDK's declared message union yet; it carries no transcript content.
        const untypedMessage = message as {
          readonly type: string;
          readonly command_uuid?: unknown;
          readonly state?: unknown;
        };
        if (untypedMessage.type === "command_lifecycle") {
          handleCommandLifecycleMessage(context, untypedMessage);
          return;
        }

        switch (message.type) {
          case "stream_event":
            yield* handleStreamEvent(context, message);
            return;
          case "user":
            yield* handleUserMessage(context, message);
            return;
          case "assistant":
            yield* handleAssistantMessage(context, message);
            return;
          case "conversation_reset":
            invalidateClaudeCache(context);
            // The query survives /clear even when its cumulative counters restart.
            delete context.resultUsageBaseline;
            context.resultUsageMayIncludeResumedTotals = false;
            context.requestUsage.reset();
            context.compactionMessageId = undefined;
            context.processedTokenTurnBaseline = context.processedTokenTotal;
            context.processedTokenResultBaseline = context.processedTokenTotal;
            yield* updateResumeCursor(context);
            return;
          case "result":
            yield* handleResultMessage(context, message);
            return;
          case "system":
            yield* handleSystemMessage(context, message);
            return;
          case "tool_progress":
          case "tool_use_summary":
          case "auth_status":
          case "rate_limit_event":
            yield* handleSdkTelemetryMessage(context, message);
            return;
          default:
            yield* warnUnhandledSdkKind(
              context,
              `type:${message.type}`,
              `Unhandled Claude SDK message type '${message.type}'.`,
              message,
            );
            return;
        }
      }).pipe(Effect.ensuring(Effect.sync(() => pruneSubagentOwnershipHistory(context))));

    const runSdkStream = (context: ClaudeSessionContext): Effect.Effect<void, Error> =>
      Stream.fromAsyncIterable(context.messageStream ?? context.query, (cause) =>
        toError(cause, "Claude runtime stream failed."),
      ).pipe(
        Stream.takeWhile(() => !context.stopped),
        Stream.runForEach((message) => handleSdkMessage(context, message)),
      );

    const handleStreamExit = (
      context: ClaudeSessionContext,
      exit: Exit.Exit<void, Error>,
    ): Effect.Effect<void, ProviderAdapterProcessError> =>
      Effect.gen(function* () {
        if (context.stopped) {
          return;
        }

        if (Exit.isFailure(exit)) {
          if (hasPendingUserInterrupt(context) || isClaudeInterruptedCause(exit.cause)) {
            if (context.turnState) {
              yield* completeTurn(
                context,
                "interrupted",
                interruptionMessageFromClaudeCause(exit.cause),
              );
            }
          } else if (isClaudeBenignTerminationCause(exit.cause)) {
            // External SIGTERM/SIGINT: a graceful stop, not a crash. Suspend the turn
            // without an error toast so the session resumes on the next message.
            // Marker for how often the expensive path fires: the next message on
            // this thread pays a full resume replay of the conversation.
            yield* Effect.logInfo("claude.session.benign_termination", {
              threadId: context.session.threadId,
              hadActiveTurn: context.turnState !== undefined,
              detail: messageFromClaudeStreamCause(exit.cause, "Claude runtime terminated."),
            });
            if (context.turnState) {
              yield* completeTurn(context, "interrupted", CLAUDE_BENIGN_TERMINATION_MESSAGE);
            }
          } else {
            const message = messageFromClaudeStreamCause(
              exit.cause,
              "Claude runtime stream failed.",
            );
            if (isClaudeMissingResumeConversationCause(exit.cause)) {
              // The SDK can accept a resumed query and report the missing
              // native conversation only after the prompt is queued. Drop the
              // dead native ids so the cursor `updateResumeCursor` stamps in
              // `completeTurn` carries no `resume`. That clean cursor alone
              // cannot heal the persisted binding — this context leaves the
              // session registry before the event pump captures it — so the
              // provider command reactor also clears the persisted cursor
              // when this terminal event lands and marks the thread for a
              // fresh, transcript-bootstrapped session instead of replaying
              // the same broken id forever.
              context.resumeSessionId = undefined;
              context.lastAssistantUuid = undefined;
              // The map is the source for `turn.tasks.updated`, so clearing it
              // silently would strand the turn's task chips: the next dispatch
              // sees an empty map and emits no correction.
              if (context.trackedTasks.size > 0) {
                context.trackedTasks.clear();
                yield* emitTrackedTasksUpdated(context, {
                  rawPayload: { source: "claude.stale-resume-invalidated" },
                });
              }
              yield* Effect.logWarning("claude.session.stale_resume_invalidated", {
                threadId: context.session.threadId,
                detail: message,
              });
            }
            yield* emitRuntimeError(context, message, Cause.pretty(exit.cause));
            yield* completeTurn(context, "failed", message);
          }
        } else if (context.turnState) {
          yield* completeTurn(context, "interrupted", "Claude runtime stream ended.");
        }

        yield* stopSessionInternal(context, {
          emitExitEvent: true,
        });
      });

    const performStopSessionInternal = (
      context: ClaudeSessionContext,
      options?: ClaudeStopSessionOptions,
    ): Effect.Effect<void, ProviderAdapterProcessError> =>
      Effect.gen(function* () {
        context.stopped = true;
        yield* Deferred.succeed(context.stoppedSignal, undefined);
        yield* cancelPendingTurnRetry(context);
        yield* cancelAgentGatewayTurn(context.gatewaySessionLease, context.turnState?.turnId);
        context.gatewaySessionLease?.release();

        yield* settlePendingHumanInteractions(context, { type: "session" });

        for (const run of context.subagentRuns.values()) {
          yield* dropPendingSubagentSteers(context, run);
          if (run.context.turnState) {
            yield* completeTurn(run.context, "interrupted", "Session stopped.");
          }
        }
        // The stopped completions below are published after this bookkeeping is
        // cleared. Keep each live task's launching tool call and owning thread, as
        // its own task_notification would carry, or the parent/child card never
        // sees it end. A live run can be in neither task set: async_launched drops
        // it from the foreground before background_tasks_changed lists it.
        const retiredTasks = new Map<
          string,
          { readonly target: ClaudeSessionContext; readonly toolUseId: string | undefined }
        >();
        for (const taskId of new Set([
          ...Array.from(context.subagentRuns.values()).flatMap((run) =>
            run.taskId !== undefined ? [run.taskId] : [],
          ),
          ...context.knownBackgroundTaskIds,
          ...context.foregroundTasks.keys(),
        ])) {
          const owner = resolveTaskEventOwner(context, taskId);
          retiredTasks.set(taskId, {
            // Subagent runs retire on the root (preserving their toolUseId); work
            // a subagent launched itself (e.g. background Bash) retires on the
            // child thread where its background notice and start were recorded.
            target: owner.run ? context : owner.target,
            toolUseId: owner.run?.toolUseId ?? context.foregroundTasks.get(taskId),
          });
        }
        // Their launching items carry the state the strip, roster and dock read.
        const retiredBackgroundRuns = Array.from(context.subagentRuns.values())
          .filter((run) => run.background && run.launchTool !== undefined)
          .map((run) => ({ run, launcher: subagentLauncherContext(context, run) }));
        context.subagentRuns.clear();
        context.subagentRunHistory.clear();
        context.subagentToolOwners.clear();
        context.subagentToolUseIdByTaskId.clear();
        context.subagentToolUseIdAliases.clear();
        context.subagentTaskOwners.clear();
        context.settledSubagentToolUseIds.clear();
        context.pendingSubagentSteers.clear();
        context.pendingSubagentStops.clear();

        for (const taskId of Array.from(context.workflowRuntimePollers.keys())) {
          yield* stopWorkflowRuntimePoller(context, taskId);
        }
        context.liveWorkflowTaskIds.clear();
        context.knownWorkflowTaskIds.clear();

        if (context.turnState) {
          yield* completeTurn(context, "interrupted", "Session stopped.");
        }

        yield* Queue.shutdown(context.promptQueue);

        const streamFiber = context.streamFiber;
        context.streamFiber = undefined;
        if (
          options?.interruptStream !== false &&
          streamFiber &&
          streamFiber.pollUnsafe() === undefined
        ) {
          yield* Fiber.interrupt(streamFiber);
        }

        // @effect-diagnostics-next-line tryCatchInEffectGen:off
        try {
          context.query.close();
        } catch (cause) {
          yield* emitRuntimeError(context, "Failed to close Claude runtime query.", cause);
        }
        // Do not release session ownership until teardown proves the old
        // process tree exited. The stopped context remains non-routable and
        // prevents a replacement process from being spawned concurrently.
        yield* teardownClaudeProcess(context.session.threadId, context.processOwner);

        // Retired background tasks cannot report their own SDK notification.
        // Publish terminal evidence only after the owned process has exited so
        // replaying this thread in a replacement session cannot resurrect them.
        // Foreground tasks a stale synthetic turn left open retire with them.
        // Tasks that already ended (the root turn's own end settled them, or a
        // lagging snapshot re-listed a notified task) keep their own outcome.
        // The live sets still count: a message mid-handling may register a
        // task after the snapshot.
        for (const taskId of new Set([
          ...retiredTasks.keys(),
          ...context.knownBackgroundTaskIds,
          ...context.foregroundTasks.keys(),
        ])) {
          if (context.terminalTaskIds.has(taskId)) continue;
          context.terminalTaskIds.add(taskId);
          const retired = retiredTasks.get(taskId);
          const target = retired?.target ?? context;
          const toolUseId = retired?.toolUseId ?? context.foregroundTasks.get(taskId);
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(target, {
            type: "task.completed",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: target.session.threadId,
            ...(target === context && context.taskTurnIds.has(taskId)
              ? { turnId: context.taskTurnIds.get(taskId)! }
              : {}),
            payload: {
              taskId: RuntimeTaskId.makeUnsafe(taskId),
              status: "stopped",
              ...(toolUseId !== undefined ? { toolUseId } : {}),
            },
            providerRefs: nativeProviderRefs(target),
          });
        }
        for (const { run, launcher } of retiredBackgroundRuns) {
          yield* emitSubagentFinalState(context, run, "stopped", launcher);
        }
        context.knownBackgroundTaskIds.clear();
        context.foregroundTasks.clear();
        context.turnEndSettledTaskIds.clear();
        context.taskTurnIds.clear();

        const updatedAt = yield* nowIso;
        context.session = {
          ...context.session,
          status: "closed",
          activeTurnId: undefined,
          updatedAt,
        };

        if (options?.emitExitEvent !== false) {
          const stamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "session.exited",
            eventId: stamp.eventId,
            provider: PROVIDER,
            createdAt: stamp.createdAt,
            threadId: context.session.threadId,
            payload: {
              reason: "Session stopped",
              exitKind: "graceful",
            },
            providerRefs: {},
          });
        }

        if (sessions.get(context.session.threadId) === context) {
          sessions.delete(context.session.threadId);
        }
      });

    const stopSessionInternal = (
      context: ClaudeSessionContext,
      options?: ClaudeStopSessionOptions,
    ): Effect.Effect<void, ProviderAdapterProcessError> =>
      Effect.suspend(() => {
        if (context.stopDeferred) {
          return Deferred.await(context.stopDeferred);
        }
        const stopDeferred = Deferred.makeUnsafe<void, ProviderAdapterProcessError>();
        context.stopDeferred = stopDeferred;
        return performStopSessionInternal(context, options).pipe(
          Effect.onExit((exit) =>
            Deferred.done(stopDeferred, exit).pipe(
              Effect.andThen(
                Exit.isFailure(exit)
                  ? Effect.sync(() => {
                      if (context.stopDeferred === stopDeferred) {
                        delete context.stopDeferred;
                      }
                    })
                  : Effect.void,
              ),
              Effect.asVoid,
            ),
          ),
        );
      });

    const requireSession = (
      threadId: ThreadId,
    ): Effect.Effect<ClaudeSessionContext, ProviderAdapterError> => {
      const context = sessions.get(threadId);
      if (!context) {
        return Effect.fail(
          new ProviderAdapterSessionNotFoundError({
            provider: PROVIDER,
            threadId,
          }),
        );
      }
      if (context.stopped || context.session.status === "closed") {
        return Effect.fail(
          new ProviderAdapterSessionClosedError({
            provider: PROVIDER,
            threadId,
          }),
        );
      }
      return Effect.succeed(context);
    };

    const awaitCancelledCompactionPublication = (context: ClaudeSessionContext) =>
      context.pendingCompactionPublication
        ? Deferred.await(context.pendingCompactionPublication).pipe(
            Effect.raceFirst(Deferred.await(context.stoppedSignal)),
          )
        : Effect.void;

    const assertSessionReplaceable = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const context = sessions.get(threadId);
        if (context) yield* awaitCancelledCompactionPublication(context);
        const current = sessions.get(threadId);
        if (current && (current.pendingDispatches || hasActiveClaudeRuntimeWork(current))) {
          return yield* Effect.fail(
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "session/reconfigure",
              reason: "session-busy",
              issue:
                "Wait for Claude's active turn, shared tasks, approvals and questions to finish before changing session settings.",
            }),
          );
        }
      });

    // Only slash-shaped input pays for the lookup; the SDK serves it from the
    // cached initialize response. No answer means the input shape decides.
    const resolveNativeCommandNames = (
      context: ClaudeSessionContext,
      text: string | undefined,
    ): Effect.Effect<ReadonlySet<string> | undefined> =>
      isClaudeNativeSlashCommand(text)
        ? Effect.tryPromise(() => context.query.supportedCommands()).pipe(
            Effect.timeoutOption(CLAUDE_NATIVE_COMMAND_LOOKUP_TIMEOUT_MS),
            Effect.map((commands) =>
              Option.isSome(commands)
                ? new Set(
                    commands.value.flatMap((command) => [command.name, ...(command.aliases ?? [])]),
                  )
                : undefined,
            ),
            Effect.orElseSucceed(() => undefined),
          )
        : Effect.succeed(undefined);

    const resolveClaudeLaunchCatalog = (
      input: Parameters<ClaudeAdapterShape["startSession"]>[0],
      claudeSdkEnv: NodeJS.ProcessEnv,
    ) =>
      Effect.gen(function* () {
        const providerOptions = input.providerOptions?.claudeAgent;
        const modelSelection =
          input.modelSelection?.provider === PROVIDER ? input.modelSelection : undefined;
        const accountDiscoveryKey = claudeDiscoveryKey({
          instanceId: input.providerInstanceId ?? modelSelection?.instanceId,
          binaryPath: providerOptions?.binaryPath,
          homePath: providerOptions?.homePath,
          environment: providerOptions?.environment,
          includeCwd: false,
        });
        const cachedModels = discoveredModelsByKey.get(accountDiscoveryKey);
        if (!modelSelection) return cachedModels;
        const model = modelSelection.model;
        const explicitWindow =
          trimOrNull(modelSelection.options?.autoCompactWindow) ??
          trimOrNull(modelSelection.options?.contextWindow);
        if (
          claudeCatalogSelection(cachedModels, model).status === "matched" ||
          getModelCapabilities(PROVIDER, model) !== EMPTY_MODEL_CAPABILITIES ||
          (explicitWindow !== "200k" && explicitWindow !== "400k" && explicitWindow !== "1m")
        ) {
          return cachedModels;
        }
        const failedModelDiscovery = () =>
          new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startSession",
            issue: "Failed to discover Claude models.",
          });
        // The explicit window is spawn-fixed. Reject an unverified catalog
        // before retiring the existing runtime, and keep the probe's own cleanup.
        const models = yield* Effect.tryPromise({
          try: () =>
            discoverViaTemporaryProcess(
              input.cwd ?? serverConfig.cwd,
              claudeSdkEnv,
              claudeExecutable(providerOptions?.binaryPath),
              (query) => Effect.runPromise(tryReadClaudeModelCatalog(query)),
            ),
          catch: failedModelDiscovery,
        });
        if (models === undefined || claudeCatalogSelection(models, model).status !== "matched") {
          return yield* failedModelDiscovery();
        }
        discoveredModelsByKey.set(accountDiscoveryKey, models);
        return models;
      });

    // Keep version/binary validation ahead of retirement for permission Auto.
    const resolveClaudeStartPreflight = (
      input: Parameters<ClaudeAdapterShape["startSession"]>[0],
    ) =>
      Effect.gen(function* () {
        const claudeSdkEnv = yield* resolveClaudeSdkEnv(
          input.providerOptions?.claudeAgent?.homePath,
          input.providerOptions?.claudeAgent?.environment,
          input.providerInstanceId,
        );
        if (input.runtimeMode !== "auto") {
          const cachedModels = yield* resolveClaudeLaunchCatalog(input, claudeSdkEnv);
          return { claudeSdkEnv, snapshotSupported: false, cachedModels };
        }
        const binaryPath = input.providerOptions?.claudeAgent?.binaryPath ?? "claude";
        const installedVersion = yield* Effect.tryPromise({
          try: () =>
            readClaudeCliVersion({
              binaryPath,
              ...(input.cwd ? { cwd: input.cwd } : {}),
              env: claudeSdkEnv,
            }),
          catch: (cause) =>
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: `Could not verify Auto mode support for Claude CLI at "${binaryPath}": ${toMessage(cause, "version probe failed")}`,
            }),
        });
        if (!isClaudeAutoModeCliVersionSupported(installedVersion)) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startSession",
            issue:
              installedVersion === null
                ? `Could not determine whether Claude CLI at "${binaryPath}" supports Auto mode.`
                : `Claude CLI ${installedVersion} at "${binaryPath}" does not support Auto mode; upgrade to ${MINIMUM_CLAUDE_AUTO_MODE_CLI_VERSION} or newer.`,
          });
        }
        const cachedModels = yield* resolveClaudeLaunchCatalog(input, claudeSdkEnv);
        return {
          claudeSdkEnv,
          cachedModels,
          snapshotSupported:
            installedVersion !== null && compareSemverVersions(installedVersion, "2.1.267") >= 0,
        };
      });

    const prepareSessionReplacement: NonNullable<
      ClaudeAdapterShape["prepareSessionReplacement"]
    > = (input) =>
      withSessionLifecycleLock(
        input.threadId,
        Effect.gen(function* () {
          const context = sessions.get(input.threadId);
          if (!context) return undefined;
          const preflight = yield* resolveClaudeStartPreflight(input).pipe(
            // Only preflight is reversible. Never abandon process retirement
            // under a deadline while its persisted binding still claims ownership.
            Effect.timeoutOrElse({
              duration: Duration.seconds(60),
              onTimeout: () =>
                Effect.fail(
                  new ProviderAdapterValidationError({
                    provider: PROVIDER,
                    operation: "session/reconfigure",
                    issue:
                      "Claude session preparation timed out. Check the provider runtime and try again.",
                  }),
                ),
            }),
            Effect.mapError(
              (error) =>
                new ProviderAdapterValidationError({
                  provider: PROVIDER,
                  operation: "session/reconfigure",
                  issue: error.issue,
                }),
            ),
          );
          // Work can arrive during the asynchronous version probe. Check last.
          yield* assertSessionReplaceable(input.threadId);
          const session = context.session;
          // The service keeps this generation current until retirement succeeds.
          yield* stopSessionInternal(context, { emitExitEvent: false });
          return {
            previousSession: session,
            startSession: (startInput) =>
              withSessionLifecycleLock(
                startInput.threadId,
                startSessionUnlocked(startInput, preflight),
              ),
          };
        }),
      );

    // The warm slot: at most one prewarmed CLI, for a draft that has typed input,
    // held until that draft's first turn adopts it. It is empty at rest; the
    // reaper fiber exists only while the slot is occupied.
    type ClaudeLaunch = Effect.Success<ReturnType<typeof launchClaudeSession>>;
    interface ClaudeWarmLaunch {
      readonly threadId: ThreadId;
      readonly key: string;
      readonly launch: ClaudeLaunch;
      reaper: Fiber.Fiber<void> | undefined;
    }
    let warmLaunch: ClaudeWarmLaunch | undefined;
    const discardLaunch = (threadId: ThreadId, launch: ClaudeLaunch) =>
      launch.discard.pipe(
        Effect.catch((error) =>
          // The owner stays in failedStartupProcessOwners; the next start or stopAll proves its exit.
          Effect.logWarning("claude.session.warm_launch_teardown_unproven", {
            threadId,
            detail: error.message,
          }),
        ),
      );
    // Launches displaced by a turn or a newer prewarm. Each is already closed and
    // holds no credential; only the proof that its process tree exited is still
    // running, so the turn that displaced it does not wait on that proof.
    interface RetiringWarmProcess {
      readonly threadId: ThreadId;
      readonly owner: ClaudeProcessOwner;
      unproven: boolean;
    }
    const retiringWarmProcesses = new Set<RetiringWarmProcess>();
    const proveRetiringWarmProcess = (entry: RetiringWarmProcess) =>
      teardownClaudeProcess(entry.threadId, entry.owner).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            retiringWarmProcesses.delete(entry);
          }),
        ),
        Effect.tapError(() =>
          Effect.sync(() => {
            entry.unproven = true;
          }),
        ),
      );
    const retireLaunch = (threadId: ThreadId, launch: ClaudeLaunch) =>
      Effect.gen(function* () {
        yield* launch.retire;
        if (!launch.processOwner.process) return;
        const entry: RetiringWarmProcess = {
          threadId,
          owner: launch.processOwner,
          unproven: false,
        };
        retiringWarmProcesses.add(entry);
        yield* proveRetiringWarmProcess(entry).pipe(
          Effect.catch((error) =>
            // The entry stays owned; the thread's next start or stopAll proves its exit.
            Effect.logWarning("claude.session.warm_launch_teardown_unproven", {
              threadId,
              detail: error.message,
            }),
          ),
          Effect.forkDetach,
        );
      });
    // Emptying the slot is synchronous, so a turn and the reaper can never both own a launch.
    const takeWarmLaunch = (threadId?: ThreadId) =>
      Effect.suspend(() => {
        const slot = warmLaunch;
        if (!slot || (threadId !== undefined && slot.threadId !== threadId)) {
          return Effect.succeed(undefined);
        }
        warmLaunch = undefined;
        return (slot.reaper ? Fiber.interrupt(slot.reaper) : Effect.void).pipe(Effect.as(slot));
      });
    const discardWarmLaunch = (threadId?: ThreadId) =>
      takeWarmLaunch(threadId).pipe(
        Effect.flatMap((slot) =>
          slot
            ? discardLaunch(slot.threadId, slot.launch).pipe(Effect.as(true))
            : Effect.succeed(false),
        ),
        Effect.uninterruptible,
      );
    const retireWarmLaunch = () =>
      takeWarmLaunch().pipe(
        Effect.flatMap((slot) => (slot ? retireLaunch(slot.threadId, slot.launch) : Effect.void)),
      );
    const armWarmLaunchReaper = (slot: ClaudeWarmLaunch) =>
      Effect.gen(function* () {
        const previous = slot.reaper;
        slot.reaper = yield* Effect.sleep(CLAUDE_WARM_LAUNCH_IDLE).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (warmLaunch !== slot) return Effect.void;
              warmLaunch = undefined;
              return discardLaunch(slot.threadId, slot.launch);
            }),
          ),
          Effect.forkDetach,
        );
        if (previous) yield* Fiber.interrupt(previous);
      });
    // A turn adopts the launch only when it would have spawned the very same process.
    const claimWarmLaunch = (input: Parameters<ClaudeAdapterShape["startSession"]>[0]) =>
      Effect.gen(function* () {
        const slot = yield* takeWarmLaunch(input.threadId);
        if (!slot) return undefined;
        if (
          slot.key === claudeWarmLaunchKey(input) &&
          !sessions.has(input.threadId) &&
          !slot.launch.hasExited()
        ) {
          return slot.launch;
        }
        yield* retireLaunch(slot.threadId, slot.launch);
        return undefined;
      });

    const prewarmSession: NonNullable<ClaudeAdapterShape["prewarmSession"]> = (input) =>
      withSessionLifecycleLock(
        input.threadId,
        Effect.gen(function* () {
          // Only a draft's first launch is prewarmed. Auto mode keeps its version
          // preflight and model verification on the turn path.
          if (
            (input.provider !== undefined && input.provider !== PROVIDER) ||
            input.resumeCursor !== undefined ||
            input.runtimeMode === "auto" ||
            sessions.has(input.threadId) ||
            failedStartupProcessOwners.has(input.threadId)
          ) {
            return false;
          }
          const key = claudeWarmLaunchKey(input);
          const current = warmLaunch;
          if (
            current?.threadId === input.threadId &&
            current.key === key &&
            !current.launch.hasExited()
          ) {
            yield* armWarmLaunchReaper(current);
            return false;
          }
          // Not interruptible from the spawn to the slot: a cancelled request (a dropped
          // socket) would otherwise leave a CLI that nothing owns. It lands in the slot
          // and is released or reaped like any other.
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              // The replaced launch is closed here and its exit proven in the background,
              // so a send right after a model or draft switch is not held behind it.
              yield* retireWarmLaunch();
              const launch = yield* launchClaudeSession(input);
              // Another draft may have filled the slot while this one spawned.
              yield* retireWarmLaunch();
              const slot: ClaudeWarmLaunch = {
                threadId: input.threadId,
                key,
                launch,
                reaper: undefined,
              };
              warmLaunch = slot;
              yield* armWarmLaunchReaper(slot);
              return true;
            }),
          );
        }),
      );

    const releasePrewarmedSession: NonNullable<ClaudeAdapterShape["releasePrewarmedSession"]> = (
      threadId,
    ) => discardWarmLaunch(threadId).pipe(Effect.asVoid);

    const startSessionUnlocked = (
      input: Parameters<ClaudeAdapterShape["startSession"]>[0],
      preflight?: Effect.Success<ReturnType<typeof resolveClaudeStartPreflight>>,
    ): ReturnType<ClaudeAdapterShape["startSession"]> =>
      Effect.suspend(() => {
        let retiredAfterReconnectFailure = false;
        // Claim and register cleanup atomically, before reconnect can be interrupted.
        return Effect.acquireUseRelease(
          claimWarmLaunch(input),
          (warm) =>
            Effect.gen(function* () {
              // The gateway cannot serve a draft until its thread exists. If it
              // still cannot connect, revoke the warm credential and start cold.
              const adopted = warm
                ? yield* warm.reconnectGateway.pipe(
                    Effect.as(warm),
                    Effect.catch((error) =>
                      Effect.logWarning("claude.session.warm_launch_gateway_reconnect_failed", {
                        threadId: input.threadId,
                        detail: error.message,
                      }).pipe(
                        Effect.andThen(
                          Effect.uninterruptible(
                            retireLaunch(input.threadId, warm).pipe(
                              Effect.tap(() =>
                                Effect.sync(() => {
                                  retiredAfterReconnectFailure = true;
                                }),
                              ),
                            ),
                          ),
                        ),
                        Effect.as(undefined),
                      ),
                    ),
                  )
                : undefined;
              const launch = adopted ?? (yield* launchClaudeSession(input, preflight));
              return yield* launch.install(input.lifecycleGeneration);
            }),
          (warm) =>
            warm && !retiredAfterReconnectFailure
              ? warm.cleanupIncompleteInstallation
              : Effect.void,
        );
      });

    // Spawns the CLI and returns the step that installs it as the thread's session.
    // A turn runs both back to back; a draft prewarm holds the launch in the warm
    // slot until its first turn installs it or the slot is reaped.
    const launchClaudeSession = (
      input: Parameters<ClaudeAdapterShape["startSession"]>[0],
      preflight?: Effect.Success<ReturnType<typeof resolveClaudeStartPreflight>>,
    ) =>
      Effect.gen(function* () {
        if (input.provider !== undefined && input.provider !== PROVIDER) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startSession",
            issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
          });
        }

        // A warm launch learns its ownership generation only when a turn installs it.
        let lifecycleGeneration = input.lifecycleGeneration;
        // Ownership generations and native session IDs may be reused. This ID
        // belongs only to this query and never comes from persisted resume state.
        const cacheProcessId = crypto.randomUUID();
        const { claudeSdkEnv, snapshotSupported } =
          preflight ?? (yield* resolveClaudeStartPreflight(input));
        let resumeState = readClaudeResumeState(input.resumeCursor);
        if (resumeState?.resume) {
          const sessionId = resumeState.resume;
          const configDir = claudeConfigDirForEnvironment(claudeSdkEnv);
          const found = yield* Effect.tryPromise(() =>
            (options?.hasResumeTranscript ?? hasClaudeResumeTranscript)(sessionId, configDir),
          ).pipe(Effect.orElseSucceed(() => true));
          // Returning a fresh cursor lets ProviderService mark the retained transcript
          // for bootstrap before the original prompt is dispatched.
          if (!found) resumeState = undefined;
        }
        const threadId = input.threadId;
        const existingResumeSessionId = resumeState?.resume;
        const newSessionId =
          existingResumeSessionId === undefined ? yield* Random.nextUUIDv4 : undefined;
        const sessionId = existingResumeSessionId ?? newSessionId;

        const promptQueue = yield* Queue.unbounded<PromptQueueItem>();
        const prompt = Stream.fromQueue(promptQueue).pipe(
          Stream.filter((item) => item.type === "message"),
          Stream.map((item) => item.message),
          Stream.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause) ? Stream.empty : Stream.failCause(cause),
          ),
          Stream.toAsyncIterable,
        );

        const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
        const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
        const pendingSubagentSteers = new Map<string, Array<string>>();
        const pendingSubagentStops = new Set<string>();
        const inFlightTools = new Map<number, ToolInFlight>();
        const trackedTasks = new Map<string, ClaudeTrackedTask>(
          (resumeState?.trackedTasks ?? []).map((task) => [task.id, task]),
        );

        const contextRef = yield* Ref.make<ClaudeSessionContext | undefined>(undefined);
        // Auto initialization can run hooks before contextRef is installed.
        // Keep one observation in this start's closure, never a global buffer.
        let startupCacheObservation: ClaudeCacheObservation | undefined;
        const sessionStartHook = async (
          hookInput: HookInput,
          _toolUseId: string | undefined,
          options: { signal: AbortSignal },
        ): Promise<HookJSONOutput> => {
          if (options.signal.aborted || hookInput.hook_event_name !== "SessionStart") return {};
          if (sessionId && hookInput.session_id !== sessionId) return {};
          const current = Effect.runSync(Ref.get(contextRef));
          const previous = current ? current.cacheObservation : resumeState?.claudeCache;
          const nativeObservation = claudeCacheFromSessionStart(
            hookInput as unknown as Record<string, unknown>,
            new Date(cacheClock.currentTimeMillisUnsafe()).toISOString(),
            lifecycleGeneration,
            previous,
          );
          if (!nativeObservation) return {};
          const observation = { ...nativeObservation, processId: cacheProcessId };
          if (!current) startupCacheObservation = observation;
          else if (
            !current.stopped &&
            sessions.get(threadId) === current &&
            current.resumeSessionId === observation.nativeSessionId &&
            !current.hasObservedCacheRequest
          ) {
            current.cacheObservation = claudeCacheForModel(observation, current.currentApiModelId);
            syncClaudeCacheResumeCursor(current);
            Effect.runFork(emitClaudeCacheObservation(current));
          }
          return {};
        };

        /**
         * Handle AskUserQuestion tool calls by emitting a `user-input.requested`
         * runtime event and waiting for the user to respond via `respondToUserInput`.
         */
        const handleAskUserQuestion = (
          context: ClaudeSessionContext,
          toolInput: Record<string, unknown>,
          callbackOptions: Parameters<CanUseTool>[2],
        ) =>
          Effect.gen(function* () {
            if (
              callbackOptions.signal.aborted ||
              context.stopped ||
              (callbackOptions.agentID !== undefined &&
                context.terminalTaskIds.has(callbackOptions.agentID))
            ) {
              return {
                behavior: "deny",
                message: "User cancelled tool execution.",
              } satisfies PermissionResult;
            }
            const requestId = ApprovalRequestId.makeUnsafe(yield* Random.nextUUIDv4);
            const interactionTurnId =
              context.turnState?.turnId ??
              (callbackOptions.agentID !== undefined ? context.lastTurnId : undefined);

            // Parse questions from the SDK's AskUserQuestion input.
            const rawQuestions = Array.isArray(toolInput.questions) ? toolInput.questions : [];
            const questions: Array<UserInputQuestion> = rawQuestions.map(
              (q: Record<string, unknown>, idx: number) => ({
                id: typeof q.header === "string" ? q.header : `q-${idx}`,
                header: typeof q.header === "string" ? q.header : `Question ${idx + 1}`,
                question: typeof q.question === "string" ? q.question : "",
                options: Array.isArray(q.options)
                  ? q.options.map((opt: Record<string, unknown>) => ({
                      label: typeof opt.label === "string" ? opt.label : "",
                      description: typeof opt.description === "string" ? opt.description : "",
                    }))
                  : [],
                multiSelect: typeof q.multiSelect === "boolean" ? q.multiSelect : false,
              }),
            );

            const resultDeferred = yield* Deferred.make<PendingUserInputResult>();
            const settledDeferred = yield* Deferred.make<PendingUserInputResult>();
            const pendingInput: PendingUserInput = {
              questions,
              result: resultDeferred,
              settled: settledDeferred,
              ...(interactionTurnId !== undefined ? { turnId: interactionTurnId } : {}),
              ...(callbackOptions.toolUseID ? { providerItemId: callbackOptions.toolUseID } : {}),
              ...(callbackOptions.agentID !== undefined
                ? { agentId: callbackOptions.agentID }
                : {}),
              settlementStarted: false,
            };

            // Stamp before registering ownership so terminal settlement cannot
            // publish a resolution before its request while the clock yields.
            const requestedStamp = yield* makeEventStamp();
            pendingUserInputs.set(requestId, pendingInput);
            // Emit user-input.requested so the UI can present the questions.
            yield* offerRuntimeEvent(context, {
              type: "user-input.requested",
              eventId: requestedStamp.eventId,
              provider: PROVIDER,
              createdAt: requestedStamp.createdAt,
              threadId: context.session.threadId,
              ...(interactionTurnId !== undefined
                ? { turnId: asCanonicalTurnId(interactionTurnId) }
                : {}),
              requestId: asRuntimeRequestId(requestId),
              payload: { questions },
              providerRefs: nativeProviderRefs(context, {
                providerItemId: callbackOptions.toolUseID,
              }),
              raw: {
                source: "claude.sdk.permission",
                method: "canUseTool/AskUserQuestion",
                payload: { toolName: "AskUserQuestion", input: toolInput },
              },
            });

            if (
              callbackOptions.agentID !== undefined &&
              context.terminalTaskIds.has(callbackOptions.agentID)
            ) {
              yield* settlePendingUserInput(context, requestId, pendingInput, {
                answers: {},
                cancelled: true,
              });
            }

            // Handle abort (e.g. turn interrupted while waiting for user input).
            const onAbort = () => {
              Effect.runFork(
                settlePendingUserInput(context, requestId, pendingInput, {
                  answers: {},
                  cancelled: true,
                }),
              );
            };
            callbackOptions.signal.addEventListener("abort", onAbort, { once: true });
            // Abort may have happened during event publication, before registration.
            if (callbackOptions.signal.aborted) onAbort();

            // Block until the user provides answers.
            const result = yield* Deferred.await(resultDeferred).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  callbackOptions.signal.removeEventListener("abort", onAbort);
                }),
              ),
            );

            if (result.cancelled) {
              return {
                behavior: "deny",
                message: "User cancelled tool execution.",
              } satisfies PermissionResult;
            }

            // Return the answers to the SDK in the expected format:
            // { questions: [...], answers: { questionText: selectedLabel } }
            return {
              behavior: "allow",
              updatedInput: {
                questions: toolInput.questions,
                answers: remapAnswersToClaudeQuestionText(questions, result.answers),
              },
            } satisfies PermissionResult;
          });

        // Host-side PreToolUse hook: the only SDK channel that reaches a RUNNING
        // subagent (inbound messages with parent_tool_use_id become main-thread
        // turns). Hook input `agent_id` equals the run's task_id. It fires on
        // every tool call, so the no-steer path must stay trivial; queued
        // messages are drained on the subagent's next tool call.
        const subagentSteerHook = async (hookInput: HookInput): Promise<HookJSONOutput> => {
          const agentId = "agent_id" in hookInput ? hookInput.agent_id : undefined;
          if (pendingSubagentSteers.size === 0 || typeof agentId !== "string") {
            return {};
          }
          return Effect.runPromise(
            Effect.gen(function* () {
              const context = yield* Ref.get(contextRef);
              if (!context) {
                return {};
              }
              let run: ClaudeSubagentRun | undefined;
              for (const candidate of context.subagentRuns.values()) {
                if (candidate.taskId === agentId) {
                  run = candidate;
                  break;
                }
              }
              const pending = run ? pendingSubagentSteers.get(run.toolUseId) : undefined;
              if (!run || !pending || pending.length === 0) {
                return {};
              }
              pendingSubagentSteers.delete(run.toolUseId);
              const message = pending.join("\n\n");
              yield* emitSubagentSteerDelivered(run, message);
              return {
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  additionalContext: claudeSubagentSteerContext(message),
                },
              } satisfies HookJSONOutput;
            }),
          ).catch(() => ({}));
        };

        const canUseTool: CanUseTool = (toolName, toolInput, callbackOptions) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const context = yield* Ref.get(contextRef);
              if (!context) {
                return {
                  behavior: "deny",
                  message: "Claude session context is unavailable.",
                } satisfies PermissionResult;
              }

              // Handle AskUserQuestion: surface clarifying questions to the
              // user via the user-input runtime event channel, regardless of
              // runtime mode (plan mode relies on this heavily).
              if (toolName === "AskUserQuestion") {
                return yield* handleAskUserQuestion(context, toolInput, callbackOptions);
              }

              if (toolName === "ExitPlanMode") {
                const planMarkdown = extractExitPlanModePlan(toolInput);
                if (planMarkdown) {
                  yield* emitProposedPlanCompleted(context, {
                    planMarkdown,
                    toolUseId: callbackOptions.toolUseID,
                    rawSource: "claude.sdk.permission",
                    rawMethod: "canUseTool/ExitPlanMode",
                    rawPayload: {
                      toolName,
                      input: toolInput,
                    },
                  });
                }

                return {
                  behavior: "deny",
                  message:
                    "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
                } satisfies PermissionResult;
              }

              const runtimeMode = input.runtimeMode ?? "full-access";
              const interactionTurnId =
                context.turnState?.turnId ??
                (callbackOptions.agentID !== undefined ? context.lastTurnId : undefined);
              if (
                shouldAllowSynaraComputerProviderTool({
                  computerControlEnabled:
                    input.enableComputerControl === true &&
                    context.gatewaySessionLease !== undefined,
                  activeTurn: context.turnState !== undefined && interactionTurnId !== undefined,
                  interactionMode: context.turnState?.interactionMode,
                  runtimeMode,
                  permission: { name: toolName },
                })
              ) {
                return {
                  behavior: "allow",
                  updatedInput: toolInput,
                } satisfies PermissionResult;
              }
              // A group coordinator (and any other gateway-only principal the
              // orchestrator trusts) must not stall its turn on interactive
              // approval for its own Synara group tools — the gateway already
              // scopes and authorizes them server-side. File edits, shell, and
              // every non-Synara tool keep the ordinary permission path.
              if (
                input.autoApproveSynaraTools === true &&
                context.gatewaySessionLease !== undefined &&
                isSynaraGatewayToolName(toolName)
              ) {
                return {
                  behavior: "allow",
                  updatedInput: toolInput,
                } satisfies PermissionResult;
              }
              if (runtimeMode === "full-access" || context.approvalsAlwaysAllowedForSession) {
                return {
                  behavior: "allow",
                  updatedInput: toolInput,
                } satisfies PermissionResult;
              }

              // In native Auto mode the SDK calls canUseTool only for the
              // classifier's interactive "ask" outcome. Auto-allowed calls
              // bypass this hook, while auto-denied calls arrive as
              // permission_denied stream messages. Keep this prompt so risky
              // calls still reach the user instead of becoming unrestricted.
              const requestId = ApprovalRequestId.makeUnsafe(yield* Random.nextUUIDv4);
              const requestType = classifyRequestType(toolName);
              // The approval detail is persisted with the card; keep credentials out.
              const detail = summarizeToolRequest(
                toolName,
                toolInput,
                JSON.stringify(toolInput, redactSensitiveJsonFields),
              );
              const decisionDeferred = yield* Deferred.make<ProviderApprovalDecision>();
              const settledDeferred = yield* Deferred.make<ProviderApprovalDecision>();
              const pendingApproval: PendingApproval = {
                requestType,
                detail,
                decision: decisionDeferred,
                settled: settledDeferred,
                ...(interactionTurnId !== undefined ? { turnId: interactionTurnId } : {}),
                ...(callbackOptions.toolUseID ? { providerItemId: callbackOptions.toolUseID } : {}),
                ...(callbackOptions.agentID !== undefined
                  ? { agentId: callbackOptions.agentID }
                  : {}),
                settlementStarted: false,
                ...(callbackOptions.suggestions && callbackOptions.suggestions.length > 0
                  ? { suggestions: callbackOptions.suggestions }
                  : {}),
              };

              const requestedStamp = yield* makeEventStamp();
              yield* offerRuntimeEvent(context, {
                type: "request.opened",
                eventId: requestedStamp.eventId,
                provider: PROVIDER,
                createdAt: requestedStamp.createdAt,
                threadId: context.session.threadId,
                ...(interactionTurnId !== undefined
                  ? { turnId: asCanonicalTurnId(interactionTurnId) }
                  : {}),
                requestId: asRuntimeRequestId(requestId),
                payload: {
                  requestType,
                  detail,
                  args: {
                    toolName,
                    input: toolInput,
                    sessionApprovalAvailable:
                      callbackOptions.suggestions !== undefined &&
                      callbackOptions.suggestions.length > 0,
                    ...(callbackOptions.toolUseID ? { toolUseId: callbackOptions.toolUseID } : {}),
                  },
                  // The gated tool_use id is the tool row's `toolCallId`.
                  ...(callbackOptions.toolUseID?.trim()
                    ? { toolCallId: callbackOptions.toolUseID.trim() }
                    : {}),
                },
                providerRefs: nativeProviderRefs(context, {
                  providerItemId: callbackOptions.toolUseID,
                }),
                raw: {
                  source: "claude.sdk.permission",
                  method: "canUseTool/request",
                  payload: {
                    toolName,
                    input: toolInput,
                  },
                },
              });

              pendingApprovals.set(requestId, pendingApproval);
              if (
                callbackOptions.agentID !== undefined &&
                context.terminalTaskIds.has(callbackOptions.agentID)
              ) {
                yield* settlePendingApproval(context, requestId, pendingApproval, "cancel");
              }

              const onAbort = () => {
                Effect.runFork(
                  settlePendingApproval(context, requestId, pendingApproval, "cancel"),
                );
              };

              callbackOptions.signal.addEventListener("abort", onAbort, {
                once: true,
              });

              const decision = yield* Deferred.await(decisionDeferred).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    callbackOptions.signal.removeEventListener("abort", onAbort);
                  }),
                ),
              );

              if (decision === "accept" || decision === "acceptForSession") {
                // Only command and file prompts widen the whole session. A tool
                // grant stays scoped to that tool through the SDK's permission
                // suggestions below, so the next Bash or Edit still prompts.
                const requestKind = approvalRequestKindFromRequestType(requestType);
                if (
                  decision === "acceptForSession" &&
                  runtimeMode !== "auto" &&
                  requestKind !== null &&
                  approvalSessionGrantWidensSessionPolicy(requestKind)
                ) {
                  // The SDK's permission suggestions only cover some requests;
                  // supervised mode preserves its live "always allow" fallback.
                  // Auto stays reviewer-gated and applies only SDK-provided
                  // permission suggestions below.
                  context.approvalsAlwaysAllowedForSession = true;
                }
                return {
                  behavior: "allow",
                  updatedInput: toolInput,
                  ...(decision === "acceptForSession" && pendingApproval.suggestions
                    ? { updatedPermissions: [...pendingApproval.suggestions] }
                    : {}),
                } satisfies PermissionResult;
              }

              return {
                behavior: "deny",
                message:
                  decision === "cancel"
                    ? "User cancelled tool execution."
                    : "User declined tool execution.",
              } satisfies PermissionResult;
            }),
          );

        const providerOptions = input.providerOptions?.claudeAgent;
        const modelSelection =
          input.modelSelection?.provider === "claudeAgent" ? input.modelSelection : undefined;
        const providerInstanceId = input.providerInstanceId ?? modelSelection?.instanceId;
        const commandDiscoveryKey = claudeDiscoveryKey({
          instanceId: providerInstanceId,
          binaryPath: providerOptions?.binaryPath,
          homePath: providerOptions?.homePath,
          environment: providerOptions?.environment,
          cwd: input.cwd,
        });
        const accountDiscoveryKey = claudeDiscoveryKey({
          instanceId: providerInstanceId,
          binaryPath: providerOptions?.binaryPath,
          homePath: providerOptions?.homePath,
          environment: providerOptions?.environment,
          includeCwd: false,
        });
        const { claudeSdkEnv, snapshotSupported, cachedModels } =
          preflight ?? (yield* resolveClaudeStartPreflight(input));
        const requestedEffort = trimOrNull(modelSelection?.options?.effort ?? null);
        const effectiveClaudeModel = modelSelection?.model ?? getDefaultModel(PROVIDER);
        const cachedModel = claudeCatalogSelection(cachedModels, effectiveClaudeModel);
        const cachedNativeModel = cachedModel.status === "matched" ? cachedModel.model : undefined;
        const initialDispatch = modelSelection
          ? claudeDispatchSelection(modelSelection, cachedNativeModel)
          : undefined;
        let caps =
          initialDispatch?.capabilities ?? getModelCapabilities(PROVIDER, effectiveClaudeModel);
        const needsModelDiscovery =
          input.runtimeMode === "auto" ||
          getEffectiveClaudeCodeEffort(requestedEffort) !== null ||
          (requestedEffort !== "ultrathink" && caps === EMPTY_MODEL_CAPABILITIES);
        const requestedAutoCompactWindowTokens = initialDispatch?.autoCompactWindow;
        let apiModelId = initialDispatch?.apiModelId;
        const effort =
          requestedEffort &&
          (hasEffortLevel(caps, requestedEffort) ||
            (requestedEffort === "max" && permitsClaudeMaxFallback(cachedNativeModel)))
            ? requestedEffort
            : null;
        let fastMode = modelSelection?.options?.fastMode === true && caps.supportsFastMode;
        let thinking = resolveSelectedClaudeThinkingToggle(
          effectiveClaudeModel,
          modelSelection?.options?.thinking,
          caps,
        );
        let effectiveEffort = getEffectiveClaudeCodeEffort(effort);
        let ultracode = effort === "ultracode" && hasEffortLevel(caps, "xhigh");
        // "Ask for approval" pins `default`: with the option omitted, Claude Code starts in
        // the settings' `permissions.defaultMode` (or `auto` where that is the default), so
        // a user/project setting could silently stop the prompts this mode promises.
        const permissionMode =
          input.runtimeMode === "auto"
            ? "auto"
            : (toPermissionMode(providerOptions?.permissionMode) ??
              (input.runtimeMode === "full-access"
                ? "bypassPermissions"
                : input.runtimeMode === "approval-required"
                  ? "default"
                  : undefined));
        const settings = {
          // Pass an explicit window override when selected, and leave the
          // auto-compact switch and defaults to the native Claude profile.
          ...(requestedAutoCompactWindowTokens !== undefined
            ? { autoCompactWindow: requestedAutoCompactWindowTokens }
            : {}),
          ...(typeof thinking === "boolean" ? { alwaysThinkingEnabled: thinking } : {}),
          // Non-max effort lives in the flag-settings layer so later selection
          // changes apply live via applyFlagSettings instead of a restart-and-
          // resume replay. `max` has no Settings equivalent (effortLevel caps
          // at xhigh) and stays a spawn-time query option below.
          ...(effectiveEffort && effectiveEffort !== "max" ? { effortLevel: effectiveEffort } : {}),
          ...(fastMode ? { fastMode: true } : {}),
          ...(ultracode ? { ultracode: true } : {}),
        };
        const claudeSubagents = buildClaudeSdkSubagents();
        const failedStartupProcessOwner = failedStartupProcessOwners.get(threadId);
        if (failedStartupProcessOwner) {
          // A prior createQuery failure may have happened after spawning. Do
          // not create another runtime until that orphan's exit is proven.
          yield* teardownFailedStartupProcess(threadId, failedStartupProcessOwner);
        }
        for (const retiring of retiringWarmProcesses) {
          // Same rule for a displaced prewarm whose background exit proof failed.
          if (retiring.unproven && retiring.threadId === threadId) {
            yield* proveRetiringWarmProcess(retiring);
          }
        }
        const existing = sessions.get(threadId);
        if (existing) {
          yield* assertSessionReplaceable(threadId);
          // Retire and prove the old process tree before spawning its replacement.
          // A replacement spawn failure is truthfully a stopped session, never two runtimes.
          yield* stopSessionInternal(existing, { emitExitEvent: false });
        }
        const processOwner: ClaudeProcessOwner = {};

        const gatewaySessionLease = acquireAgentGatewaySessionLease(
          agentGatewayCredentials,
          threadId,
          PROVIDER,
          input,
        );
        const queryOptions: ClaudeQueryOptions = {
          ...(input.cwd ? { cwd: input.cwd } : {}),
          // Model identity and the spawn-fixed compaction override are separate settings.
          ...(apiModelId ? { model: apiModelId } : {}),
          pathToClaudeCodeExecutable: claudeExecutable(providerOptions?.binaryPath),
          settingSources: [...CLAUDE_SETTING_SOURCES],
          systemPrompt: {
            type: "preset",
            preset: "claude_code",
            append: buildEmbeddedClaudeSystemPromptAppend(
              agentGatewayCredentials !== undefined,
              input.enableComputerControl === true,
            ),
            // Strip per-user dynamic sections (working directory, auto-memory
            // path) into the first user message so the cached system-prompt
            // prefix stays static across sessions and users. Tradeoff: that
            // context steers marginally less authoritatively from a user turn.
            excludeDynamicSections: true,
            ...(snapshotSupported ? { snapshot: true } : {}),
          },
          ...(Object.keys(claudeSubagents).length > 0 ? { agents: claudeSubagents } : {}),
          // Only `max` effort is spawn-fixed; every other level rides in
          // `settings.effortLevel` so it can change live mid-session.
          ...(effectiveEffort === "max" ? { effort: "max" as const } : {}),
          ...(permissionMode ? { permissionMode } : {}),
          ...(permissionMode === "bypassPermissions"
            ? { allowDangerouslySkipPermissions: true }
            : {}),
          ...(providerOptions?.maxThinkingTokens !== undefined
            ? { maxThinkingTokens: providerOptions.maxThinkingTokens }
            : {}),
          settings,
          ...(existingResumeSessionId ? { resume: existingResumeSessionId } : {}),
          ...(newSessionId ? { sessionId: newSessionId } : {}),
          includePartialMessages: true,
          // Forward full subagent conversations (text + thinking) tagged with
          // parent_tool_use_id so child threads can stream live.
          forwardSubagentText: true,
          hooks: {
            SessionStart: [{ hooks: [sessionStartHook] }],
            PreToolUse: [{ hooks: [subagentSteerHook] }],
          },
          canUseTool,
          env: withClaudeArtifactOptIn(claudeSdkEnv, providerOptions?.enableArtifacts),
          spawnClaudeCodeProcess: bindClaudeProcessOwner(
            processOwner,
            yield* providerProcessPriorityEnabled,
          ),
          ...(input.cwd || input.additionalDirectories?.length
            ? {
                additionalDirectories: [
                  ...(input.cwd ? [input.cwd] : []),
                  ...(input.additionalDirectories ?? []),
                ],
              }
            : {}),
          ...(agentGatewayCredentials
            ? {
                mcpServers: buildClaudeMcpServers(gatewaySessionLease!.connection),
              }
            : {}),
        };

        const queryRuntime = yield* Effect.tryPromise({
          try: () =>
            createQuery({
              prompt,
              options: queryOptions,
            }),
          catch: (cause) =>
            new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId,
              detail: toMessage(cause, "Failed to start Claude runtime session."),
              cause,
            }),
        }).pipe(
          Effect.tapError(() =>
            Effect.all([
              teardownFailedStartupProcess(threadId, processOwner).pipe(
                Effect.catch((error) =>
                  Effect.sync(() => {
                    if (processOwner.process) {
                      failedStartupProcessOwners.set(threadId, processOwner);
                    }
                  }).pipe(
                    Effect.andThen(
                      Effect.logWarning("claude.session.failed_start_teardown_unproven", {
                        threadId,
                        detail: error.message,
                      }),
                    ),
                  ),
                ),
              ),
              gatewaySessionLease ? Effect.sync(gatewaySessionLease.release) : Effect.void,
            ]).pipe(Effect.asVoid),
          ),
        );
        const messageStream = cancellableClaudeMessageStream(queryRuntime, {
          prestart: needsModelDiscovery,
        });

        let installationContext: ClaudeSessionContext | undefined;
        let installationComplete = false;
        let installationCleanupStarted = false;

        // Revokes the credential and closes the runtime without waiting for its exit.
        const retire = Effect.gen(function* () {
          gatewaySessionLease?.release();
          yield* Queue.shutdown(promptQueue);
          const closeExit = yield* Effect.exit(Effect.sync(() => queryRuntime.close()));
          if (Exit.isFailure(closeExit)) {
            yield* Effect.logWarning("claude.session.failed_install_cleanup", {
              threadId,
              cause: Cause.pretty(closeExit.cause),
            });
          }
        });
        const discard = retire.pipe(
          Effect.andThen(
            Effect.suspend(() => teardownFailedStartupProcess(threadId, processOwner)),
          ),
        );

        // Both the claim and installation own this cleanup until installation succeeds.
        const cleanupIncompleteInstallation = Effect.suspend(() => {
          if (installationComplete || installationCleanupStarted) return Effect.void;
          installationCleanupStarted = true;
          return (
            installationContext
              ? stopSessionInternal(installationContext, { emitExitEvent: false })
              : discard
          ).pipe(Effect.ignore);
        });

        const installSession = Effect.gen(function* () {
          const startedAt = yield* nowIso;
          const modelCatalog =
            input.runtimeMode === "auto"
              ? yield* readClaudeAutoModelCatalog(queryRuntime, effectiveClaudeModel)
              : needsModelDiscovery
                ? yield* tryReadClaudeModelCatalog(queryRuntime)
                : undefined;
          const resolution = claudeCatalogSelection(
            modelCatalog ?? cachedModels,
            effectiveClaudeModel,
            apiModelId,
          );
          if (input.runtimeMode === "auto") {
            yield* verifyClaudeAutoModelSupport(resolution, effectiveClaudeModel, "startSession");
          }
          const nativeModel = resolution.status === "matched" ? resolution.model : undefined;
          if (modelSelection && nativeModel) {
            const dispatch = claudeDispatchSelection(modelSelection, nativeModel);
            caps = dispatch.capabilities;
            yield* validateClaudeEffort(
              nativeModel,
              effectiveClaudeModel,
              requestedEffort,
              caps,
              "startSession",
            );
            if (dispatch.autoCompactWindow !== requestedAutoCompactWindowTokens) {
              return yield* new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "startSession",
                issue: `Claude's auto-compact setting changed while starting "${effectiveClaudeModel}". Refresh the model list and retry.`,
              });
            }
            const nextEffort = getEffectiveClaudeCodeEffort(requestedEffort);
            if ((nextEffort === "max") !== (effectiveEffort === "max")) {
              return yield* new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "startSession",
                issue: `Claude could not start the selected model with effort "${requestedEffort}". Refresh the model list and retry.`,
              });
            }
            if (dispatch.apiModelId !== apiModelId) {
              yield* Effect.tryPromise({
                try: () => queryRuntime.setModel(dispatch.apiModelId),
                catch: (cause) => toRequestError(threadId, "session/reconfigure", cause),
              });
              apiModelId = dispatch.apiModelId;
            }
            const nextFastMode = modelSelection.options?.fastMode === true && caps.supportsFastMode;
            const nextThinking = resolveSelectedClaudeThinkingToggle(
              effectiveClaudeModel,
              modelSelection.options?.thinking,
              caps,
            );
            const nextUltracode = requestedEffort === "ultracode" && hasEffortLevel(caps, "xhigh");
            const flagSettings: Parameters<ClaudeQueryRuntime["applyFlagSettings"]>[0] = {
              ...(nextEffort !== effectiveEffort && nextEffort !== "max"
                ? { effortLevel: nextEffort }
                : {}),
              ...(nextFastMode !== fastMode ? { fastMode: nextFastMode ? true : null } : {}),
              ...(nextThinking !== thinking ? { alwaysThinkingEnabled: nextThinking ?? null } : {}),
              ...(nextUltracode !== ultracode ? { ultracode: nextUltracode ? true : null } : {}),
            };
            if (Object.keys(flagSettings).length > 0) {
              yield* Effect.tryPromise({
                try: () => queryRuntime.applyFlagSettings(flagSettings),
                catch: (cause) => toRequestError(threadId, "session/reconfigure", cause),
              });
            }
            effectiveEffort = nextEffort;
            fastMode = nextFastMode;
            thinking = nextThinking;
            ultracode = nextUltracode;
          }

          // Populate agent cache in background from first session
          if (!cachedAgentsByKey.has(accountDiscoveryKey)) {
            queryRuntime
              .supportedAgents()
              .then((agents) => {
                cachedAgentsByKey.set(accountDiscoveryKey, {
                  agents: agents.map((a) => ({
                    name: a.name,
                    displayName: a.name,
                    ...(a.description ? { description: a.description } : {}),
                    ...(a.model ? { model: a.model } : {}),
                  })),
                  source: "sdk",
                  cached: false,
                });
              })
              .catch(() => {
                /* ignore discovery failures */
              });
          }

          const processedTokenBaselineKnown =
            resumeState === undefined || resumeState.processedTokenTotal !== undefined;
          const cacheObservation = claudeCacheForModel(
            startupCacheObservation ?? resumeState?.claudeCache,
            apiModelId,
          );
          const initialCacheObservation = cacheObservation
            ? {
                ...cacheObservation,
                processId: cacheProcessId,
                ...(lifecycleGeneration ? { lifecycleGeneration } : {}),
              }
            : undefined;
          const session: ProviderSession = {
            threadId,
            provider: PROVIDER,
            ...(providerInstanceId ? { providerInstanceId } : {}),
            status: "ready",
            runtimeMode: input.runtimeMode,
            ...(input.cwd ? { cwd: input.cwd } : {}),
            ...(modelSelection?.model ? { model: modelSelection.model } : {}),
            ...(threadId ? { threadId } : {}),
            resumeCursor: {
              ...(initialCacheObservation ? { claudeCache: initialCacheObservation } : {}),
              ...(threadId ? { threadId } : {}),
              ...(existingResumeSessionId ? { resume: existingResumeSessionId } : {}),
              ...(resumeState?.resumeSessionAt
                ? { resumeSessionAt: resumeState.resumeSessionAt }
                : {}),
              turnCount: resumeState?.turnCount ?? 0,
              ...(trackedTasks.size > 0 ? { trackedTasks: Array.from(trackedTasks.values()) } : {}),
              ...(processedTokenBaselineKnown
                ? {
                    processedTokenTotal: resumeState?.processedTokenTotal ?? 0,
                    tokenAccountingVersion: 1,
                  }
                : {}),
            },
            createdAt: startedAt,
            updatedAt: startedAt,
          };

          const context: ClaudeSessionContext = {
            ...(initialCacheObservation ? { cacheObservation: initialCacheObservation } : {}),
            ...(existingResumeSessionId ? { resultUsageMayIncludeResumedTotals: true } : {}),
            ...(gatewaySessionLease ? { gatewaySessionLease } : {}),
            session,
            artifactsEnabled: providerOptions?.enableArtifacts === true,
            ...(lifecycleGeneration !== undefined ? { lifecycleGeneration } : {}),
            promptQueue,
            query: queryRuntime,
            commandDiscoveryKey,
            accountDiscoveryKey,
            modelCatalog,
            currentModelCapabilities: caps,
            messageStream,
            processOwner,
            cacheProcessId,
            stoppedSignal: Deferred.makeUnsafe<void>(),
            pendingCompactionPreparations: new Set(),
            streamFiber: undefined,
            startedAt,
            basePermissionMode: permissionMode,
            // A fresh CLI starts in `permissionMode` when queryOptions provides one.
            // Only an unset runtime mode omits it; that spawn mode is then the CLI's own
            // choice, tracked as "default" so the first plan turn still sends its switch.
            spawnPermissionMode: permissionMode ?? "default",
            firstTurnSpawnModeAuthoritative: true,
            lastInteractionMode: undefined,
            currentApiModelId: apiModelId,
            // A generated id is only a launch option until Claude emits conversation output.
            resumeSessionId: existingResumeSessionId,
            pendingApprovals,
            approvalsAlwaysAllowedForSession: false,
            pendingUserInputs,
            turns: [],
            inFlightTools,
            trackedTasks,
            turnState: undefined,
            lastTurnId: undefined,
            interruptRequestedTurnId: undefined,
            lastKnownContextWindow: resolveClaudeApiModelIdContextWindowMaxTokens(
              apiModelId ?? effectiveClaudeModel,
            ),
            currentAutoCompactWindow: requestedAutoCompactWindowTokens,
            currentAlwaysThinkingEnabled: thinking,
            currentEffort: effectiveEffort,
            currentUltracode: ultracode,
            currentFastMode: fastMode,
            lastKnownAutoCompactThreshold: requestedAutoCompactWindowTokens,
            contextUsageControlEnabled: true,
            lastKnownTokenUsage: undefined,
            tokenUsageState: "current",
            compactionMessageId: undefined,
            processedTokenTotal: resumeState?.processedTokenTotal ?? 0,
            processedTokenTurnBaseline: resumeState?.processedTokenTotal ?? 0,
            processedTokenResultBaseline: resumeState?.processedTokenTotal ?? 0,
            processedTokenBaselineKnown,
            requestUsage: new ClaudeRequestUsage(),
            lastResultUuid: undefined,
            lastFastModeSignature: undefined,
            lastAssistantUuid: resumeState?.resumeSessionAt,
            turnBoundaries: [...(resumeState?.turnBoundaries ?? [])],
            lastThreadStartedId: undefined,
            rerouteOriginalApiModelId: undefined,
            emittedContextUsageWarnings: new Set(),
            stopped: false,
            warnedUnhandledSdkKinds: new Set(),
            subagentRuns: new Map(),
            pendingSubagentSteers,
            pendingSubagentStops,
            knownBackgroundTaskIds: new Set(),
            taskTurnIds: new Map(),
            terminalTaskIds: new Set(),
            foregroundTasks: new Map(),
            pendingSteers: new Map(),
            turnEndSettledTaskIds: new Set(),
            settledSubagentToolUseIds: new Map(),
            subagentToolOwners: new Map(),
            subagentRunHistory: new Map(),
            subagentToolUseIdByTaskId: new Map(),
            subagentToolUseIdAliases: new Map(),
            subagentTaskOwners: new Map(),
            liveWorkflowTaskIds: new Set(),
            knownWorkflowTaskIds: new Set(),
            workflowTaskIdByMemberTaskId: new Map(),
            workflowRuntimePollers: new Map(),
            workflowAgentLabels: new Map(),
            workflowRuntimeStates: new Map(),
            ...(claudeSdkEnv.CLAUDE_CONFIG_DIR
              ? { claudeConfigDir: claudeSdkEnv.CLAUDE_CONFIG_DIR }
              : {}),
            credentialRefresh: {
              binaryPath: providerOptions?.binaryPath ?? "claude",
              env: claudeSdkEnv,
            },
            monitorEventCursor: makeClaudeMonitorEventCursor(),
          };
          installationContext = context;
          yield* Effect.gen(function* () {
            yield* Ref.set(contextRef, context);
            sessions.set(threadId, context);

            const sessionStartedStamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "session.started",
              eventId: sessionStartedStamp.eventId,
              provider: PROVIDER,
              createdAt: sessionStartedStamp.createdAt,
              threadId,
              payload: resumeState !== undefined ? { resume: input.resumeCursor } : {},
              providerRefs: {},
            });
            yield* emitClaudeCacheObservation(context);

            const configuredStamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "session.configured",
              eventId: configuredStamp.eventId,
              provider: PROVIDER,
              createdAt: configuredStamp.createdAt,
              threadId,
              payload: {
                config: {
                  ...(modelSelection?.model ? { model: modelSelection.model } : {}),
                  ...(apiModelId ? { apiModelId } : {}),
                  autoCompactWindow: requestedAutoCompactWindowTokens ?? null,
                  ...(input.cwd ? { cwd: input.cwd } : {}),
                  ...(effectiveEffort ? { effort: effectiveEffort } : {}),
                  ...(permissionMode ? { permissionMode } : {}),
                  ...(providerOptions?.maxThinkingTokens !== undefined
                    ? { maxThinkingTokens: providerOptions.maxThinkingTokens }
                    : {}),
                  ...(fastMode ? { fastMode: true } : {}),
                  ...(ultracode ? { ultracode: true } : {}),
                },
              },
              providerRefs: {},
            });

            const readyStamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "session.state.changed",
              eventId: readyStamp.eventId,
              provider: PROVIDER,
              createdAt: readyStamp.createdAt,
              threadId,
              payload: {
                state: "ready",
              },
              providerRefs: {},
            });

            const streamFiber = Effect.runFork(runSdkStream(context));
            context.streamFiber = streamFiber;
            streamFiber.addObserver((exit) => {
              if (context.stopped) {
                return;
              }
              if (context.streamFiber === streamFiber) {
                context.streamFiber = undefined;
              }
              Effect.runFork(handleStreamExit(context, exit));
            });
          });

          installationComplete = true;
          return {
            ...context.session,
          };
        }).pipe(Effect.ensuring(cleanupIncompleteInstallation));

        return {
          cleanupIncompleteInstallation,
          install: (generation: string | undefined) =>
            Effect.suspend(() => {
              lifecycleGeneration = generation;
              return installSession;
            }),
          discard,
          retire,
          processOwner,
          reconnectGateway: gatewaySessionLease
            ? Effect.tryPromise({
                try: () =>
                  queryRuntime.reconnectMcpServer?.(SYNARA_MCP_SERVER_NAME) ??
                  Promise.reject(new Error("This Claude runtime cannot reconnect MCP servers.")),
                catch: (cause) =>
                  new ProviderAdapterProcessError({
                    provider: PROVIDER,
                    threadId,
                    detail: toMessage(cause, "Failed to reconnect the Synara gateway."),
                    cause,
                  }),
              })
            : Effect.void,
          hasExited: () => {
            const child = processOwner.process;
            return child !== undefined && (child.exitCode !== null || child.signalCode !== null);
          },
        };
      });

    const startSession: ClaudeAdapterShape["startSession"] = (input) =>
      withSessionLifecycleLock(input.threadId, startSessionUnlocked(input));

    const getClaudeCacheObservation: NonNullable<
      ClaudeAdapterShape["getClaudeCacheObservation"]
    > = (threadId) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        // A brand-new session with no resumed native session, no prior turns,
        // and no SessionStart cache metadata has no prompt cache to inspect.
        // Skipping `getContextUsage` avoids blocking the first turn on the CLI
        // init + MCP handshake roundtrip.
        if (!context.resumeSessionId && context.turns.length === 0 && !context.cacheObservation) {
          return undefined;
        }
        // This control request initializes the native protocol but does not
        // deliver a user prompt. Older runtimes may omit SessionStart metadata.
        const usage = yield* readClaudeContextUsage(context);
        if (context.stopped || sessions.get(threadId) !== context) return undefined;
        const observedAt = yield* nowIso;
        const previous = claudeCacheForModel(context.cacheObservation, context.currentApiModelId);
        const contextTokens =
          (usage ? claudeCacheContextTokens(usage) : undefined) ?? previous?.contextTokens;
        if (!previous && contextTokens === undefined) return undefined;
        // SessionStart can report cache size/warmth without a model. Bind that
        // evidence to the current runtime before preflight compares a requested
        // switch; retain an explicit old-model prefix until a request refreshes it.
        const model = previous?.model ?? context.currentApiModelId;
        const observation: ClaudeCacheObservation = {
          ...(previous ?? {
            observedAt,
            state: "unknown" as const,
            source: "local-estimate" as const,
            ...(context.resumeSessionId ? { nativeSessionId: context.resumeSessionId } : {}),
          }),
          processId: context.cacheProcessId,
          ...(model ? { model } : {}),
          ...(context.lifecycleGeneration
            ? { lifecycleGeneration: context.lifecycleGeneration }
            : {}),
          ...(contextTokens !== undefined ? { contextTokens } : {}),
        };
        const state = assessClaudeCache(observation, Date.parse(observedAt)).state;
        context.cacheObservation = { ...observation, state };
        syncClaudeCacheResumeCursor(context);
        yield* emitClaudeCacheObservation(context);
        return context.cacheObservation;
      });

    // Apply interaction mode on every turn so sticky SDK permission state
    // cannot leak plan mode across service/recovery paths that omit it. The
    // desired mode is computed exactly as before. We skip the control request
    // in exactly one provable case: the first turn of a session whose desired
    // mode equals the mode the CLI spawned in — sending it there would be
    // redundant AND would block that first turn on the CLI's init handshake.
    // In every other case we send unconditionally, because once any prompt has
    // run the CLI's mode is opaque (`canUseTool` is shadowed under
    // bypassPermissions, so a future mode-changing tool could diverge from
    // anything we tracked); only the pre-first-prompt state is provable.
    const applyInteractionModePermission = (
      context: ClaudeSessionContext,
      threadId: ThreadId,
      interactionMode: ProviderSendTurnInput["interactionMode"],
    ): Effect.Effect<ProviderInteractionMode, ProviderAdapterError> =>
      Effect.gen(function* () {
        const effectiveInteractionMode = interactionMode ?? "default";
        const desiredPermissionMode: PermissionMode | undefined =
          effectiveInteractionMode === "plan"
            ? "plan"
            : context.basePermissionMode !== undefined || context.lastInteractionMode === "plan"
              ? (context.basePermissionMode ?? "default")
              : undefined;
        const canSkipRedundantSpawnModeRequest =
          context.firstTurnSpawnModeAuthoritative &&
          desiredPermissionMode === context.spawnPermissionMode;
        if (desiredPermissionMode !== undefined && !canSkipRedundantSpawnModeRequest) {
          yield* Effect.tryPromise({
            try: () => context.query.setPermissionMode(desiredPermissionMode),
            catch: (cause) => toRequestError(threadId, "turn/setPermissionMode", cause),
          });
        }
        return effectiveInteractionMode;
      });

    const inspectClaudeTurnSelection = (
      context: ClaudeSessionContext,
      selection: ClaudeSelection,
    ) =>
      Effect.gen(function* () {
        const requestedEffort = trimOrNull(selection.options?.effort ?? null);
        const cachedModels = discoveredModelsByKey.get(context.accountDiscoveryKey);
        const cachedSelection = claudeCatalogSelection(
          context.modelCatalog ?? cachedModels,
          selection.model,
        );
        const initialDispatch = claudeDispatchSelection(
          selection,
          cachedSelection.status === "matched" ? cachedSelection.model : undefined,
        );
        const switchingModels = initialDispatch.apiModelId !== context.currentApiModelId;
        const shouldDiscover =
          getEffectiveClaudeCodeEffort(requestedEffort) !== null ||
          selection.options?.thinking !== undefined ||
          selection.options?.fastMode !== undefined ||
          (switchingModels &&
            (requestedEffort !== "ultrathink" || context.session.runtimeMode === "auto"));
        const catalog = yield* readClaudeTurnCatalog(context, shouldDiscover);
        const resolution = claudeCatalogSelection(
          catalog,
          selection.model,
          initialDispatch.apiModelId,
        );
        const nativeModel = resolution.status === "matched" ? resolution.model : undefined;
        const dispatch = claudeDispatchSelection(selection, nativeModel);
        yield* validateClaudeEffort(
          nativeModel,
          selection.model,
          requestedEffort,
          dispatch.capabilities,
          "sendTurn",
        );
        if (
          context.session.runtimeMode === "auto" &&
          dispatch.apiModelId !== context.currentApiModelId
        ) {
          yield* verifyClaudeAutoModelSupport(resolution, selection.model, "sendTurn");
        }
        const acceptsLegacyMax = requestedEffort === "max" && permitsClaudeMaxFallback(nativeModel);
        const validEffort =
          requestedEffort &&
          (hasEffortLevel(dispatch.capabilities, requestedEffort) || acceptsLegacyMax)
            ? requestedEffort
            : null;
        return { ...dispatch, validEffort };
      });

    const sendTurnCore = (
      input: ProviderSendTurnInput,
      compactionTurnId?: TurnId,
      cancelled?: Deferred.Deferred<void>,
    ): ReturnType<ClaudeAdapterShape["sendTurn"]> =>
      Effect.gen(function* () {
        const context = yield* requireSession(input.threadId);
        const isCompaction =
          compactionTurnId !== undefined || isClaudeCompactionCommand(input.input);
        if (isCompaction && (input.attachments?.length ?? 0) > 0) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startClaudeCompaction",
            issue:
              "Native Claude compaction does not accept attachments. Remove them before compacting.",
          });
        }
        let nativeCommandNames: ReadonlySet<string> | undefined;
        if (isCompaction) {
          const commands = yield* Effect.tryPromise({
            try: () => context.query.supportedCommands(),
            // Discovery is read-only and precedes prompt enqueue. A failed
            // lookup proves that this compaction request was never dispatched.
            catch: (cause) =>
              new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "startClaudeCompaction",
                issue: `Could not discover native compaction support: ${toMessage(cause, "Command discovery failed.")}`,
              }),
          }).pipe(
            // SDK initialization can outlive the context-meter deadline. Keep
            // this dispatch wait short; the same runtime can finish initializing
            // before a retry, without holding the ordered delivery source for a minute.
            Effect.raceFirst(
              Deferred.await(context.stoppedSignal).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ProviderAdapterValidationError({
                      provider: PROVIDER,
                      operation: "startClaudeCompaction",
                      issue: "Claude's session changed while preparing compaction. Try again.",
                    }),
                  ),
                ),
              ),
            ),
            Effect.raceFirst(
              Deferred.await(cancelled!).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ProviderAdapterValidationError({
                      provider: PROVIDER,
                      operation: "startClaudeCompaction",
                      issue: "Claude compaction preparation was cancelled. Try again.",
                    }),
                  ),
                ),
              ),
            ),
            Effect.timeoutOption(Duration.seconds(5)),
          );
          if (Option.isNone(commands)) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startClaudeCompaction",
              issue: "Claude command discovery timed out before compaction. Try again.",
            });
          }
          if (!commands.value.some((command) => command.name === "compact")) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startClaudeCompaction",
              issue: "Native context compaction is unavailable in this Claude runtime.",
            });
          }
          nativeCommandNames = new Set(
            commands.value.flatMap((command) => [command.name, ...(command.aliases ?? [])]),
          );
          if (context.stopped || sessions.get(input.threadId) !== context) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startClaudeCompaction",
              issue: "Claude's session changed while preparing compaction. Try again.",
            });
          }
        }
        if (isCompaction && hasActiveClaudeCompactionWork(context)) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startClaudeCompaction",
            issue: "Wait for Claude's active turn and shared tasks to finish before compacting.",
          });
        }
        if (isCompaction && !context.resumeSessionId) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startClaudeCompaction",
            issue: "Claude's native session identity is unavailable for compaction.",
          });
        }
        // A native control operates on the established context. Selection
        // changes belong to the next ordinary prompt, without mutating this
        // compaction's model or waiting on SDK settings controls.
        const modelSelection =
          !isCompaction && input.modelSelection?.provider === "claudeAgent"
            ? input.modelSelection
            : undefined;
        const dispatch = modelSelection
          ? yield* inspectClaudeTurnSelection(context, modelSelection)
          : undefined;
        const selectedCaps = dispatch?.capabilities;
        const apiModelId = dispatch?.apiModelId;
        const requestedAutoCompactWindow = dispatch?.autoCompactWindow;
        const validEffort = dispatch?.validEffort ?? null;
        if (dispatch) {
          yield* validateClaudeLiveAutoCompactWindow(
            dispatch.autoCompactWindow,
            context.currentAutoCompactWindow,
          );
        }
        if (dispatch && (validEffort === "max") !== (context.currentEffort === "max")) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "session/reconfigure",
            issue:
              "Claude's max effort requires an idle session restart with resume before sending.",
          });
        }

        if (context.turnState) {
          // Auto-close a stale synthetic turn (from background agent responses
          // between user prompts) to prevent blocking the user's next turn.
          yield* completeTurn(context, "completed");
        }

        if (hasOnlyCompletedClaudeTasks(context.trackedTasks)) {
          context.trackedTasks.clear();
          yield* updateResumeCursor(context);
        }

        const apiModelChanged =
          apiModelId !== undefined && apiModelId !== context.currentApiModelId;
        if (modelSelection && apiModelId !== undefined) {
          if (apiModelChanged) {
            yield* Effect.tryPromise({
              try: () => context.query.setModel(apiModelId),
              catch: (cause) => toRequestError(input.threadId, "turn/setModel", cause),
            });
          }
          context.currentApiModelId = apiModelId;
          context.rerouteOriginalApiModelId = undefined;
          if (apiModelChanged) {
            context.cacheObservation = claudeCacheForModel(context.cacheObservation, apiModelId);
            context.lastKnownContextWindow =
              resolveClaudeApiModelIdContextWindowMaxTokens(apiModelId);
            context.lastKnownAutoCompactThreshold = requestedAutoCompactWindow;
          }
          yield* updateResumeCursor(context);
        }

        // Re-announce model switches, but do not label a catalog capacity as
        // the effective auto window. Claude settings and runtime tuning own it.
        if (modelSelection && apiModelChanged) {
          context.emittedContextUsageWarnings.delete("near-window");
          context.emittedContextUsageWarnings.delete("large-prompt");

          const configuredWindow = {
            autoCompactWindow: requestedAutoCompactWindow ?? null,
            model: modelSelection.model,
            apiModelId: context.currentApiModelId,
          };
          const configuredStamp = yield* makeEventStamp();
          yield* offerRuntimeEvent(context, {
            type: "session.configured",
            eventId: configuredStamp.eventId,
            provider: PROVIDER,
            createdAt: configuredStamp.createdAt,
            threadId: input.threadId,
            payload: { config: configuredWindow },
            providerRefs: nativeProviderRefs(context),
          });
        }

        // The thinking toggle mirrors the spawn-time `alwaysThinkingEnabled`
        // setting; flipping it live avoids a restart-and-resume replay.
        const requestedThinking = resolveSelectedClaudeThinkingToggle(
          modelSelection?.model,
          modelSelection?.options?.thinking,
          selectedCaps,
        );
        if (modelSelection && requestedThinking !== context.currentAlwaysThinkingEnabled) {
          yield* Effect.tryPromise({
            try: () =>
              context.query.applyFlagSettings({
                alwaysThinkingEnabled: requestedThinking ?? null,
              }),
            catch: (cause) => toRequestError(input.threadId, "turn/applyFlagSettings", cause),
          });
          context.currentAlwaysThinkingEnabled = requestedThinking;
        }

        // Effort, fast mode, and ultracode are Settings keys too, so selection
        // changes apply live instead of forcing a restart-and-resume replay.
        // `max` effort has no Settings equivalent; transitions involving it
        // restart upstream (claudeSelectionRequiresRestart) before this runs.
        if (modelSelection && selectedCaps) {
          context.currentModelCapabilities = selectedCaps;
          const requestedEffort = getEffectiveClaudeCodeEffort(validEffort);
          const requestedUltracode =
            validEffort === "ultracode" && hasEffortLevel(selectedCaps, "xhigh");
          const requestedFastMode =
            modelSelection.options?.fastMode === true && selectedCaps.supportsFastMode;
          const effortChanged =
            requestedEffort !== context.currentEffort &&
            requestedEffort !== "max" &&
            context.currentEffort !== "max";
          const ultracodeChanged = requestedUltracode !== context.currentUltracode;
          const fastModeChanged = requestedFastMode !== context.currentFastMode;
          if (effortChanged || ultracodeChanged || fastModeChanged) {
            yield* Effect.tryPromise({
              try: () =>
                context.query.applyFlagSettings({
                  ...(effortChanged
                    ? { effortLevel: requestedEffort as Exclude<ClaudeApiEffort, "max"> | null }
                    : {}),
                  ...(ultracodeChanged ? { ultracode: requestedUltracode ? true : null } : {}),
                  ...(fastModeChanged ? { fastMode: requestedFastMode ? true : null } : {}),
                }),
              catch: (cause) => toRequestError(input.threadId, "turn/applyFlagSettings", cause),
            });
            if (effortChanged) {
              context.currentEffort = requestedEffort;
            }
            context.currentUltracode = requestedUltracode;
            context.currentFastMode = requestedFastMode;
          }
        }

        const effectiveInteractionMode = isCompaction
          ? (context.lastInteractionMode ?? "default")
          : yield* applyInteractionModePermission(context, input.threadId, input.interactionMode);

        const turnId = compactionTurnId ?? TurnId.makeUnsafe(yield* Random.nextUUIDv4);
        context.processedTokenTurnBaseline = context.processedTokenTotal;
        const turnState: ClaudeTurnState = {
          turnId,
          startedAt: yield* nowIso,
          interactionMode: effectiveInteractionMode,
          ...(isCompaction
            ? {
                explicitCompaction: {
                  nativeSessionId: context.resumeSessionId!,
                  boundaryObserved: false,
                },
              }
            : {}),
          assistantTextBlocks: new Map(),
          reasoningBlocks: new Map(),
          assistantTextBlockOrder: [],
          capturedProposedPlanKeys: new Set(),
          sawFileChange: false,
          nextSyntheticAssistantBlockIndex: -1,
          assistantMessageBlockBase: 0,
        };

        const updatedAt = yield* nowIso;
        // Native events can arrive while local preparation awaits controls or
        // cursor updates. Reserve only after one final synchronous idle check.
        if (
          isCompaction &&
          (context.stopped ||
            sessions.get(input.threadId) !== context ||
            hasActiveClaudeCompactionWork(context))
        ) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startClaudeCompaction",
            issue:
              "Claude's session became active while preparing compaction. Try again when idle.",
          });
        }
        if (isCompaction && cancelled && (yield* Deferred.isDone(cancelled))) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startClaudeCompaction",
            issue: "Claude compaction preparation was cancelled. Try again.",
          });
        }
        context.turnState = turnState;
        context.lastTurnId = turnId;
        context.session = {
          ...context.session,
          status: "running",
          activeTurnId: turnId,
          updatedAt,
        };

        const turnStartedStamp = yield* makeEventStamp();
        const publication = Effect.gen(function* () {
          yield* offerRuntimeEvent(context, {
            type: "turn.started",
            eventId: turnStartedStamp.eventId,
            provider: PROVIDER,
            createdAt: turnStartedStamp.createdAt,
            threadId: context.session.threadId,
            turnId,
            payload: context.currentApiModelId
              ? { model: stripClaudeContextWindowSuffix(context.currentApiModelId) }
              : modelSelection?.model
                ? { model: modelSelection.model }
                : {},
            providerRefs: {},
          });

          if (isCompaction) yield* emitCompactionProgress(context, turnState);

          if (hasUnfinishedClaudeTasks(context.trackedTasks)) {
            yield* emitTrackedTasksUpdated(context, {
              rawPayload: {
                source: "claude.resume-cursor",
                trackedTaskCount: context.trackedTasks.size,
              },
            });
          }
        });
        let compactionPublication: Fiber.Fiber<void> | undefined;
        if (isCompaction) {
          compactionPublication = yield* publication.pipe(Effect.forkIn(adapterScope));
          const published = yield* Fiber.join(compactionPublication).pipe(
            Effect.as(true),
            Effect.raceFirst(Deferred.await(cancelled!).pipe(Effect.as(false))),
            Effect.raceFirst(Deferred.await(context.stoppedSignal).pipe(Effect.as(false))),
            Effect.onInterrupt(() =>
              cancelReservedCompaction(context, turnState, compactionPublication!),
            ),
          );
          if (!published) {
            yield* cancelReservedCompaction(context, turnState, compactionPublication);
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startClaudeCompaction",
              issue: "Claude compaction preparation was cancelled. Try again.",
            });
          }
        } else {
          yield* publication;
        }

        const message = yield* buildUserMessageEffect(input, {
          fileSystem,
          attachmentsDir: serverConfig.attachmentsDir,
          modelCapabilities: context.currentModelCapabilities,
          // Compaction already validated these commands before turn admission.
          nativeCommandNames:
            nativeCommandNames ?? (yield* resolveNativeCommandNames(context, input.input)),
        });

        // The prompt queue is unbounded. Check cancellation and admit native
        // compaction synchronously so cooperative yielding cannot split them.
        const enqueued = isCompaction
          ? yield* Effect.sync(
              () =>
                !Deferred.isDoneUnsafe(cancelled!) &&
                !context.stopped &&
                sessions.get(input.threadId) === context &&
                Queue.offerUnsafe(context.promptQueue, { type: "message", message }),
            )
          : yield* Queue.offer(context.promptQueue, { type: "message", message }).pipe(
              Effect.mapError((cause) => toRequestError(input.threadId, "turn/start", cause)),
            );
        if (isCompaction && !enqueued) {
          yield* cancelReservedCompaction(context, turnState, compactionPublication!);
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startClaudeCompaction",
            issue: "Claude compaction preparation was cancelled. Try again.",
          });
        }

        // The first prompt has been dispatched; the CLI's spawn mode is no longer
        // provably its current mode, so subsequent turns re-send unconditionally.
        context.firstTurnSpawnModeAuthoritative = false;

        return {
          threadId: context.session.threadId,
          turnId,
          ...(context.session.resumeCursor !== undefined
            ? { resumeCursor: context.session.resumeCursor }
            : {}),
        };
      });

    // Reserve dispatch before asynchronous controls so replacement cannot retire
    // a session that has accepted a send but has not installed its turn yet.
    const withPendingDispatch = (
      input: ProviderSendTurnInput,
      dispatch: (cancelled?: Deferred.Deferred<void>) => ReturnType<ClaudeAdapterShape["sendTurn"]>,
      cancellation?: Deferred.Deferred<void>,
    ): ReturnType<ClaudeAdapterShape["sendTurn"]> =>
      Effect.gen(function* () {
        let context = yield* requireSession(input.threadId);
        if (context.pendingCompactionPublication) {
          if (isClaudeCompactionCommand(input.input)) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startClaudeCompaction",
              issue: "Claude's cancelled compaction events are still being published. Try again.",
            });
          }
          yield* awaitCancelledCompactionPublication(context);
          context = yield* requireSession(input.threadId);
        }
        const cancelled = isClaudeCompactionCommand(input.input)
          ? (cancellation ?? (yield* Deferred.make<void>()))
          : undefined;
        if (cancelled && (yield* Deferred.isDone(cancelled))) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startClaudeCompaction",
            issue: "Claude compaction preparation was cancelled. Try again.",
          });
        }
        if (cancelled) context.pendingCompactionPreparations.add(cancelled);
        context.pendingDispatches = (context.pendingDispatches ?? 0) + 1;
        return yield* dispatch(cancelled).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              context.pendingDispatches = (context.pendingDispatches ?? 1) - 1;
              if (cancelled) context.pendingCompactionPreparations.delete(cancelled);
            }),
          ),
        );
      });

    const sendTurn: ClaudeAdapterShape["sendTurn"] = (input, options) =>
      withPendingDispatch(
        input,
        (cancelled) => sendTurnCore(input, undefined, cancelled),
        options?.claudeCompactionCancellation,
      );

    const requiresModelSelectionRestart: NonNullable<
      ClaudeAdapterShape["requiresModelSelectionRestart"]
    > = (threadId, selection) =>
      Effect.gen(function* () {
        if (selection.provider !== PROVIDER) return false;
        const context = yield* requireSession(threadId);
        const dispatch = yield* inspectClaudeTurnSelection(context, selection);
        return (
          dispatch.autoCompactWindow !== context.currentAutoCompactWindow ||
          (dispatch.validEffort === "max") !== (context.currentEffort === "max")
        );
      });

    const startClaudeCompaction: NonNullable<ClaudeAdapterShape["startClaudeCompaction"]> = (
      input,
    ) =>
      withPendingDispatch(
        { threadId: input.threadId, input: "/compact", attachments: [] },
        (cancelled) =>
          sendTurnCore(
            { threadId: input.threadId, input: "/compact", attachments: [] },
            input.turnId,
            cancelled,
          ),
        input.cancellation,
      );

    const cancelClaudeCompactionDiscovery: NonNullable<
      ClaudeAdapterShape["cancelClaudeCompactionDiscovery"]
    > = (threadId) =>
      Effect.gen(function* () {
        const context = sessions.get(threadId);
        if (!context) return;
        for (const cancelled of Array.from(context.pendingCompactionPreparations)) {
          yield* Deferred.succeed(cancelled, undefined);
        }
      });

    // A steer rides the live SDK agent loop: the message is pushed into the
    // session's streaming prompt input and the work continues as the same
    // turn — no interrupt, no new turn boundary. The CLI delivers it when it
    // builds the next API request, so a steer parked behind long-running
    // tools is read only once they return (inherent to the agent loop; the
    // interactive Claude Code CLI behaves the same). Only a real user turn
    // can be steered; with no live turn (or only a synthetic one wrapping
    // background agent output) the message dispatches as a normal turn.
    const steerTurn: ClaudeAdapterShape["steerTurn"] = (input, options) => {
      if (isClaudeCompactionCommand(input.input)) return sendTurn(input, options);
      return withPendingDispatch(input, () =>
        Effect.gen(function* () {
          const context = yield* requireSession(input.threadId);
          const liveTurnState = context.turnState;
          if (liveTurnState === undefined || liveTurnState.synthetic === true) {
            return yield* sendTurn(input);
          }
          const selection = input.modelSelection;
          if (selection?.provider === PROVIDER) {
            // Steering uses the established runtime. Check the spawn-fixed option
            // without reading a new capability catalog while the turn is active.
            const resolution = claudeCatalogSelection(
              context.modelCatalog ?? discoveredModelsByKey.get(context.accountDiscoveryKey),
              selection.model,
            );
            const dispatch = claudeDispatchSelection(
              selection,
              resolution.status === "matched" ? resolution.model : undefined,
            );
            yield* validateClaudeLiveAutoCompactWindow(
              dispatch.autoCompactWindow,
              context.currentAutoCompactWindow,
            );
          }

          // Controls and attachment preparation can outlive this turn. A late
          // steer must not resurrect its state or enter a replacement runtime.
          const originalTurn = () => {
            const current = context.turnState;
            return context.stopped ||
              sessions.get(input.threadId) !== context ||
              current === undefined ||
              current.turnId !== liveTurnState.turnId
              ? undefined
              : current;
          };
          const staleTurnError = () =>
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "turn/steer.stale",
              issue:
                "Claude's original turn ended while your message was preparing. It was not sent.",
            });
          const requireOriginalTurn = Effect.suspend(() => {
            const current = originalTurn();
            return current ? Effect.succeed(current) : Effect.fail(staleTurnError());
          });

          const message = yield* Effect.gen(function* () {
            // Steering across an interaction-mode change (e.g. a plan follow-up
            // that starts implementing) must flip the CLI's permission mode even
            // though no new turn starts.
            const effectiveInteractionMode = yield* applyInteractionModePermission(
              context,
              input.threadId,
              input.interactionMode,
            );
            const modeUpdated = yield* Effect.sync(() => {
              const current = originalTurn();
              if (!current) return false;
              if (effectiveInteractionMode !== current.interactionMode) {
                context.turnState = { ...current, interactionMode: effectiveInteractionMode };
              }
              return true;
            });
            if (!modeUpdated) return yield* staleTurnError();

            return yield* buildUserMessageEffect(input, {
              fileSystem,
              attachmentsDir: serverConfig.attachmentsDir,
              modelCapabilities: context.currentModelCapabilities,
              nativeCommandNames: yield* resolveNativeCommandNames(context, input.input),
            });
          }).pipe(
            // A rejected preparation also belongs to its original turn. Keep
            // the original failure only while that ownership is still current.
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : requireOriginalTurn.pipe(Effect.andThen(Effect.failCause(cause))),
            ),
          );
          // The uuid makes the CLI report when the model reads the steer.
          const commandUuid = yield* Random.nextUUIDv4;
          const steerMessage = { ...message, uuid: commandUuid } as SDKUserMessage;
          // The queue is unbounded. Keep ownership validation and admission in
          // one callback so cooperative yielding cannot admit this steer to T2.
          const admission = yield* Effect.sync(() => {
            if (!originalTurn()) return "stale";
            const pending = context.pendingTurnRetry;
            const waitingSteers =
              pending?.turnId === liveTurnState.turnId
                ? pending.steersWaitingForRefresh
                : undefined;
            if (waitingSteers) {
              waitingSteers.push(steerMessage);
            } else if (
              !Queue.offerUnsafe(context.promptQueue, { type: "message", message: steerMessage })
            ) {
              return "closed";
            }
            context.pendingSteers.set(commandUuid, liveTurnState.turnId);
            return "accepted";
          });
          if (admission === "stale") return yield* staleTurnError();
          if (admission === "closed")
            return yield* toRequestError(
              input.threadId,
              "turn/steer",
              new Error("Claude's prompt queue is closed."),
            );
          // A steer can replace an edge-block backoff immediately. An auth
          // refresh must finish before the CLI reads the queued input.
          yield* cancelPendingTurnRetry(context, liveTurnState.turnId, {
            preserveCredentialRefresh: true,
          });
          // Foreground work already running would hold the steer until it returns.
          if (context.foregroundTasks.size > 0) {
            yield* releaseForegroundWorkForSteer(context);
          }

          const steerText = input.input?.trim();
          if (steerText) {
            const stamp = yield* makeEventStamp();
            yield* offerRuntimeEvent(context, {
              type: "turn.steered",
              eventId: stamp.eventId,
              provider: PROVIDER,
              createdAt: stamp.createdAt,
              threadId: context.session.threadId,
              turnId: liveTurnState.turnId,
              payload: { message: steerText, target: "turn" },
              providerRefs: nativeProviderRefs(context),
            });
          }

          return {
            threadId: context.session.threadId,
            turnId: liveTurnState.turnId,
            ...(context.session.resumeCursor !== undefined
              ? { resumeCursor: context.session.resumeCursor }
              : {}),
          };
        }),
      );
    };

    const interruptTurn: ClaudeAdapterShape["interruptTurn"] = (
      threadId,
      turnId,
      providerThreadId,
    ) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);

        // A subagent provider thread id targets one Task tool spawn: stop that task
        // instead of interrupting the whole turn. Before task_started maps the tool
        // use to a task id there is nothing to stop yet, so queue the request and
        // fire it the moment the mapping lands (backgrounding is not stopping).
        if (providerThreadId !== undefined) {
          // Already settled: nothing to stop, and queueing would leak a stop
          // that could fire on an unrelated future task.
          if (context.settledSubagentToolUseIds.has(providerThreadId)) {
            return;
          }
          const taskId = context.subagentRuns.get(providerThreadId)?.taskId;
          const stopChild =
            taskId === undefined
              ? Effect.sync(() => {
                  context.pendingSubagentStops.add(providerThreadId);
                })
              : Effect.tryPromise({
                  try: () => context.query.stopTask(taskId),
                  catch: (cause) => toRequestError(threadId, "turn/interrupt", cause),
                });
          // Claude subagents share the parent query's MCP transport. Their
          // browser calls are consequently registered under the active parent
          // turn, not the Task tool id. Tombstone and drain that gateway turn
          // while stopping only the requested task; the parent query remains
          // alive, but gateway tools stay closed until its next turn. Revoke
          // the shared bearer before either asynchronous stop can yield so a
          // delayed request cannot inherit authority from the following turn.
          yield* withAgentGatewayTurnCancellation(
            context.gatewaySessionLease,
            context.turnState?.turnId,
            stopChild,
          );
          return;
        }

        // Only a different live turn makes a Stop stale: an old Stop must not
        // abort a newer prompt. With no live turn the requested one already
        // settled here (its terminal event can still be in flight, so the
        // binding still names it), yet the CLI may keep emitting output the
        // adapter holds no turn for. Interrupting is then still the user's
        // intent, and an idle CLI acknowledges it immediately.
        if (
          turnId !== undefined &&
          context.turnState !== undefined &&
          turnId !== context.turnState.turnId
        ) {
          yield* Effect.logWarning("claude.stale_interrupt_ignored", {
            threadId,
            requestedTurnId: turnId,
            activeTurnId: context.turnState.turnId,
          });
          return;
        }
        const activeTurnId = turnId ?? context.turnState?.turnId;
        if (activeTurnId) {
          context.interruptRequestedTurnId = activeTurnId;
        }
        const cancelledTurnRetry =
          activeTurnId !== undefined && (yield* cancelPendingTurnRetry(context, activeTurnId));
        const acknowledged = yield* withAgentGatewayTurnCancellation(
          context.gatewaySessionLease,
          activeTurnId,
          Effect.tryPromise({
            try: () => context.query.interrupt(),
            catch: (cause) => toRequestError(threadId, "turn/interrupt", cause),
          }).pipe(Effect.timeoutOption(CLAUDE_INTERRUPT_TIMEOUT)),
        );
        // Before an in-place retry the CLI is idle and emits no result for
        // this Stop, so the adapter settles the turn itself.
        if (cancelledTurnRetry && context.turnState?.turnId === activeTurnId) {
          yield* completeTurn(
            context,
            "interrupted",
            undefined,
            context.turnState.retriedLegs?.lastResult,
          );
        }
        if (Option.isNone(acknowledged)) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "turn/interrupt",
            detail: `The Claude CLI did not acknowledge the interrupt within ${Duration.toMillis(
              CLAUDE_INTERRUPT_TIMEOUT,
            )}ms.`,
          });
        }
      });

    // Stops one background task by its SDK task id (workflow runs and their member
    // agents included); the SDK answers with a task_notification status "stopped".
    const stopTask: ClaudeAdapterShape["stopTask"] = (threadId, taskId) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        yield* Effect.tryPromise({
          try: () => context.query.stopTask(taskId),
          catch: (cause) => toRequestError(threadId, "task/stop", cause),
        });
      });

    // Moves one in-flight foreground Task call to the background (the CLI's
    // Ctrl+B): the blocking Task tool_result returns immediately, the parent
    // turn continues, and the task settles later via task_notification.
    const backgroundTask: ClaudeAdapterShape["backgroundTask"] = (threadId, toolUseId) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        yield* Effect.tryPromise({
          try: () => context.query.backgroundTasks(toolUseId).then(() => undefined),
          catch: (cause) => toRequestError(threadId, "task/background", cause),
        });
      });

    // Queues a mid-task user message for one running subagent; the PreToolUse
    // hook injects it as additionalContext on the subagent's next tool call.
    const steerSubagent: ClaudeAdapterShape["steerSubagent"] = (
      threadId,
      providerThreadId,
      input,
    ) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        if (!context.subagentRuns.has(providerThreadId)) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "turn/steerSubagent",
            issue: `Subagent '${providerThreadId}' already finished; the message was not delivered.`,
          });
        }
        // The PreToolUse hook channel is text-only: project every attachment
        // (images included) as a disk-path reference the subagent can read
        // with its own tools.
        const attachmentsBlock = buildFileAttachmentsPromptBlock({
          attachments: input.attachments,
          attachmentsDir: serverConfig.attachmentsDir,
          include: "all-files",
          includeImage: () => true,
        });
        const message = [input.input, attachmentsBlock]
          .filter((part): part is string => typeof part === "string" && part.length > 0)
          .join("\n\n");
        const pending = context.pendingSubagentSteers.get(providerThreadId) ?? [];
        pending.push(message);
        context.pendingSubagentSteers.set(providerThreadId, pending);
      });

    const readThread: ClaudeAdapterShape["readThread"] = (threadId) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        return yield* snapshotThread(context);
      });

    const rollbackThread: ClaudeAdapterShape["rollbackThread"] = (threadId, _numTurns) =>
      Effect.fail(
        new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "rollbackThread",
          issue:
            `Claude rollback requires a session restart for thread '${threadId}'. ` +
            "ProviderService owns that restart and retained-transcript bootstrap.",
        }),
      );

    const forkThread: NonNullable<ClaudeAdapterShape["forkThread"]> = (input) =>
      Effect.gen(function* () {
        // Prefer the live session's cursor: the persisted binding may lag the
        // runtime by a turn.
        const liveSource = sessions.get(input.sourceThreadId);
        // Mid-turn `lastAssistantUuid` can point at a tool_use without its
        // result yet, so a fork now would cut the transcript in an incomplete
        // state. Let the retained-transcript fallback handle busy sources. A
        // fork through an earlier turn cuts at that turn's completed boundary.
        if (liveSource?.turnState !== undefined && input.throughTurnId === undefined) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "forkThread",
            issue:
              "The source Claude session has a turn in flight; Synara will rebuild the fork from its retained transcript.",
          });
        }
        // An import that continues with another account copies inside the store
        // holding the original; the caller then moves the copy to its account.
        const importSource = input.requireCompletedSource ? input.importSource : undefined;
        const claudeOptions = importSource
          ? importSource.providerOptions?.claudeAgent
          : input.providerOptions?.claudeAgent;
        const storeInstanceId = importSource
          ? importSource.providerInstanceId
          : input.modelSelection?.instanceId;
        const requiresScopedSessionStore =
          (storeInstanceId !== undefined && storeInstanceId !== "claudeAgent") ||
          claudeOptions?.homePath !== undefined ||
          claudeOptions?.environment !== undefined;
        // An external import reads, copies and re-dates inside the source
        // account's own store. The SDK only reads process.env, so a store other
        // than the server's is reached through a short-lived child process with
        // that account's environment. Ordinary forks keep the refusal below.
        const importSessionStore =
          !liveSource && requiresScopedSessionStore && input.requireCompletedSource
            ? claudeAccountSessionStore(
                yield* resolveClaudeSdkEnv(
                  claudeOptions?.homePath,
                  claudeOptions?.environment,
                  importSource
                    ? importSource.providerInstanceId
                    : (input.providerInstanceId ?? input.modelSelection?.instanceId),
                ),
              )
            : undefined;
        const scopedEnvironment = importSessionStore?.environment;
        if (!liveSource && requiresScopedSessionStore && !importSessionStore) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "forkThread",
            issue:
              "A stopped account-scoped Claude session cannot be forked safely through the default SDK store; Synara will rebuild the fork from its retained transcript.",
          });
        }
        const sourceState = readClaudeResumeState(input.sourceResumeCursor);
        const sourceSessionId = liveSource?.resumeSessionId ?? sourceState?.resume;
        if (!sourceSessionId) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "forkThread",
            issue: "The source Claude session has no resumable native cursor.",
          });
        }
        let upToMessageId = liveSource?.lastAssistantUuid ?? sourceState?.resumeSessionAt;
        if (input.throughTurnId !== undefined) {
          // "Fork from this turn": never fall back to the latest point, which
          // would hand the model turns the forked transcript does not show.
          const boundary = (
            liveSource?.turnBoundaries ??
            sourceState?.turnBoundaries ??
            []
          ).findLast(
            (entry) => entry.turnId === input.throughTurnId && entry.sessionId === sourceSessionId,
          );
          if (!boundary) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "forkThread",
              issue:
                "The source Claude session has no native boundary for the chosen turn; Synara will rebuild the fork from its retained transcript.",
            });
          }
          upToMessageId = boundary.assistantUuid;
        }
        const sourceCwd = liveSource?.session.cwd ?? input.sourceCwd;
        const importCopy =
          input.requireCompletedSource && (scopedEnvironment || !options?.forkNativeSession)
            ? claudeImportCopy({
                stateDir: serverConfig.stateDir,
                threadId: input.threadId,
                sourceConfigDir: importSessionStore?.configDir ?? ambientClaudeConfigDir(),
                sourceSessionId,
                sourceCwd,
                environment: scopedEnvironment ?? process.env,
              })
            : undefined;
        const copyError = (cause: unknown) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/fork",
            detail: toMessage(cause, "Failed to fork the Claude session transcript."),
            cause,
          });
        const recovered = importCopy
          ? yield* Effect.tryPromise({ try: importCopy.recover, catch: copyError }).pipe(
              Effect.uninterruptible,
            )
          : undefined;
        let importedSourceMessages: ReadonlyArray<SessionMessage> | undefined;
        if (input.requireCompletedSource && !recovered) {
          const messages = yield* Effect.tryPromise({
            try: async () => {
              if (scopedEnvironment) {
                return readClaudeSessionMessagesInEnvironment({
                  sessionId: sourceSessionId,
                  dir: sourceCwd,
                  environment: scopedEnvironment,
                });
              }
              const readMessages =
                options?.readNativeSessionMessages ??
                (await loadClaudeAgentSdk()).getSessionMessages;
              return readMessages(sourceSessionId, sourceCwd ? { dir: sourceCwd } : {});
            },
            catch: (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "session/read",
                detail: toMessage(cause, "Failed to read the source Claude transcript."),
                cause,
              }),
          });
          const cutoffIndex =
            input.throughTurnId === undefined
              ? messages.length - 1
              : messages.findIndex((message) => message.uuid === upToMessageId);
          if (input.throughTurnId !== undefined && cutoffIndex < 0) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "forkThread",
              issue:
                "The chosen Claude turn is no longer in the native transcript; Synara will rebuild the fork from its retained transcript.",
            });
          }
          const completedMessages = messages.slice(0, cutoffIndex + 1);
          const lastMessage = completedMessages.at(-1);
          const message = lastMessage?.message;
          const stopReason =
            message && typeof message === "object" && "stop_reason" in message
              ? message.stop_reason
              : undefined;
          const content =
            message && typeof message === "object" && "content" in message
              ? message.content
              : undefined;
          const legacyTextOnly =
            stopReason === undefined &&
            ((typeof content === "string" && content.trim().length > 0) ||
              (Array.isArray(content) &&
                content.length > 0 &&
                content.every((block) => block?.type === "text")));
          const hasPendingToolUse =
            Array.isArray(content) && content.some((block) => block?.type === "tool_use");
          // Missing legacy metadata is different from an explicit unfinished
          // stream (null) or tool-use boundary. Token exhaustion is terminal too.
          if (
            lastMessage?.type !== "assistant" ||
            hasPendingToolUse ||
            (!legacyTextOnly &&
              stopReason !== "end_turn" &&
              stopReason !== "stop_sequence" &&
              stopReason !== "max_tokens")
          ) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "forkThread",
              issue:
                "Wait for the source Claude conversation to finish its turn before importing it.",
            });
          }
          // Freeze the boundary before the SDK copies the file: new messages
          // appended concurrently by Claude must not enter the imported copy.
          upToMessageId = lastMessage.uuid;
          importedSourceMessages = completedMessages;
        }
        const forked =
          recovered ??
          (yield* importCopy && upToMessageId && importedSourceMessages
            ? Effect.tryPromise({
                try: () => importCopy.prepare(upToMessageId!, importedSourceMessages!),
                catch: copyError,
              }).pipe(Effect.uninterruptible)
            : Effect.tryPromise({
                try: () =>
                  forkNativeSession(sourceSessionId, {
                    ...(sourceCwd ? { dir: sourceCwd } : {}),
                    ...(upToMessageId ? { upToMessageId } : {}),
                  }),
                catch: copyError,
              }));
        // The SDK fork remaps every message uuid, so the source's resume pin
        // (`resumeSessionAt`) and tracked tasks must not carry into the fork.
        // A live context restarts `turns` at [] on resume, so its length can
        // undercount the cumulative persisted total — keep the larger of the two.
        const resumeCursor = {
          threadId: input.threadId,
          resume: forked.sessionId,
          turnCount: Math.max(liveSource?.turns.length ?? 0, sourceState?.turnCount ?? 0),
          processedTokenTotal: 0,
          tokenAccountingVersion: 1,
        };
        return { threadId: input.threadId, resumeCursor };
      });

    const respondToRequest: ClaudeAdapterShape["respondToRequest"] = (
      threadId,
      requestId,
      decision,
    ) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        const pending = context.pendingApprovals.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "item/requestApproval/decision",
            detail: `Unknown pending approval request: ${requestId}`,
          });
        }

        const settledDecision = yield* settlePendingApproval(context, requestId, pending, decision);
        if (settledDecision !== decision) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "item/requestApproval/decision",
            detail: `Approval request ${requestId} was already resolved as ${settledDecision}.`,
          });
        }
      });

    const respondToUserInput: ClaudeAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      Effect.gen(function* () {
        const context = yield* requireSession(threadId);
        const pending = context.pendingUserInputs.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "item/tool/respondToUserInput",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }

        const submittedResult: PendingUserInputResult = {
          answers,
          cancelled: false,
        };
        const settledResult = yield* settlePendingUserInput(
          context,
          requestId,
          pending,
          submittedResult,
        );
        if (settledResult !== submittedResult) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "item/tool/respondToUserInput",
            detail: `User-input request ${requestId} was already resolved.`,
          });
        }
      });

    const stopSession: ClaudeAdapterShape["stopSession"] = (threadId) =>
      withSessionLifecycleLock(
        threadId,
        Effect.gen(function* () {
          const failedOwner = failedStartupProcessOwners.get(threadId);
          if (failedOwner) yield* teardownFailedStartupProcess(threadId, failedOwner);
          const context = sessions.get(threadId);
          if (!context) {
            return;
          }
          yield* stopSessionInternal(context, {
            emitExitEvent: true,
          });
        }),
      );

    const listSessions: ClaudeAdapterShape["listSessions"] = () =>
      Effect.sync(() => Array.from(sessions.values(), ({ session }) => ({ ...session })));

    const hasSession: ClaudeAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const context = sessions.get(threadId);
        return context !== undefined && !context.stopped;
      });

    // Native discovery caches — avoid spawning a process per query.
    let commandsCache: {
      result: ProviderListCommandsResult;
      key: string;
      enableArtifacts: boolean;
    } | null = null;
    // Keyed by everything the spawned process depends on, so a lookup never joins
    // (and then caches) a discovery started for another instance, workspace, or
    // Artifact opt-in.
    const pendingCommandDiscoveries = new Map<string, Promise<ProviderListCommandsResult>>();
    let commandDiscoveryTail: Promise<unknown> = Promise.resolve();

    async function discoverViaTemporaryProcess<T>(
      cwd: string,
      env: NodeJS.ProcessEnv,
      binaryPath: string,
      discover: (queryRuntime: ClaudeQueryRuntime) => Promise<T>,
    ): Promise<T> {
      // Never spawn another discovery process until every previously unproven
      // process tree has been reaped successfully.
      await Effect.runPromise(teardownFailedDiscoveryProcesses());

      // Spawn a lightweight Claude Code process for native discovery. SDK
      // capability methods await an initialization promise that only resolves
      // when the async generator is iterated (driving the subprocess handshake).
      const processOwner: ClaudeProcessOwner = {};
      let tempQuery: ClaudeQueryRuntime | undefined;

      try {
        // Query construction itself may invoke the spawn callback before
        // throwing, so it belongs inside the same ownership boundary.
        tempQuery = await createQuery({
          prompt: neverResolvingUserMessageStream(),
          options: {
            cwd,
            pathToClaudeCodeExecutable: claudeExecutable(binaryPath),
            settingSources: [...CLAUDE_SETTING_SOURCES],
            permissionMode: "plan" as PermissionMode,
            persistSession: false,
            env,
            spawnClaudeCodeProcess: bindClaudeProcessOwner(processOwner, false),
          },
        });
        const queryRuntime = tempQuery;

        // Drive the iterator so the subprocess completes its init handshake.
        // This runs in the background; close() in the finally block stops it.
        void (async () => {
          for await (const message of queryRuntime) {
            void message;
            /* consume until closed */
          }
        })().catch(() => undefined);

        return await discover(queryRuntime);
      } finally {
        try {
          tempQuery?.close();
        } finally {
          await Effect.runPromise(teardownDiscoveryProcess(processOwner));
        }
      }
    }

    const discoverCommandsViaTemporaryProcess = (
      cwd: string,
      env: NodeJS.ProcessEnv,
      binaryPath: string,
      artifactsEnabled: boolean,
    ): Promise<ProviderListCommandsResult> =>
      discoverViaTemporaryProcess(cwd, env, binaryPath, (queryRuntime) =>
        queryRuntime
          .supportedCommands()
          .then((commands) =>
            mapSupportedCommands(
              commands,
              resolveClaudeArtifactsState({ artifactsEnabled, commands }),
            ),
          ),
      );

    const discoverModelsViaTemporaryProcess = (
      cwd: string,
      env: NodeJS.ProcessEnv,
      binaryPath: string,
      discoveryKey: string,
    ): Promise<ProviderListModelsResult> =>
      discoverViaTemporaryProcess(cwd, env, binaryPath, async (queryRuntime) => {
        const models = await queryRuntime.supportedModels();
        discoveredModelsByKey.set(discoveryKey, models);
        return { models: models.map(mapClaudeModelInfo), source: "sdk", cached: false };
      });

    const listCommands: NonNullable<ClaudeAdapterShape["listCommands"]> = (
      input: ProviderListCommandsInput,
    ) =>
      Effect.gen(function* () {
        const enableArtifacts = input.enableArtifacts === true;
        const discoveryKey = claudeDiscoveryKey(input);
        // 1. Try an active session first (cheapest path).
        // A thread's own session is the truth for that thread. Without one, only
        // borrow a session spawned with the same Artifact opt-in a new session
        // would get, or its command list would misreport `/design` and `/slides`.
        // The thread's own session only answers for the same account; its cwd may
        // legitimately differ from the discovery request's.
        const ownContext = input.threadId
          ? sessions.get(ThreadId.makeUnsafe(input.threadId))
          : undefined;
        const accountDiscoveryKey = claudeDiscoveryKey({ ...input, includeCwd: false });
        const context =
          ownContext &&
          !ownContext.stopped &&
          ownContext.accountDiscoveryKey === accountDiscoveryKey
            ? ownContext
            : input.threadId
              ? undefined
              : [...sessions.values()].find(
                  (s) =>
                    !s.stopped &&
                    s.commandDiscoveryKey === discoveryKey &&
                    s.artifactsEnabled === enableArtifacts,
                );

        if (context && !context.stopped) {
          const commands = yield* Effect.tryPromise({
            try: () => context.query.supportedCommands(),
            catch: (cause) => toRequestError(context.session.threadId, "listCommands", cause),
          });
          const result = mapSupportedCommands(
            commands,
            resolveClaudeArtifactsState({
              artifactsEnabled: context.artifactsEnabled,
              commands,
              initToolNames: context.initToolNames,
            }),
          );
          // Cache under the flag this process was spawned with, not the current
          // setting, so a pre-toggle session cannot poison fresh discovery.
          commandsCache = { result, key: discoveryKey, enableArtifacts: context.artifactsEnabled };
          return result;
        }

        // 2. Return from cache if valid and not force-reloading.
        if (
          commandsCache &&
          commandsCache.key === discoveryKey &&
          commandsCache.enableArtifacts === enableArtifacts &&
          !input.forceReload
        ) {
          return { ...commandsCache.result, cached: true } satisfies ProviderListCommandsResult;
        }

        // 3. Spawn a temporary process for discovery (deduplicating concurrent requests).
        const claudeSdkEnv = yield* resolveClaudeSdkEnv(
          input.homePath,
          input.environment,
          input.instanceId,
        );
        const binaryPath = claudeExecutable(input.binaryPath);
        const pendingKey = JSON.stringify([discoveryKey, enableArtifacts]);
        let discoveryPromise = pendingCommandDiscoveries.get(pendingKey);
        if (!discoveryPromise) {
          // Distinct lookups queue behind each other: still one temporary Claude
          // process at a time, as when every caller shared a single promise.
          const previous = commandDiscoveryTail;
          const started = previous
            .catch(() => undefined)
            .then(() =>
              discoverCommandsViaTemporaryProcess(
                input.cwd,
                withClaudeArtifactOptIn(claudeSdkEnv, enableArtifacts),
                binaryPath,
                enableArtifacts,
              ),
            );
          discoveryPromise = started;
          commandDiscoveryTail = started;
          pendingCommandDiscoveries.set(pendingKey, started);
          const forget = () => {
            if (pendingCommandDiscoveries.get(pendingKey) === started) {
              pendingCommandDiscoveries.delete(pendingKey);
            }
          };
          void started.then(forget, forget);
        }
        const pendingDiscovery = discoveryPromise;

        const result = yield* Effect.tryPromise({
          try: () => pendingDiscovery,
          catch: (cause) =>
            new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId: ThreadId.makeUnsafe("discovery"),
              detail: toMessage(cause, "Failed to discover Claude commands."),
              cause,
            }),
        });

        commandsCache = { result, key: discoveryKey, enableArtifacts };
        return result;
      });

    const listSkills: NonNullable<ClaudeAdapterShape["listSkills"]> = (
      _input: ProviderListSkillsInput,
    ) =>
      Effect.succeed({
        skills: [],
        source: "unsupported",
        cached: false,
      } satisfies ProviderListSkillsResult);

    const stopAll: ClaudeAdapterShape["stopAll"] = () =>
      settleConcurrentTeardowns(
        [
          settleConcurrentTeardowns([...sessions.values()], (context) =>
            stopSessionInternal(context, { emitExitEvent: true }),
          ),
          settleConcurrentTeardowns([...failedStartupProcessOwners], ([threadId, owner]) =>
            teardownFailedStartupProcess(threadId, owner),
          ),
          teardownFailedDiscoveryProcesses(),
          discardWarmLaunch(),
          settleConcurrentTeardowns([...retiringWarmProcesses], proveRetiringWarmProcess),
        ],
        (teardown) => teardown,
      );

    yield* Effect.addFinalizer(() =>
      settleConcurrentTeardowns(
        [
          settleConcurrentTeardowns([...sessions.values()], (context) =>
            stopSessionInternal(context, { emitExitEvent: false }),
          ),
          settleConcurrentTeardowns([...failedStartupProcessOwners], ([threadId, owner]) =>
            teardownFailedStartupProcess(threadId, owner),
          ),
          teardownFailedDiscoveryProcesses(),
          discardWarmLaunch(),
          settleConcurrentTeardowns([...retiringWarmProcesses], proveRetiringWarmProcess),
        ],
        (teardown) => teardown,
      ).pipe(Effect.ignore, Effect.andThen(Queue.shutdown(runtimeEventQueue))),
    );

    const composerCapabilities: ProviderComposerCapabilities = {
      provider: PROVIDER,
      supportsSkillMentions: false,
      supportsSkillDiscovery: false,
      supportsNativeSlashCommandDiscovery: true,
      supportsPluginMentions: false,
      supportsPluginDiscovery: false,
      supportsRuntimeModelList: true,
      supportsThreadCompaction: false,
      supportsThreadImport: true,
    };

    const getComposerCapabilities: NonNullable<
      ClaudeAdapterShape["getComposerCapabilities"]
    > = () => Effect.succeed(composerCapabilities);

    const listModels: NonNullable<ClaudeAdapterShape["listModels"]> = (input) =>
      Effect.gen(function* () {
        // ProviderDiscoveryService owns caching and single-flight. The SDK's
        // supportedModels() returns initialization metadata, so an existing
        // session cannot discover models added by a CLI update.
        const claudeSdkEnv = yield* resolveClaudeSdkEnv(
          input.homePath,
          input.environment,
          input.instanceId,
        );
        return yield* Effect.tryPromise({
          try: () =>
            discoverModelsViaTemporaryProcess(
              input.cwd ?? serverConfig.cwd,
              claudeSdkEnv,
              claudeExecutable(input.binaryPath),
              claudeDiscoveryKey({ ...input, includeCwd: false }),
            ),
          catch: (cause) =>
            new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId: CLAUDE_DISCOVERY_THREAD_ID,
              detail: toMessage(cause, "Failed to discover Claude models."),
              cause,
            }),
        });
      });

    const listAgents: NonNullable<ClaudeAdapterShape["listAgents"]> = (input) =>
      Effect.sync(() => {
        const discoveryKey = claudeDiscoveryKey({ ...input, includeCwd: false });
        const cachedAgents = cachedAgentsByKey.get(discoveryKey);
        if (cachedAgents) {
          return { ...cachedAgents, cached: true };
        }
        for (const [, context] of sessions) {
          if (!context.stopped && context.query && context.accountDiscoveryKey === discoveryKey) {
            context.query
              .supportedAgents()
              .then((agents) => {
                cachedAgentsByKey.set(discoveryKey, {
                  agents: agents.map((a) => ({
                    name: a.name,
                    displayName: a.name,
                    ...(a.description ? { description: a.description } : {}),
                    ...(a.model ? { model: a.model } : {}),
                  })),
                  source: "sdk",
                  cached: false,
                });
              })
              .catch(() => {});
            break;
          }
        }
        return { agents: [], source: "pending", cached: false };
      });

    const didResumeSession: NonNullable<ClaudeAdapterShape["didResumeSession"]> = (
      input,
      session,
    ) => {
      const requestedSessionId = readClaudeResumeState(input.resumeCursor)?.resume;
      return (
        requestedSessionId !== undefined &&
        readClaudeResumeState(session.resumeCursor)?.resume === requestedSessionId
      );
    };

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        conversationRollback: "restart-session",
        supportsSkillMentions: false,
        supportsSkillDiscovery: false,
        supportsNativeSlashCommandDiscovery: true,
        supportsPluginMentions: false,
        supportsPluginDiscovery: false,
        supportsRuntimeModelList: true,
        supportsTurnSteering: true,
        supportsLiveTurnDiffPatch: false,
        supportsForkThroughTurn: true,
      },
      startSession,
      prewarmSession,
      releasePrewarmedSession,
      didResumeSession,
      prepareSessionReplacement,
      getClaudeCacheObservation,
      requiresModelSelectionRestart,
      startClaudeCompaction,
      cancelClaudeCompactionDiscovery,
      sendTurn,
      steerTurn,
      interruptTurn,
      stopTask,
      backgroundTask,
      steerSubagent,
      readThread,
      rollbackThread,
      forkThread,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions,
      hasSession,
      stopAll,
      getComposerCapabilities,
      listCommands,
      listSkills,
      listModels,
      listAgents,
      streamEvents: Stream.fromQueue(runtimeEventQueue),
      // makeEventStamp mints a fresh local UUID; this queue has no replay.
      runtimeEventDelivery: "fresh-ids-once",
    } satisfies ClaudeAdapterShape;
  });
}

export const ClaudeAdapterLive = Layer.effect(ClaudeAdapter, makeClaudeAdapter());

export function makeClaudeAdapterLive(options?: ClaudeAdapterLiveOptions) {
  return Layer.effect(ClaudeAdapter, makeClaudeAdapter(options));
}
