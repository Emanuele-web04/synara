import type { ProjectId, ThreadId } from "@synara/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { useComposerDraftStore } from "../composerDraftStore";
import { stripDiffSearchParams } from "../diffRouteSearch";
import {
  getActiveComposerSendThreadIds,
  subscribeComposerSends,
} from "../lib/composerSendOwnership";
import {
  buildOpenThreadTabs,
  canKeepOpenThreadTab,
  type OpenThreadTab,
  type OpenThreadTabSource,
} from "../openThreadTabs.logic";
import { useOpenThreadTabsStore } from "../openThreadTabsStore";
import { useStore } from "../store";
import { selectThreadActivities } from "../threadDerivation";
import { selectThreadTerminalState, useTerminalStateStore } from "../terminalStateStore";
import { useThreadDetailPrewarm } from "../threadDetailPrewarm";

export function useOpenThreadTabs(input: {
  activeThreadId: ThreadId | null;
  projectId?: ProjectId | null | undefined;
}): OpenThreadTab[] {
  const { activeThreadId } = input;
  const threadIds = useOpenThreadTabsStore((state) => state.threadIds);
  const pruneThreadTabs = useOpenThreadTabsStore((state) => state.pruneThreadTabs);
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const activeComposerSendThreadIds = useSyncExternalStore(
    subscribeComposerSends,
    getActiveComposerSendThreadIds,
    getActiveComposerSendThreadIds,
  );
  const summaries = useStore(
    useShallow((state) => threadIds.map((threadId) => state.sidebarThreadSummaryById[threadId])),
  );
  // Activity arrays are cached per thread, so this changes only when a parent logs one, not on every streamed token.
  const parentActivities = useStore(
    useShallow((state) =>
      threadIds.map((threadId) => {
        const parentThreadId = state.sidebarThreadSummaryById[threadId]?.parentThreadId;
        return parentThreadId ? selectThreadActivities(state, parentThreadId) : undefined;
      }),
    ),
  );
  const terminalEntryPoints = useTerminalStateStore(
    useShallow((state) =>
      threadIds.map(
        (threadId) =>
          selectThreadTerminalState(state.terminalStateByThreadId, threadId).entryPoint ===
          "terminal",
      ),
    ),
  );
  // Prune once per mount after hydration: pruning on every thread change would drop tabs of threads that vanish transiently (a draft promoting).
  const didPruneRef = useRef(false);
  useEffect(() => {
    if (!threadsHydrated || didPruneRef.current) return;
    didPruneRef.current = true;
    const { draftThreadsByThreadId } = useComposerDraftStore.getState();
    const { sidebarThreadSummaryById } = useStore.getState();
    pruneThreadTabs(
      (threadId) =>
        threadId === activeThreadId ||
        canKeepOpenThreadTab(
          sidebarThreadSummaryById[threadId],
          draftThreadsByThreadId[threadId] !== undefined,
        ),
    );
  }, [activeThreadId, pruneThreadTabs, threadsHydrated]);

  const sources = threadIds.map((threadId, index): OpenThreadTabSource => {
    const summary = summaries[index];
    const activities = parentActivities[index];
    return {
      threadId,
      summary,
      parentThread:
        summary?.parentThreadId && activities
          ? { id: summary.parentThreadId, activities }
          : undefined,
      terminalEntryPoint: terminalEntryPoints[index] ?? false,
      isPreparingWorktree:
        activeComposerSendThreadIds.has(threadId) &&
        summary?.envMode === "worktree" &&
        summary.latestTurn === null &&
        summary.session === null,
    };
  });

  return buildOpenThreadTabs({ sources, activeThreadId, projectId: input.projectId });
}

export function useRecordOpenThreadTab(threadId: ThreadId | null): void {
  const openThreadTab = useOpenThreadTabsStore((state) => state.openThreadTab);
  useLayoutEffect(() => {
    if (threadId) {
      openThreadTab(threadId);
    }
  }, [openThreadTab, threadId]);
}

export function useActivateThreadTab(): (threadId: ThreadId) => Promise<void> {
  const navigate = useNavigate();
  const { prewarmThreadDetailForActivation } = useThreadDetailPrewarm();
  const openChatThreadPage = useTerminalStateStore((state) => state.openChatThreadPage);
  const openTerminalThreadPage = useTerminalStateStore((state) => state.openTerminalThreadPage);

  return (threadId) => {
    prewarmThreadDetailForActivation(threadId);
    const { entryPoint } = selectThreadTerminalState(
      useTerminalStateStore.getState().terminalStateByThreadId,
      threadId,
    );
    if (entryPoint === "terminal") {
      openTerminalThreadPage(threadId);
    } else {
      openChatThreadPage(threadId);
    }
    return navigate({
      to: "/$threadId",
      params: { threadId },
      search: (previous) => ({ ...stripDiffSearchParams(previous), splitViewId: undefined }),
    });
  };
}

/** Reads the thread the route shows now, for code after a navigation settles; render-time props still hold the old thread. */
export function useReadRouteThreadId(): () => ThreadId | null {
  const router = useRouter();
  return () => {
    for (const match of router.state.matches) {
      const threadId = (match.params as { threadId?: unknown }).threadId;
      if (typeof threadId === "string") {
        return threadId as ThreadId;
      }
    }
    return null;
  };
}
