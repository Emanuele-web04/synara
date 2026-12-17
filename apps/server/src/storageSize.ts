import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { ServerWorktreeFolders } from "@synara/contracts";

import { CLONED_CACHE_DIRECTORIES } from "./git/worktreeDependencyClone.ts";
import { runProcess } from "./processRunner.ts";

const MEASURE_TIMEOUT_MS = 10 * 60_000;

/** APFS clones share blocks with the checkout they came from, so counting them would promise space a deletion cannot free. */
export const SHARED_DEPENDENCIES_EXCLUDED = process.platform === "darwin";

async function existingPaths(paths: ReadonlyArray<string>): Promise<string[]> {
  const found = await Promise.all(
    paths.map((candidate) =>
      fs.lstat(candidate).then(
        () => candidate,
        () => null,
      ),
    ),
  );
  return found.filter((candidate): candidate is string => candidate !== null);
}

interface FolderSize {
  readonly path: string;
  readonly bytes: number;
}

async function walkFileBytes(
  target: string,
  signal?: AbortSignal,
  onFolder?: (folder: FolderSize) => void,
): Promise<number> {
  signal?.throwIfAborted();
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  const entries: Dirent[] = await fs.readdir(target, { withFileTypes: true }).catch(() => []);
  let total = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    total += await walkFileBytes(path.join(target, entry.name), signal, onFolder);
  }
  onFolder?.({ path: target, bytes: total });
  return total;
}

async function diskUsage(
  paths: ReadonlyArray<string>,
  options: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<ReadonlyArray<FolderSize>> {
  const result = await runProcess("du", ["-kx", ...options, ...paths], {
    timeoutMs: MEASURE_TIMEOUT_MS,
    allowNonZeroExit: true,
    outputMode: "truncate",
    ...(signal ? { signal } : {}),
  });
  const rows = [...result.stdout.matchAll(/^(\d+)\s+(.+)$/gmu)];
  if (result.timedOut || rows.length === 0) {
    throw new Error(`Could not measure ${paths.join(", ")}.`);
  }
  return rows.map((row) => ({ path: row[2]!, bytes: Number(row[1]) * 1024 }));
}

const totalBytes = (folders: ReadonlyArray<FolderSize>) =>
  folders.reduce((total, folder) => total + folder.bytes, 0);

export async function measureBytes(
  paths: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<number> {
  const existing = await existingPaths(paths);
  if (existing.length === 0) return 0;
  if (process.platform !== "win32") return totalBytes(await diskUsage(existing, ["-s"], signal));
  let total = 0;
  for (const target of existing) total += await walkFileBytes(target, signal);
  return total;
}

const EXCLUDE_DEPENDENCIES = SHARED_DEPENDENCIES_EXCLUDED ? ["-I", "node_modules"] : [];

async function dependencyCaches(worktreePath: string, signal?: AbortSignal): Promise<string[]> {
  if (!SHARED_DEPENDENCIES_EXCLUDED) return [];
  const dependencies = await runProcess(
    "find",
    [worktreePath, "-type", "d", "-name", "node_modules", "-prune", "-print"],
    {
      timeoutMs: MEASURE_TIMEOUT_MS,
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    },
  );
  return existingPaths(
    dependencies.stdout
      .split("\n")
      .filter(Boolean)
      .flatMap((directory) => CLONED_CACHE_DIRECTORIES.map((cache) => path.join(directory, cache))),
  );
}

export async function measureWorktreeBytes(
  worktreePath: string,
  signal?: AbortSignal,
): Promise<number> {
  if (!SHARED_DEPENDENCIES_EXCLUDED) return measureBytes([worktreePath], signal);
  const caches = await dependencyCaches(worktreePath, signal);
  const [own, cached] = await Promise.all([
    diskUsage([worktreePath], ["-s", ...EXCLUDE_DEPENDENCIES], signal),
    measureBytes(caches, signal),
  ]);
  return totalBytes(own) + cached;
}

const FOLDER_DEPTH = 3;
const MAX_FOLDERS = 6;
const MIN_FOLDER_SHARE = 0.02;
const SUBFOLDER_SHARE = 0.25;
const EXPLAINED_SHARE = 0.6;

/** Follows each heavy folder down to the subfolders that make it heavy, so "apps" becomes "apps/desktop/dist". */
export function heaviestFolders(folders: ReadonlyArray<FolderSize>): ReadonlyArray<FolderSize> {
  const known = new Set(folders.map((folder) => folder.path));
  const inside = new Map<string, FolderSize[]>();
  for (const folder of folders) {
    const parent = path.dirname(folder.path);
    const key = known.has(parent) ? parent : ".";
    inside.set(key, [...(inside.get(key) ?? []), folder]);
  }
  const heaviest = (candidates: ReadonlyArray<FolderSize>) =>
    candidates.toSorted((left, right) => right.bytes - left.bytes).slice(0, MAX_FOLDERS);
  const heavyParts = (folder: FolderSize) => {
    const parts = (inside.get(folder.path) ?? []).filter(
      (part) => part.bytes >= folder.bytes * SUBFOLDER_SHARE,
    );
    return totalBytes(parts) >= folder.bytes * EXPLAINED_SHARE ? parts : [];
  };
  let shown = heaviest(inside.get(".") ?? []);
  for (;;) {
    const opened = shown.find((folder) => folder.bytes > 0 && heavyParts(folder).length > 0);
    if (!opened) return shown;
    shown = heaviest([...shown.filter((folder) => folder !== opened), ...heavyParts(opened)]);
  }
}

async function listFolderSizes(
  worktreePath: string,
  signal?: AbortSignal,
): Promise<ReadonlyArray<FolderSize>> {
  if (process.platform !== "win32") {
    const options = ["-d", String(FOLDER_DEPTH), ...EXCLUDE_DEPENDENCIES];
    const [own, caches] = await Promise.all([
      diskUsage([worktreePath], options, signal),
      dependencyCaches(worktreePath, signal),
    ]);
    return caches.length === 0 ? own : [...own, ...(await diskUsage(caches, ["-s"], signal))];
  }
  const folders: FolderSize[] = [];
  await walkFileBytes(worktreePath, signal, (folder) => {
    const depth = path.relative(worktreePath, folder.path).split(path.sep).length;
    if (depth <= FOLDER_DEPTH) folders.push(folder);
  });
  return folders;
}

export async function measureWorktreeFolders(
  worktreePath: string,
  signal?: AbortSignal,
): Promise<ServerWorktreeFolders> {
  const sizes = await listFolderSizes(worktreePath, signal);
  const own = sizes.filter((folder) => folder.path !== worktreePath);
  const cached = own.filter((folder) => folder.path.split(path.sep).includes("node_modules"));
  const root = sizes.find((folder) => folder.path === worktreePath);
  const total = (root?.bytes ?? 0) + (SHARED_DEPENDENCIES_EXCLUDED ? totalBytes(cached) : 0);
  const folders = heaviestFolders(
    own.map((folder) => ({ ...folder, path: path.relative(worktreePath, folder.path) })),
  ).filter((folder) => folder.bytes > 0 && folder.bytes >= total * MIN_FOLDER_SHARE);
  return {
    folders: [...folders],
    otherBytes: Math.max(0, total - totalBytes(folders)),
  };
}
