import type { ThreadId } from "@synara/contracts";

type ThreadDetailSyncRetry = (threadId: ThreadId) => Promise<void>;
let activeRetry: ThreadDetailSyncRetry | null = null;

export function registerThreadDetailSyncRetry(retry: ThreadDetailSyncRetry): () => void {
  activeRetry = retry;
  return () => {
    if (activeRetry === retry) activeRetry = null;
  };
}

export function retryThreadDetailSync(threadId: ThreadId): Promise<void> {
  return activeRetry?.(threadId) ?? Promise.resolve();
}
