import { t } from "~/i18n";
// FILE: SubagentRunCard.logic.ts
// Purpose: Folds routed subagent work into entries for its invocations, and
// derives each transcript card's rows (identity, live state, current action,
// durations, result preview, nested subagents) and its
// header counts.
// Layer: Chat transcript logic
// Exports: foldSubagentRunWorkEntries, deriveSubagentRunCard, scanSubagentRunCards,
// summarizeRunningAgents, and the card model types

import { ThreadId, type ModelSelection, type TurnId } from "@synara/contracts";
import { storedModelDisplaySlug } from "@synara/shared/model";

import {
  deriveWorkLogEntries,
  formatClockDuration,
  isRoutedSubagentWorkEntry,
  isSubagentStateOnlyWorkEntry,
  type WorkLogEntry,
  type WorkLogSubagent,
  type WorkLogSubagentRun,
  type WorkLogSubagentRunMember,
  type RunningSubagentTasks,
  type SubagentTaskEnd,
} from "../../session-logic";
import {
  formatSubagentModelLabel,
  humanizeSubagentStatus,
  normalizeSubagentStatusKind,
  resolveSubagentPresentationForThread,
  resolveSubagentThreadStatusKind,
  withoutClaudePrefix,
  type SubagentStatusKind,
} from "../../lib/subagentPresentation";
import {
  formatThreadModelSummaryLabel,
  resolveThreadModelSummary,
} from "../../lib/threadModelSummary";
import type { Thread } from "../../types";
import {
  mergeSubagentSnapshots,
  toSubagentStripItem,
  type ComposerSubagentStripItem,
} from "./ComposerSubagentStrip.logic";

const SUBAGENT_RUN_ENTRY_ID_PREFIX = "subagent-run:";
const OUTCOME_PREVIEW_MAX_LENGTH = 160;

type MutableRunMember = {
  -readonly [Key in keyof WorkLogSubagentRunMember]: WorkLogSubagentRunMember[Key];
};

interface RunDraft {
  anchorIndex: number;
  anchor: WorkLogEntry;
  subagentByKey: Map<string, WorkLogSubagent>;
  memberByKey: Map<string, MutableRunMember>;
}

function runKeyForEntry(entry: WorkLogEntry): string {
  return `entry:${entry.id}`;
}

function isTerminalStatus(status: string | null | undefined): boolean {
  const kind = normalizeSubagentStatusKind(status ?? null);
  return kind === "completed" || kind === "failed" || kind === "stopped";
}

// A launching call that itself failed carries the reason in its output.
function launchFailure(entry: WorkLogEntry): string | null {
  if (normalizeSubagentStatusKind(entry.subagentAction?.status ?? null) !== "failed") {
    return null;
  }
  const text = (entry.detail ?? "").trim();
  return text.length > 0 ? text : null;
}

function progressStep(entry: WorkLogEntry): string | null {
  const text = (entry.detail ?? entry.preview ?? "").trim();
  return text.length > 0 ? text : null;
}

/**
 * Each launching call retains its position; adjacent calls group after timeline ordering. A
 * repeat launch/resume of a child opens another invocation, even in that turn.
 * Later state-only calls (wait, close, settled) update its latest invocation,
 * and progress reports feed the matching invocation's current step. State-only
 * calls about unknown subagents are dropped, as before.
 */
