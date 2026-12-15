// FILE: MatesSidebar.tsx
// Purpose: HoloBot's sidebar in Synara's sidebar panel on the Mates page (shell/Sidebar.tsx,
//          PinnedTiles.tsx, ConversationRow.tsx and SidebarFoot.tsx): SynMate with its star and
//          the pinned mates as tiles three to a row (an amber dot while one waits for the user, a
//          blue one while it works, else Synara's unread dot while it has something unread);
//          a row per other mate as in HoloBot's list: its face, name and the time of its last
//          activity over a status line (its last word, amber "Waiting on you: …", or its work),
//          ending in one mark (amber while it waits on the user, else a blue unread dot); its full
//          role shows in a tooltip over the row. Rows waiting on the user sit first under "Needs
//          you" (derived: a row returns to
//          its place when the wait ends; a waiting tile keeps its place and its amber dot);
//          "More unreads" floats at the foot
//          while an unread row is out of view below. The sidebar lists one computer's mates at a
//          time, so a mate never lists twice: while another connected computer publishes mates
//          (through its frame), a filter over the list (This computer, each computer; an amber
//          dot where a mate waits) picks which. A mate opens on its own computer. A mate's actions
//          (Open, Edit, Pin or Unpin, Mark as read or unread, Stop while it works, Remove) open
//          in Synara's context menu
//          (native on desktop) from a right-click, the keyboard's menu key or the row's "…"
//          button. Rows and tiles take the main sidebar's row styles (sidebarRowStyles.ts) and
//          hover strip (RowHoverActions); the filter is the shared pill group (FilterPillGroup),
//          the labels the sidebar's own (SidebarListSection). A SynMate with
//          no mate yet has a New mate tile beside it and a line offering a team; "No mates yet"
//          shows only with no mate at all. New mate is the + beside the title; the foot is one row that
//          opens Settings › Connectors on this computer, reading "MCP connected" only while a
//          connector is connected. While the mates load it shows placeholder rows; a failed load
//          offers Retry.
// Layer: SynMate UI (rendered by Sidebar while the SynMate route is active)
// Exports: MatesSidebar

import type { Mate, ContextMenuItem } from "@synara/contracts";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { toastManager } from "~/components/ui/toast";
import { useTranslation } from "~/i18n";
import { THREAD_CONTEXT_MENU_ICONS } from "~/lib/contextMenuIcons";
import { AddPlusIcon, EllipsisIcon } from "~/lib/icons";
import type { WorkspaceMateNotice } from "~/lib/hosts/workspaceFrame";
import {
  readAvailableWorkspaceNavigation,
  useWorkspaceSessions,
} from "~/lib/hosts/workspaceSessions";
import { POPOVER_ENTER_MOTION_CLASS } from "~/lib/disclosureMotion";
import { cn } from "~/lib/utils";
import { formatRelativeTime } from "~/lib/relativeTime";
import { readNativeApi } from "~/nativeApi";
import { useNowMs } from "~/hooks/useNowMs";
import {
  SIDEBAR_ROW_ACTIVE_CLASS_NAME,
  SIDEBAR_ROW_FOCUS_CLASS_NAME,
  SIDEBAR_ROW_HOVER_CLASS_NAME,
  SIDEBAR_ROW_RADIUS_CLASS_NAME,
  sidebarHoverRevealHideClassName,
} from "~/sidebarRowStyles";
import { useStore } from "~/store";
import { latestMateActivityAt, latestMatePreview } from "~/mates/matePreview.logic";
import {
  type MatesComputerScope,
  type SidebarMateEntry,
  type SidebarMateLayout,
  openRemoteMate,
  remoteSelection,
  sidebarMateLayout,
} from "~/mates/remoteMates.logic";
import { useMatesSidebarView } from "~/mates/matesSidebarView";
import { isMateUnread, latestMateReplyAt } from "~/mates/mateUnread.logic";
import { askToRemoveMate, setMatePinned, setMateUnread, stopMates } from "~/mates/matesActions";
import {
  delegationBrief,
  selectedMate,
  sidebarRowLine,
  sidebarRowMark,
  tasksForMate,
} from "~/mates/matesState.logic";
import { retryMatesLoad, useMatesStore } from "~/mates/matesStore";
import { COARSE_HIT_AREA_TALL_CLASS_NAME } from "~/touchTargetStyles";

