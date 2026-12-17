import {
  type ProjectAgentOverview,
  type ProjectAgentStreamEvent,
  type ProjectAgentSummary,
  type ProjectId,
} from "@synara/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { subscribeToWindowReturn } from "~/hooks/useRefreshOnWindowReturn";
import { startVisibleInterval } from "~/lib/visibleInterval";
import { readNativeApi } from "~/nativeApi";
import { projectAgentOverviewConfigured } from "./projectAgentOverview.logic";

type ProjectAgentSummariesState = {
  summariesByProjectId: ReadonlyMap<ProjectId, ProjectAgentSummary>;
  loaded: boolean;
  membersLoaded: boolean;
  setSummaries: (
    summaries: readonly ProjectAgentSummary[],
    requestBaseline?: ReadonlyMap<ProjectId, ProjectAgentSummary>,
  ) => void;
  applySummary: (summary: ProjectAgentSummary) => void;
  applyOverview: (overview: ProjectAgentOverview) => void;
  applyEvent: (event: ProjectAgentStreamEvent) => void;
};

function summaryFromOverview(
  overview: ProjectAgentOverview,
  previous?: ProjectAgentSummary,
): ProjectAgentSummary {
  return {
    projectId: overview.projectId,
    configured: projectAgentOverviewConfigured(overview),
    coordinatorName: overview.config?.coordinatorName ?? null,
    coordinatorThreadId: overview.config?.coordinatorThreadId ?? null,
    coordinatorIcon: overview.config?.coordinatorIcon ?? null,
    coordinatorColor: overview.config?.coordinatorColor ?? null,
    coordinatorStatus: overview.coordinatorStatus,
    revision: overview.config?.revision ?? 0,
    pausedAt: overview.config?.pausedAt ?? null,
    archivedAt: overview.config?.archivedAt ?? null,
    memberThreadIds: previous?.memberThreadIds,
    needsYouThreadIds: overview.workers
      ? overview.workers.filter((worker) => worker.needsYou).map((worker) => worker.threadId)
      : previous?.needsYouThreadIds,
    linkedProjectIds: overview.linkedProjectIds,
    hasGoal: overview.goal !== null || (overview.config?.goal?.trim().length ?? 0) > 0,
    instructionsConfigured: previous?.instructionsConfigured,
  };
}