export function foldSubagentRunWorkEntries(
  entries: ReadonlyArray<WorkLogEntry>,
): ReadonlyArray<WorkLogEntry> {
  const runs = new Map<string, RunDraft>();
  const runKeyBySubagentKey = new Map<string, string>();
  const droppedIndexes = new Set<number>();

  entries.forEach((entry, index) => {
    if (!isRoutedSubagentWorkEntry(entry)) {
      return;
    }
    droppedIndexes.add(index);
    const stateOnly = isSubagentStateOnlyWorkEntry(entry);
    for (const subagent of entry.subagents ?? []) {
      const key = subagent.threadId;
      // A resume starts another invocation in its launching turn. State-only
      // reports may arrive in later parent turns and still settle the last run.
      let runKey = runKeyForEntry(entry);
      const previousRun = runs.get(runKeyBySubagentKey.get(key) ?? "");
      let knownRun =
        stateOnly || previousRun?.anchor.turnId === entry.turnId ? previousRun : runs.get(runKey);
      if (
        !stateOnly &&
        knownRun?.subagentByKey.has(key) &&
        knownRun.anchor.id !== entry.id &&
        (/^(?:spawn|resume)[_-]?agent$/i.test(entry.subagentAction?.tool ?? "") ||
          isTerminalStatus(knownRun.subagentByKey.get(key)?.rawStatus))
      ) {
        // A parent may finish and resume the same child more than once in a
        // single turn. Keep each invocation's outcome and clock; an input to
        // an already running child remains an update to its current run.
        runKey = `entry:${entry.id}`;
        knownRun = runs.get(runKey);
      }
      if (knownRun?.subagentByKey.has(key)) {
        const previous = knownRun.subagentByKey.get(key);
        knownRun.subagentByKey.set(
          key,
          previous ? mergeSubagentSnapshots(previous, subagent) : subagent,
        );
        const member = knownRun.memberByKey.get(key);
        if (member && member.settledAt === null && isTerminalStatus(subagent.rawStatus)) {
          member.settledAt = entry.createdAt;
        }
        continue;
      }
      if (stateOnly) {
        continue;
      }
      const previousMember = previousRun?.memberByKey.get(key);
      if (previousMember && previousRun !== knownRun) {
        previousMember.nextLaunchedAt = entry.createdAt;
      }
      let run = runs.get(runKey);
      if (!run) {
        run = {
          anchorIndex: index,
          anchor: entry,
          subagentByKey: new Map(),
          memberByKey: new Map(),
        };
        runs.set(runKey, run);
      }
      run.subagentByKey.set(key, subagent);
      run.memberByKey.set(key, {
        key,
        launchedAt: entry.createdAt,
        latestStep: null,
        outcome: null,
        failure: launchFailure(entry),
        settledAt: null,
      });
      runKeyBySubagentKey.set(key, runKey);
      if (subagent.providerThreadId) {
        runKeyBySubagentKey.set(subagent.providerThreadId, runKey);
      }
    }
  });

  if (droppedIndexes.size === 0) {
    return entries;
  }

  const invocationsBySubagentKey = new Map<
    string,
    Array<{ run: RunDraft; member: MutableRunMember }>
  >();
  for (const run of runs.values()) {
    for (const member of run.memberByKey.values()) {
      const providerThreadId = run.subagentByKey.get(member.key)?.providerThreadId;
      for (const alias of new Set([member.key, providerThreadId ?? member.key])) {
        const invocations = invocationsBySubagentKey.get(alias) ?? [];
        invocations.push({ run, member });
        invocationsBySubagentKey.set(alias, invocations);
      }
    }
  }

  // A subagent's progress reports become its row's current step.
  entries.forEach((entry, index) => {
    const progress = entry.subagentProgress;
    if (!progress) {
      return;
    }
    const invocations = (invocationsBySubagentKey.get(progress.toolUseId) ?? []).filter(
      ({ run }) => !entry.turnId || run.anchor.turnId === entry.turnId,
    );
    // Late reports retain their original invocation even when the parent
    // turn is reused. A lone launch retains the existing timestamp fallback.
    const member = (
      invocations.findLast(
        ({ member }) => Date.parse(entry.createdAt) >= Date.parse(member.launchedAt),
      ) ?? invocations[0]
    )?.member;
    if (!member) {
      return;
    }
    member.latestStep = progressStep(entry) ?? member.latestStep;
    member.outcome = progress.outcome ?? member.outcome;
    droppedIndexes.add(index);
  });

  const runByAnchorIndex = new Map([...runs.values()].map((run) => [run.anchorIndex, run]));
  const folded: WorkLogEntry[] = [];
  entries.forEach((entry, index) => {
    const run = runByAnchorIndex.get(index);
    if (run) {
      folded.push(toSubagentRunEntry(run));
      return;
    }
    if (!droppedIndexes.has(index)) {
      folded.push(entry);
    }
  });
  return folded;
}

function toSubagentRunEntry(run: RunDraft): WorkLogEntry {
  const { anchor } = run;
  return {
    id: `${SUBAGENT_RUN_ENTRY_ID_PREFIX}${anchor.id}`,
    createdAt: anchor.createdAt,
    ...(anchor.sequence !== undefined ? { sequence: anchor.sequence } : {}),
    ...(anchor.turnId !== undefined ? { turnId: anchor.turnId } : {}),
    label: "Subagents",
    // Not a tool call: it never folds into "Ran N tool calls" or the inline
    // tool cap, and renders in the status block of its message.
    tone: "info",
    itemType: "collab_agent_tool_call",
    subagents: [...run.subagentByKey.values()],
    subagentRun: { members: [...run.memberByKey.values()] },
  };
}

export function isSubagentRunWorkEntry(
  entry: Pick<WorkLogEntry, "subagentRun">,
): entry is WorkLogEntry & { subagentRun: WorkLogSubagentRun } {
  return entry.subagentRun !== undefined;
}

// ── Card model ────────────────────────────────────────────────────────────────

export type SubagentRunPhase =
  | "starting"
  | "running"
  | "waiting"
  | "unreported"
  | "done"
  | "failed"
  | "stopped"
  | "interrupted";

export interface SubagentRunAction {
  /** The shell command the subagent is (or was last) running. */
  command: string | null;
  /** A plain description when the step is not a shell command. */
  label: string | null;
}

/** What a row's model label reads from. */
export interface SubagentRunModel {
  /** The child's selection, or the parent's until the child is known. */
  selection: ModelSelection;
  /** The model and effort the launch asked for, over the selection's own. */
  requestedModel: string | null;
  requestedEffort: string | null;
}

export interface SubagentRunRow {
  key: string;
  /** Identity, status, and the task-control handle Stop/background use. */
  item: ComposerSubagentStripItem;
  /** The child thread, once it is known. */
  threadId: ThreadId | null;
  /** Null when neither the child nor the parent thread is known. */
  model: SubagentRunModel | null;
  phase: SubagentRunPhase;
  startedAtMs: number | null;
  endedAtMs: number | null;
  action: SubagentRunAction | null;
  /** One-line result preview (done) or cause (failed). */
  outcomeText: string | null;
  nested: SubagentRunRow[];
}

export interface SubagentRunCounts {
  running: number;
  done: number;
  failed: number;
  stopped: number;
  interrupted: number;
}

export interface SubagentRunCardModel {
  rows: SubagentRunRow[];
  /** Subagents launched by the card's subagents, at any depth. */
  nestedCount: number;
  /** Over every row, nested ones included. */
  counts: SubagentRunCounts;
  isLive: boolean;
  /** Every subagent ended because it was stopped. */
  allStopped: boolean;
  startedAtMs: number | null;
  endedAtMs: number | null;
}

export type SubagentRunThread = Pick<
  Thread,
  | "id"
  | "title"
  | "createdAt"
  | "error"
  | "session"
  | "latestTurn"
  | "messages"
  | "activities"
  | "modelSelection"
  | "parentThreadId"
  | "sourceThreadId"
  | "subagentAgentId"
  | "subagentNickname"
  | "subagentRole"
