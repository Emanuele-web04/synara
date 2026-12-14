// FILE: ownTaskRecap.ts
// Purpose: Decides whether a mate still owes the user a word about tasks it started itself
//          (HoloBot's "task finished" message). Tasks are grouped by the user message that asked
//          for them: a group whose tasks ended and that the mate has not mentioned since must be
//          spoken about, and once the Hub's own wake had its chance and stayed silent, the server
//          starts a recap turn (at most twice per set of ended tasks). When both stayed silent,
//          Synara writes the message itself from what it observed. A task the user stopped is
//          never recapped, and a recap turn the user stopped ends the recap for its tasks. Pure,
//          so the reactor can re-run it on every sweep and after restarts without bookkeeping.
// Layer: Pure domain logic (no I/O)
// Exports: evaluateOwnTaskRecap, ownRecapMessageId, ownRecapSourceMessageId,
//          ownRecapFallbackMessageId, OWN_RECAP_MESSAGE_PREFIX, OWN_RECAP_FALLBACK_MESSAGE_PREFIX,
//          OWN_TASK_RECAP_MAX_ATTEMPTS, OWN_TASK_RECAP_MAX_AGE_MS

import { MATE_REPORT_MESSAGE_PREFIX, type HubWorkState } from "@synara/contracts";
import { isSilentCoordinatorCheckinReply } from "@synara/shared/coordinatorCheckin";

import { stableGatewayDigest } from "../agentGateway/creationUtils.ts";
import { DELEGATION_SETTLE_GRACE_MS } from "./delegationSettle.ts";

/** A recap turn's message id. Under the report prefix, so the web hides the prompt itself. */
export const OWN_RECAP_MESSAGE_PREFIX = `${MATE_REPORT_MESSAGE_PREFIX}own:`;
/** The message Synara writes itself when every recap turn stayed silent. Not under the report
 * prefix: the web hides those, and this one is for the user to read. */
export const OWN_RECAP_FALLBACK_MESSAGE_PREFIX = "mates:recap:";
/** Recap turns the server starts for one set of ended tasks before it writes the message. */
export const OWN_TASK_RECAP_MAX_ATTEMPTS = 2;
/** A task that ended longer ago than this and was never mentioned is history, not news. */
export const OWN_TASK_RECAP_MAX_AGE_MS = 60 * 60_000;

/** Ended tasks worth a word: finished (idle until the Hub accepts it), completed or failed. */
const REPORTABLE_STATES: ReadonlySet<HubWorkState> = new Set(["idle", "completed", "failed"]);
/** Tasks of the same request that are not over yet. */
const OPEN_STATES: ReadonlySet<HubWorkState> = new Set([
  "queued",
  "starting",
  "working",
  "waiting",
]);

export interface OwnRecapItem {
  readonly id: string;
  readonly title: string;
  readonly state: HubWorkState;
  /** The mate's turn that started the task. */
  readonly delegationTurnId: string | null;
  readonly updatedAt: string;
  /** The user's message in the mate's chat that asked for it; null when none is known. */
  readonly sourceMessageId: string | null;
  /** Previous recap IDs used the admission time when it was still available. */
  readonly admittedAt?: string | null;
  /** The worker's terminal turn survives the Hub clearing its admission fields. */
  readonly workerCompletion?: { readonly turnId: string; readonly at: string } | null;
  /** Durable links that can identify this work in an ordinary chat reply. */
  readonly outcomeLinks?: readonly string[];
  /** The user stopped the run this record describes (Stop or Stop all): it did not finish, so
   * it is never reported as an ended task. */
  readonly stopped?: boolean;
}

export interface OwnRecapTurn {
  readonly turnId: string | null;
  readonly pendingMessageId: string | null;
  readonly state: "pending" | "running" | "interrupted" | "completed" | "error";
  readonly requestedAt: string;
  /** The user pressed Stop on this turn. */
  readonly stoppedByUser?: boolean;
  /** This turn was dispatched by the mate's Hub wake. */
  readonly hubWake?: boolean;
}

export interface OwnRecapMessage {
  /** The message id; recognizes the messages Synara writes itself for one group. */
  readonly id?: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly turnId: string | null;
  readonly createdAt: string;
  readonly streaming?: boolean;
}

