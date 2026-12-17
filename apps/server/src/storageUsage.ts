import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import type {
  ServerCleanStorageInput,
  ServerManagedWorktree,
  ServerStorageCategoryId,
  ServerStorageCleanup,
  ServerStorageUsage,
  ServerStorageWorktree,
  ServerStorageWorktreeStatus,
  ServerWorktreeFolders,
} from "@synara/contracts";
import { migrationBackupDirectory } from "@synara/shared/migrationRecovery";
import { Cause, Effect, type Scope } from "effect";

import { SYNARA_CODEX_HOME_OVERLAY_DIR } from "./codexHomePaths.ts";
import type { ServerConfigShape } from "./config.ts";
import type { GitCoreShape } from "./git/Services/GitCore.ts";
import {
  discardEmptyManagedWorktreeParent,
  listManagedWorktreeSnapshotPaths,
  type ManagedWorktreeThreadRef,
  managedWorktreeSnapshotsDir,
} from "./managedWorktrees.ts";
import {
  measureBytes,
  measureWorktreeBytes,
  measureWorktreeFolders,
  SHARED_DEPENDENCIES_EXCLUDED,
} from "./storageSize.ts";
import { isContainedPath } from "./workspace/realPathContainment.ts";

const STATUS_MAX_AGE_MS = 2 * 60_000;
const SIZE_MAX_AGE_MS = 60 * 60_000;
const SCAN_CONCURRENCY = 3;
/** A draft chat creates its worktree before any chat record points at it. */
const NEW_WORKTREE_GRACE_MS = 24 * 60 * 60_000;
/** Git unlinks hundreds of thousands of dependency files here; its default limit would stop halfway. */
const REMOVE_WORKTREE_TIMEOUT_MS = 10 * 60_000;
const ROTATED_LOG_PATTERN = /\.log\.\d+$/u;

const KEPT_WORKTREE_MESSAGE: Record<Exclude<ServerStorageWorktreeStatus, "safe">, string> = {
  "in-use": "Kept because an active chat or project uses it.",
  recent: "Kept because it was created in the last 24 hours.",
  "uncommitted-changes": "Kept because it has uncommitted changes.",
  "unreferenced-commits": "Kept because it has commits that are on no branch.",
  unknown: "Kept because Git could not check it.",
};

export interface StorageOwners {
  readonly threads: ReadonlyArray<ManagedWorktreeThreadRef>;
  readonly activeDirectories: ReadonlyArray<string>;
}

export interface StorageUsageDependencies {
  readonly config: Pick<
    ServerConfigShape,
    | "attachmentsDir"
    | "baseDir"
    | "dbPath"
    | "homeDir"
    | "logsDir"
    | "providerLogsDir"
    | "stateDir"
    | "worktreesDir"
  >;
  readonly git: Pick<GitCoreShape, "execute" | "removeWorktree" | "withMutation">;
  readonly listWorktrees: Effect.Effect<ReadonlyArray<ServerManagedWorktree>, unknown>;
  readonly readOwners: Effect.Effect<StorageOwners, unknown>;
  readonly stopWorktreeSetup: (worktreePath: string) => Promise<void>;
  readonly now?: () => number;
}

export interface StorageUsageService {
  readonly read: (input: {
    readonly refresh?: boolean | undefined;
  }) => Effect.Effect<ServerStorageUsage>;
  readonly readFolders: (worktreePath: string) => Effect.Effect<ServerWorktreeFolders, Error>;
  readonly clean: (input: ServerCleanStorageInput) => Effect.Effect<ServerStorageUsage, Error>;
  readonly forgetWorktree: (worktreePath: string) => void;
}

const errorMessage = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).trim() || "Unknown error.";

const attempt = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });

const canonicalPath = (target: string) => fs.realpath(target).catch(() => path.resolve(target));

