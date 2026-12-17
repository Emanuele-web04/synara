/**
 * GitCore - Effect service contract for low-level Git operations.
 *
 * Wraps core repository primitives used by higher-level orchestration
 * services and WebSocket routes.
 *
 * @module GitCore
 */
import { ServiceMap } from "effect";
import type { Effect, Scope } from "effect";
import type {
  GitBlameLineInput,
  GitReadFileAtRevInput,
  GitReadFileAtRevResult,
  GitBlameLineResult,
  GitCheckoutCommitInput,
  GitCheckoutInput,
  GitCheckoutRemoteBranchInput,
  GitCheckoutRemoteBranchResult,
  GitCherryPickCommitInput,
  GitCommitActionResult,
  GitCreateBranchInput,
  GitCreateTagInput,
  GitCreateTagResult,
  GitDeleteBranchRefInput,
  GitDeleteRefResult,
  GitDeleteTagRefInput,
  GitBranchActionResult,
  GitMergeBranchInput,
  GitPullBranchInput,
  GitPushBranchInput,
  GitRebaseBranchInput,
  GitCreateDetachedWorktreeInput,
  GitWorktreeSetupPhase,
  GitCreateDetachedWorktreeResult,
  GitCreateWorktreeInput,
  GitCreateWorktreeResult,
  GitInitInput,
  GitListBranchesInput,
  GitListBranchesResult,
  GitRefineBranchMergeStatesInput,
  GitRefineBranchMergeStatesResult,
  GitListCommitHistoryInput,
  GitListCommitHistoryResult,
  GitListRecentCommitsInput,
  GitListRecentCommitsResult,
  GitReadCommitDiffInput,
  GitReadCommitDiffResult,
  GitRevertCommitInput,
  GitPullResult,
  GitRemoveIndexLockInput,
  GitRemoveWorktreeInput,
  GitStashAndCheckoutInput,
  GitStashApplyInput,
  GitStashApplyResult,
  GitStashCreateInput,
  GitStashCreateResult,
  GitStashDropInput,
  GitStashInfoInput,
  GitStashInfoResult,
  GitStashListInput,
  GitStashListResult,
  GitStatusInput,
  GitStatusResult,
  GitWorkingTreeDiffStatsResult,
} from "@synara/contracts";

import type { GitCheckoutDirtyWorktreeError, GitCommandError } from "../Errors.ts";

/** Outcome of seeding a worktree's dependency trees (see seedWorktreeDependencies). */
export type WorktreeDependencySeedResult =
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "cloned"; readonly cloned: number; readonly failed: number };

export interface ExecuteGitInput {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowNonZeroExit?: boolean;
  /** null waits for completion or caller interruption without a wall-clock deadline. */
  readonly timeoutMs?: number | null;
  readonly maxOutputBytes?: number;
  readonly outputMode?: "error" | "truncate";
  /** Text filters such as `git patch-id` send a string; binary plumbing sends bytes or a file. */
  readonly stdin?: string | Uint8Array | { readonly file: string };
  readonly stdoutFile?: { readonly path: string; readonly maxBytes: number };
  readonly progress?: ExecuteGitProgress;
}

export interface ExecuteGitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated?: boolean;
  readonly stderrTruncated?: boolean;
}

export interface GitStatusDetails extends Omit<GitStatusResult, "pr"> {
  isRepo: boolean;
  hasOriginRemote: boolean;
  isDefaultBranch: boolean;
  upstreamRef: string | null;
}

export interface GitBranchContext {
  readonly isRepo: boolean;
  readonly branch: string | null;
  readonly upstreamRef: string | null;
}

export type GitActionStatus = Pick<
  GitStatusDetails,
  "branch" | "upstreamRef" | "hasUpstream" | "aheadCount" | "behindCount" | "hasWorkingTreeChanges"
>;

export type GitDiffScope = "branch" | "staged" | "unstaged" | "workingTree" | "ref";

export interface GitPreparedCommitContext {
  stagedSummary: string;
  stagedPatch: string;
}

export interface ExecuteGitProgress {
  /** Use NUL records for machine-readable Git output containing arbitrary paths. */
  readonly stdoutLineDelimiter?: "\n" | "\0";
  readonly onStdoutLine?: (line: string) => Effect.Effect<void, never>;
  readonly onStderrLine?: (line: string) => Effect.Effect<void, never>;
  readonly onHookStarted?: (hookName: string) => Effect.Effect<void, never>;
  readonly onHookFinished?: (input: {
    hookName: string;
    exitCode: number | null;
    durationMs: number | null;
  }) => Effect.Effect<void, never>;
}

