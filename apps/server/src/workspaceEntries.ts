import { isAscii } from "node:buffer";
import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runProcess } from "./processRunner";

import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemCreateFolderInput,
  FILESYSTEM_PATH_MAX_LENGTH,
  ProjectDiscoverScriptsInput,
  ProjectDiscoverScriptsResult,
  ProjectDirectoryEntry,
  ProjectDiscoveredScriptTarget,
  ProjectFileSystemEntry,
  ProjectListDirectoriesInput,
  ProjectListDirectoriesResult,
  ProjectEntry,
  ProjectLocalSearchEntry,
  ProjectPrewarmSearchIndexInput,
  ProjectPrewarmSearchIndexResult,
  ProjectResolveWorkspaceFileReferencesInput,
  ProjectResolveWorkspaceFileReferencesResult,
  ProjectResolveEntryInput,
  ProjectResolveEntryResult,
  ProjectSearchContentInput,
  ProjectSearchContentResult,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectSearchLocalEntriesInput,
  ProjectSearchLocalEntriesResult,
  PROJECT_SEARCH_CONTENT_MAX_LIMIT,
  PROJECT_SEARCH_CONTENT_MAX_LINE_LENGTH,
  PROJECT_SEARCH_CONTENT_MIN_QUERY_LENGTH,
} from "@synara/contracts";
import {
  isExplicitRelativePath,
  isWindowsAbsolutePath,
  isWorkspaceRelativePathSafe,
} from "@synara/shared/path";
import { normalizeProjectDirectoryName } from "@synara/shared/projectDirectoryName";
import { normalizeWorkspaceEntrySearchQuery } from "@synara/shared/searchQuery";
import { isContainedPath, resolveRealPathWithinRoot } from "./workspace/realPathContainment";

const WORKSPACE_CACHE_TTL_MS = 15_000;
const WORKSPACE_CACHE_MAX_KEYS = 2;
const WORKSPACE_GENERATION_MAX_KEYS = 256;
const WORKSPACE_INDEX_MAX_ENTRIES = 25_000;
const WORKSPACE_SCAN_READDIR_CONCURRENCY = 32;
const PROJECT_SCRIPT_DISCOVERY_DEFAULT_DEPTH = 2;
const PROJECT_PACKAGE_JSON_MAX_BYTES = 1024 * 1024;
const PROJECT_PACKAGE_SCAN_MAX_TARGETS = 80;
const PROJECT_PACKAGE_SCAN_READDIR_CONCURRENCY = 16;
const GIT_CHECK_IGNORE_MAX_STDIN_BYTES = 256 * 1024;
const WORKSPACE_GIT_HARDENED_CONFIG_ARGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
] as const;
const IGNORED_DIRECTORY_NAMES = new Set([
  ".git",
  ".convex",
  "node_modules",
  ".next",
  ".turbo",
  "dist",
  "build",
  "out",
  ".cache",
]);

interface WorkspaceIndex {
  scannedAt: number;
  entries: SearchableWorkspaceEntry[];
  truncated: boolean;
}

interface SearchableWorkspaceEntry extends ProjectEntry {
  normalizedPath: string;
  normalizedName: string;
  depth: number;
}

interface RankedWorkspaceEntry {
  entry: SearchableWorkspaceEntry;
  score: number;
}

const workspaceIndexCache = new Map<string, WorkspaceIndex>();
const inFlightWorkspaceIndexBuilds = new Map<string, Promise<WorkspaceIndex>>();
let workspaceCacheEvictionTimer: ReturnType<typeof setTimeout> | null = null;

function stopWorkspaceCacheEvictionTimer(): void {
  if (workspaceCacheEvictionTimer !== null) {
    clearTimeout(workspaceCacheEvictionTimer);
    workspaceCacheEvictionTimer = null;
  }
}

function evictExpiredWorkspaceIndexes(now = Date.now()): void {
  stopWorkspaceCacheEvictionTimer();
  let earliestExpiryMs = Number.POSITIVE_INFINITY;
  for (const [cwd, entry] of workspaceIndexCache) {
    const expiresAt = entry.scannedAt + WORKSPACE_CACHE_TTL_MS;
    if (expiresAt <= now) {
      workspaceIndexCache.delete(cwd);
    } else if (expiresAt < earliestExpiryMs) {
      earliestExpiryMs = expiresAt;
    }
  }
  if (Number.isFinite(earliestExpiryMs)) {
    const delayMs = Math.max(1, earliestExpiryMs - now);
    workspaceCacheEvictionTimer = setTimeout(() => {
      evictExpiredWorkspaceIndexes();
    }, delayMs);
    workspaceCacheEvictionTimer.unref?.();
  }
}

function toPosixPath(input: string): string {
  return input.split(path.sep).join("/");
}

function parentPathOf(input: string): string | undefined {
  const separatorIndex = input.lastIndexOf("/");
  if (separatorIndex === -1) {
    return undefined;
  }
  return input.slice(0, separatorIndex);
}

function basenameOf(input: string): string {
  const separatorIndex = input.lastIndexOf("/");
  if (separatorIndex === -1) {
    return input;
  }
  return input.slice(separatorIndex + 1);
}

function toSearchableWorkspaceEntry(entry: ProjectEntry): SearchableWorkspaceEntry {
  const normalizedPath = entry.path.toLowerCase();
  let depth = 1;
  for (let index = 0; index < normalizedPath.length; index += 1) {
    if (normalizedPath[index] === "/") depth += 1;
  }
  return {
    ...entry,
    normalizedPath,
    normalizedName: basenameOf(normalizedPath),
    depth,
  };
}

// A leading "." switches the walk to include dotfiles, so strip only @ and / prefixes and "./" pairs, keeping ".env".
function normalizeLocalSearchQuery(input: string): string {
  let query = input.trim();
  while (query.startsWith("@") || query.startsWith("/") || query.startsWith("./")) {
    query = query.startsWith("./") ? query.slice(2) : query.slice(1);
  }
  return query.toLowerCase();
}

function scoreSubsequenceMatch(value: string, query: string): number | null {
  if (!query) return 0;

  let queryIndex = 0;
  let firstMatchIndex = -1;
  let previousMatchIndex = -1;
  let gapPenalty = 0;

  for (let valueIndex = 0; valueIndex < value.length; valueIndex += 1) {
    if (value[valueIndex] !== query[queryIndex]) {
      continue;
    }

    if (firstMatchIndex === -1) {
      firstMatchIndex = valueIndex;
    }
    if (previousMatchIndex !== -1) {
      gapPenalty += valueIndex - previousMatchIndex - 1;
    }

    previousMatchIndex = valueIndex;
    queryIndex += 1;
    if (queryIndex === query.length) {
      const spanPenalty = valueIndex - firstMatchIndex + 1 - query.length;
      const lengthPenalty = Math.min(64, value.length - query.length);
      return firstMatchIndex * 2 + gapPenalty * 3 + spanPenalty + lengthPenalty;
    }
  }

  return null;
}

