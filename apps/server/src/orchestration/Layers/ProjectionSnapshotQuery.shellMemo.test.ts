import { OrchestrationShellSnapshot, ServerSettingsError } from "@synara/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  OrchestrationProjectionSnapshotQueryLive,
  REQUIRED_SNAPSHOT_PROJECTORS,
  SHELL_SNAPSHOT_REVISION_SQL,
  SHELL_SNAPSHOT_REVISION_TRIGGERS,
  SHELL_SNAPSHOT_SESSION_CURSOR_COLUMNS,
  SHELL_SNAPSHOT_SESSION_REVISION_COLUMNS,
} from "./ProjectionSnapshotQuery.ts";

const now = "2026-11-13T10:00:00.000Z";
const later = "2026-11-13T11:00:00.000Z";

const encodeShell = Schema.encodeSync(OrchestrationShellSnapshot);

const lastKnownPrJson = (title: string) =>
  JSON.stringify({
    number: 1,
    title,
    url: "https://github.com/example/repo/pull/1",
    baseBranch: "main",
    headBranch: "synara/topic",
    state: "open",
  });
const bytesOf = (snapshot: OrchestrationShellSnapshot) => JSON.stringify(encodeShell(snapshot));

const invalidateShellSnapshotMemo = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  assert.isDefined(query.invalidateShellSnapshotMemo);
  yield* query.invalidateShellSnapshotMemo!();
});

const clearShell = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM projection_thread_messages`;
  yield* sql`DELETE FROM projection_thread_sessions`;
  yield* sql`DELETE FROM projection_turns`;
  yield* sql`DELETE FROM project_import_origins`;
  yield* sql`DELETE FROM projection_threads`;
  yield* sql`DELETE FROM projection_projects`;
  yield* sql`DELETE FROM projection_spaces`;
  yield* sql`DELETE FROM projection_state`;
  yield* sql`DELETE FROM orchestration_events`;
  // The layer, and so the memo, is shared by every test in this file.
  yield* invalidateShellSnapshotMemo;
});

const setProjectionFence = (sequence: number, updatedAt = now) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM projection_state`;
    for (const projector of REQUIRED_SNAPSHOT_PROJECTORS) {
      yield* sql`INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
        VALUES (${projector}, ${sequence}, ${updatedAt})`;
    }
  });

