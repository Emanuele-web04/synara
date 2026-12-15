import type { OrchestrationSessionStatus } from "@synara/contracts";

export type KanbanColumnV2Key = "draft" | "inProgress" | "awaitingYou" | "done";

export const KANBAN_COLUMN_V2_LABELS: Record<KanbanColumnV2Key, string> = {
  draft: "Draft",
  inProgress: "In Progress",
  awaitingYou: "Awaiting you",
  done: "Done",
};

export type KanbanAttentionFlag =
  | "failed"
  | "stuck"
  | "awaiting-approval"
  | "awaiting-input"
  | "needs-review";

export const KANBAN_ATTENTION_LABELS: Record<KanbanAttentionFlag, string> = {
  failed: "Failed",
  stuck: "Stuck",
  "awaiting-approval": "Awaiting approval",
  "awaiting-input": "Awaiting your input",
  "needs-review": "Needs review",
};

export interface KanbanThreadDerivationInput {
  latestTurn: {
    state: "running" | "interrupted" | "completed" | "error";
    startedAt: string | null;
    completedAt: string | null;
  } | null;
  session: {
    status: OrchestrationSessionStatus;
    updatedAt: string;
    lastError?: string | null;
  } | null;
  /** Heartbeat is the latest of these and session.updatedAt, so a quiet turn never reads stale when a projection freezes updatedAt. */
  threadUpdatedAt?: string | null;
  lastActivityTimestampMs?: number | null;
  hasPendingApprovals?: boolean;
  hasPendingUserInput?: boolean;
  hasLiveTailWork?: boolean;
}

export const KANBAN_STUCK_WARN_MS = 20 * 60_000;
export const KANBAN_STUCK_HARD_MS = 40 * 60_000;

export type KanbanAwaitingYouReason = "pending-approval" | "pending-input" | "failed" | "stuck";

/** OrchestrationSessionStatus has no "closed": stopped and error are terminal, while idle is live but unstarted and can still answer. */
const SESSION_ANSWER_UNANSWERABLE: ReadonlySet<OrchestrationSessionStatus> = new Set([
  "stopped",
  "error",
]);

function canSessionAnswerPendingRequests(session: KanbanThreadDerivationInput["session"]): boolean {
  if (!session) {
    return true;
  }
  return !SESSION_ANSWER_UNANSWERABLE.has(session.status);
}

export function isKanbanTurnSettled(
  t: Pick<KanbanThreadDerivationInput, "latestTurn" | "session">,
): boolean {
  const turn = t.latestTurn;
  if (!turn?.startedAt) {
    return false;
  }
  if (!turn.completedAt) {
    return false;
  }
  if (turn.state === "interrupted" || turn.state === "error") {
    return true;
  }
  if (!t.session) {
    return true;
  }
  if (t.session.status === "running") {
    return false;
  }
  return true;
}

export function hasKanbanLiveLatestTurn(
  t: Pick<KanbanThreadDerivationInput, "latestTurn" | "session">,
): boolean {
  if (!t.latestTurn?.startedAt) {
    return false;
  }
  return !isKanbanTurnSettled(t);
}

export function hasKanbanLiveWork(t: KanbanThreadDerivationInput): boolean {
  const canAnswerPending = canSessionAnswerPendingRequests(t.session);
  if ((t.hasPendingApprovals === true || t.hasPendingUserInput === true) && canAnswerPending) {
    return true;
  }
  if (t.hasLiveTailWork === true) {
    return true;
  }
  if (t.latestTurn?.state === "running") {
    return true;
  }
  if (hasKanbanLiveLatestTurn(t)) {
    return true;
  }
  const status = t.session?.status;
  if (status === "starting" || status === "running") {
    return true;
  }
  return false;
}

