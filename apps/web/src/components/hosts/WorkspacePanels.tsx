import { prepareWorkspaceAutomation } from "../../lib/hosts/automationWorkspace";
import {
  useAutomationList,
  formatCadenceLong,
  runStatusLabel,
} from "../../routes/-automations.shared";
import { hasUnreadResult } from "../../routes/-automations.list";
import {
  derivePinnedProjectIdsForSidebar,
  resolveThreadStatusPill,
  runExclusiveProjectAddition,
} from "../Sidebar.logic";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
  useLayoutEffect,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { isElectron } from "../../env";
import { serverConfigQueryOptions } from "../../lib/serverReactQuery";
import { accountStatusQueryOptions } from "../../lib/accountReactQuery";
import { connectionsQueryOptions } from "../../lib/hosts/queries";
import {
  resolveShortcutCommand,
  spaceJumpIndexFromCommand,
  threadJumpIndexFromCommand,
} from "../../keybindings";
import { useLocation, useParams } from "@tanstack/react-router";
import {
  EnvironmentId,
  MAX_PINNED_PROJECTS,
  ProjectId,
  REMOTE_THREAD_HANDOFF_CAPABILITY,
  ThreadId,
  type AutomationRun,
  WS_GITHUB_PROJECT_PROVISIONING_CAPABILITY,
  WS_FILESYSTEM_CREATE_FOLDER_CAPABILITY,
} from "@synara/contracts";
import { appHistory } from "../../appNavigation";
import { useHandleNewChat } from "../../hooks/useHandleNewChat";
import { useSpacesEnabled } from "~/hooks/useSpacesEnabled";
import { resolveNewChatDefault, useAppSettings } from "../../appSettings";
import {
  ensureNativeApi,
  onNativeApiServerCapabilitiesChange,
  readNativeApiServerCapability,
} from "../../nativeApi";
import { provisionGitHubProjectOnHost } from "../../lib/hosts/githubProjectCreation";
import {
  listHandoffModels,
  listHandoffProviders,
  refreshHandoffThread,
} from "../../lib/hosts/remoteThreadHandoff";
import { createOrRecoverProjectFromPath } from "../../lib/projectCreation";
import { deleteProjectFromClient } from "../../lib/projectDelete";
import { readExecutionContext } from "../../lib/hosts/executionContext";
import { createWorkspaceResourceRequester } from "../../lib/hosts/workspaceResources";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useSidebarThreadActions } from "../../hooks/useSidebarThreadActions";
import { resolveActivityThreadReadAt } from "../SidebarActivityView.logic";
import { useDiffRouteSearch } from "../../hooks/useDiffRouteSearch";
import {
  createSidebarThreadSummariesSelector,
  createSidebarDisplayThreadsSelector,
} from "../../storeSelectors";
import { useSplitViewStore, selectSplitView } from "../../splitViewStore";
import { usePinnedProjectsStore } from "../../pinnedProjectsStore";
import { dispatchThreadRename } from "../../lib/threadRename";
import { newCommandId } from "../../lib/utils";
import { useStore } from "../../store";
import { useComposerDraftStore } from "../../composerDraftStore";
import { composerThreadDraftIsPending } from "../../composerDraftDomain";
import { rawSocketUrl } from "../../wsTransport";
import { readDesktopZoomFactor, subscribeDesktopZoomFactor } from "../../lib/desktopZoom";
import { readDesktopWindowTranslucency } from "../../lib/desktopWindowTranslucency";
import { createWorkspaceChat, openWorkspaceTerminal } from "../../lib/hosts/workspaceCommands";
import { addWsTransportStateListener, type WsTransportState } from "../../wsTransportEvents";
import {
  OPEN_CREATE_PROJECT_EVENT,
  isWorkspacePath,
  readWorkspaceFrame,
  workspaceRoute,
  type WorkspaceFrameElement,
  type WorkspaceConnectionRecovery,
  type WorkspaceMateNotice,
  type WorkspaceNavigation,
  type WorkspaceSidebarActions,
} from "../../lib/hosts/workspaceFrame";
import {
  readWorkspaceSessions,
  restoreConnectedWorkspaces,
  subscribeWorkspaceSessions,
  removeWorkspaceSession,
  updateWorkspaceSession,
  useWorkspaceSessions,
  type WorkspaceSession,
} from "../../lib/hosts/workspaceSessions";
import { recoverBeforeLocalEscape } from "../../lib/hosts/executionSwitch";
import { reconnectWorkspaceComputer } from "../../lib/hosts/workspaceReconnect";
import { isHomeChatContainerProject } from "../../lib/chatProjects";
import { isGroupContainerProject } from "../../lib/groupProjects";
import { useWorkspacePathsStore } from "../../workspacePathsStore";
import { useTerminalStateStore } from "../../terminalStateStore";
import { useSidebar } from "../ui/sidebar";
import { modelPickerShortcutRowIndex } from "../chat/ComposerModelPicker.logic";
import { t } from "~/i18n";
import { CHAT_RECAPS_ON, MATES_ON } from "~/betaFeatures";
import {
  markAllChatRecapsRead,
  markChatRecapsRead,
  replyToChat,
} from "~/chatRecaps/chatRecapsStore";
import { useFrameChatRecaps } from "~/chatRecaps/frameChatRecaps";
import { useMateEditor } from "~/components/mates/editor/mateEditorStore";
import { useFrameMateSummaries } from "~/mates/mateSummaries";
import {
  type MatesNotify,
  askToRemoveMate,
  setMatePinned,
  setMateUnread,
  stopMates,
} from "~/mates/matesActions";
import { mateById } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

