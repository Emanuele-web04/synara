// FILE: SynbotSidebar.tsx
// Purpose: HoloBot's sidebar in Synara's sidebar panel on the SynBot page (shell/Sidebar.tsx,
//          PinnedTiles.tsx, ConversationRow.tsx and SidebarFoot.tsx): SynBot with its star and
//          the pinned bots as tiles three to a row (an amber dot while one waits for the user, a
//          blue one while it works, else Synara's unread dot while it has something unread);
//          a row per other bot with its face, name and a status line (its last word, "Waiting
//          for you", or its work) ending in the same dots; "More unreads" floats at the foot
//          while an unread row is out of view below. Bots on other connected computers sit with
//          these (their frames publish them), each with its computer's name; one opens on its
//          own computer. A bot's actions
//          (Open, Edit, Pin or Unpin, Mark as read or unread, Stop while it works, Remove) open
//          in Synara's context menu
//          (native on desktop) from a right-click, the keyboard's menu key or the row's "…"
//          button. New bot is the + beside the title; the foot shows Stop all only while there is
//          something to stop. While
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
import { AddPlusIcon, EllipsisIcon } from "~/lib/icons";
import type { WorkspaceBotNotice } from "~/lib/hosts/workspaceFrame";
import {
  readAvailableWorkspaceNavigation,
  useWorkspaceSessions,
} from "~/lib/hosts/workspaceSessions";
import { readNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { latestBotPreview } from "~/synbot/botPreview.logic";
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
  synbotHasStoppableWork,
  tasksForBot,
} from "~/synbot/synbotState.logic";
import { retrySynbotLoad, useSynbotStore } from "~/synbot/synbotStore";

import { describeSynbotError } from "../synbotErrors";
import { SidebarIconButton } from "../../SidebarIconButton";
import { SidebarPanelTitle } from "../../SidebarPanelTitle";
import { SidebarUnreadCompletionGlyph } from "../../SidebarStatusTrailingGlyph";
import { Badge } from "../../ui/badge";
import { Skeleton } from "../../ui/skeleton";
import { BotFace, botMood } from "../BotFace";
import { useBotEditor } from "../editor/botEditorStore";
import { CapsuleButton, Dot, type DotTone } from "../kit/controls";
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

/** The row's or tile's "…": the same actions as a right-click, for touch and the keyboard. */
function BotMoreButton({
  name,
  className,
  onOpen,
}: {
  readonly name: string;
  readonly className: string;
  readonly onOpen: (at: MenuPoint) => void;
}) {
  const { t } = useTranslation();
  return (
    <SidebarIconButton
      icon={EllipsisIcon}
      label={t("synbot:botActions", { name })}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen(menuPoint(event, true));
      }}
    />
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

/** The dot beside a bot: amber while it waits for the user, blue while it works. */
const statusTone = (status: Bot["status"]): DotTone =>
  status === "waiting" ? "attention" : status === "working" ? "active" : "muted";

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
    <div className={`tile${selected ? " tile--selected" : ""}`}>
      <button
        type="button"
        className="tile__main"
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
            <Dot tone={waiting ? "attention" : "active"} small />
          ) : unread ? (
            <SidebarUnreadCompletionGlyph label={t("synbot:unread")} />
          ) : null}
        </span>
        {host ? <span className="tile__host">{host}</span> : null}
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
      {...menuTriggers(bot.name, "tile__more", (at) => onMenu(bot, at))}
    />
  );
}