>;

function parseTimeMs(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

interface InvocationWindow {
  startedAtMs: number | null;
  endedAtMs: number | null;
  beforeMs: number | null;
}

function withinInvocation(value: string | null | undefined, window: InvocationWindow): boolean {
  const time = parseTimeMs(value);
  return (
    time !== null &&
    (window.startedAtMs === null || time >= window.startedAtMs) &&
    (window.endedAtMs === null || time <= window.endedAtMs) &&
    (window.beforeMs === null || time < window.beforeMs)
  );
}

const invocationThreads = new WeakMap<SubagentRunThread, Map<string, SubagentRunThread>>();

// Child threads are reusable; their current session/error/latest turn must not
// overwrite an older invocation. Cache the bounded view as live clocks tick.
function threadForInvocation(
  thread: SubagentRunThread,
  window: InvocationWindow,
): SubagentRunThread {
  const key = `${window.startedAtMs}:${window.endedAtMs}:${window.beforeMs}`;
  let views = invocationThreads.get(thread);
  const cached = views?.get(key);
  if (cached) return cached;
  const latestTurnMatches = thread.latestTurn
    ? withinInvocation(thread.latestTurn.startedAt ?? thread.latestTurn.requestedAt, window)
    : window.beforeMs === null;
  const view: SubagentRunThread = {
    ...thread,
    messages: thread.messages.filter((message) => withinInvocation(message.createdAt, window)),
    activities: thread.activities.filter((activity) =>
      withinInvocation(activity.createdAt, window),
    ),
    latestTurn: latestTurnMatches ? thread.latestTurn : null,
    session: latestTurnMatches ? thread.session : null,
    error: latestTurnMatches ? thread.error : null,
  };
  if (!views) {
    views = new Map();
    invocationThreads.set(thread, views);
  }
  views.set(key, view);
  return view;
}

/** A child's tool work so far: its latest step and how many tool calls it made. */
export interface SubagentToolProgress {
  action: SubagentRunAction | null;
  steps: number;
}

const childProgressByActivities = new WeakMap<
  SubagentRunThread["activities"],
  SubagentToolProgress
>();

// The child's latest tool step and tool-call count, cached per activity array:
// rows re-derive every second while a subagent runs, but these only change
// with new activity.
export function deriveSubagentToolProgress(
  activities: SubagentRunThread["activities"],
): SubagentToolProgress {
  const cached = childProgressByActivities.get(activities);
  if (cached !== undefined) {
    return cached;
  }
  let action: SubagentRunAction | null = null;
  let steps = 0;
  if (activities.length > 0) {
    // The activity array already belongs to this invocation, including tools
    // without a provider turn ID and earlier child turns within the same run.
    const entries = deriveWorkLogEntries(activities, undefined);
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]!;
      if (entry.tone !== "tool" || entry.subagentRun || (entry.subagents?.length ?? 0) > 0) {
        continue;
      }
      steps += 1;
      if (action) {
        continue;
      }
      const command = entry.command?.trim() || null;
      const label = (entry.toolTitle ?? entry.label).trim() || null;
      action = command ? { command, label: null } : label ? { command: null, label } : null;
    }
  }
  const progress = { action, steps };
  childProgressByActivities.set(activities, progress);
  return progress;
}

function latestChildAction(thread: SubagentRunThread): SubagentRunAction | null {
  return deriveSubagentToolProgress(thread.activities).action;
}

// Progress steps read "Running <what>"; the row already says the verb.
function actionFromStep(step: string | null): SubagentRunAction | null {
  const label = step?.replace(/^running\s+/i, "").trim();
  return label ? { command: null, label } : null;
}

export function firstLinePreview(text: string | null | undefined): string | null {
  const line = text
    ?.split(/\r?\n/)
    .map((candidate) =>
      candidate
        .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s+)/, "")
        .replace(/\*\*|__/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .find((candidate) => candidate.length > 0 && !candidate.startsWith("```"));
  if (!line) {
    return null;
  }
  return line.length > OUTCOME_PREVIEW_MAX_LENGTH
    ? `${line.slice(0, OUTCOME_PREVIEW_MAX_LENGTH - 1).trimEnd()}…`
    : line;
}

function latestAssistantText(thread: SubagentRunThread): string | null {
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index]!;
    if (message.role === "assistant" && !message.streaming && message.text.trim().length > 0) {
      return message.text;
    }
  }
  return null;
}

function phaseFromStatusKind(
  statusKind: SubagentStatusKind | null,
  outcome: WorkLogSubagentRunMember["outcome"],
): SubagentRunPhase | null {
  // A task completion that says stopped/failed is more specific than a
  // generic "finished" from the child's session.
  if (outcome === "stopped" && statusKind !== "running") return "stopped";
  if (outcome === "failed" && statusKind !== "running") return "failed";
  switch (statusKind) {
    case "running":
      return "running";
    case "queued":
      return "starting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    default:
      return outcome === "completed" ? "done" : null;
  }
}

function isTerminalPhase(phase: SubagentRunPhase): boolean {
  return phase === "done" || phase === "failed" || phase === "stopped" || phase === "interrupted";
}

// Once the provider runtime has ended, nothing it launched is still at work,
// whatever end the stream never got to report.
function retireLivePhase(phase: SubagentRunPhase, runtimeRetired: boolean): SubagentRunPhase {
  return runtimeRetired && (phase === "running" || phase === "starting") ? "stopped" : phase;
}

