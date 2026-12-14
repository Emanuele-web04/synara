import {
  makeMessageTextChunks,
  encodeMessageTextFallback,
} from "../../persistence/messageTextChunks.ts";
import {
  ApprovalRequestId,
  CommandId,
  type OrchestrationEvent,
  type ProjectionPendingInteractionStatus,
} from "@synara/contracts";
import { resolveHumanMessageAt } from "@synara/shared/threadSummary";
import { isSidechatThread } from "@synara/shared/sidechatThread";
import { clearRemovedAsyncUserInputResponses } from "@synara/shared/asyncUserInput";
import { isGroupContainerKind } from "@synara/shared/projectContainers";
import { pullRequestLinksFromEventPayload } from "@synara/shared/threadPullRequestLinks";
import {
  addPinnedMessage,
  removePinnedMessage,
  setPinnedMessageDone,
  setPinnedMessageLabel,
} from "@synara/shared/pinnedMessages";
import {
  createStalePendingInteractionMatcher,
  isPendingInteractionAwaitingResponse,
} from "@synara/shared/pendingInteractions";
import { resolveModelSelectionInstanceId } from "@synara/shared/providerInstances";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Layer, Option, Path, Stream } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { toPersistenceSqlError, type ProjectionRepositoryError } from "../../persistence/Errors.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { ManagedAttachmentRepository } from "../../persistence/Services/ManagedAttachments.ts";
import {
  type ProjectionPendingInteractionRepositoryShape,
  ProjectionPendingInteractionRepository,
} from "../../persistence/Services/ProjectionPendingInteractions.ts";
import { ProjectionProjectRepository } from "../../persistence/Services/ProjectionProjects.ts";
import { ProjectionSpaceRepository } from "../../persistence/Services/ProjectionSpaces.ts";
import { ProjectionStateRepository } from "../../persistence/Services/ProjectionState.ts";
import { ProjectionThreadActivityRepository } from "../../persistence/Services/ProjectionThreadActivities.ts";
import {
  type ProjectionThreadMessage,
  type ProjectionThreadMessageRepositoryShape,
  ProjectionThreadMessageRepository,
} from "../../persistence/Services/ProjectionThreadMessages.ts";
import {
  type ProjectionThreadProposedPlanRepositoryShape,
  ProjectionThreadProposedPlanRepository,
} from "../../persistence/Services/ProjectionThreadProposedPlans.ts";
import { ProjectionThreadSessionRepository } from "../../persistence/Services/ProjectionThreadSessions.ts";
import {
  type ProjectionTurn,
  ProjectionTurnRepository,
} from "../../persistence/Services/ProjectionTurns.ts";
import {
  type ProjectionThread,
  ProjectionThreadRepository,
} from "../../persistence/Services/ProjectionThreads.ts";
import { ProjectionPendingInteractionRepositoryLive } from "../../persistence/Layers/ProjectionPendingInteractions.ts";
import { ProjectionProjectRepositoryLive } from "../../persistence/Layers/ProjectionProjects.ts";
import { ProjectionSpaceRepositoryLive } from "../../persistence/Layers/ProjectionSpaces.ts";
import { ProjectionStateRepositoryLive } from "../../persistence/Layers/ProjectionState.ts";
import { ProjectionThreadActivityRepositoryLive } from "../../persistence/Layers/ProjectionThreadActivities.ts";
import { ProjectionThreadMessageRepositoryLive } from "../../persistence/Layers/ProjectionThreadMessages.ts";
import { ProjectionThreadProposedPlanRepositoryLive } from "../../persistence/Layers/ProjectionThreadProposedPlans.ts";
import { ProjectionThreadSessionRepositoryLive } from "../../persistence/Layers/ProjectionThreadSessions.ts";
import { ProjectionTurnRepositoryLive } from "../../persistence/Layers/ProjectionTurns.ts";
import { ProjectionThreadRepositoryLive } from "../../persistence/Layers/ProjectionThreads.ts";
import { ManagedAttachmentRepositoryLive } from "../../persistence/Layers/ManagedAttachments.ts";
import { ServerConfig } from "../../config.ts";
import { deriveTurnStopActivity } from "@synara/shared/turnStopActivity";
import {
  OrchestrationProjectionPipeline,
  type OrchestrationProjectionPipelineShape,
  type ShellMetadataOrchestrationEvent,
} from "../Services/ProjectionPipeline.ts";
import {
  applyProjectMetadataProjection,
  advanceProjectMetadataSnapshotState,
  PROJECT_METADATA_SNAPSHOT_PROJECTORS,
} from "../projectMetadataProjection.ts";
import { applySpaceMetadataProjection } from "../spaceMetadataProjection.ts";
import { resolveStableMessageTurnId } from "../messageTurnId.ts";
import { maxIso, settleTurnStateFromSession } from "../turnLifecycle.ts";
import {
  canAdoptFirstTurnProvider,
  deriveTurnStartModelSelection,
  deriveTurnStartSession,
} from "../turnStartSession.ts";
import {
  attachmentRelativePath,
  parseAttachmentIdFromRelativePath,
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import { inlineVisualThreadDirectory } from "../../inlineVisualStore.ts";
import {
  DEFERRED_THREAD_SHELL_SUMMARY_EVENT_TYPES,
  shouldApplyDeferredThreadShellSummary,
  shouldApplyThreadsProjection,
  THREAD_PROJECTION_EVENT_TYPES,
} from "../threadShellEvents.ts";
import { canProjectTurnModelSelectionForSession } from "../projector.ts";

export const ORCHESTRATION_PROJECTOR_NAMES = {
  hot: "projection.hot",
  projects: "projection.projects",
  threads: "projection.threads",
  threadShellSummaries: "projection.thread-shell-summaries",
  threadMessages: "projection.thread-messages",
  threadProposedPlans: "projection.thread-proposed-plans",
  threadActivities: "projection.thread-activities",
  threadSessions: "projection.thread-sessions",
  threadTurns: "projection.thread-turns",
  checkpoints: "projection.checkpoints",
  // Preserve the established cursor identity. Migration 062 resets it so the
  // widened projector replays approval and user-input history exactly once.
  pendingInteractions: "projection.pending-approvals",
} as const;

type ProjectorName =
  (typeof ORCHESTRATION_PROJECTOR_NAMES)[keyof typeof ORCHESTRATION_PROJECTOR_NAMES];

interface ProjectorDefinition {
  readonly name: ProjectorName;
  readonly shouldApply?: (event: OrchestrationEvent) => boolean;
  readonly replayFilter: {
    readonly eventTypes: ReadonlyArray<OrchestrationEvent["type"]>;
    readonly activityKinds?: ReadonlyArray<string>;
  };
  readonly apply: (
    event: OrchestrationEvent,
    attachmentSideEffects: AttachmentSideEffects,
  ) => Effect.Effect<void, ProjectionRepositoryError>;
}

interface AttachmentSideEffects {
  readonly deletedThreadIds: Set<string>;
  readonly prunedThreadRelativePaths: Map<string, Set<string>>;
}

function payloadRecord(payload: unknown): Record<string, unknown> | undefined {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : undefined;
}

function payloadNonEmptyString(payload: unknown, key: string): string | null {
  const value = payloadRecord(payload)?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function extractActivityRequestId(payload: unknown): ApprovalRequestId | null {
  const requestId = payloadRecord(payload)?.requestId;
  return typeof requestId === "string" ? ApprovalRequestId.makeUnsafe(requestId) : null;
}

function extractApprovalFailureSettlementStatus(
  payload: unknown,
): "retryable" | "uncertain" | null {
  const status = payloadRecord(payload)?.settlementStatus;
  return status === "retryable" || status === "uncertain" ? status : null;
}

const PROJECT_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "space.created",
  "space.meta-updated",
  "space.order-updated",
  "space.deleted",
  "project.created",
  "project.meta-updated",
  "project.deleted",
]);

const THREAD_MESSAGE_PROJECTION_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.message-sent",
  "thread.async-user-input-answered",
  "thread.reverted",
  "thread.conversation-rolled-back",
]);

const THREAD_PROPOSED_PLAN_PROJECTION_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.proposed-plan-upserted",
  "thread.reverted",
  "thread.conversation-rolled-back",
]);

const THREAD_ACTIVITY_PROJECTION_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.activity-appended",
  "thread.turn-interrupt-requested",
  "thread.reverted",
  "thread.conversation-rolled-back",
]);

const THREAD_SESSION_PROJECTION_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.turn-start-requested",
  "thread.session-set",
]);

const THREAD_TURN_PROJECTION_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.deleted",
  "thread.claude-cache-set",
  "thread.archived",
  "thread.session-stop-requested",
  "thread.claude-cache-response-requested",
  "thread.turn-start-requested",
  "thread.session-set",
  "thread.turn-diff-completed",
  "thread.reverted",
  "thread.conversation-rolled-back",
]);

const PENDING_INTERACTION_ACTIVITY_KINDS = new Set([
  "approval.requested",
  "approval.resolved",
  "provider.approval.respond.failed",
  "user-input.requested",
  "user-input.resolved",
  "provider.user-input.respond.failed",
]);

const PENDING_INTERACTION_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.activity-appended",
  "thread.approval-response-requested",
  "thread.user-input-response-requested",
]);

function shouldApplyThreadTurnsProjection(event: OrchestrationEvent): boolean {
  return (
    THREAD_TURN_PROJECTION_EVENT_TYPES.has(event.type) ||
    (event.type === "thread.message-sent" &&
      event.payload.role === "assistant" &&
      event.payload.turnId !== null)
  );
}

function shouldApplyPendingInteractionsProjection(event: OrchestrationEvent): boolean {
  return (
    event.type === "thread.approval-response-requested" ||
    event.type === "thread.user-input-response-requested" ||
    (event.type === "thread.activity-appended" &&
      PENDING_INTERACTION_ACTIVITY_KINDS.has(event.payload.activity.kind))
  );
}

// Destructive history edits are rare and rebuild from bounded/indexed summary queries.
const withRebuiltThreadShellSummary = Effect.fn(function* (input: {
  readonly thread: ProjectionThread;
  readonly projectionThreadMessageRepository: ProjectionThreadMessageRepositoryShape;
  readonly projectionThreadProposedPlanRepository: ProjectionThreadProposedPlanRepositoryShape;
  readonly projectionPendingInteractionRepository: ProjectionPendingInteractionRepositoryShape;
}) {
  const [latestUserMessageAt, latestHumanMessageAt, latestPlan, pendingCounts] = yield* Effect.all([
    input.projectionThreadMessageRepository.getLatestUserMessageAt({
      threadId: input.thread.threadId,
    }),
    input.projectionThreadMessageRepository.getLatestHumanMessageAt({
      threadId: input.thread.threadId,
    }),
    input.projectionThreadProposedPlanRepository.getLatestSummaryByThreadId({
      threadId: input.thread.threadId,
      preferredTurnId: input.thread.latestTurnId,
    }),
    input.projectionPendingInteractionRepository.getPendingCountsByThreadId({
      threadId: input.thread.threadId,
    }),
  ]);

  return {
    ...input.thread,
    latestUserMessageAt,
    latestHumanMessageAt,
    pendingApprovalCount: pendingCounts.pendingApprovalCount,
    pendingUserInputCount: pendingCounts.pendingUserInputCount,
    hasActionableProposedPlan:
      Option.isSome(latestPlan) && latestPlan.value.implementedAt === null ? 1 : 0,
  } satisfies ProjectionThread;
});

const withRefreshedActionablePlanSummary = Effect.fn(function* (input: {
  readonly thread: ProjectionThread;
  readonly projectionThreadProposedPlanRepository: ProjectionThreadProposedPlanRepositoryShape;
}) {
  const latestPlan = yield* input.projectionThreadProposedPlanRepository.getLatestSummaryByThreadId(
    {
      threadId: input.thread.threadId,
      preferredTurnId: input.thread.latestTurnId,
    },
  );
  return {
    ...input.thread,
    hasActionableProposedPlan:
      Option.isSome(latestPlan) && latestPlan.value.implementedAt === null ? 1 : 0,
  } satisfies ProjectionThread;
});

function retainProjectionTurnsAfterRevert(
  turns: ReadonlyArray<ProjectionTurn>,
  turnCount: number,
): ReadonlyArray<ProjectionTurn> {
  return turns.filter(
    (turn) =>
      turn.turnId !== null &&
      turn.checkpointTurnCount !== null &&
      turn.checkpointTurnCount <= turnCount,
  );
}

