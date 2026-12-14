// FILE: TurnCancellation.ts
// Purpose: Sends ACP turn cancellation, waits for the prompt response, then escalates if needed.
// Layer: Provider ACP lifecycle coordination

import { Cause, Effect, Exit, Fiber, Option } from "effect";

export interface TurnCancellationResult {
  readonly cancelRequest: "sent" | "failed" | "timedOut";
  readonly cancelFailure?: string;
  readonly prompt: "notStarted" | "settled" | "timedOut" | "interrupted";
}

// Neither outcome proves that the provider acknowledged the prompt's end.
export function promptNeedsTeardown(prompt: TurnCancellationResult["prompt"]): boolean {
  return prompt === "timedOut" || prompt === "interrupted";
}

export function cancelTurnAndWait(input: {
  readonly cancel: Effect.Effect<void, unknown>;
  readonly promptFiber: Fiber.Fiber<void, never> | undefined;
  readonly graceMs: number;
}): Effect.Effect<TurnCancellationResult> {
  return Effect.gen(function* () {
    const cancelExit = yield* input.cancel.pipe(Effect.timeoutOption(input.graceMs), Effect.exit);
    const cancelRequest = Exit.isFailure(cancelExit)
      ? "failed"
      : Option.isNone(cancelExit.value)
        ? "timedOut"
        : "sent";
    const cancelFailure = Exit.isFailure(cancelExit) ? Cause.pretty(cancelExit.cause) : undefined;

    const result = (prompt: TurnCancellationResult["prompt"]): TurnCancellationResult => ({
      cancelRequest,
      ...(cancelFailure ? { cancelFailure } : {}),
      prompt,
    });
    if (input.promptFiber === undefined) return result("notStarted");

    // Stop can win before the adapter dispatches its prompt. Joining an
    // interrupted child would interrupt the caller before it can clean up.
    const exit = yield* Fiber.await(input.promptFiber).pipe(Effect.timeoutOption(input.graceMs));
    if (Option.isNone(exit)) {
      yield* Fiber.interrupt(input.promptFiber);
      return result("timedOut");
    }
    if (Exit.isSuccess(exit.value)) return result("settled");
    if (Cause.hasInterruptsOnly(exit.value.cause)) return result("interrupted");
    return yield* Effect.failCause(exit.value.cause);
  });
}
