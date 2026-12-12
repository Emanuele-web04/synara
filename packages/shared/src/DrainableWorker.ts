/**
 * DrainableWorker - Bounded FIFO and keyed work admission with staged shutdown.
 *
 * The capacity covers both the item currently being processed and queued items.
 * `enqueue` applies backpressure, while `tryEnqueue` rejects overload immediately.
 * Scope closure quiesces admission, drains accepted work, and only then stops the queue.
 *
 * @module DrainableWorker
 */
import { Cause, Data, Deferred, Effect, Exit, Fiber, Queue, Ref, Scope } from "effect";

export const DEFAULT_DRAINABLE_WORKER_CAPACITY = 256;

export type DrainableWorkerPhase = "running" | "quiescing" | "draining" | "stopped";

export class DrainableWorkerAdmissionError extends Data.TaggedError(
  "DrainableWorkerAdmissionError",
)<{
  readonly reason: "overloaded" | "not-running";
  readonly phase: DrainableWorkerPhase;
  readonly capacity: number;
}> {}

export interface DrainableWorkerOptions {
  /** Maximum number of active plus queued items. */
  readonly capacity?: number;
}

export interface DrainableWorkerStatus {
  readonly phase: DrainableWorkerPhase;
  readonly outstanding: number;
  readonly capacity: number;
}

export interface DrainableWorker<A> {
  /**
   * Admit work, waiting for bounded capacity when the worker is full.
   * Returns false when shutdown has already quiesced admission.
   */
  readonly enqueue: (item: A) => Effect.Effect<boolean>;

  /** Admit work immediately or fail with an explicit overload/lifecycle reason. */
  readonly tryEnqueue: (item: A) => Effect.Effect<void, DrainableWorkerAdmissionError>;

  /** Stop accepting new work without interrupting already accepted items. */
  readonly quiesce: Effect.Effect<void>;

  /** Resolve when the current accepted-work generation is settled. */
  readonly drain: Effect.Effect<void>;

  /** Quiesce, drain accepted work, then stop the underlying worker queue. */
  readonly stop: Effect.Effect<void>;

  /** Current lifecycle and admission counters. */
  readonly status: Effect.Effect<DrainableWorkerStatus>;
}

/**
 * Run producer subscriptions in a child scope owned by the worker lifecycle.
 * Closing the caller scope first stops producers, then drains and stops the worker.
 */
export const startDrainableWorkerProducers = <A, E, R>(
  worker: DrainableWorker<A>,
  producers: Effect.Effect<void, E, Scope.Scope | R>,
): Effect.Effect<void, E, Scope.Scope | R> =>
  Effect.gen(function* () {
    const producerScope = yield* Scope.make("sequential");
    yield* Effect.addFinalizer(() =>
      Scope.close(producerScope, Exit.void).pipe(Effect.andThen(worker.stop)),
    );
    yield* Scope.provide(producers, producerScope);
  });

export interface KeyedDrainableWorkerOptions<A> extends DrainableWorkerOptions {
  readonly key: (item: A) => string;
  readonly concurrency: number;
  /** Lower values run first; only ready heads participate in priority. */
  readonly priority?: (item: A) => number;
  /** Continue a successful bounded quantum with its existing admission reservation. */
  readonly shouldContinue?: (item: A) => boolean;
}

type WorkerState = {
  readonly phase: DrainableWorkerPhase;
  readonly outstanding: number;
  readonly idle: Deferred.Deferred<void>;
  readonly slotAvailable: Deferred.Deferred<void>;
};

type AdmissionReservation =
  | { readonly _tag: "accepted" }
  | { readonly _tag: "wait"; readonly signal: Deferred.Deferred<void> }
  | { readonly _tag: "rejected"; readonly phase: DrainableWorkerPhase };