function scoreEntry(
  entry: SearchableWorkspaceEntry,
  query: string,
  slashQuery = query ? `/${query}` : "",
): number | null {
  if (!query) {
    return entry.kind === "directory" ? 0 : 1;
  }

  const { normalizedPath, normalizedName } = entry;

  // Rank own-name matches above ancestry-only ones, or one matching directory gives its thousands of children the same score.
  if (normalizedName === query) return 0;
  if (normalizedPath === query) return 1;
  if (normalizedName.startsWith(query)) return 2;
  if (normalizedName.includes(query)) return 3;

  const nameFuzzyScore = scoreSubsequenceMatch(normalizedName, query);
  if (nameFuzzyScore !== null) {
    return 100 + nameFuzzyScore;
  }

  if (normalizedPath.startsWith(query)) return 1000;
  if (normalizedPath.includes(slashQuery)) return 1001;
  if (normalizedPath.includes(query)) return 1002;

  const pathFuzzyScore = scoreSubsequenceMatch(normalizedPath, query);
  if (pathFuzzyScore !== null) {
    return 1100 + pathFuzzyScore;
  }

  return null;
}

function compareRankedWorkspaceEntries(
  left: RankedWorkspaceEntry,
  right: RankedWorkspaceEntry,
): number {
  const scoreDelta = left.score - right.score;
  if (scoreDelta !== 0) return scoreDelta;
  const depthDelta = left.entry.depth - right.entry.depth;
  if (depthDelta !== 0) return depthDelta;
  return left.entry.path.localeCompare(right.entry.path);
}

function findInsertionIndex(
  rankedEntries: RankedWorkspaceEntry[],
  candidate: RankedWorkspaceEntry,
): number {
  let low = 0;
  let high = rankedEntries.length;

  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const current = rankedEntries[middle];
    if (!current) {
      break;
    }

    if (compareRankedWorkspaceEntries(candidate, current) < 0) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return low;
}

function insertRankedEntry(
  rankedEntries: RankedWorkspaceEntry[],
  candidate: RankedWorkspaceEntry,
  limit: number,
): void {
  if (limit <= 0) {
    return;
  }

  if (rankedEntries.length >= limit) {
    const worst = rankedEntries[limit - 1]!;
    if (candidate.score > worst.score) return;
    if (candidate.score === worst.score) {
      if (candidate.entry.depth > worst.entry.depth) return;
      if (
        candidate.entry.depth === worst.entry.depth &&
        candidate.entry.path.localeCompare(worst.entry.path) >= 0
      ) {
        return;
      }
    }
  }

  const insertionIndex = findInsertionIndex(rankedEntries, candidate);
  if (rankedEntries.length < limit) {
    rankedEntries.splice(insertionIndex, 0, candidate);
    return;
  }

  if (insertionIndex >= limit) {
    return;
  }

  rankedEntries.splice(insertionIndex, 0, candidate);
  rankedEntries.pop();
}

function isPathInIgnoredDirectory(relativePath: string): boolean {
  const firstSegment = relativePath.split("/")[0];
  if (!firstSegment) return false;
  return IGNORED_DIRECTORY_NAMES.has(firstSegment);
}

type ProjectPackageManager = "bun" | "pnpm" | "yarn" | "npm";

const PROJECT_PACKAGE_MANAGER_LOCKFILES: ReadonlyArray<{
  readonly manager: ProjectPackageManager;
  readonly filenames: readonly string[];
}> = [
  { manager: "bun", filenames: ["bun.lock", "bun.lockb"] },
  { manager: "pnpm", filenames: ["pnpm-lock.yaml"] },
  { manager: "yarn", filenames: ["yarn.lock"] },
  { manager: "npm", filenames: ["package-lock.json", "npm-shrinkwrap.json"] },
];

function normalizeDiscoveryDepth(input: ProjectDiscoverScriptsInput): number {
  const rawDepth = input.depth ?? PROJECT_SCRIPT_DISCOVERY_DEFAULT_DEPTH;
  return Math.max(0, Math.min(3, Math.floor(rawDepth)));
}

async function pathExists(absolutePath: string): Promise<boolean> {
  try {
    await fs.access(absolutePath);
    return true;
  } catch {
    return false;
  }
}

async function detectPackageManager(packageDir: string): Promise<ProjectPackageManager> {
  for (const candidate of PROJECT_PACKAGE_MANAGER_LOCKFILES) {
    for (const filename of candidate.filenames) {
      if (await pathExists(path.join(packageDir, filename))) {
        return candidate.manager;
      }
    }
  }
  return "npm";
}

function commandForPackageScript(manager: ProjectPackageManager, scriptName: string): string {
  if (manager === "yarn") {
    return `yarn ${scriptName}`;
  }
  return `${manager} run ${scriptName}`;
}

async function collectPackageJsonCandidates(
  cwd: string,
  maxDepth: number,
): Promise<Array<{ absoluteDir: string; relativePath: string }>> {
  const candidates: Array<{ absoluteDir: string; relativePath: string }> = [];
  let pendingDirectories: Array<{ absoluteDir: string; relativePath: string; depth: number }> = [
    { absoluteDir: cwd, relativePath: "", depth: 0 },
  ];

  while (pendingDirectories.length > 0 && candidates.length < PROJECT_PACKAGE_SCAN_MAX_TARGETS) {
    const currentDirectories = pendingDirectories;
    pendingDirectories = [];

    const directoryEntries = await mapWithConcurrency(
      currentDirectories,
      PROJECT_PACKAGE_SCAN_READDIR_CONCURRENCY,
      async (directory) => {
        try {
          const dirents = await fs.readdir(directory.absoluteDir, { withFileTypes: true });
          return { directory, dirents };
        } catch {
          return { directory, dirents: null };
        }
      },
    );

    for (const { directory, dirents } of directoryEntries) {
      if (!dirents) {
        continue;
      }
      if (dirents.some((dirent) => dirent.isFile() && dirent.name === "package.json")) {
        candidates.push({
          absoluteDir: directory.absoluteDir,
          relativePath: directory.relativePath,
        });
        if (candidates.length >= PROJECT_PACKAGE_SCAN_MAX_TARGETS) {
          break;
        }
      }
      if (directory.depth >= maxDepth) {
        continue;
      }
      for (const dirent of dirents.toSorted((left, right) => left.name.localeCompare(right.name))) {
        if (!dirent.isDirectory() || IGNORED_DIRECTORY_NAMES.has(dirent.name)) {
          continue;
        }
        if (dirent.name === "." || dirent.name === "..") {
          continue;
        }
        const childRelativePath = toPosixPath(
          directory.relativePath ? path.join(directory.relativePath, dirent.name) : dirent.name,
        );
        if (isPathInIgnoredDirectory(childRelativePath)) {
          continue;
        }
        pendingDirectories.push({
          absoluteDir: path.join(directory.absoluteDir, dirent.name),
          relativePath: childRelativePath,
          depth: directory.depth + 1,
        });
      }
    }
  }

  return candidates;
}

