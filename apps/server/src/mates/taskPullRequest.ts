// FILE: taskPullRequest.ts
// Purpose: HoloBot's end of a task, as pure decisions: whether a finished task's branch may be
//          pushed and get a pull request (never the default branch, never onto another branch's
//          upstream), the "Open a pull request for <branch> in <project>?" card that asks the
//          user first (nothing is pushed without their Yes now), the "Merge PR #N into <base>?" card that follows
//          in the owning mate's chat, and what Yes may do with the pull request as GitHub reports
//          it when the merge proof is off (the head the card asked about, a mergeable PR).
// Layer: Pure domain logic (no I/O)
// Exports: SHIP_WINDOW_MS, SHIP_CARD_OPTION_ID, MERGE_CARD_OPTION_ID, MERGE_CARD_DISMISS_ID,
//          SHIP_CARD_WAITING_NOTE,
//          withinShipWindow, shipCandidate, shipReadiness, pullRequestTextFor, shipCardId,
//          shipCardFor, mergeCardId, mergeCardFor, mergeCardDue, decideDirectMerge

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

/** A task that settled longer ago than this is history: Synara no longer asks about it. */
export const SHIP_WINDOW_MS = 60 * 60_000;
/** Yes on a ship card; its "not-now" is the merge card's dismiss id. */
export const SHIP_CARD_OPTION_ID = "ship";
/** The answers of a merge card. "not-now" is one of the service's dismiss ids. */
export const MERGE_CARD_OPTION_ID = "merge";
export const MERGE_CARD_DISMISS_ID = "not-now";
/**
 * The task's observed note while its ship card waits. The card already asks: the mate must not
 * ask again in text, and a "yes" typed in the chat never stands in for the card's Yes now.
 */
export const SHIP_CARD_WAITING_NOTE =
  "a card in your chat asks the user whether to open it, with Not now and Yes now; do not ask again in text, only their Yes now on that card opens it";

/** Settled without failing: the worker finished its turn (idle) or the Hub accepted it. */
const SHIPPABLE_STATES: ReadonlySet<HubWorkState> = new Set(["idle", "completed"]);
const PR_BODY_RESULT_MAX = 4_000;

/** Settled without failing, recently enough for Synara to ship it or ask about its merge. */
export function withinShipWindow(input: {
  readonly state: HubWorkState;
  readonly updatedAt: string;
  readonly nowMs: number;
}): boolean {
  if (!SHIPPABLE_STATES.has(input.state)) return false;
  const settledAt = Date.parse(input.updatedAt);
  return Number.isFinite(settledAt) && input.nowMs - settledAt <= SHIP_WINDOW_MS;
}

/** Why a task is not shipped. `retry` ones may change on a later sweep; the rest are final. */
export type ShipCandidate =
  | { readonly ship: true }
  | { readonly ship: false; readonly reason: string; readonly retry: boolean };

/**
 * Whether a task is worth reading the git state of: settled without failing, recent, with a
 * worktree branch and no pull request yet, and no turn running in its chat. A task the user
 * asks about explicitly is no longer held to the automatic window. This never grants approval.
 */
export function shipCandidate(input: {
  readonly state: HubWorkState;
  readonly updatedAt: string;
  readonly nowMs: number;
  readonly requested?: boolean;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly hasPullRequest: boolean;
  readonly turnRunning: boolean;
  /** The task chat's last turn ended on its own; one the user stopped, or that failed, did not. */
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
  // A stopped task can leave committed, unfinished work in a clean worktree: never published.
  // It may still finish if the user resumes it.
  if (!input.lastTurnCompleted) {
    return { ship: false, reason: "its last turn did not complete", retry: true };
  }
  return { ship: true };
}

/** The worktree as git reports it, read just before shipping. */
export interface ShipGitState {
  readonly isRepo: boolean;
  readonly branch: string | null;
  /** The branch the task's thread records; a worktree on another branch is left alone. */
  readonly threadBranch: string;
  readonly isDefaultBranch: boolean;
  /** `origin/<branch>`-style upstream, or null when the branch was never pushed. */
  readonly upstreamRef: string | null;
  readonly hasRemote: boolean;
  readonly hasWorkingTreeChanges: boolean;
  /** Commits ahead of the upstream, or of the base when there is no upstream. */
  readonly aheadCount: number;
  /** The GitHub CLI answered (installed and signed in). */
  readonly githubReady: boolean;
}

export type ShipReadiness =
  | { readonly ready: true }
  | {
      readonly ready: false;
      readonly reason: string;
      /** Worth telling the mate (it explains why no pull request exists); else only logged. */
      readonly notable: boolean;
    };

/**
 * Whether pushing the branch and opening its pull request is safe and useful now. Never the
 * default branch, never a branch whose upstream is another branch (a push would land there),
 * never with uncommitted work left out, and only with commits to show.
 */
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

/** `origin/fix-picker` for branch `fix-picker`; any remote name. */
function upstreamIsOwnBranch(upstreamRef: string, branch: string): boolean {
  const slash = upstreamRef.indexOf("/");
  return slash > 0 && upstreamRef.slice(slash + 1) === branch;
}

/** The pull request's title and body: the task's own title and result, no model call. */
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

/** One ship card per task thread. */
export function shipCardId(taskThreadId: string): string {
  return `mates:card:ship:${taskThreadId}`;
}

/**
 * "Open a pull request for fix-picker in synara?" with Not now and Yes now. Synara pushes the
 * branch and opens the pull request only on Yes now; the merge card follows. The answers are
 * the card's structured options: a mate's text never stands in for them.
 */
export function shipCardFor(input: {
  readonly taskId: string;
  readonly taskThreadId: ThreadId;
  readonly mateId: ProjectId;
  readonly branch: string;
  /** The project's name, shown with the branch; omitted when unknown. */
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

/** One merge card per task pull request. */
export function mergeCardId(taskThreadId: string, prNumber: number): string {
  return `mates:card:merge:${taskThreadId}:${prNumber}`;
}

/** Whether a task's pull request gets its merge question: open, not a draft, recent. */
export function mergeCardDue(input: {
  readonly state: HubWorkState;
  readonly updatedAt: string;
  readonly nowMs: number;
  readonly pr: Pick<OrchestrationThreadPullRequest, "state" | "isDraft"> | null;
}): boolean {
  if (!input.pr || !withinShipWindow(input)) return false;
  return input.pr.state === "open" && input.pr.isDraft !== true;
}

/** "Merge PR #12 into main?" with Yes, merge and Not now. */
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

/**
 * Yes on a merge card with the merge proof off: merge only the head the card asked about, and
 * only a pull request GitHub can merge (open, not a draft, no conflicts, not blocked or behind).
 * An unknown mergeability is left to GitHub, which refuses the merge itself.
 */
export function decideDirectMerge(input: {
  readonly cardHeadSha: string | null;
  /** The base the card asked about merging into; a retargeted pull request is asked again. */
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
