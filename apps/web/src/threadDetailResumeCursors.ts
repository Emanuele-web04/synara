import type { OrchestrationSubscribeThreadInput, ThreadId } from "@synara/contracts";

// A cursor is valid only while cached detail is coherent to it and only against the journal that issued it.
const resumeCursorByThreadId = new Map<ThreadId, number>();

export function advanceThreadDetailResumeCursor(threadId: ThreadId, sequence: number): void {
  const current = resumeCursorByThreadId.get(threadId);
  if (current === undefined || sequence > current) {
    resumeCursorByThreadId.set(threadId, sequence);
  }
}

/** Snapshots replace cached detail wholesale, so their fence wins even when lower (server restored from backup). */
export function setThreadDetailResumeCursor(threadId: ThreadId, sequence: number): void {
  resumeCursorByThreadId.set(threadId, sequence);
}

export function getThreadDetailResumeCursor(threadId: ThreadId): number | undefined {
  return resumeCursorByThreadId.get(threadId);
}

export function hasThreadDetailResumeCursor(threadId: ThreadId): boolean {
  return resumeCursorByThreadId.has(threadId);
}

export function clearThreadDetailResumeCursor(threadId: ThreadId): void {
  resumeCursorByThreadId.delete(threadId);
}

export function retainThreadDetailResumeCursors(threadIds: ReadonlySet<ThreadId>): void {
  for (const threadId of resumeCursorByThreadId.keys()) {
    if (!threadIds.has(threadId)) {
      resumeCursorByThreadId.delete(threadId);
    }
  }
}

/** Sequences are only comparable within one server journal, so drop all cursors on a new instance until the protocol carries an epoch. */
export function resetThreadDetailResumeCursors(): void {
  resumeCursorByThreadId.clear();
}

export function buildThreadSubscribeInput(threadId: ThreadId): OrchestrationSubscribeThreadInput {
  const afterSequence = resumeCursorByThreadId.get(threadId);
  return afterSequence === undefined
    ? { threadId }
    : { threadId, afterSequence, batchReplay: true };
}

export function resetThreadDetailResumeCursorsForTests(): void {
  resetThreadDetailResumeCursors();
}
