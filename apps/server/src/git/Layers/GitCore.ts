// FILE: GitCore.ts
// Purpose: Implements low-level Git operations used by server orchestration and UI status.
//          Commit-history and ref operations (log paging, commit patches, detached and
//          remote-tracking checkout, cherry-pick, revert, tags, ref deletes) live in
//          GitHistoryOps.ts and are composed into the core shape at the end of makeGitCore.
// Layer: Server Git service
// Exports: GitCoreLive plus makeGitCore test factory.
import {
  Cache,
  Data,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  PlatformError,
  Ref,
  Result,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { makeEffectProcessCommand } from "../../platform/effectProcessRuntime.ts";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as nodePath from "node:path";
import {
  DEFAULT_GIT_RECENT_COMMIT_LIMIT,
  GIT_READ_FILE_AT_REV_MAX_BYTES,
  MAX_GIT_COMMIT_HISTORY_REFS,
  type GitBlameLineResult,
  type GitBranch,
  type GitBranchMergeState,
  type GitRecentCommit,
} from "@synara/contracts";
import { isTemporaryWorktreeBranch } from "@synara/shared/git";
import { parseGitHubRepositoryNameWithOwnerFromRemoteUrl } from "@synara/shared/githubRepository";
import { isWorkspaceRelativePathSafe } from "@synara/shared/path";
import { decodeJsonResult } from "@synara/shared/schemaJson";

import { GitCheckoutDirtyWorktreeError, GitCommandError } from "../Errors.ts";
import { parseGitBlamePorcelain } from "../gitBlameParsing.ts";
import { makeGitHistoryOps } from "./GitHistoryOps.ts";
import {
  cloneWorktreeDependencies,
  DEPENDENCY_CLONE_PATHSPECS,
} from "../worktreeDependencyClone.ts";
import {
  countTextFileLines,
  normalizeConfiguredMergeBranch,
  parseGitStatusPorcelain,
  summarizeGitNumstatOutputs,
} from "../gitStatusParsing.ts";
import {
  GitCore,
  type ExecuteGitProgress,
  type GitCommitOptions,
  type GitCoreShape,
  type ExecuteGitInput,
  type ExecuteGitResult,
  type GitWorkingTreePatch,
} from "../Services/GitCore.ts";
import { ServerConfig } from "../../config.ts";
import {
  gitSubcommand,
  tryWithGitCommandAdmission,
  withGitCommandAdmission,
} from "./GitCommandAdmission.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;
// Writes can scale with repository size and network speed. Bound captured logs,
// not the operation; caller interruption still closes the owned process scope.
const GIT_MUTATION_OPTIONS = { timeoutMs: null, outputMode: "truncate" } as const;
// Successful upstream refreshes stay warm for 15s. Failures used to use
// Duration.zero, which re-ran `git fetch` on every git.status and created a
// permanent fetch storm for unreachable remotes (#515). Cache failures too,
// with a longer TTL so a dead remote settles into occasional retries.
const STATUS_UPSTREAM_REFRESH_INTERVAL = Duration.seconds(15);
const STATUS_UPSTREAM_REFRESH_FAILURE_INTERVAL = Duration.seconds(30);
const STATUS_UPSTREAM_REFRESH_FAILURE_INTERVAL_MAX = Duration.seconds(300);
// 5s was below realistic authenticated-fetch cost on Windows (credential helper
// latency). Align with the success refresh interval.
const STATUS_UPSTREAM_REFRESH_TIMEOUT = Duration.seconds(15);
const STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY = 2_048;
type StatusUpstreamRefreshResult = "refreshed" | "failed" | "skipped";

interface StatusUpstreamRefreshCacheKeyFields {
  readonly cwd: string;
  readonly upstreamRef: string;
  readonly remoteName: string;
  readonly upstreamBranch: string;
}

// NUL cannot appear in filesystem paths or git refs, so it is an unambiguous
// separator for the composite backoff key.
function statusUpstreamRefreshBackoffMapKey(key: StatusUpstreamRefreshCacheKeyFields): string {
  return `${key.cwd}\u0000${key.upstreamRef}\u0000${key.remoteName}\u0000${key.upstreamBranch}`;
}

/** Failure state is scoped and bounded like the upstream refresh cache itself. */
export function makeStatusUpstreamRefreshCacheTimeToLive() {
  const consecutiveFailures = new Map<string, number>();
  return {
    getFailureCount(key: StatusUpstreamRefreshCacheKeyFields): number {
      return consecutiveFailures.get(statusUpstreamRefreshBackoffMapKey(key)) ?? 0;
    },
    timeToLive(
      exit: Exit.Exit<StatusUpstreamRefreshResult, never>,
      key: StatusUpstreamRefreshCacheKeyFields,
    ): Duration.Duration {
      const mapKey = statusUpstreamRefreshBackoffMapKey(key);
      if (Exit.isSuccess(exit) && exit.value === "skipped") return Duration.seconds(1);
      if (Exit.isSuccess(exit) && exit.value === "refreshed") {
        consecutiveFailures.delete(mapKey);
        return STATUS_UPSTREAM_REFRESH_INTERVAL;
      }
      const failures = consecutiveFailures.get(mapKey) ?? 0;
      // Refresh insertion order so active repositories retain their backoff.
      consecutiveFailures.delete(mapKey);
      consecutiveFailures.set(mapKey, Math.min(failures + 1, 5));
      if (consecutiveFailures.size > STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY) {
        consecutiveFailures.delete(consecutiveFailures.keys().next().value!);
      }
      return Duration.millis(
        Math.min(
          Duration.toMillis(STATUS_UPSTREAM_REFRESH_FAILURE_INTERVAL) * 2 ** failures,
          Duration.toMillis(STATUS_UPSTREAM_REFRESH_FAILURE_INTERVAL_MAX),
        ),
      );
    },
  };
}
const DEFAULT_BASE_BRANCH_CANDIDATES = ["main", "master"] as const;
const EMPTY_TREE_OBJECT_ID = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const RECENT_COMMIT_FIELD_SEPARATOR = "\u001f";
const UNCOMMITTED_BLAME_RESULT: GitBlameLineResult = {
  sha: "0".repeat(40),
  shortSha: "",
  author: "",
  authorEmail: "",
  authorTime: "",
  summary: "",
  uncommitted: true,
};
const WORKING_TREE_DIFF_TIMEOUT_MS = 15_000;
const BLAME_LINE_TIMEOUT_MS = 10_000;
const MAX_UNTRACKED_DIFF_CONCURRENCY = 4;
// Git's `buffer_is_binary` sniffs this many leading bytes for a NUL.
const GIT_BINARY_SNIFF_BYTES = 8000;
// Default `core.bigFileThreshold`: Git diffs larger blobs as binary.
const GIT_BIG_FILE_THRESHOLD_BYTES = 512 * 1024 * 1024;
const UNTRACKED_NUMSTAT_READ_CHUNK_BYTES = 64 * 1024;
// Budget for paths passed on one `check-attr` command line (Windows caps at 32K chars).
const CHECK_ATTR_ARGUMENT_BUDGET_BYTES = 16 * 1024;
const MAX_QUEUED_REPOSITORY_MUTATIONS = 64;
const MOVE_AWARE_WORKING_TREE_STATUS_TIMEOUT_MS = 15_000;
const AUTO_DETACHED_WORKTREE_DIRNAME = "synara";
const WORKTREE_OWNERSHIP_MARKER = "synara-agent-gateway-owner.json";
const WORKTREE_TRANSFER_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
// Copying a checkout's changes into a new worktree walks every file in it, so it
// scales with checkout size and disk speed (an external drive can take minutes).
// Bound the captured patch, not the time; caller interruption still kills Git.
const WORKTREE_TRANSFER_READ_OPTIONS = {
  timeoutMs: null,
  maxOutputBytes: WORKTREE_TRANSFER_MAX_OUTPUT_BYTES,
} as const;
const NON_REPOSITORY_STATUS_DETAILS = Object.freeze({
  isRepo: false,
  hasOriginRemote: false,
  isDefaultBranch: false,
  branch: null,
  upstreamRef: null,
  upstreamBranch: null,
  configuredPrBaseBranch: null,
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
});

type TraceTailState = {
  /** Bytes of the trace file already consumed; the next read starts here. */
  processedBytes: number;
  /** Trailing bytes after the last newline, kept raw so a multibyte character split across reads survives. */
  remainder: Uint8Array;
};

const NEWLINE_BYTE = 0x0a;

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) return right;
  if (right.length === 0) return left;
  const combined = new Uint8Array(left.length + right.length);
  combined.set(left, 0);
  combined.set(right, left.length);
  return combined;
}

class StatusUpstreamRefreshCacheKey extends Data.Class<StatusUpstreamRefreshCacheKeyFields> {}

export interface ExecuteGitOptions {
  timeoutMs?: number | null | undefined;
  allowNonZeroExit?: boolean | undefined;
  fallbackErrorMessage?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  progress?: ExecuteGitProgress | undefined;
  maxOutputBytes?: number | undefined;
  outputMode?: "error" | "truncate" | undefined;
  stdin?: string | undefined;
}

type WorkingTreeStatSummary = ReturnType<typeof summarizeGitNumstatOutputs>;

function resolveGitPath(cwd: string, gitPath: string): string {
  return nodePath.isAbsolute(gitPath) ? gitPath : nodePath.join(cwd, gitPath);
}

function hasNodeErrorCode(cause: unknown, code: string): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    (cause as { code?: unknown }).code === code
  );
}

const isVanishedPathError = (cause: unknown) =>
  hasNodeErrorCode(cause, "ENOENT") || hasNodeErrorCode(cause, "ENOTDIR");

/**
 * Line count Git's `diff --no-index --numstat /dev/null <path>` reports for an
 * untracked path, read in fixed-size chunks so a large file is never held whole.
 * Returns "binary" where Git prints `-\t-` and null when the path vanished.
 * A symbolic link counts its target string, as Git diffs links without following them.
 */
async function readUntrackedNumstatLines(absolutePath: string): Promise<number | "binary" | null> {
  const stat = await nodeFs.lstat(absolutePath).catch((cause: unknown) => {
    if (isVanishedPathError(cause)) return null;
    throw cause;
  });
  if (stat === null) return null;
  if (stat.isSymbolicLink()) {
    const target = await nodeFs
      .readlink(absolutePath, { encoding: "buffer" })
      .catch((cause: unknown) => {
        if (isVanishedPathError(cause)) return null;
        throw cause;
      });
    return target === null ? null : countTextFileLines(new Uint8Array(target));
  }
  if (!stat.isFile()) {
    // Git cannot diff a directory (e.g. an untracked nested repository) against /dev/null.
    throw new Error(`Could not access '${absolutePath}': not a regular file`);
  }
  if (stat.size > GIT_BIG_FILE_THRESHOLD_BYTES) return "binary";
  const handle = await nodeFs.open(absolutePath, "r").catch((cause: unknown) => {
    if (isVanishedPathError(cause)) return null;
    throw cause;
  });
  if (handle === null) return null;
  try {
    const buffer = Buffer.allocUnsafe(UNTRACKED_NUMSTAT_READ_CHUNK_BYTES);
    let offset = 0;
    let lineFeeds = 0;
    let lastByte = -1;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      if (
        offset < GIT_BINARY_SNIFF_BYTES &&
        chunk.subarray(0, GIT_BINARY_SNIFF_BYTES - offset).includes(0)
      ) {
        return "binary";
      }
      for (let index = chunk.indexOf(10); index >= 0; index = chunk.indexOf(10, index + 1)) {
        lineFeeds += 1;
      }
      lastByte = chunk[bytesRead - 1]!;
      offset += bytesRead;
    }
    if (offset === 0) return 0;
    return lastByte === 10 ? lineFeeds : lineFeeds + 1;
  } finally {
    await handle.close();
  }
}

/** One `diff --no-index --numstat -z` record, byte-for-byte as Git prints it. */
function formatUntrackedNumstatRecord(filePath: string, lines: number | "binary"): string {
  const counts = lines === "binary" ? "-\t-" : `${lines}\t0`;
  return `${counts}\t\0/dev/null\0${filePath}\0`;
}

/** Returns the longest UTF-8 prefix that fits without splitting a code point. */
function truncateUtf8Prefix(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const encoded = Buffer.from(value, "utf8");
  if (encoded.byteLength <= maxBytes) return value;

  let prefixEnd = maxBytes;
  while (prefixEnd > 0 && ((encoded[prefixEnd] ?? 0) & 0xc0) === 0x80) {
    prefixEnd -= 1;
  }
  return encoded.subarray(0, prefixEnd).toString("utf8");
}

interface PatchAccumulator {
  readonly chunks: string[];
  bytes: number;
  truncated: boolean;
  endsWithNewline: boolean;
}

function makePatchAccumulator(): PatchAccumulator {
  return { chunks: [], bytes: 0, truncated: false, endsWithNewline: false };
}

function appendPatchSegment(
  accumulator: PatchAccumulator,
  segment: string,
  segmentTruncated: boolean,
  maxOutputBytes: number,
): void {
  if (accumulator.truncated) return;
  if (segment.length === 0) {
    accumulator.truncated = segmentTruncated;
    return;
  }

  if (accumulator.bytes > 0 && !accumulator.endsWithNewline) {
    if (accumulator.bytes >= maxOutputBytes) {
      accumulator.truncated = true;
      return;
    }
    accumulator.chunks.push("\n");
    accumulator.bytes += 1;
    accumulator.endsWithNewline = true;
  }

  const segmentBytes = Buffer.byteLength(segment, "utf8");
  const remainingBytes = maxOutputBytes - accumulator.bytes;
  const retained =
    segmentBytes <= remainingBytes ? segment : truncateUtf8Prefix(segment, remainingBytes);
  const retainedBytes = retained === segment ? segmentBytes : Buffer.byteLength(retained, "utf8");
  if (retained.length > 0) {
    accumulator.chunks.push(retained);
    accumulator.bytes += retainedBytes;
    accumulator.endsWithNewline = retained.endsWith("\n");
  }
  accumulator.truncated = segmentTruncated || retainedBytes < segmentBytes;
}

function toWorkingTreePatch(accumulator: PatchAccumulator): GitWorkingTreePatch {
  return {
    patch: accumulator.chunks.join(""),
    truncated: accumulator.truncated,
  };
}

function parseBranchLine(line: string): { name: string; current: boolean } | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;

  const name = trimmed.replace(/^[*+]\s+/, "");
  // Exclude symbolic refs like: "origin/HEAD -> origin/main".
  // Exclude detached HEAD pseudo-refs like: "(HEAD detached at origin/main)".
  if (name.includes(" -> ") || name.startsWith("(")) return null;

  return {
    name,
    current: trimmed.startsWith("* "),
  };
}

/**
 * `%(ahead-behind:<base>)` prints `<ahead> <behind>` per ref, so one `for-each-ref` call
 * reports how much work a rebase check would cost for every branch at once.
 */
function parseAheadCounts(stdout: string): Map<string, number> {
  const aheadByRef = new Map<string, number>();
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const separator = trimmed.indexOf("\t");
    if (separator <= 0) continue;
    const ref = trimmed.slice(0, separator);
    const ahead = Number.parseInt(trimmed.slice(separator + 1).trim(), 10);
    if (Number.isSafeInteger(ahead)) {
      aheadByRef.set(ref, ahead);
    }
  }
  return aheadByRef;
}

/**
 * The merged tree of each record in a `merge-tree --write-tree --no-messages -z --stdin`
 * run, in input order, or `null` for a record whose framing did not match.
 *
 * The manual only describes the shape, so it is pinned here: every input line produces
 * `<status>\0<tree>\0`, a clean merge ends the record with the tree's own NUL, and a
 * conflicted merge appends one `<mode> <oid> <stage>\t<path>\0` field per conflicted path
 * before that terminating NUL. The records are therefore read as a token stream — a status
 * token opens a record, the next token is its tree, then fields hold until an empty token —
 * rather than by splitting on blank lines, which a path could fake.
 */
function parseMergeTreeBatch(stdout: string): ReadonlyArray<string | null> {
  const tokens = stdout.split("\0");
  const trees: Array<string | null> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const status = tokens[index]?.trim() ?? "";
    // A record starts with its status and ends with an empty token; a shorter stream than
    // the batch asked for is reported by the missing records, not by a guessed tree.
    if (status !== "0" && status !== "1") {
      if (status.length === 0) continue;
      return trees;
    }
    const tree = tokens[index + 1]?.trim() ?? "";
    // Status 0 is a merge with conflicts, and git still writes a tree for it: for a binary
    // file changed on both sides that tree equals the base tree, which would read as a
    // squash merge. A conflict proves nothing about the branch's content, so the record
    // reports no tree and the probe stays unsettled.
    // A tree id is the only 40/64-hex token a record holds; anything else is a mangled
    // record, and reporting `null` for it lets the caller fall back rather than compare
    // against a tree git never wrote.
    if (status === "0" || tree.length === 0 || !/^[0-9a-f]{40,64}$/.test(tree)) {
      trees.push(null);
    } else {
      trees.push(tree);
    }
    index += 1;
    // Conflicted-file fields follow the tree, one token each, until the record's own NUL.
    while (index + 1 < tokens.length && (tokens[index + 1]?.length ?? 0) > 0) {
      index += 1;
    }
  }
  return trees;
}

function parseRecentCommitLines(stdout: string): ReadonlyArray<GitRecentCommit> {
  const commits: GitRecentCommit[] = [];
  for (const line of stdout.split("\n")) {
    if (line.length === 0) continue;
    const [sha = "", shortSha = "", subject = "", committedAt = ""] = line.split(
      RECENT_COMMIT_FIELD_SEPARATOR,
    );
    if (sha.length === 0 || shortSha.length === 0) continue;
    commits.push({ sha, shortSha, subject, committedAt });
  }
  return commits;
}

/** Git modes whose HEAD entry is a blob: a regular file or a symlink. */
const HEAD_BLOB_MODES = new Set(["100644", "100755", "120000"]);

type WorkingTreeEntryKind = "absent" | "blocked" | "directory" | "file";

/**
 * Classify the working-tree entry at `filePath`. `blocked` means a parent path
 * is a file, so `lstat` reports ENOTDIR and the path itself cannot exist, or a
 * parent component is a symlink. `lstat` follows every path component except
 * the last, so a symlinked parent would report the target's entry; asking for
 * the parent itself is the only way to detect it.
 */
async function readWorkingTreeEntryKind(
  cwd: string,
  filePath: string,
): Promise<WorkingTreeEntryKind> {
  const parentSegments = filePath.split("/").slice(0, -1);
  for (let depth = 1; depth <= parentSegments.length; depth += 1) {
    const parentPath = parentSegments.slice(0, depth).join("/");
    const parentStat = await nodeFs.lstat(nodePath.join(cwd, parentPath)).catch((error) => {
      if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) return null;
      throw error;
    });
    if (parentStat?.isSymbolicLink() === true) return "blocked";
  }
  try {
    const stat = await nodeFs.lstat(nodePath.join(cwd, filePath));
    return stat.isDirectory() ? "directory" : "file";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return "absent";
    if (code === "ENOTDIR") return "blocked";
    throw error;
  }
}

/** The file mode of the first `git ls-tree -z` entry, or undefined when empty. */
function parseTreeEntryMode(stdout: string): string | undefined {
  const entry = stdout.split("\0")[0];
  if (entry === undefined || entry.length === 0) return undefined;
  return entry.split(" ")[0];
}

/**
 * The mode of the `git ls-files -z --stage` entry for exactly this path, or
 * undefined when absent. A directory pathspec also lists descendants, so the
 * exact path must be compared rather than trusting the command's exit code.
 * Mode `160000` marks a gitlink, which needs submodule-aware cleanup.
 */
function readExactIndexEntryMode(stdout: string, filePath: string): string | undefined {
  for (const entry of stdout.split("\0")) {
    const tabIndex = entry.indexOf("\t");
    if (tabIndex === -1 || entry.slice(tabIndex + 1) !== filePath) continue;
    return entry.slice(0, entry.indexOf(" "));
  }
  return undefined;
}

/**
 * Paths mapped in `.gitmodules` by
 * `git config -z -f .gitmodules --get-regexp '^submodule\..*\.path$'`, whose
 * output is NUL-separated `submodule.<name>.path\n<path>` records. Splitting on
 * the first newline keeps a path containing `" <key>.path "` intact.
 */
function parseSubmodulePaths(stdout: string): ReadonlyArray<string> {
  const paths: string[] = [];
  for (const record of stdout.split("\0")) {
    const separator = record.indexOf("\n");
    if (separator === -1) continue;
    paths.push(record.slice(separator + 1));
  }
  return paths;
}

/**
 * `git diff --cached --name-status -z -M` prints `R<score>\0<old>\0<new>\0` for
 * a rename and `<status>\0<path>\0` otherwise. Map each rename target to the
 * path it came from so discarding the target also handles its source.
 */
function parseStagedRenameSources(stdout: string): Map<string, string> {
  const fields = stdout.split("\0");
  const sources = new Map<string, string>();
  for (let index = 0; index < fields.length; ) {
    const status = fields[index++] ?? "";
    if (status.length === 0) break;
    if (status.startsWith("R")) {
      const source = fields[index++] ?? "";
      const target = fields[index++] ?? "";
      if (source.length > 0 && target.length > 0) {
        sources.set(target, source);
      }
    } else {
      index += 1;
    }
  }
  return sources;
}

function parseRemoteNames(stdout: string): ReadonlyArray<string> {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .toSorted((a, b) => b.length - a.length);
}

function sanitizeRemoteName(value: string): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "fork";
}

function normalizeRemoteUrl(value: string): string {
  return value
    .trim()
    .replace(/\/+$/g, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

function parseRemoteFetchUrls(stdout: string): Map<string, string> {
  const remotes = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(trimmed);
    if (!match) continue;
    const [, remoteName = "", remoteUrl = "", direction = ""] = match;
    if (direction !== "fetch" || remoteName.length === 0 || remoteUrl.length === 0) {
      continue;
    }
    remotes.set(remoteName, remoteUrl);
  }
  return remotes;
}

function parseRemoteRefWithRemoteNames(
  branchName: string,
  remoteNames: ReadonlyArray<string>,
): { remoteRef: string; remoteName: string; localBranch: string } | null {
  const trimmedBranchName = branchName.trim();
  if (trimmedBranchName.length === 0) return null;

  for (const remoteName of remoteNames) {
    const remotePrefix = `${remoteName}/`;
    if (!trimmedBranchName.startsWith(remotePrefix)) {
      continue;
    }
    const localBranch = trimmedBranchName.slice(remotePrefix.length).trim();
    if (localBranch.length === 0) {
      return null;
    }
    return {
      remoteRef: trimmedBranchName,
      remoteName,
      localBranch,
    };
  }

  return null;
}

function parseTrackingBranchByUpstreamRef(stdout: string, upstreamRef: string): string | null {
  for (const line of stdout.split("\n")) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      continue;
    }
    const [branchNameRaw, upstreamBranchRaw = ""] = trimmedLine.split("\t");
    const branchName = branchNameRaw?.trim() ?? "";
    const upstreamBranch = upstreamBranchRaw.trim();
    if (branchName.length === 0 || upstreamBranch.length === 0) {
      continue;
    }
    if (upstreamBranch === upstreamRef) {
      return branchName;
    }
  }

  return null;
}

function deriveLocalBranchNameFromRemoteRef(branchName: string): string | null {
  const separatorIndex = branchName.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === branchName.length - 1) {
    return null;
  }
  const localBranch = branchName.slice(separatorIndex + 1).trim();
  return localBranch.length > 0 ? localBranch : null;
}

function commandLabel(args: readonly string[]): string {
  return `git ${args.join(" ")}`;
}

function isMissingGitCwdError(error: GitCommandError): boolean {
  const normalized = `${error.detail}\n${error.message}`.toLowerCase();
  return (
    normalized.includes("no such file or directory") ||
    normalized.includes("notfound: filesystem.access") ||
    normalized.includes("enoent") ||
    normalized.includes("not a directory")
  );
}

function parseDefaultBranchFromRemoteHeadRef(value: string, remoteName: string): string | null {
  const trimmed = value.trim();
  const prefix = `refs/remotes/${remoteName}/`;
  if (!trimmed.startsWith(prefix)) {
    return null;
  }
  const branch = trimmed.slice(prefix.length).trim();
  return branch.length > 0 ? branch : null;
}

function createGitCommandError(
  operation: string,
  cwd: string,
  args: readonly string[],
  detail: string,
  cause?: unknown,
): GitCommandError {
  return new GitCommandError({
    operation,
    command: commandLabel(args),
    cwd,
    detail,
    ...(cause !== undefined ? { cause } : {}),
  });
}

/**
 * A deliberate refusal rather than a git failure: keep the technical fields but
 * make `message` the sentence a person should read, without the command dump.
 */
function createGitRefusal(
  operation: string,
  cwd: string,
  args: readonly string[],
  message: string,
): GitCommandError {
  return new GitCommandError({
    operation,
    command: commandLabel(args),
    cwd,
    detail: message,
    userMessage: message,
  });
}

function isSuccessfulNoIndexDiff(result: ExecuteGitResult): boolean {
  // `--no-index` uses code 1 both for a normal difference and for some read errors.
  // A produced diff record distinguishes the normal case. Stderr is not decisive because
  // Git may emit advisory warnings (for example, line-ending conversion) alongside it.
  return result.code === 0 || (result.code === 1 && result.stdout.length > 0);
}

const DIRTY_WORKTREE_PATTERN =
  /Your local changes to the following files would be overwritten by (?:checkout|merge):\s*([\s\S]*?)Please commit your changes or stash them/;
const UNTRACKED_OVERWRITE_PATTERN =
  /The following untracked working tree files would be overwritten by (?:checkout|merge):\s*([\s\S]*?)Please move or remove them/;

function parseDirtyWorktreeFiles(stderr: string): string[] | null {
  const match = DIRTY_WORKTREE_PATTERN.exec(stderr) ?? UNTRACKED_OVERWRITE_PATTERN.exec(stderr);
  if (!match?.[1]) return null;
  const files = match[1]
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return files.length > 0 ? files : null;
}

function explainPullBlockedByLocalChanges(error: GitCommandError): string | null {
  const files = parseDirtyWorktreeFiles(error.detail);
  if (!files) return null;
  const fileList = files.map((file) => `  - ${file}`).join("\n");
  return `Local changes block pull. Commit or stash these files first:\n${fileList}`;
}

