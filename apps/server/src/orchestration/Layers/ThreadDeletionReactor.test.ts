import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, EventId, ThreadId, type OrchestrationEvent } from "@synara/contracts";
import { it as effectIt } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Layer, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { describe, expect, it, vi } from "vitest";

import { CheckpointStore } from "../../checkpointing/Services/CheckpointStore";
import { ServerConfig, type ServerConfigShape } from "../../config";
import { DeviceService, type DeviceServiceShape } from "../../device/Services/DeviceService";
import { GitCore, type GitCoreShape } from "../../git/Services/GitCore";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite";
import { PROVIDER_COMMAND_REACTOR_CONSUMER } from "../../persistence/Services/OrchestrationEventDeliveries";
import { ProfileStatsArchive, ProfileStatsArchiveLive } from "../../profileStatsArchive";
import {
  ProviderService,
  type ProviderServiceShape,
} from "../../provider/Services/ProviderService";
import {
  TerminalError,
  TerminalManager,
  type TerminalManagerShape,
} from "../../terminal/Services/Manager";
import { withWorktreeLifecycle, withWorktreeRemoval } from "../../worktreeLifecycle";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../Services/ProjectionSnapshotQuery";
import { ThreadDeletionReactor } from "../Services/ThreadDeletionReactor";
import {
  cleanupSucceededUnlessInterrupted,
  closeThreadTerminalScopes,
  isThreadCurrentlyArchived,
  ThreadDeletionReactorLive,
} from "./ThreadDeletionReactor";

const worktreeSweep = vi.hoisted(() => ({ reclaim: vi.fn(), prune: vi.fn() }));
vi.mock("../../managedWorktrees", () => ({
  reclaimDeletedManagedWorktree: worktreeSweep.reclaim,
  pruneProjectedArchivedManagedWorktrees: worktreeSweep.prune,
}));

describe("terminal scope cleanup", () => {
  it("closes dock terminals even when the host terminal close fails", async () => {
    const close = vi.fn(() => Effect.void as Effect.Effect<void, TerminalError>);
    close.mockReturnValueOnce(Effect.fail(new TerminalError({ message: "host close failed" })));
    const result = await Effect.runPromise(
      closeThreadTerminalScopes(
        { close, closeSessionsOpenedAtOrBefore: () => Effect.void },
        ThreadId.makeUnsafe("host"),
        true,
      ),
    );
    expect(result).toBe(false);
    expect(close.mock.calls).toEqual([
      [{ threadId: "host", deleteHistory: true }],
      [{ threadId: "dock-terminal:host", deleteHistory: true }],
    ]);
  });

  it("preserves the archive generation fence for both terminal scopes", async () => {
    const close = vi.fn(() => Effect.void);
    const closeSessionsOpenedAtOrBefore = vi.fn(() => Effect.void);
    const archivedAt = "2026-09-09T12:00:00.000Z";
    const result = await Effect.runPromise(
      closeThreadTerminalScopes(
        { close, closeSessionsOpenedAtOrBefore },
        ThreadId.makeUnsafe("host"),
        false,
        archivedAt,
      ),
    );
    expect(result).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(closeSessionsOpenedAtOrBefore.mock.calls).toEqual([
      [{ threadId: "host", openedAtOrBefore: archivedAt }],
      [{ threadId: "dock-terminal:host", openedAtOrBefore: archivedAt }],
    ]);
  });
});

describe("isThreadCurrentlyArchived", () => {
  it("rejects stale archive cleanup after an undo has cleared archivedAt", () => {
    expect(isThreadCurrentlyArchived({ archivedAt: null })).toBe(false);
    expect(isThreadCurrentlyArchived(undefined)).toBe(false);
    expect(isThreadCurrentlyArchived({ archivedAt: "2026-07-23T20:00:00.000Z" })).toBe(true);
  });
});

describe("cleanupSucceededUnlessInterrupted", () => {
  const threadId = ThreadId.makeUnsafe("thread-deletion-reactor-test");

  it("preserves interrupt causes", async () => {
    const exit = await Effect.runPromiseExit(
      cleanupSucceededUnlessInterrupted({
        effect: Effect.interrupt,
        message: "thread deletion cleanup skipped provider session stop",
        threadId,
      }),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }
  });
});

