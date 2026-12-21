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

export type WorktreeDependencySeedResult =
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "cloned"; readonly cloned: number; readonly failed: number };

export interface ExecuteGitInput {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowNonZeroExit?: boolean;
  readonly timeoutMs?: number | null;
  readonly maxOutputBytes?: number;
  readonly outputMode?: "error" | "truncate";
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

export interface GitCoreShape {
  readonly withMutation: <A, E, R>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | GitCommandError, R>;
  readonly execute: (input: ExecuteGitInput) => Effect.Effect<ExecuteGitResult, GitCommandError>;

  readonly status: (input: GitStatusInput) => Effect.Effect<GitStatusResult, GitCommandError>;

  readonly statusDetails: (
    cwd: string,
    options?: { readonly includeRemoteMetadata?: boolean },
  ) => Effect.Effect<GitStatusDetails, GitCommandError>;

  readonly readActionStatus: (cwd: string) => Effect.Effect<GitActionStatus, GitCommandError>;

  readonly readBranchContext: (cwd: string) => Effect.Effect<GitBranchContext, GitCommandError>;

  readonly readWorkingTreePatch: (
    cwd: string,
    filePath?: string,
  ) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

  readonly readUnstagedPatch: (cwd: string) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

  readonly readStagedPatch: (cwd: string) => Effect.Effect<GitWorkingTreePatch, GitCommandError>;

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

  readonly readDiffStats: (
    cwd: string,
    scope: GitDiffScope,
    ref?: string,
  ) => Effect.Effect<GitWorkingTreeDiffStatsResult, GitCommandError>;

  readonly prepareCommitContext: (
    cwd: string,
    filePaths?: readonly string[],
  ) => Effect.Effect<GitPreparedCommitContext | null, GitCommandError>;

  readonly commit: (
    cwd: string,
    subject: string,
    body: string,
    options?: GitCommitOptions,
  ) => Effect.Effect<{ commitSha: string }, GitCommandError>;

  readonly pushCurrentBranch: (
    cwd: string,
    fallbackBranch: string | null,
  ) => Effect.Effect<GitPushResult, GitCommandError>;

  readonly readRangeContext: (
    cwd: string,
    baseBranch: string,
  ) => Effect.Effect<GitRangeContext, GitCommandError>;

  readonly readConfigValue: (
    cwd: string,
    key: string,
  ) => Effect.Effect<string | null, GitCommandError>;

  readonly listBranches: (
    input: GitListBranchesInput,
  ) => Effect.Effect<GitListBranchesResult, GitCommandError>;

  // listBranches answers ancestry only; refinement re-proves the expensive states and changes badges, never selection.
  readonly refineBranchMergeStates: (
    input: GitRefineBranchMergeStatesInput,
  ) => Effect.Effect<GitRefineBranchMergeStatesResult, GitCommandError>;

  readonly listRecentCommits: (
    input: GitListRecentCommitsInput,
  ) => Effect.Effect<GitListRecentCommitsResult, GitCommandError>;

  readonly listCommitHistory: (
    input: GitListCommitHistoryInput,
  ) => Effect.Effect<GitListCommitHistoryResult, GitCommandError>;

  readonly readCommitDiff: (
    input: GitReadCommitDiffInput,
  ) => Effect.Effect<GitReadCommitDiffResult, GitCommandError>;

  readonly checkoutRemoteBranch: (
    input: GitCheckoutRemoteBranchInput,
  ) => Effect.Effect<
    GitCheckoutRemoteBranchResult,
    GitCommandError | GitCheckoutDirtyWorktreeError,
    Scope.Scope
  >;

  readonly checkoutCommit: (
    input: GitCheckoutCommitInput,
  ) => Effect.Effect<void, GitCommandError | GitCheckoutDirtyWorktreeError>;

  readonly cherryPickCommit: (
    input: GitCherryPickCommitInput,
  ) => Effect.Effect<GitCommitActionResult, GitCommandError>;

  readonly revertCommit: (
    input: GitRevertCommitInput,
  ) => Effect.Effect<GitCommitActionResult, GitCommandError>;

  readonly createTag: (
    input: GitCreateTagInput,
  ) => Effect.Effect<GitCreateTagResult, GitCommandError>;

  readonly deleteBranchRef: (
    input: GitDeleteBranchRefInput,
  ) => Effect.Effect<GitDeleteRefResult, GitCommandError>;

  readonly deleteTagRef: (
    input: GitDeleteTagRefInput,
  ) => Effect.Effect<GitDeleteRefResult, GitCommandError>;

  readonly pushBranch: (
    input: GitPushBranchInput,
  ) => Effect.Effect<GitBranchActionResult, GitCommandError>;

  readonly pullBranch: (input: GitPullBranchInput) => Effect.Effect<GitPullResult, GitCommandError>;

  readonly mergeBranch: (
    input: GitMergeBranchInput,
  ) => Effect.Effect<GitBranchActionResult, GitCommandError>;

  readonly rebaseBranch: (
    input: GitRebaseBranchInput,
  ) => Effect.Effect<GitBranchActionResult, GitCommandError>;

