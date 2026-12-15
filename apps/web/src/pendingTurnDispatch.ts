import type { ThreadId } from "@synara/contracts";

// The watchdog only re-syncs threads the store thinks are busy; a lost session-set(running) event corrupts that belief.
const pendingDispatchArmedAtByThreadId = new Map<ThreadId, number>();

export const PENDING_TURN_DISPATCH_MAX_AGE_MS = 30_000;

const dispatchListeners = new Set<() => void>();

export function subscribePendingTurnDispatch(listener: () => void): () => void {
  dispatchListeners.add(listener);
  return () => {
    dispatchListeners.delete(listener);
  };
}

export function markPendingTurnDispatch(threadId: ThreadId): void {
  pendingDispatchArmedAtByThreadId.set(threadId, Date.now());
  for (const listener of dispatchListeners) listener();
}

export function clearPendingTurnDispatch(threadId: ThreadId): void {
  pendingDispatchArmedAtByThreadId.delete(threadId);
}

export function hasPendingTurnDispatch(threadId: ThreadId): boolean {
  const armedAt = pendingDispatchArmedAtByThreadId.get(threadId);
  if (armedAt === undefined) {
    return false;
  }
  if (Date.now() - armedAt > PENDING_TURN_DISPATCH_MAX_AGE_MS) {
    pendingDispatchArmedAtByThreadId.delete(threadId);
    return false;
  }
  return true;
}
