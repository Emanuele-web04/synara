// The gateway scans read SQLite. These tests pin how often a scan may run, because a
// wake arrives for every domain event, and a streaming turn emits one per delta.
import { assert, describe, it } from "@effect/vitest";
import { Effect, Queue } from "effect";
import { TestClock } from "effect/testing";

import { runGatewayScanLoop } from "./gatewayScanLoop.ts";

const startLoop = (hadWork: () => boolean) =>
  Effect.gen(function* () {
    const wake = yield* Queue.sliding<void>(1);
    const counter = { passes: 0 };
    yield* runGatewayScanLoop({
      wake,
      pass: Effect.sync(() => {
        counter.passes += 1;
        return hadWork();
      }),
    }).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    return { wake, counter };
  });

describe("runGatewayScanLoop", () => {
  it.effect("keeps one pass per second while active, however many wakes arrive", () =>
    Effect.gen(function* () {
      const { wake, counter } = yield* startLoop(() => true);
      assert.equal(counter.passes, 1);

      for (let second = 0; second < 5; second += 1) {
        // A streaming turn: a burst of domain events inside every interval.
        for (let event = 0; event < 50; event += 1) Queue.offerUnsafe(wake, undefined);
        yield* TestClock.adjust("1 second");
      }

      assert.equal(counter.passes, 6);
    }).pipe(Effect.scoped),
  );

  it.effect("spaces no-work passes when more unrelated events arrive during every scan", () =>
    Effect.gen(function* () {
      const wake = yield* Queue.sliding<void>(1);
      let passes = 0;
      yield* runGatewayScanLoop({
        wake,
        pass: Effect.sync(() => {
          passes += 1;
          Queue.offerUnsafe(wake, undefined);
          return false;
        }),
      }).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      assert.equal(passes, 1);

      for (let second = 1; second <= 5; second += 1) {
        yield* TestClock.adjust("1 second");
        assert.equal(passes, second + 1);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("waits thirty seconds between passes once two passes found nothing", () =>
    Effect.gen(function* () {
      const { counter } = yield* startLoop(() => false);
      yield* TestClock.adjust("1 second");
      assert.equal(counter.passes, 2);

      yield* TestClock.adjust("29 seconds");
      assert.equal(counter.passes, 2);
      yield* TestClock.adjust("1 second");
      assert.equal(counter.passes, 3);
    }).pipe(Effect.scoped),
  );

  it.effect("ends the idle wait at the first wake, then paces as active again", () =>
    Effect.gen(function* () {
      const { wake, counter } = yield* startLoop(() => false);
      yield* TestClock.adjust("10 seconds");
      assert.equal(counter.passes, 2);

      Queue.offerUnsafe(wake, undefined);
      yield* TestClock.adjust("1 millis");
      assert.equal(counter.passes, 3);

      // More wakes right behind it do not add passes inside the active interval.
      for (let event = 0; event < 50; event += 1) Queue.offerUnsafe(wake, undefined);
      yield* TestClock.adjust("900 millis");
      assert.equal(counter.passes, 3);
      yield* TestClock.adjust("100 millis");
      assert.equal(counter.passes, 4);
    }).pipe(Effect.scoped),
  );

  it.effect("returns to the idle wait after the events stop", () =>
    Effect.gen(function* () {
      const { wake, counter } = yield* startLoop(() => false);
      yield* TestClock.adjust("5 seconds");
      for (let event = 0; event < 50; event += 1) Queue.offerUnsafe(wake, undefined);
      yield* TestClock.adjust("5 seconds");
      const settled = counter.passes;

      yield* TestClock.adjust("20 seconds");
      assert.equal(counter.passes, settled);
    }).pipe(Effect.scoped),
  );
});
