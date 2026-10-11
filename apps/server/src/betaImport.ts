import { inspectSqliteMigrationBackup } from "./persistence/MigrationBackup";
import { REMOTE_IMPORT_SUSPENSION_FILE } from "./remoteFeaturePolicy";
// FILE: betaImport.ts
// Purpose: Beta-side consumer of the stable app's "Copy my data to Beta" handoff.
// Layer: Startup hook — runs before the beta server creates/opens its own database.
//
// Stable writes `<betaHome>/import-requested.json` when the user picks
// "Copy my data to Beta". The beta server finds the marker here (baseDir is the
// beta home), snapshots the stable home with a consistent `VACUUM INTO` copy of
// `userdata/state.sqlite` plus the small non-database files, then deletes the
// marker and reports through `<betaHome>/import-result.json` for the stable UI.
//
// The marker file is untrusted input: the source path is resolved and must not
// point back at this install's own home before anything is read or written.

import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  cpSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import * as asyncFs from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";

import {
  BETA_IMPORT_REQUEST_FILE_NAME,
  BETA_IMPORT_RESULT_FILE_NAME,
  BETA_IMPORT_STORAGE_FILE_NAME,
  SYNARA_STABLE_HOME_ENV,
  type BetaImportRequest,
} from "@synara/shared/betaChannel";
import {
  isContainedPath,
  resolveRealPathForCreateWithinRoot,
} from "./workspace/realPathContainment";
import { realpathNearestExisting } from "./realpathNearestExisting";

/** Entries that describe this install's live runtime, not user data. */
const EXCLUDED_STATE_ENTRIES = new Set([
  "environment-id",
  "remote-trust",
  "remote-connections.json",
  REMOTE_IMPORT_SUSPENSION_FILE,
  "logs",
  "diagnostics",
  "environment-id",
  "device-boot-ownership.json",
  "server-runtime.json",
  "quit-resume.json",
  BETA_IMPORT_REQUEST_FILE_NAME,
  BETA_IMPORT_RESULT_FILE_NAME,
  BETA_IMPORT_STORAGE_FILE_NAME,
]);

/**
 * `state.sqlite` plus every adjacent sidecar that belongs to the live
 * database — WAL/SHM/journal files, the `.lifecycle-lock/` directory, and the
 * importer's own `.import-*` staging files all share this stem.
 */
const STATE_DB_ENTRY_PATTERN = /^state\.sqlite(?:[.-].*)?$/;

/**
 * A marker left behind by an aborted handoff must never import over a beta
 * home that has since accumulated its own data. Requests older than this are
 * discarded instead of consumed.
 */
const IMPORT_REQUEST_MAX_AGE_MS = 60 * 60 * 1000;

const sqlStringLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

