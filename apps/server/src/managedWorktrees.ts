import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats, type Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import type {
  OrchestrationThreadPullRequest,
  ServerManagedWorktree,
  ServerManagedWorktreeCleanup,
} from "@synara/contracts";
import {
  normalizeGitHubPullRequestUrl,
  parseGitHubRepositoryNameWithOwnerFromRemoteUrl,
  parseGitHubRepositoryNameWithOwnerFromPullRequestUrl,
} from "@synara/shared/githubRepository";
import { isPathInside } from "@synara/shared/pathContainment";
import { Effect, Option } from "effect";

import type { GitCoreShape } from "./git/Services/GitCore.ts";
import type { GitHubCliShape } from "./git/Services/GitHubCli.ts";
import type { ProjectionSnapshotQueryShape } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { hasUnrecoverableWorktreeState } from "./unrecoverableWorktreeState.ts";

const MANAGED_WORKTREE_SCAN_DEPTH = 6;
export const MANAGED_WORKTREE_RETENTION_COUNT = 15;
/** Recovery snapshots written before automatic removal expire after 30 days. */
export const MANAGED_WORKTREE_SNAPSHOT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const SNAPSHOT_MANIFEST_FILENAME = "snapshot.json";
// `GitCore.snapshotWorktree` stages into `<outputPath>.tmp-XXXXXX` before an
// atomic rename; a crash in between strands the staging directory.
const SNAPSHOT_STAGING_DIR_PATTERN = /\.tmp-[A-Za-z0-9]+$/u;

/** The single owner of where managed-worktree recovery snapshots live. */
export function managedWorktreeSnapshotsDir(baseDir: string): string {
  return path.join(baseDir, "worktree-snapshots");
}

/**
 * Whether `worktreePath` lives strictly inside `worktreesDir`. Only such paths are
 * Synara-managed, so only they get residue cleanup (snapshots, empty parents).
 */