export interface GitCommitProgress {
  readonly onOutputLine?: (input: {
    stream: "stdout" | "stderr";
    text: string;
  }) => Effect.Effect<void, never>;
  readonly onHookStarted?: (hookName: string) => Effect.Effect<void, never>;
  readonly onHookFinished?: (input: {
    hookName: string;
    exitCode: number | null;
    durationMs: number | null;
  }) => Effect.Effect<void, never>;
}

export interface GitCommitOptions {
  readonly timeoutMs?: number | null;
  readonly progress?: GitCommitProgress;
}

export interface GitPushResult {
  status: "pushed" | "skipped_up_to_date";
  branch: string;
  upstreamBranch?: string | undefined;
  setUpstream?: boolean | undefined;
}

export interface GitRangeContext {
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
}

export interface GitWorkingTreePatch {
  patch: string;
  truncated: boolean;
}

export interface GitRenameBranchInput {
  cwd: string;
  oldBranch: string;
  newBranch: string;
}

export interface GitRenameBranchResult {
  branch: string;
}

export interface GitDeleteBranchInput {
  cwd: string;
  branch: string;
  force?: boolean | undefined;
}

export interface GitWorktreeOwnershipProof {
  readonly token: string;
  readonly gitDir: string;
  readonly branch: string | null;
  readonly head: string;
  /** Baseline state, including copied tracked, untracked, and .worktreeinclude files. */
  readonly stateHash?: string;
}

export interface GitVerifyWorktreeOwnershipResult {
  readonly verified: boolean;
  readonly reason: string | null;
}

export interface GitSnapshotWorktreeInput {
  readonly cwd: string;
  readonly outputPath: string;
}

export interface GitFetchPullRequestBranchInput {
  cwd: string;
  prNumber: number;
  branch: string;
}

export interface GitFetchPullRequestCommitInput {
  cwd: string;
  prNumber: number;
  /** When provided by a full PR URL, must match the remote used for the fetch. */
  expectedRepositoryNameWithOwner?: string;
}

export interface GitEnsureRemoteInput {
  cwd: string;
  preferredName: string;
  url: string;
}

export interface GitFetchRemoteBranchInput {
  cwd: string;
  remoteName: string;
  remoteBranch: string;
  localBranch: string;
}

export interface GitSetBranchUpstreamInput {
  cwd: string;
  branch: string;
  remoteName: string;
  remoteBranch: string;
}

export interface GitPublishBranchInput {
  cwd: string;
  branch: string;
}

/**
 * GitCoreShape - Service API for low-level Git repository interactions.
 */
export interface GitCoreShape {
  /** Serialize one complete mutation saga by canonical repository common directory. */
  readonly withMutation: <A, E, R>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | GitCommandError, R>;
  /**
   * Execute a raw Git command.
   * Instances in the same loaded module share four general finite slots, two finite
   * CheckpointStore.* slots and two long/network slots (eight total).
   * Long/network includes unlimited commands and commit, push, pull, fetch or clone.
   * Each FIFO class admits at most 128 queued callers; overload fails with GitCommandError.
   * Queue time precedes the command deadline, but counts toward enclosing caller deadlines.
   * Slots stay owned through process cleanup; push/fetch/pull/clone disable Git terminal prompting.
   * Background status refresh uses immediate admission and skips busy slots without enqueueing.
   */
  readonly execute: (input: ExecuteGitInput) => Effect.Effect<ExecuteGitResult, GitCommandError>;

  /**
   * Read Git status from local refs; opportunistic background refresh may update a later read.
   */
  readonly status: (input: GitStatusInput) => Effect.Effect<GitStatusResult, GitCommandError>;

  /**
   * Read detailed working tree / branch status from local refs. Opportunistic background
   * refresh may update a later read; this response does not guarantee latest remote state.
   */
  readonly statusDetails: (cwd: string) => Effect.Effect<GitStatusDetails, GitCommandError>;

  /**
   * Read action preconditions from local refs without collecting paths, contents or diff stats.
   * Opportunistic background refresh may update a later read, without delaying this response.
   */
  readonly readActionStatus: (cwd: string) => Effect.Effect<GitActionStatus, GitCommandError>;

  /** Read only branch identity, without diff stats or remote refresh work. */
  readonly readBranchContext: (cwd: string) => Effect.Effect<GitBranchContext, GitCommandError>;

  /**
   * Read a unified patch for the current working tree, including untracked files.
   * An optional file path limits the patch to that literal path and its rename source.
   */
  readonly readWorkingTreePatch: (
    cwd: string,
    filePath?: string,
  ) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

