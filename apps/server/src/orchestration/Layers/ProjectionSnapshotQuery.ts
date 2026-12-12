import {
  selectMessageTextChunks,
  selectSegmentEndedAt,
  joinMessageTextChunks,
} from "../../persistence/messageTextChunks.ts";
import {
  CheckpointRef,
  EventId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  OrchestrationPendingInteraction,
  OrchestrationCheckpointFile,
  OrchestrationProjectShell,
  OrchestrationSpaceShell,
  OrchestrationProposedPlanId,
  OrchestrationReadModel,
  OrchestrationShellSnapshot,
  OrchestrationThreadDetailSnapshot,
  OrchestrationThreadPullRequest,
  PendingClaudeCacheReview,
  REMOTE_THREAD_HANDOFF_MAX_BYTES,
  REMOTE_THREAD_HANDOFF_MAX_MESSAGES,
  ThreadPinnedMessages,
  ThreadSidechatContext,
  ThreadGoalAchievements,
  ProjectScript,
  ProjectAdditionalFolders,
  ProjectId,
  ProjectKind,
  SpaceId,
  STUDIO_OUTPUTS_ACTIVITY_KIND,
  ThreadId,
  ThreadEnvironmentMode,
  TrimmedNonEmptyString,
  TurnId,
  type OrchestrationCheckpointSummary,
  type OrchestrationLatestTurn,
  type OrchestrationMessage,
  type OrchestrationProposedPlan,
  type OrchestrationProject,
  type OrchestrationSession,
  OrchestrationThread,
  type OrchestrationThreadShell,
  OrchestrationThreadActivity,
  ThreadHandoff,
  UsageLimitRecovery,
  UsageLimitRecoverySource,
  ModelSelection,
  ParallelRunAttempt,
  type ServerSettings,
} from "@synara/contracts";
import { Effect, Layer, Option, Ref, Schema, Struct } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { SqlError } from "effect/unstable/sql/SqlError";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";

import {
  isPersistenceError,
  ProjectionStateIncompleteError,
  toPersistenceDecodeError,
  toPersistenceSqlOrDecodeError,
  toPersistenceSqlError,
  type ProjectionRepositoryError,
} from "../../persistence/Errors.ts";
import { normalizePersistedModelSelection } from "../../persistence/modelSelectionCompatibility.ts";
import {
  PullRequestLinksJsonColumn,
  resolveStoredPullRequestLinks,
} from "../../persistence/pullRequestLinksColumn.ts";
import { deriveThreadSummaryMetadata } from "@synara/shared/threadSummary";
import {
  BACKGROUND_TASKS_CHANGED_NATIVE_EVENT_TYPE,
  canSessionFinishBackgroundTasks,
  foldOutstandingBackgroundTaskIds,
} from "@synara/shared/backgroundTasks";
import { ProjectionCheckpoint } from "../../persistence/Services/ProjectionCheckpoints.ts";
import { ProjectionProject } from "../../persistence/Services/ProjectionProjects.ts";
import { ProjectionSpace } from "../../persistence/Services/ProjectionSpaces.ts";
import { ProjectionState } from "../../persistence/Services/ProjectionState.ts";
import { ProjectionThreadActivity } from "../../persistence/Services/ProjectionThreadActivities.ts";
import {
  ProjectionThreadMessageDbRowSchema,
  orchestrationMessageFromProjectionRow,
  type ProjectionThreadMessageDbRow,
} from "../../persistence/projectionThreadMessageRow.ts";
import { ProjectionThreadProposedPlan } from "../../persistence/Services/ProjectionThreadProposedPlans.ts";
import {
  ProjectionThreadMessageSegmentDbRow,
  type ProjectionThreadMessageTextSegment,
} from "../../persistence/Services/ProjectionThreadMessages.ts";
import { ProjectionThreadSession } from "../../persistence/Services/ProjectionThreadSessions.ts";
import { ProjectionThread } from "../../persistence/Services/ProjectionThreads.ts";
import { ORCHESTRATION_PROJECTOR_NAMES } from "./ProjectionPipeline.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { threadHasInFlightTurn } from "../commandInvariants.ts";
import { hasMachineLocalPromptContext } from "../handoff.ts";
import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import {
  formatThreadLatestReplyPreview,
  THREAD_LATEST_REPLY_PREVIEW_ENCODED_SOURCE_LENGTH,
  THREAD_LATEST_REPLY_PREVIEW_SOURCE_LENGTH,
} from "../threadLatestReplyPreview.ts";
import {
  decodeRowsWithSchemaFallback,
  tryDecodeProjectionThreadRowFast,
  tryDecodeProjectionThreadShellRowFast,
  tryDecodeThreadLatestReplyRowFast,
} from "./projectionRowDecoders.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionFullThreadDiffContext,
  type ProjectionGeneratedImageActivityRecord,
  type ProjectionManagedWorktreeThread,
  type ProjectionSnapshotCounts,
  type ProjectionSnapshotSequence,
  type ProjectionTaskLifecycleActivity,
  type ProjectionThreadCheckpointContext,
  type ProjectionThreadShellReadOptions,
  type ProjectionThreadTurnDiffContext,
  type ProjectionSnapshotQueryShape,
  type OrchestrationThreadMentionContext,
  type OrchestrationThreadWithoutActivities,
} from "../Services/ProjectionSnapshotQuery.ts";

const decodeReadModel = Schema.decodeUnknownEffect(OrchestrationReadModel);
const decodeModelSelection = Schema.decodeUnknownEffect(ModelSelection);
const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeModelSelectionSync = Schema.decodeUnknownSync(ModelSelection);
// Keep raw JSON text at the SQL row boundary so batch decoders can deduplicate
// JSON.parse + ModelSelection union decoding across threads sharing a model.
const ModelSelectionJsonRaw = Schema.String;
const MAX_THREAD_MESSAGES = 2_000;
// Bulk read-model snapshot: stays aligned with the in-memory projector window
// (`orchestration/projector.ts`), which trims every live thread to the same cap.
const MAX_SNAPSHOT_THREAD_ACTIVITIES = 500;
// A single opened thread keeps a much deeper window: providers emit hundreds of
// activity rows per turn, so a 500-row tail dropped the previous turns' work log.
const MAX_THREAD_DETAIL_ACTIVITIES = 2_000;
const MAX_THREAD_FILE_CHANGE_ACTIVITIES = 2_000;
const MAX_TURN_GENERATED_IMAGE_ACTIVITY_RECORDS = 64;
const EMPTY_LATEST_REPLY_PREVIEWS: ReadonlyMap<string, string> = new Map();
// Enforce contract-level TrimmedNonEmptyString constraints once at the SQL row
// boundary so snapshot builders do not re-validate every project/thread/session twice.
const NullableTrimmedNonEmptyString = Schema.NullOr(TrimmedNonEmptyString);
const OptionalNullableTrimmedNonEmptyString = Schema.optional(NullableTrimmedNonEmptyString).pipe(
  Schema.withDecodingDefault(() => null),
);
const ProjectionProjectDbRowSchema = ProjectionProject.mapFields(
  Struct.assign({
    title: TrimmedNonEmptyString,
    workspaceRoot: TrimmedNonEmptyString,
    defaultModelSelection: Schema.NullOr(ModelSelectionJsonRaw),
    scripts: Schema.fromJsonString(Schema.Array(ProjectScript)),
    additionalFolders: Schema.fromJsonString(ProjectAdditionalFolders),
    isPinned: Schema.Number,
  }),
);
const ProjectionThreadProposedPlanDbRowSchema = ProjectionThreadProposedPlan;
const ProjectionThreadDbRowSchema = ProjectionThread.mapFields(
  Struct.assign({
    title: TrimmedNonEmptyString,
    branch: NullableTrimmedNonEmptyString,
    worktreePath: NullableTrimmedNonEmptyString,
    workingDirectory: OptionalNullableTrimmedNonEmptyString,
    associatedWorktreePath: OptionalNullableTrimmedNonEmptyString,
    associatedWorktreeBranch: OptionalNullableTrimmedNonEmptyString,
    associatedWorktreeRef: OptionalNullableTrimmedNonEmptyString,
    gatewayOperationId: OptionalNullableTrimmedNonEmptyString,
    subagentAgentId: OptionalNullableTrimmedNonEmptyString,
    subagentNickname: OptionalNullableTrimmedNonEmptyString,
    subagentRole: OptionalNullableTrimmedNonEmptyString,
    isProjectImport: Schema.Number,
    createBranchFlowCompleted: Schema.Number,
    isPinned: Schema.Number,
    usageLimitRecovery: Schema.optional(Schema.NullOr(Schema.fromJsonString(UsageLimitRecovery))),
    usageLimitRecoverySource: Schema.optional(
      Schema.NullOr(Schema.fromJsonString(UsageLimitRecoverySource)),
    ),
    handoff: Schema.NullOr(Schema.fromJsonString(ThreadHandoff)),
    claudeCacheReview: Schema.optional(
      Schema.NullOr(Schema.fromJsonString(PendingClaudeCacheReview)),
    ),
    parallelRun: Schema.optional(Schema.NullOr(Schema.fromJsonString(ParallelRunAttempt))),
    lastKnownPr: Schema.NullOr(Schema.fromJsonString(OrchestrationThreadPullRequest)),
    pullRequests: Schema.optional(PullRequestLinksJsonColumn),
    sidechatContext: Schema.optional(Schema.NullOr(Schema.fromJsonString(ThreadSidechatContext))),
    pinnedMessages: Schema.NullOr(Schema.fromJsonString(ThreadPinnedMessages)),
    goalAchievements: Schema.optional(
      Schema.NullOr(Schema.fromJsonString(ThreadGoalAchievements)),
    ).pipe(Schema.withDecodingDefault(() => null)),
    modelSelection: ModelSelectionJsonRaw,
  }),
);
const {
  pinnedMessages: _projectionThreadPinnedMessagesField,
  notes: _projectionThreadNotesField,
  goalAchievements: _projectionThreadGoalAchievementsField,
  ...ProjectionThreadShellFields
} = ProjectionThread.fields;
const ProjectionThreadShellDbRowSchema = Schema.Struct(ProjectionThreadShellFields).mapFields(
  Struct.assign({
    title: TrimmedNonEmptyString,
    branch: NullableTrimmedNonEmptyString,
    worktreePath: NullableTrimmedNonEmptyString,
    workingDirectory: OptionalNullableTrimmedNonEmptyString,
    associatedWorktreePath: OptionalNullableTrimmedNonEmptyString,
    associatedWorktreeBranch: OptionalNullableTrimmedNonEmptyString,
    associatedWorktreeRef: OptionalNullableTrimmedNonEmptyString,
    gatewayOperationId: OptionalNullableTrimmedNonEmptyString,
    subagentAgentId: OptionalNullableTrimmedNonEmptyString,
    subagentNickname: OptionalNullableTrimmedNonEmptyString,
    subagentRole: OptionalNullableTrimmedNonEmptyString,
    isProjectImport: Schema.Number,
    createBranchFlowCompleted: Schema.Number,
    isPinned: Schema.Number,
    usageLimitRecovery: Schema.optional(Schema.NullOr(Schema.fromJsonString(UsageLimitRecovery))),
    usageLimitRecoverySource: Schema.optional(
      Schema.NullOr(Schema.fromJsonString(UsageLimitRecoverySource)),
    ),
    handoff: Schema.NullOr(Schema.fromJsonString(ThreadHandoff)),
    claudeCacheReview: Schema.optional(
      Schema.NullOr(Schema.fromJsonString(PendingClaudeCacheReview)),
    ),
    parallelRun: Schema.optional(Schema.NullOr(Schema.fromJsonString(ParallelRunAttempt))),
    lastKnownPr: Schema.NullOr(Schema.fromJsonString(OrchestrationThreadPullRequest)),
    pullRequests: Schema.optional(PullRequestLinksJsonColumn),
    sidechatContext: Schema.optional(Schema.NullOr(Schema.fromJsonString(ThreadSidechatContext))),
    modelSelection: ModelSelectionJsonRaw,
  }),
);
const ProjectionActiveSnoozedThreadRowSchema = Schema.Struct({
  threadId: ThreadId,
  snoozedUntil: IsoDateTime,
});
const ProjectionActiveUsageLimitRecoveryThreadRowSchema = Schema.Struct({
  threadId: ThreadId,
  usageLimitRecovery: Schema.fromJsonString(UsageLimitRecovery),
});
/**
 * Narrow projection row for managed-worktree retention. Deliberately keeps
 * soft-deleted threads visible: retention-deleted threads still own on-disk
 * worktrees that must be snapshotted and reclaimed. Fields are picked from
 * `ProjectionThread` so decoding stays identical to the full thread reader.
 */
const ProjectionManagedWorktreeThreadRowSchema = Schema.Struct({
  threadId: ProjectionThread.fields.threadId,
  projectId: ProjectionThread.fields.projectId,
  archivedAt: ProjectionThread.fields.archivedAt,
  deletedAt: ProjectionThread.fields.deletedAt,
  envMode: ProjectionThread.fields.envMode,
  worktreePath: ProjectionThread.fields.worktreePath,
  associatedWorktreePath: ProjectionThread.fields.associatedWorktreePath,
  retainOnArchive: Schema.BooleanFromBit,
  workingDirectory: Schema.NullOr(Schema.String),
  projectKind: Schema.NullOr(ProjectKind),
  projectWorkspaceRoot: Schema.NullOr(Schema.String),
  runtimeCwd: Schema.NullOr(Schema.String),
  sessionStatus: Schema.NullOr(ProjectionThreadSession.fields.status),
  lastKnownPr: Schema.NullOr(Schema.fromJsonString(OrchestrationThreadPullRequest)),
  busy: Schema.Number,
});
const ProjectionThreadActivityDbRowSchema = ProjectionThreadActivity.mapFields(
  Struct.assign({
    kind: TrimmedNonEmptyString,
    summary: TrimmedNonEmptyString,
    payload: Schema.fromJsonString(OrchestrationThreadActivity.fields.payload),
    sequence: Schema.NullOr(NonNegativeInt),
    sequenceSource: Schema.optional(Schema.NullOr(Schema.Literal("orchestration"))),
  }),
);
// Only the activities that can change a thread's outstanding background tasks,
// with the payload the shared fold reads and the keys that order the fold.
const BackgroundTaskActivityDbRowSchema = Schema.Struct({
  activityId: Schema.String,
  threadId: ThreadId,
  kind: Schema.String,
  payload: Schema.fromJsonString(Schema.Unknown),
  sequence: Schema.NullOr(Schema.Number),
  createdAt: Schema.String,
});
type BackgroundTaskActivityDbRow = typeof BackgroundTaskActivityDbRowSchema.Type;
const TaskLifecycleActivityDbRowSchema = Schema.Struct({
  activityId: EventId,
  threadId: ThreadId,
  turnId: Schema.NullOr(TurnId),
  kind: Schema.String,
  payload: Schema.fromJsonString(Schema.Json),
  sequence: Schema.NullOr(Schema.Number),
  createdAt: Schema.String,
});
type TaskLifecycleActivityDbRow = typeof TaskLifecycleActivityDbRowSchema.Type;
// Both text representations are bounded before they reach the JS read model.
const ThreadLatestReplyDbRowSchema = Schema.Struct({
  threadId: ThreadId,
  text: Schema.String,
  textTruncated: Schema.Number,
  encodedText: Schema.NullOr(Schema.String),
  encodedTextTruncated: Schema.Number,
});
type ThreadLatestReplyDbRow = typeof ThreadLatestReplyDbRowSchema.Type;
type PendingInteractionRow = typeof OrchestrationPendingInteraction.Type;
const ProjectionThreadSessionDbRowSchema = ProjectionThreadSession.mapFields(
  Struct.assign({
    providerName: NullableTrimmedNonEmptyString,
    lastError: NullableTrimmedNonEmptyString,
  }),
);
const ProjectionCheckpointDbRowSchema = ProjectionCheckpoint.mapFields(
  Struct.assign({
    files: Schema.fromJsonString(Schema.Array(OrchestrationCheckpointFile)),
    startedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  }),
);
const TurnRequestMessageDbRowSchema = Schema.Struct({
  turnId: TurnId,
  messageId: MessageId,
});
const ProjectionFileChangeActivityPayloadDbRowSchema = Schema.Struct({
  payload: Schema.fromJsonString(Schema.Unknown),
});
const ProjectionGeneratedImageActivityDbRowSchema = Schema.Struct({
  kind: Schema.String,
  payload: Schema.fromJsonString(Schema.Unknown),
});
const ProjectionLatestTurnDbRowSchema = Schema.Struct({
  threadId: ProjectionThread.fields.threadId,
  turnId: TurnId,
  state: Schema.String,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  pendingMessageId: Schema.optional(Schema.NullOr(MessageId)),
  assistantMessageId: Schema.NullOr(MessageId),
  sourceProposedPlanThreadId: Schema.NullOr(ThreadId),
  sourceProposedPlanId: Schema.NullOr(OrchestrationProposedPlanId),
  historyUpdatedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
const ProjectionStateDbRowSchema = ProjectionState;
const ProjectionCountsRowSchema = Schema.Struct({
  projectCount: Schema.Number,
  threadCount: Schema.Number,
});
const EmptyProjectShellRepairRowSchema = Schema.Struct({
  required: Schema.Number,
});
const WorkspaceRootLookupInput = Schema.Struct({
  workspaceRoot: Schema.String,
});
const ProjectIdLookupInput = Schema.Struct({
  projectId: ProjectId,
});
const ProjectIdsLookupInput = Schema.Struct({
  projectIds: Schema.Array(ProjectId),
});
const SpaceIdLookupInput = Schema.Struct({
  spaceId: SpaceId,
});
function toCheckpointSummary(
  row: typeof ProjectionCheckpointDbRowSchema.Type,
): OrchestrationCheckpointSummary {
  return {
    turnId: row.turnId,
    checkpointTurnCount: row.checkpointTurnCount,
    checkpointRef: row.checkpointRef,
    status: row.status,
    files: row.files,
    assistantMessageId: row.assistantMessageId,
    completedAt: row.completedAt,
  };
}

const ThreadIdLookupInput = Schema.Struct({
  threadId: ThreadId,
});
const StaleInFlightThreadLookupInput = Schema.Struct({
  updatedBefore: IsoDateTime,
  limit: Schema.Number,
  after: Schema.NullOr(
    Schema.Struct({
      observedAt: IsoDateTime,
      threadId: ThreadId,
    }),
  ),
});
const ThreadTurnLookupInput = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
});
const ThreadMessagesByThreadLookupInput = Schema.Struct({
  threadId: ThreadId,
  maxMessages: Schema.NullOr(Schema.Number),
});
const SyntheticSubagentParentLookupInput = Schema.Struct({
  threadId: ThreadId,
});
const FullThreadDiffContextLookupInput = Schema.Struct({
  threadId: ThreadId,
  checkpointTurnCount: NonNegativeInt,
});
const ProjectionProjectLookupRowSchema = ProjectionProjectDbRowSchema;
const ProjectionThreadIdLookupRowSchema = Schema.Struct({
  threadId: ThreadId,
});
const ProjectionThreadActivityTimestampRowSchema = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});
const ProjectionThreadCheckpointContextThreadRowSchema = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  projectKind: ProjectKind.pipe(Schema.withDecodingDefault(() => "project")),
  workspaceRoot: Schema.String,
  envMode: ThreadEnvironmentMode,
  worktreePath: Schema.NullOr(Schema.String),
  workingDirectory: Schema.NullOr(Schema.String),
});
const ProjectionFullThreadDiffContextRowSchema = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  projectKind: ProjectKind.pipe(Schema.withDecodingDefault(() => "project")),
  workspaceRoot: Schema.String,
  envMode: ThreadEnvironmentMode,
  worktreePath: Schema.NullOr(Schema.String),
  workingDirectory: Schema.NullOr(Schema.String),
  latestCheckpointTurnCount: Schema.NullOr(NonNegativeInt),
  baselineCheckpointRef: Schema.NullOr(CheckpointRef),
  toCheckpointRef: Schema.NullOr(CheckpointRef),
});

type ProjectionThreadDbRowRaw = Schema.Schema.Type<typeof ProjectionThreadDbRowSchema>;
type ProjectionThreadShellDbRowRaw = Schema.Schema.Type<typeof ProjectionThreadShellDbRowSchema>;
type ProjectionProjectDbRowRaw = Schema.Schema.Type<typeof ProjectionProjectDbRowSchema>;
type ProjectionSpaceDbRow = Schema.Schema.Type<typeof ProjectionSpace>;
type ProjectionThreadDbRow = Omit<ProjectionThreadDbRowRaw, "modelSelection"> & {
  readonly modelSelection: typeof ModelSelection.Type;
};
type ProjectionThreadShellDbRow = Omit<ProjectionThreadShellDbRowRaw, "modelSelection"> & {
  readonly modelSelection: typeof ModelSelection.Type;
};
type ProjectionProjectDbRow = Omit<ProjectionProjectDbRowRaw, "defaultModelSelection"> & {
  readonly defaultModelSelection: typeof ModelSelection.Type | null;
};
type ProjectionThreadProposedPlanDbRow = Schema.Schema.Type<
  typeof ProjectionThreadProposedPlanDbRowSchema
>;
type ProjectionThreadActivityDbRow = Schema.Schema.Type<typeof ProjectionThreadActivityDbRowSchema>;
type ProjectionCheckpointDbRow = Schema.Schema.Type<typeof ProjectionCheckpointDbRowSchema>;
type ProjectionLatestTurnDbRow = Schema.Schema.Type<typeof ProjectionLatestTurnDbRowSchema>;
type ProjectionThreadSessionDbRow = Schema.Schema.Type<typeof ProjectionThreadSessionDbRowSchema>;
type ProjectionStateDbRow = Schema.Schema.Type<typeof ProjectionStateDbRowSchema>;

function decodeModelSelectionJson(
  rawJson: string,
  settings?: ServerSettings,
  cache?: Map<string, typeof ModelSelection.Type>,
): Effect.Effect<typeof ModelSelection.Type, Schema.SchemaError> {
  const cached = cache?.get(rawJson);
  if (cached !== undefined) {
    return Effect.succeed(cached);
  }
  return decodeUnknownJson(rawJson).pipe(
    Effect.flatMap((parsed) =>
      decodeModelSelection(normalizePersistedModelSelection(parsed, settings)),
    ),
    Effect.tap((decoded) =>
      Effect.sync(() => {
        cache?.set(rawJson, decoded);
      }),
    ),
  );
}

function decodeProjectionProjectRow(
  row: ProjectionProjectDbRowRaw,
  settings?: ServerSettings,
  cache?: Map<string, typeof ModelSelection.Type>,
): Effect.Effect<ProjectionProjectDbRow, Schema.SchemaError> {
  if (row.defaultModelSelection === null) {
    return Effect.succeed({ ...row, defaultModelSelection: null });
  }
  return decodeModelSelectionJson(row.defaultModelSelection, settings, cache).pipe(
    Effect.map((defaultModelSelection) => ({ ...row, defaultModelSelection })),
  );
}

function decodeProjectionThreadRow(
  row: ProjectionThreadDbRowRaw,
  settings?: ServerSettings,
  cache?: Map<string, typeof ModelSelection.Type>,
): Effect.Effect<ProjectionThreadDbRow, Schema.SchemaError> {
  return decodeModelSelectionJson(row.modelSelection, settings, cache).pipe(
    Effect.map((modelSelection) => ({ ...row, modelSelection })),
  );
}

function decodeProjectionThreadShellRow(
  row: ProjectionThreadShellDbRowRaw,
  settings?: ServerSettings,
  cache?: Map<string, typeof ModelSelection.Type>,
): Effect.Effect<ProjectionThreadShellDbRow, Schema.SchemaError> {
  return decodeModelSelectionJson(row.modelSelection, settings, cache).pipe(
    Effect.map((modelSelection) => ({ ...row, modelSelection })),
  );
}

// Synchronous batch helper that caches unique `model_selection_json` strings per call
// and avoids allocating one Effect fiber per row. Falls back to Effect Schema on error.
function decodeBatchModelSelections<
  Row extends { readonly modelSelection: string },
  Out extends Omit<Row, "modelSelection"> & { readonly modelSelection: typeof ModelSelection.Type },
>(
  rows: ReadonlyArray<Row>,
  operation: string,
  settings?: ServerSettings,
): Effect.Effect<ReadonlyArray<Out>, ProjectionRepositoryError> {
  const cache = new Map<string, typeof ModelSelection.Type>();
  const out = new Array<Out>(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rawJson = row.modelSelection;
    let decoded = cache.get(rawJson);
    if (decoded === undefined) {
      try {
        const parsed: unknown = JSON.parse(rawJson);
        decoded = decodeModelSelectionSync(normalizePersistedModelSelection(parsed, settings));
        cache.set(rawJson, decoded);
      } catch {
        // Fall back to Effect Schema to produce the exact structured PersistenceDecodeError.
        return decodeModelSelectionJson(rawJson, settings, cache).pipe(
          Effect.mapError(toPersistenceDecodeError(operation)),
          Effect.flatMap(() => decodeBatchModelSelections<Row, Out>(rows, operation, settings)),
        );
      }
    }
    out[i] = { ...row, modelSelection: decoded } as unknown as Out;
  }
  return Effect.succeed(out);
}

