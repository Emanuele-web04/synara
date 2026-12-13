// FILE: mateThread.logic.ts
// Purpose: The rows of a mate's thread on the Mates page (HoloBot's thread row model,
//          engine/view/thread.ts + thread/fold.ts), built from Synara's timeline entries: a date
//          separator at the start, after an hour's gap and on a new day; messages grouped by side
//          within five minutes; SynMate cards, hand-offs received and task cards among them; worker
//          status rows; failed turns; answered approvals (their card settled on the answer,
//          where it waited). Each Hub task of the mate shows once, as a card at the place of
//          its latest activity. It is a chat of messages: tool, reasoning and rule rows stay out
//          (the typing row says what the mate is doing, in plain words: stepWords.ts, never a step
//          it was refused); SILENT replies and automation check-ins never show, and neither does a
//          delegation's internal prompt (its brief stands in). A reply written in parts (text
//          between tool calls) is a bubble per part; once its turn is over, all but the last fold
//          into one "earlier messages" row (HoloBot's message logic). Also where a hand-off stands
//          once its delegation left the client's snapshot, the brief inside a Hub delegation's
//          prompt (a mate's task thread), whether the running turn is a check-in, what the typing
//          row shows (a check-in stays quiet until it does something), and which replies a stop
//          cut off.
// Layer: Web domain logic (pure)
// Exports: MateThreadRow, MateMessageRow, buildMateThreadRows, answeredApprovalsOf, latestStep,
//          replyStreaming, delegationBriefFromPrompt, hubWorkBriefFromPrompt, checkinTurnRunning,
//          mateTyping, handoffState, HandoffState, withinHandoffGrace, workingAfterReply,
//          foldEarlierReplies, stoppedReplyKeys

import {
  MATE_DELEGATION_MESSAGE_PREFIX,
  MATE_RULE_ALLOWED_ACTIVITY_KIND,
  type MateDelegationState,
  type HubWorkItem,
  type InlineVisualActivityPayload,
  type OrchestrationThreadActivity,
  type TurnId,
} from "@synara/contracts";
import {
  isCoordinatorCheckinUserMessage,
  isPendingSilentCoordinatorCheckinReply,
  isSilentCoordinatorCheckinReply,
} from "@synara/shared/coordinatorCheckin";

import { collectInlineVisualEmbedOwners } from "../components/chat/MessagesTimeline.logic";
import { textSegmentsCoverText } from "../messageTextSegments";
import { deriveAnsweredApprovals, type AnsweredApproval } from "../pendingInteractionDerivation";
import type { ChatMessage } from "../types";
import type { TimelineEntry, WorkLogEntry, WorkLogMatesNotice } from "../workLog";
import { stepWords, type StepNames } from "./stepWords";

/** A separator follows an hour's silence and opens each new day. */
const SEPARATOR_GAP_MS = 60 * 60 * 1000;
/** Messages from one side within five minutes sit close together. */
const GROUP_MS = 5 * 60 * 1000;

export type MateThreadRow =
  /** A centered date over what follows (`at`: when it is labeled from). */
  | { readonly kind: "separator"; readonly key: string; readonly at: string }
  /** A bubble; `groupStart`: the first of a run from one side (more space above);
   * `joinedBelow`: the next bubble continues its run (their facing corners join). */
  | {
      readonly kind: "message";
      readonly key: string;
      readonly message: ChatMessage;
      readonly artifacts?: readonly InlineVisualActivityPayload[];
      readonly groupStart: boolean;
      readonly joinedBelow?: boolean;
    }
  /** Work another mate handed to this one: its "Message from" line, with the brief (null when no
   * brief is known: never the internal prompt). `at`: when it arrived. */
  | {
      readonly kind: "from";
      readonly key: string;
      readonly delegationId: string;
      readonly brief: string | null;
      readonly at: string;
    }
  /** A SynMate card (`mates.*` activity): delegation, choice or control line. */
  | {
      readonly kind: "card";
      readonly key: string;
      readonly entryId: string;
      readonly notice: WorkLogMatesNotice;
    }
  /** An artifact the mate did not place inside its reply. */
  | {
      readonly kind: "artifact";
      readonly key: string;
      readonly visual: InlineVisualActivityPayload;
      readonly at: string;
    }
  /** A worker status row (a worker notice no task card stands for). */
  | { readonly kind: "system"; readonly key: string; readonly entry: WorkLogEntry }
  /** The replies a settled turn said before its last one, folded (foldEarlierReplies). */
  | {
      readonly kind: "earlier";
      readonly key: string;
      readonly turnId: TurnId;
      readonly rows: readonly MateMessageRow[];
    }
  /** An approval the user answered: its card, settled on the answer, where it waited. */
  | { readonly kind: "approval"; readonly key: string; readonly answered: AnsweredApproval }
  /** A turn that failed (or paused at a usage limit), with its recovery. */
  | { readonly kind: "failure"; readonly key: string; readonly entry: WorkLogEntry }
  /** One Hub task of this mate, as a card. */
  | { readonly kind: "task"; readonly key: string; readonly task: HubWorkItem };

