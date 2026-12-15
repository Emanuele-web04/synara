import { useRemoteProjectSpacesStore } from "../../remoteProjectSpacesStore";
import { REMOTE_PROJECT_SPACE_DRAG_MIME } from "../SpaceSwitcher";
import {
  Fragment,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEventHandler,
  type ReactNode,
} from "react";
import { useLocation } from "@tanstack/react-router";
import type { useSortable } from "@dnd-kit/sortable";
import { ThreadId } from "@synara/contracts";
import { CentralIcon } from "../../lib/central-icons";
import {
  ArchiveIcon,
  DeviceComputerIcon,
  EllipsisIcon,
  GlobeIcon,
  HandoffIcon,
  NewThreadIcon,
  PencilIcon,
  PinIcon,
  XIcon,
  type LucideIcon,
} from "../../lib/icons";
import { createClientPointMenuAnchor } from "../../lib/clientPointMenuAnchor";
import { pinActionLabel } from "../../lib/pin";
import { DEFAULT_PROJECT_ICON, projectColorValue } from "../../lib/projectAppearance";
import {
  type deriveWorkspaceProjectThreadRows,
  workspaceThreadKey,
  type WorkspaceProjectEntry,
  type WorkspaceThreadEntry,
} from "../../lib/hosts/workspaceSidebar";
import {
  readAvailableWorkspaceNavigation,
  readWorkspaceSessions,
  type WorkspaceSession,
} from "../../lib/hosts/workspaceSessions";
import type { WorkspaceSidebarActions } from "../../lib/hosts/workspaceFrame";
import { openWorkspacePath } from "../../lib/hosts/workspaceCommands";
import { SIDEBAR_HOVER_CARD_TRIGGER_PROPS } from "../sidebarHoverCardStyles";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import {
  THREAD_STATUS_LABEL_KEYS,
  resolveProjectStatusIndicator,
  resolveSidebarRootThreadId,
} from "../Sidebar.logic";
import { FolderIcon, FolderOpenIcon } from "~/lib/icons";
import { ProjectEmojiGlyph } from "../ProjectSidebarIcon";
import { SidebarIconButton } from "../SidebarIconButton";
import { SidebarProjectRowContent } from "../SidebarProjectRowContent";
import { SidebarSectionToolbar } from "../SidebarSectionToolbar";
import { SidebarStatusTrailingGlyph } from "../SidebarStatusTrailingGlyph";
import { SidebarThreadRowContent } from "../SidebarThreadRowContent";
import { SidebarRowHoverActions } from "../SidebarRowHoverActions";
import { ThreadRowQuickActions } from "../ThreadRowQuickActions";
import { SIDEBAR_TRAILING_ICON_CLASS } from "../sidebarGlyphs";
import { isThreadSettledForActivity } from "../SidebarActivityView.logic";
import {
  createSidebarThreadRowGestures,
  type SidebarThreadRowGestureProps,
} from "../sidebarThreadRowGestures";
import { RenameThreadDialog } from "../RenameThreadDialog";
import { RenameDialog } from "../RenameDialog";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
} from "../ui/menu";
import {
  ComposerPickerMenuPopup,
  ComposerPickerMenuSubPopup,
} from "../chat/ComposerPickerMenuPopup";
import { Kbd } from "../ui/kbd";
import {
  SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME,
  SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME,
  SidebarContextMenuIcon,
} from "../sidebarContextMenuStyles";
import {
  SidebarMenuButton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import {
  DISCLOSURE_INNER_CLASS,
  disclosureContentClassName,
  disclosureShellClassName,
} from "../../lib/disclosureMotion";
import {
  SIDEBAR_HEADER_ROW_CLASS_NAME,
  SIDEBAR_NESTED_LIST_OFFSET_CLASS_NAME,
  SIDEBAR_ROW_ACTIVE_CLASS_NAME,
  SIDEBAR_ROW_HOVER_CLASS_NAME,
  SIDEBAR_THREAD_ROW_BASE_CLASS_NAME,
  SIDEBAR_PROJECT_GROUP_CLASS_NAME,
  SIDEBAR_SESSION_HEIGHT_CLASS_NAME,
  sidebarHoverRevealHideClassName,
} from "../../sidebarRowStyles";
import { cn, randomUUID } from "../../lib/utils";
import { showUndoToast } from "../../lib/threadUndoToast";
import { readNativeApi } from "../../nativeApi";
import { useTranslation } from "~/i18n";
import { useRemoteThreadHandoffMenu } from "./RemoteThreadHandoffDialog";

type SortableProjectHandleProps = Pick<
  ReturnType<typeof useSortable>,
  "attributes" | "listeners" | "setActivatorNodeRef"
>;

type WorkspaceMenuState = { position: { x: number; y: number }; session: WorkspaceSession };

/** Destination projects under one heading per computer, in menu order. */
function groupHandoffChoicesByComputer<T extends { readonly computer: string }>(
  choices: readonly T[],
): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const choice of choices) {
    const group = groups.get(choice.computer);
    if (group) group.push(choice);
    else groups.set(choice.computer, [choice]);
  }
  return [...groups];
}

