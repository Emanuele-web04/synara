/**
 * Native `bun:sqlite` client built on the shared high-performance
 * `sqliteEngine`, eliminating the `@effect/sql-sqlite-bun` dependency patch
 * and matching `NodeSqliteClient` transaction safety and performance.
 *
 * @module BunSqliteClient
 */
import { Database, type Statement as BunStatement } from "bun:sqlite";

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as ServiceMap from "effect/ServiceMap";
import * as Reactivity from "effect/unstable/reactivity/Reactivity";
import * as Client from "effect/unstable/sql/SqlClient";

import { makeSqliteClient, type SqliteDriverBackend } from "./sqliteEngine.ts";

const ATTR_DB_SYSTEM_NAME = "db.system.name";

export const TypeId: TypeId = "~local/sqlite-bun/SqliteClient";

export type TypeId = "~local/sqlite-bun/SqliteClient";

export const SqliteClient = ServiceMap.Service<Client.SqlClient>(
  "synara/persistence/BunSqliteClient",
);

export interface BunSqliteClientConfig {
  readonly filename: string;
  readonly readonly?: boolean | undefined;
  readonly readwrite?: boolean | undefined;
  readonly create?: boolean | undefined;
  readonly disableWAL?: boolean | undefined;
  readonly prepareCacheSize?: number | undefined;
  readonly spanAttributes?: Record<string, unknown> | undefined;
  readonly transformResultNames?: ((str: string) => string) | undefined;
  readonly transformQueryNames?: ((str: string) => string) | undefined;
}

type BunStatementWithSafeIntegers = BunStatement<any, any> & {
  safeIntegers?: (enabled?: boolean) => void;
};

function callAll(
  stmt: BunStatementWithSafeIntegers,
  argc: number,
  p0: unknown,
  p1: unknown,
  p2: unknown,
  params: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<any> {
  let rows: ReadonlyArray<any> | null | undefined;
  switch (argc) {
    case 0:
      rows = stmt.all();
      break;
    case 1:
      rows = stmt.all(p0 as any);
      break;
    case 2:
      rows = stmt.all(p0 as any, p1 as any);
      break;
    case 3:
      rows = stmt.all(p0 as any, p1 as any, p2 as any);
      break;
    default:
      rows = stmt.all(...(params as Array<any>));
      break;
  }
  return rows ?? [];
}

function callRun(
  stmt: BunStatementWithSafeIntegers,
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
      return stmt.run(p0 as any);
    case 2:
      return stmt.run(p0 as any, p1 as any);
    case 3:
      return stmt.run(p0 as any, p1 as any, p2 as any);
    default:
      return stmt.run(...(params as Array<any>));
  }
}

function callValues(
  stmt: BunStatementWithSafeIntegers,
  hasRows: boolean,
  argc: number,
  p0: unknown,
  p1: unknown,
  p2: unknown,
  params: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<ReadonlyArray<unknown>> {
  if (!hasRows) {
    callRun(stmt, argc, p0, p1, p2, params);
    return [];
  }
  let rows: ReadonlyArray<ReadonlyArray<unknown>> | null | undefined;
  switch (argc) {
    case 0:
      rows = stmt.values();
      break;
    case 1:
      rows = stmt.values(p0 as any);
      break;
    case 2:
      rows = stmt.values(p0 as any, p1 as any);
      break;
    case 3:
      rows = stmt.values(p0 as any, p1 as any, p2 as any);
      break;
    default:
      rows = stmt.values(...(params as Array<any>));
      break;
  }
  return rows ?? [];
}

function createBunBackend(db: Database): SqliteDriverBackend<BunStatementWithSafeIntegers> {
  return {
    prepare: (sql) => db.prepare(sql) as BunStatementWithSafeIntegers,
    hasRows: (stmt) => stmt.columnNames.length > 0,
    setSafeIntegers: (stmt, enabled) => {
      stmt.safeIntegers?.(enabled);
    },
    all: callAll,
    run: callRun,
    values: callValues,
    finalize: (stmt) => {
      stmt.finalize();
    },
    isTransactionActive: () => db.inTransaction,
    close: () => db.close(),
    rawReturnsRunResult: false,
  };
}

export const make = (
  options: BunSqliteClientConfig,
): Effect.Effect<Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> => {
  const spanAttributes: ReadonlyArray<readonly [string, unknown]> = [
    ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
    [ATTR_DB_SYSTEM_NAME, "sqlite"],
  ];

  return makeSqliteClient(
    () => {
      const db = new Database(options.filename, {
        ...(options.readonly !== undefined ? { readonly: options.readonly } : {}),
        readwrite: options.readwrite ?? true,
        create: options.create ?? true,
      });
      if (options.disableWAL !== true) {
        db.run("PRAGMA journal_mode = WAL;");
      }
      return createBunBackend(db);
    },
    {
      prepareCacheSize: options.prepareCacheSize,
      spanAttributes,
      transformResultNames: options.transformResultNames,
      transformQueryNames: options.transformQueryNames,
    },
  );
};

export const layerConfig = (
  config: Config.Wrap<BunSqliteClientConfig>,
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

export const layer = (config: BunSqliteClientConfig): Layer.Layer<Client.SqlClient> =>
  Layer.effectServices(
    Effect.map(make(config), (client) =>
      ServiceMap.make(SqliteClient, client).pipe(ServiceMap.add(Client.SqlClient, client)),
    ),
  ).pipe(Layer.provide(Reactivity.layer));
