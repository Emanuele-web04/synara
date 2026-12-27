import { Cause, Effect, Exit, PubSub, Stream } from "effect";
import { ORCHESTRATION_STREAM_OVERFLOW_CODE } from "@synara/contracts";
import { expect, it } from "vitest";

import { snapshotEventStream } from "./wsSnapshotEventStream";
import { DEFAULT_LIVE_UI_STREAM_BUFFER_CAPACITY } from "./wsStreamBackpressure";

function snapshotSource() {
  const events = Effect.runSync(PubSub.unbounded<{ readonly revision: number }>());
  let revision = 0;
  let subscribers = 0;
  return {
    subscribers: () => subscribers,
    publish: () => Effect.runSync(PubSub.publish(events, { revision: ++revision })),
    stream: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(events);
        subscribers += 1;
        yield* Effect.addFinalizer(() => Effect.sync(() => (subscribers -= 1)));
        return Stream.concat(
          Stream.make({ snapshot: revision }),
          Stream.fromSubscription(subscription),
        );
      }),
    ),
  };
}

it("unsubscribes a stalled client from its source and gives it a new snapshot afterwards", async () => {
  const source = snapshotSource();
  let acknowledge!: () => void;
  const acknowledged = new Promise<void>((resolve) => (acknowledge = resolve));
  const stalled = Effect.runPromiseExit(
    snapshotEventStream("test.events", source.stream).pipe(
      Stream.runForEach(() => Effect.promise(() => acknowledged)),
    ),
  );
  await expect.poll(source.subscribers).toBe(1);
  const published = DEFAULT_LIVE_UI_STREAM_BUFFER_CAPACITY + 1;
  for (let index = 0; index < published; index += 1) source.publish();
  await expect.poll(source.subscribers).toBe(0);

  acknowledge();
  const result = await stalled;
  expect(Exit.isFailure(result)).toBe(true);
  if (Exit.isFailure(result)) {
    expect(Cause.squash(result.cause)).toMatchObject({ code: ORCHESTRATION_STREAM_OVERFLOW_CODE });
  }
  const resubscribed = await Effect.runPromise(
    snapshotEventStream("test.events", source.stream).pipe(Stream.take(1), Stream.runCollect),
  );
  expect(Array.from(resubscribed)).toEqual([{ snapshot: published }]);
});

it("delivers a snapshot of any size", async () => {
  const snapshot = "x".repeat(9 * 1024 * 1024);
  const received = await Effect.runPromise(
    snapshotEventStream("test.events", Stream.make(snapshot, "update")).pipe(Stream.runCollect),
  );
  expect(Array.from(received, (value) => value.length)).toEqual([snapshot.length, 6]);
});
