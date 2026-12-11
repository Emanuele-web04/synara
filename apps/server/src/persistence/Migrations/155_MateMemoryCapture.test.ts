/**
 * Verifies that the mate memory-capture migration only adds its table: existing rows of earlier
 * tables survive it, its key holds one cursor per mate, and replaying it keeps the cursors.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./155_MateMemoryCapture.ts";

it.effect("adds the memory-capture cursor table without touching existing data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 154 });
    yield* sql`
      INSERT INTO mate_read_marks (project_id, read_at, marked_unread)
      VALUES ('mate-1', '2026-12-01T00:00:00.000Z', 1)
    `;
    const readMarks = sql`SELECT * FROM mate_read_marks`;
    const marksBefore = yield* readMarks;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 155 }), [
      [155, "MateMemoryCapture"],
    ]);
    assert.deepEqual(yield* readMarks, marksBefore);

    yield* sql`
      INSERT INTO mate_memory_capture (project_id, message_id, message_created_at, reviewed_at)
      VALUES ('mate-1', 'msg-3', '2026-12-01T00:00:03.000Z', '2026-12-01T00:05:00.000Z')
    `;
    // One cursor per mate.
    assert.ok(
      yield* sql`
        INSERT INTO mate_memory_capture (project_id, message_id, message_created_at, reviewed_at)
        VALUES ('mate-1', 'msg-4', '2026-12-01T00:00:04.000Z', '2026-12-01T00:06:00.000Z')
      `.pipe(Effect.flip),
    );

    const cursors = sql`SELECT * FROM mate_memory_capture`;
    const saved = yield* cursors;
    assert.equal(saved.length, 1);
    yield* migration;
    assert.deepEqual(yield* cursors, saved);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