import { describeMatesError } from "../matesErrors";
import { FilterPillGroup } from "../../FilterPillGroup";
import { RowHoverActions } from "../../RowHoverActions";
import { SidebarIconButton } from "../../SidebarIconButton";
import { SidebarSectionLabel } from "../../SidebarListSection";
import { SidebarPanelTitle } from "../../SidebarPanelTitle";
import { SidebarUnreadCompletionGlyph } from "../../SidebarStatusTrailingGlyph";
import { Badge } from "../../ui/badge";
import { Skeleton } from "../../ui/skeleton";
import { StatusDot } from "../../ui/status-chip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { MateFace, mateMood } from "../MateFace";
import { useMateEditor } from "../editor/mateEditorStore";
import { CapsuleButton, RetryButton } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { useOpenMate } from "../matesNav";
import { useMateStatusLine } from "../useMateStatusLine";
import { useMateUnread } from "../useMateUnread";
import "./shell.css";

/** Placeholder rows while the mates load. */
const SKELETON_ROWS = 3;

type MateMenuAction = "open" | "edit" | "toggle-pin" | "toggle-unread" | "stop" | "remove";

type MenuPoint = { readonly x: number; readonly y: number };

/** Where a mate's menu opens: at the pointer, or under the control for the keyboard's menu key
 * (its event has no pointer position) and the "…" button. */
function menuPoint(event: MouseEvent<HTMLElement>, below: boolean): MenuPoint {
  if (!below && (event.clientX !== 0 || event.clientY !== 0)) {
    return { x: event.clientX, y: event.clientY };
  }
  const rect = event.currentTarget.getBoundingClientRect();
  return below ? { x: rect.left, y: rect.bottom } : { x: rect.left, y: rect.top + rect.height / 2 };
}

/** What a mate's menu needs: the mate as listed, whether it reads unread (null where its
 * computer keeps no read marks), and what each action does on the mate's computer. */
interface MateMenuTarget {
  readonly mate: Pick<Mate, "id" | "kind" | "name" | "pinned" | "status">;
  readonly unread: boolean | null;
  readonly open: () => void;
  readonly edit: () => void;
  readonly setPinned: (pinned: boolean) => Promise<void>;
  readonly setUnread: (unread: boolean) => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly remove: () => void;
}

/** A mate's actions in Synara's context menu (native on desktop), for a mate on any computer. */
function useMateMenuFor() {
  const { t } = useTranslation();
  return useCallback(
    (target: MateMenuTarget, at: MenuPoint) => {
      const api = readNativeApi();
      if (!api) return;
      const { mate, unread } = target;
      const main = mate.kind === "main";
      const items: ContextMenuItem<MateMenuAction>[] = [
        { id: "open", label: t("mates:open") },
        { id: "edit", label: t("matesEditor:edit"), icon: THREAD_CONTEXT_MENU_ICONS.rename },
        ...(main
          ? []
          : [
              {
                id: "toggle-pin" as const,
                label: mate.pinned ? t("mates:unpin") : t("mates:pin"),
                icon: THREAD_CONTEXT_MENU_ICONS.pin,
              },
            ]),
        ...(unread === null
          ? []
          : [
              {
                id: "toggle-unread" as const,
                label: unread ? t("mates:markRead") : t("mates:markUnread"),
                icon: THREAD_CONTEXT_MENU_ICONS.markUnread,
              },
            ]),
        ...(mate.status === "working" || mate.status === "waiting"
          ? [{ id: "stop" as const, label: t("mates:stop") }]
          : []),
        ...(main
          ? []
          : [
              {
                id: "remove" as const,
                label: t("matesEditor:remove"),
                icon: THREAD_CONTEXT_MENU_ICONS.delete,
                destructive: true,
                separatorBefore: true,
              },
            ]),
      ];
      void (async () => {
        const clicked = await api.contextMenu.show(items, at);
        try {
          switch (clicked) {
            case "open":
              target.open();
              return;
            case "edit":
              target.edit();
              return;
            case "toggle-pin":
              await target.setPinned(!mate.pinned);
              return;
            case "toggle-unread":
              await target.setUnread(!unread);
              return;
            case "stop":
              await target.stop();
              return;
            case "remove":
              target.remove();
              return;
            default:
              return;
          }
        } catch (error) {
          toastManager.add({ type: "error", title: describeMatesError(error) });
        }
      })();
    },
    [t],
  );
}

/** This computer's mate's menu. */
function useMateMenu() {
  const openMate = useOpenMate();
  const openEdit = useMateEditor((store) => store.openEdit);
  const showMenu = useMateMenuFor();
  return useCallback(
    (mate: Mate, at: MenuPoint) => {
      // Read marks only exist on a host that keeps them.
      const unread = useMatesStore.getState().data.messageState
        ? isMateUnread(mate, latestMateReplyAt(useStore.getState(), mate))
        : null;
      showMenu(
        {
          mate,
          unread,
          open: () => openMate(mate),
          edit: () => openEdit(mate.id),
          setPinned: (pinned) => setMatePinned(mate, pinned),
          setUnread: (next) => setMateUnread(mate, next),
          stop: () => stopMates(mate),
          // The confirmation leaves its chat for SynMate's when it was open.
          remove: () => askToRemoveMate(mate),
        },
        at,
      );
    },
    [openMate, openEdit, showMenu],
  );
}