// Compute the scheduling key and priority once, before reserving a slot.
// Only run the returned offer after admission, with interruption masked.
function makeWorker<A, R>(
  capacity: number = DEFAULT_DRAINABLE_WORKER_CAPACITY,
  start: (
    capacity: number,
    finishOne: Effect.Effect<void>,
  ) => Effect.Effect<
    {
      prepareOffer: (item: A) => Effect.Effect<void>;
      shutdown: Effect.Effect<void>;
    },
    never,
    Scope.Scope | R
  >,
): Effect.Effect<DrainableWorker<A>, never, Scope.Scope | R> {
  return Effect.gen(function* () {
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new RangeError("DrainableWorker capacity must be a positive safe integer");
    }
    const initialIdle = yield* Deferred.make<void>();
    const initialSlotAvailable = yield* Deferred.make<void>();
    yield* Deferred.succeed(initialIdle, undefined).pipe(Effect.orDie);
    yield* Deferred.succeed(initialSlotAvailable, undefined).pipe(Effect.orDie);
    const state = yield* Ref.make<WorkerState>({
      phase: "running",
      outstanding: 0,
      idle: initialIdle,
      slotAvailable: initialSlotAvailable,
    });

    const reserve = Effect.gen(function* () {
      const nextIdle = yield* Deferred.make<void>();
      const nextSlotAvailable = yield* Deferred.make<void>();
      return yield* Ref.modify(state, (current): readonly [AdmissionReservation, WorkerState] => {
        if (current.phase !== "running") {
          return [{ _tag: "rejected", phase: current.phase }, current];
        }
        if (current.outstanding >= capacity) {
          return [{ _tag: "wait", signal: current.slotAvailable }, current];
        }

        const outstanding = current.outstanding + 1;
        return [
          { _tag: "accepted" },
          {
            ...current,
            outstanding,
            idle: current.outstanding === 0 ? nextIdle : current.idle,
            slotAvailable: outstanding === capacity ? nextSlotAvailable : current.slotAvailable,
          },
        ];
      });
    });

    const finishOne = Ref.modify(state, (current) => {
      const remaining = Math.max(0, current.outstanding - 1);
      return [
        {
          idle: remaining === 0 ? current.idle : null,
          slotAvailable:
            current.outstanding === capacity && remaining < capacity ? current.slotAvailable : null,
        },
        {
          ...current,
          outstanding: remaining,
        },
      ] as const;
    }).pipe(
      Effect.flatMap((signals) =>
        Effect.all([
          signals.idle === null
            ? Effect.void
            : Deferred.succeed(signals.idle, undefined).pipe(Effect.orDie),
          signals.slotAvailable === null
            ? Effect.void
            : Deferred.succeed(signals.slotAvailable, undefined).pipe(Effect.orDie),
        ]).pipe(Effect.asVoid),
      ),
    );

    const { prepareOffer, shutdown } = yield* start(capacity, finishOne);

    const enqueue: DrainableWorker<A>["enqueue"] = (item) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const offer = prepareOffer(item);
          while (true) {
            const reservation = yield* reserve;
            switch (reservation._tag) {
              case "accepted":
                yield* offer;
                return true;
              case "rejected":
                return false;
              case "wait":
                yield* restore(Deferred.await(reservation.signal));
            }
          }
        }),
      );

    const tryEnqueue: DrainableWorker<A>["tryEnqueue"] = (item) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const offer = prepareOffer(item);
          const reservation = yield* reserve;
          switch (reservation._tag) {
            case "accepted":
              yield* offer;
              return;
            case "wait":
              return yield* new DrainableWorkerAdmissionError({
                reason: "overloaded",
                phase: "running",
                capacity,
              });
            case "rejected":
              return yield* new DrainableWorkerAdmissionError({
                reason: "not-running",
                phase: reservation.phase,
                capacity,
              });
          }
        }),
      );

    const quiesce = Ref.modify(state, (current) => {
      if (current.phase !== "running") return [null, current] as const;
      return [
        current.slotAvailable,
        {
          ...current,
          phase: "quiescing" as const,
        },
      ] as const;
    }).pipe(
      Effect.flatMap((slotAvailable) =>
        slotAvailable === null
          ? Effect.void
          : Deferred.succeed(slotAvailable, undefined).pipe(Effect.orDie),
      ),
    );

    const drain = Ref.get(state).pipe(Effect.flatMap(({ idle }) => Deferred.await(idle)));

    const stop = Effect.uninterruptible(
      quiesce.pipe(
        Effect.andThen(
          Ref.update(
            state,
            (current): WorkerState =>
              current.phase === "stopped"
                ? current
                : {
                    ...current,
                    phase: "draining",
                  },
          ),
        ),
        Effect.andThen(drain),
        Effect.andThen(shutdown),
        Effect.andThen(
          Ref.update(
            state,
            (current): WorkerState => ({
              ...current,
              phase: "stopped",
            }),
          ),
        ),
      ),
    );

    const status = Ref.get(state).pipe(
      Effect.map(
        (current): DrainableWorkerStatus => ({
          phase: current.phase,
          outstanding: current.outstanding,
          capacity,
        }),
      ),
    );

    // Registered after the worker fiber so scope finalization drains before
    // forkScoped interrupts the consumer.
    yield* Effect.addFinalizer(() => stop);

    return {
      enqueue,
      tryEnqueue,
      quiesce,
      drain,
      stop,
      status,
    } satisfies DrainableWorker<A>;
  });
}

export const makeDrainableWorker = <A, E, R>(
  process: (item: A) => Effect.Effect<void, E, R>,
  options?: DrainableWorkerOptions,
): Effect.Effect<DrainableWorker<A>, never, Scope.Scope | R> =>
  makeWorker<A, R>(options?.capacity, (capacity, finishOne) =>
    Effect.gen(function* () {
      const queue = yield* Queue.bounded<A>(capacity);
      const prepareOffer = (item: A) =>
        Queue.offer(queue, item).pipe(
          Effect.flatMap((accepted) => (accepted ? Effect.void : finishOne)),
        );

      yield* Effect.forkScoped(
        Effect.forever(
          Queue.take(queue).pipe(
            Effect.flatMap((item) =>
              Effect.suspend(() => process(item)).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logError("drainable worker item failed", {
                        cause: Cause.pretty(cause),
                      }),
                ),
                Effect.ensuring(finishOne),
              ),
            ),
          ),
        ),
      );

      return { prepareOffer, shutdown: Queue.shutdown(queue).pipe(Effect.asVoid) };
    }),
  );

