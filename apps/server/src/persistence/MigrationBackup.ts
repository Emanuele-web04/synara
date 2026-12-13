import { validateAccountMigrationSchema } from "./AccountMigrationLineage.ts";
import { constants as fsConstants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { shellQuote } from "@synara/shared/shell";
import {
  MIGRATION_RECOVERY_MAX_RESUME_ATTEMPTS,
  migrationBackupDirectory,
  migrationBackupProvenancePath,
  migrationRecoveryMarkerPath,
  parseMigrationRecoveryResumeState,
  serializeMigrationBackupSpaceStartupBlock,
  type MigrationSchemaTooNewRecovery,
} from "@synara/shared/migrationRecovery";
export {
  migrationBackupDirectory,
  migrationBackupProvenancePath,
  migrationRecoveryMarkerPath,
} from "@synara/shared/migrationRecovery";

import {
  sameFileIdentity,
  syncDirectoryEntry,
  syncRegularFile,
} from "@synara/shared/filesystemPlatform";
import { ensurePrivateDirectorySync, repairPrivateFile } from "../privatePathPermissions.ts";
import { withDatabaseLifecycleLock } from "./DatabaseLifecycleLock.ts";
import {
  createMigrationDivergenceConsentChallenge,
  MigrationDivergenceConsentRequiredError,
  type MigrationDivergencePlan,
} from "./MigrationDivergenceConsent.ts";
export { MigrationDivergenceConsentRequiredError } from "./MigrationDivergenceConsent.ts";
import {
  findFirstMigrationLineageDivergence,
  LAST_SHARED_LINEAGE_MIGRATION_ID,
  migrationEntries,
  inspectAccountMigrationRepair,
  isReleasedMainMigrationGap,
  planAccountMigrationRepair,
  planLegacyMigration32Rename,
  planMigrationLineageAliasRepairs,
} from "./Migrations.ts";

/** Keep at most this many finished pre-migration SQLite backups (issue #618). */
export const MIGRATION_BACKUP_RETENTION = 5;
export const FAILED_MIGRATION_BUNDLE_RETENTION = 3;

const STALE_RECOVERY_ARTIFACT_AGE_MS = 24 * 60 * 60 * 1_000;

export class MigrationRecoveryRequiredError extends Error {
  readonly _tag = "MigrationRecoveryRequiredError";

  constructor(
    readonly dbPath: string,
    readonly markerPath: string,
    readonly backupPath: string,
    detail?: string,
  ) {
    super(
      `Migration recovery is required for ${dbPath}.${detail ? ` ${detail}` : ""} Stop every Synara process, then run: synara-restore-migration-backup ${shellQuote(dbPath)}`,
    );
    this.name = "MigrationRecoveryRequiredError";
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "an unknown amount";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * Raised instead of starting a backup that cannot possibly fit. Failing here is
 * deliberate: migrating without a restorable snapshot risks the user's data,
 * and half-writing one risks their disk.
 */
export class InsufficientMigrationBackupSpaceError extends Error {
  readonly _tag = "InsufficientMigrationBackupSpaceError";

  constructor(
    readonly requiredBytes: number,
    readonly availableBytes: number,
    readonly directory: string,
  ) {
    super(
      `Not enough free disk space to back up the database before upgrading it. ` +
        `About ${formatBytes(requiredBytes)} is needed in ${directory}, but only ` +
        `${formatBytes(availableBytes)} is free. Free up disk space and start Synara again.\n` +
        // The desktop reads this record to explain the block in its own words.
        serializeMigrationBackupSpaceStartupBlock({
          version: 1,
          requiredBytes,
          availableBytes,
          backupDirectory: directory,
        }),
    );
    this.name = "InsufficientMigrationBackupSpaceError";
  }
}

const MIGRATION_BACKUP_FREE_SPACE_FACTOR = 2;

const logicalDatabaseSizeBytes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly pageCount: number;
    readonly pageSize: number;
  }>`
    SELECT
      page_count AS "pageCount",
      page_size AS "pageSize"
    FROM pragma_page_count(), pragma_page_size()
  `;
  const pageCount = Number(rows[0]?.pageCount);
  const pageSize = Number(rows[0]?.pageSize);
  const logicalBytes = pageCount * pageSize;
  return Number.isFinite(logicalBytes) && logicalBytes >= 0 ? logicalBytes : null;
});

/**
 * Estimates the largest useful SQLite snapshot before applying a safety
 * factor. `page_count * page_size` describes the connection's logical database
 * and therefore includes committed pages that are still only in the WAL.
 *
 * If the PRAGMAs are unavailable, the main file plus the physical WAL is a
 * conservative fallback. Failure to inspect either source is deliberately
 * represented as `null`; an indeterminate estimate must not block a legitimate
 * upgrade.
 */
export const estimateMigrationBackupRequiredBytes = (dbPath: string) =>
  Effect.gen(function* () {
    const logicalBytes = yield* logicalDatabaseSizeBytes.pipe(
      Effect.matchCause({
        onFailure: () => null,
        onSuccess: (bytes) => bytes,
      }),
    );
    return yield* Effect.promise(async () => {
      let mainFileBytes: number;
      try {
        mainFileBytes = (await fs.stat(dbPath)).size;
      } catch {
        return null;
      }

      let snapshotBytes: number;
      if (logicalBytes !== null) {
        snapshotBytes = Math.max(mainFileBytes, logicalBytes);
      } else {
        let walBytes = 0;
        try {
          walBytes = (await fs.stat(`${dbPath}-wal`)).size;
        } catch {
          // The WAL is optional, and an unreadable fallback must not make
          // startup less reliable than it was before the space guard existed.
        }
        snapshotBytes = mainFileBytes + walBytes;
      }

      // The VACUUM snapshot and compressed output coexist. Bun's deflater can
      // expand incompressible input beyond zlib's usual bound; reserve 25%
      // overhead plus fixed metadata instead of assuming compression savings.
      const requiredBytes =
        snapshotBytes * MIGRATION_BACKUP_FREE_SPACE_FACTOR +
        Math.ceil(snapshotBytes / 4) +
        64 * 1024;
      return Number.isFinite(requiredBytes) && requiredBytes >= 0 ? requiredBytes : null;
    });
  });

/**
 * Refuses to begin a snapshot the filesystem cannot hold. A `statfs` that is
 * unavailable or racing must never block a legitimate upgrade, so an
 * indeterminate answer is treated as "proceed".
 */
async function assertBackupSpaceAvailable(
  requiredBytes: number | null,
  backupDirectory: string,
): Promise<void> {
  if (requiredBytes === null) return;
  let availableBytes: number;
  try {
    const filesystem = await fs.statfs(backupDirectory);
    availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
  } catch {
    return;
  }
  if (!Number.isFinite(requiredBytes) || !Number.isFinite(availableBytes)) return;
  if (availableBytes < requiredBytes) {
    throw new InsufficientMigrationBackupSpaceError(requiredBytes, availableBytes, backupDirectory);
  }
}

type MigrationBackupPlan = MigrationDivergencePlan;

export type MigrationBackupResult = MigrationBackupPlan & {
  readonly backupPath: string;
  readonly createdAt: string;
};

const attemptPromise = <A>(tryPromise: () => Promise<A>) =>
  Effect.tryPromise({ try: tryPromise, catch: (cause) => cause });

const latestMigrationId = Math.max(...migrationEntries.map(([id]) => id));

function migrationLineageFingerprint(
  recorded: ReadonlyArray<{ readonly migration_id: number; readonly name: string }>,
): string {
  return createHash("sha256")
    .update(JSON.stringify(recorded.map(({ migration_id, name }) => [migration_id, name])))
    .digest("hex");
}

export const inspectMigrationBackupPlan = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `;
  if (tables.length === 0) {
    return null;
  }

  const hasTracker = tables.some((table) => table.name === "effect_sql_migrations");
  if (!hasTracker) {
    return { sourceVersion: "untracked", targetVersion: latestMigrationId };
  }

  const recordedResult = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id ASC
  `.pipe(
    Effect.map((rows) => ({ status: "read" as const, rows })),
    Effect.catch(() => Effect.succeed({ status: "malformed" as const })),
  );
  if (recordedResult.status === "malformed") {
    return { sourceVersion: "malformed-tracker", targetVersion: latestMigrationId };
  }
  const recorded = recordedResult.rows;
  const userTables = tables.filter((table) => table.name !== "effect_sql_migrations");
  if (recorded.length === 0) {
    return userTables.length === 0
      ? null
      : { sourceVersion: "untracked", targetVersion: latestMigrationId };
  }

  const accountRepair = yield* inspectAccountMigrationRepair(recorded);
  const recordedNames = new Map(recorded.map((row) => [row.migration_id, row.name] as const));
  const highWaterMark = recorded[recorded.length - 1]!.migration_id;
  const inspectedNames = new Map(recordedNames);
  for (const row of accountRepair?.removeTrackerRows ?? []) inspectedNames.delete(row.migration_id);
  const migration32Rename = planLegacyMigration32Rename(recordedNames);
  if (migration32Rename !== null) {
    inspectedNames.set(32, migration32Rename);
  }
  for (const repair of planMigrationLineageAliasRepairs(inspectedNames, recordedNames)) {
    if (repair.kind === "rename") {
      inspectedNames.set(repair.migrationId, repair.name);
    } else {
      inspectedNames.delete(repair.migrationId);
    }
  }
  const inspectedHighWaterMark = Math.max(...inspectedNames.keys(), 0);
  if (isReleasedMainMigrationGap(recordedNames)) {
    // This exact released history is a normal upgrade. Keep its backup and
    // recovery marker while allowing the replay to run without import consent.
    return { sourceVersion: "v141-released-main", targetVersion: latestMigrationId };
  }
  // This is the same post-alias predicate the reconciler uses. Sharing it keeps
  // "this database needs consent" and "this database will be replayed" aligned.
  const firstDiverged = findFirstMigrationLineageDivergence(inspectedNames, inspectedHighWaterMark);
  if (firstDiverged !== undefined) {
    const [firstDivergedId, expectedName] = firstDiverged;
    // Shared-lineage divergence is rejected before the migrator mutates data.
    if (firstDivergedId <= LAST_SHARED_LINEAGE_MIGRATION_ID) {
      return null;
    }
    return {
      sourceVersion:
        migration32Rename === null
          ? `imported-v${highWaterMark}-from${firstDivergedId}`
          : `v${highWaterMark}-legacy32`,
      targetVersion: latestMigrationId,
      lineageDivergence: {
        firstDivergedId,
        expectedName,
        recordedName: inspectedNames.get(firstDivergedId) ?? "<missing>",
        highWaterMark,
        lineageFingerprint: migrationLineageFingerprint(recorded),
      },
    };
  }

  if (accountRepair) {
    return {
      sourceVersion: `account-v${highWaterMark}-${accountRepair.fingerprint}`,
      targetVersion: latestMigrationId,
    };
  }
  if (migration32Rename !== null) {
    return { sourceVersion: `v${highWaterMark}-legacy32`, targetVersion: latestMigrationId };
  }

  if (highWaterMark < latestMigrationId) {
    return { sourceVersion: `v${highWaterMark}`, targetVersion: latestMigrationId };
  }
  return null;
});