export type MateMessageRow = Extract<MateThreadRow, { kind: "message" }>;

type Content = Exclude<MateThreadRow, { kind: "separator" | "earlier" }>;
type Placed = { readonly row: Content; readonly at: number; readonly iso: string };

const parse = (iso: string, fallback: number) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : fallback;
};

const localDay = (ms: number) => {
  const date = new Date(ms);
  return date.getFullYear() * 10_000 + date.getMonth() * 100 + date.getDate();
};

const isUserSide = (row: Content) => row.kind === "message" && row.message.role === "user";

/** `rows` in their order with `joining` (oldest first) each before the first row after it;
 * a tie goes after what is already there, or before it with `tiesFirst`. */
function joinByTime(
  rows: readonly Placed[],
  joining: readonly Placed[],
  tiesFirst = false,
): Placed[] {
  if (joining.length === 0) return [...rows];
  const goesBefore = tiesFirst
    ? (joiningAt: number, at: number) => joiningAt <= at
    : (joiningAt: number, at: number) => joiningAt < at;
  const joined: Placed[] = [];
  let next = 0;
  for (const item of rows) {
    while (next < joining.length && goesBefore(joining[next]!.at, item.at)) {
      joined.push(joining[next]!);
      next += 1;
    }
    joined.push(item);
  }
  joined.push(...joining.slice(next));
  return joined;
}

/** An assistant message with nothing to show: empty and settled, the SILENT sentinel, or a
 * reply still streaming in that may become it ("S", "SILEN"). */
export function isQuietReply(message: ChatMessage): boolean {
  if (message.role !== "assistant") return false;
  if (message.streaming) return isPendingSilentCoordinatorCheckinReply(message.text);
  return isSilentCoordinatorCheckinReply(message.text);
}

/** One bubble of a reply: a run of its text between tool calls (`index`: its segment), or the
 * whole text (`index` null). Only the last part of a streaming reply is still streaming. */
interface MessagePart {
  readonly index: number | null;
  readonly at: string;
  readonly message: ChatMessage;
}

function messageParts(message: ChatMessage): MessagePart[] {
  const segments = message.role === "assistant" ? message.textSegments : undefined;
  if (!segments || segments.length < 2 || !textSegmentsCoverText(segments, message.text)) {
    return [{ index: null, at: message.createdAt, message }];
  }
  const parts: MessagePart[] = [];
  segments.forEach((segment, index) => {
    if (!segment.text.trim()) return;
    const last = index === segments.length - 1;
    parts.push({
      index,
      at: segment.startedAt,
      message: {
        ...message,
        text: segment.text.trim(),
        streaming: last && message.streaming,
      },
    });
  });
  return parts;
}

/** The worker threads a worker notice is about. */
function noticeThreadIds(entry: WorkLogEntry): readonly string[] {
  return entry.synaraWorkerNotice?.threads.map((thread) => thread.threadId) ?? [];
}

const BRIEF_OPEN = "\n\nBrief:\n\n";
const BRIEF_CLOSE = "\n\nOriginal human messages";

/**
 * The brief inside a delegation's internal prompt (the server's renderDelegationMessage: "Brief:"
 * then the brief, then the source messages as one-line JSON), or null when it has another shape.
 */
export function delegationBriefFromPrompt(text: string): string | null {
  const open = text.indexOf(BRIEF_OPEN);
  if (open < 0) return null;
  const start = open + BRIEF_OPEN.length;
  // The JSON after the brief has no raw newlines, so the last marker closes the brief.
  const close = text.lastIndexOf(BRIEF_CLOSE);
  const brief = (close > start ? text.slice(start, close) : "").trim();
  return brief.length > 0 ? brief : null;
}

