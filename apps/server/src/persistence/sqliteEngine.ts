/**
 * Shared high-performance SQLite execution and transaction engine for Node
 * (`node:sqlite`) and Bun (`bun:sqlite`).
 *
 * Design principles:
 * - Both `node:sqlite` and `bun:sqlite` execute synchronously in a single JS
 *   turn. Checking transaction state, executing a statement, catching errors,
 *   and recording an automatic SQLite rollback therefore happen atomically
 *   without per-statement latches, `Effect.suspend`, or `Effect.onExit`.
 * - Normal successful DML/SELECT statements incur zero C++ `isTransaction`
 *   checks; transaction liveness is probed only on the error path or after
 *   statements that can end a transaction without throwing (e.g. `ROLLBACK`,
 *   `COMMIT`, `END`, `PRAGMA`, or unrecognised SQL prefixes).
 * - Transaction control statements (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`,
 *   `ROLLBACK TO SAVEPOINT`) are prepared once per connection and reused.
 * - Simple tagged-template queries cache their compiled SQL and prepared
 *   statement handle per `TemplateStringsArray` call site, avoid parameter
 *   array allocations for 0–3 bind arguments, and evaluate in a single Effect
 *   fiber step when no custom `Tracer` or `CurrentTransformer` is active.
 */
import { Clock } from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as ServiceMap from "effect/ServiceMap";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as Reactivity from "effect/unstable/reactivity/Reactivity";
import * as Client from "effect/unstable/sql/SqlClient";
import type { Connection } from "effect/unstable/sql/SqlConnection";
import { SqlError } from "effect/unstable/sql/SqlError";
import * as Statement from "effect/unstable/sql/Statement";

const SQL_CLIENT_TYPE_ID = "~effect/sql/SqlClient" as const;
const FRAGMENT_TYPE_ID = "~effect/sql/Fragment" as const;
const EFFECT_EVALUATE_KEY = "~effect/Effect/evaluate" as const;

const TRANSACTION_CONNECTION_KEY = Client.TransactionConnection.key;
const SAFE_INTEGERS_KEY = Client.SafeIntegers.key;
const CURRENT_TRANSFORMER_KEY = Statement.CurrentTransformer.key;
const TRACER_KEY = Tracer.Tracer.key;

const EMPTY_PARAMS: ReadonlyArray<unknown> = Object.freeze([]);
const EMPTY_DML_ROWS: ReadonlyArray<never> = Object.freeze([]);
const EMPTY_DML_SUCCESS: Effect.Effect<ReadonlyArray<never>, never> = Effect.succeed(
  EMPTY_DML_ROWS,
);

// Node 24.13 can reuse a stale SELECT * column list after SQLite recompiles a
// statement across DDL/rollback. Only cache known schema-stable prefixes; DDL,
// rollback, comments, and unknown prefixes invalidate the prepared cache.
const SCHEMA_STABLE_SQL =
  /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE|PRAGMA|BEGIN|COMMIT|END|SAVEPOINT|RELEASE)\b/i;

// Statements that can never end a `BEGIN`-opened SQLite transaction on success.
// Any other statement (COMMIT, END, ROLLBACK, PRAGMA, comments, unknown) checks
// `isTransactionActive(true)` after succeeding inside a transaction.
const SAFE_NON_TX_ENDING_SQL =
  /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE|SAVEPOINT|RELEASE)\b/i;

const EXEC_MODE_DEFAULT = 0;
const EXEC_MODE_WITHOUT_TRANSFORM = 1;
const EXEC_MODE_RAW = 2;
const EXEC_MODE_VALUES = 3;
const EXEC_MODE_UNPREPARED = 4;

type ExecMode =
  | typeof EXEC_MODE_DEFAULT
  | typeof EXEC_MODE_WITHOUT_TRANSFORM
  | typeof EXEC_MODE_RAW
  | typeof EXEC_MODE_VALUES
  | typeof EXEC_MODE_UNPREPARED;

export interface SqliteDriverBackend<S> {
  readonly prepare: (sql: string) => S;
  readonly hasRows: (stmt: S) => boolean;
  readonly setSafeIntegers: (stmt: S, enabled: boolean) => void;
  readonly all: (
    stmt: S,
    argc: number,
    p0: unknown,
    p1: unknown,
    p2: unknown,
    params: ReadonlyArray<unknown> | undefined,
  ) => ReadonlyArray<any>;
  readonly run: (
    stmt: S,
    argc: number,
    p0: unknown,
    p1: unknown,
    p2: unknown,
    params: ReadonlyArray<unknown> | undefined,
  ) => unknown;
  readonly values: (
    stmt: S,
    hasRows: boolean,
    argc: number,
    p0: unknown,
    p1: unknown,
    p2: unknown,
    params: ReadonlyArray<unknown> | undefined,
  ) => ReadonlyArray<ReadonlyArray<unknown>>;
  readonly finalize?: ((stmt: S) => void) | undefined;
  readonly isTransactionActive: (probeIfNeeded: boolean) => boolean;
  readonly close: () => void;
  readonly rawReturnsRunResult: boolean;
}

export interface SqliteEngineOptions {
  readonly prepareCacheSize?: number | undefined;
  readonly spanAttributes?: ReadonlyArray<readonly [string, unknown]> | undefined;
  readonly transformResultNames?: ((str: string) => string) | undefined;
  readonly transformQueryNames?: ((str: string) => string) | undefined;
}

interface PreparedEntry<S> {
  readonly stmt: S;
  readonly hasRows: boolean;
  readonly mayEndTransaction: boolean;
  readonly cached: boolean;
  safeIntegers: boolean;
}

interface CompiledTemplate<S> {
  readonly sqlText: string;
  entry: PreparedEntry<S> | undefined;
  epoch: number;
}

interface MutexWaiter {
  cancelled: boolean;
  resume: () => void;
}

/**
 * Single-connection FIFO mutex with a zero-allocation uncontended fast path.
 * Standalone queries skip acquisition completely while unlocked because SQLite
 * execution is synchronous and cannot yield mid-statement.
 */
class SqliteMutex {
  locked = false;
  private readonly waiters: Array<MutexWaiter | undefined> = [];
  private head = 0;

