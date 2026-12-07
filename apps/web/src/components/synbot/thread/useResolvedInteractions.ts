// FILE: useResolvedInteractions.ts
// Purpose: A bot thread's answered (or expired) approvals and questions for its transcript's
//          collapsed records (resolvedInteractions.logic.ts). What is still pending is
//          derived as ChatView derives its pending cards (useChatPendingInteractions): the
//          same activities, settlements and gate on a session that can still answer.
// Layer: SynBot thread hooks
// Exports: useResolvedInteractions

import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { useMemo } from "react";

import {
  canSessionAnswerPendingRequests,
  derivePendingApprovals,
  derivePendingUserInputs,
} from "~/session-logic";
import {
  deriveResolvedInteractions,
  type ResolvedInteraction,
} from "~/synbot/resolvedInteractions.logic";
import type { Thread } from "~/types";

const NONE: readonly ResolvedInteraction[] = [];

/** The thread's answered asks, oldest first (none until the thread has loaded). */
export function useResolvedInteractions(
  thread: Thread | null | undefined,
): readonly ResolvedInteraction[] {
  const activities = thread?.activities;
  const settlements = thread?.pendingInteractions;
  const hasPendingApprovals = thread?.hasPendingApprovals;
  const hasPendingUserInput = thread?.hasPendingUserInput;
  const latestTurnId = thread?.latestTurn?.turnId;
  const session = thread?.session ?? null;
  const canAnswer = canSessionAnswerPendingRequests(session);
  const activeTurnId = session?.activeTurnId ?? null;
  return useMemo(() => {
    if (!activities || activities.length === 0) return NONE;
    const pendingKeys = new Set<string>();
    if (canAnswer) {
      for (const pending of [
        ...derivePendingApprovals(activities, settlements, {
          authoritativeHasPending: hasPendingApprovals,
          latestTurnId,
        }),
        ...derivePendingUserInputs(activities, settlements, {
          authoritativeHasPending: hasPendingUserInput,
          latestTurnId,
        }),
      ]) {
        pendingKeys.add(pendingRequestInstanceKey(pending.requestId, pending.lifecycleGeneration));
      }
    }
    return deriveResolvedInteractions(activities, { pendingKeys, activeTurnId });
  }, [
    activities,
    settlements,
    hasPendingApprovals,
    hasPendingUserInput,
    latestTurnId,
    canAnswer,
    activeTurnId,
  ]);
}
