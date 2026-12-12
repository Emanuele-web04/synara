import { readWorkspaceFrame, type WorkspaceChatCreationCommand } from "../lib/hosts/workspaceFrame";
import {
  dispatchSelectedWorkspaceChatCreation,
  dispatchSelectedWorkspaceTerminalCreation,
  isWorkspaceChatCreationCommand,
  registerWorkspaceChatCreation,
} from "../lib/hosts/workspaceCommands";
import {
  WorkspacePanels,
  WorkspaceFrameNavigation,
  useWorkspaceSidebarControls,
} from "../components/hosts/WorkspacePanels";
import { RemoteThreadHandoffProvider } from "../components/hosts/RemoteThreadHandoffDialog";
import { ThreadId, type ResolvedKeybindingsConfig } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  Outlet,
  createFileRoute,
  useLocation,
  useMatch,
  useNavigate,
} from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatShell } from "../components/ChatShell";

import {
  goBackInAppHistory,
  goForwardInAppHistory,
  resolveAppNavigationState,
} from "../appNavigation";
import { AppRailSlotProvider } from "../components/AppRail";
import { AppShellFullWidthTopBar, AppShellTopStrip } from "../components/AppShellTopStrip";
import { SidebarLeadingControlsDock } from "../components/SidebarHeaderNavigationControls";
import { resolveSelectableProviderInstanceId, useAppSettings } from "../appSettings";
import { RecentViewSwitcher } from "../components/RecentViewSwitcher";

const ShortcutsDialog = lazy(() => import("../components/ShortcutsDialog"));
import { shouldRenderTerminalWorkspace } from "../components/ChatView.logic";
import ThreadSidebar from "../components/Sidebar";
import { isElectron } from "../env";
import { matchesFixedShortcut } from "../fixedShortcuts";
import { useHandleNewChat } from "../hooks/useHandleNewChat";
import { useIsMobile } from "../hooks/useMediaQuery";
import { useHandleNewGroupChat } from "../hooks/useHandleNewGroupChat";
import { useTemporaryThreadLifecycle } from "../hooks/useTemporaryThreadLifecycle";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import { useRecentViewSwitcher } from "../hooks/useRecentViewSwitcher";
import { useLatestProjectStore } from "../latestProjectStore";
import {
  resolveCurrentProjectTargetId,
  resolveLatestProjectTargetId,
  resolveLatestProjectTargetIdWithFallback,
  resolveNewThreadTarget,
} from "../lib/projectShortcutTargets";
import { resolveInheritedThreadContext } from "../lib/threadBootstrap";
import { isCodeEditorFocused } from "../lib/codeEditorFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { serverConfigQueryOptions } from "../lib/serverReactQuery";
import { startFreshChatForActiveSurface } from "../lib/startContainerChat";
import { resolveGroupChatTargetProjectId } from "../components/SidebarGroupsSurface.logic";
import { isHomeChatContainerProject } from "../lib/chatProjects";
import { isGroupContainerProject } from "../lib/groupProjects";
import { isOrdinarySpaceProject } from "../lib/spaces";
import {
  isKeyboardShortcutsHelpShortcut,
  isShortcutDispatchSuspended,
  resolveShortcutCommand,
} from "../keybindings";
import { isModelPickerShortcutScopeActive } from "../components/chat/ComposerModelPicker.logic";
import { useComposerDraftStore } from "../composerDraftStore";
import { useCreateProjectDialogStore } from "../createProjectDialogStore";
import { useStore } from "../store";
import { createProjectLastActivityAtSelector } from "../storeSelectors";
import { useSpacesUiStore } from "../spacesUiStore";
import { railItemShowsPanel } from "../appRail.logic";
import { useRailShellStore } from "../railShellStore";
import { selectThreadTerminalState, useTerminalStateStore } from "../terminalStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { onServerMaintenanceUpdated } from "../wsNativeApi";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import { useProviderStatusesForLocalConfig } from "~/hooks/useProviderStatusesForLocalConfig";
import { useRefreshProviderStatusesNow } from "~/hooks/useProviderStatusRefresh";
import { resolveProviderSendAvailabilityWithRefresh } from "~/lib/providerAvailability";
import { toastManager } from "~/components/ui/toast";
import {
  Sidebar,
  SIDEBAR_OFFCANVAS_MOTION_CLASS,
  SidebarInstanceProvider,
  SidebarRail,
  useSidebar,
} from "~/components/ui/sidebar";
import type { SidebarResizableOptions } from "~/components/ui/sidebar";
import { cn, getNavigatorPlatform } from "~/lib/utils";
import { t } from "~/i18n";
import { useMateProjectIds, withoutMateHubs } from "~/mates/mateHubs";

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const THREAD_SIDEBAR_WIDTH_STORAGE_KEY = "chat_thread_sidebar_width";
const THREAD_SIDEBAR_MIN_WIDTH = 13 * 16;
const THREAD_MAIN_CONTENT_MIN_WIDTH = 40 * 16;

