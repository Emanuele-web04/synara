import type { ProjectId, ResolvedKeybindingsConfig, ThreadId, TurnId } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense, useCallback, useMemo } from "react";

import { useAppSettings } from "../../appSettings";
import { useComposerDraftStore } from "../../composerDraftStore";
import { requestComposerFocus } from "../../composerFocusRequestStore";
import {
  closeDockTerminalPane,
  toggleDockTerminalPane,
} from "../../hooks/useTerminalSurfaceController";
import { useDockPaneRuntimeActivation } from "../../hooks/useDockPaneRuntimeActivation";
import { useDeviceSupport } from "../../hooks/useDeviceSupport";
import { useRepoDiffTotals } from "../../hooks/useRepoDiffTotals";
import { useTranslation } from "../../i18n";
import {
  addChatFileComment,
  appendChatFileReference,
  appendComposerPromptText,
  buildWhyLinesPrompt,
  type ChatFileReference,
} from "../../lib/chatReferences";
import type { DiffFileEditRequest } from "../../lib/diffEditBaseRev";
import type { DockPaneRuntimeMode } from "../../lib/dockPaneActivation";
import type { FileCommentSelection } from "../../lib/fileComments";
import { gitBranchesQueryOptions } from "../../lib/gitReactQuery";
import { serverConfigQueryOptions } from "../../lib/serverReactQuery";
import { waitForSidechatCreator } from "../../lib/sidechatCreatorRegistry";
import { flushWorkspaceEditors } from "../../lib/workspaceEditorSession";
import { selectRightDockState, useRightDockStore } from "../../rightDockStore";
import {
  type OpenPaneInput,
  resolveActivePane,
  type RightDockPane,
  type RightDockPaneKind,
  type RightDockThreadState,
  toggleSingletonPaneInState,
  toggleTerminalPaneInState,
} from "../../rightDockStore.logic";
import { resolveFilePreviewWorkspaceRoot } from "../../routes/-chatThreadRoute.logic";
import type { SplitViewPanePanelState } from "../../splitViewStore";
import { useStore } from "../../store";
import {
  createProjectSelector,
  createSidebarThreadSummariesSelector,
  createSidechatSummariesForSourceSelector,
  createThreadWorkspaceMetadataSelector,
} from "../../storeSelectors";
import { canvasDockPaneIcons } from "../canvas/canvasPane";
import { useDesignCanvasAccess } from "../canvas/designCanvasAccess";
import { pullRequestDetailInputFromPane } from "../pullRequest/pullRequestDetail.logic";
import { usePullRequestPaneStateIcon } from "../pullRequest/usePullRequestPaneStateIcon";
import { toastManager } from "../ui/toast";
import { LazyBrowserPanel, LazyDevicePanel, LazyDiffPanel } from "./ChatThreadSurfacePrimitives";
import { PanelStateMessage } from "./PanelStateMessage";
import { RightDock } from "./RightDock";
import {
  buildRightDockPaneLabelOverrides,
  getRightDockPaneMeta,
  resolveRightDockLauncherItems,
} from "./rightDockPaneMeta";
import { SidechatDockPane, useSidechatDockPanePruning } from "./SidechatDockPane";
import { type RightDockVisibility, useSidechatShortcut } from "./useSidechatShortcut";

const PullRequestDockPane = lazy(() => import("../pullRequest/PullRequestDockPane"));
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

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const PRESERVE_OPEN_FLAG = { preserveOpen: true } as const;
const DIFF_INLINE_DEFAULT_WIDTH = "max(28rem, calc(50vw - 8rem))";
/** The narrowest dock, wherever it is hosted. */
export const THREAD_RIGHT_DOCK_MIN_WIDTH = 26 * 16;

/**
 * The dock's active browser or diff pane in the panel-state shape the chat shell still reads
 * (diff badge, toggle pressed state, transcript gating).
 */
