// FILE: projectionRowDecoders.ts
// Purpose: Zero-allocation fast-path SQLite row decoders for hot projection snapshot queries.
// Layer: Server orchestration persistence query optimization
// Exports: tryDecodeProjectionThreadShellRowFast, tryDecodeProjectionThreadRowFast,
//          tryDecodeThreadActivityRowFast, tryDecodeThreadLatestReplyRowFast, decodeRowsWithSchemaFallback
// Depends on: @synara/contracts, effect, pullRequestLinksColumn

import {
  OrchestrationThreadActivity,
  OrchestrationThreadPullRequest,
  PendingClaudeCacheReview,
  THREAD_GOAL_MAX_CHARS,
  THREAD_NOTES_MAX_CHARS,
  ThreadGoalAchievements,
  ThreadHandoff,
  ThreadPinnedMessages,
  ThreadSidechatContext,
  UsageLimitRecovery,
  UsageLimitRecoverySource,
  type MessageId,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadCreationSource,
  type ThreadEnvironmentMode,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";
import { Effect, Schema } from "effect";
import { PullRequestLinksJsonColumn } from "../../persistence/pullRequestLinksColumn.ts";

const RUNTIME_MODES = new Set<string>(["approval-required", "auto", "full-access"]);
const INTERACTION_MODES = new Set<string>(["default", "plan", "debug"]);
const ENV_MODES = new Set<string>(["local", "worktree"]);
const CREATION_SOURCES = new Set<string>([
  "synara_mcp",
  "external_mcp",
  "provider_native",
  "automation_run",
]);

const decodeUsageLimitRecoveryJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(UsageLimitRecovery),
);
const decodeUsageLimitRecoverySourceJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(UsageLimitRecoverySource),
);
const decodeThreadHandoffJson = Schema.decodeUnknownSync(Schema.fromJsonString(ThreadHandoff));
const decodePendingClaudeCacheReviewJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(PendingClaudeCacheReview),
);
const decodeLastKnownPrJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationThreadPullRequest),
);
const decodePullRequestsJson = Schema.decodeUnknownSync(PullRequestLinksJsonColumn);
const decodeSidechatContextJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(ThreadSidechatContext),
);
const decodePinnedMessagesJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(ThreadPinnedMessages),
);
const decodeGoalAchievementsJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(ThreadGoalAchievements),
);

// Sentinel distinct from `null` so nullable fields can return `null` without ambiguity.
export const FAST_DECODE_FALLBACK = Symbol("FAST_DECODE_FALLBACK");
type FastResult<T> = T | typeof FAST_DECODE_FALLBACK;

function asTrimmedNonEmpty(value: unknown): FastResult<string> {
  if (typeof value !== "string") return FAST_DECODE_FALLBACK;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : FAST_DECODE_FALLBACK;
}

function asNullableTrimmedNonEmpty(value: unknown): FastResult<string | null> {
  if (value === null || value === undefined) return null;
  return asTrimmedNonEmpty(value);
}

function asNullableIsoDateTime(value: unknown): FastResult<string | null> {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : FAST_DECODE_FALLBACK;
}

function asNonNegativeInt(value: unknown): FastResult<number> {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : FAST_DECODE_FALLBACK;
}

function asNullableNonNegativeInt(value: unknown): FastResult<number | null> {
  if (value === null || value === undefined) return null;
  return asNonNegativeInt(value);
}

function asFiniteNumber(value: unknown): FastResult<number> {
  return typeof value === "number" && !Number.isNaN(value) ? value : FAST_DECODE_FALLBACK;
}

function asNullableJson<T>(value: unknown, decode: (input: unknown) => T): FastResult<T | null> {
  if (value === null || value === undefined) return null;
  try {
    return decode(value);
  } catch {
    return FAST_DECODE_FALLBACK;
  }
}

function asPullRequestsJson(
  value: unknown,
): FastResult<typeof PullRequestLinksJsonColumn.Type | undefined> {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value === "[]") return [];
  try {
    return decodePullRequestsJson(value);
  } catch {
    return FAST_DECODE_FALLBACK;
  }
}

// ─── Thread row fast decoders ─────────────────────────────────

