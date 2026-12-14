/**
 * Verifies that the shell snapshot revision migration only adds its counter and triggers:
 * existing session and import rows survive it, the counter moves only on a real change of
 * the session activity pair or any import provenance write, and replaying it keeps the count.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./156_ShellSnapshotRevision.ts";

const at = (minute: number) => `2026-12-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

it.effect("adds the shell snapshot revision counter without touching existing data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 155 });
    yield* sql`
      INSERT INTO projection_thread_sessions
        (thread_id, status, provider_name, runtime_mode, last_activity_at, updated_at)
      VALUES ('thread-1', 'running', 'codex', 'full-access', ${at(0)}, ${at(0)})
    `;
    yield* sql`
      INSERT INTO project_import_origins
        (source_key, provider, source_home, external_id, project_id, thread_id, status, created_at)
      VALUES ('source-1', 'codex', '/tmp/codex', 'external-1', 'project-1', 'thread-1',
        'pending', ${at(0)})
    `;
    const readRows = Effect.all([
      sql`SELECT * FROM projection_thread_sessions`,
      sql`SELECT * FROM project_import_origins`,
    ]);
    const rowsBefore = yield* readRows;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 156 }), [
      [156, "ShellSnapshotRevision"],
    ]);
    assert.deepEqual(yield* readRows, rowsBefore);

    const revision = sql<{ readonly revision: number }>`
      SELECT revision FROM shell_snapshot_revision`.pipe(
      Effect.map((rows) => rows.map((row) => row.revision)),
    );
    assert.deepEqual(yield* revision, [0]);

    // The clamp is a MAX: one that leaves the pair as it was does not count.
    yield* sql`UPDATE projection_thread_sessions
      SET last_activity_at = MAX(COALESCE(last_activity_at, ${at(0)}), ${at(0)})`;
    assert.deepEqual(yield* revision, [0]);
    yield* sql`UPDATE projection_thread_sessions SET last_activity_at = ${at(1)}`;
    assert.deepEqual(yield* revision, [1]);
    yield* sql`UPDATE projection_thread_sessions SET last_progress_at = ${at(1)}`;
    assert.deepEqual(yield* revision, [2]);
    // Other session columns move a projection cursor instead.
    yield* sql`UPDATE projection_thread_sessions SET status = 'idle'`;
    assert.deepEqual(yield* revision, [2]);

    yield* sql`UPDATE project_import_origins SET status = 'completed'`;
    assert.deepEqual(yield* revision, [3]);
    yield* sql`
      INSERT INTO project_import_origins
        (source_key, provider, source_home, external_id, project_id, thread_id, status, created_at)
      VALUES ('source-2', 'codex', '/tmp/codex', 'external-2', 'project-1', 'thread-2',
        'completed', ${at(2)})
    `;
    assert.deepEqual(yield* revision, [4]);
    yield* sql`DELETE FROM project_import_origins WHERE source_key = 'source-2'`;
    assert.deepEqual(yield* revision, [5]);

    // A bump commits or rolls back with the write that caused it.
    const rolledBack = yield* sql
      .withTransaction(
        sql`UPDATE projection_thread_sessions SET last_activity_at = ${at(3)}`.pipe(
          Effect.andThen(Effect.fail("rollback" as const)),
        ),
      )
      .pipe(Effect.flip);
    assert.equal(rolledBack, "rollback");
    assert.deepEqual(yield* revision, [5]);

    // Replaying keeps the count and the single row.
    yield* migration;
    assert.deepEqual(yield* revision, [5]);
    assert.ok(
      yield* sql`INSERT INTO shell_snapshot_revision (id, revision) VALUES (2, 0)`.pipe(
        Effect.flip,
      ),
    );
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
