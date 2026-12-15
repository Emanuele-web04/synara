import { DatabaseSync } from "node:sqlite";
import nodeFs from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import * as zlib from "node:zlib";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Effect, Fiber, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { migrationBackupProvenancePath } from "@synara/shared/migrationRecovery";

import {
  type MigrationSnapshotCopier,
  compressSettledMigrationBackups,
  compressSettledMigrationBackupsEffect,
  migrationBackupDirectory,
  migrationRecoveryMarkerPath,
  pruneMigrationBackups,
  reclaimOrphanedMigrationArtifacts,
  restoreMarkedMigrationBackup,
  runWithPreMigrationBackup,
} from "./MigrationBackup.ts";
import { platformMigrationSnapshotCopier } from "./MigrationSnapshotCopier.ts";
import { runMigrations } from "./Migrations.ts";
import * as NodeSqliteClient from "./NodeSqliteClient.ts";
import { makeSqlitePersistenceLive } from "./Layers/Sqlite.ts";

vi.mock("node:fs/promises", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    statfs: vi.fn(actual.statfs),
    unlink: vi.fn(actual.unlink),
  };
});

vi.mock("node:zlib", async () => {
  const actual = await vi.importActual<typeof import("node:zlib")>("node:zlib");
  return { ...actual, createGzip: vi.fn(actual.createGzip) };
});

const {
  createGzip: realCreateGzip,
  gunzipSync,
  gzipSync,
} = await vi.importActual<typeof import("node:zlib")>("node:zlib");
const realRename = nodeFs.promises.rename.bind(nodeFs.promises);
const realUnlink = nodeFs.promises.unlink.bind(nodeFs.promises);
const realStatfs = nodeFs.promises.statfs.bind(nodeFs.promises) as typeof fs.statfs;
const tempDirectories: Array<string> = [];

afterEach(async () => {
  vi.mocked(fs.rename).mockImplementation(realRename);
  vi.mocked(fs.unlink).mockImplementation(realUnlink);
  vi.mocked(fs.statfs).mockImplementation(realStatfs);
  vi.mocked(zlib.createGzip).mockImplementation(realCreateGzip);
  await Promise.all(
    tempDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true })),
  );
});

async function makeDbPath(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-snapshot-copy-"));
  tempDirectories.push(directory);
  return path.join(directory, "state.sqlite");
}

/** A portable stand-in for the macOS clone: the whole file, or a rejection. */
const copyWholeFile: MigrationSnapshotCopier = (sourcePath, destinationPath) =>
  nodeFs.promises.copyFile(sourcePath, destinationPath, nodeFs.constants.COPYFILE_EXCL);

/**
 * Opens a WAL database at an old schema with one committed row that is still
 * only in the WAL, then runs `body` on the same connection.
 */