  /**
   * Read only unstaged tracked changes plus untracked files.
   */
  readonly readUnstagedPatch: (cwd: string) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

  /**
   * Read only staged changes.
   */
  readonly readStagedPatch: (cwd: string) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

  /**
   * Read aggregate branch changes from the upstream/base merge-base through the working tree.
   */
  readonly readBranchPatch: (cwd: string) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

  readonly blameLine: (
    input: GitBlameLineInput,
  ) => Effect.Effect<GitBlameLineResult, GitCommandError>;

  readonly readFileAtRev: (
    input: GitReadFileAtRevInput,
  ) => Effect.Effect<GitReadFileAtRevResult, GitCommandError>;

  readonly readRefPatch: (
    cwd: string,
    ref: string,
  ) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

  /** Read aggregate diff counts without materializing a unified patch. */
  readonly readDiffStats: (
    cwd: string,
    scope: GitDiffScope,
    ref?: string,
  ) => Effect.Effect<GitWorkingTreeDiffStatsResult, GitCommandError>;

  /**
   * Build staged change context for commit generation.
   */
  readonly prepareCommitContext: (
    cwd: string,
    filePaths?: readonly string[],
  ) => Effect.Effect<GitPreparedCommitContext | null, GitCommandError>;

  /**
   * Create a commit with provided subject/body.
   */
  readonly commit: (
    cwd: string,
    subject: string,
    body: string,
    options?: GitCommitOptions,
  ) => Effect.Effect<{ commitSha: string }, GitCommandError>;

  /**
   * Push current branch, setting upstream if needed.
   */
  readonly pushCurrentBranch: (
    cwd: string,
    fallbackBranch: string | null,
  ) => Effect.Effect<GitPushResult, GitCommandError>;

  /**
   * Collect commit/diff context between base branch and current HEAD.
   */
  readonly readRangeContext: (
    cwd: string,
    baseBranch: string,
  ) => Effect.Effect<GitRangeContext, GitCommandError>;

  /**
   * Read a Git config value from the local repository.
   */
  readonly readConfigValue: (
    cwd: string,
    key: string,
  ) => Effect.Effect<string | null, GitCommandError>;

  /**
   * List local + remote branches and branch metadata.
   */
  readonly listBranches: (
    input: GitListBranchesInput,
  ) => Effect.Effect<GitListBranchesResult, GitCommandError>;

  /**
   * Prove the expensive merge states (`rebase-merged`, `squash-merged`) for a bounded set
   * of refs. `listBranches` answers the ancestry question only, so the graph can paint
   * before this runs; refinement then changes badges, never selection.
   */
  readonly refineBranchMergeStates: (
    input: GitRefineBranchMergeStatesInput,
  ) => Effect.Effect<GitRefineBranchMergeStatesResult, GitCommandError>;

  readonly listRecentCommits: (
    input: GitListRecentCommitsInput,
  ) => Effect.Effect<GitListRecentCommitsResult, GitCommandError>;

  /**
   * Page through `git log` for the commit graph, with parents and ref decorations.
   */
  readonly listCommitHistory: (
    input: GitListCommitHistoryInput,
  ) => Effect.Effect<GitListCommitHistoryResult, GitCommandError>;

  /**
   * Read one commit's metadata and its patch (against the first parent for merges).
   */
  readonly readCommitDiff: (
    input: GitReadCommitDiffInput,
  ) => Effect.Effect<GitReadCommitDiffResult, GitCommandError>;

  /** Fetch a remote branch, fast-forward or create its local branch, then check it out. */
  readonly checkoutRemoteBranch: (
    input: GitCheckoutRemoteBranchInput,
  ) => Effect.Effect<
    GitCheckoutRemoteBranchResult,
    GitCommandError | GitCheckoutDirtyWorktreeError,
    Scope.Scope
  >;

  /** Detach HEAD at a commit. */
  readonly checkoutCommit: (
    input: GitCheckoutCommitInput,
  ) => Effect.Effect<void, GitCommandError | GitCheckoutDirtyWorktreeError>;

  /** Apply one commit onto the current HEAD as a new commit. */
  readonly cherryPickCommit: (
    input: GitCherryPickCommitInput,
  ) => Effect.Effect<GitCommitActionResult, GitCommandError>;

  /** Create a commit that undoes one commit on the current HEAD. */
  readonly revertCommit: (
    input: GitRevertCommitInput,
  ) => Effect.Effect<GitCommitActionResult, GitCommandError>;

