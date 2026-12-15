// FILE: useTemporaryThreadLifecycle.ts
// Purpose: Deletes temporary threads when focus leaves them.
// Layer: Web route lifecycle hook
// Exports: useTemporaryThreadLifecycle

import type { ThreadId } from "@synara/contracts";
import { useLayoutEffect, useRef } from "react";
import { composerDraftsMatchForCleanup } from "../composerDraftDomain";
import {
  type DraftThreadState,
  composerThreadDraftIsPending,
  useComposerDraftStore,
} from "../composerDraftStore";
import { hasUnsettledComposerTurn } from "../lib/composerTurnSettlement";
import { reconcileDeletedThreadFromClient } from "../lib/deletedThreadClientReconciliation";
import {
  cancelTemporaryThreadCleanup,
  leaveTemporaryThread,
  resolveTemporaryThreadIdToDelete,
} from "../lib/temporaryThread";
import { newCommandId, newThreadId } from "../lib/utils";
import { readNativeApi } from "../nativeApi";
import { useSplitViewStore } from "../splitViewStore";
import { useStore } from "../store";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { useTerminalStateStore } from "../terminalStateStore";
import { getThreadFromState } from "../threadDerivation";

// Once thread.delete is submitted, cancellation can no longer make the
// identifier safe to send to. Retain the workspace until the RPC settles.
const deleting = new Map<ThreadId, { draft: DraftThreadState; replacement?: ThreadId }>();

export function reopenDeletingTemporaryDraft(id: ThreadId): ThreadId | null {
  const pending = deleting.get(id);
  if (!pending) return null;
  if (pending.replacement) return pending.replacement;
  const state = useComposerDraftStore.getState();
  const content = state.draftsByThreadId[id];
  if (
    !content ||
    !composerThreadDraftIsPending(content) ||
    content.queuedTurns.length ||
    hasUnsettledComposerTurn(id)
  )
    return null;

  const fresh = newThreadId();
  pending.replacement = fresh;
  // Move attachment ownership atomically, before cleanup can revoke previews.
  const { [id]: _oldContent, ...drafts } = state.draftsByThreadId;
  const { [id]: previous, ...threads } = state.draftThreadsByThreadId;
  const { promotedTo: _promotion, ...workspace } = previous ?? pending.draft;
  const mappings = { ...state.projectDraftThreadIdByProjectId };
  for (const key of Object.keys(mappings)) {
    if (mappings[key] === id) mappings[key] = fresh;
  }
  useComposerDraftStore.setState({
    draftsByThreadId: { ...drafts, [fresh]: content },
    draftThreadsByThreadId: { ...threads, [fresh]: { ...workspace, isTemporary: true } },
    projectDraftThreadIdByProjectId: mappings,
  });
  useTemporaryThreadStore.getState().markTemporaryThread(fresh);
  return fresh;
}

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

  useLayoutEffect(() => {
    if (activeThreadId) cancelTemporaryThreadCleanup(activeThreadId);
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
    if (draftThreadsByThreadId[temporaryThreadId]?.isTemporary) {
      useTemporaryThreadStore.getState().markTemporaryThread(temporaryThreadId);
    }
    leaveTemporaryThread(temporaryThreadId, (stillCurrent) =>
      disposeTemporaryThread({
        temporaryThreadId,
        stillCurrent,
        clearDraftThread,
        clearTerminalState,
        removeThreadFromSplitViews,
        clearTemporaryThread,
      }),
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

export async function disposeTemporaryThread(input: {
  temporaryThreadId: ThreadId;
  stillCurrent: () => boolean;
  clearDraftThread: (threadId: ThreadId) => void;
  clearTerminalState: (threadId: ThreadId) => void;
  removeThreadFromSplitViews: (threadId: ThreadId) => void;
  clearTemporaryThread: (threadId: ThreadId) => void;
}): Promise<void> {
  const { temporaryThreadId: threadId } = input;
  const captured = useComposerDraftStore.getState().draftsByThreadId[threadId];
  const canDelete = () =>
    input.stillCurrent() &&
    composerDraftsMatchForCleanup(
      useComposerDraftStore.getState().draftsByThreadId[threadId],
      captured,
    ) &&
    useTemporaryThreadStore.getState().temporaryThreadIds[threadId] === true;
  if (
    !canDelete() ||
    (captured && composerThreadDraftIsPending(captured) && hasUnsettledComposerTurn(threadId))
  )
    return;
  const api = readNativeApi();
  const readThread = () => getThreadFromState(useStore.getState(), threadId);
  const session = readThread()?.session;
  if (api && session && session.status !== "closed") {
    await api.orchestration
      .dispatchCommand({
        type: "thread.session.stop",
        commandId: newCommandId(),
        threadId,
        createdAt: new Date().toISOString(),
      })
      .catch(() => undefined);
    if (!canDelete()) return;
  }
  if (api) {
    await api.terminal.close({ threadId, deleteHistory: true }).catch(() => undefined);
    if (!canDelete()) return;
  }

  // A successful creation can precede its shell. Failed or uncertain deletes
  // must leave the local draft and attachments available for recovery.
  const thread = readThread();
  const draft = useComposerDraftStore.getState().getDraftThread(threadId);
  if (thread || draft?.promotedTo === threadId) {
    if (!api) return;
    if (draft) deleting.set(threadId, { draft });
    else if (thread) {
      deleting.set(threadId, {
        draft: {
          projectId: thread.projectId,
          createdAt: new Date().toISOString(),
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          entryPoint: "chat",
          branch: thread.branch,
          worktreePath: thread.worktreePath,
          workingDirectory: thread.workingDirectory ?? null,
          envMode: thread.envMode ?? (thread.worktreePath ? "worktree" : "local"),
        },
      });
    }
    try {
      await api.orchestration.dispatchCommand({
        type: "thread.delete",
        commandId: newCommandId(),
        threadId,
      });
      if (
        !canDelete() &&
        !(
          deleting.get(threadId)?.replacement &&
          !useComposerDraftStore.getState().draftsByThreadId[threadId]
        )
      )
        return;
    } finally {
      deleting.delete(threadId);
    }
    void reconcileDeletedThreadFromClient({
      threadId,
      removeDeletedThreadFromClientState: useStore.getState().removeDeletedThreadFromClientState,
    });
  }
  input.clearDraftThread(threadId);
  input.clearTerminalState(threadId);
  input.removeThreadFromSplitViews(threadId);
  input.clearTemporaryThread(threadId);
}