/**
 * Sends a project pin change while it is marked pending. A failed write restores the
 * local pin to the server's value and rethrows; the pending mark clears either way.
 */
async function persistProjectPin(
  projectId: ProjectId,
  isPinned: boolean,
  pins: ReturnType<typeof usePinnedProjectsStore.getState>,
  pending: Map<ProjectId, boolean>,
): Promise<void> {
  pending.set(projectId, isPinned);
  try {
    await ensureNativeApi().orchestration.dispatchCommand({
      type: "project.meta.update",
      commandId: newCommandId(),
      projectId,
      isPinned,
    });
  } catch (error) {
    if (useStore.getState().projects.find((project) => project.id === projectId)?.isPinned === true)
      pins.pinProject(projectId);
    else pins.unpinProject(projectId);
    throw error;
  } finally {
    pending.delete(projectId);
  }
}

/** Runs a mate action here and hands its toasts back to the window that asked: this frame may
 * be hidden behind another page. */
async function collectMateNotices(
  run: (notify: MatesNotify) => Promise<void>,
): Promise<WorkspaceMateNotice[]> {
  const notices: WorkspaceMateNotice[] = [];
  await run((notice) => notices.push(notice));
  return notices;
}

function hasUnsentProjectDraft(projectId: ProjectId): boolean {
  const drafts = useComposerDraftStore.getState();
  return Object.entries(drafts.draftThreadsByThreadId).some(([threadId, thread]) => {
    const draft = drafts.draftsByThreadId[ThreadId.makeUnsafe(threadId)];
    return (
      thread.projectId === projectId && draft !== undefined && composerThreadDraftIsPending(draft)
    );
  });
}

function selection(
  href = appHistory.location.href,
): { environmentId: string; path: string } | null {
  const [pathname, search = ""] = href.split("?");
  if (pathname !== "/remote") return null;
  const params = new URLSearchParams(search);
  const environmentId = params.get("environment");
  const path = params.get("path") ?? "/";
  return environmentId && isWorkspacePath(path) ? { environmentId, path } : null;
}

