/**
 * Port of `@effect/sql-sqlite-node` that uses the native `node:sqlite`
 * bindings over the shared high-performance `sqliteEngine`.
 *
 * @module SqliteClient
 */
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

import * as Config from "effect/Config";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as ServiceMap from "effect/ServiceMap";
import * as Reactivity from "effect/unstable/reactivity/Reactivity";
import * as Client from "effect/unstable/sql/SqlClient";

import { makeSqliteClient, type SqliteDriverBackend } from "./sqliteEngine.ts";

const ATTR_DB_SYSTEM_NAME = "db.system.name";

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

function callAll(
  stmt: StatementSync,
  argc: number,
  p0: unknown,
  p1: unknown,
  p2: unknown,
  params: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<any> {
  switch (argc) {
    case 0:
      return stmt.all();
    case 1:
      return stmt.all(p0 as SQLInputValue);
    case 2:
      return stmt.all(p0 as SQLInputValue, p1 as SQLInputValue);
    case 3:
      return stmt.all(p0 as SQLInputValue, p1 as SQLInputValue, p2 as SQLInputValue);
    default:
      return stmt.all(...(params as ReadonlyArray<SQLInputValue>));
  }
}

function callRun(
  stmt: StatementSync,
  argc: number,
  p0: unknown,
  p1: unknown,
  p2: unknown,
  params: ReadonlyArray<unknown> | undefined,
): unknown {
  switch (argc) {
    case 0:
      return stmt.run();
    case 1:
      return stmt.run(p0 as SQLInputValue);
    case 2:
      return stmt.run(p0 as SQLInputValue, p1 as SQLInputValue);
    case 3:
      return stmt.run(p0 as SQLInputValue, p1 as SQLInputValue, p2 as SQLInputValue);
    default:
      return stmt.run(...(params as ReadonlyArray<SQLInputValue>));
  }
}

function createNodeBackend(db: DatabaseSync): SqliteDriverBackend<StatementSync> {
  const hasNativeIsTransaction = typeof db.isTransaction === "boolean";
  const isTransactionActive = hasNativeIsTransaction
    ? () => db.isTransaction
    : (probeIfNeeded: boolean) => {
        // Older supported Node versions (e.g. 23.11) lack `db.isTransaction`.
        // Probe only on failure or cleanup: BEGIN cannot nest, so a successful
        // probe owns an empty transaction that must be rolled back immediately.
        if (!probeIfNeeded) return true;
        try {
          db.exec("BEGIN DEFERRED");
        } catch (error) {
          if (
            error instanceof Error &&
            error.message === "cannot start a transaction within a transaction"
          ) {
            return true;
          }
          throw error;
        }
        db.exec("ROLLBACK");
        return false;
      };

  return {
    prepare: (sql) => db.prepare(sql),
    hasRows: (stmt) => stmt.columns().length > 0,
    setSafeIntegers: (stmt, enabled) => stmt.setReadBigInts(enabled),
    all: callAll,
    run: callRun,
    values(stmt, hasRows, argc, p0, p1, p2, params) {
      if (!hasRows) {
        callRun(stmt, argc, p0, p1, p2, params);
        return [];
      }
      stmt.setReturnArrays(true);
      try {
        return callAll(stmt, argc, p0, p1, p2, params) as unknown as ReadonlyArray<
          ReadonlyArray<unknown>
        >;
      } finally {
        stmt.setReturnArrays(false);
      }
    },
    isTransactionActive,
    close: () => db.close(),
    rawReturnsRunResult: true,
  };
}

const makeWithDatabase = (
  options: SqliteClientConfig,
  openDatabase: () => DatabaseSync,
): Effect.Effect<Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    yield* checkNodeSqliteCompat();

    const spanAttributes: ReadonlyArray<readonly [string, unknown]> = [
      ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
      [ATTR_DB_SYSTEM_NAME, "sqlite"],
    ];

    return yield* makeSqliteClient(() => createNodeBackend(openDatabase()), {
      prepareCacheSize: options.prepareCacheSize,
      spanAttributes,
      transformResultNames: options.transformResultNames,
      transformQueryNames: options.transformQueryNames,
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
    () =>
      new DatabaseSync(":memory:", {
        allowExtension: config.allowExtension ?? false,
      }),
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