// Decodes the shared shell columns of a projection_threads row without invoking
// Effect Schema's AST interpreter on the ~40 mostly-null scalar columns. Returns
// FAST_DECODE_FALLBACK on any anomaly so the caller delegates to the full Schema.
export function tryDecodeProjectionThreadShellRowFast(
  raw: unknown,
): FastResult<Record<string, unknown>> {
  if (raw === null || typeof raw !== "object") return FAST_DECODE_FALLBACK;
  const row = raw as Record<string, unknown>;

  const threadId = asTrimmedNonEmpty(row.threadId);
  const projectId = asTrimmedNonEmpty(row.projectId);
  const title = asTrimmedNonEmpty(row.title);
  if (
    threadId === FAST_DECODE_FALLBACK ||
    projectId === FAST_DECODE_FALLBACK ||
    title === FAST_DECODE_FALLBACK
  ) {
    return FAST_DECODE_FALLBACK;
  }

  const modelSelection = row.modelSelection;
  if (typeof modelSelection !== "string") return FAST_DECODE_FALLBACK;

  const runtimeMode = row.runtimeMode;
  const interactionMode = row.interactionMode;
  const envMode = row.envMode;
  if (
    typeof runtimeMode !== "string" ||
    !RUNTIME_MODES.has(runtimeMode) ||
    typeof interactionMode !== "string" ||
    !INTERACTION_MODES.has(interactionMode) ||
    typeof envMode !== "string" ||
    !ENV_MODES.has(envMode)
  ) {
    return FAST_DECODE_FALLBACK;
  }

  const branch = asNullableTrimmedNonEmpty(row.branch);
  const worktreePath = asNullableTrimmedNonEmpty(row.worktreePath);
  const workingDirectory = asNullableTrimmedNonEmpty(row.workingDirectory);
  const associatedWorktreePath = asNullableTrimmedNonEmpty(row.associatedWorktreePath);
  const associatedWorktreeBranch = asNullableTrimmedNonEmpty(row.associatedWorktreeBranch);
  const associatedWorktreeRef = asNullableTrimmedNonEmpty(row.associatedWorktreeRef);
  const createBranchFlowCompleted = asFiniteNumber(row.createBranchFlowCompleted);
  const isPinned = asFiniteNumber(row.isPinned);
  const isProjectImport = asFiniteNumber(row.isProjectImport);
  if (
    branch === FAST_DECODE_FALLBACK ||
    worktreePath === FAST_DECODE_FALLBACK ||
    workingDirectory === FAST_DECODE_FALLBACK ||
    associatedWorktreePath === FAST_DECODE_FALLBACK ||
    associatedWorktreeBranch === FAST_DECODE_FALLBACK ||
    associatedWorktreeRef === FAST_DECODE_FALLBACK ||
    createBranchFlowCompleted === FAST_DECODE_FALLBACK ||
    isPinned === FAST_DECODE_FALLBACK ||
    isProjectImport === FAST_DECODE_FALLBACK
  ) {
    return FAST_DECODE_FALLBACK;
  }

  const parentThreadId = asNullableTrimmedNonEmpty(row.parentThreadId);
  const rawCreationSource = row.creationSource;
  const creationSource =
    rawCreationSource === null || rawCreationSource === undefined
      ? null
      : typeof rawCreationSource === "string" && CREATION_SOURCES.has(rawCreationSource)
        ? (rawCreationSource as ThreadCreationSource)
        : FAST_DECODE_FALLBACK;
  const sourceThreadId = asNullableTrimmedNonEmpty(row.sourceThreadId);
  const sourceTurnId = asNullableTrimmedNonEmpty(row.sourceTurnId);
  const gatewayOperationId = asNullableTrimmedNonEmpty(row.gatewayOperationId);
  const gatewayOperationIndex = asNullableNonNegativeInt(row.gatewayOperationIndex);
  const subagentAgentId = asNullableTrimmedNonEmpty(row.subagentAgentId);
  const subagentNickname = asNullableTrimmedNonEmpty(row.subagentNickname);
  const subagentRole = asNullableTrimmedNonEmpty(row.subagentRole);
  const forkSourceThreadId = asNullableTrimmedNonEmpty(row.forkSourceThreadId);
  const forkSourceMessageId = asNullableTrimmedNonEmpty(row.forkSourceMessageId);
  const sidechatSourceThreadId = asNullableTrimmedNonEmpty(row.sidechatSourceThreadId);
  if (
    parentThreadId === FAST_DECODE_FALLBACK ||
    creationSource === FAST_DECODE_FALLBACK ||
    sourceThreadId === FAST_DECODE_FALLBACK ||
    sourceTurnId === FAST_DECODE_FALLBACK ||
    gatewayOperationId === FAST_DECODE_FALLBACK ||
    gatewayOperationIndex === FAST_DECODE_FALLBACK ||
    subagentAgentId === FAST_DECODE_FALLBACK ||
    subagentNickname === FAST_DECODE_FALLBACK ||
    subagentRole === FAST_DECODE_FALLBACK ||
    forkSourceThreadId === FAST_DECODE_FALLBACK ||
    forkSourceMessageId === FAST_DECODE_FALLBACK ||
    sidechatSourceThreadId === FAST_DECODE_FALLBACK
  ) {
    return FAST_DECODE_FALLBACK;
  }

  const latestTurnId = asNullableTrimmedNonEmpty(row.latestTurnId);
  const rawGoal = row.goal;
  const goal =
    rawGoal === null
      ? null
      : typeof rawGoal === "string" && rawGoal.length <= THREAD_GOAL_MAX_CHARS
        ? rawGoal
        : FAST_DECODE_FALLBACK;
  const goalStartedAt = asNullableIsoDateTime(row.goalStartedAt);
  const goalPausedAt = asNullableIsoDateTime(row.goalPausedAt);
  const sidechatLastActivityAt = asNullableIsoDateTime(row.sidechatLastActivityAt);
  const sidechatExpiredAt = asNullableIsoDateTime(row.sidechatExpiredAt);
  const latestUserMessageAt = asNullableIsoDateTime(row.latestUserMessageAt);
  const latestHumanMessageAt = asNullableIsoDateTime(row.latestHumanMessageAt);
  const pendingApprovalCount = asNonNegativeInt(row.pendingApprovalCount);
  const pendingUserInputCount = asNonNegativeInt(row.pendingUserInputCount);
  const hasActionableProposedPlan = asNonNegativeInt(row.hasActionableProposedPlan);
  const createdAt = row.createdAt;
  const updatedAt = row.updatedAt;
  const archivedAt = asNullableIsoDateTime(row.archivedAt);
  const settledAt = asNullableIsoDateTime(row.settledAt);
  const usageLimitRecoveryCancelledAt = asNullableIsoDateTime(row.usageLimitRecoveryCancelledAt);
  const usageLimitRecoveryCancelledTurnId = asNullableTrimmedNonEmpty(
    row.usageLimitRecoveryCancelledTurnId,
  );
  const usageLimitRecoveryLastResetAt = asNullableIsoDateTime(row.usageLimitRecoveryLastResetAt);
  const snoozedUntil = asNullableIsoDateTime(row.snoozedUntil);
  const snoozeReminderAt = asNullableIsoDateTime(row.snoozeReminderAt);
  const deletedAt = asNullableIsoDateTime(row.deletedAt);
  if (
    latestTurnId === FAST_DECODE_FALLBACK ||
    goal === FAST_DECODE_FALLBACK ||
    goalStartedAt === FAST_DECODE_FALLBACK ||
    goalPausedAt === FAST_DECODE_FALLBACK ||
    sidechatLastActivityAt === FAST_DECODE_FALLBACK ||
    sidechatExpiredAt === FAST_DECODE_FALLBACK ||
    latestUserMessageAt === FAST_DECODE_FALLBACK ||
    latestHumanMessageAt === FAST_DECODE_FALLBACK ||
    pendingApprovalCount === FAST_DECODE_FALLBACK ||
    pendingUserInputCount === FAST_DECODE_FALLBACK ||
    hasActionableProposedPlan === FAST_DECODE_FALLBACK ||
    typeof createdAt !== "string" ||
    typeof updatedAt !== "string" ||
    archivedAt === FAST_DECODE_FALLBACK ||
    settledAt === FAST_DECODE_FALLBACK ||
    usageLimitRecoveryCancelledAt === FAST_DECODE_FALLBACK ||
    usageLimitRecoveryCancelledTurnId === FAST_DECODE_FALLBACK ||
    usageLimitRecoveryLastResetAt === FAST_DECODE_FALLBACK ||
    snoozedUntil === FAST_DECODE_FALLBACK ||
    snoozeReminderAt === FAST_DECODE_FALLBACK ||
    deletedAt === FAST_DECODE_FALLBACK
  ) {
    return FAST_DECODE_FALLBACK;
  }

  const sidechatContext = asNullableJson(row.sidechatContext, decodeSidechatContextJson);
  const lastKnownPr = asNullableJson(row.lastKnownPr, decodeLastKnownPrJson);
  const pullRequests = asPullRequestsJson(row.pullRequests);
  const handoff = asNullableJson(row.handoff, decodeThreadHandoffJson);
  const claudeCacheReview = asNullableJson(
    row.claudeCacheReview,
    decodePendingClaudeCacheReviewJson,
  );
  const usageLimitRecovery = asNullableJson(row.usageLimitRecovery, decodeUsageLimitRecoveryJson);
  const usageLimitRecoverySource = asNullableJson(
    row.usageLimitRecoverySource,
    decodeUsageLimitRecoverySourceJson,
  );
  if (
    sidechatContext === FAST_DECODE_FALLBACK ||
    lastKnownPr === FAST_DECODE_FALLBACK ||
    pullRequests === FAST_DECODE_FALLBACK ||
    handoff === FAST_DECODE_FALLBACK ||
    claudeCacheReview === FAST_DECODE_FALLBACK ||
    usageLimitRecovery === FAST_DECODE_FALLBACK ||
    usageLimitRecoverySource === FAST_DECODE_FALLBACK
  ) {
    return FAST_DECODE_FALLBACK;
  }

  return {
    threadId: threadId as ThreadId,
    projectId: projectId as ProjectId,
    title,
    modelSelection,
    runtimeMode: runtimeMode as RuntimeMode,
    interactionMode: interactionMode as ProviderInteractionMode,
    envMode: envMode as ThreadEnvironmentMode,
    branch,
    worktreePath,
    workingDirectory,
    associatedWorktreePath,
    associatedWorktreeBranch,
    associatedWorktreeRef,
    createBranchFlowCompleted,
    isPinned,
    isProjectImport,
    parentThreadId: parentThreadId as ThreadId | null,
    creationSource,
    sourceThreadId: sourceThreadId as ThreadId | null,
    sourceTurnId: sourceTurnId as TurnId | null,
    gatewayOperationId,
    gatewayOperationIndex,
    subagentAgentId,
    subagentNickname,
    subagentRole,
    forkSourceThreadId: forkSourceThreadId as ThreadId | null,
    forkSourceMessageId: forkSourceMessageId as MessageId | null,
    sidechatSourceThreadId: sidechatSourceThreadId as ThreadId | null,
    sidechatContext,
    sidechatLastActivityAt,
    sidechatExpiredAt,
    lastKnownPr,
    ...(pullRequests === undefined ? {} : { pullRequests }),
    latestTurnId: latestTurnId as TurnId | null,
    handoff,
    claudeCacheReview,
    goal,
    goalStartedAt,
    goalPausedAt,
    latestUserMessageAt,
    latestHumanMessageAt,
    pendingApprovalCount,
    pendingUserInputCount,
    hasActionableProposedPlan,
    createdAt,
    updatedAt,
    archivedAt,
    settledAt,
    usageLimitRecoverySource,
    usageLimitRecovery,
    usageLimitRecoveryCancelledAt,
    usageLimitRecoveryCancelledTurnId: usageLimitRecoveryCancelledTurnId as TurnId | null,
    usageLimitRecoveryLastResetAt,
    snoozedUntil,
    snoozeReminderAt,
    deletedAt,
  };
}

