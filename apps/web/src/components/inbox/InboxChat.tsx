// FILE: InboxChat.tsx
// Purpose: The Inbox chat (Beta, /inbox/chat): the Inbox writes to the user like a bot in a
//          messaging app. Each time a chat's turn ends, a message arrives: "<chat> finished." and
//          the short recap the server wrote of what it did; a chat that finishes again sends
//          another one. A click on a message opens that chat where it lives (a bot's on the
//          SynBot page, another computer's on that computer). Messages from every connected
//          computer read as one conversation, oldest first, with a day line where the day
//          changes. While the page is in front of the user its messages count as read. Built
//          from the SynBot page's pieces: its shell, top strip, transcript and bubbles.
// Layer: Inbox UI (route component for /inbox/chat)
// Exports: default InboxChat

import type { ChatRecap, ThreadId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useAppSettings } from "~/appSettings";
import { buildInboxChatRows, orderedChatRecaps } from "~/chatRecaps/chatRecaps.logic";
import {
  loadOlderChatRecaps,
  markAllChatRecapsRead,
  startChatRecapsLiveSync,
  useChatRecapsLiveSync,
  useChatRecapsStore,
} from "~/chatRecaps/chatRecapsStore";
import { useTranslation } from "~/i18n";
import { openWorkspacePath } from "~/lib/hosts/workspaceCommands";
import {
  readAvailableWorkspaceNavigation,
  useWorkspaceSessions,
  type WorkspaceSession,
} from "~/lib/hosts/workspaceSessions";
import { InboxIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useStore } from "~/store";
import { remoteBotPath } from "~/synbot/remoteBots.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import { formatDayAwareTimestamp, formatShortTimestamp } from "~/timestampFormat";

import { CHAT_CONTENT_CARD_CLASS_NAME } from "../chat/composerPickerStyles";
import { CapsuleButton, IconButton, Strip, Text } from "../synbot/kit/controls";
import { PageState } from "../synbot/shell/SynbotPage";
import { useOpenBot } from "../synbot/synbotNav";
import { useBarHeights } from "../synbot/thread/ThreadPane";
import { Transcript, type TranscriptEdges } from "../synbot/thread/Transcript";
import { SidebarTrigger } from "../ui/sidebar";
import "../synbot/kit/holobot.css";
import "../synbot/shell/shell.css";
import "../synbot/thread/thread.css";
import "./inboxChat.css";

/** The Inbox's own face where a bot shows its mascot. */
function InboxFace({ large }: { readonly large?: boolean }) {
  return (
    <span className={cn("inbox-chat__face", large && "inbox-chat__face--large")} aria-hidden>
      <InboxIcon />
    </span>
  );
}

/** What a message needs to say which chat it is about and to open it. */
interface MessageTarget {
  readonly title: string | null;
  readonly host: string | null;
  readonly open: () => void;
}

function Message({ recap, target }: { readonly recap: ChatRecap; readonly target: MessageTarget }) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const title = target.title ?? t("workspace:inboxChat_untitled");
  const what = recap.needsYou
    ? t("workspace:inboxChat_waiting")
    : recap.outcome === "failed"
      ? t("workspace:inboxChat_failed")
      : recap.outcome === "interrupted"
        ? t("workspace:inboxChat_interrupted")
        : t("workspace:inboxChat_finished");
  return (
    <div className="row row--group row--bot">
      <div className="bot">
        <button
          type="button"
          className="bubble bubble--bot inbox-message"
          title={t("workspace:inboxChat_openChat", { title })}
          onClick={target.open}
        >
          <span>
            <span className="inbox-message__title">{title}</span> {what}
          </span>
          <span>{recap.recap}</span>
        </button>
        <span className="inbox-message__meta">
          {recap.readAt === null ? (
            <span className="inbox-message__unread" title={t("workspace:inboxChat_unread")} />
          ) : null}
          <span>{formatShortTimestamp(recap.createdAt, settings.timestampFormat)}</span>
          {target.host ? <span>· {target.host}</span> : null}
        </span>
      </div>
    </div>
  );
}

/** While the page is in front of the user, every computer's messages count as read. */
function useReadWhileOpen(
  localUnread: number,
  remote: readonly { readonly session: WorkspaceSession; readonly unreadCount: number }[],
) {
  const remoteUnread = remote.reduce((sum, source) => sum + source.unreadCount, 0);
  const remoteRef = useRef(remote);
  useEffect(() => {
    remoteRef.current = remote;
  });
  useEffect(() => {
    if (localUnread + remoteUnread === 0) return;
    const read = () => {
      if (localUnread > 0) void markAllChatRecapsRead().catch(() => undefined);
      for (const source of remoteRef.current) {
        if (source.unreadCount === 0) continue;
        void readAvailableWorkspaceNavigation(source.session)
          ?.chatRecaps?.markAllRead()
          .catch(() => undefined);
      }
    };
    if (document.hasFocus()) {
      read();
      return;
    }
    window.addEventListener("focus", read, { once: true });
    return () => window.removeEventListener("focus", read);
  }, [localUnread, remoteUnread]);
}

