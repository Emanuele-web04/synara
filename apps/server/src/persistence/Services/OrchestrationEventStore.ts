/**
 * OrchestrationEventStore - Event store interface for orchestration events.
 *
 * Owns durable append/replay access to the orchestration event stream. It does
 * not reduce events into read models or apply command validation rules.
 *
 * Uses Effect `ServiceMap.Service` for dependency injection and exposes typed
 * persistence/decode errors for event append and replay operations.
 *
 * @module OrchestrationEventStore
 */
import { OrchestrationEvent, type ThreadId, type TurnId } from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect, Stream } from "effect";

import type { OrchestrationEventStoreError } from "../Errors.ts";

export interface OrchestrationEventReplayFilter {
  readonly eventTypes: ReadonlyArray<OrchestrationEvent["type"]>;
  readonly activityKinds?: ReadonlyArray<string>;
  readonly includeBoundaryEvent?: boolean;
}

export interface OrchestrationEventStoreShape {
  /**
   * Persist a new orchestration event.
   *
   * @param event - Event payload without sequence (assigned by storage).
   * @returns Effect containing the stored event with assigned sequence.
   *
   * Actor kind is inferred from command/metadata before persistence.
   */
  readonly append: (
    event: Omit<OrchestrationEvent, "sequence">,
  ) => Effect.Effect<OrchestrationEvent, OrchestrationEventStoreError>;

  readonly getHighWaterSequence: () => Effect.Effect<number, OrchestrationEventStoreError>;

  /** The global shell cursor is resumable only when its journal suffix has no purged rows. */
  readonly hasCompleteShellReplaySuffix: (
    sequenceExclusive: number,
    limit: number,
  ) => Effect.Effect<boolean, OrchestrationEventStoreError>;

  readonly getThreadHighWaterSequence: (
    threadId: string,
  ) => Effect.Effect<number, OrchestrationEventStoreError>;

  /** Check for a durable Stop after admission, respecting an optional actual turn target. */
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

  /** Replay one thread's events after an exclusive global sequence cursor. */
  readonly readThreadEventsFromSequence: (
    threadId: string,
    sequenceExclusive: number,
    limit?: number,
    throughSequenceInclusive?: number,
    eventTypes?: ReadonlyArray<string>,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError>;

  /** Check the cursor and row budget for a thread replay without loading event payloads. */
  readonly canReplayThreadEventsInRange: (input: {
    readonly threadId: string;
    readonly sequenceExclusive: number;
    readonly throughSequenceInclusive: number;
    readonly limit: number;
  }) => Effect.Effect<boolean, OrchestrationEventStoreError>;

  /**
   * Replay events after the provided sequence.
   *
   * @param sequenceExclusive - Sequence cursor (exclusive).
   * @param limit - Maximum number of events to emit.
   * @param throughSequenceInclusive - Optional captured high-water fence.
   * @returns Stream containing ordered events.
   *
   * Reads in fixed-size pages and normalizes non-integer/negative limits.
   */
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
