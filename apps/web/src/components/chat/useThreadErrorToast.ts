import type { ThreadId } from "@synara/contracts";
import { isProviderDeliveryBlockDetail } from "@synara/shared/providerDeliveryBlock";
import { useEffect, useRef, type RefObject } from "react";

import { useStore } from "../../store";
import type { ThreadShell } from "../../types";
import { toastManager } from "../ui/toast";

type ThreadErrorToastOptions = Parameters<typeof toastManager.add>[0];

export function threadErrorToastId(threadId: ThreadId): string {
  return `thread-error:${threadId}`;
}

const visibleThreadCounts = new Map<ThreadId, number>();

function isThreadVisible(threadId: ThreadId): boolean {
  return (visibleThreadCounts.get(threadId) ?? 0) > 0;
}

export function buildThreadErrorToastOptions(input: {
  error: string;
  onClose: () => void;
  onUnblock: () => void;
  threadId: ThreadId;
  unblocking: boolean;
}): ThreadErrorToastOptions {
  const canUnblock = isProviderDeliveryBlockDetail(input.error);
  return {
    id: threadErrorToastId(input.threadId),
    type: "error",
    title: input.error,
    timeout: 0,
    priority: "high",
    onClose: input.onClose,
    data: { copyText: input.error, threadId: input.threadId },
    ...(canUnblock
      ? {
          actionProps: {
            children: input.unblocking ? "Unblocking…" : "Unblock thread",
            disabled: input.unblocking,
            onClick: input.onUnblock,
          },
        }
      : {}),
  };
}

type ThreadErrorToastAction = "none" | "refresh" | "toast";

export function decideThreadErrorToastAction(input: {
  readonly previous: string | null | undefined;
  readonly error: string;
  readonly liveToastOpen: boolean;
  readonly threadVisible: boolean;
}): ThreadErrorToastAction {
  if (input.threadVisible) {
    return "none";
  }
  if (input.previous !== undefined && input.previous !== input.error) {
    return "toast";
  }
  return input.liveToastOpen ? "refresh" : "none";
}

export function collectThreadErrorMap(
  shells: Readonly<Record<ThreadId, ThreadShell>> | undefined,
): Map<ThreadId, string | null> {
  const errors = new Map<ThreadId, string | null>();
  if (!shells) return errors;
  for (const [threadId, shell] of Object.entries(shells)) {
    errors.set(threadId as ThreadId, shell.error ?? null);
  }
  return errors;
}

/** Closing the toast on our own behalf must not report a user dismissal, which would clear thread state we still need. */
function closeSilently(threadId: ThreadId, silentRef: RefObject<boolean>): void {
  silentRef.current = true;
  toastManager.close(threadErrorToastId(threadId));
  silentRef.current = false;
}

export function useThreadErrorToast(input: {
  threadId: ThreadId | null;
  onDismiss: (threadId: ThreadId) => void;
  onUnblock: (threadId: ThreadId) => void;
  unblockingThreadId: ThreadId | null;
}): void {
  const { onDismiss, onUnblock, threadId, unblockingThreadId } = input;
  const callbacksRef = useRef({ onDismiss, onUnblock });
  const closingSilentlyRef = useRef(false);
  const unblockingThreadIdRef = useRef(unblockingThreadId);
  const lastErrorByThreadRef = useRef(new Map<ThreadId, string | null>());
  const liveToastThreadRef = useRef(new Set<ThreadId>());

  useEffect(() => {
    callbacksRef.current = { onDismiss, onUnblock };
  }, [onDismiss, onUnblock]);

  useEffect(() => {
    unblockingThreadIdRef.current = unblockingThreadId;
  }, [unblockingThreadId]);

  useEffect(() => {
    if (!threadId) return;
    visibleThreadCounts.set(threadId, (visibleThreadCounts.get(threadId) ?? 0) + 1);
    liveToastThreadRef.current.delete(threadId);
    closeSilently(threadId, closingSilentlyRef);
    return () => {
      const count = (visibleThreadCounts.get(threadId) ?? 1) - 1;
      if (count <= 0) {
        visibleThreadCounts.delete(threadId);
      } else {
        visibleThreadCounts.set(threadId, count);
      }
    };
  }, [threadId]);

  useEffect(() => {
    const reconcile = (errors: Map<ThreadId, string | null>): void => {
      const previousByThread = lastErrorByThreadRef.current;
      for (const [observedThreadId, error] of errors) {
        if (!error) {
          liveToastThreadRef.current.delete(observedThreadId);
          closeSilently(observedThreadId, closingSilentlyRef);
          continue;
        }
        const action = decideThreadErrorToastAction({
          previous: previousByThread.get(observedThreadId),
          error,
          liveToastOpen: liveToastThreadRef.current.has(observedThreadId),
          threadVisible: isThreadVisible(observedThreadId),
        });
        if (action === "toast") {
          liveToastThreadRef.current.add(observedThreadId);
        }
        if (action === "none") {
          continue;
        }
        toastManager.add(
          buildThreadErrorToastOptions({
            error,
            threadId: observedThreadId,
            unblocking: unblockingThreadIdRef.current === observedThreadId,
            onClose: () => {
              if (closingSilentlyRef.current) return;
              liveToastThreadRef.current.delete(observedThreadId);
              callbacksRef.current.onDismiss(observedThreadId);
            },
            onUnblock: () => {
              callbacksRef.current.onUnblock(observedThreadId);
            },
          }),
        );
      }
      for (const removedThreadId of previousByThread.keys()) {
        if (!errors.has(removedThreadId)) {
          liveToastThreadRef.current.delete(removedThreadId);
          closeSilently(removedThreadId, closingSilentlyRef);
        }
      }
      lastErrorByThreadRef.current = errors;
    };

    reconcile(collectThreadErrorMap(useStore.getState().threadShellById));
    return useStore.subscribe((state, previousState) => {
      if (state.threadShellById === previousState.threadShellById) return;
      reconcile(collectThreadErrorMap(state.threadShellById));
    });
  }, []);
}
