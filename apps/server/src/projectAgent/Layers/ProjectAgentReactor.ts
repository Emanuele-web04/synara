import type { OrchestrationEvent, ProjectId, ThreadId } from "@synara/contracts";
import { makeDrainableWorker, startDrainableWorkerProducers } from "@synara/shared/DrainableWorker";
import { Cause, Duration, Effect, Layer, Schedule, Stream } from "effect";

import {
  PROJECT_AGENT_WORKER_HEALTH_INTERVAL_MS,
  WORKER_RECOVERY_COMMAND_PREFIX,
} from "../workerHealth.ts";

import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectAgentReactor } from "../Services/ProjectAgentReactor.ts";
import { ProjectAgentService } from "../Services/ProjectAgentService.ts";

const SETTLE_EVENT_TYPES: ReadonlySet<OrchestrationEvent["type"]> = new Set([
  "thread.turn-diff-completed",
  "thread.session-set",
  "thread.session-stop-requested",
]);

// Turn-ownership signals: who started the worker's active turn decides
// whether the ladder may steer it (coordinator/ladder only) and re-arms
// monitoring on terminally settled workers.
const TURN_REQUEST_EVENT_TYPES: ReadonlySet<OrchestrationEvent["type"]> = new Set([
  "thread.turn-start-requested",
  "thread.turn-queued",
]);

// Request-side waiting signals ride `thread.activity-appended` — the provider
// raising an approval/input request marks the worker waiting; the
// response-requested event types fire when the USER answers and are not
// worker-waiting signals.
const REQUEST_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  "approval.requested",
  "user-input.requested",
]);

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectAgent = yield* ProjectAgentService;
  // Attach first so a Retry promoted while startup reconciles stays visible.
  const domainEvents = yield* orchestrationEngine.subscribeDomainEvents;

  const recoveredRetryStarts = new Map<ThreadId, number>();
  yield* projectAgent
    .reconcilePendingWakes((threadId, sequence) => {
      recoveredRetryStarts.set(threadId, sequence);
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("project agent wake reconciliation failed", {
          cause: Cause.pretty(cause),
        }),
      ),
    );

  const isWatchedEvent = (type: OrchestrationEvent["type"]) =>
    type === "project.deleted" ||
    SETTLE_EVENT_TYPES.has(type) ||
    TURN_REQUEST_EVENT_TYPES.has(type) ||
    type === "thread.activity-appended";

  const worker = yield* makeDrainableWorker((event: OrchestrationEvent) =>
    Effect.gen(function* () {
      if (event.type === "project.deleted") {
        yield* projectAgent.onProjectDeleted(event.payload.projectId as ProjectId);
        return;
      }

      if (TURN_REQUEST_EVENT_TYPES.has(event.type)) {
        const payload = event.payload;
        if (!("threadId" in payload)) return;
        if (
          event.type === "thread.turn-start-requested" &&
          event.sequence <= (recoveredRetryStarts.get(event.payload.threadId) ?? -1)
        )
          return;
        yield* projectAgent.recordWorkerTurnRequest({
          threadId: payload.threadId as ThreadId,
          commandId: event.commandId,
          ...("messageId" in payload && typeof payload.messageId === "string"
            ? { messageId: payload.messageId }
            : {}),
          dispatchOrigin:
            "dispatchOrigin" in payload && typeof payload.dispatchOrigin === "string"
              ? payload.dispatchOrigin
              : null,
          turnId: "turnId" in payload && typeof payload.turnId === "string" ? payload.turnId : null,
          // `thread.turn-queued` only enqueues behind a running turn — the
          // running turn keeps its ownership until promotion emits
          // `thread.turn-start-requested`.
          eventType: event.type,
          createdAt: new Date().toISOString(),
        });
        return;
      }

      if (event.type === "thread.activity-appended") {
        const payload = event.payload;
        if (!("threadId" in payload) || !("activity" in payload)) return;
        const activity = payload.activity as { kind?: unknown; id?: unknown };
        if (typeof activity?.kind !== "string" || !REQUEST_ACTIVITY_KINDS.has(activity.kind)) {
          return;
        }
        yield* projectAgent.ingestSettledThreadEvent({
          threadId: payload.threadId as ThreadId,
          sourceEventId: `${event.sequence}:${activity.kind}`,
          eventType: activity.kind,
          createdAt: new Date().toISOString(),
        });
        return;
      }

      if (!SETTLE_EVENT_TYPES.has(event.type)) return;
      // The recovery ladder's own dispatches (queued steer interrupts, the
      // explicit interrupt) must not settle the worker — an "interrupted"
      // outcome would end the episode it is trying to fix.
      if (event.commandId !== null && event.commandId.startsWith(WORKER_RECOVERY_COMMAND_PREFIX)) {
        return;
      }
      const payload = event.payload;
      if (!("threadId" in payload)) return;
      if (event.type === "thread.turn-diff-completed" && event.payload.preserveLatestTurn) return;
      yield* projectAgent.ingestSettledThreadEvent({
        threadId: payload.threadId as ThreadId,
        sourceEventId: `${event.sequence}:${event.type}`,
        eventType: event.type,
        ...(event.type === "thread.session-set" && event.payload.session.status === "interrupted"
          ? {
              confirmedInterruption: {
                sequence: event.sequence,
                updatedAt: event.payload.session.updatedAt,
                lastError: event.payload.session.lastError,
              },
            }
          : {}),
        ...(event.type === "thread.turn-diff-completed"
          ? {
              checkpointStatus: event.payload.status,
              checkpointRef: event.payload.checkpointRef,
              ...(event.payload.providerTurnSucceeded
                ? { providerTurnSucceeded: true as const }
                : {}),
              ...(event.payload.providerTurnFailed
                ? { providerTurnFailedAt: event.payload.completedAt }
                : {}),
            }
          : {}),
        ...("turnId" in payload && typeof payload.turnId === "string"
          ? { turnId: payload.turnId }
          : {}),
        createdAt: new Date().toISOString(),
      });
    }).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        return Effect.logWarning("project agent reactor failed", {
          cause: Cause.pretty(cause),
        });
      }),
    ),
  );

  yield* startDrainableWorkerProducers(
    worker,
    Effect.forkScoped(
      Stream.runForEach(domainEvents, (event) =>
        isWatchedEvent(event.type) ? worker.enqueue(event).pipe(Effect.asVoid) : Effect.void,
      ),
    ).pipe(Effect.asVoid),
  );

  yield* projectAgent.inspectWorkerHealth().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("project agent worker health inspect failed", {
        cause: Cause.pretty(cause),
      }),
    ),
    Effect.repeat(Schedule.spaced(Duration.millis(PROJECT_AGENT_WORKER_HEALTH_INTERVAL_MS))),
    Effect.forkScoped,
  );

  return { ready: true as const };
});

export const ProjectAgentReactorLive = Layer.effect(ProjectAgentReactor, make);
