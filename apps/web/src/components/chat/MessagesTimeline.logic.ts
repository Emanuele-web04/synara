// FILE: MessagesTimeline.logic.ts
// Purpose: Owns row derivation and localized labels used by the transcript hot path.
// Layer: Web chat presentation helpers
// Exports: row derivation, structural sharing, copy/timer helpers

import {
  type InlineVisualActivityPayload,
  type MessageId,
  type OrchestrationLatestTurn,
  type OrchestrationThreadActivity,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";
import { readInlineVisualEmbedIds } from "@synara/shared/inlineVisual";
import { isLocalAbsolutePath } from "@synara/shared/path";
import { t } from "~/i18n";
import { type TimelineEntry, type WorkLogEntry, formatElapsed } from "../../session-logic";
import {
  isCodexRuntimeWarningType,
  isFileChangeWorkLogEntry,
  startsNewUserTurn,
  type WorkLogUserInputExchangeItem,
} from "../../workLog";
import { normalizeCompactToolLabel as normalizeCompactToolLabelValue } from "../../lib/toolCallLabel";
import { DEFAULT_TRANSCRIPT_DETAIL, type TranscriptDetail } from "../../appSettings";
import { isCodexActivityStatusWorkEntry, isReasoningUpdateWorkEntry } from "./agentActivity.logic";
import { mergeSubagentRunEntries } from "./SubagentRunCard.logic";
import {
  isSummarizableToolCallEntry,
  MIN_COLLAPSIBLE_TOOL_GROUP_SIZE,
  summarizeToolCallGroup,
  workEntryRowCount,
  type ToolCallGroupSummary,
} from "./toolCallGroup.logic";
import {
  type ChatMessage,
  type ProposedPlan,
  type TurnDiffSummary,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStep,
} from "../../types";

export const MAX_VISIBLE_WORK_LOG_ENTRIES = 6;

// A "Show N more" toggle costs a row of its own, so hiding one or two rows
// behind it saves nothing and only hides work. Lists collapse only when the
// toggle would hide at least this many rows.
export const MIN_HIDDEN_ROWS_TO_COLLAPSE = 3;

// How many of `total` rows a list capped at `maxVisible` hides, or 0 when the
// cap would hide too few rows to be worth a toggle.
export function collapsibleHiddenRowCount(total: number, maxVisible: number): number {
  const hidden = Math.max(0, total - Math.max(0, maxVisible));
  return hidden >= MIN_HIDDEN_ROWS_TO_COLLAPSE ? hidden : 0;
}

export function canSubmitUserMessageEdit(input: {
  draft: string;
  allowEmpty: boolean;
  disabled: boolean;
}): boolean {
  return (input.allowEmpty || input.draft.trim().length > 0) && !input.disabled;
}

// Ordered item folded into a settled turn's single turn header disclosure.
// A turn can interleave tool work and intermediate assistant narration
// (preambles), so the collapsed panel keeps both in chronological order.
export type CollapsedTurnItem =
  | { kind: "work"; id: string; entry: WorkLogEntry }
  | { kind: "narration"; id: string; message: ChatMessage };

// A settled turn's collapsed items re-chunked for rendering: consecutive
// tool runs fold into one disclosure. Codex reasoning stays in order inside
// the run while assistant messages and rich rows remain boundaries.
export type CollapsedTurnChunk =
  | { kind: "item"; item: CollapsedTurnItem }
  | { kind: "tool-group"; id: string; entries: WorkLogEntry[] };

export type WorkEntryChunk =
  | { kind: "item"; id: string; entry: WorkLogEntry }
  | { kind: "tool-group"; id: string; entries: WorkLogEntry[] };

export function chunkCollapsedTurnItems(
  items: ReadonlyArray<CollapsedTurnItem>,
): CollapsedTurnChunk[] {
  const chunks: CollapsedTurnChunk[] = [];
  let pendingRun: Extract<CollapsedTurnItem, { kind: "work" }>[] = [];

  const flushPendingRun = () => {
    if (pendingRun.length === 0) return;
    const pendingRowCount = pendingRun.reduce(
      (total, item) => total + workEntryRowCount(item.entry),
      0,
    );
    if (pendingRowCount >= MIN_COLLAPSIBLE_TOOL_GROUP_SIZE) {
      chunks.push({
        kind: "tool-group",
        id: pendingRun[0]!.id,
        entries: pendingRun.map((item) => item.entry),
      });
    } else {
      for (const item of pendingRun) {
        chunks.push({ kind: "item", item });
      }
    }
    pendingRun = [];
  };

  for (const item of items) {
    if (item.kind === "work" && isSummarizableToolCallEntry(item.entry)) {
      pendingRun.push(item);
      continue;
    }
    flushPendingRun();
    chunks.push({ kind: "item", item });
  }
  flushPendingRun();
  return chunks;
}

export function chunkWorkEntries(entries: ReadonlyArray<WorkLogEntry>): WorkEntryChunk[] {
  return chunkCollapsedTurnItems(
    entries.map((entry) => ({ kind: "work" as const, id: entry.id, entry })),
  ).map((chunk) => {
    if (chunk.kind === "tool-group") return chunk;
    if (chunk.item.kind !== "work") {
      throw new Error("Work-entry chunking produced an unexpected narration item.");
    }
    return { kind: "item", id: chunk.item.id, entry: chunk.item.entry };
  });
}

// One renderable block of a work group: `summary` is non-null when the block
// renders collapsed behind a "Ran N commands..." disclosure.
export interface WorkEntryRenderPlanChunk {
  id: string;
  entries: WorkLogEntry[];
  summary: ToolCallGroupSummary | null;
}

// Plans a work group's entries block by block. Boundaries are the entries a
// summary can never absorb — narration, errors, rich cards — so each tool run
// between boundaries folds independently into its summary. `groupRuns` is off at
// the full detail level, where every row stays in view.
export function planWorkEntryRenderChunks(
  entries: ReadonlyArray<WorkLogEntry>,
  groupRuns = true,
): WorkEntryRenderPlanChunk[] {
  if (!groupRuns) {
    return entries.map((entry) => ({ id: entry.id, entries: [entry], summary: null }));
  }
  return chunkWorkEntries(entries).map((chunk) =>
    chunk.kind === "item"
      ? { id: chunk.id, entries: [chunk.entry], summary: null }
      : { id: chunk.id, entries: chunk.entries, summary: summarizeToolCallGroup(chunk.entries) },
  );
}

// A folded chunk renders as one summary line instead of listing its rows.
export function isFoldedWorkEntryChunk(chunk: WorkEntryRenderPlanChunk): boolean {
  return chunk.summary !== null;
}

export interface CappedWorkEntryRenderPlan {
  chunks: WorkEntryRenderPlanChunk[];
  hasOverflow: boolean;
  hiddenEntryCount: number;
}

// Keeps collapsed summaries intact while bounding only the entries that still
// render openly. Callers can exclude boundary/status rows from the budget when
// those rows are rendered separately from tool calls.
export function capOpenWorkEntryRenderChunks(
  chunks: ReadonlyArray<WorkEntryRenderPlanChunk>,
  options: {
    expanded: boolean;
    maxVisibleEntries: number;
    keep: "first" | "last";
    shouldCapEntry?: (entry: WorkLogEntry) => boolean;
  },
): CappedWorkEntryRenderPlan {
  const shouldCapEntry = options.shouldCapEntry ?? (() => true);
  const openEntries = chunks.flatMap((chunk) =>
    isFoldedWorkEntryChunk(chunk) ? [] : chunk.entries.filter(shouldCapEntry),
  );
  const maxVisibleEntries = Math.max(0, options.maxVisibleEntries);
  const hiddenEntryCount = collapsibleHiddenRowCount(openEntries.length, maxVisibleEntries);
  const hasOverflow = hiddenEntryCount > 0;

  if (!hasOverflow || options.expanded) {
    return { chunks: [...chunks], hasOverflow, hiddenEntryCount: 0 };
  }

  const visibleEntries =
    maxVisibleEntries === 0
      ? []
      : options.keep === "last"
        ? openEntries.slice(-maxVisibleEntries)
        : openEntries.slice(0, maxVisibleEntries);
  const visibleEntrySet = new Set(visibleEntries);

  return {
    chunks: chunks.map((chunk) => {
      if (isFoldedWorkEntryChunk(chunk)) return chunk;
      return {
        ...chunk,
        entries: chunk.entries.filter(
          (entry) => !shouldCapEntry(entry) || visibleEntrySet.has(entry),
        ),
      };
    }),
    hasOverflow,
    hiddenEntryCount,
  };
}

// The thread creations among a row's work entries, once per operation. Each renders as a
// live card in the row that holds it: while the turn runs, after it stops, and in a
// standalone work row when no assistant message follows the call.
export function synaraThreadCreationsOf(
  entries: ReadonlyArray<WorkLogEntry>,
): NonNullable<WorkLogEntry["synaraThreadCreation"]>[] {
  return [
    ...new Map(
      entries.flatMap((entry) =>
        entry.synaraThreadCreation
          ? [[entry.synaraThreadCreation.operationId, entry.synaraThreadCreation] as const]
          : [],
      ),
    ).values(),
  ];
}

// Entries a standalone work row lists. Thread-creation milestones render as their card;
// canvas milestones belong to the end-of-turn recap; handoff dividers and turn failures
// render on their own.
export function standaloneWorkGroupListEntries(
  entries: ReadonlyArray<WorkLogEntry>,
): WorkLogEntry[] {
  return entries.filter(
    (entry) =>
      !entry.synaraThreadCreation &&
      !entry.canvasTurn &&
      !entry.providerHandoff &&
      !entry.turnFailure,
  );
}

function isGenericFileChangeEntry(entry: WorkLogEntry): boolean {
  return isFileChangeWorkLogEntry(entry) && (entry.changedFiles?.length ?? 0) === 0;
}

// Entries an assistant message's leading or inline work group lists, in order.
// A file change without file names is dropped once the group holds one: the
// turn's edited-files list names those files instead.
export function inlineWorkGroupListEntries(entries: ReadonlyArray<WorkLogEntry>): WorkLogEntry[] {
  const displayEntries = entries.filter(
    (entry) => !entry.synaraThreadCreation && !entry.canvasTurn,
  );
  const hasGenericFileChangeEntry = displayEntries.some(
    (entry) => entry.tone === "tool" && isGenericFileChangeEntry(entry),
  );
  return hasGenericFileChangeEntry
    ? displayEntries.filter((entry) => !isGenericFileChangeEntry(entry))
    : displayEntries;
}

// What the working indicator wears for its claimed run: a call still running
// (or the provider's newest activity status), both shimmering like "Thinking",
// or the newest call when it failed, in the failure tone and still.
export type LiveToolCallTone = "running" | "status" | "failed";

export interface LiveToolCallDisplay {
  entry: WorkLogEntry;
  tone: LiveToolCallTone;
}

// The work claimed by the working row. `chunkId` identifies the single entry
// the indicator wears; every other entry of its run stays visible in history.
// `display` is what the indicator shows for that entry; null reads "Thinking".
export interface LiveToolCallTarget {
  groupId: string;
  chunkId: string;
  entryOnly?: true | undefined;
  display: LiveToolCallDisplay | null;
}

// Picks the indicator's line from the claimed run, oldest first. A running call
// always wins, the newest one among parallel calls. Otherwise only the newest
// entry speaks: a failed call, or a Codex activity status. A finished call
// reads "Thinking": the agent is between calls.
export function pickLiveToolCallDisplay(
  entries: ReadonlyArray<WorkLogEntry>,
): LiveToolCallDisplay | null {
  const running = entries.findLast((entry) => entry.toolStatus === "running");
  if (running) return { entry: running, tone: "running" };
  const newest = entries.at(-1);
  // Structured reasoning has its own transcript row, even before the first
  // assistant message. Only legacy status updates belong in the indicator.
  if (!newest || newest.reasoningStatus !== undefined) return null;
  if (newest.toolStatus === "failed") return { entry: newest, tone: "failed" };
  if (isCodexActivityStatusWorkEntry(newest)) return { entry: newest, tone: "status" };
  return null;
}

function trailingToolRunTarget(
  groupId: string,
  entries: ReadonlyArray<WorkLogEntry>,
): LiveToolCallTarget | null {
  // Codex announces a command before requesting approval and does not start it
  // again after a grant. Claim that command while keeping the approval visible.
  const latest = entries.at(-1);
  if (latest?.grantedCommandApproval) {
    const requestIndex = latest.activityKind === "approval.resolved" ? -2 : -1;
    const request = entries.at(requestIndex);
    const command = entries.at(requestIndex - 1);
    const requestedCommand = request?.rawCommand ?? request?.command;
    return request?.activityKind === "approval.requested" &&
      request.grantedCommandApproval &&
      command?.itemType === "command_execution" &&
      command.toolStatus === "running" &&
      requestedCommand &&
      (command.rawCommand ?? command.command) === requestedCommand
      ? {
          groupId,
          chunkId: command.id,
          entryOnly: true,
          display: { entry: command, tone: "running" },
        }
      : null;
  }

  let start = entries.length;
  while (start > 0) {
    const entry = entries[start - 1]!;
    // Reasoning interrupts a run of calls without ending the live activity: the
    // indicator still wears the running call the agent is thinking about.
    if (!isSummarizableToolCallEntry(entry) && !isReasoningUpdateWorkEntry(entry)) break;
    start -= 1;
  }
  if (start === entries.length) return null;
  const display = pickLiveToolCallDisplay(entries.slice(start));
  // The indicator wears only the call of the moment. The rest of the run stays
  // in the transcript so its summary, details and reasoning remain one click
  // away while the work runs; with nothing to wear the run stays whole and the
  // indicator reads "Thinking".
  return display ? { groupId, chunkId: display.entry.id, entryOnly: true, display } : null;
}

// Resolves the run the working row claims, or null when there is none. Only a
// transcript that ends in the working row qualifies, and only when the content
// right above it is the live work group itself: assistant text, a visual or a
// leading group (whose message text follows it) means the run already settled
// into history.
export function findLiveToolCallTarget(
  rows: ReadonlyArray<MessagesTimelineRow>,
): LiveToolCallTarget | null {
  let hasWorkingRow = false;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "working") {
      hasWorkingRow = true;
      continue;
    }
    if (row.kind === "worktree-setup") continue;
    if (!hasWorkingRow) return null;
    if (row.kind === "work") {
      const entries = standaloneWorkGroupListEntries(row.groupedEntries);
      // An all-subagent group renders as one merged card, never as tool rows.
      if (entries.every((entry) => entry.subagentRun)) return null;
      return trailingToolRunTarget(row.id, entries);
    }
    if (row.kind === "message" && row.message.role === "assistant" && row.inlineWorkGroupId) {
      return trailingToolRunTarget(
        row.inlineWorkGroupId,
        inlineWorkGroupListEntries(row.inlineWorkEntries ?? []),
      );
    }
    return null;
  }
  return null;
}

// Removes the single entry the working indicator wears, so its group keeps the
// rest of the run in history. `entryOnly` false keeps the old whole-run scope
// for callers that need to hide an entire tail.
export function withoutLiveToolCallRun(
  entries: WorkLogEntry[],
  chunkId: string | null,
  entryOnly = false,
): WorkLogEntry[] {
  if (chunkId === null) return entries;
  const runStart = entries.findIndex((entry) => entry.id === chunkId);
  if (runStart < 0) return entries;
  return entryOnly ? entries.toSpliced(runStart, 1) : entries.slice(0, runStart);
}

// The one "live tail" signal both work-group render sites read: the run the
// working row claims. There is none without a working row (turn over, or
// worktree setup replacing it), and none while the indicator reads anything
// but "Thinking" (loading, startup, delivery checks, waiting on the user): the
// run then renders settled in history, never as a second live line.
export function resolveLiveTailClaim(
  rows: ReadonlyArray<MessagesTimelineRow>,
  indicatorReadsThinking: boolean,
): LiveToolCallTarget | null {
  if (!indicatorReadsThinking) return null;
  const lastRow = rows.at(-1);
  return lastRow?.kind === "working" ? (lastRow.liveToolCall ?? null) : null;
}

