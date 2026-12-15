import type { InboxDayRange, InboxSlotId, InboxTimeRange } from "@synara/shared/inboxDay";
export { resolveInboxDay, recapInputForRange } from "@synara/shared/inboxDay";
export type {
  InboxDay,
  InboxDayRange,
  InboxSlot,
  InboxSlotId,
  InboxTimeRange,
} from "@synara/shared/inboxDay";
// FILE: inbox.logic.ts
// Purpose: Pure rules for the Inbox page: the working day, its hours and its morning/
//          afternoon/evening slots, the recap per slot, the threads that need the user, and
//          the triage feed (Beta) built on the same rules.
// Layer: Web inbox logic
// Exports: resolveInboxDay, recapInputForRange, summarizeInboxSlots, sumRecapBefore,
//          compareWithYesterday, modelIconProvider, collectNeedsYouItems,
//          countNeedsYouActions, groupInboxThreads, isAgentStartedThread,
//          buildInboxTriageFeed, InboxFeedItem, selectInboxTasks

import type { ProviderKind, StatsGetRecapResult, ThreadId } from "@synara/contracts";

import type { SidebarThreadSummary } from "../../types";
import { hasUnseenCompletion, resolveThreadStatusPill } from "../Sidebar.logic";
import { isActivityThread, isThreadRunningForActivity } from "../SidebarActivityView.logic";
import {
  buildTaskSections,
  NEEDS_APPROVAL_DETAIL,
  toLocalDueDate,
  type TaskRowModel,
  type TaskStatusKind,
} from "../tasks/tasks.logic";

type RecapBucket = StatsGetRecapResult["slots"][number];

export function recapTokens(bucket: Pick<RecapBucket, "tokens">): number {
  return bucket.tokens.user + bucket.tokens.automation + bucket.tokens.agent;
}

/** The recap's hourly buckets by start time, so an hour finds its own bucket. */
export function recapBucketsByStart(recap: StatsGetRecapResult): ReadonlyMap<number, RecapBucket> {
  return new Map(recap.slots.map((bucket) => [Date.parse(bucket.from), bucket]));
}

export interface InboxSlotSummary {
  readonly id: InboxSlotId;
  readonly label: string;
  readonly status: "done" | "now";
  readonly prompts: number;
  readonly turns: number;
  readonly tokens: number;
  readonly agentWorkMs: number;
  /** Tokens per hour inside the slot, in order; hours that have not started are `future`. */
  readonly hours: readonly {
    readonly fromMs: number;
    readonly tokens: number;
    readonly future: boolean;
  }[];
}

/**
 * The slots worth showing: the one in progress, plus earlier ones that had any activity.
 * Slots that have not started yet never show; an idle past slot says nothing.
 */
export function summarizeInboxSlots(
  recap: StatsGetRecapResult,
  day: InboxDayRange,
  nowMs: number,
): InboxSlotSummary[] {
  const bucketByStart = recapBucketsByStart(recap);
  const summaries: InboxSlotSummary[] = [];
  for (const slot of day.slots) {
    if (slot.fromMs > nowMs) continue;
    const slotHours = day.hours.flatMap((hour) => {
      const bucket = bucketByStart.get(hour.fromMs);
      return bucket && hour.fromMs >= slot.fromMs && hour.fromMs < slot.toMs
        ? [{ bucket, fromMs: hour.fromMs, future: hour.fromMs > nowMs }]
        : [];
    });
    const buckets = slotHours.map((hour) => hour.bucket);
    const summary: InboxSlotSummary = {
      id: slot.id,
      label: slot.label,
      status: nowMs < slot.toMs ? "now" : "done",
      prompts: buckets.reduce((sum, bucket) => sum + bucket.prompts, 0),
      turns: buckets.reduce((sum, bucket) => sum + bucket.turns, 0),
      tokens: buckets.reduce((sum, bucket) => sum + recapTokens(bucket), 0),
      agentWorkMs: buckets.reduce((sum, bucket) => sum + bucket.agentWorkMs, 0),
      hours: slotHours.map((hour) => ({
        fromMs: hour.fromMs,
        tokens: recapTokens(hour.bucket),
        future: hour.future,
      })),
    };
    // Agent time counts: a turn that started earlier can keep a slot busy on its own.
    const idle =
      summary.prompts === 0 &&
      summary.turns === 0 &&
      summary.tokens === 0 &&
      summary.agentWorkMs === 0;
    if (summary.status === "now" || !idle) summaries.push(summary);
  }
  return summaries;
}

