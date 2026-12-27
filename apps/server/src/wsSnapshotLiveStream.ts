import { WsRpcError, type OrchestrationEvent } from "@synara/contracts";
import { Deferred, Effect, Exit, Option, Scope, Stream } from "effect";

import { makeFailingLiveUiStream, type BufferLiveUiStreamOptions } from "./wsStreamBackpressure";

export const ORCHESTRATION_SNAPSHOT_REPLAY_LIMIT = 4_096;
const ORCHESTRATION_RESUME_REPLAY_LIMIT = 128;
const ORCHESTRATION_RESUME_REPLAY_MAX_BYTES = 1024 * 1024;
const eventSizes = new WeakMap<OrchestrationEvent, number>();

function jsonStringUtf8Bytes(value: string): number {
  let bytes = 2;
  const length = value.length;
  for (let i = 0; i < length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      if (code === 0x22 || code === 0x5c) {
        bytes += 2;
      } else if (code < 0x20) {
        bytes +=
          code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
      } else {
        bytes += 1;
      }
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      bytes += 6;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function exactJsonUtf8Bytes(value: unknown, depth = 0): number {
  if (value === null) return 4;
  switch (typeof value) {
    case "string":
      return jsonStringUtf8Bytes(value);
    case "number":
      return Number.isFinite(value) ? String(value).length : 4;
    case "boolean":
      return value ? 4 : 5;
    case "undefined":
    case "function":
    case "symbol":
      return 0;
    case "bigint":
      return value.toString().length;
    case "object": {
      if (depth > 32) return Buffer.byteLength(JSON.stringify(value));
      if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
        return exactJsonUtf8Bytes((value as { toJSON: () => unknown }).toJSON(), depth + 1);
      }
      if (Array.isArray(value)) {
        let total = 2;
        for (let index = 0; index < value.length; index += 1) {
          if (index > 0) total += 1;
          const entry = value[index];
          total +=
            entry === undefined || typeof entry === "function" || typeof entry === "symbol"
              ? 4
              : exactJsonUtf8Bytes(entry, depth + 1);
        }
        return total;
      }
      const record = value as Record<string, unknown>;
      let total = 2;
      let first = true;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        const entry = record[key];
        if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") {
          continue;
        }
        if (!first) total += 1;
        first = false;
        total += jsonStringUtf8Bytes(key) + 1 + exactJsonUtf8Bytes(entry, depth + 1);
      }
      return total;
    }
    default:
      return 0;
  }
}

const eventBytes = (event: OrchestrationEvent) => {
  const cached = eventSizes.get(event);
  if (cached !== undefined) return cached;
  const bytes = 25 + exactJsonUtf8Bytes(event);
  eventSizes.set(event, bytes);
  return bytes;
};
class ResumeReplayLimitExceeded extends Error {}
const resumeReplayLimitExceeded = new ResumeReplayLimitExceeded();

export type SnapshotLiveStreamItem<Snapshot> =
  | { readonly kind: "preview"; readonly snapshot: Snapshot }
  | { readonly kind: "snapshot"; readonly snapshot: Snapshot }
  | { readonly kind: "event"; readonly event: OrchestrationEvent }
  | {
      readonly kind: "replay";
      readonly events: ReadonlyArray<OrchestrationEvent>;
      readonly highWaterSequence: number;
    };

// Each subscription builds its own finite prelude; the live tail may retain its stream object, so hand over the value on one pull.
function emitBootstrapOnce<A>(value: A): Stream.Stream<A> {
  const pending = [value];
  return Stream.fromEffect(Effect.sync(() => pending.pop()!));
}

export interface ResnapshotReport {
  readonly snapshotSequence: number;
  readonly highWaterSequence: number;
  readonly replayCount: number;
  readonly replayLimit: number;
}

