import type { OrchestrationThreadActivity } from "@synara/contracts";

import type { Thread } from "../types";

export type QueuedComposerPauseReason = "stopped" | "error" | "usage-limit";

export interface QueuedComposerPause {
  readonly reason: QueuedComposerPauseReason;
  readonly turnId: string;
}

const USAGE_LIMIT_ERROR_PATTERN = /\b(?:usage|rate)[ _-]limit/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function turnHitUsageLimit(
  latestTurn: NonNullable<Thread["latestTurn"]>,
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  threadError: string | null | undefined,
): boolean {
  // The thread error can outlive its turn, so only trust it for a failed turn.
  if (latestTurn.state === "error" && threadError && USAGE_LIMIT_ERROR_PATTERN.test(threadError)) {
    return true;
  }
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index];
    if (!activity) continue;
    if (activity.turnId !== latestTurn.turnId && activity.createdAt < latestTurn.requestedAt) {
      break;
    }
    if (activity.turnId != null && activity.turnId !== latestTurn.turnId) continue;
    if (activity.kind !== "account.rate-limited") continue;
    if (asRecord(activity.payload)?.status === "rejected") {
      return true;
    }
  }
  return false;
}

export function deriveQueuedComposerPause(input: {
  latestTurn: Thread["latestTurn"] | null | undefined;
  activities: ReadonlyArray<OrchestrationThreadActivity>;
  threadError: string | null | undefined;
  queuedTurnCount: number;
  stoppedTurnId: string | null | undefined;
  resumedTurnId: string | null | undefined;
  usageLimitRecovery?: Thread["usageLimitRecovery"];
}): QueuedComposerPause | null {
  const { latestTurn } = input;
  if (input.queuedTurnCount > 0 && input.usageLimitRecovery && latestTurn?.state !== "running") {
    return { reason: "usage-limit", turnId: input.usageLimitRecovery.turnId };
  }
  if (input.queuedTurnCount === 0 || !latestTurn || latestTurn.state === "running") {
    return null;
  }
  const acknowledged = input.resumedTurnId === latestTurn.turnId;
  if (!acknowledged && turnHitUsageLimit(latestTurn, input.activities, input.threadError)) {
    return { reason: "usage-limit", turnId: latestTurn.turnId };
  }
  if (input.stoppedTurnId) {
    return { reason: "stopped", turnId: latestTurn.turnId };
  }
  if (!acknowledged && latestTurn.state === "error") {
    return { reason: "error", turnId: latestTurn.turnId };
  }
  return null;
}
