import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Scope, Tracer } from "effect";
import * as Reactivity from "effect/unstable/reactivity/Reactivity";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Statement from "effect/unstable/sql/Statement";

import * as SqliteClient from "./NodeSqliteClient.ts";
import { makeSqliteClient } from "./sqliteEngine.ts";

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

  it.effect("blocks writes after an explicit ROLLBACK inside withTransaction", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE explicit_rb(id INTEGER PRIMARY KEY)`;
      const err = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO explicit_rb(id) VALUES (1)`;
            yield* sql`ROLLBACK`;
            yield* sql`INSERT INTO explicit_rb(id) VALUES (2)`;
          }),
        )
        .pipe(Effect.flip);
      assert.match(String(err.cause), /ended unexpectedly/i);
      const rows = yield* sql`SELECT id FROM explicit_rb`;
      assert.deepEqual(rows, []);
    }).pipe(Effect.provide(SqliteClient.layerMemory())),
  );

  it.effect("preserves the COMMIT error even if SQLite already rolled back", () =>
    Effect.gen(function* () {
      const cause = new Error("simulated COMMIT failure");
      for (const remainsActive of [false, true]) {
        let active = false;
        let rollbacks = 0;
        const sql = yield* makeSqliteClient<string>(() => ({
          prepare: (query) => query,
          hasRows: () => false,
          setSafeIntegers: () => {},
          all: () => [],
          values: () => [],
          run(query) {
            if (query === "BEGIN") active = true;
            if (query === "COMMIT") {
              active = remainsActive;
              throw cause;
            }
            if (query === "ROLLBACK") {
              rollbacks++;
              active = false;
            }
          },
          isTransactionActive: () => active,
          close: () => {},
          rawReturnsRunResult: true,
        }));
        const error = yield* sql.withTransaction(Effect.void).pipe(Effect.flip);
        assert.equal(error.cause, cause);
        assert.equal(active, false);
        assert.equal(rollbacks, remainsActive ? 1 : 0);
      }
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer)),
  );

  it.effect("cleans up connection state when COMMIT fails on a deferred foreign key", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* sql`CREATE TABLE parent(id INTEGER PRIMARY KEY)`;
      yield* sql`CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)`;

      const error = yield* sql
        .withTransaction(sql`INSERT INTO child(id, parent_id) VALUES (1, 999)`)
        .pipe(Effect.flip);
      assert.match(String(error.cause), /FOREIGN KEY constraint failed/i);

      // Connection mutex and SQLite transaction state must be clean for the next tx.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO parent(id) VALUES (1)`;
          yield* sql`INSERT INTO child(id, parent_id) VALUES (1, 1)`;
        }),
      );
      const rows = yield* sql<{ id: number }>`SELECT id FROM child`;
      assert.deepEqual(rows, [{ id: 1 }]);
    }).pipe(Effect.provide(SqliteClient.layerMemory())),
  );

  it.effect("handles waiter and in-flight transaction interruption without deadlocking", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE interrupt_probe(id INTEGER PRIMARY KEY)`;

      const f1Started = yield* Deferred.make<void>();
      const releaseF1 = yield* Deferred.make<void>();

      // Fiber 1 holds the transaction while Fiber 2 waits and gets interrupted, and Fiber 3 waits behind it.
      const f1 = yield* Effect.forkChild(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO interrupt_probe(id) VALUES (1)`;
            yield* Deferred.succeed(f1Started, undefined);
            yield* Deferred.await(releaseF1);
          }),
        ),
      );
      yield* Deferred.await(f1Started);

      const f2 = yield* Effect.forkChild(
        sql.withTransaction(sql`INSERT INTO interrupt_probe(id) VALUES (2)`),
      );
      const f3 = yield* Effect.forkChild(
        sql.withTransaction(sql`INSERT INTO interrupt_probe(id) VALUES (3)`),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(f2);
      yield* Deferred.succeed(releaseF1, undefined);
      yield* Fiber.join(f1);
      yield* Fiber.join(f3);

      // Interrupt an active transaction mid-flight: its write must roll back.
      const f4Started = yield* Deferred.make<void>();
      const f4 = yield* Effect.forkChild(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO interrupt_probe(id) VALUES (4)`;
            yield* Deferred.succeed(f4Started, undefined);
            yield* Effect.never;
          }),
        ),
      );
      yield* Deferred.await(f4Started);
      yield* Fiber.interrupt(f4);

      // Next transaction and standalone query must succeed cleanly.
      yield* sql.withTransaction(sql`INSERT INTO interrupt_probe(id) VALUES (5)`);
      const rows = yield* sql<{ id: number }>`SELECT id FROM interrupt_probe ORDER BY id`;
      assert.deepEqual(rows, [{ id: 1 }, { id: 3 }, { id: 5 }]);
    }).pipe(Effect.provide(SqliteClient.layerMemory())),
  );

  it.effect("serializes standalone queries behind active transactions", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE serial_probe(id INTEGER PRIMARY KEY)`;

      const txInserted = yield* Deferred.make<void>();
      const releaseTx = yield* Deferred.make<void>();

      const txFiber = yield* Effect.forkChild(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO serial_probe(id) VALUES (1)`;
              yield* Deferred.succeed(txInserted, undefined);
              yield* Deferred.await(releaseTx);
              return yield* Effect.fail("abort");
            }),
          )
          .pipe(Effect.ignore),
      );
      yield* Deferred.await(txInserted);

      // Start a standalone read while txFiber still holds the transaction, then let txFiber abort.
      const readFiber = yield* Effect.forkChild(sql<{ id: number }>`SELECT id FROM serial_probe`);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(releaseTx, undefined);

      const rows = yield* Fiber.join(readFiber);
      yield* Fiber.join(txFiber);
      assert.deepEqual(rows, []);
    }).pipe(Effect.provide(SqliteClient.layerMemory())),
  );

  it.effect("supports SafeIntegers toggling, fragments, >3 params, and reserve", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE rich(a INTEGER, b INTEGER, c INTEGER, d INTEGER, e TEXT)`;
      yield* sql`INSERT INTO rich VALUES (${1}, ${2}, ${3}, ${4}, ${"five"})`;

      const read = sql<{ a: number | bigint }>`SELECT a FROM rich WHERE b = ${2}`;
      const numRows = yield* read;
      assert.equal(typeof numRows[0]?.a, "number");

      const bigRows = yield* read.pipe(Effect.provideService(SqlClient.SafeIntegers, true));
      assert.equal(typeof bigRows[0]?.a, "bigint");
      assert.equal(bigRows[0]?.a, 1n);

      const numRowsAgain = yield* read;
      assert.equal(typeof numRowsAgain[0]?.a, "number");

      // Interpolated fast statement fragment inside another template.
      const cond = sql`c = ${3}`;
      const fragRows = yield* sql<{ e: string }>`SELECT e FROM rich WHERE ${cond}`;
      assert.deepEqual(fragRows, [{ e: "five" }]);

      // Reserved connection fails once its scope closes.
      const scope = yield* Scope.make();
      const reserved = yield* Scope.provide(sql.reserve, scope);
      const resRows = yield* reserved.execute("SELECT a FROM rich", [], undefined);
      assert.deepEqual(resRows, [{ a: 1 }]);
      yield* Scope.close(scope, Exit.void);
      const staleErr = yield* reserved
        .execute("SELECT a FROM rich", [], undefined)
        .pipe(Effect.flip);
      assert.match(String(staleErr.cause), /ended unexpectedly/i);
    }).pipe(Effect.provide(SqliteClient.layerMemory())),
  );

  it.effect("honors Statement.CurrentTransformer and custom Tracer spans", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE trace_probe(id INTEGER PRIMARY KEY)`;

      const seenStatements: Array<string> = [];
      const capture: Statement.Transformer = (statement) => {
        seenStatements.push(statement.compile()[0]);
        return Effect.succeed(statement);
      };
      yield* Effect.gen(function* () {
        yield* sql`INSERT INTO trace_probe(id) VALUES (${1})`;
        yield* sql.unsafe("SELECT id FROM trace_probe WHERE id = ?", [1]);
      }).pipe(Effect.provideService(Statement.CurrentTransformer, capture));
      assert.equal(seenStatements.length, 2);
      assert.include(seenStatements[0]!, "INSERT INTO trace_probe");
      assert.include(seenStatements[1]!, "SELECT id FROM trace_probe");

      const spanNames: Array<string> = [];
      const events: Array<string> = [];
      const customTracer = Tracer.make({
        span(options) {
          spanNames.push(options.name);
          const native = new Tracer.NativeSpan(options);
          const origEvent = native.event.bind(native);
          native.event = (name, startTime, attrs) => {
            events.push(name);
            origEvent(name, startTime, attrs);
          };
          return native;
        },
      });
      yield* sql
        .withTransaction(sql`INSERT INTO trace_probe(id) VALUES (${2})`)
        .pipe(Effect.provide(Layer.succeed(Tracer.Tracer, customTracer)));
      assert.include(spanNames, "sql.transaction");
      assert.include(spanNames, "sql.execute");
      assert.include(events, "db.transaction.commit");
    }).pipe(Effect.provide(SqliteClient.layerMemory())),
  );
});