export interface RecapTotals {
  readonly prompts: number;
  readonly turns: number;
  readonly tokens: number;
  readonly agentWorkMs: number;
}

/** The comparison cutoff for the same local clock time on the previous day. */
export function previousDayCutoffMs(asOfMs: number): number {
  const previous = new Date(asOfMs);
  previous.setDate(previous.getDate() - 1);
  return previous.getTime();
}

/**
 * A day's additive totals up to `cutoffMs` (the hour holding the cutoff counts
 * pro rata), so the morning is compared with yesterday's morning, not all of yesterday.
 */
export function sumRecapBefore(
  recap: StatsGetRecapResult,
  day: InboxDayRange,
  cutoffMs: number,
): RecapTotals {
  const bucketByStart = recapBucketsByStart(recap);
  const totals = { prompts: 0, turns: 0, tokens: 0, agentWorkMs: 0 };
  day.hours.forEach((hour) => {
    const bucket = bucketByStart.get(hour.fromMs);
    if (!bucket || hour.fromMs >= cutoffMs) return;
    const share = Math.min(1, (cutoffMs - hour.fromMs) / (hour.toMs - hour.fromMs));
    totals.prompts += bucket.prompts * share;
    totals.turns += bucket.turns * share;
    totals.tokens += recapTokens(bucket) * share;
    totals.agentWorkMs += bucket.agentWorkMs * share;
  });
  return totals;
}

/** "+17%" style change against yesterday; nothing when yesterday had none to compare. */
export function compareWithYesterday(
  today: number,
  yesterday: number | null | undefined,
): { readonly label: string; readonly trend: "up" | "down" | "flat" } | null {
  if (yesterday === null || yesterday === undefined || yesterday < 1) return null;
  const change = Math.round(((today - yesterday) / yesterday) * 100);
  if (change === 0) return { label: "same as yesterday", trend: "flat" };
  return { label: `${change > 0 ? "+" : ""}${change}%`, trend: change > 0 ? "up" : "down" };
}

/**
 * Which brand icon a model gets: the model's maker when its name says so (a Claude model
 * served through Cursor still shows Claude), otherwise the provider that ran it. A vendor
 * prefix ("openai/gpt-5") does not hide the maker.
 */
export function modelIconProvider(
  provider: ProviderKind | "unknown",
  model: string,
): ProviderKind | null {
  const name = model.toLowerCase();
  if (/(^|[/:])(gpt|o\d|codex|chatgpt)/.test(name)) return "codex";
  if (/claude|opus|sonnet|haiku/.test(name)) return "claudeAgent";
  if (/grok/.test(name)) return "grok";
  if (/composer|cursor/.test(name)) return "cursor";
  return provider === "unknown" ? null : provider;
}

export type NeedsYouKind = "approval" | "input" | "plan" | "failed" | "reminder" | "unread";

export interface NeedsYouItem {
  readonly kind: NeedsYouKind;
  readonly thread: SidebarThreadSummary;
  /** What the sidebar stores when its status pill is dismissed, when the pill has one. */
  readonly dismissalKey?: string | undefined;
}

/** The kinds that wait on an action from the user; the badge and "Needs you" count these. */
const NEEDS_YOU_ACTION_KINDS: ReadonlySet<NeedsYouKind> = new Set(["approval", "input", "plan"]);

// A snooze reminder sorts with plain completions, so the finished list keeps its order.
const NEEDS_YOU_ORDER: Record<NeedsYouKind, number> = {
  approval: 0,
  input: 1,
  plan: 2,
  failed: 3,
  reminder: 4,
  unread: 4,
};

/** A finished turn that failed and the user has not opened since. */
export function isUnseenFailedThread(
  thread: Pick<SidebarThreadSummary, "latestTurn" | "lastVisitedAt">,
): boolean {
  return thread.latestTurn?.state === "error" && hasUnseenCompletion(thread);
}

