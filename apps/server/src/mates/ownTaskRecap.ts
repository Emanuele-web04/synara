import { MATE_REPORT_MESSAGE_PREFIX, type HubWorkState } from "@synara/contracts";
import { isSilentCoordinatorCheckinReply } from "@synara/shared/coordinatorCheckin";

import { stableGatewayDigest } from "../agentGateway/creationUtils.ts";
import { DELEGATION_SETTLE_GRACE_MS } from "./delegationSettle.ts";

export const OWN_RECAP_MESSAGE_PREFIX = `${MATE_REPORT_MESSAGE_PREFIX}own:`;
export const OWN_RECAP_FALLBACK_MESSAGE_PREFIX = "mates:recap:";
export const OWN_TASK_RECAP_MAX_ATTEMPTS = 2;
export const OWN_TASK_RECAP_MAX_AGE_MS = 60 * 60_000;

const REPORTABLE_STATES: ReadonlySet<HubWorkState> = new Set(["idle", "completed", "failed"]);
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
  readonly delegationTurnId: string | null;
  readonly updatedAt: string;
  readonly sourceMessageId: string | null;
  readonly admittedAt?: string | null;
  readonly workerCompletion?: { readonly turnId: string; readonly at: string } | null;
  readonly outcomeLinks?: readonly string[];
  readonly stopped?: boolean;
}

export interface OwnRecapTurn {
  readonly turnId: string | null;
  readonly pendingMessageId: string | null;
  readonly state: "pending" | "running" | "interrupted" | "completed" | "error";
  readonly requestedAt: string;
  readonly stoppedByUser?: boolean;
  readonly hubWake?: boolean;
}

export interface OwnRecapMessage {
  readonly id?: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly turnId: string | null;
  readonly createdAt: string;
  readonly streaming?: boolean;
}

export interface OwnRecapGroup {
  readonly sourceMessageId: string | null;
  readonly ended: readonly OwnRecapItem[];
  readonly open: readonly OwnRecapItem[];
  readonly spoken: boolean;
  readonly mustSpeak: boolean;
  readonly attempt: number;
  readonly pendingStartAt: string | null;
  readonly declined: boolean;
  readonly due: boolean;
  readonly fallbackDue: boolean;
  readonly nextMessageId: string;
  readonly fallbackMessageId: string;
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

function isVisibleReply(message: OwnRecapMessage): boolean {
  if (message.role !== "assistant" || message.streaming === true) return false;
  return !isSilentCoordinatorCheckinReply(message.text);
}

const isFallbackMessage = (message: OwnRecapMessage) =>
  message.id?.startsWith(OWN_RECAP_FALLBACK_MESSAGE_PREFIX) === true;

function setDigest(sourceMessageId: string | null, endedIds: readonly string[]): string {
  return stableGatewayDigest({ sourceMessageId, endedIds: endedIds.toSorted() }, 16);
}

export function ownRecapMessageId(input: {
  readonly sourceMessageId: string | null;
  readonly endedIds: readonly string[];
  readonly attempt: number;
}): string {
  return `${OWN_RECAP_MESSAGE_PREFIX}${input.sourceMessageId ?? "-"}:${setDigest(input.sourceMessageId, input.endedIds)}:${input.attempt}`;
}

export function ownRecapFallbackMessageId(input: {
  readonly sourceMessageId: string | null;
  readonly endedIds: readonly string[];
}): string {
  return `${OWN_RECAP_FALLBACK_MESSAGE_PREFIX}${input.sourceMessageId ?? "-"}:${setDigest(input.sourceMessageId, input.endedIds)}`;
}

export function ownRecapSourceMessageId(messageId: string): string | null {
  if (!messageId.startsWith(OWN_RECAP_MESSAGE_PREFIX)) return null;
  const rest = messageId.slice(OWN_RECAP_MESSAGE_PREFIX.length);
  const parts = rest.split(":");
  if (parts.length < 3) return null;
  const source = parts.slice(0, -2).join(":");
  return source === "-" || source.length === 0 ? null : source;
}

export function evaluateOwnTaskRecap(input: {
  readonly items: readonly OwnRecapItem[];
  readonly turns: readonly OwnRecapTurn[];
  readonly messages: readonly OwnRecapMessage[];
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
