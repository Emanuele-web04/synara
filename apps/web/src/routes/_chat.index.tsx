// FILE: _chat.index.tsx
// Purpose: Restores the last chat route on app launch, falling back to a fresh home-chat draft.
//          Also the landing for a Space that has nothing to open. Mates (Beta): a window closed
//          on the Mates page reopens there.
// Layer: Routing
// Depends on: the shared restore/create route surface plus the home-chat new-chat handler.

import type { ProjectId } from "@synara/contracts";
import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { RouteInsetSurface } from "../components/RouteInsetSurface";
import { RouteSurfaceHeader } from "../components/RouteSurface";
import { SpaceEmptyState } from "../components/SpaceEmptyState";
import { useCreateProjectDialogStore } from "../createProjectDialogStore";
import { VOID_SPACE_KEY } from "../lib/spaceGrouping";
import { isOrdinarySpaceProject } from "../lib/spaces";
import { useWorkspaceSessions } from "../lib/hosts/workspaceSessions";
import { checkoutKey } from "../lib/projectCatalog/model";
import { useRemoteProjectSpacesStore } from "../remoteProjectSpacesStore";
import { MATES_ON } from "../betaFeatures";
import {
  RestoreOrCreateChatRoute,
  type RestoreRouteResolver,
} from "../components/RestoreOrCreateChatRoute";
import { useProjectAgentSummariesStore } from "../components/chat/project/useProjectAgentSummaries";
import { readSidebarUiState } from "../components/Sidebar.uiState";
import { SplashScreen } from "../components/SplashScreen";
import { useComposerDraftStore } from "../composerDraftStore";
import { useSpacesEnabled } from "../hooks/useSpacesEnabled";
import { useHandleNewChat } from "../hooks/useHandleNewChat";
import { useSpaceFilter, useSpacesUiStore } from "../spacesUiStore";
import { collectGroupProjectIds } from "../lib/groupProjects";
import { resolveSplitViewThreadIds, useSplitViewStore } from "../splitViewStore";
import { EMPTY_THREAD_IDS, useStore } from "../store";
import { readMatesPageMemory } from "../mates/matesRouteMemory";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import { resolveChatIndexRestoreRoute, type ChatIndexLandingSpace } from "./-chatIndexRoute.logic";

/**
 * Set by the Space switcher when the selected Space has nothing to open (`spaceKey`, so Void
 * survives as a string). It scopes the restore below to that Space — without it this landing
 * happily reopens the *previous* Space's thread, and the route-to-Space sync then writes that
 * Space back over the user's click.
 */
export interface ChatIndexSearch {
  readonly space?: string | undefined;
}

function useSpaceLanding() {
  const enabled = useSpacesEnabled();
  const activeSpaceId = useSpaceFilter(enabled);
  const pending = useSpacesUiStore((state) => state.pendingActiveSpace?.spaceId);
  const requestedSpace = Route.useSearch({ select: (search) => search.space });
  const historySpaceId = useStore((state) => {
    if (!enabled || !requestedSpace) return undefined;
    if (requestedSpace === VOID_SPACE_KEY) return null;
    if (requestedSpace === pending) return pending;
    return state.spaces.find((space) => space.id === requestedSpace)?.id;
  });
  // The setup page has a destination even when the sidebar shows every project.
  const filtered = activeSpaceId !== undefined;
  const landingSpaceId = requestedSpace && filtered ? activeSpaceId : historySpaceId;
  // History changes the URL without a switcher click. Only sync on a new destination,
  // never when a click changes the live selection ahead of navigation.
  useEffect(() => {
    if (historySpaceId === undefined) return;
    const selection = useSpacesUiStore.getState();
    if (!selection.allProjects && selection.activeSpaceId !== historySpaceId)
      selection.setActiveSpaceId(historySpaceId);
  }, [historySpaceId]);
  return {
    landingSpaceId,
    syncing: filtered && historySpaceId !== undefined && historySpaceId !== activeSpaceId,
  };
}