function WorkspacePanel({
  session,
  active,
  path,
  newLocalChat,
}: {
  session: WorkspaceSession;
  active: boolean;
  path: string;
  newLocalChat: () => Promise<string>;
}) {
  const environmentId = session.host.executionScope.environmentId;
  const host = session.host;
  const keybindingsQuery = useQuery({
    ...serverConfigQueryOptions(),
    select: (config) => config.keybindings,
  });
  const spacesEnabled = useSpacesEnabled();
  const spacesEnabledRef = useRef(spacesEnabled);
  useLayoutEffect(() => {
    spacesEnabledRef.current = spacesEnabled;
  }, [spacesEnabled]);
  const keybindingsRef = useRef(keybindingsQuery.data);
  const keybindingsListeners = useRef(new Set<() => void>());
  const keybindingsBridge = useMemo(
    () => ({
      read: () => keybindingsRef.current,
      subscribe: (listener: () => void) => {
        keybindingsListeners.current.add(listener);
        return () => {
          keybindingsListeners.current.delete(listener);
        };
      },
    }),
    [],
  );
  useLayoutEffect(() => {
    keybindingsRef.current = keybindingsQuery.data;
    for (const listener of keybindingsListeners.current) listener();
  }, [keybindingsQuery.data]);
  const sidebar = useSidebar();
  const sidebarRef = useRef(sidebar);
  const sidebarListeners = useRef(new Set<() => void>());
  const sidebarBridge = useMemo(
    () => ({
      read: () => sidebarRef.current,
      subscribe: (listener: () => void) => {
        sidebarListeners.current.add(listener);
        return () => {
          sidebarListeners.current.delete(listener);
        };
      },
    }),
    [],
  );
  useLayoutEffect(() => {
    sidebarRef.current = sidebar;
    for (const listener of sidebarListeners.current) listener();
  }, [sidebar]);
  const frameRef = useRef<WorkspaceFrameElement | null>(null);
  const connectionRecovery = useRef<WorkspaceConnectionRecovery | null>(null);
  const resourceLifetime = useRef<AbortController | null>(null);
  const bind = useCallback(
    (frame: WorkspaceFrameElement | null) => {
      connectionRecovery.current?.dispose();
      connectionRecovery.current = null;
      resourceLifetime.current?.abort();
      resourceLifetime.current = null;
      const previous = frameRef.current;
      if (previous) delete previous.synaraWorkspace;
      frameRef.current = frame;
      if (!frame) return;
      const lifetime = new AbortController();
      resourceLifetime.current = lifetime;
      // Same-origin application code only. No repository HTML is ever loaded in this frame.
      frame.synaraWorkspace = {
        host,
        registerConnectionRecovery: (recovery) => {
          const ownsFrame = () =>
            frameRef.current === frame &&
            readWorkspaceSessions().some((entry) => entry.host === host);
          if (!ownsFrame()) {
            recovery.dispose();
            return () => {};
          }
          connectionRecovery.current = recovery;
          updateWorkspaceSession(environmentId, {
            resumeConnection: (options) => {
              if (ownsFrame() && connectionRecovery.current === recovery) recovery.resume(options);
            },
          });
          return () => {
            if (connectionRecovery.current !== recovery) return;
            connectionRecovery.current = null;
            if (ownsFrame()) updateWorkspaceSession(environmentId, { resumeConnection: undefined });
          };
        },
        controller: {
          desktop: isElectron,
          ...(isElectron
            ? {
                requestResource: createWorkspaceResourceRequester({
                  environmentId: EnvironmentId.makeUnsafe(host.executionScope.environmentId),
                  isAvailable: () =>
                    frameRef.current === frame &&
                    readWorkspaceSessions().some((entry) => entry.host === host),
                  subscribe: subscribeWorkspaceSessions,
                  resourceUrl: (reference) =>
                    window.desktopBridge?.remoteResourceUrl?.(host.hostId, reference) ?? null,
                  fetch: window.fetch.bind(window),
                  signal: lifetime.signal,
                }),
              }
            : {}),
          presentation: {
            readWindowTranslucency: readDesktopWindowTranslucency,
            readZoomFactor: readDesktopZoomFactor,
            subscribeZoomFactor: subscribeDesktopZoomFactor,
            readCustomTitleBarState: () => window.desktopBridge?.customTitleBar?.getState(),
          },
          keybindings: keybindingsBridge,
          environment: readExecutionContext()!.controller,
          sidebar: sidebarBridge,
          sessions: readWorkspaceSessions,
          subscribe: subscribeWorkspaceSessions,
          newChat: newLocalChat,
          reconnect: reconnectWorkspaceComputer,
          createProject: () => window.dispatchEvent(new Event(OPEN_CREATE_PROJECT_EVENT)),
          prepareAutomation: prepareWorkspaceAutomation,
          navigate: (path) => {
            if (isWorkspacePath(path)) appHistory.push(path);
          },
          sidebarKeydown: (event, context, modelPickerActive) => {
            if (
              frameRef.current !== frame ||
              selection()?.environmentId !== environmentId ||
              !readWorkspaceSessions().some((entry) => entry.host === host)
            )
              return false;
            const keybindings = keybindingsRef.current;
            if (!keybindings) return false;
            const command = resolveShortcutCommand(event, keybindings, { context });
            if (
              modelPickerActive &&
              (modelPickerShortcutRowIndex(event) !== null ||
                threadJumpIndexFromCommand(command ?? "") !== null)
            )
              return false;
            const isSidebarNavigationCommand =
              command === "sidebar.search" ||
              command === "sidebar.importThread" ||
              command === "sidebar.activity" ||
              command === "sidebar.addProject" ||
              command === "settings.usage" ||
              (spacesEnabledRef.current &&
                (command === "space.previous" ||
                  command === "space.next" ||
                  spaceJumpIndexFromCommand(command ?? "") !== null)) ||
              command === "chat.visible.next" ||
              command === "chat.visible.previous" ||
              threadJumpIndexFromCommand(command ?? "") !== null;
            if (
              !isSidebarNavigationCommand &&
              (modelPickerActive || !["Meta", "Control", "Alt", "Shift"].includes(event.key))
            )
              return false;
            const forwarded = new KeyboardEvent("keydown", event);
            Object.defineProperty(forwarded, "workspaceShortcutContext", { value: context });
            window.dispatchEvent(forwarded);
            return forwarded.defaultPrevented;
          },
          sidebarKeyup: (event, context) => {
            if (
              frameRef.current !== frame ||
              selection()?.environmentId !== environmentId ||
              !readWorkspaceSessions().some((entry) => entry.host === host)
            )
              return;
            const forwarded = new KeyboardEvent("keyup", event);
            Object.defineProperty(forwarded, "workspaceShortcutContext", { value: context });
            window.dispatchEvent(forwarded);
          },
        },
        controllerWsUrl: rawSocketUrl(null),
        publish: (summary) => {
          if (frameRef.current !== frame) return;
          const previousPath = readWorkspaceSessions().find((entry) => entry.host === host)?.summary
            ?.path;
          updateWorkspaceSession(environmentId, { summary });
          const current = selection();
          if (
            previousPath &&
            previousPath !== summary.path &&
            current?.environmentId === environmentId &&
            current.path !== summary.path
          )
            appHistory.push(workspaceRoute(environmentId, summary.path));
        },
        ready: (navigation) => {
          if (frameRef.current !== frame) return;
          updateWorkspaceSession(environmentId, {
            navigation: navigation ?? undefined,
            error: undefined,
          });
          const current = selection();
          if (navigation && current?.environmentId === environmentId)
            navigation.navigate(current.path);
        },
        fail: (error) => {
          if (frameRef.current === frame)
            updateWorkspaceSession(environmentId, { error, navigation: undefined });
        },
        close: () => {
          removeWorkspaceSession(host.hostId);
          if (selection()?.environmentId === environmentId) appHistory.push("/");
        },
      };
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      if (url.protocol === "http:" || url.protocol === "https:") url.pathname = "/";
      frame.src = url.toString();
    },
    [environmentId, host, keybindingsBridge, newLocalChat, sidebarBridge],
  );

  const navigate = session.navigation?.navigate;
  useEffect(() => {
    if (active) navigate?.(path);
  }, [active, path, navigate]);

  return (
    <section
      hidden={!active}
      className={active ? "absolute inset-0 z-10 flex min-h-0 flex-col" : "hidden"}
      aria-label={`Workspace on ${host.hostName}`}
    >
      <iframe
        ref={bind}
        title={`Synara workspace on ${host.hostName}`}
        className="min-h-0 w-full flex-1 border-0"
        allow="clipboard-read; clipboard-write"
        // The bundled app needs its own storage and scripts. This isolates state, not security principals.
        // eslint-disable-next-line react/iframe-missing-sandbox
        sandbox="allow-same-origin allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
      />
    </section>
  );
}

