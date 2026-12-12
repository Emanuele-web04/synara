/**
 * Port of `@effect/sql-sqlite-node` that uses the native `node:sqlite`
 * bindings instead of `better-sqlite3`.
 *
 * @module SqliteClient
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";

import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { identity } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as ServiceMap from "effect/ServiceMap";
import * as Stream from "effect/Stream";
import * as Reactivity from "effect/unstable/reactivity/Reactivity";
import * as Client from "effect/unstable/sql/SqlClient";
import type { Connection } from "effect/unstable/sql/SqlConnection";
import { SqlError } from "effect/unstable/sql/SqlError";
import * as Statement from "effect/unstable/sql/Statement";

const ATTR_DB_SYSTEM_NAME = "db.system.name";
const TRANSACTION_ROLLBACK_SQL = "ROLLBACK /* Synara transaction cleanup */";
const rollbackSavepointSql = (name: string) =>
  `ROLLBACK TO SAVEPOINT ${name} /* Synara transaction cleanup */`;
const TRANSACTION_SAVEPOINT_ROLLBACK =
  /^ROLLBACK TO SAVEPOINT effect_sql_\d+ \/\* Synara transaction cleanup \*\/$/;
// Node 24.13 can reuse the old SELECT * column list in StatementSync.all() after
// SQLite recompiles the statement. Only known schema-stable commands stay cached;
// DDL, rollback and unknown prefixes (including comments) retire the cache.
const STABLE_STATEMENT =
  /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE|PRAGMA|BEGIN|COMMIT|END|SAVEPOINT|RELEASE)\b/i;

function readTransactionState(db: DatabaseSync): "active" | "rolled-back" | "unknown" {
  try {
    if (typeof db.isTransaction === "boolean") {
      return db.isTransaction ? "active" : "rolled-back";
    }

    // Older Node releases lack the autocommit getter. A deferred BEGIN in
    // an active transaction fails before ROLLBACK runs. Outside one, this
    // synchronously opens and closes an empty transaction without any writes.
    db.exec("BEGIN DEFERRED; ROLLBACK");
    return "rolled-back";
  } catch (cause) {
    return cause instanceof Error &&
      cause.message === "cannot start a transaction within a transaction"
      ? "active"
      : "unknown";
  }
}

export const TypeId: TypeId = "~local/sqlite-node/SqliteClient";

export type TypeId = "~local/sqlite-node/SqliteClient";

/**
 * SqliteClient - Effect service tag for the sqlite SQL client.
 */
export const SqliteClient = ServiceMap.Service<Client.SqlClient>(
  "synara/persistence/NodeSqliteClient",
);

export interface SqliteClientConfig {
  readonly filename: string;
  readonly readonly?: boolean | undefined;
  readonly allowExtension?: boolean | undefined;
  readonly prepareCacheSize?: number | undefined;
  readonly prepareCacheTTL?: Duration.Input | undefined;
  readonly spanAttributes?: Record<string, unknown> | undefined;
  readonly transformResultNames?: ((str: string) => string) | undefined;
  readonly transformQueryNames?: ((str: string) => string) | undefined;
}

export interface SqliteMemoryClientConfig extends Omit<
  SqliteClientConfig,
  "filename" | "readonly"
> {}

/**
 * Verify that the current Node.js version includes the `node:sqlite` APIs
 * used by `NodeSqliteClient` — specifically `StatementSync.columns()` (added
 * in Node 22.16.0 / 23.11.0).
 *
 * @see https://github.com/nodejs/node/pull/57490
 */
const checkNodeSqliteCompat = () => {
  const parts = process.versions.node.split(".").map(Number);
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const supported = (major === 22 && minor >= 16) || (major === 23 && minor >= 11) || major >= 24;

  if (!supported) {
    return Effect.die(
      `Node.js ${process.versions.node} is missing required node:sqlite APIs ` +
        `(StatementSync.columns). Upgrade to Node.js >=22.16, >=23.11, or >=24.`,
    );
  }
  return Effect.void;
};

