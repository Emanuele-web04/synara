import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layerMemory()));

const orchestrationEventIndexNames = (sql: SqlClient.SqlClient) =>
  sql<{ readonly name: string }>`
    SELECT name
    FROM sqlite_master
    WHERE type = 'index'
      AND tbl_name = 'orchestration_events'
      AND name NOT LIKE 'sqlite_autoindex_%'
    ORDER BY name
  `.pipe(Effect.map((rows) => rows.map((row) => row.name)));

layer("087_DropUnusedOrchestrationEventIndexes", (it) => {
  it.effect("drops the unused command/correlation indexes and keeps the load-bearing ones", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 86 });

      const before = yield* orchestrationEventIndexNames(sql);
      assert.include(before, "idx_orch_events_command_id");
      assert.include(before, "idx_orch_events_correlation_id");

      const executed = yield* runMigrations({ toMigrationInclusive: 87 });
      assert.deepStrictEqual(executed, [[87, "DropUnusedOrchestrationEventIndexes"]]);

      const after = yield* orchestrationEventIndexNames(sql);
      assert.notInclude(after, "idx_orch_events_command_id");
      assert.notInclude(after, "idx_orch_events_correlation_id");
      // The indexes that production reads actually depend on must survive.
      assert.include(after, "idx_orch_events_stream_version");
      assert.include(after, "idx_orch_events_stream_sequence");
      assert.include(after, "idx_orchestration_events_profile_turn_events");
    }),
  );
});
