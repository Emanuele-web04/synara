// FILE: useTemporaryThreadLifecycle.ts
// Purpose: Deletes temporary threads when focus leaves them.
// Layer: Web route lifecycle hook
// Exports: useTemporaryThreadLifecycle

import type { ThreadId } from "@synara/contracts";
import { useEffect, useRef } from "react";
import { useComposerDraftStore } from "../composerDraftStore";
import { reconcileDeletedThreadFromClient } from "../lib/deletedThreadClientReconciliation";
import { resolveTemporaryThreadIdToDelete } from "../lib/temporaryThread";
import { readPendingThreadCreate } from "../lib/threadCreatePromotion";
import { newCommandId } from "../lib/utils";
import { readNativeApi } from "../nativeApi";
import { useSplitViewStore } from "../splitViewStore";
import { useStore } from "../store";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { useTerminalStateStore } from "../terminalStateStore";
import { getThreadExecutionLifetime, hasThreadCreateReceiptAfter } from "../threadExecutionState";
import { getThreadFromState } from "../threadDerivation";

export function useTemporaryThreadLifecycle(activeThreadId: ThreadId | null): void {
  const clearDraftThread = useComposerDraftStore((store) => store.clearDraftThread);
  const clearTerminalState = useTerminalStateStore((store) => store.clearTerminalState);
  const removeThreadFromSplitViews = useSplitViewStore((store) => store.removeThreadFromSplitViews);
  const temporaryThreadIds = useTemporaryThreadStore((store) => store.temporaryThreadIds);
  const clearTemporaryThread = useTemporaryThreadStore((store) => store.clearTemporaryThread);
  const initialDraftIsTemporary = useComposerDraftStore(
    (store) =>
      activeThreadId !== null && store.draftThreadsByThreadId[activeThreadId]?.isTemporary === true,
  );
  const previousThreadStateRef = useRef<{
    threadId: ThreadId | null;
    wasTemporary: boolean;
  }>({
    threadId: activeThreadId,
    wasTemporary:
      (activeThreadId ? temporaryThreadIds[activeThreadId] === true : false) ||
      initialDraftIsTemporary,
  });
  const cleanupRef = useRef({ lifetime: getThreadExecutionLifetime(), ids: new Set<ThreadId>() });

  useEffect(() => {
    const previousThreadState = previousThreadStateRef.current;
    const draftThreadsByThreadId = useComposerDraftStore.getState().draftThreadsByThreadId;
    previousThreadStateRef.current = {
      threadId: activeThreadId,
      wasTemporary: activeThreadId
        ? temporaryThreadIds[activeThreadId] === true ||
          draftThreadsByThreadId[activeThreadId]?.isTemporary === true
        : false,
    };

    const temporaryThreadId = resolveTemporaryThreadIdToDelete({
      previousThreadId: previousThreadState.threadId,
      nextThreadId: activeThreadId,
      previousThreadWasTemporary: previousThreadState.wasTemporary,
      draftThreadsByThreadId,
    });
    if (!temporaryThreadId) return;
    // A closing terminal on the old connection must neither block cleanup on
    // the new one nor release its lock when the old operation finally settles.
    if (cleanupRef.current.lifetime.aborted) {
      cleanupRef.current = { lifetime: getThreadExecutionLifetime(), ids: new Set() };
    }
    const disposingThreadIds = cleanupRef.current.ids;
    if (disposingThreadIds.has(temporaryThreadId)) return;
    disposingThreadIds.add(temporaryThreadId);
    void disposeTemporaryThread({
      temporaryThreadId,
      isThreadActive: () => previousThreadStateRef.current.threadId === temporaryThreadId,
      disposingThreadIds,
      clearDraftThread,
      clearTerminalState,
      removeThreadFromSplitViews,
      clearTemporaryThread,
    }).catch(() =>
      console.warn("[temporary-thread] Cleanup failed", { threadId: temporaryThreadId }),
    );
  }, [
    activeThreadId,
    clearDraftThread,
    clearTerminalState,
    clearTemporaryThread,
    removeThreadFromSplitViews,
    temporaryThreadIds,
  ]);
}

export const TEMPORARY_THREAD_DECISION_TIMEOUT_MS = 5_000;

interface TemporaryThreadDisposalInput {
  readonly temporaryThreadId: ThreadId;
  readonly isThreadActive: () => boolean;
  readonly disposingThreadIds: Set<ThreadId>;
  readonly clearDraftThread: (threadId: ThreadId) => void;
  readonly clearTerminalState: (threadId: ThreadId) => void;
  readonly removeThreadFromSplitViews: (threadId: ThreadId) => void;
  readonly clearTemporaryThread: (threadId: ThreadId) => void;
}