// Single source of truth for the thread sidebar resize behavior. Shared by <Sidebar>
// and the detached content-seam <SidebarRail> (via SidebarInstanceProvider) so the
// drag handle keeps working even though the rail lives outside <Sidebar> (above the card).
const THREAD_SIDEBAR_RESIZABLE: SidebarResizableOptions = {
  minWidth: THREAD_SIDEBAR_MIN_WIDTH,
  shouldAcceptWidth: ({ nextWidth, wrapper }) =>
    wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
  storageKey: THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
};
const MAINTENANCE_EVENT_STALE_MS = 5 * 60 * 1000;

type MaintenanceToastId = ReturnType<typeof toastManager.add>;

function ThreadRetentionMaintenanceToast() {
  // The listener uses the module-level `t`, which reads the current catalog when an
  // event arrives, so the subscription never needs to re-run for it.
  const toastIdRef = useRef<MaintenanceToastId | null>(null);

  useEffect(() => {
    return onServerMaintenanceUpdated((event) => {
      if (event.type !== "maintenance" || event.payload.task !== "thread-retention") {
        return;
      }

      // `deletedCount` is the legacy wire name; retention now archives.
      const { state, deletedCount: archivedCount, totalCount, error } = event.payload;
      const eventMs = Date.parse(event.payload.at);
      const isStaleEvent = Number.isFinite(eventMs)
        ? Date.now() - eventMs > MAINTENANCE_EVENT_STALE_MS
        : false;
      if (isStaleEvent && toastIdRef.current === null) {
        return;
      }

      if (state === "started") {
        toastIdRef.current = toastManager.add({
          type: "loading",
          title: t("chat:archivingOldChats"),
          description: t("chat:preparingBackgroundMaintenance"),
          timeout: 0,
          data: { allowCrossThreadVisibility: true },
        });
        return;
      }

      if (state === "progress") {
        const toastId =
          toastIdRef.current ??
          toastManager.add({
            type: "loading",
            title: t("chat:archivingOldChats"),
            timeout: 0,
            data: { allowCrossThreadVisibility: true },
          });
        toastIdRef.current = toastId;
        toastManager.update(toastId, {
          type: "loading",
          title: t("chat:archivingOldChats"),
          description:
            totalCount && totalCount > 0
              ? t("chat:ofChatsArchived", {
                  value0: archivedCount ?? 0,
                  value1: totalCount,
                })
              : t("chat:chatsArchived", { value0: archivedCount ?? 0 }),
          timeout: 0,
          data: { allowCrossThreadVisibility: true },
        });
        return;
      }

      if (state === "failed") {
        const toastId = toastIdRef.current;
        toastIdRef.current = null;
        if (toastId) {
          toastManager.update(toastId, {
            type: "warning",
            title: t("chat:chatMaintenancePaused"),
            description: error ?? t("chat:oldChatsWillBeRetriedLater"),
            timeout: 6000,
            data: { allowCrossThreadVisibility: true },
          });
          return;
        }
        toastManager.add({
          type: "warning",
          title: t("chat:chatMaintenancePaused"),
          description: error ?? t("chat:oldChatsWillBeRetriedLater"),
          timeout: 6000,
          data: { allowCrossThreadVisibility: true },
        });
        return;
      }

      const toastId = toastIdRef.current;
      toastIdRef.current = null;
      if (!toastId) return;
      toastManager.update(toastId, {
        type: "success",
        title: t("chat:oldChatsArchived"),
        description:
          archivedCount && archivedCount > 0
            ? t("chat:oldChatsMovedToSettingsArchivedWhereYouCan", {
                value0: archivedCount,
              })
            : t("chat:noOldChatsNeededArchiving"),
        timeout: 3500,
        data: { allowCrossThreadVisibility: true },
      });
    });
  }, []);

  return null;
}