export interface OwnRecapGroup {
  /** The user message the tasks answer (the item's id in per-task recap mode, if none). */
  readonly sourceMessageId: string | null;
  readonly ended: readonly OwnRecapItem[];
  readonly open: readonly OwnRecapItem[];
  /** A visible reply acknowledged this completion, or Synara wrote its fallback. */
  readonly spoken: boolean;
  /** The mate must say something this turn: nothing else for the request is still running, or
   * a task failed. Otherwise it may stay silent until the rest ends. */
  readonly mustSpeak: boolean;
  /** Recap turns already started for this set of ended tasks. */
  readonly attempt: number;
  /** Request time of the latest attempt if it has no provider turn yet. */
  readonly pendingStartAt: string | null;
  /** The user stopped one of this set's recap turns: no further turn and no fallback message. */
  readonly declined: boolean;
  /** The server should start a recap turn now. */
  readonly due: boolean;
  /** Every recap turn ran and stayed silent: the server should write the message itself now. */
  readonly fallbackDue: boolean;
  /** The message id the next recap turn uses. */
  readonly nextMessageId: string;
  /** The id of the message the server writes when the recap turns stayed silent. */
  readonly fallbackMessageId: string;
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** Whether a mate's reply is something the user sees: not streaming, and not empty or a silent
 * check-in (`SILENT`, `SILENT.`, ...), which the transcript hides. */
function isVisibleReply(message: OwnRecapMessage): boolean {
  if (message.role !== "assistant" || message.streaming === true) return false;
  return !isSilentCoordinatorCheckinReply(message.text);
}

/** A message Synara wrote itself for one group: it settles that group only. */
const isFallbackMessage = (message: OwnRecapMessage) =>
  message.id?.startsWith(OWN_RECAP_FALLBACK_MESSAGE_PREFIX) === true;

function setDigest(sourceMessageId: string | null, endedIds: readonly string[]): string {
  return stableGatewayDigest({ sourceMessageId, endedIds: endedIds.toSorted() }, 16);
}

/** `mates:report:own:<source message id or "-">:<digest of the ended tasks>:<attempt>`. */
export function ownRecapMessageId(input: {
  readonly sourceMessageId: string | null;
  readonly endedIds: readonly string[];
  readonly attempt: number;
}): string {
  return `${OWN_RECAP_MESSAGE_PREFIX}${input.sourceMessageId ?? "-"}:${setDigest(input.sourceMessageId, input.endedIds)}:${input.attempt}`;
}

/** `mates:recap:<source message id or "-">:<digest of the ended tasks>`: one per set. */
export function ownRecapFallbackMessageId(input: {
  readonly sourceMessageId: string | null;
  readonly endedIds: readonly string[];
}): string {
  return `${OWN_RECAP_FALLBACK_MESSAGE_PREFIX}${input.sourceMessageId ?? "-"}:${setDigest(input.sourceMessageId, input.endedIds)}`;
}

/** The user message a recap turn's message id names; null for other ids or when none. */
export function ownRecapSourceMessageId(messageId: string): string | null {
  if (!messageId.startsWith(OWN_RECAP_MESSAGE_PREFIX)) return null;
  const rest = messageId.slice(OWN_RECAP_MESSAGE_PREFIX.length);
  // The digest and attempt never contain ":"; a message id may.
  const parts = rest.split(":");
  if (parts.length < 3) return null;
  const source = parts.slice(0, -2).join(":");
  return source === "-" || source.length === 0 ? null : source;
}

export function evaluateOwnTaskRecap(input: {
  /** Tasks the mate started from its own chat. */
  readonly items: readonly OwnRecapItem[];
  readonly turns: readonly OwnRecapTurn[];
  /** The mate chat's messages. */
  readonly messages: readonly OwnRecapMessage[];
  /** Turns that belong to a delegation from another mate: their tasks are reported to it. */
  readonly delegatedTurnIds: ReadonlySet<string>;
  readonly recapMode: "request" | "task";
  readonly sessionActiveTurnId: string | null;
  readonly nowMs: number;
  readonly graceMs?: number;
  readonly maxAgeMs?: number;
}): readonly OwnRecapGroup[] {
  const graceMs = input.graceMs ?? DELEGATION_SETTLE_GRACE_MS;
  const maxAgeMs = input.maxAgeMs ?? OWN_TASK_RECAP_MAX_AGE_MS;
  const groups = new Map<string, OwnRecapItem[]>();
  for (const item of input.items) {
    if (item.stopped === true) continue;
    if (item.delegationTurnId !== null && input.delegatedTurnIds.has(item.delegationTurnId)) {
      continue;
    }
    const key =
      input.recapMode === "task" ? `task:${item.id}` : `source:${item.sourceMessageId ?? item.id}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const turnsById = new Map(
    input.turns.flatMap((turn) => (turn.turnId === null ? [] : [[turn.turnId, turn] as const])),
  );
  // A fallback message describes only its own group too.
  const visibleReplies = input.messages
    .filter((message) => isVisibleReply(message) && !isFallbackMessage(message))
    .map((message) => {
      const turn = message.turnId === null ? undefined : turnsById.get(message.turnId);
      const replyAt = Math.min(
        time(message.createdAt),
        time(turn?.requestedAt ?? message.createdAt),
      );
      return { turn, replyAt, text: message.text };
    });
  const fallbacks = new Map(
    input.messages.flatMap((message) =>
      message.id !== undefined && isFallbackMessage(message) && isVisibleReply(message)
        ? [[message.id, time(message.createdAt)] as const]
        : [],
    ),
  );
  const busy =
    input.sessionActiveTurnId !== null ||
    input.turns.some((turn) => turn.state === "pending" || turn.state === "running");
  const result: OwnRecapGroup[] = [];
  for (const items of groups.values()) {
    const ended = items.filter((item) => REPORTABLE_STATES.has(item.state));
    if (ended.length === 0) continue;
    const lastEndedMs = Math.max(...ended.map((item) => time(item.updatedAt)));
    if (input.nowMs - lastEndedMs > maxAgeMs) continue;
    const open = items.filter((item) => OPEN_STATES.has(item.state));
    const sourceMessageId = ended[0]!.sourceMessageId;
    const completionMs = Math.max(
      ...ended.map((item) => time(item.workerCompletion?.at ?? item.updatedAt)),
    );
    const identitySince = ended.some((item) => item.workerCompletion)
      ? completionMs
      : Number.NEGATIVE_INFINITY;
    const hasFallback = (id: string) => {
      const writtenAt = fallbacks.get(id);
      return writtenAt !== undefined && writtenAt >= identitySince;
    };
    const legacyEndedIds = ended.map((item) =>
      item.admittedAt ? `${item.id}@${item.admittedAt}` : item.id,
    );
    const legacyPrefix = ownRecapMessageId({
      sourceMessageId,
      endedIds: legacyEndedIds,
      attempt: 0,
    }).slice(0, -1);
    const legacyFallbackId = ownRecapFallbackMessageId({
      sourceMessageId,
      endedIds: legacyEndedIds,
    });
    // Continue an existing recap for this completion after an upgrade. History from an earlier
    // turn of the same worker cannot settle its new work or consume its recap attempts.
    const hasLegacyHistory =
      hasFallback(legacyFallbackId) ||
      input.turns.some(
        (turn) =>
          turn.pendingMessageId?.startsWith(legacyPrefix) &&
          time(turn.requestedAt) >= identitySince,
      );
    const endedIds = hasLegacyHistory
      ? legacyEndedIds
      : ended.map((item, index) =>
          item.workerCompletion
            ? `${item.id}@turn:${item.workerCompletion.turnId}`
            : legacyEndedIds[index]!,
        );
    const attemptPrefix = ownRecapMessageId({ sourceMessageId, endedIds, attempt: 0 }).slice(0, -1);
    const attempts = input.turns.filter(
      (turn) =>
        turn.pendingMessageId?.startsWith(attemptPrefix) && time(turn.requestedAt) >= identitySince,
    );
    const attempt = attempts.length;
    const latest = input.turns.at(-1);
    const pendingStartAt =
      latest?.state === "pending" &&
      latest.turnId === null &&
      attempts.includes(latest) &&
      input.sessionActiveTurnId === null
        ? latest.requestedAt
        : null;
    const declined = attempts.some((turn) => turn.stoppedByUser === true);
    const fallbackMessageId = ownRecapFallbackMessageId({ sourceMessageId, endedIds });
    const recapReplied = visibleReplies.some(({ turn, replyAt, text }) => {
      // A dedicated recap answers only the group in its prompt.
      const recapMessageId = turn?.pendingMessageId;
      if (recapMessageId?.startsWith(OWN_RECAP_MESSAGE_PREFIX)) {
        return replyAt >= identitySince && recapMessageId.startsWith(attemptPrefix);
      }
      if (replyAt < completionMs) return false;
      if (turn?.hubWake) return true;
      const links = new Set(
        (text.match(/(?:https?:\/\/|thread:\/\/)[^\s<>()[\]"'`]+/gu) ?? []).map((link) =>
          link.replace(/[,.;!?]+$/u, ""),
        ),
      );
      return ended.every((item) => item.outcomeLinks?.some((link) => links.has(link)));
    });
    const spoken = recapReplied || hasFallback(fallbackMessageId);
    const failed = ended.some((item) => item.state === "failed");
    const mustSpeak = !spoken && !declined && (open.length === 0 || failed);
    const settled = mustSpeak && !busy && input.nowMs - lastEndedMs >= graceMs;
    const due = settled && attempt < OWN_TASK_RECAP_MAX_ATTEMPTS;
    // The last recap turn ended (nothing runs) and the mate still said nothing visible.
    const fallbackDue = settled && attempt >= OWN_TASK_RECAP_MAX_ATTEMPTS;
    result.push({
      sourceMessageId,
      ended,
      open,
      spoken,
      mustSpeak,
      attempt,
      pendingStartAt,
      declined,
      due,
      fallbackDue,
      nextMessageId: ownRecapMessageId({ sourceMessageId, endedIds, attempt }),
      fallbackMessageId,
    });
  }
  return result;
}
