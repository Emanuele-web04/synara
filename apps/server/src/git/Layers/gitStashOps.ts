// FILE: gitStashOps.ts
// Purpose: Stash creation, listing and apply/pop, with the conflict and rollback cases
//          the stash rows need.
// Layer: Server Git layer
//
// Built once by makeGitHistoryOps; every helper it needs is injected through
// GitHistoryOpsDeps, so this module has no runtime dependency on GitCore.ts.

import { Effect } from "effect";
import {
  type GitStashApplyResult,
  type GitStashCreateResult,
  type GitStashListResult,
} from "@synara/contracts";
import type { GitCoreShape } from "../Services/GitCore.ts";
import type { GitHistoryOpsDeps } from "./gitOpsDeps.ts";

export function makeGitStashOps(deps: GitHistoryOpsDeps) {
  const { executeGit, commitActionFailure, createGitCommandError, mutationOptions } = deps;

  // Lines Git prints when `stash apply`/`pop` leaves merge conflicts behind. Git reports
  // a conflicted apply on stdout ("Auto-merging ...", "CONFLICT ..."), so both streams
  // are searched.
  const CONFLICT_MARKERS = ["CONFLICT (", "Merge conflict in", "Automatic merge failed"];

  const readStashPresence = (operation: string, cwd: string) =>
    Effect.gen(function* () {
      const staged = yield* executeGit(operation, cwd, ["diff", "--cached", "--quiet"], {
        timeoutMs: 10_000,
        allowNonZeroExit: true,
      });
      const unstaged = yield* executeGit(operation, cwd, ["diff", "--quiet"], {
        timeoutMs: 10_000,
        allowNonZeroExit: true,
      });
      const untracked = yield* executeGit(
        operation,
        cwd,
        ["ls-files", "--others", "--exclude-standard"],
        { timeoutMs: 10_000, allowNonZeroExit: true },
      );
      const status = yield* executeGit(
        operation,
        cwd,
        ["status", "--porcelain=v1", "--untracked-files=no"],
        { timeoutMs: 10_000, allowNonZeroExit: true },
      );
      // A porcelain row is XY where X is the index and Y the worktree; both set on one
      // path means a staged and an unstaged edit share a file.
      const hasMixedChanges = status.stdout
        .split("\n")
        .some((line) => line.length > 1 && line[0] !== " " && line[1] !== " ");
      // `git diff --quiet` exits 1 exactly when there is something to stash.
      return {
        hasStaged: staged.code === 1,
        hasUnstaged:
          unstaged.code === 1 || (untracked.code === 0 && untracked.stdout.trim().length > 0),
        hasMixedChanges,
      };
    });

  /** Object id of the newest stash entry, or empty when there is none. */
  const readStashObjectId = (operation: string, cwd: string) =>
    executeGit(operation, cwd, ["rev-parse", "--verify", "--quiet", "refs/stash"], {
      timeoutMs: 5_000,
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => (result.code === 0 ? result.stdout.trim() : "")));

  const stashCreate: GitCoreShape["stashCreate"] = (input) =>
    Effect.gen(function* () {
      const stagedOnly = input.scope === "staged" && input.includeUnstaged !== true;
      const unstagedKeepsIndex = input.scope === "unstaged" && input.includeStaged !== true;
      const args =
        input.scope === "unstaged"
          ? // Without "include staged", keep the index where it is: the unstaged changes
            // leave the working tree and the staged ones stay visible, which is what the
            // row promises. With it, the whole tree is stashed.
            unstagedKeepsIndex
            ? ["stash", "push", "--keep-index", "--include-untracked", "-m", input.message]
            : ["stash", "push", "--include-untracked", "-m", input.message]
          : stagedOnly
            ? ["stash", "push", "--staged", "-m", input.message]
            : ["stash", "push", "--include-untracked", "-m", input.message];

      const presence = yield* readStashPresence("GitCore.stashCreate.presence", input.cwd);
      if (stagedOnly && !presence.hasStaged) {
        return yield* createGitCommandError(
          "GitCore.stashCreate",
          input.cwd,
          args,
          "There are no staged changes to stash.",
        );
      }
      if (stagedOnly && presence.hasMixedChanges) {
        return yield* createGitCommandError(
          "GitCore.stashCreate",
          input.cwd,
          args,
          "Git cannot stash only the staged changes while a file also has unstaged edits. Include unstaged changes, or stash the unstaged changes first.",
        );
      }
      if (unstagedKeepsIndex && !presence.hasUnstaged) {
        return yield* createGitCommandError(
          "GitCore.stashCreate",
          input.cwd,
          args,
          "There are no unstaged changes to stash.",
        );
      }
      if (!presence.hasStaged && !presence.hasUnstaged) {
        return yield* createGitCommandError(
          "GitCore.stashCreate",
          input.cwd,
          args,
          "There are no changes to stash.",
        );
      }

      // `--staged` can still save an entry before it refuses to restore the worktree
      // (older Git, or a change the status pre-check could not classify). Drop the
      // entry it just made so a failed dialog leaves the repository as it was.
      const stashBefore = stagedOnly
        ? yield* readStashObjectId("GitCore.stashCreate.stashBefore", input.cwd)
        : "";
      const result = yield* executeGit("GitCore.stashCreate", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
      });
      if (result.code !== 0) {
        if (stagedOnly && result.stderr.includes("Cannot remove worktree changes")) {
          const stashAfter = yield* readStashObjectId("GitCore.stashCreate.stashAfter", input.cwd);
          if (stashAfter.length > 0 && stashAfter !== stashBefore) {
            // A `git stash` from a terminal or a second window can land between the failed
            // push and this cleanup. Drop only when the newest entry is still the one this
            // call created, so a concurrent stash is left alone.
            const stashNow = yield* readStashObjectId("GitCore.stashCreate.stashNow", input.cwd);
            if (stashNow === stashAfter) {
              yield* executeGit(
                "GitCore.stashCreate.rollback",
                input.cwd,
                ["stash", "drop", "stash@{0}"],
                {
                  ...mutationOptions,
                  allowNonZeroExit: true,
                },
              );
            }
          }
          return yield* createGitCommandError(
            "GitCore.stashCreate",
            input.cwd,
            args,
            "Git cannot stash only the staged changes while a file also has unstaged edits. Include unstaged changes, or stash the unstaged changes first.",
          );
        }
        return yield* commitActionFailure(
          "GitCore.stashCreate",
          input.cwd,
          args,
          result.stderr,
          "git stash failed",
        );
      }
      return { message: input.message } satisfies GitStashCreateResult;
    });

  const stashList: GitCoreShape["stashList"] = (input) =>
    Effect.gen(function* () {
      const format = "%gd%x09%H%x09%cI%x09%gs";
      const result = yield* executeGit(
        "GitCore.stashList",
        input.cwd,
        ["stash", "list", `--format=${format}`],
        { timeoutMs: 15_000, allowNonZeroExit: true },
      );
      if (result.code !== 0) {
        return yield* commitActionFailure(
          "GitCore.stashList",
          input.cwd,
          ["stash", "list", `--format=${format}`],
          result.stderr,
          "git stash list failed",
        );
      }
      const stashes = result.stdout
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0)
        .flatMap((line) => {
          const [stashRef, sha, createdAt, message] = line.split("\t");
          // A malformed row is dropped rather than rendered as an action target that
          // would fail every command it feeds.
          if (!stashRef || !sha || !createdAt || !message) return [];
          return [
            {
              stashRef: stashRef.trim(),
              sha: sha.trim(),
              createdAt: createdAt.trim(),
              message: message.trim(),
            },
          ];
        });
      return { stashes } satisfies GitStashListResult;
    });

  const stashApply: GitCoreShape["stashApply"] = (input) =>
    Effect.gen(function* () {
      const args = ["stash", input.mode, input.stashRef];
      const result = yield* executeGit("GitCore.stashApply", input.cwd, args, {
        ...mutationOptions,
        allowNonZeroExit: true,
      });
      if (result.code === 0) {
        return { status: "applied" } satisfies GitStashApplyResult;
      }
      const stderr = result.stderr.trim();
      // Git's own markers, not the word "conflict": a path may be named after it. A
      // conflicted apply still leaves the changes in the working tree and keeps the entry
      // (pop included, because the drop only runs after a clean apply), so it is reported
      // as a warning the caller can act on instead of a retryable failure.
      const output = `${result.stdout}\n${stderr}`;
      if (CONFLICT_MARKERS.some((marker) => output.includes(marker))) {
        const detail = result.stdout.trim() || stderr;
        return {
          status: "conflicted",
          ...(detail.length > 0 ? { detail } : {}),
        } satisfies GitStashApplyResult;
      }
      return yield* commitActionFailure(
        "GitCore.stashApply",
        input.cwd,
        args,
        stderr || result.stdout.trim(),
        "git stash apply failed",
      );
    });

  return {
    stashCreate,
    stashList,
    stashApply,
  };
}