const subscribeWithoutFrame = () => () => {};
const readWithoutFrame = () => null;

/** Only shell controls cross this bridge; execution state remains owned by the frame. */
export function useWorkspaceSidebarControls() {
  const sidebar = readWorkspaceFrame()?.controller.sidebar;
  return useSyncExternalStore(
    sidebar?.subscribe ?? subscribeWithoutFrame,
    sidebar?.read ?? readWithoutFrame,
    readWithoutFrame,
  );
}

/** Each connected execution owns a permanent realm: async callbacks cannot change destinations. */
export function WorkspacePanels() {
  const sessions = useWorkspaceSessions();
  const controller =
    !readWorkspaceFrame() &&
    readExecutionContext()?.controller.capabilities.remoteConnections === true;
  const account = useQuery({ ...accountStatusQueryOptions(), enabled: controller });
  const connections = useQuery({
    ...connectionsQueryOptions(),
    enabled: controller && account.data?.state === "signed-in",
  });
  // A successful poll can advance frame retries even when React Query reuses the payload.
  useEffect(() => {
    if (controller && account.data && connections.data)
      restoreConnectedWorkspaces(connections.data, account.data);
  }, [controller, account.data, connections.data, connections.dataUpdatedAt]);
  const { handleNewChat } = useHandleNewChat();
  const localChatRef = useRef(handleNewChat);
  useLayoutEffect(() => {
    localChatRef.current = handleNewChat;
  });
  const newLocalChat = useCallback(async () => {
    const result = await localChatRef.current();
    if (!result.ok) throw new Error(result.error);
    if (!result.threadId) throw new Error("The local computer is not ready.");
    return `/${result.threadId}`;
  }, []);
  const href = useLocation({ select: (location) => location.href });
  if (readWorkspaceFrame()) return null;
  const selected = selection(href);
  return sessions.map((session) => {
    const environmentId = session.host.executionScope.environmentId;
    return (
      <WorkspacePanel
        key={JSON.stringify([
          session.host.hostId,
          session.host.executionScope,
          session.frameGeneration ?? 0,
        ])}
        session={session}
        newLocalChat={newLocalChat}
        active={selected?.environmentId === environmentId}
        path={selected?.environmentId === environmentId ? selected.path : "/"}
      />
    );
  });
}

const readGitHubProvisioningCapability = () =>
  readNativeApiServerCapability(WS_GITHUB_PROJECT_PROVISIONING_CAPABILITY);