// True when a standalone work row has nothing left to render because the
// working indicator wears its only entry: it must not leave an empty padded gap.
export function isWorkRowYieldedToLiveToolCall(
  row: MessagesTimelineRow,
  liveToolCall: Pick<LiveToolCallTarget, "groupId" | "chunkId" | "entryOnly"> | null,
): boolean {
  return (
    row.kind === "work" &&
    liveToolCall !== null &&
    row.id === liveToolCall.groupId &&
    row.groupedEntries.every(
      (entry) => !entry.providerHandoff && !entry.turnFailure && !entry.synaraThreadCreation,
    ) &&
    withoutLiveToolCallRun(
      standaloneWorkGroupListEntries(row.groupedEntries),
      liveToolCall.chunkId,
      liveToolCall.entryOnly,
    ).length === 0
  );
}

/** Provider-reported lifecycle of one turn, used for its settled header. */
export interface TurnTiming {
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  /** The turn ended interrupted; the source may be unknown. */
  readonly interrupted: boolean;
  /** A Stop request for this turn preceded its interrupted outcome. */
  readonly stoppedByUser?: boolean;
  /** The provider ended the turn early (error, usage limit, crash). */
  readonly failed?: boolean;
  /** Short reason for a provider-side interruption, when known. */
  readonly failureReason?: string | null;
}

function activityPayloadRecord(
  activity: OrchestrationThreadActivity,
): Record<string, unknown> | null {
  const payload = activity.payload;
  return typeof payload === "object" && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

const MAX_TURN_FAILURE_REASON_CHARS = 80;

// A short, human reason for a provider-side interruption: well-known causes get
// a fixed phrase, anything else its first line, clipped to sit in a header.
export function summarizeTurnFailureReason(input: {
  errorCode?: string | null;
  message?: string | null;
}): string | null {
  const message = input.message?.trim() ?? "";
  if (input.errorCode === "server_overloaded" || /at capacity|overloaded/i.test(message)) {
    return "model at capacity";
  }
  if (/usage limit|rate limit|quota|out of credits/i.test(message)) {
    return "usage limit reached";
  }
  const firstLine = message.split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (firstLine.length === 0) {
    return null;
  }
  return firstLine.length > MAX_TURN_FAILURE_REASON_CHARS
    ? `${firstLine.slice(0, MAX_TURN_FAILURE_REASON_CHARS - 1).trimEnd()}…`
    : firstLine;
}

// Collects what the thread knows about each turn's real start, end and outcome.
// Checkpoints carry earlier turns, the latest turn carries the live one, and the
// turn lifecycle activities say which turns were stopped or failed.
export function deriveTurnTimingByTurnId(input: {
  turnDiffSummaries: ReadonlyArray<Pick<TurnDiffSummary, "turnId" | "startedAt" | "completedAt">>;
  latestTurn: Pick<
    OrchestrationLatestTurn,
    "turnId" | "state" | "startedAt" | "completedAt"
  > | null;
  activities: ReadonlyArray<OrchestrationThreadActivity>;
}): ReadonlyMap<TurnId, TurnTiming> {
  const timings = new Map<TurnId, TurnTiming>();
  const update = (turnId: TurnId, patch: Partial<TurnTiming>) => {
    const timing = timings.get(turnId);
    timings.set(turnId, {
      startedAt: timing?.startedAt ?? null,
      completedAt: timing?.completedAt ?? null,
      interrupted: timing?.interrupted ?? false,
      ...(timing?.failed ? { failed: true, failureReason: timing.failureReason ?? null } : {}),
      ...patch,
    });
  };
  for (const summary of input.turnDiffSummaries) {
    timings.set(summary.turnId, {
      startedAt: summary.startedAt ?? null,
      completedAt: summary.completedAt,
      interrupted: false,
    });
  }
  const settledStateByTurnId = new Map<TurnId, unknown>();
  const stopRequestedAtByTurnId = new Map<TurnId, string>();
  for (const activity of input.activities) {
    if (activity.turnId === null) continue;
    const payload = activityPayloadRecord(activity);
    if (activity.kind === "turn.stop-requested" && payload?.requestedBy === "user") {
      if (!stopRequestedAtByTurnId.has(activity.turnId))
        stopRequestedAtByTurnId.set(activity.turnId, activity.createdAt);
      continue;
    }
    if (activity.kind === "turn.started") {
      update(activity.turnId, {
        startedAt: timings.get(activity.turnId)?.startedAt ?? activity.createdAt,
      });
    }
    if (activity.kind === "turn.completed") {
      update(activity.turnId, {
        completedAt: timings.get(activity.turnId)?.completedAt ?? activity.createdAt,
      });
    }
    if (activity.kind === "turn.completed" || activity.kind === "turn.aborted") {
      settledStateByTurnId.set(
        activity.turnId,
        activity.kind === "turn.aborted" ? "interrupted" : payload?.state,
      );
    }
    const stopped =
      activity.kind === "turn.aborted" ||
      (activity.kind === "turn.completed" &&
        (payload?.state === "interrupted" || payload?.state === "cancelled"));
    if (stopped) {
      update(activity.turnId, {
        completedAt: timings.get(activity.turnId)?.completedAt ?? activity.createdAt,
        interrupted: true,
      });
      continue;
    }
    const failed =
      (activity.kind === "turn.completed" &&
        (payload?.state === "failed" || activity.tone === "error")) ||
      activity.kind === "runtime.error";
    if (failed) {
      const previousReason = timings.get(activity.turnId)?.failureReason ?? null;
      update(activity.turnId, {
        failed: true,
        failureReason:
          summarizeTurnFailureReason({
            errorCode: nonEmptyString(payload?.errorCode),
            message: nonEmptyString(payload?.errorMessage) ?? nonEmptyString(payload?.message),
          }) ?? previousReason,
        ...(activity.kind === "turn.completed"
          ? { completedAt: timings.get(activity.turnId)?.completedAt ?? activity.createdAt }
          : {}),
      });
    }
  }
  // A runtime error the turn recovered from is not how it ended.
  for (const [turnId, state] of settledStateByTurnId) {
    const timing = timings.get(turnId);
    if (timing?.failed && state === "completed") {
      const { failed: _failed, failureReason: _failureReason, ...rest } = timing;
      timings.set(turnId, rest);
    }
  }
  const latestTurn = input.latestTurn;
  if (latestTurn) {
    const timing = timings.get(latestTurn.turnId);
    update(latestTurn.turnId, {
      startedAt: latestTurn.startedAt ?? timing?.startedAt ?? null,
      completedAt: latestTurn.completedAt ?? timing?.completedAt ?? null,
      interrupted: latestTurn.state === "interrupted" || (timing?.interrupted ?? false),
      ...(latestTurn.state === "error" && !timing?.failed
        ? { failed: true, failureReason: null }
        : {}),
    });
  }
  for (const [turnId, timing] of timings) {
    const requestedAt = stopRequestedAtByTurnId.get(turnId);
    if (
      timing.interrupted &&
      !timing.failed &&
      requestedAt &&
      timing.completedAt &&
      Date.parse(requestedAt) <= Date.parse(timing.completedAt)
    ) {
      timings.set(turnId, { ...timing, stoppedByUser: true });
    }
  }
  return timings;
}

function isSubagentRunWorkRow(entries: ReadonlyArray<WorkLogEntry>): boolean {
  return entries.length > 0 && entries.every((entry) => entry.subagentRun);
}

/**
 * A folded subagent row with a child still at work stays visible at the end
 * of its turn's answer until every child settles. `liveEntryIds` are the scanned cards
 * with a live row; a merged row is live when any of its launches is.
 */
export function isPinnedSubagentRunEntry(
  entry: WorkLogEntry,
  liveEntryIds: ReadonlySet<string> | undefined,
): boolean {
  const run = entry.subagentRun;
  if (!run || !liveEntryIds || liveEntryIds.size === 0) return false;
  return liveEntryIds.has(entry.id) || (run.entryIds ?? []).some((id) => liveEntryIds.has(id));
}

const TURN_RESUMED_TASK_MESSAGES = {
  finished: "chat:turnResumedTaskFinished",
  failed: "chat:turnResumedTaskFailed",
  stopped: "chat:turnResumedTaskStopped",
  updated: "chat:turnResumedTaskUpdated",
} as const;

const TURN_RESUMED_TASKS_MESSAGES = {
  finished: "chat:turnResumedTasksFinished",
  failed: "chat:turnResumedTasksFailed",
  stopped: "chat:turnResumedTasksStopped",
  updated: "chat:turnResumedTasksUpdated",
} as const;

// React callers pass their hook translator so the compiler observes locale changes.
// Whole messages keep outcome grammar localizable without translating provider descriptions.
export function formatTurnResumedBy(
  resumedBy: ReadonlyArray<TurnResumedBy>,
  translate: typeof t = t,
): string {
  if (resumedBy.length === 1) {
    const only = resumedBy[0]!;
    return translate(TURN_RESUMED_TASK_MESSAGES[only.outcome], {
      description: only.description ?? translate("chat:backgroundTask"),
    });
  }
  const outcomes = new Set(resumedBy.map((item) => item.outcome));
  return translate(
    outcomes.size === 1
      ? TURN_RESUMED_TASKS_MESSAGES[resumedBy[0]!.outcome]
      : "chat:turnResumedTasksEnded",
    { count: resumedBy.length },
  );
}

// The text of a settled turn header, without the clock time or icon:
// "Worked for 20s", "Stopped by you after 16s", "Interrupted after 16s · usage
// limit reached", "Resumed: “Run delayed echo” finished · 3s".
export function formatTurnHeaderLabel(
  header: Pick<TurnHeader, "elapsed" | "outcome" | "reason" | "resumedBy">,
  translate: typeof t = t,
): string {
  switch (header.outcome) {
    case "stopped":
      return header.elapsed
        ? translate("chat:turnStoppedByYouAfter", { elapsed: header.elapsed })
        : translate("chat:turnStoppedByYou");
    case "interrupted": {
      const base = header.elapsed
        ? translate("chat:turnInterruptedAfter", { elapsed: header.elapsed })
        : translate("chat:runStatus_interrupted");
      return header.reason ? `${base} · ${header.reason}` : base;
    }
    case "completed":
      if (header.resumedBy && header.resumedBy.length > 0) {
        const task = formatTurnResumedBy(header.resumedBy, translate);
        return header.elapsed
          ? translate("chat:turnResumedAfter", { task, elapsed: header.elapsed })
          : translate("chat:turnResumed", { task });
      }
      return header.elapsed
        ? translate("chat:turnWorkedFor", { elapsed: header.elapsed })
        : translate("common:detail_details");
  }
}

export interface TimelineDurationMessage {
  id: string;
  role: "user" | "assistant" | "system";
  createdAt: string;
  turnId?: string | null;
  completedAt?: string | undefined;
}

interface TimelineDiffMessage {
  id: MessageId;
  role: "user" | "assistant" | "system";
  turnId?: TurnId | null;
}

/** A background task whose completion woke the agent into a new turn. */
export interface TurnResumedBy {
  readonly description: string | null;
  readonly outcome: "finished" | "failed" | "stopped" | "updated";
}

/**
 * A settled turn's work label, with its final state and the background task
 * that woke the turn when one did.
 */
export interface TurnHeader {
  readonly elapsed: string | null;
  /** When the turn ended, for the clock time. */
  readonly endedAt: string | null;
  readonly outcome: "completed" | "stopped" | "interrupted";
  /** Why the provider interrupted the turn, when known. */
  readonly reason: string | null;
  readonly resumedBy: ReadonlyArray<TurnResumedBy> | null;
}

export interface TurnEndMarker {
  readonly elapsed: string | null;
  readonly outcome: "stopped" | "interrupted";
  readonly reason: string | null;
}

export type MessagesTimelineRow =
  | {
      kind: "work";
      id: string;
      createdAt: string;
      groupedEntries: WorkLogEntry[];
      // Set on the last row of a stopped turn that has no settled header.
      turnEndMarker?: TurnEndMarker;
    }
  | {
      kind: "message";
      id: string;
      createdAt: string;
      message: ChatMessage;
      leadingWorkEntries?: WorkLogEntry[];
      leadingWorkGroupId?: string;
      inlineWorkEntries?: WorkLogEntry[];
      inlineWorkGroupId?: string;
      collapsedTurnItems?: CollapsedTurnItem[];
      connectorProposalIds?: string[];
      // Set on the terminal assistant, or the request if an interrupted turn
      // produced no assistant/work rows.
      turnHeader?: TurnHeader;
      // Set when a kept visual row opens the response and renders this header,
      // so the header sits above the visuals and the answer instead of between.
      turnHeaderRowId?: string;
      // Set on the last row of a stopped turn that has no settled header.
      turnEndMarker?: TurnEndMarker;
      durationStart: string;
      showAssistantCopyButton: boolean;
      // Set on a terminal answer that a background task woke the agent to carry
      // on; the woken response's final answer owns the time and at-rest actions.
      assistantResponseContinues?: true;
      // On the reply's last answer: the whole reply's answers, for its copy action.
      assistantReplyCopyText?: string;
      assistantCopyStreaming: boolean;
      assistantTurnDiffSummary?: TurnDiffSummary | undefined;
      // True while this row's turn is still running. The end-of-turn changes
      // card (Undo / Review) is held back until the turn settles so it cannot
      // pre-empt the composer's live changes strip mid-turn.
      assistantTurnInProgress?: boolean | undefined;
      revertTurnCount?: number | undefined;
    }
  | {
      // One slice of a completed assistant message whose streamed text was
      // interleaved with tool rows; rendered compactly at its own start time.
      kind: "message-segment";
      id: string;
      createdAt: string;
      message: ChatMessage;
      segmentIndex: number;
    }
  | {
      kind: "proposed-plan";
      id: string;
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      // An answered agent question shown as a question/answer exchange. Like
      // the plan card it stays visible when the turn folds into the turn header.
      kind: "user-input";
      id: string;
      createdAt: string;
      entry: WorkLogEntry & { userInputExchange: ReadonlyArray<WorkLogUserInputExchangeItem> };
    }
  | {
      // A visual the agent published with `synara_show_visual`. Like the plan
      // card and answered questions it stays visible when the turn folds.
      kind: "inline-visual";
      id: string;
      createdAt: string;
      visual: InlineVisualActivityPayload;
      turnId?: TurnId;
      // The settled terminal message whose turn header this row renders above
      // its visual: set on the first visual a settled turn keeps.
      turnHeaderSource?: Extract<MessagesTimelineRow, { kind: "message" }>;
      // Set when a stopped turn without a settled header ends on this visual.
      turnEndMarker?: TurnEndMarker;
    }
  | {
      kind: "working";
      id: string;
      createdAt: string | null;
      // The live run the indicator claims, and the line it wears for it; see
      // findLiveToolCallTarget. Its group leaves that run to the indicator.
      liveToolCall?: LiveToolCallTarget;
    }
  | {
      // Live-turn header that mirrors the settled turn header ("Working 12s"
      // + hairline), but is non-collapsible and counts up while the turn is
      // still running. Sits at the top of the active turn.
      kind: "working-header";
      id: string;
      createdAt: string;
      resumedBy?: ReadonlyArray<TurnResumedBy> | null;
    }
  | {
      // Transient "Preparing worktree..." step card shown during the New
      // worktree first-send setup. `open` drives the shared disclosure close
      // animation while the presentation hook keeps the row mounted.
      kind: "worktree-setup";
      id: string;
      steps: ReadonlyArray<WorktreeSetupStep>;
      open: boolean;
    };

export interface StableMessagesTimelineRowsState {
  byId: Map<string, MessagesTimelineRow>;
  result: MessagesTimelineRow[];
}

export interface ThreadFindJumpTarget {
  rowIndex: number;
  visibleMessageId: MessageId;
  expandCollapsedWorkMessageId?: MessageId;
  collapsedNarrationMessageId?: MessageId;
}

/**
 * Map a find match onto the row that currently owns it. Settled turns splice
 * earlier assistant messages out of the live list and fold them into the
 * terminal row's collapsed narration, so jumping by message id alone misses.
 */
export function resolveWorkEntryJumpTarget(
  rows: readonly MessagesTimelineRow[],
  entryId: string,
): {
  rowIndex: number;
  /** The rendered card's `data-subagent-run-card` id (a merged card wears its first launch's). */
  cardEntryId: string;
  expandCollapsedWorkMessageId?: MessageId;
} | null {
  // A merged subagent card answers for every launch folded into it.
  const matches = (entry: WorkLogEntry) =>
    entry.id === entryId || (entry.subagentRun?.entryIds ?? []).includes(entryId);
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!;
    if (row.kind === "work" && row.groupedEntries.some(matches)) {
      const cardEntryId = row.groupedEntries.every((entry) => entry.subagentRun)
        ? (row.groupedEntries[0]?.id ?? entryId)
        : entryId;
      return { rowIndex, cardEntryId };
    }
    if (row.kind !== "message") continue;
    const hasEntry = (entries: readonly WorkLogEntry[] | undefined) =>
      (entries ?? []).some(matches);
    if (hasEntry(row.leadingWorkEntries) || hasEntry(row.inlineWorkEntries)) {
      return { rowIndex, cardEntryId: entryId };
    }
    const collapsed = (row.collapsedTurnItems ?? []).find(
      (item) => item.kind === "work" && matches(item.entry),
    );
    if (collapsed?.kind === "work") {
      return {
        rowIndex: turnHeaderRowIndex(rows, rowIndex),
        cardEntryId: collapsed.entry.id,
        expandCollapsedWorkMessageId: row.message.id,
      };
    }
  }
  return null;
}

