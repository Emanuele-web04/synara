import type { ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useAppSettings } from "../appSettings";
import { derivePinnedThreadIdsForSidebar } from "../components/Sidebar.logic";
import {
  buildActivityViewModel,
  collectActivityPriorityCandidates,
  resolveActivityPriority,
  resolveActivityRows,
} from "../components/SidebarActivityView.logic";
import { useThreadIdsWithPendingDraft } from "../composerDraftStore";
import { usePinnedThreadsStore } from "../pinnedThreadsStore";
import type { SidebarThreadSummary } from "../types";
import { useActivityThreads } from "./useActivityThreads";
import { useDismissedThreadStatusKeys } from "./useDismissedThreadStatusKeys";
import { useThreadStatusResolver } from "./useThreadStatusResolver";

const NO_PENDING_PINS: ReadonlyMap<ThreadId, boolean> = new Map();

/** The chats a freshly opened sidebar lists under Priority, in its order, across all projects. */
export function useActivityPriorityThreads(): readonly SidebarThreadSummary[] {
  const { settings } = useAppSettings();
  const { activityNonGroupThreads: threads } = useActivityThreads({
    hideAutomationRunThreads: !settings.showAutomationRunThreads,
  });
  const nestChildThreads = settings.nestAgentCreatedThreads;
  const resolveStatus = useThreadStatusResolver(useDismissedThreadStatusKeys());
  const draftThreadIdSet = useThreadIdsWithPendingDraft();
  const locallyPinnedThreadIds = usePinnedThreadsStore((store) => store.pinnedThreadIds);
  return useMemo(() => {
    const pinnedThreadIdSet = new Set(
      derivePinnedThreadIdsForSidebar({
        threads,
        persistedPinnedThreadIds: locallyPinnedThreadIds,
        optimisticPinnedStateByThreadId: NO_PENDING_PINS,
      }),
    );
    const rows = resolveActivityRows({
      threads,
      pinnedThreadIdSet,
      nestChildThreads,
      resolveStatus,
    });
    const model = buildActivityViewModel({
      threads: rows.threads,
      pinnedThreadIdSet,
      draftThreadIdSet,
      preparingThreadIdSet: rows.preparingThreadIdSet,
      settledOverrideByThreadId: rows.settledOverrideByThreadId,
    });
    return resolveActivityPriority({
      candidates: collectActivityPriorityCandidates(model, rows.settledOverrideByThreadId),
      resolveTier: rows.resolveRowTier,
      previous: null,
      nowMs: 0,
    }).threads;
  }, [draftThreadIdSet, locallyPinnedThreadIds, nestChildThreads, resolveStatus, threads]);
}
