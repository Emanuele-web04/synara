import type { ComposerPredictionOutcome, ThreadId, TurnId } from "@synara/contracts";
import { Cause, Clock, Deferred, Duration, Effect, Fiber, Layer, Option, Schema } from "effect";

import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { TextGenerationError } from "../../git/Errors.ts";
import { TextGeneration } from "../../git/Services/TextGeneration.ts";
import { COMPOSER_PREDICTION_CONTEXT_BUDGET } from "../../git/textGenerationShared.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  buildComposerPredictionConversation,
  resolveComposerPredictionHedgeDelayMs,
  resolveComposerPredictionRouting,
  resolveComposerPredictionTurnBlocker,
  type ComposerPredictionTurnBlocker,
} from "../composerPrediction.ts";
import {
  ComposerPredictionService,
  type ComposerPredictionServiceShape,
} from "../Services/ComposerPredictionService.ts";

export const COMPOSER_PREDICTION_TIMEOUT = Duration.seconds(20);

/** A provider CLI run costs about 0.3-0.4 GB and 0.7-3 CPU seconds; wait first so leaving the chat or turn cancels before a process starts. */
export const COMPOSER_PREDICTION_START_DELAY = Duration.seconds(1);

const ANSWER_CACHE_LIMIT = 64;

const RECENT_DURATION_SAMPLES = 5;

interface ComposerPredictionAnswer {
  readonly suggestion: string | null;
  readonly outcome: ComposerPredictionOutcome;
}

type ComposerPredictionUnavailableReason =
  | ComposerPredictionTurnBlocker
  | "no-routing"
  | "no-conversation"
  | "timeout"
  | "generation-failed"
  | "unexpected-failure";

const FAILURE_REASONS: ReadonlySet<ComposerPredictionUnavailableReason> = new Set([
  "timeout",
  "generation-failed",
  "unexpected-failure",
]);

const modelAnswer = (suggestion: string | null): ComposerPredictionAnswer =>
  suggestion ? { suggestion, outcome: "suggested" } : { suggestion: null, outcome: "none" };

interface SharedPrediction {
  readonly result: Deferred.Deferred<ComposerPredictionAnswer>;
  fiber: Fiber.Fiber<void> | undefined;
  waiters: number;
}