// Full thread row fast decoder: extends shell decoding with notes, pinnedMessages, and goalAchievements.
export function tryDecodeProjectionThreadRowFast(
  raw: unknown,
): FastResult<Record<string, unknown>> {
  const base = tryDecodeProjectionThreadShellRowFast(raw);
  if (base === FAST_DECODE_FALLBACK) return FAST_DECODE_FALLBACK;
  const row = raw as Record<string, unknown>;

  const rawNotes = row.notes;
  const notes =
    rawNotes === null
      ? null
      : typeof rawNotes === "string" && rawNotes.length <= THREAD_NOTES_MAX_CHARS
        ? rawNotes
        : FAST_DECODE_FALLBACK;
  const pinnedMessages = asNullableJson(row.pinnedMessages, decodePinnedMessagesJson);
  const goalAchievements = asNullableJson(row.goalAchievements, decodeGoalAchievementsJson);
  if (
    notes === FAST_DECODE_FALLBACK ||
    pinnedMessages === FAST_DECODE_FALLBACK ||
    goalAchievements === FAST_DECODE_FALLBACK
  ) {
    return FAST_DECODE_FALLBACK;
  }

  base.notes = notes;
  base.pinnedMessages = pinnedMessages;
  base.goalAchievements = goalAchievements;
  return base;
}