function parseNonEmptyLineList(input: string): string[] {
  return input
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

type StashEntry = {
  ref: string;
  hash: string;
};

function parseStashEntries(input: string): StashEntry[] {
  return parseNonEmptyLineList(input).flatMap((line) => {
    const [ref, hash] = line.split(" ");
    return ref && hash ? [{ ref, hash }] : [];
  });
}

function toGitCommandError(
  input: Pick<ExecuteGitInput, "operation" | "cwd" | "args">,
  detail: string,
) {
  return (cause: unknown) =>
    Schema.is(GitCommandError)(cause)
      ? cause
      : new GitCommandError({
          operation: input.operation,
          command: commandLabel(input.args),
          cwd: input.cwd,
          detail: `${cause instanceof Error && cause.message.length > 0 ? cause.message : "Unknown error"} - ${detail}`,
          ...(cause !== undefined ? { cause } : {}),
        });
}

interface Trace2Monitor {
  readonly env: NodeJS.ProcessEnv;
  readonly flush: Effect.Effect<void, never>;
}

function trace2ChildKey(record: Record<string, unknown>): string | null {
  const childId = record.child_id;
  if (typeof childId === "number" || typeof childId === "string") {
    return String(childId);
  }
  const hookName = record.hook_name;
  return typeof hookName === "string" && hookName.trim().length > 0 ? hookName.trim() : null;
}

const Trace2Record = Schema.Record(Schema.String, Schema.Unknown);

const createTrace2Monitor = Effect.fn(function* (
  input: Pick<ExecuteGitInput, "operation" | "cwd" | "args">,
  progress: ExecuteGitProgress | undefined,
): Effect.fn.Return<
  Trace2Monitor,
  PlatformError.PlatformError,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> {
  if (!progress?.onHookStarted && !progress?.onHookFinished) {
    return {
      env: {},
      flush: Effect.void,
    };
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const traceFilePath = yield* fs.makeTempFileScoped({
    prefix: `synara-git-trace2-${process.pid}-`,
    suffix: ".json",
  });
  const hookStartByChildKey = new Map<string, { hookName: string; startedAtMs: number }>();
  const traceTailState = yield* Ref.make<TraceTailState>({
    processedBytes: 0,
    remainder: new Uint8Array(0),
  });
  const traceDecoder = new TextDecoder();

  const handleTraceLine = (line: string) =>
    Effect.gen(function* () {
      const trimmedLine = line.trim();
      if (trimmedLine.length === 0) {
        return;
      }

      const traceRecord = decodeJsonResult(Trace2Record)(trimmedLine);
      if (Result.isFailure(traceRecord)) {
        yield* Effect.logDebug(
          `GitCore.trace2: failed to parse trace line for ${commandLabel(input.args)} in ${input.cwd}`,
          traceRecord.failure,
        );
        return;
      }

      if (traceRecord.success.child_class !== "hook") {
        return;
      }

      const event = traceRecord.success.event;
      const childKey = trace2ChildKey(traceRecord.success);
      if (childKey === null) {
        return;
      }
      const started = hookStartByChildKey.get(childKey);
      const hookNameFromEvent =
        typeof traceRecord.success.hook_name === "string"
          ? traceRecord.success.hook_name.trim()
          : "";
      const hookName = hookNameFromEvent.length > 0 ? hookNameFromEvent : (started?.hookName ?? "");
      if (hookName.length === 0) {
        return;
      }

      if (event === "child_start") {
        hookStartByChildKey.set(childKey, { hookName, startedAtMs: Date.now() });
        if (progress.onHookStarted) {
          yield* progress.onHookStarted(hookName);
        }
        return;
      }

      if (event === "child_exit") {
        hookStartByChildKey.delete(childKey);
        if (progress.onHookFinished) {
          const code = traceRecord.success.code;
          yield* progress.onHookFinished({
            hookName: started?.hookName ?? hookName,
            exitCode: typeof code === "number" && Number.isInteger(code) ? code : null,
            durationMs: started ? Math.max(0, Date.now() - started.startedAtMs) : null,
          });
        }
      }
    });

  const deltaMutex = yield* Semaphore.make(1);
  // Tail the file from the last consumed byte instead of re-reading it whole
  // on every watch event: the trace only grows while git and its hooks run, so
  // whole-file reads made the tail quadratic in the trace size.
  const readTraceDelta = deltaMutex.withPermit(
    Effect.gen(function* () {
      const { processedBytes } = yield* Ref.get(traceTailState);
      const appended = yield* Stream.runFold(
        fs.stream(traceFilePath, { offset: processedBytes }),
        () => new Uint8Array(0),
        concatBytes,
      );
      if (appended.length === 0) {
        return;
      }
      yield* Effect.uninterruptible(
        Ref.modify(traceTailState, ({ processedBytes: consumed, remainder }) => {
          const combined = concatBytes(remainder, appended);
          const lastNewline = combined.lastIndexOf(NEWLINE_BYTE);
          if (lastNewline === -1) {
            return [[], { processedBytes: consumed + appended.length, remainder: combined }];
          }
          const lines = traceDecoder
            .decode(combined.subarray(0, lastNewline))
            .split("\n")
            .map((line) => line.replace(/\r$/, ""));
          return [
            lines,
            {
              processedBytes: consumed + appended.length,
              remainder: combined.slice(lastNewline + 1),
            },
          ];
        }).pipe(
          Effect.flatMap((lines) => Effect.forEach(lines, handleTraceLine, { discard: true })),
        ),
      );
    }).pipe(Effect.ignore({ log: true })),
  );
  const traceFileName = path.basename(traceFilePath);
  yield* Stream.runForEach(fs.watch(traceFilePath), (event) => {
    const eventPath = event.path;
    const isTargetTraceEvent =
      eventPath === traceFilePath ||
      eventPath === traceFileName ||
      path.basename(eventPath) === traceFileName;
    if (!isTargetTraceEvent) return Effect.void;
    return readTraceDelta;
  }).pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* readTraceDelta;
      const finalLine = yield* Ref.modify(traceTailState, ({ processedBytes, remainder }) => [
        traceDecoder.decode(remainder).trim(),
        {
          processedBytes,
          remainder: new Uint8Array(0),
        },
      ]);
      if (finalLine.length > 0) {
        yield* handleTraceLine(finalLine);
      }
    }),
  );

  return {
    env: {
      GIT_TRACE2_EVENT: traceFilePath,
    },
    flush: readTraceDelta,
  };
});

export interface CollectedGitOutput {
  readonly text: string;
  readonly truncated: boolean;
}

export const collectGitOutput = Effect.fn(function* <E>(
  input: Pick<ExecuteGitInput, "operation" | "cwd" | "args">,
  stream: Stream.Stream<Uint8Array, E>,
  maxOutputBytes: number,
  onLine: ((line: string) => Effect.Effect<void, never>) | undefined,
  outputMode: "error" | "truncate",
  lineDelimiter: "\n" | "\0" = "\n",
): Effect.fn.Return<CollectedGitOutput, GitCommandError> {
  const decoder = new TextDecoder();
  let receivedBytes = 0;
  let retainedBytes = 0;
  let text = "";
  let lineBuffer = "";
  let truncated = false;
  let retainedPrefixComplete = false;
  const findSeparator = () =>
    lineDelimiter === "\0" ? lineBuffer.indexOf("\0") : lineBuffer.search(/[\r\n]/);

  const appendRetainedPrefix = (decoded: string) => {
    if (retainedPrefixComplete || decoded.length === 0) return;
    const decodedBytes = Buffer.byteLength(decoded, "utf8");
    const remainingBytes = maxOutputBytes - retainedBytes;
    const retained =
      decodedBytes <= remainingBytes ? decoded : truncateUtf8Prefix(decoded, remainingBytes);
    const appendedBytes = retained === decoded ? decodedBytes : Buffer.byteLength(retained, "utf8");
    text += retained;
    retainedBytes += appendedBytes;
    if (appendedBytes < decodedBytes) {
      retainedPrefixComplete = true;
      truncated = true;
    }
  };

  const emitCompleteLines = (flush: boolean) =>
    Effect.gen(function* () {
      let separatorIndex = findSeparator();
      while (separatorIndex >= 0) {
        const line = lineBuffer.slice(0, separatorIndex);
        const separatorWidth =
          lineDelimiter !== "\0" &&
          lineBuffer[separatorIndex] === "\r" &&
          lineBuffer[separatorIndex + 1] === "\n"
            ? 2
            : 1;
        lineBuffer = lineBuffer.slice(separatorIndex + separatorWidth);
        if (line.length > 0 && onLine) {
          yield* onLine(line);
        }
        separatorIndex = findSeparator();
      }

      if (flush) {
        const trailing = lineDelimiter === "\0" ? lineBuffer : lineBuffer.replace(/\r$/, "");
        lineBuffer = "";
        if (trailing.length > 0 && onLine) {
          yield* onLine(trailing);
        }
      }
    });

  yield* Stream.runForEach(stream, (chunk) =>
    Effect.gen(function* () {
      receivedBytes += chunk.byteLength;
      if (receivedBytes > maxOutputBytes) {
        truncated = true;
        if (outputMode === "error") {
          return yield* new GitCommandError({
            operation: input.operation,
            command: commandLabel(input.args),
            cwd: input.cwd,
            detail: `${commandLabel(input.args)} output exceeded ${maxOutputBytes} bytes and was truncated.`,
          });
        }
      }
      // Once the retained UTF-8 prefix is complete, keep draining the pipe so
      // the child can exit promptly, but skip decoding when no listener needs it.
      if (outputMode === "truncate" && retainedPrefixComplete && !onLine) {
        return;
      }
      const decoded = decoder.decode(chunk, { stream: true });
      appendRetainedPrefix(decoded);
      lineBuffer += decoded;
      yield* emitCompleteLines(false);
      if (outputMode === "truncate" && lineBuffer.length > maxOutputBytes) {
        lineBuffer = lineBuffer.slice(-maxOutputBytes);
      }
    }),
  ).pipe(Effect.mapError(toGitCommandError(input, "output stream failed.")));

  const remainder = decoder.decode();
  appendRetainedPrefix(remainder);
  lineBuffer += remainder;
  yield* emitCompleteLines(true);
  return { text, truncated };
});

// Keep binary Git output out of UTF-8 logs and stop the process at the disk budget.
const spoolGitOutput = (
  input: Pick<ExecuteGitInput, "operation" | "cwd" | "args">,
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  fileSystem: FileSystem.FileSystem,
  file: NonNullable<ExecuteGitInput["stdoutFile"]>,
) =>
  Effect.suspend(() => {
    let bytes = 0;
    return stream.pipe(
      Stream.tap((chunk) => {
        bytes += chunk.byteLength;
        return bytes <= file.maxBytes
          ? Effect.void
          : Effect.fail(new Error(`Git output exceeded ${file.maxBytes} bytes.`));
      }),
      Stream.run(fileSystem.sink(file.path, { flag: "wx", mode: 0o600 })),
      Effect.mapError(toGitCommandError(input, "could not write bounded binary output.")),
      Effect.as({ text: "", truncated: false }),
    );
  });

