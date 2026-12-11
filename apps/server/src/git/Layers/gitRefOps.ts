// FILE: gitRefOps.ts
// Purpose: Branch and tag actions: create a tag, delete a local ref and its remote copy,
//          push a branch, and the refusal messages that name what blocks a delete.
// Layer: Server Git layer
//
// Built once by makeGitHistoryOps; every helper it needs is injected through
// GitHistoryOpsDeps, so this module has no runtime dependency on GitCore.ts.

import { Effect, Result } from "effect";
import {
  type GitBranchActionResult,
  type GitCreateTagResult,
  type GitDeleteRefResult,
} from "@synara/contracts";
import { GitCommandError } from "../Errors.ts";
import type { GitCoreShape } from "../Services/GitCore.ts";
import type { GitHistoryOpsDeps } from "./gitOpsDeps.ts";

const UNMERGED_BRANCH_REFUSAL_PATTERN = /not fully merged/i;

/** True when `git branch -d` refused because the branch is not merged into HEAD. */
export function isUnmergedBranchRefusal(error: GitCommandError): boolean {
  return UNMERGED_BRANCH_REFUSAL_PATTERN.test(`${error.detail}\n${error.message}`);
}

/**
 * `git branch -d` refuses a branch that a linked worktree has checked out, e.g.
 * `error: cannot delete branch 'x' used by worktree at '/path/to/wt'`. Capture the
 * path so the caller can name the worktree instead of echoing the whole command.
 */