/** Status pills the user dismissed in the sidebar, by thread; a dismissed pill never counts. */
export type DismissedThreadStatusKeys = Readonly<Record<string, string>>;

const NO_DISMISSALS: DismissedThreadStatusKeys = {};

function needsYouStatus(
  thread: SidebarThreadSummary,
  dismissed: DismissedThreadStatusKeys,
): Omit<NeedsYouItem, "thread"> | null {
  const status = resolveThreadStatusPill({
    thread: { ...thread, dismissedStatusKey: dismissed[thread.id] },
    hasPendingApprovals: thread.hasPendingApprovals,
    hasPendingUserInput: thread.hasPendingUserInput,
  });
  const kind: NeedsYouKind | null =
    status?.label === "Pending Approval"
      ? "approval"
      : status?.label === "Awaiting Input"
        ? "input"
        : status?.label === "Plan Ready"
          ? "plan"
          : status?.label === "Reminder"
            ? "reminder"
            : // The sidebar shows a failed turn as a plain completion, so dismissing it hides both.
              status?.label === "Completed"
              ? isUnseenFailedThread(thread)
                ? "failed"
                : "unread"
              : null;
  return kind ? { kind, dismissalKey: status?.dismissalKey } : null;
}

/** Most urgent kind first; within a kind, the most recently updated thread first. */
const byNeedsYouOrder = (left: NeedsYouItem, right: NeedsYouItem) =>
  NEEDS_YOU_ORDER[left.kind] - NEEDS_YOU_ORDER[right.kind] ||
  (Date.parse(right.thread.updatedAt ?? "") || 0) -
    (Date.parse(left.thread.updatedAt ?? "") || 0) ||
  left.thread.id.localeCompare(right.thread.id);

/**
 * Threads that are waiting on the user, most urgent first: the same status rules the
 * sidebar rows use, plus failed turns (which the sidebar shows as a plain completion).
 */
export function collectNeedsYouItems(
  threads: readonly SidebarThreadSummary[],
  dismissed: DismissedThreadStatusKeys = NO_DISMISSALS,
): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];
  for (const thread of threads) {
    if (thread.snoozedUntil != null || !isActivityThread(thread)) continue;
    const status = needsYouStatus(thread, dismissed);
    if (status) items.push({ ...status, thread });
  }
  return items.toSorted(byNeedsYouOrder);
}

/**
 * What the rail badge counts: the threads in the Inbox's "Needs you" group, minus the
 * one the user has open. Counts without sorting, since it runs on every sidebar change.
 */
export function countNeedsYouActions(
  threads: readonly SidebarThreadSummary[],
  activeThreadId: ThreadId | null,
  dismissed: DismissedThreadStatusKeys = NO_DISMISSALS,
): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.snoozedUntil != null || thread.id === activeThreadId || !isActivityThread(thread))
      continue;
    const kind = needsYouStatus(thread, dismissed)?.kind;
    if (kind && NEEDS_YOU_ACTION_KINDS.has(kind)) count += 1;
  }
  return count;
}

export interface InboxThreadGroups {
  /** Approvals, questions, and plans, most urgent first. */
  readonly needsYou: readonly NeedsYouItem[];
  readonly working: readonly SidebarThreadSummary[];
  /** Completions the user has not opened yet. */
  readonly finished: readonly SidebarThreadSummary[];
  readonly failed: readonly SidebarThreadSummary[];
}

const byLatestUpdate = (left: SidebarThreadSummary, right: SidebarThreadSummary) =>
  (Date.parse(right.updatedAt ?? "") || 0) - (Date.parse(left.updatedAt ?? "") || 0) ||
  left.id.localeCompare(right.id);

/** Running threads that are not already listed as waiting on the user, newest first. */
function selectWorkingThreads(
  threads: readonly SidebarThreadSummary[],
  listedItems: readonly NeedsYouItem[],
): SidebarThreadSummary[] {
  const listed = new Set(listedItems.map((item) => item.thread.id));
  return threads
    .filter(
      (thread) =>
        thread.snoozedUntil == null &&
        isActivityThread(thread) &&
        !listed.has(thread.id) &&
        isThreadRunningForActivity(thread),
    )
    .toSorted(byLatestUpdate);
}