  enqueue(waiter: MutexWaiter): void {
    this.waiters.push(waiter);
  }

  release(): void {
    while (this.head < this.waiters.length) {
      const waiter = this.waiters[this.head]!;
      this.waiters[this.head] = undefined;
      this.head++;
      if (this.head === this.waiters.length) {
        this.waiters.length = 0;
        this.head = 0;
      }
      if (!waiter.cancelled) {
        // Ownership transfers directly to the resumed waiter while `locked` remains true.
        waiter.resume();
        return;
      }
    }
    this.locked = false;
  }

  /**
   * Interrupt-safe contended acquisition. Must be invoked inside an
   * `Effect.uninterruptibleMask` with `restore` so cancellation after direct
   * handoff releases the lock immediately without leaking ownership.
   */
  acquireRestored(restore: <A, E, R>(eff: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>) {
    let acquired = false;
    const wait = Effect.callback<void>((resume) => {
      if (!this.locked) {
        this.locked = true;
        acquired = true;
        resume(Effect.void);
        return;
      }
      const waiter: MutexWaiter = {
        cancelled: false,
        resume: () => {
          acquired = true;
          resume(Effect.void);
        },
      };
      this.enqueue(waiter);
      return Effect.sync(() => {
        waiter.cancelled = true;
        if (acquired) {
          acquired = false;
          this.release();
        }
      });
    });
    return Effect.onExitPrimitive(
      restore(wait),
      (exit) => {
        if (Exit.isFailure(exit) && acquired) {
          acquired = false;
          this.release();
        }
        return undefined;
      },
      false,
    );
  }
}

const unexpectedEndError = () =>
  new SqlError({ cause: new Error("SQLite transaction ended unexpectedly") });

function isSimpleParam(arg: unknown): boolean {
  if (arg === null || typeof arg !== "object") return true;
  if (FRAGMENT_TYPE_ID in arg) return false;
  if ("_tag" in arg) {
    switch ((arg as { readonly _tag?: unknown })._tag) {
      case "Literal":
      case "Parameter":
      case "ArrayHelper":
      case "RecordInsertHelper":
      case "RecordUpdateHelper":
      case "RecordUpdateHelperSingle":
      case "Identifier":
      case "Custom":
        return false;
    }
  }
  return true;
}

function buildTemplateSql(strings: TemplateStringsArray): string {
  const len = strings.length;
  if (len === 1) return strings[0]!;
  if (len === 2) return `${strings[0]!}?${strings[1]!}`;
  if (len === 3) return `${strings[0]!}?${strings[1]!}?${strings[2]!}`;
  let out = strings[0]!;
  for (let i = 1; i < len; i++) {
    out += `?${strings[i]!}`;
  }
  return out;
}

function materializeParams(
  argc: number,
  p0: unknown,
  p1: unknown,
  p2: unknown,
  params: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<unknown> {
  if (params !== undefined) return params;
  switch (argc) {
    case 0:
      return EMPTY_PARAMS;
    case 1:
      return [p0];
    case 2:
      return [p0, p1];
    case 3:
      return [p0, p1, p2];
    default:
      return EMPTY_PARAMS;
  }
}

function buildLazySegments(
  strings: TemplateStringsArray | undefined,
  sqlText: string,
  params: ReadonlyArray<unknown>,
): ReadonlyArray<Statement.Segment> {
  if (strings === undefined) {
    return [Statement.literal(sqlText, params as ReadonlyArray<any>)];
  }
  const segments: Array<Statement.Segment> = [];
  if (strings[0]!.length > 0) {
    segments.push(Statement.literal(strings[0]!));
  }
  for (let i = 0; i < params.length; i++) {
    segments.push(Statement.parameter(params[i] as any));
    const next = strings[i + 1]!;
    if (next.length > 0) {
      segments.push(Statement.literal(next));
    }
  }
  return segments;
}

// Probe once at module load whether Effect 4 exposes the standard Effect prototype
// with `~effect/Effect/evaluate` so our fast statement and transaction effects can
// execute in 1 fiber step while keeping a 100% public fallback if Effect changes.
const WITH_FIBER_SAMPLE = Effect.withFiber(() => Effect.void);
const EFFECT_PROTO = Object.getPrototypeOf(WITH_FIBER_SAMPLE) as Record<string, unknown>;
const SUPPORTS_DIRECT_EVALUATE = typeof EFFECT_PROTO[EFFECT_EVALUATE_KEY] === "function";

/**
 * Single monomorphic connection/transaction object allocated once per outer
 * transaction (zero per-transaction method closures) or reservation.
 */
class SqliteConnectionHandle<S> implements Connection {
  readonly _owner: SqliteRuntime<S>;
  readonly _isTransaction: boolean;
  readonly _isReserved: boolean;
  closed = false;
  failure: SqlError | undefined = undefined;

  constructor(owner: SqliteRuntime<S>, isTransaction: boolean, isReserved: boolean) {
    this._owner = owner;
    this._isTransaction = isTransaction;
    this._isReserved = isReserved;
  }

  private execMode(
    mode: ExecMode,
    sql: string,
    params: ReadonlyArray<unknown> | undefined,
    rowTransform: ((rows: ReadonlyArray<any>) => ReadonlyArray<any>) | undefined,
  ): Effect.Effect<any, SqlError> {
    return Effect.withFiber((fiber) => {
      if (this._isReserved && this.closed) {
        return Effect.fail(unexpectedEndError());
      }
      const safeIntegers = fiber.services.mapUnsafe.get(SAFE_INTEGERS_KEY) === true;
      const bindParams = params ?? EMPTY_PARAMS;
      const argc = bindParams.length;
      const p0 = argc > 0 ? bindParams[0] : undefined;
      const p1 = argc > 1 ? bindParams[1] : undefined;
      const p2 = argc > 2 ? bindParams[2] : undefined;
      const tx = this._isTransaction ? this : undefined;
      if (tx !== undefined || this._isReserved || !this._owner.mutex.locked) {
        return this._owner.executeSync(
          tx,
          mode,
          sql,
          undefined,
          argc,
          p0,
          p1,
          p2,
          argc > 3 ? bindParams : undefined,
          safeIntegers,
          rowTransform,
        );
      }
      return this._owner.executeStandaloneContended(
        mode,
        sql,
        undefined,
        argc,
        p0,
        p1,
        p2,
        argc > 3 ? bindParams : undefined,
        safeIntegers,
        rowTransform,
      );
    });
  }

  execute(
    sql: string,
    params: ReadonlyArray<unknown>,
    rowTransform: (<A extends object>(rows: ReadonlyArray<A>) => ReadonlyArray<A>) | undefined,
  ) {
    return this.execMode(
      rowTransform !== undefined ? EXEC_MODE_DEFAULT : EXEC_MODE_WITHOUT_TRANSFORM,
      sql,
      params,
      rowTransform,
    );
  }

  executeRaw(sql: string, params: ReadonlyArray<unknown>) {
    return this.execMode(EXEC_MODE_RAW, sql, params, undefined);
  }

  executeValues(sql: string, params: ReadonlyArray<unknown>) {
    return this.execMode(EXEC_MODE_VALUES, sql, params, undefined);
  }

  executeUnprepared(
    sql: string,
    params: ReadonlyArray<unknown>,
    rowTransform: (<A extends object>(rows: ReadonlyArray<A>) => ReadonlyArray<A>) | undefined,
  ) {
    return this.execMode(EXEC_MODE_UNPREPARED, sql, params, rowTransform);
  }

  executeStream(_sql: string, _params: ReadonlyArray<unknown>) {
    return Stream.die("executeStream not implemented");
  }
}

class SqliteRuntime<S> {
  readonly backend: SqliteDriverBackend<S>;
  readonly mutex = new SqliteMutex();
  readonly compiler: Statement.Compiler;
  readonly spanAttributes: ReadonlyArray<readonly [string, unknown]>;
  readonly transformRows: ((rows: ReadonlyArray<any>) => ReadonlyArray<any>) | undefined;
  readonly baseStatement: Statement.Constructor;
  readonly baseStatementNoTransform: Statement.Constructor;
  readonly standaloneConnection: SqliteConnectionHandle<S>;

  private readonly prepareCacheCapacity: number;
  private readonly prepareCache = new Map<string, PreparedEntry<S>>();
  private readonly templateCache = new WeakMap<TemplateStringsArray, CompiledTemplate<S>>();
  private lastStrings: TemplateStringsArray | undefined = undefined;
  private lastTemplate: CompiledTemplate<S> | undefined = undefined;
  private schemaEpoch = 0;

  // Lazily prepared reusable transaction-control statements (0 prepare calls after warmup).
  private beginStmt: S | undefined;
  private commitStmt: S | undefined;
  private rollbackStmt: S | undefined;
  private readonly savepointStmts = new Map<number, S>();
  private readonly rollbackSavepointStmts = new Map<number, S>();

  constructor(
    backend: SqliteDriverBackend<S>,
    compiler: Statement.Compiler,
    spanAttributes: ReadonlyArray<readonly [string, unknown]>,
    transformRows: ((rows: ReadonlyArray<any>) => ReadonlyArray<any>) | undefined,
    prepareCacheCapacity: number,
  ) {
    this.backend = backend;
    this.compiler = compiler;
    this.spanAttributes = spanAttributes;
    this.transformRows = transformRows;
    this.prepareCacheCapacity = prepareCacheCapacity;
    this.standaloneConnection = new SqliteConnectionHandle(this, false, false);

    const getConnection = Effect.withFiber<Connection, SqlError>((fiber) => {
      const txEntry = fiber.services.mapUnsafe.get(TRANSACTION_CONNECTION_KEY) as
        | readonly [Connection, number]
        | undefined;
      if (txEntry !== undefined) {
        return Effect.succeed(txEntry[0]);
      }
      if (!this.mutex.locked) {
        return Effect.succeed(this.standaloneConnection);
      }
      return Effect.uninterruptibleMask((restore) =>
        Effect.as(
          Effect.tap(this.mutex.acquireRestored(restore), () =>
            Effect.sync(() => this.mutex.release()),
          ),
          this.standaloneConnection,
        ),
      );
    });

    this.baseStatement = Statement.make(getConnection, compiler, spanAttributes, transformRows);
    this.baseStatementNoTransform =
      transformRows === undefined
        ? this.baseStatement
        : Statement.make(getConnection, compiler.withoutTransform, spanAttributes, undefined);
  }

  private invalidatePreparedCache(): void {
    if (this.prepareCache.size > 0) {
      if (this.backend.finalize !== undefined) {
        for (const entry of this.prepareCache.values()) {
          this.backend.finalize(entry.stmt);
        }
      }
      this.prepareCache.clear();
    }
    this.schemaEpoch++;
  }

  close(): void {
    if (this.backend.finalize !== undefined) {
      if (this.beginStmt !== undefined) this.backend.finalize(this.beginStmt);
      if (this.commitStmt !== undefined) this.backend.finalize(this.commitStmt);
      if (this.rollbackStmt !== undefined) this.backend.finalize(this.rollbackStmt);
      for (const stmt of this.savepointStmts.values()) this.backend.finalize(stmt);
      for (const stmt of this.rollbackSavepointStmts.values()) this.backend.finalize(stmt);
    }
    this.beginStmt = undefined;
    this.commitStmt = undefined;
    this.rollbackStmt = undefined;
    this.savepointStmts.clear();
    this.rollbackSavepointStmts.clear();
    this.invalidatePreparedCache();
    this.backend.close();
  }

  private getBeginStmt(): S {
    let stmt = this.beginStmt;
    if (stmt === undefined) {
      stmt = this.backend.prepare("BEGIN");
      this.beginStmt = stmt;
    }
    return stmt;
  }

  private getCommitStmt(): S {
    let stmt = this.commitStmt;
    if (stmt === undefined) {
      stmt = this.backend.prepare("COMMIT");
      this.commitStmt = stmt;
    }
    return stmt;
  }

  private getRollbackStmt(): S {
    let stmt = this.rollbackStmt;
    if (stmt === undefined) {
      stmt = this.backend.prepare("ROLLBACK");
      this.rollbackStmt = stmt;
    }
    return stmt;
  }

  private getSavepointStmt(depth: number): S {
    let stmt = this.savepointStmts.get(depth);
    if (stmt === undefined) {
      stmt = this.backend.prepare(`SAVEPOINT effect_sql_${depth}`);
      if (depth <= 16) this.savepointStmts.set(depth, stmt);
    }
    return stmt;
  }

  private getRollbackSavepointStmt(depth: number): S {
    let stmt = this.rollbackSavepointStmts.get(depth);
    if (stmt === undefined) {
      stmt = this.backend.prepare(`ROLLBACK TO SAVEPOINT effect_sql_${depth}`);
      if (depth <= 16) this.rollbackSavepointStmts.set(depth, stmt);
    }
    return stmt;
  }

  getTemplate(strings: TemplateStringsArray): CompiledTemplate<S> {
    if (strings === this.lastStrings) {
      return this.lastTemplate!;
    }
    let tpl = this.templateCache.get(strings);
    if (tpl === undefined) {
      tpl = {
        sqlText: buildTemplateSql(strings),
        entry: undefined,
        epoch: -1,
      };
      this.templateCache.set(strings, tpl);
    }
    this.lastStrings = strings;
    this.lastTemplate = tpl;
    return tpl;
  }

  private prepareEntry(sql: string, allowCache: boolean): PreparedEntry<S> {
    if (allowCache) {
      const cached = this.prepareCache.get(sql);
      if (cached !== undefined) {
        if (this.prepareCache.size >= this.prepareCacheCapacity) {
          this.prepareCache.delete(sql);
          this.prepareCache.set(sql, cached);
        }
        return cached;
      }
    }

    const stmt = this.backend.prepare(sql);
    const schemaStable = SCHEMA_STABLE_SQL.test(sql);
    const hasRows = this.backend.hasRows(stmt);
    const mayEndTransaction = !SAFE_NON_TX_ENDING_SQL.test(sql);

    if (!schemaStable) {
      this.invalidatePreparedCache();
      return {
        stmt,
        hasRows,
        mayEndTransaction: true,
        cached: false,
        safeIntegers: false,
      };
    }

    if (!allowCache || this.prepareCacheCapacity <= 0) {
      return {
        stmt,
        hasRows,
        mayEndTransaction,
        cached: false,
        safeIntegers: false,
      };
    }

    if (this.prepareCache.size >= this.prepareCacheCapacity) {
      const oldestKey = this.prepareCache.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.prepareCache.get(oldestKey);
        this.prepareCache.delete(oldestKey);
        if (evicted !== undefined && this.backend.finalize !== undefined) {
          this.backend.finalize(evicted.stmt);
        }
        this.schemaEpoch++;
      }
    }

    const entry: PreparedEntry<S> = {
      stmt,
      hasRows,
      mayEndTransaction,
      cached: true,
      safeIntegers: false,
    };
    this.prepareCache.set(sql, entry);
    return entry;
  }

  /**
   * Core atomic synchronous execution path.
   * Checking `tx.failure`/`tx.closed`, stepping SQLite, and capturing an
   * automatic rollback into `tx.failure` execute in one uninterrupted JS turn.
   */
  executeSync(
    tx: SqliteConnectionHandle<S> | undefined,
    mode: ExecMode,
    sql: string,
    tpl: CompiledTemplate<S> | undefined,
    argc: number,
    p0: unknown,
    p1: unknown,
    p2: unknown,
    params: ReadonlyArray<unknown> | undefined,
    safeIntegers: boolean,
    transformRows: ((rows: ReadonlyArray<any>) => ReadonlyArray<any>) | undefined,
  ): Effect.Effect<any, SqlError> {
    if (tx !== undefined) {
      if (tx.failure !== undefined) return Effect.fail(tx.failure);
      if (tx.closed) {
        tx.failure = unexpectedEndError();
        return Effect.fail(tx.failure);
      }
    }

    let entry: PreparedEntry<S>;
    if (
      tpl !== undefined &&
      mode !== EXEC_MODE_UNPREPARED &&
      tpl.epoch === this.schemaEpoch &&
      tpl.entry !== undefined
    ) {
      entry = tpl.entry;
    } else {
      try {
        entry = this.prepareEntry(sql, mode !== EXEC_MODE_UNPREPARED);
      } catch (cause) {
        const err = new SqlError({ cause, message: "Failed to prepare statement" });
        if (tx !== undefined && tx.failure === undefined && !tx.closed) {
          if (!this.backend.isTransactionActive(true)) {
            tx.failure = err;
          }
        }
        return Effect.fail(err);
      }
      if (tpl !== undefined && mode !== EXEC_MODE_UNPREPARED && entry.cached) {
        tpl.entry = entry;
        tpl.epoch = this.schemaEpoch;
      }
    }

    try {
      if (entry.safeIntegers !== safeIntegers) {
        this.backend.setSafeIntegers(entry.stmt, safeIntegers);
        entry.safeIntegers = safeIntegers;
      }

      let result: unknown;
      let isEmptyDml = false;
      if (mode === EXEC_MODE_DEFAULT) {
        if (entry.hasRows) {
          const rows = this.backend.all(entry.stmt, argc, p0, p1, p2, params);
          result = transformRows !== undefined ? transformRows(rows) : rows;
        } else {
          this.backend.run(entry.stmt, argc, p0, p1, p2, params);
          isEmptyDml = true;
        }
      } else if (mode === EXEC_MODE_VALUES) {
        result = this.backend.values(entry.stmt, entry.hasRows, argc, p0, p1, p2, params);
      } else if (mode === EXEC_MODE_RAW) {
        if (entry.hasRows) {
          result = this.backend.all(entry.stmt, argc, p0, p1, p2, params);
        } else {
          const runResult = this.backend.run(entry.stmt, argc, p0, p1, p2, params);
          if (this.backend.rawReturnsRunResult) {
            result = runResult;
          } else {
            isEmptyDml = true;
          }
        }
      } else if (entry.hasRows) {
        const rows = this.backend.all(entry.stmt, argc, p0, p1, p2, params);
        result =
          transformRows !== undefined && mode !== EXEC_MODE_WITHOUT_TRANSFORM
            ? transformRows(rows)
            : rows;
      } else {
        this.backend.run(entry.stmt, argc, p0, p1, p2, params);
        isEmptyDml = true;
      }

      if (tx !== undefined && entry.mayEndTransaction && !tx.closed) {
        if (!this.backend.isTransactionActive(true)) {
          tx.failure = unexpectedEndError();
        }
      }

      return isEmptyDml ? EMPTY_DML_SUCCESS : Effect.succeed(result);
    } catch (cause) {
      const err = new SqlError({ cause, message: "Failed to execute statement" });
      if (tx !== undefined && tx.failure === undefined && !tx.closed) {
        if (!this.backend.isTransactionActive(true)) {
          tx.failure = err;
        }
      }
      return Effect.fail(err);
    } finally {
      if (!entry.cached && this.backend.finalize !== undefined) {
        this.backend.finalize(entry.stmt);
      }
    }
  }

  executeStandaloneContended(
    mode: ExecMode,
    sql: string,
    tpl: CompiledTemplate<S> | undefined,
    argc: number,
    p0: unknown,
    p1: unknown,
    p2: unknown,
    params: ReadonlyArray<unknown> | undefined,
    safeIntegers: boolean,
    transformRows: ((rows: ReadonlyArray<any>) => ReadonlyArray<any>) | undefined,
  ): Effect.Effect<any, SqlError> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(this.mutex.acquireRestored(restore), () => {
        try {
          return this.executeSync(
            undefined,
            mode,
            sql,
            tpl,
            argc,
            p0,
            p1,
            p2,
            params,
            safeIntegers,
            transformRows,
          );
        } finally {
          this.mutex.release();
        }
      }),
    );
  }

  reserve(): Effect.Effect<Connection, SqlError, Scope.Scope> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.withFiber((fiber) => {
        const scope = ServiceMap.getUnsafe(fiber.services, Scope.Scope);
        const buildReserved = () => {
          const conn = new SqliteConnectionHandle(this, false, true);
          return Effect.as(
            Scope.addFinalizer(
              scope,
              Effect.sync(() => {
                conn.closed = true;
                this.mutex.release();
              }),
            ),
            conn,
          );
        };
        if (!this.mutex.locked) {
          this.mutex.locked = true;
          return buildReserved();
        }
        return Effect.flatMap(this.mutex.acquireRestored(restore), buildReserved);
      }),
    );
  }

  private runOuterTransaction<A, E, R>(
    body: Effect.Effect<A, E, R>,
    services: ServiceMap.ServiceMap<never>,
    span: Tracer.Span | undefined,
    clock: { currentTimeNanosUnsafe: () => bigint } | undefined,
    restore?: <A2, E2, R2>(eff: Effect.Effect<A2, E2, R2>) => Effect.Effect<A2, E2, R2>,
  ): Effect.Effect<A, E | SqlError, R> {
    try {
      this.backend.run(this.getBeginStmt(), 0, undefined, undefined, undefined, undefined);
    } catch (cause) {
      this.mutex.release();
      return Effect.fail(new SqlError({ cause, message: "Failed to execute statement" }));
    }

    const tx = new SqliteConnectionHandle(this, true, false);
    let nextServices = ServiceMap.add(services, Client.TransactionConnection, [tx, 0]);
    if (span !== undefined) {
      nextServices = ServiceMap.add(nextServices, Tracer.ParentSpan, span);
    }

    const wrappedBody = Effect.provideServices(restore ? restore(body) : body, nextServices);
    return Effect.onExitPrimitive(
      wrappedBody,
      (exit) => {
        if (Exit.isSuccess(exit)) {
          if (tx.failure !== undefined) {
            if (span !== undefined && clock !== undefined) {
              span.event("db.transaction.rollback", clock.currentTimeNanosUnsafe());
            }
            if (!tx.closed && this.backend.isTransactionActive(true)) {
              try {
                this.backend.run(
                  this.getRollbackStmt(),
                  0,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                );
              } catch {
                // Original abort failure takes precedence.
              }
            }
            tx.closed = true;
            this.mutex.release();
            return Effect.fail(tx.failure);
          }

          if (span !== undefined && clock !== undefined) {
            span.event("db.transaction.commit", clock.currentTimeNanosUnsafe());
          }
          try {
            this.backend.run(this.getCommitStmt(), 0, undefined, undefined, undefined, undefined);
            tx.closed = true;
            this.mutex.release();
            return undefined;
          } catch (cause) {
            const err = new SqlError({ cause, message: "Failed to execute statement" });
            if (this.backend.isTransactionActive(true)) {
              try {
                this.backend.run(
                  this.getRollbackStmt(),
                  0,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                );
              } catch {
                // Best-effort cleanup before releasing the connection mutex.
              }
              tx.closed = true;
              this.mutex.release();
              return Effect.die(err);
            }
            tx.closed = true;
            this.mutex.release();
            return Effect.fail(tx.failure ?? unexpectedEndError());
          }
        }

        // Failure / interruption path: rollback only if SQLite still has an active transaction.
        if (span !== undefined && clock !== undefined) {
          span.event("db.transaction.rollback", clock.currentTimeNanosUnsafe());
        }
        let rollbackErr: SqlError | undefined;
        if (!tx.closed && this.backend.isTransactionActive(true)) {
          try {
            this.backend.run(this.getRollbackStmt(), 0, undefined, undefined, undefined, undefined);
          } catch (cause) {
            rollbackErr = new SqlError({ cause, message: "Failed to execute statement" });
          }
        }
        tx.closed = true;
        this.mutex.release();
        return rollbackErr !== undefined ? Effect.die(rollbackErr) : undefined;
      },
      false,
    );
  }

  private runSavepoint<A, E, R>(
    tx: SqliteConnectionHandle<S>,
    depth: number,
    body: Effect.Effect<A, E, R>,
    services: ServiceMap.ServiceMap<never>,
    span: Tracer.Span | undefined,
    clock: { currentTimeNanosUnsafe: () => bigint } | undefined,
    restore?: <A2, E2, R2>(eff: Effect.Effect<A2, E2, R2>) => Effect.Effect<A2, E2, R2>,
  ): Effect.Effect<A, E | SqlError, R> {
    if (tx.failure !== undefined) return Effect.fail(tx.failure);
    if (tx.closed) {
      tx.failure = unexpectedEndError();
      return Effect.fail(tx.failure);
    }

    const spStmt = this.getSavepointStmt(depth);
    try {
      this.backend.run(spStmt, 0, undefined, undefined, undefined, undefined);
    } catch (cause) {
      const err = new SqlError({ cause, message: "Failed to execute statement" });
      if (tx.failure === undefined && !tx.closed && !this.backend.isTransactionActive(true)) {
        tx.failure = err;
      }
      return Effect.fail(err);
    } finally {
      if (depth > 16 && this.backend.finalize !== undefined) {
        this.backend.finalize(spStmt);
      }
    }

    let nextServices = ServiceMap.add(services, Client.TransactionConnection, [tx, depth]);
    if (span !== undefined) {
      nextServices = ServiceMap.add(nextServices, Tracer.ParentSpan, span);
    }

    const wrappedBody = Effect.provideServices(restore ? restore(body) : body, nextServices);
    return Effect.onExitPrimitive(
      wrappedBody,
      (exit) => {
        if (Exit.isSuccess(exit)) {
          if (tx.failure !== undefined) {
            if (span !== undefined && clock !== undefined) {
              span.event("db.transaction.rollback", clock.currentTimeNanosUnsafe());
            }
            return Effect.fail(tx.failure);
          }
          if (span !== undefined && clock !== undefined) {
            span.event("db.transaction.savepoint", clock.currentTimeNanosUnsafe());
          }
          return undefined;
        }

        if (span !== undefined && clock !== undefined) {
          span.event("db.transaction.rollback", clock.currentTimeNanosUnsafe());
        }
        if (!tx.closed && tx.failure === undefined && this.backend.isTransactionActive(true)) {
          const rbStmt = this.getRollbackSavepointStmt(depth);
          try {
            this.backend.run(rbStmt, 0, undefined, undefined, undefined, undefined);
          } catch (cause) {
            const err = new SqlError({ cause, message: "Failed to execute statement" });
            if (!this.backend.isTransactionActive(true)) {
              tx.failure = err;
            }
            return Effect.die(err);
          } finally {
            if (depth > 16 && this.backend.finalize !== undefined) {
              this.backend.finalize(rbStmt);
            }
          }
        }
        return undefined;
      },
      false,
    );
  }

  evaluateTransaction<A, E, R>(
    body: Effect.Effect<A, E, R>,
    fiber: Fiber.Fiber<any, any>,
  ): Effect.Effect<A, E | SqlError, R> {
    if (fiber.services.mapUnsafe.get(TRACER_KEY) === undefined) {
      return this.runWithTransactionBody(body, fiber, undefined, undefined);
    }
    return Effect.useSpan("sql.transaction", { kind: "client" }, (span) =>
      Effect.withFiber((tracedFiber) => {
        for (const [key, value] of this.spanAttributes) {
          span.attribute(key, value);
        }
        const clock = tracedFiber.getRef(Clock);
        return this.runWithTransactionBody(body, tracedFiber, span, clock);
      }),
    );
  }

  private runWithTransactionBody<A, E, R>(
    body: Effect.Effect<A, E, R>,
    fiber: Fiber.Fiber<any, any>,
    span: Tracer.Span | undefined,
    clock: { currentTimeNanosUnsafe: () => bigint } | undefined,
  ): Effect.Effect<A, E | SqlError, R> {
    const services = fiber.services;
    const existing = services.mapUnsafe.get(TRANSACTION_CONNECTION_KEY) as
      | readonly [Connection, number]
      | undefined;

    if (existing !== undefined) {
      const conn = existing[0] as SqliteConnectionHandle<S>;
      if (conn._owner === this && conn._isTransaction) {
        return this.runSavepoint(conn, existing[1] + 1, body, services, span, clock);
      }
    }

    if (!this.mutex.locked) {
      this.mutex.locked = true;
      return this.runOuterTransaction(body, services, span, clock);
    }

    return Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(this.mutex.acquireRestored(restore), () =>
        Effect.withFiber((resumedFiber) =>
          this.runOuterTransaction(body, resumedFiber.services, span, clock, restore),
        ),
      ),
    );
  }

  withTransaction = <A, E, R>(body: Effect.Effect<A, E, R>): Effect.Effect<A, E | SqlError, R> =>
    SUPPORTS_DIRECT_EVALUATE
      ? (new FastTransactionEffect(this, body) as unknown as Effect.Effect<A, E | SqlError, R>)
      : Effect.withFiber((fiber) => this.evaluateTransaction(body, fiber));
}

