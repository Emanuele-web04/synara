import {
  MATE_CARD_TITLE_MAX_LENGTH,
  type HubWorkState,
  type MateCard,
  type OrchestrationThreadPullRequest,
  type ProjectId,
  type PullRequestDetail,
  type PullRequestMergeMethod,
  type ThreadId,
} from "@synara/contracts";

export const SHIP_WINDOW_MS = 60 * 60_000;
export const SHIP_CARD_OPTION_ID = "ship";
export const MERGE_CARD_OPTION_ID = "merge";
export const MERGE_CARD_DISMISS_ID = "not-now";
export const SHIP_CARD_WAITING_NOTE =
  "a card in your chat asks the user whether to open it, with Not now and Yes now; do not ask again in text, only their Yes now on that card opens it";

const SHIPPABLE_STATES: ReadonlySet<HubWorkState> = new Set(["idle", "completed"]);
const PR_BODY_RESULT_MAX = 4_000;

export function withinShipWindow(input: {
  readonly state: HubWorkState;
  readonly updatedAt: string;
  readonly nowMs: number;
}): boolean {
  if (!SHIPPABLE_STATES.has(input.state)) return false;
  const settledAt = Date.parse(input.updatedAt);
  return Number.isFinite(settledAt) && input.nowMs - settledAt <= SHIP_WINDOW_MS;
}

export type ShipCandidate =
  | { readonly ship: true }
  | { readonly ship: false; readonly reason: string; readonly retry: boolean };

export function shipCandidate(input: {
  readonly state: HubWorkState;
  readonly updatedAt: string;
  readonly nowMs: number;
  readonly requested?: boolean;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly hasPullRequest: boolean;
  readonly turnRunning: boolean;
  readonly lastTurnCompleted: boolean;
}): ShipCandidate {
  if (!SHIPPABLE_STATES.has(input.state)) {
    return { ship: false, reason: "not settled", retry: true };
  }
  const settledAt = Date.parse(input.updatedAt);
  if (
    !input.requested &&
    (!Number.isFinite(settledAt) || input.nowMs - settledAt > SHIP_WINDOW_MS)
  ) {
    return { ship: false, reason: "settled too long ago", retry: false };
  }
  if (input.hasPullRequest) return { ship: false, reason: "has a pull request", retry: false };
  if (!input.worktreePath || !input.branch) {
    return { ship: false, reason: "no worktree branch", retry: false };
  }
  if (input.turnRunning) return { ship: false, reason: "a turn is running", retry: true };
  if (!input.lastTurnCompleted) {
    return { ship: false, reason: "its last turn did not complete", retry: true };
  }
  return { ship: true };
}

export interface ShipGitState {
  readonly isRepo: boolean;
  readonly branch: string | null;
  readonly threadBranch: string;
  readonly isDefaultBranch: boolean;
  readonly upstreamRef: string | null;
  readonly hasRemote: boolean;
  readonly hasWorkingTreeChanges: boolean;
  readonly aheadCount: number;
  readonly githubReady: boolean;
}

export type ShipReadiness =
  | { readonly ready: true }
  | {
      readonly ready: false;
      readonly reason: string;
      readonly notable: boolean;
    };

export function shipReadiness(state: ShipGitState): ShipReadiness {
  if (!state.isRepo) return { ready: false, reason: "not a Git repository", notable: false };
  if (!state.branch) return { ready: false, reason: "detached HEAD", notable: false };
  if (state.branch !== state.threadBranch) {
    return { ready: false, reason: "the worktree is on another branch", notable: false };
  }
  if (state.isDefaultBranch) {
    return { ready: false, reason: "it is the default branch", notable: false };
  }
  if (state.upstreamRef !== null && !upstreamIsOwnBranch(state.upstreamRef, state.branch)) {
    return {
      ready: false,
      reason: `the branch tracks ${state.upstreamRef}, not its own remote branch`,
      notable: true,
    };
  }
  if (!state.hasRemote) return { ready: false, reason: "no Git remote", notable: false };
  if (state.upstreamRef === null && state.aheadCount === 0) {
    return { ready: false, reason: "no commits ahead of the base", notable: false };
  }
  if (state.hasWorkingTreeChanges) {
    return {
      ready: false,
      reason: "the worktree has uncommitted changes, so Synara did not push it",
      notable: true,
    };
  }
  if (!state.githubReady) {
    return {
      ready: false,
      reason: "the GitHub CLI is not installed or not signed in",
      notable: true,
    };
  }
  return { ready: true };
}

function upstreamIsOwnBranch(upstreamRef: string, branch: string): boolean {
  const slash = upstreamRef.indexOf("/");
  return slash > 0 && upstreamRef.slice(slash + 1) === branch;
}

export function pullRequestTextFor(input: {
  readonly taskTitle: string;
  readonly result: string | null;
  readonly mateName: string;
}): { readonly title: string; readonly body: string } {
  const result = input.result?.trim();
  const clipped =
    result && result.length > PR_BODY_RESULT_MAX
      ? `${result.slice(0, PR_BODY_RESULT_MAX - 1)}…`
      : result;
  return {
    title: input.taskTitle.trim().slice(0, 300),
    body: `${clipped || "The task filed no result."}\n\nOpened by Synara when ${input.mateName}'s task finished.`,
  };
}

