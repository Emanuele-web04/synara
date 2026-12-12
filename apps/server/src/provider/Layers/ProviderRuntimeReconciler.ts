/**
 * ProviderRuntimeReconcilerLive - Repairs live runtime/projection divergence.
 *
 * This is the same-process counterpart to startupTurnReconciliation. It uses
 * Adapter sessions as live evidence and always settles ambiguous missing-event
 * cases as interrupted rather than inventing successful completion.
 *
 * @module ProviderRuntimeReconcilerLive
 */
import {
  CommandId,
  EventId,
  type OrchestrationSession,
  type OrchestrationThreadShell,
} from "@synara/contracts";
import { Cause, Duration, Effect, Layer, Option, Queue, Schedule, Semaphore, Stream } from "effect";

import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { OrchestrationReactor } from "../../orchestration/Services/OrchestrationReactor.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionStaleInFlightThreadCursor,
} from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  PROVIDER_RUNTIME_INGESTION_CONSUMER,
  ProviderRuntimeEventRepository,
} from "../../persistence/Services/ProviderRuntimeEvents.ts";
import {
  bindingActiveTurnId,
  DEFAULT_RUNTIME_RECONCILIATION_STALE_AFTER_MS,
  planProviderRuntimeReconciliation,
  RUNTIME_RECONCILIATION_MAX_STALLED_START_AGE_MS,
  type ProviderRuntimeReconciliationPlan,
} from "../providerRuntimeReconciliation.ts";
import {
  ProviderRuntimeReconciler,
  type ProviderRuntimeReconcilerShape,
} from "../Services/ProviderRuntimeReconciler.ts";
import { ProviderService } from "../Services/ProviderService.ts";
import {
  ProviderSessionDirectory,
  type ProviderRuntimeBinding,
} from "../Services/ProviderSessionDirectory.ts";

const DEFAULT_RECONCILIATION_INTERVAL_MS = 5_000;
const IDLE_RECONCILIATION_INTERVAL_MS = 30_000;
const IDLE_RECONCILIATION_STREAK_THRESHOLD = 2;
const DEFAULT_RECONCILIATION_CANDIDATE_LIMIT = 256;

export interface ProviderRuntimeReconcilerLiveOptions {
  readonly now?: () => number;
  readonly intervalMs?: number;
  readonly staleAfterMs?: number;
  readonly maxStalledStartAgeMs?: number;
  readonly candidateLimit?: number;
}

function reconciliationKey(
  plan: Exclude<
    ProviderRuntimeReconciliationPlan,
    { action: "restore-running-binding" | "restore-missing-running-binding" }
  >,
): string {
  // A stale turn can move through multiple settlement plans while the session
  // and turn projections converge. Those are retries/refinements of one
  // recovery, not separate user-visible recoveries. Runtime realignment stays
  // distinct because each live runtime turn is independent evidence.
  const operation = plan.action === "align-running-turn" ? plan.action : "settle-running-turn";
  return `provider-runtime-reconcile:${JSON.stringify([
    plan.provider,
    operation,
    plan.threadId,
    plan.projectedTurnId,
    plan.runtimeTurnId,
  ])}`;
}

