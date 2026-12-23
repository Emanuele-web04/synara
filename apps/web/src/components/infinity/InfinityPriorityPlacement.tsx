import { useEffect } from "react";

import { useActivityPriorityThreads } from "~/hooks/useActivityPriorityThreads";
import { useInfinityStore } from "~/infinityStore";
import { useStore } from "~/store";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { useProjectAgentSummariesStore } from "../chat/project/useProjectAgentSummaries";

/** While Infinity is open, the sidebar's Priority chats get panes on the active desktop. */
export function InfinityPriorityPlacement() {
  const priorityThreads = useActivityPriorityThreads();
  // Until hubs and their folders are known, a hub's hidden chats still look like ordinary ones.
  const hubsKnown = useProjectAgentSummariesStore((state) => state.loaded);
  const foldersKnown = useWorkspacePathsStore((state) => state.homeDir !== null);
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const layoutHydrated = useInfinityStore((state) => state.hasHydrated);
  const ready = hubsKnown && foldersKnown && threadsHydrated && layoutHydrated;
  useEffect(() => {
    if (!ready) return;
    useInfinityStore.getState().addPriorityPanes(
      priorityThreads.map((thread) => ({
        id: thread.id,
        turnId: thread.latestTurn?.turnId ?? null,
      })),
    );
  }, [priorityThreads, ready]);
  return null;
}
