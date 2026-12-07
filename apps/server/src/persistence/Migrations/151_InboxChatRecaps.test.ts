/**
 * Verifies that the Inbox chat-recap migration only adds its table: existing rows of earlier
 * tables survive it, replaying it keeps the recaps it holds, and its keys and checks hold.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./151_InboxChatRecaps.ts";

it.effect("adds the chat-recap table without touching existing data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 150 });
    yield* sql`
      INSERT INTO bot_approval_rules (project_id, request_kind, command, created_at)
      VALUES ('bot-1', 'command', 'bun run test', '2026-12-01T00:00:00.000Z')
    `;
    const readRules = sql`SELECT * FROM bot_approval_rules`;
    const rulesBefore = yield* readRules;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 151 }), [
      [151, "InboxChatRecaps"],
    ]);
    assert.deepEqual(yield* readRules, rulesBefore);

    const insert = (threadId: string, outcome: string, recap: string, needsYou: number) => sql`
      INSERT INTO inbox_chat_recaps (
        thread_id, project_id, turn_id, outcome, recap, needs_you, created_at, updated_at, read_at
      )
      VALUES (
        ${threadId}, 'project-1', 'turn-1', ${outcome}, ${recap}, ${needsYou},
        '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL
      )
    `;
    yield* insert("thread-1", "completed", "Added the Inbox panel.", 0);
    yield* insert("thread-2", "failed", "Tests failed; waits for you.", 1);
    // One recap per chat.
    assert.ok(yield* insert("thread-1", "completed", "Again", 0).pipe(Effect.flip));
    // Only the three turn outcomes, a non-empty recap and a 0/1 flag.
    assert.ok(yield* insert("thread-3", "running", "Working", 0).pipe(Effect.flip));
    assert.ok(yield* insert("thread-3", "completed", "", 0).pipe(Effect.flip));
    assert.ok(yield* insert("thread-3", "completed", "Done", 2).pipe(Effect.flip));

    // A recap may not know its turn yet.
    yield* sql`
      INSERT INTO inbox_chat_recaps (
        thread_id, project_id, turn_id, outcome, recap, needs_you, created_at, updated_at
      )
      VALUES ('thread-4', 'project-1', NULL, 'failed', 'The turn failed.', 0,
        '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    `;
    // Pages read newest first through the index, ties by thread id.
    const indexes = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'inbox_chat_recaps'
    `;
    assert.ok(indexes.some((index) => index.name === "idx_inbox_chat_recaps_updated_at"));
    const plan = yield* sql<{ readonly detail: string }>`
      EXPLAIN QUERY PLAN
      SELECT thread_id FROM inbox_chat_recaps ORDER BY updated_at DESC, thread_id DESC LIMIT 10
    `;
    assert.ok(plan.some((step) => step.detail.includes("idx_inbox_chat_recaps_updated_at")));
    assert.ok(!plan.some((step) => step.detail.includes("TEMP B-TREE")));

    // Replaying the migration keeps every recap.
    const recaps = sql`SELECT * FROM inbox_chat_recaps ORDER BY thread_id`;
    const saved = yield* recaps;
    assert.equal(saved.length, 3);
    yield* migration;
    assert.deepEqual(yield* recaps, saved);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