export function shipCardId(taskThreadId: string): string {
  return `mates:card:ship:${taskThreadId}`;
}

export function shipCardFor(input: {
  readonly taskId: string;
  readonly taskThreadId: ThreadId;
  readonly mateId: ProjectId;
  readonly branch: string;
  readonly projectName?: string | null;
  readonly taskTitle: string;
  readonly createdAt: string;
}): MateCard {
  const projectName = input.projectName?.trim() || null;
  const title = projectName
    ? `Open a pull request for ${input.branch} in ${projectName}?`
    : `Open a pull request for ${input.branch}?`;
  return {
    id: shipCardId(input.taskThreadId),
    kind: "ship-pr",
    mateId: input.mateId,
    title: title.slice(0, MATE_CARD_TITLE_MAX_LENGTH),
    body: input.taskTitle.trim().slice(0, 300),
    options: [
      { id: SHIP_CARD_OPTION_ID, label: "Yes now", tone: "primary" },
      { id: MERGE_CARD_DISMISS_ID, label: "Not now", tone: "dismiss" },
    ],
    task: {
      id: input.taskId,
      threadId: input.taskThreadId,
      branch: input.branch,
      ...(projectName ? { projectName: projectName.slice(0, 200) } : {}),
    },
    createdAt: input.createdAt,
  };
}

export function mergeCardId(taskThreadId: string, prNumber: number): string {
  return `mates:card:merge:${taskThreadId}:${prNumber}`;
}

export function mergeCardDue(input: {
  readonly state: HubWorkState;
  readonly updatedAt: string;
  readonly nowMs: number;
  readonly pr: Pick<OrchestrationThreadPullRequest, "state" | "isDraft"> | null;
}): boolean {
  if (!input.pr || !withinShipWindow(input)) return false;
  return input.pr.state === "open" && input.pr.isDraft !== true;
}

export function mergeCardFor(input: {
  readonly taskThreadId: ThreadId;
  readonly mateId: ProjectId;
  readonly pr: Pick<
    OrchestrationThreadPullRequest,
    "number" | "title" | "url" | "baseBranch" | "headBranch"
  >;
  readonly headSha: string | null;
  readonly createdAt: string;
}): MateCard {
  return {
    id: mergeCardId(input.taskThreadId, input.pr.number),
    kind: "merge-pr",
    mateId: input.mateId,
    title: `Merge PR #${input.pr.number} into ${input.pr.baseBranch}?`,
    body: input.pr.title,
    options: [
      { id: MERGE_CARD_OPTION_ID, label: "Yes, merge", tone: "primary" },
      { id: MERGE_CARD_DISMISS_ID, label: "Not now", tone: "dismiss" },
    ],
    pullRequest: {
      threadId: input.taskThreadId,
      number: input.pr.number,
      url: input.pr.url,
      baseBranch: input.pr.baseBranch,
      headBranch: input.pr.headBranch,
      ...(input.headSha ? { headSha: input.headSha } : {}),
    },
    createdAt: input.createdAt,
  };
}

export type DirectMergeDecision =
  | { readonly merge: true; readonly method: PullRequestMergeMethod }
  | { readonly merge: false; readonly reason: string };

export function decideDirectMerge(input: {
  readonly cardHeadSha: string | null;
  readonly cardBaseBranch: string;
  readonly detail: Pick<
    PullRequestDetail,
    | "state"
    | "isDraft"
    | "mergeability"
    | "mergeStateStatus"
    | "commits"
    | "mergeCapabilities"
    | "baseBranch"
  >;
}): DirectMergeDecision {
  const { detail } = input;
  if (detail.state === "merged") return { merge: false, reason: "It is already merged." };
  if (detail.state === "closed") return { merge: false, reason: "The pull request is closed." };
  if (detail.isDraft) return { merge: false, reason: "The pull request is a draft." };
  const head = detail.commits.at(-1)?.oid ?? null;
  if (!input.cardHeadSha || head !== input.cardHeadSha) {
    return {
      merge: false,
      reason: "The pull request changed since this question. Look at the new commits first.",
    };
  }
  if (detail.baseBranch !== input.cardBaseBranch) {
    return {
      merge: false,
      reason: `The pull request now targets ${detail.baseBranch}, not ${input.cardBaseBranch}. Look at it first.`,
    };
  }
  const mergeState = (detail.mergeStateStatus ?? "").toUpperCase();
  if (detail.mergeability === "conflicting" || mergeState === "DIRTY") {
    return { merge: false, reason: `It conflicts with ${detail.baseBranch}.` };
  }
  if (mergeState === "BEHIND") {
    return { merge: false, reason: `The branch is behind ${detail.baseBranch}; update it first.` };
  }
  if (mergeState === "BLOCKED") {
    return { merge: false, reason: "GitHub blocks the merge (required checks or reviews)." };
  }
  const capabilities = detail.mergeCapabilities;
  const method: PullRequestMergeMethod | null = capabilities.squash
    ? "squash"
    : capabilities.merge
      ? "merge"
      : capabilities.rebase
        ? "rebase"
        : null;
  if (!method) return { merge: false, reason: "The repository allows no merge method." };
  return { merge: true, method };
}