// A direct subagent's state. The launching call's own "completed" is not used:
// Codex spawn calls (and Claude background launches) complete as soon as the
// subagent starts. What counts, in order: the subagent's own reported state,
// its task completion, live work on its thread, a failed launch, its thread's
// latest turn, and, while the launching turn runs, its thread existing.
function directRowPhase(input: {
  subagent: WorkLogSubagent;
  member: WorkLogSubagentRunMember | undefined;
  thread: SubagentRunThread | undefined;
  launchTurnLive: boolean;
  taskEnd: SubagentTaskEnd | undefined;
  background: boolean;
}): SubagentRunPhase | null {
  const { subagent, member, thread, launchTurnLive, taskEnd, background } = input;
  if (/^(interrupted|aborted)$/i.test(subagent.rawStatus?.trim() ?? "")) {
    return "interrupted";
  }
  const rawKind = normalizeSubagentStatusKind(subagent.rawStatus ?? null);
  if (rawKind === "completed" || rawKind === "failed" || rawKind === "stopped") {
    return phaseFromStatusKind(rawKind, null);
  }
  const outcome = taskEnd?.outcome ?? member?.outcome;
  if (outcome) {
    return phaseFromStatusKind(null, outcome);
  }
  if (subagent.rawStatus === "unreported") return "unreported";
  if (subagent.isActive) {
    return "running";
  }
  if (member?.failure) {
    return "failed";
  }
  // A background launch ends the child's first turn at once; until its task
  // completes, it is still at work.
  if (background) {
    return "running";
  }
  const threadPhase = thread
    ? phaseFromStatusKind(resolveSubagentThreadStatusKind(thread), null)
    : null;
  if (threadPhase) {
    return threadPhase;
  }
  // Its thread exists, so it started; Codex children have no session or
  // closing turn to say more while the launching turn runs.
  if (rawKind === "running" || (launchTurnLive && thread !== undefined)) {
    return "running";
  }
  if (rawKind === "queued") {
    return "starting";
  }
  // Codex children report no end of their own: once the launching turn is
  // over with nothing else known, the launch call having completed is all
  // there is to go on.
  return launchTurnLive ? null : "done";
}

function outcomeTextFor(
  phase: SubagentRunPhase,
  thread: SubagentRunThread | undefined,
  launchFailureText: string | null = null,
) {
  if (phase === "done") return thread ? firstLinePreview(latestAssistantText(thread)) : null;
  if (phase === "failed") {
    return firstLinePreview(
      thread?.error ?? launchFailureText ?? (thread ? latestAssistantText(thread) : null),
    );
  }
  return null;
}

function rowTiming(
  phase: SubagentRunPhase,
  launchedAt: string | null,
  thread: SubagentRunThread | undefined,
  reportedEndAt: string | null = null,
  background = false,
): { startedAtMs: number | null; endedAtMs: number | null } {
  const startedAtMs =
    parseTimeMs(launchedAt) ??
    parseTimeMs(thread?.latestTurn?.startedAt) ??
    parseTimeMs(thread?.createdAt);
  // The parent's own report of the end wins; a background child's turn ends at
  // launch, so its thread's turn end says nothing about the subagent.
  const endedAtMs = isTerminalPhase(phase)
    ? (parseTimeMs(reportedEndAt) ??
      (background ? null : parseTimeMs(thread?.latestTurn?.completedAt)))
    : null;
  return {
    startedAtMs,
    endedAtMs:
      startedAtMs !== null && endedAtMs !== null && endedAtMs < startedAtMs ? null : endedAtMs,
  };
}

// Every card on a thread looks its children up in the same threads array.
const threadsByIdCache = new WeakMap<
  ReadonlyArray<SubagentRunThread>,
  ReadonlyMap<string, SubagentRunThread>
>();

function threadsById(
  threads: ReadonlyArray<SubagentRunThread>,
): ReadonlyMap<string, SubagentRunThread> {
  let byId = threadsByIdCache.get(threads);
  if (!byId) {
    byId = new Map(threads.map((thread) => [thread.id as string, thread]));
    threadsByIdCache.set(threads, byId);
  }
  return byId;
}

function providerThreadIdFromChildId(childThreadId: string, rootThreadId: string | null): string {
  const prefix = rootThreadId ? `subagent:${rootThreadId}:` : null;
  return prefix && childThreadId.startsWith(prefix)
    ? childThreadId.slice(prefix.length)
    : childThreadId;
}

function nestedRowsFor(input: {
  translate: typeof t;
  spawningThreadId: ThreadId;
  threads: ReadonlyArray<SubagentRunThread>;
  rootThreadId: ThreadId | null;
  visited: Set<string>;
  launchTurnLive: boolean;
  runtimeRetired: boolean;
  window: InvocationWindow;
}): SubagentRunRow[] {
  return input.threads
    .filter(
      (thread) =>
        thread.sourceThreadId === input.spawningThreadId &&
        thread.id !== input.spawningThreadId &&
        withinInvocation(thread.createdAt, input.window) &&
        !input.visited.has(thread.id),
    )
    .toSorted((left, right) => (left.createdAt < right.createdAt ? -1 : 1))
    .map((child) => {
      const thread = threadForInvocation(child, input.window);
      input.visited.add(thread.id);
      const statusKind = resolveSubagentThreadStatusKind(thread);
      const nested = nestedRowsFor({ ...input, spawningThreadId: thread.id });
      const ownPhase = retireLivePhase(
        phaseFromStatusKind(statusKind, null) ?? (input.launchTurnLive ? "running" : "done"),
        input.runtimeRetired,
      );
      const phase = ownPhase === "running" && nested.some(isRowLive) ? "waiting" : ownPhase;
      const presentation = resolveSubagentPresentationForThread({ thread, threads: input.threads });
      const statusLabel = humanizeSubagentStatus(statusKind);
      const item: ComposerSubagentStripItem = {
        kind: "subagent",
        key: thread.id,
        threadId: thread.id,
        providerThreadId: providerThreadIdFromChildId(thread.id, input.rootThreadId),
        primaryLabel: presentation.nickname ?? presentation.primaryLabel,
        fullLabel: presentation.fullLabel,
        accentColor: presentation.accentColor,
        role: presentation.role,
        modelLabel: formatSubagentModelLabel(
          storedModelDisplaySlug(thread.modelSelection.model, thread.modelSelection.provider),
        ),
        statusLabel: statusLabel ? input.translate(statusLabel) : undefined,
        statusKind,
        isActive: statusKind === "running",
        isViewed: false,
        isBackground: false,
      };
      return {
        key: thread.id,
        item,
        threadId: thread.id,
        model: { selection: thread.modelSelection, requestedModel: null, requestedEffort: null },
        phase,
        ...rowTiming(phase, null, thread),
        action: latestChildAction(thread),
        outcomeText: outcomeTextFor(phase, thread),
        nested,
      };
    });
}