const seedThread = (threadId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES ('memo-project', 'Memo', '/tmp/memo-project', '[]', ${now}, ${now})
      ON CONFLICT (project_id) DO NOTHING`;
    yield* sql`INSERT INTO projection_threads
      (thread_id, project_id, title, model_selection_json, created_at, updated_at)
      VALUES (${threadId}, 'memo-project', ${`Thread ${threadId}`},
        '{"provider":"codex","model":"gpt-5"}', ${now}, ${now})`;
  });

it.layer(
  OrchestrationProjectionSnapshotQueryLive.pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(ServerSettingsService.layerTest()),
  ),
)("ProjectionSnapshotQuery shell snapshot memo", (it) => {
  it.effect("serves an unchanged shell snapshot without rebuilding it", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      yield* clearShell;
      yield* seedThread("memo-stable");
      yield* setProjectionFence(4);

      const first = yield* query.getShellSnapshot();
      const second = yield* query.getShellSnapshot();
      assert.strictEqual(second, first);
      assert.strictEqual(bytesOf(second), bytesOf(first));
      assert.equal(snapshotSequenceOf(first), 4);
    }),
  );

  it.effect("rebuilds after a projection cursor advance", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      yield* clearShell;
      yield* seedThread("memo-cursor");
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      assert.equal(before.threads.length, 1);

      yield* seedThread("memo-cursor-2");
      yield* setProjectionFence(5);
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.equal(after.threads.length, 2);
      assert.equal(snapshotSequenceOf(after), 5);

      // A cursor that moves without touching this snapshot's rows still invalidates:
      // the retained payload's `updatedAt` folds the cursor rows in.
      yield* setProjectionFence(5, later);
      const revalidated = yield* query.getShellSnapshot();
      assert.notStrictEqual(revalidated, after);
      assert.equal(revalidated.updatedAt, later);
      assert.equal((yield* query.getShellSnapshot()).updatedAt, later);
    }),
  );

  it.effect("rebuilds after a session activity clamp written outside the projection fence", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-activity");
      yield* sql`INSERT INTO projection_thread_sessions
        (thread_id, status, provider_name, runtime_mode, last_activity_at, updated_at)
        VALUES ('memo-activity', 'running', 'codex', 'full-access', ${now}, ${now})`;
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      assert.equal(before.threads[0]?.session?.lastActivityAt, now);

      yield* sql`UPDATE projection_thread_sessions
        SET last_activity_at = ${later}
        WHERE thread_id = 'memo-activity'`;
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.equal(after.threads[0]?.session?.lastActivityAt, later);
    }),
  );

  it.effect("rebuilds when a session clamp lands behind the newest activity", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-activity-leader");
      yield* seedThread("memo-activity-quiet");
      yield* sql`INSERT INTO projection_thread_sessions
        (thread_id, status, provider_name, runtime_mode, last_activity_at, updated_at)
        VALUES ('memo-activity-leader', 'running', 'codex', 'full-access', ${later}, ${later}),
          ('memo-activity-quiet', 'idle', 'codex', 'full-access', ${now}, ${now})`;
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      assert.equal(before.threads[1]?.session?.lastActivityAt, now);

      // A replayed journal row carries its original timestamp, so the clamp can land
      // behind another thread's activity: the global maximum does not move.
      const between = "2026-11-13T10:30:00.000Z";
      yield* sql`UPDATE projection_thread_sessions
        SET last_activity_at = MAX(COALESCE(last_activity_at, ${between}), ${between})
        WHERE thread_id = 'memo-activity-quiet'`;
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.equal(after.threads[1]?.session?.lastActivityAt, between);
      assert.equal(after.threads[0]?.session?.lastActivityAt, later);
    }),
  );

  it.effect("rebuilds when the sessions projector writes a column outside the pair", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-session-field");
      yield* sql`INSERT INTO projection_thread_sessions
        (thread_id, status, provider_name, runtime_mode, last_activity_at, last_error, updated_at)
        VALUES ('memo-session-field', 'running', 'codex', 'full-access', ${now}, NULL, ${now})`;
      yield* setProjectionFence(4);
      const advanceSessionsCursor = (sequence: number) =>
        sql`INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
          VALUES ('projection.thread-sessions', ${sequence}, ${now})
          ON CONFLICT (projector) DO UPDATE SET last_applied_sequence = excluded.last_applied_sequence`;

      const first = yield* query.getShellSnapshot();
      assert.isNull(first.threads[0]?.session?.lastError ?? null);

      // Every column outside the activity pair is written only by the sessions
      // projector, in the transaction that moves its cursor.
      yield* sql`UPDATE projection_thread_sessions SET last_error = ''
        WHERE thread_id = 'memo-session-field'`;
      yield* advanceSessionsCursor(5);
      const invalid = yield* query.getShellSnapshot().pipe(Effect.flip);
      assert.equal(invalid._tag, "PersistenceDecodeError");

      yield* sql`UPDATE projection_thread_sessions SET last_error = 'provider crashed'
        WHERE thread_id = 'memo-session-field'`;
      yield* advanceSessionsCursor(6);
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, first);
      assert.equal(after.threads[0]?.session?.lastError, "provider crashed");
    }),
  );

  it.effect("rebuilds when a projected PR link retitle moves the threads cursor", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-retitle");
      yield* sql`UPDATE projection_threads SET last_known_pr_json = ${lastKnownPrJson("Add temp files")}
        WHERE thread_id = 'memo-retitle'`;
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      assert.equal(before.threads[0]?.lastKnownPr?.title, "Add temp files");

      // The link columns are written at runtime only by the threads projector, in
      // the transaction that moves its cursor (their backfill is a migration).
      yield* sql`UPDATE projection_threads SET last_known_pr_json = ${lastKnownPrJson("Add temp filez")}
        WHERE thread_id = 'memo-retitle'`;
      yield* sql`INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
        VALUES ('projection.threads', 5, ${now})`;
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.equal(after.threads[0]?.lastKnownPr?.title, "Add temp filez");
    }),
  );

  it.effect("keeps the entry across tool marks and provider ids the shell never reads", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-tools");
      yield* sql`INSERT INTO projection_thread_sessions
        (thread_id, status, provider_name, runtime_mode, last_activity_at, updated_at)
        VALUES ('memo-tools', 'running', 'codex', 'full-access', ${now}, ${now})`;
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      yield* sql`INSERT INTO projection_thread_active_tools
        (thread_id, item_id, turn_id, started_at, started_event_id)
        VALUES ('memo-tools', 'tool-1', NULL, ${later}, 'event-1')`;
      yield* sql`UPDATE projection_thread_sessions
        SET provider_session_id = 'provider-session', provider_thread_id = 'provider-thread'
        WHERE thread_id = 'memo-tools'`;
      assert.strictEqual(yield* query.getShellSnapshot(), before);
      yield* sql`DELETE FROM projection_thread_active_tools`;
    }),
  );

  it.effect("rebuilds when project import provenance completes", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-import");
      yield* sql`INSERT INTO project_import_origins
        (source_key, provider, source_home, external_id, project_id, thread_id, status, created_at)
        VALUES ('memo-import', 'codex', '/tmp/codex', 'memo-import', 'memo-project',
          'memo-import', 'pending', ${now})`;
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      assert.isFalse(before.threads[0]?.isProjectImport ?? false);

      yield* sql`UPDATE project_import_origins SET status = 'completed'
        WHERE thread_id = 'memo-import'`;
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.isTrue(after.threads[0]?.isProjectImport ?? false);
    }),
  );

  it.effect("rebuilds when import provenance changes threads without changing count", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-import-old");
      yield* seedThread("memo-import-new");
      yield* sql`INSERT INTO project_import_origins
        (source_key, provider, source_home, external_id, project_id, thread_id, status, created_at)
        VALUES ('memo-import-old', 'codex', '/tmp/codex', 'memo-import-old', 'memo-project',
          'memo-import-old', 'completed', ${now}),
          ('memo-import-new', 'codex', '/tmp/codex', 'memo-import-new', 'memo-project',
          'memo-import-new', 'pending', ${now})`;
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      assert.deepEqual(
        before.threads.filter((thread) => thread.isProjectImport).map((thread) => thread.id),
        ["memo-import-old"],
      );

      yield* sql`UPDATE project_import_origins
        SET status = CASE WHEN thread_id = 'memo-import-new' THEN 'completed' ELSE 'pending' END`;

      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.deepEqual(
        after.threads.filter((thread) => thread.isProjectImport).map((thread) => thread.id),
        ["memo-import-new"],
      );
    }),
  );

  it.effect("rebuilds when the settings revision the decode depends on changes", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const settings = yield* ServerSettingsService;
      yield* clearShell;
      yield* seedThread("memo-settings");
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      yield* settings.updateSettings({});
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.deepEqual(
        after.threads.map((thread) => thread.modelSelection),
        before.threads.map((thread) => thread.modelSelection),
      );
    }),
  );

  it.effect("rebuilds after an invalidation when rows change behind unchanged cursors", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-replay");
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      assert.equal(before.threads[0]?.title, "Thread memo-replay");

      // Projection repair replays the journal over existing rows and lands every
      // cursor where it was: the revision cannot see this, so repair invalidates.
      yield* sql`UPDATE projection_threads SET title = 'Replayed title'
        WHERE thread_id = 'memo-replay'`;
      assert.strictEqual(yield* query.getShellSnapshot(), before);

      yield* invalidateShellSnapshotMemo;
      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.equal(after.threads[0]?.title, "Replayed title");
      assert.strictEqual(yield* query.getShellSnapshot(), after);
    }),
  );

  it.effect("never retains a snapshot read inside a transaction that rolls back", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-rollback");
      yield* setProjectionFence(4);
      yield* query.getShellSnapshot();

      const rolledBack = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* setProjectionFence(5);
            yield* sql`UPDATE projection_threads SET title = 'Rolled back'
              WHERE thread_id = 'memo-rollback'`;
            const inside = yield* query.getShellSnapshot();
            assert.equal(inside.threads[0]?.title, "Rolled back");
            return yield* Effect.fail("rollback" as const);
          }),
        )
        .pipe(Effect.flip);
      assert.equal(rolledBack, "rollback");

      // The next event reuses the rolled-back cursor value with different rows.
      yield* setProjectionFence(5);
      yield* sql`UPDATE projection_threads SET title = 'Committed'
        WHERE thread_id = 'memo-rollback'`;
      const after = yield* query.getShellSnapshot();
      assert.equal(after.threads[0]?.title, "Committed");
    }),
  );

  it.effect("keeps the reply-preview payload distinct from the stream payload", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-preview");
      yield* sql`INSERT INTO projection_thread_messages
        (thread_id, message_id, turn_id, role, text, text_json, is_streaming, source, sequence,
         created_at, updated_at)
        VALUES ('memo-preview', 'memo-message', 'turn-1', 'assistant', 'Answer.', NULL, 0,
          'native', 1, ${now}, ${now})`;
      yield* setProjectionFence(4);

      const plain = yield* query.getShellSnapshot();
      const preview = yield* query.getShellSnapshot({ includeLatestReplyPreview: true });
      assert.notStrictEqual(preview, plain);
      assert.isUndefined(plain.threads[0]?.latestReplyPreview);
      assert.equal(preview.threads[0]?.latestReplyPreview, "Answer.");
      assert.equal(
        (yield* query.getShellSnapshot({ includeLatestReplyPreview: true })).threads[0]
          ?.latestReplyPreview,
        "Answer.",
      );
    }),
  );

  it.effect("keeps one entry per payload shape, so the two readers never evict each other", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      yield* clearShell;
      yield* seedThread("memo-slots");
      yield* setProjectionFence(4);

      const plain = yield* query.getShellSnapshot();
      const preview = yield* query.getShellSnapshot({ includeLatestReplyPreview: true });
      assert.strictEqual(yield* query.getShellSnapshot(), plain);
      assert.strictEqual(
        yield* query.getShellSnapshot({ includeLatestReplyPreview: true }),
        preview,
      );

      // A change still reaches both shapes.
      yield* setProjectionFence(5);
      assert.notStrictEqual(yield* query.getShellSnapshot(), plain);
      assert.notStrictEqual(
        yield* query.getShellSnapshot({ includeLatestReplyPreview: true }),
        preview,
      );
    }),
  );

  it.effect("neither serves nor keeps an entry while the memo is suspended", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      assert.isDefined(query.withShellSnapshotMemoSuspended);
      yield* clearShell;
      yield* seedThread("memo-suspended");
      yield* setProjectionFence(4);
      const before = yield* query.getShellSnapshot();

      const during = yield* query.withShellSnapshotMemoSuspended!(
        Effect.gen(function* () {
          // Repair replays rows behind cursors that land back where they were.
          yield* sql`UPDATE projection_threads SET title = 'Replaying'
            WHERE thread_id = 'memo-suspended'`;
          const first = yield* query.getShellSnapshot();
          assert.equal(first.threads[0]?.title, "Replaying");
          const second = yield* query.getShellSnapshot();
          assert.notStrictEqual(second, first);
          yield* sql`UPDATE projection_threads SET title = 'Repaired'
            WHERE thread_id = 'memo-suspended'`;
          return second;
        }),
      );
      assert.notStrictEqual(during, before);

      // Nothing loaded during the suspension survives it, and memoizing resumes.
      const after = yield* query.getShellSnapshot();
      assert.equal(after.threads[0]?.title, "Repaired");
      assert.notStrictEqual(after, during);
      assert.strictEqual(yield* query.getShellSnapshot(), after);
    }),
  );

  it.effect("ends the suspension when the suspended work fails", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-suspended-failure");
      yield* setProjectionFence(4);
      const before = yield* query.getShellSnapshot();

      const failed = yield* query.withShellSnapshotMemoSuspended!(
        sql`UPDATE projection_threads SET title = 'Partial replay'
            WHERE thread_id = 'memo-suspended-failure'`.pipe(
          Effect.andThen(Effect.fail("repair failed" as const)),
        ),
      ).pipe(Effect.flip);
      assert.equal(failed, "repair failed");

      const after = yield* query.getShellSnapshot();
      assert.notStrictEqual(after, before);
      assert.equal(after.threads[0]?.title, "Partial replay");
      assert.strictEqual(yield* query.getShellSnapshot(), after);
    }),
  );

  it.effect("reads the revision without scanning messages, turns, activities or sessions", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const plan = yield* sql.unsafe<{ detail: string }>(
        `EXPLAIN QUERY PLAN ${SHELL_SNAPSHOT_REVISION_SQL}`,
      );
      const tables = plan.map((row) => row.detail).join("\n");
      for (const table of [
        "projection_thread_messages",
        "projection_turns",
        "projection_thread_activities",
        "projection_thread_sessions",
        "project_import_origins",
      ]) {
        assert.notInclude(tables, table);
      }
    }),
  );

  it.effect("classifies every session column as digested or left to the cursor", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const columns = yield* sql<{ name: string }>`
        SELECT name FROM pragma_table_info('projection_thread_sessions') ORDER BY name`;
      // A new session column must join one list: the revision counts writes to the first.
      assert.deepEqual(
        columns.map((column) => column.name),
        [
          ...SHELL_SNAPSHOT_SESSION_REVISION_COLUMNS,
          ...SHELL_SNAPSHOT_SESSION_CURSOR_COLUMNS,
        ].toSorted(),
      );
      const [trigger] = yield* sql<{ sql: string }>`
        SELECT sql FROM sqlite_master
        WHERE type = 'trigger' AND name = 'trg_shell_snapshot_revision_session_activity'`;
      assert.isDefined(trigger);
      const watched = /AFTER UPDATE OF ([\w\s,]+?) ON projection_thread_sessions/u
        .exec(trigger!.sql)?.[1]
        ?.split(",")
        .map((column) => column.trim());
      assert.deepEqual(watched, [...SHELL_SNAPSHOT_SESSION_REVISION_COLUMNS]);
    }),
  );

  it.effect("keeps every revision trigger after the full migration chain", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const triggers = yield* sql<{ name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'trigger'
          AND name LIKE 'trg_shell_snapshot_revision_%' ORDER BY name`;
      assert.deepEqual(
        triggers.map((trigger) => trigger.name),
        [...SHELL_SNAPSHOT_REVISION_TRIGGERS].toSorted(),
      );
    }),
  );

  it.effect("keeps the entry when an activity clamp leaves the pair unchanged", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-activity-noop");
      yield* sql`INSERT INTO projection_thread_sessions
        (thread_id, status, provider_name, runtime_mode, last_activity_at, updated_at)
        VALUES ('memo-activity-noop', 'running', 'codex', 'full-access', ${later}, ${later})`;
      yield* setProjectionFence(4);

      const before = yield* query.getShellSnapshot();
      // A replayed runtime event older than the stored activity: the MAX keeps it.
      yield* sql`UPDATE projection_thread_sessions
        SET last_activity_at = MAX(COALESCE(last_activity_at, ${now}), ${now})
        WHERE thread_id = 'memo-activity-noop'`;
      assert.strictEqual(yield* query.getShellSnapshot(), before);
    }),
  );

  it.effect("layers the empty-thread proof onto a memoized payload", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      yield* clearShell;
      yield* seedThread("memo-proof");
      yield* setProjectionFence(4);

      const stream = yield* query.getShellSnapshot();
      const proved = yield* query.getShellSnapshot({ verifyEmptyThreads: true });
      const provedAgain = yield* query.getShellSnapshot({ verifyEmptyThreads: true });
      assert.isFalse(proved.emptyThreadShellVerified ?? true);
      assert.notProperty(stream, "emptyThreadShellVerified");
      // The proof is a constant for a shell with live threads: the same rows are
      // reused rather than rebuilt.
      assert.strictEqual(provedAgain.threads, proved.threads);
      assert.strictEqual(proved.threads, stream.threads);
      assert.equal(
        bytesOf({ ...proved, emptyThreadShellVerified: undefined } as OrchestrationShellSnapshot),
        bytesOf(stream),
      );
    }),
  );

  it.effect("never memoizes the empty-shell proof that reads the journal", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* setProjectionFence(0);

      const first = yield* query.getShellSnapshot({ verifyEmptyThreads: true });
      const second = yield* query.getShellSnapshot({ verifyEmptyThreads: true });
      assert.notStrictEqual(second, first);
      assert.isTrue(first.emptyThreadShellVerified ?? false);

      const unprojected = yield* Effect.gen(function* () {
        yield* sql`INSERT INTO orchestration_events
          (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
           command_id, actor_kind, payload_json, metadata_json)
          VALUES ('memo-journal-event', 'thread', 'memo-unprojected', 0, 'thread.created',
            ${now}, 'memo-journal-command', 'user', '{}', '{}')`;
        return yield* query.getShellSnapshot({ verifyEmptyThreads: true });
      }).pipe(Effect.ensuring(sql`DELETE FROM orchestration_events`.pipe(Effect.orDie)));
      assert.isFalse(unprojected.emptyThreadShellVerified ?? true);
    }),
  );

  it.effect("leaves the stream payload unverified when the proof is not requested", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      yield* clearShell;
      yield* setProjectionFence(0);

      const stream = yield* query.getShellSnapshot();
      assert.notProperty(stream, "emptyThreadShellVerified");
      assert.deepEqual(stream.projects, []);
      assert.deepEqual(stream.threads, []);
      assert.equal(stream.snapshotSequence, 0);
      assert.isFalse(stream.requiresEmptyProjectShellRepair ?? false);
    }),
  );
});