export const makeKeyedDrainableWorker = <A, E, R>(
  process: (item: A) => Effect.Effect<void, E, R>,
  options: KeyedDrainableWorkerOptions<A>,
): Effect.Effect<DrainableWorker<A>, never, Scope.Scope | R> =>
  makeWorker<A, R>(options.capacity, (_, finishOne) =>
    Effect.gen(function* () {
      if (!Number.isSafeInteger(options.concurrency) || options.concurrency <= 0) {
        throw new RangeError("KeyedDrainableWorker concurrency must be a positive safe integer");
      }
      type Entry = { readonly item: A; readonly priority: number; readonly order: number };
      type Lane = { readonly entries: Entry[]; active: boolean };
      const lanes = new Map<string, Lane>();
      let admissionOrder = 0;
      // Only ready heads compete for a consumer. A busy key's followers never
      // occupy a concurrency permit while waiting for their predecessor.
      // Pulses have no item identity. Coalesce them to at most one per consumer:
      // one token per item would accumulate forever while full producers refill
      // every completed slot before consumers empty the notification queue.
      const wake = yield* Queue.sliding<void>(options.concurrency);
      const takeReady = Effect.sync(() => {
        let selected: { key: string; lane: Lane; entry: Entry } | undefined;
        for (const [key, lane] of lanes) {
          const entry = lane.entries[0];
          if (lane.active || entry === undefined) continue;
          if (
            selected === undefined ||
            entry.priority < selected.entry.priority ||
            (entry.priority === selected.entry.priority && entry.order < selected.entry.order)
          ) {
            selected = { key, lane, entry };
          }
        }
        if (selected !== undefined) {
          selected.lane.active = true;
          selected.lane.entries.shift();
        }
        return selected;
      });
      const prepareOffer = (item: A) => {
        const key = options.key(item);
        const priority = options.priority?.(item) ?? 0;
        return Effect.sync(() => {
          let lane = lanes.get(key);
          if (lane === undefined) {
            lane = { entries: [], active: false };
            lanes.set(key, lane);
          }
          lane.entries.push({ item, priority, order: admissionOrder++ });
          Queue.offerUnsafe(wake, undefined);
        });
      };

      const consume = Effect.forever(
        Queue.take(wake).pipe(
          Effect.andThen(takeReady),
          Effect.flatMap((selected) =>
            selected === undefined
              ? Effect.void
              : Effect.suspend(() => {
                  let continuation: { readonly priority: number } | undefined;
                  return Effect.gen(function* () {
                    // Process and continuation callbacks share the isolated child:
                    // self-interruption or a throwing predicate cannot kill the
                    // persistent consumer or leak its admission reservation.
                    const itemFiber = yield* Effect.forkChild(
                      Effect.suspend(() => process(selected.entry.item)).pipe(
                        Effect.andThen(
                          Effect.sync(() =>
                            options.shouldContinue?.(selected.entry.item)
                              ? { priority: options.priority?.(selected.entry.item) ?? 0 }
                              : undefined,
                          ),
                        ),
                      ),
                    );
                    const outcome = yield* Fiber.await(itemFiber);
                    if (outcome._tag === "Success") {
                      continuation = outcome.value;
                    } else if (!Cause.hasInterruptsOnly(outcome.cause)) {
                      yield* Effect.logError("keyed drainable worker item failed", {
                        cause: Cause.pretty(outcome.cause),
                      });
                    }
                  }).pipe(
                    Effect.ensuring(
                      Effect.sync(() => {
                        selected.lane.active = false;
                        if (continuation !== undefined) {
                          // Keep logical FIFO within this key, but reconsider it
                          // after older ready peers without reserving another slot.
                          selected.lane.entries.unshift({
                            item: selected.entry.item,
                            priority: continuation.priority,
                            order: admissionOrder++,
                          });
                        } else if (selected.lane.entries.length === 0) {
                          lanes.delete(selected.key);
                        }
                        Queue.offerUnsafe(wake, undefined);
                      }).pipe(
                        Effect.andThen(
                          Effect.suspend(() =>
                            continuation === undefined ? finishOne : Effect.void,
                          ),
                        ),
                      ),
                    ),
                  );
                }),
          ),
        ),
      );
      for (let index = 0; index < options.concurrency; index += 1) {
        yield* Effect.forkScoped(consume);
      }

      return { prepareOffer, shutdown: Queue.shutdown(wake).pipe(Effect.asVoid) };
    }),
  );