function readImportRequest(markerPath: string): BetaImportRequest | null {
  try {
    const parsed = JSON.parse(readFileSync(markerPath, "utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.version !== 1 ||
      typeof parsed.requestedAt !== "string" ||
      typeof parsed.sourceHomeDir !== "string" ||
      parsed.sourceHomeDir.trim() === ""
    ) {
      return null;
    }
    return parsed as BetaImportRequest;
  } catch {
    return null;
  }
}

function writeImportResult(betaHomeDir: string, result: { ok: boolean; error?: string }): void {
  const resultPath = join(betaHomeDir, BETA_IMPORT_RESULT_FILE_NAME);
  const tempPath = `${resultPath}.tmp-${process.pid}`;
  writeFileSync(
    tempPath,
    `${JSON.stringify({ version: 1, completedAt: new Date().toISOString(), ...result })}\n`,
    "utf8",
  );
  renameSync(tempPath, resultPath);
}

function rejectLinkedEntry(path: string): boolean {
  if (lstatSync(path).isSymbolicLink()) {
    throw new Error(`Cannot import a linked state entry: ${path}`);
  }
  return true;
}

/**
 * Overlay-merge a source directory over beta's existing one: beta-only files
 * survive, stable files win on collision. A link on either side fails the
 * import — it could point the beta home at stable's live files.
 */
function overlayCopyDir(
  sourcePath: string,
  stagedPath: string,
  existingPath: string,
  sourceFilter: (path: string) => boolean = rejectLinkedEntry,
): void {
  const existing = lstatSync(existingPath, { throwIfNoEntry: false });
  if (existing?.isDirectory()) {
    cpSync(existingPath, stagedPath, {
      recursive: true,
      force: true,
      filter: rejectLinkedEntry,
    });
  } else if (existing?.isSymbolicLink()) {
    throw new Error(`Cannot replace a linked Beta state entry: ${existingPath}`);
  }
  cpSync(sourcePath, stagedPath, {
    recursive: true,
    force: true,
    filter: sourceFilter,
  });
}

/**
 * Portable home-level directories copied alongside `userdata`. User skills and
 * MCP client credentials move with the user; single-use pairing secrets under
 * `mcp/pending-pairing/` stay behind — they are bound to stable's runtime.
 */
const HOME_LEVEL_COPY_SPECS = [
  { relativeDir: "skills" },
  { relativeDir: join("mcp", "credentials") },
] as const;

/** A staged home-level dir and the beta-home path it commits to. */
interface HomeDirCommitPair {
  readonly stagedPath: string;
  readonly targetPath: string;
}

/**
 * Check every component below the home, not just the leaf: an ordinary
 * credentials directory can still be reached through a linked mcp parent.
 */
function rejectLinkedHomePath(homeDir: string, relativeDir: string): void {
  let path = homeDir;
  for (const component of relativeDir.split(sep)) {
    path = join(path, component);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Cannot import through a linked state entry: ${path}`);
    }
  }
}

/** Staged/target pairs for the home-level dirs; a missing source is skipped. */
function copyHomeLevelDirs(
  sourceHomeDir: string,
  stagedHomeDir: string,
  betaHomeDir: string,
): HomeDirCommitPair[] {
  const pairs: HomeDirCommitPair[] = [];
  for (const { relativeDir } of HOME_LEVEL_COPY_SPECS) {
    rejectLinkedHomePath(sourceHomeDir, relativeDir);
    const sourcePath = join(sourceHomeDir, relativeDir);
    const source = lstatSync(sourcePath, { throwIfNoEntry: false });
    if (source === undefined) continue;
    if (source.isSymbolicLink()) {
      throw new Error(`Cannot import a linked state entry: ${sourcePath}`);
    }
    if (!source.isDirectory()) continue;
    rejectLinkedHomePath(betaHomeDir, relativeDir);
    const stagedPath = join(stagedHomeDir, relativeDir);
    mkdirSync(resolve(stagedPath, ".."), { recursive: true });
    overlayCopyDir(sourcePath, stagedPath, join(betaHomeDir, relativeDir));
    pairs.push({ stagedPath, targetPath: join(betaHomeDir, relativeDir) });
  }
  return pairs;
}

function copyStateEntries(
  sourceStateDir: string,
  stagedStateDir: string,
  existingStateDir: string,
): string[] {
  mkdirSync(stagedStateDir, { recursive: true });
  const copiedEntries: string[] = [];
  for (const entry of readdirSync(sourceStateDir)) {
    if (EXCLUDED_STATE_ENTRIES.has(entry)) continue;
    if (STATE_DB_ENTRY_PATTERN.test(entry)) continue;
    if (entry.endsWith(".lifecycle-lock")) continue;
    const sourcePath = join(sourceStateDir, entry);
    const stagedPath = join(stagedStateDir, entry);
    const stats = lstatSync(sourcePath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Cannot import a linked state entry: ${sourcePath}`);
    }
    if (stats.isDirectory()) {
      // Overlay semantics keep beta-only files inside a shared directory,
      // such as provider secrets absent from stable.
      overlayCopyDir(sourcePath, stagedPath, join(existingStateDir, entry), (path) => {
        const relative = path.slice(sourcePath.length + 1);
        if (
          entry === "secrets" &&
          /^(?:host-identity|device-identity|host-secrets-sync-key|remote-tls|remote-trust)(?:[.\/\-]|$)/.test(
            relative,
          )
        )
          return false;
        return rejectLinkedEntry(path);
      });
    } else if (stats.isFile()) {
      cpSync(sourcePath, stagedPath, { force: true });
    } else {
      continue;
    }
    copiedEntries.push(entry);
  }
  return copiedEntries;
}