export function resolveThreadFindJumpTarget(
  rows: readonly MessagesTimelineRow[],
  match: { messageId: MessageId; segmentIndex?: number },
): ThreadFindJumpTarget | null {
  const { messageId, segmentIndex } = match;
  if (segmentIndex !== undefined) {
    const segmentRowIndex = rows.findIndex(
      (row) =>
        row.kind === "message-segment" &&
        row.message.id === messageId &&
        row.segmentIndex === segmentIndex,
    );
    if (segmentRowIndex >= 0) {
      return { rowIndex: segmentRowIndex, visibleMessageId: messageId };
    }
  }

  const messageRowIndex = rows.findIndex(
    (row) => row.kind === "message" && row.message.id === messageId,
  );
  if (messageRowIndex >= 0) {
    return { rowIndex: messageRowIndex, visibleMessageId: messageId };
  }

  const anySegmentRowIndex = rows.findIndex(
    (row) => row.kind === "message-segment" && row.message.id === messageId,
  );
  if (anySegmentRowIndex >= 0) {
    return { rowIndex: anySegmentRowIndex, visibleMessageId: messageId };
  }

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!;
    if (row.kind !== "message" || row.message.role !== "assistant") {
      continue;
    }
    const hasNarration = (row.collapsedTurnItems ?? []).some(
      (item) => item.kind === "narration" && item.message.id === messageId,
    );
    if (!hasNarration) {
      continue;
    }
    return {
      rowIndex: turnHeaderRowIndex(rows, rowIndex),
      visibleMessageId: row.message.id,
      expandCollapsedWorkMessageId: row.message.id,
      collapsedNarrationMessageId: messageId,
    };
  }

  return null;
}

// The row that renders a settled message's turn header, and so its folded
// work: the message's own row, or the first visual its turn kept.
function turnHeaderRowIndex(rows: readonly MessagesTimelineRow[], messageRowIndex: number): number {
  const row = rows[messageRowIndex];
  const headerRowId = row?.kind === "message" ? row.turnHeaderRowId : undefined;
  if (headerRowId === undefined) return messageRowIndex;
  const headerRowIndex = rows.findIndex((candidate) => candidate.id === headerRowId);
  return headerRowIndex >= 0 ? headerRowIndex : messageRowIndex;
}

export function computeMessageDurationStart(
  messages: ReadonlyArray<TimelineDurationMessage>,
): Map<string, string> {
  const result = new Map<string, string>();
  let lastBoundary: string | null = null;

  for (const message of messages) {
    if (message.role === "user") {
      lastBoundary = message.createdAt;
    }
    result.set(message.id, lastBoundary ?? message.createdAt);
    if (message.role === "assistant" && message.completedAt) {
      lastBoundary = message.completedAt;
    }
  }

  return result;
}

export function normalizeCompactToolLabel(value: string): string {
  return normalizeCompactToolLabelValue(value);
}

// A single-line detail/command is collected whole when it reads as an
// absolute path. A multi-line value is tool output, not a path, so only its
// lines that are themselves bare absolute paths (e.g. `rg -l` results)
// count; lines containing whitespace can't be told apart from prose or
// command lines, and a blob that merely ends in a path must never become the
// "known path" a file chip resolves to.
function collectWorkEntryPathCandidates(paths: Set<string>, value: string | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return;
  if (!/[\r\n]/.test(trimmed)) {
    if (isLocalAbsolutePath(trimmed)) paths.add(trimmed);
    return;
  }
  for (const line of trimmed.split(/\r?\n/)) {
    const candidate = line.trim();
    if (candidate && !/\s/.test(candidate) && isLocalAbsolutePath(candidate)) {
      paths.add(candidate);
    }
  }
}

export function collectAbsoluteFilePathsFromWorkEntries(
  entries: ReadonlyArray<WorkLogEntry>,
): string[] {
  const paths = new Set<string>();
  for (const entry of entries) {
    for (const path of entry.changedFiles ?? []) {
      if (isLocalAbsolutePath(path)) paths.add(path);
    }
    collectWorkEntryPathCandidates(paths, entry.detail);
    collectWorkEntryPathCandidates(paths, entry.command);
  }
  return [...paths];
}

