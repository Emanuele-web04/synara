/** Provider callbacks die with their runtime while the durable pending row survives; settle it with a stale-detail failure activity. */
import type { CommandId, OrchestrationCommand, ThreadId } from "@synara/contracts";
import { EventId } from "@synara/contracts";
import {
  buildStalePendingRequestFailureDetail,
  type PendingThreadRequestKind,
} from "@synara/shared/threadSummary";

import type { ProjectionPendingInteraction } from "../persistence/Services/ProjectionPendingInteractions.ts";

export type ThreadActivityAppendCommand = Extract<
  OrchestrationCommand,
  { readonly type: "thread.activity.append" }
>;

export function isUnsettledPendingInteraction(
  row: Pick<ProjectionPendingInteraction, "status">,
): boolean {
  return row.status !== "confirmed";
}

export function pendingInteractionRequestKind(
  interactionKind: ProjectionPendingInteraction["interactionKind"],
): PendingThreadRequestKind {
  return interactionKind === "approval" ? "approval" : "user-input";
}

/** Omit lifecycleGeneration when nothing is answerable (process restart); a mismatched generation would leave the question card up. */
export function buildStalePendingRequestSettlementCommand(input: {
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly requestKind: PendingThreadRequestKind;
  readonly requestId: string;
  readonly lifecycleGeneration?: string | null;
  readonly now: string;
}): ThreadActivityAppendCommand {
  const isApproval = input.requestKind === "approval";
  return {
    type: "thread.activity.append",
    commandId: input.commandId,
    threadId: input.threadId,
    activity: {
      id: EventId.makeUnsafe(input.commandId),
      tone: "error",
      kind: isApproval ? "provider.approval.respond.failed" : "provider.user-input.respond.failed",
      summary: isApproval
        ? "Provider approval response failed"
        : "Provider user input response failed",
      payload: {
        detail: buildStalePendingRequestFailureDetail(input.requestKind, input.requestId),
        requestId: input.requestId,
        ...(input.lifecycleGeneration ? { lifecycleGeneration: input.lifecycleGeneration } : {}),
      },
      turnId: null,
      createdAt: input.now,
    },
    createdAt: input.now,
  };
}