export const makeGitCore = (options?: { executeOverride?: GitCoreShape["execute"] }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { worktreesDir } = yield* ServerConfig;
    const statusRefreshScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
      Scope.close(scope, Exit.void),
    );

    const buildGeneratedDetachedWorktreePath = () =>
      Effect.gen(function* () {
        // Keep auto-generated detached worktrees short and opaque so the
        // filesystem path stays stable-looking regardless of the source ref.
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const shortId = randomUUID().replace(/-/g, "").slice(0, 4);
          const candidateParent = path.join(worktreesDir, shortId);
          const candidatePath = path.join(candidateParent, AUTO_DETACHED_WORKTREE_DIRNAME);
          if (yield* fileSystem.exists(candidatePath)) {
            continue;
          }
          yield* fileSystem.makeDirectory(candidateParent, { recursive: true });
          return candidatePath;
        }

        const fallbackId = randomUUID().replace(/-/g, "");
        const fallbackParent = path.join(worktreesDir, fallbackId);
        yield* fileSystem.makeDirectory(fallbackParent, { recursive: true });
        return path.join(fallbackParent, AUTO_DETACHED_WORKTREE_DIRNAME);
      });

    let execute: GitCoreShape["execute"];

    if (options?.executeOverride) {
      execute = options.executeOverride;
    } else {
      const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      execute = Effect.fnUntraced(function* (input) {
        const commandInput = {
          ...input,
          args: [...input.args],
        } as const;
        const timeoutMs = input.timeoutMs === null ? null : (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
        const outputMode = input.outputMode ?? "error";

        const commandEffect = Effect.gen(function* () {
          const trace2Monitor = yield* createTrace2Monitor(commandInput, input.progress).pipe(
            Effect.provideService(Path.Path, path),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.mapError(toGitCommandError(commandInput, "failed to create trace2 monitor.")),
          );
          const child = yield* commandSpawner
            .spawn(
              makeEffectProcessCommand("git", commandInput.args, {
                cwd: commandInput.cwd,
                env: {
                  ...process.env,
                  ...input.env,
                  ...trace2Monitor.env,
                },
                ...(commandInput.stdin === undefined
                  ? {}
                  : {
                      stdin: {
                        stream:
                          typeof commandInput.stdin === "string"
                            ? Stream.make(new TextEncoder().encode(commandInput.stdin))
                            : commandInput.stdin instanceof Uint8Array
                              ? Stream.make(commandInput.stdin)
                              : fileSystem.stream(commandInput.stdin.file),
                      },
                    }),
              }),
            )
            .pipe(Effect.mapError(toGitCommandError(commandInput, "failed to spawn.")));
          // Keep cancellation ownership explicit even though spawn is already
          // Scope-bound: an RPC interruption closes this Scope and kills the child
          // before execute settles. The spawner's own finalizer safely handles the
          // second cleanup attempt.
          yield* Effect.addFinalizer(() => child.kill().pipe(Effect.ignore));

          const [stdoutResult, stderrResult, exitCode] = yield* Effect.all(
            [
              input.stdoutFile
                ? spoolGitOutput(commandInput, child.stdout, fileSystem, input.stdoutFile)
                : collectGitOutput(
                    commandInput,
                    child.stdout,
                    maxOutputBytes,
                    input.progress?.onStdoutLine,
                    outputMode,
                    input.progress?.stdoutLineDelimiter,
                  ),
              collectGitOutput(
                commandInput,
                child.stderr,
                maxOutputBytes,
                input.progress?.onStderrLine,
                outputMode,
              ),
              child.exitCode.pipe(
                Effect.map((value) => Number(value)),
                Effect.mapError(toGitCommandError(commandInput, "failed to report exit code.")),
              ),
            ],
            { concurrency: "unbounded" },
          );
          yield* trace2Monitor.flush;

          if (!input.allowNonZeroExit && exitCode !== 0) {
            const trimmedStderr = stderrResult.text.trim();
            return yield* new GitCommandError({
              operation: commandInput.operation,
              command: commandLabel(commandInput.args),
              cwd: commandInput.cwd,
              detail:
                trimmedStderr.length > 0
                  ? `${commandLabel(commandInput.args)} failed: ${trimmedStderr}`
                  : `${commandLabel(commandInput.args)} failed with code ${exitCode}.`,
            });
          }

          return {
            code: exitCode,
            stdout: stdoutResult.text,
            stderr: stderrResult.text,
            stdoutTruncated: stdoutResult.truncated,
            stderrTruncated: stderrResult.truncated,
          } satisfies ExecuteGitResult;
        });

        if (timeoutMs === null) {
          return yield* commandEffect.pipe(Effect.scoped);
        }
        return yield* commandEffect.pipe(
          Effect.scoped,
          Effect.timeoutOption(timeoutMs),
          Effect.flatMap((result) =>
            Option.match(result, {
              onNone: () =>
                Effect.fail(
                  new GitCommandError({
                    operation: commandInput.operation,
                    command: commandLabel(commandInput.args),
                    cwd: commandInput.cwd,
                    detail: `${commandLabel(commandInput.args)} timed out.`,
                  }),
                ),
              onSome: Effect.succeed,
            }),
          ),
        );
      });
    }

    const executeWithoutAdmission = execute;
    const prepareCommandInput = (input: ExecuteGitInput): ExecuteGitInput => {
      const subcommand = gitSubcommand(input.args);
      return {
        ...input,
        args: [...input.args],
        ...(subcommand === "push" ||
        subcommand === "fetch" ||
        subcommand === "pull" ||
        subcommand === "clone"
          ? { env: { ...input.env, GIT_TERMINAL_PROMPT: "0" } }
          : {}),
      };
    };
    execute = (input) =>
      Effect.suspend(() => {
        const commandInput = prepareCommandInput(input);
        return withGitCommandAdmission(
          commandInput,
          Effect.suspend(() => executeWithoutAdmission(commandInput)),
        );
      });
    const tryExecute = (input: ExecuteGitInput) =>
      Effect.suspend(() => {
        const commandInput = prepareCommandInput(input);
        return tryWithGitCommandAdmission(
          commandInput,
          Effect.suspend(() => executeWithoutAdmission(commandInput)),
        );
      });

    const executeGit = (
      operation: string,
      cwd: string,
      args: readonly string[],
      options: ExecuteGitOptions = {},
    ): Effect.Effect<ExecuteGitResult, GitCommandError> =>
      execute({
        operation,
        cwd,
        args,
        allowNonZeroExit: true,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(options.progress ? { progress: options.progress } : {}),
        ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
        ...(options.outputMode !== undefined ? { outputMode: options.outputMode } : {}),
        ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      }).pipe(
        Effect.flatMap((result) => {
          if (options.allowNonZeroExit || result.code === 0) {
            return Effect.succeed(result);
          }
          const stderr = result.stderr.trim();
          if (stderr.length > 0) {
            return Effect.fail(createGitCommandError(operation, cwd, args, stderr));
          }
          if (options.fallbackErrorMessage) {
            return Effect.fail(
              createGitCommandError(operation, cwd, args, options.fallbackErrorMessage),
            );
          }
          return Effect.fail(
            createGitCommandError(
              operation,
              cwd,
              args,
              `${commandLabel(args)} failed: code=${result.code ?? "null"}`,
            ),
          );
        }),
      );

    const runGit = (
      operation: string,
      cwd: string,
      args: readonly string[],
      allowNonZeroExit = false,
    ): Effect.Effect<void, GitCommandError> =>
      executeGit(operation, cwd, args, { allowNonZeroExit }).pipe(Effect.asVoid);

    const runGitStdout = (
      operation: string,
      cwd: string,
      args: readonly string[],
      allowNonZeroExit = false,
    ): Effect.Effect<string, GitCommandError> =>
      executeGit(operation, cwd, args, { allowNonZeroExit }).pipe(
        Effect.map((result) => result.stdout),
      );

    // Status must enumerate all file metadata for the UI. Stream NUL records
    // past the diagnostic capture limit; never use this for patches or blobs.
    const runGitNulMetadata = (
      operation: string,
      cwd: string,
      args: readonly string[],
      options: ExecuteGitOptions = {},
    ) =>
      Effect.gen(function* () {
        const records: string[] = [];
        yield* executeGit(operation, cwd, args, {
          outputMode: "truncate",
          ...options,
          progress: {
            stdoutLineDelimiter: "\0",
            onStdoutLine: (record) =>
              Effect.sync(() => {
                records.push(record);
              }),
          },
        });
        return records.join("\0");
      });

    const repositoryMutationLocks = new Map<string, Semaphore.Semaphore>();
    const repositoryMutationCounts = new Map<string, number>();
    const repositoryMutationMapLock = yield* Semaphore.make(1);
    const resolveRepositoryMutationKey = (cwd: string) =>
      executeGit("GitCore.withMutation.commonDir", cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]).pipe(
        Effect.map((result) => result.stdout.trim()),
        Effect.flatMap((commonDir) =>
          Effect.tryPromise(() => nodeFs.realpath(nodePath.resolve(cwd, commonDir))),
        ),
        Effect.catch(() =>
          Effect.tryPromise(() => nodeFs.realpath(cwd)).pipe(
            Effect.catch(() => Effect.succeed(nodePath.resolve(cwd))),
          ),
        ),
      );
    const withMutation: GitCoreShape["withMutation"] = (cwd, effect) =>
      Effect.gen(function* () {
        const key = yield* resolveRepositoryMutationKey(cwd);
        const lock = yield* repositoryMutationMapLock.withPermit(
          Effect.gen(function* () {
            const count = repositoryMutationCounts.get(key) ?? 0;
            if (count >= MAX_QUEUED_REPOSITORY_MUTATIONS) {
              return yield* new GitCommandError({
                operation: "GitCore.withMutation",
                command: "repository mutation queue",
                cwd,
                detail: "Repository mutation queue is full.",
              });
            }
            let existing = repositoryMutationLocks.get(key);
            if (!existing) {
              existing = yield* Semaphore.make(1);
              repositoryMutationLocks.set(key, existing);
            }
            repositoryMutationCounts.set(key, count + 1);
            return existing;
          }),
        );
        return yield* lock.withPermit(effect).pipe(
          Effect.ensuring(
            repositoryMutationMapLock.withPermit(
              Effect.sync(() => {
                const remaining = (repositoryMutationCounts.get(key) ?? 1) - 1;
                if (remaining <= 0) {
                  repositoryMutationCounts.delete(key);
                  repositoryMutationLocks.delete(key);
                } else {
                  repositoryMutationCounts.set(key, remaining);
                }
              }),
            ),
          ),
        );
      });

    const readMoveAwareWorkingTreeSummary = (
      cwd: string,
    ): Effect.Effect<WorkingTreeStatSummary | null, never> =>
      Effect.scoped(
        Effect.gen(function* () {
          const indexPathRaw = yield* runGitStdout(
            "GitCore.statusDetails.moveAwareIndexPath",
            cwd,
            ["rev-parse", "--git-path", "index"],
          ).pipe(Effect.map((stdout) => stdout.trim()));
          if (indexPathRaw.length === 0) {
            return null;
          }

          const tempIndexDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: `synara-git-status-index-${process.pid}-`,
          });
          const tempIndexPath = nodePath.join(tempIndexDir, "index");
          yield* Effect.tryPromise(() =>
            nodeFs.copyFile(resolveGitPath(cwd, indexPathRaw), tempIndexPath),
          ).pipe(
            Effect.catch((cause) =>
              hasNodeErrorCode(cause, "ENOENT") ? Effect.void : Effect.fail(cause),
            ),
          );

          const tempIndexEnv = { GIT_INDEX_FILE: tempIndexPath };
          // Stage into a copied index only; this lets Git detect directory refactors
          // without touching the user's real staging area.
          yield* executeGit(
            "GitCore.statusDetails.moveAwareAddAll",
            cwd,
            ["add", "-A", "--", ":/"],
            {
              env: tempIndexEnv,
              timeoutMs: MOVE_AWARE_WORKING_TREE_STATUS_TIMEOUT_MS,
              fallbackErrorMessage: "git add -A failed while summarizing working tree status",
            },
          );

          const numstatStdout = yield* runGitNulMetadata(
            "GitCore.statusDetails.moveAwareNumstat",
            cwd,
            ["diff", "--cached", "--numstat", "-z", "--find-renames"],
            {
              env: tempIndexEnv,
              allowNonZeroExit: true,
              timeoutMs: MOVE_AWARE_WORKING_TREE_STATUS_TIMEOUT_MS,
            },
          );

          return summarizeGitNumstatOutputs([numstatStdout]);
        }),
      ).pipe(
        Effect.catch((cause) =>
          Effect.logDebug(
            "GitCore.statusDetails: move-aware working tree summary failed",
            cause,
          ).pipe(Effect.as(null)),
        ),
      );

    const listStashEntries = (
      operation: string,
      cwd: string,
    ): Effect.Effect<StashEntry[], GitCommandError> =>
      executeGit(operation, cwd, ["stash", "list", "--format=%gd %H"], {
        timeoutMs: 10_000,
      }).pipe(Effect.map((result) => parseStashEntries(result.stdout)));

    const dropStashByHash = (cwd: string, hash: string): Effect.Effect<void, GitCommandError> =>
      Effect.gen(function* () {
        const entries = yield* listStashEntries("GitCore.dropStashByHash.list", cwd);
        const entry = entries.find((candidate) => candidate.hash === hash);
        if (!entry) return;
        yield* executeGit("GitCore.dropStashByHash.drop", cwd, ["stash", "drop", entry.ref], {
          timeoutMs: 10_000,
          fallbackErrorMessage: "git stash drop failed",
        });
      });

    const branchExists = (cwd: string, branch: string): Effect.Effect<boolean, GitCommandError> =>
      executeGit(
        "GitCore.branchExists",
        cwd,
        ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
        {
          allowNonZeroExit: true,
          timeoutMs: 5_000,
        },
      ).pipe(Effect.map((result) => result.code === 0));

    const resolveAvailableBranchName = (
      cwd: string,
      desiredBranch: string,
    ): Effect.Effect<string, GitCommandError> =>
      Effect.gen(function* () {
        const isDesiredTaken = yield* branchExists(cwd, desiredBranch);
        if (!isDesiredTaken) {
          return desiredBranch;
        }

        for (let suffix = 1; suffix <= 100; suffix += 1) {
          const candidate = `${desiredBranch}-${suffix}`;
          const isCandidateTaken = yield* branchExists(cwd, candidate);
          if (!isCandidateTaken) {
            return candidate;
          }
        }

        return yield* createGitCommandError(
          "GitCore.renameBranch",
          cwd,
          ["branch", "-m", "--", desiredBranch],
          `Could not find an available branch name for '${desiredBranch}'.`,
        );
      });

    const resolveCurrentUpstream = (
      cwd: string,
      immediate = false,
    ): Effect.Effect<
      { upstreamRef: string; remoteName: string; upstreamBranch: string } | null,
      GitCommandError
    > =>
      Effect.gen(function* () {
        const args = ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"];
        const upstreamRef = yield* (
          immediate
            ? tryExecute({
                operation: "GitCore.resolveCurrentUpstream",
                cwd,
                args,
                allowNonZeroExit: true,
              }).pipe(Effect.map((result) => (Option.isSome(result) ? result.value.stdout : "")))
            : runGitStdout("GitCore.resolveCurrentUpstream", cwd, args, true)
        ).pipe(Effect.map((stdout) => stdout.trim()));

        if (upstreamRef.length === 0 || upstreamRef === "@{upstream}") {
          return null;
        }

        const separatorIndex = upstreamRef.indexOf("/");
        if (separatorIndex <= 0) {
          return null;
        }
        const remoteName = upstreamRef.slice(0, separatorIndex);
        const upstreamBranch = upstreamRef.slice(separatorIndex + 1);
        if (remoteName.length === 0 || upstreamBranch.length === 0) {
          return null;
        }

        return {
          upstreamRef,
          remoteName,
          upstreamBranch,
        };
      });

    const fetchUpstreamRefForStatus = (
      cwd: string,
      upstream: { upstreamRef: string; remoteName: string; upstreamBranch: string },
    ): Effect.Effect<StatusUpstreamRefreshResult, GitCommandError> => {
      const refspec = `+refs/heads/${upstream.upstreamBranch}:refs/remotes/${upstream.upstreamRef}`;
      // Explicit remote-tracking refs are sufficient for status. FETCH_HEAD
      // belongs to user fetch workflows that may still be resolving its commit.
      const args = [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        upstream.remoteName,
        refspec,
      ];
      return tryExecute({
        operation: "GitCore.fetchUpstreamRefForStatus",
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs: Duration.toMillis(STATUS_UPSTREAM_REFRESH_TIMEOUT),
      }).pipe(
        Effect.flatMap((result) => {
          if (Option.isNone(result)) return Effect.succeed("skipped" as const);
          if (result.value.code === 0) return Effect.succeed("refreshed" as const);
          return Effect.fail(
            createGitCommandError(
              "GitCore.fetchUpstreamRefForStatus",
              cwd,
              args,
              result.value.stderr.trim() ||
                `${commandLabel(args)} failed: code=${result.value.code}`,
            ),
          );
        }),
      );
    };

    const upstreamRefreshPolicy = makeStatusUpstreamRefreshCacheTimeToLive();

    const statusUpstreamRefreshCache = yield* Cache.makeWith({
      capacity: STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY,
      lookup: (cacheKey: StatusUpstreamRefreshCacheKey) =>
        fetchUpstreamRefForStatus(cacheKey.cwd, {
          upstreamRef: cacheKey.upstreamRef,
          remoteName: cacheKey.remoteName,
          upstreamBranch: cacheKey.upstreamBranch,
        }).pipe(
          Effect.catch((cause) => {
            const failures = upstreamRefreshPolicy.getFailureCount(cacheKey);
            const logFields = {
              cause,
              cwd: cacheKey.cwd,
              remoteName: cacheKey.remoteName,
              upstreamBranch: cacheKey.upstreamBranch,
            };
            const log =
              failures === 0
                ? Effect.logWarning(
                    "Git status upstream refresh failed; retry is temporarily paused",
                    logFields,
                  )
                : Effect.logDebug(
                    "Git status upstream refresh failed again; backing off",
                    logFields,
                  );
            return log.pipe(Effect.as("failed" as const));
          }),
        ),
      // Keep successful refreshes warm; cache failures with exponential backoff
      // per upstream so unreachable remotes do not re-fetch on every git.status.
      timeToLive: upstreamRefreshPolicy.timeToLive,
    });

    const refreshStatusUpstreamIfStale = (cwd: string): Effect.Effect<void, GitCommandError> =>
      Effect.gen(function* () {
        const upstream = yield* resolveCurrentUpstream(cwd, true);
        if (!upstream) return;
        yield* Cache.get(
          statusUpstreamRefreshCache,
          new StatusUpstreamRefreshCacheKey({
            cwd,
            upstreamRef: upstream.upstreamRef,
            remoteName: upstream.remoteName,
            upstreamBranch: upstream.upstreamBranch,
          }),
        );
      });

    const scheduleStatusUpstreamRefresh = (cwd: string) =>
      refreshStatusUpstreamIfStale(cwd).pipe(
        Effect.catchIf(isMissingGitCwdError, () => Effect.void),
        Effect.ignoreCause({ log: true }),
        Effect.forkIn(statusRefreshScope),
        Effect.asVoid,
      );

    const resolveDefaultBranchName = (
      cwd: string,
      remoteName: string,
    ): Effect.Effect<string | null, GitCommandError> =>
      executeGit(
        "GitCore.resolveDefaultBranchName",
        cwd,
        ["symbolic-ref", `refs/remotes/${remoteName}/HEAD`],
        { allowNonZeroExit: true },
      ).pipe(
        Effect.map((result) => {
          if (result.code !== 0) {
            return null;
          }
          return parseDefaultBranchFromRemoteHeadRef(result.stdout, remoteName);
        }),
      );

    const remoteBranchExists = (
      cwd: string,
      remoteName: string,
      branch: string,
    ): Effect.Effect<boolean, GitCommandError> =>
      executeGit(
        "GitCore.remoteBranchExists",
        cwd,
        ["show-ref", "--verify", "--quiet", `refs/remotes/${remoteName}/${branch}`],
        {
          allowNonZeroExit: true,
        },
      ).pipe(Effect.map((result) => result.code === 0));

    const originRemoteExists = (cwd: string): Effect.Effect<boolean, GitCommandError> =>
      executeGit("GitCore.originRemoteExists", cwd, ["remote", "get-url", "origin"], {
        allowNonZeroExit: true,
      }).pipe(Effect.map((result) => result.code === 0));

    const listRemoteNames = (cwd: string): Effect.Effect<ReadonlyArray<string>, GitCommandError> =>
      runGitStdout("GitCore.listRemoteNames", cwd, ["remote"]).pipe(
        Effect.map((stdout) => parseRemoteNames(stdout).toReversed()),
      );

    const resolvePrimaryRemoteName = (cwd: string): Effect.Effect<string, GitCommandError> =>
      Effect.gen(function* () {
        if (yield* originRemoteExists(cwd)) {
          return "origin";
        }
        const remotes = yield* listRemoteNames(cwd);
        const [firstRemote] = remotes;
        if (firstRemote) {
          return firstRemote;
        }
        return yield* createGitCommandError(
          "GitCore.resolvePrimaryRemoteName",
          cwd,
          ["remote"],
          "No git remote is configured for this repository.",
        );
      });

    const resolvePushRemoteName = (
      cwd: string,
      branch: string,
    ): Effect.Effect<string | null, GitCommandError> =>
      Effect.gen(function* () {
        const branchPushRemote = yield* runGitStdout(
          "GitCore.resolvePushRemoteName.branchPushRemote",
          cwd,
          ["config", "--get", `branch.${branch}.pushRemote`],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim()));
        if (branchPushRemote.length > 0) {
          return branchPushRemote;
        }

        const pushDefaultRemote = yield* runGitStdout(
          "GitCore.resolvePushRemoteName.remotePushDefault",
          cwd,
          ["config", "--get", "remote.pushDefault"],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim()));
        if (pushDefaultRemote.length > 0) {
          return pushDefaultRemote;
        }

        return yield* resolvePrimaryRemoteName(cwd).pipe(Effect.catch(() => Effect.succeed(null)));
      });

    const ensureRemote: GitCoreShape["ensureRemote"] = (input) =>
      Effect.gen(function* () {
        const preferredName = sanitizeRemoteName(input.preferredName);
        const normalizedTargetUrl = normalizeRemoteUrl(input.url);
        const remoteFetchUrls = yield* runGitStdout(
          "GitCore.ensureRemote.listRemoteUrls",
          input.cwd,
          ["remote", "-v"],
        ).pipe(Effect.map((stdout) => parseRemoteFetchUrls(stdout)));

        for (const [remoteName, remoteUrl] of remoteFetchUrls.entries()) {
          if (normalizeRemoteUrl(remoteUrl) === normalizedTargetUrl) {
            return remoteName;
          }
        }

        let remoteName = preferredName;
        let suffix = 1;
        while (remoteFetchUrls.has(remoteName)) {
          remoteName = `${preferredName}-${suffix}`;
          suffix += 1;
        }

        yield* runGit("GitCore.ensureRemote.add", input.cwd, [
          "remote",
          "add",
          remoteName,
          input.url,
        ]);
        return remoteName;
      });

    const resolveBaseBranchForNoUpstream = (
      cwd: string,
      branch: string,
    ): Effect.Effect<string | null, GitCommandError> =>
      Effect.gen(function* () {
        const configuredBaseBranch = yield* runGitStdout(
          "GitCore.resolveBaseBranchForNoUpstream.config",
          cwd,
          ["config", "--get", `branch.${branch}.gh-merge-base`],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim()));

        const primaryRemoteName = yield* resolvePrimaryRemoteName(cwd).pipe(
          Effect.catch(() => Effect.succeed(null)),
        );
        const defaultBranch =
          primaryRemoteName === null
            ? null
            : yield* resolveDefaultBranchName(cwd, primaryRemoteName);
        const candidates = [
          configuredBaseBranch.length > 0 ? configuredBaseBranch : null,
          defaultBranch,
          ...DEFAULT_BASE_BRANCH_CANDIDATES,
        ];

        for (const candidate of candidates) {
          if (!candidate) {
            continue;
          }

          const remotePrefix =
            primaryRemoteName && primaryRemoteName !== "origin" ? `${primaryRemoteName}/` : null;
          const normalizedCandidate = candidate.startsWith("origin/")
            ? candidate.slice("origin/".length)
            : remotePrefix && candidate.startsWith(remotePrefix)
              ? candidate.slice(remotePrefix.length)
              : candidate;
          if (normalizedCandidate.length === 0 || normalizedCandidate === branch) {
            continue;
          }

          if (yield* branchExists(cwd, normalizedCandidate)) {
            return normalizedCandidate;
          }

          if (
            primaryRemoteName &&
            (yield* remoteBranchExists(cwd, primaryRemoteName, normalizedCandidate))
          ) {
            return `${primaryRemoteName}/${normalizedCandidate}`;
          }
        }

        return null;
      });

    const computeAheadCountAgainstBase = (
      cwd: string,
      branch: string,
    ): Effect.Effect<number, GitCommandError> =>
      Effect.gen(function* () {
        const baseBranch = yield* resolveBaseBranchForNoUpstream(cwd, branch);
        if (!baseBranch) {
          return 0;
        }

        const result = yield* executeGit(
          "GitCore.computeAheadCountAgainstBase",
          cwd,
          ["rev-list", "--count", `${baseBranch}..HEAD`],
          { allowNonZeroExit: true },
        );
        if (result.code !== 0) {
          return 0;
        }

        const parsed = Number.parseInt(result.stdout.trim(), 10);
        return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
      });

    const readBranchRecencyAndDates = (
      cwd: string,
    ): Effect.Effect<
      { recency: Map<string, number>; dates: Map<string, string>; tips: Map<string, string> },
      GitCommandError
    > =>
      Effect.gen(function* () {
        const branchRecency = yield* executeGit(
          "GitCore.readBranchRecency",
          cwd,
          [
            "for-each-ref",
            "--format=%(refname:short)%09%(committerdate:unix)%09%(committerdate:iso-strict)%09%(objectname)",
            "refs/heads",
            "refs/remotes",
          ],
          {
            timeoutMs: 15_000,
            allowNonZeroExit: true,
          },
        );

        const branchLastCommit = new Map<string, number>();
        const branchLastCommitAt = new Map<string, string>();
        const branchTips = new Map<string, string>();
        if (branchRecency.code !== 0) {
          return { recency: branchLastCommit, dates: branchLastCommitAt, tips: branchTips };
        }

        for (const line of branchRecency.stdout.split("\n")) {
          if (line.length === 0) {
            continue;
          }
          const [name, lastCommitRaw, lastCommitAtRaw, tipRaw] = line.split("\t");
          if (!name) {
            continue;
          }
          const lastCommit = Number.parseInt(lastCommitRaw ?? "0", 10);
          branchLastCommit.set(name, Number.isFinite(lastCommit) ? lastCommit : 0);
          // Ref names cannot contain tabs, but a trailing empty column still needs trimming.
          const lastCommitAt = lastCommitAtRaw?.trim();
          if (lastCommitAt && lastCommitAt.length > 0) {
            branchLastCommitAt.set(name, lastCommitAt);
          }
          const tip = tipRaw?.trim();
          if (tip && tip.length > 0) branchTips.set(name, tip);
        }

        return { recency: branchLastCommit, dates: branchLastCommitAt, tips: branchTips };
      });

    /** Local branch name → the remote its configured upstream tracks, when any. */
    const readBranchUpstreamRemotes = (
      cwd: string,
    ): Effect.Effect<Map<string, string>, GitCommandError> =>
      Effect.gen(function* () {
        const result = yield* executeGit(
          "GitCore.readBranchUpstreamRemotes",
          cwd,
          ["for-each-ref", "--format=%(refname:short)%09%(upstream:remotename)", "refs/heads"],
          {
            timeoutMs: 15_000,
            allowNonZeroExit: true,
          },
        );

        const upstreamRemotes = new Map<string, string>();
        if (result.code !== 0) {
          return upstreamRemotes;
        }

        for (const line of result.stdout.split("\n")) {
          if (line.length === 0) {
            continue;
          }
          const [name, remoteName] = line.split("\t");
          // `.` means the upstream is a local branch, not a remote; it must not become a
          // push target.
          if (name && remoteName && remoteName.length > 0 && remoteName !== ".") {
            upstreamRemotes.set(name, remoteName);
          }
        }

        return upstreamRemotes;
      });

    const readStatusDetails = (
      cwd: string,
      refreshUpstream: boolean,
      options: { readonly includeRepoMetadata?: boolean } = {},
    ) =>
      Effect.gen(function* () {
        const includeRepoMetadata = options.includeRepoMetadata ?? true;
        const operation = "GitCore.statusDetails.isInsideWorkTree";
        const args = ["rev-parse", "--is-inside-work-tree"] as const;
        const isInsideWorkTree = yield* executeGit(operation, cwd, args, {
          allowNonZeroExit: true,
          timeoutMs: 5_000,
        }).pipe(
          Effect.flatMap((result) => {
            if (result.code === 0) {
              return Effect.succeed(result.stdout.trim() === "true");
            }
            if (
              result.code === 128 &&
              result.stderr.toLowerCase().includes("not a git repository")
            ) {
              return Effect.succeed(false);
            }
            return Effect.fail(
              createGitCommandError(
                operation,
                cwd,
                args,
                result.stderr.trim() || `${commandLabel(args)} failed: code=${result.code}`,
              ),
            );
          }),
          Effect.catchIf(isMissingGitCwdError, () => Effect.succeed(false)),
        );
        if (!isInsideWorkTree) {
          return NON_REPOSITORY_STATUS_DETAILS;
        }

        if (refreshUpstream) {
          yield* scheduleStatusUpstreamRefresh(cwd);
        }

        const statusStdout = yield* runGitNulMetadata("GitCore.statusDetails.status", cwd, [
          "status",
          "--porcelain=2",
          "--branch",
          "-z",
        ]).pipe(Effect.catchIf(isMissingGitCwdError, () => Effect.succeed(null)));
        if (statusStdout === null) {
          return NON_REPOSITORY_STATUS_DETAILS;
        }

        const parsedStatus = parseGitStatusPorcelain(statusStdout);
        const branch = parsedStatus.branch;
        const upstreamRef = parsedStatus.upstreamRef;
        const {
          hasWorkingTreeChanges,
          hasTrackedDeletion,
          hasUntrackedDirectory,
          changedFilesWithoutNumstat,
          untrackedFilesWithoutNumstat,
        } = parsedStatus;

        const needsMoveAwareCheck =
          hasWorkingTreeChanges &&
          untrackedFilesWithoutNumstat.size > 0 &&
          (hasTrackedDeletion || hasUntrackedDirectory);

        // Run branch config, ahead-count, remote metadata, and working-tree diff
        // stats concurrently instead of serially to minimize git subprocess latency.
        // Skip remote/PR-base queries when `status()` does not consume them.
        const [
          upstreamBranch,
          configuredPrBaseBranch,
          aheadBehind,
          remoteMeta,
          moveAwareWorkingTree,
          preloadedNumstatOutputs,
        ] = yield* Effect.all(
          [
            branch && upstreamRef
              ? runGitStdout(
                  "GitCore.statusDetails.upstreamMergeBranch",
                  cwd,
                  ["config", "--get", `branch.${branch}.merge`],
                  true,
                ).pipe(
                  Effect.map(normalizeConfiguredMergeBranch),
                  Effect.catch(() => Effect.succeed(null)),
                )
              : Effect.succeed(null),
            includeRepoMetadata && branch
              ? runGitStdout(
                  "GitCore.statusDetails.configuredPrBaseBranch",
                  cwd,
                  ["config", "--get", `branch.${branch}.gh-merge-base`],
                  true,
                ).pipe(
                  Effect.map((stdout) => stdout.trim()),
                  Effect.map((trimmed) => (trimmed.length > 0 ? trimmed : null)),
                  Effect.catch(() => Effect.succeed(null)),
                )
              : Effect.succeed(null),
            !upstreamRef && branch
              ? computeAheadCountAgainstBase(cwd, branch).pipe(
                  Effect.map((aheadCount) => ({ aheadCount, behindCount: 0 })),
                  Effect.catch(() => Effect.succeed({ aheadCount: 0, behindCount: 0 })),
                )
              : Effect.succeed({
                  aheadCount: parsedStatus.aheadCount,
                  behindCount: parsedStatus.behindCount,
                }),
            includeRepoMetadata
              ? resolvePrimaryRemoteName(cwd).pipe(
                  Effect.catch(() => Effect.succeed(null)),
                  Effect.flatMap(
                    (
                      primaryRemoteName,
                    ): Effect.Effect<{
                      readonly primaryRemoteName: string | null;
                      readonly defaultBranchName: string | null;
                    }> =>
                      primaryRemoteName === null
                        ? Effect.succeed({ primaryRemoteName: null, defaultBranchName: null })
                        : resolveDefaultBranchName(cwd, primaryRemoteName).pipe(
                            Effect.catch(() => Effect.succeed(null)),
                            Effect.map((defaultBranchName) => ({
                              primaryRemoteName,
                              defaultBranchName,
                            })),
                          ),
                  ),
                )
              : Effect.succeed({ primaryRemoteName: null, defaultBranchName: null }),
            needsMoveAwareCheck ? readMoveAwareWorkingTreeSummary(cwd) : Effect.succeed(null),
            hasWorkingTreeChanges && !needsMoveAwareCheck
              ? Effect.all(
                  [
                    runGitNulMetadata("GitCore.statusDetails.unstagedNumstat", cwd, [
                      "diff",
                      "--numstat",
                      "-z",
                    ]),
                    runGitNulMetadata("GitCore.statusDetails.stagedNumstat", cwd, [
                      "diff",
                      "--cached",
                      "--numstat",
                      "-z",
                    ]),
                  ],
                  { concurrency: "unbounded" },
                ).pipe(Effect.catchIf(isMissingGitCwdError, () => Effect.succeed(null)))
              : Effect.succeed(undefined),
          ],
          { concurrency: "unbounded" },
        );

        const { aheadCount, behindCount } = aheadBehind;
        const { primaryRemoteName, defaultBranchName } = remoteMeta;
        const repoMetadata = {
          isRepo: true,
          hasOriginRemote: primaryRemoteName === "origin",
          isDefaultBranch:
            branch !== null && defaultBranchName !== null && branch === defaultBranchName,
        } as const;

        if (moveAwareWorkingTree) {
          return {
            ...repoMetadata,
            branch,
            upstreamRef,
            upstreamBranch,
            configuredPrBaseBranch,
            hasWorkingTreeChanges,
            workingTree: moveAwareWorkingTree,
            hasUpstream: upstreamRef !== null,
            aheadCount,
            behindCount,
          };
        }

        if (!hasWorkingTreeChanges) {
          return {
            ...repoMetadata,
            branch,
            upstreamRef,
            upstreamBranch,
            configuredPrBaseBranch,
            hasWorkingTreeChanges: false,
            workingTree: {
              files: [],
              insertions: 0,
              deletions: 0,
            },
            hasUpstream: upstreamRef !== null,
            aheadCount,
            behindCount,
          };
        }

        const numstatOutputs =
          preloadedNumstatOutputs !== undefined
            ? preloadedNumstatOutputs
            : yield* Effect.all(
                [
                  runGitNulMetadata("GitCore.statusDetails.unstagedNumstat", cwd, [
                    "diff",
                    "--numstat",
                    "-z",
                  ]),
                  runGitNulMetadata("GitCore.statusDetails.stagedNumstat", cwd, [
                    "diff",
                    "--cached",
                    "--numstat",
                    "-z",
                  ]),
                ],
                { concurrency: "unbounded" },
              ).pipe(Effect.catchIf(isMissingGitCwdError, () => Effect.succeed(null)));
        if (numstatOutputs === null) {
          return NON_REPOSITORY_STATUS_DETAILS;
        }

        const [unstagedNumstatStdout, stagedNumstatStdout] = numstatOutputs;
        const workingTree = summarizeGitNumstatOutputs([
          stagedNumstatStdout,
          unstagedNumstatStdout,
        ]);
        const files = [...workingTree.files];
        const numstatFilePaths = new Set(files.map((file) => file.path));
        const filePathsWithStats = new Set(numstatFilePaths);
        let insertions = workingTree.insertions;
        let deletions = workingTree.deletions;

        for (const filePath of changedFilesWithoutNumstat) {
          if (filePathsWithStats.has(filePath)) continue;

          const insertions = untrackedFilesWithoutNumstat.has(filePath)
            ? yield* Effect.tryPromise(() => nodeFs.readFile(nodePath.join(cwd, filePath))).pipe(
                Effect.map((contents) => countTextFileLines(new Uint8Array(contents))),
                Effect.catch(() => Effect.succeed(0)),
              )
            : 0;

          files.push({ path: filePath, insertions, deletions: 0 });
          filePathsWithStats.add(filePath);
        }
        files.sort((a, b) => a.path.localeCompare(b.path));

        for (const file of files) {
          if (numstatFilePaths.has(file.path)) continue;
          insertions += file.insertions;
          deletions += file.deletions;
        }

        return {
          ...repoMetadata,
          branch,
          upstreamRef,
          upstreamBranch,
          configuredPrBaseBranch,
          hasWorkingTreeChanges,
          workingTree: {
            files,
            insertions,
            deletions,
          },
          hasUpstream: upstreamRef !== null,
          aheadCount,
          behindCount,
        };
      });

    const statusDetails: GitCoreShape["statusDetails"] = (cwd) => readStatusDetails(cwd, true);

    const readActionStatus: GitCoreShape["readActionStatus"] = (cwd) =>
      Effect.gen(function* () {
        yield* scheduleStatusUpstreamRefresh(cwd);
        const headers: string[] = [];
        let hasWorkingTreeChanges = false;
        yield* executeGit(
          "GitCore.readActionStatus",
          cwd,
          ["status", "--porcelain=2", "--branch", "-z"],
          {
            outputMode: "truncate",
            progress: {
              stdoutLineDelimiter: "\0",
              onStdoutLine: (record) =>
                Effect.sync(() => {
                  // Headers precede all file records. Rename source paths must
                  // never be interpreted as headers, even if their names match.
                  if (hasWorkingTreeChanges) return;
                  if (record.startsWith("# ")) headers.push(record);
                  else hasWorkingTreeChanges = true;
                }),
            },
          },
        );
        const parsed = parseGitStatusPorcelain(headers.join("\0"));
        const aheadCount =
          !parsed.upstreamRef && parsed.branch
            ? yield* computeAheadCountAgainstBase(cwd, parsed.branch).pipe(
                Effect.catch(() => Effect.succeed(0)),
              )
            : parsed.aheadCount;
        return {
          branch: parsed.branch,
          upstreamRef: parsed.upstreamRef,
          hasUpstream: parsed.upstreamRef !== null,
          aheadCount,
          behindCount: parsed.behindCount,
          hasWorkingTreeChanges,
        };
      });

    const readBranchContext: GitCoreShape["readBranchContext"] = (cwd) =>
      Effect.gen(function* () {
        const branchOperation = "GitCore.readBranchContext.branch";
        const branchArgs = ["symbolic-ref", "--quiet", "--short", "HEAD"] as const;
        const branchResult = yield* executeGit(branchOperation, cwd, branchArgs, {
          allowNonZeroExit: true,
          timeoutMs: 5_000,
          maxOutputBytes: 4_096,
        }).pipe(Effect.catchIf(isMissingGitCwdError, () => Effect.succeed(null)));
        if (branchResult === null || branchResult.code === 128) {
          return { isRepo: false, branch: null, upstreamRef: null };
        }
        if (branchResult.code !== 0 && branchResult.code !== 1) {
          return yield* createGitCommandError(
            branchOperation,
            cwd,
            branchArgs,
            branchResult.stderr.trim() ||
              `${commandLabel(branchArgs)} failed: code=${branchResult.code}`,
          );
        }

        const branch = branchResult.code === 0 ? branchResult.stdout.trim() || null : null;
        if (branch === null) {
          return { isRepo: true, branch: null, upstreamRef: null };
        }

        const upstreamResult = yield* executeGit(
          "GitCore.readBranchContext.upstream",
          cwd,
          ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
          { allowNonZeroExit: true, timeoutMs: 5_000, maxOutputBytes: 4_096 },
        );
        return {
          isRepo: true,
          branch,
          upstreamRef: upstreamResult.code === 0 ? upstreamResult.stdout.trim() || null : null,
        };
      });

    const status: GitCoreShape["status"] = (input) =>
      Effect.gen(function* () {
        const details = yield* readStatusDetails(input.cwd, false, {
          includeRepoMetadata: false,
        });
        if (details.hasUpstream) {
          yield* scheduleStatusUpstreamRefresh(input.cwd);
        }
        return {
          branch: details.branch,
          hasWorkingTreeChanges: details.hasWorkingTreeChanges,
          workingTree: details.workingTree,
          hasUpstream: details.hasUpstream,
          upstreamBranch: details.upstreamBranch,
          aheadCount: details.aheadCount,
          behindCount: details.behindCount,
          pr: null,
        };
      });

    const listUntrackedFiles = (
      cwd: string,
      operationPrefix: string,
      env?: NodeJS.ProcessEnv,
      filePath?: string,
    ) =>
      executeGit(
        `${operationPrefix}.untrackedFiles`,
        cwd,
        [
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z",
          ...(filePath === undefined ? [] : ["--", `:(literal)${filePath}`]),
        ],
        { allowNonZeroExit: true, ...(env ? { env } : {}) },
      ).pipe(
        Effect.map((result) =>
          result.stdout
            .split("\0")
            // Git lists an untracked nested repository, such as a clone or a linked
            // worktree, as one `dir/` entry. `git diff` leaves it out and `diff --no-index`
            // cannot read it, so skip it. Every other entry is still read, and its errors surface.
            .filter((entry) => entry.length > 0 && !entry.endsWith("/")),
        ),
      );

    const readUntrackedPatches = (
      cwd: string,
      operationPrefix: string,
      accumulator: PatchAccumulator,
      files?: ReadonlyArray<string>,
      maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    ) => {
      if (accumulator.truncated) {
        return Effect.succeed(toWorkingTreePatch(accumulator));
      }
      const resolveFiles: Effect.Effect<ReadonlyArray<string>, GitCommandError> = files
        ? Effect.succeed(files)
        : listUntrackedFiles(cwd, operationPrefix);
      return resolveFiles.pipe(
        Effect.flatMap((untrackedFiles) =>
          Effect.gen(function* () {
            // Sequential capture is intentional: parallel children would race for the shared
            // budget and make the retained file prefix nondeterministic. Stop launching work as
            // soon as the ordered prefix is full.
            for (const filePath of untrackedFiles.toSorted()) {
              if (accumulator.truncated) break;
              const separatorBytes = accumulator.bytes > 0 && !accumulator.endsWithNewline ? 1 : 0;
              const remainingBytes = maxOutputBytes - accumulator.bytes - separatorBytes;
              if (remainingBytes <= 0) {
                accumulator.truncated = true;
                break;
              }

              // Git diff omits untracked files, so synthesize a normal patch for each one.
              const operation = `${operationPrefix}.untrackedPatch`;
              const args = [
                "diff",
                "--no-index",
                "--patch",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--",
                "/dev/null",
                filePath,
              ];
              const result = yield* executeGit(operation, cwd, args, {
                allowNonZeroExit: true,
                timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
                maxOutputBytes: remainingBytes,
                outputMode: "truncate",
              });
              const stderr = result.stderr.trim();
              if (!isSuccessfulNoIndexDiff(result)) {
                return yield* createGitCommandError(
                  operation,
                  cwd,
                  args,
                  stderr.length > 0
                    ? stderr
                    : `${commandLabel(args)} failed: code=${result.code ?? "null"}`,
                );
              }
              appendPatchSegment(
                accumulator,
                result.stdout,
                result.stdoutTruncated === true,
                maxOutputBytes,
              );
            }
            return toWorkingTreePatch(accumulator);
          }),
        ),
      );
    };

    // Keep explicit attributes for the fallback: drivers and forced text override
    // Git's default NUL sniff. One `check-attr` per argument budget.
    const readDiffAttributes = (
      cwd: string,
      operationPrefix: string,
      files: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const batches: string[][] = [];
        let batch: string[] = [];
        let batchBytes = 0;
        for (const filePath of files) {
          const bytes = Buffer.byteLength(filePath) + 1;
          if (batch.length > 0 && batchBytes + bytes > CHECK_ATTR_ARGUMENT_BUDGET_BYTES) {
            batches.push(batch);
            batch = [];
            batchBytes = 0;
          }
          batch.push(filePath);
          batchBytes += bytes;
        }
        if (batch.length > 0) batches.push(batch);
        const attributes = new Map<string, string>();
        for (const paths of batches) {
          const result = yield* executeGit(
            `${operationPrefix}.untrackedAttributes`,
            cwd,
            ["check-attr", "-z", "diff", "--", ...paths],
            { timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS },
          );
          // `-z` output is `<path>\0<attribute>\0<value>\0` per path.
          const fields = result.stdout.split("\0");
          for (let index = 0; index + 2 < fields.length; index += 3) {
            if (fields[index + 2] !== "unspecified") {
              attributes.set(fields[index]!, fields[index + 2]!);
            }
          }
        }
        return attributes;
      });

    // Numstat records for untracked files, equal to `git diff --no-index --numstat -z
    // -- /dev/null <file>` but computed in-process (one Git process per file cost
    // ~1 s of CPU per call with 200 untracked files). A file that vanished after
    // listing has nothing to count and is skipped; any other read failure surfaces
    // instead of undercounting.
    const readUntrackedNumstats = (
      cwd: string,
      operationPrefix: string,
      files?: ReadonlyArray<string>,
    ) => {
      const resolveFiles: Effect.Effect<ReadonlyArray<string>, GitCommandError> = files
        ? Effect.succeed(files)
        : listUntrackedFiles(cwd, operationPrefix);
      return resolveFiles.pipe(
        Effect.flatMap((untrackedFiles) =>
          Effect.gen(function* () {
            if (untrackedFiles.length === 0) return [];
            const diffAttributes = yield* readDiffAttributes(cwd, operationPrefix, untrackedFiles);
            const threshold = yield* executeGit(
              `${operationPrefix}.untrackedThreshold`,
              cwd,
              ["config", "--get", "core.bigFileThreshold"],
              { allowNonZeroExit: true, timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS },
            );
            if (threshold.code !== 0 && threshold.code !== 1) {
              return yield* createGitCommandError(
                `${operationPrefix}.untrackedThreshold`,
                cwd,
                ["config", "--get", "core.bigFileThreshold"],
                threshold.stderr.trim() || "Could not read Git's large-file threshold.",
              );
            }
            const records = yield* Effect.forEach(
              untrackedFiles,
              (filePath) => {
                // Defer configured semantics to Git rather than approximating
                // every diff driver or size setting in the fast path.
                if (threshold.code === 0 || diffAttributes.has(filePath)) {
                  const operation = `${operationPrefix}.untrackedNumstat`;
                  const args = [
                    "diff",
                    "--no-index",
                    "--numstat",
                    "-z",
                    "--",
                    "/dev/null",
                    filePath,
                  ];
                  return executeGit(operation, cwd, args, {
                    allowNonZeroExit: true,
                    timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
                  }).pipe(
                    Effect.flatMap((result) =>
                      Effect.gen(function* () {
                        if (isSuccessfulNoIndexDiff(result)) return result.stdout;
                        // Git also exits 1 for unreadable paths. Only a confirmed
                        // vanished path may be skipped, just like the fast reader.
                        if (result.code === 1 && result.stdout.length === 0) {
                          const vanished = yield* Effect.promise(() =>
                            nodeFs.lstat(nodePath.join(cwd, filePath)).then(
                              () => false,
                              (cause: unknown) => isVanishedPathError(cause),
                            ),
                          );
                          if (vanished) return null;
                        }
                        return yield* createGitCommandError(
                          operation,
                          cwd,
                          args,
                          result.stderr.trim() ||
                            `${commandLabel(args)} failed: code=${result.code ?? "null"}`,
                        );
                      }),
                    ),
                  );
                }
                return Effect.tryPromise({
                  try: () => readUntrackedNumstatLines(nodePath.join(cwd, filePath)),
                  catch: (cause) =>
                    createGitCommandError(
                      `${operationPrefix}.untrackedNumstat`,
                      cwd,
                      ["diff", "--no-index", "--numstat", "-z", "--", "/dev/null", filePath],
                      `Could not read untracked file '${filePath}': ${cause instanceof Error ? cause.message : String(cause)}`,
                      cause,
                    ),
                }).pipe(
                  Effect.map((lines) =>
                    lines === null ? null : formatUntrackedNumstatRecord(filePath, lines),
                  ),
                );
              },
              { concurrency: MAX_UNTRACKED_DIFF_CONCURRENCY },
            );
            return records.filter((record): record is string => record !== null);
          }),
        ),
      );
    };

    const resolveBranchMergeBase = (cwd: string) =>
      Effect.gen(function* () {
        const details = yield* statusDetails(cwd);
        const baseBranch =
          details.upstreamRef ??
          (details.branch
            ? yield* resolveBaseBranchForNoUpstream(cwd, details.branch).pipe(
                Effect.catch(() => Effect.succeed(null)),
              )
            : null);
        if (!baseBranch) {
          return yield* createGitCommandError(
            "GitCore.readBranchPatch.base",
            cwd,
            ["merge-base", "<base>", "HEAD"],
            "Cannot resolve a base branch for the current branch diff.",
          );
        }

        const mergeBase = yield* executeGit(
          "GitCore.readBranchPatch.mergeBase",
          cwd,
          ["merge-base", baseBranch, "HEAD"],
          {
            fallbackErrorMessage: "Cannot resolve the merge base for the current branch diff.",
          },
        ).pipe(Effect.map((result) => result.stdout.trim()));
        if (mergeBase.length === 0) {
          return yield* createGitCommandError(
            "GitCore.readBranchPatch.mergeBase",
            cwd,
            ["merge-base", baseBranch, "HEAD"],
            "Cannot resolve the merge base for the current branch diff.",
          );
        }
        return mergeBase;
      });

    const readUnstagedPatch: GitCoreShape["readUnstagedPatch"] = (cwd) =>
      Effect.gen(function* () {
        const tracked = yield* executeGit(
          "GitCore.readUnstagedPatch.trackedPatch",
          cwd,
          [
            "diff",
            "--patch",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--src-prefix=a/",
            "--dst-prefix=b/",
          ],
          {
            allowNonZeroExit: true,
            timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
            maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
            outputMode: "truncate",
          },
        );
        const accumulator = makePatchAccumulator();
        appendPatchSegment(
          accumulator,
          tracked.stdout,
          tracked.stdoutTruncated === true,
          DEFAULT_MAX_OUTPUT_BYTES,
        );
        return yield* readUntrackedPatches(cwd, "GitCore.readUnstagedPatch", accumulator);
      });

    const readStagedPatch: GitCoreShape["readStagedPatch"] = (cwd) =>
      executeGit(
        "GitCore.readStagedPatch",
        cwd,
        [
          "diff",
          "--cached",
          "--patch",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--src-prefix=a/",
          "--dst-prefix=b/",
        ],
        {
          allowNonZeroExit: true,
          timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
          maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
          outputMode: "truncate",
        },
      ).pipe(
        Effect.map((result) => ({
          patch: result.stdout,
          truncated: result.stdoutTruncated === true,
        })),
      );

    const readWorkingTreePatch: GitCoreShape["readWorkingTreePatch"] = (cwd, filePath) =>
      Effect.gen(function* () {
        if (
          filePath !== undefined &&
          (!isWorkspaceRelativePathSafe(filePath) || filePath.includes("\0"))
        ) {
          return yield* createGitCommandError(
            "GitCore.readWorkingTreePatch.path",
            cwd,
            ["diff"],
            "File path must be a workspace-relative file path.",
          );
        }
        const headExists = yield* executeGit(
          "GitCore.readWorkingTreePatch.headExists",
          cwd,
          ["rev-parse", "--verify", "HEAD"],
          { allowNonZeroExit: true },
        ).pipe(Effect.map((result) => result.code === 0));

        const paths: string[] = filePath === undefined ? [] : [filePath];
        let untrackedFiles: ReadonlyArray<string> | undefined;
        if (filePath !== undefined) {
          const isDirectory = yield* Effect.tryPromise({
            try: () =>
              nodeFs.lstat(nodePath.join(cwd, filePath)).then(
                (stat) => stat.isDirectory(),
                (error: NodeJS.ErrnoException) => {
                  if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
                  throw error;
                },
              ),
            catch: (cause) =>
              createGitCommandError(
                "GitCore.readWorkingTreePatch.path",
                cwd,
                ["diff"],
                String(cause),
              ),
          });
          const baseType = headExists
            ? yield* executeGit(
                "GitCore.readWorkingTreePatch.baseType",
                cwd,
                ["cat-file", "-t", `HEAD:${filePath}`],
                { allowNonZeroExit: true },
              )
            : null;
          if (isDirectory || baseType?.stdout.trim() === "tree") {
            return yield* createGitCommandError(
              "GitCore.readWorkingTreePatch.path",
              cwd,
              ["diff"],
              "A file diff cannot target a directory.",
            );
          }
          untrackedFiles = yield* listUntrackedFiles(
            cwd,
            "GitCore.readWorkingTreePatch",
            undefined,
            filePath,
          );
          // A destination alone hides its rename relationship from Git. Stream
          // rename metadata so unrelated paths cannot exhaust the capture limit,
          // then include the old name in the bounded patch.
          if (headExists && baseType?.code !== 0 && !untrackedFiles.includes(filePath)) {
            let field = 0;
            let sourcePath = "";
            yield* executeGit(
              "GitCore.readWorkingTreePatch.renamePaths",
              cwd,
              ["diff", "--name-status", "-z", "--diff-filter=R", "--no-ext-diff", "HEAD"],
              {
                timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
                outputMode: "truncate",
                progress: {
                  stdoutLineDelimiter: "\0",
                  onStdoutLine: (record) =>
                    Effect.sync(() => {
                      if (field === 1) sourcePath = record;
                      if (field === 2 && record === filePath) paths.push(sourcePath);
                      field = (field + 1) % 3;
                    }),
                },
              },
            );
          }
        }

        const tracked = yield* executeGit(
          "GitCore.readWorkingTreePatch.trackedPatch",
          cwd,
          [
            "diff",
            "--patch",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            headExists ? "HEAD" : EMPTY_TREE_OBJECT_ID,
            ...(filePath === undefined ? [] : ["--", ...paths.map((path) => `:(literal)${path}`)]),
          ],
          {
            allowNonZeroExit: true,
            timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
            maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
            outputMode: "truncate",
          },
        );

        const accumulator = makePatchAccumulator();
        appendPatchSegment(
          accumulator,
          tracked.stdout,
          tracked.stdoutTruncated === true,
          DEFAULT_MAX_OUTPUT_BYTES,
        );
        return yield* readUntrackedPatches(
          cwd,
          "GitCore.readWorkingTreePatch",
          accumulator,
          untrackedFiles,
        );
      });

    const readFileAtRev: GitCoreShape["readFileAtRev"] = (input) =>
      Effect.gen(function* () {
        const filePath = input.filePath.trim();
        if (!isWorkspaceRelativePathSafe(filePath)) {
          return yield* createGitCommandError(
            "GitCore.readFileAtRev",
            input.cwd,
            ["cat-file", "blob", filePath],
            "File path must be a workspace-relative path.",
          );
        }

        const maxBytes = input.maxBytes ?? GIT_READ_FILE_AT_REV_MAX_BYTES;
        // The index is not a commit: its blob is addressed as `:<path>`.
        const baseRev =
          input.base === "index"
            ? null
            : input.base === "branch"
              ? yield* resolveBranchMergeBase(input.cwd)
              : input.rev?.trim() || "HEAD";

        // `missing` is reserved for a valid revision that lacks the path; a
        // revision that no longer resolves (a deleted compare branch) is an
        // error, not an empty base.
        const resolvedRev =
          baseRev === null
            ? "index"
            : yield* resolveCommitObjectId(input.cwd, baseRev, "GitCore.readFileAtRev.revParse");

        const blobRef = baseRev === null ? `:0:${filePath}` : `${resolvedRev}:${filePath}`;
        const sizeResult = yield* executeGit(
          "GitCore.readFileAtRev.size",
          input.cwd,
          ["cat-file", "-s", blobRef],
          { allowNonZeroExit: true },
        );
        if (sizeResult.code !== 0) {
          return { contents: "", resolvedRev, missing: true, truncated: false };
        }
        const blobSize = Number.parseInt(sizeResult.stdout.trim(), 10);
        const truncated = Number.isFinite(blobSize) && blobSize > maxBytes;

        const contents = yield* executeGit(
          "GitCore.readFileAtRev.blob",
          input.cwd,
          ["cat-file", "blob", blobRef],
          { maxOutputBytes: maxBytes, outputMode: "truncate" },
        ).pipe(Effect.map((result) => result.stdout));

        if (contents.includes("\u0000")) {
          return yield* createGitCommandError(
            "GitCore.readFileAtRev",
            input.cwd,
            ["cat-file", "blob", blobRef],
            "File at this revision appears to be binary.",
          );
        }

        return { contents, resolvedRev, missing: false, truncated };
      });

    const readBranchPatch: GitCoreShape["readBranchPatch"] = (cwd) =>
      Effect.gen(function* () {
        const mergeBase = yield* resolveBranchMergeBase(cwd);

        const tracked = yield* executeGit(
          "GitCore.readBranchPatch.trackedPatch",
          cwd,
          [
            "diff",
            "--patch",
            "--minimal",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            mergeBase,
          ],
          {
            timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
            maxOutputBytes: 10_000_000,
            outputMode: "truncate",
          },
        );
        const accumulator = makePatchAccumulator();
        appendPatchSegment(
          accumulator,
          tracked.stdout,
          tracked.stdoutTruncated === true,
          10_000_000,
        );
        return yield* readUntrackedPatches(
          cwd,
          "GitCore.readBranchPatch",
          accumulator,
          undefined,
          10_000_000,
        );
      });

    const resolveCommitObjectId = (cwd: string, rev: string, operation: string) =>
      Effect.gen(function* () {
        if (rev.startsWith("-")) {
          return yield* createGitCommandError(
            operation,
            cwd,
            ["rev-parse", "--verify", "--quiet", rev],
            `"${rev}" is not a valid revision.`,
          );
        }
        const verified = yield* executeGit(
          operation,
          cwd,
          ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`],
          { allowNonZeroExit: true },
        );
        const objectId = verified.stdout.trim();
        if (verified.code !== 0 || objectId.length === 0) {
          return yield* createGitCommandError(
            operation,
            cwd,
            ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`],
            `Cannot resolve "${rev}" to a commit in this repository.`,
          );
        }
        return objectId;
      });

    const blameLine: GitCoreShape["blameLine"] = (input) =>
      Effect.gen(function* () {
        // The revision comes from the client, so it is resolved to an object ID
        // before it is placed on the blame command line; an option-like value
        // would otherwise be parsed as a blame flag rather than a revision.
        const requestedRev = input.rev?.trim() ?? "";
        const resolvedRev =
          input.base === "branch"
            ? yield* resolveBranchMergeBase(input.cwd)
            : requestedRev.length === 0
              ? null
              : yield* resolveCommitObjectId(input.cwd, requestedRev, "GitCore.blameLine.revParse");
        const args = [
          "blame",
          "--porcelain",
          "-L",
          `${input.line},${input.line}`,
          ...(resolvedRev ? [resolvedRev] : []),
          "--",
          input.filePath,
        ];
        const result = yield* executeGit("GitCore.blameLine", input.cwd, args, {
          timeoutMs: BLAME_LINE_TIMEOUT_MS,
          allowNonZeroExit: true,
        });
        if (result.code !== 0) {
          // A working-tree line in a file HEAD does not know (untracked, newly
          // staged, or any file in a repository without commits) has no history
          // yet: report it as uncommitted rather than failing the popover.
          if (resolvedRev === null && /no such (?:path|ref)/i.test(result.stderr)) {
            return UNCOMMITTED_BLAME_RESULT;
          }
          return yield* createGitCommandError(
            "GitCore.blameLine",
            input.cwd,
            args,
            result.stderr.trim() || "git blame failed",
          );
        }

        const parsed = parseGitBlamePorcelain(result.stdout);
        if (!parsed) {
          return yield* createGitCommandError(
            "GitCore.blameLine",
            input.cwd,
            args,
            "git blame returned no attribution for this line.",
          );
        }
        return parsed;
      });

    // `git diff <ref>` only visits paths the index tracks, so a path the ref
    // has, the index dropped, and the working tree recreated would show up
    // twice: as a tracked deletion plus a synthesized untracked addition. A
    // temporary index populated from the ref makes git itself diff every ref
    // path against the working tree (with its own path quoting, mode, and
    // size handling), and `ls-files --others` against that index yields
    // exactly the working tree files the ref does not have.
    const withRefIndex = <A>(
      cwd: string,
      resolvedRef: string,
      operationPrefix: string,
      use: (
        env: NodeJS.ProcessEnv,
        seededGitlinks: ReadonlySet<string>,
      ) => Effect.Effect<A, GitCommandError>,
    ): Effect.Effect<A, GitCommandError> =>
      Effect.scoped(
        Effect.gen(function* () {
          const tempIndexDir = yield* fileSystem
            .makeTempDirectoryScoped({ prefix: `synara-ref-index-${process.pid}-` })
            .pipe(
              Effect.mapError((cause) =>
                createGitCommandError(
                  `${operationPrefix}.readTree`,
                  cwd,
                  ["read-tree", resolvedRef],
                  cause.message,
                ),
              ),
            );
          const env = { GIT_INDEX_FILE: nodePath.join(tempIndexDir, "index") };
          yield* executeGit(`${operationPrefix}.readTree`, cwd, ["read-tree", resolvedRef], {
            env,
            fallbackErrorMessage: "git read-tree failed",
          });
          // Seed changed gitlinks from the real index so Git, rather than a
          // /dev/null filesystem comparison, renders their mode and commit.
          // This also works when a submodule has not been initialized.
          const additions = yield* executeGit(
            `${operationPrefix}.gitlinkAdditions`,
            cwd,
            [
              "diff",
              "--cached",
              "--raw",
              "--no-abbrev",
              "--no-renames",
              "--diff-filter=AMT",
              "-z",
              resolvedRef,
            ],
            { env: { GIT_OPTIONAL_LOCKS: "0" }, timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS },
          ).pipe(Effect.map((result) => result.stdout.split("\0")));
          const seededGitlinks = new Set<string>();
          for (let index = 0; index + 1 < additions.length; index += 2) {
            const entry = additions[index]?.split(" ");
            const filePath = additions[index + 1];
            const objectId = entry?.[3];
            if (entry?.[1] !== "160000" || !objectId || !filePath) continue;
            yield* executeGit(
              `${operationPrefix}.seedGitlink`,
              cwd,
              [
                "update-index",
                "--add",
                "--replace",
                "--cacheinfo",
                `160000,${objectId},${filePath}`,
              ],
              { env, timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS },
            );
            seededGitlinks.add(filePath);
          }
          return yield* use(env, seededGitlinks);
        }),
      );

    // Working tree files the ref lacks: the temporary index's untracked
    // listing, plus paths the real index tracks that an ignore rule would hide
    // from that listing (a force-added build artifact, for example).
    const listWorkingTreeAdditionsAgainstRef = (
      cwd: string,
      resolvedRef: string,
      env: NodeJS.ProcessEnv,
      operationPrefix: string,
      seededGitlinks: ReadonlySet<string>,
    ) =>
      Effect.gen(function* () {
        const others = yield* listUntrackedFiles(cwd, operationPrefix, env);
        const trackedAdditions = yield* executeGit(
          `${operationPrefix}.trackedAdditions`,
          cwd,
          [
            "diff",
            "--name-only",
            "--no-renames",
            "--diff-filter=A",
            "-z",
            "--no-ext-diff",
            resolvedRef,
          ],
          { env: { GIT_OPTIONAL_LOCKS: "0" }, timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS },
        ).pipe(
          Effect.map((result) => result.stdout.split("\0").filter((entry) => entry.length > 0)),
        );
        return [...new Set([...others, ...trackedAdditions])].filter(
          (filePath) => !seededGitlinks.has(filePath.replace(/\/$/, "")),
        );
      });

    const readRefPatch: GitCoreShape["readRefPatch"] = (cwd, ref) =>
      Effect.gen(function* () {
        const resolvedRef = yield* resolveCommitObjectId(
          cwd,
          ref,
          "GitCore.readRefPatch.verifyRef",
        );

        return yield* withRefIndex(
          cwd,
          resolvedRef,
          "GitCore.readRefPatch",
          (env, seededGitlinks) =>
            Effect.gen(function* () {
              const tracked = yield* executeGit(
                "GitCore.readRefPatch.trackedPatch",
                cwd,
                [
                  "diff",
                  "--patch",
                  "--no-color",
                  "--no-ext-diff",
                  "--no-textconv",
                  "--src-prefix=a/",
                  "--dst-prefix=b/",
                  resolvedRef,
                ],
                {
                  env,
                  timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
                  maxOutputBytes: 10_000_000,
                  outputMode: "truncate",
                },
              );
              const untrackedFiles = yield* listWorkingTreeAdditionsAgainstRef(
                cwd,
                resolvedRef,
                env,
                "GitCore.readRefPatch",
                seededGitlinks,
              );
              const accumulator = makePatchAccumulator();
              appendPatchSegment(
                accumulator,
                tracked.stdout,
                tracked.stdoutTruncated === true,
                10_000_000,
              );
              return yield* readUntrackedPatches(
                cwd,
                "GitCore.readRefPatch",
                accumulator,
                untrackedFiles,
                10_000_000,
              );
            }),
        );
      });

    const readDiffStats: GitCoreShape["readDiffStats"] = (cwd, scope, ref) =>
      Effect.gen(function* () {
        let trackedArgs: ReadonlyArray<string>;
        let includeUntracked = false;
        switch (scope) {
          case "staged":
            trackedArgs = ["diff", "--cached", "--numstat", "-z", "--no-ext-diff"];
            break;
          case "unstaged":
            trackedArgs = ["diff", "--numstat", "-z", "--no-ext-diff"];
            includeUntracked = true;
            break;
          case "branch": {
            const mergeBase = yield* resolveBranchMergeBase(cwd);
            trackedArgs = ["diff", "--numstat", "-z", "--minimal", "--no-ext-diff", mergeBase];
            includeUntracked = true;
            break;
          }
          case "ref": {
            const compareRef = (ref ?? "").trim();
            const resolvedRef = yield* resolveCommitObjectId(
              cwd,
              compareRef,
              "GitCore.readDiffStats.verifyRef",
            );
            return yield* withRefIndex(
              cwd,
              resolvedRef,
              "GitCore.readDiffStats",
              (env, seededGitlinks) =>
                Effect.gen(function* () {
                  const tracked = yield* executeGit(
                    "GitCore.readDiffStats.tracked",
                    cwd,
                    ["diff", "--numstat", "-z", "--no-ext-diff", resolvedRef],
                    { env, timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS, maxOutputBytes: 10_000_000 },
                  ).pipe(Effect.map((result) => result.stdout));
                  const untracked = yield* readUntrackedNumstats(
                    cwd,
                    "GitCore.readDiffStats",
                    yield* listWorkingTreeAdditionsAgainstRef(
                      cwd,
                      resolvedRef,
                      env,
                      "GitCore.readDiffStats",
                      seededGitlinks,
                    ),
                  );
                  const totals = summarizeGitNumstatOutputs([tracked, ...untracked]);
                  return {
                    additions: totals.insertions,
                    deletions: totals.deletions,
                    fileCount: totals.files.length,
                  };
                }),
            );
          }
          case "workingTree":
          default: {
            const headExists = yield* executeGit(
              "GitCore.readDiffStats.headExists",
              cwd,
              ["rev-parse", "--verify", "HEAD"],
              { allowNonZeroExit: true },
            ).pipe(Effect.map((result) => result.code === 0));
            trackedArgs = [
              "diff",
              "--numstat",
              "-z",
              "--no-ext-diff",
              headExists ? "HEAD" : EMPTY_TREE_OBJECT_ID,
            ];
            includeUntracked = true;
          }
        }

        const tracked = yield* executeGit("GitCore.readDiffStats.tracked", cwd, trackedArgs, {
          timeoutMs: WORKING_TREE_DIFF_TIMEOUT_MS,
          maxOutputBytes: 10_000_000,
        }).pipe(Effect.map((result) => result.stdout));
        const untracked = includeUntracked
          ? yield* readUntrackedNumstats(cwd, "GitCore.readDiffStats")
          : [];
        const totals = summarizeGitNumstatOutputs([tracked, ...untracked]);
        return {
          additions: totals.insertions,
          deletions: totals.deletions,
          fileCount: totals.files.length,
        };
      });

    const prepareCommitContext: GitCoreShape["prepareCommitContext"] = (cwd, filePaths) =>
      Effect.gen(function* () {
        if (filePaths && filePaths.length > 0) {
          if (filePaths.some((filePath) => filePath.includes("\0"))) {
            return yield* createGitCommandError(
              "GitCore.prepareCommitContext.addSelected",
              cwd,
              ["add", "-A"],
              "Selected file paths cannot contain NUL characters.",
            );
          }
          yield* executeGit(
            "GitCore.prepareCommitContext.reset",
            cwd,
            ["reset"],
            GIT_MUTATION_OPTIONS,
          ).pipe(Effect.catch(() => Effect.void));
          // A pathspec file avoids OS argument-size limits for large selections.
          yield* Effect.scoped(
            Effect.gen(function* () {
              const directory = yield* fileSystem.makeTempDirectoryScoped({
                prefix: "synara-git-pathspec-",
              });
              const pathspec = nodePath.join(directory, "paths");
              yield* fileSystem.writeFileString(pathspec, `${filePaths.join("\0")}\0`);
              yield* executeGit(
                "GitCore.prepareCommitContext.addSelected",
                cwd,
                ["add", "-A", `--pathspec-from-file=${pathspec}`, "--pathspec-file-nul"],
                GIT_MUTATION_OPTIONS,
              );
            }),
          ).pipe(
            Effect.mapError(
              toGitCommandError(
                {
                  operation: "GitCore.prepareCommitContext.addSelected",
                  cwd,
                  args: ["add", "-A"],
                },
                "failed to stage selected files.",
              ),
            ),
          );
        } else {
          yield* executeGit(
            "GitCore.prepareCommitContext.addAll",
            cwd,
            ["add", "-A"],
            GIT_MUTATION_OPTIONS,
          );
        }

        const stagedSummary = yield* executeGit(
          "GitCore.prepareCommitContext.stagedSummary",
          cwd,
          ["diff", "--cached", "--name-status"],
          GIT_MUTATION_OPTIONS,
        ).pipe(Effect.map((result) => result.stdout.trim()));
        if (stagedSummary.length === 0) {
          return null;
        }

        // Message generation only needs a bounded preview. A large patch must
        // not prevent committing the complete staged contents.
        const stagedPatch = yield* executeGit(
          "GitCore.prepareCommitContext.stagedPatch",
          cwd,
          ["diff", "--cached", "--patch", "--minimal", "--no-ext-diff", "--no-textconv"],
          GIT_MUTATION_OPTIONS,
        ).pipe(Effect.map((result) => result.stdout));

        return {
          stagedSummary,
          stagedPatch,
        };
      });

    const commit: GitCoreShape["commit"] = (cwd, subject, body, options?: GitCommitOptions) =>
      Effect.gen(function* () {
        const args = ["commit", "-m", subject];
        const trimmedBody = body.trim();
        if (trimmedBody.length > 0) {
          args.push("-m", trimmedBody);
        }
        const progress = options?.progress
          ? {
              ...(options.progress.onOutputLine
                ? {
                    onStdoutLine: (line: string) =>
                      options.progress?.onOutputLine?.({ stream: "stdout", text: line }) ??
                      Effect.void,
                    onStderrLine: (line: string) =>
                      options.progress?.onOutputLine?.({ stream: "stderr", text: line }) ??
                      Effect.void,
                  }
                : {}),
              ...(options.progress.onHookStarted
                ? { onHookStarted: options.progress.onHookStarted }
                : {}),
              ...(options.progress.onHookFinished
                ? { onHookFinished: options.progress.onHookFinished }
                : {}),
            }
          : null;
        yield* executeGit("GitCore.commit.commit", cwd, args, {
          ...GIT_MUTATION_OPTIONS,
          ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
          ...(progress ? { progress } : {}),
        }).pipe(Effect.asVoid);
        const commitSha = yield* runGitStdout("GitCore.commit.revParseHead", cwd, [
          "rev-parse",
          "HEAD",
        ]).pipe(Effect.map((stdout) => stdout.trim()));

        return { commitSha };
      });

    const pushCurrentBranch: GitCoreShape["pushCurrentBranch"] = (cwd, fallbackBranch) =>
      Effect.gen(function* () {
        const details = yield* readActionStatus(cwd);
        const branch = details.branch ?? fallbackBranch;
        if (!branch) {
          return yield* createGitCommandError(
            "GitCore.pushCurrentBranch",
            cwd,
            ["push"],
            "Cannot push from detached HEAD.",
          );
        }

        const hasNoLocalDelta = details.aheadCount === 0 && details.behindCount === 0;
        if (hasNoLocalDelta) {
          if (details.hasUpstream) {
            return {
              status: "skipped_up_to_date" as const,
              branch,
              ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
            };
          }

          const comparableBaseBranch = yield* resolveBaseBranchForNoUpstream(cwd, branch).pipe(
            Effect.catch(() => Effect.succeed(null)),
          );
          if (comparableBaseBranch) {
            const publishRemoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
              Effect.catch(() => Effect.succeed(null)),
            );
            if (!publishRemoteName) {
              return {
                status: "skipped_up_to_date" as const,
                branch,
              };
            }

            const hasRemoteBranch = yield* remoteBranchExists(cwd, publishRemoteName, branch).pipe(
              Effect.catch(() => Effect.succeed(false)),
            );
            if (hasRemoteBranch) {
              return {
                status: "skipped_up_to_date" as const,
                branch,
              };
            }
          }
        }

        if (!details.hasUpstream) {
          const publishRemoteName = yield* resolvePushRemoteName(cwd, branch);
          if (!publishRemoteName) {
            return yield* createGitCommandError(
              "GitCore.pushCurrentBranch",
              cwd,
              ["push"],
              "Cannot push because no git remote is configured for this repository.",
            );
          }
          yield* executeGit(
            "GitCore.pushCurrentBranch.pushWithUpstream",
            cwd,
            ["push", "-u", publishRemoteName, branch],
            GIT_MUTATION_OPTIONS,
          );
          return {
            status: "pushed" as const,
            branch,
            upstreamBranch: `${publishRemoteName}/${branch}`,
            setUpstream: true,
          };
        }

        const currentUpstream = yield* resolveCurrentUpstream(cwd).pipe(
          Effect.catch(() => Effect.succeed(null)),
        );
        if (currentUpstream) {
          yield* executeGit(
            "GitCore.pushCurrentBranch.pushUpstream",
            cwd,
            ["push", currentUpstream.remoteName, `HEAD:${currentUpstream.upstreamBranch}`],
            GIT_MUTATION_OPTIONS,
          );
          return {
            status: "pushed" as const,
            branch,
            upstreamBranch: currentUpstream.upstreamRef,
            setUpstream: false,
          };
        }

        yield* executeGit("GitCore.pushCurrentBranch.push", cwd, ["push"], GIT_MUTATION_OPTIONS);
        return {
          status: "pushed" as const,
          branch,
          ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
          setUpstream: false,
        };
      });

    const pullCurrentBranch: GitCoreShape["pullCurrentBranch"] = (cwd) =>
      Effect.gen(function* () {
        const details = yield* statusDetails(cwd);
        const branch = details.branch;
        if (!branch) {
          return yield* createGitCommandError(
            "GitCore.pullCurrentBranch",
            cwd,
            ["pull", "--ff-only"],
            "Cannot pull from detached HEAD.",
          );
        }
        if (!details.hasUpstream) {
          return yield* createGitCommandError(
            "GitCore.pullCurrentBranch",
            cwd,
            ["pull", "--ff-only"],
            "Current branch has no upstream configured. Push with upstream first.",
          );
        }
        const beforeSha = yield* runGitStdout(
          "GitCore.pullCurrentBranch.beforeSha",
          cwd,
          ["rev-parse", "HEAD"],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim()));
        yield* executeGit("GitCore.pullCurrentBranch.pull", cwd, ["pull", "--ff-only"], {
          timeoutMs: 30_000,
          fallbackErrorMessage: "git pull failed",
        }).pipe(
          Effect.mapError((error) => {
            const friendlyDetail = explainPullBlockedByLocalChanges(error);
            if (!friendlyDetail) return error;
            return createGitCommandError(
              "GitCore.pullCurrentBranch.pull",
              cwd,
              ["pull", "--ff-only"],
              friendlyDetail,
              error,
            );
          }),
        );
        const afterSha = yield* runGitStdout(
          "GitCore.pullCurrentBranch.afterSha",
          cwd,
          ["rev-parse", "HEAD"],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim()));

        const refreshed = yield* statusDetails(cwd);
        return {
          status: beforeSha.length > 0 && beforeSha === afterSha ? "skipped_up_to_date" : "pulled",
          branch,
          upstreamBranch: refreshed.upstreamRef,
        };
      });

    const readRangeContext: GitCoreShape["readRangeContext"] = (cwd, baseBranch) =>
      Effect.gen(function* () {
        const range = `${baseBranch}..HEAD`;
        const [commitSummary, diffSummary, diffPatchResult] = yield* Effect.all(
          [
            runGitStdout("GitCore.readRangeContext.log", cwd, ["log", "--oneline", range]),
            runGitStdout("GitCore.readRangeContext.diffStat", cwd, ["diff", "--stat", range]),
            execute({
              operation: "GitCore.readRangeContext.diffPatch",
              cwd,
              args: ["diff", "--patch", "--minimal", "--no-ext-diff", "--no-textconv", range],
              maxOutputBytes: 10_000_000,
            }),
          ],
          { concurrency: "unbounded" },
        );
        const diffPatch = diffPatchResult.stdout;

        return {
          commitSummary,
          diffSummary,
          diffPatch,
        };
      });

    const readConfigValue: GitCoreShape["readConfigValue"] = (cwd, key) =>
      runGitStdout("GitCore.readConfigValue", cwd, ["config", "--get", key], true).pipe(
        Effect.map((stdout) => stdout.trim()),
        Effect.map((trimmed) => (trimmed.length > 0 ? trimmed : null)),
      );

    // ── branch merge hints ──
    //
    // Two phases, because the pane needs its rows before it needs its badges.
    // `listBranches` answers the ancestry question only: one `for-each-ref` per base answers
    // `merged` (ahead 0) or `unmerged` for every branch at once. The smart selection reads
    // that state, so the walk, the lane layout and the scroll position are settled before
    // any proof runs. A refinement only upgrades `unmerged` to `rebase-merged` or
    // `squash-merged`; it never selects, reorders, or downgrades a row.
    //
    // `refineBranchMergeStates` then proves the states that need real work for the refs the
    // reader is looking at: a rebase left patch-equivalent commits behind, and a squash
    // merge left no ancestry edge at all. `git cherry` answers the first, and one batched
    // `merge-tree` process answers the second for the refs cherry could not settle.
    const BRANCH_MERGE_AHEAD_LIMIT = 200;
    // Every probe below is a single git process; this is the per-process ceiling.
    const BRANCH_MERGE_COMMAND_TIMEOUT_MS = 5_000;
    // Eight `git cherry` processes at once keep the caller's own limit (git spawns no
    // children here) while halving the wall time of the bounded batch.
    const BRANCH_MERGE_CHERRY_CONCURRENCY = 8;
    const BRANCH_MERGE_CHERRY_BUDGET_MS = 1_500;
    // A squash merge leaves no ancestry edge, so the graph can only draw a dashed hint to
    // the commit that first carried the branch's content. Finding it is a binary search over
    // the base's first-parent history with one merge probe per halving. Bound the window and
    // the time: a long-lived branch must not turn a badge read into a full history walk.
    const BRANCH_MERGE_TARGET_CANDIDATE_LIMIT = 512;
    const BRANCH_MERGE_TARGET_BUDGET_MS = 800;
    // Proving a state is work over one (base tip, ref tip) pair, and the same pair answers
    // the same way until one of them moves. The cache belongs to this GitCore instance, which
    // is a singleton layer in production and one instance per test repository, so an entry
    // can never leak between repositories. It is deliberately not on the request.
    const BRANCH_MERGE_REFINEMENT_CACHE_CAPACITY = 256;
    const branchMergeRefinementCache = new Map<
      string,
      { readonly state: GitBranchMergeState; readonly targetSha?: string }
    >();
    /** Last base tip seen per `(cwd, baseRef)`, so a fetch that moves it can clear the cache. */
    const branchMergeBaseTipByCwd = new Map<string, string>();

    /**
     * A proof is keyed by the pair it was computed over *and* by the opt-in reads it covers:
     * a squash badge without its landing commit is a different answer than one with it, so
     * asking for targets later must not be served the cheaper proof.
     */
    const branchMergeRefinementCacheKey = (
      cwd: string,
      baseTip: string,
      refTip: string,
      options: { readonly targets: boolean },
    ): string => `${cwd}\u0000${baseTip}\u0000${refTip}\u0000${options.targets ? "t" : ""}`;

    /** Records a proof, keeping the cache bounded by dropping the oldest pair. */
    const rememberBranchMergeRefinement = (
      key: string,
      value: { readonly state: GitBranchMergeState; readonly targetSha?: string },
    ) => {
      if (branchMergeRefinementCache.size >= BRANCH_MERGE_REFINEMENT_CACHE_CAPACITY) {
        const oldest = branchMergeRefinementCache.keys().next().value;
        if (oldest !== undefined) branchMergeRefinementCache.delete(oldest);
      }
      branchMergeRefinementCache.set(key, value);
    };

    // A proof is only true for the tips it was computed over: a moved ref misses its own
    // entry, and a fetch that moves the base makes every proof against the old tip stale.
    const forgetBranchMergeRefinementsForMovedBase = (
      cwd: string,
      baseRef: string,
      baseTip: string,
    ) => {
      const trackedKey = `${cwd}\u0000${baseRef}`;
      const previous = branchMergeBaseTipByCwd.get(trackedKey);
      if (previous === baseTip) return;
      branchMergeBaseTipByCwd.set(trackedKey, baseTip);
      if (previous === undefined) return;
      const prefix = `${cwd}\u0000`;
      for (const key of [...branchMergeRefinementCache.keys()]) {
        if (key.startsWith(prefix)) branchMergeRefinementCache.delete(key);
      }
    };

    const runMergeGit = (
      operation: string,
      cwd: string,
      args: ReadonlyArray<string>,
      options: {
        readonly timeoutMs?: number;
        readonly env?: Readonly<Record<string, string>>;
        readonly stdin?: string;
      } = {},
    ): Effect.Effect<ExecuteGitResult | null> =>
      executeGit(operation, cwd, args, {
        timeoutMs: options.timeoutMs ?? BRANCH_MERGE_COMMAND_TIMEOUT_MS,
        allowNonZeroExit: true,
        ...(options.env ? { env: options.env } : {}),
        ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      }).pipe(Effect.catch(() => Effect.succeed(null)));

    /** Which default branch each ref is compared with. */
    interface BranchMergeBasePlan {
      readonly existingRefs: ReadonlySet<string>;
      /** Every existing ref's tip, read in the same call that lists the refs. */
      readonly tipsByRef: ReadonlyMap<string, string>;
      readonly resolveBaseRef: (branch: { readonly remoteName?: string }) => string | null;
      readonly resolveAlternateBaseRef: (branch: { readonly remoteName?: string }) => string | null;
    }

    /**
     * A local branch is compared with the local default (or the newer remote default); a
     * remote branch with its own remote's default. Each falls back to the other when the
     * preferred one is gone.
     */
    const resolveBranchMergeBasePlan = (
      cwd: string,
      defaultBranch: string | null,
      remoteNames: ReadonlyArray<string>,
    ): Effect.Effect<BranchMergeBasePlan | null> =>
      Effect.gen(function* () {
        // One listing answers both questions the refinement needs to start: which refs exist
        // (a ref that vanished cannot be handed to a batch) and what each tip is (a proof is
        // only valid for the pair it was computed over). Reading the tip here also means the
        // refinement does not spawn one `rev-parse` per ref.
        const refsResult = yield* runMergeGit("GitCore.listBranches.mergeStateRefs", cwd, [
          "for-each-ref",
          "--format=%(refname)%09%(objectname)",
          "refs/heads",
          "refs/remotes",
        ]);
        if (refsResult === null || refsResult.code !== 0) {
          return null;
        }
        const existingRefs = new Set<string>();
        const tipsByRef = new Map<string, string>();
        for (const line of refsResult.stdout.split("\n")) {
          const [ref, tip] = line.trim().split("\t");
          if (!ref || ref.length === 0) continue;
          existingRefs.add(ref);
          if (tip && tip.length > 0) tipsByRef.set(ref, tip);
        }

        // A repository whose `origin/HEAD` is unset has no reported default, so the
        // conventional names still give the hint a base when one of them exists locally.
        const localDefaultRefs = [
          ...(defaultBranch === null ? [] : [`refs/heads/${defaultBranch}`]),
          "refs/heads/main",
          "refs/heads/master",
        ];
        const remoteDefaultRefs = remoteNames.flatMap((remoteName) =>
          [...new Set([...(defaultBranch === null ? [] : [defaultBranch]), "main", "master"])].map(
            (name) => `refs/remotes/${remoteName}/${name}`,
          ),
        );
        // A checkout that has not pulled has a local default behind the remote one. Comparing
        // a branch with that stale tip hides every squash merge that landed upstream since, so
        // prefer the primary remote's default whenever the local tip is its ancestor.
        const primaryRemoteName = remoteNames.includes("origin")
          ? "origin"
          : (remoteNames[0] ?? null);
        const localDefaultRef = localDefaultRefs.find((ref) => existingRefs.has(ref)) ?? null;
        const primaryRemoteDefaultRef =
          primaryRemoteName === null
            ? null
            : (remoteDefaultRefs.find((ref) =>
                ref.startsWith(`refs/remotes/${primaryRemoteName}/`),
              ) ?? null);
        const preferRemoteDefault =
          localDefaultRef !== null &&
          primaryRemoteDefaultRef !== null &&
          (yield* runMergeGit("GitCore.listBranches.mergeStateBaseAncestry", cwd, [
            "merge-base",
            "--is-ancestor",
            localDefaultRef,
            primaryRemoteDefaultRef,
          ]))?.code === 0;
        // The two defaults hold different work only when each has a commit the other lacks.
        // When the local tip is behind the remote, or the remote is an ancestor of the local
        // tip, one of them already contains everything and a second pass would repeat work
        // for every branch.
        const defaultsDiverged =
          localDefaultRef !== null &&
          primaryRemoteDefaultRef !== null &&
          !preferRemoteDefault &&
          (yield* runMergeGit("GitCore.listBranches.mergeStateBaseDiverged", cwd, [
            "merge-base",
            "--is-ancestor",
            primaryRemoteDefaultRef,
            localDefaultRef,
          ]))?.code !== 0;
        const resolveBaseRef = (branch: { readonly remoteName?: string }): string | null => {
          const candidates = branch.remoteName
            ? [
                ...remoteDefaultRefs.filter((ref) =>
                  ref.startsWith(`refs/remotes/${branch.remoteName}/`),
                ),
                ...localDefaultRefs,
                ...remoteDefaultRefs,
              ]
            : preferRemoteDefault && primaryRemoteDefaultRef !== null
              ? [primaryRemoteDefaultRef, ...localDefaultRefs, ...remoteDefaultRefs]
              : [...localDefaultRefs, ...remoteDefaultRefs];
          return candidates.find((ref) => existingRefs.has(ref)) ?? null;
        };
        // A local default with its own unpushed commit is diverged from the remote one: a
        // branch merged into either of them is merged. Check the other default too, so the
        // badge does not depend on which side of the divergence won.
        const resolveAlternateBaseRef = (branch: {
          readonly remoteName?: string;
        }): string | null => {
          if (!defaultsDiverged || branch.remoteName !== undefined) return null;
          const preferred = resolveBaseRef(branch);
          if (preferred === null) return null;
          const alternate =
            preferred === primaryRemoteDefaultRef ? localDefaultRef : primaryRemoteDefaultRef;
          return alternate !== null && alternate !== preferred && existingRefs.has(alternate)
            ? alternate
            : null;
        };
        return { existingRefs, tipsByRef, resolveBaseRef, resolveAlternateBaseRef };
      });

    /**
     * Phase one: the ancestry answer only. `%(ahead-behind:<base>)` reports `<ahead> <behind>`
     * per ref, so one call per base answers `merged` (ahead 0) or `unmerged` for every branch
     * at once. That is the same state the full read used to report before proving a rebase or
     * a squash, so the pane's selection is final at first paint. Nothing here diffs a
     * branch's commits.
     */
    const readBranchAncestryStates = (
      cwd: string,
      branches: ReadonlyArray<{ readonly ref: string; readonly remoteName?: string }>,
      defaultBranch: string | null,
      remoteNames: ReadonlyArray<string>,
    ): Effect.Effect<ReadonlyMap<string, GitBranchMergeState>> =>
      Effect.gen(function* () {
        const states = new Map<string, GitBranchMergeState>();
        if (branches.length === 0) {
          return states;
        }

        // A local branch can be checked against two defaults when they diverged, so one ref
        // may be written twice. The settled state always wins, so whichever base answers
        // first cannot hide the other's answer.
        const mergeStateRank: Readonly<Record<GitBranchMergeState, number>> = {
          merged: 3,
          "rebase-merged": 3,
          "squash-merged": 3,
          unmerged: 2,
          unknown: 1,
        };
        const setState = (ref: string, state: GitBranchMergeState) => {
          const current = states.get(ref);
          if (current !== undefined && mergeStateRank[state] < mergeStateRank[current]) return;
          states.set(ref, state);
        };
        const plan = yield* resolveBranchMergeBasePlan(cwd, defaultBranch, remoteNames);
        if (plan === null) {
          return states;
        }

        const byBaseRef = new Map<
          string,
          Array<{ readonly ref: string; readonly remoteName?: string }>
        >();
        for (const branch of branches) {
          const baseRef = plan.resolveBaseRef(branch);
          if (baseRef === null) {
            setState(branch.ref, "unknown");
            continue;
          }
          for (const candidate of [baseRef, plan.resolveAlternateBaseRef(branch)]) {
            if (candidate === null) continue;
            const group = byBaseRef.get(candidate) ?? [];
            if (group.some((entry) => entry.ref === branch.ref)) continue;
            group.push(branch);
            byBaseRef.set(candidate, group);
          }
        }

        for (const [baseRef, group] of byBaseRef) {
          // One call reports the ancestry of every ref against this base.
          const aheadResult = yield* runMergeGit("GitCore.listBranches.mergeStateAhead", cwd, [
            "for-each-ref",
            `--format=%(refname)%09%(ahead-behind:${baseRef})`,
            "refs/heads",
            "refs/remotes",
          ]);
          if (aheadResult !== null && aheadResult.code === 0) {
            const aheadByRef = parseAheadCounts(aheadResult.stdout);
            for (const branch of group) {
              const ahead = aheadByRef.get(branch.ref);
              if (ahead === undefined) {
                setState(branch.ref, "unknown");
                continue;
              }
              if (ahead === 0) {
                setState(branch.ref, "merged");
              } else if (ahead > BRANCH_MERGE_AHEAD_LIMIT) {
                // Proving a branch with a long unique history costs seconds per branch; no
                // badge is more honest than a wrong one. `unknown` keeps the row out of the
                // "already merged" group rather than claiming it is still open.
                setState(branch.ref, "unknown");
              } else {
                setState(branch.ref, "unmerged");
              }
            }
            continue;
          }

          // Older Git, or a ref the atom cannot resolve: fall back to the previous ancestry
          // read. A ref that is not an ancestor stays `unmerged` for the refinement to
          // disprove; without the atom there is no count and therefore no `unknown`.
          const mergedResult = yield* runMergeGit("GitCore.listBranches.mergeStateAncestry", cwd, [
            "for-each-ref",
            `--merged=${baseRef}`,
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
          ]);
          if (mergedResult === null || mergedResult.code !== 0) {
            for (const branch of group) setState(branch.ref, "unknown");
            continue;
          }
          const mergedRefs = new Set(
            mergedResult.stdout
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.length > 0),
          );
          for (const branch of group) {
            setState(branch.ref, mergedRefs.has(branch.ref) ? "merged" : "unmerged");
          }
        }

        return states;
      });

    /**
     * `merge-tree --write-tree --no-messages -z --stdin` prints one record per input line:
     * `<status>\0<tree>\0` plus, for a conflicted merge, its (mode, oid, stage, path) fields,
     * and the record's own terminating NUL. Status 1 is a clean merge and 0 is one with
     * conflicts; a tree is written either way. The framing is only described in the manual,
     * so it is pinned by the batch test and any surprise falls back to one probe per ref
     * rather than being read as a state.
     */
    interface BranchMergeProbe {
      readonly ref: string;
      readonly baseRef: string;
    }

    /**
     * One `merge-tree --stdin` process for a whole batch, returning the merged tree per
     * probe in input order, or `null` when the batch gave no answer that can be matched to
     * the probes.
     *
     * Git reads the whole input before merging: a line naming a ref that disappeared after
     * the tip read fails the process and the records already written cover only a prefix.
     * Positionally zipping that prefix would hand every later probe its neighbour's tree, so
     * any non-zero exit and any record count other than the probe count reject the batch and
     * the caller probes each ref on its own. Status bytes are part of the record (1 is a
     * clean merge, 0 a conflicted one), never an exit code.
     */
    const readMergedTrees = (
      cwd: string,
      probes: ReadonlyArray<BranchMergeProbe>,
      objectsEnv: Readonly<Record<string, string>>,
    ): Effect.Effect<ReadonlyArray<string | null> | null> =>
      Effect.gen(function* () {
        if (probes.length === 0) return [];
        // A name holding whitespace, a newline, or a NUL would split or merge input lines
        // and shift every record after it, so such a batch is refused and each ref is
        // probed on its own. Branches read from `for-each-ref` never carry one.
        if (probes.some((probe) => /[\s\0]/.test(probe.baseRef) || /[\s\0]/.test(probe.ref))) {
          return null;
        }
        const lines = probes.map((probe) => `${probe.baseRef} ${probe.ref}`);
        const result = yield* runMergeGit(
          "GitCore.refineBranchMergeStates.mergeTreeBatch",
          cwd,
          ["merge-tree", "--write-tree", "--no-messages", "-z", "--stdin"],
          { env: objectsEnv, stdin: `${lines.join("\n")}\n` },
        );
        if (result === null || result.code !== 0) return null;
        const trees = parseMergeTreeBatch(result.stdout);
        return trees.length === probes.length ? trees : null;
      });

    /** The pre-batch form: a Git older than 2.38, or a batch one ref spoiled. */
    const readMergedTreePerRef = (
      cwd: string,
      probe: BranchMergeProbe,
      objectsEnv: Readonly<Record<string, string>>,
    ): Effect.Effect<string | null> =>
      Effect.gen(function* () {
        const result = yield* runMergeGit(
          "GitCore.refineBranchMergeStates.mergeTree",
          cwd,
          ["merge-tree", "--write-tree", "--no-messages", probe.baseRef, probe.ref],
          { env: objectsEnv },
        );
        // 1 is a conflict: the branch and the default disagree, so nothing is proven.
        if (result === null || result.code !== 0) return null;
        const tree = result.stdout.split("\n")[0]?.trim() ?? "";
        return tree.length > 0 ? tree : null;
      });

    const readBaseTree = (
      cwd: string,
      baseRef: string,
      cache: Map<string, string | null>,
    ): Effect.Effect<string | null> =>
      Effect.suspend(() => {
        const cached = cache.get(baseRef);
        if (cached !== undefined) return Effect.succeed(cached);
        return runMergeGit("GitCore.refineBranchMergeStates.baseTree", cwd, [
          "rev-parse",
          `${baseRef}^{tree}`,
        ]).pipe(
          Effect.map((result) => {
            const tree = result?.code === 0 ? result.stdout.trim() : "";
            const value = tree.length > 0 ? tree : null;
            cache.set(baseRef, value);
            return value;
          }),
        );
      });

    /**
     * Resolves every ref to its commit id. The plan's listing already carries the tip of every
     * existing ref, so the common case spawns nothing; a name it could not answer — a short
     * branch name, a tag, or a raw revision the caller passed — is peeled with one bounded
     * `rev-parse` per ref, and a name that does not resolve is simply absent from the map.
     */
    const resolveBranchMergeTips = (
      cwd: string,
      refs: ReadonlyArray<string>,
      knownTips: ReadonlyMap<string, string>,
    ): Effect.Effect<ReadonlyMap<string, string>> =>
      Effect.gen(function* () {
        const tips = new Map<string, string>();
        for (const ref of new Set(refs)) {
          // A leading `-` never reaches git: the contract rejects it, and the service is
          // called directly as well.
          if (ref.startsWith("-")) continue;
          const known = knownTips.get(ref);
          if (known !== undefined) {
            tips.set(ref, known);
            continue;
          }
          const result = yield* runMergeGit("GitCore.refineBranchMergeStates.tip", cwd, [
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            `${ref}^{commit}`,
          ]);
          const sha = result?.code === 0 ? result.stdout.trim() : "";
          if (sha.length > 0) tips.set(ref, sha);
        }
        return tips;
      });

    /**
     * Maps a caller-supplied revision onto the full ref it names, so the refinement compares
     * the same ref `listBranches` reported a state for.
     */
    const resolveBranchMergeRef = (
      requested: string,
      plan: BranchMergeBasePlan,
      remoteNames: ReadonlyArray<string>,
    ): { readonly ref: string; readonly baseRefs: ReadonlyArray<string> } => {
      const candidates = [`refs/heads/${requested}`, `refs/remotes/${requested}`, requested];
      const ref = candidates.find((candidate) => plan.existingRefs.has(candidate)) ?? requested;
      const remotePrefix = "refs/remotes/";
      const parsedRemote = ref.startsWith(remotePrefix)
        ? parseRemoteRefWithRemoteNames(ref.slice(remotePrefix.length), remoteNames)
        : null;
      const branch = parsedRemote === null ? {} : { remoteName: parsedRemote.remoteName };
      // A local branch checked against two diverged defaults is proven against either of
      // them, exactly as the ancestry read reports it: whichever base proves it wins.
      return {
        ref,
        baseRefs: [plan.resolveBaseRef(branch), plan.resolveAlternateBaseRef(branch)].filter(
          (baseRef): baseRef is string => baseRef !== null,
        ),
      };
    };

    /**
     * Runs `use` with the scratch object database. `--write-tree` writes a real tree, so the
     * object directory points at a temporary directory with the repository's objects as an
     * alternate: a badge read must not add objects to the user's repository, and a read-only
     * checkout still answers. When the scratch directory cannot be made (a removed checkout,
     * an unreadable object path) `use` runs without it, because the probe answers are still
     * worth having.
     */
    const withBranchMergeObjectDirectory = <A>(
      cwd: string,
      use: (objectsEnv: Readonly<Record<string, string>>) => Effect.Effect<A>,
    ): Effect.Effect<A> =>
      Effect.scoped(
        Effect.gen(function* () {
          const objectsEnv = yield* Effect.gen(function* () {
            const objectsResult = yield* runMergeGit(
              "GitCore.listBranches.mergeStateObjects",
              cwd,
              ["rev-parse", "--git-path", "objects"],
            );
            if (objectsResult === null || objectsResult.code !== 0) return null;
            const objectsPath = path.resolve(cwd, objectsResult.stdout.trim());
            const scratchDir = yield* fileSystem
              .makeTempDirectoryScoped({ prefix: "synara-git-merge-" })
              .pipe(Effect.catch(() => Effect.succeed(null)));
            if (scratchDir === null) return null;
            return {
              GIT_OBJECT_DIRECTORY: scratchDir,
              GIT_ALTERNATE_OBJECT_DIRECTORIES: objectsPath,
            } satisfies Readonly<Record<string, string>>;
          });
          return yield* use(objectsEnv ?? {});
        }),
      );

    /**
     * The base commit that first carried each branch's content, so the graph can draw a
     * dashed hint to where a squash merge landed. The predicate is monotone over the base's
     * first-parent chain, so it is a binary search; a later revert makes the newest probe
     * fail and the hint is simply omitted. One shared deadline bounds the whole lookup, so a
     * pane with several squash-merged rows pays one budget rather than one per row.
     */
    const resolveBranchMergeTargets = (
      cwd: string,
      probes: ReadonlyArray<BranchMergeProbe>,
      objectsEnv: Readonly<Record<string, string>>,
    ): Effect.Effect<ReadonlyMap<string, string>> =>
      Effect.gen(function* () {
        const targets = new Map<string, string>();
        if (probes.length === 0) return targets;
        const deadline = Date.now() + BRANCH_MERGE_TARGET_BUDGET_MS;
        const candidateTrees = new Map<string, string | null>();

        const readCandidateTree = (sha: string): Effect.Effect<string | null> =>
          Effect.suspend(() => {
            const cached = candidateTrees.get(sha);
            if (cached !== undefined) return Effect.succeed(cached);
            return runMergeGit("GitCore.refineBranchMergeStates.targetTree", cwd, [
              "rev-parse",
              `${sha}^{tree}`,
            ]).pipe(
              Effect.map((result) => {
                const tree = result?.code === 0 ? result.stdout.trim() : "";
                const value = tree.length > 0 ? tree : null;
                candidateTrees.set(sha, value);
                return value;
              }),
            );
          });

        /** `true` when merging the branch onto the candidate adds nothing to it. */
        const containsBranch = (sha: string, ref: string): Effect.Effect<boolean | null> =>
          Effect.gen(function* () {
            if (Date.now() > deadline) return null;
            const tree = yield* readCandidateTree(sha);
            if (tree === null) return null;
            const mergedTree = yield* readMergedTreePerRef(cwd, { baseRef: sha, ref }, objectsEnv);
            return mergedTree === null ? null : mergedTree === tree;
          });

        const findTarget = (probe: BranchMergeProbe): Effect.Effect<string | null> =>
          Effect.gen(function* () {
            const candidatesResult = yield* runMergeGit(
              "GitCore.refineBranchMergeStates.targetCandidates",
              cwd,
              [
                "rev-list",
                "--first-parent",
                `--max-count=${BRANCH_MERGE_TARGET_CANDIDATE_LIMIT}`,
                probe.baseRef,
                "--not",
                probe.ref,
              ],
            );
            if (candidatesResult === null || candidatesResult.code !== 0) return null;
            const candidates = candidatesResult.stdout
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.length > 0);
            const newest = candidates[0];
            if (newest === undefined) return null;
            if ((yield* containsBranch(newest, probe.ref)) !== true) return null;
            // Newest first: find the oldest candidate that still carries the content.
            let low = 0;
            let high = candidates.length - 1;
            let answer = 0;
            while (low <= high) {
              const mid = Math.floor((low + high) / 2);
              const found = yield* containsBranch(candidates[mid]!, probe.ref);
              if (found === null) return null;
              if (found) {
                answer = mid;
                low = mid + 1;
              } else {
                high = mid - 1;
              }
            }
            // A truncated window whose oldest candidate already contains the content cannot
            // prove where the transition is; an arbitrary old row would misdraw the graph.
            if (
              answer === candidates.length - 1 &&
              candidates.length === BRANCH_MERGE_TARGET_CANDIDATE_LIMIT
            ) {
              return null;
            }
            return candidates[answer] ?? null;
          });

        for (const probe of probes) {
          if (Date.now() > deadline) break;
          const target = yield* findTarget(probe);
          if (target !== null) targets.set(probe.ref, target);
        }
        return targets;
      }).pipe(Effect.catch(() => Effect.succeed(new Map<string, string>())));

    /**
     * Phase two: prove the expensive states for a bounded set of refs.
     *
     * Order is cheapest first, and each step only sees the refs the previous one could not
     * settle:
     *  1. `git cherry` (8 at a time) tells a rebase from a squash: a `+` line is a commit
     *     whose patch is missing from the base, so no `+` lines are a rebase or cherry-pick
     *     and no lines at all means the base already contains the branch;
     *  2. one `merge-tree --stdin` batch writes the merge tree of every remaining ref, and a
     *     tree equal to the base's own means the branch merges back adding nothing: a
     *     squash merge;
     *  3. opt-in: the base commit each squash landed on, for the dashed graph hint.
     *
     * A ref no step proves, or one the budgets cut short, keeps `unmerged`, which is what the
     * pane showed before the refinement landed. A later change to the same files makes the
     * tree check non-empty, so such a squash also stays `unmerged` rather than being guessed.
     */
    const refineBranchMergeStates: GitCoreShape["refineBranchMergeStates"] = (input) =>
      Effect.gen(function* () {
        const requested = [
          ...new Set(input.refs.map((ref) => ref.trim()).filter((ref) => ref.length > 0)),
        ];
        // The service is called directly as well as through the contract, so both limits are
        // enforced here too.
        if (requested.length === 0) {
          return yield* createGitCommandError(
            "GitCore.refineBranchMergeStates",
            input.cwd,
            ["merge-tree"],
            "Select at least one ref to refine.",
          );
        }
        if (requested.length > MAX_GIT_COMMIT_HISTORY_REFS) {
          return yield* createGitCommandError(
            "GitCore.refineBranchMergeStates",
            input.cwd,
            ["merge-tree"],
            `At most ${MAX_GIT_COMMIT_HISTORY_REFS} refs can be refined at once.`,
          );
        }

        const [defaultBranch, remoteNames] = yield* Effect.all(
          [
            resolvePrimaryRemoteName(input.cwd).pipe(
              Effect.flatMap((remoteName) => resolveDefaultBranchName(input.cwd, remoteName)),
              Effect.catch(() => Effect.succeed(null)),
            ),
            runGitStdout(
              "GitCore.refineBranchMergeStates.remoteNames",
              input.cwd,
              ["remote"],
              true,
            ).pipe(
              Effect.map((stdout) => parseRemoteNames(stdout)),
              Effect.catch(() => Effect.succeed([] as ReadonlyArray<string>)),
            ),
          ],
          { concurrency: "unbounded" },
        );

        const plan = yield* resolveBranchMergeBasePlan(input.cwd, defaultBranch, remoteNames);
        if (plan === null) return { entries: [] };

        const resolved = requested.map((ref) => ({
          requested: ref,
          ...resolveBranchMergeRef(ref, plan, remoteNames),
        }));

        // Tip maps are read before any cache lookup, because a proof is only valid for the
        // tips it was computed over: a moved ref misses its own entry, and a fetch that moved
        // the base clears every proof taken against the old tip.
        const refTips = yield* resolveBranchMergeTips(
          input.cwd,
          resolved.map((entry) => entry.ref),
          plan.tipsByRef,
        );
        const baseRefs = [...new Set(resolved.flatMap((entry) => entry.baseRefs))];
        const baseTips = yield* resolveBranchMergeTips(input.cwd, baseRefs, plan.tipsByRef);
        for (const baseRef of baseRefs) {
          const baseTip = baseTips.get(baseRef);
          if (baseTip !== undefined) {
            forgetBranchMergeRefinementsForMovedBase(input.cwd, baseRef, baseTip);
          }
        }

        /** One ref proven against one base; a ref with two bases has two of these. */
        interface RefinementProbe extends BranchMergeProbe {
          readonly requested: string;
          readonly refTip: string;
          readonly baseTip: string;
        }
        type Proof = { readonly state: GitBranchMergeState; readonly targetSha?: string };
        const refinementOptions = { targets: input.includeSquashTargets === true };
        const entries = new Map<string, Proof>();
        const mergeStateRank: Readonly<Record<GitBranchMergeState, number>> = {
          merged: 3,
          "rebase-merged": 3,
          "squash-merged": 3,
          unmerged: 2,
          unknown: 1,
        };
        // A local branch checked against two diverged defaults is proven against either of
        // them, so one ref may collect two proofs; the proven one wins and a state neither
        // base could settle stays `unmerged` rather than being replaced by `unknown`.
        const recordProof = (ref: string, proof: Proof) => {
          const current = entries.get(ref);
          if (
            current !== undefined &&
            mergeStateRank[proof.state] <= mergeStateRank[current.state]
          ) {
            return;
          }
          entries.set(ref, proof);
        };

        const pending: RefinementProbe[] = [];
        for (const entry of resolved) {
          const refTip = refTips.get(entry.ref);
          if (refTip === undefined || entry.baseRefs.length === 0) {
            recordProof(entry.requested, { state: "unknown" });
            continue;
          }
          for (const baseRef of entry.baseRefs) {
            const baseTip = baseTips.get(baseRef);
            if (baseTip === undefined) {
              recordProof(entry.requested, { state: "unknown" });
              continue;
            }
            const cached = branchMergeRefinementCache.get(
              branchMergeRefinementCacheKey(input.cwd, baseTip, refTip, refinementOptions),
            );
            if (cached !== undefined) {
              recordProof(entry.requested, cached);
              continue;
            }
            pending.push({ requested: entry.requested, ref: entry.ref, baseRef, refTip, baseTip });
          }
        }

        if (pending.length > 0) {
          const proofs = yield* withBranchMergeObjectDirectory(input.cwd, (objectsEnv) =>
            Effect.gen(function* () {
              const proofs = new Map<RefinementProbe, Proof>();

              // Step 1: `git cherry` settles a rebase or a plain merge on its own, so it runs
              // first and only the refs it cannot settle reach the tree check below.
              const cherryDeadline = Date.now() + BRANCH_MERGE_CHERRY_BUDGET_MS;
              const cherryStates = yield* Effect.forEach(
                pending,
                (probe) =>
                  Date.now() > cherryDeadline
                    ? Effect.succeed("skipped" as const)
                    : runMergeGit("GitCore.listBranches.mergeStateCherry", input.cwd, [
                        "cherry",
                        probe.baseRef,
                        probe.ref,
                      ]).pipe(
                        Effect.map((result) => {
                          if (result === null || result.code !== 0) {
                            return "skipped" as const;
                          }
                          const lines = result.stdout
                            .split("\n")
                            .map((line) => line.trim())
                            .filter((line) => line.length > 0);
                          if (lines.some((line) => line.startsWith("+"))) {
                            return "missing-patches" as const;
                          }
                          return lines.length > 0
                            ? ("signature-equal" as const)
                            : ("empty" as const);
                        }),
                      ),
                { concurrency: BRANCH_MERGE_CHERRY_CONCURRENCY },
              );

              const candidates: RefinementProbe[] = [];
              // A ref whose cherry check ran out of budget may still be a rebase merge, so a
              // tree mismatch does not settle it; only a tree match proves anything there.
              const cherrySkipped = new Set<RefinementProbe>();
              pending.forEach((probe, index) => {
                const cherry = cherryStates[index] ?? "skipped";
                if (cherry === "signature-equal") {
                  proofs.set(probe, { state: "rebase-merged" });
                  return;
                }
                if (cherry === "empty") {
                  proofs.set(probe, { state: "merged" });
                  return;
                }
                if (cherry === "skipped") cherrySkipped.add(probe);
                candidates.push(probe);
              });

              // Step 2: one batched tree check for the refs whose patches the base is missing.
              // A ref that merges back to the base's own tree carried no content of its own:
              // that is a squash merge. When the batch cannot be matched to its probes (a ref
              // moved mid-read, or a Git without `--stdin`), each candidate is probed on its
              // own instead, and a ref no probe settles keeps `unmerged`.
              if (candidates.length > 0) {
                const batchedTrees = yield* readMergedTrees(input.cwd, candidates, objectsEnv);
                const mergedTrees =
                  batchedTrees ??
                  (yield* Effect.forEach(
                    candidates,
                    (probe) => readMergedTreePerRef(input.cwd, probe, objectsEnv),
                    { concurrency: 8 },
                  ));
                const baseTreeCache = new Map<string, string | null>();
                // Indexed, not keyed by ref: a local branch compared with two diverged
                // defaults contributes one probe per base, and their trees differ.
                for (let index = 0; index < candidates.length; index += 1) {
                  const probe = candidates[index]!;
                  const mergedTree = mergedTrees[index] ?? null;
                  const baseTree =
                    mergedTree === null
                      ? null
                      : yield* readBaseTree(input.cwd, probe.baseRef, baseTreeCache);
                  if (baseTree !== null && mergedTree === baseTree) {
                    proofs.set(probe, { state: "squash-merged" });
                  } else if (!cherrySkipped.has(probe)) {
                    // Both checks answered and neither found the branch's work in the base.
                    proofs.set(probe, { state: "unmerged" });
                  }
                }
              }

              // Step 3: the opt-in landing commit, for the dashed hint only.
              if (input.includeSquashTargets === true) {
                const squashMerged = [...proofs.entries()]
                  .filter(([, proof]) => proof.state === "squash-merged")
                  .map(([probe]) => probe);
                if (squashMerged.length > 0) {
                  const targets = yield* resolveBranchMergeTargets(
                    input.cwd,
                    squashMerged,
                    objectsEnv,
                  );
                  for (const probe of squashMerged) {
                    const target = targets.get(probe.ref);
                    if (target === undefined) continue;
                    proofs.set(probe, { state: "squash-merged", targetSha: target });
                  }
                }
              }
              return proofs;
            }),
          );
          for (const probe of pending) {
            // Only a settled answer is recorded and cached. A ref no step could settle keeps
            // the `unmerged` the ancestry read already reported, so the badge never moves
            // backwards, and the next request tries again instead of serving a stale miss.
            const proof = proofs.get(probe);
            if (proof === undefined) continue;
            recordProof(probe.requested, proof);
            rememberBranchMergeRefinement(
              branchMergeRefinementCacheKey(
                input.cwd,
                probe.baseTip,
                probe.refTip,
                refinementOptions,
              ),
              proof,
            );
          }
        }

        return {
          entries: requested.map((ref) => {
            const proof = entries.get(ref);
            return {
              ref,
              // A ref the refinement could not settle is exactly what phase one said: not in
              // the base by ancestry. `unknown` would move a badge backwards for no reason.
              mergeState: proof?.state ?? ("unmerged" as const),
              ...(proof?.targetSha ? { mergeTargetSha: proof.targetSha } : {}),
            };
          }),
        };
      });

    const listBranches: GitCoreShape["listBranches"] = (input) =>
      Effect.gen(function* () {
        const branchRecencyPromise = readBranchRecencyAndDates(input.cwd).pipe(
          Effect.catch(() =>
            Effect.succeed({
              recency: new Map<string, number>(),
              dates: new Map<string, string>(),
              tips: new Map<string, string>(),
            }),
          ),
        );
        const branchUpstreamPromise = readBranchUpstreamRemotes(input.cwd).pipe(
          Effect.catch(() => Effect.succeed(new Map<string, string>())),
        );
        const localBranchResult = yield* executeGit(
          "GitCore.listBranches.branchNoColor",
          input.cwd,
          ["branch", "--no-color"],
          {
            timeoutMs: 10_000,
            allowNonZeroExit: true,
          },
        ).pipe(
          Effect.catchIf(isMissingGitCwdError, () =>
            Effect.succeed({
              code: 128,
              stdout: "",
              stderr: "fatal: not a git repository",
            }),
          ),
        );

        if (localBranchResult.code !== 0) {
          const stderr = localBranchResult.stderr.trim();
          if (stderr.toLowerCase().includes("not a git repository")) {
            return { branches: [], isRepo: false, hasOriginRemote: false };
          }
          return yield* createGitCommandError(
            "GitCore.listBranches",
            input.cwd,
            ["branch", "--no-color"],
            stderr || "git branch failed",
          );
        }

        const remoteBranchResultEffect = executeGit(
          "GitCore.listBranches.remoteBranches",
          input.cwd,
          ["branch", "--no-color", "--remotes"],
          {
            timeoutMs: 10_000,
            allowNonZeroExit: true,
          },
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              `GitCore.listBranches: remote branch lookup failed for ${input.cwd}: ${error.message}. Falling back to an empty remote branch list.`,
            ).pipe(Effect.as({ code: 1, stdout: "", stderr: "" })),
          ),
        );

        const remoteNamesResultEffect = executeGit(
          "GitCore.listBranches.remoteNames",
          input.cwd,
          ["remote"],
          {
            timeoutMs: 5_000,
            allowNonZeroExit: true,
          },
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              `GitCore.listBranches: remote name lookup failed for ${input.cwd}: ${error.message}. Falling back to an empty remote name list.`,
            ).pipe(Effect.as({ code: 1, stdout: "", stderr: "" })),
          ),
        );

        const branchMetadata = yield* Effect.all(
          [
            // Same lookup as git status: origin, else another configured remote.
            resolvePrimaryRemoteName(input.cwd).pipe(
              Effect.flatMap((primaryRemoteName) =>
                resolveDefaultBranchName(input.cwd, primaryRemoteName),
              ),
              Effect.catch(() => Effect.succeed(null)),
            ),
            executeGit(
              "GitCore.listBranches.worktreeList",
              input.cwd,
              ["worktree", "list", "--porcelain"],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ),
            remoteBranchResultEffect,
            remoteNamesResultEffect,
            branchRecencyPromise,
            branchUpstreamPromise,
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.catchIf(isMissingGitCwdError, () => Effect.succeed(null)));
        if (branchMetadata === null) {
          return { branches: [], isRepo: false, hasOriginRemote: false };
        }

        const [
          defaultBranch,
          worktreeList,
          remoteBranchResult,
          remoteNamesResult,
          branchRecency,
          branchUpstreamRemotes,
        ] = branchMetadata;
        const branchLastCommit = branchRecency.recency;
        const branchLastCommitAt = branchRecency.dates;
        const branchTips = branchRecency.tips;

        const remoteNames =
          remoteNamesResult.code === 0 ? parseRemoteNames(remoteNamesResult.stdout) : [];
        if (remoteBranchResult.code !== 0 && remoteBranchResult.stderr.trim().length > 0) {
          yield* Effect.logWarning(
            `GitCore.listBranches: remote branch lookup returned code ${remoteBranchResult.code} for ${input.cwd}: ${remoteBranchResult.stderr.trim()}. Falling back to an empty remote branch list.`,
          );
        }
        if (remoteNamesResult.code !== 0 && remoteNamesResult.stderr.trim().length > 0) {
          yield* Effect.logWarning(
            `GitCore.listBranches: remote name lookup returned code ${remoteNamesResult.code} for ${input.cwd}: ${remoteNamesResult.stderr.trim()}. Falling back to an empty remote name list.`,
          );
        }

        const worktreeMap = new Map<string, string>();
        if (worktreeList.code === 0) {
          let currentPath: string | null = null;
          for (const line of worktreeList.stdout.split("\n")) {
            if (line.startsWith("worktree ")) {
              const candidatePath = line.slice("worktree ".length);
              const exists = yield* fileSystem.stat(candidatePath).pipe(
                Effect.map(() => true),
                Effect.catch(() => Effect.succeed(false)),
              );
              currentPath = exists ? candidatePath : null;
            } else if (line.startsWith("branch refs/heads/") && currentPath) {
              worktreeMap.set(line.slice("branch refs/heads/".length), currentPath);
            } else if (line === "") {
              currentPath = null;
            }
          }
        }

        const unsortedLocalBranches: GitBranch[] = [];
        for (const branch of localBranchResult.stdout.split("\n").map(parseBranchLine)) {
          if (branch === null) {
            continue;
          }
          const upstreamRemote = branchUpstreamRemotes.get(branch.name);
          const lastCommitAt = branchLastCommitAt.get(branch.name);
          const tipSha = branchTips.get(branch.name);
          unsortedLocalBranches.push({
            name: branch.name,
            current: branch.current,
            isRemote: false,
            ...(upstreamRemote ? { upstreamRemote } : {}),
            ...(tipSha ? { tipSha } : {}),
            ...(lastCommitAt ? { lastCommitAt } : {}),
            isDefault: branch.name === defaultBranch,
            worktreePath: worktreeMap.get(branch.name) ?? null,
          });
        }
        const localBranches = unsortedLocalBranches.toSorted((a, b) => {
          const aPriority = a.current ? 0 : a.isDefault ? 1 : 2;
          const bPriority = b.current ? 0 : b.isDefault ? 1 : 2;
          if (aPriority !== bPriority) return aPriority - bPriority;

          const aLastCommit = branchLastCommit.get(a.name) ?? 0;
          const bLastCommit = branchLastCommit.get(b.name) ?? 0;
          if (aLastCommit !== bLastCommit) return bLastCommit - aLastCommit;
          return a.name.localeCompare(b.name);
        });

        const remoteBranches =
          remoteBranchResult.code === 0
            ? remoteBranchResult.stdout
                .split("\n")
                .map(parseBranchLine)
                .filter((branch): branch is { name: string; current: boolean } => branch !== null)
                .map((branch) => {
                  const parsedRemoteRef = parseRemoteRefWithRemoteNames(branch.name, remoteNames);
                  const remoteBranch: {
                    name: string;
                    current: boolean;
                    isRemote: boolean;
                    remoteName?: string;
                    isDefault: boolean;
                    worktreePath: string | null;
                    lastCommitAt?: string;
                    tipSha?: string;
                  } = {
                    name: branch.name,
                    current: false,
                    isRemote: true,
                    isDefault: false,
                    worktreePath: null,
                  };
                  if (parsedRemoteRef) {
                    remoteBranch.remoteName = parsedRemoteRef.remoteName;
                  }
                  const lastCommitAt = branchLastCommitAt.get(branch.name);
                  if (lastCommitAt) {
                    remoteBranch.lastCommitAt = lastCommitAt;
                  }
                  const tipSha = branchTips.get(branch.name);
                  if (tipSha) remoteBranch.tipSha = tipSha;
                  return remoteBranch;
                })
                .toSorted((a, b) => {
                  const aLastCommit = branchLastCommit.get(a.name) ?? 0;
                  const bLastCommit = branchLastCommit.get(b.name) ?? 0;
                  if (aLastCommit !== bLastCommit) return bLastCommit - aLastCommit;
                  return a.name.localeCompare(b.name);
                })
            : [];

        // Ancestry only: the first paint needs `mergeState`, not a proof.
        // `refineBranchMergeStates` adds the expensive states for the refs on screen.
        const mergeStateHints =
          input.includeMergeState === true
            ? yield* readBranchAncestryStates(
                input.cwd,
                [
                  ...localBranches.map((branch) => ({ ref: `refs/heads/${branch.name}` })),
                  ...remoteBranches.map((branch) => ({
                    ref: `refs/remotes/${branch.name}`,
                    ...(branch.remoteName ? { remoteName: branch.remoteName } : {}),
                  })),
                ],
                defaultBranch,
                remoteNames,
              )
            : null;

        const branches = [...localBranches, ...remoteBranches].map((branch) => {
          const ref =
            branch.isRemote === true ? `refs/remotes/${branch.name}` : `refs/heads/${branch.name}`;
          const mergeState = mergeStateHints?.get(ref);
          return {
            ...branch,
            ...(mergeState ? { mergeState } : {}),
          };
        });

        return {
          branches,
          isRepo: true,
          hasOriginRemote: remoteNames.includes("origin"),
          remoteNames,
        };
      });

    const listRecentCommits: GitCoreShape["listRecentCommits"] = (input) =>
      Effect.gen(function* () {
        const limit = input.limit ?? DEFAULT_GIT_RECENT_COMMIT_LIMIT;
        const result = yield* executeGit(
          "GitCore.listRecentCommits",
          input.cwd,
          ["log", "--format=%H%x1f%h%x1f%s%x1f%cI", "-n", String(limit)],
          {
            timeoutMs: 10_000,
            allowNonZeroExit: true,
          },
        ).pipe(
          Effect.catchIf(isMissingGitCwdError, () =>
            Effect.succeed({ code: 128, stdout: "", stderr: "fatal: not a git repository" }),
          ),
        );

        if (result.code !== 0) {
          return { commits: [] };
        }

        return { commits: parseRecentCommitLines(result.stdout) };
      });

    const commitActionFailure = (
      operation: string,
      cwd: string,
      args: ReadonlyArray<string>,
      stderr: string,
      fallback: string,
    ) => {
      const detail = stderr.trim();
      return createGitCommandError(operation, cwd, args, detail.length > 0 ? detail : fallback);
    };
    const assertUsableRefName = (cwd: string, kind: "branch" | "tag", name: string) =>
      Effect.gen(function* () {
        const operation = `GitCore.assertUsableRefName.${kind}`;
        const fullRef = kind === "branch" ? `refs/heads/${name}` : `refs/tags/${name}`;
        const checkArgs = ["check-ref-format", fullRef];
        const invalidNameError = () =>
          createGitCommandError(
            operation,
            cwd,
            checkArgs,
            `"${name}" is not a valid ${kind} name.`,
          );
        // A leading dash is a valid ref component, but `git switch -c -foo` would read
        // it as an option, so reject it before any command sees it.
        if (name.startsWith("-")) {
          return yield* invalidNameError();
        }
        const result = yield* executeGit(operation, cwd, checkArgs, {
          timeoutMs: 5_000,
          allowNonZeroExit: true,
        });
        if (result.code !== 0) {
          return yield* invalidNameError();
        }
      });

    const createWorktree: GitCoreShape["createWorktree"] = (input) =>
      Effect.gen(function* () {
        const targetBranch = input.newBranch ?? input.branch;
        const sanitizedBranch = targetBranch.replace(/\//g, "-");
        const repoName = path.basename(input.cwd);
        const worktreePath = input.path ?? path.join(worktreesDir, repoName, sanitizedBranch);
        const args = input.newBranch
          ? ["worktree", "add", "-b", input.newBranch, worktreePath, input.branch]
          : ["worktree", "add", worktreePath, input.branch];

        yield* executeGit("GitCore.createWorktree", input.cwd, args, {
          ...GIT_MUTATION_OPTIONS,
          fallbackErrorMessage: "git worktree add failed",
        });

        return {
          worktree: {
            path: worktreePath,
            branch: targetBranch,
          },
        };
      });

    const parseNullSeparatedPaths = (stdout: string): ReadonlyArray<string> =>
      stdout
        .split("\0")
        .filter((entry) => entry.length > 0)
        .filter(
          (entry) =>
            !nodePath.isAbsolute(entry) &&
            entry !== ".." &&
            !entry.startsWith(`..${nodePath.sep}`) &&
            !entry.split(/[\\/]/u).includes(".."),
        );

    // Best effort: a new worktree starts without ignored dependency trees, so
    // seed them from the checkout it came from (see worktreeDependencyClone).
    // Failures only cost the speedup and never fail the caller.
    const seedWorktreeDependencies: GitCoreShape["seedWorktreeDependencies"] = (input) =>
      process.platform !== "darwin"
        ? Effect.succeed({ kind: "skipped" as const, reason: "unsupported-platform" })
        : Effect.gen(function* () {
            const trackedPaths = yield* executeGit(
              "GitCore.seedWorktreeDependencies.list",
              input.worktreePath,
              ["ls-files", "-z", "--", ...DEPENDENCY_CLONE_PATHSPECS],
              { maxOutputBytes: WORKTREE_TRANSFER_MAX_OUTPUT_BYTES },
            ).pipe(Effect.map((result) => parseNullSeparatedPaths(result.stdout)));
            const onCloneStart = input.onCloneStart;
            const startedAt = Date.now();
            let pending: ReturnType<typeof cloneWorktreeDependencies> | undefined;
            const result = yield* Effect.tryPromise({
              try: (signal) => {
                pending = cloneWorktreeDependencies({
                  sourceRoot: input.sourceCwd,
                  worktreeRoot: input.worktreePath,
                  trackedPaths,
                  signal,
                  ...(onCloneStart ? { onCloneStart: () => Effect.runFork(onCloneStart) } : {}),
                });
                return pending;
              },
              catch: (cause) => cause,
            }).pipe(
              // Abort the native job and join its staging cleanup before the
              // subscription can remove the provisional checkout.
              Effect.onInterrupt(() =>
                Effect.promise(async () => {
                  await pending?.catch(() => undefined);
                }),
              ),
            );
            yield* Effect.logDebug(
              `GitCore.seedWorktreeDependencies: ${
                result.kind === "cloned"
                  ? `cloned ${result.cloned}, failed ${result.failed}`
                  : `skipped (${result.reason})`
              } in ${Date.now() - startedAt}ms for ${input.worktreePath}`,
            );
            return result;
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                `GitCore.seedWorktreeDependencies: could not seed dependencies for ${input.worktreePath}`,
                cause,
              ).pipe(Effect.as({ kind: "skipped" as const, reason: "failed" })),
            ),
          );

    const updateHashFromFile = async (
      hash: ReturnType<typeof createHash>,
      filePath: string,
    ): Promise<void> => {
      for await (const chunk of createReadStream(filePath)) {
        hash.update(chunk);
      }
    };

    const listWorktreeTransferPaths = (
      cwd: string,
      readOptions: ExecuteGitOptions = { maxOutputBytes: WORKTREE_TRANSFER_MAX_OUTPUT_BYTES },
    ) =>
      Effect.gen(function* () {
        const untracked = yield* executeGit(
          "GitCore.listWorktreeTransferPaths.untracked",
          cwd,
          ["ls-files", "--others", "--exclude-standard", "-z"],
          readOptions,
        ).pipe(Effect.map((result) => parseNullSeparatedPaths(result.stdout)));
        const includeFile = nodePath.join(cwd, ".worktreeinclude");
        const hasIncludeFile = yield* Effect.tryPromise({
          try: () =>
            nodeFs
              .stat(includeFile)
              .then((entry) => entry.isFile())
              .catch((cause: unknown) => {
                if (hasNodeErrorCode(cause, "ENOENT")) return false;
                throw cause;
              }),
          catch: (cause) =>
            createGitCommandError(
              "GitCore.listWorktreeTransferPaths",
              cwd,
              ["worktree", "include", "read"],
              "could not inspect .worktreeinclude.",
              cause,
            ),
        });
        const included = hasIncludeFile
          ? yield* executeGit(
              "GitCore.listWorktreeTransferPaths.included",
              cwd,
              ["ls-files", "--others", "--ignored", "--exclude-from=.worktreeinclude", "-z"],
              readOptions,
            ).pipe(Effect.map((result) => parseNullSeparatedPaths(result.stdout)))
          : [];
        return [...new Set([...untracked, ...included])].sort();
      });

    const readWorktreeStateHash = (cwd: string) =>
      Effect.gen(function* () {
        const [staged, unstaged, transferPaths] = yield* Effect.all(
          [
            executeGit(
              "GitCore.readWorktreeStateHash.staged",
              cwd,
              [
                "diff",
                "--cached",
                "--binary",
                "--full-index",
                "--no-ext-diff",
                "--no-textconv",
                "HEAD",
                "--",
              ],
              { maxOutputBytes: WORKTREE_TRANSFER_MAX_OUTPUT_BYTES },
            ),
            executeGit(
              "GitCore.readWorktreeStateHash.unstaged",
              cwd,
              ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--"],
              { maxOutputBytes: WORKTREE_TRANSFER_MAX_OUTPUT_BYTES },
            ),
            listWorktreeTransferPaths(cwd),
          ],
          { concurrency: "unbounded" },
        );
        return yield* Effect.tryPromise({
          try: async () => {
            const hash = createHash("sha256");
            hash.update("staged\0").update(staged.stdout);
            hash.update("unstaged\0").update(unstaged.stdout);
            for (const relativePath of transferPaths) {
              const absolutePath = nodePath.join(cwd, relativePath);
              const entry = await nodeFs.lstat(absolutePath);
              hash.update("path\0").update(relativePath).update("\0");
              if (entry.isSymbolicLink()) {
                hash.update("symlink\0").update(await nodeFs.readlink(absolutePath));
              } else if (entry.isFile()) {
                hash.update("file\0");
                await updateHashFromFile(hash, absolutePath);
              } else {
                hash.update("other\0").update(String(entry.mode));
              }
            }
            return hash.digest("hex");
          },
          catch: (cause) =>
            createGitCommandError(
              "GitCore.readWorktreeStateHash",
              cwd,
              ["worktree", "state", "hash"],
              "could not fingerprint the linked worktree state.",
              cause,
            ),
        });
      });

    const copyCheckoutChanges = (sourceCwd: string, worktreePath: string) =>
      Effect.gen(function* () {
        const [patch, listedTransferPaths] = yield* Effect.all(
          [
            executeGit(
              "GitCore.copyCheckoutChanges.patch",
              sourceCwd,
              [
                "diff",
                "--binary",
                "--full-index",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "HEAD",
                "--",
              ],
              WORKTREE_TRANSFER_READ_OPTIONS,
            ).pipe(Effect.map((result) => result.stdout)),
            listWorktreeTransferPaths(sourceCwd, WORKTREE_TRANSFER_READ_OPTIONS),
          ],
          { concurrency: "unbounded" },
        );
        const transferPaths = listedTransferPaths.filter((relativePath) => {
          // Without --directory, Git lists ordinary untracked files individually.
          // A trailing slash marks an opaque nested repository or linked worktree.
          if (relativePath.endsWith("/")) return false;

          const relativeToTarget = nodePath.relative(
            worktreePath,
            nodePath.join(sourceCwd, relativePath),
          );
          return (
            relativeToTarget === ".." ||
            relativeToTarget.startsWith(`..${nodePath.sep}`) ||
            nodePath.isAbsolute(relativeToTarget)
          );
        });

        if (patch.length > 0) {
          yield* Effect.acquireUseRelease(
            Effect.tryPromise({
              try: () => nodeFs.mkdtemp(nodePath.join(tmpdir(), "synara-worktree-patch-")),
              catch: (cause) =>
                createGitCommandError(
                  "GitCore.copyCheckoutChanges",
                  sourceCwd,
                  ["worktree", "copy", "changes"],
                  "could not create a temporary patch directory.",
                  cause,
                ),
            }),
            (temporaryDirectory) =>
              Effect.gen(function* () {
                const patchPath = nodePath.join(temporaryDirectory, "changes.patch");
                yield* Effect.tryPromise({
                  try: () => nodeFs.writeFile(patchPath, patch, "utf8"),
                  catch: (cause) =>
                    createGitCommandError(
                      "GitCore.copyCheckoutChanges",
                      sourceCwd,
                      ["worktree", "copy", "changes"],
                      "could not write the temporary worktree patch.",
                      cause,
                    ),
                });
                yield* executeGit(
                  "GitCore.copyCheckoutChanges.apply",
                  worktreePath,
                  ["apply", "--whitespace=nowarn", patchPath],
                  GIT_MUTATION_OPTIONS,
                );
              }),
            (temporaryDirectory) =>
              Effect.promise(() =>
                nodeFs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {}),
              ),
          );
        }

        yield* Effect.forEach(
          transferPaths,
          (relativePath) =>
            // A started filesystem copy cannot be canceled. Wait for it before
            // rollback so it cannot recreate paths after Git removes the checkout.
            Effect.tryPromise({
              try: async () => {
                const sourcePath = nodePath.join(sourceCwd, relativePath);
                const targetPath = nodePath.join(worktreePath, relativePath);
                await nodeFs.mkdir(nodePath.dirname(targetPath), { recursive: true });
                await nodeFs.cp(sourcePath, targetPath, {
                  force: false,
                  errorOnExist: true,
                  preserveTimestamps: true,
                  verbatimSymlinks: true,
                });
              },
              catch: (cause) =>
                createGitCommandError(
                  "GitCore.copyCheckoutChanges",
                  sourceCwd,
                  ["worktree", "copy", relativePath],
                  `could not copy ${relativePath} into the detached worktree.`,
                  cause,
                ),
            }).pipe(Effect.uninterruptible),
          { discard: true, concurrency: 4 },
        );
      });

    const snapshotWorktree: GitCoreShape["snapshotWorktree"] = (input) =>
      Effect.gen(function* () {
        const [patch, transferPaths, head] = yield* Effect.all(
          [
            executeGit(
              "GitCore.snapshotWorktree.patch",
              input.cwd,
              [
                "diff",
                "--binary",
                "--full-index",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "HEAD",
                "--",
              ],
              { maxOutputBytes: WORKTREE_TRANSFER_MAX_OUTPUT_BYTES },
            ).pipe(Effect.map((result) => result.stdout)),
            listWorktreeTransferPaths(input.cwd),
            executeGit("GitCore.snapshotWorktree.head", input.cwd, [
              "rev-parse",
              "--verify",
              "HEAD^{commit}",
            ]).pipe(Effect.map((result) => result.stdout.trim())),
          ],
          { concurrency: "unbounded" },
        );
        yield* Effect.tryPromise({
          try: async () => {
            const outputParent = nodePath.dirname(input.outputPath);
            const temporaryPath = await nodeFs.mkdtemp(
              nodePath.join(outputParent, `${nodePath.basename(input.outputPath)}.tmp-`),
            );
            try {
              await nodeFs.chmod(temporaryPath, 0o700);
              await nodeFs.writeFile(nodePath.join(temporaryPath, "changes.patch"), patch, {
                encoding: "utf8",
                mode: 0o600,
              });
              const filesRoot = nodePath.join(temporaryPath, "files");
              for (const relativePath of transferPaths) {
                const targetPath = nodePath.join(filesRoot, relativePath);
                await nodeFs.mkdir(nodePath.dirname(targetPath), {
                  recursive: true,
                  mode: 0o700,
                });
                await nodeFs.cp(nodePath.join(input.cwd, relativePath), targetPath, {
                  recursive: true,
                  force: false,
                  errorOnExist: true,
                  preserveTimestamps: true,
                });
              }
              await nodeFs.writeFile(
                nodePath.join(temporaryPath, "snapshot.json"),
                JSON.stringify(
                  {
                    sourceWorktree: input.cwd,
                    head,
                    copiedPaths: transferPaths,
                    createdAt: new Date().toISOString(),
                  },
                  null,
                  2,
                ),
                { encoding: "utf8", mode: 0o600 },
              );
              await nodeFs.rm(input.outputPath, { recursive: true, force: true });
              await nodeFs.rename(temporaryPath, input.outputPath);
            } finally {
              await nodeFs.rm(temporaryPath, { recursive: true, force: true }).catch(() => {});
            }
          },
          catch: (cause) =>
            createGitCommandError(
              "GitCore.snapshotWorktree",
              input.cwd,
              ["worktree", "snapshot", input.outputPath],
              "could not snapshot the managed worktree.",
              cause,
            ),
        });
      });

    const readWorktreeIdentity = (worktreePath: string) =>
      Effect.gen(function* () {
        const gitDirResult = yield* executeGit(
          "GitCore.readWorktreeIdentity.gitDir",
          worktreePath,
          ["rev-parse", "--absolute-git-dir"],
        );
        const branchResult = yield* executeGit(
          "GitCore.readWorktreeIdentity.branch",
          worktreePath,
          ["symbolic-ref", "--quiet", "--short", "HEAD"],
          { allowNonZeroExit: true },
        );
        const headResult = yield* executeGit("GitCore.readWorktreeIdentity.head", worktreePath, [
          "rev-parse",
          "--verify",
          "HEAD",
        ]);
        const statusResult = yield* executeGit(
          "GitCore.readWorktreeIdentity.status",
          worktreePath,
          ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        );
        const rawGitDir = gitDirResult.stdout.trim();
        const gitDir = yield* Effect.tryPromise({
          try: () => nodeFs.realpath(rawGitDir),
          catch: (cause) =>
            createGitCommandError(
              "GitCore.readWorktreeIdentity.gitDir",
              worktreePath,
              ["rev-parse", "--absolute-git-dir"],
              "could not canonicalize the linked worktree Git directory.",
              cause,
            ),
        });
        return {
          gitDir,
          branch: branchResult.code === 0 ? branchResult.stdout.trim() || null : null,
          head: headResult.stdout.trim(),
          clean: statusResult.stdout.length === 0,
        };
      });

    const recordWorktreeOwnership: GitCoreShape["recordWorktreeOwnership"] = (input) =>
      Effect.gen(function* () {
        const identity = yield* readWorktreeIdentity(input.path);
        if (identity.branch !== input.branch) {
          return yield* new GitCommandError({
            operation: "GitCore.recordWorktreeOwnership",
            command: "git worktree ownership record",
            cwd: input.path,
            detail: `Expected ${input.branch ? `branch ${input.branch}` : "detached HEAD"}, found ${
              identity.branch ? `branch ${identity.branch}` : "detached HEAD"
            }.`,
          });
        }
        const stateHash = yield* readWorktreeStateHash(input.path);
        const proof = {
          token: input.token,
          gitDir: identity.gitDir,
          branch: identity.branch,
          head: identity.head,
          stateHash,
        };
        const markerPath = nodePath.join(identity.gitDir, WORKTREE_OWNERSHIP_MARKER);
        yield* Effect.tryPromise({
          try: () =>
            nodeFs.writeFile(markerPath, JSON.stringify(proof), {
              encoding: "utf8",
              flag: "wx",
              mode: 0o600,
            }),
          catch: (cause) =>
            createGitCommandError(
              "GitCore.recordWorktreeOwnership",
              input.path,
              ["worktree", "ownership", "record"],
              "could not persist the linked worktree ownership marker.",
              cause,
            ),
        });
        return proof;
      });

    const verifyWorktreeOwnership: GitCoreShape["verifyWorktreeOwnership"] = (input) =>
      Effect.gen(function* () {
        const identity = yield* readWorktreeIdentity(input.path);
        if (identity.gitDir !== input.proof.gitDir) {
          return { verified: false, reason: "linked worktree Git directory changed" };
        }
        const markerPath = nodePath.join(identity.gitDir, WORKTREE_OWNERSHIP_MARKER);
        const markerText = yield* Effect.tryPromise({
          try: () =>
            nodeFs.readFile(markerPath, "utf8").catch((cause: unknown) => {
              if (hasNodeErrorCode(cause, "ENOENT")) return null;
              throw cause;
            }),
          catch: (cause) =>
            createGitCommandError(
              "GitCore.verifyWorktreeOwnership",
              input.path,
              ["worktree", "ownership", "verify"],
              "could not read the linked worktree ownership marker.",
              cause,
            ),
        });
        if (markerText === null) {
          return { verified: false, reason: "ownership marker is missing" };
        }
        let marker: unknown;
        try {
          marker = JSON.parse(markerText);
        } catch {
          return { verified: false, reason: "ownership marker is invalid" };
        }
        if (
          typeof marker !== "object" ||
          marker === null ||
          !("token" in marker) ||
          marker.token !== input.proof.token ||
          !("gitDir" in marker) ||
          marker.gitDir !== input.proof.gitDir ||
          !("branch" in marker) ||
          marker.branch !== input.proof.branch ||
          !("head" in marker) ||
          marker.head !== input.proof.head ||
          (input.proof.stateHash === undefined
            ? "stateHash" in marker
            : !("stateHash" in marker) || marker.stateHash !== input.proof.stateHash)
        ) {
          return { verified: false, reason: "ownership marker does not match" };
        }
        if (identity.branch !== input.proof.branch) {
          return { verified: false, reason: "worktree branch changed" };
        }
        if (identity.head !== input.proof.head) {
          return { verified: false, reason: "worktree HEAD changed" };
        }
        if (input.proof.stateHash === undefined) {
          if (!identity.clean) {
            return { verified: false, reason: "worktree has uncommitted changes" };
          }
        } else {
          const stateHash = yield* readWorktreeStateHash(input.path);
          if (stateHash !== input.proof.stateHash) {
            return { verified: false, reason: "worktree state changed" };
          }
        }
        return { verified: true, reason: null };
      });

    const createDetachedWorktree: GitCoreShape["createDetachedWorktree"] = (input, options) =>
      Effect.gen(function* () {
        const onPhase = options?.onPhase ?? (() => Effect.void);
        const newBranch = input.newBranch ?? null;
        // Parallel checkout (one worker per core) cuts `worktree add` time on large
        // repositories, but a user who configured `checkout.workers` keeps their
        // value. The lookup runs alongside ref resolution so it adds no wall time;
        // an unreadable config keeps git's default rather than overriding it.
        const [refResult, useParallelCheckout] = yield* Effect.all(
          [
            executeGit("GitCore.createDetachedWorktree.resolveRef", input.cwd, [
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${input.ref}^{commit}`,
            ]),
            readConfigValue(input.cwd, "checkout.workers").pipe(
              Effect.map((configured) => configured === null),
              Effect.catch(() => Effect.succeed(false)),
            ),
          ],
          { concurrency: "unbounded" },
        );
        const resolvedRef = refResult.stdout.trim();
        if (input.copyChangesFrom) {
          const sourceHead = yield* executeGit(
            "GitCore.createDetachedWorktree.resolveCopySource",
            input.copyChangesFrom,
            ["rev-parse", "--verify", "HEAD^{commit}"],
          ).pipe(Effect.map((result) => result.stdout.trim()));
          if (sourceHead !== resolvedRef) {
            return yield* createGitCommandError(
              "GitCore.createDetachedWorktree",
              input.cwd,
              ["worktree", "add", "--detach", "<path>", input.ref],
              "Cannot copy checkout changes because the selected ref is not that checkout's HEAD.",
            );
          }
        }
        const worktreePath =
          input.path ??
          (yield* buildGeneratedDetachedWorktreePath().pipe(
            Effect.mapError((cause: unknown) =>
              createGitCommandError(
                "GitCore.createDetachedWorktree",
                input.cwd,
                ["worktree", "add", "--detach", "<generated>", input.ref],
                "failed to prepare detached worktree path.",
                cause,
              ),
            ),
          ));

        // Branch-backed managed worktrees still pin to the resolved commit, so
        // ownership proofs and pruning behave exactly like the detached form.
        // The branch is created before the (slow) checkout so progress phases
        // reflect the real boundary between the two.
        if (newBranch) {
          yield* onPhase("branch");
          yield* executeGit("GitCore.createDetachedWorktree.createBranch", input.cwd, [
            "branch",
            newBranch,
            resolvedRef,
          ]);
        }
        yield* onPhase("worktree");
        // Checkout time scales with repository size and disk speed, so the
        // 30s default would fail slow (e.g. external) drives mid-checkout.
        const addWorktree = executeGit(
          "GitCore.createDetachedWorktree",
          input.cwd,
          [
            ...(useParallelCheckout ? ["-c", "checkout.workers=0"] : []),
            ...(newBranch
              ? ["worktree", "add", worktreePath, newBranch]
              : ["worktree", "add", "--detach", worktreePath, resolvedRef]),
          ],
          GIT_MUTATION_OPTIONS,
        );
        yield* newBranch
          ? addWorktree.pipe(
              Effect.onError(() =>
                executeGit(
                  "GitCore.createDetachedWorktree.rollbackBranch",
                  input.cwd,
                  ["branch", "-D", newBranch],
                  { allowNonZeroExit: true },
                ).pipe(Effect.ignore),
              ),
            )
          : addWorktree;

        if (input.copyChangesFrom) {
          yield* onPhase("copy-changes");
          yield* copyCheckoutChanges(input.copyChangesFrom, worktreePath).pipe(
            Effect.onError(() =>
              executeGit(
                "GitCore.createDetachedWorktree.rollback",
                input.cwd,
                ["worktree", "remove", "--force", worktreePath],
                { allowNonZeroExit: true },
              ).pipe(
                Effect.andThen(
                  newBranch
                    ? executeGit(
                        "GitCore.createDetachedWorktree.rollbackBranch",
                        input.cwd,
                        ["branch", "-D", newBranch],
                        { allowNonZeroExit: true },
                      )
                    : Effect.void,
                ),
                Effect.ignore,
              ),
            ),
          );
        }

        return {
          worktree: {
            path: worktreePath,
            ref: resolvedRef,
            branch: newBranch,
          },
        };
      });

    const fetchPullRequestBranch: GitCoreShape["fetchPullRequestBranch"] = (input) =>
      Effect.gen(function* () {
        const remoteName = yield* resolvePrimaryRemoteName(input.cwd);
        yield* executeGit(
          "GitCore.fetchPullRequestBranch",
          input.cwd,
          [
            "fetch",
            "--quiet",
            "--no-tags",
            remoteName,
            `+refs/pull/${input.prNumber}/head:refs/heads/${input.branch}`,
          ],
          {
            fallbackErrorMessage: "git fetch pull request branch failed",
          },
        );
      }).pipe(Effect.asVoid);

    const fetchPullRequestCommit: GitCoreShape["fetchPullRequestCommit"] = (input) =>
      Effect.gen(function* () {
        const remoteName = yield* resolvePrimaryRemoteName(input.cwd);
        if (input.expectedRepositoryNameWithOwner) {
          const remoteUrl = yield* runGitStdout(
            "GitCore.fetchPullRequestCommit.remoteUrl",
            input.cwd,
            ["remote", "get-url", remoteName],
          );
          const actualRepositoryNameWithOwner =
            parseGitHubRepositoryNameWithOwnerFromRemoteUrl(remoteUrl);
          if (
            actualRepositoryNameWithOwner?.toLowerCase() !==
            input.expectedRepositoryNameWithOwner.toLowerCase()
          ) {
            return yield* createGitCommandError(
              "GitCore.fetchPullRequestCommit.remoteMismatch",
              input.cwd,
              ["remote", "get-url", remoteName],
              `Pull request URL targets ${input.expectedRepositoryNameWithOwner}, but remote ${remoteName} targets ${actualRepositoryNameWithOwner ?? "a non-GitHub repository"}.`,
            );
          }
        }
        yield* executeGit(
          "GitCore.fetchPullRequestCommit",
          input.cwd,
          ["fetch", "--quiet", "--no-tags", remoteName, `refs/pull/${input.prNumber}/head`],
          { fallbackErrorMessage: "git fetch pull request head failed" },
        );
        return yield* executeGit("GitCore.fetchPullRequestCommit.resolve", input.cwd, [
          "rev-parse",
          "--verify",
          "FETCH_HEAD^{commit}",
        ]).pipe(Effect.map((result) => result.stdout.trim()));
      });

    const fetchRemoteBranch: GitCoreShape["fetchRemoteBranch"] = (input) =>
      Effect.gen(function* () {
        yield* runGit("GitCore.fetchRemoteBranch.fetch", input.cwd, [
          "fetch",
          "--quiet",
          "--no-tags",
          input.remoteName,
          `+refs/heads/${input.remoteBranch}:refs/remotes/${input.remoteName}/${input.remoteBranch}`,
        ]);

        const localBranchAlreadyExists = yield* branchExists(input.cwd, input.localBranch);
        const targetRef = `${input.remoteName}/${input.remoteBranch}`;
        yield* runGit(
          "GitCore.fetchRemoteBranch.materialize",
          input.cwd,
          localBranchAlreadyExists
            ? ["branch", "--force", input.localBranch, targetRef]
            : ["branch", input.localBranch, targetRef],
        );
      }).pipe(Effect.asVoid);

    const fetchPrimaryRemote: GitCoreShape["fetchPrimaryRemote"] = (cwd) =>
      Effect.gen(function* () {
        const remoteName = yield* resolvePrimaryRemoteName(cwd);
        yield* executeGit(
          "GitCore.fetchPrimaryRemote",
          cwd,
          ["fetch", "--prune", "--tags", remoteName],
          {
            timeoutMs: 60_000,
            fallbackErrorMessage: "git fetch failed",
          },
        );
        return { remote: remoteName };
      });

    const setBranchUpstream: GitCoreShape["setBranchUpstream"] = (input) =>
      runGit("GitCore.setBranchUpstream", input.cwd, [
        "branch",
        "--set-upstream-to",
        `${input.remoteName}/${input.remoteBranch}`,
        input.branch,
      ]);

    const removeWorktree: GitCoreShape["removeWorktree"] = (input) =>
      Effect.gen(function* () {
        // Resolve the branch and its HEAD before removal: afterwards the
        // worktree checkout is gone and can no longer answer. Only temporary
        // synara/* branches qualify for reclamation; detached HEADs and
        // user-named branches resolve to null.
        const temporaryBranch = input.reclaimTemporaryBranch
          ? yield* executeGit(
              "GitCore.removeWorktree.readBranch",
              input.path,
              ["symbolic-ref", "--quiet", "--short", "HEAD"],
              { allowNonZeroExit: true, timeoutMs: 5_000 },
            ).pipe(
              Effect.flatMap((result) => {
                if (result.code !== 0) return Effect.succeed(null);
                const branch = result.stdout.trim();
                if (branch.length === 0 || !isTemporaryWorktreeBranch(branch)) {
                  return Effect.succeed(null);
                }
                return executeGit(
                  "GitCore.removeWorktree.readBranchHead",
                  input.path,
                  ["rev-parse", "--verify", `refs/heads/${branch}`],
                  { timeoutMs: 5_000 },
                ).pipe(Effect.map((head) => ({ branch, head: head.stdout.trim() })));
              }),
              Effect.catch(() => Effect.succeed(null)),
            )
          : null;
        const args = ["worktree", "remove"];
        if (input.force) {
          args.push("--force");
        }
        args.push(input.path);
        yield* executeGit("GitCore.removeWorktree", input.cwd, args, {
          timeoutMs: 15_000,
          fallbackErrorMessage: "git worktree remove failed",
        }).pipe(
          Effect.mapError((error) =>
            createGitCommandError(
              "GitCore.removeWorktree",
              input.cwd,
              args,
              `${commandLabel(args)} failed (cwd: ${input.cwd}): ${error instanceof Error ? error.message : String(error)}`,
              error,
            ),
          ),
        );
        // Drop administrative entries for worktrees whose directories vanished
        // out of band, so stale `.git/worktrees/<name>` metadata cannot pin their
        // branches or confuse later listings. The removal itself already
        // succeeded; a prune failure is logged, never surfaced.
        yield* executeGit("GitCore.removeWorktree.prune", input.cwd, ["worktree", "prune"], {
          timeoutMs: 10_000,
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("worktree removal could not prune stale worktree metadata", {
              cwd: input.cwd,
              path: input.path,
              error: error instanceof Error ? error.message : String(error),
            }),
          ),
          Effect.asVoid,
        );
        if (temporaryBranch !== null) {
          // Compare-and-delete against the HEAD observed above: if a concurrent
          // Git process repointed the ref since then, its commits survive. The
          // removal itself already succeeded; a branch cleanup failure must not
          // surface as a failed removal, but it must be logged — a stranded
          // deterministic branch blocks later reuse of its name.
          yield* executeGit(
            "GitCore.removeWorktree.reclaimBranch",
            input.cwd,
            ["update-ref", "-d", `refs/heads/${temporaryBranch.branch}`, temporaryBranch.head],
            { timeoutMs: 10_000 },
          ).pipe(
            Effect.catch((error) =>
              Effect.logWarning("worktree removal could not reclaim its temporary branch", {
                cwd: input.cwd,
                path: input.path,
                branch: temporaryBranch.branch,
                expectedHead: temporaryBranch.head,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
            Effect.asVoid,
          );
        }
      });

    const deleteBranch: GitCoreShape["deleteBranch"] = (input) =>
      Effect.gen(function* () {
        const args = ["branch", input.force ? "-D" : "-d", "--", input.branch];
        yield* executeGit("GitCore.deleteBranch", input.cwd, args, {
          timeoutMs: 10_000,
          fallbackErrorMessage: "git branch delete failed",
        }).pipe(
          Effect.mapError((error) =>
            createGitCommandError(
              "GitCore.deleteBranch",
              input.cwd,
              args,
              `${commandLabel(args)} failed (cwd: ${input.cwd}): ${error instanceof Error ? error.message : String(error)}`,
              error,
            ),
          ),
        );
      });

    const deleteBranchIfUnchanged: GitCoreShape["deleteBranchIfUnchanged"] = (input) =>
      executeGit("GitCore.deleteBranchIfUnchanged", input.cwd, [
        "update-ref",
        "-d",
        `refs/heads/${input.branch}`,
        input.expectedHead,
      ]).pipe(Effect.asVoid);

    const renameBranch: GitCoreShape["renameBranch"] = (input) =>
      Effect.gen(function* () {
        if (input.oldBranch === input.newBranch) {
          return { branch: input.newBranch };
        }
        const targetBranch = yield* resolveAvailableBranchName(input.cwd, input.newBranch);

        yield* executeGit(
          "GitCore.renameBranch",
          input.cwd,
          ["branch", "-m", "--", input.oldBranch, targetBranch],
          {
            timeoutMs: 10_000,
            fallbackErrorMessage: "git branch rename failed",
          },
        );

        return { branch: targetBranch };
      });

    // Publish branch refs immediately so GitHub-backed workflows can see new worktree branches.
    const publishBranch: GitCoreShape["publishBranch"] = (input) =>
      Effect.gen(function* () {
        const remoteName = yield* resolvePushRemoteName(input.cwd, input.branch);
        if (!remoteName) {
          return yield* createGitCommandError(
            "GitCore.publishBranch",
            input.cwd,
            ["push", "-u", "<remote>", input.branch],
            "Cannot publish branch because no git remote is configured for this repository.",
          );
        }
        yield* executeGit(
          "GitCore.publishBranch",
          input.cwd,
          ["push", "-u", remoteName, input.branch],
          {
            ...GIT_MUTATION_OPTIONS,
            fallbackErrorMessage: "git branch publish failed",
          },
        );
      }).pipe(Effect.asVoid);

    const createBranch: GitCoreShape["createBranch"] = (input) =>
      Effect.gen(function* () {
        const branch = input.branch.trim();
        yield* assertUsableRefName(input.cwd, "branch", branch);
        const startPoint =
          input.startPoint === undefined
            ? null
            : yield* resolveCommitObjectId(input.cwd, input.startPoint, "GitCore.createBranch");
        const args =
          input.checkout === true
            ? ["switch", "-c", branch, ...(startPoint ? [startPoint] : [])]
            : ["branch", "--", branch, ...(startPoint ? [startPoint] : [])];
        const result = yield* executeGit("GitCore.createBranch", input.cwd, args, {
          timeoutMs: 30_000,
          allowNonZeroExit: true,
          fallbackErrorMessage: "git branch create failed",
        });
        if (result.code !== 0) {
          return yield* commitActionFailure(
            "GitCore.createBranch",
            input.cwd,
            args,
            result.stderr,
            "git branch create failed",
          );
        }
        if (input.publish === true) {
          yield* publishBranch({ cwd: input.cwd, branch });
        }
      }).pipe(Effect.asVoid);

    const resolveCheckoutBranchArgs = (input: {
      cwd: string;
      branch: string;
    }): Effect.Effect<readonly string[], GitCommandError> =>
      Effect.gen(function* () {
        const [localInputExists, remoteExists] = yield* Effect.all(
          [
            executeGit(
              "GitCore.checkoutBranch.localInputExists",
              input.cwd,
              ["show-ref", "--verify", "--quiet", `refs/heads/${input.branch}`],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ).pipe(Effect.map((result) => result.code === 0)),
            executeGit(
              "GitCore.checkoutBranch.remoteExists",
              input.cwd,
              ["show-ref", "--verify", "--quiet", `refs/remotes/${input.branch}`],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ).pipe(Effect.map((result) => result.code === 0)),
          ],
          { concurrency: "unbounded" },
        );

        const localTrackingBranch = remoteExists
          ? yield* executeGit(
              "GitCore.checkoutBranch.localTrackingBranch",
              input.cwd,
              ["for-each-ref", "--format=%(refname:short)\t%(upstream:short)", "refs/heads"],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ).pipe(
              Effect.map((result) =>
                result.code === 0
                  ? parseTrackingBranchByUpstreamRef(result.stdout, input.branch)
                  : null,
              ),
            )
          : null;

        const localTrackedBranchCandidate = deriveLocalBranchNameFromRemoteRef(input.branch);
        const localTrackedBranchTargetExists =
          remoteExists && localTrackedBranchCandidate
            ? yield* executeGit(
                "GitCore.checkoutBranch.localTrackedBranchTargetExists",
                input.cwd,
                ["show-ref", "--verify", "--quiet", `refs/heads/${localTrackedBranchCandidate}`],
                {
                  timeoutMs: 5_000,
                  allowNonZeroExit: true,
                },
              ).pipe(Effect.map((result) => result.code === 0))
            : false;

        const checkoutArgs = localInputExists
          ? ["checkout", input.branch]
          : remoteExists && !localTrackingBranch && localTrackedBranchTargetExists
            ? ["checkout", input.branch]
            : remoteExists && !localTrackingBranch
              ? ["checkout", "--track", input.branch]
              : remoteExists && localTrackingBranch
                ? ["checkout", localTrackingBranch]
                : ["checkout", input.branch];

        return checkoutArgs;
      });

    const checkoutBranch: GitCoreShape["checkoutBranch"] = (input) =>
      Effect.gen(function* () {
        const checkoutArgs = yield* resolveCheckoutBranchArgs(input);
        const result = yield* executeGit(
          "GitCore.checkoutBranch.checkout",
          input.cwd,
          checkoutArgs,
          {
            timeoutMs: 10_000,
            allowNonZeroExit: true,
            fallbackErrorMessage: "git checkout failed",
          },
        );
        if (result.code !== 0) {
          const conflictingFiles = parseDirtyWorktreeFiles(result.stderr);
          if (conflictingFiles) {
            return yield* new GitCheckoutDirtyWorktreeError({
              branch: input.branch,
              cwd: input.cwd,
              conflictingFiles,
            });
          }
          const stderr = result.stderr.trim();
          return yield* createGitCommandError(
            "GitCore.checkoutBranch.checkout",
            input.cwd,
            checkoutArgs,
            stderr.length > 0 ? stderr : "git checkout failed",
          );
        }

        // Refresh upstream refs in the background so checkout remains responsive.
        yield* Effect.forkScoped(
          refreshStatusUpstreamIfStale(input.cwd).pipe(Effect.ignoreCause({ log: true })),
        );
      });

    const stashAndCheckout: GitCoreShape["stashAndCheckout"] = (input) =>
      Effect.gen(function* () {
        const stashBefore = yield* listStashEntries(
          "GitCore.stashAndCheckout.stashListBefore",
          input.cwd,
        );

        yield* executeGit(
          "GitCore.stashAndCheckout.stashPush",
          input.cwd,
          ["stash", "push", "-u", "-m", `synara: stash before switching to ${input.branch}`],
          {
            timeoutMs: 30_000,
            fallbackErrorMessage: "git stash failed",
          },
        );

        const stashAfter = yield* listStashEntries(
          "GitCore.stashAndCheckout.stashListAfter",
          input.cwd,
        );
        const stashBeforeHashes = new Set(stashBefore.map((entry) => entry.hash));
        const createdStash =
          stashAfter.find((entry) => !stashBeforeHashes.has(entry.hash)) ??
          (stashAfter.length > stashBefore.length ? stashAfter[0] : undefined);

        const checkoutResult = yield* Effect.exit(checkoutBranch(input));
        if (Exit.isFailure(checkoutResult)) {
          if (createdStash) {
            const restoreResult = yield* executeGit(
              "GitCore.stashAndCheckout.restoreAfterCheckoutFailure.apply",
              input.cwd,
              ["stash", "apply", createdStash.hash],
              { timeoutMs: 30_000, allowNonZeroExit: true },
            );
            if (restoreResult.code === 0) {
              yield* dropStashByHash(input.cwd, createdStash.hash).pipe(
                Effect.catchTag("GitCommandError", (error) =>
                  Effect.logWarning(
                    `Could not drop restored stash ${createdStash.hash}: ${error.message}`,
                  ),
                ),
              );
            }
          }
          return yield* Effect.failCause(checkoutResult.cause);
        }

        if (!createdStash) return;

        // Apply first, then drop only after success so failed/conflicted reapplies keep the stash intact.
        const applyResult = yield* executeGit(
          "GitCore.stashAndCheckout.stashApply",
          input.cwd,
          ["stash", "apply", createdStash.hash],
          { timeoutMs: 30_000, allowNonZeroExit: true },
        );
        if (applyResult.code === 0) {
          yield* dropStashByHash(input.cwd, createdStash.hash).pipe(
            Effect.catchTag("GitCommandError", (error) =>
              Effect.logWarning(
                `Could not drop reapplied stash ${createdStash.hash}: ${error.message}`,
              ),
            ),
          );
          return;
        }

        yield* executeGit(
          "GitCore.stashAndCheckout.abortConflictedApply",
          input.cwd,
          ["reset", "--hard"],
          { timeoutMs: 30_000, allowNonZeroExit: true },
        ).pipe(Effect.ignore);
        yield* executeGit(
          "GitCore.stashAndCheckout.cleanConflictedApply",
          input.cwd,
          ["clean", "-fd"],
          { timeoutMs: 30_000, allowNonZeroExit: true },
        ).pipe(Effect.ignore);

        return yield* createGitCommandError(
          "GitCore.stashAndCheckout.stashApply",
          input.cwd,
          ["stash", "apply", createdStash.hash],
          "Stash could not be applied. Your changes are still saved in the stash.",
        );
      });

    const stashDrop: GitCoreShape["stashDrop"] = (input) =>
      executeGit("GitCore.stashDrop", input.cwd, ["stash", "drop", input.stashRef], {
        timeoutMs: 10_000,
        fallbackErrorMessage: "git stash drop failed",
      }).pipe(Effect.asVoid);

    const stashInfo: GitCoreShape["stashInfo"] = (input) =>
      Effect.gen(function* () {
        const stashLine = (yield* runGitStdout("GitCore.stashInfo.list", input.cwd, [
          "stash",
          "list",
          "-n",
          "1",
          "--format=%gd%x09%gs",
        ])).trim();
        const separatorIndex = stashLine.indexOf("\t");
        const stashRef =
          separatorIndex >= 0 ? stashLine.slice(0, separatorIndex).trim() : stashLine.trim();
        const message =
          separatorIndex >= 0 ? stashLine.slice(separatorIndex + 1).trim() : stashLine.trim();
        if (stashRef.length === 0 || message.length === 0) {
          return yield* createGitCommandError(
            "GitCore.stashInfo",
            input.cwd,
            ["stash", "list", "-n", "1", "--format=%gd%x09%gs"],
            "No stash entry is available.",
          );
        }

        const branchOutput = yield* runGitStdout("GitCore.stashInfo.branch", input.cwd, [
          "branch",
          "--show-current",
        ]).pipe(Effect.catch(() => Effect.succeed("")));
        const filesOutput = yield* runGitStdout("GitCore.stashInfo.files", input.cwd, [
          "stash",
          "show",
          "--include-untracked",
          "--name-only",
          stashRef,
        ]).pipe(Effect.catch(() => Effect.succeed("")));

        return {
          cwd: input.cwd,
          branch: branchOutput.trim() || null,
          stashRef,
          message,
          files: parseNonEmptyLineList(filesOutput),
        };
      });

    const removeIndexLock: GitCoreShape["removeIndexLock"] = (input) =>
      Effect.gen(function* () {
        const lockPathOutput = yield* runGitStdout(
          "GitCore.removeIndexLock.resolvePath",
          input.cwd,
          ["rev-parse", "--git-path", "index.lock"],
        );
        const rawLockPath = lockPathOutput.trim();
        if (rawLockPath.length === 0 || nodePath.basename(rawLockPath) !== "index.lock") {
          return yield* createGitCommandError(
            "GitCore.removeIndexLock",
            input.cwd,
            ["rev-parse", "--git-path", "index.lock"],
            "Git did not return a valid index lock path.",
          );
        }

        const lockPath = nodePath.isAbsolute(rawLockPath)
          ? rawLockPath
          : nodePath.resolve(input.cwd, rawLockPath);
        yield* fileSystem
          .remove(lockPath)
          .pipe(
            Effect.mapError((cause) =>
              createGitCommandError(
                "GitCore.removeIndexLock",
                input.cwd,
                ["rm", lockPath],
                cause.message,
                cause,
              ),
            ),
          );
      });

    const initRepo: GitCoreShape["initRepo"] = (input) =>
      executeGit("GitCore.initRepo", input.cwd, ["init"], {
        timeoutMs: 10_000,
        fallbackErrorMessage: "git init failed",
      }).pipe(Effect.asVoid);

    const listLocalBranchNames: GitCoreShape["listLocalBranchNames"] = (cwd) =>
      runGitStdout("GitCore.listLocalBranchNames", cwd, [
        "branch",
        "--list",
        "--format=%(refname:short)",
      ]).pipe(
        Effect.map((stdout) =>
          stdout
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
        ),
      );

    const stageFiles: GitCoreShape["stageFiles"] = (cwd, paths) =>
      // Match each path literally so a name like `[id].tsx` is not a glob.
      runGit("GitCore.stageFiles", cwd, ["add", "--", ...paths.map((path) => `:(literal)${path}`)]);

    const unstageFiles: GitCoreShape["unstageFiles"] = (cwd, paths) =>
      Effect.gen(function* () {
        // `git reset` resolves against HEAD, which does not exist before the first
        // commit. Fall back to `git rm --cached` so newly staged files can still be
        // unstaged in a freshly initialized repository.
        const headExists = yield* executeGit(
          "GitCore.unstageFiles.headExists",
          cwd,
          ["rev-parse", "--verify", "HEAD"],
          { allowNonZeroExit: true },
        ).pipe(Effect.map((result) => result.code === 0));

        // Match each path literally so a name like `[id].tsx` is not a glob.
        const pathspecs = paths.map((path) => `:(literal)${path}`);
        yield* runGit(
          "GitCore.unstageFiles",
          cwd,
          headExists
            ? ["reset", "-q", "HEAD", "--", ...pathspecs]
            : ["rm", "--cached", "-q", "--", ...pathspecs],
        );
      });

    const discardFiles: GitCoreShape["discardFiles"] = (cwd, paths) =>
      Effect.gen(function* () {
        const headExists = yield* executeGit(
          "GitCore.discardFiles.headExists",
          cwd,
          ["rev-parse", "--verify", "HEAD"],
          { allowNonZeroExit: true },
        ).pipe(Effect.map((result) => result.code === 0));

        const readEntryKind = (filePath: string) =>
          Effect.tryPromise({
            try: () => readWorkingTreeEntryKind(cwd, filePath),
            catch: (cause) =>
              createGitCommandError(
                "GitCore.discardFiles.entryKind",
                cwd,
                ["lstat"],
                String(cause),
              ),
          });

        const stagedRenames = headExists
          ? parseStagedRenameSources(
              yield* runGitStdout("GitCore.discardFiles.stagedRenames", cwd, [
                "diff",
                "--cached",
                "--name-status",
                "-z",
                "-M",
              ]),
            )
          : new Map<string, string>();

        // A staged rename target is an index-only add; its source is the HEAD
        // blob. Include the source (once, after the caller's paths) so a discard
        // of the target alone leaves both paths clean.
        const discardPaths = [...paths];
        for (const filePath of paths) {
          const source = stagedRenames.get(filePath);
          if (source !== undefined && !discardPaths.includes(source)) {
            discardPaths.push(source);
          }
        }

        // A staged rename leaves the HEAD blob at its source but no index entry.
        // Restoring that source when the discard includes it would overwrite any
        // new untracked file at the path. Fail before the rename target is reset
        // so the status stays unchanged. An exact index entry means the source is
        // tracked again, which a restore can safely reset.
        for (const source of new Set(stagedRenames.values())) {
          if (!discardPaths.includes(source)) continue;
          if ((yield* readEntryKind(source)) === "absent") continue;
          const sourceIndexMode = readExactIndexEntryMode(
            yield* runGitStdout("GitCore.discardFiles.renameSourceIndex", cwd, [
              "ls-files",
              "-z",
              "--stage",
              "--",
              `:(literal)${source}`,
            ]),
            source,
          );
          if (sourceIndexMode !== undefined) continue;
          return yield* Effect.fail(
            createGitRefusal(
              "GitCore.discardFiles.renameSource",
              cwd,
              ["restore", "--source=HEAD", "--staged", "--worktree", "--", `:(literal)${source}`],
              `Rename source "${source}" has untracked content. Move or remove it before discarding the rename.`,
            ),
          );
        }

        type DiscardStep = {
          readonly operation: string;
          readonly args: ReadonlyArray<string>;
        };
        const plannedDiscards: Array<{
          readonly filePath: string;
          readonly steps: ReadonlyArray<DiscardStep>;
        }> = [];

        for (const filePath of discardPaths) {
          // Match each path literally so a name like `[id].tsx` is not a glob.
          const literal = `:(literal)${filePath}`;
          // Read the HEAD tree entry mode instead of asking `cat-file -t` for the
          // object: `HEAD:<path>` cannot resolve a gitlink whose commit object
          // lives only in the submodule. A tree means the path is a directory in
          // HEAD, not a tracked file, so it falls through to untracked handling.
          const headMode = headExists
            ? yield* runGitStdout("GitCore.discardFiles.headMode", cwd, [
                "ls-tree",
                "-z",
                "HEAD",
                "--",
                literal,
              ]).pipe(Effect.map((stdout) => parseTreeEntryMode(stdout)))
            : undefined;

          if (headMode === "160000") {
            // Restore the gitlink even when the index lost it (a staged deletion).
            // A submodule's commit object lives in its own repository, so restore
            // with the submodule recursion that moves the checkout to that commit.
            const restoreArgs = [
              "restore",
              "--source=HEAD",
              "--staged",
              "--worktree",
              "--recurse-submodules",
              "--",
              literal,
            ];
            // The recursive restore needs a directory (the checkout) or nothing at
            // the path. A regular file or a blocking parent file would fail after
            // the repository was touched, so refuse before changing anything.
            const entryKind = yield* readEntryKind(filePath);
            if (entryKind === "file" || entryKind === "blocked") {
              return yield* Effect.fail(
                createGitRefusal(
                  "GitCore.discardFiles.restoreSubmodule",
                  cwd,
                  restoreArgs,
                  `Cannot restore submodule "${filePath}" over a non-directory entry. Remove or move it first, then retry.`,
                ),
              );
            }
            // The recursive restore reads the submodule mapping from the working
            // `.gitmodules`; without that entry it leaves the checkout empty. Read
            // the index blob too, because a staged `.gitmodules` deletion removes
            // the working file while the mapping the restore needs is still in the
            // index. Fail before touching the repository only when neither has the
            // entry, so the caller can restore the config first and retry.
            const configuredSubmodulePaths = new Set<string>([
              ...parseSubmodulePaths(
                yield* runGitStdout(
                  "GitCore.discardFiles.submodulePaths",
                  cwd,
                  ["config", "-z", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"],
                  true,
                ),
              ),
              ...parseSubmodulePaths(
                yield* runGitStdout(
                  "GitCore.discardFiles.indexSubmodulePaths",
                  cwd,
                  [
                    "config",
                    "-z",
                    "--blob=:.gitmodules",
                    "--get-regexp",
                    "^submodule\\..*\\.path$",
                  ],
                  true,
                ),
              ),
            ]);
            if (!configuredSubmodulePaths.has(filePath)) {
              return yield* Effect.fail(
                createGitRefusal(
                  "GitCore.discardFiles.restoreSubmodule",
                  cwd,
                  restoreArgs,
                  `.gitmodules has no entry for submodule "${filePath}". Discard the .gitmodules changes first, then retry.`,
                ),
              );
            }
            // A clean gitlink records only the submodule commit, so edits inside the
            // checkout never appear in the superproject diff. The recursive restore
            // would erase them; refuse so the caller discards them inside the
            // submodule first. Untracked files survive the restore, so only tracked
            // changes block it. A failed status means the checkout is not
            // initialized, which the restore below handles.
            const submoduleStatus = yield* executeGit(
              "GitCore.discardFiles.submoduleStatus",
              cwd,
              ["-C", filePath, "status", "--porcelain", "--untracked-files=no"],
              { allowNonZeroExit: true },
            );
            if (submoduleStatus.code === 0 && submoduleStatus.stdout.trim().length > 0) {
              return yield* Effect.fail(
                createGitRefusal(
                  "GitCore.discardFiles.restoreSubmodule",
                  cwd,
                  restoreArgs,
                  `Submodule "${filePath}" has uncommitted changes. Discard them inside the submodule first, then retry.`,
                ),
              );
            }
            plannedDiscards.push({
              filePath,
              steps: [{ operation: "GitCore.discardFiles.restoreSubmodule", args: restoreArgs }],
            });
            continue;
          }

          if (headMode !== undefined && HEAD_BLOB_MODES.has(headMode)) {
            // `git restore` deletes a working-tree directory, or a file that
            // blocks a parent component of the tracked path, when the tracked
            // path is a file. That silently discards whatever it holds; refuse
            // so the caller moves or removes the entry before retrying.
            const restoreArgs = [
              "restore",
              "--source=HEAD",
              "--staged",
              "--worktree",
              "--",
              literal,
            ];
            const entryKind = yield* readEntryKind(filePath);
            if (entryKind === "directory" || entryKind === "blocked") {
              const detail =
                entryKind === "directory"
                  ? `Cannot restore file "${filePath}" over a directory. Remove or move the directory first, then retry.`
                  : `Cannot restore file "${filePath}" because a parent path is a file. Remove or move it first, then retry.`;
              return yield* Effect.fail(
                createGitRefusal("GitCore.discardFiles.restore", cwd, restoreArgs, detail),
              );
            }
            // Restore both the index and the working tree to HEAD.
            plannedDiscards.push({
              filePath,
              steps: [{ operation: "GitCore.discardFiles.restore", args: restoreArgs }],
            });
            continue;
          }

          const indexEntries = yield* runGitStdout("GitCore.discardFiles.indexEntries", cwd, [
            "ls-files",
            "-z",
            "--stage",
            "--",
            literal,
          ]);
          const exactIndexMode = readExactIndexEntryMode(indexEntries, filePath);

          if (exactIndexMode === "160000") {
            // An index-only gitlink is a staged submodule or a staged embedded
            // repository. Unstage it but keep the checkout: cleaning the path
            // would delete the nested repository and its history, including
            // work that was never committed. `-f` also unstages a gitlink whose
            // checkout differs from the recorded commit.
            plannedDiscards.push({
              filePath,
              steps: [
                {
                  operation: "GitCore.discardFiles.unstageNewFile",
                  args: headExists
                    ? ["reset", "-q", "HEAD", "--", literal]
                    : ["rm", "--cached", "-q", "-f", "--", literal],
                },
              ],
            });
            continue;
          }

          if (exactIndexMode !== undefined) {
            // A path that only exists in the index was added; unstage it first so
            // the working-tree copy is untracked, then remove that copy.
            const unstageArgs = headExists
              ? ["reset", "-q", "HEAD", "--", literal]
              : ["rm", "--cached", "-q", "-f", "--", literal];
            // An index-only blob is untracked after the reset. A directory or a
            // blocking parent file holds content the index never tracked, so
            // leave it in place instead of cleaning it away. `-x` also removes a
            // path the user force-added while an ignore rule matches it; the
            // explicit literal pathspec restricts the clean to the selected path.
            const entryKind = yield* readEntryKind(filePath);
            const steps: DiscardStep[] = [
              { operation: "GitCore.discardFiles.unstageNewFile", args: unstageArgs },
            ];
            if (entryKind !== "directory" && entryKind !== "blocked") {
              steps.push({
                operation: "GitCore.discardFiles.removeUntracked",
                args: ["clean", "-q", "-f", "-x", "--", literal],
              });
            }
            plannedDiscards.push({ filePath, steps });
            continue;
          }

          // An untracked directory can hold a nested repository, which a single
          // `-f` clean skips and a second `-f` deletes together with its history.
          // Refuse instead of guessing, so only the caller removes it.
          const entryKind = yield* readEntryKind(filePath);
          if (entryKind === "directory") {
            return yield* Effect.fail(
              createGitRefusal(
                "GitCore.discardFiles.removeUntracked",
                cwd,
                ["clean", "-q", "-f", "-x", "-f", "--", literal],
                `Untracked "${filePath}" is a directory that may hold a nested repository. Remove it manually before discarding.`,
              ),
            );
          }
          // A plain untracked entry cannot hold a nested repository, so one `-f`
          // removes it. `-x` also removes a path the user selected while an
          // ignore rule matches it.
          plannedDiscards.push({
            filePath,
            steps: [
              {
                operation: "GitCore.discardFiles.removeUntracked",
                args: ["clean", "-q", "-f", "-x", "--", literal],
              },
            ],
          });
        }

        // Every guard above only reads. Nothing is touched until the whole selection has
        // passed them, so a refusal on a later path cannot leave the earlier paths
        // half-discarded with no way back.
        for (const { steps } of plannedDiscards) {
          for (const step of steps) {
            yield* runGit(step.operation, cwd, step.args);
          }
        }
      });

    /**
     * True when a merge or a rebase is already open. `pullBranch` aborts whatever it finds
     * after a failed pull, so it must know whether that state came from the pull itself or
     * was already there: aborting a merge the user is resolving throws their work away.
     */
    const readInProgressOperation = (cwd: string): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const paths = yield* executeGit(
          "GitCore.readInProgressOperation",
          cwd,
          [
            "rev-parse",
            "--git-path",
            "MERGE_HEAD",
            "--git-path",
            "rebase-merge",
            "--git-path",
            "rebase-apply",
          ],
          { allowNonZeroExit: true, timeoutMs: 5_000 },
        );
        if (paths.code !== 0) return false;
        for (const line of paths.stdout.split("\n")) {
          const entry = line.trim();
          if (entry.length === 0) continue;
          const exists = yield* fileSystem
            .exists(nodePath.resolve(cwd, entry))
            .pipe(Effect.orElseSucceed(() => false));
          if (exists) return true;
        }
        return false;
      }).pipe(Effect.orElseSucceed(() => false));

    const historyOps = makeGitHistoryOps({
      executeGit,
      readInProgressOperation,
      resolveCommitObjectId,
      commitActionFailure,
      assertUsableRefName,
      checkoutBranch,
      deleteBranch,
      readActionStatus,
      resolvePushRemoteName,
      createGitCommandError,
      parseDirtyWorktreeFiles,
      isMissingGitCwdError,
      mutationOptions: GIT_MUTATION_OPTIONS,
    });

    return {
      withMutation,
      execute,
      status,
      statusDetails,
      readBranchContext,
      readActionStatus,
      readWorkingTreePatch,
      readUnstagedPatch,
      readStagedPatch,
      readBranchPatch,
      blameLine,
      readFileAtRev,
      readRefPatch,
      readDiffStats,
      prepareCommitContext,
      commit,
      pushCurrentBranch,
      pullCurrentBranch,
      readRangeContext,
      readConfigValue,
      listBranches,
      refineBranchMergeStates,
      listRecentCommits,
      ...historyOps,
      createWorktree,
      recordWorktreeOwnership,
      verifyWorktreeOwnership,
      snapshotWorktree,
      createDetachedWorktree,
      seedWorktreeDependencies,
      fetchPullRequestBranch,
      fetchPullRequestCommit,
      ensureRemote,
      fetchRemoteBranch,
      fetchPrimaryRemote,
      setBranchUpstream,
      removeWorktree,
      deleteBranch,
      deleteBranchIfUnchanged,
      renameBranch,
      createBranch,
      publishBranch,
      checkoutBranch,
      stashAndCheckout,
      stashDrop,
      stashInfo,
      removeIndexLock,
      initRepo,
      listLocalBranchNames,
      stageFiles,
      unstageFiles,
      discardFiles,
    } satisfies GitCoreShape;
  });

export const GitCoreLive = Layer.effect(GitCore, makeGitCore());