async function readDiscoveredPackageTarget(input: {
  cwd: string;
  relativePath: string;
}): Promise<ProjectDiscoveredScriptTarget | null> {
  const packageJsonPath = path.join(input.cwd, "package.json");
  const stats = await fs.stat(packageJsonPath).catch(() => null);
  if (!stats?.isFile() || stats.size > PROJECT_PACKAGE_JSON_MAX_BYTES) {
    return null;
  }

  const packageJsonText = await fs.readFile(packageJsonPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJsonText);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const packageRecord = parsed as Record<string, unknown>;
  const rawScripts = packageRecord.scripts;
  if (!rawScripts || typeof rawScripts !== "object" || Array.isArray(rawScripts)) {
    return null;
  }

  const manager = await detectPackageManager(input.cwd);
  const scripts = Object.entries(rawScripts)
    .flatMap(([name, command]) =>
      typeof command === "string" && name.trim().length > 0 && command.trim().length > 0
        ? [
            {
              name: name.trim(),
              command: commandForPackageScript(manager, name.trim()),
            },
          ]
        : [],
    )
    .toSorted((left, right) => left.name.localeCompare(right.name));
  if (scripts.length === 0) {
    return null;
  }

  const packageName =
    typeof packageRecord.name === "string" && packageRecord.name.trim().length > 0
      ? packageRecord.name.trim()
      : null;

  return {
    cwd: input.cwd,
    relativePath: input.relativePath,
    packageJsonPath,
    ...(packageName ? { packageName } : {}),
    scripts,
  };
}

function splitNullSeparatedPaths(input: string, truncated: boolean): string[] {
  const parts = input.split("\0");
  if (parts.length === 0) return [];

  // If output was truncated, the final token can be partial.
  if (truncated && parts[parts.length - 1]?.length) {
    parts.pop();
  }

  return parts.filter((value) => value.length > 0);
}

function directoryAncestorsOf(relativePath: string): string[] {
  const segments = relativePath.split("/").filter((segment) => segment.length > 0);
  if (segments.length <= 1) return [];
  const directories: string[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    directories.push(segments.slice(0, index).join("/"));
  }
  return directories;
}

async function mapWithConcurrency<TInput, TOutput>(
  items: readonly TInput[],
  concurrency: number,
  mapper: (item: TInput, index: number) => Promise<TOutput>,
): Promise<TOutput[]> {
  if (items.length === 0) {
    return [];
  }

  const boundedConcurrency = Math.max(1, Math.min(concurrency, items.length));
  const results = Array.from({ length: items.length }) as TOutput[];
  let nextIndex = 0;

  const workers = Array.from({ length: boundedConcurrency }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex] as TInput, currentIndex);
    }
  });

  await Promise.all(workers);
  return results;
}

async function isInsideGitWorkTree(cwd: string): Promise<boolean> {
  const insideWorkTree = await runProcess("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd,
    allowNonZeroExit: true,
    timeoutMs: 5_000,
    maxBufferBytes: 4_096,
  }).catch(() => null);
  return Boolean(
    insideWorkTree && insideWorkTree.code === 0 && insideWorkTree.stdout.trim() === "true",
  );
}

async function filterGitIgnoredPaths(cwd: string, relativePaths: string[]): Promise<string[]> {
  if (relativePaths.length === 0) {
    return relativePaths;
  }

  const ignoredPaths = new Set<string>();
  let chunk: string[] = [];
  let chunkBytes = 0;

  const flushChunk = async (): Promise<boolean> => {
    if (chunk.length === 0) {
      return true;
    }

    const checkIgnore = await runProcess(
      "git",
      [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "check-ignore", "--no-index", "-z", "--stdin"],
      {
        cwd,
        allowNonZeroExit: true,
        timeoutMs: 20_000,
        maxBufferBytes: 16 * 1024 * 1024,
        outputMode: "truncate",
        stdin: `${chunk.join("\0")}\0`,
      },
    ).catch(() => null);
    chunk = [];
    chunkBytes = 0;

    if (!checkIgnore) {
      return false;
    }

    // git-check-ignore exits with 1 when no paths match.
    if (checkIgnore.code !== 0 && checkIgnore.code !== 1) {
      return false;
    }

    const matchedIgnoredPaths = splitNullSeparatedPaths(
      checkIgnore.stdout,
      Boolean(checkIgnore.stdoutTruncated),
    );
    for (const ignoredPath of matchedIgnoredPaths) {
      ignoredPaths.add(ignoredPath);
    }
    return true;
  };

  for (const relativePath of relativePaths) {
    const relativePathBytes = Buffer.byteLength(relativePath) + 1;
    if (
      chunk.length > 0 &&
      chunkBytes + relativePathBytes > GIT_CHECK_IGNORE_MAX_STDIN_BYTES &&
      !(await flushChunk())
    ) {
      return relativePaths;
    }

    chunk.push(relativePath);
    chunkBytes += relativePathBytes;

    if (chunkBytes >= GIT_CHECK_IGNORE_MAX_STDIN_BYTES && !(await flushChunk())) {
      return relativePaths;
    }
  }

  if (!(await flushChunk())) {
    return relativePaths;
  }

  if (ignoredPaths.size === 0) {
    return relativePaths;
  }

  return relativePaths.filter((relativePath) => !ignoredPaths.has(relativePath));
}

async function buildWorkspaceIndexFromGit(cwd: string): Promise<WorkspaceIndex | null> {
  if (!(await isInsideGitWorkTree(cwd))) {
    return null;
  }

  // --cached lists tracked files deleted from disk but not staged, which would open to ENOENT; hence the second ls-files query.
  const [listedFiles, deletedFiles] = await Promise.all([
    runProcess(
      "git",
      [
        ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
      ],
      {
        cwd,
        allowNonZeroExit: true,
        timeoutMs: 20_000,
        maxBufferBytes: 16 * 1024 * 1024,
        outputMode: "truncate",
      },
    ).catch(() => null),
    runProcess("git", [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "ls-files", "--deleted", "-z"], {
      cwd,
      allowNonZeroExit: true,
      timeoutMs: 20_000,
      maxBufferBytes: 16 * 1024 * 1024,
      outputMode: "truncate",
    }).catch(() => null),
  ]);
  if (!listedFiles || listedFiles.code !== 0) {
    return null;
  }
  if (!deletedFiles || deletedFiles.code !== 0 || deletedFiles.stdoutTruncated) {
    return null;
  }
  const deletedPaths = new Set(splitNullSeparatedPaths(deletedFiles.stdout, false));

  const listedPaths = splitNullSeparatedPaths(
    listedFiles.stdout,
    Boolean(listedFiles.stdoutTruncated),
  )
    .filter((entry) => !deletedPaths.has(entry))
    .map((entry) => toPosixPath(entry))
    .filter((entry) => entry.length > 0 && !isPathInIgnoredDirectory(entry));
  const filePaths = await filterGitIgnoredPaths(cwd, listedPaths);

  const directorySet = new Set<string>();
  for (const filePath of filePaths) {
    for (const directoryPath of directoryAncestorsOf(filePath)) {
      if (!isPathInIgnoredDirectory(directoryPath)) {
        directorySet.add(directoryPath);
      }
    }
  }

  const directoryEntries = [...directorySet]
    .toSorted((left, right) => left.localeCompare(right))
    .map(
      (directoryPath): ProjectEntry => ({
        path: directoryPath,
        kind: "directory",
        parentPath: parentPathOf(directoryPath),
      }),
    )
    .map(toSearchableWorkspaceEntry);
  const fileEntries = [...new Set(filePaths)]
    .toSorted((left, right) => left.localeCompare(right))
    .map(
      (filePath): ProjectEntry => ({
        path: filePath,
        kind: "file",
        parentPath: parentPathOf(filePath),
      }),
    )
    .map(toSearchableWorkspaceEntry);

  const entries = [...directoryEntries, ...fileEntries];
  return {
    scannedAt: Date.now(),
    entries: entries.slice(0, WORKSPACE_INDEX_MAX_ENTRIES),
    truncated: Boolean(listedFiles.stdoutTruncated) || entries.length > WORKSPACE_INDEX_MAX_ENTRIES,
  };
}

