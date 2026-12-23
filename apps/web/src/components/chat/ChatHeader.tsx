import { ChatComputerLabel } from "../hosts/ComputerPicker";

import {
  type EditorId,
  type ProjectId,
  type ProjectScript,
  PROVIDER_DISPLAY_NAMES,
  type ProviderKind,
  type ResolvedKeybindingsConfig,
  type ThreadId,
} from "@synara/contracts";
import { isGenericChatThreadTitle } from "@synara/shared/chatThreads";
import React, { useEffect, useRef, useState } from "react";
import type { ThreadPrimarySurface } from "../../types";
import GitActionsControl from "../GitActionsControl";
import {
  CheckIcon,
  FoldersIcon,
  HandoffIcon,
  HistoryIcon,
  MessageCircleIcon,
  LayoutAlignRightIcon,
  LayoutRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
  TerminalIcon,
  WorkflowIcon,
  XIcon,
  GitBranchIcon,
} from "~/lib/icons";
import { formatRelativeTime } from "~/lib/relativeTime";
import {
  CHAT_HEADER_TOGGLE_CLASS_NAME,
  ChatHeaderGroupDivider,
  ChatHeaderIconButton,
  SurfaceChipIcon,
  SurfaceTabChip,
  SurfaceTabStrip,
} from "./chatHeaderControls";
import { DiffStat } from "../ui/diff-stat";
import { IconButton } from "../ui/icon-button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ComposerPickerMenuPopup } from "./ComposerPickerMenuPopup";
import { OpenInPicker } from "./OpenInPicker";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SidebarHeaderNavigationControls } from "../SidebarHeaderNavigationControls";
import ProjectScriptsControl, { type NewProjectScriptInput } from "../ProjectScriptsControl";
import { Toggle } from "../ui/toggle";
import { useAppSettings } from "../../appSettings";
import { useStore } from "../../store";
import { createSidebarDisplayThreadsSelector } from "../../storeSelectors";
import { sortThreadsForSidebar } from "../Sidebar.logic";
import {
  useOpenThreadTabs,
  useReadRouteThreadId,
  useRecordOpenThreadTab,
} from "../../hooks/useOpenThreadTabs";
import { useOptimisticTabSelection } from "../../hooks/useOptimisticTabSelection";
import { closeOpenThreadTab, createOpenThreadTabCloseQueue } from "../../openThreadTabs.logic";
import { useOpenThreadTabsStore } from "../../openThreadTabsStore";
import { StatusDot } from "~/components/ui/status-chip";
import { cn } from "~/lib/utils";
import { useOpenFavoriteEditorShortcut } from "~/hooks/useOpenFavoriteEditorShortcut";
import type { RepoDiffTotals } from "~/hooks/useRepoDiffTotals";
import { ProviderIcon } from "../ProviderIcon";
import { ProviderUsageMenuControl } from "../ProviderUsageMenuControl";
import { EnvironmentToggle, type EnvironmentToggleState } from "./environment/EnvironmentToggle";
import { SurfacePanelToggle, type SurfacePanelToggleState } from "./chatHeaderControls";
import type { ThreadHandoffTarget } from "~/lib/threadHandoff";
import type { ProjectAppearance } from "~/lib/projectAppearance";
import { useTranslation } from "~/i18n";
import { ProjectSidebarIcon } from "../ProjectSidebarIcon";

const HEADER_COMPACT_BREAKPOINT = 700;

/**
 * Controls a host surface adds to a chat pane's own header (Synara Infinity's move handle and
 * full-screen button). A header with pane chrome sits inside a canvas, not at the window's
 * edge, so it is no window drag region.
 */
export interface ChatPaneChrome {
  /** Before the title. */
  readonly leading?: React.ReactNode;
  /** Before the pane's close button. */
  readonly trailing?: React.ReactNode;
  /** Right after the title (an Infinity pane's status). */
  readonly titleTrailing?: React.ReactNode;
  /**
   * The title an empty chat shows (a draft on its landing), whose header otherwise drops the
   * title row: a pane among others still says what it is.
   */
  readonly emptyTitle?: string;
  /**
   * A narrow pane: the actions other than the side panel, the pane's own controls and close
   * sit behind one "…" button, so the title keeps its room.
   */
  readonly collapseActions?: boolean;
  /** Last behind "…", once the chat has started. */
  readonly overflowAction?: {
    readonly label: string;
    readonly icon: React.ReactNode;
    readonly onSelect: () => void;
  };
}