const makeDeletedWorktreeFixture = Effect.fn(function* (
  worktreeOutcome: "removed" | "keep" = "removed",
  hooks?: {
    readonly stopSession?: (threadId: ThreadId) => Effect.Effect<void>;
    readonly archiveTerminal?: () => Effect.Effect<void>;
  },
) {
  const homeDir = "/synara-thread-deletion-worktree-test";
  const baseDir = `${homeDir}/.synara-beta`;
  const worktreesDir = `${baseDir}/worktrees`;
  const deletedAt = "2026-08-01T12:00:00.000Z";
  const events = yield* Queue.unbounded<OrchestrationEvent>();
  const eventPulled = yield* Deferred.make<void>();
  const attempts = yield* Queue.unbounded<"removed" | "keep" | "retry">();
  const cleanupStarted = yield* Deferred.make<void>();
  const unusedCheckpointOperation = () =>
    Effect.die("Unexpected checkpoint operation in deletion fixture");
  const persistence = yield* Layer.build(
    ProfileStatsArchiveLive.pipe(
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provide(
        Layer.succeed(CheckpointStore, {
          isGitRepository: () => Effect.succeed(false),
          captureCheckpoint: unusedCheckpointOperation,
          copyCheckpointRef: unusedCheckpointOperation,
          hasCheckpointRef: unusedCheckpointOperation,
          restoreCheckpoint: unusedCheckpointOperation,
          diffCheckpoints: unusedCheckpointOperation,
          reverseCheckpointDiff: unusedCheckpointOperation,
          deleteCheckpointRefs: () => Effect.void,
        }),
      ),
      Layer.provide(NodeServices.layer),
    ),
  );
  const sql = yield* Effect.service(SqlClient.SqlClient).pipe(Effect.provide(persistence));
  const archive = yield* Effect.service(ProfileStatsArchive).pipe(Effect.provide(persistence));
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    )
    VALUES ('worktree-retry-project', 'Fixture project', ${homeDir}, '{}', ${deletedAt}, ${deletedAt})
  `;
  const addDeletedThread = Effect.fn(function* (id: string) {
    const threadId = ThreadId.makeUnsafe(id);
    const eventId = EventId.makeUnsafe(`${id}-event`);
    const commandId = CommandId.makeUnsafe(`manual-delete:${id}`);
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        env_mode, worktree_path, created_at, updated_at, deleted_at
      ) VALUES (
        ${threadId}, 'worktree-retry-project', 'Deleted worktree',
        '{"provider":"codex","model":"gpt-5.4"}', 'full-access', 'default', 'worktree',
        ${`${worktreesDir}/${id}`}, ${deletedAt}, ${deletedAt}, ${deletedAt}
      )
    `;
    const payload = { threadId, deletedAt };
    const [event] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, command_id, actor_kind, payload_json, metadata_json
      ) VALUES (
        ${eventId}, 'thread', ${threadId}, 1, 'thread.deleted', ${deletedAt},
        ${commandId}, 'user', ${JSON.stringify(payload)}, '{}'
      ) RETURNING sequence
    `;
    return {
      type: "thread.deleted",
      aggregateKind: "thread",
      aggregateId: threadId,
      sequence: event!.sequence,
      eventId,
      commandId,
      occurredAt: deletedAt,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload,
    } satisfies OrchestrationEvent;
  });
  const domainEvent = yield* addDeletedThread("deleted-managed-worktree");
  const acknowledgeProvider = sql`
    UPDATE orchestration_consumer_state
    SET last_acked_sequence = (SELECT MAX(sequence) FROM orchestration_events), updated_at = ${deletedAt}
    WHERE consumer_name = ${PROVIDER_COMMAND_REACTOR_CONSUMER}
  `;
  const readIntent = sql<{ readonly owners: number; readonly deletions: number }>`
    SELECT
      (SELECT COUNT(*) FROM projection_threads WHERE thread_id = ${domainEvent.payload.threadId}) AS owners,
      (SELECT COUNT(*) FROM orchestration_events WHERE event_id = ${domainEvent.eventId}) AS deletions
  `.pipe(Effect.map((rows) => rows[0]));
  const restoreThread = (threadId: string) => sql`
    UPDATE projection_threads SET deleted_at = NULL WHERE thread_id = ${threadId}
  `;
  const readDeletedAt = (threadId: string) =>
    sql<{ readonly deletedAt: string | null }>`
    SELECT deleted_at AS deletedAt FROM projection_threads WHERE thread_id = ${threadId}
  `.pipe(Effect.map((rows) => rows[0]?.deletedAt));

  worktreeSweep.reclaim.mockImplementation(() =>
    withWorktreeRemoval(homeDir, Effect.succeed(worktreeOutcome)).pipe(
      Effect.map(Option.getOrElse(() => "retry" as const)),
      Effect.tap((outcome) => Queue.offer(attempts, outcome)),
    ),
  );
  worktreeSweep.prune.mockImplementation(
    ({ onlyDeletedThreadId }: { readonly onlyDeletedThreadId?: string }) =>
      onlyDeletedThreadId ? worktreeSweep.reclaim().pipe(Effect.as([])) : Effect.succeed([]),
  );

  const reactor = ThreadDeletionReactorLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(OrchestrationEngineService, {
          streamDomainEvents: Stream.fromQueue(events).pipe(
            Stream.tap(() => Deferred.succeed(eventPulled, undefined)),
          ),
          refreshCommandReadModel: () => Effect.void,
        } as unknown as OrchestrationEngineShape),
        Layer.succeed(ProfileStatsArchive, archive),
        Layer.succeed(ProviderService, {
          stopSession: ({ threadId }: { readonly threadId: ThreadId }) =>
            Deferred.succeed(cleanupStarted, undefined).pipe(
              Effect.andThen(hooks?.stopSession?.(threadId) ?? Effect.void),
            ),
        } as unknown as ProviderServiceShape),
        Layer.succeed(TerminalManager, {
          close: () => Effect.void,
          closeSessionsOpenedAtOrBefore: hooks?.archiveTerminal ?? (() => Effect.void),
        } as unknown as TerminalManagerShape),
        Layer.succeed(ProjectionSnapshotQuery, {
          getThreadShellById: () => Effect.succeed(Option.some({ archivedAt: deletedAt })),
        } as unknown as ProjectionSnapshotQueryShape),
        Layer.succeed(ServerConfig, {
          homeDir,
          baseDir,
          worktreesDir,
        } as ServerConfigShape),
        Layer.succeed(GitCore, {} as GitCoreShape),
        Layer.succeed(DeviceService, {
          supported: false,
          manager: { handleThreadRemoved: async () => {} },
        } as unknown as DeviceServiceShape),
      ),
    ),
  );
  return {
    acknowledgeProvider,
    addDeletedThread,
    attempts,
    baseDir,
    cleanupStarted,
    domainEvent,
    eventPulled,
    events,
    homeDir,
    reactor,
    readDeletedAt,
    readIntent,
    restoreThread,
    worktreesDir,
  };
});

effectIt.effect("uses the configured Synara data directory for both deletion cleanup paths", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = yield* makeDeletedWorktreeFixture();
      worktreeSweep.reclaim.mockClear();
      worktreeSweep.prune.mockClear();
      yield* fixture.acknowledgeProvider;
      yield* Effect.gen(function* () {
        const reactor = yield* ThreadDeletionReactor;
        yield* reactor.start();
        yield* Queue.offer(fixture.events, fixture.domainEvent);
        yield* Queue.take(fixture.attempts);
        yield* reactor.drain;

        const directories = { baseDir: fixture.baseDir, worktreesDir: fixture.worktreesDir };
        expect(worktreeSweep.reclaim).toHaveBeenCalledWith(
          expect.objectContaining({
            ...directories,
            onlyDeletedThreadId: fixture.domainEvent.payload.threadId,
          }),
        );
        expect(worktreeSweep.prune).toHaveBeenCalledWith(expect.objectContaining(directories));
      }).pipe(Effect.provide(fixture.reactor));
    }),
  ),
);

effectIt.effect("retains a contended worktree deletion across reactor restart until recovery", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = yield* makeDeletedWorktreeFixture();
      yield* fixture.acknowledgeProvider;
      const release = yield* Deferred.make<void>();
      const held = yield* Deferred.make<void>();
      yield* withWorktreeLifecycle(
        fixture.homeDir,
        Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(held);

      yield* Effect.gen(function* () {
        const reactor = yield* ThreadDeletionReactor;
        yield* reactor.start();
        yield* Queue.offer(fixture.events, fixture.domainEvent);
        expect(yield* Queue.take(fixture.attempts)).toBe("retry");
        yield* reactor.drain;
        expect(yield* fixture.readIntent).toEqual({ owners: 1, deletions: 1 });
      }).pipe(Effect.provide(fixture.reactor), Effect.scoped);

      yield* Effect.gen(function* () {
        const reactor = yield* ThreadDeletionReactor;
        yield* reactor.start();
        yield* TestClock.adjust("1 minute");
        expect(yield* Queue.take(fixture.attempts)).toBe("retry");
        yield* reactor.drain;
        expect(yield* fixture.readIntent).toEqual({ owners: 1, deletions: 1 });
        yield* Deferred.succeed(release, undefined);
        yield* TestClock.adjust("1 minute");
        expect(yield* Queue.take(fixture.attempts)).toBe("removed");
        yield* reactor.drain;
        expect(yield* fixture.readIntent).toEqual({ owners: 0, deletions: 0 });
      }).pipe(Effect.provide(fixture.reactor), Effect.scoped);
    }),
  ),
);

effectIt.effect("interleaves archive cleanup and skips restored candidates during recovery", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const releaseFirst = yield* Deferred.make<void>();
      const order = yield* Queue.unbounded<string>();
      const record = (label: string) => Queue.offer(order, label).pipe(Effect.asVoid);
      const first = "deleted-managed-worktree";
      const restored = "intervening-restored";
      const second = "later-recovery";
      const fixture = yield* makeDeletedWorktreeFixture("keep", {
        stopSession: (threadId) =>
          record(threadId).pipe(
            Effect.andThen(threadId === first ? Deferred.await(releaseFirst) : Effect.void),
          ),
        archiveTerminal: () => record("archive-terminal"),
      });
      yield* fixture.addDeletedThread(restored);
      const secondDelete = yield* fixture.addDeletedThread(second);
      yield* fixture.acknowledgeProvider;

      yield* Effect.gen(function* () {
        const reactor = yield* ThreadDeletionReactor;
        yield* reactor.start();
        yield* TestClock.adjust("1 minute");
        yield* Effect.gen(function* () {
          expect(yield* Queue.take(order)).toBe(first);
          yield* fixture.restoreThread(restored);
          const archived = ThreadId.makeUnsafe("recently-archived");
          yield* Queue.offer(fixture.events, {
            ...secondDelete,
            type: "thread.archived",
            eventId: EventId.makeUnsafe("recently-archived-event"),
            sequence: secondDelete.sequence + 1,
            aggregateId: archived,
            payload: { threadId: archived, archivedAt: secondDelete.occurredAt },
          });
          yield* Deferred.await(fixture.eventPulled);
        }).pipe(Effect.ensuring(Deferred.succeed(releaseFirst, undefined)));
        expect(yield* Queue.take(order)).toBe("archive-terminal");
        expect(yield* Queue.take(order)).toBe("archive-terminal");
        expect(yield* Queue.take(order)).toBe(second);
        yield* reactor.drain;
        expect(yield* fixture.readIntent).toEqual({ owners: 0, deletions: 0 });
        expect(yield* fixture.readDeletedAt(restored)).toBeNull();
      }).pipe(Effect.provide(fixture.reactor));
    }),
  ),
);

effectIt.effect("waits for the provider to acknowledge deletion before reclaiming a worktree", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = yield* makeDeletedWorktreeFixture("keep");
      yield* Effect.gen(function* () {
        const reactor = yield* ThreadDeletionReactor;
        yield* reactor.start();
        yield* Queue.offer(fixture.events, fixture.domainEvent);
        yield* Deferred.await(fixture.cleanupStarted);
        yield* TestClock.adjust("3 seconds");
        yield* reactor.drain;
        expect(yield* Queue.size(fixture.attempts)).toBe(0);
        expect(yield* fixture.readIntent).toEqual({ owners: 1, deletions: 1 });

        yield* TestClock.adjust("1 minute");
        yield* reactor.drain;
        expect(yield* Queue.size(fixture.attempts)).toBe(0);
        expect(yield* fixture.readIntent).toEqual({ owners: 1, deletions: 1 });

        yield* fixture.acknowledgeProvider;
        yield* TestClock.adjust("1 minute");
        expect(yield* Queue.take(fixture.attempts)).toBe("keep");
        yield* reactor.drain;
        expect(yield* fixture.readIntent).toEqual({ owners: 0, deletions: 0 });
      }).pipe(Effect.provide(fixture.reactor));
    }),
  ),
);
