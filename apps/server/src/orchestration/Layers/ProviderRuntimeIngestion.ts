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
  Schedule,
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

// FILE: ProviderRuntimeIngestion.ts
// Purpose: Projects provider runtime events into orchestration read-model updates and thread activity.
// Layer: Server orchestration ingestion
// Exports: ProviderRuntimeIngestionLive
// Depends on: ProviderRuntimeEvent contracts, OrchestrationEngine, Projection repositories

// IDs can contain colons (including nested subagent thread IDs). A raw
// delimiter lets one session sweep another session's pending replies.
const providerThreadPrefix = (threadId: ThreadId) => `${JSON.stringify(threadId)}:`;
const providerTurnKey = (threadId: ThreadId, turnId: TurnId) =>
  providerThreadPrefix(threadId) + turnId;
const providerCommandId = (event: ProviderRuntimeEvent, tag: string, target = "event"): CommandId =>
  CommandId.makeUnsafe(`provider:${event.eventId}:${tag}:${target}`);

// The delivery-mode binding handshake (request queue ↔ runtime turn lifecycle)
// is in-memory: a server restart, a provider that skips turn.started, or a lost
// request can leave a streaming turn unbound. Defaulting unbound turns to
// "buffered" silently withheld the whole assistant message until completion
// (deltas arrived live but were fanned out as one blob at flush time). Fail
// towards live output instead: an unbound turn streams; only turns whose
// dispatch explicitly requested "buffered" (assistant streaming setting off)
// hold text until completion.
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

// "Real progress" for the worker-monitoring silence ladder: only events that
// produce work — agent-side items, tool lifecycle, turn boundaries, streamed
// agent output. A user-message item (the recovery steer itself echoes back
// as one) or an unknown stream kind does not count, so a nudge's own echo
// cannot reset the quiet window and re-trigger the ladder forever.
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
// Hot-path cache only. Turn settlement also reads durable activity records, so
// TTL expiry or a server restart cannot discard the transcript reference.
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
// One turn realistically produces a handful of images; the cap only bounds a
// pathological provider replaying image completions in a loop.
const MAX_PENDING_GENERATED_IMAGES_PER_TURN = 32;
const MAX_BUFFERED_ASSISTANT_CHARS = 24_000;
const MAX_BUFFERED_PROPOSED_PLAN_CHARS = 64_000;
const MAX_BUFFERED_TOOL_OUTPUT_CHARS = 24_000;
const MAX_BUFFERED_REASONING_SUMMARY_CHARS = 8_000;
const MAX_BUFFERED_REASONING_SUMMARY_PARTS = 24;
const REASONING_PREVIEW_INTERVAL_MS = 250;
// Live streaming delivery commits provider assistant deltas in batches. A
// delta commit costs the same whatever it carries (one event row, one receipt,
// one chunk insert, ~90 KB of WAL on production pragmas), so one commit per
// batch instead of one per delta is what removes the cost. A batch closes on
// the size threshold, on any interleaved event that must be ordered after the
// text, and after the delivery window so streamed text keeps appearing while
// the provider is quiet.
const LIVE_ASSISTANT_BATCH_MAX_CHARS = 1_024;
export const LIVE_ASSISTANT_BATCH_WINDOW_MS = 60;
const LIVE_ASSISTANT_BATCH_STATE_CAPACITY = 2_048;
const BUFFERED_TEXT_TRUNCATION_MARKER = "... [truncated]";
const STRICT_PROVIDER_LIFECYCLE_GUARD = process.env.SYNARA_STRICT_PROVIDER_LIFECYCLE_GUARD !== "0";

/**
 * Back off the durable-journal safety poll while the live persisted-event
 * stream is healthy and the consumer is caught up. Live events still drain
 * immediately; this poll only recovers rows whose notification was missed.
 */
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
    type: "thread.turn-start-requested" | "thread.reverted" | "thread.conversation-rolled-back";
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
    }
  // Timed flushes cover batches open when their delivery window started.
  // Draining or shutting down closes every pending batch.
  | {
      source: "flush-live-text";
      openedThroughMs?: number;
    };

type AssistantSegmentState = {
  hasText: boolean;
  splitPending: boolean;
  /** Journal sequence of the last delta, with the boundary decision it made. */
  lastSequence?: number;
  lastStartedNewSegment?: boolean;
  /** Last journal sequence whose text was committed to the buffered caches. */
  bufferedThroughSequence?: number;
};
// `appliedThroughSequence` makes appends idempotent: a journal row retried
// after a later dispatch in the same event failed must not append its delta
// to the process-local buffer a second time.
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
/** Streamed assistant text waiting to be committed as one delta command. */
type LiveAssistantBatch = {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly turnId?: TurnId;
  /** First delta row of the batch: its command id makes the commit replay-safe. */
  readonly firstEvent: ProviderRuntimeEvent;
  readonly firstSequence: number;
  rejection?:
    | OrchestrationCommandIdentityCollisionError
    | OrchestrationCommandPreviouslyRejectedError;
  readonly openedAtMs: number;
  commitAttempted: boolean;
  lastSequence: number;
  text: string;
  /** Timestamp of the newest delta in the batch; also the commit's timestamp. */
  createdAt: string;
  readonly segmentStartedAt?: string;
  readonly segmentSequence?: number;
};
type LiveAssistantBatchState = {
  /** Journal sequence of the newest row whose text is committed. */
  deliveredThroughSequence: number;
  pending: LiveAssistantBatch | null;
};
type AssistantDeliveryModeBindingState = {
  readonly pendingModesByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<AssistantDeliveryMode>>;
  readonly unmatchedTurnIdsByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<TurnId>>;
  readonly settledUnmatchedRequestDebtByThreadId: ReadonlyMap<ThreadId, number>;
};
type ProviderDiffPlaceholder = {
  readonly checkpointRef: CheckpointRef;
  readonly checkpointTurnCount: number;
  // Immutable snapshot of the turn's diff files. Stored values are only ever read
  // (forwarded to dispatch / re-stored), never mutated in place, so this is a
  // ReadonlyArray — which also lets it accept the readonly `checkpoint.files` from
  // an OrchestrationThread without a defensive copy.
  readonly files: ReadonlyArray<OrchestrationCheckpointFile>;
};
type NativeChildSlotState = {
  initialized: boolean;
  readonly childIds: Set<string>;
  // The notice is attempted once per budget; refused identities are not retained.
  overflowNoticeAttempted: boolean;
};

/**
 * Promote a cheap thread *shell* into a thread detail by filling the heavy
 * arrays with empties. Only valid for events that do not read those arrays (see
 * {@link eventNeedsHeavyThreadDetail}); the empties are never observed on those
 * code paths. Ingestion never reads the activity timeline, so neither shape
 * carries it and the compiler rejects any new read of `thread.activities`.
 */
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

/**
 * PERF: ingesting one runtime event used to load the full thread detail, which
 * decodes every message's text. For a long turn that streams a large output
 * (tens of thousands of deltas over a growing transcript) this is quadratic, so
 * the live transcript — and crucially the `turn.completed` event — fall minutes
 * behind the provider even though the turn already finished.
 *
 * The overwhelming majority of events (assistant deltas, tool-call lifecycle,
 * message parts) only ever read thread *shell* fields. Only the handlers for the
 * event types below read the heavy arrays (`thread.messages` /
 * `thread.proposedPlans` / `thread.checkpoints`), so only those pay for the full
 * detail; everything else uses the cheap shell.
 */
