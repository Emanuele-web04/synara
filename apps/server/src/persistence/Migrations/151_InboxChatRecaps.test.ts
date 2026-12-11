/**
 * Verifies that the Inbox chat-recap migration only adds its table: existing rows of earlier
 * tables survive it, replaying it keeps the recaps it holds, and its keys, checks and indexes hold.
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
      INSERT INTO mate_approval_rules (project_id, request_kind, command, created_at)
      VALUES ('mate-1', 'command', 'bun run test', '2026-12-01T00:00:00.000Z')
    `;
    const readRules = sql`SELECT * FROM mate_approval_rules`;
    const rulesBefore = yield* readRules;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 151 }), [
      [151, "InboxChatRecaps"],
    ]);
    assert.deepEqual(yield* readRules, rulesBefore);

    const insert = (
      id: string,
      threadId: string,
      turnId: string | null,
      outcome: string,
      recap: string,
      needsYou: number,
    ) => sql`
      INSERT INTO inbox_chat_recaps (
        recap_id, thread_id, project_id, turn_id, outcome, recap, needs_you, created_at, read_at
      )
      VALUES (
        ${id}, ${threadId}, 'project-1', ${turnId}, ${outcome}, ${recap}, ${needsYou},
        '2026-12-01T00:00:00.000Z', NULL
      )
    `;
    yield* insert("r1", "thread-1", "turn-1", "completed", "Added the Inbox chat.", 0);
    // The same chat sends again on its next turn.
    yield* insert("r2", "thread-1", "turn-2", "failed", "Tests failed; waits for you.", 1);
    yield* insert("r3", "thread-2", "turn-1", "failed", "The turn failed.", 0);
    yield* insert("r4", "thread-2", "turn-2", "failed", "The turn failed again.", 0);
    // Every recap covers a turn.
    assert.ok(yield* insert("r7", "thread-3", null, "failed", "No turn", 0).pipe(Effect.flip));
    // One recap per turn, one id per recap.
    assert.ok(yield* insert("r5", "thread-1", "turn-1", "completed", "Again", 0).pipe(Effect.flip));
    assert.ok(yield* insert("r1", "thread-3", "turn-1", "completed", "Again", 0).pipe(Effect.flip));
    // Only the three turn outcomes, a non-empty recap and a 0/1 flag.
    assert.ok(yield* insert("r6", "thread-3", "t", "running", "Working", 0).pipe(Effect.flip));
    assert.ok(yield* insert("r6", "thread-3", "t", "completed", "", 0).pipe(Effect.flip));
    assert.ok(yield* insert("r6", "thread-3", "t", "completed", "Done", 2).pipe(Effect.flip));

    // A turn's files and duration: unknown (null) by default, never negative.
    const facts = (id: string, filesChanged: number | null, durationMs: number | null) => sql`
      INSERT INTO inbox_chat_recaps (
        recap_id, thread_id, project_id, turn_id, outcome, recap, files_changed, duration_ms,
        created_at
      )
      VALUES (
        ${id}, 'thread-4', 'project-1', ${id}, 'completed', 'Done.', ${filesChanged},
        ${durationMs}, '2026-12-01T00:00:00.000Z'
      )
    `;
    yield* facts("f1", 3, 58_000);
    assert.ok(yield* facts("f2", -1, null).pipe(Effect.flip));
    assert.ok(yield* facts("f3", null, -5).pipe(Effect.flip));
    assert.deepEqual(
      yield* sql`
        SELECT files_changed, duration_ms FROM inbox_chat_recaps WHERE recap_id IN ('r1', 'f1')
        ORDER BY recap_id
      `,
      [
        { files_changed: 3, duration_ms: 58_000 },
        { files_changed: null, duration_ms: null },
      ],
    );

    // Pages read newest first through the index, without a sort of their own.
    const plan = yield* sql<{ readonly detail: string }>`
      EXPLAIN QUERY PLAN
      SELECT recap_id FROM inbox_chat_recaps ORDER BY created_at DESC, recap_id DESC LIMIT 10
    `;
    assert.ok(plan.some((step) => step.detail.includes("idx_inbox_chat_recaps_created_at")));
    assert.ok(!plan.some((step) => step.detail.includes("TEMP B-TREE")));
    // A later page seeks to its cursor instead of walking from the newest row.
    const pagePlan = yield* sql<{ readonly detail: string }>`
      EXPLAIN QUERY PLAN
      SELECT recap_id FROM inbox_chat_recaps
      WHERE (created_at, recap_id) < ('2026-12-01T00:00:00.000Z', 'r3')
      ORDER BY created_at DESC, recap_id DESC LIMIT 10
    `;
    assert.ok(
      pagePlan.some((step) => /SEARCH .*idx_inbox_chat_recaps_created_at/u.test(step.detail)),
    );
    assert.ok(!pagePlan.some((step) => step.detail.includes("TEMP B-TREE")));
    const indexes = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'inbox_chat_recaps'
    `;
    assert.ok(indexes.some((index) => index.name === "idx_inbox_chat_recaps_thread"));
    assert.ok(indexes.some((index) => index.name === "idx_inbox_chat_recaps_unread"));

    // Replaying the migration keeps every recap.
    const recaps = sql`SELECT * FROM inbox_chat_recaps ORDER BY recap_id`;
    const saved = yield* recaps;
    assert.equal(saved.length, 5);
    yield* migration;
    assert.deepEqual(yield* recaps, saved);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
