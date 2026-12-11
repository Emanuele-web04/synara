// FILE: gitOpsDeps.ts
// Purpose: What a Git history/ref action may use from the core layer: command execution,
//          revision resolution and the shared failure builders.
// Layer: Server Git layer
//
// Injected once by GitCore.ts so the action modules stay free of a runtime dependency on
// GitCore.ts and can be tested with a scripted executor.

import type { Effect } from "effect";

import type { GitCommandError } from "../Errors.ts";
import type { ExecuteGitResult, GitCoreShape } from "../Services/GitCore.ts";
import type { ExecuteGitOptions } from "./GitCore.ts";

export interface GitHistoryOpsDeps {
  executeGit: (
    operation: string,
    cwd: string,
    args: readonly string[],
    options?: ExecuteGitOptions,
  ) => Effect.Effect<ExecuteGitResult, GitCommandError>;
  resolveCommitObjectId: (
    cwd: string,
    rev: string,
    operation: string,
  ) => Effect.Effect<string, GitCommandError>;
  commitActionFailure: (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    stderr: string,
    fallback: string,
  ) => GitCommandError;
  /** True when a merge or rebase is already open, so a failed pull must not abort it. */
  readInProgressOperation: (cwd: string) => Effect.Effect<boolean>;
  assertUsableRefName: (
    cwd: string,
    kind: "branch" | "tag",
    name: string,
  ) => Effect.Effect<void, GitCommandError>;
  checkoutBranch: GitCoreShape["checkoutBranch"];
  deleteBranch: GitCoreShape["deleteBranch"];
  /** Precondition read for the dirty-working-tree guard and the current branch name. */
  readActionStatus: GitCoreShape["readActionStatus"];
  resolvePushRemoteName: (
    cwd: string,
    branch: string,
  ) => Effect.Effect<string | null, GitCommandError>;
  createGitCommandError: (
    operation: string,
    cwd: string,
    args: readonly string[],
    detail: string,
    cause?: unknown,
  ) => GitCommandError;
  parseDirtyWorktreeFiles: (stderr: string) => string[] | null;
  /** True when a failure means the checkout itself is gone. */
  isMissingGitCwdError: (error: GitCommandError) => boolean;
  /** Timeout/output options shared by every ref mutation. */
  mutationOptions: ExecuteGitOptions;
}