type WorkspaceRowMenuItem =
  | { label: string; icon: LucideIcon; onClick: () => void; separator?: boolean }
  // Custom rows (submenus) keep their place among the plain actions.
  | { key: string; node: ReactNode };

function WorkspaceRowMenu({
  menu,
  onClose,
  items,
  children,
  hasSubmenu,
}: {
  menu: WorkspaceMenuState | null;
  children?: ReactNode;
  onClose: () => void;
  items: readonly WorkspaceRowMenuItem[];
  hasSubmenu?: boolean;
}) {
  const anchor = useMemo(() => (menu ? createClientPointMenuAnchor(menu.position) : null), [menu]);
  if (!menu || !anchor) return null;
  const available = Boolean(readAvailableWorkspaceNavigation(menu.session)?.sidebar);
  return (
    <Menu
      open
      keepOpenOnSubmenuInteraction={hasSubmenu ?? Boolean(children)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ComposerPickerMenuPopup
        anchor={anchor}
        align="start"
        side="bottom"
        sideOffset={0}
        // Content-sized past the sidebar minimum, like the native chat menu.
        className={cn(SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME, "w-auto")}
      >
        {items.map((item) =>
          "node" in item ? (
            <Fragment key={item.key}>{item.node}</Fragment>
          ) : (
            <span key={item.label}>
              {item.separator ? <MenuSeparator /> : null}
              <MenuItem
                disabled={!available}
                className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() => {
                  onClose();
                  item.onClick();
                }}
              >
                <SidebarContextMenuIcon icon={item.icon} />
                <span>{item.label}</span>
              </MenuItem>
            </span>
          ),
        )}
        {children}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

async function runWorkspaceSidebarAction<T>(
  session: WorkspaceSession,
  action: (actions: WorkspaceSidebarActions) => Promise<T> | T,
): Promise<T> {
  try {
    const actions = readAvailableWorkspaceNavigation(session)?.sidebar;
    if (!actions)
      throw new Error("This computer is no longer available. Reconnect before making changes.");
    return await action(actions);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Could not update workspace",
      description: error instanceof Error ? error.message : "Try again.",
    });
    throw error;
  }
}

function WorkspaceProjectIcon({
  entry,
  expanded,
}: {
  entry: WorkspaceProjectEntry;
  expanded: boolean;
}) {
  const appearance = entry.project.appearance;
  if (appearance?.kind === "emoji")
    return <ProjectEmojiGlyph emoji={appearance.emoji} className="size-4" />;
  const style: CSSProperties | undefined = appearance?.color
    ? { color: projectColorValue(appearance.color) }
    : undefined;
  if (appearance?.kind === "icon" && appearance.icon !== DEFAULT_PROJECT_ICON)
    return <CentralIcon name={appearance.icon} className="size-4" style={style} />;
  const Folder = expanded ? FolderOpenIcon : FolderIcon;
  return <Folder className="size-4" style={style} />;
}

