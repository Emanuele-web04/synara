// FILE: gatewayScanLoop.ts
// Purpose: Paces a gateway scan: one pass per active interval while there is work,
//          a long wait once it is idle, and a wake that only cuts that long wait short.
// Layer: Server agent gateway

import { Effect, Queue } from "effect";

export const GATEWAY_SCAN_ACTIVE_INTERVAL_MS = 1_000;
export const GATEWAY_SCAN_IDLE_INTERVAL_MS = 30_000;
export const GATEWAY_SCAN_IDLE_STREAK_THRESHOLD = 2;

/**
 * Runs `pass` forever. `pass` resolves true when it found work.
 *
 * A wake never adds a pass while the loop is active: domain events arrive once per
 * streamed delta, and the scan reads SQLite, so an active loop keeps the fixed
 * interval however many wakes arrive. Once idle, the first wake ends the long wait
 * at once and the loop is active again.
 */
export const runGatewayScanLoop = <E, R>(input: {
  readonly pass: Effect.Effect<boolean, E, R>;
  readonly wake: Queue.Dequeue<void>;
}): Effect.Effect<never, E, R> =>
  Effect.gen(function* () {
    let idleStreak = 0;
    while (true) {
      // Every wake so far is covered by the pass about to run.
      yield* Queue.clear(input.wake);
      const hadWork = yield* input.pass;
      idleStreak = hadWork ? 0 : Math.min(idleStreak + 1, GATEWAY_SCAN_IDLE_STREAK_THRESHOLD);
      // A wake queued during the last scan must still respect the active cadence
      // when two no-work passes have just moved this loop toward idle.
      yield* Effect.sleep(GATEWAY_SCAN_ACTIVE_INTERVAL_MS);
      if (idleStreak < GATEWAY_SCAN_IDLE_STREAK_THRESHOLD) continue;
      const woke = yield* Effect.sleep(
        GATEWAY_SCAN_IDLE_INTERVAL_MS - GATEWAY_SCAN_ACTIVE_INTERVAL_MS,
      ).pipe(Effect.as(false), Effect.raceFirst(Queue.take(input.wake).pipe(Effect.as(true))));
      if (woke) idleStreak = 0;
    }
  });
