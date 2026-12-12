import {
  classifyCodexStderr,
  CODEX_STDERR_NATIVE_EVENT_TYPE,
  normalizeCodexUserVisibleErrorMessage,
} from "@synara/shared/codexStderr";
import {
  type ComputerPermission,
  type ComputerBuildSignature,
  COMPUTER_CONTROL_DENIED_ACTIVITY_KIND,
  COMPUTER_SETUP_REQUIRED_ACTIVITY_KIND,
  INLINE_VISUAL_ACTIVITY_KIND,
  CANVAS_TURN_ACTIVITY_KIND,
  InlineVisualActivityPayload,
  SECRET_REQUESTED_ACTIVITY_KIND,
  SECRET_RESOLVED_ACTIVITY_KIND,
  type SecretRequestStatus,
  isToolLifecycleItemType,
  type ModelSelection,
  STUDIO_OUTPUTS_ACTIVITY_KIND,
  type OrchestrationLatestTurnState,
  type OrchestrationThreadActivity,
  type ProviderKind,
  type ToolLifecycleItemType,
  type TurnId,
  type UserInputQuestion,
} from "@synara/contracts";
import { Option, Schema } from "effect";
import {
  decodeSubagentAgentStates,
  extractSubagentIdentityHints,
  decodeSubagentReceiverAgents,
  decodeSubagentReceiverThreadIds,
} from "@synara/shared/subagents";
import {
  approvalRequestKindFromRequestType,
  pendingRequestInstanceKey,
  type ApprovalRequestKind,
} from "@synara/shared/threadSummary";
import {
  stripTrailingToolExitCode,
  summarizeToolRawOutput,
} from "@synara/shared/toolOutputSummary";
import { pluralize, stripTerminalControlSequences } from "@synara/shared/text";
import { i18n, t } from "~/i18n";
import { suppressCoordinatorCheckinMessages } from "@synara/shared/coordinatorCheckin";
import {
  MATE_REPORT_ACTIVITY_KIND,
  MATE_REPORT_MESSAGE_PREFIX,
  MATE_RULE_ALLOWED_ACTIVITY_KIND,
  MateCardOutcome,
} from "@synara/contracts";
import { PROVIDER_DELIVERY_BLOCK_SUMMARY } from "@synara/shared/providerDeliveryBlock";
import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";
import {
  deriveReadableToolTitle,
  deriveSynaraMcpToolTitle,
  extractMcpServerName,
  humanizeMcpToolPair,
  isCodeModeToolName,
  isGenericToolTitle,
  normalizeCompactToolLabel,
  normalizeToolTextForComparison,
  parseMcpToolPair,
  type SynaraMcpToolStatus,
} from "./lib/toolCallLabel";
import { toolArgumentSummaryToolName } from "./lib/toolArgumentSummary";
import { computerToolName, describeComputerToolCall } from "./lib/computerToolPresentation";
import {
  deriveWorkLogToolDetails,
  mergeWorkLogToolDetails,
  type WorkLogToolDetails,
} from "./lib/toolCallDetails";
import {
  FAST_MODE_STATE_ACTIVITY_KIND,
  fastModeNoticeFromActivity,
  type FastModeNotice,
} from "./lib/fastModeState";
import { stripProposedPlanBlocksFromText } from "./proposedPlan";
import { INLINE_VISUALS_ON } from "./betaFeatures";

import type { ChatMessage, ProposedPlan } from "./types";

const isMatesReportMessageId = (id: string) => id.startsWith(MATE_REPORT_MESSAGE_PREFIX);
export type WorkLogRequestKind = ApprovalRequestKind;

// Mirrors CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND in
// apps/server/src/orchestration/commandInvariants.ts, which the web app cannot
// import.
const CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND = "checkpoint.revert.failed";
const EARLIER_DELIVERY_UNKNOWN = "Previous message delivery is uncertain";
const EARLIER_MESSAGES_UNSENT = "Previous messages were not sent";
export const PROVIDER_CONTEXT_LIFECYCLE_ACTIVITY_KIND = "provider.context.changed";
const SESSION_CONTEXT_RECAP_PREVIEW_MAX_CHARS = 600;
// Cached titles remain English source data for command classification.
const sourceTranslate: typeof t = (message, values) => t(message, { ...values, lng: "en" });
// Mirror the same-thread Hand off activities in ProviderCommandReactor.ts.
export const PROVIDER_HANDOFF_ACTIVITY_KIND = "provider.handoff";
export const PROVIDER_HANDOFF_FAILED_ACTIVITY_KIND = "provider.handoff.failed";
export const PROVIDER_HANDOFF_BACKGROUND_TASKS_REASON = "background-tasks";

export interface ProviderHandoffInfo {
  status: "completed" | "failed";
  sourceProvider: ProviderKind;
  sourceModel: string;
  targetProvider: ProviderKind;
  targetModel: string;
  /** Full selections (effort, fast mode); rebuilt from provider + model when absent. */
  sourceModelSelection: ModelSelection;
  targetModelSelection: ModelSelection;
  /** Prior-transcript context the target receives with its first turn. */
  contextText: string | null;
  /** Why the target could not start; only set on failure. */
  failureDetail: string | null;
  /** The failure was the source's live background tasks, which the user may stop. */
  blockedByBackgroundTasks?: boolean;
  /** Set when that side requested fast mode but its session was not serving it. */
  sourceFastModeNotice?: FastModeNotice | null;
  targetFastModeNotice?: FastModeNotice | null;
}

export type ProviderContextLifecycleReason =
  | "conversation-rebuilt"
  | "fork-from-earlier-turn"
  | "fresh-session"
  | "interrupt-escalation"
  | "native-history-unavailable"
  | "native-resume-failed";

export interface ProviderContextLifecycleInfo {
  provider: ProviderKind;
  nativeHistory: "available" | "unavailable";
  restartReason: ProviderContextLifecycleReason;
  sessionRestarted: boolean;
  recapInjected: boolean;
  recapCharacters: number;
  recapPreview: string | null;
  recapPreviewTruncated: boolean;
}

export interface WorkLogComputerSetupRequired {
  /**
   * The grants the OS is withholding, so the card can name them. Empty when the
   * backend refused without naming one — the card then says what it can.
   */
  missing: readonly ComputerPermission[];
  /**
   * How the running build is signed, when the backend could say. Only an
   * `adhoc` build gets the stale-grant explanation, because only there can
   * System Settings show the switch on while the grant does not apply.
   */
  buildSignature?: ComputerBuildSignature;
  /**
   * The app macOS files this Synara's grants against, when a desktop shell told
   * the server which flavor it is. The card's `tccutil` advice names it, and
   * absent means that advice is withheld rather than guessed — a guessed
   * identifier resets a different Synara's grants.
   */
  bundleId?: string;
}

export interface WorkLogSecretRequest {
  requestId: string;
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  /** Unset while the agent waits for an answer. */
  status?: SecretRequestStatus;
}

/** One tool that a Code Mode `execute` call ran inside its script. */
export interface WorkLogNestedToolCall {
  tool: string;
  status?: string;
  input?: Record<string, unknown>;
}

export interface WorkLogEntry {
  id: string;
  createdAt: string;
  /**
   * Provider runtime sequence, used to break equal-time ties in the timeline.
   * Absent for server-created rows: their orchestration event sequence is a
   * different counter, so they order by `createdAt` instead.
   */
  sequence?: number;
  turnId?: TurnId | null;
  label: string;
  detail?: string;
  command?: string;
  rawCommand?: string;
  preview?: string;
  changedFiles?: ReadonlyArray<string>;
  tone: "thinking" | "tool" | "info" | "error";
  toolTitle?: string;
  /** Localized inferred heading; source toolTitle stays unchanged. */
  displayToolTitle?: string;
  toolName?: string;
  /** MCP server that served the call; picks the row's icon (connector, brand). */
  mcpServer?: string;
  /**
   * Tools a Code Mode `execute` script called. OpenCode reports only the outer
   * `execute` call; the real MCP tools live in its provider metadata, so the
   * transcript names them instead of repeating "execute".
   */
  nestedToolCalls?: ReadonlyArray<WorkLogNestedToolCall>;
  toolCallId?: string;
  toolStatus?: SynaraMcpToolStatus;
  /** A cancelled call the user declined (it never ran), as opposed to one stopped mid-run. */
  toolDeclined?: true;
  liveActivity?: WorkLogLiveActivity;
  toolDetails?: WorkLogToolDetails;
  itemType?: ToolLifecycleItemType;
  requestKind?: WorkLogRequestKind;
  grantedCommandApproval?: true;
  subagents?: ReadonlyArray<WorkLogSubagent>;
  subagentAction?: WorkLogSubagentAction;
  // Set on the one entry a turn's subagents fold into: the transcript renders
  // it as the subagent card (see SubagentRunCard.logic.ts).
  subagentRun?: WorkLogSubagentRun;
  automation?: WorkLogAutomation;
  connectorProposalId?: string;
  /** An agent's private secret request card; the value itself never reaches the client log. */
  secretRequest?: WorkLogSecretRequest;
  synaraThreadCreation?: WorkLogSynaraThreadCreation;
  // A canvas the turn's agent wrote to; the transcript shows one card per work.
  canvasTurn?: WorkLogCanvasTurn;
  // Deterministic coordinator-monitor rows (worker settled / stuck /
  // batch roll-up) render as compact centered pills in the coordinator
  // conversation, each carrying a link into the reported thread.
  synaraWorkerNotice?: WorkLogSynaraWorkerNotice;
  // Mates (Beta) cards a mate's thread carries: delegations, choice cards, reports, and the
  // "From <mate>" label a mate leaves in a chat it wrote to (see components/mates/).
  matesNotice?: WorkLogMatesNotice;
  // The command a SynMate approval rule approved without asking (its `mate-rule.allowed` line).
  ruleAllowedCommand?: string;
  // The provider's checklist snapshot, rendered as an inline card of its steps.
  taskList?: ReadonlyArray<TaskListTaskSnapshot>;
  // Completion notices and Monitor updates both anchor the response they woke.
  monitorNotification?: {
    taskId: string;
    name: string;
    output: string;
    outcome: "updated" | "completed" | "failed" | "stopped";
    // Arrived while its turn was already working: an update inside that
    // response, not a wake-up that starts a new one.
    midTurn?: true;
  };
  backgroundTaskCompletion?: WorkLogBackgroundTaskCompletion;
  // One background task for its whole life: the row sits where the agent
  // launched it and its status updates in place (running, finished, failed,
  // stopped) instead of adding a row per lifecycle event.
  backgroundTask?: WorkLogBackgroundTask;
  // A subagent's own progress, reported to the thread that launched it. It is
  // that subagent's current step, never the launcher's reasoning.
  subagentProgress?: WorkLogSubagentProgress;
  // Computer-control denial rows render as an actionable card (enable control
  // and retry) instead of a plain error line; carry just what that card needs.
  computerControlDenied?: WorkLogComputerControlDenied;
  computerSetupRequired?: WorkLogComputerSetupRequired;
  providerContextLifecycle?: ProviderContextLifecycleInfo;
  providerHandoff?: ProviderHandoffInfo;
  /** Durable terminal feedback; session readiness never clears a failed turn. */
  turnFailure?: {
    cause: string;
    message: string;
    errorCode?: string;
    provider?: string;
    // The provider refused the turn for quota: a pause until the limit resets, not a fault.
    usageLimit?: boolean;
  };
  // An answered agent question, paired with the answers the user submitted. It
  // renders as a question/answer exchange that stays visible outside the
  // collapsed turn instead of as two bare "User input" log lines.
  userInputExchange?: ReadonlyArray<WorkLogUserInputExchangeItem>;
  // A visual the agent published with `synara_show_visual`. Like an answered
  // question, it renders as its own row that stays visible outside the
  // collapsed turn; the document is fetched by id when the row mounts.
  inlineVisual?: InlineVisualActivityPayload;
  // Source activity kind, kept so the timeline can pick a kind-specific icon
  // (e.g. user-input.requested -> question glyph) instead of the generic
  // tone fallback. Same rationale as `toolName` below.
  activityKind?: OrchestrationThreadActivity["kind"];
  // Codex sends reasoning as its own item between tool calls in one work run.
  codexReasoning?: true;
  // Provider-native event type carried through the activity payload (e.g.
  // "background_tasks_changed") so the timeline can pick a specific icon.
  nativeEventType?: string;
}

export interface WorkLogUserInputExchangeItem {
  id: string;
  header: string;
  question: string;
  options: ReadonlyArray<string>;
  answer: string | null;
}

export type WorkLogLiveActivityState =
  | "starting"
  | "thinking"
  | "running_tool"
  | "waiting"
  | "streaming"
  | "completed"
  | "failed"
  | "cancelled";

export interface WorkLogLiveActivity {
  state: WorkLogLiveActivityState;
  label: string;
  startedAt?: string;
  lastActivityAt: string;
  detail?: string;
  progress?: number;
  elapsedSeconds?: number;
}

// Created-automation rows render as a dedicated card (icon + name + cadence + Open)
// instead of a plain tool-call line, so carry just the fields that card needs.
export interface WorkLogAutomation {
  id: string;
  name: string;
  cadenceLabel: string;
  proposalState?: "pending" | "accepted" | "dismissed";
}

export interface WorkLogComputerControlDenied {
  toolName: string | null;
}

export interface WorkLogSynaraCreatedThread {
  threadId: string;
  title: string;
  provider: ProviderKind;
  model: string;
  environment: "local" | "worktree";
  status: string;
}

export interface WorkLogCanvasTurn {
  workId: string;
  workTitle: string;
  pageId: string;
  turnId: string | null;
}

export interface WorkLogSynaraThreadCreation {
  operationId: string;
  requestedCount: number;
  createdCount: number;
  threads: ReadonlyArray<WorkLogSynaraCreatedThread>;
  /** Paired computer that owns the threads; absent when they live on this one. */
  environmentId?: string;
  hostName?: string;
}

export interface WorkLogSynaraWorkerNoticeThread {
  threadId: string;
  title: string;
  outcome: string | null;
  result: string | null;
  pr: string | null;
  /** Owning group project — the needs-you actions resolve against it. */
  projectId: string | null;
}

export interface WorkLogBackgroundTaskCompletion {
  taskId: string;
  taskType: string | null;
  description: string | null;
  // How the task ended; absent on completions derived before outcomes existed.
  outcome?: WorkLogBackgroundTaskOutcome;
}

export type WorkLogBackgroundTaskOutcome = "finished" | "failed" | "stopped";

export interface WorkLogBackgroundTask {
  taskId: string;
  taskType: string | null;
  description: string | null;
  // The command that runs in the background, from the launching tool call.
  command: string | null;
  status: "running" | WorkLogBackgroundTaskOutcome;
  startedAt: string;
  completedAt: string | null;
  // Exact task.completed activity that can wake a later response. A preceding
  // task.updated can settle the row earlier without changing this identity.
  completionActivityId?: string;
  exitCode: number | null;
}

export interface WorkLogSubagentProgress {
  /** The spawning tool call id: the subagent's provider thread id. */
  toolUseId: string;
  /** First progress activity in this invocation, stable across parent turns. */
  invocationId?: string;
  title: string | null;
  /** The subagent's final state, once it ended. */
  outcome?: "completed" | "failed" | "stopped";
}

/** A `mates.*` activity; the payload is decoded where it renders. */
export interface WorkLogMatesNotice {
  readonly kind: string;
  readonly payload: unknown;
  /** For `mates.card`: the answer its `mates.card.resolved` activity recorded. */
  readonly resolution?: MatesCardAnswer;
}

/** A card's answer, and what it did when it did more than record itself (a merge). */
export interface MatesCardAnswer {
  readonly optionId: string;
  readonly label: string;
  readonly outcome?: MateCardOutcome;
}

const decodeCardOutcome = Schema.decodeUnknownOption(MateCardOutcome);

/**
 * Folds each `mates.card.resolved` activity into the card it answers, so a card renders
 * answered (also after a reload) and the resolution itself takes no row.
 */
function foldMatesCardResolutions<T extends { matesNotice?: WorkLogMatesNotice }>(
  entries: T[],
): T[] {
  const resolutions = new Map<string, MatesCardAnswer>();
  for (const entry of entries) {
    const notice = entry.matesNotice;
    if (notice?.kind !== "mates.card.resolved") continue;
    const payload = asRecord(notice.payload);
    const cardId = asTrimmedString(payload?.cardId);
    const optionId = asTrimmedString(payload?.optionId);
    if (cardId && optionId) {
      const outcome = Option.getOrUndefined(decodeCardOutcome(payload?.outcome));
      resolutions.set(cardId, {
        optionId,
        label: asTrimmedString(payload?.label) ?? optionId,
        ...(outcome ? { outcome } : {}),
      });
    }
  }
  if (resolutions.size === 0) {
    return entries.filter((entry) => entry.matesNotice?.kind !== "mates.card.resolved");
  }
  return entries.flatMap((entry) => {
    const notice = entry.matesNotice;
    if (notice?.kind === "mates.card.resolved") return [];
    if (notice?.kind !== "mates.card") return [entry];
    const cardId = asTrimmedString(asRecord(notice.payload)?.id);
    const resolution = cardId ? resolutions.get(cardId) : undefined;
    return [resolution ? { ...entry, matesNotice: { ...notice, resolution } } : entry];
  });
}

export interface WorkLogSynaraWorkerNotice {
  kind: "settled" | "stuck" | "needs-you" | "rollup";
  marker: string | null;
  phrase: string | null;
  threads: ReadonlyArray<WorkLogSynaraWorkerNoticeThread>;
  /** Synara-native action ids on a needs-you card (retry / stop / open). */
  actions?: ReadonlyArray<"retry" | "stop" | "open">;
}

export interface WorkLogSubagent {
  threadId: string;
  providerThreadId?: string | undefined;
  resolvedThreadId?: string | undefined;
  agentId?: string | undefined;
  nickname?: string | undefined;
  role?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  background?: boolean | undefined;
  prompt?: string | undefined;
  rawStatus?: string | undefined;
  latestUpdate?: string | undefined;
  title?: string | undefined;
  statusLabel?: string | undefined;
  isActive?: boolean | undefined;
}

/** What the parent's own log says about one subagent of a folded run. */
export interface WorkLogSubagentRunMember {
  /** The subagent's key in `subagents` (its provider thread id). */
  key: string;
  /** When the launching call first named this subagent. */
  launchedAt: string;
  /** The latest step the subagent reported to its launcher. */
  latestStep: string | null;
  /** Final state from the subagent's task completion, once it ended. */
  outcome: "completed" | "failed" | "stopped" | null;
  /** The launching call's own error, when the launch itself failed. */
  failure: string | null;
  /** When a later collab call first reported it finished (Codex "settled"). */
  settledAt: string | null;
  /** A later launch of the same child bounds evidence for this invocation. */
  nextLaunchedAt?: string;
}

export interface WorkLogSubagentRun {
  // Adjacent transcript calls retain their identities for jump and visibility tracking.
  entryIds?: ReadonlyArray<string>;
  members: ReadonlyArray<WorkLogSubagentRunMember>;
}

export interface WorkLogSubagentAction {
  tool: string;
  status: string;
  summaryText: string;
  model?: string | undefined;
  prompt?: string | undefined;
}

interface DerivedWorkLogEntry extends WorkLogEntry {
  activityKind: OrchestrationThreadActivity["kind"];
  collapseKey?: string;
  collapseCommand?: string;
  toolName?: string;
  runtimeWarningRepeatCount?: number;
  runtimeWarningMessage?: string;
  suppressStandaloneCommandStart?: boolean;
  taskListHasTasks?: boolean;
  // Presentation recipes stay source-only in the per-activity cache.
  labelTranslation?: { message: string; values?: Record<string, unknown> } | undefined;
  taskListProgress?: { completed: number; total: number };
  subagentActionCount?: number;
  toolTitlePresentation?: ((translate: typeof t) => string) | undefined;
}

export function isFileChangeWorkLogEntry(
  workEntry: Pick<WorkLogEntry, "itemType" | "requestKind">,
): boolean {
  return workEntry.requestKind === "file-change" || workEntry.itemType === "file_change";
}

// Composer live chrome should count actual edit work, not bare file-change approvals.
export function isProviderFileEditWorkLogEntry(
  workEntry: Pick<WorkLogEntry, "changedFiles" | "itemType" | "requestKind">,
): boolean {
  if (workEntry.itemType === "file_change") {
    return true;
  }
  return workEntry.requestKind === "file-change" && (workEntry.changedFiles?.length ?? 0) > 0;
}

export type TimelineEntry =
  | {
      id: string;
      kind: "message";
      createdAt: string;
      message: ChatMessage;
    }
  | {
      // One slice of a streamed assistant message that had tool calls inside
      // its text span; positioned at the slice's own start time so reasoning
      // interleaves with the tool rows instead of one block above them.
      id: string;
      kind: "message-segment";
      createdAt: string;
      sequence: number;
      message: ChatMessage;
      segmentIndex: number;
    }
  | {
      id: string;
      kind: "proposed-plan";
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      id: string;
      kind: "work";
      createdAt: string;
      sequence?: number;
      entry: WorkLogEntry;
    };

const orderedActivitiesCache = new WeakMap<
  ReadonlyArray<OrchestrationThreadActivity>,
  ReadonlyArray<OrchestrationThreadActivity>
>();

function isActivityOrderStable(activities: ReadonlyArray<OrchestrationThreadActivity>): boolean {
  for (let index = 1; index < activities.length; index += 1) {
    if (compareActivitiesByOrder(activities[index - 1]!, activities[index]!) > 0) {
      return false;
    }
  }
  return true;
}

