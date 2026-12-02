// FILE: delegatedThreads.ts
// Purpose: Live state of the threads an agent created with synara_create_threads, read
//          from the sidebar summaries, so the transcript card, the Environment panel and
//          the composer capsule agree on what is running.
// Layer: Web presentation logic
// Exports: status/elapsed/count helpers and the creator's-threads selector

import type { ThreadId } from "@synara/contracts";

import { canSessionAnswerPendingRequests } from "../session-logic";
import type { AppState } from "../storeState";
import type { SidebarThreadSummary } from "../types";
import { resolveSubagentThreadStatusKind } from "./subagentPresentation";

export type DelegatedThreadStatus = "needsYou" | "running" | "failed" | "stopped" | "done";

/** Order of the counts in a summary line: what needs the reader first. */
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

/**
 * A created thread's state, or null while it is unknown: not loaded here (another
 * computer's thread) or not started yet. A request its session can still answer wins,
 * so a blocked thread reads as waiting on the reader, not as running.
 */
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

/** The latest turn's span: it ends now while the thread is active, at completion after. */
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

/** How long the latest turn has run, or ran: live while active, fixed once it settled. */
export function delegatedThreadElapsedMs(
  thread: DelegatedThreadTiming,
  nowMs: number,
): number | null {
  const span = delegatedThreadSpan(thread, nowMs);
  return span ? span.endMs - span.startMs : null;
}

/** From the first thread's start to the last one's end, or to now while any is active. */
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

/** Non-zero counts per status, in {@link DELEGATED_THREAD_STATUS_ORDER}. */
export function countDelegatedThreadStatuses(
  statuses: ReadonlyArray<DelegatedThreadStatus | null>,
): DelegatedThreadStatusCount[] {
  return DELEGATED_THREAD_STATUS_ORDER.flatMap((status) => {
    const count = statuses.filter((entry) => entry === status).length;
    return count > 0 ? [{ status, count }] : [];
  });
}

const EMPTY_SUMMARIES: ReadonlyArray<SidebarThreadSummary> = Object.freeze([]);

/**
 * Threads `creatorThreadId` created with synara_create_threads, oldest first, archived
 * ones left out. Reruns only when the summaries change identity, and returns the same
 * array while its threads keep theirs.
 */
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
