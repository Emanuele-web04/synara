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

const SWEEP_INTERVAL_MS = 10_000;
const MEMORY_SWEEP_INTERVAL_MS = 30_000;
export const IDLE_SWEEP_INTERVAL_MS = 120_000;

export const nextSweepDelayMs = (active: boolean, activeIntervalMs: number): number =>
  active ? activeIntervalMs : Math.max(activeIntervalMs, IDLE_SWEEP_INTERVAL_MS);

const THREAD_EVENT_TYPES: ReadonlySet<OrchestrationEvent["type"]> = new Set([
  "thread.turn-start-requested",
  "thread.turn-diff-completed",
  "thread.turn-interrupt-requested",
  "thread.session-set",
  "thread.session-stop-requested",
]);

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

    // Forked, first run included: the sweep may wait on the Account API, which must never hold up server startup.
    yield* Effect.forever(
      Effect.gen(function* () {
        const active = yield* mates.hasActiveProfiles();
        if (active) yield* mates.shipFinishedTasks();
        yield* mates.evaluateDelegations({});
        if (active) yield* mates.evaluateOwnTasks();
        yield* sleepOrWake(SWEEP_INTERVAL_MS, wakeSweep);
      }),
    ).pipe(Effect.forkScoped);
    // Memory capture calls a model, so it sweeps on its own fiber; one mate after another, never two reviews of one mate.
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
