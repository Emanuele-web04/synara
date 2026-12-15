import {
  RuntimeMode,
  IsoDateTime,
  OrchestrationSessionStatus,
  ProviderInstanceId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { Option, Schema, ServiceMap } from "effect";
import type { Effect } from "effect";

import type { ProjectionRepositoryError } from "../Errors.ts";

export const ProjectionThreadSession = Schema.Struct({
  threadId: ThreadId,
  status: OrchestrationSessionStatus,
  providerName: Schema.NullOr(Schema.String),
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  supportsNativeTurnSteering: Schema.optional(Schema.NullOr(Schema.BooleanFromBit)),
  runtimeMode: RuntimeMode,
  activeTurnId: Schema.NullOr(TurnId),
  lastError: Schema.NullOr(Schema.String),
  lastActivityAt: Schema.NullOr(IsoDateTime),
  /** A steer or nudge echo must not count as progress, so the recovery ladder cannot be cleared by its own nudge. */
  lastProgressAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});

export type ProjectionThreadSession = typeof ProjectionThreadSession.Type;

export const GetProjectionThreadSessionInput = Schema.Struct({
  threadId: ThreadId,
});
export type GetProjectionThreadSessionInput = typeof GetProjectionThreadSessionInput.Type;

export const DeleteProjectionThreadSessionInput = Schema.Struct({
  threadId: ThreadId,
});
export type DeleteProjectionThreadSessionInput = typeof DeleteProjectionThreadSessionInput.Type;

export const TouchLastActivityInput = Schema.Struct({
  threadId: ThreadId,
  activityAt: IsoDateTime,
  isProgress: Schema.optional(Schema.Boolean),
});
export type TouchLastActivityInput = typeof TouchLastActivityInput.Type;

export const MarkToolStartedInput = Schema.Struct({
  threadId: ThreadId,
  itemId: Schema.String,
  turnId: Schema.NullOr(TurnId),
  startedAt: IsoDateTime,
  startedEventId: Schema.String,
});
export type MarkToolStartedInput = typeof MarkToolStartedInput.Type;

export const MarkToolFinishedInput = Schema.Struct({
  threadId: ThreadId,
  itemId: Schema.String,
});
export type MarkToolFinishedInput = typeof MarkToolFinishedInput.Type;

export const ClearActiveToolsInput = Schema.Struct({
  threadId: ThreadId,
  exceptTurnId: Schema.optional(Schema.NullOr(TurnId)),
});
export type ClearActiveToolsInput = typeof ClearActiveToolsInput.Type;

export const GetToolInFlightInput = Schema.Struct({
  threadId: ThreadId,
});
export type GetToolInFlightInput = typeof GetToolInFlightInput.Type;

export const ToolInFlight = Schema.Struct({
  itemId: Schema.String,
  turnId: Schema.NullOr(TurnId),
  startedAt: IsoDateTime,
});
export type ToolInFlight = typeof ToolInFlight.Type;

export interface ProjectionThreadSessionRepositoryShape {
  readonly upsert: (row: ProjectionThreadSession) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly getByThreadId: (
    input: GetProjectionThreadSessionInput,
  ) => Effect.Effect<Option.Option<ProjectionThreadSession>, ProjectionRepositoryError>;

  readonly deleteByThreadId: (
    input: DeleteProjectionThreadSessionInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly touchLastActivity: (
    input: TouchLastActivityInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly markToolStarted: (
    input: MarkToolStartedInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly markToolFinished: (
    input: MarkToolFinishedInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly clearActiveTools: (
    input: ClearActiveToolsInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly getToolInFlight: (
    input: GetToolInFlightInput,
  ) => Effect.Effect<ReadonlyArray<ToolInFlight>, ProjectionRepositoryError>;
}

export class ProjectionThreadSessionRepository extends ServiceMap.Service<
  ProjectionThreadSessionRepository,
  ProjectionThreadSessionRepositoryShape
>()("synara/persistence/Services/ProjectionThreadSessions/ProjectionThreadSessionRepository") {}