function isRowLive(row: SubagentRunRow): boolean {
  return row.phase === "running" || row.phase === "waiting" || row.phase === "starting";
}

function flattenRows(rows: ReadonlyArray<SubagentRunRow>): SubagentRunRow[] {
  return rows.flatMap((row) => [row, ...flattenRows(row.nested)]);
}

function taskEndForLaunch(
  end: SubagentTaskEnd | undefined,
  launchedAt: string | undefined,
  nextLaunchedAt?: string,
) {
  const launchedAtMs = parseTimeMs(launchedAt);
  const nextLaunchedAtMs = parseTimeMs(nextLaunchedAt);
  if (launchedAtMs === null) return end;
  let matching: SubagentTaskEnd | undefined;
  for (let candidate = end; candidate; candidate = candidate.previous) {
    const endedAtMs = parseTimeMs(candidate.endedAt);
    if (
      endedAtMs !== null &&
      endedAtMs >= launchedAtMs &&
      (nextLaunchedAtMs === null || endedAtMs < nextLaunchedAtMs)
    )
      matching = candidate;
  }
  return matching;
}

export function deriveSubagentRunCard(input: {
  translate?: typeof t;
  subagents: ReadonlyArray<WorkLogSubagent>;
  run: WorkLogSubagentRun;
  threads: ReadonlyArray<SubagentRunThread>;
  /** The thread whose transcript shows the card (the subagents' parent). */
  parentThreadId: ThreadId | null;
  backgroundedProviderThreadIds?: ReadonlySet<string>;
  /** False once the turn that launched them is over (defaults to live). */
  launchTurnLive?: boolean;
  /** Parent-side task completions, keyed by launching tool call id. */
  taskEndByToolUseId?: ReadonlyMap<string, SubagentTaskEnd>;
  /** The thread's provider runtime has ended (see isSessionRuntimeRetired). */
  runtimeRetired?: boolean;
}): SubagentRunCardModel {
  const translate = input.translate ?? t;
  const launchTurnLive = input.launchTurnLive ?? true;
  const runtimeRetired = input.runtimeRetired === true;
  const threadById = threadsById(input.threads);
  const memberByKey = new Map(input.run.members.map((member) => [member.key, member]));
  const backgrounded = input.backgroundedProviderThreadIds ?? new Set<string>();
  const visited = new Set<string>();
  // Before its child thread is known, a subagent runs on its parent's selection.
  const parentSelection = input.parentThreadId
    ? (threadById.get(input.parentThreadId)?.modelSelection ?? null)
    : null;

  const rows = input.subagents.map((subagent): SubagentRunRow => {
    const key = subagent.threadId;
    const member = memberByKey.get(key);
    const child =
      threadById.get(subagent.resolvedThreadId ?? "") ??
      (input.parentThreadId
        ? threadById.get(`subagent:${input.parentThreadId}:${subagent.providerThreadId ?? key}`)
        : undefined);
    const taskEnd = taskEndForLaunch(
      input.taskEndByToolUseId?.get(subagent.providerThreadId ?? key),
      member?.launchedAt,
      member?.nextLaunchedAt,
    );
    const window: InvocationWindow = {
      startedAtMs: parseTimeMs(member?.launchedAt),
      endedAtMs: parseTimeMs(taskEnd?.endedAt ?? member?.settledAt),
      beforeMs: parseTimeMs(member?.nextLaunchedAt),
    };
    const thread = child ? threadForInvocation(child, window) : undefined;
    const item = toSubagentStripItem(key, subagent, backgrounded, null, translate);
    const selection = thread?.modelSelection ?? parentSelection;
    if (thread) visited.add(thread.id);
    const nested = thread
      ? nestedRowsFor({
          translate,
          spawningThreadId: thread.id,
          threads: input.threads,
          rootThreadId: input.parentThreadId,
          visited,
          launchTurnLive,
          runtimeRetired,
          window,
        })
      : [];
    const ownPhase = retireLivePhase(
      directRowPhase({
        subagent,
        member,
        thread,
        launchTurnLive,
        taskEnd,
        background: item.isBackground,
      }) ?? "starting",
      runtimeRetired,
    );
    const phase = ownPhase === "running" && nested.some(isRowLive) ? "waiting" : ownPhase;
    const childAction = thread ? latestChildAction(thread) : null;
    return {
      key,
      item,
      threadId:
        thread?.id ??
        (subagent.resolvedThreadId ? ThreadId.makeUnsafe(subagent.resolvedThreadId) : null),
      model: selection
        ? {
            selection,
            requestedModel: subagent.model ?? null,
            requestedEffort: subagent.effort ?? null,
          }
        : null,
      phase,
      ...rowTiming(
        phase,
        member?.launchedAt ?? null,
        thread,
        taskEnd?.endedAt ?? member?.settledAt ?? null,
        item.isBackground,
      ),
      action: childAction ?? actionFromStep(member?.latestStep ?? null),
      outcomeText:
        phase === "unreported"
          ? firstLinePreview(subagent.latestUpdate)
          : outcomeTextFor(phase, thread, member?.failure ?? null),
      nested,
    };
  });

  const allRows = flattenRows(rows);
  const counts: SubagentRunCounts = { running: 0, done: 0, failed: 0, stopped: 0, interrupted: 0 };
  for (const row of allRows) {
    if (isRowLive(row)) counts.running += 1;
    else if (row.phase === "done") counts.done += 1;
    else if (row.phase === "failed") counts.failed += 1;
    else if (row.phase === "interrupted") counts.interrupted += 1;
    else if (row.phase === "stopped") counts.stopped += 1;
  }
  const startTimes = allRows.flatMap((row) => (row.startedAtMs !== null ? [row.startedAtMs] : []));
  const endTimes = allRows.flatMap((row) => (row.endedAtMs !== null ? [row.endedAtMs] : []));
  const isLive = counts.running > 0;
  return {
    rows,
    nestedCount: allRows.length - rows.length,
    counts,
    isLive,
    allStopped: !isLive && allRows.length > 0 && counts.stopped === allRows.length,
    startedAtMs: startTimes.length > 0 ? Math.min(...startTimes) : null,
    endedAtMs: !isLive && endTimes.length > 0 ? Math.max(...endTimes) : null,
  };
}

