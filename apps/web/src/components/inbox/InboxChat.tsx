import type { ThreadId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useAppSettings } from "~/appSettings";
import { buildInboxChatRows, orderedChatRecaps } from "~/chatRecaps/chatRecaps.logic";
import {
  loadOlderChatRecaps,
  markAllChatRecapsRead,
  replyToChat,
  startChatRecapsLiveSync,
  useChatRecapsLiveSync,
  useChatRecapsStore,
} from "~/chatRecaps/chatRecapsStore";
import { useActivityThreads } from "~/hooks/useActivityThreads";
import { useDismissedThreadStatusKeys } from "~/hooks/useDismissedThreadStatusKeys";
import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { openWorkspacePath } from "~/lib/hosts/workspaceCommands";
import {
  readAvailableWorkspaceNavigation,
  useWorkspaceSessions,
  type WorkspaceSession,
} from "~/lib/hosts/workspaceSessions";
import { resolveThreadDisplayProvider } from "~/lib/threadDisplayProvider";
import { useStore } from "~/store";
import { remoteMatePath } from "~/mates/remoteMates.logic";
import { useMatesStore } from "~/mates/matesStore";

import { PageState } from "../mates/shell/MatesPage";
import { useOpenMate } from "../mates/matesNav";
import { toastManager } from "../ui/toast";
import { groupInboxThreads } from "./inbox.logic";
import {
  InboxChatView,
  type InboxChatFaceView,
  type InboxChatRowView,
  type InboxReplyTarget,
  type InboxRunningView,
  type InboxWaitingView,
} from "./InboxChatView";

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

interface ChatRef {
  readonly hostKey: string | null;
  readonly threadId: ThreadId;
  readonly title: string | null;
  readonly host: string | null;
  readonly face: InboxChatFaceView;
  readonly open: () => void;
  readonly reply: (text: string) => Promise<void>;
}

