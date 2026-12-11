// FILE: gitHistoryReads.ts
// Purpose: Paged `git log` reads, one commit's metadata and patch, and the checkout,
//          cherry-pick and revert actions that move HEAD to a chosen commit.
// Layer: Server Git layer
//
// Built once by makeGitHistoryOps; every helper it needs is injected through
// GitHistoryOpsDeps, so this module has no runtime dependency on GitCore.ts.

import { Effect } from "effect";
import {
  DEFAULT_GIT_COMMIT_HISTORY_LIMIT,
  MAX_GIT_COMMIT_HISTORY_LIMIT,
  MAX_GIT_COMMIT_HISTORY_REFS,
  type GitCheckoutRemoteBranchResult,
  type GitCommitActionResult,
  type GitHistoryCommit,
  type GitListCommitHistoryResult,
  type GitReadCommitDiffResult,
} from "@synara/contracts";
import { GitCheckoutDirtyWorktreeError } from "../Errors.ts";
import { CHECKPOINT_REFS_PREFIX } from "../../checkpointing/Utils.ts";
import {
  COMMIT_HISTORY_DETAIL_FORMAT,
  COMMIT_HISTORY_FIELD_SEPARATOR,
  COMMIT_HISTORY_LIST_FORMAT,
  parseCommitDetailLog,
  parseCommitHistoryLog,
} from "../gitHistoryParsing.ts";
import type { GitCoreShape } from "../Services/GitCore.ts";
import type { GitHistoryOpsDeps } from "./gitOpsDeps.ts";