export function resolveAssistantMessageCopyState({
  text,
  showCopyButton,
  streaming,
}: {
  text: string | null;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const normalizedText = text?.trim() ? text : null;
  return {
    text: normalizedText,
    visible: showCopyButton && normalizedText !== null && !streaming,
  };
}

type AssistantMessageDisplayInput = {
  readonly message: Pick<ChatMessage, "text" | "streaming">;
  readonly leadingWorkEntries?: ReadonlyArray<WorkLogEntry>;
  readonly inlineWorkEntries?: ReadonlyArray<WorkLogEntry>;
  readonly collapsedTurnItems?: ReadonlyArray<CollapsedTurnItem>;
};

function isVisibleGeneratedImageEntry(entry: WorkLogEntry): boolean {
  return (
    entry.itemType === "image_generation" &&
    entry.activityKind === "tool.completed" &&
    entry.tone !== "error"
  );
}

/**
 * Resolves the markdown body for an assistant row. A completed image-generation
 * work item is already visible non-text output, so an adjacent empty provider
 * message must not add the misleading "(empty response)" placeholder. Truly
 * empty settled turns retain the placeholder, and live empty text stays blank.
 */
export function resolveAssistantMessageDisplayText(
  input: AssistantMessageDisplayInput,
): string | null {
  if (input.message.text) {
    return input.message.text;
  }
  if (input.message.streaming) {
    return "";
  }

  const hasVisibleGeneratedImage = [
    ...(input.leadingWorkEntries ?? []),
    ...(input.inlineWorkEntries ?? []),
    ...(input.collapsedTurnItems ?? []).flatMap((item) =>
      item.kind === "work" ? [item.entry] : [],
    ),
  ].some(isVisibleGeneratedImageEntry);

  return hasVisibleGeneratedImage ? null : "(empty response)";
}

/**
 * The assistant message each turn's diff anchors to: the last assistant message of
 * that turn, walked forward to the end of its user-delimited segment. One pass, and
 * `wantedTurnIds` keeps it to the turns that actually carry a diff summary, so a
 * caller can recompute the anchors on every streaming flush without a Map write per
 * assistant message.
 */
export function resolveTurnDiffAnchors(
  messages: ReadonlyArray<TimelineDiffMessage>,
  wantedTurnIds?: ReadonlySet<string>,
): Map<string, MessageId> {
  const lastAssistantIdBySegment: (MessageId | null)[] = [null];
  const segmentByTurnId = new Map<string, number>();
  let segment = 0;
  for (const message of messages) {
    if (message.role === "user") {
      segment += 1;
      lastAssistantIdBySegment[segment] = null;
      continue;
    }
    if (message.role !== "assistant") continue;
    lastAssistantIdBySegment[segment] = message.id;
    if (message.turnId && (!wantedTurnIds || wantedTurnIds.has(message.turnId))) {
      segmentByTurnId.set(message.turnId, segment);
    }
  }

  const anchorByTurnId = new Map<string, MessageId>();
  for (const [turnId, segmentIndex] of segmentByTurnId) {
    const terminalAssistantMessageId = lastAssistantIdBySegment[segmentIndex];
    if (terminalAssistantMessageId) {
      anchorByTurnId.set(turnId, terminalAssistantMessageId);
    }
  }
  return anchorByTurnId;
}

// Builds the "Files changed" lookup keyed by the last assistant row in the
// user-visible response segment. Provider mini-turns can emit diffs before the
// final answer, so the card follows the segment tail instead of the raw turn.
export function buildTurnDiffSummaryByAssistantMessageId(input: {
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  messages: ReadonlyArray<TimelineDiffMessage>;
}): Map<MessageId, TurnDiffSummary> {
  const byMessageId = new Map<MessageId, TurnDiffSummary>();
  if (input.turnDiffSummaries.length === 0) return byMessageId;

  const summaryByTurnId = new Map<string, TurnDiffSummary>();
  for (const summary of input.turnDiffSummaries) {
    summaryByTurnId.set(summary.turnId, summary);
  }

  const anchorByTurnId = resolveTurnDiffAnchors(input.messages, new Set(summaryByTurnId.keys()));
  for (const [turnId, summary] of summaryByTurnId) {
    const terminalAssistantMessageId = anchorByTurnId.get(turnId);
    if (!terminalAssistantMessageId) continue;

    byMessageId.set(
      terminalAssistantMessageId,
      mergeTurnDiffSummaries(byMessageId.get(terminalAssistantMessageId), summary),
    );
  }
  return byMessageId;
}

/**
 * Everything the diff lookup is a function of, kept in the order it was derived in.
 * `summaries`, `terminalAssistantMessageIds`, and `checkpointTurnCounts` share an
 * index; a streaming chunk changes none of them, so an unchanged signature means the
 * previous lookup is still exact.
 */
export interface TurnDiffSummaryIndex {
  readonly byAssistantMessageId: Map<MessageId, TurnDiffSummary>;
  readonly summaries: ReadonlyArray<TurnDiffSummary>;
  readonly terminalAssistantMessageIds: ReadonlyArray<MessageId | null>;
  readonly checkpointTurnCounts: ReadonlyArray<number | undefined>;
}

const EMPTY_TURN_DIFF_SUMMARY_INDEX: TurnDiffSummaryIndex = {
  byAssistantMessageId: new Map(),
  summaries: [],
  terminalAssistantMessageIds: [],
  checkpointTurnCounts: [],
};

function sameElements<T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

// One previous lookup per thread, so the reuse check below has something to compare
// against without ChatView holding mutable state across renders. A miss only costs a
// rebuild, so the bound is about holding summary references, not correctness.
const turnDiffSummaryIndexByThreadId = new Map<ThreadId, TurnDiffSummaryIndex>();
const MAX_CACHED_TURN_DIFF_SUMMARY_INDEXES = 8;

function rememberTurnDiffSummaryIndex(
  threadId: ThreadId,
  index: TurnDiffSummaryIndex,
): TurnDiffSummaryIndex {
  turnDiffSummaryIndexByThreadId.delete(threadId);
  turnDiffSummaryIndexByThreadId.set(threadId, index);
  if (turnDiffSummaryIndexByThreadId.size > MAX_CACHED_TURN_DIFF_SUMMARY_INDEXES) {
    const oldestThreadId = turnDiffSummaryIndexByThreadId.keys().next().value;
    if (oldestThreadId !== undefined) {
      turnDiffSummaryIndexByThreadId.delete(oldestThreadId);
    }
  }
  return index;
}

/**
 * `buildTurnDiffSummaryByAssistantMessageId` plus a signature kept per thread. A
 * streamed chunk only rewrites one assistant message's text, which nothing here reads,
 * so the map — and every row memo keyed on its identity — is reused until a turn's
 * diff, its inferred checkpoint count, or its terminal assistant message actually
 * changes.
 */
export function deriveTurnDiffSummaryIndex(input: {
  threadId: ThreadId;
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  messages: ReadonlyArray<TimelineDiffMessage>;
  inferredCheckpointTurnCountByTurnId: Readonly<Record<string, number | undefined>>;
}): TurnDiffSummaryIndex {
  const previous = turnDiffSummaryIndexByThreadId.get(input.threadId) ?? null;
  if (input.turnDiffSummaries.length === 0) {
    return rememberTurnDiffSummaryIndex(
      input.threadId,
      previous?.summaries.length === 0 ? previous : EMPTY_TURN_DIFF_SUMMARY_INDEX,
    );
  }

  const summaryByTurnId = new Map<string, TurnDiffSummary>();
  for (const summary of input.turnDiffSummaries) {
    summaryByTurnId.set(summary.turnId, summary);
  }
  const anchorByTurnId = resolveTurnDiffAnchors(input.messages, new Set(summaryByTurnId.keys()));

  const summaries: TurnDiffSummary[] = [];
  const terminalAssistantMessageIds: (MessageId | null)[] = [];
  const checkpointTurnCounts: (number | undefined)[] = [];
  for (const [turnId, summary] of summaryByTurnId) {
    summaries.push(summary);
    terminalAssistantMessageIds.push(anchorByTurnId.get(turnId) ?? null);
    checkpointTurnCounts.push(
      summary.checkpointTurnCount ?? input.inferredCheckpointTurnCountByTurnId[turnId],
    );
  }

  if (
    previous &&
    sameElements(previous.summaries, summaries) &&
    sameElements(previous.terminalAssistantMessageIds, terminalAssistantMessageIds) &&
    sameElements(previous.checkpointTurnCounts, checkpointTurnCounts)
  ) {
    return rememberTurnDiffSummaryIndex(input.threadId, previous);
  }

  const byAssistantMessageId = new Map<MessageId, TurnDiffSummary>();
  for (let index = 0; index < summaries.length; index += 1) {
    const terminalAssistantMessageId = terminalAssistantMessageIds[index];
    if (!terminalAssistantMessageId) continue;
    const summary = {
      ...summaries[index]!,
      checkpointTurnCount: checkpointTurnCounts[index],
    };
    byAssistantMessageId.set(
      terminalAssistantMessageId,
      mergeTurnDiffSummaries(byAssistantMessageId.get(terminalAssistantMessageId), summary),
    );
  }
  return rememberTurnDiffSummaryIndex(input.threadId, {
    byAssistantMessageId,
    summaries,
    terminalAssistantMessageIds,
    checkpointTurnCounts,
  });
}

const checkpointTurnCountsFor = (summary: TurnDiffSummary): number[] => {
  if (
    summary.files.length === 0 ||
    summary.status === "missing" ||
    summary.status === "error" ||
    summary.checkpointRef === undefined ||
    summary.checkpointRef.startsWith("provider-diff:")
  ) {
    return [];
  }
  return (
    summary.checkpointTurnCounts ??
    (summary.checkpointTurnCount === undefined ? [] : [summary.checkpointTurnCount])
  );
};

// Keeps multi-turn provider responses from losing earlier "Files changed" rows
// when several turn-diff summaries anchor to the same final assistant message.
function mergeTurnDiffSummaries(
  existing: TurnDiffSummary | undefined,
  next: TurnDiffSummary,
): TurnDiffSummary {
  if (!existing) {
    const checkpointTurnCounts = checkpointTurnCountsFor(next);
    return { ...next, checkpointTurnCounts };
  }

  const filesByPath = new Map(existing.files.map((file) => [file.path, file]));
  for (const file of next.files) {
    filesByPath.set(file.path, file);
  }
  const checkpointTurnCounts = new Set([
    ...checkpointTurnCountsFor(existing),
    ...checkpointTurnCountsFor(next),
  ]);
  const undoMetadata =
    checkpointTurnCountsFor(next).length > 0
      ? next
      : checkpointTurnCountsFor(existing).length > 0
        ? existing
        : next;
  const allDisplayedFilesUndoable = [existing, next].every(
    (summary) => summary.files.length === 0 || checkpointTurnCountsFor(summary).length > 0,
  );

  return {
    ...next,
    files: [...filesByPath.values()],
    checkpointRef: undoMetadata.checkpointRef,
    status: undoMetadata.status,
    checkpointTurnCount: undoMetadata.checkpointTurnCount,
    checkpointTurnCounts: allDisplayedFilesUndoable
      ? [...checkpointTurnCounts].toSorted((left, right) => left - right)
      : [],
  };
}

export function deriveTerminalAssistantMessageIds(
  messages: ReadonlyArray<TimelineDurationMessage>,
): Set<string> {
  const terminalAssistantMessageIds = new Set<string>();
  let latestAssistantMessageId: string | null = null;

  for (const message of messages) {
    if (message.role !== "assistant") {
      if (latestAssistantMessageId) {
        terminalAssistantMessageIds.add(latestAssistantMessageId);
        latestAssistantMessageId = null;
      }
      continue;
    }
    latestAssistantMessageId = message.id;
  }

  if (latestAssistantMessageId) {
    terminalAssistantMessageIds.add(latestAssistantMessageId);
  }

  return terminalAssistantMessageIds;
}

/**
 * Terminal assistant messages whose response a finished background task carried
 * on: the woken response reads as the same reply, so only the last response of
 * the chain ends with the copy/fork/pin/time row. A wake that has not produced
 * any assistant text yet leaves the previous footer in place.
 */
export function deriveContinuedAssistantMessageIds(
  messages: ReadonlyArray<TimelineDurationMessage>,
  terminalAssistantMessageIds: ReadonlySet<string>,
  wakeIds: ReadonlySet<string>,
): Set<string> {
  const continuedAssistantMessageIds = new Set<string>();
  let latestTerminalId: string | null = null;
  let wokenAfterTerminal = false;

  for (const message of messages) {
    if (wakeIds.has(message.id)) {
      wokenAfterTerminal = latestTerminalId !== null;
      continue;
    }
    if (message.role !== "assistant") {
      latestTerminalId = null;
      wokenAfterTerminal = false;
      continue;
    }
    if (latestTerminalId !== null && wokenAfterTerminal) {
      continuedAssistantMessageIds.add(latestTerminalId);
    }
    latestTerminalId = terminalAssistantMessageIds.has(message.id) ? message.id : null;
    wokenAfterTerminal = false;
  }

  return continuedAssistantMessageIds;
}

/**
 * Copy text for a reply's last answer when background tasks carried the reply
 * on: every earlier answer of the reply, then its own, so one copy takes the
 * whole reply. Answers that a user message ended copy only themselves.
 */
export function deriveReplyCopyTextByMessageId(
  messages: ReadonlyArray<Pick<TimelineDurationMessage, "id" | "role"> & { text?: string }>,
  terminalAssistantMessageIds: ReadonlySet<string>,
  continuedAssistantMessageIds: ReadonlySet<string>,
  wakeIds: ReadonlySet<string>,
): Map<string, string> {
  const replyCopyTextByMessageId = new Map<string, string>();
  let earlierAnswers: string[] = [];

  for (const message of messages) {
    if (wakeIds.has(message.id)) continue;
    if (message.role !== "assistant") {
      earlierAnswers = [];
      continue;
    }
    if (!terminalAssistantMessageIds.has(message.id)) continue;
    const text = message.text?.trim() ?? "";
    if (continuedAssistantMessageIds.has(message.id)) {
      if (text) earlierAnswers.push(text);
      continue;
    }
    if (earlierAnswers.length > 0 && text) {
      replyCopyTextByMessageId.set(message.id, [...earlierAnswers, text].join("\n\n"));
    }
    earlierAnswers = [];
  }

  return replyCopyTextByMessageId;
}

// Notices, handoff boundaries, and connector proposals stay visible in their
// own rows when a turn's work is grouped or folded.
export function isStandaloneWorkEntry(
  entry: Pick<
    WorkLogEntry,
    | "connectorProposalId"
    | "secretRequest"
    | "synaraWorkerNotice"
    | "matesNotice"
    | "providerHandoff"
    | "turnFailure"
    | "subagentRun"
    | "activityKind"
    | "nativeEventType"
    | "turnId"
  >,
): boolean {
  return Boolean(
    entry.connectorProposalId ||
    entry.secretRequest ||
    entry.synaraWorkerNotice ||
    entry.matesNotice ||
    entry.providerHandoff ||
    entry.turnFailure ||
    entry.subagentRun ||
    (entry.activityKind === "runtime.warning" &&
      entry.turnId == null &&
      isCodexRuntimeWarningType(entry.nativeEventType)),
  );
}

const groupedEntriesEqual = (
  left: ReadonlyArray<WorkLogEntry>,
  right: ReadonlyArray<WorkLogEntry>,
) => left.length === right.length && left.every((entry, index) => entry === right[index]);

export type MessagesTimelineRowsInput = {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  isWorking: boolean;
  worktreeSetup: WorktreeSetupSnapshot | null;
  worktreeSetupOpen: boolean;
  activeTurnInProgress?: boolean;
  // How much of the turn's work the transcript shows.
  transcriptDetail?: TranscriptDetail;
  activeTurnId?: TurnId | null | undefined;
  activeTurnStartedAt: string | null;
  turnDiffSummaryByAssistantMessageId: ReadonlyMap<MessageId, TurnDiffSummary>;
  revertTurnCountByUserMessageId: ReadonlyMap<MessageId, number>;
  // Real per-turn start/end/outcome; settled headers fall back to message
  // timestamps for turns missing here.
  turnTimingByTurnId?: ReadonlyMap<TurnId, TurnTiming>;
  conversationOnly?: boolean;
  embeddedVisualOwners?: ReadonlyMap<string, string>;
};

interface CachedTimelineRowsDerivation {
  readonly input: MessagesTimelineRowsInput;
  readonly result: MessagesTimelineRow[];
}

// Keyed weakly by the derived timeline entries, so rows live exactly as long
// as the thread detail they were built from.
const timelineRowsDerivationCache = new WeakMap<
  ReadonlyArray<TimelineEntry>,
  CachedTimelineRowsDerivation
>();

function haveSameMapEntries<K, V>(
  left: ReadonlyMap<K, V> | undefined,
  right: ReadonlyMap<K, V> | undefined,
): boolean {
  if (left === right) return true;
  if ((left?.size ?? 0) !== (right?.size ?? 0)) return false;
  if (!left || !right) return true;
  for (const [key, value] of left) {
    if (!right.has(key) || right.get(key) !== value) return false;
  }
  return true;
}

function sameTimelineRowsInput(
  left: MessagesTimelineRowsInput,
  right: MessagesTimelineRowsInput,
): boolean {
  return (
    left.timelineEntries === right.timelineEntries &&
    left.isWorking === right.isWorking &&
    left.worktreeSetup === right.worktreeSetup &&
    left.worktreeSetupOpen === right.worktreeSetupOpen &&
    left.activeTurnInProgress === right.activeTurnInProgress &&
    (left.transcriptDetail ?? DEFAULT_TRANSCRIPT_DETAIL) ===
      (right.transcriptDetail ?? DEFAULT_TRANSCRIPT_DETAIL) &&
    left.activeTurnId === right.activeTurnId &&
    left.activeTurnStartedAt === right.activeTurnStartedAt &&
    left.conversationOnly === right.conversationOnly &&
    haveSameMapEntries(
      left.turnDiffSummaryByAssistantMessageId,
      right.turnDiffSummaryByAssistantMessageId,
    ) &&
    haveSameMapEntries(left.revertTurnCountByUserMessageId, right.revertTurnCountByUserMessageId) &&
    haveSameMapEntries(left.turnTimingByTurnId, right.turnTimingByTurnId) &&
    haveSameMapEntries(left.embeddedVisualOwners, right.embeddedVisualOwners)
  );
}

function rememberTimelineRowsDerivation(
  input: MessagesTimelineRowsInput,
  result: MessagesTimelineRow[],
): MessagesTimelineRow[] {
  // Some callers hold the same map while updating its entries between flushes.
  // Cache the values that produced these rows rather than the live map references.
  const snapshot: MessagesTimelineRowsInput = {
    ...input,
    turnDiffSummaryByAssistantMessageId: new Map(input.turnDiffSummaryByAssistantMessageId),
    revertTurnCountByUserMessageId: new Map(input.revertTurnCountByUserMessageId),
    ...(input.turnTimingByTurnId ? { turnTimingByTurnId: new Map(input.turnTimingByTurnId) } : {}),
    ...(input.embeddedVisualOwners
      ? { embeddedVisualOwners: new Map(input.embeddedVisualOwners) }
      : {}),
  };
  timelineRowsDerivationCache.set(input.timelineEntries, { input: snapshot, result });
  return result;
}

type TimelineRowsRange = {
  /** Entries this pass derives rows for; `startIndex` is their offset in the
   *  caller's full entry list, so index-based rules stay absolute. */
  entries: ReadonlyArray<TimelineEntry>;
  startIndex: number;
  /** Absolute index of the last user message in the full list. */
  lastUserMessageEntryIndex: number;
  /** Every inline visual an assistant reply places, resolved over the entries
   *  that can own one, so a slice sees the same ownership as the full list. */
  embeddedVisualOwners: ReadonlyMap<string, string>;
};

type TimelineRowsRangeResult = {
  rows: MessagesTimelineRow[];
  terminalAssistantMessageIds: ReadonlySet<string>;
};

// Derives transcript rows from timeline entries while keeping live narration and
// tool rows in visual chronology. Work already waiting when assistant text
// arrives renders above that text; trailing work renders below it.
//
// The range is a response-aligned slice: it starts at a user message (or at the
// head of the list), so every pass below — reply grouping, duration clocks,
// terminal answers, continuation chains — resolves identically to the same
// entries inside the full list. `deriveMessagesTimelineRowsIncremental` relies
// on that to rebuild only the live tail of a long thread.
function buildTimelineRowsForRange(
  input: MessagesTimelineRowsInput,
  range: TimelineRowsRange,
): TimelineRowsRangeResult {
  const nextRows: MessagesTimelineRow[] = [];
  const entries = range.entries;
  const firstIndex = range.startIndex;
  const endIndex = firstIndex + entries.length;
  const embeddedVisualOwners = range.embeddedVisualOwners;
  // A finished background task wakes the agent into a new response, so it ends
  // the previous response and starts the next one's clock like a user message.
  const wakeIds = new Set<string>();
  const responseMessages = entries.flatMap(
    (entry): Array<TimelineDurationMessage & { text?: string }> => {
      if (entry.kind === "message") return [entry.message];
      if (entry.kind !== "work" || !wakesAgent(entry.entry)) return [];
      wakeIds.add(entry.id);
      return [{ id: entry.id, role: "user", createdAt: entry.createdAt }];
    },
  );
  const durationStartByMessageId = computeMessageDurationStart(responseMessages);
  const terminalAssistantMessageIds = deriveTerminalAssistantMessageIds(responseMessages);
  const continuedAssistantMessageIds = deriveContinuedAssistantMessageIds(
    responseMessages,
    terminalAssistantMessageIds,
    wakeIds,
  );
  const replyCopyTextByMessageId = deriveReplyCopyTextByMessageId(
    responseMessages,
    terminalAssistantMessageIds,
    continuedAssistantMessageIds,
    wakeIds,
  );
  let pendingWorkGroup: Extract<MessagesTimelineRow, { kind: "work" }> | null = null;
  const lastUserMessageEntryIndex = range.lastUserMessageEntryIndex;

  const appendWorkEntriesToPreviousAssistant = (
    groupedEntries: WorkLogEntry[],
    groupId: string,
  ): boolean => {
    const previousRow = nextRows.at(-1);
    if (
      !previousRow ||
      previousRow.kind !== "message" ||
      previousRow.message.role !== "assistant"
    ) {
      return false;
    }

    const nextInlineWorkEntries = previousRow.inlineWorkEntries
      ? [...previousRow.inlineWorkEntries, ...groupedEntries]
      : groupedEntries;

    if (groupedEntriesEqual(previousRow.inlineWorkEntries ?? [], nextInlineWorkEntries)) {
      return true;
    }

    previousRow.inlineWorkEntries = nextInlineWorkEntries;
    previousRow.inlineWorkGroupId ??= groupId;
    return true;
  };

  const flushPendingWorkGroup = (options?: { attachToPreviousAssistant?: boolean }) => {
    if (!pendingWorkGroup) return;
    const shouldAttachToPreviousAssistant = options?.attachToPreviousAssistant ?? true;
    if (
      !shouldAttachToPreviousAssistant ||
      !appendWorkEntriesToPreviousAssistant(pendingWorkGroup.groupedEntries, pendingWorkGroup.id)
    ) {
      nextRows.push(pendingWorkGroup);
    }
    pendingWorkGroup = null;
  };

  for (let index = firstIndex; index < endIndex; index += 1) {
    const timelineEntry = entries[index - firstIndex];
    if (!timelineEntry) {
      continue;
    }

    if (timelineEntry.kind === "work") {
      const run = [
        { entry: timelineEntry.entry, id: timelineEntry.id, createdAt: timelineEntry.createdAt },
      ];
      let cursor = index + 1;
      while (cursor < endIndex) {
        const nextEntry = entries[cursor - firstIndex];
        if (!nextEntry || nextEntry.kind !== "work") break;
        run.push({ entry: nextEntry.entry, id: nextEntry.id, createdAt: nextEntry.createdAt });
        cursor += 1;
      }
      // Server-posted coordinator monitor rows keep their own work row: the
      // leading/inline merges into an assistant message hide them on
      // conversation-only surfaces, so they must never join a mergeable group.
      // Background task completions do too: they separate two responses.
      for (const runEntry of run) {
        if (runEntry.entry.subagentRun) {
          flushPendingWorkGroup({ attachToPreviousAssistant: false });
          const previous = nextRows.at(-1);
          const members = runEntry.entry.subagentRun.members;
          if (
            runEntry.entry.turnId &&
            previous?.kind === "work" &&
            previous.groupedEntries.every(
              (entry) =>
                entry.subagentRun &&
                entry.turnId === runEntry.entry.turnId &&
                !entry.subagentRun.members.some((member) =>
                  members.some((next) => next.key === member.key),
                ),
            )
          ) {
            previous.groupedEntries.push(runEntry.entry);
          } else {
            nextRows.push({
              kind: "work",
              id: runEntry.id,
              createdAt: runEntry.createdAt,
              groupedEntries: [runEntry.entry],
            });
          }
          continue;
        }
        const inlineVisual = runEntry.entry.inlineVisual;
        if (inlineVisual) {
          // A visual the reply places renders inside that message. One the
          // running turn has not placed yet waits for its reply instead of
          // showing above it and then jumping into the text.
          if (
            embeddedVisualOwners.has(inlineVisual.visualId) ||
            (input.activeTurnInProgress === true &&
              runEntry.entry.turnId != null &&
              runEntry.entry.turnId === input.activeTurnId)
          ) {
            continue;
          }
          flushPendingWorkGroup({ attachToPreviousAssistant: false });
          nextRows.push({
            kind: "inline-visual",
            id: runEntry.id,
            createdAt: runEntry.createdAt,
            visual: inlineVisual,
            ...(runEntry.entry.turnId ? { turnId: runEntry.entry.turnId } : {}),
          });
          continue;
        }
        const userInputExchange = runEntry.entry.userInputExchange;
        if (userInputExchange) {
          flushPendingWorkGroup({ attachToPreviousAssistant: false });
          nextRows.push({
            kind: "user-input",
            id: runEntry.id,
            createdAt: runEntry.createdAt,
            entry: { ...runEntry.entry, userInputExchange },
          });
        } else if (isStandaloneWorkEntry(runEntry.entry) || wakesAgent(runEntry.entry)) {
          flushPendingWorkGroup();
          nextRows.push({
            kind: "work",
            id: runEntry.id,
            createdAt: runEntry.createdAt,
            groupedEntries: [runEntry.entry],
          });
        } else if (pendingWorkGroup) {
          pendingWorkGroup.groupedEntries.push(runEntry.entry);
        } else {
          pendingWorkGroup = {
            kind: "work",
            id: runEntry.id,
            createdAt: runEntry.createdAt,
            groupedEntries: [runEntry.entry],
          };
        }
      }
      index = cursor - 1;
      continue;
    }

    if (timelineEntry.kind === "proposed-plan") {
      // A plan card is a visible mid-turn artifact. Keep adjacent work as its
      // own row so final turn collapse can preserve the true chronology.
      flushPendingWorkGroup({ attachToPreviousAssistant: false });
      nextRows.push({
        kind: "proposed-plan",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        proposedPlan: timelineEntry.proposedPlan,
      });
      continue;
    }

    if (timelineEntry.kind === "message-segment") {
      // Interleaved slice of assistant text, already alternating with the tool
      // rows in timeline order. Do not merge pending work into it: segment
      // boundaries ARE tool interventions, so each segment stands alone.
      flushPendingWorkGroup({ attachToPreviousAssistant: false });
      nextRows.push({
        kind: "message-segment",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        message: timelineEntry.message,
        segmentIndex: timelineEntry.segmentIndex,
      });
      continue;
    }

    const message = timelineEntry.message;
    const leadingWorkEntries =
      message.role === "assistant" ? pendingWorkGroup?.groupedEntries : undefined;
    const leadingWorkGroupId = message.role === "assistant" ? pendingWorkGroup?.id : undefined;
    if (message.role === "assistant") {
      pendingWorkGroup = null;
    } else {
      flushPendingWorkGroup();
    }

    // A reply the provider did not tag with a turn id belongs to the live turn
    // when it follows the last user message; one tagged with another turn, or
    // any reply while no turn id exists yet, keeps its settled chrome.
    const assistantTurnStillInProgress =
      message.role === "assistant" &&
      input.activeTurnInProgress === true &&
      input.activeTurnId != null &&
      (message.turnId === input.activeTurnId ||
        (message.turnId == null && index > lastUserMessageEntryIndex));

    nextRows.push({
      kind: "message",
      id: timelineEntry.id,
      createdAt: timelineEntry.createdAt,
      message,
      ...(leadingWorkEntries ? { leadingWorkEntries } : {}),
      ...(leadingWorkGroupId ? { leadingWorkGroupId } : {}),
      durationStart: durationStartByMessageId.get(message.id) ?? message.createdAt,
      showAssistantCopyButton:
        message.role === "assistant" && terminalAssistantMessageIds.has(message.id),
      ...(continuedAssistantMessageIds.has(message.id)
        ? { assistantResponseContinues: true as const }
        : {}),
      ...(replyCopyTextByMessageId.has(message.id)
        ? { assistantReplyCopyText: replyCopyTextByMessageId.get(message.id)! }
        : {}),
      assistantCopyStreaming: message.streaming || assistantTurnStillInProgress,
      assistantTurnInProgress: assistantTurnStillInProgress,
      assistantTurnDiffSummary:
        message.role === "assistant"
          ? input.turnDiffSummaryByAssistantMessageId.get(message.id)
          : undefined,
      revertTurnCount:
        message.role === "user" ? input.revertTurnCountByUserMessageId.get(message.id) : undefined,
    });
  }

  // Keep any trailing work summary visually attached to the last answer so a
  // completed chat does not end with a detached tool-log footer.
  flushPendingWorkGroup();

  return { rows: nextRows, terminalAssistantMessageIds };
}

type TimelineRowsFinishOptions = {
  /** First row this pass owns; rows below it are settled and already final. */
  collapseFrom: number;
  terminalAssistantMessageIds: ReadonlySet<string>;
  /** Terminal answer of the whole list when the derived range has none. */
  carriedTailTerminalAssistantMessageId?: string | null;
};

// Applies the passes that read the transcript as a whole: the live boundary,
// the live status rows, settled-turn folding and the trailing live chrome.
function finishTimelineRows(
  rawRows: MessagesTimelineRow[],
  input: MessagesTimelineRowsInput,
  options: TimelineRowsFinishOptions,
): MessagesTimelineRow[] {
  const { collapseFrom } = options;
  const nextRows = rawRows;

  const liveBoundary = findLiveTurnHeaderInsertion(nextRows, input.activeTurnId ?? null);
  if (liveBoundary.resumedStartedAt) {
    // Only live rows can carry `assistantTurnInProgress`, and a settled prefix
    // is never live, so a reused prefix is left untouched.
    for (let index = collapseFrom; index < nextRows.length; index += 1) {
      const row = nextRows[index]!;
      if (
        row.kind === "message" &&
        row.message.role === "assistant" &&
        row.assistantTurnInProgress &&
        Date.parse(row.createdAt) < Date.parse(liveBoundary.resumedStartedAt)
      ) {
        row.assistantTurnInProgress = false;
        row.assistantCopyStreaming = row.message.streaming;
      }
    }
  }

  if (input.worktreeSetup) {
    nextRows.push({
      kind: "worktree-setup",
      id: "worktree-setup-row",
      steps: input.worktreeSetup.steps,
      open: input.worktreeSetupOpen,
    });
  }

  // The trailing live status: "Thinking", or the call of the moment once the
  // rows are final (see findLiveToolCallTarget below).
  if (input.isWorking && !(input.worktreeSetup && input.worktreeSetupOpen)) {
    nextRows.push({
      kind: "working",
      id: "working-indicator-row",
      createdAt: input.activeTurnStartedAt,
    });
  }

  if (input.conversationOnly !== true) {
    const detail = input.transcriptDetail ?? DEFAULT_TRANSCRIPT_DETAIL;
    if (detail === "messages") hideNonActionableWorkRows(nextRows, collapseFrom);
    const carriedTailTerminal = options.carriedTailTerminalAssistantMessageId ?? null;
    const terminalIdsForFold = carriedTailTerminal
      ? new Set([...options.terminalAssistantMessageIds, carriedTailTerminal])
      : options.terminalAssistantMessageIds;
    collapseSettledTurns(nextRows, {
      terminalAssistantMessageIds: terminalIdsForFold,
      collapseWork: detail === "standard",
      // A turn folds when the agent's own turn ends. Background subagents that
      // outlive it fold too; live ones stay at the end of the answer.
      activeTurnInProgress: input.activeTurnInProgress ?? false,
      activeTurnId: input.activeTurnId ?? null,
      activeResponseStartedAt: liveBoundary.resumedStartedAt,
      turnTimingByTurnId: input.turnTimingByTurnId,
      fromIndex: collapseFrom,
    });
  }

  if (input.conversationOnly !== true && input.turnTimingByTurnId) {
    // Per-turn bookkeeping: every turn's rows are inside one range, so the
    // settled prefix carries the markers its own pass already placed.
    markInterruptedTurnsWithoutHeader(
      collapseFrom === 0 ? nextRows : nextRows.slice(collapseFrom),
      input.turnTimingByTurnId,
    );
  }

  // The live turn wears a "Working 12s" header + hairline — the counting-up
  // twin of a settled turn's header. It anchors to the top of the active turn
  // (right after the user message that opened it, or the background task
  // completion that woke it) and needs a real start time to count from; the
  // trailing "Thinking" shimmer covers the gap before one exists. Inserted
  // after collapse so folding is untouched.
  if (
    input.conversationOnly !== true &&
    input.isWorking &&
    input.activeTurnStartedAt &&
    !(input.worktreeSetup && input.worktreeSetupOpen)
  ) {
    const { index, resumedBy, resumedStartedAt } = findLiveTurnHeaderInsertion(
      nextRows,
      input.activeTurnId ?? null,
    );
    nextRows.splice(index, 0, {
      kind: "working-header",
      id: "working-header-row",
      createdAt: resumedStartedAt ?? input.activeTurnStartedAt,
      ...(resumedBy ? { resumedBy } : {}),
    });
  }

  return nextRows;
}

// The chrome that only makes sense once the whole row list exists.
function applyTimelineTailChrome(
  finishedRows: MessagesTimelineRow[],
  input: MessagesTimelineRowsInput,
): MessagesTimelineRow[] {
  if (input.conversationOnly === true) {
    return finishedRows;
  }
  // A finished background task already shows on its own row and in the header
  // of the turn it woke ("Resumed: … finished"), so its completion line goes.
  const rows = finishedRows.filter((row) => !isBackgroundTaskCompletionRow(row));
  // The working row claims the live run and wears its call of the moment; the
  // run's group stops listing it until narration or text settles it back.
  const liveToolCall = findLiveToolCallTarget(rows);
  if (liveToolCall) {
    const workingIndex = rows.findLastIndex((row) => row.kind === "working");
    const workingRow = rows[workingIndex];
    if (workingRow?.kind === "working") {
      rows[workingIndex] = { ...workingRow, liveToolCall };
    }
  }
  return rows;
}

// Derives the whole transcript: the reference implementation every incremental
// derivation has to match row for row.
export function deriveMessagesTimelineRows(
  input: MessagesTimelineRowsInput,
): MessagesTimelineRow[] {
  const cached = timelineRowsDerivationCache.get(input.timelineEntries);
  if (cached && sameTimelineRowsInput(cached.input, input)) return cached.result;
  const built = buildTimelineRowsForRange(input, {
    entries: input.timelineEntries,
    startIndex: 0,
    lastUserMessageEntryIndex: findLastUserMessageEntryIndex(input.timelineEntries),
    embeddedVisualOwners:
      input.embeddedVisualOwners ?? collectInlineVisualEmbedOwners(input.timelineEntries),
  });
  const result = applyTimelineTailChrome(
    finishTimelineRows(built.rows, input, {
      collapseFrom: 0,
      terminalAssistantMessageIds: built.terminalAssistantMessageIds,
    }),
    input,
  );
  return rememberTimelineRowsDerivation(input, result);
}

function findLastUserMessageEntryIndex(entries: ReadonlyArray<TimelineEntry>): number {
  return entries.findLastIndex(
    (entry) => entry.kind === "message" && entry.message.role === "user",
  );
}

// Where the settled prefix ends and the live tail starts: the last request, or
// the live turn's own request when a queued message already follows it. The
// live turn's chrome anchors to its request, so it must sit in the tail.
function findSettledPrefixLength(
  entries: ReadonlyArray<TimelineEntry>,
  activeTurnId: TurnId | null,
  lastRequestIndex: number,
): number {
  if (activeTurnId == null) return findTurnOpeningRequestIndex(entries, lastRequestIndex);
  const activeRequestIndex = entries.findLastIndex(
    (entry) =>
      entry.kind === "message" &&
      entry.message.role === "user" &&
      entry.message.turnId === activeTurnId,
  );
  return findTurnOpeningRequestIndex(
    entries,
    activeRequestIndex >= 0 ? Math.min(lastRequestIndex, activeRequestIndex) : lastRequestIndex,
  );
}

// A native steer is a user message inside the turn it steers. Splitting there
// would leave that turn's rows on both sides of the boundary, and the per-turn
// passes (stop markers, folding) read a turn from one range only. Walk back to
// the request that opened the turn.
function findTurnOpeningRequestIndex(
  entries: ReadonlyArray<TimelineEntry>,
  requestIndex: number,
): number {
  let openingIndex = requestIndex;
  while (openingIndex > 0) {
    const request = entries[openingIndex];
    if (request?.kind !== "message" || request.message.role !== "user") break;
    let previousRequestIndex = openingIndex - 1;
    while (previousRequestIndex >= 0) {
      const candidate = entries[previousRequestIndex]!;
      if (candidate.kind === "message" && candidate.message.role === "user") break;
      previousRequestIndex -= 1;
    }
    if (previousRequestIndex < 0) break;
    const previousRequest = entries[previousRequestIndex]!;
    const sameTurn =
      request.message.turnId != null &&
      previousRequest.kind === "message" &&
      previousRequest.message.turnId === request.message.turnId;
    if (!sameTurn && startsNewUserTurn(request.message)) break;
    openingIndex = previousRequestIndex;
  }
  return openingIndex;
}

/**
 * Rows for the settled prefix of one transcript, kept between store flushes.
 *
 * Invariant: `rows` are exactly the rows `deriveMessagesTimelineRows` produces
 * for `entries` while the live tail keeps the shape it had when the cache was
 * written. A flush reuses them only after `timelinePrefixStillMatches` re-checks
 * every input the derivation read: the entries themselves, the turn diff and
 * revert counts travelling on the rows, per-turn timing, the flags that gate
 * live chrome, and the tail facts (which turn terminal is last, where the live
 * response clock starts). Anything that changes a settled row invalidates the
 * cache, and the prefix is derived again rather than patched.
 */
export type MessagesTimelineRowsCache = {
  /** Transcript the rows belong to; a different scope drops the cache. */
  scopeKey: string | undefined;
  /** Entries the cached rows cover; they are where the live tail starts. */
  settledCount: number;
  entries: ReadonlyArray<TimelineEntry>;
  rows: MessagesTimelineRow[];
  turnTimings: ReadonlyMap<TurnId, TurnTiming | undefined>;
  /**
   * Whether any cached row carries a turn diff summary or revert count. When
   * none does, the maps can only add chrome, which cannot be served from the
   * cache — but a row that had chrome and is now gone must still be re-checked,
   * so the fast path in `timelinePrefixStillMatches` is gated on this.
   */
  hasChrome: boolean;
  /** The last-answer terminal the prefix was folded against. */
  foldedWithTerminalAssistantMessageId: string | null;
  tailTerminalAssistantMessageId: string | null;
  embeddedVisualOwners: ReadonlyMap<string, string>;
  flags: TimelineRowsDerivationFlags;
};

type TimelineRowsDerivationFlags = {
  isWorking: boolean;
  activeTurnInProgress: boolean;
  activeTurnId: TurnId | null;
  activeTurnStartedAt: string | null;
  worktreeSetup: WorktreeSetupSnapshot | null;
  worktreeSetupOpen: boolean;
  transcriptDetail: TranscriptDetail;
  conversationOnly: boolean;
};

export type MessagesTimelineRowsDerivation = {
  rows: MessagesTimelineRow[];
  cache: MessagesTimelineRowsCache | null;
};

/**
 * Derives rows for a transcript that grows by a streaming tail, rebuilding only
 * the live response and reusing the settled prefix.
 *
 * The prefix is the entries before the last user message. A response boundary
 * restarts reply grouping, duration clocks, continuation chains and terminal
 * answers, so a prefix derived on its own produces the same rows it produces
 * inside the full list. Folding, turn markers and live chrome still run over the
 * assembled list; they start at the first live row.
 */
export function deriveMessagesTimelineRowsIncremental(
  input: MessagesTimelineRowsInput,
  cache: MessagesTimelineRowsCache | null,
  scopeKey?: string,
): MessagesTimelineRowsDerivation {
  const entries = input.timelineEntries;
  const lastUserMessageEntryIndex = findLastUserMessageEntryIndex(entries);
  const settledCount = findSettledPrefixLength(
    entries,
    input.activeTurnId ?? null,
    lastUserMessageEntryIndex,
  );
  const flags: TimelineRowsDerivationFlags = {
    isWorking: input.isWorking,
    activeTurnInProgress: input.activeTurnInProgress === true,
    activeTurnId: input.activeTurnId ?? null,
    activeTurnStartedAt: input.activeTurnStartedAt,
    worktreeSetup: input.worktreeSetup,
    worktreeSetupOpen: input.worktreeSetupOpen,
    transcriptDetail: input.transcriptDetail ?? DEFAULT_TRANSCRIPT_DETAIL,
    conversationOnly: input.conversationOnly === true,
  };
  if (settledCount <= 0) {
    return { rows: deriveMessagesTimelineRows(input), cache: null };
  }

  const embeddedVisualOwners =
    input.embeddedVisualOwners ?? collectInlineVisualEmbedOwners(entries);
  const tailBuilt = buildTimelineRowsForRange(input, {
    entries: entries.slice(settledCount),
    startIndex: settledCount,
    lastUserMessageEntryIndex,
    embeddedVisualOwners,
  });
  const tailTerminalAssistantMessageId = findTailTerminalAssistantMessageId(
    tailBuilt.rows,
    tailBuilt.terminalAssistantMessageIds,
  );
  // Adding or removing the tail's terminal can change how the last prefix turn folds.
  if (
    cache &&
    cache.tailTerminalAssistantMessageId === tailTerminalAssistantMessageId &&
    cacheMatchesFlush(cache, input, settledCount, flags, scopeKey, embeddedVisualOwners)
  ) {
    const assembled = [...cache.rows, ...tailBuilt.rows];
    const finished = finishTimelineRows(assembled, input, {
      collapseFrom: cache.rows.length,
      terminalAssistantMessageIds: tailBuilt.terminalAssistantMessageIds,
      carriedTailTerminalAssistantMessageId: cache.foldedWithTerminalAssistantMessageId,
    });
    return { rows: applyTimelineTailChrome(finished, input), cache };
  }

  const prefixBuilt = buildTimelineRowsForRange(input, {
    entries: entries.slice(0, settledCount),
    startIndex: 0,
    lastUserMessageEntryIndex,
    embeddedVisualOwners,
  });
  const finished = finishTimelineRows([...prefixBuilt.rows, ...tailBuilt.rows], input, {
    collapseFrom: 0,
    terminalAssistantMessageIds: new Set([
      ...prefixBuilt.terminalAssistantMessageIds,
      ...tailBuilt.terminalAssistantMessageIds,
    ]),
  });
  // The live tail starts at its first entry's row, which no fold ever removes.
  const firstTailRow = tailBuilt.rows[0];
  const tailStart = firstTailRow ? finished.findIndex((row) => row === firstTailRow) : -1;
  const prefixRows = tailStart > 0 ? finished.slice(0, tailStart) : null;
  // Live chrome that reached back into the prefix would be folded into the
  // cache and painted twice; keep the rows and drop the cache instead.
  const cacheable =
    prefixRows !== null &&
    !prefixRows.some((row) => row.kind === "working" || row.kind === "working-header");
  return {
    rows: applyTimelineTailChrome(finished, input),
    cache: cacheable
      ? {
          scopeKey,
          settledCount,
          entries,
          rows: prefixRows,
          turnTimings: collectPrefixTurnTimings(entries, settledCount, input.turnTimingByTurnId),
          hasChrome: prefixRows.some(
            (row) =>
              row.kind === "message" &&
              (row.assistantTurnDiffSummary !== undefined || row.revertTurnCount !== undefined),
          ),
          foldedWithTerminalAssistantMessageId:
            tailTerminalAssistantMessageId ??
            findTailTerminalAssistantMessageId(
              prefixBuilt.rows,
              prefixBuilt.terminalAssistantMessageIds,
            ),
          tailTerminalAssistantMessageId,
          embeddedVisualOwners,
          flags,
        }
      : null,
  };
}

function cacheMatchesFlush(
  cache: MessagesTimelineRowsCache,
  input: MessagesTimelineRowsInput,
  settledCount: number,
  flags: TimelineRowsDerivationFlags,
  scopeKey: string | undefined,
  embeddedVisualOwners: ReadonlyMap<string, string>,
): boolean {
  const cachedFlags = cache.flags;
  if (
    // Rows derived for another transcript can never be served for this one,
    // even when an identical entry list arrives (a sidechat copy, a fork).
    cache.scopeKey !== scopeKey ||
    cache.settledCount !== settledCount ||
    cache.entries[settledCount]?.createdAt !== input.timelineEntries[settledCount]?.createdAt ||
    cachedFlags.isWorking !== flags.isWorking ||
    cachedFlags.activeTurnInProgress !== flags.activeTurnInProgress ||
    cachedFlags.activeTurnId !== flags.activeTurnId ||
    cachedFlags.activeTurnStartedAt !== flags.activeTurnStartedAt ||
    cachedFlags.worktreeSetup !== flags.worktreeSetup ||
    cachedFlags.worktreeSetupOpen !== flags.worktreeSetupOpen ||
    cachedFlags.transcriptDetail !== flags.transcriptDetail ||
    cachedFlags.conversationOnly !== flags.conversationOnly
  ) {
    return false;
  }
  return timelinePrefixStillMatches(cache, input, settledCount, embeddedVisualOwners);
}

// Re-checks every input the cached prefix rows were derived from.
function timelinePrefixStillMatches(
  cache: MessagesTimelineRowsCache,
  input: MessagesTimelineRowsInput,
  settledCount: number,
  embeddedVisualOwners: ReadonlyMap<string, string>,
): boolean {
  const entries = input.timelineEntries;
  for (let index = 0; index < settledCount; index += 1) {
    const entry = entries[index];
    if (!sameTimelineEntry(cache.entries[index], entry)) return false;
    if (entry?.kind === "work" && entry.entry.inlineVisual) {
      const { visualId } = entry.entry.inlineVisual;
      if (cache.embeddedVisualOwners.has(visualId) !== embeddedVisualOwners.has(visualId)) {
        return false;
      }
    }
    // A live turn reaching back into the prefix owns rows there, and its live
    // chrome would change under the cache.
    if (
      entry?.kind === "message" &&
      input.activeTurnId != null &&
      entry.message.turnId === input.activeTurnId
    ) {
      return false;
    }
  }
  const diffSummaries = input.turnDiffSummaryByAssistantMessageId;
  const revertCounts = input.revertTurnCountByUserMessageId;
  // Both sides have to be empty to skip the re-read: a prefix that never carried
  // chrome still gains one when a summary or revert count arrives, and a prefix
  // that did carry chrome loses it when the maps empty out. Skipping on either
  // condition alone serves a row the full derivation would not produce.
  if (!cache.hasChrome && diffSummaries.size === 0 && revertCounts.size === 0) {
    return prefixTimingsStillMatch(cache, input);
  }
  for (const row of cache.rows) {
    if (row.kind !== "message") continue;
    const message = row.message;
    if (message.role === "assistant") {
      // A turn diff summary can land after the turn settled, and a revert
      // rewrites the count on a request; both travel on the row.
      if (diffSummaries.get(message.id) !== row.assistantTurnDiffSummary) {
        return false;
      }
    } else if (revertCounts.get(message.id) !== row.revertTurnCount) {
      return false;
    }
  }
  return prefixTimingsStillMatch(cache, input);
}

function prefixTimingsStillMatch(
  cache: MessagesTimelineRowsCache,
  input: MessagesTimelineRowsInput,
): boolean {
  for (const [turnId, timing] of cache.turnTimings) {
    if (!sameTurnTiming(input.turnTimingByTurnId?.get(turnId), timing)) return false;
  }
  return true;
}

function collectPrefixTurnTimings(
  entries: ReadonlyArray<TimelineEntry>,
  settledCount: number,
  turnTimingByTurnId: ReadonlyMap<TurnId, TurnTiming> | undefined,
): ReadonlyMap<TurnId, TurnTiming | undefined> {
  const turnTimings = new Map<TurnId, TurnTiming | undefined>();
  for (let index = 0; index < settledCount; index += 1) {
    const entry = entries[index];
    const turnId =
      entry?.kind === "message"
        ? entry.message.turnId
        : entry?.kind === "work"
          ? entry.entry.turnId
          : undefined;
    if (turnId != null && !turnTimings.has(turnId)) {
      turnTimings.set(turnId, turnTimingByTurnId?.get(turnId));
    }
  }
  return turnTimings;
}

function sameTurnTiming(left: TurnTiming | undefined, right: TurnTiming | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.startedAt === right.startedAt &&
    left.completedAt === right.completedAt &&
    left.interrupted === right.interrupted &&
    left.stoppedByUser === right.stoppedByUser &&
    left.failed === right.failed &&
    left.failureReason === right.failureReason
  );
}