async function canonicalPaths(
  targets: Iterable<string | null | undefined>,
): Promise<ReadonlyArray<string>> {
  const recorded = new Set([...targets].filter((target): target is string => Boolean(target)));
  const canonical = new Set<string>();
  for (const target of recorded) canonical.add(await canonicalPath(target));
  return [...canonical];
}

interface WorktreeOwnership {
  readonly active: ReadonlyArray<string>;
  readonly known: ReadonlyArray<string>;
}

async function resolveOwnership(owners: StorageOwners): Promise<WorktreeOwnership> {
  const recordedPaths = (thread: ManagedWorktreeThreadRef) => [
    thread.worktreePath,
    thread.associatedWorktreePath,
  ];
  const active = owners.threads.filter((thread) => !thread.archivedAt && !thread.deletedAt);
  return {
    active: await canonicalPaths([...active.flatMap(recordedPaths), ...owners.activeDirectories]),
    known: await canonicalPaths(owners.threads.flatMap(recordedPaths)),
  };
}

const isInUse = (worktreePath: string, ownership: WorktreeOwnership) =>
  ownership.active.some((directory) => isContainedPath(worktreePath, directory));

export function describeWorktree(
  worktreesDir: string,
  entry: ServerManagedWorktree,
): Pick<ServerStorageWorktree, "name" | "project"> {
  const project = path.basename(entry.workspaceRoot) || entry.workspaceRoot;
  const segments = path.relative(worktreesDir, entry.path).split(path.sep);
  const distinct = segments.filter((segment) => segment !== project);
  return { project, name: (distinct.length > 0 ? distinct : segments).join("/") };
}

async function listRotatedLogs(directories: ReadonlyArray<string>): Promise<string[]> {
  const found = await Promise.all(
    directories.map(async (directory) => {
      const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
      return entries
        .filter((entry) => entry.isFile() && ROTATED_LOG_PATTERN.test(entry.name))
        .map((entry) => path.join(directory, entry.name));
    }),
  );
  return found.flat();
}

async function listChildren(directory: string, claimed: ReadonlySet<string>): Promise<string[]> {
  const names = await fs.readdir(directory).catch(() => [] as string[]);
  return names.map((name) => path.join(directory, name)).filter((child) => !claimed.has(child));
}

async function readFreeBytes(directory: string): Promise<number | null> {
  const volume = await fs.statfs(directory).catch(() => null);
  return volume === null ? null : Math.max(0, Math.floor(volume.bavail * volume.bsize));
}

