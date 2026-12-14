// FILE: mateMergeAndApply.ts (MateService helper)
// Purpose: Merge proof evaluation, pull request merge/branch-update actions, and local-checkout
//          branch application for mate tasks, extracted from MateService.ts.
// Layer: Server service helper (built inside MateServiceLive)
// Exports: makeMateMergeAndApply, MateMergeAndApplyDeps

import type {
  MateMergeProof,
  MateSettings,
  MatesMergeInput,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Effect, Option } from "effect";

import type { GitCoreShape } from "../../git/Services/GitCore.ts";
import type { HubWorkRepositoryShape } from "../../persistence/Services/HubWorkRepository.ts";
import type { MateRepositoryShape } from "../../persistence/Services/MateRepository.ts";
import type { PullRequestServiceShape } from "../../pullRequests/Services/PullRequestService.ts";
import { evaluateMergeProof } from "../mergeProof.ts";
import { MateServiceError, type MateServiceShape } from "../Services/MateService.ts";

export interface MateMergeAndApplyDeps {
  readonly git: Pick<GitCoreShape, "execute">;
  readonly pullRequests: Option.Option<
    Pick<PullRequestServiceShape, "detail" | "diff" | "action" | "updateBranch">
  >;
  readonly hubWorkRepository: Pick<HubWorkRepositoryShape, "findByWorker">;
  readonly repository: Pick<MateRepositoryShape, "getProfile">;
  readonly requireEnabled: Effect.Effect<void, MateServiceError>;
  readonly getSettings: () => Effect.Effect<MateSettings, MateServiceError>;
  readonly requireTaskShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationThreadShell, MateServiceError>;
  readonly requireProjectShell: (
    projectId: ProjectId,
  ) => Effect.Effect<OrchestrationProjectShell, MateServiceError>;
  readonly repositoryFromPrUrl: (url: string) => string | null;
  readonly isoNow: () => string;
  readonly fail: (
    message: string,
    code: MateServiceError["code"],
    cause?: unknown,
  ) => MateServiceError;
  readonly toServiceError: (
    message: string,
    code?: MateServiceError["code"],
  ) => (cause: unknown) => MateServiceError;
}