// ── Presentation ─────────────────────────────────────────────────────────────

/**
 * A row's model as the composer names it, without the "Claude" the provider
 * glyph already says: "Opus 5.5 · High". A bare Claude alias the launch asked
 * for ("opus") names its release. Effort is the launch's worker tier, else the
 * selection's: a subagent inherits the effort of the session that launched it.
 */
export function formatSubagentRunModelLabel(
  model: SubagentRunModel,
  translate: typeof t = t,
): string | undefined {
  const summary = resolveThreadModelSummary(
    model.requestedModel ? { ...model.selection, model: model.requestedModel } : model.selection,
    undefined,
    translate,
    model.requestedEffort,
  );
  return summary ? withoutClaudePrefix(formatThreadModelSummaryLabel(summary)) : undefined;
}

export function subagentRunPhaseStatusKind(phase: SubagentRunPhase): SubagentStatusKind {
  switch (phase) {
    case "running":
    case "waiting":
      return "running";
    case "starting":
      return "queued";
    case "unreported":
      return "idle";
    case "done":
      return "completed";
    case "failed":
      return "failed";
    case "stopped":
    case "interrupted":
      return "stopped";
  }
}

function elapsedLabel(
  startedAtMs: number | null,
  endedAtMs: number | null,
  live: boolean,
  nowMs: number,
): string | null {
  if (startedAtMs === null) return null;
  const end = live ? nowMs : endedAtMs;
  return end === null ? null : formatClockDuration(Math.max(0, end - startedAtMs));
}

export type SubagentRunRowDetail =
  | { kind: "action"; action: SubagentRunAction }
  | { kind: "outcome"; text: string }
  | { kind: "was-running"; action: SubagentRunAction };

export interface SubagentRunRowDescription {
  statusKind: SubagentStatusKind;
  /** Present tense while live, past tense once it ended. */
  word: string;
  durationLabel: string | null;
  detail: SubagentRunRowDetail | null;
}

export function describeSubagentRunRow(
  row: SubagentRunRow,
  options: { nowMs: number; allStopped: boolean },
): SubagentRunRowDescription {
  const live = isRowLive(row);
  const durationLabel = elapsedLabel(row.startedAtMs, row.endedAtMs, live, options.nowMs);
  const statusKind = subagentRunPhaseStatusKind(row.phase);
  switch (row.phase) {
    case "starting":
      return { statusKind, word: "Starting", durationLabel: null, detail: null };
    case "unreported":
      return {
        statusKind,
        word: "Status unknown",
        durationLabel: null,
        detail: row.outcomeText ? { kind: "outcome", text: row.outcomeText } : null,
      };
    case "running":
      return {
        statusKind,
        word: "Running",
        durationLabel,
        detail: row.action ? { kind: "action", action: row.action } : null,
      };
    case "waiting": {
      const liveNested = row.nested.filter(isRowLive).length;
      return {
        statusKind,
        word: `Waiting for its ${liveNested === 1 ? "subagent" : "subagents"}`,
        durationLabel,
        detail: null,
      };
    }
    case "done":
      return {
        statusKind,
        word: "Done",
        durationLabel,
        detail: row.outcomeText ? { kind: "outcome", text: row.outcomeText } : null,
      };
    case "failed":
      return {
        statusKind,
        word: "Failed",
        durationLabel,
        detail: row.outcomeText ? { kind: "outcome", text: row.outcomeText } : null,
      };
    case "stopped":
    case "interrupted":
      return {
        statusKind,
        word: row.phase === "interrupted" ? "Interrupted" : "Stopped",
        durationLabel,
        detail: row.action ? { kind: "was-running", action: row.action } : null,
      };
  }
}

export interface SubagentRunHeaderDescription {
  /** "Created subagent" / "Created 3 subagents". */
  title: string;
  /** The one subagent's name when the card holds a single launch. */
  subject: string | null;
  nestedLabel: string | null;
  segments: ReadonlyArray<{ text: string; tone: "running" | "failed" | null }>;
  durationLabel: string | null;
}

