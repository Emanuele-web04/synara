// FILE: temporaryThread.ts
// Purpose: Isolates temporary-thread auto-delete decisions from route lifecycle effects.
// Layer: Web route/domain helpers
// Exports: switch-aware resolver for temporary thread cleanup

import type { ThreadId } from "@synara/contracts";
import type { DraftThreadState } from "../composerDraftStore";

export function resolveTemporaryThreadIdToDelete(input: {
  previousThreadId: ThreadId | null;
  nextThreadId: ThreadId | null;
  previousThreadWasTemporary?: boolean;
  draftThreadsByThreadId: Record<string, DraftThreadState | undefined>;
}): ThreadId | null {
  const previousThreadId = input.previousThreadId;
  if (!previousThreadId || previousThreadId === input.nextThreadId) {
    return null;
  }
  const previousDraftThread = input.draftThreadsByThreadId[previousThreadId];
  if (input.previousThreadWasTemporary !== true && previousDraftThread?.isTemporary !== true) {
    return null;
  }
  return previousThreadId;
}

// A send owns the draft through worktree setup and failure recovery, not just
// the create RPC. A promotion can also run independently (e.g. terminal first).
// Keep state only while there is work or a pending navigation away.
type Dispose = (stillCurrent: () => boolean) => Promise<void>;
interface ThreadWork {
  writers: number;
  running: boolean;
  leave?: { dispose: Dispose };
}
const work = new Map<ThreadId, ThreadWork>();

function forThread(id: ThreadId): ThreadWork {
  let state = work.get(id);
  if (!state) {
    state = { writers: 0, running: false };
    work.set(id, state);
  }
  return state;
}

function drain(id: ThreadId, state: ThreadWork): void {
  if (state.running || state.writers) return;
  const leave = state.leave;
  if (!leave) {
    work.delete(id);
    return;
  }
  state.running = true;
  void leave
    .dispose(() => state.leave === leave)
    .catch(() => console.warn("[temporary-thread] Cleanup failed, keeping the draft"))
    .finally(() => {
      if (state.leave === leave) delete state.leave;
      state.running = false;
      drain(id, state);
    });
}

export function observeThreadWrite<T>(
  id: ThreadId,
  operation: Promise<T>,
  succeeded: (result: T) => boolean,
): void {
  const state = forThread(id);
  state.writers++;
  // Revoke an in-progress cleanup even if this write finishes before the
  // terminal closes. A fresh cleanup may run only after successful settlement.
  if (state.running && state.leave) state.leave = { ...state.leave };
  const finish = (ok: boolean) => {
    if (!ok) delete state.leave;
    state.writers--;
    drain(id, state);
  };
  void operation.then(
    (result) => finish(succeeded(result)),
    () => finish(false),
  );
}

export function leaveTemporaryThread(id: ThreadId, dispose: Dispose): void {
  const state = forThread(id);
  state.leave = { dispose };
  drain(id, state);
}

export function cancelTemporaryThreadCleanup(id: ThreadId): void {
  const state = work.get(id);
  if (state) delete state.leave;
}