export function kanbanHeartbeatTimestampMs(
  t: Pick<KanbanThreadDerivationInput, "session" | "threadUpdatedAt" | "lastActivityTimestampMs">,
): number | null {
  const sessionObservedAt = t.session ? Date.parse(t.session.updatedAt) : Number.NaN;
  const threadObservedAt = Date.parse(t.threadUpdatedAt ?? "");
  const activityObservedAt =
    typeof t.lastActivityTimestampMs === "number" && Number.isFinite(t.lastActivityTimestampMs)
      ? t.lastActivityTimestampMs
      : Number.NaN;
  const observedAt = Math.max(
    Number.isFinite(sessionObservedAt) ? sessionObservedAt : Number.NEGATIVE_INFINITY,
    Number.isFinite(threadObservedAt) ? threadObservedAt : Number.NEGATIVE_INFINITY,
    Number.isFinite(activityObservedAt) ? activityObservedAt : Number.NEGATIVE_INFINITY,
  );
  return Number.isFinite(observedAt) ? observedAt : null;
}

type HeartbeatInput = Pick<
  KanbanThreadDerivationInput,
  "session" | "threadUpdatedAt" | "lastActivityTimestampMs"
>;

function heartbeatAgeMs(t: HeartbeatInput, opts: { now: number }): number | null {
  const heartbeat = kanbanHeartbeatTimestampMs(t);
  return heartbeat !== null ? Math.max(0, opts.now - heartbeat) : null;
}

function isHardStuck(t: HeartbeatInput, opts: { now: number }): boolean {
  const ageMs = heartbeatAgeMs(t, opts);
  return ageMs !== null && ageMs >= KANBAN_STUCK_HARD_MS;
}

function isWarnStuck(t: HeartbeatInput, opts: { now: number }): boolean {
  const ageMs = heartbeatAgeMs(t, opts);
  return ageMs !== null && ageMs >= KANBAN_STUCK_WARN_MS;
}

export function deriveKanbanAwaitingYouReason(
  t: KanbanThreadDerivationInput,
  opts: { now: number },
): KanbanAwaitingYouReason | null {
  // Failed beats actionable pending: a pending flag on an errored turn or session must read as failed, not awaiting approval.
  if (t.latestTurn?.state === "error") {
    return "failed";
  }
  if (t.session?.status === "error" || (t.session?.lastError ?? null) != null) {
    return "failed";
  }
  const canAnswerPending = canSessionAnswerPendingRequests(t.session);
  if (canAnswerPending) {
    if (t.hasPendingApprovals === true) {
      return "pending-approval";
    }
    if (t.hasPendingUserInput === true) {
      return "pending-input";
    }
  }
  if (hasKanbanLiveWork(t) && isHardStuck(t, opts)) {
    return "stuck";
  }
  return null;
}

export function deriveKanbanColumnV2(
  t: KanbanThreadDerivationInput,
  opts?: { now?: number },
): KanbanColumnV2Key {
  if (opts?.now !== undefined) {
    const reason = deriveKanbanAwaitingYouReason(t, { now: opts.now });
    if (reason !== null) {
      return "awaitingYou";
    }
  }
  if (hasKanbanLiveWork(t)) {
    return "inProgress";
  }
  if (!t.latestTurn) {
    return "draft";
  }
  return "done";
}

export function deriveKanbanAttention(
  t: KanbanThreadDerivationInput,
  opts: { now: number; needsReview?: boolean },
): KanbanAttentionFlag[] {
  const flags: KanbanAttentionFlag[] = [];
  const reason = deriveKanbanAwaitingYouReason(t, opts);
  if (reason === "pending-approval") {
    flags.push("awaiting-approval");
  } else if (reason === "pending-input") {
    flags.push("awaiting-input");
  } else if (reason === "failed") {
    flags.push("failed");
  } else if (reason === "stuck") {
    flags.push("stuck");
  }
  // Hard-stuck is already carried by the awaiting-you reason flag, so do not push "stuck" twice.
  if (hasKanbanLiveWork(t) && isWarnStuck(t, opts) && reason !== "stuck") {
    flags.push("stuck");
  }
  if (opts.needsReview === true) {
    flags.push("needs-review");
  }
  return flags;
}