const make = Effect.fnUntraced(function* (options: { readonly startDelay: Duration.Input }) {
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const serverSettings = yield* ServerSettingsService;
  const textGeneration = yield* TextGeneration;
  const layerScope = yield* Effect.scope;
  const pending = new Map<string, SharedPrediction>();
  const recentDurationsMs = new Map<string, ReadonlyArray<number>>();
  const answers = new Map<string, string | null>();
  const rememberAnswer = (key: string, suggestion: string | null) => {
    answers.delete(key);
    answers.set(key, suggestion);
    for (const oldest of answers.keys()) {
      if (answers.size <= ANSWER_CACHE_LIMIT) break;
      answers.delete(oldest);
    }
  };

  const readThread = (threadId: ThreadId) =>
    snapshotQuery.getThreadShellById(threadId).pipe(Effect.map(Option.getOrUndefined));

  const generateOnce = (
    threadId: ThreadId,
    expectedTurnId: TurnId,
  ): Effect.Effect<ComposerPredictionAnswer> => {
    const unavailable = (
      reason: ComposerPredictionUnavailableReason,
      generationMayHaveRun = FAILURE_REASONS.has(reason),
    ) =>
      (FAILURE_REASONS.has(reason) ? Effect.logWarning : Effect.logInfo)(
        "Composer prediction unavailable",
        { threadId, expectedTurnId, reason },
      ).pipe(
        Effect.as<ComposerPredictionAnswer>({
          suggestion: null,
          outcome: generationMayHaveRun ? "generation-unavailable" : "unavailable",
        }),
      );

    return Effect.gen(function* () {
      const thread = yield* readThread(threadId);
      const blocker = resolveComposerPredictionTurnBlocker(thread, expectedTurnId);
      if (blocker !== null) return yield* unavailable(blocker);
      const finalReplyMessageId = thread?.latestTurn?.assistantMessageId;
      if (!thread || !finalReplyMessageId) return yield* unavailable("turn-incomplete");

      const routing = resolveComposerPredictionRouting({
        thread,
        settings: yield* serverSettings.getSettings,
      });
      if (!routing) return yield* unavailable("no-routing");
      const routeKey = JSON.stringify([
        routing.modelSelection.instanceId ?? routing.modelSelection.provider,
        routing.modelSelection.model,
      ]);
      const answerKey = JSON.stringify([threadId, expectedTurnId, routeKey]);
      if (answers.has(answerKey)) return modelAnswer(answers.get(answerKey) ?? null);

      yield* Effect.sleep(options.startDelay);
      const delayedBlocker = resolveComposerPredictionTurnBlocker(
        yield* readThread(threadId),
        expectedTurnId,
      );
      if (delayedBlocker !== null) return yield* unavailable(delayedBlocker);

      const context = yield* snapshotQuery.getThreadMentionContextById(threadId, {
        messageLimit: COMPOSER_PREDICTION_CONTEXT_BUDGET.messageLimit,
      });
      const conversation = Option.isSome(context)
        ? buildComposerPredictionConversation({
            messages: context.value.messages,
            finalReplyMessageId,
          })
        : null;
      if (!conversation) return yield* unavailable("no-conversation");

      const project = yield* snapshotQuery.getProjectShellById(thread.projectId);
      const cwd = Option.isSome(project)
        ? resolveThreadWorkspaceCwd({ thread, projects: [project.value] })
        : undefined;
      const attempt = Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const result = yield* textGeneration.generateComposerPrediction({
          cwd: cwd ?? process.cwd(),
          conversation,
          modelSelection: routing.modelSelection,
          ...(routing.providerOptions ? { providerOptions: routing.providerOptions } : {}),
          ...(routing.codexHomePath ? { codexHomePath: routing.codexHomePath } : {}),
        });
        const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
        recentDurationsMs.set(
          routeKey,
          [...(recentDurationsMs.get(routeKey) ?? []), elapsedMs].slice(-RECENT_DURATION_SAMPLES),
        );
        return result;
      });
      const hedgeDelayMs = resolveComposerPredictionHedgeDelayMs({
        recentDurationsMs: recentDurationsMs.get(routeKey) ?? [],
        timeoutMs: Duration.toMillis(COMPOSER_PREDICTION_TIMEOUT),
      });
      const generation =
        hedgeDelayMs === null
          ? attempt
          : Effect.raceFirst(
              attempt,
              Effect.delay(attempt, Duration.millis(hedgeDelayMs)).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.never,
                ),
              ),
            );
      const generated = yield* generation.pipe(Effect.timeoutOption(COMPOSER_PREDICTION_TIMEOUT));
      if (Option.isNone(generated)) return yield* unavailable("timeout");

      const settledBlocker = resolveComposerPredictionTurnBlocker(
        yield* readThread(threadId),
        expectedTurnId,
      );
      if (settledBlocker !== null) return yield* unavailable(settledBlocker, true);
      rememberAnswer(answerKey, generated.value.suggestion);
      return modelAnswer(generated.value.suggestion);
    }).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        // No provider detail: a CLI failure message can echo prompt or reply text.
        return unavailable(
          Schema.is(TextGenerationError)(Cause.squash(cause))
            ? "generation-failed"
            : "unexpected-failure",
        );
      }),
    );
  };

  const generateShared = (threadId: ThreadId, expectedTurnId: TurnId) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const key = JSON.stringify([threadId, expectedTurnId]);
        let shared = pending.get(key);
        if (!shared) {
          const created: SharedPrediction = {
            result: Deferred.makeUnsafe<ComposerPredictionAnswer>(),
            fiber: undefined,
            waiters: 0,
          };
          pending.set(key, created);
          created.fiber = yield* generateOnce(threadId, expectedTurnId).pipe(
            // Leave the map before waking waiters, so a request arriving after this one is answered starts afresh, not joining a finished run.
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (pending.get(key) === created) pending.delete(key);
              }).pipe(Effect.andThen(Deferred.done(created.result, exit))),
            ),
            Effect.asVoid,
            Effect.forkIn(layerScope),
          );
          shared = created;
        }
        const current = shared;
        current.waiters += 1;
        return yield* restore(Deferred.await(current.result)).pipe(
          Effect.onInterrupt(() =>
            Effect.suspend(() => {
              current.waiters -= 1;
              if (current.waiters > 0 || Deferred.isDoneUnsafe(current.result)) return Effect.void;
              if (pending.get(key) === current) pending.delete(key);
              return current.fiber ? Fiber.interrupt(current.fiber) : Effect.void;
            }),
          ),
        );
      }),
    );

  const generate: ComposerPredictionServiceShape["generate"] = (input) =>
    generateShared(input.threadId, input.expectedTurnId);

  return { generate } satisfies ComposerPredictionServiceShape;
});

export const makeComposerPredictionServiceLive = (
  options: { readonly startDelay?: Duration.Input } = {},
) =>
  Layer.effect(
    ComposerPredictionService,
    make({ startDelay: options.startDelay ?? COMPOSER_PREDICTION_START_DELAY }),
  );

export const ComposerPredictionServiceLive = makeComposerPredictionServiceLive();