const makeWithDatabase = (
  options: SqliteClientConfig,
  openDatabase: () => DatabaseSync,
): Effect.Effect<Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    yield* checkNodeSqliteCompat();

    const compiler = Statement.makeCompilerSqlite(options.transformQueryNames);
    const transformRows = options.transformResultNames
      ? Statement.defaultTransforms(options.transformResultNames).array
      : undefined;
    // The semaphore keeps this state with one outer transaction lease.
    let transactionFailure: { readonly error: SqlError; readonly rolledBack: boolean } | undefined;
    const requireActiveTransaction = Effect.suspend(() =>
      transactionFailure === undefined ? Effect.void : Effect.fail(transactionFailure.error),
    );

    const makeConnection = Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const db = openDatabase();
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => db.close()),
      );

      const statementError = (
        cause: unknown,
        message: string,
        driverRollback = false,
      ): SqlError => {
        const error = new SqlError({ cause, message });
        const fiber = Fiber.getCurrent();
        if (
          !driverRollback &&
          transactionFailure === undefined &&
          fiber &&
          ServiceMap.getOption(fiber.services, Client.TransactionConnection)._tag === "Some"
        ) {
          const state = readTransactionState(db);
          if (state !== "active")
            transactionFailure = { error, rolledBack: state === "rolled-back" };
        }
        return error;
      };

      const statementReaderCache = new WeakMap<StatementSync, boolean>();
      const hasRows = (statement: StatementSync): boolean => {
        const cached = statementReaderCache.get(statement);
        if (cached !== undefined) {
          return cached;
        }
        const value = statement.columns().length > 0;
        statementReaderCache.set(statement, value);
        return value;
      };

      const prepareCacheCapacity = options.prepareCacheSize ?? 512;
      const prepareCache = new Map<string, StatementSync>();
      const getPreparedStatement = (sql: string): Effect.Effect<StatementSync, SqlError> => {
        if (transactionFailure) return Effect.fail(transactionFailure.error);
        const cached = prepareCache.get(sql);
        if (cached !== undefined) {
          // Maintain LRU order when cache is near capacity.
          if (prepareCache.size >= prepareCacheCapacity) {
            prepareCache.delete(sql);
            prepareCache.set(sql, cached);
          }
          return Effect.succeed(cached);
        }
        try {
          const statement = db.prepare(sql);
          if (!STABLE_STATEMENT.test(sql)) {
            prepareCache.clear();
            return Effect.succeed(statement);
          }
          if (prepareCacheCapacity <= 0) return Effect.succeed(statement);
          if (prepareCache.size >= prepareCacheCapacity) {
            const oldestKey = prepareCache.keys().next().value;
            if (oldestKey !== undefined) {
              prepareCache.delete(oldestKey);
            }
          }
          prepareCache.set(sql, statement);
          return Effect.succeed(statement);
        } catch (cause) {
          return Effect.fail(statementError(cause, "Failed to prepare statement"));
        }
      };

      const prepareDirect = (
        sql: string,
        driverRollback: boolean,
      ): Effect.Effect<StatementSync, SqlError> => {
        if (transactionFailure && !driverRollback) return Effect.fail(transactionFailure.error);
        const cached = prepareCache.get(sql);
        if (cached !== undefined) {
          return Effect.succeed(cached);
        }
        try {
          const statement = db.prepare(sql);
          if (!STABLE_STATEMENT.test(sql)) prepareCache.clear();
          return Effect.succeed(statement);
        } catch (cause) {
          return Effect.fail(statementError(cause, "Failed to prepare statement", driverRollback));
        }
      };

      const runStatement = (
        statement: StatementSync,
        params: ReadonlyArray<unknown>,
        raw: boolean,
        driverRollback = false,
      ) =>
        Effect.withFiber<ReadonlyArray<any>, SqlError>((fiber) => {
          if (transactionFailure && !driverRollback) return Effect.fail(transactionFailure.error);
          statement.setReadBigInts(Boolean(ServiceMap.get(fiber.services, Client.SafeIntegers)));
          try {
            if (hasRows(statement)) {
              return Effect.succeed(statement.all(...(params as any)));
            }
            const result = statement.run(...(params as any));
            return Effect.succeed(raw ? (result as unknown as ReadonlyArray<any>) : []);
          } catch (cause) {
            return Effect.fail(
              statementError(cause, "Failed to execute statement", driverRollback),
            );
          }
        });

      const run = (sql: string, params: ReadonlyArray<unknown>, raw = false) =>
        Effect.flatMap(getPreparedStatement(sql), (s) => runStatement(s, params, raw));

      const runUnprepared = (
        sql: string,
        params: ReadonlyArray<unknown>,
        driverRollback: boolean,
      ) =>
        Effect.flatMap(prepareDirect(sql, driverRollback), (s) =>
          runStatement(s, params, false, driverRollback),
        );

      const runValues = (sql: string, params: ReadonlyArray<unknown>) =>
        Effect.acquireUseRelease(
          getPreparedStatement(sql),
          (statement) =>
            Effect.suspend(() => {
              if (transactionFailure) return Effect.fail(transactionFailure.error);
              try {
                if (hasRows(statement)) {
                  statement.setReturnArrays(true);
                  // Safe to cast to array after we've setReturnArrays(true)
                  return Effect.succeed(
                    statement.all(...(params as any)) as unknown as ReadonlyArray<
                      ReadonlyArray<unknown>
                    >,
                  );
                }
                statement.run(...(params as any));
                return Effect.succeed([]);
              } catch (cause) {
                return Effect.fail(statementError(cause, "Failed to execute statement"));
              }
            }),
          (statement) =>
            Effect.sync(() => {
              if (hasRows(statement)) {
                statement.setReturnArrays(false);
              }
            }),
        );

      return identity<Connection>({
        execute(sql, params, rowTransform) {
          return rowTransform ? Effect.map(run(sql, params), rowTransform) : run(sql, params);
        },
        executeRaw(sql, params) {
          return run(sql, params, true);
        },
        executeValues(sql, params) {
          return runValues(sql, params);
        },
        executeUnprepared(sql, params, rowTransform) {
          const driverRollback =
            sql === TRANSACTION_ROLLBACK_SQL || TRANSACTION_SAVEPOINT_ROLLBACK.test(sql);
          const effect = Effect.suspend(() =>
            driverRollback && transactionFailure?.rolledBack
              ? Effect.succeed([])
              : runUnprepared(sql, params ?? [], driverRollback),
          );
          // SQLite can roll back on a statement error. Only Effect's cleanup
          // should accept that already-rolled-back state so the statement's
          // original error survives and caller-issued SQL still reports errors.
          const result =
            sql === TRANSACTION_ROLLBACK_SQL
              ? effect.pipe(
                  Effect.catchTag("SqlError", (error) =>
                    error.cause instanceof Error &&
                    /^cannot rollback - no transaction is active$/i.test(error.cause.message)
                      ? Effect.succeed([])
                      : Effect.fail(error),
                  ),
                )
              : effect;
          return rowTransform ? Effect.map(result, rowTransform) : result;
        },
        executeStream(_sql, _params) {
          return Stream.die("executeStream not implemented");
        },
      });
    });

    const semaphore = yield* Semaphore.make(1);
    const connection = yield* makeConnection;

    const acquirer = semaphore.withPermits(1)(Effect.succeed(connection));
    const transactionAcquirer = Effect.uninterruptibleMask((restore) => {
      const fiber = Fiber.getCurrent()!;
      const scope = ServiceMap.getUnsafe(fiber.services, Scope.Scope);
      return Effect.as(
        Effect.tap(restore(semaphore.take(1)), () =>
          Scope.addFinalizer(
            scope,
            Effect.sync(() => {
              transactionFailure = undefined;
            }).pipe(Effect.andThen(semaphore.release(1))),
          ),
        ),
        connection,
      );
    });

    const client = yield* Client.make({
      acquirer,
      compiler,
      transactionAcquirer,
      rollback: TRANSACTION_ROLLBACK_SQL,
      rollbackSavepoint: rollbackSavepointSql,
      spanAttributes: [
        ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
        [ATTR_DB_SYSTEM_NAME, "sqlite"],
      ],
      transformRows,
    });
    const withTransaction = client.withTransaction;
    return Object.assign(client, {
      withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        withTransaction(effect.pipe(Effect.tap(() => requireActiveTransaction))),
    });
  });