export default function InboxChat() {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const navigate = useNavigate();
  const openBot = useOpenBot();
  useChatRecapsLiveSync();
  const status = useChatRecapsStore((store) => store.status);
  const error = useChatRecapsStore((store) => store.error);
  const data = useChatRecapsStore((store) => store.data);
  const loadingOlder = useChatRecapsStore((store) => store.loadingOlder);
  const sessions = useWorkspaceSessions();
  const threadById = useStore((state) => state.sidebarThreadSummaryById);
  const bots = useSynbotStore((store) => store.data.bots);

  const pane = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  useBarHeights(pane, top);
  const [edges, setEdges] = useState<TranscriptEdges>({ top: false, bottom: false });

  const remote = useMemo(
    () =>
      sessions.flatMap((session) =>
        session.summary?.chatRecaps
          ? [
              {
                session,
                hostKey: session.host.executionScope.environmentId,
                recaps: session.summary.chatRecaps.recaps,
                unreadCount: session.summary.chatRecaps.unreadCount,
              },
            ]
          : [],
      ),
    [sessions],
  );
  useReadWhileOpen(data.unreadCount, remote);

  const rows = useMemo(
    () =>
      buildInboxChatRows([
        { hostKey: null, recaps: orderedChatRecaps(data) },
        ...remote.map((source) => ({ hostKey: source.hostKey, recaps: source.recaps })),
      ]),
    [data, remote],
  );
  const botByThreadId = useMemo(() => new Map(bots.map((bot) => [bot.threadId, bot])), [bots]);
  const sessionByHostKey = useMemo(
    () => new Map(remote.map((source) => [source.hostKey, source.session])),
    [remote],
  );

  const targetOf = (hostKey: string | null, threadId: ThreadId): MessageTarget => {
    if (hostKey === null) {
      const bot = botByThreadId.get(threadId);
      return {
        title: bot?.name ?? threadById[threadId]?.title ?? null,
        host: null,
        // A bot's chat opens where it lives, on the SynBot page.
        open: () =>
          bot ? openBot(bot) : void navigate({ to: "/$threadId", params: { threadId } }),
      };
    }
    const session = sessionByHostKey.get(hostKey) as WorkspaceSession;
    const bot = session.summary?.bots?.find((candidate) => candidate.threadId === threadId);
    const thread = session.summary?.threads.find((candidate) => candidate.id === threadId);
    return {
      title: bot?.name ?? thread?.title ?? null,
      host: session.host.hostName,
      open: () => openWorkspacePath(session, bot ? remoteBotPath(bot) : `/${threadId}`),
    };
  };

  const messageCount = rows.length;
  let body: ReactNode;
  if (status === "unavailable" && remote.length === 0) {
    body = <PageState title={t("workspace:inboxChat_unavailable")} />;
  } else if (status === "error" && messageCount === 0) {
    body = (
      <PageState
        title={t("workspace:inboxChat_loadFailed")}
        description={error}
        onRetry={() => {
          useChatRecapsStore.setState({ status: "idle", error: null });
          startChatRecapsLiveSync();
        }}
      />
    );
  } else if (messageCount === 0 && status !== "ready" && status !== "unavailable") {
    body = <PageState title={t("workspace:inboxChat_loading")} busy />;
  } else {
    body = (
      <Transcript opens="inbox" watch={[rows]} bottomInsetPx={0} onEdges={setEdges}>
        {messageCount === 0 ? (
          <div className="first-use">
            <InboxFace large />
            <Text variant="title" as="h1">
              {t("workspace:inboxChat_firstUseTitle")}
            </Text>
            <Text variant="small" tone="muted">
              {t("workspace:inboxChat_firstUseDetail")}
            </Text>
          </div>
        ) : null}
        {data.nextCursor !== null ? (
          <div className="inbox-chat__earlier">
            <CapsuleButton
              kind="normal"
              small
              disabled={loadingOlder}
              onClick={() => void loadOlderChatRecaps()}
            >
              {t("workspace:inboxChat_loadEarlier")}
            </CapsuleButton>
          </div>
        ) : null}
        {rows.map((row) =>
          row.kind === "day" ? (
            <div key={row.key} className="separator" role="separator">
              {formatDayAwareTimestamp(row.at, settings.timestampFormat)}
            </div>
          ) : (
            <Message
              key={row.key}
              recap={row.recap}
              target={targetOf(row.hostKey, row.recap.threadId)}
            />
          ),
        )}
      </Transcript>
    );
  }

  return (
    <div className={cn("hb synbot-shell", CHAT_CONTENT_CARD_CLASS_NAME)}>
      <section
        ref={pane}
        className="hb-pane hb-pane--fill thread-pane"
        aria-label={t("workspace:inboxChat_listLabel")}
        data-under-top={edges.top || undefined}
        data-under-bottom={edges.bottom || undefined}
      >
        <div className="thread-pane__top" ref={top}>
          <Strip
            className="thread-strip"
            leading={
              <>
                <SidebarTrigger
                  aria-label={t("workspace:sidebar_toggleThreadSidebar")}
                  className="size-11 shrink-0 md:hidden"
                />
                <span className="thread-pill inbox-chat__pill">
                  <InboxFace />
                  <span className="thread-pill__name">{t("workspace:inboxChat_name")}</span>
                </span>
              </>
            }
            trailing={
              <IconButton
                icon="arrow-right"
                kind="ghost"
                label={t("workspace:inboxChat_openPage")}
                title={t("workspace:inboxChat_openPage")}
                onClick={() => void navigate({ to: "/inbox" })}
              />
            }
          />
        </div>
        <div className="thread-pane__chat">{body}</div>
      </section>
    </div>
  );
}
