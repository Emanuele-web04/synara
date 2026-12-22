import type {
  OrchestrationCheckpointSummary,
  OrchestrationLatestTurn,
  OrchestrationProject,
  OrchestrationProjectShell,
  OrchestrationSpaceShell,
  OrchestrationReadModel,
  OrchestrationShellSnapshot,
  OrchestrationThreadDetailSnapshot,
  OrchestrationThread,
  OrchestrationThreadActivity,
  OrchestrationThreadShell,
  CheckpointRef,
  EventId,
  ProjectId,
  ProjectKind,
  RemoteThreadHandoffTranscript,
  SpaceId,
  ThreadId,
  ThreadEnvironmentMode,
  TurnId,
  UsageLimitRecovery,
} from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect, Option } from "effect";

import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";

export interface OrchestrationThreadMentionContext {
  readonly id: ThreadId;
  readonly title: OrchestrationThread["title"];
  readonly modelSelection: OrchestrationThread["modelSelection"];
  readonly messages: OrchestrationThread["messages"];
  readonly totalMessageCount: number;
}

export type ProjectionThreadHandoffRead =
  | { readonly status: "ready"; readonly transcript: Omit<RemoteThreadHandoffTranscript, "source"> }
  | { readonly status: "missing" | "busy" | "empty" | "unsupported" | "oversized" };

/** The activities field is removed at runtime and in the type, so a caller needing them fails to compile instead of reading an empty list. */
export type OrchestrationThreadWithoutActivities = Omit<OrchestrationThread, "activities">;

export interface ProjectionSnapshotCounts {
  readonly projectCount: number;
  readonly threadCount: number;
}

export interface ProjectionSnapshotSequence {
  readonly snapshotSequence: number;
}

export interface ProjectionStaleInFlightThreadCursor {
  readonly observedAt: string;
  readonly threadId: ThreadId;
}

export interface ProjectionThreadCheckpointContext {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly projectKind: ProjectKind;
  readonly workspaceRoot: string;
  readonly envMode: ThreadEnvironmentMode;
  readonly worktreePath: string | null;
  readonly workingDirectory: string | null;
  readonly checkpoints: ReadonlyArray<OrchestrationCheckpointSummary>;
  readonly fileChangeActivityPayloads?: ReadonlyArray<unknown>;
}

export interface ProjectionThreadCheckpointContextOptions {
  readonly includeLiveCheckpoints?: boolean;
  readonly includeFileChangeActivityPayloads?: boolean;
}

export interface ProjectionThreadTurnDiffContext {
  readonly maxCheckpointTurnCount: number;
  readonly checkpoint: OrchestrationCheckpointSummary | null;
}

export interface ProjectionGeneratedImageActivityRecord {
  readonly kind: string;
  readonly payload: unknown;
}

export interface ProjectionTaskLifecycleActivity {
  readonly id: EventId;
  readonly threadId: ThreadId;
  readonly turnId: TurnId | null;
  readonly kind: string;
  readonly payload: OrchestrationThreadActivity["payload"];
  readonly sequence?: number;
  readonly createdAt: string;
}

export interface ProjectionFullThreadDiffContext {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly projectKind: ProjectKind;
  readonly workspaceRoot: string;
  readonly envMode: ThreadEnvironmentMode;
  readonly worktreePath: string | null;
  readonly workingDirectory: string | null;
  readonly latestCheckpointTurnCount: number;
  readonly baselineCheckpointRef: CheckpointRef | null;
  readonly toCheckpointRef: CheckpointRef | null;
}

export interface ProjectionManagedWorktreeThread {
  readonly id: ThreadId;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly worktreePath: string | null;
  readonly associatedWorktreePath: string | null;
}

export interface ProjectionThreadShellReadOptions {
  readonly includeLatestMessageActivity?: boolean;
  readonly includeLatestReplyPreview?: boolean;
}

