/**
 * The five buckets `resolveGroupThreadState` can return. "landing" exists only
 * as a label: no read model exposes PR review/queue state yet, so an
 * approved-but-unmerged PR cannot be distinguished from an open one here.
 */
export type GroupThreadSectionId = "waiting" | "working" | "review" | "idle" | "resolved";
export type GroupThreadStateId = GroupThreadSectionId | "landing";

export const GROUP_THREAD_STATES: readonly GroupThreadSectionId[] = [
  "waiting",
  "working",
  "review",
  "idle",
  "resolved",
];

export const GROUP_THREAD_STATE_LABELS: Record<GroupThreadStateId, string> = {
  waiting: "Waiting on you",
  working: "Working",
  review: "Ready for review",
  landing: "Landing",
  idle: "Idle",
  resolved: "Resolved",
};

export function groupThreadStateLabel(state: GroupThreadStateId): string {
  return GROUP_THREAD_STATE_LABELS[state];
}

export interface GroupThreadSessionView {
  readonly status: string;
  readonly orchestrationStatus?: string | undefined;
  readonly activeTurnId?: string | null | undefined;
}

export interface GroupThreadLatestTurnView {
  readonly state: string;
  readonly startedAt?: string | null | undefined;
  readonly completedAt?: string | null | undefined;
}

export interface GroupThreadStateThread {
  readonly archivedAt?: string | null | undefined;
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly hasLiveTailWork?: boolean | undefined;
  readonly needsYou?: boolean | undefined;
  readonly session?: GroupThreadSessionView | null | undefined;
  readonly latestTurn?: GroupThreadLatestTurnView | null | undefined;
}

function resolveGroupSessionStatus(session: GroupThreadSessionView): string {
  return session.orchestrationStatus ?? session.status;
}

/**
 * Pending approval / user-input requests are only actionable while the session
 * that raised them can still receive the answer. Closed, stopped, or errored
 * sessions can't — their stale pending flags must not keep a thread "waiting".
 * A thread with no session yet keeps the request actionable: the flag can
 * arrive ahead of the session snapshot.
 */
export function canSessionAnswerPendingRequests(
  session: GroupThreadSessionView | null | undefined,
): boolean {
  if (session == null) {
    return true;
  }
  return !(
    session.status === "closed" ||
    session.status === "error" ||
    session.status === "stopped" ||
    session.orchestrationStatus === "stopped" ||
    session.orchestrationStatus === "error" ||
    session.orchestrationStatus === "closed"
  );
}

export function isLatestTurnSettled(
  latestTurn: GroupThreadLatestTurnView | null | undefined,
  session: GroupThreadSessionView | null | undefined,
): boolean {
  if (!latestTurn?.startedAt) return false;
  if (!latestTurn.completedAt) return false;
  if (latestTurn.state === "interrupted" || latestTurn.state === "error") {
    return true;
  }
  if (session == null) return true;
  if (resolveGroupSessionStatus(session) === "running") return false;
  return true;
}

export function hasLiveLatestTurn(
  latestTurn: GroupThreadLatestTurnView | null | undefined,
  session: GroupThreadSessionView | null | undefined,
): boolean {
  if (!latestTurn?.startedAt) {
    return false;
  }
  return !isLatestTurnSettled(latestTurn, session);
}

export function threadHasInFlightTurn(thread: {
  readonly session: GroupThreadSessionView | null | undefined;
  readonly latestTurn: Pick<GroupThreadLatestTurnView, "state"> | null | undefined;
}): boolean {
  const session = thread.session ?? null;
  const status = session === null ? null : resolveGroupSessionStatus(session);
  return (
    (status !== "error" && session?.activeTurnId != null) ||
    status === "starting" ||
    status === "running" ||
    thread.latestTurn?.state === "running"
  );
}

export function isThreadActivelyWorking(thread: {
  readonly hasLiveTailWork?: boolean | undefined;
  readonly session?: GroupThreadSessionView | null | undefined;
  readonly latestTurn?: GroupThreadLatestTurnView | null | undefined;
}): boolean {
  if (thread.hasLiveTailWork === true) {
    return true;
  }
  const session = thread.session ?? null;
  return (
    session != null &&
    resolveGroupSessionStatus(session) === "running" &&
    (thread.latestTurn == null || hasLiveLatestTurn(thread.latestTurn, session))
  );
}