function selectedThreadPath(
  href: string,
  session: WorkspaceSession,
  threadId: string,
  exact = false,
): boolean {
  const [pathname, search = ""] = href.split("?");
  if (pathname !== "/remote") return false;
  const params = new URLSearchParams(search);
  const path = params.get("path")?.split("?")[0];
  if (
    params.get("environment") !== session.host.executionScope.environmentId ||
    !path?.startsWith("/") ||
    path.length <= 1
  )
    return false;
  if (exact) return path === `/${threadId}`;
  return (
    resolveSidebarRootThreadId(
      ThreadId.makeUnsafe(path.slice(1)),
      Object.fromEntries((session.summary?.threads ?? []).map((thread) => [thread.id, thread])),
    ) === threadId
  );
}

/** Mutations stay with the captured host; classic and Activity rows share its controls. */
export function WorkspaceThreadActions({
  entry,
  children,
}: {
  entry: WorkspaceThreadEntry;
  children: (controls: {
    rowEvents: SidebarThreadRowGestureProps & { onKeyDown: KeyboardEventHandler<HTMLElement> };
    quickActions: ReactNode;
  }) => ReactNode;
}) {
  const href = useLocation({ select: (location) => location.href });
  const { t } = useTranslation();
  const readRemoteHandoffChoices = useRemoteThreadHandoffMenu();
  const { session, thread } = entry;
  const [menu, setMenu] = useState<WorkspaceMenuState | null>(null);
  const [renameSession, setRenameSession] = useState<WorkspaceSession | null>(null);
  if (!session) return null;
  const online = Boolean(readAvailableWorkspaceNavigation(session)?.sidebar);
  const openMenu = (position: { x: number; y: number }) => setMenu({ position, session });
  const actionSession = menu?.session ?? session;
  const handoffChoices = menu ? readRemoteHandoffChoices(thread, actionSession) : [];
  const handoffLabel = t("chat:remoteHandoff_title");
  const selectHandoff = (choice: (typeof handoffChoices)[number]) => {
    setMenu(null);
    choice.select();
  };
  const onlyHandoffChoice = handoffChoices.length === 1 ? handoffChoices[0] : undefined;
  // One destination stays a plain row; several share one submenu, like the native chat menu.
  const handoffMenuRow =
    handoffChoices.length > 1 ? (
      <MenuSub keepOpenOnFocusOut>
        <MenuSubTrigger className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}>
          <SidebarContextMenuIcon icon={HandoffIcon} />
          <span className="min-w-0 truncate">{handoffLabel}</span>
        </MenuSubTrigger>
        <ComposerPickerMenuSubPopup className="max-w-80 min-w-48">
          {groupHandoffChoicesByComputer(handoffChoices).map(([computer, choices], index) => (
            <MenuGroup key={computer}>
              {index > 0 ? <MenuSeparator /> : null}
              <MenuGroupLabel className="flex min-w-0 items-center gap-2">
                <DeviceComputerIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{computer}</span>
              </MenuGroupLabel>
              {choices.map((choice) => (
                <MenuItem
                  key={choice.id}
                  aria-label={choice.label}
                  title={choice.project}
                  className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() => selectHandoff(choice)}
                >
                  <SidebarContextMenuIcon icon={FolderIcon} />
                  <span className="min-w-0 truncate">{choice.project}</span>
                </MenuItem>
              ))}
            </MenuGroup>
          ))}
        </ComposerPickerMenuSubPopup>
      </MenuSub>
    ) : onlyHandoffChoice ? (
      <MenuItem
        className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
        onClick={() => selectHandoff(onlyHandoffChoice)}
      >
        <SidebarContextMenuIcon icon={HandoffIcon} />
        <span className="min-w-0 truncate">{handoffLabel}</span>
      </MenuItem>
    ) : null;
  const runAction = (action: (actions: WorkspaceSidebarActions) => Promise<void> | void) => {
    void runWorkspaceSidebarAction(actionSession, action).catch(() => undefined);
  };
  const rowEvents = {
    ...createSidebarThreadRowGestures({
      threadId: thread.id,
      onRename: () => {
        if (online) setRenameSession(session);
      },
      onRenamePointerUp: () => undefined,
      onContextMenu: (_threadId, position) => openMenu(position),
    }),
    onKeyDown: ((event) => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      openMenu({ x: rect.left, y: rect.bottom });
    }) satisfies KeyboardEventHandler<HTMLElement>,
  };
  const isSettled = thread.settledOverride ?? isThreadSettledForActivity(thread);
  const runQuickAction = (action: (actions: WorkspaceSidebarActions) => Promise<void> | void) => {
    void runWorkspaceSidebarAction(session, action).catch(() => undefined);
  };
  const archiveInWorkspace = (owner: WorkspaceSession) => {
    if (thread.parentThreadId) return;
    void runWorkspaceSidebarAction(owner, (actions) => {
      // Keep the owning frame visible if its existing archive flow asks for confirmation.
      const currentPath =
        readWorkspaceSessions().find((current) => current.host === owner.host)?.summary?.path ??
        "/";
      openWorkspacePath(owner, currentPath);
      return actions.archiveThread(thread.id);
    }).catch(() => undefined);
  };
  const toggleSettledInWorkspace = () => {
    const owner = session;
    const threadId = thread.id;
    const nextSettled = !isSettled;
    const returnToThreadOnUndo = selectedThreadPath(href, owner, threadId, true);
    void runWorkspaceSidebarAction(owner, (actions) =>
      actions.setThreadSettled(threadId, nextSettled),
    )
      .then((confirmed) => {
        if (!confirmed || !nextSettled || !readAvailableWorkspaceNavigation(owner)?.sidebar) return;
        // This controller owns the visible toast even if Done removes the row or closes its frame route.
        showUndoToast(
          `done-undo:${owner.host.executionScope.environmentId}:${threadId}:${randomUUID()}`,
          {
            message: "Marked as done",
            onUndo: () =>
              runWorkspaceSidebarAction(owner, (actions) =>
                actions.setThreadSettled(threadId, false),
              )
                .then((restored) => {
                  if (restored && returnToThreadOnUndo) openWorkspacePath(owner, `/${threadId}`);
                  return restored;
                })
                .catch(() => false),
          },
        );
      })
      .catch(() => undefined);
  };
  const quickActions = (
    <ThreadRowQuickActions
      threadId={thread.id}
      isPinned={thread.isPinned === true}
      isSettled={isSettled}
      isSnoozed={thread.snoozedUntil != null}
      disabled={!online}
      archiveDisabled={Boolean(thread.parentThreadId)}
      toneClassName="text-[var(--color-text-foreground-tertiary)]"
      onTogglePinned={() =>
        runQuickAction((actions) => actions.setThreadPinned(thread.id, thread.isPinned !== true))
      }
      onArchive={() => archiveInWorkspace(session)}
      onDone={() => {
        if (thread.snoozedUntil != null)
          runQuickAction((actions) => actions.returnSnoozedThread(thread.id));
        else void toggleSettledInWorkspace();
      }}
    />
  );
  return (
    <>
      {children({ rowEvents, quickActions })}
      <WorkspaceRowMenu
        menu={menu}
        onClose={() => setMenu(null)}
        hasSubmenu={handoffChoices.length > 1}
        items={[
          {
            label: "Rename chat",
            icon: PencilIcon,
            onClick: () => setRenameSession(actionSession),
          },
          {
            label: pinActionLabel("thread", thread.isPinned === true),
            icon: PinIcon,
            onClick: () =>
              runAction((actions) => actions.setThreadPinned(thread.id, thread.isPinned !== true)),
          },
          ...(handoffMenuRow ? [{ key: "remote-handoff", node: handoffMenuRow }] : []),
          ...(!thread.parentThreadId
            ? [
                {
                  label: "Archive",
                  icon: ArchiveIcon,
                  separator: true,
                  onClick: () => archiveInWorkspace(actionSession),
                },
              ]
            : []),
        ]}
      />
      <RenameThreadDialog
        open={renameSession !== null}
        currentTitle={thread.title}
        onOpenChange={(open) => {
          if (!open) setRenameSession(null);
        }}
        onSave={(title) => {
          if (!renameSession) return;
          return runWorkspaceSidebarAction(renameSession, (actions) =>
            actions.renameThread(thread.id, title),
          );
        }}
      />
    </>
  );
}