export function makeMateMergeAndApply(deps: MateMergeAndApplyDeps) {
  const {
    git,
    pullRequests,
    hubWorkRepository,
    repository,
    requireEnabled,
    getSettings,
    requireTaskShell,
    requireProjectShell,
    repositoryFromPrUrl,
    isoNow,
    fail,
    toServiceError,
  } = deps;

  const requirePullRequest = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const settings = yield* getSettings();
      if (!settings.mergeProofEnabled) {
        return yield* Effect.fail(
          fail("Turn on the merge proof in Settings → Mates first.", "forbidden"),
        );
      }
      if (Option.isNone(pullRequests))
        return yield* Effect.fail(fail("Pull requests are unavailable.", "unavailable"));
      const shell = yield* requireTaskShell(threadId);
      const pr = shell.lastKnownPr;
      const repositorySlug = pr ? repositoryFromPrUrl(pr.url) : null;
      if (!pr || !repositorySlug)
        return yield* Effect.fail(fail("This task has no pull request yet.", "invalid"));
      return {
        service: pullRequests.value,
        input: { projectId: shell.projectId, repository: repositorySlug, number: pr.number },
      };
    });

  const computeProof = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const { service, input } = yield* requirePullRequest(threadId);
      const detail = yield* service
        .detail({ ...input, forceRefresh: true })
        .pipe(Effect.mapError(toServiceError("Could not read the pull request.", "unavailable")));
      const diff = yield* service.diff(input).pipe(Effect.orElseSucceed(() => null));
      const owned = yield* hubWorkRepository
        .findByWorker(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const profile = owned
        ? yield* repository.getProfile(owned.projectId).pipe(Effect.orElseSucceed(() => null))
        : null;
      return {
        service,
        input,
        detail,
        proof: evaluateMergeProof({
          threadId,
          detail,
          patch: diff?.patch ?? "",
          patchComplete: diff !== null && !diff.truncated,
          ...(profile && profile.scope.paths.length > 0 ? { scopePaths: profile.scope.paths } : {}),
          checkedAt: isoNow(),
        }),
      };
    });

  const mergeProof: MateServiceShape["mergeProof"] = (input) =>
    requireEnabled.pipe(
      Effect.andThen(computeProof(input.threadId)),
      Effect.map(({ proof }) => proof),
    );

  /**
   * The merge proof's merge. `expected` pins it to the pull request a merge card asked about:
   * a task relinked to another pull request (or retargeted) since is refused, never merged.
   */
  const mergeWithProof = (
    input: MatesMergeInput,
    expected?: {
      readonly repository: string;
      readonly number: number;
      readonly baseBranch: string;
    },
  ) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { service, input: prInput, detail, proof } = yield* computeProof(input.threadId);
      if (
        expected &&
        (prInput.number !== expected.number ||
          prInput.repository.toLowerCase() !== expected.repository.toLowerCase())
      ) {
        return {
          outcome: "refused" as const,
          message: `The task's pull request is now #${prInput.number}, not #${expected.number}. Look at it first.`,
          proof,
        };
      }
      if (expected && detail.baseBranch !== expected.baseBranch) {
        return {
          outcome: "refused" as const,
          message: `The pull request now targets ${detail.baseBranch}, not ${expected.baseBranch}. Look at it first.`,
          proof,
        };
      }
      if (!proof.ready) {
        return {
          outcome: "refused" as const,
          message: "The proof is not green; Merge stays off.",
          proof,
        };
      }
      if (proof.headSha !== input.headSha) {
        return {
          outcome: "refused" as const,
          message: "The pull request changed since you looked. Check the new proof.",
          proof,
        };
      }
      const capabilities = detail.mergeCapabilities;
      const method =
        input.method ?? (capabilities.squash ? "squash" : capabilities.merge ? "merge" : "rebase");
      const result = yield* service
        .action({ ...prInput, action: "merge", mergeMethod: method })
        .pipe(Effect.mapError(toServiceError("GitHub refused the merge.", "conflict")));
      const after: MateMergeProof = {
        ...proof,
        state: result.mergeOutcome === "merged" ? "merged" : proof.state,
        ready: false,
      };
      return {
        outcome: result.mergeOutcome === "enqueued" ? ("enqueued" as const) : ("merged" as const),
        proof: after,
      };
    });

  const merge: MateServiceShape["merge"] = (input) => mergeWithProof(input);

  const updateBranch: MateServiceShape["updateBranch"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { service, input: prInput } = yield* requirePullRequest(input.threadId);
      yield* service
        .updateBranch(prInput)
        .pipe(Effect.mapError(toServiceError("GitHub could not update the branch.", "conflict")));
      return (yield* computeProof(input.threadId)).proof;
    });

  // A task on a project without a pull request (no remote, local-only work) still owes the
  // user a way into the checkout. The merge runs in the main checkout, never the worktree,
  // and refuses anything ambiguous — a dirty tree, a running turn, conflicts — instead of
  // improvising around the user's uncommitted state.
  const applyLocal: MateServiceShape["applyLocal"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const thread = yield* requireTaskShell(input.threadId);
      const branch = thread.branch;
      if (!branch) {
        return {
          outcome: "refused" as const,
          message: "This task has no branch to apply.",
        };
      }
      if (thread.session?.activeTurnId) {
        return {
          outcome: "refused" as const,
          message: "The task is still running; wait for it to finish.",
        };
      }
      if (thread.lastKnownPr) {
        return {
          outcome: "refused" as const,
          message: "This task has a pull request; merge it through the proof instead.",
        };
      }
      const project = yield* requireProjectShell(thread.projectId);
      const cwd = project.workspaceRoot;
      const run = (operation: string, args: string[], allowNonZeroExit = false) =>
        git
          .execute({ operation, cwd, args, allowNonZeroExit, timeoutMs: 30_000 })
          .pipe(Effect.mapError(toServiceError("Git could not apply the task.")));

      const dirty = yield* run("mates.applyLocal.status", ["status", "--porcelain"]);
      if (dirty.stdout.trim().length > 0) {
        return {
          outcome: "refused" as const,
          message:
            "The project checkout has uncommitted changes. Commit or stash them before applying.",
        };
      }
      const ancestry = yield* run(
        "mates.applyLocal.ancestry",
        ["merge-base", "--is-ancestor", branch, "HEAD"],
        true,
      );
      if (ancestry.code === 0) {
        return { outcome: "uptodate" as const, message: "The branch is already applied." };
      }
      const verify = yield* run("mates.applyLocal.verify", ["rev-parse", "--verify", branch], true);
      if (verify.code !== 0) {
        return { outcome: "refused" as const, message: `Branch ${branch} no longer exists.` };
      }
      const merged = yield* run("mates.applyLocal.merge", ["merge", "--no-edit", branch], true);
      if (merged.code === 0) {
        return { outcome: "merged" as const };
      }
      // Leave the checkout exactly as found: a conflicted merge in progress is worse than none.
      const conflicts = yield* run(
        "mates.applyLocal.conflicts",
        ["diff", "--name-only", "--diff-filter=U"],
        true,
      );
      const conflictingFiles = conflicts.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      yield* run("mates.applyLocal.abort", ["merge", "--abort"], true).pipe(
        Effect.catch(() => Effect.void),
      );
      return {
        outcome: "refused" as const,
        message:
          conflictingFiles.length > 0
            ? `The branch conflicts with the project in ${conflictingFiles.length} file${conflictingFiles.length === 1 ? "" : "s"}.`
            : "Git refused the merge.",
        ...(conflictingFiles.length > 0 ? { conflictingFiles } : {}),
      };
    });

  return {
    mergeProof,
    mergeWithProof,
    merge,
    updateBranch,
    applyLocal,
  };
}