function isGroupThreadErrored(thread: GroupThreadStateThread): boolean {
  return (
    (thread.session != null && resolveGroupSessionStatus(thread.session) === "error") ||
    (thread.latestTurn?.state === "error" &&
      isLatestTurnSettled(thread.latestTurn, thread.session ?? null))
  );
}

/**
 * A thread needs the user: a live approval/input request, or a failed
 * session/turn. Archived threads and dead sessions can't receive an answer,
 * so their stale pending flags never surface — this is the same masking
 * `resolveThreadStatusPill` applies.
 */
export function groupThreadNeedsAttention(thread: GroupThreadStateThread): boolean {
  if (thread.archivedAt != null) {
    return false;
  }
  if (isGroupThreadErrored(thread)) {
    return true;
  }
  if (thread.needsYou === true) {
    return true;
  }
  const session = thread.session ?? null;
  return (
    canSessionAnswerPendingRequests(session) === true &&
    (thread.hasPendingApprovals === true || thread.hasPendingUserInput === true)
  );
}

export type GroupCoordinatorStatusId = "unconfigured" | "idle" | "running" | "paused" | "stopped";

/**
 * The coordinator row is driven by live thread state (same inputs the sidebar
 * uses) so it reads "running" while a turn is actually in flight — the goal
 * lifecycle alone cannot distinguish "watching" from "idle". Goal pause/stop
 * still wins over liveness: a paused group must not report its coordinator as
 * running. Pending approvals and user-input requests count as running because
 * the coordinator's turn is still in flight, waiting on an answer it can
 * receive. An active goal alone is not evidence of a live turn.
 */
export function resolveGroupCoordinatorStatus(input: {
  readonly configured: boolean;
  readonly hubPaused?: boolean;
  readonly goalStatus?: string | null | undefined;
  readonly thread?: GroupThreadStateThread | null | undefined;
}): GroupCoordinatorStatusId {
  if (!input.configured) {
    return "unconfigured";
  }
  if (input.hubPaused || input.goalStatus === "paused") {
    return "paused";
  }
  if (input.goalStatus === "stopped" || input.goalStatus === "cancelled") {
    return "stopped";
  }
  const thread = input.thread ?? null;
  if (thread === null || thread.archivedAt != null) {
    return "idle";
  }
  const session = thread.session ?? null;
  const pendingRequest =
    canSessionAnswerPendingRequests(session) === true &&
    (thread.hasPendingApprovals === true || thread.hasPendingUserInput === true);
  if (
    pendingRequest ||
    isThreadActivelyWorking(thread) ||
    (session != null &&
      (resolveGroupSessionStatus(session) === "connecting" ||
        resolveGroupSessionStatus(session) === "starting"))
  ) {
    return "running";
  }
  return "idle";
}

export function resolveGroupThreadState(input: {
  readonly thread: GroupThreadStateThread;
  readonly task: {
    readonly status: string;
    readonly archivedAt?: string | null | undefined;
  } | null;
  readonly indexArchived: boolean;
  readonly pullRequest: { readonly state: string; readonly isDraft?: boolean | undefined } | null;
}): GroupThreadSectionId {
  const { thread, task } = input;
  if (thread.archivedAt != null || input.indexArchived) return "resolved";
  const session = thread.session ?? null;
  const taskFinished =
    task?.archivedAt != null || task?.status === "done" || task?.status === "cancelled";
  const needsAttention = taskFinished
    ? canSessionAnswerPendingRequests(session) === true &&
      (thread.hasPendingApprovals === true || thread.hasPendingUserInput === true)
    : groupThreadNeedsAttention(thread);
  if (needsAttention) return "waiting";
  if (
    isThreadActivelyWorking(thread) ||
    (session != null &&
      (resolveGroupSessionStatus(session) === "connecting" ||
        resolveGroupSessionStatus(session) === "starting"))
  ) {
    return "working";
  }
  if (taskFinished) return "resolved";
  const pullRequest = input.pullRequest;
  if (pullRequest?.state === "open" && pullRequest.isDraft !== true) {
    return "review";
  }
  if (pullRequest !== null && pullRequest.state !== "open") {
    return "resolved";
  }
  return "idle";
}