class FastTransactionEffect<S, A, E, R> {
  readonly _rt: SqliteRuntime<S>;
  readonly _body: Effect.Effect<A, E, R>;

  constructor(rt: SqliteRuntime<S>, body: Effect.Effect<A, E, R>) {
    this._rt = rt;
    this._body = body;
  }

  [EFFECT_EVALUATE_KEY](fiber: Fiber.Fiber<any, any>) {
    return this._rt.evaluateTransaction(this._body, fiber);
  }
}

if (SUPPORTS_DIRECT_EVALUATE) {
  Object.setPrototypeOf(FastTransactionEffect.prototype, EFFECT_PROTO);
}

/**
 * Monomorphic fast statement class. Uses fixed in-object slots for 0–3 bind
 * arguments (zero params array allocation) and evaluates in 1 Effect fiber step.
 */
class FastSqliteStatement<S> {
  readonly _rt: SqliteRuntime<S>;
  readonly _tpl: CompiledTemplate<S> | undefined;
  readonly _sql: string;
  readonly _strings: TemplateStringsArray | undefined;
  readonly _mode: ExecMode;
  readonly _useTransform: boolean;
  readonly _argc: number;
  readonly _p0: unknown;
  readonly _p1: unknown;
  readonly _p2: unknown;
  _params: ReadonlyArray<unknown> | undefined;
  _segments: ReadonlyArray<Statement.Segment> | undefined;