// "Created 2 subagents · 1 running · 12s" while live; "Created 3 subagents ·
// 1 done · 1 failed · 1 stopped · 21s" after, or "· stopped ·" when every one
// was stopped. A single launch names its subagent and drops the counts:
// "Created subagent Explore auth · running · 4s". Only the running and failed
// segments take a hue.
export function describeSubagentRunHeader(
  card: SubagentRunCardModel,
  nowMs: number,
  translate: typeof t = t,
): SubagentRunHeaderDescription {
  const single = card.rows.length === 1;
  const count = (value: number, word: string) => (single ? word : `${value} ${word}`);
  const segments: Array<{ text: string; tone: "running" | "failed" | null }> = [];
  if (card.isLive) {
    segments.push({ text: count(card.counts.running, "running"), tone: "running" });
  } else if (card.allStopped) {
    segments.push({ text: "stopped", tone: null });
  } else {
    if (card.counts.done > 0) segments.push({ text: count(card.counts.done, "done"), tone: null });
    if (card.counts.failed > 0)
      segments.push({ text: count(card.counts.failed, "failed"), tone: "failed" });
    if (card.counts.stopped > 0)
      segments.push({ text: count(card.counts.stopped, "stopped"), tone: null });
    if (card.counts.interrupted > 0)
      segments.push({ text: count(card.counts.interrupted, "interrupted"), tone: null });
  }
  return {
    title: translate("chat:subagentsCreated", { count: card.rows.length }),
    subject: single ? (card.rows[0]?.item.primaryLabel ?? null) : null,
    nestedLabel: card.nestedCount > 0 ? `+${card.nestedCount} nested` : null,
    segments,
    durationLabel: elapsedLabel(card.startedAtMs, card.endedAtMs, card.isLive, nowMs),
  };
}

export function collectLiveSubagentRunItems(
  rows: ReadonlyArray<SubagentRunRow>,
): ComposerSubagentStripItem[] {
  return flattenRows(rows)
    .filter(isRowLive)
    .map((row) => row.item);
}

/** Whether the turn that launched a card's subagents is still in progress. */
export function isLaunchTurnLive(
  entry: Pick<WorkLogEntry, "turnId">,
  liveTurnId: TurnId | null | undefined,
): boolean {
  return !entry.turnId || entry.turnId === liveTurnId;
}

export interface SubagentRunScanInput {
  entries: ReadonlyArray<WorkLogEntry>;
  threads: ReadonlyArray<SubagentRunThread>;
  parentThreadId: ThreadId | null;
  /** The parent turn still in progress, if any. */
  liveTurnId: TurnId | null;
  taskEndByToolUseId?: ReadonlyMap<string, SubagentTaskEnd>;
  backgroundedProviderThreadIds?: ReadonlySet<string>;
  runtimeRetired?: boolean;
}

export interface SubagentRunCardScan {
  /** The newest card with a subagent still at work: the floating chip's card. */
  latestRunningCard: { entryId: string; runningCount: number } | null;
  /** Provider thread ids of the live rows across every card, nested ones included. */
  liveProviderThreadIds: ReadonlySet<string>;
  /** Child thread ids of the live rows that have one. */
  liveThreadIds: ReadonlySet<string>;
  /** Provider thread ids of every row, live or settled. */
  coveredProviderThreadIds: ReadonlySet<string>;
  /** Work entry ids of the cards with a row still live; settled cards fold with their turn. */
  liveCardEntryIds: ReadonlySet<string>;
}

export const EMPTY_SUBAGENT_RUN_SCAN: SubagentRunCardScan = Object.freeze({
  latestRunningCard: null,
  liveProviderThreadIds: new Set<string>(),
  liveThreadIds: new Set<string>(),
  coveredProviderThreadIds: new Set<string>(),
  liveCardEntryIds: new Set<string>(),
});

function deriveEntrySubagentRunCard(
  entry: WorkLogEntry,
  run: WorkLogSubagentRun,
  input: SubagentRunScanInput,
): SubagentRunCardModel {
  return deriveSubagentRunCard({
    subagents: entry.subagents ?? [],
    run,
    threads: input.threads,
    parentThreadId: input.parentThreadId,
    launchTurnLive: isLaunchTurnLive(entry, input.liveTurnId),
    ...(input.taskEndByToolUseId ? { taskEndByToolUseId: input.taskEndByToolUseId } : {}),
    ...(input.backgroundedProviderThreadIds
      ? { backgroundedProviderThreadIds: input.backgroundedProviderThreadIds }
      : {}),
    ...(input.runtimeRetired ? { runtimeRetired: true } : {}),
  });
}

/**
 * Every transcript card's rows in one pass: which subagents are still at work
 * (a subagent resumed by a later card counts once) and the newest card among
 * them, so the composer capsule and the floating chip agree with the cards.
 */
export function scanSubagentRunCards(input: SubagentRunScanInput): SubagentRunCardScan {
  let latestRunningCard: SubagentRunCardScan["latestRunningCard"] = null;
  const liveProviderThreadIds = new Set<string>();
  const liveThreadIds = new Set<string>();
  const coveredProviderThreadIds = new Set<string>();
  const liveCardEntryIds = new Set<string>();
  for (let index = input.entries.length - 1; index >= 0; index -= 1) {
    const entry = input.entries[index]!;
    if (!entry.subagentRun) continue;
    const card = deriveEntrySubagentRunCard(entry, entry.subagentRun, input);
    if (latestRunningCard === null && card.counts.running > 0) {
      latestRunningCard = { entryId: entry.id, runningCount: card.counts.running };
    }
    for (const row of flattenRows(card.rows)) {
      coveredProviderThreadIds.add(row.item.providerThreadId);
      if (!isRowLive(row)) continue;
      liveCardEntryIds.add(entry.id);
      liveProviderThreadIds.add(row.item.providerThreadId);
      if (row.threadId) liveThreadIds.add(row.threadId);
    }
  }
  return coveredProviderThreadIds.size === 0
    ? EMPTY_SUBAGENT_RUN_SCAN
    : {
        latestRunningCard,
        liveProviderThreadIds,
        liveThreadIds,
        coveredProviderThreadIds,
        liveCardEntryIds,
      };
}

