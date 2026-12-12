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
  const disposingThreadIdsRef = useRef<Set<ThreadId>>(new Set());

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
    if (!temporaryThreadId || disposingThreadIdsRef.current.has(temporaryThreadId)) {
      return;
    }

    disposingThreadIdsRef.current.add(temporaryThreadId);
    void disposeTemporaryThread({
      temporaryThreadId,
      isThreadActive: () => previousThreadStateRef.current.threadId === temporaryThreadId,
      disposingThreadIds: disposingThreadIdsRef.current,
      clearDraftThread,
      clearTerminalState,
      removeThreadFromSplitViews,
      clearTemporaryThread,
    });
  }, [
    activeThreadId,
    clearDraftThread,
    clearTerminalState,
    clearTemporaryThread,
    removeThreadFromSplitViews,
    temporaryThreadIds,
  ]);
}

// Module-level so the try/finally stays outside the compiled hook body —
// React Compiler does not yet support try/finally and would otherwise skip
// optimizing the whole hook.
async function disposeTemporaryThread(input: {
  temporaryThreadId: ThreadId;
  isThreadActive: () => boolean;
  disposingThreadIds: Set<ThreadId>;
  clearDraftThread: (threadId: ThreadId) => void;
  clearTerminalState: (threadId: ThreadId) => void;
  removeThreadFromSplitViews: (threadId: ThreadId) => void;
  clearTemporaryThread: (threadId: ThreadId) => void;
}): Promise<void> {
  const { temporaryThreadId } = input;
  try {
    const api = readNativeApi();
    const readDraft = () => useComposerDraftStore.getState().getDraftThread(temporaryThreadId);
    const draft = readDraft();
    // A restored draft can carry the only temporary flag. Keep that flag in
    // the existing marker if promotion starts while cleanup is waiting.
    if (draft?.isTemporary === true) {
      useTemporaryThreadStore.getState().markTemporaryThread(temporaryThreadId);
    }
    const canDispose = () =>
      !input.isThreadActive() &&
      (useTemporaryThreadStore.getState().temporaryThreadIds[temporaryThreadId] === true ||
        readDraft()?.isTemporary === true);
    // The create acknowledgment proves the thread exists before its shell
    // snapshot arrives. Rejection alone does not give permission to delete it.
    const confirmPendingCreate = () =>
      readPendingThreadCreate(temporaryThreadId)?.then(
        (result) => result === "created" || result === "exists",
        () => false,
      );
    const pendingCreate = confirmPendingCreate();
    let creationConfirmed = pendingCreate ? await pendingCreate : false;
    if (!canDispose()) return;

    const readServerThread = () => getThreadFromState(useStore.getState(), temporaryThreadId);
    const serverThread = readServerThread();
    const hasServerThread = () =>
      serverThread ||
      creationConfirmed ||
      draft?.promotedTo === temporaryThreadId ||
      readDraft()?.promotedTo === temporaryThreadId ||
      readServerThread();

    if (!api && hasServerThread()) return;
    if (api) {
      if (serverThread?.session && serverThread.session.status !== "closed") {
        await api.orchestration
          .dispatchCommand({
            type: "thread.session.stop",
            commandId: newCommandId(),
            threadId: temporaryThreadId,
            createdAt: new Date().toISOString(),
          })
          .catch(() => undefined);
      }

      if (!canDispose()) return;
      await api.terminal
        .close({ threadId: temporaryThreadId, deleteHistory: true })
        .catch(() => undefined);

      if (!canDispose()) return;
      // An asynchronous send can reach thread creation after the route has left.
      const lateCreate = confirmPendingCreate();
      if (lateCreate) {
        creationConfirmed = (await lateCreate) || creationConfirmed;
        if (!canDispose()) return;
      }
      if (hasServerThread()) {
        const deletedOnServer = await api.orchestration
          .dispatchCommand({
            type: "thread.delete",
            commandId: newCommandId(),
            threadId: temporaryThreadId,
          })
          .then(() => true)
          .catch(() => false);
        if (!deletedOnServer) return;
        void reconcileDeletedThreadFromClient({
          threadId: temporaryThreadId,
          removeDeletedThreadFromClientState:
            useStore.getState().removeDeletedThreadFromClientState,
        });
      }
    }

    input.clearDraftThread(temporaryThreadId);
    input.clearTerminalState(temporaryThreadId);
    input.removeThreadFromSplitViews(temporaryThreadId);
    input.clearTemporaryThread(temporaryThreadId);
  } finally {
    input.disposingThreadIds.delete(temporaryThreadId);
  }
}
