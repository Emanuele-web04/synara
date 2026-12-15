import { useMemo } from "react";

import type { ProjectAgentSummary, ProjectId } from "@synara/contracts";

import {
  useCoordinatorThreadIds,
  useProjectAgentSummariesStore,
} from "../components/chat/project/useProjectAgentSummaries";
import {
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
  readonly displaySidebarThreads: readonly SidebarThreadSummary[];
  readonly groupProjectIdSet: ReturnType<typeof collectGroupProjectIds>;
  readonly groupThreads: readonly SidebarThreadSummary[];
  readonly visibleNonGroupThreads: readonly SidebarThreadSummary[];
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
  mateProjectIds: MateProjectIds,
];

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
  const result: ActivityThreads = {
    sidebarThreads,
    displaySidebarThreads,
    groupProjectIdSet,
    groupThreads,
    visibleNonGroupThreads: nonGroupThreads.filter(
      (thread) =>
        !mateTaskThreadIds.has(thread.id) &&
        isSidebarThreadVisible(thread, { hideAutomationRunThreads }),
    ),
    activityNonGroupThreads: nonGroupThreads.filter((thread) =>
      isSidebarThreadVisible(thread, { hideAutomationRunThreads, includeSnoozed: true }),
    ),
  };
  lastDerived = { inputs, result };
  return result;
}

export function useActivityThreads({
  hideAutomationRunThreads,
}: {
  readonly hideAutomationRunThreads: boolean;
}): ActivityThreads {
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
        mateProjectIds,
      ]),
    [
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