export function WorkspaceThreadRow({
  entry,
  topLevel: topLevelProp,
  threadJumpLabel,
  renderHoverCard,
}: {
  entry: WorkspaceThreadEntry;
  topLevel?: boolean;
  threadJumpLabel?: string | null;
  /** The rich hover card local chat rows show, when this chat has one. */
  renderHoverCard?: ((anchorId: string) => ReactNode) | undefined;
}) {
  const { t } = useTranslation();
  const topLevel = topLevelProp ?? false;
  const href = useLocation({ select: (location) => location.href });
  const { session, thread } = entry;
  if (!session) return null;
  const active = selectedThreadPath(href, session, thread.id);
  const hostName = session.host.hostName;
  const status = thread.status;
  const statusLabel = status ? t(THREAD_STATUS_LABEL_KEYS[status.label]) : undefined;
  const content = (
    <SidebarThreadRowContent
      thread={thread}
      terminalEntryPoint={thread.terminalEntryPoint ?? false}
      terminalStatus={null}
      terminalCount={0}
      isActive={active}
      variant="standard"
      statusLabel={statusLabel}
      pendingStatusColorClass={status?.label === "Pending Approval" ? status.colorClass : null}
      suffix={
        <>
          {topLevel ? (
            <span
              data-slot="remote-thread-marker"
              className={cn(
                "inline-flex min-w-0 max-w-[40%] shrink-0 items-center gap-1.5",
                sidebarHoverRevealHideClassName("thread-row"),
              )}
            >
              <GlobeIcon
                className={cn(SIDEBAR_TRAILING_ICON_CLASS, "text-sky-600 dark:text-sky-400")}
                aria-hidden
              />
              <span className="truncate text-ui-xs text-muted-foreground">{hostName}</span>
            </span>
          ) : null}
          <span className={sidebarHoverRevealHideClassName("thread-row")}>
            {threadJumpLabel ? (
              <Kbd>{threadJumpLabel}</Kbd>
            ) : status ? (
              <SidebarStatusTrailingGlyph status={status} />
            ) : null}
          </span>
        </>
      }
    />
  );
  const label = `${thread.title}, ${hostName}${statusLabel ? `, ${statusLabel}` : ""}`;
  const open = () => openWorkspacePath(session, `/${thread.id}`);
  const hoverAnchorId = `remote:${entry.key}`;
  return (
    <WorkspaceThreadActions entry={entry}>
      {({ rowEvents, quickActions }) => {
        const row = (
          <>
            {topLevel ? (
              <SidebarMenuButton
                size="sm"
                isActive={active}
                aria-label={label}
                className={cn(
                  SIDEBAR_HEADER_ROW_CLASS_NAME,
                  "gap-1.5 pr-7 group-hover/thread-row:pr-[5rem] group-focus-within/thread-row:pr-[5rem]",
                  active ? SIDEBAR_ROW_ACTIVE_CLASS_NAME : SIDEBAR_ROW_HOVER_CLASS_NAME,
                )}
                onClick={open}
              >
                {content}
              </SidebarMenuButton>
            ) : (
              <SidebarMenuSubButton
                render={<button type="button" />}
                size="sm"
                isActive={active}
                aria-label={label}
                className={cn(
                  SIDEBAR_THREAD_ROW_BASE_CLASS_NAME,
                  "pr-7 group-hover/thread-row:pr-[5rem] group-focus-within/thread-row:pr-[5rem]",
                )}
                onClick={open}
              >
                {content}
              </SidebarMenuSubButton>
            )}
            <SidebarRowHoverActions threadId={entry.key}>
              <span className="mr-1.5">{quickActions}</span>
            </SidebarRowHoverActions>
          </>
        );
        if (!renderHoverCard) {
          return (
            <div
              className={cn("group/thread-row relative w-full", SIDEBAR_SESSION_HEIGHT_CLASS_NAME)}
              {...rowEvents}
            >
              {row}
            </div>
          );
        }
        return (
          <Tooltip>
            <TooltipTrigger
              {...SIDEBAR_HOVER_CARD_TRIGGER_PROPS}
              render={
                <div
                  data-thread-hover-anchor={hoverAnchorId}
                  className={cn(
                    "group/thread-row relative w-full",
                    SIDEBAR_SESSION_HEIGHT_CLASS_NAME,
                  )}
                  {...rowEvents}
                />
              }
            >
              {row}
            </TooltipTrigger>
            {renderHoverCard(hoverAnchorId)}
          </Tooltip>
        );
      }}
    </WorkspaceThreadActions>
  );
}

