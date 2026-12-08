// FILE: SynbotSidebar.tsx
// Purpose: HoloBot's sidebar in Synara's sidebar panel on the SynBot page (shell/Sidebar.tsx,
//          PinnedTiles.tsx, ConversationRow.tsx and SidebarFoot.tsx): SynBot with its star and
//          the pinned bots as tiles three to a row (an amber dot while one waits for the user, a
//          blue one while it works, else Synara's unread dot while it has something unread);
//          a row per other bot as in HoloBot's list: its face, name and the time of its last
//          activity over a status line (its last word, amber "Waiting on you: …", or its work),
//          ending in one mark (amber while it waits on the user, else a blue unread dot); its full
//          role shows in a tooltip over the row. Rows waiting on the user sit first under "Needs
//          you" (derived: a row returns to
//          its place when the wait ends; a waiting tile keeps its place and its amber dot);
//          "More unreads" floats at the foot
//          while an unread row is out of view below. Bots on other connected computers sit with
//          these (their frames publish them), each with its computer's name; one opens on its
//          own computer. A bot's actions
//          (Open, Edit, Pin or Unpin, Mark as read or unread, Stop while it works, Remove) open
//          in Synara's context menu
//          (native on desktop) from a right-click, the keyboard's menu key or the row's "…"
//          button. Rows and tiles take the main sidebar's row styles (sidebarRowStyles.ts) and
//          hover strip (RowHoverActions); another computer's name is its meta chip
//          (SidebarMetaChip), the "Needs you" label the sidebar's section label
//          (SidebarSectionLabel). New bot is the + beside the title; the foot shows Stop all (the
//          composer's stop button and how much runs) only while there is something to stop. While
//          the bots load it shows placeholder rows; a failed load offers Retry.
// Layer: SynBot UI (rendered by Sidebar while the SynBot route is active)
// Exports: SynbotSidebar

import type { Bot, ContextMenuItem } from "@synara/contracts";
import { useLocation, useSearch } from "@tanstack/react-router";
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
import { AddPlusIcon, EllipsisIcon, GlobeIcon } from "~/lib/icons";
import type { WorkspaceBotNotice } from "~/lib/hosts/workspaceFrame";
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
import { latestBotActivityAt, latestBotPreview } from "~/synbot/botPreview.logic";
import {
  type SidebarBotEntry,
  openRemoteBot,
  remoteSelection,
  sidebarBotOrder,
} from "~/synbot/remoteBots.logic";
import { isBotUnread, latestBotReplyAt } from "~/synbot/botUnread.logic";
import {
  askToRemoveBot,
  askToStopAllBots,
  setBotPinned,
  setBotUnread,
  stopBots,
} from "~/synbot/synbotActions";
import {
  delegationBrief,
  orderedBots,
  selectedBot,
  sidebarRowLine,
  sidebarRowMark,
  synbotRunningCount,
  tasksForBot,
} from "~/synbot/synbotState.logic";
import { retrySynbotLoad, useSynbotStore } from "~/synbot/synbotStore";
import { COARSE_HIT_AREA_TALL_CLASS_NAME } from "~/touchTargetStyles";

import { describeSynbotError } from "../synbotErrors";
import { RowHoverActions } from "../../RowHoverActions";
import { SidebarIconButton } from "../../SidebarIconButton";
import { SidebarSectionLabel } from "../../SidebarListSection";
import { SidebarMetaChipStack } from "../../SidebarMetaChip";
import { SidebarPanelTitle } from "../../SidebarPanelTitle";
import { SidebarUnreadCompletionGlyph } from "../../SidebarStatusTrailingGlyph";
import { ComposerStopButton } from "../../chat/ComposerStopButton";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { StatusDot } from "../../ui/status-chip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { BotFace, botMood } from "../BotFace";
import { useBotEditor } from "../editor/botEditorStore";
import { CapsuleButton } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { useOpenBot } from "../synbotNav";
import { useBotStatusLine } from "../useBotStatusLine";
import { useBotUnread } from "../useBotUnread";
import "./shell.css";

/** Placeholder rows while the bots load. */
const SKELETON_ROWS = 3;

type BotMenuAction = "open" | "edit" | "toggle-pin" | "toggle-unread" | "stop" | "remove";

type MenuPoint = { readonly x: number; readonly y: number };

/** Where a bot's menu opens: at the pointer, or under the control for the keyboard's menu key
 * (its event has no pointer position) and the "…" button. */