function showNotices(notices: readonly WorkspaceMateNotice[]): void {
  for (const notice of notices) toastManager.add(notice);
}

/** Another computer's mate's menu: the actions run on that computer; Edit and Remove show
 * there, on its Mates page. */
function useRemoteMateMenu() {
  const { t } = useTranslation();
  const showMenu = useMateMenuFor();
  return useCallback(
    (entry: RemoteMate, at: MenuPoint) => {
      const { mate, session } = entry;
      const actions = () => {
        const mates = readAvailableWorkspaceNavigation(session)?.mates;
        if (!mates) throw new Error(t("mates:remoteUnavailable", { host: entry.host }));
        return mates;
      };
      const openThere = () => openRemoteMate(entry);
      showMenu(
        {
          mate,
          unread: mate.unread,
          open: openThere,
          edit: () => {
            const mates = actions();
            openThere();
            mates.edit(mate.id);
          },
          // The other computer's frame may be hidden: its toasts show here.
          setPinned: (pinned) => actions().setPinned(mate.id, pinned).then(showNotices),
          setUnread: (unread) => actions().setUnread(mate.id, unread).then(showNotices),
          stop: () => actions().stop(mate.id).then(showNotices),
          remove: () => {
            const mates = actions();
            openThere();
            mates.remove(mate.id);
          },
        },
        at,
      );
    },
    [showMenu, t],
  );
}

/** The row's or tile's "…": the same actions as a right-click, for touch and the keyboard. It
 * shows on the main sidebar's hover strip (RowHoverActions), always on a touch screen. */
function MateMoreButton({
  name,
  className,
  onOpen,
}: {
  readonly name: string;
  readonly className?: string;
  readonly onOpen: (at: MenuPoint) => void;
}) {
  const { t } = useTranslation();
  return (
    <RowHoverActions
      group="thread-row"
      className={cn("pointer-coarse:pointer-events-auto pointer-coarse:opacity-100", className)}
    >
      <SidebarIconButton
        icon={EllipsisIcon}
        label={t("mates:mateActions", { name })}
        className={COARSE_HIT_AREA_TALL_CLASS_NAME}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpen(menuPoint(event, true));
        }}
      />
    </RowHoverActions>
  );
}

/** A tile's or row's two ways into its mate's menu: a right-click (or the keyboard's menu key) on
 * it, and its "…" button. */
function menuTriggers(name: string, moreClassName: string, onMenu: (at: MenuPoint) => void) {
  return {
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      onMenu(menuPoint(event, false));
    },
    more: <MateMoreButton name={name} className={moreClassName} onOpen={onMenu} />,
  };
}

/** What a mate's dot says: waiting for the user, working, or neither. */
type StatusTone = "attention" | "active" | "muted";

const statusTone = (status: Mate["status"]): StatusTone =>
  status === "waiting" ? "attention" : status === "working" ? "active" : "muted";

/** The dot beside a mate: amber while it waits for the user, blue while it works (kit tones). */
function MateStatusDot({ tone }: { readonly tone: Exclude<StatusTone, "muted"> }) {
  return (
    <StatusDot
      aria-hidden
      className={tone === "attention" ? "bg-warning" : "bg-[var(--hb-tone-active-text)]"}
    />
  );
}

/** The blue unread dot of a row (HoloBot's list). */
function UnreadDot({ label }: { readonly label: string }) {
  return (
    <StatusDot
      role="img"
      aria-label={label}
      className={cn("bg-[var(--project-blue)]", HIDE_ON_ROW_HOVER_CLASS_NAME)}
    />
  );
}

/** A mate's face, SynMate's with its star. */
function StarredFace({
  mate,
  size,
}: {
  readonly mate: Pick<Mate, "id" | "kind" | "mascot" | "name" | "status">;
  readonly size: "tile" | "row";
}) {
  return (
    <span className="tile__mascot shrink-0">
      <MateFace mate={mate} size={size} mood={mateMood(mate.status)} />
      {mate.kind === "main" ? (
        <span className="tile__star" aria-hidden>
          <Icon name="star" size="xs" />
        </span>
      ) : null}
    </span>
  );
}