async function buildWorkspaceIndex(cwd: string): Promise<WorkspaceIndex> {
  const gitIndexed = await buildWorkspaceIndexFromGit(cwd);
  if (gitIndexed) {
    return gitIndexed;
  }
  const shouldFilterWithGitIgnore = await isInsideGitWorkTree(cwd);

  let pendingDirectories: string[] = [""];
  const entries: SearchableWorkspaceEntry[] = [];
  let truncated = false;

  while (pendingDirectories.length > 0 && !truncated) {
    const currentDirectories = pendingDirectories;
    pendingDirectories = [];
    const directoryEntries = await mapWithConcurrency(
      currentDirectories,
      WORKSPACE_SCAN_READDIR_CONCURRENCY,
      async (relativeDir) => {
        const absoluteDir = relativeDir ? path.join(cwd, relativeDir) : cwd;
        try {
          const dirents = await fs.readdir(absoluteDir, { withFileTypes: true });
          return { relativeDir, dirents };
        } catch (error) {
          if (!relativeDir) {
            throw new Error(
              `Unable to scan workspace entries at '${cwd}': ${error instanceof Error ? error.message : "unknown error"}`,
              { cause: error },
            );
          }
          return { relativeDir, dirents: null };
        }
      },
    );

    const candidateEntriesByDirectory = directoryEntries.map((directoryEntry) => {
      const { relativeDir, dirents } = directoryEntry;
      if (!dirents) return [] as Array<{ dirent: Dirent; relativePath: string }>;

      dirents.sort((left, right) => left.name.localeCompare(right.name));
      const candidates: Array<{ dirent: Dirent; relativePath: string }> = [];
      for (const dirent of dirents) {
        if (!dirent.name || dirent.name === "." || dirent.name === "..") {
          continue;
        }
        if (dirent.isDirectory() && IGNORED_DIRECTORY_NAMES.has(dirent.name)) {
          continue;
        }
        if (!dirent.isDirectory() && !dirent.isFile()) {
          continue;
        }

        const relativePath = toPosixPath(
          relativeDir ? path.join(relativeDir, dirent.name) : dirent.name,
        );
        if (isPathInIgnoredDirectory(relativePath)) {
          continue;
        }
        candidates.push({ dirent, relativePath });
      }
      return candidates;
    });

    const candidatePaths = candidateEntriesByDirectory.flatMap((candidateEntries) =>
      candidateEntries.map((entry) => entry.relativePath),
    );
    const allowedPathSet = shouldFilterWithGitIgnore
      ? new Set(await filterGitIgnoredPaths(cwd, candidatePaths))
      : null;

    for (const candidateEntries of candidateEntriesByDirectory) {
      for (const candidate of candidateEntries) {
        if (allowedPathSet && !allowedPathSet.has(candidate.relativePath)) {
          continue;
        }

        const entry = toSearchableWorkspaceEntry({
          path: candidate.relativePath,
          kind: candidate.dirent.isDirectory() ? "directory" : "file",
          parentPath: parentPathOf(candidate.relativePath),
        });
        entries.push(entry);

        if (candidate.dirent.isDirectory()) {
          pendingDirectories.push(candidate.relativePath);
        }

        if (entries.length >= WORKSPACE_INDEX_MAX_ENTRIES) {
          truncated = true;
          break;
        }
      }

      if (truncated) {
        break;
      }
    }
  }

  return {
    scannedAt: Date.now(),
    entries,
    truncated,
  };
}

// Bump on every invalidation so a build that started earlier cannot repopulate the cache with a stale snapshot.
const workspaceIndexGenerations = new Map<string, number>();

async function getWorkspaceIndex(cwd: string): Promise<WorkspaceIndex> {
  const cached = workspaceIndexCache.get(cwd);
  if (cached) {
    if (Date.now() - cached.scannedAt < WORKSPACE_CACHE_TTL_MS) {
      return cached;
    }
    workspaceIndexCache.delete(cwd);
  }

  const inFlight = inFlightWorkspaceIndexBuilds.get(cwd);
  if (inFlight) {
    return inFlight;
  }

  const generation = workspaceIndexGenerations.get(cwd) ?? 0;
  const nextPromise = buildWorkspaceIndex(cwd)
    .then((next) => {
      if ((workspaceIndexGenerations.get(cwd) ?? 0) === generation) {
        workspaceIndexCache.delete(cwd);
        workspaceIndexCache.set(cwd, next);
        while (workspaceIndexCache.size > WORKSPACE_CACHE_MAX_KEYS) {
          const oldestKey = workspaceIndexCache.keys().next().value;
          if (!oldestKey) break;
          workspaceIndexCache.delete(oldestKey);
        }
        evictExpiredWorkspaceIndexes();
      }
      return next;
    })
    .finally(() => {
      // Only clear our own registration: an invalidation may have replaced it with a newer in-flight build, which must stay awaitable.
      if (inFlightWorkspaceIndexBuilds.get(cwd) === nextPromise) {
        inFlightWorkspaceIndexBuilds.delete(cwd);
      }
    });
  inFlightWorkspaceIndexBuilds.set(cwd, nextPromise);
  return nextPromise;
}

export function clearWorkspaceIndexCache(cwd: string): void {
  workspaceIndexCache.delete(cwd);
  if (workspaceIndexCache.size === 0) {
    stopWorkspaceCacheEvictionTimer();
  }
  inFlightWorkspaceIndexBuilds.delete(cwd);
  workspaceIndexGenerations.delete(cwd);
  workspaceIndexGenerations.set(cwd, (workspaceIndexGenerations.get(cwd) ?? 0) + 1);
  if (workspaceIndexGenerations.size > WORKSPACE_GENERATION_MAX_KEYS) {
    for (const key of workspaceIndexGenerations.keys()) {
      if (workspaceIndexGenerations.size <= WORKSPACE_GENERATION_MAX_KEYS) break;
      if (!workspaceIndexCache.has(key) && !inFlightWorkspaceIndexBuilds.has(key)) {
        workspaceIndexGenerations.delete(key);
      }
    }
  }
}

