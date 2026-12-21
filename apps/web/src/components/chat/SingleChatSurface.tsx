import type { FileDiffMetadata } from "@pierre/diffs/react";
import { isWorkspaceRelativePathSafe } from "@synara/shared/path";
import type { ProjectId, ResolvedKeybindingsConfig, ThreadId, TurnId } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { flushWorkspaceEditors } from "~/lib/workspaceEditorSession";
import { useNavigate } from "@tanstack/react-router";
import {
  lazy,
  type ReactNode,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { EditorLeaveGuard } from "../EditorWorkspaceView";

import {
  closeDockTerminalPane,
  toggleDockTerminalPane,
} from "../../hooks/useTerminalSurfaceController";
import { useAppSettings } from "../../appSettings";
import { useComposerDraftStore } from "../../composerDraftStore";
import type { DiffRouteSearch } from "../../diffRouteSearch";
import { stripDiffSearchParams } from "../../diffRouteSearch";
import { readEditorViewState, storeEditorViewState } from "../../editorViewState";
import { useBrowserPanelDesktopBridge } from "../../hooks/useBrowserPanelDesktopBridge";
import { useDockPaneRuntimeActivation } from "../../hooks/useDockPaneRuntimeActivation";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useDevicePaneOpenRequests } from "../../hooks/useDeviceEventBridge";
import { useDeviceSupport } from "../../hooks/useDeviceSupport";
import { useRepoDiffTotals } from "../../hooks/useRepoDiffTotals";
import { readNativeApi } from "../../nativeApi";
import {
  addChatFileComment,
  appendChatFileReference,
  appendComposerPromptText,
  buildWhyLinesPrompt,
  type ChatFileReference,
} from "../../lib/chatReferences";
import { EDITOR_CHAT_PANE_SCOPE_ID, SINGLE_CHAT_PANE_SCOPE_ID } from "../../lib/chatPaneScope";
import type { DockPaneRuntimeMode } from "../../lib/dockPaneActivation";
import type { FileCommentSelection } from "../../lib/fileComments";
import type { DiffEditBaseRev, DiffFileEditRequest } from "../../lib/diffEditBaseRev";
import { editorCenterModeFamily, type EditorCenterMode } from "../../lib/editorCenterMode";
import { gitBranchesQueryOptions } from "../../lib/gitReactQuery";
import { canComposerHandlePanelWidth } from "../../lib/panelResize";
import { projectListDirectoriesQueryOptions } from "../../lib/projectReactQuery";
import { serverConfigQueryOptions } from "../../lib/serverReactQuery";
import { useSidechatShortcut } from "./useSidechatShortcut";
import { waitForSidechatCreator } from "../../lib/sidechatCreatorRegistry";
import { requestComposerFocus } from "../../composerFocusRequestStore";
import {
  prefetchWorkspaceFile,
  resolveDockFileOpenTarget,
  resolveWorkspaceDirectoryOpenTarget,
  resolveWorkspaceFileOpenTarget,
  WorkspaceFileOpenerContext,
  type WorkspaceFileOpener,
} from "../../lib/workspaceFileOpener";
import { showExternalFolderMenu } from "../../lib/externalFolderMenu";
import { requestExplorerReveal } from "../../explorerRevealRequestStore";
import { selectRightDockState, useRightDockStore } from "../../rightDockStore";
import {
  resolveActivePane,
  type RightDockPane,
  type RightDockPaneKind,
} from "../../rightDockStore.logic";
import {
  type SplitDirection,
  type SplitDropSide,
  type SplitViewPanePanelState,
  useSplitViewStore,
} from "../../splitViewStore";
import { useStore } from "../../store";
import { useWorkspacePathsStore } from "../../workspacePathsStore";
import {
  createProjectSelector,
  createSidebarThreadSummariesSelector,
  createSidechatSummariesForSourceSelector,
  createThreadWorkspaceMetadataSelector,
} from "../../storeSelectors";
import { sortThreadsForSidebar } from "../Sidebar.logic";
import {
  ChatMountLoader,
  DeferredChatView,
  LazyBrowserPanel,
  LazyDevicePanel,
  LazyDiffPanel,
  noopChatSurfaceAction,
} from "./ChatThreadSurfacePrimitives";
import { shouldRenderFloatingBrowserPanel } from "./floatingBrowserPanel.logic";
import { PanelStateMessage } from "./PanelStateMessage";
import { RightDock } from "./RightDock";
import { SidechatDockPane, useSidechatDockPanePruning } from "./SidechatDockPane";
import {
  buildRightDockPaneLabelOverrides,
  getRightDockPaneMeta,
  resolveRightDockLauncherItems,
} from "./rightDockPaneMeta";
import {
  CHAT_BACKGROUND_CLASS_NAME,
  CHAT_MAIN_CONTENT_SURFACE_CLASS_NAME,
  CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME,
  CHAT_ROUTE_INSET_SHELL_CLASS_NAME,
} from "./composerPickerStyles";
import { routeSingleDockPaneOpenRequest } from "./dockPaneOpenRequest";
import {
  canvasDockPaneIcons,
  openCanvasPaneForAgent,
  useCanvasPaneOpenRequests,
} from "../canvas/canvasPane";
import { useDesignCanvasAccess } from "../canvas/designCanvasAccess";
import {
  selectFloatingBrowserRequested,
  useFloatingBrowserRequestStore,
} from "./floatingBrowserRequestStore";
import { pullRequestDetailInputFromPane } from "../pullRequest/pullRequestDetail.logic";
import { usePullRequestPaneStateIcon } from "../pullRequest/usePullRequestPaneStateIcon";
import { ChatPaneBody, KeptChatPane } from "./ChatPaneKeepAlive";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import type { WorkspaceSearchPaletteMode } from "../WorkspaceSearchPalette";
import {
  collectParentDirectoryPaths,
  resolveFilePreviewWorkspaceRoot,
  resolveRoutePanelBootstrap,
  stripEditorViewSearchParams,
} from "../../routes/-chatThreadRoute.logic";
import { isShortcutDispatchSuspended, resolveShortcutCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";

const PullRequestDockPane = lazy(() => import("../pullRequest/PullRequestDockPane"));
const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const EditorWorkspaceView = lazy(() =>
  import("../EditorWorkspaceView").then((module) => ({
    default: module.EditorWorkspaceView,
  })),
);
const DockTerminalPane = lazy(() => import("./DockTerminalPane"));
const ArtifactDockPane = lazy(() => import("../artifacts/ArtifactDockPane"));
const CanvasDockPane = lazy(() => import("../canvas/CanvasDockPane"));
const GitPanel = lazy(() => import("./GitPanel"));
const DockExplorerPane = lazy(() =>
  import("./DockExplorerPane").then((module) => ({
    default: module.DockExplorerPane,
  })),
);
const DockFilePane = lazy(() =>
  import("./DockFilePane").then((module) => ({
    default: module.DockFilePane,
  })),
);
const FloatingBrowserPanel = lazy(() =>
  import("./FloatingBrowserPanel").then((module) => ({
    default: module.FloatingBrowserPanel,
  })),
);
const SubagentsDockPane = lazy(() =>
  import("./SubagentsDockPane").then((module) => ({
    default: module.SubagentsDockPane,
  })),
);
const BackgroundTasksDockPane = lazy(() =>
  import("./BackgroundTasksDockPane").then((module) => ({
    default: module.BackgroundTasksDockPane,
  })),
);
const CanvasDockPaneLocked = lazy(() =>
  import("../canvas/CanvasProLocked").then((module) => ({
    default: module.CanvasDockPaneLocked,
  })),
);
const WorkspaceSearchPalette = lazy(() =>
  import("../WorkspaceSearchPalette").then((module) => ({
    default: module.WorkspaceSearchPalette,
  })),
);

const DIFF_INLINE_DEFAULT_WIDTH = "max(28rem, calc(50vw - 8rem))";
const SINGLE_PANEL_MIN_WIDTH = 26 * 16;

const allowAnySplitDirection = (_direction: SplitDirection) => true;

function shouldAcceptDockWidth({
  nextWidth,
  wrapper,
}: {
  nextWidth: number;
  wrapper: HTMLElement;
}) {
  const previousSidebarWidth = wrapper.style.getPropertyValue("--sidebar-width");
  return canComposerHandlePanelWidth({
    nextWidth,
    // Dock sidechat panes mount their own composer forms, so the probe is scoped to the main composer.
    paneScopeId: SINGLE_CHAT_PANE_SCOPE_ID,
    applyWidth: (width) => {
      wrapper.style.setProperty("--sidebar-width", `${width}px`);
    },
    resetWidth: () => {
      if (previousSidebarWidth.length > 0) {
        wrapper.style.setProperty("--sidebar-width", previousSidebarWidth);
      } else {
        wrapper.style.removeProperty("--sidebar-width");
      }
    },
  });
}

function RightDockPanePlaceholder(props: { kind: RightDockPaneKind }) {
  const { t } = useTranslation();

  const { label } = getRightDockPaneMeta(props.kind, t);
  return (
    <PanelStateMessage>
      {label} {t("chat:panelIsComingSoon")}
    </PanelStateMessage>
  );
}

export function SingleChatSurface(props: {
  threadId: ThreadId;
  search: DiffRouteSearch;
  projectId: ProjectId | null;
}) {
  const { t } = useTranslation();

  const navigate = useNavigate();
  const createSplitView = useSplitViewStore((store) => store.createFromThread);
  const createSplitViewFromDrop = useSplitViewStore((store) => store.createFromDrop);
  const dockState = useRightDockStore(
    useMemo(() => selectRightDockState(props.threadId), [props.threadId]),
  );
  const openPane = useRightDockStore((store) => store.openPane);
  const toggleSingletonPane = useRightDockStore((store) => store.toggleSingletonPane);
  const closePane = useRightDockStore((store) => store.closePane);
  const removePane = useRightDockStore((store) => store.removePane);
  const movePane = useRightDockStore((store) => store.movePane);
  const setActivePane = useRightDockStore((store) => store.setActivePane);
  const setDockOpen = useRightDockStore((store) => store.setDockOpen);
  const updatePane = useRightDockStore((store) => store.updatePane);
  const activeProject = useStore(
    useMemo(() => createProjectSelector(props.projectId), [props.projectId]),
  );
  const threadWorkspaceMetadata = useStore(
    useMemo(() => createThreadWorkspaceMetadataSelector(props.threadId), [props.threadId]),
  );
  const draftThread = useComposerDraftStore(
    (store) => store.draftThreadsByThreadId[props.threadId] ?? null,
  );
  const isDraftThread = draftThread !== null;
  const workspaceRoot = resolveFilePreviewWorkspaceRoot({
    projectCwd: activeProject?.cwd ?? null,
    threadEnvMode: threadWorkspaceMetadata.envMode ?? draftThread?.envMode ?? null,
    threadWorktreePath: threadWorkspaceMetadata.worktreePath ?? draftThread?.worktreePath ?? null,
    threadWorkingDirectory:
      threadWorkspaceMetadata.workingDirectory ?? draftThread?.workingDirectory ?? null,
  });
  const homeDir = useWorkspacePathsStore((store) => store.homeDir);
  const dockGitRepositoryQuery = useQuery(gitBranchesQueryOptions(workspaceRoot));
  const hasGitRepository = dockGitRepositoryQuery.data?.isRepo === true;
  const dockDiffTotals = useRepoDiffTotals({
    gitCwd: workspaceRoot,
    isGitRepo: hasGitRepository,
  });
  const hasDeviceSupport = useDeviceSupport();
  const dockLauncherItems = resolveRightDockLauncherItems(
    {
      hasWorkspace: workspaceRoot !== null,
      hasGitRepository,
      hasReview: dockDiffTotals.fileCount > 0,
      hasDeviceSupport,
    },
    t,
  );
  const availableDockPaneKinds = dockLauncherItems.map(({ kind }) => kind);
  const projects = useStore((store) => store.projects);
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const { settings: appSettings } = useAppSettings();
  const { handleNewThread } = useHandleNewThread();
  const queryClient = useQueryClient();
  const lastAppliedRoutePanelSearchKeyRef = useRef<string | null>(null);
  const [editorExpandedDirectories, setEditorExpandedDirectories] = useState<ReadonlySet<string>>(
    () => new Set(readEditorViewState(props.threadId)?.expandedDirectories ?? []),
  );
  const [editorCenterMode, setEditorCenterMode] = useState<EditorCenterMode>(() =>
    props.search.editorFilePath
      ? "file"
      : (readEditorViewState(props.threadId)?.centerMode ?? "diff"),
  );
  const [editorEditTarget, setEditorEditTarget] = useState<{
    filePath: string;
    basePath: string | null;
    baseRev: DiffEditBaseRev;
    returnMode: "file" | "diff";
  } | null>(null);
  const editorViewStateThreadIdRef = useRef(props.threadId);
  useEffect(() => {
    if (editorViewStateThreadIdRef.current === props.threadId) {
      return;
    }
    editorViewStateThreadIdRef.current = props.threadId;
    const persisted = readEditorViewState(props.threadId);
    // Re-seeded asynchronously: both setters are user-mutable elsewhere, so deriving would mean stamping the thread key in each.
    const timer = window.setTimeout(() => {
      setEditorExpandedDirectories((current) => {
        const next = persisted?.expandedDirectories ?? [];
        return current.size === next.length && next.every((directory) => current.has(directory))
          ? current
          : new Set(next);
      });
      setEditorCenterMode(props.search.editorFilePath ? "file" : (persisted?.centerMode ?? "diff"));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [props.search.editorFilePath, props.threadId]);
  const editorViewActive = props.search.view === "editor";
  useEffect(() => {
    if (!editorViewActive) {
      return;
    }
    storeEditorViewState(props.threadId, {
      expandedDirectories: [...editorExpandedDirectories],
      centerMode: editorCenterModeFamily(editorCenterMode),
    });
  }, [editorCenterMode, editorExpandedDirectories, editorViewActive, props.threadId]);
  const [editorDiffPanelState, setEditorDiffPanelState] = useState<
    Pick<SplitViewPanePanelState, "panel" | "diffTurnId" | "diffFilePath">
  >({
    panel: "diff",
    diffTurnId: props.search.diffTurnId ?? null,
    diffFilePath: props.search.diffFilePath ?? null,
  });
  const [editorDiffFiles, setEditorDiffFiles] = useState<ReadonlyArray<FileDiffMetadata>>([]);
  const [editorDiffFilesLoading, setEditorDiffFilesLoading] = useState(false);
  const [editorDiffOptionsControl, setEditorDiffOptionsControl] = useState<ReactNode | null>(null);
  const [editorDiffVisibleFilePath, setEditorDiffVisibleFilePath] = useState<string | null>(null);
  const [searchPaletteOpen, setSearchPaletteOpenState] = useState(false);
  const [searchPaletteMounted, setSearchPaletteMounted] = useState(false);
  const setSearchPaletteOpen = useCallback((open: boolean) => {
    if (open) setSearchPaletteMounted(true);
    setSearchPaletteOpenState(open);
  }, []);
  const [searchPaletteMode, setSearchPaletteMode] = useState<WorkspaceSearchPaletteMode>("files");
  const floatingBrowserRequested = useFloatingBrowserRequestStore(
    useMemo(() => selectFloatingBrowserRequested(props.threadId), [props.threadId]),
  );
  const requestFloatingBrowser = useFloatingBrowserRequestStore((store) => store.request);
  const dismissFloatingBrowserForThread = useFloatingBrowserRequestStore((store) => store.dismiss);
  const dismissFloatingBrowser = useCallback(() => {
    dismissFloatingBrowserForThread(props.threadId);
  }, [dismissFloatingBrowserForThread, props.threadId]);

  const activePane = resolveActivePane(dockState);
  const floatingBrowserVisible = shouldRenderFloatingBrowserPanel({
    hostThreadId: props.threadId,
    floatingThreadId: floatingBrowserRequested ? props.threadId : null,
    dockBrowserVisible: dockState.open && activePane?.kind === "browser",
  });
  const {
    activePaneRuntimeMode,
    requestActivePaneLive: requestActiveDockPaneLive,
    requestImmediateHydration: requestImmediateDockHydration,
  } = useDockPaneRuntimeActivation({
    threadId: props.threadId,
    activePane,
  });

  const chatPanelState: SplitViewPanePanelState = {
    panel:
      activePane && (activePane.kind === "browser" || activePane.kind === "diff")
        ? activePane.kind
        : null,
    diffTurnId: activePane?.kind === "diff" ? activePane.diffTurnId : null,
    diffFilePath: activePane?.kind === "diff" ? activePane.diffFilePath : null,
    hasOpenedPanel: dockState.panes.length > 0,
    lastOpenPanel: "browser",
  };

  const handleToggleDiff = () => {
    requestImmediateDockHydration("diff");
    toggleSingletonPane(props.threadId, { kind: "diff" });
  };
  const handleToggleBrowser = () => {
    requestImmediateDockHydration("browser");
    toggleSingletonPane(props.threadId, { kind: "browser" });
  };
  const handleToggleDevice = () => {
    requestImmediateDockHydration("device");
    toggleSingletonPane(props.threadId, { kind: "device" });
  };
  const handleToggleRightDock = () => {
    setDockOpen(props.threadId, !dockState.open);
  };
  const handleToggleDockTerminal = () => {
    requestImmediateDockHydration("terminal");
    toggleDockTerminalPane(props.threadId);
  };
  const handleOpenBrowserUrl = () => {
    requestImmediateDockHydration("browser");
    openPane(props.threadId, { kind: "browser" });
  };
  const handleOpenTurnDiff = (turnId: TurnId, filePath?: string) => {
    requestImmediateDockHydration("diff");
    openPane(props.threadId, {
      kind: "diff",
      diffTurnId: turnId,
      diffFilePath: filePath ?? null,
    });
  };
  const handleOpenWorkspaceSearchFile = useCallback(
    (relativePath: string) => {
      requestImmediateDockHydration("file");
      openPane(props.threadId, { kind: "file", filePath: relativePath });
    },
    [requestImmediateDockHydration, openPane, props.threadId],
  );

  const handleOpenWorkspaceSearchDirectory = useCallback(
    (relativePath: string) => {
      requestImmediateDockHydration("explorer");
      openPane(props.threadId, { kind: "explorer" });
      requestExplorerReveal(props.threadId, relativePath);
    },
    [requestImmediateDockHydration, openPane, props.threadId],
  );

  // Registered with capture so it wins over page-level defaults (print, browser find) while the chat surface is mounted.
  const shortcutConfig = useQuery(serverConfigQueryOptions());
  const searchKeybindings = shortcutConfig.data?.keybindings ?? EMPTY_KEYBINDINGS;
  useEffect(() => {
    if (editorViewActive) return;

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.repeat || isShortcutDispatchSuspended()) return;
      const command = resolveShortcutCommand(event, searchKeybindings, {
        context: { terminalFocus: isTerminalFocused() },
      });
      const mode =
        command === "search.files" ? "files" : command === "search.content" ? "snippets" : null;
      if (mode === null) return;
      event.preventDefault();
      event.stopPropagation();
      setSearchPaletteMode(mode);
      setSearchPaletteOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [editorViewActive, searchKeybindings]);

  const handleOpenEditorView = () => {
    void navigate({
      to: "/$threadId",
      params: { threadId: props.threadId },
      search: (previous) => ({
        ...stripDiffSearchParams(previous),
        view: "editor",
        ...(props.search.editorFilePath ? { editorFilePath: props.search.editorFilePath } : {}),
      }),
    });
  };

  // These chat actions change state on the same route, so the router blocker cannot see them and the editor's dirty guard runs.
  const editorLeaveGuardRef = useRef<EditorLeaveGuard | null>(null);
  const guardEditorLeave = (run: () => void) => {
    const guard = editorLeaveGuardRef.current;
    if (guard) {
      guard.guardLeavingEdit(run);
    } else {
      run();
    }
  };

  const handleCloseEditorView = () => {
    void navigate({
      to: "/$threadId",
      params: { threadId: props.threadId },
      search: (previous) => stripEditorViewSearchParams(stripDiffSearchParams(previous)),
    });
  };

  const handleSelectEditorFile = (filePath: string, beforeOpen?: () => void) =>
    guardEditorLeave(() => {
      beforeOpen?.();
      setEditorCenterMode("file");
      setEditorEditTarget(null);
      void navigate({
        to: "/$threadId",
        params: { threadId: props.threadId },
        replace: true,
        search: (previous) => ({
          ...stripDiffSearchParams(previous),
          view: "editor",
          editorFilePath: filePath,
        }),
      });
    });

  const handleToggleEditorDirectory = (directoryPath: string) => {
    setEditorExpandedDirectories((previous) => {
      const next = new Set(previous);
      if (next.has(directoryPath)) {
        next.delete(directoryPath);
      } else {
        next.add(directoryPath);
      }
      return next;
    });
  };

  const handleEditFileInEditorView = (filePath: string, beforeOpen?: () => void) =>
    guardEditorLeave(() => {
      beforeOpen?.();
      setEditorEditTarget({
        filePath,
        basePath: null,
        baseRev: { rev: "HEAD" },
        returnMode: "file",
      });
      setEditorCenterMode("fileEdit");
    });

  const handleEditDiffFileInEditorView = (request: DiffFileEditRequest) =>
    guardEditorLeave(() => {
      setEditorEditTarget({
        filePath: request.filePath,
        basePath: request.basePath ?? null,
        baseRev: request.baseRev,
        returnMode: "diff",
      });
      setEditorCenterMode(request.mode === "diff" ? "diffEdit" : "fileEdit");
    });

  const handleCloseEditorEdit = () => {
    setEditorCenterMode(editorEditTarget?.returnMode ?? "file");
    setEditorEditTarget(null);
  };

  const handleEditDiffFileFromDock = (request: DiffFileEditRequest) => {
    handleEditDiffFileInEditorView(request);
    void navigate({
      to: "/$threadId",
      params: { threadId: props.threadId },
      search: (previous) => ({
        ...stripDiffSearchParams(previous),
        view: "editor",
      }),
    });
  };

  const handleEditorToggleDiff = () =>
    guardEditorLeave(() => {
      setEditorEditTarget(null);
      setEditorCenterMode((current) =>
        editorCenterModeFamily(current) === "diff" && props.search.editorFilePath ? "file" : "diff",
      );
    });

  const handleEditorOpenTurnDiff = (turnId: TurnId, filePath?: string) =>
    guardEditorLeave(() => {
      setEditorCenterMode("diff");
      setEditorEditTarget(null);
      setEditorDiffPanelState({
        panel: "diff",
        diffTurnId: turnId,
        diffFilePath: filePath ?? null,
      });
    });

  const handleUpdateEditorDiffPanelState = useCallback(
    (patch: Partial<Pick<SplitViewPanePanelState, "panel" | "diffTurnId" | "diffFilePath">>) => {
      setEditorDiffPanelState((previous) => ({
        panel: "diff",
        diffTurnId: "diffTurnId" in patch ? (patch.diffTurnId ?? null) : previous.diffTurnId,
        diffFilePath:
          "diffFilePath" in patch ? (patch.diffFilePath ?? null) : previous.diffFilePath,
      }));
    },
    [],
  );
  const handleEditorDiffFilesChange = (
    files: ReadonlyArray<FileDiffMetadata>,
    isLoading: boolean,
  ) => {
    setEditorDiffFiles(files);
    setEditorDiffFilesLoading(isLoading);
  };
  const handleEditorDiffVisibleFileChange = (filePath: string | null) => {
    setEditorDiffVisibleFilePath(filePath);
  };
  const handleSelectEditorDiffFile = (filePath: string) =>
    guardEditorLeave(() => {
      setEditorCenterMode("diff");
      setEditorEditTarget(null);
      setEditorDiffPanelState((previous) => ({
        ...previous,
        panel: "diff",
        diffFilePath: filePath,
      }));
    });
  const handleReferenceInChat = (reference: ChatFileReference) => {
    appendChatFileReference(props.threadId, reference);
  };
  const handleAskWhyInChat = (reference: ChatFileReference) => {
    appendComposerPromptText(props.threadId, buildWhyLinesPrompt(reference));
  };
  const handleCommentInChat = (comment: FileCommentSelection) => {
    addChatFileComment(props.threadId, comment);
  };

  const prefetchOpenerFile = (path: string) => {
    if (!workspaceRoot || resolveWorkspaceDirectoryOpenTarget(path, workspaceRoot) !== null) {
      return;
    }
    const relativePath = resolveWorkspaceFileOpenTarget(path, workspaceRoot);
    if (relativePath) {
      prefetchWorkspaceFile(queryClient, workspaceRoot, relativePath);
    }
  };
  const handoffFolderExternally = (path: string, position?: { x: number; y: number }): void => {
    void showExternalFolderMenu({ path, position });
  };
  const openDockDirectory = (path: string, position?: { x: number; y: number }): boolean => {
    const workspacePath = resolveWorkspaceFileOpenTarget(path, workspaceRoot);
    if (workspacePath) {
      requestImmediateDockHydration("explorer");
      openPane(props.threadId, { kind: "explorer" });
      requestExplorerReveal(props.threadId, workspacePath);
      return true;
    }
    handoffFolderExternally(path, position);
    return true;
  };
  const dockFileOpener: WorkspaceFileOpener = {
    openFile: (path, beforeOpen) => {
      const directoryPath = resolveWorkspaceDirectoryOpenTarget(path, workspaceRoot);
      if (directoryPath !== null) {
        beforeOpen?.();
        requestImmediateDockHydration("explorer");
        openPane(props.threadId, { kind: "explorer" });
        requestExplorerReveal(props.threadId, directoryPath);
        return true;
      }
      const targetPath = resolveDockFileOpenTarget(path, workspaceRoot);
      if (!targetPath) {
        return false;
      }
      beforeOpen?.();
      requestImmediateDockHydration("file");
      openPane(props.threadId, { kind: "file", filePath: targetPath });
      return true;
    },
    openFileReference: async (path, beforeOpen, position) => {
      const directoryPath = resolveWorkspaceDirectoryOpenTarget(path, workspaceRoot);
      if (directoryPath !== null) {
        beforeOpen?.();
        requestImmediateDockHydration("explorer");
        openPane(props.threadId, { kind: "explorer" });
        requestExplorerReveal(props.threadId, directoryPath);
        return true;
      }
      const targetPath = resolveDockFileOpenTarget(path, workspaceRoot);
      if (!targetPath) {
        return false;
      }
      const openFilePane = () => {
        beforeOpen?.();
        requestImmediateDockHydration("file");
        openPane(props.threadId, { kind: "file", filePath: targetPath });
      };
      const api = readNativeApi();
      if (!api) {
        openFilePane();
        return true;
      }
      try {
        const entry = await api.projects.resolveEntry({
          path: targetPath,
          ...(workspaceRoot ? { cwd: workspaceRoot } : {}),
        });
        if (entry.kind === "directory") {
          return openDockDirectory(path, position);
        }
      } catch {}
      openFilePane();
      return true;
    },
    prefetchFile: prefetchOpenerFile,
  };
  const handleDockOpenDirectory = (paneId: string, path: string): boolean => {
    closePane(props.threadId, paneId);
    return openDockDirectory(path);
  };
  const editorFileOpener: WorkspaceFileOpener = {
    openFile: (path, beforeOpen) => {
      if (!workspaceRoot) {
        return false;
      }
      const relativePath = resolveWorkspaceFileOpenTarget(path, workspaceRoot);
      if (!relativePath) {
        return false;
      }
      handleSelectEditorFile(relativePath, beforeOpen);
      return true;
    },
    openFileReference: async (path, beforeOpen, position) => {
      if (!workspaceRoot) {
        return false;
      }
      const relativePath = resolveWorkspaceFileOpenTarget(path, workspaceRoot);
      if (!relativePath) {
        return false;
      }
      const api = readNativeApi();
      if (api) {
        try {
          const entry = await api.projects.resolveEntry({
            cwd: workspaceRoot,
            path: relativePath,
          });
          if (entry.kind === "directory") {
            handoffFolderExternally(path, position);
            return true;
          }
        } catch {}
      }
      handleSelectEditorFile(relativePath, beforeOpen);
      return true;
    },
    prefetchFile: prefetchOpenerFile,
  };

  const handleSplitSurface = () => {
    if (!props.projectId) return;
    const splitViewId = createSplitView({
      sourceThreadId: props.threadId,
      ownerProjectId: props.projectId,
    });
    startTransition(() => {
      void navigate({
        to: "/$threadId",
        params: { threadId: props.threadId },
        replace: true,
        search: () => ({ splitViewId }),
      });
    });
  };

  const handleDropThread = (payload: {
    threadId: ThreadId;
    direction: SplitDirection;
    side: SplitDropSide;
  }) => {
    if (!props.projectId) return;
    if (payload.threadId === props.threadId) return;
    const splitViewId = createSplitViewFromDrop({
      sourceThreadId: props.threadId,
      ownerProjectId: props.projectId,
      droppedThreadId: payload.threadId,
      direction: payload.direction,
      side: payload.side,
    });
    startTransition(() => {
      void navigate({
        to: "/$threadId",
        params: { threadId: payload.threadId },
        replace: true,
        search: () => ({ splitViewId }),
      });
    });
  };

  useEffect(() => {
    const { nextAppliedSearchKey, panelPatch } = resolveRoutePanelBootstrap({
      scopeId: props.threadId,
      search: props.search,
      lastAppliedSearchKey: lastAppliedRoutePanelSearchKeyRef.current,
    });

    lastAppliedRoutePanelSearchKeyRef.current = nextAppliedSearchKey;
    if (!panelPatch) {
      return;
    }

    if (panelPatch.panel === "browser") {
      requestImmediateDockHydration("browser");
      openPane(props.threadId, { kind: "browser" });
    } else if (panelPatch.panel === "diff") {
      requestImmediateDockHydration("diff");
      openPane(props.threadId, {
        kind: "diff",
        diffTurnId: panelPatch.diffTurnId ?? null,
        diffFilePath: panelPatch.diffFilePath ?? null,
      });
    } else {
      setDockOpen(props.threadId, false);
    }
    void navigate({
      to: "/$threadId",
      params: { threadId: props.threadId },
      replace: true,
      search: (previous) => stripDiffSearchParams(previous),
    });
  }, [
    navigate,
    openPane,
    props.search,
    props.threadId,
    requestImmediateDockHydration,
    setDockOpen,
  ]);

  useBrowserPanelDesktopBridge({
    onToggle: () => {
      requestImmediateDockHydration("browser");
      toggleSingletonPane(props.threadId, { kind: "browser" });
    },
    onOpen: (requestedThreadId) => {
      routeSingleDockPaneOpenRequest({
        currentThreadId: props.threadId,
        requestedThreadId,
        requestImmediateHydration: () => requestImmediateDockHydration("browser"),
        openPane: requestFloatingBrowser,
      });
    },
  });

  useDevicePaneOpenRequests({
    onOpenPaneRequested:
      hasDeviceSupport && appSettings.autoOpenDevicePane
        ? (event) => {
            routeSingleDockPaneOpenRequest({
              currentThreadId: props.threadId,
              requestedThreadId: event.threadId,
              requestImmediateHydration: () => requestImmediateDockHydration("device"),
              openPane: (threadId) => openPane(threadId, { kind: "device" }),
            });
          }
        : null,
  });
  const canvasAccess = useDesignCanvasAccess();
  useCanvasPaneOpenRequests({
    onOpenPaneRequested:
      canvasAccess === "granted"
        ? (request) =>
            openCanvasPaneForAgent({
              currentThreadId: props.threadId,
              request,
              requestImmediateHydration: () => requestImmediateDockHydration("canvas"),
            })
        : null,
  });
  const excludedThreadIds = new Set<ThreadId>([props.threadId]);

  // Use the coarse sidebar-summary selector: the full thread selector re-emits on every streaming token of any thread.
  const threadSummaries = useStore(useMemo(() => createSidebarThreadSummariesSelector(), []));
  const existingThreadIds = useMemo(
    () => new Set(threadSummaries.map((thread) => thread.id)),
    [threadSummaries],
  );
  useSidechatDockPanePruning({
    hostId: props.threadId,
    dockState,
    existingThreadIds,
    threadsHydrated,
    removePane,
  });
  const editorProjectOptions = projects.flatMap((project) =>
    project.kind === "project" ? [{ id: project.id, name: project.name }] : [],
  );
  const openEditorProject = async (projectId: ProjectId) => {
    const latestThread = sortThreadsForSidebar(
      threadSummaries.filter((thread) => thread.projectId === projectId),
      appSettings.sidebarThreadSortOrder,
      { attentionFirst: appSettings.sidebarThreadAttentionFirst },
    )[0];

    if (latestThread) {
      await navigate({
        to: "/$threadId",
        params: { threadId: latestThread.id },
        search: (previous) => ({
          ...stripEditorViewSearchParams(stripDiffSearchParams(previous)),
          view: "editor",
        }),
      });
      return;
    }

    await handleNewThread(projectId, undefined, {
      search: (previous) => ({
        ...stripEditorViewSearchParams(stripDiffSearchParams(previous)),
        view: "editor",
      }),
    });
  };
  const handleSelectEditorProject = (projectId: ProjectId) => {
    void openEditorProject(projectId).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: t("chat:unableToOpenProject"),
        description: error instanceof Error ? error.message : t("chat:theProjectCouldNotBeOpened"),
      });
    });
  };
  const paneLabelOverrides = useMemo(
    () => buildRightDockPaneLabelOverrides(dockState.panes, threadSummaries),
    [dockState.panes, threadSummaries],
  );

  const pullRequestPane = dockState.panes.find(
    (pane) => pane.kind === "pullRequest" && pullRequestDetailInputFromPane(pane) !== null,
  );
  const pullRequestPaneStateIcon = usePullRequestPaneStateIcon(
    pullRequestPane ? pullRequestDetailInputFromPane(pullRequestPane) : null,
  );
  const canvasPaneIcons = useMemo(
    () => (canvasAccess === "granted" ? canvasDockPaneIcons(dockState.panes) : undefined),
    [canvasAccess, dockState.panes],
  );
  const paneIconOverrides =
    pullRequestPane && pullRequestPaneStateIcon
      ? { ...canvasPaneIcons, [pullRequestPane.id]: pullRequestPaneStateIcon }
      : canvasPaneIcons;

  const createDockSidechat = async () => {
    requestImmediateDockHydration("sidechat");
    try {
      const createSidechat = await waitForSidechatCreator(props.threadId);
      if (!createSidechat) {
        toastManager.add({
          type: "warning",
          title: t("chat:sideChatIsUnavailable"),
          description: t("chat:openAServerBackedMainThreadBeforeStartingA"),
        });
        return;
      }
      await createSidechat();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("chat:couldNotStartSideChat"),
        description:
          error instanceof Error ? error.message : t("chat:anErrorOccurredWhileCreatingSideChat"),
      });
    }
  };
  const sourceSidechats = useStore(
    useMemo(() => createSidechatSummariesForSourceSelector(props.threadId), [props.threadId]),
  );
  useSidechatShortcut({
    threadId: props.threadId,
    enabled: props.search.view !== "editor",
    keybindings: shortcutConfig.data?.keybindings ?? [],
    sidechats: sourceSidechats,
    createSidechat: createDockSidechat,
    revealSidechat: () => requestImmediateDockHydration("sidechat"),
    onHidden: () => requestComposerFocus(props.threadId),
  });

  const handleAddDockPane = (kind: RightDockPaneKind) => {
    if (kind === "sidechat") {
      void createDockSidechat();
      return;
    }
    requestImmediateDockHydration(kind);
    openPane(props.threadId, { kind });
  };

  const renderDockPane = (
    pane: RightDockPane,
    context: { runtimeMode: DockPaneRuntimeMode; isActive: boolean; isVisible: boolean },
  ): ReactNode => {
    switch (pane.kind) {
      case "browser":
        return (
          <Suspense
            fallback={<PanelStateMessage>{t("computer:loadingBrowser")}</PanelStateMessage>}
          >
            <LazyBrowserPanel
              mode="sidebar"
              threadId={props.threadId}
              onClosePanel={() => closePane(props.threadId, pane.id)}
              runtimeMode={context.runtimeMode}
              onRequestLive={requestActiveDockPaneLive}
            />
          </Suspense>
        );
      case "device":
        return (
          <Suspense fallback={<PanelStateMessage>{t("chat:loadingSimulator")}</PanelStateMessage>}>
            <LazyDevicePanel
              mode="sidebar"
              threadId={props.threadId}
              onClosePanel={() => closePane(props.threadId, pane.id)}
              runtimeMode={context.runtimeMode}
              isVisible={context.isVisible}
              onRequestLive={requestActiveDockPaneLive}
            />
          </Suspense>
        );
      case "pullRequest":
        return (
          <Suspense
            fallback={<PanelStateMessage>{t("chat:loadingPullRequest")}</PanelStateMessage>}
          >
            <PullRequestDockPane
              pane={pane}
              hostThreadId={props.threadId}
              pollingEnabled={context.isVisible}
              onClose={() => closePane(props.threadId, pane.id)}
              onSelectPullRequest={(number) =>
                updatePane(props.threadId, pane.id, {
                  pullRequestNumber: number,
                  pullRequestInitialTab: "summary",
                })
              }
            />
          </Suspense>
        );
      case "diff":
        return (
          <LazyDiffPanel
            mode="sidebar"
            threadId={props.threadId}
            panelState={{
              panel: "diff",
              diffTurnId: pane.diffTurnId,
              diffFilePath: pane.diffFilePath,
            }}
            onUpdatePanelState={(patch) =>
              updatePane(props.threadId, pane.id, {
                diffTurnId: patch.diffTurnId ?? null,
                diffFilePath: patch.diffFilePath ?? null,
              })
            }
            onClosePanel={() => closePane(props.threadId, pane.id)}
            onEditFile={handleEditDiffFileFromDock}
            liveRefreshEnabled={context.isActive && dockState.open}
            queriesEnabled={context.isActive && dockState.open}
          />
        );
      case "terminal":
        if (context.runtimeMode === "preview") {
          return (
            <PanelStateMessage>{t("chat:terminalIsSleepingRestoringShortly")}</PanelStateMessage>
          );
        }
        // A closed dock keeps the pane mounted (offcanvas is CSS-only), so sleep the terminal or WebGL and resize observers stay alive.
        return (
          <Suspense fallback={<PanelStateMessage>{t("chat:loadingTerminal")}</PanelStateMessage>}>
            <DockTerminalPane
              paneId={pane.id}
              hostThreadId={props.threadId}
              projectId={props.projectId}
              isActive={context.isActive && dockState.open}
              onClosePanel={() => removePane(props.threadId, pane.id)}
            />
          </Suspense>
        );
      case "git":
        return (
          <Suspense fallback={<PanelStateMessage>{t("chat:loadingGit")}</PanelStateMessage>}>
            <GitPanel
              hostThreadId={props.threadId}
              projectId={props.projectId}
              onClose={() => closePane(props.threadId, pane.id)}
            />
          </Suspense>
        );
      case "explorer":
        return (
          <Suspense fallback={<PanelStateMessage>{t("chat:loadingExplorer")}</PanelStateMessage>}>
            <DockExplorerPane
              threadId={props.threadId}
              workspaceRoot={workspaceRoot}
              isVisible={context.isVisible}
              onReferenceInChat={handleReferenceInChat}
              onAskWhyInChat={handleAskWhyInChat}
              onCommentInChat={handleCommentInChat}
            />
          </Suspense>
        );
      case "file":
        return (
          <Suspense
            fallback={
              <PanelStateMessage>{t("workspace:filePreview_loadingFile")}</PanelStateMessage>
            }
          >
            <DockFilePane
              workspaceRoot={workspaceRoot}
              filePath={pane.filePath}
              isVisible={context.isVisible}
              onReferenceInChat={handleReferenceInChat}
              onAskWhyInChat={handleAskWhyInChat}
              onCommentInChat={handleCommentInChat}
              onOpenDirectory={(filePath) => handleDockOpenDirectory(pane.id, filePath)}
            />
          </Suspense>
        );
      case "subagents":
        return (
          <Suspense fallback={null}>
            <SubagentsDockPane hostThreadId={props.threadId} />
          </Suspense>
        );
      case "artifact":
        return pane.artifactId ? (
          <Suspense
            fallback={<PanelStateMessage>{t("workspace:artifactLoading")}</PanelStateMessage>}
          >
            <ArtifactDockPane
              threadId={props.threadId}
              artifactId={pane.artifactId}
              onClose={() => closePane(props.threadId, pane.id)}
            />
          </Suspense>
        ) : (
          <RightDockPanePlaceholder kind={pane.kind} />
        );
      case "canvas":
        if (canvasAccess !== "granted")
          return (
            <Suspense fallback={null}>
              <CanvasDockPaneLocked
                hostThreadId={props.threadId}
                paneId={pane.id}
                pending={canvasAccess === "pending"}
              />
            </Suspense>
          );
        return pane.canvasWorkId ? (
          <Suspense
            fallback={<PanelStateMessage>{t("workspace:designLoading")}</PanelStateMessage>}
          >
            <CanvasDockPane
              hostThreadId={props.threadId}
              workId={pane.canvasWorkId}
              pageId={pane.canvasPageId ?? null}
            />
          </Suspense>
        ) : (
          <RightDockPanePlaceholder kind={pane.kind} />
        );
      case "backgroundTasks":
        return (
          <Suspense fallback={null}>
            <BackgroundTasksDockPane hostThreadId={props.threadId} />
          </Suspense>
        );
      case "sidechat":
        return (
          <SidechatDockPane
            pane={pane}
            runtimeMode={context.runtimeMode}
            threadExists={pane.threadId !== null && existingThreadIds.has(pane.threadId)}
          />
        );
      default:
        return <RightDockPanePlaceholder kind={pane.kind} />;
    }
  };

  const handleSelectDockPane = (paneId: string) => {
    requestImmediateDockHydration(dockState.panes.find((pane) => pane.id === paneId)?.kind);
    setActivePane(props.threadId, paneId);
  };

  // The editor file path comes from the URL, so a crafted link can carry "../" segments; unsafe values count as no selection.
  const rawEditorFilePath = props.search.editorFilePath ?? null;
  const selectedEditorFilePath =
    rawEditorFilePath !== null && isWorkspaceRelativePathSafe(rawEditorFilePath)
      ? rawEditorFilePath
      : null;
  useEffect(() => {
    if (!selectedEditorFilePath) {
      return;
    }

    const parentPaths = collectParentDirectoryPaths(selectedEditorFilePath);
    if (parentPaths.length === 0) {
      return;
    }

    if (workspaceRoot) {
      for (const parentPath of parentPaths) {
        void queryClient.prefetchQuery(
          projectListDirectoriesQueryOptions({
            cwd: workspaceRoot,
            relativePath: parentPath,
            includeFiles: true,
          }),
        );
      }
    }

    const expandTimer = window.setTimeout(() => {
      setEditorExpandedDirectories((previous) => {
        let changed = false;
        const next = new Set(previous);
        for (const parentPath of parentPaths) {
          if (!next.has(parentPath)) {
            next.add(parentPath);
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }, 0);
    return () => window.clearTimeout(expandTimer);
  }, [workspaceRoot, queryClient, selectedEditorFilePath]);

  const editorChatPanelState: SplitViewPanePanelState = {
    panel: editorCenterModeFamily(editorCenterMode) === "diff" ? "diff" : null,
    diffTurnId: editorDiffPanelState.diffTurnId,
    diffFilePath: editorDiffPanelState.diffFilePath,
    hasOpenedPanel: true,
    lastOpenPanel: "browser",
  };

  if (props.search.view === "editor") {
    return (
      <WorkspaceFileOpenerContext.Provider value={editorFileOpener}>
        <div
          className={cn(CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME, CHAT_MAIN_CONTENT_SURFACE_CLASS_NAME)}
        >
          <Suspense fallback={<ChatMountLoader />}>
            <EditorWorkspaceView
              workspaceRoot={workspaceRoot}
              projectName={activeProject?.name ?? null}
              currentProjectId={activeProject?.id ?? null}
              projectOptions={editorProjectOptions}
              selectedFilePath={selectedEditorFilePath}
              expandedDirectories={editorExpandedDirectories}
              centerMode={editorCenterMode}
              editFilePath={editorEditTarget?.filePath ?? null}
              editDiffBasePath={editorEditTarget?.basePath ?? null}
              editDiffBaseRev={editorEditTarget?.baseRev ?? null}
              onEditFile={handleEditFileInEditorView}
              onCloseEdit={handleCloseEditorEdit}
              diffFiles={editorDiffFiles}
              diffFilesLoading={editorDiffFilesLoading}
              selectedDiffFilePath={
                editorDiffVisibleFilePath ?? editorDiffPanelState.diffFilePath ?? null
              }
              diffOptionsControl={editorDiffOptionsControl}
              onSelectDiffFile={handleSelectEditorDiffFile}
              onSelectFile={handleSelectEditorFile}
              onToggleDirectory={handleToggleEditorDirectory}
              onCenterModeChange={setEditorCenterMode}
              onExitEditorView={handleCloseEditorView}
              onReferenceInChat={handleReferenceInChat}
              onAskWhyInChat={handleAskWhyInChat}
              onCommentInChat={handleCommentInChat}
              onSelectProject={handleSelectEditorProject}
              leaveGuardRef={editorLeaveGuardRef}
              diffPanel={
                <LazyDiffPanel
                  mode="sidebar"
                  threadId={props.threadId}
                  panelState={editorDiffPanelState}
                  onUpdatePanelState={handleUpdateEditorDiffPanelState}
                  liveRefreshEnabled={editorCenterMode === "diff"}
                  onEditFile={handleEditDiffFileInEditorView}
                  queriesEnabled
                  hideHeader
                  onRenderableFilesChange={handleEditorDiffFilesChange}
                  onEditorDiffOptionsChange={setEditorDiffOptionsControl}
                  onVisibleFileChange={handleEditorDiffVisibleFileChange}
                />
              }
              chatPanel={
                <SidebarInset
                  className="min-h-0 min-w-0 overflow-hidden overscroll-y-none text-foreground"
                  surfaceClassName={CHAT_BACKGROUND_CLASS_NAME}
                >
                  <DeferredChatView
                    threadId={props.threadId}
                    paneScopeId={EDITOR_CHAT_PANE_SCOPE_ID}
                    deferMount={false}
                    surfaceMode="split"
                    presentationMode="editor"
                    isFocusedPane
                    panelState={editorChatPanelState}
                    onToggleDiff={handleEditorToggleDiff}
                    onToggleBrowser={noopChatSurfaceAction}
                    onOpenBrowserUrl={noopChatSurfaceAction}
                    onOpenTurnDiff={handleEditorOpenTurnDiff}
                  />
                </SidebarInset>
              }
            />
          </Suspense>
        </div>
      </WorkspaceFileOpenerContext.Provider>
    );
  }

  return (
    <WorkspaceFileOpenerContext.Provider value={dockFileOpener}>
      <div
        className={cn(CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME, CHAT_MAIN_CONTENT_SURFACE_CLASS_NAME)}
      >
        <KeptChatPane slotKey={SINGLE_CHAT_PANE_SCOPE_ID} threadId={props.threadId}>
          <ChatPaneBody
            fileOpener={dockFileOpener}
            dropOverlay={{
              canDropInDirection: allowAnySplitDirection,
              excludedThreadIds,
              onDrop: handleDropThread,
              className: "flex h-full min-h-0 min-w-0 flex-1",
            }}
            inset={{
              className: CHAT_ROUTE_INSET_SHELL_CLASS_NAME,
              surfaceClassName: CHAT_BACKGROUND_CLASS_NAME,
            }}
          >
            <DeferredChatView
              threadId={props.threadId}
              paneScopeId={SINGLE_CHAT_PANE_SCOPE_ID}
              deferMount={isDraftThread}
              surfaceMode="single"
              isFocusedPane
              panelState={chatPanelState}
              onToggleDiff={handleToggleDiff}
              onToggleRightDock={handleToggleRightDock}
              onToggleDockTerminal={handleToggleDockTerminal}
              onToggleBrowser={handleToggleBrowser}
              onOpenBrowserUrl={handleOpenBrowserUrl}
              onOpenTurnDiff={handleOpenTurnDiff}
              {...(hasDeviceSupport ? { onToggleDevice: handleToggleDevice } : {})}
              onSplitSurface={handleSplitSurface}
              viewModeAction={{
                label: t("chat:environment_editorView"),
                active: false,
                onClick: handleOpenEditorView,
              }}
            />
            {floatingBrowserVisible ? (
              <Suspense fallback={null}>
                <FloatingBrowserPanel
                  key={props.threadId}
                  threadId={props.threadId}
                  onClose={dismissFloatingBrowser}
                  onPopToSidebar={() => {
                    dismissFloatingBrowser();
                    requestImmediateDockHydration("browser");
                    openPane(props.threadId, { kind: "browser" });
                  }}
                />
              </Suspense>
            ) : null}
          </ChatPaneBody>
        </KeptChatPane>
        <RightDock
          state={dockState}
          minWidth={SINGLE_PANEL_MIN_WIDTH}
          defaultWidth={DIFF_INLINE_DEFAULT_WIDTH}
          widthStorageKey={`chat_right_dock_width:${props.threadId}`}
          shouldAcceptWidth={shouldAcceptDockWidth}
          addMenuKinds={availableDockPaneKinds}
          launcherItems={dockLauncherItems}
          motionKey={props.threadId}
          activePaneRuntimeMode={
            floatingBrowserVisible && activePane?.kind === "browser"
              ? "preview"
              : activePaneRuntimeMode
          }
          browserRuntimeMode={floatingBrowserVisible ? "preview" : "live"}
          {...(paneLabelOverrides ? { paneLabelOverrides } : {})}
          {...(paneIconOverrides ? { paneIconOverrides } : {})}
          onSelectPane={handleSelectDockPane}
          onClosePane={(paneId) => {
            if (dockState.panes.find((pane) => pane.id === paneId)?.kind === "terminal") {
              void closeDockTerminalPane({
                hostThreadId: props.threadId,
                paneId,
                confirmationEnabled: appSettings.confirmTerminalTabClose,
              });
              return;
            }
            if (dockState.panes.find((pane) => pane.id === paneId)?.kind !== "explorer") {
              closePane(props.threadId, paneId);
              return;
            }
            void flushWorkspaceEditors(queryClient, workspaceRoot).then((saved) => {
              if (saved) closePane(props.threadId, paneId);
            });
          }}
          onMovePane={(paneId, overPaneId) => movePane(props.threadId, paneId, overPaneId)}
          onCollapse={() => setDockOpen(props.threadId, false)}
          onOpenChange={(open) => setDockOpen(props.threadId, open)}
          onAddPane={handleAddDockPane}
          renderPane={renderDockPane}
        />
        {searchPaletteMounted ? (
          <Suspense fallback={null}>
            <WorkspaceSearchPalette
              open={searchPaletteOpen}
              mode={searchPaletteMode}
              onOpenChange={setSearchPaletteOpen}
              cwd={workspaceRoot}
              homeDir={homeDir}
              onOpenFile={handleOpenWorkspaceSearchFile}
              onOpenDirectory={handleOpenWorkspaceSearchDirectory}
            />
          </Suspense>
        ) : null}
      </div>
    </WorkspaceFileOpenerContext.Provider>
  );
}