  /** Create a lightweight or annotated tag pointing at a commit. */
  readonly createTag: (
    input: GitCreateTagInput,
  ) => Effect.Effect<GitCreateTagResult, GitCommandError>;

  /** Delete a local branch, optionally also deleting its remote counterpart. */
  readonly deleteBranchRef: (
    input: GitDeleteBranchRefInput,
  ) => Effect.Effect<GitDeleteRefResult, GitCommandError>;

  /** Delete a local tag, optionally also deleting it from the remote. */
  readonly deleteTagRef: (
    input: GitDeleteTagRefInput,
  ) => Effect.Effect<GitDeleteRefResult, GitCommandError>;

  /** Push a named local branch to a remote, optionally setting its upstream. */
  readonly pushBranch: (
    input: GitPushBranchInput,
  ) => Effect.Effect<GitBranchActionResult, GitCommandError>;

  /**
   * Pull a remote branch into the current branch, merging or rebasing. A conflict is
   * aborted before the error is surfaced, so the working tree is left clean.
   */
  readonly pullBranch: (input: GitPullBranchInput) => Effect.Effect<GitPullResult, GitCommandError>;

  /**
   * Merge a ref into the current branch. Requires a clean working tree; a conflict is
   * aborted before the error is surfaced.
   */
  readonly mergeBranch: (
    input: GitMergeBranchInput,
  ) => Effect.Effect<GitBranchActionResult, GitCommandError>;

  /**
   * Rebase the current branch onto a ref. Requires a clean working tree; a conflict is
   * aborted before the error is surfaced.
   */
  readonly rebaseBranch: (
    input: GitRebaseBranchInput,
  ) => Effect.Effect<GitBranchActionResult, GitCommandError>;

  /**
   * Pull current branch from upstream using fast-forward only.
   */
  readonly pullCurrentBranch: (cwd: string) => Effect.Effect<GitPullResult, GitCommandError>;

  /**
   * Create a worktree and branch from a base branch.
   */
  readonly createWorktree: (
    input: GitCreateWorktreeInput,
  ) => Effect.Effect<GitCreateWorktreeResult, GitCommandError>;

  /** Attach a non-versioned marker to a newly-created linked worktree's Git admin entry. */
  readonly recordWorktreeOwnership: (input: {
    readonly path: string;
    readonly branch: string | null;
    readonly token: string;
  }) => Effect.Effect<GitWorktreeOwnershipProof, GitCommandError>;

  /** Verify that a linked worktree is still the unchanged object carrying a marker. */
  readonly verifyWorktreeOwnership: (input: {
    readonly path: string;
    readonly proof: GitWorktreeOwnershipProof;
  }) => Effect.Effect<GitVerifyWorktreeOwnershipResult, GitCommandError>;