async function settleWithin<T>(promise: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), TEMPORARY_THREAD_DECISION_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Module-level so the try/finally stays outside the compiled hook body —
// React Compiler does not yet support try/finally and would otherwise skip
// optimizing the whole hook.
async function disposeTemporaryThread(input: TemporaryThreadDisposalInput): Promise<void> {
  const { temporaryThreadId: threadId, disposingThreadIds } = input;
  let ownsCleanup = true;
  try {
    const api = readNativeApi();
    const lifetime = getThreadExecutionLifetime();
    const readDraft = () => useComposerDraftStore.getState().getDraftThread(threadId);
    const readServerThread = () => getThreadFromState(useStore.getState(), threadId);
    // A restored draft may be the only record that this chat is temporary.
    // Promotion can retire the draft while cleanup is waiting.
    if (readDraft()?.isTemporary) useTemporaryThreadStore.getState().markTemporaryThread(threadId);
    const projectId = readDraft()?.projectId ?? readServerThread()?.projectId;
    const canDispose = () => {
      if (
        lifetime.aborted ||
        input.isThreadActive() ||
        !useTemporaryThreadStore.getState().temporaryThreadIds[threadId]
      )
        return false;
      const thread = readServerThread();
      const draft = readDraft();
      return (
        (!thread || thread.projectId === projectId) && (!draft || draft.projectId === projectId)
      );
    };
    // A persisted promotedTo can outlive the server that acknowledged it.
    const hasReceipt = () =>
      projectId !== undefined &&
      hasThreadCreateReceiptAfter(
        threadId,
        projectId,
        useStore.getState().shellSnapshotSequence ?? 0,
      );

    // The terminal can finish closing during a replacement send. Follow each
    // create to its own acknowledgement, even before the shell lists the chat.
    const waitForCreates = async () => {
      let pending = readPendingThreadCreate(threadId);
      while (pending) {
        const outcome = pending.catch(() => "unavailable" as const);
        if ((await settleWithin(outcome, null)) === null) {
          // Release the lock so a later visit can own cleanup. The original
          // promise is removed from the promotion map as soon as it settles.
          disposingThreadIds.delete(threadId);
          ownsCleanup = false;
          await outcome;
          if (disposingThreadIds.has(threadId) || !canDispose()) return false;
          disposingThreadIds.add(threadId);
          ownsCleanup = true;
        }
        if (!canDispose()) return false;
        pending = readPendingThreadCreate(threadId);
      }
      return true;
    };

    if (readPendingThreadCreate(threadId) && !(await waitForCreates())) return;
    if (!canDispose()) return;
    const serverThread = readServerThread();
    if (!api && (serverThread || hasReceipt())) return;
    if (api) {
      if (serverThread?.session && serverThread.session.status !== "closed") {
        await api.orchestration
          .dispatchCommand({
            type: "thread.session.stop",
            commandId: newCommandId(),
            threadId,
            createdAt: new Date().toISOString(),
          })
          .catch(() => undefined);
        if (!canDispose()) return;
      }
      await api.terminal.close({ threadId, deleteHistory: true }).catch(() => undefined);
      if (readPendingThreadCreate(threadId) && !(await waitForCreates())) return;
      if (!canDispose()) return;

      // A removal can supersede a successful create while the terminal is closing.
      if (hasReceipt() || readServerThread()) {
        const deleted = await settleWithin(
          api.orchestration
            .dispatchCommand({
              type: "thread.delete",
              commandId: newCommandId(),
              threadId,
            })
            .then(
              () => true,
              () => false,
            ),
          false,
        );
        if (lifetime.aborted) return;
        if (!deleted) {
          if (!canDispose()) return;
          input.clearDraftThread(threadId);
          input.clearTemporaryThread(threadId);
          console.warn("[temporary-thread] Temporary thread disposal did not complete", {
            threadId,
            reason: "delete-failed",
          });
          return;
        }
        await reconcileDeletedThreadFromClient({
          threadId,
          removeDeletedThreadFromClientState:
            useStore.getState().removeDeletedThreadFromClientState,
        });
      }
    }
    if (lifetime.aborted) return;
    input.clearDraftThread(threadId);
    input.clearTerminalState(threadId);
    input.removeThreadFromSplitViews(threadId);
    input.clearTemporaryThread(threadId);
  } finally {
    if (ownsCleanup) disposingThreadIds.delete(threadId);
  }
}