const HUB_PROMPT_HEAD = "Synara Hub delegation.";
const HUB_BRIEF_OPEN = "\n\nCoordinator brief:\n\n";
const HUB_BRIEF_CLOSE = "\n\nOriginal human messages";

/**
 * The coordinator's brief inside a Hub delegation's prompt (the server's renderHubWorkPrompt: the
 * protocol lines, "Coordinator brief:" then the brief, then the source messages as one-line
 * JSON), or null when the text is not such a prompt. A worker thread shows this, never the rest.
 */
export function hubWorkBriefFromPrompt(text: string): string | null {
  if (!text.startsWith(HUB_PROMPT_HEAD)) return null;
  const open = text.indexOf(HUB_BRIEF_OPEN);
  if (open < 0) return null;
  const start = open + HUB_BRIEF_OPEN.length;
  // The JSON after the brief has no raw newlines, so the last marker closes the brief.
  const close = text.lastIndexOf(HUB_BRIEF_CLOSE);
  const brief = (close > start ? text.slice(start, close) : "").trim();
  return brief.length > 0 ? brief : null;
}

/** Each delegation's brief from its `mates.delegation` notices (either thread's copy). */
function noticeBriefs(entries: readonly TimelineEntry[]): ReadonlyMap<string, string> {
  const briefs = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind !== "work") continue;
    const notice = entry.entry.matesNotice;
    if (notice?.kind !== "mates.delegation") continue;
    const payload = notice.payload as { delegationId?: unknown; brief?: unknown } | null;
    if (typeof payload?.delegationId !== "string" || typeof payload.brief !== "string") continue;
    if (payload.brief.trim()) briefs.set(payload.delegationId, payload.brief);
  }
  return briefs;
}

/**
 * The rows for a mate thread's timeline `entries` (oldest first) and the mate's Hub `tasks`
 * (those this thread started). Delegation briefs come from `briefOf` (the live delegation),
 * then the delegation's notice, then the brief inside its prompt; never the prompt itself.
 */