/** Splits the activity threads into the Inbox lists; a thread lands in at most one. */
export function groupInboxThreads(
  threads: readonly SidebarThreadSummary[],
  dismissed: DismissedThreadStatusKeys = NO_DISMISSALS,
): InboxThreadGroups {
  const items = collectNeedsYouItems(threads, dismissed);
  return {
    needsYou: items.filter((item) => NEEDS_YOU_ACTION_KINDS.has(item.kind)),
    working: selectWorkingThreads(threads, items),
    finished: items
      .filter((item) => item.kind === "unread" || item.kind === "reminder")
      .map((item) => item.thread),
    failed: items.filter((item) => item.kind === "failed").map((item) => item.thread),
  };
}

// Created through Synara's or another app's MCP tools, or as a provider's own subagent.
const AGENT_CREATION_SOURCES: ReadonlySet<string> = new Set([
  "synara_mcp",
  "external_mcp",
  "provider_native",
]);

/** A thread another agent started: it reaches the triage feed only when it asks the user. */
export function isAgentStartedThread(
  thread: Pick<SidebarThreadSummary, "parentThreadId" | "creationSource">,
): boolean {
  return (
    thread.parentThreadId != null ||
    (thread.creationSource != null && AGENT_CREATION_SOURCES.has(thread.creationSource))
  );
}

/** One thing in the feed: a thread's state, or a to-do (which carries its linked chat's). */
export type InboxFeedItem =
  | {
      readonly type: "thread";
      readonly kind: NeedsYouKind | "running";
      readonly thread: SidebarThreadSummary;
      /** What the sidebar stores when its status pill is dismissed, when the pill has one. */
      readonly dismissalKey?: string | undefined;
    }
  | {
      readonly type: "task";
      readonly kind: TaskStatusKind;
      readonly task: TaskRowModel;
    };

export interface InboxTriageFeed {
  /** Asks first (approvals, questions, plans, a to-do's chat waiting on the user), then
   *  failures, to-dos ready for review, snooze reminders and to-dos due today. */
  readonly needsYou: readonly InboxFeedItem[];
  /** The user's own work in progress: a count, never a notification. */
  readonly running: readonly InboxFeedItem[];
  /** Finished threads the user has not opened, and to-dos finished today. */
  readonly done: readonly InboxFeedItem[];
}

// Where a Needs you item sorts; equal ranks keep their order (threads newest first, then
// to-dos in the Tasks list's order).
const FEED_RANK: Partial<Record<InboxFeedItem["kind"], number>> = {
  approval: 0,
  input: 1,
  plan: 2,
  failed: 3,
  stopped: 3,
  review: 4,
  reminder: 5,
  todo: 6,
};

function feedRank(item: InboxFeedItem): number {
  // A to-do's chat waiting on the user sorts with the same kind of ask from a thread.
  if (item.type === "task" && item.kind === "needs") {
    return item.task.status.detail === NEEDS_APPROVAL_DETAIL ? 0 : 1;
  }
  return FEED_RANK[item.kind] ?? 6;
}

function threadFeedItem(item: NeedsYouItem): InboxFeedItem {
  return { type: "thread", ...item };
}

function taskFeedItem(task: TaskRowModel): InboxFeedItem {
  return { type: "task", kind: task.status.kind, task };
}

// The to-do statuses that wait on the user; starting and running only count.
const TASK_NEEDS_YOU: ReadonlySet<TaskStatusKind> = new Set(["needs", "review", "stopped", "todo"]);
const TASK_RUNNING: ReadonlySet<TaskStatusKind> = new Set(["starting", "running"]);

/**
 * The Inbox as a feed, on the same status rules as `groupInboxThreads`, with today's to-dos
 * (`selectInboxTasks`, no other selection) folded in. Threads an agent started never show
 * their progress or results: they appear only while they ask the user something. Subagents
 * are not in `threads` (the sidebar hides them), so their asks come from `allThreads`, for
 * subagents of a listed thread only (a Hub's or mate's subagents notify where their parent
 * does). A to-do is one item: the chat it links is left out, and the to-do carries its state.
 */
