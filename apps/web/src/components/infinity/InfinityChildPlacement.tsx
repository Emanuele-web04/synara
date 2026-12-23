import { isSidechatThread } from "@synara/shared/sidechatThread";
import { useEffect } from "react";

import { useInfinityStore } from "~/infinityStore";
import { useStore } from "~/store";
import { infinityParentThreadId } from "./useInfinityThreads";

/** Watches for new threads until the returned function stops it. */
export function startInfinityChildPlacement(): () => void {
  // The threads there when both stores were ready: never placed, whatever their parent.
  let seen: Set<string> | null = null;
  let previousIds: readonly string[] | undefined;
  const scan = () => {
    const state = useStore.getState();
    if (!state.threadsHydrated || !useInfinityStore.getState().hasHydrated) return;
    // The projection preserves this array across streaming and status updates. A
    // batch can remove and add different threads without changing its length.
    const ids = state.threadIds;
    if (!ids || ids === previousIds) return;
    previousIds = ids;
    if (seen === null) {
      seen = new Set(ids);
      return;
    }
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const summary = state.sidebarThreadSummaryById[id];
      const parentThreadId = summary ? infinityParentThreadId(summary) : null;
      if (!summary || !parentThreadId || isSidechatThread(summary)) continue;
      useInfinityStore.getState().addChildPane(summary.id, parentThreadId);
    }
  };
  scan();
  const stopThreads = useStore.subscribe(scan);
  const stopLayout = useInfinityStore.subscribe((state, previous) => {
    if (state.hasHydrated !== previous.hasHydrated) scan();
  });
  return () => {
    stopThreads();
    stopLayout();
  };
}

export function InfinityChildPlacement() {
  useEffect(() => startInfinityChildPlacement(), []);
  return null;
}
