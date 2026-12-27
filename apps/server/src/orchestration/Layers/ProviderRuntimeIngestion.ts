import {
  startComputerTurnTiming,
  endComputerTurnTiming,
} from "../../computer/computerTurnTiming.ts";
import {
  type AssistantDeliveryMode,
  CommandId,
  EventId,
  isToolLifecycleItemType,
  MessageId,
  type OrchestrationCheckpointFile,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationProjectShell,
  type OrchestrationProposedPlanId,
  CheckpointRef,
  STUDIO_OUTPUTS_ACTIVITY_KIND,
  ThreadId,
  TurnId,
  type OrchestrationThreadActivity,
  type OrchestrationThread,
  type OrchestrationThreadShell,
  type ProviderKind,
  type ProviderRuntimeEvent,
  type RuntimeMode,
} from "@synara/contracts";
import {
  Cache,
  Cause,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Stream,
} from "effect";
import * as Semaphore from "effect/Semaphore";
import { makeDrainableWorker, startDrainableWorkerProducers } from "@synara/shared/DrainableWorker";
import { isGroupContainerKind } from "@synara/shared/projectContainers";
import { providerSupportsNativeTurnSteering } from "@synara/shared/providerMetadata";
import { isProviderKind } from "@synara/shared/providerInstances";
import {
  coalesceProviderRuntimeProgress,
  providerRuntimeCommandProgressKey,
  providerRuntimeProgressKey,
  PROVIDER_RUNTIME_PROGRESS_WINDOW_MS,
} from "../providerRuntimeProgressCoalescing.ts";
import {
  buildSubagentIdentityDirectory,
  collectSubagentProviderThreadIds,
  extractSubagentIdentityHints,
  resolveSubagentIdentityFromDirectory,
} from "@synara/shared/subagents";

import {
  generatedImageMarkdown,
  generatedImagePathFromRuntimeEvent,
  isCodexGeneratedImageArtifact,
} from "../../codexGeneratedImages.ts";
import { copyAndAttributeStudioGeneratedImage } from "../../studioGeneratedImages.ts";
import { stageAssistantImageAttachments } from "../../assistantImageAttachments.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { providerUsageRecoveryBindingKey } from "../../providerUsage/index.ts";
import { ManagedAttachmentRepository } from "../../persistence/Services/ManagedAttachments.ts";
import { ManagedAttachmentRepositoryLive } from "../../persistence/Layers/ManagedAttachments.ts";
import { GitCore } from "../../git/Services/GitCore.ts";
import { listLocalPreviewWorktreeRoots } from "../../workspace/localPreviewWorktrees.ts";
import { parseCheckpointFilesFromUnifiedDiff } from "../../checkpointing/Diffs.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { ComputerService } from "../../computer/Services/ComputerService.ts";
import { DeviceService } from "../../device/Services/DeviceService.ts";
import { activeThreadGoal } from "../../provider/goalMode.ts";
import {
  classifyTerminalTurnApplicability,
  isStartedTurnApplicable,
} from "../../provider/terminalTurnApplicability.ts";
import { ProjectionThreadActivityRepository } from "../../persistence/Services/ProjectionThreadActivities.ts";
import { ProjectionThreadActivityRepositoryLive } from "../../persistence/Layers/ProjectionThreadActivities.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { ProjectionTurnRepositoryLive } from "../../persistence/Layers/ProjectionTurns.ts";
import {
  type ProjectionPendingInteraction,
  ProjectionPendingInteractionRepository,
} from "../../persistence/Services/ProjectionPendingInteractions.ts";
import { ProjectionPendingInteractionRepositoryLive } from "../../persistence/Layers/ProjectionPendingInteractions.ts";
import { ProviderRuntimeEventRepositoryLive } from "../../persistence/Layers/ProviderRuntimeEvents.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { ProjectionThreadSessionRepository } from "../../persistence/Services/ProjectionThreadSessions.ts";
import { ProjectionThreadSessionRepositoryLive } from "../../persistence/Layers/ProjectionThreadSessions.ts";
import { ProjectionThreadMessageRepository } from "../../persistence/Services/ProjectionThreadMessages.ts";
import { ProjectionThreadMessageRepositoryLive } from "../../persistence/Layers/ProjectionThreadMessages.ts";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import {
  PROVIDER_RUNTIME_INGESTION_CONSUMER,
  ProviderRuntimeEventRepository,
  type PersistedProviderRuntimeEvent,
} from "../../persistence/Services/ProviderRuntimeEvents.ts";
import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { isGitRepository } from "../../git/isRepo.ts";
import {
  COMMAND_PRODUCED_NO_EVENTS,
  OrchestrationCommandIdentityCollisionError,
  OrchestrationCommandInternalError,
  OrchestrationCommandPreviouslyRejectedError,
} from "../Errors.ts";
import { makeRuntimeJournalPoisonGate } from "../runtimeJournalPoisonGate.ts";
import {
  buildStalePendingRequestSettlementCommand,
  pendingInteractionRequestKind,
} from "../stalePendingInteractions.ts";
import { isExpiredSidechat } from "../sidechatLifecycle.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import {
  ProjectionSnapshotQuery,
  type OrchestrationThreadWithoutActivities,
  type ProjectionGeneratedImageActivityRecord,
} from "../Services/ProjectionSnapshotQuery.ts";
import {
  ProviderRuntimeIngestionService,
  type ProviderRuntimeIngestionShape,
} from "../Services/ProviderRuntimeIngestion.ts";
import {
  projectProviderRuntimeActivities,
  providerActivityUpdateDedupeKey,
  providerActivityUpdateFingerprint,
  readableReasoningDetail,
  runtimePayloadRecord,
  runtimeTurnState,
} from "../providerRuntimeActivityProjection.ts";

const providerTurnKey = (threadId: ThreadId, turnId: TurnId) => `${threadId}:${turnId}`;
const providerCommandId = (event: ProviderRuntimeEvent, tag: string, target = "event"): CommandId =>
  CommandId.makeUnsafe(`provider:${event.eventId}:${tag}:${target}`);

// Default unbound turns to streaming: "buffered" silently withheld the whole message until completion after a restart or lost request.
const DEFAULT_ASSISTANT_DELIVERY_MODE: AssistantDeliveryMode = "streaming";
const PROVIDER_RUNTIME_INGESTION_CAPACITY = 1_024;
const PROVIDER_RUNTIME_REPLAY_PAGE_SIZE = 128;
const PROVIDER_RUNTIME_REPLAY_POLL_MIN_MS = 250;
const PROVIDER_RUNTIME_REPLAY_POLL_MAX_MS = 5_000;
const TURN_MESSAGE_IDS_BY_TURN_CACHE_CAPACITY = 2_048;
const BUFFERED_MESSAGE_TEXT_BY_MESSAGE_ID_CACHE_CAPACITY = 1_024;
const BUFFERED_PROPOSED_PLAN_BY_ID_CACHE_CAPACITY = 1_024;
const BUFFERED_PROPOSED_PLAN_BY_ID_TTL = Duration.minutes(60);
const BUFFERED_TOOL_OUTPUT_BY_KEY_CACHE_CAPACITY = 2_048;
const BUFFERED_TOOL_OUTPUT_BY_KEY_TTL = Duration.minutes(60);
const BUFFERED_REASONING_SUMMARY_BY_KEY_CACHE_CAPACITY = 2_048;
const BUFFERED_REASONING_SUMMARY_BY_KEY_TTL = Duration.minutes(60);
const PENDING_GENERATED_IMAGES_CACHE_CAPACITY = 512;

// A user-message item (the recovery steer's own echo) must not count as progress, or a nudge would reset the quiet window forever.
const WORKER_PROGRESS_ITEM_TYPES = new Set<string>([
  "assistant_message",
  "reasoning",
  "plan",
  "command_execution",
  "file_change",
  "mcp_tool_call",
  "dynamic_tool_call",
  "collab_agent_tool_call",
  "web_search",
  "image_view",
  "image_generation",
  "review_entered",
  "review_exited",
  "context_compaction",
  "error",
]);

function isWorkerProgressRuntimeEvent(event: ProviderRuntimeEvent): boolean {
  switch (event.type) {
    case "turn.started":
    case "turn.completed":
    case "turn.aborted":
      return true;
    case "item.started":
    case "item.updated":
    case "item.completed":
      return WORKER_PROGRESS_ITEM_TYPES.has(event.payload.itemType);
    case "content.delta":
      return event.payload.streamKind !== "unknown";
    default:
      return false;
  }
}
const PENDING_GENERATED_IMAGES_TTL = Duration.minutes(60);
const ACTIVITY_UPDATE_FINGERPRINT_CACHE_CAPACITY = 4_096;
const ACTIVITY_UPDATE_FINGERPRINT_TTL = Duration.minutes(360);
const MAX_NATIVE_CHILDREN_PER_PARENT_TURN = 20;
const NATIVE_CHILD_IDS_BY_SOURCE_TURN_CACHE_CAPACITY = 2_048;
const NATIVE_CHILD_IDS_BY_SOURCE_TURN_TTL = Duration.minutes(360);
const ASSISTANT_DELIVERY_MODE_BY_TURN_CACHE_CAPACITY = 2_048;
const ASSISTANT_DELIVERY_MODE_BY_TURN_TTL = Duration.minutes(60);
const SETTLED_TURN_STATE_CACHE_CAPACITY = 2_048;
const SETTLED_TURN_STATE_TTL = Duration.minutes(60);
const MAX_PENDING_GENERATED_IMAGES_PER_TURN = 32;
const MAX_BUFFERED_ASSISTANT_CHARS = 24_000;
const MAX_BUFFERED_PROPOSED_PLAN_CHARS = 64_000;
const MAX_BUFFERED_TOOL_OUTPUT_CHARS = 24_000;
const MAX_BUFFERED_REASONING_SUMMARY_CHARS = 8_000;
const MAX_BUFFERED_REASONING_SUMMARY_PARTS = 24;
const REASONING_PREVIEW_INTERVAL_MS = 250;
const BUFFERED_TEXT_TRUNCATION_MARKER = "... [truncated]";
const STRICT_PROVIDER_LIFECYCLE_GUARD = process.env.SYNARA_STRICT_PROVIDER_LIFECYCLE_GUARD !== "0";

export function nextRuntimeJournalSafetyPollDelayMs(
  currentDelayMs: number,
  hadBacklog: boolean,
): number {
  if (hadBacklog) return PROVIDER_RUNTIME_REPLAY_POLL_MIN_MS;
  return Math.min(
    PROVIDER_RUNTIME_REPLAY_POLL_MAX_MS,
    Math.max(PROVIDER_RUNTIME_REPLAY_POLL_MIN_MS, currentDelayMs * 2),
  );
}

type RuntimeIngestionDomainEvent = Extract<
  OrchestrationEvent,
  {
    type:
      | "thread.turn-start-requested"
      | "thread.reverted"
      | "thread.conversation-rolled-back"
      | "thread.deleted";
  }
>;

type RuntimeIngestionInput =
  | {
      source: "runtime";
      sequence: number;
      event: ProviderRuntimeEvent;
      suppressProgressActivity?: boolean;
    }
  | {
      source: "domain";
      event: RuntimeIngestionDomainEvent;
    };

type AssistantSegmentState = {
  hasText: boolean;
  splitPending: boolean;
  lastSequence?: number;
  lastStartedNewSegment?: boolean;
  bufferedThroughSequence?: number;
};
// appliedThroughSequence makes appends idempotent: a retried journal row must not append its delta twice.
type BufferedToolOutput = {
  readonly text: string;
  readonly truncated: boolean;
  readonly appliedThroughSequence?: number;
};
type BufferedReasoningSummary = {
  readonly parts: ReadonlyMap<number, string>;
  readonly sourceEvent: Extract<ProviderRuntimeEvent, { readonly type: "content.delta" }>;
  readonly createdAt: string;
  readonly sequence: number | undefined;
  readonly lastPreviewAt?: number;
  readonly appliedThroughSequence?: number;
};

const alreadyApplied = (appliedThroughSequence: number | undefined, sequence: number | undefined) =>
  appliedThroughSequence !== undefined &&
  sequence !== undefined &&
  sequence <= appliedThroughSequence;
type AssistantDeliveryModeBindingState = {
  readonly pendingModesByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<AssistantDeliveryMode>>;
  readonly unmatchedTurnIdsByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<TurnId>>;
  readonly settledUnmatchedRequestDebtByThreadId: ReadonlyMap<ThreadId, number>;
};
type ProviderDiffPlaceholder = {
  readonly checkpointRef: CheckpointRef;
  readonly checkpointTurnCount: number;
  readonly files: ReadonlyArray<OrchestrationCheckpointFile>;
};
type NativeChildSlotState = {
  initialized: boolean;
  readonly childIds: Set<string>;
  overflowNoticeAttempted: boolean;
};

function threadDetailFromShell(
  shell: OrchestrationThreadShell,
): OrchestrationThreadWithoutActivities {
  return {
    ...shell,
    deletedAt: null,
    messages: [],
    proposedPlans: [],
    checkpoints: [],
  };
}

function readModelSelectionProviderInstanceId(
  modelSelection:
    | OrchestrationThread["modelSelection"]
    | OrchestrationThreadShell["modelSelection"],
): string | undefined {
  return "instanceId" in modelSelection ? modelSelection.instanceId : undefined;
}

/** Loading full thread detail per event was quadratic on long streams; only handlers reading the heavy arrays pay for it. */
function eventNeedsHeavyThreadDetail(event: ProviderRuntimeEvent): boolean {
  if (event.type === "item.completed") {
    return (
      event.payload.itemType === "assistant_message" ||
      generatedImagePathFromRuntimeEvent(event) !== undefined
    );
  }
  return (
    event.type === "turn.proposed.completed" ||
    event.type === "turn.completed" ||
    event.type === "turn.aborted" ||
    event.type === "session.exited" ||
    event.type === "runtime.error"
  );
}

function parseProviderTurnDiffFiles(
  unifiedDiff: string,
): Effect.Effect<OrchestrationCheckpointFile[] | null> {
  return parseCheckpointFilesFromUnifiedDiff(unifiedDiff).pipe(
    Effect.catchCause(() => Effect.succeed(null)),
  );
}

function toTurnId(value: TurnId | string | undefined): TurnId | undefined {
  return value === undefined ? undefined : TurnId.makeUnsafe(String(value));
}

function sameId(left: string | null | undefined, right: string | null | undefined): boolean {
  return typeof left === "string" && typeof right === "string" && left === right;
}

function inferRuntimeModeFromUserInputAnswers(
  answers: Record<string, unknown> | undefined,
): RuntimeMode | null {
  const sandboxMode = typeof answers?.sandbox_mode === "string" ? answers.sandbox_mode : null;
  const approvalPolicy =
    typeof answers?.approval_policy === "string" ? answers.approval_policy : null;

  if (sandboxMode === "danger-full-access") {
    return approvalPolicy === null || approvalPolicy === "never"
      ? "full-access"
      : "approval-required";
  }
  if (sandboxMode === "read-only" || sandboxMode === "workspace-write") {
    return "approval-required";
  }
  if (approvalPolicy === "never") {
    return "full-access";
  }
  if (
    approvalPolicy === "untrusted" ||
    approvalPolicy === "on-failure" ||
    approvalPolicy === "on-request"
  ) {
    return "approval-required";
  }
  return null;
}

export function appendCappedBufferedText(existing: string, delta: string, limit: number): string {
  const normalizedLimit = Math.max(0, Math.floor(limit));
  if (normalizedLimit === 0) {
    return "";
  }
  const next = `${existing}${delta}`;
  if (next.length <= normalizedLimit) {
    return next;
  }
  if (normalizedLimit <= BUFFERED_TEXT_TRUNCATION_MARKER.length) {
    return BUFFERED_TEXT_TRUNCATION_MARKER.slice(0, normalizedLimit);
  }
  return `${next.slice(
    0,
    normalizedLimit - BUFFERED_TEXT_TRUNCATION_MARKER.length,
  )}${BUFFERED_TEXT_TRUNCATION_MARKER}`;
}

function isRowMakingProviderRuntimeEvent(event: ProviderRuntimeEvent): boolean {
  switch (event.type) {
    case "item.started":
    case "item.updated":
    case "item.completed": {
      const itemType = event.payload.itemType;
      return isToolLifecycleItemType(itemType) || itemType === "context_compaction";
    }
    case "runtime.warning":
      // A Claude Monitor event is dated before the reply it woke, so it may be
      // read back mid-reply but never renders inside it.
      return (
        (event.payload.detail as { subtype?: unknown } | undefined)?.subtype !== "monitor_event"
      );
    case "user-input.requested":
    case "user-input.resolved":
      return true;
    case "content.delta":
      return (
        event.payload.streamKind === "command_output" ||
        event.payload.streamKind === "file_change_output"
      );
    default:
      return false;
  }
}

function assistantMessageSegmentKey(threadId: ThreadId, messageId: MessageId): string {
  return JSON.stringify([threadId, messageId]);
}

function reasoningSummaryBufferKey(
  event: ProviderRuntimeEvent,
  threadId = event.threadId,
): string | null {
  if (
    (event.provider !== "codex" &&
      event.provider !== "antigravity" &&
      event.provider !== "claudeAgent" &&
      event.provider !== "opencode") ||
    !event.itemId
  ) {
    return null;
  }
  if (
    event.type === "content.delta" &&
    (event.payload.streamKind === "reasoning_summary_text" ||
      ((event.provider === "antigravity" ||
        event.provider === "claudeAgent" ||
        event.provider === "opencode") &&
        event.payload.streamKind === "reasoning_text"))
  ) {
    return [threadId, event.turnId ?? "no-turn", event.itemId].join(":");
  }
  if (
    (event.type === "item.started" ||
      event.type === "item.updated" ||
      event.type === "item.completed") &&
    event.payload.itemType === "reasoning"
  ) {
    return [threadId, event.turnId ?? "no-turn", event.itemId].join(":");
  }
  return null;
}

function joinedBufferedReasoningSummary(
  summary: BufferedReasoningSummary | undefined,
): string | undefined {
  if (!summary) return undefined;
  return readableReasoningDetail(
    Array.from(summary.parts.entries())
      .sort(([left], [right]) => left - right)
      .map(([, text]) => text.trim())
      .filter((text) => text.length > 0)
      .join("\n\n"),
  );
}

function withBufferedReasoningSummary(
  event: ProviderRuntimeEvent,
  summary: BufferedReasoningSummary | undefined,
): ProviderRuntimeEvent {
  if (
    event.type !== "item.completed" ||
    event.payload.itemType !== "reasoning" ||
    readableReasoningDetail(event.payload.detail)
  ) {
    return event;
  }
  const bufferedDetail = joinedBufferedReasoningSummary(summary);
  if (!bufferedDetail) {
    return event;
  }
  return {
    ...event,
    payload: {
      ...event.payload,
      detail: bufferedDetail,
    },
  };
}

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function mergeBufferedToolOutputData(
  data: unknown,
  bufferedOutput: BufferedToolOutput,
): Record<string, unknown> {
  const baseData = isJsonObject(data) ? data : {};
  const existingRawOutput = isJsonObject(baseData.rawOutput)
    ? baseData.rawOutput
    : typeof baseData.rawOutput === "string" && baseData.rawOutput.trim().length > 0
      ? { output: baseData.rawOutput }
      : {};
  const hasStructuredOutput =
    hasNonEmptyString(existingRawOutput.output) ||
    hasNonEmptyString(existingRawOutput.stdout) ||
    hasNonEmptyString(existingRawOutput.stderr);
  return {
    ...baseData,
    rawOutput: {
      ...existingRawOutput,
      ...(hasStructuredOutput ? {} : { output: bufferedOutput.text }),
      ...(bufferedOutput.truncated ? { truncated: true } : {}),
    },
  };
}

