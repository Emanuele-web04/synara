import type { OrchestrationShellStreamEvent, OrchestrationThreadShell } from "@synara/contracts";
import type { AppState } from "../storeState";

type ThreadUpdate = Extract<OrchestrationShellStreamEvent, { kind: "thread-upserted" }>;

export function canBatchBackgroundShell(state: AppState, thread: OrchestrationThreadShell) {
  const previous = state.threadShellById?.[thread.id];
  const turn = state.threadTurnStateById?.[thread.id]?.latestTurn;
  return Boolean(
    previous &&
    !previous.hasPendingApprovals &&
    !previous.hasPendingUserInput &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    (previous.pendingBackgroundTaskCount ?? 0) === (thread.pendingBackgroundTaskCount ?? 0) &&
    state.threadSessionById?.[thread.id]?.orchestrationStatus === thread.session?.status &&
    turn?.turnId === thread.latestTurn?.turnId &&
    turn?.state === thread.latestTurn?.state,
  );
}

export function createBackgroundShellBatch(
  publish: (events: ThreadUpdate[]) => void,
  limit: number,
) {
  let pending: ThreadUpdate[] = [];
  let timer: number | undefined;
  const flush = () => {
    if (!pending.length) return;
    window.clearTimeout(timer);
    timer = undefined;
    const batch = pending;
    pending = [];
    publish(batch);
  };
  return {
    flush,
    push(event: ThreadUpdate) {
      pending.push(event);
      if (pending.length >= limit) return flush();
      if (pending.length > 1) return;
      // An overdue animation frame can run between every WebSocket message when painting is expensive.
      timer = window.setTimeout(flush, 16);
    },
  };
}