export function prewarmWorkspaceSearchIndex(
  input: ProjectPrewarmSearchIndexInput,
): ProjectPrewarmSearchIndexResult {
  void getWorkspaceIndex(input.cwd).catch(() => undefined);
  return { started: true };
}

function expandHomePath(input: string): string {
  if (input === "~") {
    return os.homedir();
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

function resolveBrowseTarget(input: FilesystemBrowseInput): string {
  if (process.platform !== "win32" && isWindowsAbsolutePath(input.partialPath)) {
    throw new Error("Windows-style paths are only supported on Windows.");
  }

  if (!input.cwd && isExplicitRelativePath(input.partialPath)) {
    throw new Error("Relative filesystem browse paths require a current project.");
  }

  return path.resolve(
    input.cwd ? expandHomePath(input.cwd) : "",
    expandHomePath(input.partialPath),
  );
}

export async function createWorkspaceFolder({
  parentPath,
  name,
}: FilesystemCreateFolderInput): Promise<string> {
  if (!path.isAbsolute(parentPath) || normalizeProjectDirectoryName(name) !== name) {
    throw new Error("Choose an absolute parent folder and a valid folder name.");
  }
  const fullPath = path.join(parentPath, name);
  if (fullPath.length + 1 > FILESYSTEM_PATH_MAX_LENGTH) {
    throw new Error("The folder path is too long to browse.");
  }
  await fs.mkdir(fullPath);
  return fullPath;
}

export async function browseWorkspaceEntries(
  input: FilesystemBrowseInput,
): Promise<FilesystemBrowseResult> {
  const resolvedInputPath = resolveBrowseTarget(input);
  const endsWithSeparator = /[\\/]$/.test(input.partialPath) || input.partialPath === "~";
  const parentPath = endsWithSeparator ? resolvedInputPath : path.dirname(resolvedInputPath);
  const prefix = endsWithSeparator ? "" : path.basename(resolvedInputPath);

  const dirents = await fs.readdir(parentPath, { withFileTypes: true });

  const showHidden = endsWithSeparator || prefix.startsWith(".");
  const lowerPrefix = prefix.toLowerCase();

  return {
    parentPath,
    entries: dirents
      .filter(
        (dirent) =>
          dirent.isDirectory() &&
          dirent.name.toLowerCase().startsWith(lowerPrefix) &&
          (showHidden || !dirent.name.startsWith(".")),
      )
      .map((dirent) => ({
        name: dirent.name,
        fullPath: path.join(parentPath, dirent.name),
      }))
      .toSorted((left, right) => left.name.localeCompare(right.name)),
  };
}

export async function searchWorkspaceEntries(
  input: ProjectSearchEntriesInput,
): Promise<ProjectSearchEntriesResult> {
  const index = await getWorkspaceIndex(input.cwd);
  const normalizedQuery = normalizeWorkspaceEntrySearchQuery(input.query);
  const slashQuery = normalizedQuery ? `/${normalizedQuery}` : "";
  const limit = Math.max(0, Math.floor(input.limit));
  const rankedEntries: RankedWorkspaceEntry[] = [];
  let matchedEntryCount = 0;

  for (const entry of index.entries) {
    if (input.kind && entry.kind !== input.kind) {
      continue;
    }

    const score = scoreEntry(entry, normalizedQuery, slashQuery);
    if (score === null) {
      continue;
    }

    matchedEntryCount += 1;
    insertRankedEntry(rankedEntries, { entry, score }, limit);
  }

  return {
    entries: rankedEntries.map((candidate) => candidate.entry),
    truncated: index.truncated || matchedEntryCount > limit,
  };
}

const CONTENT_SEARCH_DEFAULT_LIMIT = 50;
const CONTENT_SEARCH_MAX_LIMIT = PROJECT_SEARCH_CONTENT_MAX_LIMIT;
const CONTENT_SEARCH_MIN_QUERY_LENGTH = PROJECT_SEARCH_CONTENT_MIN_QUERY_LENGTH;
const CONTENT_SEARCH_MAX_FILE_BYTES = 512 * 1024;
const CONTENT_SEARCH_MAX_MATCHES_PER_FILE = 5;
const CONTENT_SEARCH_TIME_BUDGET_MS = 4_000;
const CONTENT_SEARCH_LINE_READ_CONCURRENCY = 24;
const CONTENT_SEARCH_MAX_LINE_LENGTH = PROJECT_SEARCH_CONTENT_MAX_LINE_LENGTH;

const CONTENT_SEARCH_BINARY_SNIFF_BYTES = 8 * 1024;

interface ContentSearchMatch {
  path: string;
  lineNumber: number;
  lineText: string;
}

interface AsciiQueryMatcher {
  readonly pattern: Uint8Array;
  readonly shifts: Uint32Array;
}

const sortedFilePathsByIndex = new WeakMap<WorkspaceIndex, ReadonlyArray<string>>();

function getSortedFilePaths(index: WorkspaceIndex): ReadonlyArray<string> {
  const cached = sortedFilePathsByIndex.get(index);
  if (cached) return cached;
  const filePaths = index.entries
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.path);
  let alreadySorted = true;
  for (let i = 1; i < filePaths.length; i += 1) {
    if (filePaths[i - 1]!.localeCompare(filePaths[i]!) > 0) {
      alreadySorted = false;
      break;
    }
  }
  const sorted = alreadySorted
    ? filePaths
    : filePaths.toSorted((left, right) => left.localeCompare(right));
  sortedFilePathsByIndex.set(index, sorted);
  return sorted;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

function isAsciiString(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > 0x7f) return false;
  }
  return true;
}

function foldAsciiLower(byte: number): number {
  return byte >= 0x41 && byte <= 0x5a ? byte | 0x20 : byte;
}

function createAsciiQueryMatcher(normalizedQuery: string): AsciiQueryMatcher {
  const len = normalizedQuery.length;
  const pattern = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    pattern[i] = normalizedQuery.charCodeAt(i);
  }
  const shifts = new Uint32Array(256);
  shifts.fill(len);
  const last = len - 1;
  for (let i = 0; i < last; i += 1) {
    const byte = pattern[i]!;
    const shift = last - i;
    shifts[byte] = shift;
    if (byte >= 0x61 && byte <= 0x7a) {
      shifts[byte - 0x20] = shift;
    }
  }
  return { pattern, shifts };
}

function findAsciiMatchOffset(
  buffer: Buffer,
  fromOffset: number,
  matcher: AsciiQueryMatcher,
): number {
  const { pattern, shifts } = matcher;
  const patLen = pattern.length;
  const last = patLen - 1;
  const end = buffer.length - patLen;
  let i = fromOffset;
  while (i <= end) {
    let j = last;
    while (j >= 0 && foldAsciiLower(buffer[i + j]!) === pattern[j]!) {
      j -= 1;
    }
    if (j < 0) return i;
    i += shifts[buffer[i + last]!]!;
  }
  return -1;
}