  constructor(
    rt: SqliteRuntime<S>,
    tpl: CompiledTemplate<S> | undefined,
    sql: string,
    strings: TemplateStringsArray | undefined,
    mode: ExecMode,
    useTransform: boolean,
    argc: number,
    p0: unknown,
    p1: unknown,
    p2: unknown,
    params: ReadonlyArray<unknown> | undefined,
  ) {
    this._rt = rt;
    this._tpl = tpl;
    this._sql = sql;
    this._strings = strings;
    this._mode = mode;
    this._useTransform = useTransform;
    this._argc = argc;
    this._p0 = p0;
    this._p1 = p1;
    this._p2 = p2;
    this._params = params;
    this._segments = undefined;
  }

  private getParams(): ReadonlyArray<unknown> {
    let params = this._params;
    if (params === undefined) {
      params = materializeParams(this._argc, this._p0, this._p1, this._p2, undefined);
      this._params = params;
    }
    return params;
  }

  private toSlowStatement(): Statement.Statement<any> {
    const ctor = this._useTransform ? this._rt.baseStatement : this._rt.baseStatementNoTransform;
    const params = this.getParams();
    if (this._strings !== undefined) {
      return ctor(this._strings, ...(params as Array<any>));
    }
    return ctor.unsafe(this._sql, params as ReadonlyArray<any>);
  }

