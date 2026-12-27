import type { ThreadId } from "@synara/contracts";

const DELETED_THREAD_LIMIT = 512;
const isLiveByDeletedThreadId = new Map<ThreadId, () => boolean>();

/** `isLive` lifts the block when a rolled-back draft send reuses the deleted id. */
export function blockDeletedThread(threadId: ThreadId, isLive: () => boolean): void {
  isLiveByDeletedThreadId.delete(threadId);
  isLiveByDeletedThreadId.set(threadId, isLive);
  if (isLiveByDeletedThreadId.size <= DELETED_THREAD_LIMIT) return;
  for (const oldestThreadId of isLiveByDeletedThreadId.keys()) {
    isLiveByDeletedThreadId.delete(oldestThreadId);
    return;
  }
}

export function isThreadDeleted(threadId: ThreadId): boolean {
  const isLive = isLiveByDeletedThreadId.get(threadId);
  if (!isLive) return false;
  if (!isLive()) return true;
  isLiveByDeletedThreadId.delete(threadId);
  return false;
}