const withSeededDatabase = <A, E>(
  dbPath: string,
  body: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, SqlClient.SqlClient>,
  journalMode: "WAL" | "DELETE" = "WAL",
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = ${sql.literal(journalMode)}`;
      yield* sql`PRAGMA wal_autocheckpoint = 0`;
      yield* runMigrations({ toMigrationInclusive: 52 });
      yield* sql`CREATE TABLE snapshot_probe(value TEXT NOT NULL)`;
      yield* sql`INSERT INTO snapshot_probe(value) VALUES ('before-upgrade')`;
      return yield* body(sql);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath }))),
  );

const backupNames = async (dbPath: string) =>
  (await fs.readdir(migrationBackupDirectory(dbPath))).toSorted();

function readProbe(databasePath: string): unknown {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    expect(database.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    return database.prepare("SELECT value FROM snapshot_probe").get();
  } finally {
    database.close();
  }
}

/** A generated snapshot name for the given July 2026 day. */
const snapshotName = (dbPath: string, day: number) =>
  `${path.basename(dbPath)}.pre-migration-v1-to-v2-202607${`${day}`.padStart(2, "0")}T120000000Z-${randomUUID()}.sqlite`;

const readProvenance = async (dbPath: string) =>
  JSON.parse(await fs.readFile(migrationBackupProvenancePath(dbPath), "utf8")) as {
    readonly backupPath: string;
    readonly phase: string;
  };

/** Upgrades a seeded database through a copied snapshot and returns that snapshot's path. */
async function upgradeWithCopiedSnapshot(dbPath: string): Promise<string> {
  await withSeededDatabase(dbPath, (sql) =>
    Effect.gen(function* () {
      yield* runWithPreMigrationBackup(dbPath, runMigrations(), { snapshotCopier: copyWholeFile });
      yield* sql`UPDATE snapshot_probe SET value = 'after-upgrade'`;
    }),
  );
  const [name, ...rest] = await backupNames(dbPath);
  expect(rest).toEqual([]);
  expect(name).toMatch(/\.sqlite$/u);
  return path.join(migrationBackupDirectory(dbPath), name!);
}

describe("copied migration snapshots", () => {
  it("publishes a standalone snapshot that includes committed WAL content", async () => {
    const dbPath = await makeDbPath();

    await withSeededDatabase(dbPath, (sql) =>
      Effect.gen(function* () {
        expect((yield* Effect.promise(() => fs.stat(`${dbPath}-wal`))).size).toBeGreaterThan(0);
        yield* runWithPreMigrationBackup(dbPath, Effect.void, { snapshotCopier: copyWholeFile });
        // The live connection keeps working in WAL mode after the snapshot.
        yield* sql`INSERT INTO snapshot_probe(value) VALUES ('after-snapshot')`;
        expect(yield* sql`PRAGMA journal_mode`).toEqual([{ journal_mode: "wal" }]);
        expect(yield* sql`SELECT COUNT(*) AS rows FROM snapshot_probe`).toEqual([{ rows: 2 }]);
      }),
    );

    const names = await backupNames(dbPath);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/\.sqlite$/u);
    const backupPath = path.join(migrationBackupDirectory(dbPath), names[0]!);
    // Rollback-journal format: restore opens it read-only and must not need a WAL.
    const header = (await fs.readFile(backupPath)).subarray(0, 100);
    expect([header[18], header[19]]).toEqual([1, 1]);
    expect(readProbe(backupPath)).toEqual({ value: "before-upgrade" });
    // No scratch directory, sidecar or partial is left beside it.
    expect(await backupNames(dbPath)).toEqual(names);
  });

  it("checks a copied database larger than one read buffer including its final partial chunk", async () => {
    const dbPath = await makeDbPath();
    await withSeededDatabase(dbPath, (sql) =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE large_probe(data BLOB)`;
        yield* sql`INSERT INTO large_probe VALUES (zeroblob(5242880))`;
        yield* runWithPreMigrationBackup(dbPath, Effect.void, { snapshotCopier: copyWholeFile });
      }),
    );
    const names = await backupNames(dbPath);
    expect(names).toEqual([expect.stringMatching(/\.sqlite$/u)]);
    const backup = path.join(migrationBackupDirectory(dbPath), names[0]!);
    expect(readProbe(backup)).toEqual({ value: "before-upgrade" });
    expect((await fs.stat(backup)).size).toBe((await fs.stat(dbPath)).size);
  });

  it.each<[string, MigrationSnapshotCopier]>([
    ["rejects", () => Promise.reject(new Error("injected copy failure"))],
    [
      "leaves a truncated file",
      async (sourcePath, destinationPath) =>
        fs.writeFile(destinationPath, (await fs.readFile(sourcePath)).subarray(0, 4096)),
    ],
    [
      "writes a file that is not the database",
      async (sourcePath, destinationPath) =>
        fs.writeFile(destinationPath, randomBytes((await fs.stat(sourcePath)).size)),
    ],
    [
      "copies a database that changes during the copy",
      async (sourcePath, destinationPath) => {
        await copyWholeFile(sourcePath, destinationPath);
        const later = new Date(Date.now() + 60_000);
        await fs.utimes(sourcePath, later, later);
      },
    ],
  ])("takes the VACUUM snapshot when the copier %s", async (_case, snapshotCopier) => {
    const dbPath = await makeDbPath();

    await withSeededDatabase(dbPath, () =>
      runWithPreMigrationBackup(dbPath, Effect.void, { snapshotCopier }),
    );

    const names = await backupNames(dbPath);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/\.sqlite\.gz$/u);
    const inspectionPath = path.join(path.dirname(dbPath), "inspection.sqlite");
    await fs.writeFile(
      inspectionPath,
      gunzipSync(await fs.readFile(path.join(migrationBackupDirectory(dbPath), names[0]!))),
    );
    expect(readProbe(inspectionPath)).toEqual({ value: "before-upgrade" });
  });

  it("does not copy a database that is not in WAL mode", async () => {
    const dbPath = await makeDbPath();
    const snapshotCopier = vi.fn(copyWholeFile);

    await withSeededDatabase(
      dbPath,
      () => runWithPreMigrationBackup(dbPath, Effect.void, { snapshotCopier }),
      "DELETE",
    );

    expect(snapshotCopier).not.toHaveBeenCalled();
    expect(await backupNames(dbPath)).toEqual([expect.stringMatching(/\.sqlite\.gz$/u)]);
  });

  it("restores an interrupted migration from a copied snapshot", async () => {
    const dbPath = await makeDbPath();

    await expect(
      withSeededDatabase(dbPath, (sql) =>
        runWithPreMigrationBackup(
          dbPath,
          sql`DELETE FROM snapshot_probe`.pipe(
            Effect.andThen(Effect.fail(new Error("injected migration failure"))),
          ),
          { snapshotCopier: copyWholeFile },
        ),
      ),
    ).rejects.toThrow("injected migration failure");

    const marker = JSON.parse(await fs.readFile(migrationRecoveryMarkerPath(dbPath), "utf8")) as {
      readonly backupPath: string;
    };
    expect(marker.backupPath).toMatch(/\.sqlite$/u);
    // A pending recovery owns its snapshot: compression leaves it alone.
    await compressSettledMigrationBackups(dbPath);
    expect(await backupNames(dbPath)).toEqual([path.basename(marker.backupPath)]);

    await Effect.runPromise(restoreMarkedMigrationBackup(dbPath));
    expect(readProbe(dbPath)).toEqual({ value: "before-upgrade" });

    // The restore's own record keeps its meaning once the snapshot is compressed.
    await compressSettledMigrationBackups(dbPath);
    expect(await backupNames(dbPath)).toEqual([`${path.basename(marker.backupPath)}.gz`]);
    expect(await readProvenance(dbPath)).toMatchObject({
      backupPath: `${marker.backupPath}.gz`,
      phase: "migration-restored",
    });
  });

  it("refuses to migrate a database with a damaged page, as the VACUUM snapshot does", async () => {
    const dbPath = await makeDbPath();
    await withSeededDatabase(dbPath, () => Effect.void);
    const seeded = new DatabaseSync(dbPath);
    seeded.exec("CREATE TABLE damaged_probe(id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
    const insert = seeded.prepare("INSERT INTO damaged_probe(value) VALUES (?)");
    for (let row = 0; row < 2_000; row += 1) insert.run("x".repeat(200));
    seeded.close();
    // The last page is a leaf of the table just filled. The header, the schema
    // and the migration tracker stay readable, so the database still opens.
    const file = await fs.open(dbPath, "r+");
    const { size } = await file.stat();
    await file.write(randomBytes(4096), 0, 4096, size - 4096);
    await file.close();
    const snapshotCopier = vi.fn(copyWholeFile);

    await expect(
      Effect.runPromise(
        runWithPreMigrationBackup(dbPath, Effect.void, { snapshotCopier }).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        ),
      ),
    ).rejects.toThrow();

    // The copy was taken, failed its check, and nothing was published or marked.
    expect(snapshotCopier).toHaveBeenCalledOnce();
    expect(await backupNames(dbPath)).toEqual([]);
    await expect(fs.stat(migrationRecoveryMarkerPath(dbPath))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("does not start a copy the disk could not hold, and fails as the VACUUM snapshot does", async () => {
    const dbPath = await makeDbPath();
    const snapshotCopier = vi.fn(copyWholeFile);
    vi.mocked(fs.statfs).mockImplementation((async (target: Parameters<typeof fs.statfs>[0]) => ({
      ...(await realStatfs(target)),
      bavail: 1,
      bsize: 1,
    })) as typeof fs.statfs);

    await expect(
      withSeededDatabase(dbPath, () =>
        runWithPreMigrationBackup(dbPath, Effect.void, { snapshotCopier }),
      ),
    ).rejects.toThrow("Not enough free disk space");

    expect(snapshotCopier).not.toHaveBeenCalled();
    expect(await backupNames(dbPath)).toEqual([]);
    await expect(fs.stat(migrationRecoveryMarkerPath(dbPath))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each<[string, MigrationSnapshotCopier | null, RegExp]>([
    ["a copier", copyWholeFile, /\.sqlite$/u],
    ["no copier", null, /\.sqlite\.gz$/u],
  ])("upgrades through the persistence layer with %s", async (_case, snapshotCopier, published) => {
    const dbPath = await makeDbPath();
    await withSeededDatabase(dbPath, () => Effect.void);

    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT value FROM snapshot_probe`;
      }).pipe(
        Effect.provide(
          makeSqlitePersistenceLive(dbPath, { snapshotCopier }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    );

    expect(rows).toEqual([{ value: "before-upgrade" }]);
    expect(await backupNames(dbPath)).toEqual([expect.stringMatching(published)]);
    await expect(fs.stat(migrationRecoveryMarkerPath(dbPath))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reclaims a scratch directory an interrupted copy left with SQLite sidecars", async () => {
    const dbPath = await makeDbPath();
    const directory = migrationBackupDirectory(dbPath);
    const name = snapshotName(dbPath, 1);
    const scratch = path.join(directory, `.${name}.partial`);
    await fs.mkdir(scratch, { recursive: true });
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      await fs.writeFile(path.join(scratch, `snapshot.sqlite${suffix}`), "interrupted");
    }
    await fs.writeFile(path.join(directory, `.${name}.gz.partial`), "interrupted");

    await Effect.runPromise(reclaimOrphanedMigrationArtifacts(dbPath));

    expect(await backupNames(dbPath)).toEqual([]);
  });
});

describe("compressing copied snapshots", () => {
  it("replaces the snapshot with an identical compressed backup that still restores", async () => {
    const dbPath = await makeDbPath();
    const snapshotPath = await upgradeWithCopiedSnapshot(dbPath);
    const snapshot = await fs.readFile(snapshotPath);
    expect((await readProvenance(dbPath)).backupPath).toBe(snapshotPath);

    await compressSettledMigrationBackups(dbPath);

    expect(await backupNames(dbPath)).toEqual([`${path.basename(snapshotPath)}.gz`]);
    expect(gunzipSync(await fs.readFile(`${snapshotPath}.gz`)).equals(snapshot)).toBe(true);
    expect(await readProvenance(dbPath)).toMatchObject({
      backupPath: `${snapshotPath}.gz`,
      phase: "migration-completed",
    });
    // A second pass has nothing left to do.
    await compressSettledMigrationBackups(dbPath);
    expect(await backupNames(dbPath)).toEqual([`${path.basename(snapshotPath)}.gz`]);

    await Effect.runPromise(restoreMarkedMigrationBackup(dbPath));
    expect(readProbe(dbPath)).toEqual({ value: "before-upgrade" });
  });

  it("keeps both copies when the provenance cannot be repointed, then finishes later", async () => {
    const dbPath = await makeDbPath();
    const snapshotPath = await upgradeWithCopiedSnapshot(dbPath);
    vi.mocked(fs.rename).mockImplementation((source, destination) =>
      String(destination) === migrationBackupProvenancePath(dbPath)
        ? Promise.reject(new Error("injected provenance failure"))
        : realRename(source, destination),
    );

    await expect(compressSettledMigrationBackups(dbPath)).rejects.toThrow(
      "injected provenance failure",
    );

    const both = [path.basename(snapshotPath), `${path.basename(snapshotPath)}.gz`];
    expect(await backupNames(dbPath)).toEqual(both);
    expect((await readProvenance(dbPath)).backupPath).toBe(snapshotPath);

    vi.mocked(fs.rename).mockImplementation(realRename);
    await compressSettledMigrationBackups(dbPath);
    expect(await backupNames(dbPath)).toEqual([both[1]]);
    expect((await readProvenance(dbPath)).backupPath).toBe(`${snapshotPath}.gz`);
  });

  it("keeps a restorable backup when the original cannot be removed, then finishes later", async () => {
    const dbPath = await makeDbPath();
    const snapshotPath = await upgradeWithCopiedSnapshot(dbPath);
    vi.mocked(fs.unlink).mockImplementation((target) =>
      String(target) === snapshotPath
        ? Promise.reject(new Error("injected removal failure"))
        : realUnlink(target),
    );

    await expect(compressSettledMigrationBackups(dbPath)).rejects.toThrow(
      "injected removal failure",
    );

    const both = [path.basename(snapshotPath), `${path.basename(snapshotPath)}.gz`];
    expect(await backupNames(dbPath)).toEqual(both);
    expect((await readProvenance(dbPath)).backupPath).toBe(`${snapshotPath}.gz`);
    // Retention counts the pair as one restore point and removes neither file.
    await Effect.runPromise(pruneMigrationBackups(dbPath, 1));
    expect(await backupNames(dbPath)).toEqual(both);

    vi.mocked(fs.unlink).mockImplementation(realUnlink);
    await compressSettledMigrationBackups(dbPath);
    expect(await backupNames(dbPath)).toEqual([both[1]]);
    await Effect.runPromise(restoreMarkedMigrationBackup(dbPath));
    expect(readProbe(dbPath)).toEqual({ value: "before-upgrade" });
  });

  it("never replaces the snapshot with a compressed copy that differs from it", async () => {
    const dbPath = await makeDbPath();
    const snapshotPath = await upgradeWithCopiedSnapshot(dbPath);
    // A well-formed gzip stream of the wrong bytes: only a comparison catches it.
    vi.mocked(zlib.createGzip).mockImplementation(() => {
      const chunks: Array<Buffer> = [];
      return new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          chunks.push(chunk);
          callback();
        },
        flush(callback) {
          callback(null, gzipSync(Buffer.concat(chunks).subarray(1)));
        },
      }) as unknown as zlib.Gzip;
    });

    await expect(compressSettledMigrationBackups(dbPath)).rejects.toThrow(
      "Compressed migration backup does not match",
    );

    expect(await backupNames(dbPath)).toEqual([path.basename(snapshotPath)]);
    expect((await readProvenance(dbPath)).backupPath).toBe(snapshotPath);
  });

  it("evicts an uncompressed original together with its compressed backup", async () => {
    const dbPath = await makeDbPath();
    const directory = migrationBackupDirectory(dbPath);
    await fs.mkdir(directory, { recursive: true });
    const [oldest, middle, newest] = [1, 2, 3].map((day) => snapshotName(dbPath, day)) as [
      string,
      string,
      string,
    ];
    const kept = [`${middle}.gz`, `${newest}.gz`];
    for (const name of [oldest, `${oldest}.gz`, ...kept]) {
      await fs.writeFile(path.join(directory, name), "snapshot");
    }

    await Effect.runPromise(pruneMigrationBackups(dbPath, 2));
    // Left behind, the original would be compressed back into a third backup.
    await compressSettledMigrationBackups(dbPath);

    expect(await backupNames(dbPath)).toEqual(kept.toSorted());
  });

  it("leaves the snapshot untouched when the provenance is unreadable", async () => {
    const dbPath = await makeDbPath();
    const snapshotPath = await upgradeWithCopiedSnapshot(dbPath);
    await fs.writeFile(migrationBackupProvenancePath(dbPath), "not json");

    await compressSettledMigrationBackups(dbPath);

    // The record may name this snapshot, so the original stays beside its copy.
    expect(await backupNames(dbPath)).toEqual([
      path.basename(snapshotPath),
      `${path.basename(snapshotPath)}.gz`,
    ]);
  });

  it("changes nothing when it is aborted before it starts", async () => {
    const dbPath = await makeDbPath();
    const snapshotPath = await upgradeWithCopiedSnapshot(dbPath);

    await expect(
      compressSettledMigrationBackups(dbPath, AbortSignal.abort(new Error("shutting down"))),
    ).rejects.toThrow("shutting down");

    expect(await backupNames(dbPath)).toEqual([path.basename(snapshotPath)]);
    expect((await readProvenance(dbPath)).backupPath).toBe(snapshotPath);
  });

  it("removes its unfinished file before an interruption returns", async () => {
    const dbPath = await makeDbPath();
    const directory = migrationBackupDirectory(dbPath);
    await fs.mkdir(directory, { recursive: true });
    const name = snapshotName(dbPath, 1);
    // Incompressible, so the pass is still running when it is interrupted.
    await fs.writeFile(path.join(directory, name), randomBytes(96 * 1024 * 1024));

    const fiber = Effect.runFork(compressSettledMigrationBackupsEffect(dbPath));
    await vi.waitFor(async () =>
      expect(await backupNames(dbPath)).toContain(`.${name}.gz.partial`),
    );
    await Effect.runPromise(Fiber.interrupt(fiber));

    expect(await backupNames(dbPath)).toEqual([name]);
  });
});

describe("platform snapshot copier", () => {
  it("copies only on macOS", () => {
    expect(platformMigrationSnapshotCopier("darwin")).toBeTypeOf("function");
    expect(platformMigrationSnapshotCopier("linux")).toBeUndefined();
    expect(platformMigrationSnapshotCopier("win32")).toBeUndefined();
  });

  it.skipIf(process.platform !== "darwin")("clones the whole file with the system cp", async () => {
    const dbPath = await makeDbPath();
    const copyPath = `${dbPath}.copy`;
    const content = randomBytes(1024 * 1024);
    await fs.writeFile(dbPath, content, { mode: 0o600 });

    await platformMigrationSnapshotCopier()!(dbPath, copyPath);

    expect((await fs.readFile(copyPath)).equals(content)).toBe(true);
    // The copy is its own file: later writes to the database must not reach it.
    await fs.appendFile(dbPath, "later write");
    expect((await fs.readFile(copyPath)).equals(content)).toBe(true);
  });
});