export function makeGitHistoryReads(deps: GitHistoryOpsDeps) {
  const {
    executeGit,
    resolveCommitObjectId,
    commitActionFailure,
    checkoutBranch,
    createGitCommandError,
    parseDirtyWorktreeFiles,
    isMissingGitCwdError,
    mutationOptions,
  } = deps;

  const COMMIT_HISTORY_PATCH_MAX_OUTPUT_BYTES = 10_000_000;
  const COMMIT_HISTORY_TIMEOUT_MS = 20_000;
  // Exit codes that mean "there is no page to show", not "the read failed":
  // an unborn branch has no commits yet, and a removed checkout has no repo.
  const COMMIT_HISTORY_EMPTY_STDERR_FRAGMENTS = [
    "does not have any commits yet",
    "not a git repository",
  ];

  const isEmptyCommitHistoryError = (stderr: string): boolean => {
    const normalized = stderr.toLowerCase();
    return COMMIT_HISTORY_EMPTY_STDERR_FRAGMENTS.some((fragment) => normalized.includes(fragment));
  };

  const listCommitHistory: GitCoreShape["listCommitHistory"] = (input) =>
    Effect.gen(function* () {
      const requestedLimit = input.limit ?? DEFAULT_GIT_COMMIT_HISTORY_LIMIT;
      const limit = Math.min(Math.max(requestedLimit, 1), MAX_GIT_COMMIT_HISTORY_LIMIT);
      const skip = Math.max(input.skip ?? 0, 0);
      const ref = input.ref?.trim() ?? "";
      const includeRemoteBranches = input.includeRemoteBranches !== false;

      // A selected set of refs narrows the walk to exactly those branches, which is how
      // the graph keeps its width in the data layer instead of clipping lanes at render
      // time. `refs` takes precedence over the single `ref`; an empty or oversized list
      // is rejected here as well as at the contract boundary, because the service is
      // also called directly.
      const refs = input.refs;
      if (refs !== undefined) {
        if (refs.length === 0) {
          return yield* createGitCommandError(
            "GitCore.listCommitHistory",
            input.cwd,
            ["log"],
            "Select at least one ref to walk.",
          );
        }
        if (refs.length > MAX_GIT_COMMIT_HISTORY_REFS) {
          return yield* createGitCommandError(
            "GitCore.listCommitHistory",
            input.cwd,
            ["log"],
            `At most ${MAX_GIT_COMMIT_HISTORY_REFS} refs can be walked at once.`,
          );
        }
      }

      // Resolve a caller-supplied revision first so an unknown ref reports a real
      // error instead of silently walking HEAD, and so option-like values never
      // reach `git log` as arguments. Every entry of `refs` goes through the same
      // rule; resolving also proves the ref names a commit before it is placed on the
      // command line.
      const resolvedRef =
        refs === undefined && ref.length > 0
          ? yield* resolveCommitObjectId(input.cwd, ref, "GitCore.listCommitHistory")
          : null;
      const resolvedRefs =
        refs === undefined
          ? []
          : [
              ...new Set(
                yield* Effect.forEach(refs, (value) =>
                  resolveCommitObjectId(input.cwd, value.trim(), "GitCore.listCommitHistory"),
                ),
              ),
            ];

      // `--exclude` only affects the all-refs walk (`--all`); an explicit revision is
      // never filtered by it, so the selected-refs path lists only its refs. That walk
      // starts at branches the user chose, which never include the stash, notes,
      // replace, bisect, or checkpoint namespaces the all-refs walk excludes.
      const hiddenRefExcludes = [
        "--exclude=refs/stash",
        `--exclude=${CHECKPOINT_REFS_PREFIX}/*`,
        "--exclude=refs/notes/*",
        "--exclude=refs/replace/*",
        "--exclude=refs/bisect/*",
      ];

      const args = [
        "log",
        // `--date-order` keeps the guarantee the lane layout needs (no parent
        // before its children) and is cheaper than a full topological sort, which
        // matters because a refresh that does re-walk the loaded pages pays it
        // again for every page.
        "--date-order",
        "--decorate=full",
        "--no-color",
        "--no-show-signature",
        `--format=${COMMIT_HISTORY_LIST_FORMAT}`,
        "-n",
        String(limit + 1),
        "--skip",
        String(skip),
        ...(resolvedRefs.length > 0
          ? resolvedRefs
          : resolvedRef === null
            ? [
                ...hiddenRefExcludes,
                // The toolbar's "Show remote branches" switch; remote-only commits drop
                // out of the graph when it is off.
                ...(includeRemoteBranches ? [] : ["--exclude=refs/remotes/*"]),
                // Synara's turn checkpoints live under refs/synara/checkpoints. They are
                // local snapshots for diff/rewind, not branches a user browses, so keep
                // them out of the graph instead of flooding it with snapshot commits.
                // The other excludes above keep refs/notes, refs/replace, and refs/bisect
                // out too: `--all` walks them, which would surface unrelated commits such
                // as "Notes added by 'git notes add'" as graph roots. HEAD stays included
                // for a detached checkout.
                "--all",
              ]
            : [resolvedRef]),
        "--",
      ];

      const result = yield* executeGit("GitCore.listCommitHistory", input.cwd, args, {
        timeoutMs: COMMIT_HISTORY_TIMEOUT_MS,
        maxOutputBytes: 8 * 1024 * 1024,
        outputMode: "truncate",
        allowNonZeroExit: true,
      }).pipe(
        Effect.catchIf(isMissingGitCwdError, () =>
          Effect.succeed({
            code: 128,
            stdout: "",
            stderr: "fatal: not a git repository",
            stdoutTruncated: false,
          }),
        ),
      );

      // An unborn branch or a removed checkout has no page worth showing; any other
      // non-zero exit (lock, permissions, corrupt object store) is a real failure the
      // caller must see instead of an empty graph.
      if (result.code !== 0) {
        if (isEmptyCommitHistoryError(result.stderr)) {
          return { commits: [], hasMore: false } satisfies GitListCommitHistoryResult;
        }
        return yield* createGitCommandError(
          "GitCore.listCommitHistory",
          input.cwd,
          args,
          result.stderr.trim() || "git log failed",
        );
      }

      const parsed = parseCommitHistoryLog(result.stdout);
      // Truncated output can cut the last record mid-field, so drop it; the cap was
      // hit, which already proves there is more history to page through.
      const complete = result.stdoutTruncated === true ? parsed.slice(0, -1) : parsed;
      return {
        commits: complete.slice(0, limit),
        hasMore: complete.length > limit || result.stdoutTruncated === true,
      } satisfies GitListCommitHistoryResult;
    });

  const readCommitDiff: GitCoreShape["readCommitDiff"] = (input) =>
    Effect.gen(function* () {
      const resolvedSha = yield* resolveCommitObjectId(
        input.cwd,
        input.sha,
        "GitCore.readCommitDiff",
      );

      const detailOutput = yield* executeGit(
        "GitCore.readCommitDiff.metadata",
        input.cwd,
        [
          "log",
          "-1",
          "--decorate=full",
          "--no-color",
          "--no-show-signature",
          `--format=${COMMIT_HISTORY_DETAIL_FORMAT}`,
          resolvedSha,
          "--",
        ],
        {
          timeoutMs: COMMIT_HISTORY_TIMEOUT_MS,
          maxOutputBytes: COMMIT_HISTORY_PATCH_MAX_OUTPUT_BYTES,
          outputMode: "truncate",
          allowNonZeroExit: true,
        },
      );
      const detail = parseCommitDetailLog(detailOutput.stdout);
      if (detailOutput.code !== 0 || detail === null) {
        return yield* createGitCommandError(
          "GitCore.readCommitDiff.metadata",
          input.cwd,
          ["log", "-1", resolvedSha],
          detailOutput.stderr.trim() || `Commit ${input.sha} could not be read.`,
        );
      }

      // A merge commit has no single patch; show what it brought in relative to
      // its first parent, which is the branch that was merged into.
      const patchArgs =
        detail.commit.parents.length > 1
          ? [
              "diff",
              "--patch",
              "--no-color",
              "--no-ext-diff",
              "--no-textconv",
              "--src-prefix=a/",
              "--dst-prefix=b/",
              `${resolvedSha}^1`,
              resolvedSha,
              "--",
            ]
          : [
              "show",
              "--format=",
              "--patch",
              "--no-color",
              "--no-ext-diff",
              "--no-textconv",
              "--no-show-signature",
              "--src-prefix=a/",
              "--dst-prefix=b/",
              resolvedSha,
              "--",
            ];

      const patchOutput = yield* executeGit("GitCore.readCommitDiff.patch", input.cwd, patchArgs, {
        timeoutMs: COMMIT_HISTORY_TIMEOUT_MS,
        maxOutputBytes: COMMIT_HISTORY_PATCH_MAX_OUTPUT_BYTES,
        outputMode: "truncate",
      });

      return {
        commit: detail.commit satisfies GitHistoryCommit,
        message: detail.message,
        patch: patchOutput.stdout,
        truncated: patchOutput.stdoutTruncated === true,
      } satisfies GitReadCommitDiffResult;
    });

  const checkoutRemoteBranch: GitCoreShape["checkoutRemoteBranch"] = (input) =>
    Effect.gen(function* () {
      const remoteBranch = input.remoteBranch.trim();
      const separator = remoteBranch.indexOf("/");
      if (separator <= 0 || separator === remoteBranch.length - 1) {
        return yield* createGitCommandError(
          "GitCore.checkoutRemoteBranch",
          input.cwd,
          ["checkout", remoteBranch],
          `"${remoteBranch}" is not a remote-tracking branch.`,
        );
      }
      const remoteName = remoteBranch.slice(0, separator);
      const branchName = remoteBranch.slice(separator + 1);
      // A remote-tracking ref names a remote and a branch; a leading dash in either
      // would be read as an option by the fetch/merge commands below.
      if (remoteName.startsWith("-") || branchName.startsWith("-")) {
        return yield* createGitCommandError(
          "GitCore.checkoutRemoteBranch",
          input.cwd,
          ["checkout", remoteBranch],
          `"${remoteBranch}" is not a remote-tracking branch.`,
        );
      }
      const remoteRef = `refs/remotes/${remoteName}/${branchName}`;
      const localRef = `refs/heads/${branchName}`;

      const remoteExists = yield* executeGit(
        "GitCore.checkoutRemoteBranch.remoteExists",
        input.cwd,
        ["show-ref", "--verify", "--quiet", remoteRef],
        { timeoutMs: 5_000, allowNonZeroExit: true },
      ).pipe(Effect.map((result) => result.code === 0));
      if (!remoteExists) {
        return yield* createGitCommandError(
          "GitCore.checkoutRemoteBranch.remoteExists",
          input.cwd,
          ["show-ref", remoteRef],
          `Remote branch "${remoteBranch}" does not exist.`,
        );
      }

      // Refresh the tracking ref before deciding anything about the local branch,
      // so the fast-forward uses what the remote has right now. The existence wait
      // above runs first only to turn a missing branch into a clear message.
      yield* executeGit(
        "GitCore.checkoutRemoteBranch.fetch",
        input.cwd,
        ["fetch", "--", remoteName, branchName],
        { ...mutationOptions, fallbackErrorMessage: "git fetch failed" },
      );

      const localExists = yield* executeGit(
        "GitCore.checkoutRemoteBranch.localExists",
        input.cwd,
        ["show-ref", "--verify", "--quiet", localRef],
        { timeoutMs: 5_000, allowNonZeroExit: true },
      ).pipe(Effect.map((result) => result.code === 0));

      if (!localExists) {
        const args = ["checkout", "-b", branchName, "--track", `${remoteName}/${branchName}`];
        const result = yield* executeGit(
          "GitCore.checkoutRemoteBranch.createTracking",
          input.cwd,
          args,
          { timeoutMs: 30_000, allowNonZeroExit: true },
        );
        if (result.code !== 0) {
          const conflictingFiles = parseDirtyWorktreeFiles(result.stderr);
          if (conflictingFiles) {
            return yield* new GitCheckoutDirtyWorktreeError({
              branch: branchName,
              cwd: input.cwd,
              conflictingFiles,
            });
          }
          return yield* createGitCommandError(
            "GitCore.checkoutRemoteBranch.createTracking",
            input.cwd,
            args,
            result.stderr.trim() || "git checkout failed",
          );
        }
        return {
          branch: branchName,
          created: true,
          updated: true,
        } satisfies GitCheckoutRemoteBranchResult;
      }

      // Never merge a diverged history implicitly: tell the user instead of
      // creating a merge commit or detaching onto the remote tip.
      const canFastForward = yield* executeGit(
        "GitCore.checkoutRemoteBranch.ancestor",
        input.cwd,
        ["merge-base", "--is-ancestor", localRef, remoteRef],
        { timeoutMs: 10_000, allowNonZeroExit: true },
      ).pipe(Effect.map((result) => result.code === 0));
      if (!canFastForward) {
        return yield* createGitCommandError(
          "GitCore.checkoutRemoteBranch.ancestor",
          input.cwd,
          ["merge-base", "--is-ancestor", localRef, remoteRef],
          `Local branch "${branchName}" has diverged from ${remoteBranch}. Check it out and pull manually.`,
        );
      }

      yield* checkoutBranch({ cwd: input.cwd, branch: branchName });
      yield* executeGit(
        "GitCore.checkoutRemoteBranch.fastForward",
        input.cwd,
        ["merge", "--ff-only", `${remoteName}/${branchName}`],
        { ...mutationOptions, fallbackErrorMessage: "git merge --ff-only failed" },
      );

      return {
        branch: branchName,
        created: false,
        updated: true,
      } satisfies GitCheckoutRemoteBranchResult;
    });

  const checkoutCommit: GitCoreShape["checkoutCommit"] = (input) =>
    Effect.gen(function* () {
      const resolvedSha = yield* resolveCommitObjectId(
        input.cwd,
        input.sha,
        "GitCore.checkoutCommit",
      );
      const args = ["checkout", "--detach", resolvedSha];
      const result = yield* executeGit("GitCore.checkoutCommit.checkout", input.cwd, args, {
        timeoutMs: 30_000,
        allowNonZeroExit: true,
        fallbackErrorMessage: "git checkout failed",
      });
      if (result.code !== 0) {
        const conflictingFiles = parseDirtyWorktreeFiles(result.stderr);
        if (conflictingFiles) {
          return yield* new GitCheckoutDirtyWorktreeError({
            branch: `commit ${input.sha}`,
            cwd: input.cwd,
            conflictingFiles,
          });
        }
        return yield* commitActionFailure(
          "GitCore.checkoutCommit.checkout",
          input.cwd,
          args,
          result.stderr,
          "git checkout failed",
        );
      }
    });

  const readHeadCommitActionResult = (cwd: string, operation: string) =>
    executeGit(operation, cwd, [
      "log",
      "-1",
      "--no-show-signature",
      "--format=%H%x1f%s",
      "HEAD",
      "--",
    ]).pipe(
      Effect.map((result): GitCommitActionResult => {
        const [commitSha = "", subject = ""] = result.stdout
          .trim()
          .split(COMMIT_HISTORY_FIELD_SEPARATOR);
        return { commitSha, subject };
      }),
    );

  const cherryPickCommit: GitCoreShape["cherryPickCommit"] = (input) =>
    Effect.gen(function* () {
      const resolvedSha = yield* resolveCommitObjectId(
        input.cwd,
        input.sha,
        "GitCore.cherryPickCommit",
      );
      const args = ["cherry-pick", "--no-edit", resolvedSha];
      const result = yield* executeGit("GitCore.cherryPickCommit", input.cwd, args, {
        timeoutMs: 120_000,
        allowNonZeroExit: true,
        fallbackErrorMessage: "git cherry-pick failed",
      });
      if (result.code !== 0) {
        // A conflict leaves CHERRY_PICK_HEAD behind on purpose: the message tells
        // the user to resolve it (or abort) rather than pretending nothing applied.
        return yield* commitActionFailure(
          "GitCore.cherryPickCommit",
          input.cwd,
          args,
          result.stderr,
          "git cherry-pick failed",
        );
      }
      return yield* readHeadCommitActionResult(input.cwd, "GitCore.cherryPickCommit.head");
    });

  const revertCommit: GitCoreShape["revertCommit"] = (input) =>
    Effect.gen(function* () {
      const resolvedSha = yield* resolveCommitObjectId(
        input.cwd,
        input.sha,
        "GitCore.revertCommit",
      );
      const args = ["revert", "--no-edit", resolvedSha];
      const result = yield* executeGit("GitCore.revertCommit", input.cwd, args, {
        timeoutMs: 120_000,
        allowNonZeroExit: true,
        fallbackErrorMessage: "git revert failed",
      });
      if (result.code !== 0) {
        return yield* commitActionFailure(
          "GitCore.revertCommit",
          input.cwd,
          args,
          result.stderr,
          "git revert failed",
        );
      }
      return yield* readHeadCommitActionResult(input.cwd, "GitCore.revertCommit.head");
    });

  return {
    listCommitHistory,
    readCommitDiff,
    checkoutCommit,
    checkoutRemoteBranch,
    cherryPickCommit,
    revertCommit,
  };
}