function searchBufferAscii(
  contentBuffer: Buffer,
  relativePath: string,
  matcher: AsciiQueryMatcher,
): ContentSearchMatch[] {
  let matchPos = findAsciiMatchOffset(contentBuffer, 0, matcher);
  if (matchPos < 0) return [];

  const matches: ContentSearchMatch[] = [];
  const patLen = matcher.pattern.length;
  let countedUpTo = 0;
  let lineNumber = 1;

  while (matchPos >= 0) {
    let lineStart = matchPos;
    while (lineStart > 0 && contentBuffer[lineStart - 1] !== 0x0a) {
      lineStart -= 1;
    }
    let lineEnd = matchPos + patLen;
    while (lineEnd < contentBuffer.length && contentBuffer[lineEnd] !== 0x0a) {
      lineEnd += 1;
    }
    for (let k = countedUpTo; k < lineStart; k += 1) {
      if (contentBuffer[k] === 0x0a) lineNumber += 1;
    }
    countedUpTo = lineStart;

    matches.push({
      path: relativePath,
      lineNumber,
      lineText: buildContentLineText(contentBuffer.subarray(lineStart, lineEnd).toString("utf8")),
    });
    if (matches.length >= CONTENT_SEARCH_MAX_MATCHES_PER_FILE) break;

    const nextOffset = lineEnd + 1;
    if (nextOffset >= contentBuffer.length) break;
    matchPos = findAsciiMatchOffset(contentBuffer, nextOffset, matcher);
  }
  return matches;
}

function buildContentLineText(line: string): string {
  const trimmed = line.trimEnd();
  if (trimmed.length <= CONTENT_SEARCH_MAX_LINE_LENGTH) {
    return trimmed;
  }
  return `${trimmed.slice(0, CONTENT_SEARCH_MAX_LINE_LENGTH - 1)}…`;
}

async function searchFileContent(
  cwd: string,
  realWorkspaceRoot: string,
  relativePath: string,
  normalizedQuery: string,
  asciiMatcher: AsciiQueryMatcher | null,
  signal: AbortSignal | undefined,
): Promise<ContentSearchMatch[] | null> {
  if (signal?.aborted) return null;
  const realTarget = await fs.realpath(path.join(cwd, relativePath)).catch(() => null);
  if (!realTarget || !isContainedPath(realWorkspaceRoot, realTarget) || signal?.aborted) {
    return null;
  }

  let fileHandle: Awaited<ReturnType<typeof fs.open>>;
  try {
    fileHandle = await fs.open(realTarget, "r");
  } catch {
    return null;
  }

  try {
    const stats = await fileHandle.stat();
    if (!stats.isFile() || stats.size === 0 || stats.size > CONTENT_SEARCH_MAX_FILE_BYTES) {
      return null;
    }

    const buffer = Buffer.allocUnsafe(stats.size);
    let bytesRead = 0;
    while (bytesRead < stats.size) {
      if (signal?.aborted) return null;
      const result = await fileHandle.read(buffer, bytesRead, stats.size - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    const contentBuffer = bytesRead === stats.size ? buffer : buffer.subarray(0, bytesRead);
    const sniffEnd = Math.min(contentBuffer.length, CONTENT_SEARCH_BINARY_SNIFF_BYTES);
    if (contentBuffer.subarray(0, sniffEnd).includes(0)) {
      return null;
    }

    if (asciiMatcher && isAscii(contentBuffer)) {
      return searchBufferAscii(contentBuffer, relativePath, asciiMatcher);
    }

    const contents = contentBuffer.toString("utf8");
    if (!contents.toLowerCase().includes(normalizedQuery)) {
      return [];
    }
    const lines = contents.split("\n");
    const matches: ContentSearchMatch[] = [];
    for (const [index, line] of lines.entries()) {
      if (!line.toLowerCase().includes(normalizedQuery)) continue;
      matches.push({
        path: relativePath,
        lineNumber: index + 1,
        lineText: buildContentLineText(line),
      });
      if (matches.length >= CONTENT_SEARCH_MAX_MATCHES_PER_FILE) break;
    }
    return matches;
  } catch {
    return null;
  } finally {
    await fileHandle.close().catch(() => undefined);
  }
}

export async function searchWorkspaceContent(
  input: ProjectSearchContentInput,
  signal?: AbortSignal,
): Promise<ProjectSearchContentResult> {
  throwIfAborted(signal);
  const normalizedQuery = input.query.trim().toLowerCase();
  if (normalizedQuery.length < CONTENT_SEARCH_MIN_QUERY_LENGTH || normalizedQuery.includes("\n")) {
    return { matches: [], truncated: false };
  }

  const limit = Math.max(
    1,
    Math.min(input.limit ?? CONTENT_SEARCH_DEFAULT_LIMIT, CONTENT_SEARCH_MAX_LIMIT),
  );

  const [index, realWorkspaceRoot] = await Promise.all([
    getWorkspaceIndex(input.cwd),
    fs.realpath(input.cwd).catch(() => null),
  ]);
  throwIfAborted(signal);
  if (!realWorkspaceRoot) {
    return { matches: [], truncated: false };
  }

  // No file-count cap: over the sorted index it would silently exclude directories late in the alphabet; the time budget bounds the scan.
  const filePaths = getSortedFilePaths(index);
  const asciiMatcher = isAsciiString(normalizedQuery)
    ? createAsciiQueryMatcher(normalizedQuery)
    : null;

  const deadline = Date.now() + CONTENT_SEARCH_TIME_BUDGET_MS;
  const resultsByIndex = new Map<number, ContentSearchMatch[]>();
  let confirmedMatchCount = 0;
  let highestMatchingIndex = -1;
  let stopScheduling = false;
  let scannedFiles = 0;
  let truncated = index.truncated;

  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(CONTENT_SEARCH_LINE_READ_CONCURRENCY, filePaths.length)) },
    async () => {
      while (nextIndex < filePaths.length) {
        if (signal?.aborted || stopScheduling) {
          break;
        }
        if (Date.now() > deadline) {
          truncated = true;
          break;
        }
        const currentIndex = nextIndex;
        nextIndex += 1;
        const fileMatches = await searchFileContent(
          input.cwd,
          realWorkspaceRoot,
          filePaths[currentIndex]!,
          normalizedQuery,
          asciiMatcher,
          signal,
        );
        scannedFiles += 1;
        if (fileMatches && fileMatches.length > 0) {
          resultsByIndex.set(currentIndex, fileMatches);
          confirmedMatchCount += fileMatches.length;
          if (currentIndex > highestMatchingIndex) {
            highestMatchingIndex = currentIndex;
          }
          // Once > limit matches exist in completed files, no later file index can enter the top-limit set (unless locale-tied with the highest matching index).
          if (confirmedMatchCount > limit) {
            const nextPath = filePaths[nextIndex];
            const highestPath = filePaths[highestMatchingIndex]!;
            if (nextPath === undefined || highestPath.localeCompare(nextPath) !== 0) {
              stopScheduling = true;
              truncated = true;
            }
          }
        }
      }
    },
  );
  await Promise.all(workers);
  throwIfAborted(signal);

  if (!stopScheduling && Date.now() > deadline) {
    truncated = true;
  }

  const orderedIndices = [...resultsByIndex.keys()].toSorted((a, b) => a - b);
  const collected: ContentSearchMatch[] = [];
  let hasLocaleTie = false;
  for (const indexKey of orderedIndices) {
    const fileMatches = resultsByIndex.get(indexKey)!;
    const previousMatch = collected.at(-1);
    const currentPath = filePaths[indexKey]!;
    if (
      previousMatch &&
      previousMatch.path !== currentPath &&
      previousMatch.path.localeCompare(currentPath) === 0
    ) {
      hasLocaleTie = true;
    }
    collected.push(...fileMatches);
    if (!hasLocaleTie && collected.length > limit) {
      const nextPath = filePaths[indexKey + 1];
      if (nextPath === undefined || currentPath.localeCompare(nextPath) !== 0) {
        break;
      }
    }
  }

  const orderedMatches = hasLocaleTie
    ? collected
        .toSorted((left, right) => {
          const pathDelta = left.path.localeCompare(right.path);
          if (pathDelta !== 0) return pathDelta;
          return left.lineNumber - right.lineNumber;
        })
        .slice(0, limit)
    : collected.slice(0, limit);

  return {
    matches: orderedMatches,
    truncated: truncated || confirmedMatchCount > limit || scannedFiles < filePaths.length,
  };
}