function retainProjectionMessagesAfterRevert(
  messages: ReadonlyArray<ProjectionThreadMessage>,
  turns: ReadonlyArray<ProjectionTurn>,
  turnCount: number,
): ReadonlyArray<ProjectionThreadMessage> {
  const retainedMessageIds = new Set<string>();
  const retainedTurnIds = new Set<string>();
  const keptTurns = retainProjectionTurnsAfterRevert(turns, turnCount);
  for (const turn of keptTurns) {
    if (turn.turnId !== null) {
      retainedTurnIds.add(turn.turnId);
    }
    if (turn.pendingMessageId !== null) {
      retainedMessageIds.add(turn.pendingMessageId);
    }
    if (turn.assistantMessageId !== null) {
      retainedMessageIds.add(turn.assistantMessageId);
    }
  }

  for (const message of messages) {
    if (message.role === "system") {
      retainedMessageIds.add(message.messageId);
      continue;
    }
    if (message.turnId !== null && retainedTurnIds.has(message.turnId)) {
      retainedMessageIds.add(message.messageId);
    }
  }

  for (const role of ["user", "assistant"] as const) {
    const retainedCount = messages.filter(
      (message) => message.role === role && retainedMessageIds.has(message.messageId),
    ).length;
    const missingCount = Math.max(0, turnCount - retainedCount);
    if (missingCount > 0) {
      for (const message of messages
        .filter(
          (message) =>
            message.role === role &&
            !retainedMessageIds.has(message.messageId) &&
            (message.turnId === null || retainedTurnIds.has(message.turnId)),
        )
        .slice(0, missingCount)) {
        retainedMessageIds.add(message.messageId);
      }
    }
  }

  return messages.filter((message) => retainedMessageIds.has(message.messageId));
}

function retainTurnScopedProjectionRowsAfterRevert<
  Row extends { readonly turnId: ProjectionTurn["turnId"] },
>(
  rows: ReadonlyArray<Row>,
  turns: ReadonlyArray<ProjectionTurn>,
  turnCount: number,
): ReadonlyArray<Row> {
  const retainedTurnIds = new Set(
    retainProjectionTurnsAfterRevert(turns, turnCount).flatMap((turn) =>
      turn.turnId === null ? [] : [turn.turnId],
    ),
  );
  return rows.filter((row) => row.turnId === null || retainedTurnIds.has(row.turnId));
}

function rollbackProjectionMessagesFromMessage(
  messages: ReadonlyArray<ProjectionThreadMessage>,
  messageId: string,
): {
  readonly keptRows: ReadonlyArray<ProjectionThreadMessage>;
  readonly removedTurnIds: ReadonlySet<string>;
  readonly changed: boolean;
} {
  const targetIndex = messages.findIndex((message) => message.messageId === messageId);
  if (targetIndex < 0) {
    return { keptRows: messages, removedTurnIds: new Set(), changed: false };
  }
  const removedRows = messages.slice(targetIndex);
  return {
    keptRows: messages.slice(0, targetIndex),
    removedTurnIds: new Set(
      removedRows.flatMap((message) => (message.turnId === null ? [] : [message.turnId])),
    ),
    changed: true,
  };
}

function retainTurnScopedProjectionRowsAfterConversationRollback<
  Row extends { readonly turnId: string | null },
>(rows: ReadonlyArray<Row>, removedTurnIds: ReadonlySet<string>): ReadonlyArray<Row> {
  if (removedTurnIds.size === 0) return rows;
  return rows.filter((row) => row.turnId === null || !removedTurnIds.has(row.turnId));
}

function collectThreadAttachmentRelativePaths(
  threadId: string,
  messages: ReadonlyArray<ProjectionThreadMessage>,
): Set<string> {
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const relativePaths = new Set<string>();
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      if (attachment.type !== "image" && attachment.type !== "file") {
        continue;
      }
      if (attachment.id.startsWith("att_v2_")) {
        relativePaths.add(attachmentRelativePath(attachment));
        continue;
      }
      if (!threadSegment) {
        continue;
      }
      if (parseThreadSegmentFromAttachmentId(attachment.id) !== threadSegment) {
        continue;
      }
      relativePaths.add(attachmentRelativePath(attachment));
    }
  }
  return relativePaths;
}

const runAttachmentSideEffects = Effect.fn(function* (sideEffects: AttachmentSideEffects) {
  const serverConfig = yield* Effect.service(ServerConfig);
  const fileSystem = yield* Effect.service(FileSystem.FileSystem);
  const path = yield* Effect.service(Path.Path);

  const attachmentsRootDir = serverConfig.attachmentsDir;
  const attachmentRootEntries = yield* fileSystem
    .readDirectory(attachmentsRootDir, { recursive: false })
    .pipe(Effect.catch(() => Effect.succeed([] as Array<string>)));

  const resolveThreadAttachmentEntry = (threadSegment: string, entry: string) => {
    const relativePath = entry.replace(/^[/\\]+/, "").replace(/\\/g, "/");
    if (relativePath.length === 0 || relativePath.includes("/")) return undefined;
    const attachmentId = parseAttachmentIdFromRelativePath(relativePath);
    if (!attachmentId) return undefined;
    return parseThreadSegmentFromAttachmentId(attachmentId) === threadSegment
      ? relativePath
      : undefined;
  };

  yield* Effect.forEach(sideEffects.deletedThreadIds, (threadId) =>
    Effect.gen(function* () {
      const threadSegment = toSafeThreadAttachmentSegment(threadId);
      if (!threadSegment) {
        yield* Effect.logWarning("skipping attachment cleanup for unsafe thread id", {
          threadId,
        });
        return;
      }

      yield* Effect.forEach(attachmentRootEntries, (entry) => {
        const relativePath = resolveThreadAttachmentEntry(threadSegment, entry);
        return relativePath
          ? fileSystem.remove(path.join(attachmentsRootDir, relativePath), { force: true })
          : Effect.void;
      });
      // Inline visuals live in their own per-thread folder, outside the scan above.
      const visualsDirectory = inlineVisualThreadDirectory({
        attachmentsDir: attachmentsRootDir,
        threadId,
      });
      if (visualsDirectory !== null) {
        yield* fileSystem.remove(visualsDirectory, { recursive: true, force: true });
      }
    }),
  );

  yield* Effect.forEach(
    sideEffects.prunedThreadRelativePaths.entries(),
    ([threadId, keptThreadRelativePaths]) => {
      if (sideEffects.deletedThreadIds.has(threadId)) {
        return Effect.void;
      }
      return Effect.gen(function* () {
        const threadSegment = toSafeThreadAttachmentSegment(threadId);
        if (!threadSegment) {
          yield* Effect.logWarning("skipping attachment prune for unsafe thread id", { threadId });
          return;
        }
        yield* Effect.forEach(attachmentRootEntries, (entry) =>
          Effect.gen(function* () {
            const relativePath = resolveThreadAttachmentEntry(threadSegment, entry);
            if (!relativePath) return;

            const absolutePath = path.join(attachmentsRootDir, relativePath);
            const fileInfo = yield* fileSystem
              .stat(absolutePath)
              .pipe(Effect.catch(() => Effect.succeed(null)));
            if (!fileInfo || fileInfo.type !== "File") return;

            if (!keptThreadRelativePaths.has(relativePath)) {
              yield* fileSystem.remove(absolutePath, { force: true });
            }
          }),
        );
      });
    },
  );
});

