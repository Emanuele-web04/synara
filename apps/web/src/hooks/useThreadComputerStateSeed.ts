import type { ThreadId } from "@synara/contracts";
import { useEffect } from "react";

import { ensureNativeApi } from "~/nativeApi";
import { addWsTransportStateListener } from "~/wsTransportEvents";
import { useComputerStateStore } from "../computerStateStore";

// Push events never carry a full snapshot, so surfaces seed the store with getThreadState on mount and on transport reopen.
export function useThreadComputerStateSeed(threadId: ThreadId): void {
  const upsertThreadState = useComputerStateStore((store) => store.upsertThreadState);

  useEffect(() => {
    // Desktop-bridge NativeApi implementations update out of band and may
    // predate the computer namespace.
    if (!ensureNativeApi().computer) {
      return;
    }
    let cancelled = false;
    const seed = () => {
      void ensureNativeApi()
        .computer.getThreadState({ threadId })
        .then((state) => {
          if (!cancelled) upsertThreadState(state);
        })
        .catch(() => {});
    };
    seed();
    const unsubscribe = addWsTransportStateListener((state) => {
      if (state === "open") seed();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [threadId, upsertThreadState]);
}
