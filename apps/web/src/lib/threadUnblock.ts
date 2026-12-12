// FILE: threadUnblock.ts
// Purpose: Checks the current delivery and sets aside only the reviewed attempt.
// Layer: Web orchestration helper

import type { NativeApi, ProviderDeliveryBlockingEvidence, ThreadId } from "@synara/contracts";
import { matchesProviderDeliveryBlockDetail } from "@synara/shared/providerDeliveryBlock";

/** Code the server returns when a blocker no longer matches the requested state. */
export const PROVIDER_DELIVERY_RECONCILIATION_CONFLICT_CODE =
  "PROVIDER_DELIVERY_RECONCILIATION_CONFLICT";

type ThreadUnblockApi = Pick<
  NativeApi["orchestration"],
  "listProviderDeliveryBlockers" | "reconcileProviderDelivery"
>;

/** A session can show just the first line of the stored provider diagnostic. */
export async function readThreadDelivery(
  api: ThreadUnblockApi,
  threadId: ThreadId,
  detail: string,
) {
  const [row] = await api.listProviderDeliveryBlockers({ threadId, limit: 1 });
  if (!row) return null;
  if (
    row.threadId !== threadId ||
    !matchesProviderDeliveryBlockDetail(
      detail,
      row.lastError ?? "an earlier provider command failed",
    )
  ) {
    return "changed" as const;
  }
  return row;
}

/**
 * The reconciliation conflict is expected, not exceptional: two clients (or a
 * client and a server restart) can race to settle the same blocker.
 */
export function isProviderDeliveryReconciliationConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === PROVIDER_DELIVERY_RECONCILIATION_CONFLICT_CODE
  );
}

/** Older servers replay skipped writes on abandon. Never infer support from the error text. */
export async function unblockThreadFromClient(
  api: ThreadUnblockApi,
  threadId: ThreadId,
  reviewed?: ProviderDeliveryBlockingEvidence,
): Promise<void> {
  if (reviewed?.threadId !== threadId || reviewed.canSetAside !== true) return;
  await api.reconcileProviderDelivery({
    threadId,
    eventSequence: reviewed.eventSequence,
    expectedAttemptCount: reviewed.attemptCount,
    expectedState: reviewed.state,
    outcome: "abandon",
    note: "User set aside the reviewed request without retrying it.",
  });
}

/** A click event must never be interpreted as a thread id. */
export function resolveThreadUnblockTarget(
  targetThreadId: unknown,
  fallbackThreadId: ThreadId | null,
): ThreadId | null {
  return typeof targetThreadId === "string" ? (targetThreadId as ThreadId) : fallbackThreadId;
}
