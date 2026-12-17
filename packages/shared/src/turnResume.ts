import type { MessageId, OrchestrationLatestTurn, TurnId } from "@synara/contracts";

export const TURN_RESUME_MESSAGE_ID_PREFIX = "turn-resume:";
export const QUIT_RESUME_INTERRUPT_COMMAND_PREFIX = "quit-resume-interrupt:";

export type TurnResumeTarget =
  | { readonly kind: "resend"; readonly messageId: MessageId }
  | {
      readonly kind: "continue";
      readonly turnId: TurnId;
      readonly state: Extract<OrchestrationLatestTurn["state"], "interrupted" | "error">;
    };

export interface TurnResumeMessage {
  readonly id: MessageId;
  readonly role: "user" | "assistant" | "system";
  readonly turnId?: TurnId | null | undefined;
  readonly startsNewTurn?: boolean | undefined;
}

export function resolveTurnResumeTarget(thread: {
  readonly messages: ReadonlyArray<TurnResumeMessage>;
  readonly latestTurn: Pick<OrchestrationLatestTurn, "turnId" | "state"> | null;
}): TurnResumeTarget | null {
  const latestTurn = thread.latestTurn;
  if (latestTurn?.state === "running") {
    return null;
  }
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index];
    // Anything answered after the newest request means it was delivered, even on rows that predate turn request links.
    if (!message || message.role === "assistant") break;
    // Steers ride an existing turn and never start one of their own.
    if (message.role !== "user" || message.startsNewTurn === false) continue;
    if ((message.turnId ?? null) === null) {
      return { kind: "resend", messageId: message.id };
    }
    break;
  }
  if (latestTurn?.state === "interrupted" || latestTurn?.state === "error") {
    return { kind: "continue", turnId: latestTurn.turnId, state: latestTurn.state };
  }
  return null;
}