function ChatIndexRouteView() {
  const { handleNewChat } = useHandleNewChat();
  const { landingSpaceId, syncing } = useSpaceLanding();
  const creatingProject = useCreateProjectDialogStore((state) => state.isOpen);
  const leavingIndex = useLocation({ select: (location) => location.pathname !== "/" });
  const navigate = useNavigate();
  // Read once: the Mates page the window was on when it closed (a Space landing is not a launch).
  const [matesPage] = useState(() =>
    MATES_ON && landingSpaceId === undefined ? readMatesPageMemory() : null,
  );
  useEffect(() => {
    if (matesPage) void navigate({ to: "/mates", search: matesPage, replace: true });
  }, [navigate, matesPage]);
  const threadIds = useStore((state) => state.threadIds ?? EMPTY_THREAD_IDS);
  const projects = useStore((state) => state.projects);
  const summariesByProjectId = useProjectAgentSummariesStore((state) => state.summariesByProjectId);
  const sidebarThreadSummaryById = useStore((state) => state.sidebarThreadSummaryById);
  const draftThreadsByThreadId = useComposerDraftStore((state) => state.draftThreadsByThreadId);
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);
  // A Space landing reuses the stored home-chat draft instead of minting one (same reasoning as
  // the /groups landing): a fresh draft per visit would litter the Chats container every time
  // someone clicked through their empty Spaces.
  const createFreshChat = () =>
    landingSpaceId === undefined ? handleNewChat({ fresh: true }) : handleNewChat();

  const workspacePaths = { homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot };
  // Home chats restore the last visited route, except group threads — those belong to the
  // /groups surface, and restoring one from "/" would silently switch the user into the Groups
  // segment. A group lastThreadRoute falls through to a fresh home-chat draft instead.
  const groupProjectIds = collectGroupProjectIds(projects, workspacePaths);
  // Only plain, still-unsent chat drafts qualify as restore targets: a non-"chat" entry point
  // isn't a home-chat draft, and `promotedTo` means the draft already became a real thread, so
  // its stale id is no longer valid (matches the filtering findGroupDraftThreadId applies).
  const draftProjectIdByThreadId = new Map<string, ProjectId>();
  for (const [threadId, draft] of Object.entries(draftThreadsByThreadId)) {
    if (draft.entryPoint === "chat" && draft.promotedTo === undefined) {
      draftProjectIdByThreadId.set(threadId, draft.projectId);
    }
  }

  const landingSpace: ChatIndexLandingSpace | null =
    landingSpaceId === undefined
      ? null
      : {
          spaceId: landingSpaceId,
          projectById: new Map(projects.map((project) => [project.id, project])),
          workspacePaths,
        };

  const resolveRestoreRoute: RestoreRouteResolver = ({ availableSplitViewIds }) => {
    const lastThreadRoute = readSidebarUiState().lastThreadRoute;
    const rememberedSplitView = lastThreadRoute?.splitViewId
      ? useSplitViewStore.getState().splitViewsById[lastThreadRoute.splitViewId]
      : undefined;
    return resolveChatIndexRestoreRoute({
      lastThreadRoute,
      availableSplitViewIds,
      threadIds,
      sidebarThreadSummaryById,
      groupProjectIds,
      summariesByProjectId,
      draftProjectIdByThreadId,
      rememberedSplitViewThreadIds: rememberedSplitView
        ? resolveSplitViewThreadIds(rememberedSplitView)
        : undefined,
      landingSpace,
    });
  };

  const space = useStore((state) => state.spaces.find((entry) => entry.id === landingSpaceId));
  const sessions = useWorkspaceSessions();
  const assignments = useRemoteProjectSpacesStore((state) => state.spaceByCheckout);
  // Saved membership outlives a disconnected computer and can also outlive a
  // project removed on its owner. Only rows present in the sidebar count here.
  const hasRemote =
    space &&
    sessions.some((session) =>
      session.summary?.projects.some(
        (project) =>
          project.section === "projects" &&
          project.kind !== "chat" &&
          assignments[
            checkoutKey({
              environmentId: session.host.executionScope.environmentId,
              projectId: project.id,
            })
          ] === space.id,
      ),
    );
  // Wait for the create snapshot or history selection before restoring over the destination.
  if (leavingIndex || syncing || (landingSpaceId && !space)) return <SplashScreen />;
  // The first project can reach the sidebar before the router commits its chat.
  // Keep setup mounted during creation so local draft restoration cannot replace
  // the destination chosen by the dialog, including a connected computer.
  if (
    space &&
    (creatingProject ||
      (!hasRemote &&
        !projects.some(
          (project) =>
            project.spaceId === space.id && isOrdinarySpaceProject(project, workspacePaths),
        )))
  ) {
    return (
      <RouteInsetSurface>
        <RouteSurfaceHeader divider={false} className="app-top-bar shrink-0" />
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          <SpaceEmptyState
            space={space}
            hasProjectsElsewhere={projects.some((project) =>
              isOrdinarySpaceProject(project, workspacePaths),
            )}
          />
        </div>
      </RouteInsetSurface>
    );
  }
  if (matesPage) return <SplashScreen />;

  return (
    <RestoreOrCreateChatRoute
      creationKey={JSON.stringify({ landingSpaceId, homeDir, chatWorkspaceRoot })}
      resolveRestoreRoute={resolveRestoreRoute}
      createFreshChat={createFreshChat}
    />
  );
}

export const Route = createFileRoute("/_chat/")({
  validateSearch: (raw: Record<string, unknown>): ChatIndexSearch =>
    typeof raw.space === "string" && raw.space.length > 0 ? { space: raw.space } : {},
  component: ChatIndexRouteView,
});
