/**
 * Verifies that the watch-gate migration only adds two nullable columns: existing automation
 * rows keep every value and read as ungated, and replaying it changes nothing.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./154_AutomationWatchGate.ts";

interface ColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
}

it.effect("adds the watch gate columns without touching existing automations", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 153 });
    const columns = yield* sql<ColumnInfo>`PRAGMA table_info(automation_definitions)`;
    // One row with a value in every required column, whatever the table looks like at 153.
    const required = columns.filter((column) => column.notnull === 1 && column.dflt_value === null);
    const values = required.map((column) =>
      column.name === "automation_id"
        ? "automation-before-gates"
        : /INT|REAL|NUM/i.test(column.type)
          ? 1
          : `${column.name}-value`,
    );
    yield* sql.unsafe(
      `INSERT INTO automation_definitions (${required.map((column) => column.name).join(", ")})
       VALUES (${required.map(() => "?").join(", ")})`,
      values,
    );
    const readRows = sql`SELECT * FROM automation_definitions`;
    const before = yield* readRows;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 154 }), [
      [154, "AutomationWatchGate"],
    ]);
    const after = yield* readRows;
    yield* migration;
    const replayed = yield* readRows;

    assert.strictEqual(after.length, 1);
    assert.deepEqual(
      Object.fromEntries(Object.entries(after[0]!).filter(([key]) => key in before[0]!)),
      before[0],
    );
    assert.strictEqual(after[0]!.watch_gate_json, null);
    assert.strictEqual(after[0]!.watch_gate_state_json, null);
    assert.deepEqual(replayed, after);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
