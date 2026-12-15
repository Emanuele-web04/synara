// FILE: chatIndexRoute.logic.ts
// Purpose: The "/" landing's restore policy — which remembered thread route the home-chat
//          surface may reopen, and under which Space.
// Layer: Route UI logic helpers
// Exports: home-chat restore-route resolution.

import type {
  ProjectAgentSummary,
  ProjectId,
  SpaceId,
  ThreadId,
  ThreadSidechatContext,
} from "@synara/contracts";

import { isGroupThreadRoute } from "../components/SidebarGroupsSurface.logic";
import { resolveRestorableThreadRoute, type LastThreadRoute } from "../chatRouteRestore";
import type { DraftThreadState } from "../composerDraftDomain";
import type { ServerWorkspacePaths } from "../lib/serverWorkspacePaths";
import { isThreadReachableFromSpace } from "../lib/spaceNavigation";
import type { Project } from "../types";
import { hasThreadCreateReceiptAfter } from "../threadCreateReceipts";
import { isSidechatThread } from "@synara/shared/sidechatThread";

/**
 * Set only when "/" was reached by *selecting* a Space. The landing then restores threads that
 * Space can reach and nothing else. Without it — cold start, a deep link, a plain refresh — the
 * remembered route decides the Space instead: `activeSpaceId` lives in sessionStorage and is
 * empty on a fresh launch, while the remembered route lives in localStorage and survives, so
 * scoping unconditionally would drop the user out of the Space they left the app in.
 */
export interface ChatIndexLandingSpace {
  readonly spaceId: SpaceId | null;
  readonly projectById: ReadonlyMap<ProjectId, Project>;
  readonly workspacePaths: ServerWorkspacePaths;
}

export function collectRestorableChatDraftProjects(
  drafts: Readonly<Record<string, DraftThreadState>>,
  input: {
    readonly shellSequence: number;
    readonly deletedProjectIds?: Readonly<Record<string, number>> | undefined;
    readonly deletedThreadIds: Readonly<Record<string, number>> | undefined;
  },
): ReadonlyMap<string, ProjectId> {
  const projects = new Map<string, ProjectId>();
  for (const [threadId, draft] of Object.entries(drafts)) {
    const targetId = draft.promotedTo ?? threadId;
    if (
      draft.entryPoint !== "chat" ||
      input.deletedProjectIds?.[draft.projectId] !== undefined ||
      input.deletedThreadIds?.[targetId] !== undefined
    )
      continue;
    if (
      draft.promotedTo === undefined ||
      hasThreadCreateReceiptAfter(draft.promotedTo, draft.projectId, input.shellSequence)
    ) {
      projects.set(targetId, draft.projectId);
    }
  }
  return projects;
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
  /**
   * Still-unsent chat drafts. They have a route id but no sidebar summary yet, so the summary
   * lookup below never matches them — mirrors the /groups landing's draft handling so a cold
   * start on "/" can reopen an unsent draft instead of always minting a new one.
   */
  readonly draftProjectIdByThreadId: ReadonlyMap<string, ProjectId>;
  /**
   * Populated panes from the split named by `lastThreadRoute`. `undefined` means the current
   * client state could not resolve that split, so a Space-scoped restore must fail closed.
   */
  readonly rememberedSplitViewThreadIds: readonly ThreadId[] | undefined;
  readonly landingSpace: ChatIndexLandingSpace | null;
}): LastThreadRoute | null {
  const { draftProjectIdByThreadId, landingSpace, sidebarThreadSummaryById, groupProjectIds } =
    input;
  if (!input.lastThreadRoute) return null;
  const summariesByProjectId = input.summariesByProjectId ?? new Map();

  const availableThreadIds = new Set<string>();
  // Only the remembered route and, for a Space landing, its split panes can
  // affect the result. Avoid classifying every chat against every hub on launch.
  const candidates = new Set([input.lastThreadRoute.threadId]);
  if (landingSpace && input.lastThreadRoute.splitViewId) {
    for (const id of input.rememberedSplitViewThreadIds ?? []) candidates.add(id);
  }
  for (const threadId of candidates) {
    const draftProjectId = draftProjectIdByThreadId.get(threadId);
    if (draftProjectId === undefined && !input.threadIds.includes(threadId as ThreadId)) continue;
    // Fail closed: a thread we can't classify is not restorable from "/". Summaries are built
    // from the same snapshot as threadIds, so this only ever excludes a thread if that invariant
    // breaks — and then a fresh draft beats restoring into the wrong segment.
    const threadSummary = sidebarThreadSummaryById[threadId];
    if (threadSummary && isSidechatThread(threadSummary)) continue;
    const projectId = threadSummary?.projectId ?? draftProjectId;
    if (projectId === undefined) continue;
    // Hub members belong to Hubs even when their project is a linked repository;
    // restoring one from "/" would silently
    // switch the user into that segment.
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
