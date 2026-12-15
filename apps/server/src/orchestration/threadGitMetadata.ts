import type { OrchestrationThreadPullRequest } from "@synara/contracts";
import { resolveThreadBranchRegressionGuard } from "@synara/shared/git";
import { threadPullRequestsEqual } from "@synara/shared/threadPullRequestLinks";

export type ThreadPullRequestLookup =
  | {
      readonly status: "resolved";
      readonly pullRequest: OrchestrationThreadPullRequest | null;
    }
  | { readonly status: "unavailable" };

export interface ThreadGitMetadataPatch {
  readonly branch?: string | null;
  readonly discoveredPullRequest?: OrchestrationThreadPullRequest | null;
  readonly associatedWorktreePath?: string | null;
  readonly associatedWorktreeBranch?: string | null;
  readonly associatedWorktreeRef?: string | null;
}

/** Dedicated worktree: a failed lookup keeps the PR only on an unchanged branch; shared checkout: replace the PR only when one is found. */
export function deriveThreadGitMetadataPatch(input: {
  readonly currentBranch: string | null;
  readonly currentPullRequest: OrchestrationThreadPullRequest | null;
  readonly observedBranch: string | null;
  readonly pullRequestLookup: ThreadPullRequestLookup;
  readonly dedicatedWorktree?: {
    readonly cwd: string;
    readonly currentPath: string | null;
    readonly currentBranch: string | null;
  };
}): ThreadGitMetadataPatch | null {
  const guardedBranch = resolveThreadBranchRegressionGuard({
    currentBranch: input.currentBranch,
    nextBranch: input.observedBranch,
  });
  if (guardedBranch !== input.observedBranch) {
    return null;
  }

  const branchChanged = input.currentBranch !== input.observedBranch;
  let nextPullRequest = input.currentPullRequest;

  if (input.dedicatedWorktree === undefined) {
    if (input.pullRequestLookup.status === "resolved" && input.pullRequestLookup.pullRequest) {
      nextPullRequest = input.pullRequestLookup.pullRequest;
    }
  } else if (input.observedBranch === null) {
    nextPullRequest = null;
  } else if (input.pullRequestLookup.status === "resolved") {
    nextPullRequest = input.pullRequestLookup.pullRequest;
  } else if (branchChanged) {
    nextPullRequest = null;
  }

  const pullRequestChanged = !threadPullRequestsEqual(input.currentPullRequest, nextPullRequest);
  const dedicatedWorktree = input.dedicatedWorktree;
  const associatedPathChanged =
    dedicatedWorktree !== undefined && dedicatedWorktree.currentPath !== dedicatedWorktree.cwd;
  const associatedBranchChanged =
    input.observedBranch !== null &&
    dedicatedWorktree !== undefined &&
    dedicatedWorktree.currentBranch !== input.observedBranch;
  const associatedWorktreePatch =
    dedicatedWorktree !== undefined && (associatedPathChanged || associatedBranchChanged)
      ? {
          ...(associatedPathChanged ? { associatedWorktreePath: dedicatedWorktree.cwd } : {}),
          ...(associatedBranchChanged
            ? {
                associatedWorktreeBranch: input.observedBranch,
                associatedWorktreeRef: input.observedBranch,
              }
            : {}),
        }
      : null;
  if (!branchChanged && !pullRequestChanged && associatedWorktreePatch === null) {
    return null;
  }

  return {
    ...(branchChanged ? { branch: input.observedBranch } : {}),
    ...(pullRequestChanged ? { discoveredPullRequest: nextPullRequest } : {}),
    ...(associatedWorktreePatch ?? {}),
  };
}
