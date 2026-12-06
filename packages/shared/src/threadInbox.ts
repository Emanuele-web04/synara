import type { ThreadInboxAction, ThreadInboxReason, ThreadInboxState } from "@synara/contracts";

/**
 * Pure Inbox rules shared by the server (which derives a thread's state from durable
 * projection rows and ships it on the shell snapshot) and the web surface (which groups the
 * shipped states). No text is inspected: every decision below reads structured thread state.
 */

export interface ThreadInboxSignals {
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly hasActionableProposedPlan?: boolean | undefined;
  readonly pendingBackgroundTaskCount?: number | undefined;
  readonly interactionMode?: string | undefined;
  readonly session?: { readonly status: string } | null | undefined;
  readonly latestTurn?:
    | {
        readonly state: string;
        readonly startedAt?: string | null | undefined;
        readonly completedAt?: string | null | undefined;
      }
    | null
    | undefined;
  /** Current linked pull request, when the projection has one. */
  readonly lastKnownPr?: { readonly state: string; readonly number: number } | null | undefined;
  readonly updatedAt: string;
}

const ACTION_BY_REASON: Record<ThreadInboxReason, ThreadInboxAction> = {
  approval: "approve",
  question: "reply",
  plan: "open",
  failed: "open",
  completed: "open",
  "pull-request": "open",
  running: "none",
  idle: "none",
};

const WORKING_SESSION_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "starting",
  "connecting",
]);

function isoOr(value: string | null | undefined, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/**
 * The single reason that decides where a thread sits. Pending gates win over turn state (a
 * thread blocked on approval is not "running"), matching the sidebar status pill order.
 */
export function resolveThreadInboxReason(signals: ThreadInboxSignals): ThreadInboxReason {
  const sessionStatus = signals.session?.status ?? null;
  // A pending ask outlives its session: a dead runtime must not silence a request the user
  // still has to answer. The surface offers "open to answer" for it instead of an inline
  // approval, which only a live session can receive.
  if (signals.hasPendingApprovals) return "approval";
  if (signals.hasPendingUserInput) return "question";
  if (signals.hasActionableProposedPlan && signals.interactionMode === "plan") return "plan";

  const turnState = signals.latestTurn?.state ?? null;
  const isRunning =
    turnState === "running" ||
    (sessionStatus !== null && WORKING_SESSION_STATUSES.has(sessionStatus));
  if (isRunning) return "running";
  if ((signals.pendingBackgroundTaskCount ?? 0) > 0) return "running";

  if (turnState === "error" || sessionStatus === "error" || turnState === "interrupted") {
    return "failed";
  }
  if (turnState === "completed") {
    return signals.lastKnownPr?.state === "open" ? "pull-request" : "completed";
  }
  return "idle";
}

/** The instant the thread entered its current Inbox state. */
export function resolveThreadInboxSince(
  signals: ThreadInboxSignals,
  reason: ThreadInboxReason,
): string {
  const turn = signals.latestTurn;
  if (reason === "running") return isoOr(turn?.startedAt, signals.updatedAt);
  if (reason === "completed" || reason === "pull-request" || reason === "failed") {
    return isoOr(turn?.completedAt, signals.updatedAt);
  }
  return signals.updatedAt;
}

export function resolveThreadInboxState(signals: ThreadInboxSignals): ThreadInboxState {
  const reason = resolveThreadInboxReason(signals);
  return {
    reason,
    action: ACTION_BY_REASON[reason],
    since: resolveThreadInboxSince(signals, reason),
  };
}

export type ThreadInboxBucket = "needs-you" | "running" | "done" | "idle";

const NEEDS_YOU_REASONS: ReadonlySet<ThreadInboxReason> = new Set([
  "approval",
  "question",
  "plan",
  "failed",
]);

/** Reasons that always wait on the user, however long they have been waiting. */
const UNSETTLED_REASONS: ReadonlySet<ThreadInboxReason> = new Set(["approval", "question", "plan"]);

export function isNeedsYouReason(reason: ThreadInboxReason): boolean {
  return NEEDS_YOU_REASONS.has(reason);
}

/** The thread was opened at or after `since`, so the user has already seen this state. */
export function isThreadInboxSeen(
  since: string,
  lastVisitedAt: string | null | undefined,
): boolean {
  if (lastVisitedAt == null) return false;
  const sinceMs = Date.parse(since);
  const visitedAtMs = Date.parse(lastVisitedAt);
  return Number.isFinite(sinceMs) && Number.isFinite(visitedAtMs) && sinceMs <= visitedAtMs;
}

/**
 * Places one thread in a bucket. A finished thread is "done since last visit" only when its
 * completion is newer than the last time the user opened it; otherwise it is idle.
 */
export function threadInboxBucket(
  state: Pick<ThreadInboxState, "reason" | "since">,
  lastVisitedAt: string | null | undefined,
): ThreadInboxBucket {
  // An unanswered ask and a ready plan stay in Needs you however long they have waited.
  if (UNSETTLED_REASONS.has(state.reason)) return "needs-you";
  // A failure settles once the thread is opened after it: otherwise one bad turn would pin
  // the thread — and the badge — in Needs you forever.
  if (state.reason === "failed") {
    return isThreadInboxSeen(state.since, lastVisitedAt) ? "idle" : "needs-you";
  }
  if (state.reason === "running") return "running";
  // An open pull request is a result worth keeping in sight even after a visit.
  if (state.reason === "pull-request") return "done";
  if (state.reason === "completed") {
    return isThreadInboxSeen(state.since, lastVisitedAt) ? "idle" : "done";
  }
  return "idle";
}

export interface ThreadInboxEntry {
  readonly threadId: string;
  readonly state: ThreadInboxState;
  readonly lastVisitedAt?: string | null | undefined;
}

export interface ThreadInboxGroups<T extends ThreadInboxEntry> {
  readonly needsYou: readonly T[];
  readonly running: readonly T[];
  readonly done: readonly T[];
  readonly idle: readonly T[];
}

const REASON_ORDER: Record<ThreadInboxReason, number> = {
  approval: 0,
  question: 1,
  plan: 2,
  failed: 3,
  running: 4,
  "pull-request": 5,
  completed: 6,
  idle: 7,
};

const bySinceDesc = (left: ThreadInboxEntry, right: ThreadInboxEntry) =>
  (Date.parse(right.state.since) || 0) - (Date.parse(left.state.since) || 0) ||
  left.threadId.localeCompare(right.threadId);

/** Splits entries into the Inbox's four buckets; each thread lands in exactly one. */
export function groupThreadInboxEntries<T extends ThreadInboxEntry>(
  entries: readonly T[],
): ThreadInboxGroups<T> {
  const groups: Record<ThreadInboxBucket, T[]> = {
    "needs-you": [],
    running: [],
    done: [],
    idle: [],
  };
  for (const entry of entries) {
    groups[threadInboxBucket(entry.state, entry.lastVisitedAt)].push(entry);
  }
  groups["needs-you"].sort(
    (left, right) =>
      REASON_ORDER[left.state.reason] - REASON_ORDER[right.state.reason] ||
      bySinceDesc(left, right),
  );
  groups.running.sort(bySinceDesc);
  groups.done.sort(bySinceDesc);
  groups.idle.sort(bySinceDesc);
  return {
    needsYou: groups["needs-you"],
    running: groups.running,
    done: groups.done,
    idle: groups.idle,
  };
}
