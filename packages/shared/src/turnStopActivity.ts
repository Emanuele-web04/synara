import type { OrchestrationEvent, OrchestrationThreadActivity, TurnId } from "@synara/contracts";

// Only explicit manual intent certifies the user Stop control. Automatic,
// agent, steering and historical requests remain neutral without that actor.
export function deriveTurnStopActivity(
  event: Extract<OrchestrationEvent, { type: "thread.turn-interrupt-requested" }>,
  activeTurnId: TurnId | null,
): OrchestrationThreadActivity | null {
  if (event.payload.requestedBy !== "user") return null;
  const turnId = event.payload.turnId ?? activeTurnId;
  if (turnId === null) return null;
  return {
    id: event.eventId,
    turnId,
    createdAt: event.payload.createdAt,
    tone: "info",
    kind: "turn.stop-requested",
    summary: "Stop requested",
    payload: { requestedBy: "user" },
    sequence: event.sequence,
    sequenceSource: "orchestration",
  };
}

/** The turn a user pressed Stop on, from a projected thread activity; null for any other. */
export function userStoppedTurnId(activity: {
  readonly kind: string;
  readonly turnId: TurnId | null;
  readonly payload: unknown;
}): TurnId | null {
  if (activity.kind !== "turn.stop-requested" || activity.turnId === null) return null;
  const payload = activity.payload as { readonly requestedBy?: unknown } | null;
  return payload?.requestedBy === "user" ? activity.turnId : null;
}
