import type { OrchestrationEvent } from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";
import type { ProjectMetadataOrchestrationEvent } from "../projectMetadataProjection.ts";
import type { SpaceMetadataOrchestrationEvent } from "../spaceMetadataProjection.ts";

export type ShellMetadataOrchestrationEvent =
  | ProjectMetadataOrchestrationEvent
  | SpaceMetadataOrchestrationEvent;

export interface OrchestrationProjectionPipelineShape {
  readonly bootstrap: Effect.Effect<void, ProjectionRepositoryError>;

  readonly projectEvent: (
    event: OrchestrationEvent,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /** PRECONDITION: the caller must already hold an open transaction; this does no transaction management of its own. */
  readonly projectHotEventInCurrentTransaction: (
    event: OrchestrationEvent,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly projectMetadataEvent: (
    event: ShellMetadataOrchestrationEvent,
  ) => Effect.Effect<void, ProjectionRepositoryError>;
}

export class OrchestrationProjectionPipeline extends ServiceMap.Service<
  OrchestrationProjectionPipeline,
  OrchestrationProjectionPipelineShape
>()("synara/orchestration/Services/ProjectionPipeline/OrchestrationProjectionPipeline") {}
