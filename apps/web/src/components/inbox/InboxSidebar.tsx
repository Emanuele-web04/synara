// FILE: InboxSidebar.tsx
// Purpose: The Inbox panel in the sidebar (Beta), built from the SynBot panel's rows: "Inbox" with
//          its unread count, Mark all as read and the Inbox page; then Waiting on you, Running,
//          Today, Yesterday and Older (folded). Each chat is one row: its face (its bot's, else
//          its provider's), its title, where it stands, the short recap the server wrote when
//          its turn ended, and when. A click opens the chat where it lives (another computer's on
//          that computer) and marks its recap read; a right-click offers Open and Mark as read.
//          Waiting and Running are this computer's live chats; other computers send recaps.
// Layer: Inbox UI (rendered by Sidebar while the Inbox panel is active)
// Exports: InboxSidebar

import type { ContextMenuItem, ThreadId } from "@synara/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";

import { useAppSettings } from "~/appSettings";
import {
  buildInboxPanelSections,
  orderedChatRecaps,
  type InboxPanelRow,
} from "~/chatRecaps/chatRecaps.logic";
import {
  loadOlderChatRecaps,
  markAllChatRecapsRead,
  markChatRecapsRead,
  startChatRecapsLiveSync,
  useChatRecapsStore,
} from "~/chatRecaps/chatRecapsStore";
import { useActivityThreads } from "~/hooks/useActivityThreads";
import { useDismissedThreadStatusKeys } from "~/hooks/useDismissedThreadStatusKeys";
import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { THREAD_CONTEXT_MENU_ICONS } from "~/lib/contextMenuIcons";
import { openWorkspacePath } from "~/lib/hosts/workspaceCommands";
import {
  readAvailableWorkspaceNavigation,
  useWorkspaceSessions,
  type WorkspaceSession,
} from "~/lib/hosts/workspaceSessions";
import { ArrowUpRightIcon, CheckIcon } from "~/lib/icons";
import { formatRelativeTime } from "~/lib/relativeTime";
import { resolveThreadDisplayProvider } from "~/lib/threadDisplayProvider";
import { readNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { remoteBotPath } from "~/synbot/remoteBots.logic";
import { useSynbotStore } from "~/synbot/synbotStore";

import { ProviderIcon } from "../ProviderIcon";
import { SidebarIconButton } from "../SidebarIconButton";
import { SidebarSectionLabel, SidebarShowMoreRow } from "../SidebarListSection";
import { SidebarPanelTitle } from "../SidebarPanelTitle";
import { BotFace } from "../synbot/BotFace";
import { useOpenBot } from "../synbot/synbotNav";
import { ConversationRow } from "../synbot/shell/ConversationRow";
import { CapsuleButton, type DotTone } from "../synbot/kit/controls";
import { toastManager } from "../ui/toast";
import { Badge } from "../ui/badge";
import { CountBadge } from "../ui/count-badge";
import { groupInboxThreads, resolveInboxDay, type NeedsYouKind } from "./inbox.logic";
import "../synbot/shell/shell.css";

type RowMenuAction = "open" | "mark-read";

/** Where a row's chat lives, and what the row shows of it. */
interface RowView {
  readonly title: string;
  readonly face: ReactNode;
  readonly host: string | undefined;
  readonly open: () => void;
  readonly markRead: () => Promise<void>;
}

/** A chat's provider in the slot a bot's face takes (the mascot's 22 px pill size). */
function ProviderFace({
  provider,
}: {
  readonly provider: Parameters<typeof ProviderIcon>[0]["provider"];
}) {
  return (
    <span className="flex size-[22px] shrink-0 items-center justify-center" aria-hidden>
      <ProviderIcon provider={provider} className="size-4" />
    </span>
  );
}

function menuPoint(event: MouseEvent<HTMLElement>) {
  if (event.clientX !== 0 || event.clientY !== 0) return { x: event.clientX, y: event.clientY };
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left, y: rect.top + rect.height / 2 };
}

/** Whether the row's chat is the one open in the main pane on this computer. */
function useOpenThreadId(): string | null {
  const params = useParams({ strict: false }) as { readonly threadId?: string };
  return params.threadId ?? null;
}