// Thread activity arrays are immutable store values and most call sites need the
// same order; cache it so chat startup does not sort the same array repeatedly.
export function orderedActivities(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<OrchestrationThreadActivity> {
  const cached = orderedActivitiesCache.get(activities);
  if (cached) {
    return cached;
  }

  const ordered = isActivityOrderStable(activities)
    ? activities
    : activities.toSorted(compareActivitiesByOrder);
  orderedActivitiesCache.set(activities, ordered);
  return ordered;
}

// Routed subagent work (Claude's agent fan-out) belongs to the transcript's
// subagent card and to the child threads themselves, never to plain tool rows.
// The check runs on derived entries rather than raw activities
// because providers stream the tool call first and attach receiver metadata on a
// later lifecycle update that merges into the same entry. Generic OpenCode task
// calls carry no receiver metadata and keep their ordinary chat row.
export function isRoutedSubagentWorkEntry(
  entry: Pick<WorkLogEntry, "itemType" | "subagents" | "subagentAction">,
) {
  if (entry.itemType !== "collab_agent_tool_call") {
    return false;
  }
  if ((entry.subagents?.length ?? 0) > 0) {
    return true;
  }
  // Waiting on, closing, or hearing back from subagents only changes their
  // state, which the card and the child threads already show. Codex sends
  // these without receiver ids, so without this they read as bare "Wait" rows.
  return isSubagentStateOnlyWorkEntry(entry);
}

// A collab call that only reports on subagents already launched (wait, close,
// settled). It may update their state but never launches one.
export function isSubagentStateOnlyWorkEntry(entry: Pick<WorkLogEntry, "subagentAction">): boolean {
  const tool = normalizeCollabIdentifier(entry.subagentAction?.tool ?? null);
  return tool !== null && SUBAGENT_STATE_ONLY_COLLAB_TOOLS.has(tool);
}

const SUBAGENT_STATE_ONLY_COLLAB_TOOLS: ReadonlySet<string> = new Set([
  "wait",
  "waitagent",
  "close",
  "closeagent",
  "subagentsettled",
]);

// Returns the same array when nothing is routed so memoized consumers keep their
// reference identity on the common (no subagents) path.
export function omitRoutedSubagentWorkEntries<Entry extends WorkLogEntry>(
  entries: ReadonlyArray<Entry>,
): ReadonlyArray<Entry> {
  const kept = entries.filter((entry) => !isRoutedSubagentWorkEntry(entry));
  return kept.length === entries.length ? entries : kept;
}

/** A skipped Hub baseline can leave the Git checkpoint intact or inapplicable. */
export function isMissingCheckpointBaselineActivity(
  activity: OrchestrationThreadActivity,
): boolean {
  if (activity.kind !== "checkpoint.baseline.skipped") return false;
  const checkpoint = asRecord(activity.payload)?.checkpointBaseline;
  return checkpoint !== "captured" && checkpoint !== "not-applicable";
}

// Pi unsupported-UI notices are log-only now; hide the rows old hosts stored.
// Extension notifications themselves (mode changes, saved settings) stay visible.
const PI_UNSUPPORTED_UI_WARNING = /^Pi extension UI API '[^']+' is not supported in Synara yet\.$/;
function isLogOnlyPiWarning(activity: OrchestrationThreadActivity): boolean {
  if (activity.kind !== "runtime.warning") return false;
  return PI_UNSUPPORTED_UI_WARNING.test(asTrimmedString(asRecord(activity.payload)?.message) ?? "");
}

interface CachedWorkLogDerivation {
  readonly latestTurnId: TurnId | undefined;
  readonly visibleTurnIds: ReadonlySet<TurnId | string> | undefined;
  readonly activeTurnId: TurnId | null | undefined;
  readonly activeTurnStartedAt: string | null | undefined;
  readonly latestTurnState: OrchestrationLatestTurnState | null | undefined;
  readonly latestTurnCompletedAt: string | null | undefined;
  readonly translate: typeof t;
  readonly keepMissingCheckpointNotices: boolean | undefined;
  readonly result: WorkLogEntry[];
}

// Keyed weakly by the store's activity array: a thread keeps its derivation
// while its detail stays in the store, and evicting the detail frees both.
const workLogDerivationCache = new WeakMap<
  ReadonlyArray<OrchestrationThreadActivity>,
  CachedWorkLogDerivation
>();