/** Sidecars that carry committed state. `-shm` is only a rebuildable index. */
const SNAPSHOT_SIDECAR_SUFFIXES = ["-wal", "-journal"] as const;
const LIVE_SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;
const LIVE_COPY_ATTEMPTS = 5;

/**
 * Identifies the moments a live copy can tear: a checkpoint rewrites the main
 * file (size/mtime change) and a WAL restart rewrites the WAL header salts.
 */
function liveDatabaseSignature(sourceDbPath: string): string {
  const main = statSync(sourceDbPath);
  let walHeader = "none";
  try {
    const fd = openSync(`${sourceDbPath}-wal`, "r");
    try {
      const header = Buffer.alloc(32);
      walHeader = header.subarray(0, readSync(fd, header, 0, 32, 0)).toString("hex");
    } finally {
      closeSync(fd);
    }
  } catch {
    // No WAL: nothing to tear against.
  }
  return `${main.size}:${main.mtimeMs}:${walHeader}`;
}

async function vacuumInto(sourceDbPath: string, targetPath: string): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(sourceDbPath);
  try {
    database.exec(`VACUUM INTO ${sqlStringLiteral(targetPath)}`);
  } finally {
    database.close();
  }
}

/**
 * File-level snapshot of a database another process holds open. The stable
 * server keeps `state.sqlite` under `PRAGMA locking_mode = EXCLUSIVE`, so no
 * second connection can `VACUUM INTO` it while it runs. The main file and WAL
 * are only a consistent pair if no checkpoint or WAL restart lands between
 * the two copies, so the copy is retried until the database signature is the
 * same before and after, and fails rather than import a torn pair. Appends to
 * the WAL during the copy are fine: a torn tail frame fails its checksum and
 * is discarded on recovery.
 */
export function copyLiveDatabase(
  sourceDbPath: string,
  stagingDir: string,
  signature: (dbPath: string) => string = liveDatabaseSignature,
): string {
  const stagedDbPath = join(stagingDir, "state.sqlite");
  for (let attempt = 0; attempt < LIVE_COPY_ATTEMPTS; attempt += 1) {
    rmSync(stagingDir, { recursive: true, force: true });
    mkdirSync(stagingDir, { recursive: true });
    const before = signature(sourceDbPath);
    cpSync(sourceDbPath, stagedDbPath, { force: true });
    for (const suffix of SNAPSHOT_SIDECAR_SUFFIXES) {
      const sidecarPath = `${sourceDbPath}${suffix}`;
      if (existsSync(sidecarPath) && statSync(sidecarPath).isFile()) {
        cpSync(sidecarPath, join(stagingDir, `state.sqlite${suffix}`), { force: true });
      }
    }
    if (signature(sourceDbPath) === before) return stagedDbPath;
  }
  throw new Error("Synara kept rewriting its database during the copy. Try again in a moment.");
}