function compactTimestamp(date: Date): string {
  return date.toISOString().replaceAll(/[-:.]/gu, "");
}

function safeVersionLabel(value: string): string {
  return value.replaceAll(/[^a-zA-Z0-9_-]/gu, "-");
}

async function ensurePrivateBackupDirectory(directory: string): Promise<void> {
  ensurePrivateDirectorySync(directory);
}

async function ensurePrivateRegularFile(filePath: string) {
  await repairPrivateFile(filePath);
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Migration backup is not a regular file: ${filePath}`);
  }
  return stat;
}

async function assertDirectoryIdentity(directory: string, openedStat: Stats): Promise<void> {
  const currentStat = await fs.lstat(directory);
  if (
    !currentStat.isDirectory() ||
    currentStat.isSymbolicLink() ||
    !sameFileIdentity(openedStat, currentStat)
  ) {
    throw new Error(`Directory identity changed while it was open: ${directory}`);
  }
}

function nullOnMissing(cause: unknown): null {
  if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw cause;
}

/**
 * The only guarded way this module is allowed to delete files.
 *
 * `names` lists the directory's regular files (readdir's `isFile()` is already
 * false for symlinks), `lstat` reads one of them, and `unlink` removes one only
 * after re-checking that it is still a regular, non-symlinked file.
 *
 * The directory itself is opened with no-follow semantics and kept open for the
 * whole sweep. This prevents a symlinked backup root from redirecting cleanup
 * into another database's directory; identity checks before every unlink also
 * reject replacement of the root while cleanup is running. A missing directory
 * is not an error — nothing to reclaim is the expected steady state.
 */
type DirectorySweep = {
  readonly names: ReadonlyArray<string>;
  readonly directories: ReadonlyArray<string>;
  readonly lstat: (name: string) => Promise<Stats | null>;
  readonly unlink: (name: string) => Promise<void>;
};

async function withCleanupDirectory(
  directory: string,
  sweep: (context: DirectorySweep) => Promise<void>,
): Promise<void> {
  const pathStat = await fs.lstat(directory).catch(nullOnMissing);
  if (pathStat === null) return;
  if (!pathStat.isDirectory() || pathStat.isSymbolicLink()) {
    throw new Error(`Cleanup root is not a real directory: ${directory}`);
  }

  const run = async (openedStat: Stats) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    await sweep({
      names: entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
      directories: entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      lstat: (name) => fs.lstat(path.join(directory, name)).catch(nullOnMissing),
      unlink: async (name) => {
        const artifactPath = path.join(directory, name);
        const stat = await fs.lstat(artifactPath).catch(nullOnMissing);
        if (!stat || !stat.isFile() || stat.isSymbolicLink()) return;
        await assertDirectoryIdentity(directory, openedStat);
        await fs.unlink(artifactPath).catch((cause) => {
          if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
        });
      },
    });
  };

  // Windows cannot portably open and fsync directory handles. The lstat checks
  // still reject symlink roots there; on Unix, keep an O_NOFOLLOW descriptor
  // open for the entire destructive sweep.
  if (process.platform === "win32") {
    await run(pathStat);
    return;
  }

  const directoryHandle = await fs.open(
    directory,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
  );
  try {
    const openedStat = await directoryHandle.stat();
    if (!openedStat.isDirectory() || !sameFileIdentity(openedStat, pathStat)) {
      throw new Error(`Cleanup root changed while it was opened: ${directory}`);
    }
    await run(openedStat);
  } finally {
    await directoryHandle.close();
  }
}

async function removeOwnedMigrationFile(filePath: string, ownedStat: Stats): Promise<void> {
  await withCleanupDirectory(path.dirname(filePath), async ({ lstat, unlink }) => {
    const name = path.basename(filePath);
    const currentStat = await lstat(name);
    if (currentStat && sameFileIdentity(ownedStat, currentStat)) await unlink(name);
  });
}

/** Streams an immutable snapshot to an exclusively owned private file. */
async function transformMigrationBackup(
  sourcePath: string,
  destinationPath: string,
  direction: "compress" | "decompress",
  signal?: AbortSignal,
): Promise<Stats> {
  const pathStat = await fs.lstat(sourcePath);
  if (!pathStat.isFile() || pathStat.isSymbolicLink()) {
    throw new Error(`Migration backup is not a regular file: ${sourcePath}`);
  }
  const source = await fs.open(
    sourcePath,
    fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW),
  );
  let destination: fs.FileHandle | undefined;
  let ownedStat: Stats | undefined;
  try {
    try {
      const openedStat = await source.stat();
      if (!openedStat.isFile() || !sameFileIdentity(pathStat, openedStat)) {
        throw new Error(`Migration backup changed while it was opened: ${sourcePath}`);
      }
      destination = await fs.open(destinationPath, "wx", 0o600);
      ownedStat = await destination.stat();
      if (process.platform !== "win32") await destination.chmod(0o600);
      // pipeline applies backpressure and waits for stream closure on failure.
      // Let the streams close their handles; autoClose:false can strand writes.
      await pipeline(
        source.createReadStream(),
        direction === "compress" ? createGzip({ level: 1 }) : createGunzip(),
        destination.createWriteStream(),
        signal ? { signal } : {},
      );
      return ownedStat;
    } finally {
      try {
        await source.close();
      } finally {
        await destination?.close();
      }
    }
  } catch (cause) {
    if (ownedStat) {
      await removeOwnedMigrationFile(destinationPath, ownedStat).catch(() => undefined);
    }
    throw cause;
  }
}

const isCompressedMigrationBackup = (backupPath: string) =>
  backupPath.toLowerCase().endsWith(".sqlite.gz");

/**
 * Removes matching regular files from a directory.
 *
 * `olderThanMs` restricts removal to artifacts that have aged past a cutoff.
 * Omitting it removes every match regardless of age, which is only correct for
 * artifacts whose exclusive owner is the caller holding the lifecycle lock.
 */
async function removeRegularFiles(
  directory: string,
  matches: (name: string) => boolean,
  options: { readonly olderThanMs?: number } = {},
): Promise<void> {
  await withCleanupDirectory(directory, async ({ names, lstat, unlink }) => {
    const cutoff =
      options.olderThanMs === undefined
        ? Number.POSITIVE_INFINITY
        : Date.now() - options.olderThanMs;
    await Promise.all(
      names.filter(matches).map(async (name) => {
        if (cutoff !== Number.POSITIVE_INFINITY) {
          const stat = await lstat(name);
          if (!stat || stat.mtimeMs >= cutoff) return;
        }
        await unlink(name);
      }),
    );
  });
}

const removeStaleRegularFiles = (directory: string, matches: (name: string) => boolean) =>
  removeRegularFiles(directory, matches, { olderThanMs: STALE_RECOVERY_ARTIFACT_AGE_MS });

/**
 * Matches the temporary snapshot `createMigrationBackup` writes before renaming
 * a finished backup into place.
 *
 * The leading dot is load-bearing: it is precisely why these orphans never
 * matched the finished-backup prefix that retention pruning filters on, so a
 * stranded partial could never be reclaimed by any existing cleanup path.
 */
function isMigrationBackupPartial(dbBasename: string): (name: string) => boolean {
  const partialPrefix = `.${dbBasename}.pre-migration-`;
  return (name) => name.startsWith(partialPrefix) && name.endsWith(".partial");
}

const SNAPSHOT_FILE_NAME = "snapshot.sqlite";
// SQLite can leave these beside a snapshot it had open when an attempt fails.
const SNAPSHOT_SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;
const SNAPSHOT_DIRECTORY_FILES: ReadonlySet<string> = new Set([
  SNAPSHOT_FILE_NAME,
  ...SNAPSHOT_SIDECAR_SUFFIXES.map((suffix) => `${SNAPSHOT_FILE_NAME}${suffix}`),
]);

/** Removes only the known snapshot files from an unchanged, real scratch directory. */
async function removeOwnedSnapshotDirectory(directory: string, ownedStat: Stats): Promise<void> {
  await assertDirectoryIdentity(directory, ownedStat);
  let empty = false;
  await withCleanupDirectory(directory, async ({ names, directories, unlink }) => {
    if (directories.length > 0 || names.some((name) => !SNAPSHOT_DIRECTORY_FILES.has(name))) return;
    // A symlink or any unknown entry must preserve the entire directory.
    const entries = await fs.readdir(directory, { withFileTypes: true });
    if (entries.some((entry) => !entry.isFile() || !SNAPSHOT_DIRECTORY_FILES.has(entry.name)))
      return;
    await Promise.all([...SNAPSHOT_DIRECTORY_FILES].map(unlink));
    empty = true;
  });
  if (!empty) return;
  await assertDirectoryIdentity(directory, ownedStat);
  await fs.rmdir(directory);
}

/** Reclaims legacy file partials and the private snapshot directory used by VACUUM. */
async function removeMigrationBackupPartials(dbPath: string): Promise<void> {
  const directory = migrationBackupDirectory(dbPath);
  const matches = isMigrationBackupPartial(path.basename(dbPath));
  await withCleanupDirectory(directory, async ({ names, directories, lstat, unlink }) => {
    await Promise.all(names.filter(matches).map(unlink));
    await Promise.all(
      directories
        .filter((name) => matches(name) && name.endsWith(".sqlite.partial"))
        .map(async (name) => {
          const stat = await lstat(name);
          if (stat?.isDirectory() && !stat.isSymbolicLink()) {
            await removeOwnedSnapshotDirectory(path.join(directory, name), stat);
          }
        }),
    );
  });
}

/**
 * Matches a temporary migration-state JSON file before its atomic rename.
 *
 * These land next to the database rather than in the backup directory, so the
 * backup-partial sweep never sees them. The write window is tiny, but a crash
 * inside it strands the file permanently — in the very directory whose file churn
 * is what users notice.
 */
function isAtomicMigrationJsonPartial(basename: string): (name: string) => boolean {
  const partialPrefix = `${basename}.`;
  return (name) => name !== basename && name.startsWith(partialPrefix) && name.endsWith(".partial");
}

const BUNDLE_SIDECAR_SUFFIXES = ["-wal", "-shm"] as const;
const DATABASE_BUNDLE_SUFFIXES = ["", ...BUNDLE_SIDECAR_SUFFIXES] as const;
const FAILED_BUNDLE_SUFFIX_PATTERN =
  /^\.failed-migration-\d{8}T\d{9}Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const BUNDLE_SIDECAR_PATTERN = /-(?:wal|shm)$/u;

/**
 * Matches the compact UTC timestamp every generated artifact carries.
 *
 * `compactTimestamp` has emitted `YYYYMMDDThhmmssmmmZ` for as long as this
 * module has existed, but artifacts written by older releases (the
 * `pre-tracker-repair` snapshots) use the shorter `YYYYMMDDThhmm` form, so both
 * the seconds and the milliseconds are optional and the `Z` is not required.
 * The digit lookarounds stop a longer run of digits from being read as a
 * timestamp that happens to start inside it.
 */
const ARTIFACT_TIMESTAMP_PATTERN =
  /(?<!\d)(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(\d{3})?Z?(?!\d)/gu;

/**
 * Orders retention on the timestamp the writer encoded into the filename.
 *
 * The name is the only ordering key that survives a restore, a copy, or a
 * backup tool, all of which rewrite `mtime` freely — and reordering a family by
 * mtime is how the *newest* snapshot could be the one that gets pruned.
 *
 * Returns `null` for a name whose timestamp cannot be read. Callers must treat
 * that as "retain, never delete": an artifact whose age is unknown cannot be
 * proven older than the ones being kept.
 */
function artifactTimestampMs(name: string): number | null {
  let parsed: number | null = null;
  for (const match of name.matchAll(ARTIFACT_TIMESTAMP_PATTERN)) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    const millisecond = match[7] === undefined ? 0 : Number(match[7]);
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;
    if (hour > 23 || minute > 59 || second > 59) continue;
    parsed = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  }
  return parsed;
}

/**
 * One prefix-delimited family of migration artifacts, and how much of it to keep.
 *
 * `directory` is part of the descriptor on purpose: the snapshot families live
 * in `migrationBackupDirectory(dbPath)` while the failed-migration bundles live
 * beside the database in `path.dirname(dbPath)`, and a family pointed at the
 * wrong tree would either reclaim nothing or reclaim something it does not own.
 */
type MigrationArtifactFamily = {
  readonly directory: string;
  /** Full filename prefix, database basename included. Never matches the live database. */
  readonly prefix: string;
  /** Accepted encodings share one retention cap. */
  readonly suffixes?: ReadonlyArray<string>;
  /** How many of the newest members survive. */
  readonly retention: number;
  /** Members own their SQLite `-wal`/`-shm` sidecars and are reclaimed together. */
  readonly bundled?: boolean;
  readonly protectedMember?: string | undefined;
  /** Repair 0600/regular-file expectations while walking the family. */
  readonly ensurePrivate?: boolean;
};

/**
 * Keeps the newest `retention` members of one family and reclaims the rest.
 *
 * This is the single implementation of retention for every artifact family. The
 * families differ only in where they live, what they are named, how many to
 * keep, and whether they carry sidecars — never in their safety rules, which is
 * why those rules live here once: regular files only, no symlink following, no
 * deletion of a name the prefix does not claim, no deletion of a name whose age
 * cannot be established, and ENOENT tolerated throughout.
 */
async function pruneMigrationArtifactFamily(family: MigrationArtifactFamily): Promise<void> {
  await withCleanupDirectory(family.directory, async ({ names, unlink }) => {
    const present = new Set(names);
    const members = new Set(
      names
        .filter(
          (name) =>
            name.startsWith(family.prefix) &&
            (!family.suffixes || family.suffixes.some((suffix) => name.endsWith(suffix))),
        )
        .map((name) => (family.bundled ? name.replace(BUNDLE_SIDECAR_PATTERN, "") : name)),
    );

    const ranked = (
      await Promise.all(
        [...members].map(async (name) => {
          if (name === family.protectedMember) return null;
          if (family.bundled && !present.has(name)) {
            // A crash can leave only WAL/SHM sidecars. They are not a restorable
            // bundle, so they never occupy a retention slot and are reclaimed
            // outright instead of being ranked against real artifacts.
            await Promise.all(
              BUNDLE_SIDECAR_SUFFIXES.map((sidecar) => unlink(`${name}${sidecar}`)),
            );
            return null;
          }
          // A snapshot caught between compression and removal of its original is
          // one restore point. Its compressed copy takes the slot; the original
          // is left for the compression pass that owns it.
          if (name.endsWith(".sqlite") && present.has(`${name}.gz`)) return null;
          const timestampMs = artifactTimestampMs(name);
          if (timestampMs === null) return null;
          if (
            family.ensurePrivate &&
            (await ensurePrivateRegularFile(path.join(family.directory, name)).catch(
              nullOnMissing,
            )) === null
          ) {
            return null;
          }
          return { name, timestampMs };
        }),
      )
    ).filter(
      (member): member is { readonly name: string; readonly timestampMs: number } =>
        member !== null,
    );

    ranked.sort(
      (left, right) => right.timestampMs - left.timestampMs || right.name.localeCompare(left.name),
    );
    await Promise.all(
      ranked
        .slice(Math.max(0, family.retention - (family.protectedMember ? 1 : 0)))
        .flatMap(({ name }) =>
          family.bundled
            ? ["", ...BUNDLE_SIDECAR_SUFFIXES].map((sidecar) => unlink(`${name}${sidecar}`))
            : // The uncompressed original of an evicted backup goes with it, or the
              // next compression pass would bring the evicted backup back.
              name.endsWith(".sqlite.gz") && present.has(name.slice(0, -".gz".length))
              ? [unlink(name), unlink(name.slice(0, -".gz".length))]
              : [unlink(name)],
        ),
    );
  });
}

/** Restorable snapshots this codebase writes before it migrates a database. */
const preMigrationBackupFamily = (dbPath: string, retention: number): MigrationArtifactFamily => ({
  directory: migrationBackupDirectory(dbPath),
  prefix: `${path.basename(dbPath)}.pre-migration-`,
  suffixes: [".sqlite", ".sqlite.gz"],
  retention,
  ensurePrivate: true,
});

/**
 * Full-size snapshots an older release wrote beside real backups before it
 * repaired a malformed migration tracker.
 *
 * Nothing in this codebase writes them any more and no recovery path can
 * restore from one, so they are pure one-shot diagnostics — which is exactly
 * why no prune ever matched them and why a stranded copy sat unreclaimed for
 * the lifetime of the install. They are the same size as the database itself,
 * and the snapshot taken minutes either side of one is already retained by the
 * `pre-migration` family, so a single newest copy is kept purely as a forensic
 * last resort.
 */
export const TRACKER_REPAIR_SNAPSHOT_RETENTION = 1;

const trackerRepairSnapshotFamily = (dbPath: string): MigrationArtifactFamily => ({
  directory: migrationBackupDirectory(dbPath),
  prefix: `${path.basename(dbPath)}.pre-tracker-repair-`,
  suffixes: [".sqlite"],
  retention: TRACKER_REPAIR_SNAPSHOT_RETENTION,
  ensurePrivate: true,
});

/**
 * The live database an explicit restore moved aside, with its WAL and SHM.
 *
 * These land next to the database rather than in the backup directory. They can
 * hold writes made after the last snapshot, so more than one is kept — but they
 * are also full-size copies, which is why the bound matters.
 */
const failedMigrationBundleFamily = (dbPath: string): MigrationArtifactFamily => ({
  directory: path.dirname(dbPath),
  prefix: `${path.basename(dbPath)}.failed-migration-`,
  retention: FAILED_MIGRATION_BUNDLE_RETENTION,
  bundled: true,
});

const pruneFailedMigrationBundles = (dbPath: string, protectedSuffix?: string): Promise<void> =>
  pruneMigrationArtifactFamily({
    ...failedMigrationBundleFamily(dbPath),
    protectedMember: protectedSuffix ? `${path.basename(dbPath)}${protectedSuffix}` : undefined,
  });

/**
 * Reclaims every artifact family a migration can strand, except the restorable
 * `pre-migration` snapshots.
 *
 * Those are deliberately excluded: this runs on the normal startup path, ahead
 * of the guard that validates the recovery marker, so it must not be able to
 * remove the snapshot the marker points at. The families it does prune are the
 * ones no code path ever restores from, and therefore the ones that could grow
 * without bound — a failed-migration bundle was only ever pruned by the
 * explicit restore command, which most installs never run.
 */
async function pruneUnreferencedMigrationArtifacts(dbPath: string): Promise<void> {
  const protectedSuffix = await readMigrationRecoveryMarker(dbPath)
    .then((marker) =>
      marker?.payload.phase === "migration-restore-in-progress"
        ? readRestoreFailedBundle(marker.payload.restoreFailedBundle)?.suffix
        : undefined,
    )
    // Without a readable marker we cannot prove which failed bundle is in use.
    .catch(() => null);
  await Promise.all([
    pruneMigrationArtifactFamily(trackerRepairSnapshotFamily(dbPath)),
    protectedSuffix === null
      ? Promise.resolve()
      : pruneFailedMigrationBundles(dbPath, protectedSuffix),
  ]);
}

/**
 * Applies retention to every migration artifact family, each independently.
 *
 * Per-family retention is the point: a shared bound would let one family's churn
 * evict another's, and a single prefix match is what left the `failed-migration`
 * and `pre-tracker-repair` families unreclaimable for their entire existence.
 */
export const pruneMigrationBackups = (dbPath: string, retention = MIGRATION_BACKUP_RETENTION) =>
  attemptPromise(async () => {
    // Orphaned partials are unreferenced by construction: the only writer holds
    // the database lifecycle lock, and a partial that outlived its writer can
    // never be promoted to a backup. Reclaim them unconditionally — an age
    // cutoff here is what allowed them to accumulate without bound.
    await removeMigrationBackupPartials(dbPath);
    await Promise.all([
      pruneMigrationArtifactFamily(preMigrationBackupFamily(dbPath, retention)),
      pruneUnreferencedMigrationArtifacts(dbPath),
    ]);
  });

/**
 * Copies the database file to a new path. It must either produce the whole file
 * or reject; the caller removes whatever a rejected copy left behind.
 */
export type MigrationSnapshotCopier = (
  sourcePath: string,
  destinationPath: string,
) => Promise<void>;

export interface CreateMigrationBackupOptions {
  /**
   * Snapshots by copying the checkpointed database file instead of rebuilding it
   * with VACUUM. Worth it only where the copy is a filesystem clone. Any doubt
   * about the copy falls back to the VACUUM snapshot.
   */
  readonly snapshotCopier?: MigrationSnapshotCopier | undefined;
}

/** Names for one snapshot attempt. Each attempt owns a fresh scratch directory. */
function planMigrationSnapshotArtifacts(
  dbPath: string,
  plan: MigrationBackupPlan,
  createdAt: string,
) {
  const backupDirectory = migrationBackupDirectory(dbPath);
  const uniqueSuffix = `${compactTimestamp(new Date(createdAt))}-${randomUUID()}`;
  const finalName = `${path.basename(dbPath)}.pre-migration-${safeVersionLabel(plan.sourceVersion)}-to-v${plan.targetVersion}-${uniqueSuffix}.sqlite`;
  const snapshotDirectory = path.join(backupDirectory, `.${finalName}.partial`);
  return {
    backupDirectory,
    snapshotDirectory,
    temporaryPath: path.join(snapshotDirectory, SNAPSHOT_FILE_NAME),
    uncompressedBackupPath: path.join(backupDirectory, finalName),
    compressedBackupPath: path.join(backupDirectory, `${finalName}.gz`),
    compressedTemporaryPath: path.join(backupDirectory, `.${finalName}.gz.partial`),
  };
}

/**
 * Identity of a database file that has nothing left in its WAL. Every write
 * reaches the WAL before the main file, so an empty WAL and an unchanged main
 * file on both sides of a copy prove the copy saw one consistent database.
 */
async function quiescentDatabaseFingerprint(dbPath: string): Promise<string> {
  const wal = await fs.lstat(`${dbPath}-wal`).catch(nullOnMissing);
  if (wal && wal.size !== 0) throw new Error("The database WAL is not empty.");
  const fingerprint = await restoreFileFingerprint(dbPath);
  if (!fingerprint) throw new Error("The database file is missing.");
  return fingerprint;
}

/** Whether a single-row PRAGMA result carries the expected value. */
const pragmaRowReports = (row: unknown, expected: string) =>
  !!row && typeof row === "object" && Object.values(row).includes(expected);

/**
 * Turns a raw copy of a WAL-mode database into the standalone file a VACUUM
 * snapshot is: rollback-journal mode, structurally sound, no sidecars. Restore
 * and inspection open snapshots read-only and expect exactly that.
 *
 * `quick_check` keeps what `VACUUM INTO` gave for free: a database with a
 * damaged b-tree is refused before any migration runs, instead of being
 * migrated with a snapshot that restore would later reject. Reading the file
 * front to back first keeps SQLite's page-at-a-time reads off the cold clone.
 * Reuse one buffer: allocating a new chunk for every read of a multi-GiB file
 * accounts for seconds of startup time in Electron's Node runtime.
 */
async function convertCopiedSnapshotToStandalone(
  snapshotPath: string,
  expectedBytes: number,
): Promise<void> {
  const warm = await fs.open(
    snapshotPath,
    fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW),
  );
  try {
    const buffer = Buffer.allocUnsafe(Math.min(expectedBytes, 4 * 1024 * 1024));
    let offset = 0;
    while (offset < expectedBytes) {
      const length = Math.min(buffer.length, expectedBytes - offset);
      const { bytesRead } = await warm.read(buffer, 0, length, offset);
      if (bytesRead === 0) throw new Error("The copied snapshot is truncated.");
      offset += bytesRead;
    }
  } finally {
    await warm.close();
  }

  let journalMode: unknown;
  let check: unknown;
  if (process.versions.bun !== undefined) {
    const { Database } = await import("bun:sqlite");
    const database = new Database(snapshotPath);
    try {
      journalMode = database.query("PRAGMA journal_mode = DELETE").get();
      check = database.query("PRAGMA quick_check").get();
    } finally {
      database.close();
    }
  } else {
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(snapshotPath);
    try {
      journalMode = database.prepare("PRAGMA journal_mode = DELETE").get();
      check = database.prepare("PRAGMA quick_check").get();
    } finally {
      database.close();
    }
  }
  if (!pragmaRowReports(journalMode, "delete")) {
    throw new Error("The copied snapshot could not leave WAL mode.");
  }
  if (!pragmaRowReports(check, "ok")) {
    throw new Error("The copied snapshot failed SQLite quick_check.");
  }

  // A rollback journal left behind is an unfinished transaction: not a snapshot.
  if (await fs.lstat(`${snapshotPath}-journal`).catch(nullOnMissing)) {
    throw new Error("The copied snapshot kept a rollback journal.");
  }
  const wal = await fs.lstat(`${snapshotPath}-wal`).catch(nullOnMissing);
  if (wal && wal.size !== 0) throw new Error("The copied snapshot kept WAL content.");
  // Some SQLite builds keep empty WAL files after the last connection closes.
  for (const suffix of ["-wal", "-shm"]) {
    await fs.unlink(`${snapshotPath}${suffix}`).catch(nullOnMissing);
  }

  const handle = await fs.open(
    snapshotPath,
    fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW),
  );
  try {
    const stat = await handle.stat();
    const header = Buffer.alloc(100);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const pageSize = header.readUInt16BE(16) === 1 ? 65_536 : header.readUInt16BE(16);
    if (
      bytesRead !== header.length ||
      !stat.isFile() ||
      stat.size !== expectedBytes ||
      header.toString("latin1", 0, 16) !== "SQLite format 3\u0000" ||
      // Write and read format 1 is rollback-journal mode; 2 would still be WAL.
      header[18] !== 1 ||
      header[19] !== 1 ||
      header.readUInt32BE(28) * pageSize !== stat.size
    ) {
      throw new Error("The copied snapshot is not the expected standalone database.");
    }
  } finally {
    await handle.close();
  }
}

/**
 * Snapshots by copying the live database file after a full checkpoint.
 *
 * The connection holds SQLite's exclusive lock and startup has not released it
 * to any other reader, so nothing writes between the checkpoint and the copy;
 * the fingerprints taken on both sides of the copy verify that instead of
 * assuming it. Fails on any doubt so the caller can take the VACUUM snapshot.
 */
const createCopiedMigrationSnapshot = (
  dbPath: string,
  copier: MigrationSnapshotCopier,
  artifacts: ReturnType<typeof planMigrationSnapshotArtifacts>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const journal = yield* sql<{ readonly journal_mode: string }>`PRAGMA journal_mode`;
    if (journal[0]?.journal_mode?.toLowerCase() !== "wal") {
      return yield* Effect.fail(new Error("The database is not in WAL mode."));
    }
    const checkpoint = yield* sql<{ readonly busy: number }>`PRAGMA wal_checkpoint(TRUNCATE)`;
    if (checkpoint[0]?.busy !== 0) {
      return yield* Effect.fail(new Error("The WAL could not be fully checkpointed."));
    }
    const expectedBytes = yield* logicalDatabaseSizeBytes;
    if (expectedBytes === null) {
      return yield* Effect.fail(new Error("The database size could not be read."));
    }

    let snapshotDirectoryStat: Stats | undefined;
    yield* attemptPromise(async () => {
      // A clone needs no space, but a volume that cannot clone gets a real copy,
      // and the migration then rewrites blocks the snapshot still holds. Refuse
      // here and the VACUUM snapshot's own, larger guard fails startup closed.
      await assertBackupSpaceAvailable(expectedBytes + 64 * 1024, artifacts.backupDirectory);
      const before = await quiescentDatabaseFingerprint(dbPath);
      await fs.mkdir(artifacts.snapshotDirectory, { mode: 0o700 });
      snapshotDirectoryStat = await fs.lstat(artifacts.snapshotDirectory);
      await copier(dbPath, artifacts.temporaryPath);
      await ensurePrivateRegularFile(artifacts.temporaryPath);
      if ((await quiescentDatabaseFingerprint(dbPath)) !== before) {
        throw new Error("The database changed while it was copied.");
      }
      await convertCopiedSnapshotToStandalone(artifacts.temporaryPath, expectedBytes);
      await syncRegularFile(artifacts.temporaryPath);
      await fs.rename(artifacts.temporaryPath, artifacts.uncompressedBackupPath);
      await syncDirectoryEntry(artifacts.backupDirectory);
    }).pipe(
      Effect.ensuring(
        attemptPromise(async () => {
          if (snapshotDirectoryStat) {
            await removeOwnedSnapshotDirectory(
              artifacts.snapshotDirectory,
              snapshotDirectoryStat,
            ).catch(() => undefined);
          }
        }).pipe(Effect.ignore),
      ),
    );
    return artifacts.uncompressedBackupPath;
  }).pipe(Effect.uninterruptible);

export const createMigrationBackup = (
  dbPath: string,
  plan: MigrationBackupPlan,
  options: CreateMigrationBackupOptions = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const backupDirectory = migrationBackupDirectory(dbPath);
    yield* attemptPromise(() => ensurePrivateBackupDirectory(backupDirectory));
    // Unconditional, not age-gated. Every partial found here outlived the
    // process that wrote it, and the 24h staleness cutoff that used to guard
    // this sweep is what let a restart loop accumulate them without bound.
    yield* attemptPromise(() => removeMigrationBackupPartials(dbPath));
    const createdAt = new Date().toISOString();

    if (options.snapshotCopier) {
      const copiedBackupPath = yield* createCopiedMigrationSnapshot(
        dbPath,
        options.snapshotCopier,
        planMigrationSnapshotArtifacts(dbPath, plan, createdAt),
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Copied database snapshot abandoned; taking a VACUUM snapshot", {
            databasePath: dbPath,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
      if (copiedBackupPath !== null) {
        yield* pruneMigrationBackups(dbPath);
        return { ...plan, backupPath: copiedBackupPath, createdAt } satisfies MigrationBackupResult;
      }
    }

    const requiredBytes = yield* estimateMigrationBackupRequiredBytes(dbPath);
    yield* attemptPromise(() => assertBackupSpaceAvailable(requiredBytes, backupDirectory));
    const {
      snapshotDirectory,
      temporaryPath,
      compressedBackupPath: backupPath,
      compressedTemporaryPath,
    } = planMigrationSnapshotArtifacts(dbPath, plan, createdAt);
    let snapshotDirectoryStat: Stats | undefined;
    let compressedStat: Stats | undefined;

    yield* Effect.gen(function* () {
      yield* attemptPromise(async () => {
        // Bun SQLite requires a nonexistent VACUUM target. An exclusive private
        // directory protects its bytes without pre-creating that target file.
        await fs.mkdir(snapshotDirectory, { mode: 0o700 });
        snapshotDirectoryStat = await fs.lstat(snapshotDirectory);
      });
      yield* sql`VACUUM INTO ${temporaryPath}`;
      yield* attemptPromise(async () => {
        await ensurePrivateRegularFile(temporaryPath);
        compressedStat = await transformMigrationBackup(
          temporaryPath,
          compressedTemporaryPath,
          "compress",
        );
        await syncRegularFile(compressedTemporaryPath);
        await fs.rename(compressedTemporaryPath, backupPath);
        await syncDirectoryEntry(backupDirectory);
      });
    }).pipe(
      Effect.ensuring(
        attemptPromise(async () => {
          if (snapshotDirectoryStat) {
            await removeOwnedSnapshotDirectory(snapshotDirectory, snapshotDirectoryStat).catch(
              () => undefined,
            );
          }
          if (compressedStat) {
            await removeOwnedMigrationFile(compressedTemporaryPath, compressedStat).catch(
              () => undefined,
            );
          }
        }).pipe(Effect.ignore),
      ),
      // Keep the lifecycle lock until the pipeline and its cleanup have closed;
      // interrupting an ordinary Promise does not stop its filesystem writes.
      Effect.uninterruptible,
    );
    yield* pruneMigrationBackups(dbPath);
    return { ...plan, backupPath, createdAt } satisfies MigrationBackupResult;
  });

/** Durably replaces private JSON in one atomic rename; never leaves a partial behind. */
async function writePrivateJsonFile(filePath: string, payload: unknown): Promise<void> {
  const temporaryPath = `${filePath}.${randomUUID()}.partial`;
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await ensurePrivateRegularFile(temporaryPath);
    await syncRegularFile(temporaryPath);
    await fs.rename(temporaryPath, filePath);
    await syncDirectoryEntry(path.dirname(filePath));
  } catch (cause) {
    await fs.unlink(temporaryPath).catch(() => undefined);
    throw cause;
  }
}

function migrationRecoveryPayload(dbPath: string, backup: MigrationBackupResult) {
  return {
    version: 1,
    databasePath: dbPath,
    backupPath: backup.backupPath,
    sourceVersion: backup.sourceVersion,
    targetVersion: backup.targetVersion,
    lineageDivergence: backup.lineageDivergence ?? null,
    phase: "migration-in-progress",
    createdAt: backup.createdAt,
    resumeAttempts: 0,
    restore: {
      executable: "synara-restore-migration-backup",
      arguments: [dbPath],
    },
    recovery:
      "Stop every Synara process, then run the explicit migration-backup restore command for this database.",
  } as const;
}

const writeRecoveryMarker = (dbPath: string, payload: Record<string, unknown>) =>
  attemptPromise(() => writePrivateJsonFile(migrationRecoveryMarkerPath(dbPath), payload));

const writeCompletedMigrationProvenance = (dbPath: string, payload: Record<string, unknown>) =>
  attemptPromise(() =>
    writePrivateJsonFile(migrationBackupProvenancePath(dbPath), {
      ...payload,
      version: 1,
      databasePath: dbPath,
      phase: "migration-completed",
      completedAt: new Date().toISOString(),
    }),
  );

const removeRecoveryMarker = (dbPath: string) =>
  attemptPromise(async () => {
    await fs.unlink(migrationRecoveryMarkerPath(dbPath));
    await syncDirectoryEntry(path.dirname(dbPath));
  });

const removeRecoveryMarkerIfPresent = async (dbPath: string): Promise<void> => {
  try {
    await fs.unlink(migrationRecoveryMarkerPath(dbPath));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
    throw cause;
  }
  await syncDirectoryEntry(path.dirname(dbPath));
};

export interface RunWithPreMigrationBackupOptions extends CreateMigrationBackupOptions {
  readonly divergenceConsent?: string | undefined;
}

export const runWithPreMigrationBackup = <A, E, R>(
  dbPath: string,
  migration: Effect.Effect<A, E, R>,
  options: RunWithPreMigrationBackupOptions = {},
) =>
  Effect.gen(function* () {
    const plan = yield* inspectMigrationBackupPlan;
    if (plan) {
      const challenge = createMigrationDivergenceConsentChallenge(dbPath, plan);
      if (challenge && options.divergenceConsent !== challenge.consentToken) {
        return yield* Effect.fail(new MigrationDivergenceConsentRequiredError(challenge));
      }
    }
    const backup = plan
      ? yield* createMigrationBackup(dbPath, plan, { snapshotCopier: options.snapshotCopier })
      : null;
    const recoveryPayload = backup ? migrationRecoveryPayload(dbPath, backup) : null;
    if (recoveryPayload) {
      // This write-ahead marker must be durable before migrations can mutate
      // the live database. A later startup will fail closed until an operator
      // explicitly restores the known-good snapshot.
      yield* writeRecoveryMarker(dbPath, recoveryPayload);
    }
    const result = yield* migration;
    if (recoveryPayload) {
      yield* writeCompletedMigrationProvenance(dbPath, recoveryPayload);
      yield* removeRecoveryMarker(dbPath);
    }
    return result;
  });

/**
 * Restores a standalone SQLite migration snapshot. The caller must stop every
 * process using the database first; stale WAL/SHM files are moved aside with
 * the failed main database so they cannot replay into the restored snapshot.
 */
const restoreSqliteMigrationBackup = (input: {
  readonly dbPath: string;
  readonly backupPath: string;
  readonly latestSupportedMigrationId: number;
  readonly beforeLiveDatabaseSwap: (stagedDatabasePath: string) => Promise<RestoreFailedBundle>;
  readonly afterLiveDatabaseRollback: () => Promise<void>;
}) =>
  attemptPromise(async () => {
    const compressed = isCompressedMigrationBackup(input.backupPath);
    const sourceInspection = compressed
      ? null
      : await inspectSqliteMigrationBackup(input.backupPath);
    if (sourceInspection) {
      assertMigrationBackupCompatible(sourceInspection, input.latestSupportedMigrationId);
    }
    const dbDirectory = path.dirname(input.dbPath);
    const dbBasename = path.basename(input.dbPath);
    await removeStaleRegularFiles(
      dbDirectory,
      (name) => name.startsWith(`${dbBasename}.`) && name.endsWith(".restore"),
    );
    const restoredTemporaryPath = `${input.dbPath}.${randomUUID()}.restore`;
    let restoredTemporaryStat: Stats | undefined;
    try {
      if (compressed) {
        restoredTemporaryStat = await transformMigrationBackup(
          input.backupPath,
          restoredTemporaryPath,
          "decompress",
        );
      } else {
        await fs.copyFile(input.backupPath, restoredTemporaryPath, fsConstants.COPYFILE_EXCL);
        restoredTemporaryStat = await fs.lstat(restoredTemporaryPath);
      }
      await ensurePrivateRegularFile(restoredTemporaryPath);
      await syncRegularFile(restoredTemporaryPath);
      const copiedInspection = await inspectSqliteMigrationBackup(restoredTemporaryPath);
      assertMigrationBackupCompatible(copiedInspection, input.latestSupportedMigrationId);
      if (sourceInspection && copiedInspection.migrationId !== sourceInspection.migrationId) {
        throw new Error(`Migration backup changed while it was copied: ${input.backupPath}`);
      }
    } catch (cause) {
      if (restoredTemporaryStat) {
        await removeOwnedMigrationFile(restoredTemporaryPath, restoredTemporaryStat).catch(
          () => undefined,
        );
      }
      throw cause;
    }

    const moved: Array<readonly [string, string]> = [];
    let failedBundle: RestoreFailedBundle;
    try {
      failedBundle = await input.beforeLiveDatabaseSwap(restoredTemporaryPath);
      for (const [index, suffix] of DATABASE_BUNDLE_SUFFIXES.entries()) {
        const source = `${input.dbPath}${suffix}`;
        const destination = `${input.dbPath}${failedBundle.suffix}${suffix}`;
        const expected = failedBundle.files[index];
        const sourceFingerprint = await restoreFileFingerprint(source);
        const destinationFingerprint = await restoreFileFingerprint(destination);
        // The lifecycle lock excludes other Synara writers. Only continue an
        // earlier move when the destination is the exact file recorded before
        // the swap, and never rename over an existing destination.
        if (
          sourceFingerprint === null &&
          expected !== null &&
          destinationFingerprint === expected
        ) {
          continue;
        }
        if (destinationFingerprint !== null || sourceFingerprint !== expected) {
          throw new Error(`Migration restore database bundle changed: ${source}`);
        }
        if (sourceFingerprint !== null) {
          await fs.rename(source, destination);
          moved.push([source, destination]);
        }
      }
      await fs.rename(restoredTemporaryPath, input.dbPath);
    } catch (cause) {
      // Rollback is valid only before the restored main database is installed.
      await removeOwnedMigrationFile(restoredTemporaryPath, restoredTemporaryStat).catch(
        () => undefined,
      );
      let rollbackSucceeded = true;
      for (const [source, destination] of moved.reverse()) {
        await fs.rename(destination, source).catch(() => {
          rollbackSucceeded = false;
        });
      }
      if (rollbackSucceeded) {
        await input.afterLiveDatabaseRollback();
      }
      throw cause;
    }

    // Make the database/WAL/SHM swap durable before the caller records the
    // completed restore and clears the marker. Until both happen, a crash or
    // cleanup failure remains an explicit, retryable recovery state.
    await syncDirectoryEntry(path.dirname(input.dbPath));
    await pruneFailedMigrationBundles(input.dbPath, failedBundle.suffix);
    await syncDirectoryEntry(path.dirname(input.dbPath));
  });

interface SqliteMigrationBackupInspection {
  readonly migrationId: number;
  readonly lineage: "canonical" | "imported" | "incompatible";
}

export async function inspectSqliteMigrationBackup(
  backupPath: string,
): Promise<SqliteMigrationBackupInspection> {
  const backupStat = await fs.lstat(backupPath);
  if (!backupStat.isFile() || backupStat.isSymbolicLink()) {
    throw new Error(`Migration backup is not a regular file: ${backupPath}`);
  }

  let integrity: unknown;
  let migration: SqliteMigrationBackupInspection;
  if (process.versions.bun !== undefined) {
    const { Database } = await import("bun:sqlite");
    const database = new Database(backupPath, { readonly: true });
    try {
      integrity = database.query("PRAGMA integrity_check").get();
      migration = readBunMigrationInspection(database);
    } finally {
      database.close();
    }
  } else {
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(backupPath, { readOnly: true });
    try {
      integrity = database.prepare("PRAGMA integrity_check").get();
      migration = readNodeMigrationInspection(database);
    } finally {
      database.close();
    }
  }
  if (
    !integrity ||
    typeof integrity !== "object" ||
    !Object.values(integrity as Record<string, unknown>).includes("ok")
  ) {
    throw new Error(`Migration backup failed SQLite integrity_check: ${backupPath}`);
  }
  return migration;
}

async function inspectMigrationBackupFile(
  backupPath: string,
): Promise<SqliteMigrationBackupInspection> {
  if (!isCompressedMigrationBackup(backupPath)) return inspectSqliteMigrationBackup(backupPath);
  // Match the existing startup partial sweep if inspection is killed mid-stream.
  const temporaryPath = path.join(
    path.dirname(backupPath),
    `.${path.basename(backupPath)}.${randomUUID()}.partial`,
  );
  const ownedStat = await transformMigrationBackup(backupPath, temporaryPath, "decompress");
  try {
    return await inspectSqliteMigrationBackup(temporaryPath);
  } finally {
    await removeOwnedMigrationFile(temporaryPath, ownedStat);
  }
}

function readBunMigrationInspection(
  database: import("bun:sqlite").Database,
): SqliteMigrationBackupInspection {
  const tracker = database
    .query(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
    )
    .get();
  if (!tracker) return inspectMigrationRows([]);
  return inspectMigrationRows(
    database
      .query(
        "SELECT migration_id AS migrationId, name FROM effect_sql_migrations ORDER BY migration_id ASC",
      )
      .all(),
    (query) => database.query(query).all() as Record<string, unknown>[],
  );
}

function readNodeMigrationInspection(
  database: import("node:sqlite").DatabaseSync,
): SqliteMigrationBackupInspection {
  const tracker = database
    .prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
    )
    .get();
  if (!tracker) return inspectMigrationRows([]);
  return inspectMigrationRows(
    database
      .prepare(
        "SELECT migration_id AS migrationId, name FROM effect_sql_migrations ORDER BY migration_id ASC",
      )
      .all(),
    (query) => database.prepare(query).all() as Record<string, unknown>[],
  );
}

function inspectMigrationRows(
  rows: ReadonlyArray<unknown>,
  query?: (sql: string) => Record<string, unknown>[],
): SqliteMigrationBackupInspection {
  const originalNamesById = new Map<number, string>();
  for (const row of rows) {
    const migration = row as { readonly migrationId?: unknown; readonly name?: unknown };
    if (
      typeof migration.migrationId !== "number" ||
      !Number.isSafeInteger(migration.migrationId) ||
      migration.migrationId < 0 ||
      typeof migration.name !== "string"
    ) {
      throw new Error("Migration backup has an unreadable migration tracker.");
    }
    if (originalNamesById.has(migration.migrationId))
      throw new Error("Duplicate migration identity");
    originalNamesById.set(migration.migrationId, migration.name);
  }

  const recordedNames = new Map(originalNamesById);
  const releasedMainGap = isReleasedMainMigrationGap(recordedNames);
  const accountRepair = planAccountMigrationRepair(
    [...recordedNames].map(([migration_id, name]) => ({ migration_id, name })),
  );
  if (accountRepair) {
    if (!query) throw new Error("Account schema inspection unavailable");
    validateAccountMigrationSchema(
      query("PRAGMA table_info(account_usage_sync)"),
      query("SELECT * FROM account_usage_sync"),
      accountRepair.requiresIdentity,
    );
    for (const row of accountRepair.removeTrackerRows) recordedNames.delete(row.migration_id);
  }
  const legacy32 = planLegacyMigration32Rename(recordedNames);
  if (legacy32) recordedNames.set(32, legacy32);
  for (const repair of planMigrationLineageAliasRepairs(recordedNames, originalNamesById)) {
    if (repair.kind === "rename") {
      recordedNames.set(repair.migrationId, repair.name);
    } else {
      recordedNames.delete(repair.migrationId);
    }
  }
  const migrationId = Math.max(...recordedNames.keys(), 0);
  const divergence = findFirstMigrationLineageDivergence(recordedNames, migrationId);
  return {
    migrationId,
    lineage:
      divergence === undefined || releasedMainGap
        ? "canonical"
        : divergence[0] > LAST_SHARED_LINEAGE_MIGRATION_ID
          ? "imported"
          : "incompatible",
  };
}

function assertMigrationBackupCompatible(
  inspection: SqliteMigrationBackupInspection,
  latestSupportedMigrationId: number,
): void {
  if (inspection.lineage === "incompatible") {
    throw new Error("Migration backup has an unrecognized migration lineage.");
  }
  if (inspection.lineage === "canonical" && inspection.migrationId > latestSupportedMigrationId) {
    throw new Error(
      `Migration backup schema ${inspection.migrationId} is newer than this build ` +
        `(latest supported migration: ${latestSupportedMigrationId}).`,
    );
  }
}

export type MigrationRecoveryMarker = {
  readonly markerPath: string;
  readonly backupPath: string;
  /** How many times startup has already re-run the interrupted migration. */
  readonly resumeAttempts: number;
  /** The marker verbatim, so a resume can bump one field without losing the rest. */
  readonly payload: Record<string, unknown>;
};

function generatedBackupNamePattern(dbPath: string): RegExp {
  const escapedBasename = path.basename(dbPath).replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `^${escapedBasename}\\.pre-migration-[A-Za-z0-9_-]+-to-v\\d+-\\d{8}T\\d{9}Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.sqlite(?:\\.gz)?$`,
    "iu",
  );
}

async function readRegularFileNoFollow(filePath: string): Promise<string> {
  const pathStat = await fs.lstat(filePath);
  if (!pathStat.isFile() || pathStat.isSymbolicLink()) {
    throw new Error(`Path is not a real regular file: ${filePath}`);
  }
  const flags =
    process.platform === "win32"
      ? fsConstants.O_RDONLY
      : fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW;
  const handle = await fs.open(filePath, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`Path is not a regular file: ${filePath}`);
    if (process.platform !== "win32" && (stat.dev !== pathStat.dev || stat.ino !== pathStat.ino)) {
      throw new Error(`Path identity changed while it was opened: ${filePath}`);
    }
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

async function readMigrationBackupRecord(
  dbPath: string,
  recordPath: string,
  recordLabel: string,
): Promise<MigrationRecoveryMarker | null> {
  let recordText: string;
  try {
    recordText = await readRegularFileNoFollow(recordPath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }

  const record = JSON.parse(recordText) as {
    readonly databasePath?: unknown;
    readonly backupPath?: unknown;
  };
  if (record.databasePath !== dbPath || typeof record.backupPath !== "string") {
    throw new Error(`Invalid ${recordLabel}: ${recordPath}`);
  }
  const resumeState = parseMigrationRecoveryResumeState(recordText);
  if (resumeState === null) {
    throw new Error(`${recordLabel} has an unreadable resume counter: ${recordPath}`);
  }
  const backupDirectory = path.resolve(migrationBackupDirectory(dbPath));
  const backupDirectoryStat = await fs.lstat(backupDirectory);
  if (!backupDirectoryStat.isDirectory() || backupDirectoryStat.isSymbolicLink()) {
    throw new Error(`Invalid migration backup directory: ${backupDirectory}`);
  }
  const backupPath = path.resolve(record.backupPath);
  const backupName = path.basename(backupPath);
  if (
    record.backupPath !== backupPath ||
    path.dirname(backupPath) !== backupDirectory ||
    !generatedBackupNamePattern(dbPath).test(backupName)
  ) {
    throw new Error(`${recordLabel} references an invalid backup: ${backupPath}`);
  }
  const backupStat = await fs.lstat(backupPath);
  if (!backupStat.isFile() || backupStat.isSymbolicLink()) {
    throw new Error(`${recordLabel} references a non-regular backup: ${backupPath}`);
  }
  const canonicalBackupDirectory = await fs.realpath(backupDirectory);
  const canonicalBackupPath = await fs.realpath(backupPath);
  if (path.dirname(canonicalBackupPath) !== canonicalBackupDirectory) {
    throw new Error(`${recordLabel} backup escapes its canonical directory: ${backupPath}`);
  }
  return {
    markerPath: recordPath,
    backupPath,
    resumeAttempts: resumeState.attempts,
    payload: record as Record<string, unknown>,
  };
}

const readMigrationRecoveryMarker = (dbPath: string) =>
  readMigrationBackupRecord(
    dbPath,
    migrationRecoveryMarkerPath(dbPath),
    "migration recovery marker",
  );

const readCompletedMigrationProvenance = (dbPath: string) =>
  readMigrationBackupRecord(
    dbPath,
    migrationBackupProvenancePath(dbPath),
    "migration backup provenance",
  );

export async function inspectCompletedMigrationBackupForSchemaTooNew(
  dbPath: string,
  input: {
    readonly databaseMigrationId: number;
    readonly latestSupportedMigrationId: number;
  },
): Promise<MigrationSchemaTooNewRecovery> {
  let record: MigrationRecoveryMarker | null;
  try {
    record = await readCompletedMigrationProvenance(dbPath);
  } catch {
    return { kind: "restore-unavailable", reason: "invalid-provenance" };
  }
  if (!record) {
    return { kind: "restore-unavailable", reason: "missing-provenance" };
  }
  if (
    record.payload.phase !== "migration-completed" ||
    record.payload.targetVersion !== input.databaseMigrationId
  ) {
    return { kind: "restore-unavailable", reason: "invalid-provenance" };
  }

  let inspection: SqliteMigrationBackupInspection;
  try {
    inspection = await inspectMigrationBackupFile(record.backupPath);
  } catch {
    return { kind: "restore-unavailable", reason: "invalid-backup" };
  }
  if (
    inspection.lineage === "incompatible" ||
    (inspection.lineage === "canonical" &&
      inspection.migrationId > input.latestSupportedMigrationId)
  ) {
    return { kind: "restore-unavailable", reason: "incompatible-backup" };
  }
  return {
    kind: "restore-available",
    backupPath: record.backupPath,
    provenancePath: record.markerPath,
    backupMigrationId: inspection.migrationId,
  };
}

async function sha256OfFile(
  filePath: string,
  decompress: boolean,
  signal: AbortSignal | undefined,
): Promise<string> {
  const handle = await fs.open(
    filePath,
    fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : fsConstants.O_NOFOLLOW),
  );
  const hash = createHash("sha256");
  const consume = async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) hash.update(chunk);
  };
  const options = signal ? { signal } : {};
  try {
    if (decompress) {
      await pipeline(handle.createReadStream(), createGunzip(), consume, options);
    } else {
      await pipeline(handle.createReadStream(), consume, options);
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

/**
 * Which backup the completed-migration provenance names, read without the
 * validation that requires the backup to still exist. `unknown` means the
 * record is unreadable, so nothing it might name may be removed.
 */
async function provenanceBackupReference(dbPath: string): Promise<string | null | "unknown"> {
  try {
    const record = JSON.parse(
      await readRegularFileNoFollow(migrationBackupProvenancePath(dbPath)),
    ) as { readonly backupPath?: unknown } | null;
    return typeof record?.backupPath === "string" ? record.backupPath : "unknown";
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "ENOENT" ? null : "unknown";
  }
}

/**
 * Replaces finished uncompressed snapshots with compressed copies.
 *
 * A copied snapshot is published uncompressed so startup does not wait for
 * gzip. This runs later, in the process that holds the database lifecycle lock,
 * and leaves the same `.sqlite.gz` backup a VACUUM snapshot produces.
 *
 * Every step keeps a restorable backup on disk and a record that names one: the
 * compressed copy is verified against the original and made durable first, the
 * provenance is repointed second, and only then is the original removed. A
 * crash between steps leaves both files, which the next pass finishes. An
 * abort removes only the unfinished compressed file.
 */
export async function compressSettledMigrationBackups(
  dbPath: string,
  signal?: AbortSignal,
): Promise<void> {
  // A pending recovery owns every backup. This throws on an unreadable marker.
  if ((await readMigrationRecoveryMarker(dbPath)) !== null) return;
  const directory = migrationBackupDirectory(dbPath);
  const isSnapshot = generatedBackupNamePattern(dbPath);
  await withCleanupDirectory(directory, async ({ names, lstat, unlink }) => {
    for (const name of names
      .filter((candidate) => isSnapshot.test(candidate) && !isCompressedMigrationBackup(candidate))
      .toSorted()) {
      signal?.throwIfAborted();
      const sourcePath = path.join(directory, name);
      const compressedPath = `${sourcePath}.gz`;
      const sourceStat = await ensurePrivateRegularFile(sourcePath);

      // An existing compressed copy was verified and synced before its rename.
      if (!(await lstat(`${name}.gz`))) {
        const filesystem = await fs.statfs(directory).catch(() => null);
        if (filesystem && Number(filesystem.bavail) * Number(filesystem.bsize) < sourceStat.size) {
          throw new Error(`Not enough free disk space to compress ${sourcePath}.`);
        }
        const partialPath = path.join(directory, `.${name}.gz.partial`);
        const partialStat = await transformMigrationBackup(
          sourcePath,
          partialPath,
          "compress",
          signal,
        );
        try {
          const [original, roundTrip] = [
            await sha256OfFile(sourcePath, false, signal),
            await sha256OfFile(partialPath, true, signal),
          ];
          const current = await fs.lstat(sourcePath);
          if (
            original !== roundTrip ||
            !sameFileIdentity(sourceStat, current) ||
            current.size !== sourceStat.size ||
            current.mtimeMs !== sourceStat.mtimeMs
          ) {
            throw new Error(`Compressed migration backup does not match ${sourcePath}.`);
          }
          await syncRegularFile(partialPath);
          await fs.rename(partialPath, compressedPath);
          await syncDirectoryEntry(directory);
        } catch (cause) {
          await removeOwnedMigrationFile(partialPath, partialStat).catch(() => undefined);
          throw cause;
        }
      }
      await ensurePrivateRegularFile(compressedPath);

      const referenced = await provenanceBackupReference(dbPath);
      if (referenced === "unknown") continue;
      if (referenced === sourcePath) {
        const provenance = await readCompletedMigrationProvenance(dbPath);
        if (provenance?.backupPath !== sourcePath) continue;
        await writePrivateJsonFile(provenance.markerPath, {
          ...provenance.payload,
          backupPath: compressedPath,
        });
      }
      await unlink(name);
      await syncDirectoryEntry(directory);
    }
  });
}

/**
 * Runs {@link compressSettledMigrationBackups} as an interruptible effect.
 * Interruption aborts the pass and then waits for its file handles to close, so
 * the lifecycle lock is never released over a write still in flight.
 */
export const compressSettledMigrationBackupsEffect = (dbPath: string) =>
  Effect.suspend(() => {
    const controller = new AbortController();
    let pass: Promise<void> = Promise.resolve();
    return Effect.tryPromise({
      try: () => (pass = compressSettledMigrationBackups(dbPath, controller.signal)),
      catch: (cause) => cause,
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.promise(() => {
          controller.abort();
          return pass.then(
            () => undefined,
            () => undefined,
          );
        }),
      ),
    );
  });

/**
 * Reclaims stranded migration artifacts before startup can fail closed.
 *
 * A database that already needs recovery never reaches the backup path, so this
 * must run ahead of {@link requireNoPendingMigrationRecovery}. Without it a
 * wedged install keeps every partial its restart loop produced — the failure
 * mode that filled hundreds of gigabytes in minutes.
 *
 * Four things are swept: snapshot partials, marker partials, provenance
 * partials, and artifact families that no recovery path can restore from.
 * Removing partials unconditionally is safe only
 * because every caller holds the database lifecycle lock, which makes this
 * process their sole owner; the retained families are bounded rather than
 * emptied. It never removes a finished `pre-migration` backup, never a live
 * marker, never the database or its WAL/SHM.
 */
export const reclaimOrphanedMigrationArtifacts = (dbPath: string) =>
  attemptPromise(async () => {
    const markerPath = migrationRecoveryMarkerPath(dbPath);
    const provenancePath = migrationBackupProvenancePath(dbPath);
    await Promise.all([
      removeMigrationBackupPartials(dbPath),
      removeRegularFiles(
        path.dirname(markerPath),
        isAtomicMigrationJsonPartial(path.basename(markerPath)),
      ),
      removeRegularFiles(
        path.dirname(provenancePath),
        isAtomicMigrationJsonPartial(path.basename(provenancePath)),
      ),
      pruneUnreferencedMigrationArtifacts(dbPath),
    ]);
  }).pipe(Effect.ignore);

/** Read-only startup guard. It never restores, renames, or removes recovery files. */
export const requireNoPendingMigrationRecovery = (dbPath: string) =>
  attemptPromise(async () => {
    const marker = await readValidatedRecoveryMarker(dbPath);
    if (marker) {
      throw new MigrationRecoveryRequiredError(dbPath, marker.markerPath, marker.backupPath);
    }
  });

async function readValidatedRecoveryMarker(
  dbPath: string,
): Promise<MigrationRecoveryMarker | null> {
  try {
    return await readMigrationRecoveryMarker(dbPath);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new MigrationRecoveryRequiredError(
      dbPath,
      migrationRecoveryMarkerPath(dbPath),
      "unknown",
      `The recovery marker could not be validated: ${detail}.`,
    );
  }
}

/**
 * Read-only startup gate that permits a bounded self-heal.
 *
 * Returns the pending marker when startup is still allowed to re-run the
 * interrupted migration, `null` when nothing is pending, and fails closed with
 * {@link MigrationRecoveryRequiredError} once the resume budget is spent or the
 * marker cannot be validated. Like the strict guard, it never restores,
 * renames, or removes anything.
 */
export const inspectPendingMigrationRecovery = (dbPath: string) =>
  attemptPromise(async () => {
    const marker = await readValidatedRecoveryMarker(dbPath);
    if (!marker) return null;
    const target = marker.payload.targetVersion;
    if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 1) {
      throw new MigrationRecoveryRequiredError(
        dbPath,
        marker.markerPath,
        marker.backupPath,
        "The interrupted migration has an invalid target version.",
      );
    }
    const restoring = marker.payload.phase === "migration-restore-in-progress";
    if (target > latestMigrationId && !restoring) {
      throw new Error(
        `This database has an interrupted migration targeting schema ${target}, but this build supports ${latestMigrationId}. Update Synara before resuming.`,
      );
    }
    if (restoring || marker.resumeAttempts >= MIGRATION_RECOVERY_MAX_RESUME_ATTEMPTS) {
      throw new MigrationRecoveryRequiredError(
        dbPath,
        marker.markerPath,
        marker.backupPath,
        restoring
          ? "An explicit migration backup restore did not finish."
          : `Startup already re-ran the interrupted migration ${marker.resumeAttempts} time(s) without success.`,
      );
    }
    return marker;
  });

/**
 * Re-runs the migration an earlier startup was interrupted during.
 *
 * Deliberately does *not* take a fresh backup and does *not* rewrite the
 * marker's backup pointer: the snapshot this database must fall back to is the
 * one captured before the first attempt. Re-snapshotting here would both point
 * recovery at an already-broken database and copy the full file on every
 * restart — the exact behaviour that filled disks in the field.
 *
 * The attempt is charged to the durable budget *before* the migration runs, so
 * a process that dies mid-migration still consumes one attempt and the loop
 * terminates. Only success clears the marker. Effect's SQL migrator rolls its
 * transaction back when a migration statement fails, so treating a
 * duplicate-looking error as success would merely hide the restore point while
 * leaving the same migration ready to fail again on the next startup.
 */
export const resumeMarkedMigration = <A, E, R>(
  dbPath: string,
  marker: MigrationRecoveryMarker,
  migration: Effect.Effect<A, E, R>,
  options: RunWithPreMigrationBackupOptions = {},
) =>
  Effect.gen(function* () {
    if (marker.payload.targetVersion !== latestMigrationId) {
      // Approval for an imported lineage is bound to the reviewed target and
      // tracker. A different build must review any divergence still on disk.
      const plan = yield* inspectMigrationBackupPlan;
      const challenge = plan && createMigrationDivergenceConsentChallenge(dbPath, plan);
      if (challenge && options.divergenceConsent !== challenge.consentToken) {
        return yield* Effect.fail(new MigrationDivergenceConsentRequiredError(challenge));
      }
    }
    yield* Effect.logWarning("Resuming an interrupted database migration", {
      databasePath: dbPath,
      backupPath: marker.backupPath,
      previousAttempts: marker.resumeAttempts,
      remainingAttempts: MIGRATION_RECOVERY_MAX_RESUME_ATTEMPTS - marker.resumeAttempts,
    });
    const resumedPayload = {
      ...marker.payload,
      targetVersion: latestMigrationId,
      resumeAttempts: marker.resumeAttempts + 1,
      lastResumeAt: new Date().toISOString(),
    };
    yield* attemptPromise(() => writePrivateJsonFile(marker.markerPath, resumedPayload));
    const result = yield* migration;
    const sql = yield* SqlClient.SqlClient;
    const [completed] = yield* sql<{ readonly migrationId: number | null }>`
      SELECT MAX(migration_id) AS migrationId FROM effect_sql_migrations
    `;
    if (completed?.migrationId !== latestMigrationId) {
      return yield* Effect.fail(new Error("Resumed migration did not reach the expected schema."));
    }
    yield* writeCompletedMigrationProvenance(dbPath, resumedPayload);
    yield* removeRecoveryMarker(dbPath);
    yield* Effect.logInfo("Interrupted database migration completed on resume", {
      databasePath: dbPath,
    });
    return result;
  });

type RestoreFailedBundle = {
  readonly suffix: string;
  readonly files: ReadonlyArray<string | null>;
};

function readRestoreFailedBundle(value: unknown): RestoreFailedBundle | null {
  if (value === undefined) return null;
  const bundle = value as Partial<RestoreFailedBundle> | null;
  if (
    !bundle ||
    typeof bundle.suffix !== "string" ||
    !FAILED_BUNDLE_SUFFIX_PATTERN.test(bundle.suffix) ||
    !Array.isArray(bundle.files) ||
    bundle.files.length !== DATABASE_BUNDLE_SUFFIXES.length ||
    bundle.files.some((file) => file !== null && typeof file !== "string")
  ) {
    throw new Error("Migration restore marker has an invalid database bundle.");
  }
  return { suffix: bundle.suffix, files: bundle.files };
}

async function restoreFileFingerprint(filePath: string): Promise<string | null> {
  const file = await fs.lstat(filePath, { bigint: true }).catch((cause: unknown) => {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  });
  if (!file) return null;
  if (!file.isFile()) throw new Error(`Restore database is not a regular file: ${filePath}`);
  return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}`;
}

