import type { ThreadId } from "@synara/contracts";

import { canSessionAnswerPendingRequests } from "../session-logic";
import type { AppState } from "../storeState";
import type { SidebarThreadSummary } from "../types";
import { resolveSubagentThreadStatusKind } from "./subagentPresentation";

export type DelegatedThreadStatus = "needsYou" | "running" | "failed" | "stopped" | "done";

export const DELEGATED_THREAD_STATUS_ORDER: ReadonlyArray<DelegatedThreadStatus> = [
  "needsYou",
  "running",
  "failed",
  "stopped",
  "done",
];

type DelegatedThreadStatusSource = Pick<
  SidebarThreadSummary,
  "session" | "latestTurn" | "hasLiveTailWork" | "hasPendingApprovals" | "hasPendingUserInput"
>;

export function resolveDelegatedThreadStatus(
  thread: DelegatedThreadStatusSource | undefined,
): DelegatedThreadStatus | null {
  if (!thread) return null;
  if (
    (thread.hasPendingApprovals || thread.hasPendingUserInput) &&
    canSessionAnswerPendingRequests(thread.session)
  ) {
    return "needsYou";
  }
  switch (resolveSubagentThreadStatusKind(thread)) {
    case "running":
    case "queued":
      return "running";
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    case "completed":
      return "done";
    default:
      return null;
  }
}

export function isDelegatedThreadActive(status: DelegatedThreadStatus | null): boolean {
  return status === "running" || status === "needsYou";
}

export interface DelegatedThreadTiming {
  readonly summary: Pick<SidebarThreadSummary, "latestTurn"> | undefined;
  readonly status: DelegatedThreadStatus | null;
}

function delegatedThreadSpan(
  { summary, status }: DelegatedThreadTiming,
  nowMs: number,
): { readonly startMs: number; readonly endMs: number } | null {
  const turn = summary?.latestTurn;
  if (!turn || status === null) return null;
  const startMs = Date.parse(turn.startedAt ?? turn.requestedAt);
  const endMs = isDelegatedThreadActive(status)
    ? nowMs
    : turn.completedAt
      ? Date.parse(turn.completedAt)
      : Number.NaN;
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  return { startMs, endMs: Math.max(startMs, endMs) };
}

export function delegatedThreadElapsedMs(
  thread: DelegatedThreadTiming,
  nowMs: number,
): number | null {
  const span = delegatedThreadSpan(thread, nowMs);
  return span ? span.endMs - span.startMs : null;
}

export function delegatedWaveElapsedMs(
  threads: ReadonlyArray<DelegatedThreadTiming>,
  nowMs: number,
): number | null {
  let startMs = Number.POSITIVE_INFINITY;
  let endMs = Number.NEGATIVE_INFINITY;
  for (const thread of threads) {
    const span = delegatedThreadSpan(thread, nowMs);
    if (!span) continue;
    startMs = Math.min(startMs, span.startMs);
    endMs = Math.max(endMs, span.endMs);
  }
  return Number.isFinite(startMs) ? endMs - startMs : null;
}

export interface DelegatedThreadStatusCount {
  readonly status: DelegatedThreadStatus;
  readonly count: number;
}

export function countDelegatedThreadStatuses(
  statuses: ReadonlyArray<DelegatedThreadStatus | null>,
): DelegatedThreadStatusCount[] {
  return DELEGATED_THREAD_STATUS_ORDER.flatMap((status) => {
    const count = statuses.filter((entry) => entry === status).length;
    return count > 0 ? [{ status, count }] : [];
  });
}

const EMPTY_SUMMARIES: ReadonlyArray<SidebarThreadSummary> = Object.freeze([]);

export function createDelegatedThreadsSelector(creatorThreadId: ThreadId | null) {
  let previousSummaries: AppState["sidebarThreadSummaryById"] | undefined;
  let previousResult = EMPTY_SUMMARIES;

  return (state: AppState): ReadonlyArray<SidebarThreadSummary> => {
    if (!creatorThreadId) return EMPTY_SUMMARIES;
    if (state.sidebarThreadSummaryById === previousSummaries) return previousResult;
    previousSummaries = state.sidebarThreadSummaryById;
    const next = Object.values(previousSummaries)
      .filter(
        (summary) =>
          summary.creationSource === "synara_mcp" &&
          summary.sourceThreadId === creatorThreadId &&
          !summary.archivedAt,
      )
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const unchanged =
      next.length === previousResult.length &&
      next.every((summary, index) => summary === previousResult[index]);
    if (!unchanged) previousResult = next.length > 0 ? next : EMPTY_SUMMARIES;
    return previousResult;
  };
}
