import { OrchestrationEvent, type ThreadId, type TurnId } from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect, Stream } from "effect";

import type { OrchestrationEventStoreError } from "../Errors.ts";

export interface OrchestrationEventReplayFilter {
  readonly eventTypes: ReadonlyArray<OrchestrationEvent["type"]>;
  readonly activityKinds?: ReadonlyArray<string>;
  readonly excludeStreamingReplies?: boolean;
  readonly includeBoundaryEvent?: boolean;
}

export interface OrchestrationEventStoreShape {
  readonly append: (
    event: Omit<OrchestrationEvent, "sequence">,
  ) => Effect.Effect<OrchestrationEvent, OrchestrationEventStoreError>;

  readonly getHighWaterSequence: () => Effect.Effect<number, OrchestrationEventStoreError>;

  readonly hasCompleteShellReplaySuffix: (
    sequenceExclusive: number,
    limit: number,
  ) => Effect.Effect<boolean, OrchestrationEventStoreError>;

  readonly getThreadHighWaterSequence: (
    threadId: string,
  ) => Effect.Effect<number, OrchestrationEventStoreError>;

  readonly hasThreadStopAfter: (
    threadId: ThreadId,
    sequenceExclusive: number,
    turnId?: TurnId,
  ) => Effect.Effect<boolean, OrchestrationEventStoreError>;

  readonly getThreadTitleHighWaterSequence: (
    threadId: string,
  ) => Effect.Effect<number, OrchestrationEventStoreError>;

  readonly readThreadEvents: (input: {
    readonly threadId: string;
    readonly throughSequenceInclusive: number;
    readonly beforeSequenceExclusive?: number;
    readonly limit: number;
    readonly eventTypes?: ReadonlyArray<string>;
  }) => Effect.Effect<ReadonlyArray<OrchestrationEvent>, OrchestrationEventStoreError>;

  readonly readThreadEventsFromSequence: (
    threadId: string,
    sequenceExclusive: number,
    limit?: number,
    throughSequenceInclusive?: number,
    eventTypes?: ReadonlyArray<string>,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError>;

  readonly canReplayThreadEventsInRange: (input: {
    readonly threadId: string;
    readonly sequenceExclusive: number;
    readonly throughSequenceInclusive: number;
    readonly limit: number;
  }) => Effect.Effect<boolean, OrchestrationEventStoreError>;

  readonly readFromSequence: (
    sequenceExclusive: number,
    limit?: number,
    throughSequenceInclusive?: number,
    filter?: OrchestrationEventReplayFilter,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError>;

  readonly readAll: () => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError>;
}

export class OrchestrationEventStore extends ServiceMap.Service<
  OrchestrationEventStore,
  OrchestrationEventStoreShape
>()("synara/persistence/Services/OrchestrationEventStore") {}
