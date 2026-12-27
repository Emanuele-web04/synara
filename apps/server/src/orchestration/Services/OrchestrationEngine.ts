import type {
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationReadModel,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect, Scope, Stream } from "effect";

import type { OrchestrationDispatchError } from "../Errors.ts";
import type {
  OrchestrationEventStoreError,
  ProjectionRepositoryError,
} from "../../persistence/Errors.ts";
import type { OrchestrationEventReplayFilter } from "../../persistence/Services/OrchestrationEventStore.ts";
import type { ManagedAttachmentPrincipal } from "../../managedAttachmentPrincipal.ts";

export interface OrchestrationDispatchResult {
  readonly sequence: number;
  readonly replayedPromotion?: true;
}

export interface OrchestrationDispatchContext {
  readonly queuedPromotion?: { readonly queuedEventSequence: number; readonly claimOwner: string };
  readonly attachmentPrincipal?: ManagedAttachmentPrincipal;
  /** Runtime lookup for guarded steers, run by the engine before committing the command. */
  readonly readLiveSteerTurn?: (ownerThreadId: ThreadId) => Effect.Effect<TurnId | undefined>;
  /** Resolve an uncertain turn start, durably rejecting it if it has not committed. Never execute it. */
  readonly settleOnly?: boolean;
}

export interface OrchestrationProjectionCatchUpStatus {
  /** "unknown" means the lag probe itself failed, so a monitor must treat it as not healthy. */
  readonly state: "healthy" | "degraded" | "unknown";
  readonly inFlight: boolean;
  readonly retryAttempts: number;
  readonly lastFailure: string | null;
  readonly highWaterSequence: number;
  readonly lagByProjector: Readonly<Record<string, number>>;
  readonly missingProjectors: ReadonlyArray<string>;
}

export interface OrchestrationEngineShape {
  readonly quiesce: Effect.Effect<void>;

  readonly drain: Effect.Effect<void>;

  readonly stop: Effect.Effect<void>;

  readonly getProjectionCatchUpStatus: Effect.Effect<OrchestrationProjectionCatchUpStatus>;

  readonly readEvents: (
    fromSequenceExclusive: number,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError, never>;

  readonly readEventsThrough: (
    fromSequenceExclusive: number,
    throughSequenceInclusive: number,
    limit?: number,
    filter?: OrchestrationEventReplayFilter,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError, never>;

  readonly readThreadEvents: (
    threadId: string,
    fromSequenceExclusive: number,
    eventTypes?: ReadonlyArray<string>,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError, never>;

  readonly readThreadEventsThrough: (
    threadId: string,
    fromSequenceExclusive: number,
    throughSequenceInclusive: number,
    eventTypes?: ReadonlyArray<string>,
    limit?: number,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError, never>;

  readonly isAssistantTurnRemoved: (
    threadId: ThreadId,
    turnId: TurnId,
  ) => Effect.Effect<boolean, ProjectionRepositoryError>;

  readonly hasThreadStopAfter?: (
    threadId: import("@synara/contracts").ThreadId,
    sequenceExclusive: number,
    turnId?: import("@synara/contracts").TurnId,
  ) => Effect.Effect<boolean, OrchestrationEventStoreError>;

  readonly getEventHighWaterSequence: Effect.Effect<number, OrchestrationEventStoreError>;

  readonly getThreadTitleHighWaterSequence: (
    threadId: string,
  ) => Effect.Effect<number, OrchestrationEventStoreError>;

  readonly subscribeDomainEvents: Effect.Effect<
    Stream.Stream<OrchestrationEvent>,
    never,
    Scope.Scope
  >;

  readonly getReadModel: () => Effect.Effect<OrchestrationReadModel, never, never>;

  readonly dispatch: (
    command: OrchestrationCommand,
    context?: OrchestrationDispatchContext,
  ) => Effect.Effect<OrchestrationDispatchResult, OrchestrationDispatchError, never>;

  readonly repairState: () => Effect.Effect<
    OrchestrationReadModel,
    OrchestrationDispatchError | OrchestrationEventStoreError,
    never
  >;

  readonly refreshCommandReadModel: () => Effect.Effect<
    OrchestrationReadModel,
    OrchestrationDispatchError | ProjectionRepositoryError,
    never
  >;

  readonly streamDomainEvents: Stream.Stream<OrchestrationEvent>;
}

export class OrchestrationEngineService extends ServiceMap.Service<
  OrchestrationEngineService,
  OrchestrationEngineShape
>()("synara/orchestration/Services/OrchestrationEngine/OrchestrationEngineService") {}