async function snapshotStableDatabase(
  sourceDbPath: string,
  targetDbPath: string,
  latestMigrationId: number,
): Promise<void> {
  const stagingPath = `${targetDbPath}.import-${process.pid}`;
  const stagingDir = `${stagingPath}.src`;
  rmSync(stagingPath, { force: true });
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(resolve(targetDbPath, ".."), { recursive: true });
  try {
    try {
      await vacuumInto(sourceDbPath, stagingPath);
    } catch {
      // VACUUM INTO refuses an existing target; drop any partial output.
      rmSync(stagingPath, { force: true });
      const stagedDbPath = copyLiveDatabase(sourceDbPath, stagingDir);
      // Opening the staged copy replays its WAL, so the vacuumed output is a
      // fully checkpointed database — and a corrupt copy surfaces here as an
      // error instead of landing in the beta home.
      await vacuumInto(stagedDbPath, stagingPath);
    }
    const inspection = await inspectSqliteMigrationBackup(stagingPath);
    if (inspection.migrationId > latestMigrationId) {
      throw new Error(
        "Synara is newer than this Synara Beta. Update Synara Beta, then copy your data again.",
      );
    }
    if (inspection.lineage === "incompatible")
      throw new Error("Unrecognized migration lineage in Stable data.");
    const { DatabaseSync } = await import("node:sqlite");
    const staged = new DatabaseSync(stagingPath);
    try {
      const columns = staged.prepare("PRAGMA table_info(account_usage_sync)").all();
      if (columns.length > 0) {
        const identity = columns.some((column) => column.name === "account_identity");
        staged.exec(
          `UPDATE account_usage_sync SET watermark_minute = NULL, last_failure_at = NULL${identity ? ", account_identity = NULL" : ""}`,
        );
      }
    } finally {
      staged.close();
    }
    // A leftover WAL from an earlier unclean beta exit is not tied to a
    // database file and would replay old pages over the imported one.
    for (const suffix of LIVE_SIDECAR_SUFFIXES) {
      rmSync(`${targetDbPath}${suffix}`, { force: true });
    }
    renameSync(stagingPath, targetDbPath);
  } finally {
    rmSync(stagingPath, { force: true });
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

/**
 * Drops worktree pointers that would aim beta at stable's home. Only the two
 * path columns are nulled — branch/ref columns stay so history survives. The
 * projections and canonical events carry the same fields, so clear both to
 * keep replay from restoring the old paths. Missing tables or columns mean an
 * older database shape: leave it alone instead of failing the import.
 * Failure here fails the import before anything commits.
 */
async function clearSourceHomeWorktreePaths(
  stagedDbPath: string,
  sourceHomeDir: string,
): Promise<void> {
  // Same lazy load as readMigrationHighWaterMark: node:sqlite is only needed
  // on the import path, not for every server start.
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(stagedDbPath);
  try {
    const tables = new Set(
      (
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name),
    );
    // Resolve each distinct pointer once, including missing worktree suffixes.
    // Filesystem identity handles case-insensitive volumes and source aliases.
    const canonicalPaths = new Map<string, string>();
    const pointsIntoSourceHome = async (candidate: string): Promise<boolean> => {
      if (!isAbsolute(candidate)) return false;
      let current = resolve(candidate);
      while (true) {
        let canonicalPath = canonicalPaths.get(current);
        if (canonicalPath === undefined) {
          canonicalPath = await Effect.runPromise(
            realpathNearestExisting(current).pipe(Effect.provide(NodeServices.layer)),
          );
          canonicalPaths.set(current, canonicalPath);
        }
        if (isContainedPath(sourceHomeDir, canonicalPath)) return true;
        // An outward link still traverses Stable's home. Inspect its ancestors
        // so Beta never retains a dependency on that home's paths or aliases.
        const parent = dirname(current);
        if (parent === current) return false;
        current = parent;
      }
    };
    database.exec("BEGIN");
    for (const table of ["threads", "projection_threads"] as const) {
      if (!tables.has(table)) continue;
      const columns = new Set(
        (
          database.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      );
      const nullables = ["worktree_path", "associated_worktree_path"].filter((column) =>
        columns.has(column),
      );
      if (nullables.length === 0) continue;
      // Clear each matching field separately so an external associated path survives.
      for (const column of nullables) {
        const paths = database
          .prepare(
            `SELECT rowid AS rowId, ${column} AS path FROM ${table} WHERE typeof(${column}) = 'text'`,
          )
          .all() as Array<{ rowId: number; path: string }>;
        const clearPath = database.prepare(`UPDATE ${table} SET ${column} = NULL WHERE rowid = ?`);
        for (const { rowId, path } of paths) {
          if (await pointsIntoSourceHome(path)) clearPath.run(rowId);
        }
      }
    }
    // Replayed canonical events must not restore pointers removed above.
    if (tables.has("orchestration_events")) {
      for (const key of ["worktreePath", "associatedWorktreePath"] as const) {
        const paths = database
          .prepare(
            `SELECT rowid AS rowId, json_extract(payload_json, '$.${key}') AS path
             FROM orchestration_events
             WHERE event_type IN ('thread.created', 'thread.meta-updated')
               AND json_type(payload_json, '$.${key}') = 'text'`,
          )
          .all() as Array<{ rowId: number; path: string }>;
        const clearPath = database.prepare(
          `UPDATE orchestration_events
           SET payload_json = json_set(payload_json, '$.${key}', NULL)
           WHERE rowid = ?`,
        );
        for (const { rowId, path } of paths) {
          if (await pointsIntoSourceHome(path)) clearPath.run(rowId);
        }
      }
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
}

function commitStagedImport(
  stagedStateDir: string,
  targetStateDir: string,
  copiedEntries: readonly string[],
  homeDirPairs: readonly HomeDirCommitPair[] = [],
): void {
  mkdirSync(targetStateDir, { recursive: true });
  const backupDir = mkdtempSync(join(resolve(targetStateDir, ".."), ".beta-import-backup-"));
  const committed: Array<{ readonly targetPath: string; readonly hadPrevious: boolean }> = [];
  const commitPath = (targetPath: string, stagedPath: string): void => {
    const backupPath = join(backupDir, String(committed.length));
    const hadPrevious = lstatSync(targetPath, { throwIfNoEntry: false }) !== undefined;
    if (hadPrevious) renameSync(targetPath, backupPath);
    committed.push({ targetPath, hadPrevious });
    if (lstatSync(stagedPath, { throwIfNoEntry: false }) !== undefined) {
      mkdirSync(resolve(targetPath, ".."), { recursive: true });
      renameSync(stagedPath, targetPath);
    }
  };

  try {
    for (const name of [
      ...copiedEntries,
      ...LIVE_SIDECAR_SUFFIXES.map((suffix) => `state.sqlite${suffix}`),
      "state.sqlite",
    ]) {
      commitPath(join(targetStateDir, name), join(stagedStateDir, name));
    }
    // Home-level dirs commit in the same unit: a failed rename rolls every
    // state entry back too, never a half-imported beta home.
    for (const { stagedPath, targetPath } of homeDirPairs) {
      commitPath(targetPath, stagedPath);
    }
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (let index = committed.length - 1; index >= 0; index -= 1) {
      const record = committed[index];
      if (record === undefined) continue;
      try {
        rmSync(record.targetPath, { recursive: true, force: true });
        if (record.hadPrevious) {
          mkdirSync(resolve(record.targetPath, ".."), { recursive: true });
          renameSync(join(backupDir, String(index)), record.targetPath);
        }
      } catch (rollbackError) {
        rollbackErrors.push(`${record.targetPath}: ${String(rollbackError)}`);
      }
    }
    if (rollbackErrors.length > 0) {
      // Preserve the backup for manual recovery instead of deleting the only
      // remaining copy of Beta data after a filesystem failure.
      throw new Error(
        `Beta import failed and rollback was incomplete. Previous data remains at ${backupDir}: ${rollbackErrors.join("; ")}`,
        { cause: error },
      );
    }
    rmSync(backupDir, { recursive: true, force: true });
    throw error;
  }

  rmSync(backupDir, { recursive: true, force: true });
}

/** Stable homes a beta may import from: the one stable handed over, else the default. */
export function allowedImportSourceHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  const handedOver = env[SYNARA_STABLE_HOME_ENV]?.trim();
  return [handedOver ? resolve(handedOver) : resolve(homedir(), ".synara")];
}

export async function runBetaImportIfRequested(input: {
  readonly betaHomeDir: string;
  readonly stateDir: string;
  /** Newest migration this beta build knows; newer source databases are refused. */
  readonly latestMigrationId: number;
  readonly allowedSourceHomes?: readonly string[];
}): Promise<{ readonly consumed: boolean; readonly ok: boolean; readonly error?: string }> {
  const markerPath = join(input.betaHomeDir, BETA_IMPORT_REQUEST_FILE_NAME);
  if (!existsSync(markerPath)) {
    return { consumed: false, ok: true };
  }

  const pendingStoragePath = join(input.betaHomeDir, BETA_IMPORT_STORAGE_FILE_NAME);
  const finish = async (ok: boolean, error?: string) => {
    await asyncFs.rm(pendingStoragePath, { force: true }).catch(() => undefined);
    try {
      writeImportResult(input.betaHomeDir, { ok, ...(error ? { error } : {}) });
    } catch {
      // Result reporting is best-effort.
    }
    try {
      // recursive: a stray directory named like the marker must not throw
      // here — any throw out of this path is a StartupError on every launch.
      rmSync(markerPath, { recursive: true, force: true });
    } catch {
      // The marker is gone or unremovable; startup continues either way.
    }
    return { consumed: true, ok, ...(error ? { error } : {}) };
  };

  const request = readImportRequest(markerPath);
  if (!request) {
    return finish(false, "import marker was malformed");
  }

  const requestedAtMs = Date.parse(request.requestedAt);
  if (Number.isFinite(requestedAtMs) && Date.now() - requestedAtMs > IMPORT_REQUEST_MAX_AGE_MS) {
    // A stale marker would overwrite beta data accumulated since it was
    // written; delete it without importing and without touching any older
    // import-result the stable UI may still show.
    try {
      rmSync(markerPath, { recursive: true, force: true });
    } catch {
      // best effort
    }
    await asyncFs.rm(pendingStoragePath, { force: true }).catch(() => undefined);
    return { consumed: true, ok: true };
  }

  const sourceHomeDir = resolve(request.sourceHomeDir);
  if (sourceHomeDir === resolve(input.betaHomeDir)) {
    return finish(false, "import source points at the beta home itself");
  }
  if (!(input.allowedSourceHomes ?? allowedImportSourceHomes()).includes(sourceHomeDir)) {
    return finish(false, "import source is not the Synara data folder");
  }

  const sourceStateDir = join(sourceHomeDir, "userdata");
  const sourceDbPath = join(sourceStateDir, "state.sqlite");
  if (!existsSync(sourceDbPath)) {
    return finish(false, `stable database not found at ${sourceDbPath}`);
  }

  try {
    const realSourceHome = realpathSync(sourceHomeDir);
    const realBetaHome = realpathSync(input.betaHomeDir);
    if (
      isContainedPath(realSourceHome, realBetaHome) ||
      isContainedPath(realBetaHome, realSourceHome)
    ) {
      return finish(false, "Stable and beta homes must not overlap");
    }
    const targetStateDir = await resolveRealPathForCreateWithinRoot(
      input.betaHomeDir,
      input.stateDir,
    );
    if (!targetStateDir || targetStateDir === realBetaHome) {
      return finish(false, "beta state folder must stay inside the beta home");
    }
    for (const sourcePath of [
      sourceStateDir,
      sourceDbPath,
      ...LIVE_SIDECAR_SUFFIXES.map((suffix) => `${sourceDbPath}${suffix}`),
    ]) {
      if (lstatSync(sourcePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
        return finish(false, `Cannot import a linked state entry: ${sourcePath}`);
      }
    }
    if (lstatSync(input.stateDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      return finish(false, "beta state folder cannot be a symbolic link");
    }
    // Validate and copy every source entry before changing Beta. An unreadable
    // secret or a linked file must not report success after replacing its DB.
    const stagedRoot = mkdtempSync(join(input.betaHomeDir, ".beta-import-"));
    try {
      const stagedStateDir = join(stagedRoot, "userdata");
      await snapshotStableDatabase(
        sourceDbPath,
        join(stagedStateDir, "state.sqlite"),
        input.latestMigrationId,
      );
      // De-point before commit: a failure here fails the import while beta's
      // live database is still untouched.
      await clearSourceHomeWorktreePaths(join(stagedStateDir, "state.sqlite"), realSourceHome);
      const copiedEntries = copyStateEntries(sourceStateDir, stagedStateDir, input.stateDir);
      writeFileSync(
        join(stagedStateDir, REMOTE_IMPORT_SUSPENSION_FILE),
        JSON.stringify({ version: 1, reason: "stable-import" }),
        { mode: 0o600 },
      );
      copiedEntries.push(REMOTE_IMPORT_SUSPENSION_FILE);
      const pendingStorage = await asyncFs.lstat(pendingStoragePath).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      });
      if (pendingStorage) {
        if (!pendingStorage.isFile()) {
          throw new Error("Cannot import a linked or non-file browser settings snapshot");
        }
        await asyncFs.copyFile(
          pendingStoragePath,
          join(stagedStateDir, BETA_IMPORT_STORAGE_FILE_NAME),
        );
      }
      // Commit or clear a previous unacknowledged snapshot with the database.
      copiedEntries.push(BETA_IMPORT_STORAGE_FILE_NAME);
      const stagedHomeDir = join(stagedRoot, "home");
      const homeDirPairs = copyHomeLevelDirs(sourceHomeDir, stagedHomeDir, input.betaHomeDir);
      commitStagedImport(stagedStateDir, input.stateDir, copiedEntries, homeDirPairs);
    } finally {
      rmSync(stagedRoot, { recursive: true, force: true });
    }
    return finish(true);
  } catch (error) {
    return finish(false, error instanceof Error ? error.message : String(error));
  }
}