const BRANCH_IN_WORKTREE_REFUSAL_PATTERN =
  /cannot delete branch '[^']+' used by worktree at '([^']+)'/i;

/** The worktree path holding the branch, when git refused for that reason. */
export function branchWorktreeRefusalPath(error: GitCommandError): string | null {
  const match = BRANCH_IN_WORKTREE_REFUSAL_PATTERN.exec(`${error.detail}\n${error.message}`);
  return match?.[1] ?? null;
}

/**
 * A refusal git reports on purpose (unmerged work, branch held by a worktree) is not a
 * failed command to dump: the user asked for something git will not do, and the answer is
 * one sentence naming what blocks it. The command, cwd and stderr stay on the error's
 * fields for diagnostics; only the user-facing message is replaced.
 */
function branchDeletionRefusalMessage(error: GitCommandError, branch: string): string | null {
  const worktreePath = branchWorktreeRefusalPath(error);
  if (worktreePath !== null) {
    return `Branch "${branch}" is checked out in the worktree ${worktreePath}, so it cannot be deleted there. Remove that worktree first.`;
  }
  return null;
}

/** Widens a plain boolean into the branch-deletion outcome shape both paths share. */
function branchDeletionOutcome(requiresForce: boolean): { requiresForce: boolean } {
  return { requiresForce };
}

export function makeGitRefOps(deps: GitHistoryOpsDeps) {
  const {
    executeGit,
    resolveCommitObjectId,
    commitActionFailure,
    assertUsableRefName,
    deleteBranch,
    resolvePushRemoteName,
    createGitCommandError,
    mutationOptions,
  } = deps;

  const createTag: GitCoreShape["createTag"] = (input) =>
    Effect.gen(function* () {
      const name = input.name.trim();
      yield* assertUsableRefName(input.cwd, "tag", name);
      const resolvedSha = yield* resolveCommitObjectId(input.cwd, input.sha, "GitCore.createTag");
      const message = input.message?.trim();
      const args = [
        "tag",
        ...(message && message.length > 0 ? ["-a", "-m", message] : []),
        "--",
        name,
        resolvedSha,
      ];
      const result = yield* executeGit("GitCore.createTag", input.cwd, args, {
        timeoutMs: 15_000,
        allowNonZeroExit: true,
        fallbackErrorMessage: "git tag failed",
      });
      if (result.code !== 0) {
        return yield* commitActionFailure(
          "GitCore.createTag",
          input.cwd,
          args,
          result.stderr,
          "git tag failed",
        );
      }
      return { ok: true } satisfies GitCreateTagResult;
    });

  const noRemoteForDeletionError = (operation: string, cwd: string, args: ReadonlyArray<string>) =>
    createGitCommandError(
      operation,
      cwd,
      args,
      "Cannot delete the remote ref because no git remote is configured for this repository.",
    );

  /**
   * Deletes the local ref first on purpose: that is the step git itself guards
   * (an unmerged branch refuses without `force`), so a refusal leaves both sides
   * untouched. When the remote push then fails, the error names the half-done
   * state instead of leaving the user to guess.
   */
  const partialRemoteDeletionError = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    stderr: string,
    localRef: string,
  ) =>
    createGitCommandError(
      operation,
      cwd,
      args,
      `${stderr.trim() || "git push failed"} The local ${localRef} was already deleted; its remote copy remains.`,
    );

  /** True when the branch's tree is identical to HEAD's, so deleting it drops no content. */
  const branchContentMatchesHead = (cwd: string, branch: string) =>
    executeGit(
      "GitCore.deleteBranchRef.contentCheck",
      cwd,
      ["diff", "--quiet", branch, "HEAD", "--"],
      { timeoutMs: 10_000, allowNonZeroExit: true },
    ).pipe(Effect.map((result) => result.code === 0));

  /**
   * Deletes a local branch, stopping for confirmation before dropping unmerged work.
   *
   * `git branch -d` refuses a branch that is not merged into HEAD. When the branch's
   * tree already matches HEAD (a branch created at a snapshot commit) the refusal is
   * pure bookkeeping and the delete finishes by force. Otherwise a plain delete stops
   * and reports `requiresForce`, so the caller can warn the user and retry with
   * `force: true` instead of dropping commits silently.
   */
  const deleteBranchLocally = (
    cwd: string,
    branch: string,
    force: boolean | undefined,
  ): Effect.Effect<{ requiresForce: boolean }, GitCommandError> => {
    if (force === true) {
      return deleteBranch({ cwd, branch, force: true }).pipe(
        Effect.as(branchDeletionOutcome(false)),
      );
    }
    return Effect.result(deleteBranch({ cwd, branch, force })).pipe(
      Effect.flatMap((attempt) => {
        if (Result.isSuccess(attempt)) return Effect.succeed(branchDeletionOutcome(false));
        if (!isUnmergedBranchRefusal(attempt.failure)) {
          const refusal = branchDeletionRefusalMessage(attempt.failure, branch);
          return refusal === null
            ? Effect.fail(attempt.failure)
            : Effect.fail(
                new GitCommandError({
                  operation: attempt.failure.operation,
                  command: attempt.failure.command,
                  cwd: attempt.failure.cwd,
                  detail: attempt.failure.detail,
                  userMessage: refusal,
                  cause: attempt.failure,
                }),
              );
        }
        return branchContentMatchesHead(cwd, branch).pipe(
          Effect.flatMap((matchesHead) =>
            matchesHead
              ? deleteBranch({ cwd, branch, force: true }).pipe(
                  Effect.as(branchDeletionOutcome(false)),
                )
              : Effect.succeed(branchDeletionOutcome(true)),
          ),
        );
      }),
    );
  };

  const deleteBranchRef: GitCoreShape["deleteBranchRef"] = (input) =>
    Effect.gen(function* () {
      yield* assertUsableRefName(input.cwd, "branch", input.branch);
      const local = yield* deleteBranchLocally(input.cwd, input.branch, input.force);
      if (local.requiresForce) {
        // Nothing was deleted: the branch has commits that are not merged into HEAD,
        // so the caller must confirm and retry with `force: true`.
        return { remoteName: null, requiresForce: true } satisfies GitDeleteRefResult;
      }
      if (input.deleteRemote !== true) {
        return { remoteName: null, requiresForce: false } satisfies GitDeleteRefResult;
      }

      const remoteName = yield* resolvePushRemoteName(input.cwd, input.branch);
      if (remoteName === null || remoteName.length === 0) {
        return yield* noRemoteForDeletionError("GitCore.deleteBranchRef.remote", input.cwd, [
          "push",
          "--delete",
          "--",
          input.branch,
        ]);
      }
      const args = ["push", remoteName, "--delete", "--", input.branch];
      const result = yield* executeGit("GitCore.deleteBranchRef.remote", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
      });
      if (result.code !== 0) {
        return yield* partialRemoteDeletionError(
          "GitCore.deleteBranchRef.remote",
          input.cwd,
          args,
          result.stderr,
          `branch "${input.branch}"`,
        );
      }
      return { remoteName, requiresForce: false } satisfies GitDeleteRefResult;
    });

  const deleteTagRef: GitCoreShape["deleteTagRef"] = (input) =>
    Effect.gen(function* () {
      const name = input.name.trim();
      yield* assertUsableRefName(input.cwd, "tag", name);
      yield* executeGit("GitCore.deleteTagRef", input.cwd, ["tag", "-d", "--", name], {
        timeoutMs: 15_000,
        fallbackErrorMessage: "git tag delete failed",
      });

      if (input.deleteRemote !== true) {
        return { remoteName: null } satisfies GitDeleteRefResult;
      }

      const remoteName = yield* resolvePushRemoteName(input.cwd, name);
      if (remoteName === null || remoteName.length === 0) {
        return yield* noRemoteForDeletionError("GitCore.deleteTagRef.remote", input.cwd, [
          "push",
          "--",
          `:refs/tags/${name}`,
        ]);
      }
      const args = ["push", remoteName, "--", `:refs/tags/${name}`];
      const result = yield* executeGit("GitCore.deleteTagRef.remote", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
      });
      if (result.code !== 0) {
        return yield* partialRemoteDeletionError(
          "GitCore.deleteTagRef.remote",
          input.cwd,
          args,
          result.stderr,
          `tag "${name}"`,
        );
      }
      return { remoteName } satisfies GitDeleteRefResult;
    });

  const pushBranch: GitCoreShape["pushBranch"] = (input) =>
    Effect.gen(function* () {
      const args = [
        "push",
        ...(input.setUpstream === true ? ["--set-upstream"] : []),
        ...(input.forceWithLease === true ? ["--force-with-lease"] : []),
        input.remote,
        input.branch,
      ];
      const result = yield* executeGit("GitCore.pushBranch", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
      });
      if (result.code !== 0) {
        return yield* commitActionFailure(
          "GitCore.pushBranch",
          input.cwd,
          args,
          result.stderr,
          "git push failed",
        );
      }
      return { ok: true } satisfies GitBranchActionResult;
    });

  return {
    createTag,
    deleteBranchRef,
    deleteTagRef,
    pushBranch,
  };
}
