// FILE: errorMessages.ts
// Purpose: Normalizes nested Error-like values into readable messages.
// Layer: Shared utility
// Exports: collectErrorMessages, describeErrorMessage, sanitizeUserFacingErrorMessage, invariant markers

// Stable phrase embedded in the server's "thread is not archived" orchestration
// invariant message. Shared so the server (which builds the message) and the
// client (which detects an Undo that raced another restore) reference one source
// of truth and cannot silently drift apart when the wording is edited.
export const THREAD_NOT_ARCHIVED_INVARIANT_MARKER = "is not archived for command";

// A duplicate approval can race the authoritative interaction update back to
// the browser. The server still rejects the duplicate, while the client treats
// this marker as an instruction to refresh the already-settled request.
export const APPROVAL_ALREADY_ANSWERED_INVARIANT_MARKER = "was already answered.";

// Keep readable provider failures in the transcript; full causes belong in logs.
export function sanitizeUserFacingErrorMessage(message: string, fallback: string): string {
  const firstLine = message.trim().split("\n")[0]?.trim() ?? "";
  const withoutInlineStack = firstLine
    .replace(/\s+at file:\/\/.*$/s, "")
    .replace(/\s+at (?:async )?\S+ \((?:file:\/\/|\/|[A-Za-z]:\\).*:\d+(?::\d+)?\)$/s, "")
    .trim();
  return withoutInlineStack.length > 0 ? withoutInlineStack : fallback;
}

export function collectErrorMessages(
  error: unknown,
  messages: string[] = [],
  seen = new Set<unknown>(),
): string[] {
  if (!error || seen.has(error)) return messages;
  seen.add(error);

  if (typeof error === "string") {
    const message = error.trim();
    if (message.length > 0) messages.push(message);
    return messages;
  }

  if (error instanceof Error) {
    // Effect constructs some tagged errors (for example its message-less
    // TimeoutError) with an own `message` of undefined, so never assume a
    // string here.
    const message = typeof error.message === "string" ? error.message.trim() : "";
    if (message.length > 0) messages.push(message);
    collectErrorMessages((error as { cause?: unknown }).cause, messages, seen);
    return messages;
  }

  if (typeof error === "object") {
    const value = error as { message?: unknown; cause?: unknown };
    if (typeof value.message === "string") {
      const message = value.message.trim();
      if (message.length > 0) messages.push(message);
    }
    collectErrorMessages(value.cause, messages, seen);
  }

  return messages;
}

export function describeErrorMessage(error: unknown, fallbackMessage: string): string {
  const messages = collectErrorMessages(error);
  const uniqueMessages = messages.filter(
    (message, index) => messages.findIndex((candidate) => candidate === message) === index,
  );
  if (uniqueMessages.length === 0) return fallbackMessage;
  return uniqueMessages.join(": ");
}
