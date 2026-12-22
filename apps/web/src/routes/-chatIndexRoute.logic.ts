import type {
  ProjectAgentSummary,
  ProjectId,
  SpaceId,
  ThreadId,
  ThreadSidechatContext,
} from "@synara/contracts";

import { isGroupThreadRoute } from "../components/SidebarGroupsSurface.logic";
import { resolveRestorableThreadRoute, type LastThreadRoute } from "../chatRouteRestore";
import type { ServerWorkspacePaths } from "../lib/serverWorkspacePaths";
import { isThreadReachableFromSpace } from "../lib/spaceNavigation";
import type { Project } from "../types";
import { isSidechatThread } from "@synara/shared/sidechatThread";

/** Set only when "/" was reached by selecting a Space; activeSpaceId is empty on a fresh launch while the remembered route survives. */
export interface ChatIndexLandingSpace {
  readonly spaceId: SpaceId | null;
  readonly projectById: ReadonlyMap<ProjectId, Project>;
  readonly workspacePaths: ServerWorkspacePaths;
}

export function resolveChatIndexRestoreRoute(input: {
  readonly lastThreadRoute: LastThreadRoute | null;
  readonly availableSplitViewIds: ReadonlySet<string>;
  readonly threadIds: readonly ThreadId[];
  readonly sidebarThreadSummaryById: Readonly<
    Record<
      string,
      | {
          readonly projectId: ProjectId;
          readonly sidechatSourceThreadId?: ThreadId | null;
          readonly sidechatContext?: ThreadSidechatContext | null;
        }
      | undefined
    >
  >;
  readonly groupProjectIds: ReadonlySet<ProjectId>;
  readonly summariesByProjectId?: ReadonlyMap<
    ProjectId,
    Pick<ProjectAgentSummary, "memberThreadIds">
  >;
  readonly draftProjectIdByThreadId: ReadonlyMap<string, ProjectId>;
  readonly rememberedSplitViewThreadIds: readonly ThreadId[] | undefined;
  readonly landingSpace: ChatIndexLandingSpace | null;
}): LastThreadRoute | null {
  const { draftProjectIdByThreadId, landingSpace, sidebarThreadSummaryById, groupProjectIds } =
    input;
  if (!input.lastThreadRoute) return null;
  const summariesByProjectId = input.summariesByProjectId ?? new Map();

  const availableThreadIds = new Set<string>();
  const candidates = new Set([input.lastThreadRoute.threadId]);
  if (landingSpace && input.lastThreadRoute.splitViewId) {
    for (const id of input.rememberedSplitViewThreadIds ?? []) candidates.add(id);
  }
  for (const threadId of candidates) {
    const draftProjectId = draftProjectIdByThreadId.get(threadId);
    if (draftProjectId === undefined && !input.threadIds.includes(threadId as ThreadId)) continue;
    const threadSummary = sidebarThreadSummaryById[threadId];
    if (threadSummary && isSidechatThread(threadSummary)) continue;
    const projectId = threadSummary?.projectId ?? draftProjectId;
    if (projectId === undefined) continue;
    // Hub members belong to Hubs even when their project is a linked repository; restoring one from "/" would switch segment.
    if (
      isGroupThreadRoute({
        threadId: threadId as ThreadId,
        projectId,
        groupProjectIds,
        summariesByProjectId,
      })
    )
      continue;
    if (
      landingSpace &&
      !isThreadReachableFromSpace({
        project: landingSpace.projectById.get(projectId),
        spaceId: landingSpace.spaceId,
        paths: landingSpace.workspacePaths,
      })
    ) {
      continue;
    }
    availableThreadIds.add(threadId);
  }

  const restorableRoute = resolveRestorableThreadRoute({
    lastThreadRoute: input.lastThreadRoute,
    availableThreadIds,
    availableSplitViewIds: input.availableSplitViewIds,
  });
  if (!landingSpace || !restorableRoute?.splitViewId) {
    return restorableRoute;
  }

  const splitThreadIds = input.rememberedSplitViewThreadIds;
  if (
    splitThreadIds === undefined ||
    splitThreadIds.length === 0 ||
    splitThreadIds.some((threadId) => !availableThreadIds.has(threadId))
  ) {
    return { threadId: restorableRoute.threadId };
  }

  return restorableRoute;
}
