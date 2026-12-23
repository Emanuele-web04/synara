import type { ThreadId } from "@synara/contracts";
import { useCallback, useSyncExternalStore } from "react";

import { resolveThreadStatusPill, type ThreadStatusPill } from "../components/Sidebar.logic";
import {
  getActiveComposerSendThreadIds,
  subscribeComposerSends,
} from "../lib/composerSendOwnership";
import type { SidebarThreadSummary } from "../types";

/** The sidebar's status for a thread, minus what the user dismissed there. */
export function useThreadStatusResolver(
  dismissedStatusKeyByThreadId: Readonly<Record<ThreadId, string>>,
): (thread: SidebarThreadSummary) => ThreadStatusPill | null {
  const activeComposerSendThreadIds = useSyncExternalStore(
    subscribeComposerSends,
    getActiveComposerSendThreadIds,
    getActiveComposerSendThreadIds,
  );
  return useCallback(
    (thread) => {
      const dismissedStatusKey = dismissedStatusKeyByThreadId[thread.id];
      return resolveThreadStatusPill({
        thread: dismissedStatusKey === undefined ? thread : { ...thread, dismissedStatusKey },
        hasPendingApprovals: thread.hasPendingApprovals,
        hasPendingUserInput: thread.hasPendingUserInput,
        isPreparingWorktree:
          activeComposerSendThreadIds.has(thread.id) &&
          thread.envMode === "worktree" &&
          thread.latestTurn === null &&
          thread.session === null,
      });
    },
    [activeComposerSendThreadIds, dismissedStatusKeyByThreadId],
  );
}