  private toSlowEffect(): Effect.Effect<any, SqlError> {
    const stmt = this.toSlowStatement();
    switch (this._mode) {
      case EXEC_MODE_DEFAULT:
        return stmt;
      case EXEC_MODE_WITHOUT_TRANSFORM:
        return stmt.withoutTransform;
      case EXEC_MODE_RAW:
        return stmt.raw;
      case EXEC_MODE_VALUES:
        return stmt.values;
      case EXEC_MODE_UNPREPARED:
        return stmt.unprepared;
    }
  }

  get segments(): ReadonlyArray<Statement.Segment> {
    let segs = this._segments;
    if (segs === undefined) {
      segs = buildLazySegments(this._strings, this._sql, this.getParams());
      this._segments = segs;
    }
    return segs;
  }

  get withoutTransform(): Statement.Statement<any> {
    return new FastSqliteStatement(
      this._rt,
      this._tpl,
      this._sql,
      this._strings,
      EXEC_MODE_WITHOUT_TRANSFORM,
      false,
      this._argc,
      this._p0,
      this._p1,
      this._p2,
      this._params,
    ) as unknown as Statement.Statement<any>;
  }

  get raw(): Effect.Effect<unknown, SqlError> {
    return new FastSqliteStatement(
      this._rt,
      this._tpl,
      this._sql,
      this._strings,
      EXEC_MODE_RAW,
      false,
      this._argc,
      this._p0,
      this._p1,
      this._p2,
      this._params,
    ) as unknown as Effect.Effect<unknown, SqlError>;
  }