export function buildMateThreadRows(input: {
  readonly entries: readonly TimelineEntry[];
  readonly activeTurnId?: TurnId | null;
  readonly tasks: readonly HubWorkItem[];
  readonly briefOf?: (delegationId: string) => string | null;
  /** The approvals the user answered in this thread (answeredApprovalsOf). */
  readonly answered?: readonly AnsweredApproval[];
}): MateThreadRow[] {
  const tasksByWorker = new Map<string, HubWorkItem>();
  for (const task of input.tasks) {
    if (task.workerThreadId) tasksByWorker.set(task.workerThreadId, task);
  }
  const briefs = noticeBriefs(input.entries);
  const owners = collectInlineVisualEmbedOwners(input.entries);
  const artifacts = new Map<string, InlineVisualActivityPayload[]>();
  // Where each task's card goes: its latest folded notice, else when it was created.
  const taskAt = new Map<string, { at: number; iso: string }>(
    input.tasks.map((task) => [task.id, { at: parse(task.createdAt, 0), iso: task.createdAt }]),
  );
  const placed: Placed[] = [];
  const seenMessages = new Set<string>();
  let last = 0;
  for (const entry of input.entries) {
    const at = parse(entry.createdAt, last);
    last = at;
    if (entry.kind === "proposed-plan") continue;
    if (entry.kind === "message" || entry.kind === "message-segment") {
      const message = entry.message;
      const whole = messageParts(message);
      const split = whole.some((part) => part.index !== null);
      const seen =
        entry.kind === "message-segment" && split
          ? `${message.id}#${entry.segmentIndex}`
          : message.id;
      if (seenMessages.has(seen)) continue;
      seenMessages.add(seen);
      if (message.role === "system") continue;
      if (message.role === "user" && message.id.startsWith(MATE_DELEGATION_MESSAGE_PREFIX)) {
        const delegationId = message.id.slice(MATE_DELEGATION_MESSAGE_PREFIX.length);
        placed.push({
          row: {
            kind: "from",
            key: `from:${message.id}`,
            delegationId,
            brief:
              input.briefOf?.(delegationId) ??
              briefs.get(delegationId) ??
              delegationBriefFromPrompt(message.text),
            at: entry.createdAt,
          },
          at,
          iso: entry.createdAt,
        });
        continue;
      }
      if (isQuietReply(message)) continue;
      // A reply written in parts (text between tool calls) is a bubble per part: a settled one
      // comes as its segments, each at its place; a streaming one as one entry with them all.
      const parts =
        entry.kind === "message-segment" && split
          ? whole.filter((part) => part.index === entry.segmentIndex)
          : whole;
      for (const part of parts) {
        const partAt = entry.kind === "message" && part.index !== null ? parse(part.at, at) : at;
        placed.push({
          row: {
            kind: "message",
            key: part.index === null ? `msg:${message.id}` : `msg:${message.id}#${part.index}`,
            message: part.message,
            groupStart: false,
          },
          at: partAt,
          iso: entry.kind === "message" && part.index !== null ? part.at : entry.createdAt,
        });
      }
      continue;
    }
    const work = entry.entry;
    const visual = work.inlineVisual;
    if (visual?.artifactId && (visual.format === "artifact" || visual.format === "website")) {
      const owner = owners.get(visual.visualId);
      if (owner) {
        const group = artifacts.get(owner) ?? [];
        group.push(visual);
        artifacts.set(owner, group);
      } else if (!work.turnId || work.turnId !== input.activeTurnId) {
        // Give the running reply a chance to place its card before showing a standalone one.
        placed.push({
          row: { kind: "artifact", key: `artifact:${work.id}`, visual, at: entry.createdAt },
          at,
          iso: entry.createdAt,
        });
      }
      continue;
    }
    if (work.matesNotice) {
      const notice = work.matesNotice;
      // The target chat shows a delegation as its "Message from" line instead.
      if (notice.kind === "mates.delegation" && work.id.endsWith(":to")) continue;
      if (notice.kind === "mates.card.resolved") continue;
      placed.push({
        row: { kind: "card", key: `card:${work.id}`, entryId: work.id, notice },
        at,
        iso: entry.createdAt,
      });
      continue;
    }
    if (work.turnFailure) {
      placed.push({
        row: { kind: "failure", key: `fail:${work.id}`, entry: work },
        at,
        iso: entry.createdAt,
      });
      continue;
    }
    if (work.synaraWorkerNotice) {
      const threadIds = noticeThreadIds(work);
      const folded = threadIds.length > 0 && threadIds.every((id) => tasksByWorker.has(id));
      if (folded) {
        for (const id of threadIds) {
          const task = tasksByWorker.get(id)!;
          const current = taskAt.get(task.id);
          if (!current || current.at <= at) taskAt.set(task.id, { at, iso: entry.createdAt });
        }
        continue;
      }
      placed.push({
        row: { kind: "system", key: `line:${work.id}`, entry: work },
        at,
        iso: entry.createdAt,
      });
    }
    // Tool, reasoning and rule rows (a command a rule allowed) stay out of a mate's thread.
  }
  // Each answered approval settles where it stood while it waited (the end of the thread, as
  // the turn could not go on): after everything before its answer, before what followed it. Its
  // request's own time is no guide: an ACP agent's text before the call can be stamped a few
  // milliseconds after the request it led to, and the card would jump above it (and the fold
  // of the turn's earlier replies below it) once answered.
  const approvals: Placed[] = (input.answered ?? [])
    .map((answered) => {
      const iso = Number.isFinite(Date.parse(answered.answeredAt))
        ? answered.answeredAt
        : answered.approval.createdAt;
      return {
        row: {
          kind: "approval" as const,
          key: `approval:${answered.approval.requestId}:${answered.approval.lifecycleGeneration ?? ""}`,
          answered,
        },
        at: parse(iso, 0),
        iso,
      };
    })
    .toSorted((left, right) => left.at - right.at);
  const timeline = joinByTime(placed, approvals, true);

  // Task cards join at their place; ties go after what is already there.
  const tasks = input.tasks
    .map((task) => ({
      row: { kind: "task", key: `task:${task.id}`, task } as const,
      ...(taskAt.get(task.id) ?? { at: 0, iso: task.createdAt }),
    }))
    .toSorted((left, right) => left.at - right.at);
  const merged = joinByTime(timeline, tasks);

  const rows: MateThreadRow[] = [];
  let previous: { readonly row: Content; readonly at: number } | null = null;
  for (const item of merged) {
    const separator =
      previous === null ||
      item.at - previous.at >= SEPARATOR_GAP_MS ||
      localDay(item.at) !== localDay(previous.at);
    if (separator) rows.push({ kind: "separator", key: `sep:${item.row.key}`, at: item.iso });
    if (item.row.kind === "message") {
      const before: Content | null = previous?.row ?? null;
      const groupStart =
        separator ||
        before === null ||
        before.kind !== "message" ||
        isUserSide(before) !== isUserSide(item.row) ||
        item.at - (previous?.at ?? 0) >= GROUP_MS;
      const embedded = artifacts.get(item.row.message.id);
      rows.push({ ...item.row, groupStart, ...(embedded ? { artifacts: embedded } : {}) });
    } else {
      rows.push(item.row);
    }
    previous = { row: item.row, at: item.at };
  }
  // A bubble whose next row continues its run joins it.
  return rows.map((row, index) => {
    const next = rows[index + 1];
    return row.kind === "message" && next?.kind === "message" && !next.groupStart
      ? { ...row, joinedBelow: true }
      : row;
  });
}