export function buildInboxTriageFeed({
  threads,
  allThreads,
  tasks,
  dismissed = NO_DISMISSALS,
}: {
  readonly threads: readonly SidebarThreadSummary[];
  readonly allThreads: readonly SidebarThreadSummary[];
  /** Null where the connected server has no Tasks. */
  readonly tasks: InboxTasks | null;
  readonly dismissed?: DismissedThreadStatusKeys;
}): InboxTriageFeed {
  const taskRows = tasks ? [...tasks.open, ...tasks.doneToday] : [];
  const taskThreadIds = new Set<string>(
    taskRows.flatMap((row) => (row.todo.threadId ? [row.todo.threadId] : [])),
  );
  const ownThreads = threads.filter((thread) => !taskThreadIds.has(thread.id));
  const listedIds = new Set<string>(threads.map((thread) => thread.id));
  const subagentAsks = allThreads.flatMap((thread) => {
    if (
      !thread.parentThreadId ||
      !listedIds.has(thread.parentThreadId) ||
      thread.archivedAt != null ||
      thread.snoozedUntil != null
    )
      return [];
    const status = needsYouStatus(thread, dismissed);
    return status && NEEDS_YOU_ACTION_KINDS.has(status.kind) ? [{ ...status, thread }] : [];
  });
  const fromUser = (item: { readonly thread: SidebarThreadSummary }) =>
    !isAgentStartedThread(item.thread);
  const items = collectNeedsYouItems(ownThreads, dismissed);
  return {
    needsYou: [
      ...[
        ...items.filter(
          (item) =>
            NEEDS_YOU_ACTION_KINDS.has(item.kind) ||
            ((item.kind === "failed" || item.kind === "reminder") && fromUser(item)),
        ),
        ...subagentAsks,
      ]
        .toSorted(byNeedsYouOrder)
        .map(threadFeedItem),
      ...taskRows.filter((task) => TASK_NEEDS_YOU.has(task.status.kind)).map(taskFeedItem),
    ].toSorted((left, right) => feedRank(left) - feedRank(right)),
    running: [
      ...selectWorkingThreads(ownThreads, items)
        .filter((thread) => !isAgentStartedThread(thread))
        .map((thread): InboxFeedItem => ({ type: "thread", kind: "running", thread })),
      ...taskRows.filter((task) => TASK_RUNNING.has(task.status.kind)).map(taskFeedItem),
    ],
    done: [
      ...items.filter((item) => item.kind === "unread" && fromUser(item)).map(threadFeedItem),
      ...taskRows.filter((task) => task.status.kind === "done").map(taskFeedItem),
    ],
  };
}

export interface InboxTasks {
  /** Open to-dos that count today, in the Tasks list's order. */
  readonly open: readonly TaskRowModel[];
  /** To-dos finished during this working day, newest first. */
  readonly doneToday: readonly TaskRowModel[];
  /** How many of the open ones were due before today. */
  readonly overdue: number;
}

/**
 * The to-dos that belong to today: open ones due today or earlier, ones an agent is working
 * on or waiting with, and ones finished since the working day started. The backlog (no due
 * day, or a later one) stays on the Tasks page. "Due today" follows the calendar date, as
 * the rows' own due labels do.
 */
export function selectInboxTasks(
  rows: readonly TaskRowModel[],
  day: InboxTimeRange,
  nowMs: number,
): InboxTasks {
  const today = toLocalDueDate(new Date(nowMs));
  const { sections, completed } = buildTaskSections(
    rows.filter(({ todo, status }) => {
      if (status.kind === "done") {
        const completedAtMs = Date.parse(todo.completedAt ?? "");
        return completedAtMs >= day.fromMs && completedAtMs < day.toMs;
      }
      return status.kind !== "todo" || (todo.dueDate !== null && todo.dueDate <= today);
    }),
  );
  const open = sections.flatMap((section) => section.rows);
  return {
    open,
    doneToday: completed,
    overdue: open.filter(({ todo }) => todo.dueDate !== null && todo.dueDate < today).length,
  };
}