function InboxRow({
  row,
  view,
  status,
  tone,
  nowMs,
  selected,
}: {
  readonly row: InboxPanelRow;
  readonly view: RowView;
  readonly status: string;
  readonly tone: DotTone;
  readonly nowMs: number;
  readonly selected: boolean;
}) {
  const { t, formatLocale } = useTranslation();
  const unread = row.recap !== null && row.recap.readAt === null;
  const markRead = () =>
    view
      .markRead()
      .catch(() =>
        toastManager.add({ type: "error", title: t("workspace:inboxPanel_markFailed") }),
      );
  const open = () => {
    view.open();
    if (unread) void markRead();
  };
  const onContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const api = readNativeApi();
    if (!api) return;
    const items: ContextMenuItem<RowMenuAction>[] = [
      { id: "open", label: t("workspace:inboxPanel_open") },
      ...(unread
        ? [
            {
              id: "mark-read" as const,
              label: t("workspace:inboxPanel_markRead"),
              icon: THREAD_CONTEXT_MENU_ICONS.markUnread,
            },
          ]
        : []),
    ];
    void api.contextMenu.show(items, menuPoint(event)).then((action) => {
      if (action === "open") open();
      else if (action === "mark-read") void markRead();
    });
  };
  return (
    <ConversationRow
      face={view.face}
      title={view.title}
      host={view.host}
      time={formatRelativeTime(new Date(row.atMs).toISOString(), nowMs, formatLocale)}
      status={status}
      detail={row.recap?.recap}
      tone={tone}
      unread={unread}
      selected={selected}
      onSelect={open}
      onContextMenu={onContextMenu}
    />
  );
}