  get values(): Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, SqlError> {
    return new FastSqliteStatement(
      this._rt,
      this._tpl,
      this._sql,
      this._strings,
      EXEC_MODE_VALUES,
      false,
      this._argc,
      this._p0,
      this._p1,
      this._p2,
      this._params,
    ) as unknown as Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, SqlError>;
  }

  get unprepared(): Effect.Effect<ReadonlyArray<any>, SqlError> {
    return new FastSqliteStatement(
      this._rt,
      undefined,
      this._sql,
      this._strings,
      EXEC_MODE_UNPREPARED,
      this._useTransform,
      this._argc,
      this._p0,
      this._p1,
      this._p2,
      this._params,
    ) as unknown as Effect.Effect<ReadonlyArray<any>, SqlError>;
  }

  get stream() {
    return this.toSlowStatement().stream;
  }

  compile(_withoutTransform?: boolean) {
    return [this._sql, this.getParams()] as const;
  }

  toJSON() {
    return {
      _id: "Statement",
      segments: this.segments,
      sql: this._sql,
      params: this.getParams(),
    };
  }

  [EFFECT_EVALUATE_KEY](fiber: Fiber.Fiber<any, any>) {
    const map = fiber.services.mapUnsafe;
    if (map.get(CURRENT_TRANSFORMER_KEY) !== undefined || map.get(TRACER_KEY) !== undefined) {
      return this.toSlowEffect();
    }

    const rt = this._rt;
    const transformRows = this._useTransform ? rt.transformRows : undefined;
    const safeIntegers = map.get(SAFE_INTEGERS_KEY) === true;
    const txEntry = map.get(TRANSACTION_CONNECTION_KEY) as
      | readonly [Connection, number]
      | undefined;

    if (txEntry !== undefined) {
      const conn = txEntry[0] as SqliteConnectionHandle<S>;
      if (conn._owner === rt) {
        return rt.executeSync(
          conn._isTransaction ? conn : undefined,
          this._mode,
          this._sql,
          this._tpl,
          this._argc,
          this._p0,
          this._p1,
          this._p2,
          this._params,
          safeIntegers,
          transformRows,
        );
      }
      const params = this.getParams();
      switch (this._mode) {
        case EXEC_MODE_RAW:
          return conn.executeRaw(this._sql, params);
        case EXEC_MODE_VALUES:
          return conn.executeValues(this._sql, params);
        case EXEC_MODE_UNPREPARED:
          return conn.executeUnprepared(this._sql, params, transformRows);
        case EXEC_MODE_WITHOUT_TRANSFORM:
          return conn.execute(this._sql, params, undefined);
        default:
          return conn.execute(this._sql, params, transformRows);
      }
    }

    if (!rt.mutex.locked) {
      return rt.executeSync(
        undefined,
        this._mode,
        this._sql,
        this._tpl,
        this._argc,
        this._p0,
        this._p1,
        this._p2,
        this._params,
        safeIntegers,
        transformRows,
      );
    }
    return rt.executeStandaloneContended(
      this._mode,
      this._sql,
      this._tpl,
      this._argc,
      this._p0,
      this._p1,
      this._p2,
      this._params,
      safeIntegers,
      transformRows,
    );
  }
}