// The memo reads the settings revision through getSnapshot; the load decodes with
// getSettings. Failing only the former isolates a failed memo-key read.
const settingsSnapshotFaults = { calls: 0, failOnCall: 0 };

const FaultySettingsSnapshotLive = Layer.effect(
  ServerSettingsService,
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    return {
      ...settings,
      getSnapshot: Effect.suspend(() => {
        settingsSnapshotFaults.calls += 1;
        return settingsSnapshotFaults.calls === settingsSnapshotFaults.failOnCall
          ? Effect.fail(
              new ServerSettingsError({ settingsPath: "<memory>", detail: "settings unreadable" }),
            )
          : settings.getSnapshot;
      }),
    };
  }),
).pipe(Layer.provide(ServerSettingsService.layerTest()));

it.layer(
  OrchestrationProjectionSnapshotQueryLive.pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(FaultySettingsSnapshotLive),
  ),
)("ProjectionSnapshotQuery shell snapshot memo key failures", (it) => {
  it.effect("serves the load and skips memoizing when a key read fails", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      yield* clearShell;
      yield* seedThread("memo-key-failure");
      yield* setProjectionFence(4);

      // Before the load: the call still succeeds, unmemoized.
      settingsSnapshotFaults.calls = 0;
      settingsSnapshotFaults.failOnCall = 1;
      const beforeFailure = yield* query.getShellSnapshot();
      assert.equal(beforeFailure.threads[0]?.title, "Thread memo-key-failure");

      // After a successful load (the retain check): the call still succeeds and
      // nothing is kept, so the next call rebuilds.
      settingsSnapshotFaults.calls = 0;
      settingsSnapshotFaults.failOnCall = 2;
      const afterFailure = yield* query.getShellSnapshot();
      assert.notStrictEqual(afterFailure, beforeFailure);
      settingsSnapshotFaults.failOnCall = 0;
      const rebuilt = yield* query.getShellSnapshot();
      assert.notStrictEqual(rebuilt, afterFailure);
      assert.strictEqual(yield* query.getShellSnapshot(), rebuilt);
    }),
  );
});