function menuPoint(event: MouseEvent<HTMLElement>, below: boolean): MenuPoint {
  if (!below && (event.clientX !== 0 || event.clientY !== 0)) {
    return { x: event.clientX, y: event.clientY };
  }
  const rect = event.currentTarget.getBoundingClientRect();
  return below ? { x: rect.left, y: rect.bottom } : { x: rect.left, y: rect.top + rect.height / 2 };
}

/** What a bot's menu needs: the bot as listed, whether it reads unread (null where its
 * computer keeps no read marks), and what each action does on the bot's computer. */
interface BotMenuTarget {
  readonly bot: Pick<Bot, "id" | "kind" | "name" | "pinned" | "status">;
  readonly unread: boolean | null;
  readonly open: () => void;
  readonly edit: () => void;
  readonly setPinned: (pinned: boolean) => Promise<void>;
  readonly setUnread: (unread: boolean) => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly remove: () => void;
}

/** A bot's actions in Synara's context menu (native on desktop), for a bot on any computer. */
function useBotMenuFor() {
  const { t } = useTranslation();
  return useCallback(
    (target: BotMenuTarget, at: MenuPoint) => {
      const api = readNativeApi();
      if (!api) return;
      const { bot, unread } = target;
      const main = bot.kind === "main";
      const items: ContextMenuItem<BotMenuAction>[] = [
        { id: "open", label: t("synbot:open") },
        { id: "edit", label: t("synbotEditor:edit"), icon: THREAD_CONTEXT_MENU_ICONS.rename },
        ...(main
          ? []
          : [
              {
                id: "toggle-pin" as const,
                label: bot.pinned ? t("synbot:unpin") : t("synbot:pin"),
                icon: THREAD_CONTEXT_MENU_ICONS.pin,
              },
            ]),
        ...(unread === null
          ? []
          : [
              {
                id: "toggle-unread" as const,
                label: unread ? t("synbot:markRead") : t("synbot:markUnread"),
                icon: THREAD_CONTEXT_MENU_ICONS.markUnread,
              },
            ]),
        ...(bot.status === "working" || bot.status === "waiting"
          ? [{ id: "stop" as const, label: t("synbot:stop") }]
          : []),
        ...(main
          ? []
          : [
              {
                id: "remove" as const,
                label: t("synbotEditor:remove"),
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
              await target.setPinned(!bot.pinned);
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
          toastManager.add({ type: "error", title: describeSynbotError(error) });
        }
      })();
    },
    [t],
  );
}

/** This computer's bot's menu. */
function useBotMenu() {
  const openBot = useOpenBot();
  const openEdit = useBotEditor((store) => store.openEdit);
  const showMenu = useBotMenuFor();
  return useCallback(
    (bot: Bot, at: MenuPoint) => {
      // Read marks only exist on a host that keeps them.
      const unread = useSynbotStore.getState().data.messageState
        ? isBotUnread(bot, latestBotReplyAt(useStore.getState(), bot.threadId))
        : null;
      showMenu(
        {
          bot,
          unread,
          open: () => openBot(bot),
          edit: () => openEdit(bot.id),
          setPinned: (pinned) => setBotPinned(bot, pinned),
          setUnread: (next) => setBotUnread(bot, next),
          stop: () => stopBots(bot),
          // The confirmation leaves its chat for SynBot's when it was open.
          remove: () => askToRemoveBot(bot),
        },
        at,
      );
    },
    [openBot, openEdit, showMenu],
  );
}

function showNotices(notices: readonly WorkspaceBotNotice[]): void {
  for (const notice of notices) toastManager.add(notice);
}

/** Another computer's bot's menu: the actions run on that computer; Edit and Remove show
 * there, on its SynBot page. */
function useRemoteBotMenu() {
  const { t } = useTranslation();
  const showMenu = useBotMenuFor();
  return useCallback(
    (entry: RemoteBot, at: MenuPoint) => {
      const { bot, session } = entry;
      const actions = () => {
        const bots = readAvailableWorkspaceNavigation(session)?.bots;
        if (!bots) throw new Error(t("synbot:remoteUnavailable", { host: entry.host }));
        return bots;
      };
      const openThere = () => openRemoteBot(entry);
      showMenu(
        {
          bot,
          unread: bot.unread,
          open: openThere,
          edit: () => {
            const bots = actions();
            openThere();
            bots.edit(bot.id);
          },
          // The other computer's frame may be hidden: its toasts show here.
          setPinned: (pinned) => actions().setPinned(bot.id, pinned).then(showNotices),
          setUnread: (unread) => actions().setUnread(bot.id, unread).then(showNotices),
          stop: () => actions().stop(bot.id).then(showNotices),
          remove: () => {
            const bots = actions();
            openThere();
            bots.remove(bot.id);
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
function BotMoreButton({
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
        label={t("synbot:botActions", { name })}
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

/** A tile's or row's two ways into its bot's menu: a right-click (or the keyboard's menu key) on
 * it, and its "…" button. */
function menuTriggers(name: string, moreClassName: string, onMenu: (at: MenuPoint) => void) {
  return {
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      onMenu(menuPoint(event, false));
    },
    more: <BotMoreButton name={name} className={moreClassName} onOpen={onMenu} />,
  };
}

/** What a bot's dot says: waiting for the user, working, or neither. */
type StatusTone = "attention" | "active" | "muted";

const statusTone = (status: Bot["status"]): StatusTone =>
  status === "waiting" ? "attention" : status === "working" ? "active" : "muted";

/** The dot beside a bot: amber while it waits for the user, blue while it works (kit tones). */
function BotStatusDot({ tone }: { readonly tone: Exclude<StatusTone, "muted"> }) {
  return (
    <StatusDot
      aria-hidden
      className={tone === "attention" ? "bg-[var(--warning)]" : "bg-[var(--hb-tone-active-text)]"}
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

/** The computer a bot is on, when it is another one: the main sidebar's meta chip (a globe with
 * the computer's name as its tooltip, as remote chats show theirs). */
function HostChip({ host }: { readonly host: string }) {
  return (
    <>
      <SidebarMetaChipStack
        chips={[
          {
            id: "host",
            tooltip: host,
            icon: <GlobeIcon className="text-sky-600 dark:text-sky-400" aria-hidden />,
          },
        ]}
      />
      <span className="sr-only">{host}</span>
    </>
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

/** A waiting bot's status line: what it last said, when it said something. */
const waitingLine = (t: ReturnType<typeof useTranslation>["t"], preview: string | null) =>
  preview ? t("synbot:waitingOnYouLine", { line: preview }) : t("synbot:status_waiting");

/** A tile's look: the face (SynBot's with its star), the name, the dot, and the computer it is
 * on when that is another one. */
function TileView({
  bot,
  selected,
  unread,
  host,
  onOpen,
  onContextMenu,
  more,
}: {
  readonly bot: Pick<Bot, "id" | "kind" | "mascot" | "name" | "status">;
  readonly selected: boolean;
  readonly unread: boolean;
  readonly host?: string | undefined;
  readonly onOpen: () => void;
  readonly onContextMenu?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  readonly more?: ReactNode;
}) {
  const { t } = useTranslation();
  const waiting = bot.status === "waiting";
  const busy = bot.status === "working";
  const state = waiting
    ? t("synbot:status_waiting")
    : busy
      ? t("synbot:isWorking", { name: bot.name })
      : unread
        ? t("synbot:unread")
        : undefined;
  const label = [bot.name, host, state].filter(Boolean).join(", ");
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
        <span className="tile__mascot">
          <BotFace bot={bot} size="tile" mood={botMood(bot.status)} />
          {bot.kind === "main" ? (
            <span className="tile__star" aria-hidden>
              <Icon name="star" size="xs" />
            </span>
          ) : null}
        </span>
        <span className="tile__name">
          <span className="tile__label">{bot.name}</span>
          {waiting || busy ? (
            <BotStatusDot tone={waiting ? "attention" : "active"} />
          ) : unread ? (
            <SidebarUnreadCompletionGlyph label={t("synbot:unread")} />
          ) : null}
        </span>
        {host ? (
          <span className="tile__host">
            <HostChip host={host} />
          </span>
        ) : null}
      </button>
      {more}
    </div>
  );
}

function Tile({
  bot,
  selected,
  onMenu,
}: {
  readonly bot: Bot;
  readonly selected: boolean;
  readonly onMenu: (bot: Bot, at: MenuPoint) => void;
}) {
  const openBot = useOpenBot();
  const unread = useBotUnread(bot);
  return (
    <TileView
      bot={bot}
      selected={selected}
      unread={unread}
      onOpen={() => openBot(bot)}
      {...menuTriggers(bot.name, TILE_MORE_CLASS_NAME, (at) => onMenu(bot, at))}
    />
  );
}

/** A tile's "…" sits in its top corner; a row's on its right, over the dot it hides. */
const TILE_MORE_CLASS_NAME = "top-1 right-1 bottom-auto my-0";
const ROW_MORE_CLASS_NAME = "right-2";

/** Marks a row the "More unreads" pill looks for. */
const ROW_ATTRIBUTE = "data-bot-row";

/** A two-line row: the main sidebar's density, roomier for the 32 px face. */
const ROW_LAYOUT_CLASS_NAME =
  "flex w-full items-center gap-[calc(var(--app-density-row-gap,0.5rem)+4px)] px-2 py-[calc(var(--app-density-row-padding-y,0.125rem)+6px)]";

/** The name over the status line, close together as in a messages list. */
const ROW_TEXT_CLASS_NAME = "flex min-w-0 flex-1 flex-col gap-px leading-tight";

/** The rows' clock: the times move on once a minute, so a memoized row re-renders at most once
 * a minute (as the Activity view's rows do). */
const ROW_CLOCK_MS = 60_000;

/** When the bot last did something, at the row's top right ("5m", "2h"): Synara's compact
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
  host,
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
  /** The bot's role, in full in a tooltip over the row (none when empty). */
  readonly role?: string | undefined;
  /** When the bot last did something; no time when unknown. */
  readonly activityAt?: string | null | undefined;
  readonly now: number;
  /** The computer the bot is on, when it is another one. */
  readonly host?: string | undefined;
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
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 truncate text-ui font-medium">{title}</span>
          {host ? <HostChip host={host} /> : null}
          {activityAt ? <ActivityTime at={activityAt} now={now} /> : null}
        </span>
        {/* The last word alone (HoloBot's list), then the row's one mark: amber while the
              bot waits for you, else the blue unread dot. */}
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
              <BotStatusDot tone="attention" />
            </span>
          ) : mark === "unread" ? (
            <UnreadDot label={t("synbot:unread")} />
          ) : null}
        </span>
      </span>
    </button>
  );
  return (
    <div
      className={rowFrameClassName(selected)}
      data-bot-row=""
      data-unread={mark === "unread" ? "" : undefined}
    >
      {role?.trim() ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipPopup side="right" className="max-w-64">
            <span className="block text-ui-xs text-muted-foreground">{t("synbot:roleLabel")}</span>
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

const BotRow = memo(function BotRow({
  bot,
  selected,
  now,
  onMenu,
}: {
  readonly bot: Bot;
  readonly selected: boolean;
  readonly now: number;
  readonly onMenu: (bot: Bot, at: MenuPoint) => void;
}) {
  const { t } = useTranslation();
  const openBot = useOpenBot();
  const statusLine = useBotStatusLine();
  const data = useSynbotStore((store) => store.data);
  const tasks = useMemo(() => tasksForBot(data, bot.id), [bot.id, data]);
  // A hand-off's preview prefers the live delegation's brief to the one read from its prompt.
  const briefOf = useCallback(
    (id: string) => delegationBrief(data.delegations, id),
    [data.delegations],
  );
  const previewText = useStore(
    (state) => latestBotPreview(state, bot.threadId, briefOf)?.text ?? null,
  );
  const activityAt = useStore((state) => latestBotActivityAt(state, bot.threadId, briefOf));
  const unread = useBotUnread(bot);
  const rowLine = sidebarRowLine(bot.status, previewText);
  const status =
    rowLine.kind === "waiting"
      ? waitingLine(t, rowLine.preview)
      : rowLine.kind === "preview"
        ? rowLine.text
        : statusLine(bot, tasks);
  return (
    <ConversationRow
      face={<BotFace bot={bot} size="row" mood={botMood(bot.status)} />}
      title={bot.name}
      role={bot.role}
      activityAt={activityAt}
      now={now}
      status={status}
      tone={statusTone(bot.status)}
      mark={sidebarRowMark(bot.status, unread)}
      selected={selected}
      onSelect={() => openBot(bot)}
      {...menuTriggers(bot.name, ROW_MORE_CLASS_NAME, (at) => onMenu(bot, at))}
    />
  );
});

/** The rows' shape while the bots load. */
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
    mutations.observe(el, { subtree: true, childList: true, attributeFilter: ["data-unread"] });
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      view.removeEventListener("scroll", schedule);
      resize.disconnect();
      mutations.disconnect();
    };
  }, [root]);
  return below ? () => below.scrollIntoView({ block: "center", behavior: "smooth" }) : null;
}

/** A bot on another connected computer, as that computer's frame published it. */
type RemoteBot = Extract<SidebarBotEntry, { readonly where: "remote" }>;

const isRemote = (entry: SidebarBotEntry): entry is RemoteBot => entry.where === "remote";

function isRemoteSelected(
  entry: RemoteBot,
  selection: ReturnType<typeof remoteSelection>,
): boolean {
  if (!selection) return false;
  if (selection.environmentId !== entry.session.host.executionScope.environmentId) return false;
  return selection.botId === null ? entry.bot.kind === "main" : selection.botId === entry.bot.id;
}

function RemoteTile({
  entry,
  selected,
  onMenu,
}: {
  readonly entry: RemoteBot;
  readonly selected: boolean;
  readonly onMenu: (entry: RemoteBot, at: MenuPoint) => void;
}) {
  return (
    <TileView
      bot={entry.bot}
      selected={selected}
      unread={entry.bot.unread}
      host={entry.host}
      onOpen={() => openRemoteBot(entry)}
      {...menuTriggers(entry.bot.name, TILE_MORE_CLASS_NAME, (at) => onMenu(entry, at))}
    />
  );
}

function RemoteBotRow({
  entry,
  selected,
  now,
  onMenu,
}: {
  readonly entry: RemoteBot;
  readonly selected: boolean;
  readonly now: number;
  readonly onMenu: (entry: RemoteBot, at: MenuPoint) => void;
}) {
  const { t } = useTranslation();
  const { bot } = entry;
  const status =
    bot.status === "waiting"
      ? waitingLine(t, bot.preview)
      : bot.status === "working"
        ? t("synbot:isWorking", { name: bot.name })
        : (bot.preview ?? bot.role);
  return (
    <ConversationRow
      face={<BotFace bot={bot} size="row" mood={botMood(bot.status)} />}
      title={bot.name}
      role={bot.role}
      // Another computer's summary carries no activity time: its row shows none.
      now={now}
      host={entry.host}
      status={status}
      tone={statusTone(bot.status)}
      mark={sidebarRowMark(bot.status, bot.unread)}
      selected={selected}
      onSelect={() => openRemoteBot(entry)}
      {...menuTriggers(bot.name, ROW_MORE_CLASS_NAME, (at) => onMenu(entry, at))}
    />
  );
}

export function SynbotSidebar() {
  const { t } = useTranslation();
  const root = useFillScrollView();
  const showMoreUnreads = useUnreadBelow(root);
  const search = useSearch({ strict: false }) as { readonly bot?: string };
  const status = useSynbotStore((store) => store.status);
  const data = useSynbotStore((store) => store.data);
  const openCreate = useBotEditor((store) => store.openCreate);
  const showMenu = useBotMenu();
  const showRemoteMenu = useRemoteBotMenu();
  const { main, pinned } = orderedBots(data.bots);
  const location = useLocation({
    select: (current) => ({ pathname: current.pathname, searchStr: current.searchStr }),
  });
  const remote = remoteSelection(location.pathname, location.searchStr);
  // The page shows the same bot: a stale `?bot=` highlights SynBot, as the page opens it. On
  // another computer's page, none of this computer's bots is the one shown.
  const activeBotId =
    location.pathname === "/remote" ? null : (selectedBot(data, search.bot)?.id ?? null);
  const tiles = main ? [main, ...pinned] : pinned;
  // Every connected computer's bots sit with this one's, as the classic sidebar lists every
  // computer's projects: its SynBot and pinned bots as tiles, the rest as rows.
  const sessions = useWorkspaceSessions();
  const order = useMemo(() => sidebarBotOrder(data.bots, sessions), [data.bots, sessions]);
  const remoteTiles = order.tiles.filter(isRemote);
  const running = synbotRunningCount(data);
  const clockMs = useNowMs(order.rows.length > 0, ROW_CLOCK_MS);
  const now = Math.floor(clockMs / ROW_CLOCK_MS) * ROW_CLOCK_MS;
  const renderRow = (entry: SidebarBotEntry) =>
    entry.where === "here" ? (
      <BotRow
        key={entry.bot.id}
        bot={entry.bot}
        selected={activeBotId === entry.bot.id}
        now={now}
        onMenu={showMenu}
      />
    ) : (
      <RemoteBotRow
        key={`${entry.session.host.hostId}:${entry.bot.id}`}
        entry={entry}
        selected={isRemoteSelected(entry, remote)}
        now={now}
        onMenu={showRemoteMenu}
      />
    );

  let body: ReactNode;
  if (status === "subscription_required") {
    body = <p className="conversations__none">{t("synbot:altoSidebarNote")}</p>;
  } else if (status === "unavailable") {
    body = <p className="conversations__none">{t("synbot:unavailable")}</p>;
  } else if (status === "error" && data.bots.length === 0) {
    body = (
      <div className="conversations__none" role="alert">
        <span>{t("synbot:loadFailed")}</span>
        <CapsuleButton kind="normal" small onClick={retrySynbotLoad}>
          {t("common:common_retry")}
        </CapsuleButton>
      </div>
    );
  } else if (status !== "ready" && data.bots.length === 0) {
    body = <SkeletonRows label={t("synbot:loading")} />;
  } else {
    body = (
      <>
        {tiles.length + remoteTiles.length > 0 ? (
          <div className="tiles" role="group" aria-label={t("synbot:pinned")}>
            {tiles.map((bot) => (
              <Tile key={bot.id} bot={bot} selected={activeBotId === bot.id} onMenu={showMenu} />
            ))}
            {remoteTiles.map((entry) => (
              <RemoteTile
                key={`${entry.session.host.hostId}:${entry.bot.id}`}
                entry={entry}
                selected={isRemoteSelected(entry, remote)}
                onMenu={showRemoteMenu}
              />
            ))}
          </div>
        ) : null}
        <div className="sidebar__scroll">
          <nav className="conversations" aria-label={t("synbot:myBots")}>
            {order.rows.length > 0 ? (
              <>
                {/* Derived from the bots' status: a row leaves when its wait ends. */}
                {order.needsYou.length > 0 ? (
                  <div
                    role="group"
                    aria-label={t("synbot:needsYou")}
                    className="mb-3 flex flex-col gap-px"
                  >
                    <SidebarSectionLabel label={t("synbot:needsYou")} />
                    {order.needsYou.map(renderRow)}
                  </div>
                ) : null}
                {/* With a "Needs you" group above, the bots that wait for nothing get a label too. */}
                {order.needsYou.length > 0 && order.rest.length > 0 ? (
                  <div
                    role="group"
                    aria-label={t("synbot:otherBots")}
                    className="flex flex-col gap-px"
                  >
                    <SidebarSectionLabel label={t("synbot:otherBots")} />
                    {order.rest.map(renderRow)}
                  </div>
                ) : (
                  order.rest.map(renderRow)
                )}
              </>
            ) : (
              <div className="conversations__none">
                <span>{t("synbot:noBotsYet")}</span>
                <CapsuleButton kind="normal" small onClick={() => openCreate({ template: "crew" })}>
                  {t("synbot:createCrew")}
                </CapsuleButton>
              </div>
            )}
          </nav>
        </div>
        {showMoreUnreads ? (
          <button
            type="button"
            className={cn("sidebar__more-unreads", POPOVER_ENTER_MOTION_CLASS)}
            onClick={showMoreUnreads}
          >
            <Icon name="arrow-down" size="sm" />
            {t("synbot:moreUnreads")}
          </button>
        ) : null}
        {running > 0 ? (
          <footer className="sidebar__foot">
            {/* The composer's own stop button, then how much runs; the whole row asks first. */}
            <Button
              variant="ghost"
              size="sm"
              className="h-auto gap-2 py-1 ps-1"
              onClick={askToStopAllBots}
            >
              <ComposerStopButton render={<span />} aria-hidden tabIndex={-1} />
              <span>{t("synbot:stopAll")}</span>
              <span className="text-muted-foreground">
                {t("synbot:stopAllRunning", { count: running })}
              </span>
            </Button>
          </footer>
        ) : null}
      </>
    );
  }

  return (
    <div ref={root} className="hb synbot-sidebar">
      <SidebarPanelTitle title={t("synbot:pageTitle")}>
        <Badge variant="secondary" size="sm">
          {t("synbot:betaBadge")}
        </Badge>
        {status === "ready" ? (
          <SidebarIconButton
            icon={AddPlusIcon}
            label={t("synbot:newBot")}
            tooltip={t("synbot:newBot")}
            tooltipSide="bottom"
            onClick={() => openCreate()}
          />
        ) : null}
      </SidebarPanelTitle>
      {body}
    </div>
  );
}