export function rightDockChatPanelState(state: RightDockThreadState): SplitViewPanePanelState {
  const activePane = resolveActivePane(state);
  return {
    panel:
      activePane && (activePane.kind === "browser" || activePane.kind === "diff")
        ? activePane.kind
        : null,
    diffTurnId: activePane?.kind === "diff" ? activePane.diffTurnId : null,
    diffFilePath: activePane?.kind === "diff" ? activePane.diffFilePath : null,
    hasOpenedPanel: state.panes.length > 0,
    lastOpenPanel: "browser",
  };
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

/** Everything a host needs to drive one thread's dock (see useThreadRightDock). */
export type ThreadRightDockController = ReturnType<typeof useThreadRightDock>;

/**
 * One thread's dock: its state and the actions the chat header and shortcuts use on it. The
 * host renders it with ThreadRightDock and passes these toggles to its ChatView.
 */
export function useThreadRightDock({
  threadId,
  projectId,
  sidechatShortcutEnabled,
  visibility,
}: {
  threadId: ThreadId;
  projectId: ProjectId | null;
  /** ⌘⌥S toggles this thread's side chat while the host shows its dock. */
  sidechatShortcutEnabled: boolean;
  /**
   * A host that shows the dock on its own terms (Synara Infinity's inspector): the dock is
   * open or closed as the host says, and its toggles, tabs and collapse go through the host,
   * never changing the thread's own open flag (how that chat opens elsewhere). Its tabs still
   * change as usual.
   */
  visibility?: RightDockVisibility | null;
}) {
  const { t } = useTranslation();
  const storedDockState = useRightDockStore(
    useMemo(() => selectRightDockState(threadId), [threadId]),
  );
  const visibleOpen = visibility ? visibility.open : null;
  const dockState = useMemo(
    () =>
      visibleOpen === null || visibleOpen === storedDockState.open
        ? storedDockState
        : { ...storedDockState, open: visibleOpen },
    [storedDockState, visibleOpen],
  );
  const openPane = useRightDockStore((store) => store.openPane);
  const toggleSingletonPane = useRightDockStore((store) => store.toggleSingletonPane);
  const closePane = useRightDockStore((store) => store.closePane);
  const removePane = useRightDockStore((store) => store.removePane);
  const setDockOpen = useRightDockStore((store) => store.setDockOpen);
  const setActivePane = useRightDockStore((store) => store.setActivePane);

  // Open, select and toggle tabs. With a host's visibility the thread's own flag stays as it
  // is and the host shows (or hides) the dock instead.
  const tabOptions = visibility ? PRESERVE_OPEN_FLAG : undefined;
  const setOpen = (open: boolean) => {
    if (visibility) visibility.setOpen(open);
    else setDockOpen(threadId, open);
  };
  const openTab = (input: Omit<OpenPaneInput, "paneId">) => {
    openPane(threadId, input, tabOptions);
    visibility?.setOpen(true);
  };
  const selectTab = (paneId: string) => {
    setActivePane(threadId, paneId, tabOptions);
    visibility?.setOpen(true);
  };
  const toggleTab = (input: Omit<OpenPaneInput, "paneId">) => {
    if (!visibility) {
      toggleSingletonPane(threadId, input);
      return;
    }
    // The same switch as the dock's own toggle, read against the dock as shown.
    const shown = {
      ...selectRightDockState(threadId)(useRightDockStore.getState()),
      open: visibility.readOpen(),
    };
    if (toggleSingletonPaneInState(shown, { ...input, paneId: "toggle" }).open) openTab(input);
    else visibility.setOpen(false);
  };
  // Closing the last tab collapses the dock. The thread's own dock does that in the store; a
  // host that owns visibility is told, so its dock collapses the same way.
  const collapseIfEmpty = () => {
    if (!visibility) return;
    if (selectRightDockState(threadId)(useRightDockStore.getState()).panes.length === 0) {
      visibility.setOpen(false);
    }
  };
  const closeTab = (paneId: string) => {
    closePane(threadId, paneId);
    collapseIfEmpty();
  };
  const activeProject = useStore(useMemo(() => createProjectSelector(projectId), [projectId]));
  const threadWorkspaceMetadata = useStore(
    useMemo(() => createThreadWorkspaceMetadataSelector(threadId), [threadId]),
  );
  const draftThread = useComposerDraftStore(
    (store) => store.draftThreadsByThreadId[threadId] ?? null,
  );
  // File preview must follow the same runtime cwd as chat markdown, diffs, and git:
  // worktree-backed threads resolve links against their materialized worktree.
  const workspaceRoot = resolveFilePreviewWorkspaceRoot({
    projectCwd: activeProject?.cwd ?? null,
    threadEnvMode: threadWorkspaceMetadata.envMode ?? draftThread?.envMode ?? null,
    threadWorktreePath: threadWorkspaceMetadata.worktreePath ?? draftThread?.worktreePath ?? null,
    threadWorkingDirectory:
      threadWorkspaceMetadata.workingDirectory ?? draftThread?.workingDirectory ?? null,
  });
  const dockGitRepositoryQuery = useQuery(gitBranchesQueryOptions(workspaceRoot));
  const hasGitRepository = dockGitRepositoryQuery.data?.isRepo === true;
  const dockDiffTotals = useRepoDiffTotals({
    gitCwd: workspaceRoot,
    isGitRepo: hasGitRepository,
  });
  const hasDeviceSupport = useDeviceSupport();
  const launcherItems = resolveRightDockLauncherItems(
    {
      hasWorkspace: workspaceRoot !== null,
      hasGitRepository,
      hasReview: dockDiffTotals.fileCount > 0,
      hasDeviceSupport,
    },
    t,
  );
  const addMenuKinds = launcherItems.map(({ kind }) => kind);

  const activePane = resolveActivePane(dockState);
  const { activePaneRuntimeMode, requestActivePaneLive, requestImmediateHydration } =
    useDockPaneRuntimeActivation({ threadId, activePane });
  const chatPanelState = rightDockChatPanelState(dockState);

  const toggleDiff = () => {
    requestImmediateHydration("diff");
    toggleTab({ kind: "diff" });
  };
  const toggleBrowser = () => {
    requestImmediateHydration("browser");
    toggleTab({ kind: "browser" });
  };
  const toggleDevice = () => {
    requestImmediateHydration("device");
    toggleTab({ kind: "device" });
  };
  const toggleRightDock = () => {
    setOpen(!dockState.open);
  };
  // The keyboard toggle for a terminal beside the chat (see toggleTerminalPaneInState).
  const toggleDockTerminal = () => {
    requestImmediateHydration("terminal");
    if (!visibility) {
      toggleDockTerminalPane(threadId);
      return;
    }
    // The same switch, read against the dock as the host shows it.
    const shown = {
      ...selectRightDockState(threadId)(useRightDockStore.getState()),
      open: visibility.readOpen(),
    };
    const next = toggleTerminalPaneInState(shown, { paneId: "toggle" });
    if (!next.open) {
      visibility.setOpen(false);
      requestComposerFocus(threadId);
      return;
    }
    if (next.activePaneId !== null && next.activePaneId !== "toggle") selectTab(next.activePaneId);
    else openTab({ kind: "terminal" });
  };
  const openBrowserUrl = () => {
    requestImmediateHydration("browser");
    openTab({ kind: "browser" });
  };
  const openTurnDiff = (turnId: TurnId, filePath?: string) => {
    requestImmediateHydration("diff");
    openTab({
      kind: "diff",
      diffTurnId: turnId,
      diffFilePath: filePath ?? null,
    });
  };

  // Sidechat tab labels only need thread titles, so subscribe to the coarse
  // sidebar-summary selector (turn-level changes) instead of the full thread
  // selector, which re-emits on every streaming token of any thread and would
  // otherwise re-render the entire chat surface + right dock + active pane.
  const threadSummaries = useStore(useMemo(() => createSidebarThreadSummariesSelector(), []));
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const existingThreadIds = useMemo(
    () => new Set(threadSummaries.map((thread) => thread.id)),
    [threadSummaries],
  );
  useSidechatDockPanePruning({
    hostId: threadId,
    dockState,
    existingThreadIds,
    threadsHydrated,
    removePane,
  });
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
  const canvasAccess = useDesignCanvasAccess();
  const canvasPaneIcons = useMemo(
    () => (canvasAccess === "granted" ? canvasDockPaneIcons(dockState.panes) : undefined),
    [canvasAccess, dockState.panes],
  );
  const paneIconOverrides =
    pullRequestPane && pullRequestPaneStateIcon
      ? { ...canvasPaneIcons, [pullRequestPane.id]: pullRequestPaneStateIcon }
      : canvasPaneIcons;

  const createSidechat = async () => {
    // Reuse /side so the current model, permissions and workspace stay inherited.
    requestImmediateHydration("sidechat");
    try {
      const create = await waitForSidechatCreator(threadId);
      if (!create) {
        toastManager.add({
          type: "warning",
          title: t("chat:sideChatIsUnavailable"),
          description: t("chat:openAServerBackedMainThreadBeforeStartingA"),
        });
        return;
      }
      await create();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("chat:couldNotStartSideChat"),
        description:
          error instanceof Error ? error.message : t("chat:anErrorOccurredWhileCreatingSideChat"),
      });
    }
  };
  const shortcutConfig = useQuery(serverConfigQueryOptions());
  const sourceSidechats = useStore(
    useMemo(() => createSidechatSummariesForSourceSelector(threadId), [threadId]),
  );
  useSidechatShortcut({
    threadId,
    enabled: sidechatShortcutEnabled,
    keybindings: shortcutConfig.data?.keybindings ?? EMPTY_KEYBINDINGS,
    sidechats: sourceSidechats,
    createSidechat,
    revealSidechat: () => requestImmediateHydration("sidechat"),
    onHidden: () => requestComposerFocus(threadId),
    visibility: visibility ?? null,
  });

  const onReferenceInChat = useCallback(
    (reference: ChatFileReference) => appendChatFileReference(threadId, reference),
    [threadId],
  );
  const onAskWhyInChat = useCallback(
    (reference: ChatFileReference) =>
      appendComposerPromptText(threadId, buildWhyLinesPrompt(reference)),
    [threadId],
  );
  const onCommentInChat = useCallback(
    (comment: FileCommentSelection) => addChatFileComment(threadId, comment),
    [threadId],
  );

  return {
    threadId,
    projectId,
    dockState,
    activePane,
    workspaceRoot,
    hasDeviceSupport,
    launcherItems,
    addMenuKinds,
    activePaneRuntimeMode,
    requestActivePaneLive,
    requestImmediateHydration,
    chatPanelState,
    toggleDiff,
    toggleBrowser,
    toggleDevice,
    toggleRightDock,
    toggleDockTerminal,
    openBrowserUrl,
    openTurnDiff,
    setOpen,
    openTab,
    selectTab,
    closeTab,
    collapseIfEmpty,
    threadSummaries,
    existingThreadIds,
    paneLabelOverrides,
    paneIconOverrides,
    canvasAccess,
    createSidechat,
    onReferenceInChat,
    onAskWhyInChat,
    onCommentInChat,
  };
}