// Identity first: entries are rebuilt every flush but keep the message and work
// records they wrap. A record that changed shape fails the walk, so the prefix
// is derived again instead of being reused against a changed row.
function sameTimelineEntry(
  cached: TimelineEntry | undefined,
  next: TimelineEntry | undefined,
): boolean {
  if (cached === next) return true;
  if (
    !cached ||
    !next ||
    cached.kind !== next.kind ||
    cached.id !== next.id ||
    cached.createdAt !== next.createdAt
  )
    return false;
  if (cached.kind === "message" && next.kind === "message") {
    return sameShallowRecord(cached.message, next.message);
  }
  if (cached.kind === "message-segment" && next.kind === "message-segment") {
    return (
      cached.segmentIndex === next.segmentIndex && sameShallowRecord(cached.message, next.message)
    );
  }
  if (cached.kind === "work" && next.kind === "work") {
    return sameShallowRecord(cached.entry, next.entry);
  }
  if (cached.kind === "proposed-plan" && next.kind === "proposed-plan") {
    return sameShallowRecord(cached.proposedPlan, next.proposedPlan);
  }
  return false;
}

function sameShallowRecord(left: object, right: object): boolean {
  if (left === right) return true;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  if (leftKeys.length !== Object.keys(rightRecord).length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(rightRecord, key) || leftRecord[key] !== rightRecord[key]) return false;
  }
  return true;
}