const makeOrchestrationProjectionPipeline = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = yield* OrchestrationEventStore;
  const managedAttachments = yield* ManagedAttachmentRepository;
  const projectionStateRepository = yield* ProjectionStateRepository;
  const projectionProjectRepository = yield* ProjectionProjectRepository;
  const projectionSpaceRepository = yield* ProjectionSpaceRepository;
  const projectionThreadRepository = yield* ProjectionThreadRepository;
  const projectionThreadMessageRepository = yield* ProjectionThreadMessageRepository;
  const projectionThreadProposedPlanRepository = yield* ProjectionThreadProposedPlanRepository;
  const projectionThreadActivityRepository = yield* ProjectionThreadActivityRepository;
  const projectionThreadSessionRepository = yield* ProjectionThreadSessionRepository;
  const projectionTurnRepository = yield* ProjectionTurnRepository;
  const projectionPendingInteractionRepository = yield* ProjectionPendingInteractionRepository;

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig;

  const applyProjectsProjection: ProjectorDefinition["apply"] = (event, _attachmentSideEffects) => {
    switch (event.type) {
      case "project.created":
      case "project.meta-updated":
      case "project.deleted":
        return applyProjectMetadataProjection({ event, projectionProjectRepository }).pipe(
          Effect.asVoid,
        );
      case "space.created":
      case "space.meta-updated":
      case "space.order-updated":
        return applySpaceMetadataProjection({ event, projectionSpaceRepository }).pipe(
          Effect.asVoid,
        );
      case "space.deleted":
        return applySpaceMetadataProjection({ event, projectionSpaceRepository }).pipe(
          Effect.andThen(
            projectionProjectRepository.clearSpaceAssignments({
              spaceId: event.payload.spaceId,
              updatedAt: event.payload.deletedAt,
            }),
          ),
          Effect.asVoid,
        );
      default:
        return Effect.void;
    }
  };

  const updateThreadProjection = Effect.fnUntraced(function* (
    threadId: ProjectionThread["threadId"],
    update: (thread: ProjectionThread) => ProjectionThread,
  ) {
    const existing = yield* projectionThreadRepository.getById({ threadId });
    if (Option.isSome(existing)) {
      yield* projectionThreadRepository.upsert(update(existing.value));
    }
  });

  const applyThreadsProjection: ProjectorDefinition["apply"] = (event, attachmentSideEffects) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.session-stop-requested":
        case "thread.turn-interrupt-requested": {
          if (event.payload.usageLimitRecoveryCancelledAt === undefined) return;
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            usageLimitRecoveryCancelledAt: event.payload.usageLimitRecoveryCancelledAt,
            usageLimitRecoveryCancelledTurnId:
              event.payload.usageLimitRecoveryCancelledTurnId ?? null,
          }));
        }
        case "thread.created": {
          const project = yield* projectionProjectRepository.getById({
            projectId: event.payload.projectId,
          });
          const isStudio = Option.isSome(project) && isGroupContainerKind(project.value.kind);
          yield* projectionThreadRepository.upsert({
            threadId: event.payload.threadId,
            projectId: event.payload.projectId,
            title: event.payload.title,
            modelSelection: event.payload.modelSelection,
            runtimeMode: event.payload.runtimeMode,
            interactionMode: event.payload.interactionMode,
            envMode: isStudio ? "local" : (event.payload.envMode ?? "local"),
            branch: isStudio ? null : event.payload.branch,
            worktreePath: isStudio ? null : event.payload.worktreePath,
            workingDirectory: isStudio
              ? (event.payload.workingDirectory ?? event.payload.worktreePath)
              : (event.payload.workingDirectory ?? null),
            associatedWorktreePath: isStudio
              ? null
              : (event.payload.associatedWorktreePath ?? null),
            associatedWorktreeBranch: isStudio
              ? null
              : (event.payload.associatedWorktreeBranch ?? null),
            associatedWorktreeRef: isStudio ? null : (event.payload.associatedWorktreeRef ?? null),
            createBranchFlowCompleted: isStudio
              ? false
              : (event.payload.createBranchFlowCompleted ?? false),
            isPinned: event.payload.isPinned ?? false,
            parentThreadId: event.payload.parentThreadId ?? null,
            creationSource: event.payload.creationSource ?? null,
            sourceThreadId: event.payload.sourceThreadId ?? null,
            sourceTurnId: event.payload.sourceTurnId ?? null,
            gatewayOperationId: event.payload.gatewayOperationId ?? null,
            gatewayOperationIndex: event.payload.gatewayOperationIndex ?? null,
            subagentAgentId: event.payload.subagentAgentId ?? null,
            subagentNickname: event.payload.subagentNickname ?? null,
            subagentRole: event.payload.subagentRole ?? null,
            forkSourceThreadId: event.payload.forkSourceThreadId,
            forkSourceMessageId: event.payload.forkSourceMessageId ?? null,
            sidechatSourceThreadId: event.payload.sidechatSourceThreadId,
            sidechatContext: event.payload.sidechatContext,
            sidechatLastActivityAt: event.payload.sidechatLastActivityAt,
            sidechatExpiredAt: event.payload.sidechatExpiredAt,
            lastKnownPr: event.payload.lastKnownPr ?? null,
            pullRequests:
              pullRequestLinksFromEventPayload(event.payload, event.payload.createdAt) ?? [],
            latestTurnId: null,
            handoff: event.payload.handoff,
            pinnedMessages: null,
            notes: null,
            goal: null,
            goalStartedAt: null,
            goalPausedAt: null,
            goalAchievements: null,
            latestUserMessageAt: null,
            latestHumanMessageAt: null,
            pendingApprovalCount: 0,
            pendingUserInputCount: 0,
            hasActionableProposedPlan: 0,
            createdAt: event.payload.createdAt,
            updatedAt: event.payload.updatedAt,
            archivedAt: null,
            settledAt: null,
            snoozedUntil: null,
            snoozeReminderAt: null,
            deletedAt: null,
          });
          return;
        }

        case "thread.meta-updated": {
          if (event.payload.projectId !== undefined) {
            // A repeated import must reopen the same conversation in its new project.
            yield* sql`UPDATE project_import_origins SET project_id = ${event.payload.projectId}
              WHERE thread_id = ${event.payload.threadId}`.pipe(
              Effect.mapError(toPersistenceSqlError("ProjectionPipeline.moveThreadOrigin")),
            );
          }
          const currentThread = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          const project = Option.isSome(currentThread)
            ? yield* projectionProjectRepository.getById({
                projectId: currentThread.value.projectId,
              })
            : Option.none();
          const isStudio = Option.isSome(project) && isGroupContainerKind(project.value.kind);
          const pullRequests = pullRequestLinksFromEventPayload(
            event.payload,
            event.payload.updatedAt,
          );
          return yield* updateThreadProjection(event.payload.threadId, (thread) => {
            const nextCreateBranchFlowCompleted =
              event.payload.createBranchFlowCompleted !== undefined
                ? event.payload.createBranchFlowCompleted
                : event.payload.branch !== undefined && event.payload.branch !== thread.branch
                  ? false
                  : undefined;
            return {
              ...thread,
              ...(event.payload.projectId !== undefined
                ? { projectId: event.payload.projectId }
                : {}),
              ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
              ...(event.payload.modelSelection !== undefined
                ? { modelSelection: event.payload.modelSelection }
                : {}),
              ...(isStudio
                ? {
                    envMode: "local" as const,
                    branch: null,
                    worktreePath: null,
                    workingDirectory:
                      event.payload.workingDirectory !== undefined
                        ? event.payload.workingDirectory
                        : event.payload.worktreePath !== undefined
                          ? event.payload.worktreePath
                          : (thread.workingDirectory ?? thread.worktreePath),
                  }
                : {
                    ...(event.payload.envMode !== undefined
                      ? { envMode: event.payload.envMode }
                      : {}),
                    ...(event.payload.branch !== undefined ? { branch: event.payload.branch } : {}),
                    ...(event.payload.worktreePath !== undefined
                      ? { worktreePath: event.payload.worktreePath }
                      : {}),
                    ...(event.payload.workingDirectory !== undefined
                      ? { workingDirectory: event.payload.workingDirectory }
                      : {}),
                  }),
              ...(event.payload.associatedWorktreePath !== undefined
                ? { associatedWorktreePath: event.payload.associatedWorktreePath }
                : {}),
              ...(event.payload.associatedWorktreeBranch !== undefined
                ? { associatedWorktreeBranch: event.payload.associatedWorktreeBranch }
                : {}),
              ...(event.payload.associatedWorktreeRef !== undefined
                ? { associatedWorktreeRef: event.payload.associatedWorktreeRef }
                : {}),
              ...(nextCreateBranchFlowCompleted !== undefined
                ? { createBranchFlowCompleted: nextCreateBranchFlowCompleted }
                : {}),
              ...(isStudio
                ? {
                    associatedWorktreePath: null,
                    associatedWorktreeBranch: null,
                    associatedWorktreeRef: null,
                    createBranchFlowCompleted: false,
                  }
                : {}),
              ...(event.payload.isPinned !== undefined ? { isPinned: event.payload.isPinned } : {}),
              ...(event.payload.settledAt !== undefined
                ? { settledAt: event.payload.settledAt }
                : {}),
              ...(event.payload.usageLimitRecoverySource !== undefined
                ? { usageLimitRecoverySource: event.payload.usageLimitRecoverySource }
                : {}),
              ...(event.payload.usageLimitRecovery !== undefined
                ? { usageLimitRecovery: event.payload.usageLimitRecovery }
                : {}),
              ...(event.payload.usageLimitRecoveryCancelledAt !== undefined
                ? { usageLimitRecoveryCancelledAt: event.payload.usageLimitRecoveryCancelledAt }
                : {}),
              ...(event.payload.usageLimitRecoveryCancelledTurnId !== undefined
                ? {
                    usageLimitRecoveryCancelledTurnId:
                      event.payload.usageLimitRecoveryCancelledTurnId,
                  }
                : {}),
              ...(event.payload.usageLimitRecoveryLastResetAt !== undefined
                ? { usageLimitRecoveryLastResetAt: event.payload.usageLimitRecoveryLastResetAt }
                : {}),
              ...(event.payload.snoozedUntil !== undefined
                ? { snoozedUntil: event.payload.snoozedUntil }
                : {}),
              ...(event.payload.snoozeReminderAt !== undefined
                ? { snoozeReminderAt: event.payload.snoozeReminderAt }
                : {}),
              ...(event.payload.parentThreadId !== undefined
                ? { parentThreadId: event.payload.parentThreadId }
                : {}),
              ...(event.payload.subagentAgentId !== undefined
                ? { subagentAgentId: event.payload.subagentAgentId }
                : {}),
              ...(event.payload.subagentNickname !== undefined
                ? { subagentNickname: event.payload.subagentNickname }
                : {}),
              ...(event.payload.subagentRole !== undefined
                ? { subagentRole: event.payload.subagentRole }
                : {}),
              ...(event.payload.lastKnownPr !== undefined
                ? { lastKnownPr: event.payload.lastKnownPr }
                : {}),
              ...(pullRequests !== undefined ? { pullRequests } : {}),
              ...(event.payload.handoff !== undefined ? { handoff: event.payload.handoff } : {}),
              ...(event.payload.pinnedMessages !== undefined
                ? { pinnedMessages: event.payload.pinnedMessages }
                : {}),

              ...(event.payload.notes !== undefined ? { notes: event.payload.notes } : {}),
              ...(event.payload.goal !== undefined ? { goal: event.payload.goal } : {}),
              ...(event.payload.goalStartedAt !== undefined
                ? { goalStartedAt: event.payload.goalStartedAt }
                : {}),
              ...(event.payload.goalPausedAt !== undefined
                ? { goalPausedAt: event.payload.goalPausedAt }
                : {}),
              ...(event.payload.goalAchievements !== undefined
                ? { goalAchievements: event.payload.goalAchievements }
                : {}),
              updatedAt: event.payload.updatedAt,
            };
          });
        }

        case "thread.pinned-message-added":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            pinnedMessages: addPinnedMessage(thread.pinnedMessages, event.payload.pin),
            updatedAt: event.payload.updatedAt,
          }));

        case "thread.pinned-message-removed":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            pinnedMessages: removePinnedMessage(thread.pinnedMessages, event.payload.messageId),
            updatedAt: event.payload.updatedAt,
          }));

        case "thread.pinned-message-done-set":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            pinnedMessages: setPinnedMessageDone(
              thread.pinnedMessages,
              event.payload.messageId,
              event.payload.done,
            ),
            updatedAt: event.payload.updatedAt,
          }));

        case "thread.pinned-message-label-set":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            pinnedMessages: setPinnedMessageLabel(
              thread.pinnedMessages,
              event.payload.messageId,
              event.payload.label,
            ),
            updatedAt: event.payload.updatedAt,
          }));

        case "thread.claude-cache-set":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            claudeCacheReview: event.payload.review,
            updatedAt: event.payload.updatedAt,
          }));

        case "thread.runtime-mode-set":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            runtimeMode: event.payload.runtimeMode,
            updatedAt: event.payload.updatedAt,
          }));

        case "thread.interaction-mode-set":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            interactionMode: event.payload.interactionMode,
            updatedAt: event.payload.updatedAt,
          }));

        case "thread.sidechat-activity-recorded":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            sidechatLastActivityAt: event.payload.lastActivityAt,
            updatedAt: event.payload.lastActivityAt,
          }));

        case "thread.sidechat-expired":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            sidechatExpiredAt: event.payload.expiredAt,
            updatedAt: event.payload.expiredAt,
          }));

        case "thread.turn-start-requested": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const session = yield* projectionThreadSessionRepository.getByThreadId({
            threadId: event.payload.threadId,
          });
          const hasLatestTurn = existingRow.value.latestTurnId !== null;
          const hasSession = Option.isSome(session);
          // `canAdoptFirstTurnProvider` only consults the transcript on a brand-new
          // thread (no turn, no session). This projector runs inside the hot
          // turn-start commit, so an established thread must not pay a full
          // transcript + text-segment load just to have it discarded.
          const messages =
            hasLatestTurn || hasSession
              ? []
              : yield* projectionThreadMessageRepository.listByThreadId({
                  threadId: event.payload.threadId,
                });
          // The provider reactor may still reject an instance switch for a
          // bound thread after this event is projected. Only adopt a selection
          // routed at another instance on a fresh thread, so a rejected switch
          // cannot overwrite the thread's working selection.
          const canAdoptFirstTurnSelection = canAdoptFirstTurnProvider({
            hasLatestTurn,
            hasSession,
            messages,
          });
          const requestedModelSelection = event.payload.modelSelection;
          const requestedInstanceId =
            requestedModelSelection === undefined
              ? null
              : resolveModelSelectionInstanceId(requestedModelSelection);
          const canAdoptRequestedInstance =
            requestedModelSelection === undefined ||
            (requestedInstanceId !== null &&
              canProjectTurnModelSelectionForSession(
                Option.getOrNull(session),
                requestedInstanceId,
              ) &&
              (Option.isSome(session) ||
                requestedInstanceId ===
                  resolveModelSelectionInstanceId(existingRow.value.modelSelection) ||
                canAdoptFirstTurnSelection));
          const projectedModelSelection = deriveTurnStartModelSelection({
            currentModelSelection: existingRow.value.modelSelection,
            requestedModelSelection: canAdoptRequestedInstance
              ? requestedModelSelection
              : undefined,
            canAdoptRequestedProvider: canAdoptFirstTurnSelection,
          });
          // Automation-dispatched turns run with the automation's modes but must not
          // repaint the thread's persisted modes: on a heartbeat target thread the
          // user's own composer selection has to survive the automation turn.
          const adoptTurnModes = event.payload.dispatchOrigin !== "automation";
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            ...(projectedModelSelection !== existingRow.value.modelSelection
              ? { modelSelection: projectedModelSelection }
              : {}),
            ...(adoptTurnModes
              ? {
                  runtimeMode: event.payload.runtimeMode,
                  interactionMode: event.payload.interactionMode,
                }
              : {}),
            ...(isSidechatThread(existingRow.value)
              ? { sidechatLastActivityAt: event.payload.createdAt }
              : {}),
            updatedAt: event.payload.createdAt,
          });
          return;
        }

        // Turn completion must advance updated_at here too, or projection repair
        // replay regresses it to the turn start (re-marks read chats unread).
        // Monotonic: stale events (retries, imports) carry earlier occurredAt.
        case "thread.session-set":
        case "thread.turn-diff-completed":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            updatedAt: maxIso(thread.updatedAt, event.occurredAt),
          }));

        case "thread.deleted": {
          attachmentSideEffects.deletedThreadIds.add(event.payload.threadId);
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            deletedAt: event.payload.deletedAt,
            usageLimitRecovery: null,
            usageLimitRecoverySource: null,
            snoozedUntil: null,
            snoozeReminderAt: null,
            updatedAt: event.payload.deletedAt,
          }));
        }

        case "thread.archived": {
          const archivedAt =
            event.payload.archivedAt ?? event.payload.updatedAt ?? event.occurredAt;
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            archivedAt,
            usageLimitRecovery: null,
            usageLimitRecoverySource: null,
            snoozedUntil: null,
            snoozeReminderAt: null,
            updatedAt: event.payload.updatedAt ?? archivedAt,
          }));
        }

        case "thread.unarchived":
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            archivedAt: null,
            updatedAt: event.payload.updatedAt ?? event.payload.unarchivedAt ?? event.occurredAt,
          }));

        default:
          return;
      }
    });

  // Shell notifications read these persisted fields at the published event's
  // sequence. Commit their indexed summaries after the other hot projectors.
  const applyThreadShellSummariesProjection: ProjectorDefinition["apply"] = (event) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.message-sent": {
          if (!shouldApplyDeferredThreadShellSummary(event)) {
            return;
          }
          const humanMessageAt = resolveHumanMessageAt(event.payload);
          return yield* updateThreadProjection(event.payload.threadId, (thread) => ({
            ...thread,
            latestUserMessageAt: maxIso(thread.latestUserMessageAt, event.payload.createdAt),
            latestHumanMessageAt:
              humanMessageAt === null
                ? (thread.latestHumanMessageAt ?? null)
                : maxIso(thread.latestHumanMessageAt ?? null, humanMessageAt),
            updatedAt: maxIso(thread.updatedAt, event.occurredAt),
          }));
        }

        case "thread.proposed-plan-upserted": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const nextRow = yield* withRefreshedActionablePlanSummary({
            thread: {
              ...existingRow.value,
              updatedAt: maxIso(existingRow.value.updatedAt, event.occurredAt),
            },
            projectionThreadProposedPlanRepository,
          });
          yield* projectionThreadRepository.upsert(nextRow);
          return;
        }

        case "thread.reverted":
        case "thread.conversation-rolled-back": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const nextRow = yield* withRebuiltThreadShellSummary({
            thread: {
              ...existingRow.value,
              latestTurnId: null,
              updatedAt: maxIso(existingRow.value.updatedAt, event.occurredAt),
            },
            projectionThreadMessageRepository,
            projectionThreadProposedPlanRepository,
            projectionPendingInteractionRepository,
          });
          yield* projectionThreadRepository.upsert(nextRow);
          return;
        }

        case "thread.session-set":
        case "thread.turn-diff-completed": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const nextRow = yield* withRefreshedActionablePlanSummary({
            thread: {
              ...existingRow.value,
              ...(event.type === "thread.session-set" &&
              isSidechatThread(existingRow.value) &&
              !existingRow.value.sidechatExpiredAt
                ? {
                    sidechatLastActivityAt: maxIso(
                      existingRow.value.sidechatLastActivityAt ?? null,
                      event.payload.session.updatedAt,
                    ),
                  }
                : {}),
              latestTurnId:
                event.type === "thread.session-set"
                  ? (event.payload.session.activeTurnId ?? existingRow.value.latestTurnId)
                  : event.payload.preserveLatestTurn
                    ? existingRow.value.latestTurnId
                    : event.payload.turnId,
              updatedAt: maxIso(existingRow.value.updatedAt, event.occurredAt),
            },
            projectionThreadProposedPlanRepository,
          });
          yield* projectionThreadRepository.upsert(nextRow);
          return;
        }

        default:
          return;
      }
    });

  const messageTextChunks = makeMessageTextChunks(sql);

  const applyThreadMessagesProjection: ProjectorDefinition["apply"] = (
    event,
    attachmentSideEffects,
  ) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.async-user-input-answered": {
          const existingMessage = yield* projectionThreadMessageRepository.getByThreadAndMessageId({
            threadId: event.payload.threadId,
            messageId: event.payload.messageId,
          });
          if (Option.isSome(existingMessage) && existingMessage.value.asyncUserInput) {
            yield* projectionThreadMessageRepository.upsert({
              ...existingMessage.value,
              asyncUserInput: {
                ...existingMessage.value.asyncUserInput,
                response: event.payload.response,
                responseSequence: event.sequence,
              },
            });
          }
          return;
        }
        case "thread.message-sent": {
          if (event.payload.role === "assistant") {
            if (event.payload.streaming) {
              yield* messageTextChunks.append(event);
              return;
            }
            if (yield* messageTextChunks.hasApplied(event)) return;
          }
          const existingMessage = yield* projectionThreadMessageRepository.getByThreadAndMessageId({
            threadId: event.payload.threadId,
            messageId: event.payload.messageId,
          });
          const resolvedText =
            Option.isSome(existingMessage) && event.payload.streaming
              ? `${existingMessage.value.text}${event.payload.text}`
              : Option.isSome(existingMessage) && event.payload.text.length === 0
                ? existingMessage.value.text
                : event.payload.text;
          if (!event.payload.streaming && event.payload.role === "assistant") {
            const segments = Option.isSome(existingMessage)
              ? (existingMessage.value.textSegments ?? [])
              : [];
            if (
              segments.length > 1 &&
              segments.map((segment) => segment.text).join("") === resolvedText
            ) {
              for (const [index, segment] of segments.entries()) {
                yield* sql`UPDATE message_text_segments SET text = ${segment.text},
                  text_json = ${encodeMessageTextFallback(segment.text)},
                  ended_at = ${index === segments.length - 1 ? event.payload.updatedAt : segment.endedAt}
                  WHERE thread_id = ${event.payload.threadId} AND message_id = ${event.payload.messageId} AND sequence = ${segment.sequence}`.pipe(
                  Effect.mapError(
                    toPersistenceSqlError("ProjectionPipeline.materializeMessageTextSegments"),
                  ),
                );
              }
            } else {
              yield* sql`DELETE FROM message_text_segments WHERE thread_id = ${event.payload.threadId} AND message_id = ${event.payload.messageId}`.pipe(
                Effect.mapError(
                  toPersistenceSqlError("ProjectionPipeline.deleteMessageTextSegments"),
                ),
              );
            }
          }
          const nextAttachments =
            event.payload.attachments !== undefined
              ? event.payload.attachments
              : Option.isSome(existingMessage)
                ? existingMessage.value.attachments
                : undefined;
          yield* projectionThreadMessageRepository.upsert({
            messageId: event.payload.messageId,
            threadId: event.payload.threadId,
            turnId: resolveStableMessageTurnId({
              existingTurnId: Option.isSome(existingMessage) ? existingMessage.value.turnId : null,
              incomingTurnId: event.payload.turnId,
            }),
            role: event.payload.role,
            text: resolvedText,
            ...(nextAttachments !== undefined ? { attachments: [...nextAttachments] } : {}),
            ...(event.payload.skills !== undefined ? { skills: event.payload.skills } : {}),
            ...(event.payload.mentions !== undefined ? { mentions: event.payload.mentions } : {}),
            ...(event.payload.asyncUserInput !== undefined
              ? { asyncUserInput: event.payload.asyncUserInput }
              : {}),
            ...(event.payload.dispatchMode !== undefined
              ? { dispatchMode: event.payload.dispatchMode }
              : {}),
            ...(event.payload.dispatchOrigin !== undefined
              ? { dispatchOrigin: event.payload.dispatchOrigin }
              : {}),
            ...(event.payload.startsNewTurn !== undefined
              ? { startsNewTurn: event.payload.startsNewTurn }
              : {}),
            isStreaming: event.payload.streaming,
            source: event.payload.source,
            sequence: Option.isSome(existingMessage)
              ? (existingMessage.value.sequence ?? event.sequence)
              : event.sequence,
            createdAt:
              (Option.isSome(existingMessage) ? existingMessage.value.createdAt : null) ??
              event.payload.createdAt,
            updatedAt: event.payload.updatedAt,
          });
          if (event.payload.role === "assistant") yield* messageTextChunks.settle(event);
          return;
        }

        case "thread.reverted":
        case "thread.conversation-rolled-back": {
          if (event.type === "thread.conversation-rolled-back" && event.payload.numTurns === 0) {
            return;
          }
          const existingRows = yield* projectionThreadMessageRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          if (existingRows.length === 0) {
            return;
          }
          let keptRows: typeof existingRows;
          if (event.type === "thread.reverted") {
            keptRows = retainProjectionMessagesAfterRevert(
              existingRows,
              yield* projectionTurnRepository.listByThreadId({
                threadId: event.payload.threadId,
              }),
              event.payload.turnCount,
            );
            if (keptRows.length === existingRows.length) {
              return;
            }
          } else {
            const rollback = rollbackProjectionMessagesFromMessage(
              existingRows,
              event.payload.messageId,
            );
            if (!rollback.changed) {
              return;
            }
            keptRows = rollback.keptRows;
          }

          yield* projectionThreadMessageRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          keptRows = clearRemovedAsyncUserInputResponses(
            keptRows,
            new Set(keptRows.map((message) => message.messageId)),
            event.sequence,
          );
          yield* Effect.forEach(keptRows, projectionThreadMessageRepository.upsert);
          // Reinserted retained messages must still reject deltas from before
          // this rollback, even though their chunk rows have been compacted.
          yield* sql`UPDATE projection_thread_messages SET text_event_sequence = ${event.sequence}
            WHERE thread_id = ${event.payload.threadId}`.pipe(
            Effect.mapError(toPersistenceSqlError("ProjectionPipeline.retainMessageTextSequence")),
          );
          // The rollback rewrites message history, so the repository deletion
          // intentionally drops all derived segment boundaries for the thread.
          if (event.type === "thread.reverted" || event.payload.skipAttachmentPrune !== true) {
            attachmentSideEffects.prunedThreadRelativePaths.set(
              event.payload.threadId,
              collectThreadAttachmentRelativePaths(event.payload.threadId, keptRows),
            );
          }
          return;
        }

        default:
          return;
      }
    });

  const applyThreadProposedPlansProjection: ProjectorDefinition["apply"] = (
    event,
    _attachmentSideEffects,
  ) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.proposed-plan-upserted":
          yield* projectionThreadProposedPlanRepository.upsert({
            planId: event.payload.proposedPlan.id,
            threadId: event.payload.threadId,
            turnId: event.payload.proposedPlan.turnId,
            planMarkdown: event.payload.proposedPlan.planMarkdown,
            implementedAt: event.payload.proposedPlan.implementedAt,
            implementationThreadId: event.payload.proposedPlan.implementationThreadId,
            createdAt: event.payload.proposedPlan.createdAt,
            updatedAt: event.payload.proposedPlan.updatedAt,
          });
          return;

        case "thread.reverted":
        case "thread.conversation-rolled-back": {
          const existingRows = yield* projectionThreadProposedPlanRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          if (existingRows.length === 0) {
            return;
          }
          const keptRows =
            event.type === "thread.reverted"
              ? retainTurnScopedProjectionRowsAfterRevert(
                  existingRows,
                  yield* projectionTurnRepository.listByThreadId({
                    threadId: event.payload.threadId,
                  }),
                  event.payload.turnCount,
                )
              : retainTurnScopedProjectionRowsAfterConversationRollback(
                  existingRows,
                  new Set(event.payload.removedTurnIds ?? []),
                );
          if (keptRows.length === existingRows.length) {
            return;
          }
          yield* projectionThreadProposedPlanRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          yield* Effect.forEach(keptRows, projectionThreadProposedPlanRepository.upsert);
          return;
        }

        default:
          return;
      }
    });

  const applyThreadActivitiesProjection: ProjectorDefinition["apply"] = (
    event,
    _attachmentSideEffects,
  ) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.turn-interrupt-requested": {
          const session = Option.getOrNull(
            yield* projectionThreadSessionRepository.getByThreadId({
              threadId: event.payload.threadId,
            }),
          );
          const activity = deriveTurnStopActivity(event, session?.activeTurnId ?? null);
          if (activity) {
            yield* projectionThreadActivityRepository.upsert({
              activityId: activity.id,
              threadId: event.payload.threadId,
              turnId: activity.turnId,
              tone: activity.tone,
              kind: activity.kind,
              summary: activity.summary,
              payload: activity.payload,
              sequence: event.sequence,
              createdAt: activity.createdAt,
            });
          }
          return;
        }
        case "thread.activity-appended":
          yield* projectionThreadActivityRepository.upsert({
            activityId: event.payload.activity.id,
            threadId: event.payload.threadId,
            turnId: event.payload.activity.turnId,
            tone: event.payload.activity.tone,
            kind: event.payload.activity.kind,
            summary: event.payload.activity.summary,
            payload: event.payload.activity.payload,
            // The orchestration log is durable and monotonic across provider
            // restarts, unlike provider-local counters that may reset to zero.
            // A server-created activity has no provider sequence and falls back
            // to its own append event's sequence; the snapshot query reports
            // that source so clients never compare it with provider sequences.
            sequence: event.payload.activity.sequence ?? event.sequence,
            createdAt: event.payload.activity.createdAt,
          });
          return;

        case "thread.reverted":
        case "thread.conversation-rolled-back": {
          const existingRows = yield* projectionThreadActivityRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          if (existingRows.length === 0) {
            return;
          }
          const keptRows =
            event.type === "thread.reverted"
              ? retainTurnScopedProjectionRowsAfterRevert(
                  existingRows,
                  yield* projectionTurnRepository.listByThreadId({
                    threadId: event.payload.threadId,
                  }),
                  event.payload.turnCount,
                )
              : retainTurnScopedProjectionRowsAfterConversationRollback(
                  existingRows,
                  new Set(event.payload.removedTurnIds ?? []),
                );
          if (keptRows.length === existingRows.length) {
            return;
          }
          yield* projectionThreadActivityRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          yield* Effect.forEach(keptRows, projectionThreadActivityRepository.upsert);
          return;
        }

        default:
          return;
      }
    });

  const applyThreadSessionsProjection: ProjectorDefinition["apply"] = (
    event,
    _attachmentSideEffects,
  ) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.turn-start-requested": {
          const [currentSession, thread] = yield* Effect.all([
            projectionThreadSessionRepository.getByThreadId({
              threadId: event.payload.threadId,
            }),
            projectionThreadRepository.getById({ threadId: event.payload.threadId }),
          ]);
          const providerInstanceId =
            Option.getOrNull(thread)?.modelSelection.instanceId ??
            Option.getOrNull(currentSession)?.providerInstanceId ??
            event.payload.modelSelection?.instanceId ??
            Option.getOrNull(thread)?.modelSelection.provider ??
            event.payload.modelSelection?.provider;
          const turnStartSession = deriveTurnStartSession({
            threadId: event.payload.threadId,
            currentSession: Option.getOrNull(currentSession),
            providerName:
              Option.getOrNull(thread)?.modelSelection.provider ??
              Option.getOrNull(currentSession)?.providerName ??
              event.payload.modelSelection?.provider ??
              null,
            ...(providerInstanceId !== undefined ? { providerInstanceId } : {}),
            requestedRuntimeMode: event.payload.runtimeMode,
            requestedAt: event.payload.createdAt,
          });
          if (turnStartSession !== null) {
            yield* projectionThreadSessionRepository.upsert({
              ...turnStartSession,
              lastActivityAt: event.payload.createdAt,
              lastProgressAt: event.payload.createdAt,
              providerInstanceId: turnStartSession.providerInstanceId ?? null,
            });
          }
          return;
        }

        case "thread.session-set":
          yield* projectionThreadSessionRepository.upsert({
            threadId: event.payload.threadId,
            status: event.payload.session.status,
            providerName: event.payload.session.providerName,
            providerInstanceId: event.payload.session.providerInstanceId ?? null,
            supportsNativeTurnSteering: event.payload.session.supportsNativeTurnSteering ?? null,
            runtimeMode: event.payload.session.runtimeMode,
            activeTurnId: event.payload.session.activeTurnId,
            lastError: event.payload.session.lastError,
            lastActivityAt: event.payload.session.lastActivityAt ?? null,
            lastProgressAt: event.payload.session.lastProgressAt ?? null,
            updatedAt: event.payload.session.updatedAt,
          });
          return;

        default:
          return;
      }
    });

  const applyThreadTurnsProjection: ProjectorDefinition["apply"] = (
    event,
    _attachmentSideEffects,
  ) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.deleted":
        case "thread.archived":
        case "thread.session-stop-requested":
          yield* projectionTurnRepository.deletePendingTurnStartByThreadId({
            threadId: event.payload.threadId,
          });
          return;
        case "thread.claude-cache-set":
          if (event.payload.review?.status === "compacting") {
            yield* projectionTurnRepository.deletePendingTurnStartByThreadId({
              threadId: event.payload.threadId,
            });
          }
          return;
        case "thread.claude-cache-response-requested":
          if (event.payload.decision === "cancel") {
            yield* projectionTurnRepository.deletePendingTurnStartByThreadId({
              threadId: event.payload.threadId,
            });
          } else if (event.payload.decision === "continue") {
            yield* projectionTurnRepository.replacePendingTurnStart({
              threadId: event.payload.threadId,
              messageId: event.payload.review.messageId,
              sourceProposedPlanThreadId: event.payload.review.sourceProposedPlan?.threadId ?? null,
              sourceProposedPlanId: event.payload.review.sourceProposedPlan?.planId ?? null,
              requestedAt: event.payload.review.requestedAt ?? event.payload.review.createdAt,
            });
          }
          return;

        case "thread.turn-start-requested": {
          yield* projectionTurnRepository.replacePendingTurnStart({
            threadId: event.payload.threadId,
            messageId: event.payload.messageId,
            sourceProposedPlanThreadId: event.payload.sourceProposedPlan?.threadId ?? null,
            sourceProposedPlanId: event.payload.sourceProposedPlan?.planId ?? null,
            requestedAt: event.payload.createdAt,
          });
          return;
        }

        case "thread.session-set": {
          const { threadId, session, pendingResumeMessageId } = event.payload;
          if (session.status === "starting" && pendingResumeMessageId !== undefined) {
            // Link the prepared baseline to the next provider turn without projecting a chat message.
            yield* projectionTurnRepository.replacePendingTurnStart({
              threadId,
              messageId: pendingResumeMessageId,
              sourceProposedPlanThreadId: null,
              sourceProposedPlanId: null,
              requestedAt: session.updatedAt,
            });
          }
          const turnId = session.activeTurnId;
          if (session.status !== "running" || turnId === null) {
            const settledState = settleTurnStateFromSession(event.payload.session, "running");
            if (settledState !== null) {
              // Close the newest still-open turn when the runtime reports that
              // the thread is no longer running. Error sessions may retain the
              // failed turn id for attribution, so prefer that exact open turn
              // before falling back to the newest open row.
              const openTurns = (yield* projectionTurnRepository.listByThreadId({
                threadId: event.payload.threadId,
              }))
                .filter(
                  (
                    row,
                  ): row is ProjectionTurn & {
                    turnId: Exclude<ProjectionTurn["turnId"], null>;
                  } => row.turnId !== null && row.completedAt === null,
                )
                .toSorted(
                  (left, right) =>
                    right.requestedAt.localeCompare(left.requestedAt) ||
                    right.turnId.localeCompare(left.turnId),
                );
              const turnToFinalize =
                (turnId === null ? undefined : openTurns.find((row) => row.turnId === turnId)) ??
                openTurns.at(0);

              if (turnToFinalize) {
                yield* projectionTurnRepository.upsertByTurnId({
                  ...turnToFinalize,
                  state:
                    settleTurnStateFromSession(event.payload.session, turnToFinalize.state) ??
                    turnToFinalize.state,
                  startedAt: turnToFinalize.startedAt ?? event.payload.session.updatedAt,
                  requestedAt: turnToFinalize.requestedAt ?? event.payload.session.updatedAt,
                  completedAt: event.payload.session.updatedAt,
                });
              }
            }
            return;
          }

          const existingTurn = yield* projectionTurnRepository.getByTurnId({
            threadId: event.payload.threadId,
            turnId,
          });
          const pendingTurnStart = yield* projectionTurnRepository.getPendingTurnStartByThreadId({
            threadId: event.payload.threadId,
          });
          if (Option.isSome(existingTurn)) {
            const nextState =
              existingTurn.value.state === "completed" || existingTurn.value.state === "error"
                ? existingTurn.value.state
                : "running";
            yield* projectionTurnRepository.upsertByTurnId({
              ...existingTurn.value,
              state: nextState,
              // Live reconciliation can restore an incorrectly interrupted
              // turn. Its completion timestamp must be reopened with it.
              completedAt: nextState === "running" ? null : existingTurn.value.completedAt,
              pendingMessageId:
                existingTurn.value.pendingMessageId ??
                (Option.isSome(pendingTurnStart) ? pendingTurnStart.value.messageId : null),
              sourceProposedPlanThreadId:
                existingTurn.value.sourceProposedPlanThreadId ??
                (Option.isSome(pendingTurnStart)
                  ? pendingTurnStart.value.sourceProposedPlanThreadId
                  : null),
              sourceProposedPlanId:
                existingTurn.value.sourceProposedPlanId ??
                (Option.isSome(pendingTurnStart)
                  ? pendingTurnStart.value.sourceProposedPlanId
                  : null),
              startedWithoutGitWorkspace:
                existingTurn.value.startedWithoutGitWorkspace === true ||
                (Option.isSome(pendingTurnStart) &&
                  pendingTurnStart.value.startedWithoutGitWorkspace === true),
              startedAt:
                existingTurn.value.startedAt ?? event.payload.session.updatedAt ?? event.occurredAt,
              requestedAt:
                existingTurn.value.requestedAt ??
                (Option.isSome(pendingTurnStart)
                  ? pendingTurnStart.value.requestedAt
                  : event.occurredAt),
            });
          } else {
            yield* projectionTurnRepository.upsertByTurnId({
              turnId,
              threadId: event.payload.threadId,
              pendingMessageId: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.messageId
                : null,
              sourceProposedPlanThreadId: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.sourceProposedPlanThreadId
                : null,
              sourceProposedPlanId: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.sourceProposedPlanId
                : null,
              startedWithoutGitWorkspace: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.startedWithoutGitWorkspace === true
                : false,
              assistantMessageId: null,
              state: "running",
              requestedAt: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.requestedAt
                : event.occurredAt,
              // Keep `startedAt` tied to provider runtime start, not the earlier user dispatch.
              startedAt: event.payload.session.updatedAt ?? event.occurredAt,
              completedAt: null,
              checkpointTurnCount: null,
              checkpointRef: null,
              checkpointStatus: null,
              checkpointFiles: [],
            });
          }

          yield* projectionTurnRepository.deletePendingTurnStartByThreadId({
            threadId: event.payload.threadId,
          });
          return;
        }

        case "thread.message-sent": {
          if (event.payload.turnId === null || event.payload.role !== "assistant") {
            return;
          }
          const existingTurn = yield* projectionTurnRepository.getByTurnId({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
          });
          if (Option.isSome(existingTurn)) {
            const existing = existingTurn.value;
            const existingIsTerminal =
              existing.state === "completed" ||
              existing.state === "error" ||
              existing.state === "interrupted";
            const nextTurn = {
              ...existing,
              assistantMessageId: event.payload.messageId,
              state: event.payload.streaming && !existingIsTerminal ? "running" : existing.state,
              completedAt:
                event.payload.streaming && !existingIsTerminal ? null : existing.completedAt,
              startedAt: existing.startedAt ?? event.payload.createdAt,
              requestedAt: existing.requestedAt ?? event.payload.createdAt,
            } satisfies ProjectionTurn;
            // Every streaming delta of an assistant message replays this event.
            // After the first delta the row already carries these exact values,
            // so skip the rewrite instead of issuing a full-row UPDATE per token.
            if (
              nextTurn.assistantMessageId === existing.assistantMessageId &&
              nextTurn.state === existing.state &&
              nextTurn.completedAt === existing.completedAt &&
              nextTurn.startedAt === existing.startedAt &&
              nextTurn.requestedAt === existing.requestedAt
            ) {
              return;
            }
            yield* projectionTurnRepository.upsertByTurnId(nextTurn);
            return;
          }
          yield* projectionTurnRepository.upsertByTurnId({
            turnId: event.payload.turnId,
            threadId: event.payload.threadId,
            pendingMessageId: null,
            sourceProposedPlanThreadId: null,
            sourceProposedPlanId: null,
            assistantMessageId: event.payload.messageId,
            state: "running",
            requestedAt: event.payload.createdAt,
            startedAt: event.payload.createdAt,
            completedAt: null,
            checkpointTurnCount: null,
            checkpointRef: null,
            checkpointStatus: null,
            checkpointFiles: [],
          });
          return;
        }

        case "thread.turn-interrupt-requested": {
          // An interrupt request is only intent, not confirmation. The provider
          // can still reject it or time out, so we keep the persisted turn state
          // unchanged until a terminal runtime event arrives.
          return;
        }

        case "thread.task-stop-requested": {
          // Same as interrupts: intent only. Task state settles via the
          // provider's task lifecycle events.
          return;
        }

        case "thread.task-background-requested": {
          // Intent only: the provider confirms via a task_updated backgrounded patch.
          return;
        }

        case "thread.turn-diff-completed": {
          const existingTurn = yield* projectionTurnRepository.getByTurnId({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
          });
          const isProviderDiffPlaceholder =
            event.payload.status === "missing" &&
            event.payload.checkpointRef.startsWith("provider-diff:");
          // The session is the lifecycle authority: a checkpoint captured after
          // an interrupt or failure describes files, not how the turn ended.
          const sessionSettledState = Option.match(existingTurn, {
            onNone: () => null,
            onSome: (turn) =>
              turn.state === "interrupted" || turn.state === "error" ? turn.state : null,
          });
          const nextState = isProviderDiffPlaceholder
            ? Option.match(existingTurn, {
                onNone: () => "running" as const,
                onSome: (turn) => turn.state,
              })
            : (sessionSettledState ?? (event.payload.status === "error" ? "error" : "completed"));
          yield* projectionTurnRepository.clearCheckpointTurnConflict({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
            checkpointTurnCount: event.payload.checkpointTurnCount,
          });

          if (Option.isSome(existingTurn)) {
            yield* projectionTurnRepository.upsertByTurnId({
              ...existingTurn.value,
              // Preserve the persisted assistantMessageId when the event payload
              // is null. Placeholder turn-diff events can fire before the
              // assistant message is finalized; they must not erase a real id
              // recorded earlier by thread.message-sent.
              assistantMessageId:
                event.payload.assistantMessageId ?? existingTurn.value.assistantMessageId,
              state: nextState,
              checkpointTurnCount: event.payload.checkpointTurnCount,
              checkpointRef: event.payload.checkpointRef,
              checkpointStatus: event.payload.status,
              checkpointFiles: event.payload.files,
              startedAt: existingTurn.value.startedAt ?? event.payload.completedAt,
              requestedAt: existingTurn.value.requestedAt ?? event.payload.completedAt,
              completedAt: isProviderDiffPlaceholder
                ? existingTurn.value.completedAt
                : event.payload.completedAt,
            });
            return;
          }
          yield* projectionTurnRepository.upsertByTurnId({
            turnId: event.payload.turnId,
            threadId: event.payload.threadId,
            pendingMessageId: null,
            sourceProposedPlanThreadId: null,
            sourceProposedPlanId: null,
            assistantMessageId: event.payload.assistantMessageId,
            state: nextState,
            requestedAt: event.payload.completedAt,
            startedAt: event.payload.completedAt,
            completedAt: isProviderDiffPlaceholder ? null : event.payload.completedAt,
            checkpointTurnCount: event.payload.checkpointTurnCount,
            checkpointRef: event.payload.checkpointRef,
            checkpointStatus: event.payload.status,
            checkpointFiles: event.payload.files,
          });
          return;
        }

        case "thread.reverted":
        case "thread.conversation-rolled-back": {
          const existingTurns = yield* projectionTurnRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          const keptTurns =
            event.type === "thread.reverted"
              ? retainProjectionTurnsAfterRevert(existingTurns, event.payload.turnCount)
              : retainTurnScopedProjectionRowsAfterConversationRollback(
                  existingTurns,
                  new Set(event.payload.removedTurnIds ?? []),
                );
          if (
            event.type === "thread.conversation-rolled-back" &&
            keptTurns.length === existingTurns.length
          ) {
            return;
          }
          yield* projectionTurnRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          yield* Effect.forEach(keptTurns, (turn) =>
            turn.turnId === null
              ? event.type === "thread.reverted" ||
                turn.pendingMessageId === null ||
                turn.state !== "pending" ||
                turn.checkpointTurnCount !== null
                ? Effect.void
                : projectionTurnRepository.replacePendingTurnStart({
                    threadId: turn.threadId,
                    messageId: turn.pendingMessageId,
                    sourceProposedPlanThreadId: turn.sourceProposedPlanThreadId,
                    sourceProposedPlanId: turn.sourceProposedPlanId,
                    requestedAt: turn.requestedAt,
                  })
              : projectionTurnRepository.upsertByTurnId({
                  ...turn,
                  turnId: turn.turnId,
                }),
          );
          return;
        }

        default:
          return;
      }
    });

  const applyCheckpointsProjection: ProjectorDefinition["apply"] = () => Effect.void;

  const updatePendingInteractionShellCount = Effect.fn(function* (input: {
    readonly threadId: ProjectionThread["threadId"];
    readonly interactionKind: "approval" | "userInput";
    readonly previousStatus: ProjectionPendingInteractionStatus | null;
    readonly nextStatus: ProjectionPendingInteractionStatus;
    readonly updatedAt: string;
  }) {
    const delta =
      Number(isPendingInteractionAwaitingResponse(input.nextStatus)) -
      Number(isPendingInteractionAwaitingResponse(input.previousStatus));
    return yield* updateThreadProjection(input.threadId, (thread) => ({
      ...thread,
      ...(input.interactionKind === "approval"
        ? {
            pendingApprovalCount: Math.max(0, thread.pendingApprovalCount + delta),
          }
        : {
            pendingUserInputCount: Math.max(0, thread.pendingUserInputCount + delta),
          }),
      updatedAt: input.updatedAt,
    }));
  });

  const applyPendingInteractionsProjection: ProjectorDefinition["apply"] = (
    event,
    _attachmentSideEffects,
  ) =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.activity-appended": {
          const activity = event.payload.activity;
          const interactionKind =
            activity.kind === "approval.requested" ||
            activity.kind === "approval.resolved" ||
            activity.kind === "provider.approval.respond.failed"
              ? ("approval" as const)
              : activity.kind === "user-input.requested" ||
                  activity.kind === "user-input.resolved" ||
                  activity.kind === "provider.user-input.respond.failed"
                ? ("userInput" as const)
                : null;
          if (interactionKind === null) return;
          const requestId =
            extractActivityRequestId(activity.payload) ?? event.metadata.requestId ?? null;
          if (requestId === null) {
            return;
          }
          const existingRow = yield* projectionPendingInteractionRepository.getByIdentity({
            threadId: event.payload.threadId,
            interactionKind,
            requestId,
          });
          const lifecycleGeneration = payloadNonEmptyString(
            activity.payload,
            "lifecycleGeneration",
          );
          let nextRow: Parameters<typeof projectionPendingInteractionRepository.upsert>[0];
          if (activity.kind === "approval.resolved" || activity.kind === "user-input.resolved") {
            if (
              lifecycleGeneration !== null &&
              Option.isSome(existingRow) &&
              existingRow.value.lifecycleGeneration !== lifecycleGeneration
            ) {
              return;
            }
            const resolvedDecisionRaw =
              interactionKind === "approval" ? payloadRecord(activity.payload)?.decision : null;
            nextRow = {
              interactionKind,
              requestId,
              threadId: event.payload.threadId,
              turnId: Option.isSome(existingRow) ? existingRow.value.turnId : activity.turnId,
              lifecycleGeneration: Option.isSome(existingRow)
                ? existingRow.value.lifecycleGeneration
                : lifecycleGeneration,
              status: "confirmed",
              decision:
                resolvedDecisionRaw === "accept" ||
                resolvedDecisionRaw === "acceptForSession" ||
                resolvedDecisionRaw === "decline" ||
                resolvedDecisionRaw === "cancel"
                  ? resolvedDecisionRaw
                  : null,
              responseCommandId: Option.isSome(existingRow)
                ? existingRow.value.responseCommandId
                : null,
              responseRequestedAt: Option.isSome(existingRow)
                ? existingRow.value.responseRequestedAt
                : null,
              createdAt: Option.isSome(existingRow)
                ? existingRow.value.createdAt
                : activity.createdAt,
              resolvedAt: activity.createdAt,
            } as const;
          } else if (
            activity.kind === "provider.approval.respond.failed" ||
            activity.kind === "provider.user-input.respond.failed"
          ) {
            if (Option.isNone(existingRow)) {
              return;
            }
            const responseCommandIdValue = payloadNonEmptyString(
              activity.payload,
              "responseCommandId",
            );
            if (responseCommandIdValue === null) {
              // Reconciliation (server restart, provider session restart)
              // reports stale requests without a claiming response command: no
              // response was in flight, but the provider callback that could
              // consume the interaction is gone. Settle the row anyway —
              // leaving it `pending` kept threads answerable-looking forever
              // while every actual response hit a dead provider.
              if (
                existingRow.value.status === "confirmed" ||
                !createStalePendingInteractionMatcher([activity])(existingRow.value)
              ) {
                return;
              }
              nextRow = {
                ...existingRow.value,
                status: "confirmed",
                resolvedAt: activity.createdAt,
              };
            } else {
              if (existingRow.value.status !== "responding") {
                return;
              }
              if (
                lifecycleGeneration !== null &&
                existingRow.value.lifecycleGeneration !== lifecycleGeneration
              ) {
                return;
              }
              const responseCommandId = CommandId.makeUnsafe(responseCommandIdValue);
              if (existingRow.value.responseCommandId !== responseCommandId) {
                return;
              }
              const isStale = createStalePendingInteractionMatcher([activity])(existingRow.value);
              const nextStatus = isStale
                ? "confirmed"
                : (extractApprovalFailureSettlementStatus(activity.payload) ?? "uncertain");
              nextRow = {
                ...existingRow.value,
                status: nextStatus,
                resolvedAt: isStale ? activity.createdAt : null,
              };
            }
          } else {
            if (
              activity.kind !== "approval.requested" &&
              activity.kind !== "user-input.requested"
            ) {
              return;
            }
            if (
              Option.isSome(existingRow) &&
              (existingRow.value.status === "responding" ||
                existingRow.value.status === "confirmed" ||
                existingRow.value.status === "uncertain") &&
              existingRow.value.lifecycleGeneration === lifecycleGeneration
            ) {
              return;
            }
            nextRow = {
              interactionKind,
              requestId,
              threadId: event.payload.threadId,
              turnId: activity.turnId,
              lifecycleGeneration,
              status: "pending",
              decision: null,
              responseCommandId: null,
              responseRequestedAt: null,
              createdAt:
                Option.isSome(existingRow) &&
                existingRow.value.lifecycleGeneration === lifecycleGeneration
                  ? existingRow.value.createdAt
                  : activity.createdAt,
              resolvedAt: null,
            } as const;
          }
          yield* projectionPendingInteractionRepository.upsert(nextRow);
          yield* updatePendingInteractionShellCount({
            threadId: event.payload.threadId,
            interactionKind,
            previousStatus: Option.isSome(existingRow) ? existingRow.value.status : null,
            nextStatus: nextRow.status,
            updatedAt: event.occurredAt,
          });
          return;
        }

        case "thread.approval-response-requested":
        case "thread.user-input-response-requested": {
          if (event.commandId === null) {
            return;
          }
          const interactionKind =
            event.type === "thread.approval-response-requested" ? "approval" : "userInput";
          const existingRow = yield* projectionPendingInteractionRepository.getByIdentity({
            threadId: event.payload.threadId,
            interactionKind,
            requestId: event.payload.requestId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          if (
            yield* projectionPendingInteractionRepository.claimResponse({
              threadId: event.payload.threadId,
              interactionKind,
              requestId: event.payload.requestId,
              lifecycleGeneration: event.payload.lifecycleGeneration ?? null,
              responseCommandId: event.commandId,
              decision:
                event.type === "thread.approval-response-requested" ? event.payload.decision : null,
              requestedAt: event.payload.createdAt,
            })
          ) {
            yield* updatePendingInteractionShellCount({
              threadId: event.payload.threadId,
              interactionKind,
              previousStatus: existingRow.value.status,
              nextStatus: "responding",
              updatedAt: event.occurredAt,
            });
          }
          return;
        }

        default:
          return;
      }
    });

  const projectors: ReadonlyArray<ProjectorDefinition> = [
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.projects,
      shouldApply: (event) => PROJECT_EVENT_TYPES.has(event.type),
      replayFilter: { eventTypes: [...PROJECT_EVENT_TYPES] },
      apply: applyProjectsProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.threadMessages,
      shouldApply: (event) => THREAD_MESSAGE_PROJECTION_EVENT_TYPES.has(event.type),
      replayFilter: { eventTypes: [...THREAD_MESSAGE_PROJECTION_EVENT_TYPES] },
      apply: applyThreadMessagesProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.threadProposedPlans,
      shouldApply: (event) => THREAD_PROPOSED_PLAN_PROJECTION_EVENT_TYPES.has(event.type),
      replayFilter: { eventTypes: [...THREAD_PROPOSED_PLAN_PROJECTION_EVENT_TYPES] },
      apply: applyThreadProposedPlansProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.threadActivities,
      shouldApply: (event) => THREAD_ACTIVITY_PROJECTION_EVENT_TYPES.has(event.type),
      replayFilter: { eventTypes: [...THREAD_ACTIVITY_PROJECTION_EVENT_TYPES] },
      apply: applyThreadActivitiesProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.threads,
      shouldApply: shouldApplyThreadsProjection,
      replayFilter: { eventTypes: [...THREAD_PROJECTION_EVENT_TYPES] },
      apply: applyThreadsProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.threadSessions,
      shouldApply: (event) => THREAD_SESSION_PROJECTION_EVENT_TYPES.has(event.type),
      replayFilter: { eventTypes: [...THREAD_SESSION_PROJECTION_EVENT_TYPES] },
      apply: applyThreadSessionsProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
      shouldApply: shouldApplyThreadTurnsProjection,
      replayFilter: {
        eventTypes: [...THREAD_TURN_PROJECTION_EVENT_TYPES, "thread.message-sent"],
      },
      apply: applyThreadTurnsProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.checkpoints,
      shouldApply: () => false,
      replayFilter: { eventTypes: [] },
      apply: applyCheckpointsProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.pendingInteractions,
      shouldApply: shouldApplyPendingInteractionsProjection,
      replayFilter: {
        eventTypes: [...PENDING_INTERACTION_EVENT_TYPES],
        activityKinds: [...PENDING_INTERACTION_ACTIVITY_KINDS],
      },
      apply: applyPendingInteractionsProjection,
    },
    {
      name: ORCHESTRATION_PROJECTOR_NAMES.threadShellSummaries,
      shouldApply: shouldApplyDeferredThreadShellSummary,
      replayFilter: { eventTypes: [...DEFERRED_THREAD_SHELL_SUMMARY_EVENT_TYPES] },
      apply: applyThreadShellSummariesProjection,
    },
  ];
  const projectsProjector = projectors.find(
    (projector) => projector.name === ORCHESTRATION_PROJECTOR_NAMES.projects,
  );

  // Project metadata changes only touch the project projection, so keep them
  // off the slower full-projector pass used by thread and runtime events.
  const selectProjectorsForEvent = (
    event: OrchestrationEvent,
  ): ReadonlyArray<ProjectorDefinition> => {
    const filterProjectors = (candidates: ReadonlyArray<ProjectorDefinition>) =>
      candidates.filter((projector) => projector.shouldApply?.(event) ?? true);

    return filterProjectors(
      PROJECT_EVENT_TYPES.has(event.type) && projectsProjector ? [projectsProjector] : projectors,
    );
  };

  const runProjectorsForEventCore = (
    selectedProjectors: ReadonlyArray<ProjectorDefinition>,
    event: OrchestrationEvent,
    phaseCursor?: ProjectorName,
  ) =>
    Effect.gen(function* () {
      if (selectedProjectors.length === 0 && phaseCursor === undefined) {
        return null;
      }
      const attachmentSideEffects: AttachmentSideEffects = {
        deletedThreadIds: new Set<string>(),
        prunedThreadRelativePaths: new Map<string, Set<string>>(),
      };

      yield* Effect.forEach(selectedProjectors, (projector) =>
        projector.apply(event, attachmentSideEffects),
      );
      const cursorProjectors: ProjectorName[] = [];
      for (const projector of selectedProjectors) {
        if (projector.name !== phaseCursor) {
          cursorProjectors.push(projector.name);
        }
      }
      if (phaseCursor !== undefined) {
        cursorProjectors.push(phaseCursor);
      }
      if (cursorProjectors.length === 1) {
        yield* projectionStateRepository.upsert({
          projector: cursorProjectors[0]!,
          lastAppliedSequence: event.sequence,
          updatedAt: event.occurredAt,
        });
      } else if (cursorProjectors.length > 1) {
        // Same monotonic guard as ProjectionStateRepository.upsert: a re-applied
        // older event must never move a cursor that is already ahead.
        const rows = cursorProjectors.map((projector) => ({
          projector,
          last_applied_sequence: event.sequence,
          updated_at: event.occurredAt,
        }));
        yield* sql`
          INSERT INTO projection_state ${sql.insert(rows)}
          ON CONFLICT (projector)
          DO UPDATE SET
            last_applied_sequence = CASE
              WHEN excluded.last_applied_sequence > projection_state.last_applied_sequence
              THEN excluded.last_applied_sequence
              ELSE projection_state.last_applied_sequence
            END,
            updated_at = CASE
              WHEN excluded.last_applied_sequence >= projection_state.last_applied_sequence
              THEN excluded.updated_at
              ELSE projection_state.updated_at
            END
        `.pipe(
          Effect.asVoid,
          Effect.mapError(
            toPersistenceSqlError("ProjectionPipeline.batchUpsertProjectionStates:query"),
          ),
        );
      }
      for (const threadId of attachmentSideEffects.deletedThreadIds) {
        yield* managedAttachments.markCleanupByThread({
          ownerThreadId: threadId,
          reason: "thread-deleted",
          requestedAt: event.occurredAt,
        });
      }
      for (const [threadId, relativePaths] of attachmentSideEffects.prunedThreadRelativePaths) {
        yield* managedAttachments.markUnreferencedClaimedForCleanup({
          ownerThreadId: threadId,
          retainedAttachmentIds: [...relativePaths]
            .map(parseAttachmentIdFromRelativePath)
            .filter(
              (attachmentId): attachmentId is string =>
                attachmentId?.startsWith("att_v2_") === true,
            ),
          reason: "projection-pruned",
          requestedAt: event.occurredAt,
        });
      }

      return attachmentSideEffects;
    });

  const runProjectorAttachmentSideEffects = (
    selectedProjectors: ReadonlyArray<ProjectorDefinition>,
    event: OrchestrationEvent,
    attachmentSideEffects: AttachmentSideEffects | null,
  ) =>
    attachmentSideEffects === null
      ? Effect.void
      : runAttachmentSideEffects(attachmentSideEffects).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("failed to apply projected attachment side-effects", {
              projectors: selectedProjectors.map((projector) => projector.name),
              sequence: event.sequence,
              eventType: event.type,
              cause,
            }),
          ),
        );

  const runProjectorsForEvent = (
    selectedProjectors: ReadonlyArray<ProjectorDefinition>,
    event: OrchestrationEvent,
    phaseCursor?: ProjectorName,
  ) =>
    Effect.gen(function* () {
      const attachmentSideEffects = yield* sql.withTransaction(
        settleShellCursorInCurrentTransaction(event).pipe(
          Effect.andThen(runProjectorsForEventCore(selectedProjectors, event, phaseCursor)),
        ),
      );
      yield* runProjectorAttachmentSideEffects(selectedProjectors, event, attachmentSideEffects);
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ServerConfig, serverConfig),
    );

  const runProjectorsForHotEvent = (
    selectedProjectors: ReadonlyArray<ProjectorDefinition>,
    event: OrchestrationEvent,
    phaseCursor: ProjectorName,
  ) =>
    runProjectorsForEventCore(selectedProjectors, event, phaseCursor).pipe(
      Effect.flatMap((attachmentSideEffects) =>
        runProjectorAttachmentSideEffects(selectedProjectors, event, attachmentSideEffects),
      ),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ServerConfig, serverConfig),
    );

  const initializeHotProjectionCursor = Effect.gen(function* () {
    const hotProjectorNames = new Set(projectors.map((projector) => projector.name));
    const stateRows = yield* projectionStateRepository.listAll();
    const sourceRows = stateRows.filter((row) =>
      hotProjectorNames.has(row.projector as ProjectorName),
    );
    if (sourceRows.length === 0) {
      // A fully empty cursor table is a fresh database and needs no hot row:
      // the empty table itself reads as sequence 0. A non-empty table with no
      // hot-phase rows can only mean an empty journal (bootstrap just replayed
      // every projector, and any journal with at least one event leaves a
      // cursor row per projector via the boundary-event skip path), so a zero
      // hot cursor is the exact fence. Without it the snapshot sequence would
      // be underivable and the engine could not load its command read model.
      if (stateRows.length > 0) {
        yield* projectionStateRepository.upsert({
          projector: ORCHESTRATION_PROJECTOR_NAMES.hot,
          lastAppliedSequence: 0,
          updatedAt: new Date().toISOString(),
        });
      }
      return;
    }

    const oldestCursor = sourceRows.reduce((oldest, row) =>
      row.lastAppliedSequence < oldest.lastAppliedSequence ? row : oldest,
    );
    const hot = stateRows.find((row) => row.projector === ORCHESTRATION_PROJECTOR_NAMES.hot);
    if (
      hot?.lastAppliedSequence === oldestCursor.lastAppliedSequence &&
      hot.updatedAt === oldestCursor.updatedAt
    ) {
      return;
    }
    yield* projectionStateRepository.upsert({
      projector: ORCHESTRATION_PROJECTOR_NAMES.hot,
      lastAppliedSequence: oldestCursor.lastAppliedSequence,
      updatedAt: oldestCursor.updatedAt,
    });
  });

  // Mirrors what a replay would read: the same filter from the committed cursor, without the
  // boundary event a replay always tacks onto its tail. A hit means the gap still holds an
  // event this projector would apply.
  const hasPendingReplayEvents = (
    projector: ProjectorDefinition,
    cursor: number,
    throughSequenceInclusive: number,
  ) =>
    Stream.runHead(
      eventStore.readFromSequence(cursor, 1, throughSequenceInclusive, projector.replayFilter),
    ).pipe(Effect.map(Option.isSome));

  const fastForwardHotProjectorCursors = Effect.gen(function* () {
    const stateRows = yield* projectionStateRepository.listAll();
    const stateByProjector = new Map(stateRows.map((row) => [row.projector, row] as const));
    const hotState = stateByProjector.get(ORCHESTRATION_PROJECTOR_NAMES.hot);
    if (!hotState) {
      return;
    }

    const laggingProjectors = projectors.filter((projector) => {
      // This projector used to be deferred. Its older cursor can cover accepted
      // user/plan events, so promotion must replay it rather than infer rejection.
      if (projector.name === ORCHESTRATION_PROJECTOR_NAMES.threadShellSummaries) {
        return false;
      }
      const projectorState = stateByProjector.get(projector.name);
      return (
        projectorState !== undefined &&
        projectorState.lastAppliedSequence < hotState.lastAppliedSequence
      );
    });
    if (laggingProjectors.length === 0) {
      return;
    }

    // The hot cursor commits in the same transaction as every selected hot projector, so a
    // lagging per-projector cursor normally covers only events that its predicate rejected.
    // An interrupted bootstrap replay commits its batches without the hot cursor and leaves the
    // same shape, so the gap is checked rather than assumed: a projector that still has an event
    // to replay keeps its committed cursor and resumes there. Instead of scanning the gap once per
    // lagging projector, read the latest sequence per event type in one skinny PK pass (no
    // payload_json) and only fall back to per-projector activity-kind filtering when needed.
    const minCursor = laggingProjectors.reduce(
      (min, projector) =>
        Math.min(min, stateByProjector.get(projector.name)?.lastAppliedSequence ?? 0),
      hotState.lastAppliedSequence,
    );
    const maxSequenceByEventTypeRows = yield* sql<{
      readonly eventType: string;
      readonly maxSequence: number;
    }>`
      SELECT event_type AS "eventType", MAX(sequence) AS "maxSequence"
      FROM orchestration_events
      WHERE sequence > ${minCursor}
        AND sequence <= ${hotState.lastAppliedSequence}
      GROUP BY event_type
    `;
    const maxSequenceByEventType = new Map(
      maxSequenceByEventTypeRows.map((row) => [row.eventType, Number(row.maxSequence)] as const),
    );
    const pendingReplayByProjector = yield* Effect.forEach(laggingProjectors, (projector) => {
      const cursor = stateByProjector.get(projector.name)?.lastAppliedSequence ?? 0;
      const filter = projector.replayFilter;
      if (!filter) {
        return Effect.succeed({
          projector,
          hasPendingReplay: maxSequenceByEventType.size > 0,
        });
      }
      const hasNonActivityMatch = filter.eventTypes.some((eventType) => {
        if (eventType === "thread.activity-appended" && (filter.activityKinds?.length ?? 0) > 0) {
          return false;
        }
        return (maxSequenceByEventType.get(eventType) ?? 0) > cursor;
      });
      if (hasNonActivityMatch) {
        return Effect.succeed({ projector, hasPendingReplay: true });
      }
      const needsActivityKindCheck =
        filter.eventTypes.includes("thread.activity-appended") &&
        (filter.activityKinds?.length ?? 0) > 0 &&
        (maxSequenceByEventType.get("thread.activity-appended") ?? 0) > cursor;
      if (!needsActivityKindCheck) {
        return Effect.succeed({ projector, hasPendingReplay: false });
      }
      return hasPendingReplayEvents(projector, cursor, hotState.lastAppliedSequence).pipe(
        Effect.map((hasPendingReplay) => ({ projector, hasPendingReplay })),
      );
    });
    const rejectionOnlyProjectors = pendingReplayByProjector.flatMap((entry) =>
      entry.hasPendingReplay ? [] : [entry.projector],
    );
    if (rejectionOnlyProjectors.length === 0) {
      return;
    }

    yield* sql.withTransaction(
      Effect.forEach(rejectionOnlyProjectors, (projector) =>
        projectionStateRepository.upsert({
          projector: projector.name,
          lastAppliedSequence: hotState.lastAppliedSequence,
          updatedAt: hotState.updatedAt,
        }),
      ),
    );
  });

  // Replay batching amortizes SQLite commit fsyncs, which dominate a large
  // catch-up: one transaction per event costs ~0.5ms of commit overhead each,
  // so a multi-hundred-thousand-event backlog takes minutes on fsync alone.
  // Committing the batch's applied rows and a single tail-cursor upsert
  // together keeps the invariant that a committed cursor never runs ahead of
  // its committed rows; a mid-batch crash merely re-applies up to one batch of
  // idempotent events on the next start. Live projection is untouched — it
  // stays one transaction per event, atomic with the journal append.
  const BOOTSTRAP_REPLAY_BATCH_SIZE = 500;

  const applyBootstrapReplayBatch = (
    projector: ProjectorDefinition,
    events: ReadonlyArray<OrchestrationEvent>,
  ) =>
    Effect.gen(function* () {
      const lastEvent = events[events.length - 1];
      if (lastEvent === undefined) {
        return;
      }
      const attachmentSideEffects: AttachmentSideEffects = {
        deletedThreadIds: new Set<string>(),
        prunedThreadRelativePaths: new Map<string, Set<string>>(),
      };
      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (const event of events) {
            if (projector.shouldApply?.(event) ?? true) {
              yield* projector.apply(event, attachmentSideEffects);
            }
          }
          // The tail event advances the cursor whether or not it matched the
          // predicate, subsuming the old skipped-event cursor preservation.
          yield* projectionStateRepository.upsert({
            projector: projector.name,
            lastAppliedSequence: lastEvent.sequence,
            updatedAt: lastEvent.occurredAt,
          });
          // Mirror runProjectorsForEventCore: cleanup markers commit with the
          // rows that made the attachments unreferenced.
          for (const threadId of attachmentSideEffects.deletedThreadIds) {
            yield* managedAttachments.markCleanupByThread({
              ownerThreadId: threadId,
              reason: "thread-deleted",
              requestedAt: lastEvent.occurredAt,
            });
          }
          for (const [threadId, relativePaths] of attachmentSideEffects.prunedThreadRelativePaths) {
            yield* managedAttachments.markUnreferencedClaimedForCleanup({
              ownerThreadId: threadId,
              retainedAttachmentIds: [...relativePaths]
                .map(parseAttachmentIdFromRelativePath)
                .filter(
                  (attachmentId): attachmentId is string =>
                    attachmentId?.startsWith("att_v2_") === true,
                ),
              reason: "projection-pruned",
              requestedAt: lastEvent.occurredAt,
            });
          }
        }),
      );
      yield* runProjectorAttachmentSideEffects([projector], lastEvent, attachmentSideEffects);
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ServerConfig, serverConfig),
    );

  const bootstrapProjector = (
    projector: ProjectorDefinition,
    cursor: number,
    highWaterSequence: number,
  ) =>
    Stream.runForEach(
      eventStore
        .readFromSequence(cursor, Number.MAX_SAFE_INTEGER, highWaterSequence, {
          ...projector.replayFilter,
          includeBoundaryEvent: true,
        })
        .pipe(Stream.grouped(BOOTSTRAP_REPLAY_BATCH_SIZE)),
      (events) => applyBootstrapReplayBatch(projector, events),
    );

  const advanceSnapshotProjectorStates = (event: OrchestrationEvent) =>
    sql.withTransaction(
      Effect.forEach(PROJECT_METADATA_SNAPSHOT_PROJECTORS, (projector) =>
        projectionStateRepository.upsert({
          projector,
          lastAppliedSequence: event.sequence,
          updatedAt: event.occurredAt,
        }),
      ),
    );

  const applyShellMetadataProjection = (event: ShellMetadataOrchestrationEvent) => {
    switch (event.type) {
      case "space.created":
      case "space.meta-updated":
      case "space.order-updated":
        return applySpaceMetadataProjection({ event, projectionSpaceRepository });
      case "space.deleted":
        return applySpaceMetadataProjection({ event, projectionSpaceRepository }).pipe(
          Effect.andThen(
            projectionProjectRepository.clearSpaceAssignments({
              spaceId: event.payload.spaceId,
              updatedAt: event.payload.deletedAt,
            }),
          ),
        );
      case "project.created":
      case "project.meta-updated":
      case "project.deleted":
        return applyProjectMetadataProjection({ event, projectionProjectRepository });
    }
  };

  const projectMetadataEvent: OrchestrationProjectionPipelineShape["projectMetadataEvent"] = (
    event,
  ) =>
    settleShellCursorInCurrentTransaction(event).pipe(
      Effect.andThen(applyShellMetadataProjection(event)),
      Effect.flatMap(() =>
        advanceProjectMetadataSnapshotState({
          event,
          projectionStateRepository,
        }),
      ),
      Effect.asVoid,
    );

  // The historical shell cursor is still part of snapshot/replay state. Move
  // it in the same transaction as every live hot/metadata event. A legacy cursor
  // behind the hot fence must replay accepted summaries at bootstrap; an empty
  // event must not fast-forward that pending work.
  const settleShellCursorInCurrentTransaction = (event: OrchestrationEvent) =>
    sql`
      INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
      SELECT ${ORCHESTRATION_PROJECTOR_NAMES.threadShellSummaries}, ${event.sequence}, ${event.occurredAt}
      WHERE COALESCE((SELECT last_applied_sequence FROM projection_state
        WHERE projector = ${ORCHESTRATION_PROJECTOR_NAMES.threadShellSummaries}), 0) >=
        COALESCE((SELECT last_applied_sequence FROM projection_state
        WHERE projector = ${ORCHESTRATION_PROJECTOR_NAMES.hot}), 0)
      ON CONFLICT (projector) DO UPDATE SET
        last_applied_sequence = MAX(projection_state.last_applied_sequence, excluded.last_applied_sequence),
        updated_at = CASE WHEN excluded.last_applied_sequence > projection_state.last_applied_sequence
          THEN excluded.updated_at ELSE projection_state.updated_at END
    `.pipe(
      Effect.asVoid,
      Effect.mapError(
        toPersistenceSqlError("ProjectionPipeline.settleShellCursorInCurrentTransaction:query"),
      ),
    );

  const projectHotEventInCurrentTransaction: OrchestrationProjectionPipelineShape["projectHotEventInCurrentTransaction"] =
    (event) =>
      settleShellCursorInCurrentTransaction(event).pipe(
        Effect.andThen(
          runProjectorsForHotEvent(
            selectProjectorsForEvent(event),
            event,
            ORCHESTRATION_PROJECTOR_NAMES.hot,
          ),
        ),
        Effect.asVoid,
      );

  const projectHotEventInOwnTransaction = (event: OrchestrationEvent) =>
    runProjectorsForEvent(
      selectProjectorsForEvent(event),
      event,
      ORCHESTRATION_PROJECTOR_NAMES.hot,
    ).pipe(
      Effect.catchTag("SqlError", (sqlError) =>
        Effect.fail(
          toPersistenceSqlError("ProjectionPipeline.projectHotEventInOwnTransaction:query")(
            sqlError,
          ),
        ),
      ),
    );

  const projectEvent: OrchestrationProjectionPipelineShape["projectEvent"] = (event) =>
    projectHotEventInOwnTransaction(event).pipe(
      Effect.flatMap(() =>
        PROJECT_EVENT_TYPES.has(event.type) ? advanceSnapshotProjectorStates(event) : Effect.void,
      ),
      Effect.asVoid,
      Effect.catchTag("SqlError", (sqlError) =>
        Effect.fail(toPersistenceSqlError("ProjectionPipeline.projectEvent:query")(sqlError)),
      ),
    );

  // Surface per-projector lag instead of letting a stalled or missing cursor
  // manifest as unrelated stream failures. `phase` distinguishes the report
  // taken before replay (how far behind did we start?) from the one after
  // (did replay actually converge? — it must, so any residual lag is an error).
  const readProjectorCursors = (
    phase: "before-replay" | "after-replay",
    highWaterSequence: number,
  ) =>
    Effect.gen(function* () {
      const stateRows = yield* projectionStateRepository.listAll();
      const sequenceByProjector = new Map(
        stateRows.map((row) => [row.projector, row.lastAppliedSequence] as const),
      );
      if (stateRows.length === 0) return sequenceByProjector;
      const lagByProjector: Record<string, number> = {};
      const missingProjectors: string[] = [];
      for (const projector of projectors) {
        const sequence = sequenceByProjector.get(projector.name);
        if (sequence === undefined) {
          missingProjectors.push(projector.name);
          continue;
        }
        const lag = highWaterSequence - sequence;
        if (lag > 0) {
          lagByProjector[projector.name] = lag;
        }
      }
      if (Object.keys(lagByProjector).length === 0 && missingProjectors.length === 0) {
        return sequenceByProjector;
      }
      const annotations = {
        phase,
        highWaterSequence,
        lagByProjector,
        missingProjectors,
      };
      // Missing rows before replay are normal on a fresh database; residual lag
      // after a successful replay is not — it means a projector silently failed
      // to reach the head this bootstrap claims to have replayed through.
      if (phase === "after-replay") {
        yield* Effect.logError("orchestration projectors lag the journal after bootstrap").pipe(
          Effect.annotateLogs(annotations),
        );
        return sequenceByProjector;
      }
      yield* Effect.logWarning("orchestration projectors lag the journal at bootstrap").pipe(
        Effect.annotateLogs(annotations),
      );
      return sequenceByProjector;
    });

  const bootstrap: OrchestrationProjectionPipelineShape["bootstrap"] = Effect.gen(function* () {
    yield* fastForwardHotProjectorCursors;
    const highWaterSequence = yield* eventStore.getHighWaterSequence();
    const cursors = yield* readProjectorCursors("before-replay", highWaterSequence);
    yield* Effect.forEach(projectors, (projector) =>
      bootstrapProjector(projector, cursors.get(projector.name) ?? 0, highWaterSequence),
    );
    yield* initializeHotProjectionCursor;
    yield* readProjectorCursors("after-replay", highWaterSequence);
  }).pipe(
    Effect.tap(() =>
      Effect.log("orchestration projection pipeline bootstrapped").pipe(
        Effect.annotateLogs({ projectors: projectors.length }),
      ),
    ),
    Effect.catchTag("SqlError", (sqlError) =>
      Effect.fail(toPersistenceSqlError("ProjectionPipeline.bootstrap:query")(sqlError)),
    ),
  );

  return {
    bootstrap,
    projectEvent,
    projectHotEventInCurrentTransaction,
    projectMetadataEvent,
  } satisfies OrchestrationProjectionPipelineShape;
});

export const OrchestrationProjectionPipelineLive = Layer.effect(
  OrchestrationProjectionPipeline,
  makeOrchestrationProjectionPipeline,
).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(ProjectionProjectRepositoryLive),
  Layer.provideMerge(ProjectionSpaceRepositoryLive),
  Layer.provideMerge(ProjectionThreadRepositoryLive),
  Layer.provideMerge(ProjectionThreadMessageRepositoryLive),
  Layer.provideMerge(ProjectionThreadProposedPlanRepositoryLive),
  Layer.provideMerge(ProjectionThreadActivityRepositoryLive),
  Layer.provideMerge(ProjectionThreadSessionRepositoryLive),
  Layer.provideMerge(ProjectionTurnRepositoryLive),
  Layer.provideMerge(ProjectionPendingInteractionRepositoryLive),
  Layer.provideMerge(ProjectionStateRepositoryLive),
  Layer.provideMerge(ManagedAttachmentRepositoryLive),
);
