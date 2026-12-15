export const COORDINATOR_CHECKIN_SILENT_SENTINEL = "SILENT";

export const isSilentCoordinatorCheckinReply = (text: string): boolean => {
  const normalized = text
    .trim()
    .replace(/[\s.!…]+$/u, "")
    .toUpperCase();
  return normalized.length === 0 || normalized === COORDINATOR_CHECKIN_SILENT_SENTINEL;
};

export const isPendingSilentCoordinatorCheckinReply = (text: string): boolean => {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  return (
    COORDINATOR_CHECKIN_SILENT_SENTINEL.startsWith(trimmed.toUpperCase()) ||
    isSilentCoordinatorCheckinReply(trimmed)
  );
};

const isSilentReplyMessage = (message: {
  readonly text: string;
  readonly streaming?: boolean | undefined;
}): boolean =>
  isSilentCoordinatorCheckinReply(message.text) ||
  (message.streaming === true && isPendingSilentCoordinatorCheckinReply(message.text));

export interface CoordinatorCheckinMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly turnId?: string | null | undefined;
  readonly dispatchOrigin?: string | undefined;
  readonly streaming?: boolean | undefined;
}

const AUTOMATION_RUN_MESSAGE_ID_PREFIX = "automation:";
const AUTOMATION_RUN_ENVELOPE_PREFIX = "Automation:";

/** A user message the automation machinery dispatched rather than the user or the gateway: an
 * automation run, a usage-limit resume, a goal continuation, a worker recovery. Its prompt
 * never shows in a coordinator conversation. */
export const isAutomationDispatchedUserMessage = (message: {
  readonly role: string;
  readonly dispatchOrigin?: string | undefined;
}): boolean => message.role === "user" && message.dispatchOrigin === "automation";

export const isCoordinatorCheckinUserMessage = (message: {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly dispatchOrigin?: string | undefined;
}): boolean =>
  isAutomationDispatchedUserMessage(message) &&
  (message.id.startsWith(AUTOMATION_RUN_MESSAGE_ID_PREFIX) ||
    message.text.startsWith(AUTOMATION_RUN_ENVELOPE_PREFIX));

export const coordinatorCheckinTurnReport = (input: {
  readonly messages: ReadonlyArray<CoordinatorCheckinMessage>;
  readonly turnId: string;
}): { readonly silent: boolean; readonly replyText: string | null } | null => {
  const userIndex = input.messages.findIndex(
    (message) =>
      message.role === "user" &&
      message.dispatchOrigin === "automation" &&
      message.turnId === input.turnId,
  );
  if (userIndex < 0) return null;
  const reply =
    input.messages.find(
      (message) => message.role === "assistant" && message.turnId === input.turnId,
    ) ??
    input.messages.find((message, index) => index > userIndex && message.role === "assistant") ??
    null;
  const replyText = reply === null ? null : reply.text;
  return {
    silent: replyText === null || isSilentCoordinatorCheckinReply(replyText),
    replyText,
  };
};

/**
 * Remove check-in turns from a conversation's message list. Automation user
 * messages never render; a check-in's assistant replies render only when
 * non-silent (and not while a streaming one may still become the sentinel).
 * Returns the filtered messages plus the turnIds that are check-ins, so callers
 * can also drop work/plan rows bound to those turns.
 */
export const suppressCoordinatorCheckinMessages = <T extends CoordinatorCheckinMessage>(
  messages: ReadonlyArray<T>,
): { readonly messages: T[]; readonly checkinTurnIds: ReadonlySet<string> } => {
  const checkinTurnIds = new Set<string>();
  const answeredCheckinTurnIds = new Set<string>();
  const kept: T[] = [];
  let pendingCheckinTurnId: string | null | undefined;
  let checkinOpen = false;
  for (const message of messages) {
    if (isCoordinatorCheckinUserMessage(message)) {
      if (message.turnId !== null && message.turnId !== undefined) {
        checkinTurnIds.add(message.turnId);
      }
      pendingCheckinTurnId = message.turnId ?? null;
      checkinOpen = true;
      continue;
    }
    if (isAutomationDispatchedUserMessage(message)) continue;
    if (message.role === "user") {
      checkinOpen = false;
      pendingCheckinTurnId = undefined;
      kept.push(message);
      continue;
    }
    if (message.role === "assistant" && checkinOpen) {
      const matchesCheckinTurn =
        pendingCheckinTurnId === null ||
        message.turnId === null ||
        message.turnId === undefined ||
        message.turnId === pendingCheckinTurnId;
      if (matchesCheckinTurn) {
        checkinOpen = false;
        pendingCheckinTurnId = undefined;
        if (message.turnId) answeredCheckinTurnIds.add(message.turnId);
        if (isSilentReplyMessage(message)) continue;
      }
    } else if (
      message.role === "assistant" &&
      message.turnId &&
      answeredCheckinTurnIds.has(message.turnId) &&
      isSilentReplyMessage(message)
    ) {
      continue;
    }
    kept.push(message);
  }
  return { messages: kept, checkinTurnIds };
};