/** Shared hover, selected and focus styling of the main sidebar's rows (sidebarRowStyles.ts),
 * on a row's or tile's frame; `group/thread-row` reveals its "…" (RowHoverActions). */
const rowFrameClassName = (selected: boolean) =>
  cn(
    "group/thread-row relative transition-colors",
    SIDEBAR_ROW_RADIUS_CLASS_NAME,
    selected ? SIDEBAR_ROW_ACTIVE_CLASS_NAME : SIDEBAR_ROW_HOVER_CLASS_NAME,
  );

/** The row's and tile's own button: the frame's radius and the sidebar's focus ring. */
const ROW_BUTTON_CLASS_NAME = cn(
  "w-full min-w-0 cursor-pointer border-0 bg-transparent text-inherit",
  SIDEBAR_ROW_RADIUS_CLASS_NAME,
  SIDEBAR_ROW_FOCUS_CLASS_NAME,
);

/** Fades a resting dot while the row shows its "…" in the same place. */
const HIDE_ON_ROW_HOVER_CLASS_NAME = sidebarHoverRevealHideClassName("thread-row");

/** A waiting mate's status line: what it last said, when it said something. */
const waitingLine = (t: ReturnType<typeof useTranslation>["t"], preview: string | null) =>
  preview ? t("mates:waitingOnYouLine", { line: preview }) : t("mates:status_waiting");

/** A tile's look: the face (SynMate's with its star), the name and the dot. */
function TileView({
  mate,
  selected,
  unread,
  onOpen,
  onContextMenu,
  more,
}: {
  readonly mate: Pick<Mate, "id" | "kind" | "mascot" | "name" | "status">;
  readonly selected: boolean;
  readonly unread: boolean;
  readonly onOpen: () => void;
  readonly onContextMenu?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  readonly more?: ReactNode;
}) {
  const { t } = useTranslation();
  const waiting = mate.status === "waiting";
  const busy = mate.status === "working";
  const state = waiting
    ? t("mates:status_waiting")
    : busy
      ? t("mates:isWorking", { name: mate.name })
      : unread
        ? t("mates:unread")
        : undefined;
  const label = [mate.name, state].filter(Boolean).join(", ");
  return (
    <div className={cn("tile", rowFrameClassName(selected))}>
      <button
        type="button"
        className={cn("tile__main", ROW_BUTTON_CLASS_NAME)}
        aria-current={selected || undefined}
        aria-label={label}
        title={state}
        onClick={onOpen}
        onContextMenu={onContextMenu}
      >
        <StarredFace mate={mate} size="tile" />
        <span className="tile__name">
          <span className="tile__label">{mate.name}</span>
          {waiting || busy ? (
            <MateStatusDot tone={waiting ? "attention" : "active"} />
          ) : unread ? (
            <SidebarUnreadCompletionGlyph label={t("mates:unread")} />
          ) : null}
        </span>
      </button>
      {more}
    </div>
  );
}

/** The tile beside a SynMate that works alone: New mate, where its first mate will sit. */
function AddMateTile({ onCreate }: { readonly onCreate: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={cn("tile", rowFrameClassName(false))}>
      <button
        type="button"
        className={cn("tile__main text-muted-foreground", ROW_BUTTON_CLASS_NAME)}
        onClick={onCreate}
      >
        <span className="tile__add" aria-hidden>
          <AddPlusIcon className="size-4" />
        </span>
        <span className="tile__name">
          <span className="tile__label">{t("mates:newMate")}</span>
        </span>
      </button>
    </div>
  );
}

function Tile({
  mate,
  selected,
  onMenu,
}: {
  readonly mate: Mate;
  readonly selected: boolean;
  readonly onMenu: (mate: Mate, at: MenuPoint) => void;
}) {
  const openMate = useOpenMate();
  const unread = useMateUnread(mate);
  return (
    <TileView
      mate={mate}
      selected={selected}
      unread={unread}
      onOpen={() => openMate(mate)}
      {...menuTriggers(mate.name, TILE_MORE_CLASS_NAME, (at) => onMenu(mate, at))}
    />
  );
}

/** A tile's "…" sits in its top corner; a row's on its right, over the dot it hides. */
const TILE_MORE_CLASS_NAME = "top-1 right-1 bottom-auto my-0";
const ROW_MORE_CLASS_NAME = "right-2";

/** Marks a row the "More unreads" pill looks for. */
const ROW_ATTRIBUTE = "data-mate-row";

/** A two-line row: the main sidebar's density, roomier for the 32 px face. */
const ROW_LAYOUT_CLASS_NAME =
  "flex w-full items-center gap-[calc(var(--app-density-row-gap,0.5rem)+4px)] px-2 py-[calc(var(--app-density-row-padding-y,0.125rem)+6px)]";