export function makeResnapshotEscalationTracker(): {
  readonly shouldEscalate: (streamKey: string, report: ResnapshotReport) => boolean;
  readonly recordHealthyStart: (streamKey: string) => void;
} {
  const lastDemandedFenceByStreamKey = new Map<string, number>();
  // Entries for subscribers that disconnect mid-failure are never cleared, so the map is capped; losing one only re-grants one retry.
  const MAX_TRACKED_STREAM_KEYS = 4_096;
  return {
    shouldEscalate: (streamKey, report) => {
      const previousFence = lastDemandedFenceByStreamKey.get(streamKey);
      lastDemandedFenceByStreamKey.delete(streamKey);
      if (lastDemandedFenceByStreamKey.size >= MAX_TRACKED_STREAM_KEYS) {
        const oldestKey = lastDemandedFenceByStreamKey.keys().next().value;
        if (oldestKey !== undefined) {
          lastDemandedFenceByStreamKey.delete(oldestKey);
        }
      }
      lastDemandedFenceByStreamKey.set(streamKey, report.snapshotSequence);
      return previousFence !== undefined && report.snapshotSequence <= previousFence;
    },
    recordHealthyStart: (streamKey) => {
      lastDemandedFenceByStreamKey.delete(streamKey);
    },
  };
}