/** The project a chat works in, named before its title ("synara / Fix reconnect backoff"). */
export interface ChatHeaderProjectCrumbData {
  readonly name: string;
  readonly cwd: string;
  readonly appearance: ProjectAppearance | null;
}

/** The project's icon and name, then a slash before the title. Shared by Infinity's panes. */
export function ChatHeaderProjectCrumb({ crumb }: { crumb: ChatHeaderProjectCrumbData }) {
  return (
    <>
      <span
        // ps-px leaves room for the logo's 1px outer ring, which the header's
        // overflow-hidden row would otherwise clip on the left edge. It keeps its own width
        // (up to 40% of the row): in a narrow row the title gives way first, so a short
        // project name never shrinks to "sy…".
        className="flex min-w-0 max-w-[40%] shrink-0 items-center gap-1.5 ps-px text-muted-foreground"
        title={crumb.name}
      >
        <ProjectSidebarIcon
          cwd={crumb.cwd}
          expanded={false}
          appearance={crumb.appearance}
          glyphClassName="size-3.5 shrink-0"
        />
        <span className="truncate font-system-ui text-ui">{crumb.name}</span>
      </span>
      <span aria-hidden className="shrink-0 text-ui text-[var(--color-text-foreground-tertiary)]">
        /
      </span>
    </>
  );
}

interface ChatHeaderProps {
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadEntryPoint: ThreadPrimarySurface;
  activeProvider: ProviderKind;
  activeProjectName: string | undefined;
  // The project the chat belongs to, shown ahead of the title ("project / chat") when the
  // row has no tabs. Null for chats outside a project (home chats, groups).
  projectCrumb?: ChatHeaderProjectCrumbData | null;
  threadBreadcrumbs: ReadonlyArray<{
    threadId: ThreadId;
    title: string;
  }>;
  className?: string;
  threadTabs?: React.ReactNode;
  hideSidebarControls?: boolean;
  hideHandoffControls?: boolean;
  minimalChrome?: boolean;
  isGitRepo: boolean;
  openInTarget: string | null;
  activeProjectScripts: ProjectScript[] | undefined;
  preferredScriptId: string | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  diffToggleShortcutLabel: string | null;
  handoffActionLabel: string;
  handoffDisabled: boolean;
  handoffActionTargets: ReadonlyArray<ThreadHandoffTarget>;
  showHandoffAction?: boolean;
  showHeaderActions?: boolean;
  gitCwd: string | null;
  diffTotals: RepoDiffTotals;
  showGitActions?: boolean;
  showDiffToggle?: boolean;
  diffOpen: boolean;
  diffDisabledReason?: string | null;
  rightDockOpen?: boolean;
  onToggleRightDock?: () => void;
  surfaceMode?: "single" | "split";
  isSidechat?: boolean;
  environment?: EnvironmentToggleState | null;
  projectPanel?: SurfacePanelToggleState | null;
  libraryPanel?: SurfacePanelToggleState | null;
  editorChatControls?: {
    projectId: ProjectId;
    activeSurface: "chat" | "terminal";
    terminalAvailable: boolean;
    terminalHasRunningActivity: boolean;
    onNewChat: () => void;
    onNewTerminal: () => void;
    onOpenChat: (threadId: ThreadId) => Promise<unknown>;
    onOpenTerminal: () => void;
    onCloseTerminal: () => void;
  } | null;
  onRunProjectScript: (script: ProjectScript) => void;
  onAddProjectScript: (input: NewProjectScriptInput) => Promise<void>;
  onUpdateProjectScript: (scriptId: string, input: NewProjectScriptInput) => Promise<void>;
  onDeleteProjectScript: (scriptId: string) => Promise<void>;
  onToggleDiff: () => void;
  onRegisterCommitAndPushTrigger?: (trigger: (() => void) | null) => void;
  onCreateHandoff: (target: ThreadHandoffTarget) => void;
  onContinueHandoff: (target: ThreadHandoffTarget) => void;
  onNavigateToThread: (threadId: ThreadId) => void;
  onRenameThread: () => void;
  onCloseThreadPane?: () => void;
  paneChrome?: ChatPaneChrome | null;
}

const EDITOR_CHAT_HISTORY_LIMIT = 30;

