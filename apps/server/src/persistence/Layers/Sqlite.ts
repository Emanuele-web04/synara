import { totalmem } from "node:os";

import { Effect, Layer, FileSystem, Path } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import { MigrationSchemaTooNewError } from "../Errors.ts";
import {
  compressSettledMigrationBackupsEffect,
  inspectPendingMigrationRecovery,
  reclaimOrphanedMigrationArtifacts,
  resumeMarkedMigration,
  runWithPreMigrationBackup,
  type MigrationRecoveryMarker,
  type MigrationSnapshotCopier,
} from "../MigrationBackup.ts";
import { createMigrationSchemaTooNewStartupBlockError } from "../MigrationSchemaTooNewStartupBlock.ts";
import { platformMigrationSnapshotCopier } from "../MigrationSnapshotCopier.ts";
import { ensurePrivateFileSync, repairPrivateFile } from "../../privatePathPermissions.ts";
import { resolveSqliteMemoryBudget } from "../sqliteMemoryBudget.ts";
import {
  reclaimFreedSqlitePages,
  reclaimLegacySqliteDatabase,
  shrinkSqliteMemory,
} from "../SqliteReclamation.ts";
import { ServerConfig } from "../../config.ts";
import {
  acquireDatabaseLifecycleLock,
  releaseDatabaseLifecycleLock,
} from "../DatabaseLifecycleLock.ts";

type RuntimeSqliteLayerConfig = {
  readonly filename: string;
  readonly disableWAL?: boolean | undefined;
};

type Loader = {
  layer: (config: RuntimeSqliteLayerConfig) => Layer.Layer<SqlClient.SqlClient>;
};
const defaultSqliteClientLoaders = {
  bun: () => import("../BunSqliteClient.ts"),
  node: () => import("../NodeSqliteClient.ts"),
} satisfies Record<string, () => Promise<Loader>>;

const makeRuntimeSqliteLayer = (
  config: RuntimeSqliteLayerConfig,
): Layer.Layer<SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const runtime = process.versions.bun !== undefined ? "bun" : "node";
    const loader = defaultSqliteClientLoaders[runtime];
    const clientModule = yield* Effect.promise<Loader>(loader);
    // Bun otherwise creates a WAL database before setup can choose auto_vacuum
    // and exclusive locking. Node leaves these pragmas to setup already.
    return clientModule.layer({ ...config, disableWAL: true });
  }).pipe(Layer.unwrap);

function errnoCode(cause: unknown): string | undefined {
  const error = cause as (Error & { readonly code?: string; readonly cause?: unknown }) | null;
  return error?.code ?? (error?.cause as NodeJS.ErrnoException | undefined)?.code;
}

const repairSqliteFilePermissions = (dbPath: string) =>
  Effect.promise(async () => {
    await repairPrivateFile(dbPath);
    for (const suffix of ["-wal", "-shm"]) {
      await repairPrivateFile(`${dbPath}${suffix}`).catch((cause) => {
        if (errnoCode(cause) !== "ENOENT") throw cause;
      });
    }
  });

interface SqliteSetupOptions {
  readonly dbPath?: string | undefined;
  readonly pendingRecovery?: MigrationRecoveryMarker | null | undefined;
  readonly divergenceConsent?: string | undefined;
  readonly snapshotCopier?: MigrationSnapshotCopier | null | undefined;
  readonly onSetupComplete?: ((legacyRebuildNeeded: boolean) => void) | undefined;
}

interface MigratedSchemaSnapshot {
  readonly tables: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<{
    readonly table: string;
    readonly rows: ReadonlyArray<Record<string, unknown>>;
  }>;
  readonly dependents: ReadonlyArray<string>;
}

let migratedMemorySnapshot: MigratedSchemaSnapshot | undefined;