const isActivityTone = Schema.is(OrchestrationThreadActivity.fields.tone);
const isActivityPayload = Schema.is(OrchestrationThreadActivity.fields.payload);

// The thread-detail query returns up to thousands of these rows per open.
// Use the same contract checks for tone and JSON as the activity schema.
export function tryDecodeThreadActivityRowFast(raw: unknown) {
  if (raw === null || typeof raw !== "object") return FAST_DECODE_FALLBACK;
  const row = raw as Record<string, unknown>;
  const activityId = asTrimmedNonEmpty(row.activityId);
  const threadId = asTrimmedNonEmpty(row.threadId);
  const turnId = asNullableTrimmedNonEmpty(row.turnId);
  const kind = asTrimmedNonEmpty(row.kind);
  const summary = asTrimmedNonEmpty(row.summary);
  const sequence = asNullableNonNegativeInt(row.sequence);
  if (
    activityId === FAST_DECODE_FALLBACK ||
    threadId === FAST_DECODE_FALLBACK ||
    turnId === FAST_DECODE_FALLBACK ||
    row.turnId === undefined ||
    kind === FAST_DECODE_FALLBACK ||
    summary === FAST_DECODE_FALLBACK ||
    sequence === FAST_DECODE_FALLBACK ||
    row.sequence === undefined ||
    !Number.isSafeInteger(sequence ?? 0) ||
    typeof row.createdAt !== "string" ||
    (row.sequenceSource !== null && row.sequenceSource !== "orchestration") ||
    typeof row.payload !== "string" ||
    !isActivityTone(row.tone)
  ) {
    return FAST_DECODE_FALLBACK;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    return FAST_DECODE_FALLBACK;
  }
  if (!isActivityPayload(payload)) return FAST_DECODE_FALLBACK;
  return {
    activityId,
    threadId,
    turnId,
    tone: row.tone,
    kind,
    summary,
    payload,
    sequence,
    sequenceSource: row.sequenceSource,
    createdAt: row.createdAt,
  };
}