function EditorChatHistoryMenu(props: {
  projectId: ProjectId;
  activeThreadId: ThreadId;
  onNavigateToThread: (threadId: ThreadId) => void;
}) {
  const { t, formatLocale } = useTranslation();

  const { settings } = useAppSettings();
  const selectDisplayThreads = createSidebarDisplayThreadsSelector({
    hideAutomationRunThreads: !settings.showAutomationRunThreads,
  });
  const displayThreads = useStore(selectDisplayThreads);
  const historyThreads = sortThreadsForSidebar(
    displayThreads.filter((thread) => thread.projectId === props.projectId),
    settings.sidebarThreadSortOrder,
    { attentionFirst: settings.sidebarThreadAttentionFirst },
  ).slice(0, EDITOR_CHAT_HISTORY_LIMIT);

  return (
    <Menu modal={false}>
      <MenuTrigger
        render={
          <IconButton
            variant="ghost"
            size="icon-xs"
            label={t("chat:header_chatHistory")}
            title={t("chat:header_chatHistory")}
            className="size-5 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <HistoryIcon className="size-3.5" />
          </IconButton>
        }
      />
      <ComposerPickerMenuPopup align="start" side="bottom" sideOffset={6} className="w-72 min-w-72">
        {historyThreads.length === 0 ? (
          <MenuItem disabled>{t("chat:header_noChatsInProject")}</MenuItem>
        ) : (
          historyThreads.map((thread) => (
            <MenuItem
              key={thread.id}
              onClick={() => {
                if (thread.id !== props.activeThreadId) {
                  props.onNavigateToThread(thread.id);
                }
              }}
            >
              <ProviderIcon
                provider={thread.session?.provider ?? thread.modelSelection.provider}
                tone="header"
                className="size-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate">{thread.title}</span>
              {thread.id === props.activeThreadId ? (
                <CheckIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
                  {formatRelativeTime(
                    thread.updatedAt ?? thread.createdAt,
                    undefined,
                    formatLocale,
                  )}
                </span>
              )}
            </MenuItem>
          ))
        )}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

function EditorRailTabs(props: {
  projectId: ProjectId;
  activeThreadId: ThreadId;
  activeSurface: "chat" | "terminal";
  terminalAvailable: boolean;
  terminalHasRunningActivity: boolean;
  onNewChat: () => void;
  onNewTerminal: () => void;
  onOpenChat: (threadId: ThreadId) => Promise<unknown>;
  onOpenTerminal: () => void;
  onCloseTerminal: () => void;
}) {
  const { t } = useTranslation();

  useRecordOpenThreadTab(props.activeSurface === "chat" ? props.activeThreadId : null);
  const chatTabs = useOpenThreadTabs({
    activeThreadId: props.activeThreadId,
    projectId: props.projectId,
  });
  const closeThreadTab = useOpenThreadTabsStore((state) => state.closeThreadTab);
  const readRouteThreadId = useReadRouteThreadId();
  const [enqueueClose] = useState(createOpenThreadTabCloseQueue);
  const activeTabKey = props.activeSurface === "chat" ? props.activeThreadId : "terminal";
  const {
    shownKey: shownTabKey,
    select: selectChatTab,
    cancel: cancelChatTabSelection,
  } = useOptimisticTabSelection<string>({
    activeKey: activeTabKey,
    hasTab: (key) => chatTabs.some((tab) => tab.threadId === key),
    activate: (key) => props.onOpenChat(key as ThreadId),
  });
  const [terminalTabOpen, setTerminalTabOpen] = useState(props.terminalAvailable);
  // Timeout-0 keeps the state write asynchronous (no pre-paint render), which keeps this component eligible for React Compiler.
  useEffect(() => {
    if (!props.terminalAvailable) {
      return;
    }
    const timeoutId = window.setTimeout(() => {
      setTerminalTabOpen(true);
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [props.terminalAvailable]);
  const terminalTabVisible = terminalTabOpen || props.terminalAvailable;
  const tabCount = chatTabs.length + (terminalTabVisible ? 1 : 0);
  const shouldShowTabs =
    tabCount > 1 ||
    (props.activeSurface === "chat" &&
      chatTabs.length > 0 &&
      !chatTabs.some((tab) => tab.threadId === props.activeThreadId));
  const newTerminalTab = () => {
    cancelChatTabSelection();
    setTerminalTabOpen(true);
    props.onNewTerminal();
  };
  const openTerminalTab = () => {
    cancelChatTabSelection();
    setTerminalTabOpen(true);
    props.onOpenTerminal();
  };
  const closeTerminalTab = () => {
    setTerminalTabOpen(false);
    props.onCloseTerminal();
  };
  const closeChatTab = (threadId: ThreadId) => {
    cancelChatTabSelection();
    void enqueueClose(() => {
      const openThreadIds = new Set(useOpenThreadTabsStore.getState().threadIds);
      return closeOpenThreadTab({
        tabs: chatTabs.filter((tab) => openThreadIds.has(tab.threadId)),
        closedThreadId: threadId,
        activeThreadId: props.activeSurface === "chat" ? readRouteThreadId() : null,
        closeTab: closeThreadTab,
        openTab: props.onOpenChat,
        replaceLastTab: terminalTabVisible
          ? async () => {
              openTerminalTab();
              return { ok: true, leavesRoute: false };
            }
          : undefined,
        readRouteThreadId,
      });
    });
  };

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
      <div className="flex shrink-0 items-center gap-0.5">
        <Menu modal={false}>
          <MenuTrigger
            render={
              <IconButton
                variant="ghost"
                size="icon-xs"
                label={t("chat:header_newEditorRailItem")}
                title={t("chat:header_new")}
                className="size-5 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <PlusIcon className="size-3.5" />
              </IconButton>
            }
          />
          <ComposerPickerMenuPopup
            align="start"
            side="bottom"
            sideOffset={6}
            className="w-44 min-w-44"
          >
            <MenuItem onClick={props.onNewChat}>
              <MessageCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span>{t("workspace:sections_newChat")}</span>
            </MenuItem>
            <MenuItem onClick={newTerminalTab}>
              <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span>{t("chat:workspace_newTerminalButton")}</span>
            </MenuItem>
          </ComposerPickerMenuPopup>
        </Menu>
        <EditorChatHistoryMenu
          projectId={props.projectId}
          activeThreadId={props.activeThreadId}
          onNavigateToThread={props.onOpenChat}
        />
      </div>
      {shouldShowTabs ? (
        <SurfaceTabStrip className="ml-auto" activeKey={shownTabKey}>
          {chatTabs.map((thread, index) => (
            <SurfaceTabChip
              key={thread.threadId}
              active={thread.threadId === shownTabKey}
              title={thread.title}
              label={t("chat:chat", { value0: index + 1 })}
              labelClassName="max-w-24"
              icon={
                <ProviderIcon
                  provider={thread.provider}
                  tone="header"
                  className="size-3 shrink-0"
                />
              }
              closeLabel={t("common:closeNamedItem", { title: thread.title })}
              onSelect={() => selectChatTab(thread.threadId)}
              onClose={() => closeChatTab(thread.threadId)}
            />
          ))}
          {terminalTabVisible ? (
            <SurfaceTabChip
              active={shownTabKey === "terminal"}
              title={t("workspace:viewportPane_terminal")}
              label={t("workspace:viewportPane_terminal")}
              labelClassName="max-w-24"
              icon={<TerminalIcon className="size-3 shrink-0 text-[var(--color-text-accent)]" />}
              trailing={
                props.terminalHasRunningActivity ? (
                  <StatusDot className="bg-emerald-500/80" />
                ) : null
              }
              onSelect={openTerminalTab}
              closeLabel={t("workspace:closeTerminal")}
              onClose={closeTerminalTab}
            />
          ) : null}
        </SurfaceTabStrip>
      ) : null}
    </div>
  );
}

export type ChatHeaderThreadIconKind = "none" | "provider" | "terminal";

function resolveChatHeaderThreadIconKind(
  entryPoint: ThreadPrimarySurface,
  title?: string,
): ChatHeaderThreadIconKind {
  if (entryPoint === "chat" && isGenericChatThreadTitle(title)) {
    return "none";
  }
  return entryPoint === "terminal" ? "terminal" : "provider";
}

const renderProviderIcon = (provider: ProviderKind | null, className: string) => {
  return (
    <ProviderIcon
      provider={provider}
      tone="header"
      className={className}
      fallback={<GitBranchIcon className={className} />}
    />
  );
};

export function ChatHeader({
  activeThreadId,
  activeThreadTitle,
  activeThreadEntryPoint,
  activeProvider,
  activeProjectName,
  projectCrumb: projectCrumbProp,
  threadBreadcrumbs,
  className,
  threadTabs,
  hideSidebarControls: hideSidebarControlsProp,
  hideHandoffControls: hideHandoffControlsProp,
  minimalChrome: minimalChromeProp,
  isGitRepo,
  openInTarget,
  activeProjectScripts,
  preferredScriptId,
  keybindings,
  availableEditors,
  diffToggleShortcutLabel,
  handoffActionLabel,
  handoffDisabled,
  handoffActionTargets,
  showHandoffAction: showHandoffActionProp,
  showHeaderActions: showHeaderActionsProp,
  gitCwd,
  diffTotals,
  showGitActions: showGitActionsProp,
  showDiffToggle: showDiffToggleProp,
  diffOpen,
  diffDisabledReason: diffDisabledReasonProp,
  rightDockOpen: rightDockOpenProp,
  onToggleRightDock,
  surfaceMode: surfaceModeProp,
  isSidechat: isSidechatProp,
  environment: environmentProp,
  projectPanel = null,
  libraryPanel = null,
  editorChatControls: editorChatControlsProp,
  onRunProjectScript,
  onAddProjectScript,
  onUpdateProjectScript,
  onDeleteProjectScript,
  onToggleDiff,
  onRegisterCommitAndPushTrigger,
  onCreateHandoff,
  onContinueHandoff,
  onNavigateToThread,
  onRenameThread,
  onCloseThreadPane,
  paneChrome: paneChromeProp,
}: ChatHeaderProps) {
  const { t } = useTranslation();
  const paneChrome = paneChromeProp ?? null;

  const hideSidebarControls = hideSidebarControlsProp ?? false;
  const hideHandoffControls = hideHandoffControlsProp ?? false;
  const showHandoffAction = showHandoffActionProp ?? true;
  const showHeaderActions = showHeaderActionsProp ?? true;
  const minimalChrome = minimalChromeProp ?? false;
  const showGitActions = showGitActionsProp ?? true;
  const showDiffToggle = showDiffToggleProp ?? true;
  const diffDisabledReason = diffDisabledReasonProp ?? null;
  const rightDockOpen = rightDockOpenProp ?? false;
  const surfaceMode = surfaceModeProp ?? "single";
  const isSidechat = isSidechatProp ?? false;
  const environment = environmentProp ?? null;
  const editorChatControls = editorChatControlsProp ?? null;
  const projectCrumb = projectCrumbProp ?? null;
  const headerRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const { additions: diffAdditions, deletions: diffDeletions, hasChanges } = diffTotals;

  useOpenFavoriteEditorShortcut({
    keybindings,
    availableEditors,
    openInTarget,
    enabled: Boolean(activeProjectName),
  });

  const isSplitPane = surfaceMode === "split";
  const showDiffTotals = hasChanges && !isSplitPane;
  const threadIconKind = resolveChatHeaderThreadIconKind(activeThreadEntryPoint, activeThreadTitle);
  const showSidechatTitleChip = isSidechat && compact;
  // A pane names an empty chat (its landing has no title row in a single chat).
  const emptyPaneTitle = minimalChrome ? (paneChrome?.emptyTitle ?? null) : null;
  const shownTitle = emptyPaneTitle ?? activeThreadTitle;

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const measure = () => setCompact(isSplitPane || el.clientWidth < HEADER_COMPACT_BREAKPOINT);
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(el);
    return () => observer.disconnect();
  }, [isSplitPane]);

  const togglesRightDock = onToggleRightDock !== undefined;
  const hasActionControls =
    !minimalChrome && (!hideHandoffControls || activeProjectScripts !== undefined);
  const rightPanelToggleControl = showDiffToggle ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            className={cn(
              CHAT_HEADER_TOGGLE_CLASS_NAME,
              togglesRightDock || !showDiffTotals
                ? "!size-7 [&_svg,&_[data-slot=central-icon]]:mx-0"
                : null,
            )}
            data-chat-dock-toggle={togglesRightDock ? "" : undefined}
            pressed={togglesRightDock ? rightDockOpen : diffOpen}
            onPressedChange={togglesRightDock ? onToggleRightDock : onToggleDiff}
            aria-label={
              togglesRightDock ? t("chat:toggleRightSidebar") : t("chat:header_toggleDiffPanel")
            }
            variant="default"
            size="xs"
            disabled={
              togglesRightDock ? false : !isGitRepo || (diffDisabledReason !== null && !diffOpen)
            }
          >
            {!togglesRightDock && showDiffTotals ? (
              <DiffStat
                className="font-system-ui text-ui-sm sm:text-ui-xs font-normal tracking-normal"
                insertions={diffAdditions}
                deletions={diffDeletions}
              />
            ) : null}
            <SurfaceChipIcon
              icon={
                (togglesRightDock ? rightDockOpen : diffOpen)
                  ? LayoutRightIcon
                  : LayoutAlignRightIcon
              }
              className="size-4"
            />
          </Toggle>
        }
      />
      <TooltipPopup side="bottom">
        {togglesRightDock
          ? rightDockOpen
            ? t("chat:closeRightSidebar")
            : t("chat:openRightSidebar")
          : !isGitRepo
            ? t("chat:header_diffPanelUnavailable")
            : diffDisabledReason && !diffOpen
              ? diffDisabledReason
              : diffToggleShortcutLabel
                ? t("chat:toggleDiffPanel", { value0: diffToggleShortcutLabel })
                : t("chat:header_toggleDiffPanel")}
      </TooltipPopup>
    </Tooltip>
  ) : null;

  const openTabThreadIds = useOpenThreadTabsStore((state) => state.threadIds);
  const openTabThreadIdSet = new Set(openTabThreadIds);
  const inlineThreadBreadcrumbs = threadBreadcrumbs.filter(
    (breadcrumb) => !openTabThreadIdSet.has(breadcrumb.threadId),
  );
  const renderBreadcrumbLinks = (breadcrumbs: typeof threadBreadcrumbs) =>
    breadcrumbs.map((breadcrumb, index) => (
      <React.Fragment key={breadcrumb.threadId}>
        {index > 0 ? (
          <span className="shrink-0 text-[var(--color-text-foreground-tertiary)]">/</span>
        ) : null}
        <button
          type="button"
          className="min-w-0 truncate transition-colors hover:text-muted-foreground"
          title={breadcrumb.title}
          onClick={() => onNavigateToThread(breadcrumb.threadId)}
        >
          {breadcrumb.title}
        </button>
      </React.Fragment>
    ));
  // Everything on the right but the side panel, the pane's own controls and close.
  const secondaryActions = (
    <>
      {!minimalChrome && !hideHandoffControls && !environment ? (
        <ProviderUsageMenuControl provider={activeProvider} />
      ) : null}
      {!minimalChrome && !hideHandoffControls && showHandoffAction ? (
        <Menu modal={false}>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <ChatHeaderIconButton
                      type="button"
                      tone="surface"
                      label={handoffActionLabel}
                      disabled={handoffDisabled || handoffActionTargets.length === 0}
                    />
                  }
                >
                  <HandoffIcon className="size-4 shrink-0" />
                </MenuTrigger>
              }
            />
            <TooltipPopup side="bottom">{handoffActionLabel}</TooltipPopup>
          </Tooltip>
          <ComposerPickerMenuPopup align="end" side="bottom" className="w-56 min-w-56">
            <MenuGroup>
              <MenuGroupLabel>{t("chat:continueInThisThread")}</MenuGroupLabel>
              {handoffActionTargets.map((target) => (
                <MenuItem
                  key={target.instanceId}
                  data-handoff-destination="this-thread"
                  onClick={() => onContinueHandoff(target)}
                >
                  {/* opacity-100 opts brand icons out of the option row's 80% icon dim. */}
                  {renderProviderIcon(target.provider, "size-3.5 shrink-0 opacity-100")}
                  <span>{target.label}</span>
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{t("chat:continueInANewThread")}</MenuGroupLabel>
              {handoffActionTargets.map((target) => (
                <MenuItem
                  key={target.instanceId}
                  data-handoff-destination="new-thread"
                  onClick={() => onCreateHandoff(target)}
                >
                  {renderProviderIcon(target.provider, "size-3.5 shrink-0 opacity-100")}
                  <span>{target.label}</span>
                </MenuItem>
              ))}
            </MenuGroup>
          </ComposerPickerMenuPopup>
        </Menu>
      ) : null}
      {!minimalChrome &&
      showHeaderActions &&
      activeProjectScripts &&
      activeProjectScripts.length > 0 ? (
        <ProjectScriptsControl
          scripts={activeProjectScripts}
          keybindings={keybindings}
          preferredScriptId={preferredScriptId}
          onRunScript={onRunProjectScript}
          onAddScript={onAddProjectScript}
          onUpdateScript={onUpdateProjectScript}
          onDeleteScript={onDeleteProjectScript}
        />
      ) : null}

      {!minimalChrome && environment && activeProjectName && showGitActions ? (
        <GitActionsControl
          gitCwd={gitCwd}
          activeThreadId={activeThreadId}
          hideQuickActionLabel
          visibleWhen="pull-available"
        />
      ) : null}

      {/* Environment: one button consolidating Open-in-editor and most git actions into
            the Environment panel. Pull still appears in this action cluster when the
            branch is behind. The right-side panel control stays beside it, acting as the
            multi-pane dock toggle on single chats and the legacy diff toggle in split hosts.
            Falls back to the legacy controls when no environment is resolved. */}
      {environment ? (
        <>
          {/* Actions on the left, panel toggles on the right. */}
          {hasActionControls ? <ChatHeaderGroupDivider /> : null}
          <EnvironmentToggle environment={environment} />
          {projectPanel ? (
            <SurfacePanelToggle
              state={projectPanel}
              icon={WorkflowIcon}
              ariaLabel={t("chat:toggleHubPanel")}
              tooltip={t("workspace:hub")}
            />
          ) : null}
          {libraryPanel ? (
            <SurfacePanelToggle
              state={libraryPanel}
              icon={FoldersIcon}
              ariaLabel={t("chat:toggleLibraryPanel")}
              tooltip={t("chat:library")}
            />
          ) : null}
        </>
      ) : (
        <>
          {/* Open in editor: dedicated split-button with an editor switcher; the project
                action control sits beside it as its own project command surface. */}
          {!minimalChrome && activeProjectName ? (
            <OpenInPicker
              keybindings={keybindings}
              availableEditors={availableEditors}
              openInTarget={openInTarget}
            />
          ) : null}

          {!minimalChrome && activeProjectName && showGitActions ? (
            <GitActionsControl
              gitCwd={gitCwd}
              activeThreadId={activeThreadId}
              hideQuickActionLabel={compact}
              onRegisterCommitAndPushTrigger={onRegisterCommitAndPushTrigger}
            />
          ) : null}
        </>
      )}
    </>
  );
  const collapseActions = paneChrome?.collapseActions === true;
  const hasSecondaryActions =
    !minimalChrome &&
    ((!hideHandoffControls && (!environment || showHandoffAction)) ||
      (showHeaderActions && (activeProjectScripts?.length ?? 0) > 0) ||
      environment !== null ||
      paneChrome?.overflowAction !== undefined ||
      Boolean(activeProjectName));
  return (
    <div ref={headerRef} className={cn("flex min-w-0 flex-1 items-center gap-2", className)}>
      <div
        className={cn(
          // Keep the whole leading/header surface draggable when the chat pane
          // is mounted inside the frameless Electron window. Interactive
          // descendants are excluded by the shared `.drag-region` rules and
          // their explicit no-drag controls, while the empty space between
          // them remains a reliable caption target. A pane on a canvas (pane chrome)
          // is not at the window's edge, so it is no caption target.
          paneChrome === null && "drag-region",
          "flex min-w-0 flex-1 items-center",
          editorChatControls ? "h-full overflow-visible" : "overflow-hidden",
          "gap-2 sm:gap-3",
        )}
      >
        {hideSidebarControls ? null : (
          <SidebarHeaderNavigationControls
            className="md:pe-1"
            collapsedGapClassName="-me-2 sm:-me-3"
          />
        )}
        {paneChrome?.leading ?? null}
        {threadTabs ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {!minimalChrome && inlineThreadBreadcrumbs.length > 0 ? (
              <div className="flex min-w-0 max-w-[30%] shrink-0 items-center gap-1 overflow-hidden text-ui-sm text-[var(--color-text-foreground-tertiary)]">
                {renderBreadcrumbLinks(inlineThreadBreadcrumbs)}
                <span className="shrink-0 text-[var(--color-text-foreground-tertiary)]">/</span>
              </div>
            ) : null}
            {threadTabs}
            <ChatComputerLabel />
          </div>
        ) : (
          <div
            className={cn(
              "flex min-w-0 flex-1 items-center gap-2",
              editorChatControls && "h-full",
              minimalChrome && emptyPaneTitle === null && "hidden",
            )}
          >
            <div
              className={cn(
                "flex min-w-0 flex-1 flex-col",
                editorChatControls && "h-full justify-center",
              )}
            >
              {threadBreadcrumbs.length > 0 ? (
                <div className="flex min-w-0 items-center gap-1 overflow-hidden text-ui-sm text-[var(--color-text-foreground-tertiary)]">
                  {renderBreadcrumbLinks(threadBreadcrumbs)}
                </div>
              ) : null}
              <div
                className={cn("flex min-w-0 items-center gap-2", editorChatControls && "h-full")}
              >
                {projectCrumb ? <ChatHeaderProjectCrumb crumb={projectCrumb} /> : null}
                <div
                  className={cn(
                    "flex min-w-0 items-center gap-2",
                    showSidechatTitleChip &&
                      "rounded-lg bg-secondary py-1 pl-2 pr-1 text-secondary-foreground",
                  )}
                >
                  {threadIconKind === "none" ? null : (
                    <span
                      className="inline-flex size-3.5 shrink-0 items-center justify-center"
                      title={
                        threadIconKind === "terminal"
                          ? t("workspace:viewportPane_terminal")
                          : PROVIDER_DISPLAY_NAMES[activeProvider]
                      }
                    >
                      {threadIconKind === "terminal" ? (
                        <TerminalIcon className="size-3.5 text-[var(--color-text-accent)]" />
                      ) : (
                        renderProviderIcon(activeProvider, "size-3.5")
                      )}
                    </span>
                  )}
                  <h2
                    className="max-w-[clamp(12rem,42vw,36rem)] truncate font-system-ui text-ui font-normal text-foreground [-webkit-app-region:no-drag]"
                    title={shownTitle}
                    onDoubleClick={() => onRenameThread()}
                  >
                    {shownTitle}
                  </h2>
                  <ChatComputerLabel />
                  {paneChrome?.titleTrailing ?? null}
                  {showSidechatTitleChip && !isSplitPane && onCloseThreadPane ? (
                    <IconButton
                      variant="chrome"
                      size="icon-xs"
                      label={t("chat:header_closeSelectedSide")}
                      tooltip={t("chat:header_closeSelectedSide")}
                      tooltipSide="bottom"
                      className="size-5 rounded-lg [-webkit-app-region:no-drag] [&_svg]:size-3"
                      onClick={(event) => {
                        event.stopPropagation();
                        onCloseThreadPane();
                      }}
                    >
                      <XIcon />
                    </IconButton>
                  ) : null}
                </div>
                {editorChatControls ? (
                  <EditorRailTabs
                    projectId={editorChatControls.projectId}
                    activeThreadId={activeThreadId}
                    activeSurface={editorChatControls.activeSurface}
                    terminalAvailable={editorChatControls.terminalAvailable}
                    terminalHasRunningActivity={editorChatControls.terminalHasRunningActivity}
                    onNewChat={editorChatControls.onNewChat}
                    onNewTerminal={editorChatControls.onNewTerminal}
                    onOpenChat={editorChatControls.onOpenChat}
                    onOpenTerminal={editorChatControls.onOpenTerminal}
                    onCloseTerminal={editorChatControls.onCloseTerminal}
                  />
                ) : null}
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
        {collapseActions ? (
          hasSecondaryActions ? (
            <ChatHeaderOverflowActions label={t("common:moreOptions")}>
              {secondaryActions}
              {paneChrome?.overflowAction ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PopoverClose
                        render={
                          <ChatHeaderIconButton
                            type="button"
                            tone="surface"
                            label={paneChrome.overflowAction.label}
                          />
                        }
                        onClick={paneChrome.overflowAction.onSelect}
                      >
                        {paneChrome.overflowAction.icon}
                      </PopoverClose>
                    }
                  />
                  <TooltipPopup side="bottom">{paneChrome.overflowAction.label}</TooltipPopup>
                </Tooltip>
              ) : null}
            </ChatHeaderOverflowActions>
          ) : null
        ) : (
          secondaryActions
        )}
        {rightPanelToggleControl}
        {paneChrome?.trailing ?? null}
        {isSplitPane && onCloseThreadPane ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <ChatHeaderIconButton
                  type="button"
                  tone="surface"
                  label={t("chat:closeChat")}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCloseThreadPane();
                  }}
                >
                  <XIcon className="size-4" />
                </ChatHeaderIconButton>
              }
            />
            <TooltipPopup side="bottom">{t("chat:closeChat")}</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
}

/** A narrow pane's "…": the header's other actions in a small floating row. */
function ChatHeaderOverflowActions({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ChatHeaderIconButton
                  type="button"
                  tone="surface"
                  label={label}
                  data-chat-header-overflow=""
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </PopoverTrigger>
          }
        />
        <TooltipPopup side="bottom">{label}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side="bottom"
        align="end"
        className="[--viewport-inline-padding:--spacing(1.5)]"
      >
        <div data-chat-header-overflow-actions="" className="-my-2.5 flex items-center gap-2">
          {children}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
