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
    // A retry carries the create its first attempt already waited on: the
    // in-flight record is gone once that promise settles, so re-reading it
    // would answer "no create" for a create that did land.
    readonly pendingCreate?: PendingThreadCreate;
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
    const confirmPendingCreate = () =>
      (input.pendingCreate ?? readPendingThreadCreate(temporaryThreadId))?.then(
        (result) => result === "created" || result === "exists",
        () => false,
      );
    const pendingCreate = confirmPendingCreate();
    const firstDecision = pendingCreate
      ? await settleWithin<boolean | "timeout">(
          pendingCreate.then(
            (ok) => ok === true,
            () => false,
          ),
          "timeout",
        )
      : false;
    if (firstDecision === "timeout") return { disposed: false, reason: "pending-create-timeout" };
    let creationConfirmed = firstDecision === true;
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
      const lateCreate = confirmPendingCreate();
      if (lateCreate) {
        const lateDecision = await settleWithin<boolean | "timeout">(
          lateCreate.then(
            (ok) => ok === true,
            () => false,
          ),
          "timeout",
        );
        if (lateDecision === "timeout") {
          return { disposed: false, reason: "pending-create-timeout" };
        }
        creationConfirmed = lateDecision || creationConfirmed;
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

/**
 * Someone has to act on the disposal result: a create that missed the deadline
 * is retried the moment it settles, because that settlement is the only event
 * that can answer what the deadline left open.
 */
export async function disposeTemporaryThreadWithRetry(
  input: TemporaryThreadDisposalInput,
): Promise<TemporaryThreadDisposal> {
  const pendingCreate = readPendingThreadCreate(input.temporaryThreadId);
  const firstAttempt = await disposeTemporaryThread({
    ...input,
    ...(pendingCreate ? { pendingCreate } : {}),
  });
  if (firstAttempt.disposed || firstAttempt.reason !== "pending-create-timeout") {
    return firstAttempt;
  }
  // The create the deadline cut off is not always the one read above: a send
  // can start promotion while the terminal is closing, after that read. Without
  // this second read the timeout has no consumer and the create that finally
  // lands is never acted on.
  const timedOutCreate = pendingCreate ?? readPendingThreadCreate(input.temporaryThreadId);
  if (timedOutCreate === undefined) return firstAttempt;
  await timedOutCreate.then(
    () => undefined,
    () => undefined,
  );
  input.disposingThreadIds.add(input.temporaryThreadId);
  return disposeTemporaryThread({ ...input, pendingCreate: timedOutCreate });
}

/** A cleanup that ends without disposing the thread leaves no other trace. */
function reportUnfinishedDisposal(
  temporaryThreadId: ThreadId,
  disposal: TemporaryThreadDisposal,
): void {
  // A timed-out create is consumed by disposeTemporaryThreadWithRetry, and a
  // preserved thread is a decision, not a failure: only a failed delete can
  // leave a thread that nothing will dispose again.
  if (disposal.disposed || disposal.reason !== "delete-failed") return;
  // A reader still on the thread keeps its marker and leaving it disposes
  // again; only a thread with no marker left has nothing coming back for it.
  if (useTemporaryThreadStore.getState().temporaryThreadIds[temporaryThreadId] === true) return;
  console.warn("[temporary-thread] Temporary thread disposal did not complete", {
    threadId: temporaryThreadId,
    reason: disposal.reason,
  });
}