export function WorkspaceProjectItem({
  entry,
  expanded,
  onToggle,
  threadRows,
  spaceMenu,
  onToggleSpacePin,
  dragHandleProps,
  manualSorting: manualSortingProp,
  onExtraPagesChange: setExtraPages,
  threadJumpLabels,
  renderThreadHoverCard,
}: {
  entry: WorkspaceProjectEntry;
  expanded: boolean;
  onToggle: () => void;
  threadRows: ReturnType<typeof deriveWorkspaceProjectThreadRows>;
  spaceMenu?: ReactNode;
  onToggleSpacePin?: () => void;
  dragHandleProps?: SortableProjectHandleProps | null;
  manualSorting?: boolean;
  onExtraPagesChange: (pages: number) => void;
  threadJumpLabels?: ReadonlyMap<string, string>;
  renderThreadHoverCard?: (
    entry: WorkspaceThreadEntry,
  ) => ((anchorId: string) => ReactNode) | undefined;
}) {
  const { t } = useTranslation();
  const manualSorting = manualSortingProp ?? false;
  const [menu, setMenu] = useState<WorkspaceMenuState | null>(null);
  const [renameSession, setRenameSession] = useState<WorkspaceSession | null>(null);
  const { project, session } = entry;
  if (!session) return null;
  const hostName = session.host.hostName;
  const environmentId = session.host.executionScope.environmentId;
  const online = Boolean(readAvailableWorkspaceNavigation(session));
  const status = expanded
    ? null
    : resolveProjectStatusIndicator(entry.threads.map((thread) => thread.status));
  const { visibleEntries, paging, canShowMore } = threadRows;
  const startChat = () => {
    const navigation = readAvailableWorkspaceNavigation(session);
    if (!online || !navigation) return;
    void navigation
      .newChat(project.id)
      .then((path) => {
        openWorkspacePath(session, path);
      })
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: "Could not create chat",
          description: error instanceof Error ? error.message : "Try again.",
        }),
      );
  };
  const actionSession = menu?.session ?? session;
  const canRemove =
    project.kind === "project" &&
    !project.hasThreads &&
    entry.threads.length === 0 &&
    Boolean(readAvailableWorkspaceNavigation(actionSession)?.sidebar?.removeEmptyProject);
  const removeProject = async () => {
    const api = readNativeApi();
    if (
      !api ||
      !(await api.dialogs.confirm(
        [
          t("workspace:removeProject", { value0: project.name }),
          t("workspace:remoteProjectRemovalKeepsFiles"),
        ].join("\n"),
      ))
    ) {
      return;
    }
    await runWorkspaceSidebarAction(actionSession, (actions) => {
      if (!actions.removeEmptyProject)
        throw new Error("This computer does not support removing projects.");
      return actions.removeEmptyProject(project.id);
    });
    useRemoteProjectSpacesStore.getState().forgetCheckout(entry.key);
  };
  const openMenu = (position: { x: number; y: number }) => setMenu({ position, session });

  return (
    <div className={SIDEBAR_PROJECT_GROUP_CLASS_NAME}>
      <div className="group/project-header relative">
        <SidebarMenuButton
          draggable={!!spaceMenu && !manualSorting}
          onDragStart={
            spaceMenu && !manualSorting
              ? (event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData(REMOTE_PROJECT_SPACE_DRAG_MIME, entry.key);
                }
              : undefined
          }
          ref={manualSorting ? dragHandleProps?.setActivatorNodeRef : undefined}
          size="sm"
          className={cn(
            SIDEBAR_HEADER_ROW_CLASS_NAME,
            SIDEBAR_ROW_HOVER_CLASS_NAME,
            manualSorting ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
          )}
          {...(manualSorting && dragHandleProps ? dragHandleProps.attributes : {})}
          {...(manualSorting && dragHandleProps ? dragHandleProps.listeners : {})}
          aria-expanded={expanded}
          aria-label={`${project.name}, ${hostName}${status ? `, ${status.label}` : ""}`}
          title={`${project.cwd}\n${hostName}`}
          onClick={onToggle}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openMenu({ x: event.clientX, y: event.clientY });
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (online) setRenameSession(session);
          }}
        >
          <SidebarProjectRowContent
            icon={
              <span className="relative inline-flex size-4 shrink-0">
                <WorkspaceProjectIcon entry={entry} expanded={expanded} />
                <span className="absolute -right-1 -bottom-0.5 inline-flex rounded-full bg-sidebar">
                  <GlobeIcon className="size-2.5 text-sky-600 dark:text-sky-400" aria-hidden />
                </span>
              </span>
            }
            label={project.name}
            labelAccessory={
              <DisclosureChevron open={expanded} className="-ml-1 text-muted-foreground" />
            }
            hostName={hostName}
            reserveClassName="group-hover/project-header:pr-12 project-header-focus:pr-12"
            trailing={
              status ? (
                <span
                  aria-label={`Project status: ${status.label}`}
                  title={status.label}
                  className={cn(
                    "ml-auto flex min-w-[1.625rem] shrink-0 items-center justify-end self-center",
                    sidebarHoverRevealHideClassName("project-header"),
                  )}
                >
                  <SidebarStatusTrailingGlyph status={status} />
                </span>
              ) : null
            }
          />
        </SidebarMenuButton>
        <SidebarSectionToolbar placement="overlay" revealOnHover>
          <SidebarIconButton
            icon={EllipsisIcon}
            label={`Project actions for ${project.name} on ${hostName}`}
            disabled={!online || !session.navigation?.sidebar}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu({ x: rect.left, y: rect.bottom });
            }}
          />
          <SidebarIconButton
            icon={NewThreadIcon}
            label={`New chat in ${project.name} on ${hostName}`}
            disabled={!online}
            onClick={startChat}
          />
        </SidebarSectionToolbar>
      </div>
      <div
        className={cn(disclosureShellClassName(expanded), SIDEBAR_NESTED_LIST_OFFSET_CLASS_NAME)}
      >
        <div className={DISCLOSURE_INNER_CLASS}>
          <SidebarMenuSub
            className={cn("mx-0 border-0 px-0", disclosureContentClassName(expanded))}
          >
            {visibleEntries.map(({ row }) => (
              <SidebarMenuSubItem key={row.thread.id}>
                <WorkspaceThreadRow
                  entry={{ key: `${entry.key}:${row.thread.id}`, thread: row.thread, session }}
                  threadJumpLabel={
                    threadJumpLabels?.get(workspaceThreadKey(environmentId, row.thread.id)) ?? null
                  }
                  renderHoverCard={renderThreadHoverCard?.({
                    key: `${entry.key}:${row.thread.id}`,
                    thread: row.thread,
                    session,
                  })}
                />
              </SidebarMenuSubItem>
            ))}
            {canShowMore || paging.canShowLess ? (
              <SidebarMenuSubItem className="w-full">
                <div className="flex w-full items-center gap-1">
                  {canShowMore ? (
                    <SidebarMenuSubButton
                      render={<button type="button" />}
                      size="sm"
                      className="h-7 flex-1 translate-x-0 justify-start rounded-lg pr-2 pl-8 text-left text-ui text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent active:text-foreground"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => setExtraPages(paging.effectiveExtraPages + 1)}
                    >
                      <span>Show more</span>
                    </SidebarMenuSubButton>
                  ) : null}
                  {paging.canShowLess ? (
                    <SidebarMenuSubButton
                      render={<button type="button" />}
                      size="sm"
                      className={cn(
                        "h-7 translate-x-0 justify-start rounded-lg text-left text-ui text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent active:text-foreground",
                        canShowMore ? "w-auto flex-none px-2" : "flex-1 pr-2 pl-8",
                      )}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => setExtraPages(Math.max(0, paging.effectiveExtraPages - 1))}
                    >
                      <span>Show less</span>
                    </SidebarMenuSubButton>
                  ) : null}
                </div>
              </SidebarMenuSubItem>
            ) : null}
          </SidebarMenuSub>
        </div>
      </div>
      <WorkspaceRowMenu
        menu={menu}
        onClose={() => setMenu(null)}
        items={[
          {
            label: "Rename project",
            icon: PencilIcon,
            onClick: () => setRenameSession(actionSession),
          },
          {
            label: pinActionLabel(
              "project",
              project.isPinned === true || entry.spacePin !== undefined,
            ),
            icon: PinIcon,
            onClick: () => {
              if (onToggleSpacePin) return onToggleSpacePin();
              const clearSpacePin = () => {
                const pins = useRemoteProjectSpacesStore.getState();
                if (
                  entry.spacePin !== undefined &&
                  pins.pinnedSpaceByCheckout[entry.key] === entry.spacePin
                )
                  pins.togglePin(entry.key, entry.spacePin);
              };
              // A controller-only pin never needs a write to the connected computer.
              if (entry.spacePin !== undefined && !project.isPinned) return clearSpacePin();
              void runWorkspaceSidebarAction(actionSession, (actions) =>
                actions.setProjectPinned(project.id, project.isPinned !== true),
              )
                .then(clearSpacePin)
                .catch(() => undefined);
            },
          },
          ...(canRemove
            ? [
                {
                  label: t("workspace:removeRemoteProject"),
                  icon: XIcon,
                  separator: true,
                  onClick: () => void removeProject().catch(() => undefined),
                },
              ]
            : []),
        ]}
      >
        {spaceMenu}
      </WorkspaceRowMenu>
      <RenameDialog
        open={renameSession !== null}
        title="Rename project"
        description="Choose a recognizable name for this checkout."
        initialValue={project.name}
        allowEmpty
        onOpenChange={(open) => {
          if (!open) setRenameSession(null);
        }}
        onSave={(name) => {
          if (!renameSession) return;
          return runWorkspaceSidebarAction(renameSession, (actions) =>
            actions.renameProject(project.id, name),
          );
        }}
      />
    </div>
  );
}
