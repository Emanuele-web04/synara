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
import { useBottomTerminalStore } from "../../bottomTerminalStore";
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
import { FloatingBrowserPanel } from "./FloatingBrowserPanel";
import { shouldRenderFloatingBrowserPanel } from "./floatingBrowserPanel.logic";
import { PanelStateMessage } from "./PanelStateMessage";
import { RightDock } from "./RightDock";
import { SidechatDockPane, useSidechatDockPanePruning } from "./SidechatDockPane";
import { SubagentsDockPane } from "./SubagentsDockPane";
import { BackgroundTasksDockPane } from "./BackgroundTasksDockPane";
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
import { CanvasDockPaneLocked } from "../canvas/CanvasProLocked";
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
import { WorkspaceSearchPalette, type WorkspaceSearchPaletteMode } from "../WorkspaceSearchPalette";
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
const CompactBottomTerminalDrawer = lazy(() => import("./CompactBottomTerminalDrawer"));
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
    // The dock coexists only with the single-pane chat, but dock sidechat
    // panes mount their own composer forms — scope the probe so it always
    // measures the main composer instead of "first form in the document".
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
  // Defer a draft on the first mount so the shell can paint. Once mounted,
  // DeferredChatView keeps the view alive when navigating between tabs.
  const isDraftThread = draftThread !== null;
  // File preview must follow the same runtime cwd as chat markdown, diffs, and git:
  // worktree-backed threads resolve links against their materialized worktree.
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
  const { settings: appSettings } = useAppSettings();
  const compactBottomTerminal = appSettings.compactBottomTerminal;
  const dockLauncherItems = resolveRightDockLauncherItems(
    {
      hasWorkspace: workspaceRoot !== null,
      hasGitRepository,
      hasReview: dockDiffTotals.fileCount > 0,
      hasDeviceSupport,
      includeTerminal: !compactBottomTerminal,
    },
    t,
  );
  const availableDockPaneKinds = dockLauncherItems.map(({ kind }) => kind);
  const projects = useStore((store) => store.projects);
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  // When the compact bottom terminal replaces the right-sidebar terminal, hide
  // persisted right-dock terminal tabs from the sidebar without discarding them
  // so toggling the setting off restores them immediately.
  const effectiveDockState = useMemo(() => {
    if (!compactBottomTerminal) return dockState;
    const nonTerminalPanes = dockState.panes.filter((pane) => pane.kind !== "terminal");
    if (nonTerminalPanes.length === dockState.panes.length) return dockState;
    const activeStillPresent =
      dockState.activePaneId !== null &&
      nonTerminalPanes.some((pane) => pane.id === dockState.activePaneId);
    return {
      ...dockState,
      panes: nonTerminalPanes,
      activePaneId: activeStillPresent ? dockState.activePaneId : (nonTerminalPanes[0]?.id ?? null),
    };
  }, [compactBottomTerminal, dockState]);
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
  // This route component is reused across thread navigations; reload the
  // persisted editor view state when the thread changes.
  const editorViewStateThreadIdRef = useRef(props.threadId);
  useEffect(() => {
    if (editorViewStateThreadIdRef.current === props.threadId) {
      return;
    }
    editorViewStateThreadIdRef.current = props.threadId;
    const persisted = readEditorViewState(props.threadId);
    // Re-seed editor view state from storage asynchronously so the reset is not a
    // synchronous setState in the effect body; both setters are user-mutable
    // elsewhere, so deriving here would mean stamping the thread key in every one.
    const timer = window.setTimeout(() => {
      // Keep the current set when the persisted one matches (usually both empty): a fresh
      // identity would re-render this surface and the chat on every thread switch.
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
  const [searchPaletteOpen, setSearchPaletteOpen] = useState(false);
  const [searchPaletteMode, setSearchPaletteMode] = useState<WorkspaceSearchPaletteMode>("files");
  const floatingBrowserRequested = useFloatingBrowserRequestStore(
    useMemo(() => selectFloatingBrowserRequested(props.threadId), [props.threadId]),
  );
  const requestFloatingBrowser = useFloatingBrowserRequestStore((store) => store.request);
  const dismissFloatingBrowserForThread = useFloatingBrowserRequestStore((store) => store.dismiss);
  const dismissFloatingBrowser = useCallback(() => {
    dismissFloatingBrowserForThread(props.threadId);
  }, [dismissFloatingBrowserForThread, props.threadId]);

  const activePane = resolveActivePane(effectiveDockState);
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

  // Bridge the dock's active browser/diff pane back into the panelState shape the
  // chat shell still consumes (diff badge, toggle pressed state, transcript gating).
  const chatPanelState: SplitViewPanePanelState = {
    panel:
      activePane && (activePane.kind === "browser" || activePane.kind === "diff")
        ? activePane.kind
        : null,
    diffTurnId: activePane?.kind === "diff" ? activePane.diffTurnId : null,
    diffFilePath: activePane?.kind === "diff" ? activePane.diffFilePath : null,
    hasOpenedPanel: effectiveDockState.panes.length > 0,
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
  // Stable identities: these feed memoized result rows in the search palette,
  // so recreating them per render would defeat the rows' React.memo bailout.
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

  // Ctrl/Cmd+P opens the file-name search palette; Ctrl/Cmd+Shift+F opens the
  // snippet (content) search. Registered with capture so it wins over page-level
  // defaults (print, browser find) while the chat surface is mounted. Resolve through
  // the configured keybindings so Settings and keybindings.json can rebind or unassign
  // these actions, while the shipped !terminalFocus guard keeps shell input intact.
  const shortcutConfig = useQuery(serverConfigQueryOptions());
  const searchKeybindings = shortcutConfig.data?.keybindings ?? EMPTY_KEYBINDINGS;
  useEffect(() => {
    // Editor view returns before rendering the palette, so leave its shortcuts
    // available to the editor instead of swallowing them invisibly.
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

  // Chat-owned actions that replace the editor (file links, diff toggles,
  // turn diffs) run through the editor's own dirty/saving guard, since they
  // change state on the same route and the router blocker cannot see them.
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

  // Hover warm-up shared by both surfaces' file openers: file contents land in
  // the React Query cache and the matching Shiki highlighter loads, so the
  // preview paints instantly on click.
  const prefetchOpenerFile = (path: string) => {
    if (!workspaceRoot || resolveWorkspaceDirectoryOpenTarget(path, workspaceRoot) !== null) {
      return;
    }
    const relativePath = resolveWorkspaceFileOpenTarget(path, workspaceRoot);
    if (relativePath) {
      prefetchWorkspaceFile(queryClient, workspaceRoot, relativePath);
    }
  };
  // Chat surface: file references open in the right-dock file pane, while the
  // workspace root and explicit directory references open in Explorer.
  // Other references retain the existing dock file preview and external-editor
  // fallback behavior.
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
      // In-workspace references map to relative paths for the file-read RPC;
      // binary previews in a session's scratch workspace (outside the chat
      // workspace) open by absolute path through the local-image route.
      const targetPath = resolveDockFileOpenTarget(path, workspaceRoot);
      if (!targetPath) {
        return false;
      }
      beforeOpen?.();
      requestImmediateDockHydration("file");
      openPane(props.threadId, { kind: "file", filePath: targetPath });
      return true;
    },
    // Stat the reference before opening a file tab so folders route to Explorer
    // or the external editor without ever flashing a file pane.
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
      } catch {
        // Older hosts or a transient stat failure: let the file pane surface
        // the real read/grant error instead of blocking the reference.
      }
      openFilePane();
      return true;
    },
    prefetchFile: prefetchOpenerFile,
  };
  // Folder references without a trailing separator reach the file preview as a
  // normal read. The preview reports the directory error here so the dock can
  // replace that tab with Explorer, or hand an out-of-workspace folder to the
  // external editor instead of leaving a read error on screen.
  const handleDockOpenDirectory = (paneId: string, path: string): boolean => {
    // The destination is Explorer or the external editor, never this file tab.
    // Close it before the handoff so a slow or failed editor launch cannot
    // leave a stale loading/error pane that later clicks only re-focus.
    closePane(props.threadId, paneId);
    return openDockDirectory(path);
  };
  // Editor surface: the center file pane is already the file viewer, so file
  // references select into it instead of opening a dock pane.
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
        } catch {
          // Fall through to the normal file selection.
        }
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
  // An agent's canvas work opens the canvas beside its chat, like its browser and device work;
  // never without Synara Pro (the host sends no canvas activity then either).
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

  // Sidechat tab labels only need thread titles, so subscribe to the coarse
  // sidebar-summary selector (turn-level changes) instead of the full thread
  // selector, which re-emits on every streaming token of any thread and would
  // otherwise re-render the entire chat surface + right dock + active pane.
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

  // The pull request pane is a singleton, so at most one tab needs the live state glyph.
  const pullRequestPane = dockState.panes.find(
    (pane) => pane.kind === "pullRequest" && pullRequestDetailInputFromPane(pane) !== null,
  );
  const pullRequestPaneStateIcon = usePullRequestPaneStateIcon(
    pullRequestPane ? pullRequestDetailInputFromPane(pullRequestPane) : null,
  );
  // The canvas tab shows when an agent is working on its work, even from behind another tab.
  const canvasPaneIcons = useMemo(
    () => (canvasAccess === "granted" ? canvasDockPaneIcons(dockState.panes) : undefined),
    [canvasAccess, dockState.panes],
  );
  const paneIconOverrides =
    pullRequestPane && pullRequestPaneStateIcon
      ? { ...canvasPaneIcons, [pullRequestPane.id]: pullRequestPaneStateIcon }
      : canvasPaneIcons;

  const createDockSidechat = async () => {
    // Reuse /side so the current model, permissions and workspace stay inherited.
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
    if (kind === "terminal" && compactBottomTerminal) {
      useBottomTerminalStore.getState().openDrawer(props.threadId);
      if (effectiveDockState.panes.length === 0) {
        setDockOpen(props.threadId, false);
      }
      return;
    }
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
        // Kept mounted across tab switches; visibility toggles the xterm runtime
        // instead of detaching/reattaching it (avoids the open-lag + fit flicker).
        // Also sleep it while the dock is collapsed: a closed dock keeps the pane
        // mounted (offcanvas is CSS-only), so without this the off-screen terminal
        // would keep WebGL + resize observers alive for nothing.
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
        return <SubagentsDockPane hostThreadId={props.threadId} />;
      case "canvas":
        // Without Synara Pro the pane shows the locked view; the canvas itself never mounts.
        if (canvasAccess !== "granted")
          return (
            <CanvasDockPaneLocked
              hostThreadId={props.threadId}
              paneId={pane.id}
              pending={canvasAccess === "pending"}
            />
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
        return <BackgroundTasksDockPane hostThreadId={props.threadId} />;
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

  // The editor file path arrives via the URL, so an attacker-crafted link can
  // carry traversal segments ("../../etc"). Treat unsafe values as no selection
  // so neither the ancestor prefetch nor the preview ever queries them.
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

    // Prefetch every ancestor listing in parallel: the explorer renders one
    // directory level at a time, so without this each depth waits for the
    // previous level's response (a per-level request waterfall).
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

    // Auto-expand the ancestors a tick later so this is not a synchronous setState
    // in the effect body; the functional update still merges with any user toggles.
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
                  // Keep diff data warm while browsing files so switching to the
                  // diff tab renders instantly instead of cold-fetching.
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
        {/* Kept alive across the swap with SplitChatSurface: the pane showing this thread
            there takes the same chat over instead of mounting a new one. */}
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
            {compactBottomTerminal ? (
              <Suspense fallback={null}>
                <CompactBottomTerminalDrawer
                  key={props.threadId}
                  hostThreadId={props.threadId}
                  projectId={props.projectId}
                  paneScopeId={SINGLE_CHAT_PANE_SCOPE_ID}
                  keybindings={searchKeybindings}
                />
              </Suspense>
            ) : null}
            {floatingBrowserVisible ? (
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
            ) : null}
          </ChatPaneBody>
        </KeptChatPane>
        <RightDock
          state={effectiveDockState}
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
        <WorkspaceSearchPalette
          open={searchPaletteOpen}
          mode={searchPaletteMode}
          onOpenChange={setSearchPaletteOpen}
          cwd={workspaceRoot}
          homeDir={homeDir}
          onOpenFile={handleOpenWorkspaceSearchFile}
          onOpenDirectory={handleOpenWorkspaceSearchDirectory}
        />
      </div>
    </WorkspaceFileOpenerContext.Provider>
  );
}
