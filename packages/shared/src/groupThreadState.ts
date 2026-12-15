/** "landing" is only a label: no read model exposes PR review/queue state, so approved-but-unmerged can't be told from open. */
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

/** Web `ThreadSession.status` is a display phase; the orchestration status is authoritative, so prefer its vocabulary when present. */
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

/** Stale pending flags on closed, stopped or errored sessions must not keep a thread waiting; with no session yet the flag may arrive first. */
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

/** A runtime error can retain the failed turn id, so an errored session's activeTurnId is stale. */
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

/** Goal pause/stop beats liveness and an active goal alone is no live turn; pending requests count as running since the turn is in flight. */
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

/**
 * Live-state bucket for one group thread, derived from the same inputs the
 * sidebar uses (pending request flags, session status, latest turn) plus the
 * group's task and PR data. Thread archive wins over stale flags. A live request
 * takes precedence over a historical task outcome; an open non-draft PR only counts as "review" once the
 * thread is not still producing work, and a merged/closed PR resolves the
 * thread. A "starting" session counts the same as "connecting".
 */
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
