import type { MessageId, OrchestrationMessage, TurnId } from "@synara/contracts";

export type ForkSourceCutoff =
  | { readonly kind: "latest" }
  | { readonly kind: "turn"; readonly turnId: TurnId }
  | { readonly kind: "unavailable"; readonly reason: string };

const isConversationMessage = (message: Pick<OrchestrationMessage, "role">) =>
  message.role === "user" || message.role === "assistant";

export function resolveForkSourceCutoff(input: {
  readonly throughMessageId: MessageId | null | undefined;
  readonly sourceMessages:
    | ReadonlyArray<Pick<OrchestrationMessage, "id" | "role" | "turnId">>
    | undefined;
}): ForkSourceCutoff {
  if (!input.throughMessageId) {
    return { kind: "latest" };
  }
  const messages = input.sourceMessages;
  if (!messages) {
    return { kind: "unavailable", reason: "source thread is unavailable" };
  }
  const index = messages.findIndex((message) => message.id === input.throughMessageId);
  const message = index >= 0 ? messages[index] : undefined;
  if (!message) {
    return { kind: "unavailable", reason: "fork message is no longer in the source thread" };
  }
  const laterMessages = messages.slice(index + 1).filter(isConversationMessage);
  if (message.role !== "assistant") {
    return { kind: "unavailable", reason: "fork message is not an assistant turn boundary" };
  }
  const turnId = message.turnId;
  if (!turnId) {
    return { kind: "unavailable", reason: "fork message has no provider turn" };
  }
  if (laterMessages.some((later) => later.turnId === turnId)) {
    return { kind: "unavailable", reason: "fork message is not the end of its turn" };
  }
  return { kind: "turn", turnId };
}