/** The dock of `dock`'s thread, with every pane renderer, as the host lays it out. */
export function ThreadRightDock({
  dock,
  widthStorageKey,
  shouldAcceptWidth,
  openWidthFraction,
  floatingBrowserVisible,
  onEditDiffFile,
  onOpenDirectory,
}: {
  dock: ThreadRightDockController;
  widthStorageKey: string;
  shouldAcceptWidth: (context: { nextWidth: number; wrapper: HTMLElement }) => boolean;
  /** RightDock's share of the shell until a width is saved; 0 keeps the dock's default width. */
  openWidthFraction?: number;
  /** A floating browser owns the live guest; the dock's browser stays a preview. */
  floatingBrowserVisible?: boolean;
  /** "Edit" on a diff file; without it the diff panel opens the file its own way. */
  onEditDiffFile?: (request: DiffFileEditRequest) => void;
  /** A file tab that turned out to be a folder: the host closes it and opens the folder. */
  onOpenDirectory?: (paneId: string, path: string) => boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { settings: appSettings } = useAppSettings();
  const removePane = useRightDockStore((store) => store.removePane);
  const movePane = useRightDockStore((store) => store.movePane);
  const updatePane = useRightDockStore((store) => store.updatePane);
  const { threadId, projectId, dockState, activePane, workspaceRoot, canvasAccess } = dock;
  const state = dockState;
  const floatingBrowser = floatingBrowserVisible ?? false;

  const handleAddDockPane = (kind: RightDockPaneKind) => {
    if (kind === "sidechat") {
      void dock.createSidechat();
      return;
    }
    dock.requestImmediateHydration(kind);
    dock.openTab({ kind });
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
              threadId={threadId}
              onClosePanel={() => dock.closeTab(pane.id)}
              runtimeMode={context.runtimeMode}
              onRequestLive={dock.requestActivePaneLive}
            />
          </Suspense>
        );
      case "device":
        return (
          <Suspense fallback={<PanelStateMessage>{t("chat:loadingSimulator")}</PanelStateMessage>}>
            <LazyDevicePanel
              mode="sidebar"
              threadId={threadId}
              onClosePanel={() => dock.closeTab(pane.id)}
              runtimeMode={context.runtimeMode}
              isVisible={context.isVisible}
              onRequestLive={dock.requestActivePaneLive}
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
              hostThreadId={threadId}
              pollingEnabled={context.isVisible}
              onClose={() => dock.closeTab(pane.id)}
              onSelectPullRequest={(number) =>
                updatePane(threadId, pane.id, {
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
            threadId={threadId}
            panelState={{
              panel: "diff",
              diffTurnId: pane.diffTurnId,
              diffFilePath: pane.diffFilePath,
            }}
            onUpdatePanelState={(patch) =>
              updatePane(threadId, pane.id, {
                diffTurnId: patch.diffTurnId ?? null,
                diffFilePath: patch.diffFilePath ?? null,
              })
            }
            onClosePanel={() => dock.closeTab(pane.id)}
            {...(onEditDiffFile ? { onEditFile: onEditDiffFile } : {})}
            liveRefreshEnabled={context.isActive && state.open}
            queriesEnabled={context.isActive && state.open}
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
              hostThreadId={threadId}
              projectId={projectId}
              isActive={context.isActive && state.open}
              onClosePanel={() => removePane(threadId, pane.id)}
            />
          </Suspense>
        );
      case "git":
        return (
          <Suspense fallback={<PanelStateMessage>{t("chat:loadingGit")}</PanelStateMessage>}>
            <GitPanel
              hostThreadId={threadId}
              projectId={projectId}
              onClose={() => dock.closeTab(pane.id)}
            />
          </Suspense>
        );
      case "explorer":
        return (
          <Suspense fallback={<PanelStateMessage>{t("chat:loadingExplorer")}</PanelStateMessage>}>
            <DockExplorerPane
              threadId={threadId}
              workspaceRoot={workspaceRoot}
              isVisible={context.isVisible}
              onReferenceInChat={dock.onReferenceInChat}
              onAskWhyInChat={dock.onAskWhyInChat}
              onCommentInChat={dock.onCommentInChat}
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
              onReferenceInChat={dock.onReferenceInChat}
              onAskWhyInChat={dock.onAskWhyInChat}
              onCommentInChat={dock.onCommentInChat}
              {...(onOpenDirectory
                ? { onOpenDirectory: (filePath: string) => onOpenDirectory(pane.id, filePath) }
                : {})}
            />
          </Suspense>
        );
      case "subagents":
        return (
          <Suspense fallback={null}>
            <SubagentsDockPane hostThreadId={threadId} />
          </Suspense>
        );
      case "artifact":
        return pane.artifactId ? (
          <Suspense
            fallback={<PanelStateMessage>{t("workspace:artifactLoading")}</PanelStateMessage>}
          >
            <ArtifactDockPane
              threadId={threadId}
              artifactId={pane.artifactId}
              onClose={() => dock.closeTab(pane.id)}
            />
          </Suspense>
        ) : (
          <RightDockPanePlaceholder kind={pane.kind} />
        );
      case "canvas":
        // Without Synara Pro the pane shows the locked view; the canvas itself never mounts.
        if (canvasAccess !== "granted")
          return (
            <Suspense fallback={null}>
              <CanvasDockPaneLocked
                hostThreadId={threadId}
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
              hostThreadId={threadId}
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
            <BackgroundTasksDockPane hostThreadId={threadId} />
          </Suspense>
        );
      case "sidechat":
        return (
          <SidechatDockPane
            pane={pane}
            runtimeMode={context.runtimeMode}
            threadExists={pane.threadId !== null && dock.existingThreadIds.has(pane.threadId)}
          />
        );
      default:
        return <RightDockPanePlaceholder kind={pane.kind} />;
    }
  };

  const handleSelectDockPane = (paneId: string) => {
    dock.requestImmediateHydration(dockState.panes.find((pane) => pane.id === paneId)?.kind);
    dock.selectTab(paneId);
  };

  return (
    <RightDock
      state={state}
      minWidth={THREAD_RIGHT_DOCK_MIN_WIDTH}
      defaultWidth={DIFF_INLINE_DEFAULT_WIDTH}
      {...(openWidthFraction !== undefined ? { openWidthFraction } : {})}
      widthStorageKey={widthStorageKey}
      shouldAcceptWidth={shouldAcceptWidth}
      addMenuKinds={dock.addMenuKinds}
      launcherItems={dock.launcherItems}
      motionKey={threadId}
      activePaneRuntimeMode={
        floatingBrowser && activePane?.kind === "browser" ? "preview" : dock.activePaneRuntimeMode
      }
      browserRuntimeMode={floatingBrowser ? "preview" : "live"}
      {...(dock.paneLabelOverrides ? { paneLabelOverrides: dock.paneLabelOverrides } : {})}
      {...(dock.paneIconOverrides ? { paneIconOverrides: dock.paneIconOverrides } : {})}
      onSelectPane={handleSelectDockPane}
      onClosePane={(paneId) => {
        if (dockState.panes.find((pane) => pane.id === paneId)?.kind === "terminal") {
          void closeDockTerminalPane({
            hostThreadId: threadId,
            paneId,
            confirmationEnabled: appSettings.confirmTerminalTabClose,
          }).then(dock.collapseIfEmpty);
          return;
        }
        if (dockState.panes.find((pane) => pane.id === paneId)?.kind !== "explorer") {
          dock.closeTab(paneId);
          return;
        }
        void flushWorkspaceEditors(queryClient, workspaceRoot).then((saved) => {
          if (saved) dock.closeTab(paneId);
        });
      }}
      onMovePane={(paneId, overPaneId) => movePane(threadId, paneId, overPaneId)}
      onCollapse={() => dock.setOpen(false)}
      onOpenChange={dock.setOpen}
      onAddPane={handleAddDockPane}
      renderPane={renderDockPane}
    />
  );
}