/**
 * The approvals the user answered in a mate's thread, from its activities: the ones its mate's
 * rule answered without asking stay out (their "Allowed by a rule" line stands for them).
 */
export function answeredApprovalsOf(
  activities: readonly OrchestrationThreadActivity[],
): AnsweredApproval[] {
  const byRule = new Set<string>();
  for (const activity of activities) {
    if (activity.kind !== MATE_RULE_ALLOWED_ACTIVITY_KIND) continue;
    const requestId = (activity.payload as { requestId?: unknown } | null)?.requestId;
    if (typeof requestId === "string") byRule.add(requestId);
  }
  return deriveAnsweredApprovals(activities).filter(
    (answered) => !byRule.has(answered.approval.requestId),
  );
}

/** Keep the lifecycle of the named call. Updated rows keep their original timeline position. */
function latestToolStep(
  entries: readonly TimelineEntry[],
  activeTurnId: TurnId | null | undefined,
  names?: StepNames,
  afterReplyId?: ChatMessage["id"],
) {
  if (!activeTurnId) return null;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (
      afterReplyId &&
      (entry.kind === "message" || entry.kind === "message-segment") &&
      entry.message.id === afterReplyId
    )
      break;
    if (entry.kind !== "work") continue;
    const work = entry.entry;
    if (work.turnId !== activeTurnId) continue;
    if (work.matesNotice || work.synaraWorkerNotice) continue;
    if (work.tone !== "tool") continue;
    if (work.toolStatus === "cancelled" || work.toolStatus === "failed") {
      return { work, words: null };
    }
    const words = stepWords(work, names);
    if (words) return { work, words };
  }
  return null;
}

export function latestStep(
  entries: readonly TimelineEntry[],
  activeTurnId: TurnId | null | undefined,
  names?: StepNames,
): string | null {
  return latestToolStep(entries, activeTurnId, names)?.words ?? null;
}

export interface MateStepActivity {
  readonly id: string;
  readonly status: NonNullable<WorkLogEntry["toolStatus"]>;
  readonly progress?: number | undefined;
}

/**
 * The running turn is at work after its newest words: its latest entry is a step (thinking or
 * a tool), not text. A reply that said something and then went on working still shows the
 * typing row under it.
 */
export function workingAfterReply(
  entries: readonly TimelineEntry[],
  activeTurnId: TurnId | null | undefined,
): boolean {
  if (!activeTurnId) return false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "message" || entry.kind === "message-segment") return false;
    if (entry.kind !== "work") continue;
    const work = entry.entry;
    if (work.matesNotice || work.synaraWorkerNotice) continue;
    return work.turnId === activeTurnId;
  }
  return false;
}

/** The reply of the latest turn is streaming in: the typing row gives way to it. */
export function replyStreaming(rows: readonly MateThreadRow[]): boolean {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind !== "message") continue;
    if (row.message.role === "user") return false;
    if (row.message.streaming && row.message.text.trim().length > 0) return true;
  }
  return false;
}

type CheckinProbe = Pick<ChatMessage, "id" | "role" | "text" | "dispatchOrigin" | "turnId">;

/**
 * The running turn is an automation check-in (an automation run's, not a usage-limit resume or a
 * goal continuation): the newest user message is a check-in's and belongs to that turn (or is
 * not bound to one yet).
 */
export function checkinTurnRunning(
  messages: readonly CheckinProbe[],
  activeTurnId: TurnId | null | undefined,
): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "user") continue;
    if (!isCoordinatorCheckinUserMessage(message)) return false;
    return message.turnId == null || activeTurnId == null || message.turnId === activeTurnId;
  }
  return false;
}

