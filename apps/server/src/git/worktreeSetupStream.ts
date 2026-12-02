import type {
  GitCreateDetachedWorktreeResult,
  GitWorktreeSetupPhase,
  GitWorktreeSetupProgressEvent,
  WsRpcError,
} from "@synara/contracts";
import { type Cause, Effect, Queue, Stream } from "effect";

import { bufferLiveUiStream } from "../wsStreamBackpressure";

/**
 * Streams one detached worktree creation: each setup phase as it begins, then
 * `completed` as soon as the creation succeeds.
 *
 * The first send links its thread to the new worktree only once `completed`
 * arrives, so the follow-up status refresh (`git status` plus a pull-request
 * lookup through the shared GitHub read gate) must not delay it. The refresh
 * starts when `completed` leaves the stream buffer; `refreshStatusInBackground` must fork
 * detached so the refresh outlives the stream and a disconnecting client. A
 * failed or interrupted creation fails the stream and refreshes nothing.
 */
export const makeDetachedWorktreeSetupStream = <E, R>(input: {
  readonly progressId: string | null;
  readonly create: (
    onPhase: (phase: GitWorktreeSetupPhase) => Effect.Effect<void>,
    armRollback: (rollback: Effect.Effect<void>) => Effect.Effect<void>,
  ) => Effect.Effect<GitCreateDetachedWorktreeResult, E, R>;
  readonly refreshStatusInBackground: Effect.Effect<void>;
  readonly toError: (cause: Cause.Cause<E>) => WsRpcError;
}): Stream.Stream<GitWorktreeSetupProgressEvent, WsRpcError, R> =>
  Stream.unwrap(
    Effect.gen(function* () {
      let rollback: Effect.Effect<void> | undefined;
      // The subscription owns the checkout until the completion leaves its buffer.
      yield* Effect.addFinalizer(() => Effect.suspend(() => rollback ?? Effect.void));
      const { progressId } = input;
      const setup = Stream.callback<GitWorktreeSetupProgressEvent, WsRpcError, R>((queue) =>
        input
          .create(
            (phase) =>
              Queue.offer(queue, { kind: "phase_started", progressId, phase }).pipe(Effect.asVoid),
            (action) =>
              Effect.sync(() => {
                rollback = action;
              }),
          )
          .pipe(
            Effect.matchCauseEffect({
              onFailure: (cause) => Queue.fail(queue, input.toError(cause)),
              onSuccess: (result) =>
                Queue.offer(queue, { kind: "completed", progressId, result }).pipe(
                  Effect.andThen(Queue.end(queue)),
                  Effect.asVoid,
                ),
            }),
          ),
      );
      return bufferLiveUiStream(setup, { label: "git.create-detached-worktree" }).pipe(
        Stream.tap((event) =>
          event.kind === "completed"
            ? input.refreshStatusInBackground.pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    rollback = undefined;
                  }),
                ),
                Effect.uninterruptible,
              )
            : Effect.void,
        ),
      );
    }),
  );