function ConversationRow({
  face,
  title,
  host,
  status,
  tone,
  unread,
  selected,
  more,
  onSelect,
  onContextMenu,
}: {
  readonly face: ReactNode;
  readonly title: string;
  /** The computer the bot is on, when it is another one. */
  readonly host?: string | undefined;
  readonly status: string;
  readonly tone: DotTone;
  /** Something new since the user last read the chat (or they marked it unread). */
  readonly unread: boolean;
  readonly selected: boolean;
  readonly more?: ReactNode;
  readonly onSelect: () => void;
  readonly onContextMenu?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`conversation${selected ? " conversation--selected" : ""}`}
      data-unread={unread && tone !== "attention" && tone !== "active" ? "" : undefined}
    >
      <button
        type="button"
        className="conversation__main"
        aria-current={selected || undefined}
        onClick={onSelect}
        onContextMenu={onContextMenu}
      >
        {face}
        <span className="conversation__text">
          <span className="conversation__top">
            <span className="conversation__title">{title}</span>
            {host ? <span className="conversation__host">{host}</span> : null}
          </span>
          {/* The last word alone (HoloBot's list); a dot on the right only when the bot is
              working or waiting for you, else Synara's unread dot when it has news. */}
          <span className={`conversation__status conversation__status--${tone}`}>
            <span className="conversation__preview">{status}</span>
            {tone === "attention" || tone === "active" ? (
              <Dot tone={tone} small />
            ) : unread ? (
              <SidebarUnreadCompletionGlyph
                className="conversation__unread"
                label={t("synbot:unread")}
              />
            ) : null}
          </span>
        </span>
      </button>
      {more}
    </div>
  );
}

const BotRow = memo(function BotRow({
  bot,
  selected,
  onMenu,
}: {
  readonly bot: Bot;
  readonly selected: boolean;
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
  const waiting = bot.status === "waiting";
  const busy = bot.status === "working";
  const unread = useBotUnread(bot);
  const line = waiting || busy || !previewText ? statusLine(bot, tasks) : previewText;
  const status = waiting ? waitingLine(t, previewText) : line;
  return (
    <ConversationRow
      face={<BotFace bot={bot} size="row" mood={botMood(bot.status)} />}
      title={bot.name}
      status={status}
      tone={statusTone(bot.status)}
      unread={unread}
      selected={selected}
      onSelect={() => openBot(bot)}
      {...menuTriggers(bot.name, "conversation__more", (at) => onMenu(bot, at))}
    />
  );
});

/** The rows' shape while the bots load. */
function SkeletonRows({ label }: { readonly label: string }) {
  return (
    <div className="conversations" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <div key={index} className="conversation conversation--skeleton" aria-hidden>
          <Skeleton className="size-8 shrink-0 rounded-[22%]" />
          <span className="conversation__text">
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
      const rows = el.querySelectorAll<HTMLElement>(".conversation[data-unread]");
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
      {...menuTriggers(entry.bot.name, "tile__more", (at) => onMenu(entry, at))}
    />
  );
}

function RemoteBotRow({
  entry,
  selected,
  onMenu,
}: {
  readonly entry: RemoteBot;
  readonly selected: boolean;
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
      host={entry.host}
      status={status}
      tone={statusTone(bot.status)}
      unread={bot.unread}
      selected={selected}
      onSelect={() => openRemoteBot(entry)}
      {...menuTriggers(bot.name, "conversation__more", (at) => onMenu(entry, at))}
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
  const { main, pinned, others } = orderedBots(data.bots);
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
  const remoteRows = order.rows.filter(isRemote);
  const stoppable = synbotHasStoppableWork(data);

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
            {others.length + remoteRows.length > 0 ? (
              <>
                {others.map((bot) => (
                  <BotRow
                    key={bot.id}
                    bot={bot}
                    selected={activeBotId === bot.id}
                    onMenu={showMenu}
                  />
                ))}
                {remoteRows.map((entry) => (
                  <RemoteBotRow
                    key={`${entry.session.host.hostId}:${entry.bot.id}`}
                    entry={entry}
                    selected={isRemoteSelected(entry, remote)}
                    onMenu={showRemoteMenu}
                  />
                ))}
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
          <button type="button" className="sidebar__more-unreads" onClick={showMoreUnreads}>
            <Icon name="arrow-down" size="sm" />
            {t("synbot:moreUnreads")}
          </button>
        ) : null}
        {stoppable ? (
          <footer className="sidebar__foot">
            <CapsuleButton kind="ghost" compact onClick={askToStopAllBots}>
              <Icon name="stop" size="sm" />
              {t("synbot:stopAll")}
            </CapsuleButton>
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
