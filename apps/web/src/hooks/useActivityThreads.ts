// FILE: useActivityThreads.ts
// Purpose: The thread lists the sidebar's Activity view, its unread bell, and the Inbox
//          read, so every surface agrees on which threads count. A mate's task threads in an
//          ordinary project are listed in Activity once, but their mate notifies for them, so
//          the bell, the Inbox and Home's restore target leave them out.
// Layer: Web hook over the normalized store
// Exports: useActivityThreads

import { useSpacesEnabled } from "./useSpacesEnabled";
import { useSpaceFilter } from "../spacesUiStore";
import { useMemo } from "react";

import type { ProjectAgentSummary, ProjectId } from "@synara/contracts";

import {
  useCoordinatorThreadIds,
  useProjectAgentSummariesStore,
} from "../components/chat/project/useProjectAgentSummaries";
import {
  filterSidebarThreadsBySpace,
  excludeHiddenProjectAgentCoordinatorThreads,
  partitionSidebarThreadsByProjectIds,
} from "../components/Sidebar.logic";
import { collectGroupProjectIds } from "../lib/groupProjects";
import { type MateProjectIds, useMateProjectIds } from "../mates/mateHubs";
import { useStore, type AppState } from "../store";
import { createSidebarThreadSummariesSelector, isSidebarThreadVisible } from "../storeSelectors";
import type { SidebarThreadSummary } from "../types";
import { useWorkspacePathsStore } from "../workspacePathsStore";

interface ActivityThreads {
  readonly sidebarThreads: readonly SidebarThreadSummary[];
  /** Every thread except hidden Group coordinators. */
  readonly displaySidebarThreads: readonly SidebarThreadSummary[];
  readonly groupProjectIdSet: ReturnType<typeof collectGroupProjectIds>;
  readonly groupThreads: readonly SidebarThreadSummary[];
  /** The unread bell, the Inbox and Home read this list, so a badge can never point at a row
   *  the lists are hiding. Mates' task threads are left out: their mate notifies for them. */
  readonly visibleNonGroupThreads: readonly SidebarThreadSummary[];
  /** Activity's rows: also mates' task threads in ordinary projects, and snoozed rows for
   *  its separate section. */
  readonly activityNonGroupThreads: readonly SidebarThreadSummary[];
}

type ActivityThreadInputs = readonly [
  sidebarThreads: readonly SidebarThreadSummary[],
  coordinatorThreadIds: ReadonlySet<string>,
  summariesByProjectId: ReadonlyMap<ProjectId, ProjectAgentSummary>,
  projects: AppState["projects"],
  homeDir: string | null,
  chatWorkspaceRoot: string | null,
  studioWorkspaceRoot: string | null,
  groupsWorkspaceRoot: string | null,
  hideAutomationRunThreads: boolean,
  spaceId: ReturnType<typeof useSpaceFilter>,
  mateProjectIds: MateProjectIds,
];

// Shared by every caller, so the sidebar and the Inbox (mounted together) read one set of
// lists: the selector returns the same array for both, and the derivation below runs once
// per change instead of once per caller.
const selectSidebarThreads = createSidebarThreadSummariesSelector();
let lastDerived: {
  readonly inputs: ActivityThreadInputs;
  readonly result: ActivityThreads;
} | null = null;

function deriveActivityThreads(inputs: ActivityThreadInputs): ActivityThreads {
  if (lastDerived && inputs.every((input, index) => input === lastDerived?.inputs[index])) {
    return lastDerived.result;
  }
  const [
    sidebarThreads,
    coordinatorThreadIds,
    summariesByProjectId,
    projects,
    homeDir,
    chatWorkspaceRoot,
    studioWorkspaceRoot,
    groupsWorkspaceRoot,
    hideAutomationRunThreads,
    spaceId,
    mateProjectIds,
  ] = inputs;
  const displaySidebarThreads = excludeHiddenProjectAgentCoordinatorThreads(
    sidebarThreads,
    coordinatorThreadIds,
  );
  const groupProjectIdSet = collectGroupProjectIds(projects, {
    homeDir,
    chatWorkspaceRoot,
    studioWorkspaceRoot,
    groupsWorkspaceRoot,
  });
  const { nonGroupThreads, groupThreads, mateTaskThreadIds } = partitionSidebarThreadsByProjectIds(
    displaySidebarThreads,
    groupProjectIdSet,
    summariesByProjectId,
    mateProjectIds,
  );
  const activity =
    spaceId === undefined
      ? nonGroupThreads
      : filterSidebarThreadsBySpace({
          threads: nonGroupThreads,
          projectById: new Map(projects.map((project) => [project.id, project])),
          spaceId,
          paths: { homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot },
        });
  const result: ActivityThreads = {
    sidebarThreads,
    displaySidebarThreads,
    groupProjectIdSet,
    groupThreads,
    visibleNonGroupThreads: activity.filter(
      (thread) =>
        !mateTaskThreadIds.has(thread.id) &&
        isSidebarThreadVisible(thread, { hideAutomationRunThreads }),
    ),
    activityNonGroupThreads: activity.filter((thread) =>
      isSidebarThreadVisible(thread, { hideAutomationRunThreads, includeSnoozed: true }),
    ),
  };
  lastDerived = { inputs, result };
  return result;
}

/** Callers pass the automation-run visibility setting they already read. */
export function useActivityThreads({
  hideAutomationRunThreads,
}: {
  readonly hideAutomationRunThreads: boolean;
}): ActivityThreads {
  const spaceId = useSpaceFilter(useSpacesEnabled());
  const projects = useStore((store) => store.projects);
  const homeDir = useWorkspacePathsStore((store) => store.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((store) => store.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((store) => store.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((store) => store.groupsWorkspaceRoot);
  const sidebarThreads = useStore(selectSidebarThreads);
  const coordinatorThreadIds = useCoordinatorThreadIds();
  const summariesByProjectId = useProjectAgentSummariesStore((state) => state.summariesByProjectId);
  const mateProjectIds = useMateProjectIds();
  return useMemo(
    () =>
      deriveActivityThreads([
        sidebarThreads,
        coordinatorThreadIds,
        summariesByProjectId,
        projects,
        homeDir,
        chatWorkspaceRoot,
        studioWorkspaceRoot,
        groupsWorkspaceRoot,
        hideAutomationRunThreads,
        spaceId,
        mateProjectIds,
      ]),
    [
      spaceId,
      chatWorkspaceRoot,
      coordinatorThreadIds,
      groupsWorkspaceRoot,
      hideAutomationRunThreads,
      homeDir,
      mateProjectIds,
      projects,
      sidebarThreads,
      summariesByProjectId,
      studioWorkspaceRoot,
    ],
  );
}