function resolveBrowserNavigationShortcut(
  event: KeyboardEvent,
  platform: string,
): "back" | "forward" | null {
  if (matchesFixedShortcut(event, "navigation.back", platform)) return "back";
  if (matchesFixedShortcut(event, "navigation.forward", platform)) return "forward";
  return null;
}

function isRecentViewSwitcherCommitKey(event: KeyboardEvent): boolean {
  return event.key === "Enter" || event.key === " " || event.key === "Spacebar";
}

function ChatRouteGlobalShortcuts() {
  const navigate = useNavigate();
  const href = useLocation({ select: (location) => location.href });
  const isGroupsRoute = useLocation({
    select: (location) =>
      location.pathname.startsWith("/hubs") ||
      location.pathname.startsWith("/groups") ||
      location.pathname.startsWith("/studio"),
  });
  const { toggleSidebar } = useSidebar();
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState(false);
  const [hasOpenedShortcutsDialog, setHasOpenedShortcutsDialog] = useState(false);
  useEffect(() => {
    if (shortcutsDialogOpen) setHasOpenedShortcutsDialog(true);
  }, [shortcutsDialogOpen]);
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  const selectedThreadIdsSize = useThreadSelectionStore((state) => state.selectedThreadIds.size);
  const terminalStateByThreadId = useTerminalStateStore((state) => state.terminalStateByThreadId);
  const {
    activeContextThreadId,
    activeDraftThread,
    activeProjectId,
    activeThread,
    handleNewThread,
    projects,
  } = useHandleNewThread();
  const {
    recentSwitcherState,
    recentViewEntries,
    openOrAdvanceRecentSwitcher,
    commitRecentSwitcherSelection,
    cancelRecentSwitcher,
  } = useRecentViewSwitcher({
    activeContextThreadId,
    activeDraftThread,
    projects,
  });
  const { handleNewChat } = useHandleNewChat();
  const { handleNewGroupChat } = useHandleNewGroupChat();
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);
  const latestProjectId = useLatestProjectStore((state) => state.latestProjectId);
  const setLatestProjectId = useLatestProjectStore((state) => state.setLatestProjectId);
  const clearLatestProjectId = useLatestProjectStore((state) => state.clearLatestProjectId);
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const selectProjectLastActivityAt = useMemo(() => createProjectLastActivityAtSelector(), []);
  const projectLastActivityAt = useStore(selectProjectLastActivityAt);
  const activeSpaceId = useSpacesUiStore((state) => state.activeSpaceId);
  useTemporaryThreadLifecycle(activeContextThreadId);
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;
  const platform = getNavigatorPlatform();
  const providerStatuses = useProviderStatusesForLocalConfig();
  const refreshProviderStatuses = useRefreshProviderStatusesNow();
  const { settings } = useAppSettings();
  const activeThreadTerminalState = activeContextThreadId
    ? selectThreadTerminalState(terminalStateByThreadId, activeContextThreadId)
    : null;
  const terminalOpen = activeThreadTerminalState?.terminalOpen ?? false;
  const activeProject =
    activeProjectId !== null
      ? (projects.find((project) => project.id === activeProjectId) ?? null)
      : null;
  const activeProjectScripts = activeProject?.kind === "project" ? activeProject.scripts : [];
  const terminalWorkspaceOpen = shouldRenderTerminalWorkspace({
    presentationMode: activeThreadTerminalState?.presentationMode ?? "drawer",
    terminalOpen,
  });
  // Shortcuts that target "a project" must stay inside the Space you are looking at, or
  // mod+alt+arrow would switch Space and the next new-thread shortcut would drop you back
  // out of it.
  const workspacePaths = useMemo(
    () => ({ homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot }),
    [chatWorkspaceRoot, groupsWorkspaceRoot, homeDir, studioWorkspaceRoot],
  );
  const activeSpaceProjects = useMemo(
    () =>
      projects.filter(
        (project) =>
          isOrdinarySpaceProject(project, workspacePaths) &&
          (project.spaceId ?? null) === activeSpaceId,
      ),
    [activeSpaceId, projects, workspacePaths],
  );
  // Mates are Hubs too, but a new Hub chat never lands in one.
  const mateProjectIds = useMateProjectIds();
  const groupProjects = useMemo(
    () =>
      withoutMateHubs(
        projects.filter((project) => isGroupContainerProject(project, workspacePaths)),
        mateProjectIds,
      ),
    [mateProjectIds, projects, workspacePaths],
  );
  const currentProjectId = resolveCurrentProjectTargetId(
    activeSpaceProjects,
    activeProject?.id ?? null,
  );
  // The remembered project is global, so it is unusable the moment you switch Space. Fall
  // back to this Space's most recently touched project rather than to nothing.
  const latestUsableProjectId = useMemo(
    () =>
      resolveLatestProjectTargetIdWithFallback(
        activeSpaceProjects,
        latestProjectId,
        projectLastActivityAt,
      ),
    [activeSpaceProjects, latestProjectId, projectLastActivityAt],
  );
  // Deliberately unscoped: the persisted id is only cleared once the project is gone from
  // the app entirely, not merely absent from the Space you happen to be in.
  const persistedLatestProjectStillExists = resolveLatestProjectTargetId(projects, latestProjectId);
  // A bare "new chat" on the Groups surface lands in the active (or first) group; with
  // no groups at all there is no implicit container — the /hubs empty state shows.
  const handleNewGroupChatForSurface = useCallback(
    (options?: { fresh?: boolean }) => {
      const targetProjectId = resolveGroupChatTargetProjectId({
        activeProject,
        groupProjects,
      });
      if (!targetProjectId) {
        return navigate({ to: "/hubs" }).then((): { ok: true; threadId: null } => ({
          ok: true,
          threadId: null,
        }));
      }
      return handleNewGroupChat(targetProjectId, options);
    },
    [activeProject, groupProjects, handleNewGroupChat, navigate],
  );
  const handleNewChatForActiveSurface = useCallback(
    () =>
      startFreshChatForActiveSurface({
        activeProject,
        isGroupsRoute,
        paths: workspacePaths,
        handleNewChat,
        handleNewGroupChat: handleNewGroupChatForSurface,
      }),
    [activeProject, handleNewChat, handleNewGroupChatForSurface, isGroupsRoute, workspacePaths],
  );

  useEffect(() => {
    if (!currentProjectId) {
      return;
    }
    setLatestProjectId(currentProjectId);
  }, [currentProjectId, setLatestProjectId]);

  useEffect(() => {
    if (threadsHydrated && latestProjectId && persistedLatestProjectStillExists === null) {
      clearLatestProjectId(latestProjectId);
    }
  }, [clearLatestProjectId, latestProjectId, persistedLatestProjectStillExists, threadsHydrated]);

  const createChat = useCallback(
    async (command: WorkspaceChatCreationCommand, isAvailable?: () => boolean) => {
      if (isAvailable && !isAvailable())
        throw new Error("Reconnect this computer before creating a chat.");
      if (command === "chat.newChat" || command === "chat.newLocal") {
        const result = await handleNewChatForActiveSurface();
        if (!result.ok) throw new Error(result.error);
        return;
      }
      if (command === "chat.newLatestProject") {
        if (latestUsableProjectId) await handleNewThread(latestUsableProjectId);
        return;
      }
      const target = resolveNewThreadTarget({ currentProjectId, latestUsableProjectId });
      if (!target) return;
      if (command === "chat.newTerminal") {
        await handleNewThread(target.projectId, {
          ...(target.inheritContext
            ? resolveInheritedThreadContext({ activeThread, activeDraftThread })
            : {}),
          entryPoint: "terminal",
        });
        return;
      }
      if (
        command === "chat.newClaude" ||
        command === "chat.newCodex" ||
        command === "chat.newCursor"
      ) {
        const provider =
          command === "chat.newClaude"
            ? "claudeAgent"
            : command === "chat.newCodex"
              ? "codex"
              : "cursor";
        const providerInstanceId = resolveSelectableProviderInstanceId(settings, provider);
        const providerAvailability = await resolveProviderSendAvailabilityWithRefresh({
          provider,
          instanceId: providerInstanceId,
          statuses: providerStatuses,
          refreshStatuses: () => refreshProviderStatuses({ silent: true }),
        });
        if (isAvailable && !isAvailable())
          throw new Error("Reconnect this computer before creating a chat.");
        if (!providerAvailability.usable) throw new Error(providerAvailability.unavailableReason);
        await handleNewThread(target.projectId, { provider });
        return;
      }
      await handleNewThread(target.projectId);
    },
    [
      activeDraftThread,
      activeThread,
      currentProjectId,
      handleNewChatForActiveSurface,
      handleNewThread,
      latestUsableProjectId,
      providerStatuses,
      refreshProviderStatuses,
      settings,
    ],
  );
  useEffect(() => registerWorkspaceChatCreation(createChat), [createChat]);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      // The shortcut recorder owns the keyboard while it is open, including the fixed
      // chords below that no keybinding lookup would catch.
      if (event.defaultPrevented || isShortcutDispatchSuspended()) return;
      const shortcutContext = {
        terminalFocus: isTerminalFocused(),
        terminalOpen,
        terminalWorkspaceOpen,
        // The code editor handles its own chords (Mod+S saves the file), so the
        // dispatcher must know it has focus before claiming a shared chord.
        editorFocus: isCodeEditorFocused(),
      };
      const frame = readWorkspaceFrame();
      if (
        frame?.controller.sidebarKeydown(event, shortcutContext, isModelPickerShortcutScopeActive())
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (recentSwitcherState && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelRecentSwitcher();
        return;
      }

      if (recentSwitcherState && isRecentViewSwitcherCommitKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        commitRecentSwitcherSelection();
        return;
      }

      if (isKeyboardShortcutsHelpShortcut(event, platform)) {
        event.preventDefault();
        event.stopPropagation();
        setShortcutsDialogOpen(true);
        return;
      }

      const appNavigationShortcut = isElectron
        ? resolveBrowserNavigationShortcut(event, platform)
        : null;
      if (appNavigationShortcut) {
        event.preventDefault();
        event.stopPropagation();
        const navigationState = resolveAppNavigationState();
        if (appNavigationShortcut === "back" && navigationState.canGoBack) {
          goBackInAppHistory();
        }
        if (appNavigationShortcut === "forward" && navigationState.canGoForward) {
          goForwardInAppHistory();
        }
        return;
      }

      if (event.key === "Escape" && selectedThreadIdsSize > 0) {
        event.preventDefault();
        clearSelection();
        return;
      }

      const command = resolveShortcutCommand(event, keybindings, { context: shortcutContext });
      if (command === "sidebar.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleSidebar();
        return;
      }

      if (!command) return;

      if (command === "view.recent.next" || command === "view.recent.previous") {
        event.preventDefault();
        event.stopPropagation();
        // Ignore auto-repeat: holding Ctrl+Tab should not race-advance the selection.
        if (event.repeat) return;
        openOrAdvanceRecentSwitcher(command === "view.recent.next" ? "next" : "previous");
        return;
      }

      if (!isWorkspaceChatCreationCommand(command)) return;
      event.preventDefault();
      event.stopPropagation();
      void dispatchSelectedWorkspaceChatCreation(command, href)
        .then((handled) => (handled ? undefined : createChat(command)))
        .catch((error: unknown) =>
          toastManager.add({
            type: "error",
            title: "Could not create chat",
            description: error instanceof Error ? error.message : "Try again.",
          }),
        );
    };

    const onWindowKeyUp = (event: KeyboardEvent) =>
      readWorkspaceFrame()?.controller.sidebarKeyup(event, {
        terminalFocus: isTerminalFocused(),
        terminalOpen,
        terminalWorkspaceOpen,
      });
    window.addEventListener("keydown", onWindowKeyDown, { capture: true });
    window.addEventListener("keyup", onWindowKeyUp, { capture: true });
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, { capture: true });
      window.removeEventListener("keyup", onWindowKeyUp, { capture: true });
    };
  }, [
    cancelRecentSwitcher,
    createChat,
    href,
    clearSelection,
    commitRecentSwitcherSelection,
    keybindings,
    openOrAdvanceRecentSwitcher,
    platform,
    recentSwitcherState,
    selectedThreadIdsSize,
    terminalOpen,
    terminalWorkspaceOpen,
    toggleSidebar,
  ]);

  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (typeof onMenuAction !== "function") {
      return;
    }

    const unsubscribe = onMenuAction((action) => {
      if (action === "new-terminal-tab") {
        try {
          dispatchSelectedWorkspaceTerminalCreation(href);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Could not open terminal",
            description: error instanceof Error ? error.message : "Try again.",
          });
        }
        return;
      }
      if (action === "toggle-sidebar") {
        toggleSidebar();
        return;
      }
      if (action !== "open-settings") return;
      void navigate({ to: "/settings" });
    });

    return () => {
      unsubscribe?.();
    };
  }, [href, navigate, toggleSidebar]);

  return (
    <>
      {shortcutsDialogOpen || hasOpenedShortcutsDialog ? (
        <Suspense fallback={null}>
          <ShortcutsDialog
            open={shortcutsDialogOpen}
            onOpenChange={setShortcutsDialogOpen}
            keybindings={keybindings}
            projectScripts={activeProjectScripts}
            platform={platform}
            context={{
              terminalFocus: isTerminalFocused(),
              terminalOpen,
              terminalWorkspaceOpen,
              editorFocus: isCodeEditorFocused(),
            }}
          />
        </Suspense>
      ) : null}
      {recentSwitcherState ? (
        <RecentViewSwitcher
          entries={recentViewEntries}
          selectedIndex={recentSwitcherState.selectedIndex}
        />
      ) : null}
    </>
  );
}

