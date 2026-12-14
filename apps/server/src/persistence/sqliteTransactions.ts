import { Cause, Effect, Exit, Latch, Option, Scope, ServiceMap } from "effect";
import * as Client from "effect/unstable/sql/SqlClient";
import type { Connection } from "effect/unstable/sql/SqlConnection";
import { SqlError } from "effect/unstable/sql/SqlError";

export interface SqliteConnection extends Connection {
  readonly isTransactionActive: (probeIfNeeded: boolean) => boolean;
}

// SQLite can roll back the entire transaction while executing one statement.
// Keep the first such error for the lifetime of this reservation, across savepoints.
function makeTransaction(connection: Connection) {
  if (
    !("isTransactionActive" in connection) ||
    typeof connection.isTransactionActive !== "function"
  ) {
    throw new Error("Missing SQLite transaction state. Check the installed SQLite driver patch.");
  }
  const active = connection.isTransactionActive as SqliteConnection["isTransactionActive"];
  let closed = false;
  let failure: SqlError | undefined;
  const check = () => {
    if (!failure && (closed || !active(false))) {
      failure = new SqlError({ cause: new Error("SQLite transaction ended unexpectedly") });
    }
    return failure ? Effect.fail(failure) : undefined;
  };

  // A sibling fiber must not pass the check while another statement is aborting.
  // Install the finalizer before acquiring the latch so interruption always releases it.
  const idle = Latch.makeUnsafe(true);
  const guard = <A>(execute: () => Effect.Effect<A, SqlError>, cleanup = false) =>
    Effect.suspend(() => {
      let acquired = false;
      const run: Effect.Effect<A, SqlError> = Effect.suspend(() => {
        if (!idle.closeUnsafe()) return idle.whenOpen(run);
        acquired = true;
        return cleanup ? execute() : (check() ?? execute());
      });
      return Effect.onExitPrimitive(
        run,
        (exit) => {
          if (!acquired) return undefined;
          try {
            if (!failure && !closed && Exit.isFailure(exit) && !active(true)) {
              failure =
                Option.getOrUndefined(Cause.findErrorOption(exit.cause)) ??
                new SqlError({ cause: exit.cause });
            }
          } finally {
            idle.openUnsafe();
          }
          return undefined;
        },
        true,
      );
    });
  const guarded: Connection = {
    execute: (...args) => guard(() => connection.execute(...args)),
    executeRaw: (...args) => guard(() => connection.executeRaw(...args)),
    executeValues: (...args) => guard(() => connection.executeValues(...args)),
    executeUnprepared: (...args) => guard(() => connection.executeUnprepared(...args)),
    executeStream: connection.executeStream, // Both SQLite drivers reject streaming.
  };
  const control = (sql: string) => Effect.asVoid(connection.executeUnprepared(sql, [], undefined));
  return {
    guarded,
    check: Effect.suspend(() => check() ?? Effect.void),
    close: Effect.sync(() => {
      closed = true;
    }),
    begin: () => control("BEGIN"),
    savepoint: (id: number) => guard(() => control(`SAVEPOINT effect_sql_${id}`)),
    commit: () => guard(() => control("COMMIT")),
    // Only skip driver cleanup. A ROLLBACK issued by the caller is still ordinary SQL.
    rollback: (sql: string) =>
      guard(() => (!closed && active(true) ? control(sql) : Effect.void), true),
  };
}

const Transaction = ServiceMap.Service<readonly [ReturnType<typeof makeTransaction>, number]>(
  "synara/persistence/SqliteTransaction",
);

export function guardSqliteTransactions(
  client: Client.SqlClient,
  spanAttributes: Client.SqlClient.MakeOptions["spanAttributes"] = [["db.system.name", "sqlite"]],
) {
  const transact = Client.makeWithTransaction({
    transactionService: Transaction,
    spanAttributes,
    acquireConnection: Effect.gen(function* () {
      const scope = yield* Scope.make();
      const transaction = yield* Scope.provide(client.reserve, scope).pipe(
        Effect.map(makeTransaction),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      );
      yield* Scope.addFinalizer(scope, transaction.close);
      return [scope, transaction] as const;
    }),
    begin: (tx) => tx.begin(),
    savepoint: (tx, id) => tx.savepoint(id),
    commit: (tx) => tx.commit(),
    rollback: (tx) => tx.rollback("ROLLBACK"),
    rollbackSavepoint: (tx, id) => tx.rollback(`ROLLBACK TO SAVEPOINT effect_sql_${id}`),
  });

  const withTransaction: Client.SqlClient["withTransaction"] = (body) =>
    transact(
      Effect.withFiber((fiber) => {
        const [tx, depth] = ServiceMap.getUnsafe(fiber.services, Transaction);
        // Even a body that caught the error and performed no more SQL must fail.
        return body.pipe(
          Effect.provideService(Client.TransactionConnection, [tx.guarded, depth]),
          Effect.tap(() => tx.check),
        );
      }),
    );
  return Object.assign(client, { withTransaction });
}