// A stopped turn opens with a "Stopped by you after Xs" header when it has a
// final assistant message. One that was stopped before writing anything (or
// with folding turned off) ends on its own rows, so its last row carries the
// turn-end marker.
function markInterruptedTurnsWithoutHeader(
  rows: MessagesTimelineRow[],
  turnTimingByTurnId: ReadonlyMap<TurnId, TurnTiming>,
): void {
  const headedTurnIds = new Set<TurnId>();
  const lastRowIndexByTurnId = new Map<TurnId, number>();
  const requestRowIndexByTurnId = new Map<TurnId, number>();
  rows.forEach((row, index) => {
    if (row.kind === "message" && row.message.role === "assistant" && row.message.turnId) {
      if (row.turnHeader) headedTurnIds.add(row.message.turnId);
      lastRowIndexByTurnId.set(row.message.turnId, index);
    } else if (row.kind === "work") {
      for (const entry of row.groupedEntries) {
        if (entry.turnId) lastRowIndexByTurnId.set(entry.turnId, index);
      }
    } else if (row.kind === "inline-visual" && row.turnId) {
      // A visual published before the stop still belongs above the stop line.
      lastRowIndexByTurnId.set(row.turnId, index);
    } else if (
      row.kind === "message" &&
      row.message.role === "user" &&
      row.message.turnId &&
      row.message.startsNewTurn !== false &&
      !requestRowIndexByTurnId.has(row.message.turnId)
    ) {
      requestRowIndexByTurnId.set(row.message.turnId, index);
    }
  });
  for (const [turnId, index] of lastRowIndexByTurnId) {
    const timing = turnTimingByTurnId.get(turnId);
    if (!timing || (!timing.interrupted && !timing.failed) || headedTurnIds.has(turnId)) continue;
    const row = rows[index]!;
    if (row.kind !== "work" && row.kind !== "message" && row.kind !== "inline-visual") continue;
    row.turnEndMarker = {
      elapsed:
        timing.startedAt && timing.completedAt
          ? (formatElapsed(timing.startedAt, timing.completedAt) ?? null)
          : null,
      outcome: timing.stoppedByUser && !timing.failed ? "stopped" : "interrupted",
      reason: timing.failureReason ?? null,
    };
  }
  // A request bound to a terminal turn is durable ownership evidence. A
  // queued, unbound request or Stop intent alone must never acquire a header.
  for (const [turnId, index] of requestRowIndexByTurnId) {
    if (lastRowIndexByTurnId.has(turnId) || headedTurnIds.has(turnId)) continue;
    const timing = turnTimingByTurnId.get(turnId);
    if (!timing?.completedAt || (!timing.interrupted && !timing.failed)) continue;
    const row = rows[index]!;
    if (row.kind !== "message") continue;
    row.turnHeader = {
      elapsed: timing.startedAt
        ? (formatElapsed(timing.startedAt, timing.completedAt) ?? null)
        : null,
      endedAt: timing.completedAt,
      outcome: timing.stoppedByUser && !timing.failed ? "stopped" : "interrupted",
      reason: timing.failureReason ?? null,
      resumedBy: null,
    };
  }
}

function earliestTimestamp(a: string, b: string): string {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return bMs < aMs ? b : a;
}

// The live turn starts at the request that opened it, so its header slots in
// right after it: requests queued behind the live turn stay below its work. A
// turn with no request of its own that a background task woke starts at that
// task's completion. A request not yet bound to its turn falls back to the
// most recent user message. Absent any user message (degenerate transcripts)
// the header leads the transcript so the "Working" copy is never lost.
function findLiveTurnHeaderInsertion(
  rows: ReadonlyArray<MessagesTimelineRow>,
  activeTurnId: TurnId | null,
): { index: number; resumedBy: TurnResumedBy[] | null; resumedStartedAt: string | null } {
  const lastCompletionIndex = rows.findLastIndex(isBackgroundTaskCompletionRow);
  const completionRow = rows[lastCompletionIndex];
  const completionBoundary = () => ({
    index: lastCompletionIndex + 1,
    resumedBy: collectResumedBy(rows, lastCompletionIndex),
    resumedStartedAt:
      completionRow?.kind === "work"
        ? collectWakeEntries(rows, lastCompletionIndex).reduce(
            (start, entry) => earliestTimestamp(start, entry.createdAt),
            completionRow.createdAt,
          )
        : null,
  });
  if (activeTurnId !== null) {
    const requestIndex = rows.findLastIndex(
      (row) =>
        row.kind === "message" &&
        row.message.role === "user" &&
        row.message.turnId === activeTurnId,
    );
    if (requestIndex >= 0) {
      // A completed answer before a newer notification proves a response
      // boundary even when the provider reuses the original request's id.
      const precedingAssistant = rows
        .slice(requestIndex + 1, lastCompletionIndex)
        .findLast(
          (row) =>
            row.kind === "message" &&
            row.message.role === "assistant" &&
            row.message.turnId === activeTurnId,
        );
      if (
        lastCompletionIndex > requestIndex &&
        precedingAssistant?.kind === "message" &&
        !precedingAssistant.message.streaming &&
        precedingAssistant.message.completedAt
      ) {
        return completionBoundary();
      }
      return { index: requestIndex + 1, resumedBy: null, resumedStartedAt: null };
    }
  }
  const lastRequestIndex = rows.findLastIndex(
    (row) => row.kind === "message" && row.message.role === "user",
  );
  if (lastCompletionIndex > lastRequestIndex) {
    return completionBoundary();
  }
  return { index: lastRequestIndex + 1, resumedBy: null, resumedStartedAt: null };
}

// Returns the terminal assistant only when it is still the transcript tail.
// A newer user message means the next turn has begun but has not produced text yet.
function isBackgroundTaskCompletionRow(row: MessagesTimelineRow): boolean {
  return row.kind === "work" && row.groupedEntries.some(wakesAgent);
}

// A finished background task or Monitor event that woke the idle agent. One
// that arrived mid-turn is ordinary work inside that turn.
function wakesAgent(entry: WorkLogEntry): boolean {
  return Boolean(
    entry.backgroundTaskCompletion ||
    (entry.monitorNotification && !entry.monitorNotification.midTurn),
  );
}

function findTailTerminalAssistantMessageId(
  rows: ReadonlyArray<MessagesTimelineRow>,
  terminalAssistantMessageIds: ReadonlySet<string>,
): string | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    // A response woken by a background task has not produced its own terminal
    // message yet; the previous response stays settled.
    if (isBackgroundTaskCompletionRow(row)) return null;
    if (row.kind !== "message") {
      continue;
    }
    return row.message.role === "assistant" && terminalAssistantMessageIds.has(row.message.id)
      ? row.message.id
      : null;
  }
  return null;
}

