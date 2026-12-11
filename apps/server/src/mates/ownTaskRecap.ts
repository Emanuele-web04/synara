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
  /** When its worker's latest turn was admitted: a follow-up in the task's chat reuses the
   * record, so this tells its new completion from the one already recapped. */
  readonly admittedAt?: string | null;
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
  /** The mate wrote a visible message in a turn that started after the last of these ended
   * (so that turn's context already told it they had ended), or Synara wrote this group's own
   * fallback message. */
  readonly spoken: boolean;
  /** The mate must say something this turn: nothing else for the request is still running, or
   * a task failed. Otherwise it may stay silent until the rest ends. */
  readonly mustSpeak: boolean;
  /** Recap turns already started for this set of ended tasks. */
  readonly attempt: number;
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
  const turnStartMs = new Map(
    input.turns.flatMap((turn) =>
      turn.turnId === null ? [] : [[turn.turnId, time(turn.requestedAt)] as const],
    ),
  );
  // A recap turn's report names one group's tasks only, so its reply settles that group alone.
  const recapMessageIdByTurn = new Map(
    input.turns.flatMap((turn) =>
      turn.turnId !== null && turn.pendingMessageId?.startsWith(OWN_RECAP_MESSAGE_PREFIX)
        ? [[turn.turnId, turn.pendingMessageId] as const]
        : [],
    ),
  );
  const recapMessageIdOf = (message: OwnRecapMessage) =>
    message.turnId !== null ? recapMessageIdByTurn.get(message.turnId) : undefined;
  // A fallback message describes only its own group too.
  const visibleReplies = input.messages.filter(
    (message) => isVisibleReply(message) && !isFallbackMessage(message),
  );
  // When the turn of each other visible reply started (the reply's own time when its turn is
  // unknown): those turns had every finished group in their context.
  const lastVisibleReplyMs = Math.max(
    0,
    ...visibleReplies
      .filter((message) => recapMessageIdOf(message) === undefined)
      .map((message) =>
        Math.min(
          time(message.createdAt),
          (message.turnId !== null ? turnStartMs.get(message.turnId) : undefined) ??
            time(message.createdAt),
        ),
      ),
  );
  const fallbackIds = new Set(
    input.messages.flatMap((message) =>
      message.id !== undefined && isFallbackMessage(message) && isVisibleReply(message)
        ? [message.id]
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
    // Each completion is its own set: a follow-up's new admission gives the task new recap ids.
    const endedIds = ended.map((item) =>
      item.admittedAt ? `${item.id}@${item.admittedAt}` : item.id,
    );
    const attemptPrefix = ownRecapMessageId({ sourceMessageId, endedIds, attempt: 0 }).slice(0, -1);
    const attempts = input.turns.filter((turn) => turn.pendingMessageId?.startsWith(attemptPrefix));
    const attempt = attempts.length;
    const declined = attempts.some((turn) => turn.stoppedByUser === true);
    const fallbackMessageId = ownRecapFallbackMessageId({ sourceMessageId, endedIds });
    const recapReplied = visibleReplies.some((message) =>
      recapMessageIdOf(message)?.startsWith(attemptPrefix),
    );
    const spoken =
      lastVisibleReplyMs >= lastEndedMs || recapReplied || fallbackIds.has(fallbackMessageId);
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
      declined,
      due,
      fallbackDue,
      nextMessageId: ownRecapMessageId({ sourceMessageId, endedIds, attempt }),
      fallbackMessageId,
    });
  }
  return result;
}