/** `entries` with the work of `turnId` the thread left out (a check-in's) back in, by time; a
 * tie goes after what is already there. */
function withTurnWork(
  entries: readonly TimelineEntry[],
  work: readonly WorkLogEntry[],
  turnId: TurnId,
): readonly TimelineEntry[] {
  const present = new Set<string>();
  for (const entry of entries) if (entry.kind === "work") present.add(entry.entry.id);
  const joining = work.filter((entry) => entry.turnId === turnId && !present.has(entry.id));
  if (joining.length === 0) return entries;
  const merged: TimelineEntry[] = [];
  let next = 0;
  let last = 0;
  for (const entry of entries) {
    last = parse(entry.createdAt, last);
    while (next < joining.length && parse(joining[next]!.createdAt, last) < last) {
      const item = joining[next]!;
      merged.push({ id: item.id, kind: "work", createdAt: item.createdAt, entry: item });
      next += 1;
    }
    merged.push(entry);
  }
  for (const item of joining.slice(next)) {
    merged.push({ id: item.id, kind: "work", createdAt: item.createdAt, entry: item });
  }
  return merged;
}

/**
 * The typing row of a mate's thread: whether it shows (`answering`: the dots) and the step it
 * names. Dots while a turn runs, also under words it already said when it went on working after
 * them; none while its reply streams in. A check-in stays quiet until it does something (a tool
 * call of its own, or a reply streaming in that is no SILENT); from then on it shows like any
 * turn, its step from its own work (`work`: the thread's work log, which keeps what `entries`
 * leaves out of a check-in).
 */
export function mateTyping(input: {
  readonly running: boolean;
  readonly activeTurnId: TurnId | null | undefined;
  readonly messages: readonly CheckinProbe[];
  readonly entries: readonly TimelineEntry[];
  readonly work: readonly WorkLogEntry[];
  readonly rows: readonly MateThreadRow[];
  readonly names?: StepNames;
}): {
  readonly answering: boolean;
  readonly step: string | null;
  readonly activity?: MateStepActivity;
  readonly continuing?: boolean;
} {
  if (!input.running) return { answering: false, step: null };
  const { activeTurnId } = input;
  const streaming = replyStreaming(input.rows);
  let entries = input.entries;
  if (checkinTurnRunning(input.messages, activeTurnId)) {
    const toolCall =
      activeTurnId != null &&
      input.work.some((entry) => entry.turnId === activeTurnId && entry.tone === "tool");
    if (!toolCall && !streaming) return { answering: false, step: null };
    if (activeTurnId != null) entries = withTurnWork(entries, input.work, activeTurnId);
  }
  // A short update can finish streaming well before the turn ends. Never replay a
  // previous tool or restart the initial reading sequence under that message.
  const last = input.rows.findLast((row) => row.kind === "message");
  const replyId =
    activeTurnId && last?.message.role === "assistant" && last.message.turnId === activeTurnId
      ? last.message.id
      : undefined;
  const tool = latestToolStep(entries, activeTurnId, input.names, replyId);
  const work = tool?.work;
  const answering = !streaming || workingAfterReply(entries, activeTurnId);
  return {
    answering,
    ...(answering && replyId && !work ? { continuing: true } : {}),
    step: tool?.words ?? null,
    ...(work?.toolStatus
      ? {
          activity: { id: work.id, status: work.toolStatus, progress: work.liveActivity?.progress },
        }
      : {}),
  };
}

/** Where a hand-off stands: a delegation state, or "settled" once it is over but unknown. */
export type HandoffState = MateDelegationState | "settled";

/** A notice younger than this can arrive before its delegation reaches the snapshot. */
const HANDOFF_GRACE_MS = 60_000;

/** The hand-off was sent so recently that its delegation may not have reached the client. */
export function withinHandoffGrace(createdAt: string | null, nowMs: number): boolean {
  const created = createdAt ? Date.parse(createdAt) : Number.NaN;
  return Number.isFinite(created) && nowMs - created < HANDOFF_GRACE_MS;
}

/**
 * Where a hand-off stands. The live delegation's state when the client has it. Without it:
 * waiting while its Start card is open; settled once that card was answered, and settled when
 * the snapshot (the server keeps the latest delegations only) no longer has it, unless the
 * snapshot is still loading or the hand-off is seconds old (then it was just sent).
 */