export function makeCursorSafeSnapshotLiveStream<Snapshot, E>(input: {
  readonly subscribeLive: Effect.Effect<Stream.Stream<OrchestrationEvent, E>, never, Scope.Scope>;
  readonly liveBufferOptions?: Omit<
    BufferLiveUiStreamOptions<WsRpcError, never, OrchestrationEvent>,
    "overflowStrategy" | "serializedBytes" | "sharedBudget" | "retentionKey"
  >;
  readonly snapshot: Effect.Effect<Snapshot, E>;
  readonly preview?: Effect.Effect<Option.Option<Snapshot>, E>;
  readonly snapshotSequence: (snapshot: Snapshot) => number;
  readonly getHighWaterSequence: Effect.Effect<number, E>;
  readonly replay: (
    fromSequenceExclusive: number,
    throughSequenceInclusive: number,
  ) => Stream.Stream<OrchestrationEvent, E>;
  /** Replaces `replay` for a batched resume; may drop events that a later one supersedes, never merge text. */
  readonly coalescedReplay?: (
    fromSequenceExclusive: number,
    throughSequenceInclusive: number,
  ) => Stream.Stream<OrchestrationEvent, E>;
  readonly resumeFromSequence?: number | undefined;
  readonly batchReplay?: boolean | undefined;
  readonly emitEmptyBatchReplay?: boolean | undefined;
  readonly resumeReplayFits?: (
    fromSequenceExclusive: number,
    throughSequenceInclusive: number,
    maxEvents: number,
  ) => Effect.Effect<boolean, E>;
  /** A hard purge deletes a thread's rows while the journal head stays above the cursor; an empty replay would never end. */
  readonly resumeSubjectExists?: Effect.Effect<boolean, E>;
  readonly validateReplaySuffix?: (cursor: number, limit: number) => Effect.Effect<boolean, E>;
  readonly onResnapshotRequired?: (report: ResnapshotReport) => Effect.Effect<void, never>;
  readonly resnapshotEscalation?: {
    readonly streamKey: string;
    readonly tracker: ReturnType<typeof makeResnapshotEscalationTracker>;
  };
}): Stream.Stream<SnapshotLiveStreamItem<Snapshot>, E | WsRpcError> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const subscriptionScope = yield* Scope.fork(yield* Effect.scope);
      const live = yield* input.subscribeLive.pipe(Scope.provide(subscriptionScope));
      const liveFailure = yield* Deferred.make<never, E | WsRpcError>();
      const bufferedLive = yield* makeFailingLiveUiStream(
        live,
        {
          ...input.liveBufferOptions,
          serializedBytes: eventBytes,
        },
        true,
      );
      yield* bufferedLive.failureExit.pipe(
        Effect.flatMap((exit) =>
          Exit.isFailure(exit)
            ? Scope.close(subscriptionScope, exit).pipe(
                Effect.andThen(Deferred.failCause(liveFailure, exit.cause)),
                Effect.uninterruptible,
              )
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      const deliveryScope = yield* Effect.scope;
      const duringLive = <A, E2>(effect: Effect.Effect<A, E2>) =>
        bufferedLive.check.pipe(
          Effect.andThen(Effect.raceFirst(effect, Deferred.await(liveFailure))),
          Effect.tap(() => bufferedLive.check),
        );
      const finite = <A>(stream: Stream.Stream<A, E | WsRpcError>) =>
        Stream.fromPull(
          Stream.toPull(stream).pipe(
            Scope.provide(deliveryScope),
            Effect.map((pull) => duringLive(pull)),
          ),
        );
      const liveAfterFence = bufferedLive.stream.pipe(
        Stream.map((event): SnapshotLiveStreamItem<Snapshot> => ({ kind: "event", event })),
      );
      if (input.resumeFromSequence !== undefined) {
        const resumeFromSequence = input.resumeFromSequence;
        const highWaterSequence = yield* duringLive(input.getHighWaterSequence);
        const resumeGap = highWaterSequence - resumeFromSequence;
        // The resumeGap >= 0 guard is load-bearing: hard deletes can lower MAX(sequence) below a cursor a client legitimately held.
        const canAttemptResume =
          resumeGap >= 0 &&
          (input.resumeSubjectExists === undefined ||
            (yield* duringLive(input.resumeSubjectExists))) &&
          (resumeGap <= ORCHESTRATION_RESUME_REPLAY_LIMIT ||
            (input.resumeReplayFits !== undefined &&
              (yield* duringLive(
                input.resumeReplayFits(
                  resumeFromSequence,
                  highWaterSequence,
                  ORCHESTRATION_RESUME_REPLAY_LIMIT,
                ),
              ))));
        if (canAttemptResume) {
          yield* bufferedLive.retainAfter((event) => event.sequence > highWaterSequence, false);
          const resumeRows: Array<OrchestrationEvent> = [];
          const releaseResumeRows = () => {
            resumeRows.length = 0;
          };
          yield* Effect.addFinalizer(() => Effect.sync(releaseResumeRows));
          let resumeBytes = 0;
          const replay = (input.batchReplay && input.coalescedReplay) || input.replay;
          const canResume = yield* duringLive(
            replay(resumeFromSequence, highWaterSequence).pipe(
              Stream.filter(
                (event) =>
                  event.sequence > resumeFromSequence && event.sequence <= highWaterSequence,
              ),
              Stream.runForEach((event) =>
                Effect.gen(function* () {
                  const bytes = eventBytes(event);
                  if (
                    resumeRows.length >= ORCHESTRATION_RESUME_REPLAY_LIMIT ||
                    resumeBytes + bytes > ORCHESTRATION_RESUME_REPLAY_MAX_BYTES
                  ) {
                    return yield* Effect.fail(resumeReplayLimitExceeded);
                  }
                  resumeRows.push(event);
                  resumeBytes += bytes;
                }),
              ),
              Effect.as(true),
              Effect.onError(() => Effect.sync(releaseResumeRows)),
              Effect.catchIf(
                (error): error is ResumeReplayLimitExceeded => error === resumeReplayLimitExceeded,
                () => Effect.succeed(false),
              ),
            ),
          );
          if (
            canResume &&
            (input.validateReplaySuffix === undefined ||
              (yield* duringLive(
                input.validateReplaySuffix(resumeFromSequence, ORCHESTRATION_RESUME_REPLAY_LIMIT),
              )))
          ) {
            yield* bufferedLive.retainAfter((event) => event.sequence > highWaterSequence);
            input.resnapshotEscalation?.tracker.recordHealthyStart(
              input.resnapshotEscalation.streamKey,
            );
            const replayItems: Stream.Stream<SnapshotLiveStreamItem<Snapshot>> =
              input.batchReplay === true
                ? resumeRows.length === 0 && input.emitEmptyBatchReplay !== true
                  ? Stream.empty
                  : emitBootstrapOnce<SnapshotLiveStreamItem<Snapshot>>({
                      kind: "replay",
                      events: [...resumeRows],
                      highWaterSequence,
                    })
                : Stream.fromIterable(resumeRows).pipe(
                    Stream.map(
                      (event): SnapshotLiveStreamItem<Snapshot> => ({ kind: "event", event }),
                    ),
                  );
            const prelude = replayItems.pipe(Stream.ensuring(Effect.sync(releaseResumeRows)));
            return Stream.concat(finite(prelude), liveAfterFence);
          }
          releaseResumeRows();
        }
      }
      const loadFullSnapshotStream = (): Stream.Stream<
        SnapshotLiveStreamItem<Snapshot>,
        E | WsRpcError
      > =>
        Stream.unwrap(
          Effect.gen(function* () {
            const snapshot = yield* duringLive(input.snapshot);
            const snapshotSequence = input.snapshotSequence(snapshot);
            const highWaterSequence = yield* duringLive(input.getHighWaterSequence);
            yield* bufferedLive.retainAfter((event) => event.sequence > highWaterSequence);
            const replayCount = Math.max(0, highWaterSequence - snapshotSequence);
            if (replayCount > ORCHESTRATION_SNAPSHOT_REPLAY_LIMIT) {
              const report: ResnapshotReport = {
                snapshotSequence,
                highWaterSequence,
                replayCount,
                replayLimit: ORCHESTRATION_SNAPSHOT_REPLAY_LIMIT,
              };
              if (input.onResnapshotRequired) {
                yield* input.onResnapshotRequired(report);
              }
              const escalate =
                input.resnapshotEscalation?.tracker.shouldEscalate(
                  input.resnapshotEscalation.streamKey,
                  report,
                ) === true;
              if (escalate) {
                return yield* new WsRpcError({
                  message:
                    `Orchestration snapshot is still ${replayCount} events behind after a restart; ` +
                    "the snapshot fence is not advancing (a projection is stalled or missing). " +
                    "Restart the server or run repair local state.",
                  code: "ORCHESTRATION_SNAPSHOT_STALLED",
                  retryable: false,
                });
              }
              return yield* new WsRpcError({
                message: `Orchestration snapshot is ${replayCount} events behind; restart the stream for a fresh snapshot.`,
                code: "ORCHESTRATION_RESNAPSHOT_REQUIRED",
                retryable: true,
              });
            }
            input.resnapshotEscalation?.tracker.recordHealthyStart(
              input.resnapshotEscalation.streamKey,
            );

            const replay = input.replay(snapshotSequence, highWaterSequence).pipe(
              Stream.filter(
                (event) => event.sequence > snapshotSequence && event.sequence <= highWaterSequence,
              ),
              Stream.map((event): SnapshotLiveStreamItem<Snapshot> => ({ kind: "event", event })),
            );
            return Stream.concat(
              finite(
                Stream.concat(
                  emitBootstrapOnce<SnapshotLiveStreamItem<Snapshot>>({
                    kind: "snapshot",
                    snapshot,
                  }),
                  replay,
                ),
              ),
              liveAfterFence,
            );
          }),
        );

      if (input.preview) {
        const previewOption = yield* duringLive(input.preview);
        if (Option.isSome(previewOption)) {
          return Stream.concat(
            finite(
              emitBootstrapOnce<SnapshotLiveStreamItem<Snapshot>>({
                kind: "preview",
                snapshot: previewOption.value,
              }),
            ),
            loadFullSnapshotStream(),
          );
        }
      }
      return loadFullSnapshotStream();
    }),
  );
}