export const makeStorageUsage = (
  deps: StorageUsageDependencies,
): Effect.Effect<StorageUsageService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const now = deps.now ?? Date.now;
    const { config, git } = deps;
    const logDirectories = [config.logsDir, config.providerLogsDir];

    const categories = new Map<Exclude<ServerStorageCategoryId, "worktrees">, number>();
    let categoriesMeasuredAt = Number.NEGATIVE_INFINITY;
    let worktrees = new Map<string, ServerStorageWorktree>();
    const worktreeMeasuredAt = new Map<string, number>();
    let removableLogBytes = 0;
    let freeBytes: number | null = null;
    let scannedAt: number | null = null;
    let scan: { completed: number; total: number } | null = null;
    let scanError: string | null = null;
    let cleanup: ServerStorageCleanup | null = null;

    const snapshot = (): ServerStorageUsage => ({
      scannedAt: scannedAt === null ? null : new Date(scannedAt).toISOString(),
      scan: scan === null ? null : { ...scan },
      scanError,
      freeBytes,
      categories: [
        {
          id: "worktrees",
          bytes: [...worktrees.values()].reduce((total, entry) => total + (entry.bytes ?? 0), 0),
        },
        ...[...categories].map(([id, bytes]) => ({ id, bytes })),
      ],
      worktrees: [...worktrees.values()],
      removableLogBytes,
      sharedDependenciesExcluded: SHARED_DEPENDENCIES_EXCLUDED,
      cleanup,
    });

    const updateWorktree = (
      worktreePath: string,
      change: Partial<Pick<ServerStorageWorktree, "bytes" | "status">>,
    ) => {
      const current = worktrees.get(worktreePath);
      if (current) worktrees.set(worktreePath, { ...current, ...change });
    };

    const readOwnership = deps.readOwners.pipe(
      Effect.flatMap((owners) => attempt(() => resolveOwnership(owners))),
    );

    const readStatus = (
      worktreePath: string,
      ownership: WorktreeOwnership,
    ): Effect.Effect<ServerStorageWorktreeStatus> =>
      Effect.gen(function* () {
        if (isInUse(worktreePath, ownership)) return "in-use" as const;
        if (!ownership.known.includes(worktreePath)) {
          const pointer = yield* attempt(() => fs.lstat(path.join(worktreePath, ".git")));
          if (now() - pointer.mtimeMs < NEW_WORKTREE_GRACE_MS) return "recent" as const;
        }
        const changes = yield* git.execute({
          operation: "StorageUsage.worktreeChanges",
          cwd: worktreePath,
          args: ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"],
          timeoutMs: 60_000,
          maxOutputBytes: 4_096,
          outputMode: "truncate",
        });
        if (changes.stdout.trim().length > 0) return "uncommitted-changes" as const;
        const unreferenced = yield* git.execute({
          operation: "StorageUsage.worktreeCommits",
          cwd: worktreePath,
          args: ["rev-list", "--max-count=1", "HEAD", "--not", "--branches", "--remotes", "--tags"],
          timeoutMs: 60_000,
        });
        return unreferenced.stdout.trim().length > 0
          ? ("unreferenced-commits" as const)
          : ("safe" as const);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("storage scan could not check a worktree", {
            worktreePath,
            error: errorMessage(error),
          }).pipe(Effect.as("unknown" as const)),
        ),
      );

    const measureCategories = (inventory: ReadonlyArray<ServerManagedWorktree>) =>
      attempt(async (signal) => {
        const overlay = path.join(config.baseDir, SYNARA_CODEX_HOME_OVERLAY_DIR);
        const known: Record<
          Exclude<ServerStorageCategoryId, "worktrees" | "other" | "snapshots">,
          ReadonlyArray<string>
        > = {
          database: [config.dbPath, `${config.dbPath}-wal`, `${config.dbPath}-shm`],
          "database-backups": [migrationBackupDirectory(config.dbPath)],
          accounts: [path.join(config.stateDir, "provider-homes"), overlay],
          attachments: [config.attachmentsDir],
          logs: [config.logsDir],
        };
        const claimed = new Set([
          config.stateDir,
          config.worktreesDir,
          ...Object.values(known).flat(),
        ]);
        const worktreesDir = await canonicalPath(config.worktreesDir);
        const leftovers = (await listChildren(worktreesDir, claimed)).filter(
          (child) => !inventory.some((entry) => isContainedPath(child, entry.path)),
        );
        const targets = {
          ...known,
          snapshots: await listManagedWorktreeSnapshotPaths({
            worktreesDir: config.worktreesDir,
            snapshotsDir: managedWorktreeSnapshotsDir(config.homeDir),
          }),
          other: [
            ...(await listChildren(config.baseDir, claimed)),
            ...(await listChildren(config.stateDir, claimed)),
            ...leftovers,
          ],
        };
        for (const id of Object.keys(targets) as Array<keyof typeof targets>) {
          categories.set(id, await measureBytes(targets[id], signal));
        }
        removableLogBytes = await measureBytes(await listRotatedLogs(logDirectories), signal);
        categoriesMeasuredAt = now();
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("storage scan could not measure the data folder", {
            error: errorMessage(error),
          }),
        ),
      );

    const scanWorktree = (
      entry: ServerManagedWorktree,
      ownership: WorktreeOwnership,
      refresh: boolean,
    ) =>
      Effect.gen(function* () {
        updateWorktree(entry.path, { status: yield* readStatus(entry.path, ownership) });
        const measuredAt = worktreeMeasuredAt.get(entry.path);
        if (refresh || measuredAt === undefined || now() - measuredAt > SIZE_MAX_AGE_MS) {
          const bytes = yield* attempt((signal) => measureWorktreeBytes(entry.path, signal)).pipe(
            Effect.catch((error) =>
              Effect.logWarning("storage scan could not measure a worktree", {
                worktreePath: entry.path,
                error: errorMessage(error),
              }).pipe(Effect.as(null)),
            ),
          );
          if (bytes !== null) {
            updateWorktree(entry.path, { bytes });
            worktreeMeasuredAt.set(entry.path, now());
          }
        }
        if (scan) scan.completed += 1;
      });

    const runScan = (refresh: boolean) =>
      Effect.gen(function* () {
        freeBytes = yield* Effect.promise(() => readFreeBytes(config.baseDir));
        const inventory = yield* deps.listWorktrees;
        const ownership = yield* readOwnership;
        const worktreesDir = yield* Effect.promise(() => canonicalPath(config.worktreesDir));
        worktrees = new Map(
          inventory.map((entry) => {
            const previous = worktrees.get(entry.path);
            return [
              entry.path,
              {
                ...entry,
                ...describeWorktree(worktreesDir, entry),
                bytes: previous?.bytes ?? null,
                status: previous?.status ?? null,
              },
            ];
          }),
        );
        for (const measured of worktreeMeasuredAt.keys()) {
          if (!worktrees.has(measured)) worktreeMeasuredAt.delete(measured);
        }
        scan = { completed: 0, total: inventory.length };
        yield* Effect.all(
          [
            refresh || now() - categoriesMeasuredAt > SIZE_MAX_AGE_MS
              ? measureCategories(inventory)
              : Effect.void,
            Effect.forEach(inventory, (entry) => scanWorktree(entry, ownership, refresh), {
              concurrency: SCAN_CONCURRENCY,
              discard: true,
            }),
          ],
          { concurrency: "unbounded", discard: true },
        );
        scanError = null;
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("storage scan failed", { cause: Cause.pretty(cause) }).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    scanError = "Synara could not finish checking its storage.";
                  }),
                ),
              ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            scan = null;
            scannedAt = now();
          }),
        ),
      );

    const read: StorageUsageService["read"] = (input) =>
      Effect.gen(function* () {
        const stale = scannedAt === null || now() - scannedAt > STATUS_MAX_AGE_MS;
        if (scan === null && !cleanup?.running && (input.refresh || stale)) {
          scan = { completed: 0, total: worktrees.size };
          yield* runScan(input.refresh ?? false).pipe(Effect.forkIn(scope));
        }
        return snapshot();
      });

    const readFolders: StorageUsageService["readFolders"] = (worktreePath) =>
      worktrees.has(worktreePath)
        ? attempt((signal) => measureWorktreeFolders(worktreePath, signal))
        : Effect.fail(new Error("This worktree is no longer listed. Refresh and try again."));

    const removeSafeWorktree = (entry: ServerStorageWorktree) =>
      git.withMutation(
        entry.workspaceRoot,
        Effect.gen(function* () {
          const checked = yield* readStatus(entry.path, yield* readOwnership);
          if (checked === "safe") {
            yield* Effect.promise(() => deps.stopWorktreeSetup(entry.path));
          }
          // The Git checks can take minutes, long enough for someone to restore an archived chat.
          const status =
            checked === "safe" && isInUse(entry.path, yield* readOwnership) ? "in-use" : checked;
          updateWorktree(entry.path, { status });
          if (status !== "safe") {
            return yield* Effect.fail(new Error(KEPT_WORKTREE_MESSAGE[status]));
          }
          yield* git.removeWorktree({
            cwd: entry.workspaceRoot,
            path: entry.path,
            force: false,
            reclaimTemporaryBranch: false,
            timeoutMs: REMOVE_WORKTREE_TIMEOUT_MS,
          });
          yield* discardEmptyManagedWorktreeParent({
            worktreesDir: config.worktreesDir,
            worktreePath: entry.path,
          });
        }),
      );

    const updateCleanup = (
      change: (current: ServerStorageCleanup) => Partial<ServerStorageCleanup>,
    ) =>
      Effect.sync(() => {
        if (cleanup) cleanup = { ...cleanup, ...change(cleanup) };
      });

    const finishCleanup = Effect.promise(() => readFreeBytes(config.baseDir)).pipe(
      Effect.tap((bytes) =>
        Effect.sync(() => {
          freeBytes = bytes;
        }),
      ),
      Effect.andThen(updateCleanup(() => ({ running: false, currentPath: null }))),
    );

    const runWorktreeCleanup = (entries: ReadonlyArray<ServerStorageWorktree>) =>
      Effect.forEach(
        entries,
        (entry) =>
          updateCleanup(() => ({ currentPath: entry.path })).pipe(
            Effect.andThen(removeSafeWorktree(entry)),
            Effect.matchEffect({
              onSuccess: () =>
                updateCleanup((current) => {
                  const bytes = worktrees.get(entry.path)?.bytes ?? 0;
                  forgetWorktree(entry.path);
                  return {
                    completed: current.completed + 1,
                    removed: current.removed + 1,
                    freedBytes: current.freedBytes + bytes,
                  };
                }),
              onFailure: (error) =>
                updateCleanup((current) => ({
                  completed: current.completed + 1,
                  failures: [
                    ...current.failures,
                    { name: `${entry.project} / ${entry.name}`, message: errorMessage(error) },
                  ],
                })),
            }),
          ),
        { concurrency: 1, discard: true },
      ).pipe(Effect.ensuring(finishCleanup));

    const startCleanup = (target: ServerStorageCleanup["target"], total: number) => {
      cleanup = {
        id: randomUUID(),
        target,
        running: true,
        currentPath: null,
        completed: 0,
        total,
        removed: 0,
        freedBytes: 0,
        failures: [],
      };
    };

    const cleanLogs = Effect.gen(function* () {
      startCleanup("logs", 0);
      const files = yield* attempt(() => listRotatedLogs(logDirectories));
      const bytes = yield* attempt((signal) => measureBytes(files, signal));
      yield* attempt(() => Promise.all(files.map((file) => fs.rm(file, { force: true }))));
      removableLogBytes = 0;
      categories.set("logs", Math.max(0, (categories.get("logs") ?? bytes) - bytes));
      yield* updateCleanup(() => ({
        completed: files.length,
        total: files.length,
        removed: files.length,
        freedBytes: bytes,
      }));
      yield* finishCleanup;
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          cleanup = null;
        }),
      ),
    );

    const clean: StorageUsageService["clean"] = (input) =>
      Effect.gen(function* () {
        if (cleanup?.running) {
          return yield* Effect.fail(new Error("A cleanup is already running."));
        }
        if (input.target === "logs") {
          yield* cleanLogs;
          return snapshot();
        }
        const entries = [...new Set(input.paths ?? [])].flatMap(
          (target) => worktrees.get(target) ?? [],
        );
        if (entries.length === 0) {
          return yield* Effect.fail(
            new Error("These worktrees are no longer listed. Refresh and try again."),
          );
        }
        startCleanup("worktrees", entries.length);
        yield* runWorktreeCleanup(entries).pipe(Effect.forkIn(scope));
        return snapshot();
      });

    const forgetWorktree = (worktreePath: string) => {
      worktrees.delete(worktreePath);
      worktreeMeasuredAt.delete(worktreePath);
    };

    return { read, readFolders, clean, forgetWorktree };
  });