export const useProjectAgentSummariesStore = create<ProjectAgentSummariesState>((set) => ({
  summariesByProjectId: new Map(),
  loaded: false,
  membersLoaded: false,
  setSummaries: (summaries, requestBaseline) =>
    set((current) => {
      const next = new Map(summaries.map((summary) => [summary.projectId, summary] as const));
      let membersLoaded = true;
      for (const [projectId, summary] of current.summariesByProjectId) {
        const incoming = next.get(projectId);
        const newerRevision = incoming !== undefined && summary.revision > incoming.revision;
        const baseline = requestBaseline?.get(projectId);
        const changedDuringRequest = requestBaseline !== undefined && baseline !== summary;
        const metadataChangedDuringRequest =
          changedDuringRequest &&
          (baseline === undefined ||
            (Object.keys({ ...baseline, ...summary }) as (keyof ProjectAgentSummary)[]).some(
              (key) => key !== "memberThreadIds" && baseline[key] !== summary[key],
            ));
        if (
          newerRevision ||
          (metadataChangedDuringRequest && (!incoming || incoming.revision <= summary.revision))
        ) {
          next.set(projectId, summary);
          if (!incoming) membersLoaded = false;
        }
        if (incoming) {
          const baselineMembers = new Set(requestBaseline?.get(projectId)?.memberThreadIds ?? []);
          const addedMembers = changedDuringRequest
            ? (summary.memberThreadIds ?? []).filter((id) => !baselineMembers.has(id))
            : [];
          next.set(projectId, {
            ...(next.get(projectId) ?? incoming),
            memberThreadIds: [...new Set([...(incoming.memberThreadIds ?? []), ...addedMembers])],
          });
        }
      }
      return { loaded: true, membersLoaded, summariesByProjectId: next };
    }),
  applySummary: (summary) =>
    set((current) => {
      const next = new Map(current.summariesByProjectId);
      next.set(summary.projectId, summary);
      return { summariesByProjectId: next, loaded: true };
    }),
  applyOverview: (overview) =>
    set((current) => {
      const next = new Map(current.summariesByProjectId);
      next.set(
        overview.projectId,
        summaryFromOverview(overview, current.summariesByProjectId.get(overview.projectId)),
      );
      return { summariesByProjectId: next, loaded: true };
    }),
  // Keep effects out of `set` updaters: scheduling inside one fires on every re-evaluation and can loop the refresh.
  applyEvent: (event) => {
    if (event.type === "snapshot") {
      set((current) => {
        const next = new Map(current.summariesByProjectId);
        next.set(
          event.overview.projectId,
          summaryFromOverview(
            event.overview,
            current.summariesByProjectId.get(event.overview.projectId),
          ),
        );
        return { summariesByProjectId: next };
      });
      return;
    }
    if (event.type === "config-upserted") {
      set((current) => {
        const previous = current.summariesByProjectId.get(event.config.projectId);
        const next = new Map(current.summariesByProjectId);
        next.set(event.config.projectId, {
          projectId: event.config.projectId,
          configured: projectAgentOverviewConfigured({ config: event.config }),
          coordinatorName: event.config.coordinatorName,
          coordinatorThreadId: event.config.coordinatorThreadId,
          coordinatorIcon: event.config.coordinatorIcon ?? null,
          coordinatorColor: event.config.coordinatorColor ?? null,
          coordinatorStatus:
            event.config.pausedAt != null
              ? "paused"
              : previous?.coordinatorStatus &&
                  previous.coordinatorStatus !== "unconfigured" &&
                  previous.pausedAt == null
                ? previous.coordinatorStatus
                : "idle",
          revision: event.config.revision,
          pausedAt: event.config.pausedAt ?? null,
          archivedAt: event.config.archivedAt ?? null,
          memberThreadIds: previous?.memberThreadIds,
          needsYouThreadIds: previous?.needsYouThreadIds,
          linkedProjectIds: previous?.linkedProjectIds,
          hasGoal: (event.config.goal?.trim().length ?? 0) > 0 || previous?.hasGoal === true,
          instructionsConfigured: previous?.instructionsConfigured,
        });
        return { summariesByProjectId: next, loaded: true };
      });
      return;
    }
    if (event.type === "goal-upserted") {
      set((current) => {
        const previous = current.summariesByProjectId.get(event.goal.projectId);
        if (!previous?.configured) return current;
        const next = new Map(current.summariesByProjectId);
        next.set(event.goal.projectId, {
          ...previous,
          pausedAt: previous.pausedAt ?? null,
          archivedAt: previous.archivedAt ?? null,
          coordinatorStatus:
            previous.pausedAt != null || event.goal.status === "paused"
              ? "paused"
              : event.goal.status === "active"
                ? previous.coordinatorStatus === "running"
                  ? "running"
                  : "idle"
                : event.goal.status === "stopped"
                  ? "stopped"
                  : previous.coordinatorStatus,
          hasGoal: event.goal.status === "active" || event.goal.status === "paused",
        });
        return { summariesByProjectId: next };
      });
      scheduleProjectAgentSummariesRefresh();
      return;
    }
    if (event.type === "document-head-updated") {
      if (event.head.logicalPath === "instructions.md") {
        scheduleProjectAgentSummariesRefresh();
      }
      return;
    }
    if (event.type === "thread-index-upserted") {
      set((current) => {
        const previous = current.summariesByProjectId.get(event.projectId);
        if (!previous) return current;
        const memberThreadIds = new Set(previous.memberThreadIds ?? []);
        const known = memberThreadIds.size;
        for (const row of event.threads) {
          if (!row.excluded && !row.archived) memberThreadIds.add(row.threadId);
        }
        if (memberThreadIds.size === known) return current;
        const next = new Map(current.summariesByProjectId);
        next.set(event.projectId, { ...previous, memberThreadIds: [...memberThreadIds] });
        return { summariesByProjectId: next };
      });
      scheduleProjectAgentSummariesRefresh();
      return;
    }
    if (event.type === "task-upserted" || event.type === "work-item-upserted") {
      scheduleProjectAgentSummariesRefresh();
    }
  },
}));

let summariesLoadPromise: Promise<void> | null = null;
let summariesRefreshConsumers = 0;
let stopSummariesRefresh: (() => void) | null = null;
const SUMMARIES_POLL_INTERVAL_MS = 30_000;