/** The name over the status line, close together as in a messages list. */
const ROW_TEXT_CLASS_NAME = "flex min-w-0 flex-1 flex-col gap-px leading-tight";

/** The rows' clock: the times move on once a minute, so a memoized row re-renders at most once
 * a minute (as the Activity view's rows do). */
const ROW_CLOCK_MS = 60_000;

/** When the mate last did something, at the row's top right ("5m", "2h"): Synara's compact
 * relative time, as on the main sidebar's hover card. */
function ActivityTime({ at, now }: { readonly at: string; readonly now: number }) {
  return (
    <time
      dateTime={at}
      className="ml-auto shrink-0 pl-1 text-ui-xs tabular-nums text-[var(--color-text-foreground-tertiary)]"
    >
      {formatRelativeTime(at, now)}
    </time>
  );
}

function ConversationRow({
  face,
  title,
  role,
  activityAt,
  now,
  status,
  tone,
  mark,
  selected,
  more,
  onSelect,
  onContextMenu,
}: {
  readonly face: ReactNode;
  readonly title: string;
  /** The mate's role, in full in a tooltip over the row (none when empty). */
  readonly role?: string | undefined;
  /** When the mate last did something; no time when unknown. */
  readonly activityAt?: string | null | undefined;
  readonly now: number;
  readonly status: string;
  readonly tone: StatusTone;
  /** The one mark at the far right (sidebarRowMark): waiting on the user, or unread news. */
  readonly mark: "waiting" | "unread" | null;
  readonly selected: boolean;
  readonly more?: ReactNode;
  readonly onSelect: () => void;
  readonly onContextMenu?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
}) {
  const { t } = useTranslation();
  const button = (
    <button
      type="button"
      className={cn(
        ROW_BUTTON_CLASS_NAME,
        ROW_LAYOUT_CLASS_NAME,
        "text-left select-none",
        // The "…" covers the row's right end while it shows (always on touch).
        "group-focus-within/thread-row:pr-8 group-hover/thread-row:pr-8 pointer-coarse:pr-8",
      )}
      aria-current={selected || undefined}
      onClick={onSelect}
      onContextMenu={onContextMenu}
    >
      {face}
      <span className={ROW_TEXT_CLASS_NAME}>
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-ui font-medium">{title}</span>
          {activityAt ? <ActivityTime at={activityAt} now={now} /> : null}
        </span>
        {/* The last word alone (HoloBot's list), then the row's one mark: amber while the
              mate waits for you, else the blue unread dot. */}
        <span
          className={cn(
            "flex min-w-0 items-center gap-2 text-ui-sm",
            // Waiting for you: amber text dark enough to read on the sidebar (the dot keeps
            // the bright amber).
            tone === "attention" ? "text-[var(--hb-tone-attention-text)]" : "text-muted-foreground",
          )}
        >
          <span className="min-w-0 flex-1 truncate">{status}</span>
          {mark === "waiting" ? (
            <span className={cn("flex", HIDE_ON_ROW_HOVER_CLASS_NAME)}>
              <MateStatusDot tone="attention" />
            </span>
          ) : mark === "unread" ? (
            <UnreadDot label={t("mates:unread")} />
          ) : null}
        </span>
      </span>
    </button>
  );
  return (
    <div
      className={rowFrameClassName(selected)}
      data-mate-row=""
      data-unread={mark === "unread" ? "" : undefined}
    >
      {role?.trim() ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipPopup side="right" className="max-w-64">
            <span className="block text-ui-xs text-muted-foreground">{t("mates:roleLabel")}</span>
            <span className="block">{role}</span>
          </TooltipPopup>
        </Tooltip>
      ) : (
        button
      )}
      {more}
    </div>
  );
}

