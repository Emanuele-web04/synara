// FILE: MateReactor.ts (layer)
// Purpose: Drives SynMate from orchestration events: settles delegations and delivers reports when
//          a mate's turns or tasks move, refreshes mate status, offers mates for new projects,
//          sweeps every few seconds as a restart-safe backstop, runs the background memory
//          capture of mate chats, and feeds command approval requests to the mates' approval
//          rules (the provider's request and its activity).
// Layer: Server reactor
// Notes: All work is idempotent (deterministic ids), so a missed or repeated event is harmless.

import type {
  ApprovalRequestId,
  OrchestrationEvent,
  ProjectId,
  ProviderRuntimeEvent,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { makeDrainableWorker, startDrainableWorkerProducers } from "@synara/shared/DrainableWorker";
import { Cause, Duration, Effect, Layer, Queue, Stream } from "effect";

import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { currentProEntitlement, onProEntitlementChange } from "../../proEntitlementRegistry.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { MateReactor } from "../Services/MateReactor.ts";
import { MateService } from "../Services/MateService.ts";
import { isServerMatesEnabled } from "../matesGate.ts";

/** Backstop for missed events and the settle grace window. */
const SWEEP_INTERVAL_MS = 10_000;
/** How often mate chats are checked for a due memory review (the review waits 2 quiet minutes). */
const MEMORY_SWEEP_INTERVAL_MS = 30_000;
/** Backoff cadence when the host has no mate profiles or no active Alto access. */
export const IDLE_SWEEP_INTERVAL_MS = 120_000;

/** Next sweep delay: active cadence when mates can run, otherwise idle backoff. */
export const nextSweepDelayMs = (active: boolean, activeIntervalMs: number): number =>
  active ? activeIntervalMs : Math.max(activeIntervalMs, IDLE_SWEEP_INTERVAL_MS);

const THREAD_EVENT_TYPES: ReadonlySet<OrchestrationEvent["type"]> = new Set([
  "thread.turn-start-requested",
  "thread.turn-diff-completed",
  "thread.turn-interrupt-requested",
  "thread.session-set",
  "thread.session-stop-requested",
]);

/** Activities that change whether a mate waits on the user; tool activity is ignored. */
const STATUS_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  "approval.requested",
  "approval.resolved",
  "user-input.requested",
  "user-input.resolved",
]);

const isRelevant = (event: OrchestrationEvent) => {
  if (event.type === "project.created" || THREAD_EVENT_TYPES.has(event.type)) return true;
  if (event.type !== "thread.activity-appended") return false;
  const activity = (event.payload as { readonly activity?: { readonly kind?: unknown } }).activity;
  return typeof activity?.kind === "string" && STATUS_ACTIVITY_KINDS.has(activity.kind);
};

/** What the approval rules need to hear: a provider's request, its activity, its answer. */
type RuleEvent =
  | { readonly type: "opened"; readonly event: ProviderRuntimeEvent }
  | {
      readonly type: "requested";
      readonly threadId: ThreadId;
      readonly requestId: ApprovalRequestId;
      readonly turnId: TurnId | null;
      readonly lifecycleGeneration?: string;
    }
  | {
      readonly type: "resolved";
      readonly threadId: ThreadId;
      readonly requestId: string;
      readonly declinedTurnId?: TurnId;
    };

const nonEmptyString = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined;