function ChatRouteLayout() {
  const workspaceSidebarControls = useWorkspaceSidebarControls();
  const { settings } = useAppSettings();
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;
  const threadMatch = useMatch({ from: "/_chat/$threadId", shouldThrow: false });
  const routeThreadIdParam = threadMatch?.params.threadId;
  const activeRouteThreadId =
    typeof routeThreadIdParam === "string" ? ThreadId.makeUnsafe(routeThreadIdParam) : null;
  const { handleNewThread, projects: shellProjects } = useHandleNewThread();
  const activeTopBarThreadProjectId = useStore((state) =>
    activeRouteThreadId
      ? (state.sidebarThreadSummaryById[activeRouteThreadId]?.projectId ?? null)
      : null,
  );
  const activeTopBarDraftProjectId = useComposerDraftStore((state) =>
    activeRouteThreadId
      ? (state.draftThreadsByThreadId[activeRouteThreadId]?.projectId ?? null)
      : null,
  );
  const activeTopBarProjectId = activeTopBarThreadProjectId ?? activeTopBarDraftProjectId;
  const activeTopBarProject = activeTopBarProjectId
    ? (shellProjects.find((project) => project.id === activeTopBarProjectId) ?? null)
    : null;
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const isEditorView = useLocation({
    select: (location) => (location.search as { view?: unknown }).view === "editor",
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const isMobile = useIsMobile();
  // Kanban, Pull requests, and Automations take the full width; the panel
  // (Home/Spaces lists) only shows for the items that own one. Forced closed like the
  // editor view, so the route header takes over the toggle and traffic-light gutter.
  const railActiveItem = useRailShellStore((store) => store.activeItem);
  const railPanelView = useRailShellStore((store) => store.panelView);
  const selectRailPanelItem = useRailShellStore((store) => store.selectPanelItem);
  const railHidesPanel = !railItemShowsPanel(railActiveItem);
  const resolvedSidebarOpen = isEditorView || railHidesPanel ? false : sidebarOpen;
  const fullWidthTopBar = settings.showOpenThreadTabs && !isMobile;
  const onNewThreadFromTopBar = useStableCallback(() => {
    const state = useStore.getState();
    if (!state.threadsHydrated) return;
    const activeThreadProjectId = activeRouteThreadId
      ? (state.sidebarThreadSummaryById[activeRouteThreadId]?.projectId ??
        useComposerDraftStore.getState().draftThreadsByThreadId[activeRouteThreadId]?.projectId ??
        null)
      : null;
    const spaceId = useSpacesUiStore.getState().activeSpaceId;
    const projects = state.projects.filter(
      (project) =>
        (project.spaceId ?? null) === spaceId &&
        isOrdinarySpaceProject(project, useWorkspacePathsStore.getState()),
    );
    const currentProjectId = projects.find((project) => project.id === activeThreadProjectId)?.id;
    const targetProjectId =
      currentProjectId ??
      resolveLatestProjectTargetIdWithFallback(
        projects,
        useLatestProjectStore.getState().latestProjectId,
        createProjectLastActivityAtSelector()(state),
      );
    if (!targetProjectId) {
      useCreateProjectDialogStore.getState().setOpen(true);
      return;
    }
    void handleNewThread(targetProjectId);
  });
  // Keep the strip's old workspace scope now that it lives in the shell: a Hub (or a
  // thread whose container has not hydrated) has no ordinary project for `+` to inherit,
  // while routes outside a thread keep the shell's latest-project fallback.
  const onNewThreadTopBar =
    activeRouteThreadId === null ||
    activeTopBarProject?.kind === "project" ||
    isHomeChatContainerProject(activeTopBarProject, { homeDir, chatWorkspaceRoot })
      ? onNewThreadFromTopBar
      : null;
  // Toggling the panel open on a full-width route brings back the current panel item.
  const handleSidebarOpenChange = useCallback(
    (open: boolean) => {
      if (open && railHidesPanel) {
        selectRailPanelItem(railPanelView);
      }
      setSidebarOpen(open);
    },
    [railHidesPanel, railPanelView, selectRailPanelItem],
  );
  // ThreadSidebar portals its AppRail into this element, left of the panel.
  const [railSlot, setRailSlot] = useState<HTMLDivElement | null>(null);
  // The route column slides with the panel; the leading controls dock needs it to stay put.
  const [routeColumn, setRouteColumn] = useState<HTMLDivElement | null>(null);

  // The thread sidebar always lives on the left; the right dock is a separate surface.
  // It fills its clipping wrapper and sits on the panel tone.
  const sidebarElement = (
    <Sidebar
      side="left"
      collapsible="offcanvas"
      // Match the right dock's soft drawer slide (shared token) instead of the
      // shell's default `ease-linear`. Applied to the container + gap in lockstep.
      className={cn("h-full text-foreground", SIDEBAR_OFFCANVAS_MOTION_CLASS)}
      gapClassName={SIDEBAR_OFFCANVAS_MOTION_CLASS}
      transparentSurface
      resizable={THREAD_SIDEBAR_RESIZABLE}
    >
      <RemoteThreadHandoffProvider>
        <ThreadSidebar />
      </RemoteThreadHandoffProvider>
    </Sidebar>
  );

  // Chat column shell. The content-seam rail is the resize hit-area for the seam —
  // the visible straight divider + depth shadow live on the route surface (see
  // `.chat-content-card` in index.css). It sits OUTSIDE <Sidebar> so it stacks above
  // the card, so SidebarInstanceProvider re-supplies the same resize config/side it
  // would have gotten inside <Sidebar> (otherwise dragging to resize stops working).
  // `data-sidebar-side` on the provider selects the seam geometry.
  const mainContentShell = (
    <div
      ref={setRouteColumn}
      className={cn("relative flex min-h-0 min-w-0 flex-1", fullWidthTopBar ? "h-full" : "h-svh")}
    >
      {fullWidthTopBar ? null : <div aria-hidden className="app-rail-header-divider" />}
      {isEditorView ? null : (
        <SidebarInstanceProvider side="left" resizable={THREAD_SIDEBAR_RESIZABLE}>
          <SidebarRail placement="content-seam" />
        </SidebarInstanceProvider>
      )}
      <Outlet />
      <WorkspacePanels />
    </div>
  );

  if (readWorkspaceFrame()) {
    return (
      <ChatShell open={false} controls={workspaceSidebarControls}>
        <WorkspaceFrameNavigation />
        <ChatRouteGlobalShortcuts />
        <div className="relative flex h-svh min-h-0 min-w-0 flex-1">
          <Outlet />
        </div>
      </ChatShell>
    );
  }

  // The shell (Codex-style): the left column holds the window-chrome strip over the fixed
  // rail and the off-canvas panel; the route column keeps its own header on the shell band.
  // The panel's wrapper is its fixed container's containing block (paint containment), so
  // the existing <Sidebar> offcanvas slide and resize run unchanged below the strip and are
  // clipped at the rail. The strip height reaches CSS as a variable (see index.css).
  //
  // Both shell modes keep the route column as the same child of the same outer wrappers:
  // the full-width top bar and the rail strip are conditional children at stable positions,
  // and the shared row below them never changes type. Switching modes (the tabs setting, or
  // resizing across the mobile breakpoint) therefore swaps chrome in place instead of
  // unmounting the outlet — a remount would drop transcript scroll, composer focus, and
  // every per-thread surface state along the way. The dock wraps both modes for the same
  // reason; it stays inert under the full-width top bar because no leading-controls anchor
  // registers there (the shell bar owns the cluster).
  return (
    <ChatShell
      defaultOpen
      open={resolvedSidebarOpen}
      onOpenChange={handleSidebarOpenChange}
      fullWidthTopBar={fullWidthTopBar}
    >
      <ThreadRetentionMaintenanceToast />
      <ChatRouteGlobalShortcuts />
      <AppRailSlotProvider value={railSlot}>
        <SidebarLeadingControlsDock routeColumn={routeColumn} railSlot={railSlot}>
          {fullWidthTopBar ? (
            <AppShellFullWidthTopBar
              activeThreadId={activeRouteThreadId}
              keybindings={keybindings}
              onNewThread={onNewThreadTopBar}
            />
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1">
            {isMobile ? (
              // Phones show the sidebar as a sheet that carries its own rail (see ThreadSidebar),
              // so the shell keeps no left column.
              sidebarElement
            ) : (
              <div className="flex min-h-0 shrink-0 flex-col">
                {fullWidthTopBar ? null : <AppShellTopStrip />}
                <div className="flex min-h-0 flex-1">
                  <div ref={setRailSlot} className="flex shrink-0" />
                  <div className="app-rail-panel relative flex shrink-0 overflow-hidden [contain:paint]">
                    {sidebarElement}
                  </div>
                </div>
              </div>
            )}
            {mainContentShell}
          </div>
        </SidebarLeadingControlsDock>
      </AppRailSlotProvider>
    </ChatShell>
  );
}

export const Route = createFileRoute("/_chat")({
  component: ChatRouteLayout,
});