  readonly pullCurrentBranch: (cwd: string) => Effect.Effect<GitPullResult, GitCommandError>;

  readonly createWorktree: (
    input: GitCreateWorktreeInput,
  ) => Effect.Effect<GitCreateWorktreeResult, GitCommandError>;

  readonly recordWorktreeOwnership: (input: {
    readonly path: string;
    readonly branch: string | null;
    readonly token: string;
  }) => Effect.Effect<GitWorktreeOwnershipProof, GitCommandError>;

  readonly verifyWorktreeOwnership: (input: {
    readonly path: string;
    readonly proof: GitWorktreeOwnershipProof;
  }) => Effect.Effect<GitVerifyWorktreeOwnershipResult, GitCommandError>;

  readonly snapshotWorktree: (
    input: GitSnapshotWorktreeInput,
  ) => Effect.Effect<void, GitCommandError>;

  readonly createDetachedWorktree: (
    input: GitCreateDetachedWorktreeInput,
    options?: {
      readonly onPhase?: (phase: GitWorktreeSetupPhase) => Effect.Effect<void>;
    },
  ) => Effect.Effect<GitCreateDetachedWorktreeResult, GitCommandError>;

  /**
   * Best effort: fetch the remote branch a new worktree's base follows. Short deadline,
   * never fails; offline or unauthenticated repositories keep their cached remote refs.
   */
  readonly refreshWorktreeBase: (input: {
    readonly cwd: string;
    readonly ref: string;
  }) => Effect.Effect<void>;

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

  readonly fetchPullRequestBranch: (
    input: GitFetchPullRequestBranchInput,
  ) => Effect.Effect<void, GitCommandError>;

  readonly fetchPullRequestCommit: (
    input: GitFetchPullRequestCommitInput,
  ) => Effect.Effect<string, GitCommandError>;

  readonly ensureRemote: (input: GitEnsureRemoteInput) => Effect.Effect<string, GitCommandError>;

  readonly fetchRemoteBranch: (
    input: GitFetchRemoteBranchInput,
  ) => Effect.Effect<void, GitCommandError>;

  readonly fetchPrimaryRemote: (cwd: string) => Effect.Effect<{ remote: string }, GitCommandError>;

  readonly setBranchUpstream: (
    input: GitSetBranchUpstreamInput,
  ) => Effect.Effect<void, GitCommandError>;

  readonly removeWorktree: (
    input: GitRemoveWorktreeInput & { readonly timeoutMs?: number },
  ) => Effect.Effect<void, GitCommandError>;

  readonly deleteBranch: (input: GitDeleteBranchInput) => Effect.Effect<void, GitCommandError>;

  readonly deleteBranchIfUnchanged: (input: {
    readonly cwd: string;
    readonly branch: string;
    readonly expectedHead: string;
  }) => Effect.Effect<void, GitCommandError>;

  readonly renameBranch: (
    input: GitRenameBranchInput,
  ) => Effect.Effect<GitRenameBranchResult, GitCommandError>;

  readonly createBranch: (input: GitCreateBranchInput) => Effect.Effect<void, GitCommandError>;

  readonly publishBranch: (input: GitPublishBranchInput) => Effect.Effect<void, GitCommandError>;

  readonly checkoutBranch: (
    input: GitCheckoutInput,
  ) => Effect.Effect<void, GitCommandError | GitCheckoutDirtyWorktreeError, Scope.Scope>;

  readonly stashAndCheckout: (
    input: GitStashAndCheckoutInput,
  ) => Effect.Effect<void, GitCommandError | GitCheckoutDirtyWorktreeError, Scope.Scope>;

  readonly stashDrop: (input: GitStashDropInput) => Effect.Effect<void, GitCommandError>;

  readonly stashInfo: (
    input: GitStashInfoInput,
  ) => Effect.Effect<GitStashInfoResult, GitCommandError>;

  readonly stashCreate: (
    input: GitStashCreateInput,
  ) => Effect.Effect<GitStashCreateResult, GitCommandError>;

  readonly stashList: (
    input: GitStashListInput,
  ) => Effect.Effect<GitStashListResult, GitCommandError>;

  readonly stashApply: (
    input: GitStashApplyInput,
  ) => Effect.Effect<GitStashApplyResult, GitCommandError>;

  readonly removeIndexLock: (
    input: GitRemoveIndexLockInput,
  ) => Effect.Effect<void, GitCommandError>;

  readonly initRepo: (input: GitInitInput) => Effect.Effect<void, GitCommandError>;

  readonly listLocalBranchNames: (cwd: string) => Effect.Effect<string[], GitCommandError>;

  readonly stageFiles: (
    cwd: string,
    paths: readonly string[],
  ) => Effect.Effect<void, GitCommandError>;

  readonly unstageFiles: (
    cwd: string,
    paths: readonly string[],
  ) => Effect.Effect<void, GitCommandError>;

  readonly discardFiles: (
    cwd: string,
    paths: readonly string[],
  ) => Effect.Effect<void, GitCommandError>;
}

export class GitCore extends ServiceMap.Service<GitCore, GitCoreShape>()(
  "synara/git/Services/GitCore",
) {}
