import type { ThreadId } from "@synara/contracts";
import { useDiffRenderModeStore } from "../diffRenderModeStore";
import { clearDeletedThreadComposerTurnSettlement } from "./composerTurnSettlement";

interface DeletedThreadClientReconciliationInput {
  threadIds: ReadonlyArray<ThreadId>;
  removeDeletedThreadFromClientState: (threadId: ThreadId) => void;
}

interface DeletedThreadClientReconciliationSingleInput extends Omit<
  DeletedThreadClientReconciliationInput,
  "threadIds"
> {
  threadId: ThreadId;
}

export function reconcileDeletedThreadFromClient(
  input: DeletedThreadClientReconciliationSingleInput,
): Promise<void> {
  return reconcileDeletedThreadsFromClient({
    threadIds: [input.threadId],
    removeDeletedThreadFromClientState: input.removeDeletedThreadFromClientState,
  });
}

// Reconciliation is local-only; shell snapshots and events own authoritative refresh and can arrive stale while a delete propagates.
export async function reconcileDeletedThreadsFromClient(
  input: DeletedThreadClientReconciliationInput,
): Promise<void> {
  const threadIds = [...new Set(input.threadIds)];
  if (threadIds.length === 0) {
    return;
  }

  for (const threadId of threadIds) {
    useDiffRenderModeStore.getState().removeThread(threadId);
    input.removeDeletedThreadFromClientState(threadId);
    await clearDeletedThreadComposerTurnSettlement(threadId);
  }
}