const collectWorkItems = (entries: ReadonlyArray<WorkLogEntry>, into: CollapsedTurnItem[]) => {
  for (const entry of entries) {
    into.push({ kind: "work", id: entry.id, entry });
  }
};

// Post-pass: collapse each *settled* turn into a single turn header
// disclosure on the turn's terminal assistant message. Unlike a per-message
// collapse, this folds every non-terminal assistant narration (preambles) AND
// the turn's tool work into one ordered group, so the transcript shows a single
// toggle + the final answer per turn (Remodex-style). The live turn stays
// expanded/inline so streaming output is never hidden behind a toggle.
function collapseSettledTurns(
  rows: MessagesTimelineRow[],
  options: {
    terminalAssistantMessageIds: ReadonlySet<string>;
    collapseWork: boolean;
    activeTurnInProgress: boolean;
    activeTurnId: TurnId | null;
    activeResponseStartedAt: string | null;
    turnTimingByTurnId: ReadonlyMap<TurnId, TurnTiming> | undefined;
    // Rows below this index are already collapsed and final: an incremental
    // derivation reuses them instead of folding them again.
    fromIndex?: number;
  },
): void {
  const { terminalAssistantMessageIds, activeTurnInProgress, activeTurnId, turnTimingByTurnId } =
    options;
  const fromIndex = options.fromIndex ?? 0;
  const lastTerminalAssistantMessageId = activeTurnInProgress
    ? findTailTerminalAssistantMessageId(rows, terminalAssistantMessageIds)
    : null;
  // The response boundary a turn's timing must not cross is the first user
  // message or wake after it. Resolving one per terminal turned this pass
  // quadratic on long threads, so it is resolved once for the whole list.
  const boundaryAtOrAfter = new Array<string | null>(rows.length);
  let nextBoundaryAt: string | null = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const candidate = rows[index]!;
    if (
      (candidate.kind === "work" && isBackgroundTaskCompletionRow(candidate)) ||
      (candidate.kind === "message" && candidate.message.role === "user")
    ) {
      nextBoundaryAt = candidate.createdAt;
    }
    boundaryAtOrAfter[index] = nextBoundaryAt;
  }
  // Folded rows leave the list once, after every fold has run: splicing inside
  // the loop shifted the indices the pass and the boundary table walk over.
  const foldedRowIndices = new Set<number>();

  for (let pass = rows.length - 1; pass >= fromIndex; pass -= 1) {
    if (foldedRowIndices.has(pass)) continue;
    const row = rows[pass]!;
    if (row.kind !== "message" || row.message.role !== "assistant") continue;
    const message = row.message;
    if (message.asyncUserInput) continue;
    // Only the terminal message of a turn owns the collapsed group.
    if (!terminalAssistantMessageIds.has(message.id)) continue;
    // Never collapse the live turn: streaming text or the in-progress turn stays
    // inline so the user sees output as it arrives.
    if (message.streaming) continue;
    const turnId = message.turnId ?? null;
    const turnIsActive =
      activeTurnInProgress &&
      (!options.activeResponseStartedAt ||
        Date.parse(message.createdAt) >= Date.parse(options.activeResponseStartedAt)) &&
      (activeTurnId != null
        ? (turnId != null && turnId === activeTurnId) ||
          message.id === lastTerminalAssistantMessageId
        : message.id === lastTerminalAssistantMessageId);
    if (turnIsActive) continue;

    // Scan back to the response boundary collecting rows to fold. Provider
    // mini-turns can have distinct turnIds inside one assistant answer, so the
    // user message boundary is the stable UI grouping point.
    const foldIndices: number[] = [];
    const recapIndices: number[] = [];
    const connectorProposalIds: string[] = [];
    // Scanning backwards, so this ends as the earliest visual the turn keeps.
    let firstKeptVisual: Extract<MessagesTimelineRow, { kind: "inline-visual" }> | null = null;
    let wokenAt: string | null = null;
    let resumedBy: TurnResumedBy[] | null = null;
    let wakeEntries: WorkLogEntry[] = [];
    for (let scan = pass - 1; scan >= 0; scan -= 1) {
      const prev = rows[scan]!;
      // The response started where a background task woke the agent; every
      // completion that arrived together woke it.
      if (isBackgroundTaskCompletionRow(prev)) {
        wokenAt = prev.kind === "work" ? prev.createdAt : null;
        resumedBy = collectResumedBy(rows, scan);
        wakeEntries = collectWakeEntries(rows, scan);
        break;
      }
      if (prev.kind === "work") {
        const connectorProposalId = prev.groupedEntries[0]?.connectorProposalId;
        if (connectorProposalId) {
          recapIndices.push(scan);
          connectorProposalIds.push(connectorProposalId);
          continue;
        }
        // Standalone rows stay visible without stopping the fold of nearby work.
        // Subagent rows fold with the turn: the Environment panel and the
        // Subagents dock list them; the ones still at work close the answer.
        if (
          !isSubagentRunWorkRow(prev.groupedEntries) &&
          prev.groupedEntries.some(isStandaloneWorkEntry)
        )
          continue;
        foldIndices.push(scan);
        continue;
      }
      if (prev.kind === "message" && prev.message.role === "assistant") {
        if (prev.message.asyncUserInput) break;
        foldIndices.push(scan);
        continue;
      }
      // A settled assistant message whose streamed text interleaved with tool
      // rows renders as message-segment slices. They are still this turn's
      // narration, so they fold too instead of stranding everything earlier
      // outside the disclosure.
      if (prev.kind === "message-segment" && !prev.message.streaming) {
        foldIndices.push(scan);
        continue;
      }
      if (
        prev.kind === "proposed-plan" ||
        prev.kind === "user-input" ||
        prev.kind === "inline-visual"
      ) {
        // The plan card, answered questions, and visuals stay visible, but they should not
        // strand earlier narration/work outside the final turn header disclosure.
        if (prev.kind === "inline-visual") firstKeptVisual = prev;
        continue;
      }
      break;
    }
    foldIndices.reverse();

    const collapsedItems: CollapsedTurnItem[] = [];
    // The disclosure folds everything back to the user boundary, so "Worked
    // for" must start where the folded segment starts. The terminal row's own
    // durationStart advances past intermediate *completed* assistant messages
    // (e.g. a failed attempt before a retry), which would report only the tail
    // of the turn instead of the full run.
    let collapsedStart = row.durationStart;
    // Provider mini-turns can split one answer across turn ids; the group runs
    // from the earliest of their starts.
    const foldedTurnIds = new Set<TurnId>(turnId ? [turnId] : []);
    // All slices of one segmented message share the same ChatMessage, so the
    // message folds once (at its first slice) to keep narration identity stable.
    const foldedSegmentMessageIds = new Set<string>();
    for (const index of foldIndices) {
      const folded = rows[index]!;
      if (
        (folded.kind === "message" || folded.kind === "message-segment") &&
        folded.message.turnId
      ) {
        foldedTurnIds.add(folded.message.turnId);
      }
      if (folded.kind === "work") {
        collapsedStart = earliestTimestamp(collapsedStart, folded.createdAt);
        if (isSubagentRunWorkRow(folded.groupedEntries)) {
          // Adjacent launches keep reading as one card inside the disclosure.
          const merged = mergeSubagentRunEntries(folded.groupedEntries);
          collapsedItems.push({ kind: "work", id: merged.id, entry: merged });
        } else {
          collectWorkItems(folded.groupedEntries, collapsedItems);
        }
      } else if (folded.kind === "message-segment") {
        collapsedStart = earliestTimestamp(collapsedStart, folded.createdAt);
        if (!foldedSegmentMessageIds.has(folded.message.id)) {
          foldedSegmentMessageIds.add(folded.message.id);
          collapsedItems.push({
            kind: "narration",
            id: folded.message.id,
            message: folded.message,
          });
        }
      } else if (folded.kind === "message" && folded.message.role === "assistant") {
        collapsedStart = earliestTimestamp(collapsedStart, folded.durationStart);
        if (folded.assistantTurnDiffSummary) {
          row.assistantTurnDiffSummary = mergeTurnDiffSummaries(
            folded.assistantTurnDiffSummary,
            row.assistantTurnDiffSummary ?? folded.assistantTurnDiffSummary,
          );
        }
        if (folded.leadingWorkEntries) collectWorkItems(folded.leadingWorkEntries, collapsedItems);
        if (folded.collapsedTurnItems) collapsedItems.push(...folded.collapsedTurnItems);
        collapsedItems.push({ kind: "narration", id: folded.message.id, message: folded.message });
        if (folded.inlineWorkEntries) collectWorkItems(folded.inlineWorkEntries, collapsedItems);
      }
    }
    // The terminal's own work rows are details around the final answer; fold
    // them into the disclosure so completed chats do not end with tool-log rows.
    if (row.leadingWorkEntries) collectWorkItems(row.leadingWorkEntries, collapsedItems);
    if (row.inlineWorkEntries) collectWorkItems(row.inlineWorkEntries, collapsedItems);

    // Message timestamps only bound the visible output: a turn without a
    // request (subagent child), a stopped turn, or a turn woken by a
    // background task would report the wrong span. Prefer the turn's own.
    const nextResponseBoundaryAt = boundaryAtOrAfter[pass + 1] ?? null;
    const timingForThisResponse = (id: TurnId) => {
      const timing = turnTimingByTurnId?.get(id);
      if (
        nextResponseBoundaryAt &&
        ((timing?.startedAt &&
          Date.parse(timing.startedAt) >= Date.parse(nextResponseBoundaryAt)) ||
          (timing?.completedAt &&
            Date.parse(timing.completedAt) >= Date.parse(nextResponseBoundaryAt)))
      )
        return undefined;
      return timing;
    };
    const turnTiming = turnId ? timingForThisResponse(turnId) : undefined;
    let turnStart: string | null = null;
    for (const foldedTurnId of foldedTurnIds) {
      const startedAt = timingForThisResponse(foldedTurnId)?.startedAt ?? null;
      if (startedAt !== null) {
        turnStart = turnStart === null ? startedAt : earliestTimestamp(turnStart, startedAt);
      }
    }
    // A provider can open the turn a woken response belongs to only when it
    // replies; that response started when the background task finished.
    if (wokenAt !== null) {
      // Consecutive wakes share this response. Its clock starts at the first,
      // while the latest wake below still guards against a stale turn end.
      turnStart = wakeEntries.reduce(
        (start, entry) => earliestTimestamp(start, entry.createdAt),
        wokenAt,
      );
    }
    // A provider can reuse the launching turn id for a notification response.
    // An earlier terminal record belongs to the launch, not the resumed work.
    const responseTiming =
      wokenAt !== null &&
      (!turnTiming?.completedAt || Date.parse(turnTiming.completedAt) < Date.parse(wokenAt))
        ? undefined
        : turnTiming;
    const responseEnd = responseTiming?.completedAt ?? message.completedAt;
    const elapsed = formatElapsed(turnStart ?? collapsedStart, responseEnd);
    // Every settled turn opens with its header, with or without work to fold.
    const header: TurnHeader = {
      elapsed: elapsed ?? null,
      endedAt: responseEnd ?? message.createdAt,
      outcome: responseTiming?.failed
        ? "interrupted"
        : responseTiming?.stoppedByUser
          ? "stopped"
          : responseTiming?.interrupted
            ? "interrupted"
            : "completed",
      reason: responseTiming?.failureReason ?? null,
      resumedBy,
    };

    // Only a successful, settled response consumes its wake; unrelated later
    // replies cannot do so. Reused-turn timing can retain an old end before the wake: discarding that
    // duration must not discard an explicit failure/stop outcome as success.
    if (
      header.outcome === "completed" &&
      !turnTiming?.failed &&
      !turnTiming?.stoppedByUser &&
      !turnTiming?.interrupted &&
      wokenAt !== null &&
      responseEnd &&
      Date.parse(responseEnd) >= Date.parse(wokenAt)
    ) {
      const consumedWakeEntries = wakeEntries.filter((entry) => {
        const completion = entry.backgroundTaskCompletion;
        return completion !== undefined && (completion.outcome ?? "finished") === "finished";
      });
      // Keep the wake's details available in Worked without duplicating a
      // completed notification between the two genuine final answers.
      if (options.collapseWork) {
        collapsedItems.unshift(
          ...consumedWakeEntries.map((entry) => ({ kind: "work" as const, id: entry.id, entry })),
        );
      }
    }

    if (connectorProposalIds.length > 0) {
      row.connectorProposalIds = [...new Set(connectorProposalIds.toReversed())];
    }

    if (!options.collapseWork) {
      const firstAssistant = foldIndices
        .map((index) => rows[index]!)
        .find(
          (candidate) => candidate.kind === "message" && candidate.message.role === "assistant",
        );
      if (firstAssistant?.kind === "message") firstAssistant.turnHeader = header;
      else row.turnHeader = header;
    } else {
      row.turnHeader = header;
      if (firstKeptVisual) {
        // The header opens the whole response; kept visuals belong to the answer
        // below it. Their row renders it, so a live frame never changes parent.
        row.turnHeaderRowId = firstKeptVisual.id;
        firstKeptVisual.turnHeaderSource = row;
      }
      if (collapsedItems.length > 0) {
        row.collapsedTurnItems = collapsedItems;
        delete row.leadingWorkEntries;
        delete row.leadingWorkGroupId;
        delete row.inlineWorkEntries;
        delete row.inlineWorkGroupId;
        recapIndices.push(...foldIndices);
      }
    }

    for (const index of recapIndices) foldedRowIndices.add(index);
  }

  if (foldedRowIndices.size > 0) {
    let writeIndex = 0;
    for (let readIndex = 0; readIndex < rows.length; readIndex += 1) {
      if (foldedRowIndices.has(readIndex)) continue;
      rows[writeIndex] = rows[readIndex]!;
      writeIndex += 1;
    }
    rows.length = writeIndex;
  }
}

// Messages hides the work log, not the controls a reader needs to unblock work
// or recover a failed turn.
function isActionableWorkEntry(entry: WorkLogEntry): boolean {
  return Boolean(
    entry.computerControlDenied ||
    entry.computerSetupRequired ||
    entry.connectorProposalId ||
    entry.automation?.proposalState === "pending" ||
    entry.turnFailure,
  );
}

function hideNonActionableWorkRows(rows: MessagesTimelineRow[], start: number): void {
  let kept = start;
  for (let index = start; index < rows.length; index++) {
    const row = rows[index]!;
    // Wake rows split resumed responses. Tail chrome removes them after timing and grouping.
    if (row.kind === "work" && !isBackgroundTaskCompletionRow(row)) {
      row.groupedEntries = row.groupedEntries.filter(isActionableWorkEntry);
      if (row.groupedEntries.length === 0) continue;
    } else if (row.kind === "message") {
      const leading = row.leadingWorkEntries?.filter(isActionableWorkEntry);
      if (leading?.length) row.leadingWorkEntries = leading;
      else {
        delete row.leadingWorkEntries;
        delete row.leadingWorkGroupId;
      }
      const inline = row.inlineWorkEntries?.filter(isActionableWorkEntry);
      if (inline?.length) row.inlineWorkEntries = inline;
      else {
        delete row.inlineWorkEntries;
        delete row.inlineWorkGroupId;
      }
    }
    rows[kept++] = row;
  }
  rows.length = kept;
}

// The background tasks whose completion rows end at `index`, oldest first.
function collectWakeEntries(
  rows: ReadonlyArray<MessagesTimelineRow>,
  index: number,
): WorkLogEntry[] {
  const entries: WorkLogEntry[] = [];
  for (let scan = index; scan >= 0; scan -= 1) {
    const row = rows[scan]!;
    if (!isBackgroundTaskCompletionRow(row) || row.kind !== "work") break;
    entries.unshift(...row.groupedEntries.filter(wakesAgent));
  }
  return entries;
}