const MateRow = memo(function MateRow({
  mate,
  selected,
  now,
  onMenu,
}: {
  readonly mate: Mate;
  readonly selected: boolean;
  readonly now: number;
  readonly onMenu: (mate: Mate, at: MenuPoint) => void;
}) {
  const { t } = useTranslation();
  const openMate = useOpenMate();
  const statusLine = useMateStatusLine();
  const data = useMatesStore((store) => store.data);
  const tasks = useMemo(() => tasksForMate(data, mate.id), [mate.id, data]);
  // A hand-off's preview prefers the live delegation's brief to the one read from its prompt.
  const briefOf = useCallback(
    (id: string) => delegationBrief(data.delegations, id),
    [data.delegations],
  );
  const previewText = useStore(
    (state) => latestMatePreview(state, mate.threadId, briefOf)?.text ?? null,
  );
  const activityAt = useStore((state) => latestMateActivityAt(state, mate, briefOf));
  const unread = useMateUnread(mate);
  const rowLine = sidebarRowLine(mate.status, previewText);
  const status =
    rowLine.kind === "waiting"
      ? waitingLine(t, rowLine.preview)
      : rowLine.kind === "preview"
        ? rowLine.text
        : statusLine(mate, tasks);
  return (
    <ConversationRow
      face={<MateFace mate={mate} size="row" mood={mateMood(mate.status)} />}
      title={mate.name}
      role={mate.role}
      activityAt={activityAt}
      now={now}
      status={status}
      tone={statusTone(mate.status)}
      mark={sidebarRowMark(mate.status, unread)}
      selected={selected}
      onSelect={() => openMate(mate)}
      {...menuTriggers(mate.name, ROW_MORE_CLASS_NAME, (at) => onMenu(mate, at))}
    />
  );
});