// A migration that rebuilds projection_thread_sessions or project_import_origins drops
// their triggers with the table; the memo must then stay off instead of going stale.
const DropSessionActivityTriggerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP TRIGGER trg_shell_snapshot_revision_session_activity`;
  }),
);

it.layer(
  OrchestrationProjectionSnapshotQueryLive.pipe(
    Layer.provideMerge(DropSessionActivityTriggerLive),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(ServerSettingsService.layerTest()),
  ),
)("ProjectionSnapshotQuery shell snapshot memo without its triggers", (it) => {
  it.effect("keeps no memo when a revision trigger is missing", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* clearShell;
      yield* seedThread("memo-no-trigger");
      yield* sql`INSERT INTO projection_thread_sessions
        (thread_id, status, provider_name, runtime_mode, last_activity_at, updated_at)
        VALUES ('memo-no-trigger', 'running', 'codex', 'full-access', ${now}, ${now})`;
      yield* setProjectionFence(4);

      const first = yield* query.getShellSnapshot();
      assert.notStrictEqual(yield* query.getShellSnapshot(), first);
      yield* sql`UPDATE projection_thread_sessions SET last_activity_at = ${later}`;
      assert.equal((yield* query.getShellSnapshot()).threads[0]?.session?.lastActivityAt, later);
    }),
  );
});

function snapshotSequenceOf(snapshot: OrchestrationShellSnapshot): number {
  return snapshot.snapshotSequence;
}