const make = (options?: ProviderRuntimeReconcilerLiveOptions) =>
  Effect.gen(function* () {
    const orchestrationEngine = yield* OrchestrationEngineService;
    const orchestrationReactor = yield* OrchestrationReactor;
    const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
    const providerService = yield* ProviderService;
    const directory = yield* ProviderSessionDirectory;
    const runtimeEvents = yield* ProviderRuntimeEventRepository;
    const intervalMs = Math.max(
      250,
      Math.floor(options?.intervalMs ?? DEFAULT_RECONCILIATION_INTERVAL_MS),
    );
    const staleAfterMs = Math.max(
      1,
      Math.floor(options?.staleAfterMs ?? DEFAULT_RUNTIME_RECONCILIATION_STALE_AFTER_MS),
    );
    const maxStalledStartAgeMs = Math.max(
      staleAfterMs,
      Math.floor(options?.maxStalledStartAgeMs ?? RUNTIME_RECONCILIATION_MAX_STALLED_START_AGE_MS),
    );
    const candidateLimit = Math.max(
      1,
      Math.min(
        1_000,
        Math.floor(options?.candidateLimit ?? DEFAULT_RECONCILIATION_CANDIDATE_LIMIT),
      ),
    );

    /** Compares everything that constitutes a repair; `updatedAt` always moves. */
    const isSameProjectedSession = (
      current: OrchestrationSession | null,
      next: OrchestrationSession,
    ): boolean =>
      current !== null &&
      current.status === next.status &&
      current.providerName === next.providerName &&
      current.providerInstanceId === next.providerInstanceId &&
      current.runtimeMode === next.runtimeMode &&
      current.activeTurnId === next.activeTurnId &&
      current.lastError === next.lastError;

    const applyPlan = Effect.fnUntraced(function* (input: {
      readonly plan: ProviderRuntimeReconciliationPlan;
      readonly thread: OrchestrationThreadShell;
      readonly binding: ProviderRuntimeBinding | undefined;
      readonly now: string;
    }) {
      const { plan, thread, now } = input;
      if (plan.action === "restore-missing-running-binding") {
        yield* (
          providerService.restoreMissingRunningBinding?.({
            threadId: plan.threadId,
            provider: plan.provider,
            providerInstanceId: plan.providerInstanceId,
            expectedTurnId: plan.runtimeTurnId,
          }) ?? Effect.void
        );
        return;
      }
      if (plan.action === "restore-running-binding") {
        yield* (
          providerService.restoreRunningBinding?.({
            threadId: plan.threadId,
            expectedTurnId: plan.runtimeTurnId,
            expectedLifecycleGeneration: plan.lifecycleGeneration,
          }) ?? Effect.void
        );
        return;
      }
      const runtimeMode = thread.session?.runtimeMode ?? thread.runtimeMode;
      const session: OrchestrationSession = {
        threadId: plan.threadId,
        status:
          plan.action === "align-running-turn"
            ? "running"
            : plan.action === "settle-error"
              ? "error"
              : plan.action === "settle-terminal-projection"
                ? plan.terminalSession.status
                : "interrupted",
        providerName:
          plan.action === "settle-terminal-projection"
            ? plan.terminalSession.providerName
            : plan.provider,
        providerInstanceId:
          plan.action === "settle-terminal-projection"
            ? plan.terminalSession.providerInstanceId
            : (input.binding?.providerInstanceId ??
              thread.session?.providerInstanceId ??
              thread.modelSelection.instanceId ??
              thread.modelSelection.provider),
        runtimeMode:
          plan.action === "settle-terminal-projection"
            ? plan.terminalSession.runtimeMode
            : runtimeMode,
        activeTurnId:
          plan.action === "align-running-turn"
            ? plan.runtimeTurnId
            : plan.action === "settle-error"
              ? plan.projectedTurnId
              : plan.action === "settle-terminal-projection" &&
                  plan.terminalSession.status === "error"
                ? plan.terminalSession.activeTurnId
                : null,
        lastError:
          plan.action === "settle-error"
            ? plan.errorMessage
            : plan.action === "settle-terminal-projection"
              ? plan.terminalSession.lastError
              : null,
        // Always `now`. Replaying a terminal session's original timestamp keeps
        // the staleness clock frozen, so the same repair is replanned forever.
        updatedAt: now,
      };

      // Nothing left to repair: the projected session already matches the plan
      // and no turn is left running. Dispatching anyway writes two fresh events
      // on every tick for as long as the thread stays a candidate.
      const turnNeedsRepair =
        plan.action === "align-running-turn"
          ? thread.latestTurn?.turnId !== plan.runtimeTurnId ||
            thread.latestTurn.state !== "running" ||
            thread.latestTurn.completedAt !== null
          : thread.latestTurn?.state === "running";
      if (!turnNeedsRepair && isSameProjectedSession(thread.session, session)) {
        return;
      }

      const key = reconciliationKey(plan);
      // Command ids identify attempts because timestamps can legitimately
      // change between retries. The activity id identifies the semantic repair,
      // allowing projectors to suppress a repeated visible recovery while a
      // failed or lagging session update remains safe to retry.
      const attemptKey = `${key}:${crypto.randomUUID()}`;
      // Session first: it is the repair. If only one of the two lands, it must
      // be the one that unsticks the thread, not the note explaining it.
      yield* orchestrationEngine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.makeUnsafe(`${attemptKey}:session`),
        threadId: plan.threadId,
        session,
        createdAt: now,
      });
      yield* orchestrationEngine.dispatch({
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe(`${attemptKey}:activity`),
        threadId: plan.threadId,
        activity: {
          id: EventId.makeUnsafe(`${key}:activity`),
          tone: "info",
          kind: "provider.runtime.reconciled",
          summary:
            plan.action === "align-running-turn"
              ? "Synara realigned the active provider turn"
              : "Synara recovered a stale running state",
          payload: {
            provider: plan.provider,
            action: plan.action,
            reason: plan.reason,
            projectedTurnId: plan.projectedTurnId,
            runtimeTurnId: plan.runtimeTurnId,
          },
          turnId: plan.projectedTurnId,
          createdAt: now,
        },
        createdAt: now,
      });

      // The durable binding still advertises the turn that was just settled,
      // which keeps the thread a reconciliation candidate forever. Only merge
      // into an existing row: an upsert would otherwise resurrect a binding for
      // a thread that no longer has one.
      if (
        input.binding !== undefined &&
        session.activeTurnId === null &&
        bindingActiveTurnId(input.binding) !== null
      ) {
        yield* directory.upsert({
          threadId: plan.threadId,
          provider: input.binding.provider,
          runtimePayload: { activeTurnId: null },
        });
      }
    });

    const reconciliationLock = yield* Semaphore.make(1);
    let candidateCursor: ProjectionStaleInFlightThreadCursor | null = null;
    let lastReconcileFoundCandidates = false;

    const reconcileNow = Effect.gen(function* () {
      const nowMs = (options?.now ?? Date.now)();
      const updatedBefore = new Date(nowMs - staleAfterMs).toISOString();
      let page = yield* projectionSnapshotQuery.listStaleInFlightThreadPage({
        updatedBefore,
        limit: candidateLimit,
        ...(candidateCursor === null ? {} : { after: candidateCursor }),
      });
      // The stored ordering key remains usable if the previous candidate was
      // repaired or deleted. Wrap with at most one extra query at the boundary.
      if (page.threadIds.length === 0 && candidateCursor !== null) {
        candidateCursor = null;
        page = yield* projectionSnapshotQuery.listStaleInFlightThreadPage({
          updatedBefore,
          limit: candidateLimit,
        });
      }
      candidateCursor = page.nextCursor;
      const candidateThreadIds = page.threadIds;
      lastReconcileFoundCandidates = candidateThreadIds.length > 0;
      if (candidateThreadIds.length === 0) return;
      const [bindings, liveSessions, pumpHealth, runtimeJournalLagging] = yield* Effect.all(
        [
          // The planner reads bindings only for candidate threads. Point reads
          // keep a tick bounded by the candidate page instead of decoding every
          // binding row ever written (stopped rows are never deleted).
          Effect.forEach(candidateThreadIds, (threadId) => directory.getBinding(threadId), {
            concurrency: 1,
          }).pipe(Effect.map((found) => found.flatMap(Option.toArray))),
          providerService.listSessions(),
          providerService.getRuntimeEventPumpHealth?.() ?? Effect.succeed([]),
          runtimeEvents.hasPendingEventsForThreads({
            consumerName: PROVIDER_RUNTIME_INGESTION_CONSUMER,
            threadIds: candidateThreadIds,
          }),
        ],
        { concurrency: 4 },
      );
      // One batched read instead of up to `candidateLimit` point reads
      // contending on the single SQLite handle every reconciliation tick.
      const threads = yield* projectionSnapshotQuery.getThreadShellsByIds(candidateThreadIds, {
        includeLatestMessageActivity: true,
      });
      const threadById = new Map(threads.map((thread) => [thread.id, thread]));
      const bindingByThreadId = new Map(bindings.map((binding) => [binding.threadId, binding]));
      const plans = planProviderRuntimeReconciliation({
        threads,
        bindings,
        liveSessions,
        pumpHealth,
        runtimeJournalLagging,
        nowMs,
        staleAfterMs,
        maxStalledStartAgeMs,
      });
      if (plans.length === 0) return;

      const now = new Date().toISOString();
      yield* Effect.logWarning("provider.runtime_reconciliation.started", {
        planCount: plans.length,
        threadIds: plans.map((plan) => plan.threadId),
      });
      yield* Effect.forEach(
        plans,
        (plan) => {
          const thread = threadById.get(plan.threadId);
          if (!thread) return Effect.void;
          return applyPlan({
            plan,
            thread,
            binding: bindingByThreadId.get(plan.threadId),
            now,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("provider.runtime_reconciliation.plan_failed", {
                threadId: plan.threadId,
                provider: plan.provider,
                action: plan.action,
                cause: Cause.pretty(cause),
              }),
            ),
          );
        },
        { concurrency: 1, discard: true },
      );
      yield* orchestrationReactor.reconcileSettledOpenTurns;
    }).pipe(reconciliationLock.withPermits(1));

    const reconcileSafely = reconcileNow.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("provider.runtime_reconciliation.failed", {
              cause: Cause.pretty(cause),
            }),
      ),
    );

    const start = () => {
      if (options?.intervalMs !== undefined) {
        return Effect.forkScoped(
          reconcileSafely.pipe(Effect.repeat(Schedule.spaced(Duration.millis(intervalMs)))),
        ).pipe(Effect.asVoid);
      }
      return Effect.forkScoped(
        Effect.gen(function* () {
          const wake = yield* Queue.sliding<void>(1);
          const domainEventSubscription = orchestrationEngine.subscribeDomainEvents;
          if (domainEventSubscription) {
            const domainEvents = yield* domainEventSubscription;
            yield* domainEvents.pipe(
              Stream.filter(
                (event) =>
                  event.type === "thread.turn-start-requested" ||
                  event.type === "thread.session-set" ||
                  event.type === "thread.turn-interrupt-requested",
              ),
              Stream.runForEach(() => Effect.sync(() => Queue.offerUnsafe(wake, undefined))),
              Effect.forkScoped,
            );
          }
          let idleStreak = 0;
          while (true) {
            yield* reconcileSafely;
            const liveSessions = yield* providerService
              .listSessions()
              .pipe(Effect.catch(() => Effect.succeed([])));
            const hasActivity = lastReconcileFoundCandidates || liveSessions.length > 0;
            idleStreak = hasActivity
              ? 0
              : Math.min(idleStreak + 1, IDLE_RECONCILIATION_STREAK_THRESHOLD);
            const delayMs =
              idleStreak >= IDLE_RECONCILIATION_STREAK_THRESHOLD
                ? Math.max(intervalMs, IDLE_RECONCILIATION_INTERVAL_MS)
                : intervalMs;
            const woke = yield* Effect.sleep(Duration.millis(delayMs)).pipe(
              Effect.as(false),
              Effect.raceFirst(Queue.take(wake).pipe(Effect.as(true))),
            );
            if (woke) {
              idleStreak = 0;
            }
          }
        }),
      ).pipe(Effect.asVoid);
    };

    return { reconcileNow, start } satisfies ProviderRuntimeReconcilerShape;
  });

export const makeProviderRuntimeReconcilerLive = (options?: ProviderRuntimeReconcilerLiveOptions) =>
  Layer.effect(ProviderRuntimeReconciler, make(options));

export const ProviderRuntimeReconcilerLive = makeProviderRuntimeReconcilerLive();
