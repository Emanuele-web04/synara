import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as SqliteClient from "./NodeSqliteClient.ts";

const layer = it.layer(SqliteClient.layerMemory());

layer("NodeSqliteClient", (it) => {
  it.effect("reads the current columns after a schema change and its rollback", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE changing(label TEXT)`;
      yield* sql`INSERT INTO changing VALUES ('kept')`;
      const read = sql`SELECT * FROM changing`;
      assert.deepEqual(yield* read, [{ label: "kept" }]);
      yield* sql`SAVEPOINT revision`;
      yield* sql`/* upgrade */ ALTER TABLE changing ADD COLUMN detail TEXT`.unprepared;
      assert.deepEqual(yield* read, [{ label: "kept", detail: null }]);
      yield* sql`ROLLBACK TO revision`;
      yield* sql`RELEASE revision`;
      assert.deepEqual(yield* read, [{ label: "kept" }]);
    }).pipe(Effect.provide(SqliteClient.layerMemory())),
  );

  it.effect("reuses a read across row updates and switches back from array results", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE items(label TEXT)`;
      yield* sql`INSERT INTO items VALUES ('first')`;
      const read = sql`SELECT * FROM items`;
      assert.deepEqual(yield* read, [{ label: "first" }]);
      yield* sql`UPDATE items SET label = 'second'`;
      assert.deepEqual(yield* read.values, [["second"]]);
      assert.deepEqual(yield* read, [{ label: "second" }]);
    }),
  );

  it.effect("runs prepared queries and returns positional values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* sql`CREATE TABLE entries(id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;
      yield* sql`INSERT INTO entries(name) VALUES (${"alpha"}), (${"beta"})`;

      const rows = yield* sql<{ readonly id: number; readonly name: string }>`
      SELECT id, name FROM entries ORDER BY id
    `;
      assert.equal(rows.length, 2);
      assert.equal(rows[0]?.name, "alpha");
      assert.equal(rows[1]?.name, "beta");

      const values = yield* sql`SELECT id, name FROM entries ORDER BY id`.values;
      assert.equal(values.length, 2);
      assert.equal(values[0]?.[1], "alpha");
      assert.equal(values[1]?.[1], "beta");
    }),
  );
});
