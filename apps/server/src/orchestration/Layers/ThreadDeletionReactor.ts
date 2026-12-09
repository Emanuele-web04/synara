import { resolveManagedWorktreeMergeCleanup } from "../../managedWorktreeMergeCleanup";
import { ThreadId, type OrchestrationEvent } from "@synara/contracts";
import { makeDrainableWorker, startDrainableWorkerProducers } from "@synara/shared/DrainableWorker";
import { terminalScopeIdsForThread } from "@synara/shared/terminalThreads";
import { Cause, Deferred, Effect, Layer, Option, Ref, Stream } from "effect";

import { ServerConfig } from "../../config";
import { DeviceService } from "../../device/Services/DeviceService";
import { GitCore } from "../../git/Services/GitCore";
import {
  pruneProjectedArchivedManagedWorktrees,
  reclaimDeletedManagedWorktree,
} from "../../managedWorktrees";
import { ProfileStatsArchive } from "../../profileStatsArchive";
import { ProviderService } from "../../provider/Services/ProviderService";
import { TerminalManager, type TerminalManagerShape } from "../../terminal/Services/Manager";
import { THREAD_RETENTION_COMMAND_ID_PREFIX } from "../../threadRetention";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery";
import {
  ThreadDeletionReactor,
  type ThreadDeletionReactorShape,
} from "../Services/ThreadDeletionReactor";

type ThreadDeletedEvent = Extract<OrchestrationEvent, { type: "thread.deleted" }>;
type ThreadArchivedEvent = Extract<OrchestrationEvent, { type: "thread.archived" }>;
type ThreadLifecycleCleanupEvent = ThreadDeletedEvent | ThreadArchivedEvent;
type ThreadLifecycleCleanupWork =
  | ThreadLifecycleCleanupEvent
  | {
      readonly type: "recover-soft-deleted-thread";
      readonly threadId: ThreadId;
      readonly completed: Deferred.Deferred<boolean>;
    };

// Deleted rows and their delete events remain the retry record until hard purge.
const DELETED_THREAD_RECOVERY_INTERVAL_MS = 60 * 1000;
const THREAD_LIFECYCLE_REACTOR_CAPACITY = 64;
const PURGE_FENCE_RETRY_ATTEMPTS = 20;
const PURGE_FENCE_RETRY_DELAY_MS = 100;
const ARCHIVE_CLEANUP_RETRY_ATTEMPTS = 5;
const ARCHIVE_CLEANUP_RETRY_DELAY_MS = 100;

const MISSING_PROVIDER_BINDING_DETAIL = "no persisted provider binding exists";

function isThreadLifecycleCleanupEvent(
  event: OrchestrationEvent,
): event is ThreadLifecycleCleanupEvent {
  return event.type === "thread.deleted" || event.type === "thread.archived";
}

export function isThreadCurrentlyArchived(
  thread: { readonly archivedAt?: string | null | undefined } | undefined,
): boolean {
  return thread?.archivedAt !== null && thread?.archivedAt !== undefined;
}

export const cleanupSucceededUnlessInterrupted = <R, E>({
  effect,
  message,
  threadId,
}: {
  readonly effect: Effect.Effect<void, E, R>;
  readonly message: string;
  readonly threadId: ThreadDeletedEvent["payload"]["threadId"];
}): Effect.Effect<boolean, E, R> =>
  effect.pipe(
    Effect.as(true),
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.failCause(cause);
      }
      return Effect.logDebug(message, {
        threadId,
        cause: Cause.pretty(cause),
      }).pipe(Effect.as(false));
    }),
  );

export const detachThreadDevice = (threadId: ThreadId) =>
  Effect.service(DeviceService).pipe(
    Effect.flatMap((service) =>
      Effect.promise(() => service.manager.handleThreadRemoved(threadId)).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logDebug("thread lifecycle cleanup skipped device detach", {
                threadId,
                cause: Cause.pretty(cause),
              }),
        ),
      ),
    ),
  );