function retainSummariesRefresh(): () => void {
  summariesRefreshConsumers += 1;
  if (summariesRefreshConsumers === 1) {
    const stopInterval = startVisibleInterval(() => {
      const { loaded, summariesByProjectId } = useProjectAgentSummariesStore.getState();
      if (!loaded || summariesByProjectId.size > 0) {
        void loadProjectAgentSummaries();
      }
    }, SUMMARIES_POLL_INTERVAL_MS);
    const stopWindowReturn = subscribeToWindowReturn(loadProjectAgentSummaries);
    stopSummariesRefresh = () => {
      stopInterval();
      stopWindowReturn();
    };
  }
  return () => {
    summariesRefreshConsumers -= 1;
    if (summariesRefreshConsumers === 0) {
      stopSummariesRefresh?.();
      stopSummariesRefresh = null;
    }
  };
}

export function coordinatorThreadIdSet(
  summaries: Iterable<ProjectAgentSummary>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const summary of summaries) {
    if (summary.configured && summary.coordinatorThreadId) {
      ids.add(summary.coordinatorThreadId);
    }
  }
  return ids;
}

const coordinatorThreadIdSetCache = new WeakMap<
  ReadonlyMap<ProjectId, ProjectAgentSummary>,
  ReadonlySet<string>
>();

function cachedCoordinatorThreadIdSet(
  summariesByProjectId: ReadonlyMap<ProjectId, ProjectAgentSummary>,
): ReadonlySet<string> {
  const cached = coordinatorThreadIdSetCache.get(summariesByProjectId);
  if (cached) return cached;
  const next = coordinatorThreadIdSet(summariesByProjectId.values());
  coordinatorThreadIdSetCache.set(summariesByProjectId, next);
  return next;
}

export function useCoordinatorThreadIds(): ReadonlySet<string> {
  return cachedCoordinatorThreadIdSet(
    useProjectAgentSummariesStore((state) => state.summariesByProjectId),
  );
}

const SUMMARIES_REFRESH_DEBOUNCE_MS = 400;
let summariesRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleProjectAgentSummariesRefresh() {
  if (summariesRefreshTimer !== null) return;
  summariesRefreshTimer = setTimeout(() => {
    summariesRefreshTimer = null;
    void loadProjectAgentSummaries();
  }, SUMMARIES_REFRESH_DEBOUNCE_MS);
}

export async function loadProjectAgentSummaries(): Promise<void> {
  if (summariesLoadPromise) return summariesLoadPromise;
  summariesLoadPromise = (async () => {
    const api = readNativeApi();
    if (!api?.projectAgent?.listSummaries) {
      useProjectAgentSummariesStore.getState().setSummaries([]);
      return;
    }
    try {
      const requestBaseline = useProjectAgentSummariesStore.getState().summariesByProjectId;
      const result = await api.projectAgent.listSummaries({});
      if (api.projectAgent.listSummaries === readNativeApi()?.projectAgent?.listSummaries)
        useProjectAgentSummariesStore.getState().setSummaries(result.summaries, requestBaseline);
    } catch {}
  })().finally(() => {
    summariesLoadPromise = null;
  });
  return summariesLoadPromise;
}

export function useProjectAgentSummaries() {
  const summariesByProjectId = useProjectAgentSummariesStore((state) => state.summariesByProjectId);
  const loaded = useProjectAgentSummariesStore((state) => state.loaded);
  const membersLoaded = useProjectAgentSummariesStore((state) => state.membersLoaded);
  const applyOverview = useProjectAgentSummariesStore((state) => state.applyOverview);
  const applyEvent = useProjectAgentSummariesStore((state) => state.applyEvent);

  useEffect(() => {
    const releaseRefresh = retainSummariesRefresh();
    void loadProjectAgentSummaries();
    const api = readNativeApi();
    if (!api?.projectAgent) return releaseRefresh;
    const unsubscribe = api.projectAgent.onEvent((event) => {
      applyEvent(event);
    });
    const unsubscribeAutomation =
      api.automation?.onEvent((event) => {
        if (
          event.type === "snapshot" ||
          event.type === "definition-upserted" ||
          event.type === "run-upserted"
        ) {
          scheduleProjectAgentSummariesRefresh();
        }
      }) ?? (() => {});
    return () => {
      releaseRefresh();
      unsubscribe();
      unsubscribeAutomation();
    };
  }, [applyEvent]);

  return {
    summariesByProjectId,
    loaded,
    membersLoaded,
    applyOverview,
    refresh: loadProjectAgentSummaries,
    summaryFor: (projectId: ProjectId | null | undefined) =>
      projectId ? (summariesByProjectId.get(projectId) ?? null) : null,
    coordinatorThreadIds: cachedCoordinatorThreadIdSet(summariesByProjectId),
  };
}
