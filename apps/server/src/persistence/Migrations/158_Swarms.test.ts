import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./158_Swarms.ts";

const insertSwarm = (sql: SqlClient.SqlClient) => sql`
  INSERT INTO swarms (swarm_id, thread_id, status, revision, record_json, created_at)
  VALUES ('swarm', 'chat', 'running', 0, '{}', '2026-12-01T10:00:00.000Z')
`;

it.effect("adds only swarm tables and keeps rows when replayed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const schema = sql<{ readonly name: string; readonly sql: string | null }>`
      SELECT name, sql FROM sqlite_master WHERE tbl_name NOT LIKE 'swarm%' ORDER BY name
    `;
    yield* runMigrations({ toMigrationInclusive: 157 });
    const before = yield* schema;
    yield* runMigrations({ toMigrationInclusive: 158 });
    assert.deepEqual(yield* schema, before);

    yield* insertSwarm(sql);
    yield* migration;
    const rows = yield* sql<{ readonly id: string }>`SELECT swarm_id AS id FROM swarms`;
    assert.deepEqual(rows, [{ id: "swarm" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
