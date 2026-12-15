import type {
  GitCreateDetachedWorktreeInput,
  GitCreateDetachedWorktreeResult,
  GitWorktreeSetupPhase,
  GitWorktreeSetupProgressEvent,
  WsRpcError,
} from "@synara/contracts";
import { type Cause, Effect, Queue, Stream } from "effect";

import { bufferLiveUiStream } from "../wsStreamBackpressure";
import type { GitCoreShape } from "./Services/GitCore";

export const createDetachedWorktreeForSetup = (
  git: GitCoreShape,
  input: GitCreateDetachedWorktreeInput,
  onPhase: (phase: GitWorktreeSetupPhase) => Effect.Effect<void>,
  armRollback: (rollback: Effect.Effect<void>) => Effect.Effect<void>,
) => {
  const create = git.createDetachedWorktree(input, { onPhase });
  // The network fetch runs before the repository mutation guard is taken.
  const refreshBase = input.startFromUpstream ? git.refreshWorktreeBase(input) : Effect.void;
  if (input.seedDependencies !== true || process.platform !== "darwin") {
    return refreshBase.pipe(Effect.andThen(git.withMutation(input.cwd, create)));
  }

  const createWithRollback = git
    .withMutation(
      input.cwd,
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const result = yield* restore(create);
          const { path, branch, ref } = result.worktree;
          const proof = yield* git
            .recordWorktreeOwnership({ path, branch, token: crypto.randomUUID() })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "Skipping worktree dependency seeding without rollback ownership",
                  { path, cause },
                ).pipe(Effect.as(null)),
              ),
            );
          if (proof === null || proof.head !== ref) return { result, canSeed: false };

          yield* armRollback(
            git
              .withMutation(
                input.cwd,
                Effect.gen(function* () {
                  const ownership = yield* git.verifyWorktreeOwnership({ path, proof });
                  if (!ownership.verified) {
                    yield* Effect.logWarning("Skipping provisional worktree removal", {
                      path,
                      reason: ownership.reason,
                    });
                    return;
                  }
                  yield* git.removeWorktree({ cwd: input.cwd, path, force: true });
                  if (branch !== null) {
                    yield* git.deleteBranchIfUnchanged({
                      cwd: input.cwd,
                      branch,
                      expectedHead: ref,
                    });
                  }
                }),
              )
              .pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Could not remove interrupted provisional worktree", {
                    path,
                    cause,
                  }),
                ),
              ),
          );
          return { result, canSeed: true };
        }),
      ),
    )
    .pipe(
      Effect.tap(({ result, canSeed }) =>
        canSeed
          ? git.seedWorktreeDependencies({
              sourceCwd: input.copyChangesFrom ?? input.cwd,
              worktreePath: result.worktree.path,
              onCloneStart: onPhase("dependencies"),
            })
          : Effect.void,
      ),
      Effect.map(({ result }) => result),
    );
  return refreshBase.pipe(Effect.andThen(createWithRollback));
};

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
