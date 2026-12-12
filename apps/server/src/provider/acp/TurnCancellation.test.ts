import { Cause, Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { cancelTurnAndWait, promptNeedsTeardown } from "./TurnCancellation.ts";

describe("cancelTurnAndWait", () => {
  it("keeps cleanup running when Stop overtakes a prompt before dispatch", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        // The adapter's prompt guard interrupts this child if Stop won the race.
        const promptFiber = yield* Effect.interrupt.pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        return yield* cancelTurnAndWait({ cancel: Effect.void, promptFiber, graceMs: 5_000 });
      }),
    );
    expect(result).toEqual({ cancelRequest: "sent", prompt: "interrupted" });
    expect(promptNeedsTeardown(result.prompt)).toBe(true);
  });

  it("preserves a prompt defect for the caller", async () => {
    const failure = new Error("prompt defect");
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const promptFiber = yield* Effect.die(failure).pipe(Effect.forkChild);
        return yield* cancelTurnAndWait({ cancel: Effect.void, promptFiber, graceMs: 5_000 });
      }),
    );
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(failure);
  });

  it("allows the caller to interrupt its wait without claiming the prompt stopped", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const promptFiber = yield* Effect.never.pipe(Effect.forkChild);
        const caller = yield* cancelTurnAndWait({
          cancel: Effect.void,
          promptFiber,
          graceMs: 5_000,
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Fiber.interrupt(caller);
        const exit = yield* Fiber.await(caller);
        expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        expect(promptFiber.pollUnsafe()).toBeUndefined();
      }),
    );
  });

  it("keeps the prompt fiber alive until the provider settles it", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const promptComplete = yield* Deferred.make<void>();
        const promptFiber = yield* Deferred.await(promptComplete).pipe(Effect.forkChild);
        const cancellationFiber = yield* cancelTurnAndWait({
          cancel: Effect.void,
          promptFiber,
          graceMs: 5_000,
        }).pipe(Effect.forkChild);

        yield* Effect.yieldNow;
        expect(cancellationFiber.pollUnsafe()).toBeUndefined();

        yield* Deferred.succeed(promptComplete, undefined);
        expect(yield* Fiber.join(cancellationFiber)).toEqual({
          cancelRequest: "sent",
          prompt: "settled",
        });
      }),
    );
  });

  it("interrupts a prompt that does not settle within the grace window", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const promptFiber = yield* Effect.never.pipe(Effect.forkChild);
        const result = yield* cancelTurnAndWait({
          cancel: Effect.void,
          promptFiber,
          graceMs: 10,
        });

        expect(result).toEqual({ cancelRequest: "sent", prompt: "timedOut" });
        expect(promptFiber.pollUnsafe()).toBeDefined();
      }),
    );
  });
});