function decodeProjectionProjectRows(
  rows: ReadonlyArray<ProjectionProjectDbRowRaw>,
  operation: string,
  settings?: ServerSettings,
): Effect.Effect<ReadonlyArray<ProjectionProjectDbRow>, ProjectionRepositoryError> {
  const cache = new Map<string, typeof ModelSelection.Type>();
  return Effect.forEach(rows, (row) => decodeProjectionProjectRow(row, settings, cache)).pipe(
    Effect.mapError(toPersistenceDecodeError(operation)),
  );
}

function decodeProjectionThreadRows(
  rows: ReadonlyArray<ProjectionThreadDbRowRaw>,
  operation: string,
  settings?: ServerSettings,
): Effect.Effect<ReadonlyArray<ProjectionThreadDbRow>, ProjectionRepositoryError> {
  return decodeBatchModelSelections<ProjectionThreadDbRowRaw, ProjectionThreadDbRow>(
    rows,
    operation,
    settings,
  );
}

function decodeProjectionThreadShellRows(
  rows: ReadonlyArray<ProjectionThreadShellDbRowRaw>,
  operation: string,
  settings?: ServerSettings,
): Effect.Effect<ReadonlyArray<ProjectionThreadShellDbRow>, ProjectionRepositoryError> {
  return decodeBatchModelSelections<ProjectionThreadShellDbRowRaw, ProjectionThreadShellDbRow>(
    rows,
    operation,
    settings,
  );
}

function decodeProjectionProjectOption(
  option: Option.Option<ProjectionProjectDbRowRaw>,
  operation: string,
  settings?: ServerSettings,
): Effect.Effect<Option.Option<ProjectionProjectDbRow>, ProjectionRepositoryError> {
  if (Option.isNone(option)) {
    return Effect.succeed(Option.none());
  }
  return decodeProjectionProjectRow(option.value, settings).pipe(
    Effect.map(Option.some),
    Effect.mapError(toPersistenceDecodeError(operation)),
  );
}

function decodeProjectionThreadOption(
  option: Option.Option<ProjectionThreadDbRowRaw>,
  operation: string,
  settings?: ServerSettings,
): Effect.Effect<Option.Option<ProjectionThreadDbRow>, ProjectionRepositoryError> {
  if (Option.isNone(option)) {
    return Effect.succeed(Option.none());
  }
  return decodeProjectionThreadRow(option.value, settings).pipe(
    Effect.map(Option.some),
    Effect.mapError(toPersistenceDecodeError(operation)),
  );
}

export const REQUIRED_SNAPSHOT_PROJECTORS = [
  ORCHESTRATION_PROJECTOR_NAMES.hot,
  ORCHESTRATION_PROJECTOR_NAMES.threadShellSummaries,
] as const;

/**
 * The two shell payload shapes a caller can ask for. They differ in content
 * (latest reply previews), so each keeps its own memo slot.
 */
type ShellSnapshotMemoVariant = "plain" | "preview";

interface ShellSnapshotMemoEntry {
  readonly key: string;
  readonly snapshot: OrchestrationShellSnapshot;
}

interface ShellSnapshotMemoState {
  /** Bumped by every invalidation; an entry is kept and served only under its own. */
  readonly generation: number;
  /** Open `withShellSnapshotMemoSuspended` scopes; nothing is served or kept while > 0. */
  readonly suspensions: number;
  readonly slots: Readonly<Record<ShellSnapshotMemoVariant, ShellSnapshotMemoEntry | null>>;
}

/** Entries may be kept or served only outside repair and under the generation they were loaded in. */
const isServableShellSnapshotMemo = (state: ShellSnapshotMemoState, generation: number) =>
  state.suspensions === 0 && state.generation === generation;

/**
 * The `projection_thread_sessions` columns written outside the sessions projector:
 * `touchLastActivity` (ProviderRuntimeIngestion) clamps the activity pair forward without
 * moving a projection cursor. A trigger (migration 156) bumps `shell_snapshot_revision`
 * in the statement that changes either column, whoever the writer is, and the revision
 * reads that counter.
 */
export const SHELL_SNAPSHOT_SESSION_REVISION_COLUMNS = [
  "last_activity_at",
  "last_progress_at",
] as const;

/**
 * Session columns the revision leaves to the cursor vector: the sessions projector is
 * their only runtime writer (or the shell never reads them). Every column of the table
 * is in exactly one of these two lists (a test enforces it, and that the trigger watches
 * the first), so a migration that adds one, or a writer that starts stamping one outside
 * the projector, has to pick a list.
 */
export const SHELL_SNAPSHOT_SESSION_CURSOR_COLUMNS = [
  "thread_id",
  "status",
  "provider_name",
  "provider_instance_id",
  "supports_native_turn_steering",
  "runtime_mode",
  "active_turn_id",
  "last_error",
  "updated_at",
  "provider_session_id",
  "provider_thread_id",
] as const;

/**
 * The triggers that bump `shell_snapshot_revision` (migration 156). A migration that
 * rebuilds their table drops them with it, so the layer checks they exist and keeps no
 * memo without them.
 */
export const SHELL_SNAPSHOT_REVISION_TRIGGERS = [
  "trg_shell_snapshot_revision_session_activity",
  "trg_shell_snapshot_revision_import_origin_insert",
  "trg_shell_snapshot_revision_import_origin_update",
  "trg_shell_snapshot_revision_import_origin_delete",
] as const;

/**
 * The shell snapshot memo's revision: one statement, deterministic text, a fixed size
 * whatever the number of threads. It reads the cursor vector (one row per projector),
 * three counts and the `shell_snapshot_revision` counter, and never reads messages,
 * turns, sessions or import origins row by row. `getShellSnapshot` documents why each
 * term is there and why nothing else needs to be.
 */
export const SHELL_SNAPSHOT_REVISION_SQL = `
  SELECT
    COALESCE((
      SELECT group_concat(projector || ':' || last_applied_sequence || ':' || updated_at, ';')
      FROM (SELECT projector, last_applied_sequence, updated_at
            FROM projection_state ORDER BY projector)
    ), '')
    || ';' || (SELECT COUNT(*) FROM projection_spaces)
    || ';' || (SELECT COUNT(*) FROM projection_projects)
    || ';' || (SELECT COUNT(*) FROM projection_threads)
    || ';' || COALESCE((SELECT revision FROM shell_snapshot_revision WHERE id = 1), '-')
      AS "revision"
`;

function maxIso(left: string | null, right: string): string {
  if (left === null) {
    return right;
  }
  return left > right ? left : right;
}

function maxOptionalIso(left: string | null, right: string | null | undefined): string | null {
  return right ? maxIso(left, right) : left;
}

function pushGrouped<T>(map: Map<string, T[]>, threadId: string, value: T): void {
  const existing = map.get(threadId);
  if (existing) {
    existing.push(value);
    return;
  }
  map.set(threadId, [value]);
}