const captureMigratedSchema = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const schema = yield* sql<{
      readonly type: string;
      readonly name: string;
      readonly sql: string;
    }>`
      SELECT type, name, sql FROM sqlite_schema
      WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
      ORDER BY rowid ASC
    `;
    const tableNames = schema.filter((row) => row.type === "table").map((row) => row.name);
    const rows = [];
    for (const table of [...tableNames, "sqlite_sequence"]) {
      const exists = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = ${table} LIMIT 1`;
      if (exists.length === 0) continue;
      const tableRows = yield* sql.unsafe<Record<string, unknown>>(`SELECT * FROM "${table}"`);
      if (tableRows.length > 0 || table === "sqlite_sequence")
        rows.push({ table, rows: tableRows });
    }
    return {
      tables: schema.filter((row) => row.type === "table").map((row) => row.sql),
      rows,
      dependents: schema.filter((row) => row.type !== "table").map((row) => row.sql),
    } satisfies MigratedSchemaSnapshot;
  });

const restoreMigratedSchema = (sql: SqlClient.SqlClient, snapshot: MigratedSchemaSnapshot) =>
  Effect.gen(function* () {
    yield* sql`PRAGMA foreign_keys = OFF;`;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const statement of snapshot.tables) yield* sql.unsafe(statement);
        for (const { table, rows } of snapshot.rows) {
          if (table === "sqlite_sequence") yield* sql.unsafe("DELETE FROM sqlite_sequence");
          for (const row of rows) {
            const columns = Object.keys(row);
            yield* sql.unsafe(
              `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
              columns.map((column) => row[column] as never),
            );
          }
        }
        for (const statement of snapshot.dependents) yield* sql.unsafe(statement);
      }),
    );
    yield* sql`PRAGMA foreign_keys = ON;`;
  });