export function handoffState(input: {
  readonly live: MateDelegationState | null;
  readonly startOpen: boolean;
  readonly startAnswered: boolean;
  readonly snapshotReady: boolean;
  readonly createdAt: string | null;
  readonly nowMs: number;
}): HandoffState {
  if (input.live) return input.live;
  if (input.startOpen) return "awaiting-start";
  if (input.startAnswered) return "settled";
  return !input.snapshotReady || withinHandoffGrace(input.createdAt, input.nowMs)
    ? "sent"
    : "settled";
}

const isMateReply = (row: MateThreadRow): row is MateMessageRow =>
  row.kind === "message" && row.message.role === "assistant";

/**
 * HoloBot's message logic: while a turn runs, each of its replies shows as it comes; once it is
 * over, all but its last fold into one "earlier messages" row where the first of them was, and
 * only the last stands. `runningTurnId`: the turn still at work (its replies stay open).
 * `skip`: replies drawn otherwise (an emoji drawn as a reaction), which neither fold nor count.
 * Bubbles next to a fold start a new run; those in a fold run among themselves.
 */
export function foldEarlierReplies(
  rows: readonly MateThreadRow[],
  input: {
    readonly runningTurnId: TurnId | null | undefined;
    readonly skip?: (key: string) => boolean;
  },
): MateThreadRow[] {
  const repliesByTurn = new Map<TurnId, MateMessageRow[]>();
  const live = new Set<TurnId>();
  for (const row of rows) {
    if (!isMateReply(row) || input.skip?.(row.key)) continue;
    const turnId = row.message.turnId;
    if (!turnId) continue;
    if (row.message.streaming) live.add(turnId);
    repliesByTurn.set(turnId, [...(repliesByTurn.get(turnId) ?? []), row]);
  }
  const folded = new Map<string, TurnId>();
  for (const [turnId, replies] of repliesByTurn) {
    if (turnId === input.runningTurnId || live.has(turnId) || replies.length < 2) continue;
    for (const reply of replies.slice(0, -1)) folded.set(reply.key, turnId);
  }
  if (folded.size === 0) return [...rows];

  const out: MateThreadRow[] = [];
  const opened = new Set<TurnId>();
  rows.forEach((row, index) => {
    const turnId = folded.get(row.key);
    if (turnId === undefined) {
      // A separator before a reply that folds into an earlier row goes with it.
      const nextTurn =
        row.kind === "separator" ? folded.get(rows[index + 1]?.key ?? "") : undefined;
      if (nextTurn !== undefined && opened.has(nextTurn)) return;
      out.push(row);
      return;
    }
    if (opened.has(turnId)) return;
    opened.add(turnId);
    const inFold = (repliesByTurn.get(turnId) ?? []).filter((reply) => folded.has(reply.key));
    out.push({
      kind: "earlier",
      key: `earlier:${turnId}`,
      turnId,
      rows: inFold.map((reply, at) => {
        const { joinedBelow: _joined, ...rest } = reply;
        const joinedBelow = at < inFold.length - 1 && !inFold[at + 1]!.groupStart;
        return {
          ...rest,
          groupStart: at === 0 || reply.groupStart,
          ...(joinedBelow ? { joinedBelow } : {}),
        };
      }),
    });
  });
  // Runs restart around a fold: a bubble whose neighbour folded away no longer joins it.
  return out.map((row, index) => {
    if (row.kind !== "message") return row;
    const previous = out[index - 1];
    const next = out[index + 1];
    const groupStart = row.groupStart || previous?.kind !== "message";
    const joinedBelow = next?.kind === "message" && !next.groupStart;
    if (groupStart === row.groupStart && joinedBelow === (row.joinedBelow ?? false)) return row;
    const { joinedBelow: _joined, ...rest } = row;
    return { ...rest, groupStart, ...(joinedBelow ? { joinedBelow } : {}) };
  });
}

/** The keys of the replies a stop cut off: the last reply of each turn in `stoppedTurnIds`. */
export function stoppedReplyKeys(
  rows: readonly MateThreadRow[],
  stoppedTurnIds: ReadonlySet<TurnId>,
): ReadonlySet<string> {
  const lastByTurn = new Map<TurnId, string>();
  for (const row of rows) {
    if (!isMateReply(row)) continue;
    const turnId = row.message.turnId;
    if (turnId && stoppedTurnIds.has(turnId)) lastByTurn.set(turnId, row.key);
  }
  return new Set(lastByTurn.values());
}
