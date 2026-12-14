import assert from "node:assert/strict";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Scheduler } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { SqlError } from "effect/unstable/sql/SqlError";

import { makeSqlitePersistenceLive } from "./Sqlite.ts";

// Run the same failure scenarios against the real, file-backed layer in both runtimes.
export function runSqliteRollbackProbe(dbPath: string) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE probe(id INTEGER PRIMARY KEY, payload BLOB)`;
      yield* sql`INSERT INTO probe(id) VALUES(1)`;
      const [size] = yield* sql<{ page_count: number }>`PRAGMA page_count`;
      yield* sql.unsafe(`PRAGMA max_page_count = ${size!.page_count + 1}`);

      const full = sql`INSERT INTO probe VALUES(2, zeroblob(1048576))`;
      const duplicate = sql`INSERT OR ROLLBACK INTO probe(id) VALUES(1)`;
      for (const statement of [
        full,
        full.raw,
        full.values,
        full.unprepared,
        sql.withTransaction(duplicate),
      ]) {
        let first: SqlError | undefined;
        const error = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO probe(id) VALUES(3)`;
              first = yield* Effect.flip(Effect.asVoid(statement));
              assert.match(
                String(first.cause),
                /database or disk is full|UNIQUE constraint failed/i,
              );
              const write = sql`INSERT INTO probe(id) VALUES(4) RETURNING id`;
              for (const later of [
                write,
                write.values,
                write.raw,
                write.unprepared,
                sql.withTransaction(write),
              ]) {
                assert.equal(yield* Effect.flip(Effect.asVoid(later)), first);
              }
            }),
          )
          .pipe(Effect.flip);
        assert.equal(error, first);
      }

      // Uncaught errors must survive cleanup, and a caught rollback cannot become a success.
      for (const body of [Effect.asVoid(duplicate), Effect.ignore(duplicate)]) {
        const error = yield* sql.withTransaction(body).pipe(Effect.flip);
        assert.match(String(error.cause), /UNIQUE constraint failed/);
      }
      const rollback = yield* sql`ROLLBACK`.unprepared.pipe(Effect.flip);
      assert.match(String(rollback.cause), /no transaction is active/);

      // Force sibling fibers to yield between checking and stepping a statement.
      const concurrent = yield* sql
        .withTransaction(
          Effect.all(
            [
              duplicate,
              ...Array.from(
                { length: 10 },
                (_, index) => sql`INSERT INTO probe(id) VALUES(${index + 10})`,
              ),
            ].map((statement) => Effect.ignore(statement)),
            { concurrency: "unbounded" },
          ),
        )
        .pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 8), Effect.flip);
      assert.match(String(concurrent.cause), /UNIQUE constraint failed/);

      // A regular constraint error rolls back only the savepoint.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO probe(id) VALUES(5)`;
          const error = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`INSERT INTO probe(id) VALUES(6)`;
                yield* sql`INSERT INTO probe(id) VALUES(1)`;
              }),
            )
            .pipe(Effect.flip);
          assert.match(String(error.cause), /UNIQUE constraint failed/);
          yield* sql`INSERT INTO probe(id) VALUES(7)`;
        }),
      );
    }).pipe(
      Effect.provide(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
    ),
  );
}