/**
 * Adjacent cards from one turn render as one card: their members and subagents
 * join under the first entry's identity.
 */
export function mergeSubagentRunEntries(entries: ReadonlyArray<WorkLogEntry>): WorkLogEntry {
  const first = entries[0]!;
  if (entries.length === 1) return first;
  return {
    ...first,
    subagents: entries.flatMap((entry) => entry.subagents ?? []),
    subagentRun: {
      members: entries.flatMap((entry) => entry.subagentRun?.members ?? []),
      entryIds: entries.map((entry) => entry.id),
    },
  };
}

export interface RunningAgentsSummary {
  count: number;
  /** Transcript entry to bring into view: the newest card or agent row still at work. */
  targetEntryId: string | null;
}

export const NO_RUNNING_AGENTS: RunningAgentsSummary = Object.freeze({
  count: 0,
  targetEntryId: null,
});

const AGENT_LAUNCH_TOOLS = new Set(["task", "subtask", "agent", "spawnagent"]);

// An agent call still in flight that has no subagent of its own yet, or never
// gets one (OpenCode's foreground `task`).
function isInFlightAgentCall(entry: WorkLogEntry): entry is WorkLogEntry & { toolCallId: string } {
  if (entry.itemType !== "collab_agent_tool_call" || !entry.toolCallId) return false;
  if (entry.subagentRun || (entry.subagents?.length ?? 0) > 0) return false;
  const action = entry.subagentAction;
  if (!action || !AGENT_LAUNCH_TOOLS.has(action.tool.toLowerCase().replace(/[^a-z]/g, ""))) {
    return false;
  }
  return normalizeSubagentStatusKind(action.status) === "running";
}

/**
 * Agents still at work anywhere in the thread: the cards' live rows, then the
 * subagent tasks no live row shows (OpenCode, Droid, Omp, or a resumed agent
 * whose card has settled), then running child threads nothing else accounts for
 * (Antigravity, or a card that fell out of the activity window), then agent
 * calls of the live turn that never got a card.
 */
export function summarizeRunningAgents(input: {
  scan: SubagentRunCardScan;
  tasks: RunningSubagentTasks;
  runningChildThreadIds: ReadonlyArray<ThreadId>;
  rootThreadId: ThreadId | null;
  entries: ReadonlyArray<WorkLogEntry>;
  liveTurnId: TurnId | null;
}): RunningAgentsSummary {
  const { scan, tasks } = input;
  const countedKeys = new Set<string>();
  const countedTaskIds = new Set<string>();
  for (const task of tasks.running) {
    const key = task.toolUseId ?? task.taskId;
    if (scan.liveProviderThreadIds.has(key)) continue;
    // A settled row stands for its task until the task's own end arrives; a
    // task started again after an end is a resume the card does not show.
    if (scan.coveredProviderThreadIds.has(key) && !task.resumed) continue;
    countedKeys.add(key);
    countedTaskIds.add(task.taskId);
  }
  for (const threadId of input.runningChildThreadIds) {
    const key = providerThreadIdFromChildId(threadId, input.rootThreadId);
    if (scan.liveThreadIds.has(threadId) || scan.liveProviderThreadIds.has(key)) continue;
    // An agent the task model tracks is counted, or settled, by its task.
    if (tasks.trackedKeys.has(key)) continue;
    countedKeys.add(key);
  }
  if (input.liveTurnId !== null) {
    for (const entry of input.entries) {
      if (entry.turnId !== input.liveTurnId || !isInFlightAgentCall(entry)) continue;
      const key = entry.toolCallId;
      if (scan.coveredProviderThreadIds.has(key) || tasks.trackedKeys.has(key)) continue;
      countedKeys.add(key);
    }
  }
  const count = scan.liveProviderThreadIds.size + countedKeys.size;
  if (count === 0) return NO_RUNNING_AGENTS;
  const runningCardId = scan.latestRunningCard?.entryId ?? null;
  let targetEntryId: string | null = null;
  for (let index = input.entries.length - 1; index >= 0; index -= 1) {
    const entry = input.entries[index]!;
    if (
      entry.id === runningCardId ||
      (entry.backgroundTask !== undefined && countedTaskIds.has(entry.backgroundTask.taskId)) ||
      (entry.toolCallId !== undefined && countedKeys.has(entry.toolCallId)) ||
      (entry.subagentRun !== undefined &&
        (entry.subagents ?? []).some((subagent) =>
          countedKeys.has(subagent.providerThreadId ?? subagent.threadId),
        ))
    ) {
      targetEntryId = entry.id;
      break;
    }
  }
  return { count, targetEntryId };
}

/** A child's own view shares the outcome and clock its launching card reports. */
export function findLatestSubagentThreadRun(
  input: SubagentRunScanInput & { childThreadId: ThreadId },
): SubagentRunRow | null {
  for (let index = input.entries.length - 1; index >= 0; index -= 1) {
    const entry = input.entries[index]!;
    if (!entry.subagentRun) continue;
    const card = deriveEntrySubagentRunCard(entry, entry.subagentRun, input);
    const row = flattenRows(card.rows).find(
      (candidate) => candidate.threadId === input.childThreadId,
    );
    if (row) return row;
  }
  return null;
}
