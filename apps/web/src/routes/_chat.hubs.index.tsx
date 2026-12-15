import { isSidechatThread } from "@synara/shared/sidechatThread";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useAppSettings } from "../appSettings";
import { GROUPS_ON } from "../betaFeatures";
import {
  RestoreOrCreateChatRoute,
  type RestoreRouteResolver,
} from "../components/RestoreOrCreateChatRoute";
import { HubsEmptyState } from "../components/HubsEmptyState";
import { resolveGroupsListEmptyState } from "../components/SidebarGroupsSurface.logic";
import { sortThreadsForSidebar } from "../components/Sidebar.logic";
import { readSidebarUiState } from "../components/Sidebar.uiState";
import { resolveRestorableThreadRoute } from "../chatRouteRestore";
import { SplashScreen } from "../components/SplashScreen";
import { useComposerDraftStore } from "../composerDraftStore";
import { useHandleNewGroupChat } from "../hooks/useHandleNewGroupChat";
import { collectGroupProjectIds, findGroupDraftThreadId } from "../lib/groupProjects";
import { EMPTY_THREAD_IDS, useStore } from "../store";
import { useMateProjectIds, withoutMateHubs } from "../mates/mateHubs";
import { useWorkspacePathsStore } from "../workspacePathsStore";

const WORKSPACE_PATHS_TIMEOUT_MS = 10_000;

function HubsIndexRouteView() {
  const { settings: appSettings } = useAppSettings();
  const { handleNewGroupChat } = useHandleNewGroupChat();
  const threadIds = useStore((state) => state.threadIds ?? EMPTY_THREAD_IDS);
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const projects = useStore((state) => state.projects);
  const sidebarThreadSummaryById = useStore((state) => state.sidebarThreadSummaryById);
  const draftThreadsByThreadId = useComposerDraftStore((state) => state.draftThreadsByThreadId);
  const projectDraftThreadIdByProjectId = useComposerDraftStore(
    (state) => state.projectDraftThreadIdByProjectId,
  );
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);

  const mateProjectIds = useMateProjectIds();
  const groupProjectIds = collectGroupProjectIds(withoutMateHubs(projects, mateProjectIds), {
    homeDir,
    chatWorkspaceRoot,
    studioWorkspaceRoot,
    groupsWorkspaceRoot,
  });
  const firstGroupProjectId = projects.find((project) => groupProjectIds.has(project.id))?.id;
  const groupDraftThreadId = findGroupDraftThreadId({
    groupProjectIds,
    projectDraftThreadIdByProjectId,
    draftThreadsByThreadId,
  });
  const groupThreadSummaries = threadIds.flatMap((threadId) => {
    const summary = sidebarThreadSummaryById[threadId];
    return summary &&
      (summary.archivedAt ?? null) === null &&
      !isSidechatThread(summary) &&
      groupProjectIds.has(summary.projectId)
      ? [summary]
      : [];
  });
  const latestGroupThreadId =
    sortThreadsForSidebar(groupThreadSummaries, appSettings.sidebarThreadSortOrder, {
      attentionFirst: appSettings.sidebarThreadAttentionFirst,
    })[0]?.id ?? null;

  const resolveRestoreRoute: RestoreRouteResolver = ({ availableSplitViewIds }) => {
    const availableThreadIds = new Set<string>(groupThreadSummaries.map((thread) => thread.id));
    if (groupDraftThreadId) {
      availableThreadIds.add(groupDraftThreadId);
    }
    const rememberedRoute = resolveRestorableThreadRoute({
      lastThreadRoute: readSidebarUiState().lastThreadRoute,
      availableThreadIds,
      availableSplitViewIds,
    });
    if (rememberedRoute) {
      return rememberedRoute;
    }
    if (groupDraftThreadId || !latestGroupThreadId) {
      return null;
    }
    return { threadId: latestGroupThreadId };
  };

  // Deliberately not fresh: with an existing hub draft, reopen it; a fresh draft per landing would litter the container.
  const createFreshChat = () => {
    if (!firstGroupProjectId) {
      return Promise.resolve({ ok: true as const, threadId: null });
    }
    return handleNewGroupChat(firstGroupProjectId);
  };

  // A hidden Hubs tab must never start restore/create: a direct /hubs link would mint a hidden draft; this route owns the redirect.
  const navigate = useNavigate();
  const groupsSectionVisible = appSettings.showGroupsSection;
  useEffect(() => {
    if (!groupsSectionVisible) {
      void navigate({ to: "/", replace: true });
    }
  }, [navigate, groupsSectionVisible]);

  const [pathsWaitTimedOut, setPathsWaitTimedOut] = useState(false);
  useEffect(() => {
    if (groupsWorkspaceRoot || pathsWaitTimedOut) {
      return;
    }
    const timer = window.setTimeout(() => setPathsWaitTimedOut(true), WORKSPACE_PATHS_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [pathsWaitTimedOut, groupsWorkspaceRoot]);

  if (!groupsSectionVisible || mateProjectIds === null) {
    return <SplashScreen />;
  }

  const groupsEmptyState = resolveGroupsListEmptyState({
    threadsHydrated,
    groupCount: groupProjectIds.size,
  });
  if (groupsEmptyState === "no-groups") {
    return <HubsEmptyState />;
  }

  // The shared restore machinery only guards an empty thread snapshot, so hold the splash until the welcome supplies workspace paths.
  if (!groupsWorkspaceRoot) {
    return (
      <SplashScreen
        errorMessage={
          pathsWaitTimedOut
            ? "Hubs are taking too long to load — the server has not reported its Hubs folder yet."
            : null
        }
        onRetry={pathsWaitTimedOut ? () => setPathsWaitTimedOut(false) : null}
      />
    );
  }

  return (
    <RestoreOrCreateChatRoute
      resolveRestoreRoute={resolveRestoreRoute}
      createFreshChat={createFreshChat}
    />
  );
}

export const Route = createFileRoute("/_chat/hubs/")({
  beforeLoad: () => {
    if (!GROUPS_ON) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: HubsIndexRouteView,
});
