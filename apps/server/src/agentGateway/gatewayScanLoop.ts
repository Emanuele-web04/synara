import { Effect, Queue } from "effect";

export const GATEWAY_SCAN_ACTIVE_INTERVAL_MS = 1_000;
export const GATEWAY_SCAN_IDLE_INTERVAL_MS = 30_000;
export const GATEWAY_SCAN_IDLE_STREAK_THRESHOLD = 2;

/** Domain events arrive once per streamed delta and the scan reads SQLite, so wakes never add a pass while the loop is active. */
export const runGatewayScanLoop = <E, R>(input: {
  readonly pass: Effect.Effect<boolean, E, R>;
  readonly wake: Queue.Dequeue<void>;
}): Effect.Effect<never, E, R> =>
  Effect.gen(function* () {
    let idleStreak = 0;
    while (true) {
      yield* Queue.clear(input.wake);
      const hadWork = yield* input.pass;
      idleStreak = hadWork ? 0 : Math.min(idleStreak + 1, GATEWAY_SCAN_IDLE_STREAK_THRESHOLD);
      yield* Effect.sleep(GATEWAY_SCAN_ACTIVE_INTERVAL_MS);
      if (idleStreak < GATEWAY_SCAN_IDLE_STREAK_THRESHOLD) continue;
      const woke = yield* Effect.sleep(
        GATEWAY_SCAN_IDLE_INTERVAL_MS - GATEWAY_SCAN_ACTIVE_INTERVAL_MS,
      ).pipe(Effect.as(false), Effect.raceFirst(Queue.take(input.wake).pipe(Effect.as(true))));
      if (woke) idleStreak = 0;
    }
  });