/** The approval-rule event a domain event carries: a command request reaching a thread, or an answer. */
export const ruleEventOf = (event: OrchestrationEvent): RuleEvent | null => {
  if (event.type !== "thread.activity-appended") return null;
  const { activity, threadId } = event.payload;
  if (activity.kind !== "approval.requested" && activity.kind !== "approval.resolved") return null;
  const payload =
    activity.payload !== null && typeof activity.payload === "object"
      ? (activity.payload as Record<string, unknown>)
      : {};
  const requestId = nonEmptyString(payload.requestId);
  if (requestId === undefined) return null;
  if (activity.kind === "approval.resolved") {
    return {
      type: "resolved",
      threadId,
      requestId,
      ...(payload.decision === "decline" && activity.turnId
        ? { declinedTurnId: activity.turnId }
        : {}),
    };
  }
  if (payload.requestKind !== "command") return null;
  const lifecycleGeneration = nonEmptyString(payload.lifecycleGeneration);
  return {
    type: "requested",
    threadId,
    requestId: requestId as ApprovalRequestId,
    turnId: activity.turnId,
    ...(lifecycleGeneration !== undefined ? { lifecycleGeneration } : {}),
  };
};

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const mates = yield* MateService;

  const wakeSweep = yield* Queue.dropping<void>(1);
  const wakeMemorySweep = yield* Queue.dropping<void>(1);

  if (isServerMatesEnabled()) {
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        onProEntitlementChange(() => {
          if (currentProEntitlement().pro) {
            Queue.offerUnsafe(wakeSweep, undefined);
            Queue.offerUnsafe(wakeMemorySweep, undefined);
          }
        }),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    );

    const sleepOrWake = (delayMs: number, wakeQueue: Queue.Queue<void>) =>
      Effect.raceFirst(Effect.sleep(Duration.millis(delayMs)), Queue.take(wakeQueue)).pipe(
        Effect.asVoid,
      );

    // Forked, first run included: on a host that requires Alto the sweep may wait on the Account
    // API, which must never hold up the server's startup.
    // Finished tasks get their pull request first, so reports and recaps can name it.
    yield* Effect.forever(
      Effect.gen(function* () {
        const active = yield* mates.hasActiveProfiles();
        if (active) {
          yield* mates.shipFinishedTasks();
          yield* mates.evaluateDelegations({});
          // Then the word a mate owes for its own tasks, once delegations had their turn.
          yield* mates.evaluateOwnTasks();
        }
        yield* sleepOrWake(nextSweepDelayMs(active, SWEEP_INTERVAL_MS), wakeSweep);
      }),
    ).pipe(Effect.forkScoped);
    // Memory capture calls a model, so it sweeps on its own fiber: a slow review never holds up
    // a settlement or a recap. One fiber, one mate after another: never two reviews of one mate.
    yield* Effect.gen(function* () {
      yield* sleepOrWake(MEMORY_SWEEP_INTERVAL_MS, wakeMemorySweep);
      yield* Effect.forever(
        Effect.gen(function* () {
          const active = yield* mates.hasActiveProfiles();
          if (active) {
            yield* mates.captureMemory();
          }
          yield* sleepOrWake(nextSweepDelayMs(active, MEMORY_SWEEP_INTERVAL_MS), wakeMemorySweep);
        }),
      );
    }).pipe(Effect.forkScoped);
  }

  const worker = yield* makeDrainableWorker((event: OrchestrationEvent) =>
    Effect.gen(function* () {
      if (event.type === "project.created") {
        yield* Queue.offer(wakeSweep, undefined);
        yield* Queue.offer(wakeMemorySweep, undefined);
        yield* mates.onProjectCreated(event.payload.projectId as ProjectId);
        return;
      }
      const payload = event.payload as { readonly threadId?: unknown };
      if (typeof payload.threadId !== "string") return;
      const threadId = payload.threadId as ThreadId;
      yield* mates.refreshThread(threadId);
      yield* mates.evaluateDelegations({ threadId });
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("Mates reactor failed", { cause: Cause.pretty(cause) }),
      ),
    ),
  );

  // Approval rules: its own worker, so a slow delegation sweep never holds up an approval.
  const ruleWorker = yield* makeDrainableWorker((ruleEvent: RuleEvent) => {
    switch (ruleEvent.type) {
      case "opened": {
        const { event } = ruleEvent;
        if (event.type !== "request.opened" || event.requestId === undefined) return Effect.void;
        return mates.noteApprovalOpened({
          threadId: event.threadId,
          requestId: event.requestId,
          provider: event.provider,
          requestType: event.payload.requestType,
          args: event.payload.args,
        });
      }
      case "requested":
        return mates.noteApprovalRequested(ruleEvent);
      case "resolved":
        return mates.noteApprovalResolved(ruleEvent);
    }
  });

  if (isServerMatesEnabled()) {
    yield* startDrainableWorkerProducers(
      ruleWorker,
      Effect.forkScoped(
        Stream.runForEach(providerService.streamEvents, (event) =>
          event.type === "request.opened" &&
          event.payload.requestType === "command_execution_approval"
            ? ruleWorker.enqueue({ type: "opened", event }).pipe(Effect.asVoid)
            : event.type === "request.resolved" && event.requestId !== undefined
              ? ruleWorker
                  .enqueue({
                    type: "resolved",
                    threadId: event.threadId,
                    requestId: event.requestId,
                  })
                  .pipe(Effect.asVoid)
              : Effect.void,
        ),
      ).pipe(Effect.asVoid),
    );
    yield* startDrainableWorkerProducers(
      worker,
      Effect.forkScoped(
        Stream.runForEach(orchestrationEngine.streamDomainEvents, (event) => {
          const ruleEvent = ruleEventOf(event);
          return Effect.andThen(
            // A rule worker that stopped first never ends the delegation stream with it.
            ruleEvent ? ruleWorker.enqueue(ruleEvent).pipe(Effect.ignore) : Effect.void,
            isRelevant(event) ? worker.enqueue(event).pipe(Effect.asVoid) : Effect.void,
          );
        }),
      ).pipe(Effect.asVoid),
    );
  }

  return { ready: true as const };
});

export const MateReactorLive = Layer.effect(MateReactor, make);
