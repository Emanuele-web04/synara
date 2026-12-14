/**
 * boundedCallbackIngress - A synchronous admission bridge for callback APIs.
 *
 * Callback-style providers cannot await Effect Queue backpressure. Starting one
 * Promise per Queue.offer only moves an unbounded backlog outside the queue.
 * This bridge admits synchronously into a fixed count/byte budget and runs one
 * serial Effect consumer. Reserved capacity protects terminal lifecycle events.
 */
import { Cause, Effect, Fiber, Option, Scope } from "effect";

export type BoundedCallbackIngressOfferResult =
  | "accepted"
  | "dropped"
  | "evicted-for-terminal"
  | "closed"
  | "terminal-overflow";

export interface BoundedCallbackIngressStatus {
  readonly accepting: boolean;
  readonly queued: number;
  readonly queuedBytes: number;
  readonly accepted: number;
  readonly dropped: number;
  readonly evictedForTerminal: number;
  readonly terminalOverflow: number;
}

export interface BoundedCallbackIngress<A> {
  /** Synchronous and allocation-bounded; safe to call from EventEmitter/SDK callbacks. */
  readonly offer: (item: A) => BoundedCallbackIngressOfferResult;
  /** Stop admission and wait until every accepted item has been processed. */
  readonly stop: Effect.Effect<void>;
  /** Release queued work when the owning scope and downstream consumer are closing. */
  readonly abort: Effect.Effect<void>;
  readonly status: () => BoundedCallbackIngressStatus;
}

export interface BoundedCallbackIngressOptions<A, P = never> {
  readonly capacity: number;
  readonly maxBufferedBytes: number;
  readonly terminalReserve: number;
  readonly isTerminal: (item: A) => boolean;
  readonly sizeOf: (item: A) => number;
  /** Prepare small metadata only. Do not retain payloads after eviction; publication stays serial. */
  readonly prepare?: (item: A) => Promise<P>;
  readonly prepareConcurrency?: number;
  /** Coalesce pending metadata checks by origin. A running check never validates later arrivals. */
  readonly prepareKey?: (item: A) => object | undefined;
}

type BufferedItem<A, P> = {
  item: A | undefined;
  readonly bytes: number;
  readonly terminal: boolean;
  prepared?: Promise<{ readonly metadata: P } | { readonly cause: unknown }> | undefined;
  preparation?: Preparation<A, P> | undefined;
  discarded?: boolean;
};

type Preparation<A, P> = {
  readonly key: object | undefined;
  readonly items: Set<BufferedItem<A, P>>;
  readonly prepared: Promise<{ readonly metadata: P } | { readonly cause: unknown }>;
  readonly resolve: (result: { readonly metadata: P } | { readonly cause: unknown }) => void;
};

type ResumeTake<A, P> = (effect: Effect.Effect<Option.Option<BufferedItem<A, P>>>) => void;

function normalizedPositiveInt(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback;
}

