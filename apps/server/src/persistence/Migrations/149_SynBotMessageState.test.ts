/**
 * Verifies that the SynBot message-state migration only adds its two tables: existing SynBot
 * rows survive it, replaying it keeps the rows it guards, and its keys hold.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./149_SynBotMessageState.ts";

it.effect("adds reaction and read-mark tables without touching existing SynBot data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 148 });
    yield* sql`
      INSERT INTO bot_settings (id, settings_json, updated_at)
      VALUES (1, '{"recapMode":"task"}', '2026-12-01T00:00:00.000Z')
    `;
    const readSettings = sql`SELECT id, settings_json, updated_at FROM bot_settings`;
    const before = yield* readSettings;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 149 }), [
      [149, "SynBotMessageState"],
    ]);
    assert.deepEqual(yield* readSettings, before);

    yield* sql`
      INSERT INTO bot_message_reactions (thread_id, message_id, emoji, created_at)
      VALUES ('thread-1', 'message-1', '👍', '2026-12-01T00:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO bot_read_marks (project_id, read_at)
      VALUES ('bot-1', '2026-12-01T00:00:00.000Z')
    `;
    // The same emoji twice on one message is a single reaction.
    const duplicate = yield* sql`
      INSERT INTO bot_message_reactions (thread_id, message_id, emoji, created_at)
      VALUES ('thread-1', 'message-1', '👍', '2026-12-02T00:00:00.000Z')
    `.pipe(Effect.flip);
    assert.ok(duplicate);
    assert.deepEqual(yield* sql`SELECT marked_unread FROM bot_read_marks`, [{ marked_unread: 0 }]);

    // Replaying the migration keeps every row.
    const reactions = sql`SELECT * FROM bot_message_reactions`;
    const marks = sql`SELECT * FROM bot_read_marks`;
    const savedReactions = yield* reactions;
    const savedMarks = yield* marks;
    yield* migration;
    assert.deepEqual(yield* reactions, savedReactions);
    assert.deepEqual(yield* marks, savedMarks);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