export const closeThreadTerminalScopes = (
  terminalManager: Pick<TerminalManagerShape, "close" | "closeSessionsOpenedAtOrBefore">,
  threadId: ThreadId,
  deleteHistory: boolean,
  openedAtOrBefore?: string,
) =>
  Effect.forEach(terminalScopeIdsForThread(threadId), (scopeId) =>
    cleanupSucceededUnlessInterrupted({
      effect:
        openedAtOrBefore === undefined
          ? terminalManager.close({ threadId: ThreadId.makeUnsafe(scopeId), deleteHistory })
          : terminalManager.closeSessionsOpenedAtOrBefore({
              threadId: ThreadId.makeUnsafe(scopeId),
              openedAtOrBefore,
            }),
      message: "thread lifecycle cleanup skipped terminal close",
      threadId: ThreadId.makeUnsafe(scopeId),
    }),
  ).pipe(Effect.map((results) => results.every(Boolean)));

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const profileStatsArchive = yield* ProfileStatsArchive;
  const providerService = yield* ProviderService;
  const terminalManager = yield* TerminalManager;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const serverConfig = yield* ServerConfig;
  const git = yield* GitCore;

  const mergeCleanup = yield* resolveManagedWorktreeMergeCleanup;
  const pruneInFlight = yield* Ref.make(false);
  const pruneManagedWorktreesAfterLifecycle = (context: {
    readonly eventType: ThreadDeletedEvent["type"];
    readonly threadId?: string;
  }) =>
    Effect.gen(function* () {
      const shouldStart = yield* Ref.modify(pruneInFlight, (inFlight) => [!inFlight, true]);
      if (!shouldStart) return;
      yield* pruneProjectedArchivedManagedWorktrees({
        ...(mergeCleanup ? { mergeCleanup } : {}),
        homeDir: serverConfig.homeDir,
        worktreesDir: serverConfig.worktreesDir,
        snapshotQuery: projectionSnapshotQuery,
        git,
      }).pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          Effect.logWarning("thread lifecycle cleanup skipped managed worktree prune", {
            ...context,
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
        Effect.ensuring(Ref.set(pruneInFlight, false)),
        // Deletion cleanup must not block the drainable worker on GitHub lookups.
        Effect.forkDetach,
        Effect.asVoid,
      );
    });

  const pruneDeletedThreadWorktreeBeforePurge = (threadId: string) =>
    reclaimDeletedManagedWorktree({
      ...(mergeCleanup ? { mergeCleanup } : {}),
      homeDir: serverConfig.homeDir,
      worktreesDir: serverConfig.worktreesDir,
      snapshotQuery: projectionSnapshotQuery,
      git,
      onlyDeletedThreadId: threadId,
    }).pipe(
      Effect.map((outcome) => outcome !== "retry"),
      Effect.catch((error) =>
        Effect.logWarning("thread deletion cleanup skipped managed worktree reclaim", {
          threadId,
          error: error instanceof Error ? error.message : String(error),
        }).pipe(Effect.as(false)),
      ),
    );

  const refreshCommandReadModelAfterPurge = (threadId: string) =>
    orchestrationEngine.refreshCommandReadModel().pipe(
      Effect.asVoid,
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        return Effect.logWarning("thread deletion cleanup could not refresh command read model", {
          threadId,
          cause: Cause.pretty(cause),
        });
      }),
    );

  const stopProviderSessionWithoutBinding = (
    threadId: ThreadDeletedEvent["payload"]["threadId"],
    cause: Cause.Cause<unknown>,
  ) =>
    Effect.logDebug("thread deletion cleanup found no provider session to stop", {
      threadId,
      cause: Cause.pretty(cause),
    }).pipe(Effect.as(true));

  const stopProviderSession = Effect.fn(function* (
    threadId: ThreadDeletedEvent["payload"]["threadId"],
  ) {
    return yield* providerService.stopSession({ threadId }).pipe(
      Effect.as(true),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        if (Cause.pretty(cause).includes(MISSING_PROVIDER_BINDING_DETAIL)) {
          return stopProviderSessionWithoutBinding(threadId, cause);
        }
        return Effect.logDebug("thread deletion cleanup skipped provider session stop", {
          threadId,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(false));
      }),
    );
  });

  const closeThreadTerminals = (
    threadId: ThreadDeletedEvent["payload"]["threadId"],
    deleteHistory: boolean,
    openedAtOrBefore?: string,
  ) => closeThreadTerminalScopes(terminalManager, threadId, deleteHistory, openedAtOrBefore);

  const waitForThreadPurgeFence = Effect.fn(function* (
    threadId: ThreadDeletedEvent["payload"]["threadId"],
  ) {
    for (let attempt = 0; attempt < PURGE_FENCE_RETRY_ATTEMPTS; attempt += 1) {
      const fenced = yield* profileStatsArchive.hasThreadPurgeFence({ threadId });
      if (!fenced) return true;
      yield* Effect.sleep(PURGE_FENCE_RETRY_DELAY_MS);
    }
    yield* Effect.logWarning("thread deletion retained unresolved provider delivery evidence", {
      threadId,
    });
    return false;
  });

  // Legacy retention deletes only hid the thread (their rows kept feeding
  // profile stats directly). Explicit deletes snapshot the stat aggregates and
  // then hard-delete the thread's rows so disk space is actually reclaimed.
  const purgeThreadData = (threadId: ThreadId) =>
    waitForThreadPurgeFence(threadId).pipe(
      Effect.flatMap((canPurge) =>
        canPurge ? pruneDeletedThreadWorktreeBeforePurge(threadId) : Effect.succeed(false),
      ),
      Effect.flatMap((canPurge) =>
        canPurge
          ? profileStatsArchive.purgeThreadWithStatsSnapshot({ threadId })
          : Effect.succeed(false),
      ),
      Effect.tap((purged) => (purged ? refreshCommandReadModelAfterPurge(threadId) : Effect.void)),
      Effect.catch((error) =>
        Effect.logWarning("thread deletion cleanup skipped stats archive purge", {
          threadId,
          error: error instanceof Error ? error.message : String(error),
        }).pipe(Effect.as(false)),
      ),
    );

  const cleanupThreadBeforePurge = Effect.fn(function* (
    threadId: ThreadDeletedEvent["payload"]["threadId"],
  ) {
    const providerCleanupSucceeded = yield* stopProviderSession(threadId);
    const terminalCleanupSucceeded = yield* closeThreadTerminals(threadId, true);
    return providerCleanupSucceeded && terminalCleanupSucceeded;
  });

  const cleanupArchivedThread = Effect.fn(function* (event: ThreadArchivedEvent) {
    const threadId = event.payload.threadId;
    for (let attempt = 1; attempt <= ARCHIVE_CLEANUP_RETRY_ATTEMPTS; attempt += 1) {
      // The archive cleanup worker is asynchronous. An undo may already have
      // projected thread.unarchived and opened a replacement terminal while
      // this older event was waiting in the queue. Re-read authoritative state
      // before every close attempt so stale archive work cannot kill it.
      const currentThread = Option.getOrUndefined(
        yield* projectionSnapshotQuery.getThreadShellById(threadId),
      );
      if (!isThreadCurrentlyArchived(currentThread)) {
        yield* Effect.logDebug("thread archive cleanup ignored stale archive event", {
          threadId,
          archivedAt: event.payload.archivedAt,
        });
        return;
      }
      yield* detachThreadDevice(threadId);
      const terminalCleanupSucceeded = yield* closeThreadTerminals(
        threadId,
        false,
        event.payload.archivedAt,
      );
      if (terminalCleanupSucceeded) return;
      if (attempt < ARCHIVE_CLEANUP_RETRY_ATTEMPTS) {
        yield* Effect.sleep(ARCHIVE_CLEANUP_RETRY_DELAY_MS);
      }
    }
    yield* Effect.logWarning("thread archive cleanup exhausted retries", {
      threadId,
      attempts: ARCHIVE_CLEANUP_RETRY_ATTEMPTS,
    });
  });

  const processThreadDeleted = Effect.fn(function* (event: ThreadDeletedEvent) {
    const { threadId } = event.payload;
    yield* detachThreadDevice(threadId);
    const cleanupSucceeded = yield* cleanupThreadBeforePurge(threadId);
    if (!cleanupSucceeded) {
      yield* Effect.logWarning("thread deletion cleanup deferred stats archive purge", {
        threadId,
      });
      return;
    }
    const manualDelete =
      event.commandId !== null && !event.commandId.startsWith(THREAD_RETENTION_COMMAND_ID_PREFIX);
    if (manualDelete && !(yield* purgeThreadData(threadId))) return;
    yield* pruneManagedWorktreesAfterLifecycle({
      eventType: event.type,
      threadId,
    });
  });

  const processLifecycleEvent = (event: ThreadLifecycleCleanupEvent) =>
    event.type === "thread.deleted" ? processThreadDeleted(event) : cleanupArchivedThread(event);

  const processLifecycleEventSafely = (event: ThreadLifecycleCleanupEvent) =>
    processLifecycleEvent(event).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        return Effect.logWarning("thread lifecycle cleanup reactor failed to process event", {
          eventType: event.type,
          threadId: event.payload.threadId,
          cause: Cause.pretty(cause),
        });
      }),
    );

  const recoverSoftDeletedThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (!(yield* profileStatsArchive.isSoftDeletedManualThread(threadId))) return false;
      if (!(yield* cleanupThreadBeforePurge(threadId))) return false;
      // Let a later pass retry fenced rows without the live path's per-thread wait.
      if (yield* profileStatsArchive.hasThreadPurgeFence({ threadId })) return false;
      if (!(yield* pruneDeletedThreadWorktreeBeforePurge(threadId))) return false;
      return yield* profileStatsArchive.purgeThreadWithStatsSnapshot({
        threadId,
        requireManualDelete: true,
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("profile stats archive failed to purge soft-deleted thread", {
          threadId,
          error: error instanceof Error ? error.message : String(error),
        }).pipe(Effect.as(false)),
      ),
    );

  const worker = yield* makeDrainableWorker(
    (work: ThreadLifecycleCleanupWork) =>
      work.type === "recover-soft-deleted-thread"
        ? recoverSoftDeletedThread(work.threadId).pipe(
            Effect.tap((purged) => Deferred.succeed(work.completed, purged)),
            Effect.ensuring(Deferred.succeed(work.completed, false)),
            Effect.asVoid,
          )
        : processLifecycleEventSafely(work),
    {
      capacity: THREAD_LIFECYCLE_REACTOR_CAPACITY,
    },
  );

  const start: ThreadDeletionReactorShape["start"] = Effect.fn(() =>
    startDrainableWorkerProducers(
      worker,
      Effect.gen(function* () {
        yield* Effect.forkScoped(
          Stream.runForEach(orchestrationEngine.streamDomainEvents, (event) => {
            if (!isThreadLifecycleCleanupEvent(event)) {
              return Effect.void;
            }
            return worker.enqueue(event);
          }),
        );
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            while (true) {
              yield* Effect.sleep(DELETED_THREAD_RECOVERY_INTERVAL_MS);
              const candidates = yield* profileStatsArchive.listSoftDeletedManualThreadIds().pipe(
                Effect.catch((error) =>
                  Effect.logWarning("purge sweep for deleted threads failed", {
                    error: error instanceof Error ? error.message : String(error),
                  }).pipe(Effect.as([])),
                ),
              );
              let purgedAny = false;
              for (const id of candidates) {
                const completed = yield* Deferred.make<boolean>();
                const queued = yield* worker.enqueue({
                  type: "recover-soft-deleted-thread",
                  threadId: ThreadId.makeUnsafe(id),
                  completed,
                });
                if (!queued) return;
                if (yield* Deferred.await(completed)) purgedAny = true;
              }
              if (purgedAny) yield* refreshCommandReadModelAfterPurge("deleted-thread-sweep");
            }
          }),
        );
      }),
    ),
  );

  return {
    start,
    drain: worker.drain,
  } satisfies ThreadDeletionReactorShape;
});

export const ThreadDeletionReactorLive = Layer.effect(ThreadDeletionReactor, make);