function toProjectedProposedPlan(
  row: ProjectionThreadProposedPlanDbRow,
): OrchestrationProposedPlan {
  return {
    id: row.planId,
    turnId: row.turnId,
    planMarkdown: row.planMarkdown,
    implementedAt: row.implementedAt,
    implementationThreadId: row.implementationThreadId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toProjectedActivity(row: ProjectionThreadActivityDbRow): OrchestrationThreadActivity {
  return {
    id: row.activityId,
    tone: row.tone,
    kind: row.kind,
    summary: row.summary,
    payload: row.payload as OrchestrationThreadActivity["payload"],
    turnId: row.turnId,
    ...(row.sequence !== null ? { sequence: row.sequence } : {}),
    ...(row.sequence !== null && row.sequenceSource === "orchestration"
      ? { sequenceSource: "orchestration" as const }
      : {}),
    createdAt: row.createdAt,
  };
}

function toProjectedCheckpoint(row: ProjectionCheckpointDbRow): OrchestrationCheckpointSummary {
  return {
    turnId: row.turnId,
    checkpointTurnCount: row.checkpointTurnCount,
    checkpointRef: row.checkpointRef,
    status: row.status,
    files: row.files,
    assistantMessageId: row.assistantMessageId,
    ...(row.startedAt ? { startedAt: row.startedAt } : {}),
    completedAt: row.completedAt,
  };
}

// Binds a user request to the turn it started, so clients group that turn's
// work under it even when the request was queued behind an earlier turn.
function withRequestedTurnId(
  message: OrchestrationMessage,
  requestedTurnIdByMessageId: ReadonlyMap<MessageId, TurnId>,
): OrchestrationMessage {
  if (message.role !== "user" || message.turnId !== null || message.startsNewTurn === false) {
    return message;
  }
  const turnId = requestedTurnIdByMessageId.get(message.id);
  return turnId === undefined ? message : { ...message, turnId };
}

function toProjectedLatestTurn(row: ProjectionLatestTurnDbRow): OrchestrationLatestTurn {
  return {
    turnId: row.turnId,
    state:
      row.state === "error"
        ? "error"
        : row.state === "interrupted"
          ? "interrupted"
          : row.state === "completed"
            ? "completed"
            : "running",
    requestedAt: row.requestedAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    pendingMessageId: row.pendingMessageId ?? null,
    assistantMessageId: row.assistantMessageId,
    ...(row.sourceProposedPlanThreadId !== null && row.sourceProposedPlanId !== null
      ? {
          sourceProposedPlan: {
            threadId: row.sourceProposedPlanThreadId,
            planId: row.sourceProposedPlanId,
          },
        }
      : {}),
  };
}

function toProjectedSession(row: ProjectionThreadSessionDbRow): OrchestrationSession {
  return {
    threadId: row.threadId,
    status: row.status,
    providerName: row.providerName,
    ...(row.providerInstanceId ? { providerInstanceId: row.providerInstanceId } : {}),
    ...(row.supportsNativeTurnSteering == null
      ? {}
      : { supportsNativeTurnSteering: row.supportsNativeTurnSteering }),
    runtimeMode: row.runtimeMode,
    activeTurnId: row.activeTurnId,
    lastError: row.lastError,
    lastActivityAt: row.lastActivityAt,
    lastProgressAt: row.lastProgressAt,
    updatedAt: row.updatedAt,
  };
}

function toProjectedProject(row: ProjectionProjectDbRow): OrchestrationProject {
  return {
    id: row.projectId,
    kind: row.kind,
    title: row.title,
    workspaceRoot: row.workspaceRoot,
    defaultModelSelection: row.defaultModelSelection,
    scripts: row.scripts,
    isPinned: row.isPinned > 0,
    spaceId: row.spaceId,
    additionalFolders: row.additionalFolders,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function toProjectedSpace(row: ProjectionSpaceDbRow) {
  return {
    id: row.spaceId,
    name: row.name,
    icon: row.icon,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  } as const;
}

function toProjectedSpaceShell(row: ProjectionSpaceDbRow): OrchestrationSpaceShell {
  return {
    id: row.spaceId,
    name: row.name,
    icon: row.icon,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function collectBaseUpdatedAt(input: {
  readonly spaceRows: ReadonlyArray<ProjectionSpaceDbRow>;
  readonly projectRows: ReadonlyArray<ProjectionProjectDbRow>;
  readonly threadRows: ReadonlyArray<{ readonly updatedAt: string }>;
  readonly stateRows: ReadonlyArray<ProjectionStateDbRow>;
}): string | null {
  let updatedAt: string | null = null;
  for (const row of input.spaceRows) {
    updatedAt = maxIso(updatedAt, row.updatedAt);
  }
  for (const row of input.projectRows) {
    updatedAt = maxIso(updatedAt, row.updatedAt);
  }
  for (const row of input.threadRows) {
    updatedAt = maxIso(updatedAt, row.updatedAt);
  }
  for (const row of input.stateRows) {
    updatedAt = maxIso(updatedAt, row.updatedAt);
  }
  return updatedAt;
}

function collectProjectedMessages(rows: ReadonlyArray<ProjectionThreadMessageDbRow>): {
  readonly byThread: Map<string, Array<OrchestrationMessage>>;
  readonly updatedAt: string | null;
} {
  const byThread = new Map<string, Array<OrchestrationMessage>>();
  let updatedAt: string | null = null;
  for (const row of rows) {
    updatedAt = maxIso(updatedAt, row.updatedAt);
    pushGrouped(byThread, row.threadId, orchestrationMessageFromProjectionRow(row));
  }
  return { byThread, updatedAt };
}

function attachThreadMessageSegments(
  rows: ReadonlyArray<ProjectionThreadMessageDbRow>,
  segmentRows: ReadonlyArray<ProjectionThreadMessageSegmentDbRow>,
): ReadonlyArray<ProjectionThreadMessageDbRow> {
  if (segmentRows.length === 0) {
    return rows;
  }
  const segmentsByMessage = new Map<string, ProjectionThreadMessageTextSegment[]>();
  for (const segment of segmentRows) {
    const key = `${segment.threadId}\0${segment.messageId}`;
    const entry = {
      sequence: segment.sequence,
      startedAt: segment.startedAt,
      endedAt: segment.endedAt,
      text: joinMessageTextChunks(segment),
    };
    const existing = segmentsByMessage.get(key);
    if (existing) {
      existing.push(entry);
    } else {
      segmentsByMessage.set(key, [entry]);
    }
  }
  return rows.map((row) => {
    const rowSegments = segmentsByMessage.get(`${row.threadId}\0${row.messageId}`);
    return rowSegments ? { ...row, textSegments: rowSegments } : row;
  });
}

function collectProjectedProposedPlans(rows: ReadonlyArray<ProjectionThreadProposedPlanDbRow>): {
  readonly byThread: Map<string, Array<OrchestrationProposedPlan>>;
  readonly updatedAt: string | null;
} {
  const byThread = new Map<string, Array<OrchestrationProposedPlan>>();
  let updatedAt: string | null = null;
  for (const row of rows) {
    updatedAt = maxIso(updatedAt, row.updatedAt);
    pushGrouped(byThread, row.threadId, toProjectedProposedPlan(row));
  }
  return { byThread, updatedAt };
}

function collectProjectedActivities(rows: ReadonlyArray<ProjectionThreadActivityDbRow>): {
  readonly byThread: Map<string, Array<OrchestrationThreadActivity>>;
  readonly updatedAt: string | null;
} {
  const byThread = new Map<string, Array<OrchestrationThreadActivity>>();
  let updatedAt: string | null = null;
  for (const row of rows) {
    updatedAt = maxIso(updatedAt, row.createdAt);
    pushGrouped(byThread, row.threadId, toProjectedActivity(row));
  }
  return { byThread, updatedAt };
}

function collectPendingInteractions(rows: ReadonlyArray<PendingInteractionRow>): {
  readonly byThread: Map<string, Array<PendingInteractionRow>>;
  readonly updatedAt: string | null;
} {
  const byThread = new Map<string, Array<PendingInteractionRow>>();
  let updatedAt: string | null = null;
  for (const row of rows) {
    updatedAt = maxIso(updatedAt, row.createdAt);
    updatedAt = maxOptionalIso(updatedAt, row.responseRequestedAt);
    updatedAt = maxOptionalIso(updatedAt, row.resolvedAt);
    pushGrouped(byThread, row.threadId, row);
  }
  return { byThread, updatedAt };
}

function collectProjectedCheckpoints(rows: ReadonlyArray<ProjectionCheckpointDbRow>): {
  readonly byThread: Map<string, Array<OrchestrationCheckpointSummary>>;
  readonly updatedAt: string | null;
} {
  const byThread = new Map<string, Array<OrchestrationCheckpointSummary>>();
  let updatedAt: string | null = null;
  for (const row of rows) {
    updatedAt = maxIso(updatedAt, row.completedAt);
    pushGrouped(byThread, row.threadId, toProjectedCheckpoint(row));
  }
  return { byThread, updatedAt };
}

function collectProjectedLatestTurns(rows: ReadonlyArray<ProjectionLatestTurnDbRow>): {
  readonly byThread: Map<string, OrchestrationLatestTurn>;
  readonly updatedAt: string | null;
} {
  const byThread = new Map<string, OrchestrationLatestTurn>();
  let updatedAt: string | null = null;
  for (const row of rows) {
    updatedAt = maxOptionalIso(updatedAt, row.historyUpdatedAt);
    updatedAt = maxIso(updatedAt, row.requestedAt);
    updatedAt = maxOptionalIso(updatedAt, row.startedAt);
    updatedAt = maxOptionalIso(updatedAt, row.completedAt);
    if (byThread.has(row.threadId)) {
      continue;
    }
    byThread.set(row.threadId, toProjectedLatestTurn(row));
  }
  return { byThread, updatedAt };
}

function collectProjectedSessions(rows: ReadonlyArray<ProjectionThreadSessionDbRow>): {
  readonly byThread: Map<string, OrchestrationSession>;
  readonly updatedAt: string | null;
} {
  const byThread = new Map<string, OrchestrationSession>();
  let updatedAt: string | null = null;
  for (const row of rows) {
    updatedAt = maxIso(updatedAt, row.updatedAt);
    byThread.set(row.threadId, toProjectedSession(row));
  }
  return { byThread, updatedAt };
}

function toProjectedProjectShell(row: ProjectionProjectDbRow): OrchestrationProjectShell {
  return {
    id: row.projectId,
    kind: row.kind,
    title: row.title,
    workspaceRoot: row.workspaceRoot,
    defaultModelSelection: row.defaultModelSelection,
    scripts: row.scripts,
    isPinned: row.isPinned > 0,
    spaceId: row.spaceId,
    additionalFolders: row.additionalFolders,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// An end sorts after a patch or notice that shares its sequence and timestamp;
// a start sorts before both.
function backgroundTaskActivityLifecycleRank(kind: string): number {
  if (kind === "task.started") return 0;
  return kind === "task.completed" ? 2 : 1;
}

// The web client's activity order (compareActivitiesByOrder in
// apps/web/src/workLog.ts) restricted to these kinds: sequence-less rows first,
// then sequence, created_at, lifecycle rank (an end after a patch) and id.
function compareBackgroundTaskActivityRows(
  left: BackgroundTaskActivityDbRow,
  right: BackgroundTaskActivityDbRow,
): number {
  if (left.sequence !== null && right.sequence !== null) {
    if (left.sequence !== right.sequence) return left.sequence - right.sequence;
  } else if (left.sequence !== null) {
    return 1;
  } else if (right.sequence !== null) {
    return -1;
  }
  const createdAtComparison = left.createdAt.localeCompare(right.createdAt);
  if (createdAtComparison !== 0) return createdAtComparison;
  const rankComparison =
    backgroundTaskActivityLifecycleRank(left.kind) -
    backgroundTaskActivityLifecycleRank(right.kind);
  if (rankComparison !== 0) return rankComparison;
  return left.activityId.localeCompare(right.activityId);
}

function countPendingBackgroundTasksByThread(
  rows: ReadonlyArray<BackgroundTaskActivityDbRow>,
): Map<string, number> {
  const rowsByThread = new Map<string, BackgroundTaskActivityDbRow[]>();
  for (const row of rows) {
    pushGrouped(rowsByThread, row.threadId, row);
  }
  const counts = new Map<string, number>();
  for (const [threadId, threadRows] of rowsByThread) {
    threadRows.sort(compareBackgroundTaskActivityRows);
    counts.set(threadId, foldOutstandingBackgroundTaskIds(threadRows).length);
  }
  return counts;
}

function collectLatestReplyPreviews(
  rows: ReadonlyArray<ThreadLatestReplyDbRow>,
): Map<string, string> {
  const previews = new Map<string, string>();
  for (const row of rows) {
    const preview = formatThreadLatestReplyPreview({
      text: row.text,
      textTruncated: row.textTruncated > 0,
      encodedText: row.encodedText,
      encodedTextTruncated: row.encodedTextTruncated > 0,
    });
    if (preview !== undefined) previews.set(row.threadId, preview);
  }
  return previews;
}

function toProjectedThreadShellFromStoredSummary(input: {
  readonly threadRow: ProjectionThreadShellDbRow;
  readonly latestTurn: OrchestrationLatestTurn | null;
  readonly session: OrchestrationSession | null;
  readonly pendingBackgroundTaskCount: number;
  readonly latestReplyPreview: string | undefined;
}): OrchestrationThreadShell {
  const { threadRow } = input;
  return {
    id: threadRow.threadId,
    projectId: threadRow.projectId,
    title: threadRow.title,
    modelSelection: threadRow.modelSelection,
    runtimeMode: threadRow.runtimeMode,
    interactionMode: threadRow.interactionMode,
    envMode: threadRow.envMode,
    branch: threadRow.branch,
    worktreePath: threadRow.worktreePath,
    workingDirectory: threadRow.workingDirectory,
    associatedWorktreePath: threadRow.associatedWorktreePath,
    associatedWorktreeBranch: threadRow.associatedWorktreeBranch,
    associatedWorktreeRef: threadRow.associatedWorktreeRef,
    createBranchFlowCompleted: threadRow.createBranchFlowCompleted > 0,
    isPinned: threadRow.isPinned > 0,
    parentThreadId: threadRow.parentThreadId ?? null,
    creationSource: threadRow.creationSource ?? null,
    sourceThreadId: threadRow.sourceThreadId ?? null,
    sourceTurnId: threadRow.sourceTurnId ?? null,
    ...(threadRow.parallelRun ? { parallelRun: threadRow.parallelRun } : {}),
    gatewayOperationId: threadRow.gatewayOperationId ?? null,
    gatewayOperationIndex: threadRow.gatewayOperationIndex ?? null,
    subagentAgentId: threadRow.subagentAgentId ?? null,
    subagentNickname: threadRow.subagentNickname ?? null,
    subagentRole: threadRow.subagentRole ?? null,
    forkSourceThreadId: threadRow.forkSourceThreadId ?? null,
    ...(threadRow.forkSourceMessageId
      ? { forkSourceMessageId: threadRow.forkSourceMessageId }
      : {}),
    sidechatSourceThreadId: threadRow.sidechatSourceThreadId ?? null,
    sidechatContext: threadRow.sidechatContext ?? null,
    sidechatLastActivityAt: threadRow.sidechatLastActivityAt ?? null,
    sidechatExpiredAt: threadRow.sidechatExpiredAt ?? null,
    lastKnownPr: threadRow.lastKnownPr,
    pullRequests: resolveStoredPullRequestLinks(threadRow),
    latestTurn: input.latestTurn,
    latestUserMessageAt: threadRow.latestUserMessageAt,
    latestHumanMessageAt: threadRow.latestHumanMessageAt ?? null,
    hasPendingApprovals: threadRow.pendingApprovalCount > 0,
    hasPendingUserInput: threadRow.pendingUserInputCount > 0,
    hasActionableProposedPlan: threadRow.hasActionableProposedPlan > 0,
    createdAt: threadRow.createdAt,
    updatedAt: threadRow.updatedAt,
    archivedAt: threadRow.archivedAt ?? null,
    settledAt: threadRow.settledAt ?? null,
    usageLimitRecoverySource: threadRow.usageLimitRecoverySource ?? null,
    usageLimitRecovery: threadRow.usageLimitRecovery ?? null,
    usageLimitRecoveryCancelledAt: threadRow.usageLimitRecoveryCancelledAt ?? null,
    usageLimitRecoveryCancelledTurnId: threadRow.usageLimitRecoveryCancelledTurnId ?? null,
    usageLimitRecoveryLastResetAt: threadRow.usageLimitRecoveryLastResetAt ?? null,
    snoozedUntil: threadRow.snoozedUntil ?? null,
    snoozeReminderAt: threadRow.snoozeReminderAt ?? null,
    handoff: threadRow.handoff,
    ...(threadRow.isProjectImport > 0 ? { isProjectImport: true } : {}),
    ...(threadRow.claudeCacheReview != null
      ? { claudeCacheReview: threadRow.claudeCacheReview }
      : {}),
    goal: threadRow.goal ?? "",
    goalStartedAt: threadRow.goalStartedAt ?? null,
    goalPausedAt: threadRow.goalPausedAt ?? null,
    session: input.session,
    pendingBackgroundTaskCount: input.pendingBackgroundTaskCount,
    ...(input.latestReplyPreview !== undefined
      ? { latestReplyPreview: input.latestReplyPreview }
      : {}),
  };
}

function toProjectedThread(input: {
  readonly threadRow: ProjectionThreadDbRow;
  readonly latestTurn: OrchestrationLatestTurn | null;
  readonly messages: ReadonlyArray<OrchestrationMessage>;
  readonly proposedPlans: ReadonlyArray<OrchestrationProposedPlan>;
  readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  readonly pendingInteractions: ReadonlyArray<PendingInteractionRow>;
  readonly checkpoints: ReadonlyArray<OrchestrationCheckpointSummary>;
  readonly session: OrchestrationSession | null;
}): OrchestrationThread {
  const { threadRow } = input;
  const summary = deriveThreadSummaryMetadata(input);
  return {
    id: threadRow.threadId,
    projectId: threadRow.projectId,
    title: threadRow.title,
    modelSelection: threadRow.modelSelection,
    runtimeMode: threadRow.runtimeMode,
    interactionMode: threadRow.interactionMode,
    envMode: threadRow.envMode,
    branch: threadRow.branch,
    worktreePath: threadRow.worktreePath,
    workingDirectory: threadRow.workingDirectory,
    associatedWorktreePath: threadRow.associatedWorktreePath,
    associatedWorktreeBranch: threadRow.associatedWorktreeBranch,
    associatedWorktreeRef: threadRow.associatedWorktreeRef,
    createBranchFlowCompleted: threadRow.createBranchFlowCompleted > 0,
    isPinned: threadRow.isPinned > 0,
    parentThreadId: threadRow.parentThreadId ?? null,
    creationSource: threadRow.creationSource ?? null,
    sourceThreadId: threadRow.sourceThreadId ?? null,
    sourceTurnId: threadRow.sourceTurnId ?? null,
    ...(threadRow.parallelRun ? { parallelRun: threadRow.parallelRun } : {}),
    gatewayOperationId: threadRow.gatewayOperationId ?? null,
    gatewayOperationIndex: threadRow.gatewayOperationIndex ?? null,
    subagentAgentId: threadRow.subagentAgentId ?? null,
    subagentNickname: threadRow.subagentNickname ?? null,
    subagentRole: threadRow.subagentRole ?? null,
    forkSourceThreadId: threadRow.forkSourceThreadId,
    ...(threadRow.forkSourceMessageId
      ? { forkSourceMessageId: threadRow.forkSourceMessageId }
      : {}),
    sidechatSourceThreadId: threadRow.sidechatSourceThreadId ?? null,
    sidechatContext: threadRow.sidechatContext ?? null,
    sidechatLastActivityAt: threadRow.sidechatLastActivityAt ?? null,
    sidechatExpiredAt: threadRow.sidechatExpiredAt ?? null,
    lastKnownPr: threadRow.lastKnownPr,
    pullRequests: resolveStoredPullRequestLinks(threadRow),
    latestTurn: input.latestTurn,
    createdAt: threadRow.createdAt,
    updatedAt: threadRow.updatedAt,
    archivedAt: threadRow.archivedAt ?? null,
    settledAt: threadRow.settledAt ?? null,
    usageLimitRecoverySource: threadRow.usageLimitRecoverySource ?? null,
    usageLimitRecovery: threadRow.usageLimitRecovery ?? null,
    usageLimitRecoveryCancelledAt: threadRow.usageLimitRecoveryCancelledAt ?? null,
    usageLimitRecoveryCancelledTurnId: threadRow.usageLimitRecoveryCancelledTurnId ?? null,
    usageLimitRecoveryLastResetAt: threadRow.usageLimitRecoveryLastResetAt ?? null,
    snoozedUntil: threadRow.snoozedUntil ?? null,
    snoozeReminderAt: threadRow.snoozeReminderAt ?? null,
    deletedAt: threadRow.deletedAt,
    handoff: threadRow.handoff,
    ...(threadRow.isProjectImport > 0 ? { isProjectImport: true } : {}),
    ...(threadRow.claudeCacheReview != null
      ? { claudeCacheReview: threadRow.claudeCacheReview }
      : {}),
    latestUserMessageAt: summary.latestUserMessageAt,
    // The retained message window may contain only agent output.
    latestHumanMessageAt: threadRow.latestHumanMessageAt ?? null,
    hasPendingApprovals: summary.hasPendingApprovals,
    hasPendingUserInput: summary.hasPendingUserInput,
    hasActionableProposedPlan: summary.hasActionableProposedPlan,
    messages: input.messages,
    proposedPlans: input.proposedPlans,
    activities: input.activities,
    pendingInteractions: input.pendingInteractions,
    checkpoints: input.checkpoints,
    ...(threadRow.pinnedMessages !== null ? { pinnedMessages: threadRow.pinnedMessages } : {}),
    ...(threadRow.notes !== null ? { notes: threadRow.notes } : {}),
    ...(threadRow.goal !== null ? { goal: threadRow.goal } : {}),
    ...(threadRow.goalStartedAt !== null ? { goalStartedAt: threadRow.goalStartedAt } : {}),
    ...(threadRow.goalPausedAt !== null ? { goalPausedAt: threadRow.goalPausedAt } : {}),
    ...(threadRow.goalAchievements !== null
      ? { goalAchievements: threadRow.goalAchievements }
      : {}),
    session: input.session,
  };
}

/**
 * Derive the snapshot fence from projector cursor rows.
 *
 * An empty cursor table is a fresh database, whose fence is legitimately 0. A
 * non-empty table missing a required cursor is a different situation entirely:
 * the fence is unknown, and mapping it to 0 would report the snapshot as
 * "high-water events behind" forever — every stream (re)start would demand a
 * resnapshot that can never succeed. That state is only reachable through an
 * interrupted projection repair, so it fails with a typed
 * ProjectionStateIncompleteError instead of silently degrading. The projection
 * bootstrap reconstructs the hot cursor on startup (see
 * initializeHotProjectionCursor), so the error also self-heals on restart.
 */
function computeSnapshotSequence(
  stateRows: ReadonlyArray<Schema.Schema.Type<typeof ProjectionStateDbRowSchema>>,
): Effect.Effect<number, ProjectionStateIncompleteError> {
  if (stateRows.length === 0) {
    return Effect.succeed(0);
  }
  const sequenceByProjector = new Map(
    stateRows.map((row) => [row.projector, row.lastAppliedSequence] as const),
  );

  let minSequence = Number.POSITIVE_INFINITY;
  const missingProjectors: string[] = [];
  for (const projector of REQUIRED_SNAPSHOT_PROJECTORS) {
    const sequence = sequenceByProjector.get(projector);
    if (sequence === undefined) {
      missingProjectors.push(projector);
      continue;
    }
    if (sequence < minSequence) {
      minSequence = sequence;
    }
  }
  if (missingProjectors.length > 0) {
    return Effect.fail(
      new ProjectionStateIncompleteError({
        missingProjectors,
        knownProjectors: stateRows.map((row) => row.projector),
      }),
    );
  }

  return Effect.succeed(Number.isFinite(minSequence) ? minSequence : 0);
}

/**
 * `verifyEmptyThreads` proves an empty shell by reading the journal, which the
 * shell snapshot revision deliberately does not cover. With a live thread the
 * answer is the constant `false`, so the proof is layered onto a memoized payload
 * for those callers instead of forcing a rebuild; only a shell without live
 * threads (cheap to assemble anyway) takes the unmemoized path.
 */
function withEmptyThreadProof(snapshot: OrchestrationShellSnapshot): OrchestrationShellSnapshot {
  return snapshot.emptyThreadShellVerified === false
    ? snapshot
    : { ...snapshot, emptyThreadShellVerified: false };
}

function withoutEmptyThreadProof(snapshot: OrchestrationShellSnapshot): OrchestrationShellSnapshot {
  if (snapshot.emptyThreadShellVerified === undefined) {
    return snapshot;
  }
  const { emptyThreadShellVerified: _proof, ...rest } = snapshot;
  return rest;
}

const makeProjectionSnapshotQuery = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const serverSettings = yield* ServerSettingsService;

  const readSettingsForModelSelectionDecode = (operation: string) =>
    serverSettings.getSettings.pipe(
      Effect.mapError(toPersistenceSqlError(`${operation}:getSettings`)),
    );

  const decodeProjectionProjectRowsForCurrentSettings = (
    rows: ReadonlyArray<ProjectionProjectDbRowRaw>,
    operation: string,
  ) =>
    readSettingsForModelSelectionDecode(operation).pipe(
      Effect.flatMap((settings) => decodeProjectionProjectRows(rows, operation, settings)),
    );

  const decodeProjectionThreadRowsForCurrentSettings = (
    rows: ReadonlyArray<ProjectionThreadDbRowRaw>,
    operation: string,
  ) =>
    readSettingsForModelSelectionDecode(operation).pipe(
      Effect.flatMap((settings) => decodeProjectionThreadRows(rows, operation, settings)),
    );

  const decodeProjectionThreadShellRowsForCurrentSettings = (
    rows: ReadonlyArray<ProjectionThreadShellDbRowRaw>,
    operation: string,
  ) =>
    readSettingsForModelSelectionDecode(operation).pipe(
      Effect.flatMap((settings) => decodeProjectionThreadShellRows(rows, operation, settings)),
    );

  const decodeProjectionProjectOptionForCurrentSettings = (
    option: Option.Option<ProjectionProjectDbRowRaw>,
    operation: string,
  ) =>
    readSettingsForModelSelectionDecode(operation).pipe(
      Effect.flatMap((settings) => decodeProjectionProjectOption(option, operation, settings)),
    );

  const decodeProjectionThreadOptionForCurrentSettings = (
    option: Option.Option<ProjectionThreadDbRowRaw>,
    operation: string,
  ) =>
    readSettingsForModelSelectionDecode(operation).pipe(
      Effect.flatMap((settings) => decodeProjectionThreadOption(option, operation, settings)),
    );

  // Soft-deleted rows can remain while their purge is fenced or deferred. `getSnapshot` is
  // the only reader that hydrates message/activity bodies for the whole database at once,
  // and every consumer of its read model drops soft-deleted threads before use. Ranking
  // those rows is pure waste.
  //
  // Filtering by thread removes whole `PARTITION BY thread_id` partitions, so the
  // ROW_NUMBER() ranks of the threads that survive are bit-for-bit unchanged.
  const liveThreadScope = sql`
    thread_id IN (SELECT thread_id FROM projection_threads WHERE deleted_at IS NULL)
  `;

  const listSpaceRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionSpace,
    execute: () =>
      sql`
        SELECT
          space_id AS "spaceId",
          name,
          icon,
          sort_order AS "sortOrder",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          deleted_at AS "deletedAt"
        FROM projection_spaces
        ORDER BY sort_order ASC, space_id ASC
      `,
  });

  const listProjectRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionProjectDbRowSchema,
    execute: () =>
      sql`
        SELECT
          project_id AS "projectId",
          kind,
          title,
          workspace_root AS "workspaceRoot",
          default_model_selection_json AS "defaultModelSelection",
          scripts_json AS "scripts",
          is_pinned AS "isPinned",
          space_id AS "spaceId",
          additional_folders_json AS "additionalFolders",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          deleted_at AS "deletedAt"
        FROM projection_projects
        ORDER BY created_at ASC, project_id ASC
      `,
  });

  const projectImportProvenance = sql`EXISTS (
    SELECT 1 FROM project_import_origins
    WHERE project_import_origins.thread_id = projection_threads.thread_id
      AND project_import_origins.status = 'completed'
  )`;

  const listThreadRows = (_request: undefined) =>
    sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          env_mode AS "envMode",
          branch,
          worktree_path AS "worktreePath",
          working_directory AS "workingDirectory",
          associated_worktree_path AS "associatedWorktreePath",
          associated_worktree_branch AS "associatedWorktreeBranch",
          associated_worktree_ref AS "associatedWorktreeRef",
          create_branch_flow_completed AS "createBranchFlowCompleted",
          is_pinned AS "isPinned",
          pinned_messages_json AS "pinnedMessages",
          notes,
          goal,
          goal_started_at AS "goalStartedAt",
          goal_paused_at AS "goalPausedAt",
          goal_achievements_json AS "goalAchievements",
          parent_thread_id AS "parentThreadId",
          creation_source AS "creationSource",
          source_thread_id AS "sourceThreadId",
          source_turn_id AS "sourceTurnId",
          parallel_run_json AS "parallelRun",
          gateway_operation_id AS "gatewayOperationId",
          gateway_operation_index AS "gatewayOperationIndex",
          subagent_agent_id AS "subagentAgentId",
          subagent_nickname AS "subagentNickname",
          subagent_role AS "subagentRole",
          fork_source_thread_id AS "forkSourceThreadId",
          fork_source_message_id AS "forkSourceMessageId",
          sidechat_source_thread_id AS "sidechatSourceThreadId",
          sidechat_context_json AS "sidechatContext",
          sidechat_last_activity_at AS "sidechatLastActivityAt",
          sidechat_expired_at AS "sidechatExpiredAt",
          last_known_pr_json AS "lastKnownPr",
          pull_requests_json AS "pullRequests",
          latest_turn_id AS "latestTurnId",
          handoff_json AS "handoff",
          ${projectImportProvenance} AS "isProjectImport",
          claude_cache_review_json AS "claudeCacheReview",
          latest_user_message_at AS "latestUserMessageAt",
          latest_human_message_at AS "latestHumanMessageAt",
          pending_approval_count AS "pendingApprovalCount",
          pending_user_input_count AS "pendingUserInputCount",
          has_actionable_proposed_plan AS "hasActionableProposedPlan",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          archived_at AS "archivedAt",
          settled_at AS "settledAt",
          usage_limit_recovery_source_json AS "usageLimitRecoverySource",
          usage_limit_recovery_json AS "usageLimitRecovery",
          usage_limit_recovery_cancelled_at AS "usageLimitRecoveryCancelledAt",
          usage_limit_recovery_cancelled_turn_id AS "usageLimitRecoveryCancelledTurnId",
          usage_limit_recovery_last_reset_at AS "usageLimitRecoveryLastResetAt",
          snoozed_until AS "snoozedUntil",
          snooze_reminder_at AS "snoozeReminderAt",
          deleted_at AS "deletedAt"
        FROM projection_threads
        ORDER BY created_at ASC, thread_id ASC
      `.pipe(
      Effect.flatMap((rows) =>
        decodeRowsWithSchemaFallback<ProjectionThreadDbRowRaw>(
          rows,
          tryDecodeProjectionThreadRowFast,
          ProjectionThreadDbRowSchema,
        ),
      ),
    );

  const listThreadShellRows = (_request: undefined) =>
    sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          env_mode AS "envMode",
          branch,
          worktree_path AS "worktreePath",
          working_directory AS "workingDirectory",
          associated_worktree_path AS "associatedWorktreePath",
          associated_worktree_branch AS "associatedWorktreeBranch",
          associated_worktree_ref AS "associatedWorktreeRef",
          create_branch_flow_completed AS "createBranchFlowCompleted",
          is_pinned AS "isPinned",
          parent_thread_id AS "parentThreadId",
          creation_source AS "creationSource",
          source_thread_id AS "sourceThreadId",
          source_turn_id AS "sourceTurnId",
          parallel_run_json AS "parallelRun",
          gateway_operation_id AS "gatewayOperationId",
          gateway_operation_index AS "gatewayOperationIndex",
          subagent_agent_id AS "subagentAgentId",
          subagent_nickname AS "subagentNickname",
          subagent_role AS "subagentRole",
          fork_source_thread_id AS "forkSourceThreadId",
          fork_source_message_id AS "forkSourceMessageId",
          sidechat_source_thread_id AS "sidechatSourceThreadId",
          sidechat_context_json AS "sidechatContext",
          sidechat_last_activity_at AS "sidechatLastActivityAt",
          sidechat_expired_at AS "sidechatExpiredAt",
          last_known_pr_json AS "lastKnownPr",
          pull_requests_json AS "pullRequests",
          latest_turn_id AS "latestTurnId",
          handoff_json AS "handoff",
          ${projectImportProvenance} AS "isProjectImport",
          claude_cache_review_json AS "claudeCacheReview",
          goal,
          goal_started_at AS "goalStartedAt",
          goal_paused_at AS "goalPausedAt",
          latest_user_message_at AS "latestUserMessageAt",
          latest_human_message_at AS "latestHumanMessageAt",
          pending_approval_count AS "pendingApprovalCount",
          pending_user_input_count AS "pendingUserInputCount",
          has_actionable_proposed_plan AS "hasActionableProposedPlan",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          archived_at AS "archivedAt",
          settled_at AS "settledAt",
          usage_limit_recovery_source_json AS "usageLimitRecoverySource",
          usage_limit_recovery_json AS "usageLimitRecovery",
          usage_limit_recovery_cancelled_at AS "usageLimitRecoveryCancelledAt",
          usage_limit_recovery_cancelled_turn_id AS "usageLimitRecoveryCancelledTurnId",
          usage_limit_recovery_last_reset_at AS "usageLimitRecoveryLastResetAt",
          snoozed_until AS "snoozedUntil",
          snooze_reminder_at AS "snoozeReminderAt",
          deleted_at AS "deletedAt"
        FROM projection_threads
        ORDER BY created_at ASC, thread_id ASC
      `.pipe(
      Effect.flatMap((rows) =>
        decodeRowsWithSchemaFallback<ProjectionThreadShellDbRowRaw>(
          rows,
          tryDecodeProjectionThreadShellRowFast,
          ProjectionThreadShellDbRowSchema,
        ),
      ),
    );

  const listManagedWorktreeThreadRows = SqlSchema.findAll({
    Request: Schema.Struct({ includeImplicit: Schema.Boolean }),
    Result: ProjectionManagedWorktreeThreadRowSchema,
    execute: ({ includeImplicit }) =>
      sql`
        WITH busy_delivery_threads AS (
          SELECT DISTINCT thread_id
          FROM orchestration_event_deliveries
          WHERE state IN ('inflight', 'retry', 'uncertain', 'dead')
        )
        SELECT
          threads.thread_id AS "threadId",
          threads.project_id AS "projectId",
          threads.archived_at AS "archivedAt",
          threads.deleted_at AS "deletedAt",
          threads.env_mode AS "envMode",
          threads.worktree_path AS "worktreePath",
          threads.associated_worktree_path AS "associatedWorktreePath",
          threads.parallel_run_json IS NOT NULL AS "retainOnArchive",
          threads.working_directory AS "workingDirectory",
          projects.kind AS "projectKind",
          projects.workspace_root AS "projectWorkspaceRoot",
          sessions.status AS "sessionStatus",
          CASE WHEN runtime.status IN ('starting', 'running')
            AND json_type(runtime.runtime_payload_json, '$.cwd') = 'text'
            THEN NULLIF(json_extract(runtime.runtime_payload_json, '$.cwd'), '')
          END AS "runtimeCwd",
          threads.last_known_pr_json AS "lastKnownPr",
          sessions.active_turn_id IS NOT NULL
          OR COALESCE(sessions.status IN ('starting', 'running'), FALSE)
          OR COALESCE(runtime.status = 'starting', FALSE)
          OR (
            COALESCE(runtime.status = 'running', FALSE)
            AND NULLIF(TRIM(json_extract(runtime.runtime_payload_json, '$.activeTurnId')), '') IS NOT NULL
          ) OR EXISTS (
            SELECT 1 FROM projection_turns AS turns
            WHERE turns.thread_id = threads.thread_id
              AND turns.turn_id = threads.latest_turn_id AND turns.state = 'running'
          ) OR EXISTS (
            SELECT 1 FROM busy_delivery_threads AS deliveries
            WHERE deliveries.thread_id = threads.thread_id
          ) AS busy
        FROM projection_threads AS threads
        LEFT JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id AND projects.deleted_at IS NULL
        LEFT JOIN projection_thread_sessions AS sessions ON sessions.thread_id = threads.thread_id
        LEFT JOIN provider_session_runtime AS runtime ON runtime.thread_id = threads.thread_id
        WHERE threads.worktree_path IS NOT NULL
           OR threads.associated_worktree_path IS NOT NULL
           -- Project-root-only users are covered by the separate project query.
           OR (${includeImplicit ? 1 : 0} = 1 AND (
             threads.working_directory IS NOT NULL
             OR runtime.status IN ('starting', 'running')
           ))
        ORDER BY threads.created_at ASC, threads.thread_id ASC
      `,
  });

  const listManagedWorktreeProjectRoots = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ workspaceRoot: ProjectionProject.fields.workspaceRoot }),
    execute: () => sql`
      SELECT DISTINCT workspace_root AS "workspaceRoot"
      FROM projection_projects
      WHERE deleted_at IS NULL AND kind <> 'chat'
      ORDER BY workspace_root ASC
    `,
  });

  const listActiveSnoozedThreadRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionActiveSnoozedThreadRowSchema,
    execute: () =>
      sql`
        SELECT
          thread_id AS "threadId",
          snoozed_until AS "snoozedUntil"
        FROM projection_threads
        WHERE deleted_at IS NULL
          AND archived_at IS NULL
          AND snoozed_until IS NOT NULL
        ORDER BY created_at ASC, thread_id ASC
      `,
  });

  const listActiveUsageLimitRecoveryThreadRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionActiveUsageLimitRecoveryThreadRowSchema,
    execute: () =>
      sql`
        SELECT
          thread_id AS "threadId",
          usage_limit_recovery_json AS "usageLimitRecovery"
        FROM projection_threads
        WHERE deleted_at IS NULL
          AND archived_at IS NULL
          AND usage_limit_recovery_json IS NOT NULL
        ORDER BY created_at ASC, thread_id ASC
      `,
  });

  const listStaleInFlightThreadIdRows = SqlSchema.findAll({
    Request: StaleInFlightThreadLookupInput,
    Result: Schema.Struct({ threadId: ThreadId, observedAt: IsoDateTime }),
    execute: ({ updatedBefore, limit, after }) =>
      sql`
        WITH in_flight AS (
          SELECT
            threads.thread_id AS thread_id,
            MAX(
              COALESCE(sessions.updated_at, threads.updated_at),
              threads.updated_at,
              -- Ingestion stamps every runtime event here (throttled to ~15 s
              -- per thread), so a turn running a long command or subagent
              -- with no message updates still counts as observed.
              COALESCE(sessions.last_activity_at, threads.updated_at),
              COALESCE(
                (
                  SELECT MAX(messages.updated_at)
                  FROM projection_thread_messages AS messages
                  WHERE messages.thread_id = threads.thread_id
                    AND messages.turn_id IN (
                      sessions.active_turn_id,
                      json_extract(runtime.runtime_payload_json, '$.activeTurnId'),
                      CASE WHEN latest_turn.state = 'running' THEN latest_turn.turn_id END
                    )
                ),
                threads.updated_at
              )
            ) AS observed_at
          FROM projection_threads AS threads
          -- LEFT, not INNER: a thread whose runtime binding row was already
          -- removed is exactly the thread most likely to be stuck running with
          -- nothing left to settle it. Archived threads are included for the
          -- same reason - archiving does not stop a turn.
          LEFT JOIN provider_session_runtime AS runtime
            ON runtime.thread_id = threads.thread_id
          LEFT JOIN projection_thread_sessions AS sessions
            ON sessions.thread_id = threads.thread_id
          LEFT JOIN projection_turns AS latest_turn
            ON latest_turn.thread_id = threads.thread_id
           AND latest_turn.turn_id = threads.latest_turn_id
          WHERE threads.deleted_at IS NULL
            AND (
              (
                sessions.active_turn_id IS NOT NULL
                AND sessions.status <> 'error'
              )
              -- A lifecycle can be stranded before a provider turn id is bound.
              -- Keep stale starting/running sessions visible to the planner,
              -- which has a guarded abandoned-session recovery for this case.
              OR sessions.status IN ('starting', 'running')
              OR latest_turn.state = 'running'
              OR json_extract(runtime.runtime_payload_json, '$.activeTurnId') IS NOT NULL
            )
        )
        SELECT thread_id AS "threadId", observed_at AS "observedAt"
        FROM in_flight
        -- The message projection already advances on every assistant delta.
        -- Read activity only from turns that still appear in flight: a newer
        -- settled message can have a higher sequence while an older concurrent
        -- turn continues streaming.
        WHERE observed_at <= ${updatedBefore}
          AND (
            ${after?.observedAt ?? null} IS NULL
            OR observed_at > ${after?.observedAt ?? null}
            OR (
              observed_at = ${after?.observedAt ?? null}
              AND thread_id > ${after?.threadId ?? null}
            )
          )
        ORDER BY observed_at ASC, thread_id ASC
        LIMIT ${Math.max(1, Math.min(1_000, Math.floor(limit)))}
      `,
  });

  // Rank only identities before loading bodies. Sorting full tool outputs/text
  // makes SQLite copy the entire history into temporary b-trees before the cap.
  const listThreadMessageRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadMessageDbRowSchema,
    execute: () =>
      sql`
        SELECT
          message_id AS "messageId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          role,
          text,
          text_json AS "encodedText",
          ${selectMessageTextChunks(sql, "projection_thread_messages")},
          attachments_json AS "attachments",
          skills_json AS "skills",
          mentions_json AS "mentions",
          dispatch_mode AS "dispatchMode",
          dispatch_origin AS "dispatchOrigin",
          starts_new_turn AS "startsNewTurn",
          async_user_input_json AS "asyncUserInput",
          is_streaming AS "isStreaming",
          source,
          sequence,
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM (
          SELECT
            thread_id,
            message_id,
            ROW_NUMBER() OVER (
              PARTITION BY thread_id
              ORDER BY
                CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
                sequence DESC,
                created_at DESC,
                message_id DESC
            ) AS message_rank
          FROM projection_thread_messages
          WHERE ${liveThreadScope}
        ) AS ranks
        JOIN projection_thread_messages USING (thread_id, message_id)
        WHERE message_rank <= ${MAX_THREAD_MESSAGES}
        ORDER BY
          thread_id ASC,
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
          sequence ASC,
          created_at ASC,
          message_id ASC
      `,
  });

  const listThreadMessageSegmentRows = SqlSchema.findAll({
    Request: Schema.Array(Schema.Struct({ threadId: ThreadId, messageId: MessageId })),
    Result: ProjectionThreadMessageSegmentDbRow,
    execute: (messages) =>
      sql`
        SELECT
          segments.thread_id AS "threadId",
          segments.message_id AS "messageId",
          segments.sequence,
          segments.started_at AS "startedAt",
          ${selectSegmentEndedAt(sql, "segments")},
          segments.text,
          segments.text_json AS "encodedText",
          ${selectMessageTextChunks(sql, "segments", true)}
        FROM json_each(${JSON.stringify(messages)}) AS selected
        JOIN message_text_segments AS segments
          ON segments.thread_id = json_extract(selected.value, '$.threadId')
          AND segments.message_id = json_extract(selected.value, '$.messageId')
        ORDER BY segments.sequence ASC, segments.message_id ASC
      `,
  });

  // Fetch only segments belonging to the retained message window, including
  // both identity columns: provider message ids may repeat across threads.
  const loadMessageSegments = (
    messages: ReadonlyArray<ProjectionThreadMessageDbRow>,
    tracePrefix: string,
  ) =>
    messages.length === 0
      ? Effect.succeed<ReadonlyArray<ProjectionThreadMessageSegmentDbRow>>([])
      : listThreadMessageSegmentRows(
          messages.map(({ threadId, messageId }) => ({ threadId, messageId })),
        ).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${tracePrefix}:listMessageSegments:query`,
              `${tracePrefix}:listMessageSegments:decodeRows`,
            ),
          ),
        );

  const listThreadProposedPlanRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadProposedPlanDbRowSchema,
    execute: () =>
      sql`
        SELECT
          plan_id AS "planId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          plan_markdown AS "planMarkdown",
          implemented_at AS "implementedAt",
          implementation_thread_id AS "implementationThreadId",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM projection_thread_proposed_plans
        ORDER BY thread_id ASC, created_at ASC, plan_id ASC
      `,
  });

  // Tool activity is capped, but a failed turn's outcome is transcript history.
  // Keep its terminal events too, so cancellation/success can supersede errors.
  const turnFailureActivityPredicate = sql.literal(`
    kind = 'runtime.error'
    OR (kind = 'turn.completed' AND (
      tone = 'error' OR json_extract(payload_json, '$.state') = 'failed'
    ))
  `);
  const durableTurnFailureActivityScope = sql.literal(`
    kind IN ('runtime.error', 'turn.completed', 'turn.aborted')
    AND (ranked.thread_id, ranked.turn_id) IN (
      SELECT thread_id, turn_id FROM failure_turns
    )
  `);
  // Thread-detail window order, newest first. Time leads because `sequence` holds
  // two unrelated counters (see `window_rank`); the causal keys only break ties.
  const activityWindowOrderDesc = sql.literal(`
    created_at DESC,
    CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
    sequence DESC,
    CASE
      WHEN kind LIKE '%.started' THEN 0
      WHEN kind LIKE '%.completed' OR kind LIKE '%.resolved' THEN 2
      ELSE 1
    END DESC,
    activity_id DESC
  `);

  const listThreadActivityRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadActivityDbRowSchema,
    execute: () =>
      sql`
        WITH failure_turns AS MATERIALIZED (
          SELECT DISTINCT thread_id, turn_id
          FROM projection_thread_activities
          WHERE ${liveThreadScope}
            AND turn_id IS NOT NULL
            AND (${turnFailureActivityPredicate})
        ),
        -- Same single extraction as listThreadActivityRowsByThread (#1900).
        request_resolutions AS MATERIALIZED (
          SELECT
            thread_id,
            kind,
            sequence,
            created_at,
            activity_id,
            json_extract(payload_json, '$.requestId') AS request_id,
            lower(COALESCE(json_extract(payload_json, '$.detail'), '')) AS detail
          FROM projection_thread_activities
          WHERE ${liveThreadScope}
            AND kind IN (
              'approval.resolved',
              'provider.approval.respond.failed',
              'user-input.resolved',
              'provider.user-input.respond.failed'
            )
        )
        SELECT
          activity_id AS "activityId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          tone,
          kind,
          summary,
          COALESCE((
            SELECT CASE WHEN json_type(totals, '$.inputTokens') = 'integer'
              AND json_type(totals, '$.outputTokens') = 'integer'
              THEN json_patch(ranked.payload_json, json_object(
                'cumulativeUsage', json_object(
                  'inputTokens', json_extract(totals, '$.inputTokens'),
                  'outputTokens', json_extract(totals, '$.outputTokens'),
                  'cachedInputTokens', json_extract(totals, '$.cachedInputTokens'),
                  'cacheCreationInputTokens', json_extract(totals, '$.cacheWriteInputTokens')
                ),
                'usageSessionId', session_id
              )) END
            FROM (
              SELECT json_extract(event_json, '$.raw.payload.tokenUsage.total') AS totals,
                json_extract(event_json, '$.providerRefs.providerThreadId') ||
                CASE WHEN json_type(event_json, '$.lifecycleGeneration') = 'text'
                  THEN ':' || json_extract(event_json, '$.lifecycleGeneration') ELSE '' END AS session_id
              FROM provider_runtime_events
              WHERE event_id = ranked.activity_id AND thread_id = ranked.thread_id
                AND ranked.kind = 'context-window.updated'
                AND json_extract(event_json, '$.provider') = 'codex'
            )
          ), ranked.payload_json) AS "payload",
          sequence,
          created_at AS "createdAt"
        FROM (
          SELECT
            thread_id,
            activity_id,
            ROW_NUMBER() OVER (
              PARTITION BY thread_id
              ORDER BY
                CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
                sequence DESC,
                created_at DESC,
                activity_id DESC
            ) AS activity_rank
          FROM projection_thread_activities
          WHERE ${liveThreadScope}
        ) AS ranks
        JOIN projection_thread_activities AS ranked USING (thread_id, activity_id)
        WHERE activity_rank <= ${MAX_SNAPSHOT_THREAD_ACTIVITIES}
          OR (${durableTurnFailureActivityScope})
          OR (
            kind IN ('approval.requested', 'user-input.requested')
            AND json_extract(payload_json, '$.requestId') IS NOT NULL
            AND NOT EXISTS (
              SELECT 1
              FROM request_resolutions AS later
              WHERE later.thread_id = ranked.thread_id
                AND later.request_id = json_extract(ranked.payload_json, '$.requestId')
                AND (
                  (ranked.kind = 'approval.requested' AND later.kind = 'approval.resolved')
                  OR (
                    ranked.kind = 'approval.requested'
                    AND later.kind = 'provider.approval.respond.failed'
                    AND (
                      later.detail LIKE
                        '%stale pending approval request%'
                      OR later.detail LIKE
                        '%unknown pending approval request%'
                      OR later.detail LIKE
                        '%unknown pending permission request%'
                    )
                  )
                  OR (ranked.kind = 'user-input.requested' AND later.kind = 'user-input.resolved')
                  OR (
                    ranked.kind = 'user-input.requested'
                    AND later.kind = 'provider.user-input.respond.failed'
                    AND (
                      later.detail LIKE
                        '%stale pending user-input request%'
                      OR later.detail LIKE
                        '%unknown pending user-input request%'
                    )
                  )
                )
                AND (
                  CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END >
                    CASE WHEN ranked.sequence IS NULL THEN 0 ELSE 1 END
                  OR (
                    CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END =
                      CASE WHEN ranked.sequence IS NULL THEN 0 ELSE 1 END
                    AND COALESCE(later.sequence, -1) > COALESCE(ranked.sequence, -1)
                  )
                  OR (
                    CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END =
                      CASE WHEN ranked.sequence IS NULL THEN 0 ELSE 1 END
                    AND COALESCE(later.sequence, -1) = COALESCE(ranked.sequence, -1)
                    AND later.created_at > ranked.created_at
                  )
                  OR (
                    CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END =
                      CASE WHEN ranked.sequence IS NULL THEN 0 ELSE 1 END
                    AND COALESCE(later.sequence, -1) = COALESCE(ranked.sequence, -1)
                    AND later.created_at = ranked.created_at
                    AND later.activity_id > ranked.activity_id
                  )
                )
            )
          )
        ORDER BY
          thread_id ASC,
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
          sequence ASC,
          created_at ASC,
          activity_id ASC
      `,
  });

  const listCheckpointRevertLifecycleActivityRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadActivityDbRowSchema,
    execute: () =>
      sql`
        SELECT
          activity_id AS "activityId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          tone,
          kind,
          summary,
          payload_json AS "payload",
          sequence,
          created_at AS "createdAt"
        FROM (
          SELECT
            thread_id,
            activity_id,
            ROW_NUMBER() OVER (
              PARTITION BY thread_id
              ORDER BY
                CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
                sequence DESC,
                created_at DESC,
                activity_id DESC
            ) AS activity_rank
          FROM projection_thread_activities
          WHERE kind IN (
            'checkpoint.revert.started',
            'checkpoint.revert.succeeded',
            'checkpoint.revert.failed'
          )
        ) AS ranks
        JOIN projection_thread_activities AS ranked USING (thread_id, activity_id)
        WHERE activity_rank = 1
        ORDER BY thread_id ASC
      `,
  });

  const listPendingInteractionRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: OrchestrationPendingInteraction,
    execute: () => sql`
      SELECT
        interaction_kind AS "interactionKind",
        request_id AS "requestId",
        thread_id AS "threadId",
        turn_id AS "turnId",
        lifecycle_generation AS "lifecycleGeneration",
        status,
        decision,
        response_command_id AS "responseCommandId",
        response_requested_at AS "responseRequestedAt",
        created_at AS "createdAt",
        resolved_at AS "resolvedAt"
      FROM projection_pending_interactions
      WHERE status <> 'confirmed'
      ORDER BY thread_id ASC, created_at ASC, interaction_kind ASC, request_id ASC
    `,
  });

  const listThreadSessionRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadSessionDbRowSchema,
    execute: () =>
      sql`
        SELECT
          thread_id AS "threadId",
          status,
          provider_name AS "providerName",
          provider_instance_id AS "providerInstanceId",
          supports_native_turn_steering AS "supportsNativeTurnSteering",
          provider_session_id AS "providerSessionId",
          provider_thread_id AS "providerThreadId",
          runtime_mode AS "runtimeMode",
          active_turn_id AS "activeTurnId",
          last_error AS "lastError",
          last_activity_at AS "lastActivityAt",
          last_progress_at AS "lastProgressAt",
          updated_at AS "updatedAt"
        FROM projection_thread_sessions
        ORDER BY thread_id ASC
      `,
  });

  const listCheckpointRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionCheckpointDbRowSchema,
    execute: () =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          checkpoint_turn_count AS "checkpointTurnCount",
          checkpoint_ref AS "checkpointRef",
          checkpoint_status AS "status",
          checkpoint_files_json AS "files",
          assistant_message_id AS "assistantMessageId",
          COALESCE(completed_at, started_at, requested_at) AS "completedAt"
        FROM projection_turns
        -- Client hydration keeps live turn selectors after reload/reconnect;
        -- command and Undo contexts use the completed-only per-thread default.
        WHERE checkpoint_turn_count IS NOT NULL
          AND (completed_at IS NOT NULL
            OR (checkpoint_status = 'missing' AND checkpoint_ref LIKE 'provider-diff:%'))
        ORDER BY thread_id ASC, checkpoint_turn_count ASC
      `,
  });

  // Seek one turn per thread using the existing (thread_id, requested_at) index.
  // Keep the history timestamp as a scalar aggregate instead of decoding every
  // historical turn merely to discard it in collectProjectedLatestTurns.
  const listLatestTurnRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionLatestTurnDbRowSchema,
    execute: () =>
      sql`
        SELECT
          latest.thread_id AS "threadId",
          latest.turn_id AS "turnId",
          latest.state,
          latest.requested_at AS "requestedAt",
          latest.started_at AS "startedAt",
          latest.completed_at AS "completedAt",
          latest.pending_message_id AS "pendingMessageId",
          latest.assistant_message_id AS "assistantMessageId",
          latest.source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          latest.source_proposed_plan_id AS "sourceProposedPlanId",
          (
            SELECT MAX(MAX(
              requested_at,
              COALESCE(started_at, requested_at),
              COALESCE(completed_at, requested_at)
            ))
            FROM projection_turns
            WHERE turn_id IS NOT NULL
          ) AS "historyUpdatedAt"
        FROM projection_threads AS threads
        JOIN projection_turns AS latest ON latest.row_id = (
          SELECT row_id
          FROM projection_turns
          WHERE thread_id = threads.thread_id AND turn_id IS NOT NULL
          ORDER BY requested_at DESC, turn_id DESC
          LIMIT 1
        )
        WHERE threads.deleted_at IS NULL
        ORDER BY latest.thread_id ASC
      `,
  });

  const listProjectionStateRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionStateDbRowSchema,
    execute: () =>
      sql`
        SELECT
          projector,
          last_applied_sequence AS "lastAppliedSequence",
          updated_at AS "updatedAt"
        FROM projection_state
      `,
  });

  const readEmptyProjectShellRepair = SqlSchema.findOne({
    Request: Schema.Void,
    Result: EmptyProjectShellRepairRowSchema,
    execute: () =>
      sql`
        SELECT EXISTS (
          SELECT 1
          FROM orchestration_events AS created
          WHERE created.aggregate_kind = 'project'
            AND created.event_type = 'project.created'
            AND NOT EXISTS (
              SELECT 1
              FROM orchestration_events AS deleted
              WHERE deleted.aggregate_kind = 'project'
                AND deleted.stream_id = created.stream_id
                AND deleted.event_type = 'project.deleted'
                AND deleted.sequence > created.sequence
            )
        ) AS required
      `,
  });

  const readThreadEventExists = SqlSchema.findOne({
    Request: Schema.Void,
    Result: Schema.Struct({ exists: Schema.Number }),
    execute: () => sql`
      SELECT EXISTS (
        SELECT 1 FROM orchestration_events WHERE aggregate_kind = 'thread'
      ) AS "exists"
    `,
  });

  // Cheap targeted reads avoid hydrating the full snapshot for startup and diff lookups.
  const readProjectionCounts = SqlSchema.findOne({
    Request: Schema.Void,
    Result: ProjectionCountsRowSchema,
    execute: () =>
      sql`
        SELECT
          (SELECT COUNT(*) FROM projection_projects) AS "projectCount",
          (SELECT COUNT(*) FROM projection_threads) AS "threadCount"
      `,
  });

  const getActiveProjectRowByWorkspaceRoot = SqlSchema.findOneOption({
    Request: WorkspaceRootLookupInput,
    Result: ProjectionProjectLookupRowSchema,
    execute: ({ workspaceRoot }) =>
      sql`
        SELECT
          project_id AS "projectId",
          kind,
          title,
          workspace_root AS "workspaceRoot",
          default_model_selection_json AS "defaultModelSelection",
          scripts_json AS "scripts",
          is_pinned AS "isPinned",
          space_id AS "spaceId",
          additional_folders_json AS "additionalFolders",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          deleted_at AS "deletedAt"
        FROM projection_projects
        WHERE workspace_root = ${workspaceRoot}
          AND deleted_at IS NULL
        ORDER BY CASE kind WHEN 'project' THEN 0 ELSE 1 END, created_at ASC, project_id ASC
        LIMIT 1
      `,
  });

  const getSpaceRowById = SqlSchema.findOneOption({
    Request: SpaceIdLookupInput,
    Result: ProjectionSpace,
    execute: ({ spaceId }) =>
      sql`
        SELECT
          space_id AS "spaceId",
          name,
          icon,
          sort_order AS "sortOrder",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          deleted_at AS "deletedAt"
        FROM projection_spaces
        WHERE space_id = ${spaceId}
          AND deleted_at IS NULL
        LIMIT 1
      `,
  });

  const getFirstActiveThreadIdByProject = SqlSchema.findOneOption({
    Request: ProjectIdLookupInput,
    Result: ProjectionThreadIdLookupRowSchema,
    execute: ({ projectId }) =>
      sql`
        SELECT
          thread_id AS "threadId"
        FROM projection_threads
        WHERE project_id = ${projectId}
          AND deleted_at IS NULL
        ORDER BY created_at ASC, thread_id ASC
        LIMIT 1
      `,
  });

  const getProjectRowById = SqlSchema.findOneOption({
    Request: ProjectIdLookupInput,
    Result: ProjectionProjectLookupRowSchema,
    execute: ({ projectId }) =>
      sql`
        SELECT
          project_id AS "projectId",
          kind,
          title,
          workspace_root AS "workspaceRoot",
          default_model_selection_json AS "defaultModelSelection",
          scripts_json AS "scripts",
          is_pinned AS "isPinned",
          space_id AS "spaceId",
          additional_folders_json AS "additionalFolders",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          deleted_at AS "deletedAt"
        FROM projection_projects
        WHERE project_id = ${projectId}
          AND deleted_at IS NULL
        LIMIT 1
      `,
  });

  const listProjectRowsByIds = SqlSchema.findAll({
    Request: ProjectIdsLookupInput,
    Result: ProjectionProjectLookupRowSchema,
    execute: ({ projectIds }) =>
      sql`
        SELECT
          project_id AS "projectId",
          kind,
          title,
          workspace_root AS "workspaceRoot",
          default_model_selection_json AS "defaultModelSelection",
          scripts_json AS "scripts",
          is_pinned AS "isPinned",
          space_id AS "spaceId",
          additional_folders_json AS "additionalFolders",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          deleted_at AS "deletedAt"
        FROM projection_projects
        WHERE deleted_at IS NULL
          AND project_id IN ${sql.in(projectIds)}
      `,
  });

  // Deliberately NOT filtered by `deleted_at`. Every other thread lookup here
  // hides soft-deleted rows, but `thread.create` is decided against the
  // tombstone-inclusive command read model: a thread id stays bound to its
  // aggregate forever. A caller that gates creation on an active-only lookup
  // would keep re-creating a soft-deleted thread and be rejected every time.
  const getAnyThreadIdRowById = SqlSchema.findOneOption({
    Request: ThreadIdLookupInput,
    Result: ProjectionThreadIdLookupRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId"
        FROM projection_threads
        WHERE thread_id = ${threadId}
        LIMIT 1
      `,
  });

  const getThreadRowById = SqlSchema.findOneOption({
    Request: ThreadIdLookupInput,
    Result: ProjectionThreadDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          env_mode AS "envMode",
          branch,
          worktree_path AS "worktreePath",
          working_directory AS "workingDirectory",
          associated_worktree_path AS "associatedWorktreePath",
          associated_worktree_branch AS "associatedWorktreeBranch",
          associated_worktree_ref AS "associatedWorktreeRef",
          create_branch_flow_completed AS "createBranchFlowCompleted",
          is_pinned AS "isPinned",
          pinned_messages_json AS "pinnedMessages",
          notes,
          goal,
          goal_started_at AS "goalStartedAt",
          goal_paused_at AS "goalPausedAt",
          goal_achievements_json AS "goalAchievements",
          parent_thread_id AS "parentThreadId",
          creation_source AS "creationSource",
          source_thread_id AS "sourceThreadId",
          source_turn_id AS "sourceTurnId",
          parallel_run_json AS "parallelRun",
          gateway_operation_id AS "gatewayOperationId",
          gateway_operation_index AS "gatewayOperationIndex",
          subagent_agent_id AS "subagentAgentId",
          subagent_nickname AS "subagentNickname",
          subagent_role AS "subagentRole",
          fork_source_thread_id AS "forkSourceThreadId",
          fork_source_message_id AS "forkSourceMessageId",
          sidechat_source_thread_id AS "sidechatSourceThreadId",
          sidechat_context_json AS "sidechatContext",
          sidechat_last_activity_at AS "sidechatLastActivityAt",
          sidechat_expired_at AS "sidechatExpiredAt",
          last_known_pr_json AS "lastKnownPr",
          pull_requests_json AS "pullRequests",
          latest_turn_id AS "latestTurnId",
          handoff_json AS "handoff",
          ${projectImportProvenance} AS "isProjectImport",
          claude_cache_review_json AS "claudeCacheReview",
          latest_user_message_at AS "latestUserMessageAt",
          latest_human_message_at AS "latestHumanMessageAt",
          pending_approval_count AS "pendingApprovalCount",
          pending_user_input_count AS "pendingUserInputCount",
          has_actionable_proposed_plan AS "hasActionableProposedPlan",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          archived_at AS "archivedAt",
          settled_at AS "settledAt",
          usage_limit_recovery_source_json AS "usageLimitRecoverySource",
          usage_limit_recovery_json AS "usageLimitRecovery",
          usage_limit_recovery_cancelled_at AS "usageLimitRecoveryCancelledAt",
          usage_limit_recovery_cancelled_turn_id AS "usageLimitRecoveryCancelledTurnId",
          usage_limit_recovery_last_reset_at AS "usageLimitRecoveryLastResetAt",
          snoozed_until AS "snoozedUntil",
          snooze_reminder_at AS "snoozeReminderAt",
          deleted_at AS "deletedAt"
        FROM projection_threads
        WHERE thread_id = ${threadId}
          AND deleted_at IS NULL
        LIMIT 1
      `,
  });

  const getSyntheticSubagentParentThreadRow = SqlSchema.findOneOption({
    Request: SyntheticSubagentParentLookupInput,
    Result: ProjectionThreadDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          env_mode AS "envMode",
          branch,
          worktree_path AS "worktreePath",
          working_directory AS "workingDirectory",
          associated_worktree_path AS "associatedWorktreePath",
          associated_worktree_branch AS "associatedWorktreeBranch",
          associated_worktree_ref AS "associatedWorktreeRef",
          create_branch_flow_completed AS "createBranchFlowCompleted",
          is_pinned AS "isPinned",
          pinned_messages_json AS "pinnedMessages",
          notes,
          goal,
          goal_started_at AS "goalStartedAt",
          goal_paused_at AS "goalPausedAt",
          goal_achievements_json AS "goalAchievements",
          parent_thread_id AS "parentThreadId",
          creation_source AS "creationSource",
          source_thread_id AS "sourceThreadId",
          source_turn_id AS "sourceTurnId",
          parallel_run_json AS "parallelRun",
          gateway_operation_id AS "gatewayOperationId",
          gateway_operation_index AS "gatewayOperationIndex",
          subagent_agent_id AS "subagentAgentId",
          subagent_nickname AS "subagentNickname",
          subagent_role AS "subagentRole",
          fork_source_thread_id AS "forkSourceThreadId",
          fork_source_message_id AS "forkSourceMessageId",
          sidechat_source_thread_id AS "sidechatSourceThreadId",
          sidechat_context_json AS "sidechatContext",
          sidechat_last_activity_at AS "sidechatLastActivityAt",
          sidechat_expired_at AS "sidechatExpiredAt",
          last_known_pr_json AS "lastKnownPr",
          pull_requests_json AS "pullRequests",
          latest_turn_id AS "latestTurnId",
          handoff_json AS "handoff",
          ${projectImportProvenance} AS "isProjectImport",
          claude_cache_review_json AS "claudeCacheReview",
          latest_user_message_at AS "latestUserMessageAt",
          latest_human_message_at AS "latestHumanMessageAt",
          pending_approval_count AS "pendingApprovalCount",
          pending_user_input_count AS "pendingUserInputCount",
          has_actionable_proposed_plan AS "hasActionableProposedPlan",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          archived_at AS "archivedAt",
          settled_at AS "settledAt",
          usage_limit_recovery_source_json AS "usageLimitRecoverySource",
          usage_limit_recovery_json AS "usageLimitRecovery",
          usage_limit_recovery_cancelled_at AS "usageLimitRecoveryCancelledAt",
          usage_limit_recovery_cancelled_turn_id AS "usageLimitRecoveryCancelledTurnId",
          usage_limit_recovery_last_reset_at AS "usageLimitRecoveryLastResetAt",
          snoozed_until AS "snoozedUntil",
          snooze_reminder_at AS "snoozeReminderAt",
          deleted_at AS "deletedAt"
        FROM projection_threads
        WHERE ${threadId} LIKE ('subagent:' || thread_id || ':%')
          AND deleted_at IS NULL
        ORDER BY length(thread_id) DESC, created_at ASC, thread_id ASC
        LIMIT 1
      `,
  });

  const listThreadMessageRowsByThread = SqlSchema.findAll({
    Request: ThreadMessagesByThreadLookupInput,
    Result: ProjectionThreadMessageDbRowSchema,
    execute: ({ threadId, maxMessages }) =>
      sql`
        SELECT
          message_id AS "messageId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          role,
          text,
          text_json AS "encodedText",
          ${selectMessageTextChunks(sql, "projection_thread_messages")},
          attachments_json AS "attachments",
          skills_json AS "skills",
          mentions_json AS "mentions",
          dispatch_mode AS "dispatchMode",
          dispatch_origin AS "dispatchOrigin",
          starts_new_turn AS "startsNewTurn",
          async_user_input_json AS "asyncUserInput",
          is_streaming AS "isStreaming",
          source,
          sequence,
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM (
          SELECT
            thread_id,
            message_id
          FROM projection_thread_messages
          WHERE thread_id = ${threadId}
          ORDER BY sequence DESC, created_at DESC, message_id DESC
          LIMIT CASE
            WHEN ${maxMessages} IS NULL THEN -1
            ELSE MAX(0, CAST(${maxMessages} AS INTEGER))
          END
        ) AS tail
        JOIN projection_thread_messages USING (thread_id, message_id)
        WHERE thread_id = ${threadId}
        ORDER BY
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
          sequence ASC,
          created_at ASC,
          message_id ASC
      `,
  });

  const listThreadProposedPlanRowsByThread = SqlSchema.findAll({
    Request: ThreadIdLookupInput,
    Result: ProjectionThreadProposedPlanDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          plan_id AS "planId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          plan_markdown AS "planMarkdown",
          implemented_at AS "implementedAt",
          implementation_thread_id AS "implementationThreadId",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM projection_thread_proposed_plans
        WHERE thread_id = ${threadId}
        ORDER BY created_at ASC, plan_id ASC
      `,
  });

  const listThreadActivityRowsByThread = SqlSchema.findAll({
    Request: ThreadIdLookupInput,
    Result: ProjectionThreadActivityDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        WITH failure_turns AS MATERIALIZED (
          SELECT DISTINCT thread_id, turn_id
          FROM projection_thread_activities
          WHERE thread_id = ${threadId}
            AND turn_id IS NOT NULL
            AND (${turnFailureActivityPredicate})
        ),
        ranked AS MATERIALIZED (
          SELECT
            thread_id,
            activity_id,
            turn_id,
            ROW_NUMBER() OVER (
              PARTITION BY thread_id
              ORDER BY
                CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
                sequence DESC,
                created_at DESC,
                CASE
                  WHEN kind LIKE '%.started' THEN 0
                  WHEN kind LIKE '%.completed' OR kind LIKE '%.resolved' THEN 2
                  ELSE 1
                END DESC,
                activity_id DESC
            ) AS activity_rank,
            -- The window keeps the newest rows by time. activity_rank orders by
            -- sequence, which mixes two counters: provider rows carry the runtime
            -- journal sequence, server-created rows their orchestration event
            -- sequence. The runtime counter runs ahead, so a server-created row
            -- (a thread-created recap, a delegated-task notice) ranked as if it
            -- were older than it is and fell out of long threads' window.
            ROW_NUMBER() OVER (
              PARTITION BY thread_id
              ORDER BY ${activityWindowOrderDesc}
            ) AS window_rank
          FROM projection_thread_activities
          WHERE thread_id = ${threadId}
        ),
        cutoff_turn AS (
          SELECT turn_id AS cutoff_turn_id
          FROM ranked
          WHERE window_rank = ${MAX_THREAD_DETAIL_ACTIVITIES}
        ),
        cutoff_turn_state AS (
          SELECT
            cutoff_turn_id,
            EXISTS (
              SELECT 1
              FROM ranked
              WHERE window_rank > ${MAX_THREAD_DETAIL_ACTIVITIES}
                AND turn_id = cutoff_turn_id
            ) AS is_split,
            EXISTS (
              SELECT 1
              FROM ranked
              WHERE window_rank < ${MAX_THREAD_DETAIL_ACTIVITIES}
                AND turn_id IS NOT cutoff_turn_id
            ) AS has_newer_turn
          FROM cutoff_turn
        ),
        -- Resolve the newest task state and the newest value of each task
        -- patch field in one pass. Per-row NOT EXISTS lookups re-scanned the
        -- whole thread for every task row and stalled long-lived threads.
        task_activities AS MATERIALIZED (
          SELECT
            ranked.activity_id,
            ranked.activity_rank,
            activity.kind,
            activity.payload_json,
            json_extract(activity.payload_json, '$.taskId') AS task_id
          FROM ranked
          JOIN projection_thread_activities AS activity USING (thread_id, activity_id)
          WHERE activity.kind IN ('task.updated', 'task.progress', 'task.completed')
        ),
        latest_task_states AS MATERIALIZED (
          SELECT activity_id
          FROM (
            SELECT
              activity_id,
              activity_rank,
              MIN(activity_rank) OVER (PARTITION BY task_id) AS newest_rank
            FROM task_activities
            WHERE kind IN ('task.updated', 'task.completed') AND task_id IS NOT NULL
          )
          WHERE activity_rank = newest_rank
        ),
        latest_task_patches AS MATERIALIZED (
          SELECT DISTINCT activity_id
          FROM (
            SELECT
              task.activity_id,
              task.activity_rank,
              patch.key,
              MIN(task.activity_rank) OVER (PARTITION BY task.task_id, patch.key) AS newest_rank
            FROM task_activities AS task, json_each(task.payload_json) AS patch
            WHERE task.task_id IS NOT NULL
          )
          WHERE key != 'taskId' AND activity_rank = newest_rank
        ),
        -- Only the newest turn task list and background task snapshot survive
        -- outside the window. Rank them once instead of probing every row.
        latest_singletons AS MATERIALIZED (
          SELECT
            MIN(CASE WHEN activity.kind = 'turn.tasks.updated' THEN ranked.activity_rank END)
              AS tasks_rank,
            MIN(CASE
              WHEN activity.kind = 'runtime.warning'
                AND json_extract(activity.payload_json, '$.nativeEventType') = 'background_tasks_changed'
              THEN ranked.activity_rank
            END) AS background_tasks_rank
          FROM ranked
          JOIN projection_thread_activities AS activity USING (thread_id, activity_id)
          WHERE activity.kind IN ('turn.tasks.updated', 'runtime.warning')
        ),
        -- Requests outside the window stay visible until resolved. Extract the
        -- resolutions once: a per-request scan of the whole thread was
        -- quadratic and stalled long-lived threads (#1900).
        request_resolutions AS MATERIALIZED (
          SELECT
            kind,
            sequence,
            created_at,
            activity_id,
            json_extract(payload_json, '$.requestId') AS request_id,
            lower(COALESCE(json_extract(payload_json, '$.detail'), '')) AS detail
          FROM projection_thread_activities
          WHERE thread_id = ${threadId}
            AND kind IN (
              'approval.resolved',
              'provider.approval.respond.failed',
              'user-input.resolved',
              'provider.user-input.respond.failed'
            )
        )
        SELECT
          activity_id AS "activityId",
          thread_id AS "threadId",
          ranked.turn_id AS "turnId",
          tone,
          kind,
          summary,
          COALESCE((
            SELECT CASE WHEN json_type(totals, '$.inputTokens') = 'integer'
              AND json_type(totals, '$.outputTokens') = 'integer'
              THEN json_patch(activity.payload_json, json_object(
                'cumulativeUsage', json_object(
                  'inputTokens', json_extract(totals, '$.inputTokens'),
                  'outputTokens', json_extract(totals, '$.outputTokens'),
                  'cachedInputTokens', json_extract(totals, '$.cachedInputTokens'),
                  'cacheCreationInputTokens', json_extract(totals, '$.cacheWriteInputTokens')
                ),
                'usageSessionId', session_id
              )) END
            FROM (
              SELECT json_extract(event_json, '$.raw.payload.tokenUsage.total') AS totals,
                json_extract(event_json, '$.providerRefs.providerThreadId') ||
                CASE WHEN json_type(event_json, '$.lifecycleGeneration') = 'text'
                  THEN ':' || json_extract(event_json, '$.lifecycleGeneration') ELSE '' END AS session_id
              FROM provider_runtime_events
              WHERE event_id = ranked.activity_id AND thread_id = ranked.thread_id
                AND activity.kind = 'context-window.updated'
                AND json_extract(event_json, '$.provider') = 'codex'
            )
          ), activity.payload_json) AS "payload",
          sequence,
          -- Server-created activities store the orchestration event sequence
          -- of their own append event; provider activities keep the runtime
          -- sequence. Tell clients which counter they got.
          CASE WHEN activity.sequence IS NOT NULL AND EXISTS (
            SELECT 1
            FROM orchestration_events AS appended
            WHERE appended.sequence = activity.sequence
              AND appended.event_type = 'thread.activity-appended'
              AND json_extract(appended.payload_json, '$.activity.id') = activity.activity_id
              AND json_extract(appended.payload_json, '$.activity.sequence') IS NULL
          ) THEN 'orchestration' END AS "sequenceSource",
          created_at AS "createdAt"
        FROM ranked
        JOIN projection_thread_activities AS activity USING (thread_id, activity_id)
        WHERE thread_id = ${threadId}
          AND (
            (${durableTurnFailureActivityScope})
            OR
            (
              window_rank <= ${MAX_THREAD_DETAIL_ACTIVITIES}
              -- Drop a split oldest turn instead of extending the query beyond
              -- its cap. If one turn fills the entire window, retain the raw
              -- capped tail so an oversized turn does not hide all activity.
              AND NOT (
                EXISTS (SELECT 1 FROM cutoff_turn_state)
                AND (SELECT cutoff_turn_id FROM cutoff_turn_state) IS NOT NULL
                AND ranked.turn_id IS NOT NULL
                AND ranked.turn_id = (SELECT cutoff_turn_id FROM cutoff_turn_state)
                AND (SELECT is_split FROM cutoff_turn_state)
                AND (SELECT has_newer_turn FROM cutoff_turn_state)
              )
            )
            -- Task state outlives the transcript window. Keep ownership and
            -- workflow launch fields even when later updates are only patches.
            -- Reuse the causal rank so equal-time terminal events are not
            -- displaced by earlier updates with lexically larger random IDs.
            OR (activity.kind = 'task.started' AND json_type(activity.payload_json, '$.taskId') = 'text')
            OR (activity.kind IN ('task.updated', 'task.completed')
              AND json_type(activity.payload_json, '$.taskId') = 'text'
              AND ranked.activity_id IN (SELECT activity_id FROM latest_task_states))
            OR (activity.kind IN ('task.updated', 'task.progress')
              AND json_type(activity.payload_json, '$.taskId') = 'text'
              AND ranked.activity_id IN (SELECT activity_id FROM latest_task_patches))
            OR (activity.kind = 'turn.tasks.updated'
              AND ranked.activity_rank = (SELECT tasks_rank FROM latest_singletons))
            OR (activity.kind = 'runtime.warning'
              AND json_extract(activity.payload_json, '$.nativeEventType') = 'background_tasks_changed'
              AND ranked.activity_rank = (SELECT background_tasks_rank FROM latest_singletons))
            OR (
              kind IN ('approval.requested', 'user-input.requested')
              AND json_extract(payload_json, '$.requestId') IS NOT NULL
              AND NOT EXISTS (
                SELECT 1
                FROM request_resolutions AS later
                WHERE later.request_id = json_extract(activity.payload_json, '$.requestId')
                  AND (
                    (activity.kind = 'approval.requested' AND later.kind = 'approval.resolved')
                    OR (
                      activity.kind = 'approval.requested'
                      AND later.kind = 'provider.approval.respond.failed'
                      AND (
                        later.detail LIKE
                          '%stale pending approval request%'
                        OR later.detail LIKE
                          '%unknown pending approval request%'
                        OR later.detail LIKE
                          '%unknown pending permission request%'
                      )
                    )
                    OR (activity.kind = 'user-input.requested' AND later.kind = 'user-input.resolved')
                    OR (
                      activity.kind = 'user-input.requested'
                      AND later.kind = 'provider.user-input.respond.failed'
                      AND (
                        later.detail LIKE
                          '%stale pending user-input request%'
                        OR later.detail LIKE
                          '%unknown pending user-input request%'
                      )
                    )
                  )
                  AND (
                    CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END >
                      CASE WHEN activity.sequence IS NULL THEN 0 ELSE 1 END
                    OR (
                      CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END =
                        CASE WHEN activity.sequence IS NULL THEN 0 ELSE 1 END
                      AND COALESCE(later.sequence, -1) > COALESCE(activity.sequence, -1)
                    )
                    OR (
                      CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END =
                        CASE WHEN activity.sequence IS NULL THEN 0 ELSE 1 END
                      AND COALESCE(later.sequence, -1) = COALESCE(activity.sequence, -1)
                      AND later.created_at > activity.created_at
                    )
                    OR (
                      CASE WHEN later.sequence IS NULL THEN 0 ELSE 1 END =
                        CASE WHEN activity.sequence IS NULL THEN 0 ELSE 1 END
                      AND COALESCE(later.sequence, -1) = COALESCE(activity.sequence, -1)
                      AND later.created_at = activity.created_at
                      AND later.activity_id > ranked.activity_id
                    )
                  )
              )
            )
          )
        -- Oldest first in the window's own order, so a client that trims its
        -- oldest rows trims by time rather than by a mixed sequence.
        ORDER BY ranked.window_rank DESC
      `,
  });

  const listPendingInteractionRowsByThread = SqlSchema.findAll({
    Request: ThreadIdLookupInput,
    Result: OrchestrationPendingInteraction,
    execute: ({ threadId }) => sql`
      SELECT
        interaction_kind AS "interactionKind",
        request_id AS "requestId",
        thread_id AS "threadId",
        turn_id AS "turnId",
        lifecycle_generation AS "lifecycleGeneration",
        status,
        decision,
        response_command_id AS "responseCommandId",
        response_requested_at AS "responseRequestedAt",
        created_at AS "createdAt",
        resolved_at AS "resolvedAt"
      FROM projection_pending_interactions
      WHERE thread_id = ${threadId}
        AND status <> 'confirmed'
      ORDER BY created_at ASC, interaction_kind ASC, request_id ASC
    `,
  });

  const ThreadIdsLookupInput = Schema.Struct({ threadIds: Schema.Array(ThreadId) });

  // Match the candidate query's in-flight turn scope, including a turn that is
  // still present only in the durable runtime binding. One optional batch read
  // keeps the normal shell path cheap and avoids per-thread reconciliation reads.
  const listLatestThreadMessageActivityRows = SqlSchema.findAll({
    Request: ThreadIdsLookupInput,
    Result: ProjectionThreadActivityTimestampRowSchema,
    execute: ({ threadIds }) =>
      sql`
        SELECT
          messages.thread_id AS "threadId",
          MAX(messages.updated_at) AS "updatedAt"
        FROM projection_threads AS threads
        LEFT JOIN projection_thread_sessions AS sessions
          ON sessions.thread_id = threads.thread_id
        LEFT JOIN provider_session_runtime AS runtime
          ON runtime.thread_id = threads.thread_id
        LEFT JOIN projection_turns AS latest_turn
          ON latest_turn.thread_id = threads.thread_id
         AND latest_turn.turn_id = threads.latest_turn_id
        -- Keep message lookup after the small owner set so SQLite can bind
        -- both thread_id and the in-flight turn IDs before reading the index.
        CROSS JOIN projection_thread_messages AS messages
        WHERE threads.thread_id IN ${sql.in(threadIds)}
          AND messages.thread_id = threads.thread_id
          AND threads.deleted_at IS NULL
          AND messages.turn_id IN (
            sessions.active_turn_id,
            json_extract(runtime.runtime_payload_json, '$.activeTurnId'),
            CASE WHEN latest_turn.state = 'running' THEN latest_turn.turn_id END
          )
        GROUP BY threads.thread_id
      `,
  });

  const countThreadMessageRows = SqlSchema.findOne({
    Request: ThreadIdLookupInput,
    Result: Schema.Struct({ count: Schema.Number }),
    execute: ({ threadId }) =>
      sql`
        SELECT COUNT(*) AS count
        FROM projection_thread_messages
        WHERE thread_id = ${threadId}
      `,
  });

  const listThreadRowsByIds = SqlSchema.findAll({
    Request: ThreadIdsLookupInput,
    Result: ProjectionThreadDbRowSchema,
    execute: ({ threadIds }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          env_mode AS "envMode",
          branch,
          worktree_path AS "worktreePath",
          working_directory AS "workingDirectory",
          associated_worktree_path AS "associatedWorktreePath",
          associated_worktree_branch AS "associatedWorktreeBranch",
          associated_worktree_ref AS "associatedWorktreeRef",
          create_branch_flow_completed AS "createBranchFlowCompleted",
          is_pinned AS "isPinned",
          pinned_messages_json AS "pinnedMessages",
          notes,
          goal,
          goal_started_at AS "goalStartedAt",
          goal_paused_at AS "goalPausedAt",
          goal_achievements_json AS "goalAchievements",
          parent_thread_id AS "parentThreadId",
          creation_source AS "creationSource",
          source_thread_id AS "sourceThreadId",
          source_turn_id AS "sourceTurnId",
          parallel_run_json AS "parallelRun",
          gateway_operation_id AS "gatewayOperationId",
          gateway_operation_index AS "gatewayOperationIndex",
          subagent_agent_id AS "subagentAgentId",
          subagent_nickname AS "subagentNickname",
          subagent_role AS "subagentRole",
          fork_source_thread_id AS "forkSourceThreadId",
          fork_source_message_id AS "forkSourceMessageId",
          sidechat_source_thread_id AS "sidechatSourceThreadId",
          sidechat_context_json AS "sidechatContext",
          sidechat_last_activity_at AS "sidechatLastActivityAt",
          sidechat_expired_at AS "sidechatExpiredAt",
          last_known_pr_json AS "lastKnownPr",
          pull_requests_json AS "pullRequests",
          latest_turn_id AS "latestTurnId",
          handoff_json AS "handoff",
          ${projectImportProvenance} AS "isProjectImport",
          claude_cache_review_json AS "claudeCacheReview",
          latest_user_message_at AS "latestUserMessageAt",
          latest_human_message_at AS "latestHumanMessageAt",
          pending_approval_count AS "pendingApprovalCount",
          pending_user_input_count AS "pendingUserInputCount",
          has_actionable_proposed_plan AS "hasActionableProposedPlan",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          archived_at AS "archivedAt",
          settled_at AS "settledAt",
          usage_limit_recovery_source_json AS "usageLimitRecoverySource",
          usage_limit_recovery_json AS "usageLimitRecovery",
          usage_limit_recovery_cancelled_at AS "usageLimitRecoveryCancelledAt",
          usage_limit_recovery_cancelled_turn_id AS "usageLimitRecoveryCancelledTurnId",
          usage_limit_recovery_last_reset_at AS "usageLimitRecoveryLastResetAt",
          snoozed_until AS "snoozedUntil",
          snooze_reminder_at AS "snoozeReminderAt",
          deleted_at AS "deletedAt"
        FROM projection_threads
        WHERE thread_id IN ${sql.in(threadIds)}
          AND deleted_at IS NULL
        ORDER BY created_at ASC, thread_id ASC
      `,
  });

  // Served by the (kind, thread_id, ...) index from migration 043: one seek per
  // kind and thread instead of a walk over the thread's whole activity
  // history. Rows are ordered in memory (compareBackgroundTaskActivityRows):
  // with an ORDER BY here SQLite prefers the (thread_id, sequence) indexes and
  // walks every activity of the thread (3 ms vs 0.1 ms on a 4.4k-activity one).
  // Discovery skips plain progress patches. Keep unfamiliar statuses for the
  // restart fold and malformed rows for the existing decode error path.
  const listTaskLifecycleActivityRowsByThreads = SqlSchema.findAll({
    Request: Schema.Struct({ threadIds: Schema.Array(ThreadId), discovery: Schema.Boolean }),
    Result: TaskLifecycleActivityDbRowSchema,
    execute: ({ threadIds, discovery }) =>
      sql`
        SELECT
          activity_id AS "activityId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          kind,
          payload_json AS "payload",
          sequence,
          created_at AS "createdAt"
        FROM projection_thread_activities
        WHERE kind IN ('task.started', 'task.updated', 'task.completed', 'runtime.warning')
          AND thread_id IN ${sql.in(threadIds)}
          AND (
            kind <> 'runtime.warning'
            OR json_extract(payload_json, '$.nativeEventType') = ${BACKGROUND_TASKS_CHANGED_NATIVE_EVENT_TYPE}
          )
          ${
            discovery
              ? sql`AND CASE
                WHEN kind = 'task.updated' AND json_valid(payload_json) THEN
                  json_type(payload_json, '$.isBackgrounded') IS 'true'
                  OR COALESCE(json_extract(payload_json, '$.status'), 'running') IS NOT 'running'
                ELSE 1
              END`
              : sql``
          }
      `,
  });

  const listTaskLifecycleActivitiesByThreads: ProjectionSnapshotQueryShape["listTaskLifecycleActivitiesByThreads"] =
    (threadIds, mode) => {
      if (threadIds.length === 0) {
        return Effect.succeed([]);
      }
      return listTaskLifecycleActivityRowsByThreads({
        threadIds,
        discovery: mode === "discovery",
      }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.listTaskLifecycleActivitiesByThreads:query",
            "ProjectionSnapshotQuery.listTaskLifecycleActivitiesByThreads:decodeRows",
          ),
        ),
        Effect.map((rows): ReadonlyArray<ProjectionTaskLifecycleActivity> => {
          const rowsByThread = new Map<string, TaskLifecycleActivityDbRow[]>();
          for (const row of rows) {
            pushGrouped(rowsByThread, row.threadId, row);
          }
          const ordered: ProjectionTaskLifecycleActivity[] = [];
          for (const threadRows of rowsByThread.values()) {
            threadRows.sort(compareBackgroundTaskActivityRows);
            for (const row of threadRows) {
              ordered.push({
                id: row.activityId,
                threadId: row.threadId,
                turnId: row.turnId,
                kind: row.kind,
                payload: row.payload,
                ...(row.sequence !== null ? { sequence: row.sequence } : {}),
                createdAt: row.createdAt,
              });
            }
          }
          return ordered;
        }),
      );
    };

  const listBackgroundTaskActivityRowsByThreads = SqlSchema.findAll({
    Request: ThreadIdsLookupInput,
    Result: BackgroundTaskActivityDbRowSchema,
    execute: ({ threadIds }) =>
      sql`
        SELECT
          activity_id AS "activityId",
          thread_id AS "threadId",
          kind,
          payload_json AS "payload",
          sequence,
          created_at AS "createdAt"
        FROM projection_thread_activities
        WHERE kind IN ('task.updated', 'task.completed', 'runtime.warning')
          AND thread_id IN ${sql.in(threadIds)}
          AND (
            kind <> 'runtime.warning'
            OR json_extract(payload_json, '$.nativeEventType') = ${BACKGROUND_TASKS_CHANGED_NATIVE_EVENT_TYPE}
          )
      `,
  });

  // One indexed seek per live, unarchived thread (thread_id, role, created_at DESC) for its
  // newest settled assistant reply that has text, then only the head of that reply. CROSS JOIN
  // keeps the thread list as the outer loop so SQLite never scans every message. A reply still
  // streaming is skipped, so the preview moves at message boundaries rather than per delta.
  // Archived threads leave every list, so they skip the read and carry no preview.
  const listLatestReplyRows = ({
    threadIds,
  }: {
    readonly threadIds: ReadonlyArray<ThreadId> | null;
  }) =>
    sql`
        SELECT
          latest.thread_id AS "threadId",
          substr(messages.text, 1, ${THREAD_LATEST_REPLY_PREVIEW_SOURCE_LENGTH}) AS "text",
          substr(messages.text, ${THREAD_LATEST_REPLY_PREVIEW_SOURCE_LENGTH + 1}, 1) <> ''
            AS "textTruncated",
          substr(messages.text_json, 1, ${THREAD_LATEST_REPLY_PREVIEW_ENCODED_SOURCE_LENGTH})
            AS "encodedText",
          coalesce(
            substr(messages.text_json, ${THREAD_LATEST_REPLY_PREVIEW_ENCODED_SOURCE_LENGTH + 1}, 1) <> '',
            0
          ) AS "encodedTextTruncated"
        FROM (
          SELECT
            threads.thread_id,
            (
              SELECT candidate.message_id
              FROM projection_thread_messages AS candidate
              WHERE candidate.thread_id = threads.thread_id
                AND candidate.role = 'assistant'
                AND candidate.is_streaming = 0
                AND (candidate.text <> '' OR candidate.text_json IS NOT NULL)
              ORDER BY candidate.created_at DESC, candidate.message_id DESC
              LIMIT 1
            ) AS message_id
          FROM projection_threads AS threads
          WHERE threads.deleted_at IS NULL
            AND threads.archived_at IS NULL
            ${threadIds === null ? sql`` : sql`AND threads.thread_id IN ${sql.in(threadIds)}`}
        ) AS latest
        CROSS JOIN projection_thread_messages AS messages
        WHERE messages.thread_id = latest.thread_id
          AND messages.message_id = latest.message_id
      `.pipe(
      Effect.flatMap((rows) =>
        decodeRowsWithSchemaFallback<ThreadLatestReplyDbRow>(
          rows,
          tryDecodeThreadLatestReplyRowFast,
          ThreadLatestReplyDbRowSchema,
        ),
      ),
    );

  const listThreadSessionRowsByThreads = SqlSchema.findAll({
    Request: ThreadIdsLookupInput,
    Result: ProjectionThreadSessionDbRowSchema,
    execute: ({ threadIds }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          status,
          provider_name AS "providerName",
          provider_instance_id AS "providerInstanceId",
          supports_native_turn_steering AS "supportsNativeTurnSteering",
          provider_session_id AS "providerSessionId",
          provider_thread_id AS "providerThreadId",
          runtime_mode AS "runtimeMode",
          active_turn_id AS "activeTurnId",
          last_error AS "lastError",
          last_activity_at AS "lastActivityAt",
          last_progress_at AS "lastProgressAt",
          updated_at AS "updatedAt"
        FROM projection_thread_sessions
        WHERE thread_id IN ${sql.in(threadIds)}
        ORDER BY thread_id ASC
      `,
  });

  // Same row per thread as `getLatestTurnRowByThread`: the newest turn by
  // (requested_at, turn_id), ranked inside the batch instead of one query each.
  const listLatestTurnRowsByThreads = SqlSchema.findAll({
    Request: ThreadIdsLookupInput,
    Result: ProjectionLatestTurnDbRowSchema,
    execute: ({ threadIds }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          state,
          requested_at AS "requestedAt",
          started_at AS "startedAt",
          completed_at AS "completedAt",
          pending_message_id AS "pendingMessageId",
          assistant_message_id AS "assistantMessageId",
          source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          source_proposed_plan_id AS "sourceProposedPlanId"
        FROM (
          SELECT
            *,
            ROW_NUMBER() OVER (
              PARTITION BY thread_id
              ORDER BY requested_at DESC, turn_id DESC
            ) AS turn_rank
          FROM projection_turns
          WHERE thread_id IN ${sql.in(threadIds)}
            AND turn_id IS NOT NULL
        )
        WHERE turn_rank = 1
        ORDER BY thread_id ASC
      `,
  });

  const getThreadSessionRowByThread = SqlSchema.findOneOption({
    Request: ThreadIdLookupInput,
    Result: ProjectionThreadSessionDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          status,
          provider_name AS "providerName",
          provider_instance_id AS "providerInstanceId",
          supports_native_turn_steering AS "supportsNativeTurnSteering",
          provider_session_id AS "providerSessionId",
          provider_thread_id AS "providerThreadId",
          runtime_mode AS "runtimeMode",
          active_turn_id AS "activeTurnId",
          last_error AS "lastError",
          last_activity_at AS "lastActivityAt",
          last_progress_at AS "lastProgressAt",
          updated_at AS "updatedAt"
        FROM projection_thread_sessions
        WHERE thread_id = ${threadId}
        LIMIT 1
      `,
  });

  const getLatestTurnRowByThread = SqlSchema.findOneOption({
    Request: ThreadIdLookupInput,
    Result: ProjectionLatestTurnDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          state,
          requested_at AS "requestedAt",
          started_at AS "startedAt",
          completed_at AS "completedAt",
          pending_message_id AS "pendingMessageId",
          assistant_message_id AS "assistantMessageId",
          source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          source_proposed_plan_id AS "sourceProposedPlanId"
        FROM projection_turns
        WHERE thread_id = ${threadId}
          AND turn_id IS NOT NULL
        ORDER BY requested_at DESC, turn_id DESC
        LIMIT 1
      `,
  });

  const getLatestTurnByThreadId: ProjectionSnapshotQueryShape["getLatestTurnByThreadId"] = (
    threadId,
  ) =>
    getLatestTurnRowByThread({ threadId }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.getLatestTurnByThreadId:query",
          "ProjectionSnapshotQuery.getLatestTurnByThreadId:decodeRow",
        ),
      ),
      Effect.map((row) => Option.getOrNull(Option.map(row, toProjectedLatestTurn))),
    );

  const getThreadCheckpointContextThreadRow = SqlSchema.findOneOption({
    Request: ThreadIdLookupInput,
    Result: ProjectionThreadCheckpointContextThreadRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          threads.thread_id AS "threadId",
          threads.project_id AS "projectId",
          projects.kind AS "projectKind",
          projects.workspace_root AS "workspaceRoot",
          threads.env_mode AS "envMode",
          threads.worktree_path AS "worktreePath",
          threads.working_directory AS "workingDirectory"
        FROM projection_threads AS threads
        INNER JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id
        WHERE threads.thread_id = ${threadId}
          AND threads.deleted_at IS NULL
        LIMIT 1
      `,
  });

  // A user message is written when it is sent, before the turn it requests
  // exists (a queued request waits for the running turn). The turn projection
  // links them once the turn starts.
  const listTurnRequestMessageRowsByThread = SqlSchema.findAll({
    Request: ThreadIdLookupInput,
    Result: TurnRequestMessageDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          turn_id AS "turnId",
          pending_message_id AS "messageId"
        FROM projection_turns
        WHERE thread_id = ${threadId}
          AND turn_id IS NOT NULL
          AND pending_message_id IS NOT NULL
      `,
  });

  const listCheckpointRowsByThread = SqlSchema.findAll({
    Request: Schema.Struct({
      threadId: ThreadId,
      includeLiveCheckpoints: Schema.optional(Schema.Boolean),
    }),
    Result: ProjectionCheckpointDbRowSchema,
    execute: ({ threadId, includeLiveCheckpoints }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          checkpoint_turn_count AS "checkpointTurnCount",
          checkpoint_ref AS "checkpointRef",
          checkpoint_status AS "status",
          checkpoint_files_json AS "files",
          assistant_message_id AS "assistantMessageId",
          started_at AS "startedAt",
          COALESCE(completed_at, started_at, requested_at) AS "completedAt"
        FROM projection_turns
        -- Default reads retain the completed-checkpoint contract. The read-only
        -- diff query and client hydration opt into live placeholders explicitly.
        WHERE thread_id = ${threadId}
          AND checkpoint_turn_count IS NOT NULL
          AND (
            completed_at IS NOT NULL
            OR (${includeLiveCheckpoints ? 1 : 0} AND checkpoint_status = 'missing'
              AND checkpoint_ref LIKE 'provider-diff:%')
          )
        ORDER BY checkpoint_turn_count ASC
      `,
  });

  // Live provider turn diffs (Codex sends one per patch) need only the highest
  // checkpoint turn count and this turn's row, under the same completed filter as
  // listCheckpointRowsByThread. Both reads stay on the thread's turn indexes
  // instead of decoding every checkpoint's file list.
  const getMaxCheckpointTurnCountRowByThread = SqlSchema.findOne({
    Request: ThreadIdLookupInput,
    Result: Schema.Struct({ maxCheckpointTurnCount: Schema.NullOr(Schema.Number) }),
    execute: ({ threadId }) =>
      sql`
        SELECT MAX(checkpoint_turn_count) AS "maxCheckpointTurnCount"
        FROM projection_turns
        WHERE thread_id = ${threadId}
          AND checkpoint_turn_count IS NOT NULL
          AND completed_at IS NOT NULL
      `,
  });

  const getCheckpointRowByThreadTurn = SqlSchema.findOneOption({
    Request: ThreadTurnLookupInput,
    Result: ProjectionCheckpointDbRowSchema,
    execute: ({ threadId, turnId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          checkpoint_turn_count AS "checkpointTurnCount",
          checkpoint_ref AS "checkpointRef",
          checkpoint_status AS "status",
          checkpoint_files_json AS "files",
          assistant_message_id AS "assistantMessageId",
          started_at AS "startedAt",
          COALESCE(completed_at, started_at, requested_at) AS "completedAt"
        FROM projection_turns
        WHERE thread_id = ${threadId}
          AND turn_id = ${turnId}
          AND checkpoint_turn_count IS NOT NULL
          AND completed_at IS NOT NULL
        LIMIT 1
      `,
  });

  // File-change tool payloads and captured per-turn Studio outputs remain available in
  // non-Git workspaces, where checkpoint capture intentionally does not run. Studio output
  // attribution requests this narrow slice.
  const listFileChangeActivityPayloadsByThread = SqlSchema.findAll({
    Request: ThreadIdLookupInput,
    Result: ProjectionFileChangeActivityPayloadDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT payload_json AS "payload"
        FROM projection_thread_activities
        WHERE thread_id = ${threadId}
          AND (
            (kind = 'tool.completed' AND json_extract(payload_json, '$.itemType') = 'file_change')
            OR kind = ${STUDIO_OUTPUTS_ACTIVITY_KIND}
          )
        ORDER BY created_at DESC, activity_id DESC
        LIMIT ${MAX_THREAD_FILE_CHANGE_ACTIVITIES}
      `,
  });

  // Generated-image references are recovered at turn settlement. Keep this query
  // independent of the 500-row thread-detail activity window: a long-running turn
  // can emit far more tool activities before its terminal event arrives.
  const listGeneratedImageActivityRowsByTurn = SqlSchema.findAll({
    Request: ThreadTurnLookupInput,
    Result: ProjectionGeneratedImageActivityDbRowSchema,
    execute: ({ threadId, turnId }) =>
      sql`
        SELECT kind, payload_json AS "payload"
        FROM projection_thread_activities
        WHERE thread_id = ${threadId}
          AND turn_id = ${turnId}
          AND (
            (kind = 'tool.completed' AND json_extract(payload_json, '$.itemType') = 'image_generation')
            OR (
              kind = ${STUDIO_OUTPUTS_ACTIVITY_KIND}
              AND json_type(payload_json, '$.data.generatedImage') = 'object'
            )
          )
        -- Provider replay can project the same completion more than once. Collapse
        -- exact payload duplicates before applying the two-records-per-image cap.
        GROUP BY kind, payload_json
        ORDER BY MIN(created_at) ASC, MIN(activity_id) ASC
        LIMIT ${MAX_TURN_GENERATED_IMAGE_ACTIVITY_RECORDS}
      `,
  });

  const getFullThreadDiffContextRow = SqlSchema.findOneOption({
    Request: FullThreadDiffContextLookupInput,
    Result: ProjectionFullThreadDiffContextRowSchema,
    execute: ({ threadId, checkpointTurnCount }) =>
      sql`
        SELECT
          threads.thread_id AS "threadId",
          threads.project_id AS "projectId",
          projects.kind AS "projectKind",
          projects.workspace_root AS "workspaceRoot",
          threads.env_mode AS "envMode",
          threads.worktree_path AS "worktreePath",
          threads.working_directory AS "workingDirectory",
          (
            SELECT MAX(turns.checkpoint_turn_count)
            FROM projection_turns AS turns
            WHERE turns.thread_id = threads.thread_id
              AND turns.checkpoint_turn_count IS NOT NULL
              AND turns.completed_at IS NOT NULL
          ) AS "latestCheckpointTurnCount",
          (
            SELECT turns.checkpoint_ref
            FROM projection_turns AS turns
            WHERE turns.thread_id = threads.thread_id
              AND turns.checkpoint_turn_count IS NOT NULL
              AND turns.completed_at IS NOT NULL
            ORDER BY turns.checkpoint_turn_count ASC
            LIMIT 1
          ) AS "baselineCheckpointRef",
          (
            SELECT turns.checkpoint_ref
            FROM projection_turns AS turns
            WHERE turns.thread_id = threads.thread_id
              AND turns.checkpoint_turn_count = ${checkpointTurnCount}
              AND turns.completed_at IS NOT NULL
            LIMIT 1
          ) AS "toCheckpointRef"
        FROM projection_threads AS threads
        INNER JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id
        WHERE threads.thread_id = ${threadId}
          AND threads.deleted_at IS NULL
        LIMIT 1
      `,
  });

  const getSnapshot: ProjectionSnapshotQueryShape["getSnapshot"] = () =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const [
            spaceRows,
            projectRows,
            threadRows,
            messageRows,
            proposedPlanRows,
            activityRows,
            pendingInteractionRows,
            sessionRows,
            checkpointRows,
            latestTurnRows,
            stateRows,
          ] = yield* Effect.all([
            listSpaceRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listSpaces:query",
                  "ProjectionSnapshotQuery.getSnapshot:listSpaces:decodeRows",
                ),
              ),
            ),
            listProjectRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listProjects:query",
                  "ProjectionSnapshotQuery.getSnapshot:listProjects:decodeRows",
                ),
              ),
              Effect.flatMap((rows) =>
                decodeProjectionProjectRowsForCurrentSettings(
                  rows,
                  "ProjectionSnapshotQuery.getSnapshot:listProjects:decodeModelSelections",
                ),
              ),
            ),
            listThreadRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listThreads:query",
                  "ProjectionSnapshotQuery.getSnapshot:listThreads:decodeRows",
                ),
              ),
              Effect.flatMap((rows) =>
                decodeProjectionThreadRowsForCurrentSettings(
                  rows,
                  "ProjectionSnapshotQuery.getSnapshot:listThreads:decodeModelSelections",
                ),
              ),
            ),
            listThreadMessageRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listThreadMessages:query",
                  "ProjectionSnapshotQuery.getSnapshot:listThreadMessages:decodeRows",
                ),
              ),
            ),
            listThreadProposedPlanRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listThreadProposedPlans:query",
                  "ProjectionSnapshotQuery.getSnapshot:listThreadProposedPlans:decodeRows",
                ),
              ),
            ),
            listThreadActivityRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listThreadActivities:query",
                  "ProjectionSnapshotQuery.getSnapshot:listThreadActivities:decodeRows",
                ),
              ),
            ),
            listPendingInteractionRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listPendingInteractions:query",
                  "ProjectionSnapshotQuery.getSnapshot:listPendingInteractions:decodeRows",
                ),
              ),
            ),
            listThreadSessionRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listThreadSessions:query",
                  "ProjectionSnapshotQuery.getSnapshot:listThreadSessions:decodeRows",
                ),
              ),
            ),
            listCheckpointRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listCheckpoints:query",
                  "ProjectionSnapshotQuery.getSnapshot:listCheckpoints:decodeRows",
                ),
              ),
            ),
            listLatestTurnRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listLatestTurns:query",
                  "ProjectionSnapshotQuery.getSnapshot:listLatestTurns:decodeRows",
                ),
              ),
            ),
            listProjectionStateRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getSnapshot:listProjectionState:query",
                  "ProjectionSnapshotQuery.getSnapshot:listProjectionState:decodeRows",
                ),
              ),
            ),
          ]);

          const segmentRows = yield* loadMessageSegments(
            messageRows,
            "ProjectionSnapshotQuery.getSnapshot",
          );
          const messages = collectProjectedMessages(
            attachThreadMessageSegments(messageRows, segmentRows),
          );
          const proposedPlans = collectProjectedProposedPlans(proposedPlanRows);
          const activities = collectProjectedActivities(activityRows);
          const pendingInteractions = collectPendingInteractions(pendingInteractionRows);
          const checkpoints = collectProjectedCheckpoints(checkpointRows);
          const latestTurns = collectProjectedLatestTurns(latestTurnRows);
          const sessions = collectProjectedSessions(sessionRows);

          let updatedAt = collectBaseUpdatedAt({ spaceRows, projectRows, threadRows, stateRows });
          updatedAt = maxOptionalIso(updatedAt, messages.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, proposedPlans.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, activities.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, pendingInteractions.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, checkpoints.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, latestTurns.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, sessions.updatedAt);

          const projects: ReadonlyArray<OrchestrationProject> = projectRows.map(toProjectedProject);

          const threads: ReadonlyArray<OrchestrationThread> = threadRows.map((row) =>
            toProjectedThread({
              threadRow: row,
              latestTurn: latestTurns.byThread.get(row.threadId) ?? null,
              messages: messages.byThread.get(row.threadId) ?? [],
              proposedPlans: proposedPlans.byThread.get(row.threadId) ?? [],
              activities: activities.byThread.get(row.threadId) ?? [],
              pendingInteractions: pendingInteractions.byThread.get(row.threadId) ?? [],
              checkpoints: checkpoints.byThread.get(row.threadId) ?? [],
              session: sessions.byThread.get(row.threadId) ?? null,
            }),
          );

          const snapshot = {
            snapshotSequence: yield* computeSnapshotSequence(stateRows),
            spaces: spaceRows.map(toProjectedSpace),
            projects,
            threads,
            updatedAt: updatedAt ?? new Date(0).toISOString(),
          };

          return snapshot;
        }),
      )
      .pipe(
        Effect.flatMap((snapshot) =>
          decodeReadModel(snapshot).pipe(
            Effect.mapError(
              toPersistenceDecodeError("ProjectionSnapshotQuery.getSnapshot:decodeReadModel"),
            ),
          ),
        ),
        Effect.mapError((error) => {
          if (isPersistenceError(error)) {
            return error;
          }
          return toPersistenceSqlError("ProjectionSnapshotQuery.getSnapshot:query")(error);
        }),
      );

  const getCommandReadModel: ProjectionSnapshotQueryShape["getCommandReadModel"] = () =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const [
            spaceRows,
            projectRows,
            threadRows,
            proposedPlanRows,
            checkpointRevertActivityRows,
            sessionRows,
            latestTurnRows,
            stateRows,
          ] = yield* Effect.all([
            listSpaceRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listSpaces:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listSpaces:decodeRows",
                ),
              ),
            ),
            listProjectRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listProjects:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listProjects:decodeRows",
                ),
              ),
              Effect.flatMap((rows) =>
                decodeProjectionProjectRowsForCurrentSettings(
                  rows,
                  "ProjectionSnapshotQuery.getCommandReadModel:listProjects:decodeModelSelections",
                ),
              ),
            ),
            listThreadRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listThreads:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listThreads:decodeRows",
                ),
              ),
              Effect.flatMap((rows) =>
                decodeProjectionThreadRowsForCurrentSettings(
                  rows,
                  "ProjectionSnapshotQuery.getCommandReadModel:listThreads:decodeModelSelections",
                ),
              ),
            ),
            listThreadProposedPlanRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listThreadProposedPlans:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listThreadProposedPlans:decodeRows",
                ),
              ),
            ),
            listCheckpointRevertLifecycleActivityRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listCheckpointRevertActivities:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listCheckpointRevertActivities:decodeRows",
                ),
              ),
            ),
            listThreadSessionRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listThreadSessions:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listThreadSessions:decodeRows",
                ),
              ),
            ),
            listLatestTurnRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listLatestTurns:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listLatestTurns:decodeRows",
                ),
              ),
            ),
            listProjectionStateRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.getCommandReadModel:listProjectionState:query",
                  "ProjectionSnapshotQuery.getCommandReadModel:listProjectionState:decodeRows",
                ),
              ),
            ),
          ]);

          const proposedPlans = collectProjectedProposedPlans(proposedPlanRows);
          const checkpointRevertActivities = collectProjectedActivities(
            checkpointRevertActivityRows,
          );
          const sessions = collectProjectedSessions(sessionRows);
          const latestTurns = collectProjectedLatestTurns(latestTurnRows);

          let updatedAt = collectBaseUpdatedAt({ spaceRows, projectRows, threadRows, stateRows });
          updatedAt = maxOptionalIso(updatedAt, proposedPlans.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, checkpointRevertActivities.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, sessions.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, latestTurns.updatedAt);

          const projects: ReadonlyArray<OrchestrationProject> = projectRows.map(toProjectedProject);

          const threads: ReadonlyArray<OrchestrationThread> = threadRows.map((row) =>
            toProjectedThread({
              threadRow: row,
              latestTurn: latestTurns.byThread.get(row.threadId) ?? null,
              messages: [],
              proposedPlans: proposedPlans.byThread.get(row.threadId) ?? [],
              activities: checkpointRevertActivities.byThread.get(row.threadId) ?? [],
              pendingInteractions: [],
              checkpoints: [],
              session: sessions.byThread.get(row.threadId) ?? null,
            }),
          );

          const readModel: OrchestrationReadModel = {
            snapshotSequence: yield* computeSnapshotSequence(stateRows),
            spaces: spaceRows.map(toProjectedSpace),
            projects,
            threads,
            updatedAt: updatedAt ?? new Date(0).toISOString(),
          };
          return readModel;
        }),
      )
      .pipe(
        // Every row and modelSelection was already schema-decoded at the SQL boundary above;
        // skipping a redundant full-graph decodeReadModel pass avoids ~50% of boot CPU.
        Effect.mapError((error) => {
          if (isPersistenceError(error)) {
            return error;
          }
          return toPersistenceSqlError("ProjectionSnapshotQuery.getCommandReadModel:query")(error);
        }),
      );

  // Background tasks only count while their session can still finish them (the
  // web client's rule); other threads report 0 without reading activity history.
  const loadPendingBackgroundTaskCounts = (
    sessionRows: Iterable<{
      readonly threadId: ThreadId;
      readonly status: ProjectionThreadSessionDbRow["status"] | null;
    }>,
    tracePrefix: string,
  ) => {
    const threadIds: ThreadId[] = [];
    for (const row of sessionRows) {
      if (canSessionFinishBackgroundTasks(row.status)) threadIds.push(row.threadId);
    }
    if (threadIds.length === 0) {
      return Effect.succeed(new Map<string, number>());
    }
    return listBackgroundTaskActivityRowsByThreads({ threadIds }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          `${tracePrefix}:listBackgroundTaskActivities:query`,
          `${tracePrefix}:listBackgroundTaskActivities:decodeRows`,
        ),
      ),
      Effect.map(countPendingBackgroundTasksByThread),
    );
  };

  // Null ids read every live, unarchived thread (the shell snapshot).
  const loadLatestReplyPreviews = (
    threadIds: ReadonlyArray<ThreadId> | null,
    tracePrefix: string,
  ) =>
    listLatestReplyRows({ threadIds }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          `${tracePrefix}:listLatestReplies:query`,
          `${tracePrefix}:listLatestReplies:decodeRows`,
        ),
      ),
      Effect.map(collectLatestReplyPreviews),
    );

  const toShellSnapshotError = (
    error: ProjectionRepositoryError | SqlError,
  ): ProjectionRepositoryError =>
    isPersistenceError(error)
      ? (error as ProjectionRepositoryError)
      : toPersistenceSqlError("ProjectionSnapshotQuery.getShellSnapshot:query")(error);

  const loadShellSnapshot: ProjectionSnapshotQueryShape["getShellSnapshot"] = (options) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const [spaceRows, projectRows, threadRows, sessionRows, latestTurnRows, stateRows] =
            yield* Effect.all([
              listSpaceRows(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:listSpaces:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:listSpaces:decodeRows",
                  ),
                ),
              ),
              listProjectRows(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:listProjects:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:listProjects:decodeRows",
                  ),
                ),
                Effect.flatMap((rows) =>
                  decodeProjectionProjectRowsForCurrentSettings(
                    rows,
                    "ProjectionSnapshotQuery.getShellSnapshot:listProjects:decodeModelSelections",
                  ),
                ),
              ),
              listThreadShellRows(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:listThreads:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:listThreads:decodeRows",
                  ),
                ),
                Effect.flatMap((rows) =>
                  decodeProjectionThreadShellRowsForCurrentSettings(
                    rows,
                    "ProjectionSnapshotQuery.getShellSnapshot:listThreads:decodeModelSelections",
                  ),
                ),
              ),
              listThreadSessionRows(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:listThreadSessions:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:listThreadSessions:decodeRows",
                  ),
                ),
              ),
              listLatestTurnRows(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:listLatestTurns:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:listLatestTurns:decodeRows",
                  ),
                ),
              ),
              listProjectionStateRows(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:listProjectionState:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:listProjectionState:decodeRows",
                  ),
                ),
              ),
            ]);

          const latestTurns = collectProjectedLatestTurns(latestTurnRows);
          const sessions = collectProjectedSessions(sessionRows);
          const liveThreadIds = new Set(
            threadRows.filter((row) => row.deletedAt === null).map((row) => row.threadId),
          );
          const pendingBackgroundTaskCounts = yield* loadPendingBackgroundTaskCounts(
            sessionRows.filter((row) => liveThreadIds.has(row.threadId)),
            "ProjectionSnapshotQuery.getShellSnapshot",
          );
          const latestReplyPreviews = options?.includeLatestReplyPreview
            ? yield* loadLatestReplyPreviews(null, "ProjectionSnapshotQuery.getShellSnapshot")
            : EMPTY_LATEST_REPLY_PREVIEWS;

          let updatedAt = collectBaseUpdatedAt({ spaceRows, projectRows, threadRows, stateRows });
          updatedAt = maxOptionalIso(updatedAt, latestTurns.updatedAt);
          updatedAt = maxOptionalIso(updatedAt, sessions.updatedAt);

          const hasLiveThreads = threadRows.some((row) => row.deletedAt === null);
          const shellIsEmpty =
            !projectRows.some((row) => row.deletedAt === null) && !hasLiveThreads;
          const requiresEmptyProjectShellRepair = shellIsEmpty
            ? yield* readEmptyProjectShellRepair(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:emptyProjectShellRepair:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:emptyProjectShellRepair:decodeRow",
                  ),
                ),
                Effect.map((row) => row.required > 0),
              )
            : false;

          // No thread history means there is nothing for a thread projector to catch up on.
          // Only queried snapshots request this proof; subscription snapshots omit it.
          const emptyThreadShellVerified = options?.verifyEmptyThreads
            ? !hasLiveThreads &&
              !requiresEmptyProjectShellRepair &&
              (yield* readThreadEventExists(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.getShellSnapshot:threadEventExists:query",
                    "ProjectionSnapshotQuery.getShellSnapshot:threadEventExists:decodeRow",
                  ),
                ),
                Effect.map((row) => row.exists === 0),
              ))
            : undefined;

          const snapshot: OrchestrationShellSnapshot = {
            snapshotSequence: yield* computeSnapshotSequence(stateRows),
            requiresEmptyProjectShellRepair,
            ...(emptyThreadShellVerified === undefined ? {} : { emptyThreadShellVerified }),
            spaces: spaceRows.filter((row) => row.deletedAt === null).map(toProjectedSpaceShell),
            projects: projectRows
              .filter((row) => row.deletedAt === null)
              .map((row) => toProjectedProjectShell(row)),
            threads: threadRows
              .filter((row) => row.deletedAt === null)
              .map((row) =>
                toProjectedThreadShellFromStoredSummary({
                  threadRow: row,
                  latestTurn: latestTurns.byThread.get(row.threadId) ?? null,
                  session: sessions.byThread.get(row.threadId) ?? null,
                  pendingBackgroundTaskCount: pendingBackgroundTaskCounts.get(row.threadId) ?? 0,
                  latestReplyPreview: latestReplyPreviews.get(row.threadId),
                }),
              ),
            updatedAt: updatedAt ?? new Date(0).toISOString(),
          };

          return snapshot;
        }),
      )
      .pipe(
        // Every space, project, thread, session, turn, and modelSelection row was
        // schema-validated on read above, avoiding a redundant full-graph re-decode.
        Effect.mapError(toShellSnapshotError),
      );

  // Shell snapshots are retained per process, one per payload shape, keyed on a
  // projection revision.
  //
  // Assembling the shell decodes every shell row, and every reconnect
  // (subscribeShell) and sidebar refresh pays it again on the server's only loop.
  // The payload is a pure function of the shell tables plus the settings that
  // decode stored model selections, so a call at an unchanged projection revision
  // is answered with the same bytes. The payload also folds in the cursor vector
  // (snapshotSequence, updatedAt), so it changes with every projected event: the
  // memo serves between events, and while a thread streams every call misses. The
  // revision is therefore a fixed-size read (one row per projector, three counts
  // and one counter), read in the same transaction as the rows it describes, so a
  // miss costs one cheap read on top of the load and an entry always corresponds
  // to the key it is kept under.
  //
  // There is no time-based expiry that a write could hide behind. Every input of
  // loadShellSnapshot is covered (ProjectionSnapshotQuery.shellWriters.test.ts
  // fails when code outside the projection pipeline, its repositories, the purge,
  // the import repository, repair or migrations writes one of the shell's tables):
  // - projection_spaces, projection_projects, projection_threads, projection_turns,
  //   projection_thread_activities (background task counts) and, for previews,
  //   projection_thread_messages are written at runtime only by projectors, which
  //   advance their projection_state cursor in the same transaction as the rows.
  //   That includes the pull request link columns: their backfill is migration 144,
  //   which runs before this layer is built. The key carries the whole cursor
  //   vector, and live cursors only move forward, so every projector write yields a
  //   key that was never seen before;
  // - outside the projectors, the thread purge (profileStatsArchive) deletes a
  //   thread's turns, messages, activities and session in the transaction that
  //   deletes its thread row, which changes the projection_threads count (the space
  //   and project counts guard deletes the same way), and CheckpointReactor's
  //   markStartedWithoutGitWorkspace writes a turn column the shell never reads. So
  //   turns and messages need no term of their own; a MAX over either has no
  //   usable index and scanned the whole table on every call;
  // - projection_thread_sessions is written by its projector and by the purge, plus
  //   touchLastActivity, which clamps the activity pair without moving a cursor.
  //   A trigger bumps shell_snapshot_revision in the statement that changes the
  //   pair (SHELL_SNAPSHOT_SESSION_REVISION_COLUMNS), so the key reads one counter
  //   instead of every session row. Tool marks live in
  //   projection_thread_active_tools, which the shell does not read;
  // - project import origins are written by the import repository outside the
  //   projectors (replacing one origin and completing another can keep the same
  //   count), so triggers bump the same counter on every insert, update and delete;
  // - the server settings revision, because stored model selections are decoded
  //   against current settings. An entry is kept only when it is unchanged across
  //   the load;
  // - a generation that every invalidation bumps. Projection repair deletes cursors
  //   and replays the journal over the existing rows, so the cursor vector can come
  //   back to its old value while the rows it describes have changed. The engine
  //   runs repair inside withShellSnapshotMemoSuspended, which invalidates when
  //   repair starts and when it ends and neither serves nor keeps an entry between.
  //   The generation, the suspension count and the entries share one Ref, so an
  //   entry is kept, and served, only under the generation it was loaded in.
  // Never memoize inside a caller's transaction, whose writes can still roll back,
  // and keep no memo at all when the counter's triggers are missing (a migration
  // that rebuilds their table drops them).
  const shellSnapshotMemoAvailable = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS "count" FROM sqlite_master
    WHERE type = 'trigger' AND name IN ${sql.in(SHELL_SNAPSHOT_REVISION_TRIGGERS)}
  `.pipe(
    Effect.map((rows) => Number(rows[0]?.count ?? 0) === SHELL_SNAPSHOT_REVISION_TRIGGERS.length),
    Effect.orElseSucceed(() => false),
  );
  if (!shellSnapshotMemoAvailable) {
    yield* Effect.logWarning(
      "shell snapshot memo disabled: the shell_snapshot_revision triggers are missing",
    );
  }

  const emptyShellSnapshotMemoSlots: ShellSnapshotMemoState["slots"] = {
    plain: null,
    preview: null,
  };
  const shellSnapshotMemoRef = yield* Ref.make<ShellSnapshotMemoState>({
    generation: 0,
    suspensions: 0,
    slots: emptyShellSnapshotMemoSlots,
  });

  const invalidatedShellSnapshotMemo = (
    state: ShellSnapshotMemoState,
    suspensionDelta: number,
  ): ShellSnapshotMemoState => ({
    generation: state.generation + 1,
    suspensions: state.suspensions + suspensionDelta,
    slots: emptyShellSnapshotMemoSlots,
  });

  const invalidateShellSnapshotMemo: NonNullable<
    ProjectionSnapshotQueryShape["invalidateShellSnapshotMemo"]
  > = () => Ref.update(shellSnapshotMemoRef, (state) => invalidatedShellSnapshotMemo(state, 0));

  const withShellSnapshotMemoSuspended: NonNullable<
    ProjectionSnapshotQueryShape["withShellSnapshotMemoSuspended"]
  > = (effect) =>
    Effect.acquireUseRelease(
      Ref.update(shellSnapshotMemoRef, (state) => invalidatedShellSnapshotMemo(state, 1)),
      () => effect,
      () => Ref.update(shellSnapshotMemoRef, (state) => invalidatedShellSnapshotMemo(state, -1)),
    );

  const readShellSnapshotSettingsRevision = serverSettings.getSnapshot.pipe(
    Effect.map((settings) => settings.revision),
  );

  // Read inside the load's transaction. A failure only costs the memo: the load
  // that follows surfaces any real database failure.
  const readShellSnapshotMemoKey = (generation: number, settingsRevision: number) =>
    sql.unsafe<{ revision: string | null }>(SHELL_SNAPSHOT_REVISION_SQL).pipe(
      Effect.map((rows) => `${generation}:${settingsRevision}:${rows[0]?.revision ?? ""}`),
      Effect.option,
    );

  const getShellSnapshot: ProjectionSnapshotQueryShape["getShellSnapshot"] = (options) =>
    Effect.gen(function* () {
      if (!shellSnapshotMemoAvailable) {
        return yield* loadShellSnapshot(options);
      }
      // Inside a caller's transaction the reads see its uncommitted writes, which
      // can still roll back and leave a cursor value a later event reuses.
      if (Option.isSome(yield* Effect.serviceOption(SqlClient.TransactionConnection))) {
        return yield* loadShellSnapshot(options);
      }
      // Read before the key: an invalidation that lands during the load changes it.
      const { generation, suspensions } = yield* Ref.get(shellSnapshotMemoRef);
      if (suspensions > 0) {
        return yield* loadShellSnapshot(options);
      }
      const settingsRevision = yield* Effect.option(readShellSnapshotSettingsRevision);
      if (Option.isNone(settingsRevision)) {
        return yield* loadShellSnapshot(options);
      }
      const verifiesEmptyThreads = options?.verifyEmptyThreads === true;
      const variant: ShellSnapshotMemoVariant =
        options?.includeLatestReplyPreview === true ? "preview" : "plain";
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const key = yield* readShellSnapshotMemoKey(generation, settingsRevision.value);
            // Recheck the generation on the hit: repair may have started (or ended)
            // since it was read, and only the current one may be served.
            const state = yield* Ref.get(shellSnapshotMemoRef);
            const memoized = state.slots[variant];
            if (
              Option.isSome(key) &&
              memoized !== null &&
              memoized.key === key.value &&
              isServableShellSnapshotMemo(state, generation)
            ) {
              return verifiesEmptyThreads
                ? withEmptyThreadProof(memoized.snapshot)
                : memoized.snapshot;
            }
            const snapshot = yield* loadShellSnapshot(options);
            // Nothing to retain for a shell without live threads: it assembles in well
            // under a millisecond, and its empty-shell proofs read state the revision
            // does not cover.
            if (Option.isNone(key) || snapshot.threads.length === 0) {
              return snapshot;
            }
            const settingsRevisionAfter = yield* Effect.option(readShellSnapshotSettingsRevision);
            if (
              Option.isNone(settingsRevisionAfter) ||
              settingsRevisionAfter.value !== settingsRevision.value
            ) {
              return snapshot;
            }
            const entry = { key: key.value, snapshot: withoutEmptyThreadProof(snapshot) };
            yield* Ref.update(shellSnapshotMemoRef, (current) =>
              isServableShellSnapshotMemo(current, generation)
                ? { ...current, slots: { ...current.slots, [variant]: entry } }
                : current,
            );
            return snapshot;
          }),
        )
        .pipe(Effect.mapError(toShellSnapshotError));
    });

  const listStaleInFlightThreadIds: ProjectionSnapshotQueryShape["listStaleInFlightThreadIds"] = (
    input,
  ) =>
    listStaleInFlightThreadIdRows({ ...input, after: null }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.listStaleInFlightThreadIds:query",
          "ProjectionSnapshotQuery.listStaleInFlightThreadIds:decodeRows",
        ),
      ),
      Effect.map((rows) => rows.map((row) => row.threadId)),
    );

  const listStaleInFlightThreadPage: ProjectionSnapshotQueryShape["listStaleInFlightThreadPage"] = (
    input,
  ) =>
    listStaleInFlightThreadIdRows({ ...input, after: input.after ?? null }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.listStaleInFlightThreadPage:query",
          "ProjectionSnapshotQuery.listStaleInFlightThreadPage:decodeRows",
        ),
      ),
      Effect.map((rows) => ({
        threadIds: rows.map((row) => row.threadId),
        nextCursor: rows.at(-1) ?? null,
      })),
    );

  const readManagedWorktreeUsageSnapshot = (includeImplicit: boolean) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* listManagedWorktreeThreadRows({ includeImplicit }).pipe(
            Effect.mapError(
              toPersistenceSqlOrDecodeError(
                "ProjectionSnapshotQuery.readManagedWorktreeUsage:queryThreads",
                "ProjectionSnapshotQuery.readManagedWorktreeUsage:decodeThreads",
              ),
            ),
          );
          const pendingBackgroundTasks = yield* loadPendingBackgroundTaskCounts(
            rows
              .filter((row) => row.busy === 0)
              .map(({ threadId, sessionStatus }) => ({
                threadId,
                status: sessionStatus,
              })),
            "ProjectionSnapshotQuery.readManagedWorktreeUsage",
          );
          const threads = rows.map(
            (row): ProjectionManagedWorktreeThread => ({
              id: row.threadId,
              archivedAt: row.archivedAt ?? null,
              deletedAt: row.deletedAt ?? null,
              worktreePath: row.worktreePath ?? null,
              associatedWorktreePath: row.associatedWorktreePath ?? null,
              retainOnArchive: row.retainOnArchive,
              effectiveCwd:
                row.projectKind && row.projectWorkspaceRoot
                  ? (resolveThreadWorkspaceCwd({
                      thread: {
                        projectId: row.projectId,
                        envMode: row.envMode,
                        worktreePath: row.worktreePath ?? null,
                        workingDirectory: row.workingDirectory,
                      },
                      projects: [
                        {
                          id: row.projectId,
                          kind: row.projectKind,
                          workspaceRoot: row.projectWorkspaceRoot,
                        },
                      ],
                    }) ?? null)
                  : null,
              runtimeCwd: row.runtimeCwd,
              lastKnownPr: row.lastKnownPr,
              busy: row.busy !== 0 || (pendingBackgroundTasks.get(row.threadId) ?? 0) > 0,
            }),
          );
          const projectRoots = includeImplicit
            ? yield* listManagedWorktreeProjectRoots(undefined).pipe(
                Effect.mapError(
                  toPersistenceSqlOrDecodeError(
                    "ProjectionSnapshotQuery.readManagedWorktreeUsage:queryProjects",
                    "ProjectionSnapshotQuery.readManagedWorktreeUsage:decodeProjects",
                  ),
                ),
                Effect.map((projects) => projects.map(({ workspaceRoot }) => workspaceRoot)),
              )
            : [];
          return { threads, projectRoots };
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          isPersistenceError(error)
            ? error
            : toPersistenceSqlError("ProjectionSnapshotQuery.readManagedWorktreeUsage:transaction")(
                error,
              ),
        ),
      );

  const listManagedWorktreeThreads: ProjectionSnapshotQueryShape["listManagedWorktreeThreads"] =
    () => readManagedWorktreeUsageSnapshot(false).pipe(Effect.map(({ threads }) => threads));

  const readManagedWorktreeUsage: ProjectionSnapshotQueryShape["readManagedWorktreeUsage"] = () =>
    readManagedWorktreeUsageSnapshot(true);

  const getCounts: ProjectionSnapshotQueryShape["getCounts"] = () =>
    readProjectionCounts(undefined).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.getCounts:query",
          "ProjectionSnapshotQuery.getCounts:decodeRow",
        ),
      ),
      Effect.map(
        (row): ProjectionSnapshotCounts => ({
          projectCount: row.projectCount,
          threadCount: row.threadCount,
        }),
      ),
    );

  const getSnapshotSequence: ProjectionSnapshotQueryShape["getSnapshotSequence"] = () =>
    listProjectionStateRows(undefined).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.getSnapshotSequence:query",
          "ProjectionSnapshotQuery.getSnapshotSequence:decodeRows",
        ),
      ),
      Effect.flatMap((stateRows) =>
        computeSnapshotSequence(stateRows).pipe(
          Effect.map((snapshotSequence): ProjectionSnapshotSequence => ({ snapshotSequence })),
        ),
      ),
    );

  const getActiveProjectByWorkspaceRoot: ProjectionSnapshotQueryShape["getActiveProjectByWorkspaceRoot"] =
    (workspaceRoot) =>
      getActiveProjectRowByWorkspaceRoot({ workspaceRoot }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getActiveProjectByWorkspaceRoot:query",
            "ProjectionSnapshotQuery.getActiveProjectByWorkspaceRoot:decodeRow",
          ),
        ),
        Effect.flatMap((option) =>
          decodeProjectionProjectOptionForCurrentSettings(
            option,
            "ProjectionSnapshotQuery.getActiveProjectByWorkspaceRoot:decodeModelSelection",
          ),
        ),
        Effect.map((option) =>
          Option.map(
            option,
            (row): OrchestrationProject => ({
              id: row.projectId,
              kind: row.kind,
              title: row.title,
              workspaceRoot: row.workspaceRoot,
              defaultModelSelection: row.defaultModelSelection,
              scripts: row.scripts,
              isPinned: row.isPinned > 0,
              spaceId: row.spaceId,
              additionalFolders: row.additionalFolders,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
              deletedAt: row.deletedAt,
            }),
          ),
        ),
      );

  const getProjectShellById: ProjectionSnapshotQueryShape["getProjectShellById"] = (projectId) =>
    getProjectRowById({ projectId }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.getProjectShellById:query",
          "ProjectionSnapshotQuery.getProjectShellById:decodeRow",
        ),
      ),
      Effect.flatMap((option) =>
        decodeProjectionProjectOptionForCurrentSettings(
          option,
          "ProjectionSnapshotQuery.getProjectShellById:decodeModelSelection",
        ),
      ),
      Effect.map((option) => Option.map(option, (row) => toProjectedProjectShell(row))),
    );

  const getProjectShellsByIds: ProjectionSnapshotQueryShape["getProjectShellsByIds"] = (
    projectIds,
  ) => {
    if (projectIds.length === 0) {
      return Effect.succeed([]);
    }
    return listProjectRowsByIds({ projectIds: [...projectIds] }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.getProjectShellsByIds:query",
          "ProjectionSnapshotQuery.getProjectShellsByIds:decodeRow",
        ),
      ),
      Effect.flatMap((rows) =>
        decodeProjectionProjectRows(
          rows,
          "ProjectionSnapshotQuery.getProjectShellsByIds:decodeModelSelection",
        ),
      ),
      Effect.map((rows) => rows.map(toProjectedProjectShell)),
    );
  };

  const getSpaceShellById: ProjectionSnapshotQueryShape["getSpaceShellById"] = (spaceId) =>
    getSpaceRowById({ spaceId }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionSnapshotQuery.getSpaceShellById:query",
          "ProjectionSnapshotQuery.getSpaceShellById:decodeRow",
        ),
      ),
      Effect.map(Option.map(toProjectedSpaceShell)),
    );

  const getFirstActiveThreadIdByProjectId: ProjectionSnapshotQueryShape["getFirstActiveThreadIdByProjectId"] =
    (projectId) =>
      getFirstActiveThreadIdByProject({ projectId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getFirstActiveThreadIdByProjectId:query",
            "ProjectionSnapshotQuery.getFirstActiveThreadIdByProjectId:decodeRow",
          ),
        ),
        Effect.map(Option.map((row) => row.threadId)),
      );

  const getThreadCheckpointContext: ProjectionSnapshotQueryShape["getThreadCheckpointContext"] = (
    threadId,
    options,
  ) =>
    Effect.gen(function* () {
      const threadRow = yield* getThreadCheckpointContextThreadRow({ threadId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getThreadCheckpointContext:getThread:query",
            "ProjectionSnapshotQuery.getThreadCheckpointContext:getThread:decodeRow",
          ),
        ),
      );
      if (Option.isNone(threadRow)) {
        return Option.none<ProjectionThreadCheckpointContext>();
      }

      const checkpointRows = yield* listCheckpointRowsByThread({
        threadId,
        includeLiveCheckpoints: options?.includeLiveCheckpoints ?? false,
      }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getThreadCheckpointContext:listCheckpoints:query",
            "ProjectionSnapshotQuery.getThreadCheckpointContext:listCheckpoints:decodeRows",
          ),
        ),
      );
      const fileChangeActivityPayloads = options?.includeFileChangeActivityPayloads
        ? yield* listFileChangeActivityPayloadsByThread({ threadId }).pipe(
            Effect.mapError(
              toPersistenceSqlOrDecodeError(
                "ProjectionSnapshotQuery.getThreadCheckpointContext:listFileChangeActivities:query",
                "ProjectionSnapshotQuery.getThreadCheckpointContext:listFileChangeActivities:decodeRows",
              ),
            ),
            Effect.map((rows) => rows.map((row) => row.payload)),
          )
        : undefined;

      return Option.some({
        threadId: threadRow.value.threadId,
        projectId: threadRow.value.projectId,
        projectKind: threadRow.value.projectKind,
        workspaceRoot: threadRow.value.workspaceRoot,
        envMode: threadRow.value.envMode,
        worktreePath: threadRow.value.worktreePath,
        workingDirectory: threadRow.value.workingDirectory,
        checkpoints: checkpointRows.map(toCheckpointSummary),
        ...(fileChangeActivityPayloads ? { fileChangeActivityPayloads } : {}),
      });
    });

  const getThreadTurnDiffContext: ProjectionSnapshotQueryShape["getThreadTurnDiffContext"] = (
    threadId,
    turnId,
  ) =>
    Effect.gen(function* () {
      const threadRow = yield* getThreadCheckpointContextThreadRow({ threadId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getThreadTurnDiffContext:getThread:query",
            "ProjectionSnapshotQuery.getThreadTurnDiffContext:getThread:decodeRow",
          ),
        ),
      );
      if (Option.isNone(threadRow)) {
        return Option.none<ProjectionThreadTurnDiffContext>();
      }
      const maxRow = yield* getMaxCheckpointTurnCountRowByThread({ threadId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getThreadTurnDiffContext:maxCheckpointTurnCount:query",
            "ProjectionSnapshotQuery.getThreadTurnDiffContext:maxCheckpointTurnCount:decodeRow",
          ),
        ),
      );
      const checkpointRow = yield* getCheckpointRowByThreadTurn({ threadId, turnId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getThreadTurnDiffContext:getCheckpoint:query",
            "ProjectionSnapshotQuery.getThreadTurnDiffContext:getCheckpoint:decodeRow",
          ),
        ),
      );
      return Option.some({
        maxCheckpointTurnCount: maxRow.maxCheckpointTurnCount ?? 0,
        checkpoint: Option.isSome(checkpointRow) ? toCheckpointSummary(checkpointRow.value) : null,
      });
    });

  const listGeneratedImageActivitiesByTurn: ProjectionSnapshotQueryShape["listGeneratedImageActivitiesByTurn"] =
    (threadId, turnId) =>
      listGeneratedImageActivityRowsByTurn({ threadId, turnId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.listGeneratedImageActivitiesByTurn:query",
            "ProjectionSnapshotQuery.listGeneratedImageActivitiesByTurn:decodeRows",
          ),
        ),
        Effect.map(
          (rows): ReadonlyArray<ProjectionGeneratedImageActivityRecord> =>
            rows.map((row) => ({ kind: row.kind, payload: row.payload })),
        ),
      );

  const getFullThreadDiffContext: ProjectionSnapshotQueryShape["getFullThreadDiffContext"] = (
    threadId,
    toTurnCount,
  ) =>
    Effect.gen(function* () {
      const row = yield* getFullThreadDiffContextRow({
        threadId,
        checkpointTurnCount: toTurnCount,
      }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.getFullThreadDiffContext:query",
            "ProjectionSnapshotQuery.getFullThreadDiffContext:decodeRow",
          ),
        ),
      );
      if (Option.isNone(row)) {
        return Option.none<ProjectionFullThreadDiffContext>();
      }

      return Option.some({
        threadId: row.value.threadId,
        projectId: row.value.projectId,
        projectKind: row.value.projectKind,
        workspaceRoot: row.value.workspaceRoot,
        envMode: row.value.envMode,
        worktreePath: row.value.worktreePath,
        workingDirectory: row.value.workingDirectory,
        latestCheckpointTurnCount: row.value.latestCheckpointTurnCount ?? 0,
        baselineCheckpointRef: row.value.baselineCheckpointRef,
        toCheckpointRef: row.value.toCheckpointRef,
      });
    });

  const threadIdExistsIncludingDeleted: ProjectionSnapshotQueryShape["threadIdExistsIncludingDeleted"] =
    (threadId) =>
      getAnyThreadIdRowById({ threadId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionSnapshotQuery.threadIdExistsIncludingDeleted:query",
            "ProjectionSnapshotQuery.threadIdExistsIncludingDeleted:decodeRow",
          ),
        ),
        Effect.map(Option.isSome),
      );

  // Three light row reads (thread, latest turn, session) and no transcript
  // decode; client shells add one indexed read for the head of the newest reply.
  // Shared by `getThreadShellById` and the synthetic-subagent parent lookup so
  // both stay equally cheap on the provider-event hot path.
  const loadThreadShell = (
    threadId: ThreadId,
    tracePrefix: string,
    options?: Pick<ProjectionThreadShellReadOptions, "includeLatestReplyPreview">,
  ) =>
    Effect.gen(function* () {
      const threadRow = yield* getThreadRowById({ threadId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            `${tracePrefix}:getThread:query`,
            `${tracePrefix}:getThread:decodeRow`,
          ),
        ),
        Effect.flatMap((option) =>
          decodeProjectionThreadOptionForCurrentSettings(
            option,
            `${tracePrefix}:getThread:decodeModelSelection`,
          ),
        ),
      );
      if (Option.isNone(threadRow)) {
        return Option.none<OrchestrationThreadShell>();
      }

      const [latestTurnRow, sessionRow] = yield* Effect.all([
        getLatestTurnRowByThread({ threadId }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${tracePrefix}:getLatestTurn:query`,
              `${tracePrefix}:getLatestTurn:decodeRow`,
            ),
          ),
        ),
        getThreadSessionRowByThread({ threadId }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${tracePrefix}:getSession:query`,
              `${tracePrefix}:getSession:decodeRow`,
            ),
          ),
        ),
      ]);

      const pendingBackgroundTaskCounts = yield* loadPendingBackgroundTaskCounts(
        Option.toArray(sessionRow),
        tracePrefix,
      );
      const latestReplyPreviews = options?.includeLatestReplyPreview
        ? yield* loadLatestReplyPreviews([threadId], tracePrefix)
        : EMPTY_LATEST_REPLY_PREVIEWS;

      return Option.some(
        toProjectedThreadShellFromStoredSummary({
          threadRow: threadRow.value,
          latestTurn: Option.match(latestTurnRow, {
            onNone: () => null,
            onSome: (row) => toProjectedLatestTurn(row),
          }),
          session: Option.match(sessionRow, {
            onNone: () => null,
            onSome: (row) => toProjectedSession(row),
          }),
          pendingBackgroundTaskCount: pendingBackgroundTaskCounts.get(threadId) ?? 0,
          latestReplyPreview: latestReplyPreviews.get(threadId),
        }),
      );
    });

  const getThreadShellsByIds: ProjectionSnapshotQueryShape["getThreadShellsByIds"] = (
    threadIds,
    options,
  ) => {
    const tracePrefix = "ProjectionSnapshotQuery.getThreadShellsByIds";
    const uniqueThreadIds = [...new Set(threadIds)];
    if (uniqueThreadIds.length === 0) {
      return Effect.succeed([]);
    }
    return sql
      .withTransaction(
        Effect.gen(function* () {
          const [threadRows, latestTurnRows, sessionRows, messageActivityRows] = yield* Effect.all([
            listThreadRowsByIds({ threadIds: uniqueThreadIds }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  `${tracePrefix}:listThreads:query`,
                  `${tracePrefix}:listThreads:decodeRows`,
                ),
              ),
              Effect.flatMap((rows) =>
                decodeProjectionThreadRowsForCurrentSettings(
                  rows,
                  `${tracePrefix}:listThreads:decodeModelSelections`,
                ),
              ),
            ),
            listLatestTurnRowsByThreads({ threadIds: uniqueThreadIds }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  `${tracePrefix}:listLatestTurns:query`,
                  `${tracePrefix}:listLatestTurns:decodeRows`,
                ),
              ),
            ),
            listThreadSessionRowsByThreads({ threadIds: uniqueThreadIds }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  `${tracePrefix}:listSessions:query`,
                  `${tracePrefix}:listSessions:decodeRows`,
                ),
              ),
            ),
            options?.includeLatestMessageActivity === true
              ? listLatestThreadMessageActivityRows({ threadIds: uniqueThreadIds }).pipe(
                  Effect.mapError(
                    toPersistenceSqlOrDecodeError(
                      `${tracePrefix}:listLatestMessageActivity:query`,
                      `${tracePrefix}:listLatestMessageActivity:decodeRows`,
                    ),
                  ),
                )
              : Effect.succeed([]),
          ]);
          const latestTurnByThread = new Map(
            latestTurnRows.map((row) => [row.threadId, toProjectedLatestTurn(row)] as const),
          );
          const sessionByThread = new Map(
            sessionRows.map((row) => [row.threadId, toProjectedSession(row)] as const),
          );
          const messageActivityByThread = new Map(
            messageActivityRows.map((row) => [row.threadId, row.updatedAt] as const),
          );
          const pendingBackgroundTaskCounts = yield* loadPendingBackgroundTaskCounts(
            sessionRows,
            tracePrefix,
          );
          const latestReplyPreviews = options?.includeLatestReplyPreview
            ? yield* loadLatestReplyPreviews(uniqueThreadIds, tracePrefix)
            : EMPTY_LATEST_REPLY_PREVIEWS;
          return threadRows.map((threadRow) => {
            const thread = toProjectedThreadShellFromStoredSummary({
              threadRow,
              latestTurn: latestTurnByThread.get(threadRow.threadId) ?? null,
              session: sessionByThread.get(threadRow.threadId) ?? null,
              pendingBackgroundTaskCount: pendingBackgroundTaskCounts.get(threadRow.threadId) ?? 0,
              latestReplyPreview: latestReplyPreviews.get(threadRow.threadId),
            });
            const messageActivityAt = messageActivityByThread.get(threadRow.threadId);
            return messageActivityAt === undefined
              ? thread
              : Object.assign(thread, { updatedAt: maxIso(thread.updatedAt, messageActivityAt) });
          });
        }),
      )
      .pipe(
        Effect.mapError((error) => {
          if (isPersistenceError(error)) {
            return error;
          }
          return toPersistenceSqlError(`${tracePrefix}:query`)(error);
        }),
      );
  };

  const getThreadShellById: ProjectionSnapshotQueryShape["getThreadShellById"] = (
    threadId,
    options,
  ) =>
    options?.includeLatestMessageActivity === true
      ? getThreadShellsByIds([threadId], options).pipe(
          Effect.map((threads) => Option.fromNullishOr(threads[0])),
        )
      : sql
          .withTransaction(
            loadThreadShell(threadId, "ProjectionSnapshotQuery.getThreadShellById", options),
          )
          .pipe(
            Effect.mapError((error) => {
              if (isPersistenceError(error)) {
                return error;
              }
              return toPersistenceSqlError("ProjectionSnapshotQuery.getThreadShellById:query")(
                error,
              );
            }),
          );

  const findSyntheticSubagentParentThread: ProjectionSnapshotQueryShape["findSyntheticSubagentParentThread"] =
    (threadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const parentRow = yield* getSyntheticSubagentParentThreadRow({ threadId }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.findSyntheticSubagentParentThread:getThread:query",
                  "ProjectionSnapshotQuery.findSyntheticSubagentParentThread:getThread:decodeRow",
                ),
              ),
              Effect.flatMap((option) =>
                decodeProjectionThreadOptionForCurrentSettings(
                  option,
                  "ProjectionSnapshotQuery.findSyntheticSubagentParentThread:getThread:decodeModelSelection",
                ),
              ),
            );
            if (Option.isNone(parentRow)) {
              return Option.none<OrchestrationThreadShell>();
            }
            return yield* loadThreadShell(
              parentRow.value.threadId,
              "ProjectionSnapshotQuery.findSyntheticSubagentParentThread",
            );
          }),
        )
        .pipe(
          Effect.mapError((error) => {
            if (isPersistenceError(error)) {
              return error;
            }
            return toPersistenceSqlError(
              "ProjectionSnapshotQuery.findSyntheticSubagentParentThread:query",
            )(error);
          }),
        );

  // Hydrate a full thread detail projection without opening its own transaction.
  // Returns the raw projected thread without the final OrchestrationThread
  // validation so callers can run that CPU-bound decode outside the SQL
  // transaction (the single shared connection stays blocked for its duration).
  const loadThreadDetailRaw = (
    threadId: ThreadId,
    options: {
      readonly messageLimit: number | null;
      readonly tracePrefix: string;
      // Client transcripts only: server commands keep the stored message rows.
      readonly linkTurnRequests?: boolean;
      // Server reads that never look at the timeline skip its query, the most
      // expensive part of a detail read on long threads. Defaults to true.
      readonly includeActivities?: boolean;
      readonly includeLiveCheckpoints?: boolean;
    } = {
      messageLimit: MAX_THREAD_MESSAGES,
      tracePrefix: "ProjectionSnapshotQuery.getThreadDetailById",
    },
  ) =>
    Effect.gen(function* () {
      const threadRow = yield* getThreadRowById({ threadId }).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            `${options.tracePrefix}:getThread:query`,
            `${options.tracePrefix}:getThread:decodeRow`,
          ),
        ),
        Effect.flatMap((option) =>
          decodeProjectionThreadOptionForCurrentSettings(
            option,
            `${options.tracePrefix}:getThread:decodeModelSelection`,
          ),
        ),
      );
      if (Option.isNone(threadRow)) {
        return Option.none<ReturnType<typeof toProjectedThread>>();
      }

      const [
        messageRows,
        proposedPlanRows,
        activityRows,
        pendingInteractionRows,
        checkpointRows,
        latestTurnRow,
        sessionRow,
        turnRequestMessageRows,
      ] = yield* Effect.all([
        listThreadMessageRowsByThread({ threadId, maxMessages: options.messageLimit }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${options.tracePrefix}:listMessages:query`,
              `${options.tracePrefix}:listMessages:decodeRows`,
            ),
          ),
        ),
        listThreadProposedPlanRowsByThread({ threadId }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${options.tracePrefix}:listPlans:query`,
              `${options.tracePrefix}:listPlans:decodeRows`,
            ),
          ),
        ),
        options.includeActivities === false
          ? Effect.succeed([])
          : listThreadActivityRowsByThread({ threadId }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  `${options.tracePrefix}:listActivities:query`,
                  `${options.tracePrefix}:listActivities:decodeRows`,
                ),
              ),
            ),
        listPendingInteractionRowsByThread({ threadId }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${options.tracePrefix}:listPendingInteractions:query`,
              `${options.tracePrefix}:listPendingInteractions:decodeRows`,
            ),
          ),
        ),
        listCheckpointRowsByThread({
          threadId,
          includeLiveCheckpoints: options.includeLiveCheckpoints,
        }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${options.tracePrefix}:listCheckpoints:query`,
              `${options.tracePrefix}:listCheckpoints:decodeRows`,
            ),
          ),
        ),
        getLatestTurnRowByThread({ threadId }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${options.tracePrefix}:getLatestTurn:query`,
              `${options.tracePrefix}:getLatestTurn:decodeRow`,
            ),
          ),
        ),
        getThreadSessionRowByThread({ threadId }).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              `${options.tracePrefix}:getSession:query`,
              `${options.tracePrefix}:getSession:decodeRow`,
            ),
          ),
        ),
        options.linkTurnRequests === true
          ? listTurnRequestMessageRowsByThread({ threadId }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  `${options.tracePrefix}:listTurnRequestMessages:query`,
                  `${options.tracePrefix}:listTurnRequestMessages:decodeRows`,
                ),
              ),
            )
          : Effect.succeed([]),
      ]);

      const segmentRows = yield* loadMessageSegments(messageRows, options.tracePrefix);
      const requestedTurnIdByMessageId = new Map(
        turnRequestMessageRows.map((row) => [row.messageId, row.turnId] as const),
      );
      const thread = toProjectedThread({
        threadRow: threadRow.value,
        latestTurn: Option.match(latestTurnRow, {
          onNone: () => null,
          onSome: (row) => toProjectedLatestTurn(row),
        }),
        messages: attachThreadMessageSegments(messageRows, segmentRows).map((row) =>
          withRequestedTurnId(
            orchestrationMessageFromProjectionRow(row),
            requestedTurnIdByMessageId,
          ),
        ),
        proposedPlans: proposedPlanRows.map((row) => toProjectedProposedPlan(row)),
        activities: activityRows.map((row) => toProjectedActivity(row)),
        pendingInteractions: pendingInteractionRows,
        checkpoints: checkpointRows.map((row) => toProjectedCheckpoint(row)),
        session: Option.match(sessionRow, {
          onNone: () => null,
          onSome: (row) => toProjectedSession(row),
        }),
      });

      return Option.some(thread);
    });

  // Read the raw detail in one transaction. Every constituent row is already
  // validated by its SqlSchema decoder inside loadThreadDetailRaw, so skipping
  // a redundant whole-thread re-decode avoids walking thousands of activities
  // and messages a second time on every detail read.
  const readThreadDetail = (
    threadId: ThreadId,
    options: {
      readonly messageLimit: number | null;
      readonly tracePrefix: string;
      readonly includeActivities?: boolean;
    },
  ) =>
    sql.withTransaction(loadThreadDetailRaw(threadId, options)).pipe(
      Effect.mapError((error) => {
        if (isPersistenceError(error)) {
          return error;
        }
        return toPersistenceSqlError(`${options.tracePrefix}:query`)(error);
      }),
    );

  const getThreadMentionContextById: ProjectionSnapshotQueryShape["getThreadMentionContextById"] = (
    threadId,
    options,
  ) => {
    const tracePrefix = "ProjectionSnapshotQuery.getThreadMentionContextById";
    return sql
      .withTransaction(
        Effect.gen(function* () {
          const threadRow = yield* getThreadRowById({ threadId }).pipe(
            Effect.mapError(
              toPersistenceSqlOrDecodeError(
                `${tracePrefix}:getThread:query`,
                `${tracePrefix}:getThread:decodeRow`,
              ),
            ),
            Effect.flatMap((option) =>
              decodeProjectionThreadOptionForCurrentSettings(
                option,
                `${tracePrefix}:getThread:decodeModelSelection`,
              ),
            ),
          );
          if (Option.isNone(threadRow)) {
            return Option.none<OrchestrationThreadMentionContext>();
          }
          const [messageRows, messageCount] = yield* Effect.all([
            listThreadMessageRowsByThread({
              threadId,
              maxMessages: options.messageLimit,
            }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  `${tracePrefix}:listMessages:query`,
                  `${tracePrefix}:listMessages:decodeRows`,
                ),
              ),
            ),
            countThreadMessageRows({ threadId }).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  `${tracePrefix}:countMessages:query`,
                  `${tracePrefix}:countMessages:decodeRow`,
                ),
              ),
            ),
          ]);
          const segmentRows = yield* loadMessageSegments(messageRows, tracePrefix);
          return Option.some<OrchestrationThreadMentionContext>({
            id: threadRow.value.threadId,
            title: threadRow.value.title,
            modelSelection: threadRow.value.modelSelection,
            messages: attachThreadMessageSegments(messageRows, segmentRows).map(
              orchestrationMessageFromProjectionRow,
            ),
            totalMessageCount: Math.min(messageCount.count, MAX_THREAD_MESSAGES),
          });
        }),
      )
      .pipe(
        Effect.mapError((error) => {
          if (isPersistenceError(error)) {
            return error;
          }
          return toPersistenceSqlError(`${tracePrefix}:query`)(error);
        }),
      );
  };

  const getThreadDetailById: ProjectionSnapshotQueryShape["getThreadDetailById"] = (threadId) =>
    readThreadDetail(threadId, {
      messageLimit: MAX_THREAD_MESSAGES,
      tracePrefix: "ProjectionSnapshotQuery.getThreadDetailById",
    });

  const getThreadDetailWithoutActivitiesById: ProjectionSnapshotQueryShape["getThreadDetailWithoutActivitiesById"] =
    (threadId) =>
      readThreadDetail(threadId, {
        messageLimit: MAX_THREAD_MESSAGES,
        tracePrefix: "ProjectionSnapshotQuery.getThreadDetailWithoutActivitiesById",
        includeActivities: false,
      }).pipe(
        Effect.map(
          Option.map(
            ({ activities: _activities, ...thread }): OrchestrationThreadWithoutActivities =>
              thread,
          ),
        ),
      );

  const getThreadDetailForExportById: ProjectionSnapshotQueryShape["getThreadDetailForExportById"] =
    (threadId) =>
      readThreadDetail(threadId, {
        messageLimit: null,
        tracePrefix: "ProjectionSnapshotQuery.getThreadDetailForExportById",
      });

  // Reject large or unsettled conversations before materializing any message bodies.
  const readThreadForRemoteHandoff: ProjectionSnapshotQueryShape["readThreadForRemoteHandoff"] = (
    threadId,
  ) => {
    const trace = "ProjectionSnapshotQuery.readThreadForRemoteHandoff";
    return sql
      .withTransaction(
        Effect.gen(function* () {
          const row = yield* getThreadRowById({ threadId }).pipe(
            Effect.flatMap((option) =>
              decodeProjectionThreadOptionForCurrentSettings(option, trace),
            ),
          );
          if (Option.isNone(row)) return { status: "missing" } as const;
          const [latestTurn, session, [state], [size]] = yield* Effect.all([
            getLatestTurnRowByThread({ threadId }),
            getThreadSessionRowByThread({ threadId }),
            sql<{ readonly busy: number }>`
              SELECT (
                EXISTS(SELECT 1 FROM provider_session_runtime AS runtime WHERE thread_id = ${threadId}
                  AND json_extract(runtime_payload_json, '$.activeTurnId') IS NOT NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM projection_turns AS turn WHERE turn.thread_id = runtime.thread_id
                      AND turn.turn_id = json_extract(runtime.runtime_payload_json, '$.activeTurnId')
                      AND turn.state IN ('completed', 'interrupted', 'error')
                  ))
                OR EXISTS(SELECT 1 FROM queued_turn_promotions WHERE thread_id = ${threadId}
                  AND state IN ('queued', 'promoting'))
                OR EXISTS(SELECT 1 FROM projection_turns WHERE thread_id = ${threadId}
                  AND turn_id IS NULL AND state = 'pending' AND checkpoint_turn_count IS NULL)
                OR EXISTS(SELECT 1 FROM projection_pending_interactions WHERE thread_id = ${threadId}
                  AND status <> 'confirmed')
                OR EXISTS(SELECT 1 FROM projection_thread_messages WHERE thread_id = ${threadId}
                  AND is_streaming = 1)
                OR (
                  SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events
                ) > (
                  SELECT COALESCE(MIN(last_applied_sequence), 0) FROM projection_state
                  WHERE ${sql.in("projector", REQUIRED_SNAPSHOT_PROJECTORS)}
                    AND (SELECT COUNT(*) FROM projection_state WHERE ${sql.in("projector", REQUIRED_SNAPSHOT_PROJECTORS)})
                      = ${REQUIRED_SNAPSHOT_PROJECTORS.length}
                )
              ) AS busy
            `,
            sql<{ readonly count: number; readonly bytes: number; readonly unsupported: number }>`
              SELECT
                COUNT(*) AS count,
                COALESCE(SUM(length(CAST(COALESCE(text_json, text) AS BLOB))), 0)
                  + (SELECT COALESCE(SUM(length(CAST(text_json AS BLOB))), 0)
                     FROM message_text_chunks WHERE thread_id = ${threadId}) AS bytes,
                COALESCE(MAX(
                  role NOT IN ('user', 'assistant')
                  OR COALESCE(json_array_length(attachments_json), 0) > 0
                  OR COALESCE(json_array_length(skills_json), 0) > 0
                  OR COALESCE(json_array_length(mentions_json), 0) > 0
                  OR async_user_input_json IS NOT NULL
                ), 0) AS unsupported
              FROM projection_thread_messages
              WHERE thread_id = ${threadId}
            `,
          ]);
          if (
            state?.busy ||
            row.value.claudeCacheReview ||
            row.value.usageLimitRecovery ||
            threadHasInFlightTurn({
              latestTurn: Option.getOrNull(Option.map(latestTurn, toProjectedLatestTurn)),
              session: Option.getOrNull(Option.map(session, toProjectedSession)),
            })
          ) {
            return { status: "busy" } as const;
          }
          if (!size?.count) return { status: "empty" } as const;
          if (
            size.count > REMOTE_THREAD_HANDOFF_MAX_MESSAGES ||
            size.bytes > REMOTE_THREAD_HANDOFF_MAX_BYTES
          )
            return { status: "oversized" } as const;
          if (row.value.isProjectImport || size.unsupported)
            return { status: "unsupported" } as const;

          const messages = yield* listThreadMessageRowsByThread({ threadId, maxMessages: null });
          const portable = [];
          for (const message of messages) {
            if (message.isStreaming === 1) return { status: "busy" } as const;
            if (message.role === "system") return { status: "unsupported" } as const;
            const text = joinMessageTextChunks(message);
            if (message.role === "user" && hasMachineLocalPromptContext(text, message.messageId))
              return { status: "unsupported" } as const;
            portable.push({
              messageId: message.messageId,
              role: message.role,
              text,
              ...(message.dispatchOrigin ? { dispatchOrigin: message.dispatchOrigin } : {}),
              createdAt: message.createdAt,
              updatedAt: message.updatedAt,
            });
          }
          if (!portable.some((message) => message.text.trim().length > 0))
            return { status: "empty" } as const;
          return {
            status: "ready",
            transcript: {
              title: row.value.title,
              sourceProvider: row.value.modelSelection.provider,
              messages: portable,
            },
          } as const;
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          isPersistenceError(error)
            ? error
            : toPersistenceSqlOrDecodeError(`${trace}:query`, `${trace}:decode`)(error),
        ),
      );
  };

  // Capture the projection cursor and thread detail in one transaction so the
  // snapshot fence cannot advance past the detail payload the client receives.
  // Schema validation runs once, after the transaction commits: the decode of a
  // full transcript is CPU-bound and must not hold the shared SQL connection.
  const getThreadDetailSnapshotById: ProjectionSnapshotQueryShape["getThreadDetailSnapshotById"] = (
    threadId,
  ) =>
    sql
      .withTransaction(
        Effect.all([
          loadThreadDetailRaw(threadId, {
            messageLimit: MAX_THREAD_MESSAGES,
            tracePrefix: "ProjectionSnapshotQuery.getThreadDetailSnapshotById",
            linkTurnRequests: true,
            includeLiveCheckpoints: true,
          }),
          listProjectionStateRows(undefined).pipe(
            Effect.mapError(
              toPersistenceSqlOrDecodeError(
                "ProjectionSnapshotQuery.getThreadDetailSnapshotById:listProjectionState:query",
                "ProjectionSnapshotQuery.getThreadDetailSnapshotById:listProjectionState:decodeRows",
              ),
            ),
          ),
          sql<{ historyRevisionSequence: number }>`
            SELECT COALESCE(MAX(sequence), 0) AS "historyRevisionSequence"
            FROM orchestration_events
            -- The unary plus keeps SQLite off the per-stream index, which would walk every
            -- event of the thread. It then seeks the (event_type, stream_id) index instead.
            WHERE +aggregate_kind = 'thread' AND stream_id = ${threadId}
              AND event_type IN ('thread.reverted', 'thread.conversation-rolled-back')
              AND sequence <= COALESCE((
                SELECT MIN(last_applied_sequence) FROM projection_state
                WHERE ${sql.in("projector", REQUIRED_SNAPSHOT_PROJECTORS)}
              ), 0)
          `.pipe(
            Effect.mapError(
              toPersistenceSqlError(
                "ProjectionSnapshotQuery.getThreadDetailSnapshotById:historyRevision:query",
              ),
            ),
          ),
        ]),
      )
      .pipe(
        Effect.flatMap(([threadDetail, stateRows, revisions]) => {
          if (Option.isNone(threadDetail)) {
            return Effect.succeed(Option.none<OrchestrationThreadDetailSnapshot>());
          }
          return computeSnapshotSequence(stateRows).pipe(
            Effect.map((snapshotSequence) =>
              Option.some<OrchestrationThreadDetailSnapshot>({
                snapshotSequence,
                thread: threadDetail.value,
                historyRevisionSequence: Math.max(
                  0,
                  Math.trunc(revisions[0]?.historyRevisionSequence ?? 0),
                ),
              }),
            ),
          );
        }),
        Effect.mapError((error) => {
          if (isPersistenceError(error)) {
            return error;
          }
          return toPersistenceSqlError("ProjectionSnapshotQuery.getThreadDetailSnapshotById:query")(
            error,
          );
        }),
      );

  const listActiveSnoozedThreads: NonNullable<
    ProjectionSnapshotQueryShape["listActiveSnoozedThreads"]
  > = () =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const [rows, stateRows] = yield* Effect.all([
            listActiveSnoozedThreadRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.listActiveSnoozedThreads:query",
                  "ProjectionSnapshotQuery.listActiveSnoozedThreads:decodeRows",
                ),
              ),
            ),
            listProjectionStateRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.listActiveSnoozedThreads:listProjectionState:query",
                  "ProjectionSnapshotQuery.listActiveSnoozedThreads:listProjectionState:decodeRows",
                ),
              ),
            ),
          ]);
          return {
            snapshotSequence: yield* computeSnapshotSequence(stateRows),
            threads: rows.map((row) => ({
              id: row.threadId,
              snoozedUntil: row.snoozedUntil,
            })),
          };
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          isPersistenceError(error)
            ? error
            : toPersistenceSqlError("ProjectionSnapshotQuery.listActiveSnoozedThreads:query")(
                error,
              ),
        ),
      );

  const listActiveUsageLimitRecoveryThreads: NonNullable<
    ProjectionSnapshotQueryShape["listActiveUsageLimitRecoveryThreads"]
  > = () =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const [rows, stateRows] = yield* Effect.all([
            listActiveUsageLimitRecoveryThreadRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.listActiveUsageLimitRecoveryThreads:query",
                  "ProjectionSnapshotQuery.listActiveUsageLimitRecoveryThreads:decodeRows",
                ),
              ),
            ),
            listProjectionStateRows(undefined).pipe(
              Effect.mapError(
                toPersistenceSqlOrDecodeError(
                  "ProjectionSnapshotQuery.listActiveUsageLimitRecoveryThreads:listProjectionState:query",
                  "ProjectionSnapshotQuery.listActiveUsageLimitRecoveryThreads:listProjectionState:decodeRows",
                ),
              ),
            ),
          ]);
          return {
            snapshotSequence: yield* computeSnapshotSequence(stateRows),
            threads: rows.map((row) => ({
              id: row.threadId,
              usageLimitRecovery: row.usageLimitRecovery,
            })),
          };
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          isPersistenceError(error)
            ? error
            : toPersistenceSqlError(
                "ProjectionSnapshotQuery.listActiveUsageLimitRecoveryThreads:query",
              )(error),
        ),
      );

  return {
    getCommandReadModel,
    getSnapshot,
    getShellSnapshot,
    invalidateShellSnapshotMemo,
    withShellSnapshotMemoSuspended,
    getCounts,
    getSnapshotSequence,
    listStaleInFlightThreadIds,
    listStaleInFlightThreadPage,
    listManagedWorktreeThreads,
    readManagedWorktreeUsage,
    listActiveSnoozedThreads,
    listActiveUsageLimitRecoveryThreads,
    getActiveProjectByWorkspaceRoot,
    getProjectShellById,
    getProjectShellsByIds,
    getSpaceShellById,
    getFirstActiveThreadIdByProjectId,
    getThreadCheckpointContext,
    getThreadTurnDiffContext,
    getLatestTurnByThreadId,
    listGeneratedImageActivitiesByTurn,
    listTaskLifecycleActivitiesByThreads,
    getFullThreadDiffContext,
    getThreadShellById,
    getThreadShellsByIds,
    threadIdExistsIncludingDeleted,
    findSyntheticSubagentParentThread,
    getThreadDetailById,
    getThreadDetailWithoutActivitiesById,
    getThreadMentionContextById,
    getThreadDetailForExportById,
    readThreadForRemoteHandoff,
    getThreadDetailSnapshotById,
  } satisfies ProjectionSnapshotQueryShape;
});

export const OrchestrationProjectionSnapshotQueryLive = Layer.effect(
  ProjectionSnapshotQuery,
  makeProjectionSnapshotQuery,
);
