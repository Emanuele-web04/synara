import type { SwarmId, SwarmRecord, SwarmTaskRecord, ThreadId } from "@synara/contracts";
import { type Effect, type Queue, Schema, ServiceMap } from "effect";

export class SwarmRepositoryError extends Schema.TaggedErrorClass<SwarmRepositoryError>()(
  "SwarmRepositoryError",
  {
    message: Schema.String,
    code: Schema.Literals(["storage", "invalid", "conflict", "not-found", "unavailable"]),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export interface SwarmRepositoryShape {
  /** Signalled when a swarm starts, resumes or stops, so the scheduler acts without waiting for its idle scan. */
  readonly wake: Queue.Queue<void>;
  /** Replaces any plan still awaiting approval in the same chat. */
  readonly propose: (input: {
    readonly swarm: SwarmRecord;
    readonly tasks: readonly SwarmTaskRecord[];
  }) => Effect.Effect<SwarmRecord, SwarmRepositoryError>;
  readonly get: (swarmId: SwarmId) => Effect.Effect<SwarmRecord | null, SwarmRepositoryError>;
  readonly latestForThread: (
    threadId: ThreadId,
  ) => Effect.Effect<SwarmRecord | null, SwarmRepositoryError>;
  /** Swarms the scheduler must visit: running, owing a report, or with a slot still held. */
  readonly listLive: () => Effect.Effect<readonly SwarmRecord[], SwarmRepositoryError>;
  readonly tasks: (
    swarmId: SwarmId,
  ) => Effect.Effect<readonly SwarmTaskRecord[], SwarmRepositoryError>;
  readonly getTask: (taskId: string) => Effect.Effect<SwarmTaskRecord | null, SwarmRepositoryError>;
  readonly findTaskByThread: (
    threadId: ThreadId,
  ) => Effect.Effect<SwarmTaskRecord | null, SwarmRepositoryError>;
  readonly resolve: (input: {
    readonly swarmId: SwarmId;
    readonly resolution: "approved" | "dismissed";
  }) => Effect.Effect<SwarmRecord, SwarmRepositoryError>;
  /** Continues past a failed probe within the limits the user already approved. */
  readonly resumePaused: (swarmId: SwarmId) => Effect.Effect<SwarmRecord, SwarmRepositoryError>;
  /** Ends the swarm and cancels its open tasks together. Tasks with a chat keep their slot until that chat is idle. */
  readonly stop: (swarmId: SwarmId) => Effect.Effect<SwarmRecord, SwarmRepositoryError>;
  readonly remove: (swarmId: SwarmId) => Effect.Effect<void, SwarmRepositoryError>;
  /** Takes a slot for a queued worker or a waiting verifier; null when the swarm stopped or no slot is free. */
  readonly claim: (taskId: string) => Effect.Effect<SwarmTaskRecord | null, SwarmRepositoryError>;
  readonly updateSwarm: (
    swarmId: SwarmId,
    change: (current: SwarmRecord) => SwarmRecord | null,
  ) => Effect.Effect<SwarmRecord, SwarmRepositoryError>;
  readonly updateTask: (
    taskId: string,
    change: (current: SwarmTaskRecord) => SwarmTaskRecord | null,
  ) => Effect.Effect<SwarmTaskRecord, SwarmRepositoryError>;
}

export class SwarmRepository extends ServiceMap.Service<SwarmRepository, SwarmRepositoryShape>()(
  "synara/persistence/Services/SwarmRepository",
) {}