function normalizedWorkspaceFileReference(reference: string): string | null {
  const trimmed = reference.trim();
  if (!isWorkspaceRelativePathSafe(trimmed)) {
    return null;
  }
  const normalized = path.posix.normalize(toPosixPath(trimmed)).replace(/^\.\/+/, "");
  return normalized.length > 0 && normalized !== "." ? normalized : null;
}

const pathsByBasenameByIndex = new WeakMap<
  WorkspaceIndex,
  ReadonlyMap<string, ReadonlyArray<string>>
>();

function filePathsByBasename(index: WorkspaceIndex): ReadonlyMap<string, ReadonlyArray<string>> {
  const cached = pathsByBasenameByIndex.get(index);
  if (cached) {
    return cached;
  }
  const built = buildFilePathsByBasename(index);
  pathsByBasenameByIndex.set(index, built);
  return built;
}

function buildFilePathsByBasename(
  index: WorkspaceIndex,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const pathsByBasename = new Map<string, string[]>();
  for (const entry of index.entries) {
    if (entry.kind !== "file") {
      continue;
    }
    const basename = path.posix.basename(entry.path);
    const paths = pathsByBasename.get(basename);
    if (paths) {
      paths.push(entry.path);
    } else {
      pathsByBasename.set(basename, [entry.path]);
    }
  }
  return pathsByBasename;
}

function resolveWorkspaceFileReferenceFromIndex(
  reference: string,
  pathsByBasename: ReadonlyMap<string, ReadonlyArray<string>>,
): string | null {
  const normalized = normalizedWorkspaceFileReference(reference);
  if (!normalized) {
    return null;
  }
  const candidates = pathsByBasename.get(path.posix.basename(normalized)) ?? [];
  const suffix = `/${normalized}`;
  let match: string | null = null;
  for (const candidate of candidates) {
    if (candidate !== normalized && !candidate.endsWith(suffix)) {
      continue;
    }
    if (match !== null) {
      return null;
    }
    match = candidate;
  }
  return match;
}

export async function resolveWorkspaceFileReferences(
  input: ProjectResolveWorkspaceFileReferencesInput,
): Promise<ProjectResolveWorkspaceFileReferencesResult> {
  const index = await getWorkspaceIndex(input.cwd);
  const pathsByBasename = filePathsByBasename(index);
  return {
    relativePaths: input.relativePaths.map((reference) =>
      resolveWorkspaceFileReferenceFromIndex(reference, pathsByBasename),
    ),
  };
}

export async function resolveWorkspaceFileBySuffix(input: {
  cwd: string;
  relativePath: string;
}): Promise<string | null> {
  const result = await resolveWorkspaceFileReferences({
    cwd: input.cwd,
    relativePaths: [input.relativePath],
  });
  return result.relativePaths[0] ?? null;
}

export async function resolveWorkspaceEntry(
  input: ProjectResolveEntryInput,
): Promise<ProjectResolveEntryResult> {
  const requestedPath = input.path.trim();
  if (requestedPath.length === 0) {
    return { kind: "missing" };
  }

  let absolutePath: string;
  if (path.isAbsolute(requestedPath) || isWindowsAbsolutePath(requestedPath)) {
    absolutePath = requestedPath;
  } else {
    if (!input.cwd) {
      throw new Error("A workspace is required to resolve a relative entry.");
    }
    const workspaceRoot = path.resolve(input.cwd);
    try {
      const target = resolveDirectoryWithinRoot(workspaceRoot, requestedPath);
      const realTarget = await resolveRealPathWithinRoot(workspaceRoot, target);
      if (realTarget === null) return { kind: "missing" };
      absolutePath = realTarget;
    } catch {
      return { kind: "missing" };
    }
  }

  const stat = await fs.stat(absolutePath).catch(() => null);
  if (!stat) {
    return { kind: "missing" };
  }
  if (stat.isDirectory()) {
    return { kind: "directory" };
  }
  return stat.isFile() ? { kind: "file" } : { kind: "missing" };
}

export async function discoverProjectScripts(
  input: ProjectDiscoverScriptsInput,
): Promise<ProjectDiscoverScriptsResult> {
  const cwd = path.resolve(expandHomePath(input.cwd));
  const maxDepth = normalizeDiscoveryDepth(input);
  const candidates = await collectPackageJsonCandidates(cwd, maxDepth);
  const targets = await mapWithConcurrency(
    candidates,
    PROJECT_PACKAGE_SCAN_READDIR_CONCURRENCY,
    (candidate) =>
      readDiscoveredPackageTarget({
        cwd: candidate.absoluteDir,
        relativePath: candidate.relativePath,
      }),
  );

  return {
    targets: targets
      .filter((target): target is ProjectDiscoveredScriptTarget => target !== null)
      .toSorted((left, right) => left.relativePath.localeCompare(right.relativePath)),
  };
}

async function directoryHasChildDirectories(absolutePath: string): Promise<boolean> {
  try {
    const dirents = await fs.readdir(absolutePath, { withFileTypes: true });
    return dirents.some(
      (dirent) => dirent.isDirectory() && dirent.name !== "." && dirent.name !== "..",
    );
  } catch {
    return false;
  }
}

function resolveDirectoryWithinRoot(cwd: string, relativePath: string): string {
  if (path.isAbsolute(relativePath) || isWindowsAbsolutePath(relativePath)) {
    throw new Error("Directory path is outside the workspace root.");
  }
  const absolutePath = path.resolve(cwd, relativePath);
  const relativeToRoot = path.relative(cwd, absolutePath);
  if (
    relativeToRoot === ".." ||
    relativeToRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToRoot)
  ) {
    throw new Error("Directory path is outside the workspace root.");
  }
  return absolutePath;
}