if (SUPPORTS_DIRECT_EVALUATE) {
  Object.setPrototypeOf(FastSqliteStatement.prototype, EFFECT_PROTO);
}
(FastSqliteStatement.prototype as unknown as Record<string, unknown>)[FRAGMENT_TYPE_ID] =
  FRAGMENT_TYPE_ID;

function makeFastConstructor<S>(
  rt: SqliteRuntime<S>,
  base: Statement.Constructor,
  useTransform: boolean,
): Statement.Constructor {
  if (!SUPPORTS_DIRECT_EVALUATE) {
    return base;
  }

  function sql(
    strings: TemplateStringsArray | string,
    p0?: unknown,
    p1?: unknown,
    p2?: unknown,
  ): any {
    if (typeof strings === "string") {
      return Statement.identifier(strings);
    }
    if (Array.isArray(strings) && "raw" in strings) {
      const argc = strings.length - 1;
      if (argc === 0) {
        const tpl = rt.getTemplate(strings);
        return new FastSqliteStatement(
          rt,
          tpl,
          tpl.sqlText,
          strings,
          EXEC_MODE_DEFAULT,
          useTransform,
          0,
          undefined,
          undefined,
          undefined,
          EMPTY_PARAMS,
        );
      }
      if (argc === 1) {
        if (isSimpleParam(p0)) {
          const tpl = rt.getTemplate(strings);
          return new FastSqliteStatement(
            rt,
            tpl,
            tpl.sqlText,
            strings,
            EXEC_MODE_DEFAULT,
            useTransform,
            1,
            p0,
            undefined,
            undefined,
            undefined,
          );
        }
        return base(strings, p0 as any);
      }
      if (argc === 2) {
        if (isSimpleParam(p0) && isSimpleParam(p1)) {
          const tpl = rt.getTemplate(strings);
          return new FastSqliteStatement(
            rt,
            tpl,
            tpl.sqlText,
            strings,
            EXEC_MODE_DEFAULT,
            useTransform,
            2,
            p0,
            p1,
            undefined,
            undefined,
          );
        }
        return base(strings, p0 as any, p1 as any);
      }
      if (argc === 3) {
        if (isSimpleParam(p0) && isSimpleParam(p1) && isSimpleParam(p2)) {
          const tpl = rt.getTemplate(strings);
          return new FastSqliteStatement(
            rt,
            tpl,
            tpl.sqlText,
            strings,
            EXEC_MODE_DEFAULT,
            useTransform,
            3,
            p0,
            p1,
            p2,
            undefined,
          );
        }
        return base(strings, p0 as any, p1 as any, p2 as any);
      }
      // Read 4+ template interpolations from `arguments` to keep 0–3 param calls allocation-free.
      const args: Array<any> = [];
      let allSimple = true;
      for (let i = 0; i < argc; i++) {
        // oxlint-disable-next-line prefer-rest-params
        const arg = arguments[i + 1];
        args.push(arg);
        if (allSimple && !isSimpleParam(arg)) {
          allSimple = false;
        }
      }
      if (!allSimple) {
        return base(strings, ...args);
      }
      const tpl = rt.getTemplate(strings);
      return new FastSqliteStatement(
        rt,
        tpl,
        tpl.sqlText,
        strings,
        EXEC_MODE_DEFAULT,
        useTransform,
        argc,
        p0,
        p1,
        p2,
        args,
      );
    }
    const rest: Array<any> = [];
    for (let i = 1; i < arguments.length; i++) {
      // oxlint-disable-next-line prefer-rest-params
      rest.push(arguments[i]);
    }
    return base(strings as any, ...rest);
  }

  return Object.assign(sql, {
    unsafe(query: string, params?: ReadonlyArray<unknown>) {
      const bind = params ?? EMPTY_PARAMS;
      const argc = bind.length;
      return new FastSqliteStatement(
        rt,
        undefined,
        query,
        undefined,
        EXEC_MODE_DEFAULT,
        useTransform,
        argc,
        argc > 0 ? bind[0] : undefined,
        argc > 1 ? bind[1] : undefined,
        argc > 2 ? bind[2] : undefined,
        bind,
      );
    },
    literal: base.literal,
    in: base.in,
    insert: base.insert,
    update: base.update,
    updateValues: base.updateValues,
    and: base.and,
    or: base.or,
    csv: base.csv,
    join: base.join,
    onDialect: base.onDialect,
    onDialectOrElse: base.onDialectOrElse,
  }) as unknown as Statement.Constructor;
}