export function InboxSidebar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openBot = useOpenBot();
  const nowMs = useNowMs(true, 60_000);
  const status = useChatRecapsStore((store) => store.status);
  const data = useChatRecapsStore((store) => store.data);
  const loadingOlder = useChatRecapsStore((store) => store.loadingOlder);
  const sessions = useWorkspaceSessions();
  const threadById = useStore((state) => state.sidebarThreadSummaryById);
  const bots = useSynbotStore((store) => store.data.bots);
  const openThreadId = useOpenThreadId();
  const [olderOpen, setOlderOpen] = useState(false);

  // This computer's live chats: the same lists and rules as the Inbox page's.
  const { settings } = useAppSettings();
  const dismissed = useDismissedThreadStatusKeys();
  const { visibleNonGroupThreads } = useActivityThreads({
    hideAutomationRunThreads: !settings.showAutomationRunThreads,
  });
  const liveGroups = useMemo(
    () => groupInboxThreads(visibleNonGroupThreads, dismissed),
    [dismissed, visibleNonGroupThreads],
  );
  const needsYouKindById = useMemo(
    () =>
      new Map<string, NeedsYouKind>(liveGroups.needsYou.map((item) => [item.thread.id, item.kind])),
    [liveGroups.needsYou],
  );

  const remoteSources = useMemo(
    () =>
      sessions.flatMap((session) =>
        session.summary?.chatRecaps
          ? [
              {
                session,
                hostKey: session.host.executionScope.environmentId,
                summary: session.summary.chatRecaps,
              },
            ]
          : [],
      ),
    [sessions],
  );
  const sessionByHostKey = useMemo(
    () => new Map(remoteSources.map((source) => [source.hostKey, source.session])),
    [remoteSources],
  );
  const day = resolveInboxDay(nowMs);
  const sections = useMemo(
    () =>
      buildInboxPanelSections({
        sources: [
          { hostKey: null, recaps: orderedChatRecaps(data) },
          ...remoteSources.map((source) => ({
            hostKey: source.hostKey,
            recaps: source.summary.recaps,
          })),
        ],
        live: [
          ...liveGroups.needsYou.map((item) => ({
            threadId: item.thread.id,
            state: "waiting" as const,
            atMs: Date.parse(item.thread.updatedAt ?? "") || 0,
          })),
          ...liveGroups.working.map((thread) => ({
            threadId: thread.id,
            state: "running" as const,
            atMs: Date.parse(thread.updatedAt ?? "") || 0,
          })),
        ],
        todayStartMs: day.fromMs,
        yesterdayStartMs: day.previousDay.fromMs,
      }),
    [data, day.fromMs, day.previousDay.fromMs, liveGroups, remoteSources],
  );
  const unreadCount =
    data.unreadCount + remoteSources.reduce((sum, source) => sum + source.summary.unreadCount, 0);

  const botByThreadId = useMemo(() => new Map(bots.map((bot) => [bot.threadId, bot])), [bots]);

  const viewOf = (row: InboxPanelRow): RowView => {
    const untitled = t("workspace:inboxPanel_untitled");
    if (row.hostKey === null) {
      const thread = threadById[row.threadId];
      const bot = botByThreadId.get(row.threadId);
      return {
        title: bot?.name ?? thread?.title ?? untitled,
        face: bot ? (
          <BotFace bot={bot} size="pill" />
        ) : (
          <ProviderFace provider={thread ? resolveThreadDisplayProvider(thread) : null} />
        ),
        host: undefined,
        // A bot's chat opens where it lives, on the SynBot page.
        open: () =>
          bot
            ? openBot(bot)
            : void navigate({ to: "/$threadId", params: { threadId: row.threadId } }),
        markRead: () => markChatRecapsRead([row.threadId]),
      };
    }
    const session = sessionByHostKey.get(row.hostKey) as WorkspaceSession;
    const thread = session.summary?.threads.find((candidate) => candidate.id === row.threadId);
    const bot = session.summary?.bots?.find((candidate) => candidate.threadId === row.threadId);
    return {
      title: bot?.name ?? thread?.title ?? untitled,
      face: bot ? (
        <BotFace bot={bot} size="pill" />
      ) : (
        <ProviderFace provider={thread ? resolveThreadDisplayProvider(thread) : null} />
      ),
      host: session.host.hostName,
      open: () => openWorkspacePath(session, bot ? remoteBotPath(bot) : `/${row.threadId}`),
      markRead: async () => {
        const navigation = readAvailableWorkspaceNavigation(session);
        if (!navigation?.chatRecaps) throw new Error("This computer is not connected.");
        await navigation.chatRecaps.markRead([row.threadId as ThreadId]);
      },
    };
  };

  const statusOf = (row: InboxPanelRow): { readonly status: string; readonly tone: DotTone } => {
    if (row.live === "running")
      return { status: t("workspace:inboxPanel_status_running"), tone: "active" };
    if (row.live === "waiting") {
      const kind = row.hostKey === null ? needsYouKindById.get(row.threadId) : undefined;
      const status =
        kind === "approval"
          ? t("workspace:inboxPanel_status_approval")
          : kind === "input"
            ? t("workspace:inboxPanel_status_input")
            : kind === "plan"
              ? t("workspace:inboxPanel_status_plan")
              : t("workspace:inboxPanel_status_waiting");
      return { status, tone: "attention" };
    }
    if (row.recap?.needsYou && row.recap.readAt === null) {
      return { status: t("workspace:inboxPanel_status_waiting"), tone: "attention" };
    }
    switch (row.recap?.outcome) {
      case "failed":
        return { status: t("workspace:inboxPanel_status_failed"), tone: "muted" };
      case "interrupted":
        return { status: t("workspace:inboxPanel_status_interrupted"), tone: "muted" };
      default:
        return { status: t("workspace:inboxPanel_status_completed"), tone: "muted" };
    }
  };

  const renderRows = (rows: readonly InboxPanelRow[]) =>
    rows.map((row) => {
      const { status: line, tone } = statusOf(row);
      return (
        <InboxRow
          key={row.key}
          row={row}
          view={viewOf(row)}
          status={line}
          tone={tone}
          nowMs={nowMs}
          selected={row.hostKey === null && row.threadId === openThreadId}
        />
      );
    });

  const markAllRead = () => {
    const local = markAllChatRecapsRead();
    const remote = remoteSources.map((source) => {
      const navigation = readAvailableWorkspaceNavigation(source.session);
      return source.summary.unreadCount > 0 && navigation?.chatRecaps
        ? navigation.chatRecaps.markAllRead()
        : Promise.resolve();
    });
    void Promise.all([local, ...remote]).catch(() =>
      toastManager.add({ type: "error", title: t("workspace:inboxPanel_markFailed") }),
    );
  };

  const total =
    sections.waiting.length +
    sections.running.length +
    sections.today.length +
    sections.yesterday.length +
    sections.older.length;
  const section = (label: string, rows: readonly InboxPanelRow[]) =>
    rows.length > 0 ? (
      <div className="flex flex-col">
        <SidebarSectionLabel label={label} className="mt-3" />
        {renderRows(rows)}
      </div>
    ) : null;

  let body: ReactNode;
  if (status === "unavailable" && remoteSources.length === 0) {
    body = <p className="conversations__none">{t("workspace:inboxPanel_unavailable")}</p>;
  } else if (status === "error" && total === 0) {
    body = (
      <div className="conversations__none" role="alert">
        <span>{t("workspace:inboxPanel_loadFailed")}</span>
        <CapsuleButton
          kind="normal"
          small
          onClick={() => {
            useChatRecapsStore.setState({ status: "idle", error: null });
            startChatRecapsLiveSync();
          }}
        >
          {t("workspace:inboxPanel_retry")}
        </CapsuleButton>
      </div>
    );
  } else if (total === 0 && (status === "ready" || status === "unavailable")) {
    body = (
      <div className="conversations__none">
        <span>{t("workspace:inboxPanel_empty")}</span>
        <span>{t("workspace:inboxPanel_emptyDetail")}</span>
      </div>
    );
  } else if (total === 0) {
    body = (
      <p className="conversations__none" role="status" aria-busy="true">
        {t("workspace:inboxPanel_loading")}
      </p>
    );
  } else {
    body = (
      <nav className="conversations" aria-label={t("workspace:inboxPanel_listLabel")}>
        {section(t("workspace:inboxPanel_waiting"), sections.waiting)}
        {section(t("workspace:inboxPanel_running"), sections.running)}
        {section(t("workspace:inboxPanel_today"), sections.today)}
        {section(t("workspace:inboxPanel_yesterday"), sections.yesterday)}
        {sections.older.length > 0 || data.nextCursor !== null ? (
          <div className="flex flex-col">
            <SidebarSectionLabel label={t("workspace:inboxPanel_older")} className="mt-3" />
            <SidebarShowMoreRow
              canShowMore={!olderOpen}
              canShowLess={false}
              onShowMore={() => setOlderOpen(true)}
              onShowLess={() => setOlderOpen(false)}
            />
            {olderOpen ? (
              <>
                {renderRows(sections.older)}
                <SidebarShowMoreRow
                  canShowMore={data.nextCursor !== null && !loadingOlder}
                  canShowLess
                  onShowMore={() => void loadOlderChatRecaps()}
                  onShowLess={() => setOlderOpen(false)}
                />
              </>
            ) : null}
          </div>
        ) : null}
      </nav>
    );
  }

  return (
    <div className="hb synbot-sidebar">
      <SidebarPanelTitle title={t("workspace:inboxPanel_title")}>
        <Badge variant="secondary" size="sm">
          {t("workspace:beta")}
        </Badge>
        <CountBadge count={unreadCount} />
        {unreadCount > 0 ? (
          <SidebarIconButton
            icon={CheckIcon}
            label={t("workspace:inboxPanel_markAllRead")}
            tooltip={t("workspace:inboxPanel_markAllRead")}
            tooltipSide="bottom"
            onClick={markAllRead}
          />
        ) : null}
        <SidebarIconButton
          icon={ArrowUpRightIcon}
          label={t("workspace:inboxPanel_openPage")}
          tooltip={t("workspace:inboxPanel_openPage")}
          tooltipSide="bottom"
          onClick={() => void navigate({ to: "/inbox" })}
        />
      </SidebarPanelTitle>
      <div className="sidebar__scroll">{body}</div>
    </div>
  );
}