export interface ProjectionActiveSnoozedThread {
  readonly id: ThreadId;
  readonly snoozedUntil: string;
}

export interface ProjectionActiveSnoozedThreadsSnapshot {
  readonly snapshotSequence: number;
  readonly threads: ReadonlyArray<ProjectionActiveSnoozedThread>;
}

export interface ProjectionActiveUsageLimitRecoveryThread {
  readonly id: ThreadId;
  readonly usageLimitRecovery: UsageLimitRecovery;
}

export interface ProjectionActiveUsageLimitRecoveryThreadsSnapshot {
  readonly snapshotSequence: number;
  readonly threads: ReadonlyArray<ProjectionActiveUsageLimitRecoveryThread>;
}

export interface ProjectionSnapshotQueryShape {
  readonly getCommandReadModel: () => Effect.Effect<
    OrchestrationReadModel,
    ProjectionRepositoryError
  >;

  readonly getSnapshot: () => Effect.Effect<OrchestrationReadModel, ProjectionRepositoryError>;

  readonly getCounts: () => Effect.Effect<ProjectionSnapshotCounts, ProjectionRepositoryError>;

  readonly getSnapshotSequence: () => Effect.Effect<
    ProjectionSnapshotSequence,
    ProjectionRepositoryError
  >;

  readonly listStaleInFlightThreadIds: (input: {
    readonly updatedBefore: string;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<ThreadId>, ProjectionRepositoryError>;

  readonly listStaleInFlightThreadPage: (input: {
    readonly updatedBefore: string;
    readonly limit: number;
    readonly after?: ProjectionStaleInFlightThreadCursor;
  }) => Effect.Effect<
    {
      readonly threadIds: ReadonlyArray<ThreadId>;
      readonly nextCursor: ProjectionStaleInFlightThreadCursor | null;
    },
    ProjectionRepositoryError
  >;

  readonly listManagedWorktreeThreads: () => Effect.Effect<
    ReadonlyArray<ProjectionManagedWorktreeThread>,
    ProjectionRepositoryError
  >;

  readonly listActiveSnoozedThreads?: () => Effect.Effect<
    ProjectionActiveSnoozedThreadsSnapshot,
    ProjectionRepositoryError
  >;

  readonly listActiveUsageLimitRecoveryThreads?: () => Effect.Effect<
    ProjectionActiveUsageLimitRecoveryThreadsSnapshot,
    ProjectionRepositoryError
  >;

  readonly getShellSnapshot: (options?: {
    readonly verifyEmptyThreads?: boolean;
    readonly includeLatestReplyPreview?: boolean;
  }) => Effect.Effect<OrchestrationShellSnapshot, ProjectionRepositoryError>;

  readonly invalidateShellSnapshotMemo?: () => Effect.Effect<void>;

  readonly withShellSnapshotMemoSuspended?: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;

  readonly getActiveProjectByWorkspaceRoot: (
    workspaceRoot: string,
  ) => Effect.Effect<Option.Option<OrchestrationProject>, ProjectionRepositoryError>;

  readonly getProjectShellById: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<OrchestrationProjectShell>, ProjectionRepositoryError>;

  readonly getProjectShellsByIds: (
    projectIds: ReadonlyArray<ProjectId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationProjectShell>, ProjectionRepositoryError>;

  readonly getSpaceShellById: (
    spaceId: SpaceId,
  ) => Effect.Effect<Option.Option<OrchestrationSpaceShell>, ProjectionRepositoryError>;

  readonly getFirstActiveThreadIdByProjectId: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<ThreadId>, ProjectionRepositoryError>;

  readonly getThreadCheckpointContext: (
    threadId: ThreadId,
    options?: ProjectionThreadCheckpointContextOptions,
  ) => Effect.Effect<Option.Option<ProjectionThreadCheckpointContext>, ProjectionRepositoryError>;

  readonly getThreadTurnDiffContext: (
    threadId: ThreadId,
    turnId: TurnId,
  ) => Effect.Effect<Option.Option<ProjectionThreadTurnDiffContext>, ProjectionRepositoryError>;

  readonly getLatestTurnByThreadId: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationLatestTurn | null, ProjectionRepositoryError>;

  readonly listGeneratedImageActivitiesByTurn: (
    threadId: ThreadId,
    turnId: TurnId,
  ) => Effect.Effect<
    ReadonlyArray<ProjectionGeneratedImageActivityRecord>,
    ProjectionRepositoryError
  >;

  readonly listTaskLifecycleActivitiesByThreads: (
    threadIds: ReadonlyArray<ThreadId>,
    mode?: "discovery",
  ) => Effect.Effect<ReadonlyArray<ProjectionTaskLifecycleActivity>, ProjectionRepositoryError>;

  readonly getFullThreadDiffContext: (
    threadId: ThreadId,
    toTurnCount: number,
  ) => Effect.Effect<Option.Option<ProjectionFullThreadDiffContext>, ProjectionRepositoryError>;

  readonly getThreadShellById: (
    threadId: ThreadId,
    options?: ProjectionThreadShellReadOptions,
  ) => Effect.Effect<Option.Option<OrchestrationThreadShell>, ProjectionRepositoryError>;

  readonly getThreadShellsByIds: (
    threadIds: ReadonlyArray<ThreadId>,
    options?: ProjectionThreadShellReadOptions,
  ) => Effect.Effect<ReadonlyArray<OrchestrationThreadShell>, ProjectionRepositoryError>;

  /** Use for thread.create decisions: the decider rejects re-creating a tombstoned id, so an active-only check would loop on rejections. */
  readonly threadIdExistsIncludingDeleted: (
    threadId: ThreadId,
  ) => Effect.Effect<boolean, ProjectionRepositoryError>;

  readonly findSyntheticSubagentParentThread: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThreadShell>, ProjectionRepositoryError>;

  readonly getThreadDetailById: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThread>, ProjectionRepositoryError>;

  readonly listThreadWebsiteActivities: (
    threadId: ThreadId,
    activityId?: EventId,
  ) => Effect.Effect<readonly OrchestrationThreadActivity[], ProjectionRepositoryError>;

  readonly getThreadRestartContextById: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Option.Option<
      Pick<
        OrchestrationThread,
        | "id"
        | "modelSelection"
        | "runtimeMode"
        | "session"
        | "latestTurn"
        | "activities"
        | "messages"
        | "pendingInteractions"
      >
    >,
    ProjectionRepositoryError
  >;

  readonly getThreadDetailWithoutActivitiesById: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Option.Option<OrchestrationThreadWithoutActivities>,
    ProjectionRepositoryError
  >;

  readonly getThreadMentionContextById: (
    threadId: ThreadId,
    options: { readonly messageLimit: number },
  ) => Effect.Effect<Option.Option<OrchestrationThreadMentionContext>, ProjectionRepositoryError>;

  readonly getThreadDetailForExportById: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThread>, ProjectionRepositoryError>;

  readonly readThreadForRemoteHandoff: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionThreadHandoffRead, ProjectionRepositoryError>;

  readonly getThreadDetailSnapshotById: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThreadDetailSnapshot>, ProjectionRepositoryError>;

  readonly getThreadDetailPreviewById?: (
    threadId: ThreadId,
    options?: {
      readonly maxMessages?: number;
      readonly maxActivities?: number;
      readonly minMessagesForPreview?: number;
      readonly minActivitiesForPreview?: number;
    },
  ) => Effect.Effect<Option.Option<OrchestrationThreadDetailSnapshot>, ProjectionRepositoryError>;
}

export class ProjectionSnapshotQuery extends ServiceMap.Service<
  ProjectionSnapshotQuery,
  ProjectionSnapshotQueryShape
>()("synara/orchestration/Services/ProjectionSnapshotQuery") {}
