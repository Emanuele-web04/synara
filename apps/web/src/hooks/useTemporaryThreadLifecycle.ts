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
    void disposeTemporaryThreadWithRetry({
      temporaryThreadId,
      isThreadActive: () => previousThreadStateRef.current.threadId === temporaryThreadId,
      disposingThreadIds: disposingThreadIdsRef.current,
      clearDraftThread,
      clearTerminalState,
      removeThreadFromSplitViews,
      clearTemporaryThread,
    }).then(
      (disposal) => reportUnfinishedDisposal(temporaryThreadId, disposal),
      (error: unknown) =>
        console.warn("[temporary-thread] Temporary thread disposal threw", {
          threadId: temporaryThreadId,
          error,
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

export const TEMPORARY_THREAD_DECISION_TIMEOUT_MS = 5_000;

export type TemporaryThreadDisposal =
  | { readonly disposed: true }
  | {
      readonly disposed: false;
      readonly reason: "preserved" | "pending-create-timeout" | "delete-failed";
    };

type PendingThreadCreate = NonNullable<ReturnType<typeof readPendingThreadCreate>>;

interface TemporaryThreadDisposalInput {
  readonly temporaryThreadId: ThreadId;
  readonly isThreadActive: () => boolean;
  readonly disposingThreadIds: Set<ThreadId>;
  readonly clearDraftThread: (threadId: ThreadId) => void;
  readonly clearTerminalState: (threadId: ThreadId) => void;
  readonly removeThreadFromSplitViews: (threadId: ThreadId) => void;
  readonly clearTemporaryThread: (threadId: ThreadId) => void;
}

/**
 * A provider promise that never settles must not strand the lifecycle, and a
 * longer deadline is not a fix: the wait has to end in a reported failure.
 */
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
export async function disposeTemporaryThread(
  input: TemporaryThreadDisposalInput & {
    readonly pendingCreate?: PendingThreadCreate;
    readonly onTimeout?: (pending: PendingThreadCreate) => void;
  },
): Promise<TemporaryThreadDisposal> {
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
    const confirm = async (pending: PendingThreadCreate) => {
      const result = pending.then(
        (outcome) => outcome === "created" || outcome === "exists",
        () => false,
      );
      const decision = await settleWithin<boolean | "timeout">(result, "timeout");
      if (decision === "timeout") input.onTimeout?.(pending);
      return decision;
    };
    const first = input.pendingCreate ?? readPendingThreadCreate(temporaryThreadId);
    const initial = first ? await confirm(first) : false;
    if (initial === "timeout") return { disposed: false, reason: "pending-create-timeout" };
    let creationConfirmed = initial;
    if (!canDispose()) return { disposed: false, reason: "preserved" };

    const readServerThread = () => getThreadFromState(useStore.getState(), temporaryThreadId);
    const serverThread = readServerThread();
    const hasServerThread = () =>
      serverThread ||
      creationConfirmed ||
      draft?.promotedTo === temporaryThreadId ||
      readDraft()?.promotedTo === temporaryThreadId ||
      readServerThread();

    if (!api && hasServerThread()) return { disposed: false, reason: "preserved" };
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

      if (!canDispose()) return { disposed: false, reason: "preserved" };
      await api.terminal
        .close({ threadId: temporaryThreadId, deleteHistory: true })
        .catch(() => undefined);

      if (!canDispose()) return { disposed: false, reason: "preserved" };
      // An asynchronous send can reach thread creation after the route has left.
      // A failed create can be replaced during close. Read the live record
      // after every wait so an earlier failure cannot discard the retry.
      let lateCreate = readPendingThreadCreate(temporaryThreadId);
      while (lateCreate && lateCreate !== first) {
        const lateDecision = await confirm(lateCreate);
        if (lateDecision === "timeout") {
          return { disposed: false, reason: "pending-create-timeout" };
        }
        creationConfirmed ||= lateDecision;
        lateCreate = readPendingThreadCreate(temporaryThreadId);
        if (!canDispose()) return { disposed: false, reason: "preserved" };
      }
      if (hasServerThread()) {
        const deletedOnServer = await settleWithin(
          api.orchestration
            .dispatchCommand({
              type: "thread.delete",
              commandId: newCommandId(),
              threadId: temporaryThreadId,
            })
            .then(
              () => true,
              () => false,
            ),
          false,
        );
        if (!deletedOnServer) {
          // A reader who left will not come back to retry: keeping the marker
          // would surface a temporary thread that nothing ever disposes.
          if (!input.isThreadActive()) {
            input.clearDraftThread(temporaryThreadId);
            input.clearTemporaryThread(temporaryThreadId);
          }
          return { disposed: false, reason: "delete-failed" };
        }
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
    return { disposed: true };
  } finally {
    input.disposingThreadIds.delete(temporaryThreadId);
  }
}

// Release the disposal lock at the deadline. Follow the exact timed-out send,
// unless a later cleanup has already taken ownership or the reader returned.
async function disposeTemporaryThreadWithRetry(
  input: TemporaryThreadDisposalInput,
): Promise<TemporaryThreadDisposal> {
  const { temporaryThreadId, disposingThreadIds } = input;
  let pendingCreate: PendingThreadCreate | undefined;
  for (;;) {
    const retry: { pending?: PendingThreadCreate } = {};
    const result = await disposeTemporaryThread({
      ...input,
      ...(pendingCreate ? { pendingCreate } : {}),
      onTimeout: (pending) => {
        retry.pending = pending;
      },
    });
    if (!retry.pending) return result;
    pendingCreate = retry.pending;
    await pendingCreate.catch(() => undefined);
    if (input.isThreadActive() || disposingThreadIds.has(temporaryThreadId)) {
      return { disposed: false, reason: "preserved" };
    }
    disposingThreadIds.add(temporaryThreadId);
  }
}

/** A cleanup that ends without disposing the thread leaves no other trace. */
function reportUnfinishedDisposal(
  temporaryThreadId: ThreadId,
  disposal: TemporaryThreadDisposal,
): void {
  if (disposal.disposed || disposal.reason !== "delete-failed") return;
  // A reader still on the thread keeps its marker and leaving it disposes
  // again; only a thread with no marker left has nothing coming back for it.
  if (useTemporaryThreadStore.getState().temporaryThreadIds[temporaryThreadId] === true) return;
  console.warn("[temporary-thread] Temporary thread disposal did not complete", {
    threadId: temporaryThreadId,
    reason: disposal.reason,
  });
}
