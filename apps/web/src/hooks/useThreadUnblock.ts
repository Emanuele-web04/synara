// FILE: useThreadUnblock.ts
// Purpose: Drives the "Unblock thread" recovery action for provider-delivery quarantines.
// Layer: Web chat recovery hook
// Exports: useThreadUnblock

import type { ThreadId } from "@synara/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { toastManager } from "../components/ui/toast";
import {
  describeThreadUnblockResult,
  resolveThreadUnblockTarget,
  unblockThreadFromClient,
} from "../lib/threadUnblock";
import { readNativeApi } from "../nativeApi";
import { useTranslation } from "~/i18n";

async function unblockThreadWithNativeApi(threadId: ThreadId, notConnectedMessage: string) {
  const api = readNativeApi();
  if (!api) throw new Error(notConnectedMessage);
  return unblockThreadFromClient(api.orchestration, threadId);
}

/**
 * Reconciles the blocking deliveries of `threadId` and reports the outcome.
 * `onUnblocked` clears the thread-level error the quarantine left behind: the
 * server only republishes a session update when a skipped command is replayed,
 * so the banner would otherwise linger after a no-op recovery.
 */
export function useThreadUnblock(input: {
  readonly threadId: ThreadId | null;
  readonly onUnblocked: (threadId: ThreadId) => void;
}): {
  readonly unblockThread: (targetThreadId?: ThreadId) => void;
  readonly unblocking: boolean;
  readonly unblockingThreadId: ThreadId | null;
} {
  const { t } = useTranslation();

  const { threadId, onUnblocked } = input;
  const [unblockingThreadId, setUnblockingThreadId] = useState<ThreadId | null>(null);
  const inFlightThreadIdRef = useRef<ThreadId | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const unblockThread = useCallback(
    (targetThreadId?: ThreadId) => {
      const resolvedThreadId = resolveThreadUnblockTarget(targetThreadId, threadId);
      if (!resolvedThreadId || inFlightThreadIdRef.current !== null) return;
      inFlightThreadIdRef.current = resolvedThreadId;
      setUnblockingThreadId(resolvedThreadId);
      // `.finally` instead of try/finally, and the throwing call at module scope:
      // React Compiler skips hooks that use either inside a try.
      void (async () => {
        try {
          const result = await unblockThreadWithNativeApi(
            resolvedThreadId,
            t("common:notConnectedToTheSynaraServer"),
          );
          onUnblocked(resolvedThreadId);
          toastManager.add(describeThreadUnblockResult(result));
        } catch (error) {
          toastManager.add({
            type: "error",
            title: t("common:couldNotUnblockThread"),
            description:
              error instanceof Error
                ? error.message
                : t("common:anUnexpectedErrorOccurredWhileClearingTheProviderFailure"),
          });
        }
      })().finally(() => {
        inFlightThreadIdRef.current = null;
        if (mountedRef.current) setUnblockingThreadId(null);
      });
    },
    [onUnblocked, threadId, t],
  );

  return {
    unblockThread,
    unblocking: threadId !== null && unblockingThreadId === threadId,
    unblockingThreadId,
  };
}