export function tryDecodeThreadLatestReplyRowFast(raw: unknown): FastResult<{
  readonly threadId: ThreadId;
  readonly text: string;
  readonly textTruncated: number;
  readonly encodedText: string | null;
  readonly encodedTextTruncated: number;
}> {
  if (raw === null || typeof raw !== "object") return FAST_DECODE_FALLBACK;
  const row = raw as Record<string, unknown>;
  const threadId = asTrimmedNonEmpty(row.threadId);
  const textTruncated = asFiniteNumber(row.textTruncated);
  const encodedTextTruncated = asFiniteNumber(row.encodedTextTruncated);
  if (
    threadId === FAST_DECODE_FALLBACK ||
    typeof row.text !== "string" ||
    textTruncated === FAST_DECODE_FALLBACK ||
    (row.encodedText !== null && typeof row.encodedText !== "string") ||
    encodedTextTruncated === FAST_DECODE_FALLBACK
  ) {
    return FAST_DECODE_FALLBACK;
  }
  return {
    threadId: threadId as ThreadId,
    text: row.text,
    textTruncated,
    encodedText: row.encodedText,
    encodedTextTruncated,
  };
}

// ─── Batch decoder with exact Schema error fallback ───────────

// Decodes a SQLite result set using the fast path, falling back to Effect Schema
// only for individual rows that fail fast validation so error messages stay identical.
export function decodeRowsWithSchemaFallback<A>(
  rawRows: ReadonlyArray<unknown>,
  tryFast: (raw: unknown) => FastResult<unknown>,
  fallbackSchema: Schema.Decoder<A, never>,
): Effect.Effect<ReadonlyArray<A>, Schema.SchemaError> {
  const results = new Array<A>(rawRows.length);
  let fallbackIndices: number[] | null = null;
  for (let i = 0; i < rawRows.length; i += 1) {
    const decoded = tryFast(rawRows[i]);
    if (decoded === FAST_DECODE_FALLBACK) {
      fallbackIndices ??= [];
      fallbackIndices.push(i);
    } else {
      results[i] = decoded as A;
    }
  }
  if (!fallbackIndices) {
    return Effect.succeed(results);
  }
  const decodeOne = Schema.decodeUnknownEffect(fallbackSchema);
  return Effect.forEach(fallbackIndices, (index) =>
    decodeOne(rawRows[index]).pipe(
      Effect.tap((value) =>
        Effect.sync(() => {
          results[index] = value;
        }),
      ),
    ),
  ).pipe(Effect.as(results));
}