export async function listWorkspaceDirectories(
  input: ProjectListDirectoriesInput,
): Promise<ProjectListDirectoriesResult> {
  const relativePath = input.relativePath?.trim() ?? "";
  const resolvedTarget = relativePath
    ? resolveDirectoryWithinRoot(input.cwd, relativePath)
    : input.cwd;
  const targetDirectory = await resolveRealPathWithinRoot(input.cwd, resolvedTarget);
  if (targetDirectory === null) {
    throw new Error("Directory path is outside the workspace root.");
  }
  const dirents = await fs.readdir(targetDirectory, { withFileTypes: true });
  const entries = await mapWithConcurrency(
    dirents
      .filter(
        (dirent) =>
          dirent.name.length > 0 &&
          dirent.name !== "." &&
          dirent.name !== ".." &&
          dirent.name !== ".git" &&
          (dirent.isDirectory() || (input.includeFiles === true && dirent.isFile())),
      )
      .toSorted((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) {
          return left.isDirectory() ? -1 : 1;
        }
        return left.name.localeCompare(right.name);
      }),
    16,
    async (dirent) => {
      const childRelativePath = toPosixPath(
        relativePath ? path.join(relativePath, dirent.name) : dirent.name,
      );
      if (dirent.isDirectory()) {
        const childAbsolutePath = path.join(input.cwd, childRelativePath);
        return {
          path: childRelativePath,
          name: dirent.name,
          kind: "directory",
          ...(relativePath ? { parentPath: relativePath } : {}),
          hasChildren: await directoryHasChildDirectories(childAbsolutePath),
        } satisfies ProjectDirectoryEntry & ProjectFileSystemEntry;
      }
      return {
        path: childRelativePath,
        name: dirent.name,
        kind: "file",
        ...(relativePath ? { parentPath: relativePath } : {}),
      } satisfies ProjectFileSystemEntry;
    },
  );

  return { entries };
}

const LOCAL_SEARCH_MAX_DEPTH = 6;
const LOCAL_SEARCH_DEFAULT_LIMIT = 50;
const LOCAL_SEARCH_TIME_BUDGET_MS = 600;
const LOCAL_SEARCH_READDIR_CONCURRENCY = 16;
const LOCAL_SEARCH_IGNORED_DIRECTORY_NAMES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".DS_Store",
  ".Trash",
  "node_modules",
  ".next",
  ".turbo",
  ".cache",
  ".convex",
  ".pnpm-store",
  ".yarn",
  ".gradle",
  ".m2",
  ".nuget",
  ".bundle",
  "Library",
  "Pods",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
]);

interface RankedLocalSearchEntry {
  entry: ProjectLocalSearchEntry;
  score: number;
}

function compareRankedLocalSearchEntries(
  left: RankedLocalSearchEntry,
  right: RankedLocalSearchEntry,
): number {
  const scoreDelta = left.score - right.score;
  if (scoreDelta !== 0) return scoreDelta;
  return left.entry.path.localeCompare(right.entry.path);
}

function insertRankedLocalEntry(
  ranked: RankedLocalSearchEntry[],
  candidate: RankedLocalSearchEntry,
  limit: number,
): void {
  if (limit <= 0) return;

  let low = 0;
  let high = ranked.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const current = ranked[middle];
    if (!current) break;
    if (compareRankedLocalSearchEntries(candidate, current) < 0) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  if (ranked.length < limit) {
    ranked.splice(low, 0, candidate);
    return;
  }
  if (low >= limit) return;
  ranked.splice(low, 0, candidate);
  ranked.pop();
}

function scoreLocalName(name: string, query: string): number | null {
  const normalizedName = name.toLowerCase();
  if (normalizedName === query) return 0;
  if (normalizedName.startsWith(query)) return 2;
  if (normalizedName.includes(query)) return 5;
  const fuzzy = scoreSubsequenceMatch(normalizedName, query);
  if (fuzzy !== null) return 100 + fuzzy;
  return null;
}

export async function searchLocalEntries(
  input: ProjectSearchLocalEntriesInput,
  signal?: AbortSignal,
): Promise<ProjectSearchLocalEntriesResult> {
  throwIfAborted(signal);
  const normalizedQuery = normalizeLocalSearchQuery(input.query);
  if (normalizedQuery.length === 0) {
    return { entries: [], truncated: false };
  }

  const limit = Math.max(
    1,
    Math.min(input.limit ?? LOCAL_SEARCH_DEFAULT_LIMIT, LOCAL_SEARCH_DEFAULT_LIMIT),
  );
  const includeFiles = input.includeFiles !== false;
  const includeDotfiles = normalizedQuery.startsWith(".");
  const deadline = Date.now() + LOCAL_SEARCH_TIME_BUDGET_MS;

  const ranked: RankedLocalSearchEntry[] = [];
  let truncated = false;
  let currentLevel: Array<{ absolutePath: string; depth: number }> = [
    { absolutePath: input.rootPath, depth: 0 },
  ];

  while (currentLevel.length > 0) {
    throwIfAborted(signal);
    if (Date.now() > deadline) {
      truncated = true;
      break;
    }

    const nextLevel: Array<{ absolutePath: string; depth: number }> = [];
    await mapWithConcurrency(
      currentLevel,
      LOCAL_SEARCH_READDIR_CONCURRENCY,
      async ({ absolutePath, depth }) => {
        if (signal?.aborted || Date.now() > deadline) return;
        let dirents: Dirent[];
        try {
          dirents = await fs.readdir(absolutePath, { withFileTypes: true });
        } catch {
          return;
        }

        for (const dirent of dirents) {
          const name = dirent.name;
          if (!name || name === "." || name === "..") continue;
          if (LOCAL_SEARCH_IGNORED_DIRECTORY_NAMES.has(name)) continue;
          if (!includeDotfiles && name.startsWith(".")) continue;

          const isDirectory = dirent.isDirectory();
          const isFile = dirent.isFile();
          if (!isDirectory && !isFile) continue;
          if (!includeFiles && !isDirectory) continue;

          const childAbsolutePath = path.join(absolutePath, name);

          const score = scoreLocalName(name, normalizedQuery);
          if (score !== null) {
            insertRankedLocalEntry(
              ranked,
              {
                entry: {
                  path: childAbsolutePath,
                  name,
                  kind: isDirectory ? "directory" : "file",
                  parentPath: absolutePath,
                },
                score,
              },
              limit,
            );
          }

          if (isDirectory && depth + 1 < LOCAL_SEARCH_MAX_DEPTH) {
            nextLevel.push({ absolutePath: childAbsolutePath, depth: depth + 1 });
          }
        }
      },
    );

    currentLevel = nextLevel;
  }

  throwIfAborted(signal);
  return {
    entries: ranked.map((candidate) => candidate.entry),
    truncated,
  };
}
