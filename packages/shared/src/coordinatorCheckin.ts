// FILE: coordinatorCheckin.ts
// Purpose: Classify coordinator heartbeat ("check-in") turns so the transcript
// can hide them entirely while the group activity log can summarize what a
// check-in found.
// Layer: shared runtime logic (server ingest + web timeline derivation).

/** Exact reply the heartbeat prompt asks for when a check-in has nothing to report. */
export const COORDINATOR_CHECKIN_SILENT_SENTINEL = "SILENT";

/** A check-in is silent when the coordinator replies with just the sentinel
 * (case-insensitive, trailing punctuation tolerated). Any other text means it
 * has something for the user and the reply stays in the transcript. */
export const isSilentCoordinatorCheckinReply = (text: string): boolean => {
  const normalized = text
    .trim()
    .replace(/[\s.!…]+$/u, "")
    .toUpperCase();
  return normalized.length === 0 || normalized === COORDINATOR_CHECKIN_SILENT_SENTINEL;
};

/** A reply still streaming in may be the sentinel on its way ("S", "SILEN", "SILENT."): it is
 * held back while its trimmed text is a case-insensitive prefix of the sentinel (or the sentinel
 * itself). Empty text is not: nothing has streamed yet. */
export const isPendingSilentCoordinatorCheckinReply = (text: string): boolean => {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  return (
    COORDINATOR_CHECKIN_SILENT_SENTINEL.startsWith(trimmed.toUpperCase()) ||
    isSilentCoordinatorCheckinReply(trimmed)
  );
};

/** A reply to hide: the sentinel once settled, or what may still become it while it streams. */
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
  /** Still streaming in: a sentinel prefix ("SIL") stays hidden until it settles. */
  readonly streaming?: boolean | undefined;
}

/** The id the automation engine gives a run's user message (`automation:<runId>:message`). */
const AUTOMATION_RUN_MESSAGE_ID_PREFIX = "automation:";
/** The first line of an automation run's envelope (`Automation: <name>`). */
const AUTOMATION_RUN_ENVELOPE_PREFIX = "Automation:";

/** A user message the automation machinery dispatched rather than the user or the gateway: an
 * automation run, a usage-limit resume, a goal continuation, a worker recovery. Its prompt
 * never shows in a coordinator conversation. */
export const isAutomationDispatchedUserMessage = (message: {
  readonly role: string;
  readonly dispatchOrigin?: string | undefined;
}): boolean => message.role === "user" && message.dispatchOrigin === "automation";

/** Check-in turns are the ones an automation run (a Hub heartbeat or wake) started: its message
 * carries the run's id or envelope. A usage-limit resume or a goal continuation is also
 * automation-dispatched, but it carries on the work at hand, so it is no check-in. */
export const isCoordinatorCheckinUserMessage = (message: {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly dispatchOrigin?: string | undefined;
}): boolean =>
  isAutomationDispatchedUserMessage(message) &&
  (message.id.startsWith(AUTOMATION_RUN_MESSAGE_ID_PREFIX) ||
    message.text.startsWith(AUTOMATION_RUN_ENVELOPE_PREFIX));

/**
 * Classify a completed turn against the thread's messages: it is a check-in
 * when the turn's user message was automation-dispatched. Returns the first
 * assistant reply bound to the turn (or the next assistant message as a
 * positional fallback) plus whether it counts as silent; null for ordinary
 * turns.
 */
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
  // Turns already answered by a check-in reply: a later "SILENT" in the same turn (a
  // reply first, then the sentinel) is still a silent check-in line.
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
    // Another automation turn (a usage-limit resume, a goal continuation) is ordinary work: only
    // its prompt stays hidden. A check-in still waiting for its reply keeps waiting.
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
      // An assistant message bound to another turn leaves the check-in pending;
      // its own reply is evaluated when it arrives.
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