function eventNeedsHeavyThreadDetail(event: ProviderRuntimeEvent): boolean {
  if (event.type === "item.completed") {
    // assistant_message completion reads thread.messages to decide whether to
    // apply fallback completion text; image_generation completion scans
    // thread.messages to attach the generated-image reference.
    return (
      event.payload.itemType === "assistant_message" ||
      generatedImagePathFromRuntimeEvent(event) !== undefined
    );
  }
  // Session exits and runtime errors flush the turn's pending generated images
  // into the terminal assistant message, which requires thread.messages.
  // `turn.diff.updated` only needs checkpoints, which its handler reads through
  // the narrow turn-diff context (Codex emits one per patch).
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

/**
 * True when a provider runtime event renders as its own row in the web
 * timeline (tool lifecycle, warnings, approvals, command output). Such an
 * event between two assistant text deltas closes the current text segment,
 * so the next delta starts a new interleave-positioned segment.
 */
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

// Item output is local to the resolved thread, even when a parent
// connection forwards events for multiple subagents.
function providerItemBufferKey(threadId: ThreadId, event: ProviderRuntimeEvent) {
  return providerThreadPrefix(threadId) + JSON.stringify(event.turnId ?? null) + ":" + event.itemId;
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
    return providerItemBufferKey(threadId, event);
  }
  if (
    (event.type === "item.started" ||
      event.type === "item.updated" ||
      event.type === "item.completed") &&
    event.payload.itemType === "reasoning"
  ) {
    return providerItemBufferKey(threadId, event);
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
  // The caller has already verified the provider through the reasoning buffer key.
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

// A stable activity keeps its first createdAt so its row stays anchored; the
// payload carries when this update was observed so live rows can report recent
// activity and elapsed time from the latest update, not the first.
function withLastActivityAt(
  payload: OrchestrationThreadActivity["payload"],
  lastActivityAt: string,
): OrchestrationThreadActivity["payload"] {
  return isJsonObject(payload) ? { ...payload, lastActivityAt } : payload;
}

/**
 * Resolves persisted image tool records to their durable display paths. Studio
 * copies add a source -> workspace-path marker; non-Studio images keep the
 * provider artifact path. The query supplying these records is turn-scoped and
 * independent of the bounded thread-detail activity window.
 */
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

  // A Studio marker can survive even if a provider's corresponding tool row was
  // pruned or malformed. It is image-specific, so retaining the copied path is safe.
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

// A subagent's own words beat any placeholder: providers that name no
// nickname or role (Codex spawns) are titled from the clipped prompt. A raw
// provider id (tool_use or conversation id) is never a title.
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

// Titles a child created before its identity arrived ("Subagent", or the raw
// "Subagent <provider id>" older builds persisted) can still be replaced.
function isPlaceholderSubagentThreadTitle(title: string): boolean {
  return /^Subagent(?: \S+)?$/u.test(title.trim());
}

// The title an existing child thread should move to, or undefined to keep it.
// A nickname always wins; without one, a prompt-derived title is only set over
// a placeholder and is never downgraded back to "Subagent [role]".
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
  // Throttle map for the durable last-runtime-activity timestamp: one row
  // write per thread per ~15s of observed activity instead of per event.
  const lastActivityFlushByThreadRef = yield* Ref.make(new Map<string, number>());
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

  // Match request modes and provider turn ids from either arrival direction.
  // Provider turns and domain events can race, and ProviderService permits more
  // than one outstanding send per thread, so neither a global mode nor the
  // session's generic active turn is a valid correlation key.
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
  // Active policies belong to their exact turn, not to its last text delta.
  // Settled policies retain the existing bounded grace period for late events.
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
      const prefix = providerThreadPrefix(threadId);
      for (const [key, binding] of yield* Cache.entries(assistantDeliveryModeByTurnKey)) {
        if (key.startsWith(prefix) && !binding.settled) {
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
            // A turn observed before its request may already be waiting on the
            // unmatched side. Once that exact turn terminates it must not be
            // claimable by a later, unrelated request.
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
    // Finalization/revert/session cleanup owns these associations. A silent
    // active turn must not lose the ids needed to flush its buffered text.
    timeToLive: Duration.infinity,
    lookup: () => Effect.succeed(new Set<MessageId>()),
  });

  const bufferedAssistantTextByMessageKey = yield* Cache.make<string, string>({
    capacity: BUFFERED_MESSAGE_TEXT_BY_MESSAGE_ID_CACHE_CAPACITY,
    // Size/spill and entry-count limits remain; completion owns text lifetime.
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
  // Keep row identity after the text buffer is consumed. On a cache miss the
  // durable activity restores ordering and terminal state across recovery.
  const stableActivityById = yield* Cache.make<
    string,
    ReturnType<typeof stableActivityState> | undefined
  >({
    capacity: BUFFERED_REASONING_SUMMARY_BY_KEY_CACHE_CAPACITY,
    timeToLive: BUFFERED_REASONING_SUMMARY_BY_KEY_TTL,
    lookup: () => Effect.succeed(undefined),
  });
  // Display paths of generated images completed during a still-running turn, keyed by
  // providerTurnKey. Flushed into the turn's terminal assistant message when the turn
  // settles, so the visible final row owns the image instead of collapsed narration.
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
  // Turns whose terminal event already finalized their assistant messages. A
  // provider delta that arrives afterwards is delivered and settled at once:
  // nothing would ever complete that turn's messages again.
  const finalizedTurnKeys = yield* Cache.make<string, boolean>({
    capacity: SETTLED_TURN_STATE_CACHE_CAPACITY,
    timeToLive: SETTLED_TURN_STATE_TTL,
    lookup: () => Effect.succeed(false),
  });
  // An empty completed assistant item creates no row. Remember it per turn so
  // an artifact-only turn's generated images still become that item's body.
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
      // A restart (or cache eviction) must not leave a new item of an ended
      // turn streaming. Cache open turns too, keeping this lookup off their
      // per-delta path; lifecycle events update that cached state below.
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
        // Interruption/failure is final; a delayed delta must not reopen a
        // completed block either. Completed snapshots may refine its detail.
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
    // Stamped after the fingerprint: a repeated identical snapshot stays a duplicate.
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
      // Native replay can confirm a locally stopped child is still running.
      // Its identical pre-stop snapshot must reach the durable projection again.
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

  // Heavy events read messages, plans and checkpoints, never the activity
  // timeline, so they skip its query (the costliest part of a detail read).
  const getThreadDetail = Effect.fnUntraced(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<OrchestrationThreadWithoutActivities | undefined> {
    return Option.getOrUndefined(
      yield* projectionSnapshotQuery
        .getThreadDetailWithoutActivitiesById(threadId)
        .pipe(Effect.catch(() => Effect.succeed(Option.none()))),
    );
  });

  // PERF: cheap counterpart to getThreadDetail for events that never read the
  // heavy thread arrays. Loads only the shell projection and promotes it with
  // empty arrays. See eventNeedsHeavyThreadDetail.
  // Cache shell details across consecutive `content.delta` events (invalidated
  // immediately on any non-delta event for the thread or after 500ms) so rapid
  // token streaming doesn't run a 3-query SQLite transaction per delta.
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

  // Reads only shell fields (project id and workspace fields), so a shell lookup
  // replaces the full detail read this used to pay on every diff event.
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
        const prefix = providerThreadPrefix(threadId);
        return Array.from(keys)
          .filter((key) => key.startsWith(prefix))
          .map((key) => TurnId.makeUnsafe(key.slice(prefix.length)));
      }),
    );

  const getBufferedAssistantText = (threadId: ThreadId, messageId: MessageId) =>
    Cache.getOption(
      bufferedAssistantTextByMessageKey,
      assistantMessageSegmentKey(threadId, messageId),
    ).pipe(Effect.map(Option.getOrElse(() => "")));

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

  // Publish one stable row while Claude thinks, without a projection write for every token.
  // Event time keeps the same coalescing behavior when the runtime journal is replayed.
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
    const prefix = providerThreadPrefix(threadId) + (turnId ? JSON.stringify(turnId) + ":" : "");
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
                // Consume the buffer only once its row is durable, so a retried
                // terminal event can still settle it.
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
      forgetLiveAssistantBatchState(threadId, messageId);
      const statesForThread = segmentStateByThreadId.get(threadId);
      statesForThread?.delete(messageId);
      if (statesForThread?.size === 0) {
        segmentStateByThreadId.delete(threadId);
      }
      yield* Cache.invalidate(bufferedAssistantTextByMessageKey, segmentKey);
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
          // A completion that names its own item may only adopt the
          // turn-scoped message created by deltas that carried no item id.
          // Any other live message belongs to a different provider item, and
          // attaching this completion (or its fallback text) to it would
          // finalize the wrong row.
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

  /**
   * Dispatches the final buffered assistant text. When the turn buffered its
   * streamed deltas (default delivery mode) and no spill split the buffer, each
   * recorded text segment is fanned back out as its own delta carrying its
   * boundary start time, so the projection keeps the interleaved timeline
   * (reasoning next to the tool rows that interrupted it). Oversized/spilled
   * buffers fall back to a single delta with the first segment's start.
   *
   * The segment buffers are left in place: the caller clears them only after
   * every command of the flush (including the completion) succeeded, so a
   * retried journal row rebuilds the same commands under the same ids.
   */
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
          yield* orchestrationEngine.dispatch({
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
      yield* orchestrationEngine.dispatch({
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
      const bufferedText = yield* getBufferedAssistantText(input.threadId, input.messageId);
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
      yield* Cache.invalidate(bufferedAssistantTextByMessageKey, segmentKey);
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

  // Late buffered text of a turn whose terminal event already ran stays held
  // until a late item completion claims it. The thread's next lifecycle
  // boundary proves no such completion is coming: flush and settle it then.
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

  // Snapshot only the completed message's actual workspace images; never rescan history.
  const stageInlineMessageImages = (
    threadId: ThreadId,
    messageId: MessageId,
    commandId: string,
    appendedText = "",
  ) =>
    Effect.gen(function* () {
      // A receipt freezes the original attachment set, including no snapshots.
      // Re-importing a newly available file would change this command's fingerprint.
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
      // Dispatch failures can be retryable or uncertain. Keep staging for the same
      // journal operation to reclaim; abandoned uploads expire through the normal TTL.
      yield* orchestrationEngine.dispatch({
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
      const bufferedText = yield* getBufferedAssistantText(input.threadId, input.messageId);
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
        // Nothing streamed and nothing to say: completing would create an
        // empty "(empty response)" row for a message that never existed.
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

  /**
   * Appends generated-image markdown to one explicit assistant message (creating it
   * when it does not exist yet) and finalizes it. Image markdown already present on
   * the target is skipped, so provider replays never duplicate references or re-emit
   * message-sent events for untouched, already-finalized targets.
   */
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
        yield* orchestrationEngine.dispatch({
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

      // Only finalize when we actually changed the message (delta dispatched, or we
      // just created a brand-new image-only message), or when the existing target was
      // still streaming. Skipping complete on already-finalized targets keeps replays
      // and duplicate provider notifications from emitting redundant message-sent events.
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

  /**
   * Codex emits generated images as artifacts, so the turn's final assistant item is
   * often intentionally empty: the image IS the answer. Attaching images eagerly to
   * whatever narration exists mid-turn hands them to a message the settled-turn UI
   * collapses into the "Worked for…" disclosure, leaving the visible terminal row as
   * "(empty response)". Flushing at turn settle targets the actual terminal message
   * — including an empty one, whose body becomes the image markdown. Persisted
   * activity recovery complements the hot cache for long turns and restarts.
   */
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
      // An intentionally empty final item (no row was created for it) is the
      // turn's terminal answer: the image markdown becomes its body.
      const skippedEmptyMessageId = Option.getOrUndefined(
        yield* Cache.getOption(skippedEmptyAssistantMessageByTurnKey, skippedEmptyKey),
      );
      // The terminal assistant message is the newest of the turn: the transcript UI
      // gives the last assistant row ownership of the settled turn and folds every
      // earlier assistant row, so this is the only row that stays visible.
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

  /**
   * For Studio threads, copies a completed generated image into the thread's Studio
   * workspace (Outbox/Images) and appends direct output attribution. Returns null —
   * and must stay non-fatal — for non-Studio threads and on any copy failure, so the
   * transcript path falls back to the original Codex-home file.
   */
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
      const prefix = providerThreadPrefix(threadId);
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

  /**
   * Settles durable pending interactions whose provider callback is provably
   * gone, reporting each one as a stale request failure.
   *
   * Two signals reach here:
   *
   *  - `session.started` marks a freshly (re)started provider runtime whose
   *    in-memory approval/user-input callbacks are empty, so any durable
   *    pending interaction recorded before it can never be answered. Requests
   *    from the new runtime are ingested strictly after this event, so every
   *    unsettled row seen here is provably orphaned (no scope filter).
   *  - A terminal event (`turn.completed`/`turn.aborted`/`session.exited`) ends
   *    the turn or session that owned the request. Without this, interrupting a
   *    turn without restarting the session left the row `pending` forever:
   *    the sidebar showed "Awaiting Input" on an idle thread and every answer
   *    failed because no provider session was bound.
   *
   * `scopeFilter` narrows which rows a terminal event may settle. ProviderService
   * permits overlapping sends on one thread, so turn-scoped events must match
   * strictly on `turnId` — a concurrent turn in the same lifecycle generation can
   * own its own still-live interaction. Only `session.exited` may scope by
   * generation, because it kills every turn in that generation.
   *
   * A graceful teardown emits the runtime's own resolution event first, so the
   * row is already `confirmed` by the time this runs. An ungraceful death
   * (kill -9 and friends) emits no event at all, so rows that outlive the
   * process are settled at boot instead — same rows, same command shape, via
   * the shared builder in `../stalePendingInteractions.ts`.
   */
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

  // Text-segment tracking for streamed assistant text is scoped by target
  // thread and message. A row event marks only that thread's active messages,
  // so the next delta starts a new segment even when timestamps are equal. In
  // buffered delivery, bufferedTextSegmentsByMessageKey
  // accumulates one text slice per segment so the final flush can fan the
  // segments back out as separate deltas (bufferedTextSpilledByMessageKey marks
  // turns whose spill boundary invalidated that fan-out).
  const segmentStateByThreadId = new Map<ThreadId, Map<MessageId, AssistantSegmentState>>();
  const bufferedTextSegmentsByMessageKey = new Map<
    string,
    ReadonlyArray<{ readonly sequence: number; readonly startedAt: string; readonly text: string }>
  >();
  const bufferedTextSpilledByMessageKey = new Set<string>();

  // Live (streaming) delivery batches provider assistant deltas into one
  // `thread.message.assistant.delta` command per batch, so a streamed answer
  // costs a handful of commits instead of one per provider delta. Ordering is
  // preserved because every mutation runs on the single runtime-ingest worker
  // and a batch is closed before anything that must follow it (a tool row, a
  // completion, an approval, a session exit, a domain boundary).
  //
  // The batch command id comes from its first delta; the durable command result
  // records its last runtime sequence. The runtime cursor can advance past those
  // rows only after the batch commits, and a restart can tell how much of an
  // unacknowledged batch reached the projection.
  const liveAssistantBatchStateByKey = new Map<string, LiveAssistantBatchState>();
  // Keys with text waiting to be committed. Most runtime events arrive while
  // nothing is buffered (tool rows, reasoning, completions of other threads),
  // so the flush decision must not walk the whole state map: the pending set is
  // empty then, and otherwise holds only the messages actually streaming.
  const pendingLiveAssistantBatchKeys = new Set<string>();
  const liveTextFlushWakeups = yield* Queue.sliding<number>(1);
  let committedAssistantThroughSequence = 0;
  let processedThroughSequence: number | null = null;
  let readyToAcknowledgeThroughSequence: number | null = null;

  const isLiveAssistantAcknowledgementBlocked = () =>
    hasPendingLiveAssistantBatch() ||
    (processedThroughSequence !== null &&
      processedThroughSequence < committedAssistantThroughSequence);

  const prepareRuntimeAcknowledgement = () => {
    if (processedThroughSequence !== null && !isLiveAssistantAcknowledgementBlocked()) {
      readyToAcknowledgeThroughSequence = processedThroughSequence;
    }
  };

  const liveAssistantBatchState = (threadId: ThreadId, messageId: MessageId) => {
    const key = assistantMessageSegmentKey(threadId, messageId);
    const existing = liveAssistantBatchStateByKey.get(key);
    if (existing) return { key, state: existing };
    if (liveAssistantBatchStateByKey.size >= LIVE_ASSISTANT_BATCH_STATE_CAPACITY) {
      // Only settled entries are evictable: a pending batch is unflushed text.
      for (const [oldestKey, batch] of liveAssistantBatchStateByKey) {
        if (batch.pending) continue;
        liveAssistantBatchStateByKey.delete(oldestKey);
        break;
      }
    }
    const state: LiveAssistantBatchState = { deliveredThroughSequence: 0, pending: null };
    liveAssistantBatchStateByKey.set(key, state);
    return { key, state };
  };

  const forgetLiveAssistantBatchState = (threadId: ThreadId, messageId: MessageId) => {
    const key = assistantMessageSegmentKey(threadId, messageId);
    // Pending text is never dropped here: a settled message still owns it, and
    // the next boundary flush commits it like any other late streamed text.
    if (liveAssistantBatchStateByKey.get(key)?.pending) return;
    liveAssistantBatchStateByKey.delete(key);
  };

  const hasPendingLiveAssistantBatch = () => pendingLiveAssistantBatchKeys.size > 0;

  const flushLiveAssistantBatch = (key: string) =>
    Effect.gen(function* () {
      const state = liveAssistantBatchStateByKey.get(key);
      const batch = state?.pending;
      if (!state || !batch) return false;
      if (batch.rejection) return yield* Effect.fail(batch.rejection);
      // The batch stays pending until the dispatch succeeds: a failed attempt
      // is retried by the journal row or the flush ticker with the same
      // command id, so it can never commit the same text twice.
      batch.commitAttempted = true;
      yield* orchestrationEngine
        .dispatch({
          type: "thread.message.assistant.delta",
          commandId: providerCommandId(batch.firstEvent, "assistant-delta", batch.messageId),
          threadId: batch.threadId,
          messageId: batch.messageId,
          delta: batch.text,
          ...(batch.turnId ? { turnId: batch.turnId } : {}),
          ...(batch.segmentStartedAt ? { segmentStartedAt: batch.segmentStartedAt } : {}),
          ...(batch.segmentStartedAt && batch.segmentSequence !== undefined
            ? { segmentSequence: batch.segmentSequence }
            : {}),
          providerRuntimeThroughSequence: batch.lastSequence,
          createdAt: batch.createdAt,
        })
        .pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (
                error instanceof OrchestrationCommandIdentityCollisionError ||
                error instanceof OrchestrationCommandPreviouslyRejectedError
              ) {
                batch.rejection = error;
              }
            }),
          ),
        );
      state.deliveredThroughSequence = batch.lastSequence;
      committedAssistantThroughSequence = Math.max(
        committedAssistantThroughSequence,
        batch.lastSequence,
      );
      state.pending = null;
      pendingLiveAssistantBatchKeys.delete(key);
      prepareRuntimeAcknowledgement();
      return true;
    });

  /**
   * Flushes pending live-text batches. `keep` names the one batch the caller is
   * still accumulating (the message the current delta belongs to); everything
   * else is committed first so text never lands after a row that followed it.
   */
  const flushPendingLiveAssistantBatches = (input?: {
    readonly keep?: ((batch: LiveAssistantBatch) => boolean) | undefined;
    readonly openedThroughMs?: number | undefined;
  }) =>
    Effect.gen(function* () {
      if (pendingLiveAssistantBatchKeys.size === 0) return;
      const keys = [...pendingLiveAssistantBatchKeys];
      for (const key of keys) {
        const batch = liveAssistantBatchStateByKey.get(key)?.pending;
        if (!batch) continue;
        if (input?.keep?.(batch)) continue;
        if (input?.openedThroughMs !== undefined && batch.openedAtMs > input.openedThroughMs) {
          continue;
        }
        yield* flushLiveAssistantBatch(key);
      }
    });

  const describePendingLiveAssistantBatches = () =>
    [...pendingLiveAssistantBatchKeys].map((key) => {
      const batch = liveAssistantBatchStateByKey.get(key)?.pending;
      return {
        key,
        messageId: batch?.messageId ?? null,
        chars: batch?.text.length ?? 0,
      };
    });

  /**
   * The worker leaves a failed batch intact and its journal rows unacknowledged.
   */
  const commitPendingLiveAssistantText = (input: { readonly openedThroughMs?: number }) =>
    flushPendingLiveAssistantBatches(input).pipe(
      Effect.retry({ times: 1, schedule: Schedule.spaced(Duration.millis(50)) }),
      Effect.tapCause((cause) =>
        // Start a fresh retry delay even when the failed batch is overdue.
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Queue.offer(liveTextFlushWakeups, performance.now()),
      ),
    );

  const recordLiveAssistantDelta = (input: {
    event: ProviderRuntimeEvent;
    threadId: ThreadId;
    messageId: MessageId;
    turnId?: TurnId;
    sequence: number;
    text: string;
    createdAt: string;
    segmentStartedAt?: string;
    segmentSequence?: number;
    /** Rebuild state for rows already acknowledged by the journal. */
    rebuildAccepted: boolean;
  }) =>
    Effect.gen(function* () {
      const { key, state } = liveAssistantBatchState(input.threadId, input.messageId);
      const appliedThrough = Math.max(
        state.deliveredThroughSequence,
        state.pending?.lastSequence ?? 0,
      );
      if (input.sequence <= appliedThrough) return;
      if (input.rebuildAccepted) {
        // The journal already committed or quarantined this row.
        state.deliveredThroughSequence = input.sequence;
        return;
      }
      // Keep each journal row atomic for replay. A single large fragment
      // may exceed the limit, but it must never absorb an earlier prefix.
      if (
        state.pending &&
        state.pending.text.length + input.text.length > LIVE_ASSISTANT_BATCH_MAX_CHARS
      ) {
        yield* flushLiveAssistantBatch(key);
      }
      const pending = state.pending;
      if (pending) {
        pending.text += input.text;
        pending.lastSequence = input.sequence;
        pending.createdAt = input.createdAt;
      } else {
        state.pending = {
          threadId: input.threadId,
          messageId: input.messageId,
          ...(input.turnId ? { turnId: input.turnId } : {}),
          firstEvent: input.event,
          firstSequence: input.sequence,
          openedAtMs: performance.now(),
          commitAttempted: false,
          lastSequence: input.sequence,
          text: input.text,
          createdAt: input.createdAt,
          ...(input.segmentStartedAt ? { segmentStartedAt: input.segmentStartedAt } : {}),
          ...(input.segmentStartedAt && input.segmentSequence !== undefined
            ? { segmentSequence: input.segmentSequence }
            : {}),
        };
        pendingLiveAssistantBatchKeys.add(key);
        yield* Queue.offer(liveTextFlushWakeups, state.pending.openedAtMs);
      }
      // Display the first fragment without waiting for the batch timer. Keep
      // the same receipt and retry path as every subsequent batch.
      if (
        state.deliveredThroughSequence === 0 ||
        (state.pending?.text.length ?? 0) >= LIVE_ASSISTANT_BATCH_MAX_CHARS
      ) {
        yield* flushLiveAssistantBatch(key);
      }
    });

  const recoverCommittedAssistantDelta = (
    event: ProviderRuntimeEvent,
    threadId: ThreadId,
    messageId: MessageId,
    sequence: number,
  ) =>
    Effect.gen(function* () {
      const { state } = liveAssistantBatchState(threadId, messageId);
      if (sequence <= state.deliveredThroughSequence) return true;
      const commandId = providerCommandId(event, "assistant-delta", messageId);
      const receipt = yield* commandReceipts.getByCommandId({ commandId });
      if (Option.isNone(receipt) || receipt.value.status !== "accepted") return false;
      const resultSequence = receipt.value.resultSequence;
      const result = yield* Stream.runHead(
        orchestrationEngine.readEventsThrough(resultSequence - 1, resultSequence, 1),
      );
      if (
        Option.isNone(result) ||
        result.value.type !== "thread.message-sent" ||
        result.value.commandId !== commandId ||
        result.value.payload.threadId !== threadId ||
        result.value.payload.messageId !== messageId ||
        result.value.payload.role !== "assistant"
      ) {
        return false;
      }
      // Older builds committed a single row under this command id.
      state.deliveredThroughSequence = Math.max(
        sequence,
        result.value.metadata.providerRuntimeThroughSequence ?? sequence,
      );
      committedAssistantThroughSequence = Math.max(
        committedAssistantThroughSequence,
        state.deliveredThroughSequence,
      );
      const turnId = toTurnId(event.turnId);
      if (turnId) yield* bindAssistantDeliveryMode(providerTurnKey(threadId, turnId), "streaming");
      return true;
    });

  let recoveryFence = 0;

  const processRuntimeEvent = (
    event: ProviderRuntimeEvent,
    runtimeSequence: number,
    suppressProgressActivity = false,
    rebuildAcceptedProgress = false,
  ) =>
    Effect.gen(function* () {
      const now = event.createdAt;
      // Anything that is not another assistant-text delta has to be ordered
      // after the text that already streamed, and the projection read below
      // compares against it: commit pending live text first. Assistant-text
      // deltas keep their own batch (and close other messages' batches so two
      // interleaved messages keep their text order).
      const keepLiveAssistantBatch =
        event.type === "content.delta" && event.payload.streamKind === "assistant_text"
          ? (batch: LiveAssistantBatch) =>
              !batch.commitAttempted &&
              batch.firstEvent.threadId === event.threadId &&
              batch.firstEvent.turnId === event.turnId &&
              batch.firstEvent.providerRefs?.providerThreadId ===
                event.providerRefs?.providerThreadId &&
              batch.messageId ===
                MessageId.makeUnsafe(`assistant:${event.itemId ?? event.turnId ?? event.eventId}`)
          : undefined;
      yield* flushPendingLiveAssistantBatches({ keep: keepLiveAssistantBatch });
      // Load the full (heavy) detail only when this event's handlers actually read
      // thread.messages / proposedPlans / checkpoints; otherwise use the cheap
      // shell so high-frequency streaming events don't re-decode the whole
      // transcript. See eventNeedsHeavyThreadDetail for the safety rationale.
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

      // A subagent launched from inside another subagent's conversation (a
      // nested spawn) still hangs off the main thread, but records the spawning
      // child thread as its source so the nesting is not lost.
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
          // A single provider event can describe the child both as a collab receiver and
          // as the event's provider thread, so re-read after any earlier dispatch in this handler.
          // Mirror the parent load: only this event's heavy-detail handlers read the
          // child's message/plan/checkpoint arrays, so otherwise use the cheap shell.
          const existingThread = needsHeavyThreadDetail
            ? yield* projectionSnapshotQuery.getThreadDetailWithoutActivitiesById(childThreadId)
            : Option.map(
                yield* projectionSnapshotQuery.getThreadShellById(childThreadId),
                threadDetailFromShell,
              );
          // Reuse the parent's full selection when the models match so capability
          // flags (e.g. supportsAutoMode) survive; a diverging subagent model gets
          // a bare selection because the parent's flags don't describe it.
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
            // The read above hides soft-deleted threads, but `thread.create` is
            // decided against a tombstone-inclusive read model, so re-creating a
            // deleted child is rejected — durably, by command id. Replaying that
            // event (startup open-turn rebuild, journal retry) would then keep
            // failing on the stored rejection. A deleted subagent thread stays
            // deleted: drop this child's projection instead of resurrecting it.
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
              // The refused child keeps running in the provider; say so on the
              // parent thread once per budget instead of dropping it silently.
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
                  // A restart forgets the in-memory budget; the durable notice
                  // from before the restart already says this.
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
          // A subagent that messages or waits on the conversation that launched
          // it (Codex's "root") names that conversation as a receiver; it is
          // the launcher, never a new subagent of the subagent.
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

      // A subagent's brief (or a later message it got on resume) arrives as a
      // user-message item on its child thread. Record it there as a message
      // from the agent that launched it; the main thread's own user messages
      // already exist, so only child threads take these.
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

      // Durable last-activity signal (worker-monitoring silence is measured
      // from this, not from session lifecycle rows): every runtime event of
      // ANY kind counts — tool lifecycle, streamed output, messages,
      // approval/input requests. Throttled to one row write per thread per
      // ~15s of activity; the first event on a thread always flushes.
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
      // A turnless terminal event while more than one turn is outstanding
      // proves no particular turn ended. It must not fall back to the active
      // turn for any turn-scoped cleanup (messages, reasoning, tool rows).
      const isAmbiguousTerminal = terminalApplicability?.reason === "ambiguous-missing-turn-id";
      if (event.type === "turn.started" && rawEventTurnId) {
        yield* Cache.set(finalizedTurnKeys, providerTurnKey(thread.id, rawEventTurnId), false);
      }

      const shouldApplyThreadLifecycle =
        event.type === "turn.started"
          ? !STRICT_PROVIDER_LIFECYCLE_GUARD ||
            isStartedTurnApplicable({ activeTurnId, eventTurnId })
          : event.type === "session.exited" && thread.id !== parentThread.id
            ? rawEventTurnId === undefined ||
              activeTurnId === null ||
              rawEventTurnId === activeTurnId
            : !isTerminalTurnEvent || (terminalApplicability?.applicable ?? true);

      // In-flight tool tracking: a started-but-unfinished tool call counts as
      // activity for the whole duration it runs (a 12-minute test suite must
      // never look silent). INSERT OR IGNORE / DELETE keeps it replay-safe.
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
        // The runtime is gone — stop tracking the thread's flush throttle so
        // the map doesn't accumulate entries for closed threads.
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
      // ProviderService permits overlapping sends on one thread. Even when a
      // later turn.started cannot replace the active lifecycle, it still binds
      // exactly one queued delivery policy for that provider turn.
      if (event.type === "turn.started" && eventTurnId) {
        startComputerTurnTiming(thread.id, eventTurnId);
        yield* matchStartedTurnAssistantDeliveryMode(thread.id, eventTurnId);
      }
      // A terminal event can be the first lifecycle signal for a provider
      // turn. Consume an already-pending request in that case, but never add a
      // completed turn to the unmatched side for a future request to claim.
      if (isTerminalTurnEvent && eventTurnId) {
        yield* matchStartedTurnAssistantDeliveryMode(thread.id, eventTurnId, {
          recordUnmatched: false,
        });
      }
      const acceptedTurnStartedSourcePlan =
        event.type === "turn.started" && shouldApplyThreadLifecycle
          ? yield* getSourceProposedPlanReferenceForAcceptedTurnStart(thread.id, eventTurnId)
          : null;

      // Release at the accepted provider lifecycle seam, including failed and
      // interrupted turns. Keep explicit terminal identities even when they
      // cannot replace the thread's active projection: the old turn may still
      // own the desktop, while the manager refuses to release a newer owner.
      // A turnless ambiguous completion proves neither turn has ended.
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
      // A runtime.error can end one turn while its session serves another. Only actual
      // session teardown retires a generation. A named turn already settled in the ledger
      // cannot authorize retiring overlapping work, even after the active projection clears.
      const sessionEndsObservedTurns =
        computerSessionEnded &&
        event.type !== "runtime.error" &&
        (rawEventTurnId === undefined ||
          (outstandingTurns?.has(rawEventTurnId) === true &&
            (activeTurnId === null ||
              rawEventTurnId === activeTurnId ||
              (generation !== undefined && outstandingTurns?.get(activeTurnId) !== generation))));
      // Never enumerate manager leases: a newer gateway turn can precede ingestion.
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
              // Provider thread/session start notifications can arrive during an
              // active turn; preserve turn-running state in that case.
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

          // Freeze the source identity before observing any later refusal; replay can
          // recover an existing freeze, but cannot arm historical failures from usage UI data.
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

          // Recovery still settles the old turn and drains queued work, but
          // its technical cancellation must not pause an autonomous goal.
          const isDevinWedgeRecoveryCancellation =
            event.provider === "devin" &&
            event.type === "turn.completed" &&
            event.payload.state === "cancelled" &&
            event.payload.stopReason === "synara.devin.wedge-recovery";
          if (isTerminalTurnEvent && !isDevinWedgeRecoveryCancellation) {
            // The command read model advances synchronously with goal tools.
            // Reading it here prevents a fast terminal provider event from
            // overtaking the projection of achieved/blocked/pause metadata.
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
                // A failed, aborted, cancelled, or interrupted turn must stop
                // autonomous resurrection until the user explicitly resumes.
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

      // A turn or session that ends without a session restart takes its
      // provider callbacks with it, so any interaction it still owns can never
      // be answered. Settle those rows now instead of waiting for a
      // `session.started` that an interrupt alone never produces.
      // Claude emits request-specific settlements from its callback owner. A
      // foreground terminal event cannot prove a live background callback ended.
      if (
        event.provider !== "claudeAgent" &&
        !event.providerRefs?.providerParentThreadId &&
        isTerminalTurnEvent &&
        eventTurnId !== undefined
      ) {
        // Turn-scoped by default: overlapping sends share a lifecycle
        // generation, so a sibling turn's interaction must survive this turn's
        // terminal event.
        //
        // Rows with no turn id are the exception, and a strictly turn-scoped
        // filter can never match them. A provider can open an interaction that
        // names no turn at all — a Codex MCP elicitation carries no `turnId` in
        // its JSON-RPC params, and Claude's `canUseTool` falls back to
        // `undefined` when no turn state is bound — and an interrupt emits no
        // `session.exited`, so nothing settled those rows until the next server
        // boot: "Awaiting Input" on an idle thread, exactly what this block
        // exists to prevent. Settle them here, but only once this terminal
        // event drains the thread's last outstanding turn, because while a
        // sibling turn is still running it may be the one blocked on the
        // request. Keep honouring the generation the row was opened in: a
        // stale terminal event is accepted upstream when it still names the
        // binding's active turn, and it must not settle a newer generation's
        // live request.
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
        // The whole session is gone, so every turn in its generation dies with
        // it. Without a generation on the event, fall back to settling all rows
        // (the same blanket scope `session.started` uses).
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
      }

      const toolOutputKey = event.itemId ? providerItemBufferKey(thread.id, event) : null;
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
          // Some providers can emit content before (or without) turn.started.
          // Treat the first concrete assistant delta as an equivalent arrival
          // signal so the FIFO request mode is bound before delivery is chosen.
          // (Skipped for a finished turn: it must not claim a later request.)
          yield* matchStartedTurnAssistantDeliveryMode(thread.id, turnId);
          // Later text gives the turn a real terminal row again, which the
          // image flush finds on its own; an earlier empty item no longer
          // stands in for the answer.
          yield* Cache.invalidate(
            skippedEmptyAssistantMessageByTurnKey,
            providerTurnKey(thread.id, turnId),
          );
        }

        const assistantDeliveryMode = yield* getAssistantDeliveryMode(
          thread.id,
          turnId ?? activeTurnId ?? undefined,
        );
        // The turn's terminal event already finalized its messages. Buffered
        // delivery keeps holding late text (a late item completion, the next
        // turn lifecycle event or the session exit flushes it); live delivery
        // shows it and settles the message at once, since nothing else would.
        const lateForFinalizedTurn = turnFinalized && assistantDeliveryMode !== "buffered";
        if (turnId && turnFinalized && !lateForFinalizedTurn) {
          yield* rememberAssistantMessageId(thread.id, turnId, assistantMessageId);
        }
        // First delta of a message, or a row-making event since the last
        // delta, starts a new segment positioned at this event's time. A
        // retried journal row reuses the decision it made the first time, so
        // its command payloads (and fingerprints) stay identical.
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
        if (
          !rebuildAcceptedProgress &&
          runtimeSequence <= recoveryFence &&
          (yield* recoverCommittedAssistantDelta(
            event,
            thread.id,
            assistantMessageId,
            runtimeSequence,
          ))
        ) {
          return;
        }
        if (lateForFinalizedTurn) {
          // Never leave a late row streaming: no terminal event for this turn
          // is coming to complete it.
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
          yield* orchestrationEngine.dispatch({
            type: "thread.message.assistant.delta",
            commandId,
            threadId: thread.id,
            messageId: assistantMessageId,
            delta: assistantDelta,
            ...(prepared?.attachments !== undefined ? { attachments: prepared.attachments } : {}),
            ...(turnId ? { turnId } : {}),
            createdAt: now,
          });
          // A settled row is re-finalized by its delta, avoiding a second Ready event.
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
          // A retried row whose buffering already committed must not append
          // its delta again.
          if (!alreadyApplied(segmentState.bufferedThroughSequence, runtimeSequence)) {
            const existingText = yield* getBufferedAssistantText(thread.id, assistantMessageId);
            const nextText = `${existingText}${assistantDelta}`;
            if (nextText.length > MAX_BUFFERED_ASSISTANT_CHARS) {
              // Safety valve: flush the whole buffered text to cap memory. The
              // spill is dispatched before any buffer changes so a retry
              // rebuilds the same chunk instead of losing the buffered prefix.
              yield* orchestrationEngine.dispatch({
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
              // Oversized turn: the spill boundary splits the buffered text,
              // so per-segment fan-out can no longer reproduce it. Fall back to
              // the single-delta flush at completion.
              bufferedTextSegmentsByMessageKey.delete(bufferedSegmentKey);
              bufferedTextSpilledByMessageKey.add(bufferedSegmentKey);
              yield* Cache.invalidate(bufferedAssistantTextByMessageKey, bufferedSegmentKey);
            } else {
              // Buffer the delta as part of the current segment: a row-making
              // provider event between deltas closes the current segment and
              // the next delta starts a new one at its own time. On final
              // flush the segments fan out as separate deltas so the
              // projection keeps the interleaved boundaries instead of one
              // whole-text blob.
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
              yield* Cache.set(bufferedAssistantTextByMessageKey, bufferedSegmentKey, nextText);
            }
            segmentState.bufferedThroughSequence = runtimeSequence;
          }
        } else {
          yield* recordLiveAssistantDelta({
            event,
            threadId: thread.id,
            messageId: assistantMessageId,
            ...(turnId ? { turnId } : {}),
            sequence: runtimeSequence,
            text: assistantDelta,
            createdAt: now,
            ...(segmentStartedAt ? { segmentStartedAt } : {}),
            ...(segmentStartedAt ? { segmentSequence: runtimeSequence } : {}),
            rebuildAccepted: rebuildAcceptedProgress,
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
          hasRenderableAssistantText(
            yield* getBufferedAssistantText(thread.id, assistantMessageId),
          );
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
            // A real later answer replaces an earlier skipped empty item as
            // the terminal message that owns this turn's generated images.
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
        // Studio threads get a durable in-workspace copy (plus direct Output panel
        // attribution); the transcript then references that copy so the image outlives
        // any Codex-home cleanup. Non-Studio threads keep the original path.
        const copied = yield* materializeStudioGeneratedImage({
          event,
          thread,
          imagePath: generatedImagePath,
          turnId: generatedImageTurnId,
          createdAt: now,
        });
        const displayPath = copied?.fullPath ?? generatedImagePath;
        if (generatedImageTurnId) {
          // Defer the transcript reference to turn settle (see the flush helper); the
          // "Generated image" work row already surfaces progress mid-turn.
          yield* rememberPendingGeneratedImage(thread.id, generatedImageTurnId, displayPath);
        } else {
          // No turn to correlate with: attach immediately to the same provider item
          // (replay) or an existing reference, else a standalone image-only message.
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

          // After finalization the turn's terminal assistant message is settled;
          // hand it the images the turn produced (an artifact-only turn's final
          // message is intentionally empty — the image markdown becomes its body).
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
          // Images produced before the session died are real; surface them now.
          yield* flushPendingGeneratedImagesForTurn({
            event,
            thread,
            turnId: exitedTurnId,
            createdAt: now,
          });
          yield* clearProviderDiffPlaceholder(thread.id, exitedTurnId);
        }
        // A session stop settles the session (activeTurnId: null) before the
        // runtime exits, and several adapters' exit events name no turn, so the
        // turn resolved above can be missing. Every turn still tracked for this
        // thread died with the session: finalize its messages before the buffers
        // below are dropped, or their text is lost and they stay streaming.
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
          // A runtime error ends its turn just like a terminal turn event:
          // keeping it outstanding would make every later turnless terminal
          // ambiguous and strand turnless interactions as "Awaiting Input".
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
          // The old turn was technically cancelled, so only the failed
          // recovery can now pause its goal. Never pause a different turn.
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

      // A native subagent's resolved model (agent definition, env or tool input)
      // only shows up in its own messages. Child threads only: the parent's
      // model is the user's selection.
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

      // A newer snapshot of this turn's cumulative diff later in the same journal
      // page supersedes this one (see coalesceProviderRuntimeProgress): skip the
      // patch parse and placeholder write, the survivor carries the newest files.
      if (event.type === "turn.diff.updated" && !suppressProgressActivity) {
        const turnId = toTurnId(event.turnId);
        // This event loads only the thread shell (see eventNeedsHeavyThreadDetail):
        // read the max checkpoint turn count and this turn's checkpoint through the
        // narrow turn-diff context, under the same completed-checkpoint filter as
        // the full detail. A thread that cannot be read any more is skipped, as it
        // was when the full detail came back empty.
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
          // Only provider-diff placeholders are live-updated. A real checkpoint from
          // CheckpointReactor is the terminal turn diff and must stay authoritative.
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
            // Leave assistantMessageId undefined on the placeholder: the real
            // capture performed by CheckpointReactor will resolve the actual
            // assistant MessageId once the message is finalized. Emitting a
            // synthetic id here would leak an incorrect key that can collide
            // across turns and cause the diff card to render on the wrong row.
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

      // Completed items read their buffers without consuming them; the
      // buffers are dropped below only once the activity is durable, so a
      // retried row still carries the buffered detail.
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
      // Bind durable runtime feedback before session recovery clears the turn.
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
        // Acknowledgement also covers suppressed snapshots. Only restore a
        // fingerprint when this activity was actually projected; otherwise a
        // failed survivor with the same payload would be skipped after restart.
        // Task phases and reasoning sections replay through stable receipts.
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

      // Exact-turn delivery modes deliberately survive terminal events for a
      // bounded TTL: providers may send late item/delta events after settlement.
      // Unbound request/turn state is safe to clear when a session ends before
      // the two sides can be matched.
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

  const processDomainEvent = (event: RuntimeIngestionDomainEvent) =>
    Effect.gen(function* () {
      if (event.type === "thread.reverted" || event.type === "thread.conversation-rolled-back") {
        yield* clearActivityUpdateFingerprints(event.payload.threadId);
        yield* clearAssistantDeliveryModeBindingsForThread(event.payload.threadId);
        yield* clearTurnStateForSession(event.payload.threadId);
        yield* settleAssistantDeliveryModes(event.payload.threadId);
        yield* clearOutstandingTurns(event.payload.threadId);
        return;
      }
      const nextAssistantDeliveryMode =
        event.payload.assistantDeliveryMode ?? DEFAULT_ASSISTANT_DELIVERY_MODE;
      const thread = Option.getOrUndefined(
        yield* projectionSnapshotQuery.getThreadShellById(event.payload.threadId),
      );
      // A native steer rides the live turn, so no later turn.started will
      // arrive to match a pending delivery-mode request — bind to the live
      // turn immediately instead.
      const steerProvider = thread?.session?.providerName ?? thread?.modelSelection.provider;
      const isNativeSteer =
        event.payload.dispatchMode === "steer" &&
        steerProvider !== undefined &&
        providerSupportsNativeTurnSteering(
          steerProvider,
          thread?.session?.supportsNativeTurnSteering,
        );
      let deliveryTurnId: TurnId | undefined;
      if (isNativeSteer) {
        let activeTurnId = thread?.session?.activeTurnId ?? undefined;
        if (!activeTurnId) {
          const runtimeSession = (yield* providerService.listSessions()).find(
            (session) => session.threadId === event.payload.threadId,
          );
          activeTurnId = toTurnId(runtimeSession?.activeTurnId);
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

  // Processed journal rows are acknowledged once per drained page rather than
  // once per event: the durable cursor moves in one transaction through every
  // row the worker completed, which removes a commit (and its consumer,
  // open-turn and index page writes) from every streamed token. The cursor is
  // flushed before anything reads or moves it out of band (quarantine,
  // dead-lettering, the page-progress check) and when ingestion stops. A crash
  // between processing and the flush leaves at most one page unacknowledged.
  // In-process retries must flush the completed prefix before reading another
  // page: command receipts deduplicate durable writes, not buffered text or
  // other process-local aggregation state.
  const flushRuntimeCursor = Effect.suspend(() => {
    // A new batch can open while the completed prefix awaits acknowledgement.
    // Its first row must remain available to find its receipt after a restart.
    const throughSequence = readyToAcknowledgeThroughSequence;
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
                // Keep a newer processed prefix if work advanced during the
                // SQL call. A failed/uncertain commit retains this retry fence.
                if (processedThroughSequence === throughSequence) processedThroughSequence = null;
                if (readyToAcknowledgeThroughSequence === throughSequence) {
                  readyToAcknowledgeThroughSequence = null;
                }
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
              processedThroughSequence = Math.max(processedThroughSequence ?? 0, input.sequence);
              prepareRuntimeAcknowledgement();
            }),
          ),
        )
      : input.source === "flush-live-text"
        ? commitPendingLiveAssistantText(input)
        : // Pending streamed text is committed before a conversation-level
          // change (a revert or rollback) settles, so the change applies to the
          // text the reader already saw.
          flushPendingLiveAssistantBatches().pipe(Effect.andThen(processDomainEvent(input.event)));

  // A failed journal row blocks later runtime rows in the same page. Domain
  // inputs still drain, and the durable poll retries from the exact cursor.
  let runtimeJournalPageBlocked = false;

  const quarantineUnreplayableCommand = Effect.fnUntraced(function* (
    input: Extract<RuntimeIngestionInput, { source: "runtime" }>,
    error: OrchestrationCommandIdentityCollisionError | OrchestrationCommandPreviouslyRejectedError,
  ) {
    // A command receipt permanently binds one command id to one fingerprint,
    // and a stored rejection permanently binds one command id to its refusal.
    // Retrying the same runtime row can therefore never make an identity
    // collision or a previously rejected command succeed. This most commonly
    // happens when a crash or upgrade leaves a partially projected event whose
    // remaining command is rebuilt from newer thread state, or when a command
    // was durably rejected by an invariant on first dispatch.
    //
    // The runtime journal has one global cursor, so waiting for the generic
    // poison gate here drops every later event for every provider — including
    // assistant output — for at least a minute. Quarantine this deterministically
    // unreplayable row immediately, exactly as the poison gate eventually would,
    // and keep the accepted event available in the retained diagnostic tail.
    // A failure while flushing the preceding rows must block this page too;
    // otherwise a later successful row could acknowledge past the poison row.
    runtimeJournalPageBlocked = true;
    if (isLiveAssistantAcknowledgementBlocked()) return;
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
            return Effect.logWarning(
              "provider runtime ingestion failed to process event",
              input.source === "flush-live-text"
                ? { source: input.source, cause: Cause.pretty(cause) }
                : {
                    source: input.source,
                    eventId: input.event.eventId,
                    eventType: input.event.type,
                    cause: Cause.pretty(cause),
                  },
            );
          }),
        );

  const worker = yield* makeDrainableWorker(processInputSafely, {
    capacity: PROVIDER_RUNTIME_INGESTION_CAPACITY,
  });
  const runtimeJournalDrainLock = yield* Semaphore.make(1);
  // A timer or explicit flush must not move the cursor between a scan's cursor
  // read and its page read. The scan and its worker already own this permit.
  const flushRuntimeCursorOutsideDrain = runtimeJournalDrainLock.withPermits(1)(flushRuntimeCursor);
  // Registered after the worker so it runs before the worker's own finalizer
  // (LIFO): rows the worker already completed are acknowledged on shutdown.
  yield* Effect.addFinalizer(() =>
    flushRuntimeCursorOutsideDrain.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("provider runtime cursor flush failed during shutdown", {
          cause: Cause.pretty(cause),
        }),
      ),
    ),
  );

  // A deterministically failing row would otherwise pin the single global
  // cursor forever: the drain never advances, the durable poller re-reads the
  // same head row, and projection freezes for every thread and every provider
  // — durably, across restarts. Once the poison gate trips (see the module for
  // why it needs both an attempt and a wall-clock gate), the head row is
  // dead-lettered: skipped with an error log so the journal flows again.
  const poisonGate = makeRuntimeJournalPoisonGate();

  const deadLetterPoisonHeadRow = Effect.gen(function* () {
    // The head may belong to a batch whose text is still awaiting durability.
    if (isLiveAssistantAcknowledgementBlocked()) return false;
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
        // An interrupted drain may have left accepted work in the worker.
        // Finish it before retrying its acknowledgement or reading the cursor.
        yield* worker.drain;
        // A rejected batch id belongs to its first row, not the boundary
        // that tried to flush it. Under the scan lock, rewind the volatile
        // prefix and quarantine only that head. Replay all later deltas.
        for (const key of pendingLiveAssistantBatchKeys) {
          const state = liveAssistantBatchStateByKey.get(key);
          const batch = state?.pending;
          if (!state || !batch?.rejection) continue;
          state.pending = null;
          pendingLiveAssistantBatchKeys.delete(key);
          processedThroughSequence = readyToAcknowledgeThroughSequence;
          yield* quarantineUnreplayableCommand(
            { source: "runtime", sequence: batch.firstSequence, event: batch.firstEvent },
            batch.rejection,
          );
          if (runtimeJournalPageBlocked) return true;
        }
        const replayFence = throughSequenceInclusive ?? (yield* runtimeEvents.getHighWaterSequence);
        let hadBacklog = false;
        while (true) {
          yield* flushRuntimeCursor;
          const durableCursor = yield* runtimeEvents.getConsumerCursor(
            PROVIDER_RUNTIME_INGESTION_CONSUMER,
          );
          // Scanning can proceed past buffered rows while acknowledgement
          // waits for their batch to commit. A restart starts at the durable cursor.
          const cursor = Math.max(durableCursor, processedThroughSequence ?? 0);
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
          // Every row still updates process-local state and durable cursor
          // bookkeeping; only replaceable activity snapshots and superseded
          // turn diffs are suppressed.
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
            // Either the poison threshold was reached and the head row was
            // skipped (loop again from the fresh cursor), or the drain yields
            // to the durable poller, which retries from the exact cursor.
            if (yield* deadLetterPoisonHeadRow) continue;
            return hadBacklog;
          }

          const advancedCursor = yield* runtimeEvents.getConsumerCursor(
            PROVIDER_RUNTIME_INGESTION_CONSUMER,
          );
          if (Math.max(advancedCursor, processedThroughSequence ?? 0) <= cursor) {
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
    // Keep the long-lived loop inside one generator fiber. Recursively chaining
    // a fresh Effect for every tick retains work in Bun's Effect interpreter
    // and grows CPU/RSS over time even though each individual poll is tiny.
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

  // Only live delivery uses the "assistant-delta" tag. Even a rejected
  // receipt identifies a streaming turn. The journal quarantines that head
  // and retries the remaining rows, so buffering them again on restart would
  // restore the rejected text and duplicate the committed tail. Probe only
  // the first delta per message because a batch shares one receipt.
  const deliveryModeProbedMessageKeys = new Set<string>();
  const streamingProvenTurnKeys = new Set<string>();
  const prepareAcceptedRuntimeEventReplay = Effect.fnUntraced(function* (
    event: ProviderRuntimeEvent,
  ) {
    if (
      event.type !== "content.delta" ||
      event.payload.streamKind !== "assistant_text" ||
      event.payload.delta.length === 0 ||
      event.turnId === undefined
    ) {
      return;
    }
    const turnId = toTurnId(event.turnId);
    if (!turnId) return;
    const turnKey = providerTurnKey(event.threadId, turnId);
    const messageId = MessageId.makeUnsafe(
      `assistant:${event.itemId ?? event.turnId ?? event.eventId}`,
    );
    const messageKey = JSON.stringify([turnKey, messageId]);
    if (deliveryModeProbedMessageKeys.has(messageKey)) return;
    deliveryModeProbedMessageKeys.add(messageKey);
    const streamingReceipt = yield* commandReceipts.getByCommandId({
      commandId: providerCommandId(event, "assistant-delta", messageId),
    });
    if (Option.isSome(streamingReceipt)) {
      streamingProvenTurnKeys.add(turnKey);
      yield* bindAssistantDeliveryMode(turnKey, "streaming");
      return;
    }
    if (streamingProvenTurnKeys.has(turnKey)) return;
    yield* bindAssistantDeliveryMode(turnKey, "buffered");
  });

  // This rebuild only restores bounded process-local caches — the durable
  // effects it re-derives are already committed and deduplicated by command
  // receipt. It also runs inside `start`, which is on the server's boot path
  // and dies on failure, so a single unreplayable row (a stored command
  // rejection, a decode failure) must degrade this thread's caches rather than
  // make the backend unbootable: the state is rebuildable, the boot loop is not
  // recoverable without deleting user data.
  const rebuildAcceptedOpenTurnStateForEvent = (event: ProviderRuntimeEvent, sequence: number) =>
    prepareAcceptedRuntimeEventReplay(event).pipe(
      // Accepted tool snapshots restore fingerprints without intermediate
      // dispatches; other activities retain receipt-based replay and repair.
      Effect.andThen(processRuntimeEvent(event, sequence, false, true)),
      Effect.as({ replayed: true } as const),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.succeed({ replayed: false, cause } as const),
      ),
    );

  // Accepted open-turn rows may have updated only bounded process-local
  // aggregation state. Re-run them before new output; stable command receipts
  // deduplicate durable effects while the caches are rebuilt in event order.
  const rebuildAcceptedOpenTurnState = Effect.gen(function* () {
    let sequence = 0;
    deliveryModeProbedMessageKeys.clear();
    streamingProvenTurnKeys.clear();
    // Log only the first failure for each turn, but keep replaying later rows.
    // A command rejection or identity collision is scoped to that event's
    // command ids, while a transient persistence failure may succeed on the
    // next event. Skipping the rest of the turn would also skip buffered text
    // that exists only in these process-local caches until completion.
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
        // Open-turn rows are keyed by (thread, turn), so a replayed event
        // always carries a turn id.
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
    deliveryModeProbedMessageKeys.clear();
    streamingProvenTurnKeys.clear();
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
      // Stop producer fibers without an unbounded final journal scan. Already
      // completed rows flush their cursor; unread durable rows replay on start.
      const streamPersistedEvents = providerService.streamPersistedEvents;
      const persistedRuntimeEvents = selectProviderRuntimeJournalStream({
        streamEvents: providerService.streamEvents,
        ...(streamPersistedEvents === undefined ? {} : { streamPersistedEvents }),
        append: (event) => runtimeEvents.append(event),
      });
      // Live notifications only raise the drain fence and wake one long-lived
      // drain fiber; they never run a drain themselves. The fiber keeps going
      // while newer notifications moved the fence, so events that arrive while
      // a drain is in flight are processed as pages (and acknowledged once per
      // page) instead of one drain and one acknowledgement per notification.
      // Replaceable progress snapshots share a 50 ms wake window. Every other
      // notification flushes the pending prefix immediately, preserving text,
      // approval and terminal boundaries without retaining session-sized maps.
      // The accepted cursor is globally ordered: another thread's immediate
      // text may shorten this window. Page replacement boundaries are per
      // thread, but this wake mechanism is not an independent priority lane.
      let requestedLiveFence = 0;
      let pendingProgressFence = 0;
      const liveDrainWakeups = yield* Queue.sliding<void>(1);
      const progressWakeups = yield* Queue.sliding<void>(1);
      // Closes live-text batches that have waited the delivery window. Woken by
      // each new batch or a failed commit, so an idle server runs no
      // timer; the worker keeps the flush on the same serial lane as the rows
      // it commits, so text can never overtake an event that followed it.
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            const openedThroughMs = yield* Queue.take(liveTextFlushWakeups);
            if (!hasPendingLiveAssistantBatch()) return;
            // A tool boundary can open the next batch while the old timer sleeps.
            // Count that wait toward the new batch's own delivery window.
            const delay = openedThroughMs + LIVE_ASSISTANT_BATCH_WINDOW_MS - performance.now();
            if (delay > 0) yield* Effect.sleep(Duration.millis(Math.ceil(delay)));
            if (!hasPendingLiveAssistantBatch()) return;
            const admitted = yield* worker.enqueue({ source: "flush-live-text", openedThroughMs });
            if (admitted) {
              yield* worker.drain;
              yield* flushRuntimeCursorOutsideDrain.pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning("provider runtime cursor flush failed", {
                        cause: Cause.pretty(cause),
                      }),
                ),
              );
            }
          }),
        ),
      );
      // A graceful stop commits pending streamed text before the worker stops.
      // A failed commit leaves its rows unacknowledged for the next start.
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const admitted = yield* worker.enqueue({ source: "flush-live-text" });
          if (admitted) yield* worker.drain;
          yield* flushRuntimeCursorOutsideDrain;
          if (hasPendingLiveAssistantBatch()) {
            yield* Effect.logError(
              "provider runtime streamed text remained uncommitted at shutdown",
              { batches: describePendingLiveAssistantBatches() },
            );
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("provider runtime streamed text flush failed during shutdown", {
              cause: Cause.pretty(cause),
            }),
          ),
        ),
      );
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
              // A blocked page yields to the safety poller instead of spinning.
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
            event.type !== "thread.conversation-rolled-back"
          ) {
            return Effect.void;
          }
          return Deferred.await(startupRuntimeReplayComplete).pipe(
            Effect.andThen(worker.enqueue({ source: "domain", event })),
          );
        }),
      );
      // A previous startup reconciliation can leave a durable turn terminal
      // while the runtime replay ledger still calls it open. Replaying that
      // stale row can reuse a command id with a payload derived from the newer
      // terminal projection, so remove settled rows before rebuilding
      // process-local state.
      yield* runtimeEvents.pruneSettledOpenTurns;
      yield* rebuildAcceptedOpenTurnState;
      recoveryFence = yield* runtimeEvents.getHighWaterSequence;
      yield* drainRuntimeJournalThrough(recoveryFence);
      yield* Deferred.succeed(startupRuntimeReplayComplete, undefined);
      yield* Effect.forkScoped(pollRuntimeJournalSafely);
    }),
  ).pipe(Effect.orDie);

  const drainThroughCurrentHighWater = Effect.gen(function* () {
    const replayFence = yield* runtimeEvents.getHighWaterSequence;
    yield* drainRuntimeJournalThrough(replayFence);
    yield* worker.drain;
    // A drain means "the ingested text is committed": drop the delivery
    // window and close every batch that is still open.
    const flushed = yield* worker.enqueue({ source: "flush-live-text" });
    if (flushed) yield* worker.drain;
    // A later batch may already be open. Only work through the captured
    // fence must be durable for this drain to succeed.
    yield* flushRuntimeCursorOutsideDrain;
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