export default function InboxChat() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openMate = useOpenMate();
  const { settings } = useAppSettings();
  const nowMs = useNowMs(true, 15_000);
  useChatRecapsLiveSync();
  const status = useChatRecapsStore((store) => store.status);
  // A Stable host that asks for Synara Alto has no Inbox chat: the Inbox page instead.
  useEffect(() => {
    if (status === "subscription_required" || status === "sign_in_required")
      void navigate({ to: "/inbox", replace: true });
  }, [navigate, status]);
  const error = useChatRecapsStore((store) => store.error);
  const data = useChatRecapsStore((store) => store.data);
  const loadingOlder = useChatRecapsStore((store) => store.loadingOlder);
  const sessions = useWorkspaceSessions();
  const threadById = useStore((state) => state.sidebarThreadSummaryById);
  const mates = useMatesStore((store) => store.data.mates);
  const [replyKey, setReplyKey] = useState<string | null>(null);

  const dismissed = useDismissedThreadStatusKeys();
  const { visibleNonGroupThreads } = useActivityThreads({
    hideAutomationRunThreads: !settings.showAutomationRunThreads,
  });
  const live = useMemo(
    () => groupInboxThreads(visibleNonGroupThreads, dismissed),
    [dismissed, visibleNonGroupThreads],
  );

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
  const sessionByHostKey = useMemo(
    () => new Map(remote.map((source) => [source.hostKey, source.session])),
    [remote],
  );
  const mateByThreadId = useMemo(
    () => new Map(mates.map((mate) => [mate.threadId, mate])),
    [mates],
  );

  const chatOf = (hostKey: string | null, threadId: ThreadId): ChatRef => {
    if (hostKey === null) {
      const mate = mateByThreadId.get(threadId);
      const thread = threadById[threadId];
      return {
        hostKey,
        threadId,
        title: mate?.name ?? thread?.title ?? null,
        host: null,
        face: mate
          ? { kind: "mate", mate }
          : { kind: "provider", provider: thread ? resolveThreadDisplayProvider(thread) : null },
        open: () =>
          mate ? openMate(mate) : void navigate({ to: "/$threadId", params: { threadId } }),
        reply: (text) => replyToChat(threadId, text),
      };
    }
    const session = sessionByHostKey.get(hostKey) as WorkspaceSession;
    const mate = session.summary?.mates?.find((candidate) => candidate.threadId === threadId);
    const thread = session.summary?.threads.find((candidate) => candidate.id === threadId);
    return {
      hostKey,
      threadId,
      title: mate?.name ?? thread?.title ?? null,
      host: session.host.hostName,
      face: mate
        ? { kind: "mate", mate }
        : { kind: "provider", provider: thread ? resolveThreadDisplayProvider(thread) : null },
      open: () => openWorkspacePath(session, mate ? remoteMatePath(mate) : `/${threadId}`),
      reply: async (text) => {
        const actions = readAvailableWorkspaceNavigation(session)?.chatRecaps;
        if (!actions) throw new Error(t("workspace:inboxChat_hostGone"));
        await actions.reply(threadId, text);
      },
    };
  };

  const chatByKey = new Map<string, ChatRef>();
  const rows: InboxChatRowView[] = buildInboxChatRows([
    { hostKey: null, recaps: orderedChatRecaps(data) },
    ...remote.map((source) => ({ hostKey: source.hostKey, recaps: source.recaps })),
  ]).map((row) => {
    if (row.kind === "day") return row;
    const chat = chatOf(row.hostKey, row.recap.threadId);
    chatByKey.set(row.key, chat);
    return {
      kind: "message",
      key: row.key,
      face: chat.face,
      title: chat.title,
      host: chat.host,
      outcome: row.recap.outcome,
      needsYou: row.recap.needsYou,
      recap: row.recap.recap,
      at: row.recap.createdAt,
      unread: row.recap.readAt === null,
      // A recap from a computer on an older build has neither.
      filesChanged: row.recap.filesChanged ?? null,
      durationMs: row.recap.durationMs ?? null,
    };
  });
  const running: InboxRunningView[] = live.working.map((thread) => {
    const chat = chatOf(null, thread.id);
    const key = `running:${thread.id}`;
    chatByKey.set(key, chat);
    return {
      key,
      face: chat.face,
      title: chat.title,
      host: null,
      startedAt: thread.latestTurn?.startedAt ?? thread.updatedAt ?? new Date(nowMs).toISOString(),
    };
  });
  const waiting: InboxWaitingView[] = live.needsYou.map((item) => {
    const chat = chatOf(null, item.thread.id);
    const key = `waiting:${item.thread.id}`;
    chatByKey.set(key, chat);
    return {
      key,
      face: chat.face,
      title: chat.title,
      host: null,
      kind:
        item.kind === "approval" || item.kind === "input" || item.kind === "plan"
          ? item.kind
          : "waiting",
    };
  });

  const replyChat = replyKey ? chatByKey.get(replyKey) : undefined;
  const replyTarget: InboxReplyTarget | null = replyChat
    ? { key: replyKey as string, title: replyChat.title }
    : null;

  let placeholder: ReactNode = null;
  const empty = rows.length === 0 && running.length === 0;
  if (status === "unavailable" && remote.length === 0) {
    placeholder = <PageState title={t("workspace:inboxChat_unavailable")} />;
  } else if (status === "error" && empty) {
    placeholder = (
      <PageState
        title={t("workspace:inboxChat_loadFailed")}
        description={error}
        onRetry={() => {
          useChatRecapsStore.setState({ status: "idle", error: null });
          startChatRecapsLiveSync();
        }}
      />
    );
  } else if (empty && status !== "ready" && status !== "unavailable") {
    placeholder = <PageState title={t("workspace:inboxChat_loading")} busy />;
  }

  return (
    <InboxChatView
      rows={rows}
      running={running}
      waiting={waiting}
      nowMs={nowMs}
      placeholder={placeholder}
      hasEarlier={data.nextCursor !== null}
      loadingEarlier={loadingOlder}
      onLoadEarlier={() => void loadOlderChatRecaps()}
      onOpen={(key) => chatByKey.get(key)?.open()}
      onOpenPage={() => void navigate({ to: "/inbox" })}
      replyTarget={replyTarget}
      onReply={setReplyKey}
      onClearReply={() => setReplyKey(null)}
      onSend={async (text) => {
        if (!replyChat) return false;
        try {
          await replyChat.reply(text);
          setReplyKey(null);
          return true;
        } catch (cause) {
          toastManager.add({
            type: "error",
            title: t("workspace:inboxChat_sendFailed"),
            description: cause instanceof Error ? cause.message : undefined,
          });
          return false;
        }
      }}
    />
  );
}
