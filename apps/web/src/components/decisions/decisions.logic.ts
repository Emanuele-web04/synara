// FILE: decisions.logic.ts
// Purpose: Builds the Decisions surface's cards from the server-derived inbox state on each
//          thread summary, then groups them as Needs you / Running / Done since last visit /
//          Idle. No status text is parsed: the reason comes from the server (or, on older
//          servers, the same structured fields through the shared resolver).
// Layer: Web decisions logic
// Exports: DecisionCard, DecisionGroups, resolveInboxStateForThread, buildDecisionGroups,
//          countNeedsYou

import type { ThreadInboxState } from "@synara/contracts";
import {
  groupThreadInboxEntries,
  resolveThreadInboxState,
  threadInboxBucket,
  type ThreadInboxBucket,
  type ThreadInboxEntry,
} from "@synara/shared/threadInbox";

import type { SidebarThreadSummary } from "../../types";
import { canSessionAnswerPendingRequests } from "~/session-logic";

export interface DecisionCard {
  readonly thread: SidebarThreadSummary;
  readonly bucket: ThreadInboxBucket;
  readonly state: ThreadInboxState;
  /** The one action the card leads with, from the state's `action`. */
  readonly primaryAction: ThreadInboxState["action"];
  /** Results can be dismissed (marked read); an open ask cannot be dismissed away. */
  readonly canDismiss: boolean;
  /** A dead session cannot receive an answer, so its ask opens the thread instead. */
  readonly canAnswer: boolean;
}

export interface DecisionGroups {
  readonly needsYou: readonly DecisionCard[];
  readonly running: readonly DecisionCard[];
  readonly done: readonly DecisionCard[];
  readonly idle: readonly DecisionCard[];
}

/**
 * A thread's server inbox state, or the same rules applied to the fields an older server
 * still sends. Both paths read structured state only.
 */
export function resolveInboxStateForThread(thread: SidebarThreadSummary): ThreadInboxState {
  if (thread.inboxState) return thread.inboxState;
  return resolveThreadInboxState({
    hasPendingApprovals: thread.hasPendingApprovals,
    hasPendingUserInput: thread.hasPendingUserInput,
    hasActionableProposedPlan: thread.hasActionableProposedPlan,
    pendingBackgroundTaskCount: thread.pendingBackgroundWorkCount,
    interactionMode: thread.interactionMode,
    session: thread.session,
    latestTurn: thread.latestTurn,
    lastKnownPr: thread.lastKnownPr,
    updatedAt: thread.updatedAt ?? thread.createdAt,
  });
}

/** Threads the surface may list: not archived, not snoozed away. */
export function isDecisionThread(thread: SidebarThreadSummary): boolean {
  return thread.archivedAt == null && thread.snoozedUntil == null;
}

interface Entry extends ThreadInboxEntry {
  readonly thread: SidebarThreadSummary;
}

export function buildDecisionGroups(threads: readonly SidebarThreadSummary[]): DecisionGroups {
  const entries: Entry[] = [];
  for (const thread of threads) {
    if (!isDecisionThread(thread)) continue;
    entries.push({
      threadId: thread.id,
      thread,
      state: resolveInboxStateForThread(thread),
      lastVisitedAt: thread.lastVisitedAt ?? null,
    });
  }
  const groups = groupThreadInboxEntries(entries);
  const cards = new Map<string, DecisionCard>();
  const card = (entry: Entry, bucket: ThreadInboxBucket): DecisionCard => {
    const existing = cards.get(entry.threadId);
    if (existing) return existing;
    const canAnswer = canSessionAnswerPendingRequests(entry.thread.session);
    const next: DecisionCard = {
      thread: entry.thread,
      bucket,
      state: entry.state,
      primaryAction: canAnswer ? entry.state.action : "open",
      canAnswer,
      canDismiss:
        entry.state.reason === "completed" ||
        entry.state.reason === "pull-request" ||
        entry.state.reason === "failed",
    };
    cards.set(entry.threadId, next);
    return next;
  };
  return {
    needsYou: groups.needsYou.map((entry) => card(entry, "needs-you")),
    running: groups.running.map((entry) => card(entry, "running")),
    done: groups.done.map((entry) => card(entry, "done")),
    idle: groups.idle.map((entry) => card(entry, "idle")),
  };
}

export function countNeedsYou(groups: DecisionGroups): number {
  return groups.needsYou.length;
}

/**
 * The rail badge's count: threads that need the user, minus the one already open. Reads the
 * same server-derived state the surface groups, so the badge cannot point at a missing card.
 */
export function countNeedsYouThreads(
  threads: readonly SidebarThreadSummary[],
  activeThreadId: string | null,
): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.id === activeThreadId || !isDecisionThread(thread)) continue;
    const state = resolveInboxStateForThread(thread);
    if (threadInboxBucket(state, thread.lastVisitedAt ?? null) === "needs-you") count += 1;
  }
  return count;
}
