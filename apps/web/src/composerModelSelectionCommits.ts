import type { ThreadId } from "@synara/contracts";

type ComposerModelSelectionCommitListener = (threadId: ThreadId) => void;

const listeners = new Set<ComposerModelSelectionCommitListener>();

export function onComposerModelSelectionCommitted(
  listener: ComposerModelSelectionCommitListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyComposerModelSelectionCommitted(threadId: ThreadId): void {
  for (const listener of listeners) {
    listener(threadId);
  }
}