function withBufferedToolOutputData(
  event: ProviderRuntimeEvent,
  bufferedOutput: BufferedToolOutput | undefined,
): ProviderRuntimeEvent {
  if (!bufferedOutput) {
    return event;
  }
  if (event.type !== "item.updated" && event.type !== "item.completed") {
    return event;
  }
  if (event.payload.itemType !== "command_execution" && event.payload.itemType !== "file_change") {
    return event;
  }
  return {
    ...event,
    payload: {
      ...event.payload,
      data: mergeBufferedToolOutputData(event.payload.data, bufferedOutput),
    },
  } as ProviderRuntimeEvent;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeNonEmptyString(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

function hasRenderableAssistantText(text: string | undefined): boolean {
  return (text?.trim().length ?? 0) > 0;
}

function proposedPlanIdForTurn(threadId: ThreadId, turnId: TurnId): string {
  return `plan:${threadId}:turn:${turnId}`;
}

function proposedPlanIdFromEvent(event: ProviderRuntimeEvent, threadId: ThreadId): string {
  const turnId = toTurnId(event.turnId);
  if (turnId) {
    return proposedPlanIdForTurn(threadId, turnId);
  }
  if (event.itemId) {
    return `plan:${threadId}:item:${event.itemId}`;
  }
  return `plan:${threadId}:event:${event.eventId}`;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return isJsonObject(value) ? value : undefined;
}

function stableActivityState(activity: {
  readonly createdAt: string;
  readonly sequence?: number | undefined;
  readonly payload: unknown;
}) {
  const status = asObject(activity.payload)?.status;
  return {
    createdAt: activity.createdAt,
    sequence: activity.sequence,
    terminalStatus: status === "failed" || status === "completed" ? status : undefined,
  };
}

function withLastActivityAt(
  payload: OrchestrationThreadActivity["payload"],
  lastActivityAt: string,
): OrchestrationThreadActivity["payload"] {
  return isJsonObject(payload) ? { ...payload, lastActivityAt } : payload;
}

export function collectPersistedGeneratedImagePaths(
  records: ReadonlyArray<ProjectionGeneratedImageActivityRecord>,
): string[] {
  const studioDisplayPathBySourcePath = new Map<string, string>();
  for (const record of records) {
    if (record.kind !== STUDIO_OUTPUTS_ACTIVITY_KIND) {
      continue;
    }
    const payload = asObject(record.payload);
    const data = asObject(payload?.data);
    const generatedImage = asObject(data?.generatedImage);
    const sourcePath = asString(generatedImage?.sourcePath)?.trim();
    const fullPath = asString(generatedImage?.fullPath)?.trim();
    if (sourcePath && fullPath) {
      studioDisplayPathBySourcePath.set(sourcePath, fullPath);
    }
  }

  const paths: string[] = [];
  const seenPaths = new Set<string>();
  const representedSourcePaths = new Set<string>();
  const addPath = (path: string) => {
    if (!seenPaths.has(path)) {
      seenPaths.add(path);
      paths.push(path);
    }
  };

  for (const record of records) {
    if (record.kind !== "tool.completed") {
      continue;
    }
    const payload = asObject(record.payload);
    if (payload?.itemType !== "image_generation") {
      continue;
    }
    const artifact = isCodexGeneratedImageArtifact(payload.data) ? payload.data : undefined;
    if (!artifact) {
      continue;
    }
    representedSourcePaths.add(artifact.path);
    addPath(studioDisplayPathBySourcePath.get(artifact.path) ?? artifact.path);
  }

  for (const [sourcePath, fullPath] of studioDisplayPathBySourcePath) {
    if (!representedSourcePaths.has(sourcePath)) {
      addPath(fullPath);
    }
  }

  return paths;
}

interface SubagentIdentity {
  readonly providerThreadId: string;
  readonly agentId?: string;
  readonly nickname?: string;
  readonly role?: string;
  readonly model?: string;
  readonly modelIsRequestedHint?: boolean;
  readonly prompt?: string;
}

function extractCollabPayload(event: ProviderRuntimeEvent): Record<string, unknown> | undefined {
  const payload = runtimePayloadRecord(event);
  return asObject(payload?.data);
}

function extractSubagentIdentity(
  event: ProviderRuntimeEvent,
  providerThreadId: string,
): SubagentIdentity | undefined {
  const collabPayload = extractCollabPayload(event);
  const item = asObject(collabPayload?.item) ?? collabPayload;
  if (!item) {
    return undefined;
  }
  return resolveSubagentIdentityFromDirectory(
    buildSubagentIdentityDirectory(extractSubagentIdentityHints(item)),
    {
      providerThreadId,
    },
  ) as SubagentIdentity | undefined;
}

const SUBAGENT_PROMPT_TITLE_MAX_CHARS = 60;

function subagentPromptTitle(prompt: string | undefined): string | undefined {
  const firstLine = prompt
    ?.split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    return undefined;
  }
  const collapsed = firstLine.replace(/\s+/gu, " ");
  return collapsed.length > SUBAGENT_PROMPT_TITLE_MAX_CHARS
    ? `${collapsed.slice(0, SUBAGENT_PROMPT_TITLE_MAX_CHARS - 1).trimEnd()}…`
    : collapsed;
}

function subagentThreadTitle(identity: {
  nickname?: string | undefined;
  role?: string | undefined;
  prompt?: string | undefined;
}): string {
  if (identity.nickname && identity.role) {
    return `${identity.nickname} [${identity.role}]`;
  }
  if (identity.nickname) {
    return identity.nickname;
  }
  const promptTitle = subagentPromptTitle(identity.prompt);
  if (promptTitle && identity.role) {
    return `${promptTitle} [${identity.role}]`;
  }
  if (promptTitle) {
    return promptTitle;
  }
  if (identity.role) {
    return `Subagent [${identity.role}]`;
  }
  return "Subagent";
}

function isPlaceholderSubagentThreadTitle(title: string): boolean {
  return /^Subagent(?: \S+)?$/u.test(title.trim());
}

function nextSubagentThreadTitle(
  existing: {
    readonly title: string;
    readonly subagentNickname?: string | null | undefined;
    readonly subagentRole?: string | null | undefined;
  },
  identity: Pick<SubagentIdentity, "nickname" | "role" | "prompt"> | undefined,
): string | undefined {
  const nickname = identity?.nickname ?? existing.subagentNickname ?? undefined;
  const role = identity?.role ?? existing.subagentRole ?? undefined;
  let next: string | undefined;
  if (nickname !== undefined) {
    next =
      identity?.nickname !== undefined || identity?.role !== undefined
        ? subagentThreadTitle({ nickname, role })
        : undefined;
  } else if (isPlaceholderSubagentThreadTitle(existing.title)) {
    next =
      identity?.prompt !== undefined || identity?.role !== undefined
        ? subagentThreadTitle({ role, prompt: identity?.prompt })
        : undefined;
  }
  return next !== undefined && next !== existing.title ? next : undefined;
}

export function selectProviderRuntimeJournalStream(input: {
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;
  readonly streamPersistedEvents?: Stream.Stream<PersistedProviderRuntimeEvent>;
  readonly append: (
    event: ProviderRuntimeEvent,
  ) => Effect.Effect<PersistedProviderRuntimeEvent, unknown>;
}) {
  return (
    input.streamPersistedEvents ??
    input.streamEvents.pipe(
      Stream.mapEffect((event) =>
        input.append(event).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning("provider runtime event journal ingestion failed", {
                  eventId: event.eventId,
                  eventType: event.type,
                  cause: Cause.pretty(cause),
                }).pipe(Effect.as(undefined)),
          ),
        ),
      ),
      Stream.filter(
        (persisted): persisted is NonNullable<typeof persisted> => persisted !== undefined,
      ),
    )
  );
}

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const serverConfig = yield* ServerConfig;
  const managedAttachmentRepository = yield* ManagedAttachmentRepository;
  const gitCore = yield* GitCore;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const providerService = yield* ProviderService;
  const computerService = yield* Effect.serviceOption(ComputerService);
  const deviceService = yield* Effect.serviceOption(DeviceService);
  const recoverySettings = yield* Effect.serviceOption(ServerSettingsService);
  const recoveryLiveAfter = new Date().toISOString();
  const projectionTurnRepository = yield* ProjectionTurnRepository;
  const projectionThreadActivityRepository = yield* ProjectionThreadActivityRepository;
  const projectionThreadSessionRepository = yield* ProjectionThreadSessionRepository;
  const projectionThreadMessageRepository = yield* ProjectionThreadMessageRepository;
  const pendingInteractions = yield* ProjectionPendingInteractionRepository;
  const runtimeEvents = yield* ProviderRuntimeEventRepository;
  const commandReceipts = yield* OrchestrationCommandReceiptRepository;
  const lastActivityFlushByThreadRef = yield* Ref.make(new Map<ThreadId, number>());
  const outstandingTurnIdsByThreadRef = yield* Ref.make<
    ReadonlyMap<ThreadId, ReadonlyMap<TurnId, string | undefined>>
  >(new Map());

  const rememberOutstandingTurn = (threadId: ThreadId, turnId: TurnId, generation?: string) =>
    Ref.update(outstandingTurnIdsByThreadRef, (state) => {
      const next = new Map(state);
      next.set(threadId, new Map(next.get(threadId)).set(turnId, generation));
      return next;
    });
  const forgetOutstandingTurn = (threadId: ThreadId, turnId: TurnId) =>
    Ref.update(outstandingTurnIdsByThreadRef, (state) => {
      const current = state.get(threadId);
      if (!current?.has(turnId)) return state;
      const next = new Map(state);
      const remaining = new Map(current);
      remaining.delete(turnId);
      if (remaining.size === 0) next.delete(threadId);
      else next.set(threadId, remaining);
      return next;
    });
  const clearOutstandingTurns = (threadId: ThreadId, generation?: string) =>
    Ref.update(outstandingTurnIdsByThreadRef, (state) => {
      const current = state.get(threadId);
      if (!current) return state;
      const next = new Map(state);
      const remaining = new Map(
        [...current].filter(
          ([, heldGeneration]) => generation !== undefined && heldGeneration !== generation,
        ),
      );
      if (remaining.size === 0) next.delete(threadId);
      else next.set(threadId, remaining);
      return next;
    });

  // Match request modes and turn ids from either arrival direction: they race and several sends can be outstanding, so no global key works.
  const assistantDeliveryModeBindingsRef = yield* Ref.make<AssistantDeliveryModeBindingState>({
    pendingModesByThreadId: new Map(),
    unmatchedTurnIdsByThreadId: new Map(),
    settledUnmatchedRequestDebtByThreadId: new Map(),
  });
  const cloneAssistantDeliveryModeBindings = (state: AssistantDeliveryModeBindingState) => ({
    pendingModesByThreadId: new Map(state.pendingModesByThreadId),
    unmatchedTurnIdsByThreadId: new Map(state.unmatchedTurnIdsByThreadId),
    settledUnmatchedRequestDebtByThreadId: new Map(state.settledUnmatchedRequestDebtByThreadId),
  });
  const shiftThreadQueue = <Value>(
    queues: Map<ThreadId, ReadonlyArray<Value>>,
    threadId: ThreadId,
  ): Value | undefined => {
    const values = queues.get(threadId) ?? [];
    const value = values[0];
    if (value === undefined) return undefined;
    if (values.length === 1) queues.delete(threadId);
    else queues.set(threadId, values.slice(1));
    return value;
  };
  const assistantDeliveryModeByTurnKey = yield* Cache.makeWith<
    string,
    { readonly mode: AssistantDeliveryMode; readonly settled: boolean }
  >({
    capacity: ASSISTANT_DELIVERY_MODE_BY_TURN_CACHE_CAPACITY,
    timeToLive: (exit) =>
      exit._tag === "Success" && !exit.value.settled
        ? Duration.infinity
        : ASSISTANT_DELIVERY_MODE_BY_TURN_TTL,
    lookup: () => Effect.succeed({ mode: DEFAULT_ASSISTANT_DELIVERY_MODE, settled: true }),
  });
  const bindAssistantDeliveryMode = (key: string, mode: AssistantDeliveryMode, settled = false) =>
    Cache.set(assistantDeliveryModeByTurnKey, key, { mode, settled });
  const settleAssistantDeliveryModes = (threadId: ThreadId, turnId?: TurnId) =>
    Effect.gen(function* () {
      if (turnId) {
        const key = providerTurnKey(threadId, turnId);
        const binding = yield* Cache.getOption(assistantDeliveryModeByTurnKey, key);
        if (Option.isSome(binding) && !binding.value.settled) {
          yield* bindAssistantDeliveryMode(key, binding.value.mode, true);
        }
        return;
      }
      for (const [key, binding] of yield* Cache.entries(assistantDeliveryModeByTurnKey)) {
        if (key.startsWith(`${threadId}:`) && !binding.settled) {
          yield* bindAssistantDeliveryMode(key, binding.mode, true);
        }
      }
    });

  const matchAssistantDeliveryModeRequest = (threadId: ThreadId, mode: AssistantDeliveryMode) =>
    Effect.gen(function* () {
      const matchedTurnId = yield* Ref.modify(assistantDeliveryModeBindingsRef, (state) => {
        const nextState = cloneAssistantDeliveryModeBindings(state);
        const {
          pendingModesByThreadId,
          unmatchedTurnIdsByThreadId,
          settledUnmatchedRequestDebtByThreadId,
        } = nextState;
        const settledRequestDebt = settledUnmatchedRequestDebtByThreadId.get(threadId) ?? 0;
        if (settledRequestDebt > 0) {
          if (settledRequestDebt === 1) {
            settledUnmatchedRequestDebtByThreadId.delete(threadId);
          } else {
            settledUnmatchedRequestDebtByThreadId.set(threadId, settledRequestDebt - 1);
          }
          return [undefined, nextState] as const;
        }
        const unmatchedTurnId = shiftThreadQueue(unmatchedTurnIdsByThreadId, threadId);
        if (!unmatchedTurnId) {
          pendingModesByThreadId.set(threadId, [
            ...(pendingModesByThreadId.get(threadId) ?? []),
            mode,
          ]);
        }
        return [unmatchedTurnId, nextState] as const;
      });
      if (matchedTurnId) {
        yield* bindAssistantDeliveryMode(providerTurnKey(threadId, matchedTurnId), mode);
      }
      return matchedTurnId;
    });

  const matchStartedTurnAssistantDeliveryMode = (
    threadId: ThreadId,
    turnId: TurnId,
    options: { readonly recordUnmatched?: boolean } = {},
  ) =>
    Effect.gen(function* () {
      const key = providerTurnKey(threadId, turnId);
      if (Option.isSome(yield* Cache.getOption(assistantDeliveryModeByTurnKey, key))) {
        return;
      }
      const mode = yield* Ref.modify(assistantDeliveryModeBindingsRef, (state) => {
        const nextState = cloneAssistantDeliveryModeBindings(state);
        const {
          pendingModesByThreadId,
          unmatchedTurnIdsByThreadId,
          settledUnmatchedRequestDebtByThreadId,
        } = nextState;
        const pendingMode = shiftThreadQueue(pendingModesByThreadId, threadId);
        if (pendingMode === undefined) {
          if (options.recordUnmatched === false) {
            const unmatchedTurnIds = unmatchedTurnIdsByThreadId.get(threadId) ?? [];
            const remainingTurnIds = unmatchedTurnIds.filter(
              (unmatchedTurnId) => unmatchedTurnId !== turnId,
            );
            if (remainingTurnIds.length === 0) {
              unmatchedTurnIdsByThreadId.delete(threadId);
            } else if (remainingTurnIds.length !== unmatchedTurnIds.length) {
              unmatchedTurnIdsByThreadId.set(threadId, remainingTurnIds);
            }
            if (remainingTurnIds.length !== unmatchedTurnIds.length) {
              settledUnmatchedRequestDebtByThreadId.set(
                threadId,
                (settledUnmatchedRequestDebtByThreadId.get(threadId) ?? 0) + 1,
              );
            }
            return [undefined, nextState] as const;
          }
          const unmatchedTurnIds = unmatchedTurnIdsByThreadId.get(threadId) ?? [];
          if (!unmatchedTurnIds.includes(turnId)) {
            unmatchedTurnIdsByThreadId.set(threadId, [...unmatchedTurnIds, turnId]);
          }
          return [undefined, nextState] as const;
        }
        return [pendingMode, nextState] as const;
      });
      if (mode) {
        yield* bindAssistantDeliveryMode(key, mode, options.recordUnmatched === false);
      }
    });

  const getAssistantDeliveryMode = (threadId: ThreadId, turnId: TurnId | undefined) =>
    turnId
      ? Cache.getOption(assistantDeliveryModeByTurnKey, providerTurnKey(threadId, turnId)).pipe(
          Effect.map((binding) =>
            Option.isSome(binding) ? binding.value.mode : DEFAULT_ASSISTANT_DELIVERY_MODE,
          ),
        )
      : Effect.succeed(DEFAULT_ASSISTANT_DELIVERY_MODE);

  const clearAssistantDeliveryModeBindingsForThread = (threadId: ThreadId) =>
    Ref.update(assistantDeliveryModeBindingsRef, (state) => {
      if (
        !state.pendingModesByThreadId.has(threadId) &&
        !state.unmatchedTurnIdsByThreadId.has(threadId) &&
        !state.settledUnmatchedRequestDebtByThreadId.has(threadId)
      ) {
        return state;
      }
      const nextState = cloneAssistantDeliveryModeBindings(state);
      nextState.pendingModesByThreadId.delete(threadId);
      nextState.unmatchedTurnIdsByThreadId.delete(threadId);
      nextState.settledUnmatchedRequestDebtByThreadId.delete(threadId);
      return nextState;
    });

  const turnMessageIdsByTurnKey = yield* Cache.make<string, Set<MessageId>>({
    capacity: TURN_MESSAGE_IDS_BY_TURN_CACHE_CAPACITY,
    timeToLive: Duration.infinity,
    lookup: () => Effect.succeed(new Set<MessageId>()),
  });

  const bufferedAssistantTextByMessageId = yield* Cache.make<MessageId, string>({
    capacity: BUFFERED_MESSAGE_TEXT_BY_MESSAGE_ID_CACHE_CAPACITY,
    timeToLive: Duration.infinity,
    lookup: () => Effect.succeed(""),
  });

  const bufferedProposedPlanById = yield* Cache.make<string, { text: string; createdAt: string }>({
    capacity: BUFFERED_PROPOSED_PLAN_BY_ID_CACHE_CAPACITY,
    timeToLive: BUFFERED_PROPOSED_PLAN_BY_ID_TTL,
    lookup: () => Effect.succeed({ text: "", createdAt: "" }),
  });
  const bufferedToolOutputByKey = yield* Cache.make<string, BufferedToolOutput | undefined>({
    capacity: BUFFERED_TOOL_OUTPUT_BY_KEY_CACHE_CAPACITY,
    timeToLive: BUFFERED_TOOL_OUTPUT_BY_KEY_TTL,
    lookup: () => Effect.succeed(undefined),
  });
  const bufferedReasoningSummaryByKey = yield* Cache.make<
    string,
    BufferedReasoningSummary | undefined
  >({
    capacity: BUFFERED_REASONING_SUMMARY_BY_KEY_CACHE_CAPACITY,
    timeToLive: BUFFERED_REASONING_SUMMARY_BY_KEY_TTL,
    lookup: () => Effect.succeed(undefined),
  });
  const stableActivityById = yield* Cache.make<
    string,
    ReturnType<typeof stableActivityState> | undefined
  >({
    capacity: BUFFERED_REASONING_SUMMARY_BY_KEY_CACHE_CAPACITY,
    timeToLive: BUFFERED_REASONING_SUMMARY_BY_KEY_TTL,
    lookup: () => Effect.succeed(undefined),
  });
  const pendingGeneratedImagesByTurnKey = yield* Cache.make<string, ReadonlyArray<string>>({
    capacity: PENDING_GENERATED_IMAGES_CACHE_CAPACITY,
    timeToLive: PENDING_GENERATED_IMAGES_TTL,
    lookup: () => Effect.succeed([]),
  });
  const latestActivityUpdateFingerprintByKey = yield* Cache.make<string, string | undefined>({
    capacity: ACTIVITY_UPDATE_FINGERPRINT_CACHE_CAPACITY,
    timeToLive: ACTIVITY_UPDATE_FINGERPRINT_TTL,
    lookup: () => Effect.succeed(undefined),
  });
  // A delta after the terminal event finalized the turn is delivered and settled at once; nothing would complete that turn again.
  const finalizedTurnKeys = yield* Cache.make<string, boolean>({
    capacity: SETTLED_TURN_STATE_CACHE_CAPACITY,
    timeToLive: SETTLED_TURN_STATE_TTL,
    lookup: () => Effect.succeed(false),
  });
  const skippedEmptyAssistantMessageByTurnKey = yield* Cache.make<string, MessageId | undefined>({
    capacity: SETTLED_TURN_STATE_CACHE_CAPACITY,
    timeToLive: SETTLED_TURN_STATE_TTL,
    lookup: () => Effect.succeed(undefined),
  });
  const isTurnFinalized = (threadId: ThreadId, turnId: TurnId) =>
    Effect.gen(function* () {
      const key = providerTurnKey(threadId, turnId);
      const cached = yield* Cache.getOption(finalizedTurnKeys, key);
      if (Option.isSome(cached)) return cached.value;
      // A restart or eviction must not leave a new item of an ended turn streaming; open turns are cached to keep this off the per-delta path.
      const turn = yield* projectionTurnRepository.getByTurnId({ threadId, turnId });
      const finalized =
        Option.isSome(turn) &&
        (turn.value.state === "completed" ||
          turn.value.state === "interrupted" ||
          turn.value.state === "error");
      yield* Cache.set(finalizedTurnKeys, key, finalized);
      return finalized;
    });
  const markTurnFinalized = (threadId: ThreadId, turnId: TurnId) =>
    Cache.set(finalizedTurnKeys, providerTurnKey(threadId, turnId), true);
  const providerDiffPlaceholdersRef = yield* Ref.make(new Map<string, ProviderDiffPlaceholder>());
  const nativeChildIdsBySourceTurn = yield* Cache.make<string, NativeChildSlotState>({
    capacity: NATIVE_CHILD_IDS_BY_SOURCE_TURN_CACHE_CAPACITY,
    timeToLive: NATIVE_CHILD_IDS_BY_SOURCE_TURN_TTL,
    lookup: () =>
      Effect.succeed({
        initialized: false,
        childIds: new Set<string>(),
        overflowNoticeAttempted: false,
      }),
  });

  const claimNativeChildSlot = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    sourceTurnId: TurnId | null,
    childThreadId: ThreadId,
  ) {
    const budgetKey = `${parentThreadId}:${sourceTurnId ?? "session"}`;
    const slotState = yield* Cache.get(nativeChildIdsBySourceTurn, budgetKey);
    if (!slotState.initialized) {
      const snapshot = yield* projectionSnapshotQuery.getShellSnapshot();
      for (const thread of snapshot.threads) {
        if (
          thread.parentThreadId === parentThreadId &&
          (thread.sourceTurnId ?? null) === sourceTurnId
        ) {
          slotState.childIds.add(thread.id);
        }
      }
      slotState.initialized = true;
    }
    const childIds = slotState.childIds;
    if (childIds.has(childThreadId)) {
      return { admitted: true, budgetKey } as const;
    }
    if (childIds.size >= MAX_NATIVE_CHILDREN_PER_PARENT_TURN) {
      const firstOverflow = !slotState.overflowNoticeAttempted;
      slotState.overflowNoticeAttempted = true;
      return { admitted: false, budgetKey, firstOverflow } as const;
    }
    childIds.add(childThreadId);
    return { admitted: true, budgetKey } as const;
  });

  // A rollback may commit between reading the journal and dispatch; consume only this obsolete write.
  const dispatchAssistantMessage = (
    command: Extract<
      OrchestrationCommand,
      { type: "thread.message.assistant.delta" | "thread.message.assistant.complete" }
    >,
  ) =>
    orchestrationEngine
      .dispatch(command)
      .pipe(Effect.catchTag("OrchestrationTurnRemovedError", () => Effect.void));

  const dispatchActivityUpdate = Effect.fnUntraced(function* (
    event: ProviderRuntimeEvent,
    threadId: ThreadId,
    activity: OrchestrationThreadActivity,
  ) {
    const isClaudeReasoning =
      event.provider === "claudeAgent" &&
      (event.type === "item.updated" || event.type === "item.completed") &&
      event.payload.itemType === "reasoning";
    const hasStableActivity =
      isClaudeReasoning || providerRuntimeCommandProgressKey(event) !== undefined;
    let updatedAt: string | undefined;
    if (hasStableActivity) {
      const cached = Option.getOrUndefined(yield* Cache.getOption(stableActivityById, activity.id));
      const durable = cached
        ? undefined
        : Option.getOrUndefined(
            yield* projectionThreadActivityRepository.getById({
              threadId,
              activityId: activity.id,
            }),
          );
      const previous = cached ?? (durable ? stableActivityState(durable) : undefined);
      if (previous) {
        yield* Cache.set(stableActivityById, activity.id, previous);
        if (
          previous.terminalStatus === "failed" ||
          (previous.terminalStatus === "completed" &&
            asObject(activity.payload)?.status !== "completed")
        )
          return;
        updatedAt = activity.createdAt;
        activity = { ...activity, createdAt: previous.createdAt, sequence: previous.sequence };
      }
    }
    const key = providerActivityUpdateDedupeKey(event, threadId, activity);
    const fingerprint = key ? providerActivityUpdateFingerprint(activity) : undefined;
    if (key && fingerprint) {
      const previous = yield* Cache.getOption(latestActivityUpdateFingerprintByKey, key);
      if (Option.isSome(previous) && previous.value === fingerprint) {
        return;
      }
    }
    if (updatedAt !== undefined) {
      activity = { ...activity, payload: withLastActivityAt(activity.payload, updatedAt) };
    }

    yield* orchestrationEngine.dispatch({
      type: "thread.activity.append",
      commandId: providerCommandId(
        event,
        "thread-activity-append",
        `${threadId}:${activity.kind}:${activity.id}`,
      ),
      threadId,
      activity,
      createdAt: activity.createdAt,
    });
    if (hasStableActivity) {
      yield* Cache.set(stableActivityById, activity.id, stableActivityState(activity));
    }
    if (key && fingerprint) {
      yield* Cache.set(latestActivityUpdateFingerprintByKey, key, fingerprint);
    }
    if (
      event.provider === "devin" &&
      activity.kind === "tool.completed" &&
      asObject(activity.payload)?.itemType === "collab_agent_tool_call"
    ) {
      const updateKey = providerActivityUpdateDedupeKey(event, threadId, {
        ...activity,
        kind: "tool.updated",
      });
      if (updateKey) yield* Cache.invalidate(latestActivityUpdateFingerprintByKey, updateKey);
    }
  });

  const clearActivityUpdateFingerprints = Effect.fnUntraced(function* (threadId: ThreadId) {
    const keyPrefix = `${threadId}:`;
    yield* Effect.forEach(
      Array.from(yield* Cache.keys(latestActivityUpdateFingerprintByKey)),
      (key) =>
        key.startsWith(keyPrefix)
          ? Cache.invalidate(latestActivityUpdateFingerprintByKey, key)
          : Effect.void,
    );
  });

  const getThreadDetail = Effect.fnUntraced(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<OrchestrationThreadWithoutActivities | undefined> {
    return Option.getOrUndefined(
      yield* projectionSnapshotQuery
        .getThreadDetailWithoutActivitiesById(threadId)
        .pipe(Effect.catch(() => Effect.succeed(Option.none()))),
    );
  });

  // Cache shell details across consecutive content.delta events (500ms) so streaming does not run a 3-query transaction per delta.
  const DELTA_THREAD_SHELL_CACHE_TTL_MS = 500;
  const deltaThreadShellCache = new Map<
    ThreadId,
    {
      readonly detail: OrchestrationThreadWithoutActivities;
      readonly expiresAtMs: number;
    }
  >();

  const getThreadShellDetail = Effect.fnUntraced(function* (
    threadId: ThreadId,
    options?: { readonly allowDeltaCache?: boolean },
  ): Effect.fn.Return<OrchestrationThreadWithoutActivities | undefined> {
    if (options?.allowDeltaCache) {
      const cached = deltaThreadShellCache.get(threadId);
      if (cached && cached.expiresAtMs > Date.now()) {
        return cached.detail;
      }
      deltaThreadShellCache.delete(threadId);
    } else {
      deltaThreadShellCache.delete(threadId);
    }
    const shell = Option.getOrUndefined(
      yield* projectionSnapshotQuery
        .getThreadShellById(threadId)
        .pipe(Effect.catch(() => Effect.succeed(Option.none()))),
    );
    if (!shell) {
      deltaThreadShellCache.delete(threadId);
      return undefined;
    }
    const detail = threadDetailFromShell(shell);
    if (options?.allowDeltaCache) {
      if (deltaThreadShellCache.size >= 128) {
        deltaThreadShellCache.clear();
      }
      deltaThreadShellCache.set(threadId, {
        detail,
        expiresAtMs: Date.now() + DELTA_THREAD_SHELL_CACHE_TTL_MS,
      });
    }
    return detail;
  });

  const getProjectShell = Effect.fnUntraced(function* (
    thread: Pick<OrchestrationThread, "projectId">,
  ): Effect.fn.Return<OrchestrationProjectShell | undefined> {
    return Option.getOrUndefined(
      yield* projectionSnapshotQuery
        .getProjectShellById(thread.projectId)
        .pipe(Effect.catch(() => Effect.succeed(Option.none()))),
    );
  });

  const isGitRepoForThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const thread = Option.getOrUndefined(
      yield* projectionSnapshotQuery
        .getThreadShellById(threadId)
        .pipe(Effect.catch(() => Effect.succeed(Option.none()))),
    );
    if (!thread) {
      return false;
    }
    const project = yield* getProjectShell(thread);
    if (!project) {
      return false;
    }
    const workspaceCwd = resolveThreadWorkspaceCwd({
      thread,
      projects: [project],
    });
    if (!workspaceCwd) {
      return false;
    }
    return isGitRepository(workspaceCwd);
  });

  const supportsLiveTurnDiffPatch = Effect.fnUntraced(function* (
    provider: ProviderRuntimeEvent["provider"],
  ) {
    if (!isProviderKind(provider)) {
      return false;
    }
    const capabilities = yield* providerService
      .getCapabilities(provider)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    return capabilities?.supportsLiveTurnDiffPatch === true;
  });

  const clearProviderDiffPlaceholder = (threadId: ThreadId, turnId: TurnId) =>
    Ref.update(providerDiffPlaceholdersRef, (placeholders) => {
      const next = new Map(placeholders);
      next.delete(providerTurnKey(threadId, turnId));
      return next;
    });

  const rememberAssistantMessageId = (threadId: ThreadId, turnId: TurnId, messageId: MessageId) =>
    Cache.getOption(turnMessageIdsByTurnKey, providerTurnKey(threadId, turnId)).pipe(
      Effect.flatMap((existingIds) =>
        Cache.set(
          turnMessageIdsByTurnKey,
          providerTurnKey(threadId, turnId),
          Option.match(existingIds, {
            onNone: () => new Set([messageId]),
            onSome: (ids) => {
              const nextIds = new Set(ids);
              nextIds.add(messageId);
              return nextIds;
            },
          }),
        ),
      ),
    );

  const forgetAssistantMessageId = (threadId: ThreadId, turnId: TurnId, messageId: MessageId) =>
    Cache.getOption(turnMessageIdsByTurnKey, providerTurnKey(threadId, turnId)).pipe(
      Effect.flatMap((existingIds) =>
        Option.match(existingIds, {
          onNone: () => Effect.void,
          onSome: (ids) => {
            const nextIds = new Set(ids);
            nextIds.delete(messageId);
            if (nextIds.size === 0) {
              return Cache.invalidate(turnMessageIdsByTurnKey, providerTurnKey(threadId, turnId));
            }
            return Cache.set(turnMessageIdsByTurnKey, providerTurnKey(threadId, turnId), nextIds);
          },
        }),
      ),
    );

  const getAssistantMessageIdsForTurn = (threadId: ThreadId, turnId: TurnId) =>
    Cache.getOption(turnMessageIdsByTurnKey, providerTurnKey(threadId, turnId)).pipe(
      Effect.map((existingIds) =>
        Option.getOrElse(existingIds, (): Set<MessageId> => new Set<MessageId>()),
      ),
    );

  const clearAssistantMessageIdsForTurn = (threadId: ThreadId, turnId: TurnId) =>
    Cache.invalidate(turnMessageIdsByTurnKey, providerTurnKey(threadId, turnId));

  const getTrackedAssistantTurnIdsForThread = (threadId: ThreadId) =>
    Cache.keys(turnMessageIdsByTurnKey).pipe(
      Effect.map((keys) => {
        const prefix = `${threadId}:`;
        return Array.from(keys)
          .filter((key) => key.startsWith(prefix))
          .map((key) => TurnId.makeUnsafe(key.slice(prefix.length)));
      }),
    );

  const getBufferedAssistantText = (messageId: MessageId) =>
    Cache.getOption(bufferedAssistantTextByMessageId, messageId).pipe(
      Effect.map(Option.getOrElse(() => "")),
    );

  const appendBufferedProposedPlan = (planId: string, delta: string, createdAt: string) =>
    Cache.getOption(bufferedProposedPlanById, planId).pipe(
      Effect.flatMap((existingEntry) => {
        const existing = Option.getOrUndefined(existingEntry);
        return Cache.set(bufferedProposedPlanById, planId, {
          text: appendCappedBufferedText(
            existing?.text ?? "",
            delta,
            MAX_BUFFERED_PROPOSED_PLAN_CHARS,
          ),
          createdAt:
            existing?.createdAt && existing.createdAt.length > 0 ? existing.createdAt : createdAt,
        });
      }),
    );

  const getBufferedProposedPlan = (planId: string) =>
    Cache.getOption(bufferedProposedPlanById, planId).pipe(Effect.map(Option.getOrUndefined));

  const appendBufferedToolOutput = (key: string, delta: string, sequence: number) =>
    Cache.getOption(bufferedToolOutputByKey, key).pipe(
      Effect.flatMap((existingEntry) => {
        const existing = Option.getOrUndefined(existingEntry);
        if (alreadyApplied(existing?.appliedThroughSequence, sequence)) return Effect.void;
        const existingText = existing?.text ?? "";
        const truncated = existingText.length + delta.length > MAX_BUFFERED_TOOL_OUTPUT_CHARS;
        return Cache.set(bufferedToolOutputByKey, key, {
          text: appendCappedBufferedText(existingText, delta, MAX_BUFFERED_TOOL_OUTPUT_CHARS),
          truncated: existing?.truncated === true || truncated,
          appliedThroughSequence: sequence,
        });
      }),
    );

  const getBufferedToolOutput = (key: string) =>
    Cache.getOption(bufferedToolOutputByKey, key).pipe(
      Effect.map((existingEntry) => Option.getOrUndefined(existingEntry)),
    );

  const appendBufferedReasoningSummary = (
    key: string,
    event: Extract<ProviderRuntimeEvent, { readonly type: "content.delta" }>,
    sequence: number | undefined,
  ) =>
    Cache.getOption(bufferedReasoningSummaryByKey, key).pipe(
      Effect.flatMap((existingEntry) => {
        const summaryIndex = event.payload.summaryIndex ?? 0;
        const delta = event.payload.delta;
        if (
          summaryIndex < 0 ||
          summaryIndex >= MAX_BUFFERED_REASONING_SUMMARY_PARTS ||
          delta.length === 0
        ) {
          return Effect.void;
        }
        const existingSummary = Option.getOrUndefined(existingEntry);
        if (alreadyApplied(existingSummary?.appliedThroughSequence, sequence)) {
          return Effect.void;
        }
        const parts = new Map(existingSummary?.parts ?? []);
        const existingPart = parts.get(summaryIndex) ?? "";
        const otherChars = Array.from(parts.entries()).reduce(
          (total, [index, text]) => total + (index === summaryIndex ? 0 : text.length),
          0,
        );
        const partLimit = Math.max(0, MAX_BUFFERED_REASONING_SUMMARY_CHARS - otherChars);
        if (partLimit === 0) {
          return Effect.void;
        }
        parts.set(summaryIndex, appendCappedBufferedText(existingPart, delta, partLimit));
        return Cache.set(bufferedReasoningSummaryByKey, key, {
          ...existingSummary,
          parts,
          sourceEvent: event,
          createdAt: existingSummary?.createdAt ?? event.createdAt,
          sequence: existingSummary?.sequence ?? sequence,
          ...(sequence !== undefined ? { appliedThroughSequence: sequence } : {}),
        });
      }),
    );

  const getBufferedReasoningSummary = (key: string) =>
    Cache.getOption(bufferedReasoningSummaryByKey, key).pipe(Effect.map(Option.getOrUndefined));

  const publishReasoningPreview = Effect.fnUntraced(function* (key: string, threadId: ThreadId) {
    const summary = Option.getOrUndefined(
      yield* Cache.getOption(bufferedReasoningSummaryByKey, key),
    );
    if (!summary || summary.sourceEvent.provider !== "claudeAgent") return;
    const previewAt = Date.parse(summary.sourceEvent.createdAt);
    if (
      summary.lastPreviewAt !== undefined &&
      previewAt - summary.lastPreviewAt < REASONING_PREVIEW_INTERVAL_MS
    )
      return;
    const detail = joinedBufferedReasoningSummary(summary);
    if (!detail) return;
    const event: ProviderRuntimeEvent = {
      ...summary.sourceEvent,
      type: "item.updated",
      createdAt: summary.createdAt,
      payload: { itemType: "reasoning", status: "inProgress", detail },
    };
    for (const activity of projectProviderRuntimeActivities(event, summary.sequence)) {
      yield* dispatchActivityUpdate(event, threadId, activity);
    }
    yield* Cache.set(bufferedReasoningSummaryByKey, key, { ...summary, lastPreviewAt: previewAt });
  });

  const settleBufferedReasoningSummaries = (
    threadId: ThreadId,
    terminalEvent: ProviderRuntimeEvent,
    turnId?: TurnId,
  ) => {
    const prefix = turnId ? `${threadId}:${turnId}:` : `${threadId}:`;
    const status =
      terminalEvent.type === "runtime.error" ||
      terminalEvent.type === "turn.aborted" ||
      (terminalEvent.type === "turn.completed" && terminalEvent.payload.state !== "completed") ||
      (terminalEvent.type === "session.exited" && terminalEvent.payload.exitKind === "error")
        ? "failed"
        : "completed";
    return Cache.keys(bufferedReasoningSummaryByKey).pipe(
      Effect.flatMap((keys) =>
        Effect.forEach(
          Array.from(keys).filter((key) => key.startsWith(prefix)),
          (key) =>
            getBufferedReasoningSummary(key).pipe(
              Effect.flatMap((summary) => {
                const detail = joinedBufferedReasoningSummary(summary);
                if (!summary || !detail || !summary.sourceEvent.itemId) {
                  return Cache.invalidate(bufferedReasoningSummaryByKey, key);
                }
                const completionEvent: ProviderRuntimeEvent = {
                  ...summary.sourceEvent,
                  eventId: EventId.makeUnsafe(
                    `${terminalEvent.eventId}:reasoning:${summary.sourceEvent.itemId}`,
                  ),
                  threadId,
                  type: "item.completed",
                  ...(summary.sourceEvent.provider === "claudeAgent" ||
                  summary.sourceEvent.provider === "opencode"
                    ? { createdAt: summary.createdAt }
                    : {}),
                  payload: {
                    itemType: "reasoning",
                    status,
                    title: "Reasoning",
                    detail,
                  },
                };
                return Effect.forEach(
                  projectProviderRuntimeActivities(
                    completionEvent,
                    summary.sourceEvent.provider === "claudeAgent" ? summary.sequence : undefined,
                  ),
                  (activity) => dispatchActivityUpdate(completionEvent, threadId, activity),
                ).pipe(Effect.andThen(Cache.invalidate(bufferedReasoningSummaryByKey, key)));
              }),
            ),
        ).pipe(Effect.asVoid),
      ),
    );
  };

  const clearAssistantMessageState = (threadId: ThreadId, messageId: MessageId) =>
    Effect.gen(function* () {
      const segmentKey = assistantMessageSegmentKey(threadId, messageId);
      bufferedTextSegmentsByMessageKey.delete(segmentKey);
      bufferedTextSpilledByMessageKey.delete(segmentKey);
      const statesForThread = segmentStateByThreadId.get(threadId);
      statesForThread?.delete(messageId);
      if (statesForThread?.size === 0) {
        segmentStateByThreadId.delete(threadId);
      }
      yield* Cache.invalidate(bufferedAssistantTextByMessageId, messageId);
    });

  const resolveAssistantCompletionMessageId = (input: {
    event: ProviderRuntimeEvent;
    thread: OrchestrationThreadWithoutActivities;
    turnId?: TurnId;
  }) =>
    Effect.gen(function* () {
      if (input.turnId) {
        const knownAssistantMessageIds = yield* getAssistantMessageIdsForTurn(
          input.thread.id,
          input.turnId,
        );
        if (input.event.itemId) {
          const eventMessageId = MessageId.makeUnsafe(`assistant:${input.event.itemId}`);
          if (knownAssistantMessageIds.has(eventMessageId)) {
            return eventMessageId;
          }
          // A completion naming its own item may only adopt the turn-scoped message from item-less deltas; others belong to a different item.
          const turnScopedMessageId = MessageId.makeUnsafe(`assistant:${input.turnId}`);
          return knownAssistantMessageIds.has(turnScopedMessageId)
            ? turnScopedMessageId
            : eventMessageId;
        }
        if (knownAssistantMessageIds.size === 1) {
          const [onlyMessageId] = knownAssistantMessageIds;
          if (onlyMessageId) {
            return onlyMessageId;
          }
        }
        if (knownAssistantMessageIds.size > 1) {
          const preferredKnownMessage = input.thread.messages
            .filter(
              (message: OrchestrationThread["messages"][number]) =>
                message.role === "assistant" &&
                message.turnId === input.turnId &&
                knownAssistantMessageIds.has(message.id),
            )
            .toSorted(
              (
                left: OrchestrationThread["messages"][number],
                right: OrchestrationThread["messages"][number],
              ) => {
                if (left.streaming !== right.streaming) {
                  return left.streaming ? -1 : 1;
                }
                return (
                  right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id)
                );
              },
            )[0];
          if (preferredKnownMessage) {
            return preferredKnownMessage.id;
          }
        }
        return MessageId.makeUnsafe(`assistant:${input.turnId}`);
      }

      if (input.event.itemId) {
        return MessageId.makeUnsafe(`assistant:${input.event.itemId}`);
      }

      return MessageId.makeUnsafe(`assistant:${input.event.eventId}`);
    });

  const dispatchFinalAssistantTextSegments = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    messageId: MessageId;
    turnId?: TurnId;
    createdAt: string;
    tagBase: string;
    text: string;
  }) =>
    Effect.gen(function* () {
      const segmentKey = assistantMessageSegmentKey(input.threadId, input.messageId);
      const segments = bufferedTextSegmentsByMessageKey.get(segmentKey) ?? [];
      const spilled = bufferedTextSpilledByMessageKey.has(segmentKey);
      if (segments.length > 1 && !spilled) {
        for (const [segmentIndex, segment] of segments.entries()) {
          yield* dispatchAssistantMessage({
            type: "thread.message.assistant.delta",
            commandId: providerCommandId(
              input.event,
              `${input.tagBase}-segment-${segmentIndex}`,
              input.messageId,
            ),
            threadId: input.threadId,
            messageId: input.messageId,
            delta: segment.text,
            ...(input.turnId ? { turnId: input.turnId } : {}),
            ...(segment.startedAt ? { segmentStartedAt: segment.startedAt } : {}),
            segmentSequence: segment.sequence,
            createdAt: input.createdAt,
          });
        }
        return;
      }
      const bufferedSegmentStartedAt = spilled ? undefined : segments[0]?.startedAt;
      const bufferedSegmentSequence = spilled ? undefined : segments[0]?.sequence;
      yield* dispatchAssistantMessage({
        type: "thread.message.assistant.delta",
        commandId: providerCommandId(input.event, input.tagBase, input.messageId),
        threadId: input.threadId,
        messageId: input.messageId,
        delta: input.text,
        ...(input.turnId ? { turnId: input.turnId } : {}),
        ...(bufferedSegmentStartedAt ? { segmentStartedAt: bufferedSegmentStartedAt } : {}),
        ...(bufferedSegmentSequence !== undefined
          ? { segmentSequence: bufferedSegmentSequence }
          : {}),
        createdAt: input.createdAt,
      });
    });

  const flushBufferedAssistantMessageDelta = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    messageId: MessageId;
    turnId?: TurnId;
    createdAt: string;
    commandTag: string;
  }) =>
    Effect.gen(function* () {
      const bufferedText = yield* getBufferedAssistantText(input.messageId);
      if (!hasRenderableAssistantText(bufferedText)) {
        const segmentKey = assistantMessageSegmentKey(input.threadId, input.messageId);
        bufferedTextSegmentsByMessageKey.delete(segmentKey);
        bufferedTextSpilledByMessageKey.delete(segmentKey);
        return false;
      }

      yield* dispatchFinalAssistantTextSegments({
        event: input.event,
        threadId: input.threadId,
        messageId: input.messageId,
        ...(input.turnId ? { turnId: input.turnId } : {}),
        createdAt: input.createdAt,
        tagBase: input.commandTag,
        text: bufferedText,
      });
      const segmentKey = assistantMessageSegmentKey(input.threadId, input.messageId);
      bufferedTextSegmentsByMessageKey.delete(segmentKey);
      bufferedTextSpilledByMessageKey.delete(segmentKey);
      yield* Cache.invalidate(bufferedAssistantTextByMessageId, input.messageId);
      return true;
    });

  const flushBufferedAssistantMessagesForTurn = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    turnId: TurnId;
    createdAt: string;
    commandTag: string;
  }) =>
    Effect.gen(function* () {
      const assistantMessageIds = yield* getAssistantMessageIdsForTurn(
        input.threadId,
        input.turnId,
      );
      for (const assistantMessageId of assistantMessageIds) {
        yield* flushBufferedAssistantMessageDelta({
          event: input.event,
          threadId: input.threadId,
          messageId: assistantMessageId,
          turnId: input.turnId,
          createdAt: input.createdAt,
          commandTag: input.commandTag,
        });
      }
    });

  const finalizeBufferedAssistantMessagesForTurn = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    turnId: TurnId;
    createdAt: string;
    commandTag: string;
    finalDeltaCommandTag: string;
  }) =>
    Effect.gen(function* () {
      const assistantMessageIds = yield* getAssistantMessageIdsForTurn(
        input.threadId,
        input.turnId,
      );
      yield* Effect.forEach(assistantMessageIds, (assistantMessageId) =>
        finalizeAssistantMessage({
          event: input.event,
          threadId: input.threadId,
          messageId: assistantMessageId,
          turnId: input.turnId,
          createdAt: input.createdAt,
          commandTag: input.commandTag,
          finalDeltaCommandTag: input.finalDeltaCommandTag,
        }),
      );
      yield* clearAssistantMessageIdsForTurn(input.threadId, input.turnId);
    });

  // Late buffered text of a finalized turn stays held until a late completion claims it; the next lifecycle boundary proves none comes.
  const settleLateBufferedTurns = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    createdAt: string;
  }) =>
    Effect.gen(function* () {
      for (const trackedTurnId of yield* getTrackedAssistantTurnIdsForThread(input.threadId)) {
        if (!(yield* isTurnFinalized(input.threadId, trackedTurnId))) continue;
        yield* finalizeBufferedAssistantMessagesForTurn({
          event: input.event,
          threadId: input.threadId,
          turnId: trackedTurnId,
          createdAt: input.createdAt,
          commandTag: "assistant-complete-late",
          finalDeltaCommandTag: "assistant-delta-late",
        });
      }
    });

  const stageInlineMessageImages = (
    threadId: ThreadId,
    messageId: MessageId,
    commandId: string,
    appendedText = "",
  ) =>
    Effect.gen(function* () {
      const receipt = yield* commandReceipts.getByCommandId({
        commandId: CommandId.makeUnsafe(commandId),
      });
      if (Option.isSome(receipt) && receipt.value.status === "accepted") {
        const sequence = receipt.value.resultSequence;
        const committed = yield* Stream.runCollect(
          orchestrationEngine.readEventsThrough(Math.max(0, sequence - 1), sequence, 1),
        );
        const event = committed[0];
        if (
          event?.type !== "thread.message-sent" ||
          event.commandId !== commandId ||
          event.payload.threadId !== threadId ||
          event.payload.messageId !== messageId ||
          event.payload.role !== "assistant"
        ) {
          return yield* new OrchestrationCommandInternalError({
            commandId,
            commandType: "assistant-image-finalization-replay",
            detail: "The accepted assistant message event is unavailable.",
          });
        }
        const attachments = event.payload.attachments?.filter((item) => item.type === "image");
        return { attachments, attachmentIds: attachments?.map((item) => item.id) ?? [] };
      }
      return yield* Effect.gen(function* () {
        const stored = yield* projectionThreadMessageRepository.getByThreadAndMessageId({
          threadId,
          messageId,
        });
        if (Option.isNone(stored)) return { attachments: [], attachmentIds: [] };
        const text = `${stored.value.text}${appendedText}`;
        if (!text.includes("![")) return { attachments: [], attachmentIds: [] };
        const shell = yield* projectionSnapshotQuery.getThreadShellById(threadId);
        if (Option.isNone(shell)) return { attachments: [], attachmentIds: [] };
        const project = yield* getProjectShell(shell.value);
        if (!project) return { attachments: [], attachmentIds: [] };
        const cwd = resolveThreadWorkspaceCwd({ thread: shell.value, projects: [project] });
        if (!cwd) return { attachments: [], attachmentIds: [] };
        return yield* stageAssistantImageAttachments({
          text,
          threadId,
          messageId,
          commandId,
          cwd,
          sourceRoots: [cwd],
          attachmentsDir: serverConfig.attachmentsDir,
          additionalSourceRoots: listLocalPreviewWorktreeRoots({ cwd }).pipe(
            Effect.provideService(GitCore, gitCore),
          ),
          existingAttachments: stored.value.attachments ?? [],
          repository: managedAttachmentRepository,
        });
      }).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
          return Effect.logWarning("assistant image snapshots unavailable").pipe(
            Effect.as({ attachments: [], attachmentIds: [] }),
          );
        }),
        Effect.map((prepared) => ({
          ...prepared,
          attachments: prepared.attachments.length ? prepared.attachments : undefined,
        })),
      );
    });

  const completeAssistantMessage = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    messageId: MessageId;
    turnId?: TurnId;
    createdAt: string;
    commandTag: string;
    asyncQuestions?: import("@synara/contracts").AsyncUserInputQuestions;
  }) =>
    Effect.gen(function* () {
      const commandId = providerCommandId(input.event, input.commandTag, input.messageId);
      const prepared = yield* stageInlineMessageImages(input.threadId, input.messageId, commandId);
      yield* dispatchAssistantMessage({
        type: "thread.message.assistant.complete",
        commandId,
        threadId: input.threadId,
        messageId: input.messageId,
        ...(prepared.attachments !== undefined ? { attachments: prepared.attachments } : {}),
        ...(input.asyncQuestions ? { asyncQuestions: input.asyncQuestions } : {}),
        ...(input.turnId ? { turnId: input.turnId } : {}),
        createdAt: input.createdAt,
      });
    });

  const finalizeAssistantMessage = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    messageId: MessageId;
    turnId?: TurnId;
    createdAt: string;
    commandTag: string;
    finalDeltaCommandTag: string;
    fallbackText?: string;
    asyncQuestions?: import("@synara/contracts").AsyncUserInputQuestions;
  }) =>
    Effect.gen(function* () {
      const bufferedText = yield* getBufferedAssistantText(input.messageId);
      const text =
        bufferedText.length > 0
          ? bufferedText
          : (input.fallbackText?.trim().length ?? 0) > 0
            ? input.fallbackText!
            : "";

      if (hasRenderableAssistantText(text)) {
        yield* dispatchFinalAssistantTextSegments({
          event: input.event,
          threadId: input.threadId,
          messageId: input.messageId,
          ...(input.turnId ? { turnId: input.turnId } : {}),
          createdAt: input.createdAt,
          tagBase: input.finalDeltaCommandTag,
          text,
        });
      } else if (
        !input.asyncQuestions &&
        Option.isNone(
          yield* projectionThreadMessageRepository.getByThreadAndMessageId({
            threadId: input.threadId,
            messageId: input.messageId,
          }),
        )
      ) {
        if (input.turnId) {
          yield* Cache.set(
            skippedEmptyAssistantMessageByTurnKey,
            providerTurnKey(input.threadId, input.turnId),
            input.messageId,
          );
        }
        yield* clearAssistantMessageState(input.threadId, input.messageId);
        return;
      }

      yield* completeAssistantMessage(input);
      yield* clearAssistantMessageState(input.threadId, input.messageId);
    });

  const appendGeneratedImagesToAssistantMessage = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    targetMessage:
      | Pick<OrchestrationThread["messages"][number], "id" | "text" | "streaming">
      | undefined;
    newMessageId: MessageId;
    imagePaths: ReadonlyArray<string>;
    turnId?: TurnId;
    createdAt: string;
  }) =>
    Effect.gen(function* () {
      const targetMessageId = input.targetMessage?.id ?? input.newMessageId;
      const targetMessageText = input.targetMessage?.text ?? "";
      const targetIsStreaming = input.targetMessage?.streaming ?? false;

      const missingMarkdown: string[] = [];
      for (const imagePath of input.imagePaths) {
        const markdown = generatedImageMarkdown(imagePath);
        if (
          targetMessageText.includes(imagePath) ||
          targetMessageText.includes(markdown) ||
          missingMarkdown.includes(markdown)
        ) {
          continue;
        }
        missingMarkdown.push(markdown);
      }

      let dispatchedDelta = false;
      if (missingMarkdown.length > 0) {
        const joined = missingMarkdown.join("\n\n");
        yield* dispatchAssistantMessage({
          type: "thread.message.assistant.delta",
          commandId: providerCommandId(input.event, "generated-image-delta", targetMessageId),
          threadId: input.threadId,
          messageId: targetMessageId,
          delta: targetMessageText.trim().length > 0 ? `\n\n${joined}` : joined,
          ...(input.turnId ? { turnId: input.turnId } : {}),
          createdAt: input.createdAt,
        });
        dispatchedDelta = true;
      }

      // Complete only when the message changed or still streams; skipping final targets avoids redundant message-sent events on replays.
      const shouldComplete = dispatchedDelta || !input.targetMessage || targetIsStreaming;
      if (shouldComplete) {
        yield* completeAssistantMessage({
          event: input.event,
          threadId: input.threadId,
          messageId: targetMessageId,
          commandTag: "generated-image-complete",
          ...(input.turnId ? { turnId: input.turnId } : {}),
          createdAt: input.createdAt,
        });
      }
    });

  const rememberPendingGeneratedImage = (threadId: ThreadId, turnId: TurnId, imagePath: string) =>
    Cache.getOption(pendingGeneratedImagesByTurnKey, providerTurnKey(threadId, turnId)).pipe(
      Effect.flatMap((existingPaths) => {
        const paths = Option.getOrElse(existingPaths, (): ReadonlyArray<string> => []);
        if (paths.includes(imagePath) || paths.length >= MAX_PENDING_GENERATED_IMAGES_PER_TURN) {
          return Effect.void;
        }
        return Cache.set(pendingGeneratedImagesByTurnKey, providerTurnKey(threadId, turnId), [
          ...paths,
          imagePath,
        ]);
      }),
    );

  const takePendingGeneratedImages = (threadId: ThreadId, turnId: TurnId) =>
    Cache.getOption(pendingGeneratedImagesByTurnKey, providerTurnKey(threadId, turnId)).pipe(
      Effect.flatMap((existingPaths) =>
        Cache.invalidate(pendingGeneratedImagesByTurnKey, providerTurnKey(threadId, turnId)).pipe(
          Effect.as(Option.getOrElse(existingPaths, (): ReadonlyArray<string> => [])),
        ),
      ),
    );

  /** Codex emits images as artifacts so the final item is often empty: flush at settle so the image lands on the visible terminal row. */
  const flushPendingGeneratedImagesForTurn = (input: {
    event: ProviderRuntimeEvent;
    thread: OrchestrationThreadWithoutActivities;
    turnId: TurnId;
    createdAt: string;
  }) =>
    Effect.gen(function* () {
      const cachedImagePaths = yield* takePendingGeneratedImages(input.thread.id, input.turnId);
      const persistedRecords = yield* projectionSnapshotQuery
        .listGeneratedImageActivitiesByTurn(input.thread.id, input.turnId)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("failed to recover persisted generated-image references", {
              threadId: input.thread.id,
              turnId: input.turnId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as<ReadonlyArray<ProjectionGeneratedImageActivityRecord>>([])),
          ),
        );
      const imagePaths = [
        ...new Set([...cachedImagePaths, ...collectPersistedGeneratedImagePaths(persistedRecords)]),
      ];
      const skippedEmptyKey = providerTurnKey(input.thread.id, input.turnId);
      if (imagePaths.length === 0) {
        yield* Cache.invalidate(skippedEmptyAssistantMessageByTurnKey, skippedEmptyKey);
        return;
      }
      const skippedEmptyMessageId = Option.getOrUndefined(
        yield* Cache.getOption(skippedEmptyAssistantMessageByTurnKey, skippedEmptyKey),
      );
      const terminalMessage = skippedEmptyMessageId
        ? undefined
        : input.thread.messages
            .filter((message) => message.role === "assistant" && message.turnId === input.turnId)
            .toSorted(
              (left, right) =>
                right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id),
            )[0];
      yield* appendGeneratedImagesToAssistantMessage({
        event: input.event,
        threadId: input.thread.id,
        targetMessage: terminalMessage,
        newMessageId:
          skippedEmptyMessageId ?? MessageId.makeUnsafe(`assistant:image:${input.turnId}`),
        imagePaths,
        turnId: input.turnId,
        createdAt: input.createdAt,
      });
      yield* Cache.invalidate(skippedEmptyAssistantMessageByTurnKey, skippedEmptyKey);
    });

  /** Must stay non-fatal: non-Studio threads and copy failures return null so the transcript falls back to the Codex-home file. */
  const materializeStudioGeneratedImage = (input: {
    event: ProviderRuntimeEvent;
    thread: OrchestrationThreadWithoutActivities;
    imagePath: string;
    turnId: TurnId | undefined;
    createdAt: string;
  }) =>
    Effect.gen(function* () {
      const project = yield* getProjectShell(input.thread);
      if (!project || !isGroupContainerKind(project.kind)) {
        return null;
      }
      const workspaceRoot = resolveThreadWorkspaceCwd({
        thread: input.thread,
        projects: [project],
      });
      if (!workspaceRoot) {
        return null;
      }
      return yield* copyAndAttributeStudioGeneratedImage({
        orchestrationEngine,
        sourcePath: input.imagePath,
        workspaceRoot,
        threadId: input.thread.id,
        turnId: input.turnId,
        eventId: input.event.eventId,
        createdAt: input.createdAt,
      });
    }).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        return Effect.logWarning("failed to copy generated image into Studio workspace", {
          threadId: input.thread.id,
          imagePath: input.imagePath,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(null));
      }),
    );

  const upsertProposedPlan = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    threadProposedPlans: ReadonlyArray<{
      id: string;
      createdAt: string;
      implementedAt: string | null;
      implementationThreadId: ThreadId | null;
    }>;
    planId: string;
    turnId?: TurnId;
    planMarkdown: string | undefined;
    createdAt: string;
    updatedAt: string;
  }) =>
    Effect.gen(function* () {
      const planMarkdown = normalizeNonEmptyString(input.planMarkdown);
      if (!planMarkdown) {
        return;
      }

      const existingPlan = input.threadProposedPlans.find((entry) => entry.id === input.planId);
      yield* orchestrationEngine.dispatch({
        type: "thread.proposed-plan.upsert",
        commandId: providerCommandId(input.event, "proposed-plan-upsert", input.planId),
        threadId: input.threadId,
        proposedPlan: {
          id: input.planId,
          turnId: input.turnId ?? null,
          planMarkdown,
          implementedAt: existingPlan?.implementedAt ?? null,
          implementationThreadId: existingPlan?.implementationThreadId ?? null,
          createdAt: existingPlan?.createdAt ?? input.createdAt,
          updatedAt: input.updatedAt,
        },
        createdAt: input.updatedAt,
      });
    });

  const finalizeBufferedProposedPlan = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    threadProposedPlans: ReadonlyArray<{
      id: string;
      createdAt: string;
      implementedAt: string | null;
      implementationThreadId: ThreadId | null;
    }>;
    planId: string;
    turnId?: TurnId;
    fallbackMarkdown?: string;
    updatedAt: string;
  }) =>
    Effect.gen(function* () {
      const bufferedPlan = yield* getBufferedProposedPlan(input.planId);
      const bufferedMarkdown = normalizeNonEmptyString(bufferedPlan?.text);
      const fallbackMarkdown = normalizeNonEmptyString(input.fallbackMarkdown);
      const planMarkdown = bufferedMarkdown ?? fallbackMarkdown;
      if (!planMarkdown) {
        return;
      }

      yield* upsertProposedPlan({
        event: input.event,
        threadId: input.threadId,
        threadProposedPlans: input.threadProposedPlans,
        planId: input.planId,
        ...(input.turnId ? { turnId: input.turnId } : {}),
        planMarkdown,
        createdAt:
          bufferedPlan?.createdAt && bufferedPlan.createdAt.length > 0
            ? bufferedPlan.createdAt
            : input.updatedAt,
        updatedAt: input.updatedAt,
      });
      yield* Cache.invalidate(bufferedProposedPlanById, input.planId);
    });

  const clearTurnStateForSession = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const prefix = `${threadId}:`;
      yield* Effect.forEach(Array.from(yield* Cache.keys(turnMessageIdsByTurnKey)), (key) =>
        Effect.gen(function* () {
          if (!key.startsWith(prefix)) {
            return;
          }

          const messageIds = yield* Cache.getOption(turnMessageIdsByTurnKey, key);
          if (Option.isSome(messageIds)) {
            yield* Effect.forEach(messageIds.value, (messageId) =>
              clearAssistantMessageState(threadId, messageId),
            );
          }

          yield* Cache.invalidate(turnMessageIdsByTurnKey, key);
        }),
      );
      yield* Effect.forEach(Array.from(yield* Cache.keys(bufferedProposedPlanById)), (key) =>
        key.startsWith(`plan:${threadId}:`)
          ? Cache.invalidate(bufferedProposedPlanById, key)
          : Effect.void,
      );
      yield* Effect.forEach(Array.from(yield* Cache.keys(pendingGeneratedImagesByTurnKey)), (key) =>
        key.startsWith(prefix)
          ? Cache.invalidate(pendingGeneratedImagesByTurnKey, key)
          : Effect.void,
      );
      yield* Effect.forEach(
        Array.from(yield* Cache.keys(skippedEmptyAssistantMessageByTurnKey)),
        (key) =>
          key.startsWith(prefix)
            ? Cache.invalidate(skippedEmptyAssistantMessageByTurnKey, key)
            : Effect.void,
      );
    });

  const getSourceProposedPlanReferenceForPendingTurnStart = Effect.fnUntraced(function* (
    threadId: ThreadId,
  ) {
    const pendingTurnStart = yield* projectionTurnRepository.getPendingTurnStartByThreadId({
      threadId,
    });
    if (Option.isNone(pendingTurnStart)) {
      return null;
    }

    const sourceThreadId = pendingTurnStart.value.sourceProposedPlanThreadId;
    const sourcePlanId = pendingTurnStart.value.sourceProposedPlanId;
    if (sourceThreadId === null || sourcePlanId === null) {
      return null;
    }

    return {
      sourceThreadId,
      sourcePlanId,
    } as const;
  });

  const getSourceProposedPlanReferenceForAcceptedTurnStart = Effect.fnUntraced(function* (
    threadId: ThreadId,
    eventTurnId: TurnId | undefined,
  ) {
    if (eventTurnId === undefined) {
      return null;
    }

    const expectedTurnId = (yield* providerService.listSessions()).find(
      (entry) => entry.threadId === threadId,
    )?.activeTurnId;
    if (!sameId(expectedTurnId, eventTurnId)) {
      return null;
    }

    return yield* getSourceProposedPlanReferenceForPendingTurnStart(threadId);
  });

  const markSourceProposedPlanImplemented = Effect.fnUntraced(function* (
    sourceThreadId: ThreadId,
    sourcePlanId: OrchestrationProposedPlanId,
    implementationThreadId: ThreadId,
    implementedAt: string,
  ) {
    const sourceThread = yield* getThreadDetail(sourceThreadId);
    const sourcePlan = sourceThread?.proposedPlans.find((entry) => entry.id === sourcePlanId);
    if (!sourceThread || !sourcePlan || sourcePlan.implementedAt !== null) {
      return;
    }

    yield* orchestrationEngine.dispatch({
      type: "thread.proposed-plan.upsert",
      commandId: CommandId.makeUnsafe(
        `provider:source-proposed-plan-implemented:${implementationThreadId}:${sourcePlanId}`,
      ),
      threadId: sourceThread.id,
      proposedPlan: {
        ...sourcePlan,
        implementedAt,
        implementationThreadId,
        updatedAt: implementedAt,
      },
      createdAt: implementedAt,
    });
  });

  /** Settles pending interactions whose callback is gone; turn-scoped events match on turnId, only session.exited on generation. */
  const settleUnanswerablePendingInteractions = (
    threadId: ThreadId,
    event: ProviderRuntimeEvent,
    now: string,
    scopeFilter?: (row: ProjectionPendingInteraction) => boolean,
  ) =>
    Effect.gen(function* () {
      const rows = yield* pendingInteractions.listUnsettled({ threadId });
      for (const row of rows) {
        if (scopeFilter && !scopeFilter(row)) continue;
        const requestKind = pendingInteractionRequestKind(row.interactionKind);
        yield* orchestrationEngine.dispatch(
          buildStalePendingRequestSettlementCommand({
            threadId,
            commandId: providerCommandId(event, `stale-pending-${requestKind}`, row.requestId),
            requestKind,
            requestId: row.requestId,
            lifecycleGeneration: row.lifecycleGeneration,
            now,
          }),
        );
      }
    });

  const segmentStateByThreadId = new Map<ThreadId, Map<MessageId, AssistantSegmentState>>();
  const bufferedTextSegmentsByMessageKey = new Map<
    string,
    ReadonlyArray<{ readonly sequence: number; readonly startedAt: string; readonly text: string }>
  >();
  const bufferedTextSpilledByMessageKey = new Set<string>();

  const processRuntimeEvent = (
    event: ProviderRuntimeEvent,
    runtimeSequence: number,
    suppressProgressActivity = false,
    rebuildAcceptedProgress = false,
  ) =>
    Effect.gen(function* () {
      const now = event.createdAt;
      const needsHeavyThreadDetail = eventNeedsHeavyThreadDetail(event);
      const allowDeltaShellCache = !needsHeavyThreadDetail && event.type === "content.delta";
      if (!allowDeltaShellCache) {
        deltaThreadShellCache.delete(event.threadId);
      }
      const parentThread = needsHeavyThreadDetail
        ? yield* getThreadDetail(event.threadId)
        : yield* getThreadShellDetail(event.threadId, {
            allowDeltaCache: allowDeltaShellCache,
          });
      if (!parentThread) return;

      // A nested spawn hangs off the main thread but records the spawning child as its source so the nesting is kept.
      const eventProviderThreadId = normalizeNonEmptyString(event.providerRefs?.providerThreadId);
      const eventProviderParentThreadId = normalizeNonEmptyString(
        event.providerRefs?.providerParentThreadId,
      );
      const spawningThreadId =
        eventProviderThreadId !== undefined &&
        eventProviderParentThreadId !== undefined &&
        eventProviderThreadId !== eventProviderParentThreadId
          ? ThreadId.makeUnsafe(`subagent:${parentThread.id}:${eventProviderThreadId}`)
          : parentThread.id;

      const ensureSubagentThread = (
        providerThreadId: string,
        identity?: Pick<
          SubagentIdentity,
          "agentId" | "nickname" | "role" | "model" | "modelIsRequestedHint" | "prompt"
        >,
        options?: { readonly spawnedByThreadId?: ThreadId },
      ) =>
        Effect.gen(function* () {
          const childThreadId = ThreadId.makeUnsafe(
            `subagent:${parentThread.id}:${providerThreadId}`,
          );
          const sourceTurnId = toTurnId(event.turnId) ?? null;
          const sourceThreadId =
            options?.spawnedByThreadId !== undefined && options.spawnedByThreadId !== childThreadId
              ? options.spawnedByThreadId
              : parentThread.id;
          // One event can name the child as receiver and provider thread, so re-read after any earlier dispatch in this handler.
          const existingThread = needsHeavyThreadDetail
            ? yield* projectionSnapshotQuery.getThreadDetailWithoutActivitiesById(childThreadId)
            : Option.map(
                yield* projectionSnapshotQuery.getThreadShellById(childThreadId),
                threadDetailFromShell,
              );
          const resolvedModelSelection =
            identity?.model && identity.modelIsRequestedHint !== true
              ? identity.model === parentThread.modelSelection.model
                ? parentThread.modelSelection
                : {
                    ...parentThread.modelSelection,
                    model: identity.model,
                  }
              : undefined;

          if (Option.isNone(existingThread)) {
            // thread.create is decided against tombstones, so re-creating a deleted child is rejected durably and replays keep failing; drop it instead.
            if (yield* projectionSnapshotQuery.threadIdExistsIncludingDeleted(childThreadId)) {
              yield* Effect.logDebug("provider runtime ingestion skipped deleted subagent thread", {
                eventId: event.eventId,
                eventType: event.type,
                threadId: childThreadId,
              });
              return undefined;
            }
            const slot = yield* claimNativeChildSlot(parentThread.id, sourceTurnId, childThreadId);
            if (!slot.admitted) {
              yield* Effect.logWarning("provider runtime ingestion capped native subagents", {
                eventId: event.eventId,
                threadId: parentThread.id,
                childThreadId,
                cap: MAX_NATIVE_CHILDREN_PER_PARENT_TURN,
              });
              if (slot.firstOverflow) {
                const overflowId = EventId.makeUnsafe(
                  `provider-native-child-overflow:${slot.budgetKey}`,
                );
                yield* orchestrationEngine
                  .dispatch({
                    type: "thread.activity.append",
                    commandId: CommandId.makeUnsafe(
                      `provider:native-child-overflow:${slot.budgetKey}`,
                    ),
                    threadId: parentThread.id,
                    activity: {
                      id: overflowId,
                      tone: "error",
                      kind: "subagent.materialization.capped",
                      summary: `Subagent limit reached: Synara shows up to ${MAX_NATIVE_CHILDREN_PER_PARENT_TURN} subagents per turn. Additional subagents keep running, but their work is not shown.`,
                      payload: {
                        source: "provider_native",
                        cap: MAX_NATIVE_CHILDREN_PER_PARENT_TURN,
                      },
                      turnId: sourceTurnId,
                      createdAt: now,
                    },
                    createdAt: now,
                  })
                  .pipe(
                    Effect.catchTag(
                      "OrchestrationCommandIdentityCollisionError",
                      () => Effect.void,
                    ),
                  );
              }
              return undefined;
            }
            yield* orchestrationEngine.dispatch({
              type: "thread.create",
              commandId: providerCommandId(event, "subagent-thread-create", childThreadId),
              threadId: childThreadId,
              projectId: parentThread.projectId,
              title: subagentThreadTitle({
                nickname: identity?.nickname,
                role: identity?.role,
                prompt: identity?.prompt,
              }),
              modelSelection: resolvedModelSelection ?? parentThread.modelSelection,
              runtimeMode: parentThread.runtimeMode,
              interactionMode: parentThread.interactionMode,
              envMode: parentThread.envMode,
              branch: parentThread.branch,
              worktreePath: parentThread.worktreePath,
              associatedWorktreePath: parentThread.associatedWorktreePath,
              associatedWorktreeBranch: parentThread.associatedWorktreeBranch,
              associatedWorktreeRef: parentThread.associatedWorktreeRef,
              parentThreadId: parentThread.id,
              creationSource: "provider_native",
              sourceThreadId,
              ...(sourceTurnId !== null ? { sourceTurnId } : {}),
              subagentAgentId: identity?.agentId ?? null,
              subagentNickname: identity?.nickname ?? null,
              subagentRole: identity?.role ?? null,
              createdAt: now,
            });
          } else {
            const existingThreadShell = existingThread.value;
            const nextTitle = nextSubagentThreadTitle(existingThreadShell, identity);
            if (
              identity?.agentId !== undefined ||
              identity?.nickname !== undefined ||
              identity?.role !== undefined ||
              (identity?.model !== undefined && identity.modelIsRequestedHint !== true) ||
              nextTitle !== undefined
            ) {
              yield* orchestrationEngine.dispatch({
                type: "thread.meta.update",
                commandId: providerCommandId(event, "subagent-thread-meta-update", childThreadId),
                threadId: childThreadId,
                ...(nextTitle !== undefined ? { title: nextTitle } : {}),
                parentThreadId: parentThread.id,
                ...(resolvedModelSelection !== undefined &&
                existingThreadShell.modelSelection.model !== resolvedModelSelection.model
                  ? { modelSelection: resolvedModelSelection }
                  : {}),
                ...(identity?.agentId !== undefined ? { subagentAgentId: identity.agentId } : {}),
                ...(identity?.nickname !== undefined
                  ? { subagentNickname: identity.nickname }
                  : {}),
                ...(identity?.role !== undefined ? { subagentRole: identity.role } : {}),
              });
            }
          }

          return {
            threadId: childThreadId,
            thread: Option.match(existingThread, {
              onSome: (thread) => thread,
              onNone: () => ({
                ...parentThread,
                id: childThreadId,
                title: subagentThreadTitle({
                  nickname: identity?.nickname,
                  role: identity?.role,
                  prompt: identity?.prompt,
                }),
                parentThreadId: parentThread.id,
                creationSource: "provider_native" as const,
                sourceThreadId,
                sourceTurnId,
                gatewayOperationId: null,
                gatewayOperationIndex: null,
                subagentAgentId: identity?.agentId ?? null,
                subagentNickname: identity?.nickname ?? null,
                subagentRole: identity?.role ?? null,
                modelSelection: resolvedModelSelection ?? parentThread.modelSelection,
                latestTurn: null,
                messages: [],
                proposedPlans: [],
                checkpoints: [],
                session: null,
                createdAt: now,
                updatedAt: now,
              }),
            }),
          };
        });

      const collabPayload = extractCollabPayload(event);
      const collabItem = asObject(collabPayload?.item) ?? collabPayload;
      const isCollabToolEvent =
        (event.type === "item.started" ||
          event.type === "item.updated" ||
          event.type === "item.completed") &&
        event.payload.itemType === "collab_agent_tool_call" &&
        collabItem !== undefined;
      if (isCollabToolEvent && collabItem) {
        const receiverThreadIds = collectSubagentProviderThreadIds(collabItem);
        const identityDirectory = buildSubagentIdentityDirectory(
          extractSubagentIdentityHints(collabItem),
        );
        for (const receiverThreadId of receiverThreadIds) {
          // A subagent messaging the conversation that launched it (Codex root) names it as receiver; it is not a new subagent.
          if (receiverThreadId === eventProviderParentThreadId) {
            continue;
          }
          yield* ensureSubagentThread(
            receiverThreadId,
            resolveSubagentIdentityFromDirectory(identityDirectory, {
              providerThreadId: receiverThreadId,
            }) as SubagentIdentity | undefined,
            { spawnedByThreadId: spawningThreadId },
          );
        }
      }

      const targetThreadResolution =
        eventProviderThreadId !== undefined &&
        eventProviderParentThreadId !== undefined &&
        eventProviderThreadId !== eventProviderParentThreadId
          ? yield* ensureSubagentThread(
              eventProviderThreadId,
              extractSubagentIdentity(event, eventProviderThreadId),
            )
          : { threadId: parentThread.id, thread: parentThread };
      if (targetThreadResolution === undefined) {
        return;
      }
      const thread = targetThreadResolution.thread;

      // A late completion can empty a replacement's buffer if a provider reuses an item ID; discard obsolete events early and recheck at dispatch.
      if (
        ((event.type === "content.delta" && event.payload.streamKind === "assistant_text") ||
          (event.type === "item.completed" && event.payload.itemType === "assistant_message")) &&
        event.turnId !== undefined &&
        (yield* orchestrationEngine.isAssistantTurnRemoved(
          thread.id,
          TurnId.makeUnsafe(event.turnId),
        ))
      ) {
        return;
      }

      const subagentBriefText =
        event.type === "item.completed" &&
        event.payload.itemType === "user_message" &&
        thread.id !== parentThread.id
          ? normalizeNonEmptyString(event.payload.detail)
          : undefined;
      if (subagentBriefText !== undefined) {
        const briefKey = event.itemId ?? event.eventId;
        yield* orchestrationEngine.dispatch({
          type: "thread.messages.import",
          commandId: providerCommandId(event, "subagent-brief", thread.id),
          threadId: thread.id,
          messages: [
            {
              messageId: MessageId.makeUnsafe(`subagent-brief:${thread.id}:${briefKey}`),
              role: "user",
              text: subagentBriefText,
              dispatchOrigin: "agent",
              createdAt: now,
              updatedAt: now,
            },
          ],
          createdAt: now,
        });
      }

      // Every runtime event counts as activity for worker-monitoring silence, throttled to one write per thread per ~15s.
      const LAST_ACTIVITY_FLUSH_INTERVAL_MS = 15_000;
      const activityAtMs = Date.parse(now);
      const flushMap = yield* Ref.get(lastActivityFlushByThreadRef);
      const lastFlush = flushMap.get(thread.id);
      if (lastFlush === undefined || activityAtMs - lastFlush >= LAST_ACTIVITY_FLUSH_INTERVAL_MS) {
        flushMap.set(thread.id, activityAtMs);
        yield* projectionThreadSessionRepository
          .touchLastActivity({
            threadId: thread.id,
            activityAt: now,
            isProgress: isWorkerProgressRuntimeEvent(event),
          })
          .pipe(Effect.catchCause(() => Effect.void));
      }

      if (isRowMakingProviderRuntimeEvent(event)) {
        for (const state of segmentStateByThreadId.get(thread.id)?.values() ?? []) {
          if (state.hasText) {
            state.splitPending = true;
          }
        }
      }
      const activeTurnId = thread.session?.activeTurnId ?? null;
      const isTerminalTurnEvent = event.type === "turn.completed" || event.type === "turn.aborted";
      const rawEventTurnId = toTurnId(event.turnId);
      if (event.type === "turn.started" && rawEventTurnId) {
        yield* rememberOutstandingTurn(thread.id, rawEventTurnId, event.lifecycleGeneration);
      }
      const hasAmbiguousTurns =
        isTerminalTurnEvent &&
        ((yield* Ref.get(outstandingTurnIdsByThreadRef)).get(thread.id)?.size ?? 0) > 1;
      const terminalApplicability = isTerminalTurnEvent
        ? classifyTerminalTurnApplicability({
            activeTurnId,
            eventTurnId: rawEventTurnId,
            hasAmbiguousTurns,
          })
        : undefined;
      const eventTurnId =
        terminalApplicability?.resolvedTurnId !== undefined
          ? TurnId.makeUnsafe(terminalApplicability.resolvedTurnId)
          : rawEventTurnId;
      const isAmbiguousTerminal = terminalApplicability?.reason === "ambiguous-missing-turn-id";
      if (event.type === "turn.started" && rawEventTurnId) {
        yield* Cache.set(finalizedTurnKeys, providerTurnKey(thread.id, rawEventTurnId), false);
      }

      const shouldApplyThreadLifecycle =
        event.type === "turn.started"
          ? !STRICT_PROVIDER_LIFECYCLE_GUARD ||
            isStartedTurnApplicable({
              activeTurnId,
              eventTurnId,
              reviewContinuationOf: event.payload.reviewContinuationOf,
            })
          : event.type === "session.exited" && thread.id !== parentThread.id
            ? rawEventTurnId === undefined ||
              activeTurnId === null ||
              rawEventTurnId === activeTurnId
            : !isTerminalTurnEvent || (terminalApplicability?.applicable ?? true);

      // A started tool call counts as activity while it runs (a 12-minute test suite must not look silent); INSERT OR IGNORE/DELETE is replay-safe.
      if (
        event.type === "item.started" &&
        event.itemId !== undefined &&
        isToolLifecycleItemType(event.payload.itemType)
      ) {
        yield* projectionThreadSessionRepository
          .markToolStarted({
            threadId: thread.id,
            itemId: event.itemId,
            turnId: rawEventTurnId ?? null,
            startedAt: now,
            startedEventId: event.eventId,
          })
          .pipe(Effect.catchCause(() => Effect.void));
      }
      if (
        event.type === "item.completed" &&
        event.itemId !== undefined &&
        (rawEventTurnId === undefined ||
          activeTurnId === null ||
          rawEventTurnId === activeTurnId) &&
        isToolLifecycleItemType(event.payload.itemType)
      ) {
        yield* projectionThreadSessionRepository
          .markToolFinished({
            threadId: thread.id,
            itemId: event.itemId,
          })
          .pipe(Effect.catchCause(() => Effect.void));
      }
      if (event.type === "turn.started" && eventTurnId && shouldApplyThreadLifecycle) {
        if (event.payload.reviewContinuationOf) {
          yield* forgetOutstandingTurn(thread.id, event.payload.reviewContinuationOf);
        }
        yield* projectionThreadSessionRepository
          .clearActiveTools({
            threadId: thread.id,
            exceptTurnId: eventTurnId,
          })
          .pipe(Effect.catchCause(() => Effect.void));
      }
      if (
        ((isTerminalTurnEvent && !isAmbiguousTerminal) || event.type === "session.exited") &&
        shouldApplyThreadLifecycle
      ) {
        yield* projectionThreadSessionRepository
          .clearActiveTools({
            threadId: thread.id,
          })
          .pipe(Effect.catchCause(() => Effect.void));
      }
      if (event.type === "session.exited") {
        flushMap.delete(thread.id);
      }

      if (isTerminalTurnEvent) {
        if (eventTurnId) {
          yield* forgetOutstandingTurn(thread.id, eventTurnId);
        }
        if (terminalApplicability?.reason === "ambiguous-missing-turn-id") {
          yield* Effect.logWarning("provider.runtime.ambiguous_terminal_event_ignored", {
            threadId: thread.id,
            eventType: event.type,
          });
        }
      }
      if (event.type === "turn.started" && eventTurnId) {
        startComputerTurnTiming(thread.id, eventTurnId);
        yield* matchStartedTurnAssistantDeliveryMode(thread.id, eventTurnId);
      }
      if (isTerminalTurnEvent && eventTurnId) {
        yield* matchStartedTurnAssistantDeliveryMode(thread.id, eventTurnId, {
          recordUnmatched: false,
        });
      }
      const acceptedTurnStartedSourcePlan =
        event.type === "turn.started" && shouldApplyThreadLifecycle
          ? yield* getSourceProposedPlanReferenceForAcceptedTurnStart(thread.id, eventTurnId)
          : null;

      // Release at the accepted lifecycle seam, keeping explicit terminal ids; a turnless ambiguous completion proves neither turn ended.
      const computerSessionEnded =
        event.type === "session.exited" ||
        event.type === "runtime.error" ||
        (event.type === "session.state.changed" &&
          (event.payload.state === "stopped" || event.payload.state === "error"));
      const shouldReleaseTurnResources =
        computerSessionEnded ||
        (isTerminalTurnEvent &&
          (eventTurnId !== undefined || (shouldApplyThreadLifecycle && !hasAmbiguousTurns)));
      const releasedTurnId = isTerminalTurnEvent
        ? eventTurnId
        : (rawEventTurnId ?? activeTurnId ?? undefined);
      if (Option.isSome(computerService) && shouldReleaseTurnResources) {
        endComputerTurnTiming(thread.id, releasedTurnId);
        yield* Effect.tryPromise(() =>
          computerService.value.manager.releaseDesktopControl(thread.id, releasedTurnId),
        ).pipe(
          Effect.catchCause(() =>
            Effect.logWarning("computer desktop lease release failed", {
              threadId: thread.id,
              turnId: releasedTurnId,
              eventType: event.type,
            }),
          ),
        );
      }

      const outstandingTurns = (yield* Ref.get(outstandingTurnIdsByThreadRef)).get(thread.id);
      const generation = event.lifecycleGeneration;
      const sessionEndsObservedTurns =
        computerSessionEnded &&
        event.type !== "runtime.error" &&
        (rawEventTurnId === undefined ||
          (outstandingTurns?.has(rawEventTurnId) === true &&
            (activeTurnId === null ||
              rawEventTurnId === activeTurnId ||
              (generation !== undefined && outstandingTurns?.get(activeTurnId) !== generation))));
      if (Option.isSome(deviceService) && shouldReleaseTurnResources) {
        const endedDeviceTurns = new Set<TurnId>();
        if (
          releasedTurnId !== undefined &&
          (!computerSessionEnded ||
            rawEventTurnId !== undefined ||
            generation === undefined ||
            outstandingTurns?.get(releasedTurnId) === generation)
        )
          endedDeviceTurns.add(releasedTurnId);
        if (sessionEndsObservedTurns) {
          for (const [turnId, heldGeneration] of outstandingTurns ?? []) {
            if (generation === undefined || heldGeneration === generation)
              endedDeviceTurns.add(turnId);
          }
        }
        if (endedDeviceTurns.size === 0 && generation === undefined)
          deviceService.value.manager.endAgentTurn(thread.id);
        for (const turnId of endedDeviceTurns)
          deviceService.value.manager.endAgentTurn(thread.id, turnId);
      }

      if (event.type === "session.started") {
        yield* settleUnanswerablePendingInteractions(thread.id, event, now);
      }

      if (
        event.type === "session.started" ||
        event.type === "session.state.changed" ||
        event.type === "session.exited" ||
        event.type === "thread.started" ||
        event.type === "turn.started" ||
        event.type === "turn.completed" ||
        event.type === "turn.aborted"
      ) {
        let nextActiveTurnId = activeTurnId;
        if (event.type === "turn.started") {
          nextActiveTurnId = eventTurnId ?? null;
        } else if (
          isTerminalTurnEvent ||
          event.type === "session.exited" ||
          (event.type === "session.state.changed" &&
            (event.payload.state === "ready" ||
              event.payload.state === "stopped" ||
              event.payload.state === "error"))
        ) {
          nextActiveTurnId = null;
        }
        const status = (() => {
          switch (event.type) {
            case "session.state.changed":
              return event.payload.state === "waiting" ? "running" : event.payload.state;
            case "turn.started":
              return "running";
            case "session.exited":
              return "stopped";
            case "turn.completed": {
              const turnState = runtimeTurnState(event);
              if (turnState === "failed") return "error";
              if (turnState === "interrupted" || turnState === "cancelled") {
                return "interrupted";
              }
              return "ready";
            }
            case "turn.aborted":
              return "interrupted";
            case "session.started":
            case "thread.started":
              return activeTurnId !== null ? "running" : "ready";
          }
        })();
        let lastError = thread.session?.lastError ?? null;
        if (event.type === "session.state.changed" && event.payload.state === "error") {
          lastError = event.payload.reason ?? lastError ?? "Provider session error";
        } else if (status === "error") {
          lastError =
            asString(runtimePayloadRecord(event)?.errorMessage) ?? lastError ?? "Turn failed";
        } else if (status === "ready" || status === "interrupted") {
          lastError = null;
        }

        if (shouldApplyThreadLifecycle) {
          if (event.type === "turn.started" && acceptedTurnStartedSourcePlan !== null) {
            yield* markSourceProposedPlanImplemented(
              acceptedTurnStartedSourcePlan.sourceThreadId,
              acceptedTurnStartedSourcePlan.sourcePlanId,
              thread.id,
              now,
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "provider runtime ingestion failed to mark source proposed plan",
                  {
                    eventId: event.eventId,
                    eventType: event.type,
                    cause: Cause.pretty(cause),
                  },
                ),
              ),
            );
          }

          let terminalRecovery: import("@synara/contracts").UsageLimitRecovery | undefined;
          if (
            event.type === "turn.completed" &&
            event.payload.state === "failed" &&
            event.payload.usageLimit?.resetAt &&
            eventTurnId &&
            Option.isSome(recoverySettings)
          ) {
            const settings = yield* recoverySettings.value.getSettings;
            const current = (yield* orchestrationEngine.getReadModel()).threads.find(
              (entry) => entry.id === thread.id,
            );
            const source = current?.usageLimitRecoverySource;
            if (
              settings.autoResumeAfterUsageLimits &&
              source?.turnId === eventTurnId &&
              source.policyEpoch === settings.usageLimitRecoveryEpoch &&
              source.bindingKey !== "pending"
            ) {
              terminalRecovery = {
                id: `usage-limit:${event.eventId}`,
                turnId: eventTurnId,
                resetAt: event.payload.usageLimit.resetAt,
                autoResume: true,
                provider: event.provider,
                providerInstanceId:
                  event.providerInstanceId ??
                  thread.session?.providerInstanceId ??
                  readModelSelectionProviderInstanceId(thread.modelSelection) ??
                  event.provider,
                model: current?.modelSelection.model ?? thread.modelSelection.model,
                bindingKey: source.bindingKey,
                policyEpoch: source.policyEpoch,
              };
            }
          }

          const negotiatedSteering =
            event.type === "turn.started" && event.provider === "antigravity"
              ? event.payload.supportsNativeTurnSteering
              : event.type !== "session.exited" && thread.session?.providerName === event.provider
                ? thread.session.supportsNativeTurnSteering
                : undefined;
          yield* orchestrationEngine.dispatch({
            type: "thread.session.set",
            ...(terminalRecovery ? { usageLimitRecovery: terminalRecovery } : {}),
            commandId: providerCommandId(event, "thread-session-set", thread.id),
            threadId: thread.id,
            session: {
              threadId: thread.id,
              status,
              providerName: event.provider,
              providerInstanceId:
                event.providerInstanceId ??
                thread.session?.providerInstanceId ??
                readModelSelectionProviderInstanceId(thread.modelSelection),
              runtimeMode: thread.session?.runtimeMode ?? "full-access",
              ...(negotiatedSteering !== undefined
                ? { supportsNativeTurnSteering: negotiatedSteering }
                : {}),
              activeTurnId: nextActiveTurnId,
              lastError,
              updatedAt: now,
            },
            createdAt: now,
          });

          if (event.type === "turn.started" && eventTurnId && Option.isSome(recoverySettings)) {
            const settings = yield* recoverySettings.value.getSettings;
            const frozenSource = (yield* orchestrationEngine.getReadModel()).threads.find(
              (entry) => entry.id === thread.id,
            )?.usageLimitRecoverySource;
            if (
              settings.autoResumeAfterUsageLimits &&
              event.createdAt >= recoveryLiveAfter &&
              frozenSource?.turnId !== eventTurnId &&
              frozenSource?.admissionSequence !== undefined &&
              frozenSource.policyEpoch === settings.usageLimitRecoveryEpoch &&
              orchestrationEngine.hasThreadStopAfter !== undefined &&
              !(yield* orchestrationEngine.hasThreadStopAfter(
                thread.id,
                frozenSource.admissionSequence,
                eventTurnId,
              ))
            ) {
              yield* orchestrationEngine.dispatch({
                type: "thread.usage-limit.source",
                expectedBindingKey: frozenSource.bindingKey,
                commandId: providerCommandId(event, "usage-limit-source-pending", thread.id),
                threadId: thread.id,
                source: {
                  turnId: eventTurnId,
                  admissionSequence: frozenSource.admissionSequence,
                  bindingKey: "pending",
                  policyEpoch: settings.usageLimitRecoveryEpoch,
                },
                createdAt: now,
              });
              const instanceId =
                event.providerInstanceId ??
                thread.session?.providerInstanceId ??
                readModelSelectionProviderInstanceId(thread.modelSelection) ??
                event.provider;
              const identityProject = yield* getProjectShell(thread);
              const workingDirectory = identityProject
                ? resolveThreadWorkspaceCwd({ thread, projects: [identityProject] })
                : undefined;
              const bindingKey = yield* providerUsageRecoveryBindingKey({
                provider: event.provider,
                instanceId,
                ...(workingDirectory ? { workingDirectory } : {}),
                ...(identityProject?.workspaceRoot
                  ? { projectRoot: identityProject.workspaceRoot }
                  : {}),
              }).pipe(
                Effect.provideService(ServerSettingsService, recoverySettings.value),
                Effect.provideService(ServerConfig, serverConfig),
                Effect.timeoutOption("8 seconds"),
                Effect.tap((result) =>
                  Option.isNone(result)
                    ? Effect.logWarning(
                        "usage-limit recovery unavailable: provider account binding timed out",
                        { threadId: thread.id, turnId: eventTurnId, provider: event.provider },
                      )
                    : Effect.void,
                ),
                Effect.map((result) => Option.getOrNull(result)),
                Effect.catch(() => Effect.succeed(null)),
              );
              if (bindingKey)
                yield* orchestrationEngine.dispatch({
                  type: "thread.usage-limit.source",
                  commandId: providerCommandId(event, "usage-limit-source", thread.id),
                  expectedBindingKey: "pending",
                  threadId: thread.id,
                  source: {
                    turnId: eventTurnId,
                    admissionSequence: frozenSource.admissionSequence,
                    bindingKey,
                    policyEpoch: settings.usageLimitRecoveryEpoch,
                  },
                  createdAt: now,
                });
            }
            const current = (yield* orchestrationEngine.getReadModel()).threads.find(
              (entry) => entry.id === thread.id,
            );
            if (current?.usageLimitRecovery?.state === "resuming")
              yield* orchestrationEngine.dispatch({
                type: "thread.usage-limit.started",
                commandId: providerCommandId(event, "usage-limit-started", thread.id),
                threadId: thread.id,
                recoveryId: current.usageLimitRecovery.id,
                turnId: eventTurnId,
                createdAt: now,
              });
          }
          if (isTerminalTurnEvent && eventTurnId) {
            const before = (yield* orchestrationEngine.getReadModel()).threads.find(
              (entry) => entry.id === thread.id,
            );
            const priorRecovery = before?.usageLimitRecovery;
            if (
              priorRecovery?.state === "resuming" &&
              priorRecovery.resumedTurnId === eventTurnId
            ) {
              yield* orchestrationEngine.dispatch({
                type: "thread.usage-limit.finish",
                commandId: providerCommandId(event, "usage-limit-finish", thread.id),
                threadId: thread.id,
                recoveryId: priorRecovery.id,
                turnId: eventTurnId,
                createdAt: now,
              });
            }
          }

          const isDevinWedgeRecoveryCancellation =
            event.provider === "devin" &&
            event.type === "turn.completed" &&
            event.payload.state === "cancelled" &&
            event.payload.stopReason === "synara.devin.wedge-recovery";
          if (isTerminalTurnEvent && !isDevinWedgeRecoveryCancellation) {
            // The command read model advances synchronously with goal tools; read it so a fast terminal event cannot overtake goal metadata.
            const settledThread = (yield* orchestrationEngine.getReadModel()).threads.find(
              (candidate) => candidate.id === thread.id,
            );
            if (
              settledThread &&
              settledThread.deletedAt == null &&
              settledThread.archivedAt == null &&
              !isExpiredSidechat(settledThread) &&
              settledThread.parentThreadId == null &&
              Boolean(activeThreadGoal(settledThread)?.trim()) &&
              settledThread.goalPausedAt == null
            ) {
              if (event.type === "turn.completed" && runtimeTurnState(event) === "completed") {
                yield* orchestrationEngine.dispatch({
                  type: "thread.goal.continue",
                  commandId: providerCommandId(event, "goal-continue", thread.id),
                  threadId: thread.id,
                  goalStartedAt: settledThread.goalStartedAt ?? null,
                  trigger: "turn-completed",
                  ...(eventTurnId !== undefined ? { sourceTurnId: eventTurnId } : {}),
                  createdAt: now,
                });
              } else {
                yield* orchestrationEngine.dispatch({
                  type: "thread.meta.update",
                  commandId: providerCommandId(event, "goal-auto-pause", thread.id),
                  threadId: thread.id,
                  goalPaused: true,
                });
              }
            }
          }
        }
      }

      // A turn or session ending without restart takes its callbacks with it; Claude settles its own.
      if (
        event.provider !== "claudeAgent" &&
        !event.providerRefs?.providerParentThreadId &&
        isTerminalTurnEvent &&
        eventTurnId !== undefined
      ) {
        // Turn-scoped by default since overlapping sends share a generation; turnless rows settle only when the last outstanding turn drains.
        const remainingOutstandingTurns = (yield* Ref.get(outstandingTurnIdsByThreadRef)).get(
          thread.id,
        );
        const settlesTurnlessRows = (remainingOutstandingTurns?.size ?? 0) === 0;
        const terminalGeneration = event.lifecycleGeneration;
        yield* settleUnanswerablePendingInteractions(
          thread.id,
          event,
          now,
          (row) =>
            row.turnId === eventTurnId ||
            (row.turnId === null &&
              settlesTurnlessRows &&
              (terminalGeneration === undefined ||
                row.lifecycleGeneration === null ||
                row.lifecycleGeneration === terminalGeneration)),
        );
      } else if (shouldApplyThreadLifecycle && event.type === "session.exited") {
        const exitedGeneration = event.lifecycleGeneration;
        yield* settleUnanswerablePendingInteractions(
          thread.id,
          event,
          now,
          exitedGeneration === undefined
            ? undefined
            : (row) => row.lifecycleGeneration === exitedGeneration,
        );
      }

      if (event.type === "user-input.resolved") {
        const inferredRuntimeMode = inferRuntimeModeFromUserInputAnswers(event.payload.answers);
        if (inferredRuntimeMode && inferredRuntimeMode !== thread.runtimeMode) {
          yield* orchestrationEngine.dispatch({
            type: "thread.runtime-mode.set",
            commandId: providerCommandId(event, "thread-runtime-mode-set", thread.id),
            threadId: thread.id,
            runtimeMode: inferredRuntimeMode,
            createdAt: now,
          });
        }
        if (
          (event.provider === "omp" || event.provider === "antigravity") &&
          event.payload.planApproved === true &&
          thread.interactionMode === "plan" &&
          activeTurnId !== null &&
          rawEventTurnId === activeTurnId
        ) {
          yield* orchestrationEngine
            .dispatch({
              type: "thread.interaction-mode.set",
              commandId: providerCommandId(event, "thread-interaction-mode-set", thread.id),
              threadId: thread.id,
              interactionMode: "default",
              planApprovalTurnId: activeTurnId,
              createdAt: now,
            })
            .pipe(
              Effect.catchTag("OrchestrationCommandInvariantError", (error) =>
                error.detail === COMMAND_PRODUCED_NO_EVENTS ? Effect.void : Effect.fail(error),
              ),
            );
        }
      }

      const toolOutputKey = event.itemId
        ? [event.threadId, event.turnId ?? "no-turn", event.itemId].join(":")
        : null;
      if (
        toolOutputKey &&
        event.type === "content.delta" &&
        (event.payload.streamKind === "command_output" ||
          event.payload.streamKind === "file_change_output") &&
        event.payload.delta.length > 0
      ) {
        yield* appendBufferedToolOutput(toolOutputKey, event.payload.delta, runtimeSequence);
      }

      const reasoningSummaryKey = reasoningSummaryBufferKey(event, thread.id);
      if (reasoningSummaryKey && event.type === "content.delta" && event.payload.delta.length > 0) {
        yield* appendBufferedReasoningSummary(reasoningSummaryKey, event, runtimeSequence);
        yield* publishReasoningPreview(reasoningSummaryKey, thread.id);
      }

      const assistantDelta =
        event.type === "content.delta" && event.payload.streamKind === "assistant_text"
          ? event.payload.delta
          : undefined;
      const proposedPlanDelta =
        event.type === "turn.proposed.delta" ? event.payload.delta : undefined;

      if (assistantDelta && assistantDelta.length > 0) {
        const assistantMessageId = MessageId.makeUnsafe(
          `assistant:${event.itemId ?? event.turnId ?? event.eventId}`,
        );
        const turnId = toTurnId(event.turnId);
        const turnFinalized = turnId !== undefined && (yield* isTurnFinalized(thread.id, turnId));
        if (turnId && !turnFinalized) {
          yield* rememberAssistantMessageId(thread.id, turnId, assistantMessageId);
          // Some providers emit content before or without turn.started; the first assistant delta binds the FIFO request mode before delivery.
          yield* matchStartedTurnAssistantDeliveryMode(thread.id, turnId);
          yield* Cache.invalidate(
            skippedEmptyAssistantMessageByTurnKey,
            providerTurnKey(thread.id, turnId),
          );
        }

        const assistantDeliveryMode = yield* getAssistantDeliveryMode(
          thread.id,
          turnId ?? activeTurnId ?? undefined,
        );
        const lateForFinalizedTurn = turnFinalized && assistantDeliveryMode !== "buffered";
        if (turnId && turnFinalized && !lateForFinalizedTurn) {
          yield* rememberAssistantMessageId(thread.id, turnId, assistantMessageId);
        }
        // A new segment starts at the first delta or after a row-making event; a retried journal row reuses its decision so fingerprints match.
        const statesForThread = segmentStateByThreadId.get(thread.id) ?? new Map();
        segmentStateByThreadId.set(thread.id, statesForThread);
        const segmentState: AssistantSegmentState = statesForThread.get(assistantMessageId) ?? {
          hasText: false,
          splitPending: false,
        };
        statesForThread.set(assistantMessageId, segmentState);
        const startsNewSegment =
          segmentState.lastSequence === runtimeSequence
            ? segmentState.lastStartedNewSegment === true
            : !segmentState.hasText || segmentState.splitPending;
        const segmentStartedAt = startsNewSegment ? now : undefined;
        segmentState.hasText = true;
        segmentState.splitPending = false;
        segmentState.lastSequence = runtimeSequence;
        segmentState.lastStartedNewSegment = startsNewSegment;
        const bufferedSegmentKey = assistantMessageSegmentKey(thread.id, assistantMessageId);
        if (lateForFinalizedTurn) {
          const known = yield* projectionThreadMessageRepository.getByThreadAndMessageId({
            threadId: thread.id,
            messageId: assistantMessageId,
          });
          const commandId = providerCommandId(event, "assistant-delta-late", assistantMessageId);
          const settled =
            Option.isSome(known) && known.value.role === "assistant" && !known.value.isStreaming;
          const prepared = settled
            ? yield* stageInlineMessageImages(
                thread.id,
                assistantMessageId,
                commandId,
                assistantDelta,
              )
            : undefined;
          yield* dispatchAssistantMessage({
            type: "thread.message.assistant.delta",
            commandId,
            threadId: thread.id,
            messageId: assistantMessageId,
            delta: assistantDelta,
            ...(prepared?.attachments !== undefined ? { attachments: prepared.attachments } : {}),
            ...(turnId ? { turnId } : {}),
            createdAt: now,
          });
          if (!settled) {
            yield* completeAssistantMessage({
              event,
              commandTag: "assistant-complete-late",
              threadId: thread.id,
              messageId: assistantMessageId,
              ...(turnId ? { turnId } : {}),
              createdAt: now,
            });
          }
          yield* clearAssistantMessageState(thread.id, assistantMessageId);
        } else if (assistantDeliveryMode === "buffered") {
          if (!alreadyApplied(segmentState.bufferedThroughSequence, runtimeSequence)) {
            const existingText = yield* getBufferedAssistantText(assistantMessageId);
            const nextText = `${existingText}${assistantDelta}`;
            if (nextText.length > MAX_BUFFERED_ASSISTANT_CHARS) {
              // Safety valve: flush the whole buffered text to cap memory; spill is dispatched before buffers change so a retry rebuilds the same chunk.
              yield* dispatchAssistantMessage({
                type: "thread.message.assistant.delta",
                commandId: providerCommandId(
                  event,
                  "assistant-delta-buffer-spill",
                  assistantMessageId,
                ),
                threadId: thread.id,
                messageId: assistantMessageId,
                delta: nextText,
                ...(turnId ? { turnId } : {}),
                createdAt: now,
              });
              bufferedTextSegmentsByMessageKey.delete(bufferedSegmentKey);
              bufferedTextSpilledByMessageKey.add(bufferedSegmentKey);
              yield* Cache.invalidate(bufferedAssistantTextByMessageId, assistantMessageId);
            } else {
              // A row-making event closes the segment, so the final flush fans segments out as separate deltas to keep the interleaved boundaries.
              if (!bufferedTextSpilledByMessageKey.has(bufferedSegmentKey)) {
                const existingSegments = bufferedTextSegmentsByMessageKey.get(bufferedSegmentKey);
                const tail = existingSegments?.[existingSegments.length - 1];
                if (segmentStartedAt === undefined && tail !== undefined) {
                  bufferedTextSegmentsByMessageKey.set(bufferedSegmentKey, [
                    ...existingSegments!.slice(0, -1),
                    {
                      sequence: tail.sequence,
                      startedAt: tail.startedAt,
                      text: `${tail.text}${assistantDelta}`,
                    },
                  ]);
                } else {
                  bufferedTextSegmentsByMessageKey.set(bufferedSegmentKey, [
                    ...(existingSegments ?? []),
                    {
                      sequence: runtimeSequence,
                      startedAt: segmentStartedAt ?? now,
                      text: assistantDelta,
                    },
                  ]);
                }
              }
              yield* Cache.set(bufferedAssistantTextByMessageId, assistantMessageId, nextText);
            }
            segmentState.bufferedThroughSequence = runtimeSequence;
          }
        } else {
          yield* dispatchAssistantMessage({
            type: "thread.message.assistant.delta",
            commandId: providerCommandId(event, "assistant-delta", assistantMessageId),
            threadId: thread.id,
            messageId: assistantMessageId,
            delta: assistantDelta,
            ...(turnId ? { turnId } : {}),
            ...(segmentStartedAt ? { segmentStartedAt } : {}),
            ...(segmentStartedAt ? { segmentSequence: runtimeSequence } : {}),
            createdAt: now,
          });
        }
      }

      if (proposedPlanDelta && proposedPlanDelta.length > 0) {
        const planId = proposedPlanIdFromEvent(event, thread.id);
        yield* appendBufferedProposedPlan(planId, proposedPlanDelta, now);
      }

      const assistantCompletion =
        event.type === "item.completed" && event.payload.itemType === "assistant_message"
          ? {
              fallbackText: event.payload.detail,
              asyncQuestions:
                thread.parentThreadId == null ? event.payload.asyncQuestions : undefined,
            }
          : undefined;
      const proposedPlanCompletion =
        event.type === "turn.proposed.completed"
          ? {
              planId: proposedPlanIdFromEvent(event, thread.id),
              turnId: toTurnId(event.turnId),
              planMarkdown: event.payload.planMarkdown,
            }
          : undefined;

      if (assistantCompletion) {
        const turnId = toTurnId(event.turnId);
        const assistantMessageId =
          assistantCompletion.asyncQuestions && event.itemId
            ? MessageId.makeUnsafe(`assistant:${event.itemId}`)
            : yield* resolveAssistantCompletionMessageId({
                event,
                thread,
                ...(turnId ? { turnId } : {}),
              });
        const existingAssistantMessage = thread.messages.find(
          (entry) => entry.id === assistantMessageId,
        );
        const shouldApplyFallbackCompletionText =
          !existingAssistantMessage || existingAssistantMessage.text.length === 0;
        const completedMessageHasText =
          hasRenderableAssistantText(existingAssistantMessage?.text) ||
          (shouldApplyFallbackCompletionText &&
            hasRenderableAssistantText(assistantCompletion.fallbackText)) ||
          hasRenderableAssistantText(yield* getBufferedAssistantText(assistantMessageId));
        if (turnId) {
          yield* rememberAssistantMessageId(thread.id, turnId, assistantMessageId);
        }

        yield* finalizeAssistantMessage({
          event,
          threadId: thread.id,
          messageId: assistantMessageId,
          ...(turnId ? { turnId } : {}),
          createdAt: now,
          commandTag: "assistant-complete",
          finalDeltaCommandTag: "assistant-delta-finalize",
          ...(assistantCompletion.asyncQuestions
            ? { asyncQuestions: assistantCompletion.asyncQuestions }
            : {}),
          ...(assistantCompletion.fallbackText !== undefined && shouldApplyFallbackCompletionText
            ? { fallbackText: assistantCompletion.fallbackText }
            : {}),
        });

        if (turnId) {
          if (completedMessageHasText) {
            yield* Cache.invalidate(
              skippedEmptyAssistantMessageByTurnKey,
              providerTurnKey(thread.id, turnId),
            );
          }
          yield* forgetAssistantMessageId(thread.id, turnId, assistantMessageId);
        }
      }

      if (proposedPlanCompletion) {
        yield* finalizeBufferedProposedPlan({
          event,
          threadId: thread.id,
          threadProposedPlans: thread.proposedPlans,
          planId: proposedPlanCompletion.planId,
          ...(proposedPlanCompletion.turnId ? { turnId: proposedPlanCompletion.turnId } : {}),
          fallbackMarkdown: proposedPlanCompletion.planMarkdown,
          updatedAt: now,
        });
      }

      const generatedImagePath = generatedImagePathFromRuntimeEvent(event);
      if (generatedImagePath) {
        const generatedImageTurnId = toTurnId(event.turnId) ?? activeTurnId ?? undefined;
        // Studio threads get a durable in-workspace copy so the image outlives any Codex-home cleanup.
        const copied = yield* materializeStudioGeneratedImage({
          event,
          thread,
          imagePath: generatedImagePath,
          turnId: generatedImageTurnId,
          createdAt: now,
        });
        const displayPath = copied?.fullPath ?? generatedImagePath;
        if (generatedImageTurnId) {
          yield* rememberPendingGeneratedImage(thread.id, generatedImageTurnId, displayPath);
        } else {
          const messages = thread.messages;
          const sameItemMessageId = event.itemId
            ? MessageId.makeUnsafe(`assistant:${event.itemId}`)
            : undefined;
          const markdown = generatedImageMarkdown(displayPath);
          const targetMessage = messages.find(
            (message) =>
              message.role === "assistant" &&
              (message.id === sameItemMessageId ||
                message.text.includes(displayPath) ||
                message.text.includes(markdown)),
          );
          yield* appendGeneratedImagesToAssistantMessage({
            event,
            threadId: thread.id,
            targetMessage,
            newMessageId: MessageId.makeUnsafe(`assistant:image:${event.itemId ?? event.eventId}`),
            imagePaths: [displayPath],
            createdAt: now,
          });
        }
      }

      if (isTerminalTurnEvent) {
        const finalizedTurnId = isAmbiguousTerminal
          ? undefined
          : (eventTurnId ?? activeTurnId ?? undefined);
        if (finalizedTurnId) {
          yield* markTurnFinalized(thread.id, finalizedTurnId);
          const assistantMessageIds = yield* getAssistantMessageIdsForTurn(
            thread.id,
            finalizedTurnId,
          );
          yield* Effect.forEach(assistantMessageIds, (assistantMessageId) =>
            finalizeAssistantMessage({
              event,
              threadId: thread.id,
              messageId: assistantMessageId,
              turnId: finalizedTurnId,
              createdAt: now,
              commandTag: "assistant-complete-finalize",
              finalDeltaCommandTag: "assistant-delta-finalize-fallback",
            }),
          );
          yield* clearAssistantMessageIdsForTurn(thread.id, finalizedTurnId);

          yield* flushPendingGeneratedImagesForTurn({
            event,
            thread,
            turnId: finalizedTurnId,
            createdAt: now,
          });

          yield* finalizeBufferedProposedPlan({
            event,
            threadId: thread.id,
            threadProposedPlans: thread.proposedPlans,
            planId: proposedPlanIdForTurn(thread.id, finalizedTurnId),
            turnId: finalizedTurnId,
            updatedAt: now,
          });
          yield* clearProviderDiffPlaceholder(thread.id, finalizedTurnId);
        }
      }

      if (event.type === "turn.started" || isTerminalTurnEvent) {
        yield* settleLateBufferedTurns({ event, threadId: thread.id, createdAt: now });
      }

      if (event.type === "session.exited") {
        if (sessionEndsObservedTurns) yield* clearOutstandingTurns(thread.id, generation);
        else if (rawEventTurnId !== undefined)
          yield* forgetOutstandingTurn(thread.id, rawEventTurnId);
        const exitedTurnId = eventTurnId ?? activeTurnId ?? undefined;
        if (exitedTurnId) {
          yield* markTurnFinalized(thread.id, exitedTurnId);
          yield* finalizeBufferedAssistantMessagesForTurn({
            event,
            threadId: thread.id,
            turnId: exitedTurnId,
            createdAt: now,
            commandTag: "assistant-complete-session-exit",
            finalDeltaCommandTag: "assistant-delta-session-exit",
          });
          yield* flushPendingGeneratedImagesForTurn({
            event,
            thread,
            turnId: exitedTurnId,
            createdAt: now,
          });
          yield* clearProviderDiffPlaceholder(thread.id, exitedTurnId);
        }
        // Session stop settles before the runtime exits and some exit events name no turn; finalize all tracked turns.
        yield* Effect.forEach(
          yield* getTrackedAssistantTurnIdsForThread(thread.id),
          (orphanedTurnId) =>
            markTurnFinalized(thread.id, orphanedTurnId).pipe(
              Effect.andThen(
                finalizeBufferedAssistantMessagesForTurn({
                  event,
                  threadId: thread.id,
                  turnId: orphanedTurnId,
                  createdAt: now,
                  commandTag: "assistant-complete-session-exit",
                  finalDeltaCommandTag: "assistant-delta-session-exit",
                }),
              ),
            ),
          { discard: true },
        );
        yield* clearTurnStateForSession(thread.id);
      }

      if (event.type === "runtime.error") {
        const runtimeErrorMessage =
          asString(runtimePayloadRecord(event)?.message) ?? "Provider runtime error";
        const erroredTurnId = eventTurnId ?? activeTurnId ?? undefined;

        if (erroredTurnId) {
          // A runtime error ends its turn like a terminal event; keeping it outstanding would make later turnless terminals ambiguous.
          yield* forgetOutstandingTurn(thread.id, erroredTurnId);
          yield* markTurnFinalized(thread.id, erroredTurnId);
          yield* finalizeBufferedAssistantMessagesForTurn({
            event,
            threadId: thread.id,
            turnId: erroredTurnId,
            createdAt: now,
            commandTag: "assistant-complete-runtime-error",
            finalDeltaCommandTag: "assistant-delta-runtime-error",
          });
          yield* flushPendingGeneratedImagesForTurn({
            event,
            thread,
            turnId: erroredTurnId,
            createdAt: now,
          });
          yield* clearProviderDiffPlaceholder(thread.id, erroredTurnId);
        }

        const shouldApplyRuntimeError = !STRICT_PROVIDER_LIFECYCLE_GUARD
          ? true
          : activeTurnId === null || eventTurnId === undefined || sameId(activeTurnId, eventTurnId);

        if (shouldApplyRuntimeError) {
          yield* orchestrationEngine.dispatch({
            type: "thread.session.set",
            commandId: providerCommandId(event, "runtime-error-session-set", thread.id),
            threadId: thread.id,
            session: {
              threadId: thread.id,
              status: "error",
              providerName: event.provider,
              providerInstanceId:
                event.providerInstanceId ??
                thread.session?.providerInstanceId ??
                readModelSelectionProviderInstanceId(thread.modelSelection),
              runtimeMode: thread.session?.runtimeMode ?? "full-access",
              activeTurnId: eventTurnId ?? null,
              lastError: runtimeErrorMessage,
              updatedAt: now,
            },
            createdAt: now,
          });
          if (
            event.provider === "devin" &&
            asObject(event.payload.detail)?.reason === "synara.devin.wedge-recovery" &&
            eventTurnId !== undefined &&
            thread.latestTurn?.turnId === eventTurnId
          ) {
            const failedThread = (yield* orchestrationEngine.getReadModel()).threads.find(
              (candidate) => candidate.id === thread.id,
            );
            if (
              failedThread &&
              activeThreadGoal(failedThread)?.trim() &&
              failedThread.goalPausedAt == null
            ) {
              yield* orchestrationEngine.dispatch({
                type: "thread.meta.update",
                commandId: providerCommandId(event, "goal-recovery-failed-pause", thread.id),
                threadId: thread.id,
                goalPaused: true,
              });
            }
          }
        }
      }

      if (event.type === "thread.metadata.updated" && event.payload.name) {
        yield* orchestrationEngine.dispatch({
          type: "thread.meta.update",
          commandId: providerCommandId(event, "thread-meta-update", thread.id),
          threadId: thread.id,
          title: event.payload.name,
        });
      }

      if (event.type === "thread.metadata.updated" && thread.id !== parentThread.id) {
        const resolvedModel = event.payload.metadata?.model;
        if (
          thread.creationSource === "provider_native" &&
          typeof resolvedModel === "string" &&
          resolvedModel.length > 0 &&
          resolvedModel !== thread.modelSelection.model
        ) {
          yield* orchestrationEngine.dispatch({
            type: "thread.meta.update",
            commandId: providerCommandId(event, "subagent-thread-model-update", thread.id),
            threadId: thread.id,
            modelSelection: { ...thread.modelSelection, model: resolvedModel },
          });
        }
      }

      // A newer cumulative diff snapshot later in the page supersedes this one; skip the parse and placeholder write.
      if (event.type === "turn.diff.updated" && !suppressProgressActivity) {
        const turnId = toTurnId(event.turnId);
        const turnDiffContext =
          turnId && (yield* isGitRepoForThread(thread.id))
            ? yield* projectionSnapshotQuery
                .getThreadTurnDiffContext(thread.id, turnId)
                .pipe(Effect.catch(() => Effect.succeed(Option.none())))
            : Option.none();
        if (turnId && Option.isSome(turnDiffContext)) {
          const existingCheckpoint = turnDiffContext.value.checkpoint ?? undefined;
          const placeholderKey = providerTurnKey(thread.id, turnId);
          const trackedPlaceholder = (yield* Ref.get(providerDiffPlaceholdersRef)).get(
            placeholderKey,
          );
          const existingProviderPlaceholder =
            existingCheckpoint?.checkpointRef.startsWith("provider-diff:") === true
              ? {
                  checkpointRef: existingCheckpoint.checkpointRef,
                  checkpointTurnCount: existingCheckpoint.checkpointTurnCount,
                  files: existingCheckpoint.files,
                }
              : null;
          if (existingCheckpoint && !existingProviderPlaceholder) {
            yield* clearProviderDiffPlaceholder(thread.id, turnId);
          } else {
            const canParseLiveDiffPatch = yield* supportsLiveTurnDiffPatch(event.provider);
            const livePlaceholder = trackedPlaceholder ?? existingProviderPlaceholder;
            const maxTurnCount = turnDiffContext.value.maxCheckpointTurnCount;
            const files =
              (canParseLiveDiffPatch
                ? yield* parseProviderTurnDiffFiles(event.payload.unifiedDiff)
                : null) ??
              trackedPlaceholder?.files ??
              existingCheckpoint?.files ??
              [];
            const checkpointRef = canParseLiveDiffPatch
              ? CheckpointRef.makeUnsafe(`provider-diff:${event.eventId}`)
              : (livePlaceholder?.checkpointRef ??
                CheckpointRef.makeUnsafe(`provider-diff:${event.eventId}`));
            const checkpointTurnCount = livePlaceholder?.checkpointTurnCount ?? maxTurnCount + 1;
            // Leave assistantMessageId undefined: a synthetic id could collide across turns and render the diff card on the wrong row.
            yield* orchestrationEngine.dispatch({
              type: "thread.turn.diff.complete",
              commandId: providerCommandId(
                event,
                "thread-turn-diff-complete",
                `${thread.id}:${turnId}`,
              ),
              threadId: thread.id,
              turnId,
              completedAt: now,
              checkpointRef,
              status: "missing",
              files,
              assistantMessageId: undefined,
              checkpointTurnCount,
              createdAt: now,
            });
            if (canParseLiveDiffPatch) {
              yield* Ref.update(providerDiffPlaceholdersRef, (placeholders) => {
                const next = new Map(placeholders);
                next.set(placeholderKey, {
                  checkpointRef,
                  checkpointTurnCount,
                  files,
                });
                return next;
              });
            }
          }
        }
      }

      // Buffers are dropped only once the activity is durable, so a retried row still carries the buffered detail.
      const completedReasoningKey =
        event.type === "item.completed" && reasoningSummaryKey ? reasoningSummaryKey : null;
      const completedToolOutputKey =
        event.type === "item.completed" && !reasoningSummaryKey && toolOutputKey
          ? toolOutputKey
          : null;
      const completedReasoning = completedReasoningKey
        ? yield* getBufferedReasoningSummary(completedReasoningKey)
        : undefined;
      const activityEvent =
        event.type === "item.completed" && reasoningSummaryKey
          ? withBufferedReasoningSummary(
              event.provider === "claudeAgent" && completedReasoning
                ? { ...event, createdAt: completedReasoning.createdAt }
                : event,
              completedReasoning,
            )
          : completedToolOutputKey
            ? withBufferedToolOutputData(
                event,
                yield* getBufferedToolOutput(completedToolOutputKey),
              )
            : event.type === "item.updated" && toolOutputKey
              ? withBufferedToolOutputData(event, yield* getBufferedToolOutput(toolOutputKey))
              : event;
      const activityTurnId = isTerminalTurnEvent ? eventTurnId : (eventTurnId ?? activeTurnId);
      const scopedActivityEvent =
        activityEvent.turnId === undefined &&
        activityTurnId &&
        (event.type === "runtime.error" || event.type === "runtime.warning" || isTerminalTurnEvent)
          ? { ...activityEvent, turnId: activityTurnId }
          : activityEvent;
      if (isTerminalTurnEvent) {
        if (!isAmbiguousTerminal) {
          yield* settleBufferedReasoningSummaries(thread.id, event, toTurnId(event.turnId));
        }
      } else if (event.type === "session.exited") {
        yield* settleBufferedReasoningSummaries(thread.id, event);
      } else if (event.type === "runtime.error") {
        yield* settleBufferedReasoningSummaries(
          thread.id,
          event,
          eventTurnId ?? activeTurnId ?? undefined,
        );
      }

      const snapshotKey = providerRuntimeProgressKey(event);
      const activities = projectProviderRuntimeActivities(
        scopedActivityEvent,
        event.provider === "claudeAgent"
          ? (completedReasoning?.sequence ?? runtimeSequence)
          : runtimeSequence,
      );
      if (rebuildAcceptedProgress && snapshotKey !== undefined) {
        // Restore a fingerprint only when the activity was actually projected, or a failed survivor with the same payload is skipped after restart.
        yield* Effect.forEach(activities, (activity) =>
          Effect.gen(function* () {
            const key = providerActivityUpdateDedupeKey(activityEvent, thread.id, activity);
            if (!key) return;
            const durable = yield* projectionThreadActivityRepository.getById({
              threadId: thread.id,
              activityId: activity.id,
            });
            if (Option.isSome(durable)) {
              yield* Cache.set(
                latestActivityUpdateFingerprintByKey,
                key,
                providerActivityUpdateFingerprint(activity),
              );
            }
          }),
        );
      } else {
        yield* Effect.forEach(
          suppressProgressActivity && snapshotKey !== undefined ? [] : activities,
          (activity) => dispatchActivityUpdate(activityEvent, thread.id, activity),
        );
      }
      if (completedReasoningKey) {
        yield* Cache.invalidate(bufferedReasoningSummaryByKey, completedReasoningKey);
      }
      if (completedToolOutputKey) {
        yield* Cache.invalidate(bufferedToolOutputByKey, completedToolOutputKey);
      }

      // Delivery modes survive terminal events for a TTL since providers may send late events; unbound state is cleared when a session ends.
      if (isTerminalTurnEvent && eventTurnId) {
        yield* settleAssistantDeliveryModes(thread.id, eventTurnId);
      } else if (event.type === "session.exited") {
        yield* settleAssistantDeliveryModes(thread.id);
      } else if (event.type === "runtime.error") {
        yield* settleAssistantDeliveryModes(thread.id, eventTurnId ?? activeTurnId ?? undefined);
      }
      if (event.type === "session.exited" || event.type === "runtime.error") {
        yield* clearAssistantDeliveryModeBindingsForThread(thread.id);
      }
    });

  const resetThreadTurnState = Effect.fnUntraced(function* (threadId: ThreadId) {
    yield* clearActivityUpdateFingerprints(threadId);
    yield* clearAssistantDeliveryModeBindingsForThread(threadId);
    yield* clearTurnStateForSession(threadId);
    yield* settleAssistantDeliveryModes(threadId);
    yield* clearOutstandingTurns(threadId);
  });

  // The turn's own terminal events arrive after the thread row is gone and are ignored, so nothing else releases this state.
  const releaseDeletedThreadState = Effect.fnUntraced(function* (threadId: ThreadId) {
    // A cached live shell would let a late delta recreate the state.
    deltaThreadShellCache.delete(threadId);
    yield* resetThreadTurnState(threadId);
    for (const messageId of [...(segmentStateByThreadId.get(threadId)?.keys() ?? [])]) {
      yield* clearAssistantMessageState(threadId, messageId);
    }
    (yield* Ref.get(lastActivityFlushByThreadRef)).delete(threadId);
    const turnKeyPrefixes = [`${threadId}:`, `subagent:${threadId}:`];
    yield* Ref.update(
      providerDiffPlaceholdersRef,
      (placeholders) =>
        new Map(
          [...placeholders].filter(
            ([turnKey]) => !turnKeyPrefixes.some((prefix) => turnKey.startsWith(prefix)),
          ),
        ),
    );
  });

  const processDomainEvent = (event: RuntimeIngestionDomainEvent) =>
    Effect.gen(function* () {
      if (event.type === "thread.deleted") {
        const { threadId } = event.payload;
        const childPrefix = `subagent:${threadId}:`;
        const deliveryModes = yield* Ref.get(assistantDeliveryModeBindingsRef);
        const childThreadIds = new Set(
          [
            ...segmentStateByThreadId.keys(),
            ...(yield* Ref.get(outstandingTurnIdsByThreadRef)).keys(),
            ...(yield* Ref.get(lastActivityFlushByThreadRef)).keys(),
            ...deliveryModes.pendingModesByThreadId.keys(),
            ...deliveryModes.unmatchedTurnIdsByThreadId.keys(),
            ...deliveryModes.settledUnmatchedRequestDebtByThreadId.keys(),
          ].filter((candidate) => candidate.startsWith(childPrefix)),
        );
        yield* Effect.forEach([threadId, ...childThreadIds], releaseDeletedThreadState);
        return;
      }
      if (event.type === "thread.reverted" || event.type === "thread.conversation-rolled-back") {
        yield* resetThreadTurnState(event.payload.threadId);
        return;
      }
      const nextAssistantDeliveryMode =
        event.payload.assistantDeliveryMode ?? DEFAULT_ASSISTANT_DELIVERY_MODE;
      const thread = Option.getOrUndefined(
        yield* projectionSnapshotQuery.getThreadShellById(event.payload.threadId),
      );
      // A native steer rides the live turn, so no later turn.started will match; bind to the live turn immediately.
      const steerProvider = thread?.session?.providerName ?? thread?.modelSelection.provider;
      const isNativeSteer =
        event.payload.dispatchMode === "steer" &&
        steerProvider !== undefined &&
        providerSupportsNativeTurnSteering(
          steerProvider,
          thread?.session?.supportsNativeTurnSteering,
        );
      const expectedActiveTurnId = event.payload.expectedActiveTurnId;
      if (expectedActiveTurnId !== undefined && !isNativeSteer) return;
      let deliveryTurnId: TurnId | undefined;
      if (isNativeSteer) {
        let activeTurnId = thread?.session?.activeTurnId ?? undefined;
        if (!activeTurnId || expectedActiveTurnId !== undefined) {
          const sessionThreadId =
            expectedActiveTurnId === undefined
              ? event.payload.threadId
              : (thread?.parentThreadId ?? event.payload.threadId);
          const runtimeSession = (yield* providerService.listSessions()).find(
            (session) => session.threadId === sessionThreadId,
          );
          if (expectedActiveTurnId !== undefined) {
            if (
              runtimeSession?.status !== "running" ||
              runtimeSession.activeTurnId !== expectedActiveTurnId
            )
              return;
            activeTurnId = expectedActiveTurnId;
          } else {
            activeTurnId = toTurnId(runtimeSession?.activeTurnId);
          }
        }
        if (!activeTurnId) {
          return;
        }
        deliveryTurnId = activeTurnId;
        yield* bindAssistantDeliveryMode(
          providerTurnKey(event.payload.threadId, activeTurnId),
          nextAssistantDeliveryMode,
        );
      } else {
        deliveryTurnId = yield* matchAssistantDeliveryModeRequest(
          event.payload.threadId,
          nextAssistantDeliveryMode,
        );
      }
      if (!deliveryTurnId || nextAssistantDeliveryMode !== "streaming") {
        return;
      }

      const flushEvent: ProviderRuntimeEvent = {
        type: "turn.started",
        eventId: event.eventId,
        provider: (steerProvider ?? "codex") as ProviderKind,
        createdAt: event.payload.createdAt,
        threadId: event.payload.threadId,
        turnId: deliveryTurnId,
        payload: {},
      };
      yield* flushBufferedAssistantMessagesForTurn({
        event: flushEvent,
        threadId: event.payload.threadId,
        turnId: deliveryTurnId,
        createdAt: event.payload.createdAt,
        commandTag: "assistant-delta-domain-flush",
      });
    });

  // Ack once per drained page instead of per token; flush before anything reads the cursor and on stop; a crash leaves at most one page unacked.
  let pendingAckedSequence: number | null = null;

  const flushRuntimeCursor = Effect.suspend(() => {
    const throughSequence = pendingAckedSequence;
    if (throughSequence === null) return Effect.void;
    return runtimeEvents
      .advanceConsumerCursorThrough({
        consumerName: PROVIDER_RUNTIME_INGESTION_CONSUMER,
        throughSequence,
        updatedAt: new Date().toISOString(),
      })
      .pipe(
        Effect.flatMap((advanced) =>
          advanced
            ? Effect.sync(() => {
                if (pendingAckedSequence === throughSequence) pendingAckedSequence = null;
              })
            : Effect.die(
                new Error(
                  `Provider runtime cursor could not advance through event ${throughSequence}`,
                ),
              ),
        ),
      );
  });

  const processInput = (input: RuntimeIngestionInput) =>
    input.source === "runtime"
      ? processRuntimeEvent(input.event, input.sequence, input.suppressProgressActivity).pipe(
          Effect.andThen(
            Effect.sync(() => {
              pendingAckedSequence = Math.max(pendingAckedSequence ?? 0, input.sequence);
            }),
          ),
        )
      : processDomainEvent(input.event);

  let runtimeJournalPageBlocked = false;

  const quarantineUnreplayableCommand = Effect.fnUntraced(function* (
    input: Extract<RuntimeIngestionInput, { source: "runtime" }>,
    error: OrchestrationCommandIdentityCollisionError | OrchestrationCommandPreviouslyRejectedError,
  ) {
    // A receipt binds a command id to one fingerprint, so retries never fix it; quarantine at once, skip the poison gate.
    runtimeJournalPageBlocked = true;
    yield* flushRuntimeCursor;
    const advanced = yield* runtimeEvents
      .advanceConsumerCursor({
        consumerName: PROVIDER_RUNTIME_INGESTION_CONSUMER,
        eventSequence: input.sequence,
        updatedAt: new Date().toISOString(),
      })
      .pipe(
        Effect.catchCause((cause) => {
          runtimeJournalPageBlocked = true;
          return Effect.logWarning("provider runtime unreplayable command quarantine failed", {
            sequence: input.sequence,
            eventId: input.event.eventId,
            eventType: input.event.type,
            threadId: input.event.threadId,
            provider: input.event.provider,
            commandId: error.commandId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(null));
        }),
      );
    if (advanced === null) {
      return;
    }
    if (!advanced) {
      runtimeJournalPageBlocked = true;
      yield* Effect.logWarning("provider runtime unreplayable command could not be quarantined", {
        sequence: input.sequence,
        eventId: input.event.eventId,
        eventType: input.event.type,
        threadId: input.event.threadId,
        provider: input.event.provider,
        commandId: error.commandId,
        detail: error.detail,
      });
      return;
    }
    runtimeJournalPageBlocked = false;
    yield* Effect.logError(
      "provider runtime unreplayable command quarantined without blocking the journal",
      {
        sequence: input.sequence,
        eventId: input.event.eventId,
        eventType: input.event.type,
        threadId: input.event.threadId,
        provider: input.event.provider,
        commandId: error.commandId,
        detail: error.detail,
      },
    );
  });

  const processInputSafely = (input: RuntimeIngestionInput) =>
    input.source === "runtime" && runtimeJournalPageBlocked
      ? Effect.void
      : processInput(input).pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) {
              return Effect.failCause(cause);
            }
            const error = Option.getOrUndefined(Cause.findErrorOption(cause));
            if (
              input.source === "runtime" &&
              (error instanceof OrchestrationCommandIdentityCollisionError ||
                error instanceof OrchestrationCommandPreviouslyRejectedError)
            ) {
              return quarantineUnreplayableCommand(input, error);
            }
            if (input.source === "runtime") {
              runtimeJournalPageBlocked = true;
            }
            return Effect.logWarning("provider runtime ingestion failed to process event", {
              source: input.source,
              eventId: input.event.eventId,
              eventType: input.event.type,
              cause: Cause.pretty(cause),
            });
          }),
        );

  const worker = yield* makeDrainableWorker(processInputSafely, {
    capacity: PROVIDER_RUNTIME_INGESTION_CAPACITY,
  });
  // Registered after the worker so it runs before the worker's finalizer (LIFO); completed rows are acknowledged on shutdown.
  yield* Effect.addFinalizer(() =>
    flushRuntimeCursor.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("provider runtime cursor flush failed during shutdown", {
          cause: Cause.pretty(cause),
        }),
      ),
    ),
  );
  const runtimeJournalDrainLock = yield* Semaphore.make(1);

  // A deterministically failing row would pin the global cursor and freeze every thread; once the poison gate trips, dead-letter it.
  const poisonGate = makeRuntimeJournalPoisonGate();

  const deadLetterPoisonHeadRow = Effect.gen(function* () {
    yield* flushRuntimeCursor;
    const cursor = yield* runtimeEvents.getConsumerCursor(PROVIDER_RUNTIME_INGESTION_CONSUMER);
    if (!poisonGate.noteBlockedDrain(cursor, Date.now())) return false;
    const highWater = yield* runtimeEvents.getHighWaterSequence;
    const page = yield* runtimeEvents.readAfter({
      sequenceExclusive: cursor,
      throughSequenceInclusive: highWater,
      limit: 1,
    });
    const poison = page[0];
    if (poison === undefined) return false;
    yield* Effect.logError("provider runtime journal dead-lettered a poison event", {
      sequence: poison.sequence,
      eventId: poison.event.eventId,
      eventType: poison.event.type,
      threadId: poison.event.threadId,
      provider: poison.event.provider,
    });
    const advanced = yield* runtimeEvents.advanceConsumerCursor({
      consumerName: PROVIDER_RUNTIME_INGESTION_CONSUMER,
      eventSequence: poison.sequence,
      updatedAt: new Date().toISOString(),
    });
    poisonGate.reset();
    return advanced;
  });

  const drainRuntimeJournalThrough = (throughSequenceInclusive?: number) =>
    runtimeJournalDrainLock.withPermits(1)(
      Effect.gen(function* () {
        yield* worker.drain;
        const replayFence = throughSequenceInclusive ?? (yield* runtimeEvents.getHighWaterSequence);
        let hadBacklog = false;
        while (true) {
          yield* flushRuntimeCursor;
          const cursor = yield* runtimeEvents.getConsumerCursor(
            PROVIDER_RUNTIME_INGESTION_CONSUMER,
          );
          if (cursor >= replayFence) return hadBacklog;
          hadBacklog = true;

          const page = yield* runtimeEvents.readAfter({
            sequenceExclusive: cursor,
            throughSequenceInclusive: replayFence,
            limit: PROVIDER_RUNTIME_REPLAY_PAGE_SIZE,
          });
          if (page.length === 0) {
            return yield* Effect.die(
              new Error(`Provider runtime journal is missing rows after cursor ${cursor}`),
            );
          }

          runtimeJournalPageBlocked = false;
          const progressSurvivors = new Set(coalesceProviderRuntimeProgress(page));
          yield* Effect.forEach(page, (entry) =>
            worker.enqueue({
              source: "runtime",
              sequence: entry.sequence,
              event: entry.event,
              suppressProgressActivity: !progressSurvivors.has(entry),
            }),
          );
          yield* worker.drain;
          yield* flushRuntimeCursor;
          if (runtimeJournalPageBlocked) {
            if (yield* deadLetterPoisonHeadRow) continue;
            return hadBacklog;
          }

          const advancedCursor = yield* runtimeEvents.getConsumerCursor(
            PROVIDER_RUNTIME_INGESTION_CONSUMER,
          );
          if (advancedCursor <= cursor) {
            return yield* Effect.die(
              new Error(`Provider runtime journal made no progress after cursor ${cursor}`),
            );
          }
        }
      }),
    );

  const drainRuntimeJournal = drainRuntimeJournalThrough();

  const drainRuntimeJournalSafely = drainRuntimeJournal.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
      return Effect.logWarning("provider runtime journal drain failed", {
        cause: Cause.pretty(cause),
      }).pipe(Effect.as(true));
    }),
  );

  const pollRuntimeJournalSafely = Effect.gen(function* () {
    // Keep the long-lived loop in one generator: chaining a fresh Effect per tick leaks CPU and RSS in Bun's interpreter.
    let delayMs = PROVIDER_RUNTIME_REPLAY_POLL_MIN_MS;
    while (true) {
      yield* Effect.sleep(Duration.millis(delayMs));
      const hadBacklog = yield* drainRuntimeJournalSafely;
      delayMs = nextRuntimeJournalSafetyPollDelayMs(delayMs, hadBacklog);
    }
  });

  const reconcileSettledOpenTurns: ProviderRuntimeIngestionShape["reconcileSettledOpenTurns"] =
    runtimeEvents.pruneSettledOpenTurns.pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        return Effect.logWarning("provider runtime open-turn cleanup failed", {
          cause: Cause.pretty(cause),
        });
      }),
    );

  const prepareAcceptedRuntimeEventReplay = Effect.fnUntraced(function* (
    event: ProviderRuntimeEvent,
  ) {
    if (
      event.type !== "content.delta" ||
      event.payload.streamKind !== "assistant_text" ||
      event.turnId === undefined
    ) {
      return;
    }
    const turnId = toTurnId(event.turnId);
    if (!turnId) return;
    const messageId = MessageId.makeUnsafe(
      `assistant:${event.itemId ?? event.turnId ?? event.eventId}`,
    );
    const streamingReceipt = yield* commandReceipts.getByCommandId({
      commandId: providerCommandId(event, "assistant-delta", messageId),
    });
    yield* bindAssistantDeliveryMode(
      providerTurnKey(event.threadId, turnId),
      Option.isSome(streamingReceipt) ? "streaming" : "buffered",
    );
  });

  // Runs on the boot path, which dies on failure; an unreplayable row must degrade this thread's caches, not make the backend unbootable.
  const rebuildAcceptedOpenTurnStateForEvent = (event: ProviderRuntimeEvent, sequence: number) =>
    prepareAcceptedRuntimeEventReplay(event).pipe(
      Effect.andThen(processRuntimeEvent(event, sequence, false, true)),
      Effect.as({ replayed: true } as const),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.succeed({ replayed: false, cause } as const),
      ),
    );

  // Accepted open-turn rows may have only updated process-local state; re-run them before new output, receipts dedupe durable effects.
  const rebuildAcceptedOpenTurnState = Effect.gen(function* () {
    let sequence = 0;
    // Log only the first failure per turn but keep replaying: a rejection is scoped to its event, and skipping would lose buffered text.
    const failedTurns = new Set<string>();
    let failedEvents = 0;
    while (true) {
      const page = yield* runtimeEvents.readAcceptedOpenTurnEvents({
        consumerName: PROVIDER_RUNTIME_INGESTION_CONSUMER,
        sequenceExclusive: sequence,
        limit: PROVIDER_RUNTIME_REPLAY_PAGE_SIZE,
      });
      if (page.length === 0) break;
      for (const entry of page) {
        sequence = entry.sequence;
        const turnId = toTurnId(entry.event.turnId);
        const turnKey = turnId ? providerTurnKey(entry.event.threadId, turnId) : null;
        const replay = yield* rebuildAcceptedOpenTurnStateForEvent(entry.event, entry.sequence);
        if (replay.replayed) continue;

        failedEvents += 1;
        const failureKey = turnKey ?? `event:${entry.event.eventId}`;
        if (failedTurns.has(failureKey)) continue;
        failedTurns.add(failureKey);
        yield* Effect.logWarning("provider runtime ingestion failed to rebuild open-turn state", {
          eventId: entry.event.eventId,
          eventType: entry.event.type,
          threadId: entry.event.threadId,
          cause: Cause.pretty(replay.cause),
        });
      }
      if (page.length < PROVIDER_RUNTIME_REPLAY_PAGE_SIZE) break;
    }
    if (failedTurns.size > 0) {
      yield* Effect.logWarning("provider runtime ingestion encountered open-turn replay failures", {
        failedTurns: failedTurns.size,
        failedEvents,
      });
    }
  });
  const startupRuntimeReplayComplete = yield* Deferred.make<void>();

  const start: ProviderRuntimeIngestionShape["start"] = startDrainableWorkerProducers(
    worker,
    Effect.gen(function* () {
      const streamPersistedEvents = providerService.streamPersistedEvents;
      const persistedRuntimeEvents = selectProviderRuntimeJournalStream({
        streamEvents: providerService.streamEvents,
        ...(streamPersistedEvents === undefined ? {} : { streamPersistedEvents }),
        append: (event) => runtimeEvents.append(event),
      });
      // Notifications only raise a fence and wake one drain fiber; events arriving mid-drain are processed as pages.
      let requestedLiveFence = 0;
      let pendingProgressFence = 0;
      const liveDrainWakeups = yield* Queue.sliding<void>(1);
      const progressWakeups = yield* Queue.sliding<void>(1);
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            yield* Queue.take(progressWakeups);
            yield* Effect.sleep(Duration.millis(PROVIDER_RUNTIME_PROGRESS_WINDOW_MS));
            if (pendingProgressFence === 0) return;
            requestedLiveFence = Math.max(requestedLiveFence, pendingProgressFence);
            pendingProgressFence = 0;
            yield* Queue.offer(liveDrainWakeups, undefined);
          }),
        ),
      );
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            yield* Queue.take(liveDrainWakeups);
            while (true) {
              const fence = requestedLiveFence;
              yield* drainRuntimeJournalThrough(fence).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logWarning("provider runtime event journal ingestion failed", {
                        throughSequence: fence,
                        cause: Cause.pretty(cause),
                      }),
                ),
              );
              if (requestedLiveFence <= fence) return;
              const cursor = yield* runtimeEvents.getConsumerCursor(
                PROVIDER_RUNTIME_INGESTION_CONSUMER,
              );
              if (cursor < fence) return;
            }
          }),
        ),
      );
      yield* Effect.forkScoped(
        Stream.runForEach(persistedRuntimeEvents, (persisted) =>
          Deferred.await(startupRuntimeReplayComplete).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (providerRuntimeProgressKey(persisted.event) !== undefined) {
                  const wasPending = pendingProgressFence !== 0;
                  pendingProgressFence = Math.max(pendingProgressFence, persisted.sequence);
                  if (!wasPending) yield* Queue.offer(progressWakeups, undefined);
                  return;
                }
                requestedLiveFence = Math.max(
                  requestedLiveFence,
                  pendingProgressFence,
                  persisted.sequence,
                );
                pendingProgressFence = 0;
                yield* Queue.offer(liveDrainWakeups, undefined);
              }),
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning("provider runtime event journal ingestion failed", {
                    eventId: persisted.event.eventId,
                    eventType: persisted.event.type,
                    cause: Cause.pretty(cause),
                  }),
            ),
          ),
        ),
      );
      yield* Effect.forkScoped(
        Stream.runForEach(orchestrationEngine.streamDomainEvents, (event) => {
          if (
            event.type !== "thread.turn-start-requested" &&
            event.type !== "thread.reverted" &&
            event.type !== "thread.conversation-rolled-back" &&
            event.type !== "thread.deleted"
          ) {
            return Effect.void;
          }
          return Deferred.await(startupRuntimeReplayComplete).pipe(
            Effect.andThen(worker.enqueue({ source: "domain", event })),
          );
        }),
      );
      // Replaying a stale row can reuse a command id with a different payload, so remove settled rows first.
      yield* runtimeEvents.pruneSettledOpenTurns;
      yield* rebuildAcceptedOpenTurnState;
      yield* drainRuntimeJournal;
      yield* Deferred.succeed(startupRuntimeReplayComplete, undefined);
      yield* Effect.forkScoped(pollRuntimeJournalSafely);
    }),
  ).pipe(Effect.orDie);

  const drainThroughCurrentHighWater = Effect.gen(function* () {
    const replayFence = yield* runtimeEvents.getHighWaterSequence;
    yield* drainRuntimeJournalThrough(replayFence);
    yield* worker.drain;
    const cursor = yield* runtimeEvents.getConsumerCursor(PROVIDER_RUNTIME_INGESTION_CONSUMER);
    if (cursor < replayFence) {
      return yield* Effect.die(
        new Error(
          `Provider runtime journal stopped at ${cursor} before drain fence ${replayFence}`,
        ),
      );
    }
  }).pipe(Effect.orDie);

  return {
    start,
    reconcileSettledOpenTurns,
    drain: drainThroughCurrentHighWater,
  } satisfies ProviderRuntimeIngestionShape;
});

export const ProviderRuntimeIngestionLive = Layer.effect(
  ProviderRuntimeIngestionService,
  make,
).pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectionTurnRepositoryLive,
      ProjectionThreadActivityRepositoryLive,
      ProjectionPendingInteractionRepositoryLive,
      ProviderRuntimeEventRepositoryLive,
      OrchestrationCommandReceiptRepositoryLive,
      ProjectionThreadSessionRepositoryLive,
      ProjectionThreadMessageRepositoryLive,
      ManagedAttachmentRepositoryLive,
    ),
  ),
);