const makeSetup = ({
  dbPath,
  pendingRecovery = null,
  divergenceConsent,
  snapshotCopier: requestedSnapshotCopier,
  onSetupComplete,
}: SqliteSetupOptions = {}) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (dbPath) {
        // Set before first WAL access so SQLite keeps the WAL index in heap, not a shared -shm another client could truncate.
        const lockingModeRows = yield* sql<{ readonly locking_mode: string }>`
          PRAGMA locking_mode = EXCLUSIVE;
        `;
        const lockingMode = lockingModeRows[0]?.locking_mode;
        if (lockingMode?.toLowerCase() !== "exclusive") {
          return yield* Effect.fail(
            new Error(
              `SQLite exclusive locking mode could not be enabled (result: ${lockingMode ?? "unknown"})`,
            ),
          );
        }
      }
      yield* sql`PRAGMA busy_timeout = 5000;`;
      // New databases need the pointer map before any migration creates tables.
      // NONE databases keep their current mode until the offline shutdown rebuild.
      const vacuumMode = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum;`;
      if (dbPath && vacuumMode[0]?.auto_vacuum === 0) {
        const tables = yield* sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' LIMIT 1`;
        if (tables.length === 0) yield* sql`PRAGMA auto_vacuum = INCREMENTAL;`;
      }
      const journalModeRows = yield* sql<{ readonly journal_mode: string }>`
        PRAGMA journal_mode = WAL;
      `;
      const journalMode = journalModeRows[0]?.journal_mode;
      if (journalMode?.toLowerCase() !== "wal") {
        yield* Effect.logWarning("SQLite WAL journal mode could not be enabled", {
          resultingJournalMode: journalMode ?? "unknown",
        });
      }
      // synchronous=NORMAL under WAL can lose the last commits on OS crash or power loss; accepted because FULL's per-commit fsync is too costly.
      yield* sql`PRAGMA synchronous = NORMAL;`;
      yield* sql`PRAGMA foreign_keys = ON;`;
      // The default 2MB cache thrashes on huge event logs; temp_store stays default since MEMORY would make temp b-trees unbounded RSS.
      const memoryBudget = resolveSqliteMemoryBudget(totalmem());
      yield* sql`PRAGMA cache_size = ${sql.literal(String(memoryBudget.cacheSizePragma))};`;
      if (dbPath) {
        // mmap turns I/O errors or external truncation into SIGBUS; accepted since EXCLUSIVE locking and the lifecycle lock prevent that.
        yield* sql`PRAGMA mmap_size = ${sql.literal(String(memoryBudget.mmapSizeBytes))};`;
        // BEGIN EXCLUSIVE actually takes the lock now; locking_mode alone only sets policy and leaves a window for another client.
        yield* sql`BEGIN EXCLUSIVE;`;
        yield* sql`COMMIT;`;
      }
      const snapshotCopier =
        requestedSnapshotCopier === undefined
          ? platformMigrationSnapshotCopier()
          : (requestedSnapshotCopier ?? undefined);
      const migrations = dbPath
        ? pendingRecovery
          ? resumeMarkedMigration(dbPath, pendingRecovery, runMigrations(), { divergenceConsent })
          : runWithPreMigrationBackup(dbPath, runMigrations(), {
              divergenceConsent,
              snapshotCopier,
            })
        : undefined;
      if (migrations === undefined) {
        if (migratedMemorySnapshot === undefined) {
          yield* runMigrations();
          const captured = yield* captureMigratedSchema(sql);
          migratedMemorySnapshot ??= captured;
        } else {
          yield* restoreMigratedSchema(sql, migratedMemorySnapshot);
        }
        return;
      }
      yield* migrations.pipe(
        Effect.catch((cause) =>
          cause instanceof MigrationSchemaTooNewError && dbPath
            ? Effect.promise(() =>
                createMigrationSchemaTooNewStartupBlockError(dbPath, cause),
              ).pipe(Effect.uninterruptible, Effect.flatMap(Effect.fail))
            : Effect.fail(cause),
        ),
      );
      if (dbPath) {
        if (snapshotCopier) {
          yield* Effect.forkScoped(
            Effect.sleep("30 seconds").pipe(
              Effect.andThen(compressSettledMigrationBackupsEffect(dbPath)),
              Effect.catch((cause) =>
                Effect.logWarning("Migration backup compression deferred", { cause }),
              ),
            ),
          );
        }
        const mode = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum;`;
        const incrementalVacuumEnabled = mode[0]?.auto_vacuum === 2;
        onSetupComplete?.(mode[0]?.auto_vacuum === 0);
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            while (true) {
              yield* Effect.sleep("5 minutes");
              yield* (
                incrementalVacuumEnabled ? reclaimFreedSqlitePages(sql) : shrinkSqliteMemory(sql)
              ).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("SQLite incremental reclamation deferred", { cause }),
                ),
              );
            }
          }),
        );
      }
    }),
  );

export const makeSqlitePersistenceLive = (
  dbPath: string,
  options: {
    readonly divergenceConsent?: string | undefined;
    readonly snapshotCopier?: MigrationSnapshotCopier | null | undefined;
  } = {},
) =>
  Effect.acquireRelease(acquireDatabaseLifecycleLock(dbPath), (lock) =>
    releaseDatabaseLifecycleLock(lock).pipe(Effect.orDie),
  ).pipe(
    Effect.flatMap(() =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
        // Runs before the guard: a database that fails closed never reaches backup, so this is the only chance to reclaim stranded artifacts.
        yield* reclaimOrphanedMigrationArtifacts(dbPath);
        const pendingRecovery = yield* inspectPendingMigrationRecovery(dbPath);
        // Set the mode before SQLite opens the file; closing any descriptor of the same inode drops POSIX locks and risks SIGBUS on the WAL index.
        yield* Effect.sync(() => ensurePrivateFileSync(dbPath));
        yield* repairSqliteFilePermissions(dbPath);

        let legacyRebuildNeeded = false;
        yield* Effect.addFinalizer(() =>
          legacyRebuildNeeded ? reclaimLegacySqliteDatabase(dbPath) : Effect.void,
        );

        return Layer.provideMerge(
          makeSetup({
            dbPath,
            pendingRecovery,
            divergenceConsent: options.divergenceConsent,
            snapshotCopier: options.snapshotCopier,
            onSetupComplete: (needsRebuild) => {
              legacyRebuildNeeded = needsRebuild;
            },
          }),
          makeRuntimeSqliteLayer({ filename: dbPath }),
        );
      }),
    ),
    Layer.unwrap,
  );

export const SqlitePersistenceMemory = Layer.provideMerge(
  makeSetup(),
  makeRuntimeSqliteLayer({ filename: ":memory:" }),
);

export const layerConfig = Layer.unwrap(
  Effect.map(Effect.service(ServerConfig), ({ dbPath, migrationDivergenceConsent }) =>
    makeSqlitePersistenceLive(dbPath, { divergenceConsent: migrationDivergenceConsent }),
  ),
);