const readServerGitHubProvisioningCapability = () => false;
const readFolderCreationCapability = () =>
  readNativeApiServerCapability(WS_FILESYSTEM_CREATE_FOLDER_CAPABILITY);

/** Runs inside the host's own router, stores, query client, event router, and transport. */
export function WorkspaceFrameNavigation() {
  const frame = readWorkspaceFrame();
  const githubProvisioningAvailable = useSyncExternalStore(
    onNativeApiServerCapabilitiesChange,
    readGitHubProvisioningCapability,
    readServerGitHubProvisioningCapability,
  );
  const folderCreationAvailable = useSyncExternalStore(
    onNativeApiServerCapabilitiesChange,
    readFolderCreationCapability,
    readServerGitHubProvisioningCapability,
  );
  const { data: automationData } = useAutomationList();
  const mates = useFrameMateSummaries();
  const chatRecaps = useFrameChatRecaps();
  const automations = useMemo(() => {
    const latestRuns = new Map<string, AutomationRun>();
    for (const run of automationData?.runs ?? []) {
      const previous = latestRuns.get(run.automationId);
      if (!previous || run.scheduledFor > previous.scheduledFor)
        latestRuns.set(run.automationId, run);
    }
    return automationData?.definitions.map((definition) => {
      const latestRun = latestRuns.get(definition.id) ?? null;
      return {
        id: definition.id,
        projectId: definition.projectId,
        name: definition.name,
        enabled: definition.enabled,
        detail: [
          formatCadenceLong(definition.schedule),
          latestRun ? runStatusLabel(latestRun.status) : null,
        ]
          .filter(Boolean)
          .join(" · "),
        unread: hasUnreadResult(latestRun),
      };
    });
  }, [automationData]);
  const projects = useStore((state) => state.projects);
  const shell = useStore((state) => state.sidebarThreadSummaryById);
  const hydrated = useStore((state) => state.threadsHydrated);
  const drafts = useComposerDraftStore((state) => state.draftThreadsByThreadId);
  const paths = useWorkspacePathsStore();
  const terminalStates = useTerminalStateStore((state) => state.terminalStateByThreadId);
  const path = useLocation({ select: (location) => location.href });
  const { handleNewThread: newChat } = useHandleNewThread();
  const { handleNewChat } = useHandleNewChat();
  const { settings } = useAppSettings();
  const routeThreadId = useParams({
    strict: false,
    select: (params) => (params.threadId ? ThreadId.makeUnsafe(params.threadId) : null),
  });
  const routeSearch = useDiffRouteSearch();
  const activeSplitView = useSplitViewStore(
    useMemo(() => selectSplitView(routeSearch.splitViewId ?? null), [routeSearch.splitViewId]),
  );
  const clearTerminalState = useTerminalStateStore((store) => store.clearTerminalState);
  const sidebarThreads = useStore(useMemo(() => createSidebarThreadSummariesSelector(), []));
  const sidebarTreeThreads = useStore(
    useMemo(
      () =>
        createSidebarDisplayThreadsSelector({
          hideAutomationRunThreads: !settings.showAutomationRunThreads,
        }),
      [settings.showAutomationRunThreads],
    ),
  );
  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project] as const)),
    [projects],
  );
  const threadActions = useSidebarThreadActions({
    activeSplitView,
    appSettings: settings,
    clearTerminalState,
    handleNewChat,
    projectById,
    routeSplitViewId: routeSearch.splitViewId ?? null,
    routeThreadId,
    sidebarThreads,
    sidebarTreeThreads,
    sidebarThreadSummaryById: shell,
    threadsHydrated: hydrated,
  });
  const threadActionsRef = useRef(threadActions);
  const projectPinPending = useRef(new Map<ProjectId, boolean>());
  const persistedProjectPins = usePinnedProjectsStore((store) => store.pinnedProjectIds);
  const pinnedProjectIds = useMemo(
    () =>
      derivePinnedProjectIdsForSidebar({
        projects: projects.filter((project) => project.kind === "project"),
        persistedPinnedProjectIds: persistedProjectPins,
        optimisticPinnedStateByProjectId: new Map<ProjectId, boolean>(),
      }),
    [projects, persistedProjectPins],
  );
  useEffect(() => {
    if (hydrated)
      usePinnedProjectsStore
        .getState()
        .prunePinnedProjects(
          projects.filter((project) => project.kind === "project").map((project) => project.id),
        );
  }, [hydrated, projects]);
  const homeChatRef = useRef(handleNewChat);
  const settingsRef = useRef(settings);
  const newChatRef = useRef(newChat);
  const projectAdditionLockRef = useRef(false);
  const [state, setState] = useState<WsTransportState>("connecting");
  const [remoteThreadHandoff, setRemoteThreadHandoff] = useState(false);
  const stateRef = useRef(state);
  // Latest values for the frame's bridge callbacks, published after each commit.
  useLayoutEffect(() => {
    threadActionsRef.current = threadActions;
    homeChatRef.current = handleNewChat;
    settingsRef.current = settings;
    newChatRef.current = newChat;
    stateRef.current = state;
  });
  useEffect(() => addWsTransportStateListener(setState, { replayCurrent: true }), []);
  useEffect(
    () =>
      onNativeApiServerCapabilitiesChange(
        () =>
          setRemoteThreadHandoff(readNativeApiServerCapability(REMOTE_THREAD_HANDOFF_CAPABILITY)),
        { replayCurrent: true },
      ),
    [],
  );
  useEffect(() => {
    if (!frame || !hydrated) return;
    const available = () =>
      readWorkspaceFrame() === frame &&
      stateRef.current === "open" &&
      frame.controller
        .sessions()
        .some(
          (session) =>
            session.host === frame.host &&
            session.navigation === navigation &&
            !session.error &&
            session.summary?.state === "open",
        );
    const actions = () => {
      if (!available())
        throw new Error("This computer is no longer available. Reconnect before making changes.");
      const owner: WorkspaceSidebarActions = {
        renameThread: async (threadId, title) => {
          const thread = useStore.getState().sidebarThreadSummaryById[threadId];
          if (!thread || thread.archivedAt) throw new Error("This chat is no longer available.");
          await dispatchThreadRename({
            threadId,
            newTitle: title,
            unchangedTitles: [thread.title],
          });
        },
        setThreadPinned: threadActionsRef.current.setThreadPinned,
        setThreadSettled: async (threadId, isSettled) => {
          const store = useStore.getState();
          const thread = store.sidebarThreadSummaryById[threadId];
          if (!thread || thread.archivedAt) throw new Error("This chat is no longer available.");
          if (isSettled) store.markThreadVisited(threadId, resolveActivityThreadReadAt(thread));
          return threadActionsRef.current.setThreadSettled(threadId, isSettled);
        },
        returnSnoozedThread: async (threadId) => {
          const thread = useStore.getState().sidebarThreadSummaryById[threadId];
          if (!thread || thread.archivedAt) throw new Error("This chat is no longer available.");
          const confirmed = await threadActionsRef.current.setThreadSnoozedUntil(threadId, null);
          if (!confirmed) throw new Error("Could not return this chat from snoozed. Try again.");
        },
        archiveThread: threadActionsRef.current.confirmAndArchiveThread,
        renameProject: (projectId, name) =>
          useStore.getState().renameProjectLocally(projectId, name.trim() || null),
        setProjectPinned: async (projectId, isPinned) => {
          if (projectPinPending.current.has(projectId))
            throw new Error("This project's pin is still updating. Try again.");
          const pins = usePinnedProjectsStore.getState();
          const pinnedIds = derivePinnedProjectIdsForSidebar({
            projects: useStore.getState().projects.filter((project) => project.kind === "project"),
            persistedPinnedProjectIds: pins.pinnedProjectIds,
            optimisticPinnedStateByProjectId: projectPinPending.current,
          });
          if (isPinned && !pinnedIds.includes(projectId) && pinnedIds.length >= MAX_PINNED_PROJECTS)
            throw new Error(`You can pin up to ${MAX_PINNED_PROJECTS} projects.`);
          if (isPinned && !pins.pinProject(projectId))
            throw new Error(`You can pin up to ${MAX_PINNED_PROJECTS} projects.`);
          if (!isPinned) pins.unpinProject(projectId);
          await persistProjectPin(projectId, isPinned, pins, projectPinPending.current);
        },
      };
      return owner;
    };
    const threadExists = (threadId: ThreadId) => {
      if (!useStore.getState().sidebarThreadSummaryById[threadId])
        throw new Error("This chat is no longer available on this computer.");
      return actions();
    };
    const projectExists = (projectId: ProjectId) => {
      if (!useStore.getState().projects.some((project) => project.id === projectId))
        throw new Error("This project is no longer available on this computer.");
      return actions();
    };
    const mateOnThisComputer = (mateId: string) => {
      if (!available())
        throw new Error("This computer is no longer available. Reconnect before making changes.");
      const mate = mateById(useMatesStore.getState().data, mateId);
      if (!mate) throw new Error("This mate is no longer on this computer.");
      return mate;
    };
    const navigation: WorkspaceNavigation = {
      handoffDestination: {
        providers: async (projectId) => {
          projectExists(projectId);
          const providers = await listHandoffProviders();
          projectExists(projectId);
          return providers;
        },
        models: async (projectId, provider) => {
          projectExists(projectId);
          const project = useStore.getState().projects.find((item) => item.id === projectId)!;
          const models = await listHandoffModels(project.cwd, provider);
          projectExists(projectId);
          return models;
        },
        hasThread: (projectId, threadId) =>
          refreshHandoffThread(projectId, threadId, () => {
            projectExists(projectId);
          }),
      },
      ...(CHAT_RECAPS_ON
        ? {
            chatRecaps: {
              markRead: async (threadIds) => {
                if (!available())
                  throw new Error("This computer is no longer available. Reconnect and try again.");
                await markChatRecapsRead(threadIds);
              },
              markAllRead: async () => {
                if (!available())
                  throw new Error("This computer is no longer available. Reconnect and try again.");
                await markAllChatRecapsRead();
              },
              reply: async (threadId, text) => {
                if (!available())
                  throw new Error("This computer is no longer available. Reconnect and try again.");
                await replyToChat(threadId, text);
              },
            },
          }
        : {}),
      ...(MATES_ON
        ? {
            mates: {
              setPinned: (mateId, pinned) =>
                collectMateNotices((notify) =>
                  setMatePinned(mateOnThisComputer(mateId), pinned, notify),
                ),
              setUnread: (mateId, unread) =>
                collectMateNotices((notify) =>
                  setMateUnread(mateOnThisComputer(mateId), unread, notify),
                ),
              stop: (mateId) =>
                collectMateNotices((notify) => stopMates(mateOnThisComputer(mateId), notify)),
              edit: (mateId) => useMateEditor.getState().openEdit(mateOnThisComputer(mateId).id),
              remove: (mateId) => askToRemoveMate(mateOnThisComputer(mateId)),
            },
          }
        : {}),
      prepareAutomation: (draft) => {
        actions();
        return prepareWorkspaceAutomation(draft);
      },
      sidebar: {
        renameThread: (threadId, title) => threadExists(threadId).renameThread(threadId, title),
        setThreadPinned: (threadId, isPinned) =>
          threadExists(threadId).setThreadPinned(threadId, isPinned),
        setThreadSettled: (threadId, isSettled) =>
          threadExists(threadId).setThreadSettled(threadId, isSettled),
        returnSnoozedThread: (threadId) => threadExists(threadId).returnSnoozedThread(threadId),
        archiveThread: (threadId) => threadExists(threadId).archiveThread(threadId, available),
        renameProject: (projectId, name) => projectExists(projectId).renameProject(projectId, name),
        setProjectPinned: (projectId, isPinned) =>
          projectExists(projectId).setProjectPinned(projectId, isPinned),
        removeEmptyProject: async (projectId) => {
          if (!available())
            throw new Error(
              "This computer is no longer available. Reconnect before making changes.",
            );
          const store = useStore.getState();
          if (
            !store.projects.some(
              (project) => project.id === projectId && project.kind === "project",
            )
          )
            throw new Error("This project is no longer available on this computer.");
          if (
            Object.values(store.sidebarThreadSummaryById).some(
              (thread) => thread.projectId === projectId,
            ) ||
            hasUnsentProjectDraft(projectId)
          )
            throw new Error("Only projects without chats or unsent drafts can be removed.");

          // The owner server rechecks persisted chats, including any created
          // while the confirmation was open. Never cascade thread deletion.
          await deleteProjectFromClient({
            api: ensureNativeApi().orchestration,
            projectId,
            removeDeletedProjectFromClientState: store.removeDeletedProjectFromClientState,
          });
          if (!hasUnsentProjectDraft(projectId)) {
            useComposerDraftStore.getState().clearProjectDraftThreads(projectId);
          }
        },
      },
      navigate: (next) => {
        if (isWorkspacePath(next) && next !== appHistory.location.href) appHistory.replace(next);
      },
      ...(folderCreationAvailable
        ? ({
            createFolder: (input) => {
              if (!available()) throw new Error(t("workspace:createFolderComputerUnavailable"));
              return ensureNativeApi().filesystem.createFolder(input);
            },
          } satisfies Pick<WorkspaceNavigation, "createFolder">)
        : {}),
      browseFolders: (input) => ensureNativeApi().filesystem.browse(input),
      createProject: (input) =>
        runExclusiveProjectAddition(projectAdditionLockRef, async () => {
          const api = ensureNativeApi();
          const result = await createOrRecoverProjectFromPath({
            api,
            ...input,
            spaceId: null,
            newChatDefault: resolveNewChatDefault(settingsRef.current),
            loadSnapshot: () => api.orchestration.getShellSnapshot(),
          });
          if (result.snapshot) useStore.getState().syncServerShellSnapshot(result.snapshot);
          if (!result.project)
            throw new Error(
              "The project was added, but is still syncing. Reopen it from the sidebar.",
            );
          const id = await newChatRef.current(result.projectId);
          if (!id)
            throw new Error(
              "The project was added, but its chat could not be opened. Reopen it from the sidebar.",
            );
          return { projectId: result.projectId, path: `/${id}`, created: result.created };
        }),
      ...(githubProvisioningAvailable
        ? ({
            cloneGitHubProject: (input, options) =>
              runExclusiveProjectAddition(projectAdditionLockRef, () =>
                provisionGitHubProjectOnHost({
                  api: ensureNativeApi(),
                  input,
                  ...options,
                  available,
                  syncSnapshot: (snapshot) => useStore.getState().syncServerShellSnapshot(snapshot),
                  openProject: (projectId, signal) =>
                    navigation.openProject(projectId, { signal, deferNavigation: true }),
                }),
              ),
          } satisfies Pick<WorkspaceNavigation, "cloneGitHubProject">)
        : {}),
      newChat: async (projectId) => {
        if (!projectId) {
          const result = await homeChatRef.current();
          if (!result.ok) throw new Error(result.error);
          if (!result.threadId) throw new Error("This computer is not ready to create a chat.");
          return `/${result.threadId}`;
        }
        const id = await newChatRef.current(ProjectId.makeUnsafe(projectId));
        if (!id) throw new Error("The project is not ready to create a chat.");
        return `/${id}`;
      },
      createChat: (command) => {
        actions();
        return createWorkspaceChat(command, available);
      },
      openTerminal: () => {
        actions();
        openWorkspaceTerminal();
      },
      openProject: async (projectId, options) => {
        options?.signal.throwIfAborted();
        if (!available()) throw new Error(t("git:cloneConnectionChanged"));
        const store = useStore.getState();
        if (!store.projects.some((project) => project.id === projectId))
          throw new Error("This checkout is no longer available on this computer.");
        const thread = Object.values(store.sidebarThreadSummaryById)
          .filter((item) => item.projectId === projectId && !item.archivedAt)
          .toSorted((a, b) =>
            (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt),
          )[0];
        if (thread) return `/${thread.id}`;
        const id = await newChatRef.current(ProjectId.makeUnsafe(projectId), undefined, options);
        options?.signal.throwIfAborted();
        if (!id) throw new Error("This project is not ready.");
        return `/${id}`;
      },
      recover: recoverBeforeLocalEscape,
    };
    frame.ready(navigation);
    return () => frame.ready(null);
  }, [folderCreationAvailable, frame, githubProvisioningAvailable, hydrated]);
  useEffect(() => {
    if (!frame || !hydrated) return;
    const allThreads = Object.values(shell ?? {});
    const projectsWithThreads = new Set(allThreads.map((thread) => thread.projectId));
    const threads = allThreads
      .filter((thread) => !thread.archivedAt)
      // oxlint-disable-next-line no-map-spread -- Preserve the owner store's immutable summaries.
      .map((thread) => ({
        ...thread,
        isPinned: threadActions.pinnedThreadIdSet.has(thread.id),
        ...(threadActions.settledOverrideByThreadId.has(thread.id)
          ? { settledOverride: threadActions.settledOverrideByThreadId.get(thread.id)! }
          : {}),
        terminalEntryPoint: terminalStates[thread.id]?.entryPoint === "terminal",
        status: resolveThreadStatusPill({
          thread,
          hasPendingApprovals: thread.hasPendingApprovals,
          hasPendingUserInput: thread.hasPendingUserInput,
        }),
      }));
    const threadPath = path.split("?")[0]?.slice(1);
    const threadId = threadPath ? ThreadId.makeUnsafe(threadPath) : undefined;
    const activeProjectId = threadId
      ? (shell[threadId]?.projectId ?? drafts[threadId]?.projectId)
      : undefined;
    const pinnedProjectIdSet = new Set(pinnedProjectIds);
    frame.publish({
      ...(automations ? { automations } : {}),
      ...(mates ? { mates } : {}),
      ...(chatRecaps ? { chatRecaps } : {}),
      projects: projects.map((project) => ({
        id: project.id,
        kind: project.kind,
        name: project.name,
        cwd: project.cwd,
        defaultModelSelection: project.defaultModelSelection,
        ...(project.appearance !== undefined ? { appearance: project.appearance } : {}),
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        isPinned: pinnedProjectIdSet.has(project.id),
        hasThreads: projectsWithThreads.has(project.id),
        section: isHomeChatContainerProject(project, paths)
          ? "chats"
          : isGroupContainerProject(project, paths)
            ? "studio"
            : "projects",
      })),
      ...(activeProjectId ? { activeProjectId } : {}),
      threads,
      path,
      remoteThreadHandoff,
      state,
    });
  }, [
    automations,
    mates,
    chatRecaps,
    drafts,
    frame,
    hydrated,
    path,
    paths,
    projects,
    remoteThreadHandoff,
    pinnedProjectIds,
    shell,
    state,
    terminalStates,
    threadActions.pinnedThreadIdSet,
    threadActions.settledOverrideByThreadId,
  ]);
  return null;
}