export const makeSqliteClient = <S>(
  openBackend: () => SqliteDriverBackend<S>,
  options: SqliteEngineOptions = {},
): Effect.Effect<Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const reactivity = yield* Reactivity.Reactivity;
    const compiler = Statement.makeCompilerSqlite(options.transformQueryNames);
    const transformRows = options.transformResultNames
      ? Statement.defaultTransforms(options.transformResultNames).array
      : undefined;
    const spanAttributes: ReadonlyArray<readonly [string, unknown]> = options.spanAttributes ?? [
      ["db.system.name", "sqlite"],
    ];

    const backend = openBackend();
    const rt = new SqliteRuntime(
      backend,
      compiler,
      spanAttributes,
      transformRows,
      options.prepareCacheSize ?? 512,
    );

    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => rt.close()),
    );

    const ctor = makeFastConstructor(rt, rt.baseStatement, transformRows !== undefined);
    let noTransformsClient: Client.SqlClient | undefined;

    const client = Object.assign(ctor, {
      [SQL_CLIENT_TYPE_ID]: SQL_CLIENT_TYPE_ID,
      safe: undefined as unknown as Client.SqlClient,
      withTransaction: rt.withTransaction,
      reserve: rt.reserve(),
      withoutTransforms(): Client.SqlClient {
        if (transformRows === undefined) {
          return this as unknown as Client.SqlClient;
        }
        if (noTransformsClient !== undefined) {
          return noTransformsClient;
        }
        const rawCtor = makeFastConstructor(rt, rt.baseStatementNoTransform, false);
        const derived = Object.assign(rawCtor, {
          ...this,
          ...rawCtor,
          withoutTransforms() {
            return derived;
          },
        }) as unknown as Client.SqlClient;
        (derived as { safe: Client.SqlClient }).safe = derived;
        noTransformsClient = derived;
        return derived;
      },
      reactive: reactivity.stream,
      reactiveMailbox: reactivity.query,
    }) as unknown as Client.SqlClient;

    (client as { safe: Client.SqlClient }).safe = client;
    return client;
  });
