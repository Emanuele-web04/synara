import assert from "node:assert/strict";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Fiber, Layer, Scheduler } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { SqlError } from "effect/unstable/sql/SqlError";

import { makeSqlitePersistenceLive } from "./Sqlite.ts";

// Run the same failure scenarios against the real, file-backed layer in both runtimes.
export function runSqliteRollbackProbe(dbPath: string) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Sweep yield boundaries around acquiring the mutex, BEGIN and entering the body.
      for (let budget = 3; budget <= 10; budget++) {
        const child = yield* Effect.forkChild(
          sql
            .withTransaction(Effect.never)
            .pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, budget)),
          { startImmediately: true },
        );
        yield* Fiber.interrupt(child);
        yield* sql.withTransaction(sql`SELECT 1`).pipe(Effect.timeout("1 second"));
      }

      // Maintain a backlog through several compactions. Each handoff must
      // preserve enqueue order even when the previous owner immediately returns.
      const queued: number[] = [];
      const served: number[] = [];
      let ticket = 0;
      const writer = Effect.gen(function* () {
        for (let i = 0; i < 80; i++) {
          const id = ticket++;
          const turn = sql.withTransaction(
            Effect.gen(function* () {
              served.push(id);
              yield* Effect.yieldNow;
            }),
          );
          queued.push(id);
          yield* turn;
        }
      });
      yield* Effect.all(
        Array.from({ length: 8 }, () => writer),
        {
          concurrency: "unbounded",
        },
      ).pipe(
        // Only yield at the explicit handoff, never between ticketing and enqueue.
        Effect.provideService(Scheduler.MaxOpsBeforeYield, Number.MAX_SAFE_INTEGER),
      );
      assert.deepEqual(served, queued);

      yield* sql`CREATE TABLE columns_probe(id INTEGER PRIMARY KEY, detail TEXT)`;
      yield* sql`INSERT INTO columns_probe VALUES(1, 'kept')`;
      const read = sql`SELECT * FROM columns_probe`;
      for (const mode of ["outer", "savepoint", "automatic"]) {
        const rollback = sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`ALTER TABLE columns_probe DROP COLUMN detail`;
            assert.deepEqual(Object.keys((yield* read)[0]!), ["id"]);
            if (mode === "automatic") {
              yield* sql`INSERT OR ROLLBACK INTO columns_probe VALUES(1)`;
            }
            return yield* Effect.fail("abort");
          }),
        );
        const check = Effect.gen(function* () {
          const error = yield* Effect.flip(rollback);
          if (mode === "automatic") {
            assert.ok(typeof error !== "string");
            assert.match(String(error.cause), /UNIQUE constraint failed/);
          } else {
            assert.equal(error, "abort");
          }
          assert.equal((yield* read)[0]?.detail, "kept", mode);
        });
        yield* mode === "savepoint" ? sql.withTransaction(check) : check;
      }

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