async function requireStandaloneRestoredDatabase(dbPath: string): Promise<void> {
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = await fs.lstat(`${dbPath}${suffix}`).catch((cause: unknown) => {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw cause;
    });
    if (sidecar) throw new Error(`Restored database has an unexpected sidecar: ${dbPath}${suffix}`);
  }
}

async function recordCompletedRestore(dbPath: string, marker: Record<string, unknown>) {
  await writePrivateJsonFile(migrationBackupProvenancePath(dbPath), {
    ...marker,
    phase: "migration-restored",
    restoredAt: new Date().toISOString(),
  });
}

/**
 * Explicit one-shot restore path for the active recovery marker or the latest
 * completed migration provenance. The operator must stop every Synara process
 * before invoking it; startup itself deliberately never calls this function.
 */
export interface RestoreMarkedMigrationBackupOptions {
  readonly expectedBackupPath?: string | undefined;
  readonly expectedProvenancePath?: string | undefined;
}

export const restoreMarkedMigrationBackup = (
  dbPath: string,
  options: RestoreMarkedMigrationBackupOptions = {},
) =>
  withDatabaseLifecycleLock(
    dbPath,
    attemptPromise(async () => {
      const hasExpectedCompletedBackup =
        options.expectedBackupPath !== undefined || options.expectedProvenancePath !== undefined;
      if (
        hasExpectedCompletedBackup &&
        (options.expectedBackupPath === undefined || options.expectedProvenancePath === undefined)
      ) {
        throw new Error("Both expected migration backup and provenance paths are required.");
      }
      const activeMarker = await readMigrationRecoveryMarker(dbPath);
      const restoringMarker =
        activeMarker?.payload.phase === "migration-restore-in-progress" ? activeMarker : null;
      if (
        hasExpectedCompletedBackup &&
        activeMarker &&
        restoringMarker?.backupPath !== options.expectedBackupPath
      ) {
        throw new Error("A different migration recovery is active for this database.");
      }
      const completedProvenance =
        hasExpectedCompletedBackup || !activeMarker
          ? await readCompletedMigrationProvenance(dbPath)
          : restoringMarker
            ? await readCompletedMigrationProvenance(dbPath).catch(() => null)
            : null;
      if (
        hasExpectedCompletedBackup &&
        (completedProvenance?.backupPath !== options.expectedBackupPath ||
          completedProvenance?.markerPath !== options.expectedProvenancePath)
      ) {
        throw new Error("Completed migration provenance no longer matches the selected backup.");
      }
      if (restoringMarker) {
        const { restoreId, restoredDatabaseFingerprint } = restoringMarker.payload;
        const installed =
          typeof restoreId === "string" &&
          restoreId.length > 0 &&
          typeof restoredDatabaseFingerprint === "string" &&
          (await restoreFileFingerprint(dbPath)) === restoredDatabaseFingerprint;
        const recorded =
          completedProvenance?.payload.phase === "migration-restored" &&
          completedProvenance.backupPath === restoringMarker.backupPath;
        if (
          recorded &&
          (!installed ||
            completedProvenance.payload.restoreId !== restoreId ||
            completedProvenance.payload.restoredDatabaseFingerprint !== restoredDatabaseFingerprint)
        ) {
          throw new Error("The completed restore no longer matches this migration recovery.");
        }
        if (installed) {
          await requireStandaloneRestoredDatabase(dbPath);
          await syncDirectoryEntry(path.dirname(dbPath));
          if (!recorded) await recordCompletedRestore(dbPath, restoringMarker.payload);
          await removeRecoveryMarkerIfPresent(dbPath);
          return;
        }
      }
      const record = activeMarker ?? completedProvenance;
      if (!record) {
        throw new Error(
          `No migration recovery marker or completed backup provenance exists for ${dbPath}.`,
        );
      }

      const restoringCompletedProvenance = record === completedProvenance;
      if (restoringCompletedProvenance) {
        if (record.payload.phase !== "migration-completed") {
          throw new Error(`Migration backup provenance is not restorable: ${record.markerPath}`);
        }
        const liveInspection = await inspectSqliteMigrationBackup(dbPath);
        if (record.payload.targetVersion !== liveInspection.migrationId) {
          throw new Error(
            `Migration backup provenance does not describe the current database: ${record.markerPath}`,
          );
        }
      }
      const restoreMarkerPath = migrationRecoveryMarkerPath(dbPath);
      const previousFailedBundle = readRestoreFailedBundle(
        restoringMarker?.payload.restoreFailedBundle,
      );
      let restoreMarkerPayload: Record<string, unknown> = {
        ...record.payload,
        version: 1,
        databasePath: dbPath,
        backupPath: record.backupPath,
        phase: "migration-restore-in-progress",
        restoreId:
          typeof restoringMarker?.payload.restoreId === "string"
            ? restoringMarker.payload.restoreId
            : randomUUID(),
        restoreStartedAt: new Date().toISOString(),
        resumeAttempts: MIGRATION_RECOVERY_MAX_RESUME_ATTEMPTS,
      };
      await Effect.runPromise(
        restoreSqliteMigrationBackup({
          dbPath,
          backupPath: record.backupPath,
          latestSupportedMigrationId: latestMigrationId,
          // Defer the fail-closed marker until the backup has been copied and
          // verified. If the live swap then rolls back completely, restore the
          // marker state that existed before this explicit attempt.
          beforeLiveDatabaseSwap: async (stagedPath) => {
            const fingerprint = await restoreFileFingerprint(stagedPath);
            if (!fingerprint) throw new Error(`Staged database is missing: ${stagedPath}`);
            // A rename within this directory keeps the staged file's identity.
            // Record it before swapping so a retry can finish an installed
            // restore even when writing its completed provenance failed.
            const failedBundle = previousFailedBundle ?? {
              suffix: `.failed-migration-${compactTimestamp(new Date())}-${randomUUID()}`,
              files: await Promise.all(
                DATABASE_BUNDLE_SUFFIXES.map((suffix) =>
                  restoreFileFingerprint(`${dbPath}${suffix}`),
                ),
              ),
            };
            restoreMarkerPayload = {
              ...restoreMarkerPayload,
              restoredDatabaseFingerprint: fingerprint,
              restoreFailedBundle: failedBundle,
            };
            await writePrivateJsonFile(restoreMarkerPath, restoreMarkerPayload);
            return failedBundle;
          },
          afterLiveDatabaseRollback: restoringCompletedProvenance
            ? () => removeRecoveryMarkerIfPresent(dbPath)
            : () => writePrivateJsonFile(record.markerPath, record.payload),
        }),
      );
      await recordCompletedRestore(dbPath, restoreMarkerPayload);
      await removeRecoveryMarkerIfPresent(dbPath);
    }).pipe(Effect.uninterruptible),
  );
