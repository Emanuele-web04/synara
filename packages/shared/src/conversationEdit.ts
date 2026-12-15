// FILE: conversationEdit.ts
// Purpose: Shared policy for deciding whether a user message can be edited and replayed.
// Layer: Shared orchestration utility
// Exports: collectTailTurnIds, failedTailTurnHintFor, resolveTailUserMessageEditTarget, resolveLatestTailUserMessageEditTarget

type TurnMessageLike<TTurnId extends string = string> = {
  readonly id: string;
  readonly turnId?: TTurnId | null | undefined;
};

type EditableMessageLike = TurnMessageLike & {
  readonly role: string;
  readonly source?: string | undefined;
  readonly asyncUserInput?:
    | { readonly response?: { readonly messageId: string } | undefined }
    | undefined;
};

export type TailUserMessageEditTarget =
  | {
      readonly editable: true;
      readonly messageId: string;
      readonly messageIndex: number;
      readonly mode: "rollback" | "active-tail";
      readonly rollbackTurnCount: number;
      readonly removedTurnIds: ReadonlyArray<string>;
    }
  | {
      readonly editable: false;
      readonly reason:
        | "missing-message"
        | "not-user-message"
        | "non-native-message"
        | "structured-answer"
        | "not-latest-native-user-message"
        | "missing-turn-metadata"
        | "spans-multiple-turns";
    };

/** The turn a tail prompt started when that turn settled without assistant output. */
export type FailedTailTurnHint = {
  readonly turnId: string;
  readonly pendingMessageId: string;
};

// A turn can fail after it starts (model unavailable, provider error) before it
// produces any assistant message. The user message it was started from keeps
// `turnId: null`, so message-only tail resolution reports `missing-turn-metadata`
// even though the turn exists and can be rolled back. Derive that missing link
// from the settled turn so edit-and-resend can replay the prompt instead.
export function failedTailTurnHintFor(
  turn:
    | {
        readonly turnId: string;
        readonly state: string;
        readonly assistantMessageId: string | null | undefined;
        readonly pendingMessageId?: string | null | undefined;
      }
    | null
    | undefined,
): FailedTailTurnHint | null {
  if (!turn) {
    return null;
  }
  if (turn.state !== "error" && turn.state !== "interrupted") {
    return null;
  }
  if (turn.assistantMessageId != null) {
    return null;
  }
  if (turn.pendingMessageId == null) {
    return null;
  }
  return { turnId: turn.turnId, pendingMessageId: turn.pendingMessageId };
}

function isNativeEditableSource(source: string | undefined): boolean {
  return source === undefined || source === "native";
}

function collectUniqueTurnIds<TTurnId extends string>(
  messages: ReadonlyArray<TurnMessageLike<TTurnId>>,
): TTurnId[] {
  return [...new Set(messages.flatMap((message) => (message.turnId ? [message.turnId] : [])))];
}

export function collectTailTurnIds<TTurnId extends string>(input: {
  readonly messages: ReadonlyArray<TurnMessageLike<TTurnId>>;
  readonly messageId: string;
}): TTurnId[] {
  const messageIndex = input.messages.findIndex((message) => message.id === input.messageId);
  if (messageIndex < 0) {
    return [];
  }
  return collectUniqueTurnIds(input.messages.slice(messageIndex));
}

function findLatestConversationUserMessageIndex(
  messages: ReadonlyArray<EditableMessageLike>,
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    // Structured replies are not editable, but still close the preceding prompt tail.
    if (
      message?.role === "user" &&
      (isNativeEditableSource(message.source) || message.source === "async-user-input")
    ) {
      return index;
    }
  }
  return -1;
}

// Edits are only safe at the tail: either replay the last concrete turn, or replace the active prompt.
export function resolveTailUserMessageEditTarget(input: {
  readonly messages: ReadonlyArray<EditableMessageLike>;
  readonly messageId: string;
  readonly activeTurnId?: string | null | undefined;
  readonly failedTailTurn?: FailedTailTurnHint | null | undefined;
}): TailUserMessageEditTarget {
  const messageIndex = input.messages.findIndex((message) => message.id === input.messageId);
  if (messageIndex < 0) {
    return { editable: false, reason: "missing-message" };
  }

  const message = input.messages[messageIndex];
  if (!message || message.role !== "user") {
    return { editable: false, reason: "not-user-message" };
  }
  if (!isNativeEditableSource(message.source)) {
    return { editable: false, reason: "non-native-message" };
  }
  if (input.messages.some((entry) => entry.asyncUserInput?.response?.messageId === message.id)) {
    return { editable: false, reason: "structured-answer" };
  }

  const latestNativeUserIndex = findLatestConversationUserMessageIndex(input.messages);
  if (messageIndex !== latestNativeUserIndex) {
    return { editable: false, reason: "not-latest-native-user-message" };
  }

  const removedTurnIds = collectTailTurnIds({
    messages: input.messages,
    messageId: input.messageId,
  });
  if (removedTurnIds.length > 1) {
    return { editable: false, reason: "spans-multiple-turns" };
  }

  if (removedTurnIds.length === 1) {
    return {
      editable: true,
      messageId: message.id,
      messageIndex,
      mode: "rollback",
      rollbackTurnCount: 1,
      removedTurnIds,
    };
  }

  if (input.activeTurnId) {
    return {
      editable: true,
      messageId: message.id,
      messageIndex,
      mode: "active-tail",
      rollbackTurnCount: 0,
      removedTurnIds: [],
    };
  }

  if (input.failedTailTurn?.pendingMessageId === message.id) {
    return {
      editable: true,
      messageId: message.id,
      messageIndex,
      mode: "rollback",
      rollbackTurnCount: 1,
      removedTurnIds: [input.failedTailTurn.turnId],
    };
  }

  return { editable: false, reason: "missing-turn-metadata" };
}

export function resolveLatestTailUserMessageEditTarget(input: {
  readonly messages: ReadonlyArray<EditableMessageLike>;
  readonly activeTurnId?: string | null | undefined;
  readonly failedTailTurn?: FailedTailTurnHint | null | undefined;
}): TailUserMessageEditTarget {
  const latestNativeUserIndex = findLatestConversationUserMessageIndex(input.messages);
  const latestNativeUserMessage = input.messages[latestNativeUserIndex];
  if (!latestNativeUserMessage) {
    return { editable: false, reason: "missing-message" };
  }
  return resolveTailUserMessageEditTarget({
    messages: input.messages,
    messageId: latestNativeUserMessage.id,
    activeTurnId: input.activeTurnId,
    failedTailTurn: input.failedTailTurn,
  });
}
