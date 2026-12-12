import type {
  MessageId,
  OrchestrationLatestTurn,
  OrchestrationThreadActivity,
  TurnId,
} from "@synara/contracts";

// The hidden request ID links provider checkpoint and restart recovery to the same turn.
export const TURN_RESUME_MESSAGE_ID_PREFIX = "turn-resume:";
export const QUIT_RESUME_INTERRUPT_COMMAND_PREFIX = "quit-resume-interrupt:";

/**
 * What Resume continues after an interrupted turn:
 * - `resend`: the server recorded a rejection before dispatch for this message.
 * - `continue`: the latest turn was interrupted or failed after starting.
 */
export type TurnResumeTarget =
  | { readonly kind: "resend"; readonly messageId: MessageId; readonly rejectionSequence: number }
  | {
      readonly kind: "continue";
      readonly turnId: TurnId;
      readonly state: Extract<OrchestrationLatestTurn["state"], "interrupted" | "error">;
    };

export interface TurnResumeMessage {
  readonly id: MessageId;
  readonly role: "user" | "assistant" | "system";
  /** Set once the request started a turn (projected from the turn request rows). */
  readonly turnId?: TurnId | null | undefined;
  readonly startsNewTurn?: boolean | undefined;
  readonly createdAt?: string | undefined;
}

export function isRetryableTurnRejection(
  activity: OrchestrationThreadActivity,
  messageId: MessageId,
): boolean {
  const { payload } = activity;
  return (
    activity.kind === "provider.turn.start.failed" &&
    activity.turnId === null &&
    typeof payload === "object" &&
    payload !== null &&
    "messageId" in payload &&
    payload.messageId === messageId &&
    "settlementStatus" in payload &&
    payload.settlementStatus === "retryable"
  );
}

/**
 * Callers still own the live guards: nothing in flight, no pending approval or
 * question, no queued follow-up, no delivery quarantine.
 */
export function resolveTurnResumeTarget(thread: {
  readonly messages: ReadonlyArray<TurnResumeMessage>;
  readonly activities?: ReadonlyArray<OrchestrationThreadActivity> | undefined;
  readonly latestTurn:
    | (Pick<OrchestrationLatestTurn, "turnId" | "state" | "pendingMessageId"> & {
        readonly requestedAt?: string;
      })
    | null;
}): TurnResumeTarget | null {
  const latestTurn = thread.latestTurn;
  if (latestTurn?.state === "running") {
    return null;
  }
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index];
    // Anything answered after the newest request means it was delivered, even
    // on rows that predate turn request links.
    if (!message || message.role === "assistant") break;
    // Steers ride an existing turn and never start one of their own.
    if (message.role !== "user" || message.startsNewTurn === false) continue;
    if (message.turnId != null || latestTurn?.pendingMessageId === message.id) break;
    // A later continuation can have no visible message of its own.
    if (
      latestTurn?.pendingMessageId?.startsWith(TURN_RESUME_MESSAGE_ID_PREFIX) &&
      latestTurn.requestedAt &&
      message.createdAt &&
      latestTurn.requestedAt > message.createdAt
    )
      break;

    // A lost acknowledgement can leave an accepted prompt unlinked. Never
    // fall back to continuing an older turn while this request is unresolved.
    const rejection = thread.activities?.findLast((activity) =>
      isRetryableTurnRejection(activity, message.id),
    );
    if (rejection?.sequenceSource !== "orchestration" || rejection.sequence === undefined) {
      return null;
    }
    return { kind: "resend", messageId: message.id, rejectionSequence: rejection.sequence };
  }
  if (latestTurn?.state === "interrupted" || latestTurn?.state === "error") {
    return { kind: "continue", turnId: latestTurn.turnId, state: latestTurn.state };
  }
  return null;
}