function collectResumedBy(
  rows: ReadonlyArray<MessagesTimelineRow>,
  index: number,
): TurnResumedBy[] | null {
  const resumedBy = collectWakeEntries(rows, index).map((entry): TurnResumedBy => {
    const completion = entry.backgroundTaskCompletion;
    const monitor = entry.monitorNotification;
    return {
      description: completion?.description ?? monitor?.name ?? null,
      outcome:
        completion?.outcome ??
        (monitor?.outcome === "completed" ? "finished" : monitor?.outcome) ??
        "finished",
    };
  });
  return resumedBy.length > 0 ? resumedBy : null;
}

// Reuses stable row references so streaming updates only invalidate rows whose
// visible content actually changed.
export function computeStableMessagesTimelineRows(
  rows: MessagesTimelineRow[],
  previous: StableMessagesTimelineRowsState,
): StableMessagesTimelineRowsState {
  const next = new Map<string, MessagesTimelineRow>();
  let anyChanged = rows.length !== previous.byId.size;

  const result = rows.map((row, index) => {
    const prevRow = previous.byId.get(row.id);
    const nextRow = prevRow && isRowUnchanged(prevRow, row) ? prevRow : row;
    next.set(row.id, nextRow);
    if (!anyChanged && previous.result[index] !== nextRow) {
      anyChanged = true;
    }
    return nextRow;
  });

  return anyChanged ? { byId: next, result } : previous;
}

function stringArraysEqual(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function workLogSubagentActionsEqual(
  a: WorkLogEntry["subagentAction"],
  b: WorkLogEntry["subagentAction"],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.tool === b.tool &&
    a.status === b.status &&
    a.summaryText === b.summaryText &&
    a.model === b.model &&
    a.prompt === b.prompt
  );
}

function workLogSubagentsEqual(
  left: WorkLogEntry["subagents"],
  right: WorkLogEntry["subagents"],
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.length !== right.length) return false;
  return left.every((a, index) => {
    const b = right[index];
    return (
      b !== undefined &&
      a.threadId === b.threadId &&
      a.providerThreadId === b.providerThreadId &&
      a.resolvedThreadId === b.resolvedThreadId &&
      a.agentId === b.agentId &&
      a.nickname === b.nickname &&
      a.role === b.role &&
      a.model === b.model &&
      a.prompt === b.prompt &&
      a.rawStatus === b.rawStatus &&
      a.latestUpdate === b.latestUpdate &&
      a.title === b.title &&
      a.statusLabel === b.statusLabel &&
      a.isActive === b.isActive
    );
  });
}

// The subagent card's per-subagent step and outcome are visible row content too.
function workLogSubagentRunsEqual(a: WorkLogEntry["subagentRun"], b: WorkLogEntry["subagentRun"]) {
  if (a === b) return true;
  if (!a || !b || a.members.length !== b.members.length) return false;
  return a.members.every((member, index) => {
    const other = b.members[index];
    return (
      other !== undefined &&
      member.key === other.key &&
      member.launchedAt === other.launchedAt &&
      member.latestStep === other.latestStep &&
      member.outcome === other.outcome &&
      member.failure === other.failure &&
      member.settledAt === other.settledAt &&
      member.nextLaunchedAt === other.nextLaunchedAt
    );
  });
}

// Automation card fields are visible row content, so stale equality would freeze the transcript UI.
function workLogAutomationsEqual(a: WorkLogEntry["automation"], b: WorkLogEntry["automation"]) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.cadenceLabel === b.cadenceLabel &&
    a.proposalState === b.proposalState
  );
}

function workLogSynaraThreadCreationsEqual(
  a: WorkLogEntry["synaraThreadCreation"],
  b: WorkLogEntry["synaraThreadCreation"],
) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.operationId !== b.operationId ||
    a.requestedCount !== b.requestedCount ||
    a.createdCount !== b.createdCount ||
    a.environmentId !== b.environmentId ||
    a.hostName !== b.hostName ||
    a.threads.length !== b.threads.length
  ) {
    return false;
  }
  return a.threads.every((thread, index) => {
    const other = b.threads[index];
    return (
      other !== undefined &&
      thread.threadId === other.threadId &&
      thread.title === other.title &&
      thread.provider === other.provider &&
      thread.model === other.model &&
      thread.environment === other.environment &&
      thread.status === other.status
    );
  });
}

function workLogToolOutputsEqual(
  a: NonNullable<WorkLogEntry["toolDetails"]>["output"],
  b: NonNullable<WorkLogEntry["toolDetails"]>["output"],
) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.output === b.output &&
    a.stdout === b.stdout &&
    a.stderr === b.stderr &&
    a.exitCode === b.exitCode &&
    a.truncated === b.truncated
  );
}

function workLogToolEditsEqual(
  left: NonNullable<WorkLogEntry["toolDetails"]>["edits"],
  right: NonNullable<WorkLogEntry["toolDetails"]>["edits"],
) {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.length !== right.length) return false;
  return left.every((edit, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      edit.path === other.path &&
      edit.oldText === other.oldText &&
      edit.newText === other.newText
    );
  });
}

function workLogToolDetailsEqual(a: WorkLogEntry["toolDetails"], b: WorkLogEntry["toolDetails"]) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.command === b.command &&
    a.diff === b.diff &&
    a.diffUnavailable === b.diffUnavailable &&
    a.content === b.content &&
    stringArraysEqual(a.files, b.files) &&
    workLogToolOutputsEqual(a.output, b.output) &&
    workLogToolEditsEqual(a.edits, b.edits)
  );
}

function workLogLiveActivitiesEqual(
  a: WorkLogEntry["liveActivity"],
  b: WorkLogEntry["liveActivity"],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.state === b.state &&
    a.label === b.label &&
    a.startedAt === b.startedAt &&
    a.lastActivityAt === b.lastActivityAt &&
    a.detail === b.detail &&
    a.progress === b.progress &&
    a.elapsedSeconds === b.elapsedSeconds
  );
}

function workLogNestedToolCallsEqual(
  a: WorkLogEntry["nestedToolCalls"],
  b: WorkLogEntry["nestedToolCalls"],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((call, index) => {
    const other = b[index]!;
    return (
      call.tool === other.tool &&
      call.status === other.status &&
      (call.input === other.input || JSON.stringify(call.input) === JSON.stringify(other.input))
    );
  });
}

function workLogEntryContentEqual(a: WorkLogEntry, b: WorkLogEntry): boolean {
  return (
    a.id === b.id &&
    a.createdAt === b.createdAt &&
    a.turnId === b.turnId &&
    a.label === b.label &&
    a.detail === b.detail &&
    a.toolTitle === b.toolTitle &&
    a.command === b.command &&
    a.rawCommand === b.rawCommand &&
    a.preview === b.preview &&
    a.tone === b.tone &&
    a.itemType === b.itemType &&
    a.requestKind === b.requestKind &&
    a.grantedCommandApproval === b.grantedCommandApproval &&
    a.activityKind === b.activityKind &&
    a.reasoningStatus === b.reasoningStatus &&
    a.toolName === b.toolName &&
    a.toolCallId === b.toolCallId &&
    a.toolStatus === b.toolStatus &&
    a.mcpServer === b.mcpServer &&
    workLogNestedToolCallsEqual(a.nestedToolCalls, b.nestedToolCalls) &&
    stringArraysEqual(a.changedFiles, b.changedFiles) &&
    workLogSubagentActionsEqual(a.subagentAction, b.subagentAction) &&
    workLogSubagentsEqual(a.subagents, b.subagents) &&
    workLogSubagentRunsEqual(a.subagentRun, b.subagentRun) &&
    workLogAutomationsEqual(a.automation, b.automation) &&
    a.connectorProposalId === b.connectorProposalId &&
    a.secretRequest?.requestId === b.secretRequest?.requestId &&
    a.secretRequest?.status === b.secretRequest?.status &&
    workLogSynaraThreadCreationsEqual(a.synaraThreadCreation, b.synaraThreadCreation) &&
    workLogLiveActivitiesEqual(a.liveActivity, b.liveActivity) &&
    workLogToolDetailsEqual(a.toolDetails, b.toolDetails) &&
    workLogBackgroundTasksEqual(a.backgroundTask, b.backgroundTask) &&
    a.userInputExchange === b.userInputExchange
  );
}

function workLogEntryArraysEqual(
  left: ReadonlyArray<WorkLogEntry> | undefined,
  right: ReadonlyArray<WorkLogEntry> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.length !== right.length) return false;
  return left.every((entry, index) => workLogEntryContentEqual(entry, right[index]!));
}

function collapsedTurnItemsEqual(
  left: ReadonlyArray<CollapsedTurnItem> | undefined,
  right: ReadonlyArray<CollapsedTurnItem> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const other = right[index]!;
    if (item.kind !== other.kind || item.id !== other.id) return false;
    if (item.kind === "work" && other.kind === "work") {
      return workLogEntryContentEqual(item.entry, other.entry);
    }
    if (item.kind === "narration" && other.kind === "narration") {
      return item.message === other.message;
    }
    return false;
  });
}

function resumedByEqual(
  left: ReadonlyArray<TurnResumedBy> | null,
  right: ReadonlyArray<TurnResumedBy> | null,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every(
    (item, index) =>
      item.description === right[index]!.description && item.outcome === right[index]!.outcome,
  );
}

function turnHeadersEqual(left: TurnHeader | undefined, right: TurnHeader | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.elapsed === right.elapsed &&
    left.endedAt === right.endedAt &&
    left.outcome === right.outcome &&
    left.reason === right.reason &&
    resumedByEqual(left.resumedBy, right.resumedBy)
  );
}

function turnEndMarkersEqual(
  left: TurnEndMarker | undefined,
  right: TurnEndMarker | undefined,
): boolean {
  return (
    left === right ||
    Boolean(
      left &&
      right &&
      left.elapsed === right.elapsed &&
      left.outcome === right.outcome &&
      left.reason === right.reason,
    )
  );
}

function workLogBackgroundTasksEqual(
  a: WorkLogEntry["backgroundTask"],
  b: WorkLogEntry["backgroundTask"],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.taskId === b.taskId &&
    a.status === b.status &&
    a.command === b.command &&
    a.description === b.description &&
    a.startedAt === b.startedAt &&
    a.completedAt === b.completedAt &&
    a.completionActivityId === b.completionActivityId &&
    a.exitCode === b.exitCode
  );
}

function isRowUnchanged(a: MessagesTimelineRow, b: MessagesTimelineRow): boolean {
  // Reused rows — every settled row of an incrementally derived transcript —
  // are unchanged by definition.
  if (a === b) return true;
  if (a.kind !== b.kind || a.id !== b.id) return false;

  switch (a.kind) {
    case "working": {
      const bw = b as typeof a;
      const aDisplay = a.liveToolCall?.display ?? null;
      const bDisplay = bw.liveToolCall?.display ?? null;
      return (
        a.createdAt === bw.createdAt &&
        a.liveToolCall?.groupId === bw.liveToolCall?.groupId &&
        a.liveToolCall?.chunkId === bw.liveToolCall?.chunkId &&
        a.liveToolCall?.entryOnly === bw.liveToolCall?.entryOnly &&
        aDisplay?.tone === bDisplay?.tone &&
        (aDisplay === bDisplay ||
          (aDisplay !== null &&
            bDisplay !== null &&
            workLogEntryContentEqual(aDisplay.entry, bDisplay.entry)))
      );
    }

    case "working-header": {
      const bh = b as typeof a;
      return (
        a.createdAt === bh.createdAt && resumedByEqual(a.resumedBy ?? null, bh.resumedBy ?? null)
      );
    }

    case "worktree-setup": {
      const bw = b as typeof a;
      return (
        a.open === bw.open &&
        a.steps.length === bw.steps.length &&
        a.steps.every((step, index) => {
          const other = bw.steps[index]!;
          return step.id === other.id && step.status === other.status && step.label === other.label;
        })
      );
    }

    case "proposed-plan":
      return a.proposedPlan === (b as typeof a).proposedPlan;

    case "user-input":
      return a.entry.userInputExchange === (b as typeof a).entry.userInputExchange;

    case "inline-visual": {
      const bv = b as typeof a;
      return (
        a.visual === bv.visual &&
        turnEndMarkersEqual(a.turnEndMarker, bv.turnEndMarker) &&
        (a.turnHeaderSource === undefined || bv.turnHeaderSource === undefined
          ? a.turnHeaderSource === bv.turnHeaderSource
          : isRowUnchanged(a.turnHeaderSource, bv.turnHeaderSource))
      );
    }

    case "work":
      return (
        a.createdAt === (b as typeof a).createdAt &&
        turnEndMarkersEqual(a.turnEndMarker, (b as typeof a).turnEndMarker) &&
        workLogEntryArraysEqual(a.groupedEntries, (b as typeof a).groupedEntries)
      );

    case "message": {
      const bm = b as typeof a;
      return (
        a.message === bm.message &&
        workLogEntryArraysEqual(a.leadingWorkEntries, bm.leadingWorkEntries) &&
        a.leadingWorkGroupId === bm.leadingWorkGroupId &&
        workLogEntryArraysEqual(a.inlineWorkEntries, bm.inlineWorkEntries) &&
        a.inlineWorkGroupId === bm.inlineWorkGroupId &&
        collapsedTurnItemsEqual(a.collapsedTurnItems, bm.collapsedTurnItems) &&
        stringArraysEqual(a.connectorProposalIds, bm.connectorProposalIds) &&
        turnHeadersEqual(a.turnHeader, bm.turnHeader) &&
        a.turnHeaderRowId === bm.turnHeaderRowId &&
        turnEndMarkersEqual(a.turnEndMarker, bm.turnEndMarker) &&
        a.durationStart === bm.durationStart &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantResponseContinues === bm.assistantResponseContinues &&
        a.assistantReplyCopyText === bm.assistantReplyCopyText &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming &&
        a.assistantTurnInProgress === bm.assistantTurnInProgress &&
        a.assistantTurnDiffSummary === bm.assistantTurnDiffSummary &&
        a.revertTurnCount === bm.revertTurnCount
      );
    }

    case "message-segment": {
      const bm = b as typeof a;
      return a.message === bm.message && a.segmentIndex === bm.segmentIndex;
    }
  }
}

const EMPTY_INLINE_VISUALS: ReadonlyMap<string, InlineVisualActivityPayload> = new Map();
const EMPTY_INLINE_VISUAL_OWNERS: ReadonlyMap<string, string> = new Map();

/** Every visual the transcript holds, by id, for replies that place them in their text. */
export function collectInlineVisuals(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlyMap<string, InlineVisualActivityPayload> {
  let visuals: Map<string, InlineVisualActivityPayload> | null = null;
  for (const entry of timelineEntries) {
    if (entry.kind === "work" && entry.entry.inlineVisual) {
      visuals ??= new Map();
      visuals.set(entry.entry.inlineVisual.visualId, entry.entry.inlineVisual);
    }
  }
  return visuals ?? EMPTY_INLINE_VISUALS;
}

/** Only the last visible assistant reply in the publishing turn can place its visual. */
export function collectInlineVisualEmbedOwners(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyMap<string, string> {
  let turnByVisual: Map<string, string> | null = null;
  for (const entry of entries) {
    if (entry.kind === "work" && entry.entry.inlineVisual && entry.entry.turnId) {
      turnByVisual ??= new Map();
      turnByVisual.set(entry.entry.inlineVisual.visualId, entry.entry.turnId);
    }
  }
  if (!turnByVisual) {
    return EMPTY_INLINE_VISUAL_OWNERS;
  }
  const visualTurnIds = new Set(turnByVisual.values());
  const replyByTurn = new Map<string, { id: string; text: string }>();
  for (const entry of entries) {
    if (
      (entry.kind === "message" || entry.kind === "message-segment") &&
      entry.message.role === "assistant" &&
      entry.message.turnId &&
      visualTurnIds.has(entry.message.turnId)
    ) {
      replyByTurn.set(entry.message.turnId, entry.message);
    }
  }
  const owners = new Map<string, string>();
  for (const [turnId, reply] of replyByTurn) {
    for (const id of readInlineVisualEmbedIds(reply.text)) {
      if (turnByVisual.get(id) === turnId) owners.set(id, reply.id);
    }
  }
  return owners;
}