const make = (
  options: SqliteClientConfig,
): Effect.Effect<Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> =>
  makeWithDatabase(
    options,
    () =>
      new DatabaseSync(options.filename, {
        readOnly: options.readonly ?? false,
        allowExtension: options.allowExtension ?? false,
      }),
  );

const makeMemory = (
  config: SqliteMemoryClientConfig = {},
): Effect.Effect<Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> =>
  makeWithDatabase(
    {
      ...config,
      filename: ":memory:",
      readonly: false,
    },
    () => {
      const database = new DatabaseSync(":memory:", {
        allowExtension: config.allowExtension ?? false,
      });
      return database;
    },
  );

export const layerConfig = (
  config: Config.Wrap<SqliteClientConfig>,
): Layer.Layer<Client.SqlClient, Config.ConfigError> =>
  Layer.effectServices(
    Config.unwrap(config)
      .asEffect()
      .pipe(
        Effect.flatMap(make),
        Effect.map((client) =>
          ServiceMap.make(SqliteClient, client).pipe(ServiceMap.add(Client.SqlClient, client)),
        ),
      ),
  ).pipe(Layer.provide(Reactivity.layer));

export const layer = (config: SqliteClientConfig): Layer.Layer<Client.SqlClient> =>
  Layer.effectServices(
    Effect.map(make(config), (client) =>
      ServiceMap.make(SqliteClient, client).pipe(ServiceMap.add(Client.SqlClient, client)),
    ),
  ).pipe(Layer.provide(Reactivity.layer));

export const layerMemory = (config: SqliteMemoryClientConfig = {}): Layer.Layer<Client.SqlClient> =>
  Layer.effectServices(
    Effect.map(makeMemory(config), (client) =>
      ServiceMap.make(SqliteClient, client).pipe(ServiceMap.add(Client.SqlClient, client)),
    ),
  ).pipe(Layer.provide(Reactivity.layer));