export const makeBoundedCallbackIngress = <A, E, R, P = never>(
  process: (item: A, prepared?: P) => Effect.Effect<void, E, R>,
  options: BoundedCallbackIngressOptions<A, P>,
): Effect.Effect<BoundedCallbackIngress<A>, never, Scope.Scope | R> =>
  Effect.gen(function* () {
    const capacity = normalizedPositiveInt(options.capacity, 1);
    const maxBufferedBytes = normalizedPositiveInt(options.maxBufferedBytes, 1);
    const terminalReserve = Math.min(capacity, Math.max(1, Math.floor(options.terminalReserve)));
    const normalCapacity = Math.max(0, capacity - terminalReserve);
    const buffer: Array<BufferedItem<A, P>> = [];
    let queuedBytes = 0;
    let phase: "accepting" | "draining" | "aborted" = "accepting";
    let waiter: ResumeTake<A, P> | undefined;
    let accepted = 0;
    let dropped = 0;
    let evictedForTerminal = 0;
    let terminalOverflow = 0;
    const preparing = new Set<Preparation<A, P>>();
    const waitingPreparation = new Set<Preparation<A, P>>();
    const pendingByKey = new Map<object, Preparation<A, P>>();
    const activeKeys = new Set<object>();
    const prepareConcurrency = normalizedPositiveInt(options.prepareConcurrency ?? 1, 1);
    const pumpPreparation = () => {
      if (!options.prepare || phase === "aborted") return;
      for (const group of waitingPreparation) {
        if (preparing.size >= prepareConcurrency) break;
        if (group.key && activeKeys.has(group.key)) continue;
        waitingPreparation.delete(group);
        preparing.add(group);
        if (group.key) activeKeys.add(group.key);
        void Promise.resolve()
          .then(async () => {
            // Keep this group joinable until the check actually starts. All its
            // events were admitted before this point; later arrivals need a new check.
            if (group.key && pendingByKey.get(group.key) === group) pendingByKey.delete(group.key);
            const buffered = group.items.values().next().value;
            if (phase === "aborted" || !buffered || buffered.discarded) return;
            try {
              const metadata = await options.prepare!(buffered.item as A);
              group.resolve({ metadata });
            } catch (cause) {
              group.resolve({ cause });
            }
          })
          .finally(() => {
            group.items.clear();
            preparing.delete(group);
            if (group.key) activeKeys.delete(group.key);
            pumpPreparation();
          });
      }
    };
    const prepare = (buffered: BufferedItem<A, P>) => {
      if (!options.prepare) return;
      const key = options.prepareKey?.(buffered.item!);
      let group = key ? pendingByKey.get(key) : undefined;
      if (!group) {
        let resolve!: Preparation<A, P>["resolve"];
        const prepared = new Promise<Awaited<Preparation<A, P>["prepared"]>>((resume) => {
          resolve = resume;
        });
        group = { key, prepared, resolve, items: new Set() };
        if (key) pendingByKey.set(key, group);
        waitingPreparation.add(group);
      }
      group.items.add(buffered);
      buffered.preparation = group;
      buffered.prepared = group.prepared;
      pumpPreparation();
    };

    const discard = (buffered: BufferedItem<A, P>) => {
      buffered.discarded = true;
      buffered.item = undefined;
      buffered.prepared = undefined;
      const group = buffered.preparation;
      buffered.preparation = undefined;
      group?.items.delete(buffered);
      if (group && group.items.size === 0) {
        waitingPreparation.delete(group);
        if (group.key && pendingByKey.get(group.key) === group) pendingByKey.delete(group.key);
      }
    };

    const take = Effect.callback<Option.Option<BufferedItem<A, P>>>((resume) => {
      const buffered = buffer.shift();
      if (buffered !== undefined) {
        queuedBytes = Math.max(0, queuedBytes - buffered.bytes);
        resume(Effect.succeed(Option.some(buffered)));
        return;
      }
      if (phase !== "accepting") {
        resume(Effect.succeed(Option.none()));
        return;
      }
      waiter = resume;
      return Effect.sync(() => {
        if (waiter === resume) {
          waiter = undefined;
        }
      });
    });

    const run: Effect.Effect<void, never, R> = Effect.suspend(() =>
      take.pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (buffered) =>
              (buffered.prepared
                ? Effect.promise(() => buffered.prepared!).pipe(
                    Effect.flatMap((result) =>
                      "cause" in result
                        ? Effect.die(result.cause)
                        : process(buffered.item!, result.metadata),
                    ),
                  )
                : process(buffered.item!)
              ).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? // An interrupts-only cause carries no E failures, so it is safe to
                      // repropagate from a never-error consumer.
                      Effect.failCause(cause as Cause.Cause<never>)
                    : Effect.logError("bounded callback ingress item failed", {
                        cause: Cause.pretty(cause),
                      }),
                ),
                Effect.andThen(run),
              ),
          }),
        ),
      ),
    );
    const worker = yield* Effect.forkScoped(run);

    const offer = (item: A): BoundedCallbackIngressOfferResult => {
      if (phase !== "accepting") {
        return "closed";
      }

      const bytes = Math.max(1, Math.floor(options.sizeOf(item)));
      const terminal = options.isTerminal(item);
      if (bytes > maxBufferedBytes) {
        if (terminal) {
          terminalOverflow += 1;
          return "terminal-overflow";
        }
        dropped += 1;
        return "dropped";
      }
      const buffered: BufferedItem<A, P> = { item, bytes, terminal };
      if (waiter !== undefined) {
        const resume = waiter;
        waiter = undefined;
        accepted += 1;
        prepare(buffered);
        resume(Effect.succeed(Option.some(buffered)));
        return "accepted";
      }

      const fitsByteBudget = () => queuedBytes + bytes <= maxBufferedBytes;
      if (!terminal) {
        if (buffer.length >= normalCapacity || !fitsByteBudget()) {
          dropped += 1;
          return "dropped";
        }
        buffer.push(buffered);
        queuedBytes += bytes;
        accepted += 1;
        prepare(buffered);
        return "accepted";
      }

      let evicted = false;
      while (buffer.length >= capacity || !fitsByteBudget()) {
        const evictIndex = buffer.findIndex((candidate) => !candidate.terminal);
        if (evictIndex < 0) {
          terminalOverflow += 1;
          return "terminal-overflow";
        }
        const [removed] = buffer.splice(evictIndex, 1);
        if (removed) {
          discard(removed);
          queuedBytes = Math.max(0, queuedBytes - removed.bytes);
          dropped += 1;
          evictedForTerminal += 1;
          evicted = true;
        }
      }

      buffer.push(buffered);
      queuedBytes += bytes;
      accepted += 1;
      prepare(buffered);
      return evicted ? "evicted-for-terminal" : "accepted";
    };

    const stop = Effect.suspend(() => {
      if (phase === "accepting") {
        phase = "draining";
        if (buffer.length === 0 && waiter !== undefined) {
          const resume = waiter;
          waiter = undefined;
          resume(Effect.succeed(Option.none()));
        }
      }
      // Deliver the exit as a value before propagating interruption. Joining directly
      // can unregister a waiter during abort and skip the next stop observer.
      return Fiber.await(worker).pipe(Effect.flatten);
    });

    const abort = Effect.suspend(() => {
      phase = "aborted";
      for (const buffered of buffer) discard(buffered);
      for (const group of preparing) for (const buffered of group.items) discard(buffered);
      waitingPreparation.clear();
      pendingByKey.clear();
      buffer.length = 0;
      queuedBytes = 0;
      return Fiber.interrupt(worker).pipe(Effect.asVoid);
    });

    yield* Effect.addFinalizer(() => abort);

    return {
      offer,
      stop,
      abort,
      status: () => ({
        accepting: phase === "accepting",
        queued: buffer.length,
        queuedBytes,
        accepted,
        dropped,
        evictedForTerminal,
        terminalOverflow,
      }),
    } satisfies BoundedCallbackIngress<A>;
  });