export function isManagedWorktreePath(input: {
  readonly worktreesDir: string;
  readonly worktreePath: string;
}): boolean {
  const relative = path.relative(
    path.resolve(input.worktreesDir),
    path.resolve(input.worktreePath),
  );
  return (
    relative.length > 0 &&
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`)
  );
}

/** Resolve aliases before classifying an existing checkout or its recorded owners. */
export function isManagedWorktreePathCanonical(input: {
  readonly worktreesDir: string;
  readonly worktreePath: string;
}): Effect.Effect<boolean, Error> {
  return Effect.tryPromise({
    try: async () =>
      isManagedWorktreePath({
        worktreesDir: await fs.realpath(input.worktreesDir),
        worktreePath: await canonicalizeRemovedPath(input.worktreePath),
      }),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
}

/** Archive cleanup is conservative: even an archived sibling can be restored. */
export function archivedWorktreeHasNoOtherOwners(input: {
  readonly worktreePath: string;
  readonly threadId: string;
  readonly threads: ReadonlyArray<ManagedWorktreeThreadRef>;
}): Effect.Effect<boolean, Error> {
  return Effect.tryPromise({
    try: async () => {
      const target = await fs.realpath(input.worktreePath);
      let targetOwnsPath = false;
      for (const thread of input.threads) {
        for (const recorded of [thread.worktreePath, thread.associatedWorktreePath]) {
          if (!recorded) continue;
          const ownerPath = await canonicalizeRemovedPath(recorded);
          const matches = ownerPath === target;
          if (thread.id !== input.threadId) {
            if (matches) return false;
            if (isManagedWorktreePath({ worktreesDir: target, worktreePath: ownerPath })) {
              return false;
            }
            continue;
          }
          if (!matches || thread.retainOnArchive) return false;
          targetOwnsPath = true;
        }
      }
      return targetOwnsPath;
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
}

/**
 * The only thread state managed-worktree retention reads. Kept structural so the
 * narrow projection row and a full `OrchestrationThread` both fit, and so the prune
 * path never pulls a whole read model into memory for lifecycle and checkout
 * metadata. Every removal path requires an explicit `busy: false`: a missing value
 * fails closed.
 */
export interface ManagedWorktreeThreadRef {
  readonly id: string;
  // Widened with `| undefined` so both the narrow reader's normalized rows and a
  // full `OrchestrationThread` (whose optional columns are `?: T | null` under
  // `exactOptionalPropertyTypes`) structurally satisfy this ref.
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly associatedWorktreePath?: string | null | undefined;
  readonly retainOnArchive?: boolean;
  readonly lastKnownPr?: OrchestrationThreadPullRequest | null | undefined;
  readonly busy?: boolean | undefined;
  readonly effectiveCwd?: string | null | undefined;
  readonly runtimeCwd?: string | null | undefined;
}

export type ManagedWorktreeRemovalReason = "deleted" | "archived-retention" | "merged";

export interface ManagedWorktreeMergeCleanup {
  readonly withOwnership: <A>(
    effect: Effect.Effect<A, Error>,
  ) => Effect.Effect<Option.Option<A>, Error>;
  readonly enabled: Effect.Effect<boolean, Error>;
  readonly github: Pick<GitHubCliShape, "getPullRequestWithChecks">;
  readonly isProtected: (threadId: string, deletedOwner?: boolean) => Effect.Effect<boolean, Error>;
  readonly isPathProtected: (worktreePath: string) => Effect.Effect<boolean, Error>;
}

export interface ManagedWorktreeRemovalCandidate {
  readonly entry: ServerManagedWorktree;
  readonly thread: ManagedWorktreeThreadRef;
  readonly reason: ManagedWorktreeRemovalReason;
  readonly expectedHead?: string;
}

function mergedWorktreeCandidate(input: {
  readonly entry: ServerManagedWorktree;
  readonly ownersByPath: ReadonlyMap<string, ReadonlyArray<ManagedWorktreeThreadRef>>;
  readonly git: GitCoreShape;
  readonly policy: ManagedWorktreeMergeCleanup;
  readonly rechecking?: boolean;
  readonly proofs: Map<string, ReturnType<GitHubCliShape["getPullRequestWithChecks"]>>;
}): Effect.Effect<ManagedWorktreeRemovalCandidate | null, Error> {
  return Effect.gen(function* () {
    const owners = input.ownersByPath.get(input.entry.path) ?? [];
    // Deleted owners still count: their provider work may be settling, and the
    // lifecycle fence does not stop calls that are already running.
    if (owners.some((thread) => thread.busy !== false)) return null;
    const liveOwners = owners.filter((thread) => !isDeletedManagedWorktreeThread(thread));
    if (
      liveOwners.length === 0 ||
      liveOwners.some(
        (thread) => !isArchivedOnlyManagedWorktreeThread(thread) || !thread.lastKnownPr,
      )
    )
      return null;
    const status = yield* input.git.statusDetails(input.entry.path);
    if (!status.branch || status.hasWorkingTreeChanges) return null;
    const head = (yield* input.git.execute({
      cwd: input.entry.path,
      operation: "ManagedWorktrees.head",
      args: ["rev-parse", "HEAD"],
      timeoutMs: 5_000,
    })).stdout.trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(head)) return null;
    const cwd = input.entry.workspaceRoot;
    const listing = yield* input.git.execute({
      cwd,
      operation: "ManagedWorktrees.verifyRegistration",
      args: ["worktree", "list", "--porcelain", "-z"],
      timeoutMs: 5_000,
    });
    if (
      listing.stdoutTruncated ||
      listing.stdout.includes("\uFFFD") ||
      !listing.stdout.endsWith("\0\0")
    )
      return null;
    const [primary, ...linked] = listing.stdout.split("\0\0");
    if (!primary?.startsWith(`worktree ${cwd}\0`)) return null;
    const registeredPath = input.entry.path.split(path.sep).join("/");
    const matches = linked.filter((row) => row.startsWith(`worktree ${registeredPath}\0`));
    // Locked, prunable and unknown fields all veto removal before snapshot or relocation.
    if (
      matches.length !== 1 ||
      matches[0] !== `worktree ${registeredPath}\0HEAD ${head}\0branch refs/heads/${status.branch}`
    )
      return null;
    // gh can inherit GH_REPO. Require a configured fetch remote even for a numeric lookup.
    const remotes = yield* input.git.execute({
      cwd,
      operation: "ManagedWorktrees.verifyRepository",
      args: ["remote", "-v"],
      timeoutMs: 5_000,
    });
    if (remotes.stdoutTruncated) return null;
    const repositories = new Set<string>();
    for (const line of remotes.stdout.split(/\r?\n/u)) {
      const url = /^(?:origin|upstream)\s+(\S+)\s+\(fetch\)$/u.exec(line)?.[1];
      const repository = parseGitHubRepositoryNameWithOwnerFromRemoteUrl(url);
      if (repository) repositories.add(repository.toLowerCase());
    }
    for (const owner of liveOwners) {
      const recorded = owner.lastKnownPr!;
      const reference = normalizeGitHubPullRequestUrl(recorded.url);
      if (!reference || !reference.endsWith(`/pull/${recorded.number}`)) return null;
      const repository = parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(reference);
      if (!repository || !repositories.has(repository)) return null;
      const key = JSON.stringify([cwd, reference]);
      let proof = input.proofs.get(key);
      if (!proof) {
        // A new PR reference needs a fresh sweep. Never wait for GitHub under the removal lock.
        if (input.rechecking) return null;
        proof = yield* Effect.cached(
          // Resolve in the checkout's repository. A URL would select its own repository.
          input.policy.github.getPullRequestWithChecks({ cwd, reference: String(recorded.number) }),
        );
        input.proofs.set(key, proof);
      }
      const pr = yield* proof;
      // Equality also proves squash/rebase merges without accepting follow-up commits.
      if (
        pr.summary.state !== "merged" ||
        pr.summary.number !== recorded.number ||
        normalizeGitHubPullRequestUrl(pr.summary.url) !== reference ||
        recorded.headBranch !== status.branch ||
        pr.headSha !== head ||
        pr.summary.headRefName !== status.branch
      )
        return null;
    }
    return {
      entry: input.entry,
      thread: liveOwners[0]!,
      reason: "merged" as const,
      expectedHead: head,
    };
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("merged worktree cleanup could not verify merge", {
        worktreePath: input.entry.path,
        error: error.message,
      }).pipe(Effect.as(null)),
    ),
  );
}

async function findLinkedWorktreeRoots(root: string, current = root, depth = 0): Promise<string[]> {
  if (depth > MANAGED_WORKTREE_SCAN_DEPTH) return [];
  let entries: Dirent[];
  try {
    entries = await fs.readdir(current, { withFileTypes: true });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
  if (entries.some((entry) => entry.name === ".git" && entry.isFile())) {
    return [await fs.realpath(current)];
  }
  const nested = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => findLinkedWorktreeRoots(root, path.join(current, entry.name), depth + 1)),
  );
  return nested.flat();
}

function parsePrimaryWorktreePath(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.startsWith("worktree ")) {
      const value = line.slice("worktree ".length).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

interface ManagedWorktreeInventoryInput {
  readonly worktreesDir: string;
  readonly git: GitCoreShape;
}

function readManagedWorktreeInventory(input: ManagedWorktreeInventoryInput) {
  return Effect.tryPromise({
    try: () => findLinkedWorktreeRoots(input.worktreesDir),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  }).pipe(
    Effect.flatMap((worktreePaths) =>
      Effect.forEach(
        worktreePaths,
        (worktreePath) =>
          input.git
            .execute({
              operation: "ManagedWorktrees.list",
              cwd: worktreePath,
              args: ["worktree", "list", "--porcelain"],
              timeoutMs: 5_000,
            })
            .pipe(
              Effect.flatMap((result) => {
                const workspaceRoot = parsePrimaryWorktreePath(result.stdout);
                return workspaceRoot
                  ? Effect.succeed({ path: worktreePath, workspaceRoot })
                  : Effect.fail(
                      new Error(`Git did not report a primary worktree for ${worktreePath}.`),
                    );
              }),
              Effect.catch((error) =>
                Effect.logWarning("managed worktree inventory skipped an invalid entry", {
                  worktreePath,
                  error: error instanceof Error ? error.message : String(error),
                }).pipe(Effect.as({ path: worktreePath, workspaceRoot: null })),
              ),
            ),
        { concurrency: 4 },
      ),
    ),
    Effect.map((scanned) => {
      const entries: ServerManagedWorktree[] = [];
      const unverifiedPaths = new Set<string>();
      for (const entry of scanned) {
        if (entry.workspaceRoot === null) unverifiedPaths.add(entry.path);
        else entries.push(entry);
      }
      return {
        entries: entries.toSorted((left, right) => left.path.localeCompare(right.path)),
        unverifiedPaths,
      };
    }),
  );
}

export function listManagedWorktrees(
  input: ManagedWorktreeInventoryInput,
): Effect.Effect<ReadonlyArray<ServerManagedWorktree>, Error> {
  return readManagedWorktreeInventory(input).pipe(Effect.map(({ entries }) => entries));
}

function threadManagedWorktreePath(thread: ManagedWorktreeThreadRef): string | null {
  return thread.associatedWorktreePath ?? thread.worktreePath ?? null;
}

function threadManagedWorktreePaths(thread: ManagedWorktreeThreadRef) {
  const primaryPath = threadManagedWorktreePath(thread);
  return thread.retainOnArchive ? [primaryPath, thread.worktreePath] : [primaryPath];
}

function isActiveManagedWorktreeThread(thread: ManagedWorktreeThreadRef): boolean {
  return (thread.deletedAt ?? null) === null && (thread.archivedAt ?? null) === null;
}

function isDeletedManagedWorktreeThread(thread: ManagedWorktreeThreadRef): boolean {
  return (thread.deletedAt ?? null) !== null;
}

interface ManagedWorktreeUsage {
  readonly threads: ReadonlyArray<ManagedWorktreeThreadRef>;
  readonly projectRoots: ReadonlyArray<string>;
}

/** A working-directory reference can protect a checkout without qualifying it for removal. */
export function hasUncapturedWorktreeUsage(
  input: ManagedWorktreeUsage & { readonly worktreePath: string },
): Effect.Effect<boolean, Error> {
  return Effect.tryPromise({
    try: async () => {
      const target = await fs.realpath(input.worktreePath);
      const canonicalPaths = new Map<string, Promise<string>>();
      const canonical = (value: string) => {
        const existing = canonicalPaths.get(value);
        if (existing) return existing;
        const resolved = canonicalizeRemovedPath(value);
        canonicalPaths.set(value, resolved);
        return resolved;
      };
      for (const root of input.projectRoots) {
        if (isPathInside(target, await canonical(root))) return true;
      }
      for (const thread of input.threads) {
        const liveCwd = thread.runtimeCwd;
        const savedCwd =
          isDeletedManagedWorktreeThread(thread) && thread.busy === false
            ? null
            : thread.effectiveCwd;
        if (!liveCwd && !savedCwd) continue;
        const worktreePath = thread.worktreePath ? await canonical(thread.worktreePath) : null;
        const associatedPath = thread.associatedWorktreePath
          ? await canonical(thread.associatedWorktreePath)
          : null;
        if (worktreePath === target || associatedPath === target) continue;
        if (liveCwd && isPathInside(target, await canonical(liveCwd))) return true;
        if (savedCwd && isPathInside(target, await canonical(savedCwd))) return true;
      }
      return false;
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
}

function isArchivedOnlyManagedWorktreeThread(thread: ManagedWorktreeThreadRef): boolean {
  return !isDeletedManagedWorktreeThread(thread) && (thread.archivedAt ?? null) !== null;
}

// The scanned inventory is realpath-canonical, while recorded thread paths may
// reach the same directory through symlinks (e.g. /var -> /private/var).
// Canonicalize the thread side too, or retention silently never matches
// anything on symlinked layouts. Missing paths fall back to plain resolution.
function canonicalizeThreadWorktreePaths(
  threads: ReadonlyArray<ManagedWorktreeThreadRef>,
): Effect.Effect<ReadonlyMap<string, string>, Error> {
  return Effect.tryPromise({
    try: async () => {
      const canonicalByRecordedPath = new Map<string, string>();
      for (const thread of threads) {
        for (const recordedPath of threadManagedWorktreePaths(thread)) {
          if (!recordedPath || canonicalByRecordedPath.has(recordedPath)) continue;
          canonicalByRecordedPath.set(recordedPath, await canonicalizeRemovedPath(recordedPath));
        }
      }
      return canonicalByRecordedPath;
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });
}

function indexWorktreeOwners(
  threads: ReadonlyArray<ManagedWorktreeThreadRef>,
  canonical: ReadonlyMap<string, string>,
) {
  const index = new Map<string, ManagedWorktreeThreadRef[]>();
  for (const thread of threads) {
    const paths = new Set(
      [thread.worktreePath, thread.associatedWorktreePath].map((path) =>
        path ? canonical.get(path) : undefined,
      ),
    );
    for (const path of paths) {
      if (!path) continue;
      const owners = index.get(path) ?? [];
      owners.push(thread);
      index.set(path, owners);
    }
  }
  return index;
}

function snapshotDigestForWorktreePath(worktreePath: string): string {
  return createHash("sha256").update(worktreePath).digest("hex").slice(0, 12);
}

function snapshotOutputPath(input: {
  readonly snapshotsDir: string;
  readonly threadId: string;
  readonly worktreePath: string;
}): string {
  const digest = snapshotDigestForWorktreePath(input.worktreePath);
  const threadPathSegment = input.threadId
    .replace(/[^a-z0-9._-]+/giu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  return path.join(input.snapshotsDir, `${threadPathSegment || "thread"}-${digest}`);
}

/**
 * Classify inventory entries into immediate reclaim vs retained archived keepers.
 * Active owners and archived parallel attempts keep their checkouts. Deleted
 * paths bypass the archived retention window unless another owner keeps them.
 * An unowned checkout can be newly created or standalone, so preserve it.
 */
export function classifyManagedWorktreeRemovalCandidates(input: {
  readonly inventory: ReadonlyArray<ServerManagedWorktree>;
  readonly threads: ReadonlyArray<ManagedWorktreeThreadRef>;
  readonly canonicalByRecordedPath: ReadonlyMap<string, string>;
}): ReadonlyArray<ManagedWorktreeRemovalCandidate> {
  const inventoryByPath = new Map(input.inventory.map((entry) => [entry.path, entry]));
  const canonicalThreadPaths = (thread: ManagedWorktreeThreadRef) =>
    threadManagedWorktreePaths(thread).flatMap((recordedPath) => {
      const canonicalPath =
        recordedPath == null ? undefined : input.canonicalByRecordedPath.get(recordedPath);
      return canonicalPath === undefined ? [] : [canonicalPath];
    });
  const canonicalThreadPath = (thread: ManagedWorktreeThreadRef) =>
    canonicalThreadPaths(thread).find((worktreePath) => inventoryByPath.has(worktreePath)) ?? null;

  const retainedPaths = new Set<string>();
  for (const thread of input.threads) {
    if (
      !isActiveManagedWorktreeThread(thread) &&
      !(thread.retainOnArchive && isArchivedOnlyManagedWorktreeThread(thread))
    )
      continue;
    for (const worktreePath of canonicalThreadPaths(thread)) {
      retainedPaths.add(worktreePath);
      // Removing a parent directory would also discard a nested checkout.
      for (
        let parent = path.dirname(worktreePath);
        parent !== path.dirname(parent);
        parent = path.dirname(parent)
      ) {
        if (inventoryByPath.has(parent)) retainedPaths.add(parent);
      }
    }
  }

  const deletedCandidates: ManagedWorktreeRemovalCandidate[] = [];
  const seenDeletedPaths = new Set<string>();
  for (const thread of input.threads) {
    if (!isDeletedManagedWorktreeThread(thread)) continue;
    const worktreePath = canonicalThreadPath(thread);
    if (
      worktreePath === null ||
      retainedPaths.has(worktreePath) ||
      seenDeletedPaths.has(worktreePath)
    ) {
      continue;
    }
    const entry = inventoryByPath.get(worktreePath);
    if (!entry) continue;
    seenDeletedPaths.add(worktreePath);
    deletedCandidates.push({ entry, thread, reason: "deleted" });
  }

  const seenArchivedPaths = new Set<string>();
  const archivedKeepers = input.threads
    .filter(isArchivedOnlyManagedWorktreeThread)
    .map((thread) => {
      const worktreePath = canonicalThreadPath(thread);
      return worktreePath
        ? { thread, entry: inventoryByPath.get(worktreePath) ?? null }
        : { thread, entry: null };
    })
    .filter(
      (value): value is { thread: ManagedWorktreeThreadRef; entry: ServerManagedWorktree } =>
        value.entry !== null &&
        !retainedPaths.has(value.entry.path) &&
        !seenDeletedPaths.has(value.entry.path),
    )
    .sort((left, right) =>
      (right.thread.archivedAt ?? "").localeCompare(left.thread.archivedAt ?? ""),
    )
    .filter(({ entry }) => {
      if (seenArchivedPaths.has(entry.path)) return false;
      seenArchivedPaths.add(entry.path);
      return true;
    });

  const archivedRetentionCandidates = archivedKeepers.slice(MANAGED_WORKTREE_RETENTION_COUNT).map(
    ({ thread, entry }): ManagedWorktreeRemovalCandidate => ({
      entry,
      thread,
      reason: "archived-retention",
    }),
  );

  return [...deletedCandidates, ...archivedRetentionCandidates];
}

const ensureSnapshotsDir = (snapshotsDir: string) =>
  Effect.tryPromise({
    try: () => fs.mkdir(snapshotsDir, { recursive: true, mode: 0o700 }),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });

function parseNullSeparatedPaths(stdout: string): string[] {
  return stdout.split("\0").filter((entry) => entry.length > 0);
}

type IgnoredFileQuery = {
  readonly git: GitCoreShape;
  readonly cwd: string;
  readonly merged?: boolean;
};

const listIgnoredWorktreePaths = (input: IgnoredFileQuery) =>
  input.git
    .execute({
      operation: "ManagedWorktrees.ignoredPaths",
      cwd: input.cwd,
      args: [
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "-z",
        ...(input.merged ? ["--", ":(exclude,glob)**/node_modules/**"] : []),
      ],
      timeoutMs: 10_000,
      maxOutputBytes: 4 * 1024 * 1024,
      outputMode: "truncate",
    })
    .pipe(
      Effect.map((result) =>
        result.stdoutTruncated || result.stdout.includes("\uFFFD")
          ? null
          : parseNullSeparatedPaths(result.stdout),
      ),
    );

/** Ordinary Git removal deletes ignored files even when it refuses a dirty checkout. */
export const hasIgnoredWorktreeFiles = (input: {
  readonly git: GitCoreShape;
  readonly cwd: string;
}) =>
  listIgnoredWorktreePaths(input).pipe(Effect.map((paths) => paths === null || paths.length > 0));

/**
 * Ignored files are not part of `snapshotWorktree` unless `.worktreeinclude`
 * opts them in, and `git worktree remove` still deletes them. Return null when
 * the list cannot be read safely, so the caller keeps the checkout.
 */
const listUnpreservedIgnoredPaths = (input: IgnoredFileQuery) =>
  Effect.gen(function* () {
    const all = yield* listIgnoredWorktreePaths(input);
    if (!all?.length) return all;

    const includePath = path.join(input.cwd, ".worktreeinclude");
    const hasInclude = yield* Effect.tryPromise({
      try: () =>
        fs
          .stat(includePath)
          .then((entry) => entry.isFile())
          .catch((cause: unknown) => {
            if (isMissingPathError(cause)) return false;
            throw cause;
          }),
      catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    });
    if (!hasInclude) return all;

    const included = yield* input.git.execute({
      operation: "ManagedWorktrees.includedIgnoredPaths",
      cwd: input.cwd,
      args: ["ls-files", "--others", "--ignored", "--exclude-from=.worktreeinclude", "-z"],
      timeoutMs: 10_000,
      maxOutputBytes: 4 * 1024 * 1024,
      outputMode: "truncate",
    });
    if (included.stdoutTruncated || included.stdout.includes("\uFFFD")) return null;
    const includedPaths = new Set(parseNullSeparatedPaths(included.stdout));
    return all.filter((entry) => !includedPaths.has(entry));
  });

function sameFileVersion(before: BigIntStats, after: BigIntStats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  );
}

async function snapshotFileIdentity(root: string, relativePath: string, signal: AbortSignal) {
  const filename = path.resolve(root, relativePath);
  if (!isManagedWorktreePath({ worktreesDir: root, worktreePath: filename })) return null;
  // Inspect the link itself without reading through a link in its parent chain.
  if (!isPathInside(await fs.realpath(root), await fs.realpath(path.dirname(filename))))
    return null;
  const before = await fs.lstat(filename, { bigint: true });
  if (before.isSymbolicLink()) {
    const target = await fs.readlink(filename);
    const after = await fs.lstat(filename, { bigint: true });
    return sameFileVersion(before, after)
      ? { type: "symlink", value: target, version: before }
      : null;
  }
  if (!before.isFile()) return null;
  const file = await fs.open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!sameFileVersion(before, await file.stat({ bigint: true }))) return null;
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false, signal })) {
      hash.update(chunk);
    }
    if (!sameFileVersion(before, await fs.lstat(filename, { bigint: true }))) return null;
    return { type: "file", mode: before.mode, value: hash.digest("hex"), version: before };
  } finally {
    await file.close();
  }
}

const ignoredFilesMatchSnapshot = (
  input: IgnoredFileQuery & {
    readonly snapshotPath: string;
  },
) =>
  Effect.gen(function* () {
    const paths = yield* listIgnoredWorktreePaths(input);
    if (paths === null) return false;
    if (paths.length === 0) return true;
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const versions = new Map<string, BigIntStats>();
        for (const relativePath of paths) {
          const saved = await snapshotFileIdentity(
            path.join(input.snapshotPath, "files"),
            relativePath,
            signal,
          );
          const current = await snapshotFileIdentity(input.cwd, relativePath, signal);
          if (
            !saved ||
            !current ||
            saved.type !== current.type ||
            saved.mode !== current.mode ||
            saved.value !== current.value
          )
            return null;
          versions.set(relativePath, current.version);
        }
        return versions;
      },
      catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    }).pipe(
      Effect.flatMap((versions) =>
        Effect.gen(function* () {
          if (!versions) return false;
          const latestPaths = yield* listIgnoredWorktreePaths(input);
          if (!latestPaths || latestPaths.length !== versions.size) return false;
          return yield* Effect.tryPromise({
            try: async () => {
              for (const name of latestPaths) {
                const saved = versions.get(name);
                if (
                  !saved ||
                  !sameFileVersion(
                    saved,
                    await fs.lstat(path.join(input.cwd, name), { bigint: true }),
                  )
                )
                  return false;
              }
              return true;
            },
            catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
          });
        }),
      ),
      Effect.catchIf(isMissingPathError, () => Effect.succeed(false)),
    );
  });

type ManagedWorktreeReclaimResult = "removed" | "keep" | "retry";
type WorktreeRemovalDecision = "remove" | "keep" | "retry";

function removeManagedWorktreeSafely(input: {
  readonly worktreesDir: string;
  readonly snapshotsDir: string;
  readonly candidate: ManagedWorktreeRemovalCandidate;
  readonly git: GitCoreShape;
  readonly withOwnership?: ManagedWorktreeMergeCleanup["withOwnership"];
  readonly revalidate: (
    candidate: ManagedWorktreeRemovalCandidate,
  ) => Effect.Effect<WorktreeRemovalDecision, Error>;
}): Effect.Effect<ManagedWorktreeReclaimResult, Error> {
  const { entry, thread, reason } = input.candidate;
  const snapshotPath = snapshotOutputPath({
    snapshotsDir: input.snapshotsDir,
    // A retry must never replace dependency files left by an interrupted removal.
    threadId: reason === "merged" ? `${randomUUID()}-${thread.id}` : thread.id,
    worktreePath: entry.path,
  });

  const query = { git: input.git, cwd: entry.path, merged: reason === "merged" };
  const canPreserveIgnoredFiles = listUnpreservedIgnoredPaths(query).pipe(
    Effect.flatMap((ignoredPaths) =>
      ignoredPaths !== null && ignoredPaths.length === 0
        ? Effect.succeed(true)
        : Effect.logWarning(
            "managed worktree cleanup kept ignored local files outside the snapshot",
            {
              threadId: thread.id,
              worktreePath: entry.path,
              reason,
              ignoredPathCount: ignoredPaths?.length ?? null,
            },
          ).pipe(Effect.as(false)),
    ),
  );
  const revalidate = input.revalidate(input.candidate);
  const dependencies = new Set<string>();
  const unrecoverable = hasUnrecoverableWorktreeState({
    ...query,
    ...(query.merged ? { dependencies } : {}),
  });
  const removal = Effect.gen(function* () {
    const before = yield* revalidate;
    if (before !== "remove") return before;
    if (!(yield* canPreserveIgnoredFiles)) return "keep" as const;
    if (yield* unrecoverable) return "keep" as const;
    // Capture the current files under the same lifecycle fence as removal.
    // Changes to included ignored files are invisible to Git's clean-state check.
    yield* input.git.snapshotWorktree({ cwd: entry.path, outputPath: snapshotPath });

    // Merge revalidation already reads branch and dirty state together with HEAD.
    if (reason !== "merged") {
      const status = yield* input.git.statusDetails(entry.path);
      if (!status.branch || status.hasWorkingTreeChanges) return "keep" as const;
    }

    const after = yield* revalidate;
    if (after !== "remove") return after;
    if (yield* unrecoverable) return "keep" as const;
    const remove = Effect.gen(function* () {
      // Recheck all ignored paths, including newly created dependency trees.
      if (!(yield* ignoredFilesMatchSnapshot({ git: input.git, cwd: entry.path, snapshotPath }))) {
        return yield* Effect.fail(new Error("Ignored files changed after snapshot"));
      }
      if (query.merged && (yield* revalidate) !== "remove") {
        return yield* Effect.fail(new Error("Worktree changed before removal"));
      }
      yield* input.git.removeWorktree({
        skipGlobalPrune: true,
        cwd: entry.workspaceRoot,
        path: entry.path,
        force: false,
        // The snapshot records HEAD but cannot keep an otherwise unreachable commit.
        reclaimTemporaryBranch: false,
      });
    });
    if (dependencies.size === 0) {
      yield* remove;
    } else {
      const moved = new Map<string, string>();
      // Rename on the same volume. Never copy a large install or follow a linked parent.
      yield* Effect.tryPromise({
        try: async () => {
          const root = await fs.realpath(entry.path);
          for (const relative of dependencies) {
            const source = path.join(root, relative);
            if ((await fs.realpath(source)) !== source) throw new Error("Dependency path changed");
            const target = path.join(snapshotPath, "dependencies", relative);
            await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
            await fs.rename(source, target);
            moved.set(source, target);
          }
        },
        catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
      }).pipe(
        Effect.andThen(remove),
        Effect.onError(() =>
          Effect.forEach(
            moved,
            ([source, target]) =>
              Effect.tryPromise(async () => {
                if ((await fs.realpath(path.dirname(source))) !== path.dirname(source))
                  throw new Error("Dependency parent changed");
                await fs.rename(target, source);
              }).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Dependency files retained in recovery snapshot", {
                    target,
                    error,
                  }),
                ),
              ),
            { discard: true },
          ),
        ),
        Effect.uninterruptible,
      );
    }
    return "removed" as const;
  });
  const managedRemoval = input.withOwnership
    ? input.withOwnership(removal).pipe(Effect.map(Option.getOrElse(() => "retry" as const)))
    : removal;
  return input.git
    .withMutation(
      entry.workspaceRoot,
      managedRemoval.pipe(
        Effect.tap((removed) =>
          removed === "removed"
            ? discardEmptyManagedWorktreeParent({
                worktreesDir: input.worktreesDir,
                worktreePath: entry.path,
              })
            : Effect.void,
        ),
      ),
    )
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("managed worktree retention skipped an unsafe cleanup", {
          threadId: thread.id,
          worktreePath: entry.path,
          reason,
          error: error instanceof Error ? error.message : String(error),
        }).pipe(Effect.as("retry" as const)),
      ),
    );
}

interface ManagedWorktreePruneInput {
  readonly worktreesDir: string;
  readonly snapshotsDir: string;
  readonly threads: ReadonlyArray<ManagedWorktreeThreadRef>;
  readonly git: GitCoreShape;
  readonly mergeCleanup?: ManagedWorktreeMergeCleanup;
  readonly readThreads?: () => Effect.Effect<ReadonlyArray<ManagedWorktreeThreadRef>, Error>;
  readonly projectRoots?: ReadonlyArray<string>;
  readonly readUsage?: () => Effect.Effect<ManagedWorktreeUsage, Error>;
  /** Deletion cleanup runs before the owner row is purged. */
  readonly onlyDeletedThreadId?: string;
}

/** Keep active worktrees and the 15 most recently archived managed worktrees. */
export function pruneArchivedManagedWorktrees(input: ManagedWorktreePruneInput) {
  return runManagedWorktreeCleanup(input).pipe(Effect.map((result) => result.inventory));
}

function runManagedWorktreeCleanup(input: ManagedWorktreePruneInput) {
  return Effect.gen(function* () {
    const { entries: inventory, unverifiedPaths } = yield* readManagedWorktreeInventory(input);
    // Merge proofs are immutable for this sweep. Recheck ownership, protection,
    // dirty state and HEAD around snapshotting without repeating GitHub requests.
    const mergeCleanup = input.mergeCleanup;
    const proofs = new Map<string, ReturnType<GitHubCliShape["getPullRequestWithChecks"]>>();
    const canonicalByRecordedPath = yield* canonicalizeThreadWorktreePaths(input.threads);
    const ownersByPath = indexWorktreeOwners(input.threads, canonicalByRecordedPath);
    // A deleted sibling cannot reclaim an archived owner's checkout. Leave it
    // eligible for the exact-merge check instead.
    const removalCandidates = classifyManagedWorktreeRemovalCandidates({
      inventory,
      threads: input.threads,
      canonicalByRecordedPath,
    }).filter(
      ({ reason, entry }) =>
        reason !== "deleted" || ownersByPath.get(entry.path)?.every(isDeletedManagedWorktreeThread),
    );
    const scopedCandidates = input.onlyDeletedThreadId
      ? removalCandidates.filter(
          (candidate) =>
            candidate.reason === "deleted" && candidate.thread.id === input.onlyDeletedThreadId,
        )
      : removalCandidates;
    if (!input.onlyDeletedThreadId && mergeCleanup && (yield* mergeCleanup.enabled)) {
      for (const entry of inventory) {
        if (removalCandidates.some((candidate) => candidate.entry.path === entry.path)) continue;
        const candidate = yield* mergedWorktreeCandidate({
          entry,
          ownersByPath,
          git: input.git,
          policy: mergeCleanup,
          proofs,
        });
        if (candidate) removalCandidates.push(candidate);
      }
    }
    const revalidateRemoval = (candidate: ManagedWorktreeRemovalCandidate) =>
      Effect.gen(function* () {
        const usage = input.readUsage
          ? yield* input.readUsage()
          : {
              threads: input.readThreads ? yield* input.readThreads() : input.threads,
              projectRoots: input.projectRoots ?? [],
            };
        const { threads } = usage;
        const canonical = yield* canonicalizeThreadWorktreePaths(threads);
        const ownersByPath = indexWorktreeOwners(threads, canonical);
        const owners = ownersByPath.get(candidate.entry.path) ?? [];
        if (owners.some(isActiveManagedWorktreeThread)) return "keep" as const;
        // Every owner, deleted included, must be explicitly idle before a shared
        // checkout is removed. A busy deleted owner can still be running work.
        if (owners.some((thread) => thread.busy !== false)) return "retry" as const;
        const owner = owners.find((thread) => thread.id === candidate.thread.id);
        if (!owner) return "keep" as const;
        for (const other of owners) {
          if (
            other.worktreePath &&
            other.associatedWorktreePath &&
            canonical.get(other.worktreePath) !== canonical.get(other.associatedWorktreePath)
          )
            return "keep" as const;
        }
        const ownerPath = threadManagedWorktreePath(owner);
        const canonicalOwnerPath = ownerPath ? (canonical.get(ownerPath) ?? null) : null;
        if (canonicalOwnerPath !== candidate.entry.path) return "keep" as const;
        if (candidate.reason === "deleted") {
          if (
            !isDeletedManagedWorktreeThread(owner) ||
            owners.some((other) => !isDeletedManagedWorktreeThread(other))
          )
            return "keep" as const;
        } else if (!isArchivedOnlyManagedWorktreeThread(owner)) {
          return "keep" as const;
        }
        if (yield* hasUncapturedWorktreeUsage({ ...usage, worktreePath: candidate.entry.path })) {
          return "keep" as const;
        }
        if (mergeCleanup) {
          if (yield* mergeCleanup.isPathProtected(candidate.entry.path)) return "retry" as const;
          for (const other of owners) {
            if (yield* mergeCleanup.isProtected(other.id, isDeletedManagedWorktreeThread(other))) {
              return "retry" as const;
            }
          }
        }
        if (candidate.reason === "merged") {
          if (!mergeCleanup || !(yield* mergeCleanup.enabled)) return "keep" as const;
          const fresh = yield* mergedWorktreeCandidate({
            entry: candidate.entry,
            ownersByPath,
            git: input.git,
            policy: mergeCleanup,
            rechecking: true,
            proofs,
          });
          if (fresh === null || fresh.expectedHead !== candidate.expectedHead)
            return "keep" as const;
        }
        return "remove" as const;
      });
    const removedPaths = new Set<string>();
    const mergedRemovals: string[] = [];
    let reclaim: ManagedWorktreeReclaimResult = "keep";
    const deletedOwner = input.threads.find(
      (thread) => thread.id === input.onlyDeletedThreadId && isDeletedManagedWorktreeThread(thread),
    );
    const recordedPath = deletedOwner ? threadManagedWorktreePath(deletedOwner) : null;
    const ownerPath = recordedPath === null ? undefined : canonicalByRecordedPath.get(recordedPath);
    if (
      ownerPath !== undefined &&
      unverifiedPaths.has(ownerPath) &&
      !ownersByPath.get(ownerPath)?.some((owner) => !isDeletedManagedWorktreeThread(owner))
    ) {
      reclaim = "retry";
    }
    if (scopedCandidates.length > 0) {
      yield* ensureSnapshotsDir(input.snapshotsDir);
      yield* Effect.forEach(
        scopedCandidates,
        (candidate) =>
          removeManagedWorktreeSafely({
            worktreesDir: input.worktreesDir,
            snapshotsDir: input.snapshotsDir,
            candidate,
            git: input.git,
            revalidate: revalidateRemoval,
            ...(mergeCleanup ? { withOwnership: mergeCleanup.withOwnership } : {}),
          }).pipe(
            Effect.tap((outcome) =>
              Effect.sync(() => {
                if (outcome === "removed") {
                  removedPaths.add(candidate.entry.path);
                  if (candidate.reason === "merged") mergedRemovals.push(candidate.entry.path);
                }
                if (input.onlyDeletedThreadId) reclaim = outcome;
              }),
            ),
          ),
        { discard: true, concurrency: 1 },
      );
    }
    // The age sweep runs on every pass (startup, retention, listing) even when
    // nothing was removed now, so snapshots from earlier passes still expire.
    yield* pruneExpiredManagedWorktreeSnapshots({ snapshotsDir: input.snapshotsDir });
    return {
      inventory: inventory.filter((entry) => !removedPaths.has(entry.path)),
      reclaim,
      mergedRemovals,
    };
  });
}

/**
 * The notice a sweep hands back to its caller: which merge-verified worktrees went
 * away and where their recovery snapshots live. Undefined when nothing was removed.
 */
export function managedWorktreeCleanupReport(input: {
  readonly removedPaths: ReadonlyArray<string>;
  readonly snapshotsDir: string;
}): ServerManagedWorktreeCleanup | undefined {
  if (input.removedPaths.length === 0) return undefined;
  return {
    removedPaths: [...input.removedPaths].toSorted(),
    snapshotsDir: input.snapshotsDir,
  };
}

interface ProjectedManagedWorktreeCleanupInput {
  readonly baseDir: string;
  readonly worktreesDir: string;
  readonly snapshotQuery: ProjectionSnapshotQueryShape;
  readonly git: GitCoreShape;
  readonly mergeCleanup?: ManagedWorktreeMergeCleanup;
  readonly onlyDeletedThreadId?: string;
}

function runProjectedWorktreeCleanup(input: ProjectedManagedWorktreeCleanupInput) {
  return Effect.gen(function* () {
    // Deliberately not the shell snapshot: it hides soft-deleted threads, and a
    // retention-deleted thread still owns a worktree that must be reclaimed.
    const readUsage = input.snapshotQuery.readManagedWorktreeUsage;
    const usage = yield* readUsage();
    return yield* runManagedWorktreeCleanup({
      worktreesDir: input.worktreesDir,
      snapshotsDir: managedWorktreeSnapshotsDir(input.baseDir),
      ...usage,
      git: input.git,
      readUsage,
      ...(input.mergeCleanup ? { mergeCleanup: input.mergeCleanup } : {}),
      ...(input.onlyDeletedThreadId ? { onlyDeletedThreadId: input.onlyDeletedThreadId } : {}),
    });
  });
}

export function pruneProjectedArchivedManagedWorktrees(
  input: ProjectedManagedWorktreeCleanupInput,
) {
  return runProjectedWorktreeCleanup(input).pipe(Effect.map((result) => result.inventory));
}

/** The same sweep, reporting what automatic cleanup removed so the app can say so. */
export function pruneProjectedMergedManagedWorktrees(input: ProjectedManagedWorktreeCleanupInput) {
  return runProjectedWorktreeCleanup(input).pipe(
    Effect.map((result) =>
      managedWorktreeCleanupReport({
        removedPaths: result.mergedRemovals,
        snapshotsDir: managedWorktreeSnapshotsDir(input.baseDir),
      }),
    ),
  );
}

export function reclaimDeletedManagedWorktree(
  input: ProjectedManagedWorktreeCleanupInput & { readonly onlyDeletedThreadId: string },
) {
  return runProjectedWorktreeCleanup(input).pipe(Effect.map((result) => result.reclaim));
}

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const isMissingPathError = (cause: unknown) =>
  (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

async function listSnapshotDirectories(snapshotsDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(snapshotsDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => path.join(snapshotsDir, entry.name));
  } catch (cause) {
    if (isMissingPathError(cause)) return [];
    throw cause;
  }
}

async function readSnapshotManifest(
  snapshotPath: string,
): Promise<{ readonly sourceWorktree?: unknown; readonly createdAt?: unknown } | null> {
  try {
    const parsed: unknown = JSON.parse(
      await fs.readFile(path.join(snapshotPath, SNAPSHOT_MANIFEST_FILENAME), "utf8"),
    );
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// A removed worktree no longer exists, so realpath it through its parent (which
// usually still does) to reach the same canonical form the inventory scan and
// snapshot digests used. Falls back to plain resolution.
async function canonicalizeRemovedPath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  return fs
    .realpath(resolved)
    .catch(() =>
      fs
        .realpath(path.dirname(resolved))
        .then((parent) => path.join(parent, path.basename(resolved))),
    )
    .catch(() => resolved);
}

/**
 * Remove the per-worktree parent folder (`<worktreesDir>/<repo>` or
 * `<worktreesDir>/<id>`) once it is empty. Only a direct child of `worktreesDir`
 * qualifies: never `worktreesDir` itself, never anything outside it. Never fails.
 */
export function discardEmptyManagedWorktreeParent(input: {
  readonly worktreesDir: string;
  readonly worktreePath: string;
}): Effect.Effect<void, never> {
  return Effect.tryPromise({
    try: async () => {
      const parent = path.dirname(path.resolve(input.worktreePath));
      const [canonicalWorktreesDir, canonicalGrandparent] = await Promise.all([
        canonicalizeRemovedPath(input.worktreesDir),
        canonicalizeRemovedPath(path.dirname(parent)),
      ]);
      if (canonicalGrandparent !== canonicalWorktreesDir) return;
      let entries: string[];
      try {
        entries = await fs.readdir(parent);
      } catch (cause) {
        if (isMissingPathError(cause)) return;
        throw cause;
      }
      if (entries.length > 0) return;
      // rmdir refuses a non-empty directory, so a worktree created here since the
      // readdir above cannot be lost.
      await fs.rmdir(parent);
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("managed worktree cleanup could not remove its empty parent folder", {
        worktreePath: input.worktreePath,
        error: errorMessage(cause),
      }),
    ),
  );
}

/**
 * Best-effort cleanup of what an explicit managed-worktree removal leaves behind:
 * recovery snapshots taken for that path, and the per-worktree parent folder
 * (`<worktreesDir>/<repo>` or `<worktreesDir>/<id>`) once it is empty. Never fails;
 * every problem is logged and skipped.
 */
export function discardManagedWorktreeResidue(input: {
  readonly worktreesDir: string;
  readonly snapshotsDir: string;
  readonly worktreePath: string;
}): Effect.Effect<void, never> {
  const discardSnapshots = Effect.tryPromise({
    try: async () => {
      const canonicalPath = await canonicalizeRemovedPath(input.worktreePath);
      const pathForms = new Set([
        input.worktreePath,
        path.resolve(input.worktreePath),
        canonicalPath,
      ]);
      const digestSuffixes = [...pathForms].map(
        (candidate) => `-${snapshotDigestForWorktreePath(candidate)}`,
      );
      const removed: string[] = [];
      for (const snapshotPath of await listSnapshotDirectories(input.snapshotsDir)) {
        const name = path.basename(snapshotPath);
        let matches = digestSuffixes.some(
          (suffix) => name.endsWith(suffix) || name.includes(`${suffix}.tmp-`),
        );
        if (!matches) {
          const manifest = await readSnapshotManifest(snapshotPath);
          const sourceWorktree = manifest?.sourceWorktree;
          matches =
            typeof sourceWorktree === "string" &&
            (pathForms.has(sourceWorktree) ||
              pathForms.has(await canonicalizeRemovedPath(sourceWorktree)));
        }
        if (!matches) continue;
        await fs.rm(snapshotPath, { recursive: true, force: true });
        removed.push(snapshotPath);
      }
      return removed;
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("managed worktree cleanup could not discard recovery snapshots", {
        worktreePath: input.worktreePath,
        error: errorMessage(cause),
      }),
    ),
  );

  return Effect.andThen(
    discardSnapshots,
    discardEmptyManagedWorktreeParent({
      worktreesDir: input.worktreesDir,
      worktreePath: input.worktreePath,
    }),
  );
}

/**
 * Delete recovery snapshots older than {@link MANAGED_WORKTREE_SNAPSHOT_RETENTION_MS}.
 * Snapshots without a readable manifest are kept, except for staging directories an
 * interrupted snapshot left behind, which expire by mtime. Never fails.
 */
export function pruneExpiredManagedWorktreeSnapshots(input: {
  readonly snapshotsDir: string;
  readonly now?: number;
}): Effect.Effect<ReadonlyArray<string>, never> {
  return Effect.tryPromise({
    try: () => listSnapshotDirectories(input.snapshotsDir),
    catch: (cause) => cause,
  }).pipe(
    Effect.flatMap((snapshotPaths) => {
      const now = input.now ?? Date.now();
      return Effect.forEach(
        snapshotPaths,
        (snapshotPath) =>
          Effect.tryPromise({
            try: async () => {
              let createdAtMs: number;
              if (SNAPSHOT_STAGING_DIR_PATTERN.test(path.basename(snapshotPath))) {
                createdAtMs = (await fs.stat(snapshotPath)).mtimeMs;
              } else {
                const createdAt = (await readSnapshotManifest(snapshotPath))?.createdAt;
                if (typeof createdAt !== "string") return null;
                createdAtMs = Date.parse(createdAt);
              }
              if (
                !Number.isFinite(createdAtMs) ||
                now - createdAtMs <= MANAGED_WORKTREE_SNAPSHOT_RETENTION_MS
              ) {
                return null;
              }
              await fs.rm(snapshotPath, { recursive: true, force: true });
              return snapshotPath;
            },
            catch: (cause) => cause,
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("managed worktree snapshot expiry skipped an entry", {
                snapshotPath,
                error: errorMessage(cause),
              }).pipe(Effect.as(null)),
            ),
          ),
        { concurrency: 1 },
      );
    }),
    Effect.map((removed) => removed.filter((entry): entry is string => entry !== null)),
    Effect.catch((cause) =>
      Effect.logWarning("managed worktree snapshot expiry could not scan snapshots", {
        snapshotsDir: input.snapshotsDir,
        error: errorMessage(cause),
      }).pipe(Effect.as([] as ReadonlyArray<string>)),
    ),
  );
}