function stringSetsEqual(
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function deriveWorkLogEntries(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
  options: {
    visibleTurnIds?: ReadonlySet<TurnId | string>;
    activeTurnId?: TurnId | null;
    activeTurnStartedAt?: string | null;
    latestTurnState?: OrchestrationLatestTurnState | null;
    latestTurnCompletedAt?: string | null;
    translate?: typeof t;
    keepMissingCheckpointNotices?: boolean;
  } = {},
): WorkLogEntry[] {
  const translate = options.translate ?? t;
  const visibleTurnIds = options.visibleTurnIds;
  const cached = workLogDerivationCache.get(activities);
  if (
    cached &&
    cached.latestTurnId === latestTurnId &&
    cached.activeTurnId === options.activeTurnId &&
    cached.activeTurnStartedAt === options.activeTurnStartedAt &&
    cached.latestTurnState === options.latestTurnState &&
    cached.latestTurnCompletedAt === options.latestTurnCompletedAt &&
    cached.translate === translate &&
    cached.keepMissingCheckpointNotices === options.keepMissingCheckpointNotices &&
    stringSetsEqual(cached.visibleTurnIds, visibleTurnIds)
  ) {
    return cached.result;
  }
  const ordered = orderedActivities(activities);
  const mappedEntries = ordered
    .filter((activity) => !isLogOnlyPiWarning(activity))
    // App-server startup and stderr belong to diagnostics, including saved turns.
    .filter((activity) => {
      if (activity.kind !== "runtime.warning") return true;
      const payload = asRecord(activity.payload);
      const message = asTrimmedString(payload?.message);
      if (payload?.nativeEventType === CODEX_STDERR_NATIVE_EVENT_TYPE) return false;
      const startup = asRecord(payload?.data);
      const server = asTrimmedString(startup?.name);
      if (
        startup?.status === "failed" &&
        server &&
        message?.startsWith(`MCP server "${server}" failed to start`)
      ) {
        return false;
      }
      if (
        activity.tone === "error" ||
        payload?.willRetry === true ||
        asRecord(payload?.data)?.willRetry === true ||
        payload?.nativeEventType === "monitor_event" ||
        payload?.nativeEventType === "background_tasks_changed"
      )
        return true;
      if (!message) return true;
      const diagnostic = classifyCodexStderr(message);
      return diagnostic?.kind === "notice" && !diagnostic.mcpSubscriptionError;
    })
    .filter((activity) => !isLogOnlyClaudeWarning(activity))
    .filter((activity) => !isTurnFailureActivity(activity))
    .filter((activity) => shouldKeepActivityForWorkLog(activity, latestTurnId, visibleTurnIds))
    .filter(
      (activity) =>
        activity.kind !== "task.started" &&
        activity.kind !== "task.updated" &&
        activity.kind !== "task.completed",
    )
    .filter((activity) => !isQuietTurnLifecycleActivity(activity))
    .filter((activity) => !isQuietApprovalResolutionActivity(activity))
    .filter((activity) => activity.kind !== "account.rate-limits.updated")
    // Environment replaces quota history and missing-checkpoint notices when available.
    .filter(
      (activity) =>
        (options.keepMissingCheckpointNotices || !isMissingCheckpointBaselineActivity(activity)) &&
        !(
          activity.kind === "account.rate-limited" &&
          asRecord(activity.payload)?.status === "allowed_warning"
        ),
    )
    .filter(
      (activity) =>
        activity.kind !== "context-window.updated" && activity.kind !== "context-window.configured",
    )
    .filter((activity) => activity.kind !== FAST_MODE_STATE_ACTIVITY_KIND)
    // A resolution only updates its request's card (applied below).
    .filter((activity) => activity.kind !== SECRET_RESOLVED_ACTIVITY_KIND)
    .filter((activity) => activity.summary !== "Checkpoint captured")
    // Server-side Studio output attribution is environment-panel data, not transcript work.
    .filter((activity) => activity.kind !== STUDIO_OUTPUTS_ACTIVITY_KIND)
    .filter((activity) => !isPlanBoundaryToolActivity(activity))
    .map(toDerivedWorkLogEntry);
  const entries = foldMatesCardResolutions(mappedEntries)
    // A visual activity is only its row: drop it when the row cannot render
    // (feature off on Stable, or a payload that does not decode).
    .filter(
      (entry) =>
        entry.activityKind !== INLINE_VISUAL_ACTIVITY_KIND || entry.inlineVisual !== undefined,
    );
  const userInputExchangeEntries = withUserInputExchanges(entries, ordered);
  // Strip the derivation-only helpers that exist solely on DerivedWorkLogEntry.
  // `toolName` and `activityKind` are intentionally kept: they are public
  // WorkLogEntry fields that the timeline relies on to pick the right icon (e.g.
  // file-read tools like Claude's `Read` -> search icon, GitHub MCP rows ->
  // GitHub icon, user-input rows -> question / submit glyphs). Stripping
  // `toolName` here previously made those icon checks dead code, leaving the
  // generic wrench.
  const grantedApprovals = grantedCommandApprovalActivityIds(ordered, options.activeTurnId);
  const declinedToolCalls = declinedApprovalToolCallKeys(ordered);
  const derived = reconcileSettledLiveActivities(
    collapseDerivedWorkLogEntries(userInputExchangeEntries),
    ordered,
    latestTurnId,
    options,
  )
    .filter((entry) => !isUninformativeCommandStartEntry(entry))
    .map((entry) => {
      const workEntry = toPublicWorkLogEntry(entry, translate);
      const linkedEntry = grantedApprovals?.has(entry.id)
        ? { ...workEntry, grantedCommandApproval: true as const }
        : workEntry;
      return declinedToolCalls
        ? withDeclinedApprovalOutcome(linkedEntry, declinedToolCalls)
        : linkedEntry;
    });
  const handoffFastModeNotices = deriveHandoffFastModeNotices(ordered, translate);
  if (handoffFastModeNotices.size > 0) {
    for (const [index, entry] of derived.entries()) {
      const notices = handoffFastModeNotices.get(entry.id);
      if (!entry.providerHandoff || !notices) continue;
      // Copy rather than mutate: the handoff info is shared with the per-activity cache.
      derived[index] = { ...entry, providerHandoff: { ...entry.providerHandoff, ...notices } };
    }
  }
  const secretStatuses = deriveSecretRequestStatuses(ordered);
  if (secretStatuses.size > 0) {
    for (const [index, entry] of derived.entries()) {
      const status = entry.secretRequest && secretStatuses.get(entry.secretRequest.requestId);
      if (!status) continue;
      // Copy rather than mutate: the entry is shared with the per-activity cache.
      derived[index] = { ...entry, secretRequest: { ...entry.secretRequest!, status } };
    }
  }
  const midTurnNotificationIds = deriveMidTurnNotificationIds(ordered);
  if (midTurnNotificationIds.size > 0) {
    for (const [index, entry] of derived.entries()) {
      if (!entry.monitorNotification || !midTurnNotificationIds.has(entry.id)) continue;
      // Copy rather than mutate: the entry is shared with the per-activity cache.
      derived[index] = {
        ...entry,
        monitorNotification: { ...entry.monitorNotification, midTurn: true },
      };
    }
  }
  const completions = deriveBackgroundTaskCompletionEntries(
    ordered,
    latestTurnId,
    visibleTurnIds,
    midTurnNotificationIds,
    translate,
  );
  const result = [
    ...withBackgroundTaskRows(withSubagentProgressOutcomes(derived, ordered), ordered, translate),
    ...completions,
    ...deriveTurnFailureEntries(ordered, translate),
  ];
  workLogDerivationCache.set(activities, {
    latestTurnId,
    visibleTurnIds,
    activeTurnId: options.activeTurnId,
    activeTurnStartedAt: options.activeTurnStartedAt,
    latestTurnState: options.latestTurnState,
    latestTurnCompletedAt: options.latestTurnCompletedAt,
    translate,
    keepMissingCheckpointNotices: options.keepMissingCheckpointNotices,
    result,
  });
  return result;
}

const SECRET_REQUEST_STATUSES: ReadonlySet<string> = new Set<SecretRequestStatus>([
  "saved",
  "declined",
  "cancelled",
  "timed_out",
]);

function deriveSecretRequestStatuses(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): Map<string, SecretRequestStatus> {
  const statuses = new Map<string, SecretRequestStatus>();
  for (const activity of activities) {
    if (activity.kind !== SECRET_RESOLVED_ACTIVITY_KIND) continue;
    const payload = asRecord(activity.payload);
    const requestId = asTrimmedString(payload?.requestId);
    const status = payload?.status;
    if (requestId && typeof status === "string" && SECRET_REQUEST_STATUSES.has(status)) {
      statuses.set(requestId, status as SecretRequestStatus);
    }
  }
  return statuses;
}

interface BackgroundTaskState extends WorkLogBackgroundTask {
  toolUseId: string | null;
  // The "Moved to background" notice that first announced the task.
  noticeActivityId: string | null;
}

function backgroundTaskOutcome(status: unknown): WorkLogBackgroundTaskOutcome | null {
  switch (typeof status === "string" ? status.trim().toLowerCase() : null) {
    case "completed":
      return "finished";
    case "failed":
    case "error":
      return "failed";
    case "stopped":
    case "killed":
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return null;
  }
}

function parseBackgroundTaskExitCode(detail: string | null): number | null {
  const match = detail ? /exit code (\d+)/i.exec(detail) : null;
  return match ? Number.parseInt(match[1]!, 10) : null;
}

// Folds a thread's task lifecycle into one state per background task: the
// "Moved to background" notice (or a user's move to background) makes a task
// a background task, task.started links it to the call that launched it, and
// task.updated/task.completed settle it. Subagents (`local_agent`) keep their
// own rows, so they are left out.
function deriveBackgroundTaskStates(ordered: ReadonlyArray<OrchestrationThreadActivity>): {
  tasks: Map<string, BackgroundTaskState>;
  // Notices that first announced a subagent: those keep their own row.
  noticesAnnouncingSubagents: Set<string>;
} {
  const tasks = new Map<string, BackgroundTaskState>();
  const noticesAnnouncingSubagents = new Set<string>();
  const seenTaskIds = new Set<string>();
  // Sparse background updates reuse the description from their launch event.
  const started = new Map<
    string,
    {
      toolUseId: string | null;
      taskType: string | null;
      description: string | null;
      startedAt: string;
    }
  >();
  const admit = (
    taskId: string,
    activity: OrchestrationThreadActivity,
    info: { taskType: string | null; description: string | null; noticeActivityId: string | null },
  ) => {
    const launch = started.get(taskId);
    const taskType = info.taskType ?? launch?.taskType ?? null;
    if (taskType === "monitor") return;
    if (taskType === "local_agent") {
      // An untyped update can precede both the start and the first notice.
      // Once identified, the subagent keeps its own row and first notice.
      const provisional = tasks.get(taskId);
      if (provisional) {
        tasks.delete(taskId);
        seenTaskIds.delete(taskId);
      }
      const noticeActivityId = provisional?.noticeActivityId ?? info.noticeActivityId;
      if (noticeActivityId && !seenTaskIds.has(taskId)) {
        noticesAnnouncingSubagents.add(noticeActivityId);
        seenTaskIds.add(taskId);
      }
      return;
    }
    if (seenTaskIds.has(taskId)) return;
    seenTaskIds.add(taskId);
    tasks.set(taskId, {
      taskId,
      taskType,
      description: info.description ?? launch?.description ?? null,
      command: null,
      status: "running",
      startedAt: launch?.startedAt ?? activity.createdAt,
      completedAt: null,
      exitCode: null,
      toolUseId: launch?.toolUseId ?? null,
      noticeActivityId: info.noticeActivityId,
    });
  };
  for (const activity of ordered) {
    const payload = asRecord(activity.payload);
    if (
      activity.kind === "runtime.warning" &&
      payload?.nativeEventType === "background_tasks_changed"
    ) {
      const announced = asRecord(payload.data)?.tasks;
      if (!Array.isArray(announced)) continue;
      for (const task of announced) {
        const record = asRecord(task);
        const taskId = asTrimmedString(record?.task_id);
        if (!taskId) continue;
        admit(taskId, activity, {
          taskType: asTrimmedString(record?.task_type),
          description: asTrimmedString(record?.description),
          noticeActivityId: activity.id,
        });
      }
      continue;
    }
    const taskId = asTrimmedString(payload?.taskId);
    if (!taskId) continue;
    if (activity.kind === "task.started") {
      const launch = {
        toolUseId: asTrimmedString(payload?.toolUseId),
        taskType: asTrimmedString(payload?.taskType),
        description: asTrimmedString(payload?.detail),
        startedAt: activity.createdAt,
      };
      started.set(taskId, launch);
      const task = tasks.get(taskId);
      if (task) {
        if (launch.taskType === "local_agent") {
          admit(taskId, activity, {
            taskType: launch.taskType,
            description: null,
            noticeActivityId: null,
          });
          continue;
        }
        task.toolUseId ??= launch.toolUseId;
        task.description ??= asTrimmedString(payload?.detail);
      }
      continue;
    }
    if (activity.kind === "task.updated" && payload?.isBackgrounded === true) {
      admit(taskId, activity, {
        taskType: asTrimmedString(payload?.taskType),
        description: asTrimmedString(payload?.detail),
        noticeActivityId: null,
      });
    }
    const task = tasks.get(taskId);
    const reconcilesStop = payload?.reconcilesStop === true && task?.status === "stopped";
    const outcome = backgroundTaskOutcome(payload?.status);
    if (task && reconcilesStop && outcome && task.status !== outcome) {
      delete task.completionActivityId;
    }
    if (
      task &&
      activity.kind === "task.completed" &&
      outcome &&
      (task.status === "running" || task.status === outcome || reconcilesStop)
    ) {
      task.completionActivityId ??= activity.id;
    }
    if (!task || (task.status !== "running" && !reconcilesStop)) continue;
    // Only explicit native replay evidence can reopen a provisional local stop.
    if (reconcilesStop && activity.kind === "task.updated" && payload?.status === "running") {
      task.status = "running";
      task.completedAt = null;
      delete task.completionActivityId;
      task.exitCode = null;
      continue;
    }
    if (activity.kind === "task.updated" || activity.kind === "task.completed") {
      if (!outcome) continue;
      const detail = asTrimmedString(payload?.detail);
      task.status = outcome;
      task.completedAt = activity.createdAt;
      task.exitCode = parseBackgroundTaskExitCode(detail);
    }
  }
  return { tasks, noticesAnnouncingSubagents };
}

// Cheap pre-check: only a "Moved to background" notice or a backgrounded task
// update can make a task a background task.
function hasBackgroundTaskActivity(ordered: ReadonlyArray<OrchestrationThreadActivity>): boolean {
  return ordered.some(
    (activity) =>
      (activity.kind === "runtime.warning" &&
        asRecord(activity.payload)?.nativeEventType === "background_tasks_changed") ||
      (activity.kind === "task.updated" && asRecord(activity.payload)?.isBackgrounded === true),
  );
}

// Every background task of the thread, oldest first, with the command its
// launching call ran. The Environment panel summary and the right-dock list
// read this, so they need no transcript rows.
export function deriveThreadBackgroundTasks(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): WorkLogBackgroundTask[] {
  const ordered = orderedActivities(activities);
  if (!hasBackgroundTaskActivity(ordered)) {
    return [];
  }
  const { tasks } = deriveBackgroundTaskStates(ordered);
  const launchToolUseIds = new Set<string>();
  for (const task of tasks.values()) {
    if (task.toolUseId) launchToolUseIds.add(task.toolUseId);
  }
  // The launching call's lifecycle updates repeat its input; the last one that
  // names a command wins, as it does when the transcript merges them.
  const commandByToolUseId = new Map<string, string>();
  if (launchToolUseIds.size > 0) {
    for (const activity of ordered) {
      const payload = asRecord(activity.payload);
      const toolCallId = extractToolCallId(payload);
      if (!toolCallId || !launchToolUseIds.has(toolCallId)) continue;
      const { command, rawCommand } = extractToolCommand(payload);
      const launchCommand = rawCommand ?? command;
      if (launchCommand) commandByToolUseId.set(toolCallId, launchCommand);
    }
  }
  // The rest copy is the task's own new object, so it takes the command in place.
  return [...tasks.values()].map(({ toolUseId, noticeActivityId: _noticeActivityId, ...task }) => {
    task.command = (toolUseId ? commandByToolUseId.get(toolUseId) : undefined) ?? null;
    return task;
  });
}

// One row per background task, in place of the call that launched it (or of
// its "Moved to background" notice when that call is not visible). The row's
// status follows the task, so the transcript never stacks a launch notice,
// a launching command and a completion line for the same work.
function withBackgroundTaskRows<Entry extends WorkLogEntry>(
  entries: ReadonlyArray<Entry>,
  ordered: ReadonlyArray<OrchestrationThreadActivity>,
  translate: typeof t,
): ReadonlyArray<WorkLogEntry> {
  if (!hasBackgroundTaskActivity(ordered)) {
    return entries;
  }
  const { tasks, noticesAnnouncingSubagents } = deriveBackgroundTaskStates(ordered);
  if (tasks.size === 0) {
    return entries;
  }
  const launchEntryByToolUseId = new Map<string, Entry>();
  for (const entry of entries) {
    if (entry.toolCallId) launchEntryByToolUseId.set(entry.toolCallId, entry);
  }
  const taskByToolUseId = new Map<string, BackgroundTaskState>();
  const tasksByNoticeId = new Map<string, BackgroundTaskState[]>();
  for (const task of tasks.values()) {
    const launchEntry = task.toolUseId ? launchEntryByToolUseId.get(task.toolUseId) : undefined;
    if (launchEntry && task.toolUseId) {
      task.command = launchEntry.rawCommand ?? launchEntry.command ?? null;
      taskByToolUseId.set(task.toolUseId, task);
    } else if (task.noticeActivityId) {
      const noticeTasks = tasksByNoticeId.get(task.noticeActivityId) ?? [];
      noticeTasks.push(task);
      tasksByNoticeId.set(task.noticeActivityId, noticeTasks);
    }
  }
  const rowFor = (task: BackgroundTaskState, anchor: WorkLogEntry, id: string): WorkLogEntry => {
    const { toolUseId: _toolUseId, noticeActivityId: _noticeActivityId, ...backgroundTask } = task;
    return {
      id,
      createdAt: anchor.createdAt,
      ...(anchor.sequence !== undefined ? { sequence: anchor.sequence } : {}),
      ...(anchor.turnId ? { turnId: anchor.turnId } : {}),
      label: translate("chat:backgroundTask"),
      tone: "tool",
      ...(anchor.activityKind ? { activityKind: anchor.activityKind } : {}),
      backgroundTask,
    };
  };
  const rows: WorkLogEntry[] = [];
  for (const entry of entries) {
    const launchedTask = entry.toolCallId ? taskByToolUseId.get(entry.toolCallId) : undefined;
    if (launchedTask) {
      rows.push(rowFor(launchedTask, entry, entry.id));
      continue;
    }
    if (entry.nativeEventType === "background_tasks_changed") {
      for (const task of tasksByNoticeId.get(entry.id) ?? []) {
        rows.push(rowFor(task, entry, `${entry.id}:${task.taskId}`));
      }
      // The notice only stays for work this model does not cover (subagents).
      if (noticesAnnouncingSubagents.has(entry.id)) {
        rows.push(entry);
      }
      continue;
    }
    rows.push(entry);
  }
  return rows;
}

function subagentOutcomeFromStatus(
  status: string | null | undefined,
): "completed" | "failed" | "stopped" | undefined {
  switch (status?.trim().toLowerCase()) {
    case "completed":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "stopped":
    case "interrupted":
    case "cancelled":
    case "killed":
      return "stopped";
    default:
      return undefined;
  }
}

// Claude warnings older hosts stored that the adapter now only logs: unmodelled
// SDK kinds, the cache-ingestion diagnostic, and the first API retries, which
// Claude Code also lets pass unseen. History follows the live policy.
function isLogOnlyClaudeWarning(activity: OrchestrationThreadActivity): boolean {
  if (activity.kind !== "runtime.warning" || activity.tone === "error") return false;
  const payload = asRecord(activity.payload);
  const message = asTrimmedString(payload?.message) ?? "";
  if (message.startsWith("Unhandled Claude ")) {
    return !/^Unhandled Claude system message subtype '(mirror_error|instruction_size_warning|session_writes_lost|file_attachments_missing)'\.$/.test(
      message,
    );
  }
  if (message.startsWith("Claude reported ") && message.includes("outside cache in one request")) {
    return true;
  }
  const detail = asRecord(payload?.data) ?? asRecord(payload?.detail);
  if (detail?.subtype !== "api_retry" || detail.type !== "system") return false;
  const attempt = typeof detail.attempt === "number" ? detail.attempt : 0;
  const maxRetries = typeof detail.max_retries === "number" ? detail.max_retries : 0;
  return detail.error !== "rate_limit" && attempt < Math.min(3, maxRetries);
}

export interface SubagentTaskEnd {
  outcome: "completed" | "failed" | "stopped";
  endedAt: string;
  /** The same provider task's previous, already settled invocation. */
  previous?: SubagentTaskEnd;
}

/**
 * When and how each subagent task ended, keyed by its launching tool call id,
 * from the parent's task completions. A background subagent's own thread ends
 * its first turn at launch, so this is the only reliable end it has. An end
 * that names only its task (an older session stop) resolves through the task's
 * start while that task is still open.
 */
export function deriveSubagentTaskEnds(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyMap<string, SubagentTaskEnd> {
  const ends = new Map<string, SubagentTaskEnd>();
  const resumed = new Set<string>();
  const openToolUseIdByTaskId = new Map<string, string>();
  for (const activity of activities) {
    const payload = asRecord(activity.payload);
    const taskId = asTrimmedString(payload?.taskId);
    const ownToolUseId = asTrimmedString(payload?.toolUseId);
    if (activity.kind === "task.started" && taskId) {
      if (ownToolUseId) openToolUseIdByTaskId.set(taskId, ownToolUseId);
      else openToolUseIdByTaskId.delete(taskId);
    }
    if (activity.kind === "task.started" && ownToolUseId && ends.has(ownToolUseId)) {
      resumed.add(ownToolUseId);
    }
    if (
      activity.kind === "task.updated" &&
      payload?.reconcilesStop === true &&
      payload.status === "running" &&
      ownToolUseId
    ) {
      const stopped = ends.get(ownToolUseId);
      if (stopped?.outcome === "stopped") {
        // Explicit native replay retracts only the provisional stop, retaining
        // earlier invocations and the correlation for its eventual completion.
        if (stopped.previous) ends.set(ownToolUseId, stopped.previous);
        else ends.delete(ownToolUseId);
        resumed.add(ownToolUseId);
        if (taskId) openToolUseIdByTaskId.set(taskId, ownToolUseId);
      }
    }
    if (activity.kind !== "task.completed") continue;
    const toolUseId = ownToolUseId ?? (taskId ? openToolUseIdByTaskId.get(taskId) : undefined);
    if (taskId) openToolUseIdByTaskId.delete(taskId);
    const outcome = subagentOutcomeFromStatus(asTrimmedString(payload?.status));
    if (toolUseId && outcome) {
      const previous = resumed.has(toolUseId) ? ends.get(toolUseId) : ends.get(toolUseId)?.previous;
      ends.set(toolUseId, {
        outcome,
        endedAt: activity.createdAt,
        ...(previous ? { previous } : {}),
      });
      resumed.delete(toolUseId);
    }
  }
  return ends;
}

// Keep terminal outcomes within one invocation. A resumed task reuses its tool
// id, but a task.started after settlement opens a new scope. Background progress
// can span parent turns without starting a new invocation.
function withSubagentProgressOutcomes<Entry extends WorkLogEntry>(
  entries: ReadonlyArray<Entry>,
  ordered: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<Entry> {
  if (!entries.some((entry) => entry.subagentProgress !== undefined)) {
    return entries;
  }
  type Invocation = { id?: string; outcome?: WorkLogSubagentProgress["outcome"] };
  const invocationByToolUseId = new Map<string, Invocation>();
  const invocationByProgressId = new Map<string, Invocation>();
  const currentInvocation = (toolUseId: string): Invocation => {
    let invocation = invocationByToolUseId.get(toolUseId);
    if (!invocation) {
      invocation = {};
      invocationByToolUseId.set(toolUseId, invocation);
    }
    return invocation;
  };
  for (const activity of ordered) {
    const payload = asRecord(activity.payload);
    if (activity.kind === "task.started") {
      const toolUseId = asTrimmedString(payload?.toolUseId);
      if (toolUseId && invocationByToolUseId.get(toolUseId)?.outcome !== undefined) {
        // Older progress retains its settled invocation object. A repeated
        // start while still live leaves the existing invocation intact.
        invocationByToolUseId.set(toolUseId, {});
      }
      continue;
    }
    if (activity.kind === "task.progress") {
      const toolUseId = asTrimmedString(payload?.toolUseId);
      if (toolUseId) {
        const invocation = currentInvocation(toolUseId);
        invocation.id ??= activity.id;
        invocationByProgressId.set(activity.id, invocation);
      }
      continue;
    }
    if (activity.kind === "task.completed") {
      const toolUseId = asTrimmedString(payload?.toolUseId);
      const outcome = subagentOutcomeFromStatus(asTrimmedString(payload?.status));
      if (toolUseId && outcome) currentInvocation(toolUseId).outcome = outcome;
      continue;
    }
    if (
      (activity.kind === "tool.updated" || activity.kind === "tool.completed") &&
      extractWorkLogItemType(payload) === "collab_agent_tool_call"
    ) {
      for (const [threadId, state] of Object.entries(
        decodeSubagentAgentStates(collabPayloadItem(payload)),
      )) {
        const outcome = subagentOutcomeFromStatus(state.status);
        if (outcome) currentInvocation(threadId).outcome = outcome;
      }
    }
  }
  return entries.map((entry) => {
    const invocation = entry.subagentProgress ? invocationByProgressId.get(entry.id) : undefined;
    return invocation && entry.subagentProgress
      ? {
          ...entry,
          subagentProgress: {
            ...entry.subagentProgress,
            invocationId: invocation.id ?? entry.id,
            ...(invocation.outcome ? { outcome: invocation.outcome } : {}),
          },
        }
      : entry;
  });
}

// A handoff row summarizes two sessions. Each side reads the fast-mode state its own
// session reported: the source up to the handoff, the target from there to the next one.
function deriveHandoffFastModeNotices(
  ordered: ReadonlyArray<OrchestrationThreadActivity>,
  translate: typeof t,
): ReadonlyMap<string, Pick<ProviderHandoffInfo, "sourceFastModeNotice" | "targetFastModeNotice">> {
  const notices = new Map<
    string,
    Pick<ProviderHandoffInfo, "sourceFastModeNotice" | "targetFastModeNotice">
  >();
  let sessionNotice: FastModeNotice | null = null;
  let openHandoffId: string | null = null;
  for (const activity of ordered) {
    if (activity.kind === FAST_MODE_STATE_ACTIVITY_KIND) {
      sessionNotice = fastModeNoticeFromActivity(activity, translate);
      if (openHandoffId !== null) {
        notices.set(openHandoffId, {
          ...notices.get(openHandoffId),
          targetFastModeNotice: sessionNotice,
        });
      }
      continue;
    }
    if (activity.kind === PROVIDER_HANDOFF_FAILED_ACTIVITY_KIND) {
      // The target never started, so the source session keeps running.
      if (sessionNotice) notices.set(activity.id, { sourceFastModeNotice: sessionNotice });
      continue;
    }
    if (activity.kind === PROVIDER_HANDOFF_ACTIVITY_KIND) {
      if (sessionNotice) notices.set(activity.id, { sourceFastModeNotice: sessionNotice });
      openHandoffId = activity.id;
      sessionNotice = null;
    }
  }
  return notices;
}

function isTurnFailureActivity(activity: OrchestrationThreadActivity): boolean {
  return (
    activity.turnId !== null &&
    (activity.kind === "runtime.error" ||
      (activity.kind === "turn.completed" &&
        (asRecord(activity.payload)?.state === "failed" || activity.tone === "error")))
  );
}

// Claude reports `rate_limit`; Codex reports its quota variants by name.
const USAGE_LIMIT_ERROR_CODES: ReadonlySet<string> = new Set([
  "rate_limit",
  "usageLimitExceeded",
  "rateLimitExceeded",
]);

function deriveTurnFailureEntries(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  translate: typeof t,
): WorkLogEntry[] {
  const terminalStates = new Map<string, unknown>();
  for (const activity of activities) {
    if (
      activity.turnId &&
      (activity.kind === "turn.completed" || activity.kind === "turn.aborted")
    ) {
      terminalStates.set(
        activity.turnId,
        activity.kind === "turn.aborted" ? "interrupted" : asRecord(activity.payload)?.state,
      );
    }
  }
  const failures = new Map<string, WorkLogEntry>();
  for (const activity of activities) {
    if (!isTurnFailureActivity(activity)) continue;
    const payload = asRecord(activity.payload);
    const terminalState = activity.turnId ? terminalStates.get(activity.turnId) : undefined;
    if (
      terminalState === "completed" ||
      terminalState === "cancelled" ||
      terminalState === "interrupted"
    )
      continue;
    const id = activity.turnId ? `turn-failure:${activity.turnId}` : activity.id;
    const previous = failures.get(id);
    const cause =
      asTrimmedString(payload?.errorMessage) ??
      asTrimmedString(payload?.message) ??
      previous?.turnFailure?.cause ??
      "The provider reported an error.";
    const errorCode = asTrimmedString(payload?.errorCode) ?? previous?.turnFailure?.errorCode;
    const provider = asTrimmedString(payload?.provider) ?? previous?.turnFailure?.provider;
    const overloaded =
      errorCode === "server_overloaded" || /selected model is at capacity/i.test(cause);
    const message = overloaded
      ? translate("chat:theTaskWasInterruptedBecauseTheModelIsAt")
      : translate("chat:theTaskWasInterruptedByAProviderErrorWork", {
          value0:
            asTrimmedString(payload?.errorMessage) ??
            asTrimmedString(payload?.message) ??
            previous?.turnFailure?.cause ??
            translate("chat:theProviderReportedAnError"),
        });
    failures.set(id, {
      id,
      createdAt: previous?.createdAt ?? activity.createdAt,
      ...(previous?.sequence !== undefined
        ? { sequence: previous.sequence }
        : withProviderSequence(activity)),
      ...(activity.turnId ? { turnId: activity.turnId } : {}),
      tone: "error",
      label: translate("chat:taskInterrupted"),
      activityKind: activity.kind,
      turnFailure: {
        cause,
        message,
        ...(errorCode ? { errorCode } : {}),
        ...(provider ? { provider } : {}),
        ...(errorCode && USAGE_LIMIT_ERROR_CODES.has(errorCode) ? { usageLimit: true } : {}),
      },
    });
  }
  return [...failures.values()];
}

// A background task completion or Monitor event wakes an idle agent into a new
// response. One that arrives while its turn is already working (the agent
// stopped its own server, or a build finished between tool calls) is only a
// status update inside that response. A turn is working once it has run a tool
// or launched a task, until it completes; a response woken by the notification
// itself has done neither yet.
function deriveMidTurnNotificationIds(
  ordered: ReadonlyArray<OrchestrationThreadActivity>,
): Set<string> {
  const workingTurnIds = new Set<string>();
  const ids = new Set<string>();
  for (const activity of ordered) {
    const turnId = activity.turnId;
    if (!turnId) continue;
    if (activity.kind === "turn.completed" || activity.kind === "turn.aborted") {
      workingTurnIds.delete(turnId);
    } else if (
      activity.kind.startsWith("tool.") ||
      activity.kind.startsWith("approval.") ||
      activity.kind === "task.started"
    ) {
      workingTurnIds.add(turnId);
    } else if (
      workingTurnIds.has(turnId) &&
      (activity.kind === "task.completed" ||
        (activity.kind === "runtime.warning" &&
          asRecord(activity.payload)?.nativeEventType === "monitor_event"))
    ) {
      ids.add(activity.id);
    }
  }
  return ids;
}

// Completions of tasks a visible "Moved to background" notice announced. They
// bypass the turn filter once the notice that launched them is visible, and
// belong to the turn that launched the task: a completion can arrive after the
// user already started another turn (a stopped turn's subagents report late).
// A mid-turn completion adds nothing: the task's own row already shows it.
function deriveBackgroundTaskCompletionEntries(
  ordered: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
  visibleTurnIds: ReadonlySet<TurnId | string> | undefined,
  midTurnNotificationIds: ReadonlySet<string>,
  translate: typeof t,
): WorkLogEntry[] {
  const backgroundTasks = new Map<
    string,
    { taskType: string | null; description: string | null; turnId: TurnId | null }
  >();
  const completions: WorkLogEntry[] = [];
  for (const activity of ordered) {
    const payload = asRecord(activity.payload);
    if (
      activity.kind === "runtime.warning" &&
      payload?.nativeEventType === "background_tasks_changed"
    ) {
      if (!shouldKeepActivityForWorkLog(activity, latestTurnId, visibleTurnIds)) continue;
      const tasks = asRecord(payload.data)?.tasks;
      if (!Array.isArray(tasks)) continue;
      for (const task of tasks) {
        const record = asRecord(task);
        if (typeof record?.task_id !== "string") continue;
        backgroundTasks.set(record.task_id, {
          taskType: typeof record.task_type === "string" ? record.task_type : null,
          description: typeof record.description === "string" ? record.description : null,
          turnId: activity.turnId,
        });
      }
      continue;
    }
    if (activity.kind !== "task.completed" || typeof payload?.taskId !== "string") continue;
    const launched = backgroundTasks.get(payload.taskId);
    if (!launched) continue;
    backgroundTasks.delete(payload.taskId);
    if (midTurnNotificationIds.has(activity.id)) continue;
    const { turnId: launchTurnId, ...task } = launched;
    const turnId = launchTurnId ?? activity.turnId;
    const outcomeKeys =
      task.taskType === "local_agent"
        ? {
            finished: "common:subagentFinished",
            failed: "common:subagentFailed",
            stopped: "common:subagentStopped",
          }
        : {
            finished: "common:backgroundTaskFinished",
            failed: "common:backgroundTaskFailed",
            stopped: "common:backgroundTaskStopped",
          };
    const outcome =
      payload.status === "failed"
        ? "failed"
        : payload.status === "stopped"
          ? "stopped"
          : "finished";
    completions.push({
      id: activity.id,
      createdAt: activity.createdAt,
      ...withProviderSequence(activity),
      ...(turnId ? { turnId } : {}),
      // Status first: a trailing "finished" is trimmed as a tool status word.
      label: task.description
        ? translate("common:symbol8", {
            value0: translate(outcomeKeys[outcome]),
            value1: task.description,
          })
        : translate(outcomeKeys[outcome]),
      tone: payload.status === "failed" ? "error" : "info",
      activityKind: activity.kind,
      backgroundTaskCompletion: { taskId: payload.taskId, ...task, outcome },
    });
  }
  return completions;
}

export function isCodexRuntimeWarningType(nativeEventType: unknown): boolean {
  return nativeEventType === "codex.guardianWarning" || nativeEventType === "codex.warning";
}

function shouldKeepActivityForWorkLog(
  activity: OrchestrationThreadActivity,
  latestTurnId: TurnId | undefined,
  visibleTurnIds: ReadonlySet<TurnId | string> | undefined,
): boolean {
  // Context lifecycle evidence must survive message visibility filters. It is
  // the durable explanation for why a turn may behave differently after reload.
  if (
    activity.kind === PROVIDER_CONTEXT_LIFECYCLE_ACTIVITY_KIND ||
    activity.kind === PROVIDER_HANDOFF_ACTIVITY_KIND ||
    activity.kind === PROVIDER_HANDOFF_FAILED_ACTIVITY_KIND
  ) {
    return true;
  }

  if (
    activity.kind === "pull-request.auto-fix.paused" ||
    activity.kind === "pull-request.auto-fix.stopped"
  )
    return true;

  // Authentication can start or finish outside a turn. Keep its latest state
  // visible even when the transcript has turn-scoped assistant messages.
  if (activity.kind === "auth.status") return true;

  // Sends can fail before a turn exists. Older delivery notices have no message id.
  if (
    activity.kind === "provider.turn.start.failed" &&
    (asTrimmedString(asRecord(activity.payload)?.messageId) ||
      activity.summary === PROVIDER_DELIVERY_BLOCK_SUMMARY ||
      activity.summary === EARLIER_DELIVERY_UNKNOWN ||
      activity.summary === EARLIER_MESSAGES_UNSENT)
  ) {
    return true;
  }

  // Codex Guardian and hook warnings carry no provider turn id.
  if (
    activity.kind === "runtime.warning" &&
    activity.turnId === null &&
    isCodexRuntimeWarningType(asRecord(activity.payload)?.nativeEventType)
  )
    return true;

  // Thread-level compaction progress has no provider turn id but should stay visible.
  if (activity.kind === "context-compaction" && activity.turnId === null) {
    return true;
  }

  // Created-automation milestones are thread-scoped and carry no provider turn id;
  // keep them so the transcript card survives once the thread has turn-stamped messages.
  if (activity.kind === "automation.created" || activity.kind === "mcp.connector.proposed") {
    return true;
  }

  // The native subagent cap notice can be budgeted outside any visible turn;
  // it is the only sign that more subagents ran than the thread shows.
  if (activity.kind === "subagent.materialization.capped") {
    return true;
  }

  // Recovery and pre-turn preparation feedback may precede the provider turn id.
  if (
    activity.kind === CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND ||
    activity.kind === "checkpoint.baseline.skipped"
  ) {
    return true;
  }

  // A computer-control denial is the only actionable feedback for a desktop
  // tool call rejected mid-turn; never let turn-visibility filtering hide it.
  if (activity.kind === COMPUTER_SETUP_REQUIRED_ACTIVITY_KIND) {
    return true;
  }
  if (activity.kind === COMPUTER_CONTROL_DENIED_ACTIVITY_KIND) {
    return true;
  }

  // A Mates report only wakes the asking mate: its own recap answers the user,
  // and the asked mate's reply stays in that mate's chat, never in the asker's.
  if (activity.kind === MATE_REPORT_ACTIVITY_KIND) return false;

  // SynMate cards (delegations, choices, control labels) are posted server-side
  // with no turn id, like the coordinator monitor rows below. A rule's approval
  // line stays with them: it is the only trace of that answer.
  if (activity.kind.startsWith("mates.") || activity.kind === MATE_RULE_ALLOWED_ACTIVITY_KIND) {
    return true;
  }

  // Coordinator monitor rows are posted server-side with no turn id; a
  // coordinator conversation is all turns, so the turn filter would hide every
  // settle/stuck/roll-up pill.
  if (
    activity.kind === "synara.worker.settled" ||
    activity.kind === "synara.worker.stuck" ||
    activity.kind === "synara.worker.needs-you" ||
    activity.kind === "synara.workers.settled"
  ) {
    return true;
  }

  // An empty set means the transcript has no turn-stamped assistant messages
  // (e.g. providers that never supply turn ids); fall back to the legacy
  // latest-turn filter instead of hiding the whole work log.
  if (visibleTurnIds && visibleTurnIds.size > 0) {
    return activity.turnId !== null && visibleTurnIds.has(activity.turnId);
  }

  return latestTurnId ? activity.turnId === latestTurnId : true;
}

function isQuietTurnLifecycleActivity(activity: OrchestrationThreadActivity): boolean {
  // Turn starts only record the model for the turn header.
  if (activity.kind === "turn.started" || activity.kind === "turn.stop-requested") {
    return true;
  }
  if (activity.kind !== "turn.completed" && activity.kind !== "turn.aborted") {
    return false;
  }
  // Provider lifecycle rows close internal state; assistant/result text is rendered from messages.
  return activity.tone !== "error";
}

// A granted command's approval rows stay visible, but no longer block the live tool line.
function grantedCommandApprovalActivityIds(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  activeTurnId: TurnId | null | undefined,
): ReadonlySet<string> | undefined {
  if (!activeTurnId) return undefined;
  const openRequests = new Map<string, string>();
  const granted = new Set<string>();
  for (const activity of activities) {
    if (
      activity.turnId !== activeTurnId ||
      (activity.kind !== "approval.requested" && activity.kind !== "approval.resolved")
    ) {
      continue;
    }
    const payload = asRecord(activity.payload);
    const requestId = asTrimmedString(payload?.requestId);
    if (!requestId || extractWorkLogRequestKind(payload) !== "command") continue;
    const key = pendingRequestInstanceKey(
      requestId,
      asTrimmedString(payload?.lifecycleGeneration) ?? undefined,
    );
    if (activity.kind === "approval.requested") {
      openRequests.set(key, activity.id);
      continue;
    }
    const requestedId = openRequests.get(key);
    openRequests.delete(key);
    if (
      requestedId &&
      activity.tone !== "error" &&
      (payload?.decision === "accept" || payload?.decision === "acceptForSession")
    ) {
      granted.add(requestedId);
      granted.add(activity.id);
    }
  }
  return granted;
}

function declinedToolCallKey(turnId: string | null | undefined, toolCallId: string): string {
  return `${turnId ?? ""}\u001f${toolCallId}`;
}

// Tool calls whose approval the user declined, keyed by turn and `toolCallId`.
// The approval names its call only when the provider says which one it gates
// (ACP and Claude); older events carry no id and link nothing.
function declinedApprovalToolCallKeys(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlySet<string> | undefined {
  const requestedToolCallIds = new Map<string, string>();
  let declined: Set<string> | undefined;
  for (const activity of activities) {
    if (activity.kind !== "approval.requested" && activity.kind !== "approval.resolved") {
      continue;
    }
    const payload = asRecord(activity.payload);
    const requestId = asTrimmedString(payload?.requestId);
    const key = requestId
      ? pendingRequestInstanceKey(
          requestId,
          asTrimmedString(payload?.lifecycleGeneration) ?? undefined,
        )
      : null;
    const ownToolCallId = asTrimmedString(payload?.toolCallId);
    if (activity.kind === "approval.requested") {
      if (key && ownToolCallId) requestedToolCallIds.set(key, ownToolCallId);
      continue;
    }
    const toolCallId = ownToolCallId ?? (key ? requestedToolCallIds.get(key) : undefined);
    if (!toolCallId || activity.tone === "error" || payload?.decision !== "decline") continue;
    declined ??= new Set();
    declined.add(declinedToolCallKey(activity.turnId, toolCallId));
  }
  return declined;
}

// ACP agents report a declined call as failed. It never ran, so its row reads
// "Declined" like Codex's own declined status, not "Ran … · Failed".
function withDeclinedApprovalOutcome(
  entry: WorkLogEntry,
  declinedToolCalls: ReadonlySet<string>,
): WorkLogEntry {
  if (
    !entry.toolCallId ||
    (entry.toolStatus !== "failed" && entry.toolStatus !== "cancelled") ||
    !declinedToolCalls.has(declinedToolCallKey(entry.turnId, entry.toolCallId))
  ) {
    return entry;
  }
  return {
    ...entry,
    toolStatus: "cancelled",
    toolDeclined: true,
    ...(entry.liveActivity?.state === "failed"
      ? { liveActivity: { ...entry.liveActivity, state: "cancelled" as const } }
      : {}),
  };
}

function isQuietApprovalResolutionActivity(activity: OrchestrationThreadActivity): boolean {
  if (activity.kind !== "approval.resolved" || activity.tone === "error") {
    return false;
  }
  // Keep refusals, cancellations and broader grants visible. Only accepted
  // routine requests are noise; Computer/Device consent remains part of the log,
  // including clipboard consent, which has no task scope.
  const payload = asRecord(activity.payload);
  return (
    payload?.decision === "accept" &&
    payload.approvalScope === undefined &&
    computerToolName(extractToolName(payload)) === null
  );
}

function isUninformativeCommandStartEntry(entry: DerivedWorkLogEntry): boolean {
  return entry.activityKind === "tool.started" && entry.suppressStandaloneCommandStart === true;
}

function isPlanBoundaryToolActivity(activity: OrchestrationThreadActivity): boolean {
  if (activity.kind !== "tool.updated" && activity.kind !== "tool.completed") {
    return false;
  }

  const payload =
    activity.payload && typeof activity.payload === "object"
      ? (activity.payload as Record<string, unknown>)
      : null;
  return (
    typeof payload?.detail === "string" &&
    toolArgumentSummaryToolName(payload.detail) === "ExitPlanMode"
  );
}

function extractWorkLogAutomation(
  payload: Record<string, unknown> | null,
): WorkLogAutomation | null {
  if (!payload) {
    return null;
  }
  const id = typeof payload.automationId === "string" ? payload.automationId : null;
  const name = typeof payload.automationName === "string" ? payload.automationName : null;
  if (!id || !name) {
    return null;
  }
  const cadenceLabel = typeof payload.cadenceLabel === "string" ? payload.cadenceLabel : "";
  const proposalState =
    payload.proposalState === "pending" ||
    payload.proposalState === "accepted" ||
    payload.proposalState === "dismissed"
      ? payload.proposalState
      : undefined;
  return {
    id,
    name,
    cadenceLabel,
    ...(proposalState ? { proposalState } : {}),
  };
}

function extractWorkLogSynaraThreadCreation(
  payload: Record<string, unknown> | null,
): WorkLogSynaraThreadCreation | null {
  if (!payload) {
    return null;
  }
  const operationId = asTrimmedString(payload.operationId);
  const rawThreads = Array.isArray(payload.threads) ? payload.threads : [];
  if (!operationId || rawThreads.length === 0) {
    return null;
  }
  const threads = rawThreads.flatMap((value): WorkLogSynaraCreatedThread[] => {
    const thread = asRecord(value);
    const threadId = asTrimmedString(thread?.threadId);
    const title = asTrimmedString(thread?.title);
    const provider = asTrimmedString(thread?.provider);
    const model = asTrimmedString(thread?.model);
    const environment = asTrimmedString(thread?.environment);
    const status = asTrimmedString(thread?.status) ?? "created";
    const providerKind = PROVIDER_DESCRIPTORS.find(
      (descriptor) => descriptor.kind === provider,
    )?.kind;
    if (
      !threadId ||
      !title ||
      !providerKind ||
      !model ||
      (environment !== "local" && environment !== "worktree")
    ) {
      return [];
    }
    return [{ threadId, title, provider: providerKind, model, environment, status }];
  });
  if (threads.length === 0) {
    return null;
  }
  const requestedCount =
    typeof payload.requestedCount === "number" && Number.isInteger(payload.requestedCount)
      ? payload.requestedCount
      : threads.length;
  const createdCount =
    typeof payload.createdCount === "number" && Number.isInteger(payload.createdCount)
      ? payload.createdCount
      : threads.length;
  const environmentId = asTrimmedString(payload.environmentId);
  const hostName = asTrimmedString(payload.hostName);
  return {
    operationId,
    requestedCount,
    createdCount,
    threads,
    ...(environmentId ? { environmentId, ...(hostName ? { hostName } : {}) } : {}),
  };
}

function extractWorkLogSynaraWorkerNotice(
  payload: Record<string, unknown> | null,
  activityKind: OrchestrationThreadActivity["kind"],
): WorkLogSynaraWorkerNotice | null {
  if (!payload || payload.source !== "worker_monitor") {
    return null;
  }
  const parseThreads = (values: unknown): WorkLogSynaraWorkerNoticeThread[] => {
    if (!Array.isArray(values)) {
      return [];
    }
    return values.flatMap((value): WorkLogSynaraWorkerNoticeThread[] => {
      const thread = asRecord(value);
      const threadId = asTrimmedString(thread?.threadId);
      const title = asTrimmedString(thread?.title);
      if (!threadId || !title) {
        return [];
      }
      return [
        {
          threadId,
          title,
          outcome: asTrimmedString(thread?.outcome) ?? null,
          result: asTrimmedString(thread?.result) ?? null,
          pr: asTrimmedString(thread?.pr) ?? null,
          projectId: asTrimmedString(thread?.projectId) ?? null,
        },
      ];
    });
  };
  if (activityKind === "synara.workers.settled") {
    const threads = parseThreads(payload.threads);
    return threads.length > 0 ? { kind: "rollup", marker: null, phrase: null, threads } : null;
  }
  if (
    activityKind === "synara.worker.settled" ||
    activityKind === "synara.worker.stuck" ||
    activityKind === "synara.worker.needs-you"
  ) {
    const threads = parseThreads([payload.thread]);
    if (threads.length === 0) {
      return null;
    }
    const actions = Array.isArray(payload.actions)
      ? payload.actions.flatMap(
          (action): Array<"retry" | "stop" | "open"> =>
            action === "retry" || action === "stop" || action === "open" ? [action] : [],
        )
      : undefined;
    return {
      kind:
        activityKind === "synara.worker.needs-you"
          ? "needs-you"
          : activityKind === "synara.worker.stuck"
            ? "stuck"
            : "settled",
      marker: asTrimmedString(payload.marker) ?? null,
      phrase: asTrimmedString(payload.phrase) ?? null,
      threads,
      ...(actions ? { actions } : {}),
    };
  }
  return null;
}

export interface TaskListTaskSnapshot {
  task: string;
  status: "pending" | "inProgress" | "completed";
}

// Shared parser for `turn.tasks.updated` payloads. Returns null when the
// payload carries no readable task list (missing/non-array `tasks`, or a
// non-empty list where every entry is malformed); an explicit empty snapshot
// parses to an empty array. Consumed here for transcript rows and by
// session-logic's composer task-list card state.
export function parseTaskListTasks(payload: unknown): TaskListTaskSnapshot[] | null {
  const record =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const rawTasks = record?.tasks;
  if (!Array.isArray(rawTasks)) {
    return null;
  }
  const tasks = rawTasks
    .map((entry): TaskListTaskSnapshot | null => {
      if (!entry || typeof entry !== "object") return null;
      const taskRecord = entry as Record<string, unknown>;
      if (typeof taskRecord.task !== "string") {
        return null;
      }
      const status =
        taskRecord.status === "completed" || taskRecord.status === "inProgress"
          ? taskRecord.status
          : "pending";
      return { task: taskRecord.task, status };
    })
    .filter((task): task is TaskListTaskSnapshot => task !== null);
  if (rawTasks.length > 0 && tasks.length === 0) {
    return null;
  }
  return tasks;
}

function isProviderContextLifecycleReason(value: unknown): value is ProviderContextLifecycleReason {
  return (
    value === "conversation-rebuilt" ||
    value === "fork-from-earlier-turn" ||
    value === "fresh-session" ||
    value === "interrupt-escalation" ||
    value === "native-history-unavailable" ||
    value === "native-resume-failed"
  );
}

function asProviderKind(value: unknown): ProviderKind | undefined {
  return PROVIDER_DESCRIPTORS.find((descriptor) => descriptor.kind === value)?.kind;
}

function asHandoffModelSelection(
  value: unknown,
  fallback: { provider: ProviderKind; model: string },
): ModelSelection {
  if (value && typeof value === "object") {
    const candidate = value as { provider?: unknown; model?: unknown };
    if (candidate.provider === fallback.provider && candidate.model === fallback.model) {
      return value as ModelSelection;
    }
  }
  return fallback as ModelSelection;
}

export function extractProviderHandoffInfo(
  payload: Record<string, unknown> | null,
  status: ProviderHandoffInfo["status"],
): ProviderHandoffInfo | null {
  const sourceProvider = asProviderKind(payload?.sourceProvider);
  const targetProvider = asProviderKind(payload?.targetProvider);
  const sourceModel = asTrimmedString(payload?.sourceModel);
  const targetModel = asTrimmedString(payload?.targetModel);
  if (!sourceProvider || !targetProvider || !sourceModel || !targetModel) {
    return null;
  }
  return {
    status,
    sourceProvider,
    sourceModel,
    targetProvider,
    targetModel,
    sourceModelSelection: asHandoffModelSelection(payload?.sourceModelSelection, {
      provider: sourceProvider,
      model: sourceModel,
    }),
    targetModelSelection: asHandoffModelSelection(payload?.targetModelSelection, {
      provider: targetProvider,
      model: targetModel,
    }),
    contextText: asTrimmedString(payload?.contextText),
    failureDetail: asTrimmedString(payload?.detail),
    ...(status === "failed" && payload?.reason === PROVIDER_HANDOFF_BACKGROUND_TASKS_REASON
      ? { blockedByBackgroundTasks: true }
      : {}),
  };
}

function extractProviderContextLifecycleInfo(
  payload: Record<string, unknown> | null,
): ProviderContextLifecycleInfo | null {
  const provider = PROVIDER_DESCRIPTORS.find(
    (descriptor) => descriptor.kind === payload?.provider,
  )?.kind;
  const nativeHistory = payload?.nativeHistory;
  const restartReason = payload?.restartReason;
  const sessionRestarted = payload?.sessionRestarted;
  const recapInjected = payload?.recapInjected;
  const recapCharacters = payload?.recapCharacters;
  const recapPreview = payload?.recapPreview;
  const recapPreviewTruncated = payload?.recapPreviewTruncated;
  if (
    !provider ||
    (nativeHistory !== "available" && nativeHistory !== "unavailable") ||
    !isProviderContextLifecycleReason(restartReason) ||
    typeof sessionRestarted !== "boolean" ||
    typeof recapInjected !== "boolean" ||
    typeof recapCharacters !== "number" ||
    !Number.isInteger(recapCharacters) ||
    recapCharacters < 0 ||
    (recapPreview !== null && typeof recapPreview !== "string") ||
    typeof recapPreviewTruncated !== "boolean"
  ) {
    return null;
  }
  const boundedPreview =
    typeof recapPreview === "string" &&
    recapPreview.length > SESSION_CONTEXT_RECAP_PREVIEW_MAX_CHARS
      ? `…${recapPreview.slice(-(SESSION_CONTEXT_RECAP_PREVIEW_MAX_CHARS - 1)).trimStart()}`
      : recapPreview;
  return {
    provider,
    nativeHistory,
    restartReason,
    sessionRestarted,
    recapInjected,
    recapCharacters,
    recapPreview: boundedPreview,
    recapPreviewTruncated:
      recapPreviewTruncated ||
      (typeof recapPreview === "string" && recapPreview.length > (boundedPreview?.length ?? 0)),
  };
}

// Store activities are immutable. Reuse their pure normalization when a live
// update replaces the containing array; turn filtering and settlement still run
// for each derivation with the current thread context.
export function parseUserInputQuestions(
  payload: Record<string, unknown> | null,
): ReadonlyArray<UserInputQuestion> | null {
  const questions = payload?.questions;
  if (!Array.isArray(questions)) {
    return null;
  }
  const parsed = questions
    .map<UserInputQuestion | null>((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const question = entry as Record<string, unknown>;
      if (
        typeof question.id !== "string" ||
        typeof question.header !== "string" ||
        typeof question.question !== "string" ||
        !Array.isArray(question.options)
      ) {
        return null;
      }
      const options = question.options
        .map<UserInputQuestion["options"][number] | null>((option) => {
          if (!option || typeof option !== "object") return null;
          const optionRecord = option as Record<string, unknown>;
          if (
            typeof optionRecord.label !== "string" ||
            typeof optionRecord.description !== "string"
          ) {
            return null;
          }
          return {
            label: optionRecord.label,
            description: optionRecord.description,
            ...(typeof optionRecord.value === "string" ? { value: optionRecord.value } : {}),
          };
        })
        .filter((option): option is UserInputQuestion["options"][number] => option !== null);
      return {
        id: question.id,
        header: question.header,
        question: question.question,
        options,
        ...(typeof question.customAnswerId === "string" && question.customAnswerId.length > 0
          ? { customAnswerId: question.customAnswerId }
          : {}),
        ...(question.multiSelect === true ? { multiSelect: true } : {}),
      };
    })
    .filter((question): question is UserInputQuestion => question !== null);
  return parsed.length > 0 ? parsed : null;
}

// Answers arrive keyed by question id (Codex, Synara UI) or by question text
// (Claude's AskUserQuestion), as a string, a list, or `{ answers: [...] }`.
function formatUserInputAnswer(
  answers: Record<string, unknown> | null,
  question: UserInputQuestion,
): string | null {
  const value = answers?.[question.id] ?? answers?.[question.question];
  if (value == null && question.customAnswerId) {
    const custom = answers?.[question.customAnswerId];
    if (typeof custom === "string") return custom.trim() || null;
  }
  const parts =
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value
        : Array.isArray(asRecord(value)?.answers)
          ? (asRecord(value)!.answers as unknown[])
          : [];
  const text = parts
    .filter((part): part is string => typeof part === "string")
    .map((part) => (question.options.find((option) => option.value === part)?.label ?? part).trim())
    .filter((part) => part.length > 0)
    .join(", ");
  return text.length > 0 ? text : null;
}

const userInputExchangeEntryCache = new WeakMap<
  DerivedWorkLogEntry,
  { request: OrchestrationThreadActivity; entry: DerivedWorkLogEntry }
>();

// Replay requests in order so a reused ID cannot pair an old answer with a newer
// question. Only the exact requested row represented by an exchange is removed.
function withUserInputExchanges(
  entries: DerivedWorkLogEntry[],
  ordered: ReadonlyArray<OrchestrationThreadActivity>,
): DerivedWorkLogEntry[] {
  if (!entries.some((entry) => entry.activityKind === "user-input.resolved")) return entries;
  const openRequests = new Map<
    string,
    { request: OrchestrationThreadActivity; questions: ReadonlyArray<UserInputQuestion> }
  >();
  const pairsByResolvedId = new Map<
    string,
    {
      request: OrchestrationThreadActivity;
      questions: ReadonlyArray<UserInputQuestion>;
      answers: Record<string, unknown> | null;
    }
  >();
  for (const activity of ordered) {
    if (activity.kind !== "user-input.requested" && activity.kind !== "user-input.resolved") {
      continue;
    }
    const payload = asRecord(activity.payload);
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : null;
    if (!requestId) continue;
    const generation =
      typeof payload?.lifecycleGeneration === "string" && payload.lifecycleGeneration.length > 0
        ? payload.lifecycleGeneration
        : undefined;
    const key = pendingRequestInstanceKey(requestId, generation);
    if (activity.kind === "user-input.requested") {
      const questions = parseUserInputQuestions(payload);
      // An invalid replacement must not leave an earlier question available to pair.
      openRequests.delete(key);
      if (questions) openRequests.set(key, { request: activity, questions });
    } else {
      const pending = openRequests.get(key);
      if (pending) {
        pairsByResolvedId.set(activity.id, { ...pending, answers: asRecord(payload?.answers) });
        openRequests.delete(key);
      }
    }
  }
  const answeredActivityIds = new Set<string>();
  const withExchanges = entries.map((entry) => {
    if (entry.activityKind !== "user-input.resolved") return entry;
    const pair = pairsByResolvedId.get(entry.id);
    if (!pair) return entry;
    answeredActivityIds.add(pair.request.id);
    const cached = userInputExchangeEntryCache.get(entry);
    if (cached?.request === pair.request) return cached.entry;
    const exchangeEntry: DerivedWorkLogEntry = {
      ...entry,
      userInputExchange: pair.questions.map((question) => ({
        id: question.id,
        header: question.header,
        question: question.question,
        options: question.options.map((option) => option.label),
        answer: formatUserInputAnswer(pair.answers, question),
      })),
    };
    userInputExchangeEntryCache.set(entry, { request: pair.request, entry: exchangeEntry });
    return exchangeEntry;
  });
  return withExchanges.filter((entry) => !answeredActivityIds.has(entry.id));
}

const publicWorkLogEntryCache = new WeakMap<
  DerivedWorkLogEntry,
  WeakMap<typeof t, { locale: string; entry: WorkLogEntry }>
>();

// Keep streaming entry identity stable; refresh only translated presentation when the locale changes.
function toPublicWorkLogEntry(derived: DerivedWorkLogEntry, translate: typeof t): WorkLogEntry {
  const locale = i18n.language;
  const translations = publicWorkLogEntryCache.get(derived);
  const cached = translations?.get(translate);
  if (cached?.locale === locale) return cached.entry;
  const {
    collapseCommand: _collapseCommand,
    collapseKey: _collapseKey,
    runtimeWarningMessage: _runtimeWarningMessage,
    runtimeWarningRepeatCount: _runtimeWarningRepeatCount,
    suppressStandaloneCommandStart: _suppressStandaloneCommandStart,
    taskListHasTasks: _taskListHasTasks,
    labelTranslation,
    taskListProgress,
    subagentActionCount,
    toolTitlePresentation,
    ...entry
  } = derived;
  if (toolTitlePresentation) {
    const displayTitle = toolTitlePresentation(translate);
    if (displayTitle !== entry.toolTitle) entry.displayToolTitle = displayTitle;
  }
  if (labelTranslation) entry.label = translate(labelTranslation.message, labelTranslation.values);
  else if (taskListProgress)
    entry.label = translate("chat:taskProgress", {
      completed: taskListProgress.completed,
      count: taskListProgress.total,
    });
  if (entry.activityKind === "provider.turn.start.failed" && labelTranslation) {
    // Work rows prefer the tool title over the label. Keep the original detail in diagnostics.
    entry.displayToolTitle = entry.label;
    if (entry.detail && derived.label === PROVIDER_DELIVERY_BLOCK_SUMMARY) {
      entry.detail = entry.detail.replace(
        /^The message was not sent to the provider\. Blocking failure: /,
        "",
      );
    }
    if (
      entry.detail &&
      (derived.label === EARLIER_DELIVERY_UNKNOWN || derived.label === EARLIER_MESSAGES_UNSENT)
    ) {
      entry.detail = entry.detail.replace(
        / while the thread was blocked\. Resend (?:it|them) to continue\.$/,
        `. ${translate("chat:deliveryCopySkipped")}`,
      );
    }
  }
  if (entry.subagentAction)
    entry.subagentAction = {
      ...entry.subagentAction,
      summaryText: summarizeSubagentAction(
        entry.subagentAction.tool,
        subagentActionCount ?? 0,
        translate,
      ),
    };
  const cache = translations ?? new WeakMap();
  cache.set(translate, { locale, entry });
  if (!translations) publicWorkLogEntryCache.set(derived, cache);
  return entry;
}

const decodeInlineVisualPayload = Schema.decodeUnknownOption(InlineVisualActivityPayload);
const derivedWorkLogEntryCache = new WeakMap<OrchestrationThreadActivity, DerivedWorkLogEntry>();

// Only provider runtime sequences order transcript rows causally; a fallback
// orchestration event sequence belongs to an unrelated counter.
function withProviderSequence(activity: OrchestrationThreadActivity): { sequence?: number } {
  return activity.sequence !== undefined && activity.sequenceSource !== "orchestration"
    ? { sequence: activity.sequence }
    : {};
}

function toDerivedWorkLogEntry(activity: OrchestrationThreadActivity): DerivedWorkLogEntry {
  const cached = derivedWorkLogEntryCache.get(activity);
  if (cached) {
    return cached;
  }
  const payload =
    activity.payload && typeof activity.payload === "object"
      ? (activity.payload as Record<string, unknown>)
      : null;
  const commandAction = extractPrimaryCommandAction(payload);
  const commandPreview = extractToolCommand(payload, commandAction);
  const changedFiles = extractChangedFiles(payload);
  const title = extractToolTitle(payload);
  const toolName = extractToolName(payload);
  const nestedToolCalls = extractNestedToolCalls(payload);
  const nestedMcpServer =
    nestedToolCalls.length > 0
      ? (parseMcpToolPair(nestedToolCalls[0]!.tool)?.server ?? null)
      : null;
  const mcpServer = extractMcpServerName(toolName, payload) ?? nestedMcpServer;
  const toolCallId = extractToolCallId(payload);
  const toolStatus = deriveToolLifecycleStatus(activity.kind, payload);
  const entry: DerivedWorkLogEntry = {
    id: activity.id,
    createdAt: activity.createdAt,
    ...withProviderSequence(activity),
    ...(activity.turnId !== null ? { turnId: activity.turnId } : {}),
    label: activity.summary,
    tone: activity.tone === "approval" ? "info" : activity.tone,
    activityKind: activity.kind,
    ...(toolName ? { toolName } : {}),
    ...(mcpServer ? { mcpServer } : {}),
    ...(nestedToolCalls.length > 0 ? { nestedToolCalls } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(toolStatus ? { toolStatus } : {}),
    ...(toolStatus === "cancelled" && isDeclinedToolLifecyclePayload(payload)
      ? { toolDeclined: true as const }
      : {}),
  };
  if (activity.kind === "provider.turn.start.failed") {
    if (
      payload?.settlementStatus === "uncertain" ||
      activity.summary === EARLIER_DELIVERY_UNKNOWN
    ) {
      entry.labelTranslation = { message: "chat:deliveryUnconfirmed" };
    } else if (activity.summary === PROVIDER_DELIVERY_BLOCK_SUMMARY) {
      entry.labelTranslation = { message: "chat:deliverySkipped" };
    } else if (activity.summary === EARLIER_MESSAGES_UNSENT) {
      entry.labelTranslation = { message: "chat:deliveryMessagesNotSent" };
    } else if (payload?.settlementStatus === "retryable" && asTrimmedString(payload?.messageId)) {
      entry.labelTranslation = { message: "chat:deliveryNotSent" };
    }
    if (entry.labelTranslation) entry.tone = "info";
  }
  const itemType = extractWorkLogItemType(payload);
  const requestKind = extractWorkLogRequestKind(payload);
  if (payload && typeof payload.detail === "string" && payload.detail.length > 0) {
    const detail = stripTrailingExitCode(stripTerminalControlSequences(payload.detail)).output;
    if (detail) {
      entry.detail = detail;
    }
  }
  const outputDetail =
    activity.kind === "provider.event.unmapped" ? null : summarizeToolPayloadOutput(payload);
  if (outputDetail && (!entry.detail || toolStatus === "failed")) {
    entry.detail = stripTerminalControlSequences(outputDetail);
  }
  const collabTaskOutputDetail = extractCollabTaskOutputDetail(payload);
  if (collabTaskOutputDetail) {
    entry.detail = stripTerminalControlSequences(collabTaskOutputDetail);
  }
  const nativeEventType =
    payload && typeof payload.nativeEventType === "string" && payload.nativeEventType.length > 0
      ? payload.nativeEventType
      : undefined;
  if (nativeEventType) {
    entry.nativeEventType = nativeEventType;
  }
  const runtimeWarningMessage =
    activity.kind === "runtime.warning" &&
    typeof payload?.message === "string" &&
    payload.message.trim().length > 0
      ? normalizeCodexUserVisibleErrorMessage(payload.message)
      : undefined;
  if (runtimeWarningMessage) {
    entry.detail = runtimeWarningMessage;
    entry.runtimeWarningMessage = runtimeWarningMessage;
    if (entry.label === "Runtime warning") entry.label = runtimeWarningMessage;
    if (payload?.willRetry === true || asRecord(payload?.data)?.willRetry === true) {
      entry.label = "Provider retrying";
      entry.labelTranslation = { message: "chat:providerRetrying" };
    }
  }
  // A Claude Monitor event wakes the agent like a finished background task, so
  // it gets the same standalone row that marks where the new response starts.
  if (activity.kind === "runtime.warning" && nativeEventType === "monitor_event") {
    const taskId = asTrimmedString(asRecord(payload?.data)?.task_id);
    const data = asRecord(payload?.data);
    const outcome =
      data?.outcome === "completed" || data?.outcome === "failed" || data?.outcome === "stopped"
        ? data.outcome
        : "updated";
    const name = asTrimmedString(data?.name) ?? "";
    entry.monitorNotification = {
      taskId: taskId ?? activity.id,
      name,
      output: asTrimmedString(data?.output) ?? runtimeWarningMessage ?? "",
      outcome,
    };
    entry.label = `Monitor${name ? ` · ${name}` : ""} ${outcome === "completed" ? "finished" : outcome}`;
    const message =
      outcome === "completed"
        ? "chat:monitorFinished"
        : outcome === "failed"
          ? "chat:monitorFailed"
          : outcome === "stopped"
            ? "chat:monitorStopped"
            : "chat:monitorUpdated";
    entry.labelTranslation = { message, values: { value0: name ? ` · ${name}` : "" } };
    if (outcome === "failed") entry.tone = "error";
  }
  if (activity.kind === "auth.status") {
    entry.collapseKey = `auth:${asTrimmedString(payload?.provider) ?? "provider"}`;
  }
  if (activity.kind === "task.progress") {
    const subagentToolUseId = asTrimmedString(payload?.toolUseId);
    if (subagentToolUseId) {
      entry.subagentProgress = {
        toolUseId: subagentToolUseId,
        title: asTrimmedString(payload?.subagentTitle),
      };
    }
  }
  if (activity.kind === "turn.tasks.updated") {
    const tasks = parseTaskListTasks(payload);
    if (tasks && tasks.length > 0) {
      entry.taskListHasTasks = true;
      const completedCount = tasks.filter((task) => task.status === "completed").length;
      entry.label = `${completedCount} out of ${tasks.length} ${pluralize(tasks.length, "task")} completed`;
      entry.taskListProgress = { completed: completedCount, total: tasks.length };
      entry.taskList = tasks;
      const inProgressTask = tasks.find((task) => task.status === "inProgress");
      if (inProgressTask) {
        entry.detail = inProgressTask.task;
      } else {
        delete entry.detail;
      }
    }
    // Providers snapshot the whole checklist on every change, so one row per
    // turn (keep-latest) is the entire task history. Without a turn id there is
    // no safe boundary between separate turns, so keep those snapshots
    // independent instead of collapsing the whole thread into one row.
    if (activity.turnId !== null) {
      entry.collapseKey = `taskList:${activity.turnId}`;
    }
  }
  if (commandPreview.command) {
    entry.command = commandPreview.command;
  }
  if (commandPreview.rawCommand) {
    entry.rawCommand = commandPreview.rawCommand;
  }
  const commandActionDisplay = deriveCommandActionDisplay(commandAction, activity.kind);
  if (commandActionDisplay?.preview) {
    entry.preview = commandActionDisplay.preview;
  }
  if (changedFiles.length > 0) {
    entry.changedFiles = changedFiles;
  }
  if (itemType) {
    entry.itemType = itemType;
  }
  if (requestKind) {
    entry.requestKind = requestKind;
  }
  if (
    activity.kind === "tool.started" &&
    itemType === "command_execution" &&
    !commandAction &&
    !commandPreview.command &&
    !toolName
  ) {
    entry.suppressStandaloneCommandStart = true;
  }
  const subagents = extractCollabSubagents(payload);
  if (subagents.length > 0) {
    entry.subagents = subagents;
  }
  const subagentAction = extractCollabAction(payload, subagents);
  if (subagentAction) {
    const { count, ...action } = subagentAction;
    entry.subagentAction = action;
    entry.subagentActionCount = count;
  }
  if (activity.kind === "automation.created") {
    const automation = extractWorkLogAutomation(payload);
    if (automation) {
      entry.automation = automation;
    }
  }
  if (activity.kind === "mcp.connector.proposed") {
    const proposalId = asTrimmedString(payload?.proposalId);
    if (proposalId) entry.connectorProposalId = proposalId;
  }
  if (activity.kind === SECRET_REQUESTED_ACTIVITY_KIND) {
    const requestId = asTrimmedString(payload?.requestId);
    const label = asTrimmedString(payload?.label);
    const reason = asTrimmedString(payload?.reason);
    if (requestId && label && reason) {
      const url = asTrimmedString(payload?.url);
      const placeholder = asTrimmedString(payload?.placeholder);
      entry.secretRequest = {
        requestId,
        label,
        reason,
        ...(url ? { url } : {}),
        ...(placeholder ? { placeholder } : {}),
      };
    }
  }
  if (activity.kind === INLINE_VISUAL_ACTIVITY_KIND && INLINE_VISUALS_ON) {
    const inlineVisual = Option.getOrUndefined(decodeInlineVisualPayload(activity.payload));
    if (inlineVisual) {
      entry.inlineVisual = inlineVisual;
    }
  }
  // Canvas ships in Stable and Beta; without Synara Pro the card renders locked (CanvasTurnCard).
  if (activity.kind === CANVAS_TURN_ACTIVITY_KIND) {
    const workId = asTrimmedString(payload?.workId);
    const pageId = asTrimmedString(payload?.pageId);
    if (workId && pageId)
      entry.canvasTurn = {
        workId,
        pageId,
        workTitle: asTrimmedString(payload?.workTitle) ?? "Canvas",
        turnId: activity.turnId ?? null,
      };
  }
  if (activity.kind === "synara.threads.created") {
    const synaraThreadCreation = extractWorkLogSynaraThreadCreation(payload);
    if (synaraThreadCreation) {
      entry.synaraThreadCreation = synaraThreadCreation;
    }
  }
  if (
    activity.kind === "synara.worker.settled" ||
    activity.kind === "synara.worker.stuck" ||
    activity.kind === "synara.worker.needs-you" ||
    activity.kind === "synara.workers.settled"
  ) {
    const notice = extractWorkLogSynaraWorkerNotice(payload, activity.kind);
    if (notice) {
      entry.synaraWorkerNotice = notice;
    }
  }
  if (activity.kind.startsWith("mates.")) {
    entry.matesNotice = { kind: activity.kind, payload: activity.payload };
  }
  if (activity.kind === MATE_RULE_ALLOWED_ACTIVITY_KIND) {
    const command = asTrimmedString(payload?.command);
    if (command) entry.ruleAllowedCommand = command;
  }
  if (activity.kind === COMPUTER_SETUP_REQUIRED_ACTIVITY_KIND) {
    const buildSignature = asComputerBuildSignature(payload?.buildSignature);
    const bundleId = asTrimmedString(payload?.bundleId);
    entry.computerSetupRequired = {
      missing: asComputerPermissions(payload?.missing),
      ...(buildSignature ? { buildSignature } : {}),
      ...(bundleId ? { bundleId } : {}),
    };
  }
  if (activity.kind === COMPUTER_CONTROL_DENIED_ACTIVITY_KIND) {
    entry.computerControlDenied = { toolName: asTrimmedString(payload?.toolName) };
  }
  if (activity.kind === PROVIDER_CONTEXT_LIFECYCLE_ACTIVITY_KIND) {
    const providerContextLifecycle = extractProviderContextLifecycleInfo(payload);
    if (providerContextLifecycle) {
      entry.providerContextLifecycle = providerContextLifecycle;
    }
  }
  if (
    activity.kind === PROVIDER_HANDOFF_ACTIVITY_KIND ||
    activity.kind === PROVIDER_HANDOFF_FAILED_ACTIVITY_KIND
  ) {
    const providerHandoff = extractProviderHandoffInfo(
      payload,
      activity.kind === PROVIDER_HANDOFF_ACTIVITY_KIND ? "completed" : "failed",
    );
    if (providerHandoff) {
      entry.providerHandoff = providerHandoff;
    }
  }
  const computerToolInput = {
    activity,
    payload,
    toolName,
    title: commandActionDisplay?.title ?? title,
  };
  const synaraToolTitleInput = {
    toolName,
    title: commandActionDisplay?.title ?? title,
    fallbackLabel: activity.summary,
    status: toolStatus,
  };
  const readableToolTitleInput = {
    title: commandActionDisplay?.title ?? title,
    fallbackLabel: activity.summary,
    itemType,
    requestKind,
    command: commandPreview.command,
    payload,
    isRunning: activity.kind !== "tool.completed",
  };
  const collabTitle = extractCollabActionTitle(payload);
  const nestedToolTitle =
    nestedToolCalls.length > 0 &&
    isCodeModeToolEntry(toolName, commandActionDisplay?.title ?? title) &&
    isCodeModeGenericTitle(commandActionDisplay?.title ?? title)
      ? describeNestedToolCalls(nestedToolCalls)
      : null;
  // Resolve from the original source context rather than treating an inferred
  // English title as a provider-supplied override when the language changes.
  const resolveToolTitle = (translate: typeof t) =>
    nestedToolTitle ??
    collabTitle ??
    deriveComputerToolDescription(computerToolInput, translate)?.summary ??
    deriveSynaraMcpToolTitle(synaraToolTitleInput, translate) ??
    deriveReadableToolTitle(readableToolTitleInput, translate);
  const readableTitle = resolveToolTitle(sourceTranslate);
  // Task-list rows derive their own progress heading above. The generic
  // activity summary ("Tasks updated") would otherwise become toolTitle and
  // take precedence over that progress label in TimelineWorkEntryRow.
  if (readableTitle && activity.kind !== "turn.tasks.updated") {
    entry.toolTitle = readableTitle;
    entry.toolTitlePresentation = (translate) => resolveToolTitle(translate) ?? readableTitle;
  }
  const liveActivity = deriveWorkLogLiveActivity(activity, payload, entry);
  if (liveActivity) {
    entry.liveActivity = liveActivity;
  }
  if (
    entry.detail &&
    normalizeToolTextForComparison(entry.detail) ===
      normalizeToolTextForComparison(entry.toolTitle ?? entry.label)
  ) {
    delete entry.detail;
  }
  const toolDetails = deriveWorkLogToolDetails({
    payload,
    itemType,
    requestKind,
    command: entry.command,
    rawCommand: entry.rawCommand,
    detail: entry.detail,
    changedFiles: entry.changedFiles ?? changedFiles,
    label: entry.label,
    toolTitle: entry.toolTitle,
  });
  if (toolDetails) {
    entry.toolDetails = toolDetails;
  }
  const collapseKey =
    deriveProviderRuntimeReconciliationCollapseKey(activity, payload) ??
    deriveToolLifecycleCollapseKey(entry, hasTurnScopedProviderToolCallId(payload));
  if (collapseKey) {
    entry.collapseKey = collapseKey;
  }
  const collapseCommand = deriveToolLifecycleCollapseCommand(entry);
  if (collapseCommand) {
    entry.collapseCommand = collapseCommand;
  }
  derivedWorkLogEntryCache.set(activity, entry);
  return entry;
}

function deriveProviderRuntimeReconciliationCollapseKey(
  activity: OrchestrationThreadActivity,
  payload: Record<string, unknown> | null,
): string | undefined {
  if (activity.kind !== "provider.runtime.reconciled") {
    return undefined;
  }
  const provider = asTrimmedString(payload?.provider);
  const action = asTrimmedString(payload?.action);
  const projectedTurnId = asTrimmedString(payload?.projectedTurnId) ?? activity.turnId ?? undefined;
  const runtimeTurnId = asTrimmedString(payload?.runtimeTurnId);
  if (
    !provider ||
    !projectedTurnId ||
    (action !== "settle-interrupted" &&
      action !== "settle-terminal-projection" &&
      action !== "settle-error" &&
      action !== "align-running-turn") ||
    (action === "align-running-turn" && !runtimeTurnId)
  ) {
    return undefined;
  }
  // Session and turn projections converge independently. A single stale turn
  // can therefore be observed first as interrupted, then as terminal or
  // failed. Those settlement actions refine one recovery; a runtime
  // realignment remains distinct because its live turn id identifies separate
  // evidence.
  const operation = action === "align-running-turn" ? action : "settle-running-turn";
  return `provider-runtime-reconcile:${JSON.stringify([
    provider,
    operation,
    projectedTurnId,
    runtimeTurnId ?? null,
  ])}`;
}

function deriveToolLifecycleStatus(
  activityKind: OrchestrationThreadActivity["kind"],
  payload: Record<string, unknown> | null,
): SynaraMcpToolStatus | undefined {
  if (!isRenderableToolLifecycleActivity(activityKind)) return undefined;
  if (isFailedToolLifecyclePayload(payload)) return "failed";
  if (isCancelledToolLifecyclePayload(payload)) return "cancelled";
  return activityKind === "tool.completed" ? "completed" : "running";
}

function deriveWorkLogLiveActivity(
  activity: OrchestrationThreadActivity,
  payload: Record<string, unknown> | null,
  entry: WorkLogEntry,
): WorkLogLiveActivity | undefined {
  if (!isRenderableToolLifecycleActivity(activity.kind)) {
    return undefined;
  }

  const data = asRecord(payload?.data);
  const stateRecord = asRecord(data?.state);
  const rawOutput = asRecord(data?.rawOutput);
  const rawStatus = [payload?.status, data?.status, stateRecord?.status, rawOutput?.status].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  const normalizedStatus = rawStatus?.trim().toLowerCase();
  const state: WorkLogLiveActivityState = isFailedToolLifecyclePayload(payload)
    ? "failed"
    : isCancelledToolLifecyclePayload(payload)
      ? "cancelled"
      : activity.kind === "tool.completed" ||
          (normalizedStatus &&
            ["completed", "complete", "success", "succeeded"].includes(normalizedStatus))
        ? "completed"
        : "running_tool";
  const detail =
    asTrimmedString(data?.summary) ??
    (activity.kind === "tool.updated"
      ? asTrimmedString(payload?.detail)
      : state === "failed" || state === "cancelled"
        ? (entry.detail ?? null)
        : null);
  const progress = deriveWorkLogLiveActivityProgress(payload, data);
  const elapsedSeconds = firstFiniteNumber(payload?.elapsedSeconds, data?.elapsedSeconds);
  // Updated-in-place rows keep their first createdAt; the server stamps when
  // the latest update arrived.
  const updatedAt = asTrimmedString(payload?.lastActivityAt);
  const lastActivityAt =
    updatedAt !== null && !Number.isNaN(Date.parse(updatedAt)) ? updatedAt : activity.createdAt;

  return {
    state,
    label: entry.toolTitle ?? entry.label,
    lastActivityAt,
    ...(activity.kind === "tool.started" ? { startedAt: activity.createdAt } : {}),
    ...(detail ? { detail } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(elapsedSeconds !== undefined ? { elapsedSeconds } : {}),
  };
}

function deriveWorkLogLiveActivityProgress(
  payload: Record<string, unknown> | null,
  data: Record<string, unknown> | null,
): number | undefined {
  const progress = firstFiniteNumber(payload?.progress, data?.progress);
  if (progress !== undefined) {
    return progress;
  }

  const percent = firstFiniteNumber(data?.percent);
  return percent === undefined ? undefined : percent / 100;
}

function isFailedToolLifecyclePayload(payload: Record<string, unknown> | null): boolean {
  const data = asRecord(payload?.data);
  const state = asRecord(data?.state);
  const rawOutput = asRecord(data?.rawOutput);
  const statuses = [payload?.status, data?.status, state?.status, rawOutput?.status];
  if (
    statuses.some(
      (status) =>
        typeof status === "string" && ["error", "failed", "failure"].includes(status.toLowerCase()),
    )
  ) {
    return true;
  }
  return [
    payload?.isError,
    payload?.is_error,
    data?.isError,
    data?.is_error,
    rawOutput?.isError,
    rawOutput?.is_error,
  ].some((flag) => flag === true || flag === 1 || flag === "true");
}

function isCancelledToolLifecyclePayload(payload: Record<string, unknown> | null): boolean {
  const data = asRecord(payload?.data);
  const state = asRecord(data?.state);
  const rawOutput = asRecord(data?.rawOutput);
  return [payload?.status, data?.status, state?.status, rawOutput?.status].some(
    (status) =>
      typeof status === "string" &&
      ["cancelled", "canceled", "declined", "interrupted", "killed", "stopped", "aborted"].includes(
        status.trim().toLowerCase(),
      ),
  );
}

/** The call ended because the user declined it (an approval answered "decline"). */
function isDeclinedToolLifecyclePayload(payload: Record<string, unknown> | null): boolean {
  const data = asRecord(payload?.data);
  const state = asRecord(data?.state);
  const rawOutput = asRecord(data?.rawOutput);
  return [payload?.status, data?.status, state?.status, rawOutput?.status].some(
    (status) => typeof status === "string" && status.trim().toLowerCase() === "declined",
  );
}

function summarizeToolPayloadOutput(payload: Record<string, unknown> | null): string | null {
  const data = asRecord(payload?.data);
  return summarizeToolRawOutput(data?.rawOutput) ?? null;
}

function extractCollabTaskOutputDetail(payload: Record<string, unknown> | null): string | null {
  if (extractWorkLogItemType(payload) !== "collab_agent_tool_call") {
    return null;
  }
  const data = asRecord(payload?.data);
  const item = collabPayloadItem(payload);
  const state = asRecord(data?.state) ?? asRecord(item?.state);
  const candidates = [
    state?.output,
    data?.output,
    item?.output,
    data?.rawOutput,
    data?.result,
    item?.result,
  ];
  for (const candidate of candidates) {
    const normalized = extractCollabTaskText(candidate);
    if (normalized) {
      return normalized;
    }
  }
  return null;
}

function extractCollabActionTitle(payload: Record<string, unknown> | null): string | null {
  if (extractWorkLogItemType(payload) !== "collab_agent_tool_call") {
    return null;
  }
  const item = collabPayloadItem(payload);
  const input = asRecord(item?.input);
  const state = asRecord(item?.state);
  const candidates = [
    state?.title,
    item?.title,
    payload?.title,
    input?.description,
    item?.description,
  ];
  for (const candidate of candidates) {
    const title = asTrimmedString(candidate);
    if (title && !isGenericToolTitle(title)) {
      return title.length > 120 ? `${title.slice(0, 117).trimEnd()}...` : title;
    }
  }
  return null;
}

function extractCollabTaskText(value: unknown): string | null {
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => extractCollabTaskText(entry))
      .filter((entry): entry is string => entry !== null);
    return parts.length > 0 ? parts.join("\n") : null;
  }
  const direct = normalizeCollabTaskOutput(asTrimmedString(value));
  if (direct) {
    return direct;
  }
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  return (
    extractCollabTaskText(record.content) ??
    extractCollabTaskText(record.text) ??
    extractCollabTaskText(record.output) ??
    extractCollabTaskText(record.result)
  );
}

function normalizeCollabTaskOutput(value: string | null): string | null {
  const output = value ? stripTrailingExitCode(value).output : null;
  if (!output) {
    return null;
  }
  const taskResultMatch = /<task_result>\s*([\s\S]*?)\s*<\/task_result>/i.exec(output);
  if (taskResultMatch?.[1]) {
    return taskResultMatch[1].trim() || null;
  }
  const unwrappedTask = output
    .replace(/^<task\b[^>]*>\s*/i, "")
    .replace(/\s*<\/task>\s*$/i, "")
    .trim();
  return (unwrappedTask || output).trim() || null;
}

function collapseDerivedWorkLogEntries(
  entries: ReadonlyArray<DerivedWorkLogEntry>,
): DerivedWorkLogEntry[] {
  const collapsed: DerivedWorkLogEntry[] = [];
  // Tools that carry a unique tool-call id (collapseKey "tool:<id>") merge by that
  // id regardless of position. This is what fixes providers that emit every tool's
  // started event before any of their completed events — Claude's parallel tool
  // calls — which the adjacency-only path below renders as a started row plus a
  // separate completed row. The id is unique per call, so distinct calls of the
  // same tool never merge into each other.
  const stableToolIndexByKey = new Map<string, number>();
  // Older servers included the current observation sequence in recovery ids,
  // so the same repair could be persisted more than once while projections
  // converged. Preserve the first row for each semantic repair and hide only
  // exact repeats; different turns and runtime realignments remain independently
  // visible.
  const seenRuntimeReconciliationKeys = new Set<string>();
  // Task-list snapshots (collapseKey "taskList:<turnId>") fold into one row per
  // turn: each update replaces the row's content while the row itself stays
  // anchored at the first update's position, so the transcript shows a single
  // progressing checklist row instead of one "Tasks updated" row per snapshot.
  // Authentication uses the same replacement rule for its latest provider state.
  const snapshotIndexByKey = new Map<string, number>();
  for (const entry of entries) {
    const runtimeReconciliationKey = entry.collapseKey?.startsWith("provider-runtime-reconcile:")
      ? entry.collapseKey
      : undefined;
    if (runtimeReconciliationKey !== undefined) {
      if (seenRuntimeReconciliationKeys.has(runtimeReconciliationKey)) {
        continue;
      }
      seenRuntimeReconciliationKeys.add(runtimeReconciliationKey);
    }
    const snapshotKey =
      entry.collapseKey?.startsWith("taskList:") || entry.collapseKey?.startsWith("auth:")
        ? entry.collapseKey
        : undefined;
    if (snapshotKey !== undefined) {
      const existingIndex = snapshotIndexByKey.get(snapshotKey);
      if (existingIndex !== undefined) {
        collapsed[existingIndex] = mergeSnapshotEntries(collapsed[existingIndex]!, entry);
        continue;
      }
      snapshotIndexByKey.set(snapshotKey, collapsed.length);
      collapsed.push(entry);
      continue;
    }
    const previous = collapsed.at(-1);
    if (previous && shouldCollapseRuntimeWarningEntries(previous, entry)) {
      collapsed[collapsed.length - 1] = mergeRuntimeWarningEntries(previous, entry);
      continue;
    }
    if (previous && shouldCollapseContextCompactionEntries(previous, entry)) {
      collapsed[collapsed.length - 1] = mergeDerivedWorkLogEntries(previous, entry);
      continue;
    }
    const stableToolKey =
      entry.collapseKey?.startsWith("tool:") &&
      isRenderableToolLifecycleActivity(entry.activityKind)
        ? entry.collapseKey
        : undefined;
    if (stableToolKey !== undefined) {
      const existingIndex = stableToolIndexByKey.get(stableToolKey);
      if (existingIndex !== undefined) {
        collapsed[existingIndex] = mergeDerivedWorkLogEntries(collapsed[existingIndex]!, entry);
        continue;
      }
    }
    if (previous && shouldCollapseToolLifecycleEntries(previous, entry)) {
      collapsed[collapsed.length - 1] = mergeDerivedWorkLogEntries(previous, entry);
      if (stableToolKey !== undefined) {
        stableToolIndexByKey.set(stableToolKey, collapsed.length - 1);
      }
      continue;
    }
    collapsed.push(entry);
    if (stableToolKey !== undefined) {
      stableToolIndexByKey.set(stableToolKey, collapsed.length - 1);
    }
  }
  return collapsed;
}

function shouldCollapseRuntimeWarningEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): boolean {
  if (previous.activityKind !== "runtime.warning" || next.activityKind !== "runtime.warning") {
    return false;
  }
  if (previous.turnId !== next.turnId) {
    return false;
  }
  return (
    normalizeToolTextForComparison(previous.label) === normalizeToolTextForComparison(next.label) &&
    normalizeToolTextForComparison(
      previous.runtimeWarningMessage ?? previous.detail ?? previous.preview ?? "",
    ) ===
      normalizeToolTextForComparison(
        next.runtimeWarningMessage ?? next.detail ?? next.preview ?? "",
      )
  );
}

function mergeRuntimeWarningEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): DerivedWorkLogEntry {
  const repeatCount = (previous.runtimeWarningRepeatCount ?? 1) + 1;
  const runtimeWarningMessage =
    next.runtimeWarningMessage ??
    previous.runtimeWarningMessage ??
    next.detail ??
    next.preview ??
    previous.detail ??
    previous.preview;
  const repeatPreview = runtimeWarningMessage
    ? `${repeatCount} notices - ${runtimeWarningMessage}`
    : `${repeatCount} notices`;
  return {
    ...previous,
    ...next,
    id: previous.id,
    createdAt: previous.createdAt,
    ...(previous.sequence !== undefined ? { sequence: previous.sequence } : {}),
    runtimeWarningRepeatCount: repeatCount,
    ...(runtimeWarningMessage ? { runtimeWarningMessage } : {}),
    detail: repeatPreview,
    preview: repeatPreview,
  };
}

// Authentication and task-list snapshots supersede earlier content wholesale. Task providers
// resend the full checklist, so keep the newest content while preserving the
// first row's id and createdAt: the id keeps React rows stable across updates
// and the createdAt keeps the row anchored where the checklist first appeared.
// A snapshot without readable tasks (explicit clear, or an unreadable payload)
// carries no progress copy, so it must not overwrite a progressed row with the
// generic "Tasks updated" label — keep the previous row's content instead.
function mergeSnapshotEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): DerivedWorkLogEntry {
  if (previous.taskListHasTasks && !next.taskListHasTasks) {
    return previous;
  }
  return {
    ...next,
    id: previous.id,
    createdAt: previous.createdAt,
    ...(previous.sequence !== undefined ? { sequence: previous.sequence } : {}),
  };
}

// Ingestion emits compaction progress ("Compacting context") and its
// terminal row ("Context compacted" / "... failed" / "... manually") as separate
// activities; fold the terminal row into the in-progress one so the work log
// shows a single resolving compaction entry instead of a stale spinner row.
function isContextCompactionProgressLabel(label: string): boolean {
  // Keep resolving progress rows persisted by older servers, too.
  return label === "Compacting context" || label === "Compacting conversation...";
}

function shouldCollapseContextCompactionEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): boolean {
  if (
    previous.activityKind !== "context-compaction" ||
    next.activityKind !== "context-compaction"
  ) {
    return false;
  }
  if (previous.turnId !== next.turnId) {
    return false;
  }
  // Only merge into a row that is still in progress; a terminal row belongs to
  // an earlier compaction and must not swallow the next one's progress row.
  return isContextCompactionProgressLabel(previous.label);
}

function shouldCollapseToolLifecycleEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): boolean {
  if (!isRenderableToolLifecycleActivity(previous.activityKind)) {
    return false;
  }
  if (!isRenderableToolLifecycleActivity(next.activityKind)) {
    return false;
  }
  if (previous.activityKind === "tool.completed") {
    return false;
  }
  if (previous.suppressStandaloneCommandStart && next.toolCallId === undefined) {
    return false;
  }
  if (previous.collapseKey !== undefined && previous.collapseKey === next.collapseKey) {
    if (previous.collapseKey.startsWith("tool:")) {
      return true;
    }
    if (!areToolLifecycleChangedFilesCompatible(previous.changedFiles, next.changedFiles)) {
      return false;
    }
    return areToolLifecycleCommandsCompatible(previous.collapseCommand, next.collapseCommand);
  }
  return (
    previous.toolCallId !== undefined &&
    next.toolCallId === undefined &&
    previous.itemType === next.itemType &&
    normalizeCompactToolLabel(previous.toolTitle ?? previous.label) ===
      normalizeCompactToolLabel(next.toolTitle ?? next.label) &&
    areToolLifecycleChangedFilesCompatible(previous.changedFiles, next.changedFiles) &&
    areToolLifecycleCommandsCompatible(previous.collapseCommand, next.collapseCommand)
  );
}

function mergeDerivedWorkLogEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): DerivedWorkLogEntry {
  const changedFiles = mergeChangedFiles(previous.changedFiles, next.changedFiles);
  const detail = next.detail ?? previous.detail;
  const command = next.command ?? previous.command;
  const rawCommand = next.rawCommand ?? previous.rawCommand;
  const preview = next.preview ?? previous.preview;
  // A progress update (projected as a generic MCP tool call that only names the
  // tool) refreshes a command, subagent or other tool row's live state; it must
  // not replace what that row says it is doing ("Running …", the task title).
  const preservePreviousToolSemantics =
    next.activityKind === "tool.updated" &&
    next.itemType === "mcp_tool_call" &&
    previous.itemType !== undefined &&
    previous.itemType !== "mcp_tool_call";
  const toolTitle = preservePreviousToolSemantics
    ? (previous.toolTitle ?? next.toolTitle)
    : mergeWorkLogToolTitle(previous, next);
  const itemType = preservePreviousToolSemantics
    ? previous.itemType
    : (next.itemType ?? previous.itemType);
  const requestKind = preservePreviousToolSemantics
    ? previous.requestKind
    : (next.requestKind ?? previous.requestKind);
  const subagents = next.subagents ?? previous.subagents;
  const subagentAction = next.subagentAction ?? previous.subagentAction;
  const synaraThreadCreation = next.synaraThreadCreation ?? previous.synaraThreadCreation;
  const canvasTurn = next.canvasTurn ?? previous.canvasTurn;
  const collapseKey = next.collapseKey ?? previous.collapseKey;
  const toolName = next.toolName ?? previous.toolName;
  const mcpServer = next.mcpServer ?? previous.mcpServer;
  const nestedToolCalls = next.nestedToolCalls ?? previous.nestedToolCalls;
  const toolCallId = next.toolCallId ?? previous.toolCallId;
  const preservePreviousTerminalState =
    previous.liveActivity !== undefined &&
    !isInProgressLiveActivityState(previous.liveActivity.state) &&
    next.liveActivity !== undefined &&
    isInProgressLiveActivityState(next.liveActivity.state);
  const toolStatus = preservePreviousTerminalState
    ? previous.toolStatus
    : (next.toolStatus ?? previous.toolStatus);
  const liveActivity = mergeWorkLogLiveActivity(previous.liveActivity, next.liveActivity);
  const toolDetails = mergeWorkLogToolDetails(previous.toolDetails, next.toolDetails);
  // Keep the visual anchor below, but let the latest known turn own lifecycle
  // settlement and live composer state when a background tool spans turns.
  const turnId = next.turnId ?? previous.turnId;
  return {
    ...previous,
    ...next,
    label: preservePreviousToolSemantics ? previous.label : next.label,
    labelTranslation: preservePreviousToolSemantics
      ? previous.labelTranslation
      : next.labelTranslation,
    toolTitlePresentation:
      toolTitle === next.toolTitle ? next.toolTitlePresentation : previous.toolTitlePresentation,
    id: previous.id,
    createdAt: previous.createdAt,
    ...(previous.sequence !== undefined ? { sequence: previous.sequence } : {}),
    ...(turnId !== undefined ? { turnId } : {}),
    ...(detail ? { detail } : {}),
    ...(command ? { command } : {}),
    ...(rawCommand ? { rawCommand } : {}),
    ...(preview ? { preview } : {}),
    ...(changedFiles.length > 0 ? { changedFiles } : {}),
    ...(toolTitle ? { toolTitle } : {}),
    ...(itemType ? { itemType } : {}),
    ...(requestKind ? { requestKind } : {}),
    ...(subagents ? { subagents } : {}),
    ...(subagentAction ? { subagentAction } : {}),
    ...(synaraThreadCreation ? { synaraThreadCreation } : {}),
    ...(canvasTurn ? { canvasTurn } : {}),
    ...(collapseKey ? { collapseKey } : {}),
    ...(toolName ? { toolName } : {}),
    ...(mcpServer ? { mcpServer } : {}),
    ...(nestedToolCalls ? { nestedToolCalls } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(toolStatus ? { toolStatus } : {}),
    ...(liveActivity ? { liveActivity } : {}),
    ...(toolDetails ? { toolDetails } : {}),
  };
}

function mergeWorkLogLiveActivity(
  previous: WorkLogLiveActivity | undefined,
  next: WorkLogLiveActivity | undefined,
): WorkLogLiveActivity | undefined {
  if (!previous) return next;
  if (!next) return previous;
  if (!isInProgressLiveActivityState(previous.state) && isInProgressLiveActivityState(next.state)) {
    return {
      ...previous,
      ...(next.detail || previous.detail ? { detail: next.detail ?? previous.detail } : {}),
      ...(next.progress !== undefined || previous.progress !== undefined
        ? { progress: next.progress ?? previous.progress }
        : {}),
    };
  }
  const startedAt = previous.startedAt ?? next.startedAt;
  const lifecycleElapsedSeconds = startedAt
    ? (Date.parse(next.lastActivityAt) - Date.parse(startedAt)) / 1_000
    : undefined;
  const activityDeltaSeconds =
    (Date.parse(next.lastActivityAt) - Date.parse(previous.lastActivityAt)) / 1_000;
  const carriedElapsedSeconds =
    next.elapsedSeconds === undefined &&
    previous.elapsedSeconds !== undefined &&
    Number.isFinite(activityDeltaSeconds)
      ? previous.elapsedSeconds + Math.max(0, activityDeltaSeconds)
      : previous.elapsedSeconds;
  const elapsedCandidates = [
    lifecycleElapsedSeconds,
    next.elapsedSeconds,
    carriedElapsedSeconds,
  ].filter((value): value is number => value !== undefined && Number.isFinite(value));
  const terminalElapsedSeconds =
    next.state === "completed" || next.state === "failed" || next.state === "cancelled"
      ? elapsedCandidates.length > 0
        ? Math.max(0, ...elapsedCandidates)
        : undefined
      : undefined;
  return {
    state: next.state,
    label: next.label || previous.label,
    lastActivityAt: next.lastActivityAt,
    ...(startedAt ? { startedAt } : {}),
    ...(next.detail || previous.detail ? { detail: next.detail ?? previous.detail } : {}),
    ...(next.progress !== undefined || previous.progress !== undefined
      ? { progress: next.progress ?? previous.progress }
      : {}),
    ...(terminalElapsedSeconds !== undefined
      ? { elapsedSeconds: terminalElapsedSeconds }
      : next.elapsedSeconds !== undefined || carriedElapsedSeconds !== undefined
        ? { elapsedSeconds: next.elapsedSeconds ?? carriedElapsedSeconds }
        : {}),
  };
}

function reconcileSettledLiveActivities(
  entries: ReadonlyArray<DerivedWorkLogEntry>,
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
  options: {
    activeTurnId?: TurnId | null;
    activeTurnStartedAt?: string | null;
    latestTurnState?: OrchestrationLatestTurnState | null;
    latestTurnCompletedAt?: string | null;
  },
): DerivedWorkLogEntry[] {
  const terminalByTurnId = new Map<
    TurnId | string,
    {
      state: Extract<WorkLogLiveActivityState, "completed" | "failed" | "cancelled">;
      settledAt: string;
    }
  >();
  for (const activity of activities) {
    if (activity.turnId === null) {
      continue;
    }
    if (activity.kind === "turn.aborted") {
      terminalByTurnId.set(activity.turnId, {
        state: "cancelled",
        settledAt: activity.createdAt,
      });
    } else if (activity.kind === "turn.completed") {
      terminalByTurnId.set(activity.turnId, {
        state: activity.tone === "error" ? "failed" : "completed",
        settledAt: activity.createdAt,
      });
    }
  }

  const latestTerminalState =
    options.latestTurnState === "completed"
      ? "completed"
      : options.latestTurnState === "error"
        ? "failed"
        : options.latestTurnState === "interrupted"
          ? "cancelled"
          : null;
  // A latest turn the session is still running is not settled, whatever a
  // mid-turn message did to its client-side state.
  if (
    latestTurnId &&
    latestTerminalState &&
    options.latestTurnCompletedAt &&
    options.activeTurnId !== latestTurnId &&
    !terminalByTurnId.has(latestTurnId)
  ) {
    terminalByTurnId.set(latestTurnId, {
      state: latestTerminalState,
      settledAt: options.latestTurnCompletedAt,
    });
  }

  const hasActiveTurnContext = options.activeTurnId !== undefined;
  const activeTurnStartedAtMs = options.activeTurnStartedAt
    ? Date.parse(options.activeTurnStartedAt)
    : Number.NaN;
  return entries.map((entry) => {
    const liveActivity = entry.liveActivity;
    if (!liveActivity || !isInProgressLiveActivityState(liveActivity.state)) {
      return entry;
    }

    const terminal = entry.turnId ? terminalByTurnId.get(entry.turnId) : undefined;
    if (terminal) {
      return {
        ...entry,
        toolStatus:
          terminal.state === "failed"
            ? "failed"
            : terminal.state === "cancelled"
              ? "cancelled"
              : "completed",
        liveActivity: settleWorkLogLiveActivity(liveActivity, terminal.state, terminal.settledAt),
      };
    }

    if (!hasActiveTurnContext) {
      return entry;
    }
    const entryLastActivityAtMs = Date.parse(liveActivity.lastActivityAt);
    const turnlessEntryBelongsToActiveTurn =
      (entry.turnId === undefined || entry.turnId === null) &&
      Number.isFinite(activeTurnStartedAtMs) &&
      Number.isFinite(entryLastActivityAtMs) &&
      entryLastActivityAtMs >= activeTurnStartedAtMs;
    if (
      options.activeTurnId !== null &&
      (entry.turnId === options.activeTurnId || turnlessEntryBelongsToActiveTurn)
    ) {
      return entry;
    }

    const settledState =
      latestTurnId && entry.turnId === latestTurnId && latestTerminalState
        ? latestTerminalState
        : "cancelled";
    return {
      ...entry,
      toolStatus:
        settledState === "failed"
          ? "failed"
          : settledState === "cancelled"
            ? "cancelled"
            : "completed",
      liveActivity: settleWorkLogLiveActivity(
        liveActivity,
        settledState,
        latestTurnId && entry.turnId === latestTurnId && options.latestTurnCompletedAt
          ? options.latestTurnCompletedAt
          : liveActivity.lastActivityAt,
      ),
    };
  });
}

function isInProgressLiveActivityState(state: WorkLogLiveActivityState): boolean {
  return (
    state === "starting" ||
    state === "thinking" ||
    state === "running_tool" ||
    state === "waiting" ||
    state === "streaming"
  );
}

function settleWorkLogLiveActivity(
  activity: WorkLogLiveActivity,
  state: Extract<WorkLogLiveActivityState, "completed" | "failed" | "cancelled">,
  settledAt: string,
): WorkLogLiveActivity {
  const activityAtMs = Date.parse(activity.lastActivityAt);
  const settledAtMs = Date.parse(settledAt);
  const lastActivityAt =
    Number.isFinite(activityAtMs) && Number.isFinite(settledAtMs) && settledAtMs >= activityAtMs
      ? settledAt
      : activity.lastActivityAt;
  return (
    mergeWorkLogLiveActivity(activity, {
      state,
      label: activity.label,
      lastActivityAt,
    }) ?? activity
  );
}

function mergeWorkLogToolTitle(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): string | undefined {
  const previousTitle = previous.toolTitle;
  const nextTitle = next.toolTitle;
  if (!previousTitle || !nextTitle) {
    return nextTitle ?? previousTitle;
  }
  const isAgentTask =
    previous.itemType === "collab_agent_tool_call" || next.itemType === "collab_agent_tool_call";
  if (isAgentTask && !isGenericToolTitle(previousTitle) && isGenericToolTitle(nextTitle)) {
    return previousTitle;
  }
  return nextTitle;
}

function mergeChangedFiles(
  previous: ReadonlyArray<string> | undefined,
  next: ReadonlyArray<string> | undefined,
): string[] {
  const merged = [...(previous ?? []), ...(next ?? [])];
  if (merged.length === 0) {
    return [];
  }
  return [...new Set(merged)];
}

// ACP providers restart their tool-call ids every turn. The server then scopes
// the runtime item id per turn and records the raw id as `providerToolCallId`,
// while the activity data keeps carrying that raw id as `toolCallId`.
function hasTurnScopedProviderToolCallId(payload: Record<string, unknown> | null): boolean {
  return typeof asRecord(payload?.data)?.providerToolCallId === "string";
}

// Keep a stable lifecycle key so providers like Claude can stream many
// in-progress tool deltas without turning each partial update into its own row.
// Globally unique ids merge across turns on purpose (a background command can
// outlive the turn that started it); per-turn ids only identify a call within
// their turn.
function deriveToolLifecycleCollapseKey(
  entry: DerivedWorkLogEntry,
  turnScopedToolCallId = false,
): string | undefined {
  if (!isRenderableToolLifecycleActivity(entry.activityKind)) {
    return undefined;
  }
  if (entry.toolCallId) {
    return turnScopedToolCallId && entry.turnId
      ? `tool:${entry.turnId}\u001f${entry.toolCallId}`
      : `tool:${entry.toolCallId}`;
  }
  const normalizedLabel = normalizeCompactToolLabel(entry.toolTitle ?? entry.label);
  const itemType = entry.itemType ?? "";
  const requestKind = entry.requestKind ?? "";
  const toolName = entry.toolName ?? "";
  const command = normalizeCompactToolLabel(entry.command ?? "");
  const detailHint = normalizeCompactToolLabel(extractDetailCollapseHint(entry.detail));
  if (
    normalizedLabel.length === 0 &&
    itemType.length === 0 &&
    requestKind.length === 0 &&
    toolName.length === 0 &&
    detailHint.length === 0
  ) {
    return command.length > 0 ? `command-only${"\u001f"}${command}` : undefined;
  }
  return [itemType, normalizedLabel, requestKind, toolName, detailHint].join("\u001f");
}

function isRenderableToolLifecycleActivity(
  kind: OrchestrationThreadActivity["kind"],
): kind is "tool.started" | "tool.updated" | "tool.completed" {
  return kind === "tool.started" || kind === "tool.updated" || kind === "tool.completed";
}

function deriveToolLifecycleCollapseCommand(entry: DerivedWorkLogEntry): string | undefined {
  const command = normalizeCompactToolLabel(entry.command ?? "");
  return command.length > 0 ? command : undefined;
}

function areToolLifecycleCommandsCompatible(
  previous: string | undefined,
  next: string | undefined,
): boolean {
  if (!previous || !next) {
    return true;
  }
  return previous === next || previous.startsWith(next) || next.startsWith(previous);
}

function areToolLifecycleChangedFilesCompatible(
  previous: ReadonlyArray<string> | undefined,
  next: ReadonlyArray<string> | undefined,
): boolean {
  if (!previous?.length || !next?.length) {
    return true;
  }
  const nextSet = new Set(next);
  return previous.some((path) => nextSet.has(path));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asComputerPermissions(value: unknown): readonly ComputerPermission[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is ComputerPermission =>
      entry === "accessibility" || entry === "screenRecording",
  );
}

function asComputerBuildSignature(value: unknown): ComputerBuildSignature | undefined {
  return value === "adhoc" || value === "signed" ? value : undefined;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstFiniteNumber(...values: unknown[]): number | undefined {
  return values.find(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  );
}

function normalizeCollabIdentifier(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  return value.trim().toLowerCase().replaceAll("_", "").replaceAll("-", "");
}

function collabPayloadItem(
  payload: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const data = asRecord(payload?.data);
  return asRecord(data?.item) ?? data;
}

function inferSubagentActionTool(item: Record<string, unknown> | null): string | null {
  const directTool = asTrimmedString(item?.tool ?? item?.name);
  if (directTool) {
    return directTool;
  }

  const normalizedType = normalizeCollabIdentifier(asTrimmedString(item?.type));
  if (!normalizedType) {
    return null;
  }
  if (normalizedType.includes("spawn")) return "spawnAgent";
  if (normalizedType.includes("wait")) return "waitAgent";
  if (normalizedType.includes("close")) return "closeAgent";
  if (normalizedType.includes("resume")) return "resumeAgent";
  if (normalizedType.includes("interaction")) return "sendInput";
  return "spawnAgent";
}

function summarizeSubagentAction(tool: string, count: number, translate?: typeof t): string {
  const normalizedTool = normalizeCollabIdentifier(tool) ?? "";
  const effectiveCount = Math.max(1, count);
  if (translate) {
    const messageKeys: Record<string, string> = {
      spawnagent: "chat:subagentsSpawning",
      wait: "chat:subagentsWaiting",
      waitagent: "chat:subagentsWaiting",
      closeagent: "chat:subagentsClosing",
      resumeagent: "chat:subagentsResuming",
      sendinput: "chat:subagentsUpdating",
    };
    const messageKey = messageKeys[normalizedTool];
    return messageKey
      ? translate(messageKey, { count: effectiveCount })
      : effectiveCount === 1
        ? translate("chat:agentActivity")
        : translate("chat:agentActivity2", { value0: effectiveCount });
  }
  // Source wording is used by lifecycle classification, before UI localization.
  const noun = pluralize(effectiveCount, "agent");
  switch (normalizedTool) {
    case "spawnagent":
      return `Spawning ${effectiveCount} ${noun}`;
    case "wait":
    case "waitagent":
      return `Waiting on ${effectiveCount} ${noun}`;
    case "closeagent":
      return `Closing ${effectiveCount} ${noun}`;
    case "resumeagent":
      return `Resuming ${effectiveCount} ${noun}`;
    case "sendinput":
      return `Updating ${noun}`;
    default:
      return effectiveCount === 1 ? "Agent activity" : `Agent activity (${effectiveCount})`;
  }
}

function extractCollabAction(
  payload: Record<string, unknown> | null,
  subagents: ReadonlyArray<WorkLogSubagent>,
): (WorkLogSubagentAction & { count: number }) | undefined {
  const itemType = extractWorkLogItemType(payload);
  if (itemType !== "collab_agent_tool_call") {
    return undefined;
  }

  const item = collabPayloadItem(payload);
  const itemInput = asRecord(item?.input);
  const tool = inferSubagentActionTool(item);
  const status = asTrimmedString(item?.status ?? payload?.status) ?? "in_progress";
  const model = asTrimmedString(
    item?.model ??
      item?.modelName ??
      item?.model_name ??
      item?.requestedModel ??
      item?.requested_model,
  );
  const prompt = asTrimmedString(
    item?.prompt ?? item?.task ?? item?.message ?? itemInput?.prompt ?? itemInput?.description,
  );
  const agentStates = decodeSubagentAgentStates(item);
  const receiverThreadIds = decodeSubagentReceiverThreadIds(item);
  const count = Math.max(
    subagents.length,
    receiverThreadIds.length,
    Object.keys(agentStates).length,
  );

  if (!tool && !model && !prompt && count === 0) {
    return undefined;
  }

  return {
    tool: tool ?? "spawnAgent",
    status,
    summaryText: summarizeSubagentAction(tool ?? "spawnAgent", count),
    count,
    ...(model ? { model } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

function extractCollabSubagents(
  payload: Record<string, unknown> | null,
): ReadonlyArray<WorkLogSubagent> {
  const itemType = extractWorkLogItemType(payload);
  if (itemType !== "collab_agent_tool_call") {
    return [];
  }

  const item = collabPayloadItem(payload);
  if (!item) {
    return [];
  }

  const receiverThreadIds = decodeSubagentReceiverThreadIds(item);
  const receiverAgents = decodeSubagentReceiverAgents(item, receiverThreadIds).map((agent) => {
    const receiverAgent: WorkLogSubagent = {
      threadId: agent.providerThreadId,
      providerThreadId: agent.providerThreadId,
    };
    if (agent.agentId) receiverAgent.agentId = agent.agentId;
    if (agent.nickname) receiverAgent.nickname = agent.nickname;
    if (agent.role) receiverAgent.role = agent.role;
    if (agent.model) receiverAgent.model = agent.model;
    if (agent.effort) receiverAgent.effort = agent.effort;
    if (agent.background) receiverAgent.background = agent.background;
    if (agent.prompt) receiverAgent.prompt = agent.prompt;
    return receiverAgent;
  });

  const agentStates = decodeSubagentAgentStates(item);
  if (receiverAgents.length > 0 || Object.keys(agentStates).length > 0) {
    const mergedByThreadId = new Map<string, WorkLogSubagent>();
    for (const agent of receiverAgents) {
      mergedByThreadId.set(agent.threadId, agent);
    }
    for (const [threadId, state] of Object.entries(agentStates)) {
      const previous = mergedByThreadId.get(threadId);
      mergedByThreadId.set(threadId, {
        threadId,
        providerThreadId: previous?.providerThreadId ?? threadId,
        ...previous,
        ...(state.agentId ? { agentId: state.agentId } : {}),
        ...(state.nickname ? { nickname: state.nickname } : {}),
        ...(state.role ? { role: state.role } : {}),
        ...(state.model ? { model: state.model } : {}),
        ...(state.prompt ? { prompt: state.prompt } : {}),
        ...(state.status ? { rawStatus: state.status } : {}),
        ...(state.message ? { latestUpdate: state.message } : {}),
      });
    }
    return [...mergedByThreadId.values()];
  }

  const singularThreadId =
    receiverThreadIds[0] ??
    asTrimmedString(
      item.receiverThreadId ?? item.receiver_thread_id ?? item.threadId ?? item.thread_id,
    );
  if (!singularThreadId) {
    const fallbackIdentity = extractSubagentIdentityHints(item).find(
      (entry) => entry.providerThreadId !== undefined,
    );
    if (!fallbackIdentity?.providerThreadId) {
      return [];
    }
    return [
      {
        threadId: fallbackIdentity.providerThreadId,
        providerThreadId: fallbackIdentity.providerThreadId,
        ...(fallbackIdentity.agentId ? { agentId: fallbackIdentity.agentId } : {}),
        ...(fallbackIdentity.nickname ? { nickname: fallbackIdentity.nickname } : {}),
        ...(fallbackIdentity.role ? { role: fallbackIdentity.role } : {}),
        ...(fallbackIdentity.model ? { model: fallbackIdentity.model } : {}),
        ...(fallbackIdentity.effort ? { effort: fallbackIdentity.effort } : {}),
        ...(fallbackIdentity.background ? { background: fallbackIdentity.background } : {}),
        ...(fallbackIdentity.prompt ? { prompt: fallbackIdentity.prompt } : {}),
        ...(fallbackIdentity.status ? { rawStatus: fallbackIdentity.status } : {}),
        ...(fallbackIdentity.message ? { latestUpdate: fallbackIdentity.message } : {}),
      },
    ];
  }
  return [
    {
      threadId: singularThreadId,
      providerThreadId: singularThreadId,
      agentId:
        asTrimmedString(item.agentId ?? item.agent_id ?? item.newAgentId ?? item.new_agent_id) ??
        undefined,
      nickname:
        asTrimmedString(
          item.newAgentNickname ??
            item.new_agent_nickname ??
            item.agentNickname ??
            item.agent_nickname ??
            item.receiverAgentNickname ??
            item.receiver_agent_nickname,
        ) ?? undefined,
      role:
        asTrimmedString(
          item.receiverAgentRole ??
            item.receiver_agent_role ??
            item.newAgentRole ??
            item.new_agent_role ??
            item.agentRole ??
            item.agent_role ??
            item.agentType ??
            item.agent_type,
        ) ?? undefined,
      model:
        asTrimmedString(
          item.model ??
            item.modelName ??
            item.model_name ??
            item.requestedModel ??
            item.requested_model,
        ) ?? undefined,
      effort: asTrimmedString(item.effort) ?? undefined,
      background: item.background === true ? true : undefined,
      prompt: asTrimmedString(item.prompt ?? item.task ?? item.message) ?? undefined,
    },
  ];
}

function normalizeCommandValue(value: unknown): string | null {
  const direct = asTrimmedString(value);
  if (direct) {
    return direct;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const parts = value
    .map((entry) => asTrimmedString(entry))
    .filter((entry): entry is string => entry !== null);
  return parts.length > 0 ? parts.join(" ") : null;
}

function asCommandArgumentRecord(value: unknown): Record<string, unknown> | null {
  const direct = asRecord(value);
  if (direct) {
    return direct;
  }
  const text = asTrimmedString(value);
  if (!text || !text.startsWith("{")) {
    return null;
  }
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

function isCommandLikeDetail(payload: Record<string, unknown> | null): boolean {
  if (!payload) {
    return false;
  }
  const itemType = extractWorkLogItemType(payload);
  if (itemType === "command_execution") {
    return true;
  }
  const requestKind = extractWorkLogRequestKind(payload);
  if (requestKind === "command") {
    return true;
  }
  const normalizedTitle = normalizeCompactToolLabel(asTrimmedString(payload.title) ?? "");
  return normalizedTitle === "Ran command" || normalizedTitle === "Command run";
}

interface CommandAction {
  type: string;
  command?: string;
  name?: string;
  path?: string;
  query?: string;
}

interface CommandActionDisplay {
  title: string;
  preview?: string;
}

function makeCommandActionDisplay(
  title: string,
  preview: string | undefined,
): CommandActionDisplay {
  return preview === undefined ? { title } : { title, preview };
}

function extractToolCommand(
  payload: Record<string, unknown> | null,
  commandAction: CommandAction | null = extractPrimaryCommandAction(payload),
): { command: string | null; rawCommand: string | null } {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const itemResult = asRecord(item?.result);
  const itemInput = asRecord(item?.input);
  const itemArguments = asCommandArgumentRecord(item?.arguments ?? item?.args ?? item?.params);
  const itemCall = asRecord(item?.call);
  const itemFunction = asRecord(item?.function);
  const dataInput = asRecord(data?.input);
  const dataArguments = asCommandArgumentRecord(data?.arguments ?? data?.args ?? data?.params);
  const rawInput = asCommandArgumentRecord(data?.rawInput);
  if (hasTurnScopedProviderToolCallId(payload)) {
    // Older ACP events copied backticked read/search targets into data.command.
    // Sparse starts may omit the kind before a typed completion arrives.
    const kind = data?.kind;
    const legacyTarget =
      /^(?:read(?:ing)?|find(?:ing)?|found|search(?:ing|ed)?)\s+`([^`]+)`/iu.exec(
        asTrimmedString(payload?.title) ?? "",
      )?.[1];
    const hasLegacyTitleCommand =
      (kind === undefined || kind === "other") &&
      legacyTarget !== undefined &&
      asTrimmedString(data?.command) === legacyTarget.trim() &&
      !normalizeCommandValue(rawInput?.command) &&
      !normalizeCommandValue(rawInput?.cmd) &&
      !asTrimmedString(rawInput?.executable);
    if (kind === "read" || kind === "search" || hasLegacyTitleCommand) {
      return { command: null, rawCommand: null };
    }
  }
  const detailCommand =
    isCommandLikeDetail(payload) && typeof payload?.detail === "string"
      ? stripTrailingExitCode(payload.detail).output
      : null;
  const rawCommandCandidates = [
    item?.command,
    item?.cmd,
    itemInput?.command,
    itemInput?.cmd,
    itemArguments?.command,
    itemArguments?.cmd,
    itemCall?.command,
    itemCall?.cmd,
    itemFunction?.arguments,
    itemResult?.command,
    itemResult?.cmd,
    data?.command,
    data?.cmd,
    dataInput?.command,
    dataInput?.cmd,
    dataArguments?.command,
    dataArguments?.cmd,
    rawInput?.command,
    rawInput?.cmd,
    item?.text,
    item?.summary,
    detailCommand,
  ];
  const rawCommand =
    rawCommandCandidates
      .map((candidate) => normalizeCommandValue(candidate))
      .find((candidate) => candidate !== null) ?? null;
  const command =
    normalizeCommandValue(commandAction?.command) ??
    rawCommandCandidates
      .map((candidate) => normalizeCommandValue(candidate))
      .find((candidate) => candidate !== null) ??
    null;
  return {
    command,
    rawCommand: rawCommand && rawCommand !== command ? rawCommand : null,
  };
}

function extractToolTitle(payload: Record<string, unknown> | null): string | null {
  return asTrimmedString(payload?.title);
}

function extractPrimaryCommandAction(
  payload: Record<string, unknown> | null,
): CommandAction | null {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const actions = collectCommandActions(payload, data, item);
  for (const action of actions) {
    const actionRecord = asRecord(action);
    if (!actionRecord) {
      continue;
    }
    const type = asTrimmedString(actionRecord.type) ?? "unknown";
    const command = asTrimmedString(actionRecord.command) ?? undefined;
    const name = asTrimmedString(actionRecord.name) ?? undefined;
    const path = asTrimmedString(actionRecord.path) ?? undefined;
    const query = asTrimmedString(actionRecord.query) ?? undefined;
    if (command || name || path || query || type !== "unknown") {
      return {
        type,
        ...(command ? { command } : {}),
        ...(name ? { name } : {}),
        ...(path ? { path } : {}),
        ...(query ? { query } : {}),
      };
    }
  }
  return null;
}

// Codex has emitted commandActions both on the item and on the surrounding raw
// payload; scan the nearby envelopes before falling back to generic command text.
function collectCommandActions(
  payload: Record<string, unknown> | null,
  data: Record<string, unknown> | null,
  item: Record<string, unknown> | null,
): ReadonlyArray<unknown> {
  const candidates = [
    item?.commandActions,
    asCommandArgumentRecord(item?.arguments ?? item?.args ?? item?.params)?.commandActions,
    data?.commandActions,
    asCommandArgumentRecord(data?.arguments ?? data?.args ?? data?.params)?.commandActions,
    asCommandArgumentRecord(data?.rawInput)?.commandActions,
    asCommandArgumentRecord(data?.input)?.commandActions,
    payload?.commandActions,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }
  return [];
}

function deriveCommandActionDisplay(
  action: CommandAction | null,
  activityKind: OrchestrationThreadActivity["kind"],
): CommandActionDisplay | null {
  if (!action) {
    return null;
  }
  const running = activityKind !== "tool.completed";
  switch (normalizeCommandActionType(action.type)) {
    case "read":
    case "readfile":
      return makeCommandActionDisplay(running ? "Reading" : "Read", commandActionTarget(action));
    case "search":
    case "find":
      return makeCommandActionDisplay(
        running ? "Searching" : "Searched",
        commandActionSearchPreview(action),
      );
    case "listfiles":
      return makeCommandActionDisplay(
        running ? "Listing" : "Listed",
        commandActionListPreview(action),
      );
    default:
      return null;
  }
}

function normalizeCommandActionType(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function commandActionTarget(action: CommandAction): string | undefined {
  return action.name ?? compactWorkLogPath(action.path) ?? undefined;
}

function commandActionSearchPreview(action: CommandAction): string | undefined {
  const query = action.query ?? action.name;
  const path = compactWorkLogPath(action.path);
  if (query && path) {
    return `for ${query} in ${path}`;
  }
  if (query) {
    return `for ${query}`;
  }
  if (path) {
    return `in ${path}`;
  }
  return commandActionTarget(action);
}

function commandActionListPreview(action: CommandAction): string | undefined {
  return compactWorkLogPath(action.path) ?? action.name ?? undefined;
}

function compactWorkLogPath(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  if (value === ".") {
    return "current directory";
  }
  if (value === "..") {
    return "parent directory";
  }
  const parts = value.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) {
    return value;
  }
  return parts.slice(-2).join("/");
}

function extractToolName(payload: Record<string, unknown> | null): string | null {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const itemInput = asRecord(item?.input);
  const dataInvocation = asRecord(data?.invocation);
  const itemInvocation = asRecord(item?.invocation);
  // ACP adapters keep the provider-native name in rawInput (e.g. Grok's
  // `read_file` / `bash`); they only promote Computer names to data.toolName.
  const rawInput = asRecord(data?.rawInput);
  const candidates = [
    payload?.toolName,
    data?.toolName,
    data?.tool,
    rawInput?._toolName,
    rawInput?.toolName,
    rawInput?.tool_name,
    dataInvocation?.tool,
    dataInvocation?.toolName,
    item?.toolName,
    item?.tool,
    item?.name,
    itemInvocation?.tool,
    itemInvocation?.toolName,
    itemInput?.toolName,
  ];
  for (const candidate of candidates) {
    const normalized = asTrimmedString(candidate);
    if (normalized) {
      return normalized;
    }
  }
  return null;
}

// OpenCode's Code Mode `execute` tool reports the outer script call only. Its
// provider metadata carries each real MCP call the script made, so the
// transcript can name them instead of repeating "execute".
function extractNestedToolCalls(
  payload: Record<string, unknown> | null,
): ReadonlyArray<WorkLogNestedToolCall> {
  const data = asRecord(payload?.data);
  const state = asRecord(data?.state);
  const metadata = asRecord(state?.metadata) ?? asRecord(data?.metadata);
  const candidates = [metadata?.toolCalls, data?.toolCalls];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) {
      continue;
    }
    const calls: WorkLogNestedToolCall[] = [];
    for (const item of candidate) {
      const record = asRecord(item);
      const tool = asTrimmedString(record?.tool ?? record?.toolName ?? record?.name);
      if (!tool) {
        continue;
      }
      const status = asTrimmedString(record?.status);
      const input = asRecord(record?.input);
      calls.push({
        tool,
        ...(status ? { status } : {}),
        ...(input ? { input } : {}),
      });
    }
    if (calls.length > 0) {
      return calls;
    }
  }
  return [];
}

function isCodeModeToolEntry(toolName: string | null, title: string | null): boolean {
  if (isCodeModeToolName(toolName)) {
    return true;
  }
  const normalizedTitle = title?.toLowerCase().replace(/[^a-z]/g, "") ?? "";
  return normalizedTitle === "execute" || normalizedTitle === "codemode";
}

function isCodeModeGenericTitle(title: string | null): boolean {
  if (!title) {
    return true;
  }
  const normalized = title.toLowerCase().replace(/[^a-z]/g, "");
  return normalized === "execute" || normalized === "codemode" || isGenericToolTitle(title);
}

function humanizeNestedToolName(value: string): string {
  const pair = humanizeMcpToolPair(value);
  if (pair) {
    return pair;
  }
  const words = value.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return words.length === 0 ? value : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

function describeNestedToolCalls(calls: ReadonlyArray<WorkLogNestedToolCall>): string | null {
  const counts = new Map<string, number>();
  for (const call of calls) {
    const label = humanizeNestedToolName(call.tool);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const labels = [...counts.entries()];
  if (labels.length === 0) {
    return null;
  }
  if (labels.length === 1) {
    const [label, count] = labels[0]!;
    return count > 1 ? `${label} ×${count}` : label;
  }
  const visible = labels.slice(0, 2).map(([label]) => label);
  const remaining = labels.slice(2).reduce((total, [, count]) => total + count, 0);
  return remaining > 0 ? `${visible.join(", ")} +${remaining}` : visible.join(", ");
}

function deriveComputerToolDescription(
  input: {
    activity: OrchestrationThreadActivity;
    payload: Record<string, unknown> | null;
    toolName: string | null;
    title: string | null;
  },
  translate: typeof t = sourceTranslate,
) {
  if (input.payload?.approvalScope === "computer-foreground") {
    return {
      summary: translate(
        input.activity.kind === "approval.requested"
          ? "chat:askedToShowComputerOnScreen"
          : input.payload.decision === "accept"
            ? "chat:computerAllowedOnScreen"
            : input.payload.decision === "decline"
              ? "chat:computerKeptInTheBackground"
              : "chat:onScreenRequestCancelled",
      ),
    };
  }
  if (
    input.payload?.approvalScope === "computer-task" ||
    input.payload?.approvalScope === "device-task"
  ) {
    const keys =
      input.payload.approvalScope === "device-task"
        ? {
            requested: "common:deviceTaskApprovalRequested",
            accepted: "common:deviceTaskApproved",
            declined: "common:deviceTaskDeclined",
            cancelled: "common:deviceTaskApprovalCancelled",
          }
        : {
            requested: "common:computerTaskApprovalRequested",
            accepted: "common:computerTaskApproved",
            declined: "common:computerTaskDeclined",
            cancelled: "common:computerTaskApprovalCancelled",
          };
    return {
      summary: translate(
        input.activity.kind === "approval.requested"
          ? keys.requested
          : input.payload.decision === "accept"
            ? keys.accepted
            : input.payload.decision === "decline"
              ? keys.declined
              : keys.cancelled,
      ),
    };
  }
  if (!computerToolName(input.toolName)) {
    return null;
  }
  const explicitTitle = normalizeCompactToolLabel(input.title ?? "");
  if (
    explicitTitle.length > 0 &&
    !isGenericToolTitle(explicitTitle) &&
    !computerToolName(explicitTitle)
  ) {
    return null;
  }
  const progressTitle = normalizeCompactToolLabel(input.activity.summary);
  if (
    input.activity.kind === "tool.updated" &&
    progressTitle.length > 0 &&
    !isGenericToolTitle(progressTitle) &&
    !computerToolName(progressTitle)
  ) {
    return { summary: progressTitle };
  }
  return describeComputerToolCall(
    {
      toolName: input.toolName,
      args: extractComputerToolArgs(input.payload) ?? undefined,
    },
    translate,
  );
}

function extractComputerToolArgs(
  payload: Record<string, unknown> | null,
): Readonly<Record<string, unknown>> | null {
  if (!payload) {
    return null;
  }
  const data = asRecord(payload.data);
  const item = asRecord(data?.item);
  const dataInvocation = asRecord(data?.invocation);
  const itemInvocation = asRecord(item?.invocation);
  const dataInput = asRecord(data?.input);
  const itemInput = asRecord(item?.input);
  const candidates = [
    item?.arguments,
    itemInput?.arguments,
    itemInput?.args,
    item?.input,
    itemInvocation?.arguments,
    itemInvocation?.input,
    dataInvocation?.arguments,
    dataInvocation?.input,
    data?.arguments,
    dataInput?.arguments,
    dataInput?.args,
    data?.input,
    data?.rawInput,
    payload.arguments,
    payload.input,
  ];
  for (const candidate of candidates) {
    const args = asArgumentRecord(candidate);
    if (args) {
      return args;
    }
  }
  return parseHistoricalToolParamsDisplay(payload.toolParamsDisplay);
}

function asArgumentRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return asArgumentRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseHistoricalToolParamsDisplay(value: unknown): Record<string, unknown> | null {
  const record = asArgumentRecord(value);
  if (record) {
    return record;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const result: Record<string, unknown> = {};
  for (const entry of value) {
    const row = asRecord(entry);
    const name = asTrimmedString(row?.name ?? row?.display_name ?? row?.displayName);
    if (name) {
      result[name] = row?.value;
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

// Older servers stored each Claude tool heartbeat under its synthetic
// `<tool id>-heartbeat-<n>` id, so every 30 s of a long command became its own
// row that never settled. Fold those back onto the tool they report on.
const LEGACY_TOOL_HEARTBEAT_ID = /^(.+)-heartbeat-\d+$/u;

function extractToolCallId(payload: Record<string, unknown> | null): string | null {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const progressToolUseId = data?.toolCallId == null ? asTrimmedString(data?.toolUseId) : null;
  if (progressToolUseId !== null) {
    return LEGACY_TOOL_HEARTBEAT_ID.exec(progressToolUseId)?.[1] ?? progressToolUseId;
  }
  return asTrimmedString(
    data?.toolCallId ?? data?.toolUseId ?? data?.callID ?? data?.callId ?? item?.id,
  );
}

function stripTrailingExitCode(value: string): {
  output: string | null;
  exitCode?: number | undefined;
} {
  return stripTrailingToolExitCode(value.trim());
}

function extractDetailCollapseHint(detail: string | undefined): string {
  if (!detail) {
    return "";
  }
  const firstLine = detail.split("\n", 1)[0]?.trim() ?? "";
  if (firstLine.length === 0) {
    return "";
  }
  const colonIndex = firstLine.indexOf(":");
  if (colonIndex <= 0) {
    return firstLine;
  }
  return firstLine.slice(0, colonIndex);
}

function extractWorkLogItemType(
  payload: Record<string, unknown> | null,
): WorkLogEntry["itemType"] | undefined {
  const topLevel = payload?.itemType;
  if (typeof topLevel === "string" && isToolLifecycleItemType(topLevel)) {
    return topLevel;
  }
  // Defensive: some provider payloads nest the type inside data or data.item
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const nested = data?.itemType ?? item?.type ?? item?.kind ?? payload?.type ?? payload?.kind;
  if (typeof nested === "string" && isToolLifecycleItemType(nested)) {
    return nested;
  }
  return undefined;
}

function extractWorkLogRequestKind(
  payload: Record<string, unknown> | null,
): WorkLogEntry["requestKind"] | undefined {
  if (
    payload?.requestKind === "command" ||
    payload?.requestKind === "file-read" ||
    payload?.requestKind === "file-change" ||
    payload?.requestKind === "permissions" ||
    payload?.requestKind === "tool"
  ) {
    return payload.requestKind;
  }
  return approvalRequestKindFromRequestType(payload?.requestType) ?? undefined;
}

function pushChangedFile(target: string[], seen: Set<string>, value: unknown) {
  const normalized = asTrimmedString(value);
  if (!normalized || !isLikelyFilePath(normalized) || seen.has(normalized)) {
    return;
  }
  seen.add(normalized);
  target.push(normalized);
}

function isLikelyFilePath(value: string): boolean {
  if (/^(?:file|vscode|cursor):\/\//iu.test(value)) {
    return true;
  }
  if (value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) {
    return true;
  }
  if (/^[A-Za-z]:[\\/]/u.test(value)) {
    return true;
  }
  if (value.includes("/") || value.includes("\\")) {
    return true;
  }
  return /^[^\s/\\]+\.[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value);
}

function collectChangedFiles(value: unknown, target: string[], seen: Set<string>, depth: number) {
  if (depth > 4 || target.length >= 12) {
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectChangedFiles(entry, target, seen, depth + 1);
      if (target.length >= 12) {
        return;
      }
    }
    return;
  }

  const record = asRecord(value);
  if (!record) {
    return;
  }

  pushChangedFile(target, seen, record.path);
  pushChangedFile(target, seen, record.file);
  pushChangedFile(target, seen, record.file_path);
  pushChangedFile(target, seen, record.filepath);
  pushChangedFile(target, seen, record.filePath);
  pushChangedFile(target, seen, record.relativePath);
  pushChangedFile(target, seen, record.filename);
  pushChangedFile(target, seen, record.newPath);
  pushChangedFile(target, seen, record.oldPath);

  for (const nestedKey of [
    "item",
    "result",
    "input",
    "rawInput",
    "rawOutput",
    "data",
    "location",
    "locations",
    "changes",
    "files",
    "file",
    "edits",
    "patch",
    "patches",
    "operations",
  ]) {
    if (!(nestedKey in record)) {
      continue;
    }
    collectChangedFiles(record[nestedKey], target, seen, depth + 1);
    if (target.length >= 12) {
      return;
    }
  }
}

function extractChangedFiles(payload: Record<string, unknown> | null): string[] {
  const changedFiles: string[] = [];
  const seen = new Set<string>();
  collectChangedFiles(asRecord(payload?.data), changedFiles, seen, 0);
  return changedFiles;
}

function compareActivitiesByOrder(
  left: OrchestrationThreadActivity,
  right: OrchestrationThreadActivity,
): number {
  if (left.sequence !== undefined && right.sequence !== undefined) {
    if (left.sequence !== right.sequence) {
      return left.sequence - right.sequence;
    }
  } else if (left.sequence !== undefined) {
    return 1;
  } else if (right.sequence !== undefined) {
    return -1;
  }

  const createdAtComparison = compareCodeUnits(left.createdAt, right.createdAt);
  if (createdAtComparison !== 0) {
    return createdAtComparison;
  }

  const lifecycleRankComparison =
    compareActivityLifecycleRank(left.kind) - compareActivityLifecycleRank(right.kind);
  if (lifecycleRankComparison !== 0) {
    return lifecycleRankComparison;
  }

  // Compaction progress and terminal rows can share a millisecond; keep the
  // progress row first so the work-log collapse can fold the pair (event ids
  // are random and would otherwise order them arbitrarily).
  if (left.kind === "context-compaction" && right.kind === "context-compaction") {
    const compactionRankComparison =
      contextCompactionOrderRank(left.summary) - contextCompactionOrderRank(right.summary);
    if (compactionRankComparison !== 0) {
      return compactionRankComparison;
    }
  }

  return left.id.localeCompare(right.id);
}

function contextCompactionOrderRank(summary: string): number {
  return isContextCompactionProgressLabel(summary) ? 0 : 1;
}

function compareActivityLifecycleRank(kind: string): number {
  if (kind.endsWith(".started") || kind === "tool.started") {
    return 0;
  }
  if (kind.endsWith(".progress") || kind.endsWith(".updated")) {
    return 1;
  }
  if (kind.endsWith(".completed") || kind.endsWith(".resolved")) {
    return 2;
  }
  return 1;
}

// Time first: messages carry no sequence, and mergeTimelineEntries is only
// correct when both sides sort by the same key. Sequence-first let one late
// row with an unrelated low sequence lead the work list, and every message of
// the block was emitted above all of that block's work.
function compareTimelineEntries(left: TimelineEntry, right: TimelineEntry): number {
  const createdAtComparison = compareCodeUnits(left.createdAt, right.createdAt);
  if (createdAtComparison !== 0) {
    return createdAtComparison;
  }
  if (
    "sequence" in left &&
    "sequence" in right &&
    left.sequence !== undefined &&
    right.sequence !== undefined
  ) {
    return left.sequence - right.sequence;
  }
  return 0;
}

type TimelineComparator = (left: TimelineEntry, right: TimelineEntry) => number;

function areTimelineEntriesOrdered(
  entries: ReadonlyArray<TimelineEntry>,
  compare: TimelineComparator,
): boolean {
  for (let index = 1; index < entries.length; index += 1) {
    if (compare(entries[index - 1]!, entries[index]!) > 0) {
      return false;
    }
  }
  return true;
}

function sortedTimelineEntries(
  entries: TimelineEntry[],
  compare: TimelineComparator,
): TimelineEntry[] {
  return areTimelineEntriesOrdered(entries, compare) ? entries : entries.toSorted(compare);
}

function mergeTimelineEntries(
  left: ReadonlyArray<TimelineEntry>,
  right: ReadonlyArray<TimelineEntry>,
  compare: TimelineComparator,
): TimelineEntry[] {
  if (left.length === 0) {
    return [...right];
  }
  if (right.length === 0) {
    return [...left];
  }

  const merged: TimelineEntry[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftEntry = left[leftIndex]!;
    const rightEntry = right[rightIndex]!;
    if (compare(leftEntry, rightEntry) <= 0) {
      merged.push(leftEntry);
      leftIndex += 1;
    } else {
      merged.push(rightEntry);
      rightIndex += 1;
    }
  }
  while (leftIndex < left.length) {
    merged.push(left[leftIndex]!);
    leftIndex += 1;
  }
  while (rightIndex < right.length) {
    merged.push(right[rightIndex]!);
    rightIndex += 1;
  }
  return merged;
}

// Keep one grouping per source message; obsolete snapshots can be collected.
const coalescedMessageCache = new WeakMap<
  ChatMessage,
  { readonly signature: string; readonly displayMessage: ChatMessage }
>();

/** Old snapshots can contain one segment per token. Only a visible intervening
 * row warrants another Markdown document; keep the persisted text untouched. */
function coalesceAdjacentMessageSegments(entries: TimelineEntry[]): TimelineEntry[] {
  if (
    !entries.some((entry, index) => {
      const previous = entries[index - 1];
      return (
        entry.kind === "message-segment" &&
        previous?.kind === "message-segment" &&
        entry.message === previous.message &&
        entry.segmentIndex === previous.segmentIndex + 1
      );
    })
  ) {
    return entries;
  }
  type SegmentEntry = Extract<TimelineEntry, { kind: "message-segment" }>;
  const groupsByMessage = new Map<ChatMessage, SegmentEntry[][]>();
  const runs: Array<TimelineEntry | SegmentEntry[]> = [];
  for (const entry of entries) {
    const previous = runs.at(-1);
    if (entry.kind !== "message-segment") {
      runs.push(entry);
    } else if (
      Array.isArray(previous) &&
      previous[0]!.message === entry.message &&
      previous.at(-1)!.segmentIndex + 1 === entry.segmentIndex
    ) {
      previous.push(entry);
    } else {
      const group = [entry];
      runs.push(group);
      const groups = groupsByMessage.get(entry.message) ?? [];
      groups.push(group);
      groupsByMessage.set(entry.message, groups);
    }
  }

  const replacements = new Map<SegmentEntry[], TimelineEntry>();
  for (const [message, groups] of groupsByMessage) {
    if (!groups.some((group) => group.length > 1)) continue;
    const signature = groups
      .map((group) => `${group[0]!.segmentIndex}:${group.at(-1)!.segmentIndex}`)
      .join(",");
    const cached = coalescedMessageCache.get(message);
    let displayMessage = cached?.signature === signature ? cached.displayMessage : undefined;
    if (displayMessage === undefined) {
      const textSegments = groups.map((group) => {
        const first = message.textSegments![group[0]!.segmentIndex]!;
        const last = message.textSegments![group.at(-1)!.segmentIndex]!;
        return {
          ...first,
          endedAt: last.endedAt,
          text: group.map((entry) => message.textSegments![entry.segmentIndex]!.text).join(""),
        };
      });
      displayMessage =
        groups.length === 1 && textSegments[0]!.text === message.text
          ? message
          : { ...message, textSegments };
      coalescedMessageCache.set(message, { signature, displayMessage });
    }
    if (displayMessage === message) {
      replacements.set(groups[0]!, {
        id: message.id,
        kind: "message",
        createdAt: groups[0]![0]!.createdAt,
        message,
      });
      continue;
    }
    const coalescedMessage = displayMessage;
    groups.forEach((group, segmentIndex) => {
      replacements.set(group, { ...group[0]!, message: coalescedMessage, segmentIndex });
    });
  }
  return runs.map((run) => (Array.isArray(run) ? (replacements.get(run) ?? run[0]!) : run));
}

function startsNewUserTurn(message: ChatMessage): boolean {
  return (
    message.role === "user" &&
    // Effective dispatch semantics are recorded before an emulated steer waits
    // for interruption/promotion. Fall back to turn binding for events written
    // before startsNewTurn existed; native steers remain continuations.
    (message.startsNewTurn ??
      (message.dispatchMode !== "steer" ||
        (message.turnId !== null && message.turnId !== undefined)))
  );
}

function isSequenced(row: TimelineEntry): boolean {
  return row.kind === "work" && row.sequence !== undefined;
}

// The SDK and transcript can report one Monitor termination twice. Coalesce
// adjacent matching native task/outcome notices only; any reply or different
// outcome remains a distinct boundary. Keep the exact output and earlier anchor.
function coalesceMonitorTerminalNotices(entries: TimelineEntry[]): TimelineEntry[] {
  let result: TimelineEntry[] | undefined;
  for (let index = 1; index < entries.length; index += 1) {
    const previous = result?.at(-1) ?? entries[index - 1]!;
    const current = entries[index]!;
    if (previous.kind === "work" && current.kind === "work") {
      const monitorRow = previous.entry.monitorNotification ? previous : current;
      const completionRow = previous.entry.backgroundTaskCompletion ? previous : current;
      const monitor = monitorRow.entry.monitorNotification;
      const completion = completionRow.entry.backgroundTaskCompletion;
      if (
        monitorRow !== completionRow &&
        monitor &&
        completion &&
        monitor.outcome !== "updated" &&
        monitor.taskId === completion.taskId &&
        monitor.outcome ===
          (completion.outcome === "finished" ? "completed" : completion.outcome) &&
        (!previous.entry.turnId ||
          !current.entry.turnId ||
          previous.entry.turnId === current.entry.turnId)
      ) {
        result ??= entries.slice(0, index);
        result[result.length - 1] = { ...monitorRow, createdAt: previous.createdAt };
        continue;
      }
    }
    result?.push(current);
  }
  return result ?? entries;
}

interface CachedTimelineDerivation {
  readonly proposedPlans: ProposedPlan[];
  readonly workEntries: WorkLogEntry[];
  readonly suppressCoordinatorCheckins: boolean;
  readonly result: TimelineEntry[];
}

// Keyed weakly by the store's message array, for the same lifetime as above.
const timelineDerivationCache = new WeakMap<ChatMessage[], CachedTimelineDerivation>();

export function deriveTimelineEntries(
  messages: ChatMessage[],
  proposedPlans: ProposedPlan[],
  workEntries: WorkLogEntry[],
  options?: { readonly suppressCoordinatorCheckins?: boolean },
): TimelineEntry[] {
  const suppressCoordinatorCheckins = options?.suppressCoordinatorCheckins === true;
  const cached = timelineDerivationCache.get(messages);
  if (
    cached &&
    cached.proposedPlans === proposedPlans &&
    cached.workEntries === workEntries &&
    cached.suppressCoordinatorCheckins === suppressCoordinatorCheckins
  ) {
    return cached.result;
  }
  // Coordinator check-ins (automation-dispatched heartbeat/wake turns) never
  // render: the automation prompt row, its work/plan rows bound to the check-in
  // turn (all but a failure), and the reply when it is a silent "nothing to
  // report". The prompt of any other automation turn stays hidden too. A non-silent
  // reply stays as an ordinary coordinator message.
  const checkinSuppression = suppressCoordinatorCheckins
    ? suppressCoordinatorCheckinMessages(messages)
    : null;
  // A Mates report is the requester mate's wake-up message: only the mate's recap of it shows.
  const visibleMessages = (checkinSuppression ? checkinSuppression.messages : messages).filter(
    (message) => !isMatesReportMessageId(message.id),
  );
  const checkinTurnIds = checkinSuppression?.checkinTurnIds;
  const visibleProposedPlans = checkinTurnIds
    ? proposedPlans.filter((plan) => plan.turnId == null || !checkinTurnIds.has(plan.turnId))
    : proposedPlans;
  // A check-in that failed still says so: its failure row (and its recovery) stays.
  const visibleWorkEntries = checkinTurnIds
    ? workEntries.filter(
        (entry) =>
          entry.turnId == null ||
          !checkinTurnIds.has(entry.turnId) ||
          entry.turnFailure !== undefined,
      )
    : workEntries;
  const proposedPlanTurnIds = new Set(
    visibleProposedPlans.flatMap((proposedPlan) =>
      proposedPlan.turnId ? [proposedPlan.turnId] : [],
    ),
  );
  const messageRows: TimelineEntry[] = visibleMessages.flatMap((message): TimelineEntry[] => {
    const displayMessage =
      message.role === "assistant" && message.turnId && proposedPlanTurnIds.has(message.turnId)
        ? { ...message, text: stripProposedPlanBlocksFromText(message.text) }
        : message;
    if (
      displayMessage.role === "assistant" &&
      displayMessage.text.length === 0 &&
      displayMessage.turnId &&
      proposedPlanTurnIds.has(displayMessage.turnId)
    ) {
      return [];
    }
    // Completed assistant messages whose streamed text was interleaved with
    // tool rows render as one row per text segment, each positioned at its own
    // start time, so the merged timeline shows reasoning next to the tool that
    // interrupted it instead of one block above every tool. While the message
    // is still streaming, keep the single live row (the streaming surface).
    const textSegments = displayMessage.textSegments;
    if (
      displayMessage.role === "assistant" &&
      !displayMessage.streaming &&
      textSegments !== undefined &&
      textSegments.length > 1
    ) {
      return textSegments.map((segment, segmentIndex) => ({
        id: `${displayMessage.id}#seg:${segmentIndex}`,
        kind: "message-segment" as const,
        createdAt: segment.startedAt,
        sequence: segment.sequence,
        message: displayMessage,
        segmentIndex,
      }));
    }
    return [
      {
        id: displayMessage.id,
        kind: "message",
        createdAt: displayMessage.createdAt,
        message: displayMessage,
      },
    ];
  });
  const proposedPlanRows: TimelineEntry[] = visibleProposedPlans.map((proposedPlan) => ({
    id: proposedPlan.id,
    kind: "proposed-plan",
    createdAt: proposedPlan.createdAt,
    proposedPlan,
  }));
  const workRows: TimelineEntry[] = visibleWorkEntries.map((entry) => ({
    id: entry.id,
    kind: "work",
    createdAt: entry.createdAt,
    ...(entry.sequence !== undefined ? { sequence: entry.sequence } : {}),
    entry,
  }));

  // Late tool completion/replay timestamps must not move an earlier turn's
  // work below a new user request and inflate that request's tool disclosure.
  const userStarts: string[] = [];
  const messageOrder = new Map<string, number>();
  const turnOrder = new Map<string, number>();
  const messagesOrdered = visibleMessages.every(
    (message, index) =>
      index === 0 ||
      compareCodeUnits(visibleMessages[index - 1]!.createdAt, message.createdAt) <= 0,
  );
  const orderedMessages = messagesOrdered
    ? visibleMessages
    : visibleMessages.toSorted((a, b) => compareCodeUnits(a.createdAt, b.createdAt));
  // A user message bound to its turn owns that turn's block even when it was
  // sent (and queued) while an earlier turn was still running: the earlier
  // turn's answer stays under its own request instead of moving below it.
  let userTurnCount = 0;
  for (const message of orderedMessages) {
    if (!startsNewUserTurn(message)) continue;
    userTurnCount += 1;
    if (message.turnId && !turnOrder.has(message.turnId)) {
      turnOrder.set(message.turnId, userTurnCount);
    }
  }
  for (const message of orderedMessages) {
    if (startsNewUserTurn(message)) {
      userStarts.push(message.createdAt);
    }
    const order =
      message.role !== "user" && message.turnId
        ? (turnOrder.get(message.turnId) ?? userStarts.length)
        : userStarts.length;
    messageOrder.set(message.id, order);
    if (message.turnId && !turnOrder.has(message.turnId)) turnOrder.set(message.turnId, order);
  }
  // Unattributed legacy activity keeps its chronological position.
  const chronologicalOrder = (createdAt: string): number => {
    let low = 0;
    let high = userStarts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compareCodeUnits(userStarts[mid]!, createdAt) <= 0) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const orderByEntry = new Map<TimelineEntry, number>();
  for (const entry of [...messageRows, ...proposedPlanRows, ...workRows]) {
    if (entry.kind === "message" || entry.kind === "message-segment") {
      orderByEntry.set(
        entry,
        messageOrder.get(entry.message.id) ?? chronologicalOrder(entry.createdAt),
      );
      continue;
    }
    // A merged work/plan row can carry a newer turnId than its anchor (a
    // background tool's update owns the new turn) while a late replay can carry
    // an old turnId with a fresh timestamp. Anchor it at whichever is earlier.
    const turnId =
      (entry.kind === "work" ? entry.entry.turnId : entry.proposedPlan.turnId) ?? undefined;
    const turnBlock = turnId === undefined ? undefined : turnOrder.get(turnId);
    const chronological = chronologicalOrder(entry.createdAt);
    orderByEntry.set(
      entry,
      turnBlock === undefined ? chronological : Math.min(turnBlock, chronological),
    );
  }
  const compare: TimelineComparator = (left, right) =>
    orderByEntry.get(left)! - orderByEntry.get(right)! || compareTimelineEntries(left, right);

  // Keep provider-sequenced work separate from server-created rows so unrelated
  // counters never break ties against each other. All lists use the same
  // chronological comparator; provider sequences only order equal-time ties.
  const sequencedWorkRows = workRows.filter(isSequenced);
  const timedWorkRows =
    sequencedWorkRows.length === workRows.length ? [] : workRows.filter((row) => !isSequenced(row));
  const result = coalesceMonitorTerminalNotices(
    coalesceAdjacentMessageSegments(
      mergeTimelineEntries(
        mergeTimelineEntries(
          mergeTimelineEntries(
            sortedTimelineEntries(messageRows, compare),
            sortedTimelineEntries(proposedPlanRows, compare),
            compare,
          ),
          sortedTimelineEntries(timedWorkRows, compare),
          compare,
        ),
        sortedTimelineEntries(
          sequencedWorkRows.length === workRows.length ? workRows : sequencedWorkRows,
          compare,
        ),
        compare,
      ),
    ),
  );
  timelineDerivationCache.set(messages, {
    proposedPlans,
    workEntries,
    suppressCoordinatorCheckins,
    result,
  });
  return result;
}