/** The rows' shape while the mates load. */
function SkeletonRows({ label }: { readonly label: string }) {
  return (
    <div className="conversations" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <div key={index} className={ROW_LAYOUT_CLASS_NAME} aria-hidden>
          <Skeleton className="size-11 shrink-0 rounded-[22%]" />
          <span className={cn(ROW_TEXT_CLASS_NAME, "gap-2")}>
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-2.5 w-36 max-w-full" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** The nearest ancestor that scrolls: Synara's sidebar scroll, where the panel sits. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  let view = el?.parentElement ?? null;
  while (view && !/(auto|scroll)/.test(getComputedStyle(view).overflowY)) {
    view = view.parentElement;
  }
  return view;
}

/** The panel sits in Synara's scrolling sidebar: it is at least as tall as the scroll's view,
 * so the foot rests at the bottom as HoloBot's does. */
function useFillScrollView() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    const view = scrollParent(el);
    if (!el || !view) return;
    const scroller = view;
    const fit = () => {
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      el.style.minHeight = `${Math.max(0, scroller.clientHeight - top - scroller.scrollTop)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);
  return root;
}

/** The first unread row below the sidebar's view, if any: "More unreads" scrolls to it. */
function useUnreadBelow(root: RefObject<HTMLDivElement | null>): (() => void) | null {
  const [below, setBelow] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const el = root.current;
    const view = scrollParent(el);
    if (!el || !view) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const bottom = view.getBoundingClientRect().bottom;
      const rows = el.querySelectorAll<HTMLElement>(`[${ROW_ATTRIBUTE}][data-unread]`);
      let next: HTMLElement | null = null;
      for (const row of rows) {
        // A folded computer's rows are off screen wherever they measure.
        if (row.closest("[inert]")) continue;
        if (row.getBoundingClientRect().top >= bottom - 8) {
          next = row;
          break;
        }
      }
      setBelow(next);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(check);
    };
    schedule();
    view.addEventListener("scroll", schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(view);
    const mutations = new MutationObserver(schedule);
    mutations.observe(el, {
      subtree: true,
      childList: true,
      attributeFilter: ["data-unread", "inert"],
    });
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      view.removeEventListener("scroll", schedule);
      resize.disconnect();
      mutations.disconnect();
    };
  }, [root]);
  return below ? () => below.scrollIntoView({ block: "center", behavior: "smooth" }) : null;
}

/** A mate on another connected computer, as that computer's frame published it. */
type RemoteMate = Extract<SidebarMateEntry, { readonly where: "remote" }>;

function isRemoteSelected(
  entry: RemoteMate,
  selection: ReturnType<typeof remoteSelection>,
): boolean {
  if (!selection) return false;
  if (selection.environmentId !== entry.session.host.executionScope.environmentId) return false;
  return selection.mateId === null
    ? entry.mate.kind === "main"
    : selection.mateId === entry.mate.id;
}

function RemoteTile({
  entry,
  selected,
  onMenu,
}: {
  readonly entry: RemoteMate;
  readonly selected: boolean;
  readonly onMenu: (entry: RemoteMate, at: MenuPoint) => void;
}) {
  return (
    <TileView
      mate={entry.mate}
      selected={selected}
      unread={entry.mate.unread}
      onOpen={() => openRemoteMate(entry)}
      {...menuTriggers(entry.mate.name, TILE_MORE_CLASS_NAME, (at) => onMenu(entry, at))}
    />
  );
}

function RemoteMateRow({
  entry,
  selected,
  now,
  onMenu,
}: {
  readonly entry: RemoteMate;
  readonly selected: boolean;
  readonly now: number;
  readonly onMenu: (entry: RemoteMate, at: MenuPoint) => void;
}) {
  const { t } = useTranslation();
  const { mate } = entry;
  const status =
    mate.status === "waiting"
      ? waitingLine(t, mate.preview)
      : mate.status === "working"
        ? t("mates:isWorking", { name: mate.name })
        : (mate.preview ?? mate.role);
  return (
    <ConversationRow
      face={<StarredFace mate={mate} size="row" />}
      title={mate.name}
      role={mate.role}
      // None from a computer whose Synara does not publish it yet.
      activityAt={mate.activityAt}
      now={now}
      status={status}
      tone={statusTone(mate.status)}
      mark={sidebarRowMark(mate.status, mate.unread)}
      selected={selected}
      onSelect={() => openRemoteMate(entry)}
      {...menuTriggers(mate.name, ROW_MORE_CLASS_NAME, (at) => onMenu(entry, at))}
    />
  );
}

/** The computer filter: this computer, or one connected computer; an amber dot marks where a
 * mate waits on the user. It shows only while another computer publishes mates. */
function ComputerFilter({ layout }: { readonly layout: SidebarMateLayout }) {
  const { t } = useTranslation();
  const setScope = useMatesSidebarView((store) => store.setScope);
  const waiting = (
    <>
      <MateStatusDot tone="attention" />
      <span className="sr-only">{t("mates:needsYou")}</span>
    </>
  );
  const options: { value: MatesComputerScope; label: string; mark?: ReactNode }[] = [
    {
      value: "here",
      label: t("mates:thisComputer"),
      ...(layout.hereNeedsYou ? { mark: waiting } : {}),
    },
    ...layout.computers.map((computer) => ({
      value: computer.scope,
      label: computer.host,
      ...(computer.needsYou ? { mark: waiting } : {}),
    })),
  ];
  return (
    // The pills' text lines up with the panel title's.
    <div className="px-1.5 pb-2">
      <FilterPillGroup
        value={layout.scope}
        options={options}
        onChange={setScope}
        ariaLabel={t("mates:computerFilter")}
        className="flex-wrap"
      />
    </div>
  );
}

export function MatesSidebar() {
  const { t } = useTranslation();
  const root = useFillScrollView();
  const showMoreUnreads = useUnreadBelow(root);
  const search = useSearch({ strict: false }) as { readonly mate?: string };
  const status = useMatesStore((store) => store.status);
  const data = useMatesStore((store) => store.data);
  const openCreate = useMateEditor((store) => store.openCreate);
  const showMenu = useMateMenu();
  const showRemoteMenu = useRemoteMateMenu();
  const location = useLocation({
    select: (current) => ({ pathname: current.pathname, searchStr: current.searchStr }),
  });
  const remote = remoteSelection(location.pathname, location.searchStr);
  // The page shows the same mate: a stale `?mate=` highlights SynMate, as the page opens it. On
  // another computer's page, none of this computer's mates is the one shown.
  const activeMateId =
    location.pathname === "/remote" ? null : (selectedMate(data, search.mate)?.id ?? null);
  // One computer's mates at a time, through the filter: the same mate never lists twice.
  const sessions = useWorkspaceSessions();
  const scope = useMatesSidebarView((store) => store.scope);
  const layout = useMemo(
    () => sidebarMateLayout(data.mates, sessions, { scope }),
    [data.mates, sessions, scope],
  );
  const severalComputers = layout.computers.length > 0;
  const listedComputer = layout.computers.find((computer) => computer.scope === layout.scope);
  const rowCount = layout.needsYou.length + layout.rest.length;
  const clockMs = useNowMs(rowCount > 0, ROW_CLOCK_MS);
  const now = Math.floor(clockMs / ROW_CLOCK_MS) * ROW_CLOCK_MS;
  const renderRow = (entry: SidebarMateEntry) =>
    entry.where === "here" ? (
      <MateRow
        key={entry.mate.id}
        mate={entry.mate}
        selected={activeMateId === entry.mate.id}
        now={now}
        onMenu={showMenu}
      />
    ) : (
      <RemoteMateRow
        key={`${entry.session.host.hostId}:${entry.mate.id}`}
        entry={entry}
        selected={isRemoteSelected(entry, remote)}
        now={now}
        onMenu={showRemoteMenu}
      />
    );
  // The listed computer's SynMate and pinned mates, always on top.
  const renderTiles = (entries: readonly SidebarMateEntry[], last?: ReactNode) =>
    entries.length > 0 ? (
      <div className="tiles" role="group" aria-label={t("mates:pinned")}>
        {entries.map((entry) =>
          entry.where === "here" ? (
            <Tile
              key={entry.mate.id}
              mate={entry.mate}
              selected={activeMateId === entry.mate.id}
              onMenu={showMenu}
            />
          ) : (
            <RemoteTile
              key={`${entry.session.host.hostId}:${entry.mate.id}`}
              entry={entry}
              selected={isRemoteSelected(entry, remote)}
              onMenu={showRemoteMenu}
            />
          ),
        )}
        {last}
      </div>
    ) : null;

  let body: ReactNode;
  if (status === "subscription_required" || status === "sign_in_required") {
    body = (
      <p className="conversations__none">
        {status === "sign_in_required" ? t("mates:hostSignIn") : t("mates:altoSidebarNote")}
      </p>
    );
  } else if (status === "unavailable") {
    body = <p className="conversations__none">{t("mates:unavailable")}</p>;
  } else if (status === "error" && data.mates.length === 0) {
    body = (
      <div className="conversations__none" role="alert">
        <span>{t("mates:loadFailed")}</span>
        <RetryButton onClick={retryMatesLoad} />
      </div>
    );
  } else if (status !== "ready" && data.mates.length === 0) {
    body = <SkeletonRows label={t("mates:loading")} />;
  } else {
    const tiles = renderTiles(
      layout.tiles,
      // Where this computer's first mate will sit.
      layout.alone && !listedComputer && status === "ready" ? (
        <AddMateTile onCreate={() => openCreate()} />
      ) : null,
    );
    // Derived from the mates' status: a row leaves when its wait ends.
    const needsYou =
      layout.needsYou.length > 0 ? (
        <div role="group" aria-label={t("mates:needsYou")} className="mb-3 flex flex-col gap-px">
          <SidebarSectionLabel label={t("mates:needsYou")} />
          {layout.needsYou.map((entry) => renderRow(entry))}
        </div>
      ) : null;
    // With a "Needs you" group right above, the mates that wait for nothing get a label too.
    const rest =
      layout.needsYou.length > 0 && layout.rest.length > 0 ? (
        <div role="group" aria-label={t("mates:otherMates")} className="flex flex-col gap-px">
          <SidebarSectionLabel label={t("mates:otherMates")} />
          {layout.rest.map((entry) => renderRow(entry))}
        </div>
      ) : (
        layout.rest.map((entry) => renderRow(entry))
      );
    // Only where it is true: a computer whose SynMate has no mate to hand work to, or (never
    // once SynMate is set up) no mate at all. A pinned mate is a mate too.
    const none = layout.alone ? (
      listedComputer ? (
        <p className="conversations__none">
          {t("mates:onlySynMateOn", { host: listedComputer.host })}
        </p>
      ) : (
        <div className="conversations__none">
          <span>{t("mates:synMateAlone")}</span>
          <CapsuleButton kind="normal" small onClick={() => openCreate({ template: "crew" })}>
            {t("mates:createCrew")}
          </CapsuleButton>
        </div>
      )
    ) : layout.order.length === 0 ? (
      <div className="conversations__none">
        <span>{t("mates:noMatesYet")}</span>
        <CapsuleButton kind="normal" small onClick={() => openCreate({ template: "crew" })}>
          {t("mates:createCrew")}
        </CapsuleButton>
      </div>
    ) : null;
    body = (
      <>
        {severalComputers ? <ComputerFilter layout={layout} /> : null}
        {tiles}
        <div className="sidebar__scroll">
          <nav className="conversations" aria-label={t("mates:myMates")}>
            {needsYou}
            {rest}
            {none}
          </nav>
        </div>
        {showMoreUnreads ? (
          <button
            type="button"
            className={cn("sidebar__more-unreads", POPOVER_ENTER_MOTION_CLASS)}
            onClick={showMoreUnreads}
          >
            <Icon name="arrow-down" size="sm" />
            {t("mates:moreUnreads")}
          </button>
        ) : null}
      </>
    );
  }

  // With other computers listed, "+" says where the new mate goes: it is always this computer.
  const newMateLabel = severalComputers ? t("mates:newMateHere") : t("mates:newMate");
  return (
    <div ref={root} className="hb mates-sidebar">
      <SidebarPanelTitle title={t("mates:pageTitle")}>
        <Badge variant="secondary" size="sm">
          {t("mates:betaBadge")}
        </Badge>
        {status === "ready" ? (
          <SidebarIconButton
            icon={AddPlusIcon}
            label={newMateLabel}
            tooltip={newMateLabel}
            tooltipSide="bottom"
            onClick={() => openCreate()}
          />
        ) : null}
      </SidebarPanelTitle>
      {body}
    </div>
  );
}
