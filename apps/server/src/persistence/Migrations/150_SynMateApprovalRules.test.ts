/**
 * Verifies that the SynMate approval-rules migration only adds its table: existing SynMate rows
 * survive it, replaying it keeps the rules it guards, and its keys and checks hold.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./150_SynMateApprovalRules.ts";

it.effect("adds the approval-rules table without touching existing SynMate data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 149 });
    yield* sql`
      INSERT INTO mate_settings (id, settings_json, updated_at)
      VALUES (1, '{"recapMode":"task"}', '2026-12-01T00:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO mate_read_marks (project_id, read_at)
      VALUES ('mate-1', '2026-12-01T00:00:00.000Z')
    `;
    const readSettings = sql`SELECT * FROM mate_settings`;
    const readMarks = sql`SELECT * FROM mate_read_marks`;
    const settingsBefore = yield* readSettings;
    const marksBefore = yield* readMarks;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 150 }), [
      [150, "SynMateApprovalRules"],
    ]);
    assert.deepEqual(yield* readSettings, settingsBefore);
    assert.deepEqual(yield* readMarks, marksBefore);

    yield* sql`
      INSERT INTO mate_approval_rules (project_id, request_kind, command, created_at)
      VALUES ('mate-1', 'command', 'bun run test', '2026-12-01T00:00:00.000Z')
    `;
    // The same command twice for one mate is a single rule; another mate may have it too.
    const duplicate = yield* sql`
      INSERT INTO mate_approval_rules (project_id, request_kind, command, created_at)
      VALUES ('mate-1', 'command', 'bun run test', '2026-12-02T00:00:00.000Z')
    `.pipe(Effect.flip);
    assert.ok(duplicate);
    yield* sql`
      INSERT INTO mate_approval_rules (project_id, request_kind, command, created_at)
      VALUES ('mate-2', 'command', 'bun run test', '2026-12-02T00:00:00.000Z')
    `;
    // Only command approvals can be rules, and never an empty command.
    const fileWrite = yield* sql`
      INSERT INTO mate_approval_rules (project_id, request_kind, command, created_at)
      VALUES ('mate-1', 'file-change', 'src/index.ts', '2026-12-02T00:00:00.000Z')
    `.pipe(Effect.flip);
    assert.ok(fileWrite);
    const empty = yield* sql`
      INSERT INTO mate_approval_rules (project_id, request_kind, command, created_at)
      VALUES ('mate-1', 'command', '', '2026-12-02T00:00:00.000Z')
    `.pipe(Effect.flip);
    assert.ok(empty);

    // Replaying the migration keeps every rule.
    const rules = sql`SELECT * FROM mate_approval_rules ORDER BY project_id`;
    const saved = yield* rules;
    assert.equal(saved.length, 2);
    yield* migration;
    assert.deepEqual(yield* rules, saved);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
