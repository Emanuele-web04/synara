// FILE: gitMergeOps.ts
// Purpose: Pull, merge and rebase on the checked-out branch, including the dirty-tree
//          guard and the abort that leaves the repository clean after a failure.
// Layer: Server Git layer
//
// Built once by makeGitHistoryOps; every helper it needs is injected through
// GitHistoryOpsDeps, so this module has no runtime dependency on GitCore.ts.

import { Effect } from "effect";
import { type GitBranchActionResult, type GitPullResult } from "@synara/contracts";
import { GitCommandError } from "../Errors.ts";
import type { GitCoreShape } from "../Services/GitCore.ts";
import type { GitHistoryOpsDeps } from "./gitOpsDeps.ts";

export function makeGitMergeOps(deps: GitHistoryOpsDeps) {
  const {
    executeGit,
    commitActionFailure,
    readInProgressOperation,
    readActionStatus,
    createGitCommandError,
    mutationOptions,
  } = deps;

  /** Reads HEAD's object id; empty when the branch is unborn. */
  const readHeadObjectId = (operation: string, cwd: string) =>
    executeGit(operation, cwd, ["rev-parse", "HEAD"], {
      timeoutMs: 5_000,
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => result.stdout.trim()));

  /**
   * The checked-out branch name, or empty on a detached HEAD. Pull reads the branch this
   * way instead of `readActionStatus`, whose upstream refresh would fetch at the same time
   * as the pull's own fetch and race on the remote-tracking ref lock.
   */
  const readCurrentBranchName = (operation: string, cwd: string) =>
    executeGit(operation, cwd, ["symbolic-ref", "--short", "-q", "HEAD"], {
      timeoutMs: 5_000,
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => (result.code === 0 ? result.stdout.trim() : "")));

  /**
   * Clears an in-progress merge/rebase after a failed action so the working tree is
   * left clean. The abort is best-effort: when the failure never created that state
   * (a rejected push-style refusal, a dirty-tree rejection) the command errors and is
   * ignored, and the original failure is what the caller reports.
   */
  const abortGitOperation = (operation: string, cwd: string, args: ReadonlyArray<string>) =>
    executeGit(operation, cwd, args, { ...mutationOptions, allowNonZeroExit: true }).pipe(
      Effect.catch(() => Effect.void),
      Effect.asVoid,
    );

  /** Merge and rebase must not run over uncommitted work; git would refuse or straddle it. */
  const assertCleanWorkingTree = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
  ): Effect.Effect<void, GitCommandError> =>
    Effect.gen(function* () {
      const status = yield* readActionStatus(cwd);
      if (status.hasWorkingTreeChanges) {
        return yield* createGitCommandError(
          operation,
          cwd,
          args,
          "Commit or stash your changes before merging or rebasing.",
        );
      }
    });

  const pullBranch: GitCoreShape["pullBranch"] = (input) =>
    Effect.gen(function* () {
      const branch = yield* readCurrentBranchName("GitCore.pullBranch.branch", input.cwd);
      if (!branch) {
        return yield* createGitCommandError(
          "GitCore.pullBranch",
          input.cwd,
          ["pull"],
          "Cannot pull from detached HEAD.",
        );
      }
      const rebase = input.rebase === true;
      const args = ["pull", ...(rebase ? ["--rebase"] : []), input.remote, input.branch];
      const beforeSha = yield* readHeadObjectId("GitCore.pullBranch.beforeSha", input.cwd);
      // A merge or rebase the reader is in the middle of must survive a pull that git
      // refuses because of it. Read the state first; the abort below is only safe on
      // state this command created.
      const operationInProgress = yield* readInProgressOperation(input.cwd);
      const result = yield* executeGit("GitCore.pullBranch", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
      });
      if (result.code !== 0) {
        if (!operationInProgress) {
          yield* abortGitOperation(
            "GitCore.pullBranch.abort",
            input.cwd,
            rebase ? ["rebase", "--abort"] : ["merge", "--abort"],
          );
        }
        return yield* commitActionFailure(
          "GitCore.pullBranch",
          input.cwd,
          args,
          result.stderr,
          "git pull failed",
        );
      }
      const afterSha = yield* readHeadObjectId("GitCore.pullBranch.afterSha", input.cwd);
      return {
        status: beforeSha.length > 0 && beforeSha === afterSha ? "skipped_up_to_date" : "pulled",
        branch,
        upstreamBranch: `${input.remote}/${input.branch}`,
      } satisfies GitPullResult;
    });

  const mergeBranch: GitCoreShape["mergeBranch"] = (input) =>
    Effect.gen(function* () {
      // `--squash` cannot combine with `--no-ff` or `--no-commit`; the caller disables
      // those while squash is set, and this never emits an invalid combination.
      const squash = input.squash === true;
      const args = [
        "merge",
        ...(squash ? ["--squash"] : []),
        ...(!squash && input.noFastForward === true ? ["--no-ff"] : []),
        ...(!squash && input.noCommit === true ? ["--no-commit"] : []),
        input.ref,
      ];
      yield* assertCleanWorkingTree("GitCore.mergeBranch.dirtyCheck", input.cwd, args);
      const result = yield* executeGit("GitCore.mergeBranch", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
      });
      if (result.code !== 0) {
        // `--squash` never writes MERGE_HEAD, so `merge --abort` refuses and the conflicts
        // would stay in the tree. The tree was clean before this command, so resetting to
        // HEAD discards exactly this merge's work.
        yield* abortGitOperation(
          "GitCore.mergeBranch.abort",
          input.cwd,
          squash ? ["reset", "--merge", "HEAD"] : ["merge", "--abort"],
        );
        return yield* commitActionFailure(
          "GitCore.mergeBranch",
          input.cwd,
          args,
          result.stderr,
          "git merge failed",
        );
      }
      return { ok: true } satisfies GitBranchActionResult;
    });

  const rebaseBranch: GitCoreShape["rebaseBranch"] = (input) =>
    Effect.gen(function* () {
      const autosquash = input.autosquash === true;
      // A GUI has no terminal editor, so autosquash runs `rebase -i` with a no-op
      // sequence editor: autosquash rewrites the todo list, the editor accepts it,
      // and GIT_EDITOR covers the combined message of a `squash!` commit.
      const args = autosquash
        ? ["rebase", "--interactive", "--autosquash", input.ref]
        : ["rebase", input.ref];
      yield* assertCleanWorkingTree("GitCore.rebaseBranch.dirtyCheck", input.cwd, args);
      const result = yield* executeGit("GitCore.rebaseBranch", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
        ...(autosquash ? { env: { GIT_SEQUENCE_EDITOR: "true", GIT_EDITOR: "true" } } : {}),
      });
      if (result.code !== 0) {
        yield* abortGitOperation("GitCore.rebaseBranch.abort", input.cwd, ["rebase", "--abort"]);
        return yield* commitActionFailure(
          "GitCore.rebaseBranch",
          input.cwd,
          args,
          result.stderr,
          "git rebase failed",
        );
      }
      return { ok: true } satisfies GitBranchActionResult;
    });

  /**
   * Whether the index and the working tree hold changes the stash rows can act on, and
   * whether any file has staged and unstaged edits at once. That last case is the one
   * `git stash push --staged` cannot split: it saves the stash, then fails to restore the
   * worktree, so the caller rejects it before git runs.
   */

  return {
    pullBranch,
    mergeBranch,
    rebaseBranch,
  };
}