  /** Snapshot tracked changes and transferable local files before managed cleanup. */
  readonly snapshotWorktree: (
    input: GitSnapshotWorktreeInput,
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Create a detached worktree from a branch or ref. `onPhase` fires as each
   * setup phase (branch → worktree → copy-changes) begins, for progress UIs.
   */
  readonly createDetachedWorktree: (
    input: GitCreateDetachedWorktreeInput,
    options?: {
      readonly onPhase?: (phase: GitWorktreeSetupPhase) => Effect.Effect<void>;
    },
  ) => Effect.Effect<GitCreateDetachedWorktreeResult, GitCommandError>;

  /**
   * Best effort, macOS only: clone the source checkout's ignored dependency trees
   * (node_modules) into a new worktree with APFS clones when every tracked
   * lockfile matches. Never fails; `onCloneStart` runs only when a clone begins.
   */
  readonly seedWorktreeDependencies: (input: {
    readonly sourceCwd: string;
    readonly worktreePath: string;
    readonly onCloneStart?: Effect.Effect<void>;
  }) => Effect.Effect<WorktreeDependencySeedResult>;

  /**
   * Materialize a GitHub pull request head as a local branch without switching checkout.
   */
  readonly fetchPullRequestBranch: (
    input: GitFetchPullRequestBranchInput,
  ) => Effect.Effect<void, GitCommandError>;

  /** Fetch a GitHub pull request head without creating or occupying a local branch. */
  readonly fetchPullRequestCommit: (
    input: GitFetchPullRequestCommitInput,
  ) => Effect.Effect<string, GitCommandError>;

  /**
   * Ensure a named remote exists for the provided URL, returning the reused or created remote name.
   */
  readonly ensureRemote: (input: GitEnsureRemoteInput) => Effect.Effect<string, GitCommandError>;

  /**
   * Fetch a remote branch into a local branch without checkout.
   */
  readonly fetchRemoteBranch: (
    input: GitFetchRemoteBranchInput,
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Fetch the repository's primary remote with pruning and tags, returning its name.
   */
  readonly fetchPrimaryRemote: (cwd: string) => Effect.Effect<{ remote: string }, GitCommandError>;

  /**
   * Set the upstream tracking branch for a local branch.
   */
  readonly setBranchUpstream: (
    input: GitSetBranchUpstreamInput,
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Remove an existing worktree.
   */
  readonly removeWorktree: (input: GitRemoveWorktreeInput) => Effect.Effect<void, GitCommandError>;

  /**
   * Delete an existing local branch.
   */
  readonly deleteBranch: (input: GitDeleteBranchInput) => Effect.Effect<void, GitCommandError>;

  /** Atomically delete a local branch only when it still points at the expected object id. */
  readonly deleteBranchIfUnchanged: (input: {
    readonly cwd: string;
    readonly branch: string;
    readonly expectedHead: string;
  }) => Effect.Effect<void, GitCommandError>;

  /**
   * Rename an existing local branch.
   */
  readonly renameBranch: (
    input: GitRenameBranchInput,
  ) => Effect.Effect<GitRenameBranchResult, GitCommandError>;

  /**
   * Create a local branch.
   */
  readonly createBranch: (input: GitCreateBranchInput) => Effect.Effect<void, GitCommandError>;

  /**
   * Publish a local branch and set upstream tracking.
   */
  readonly publishBranch: (input: GitPublishBranchInput) => Effect.Effect<void, GitCommandError>;

  /**
   * Checkout an existing branch and refresh its upstream metadata in background.
   */
  readonly checkoutBranch: (
    input: GitCheckoutInput,
  ) => Effect.Effect<void, GitCommandError | GitCheckoutDirtyWorktreeError, Scope.Scope>;

  /**
   * Stash local changes, checkout a branch, and re-apply the stash.
   */
  readonly stashAndCheckout: (
    input: GitStashAndCheckoutInput,
  ) => Effect.Effect<void, GitCommandError | GitCheckoutDirtyWorktreeError, Scope.Scope>;

  /** Drop the stash entry the caller inspected. */
  readonly stashDrop: (input: GitStashDropInput) => Effect.Effect<void, GitCommandError>;

  /**
   * Read metadata for the latest stash entry.
   */
  readonly stashInfo: (
    input: GitStashInfoInput,
  ) => Effect.Effect<GitStashInfoResult, GitCommandError>;

  /**
   * Create a stash from the working-tree rows: only the index (`staged`), only the
   * working tree while staged changes stay in place (`unstaged`), or the whole tree
   * when `includeUnstaged` is set on a staged stash.
   */
  readonly stashCreate: (
    input: GitStashCreateInput,
  ) => Effect.Effect<GitStashCreateResult, GitCommandError>;

  /** Every stash entry, newest first, for the Git Graph stash rows. */
  readonly stashList: (
    input: GitStashListInput,
  ) => Effect.Effect<GitStashListResult, GitCommandError>;

  /**
   * Apply a stash entry to the working tree, or pop it (apply then drop on success).
   * A conflicted apply resolves as `conflicted` with the entry kept.
   */
  readonly stashApply: (
    input: GitStashApplyInput,
  ) => Effect.Effect<GitStashApplyResult, GitCommandError>;

  /**
   * Remove the repository index lock file after Git reports a stale lock.
   */
  readonly removeIndexLock: (
    input: GitRemoveIndexLockInput,
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Initialize a repository in the provided directory.
   */
  readonly initRepo: (input: GitInitInput) => Effect.Effect<void, GitCommandError>;

  /**
   * List local branch names (short format).
   */
  readonly listLocalBranchNames: (cwd: string) => Effect.Effect<string[], GitCommandError>;

  /**
   * Stage the provided paths into the index (`git add`).
   */
  readonly stageFiles: (
    cwd: string,
    paths: readonly string[],
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Unstage the provided paths from the index, handling the pre-initial-commit case.
   */
  readonly unstageFiles: (
    cwd: string,
    paths: readonly string[],
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Discard every working-tree and index change for the provided paths.
   */
  readonly discardFiles: (
    cwd: string,
    paths: readonly string[],
  ) => Effect.Effect<void, GitCommandError>;
}

/**
 * GitCore - Service tag for low-level Git repository operations.
 */
export class GitCore extends ServiceMap.Service<GitCore, GitCoreShape>()(
  "synara/git/Services/GitCore",
) {}
