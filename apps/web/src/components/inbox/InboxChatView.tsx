// FILE: InboxChatView.tsx
// Purpose: What the Inbox chat draws, from plain view data (InboxChat feeds it real data). The
//          Inbox writes to the user like a mate in a messaging app, on the Mates page's pieces:
//          - under the top strip, the chats that wait on the user, pinned as cards with Open;
//          - the messages, one per finished turn: the chat's face, title and how it ended, the
//            short recap, what it touched and how long it took; a click opens the chat, Reply
//            under it answers that chat from here;
//          - at the end, the chats still working as typing rows (their face, "<chat> is
//            working · 2m"), which turn into their message when they finish;
//          - a composer floating over the end that sends the reply into the chosen chat.
// Layer: Inbox UI (presentational)
// Exports: InboxChatView, InboxChatFace, InboxChatFaceView, InboxChatMessageView,
//          InboxChatRowView, InboxRunningView, InboxWaitingView, InboxReplyTarget

import type { Mate, ChatRecapOutcome } from "@synara/contracts";
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { useAppSettings } from "~/appSettings";
import {
  useDesktopTopBarTrafficLightGutterClassName,
  useDesktopTopBarWindowControlsGutterClassName,
} from "~/hooks/useDesktopTopBarGutter";
import { useTranslation } from "~/i18n";
import { ArrowUpRightIcon, ComposerSendArrowIcon, InboxIcon, ReplyIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp, formatShortTimestamp } from "~/timestampFormat";

import { MESSAGE_ACTION_ICON_CLASS_NAME, MessageActionButton } from "../chat/MessageActionButton";
import { ProviderIcon } from "../ProviderIcon";
import {
  CHAT_CONTENT_CARD_CLASS_NAME,
  COMPOSER_ACTION_CIRCLE_CLASS_NAME,
  COMPOSER_SURFACE_SHADOW_CLASS_NAME,
  RAISED_SURFACE_BORDER_CLASS_NAME,
} from "../chat/composerPickerStyles";
import { MateFace } from "../mates/MateFace";
import { CapsuleButton, IconButton, StatusChip, Strip, type Tone } from "../mates/kit/controls";
import { useBarHeights } from "../mates/thread/ThreadPane";
import { Transcript, type TranscriptEdges } from "../mates/thread/Transcript";
import { Typing } from "../mates/thread/Typing";
import { SidebarHeaderNavigationControls } from "../SidebarHeaderNavigationControls";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarTrigger, useSidebar } from "../ui/sidebar";
import "../mates/kit/holobot.css";
import "../mates/shell/shell.css";
import "../mates/thread/thread.css";
import "./inboxChat.css";

/** Who a row is about: a mate's chat shows its mascot, any other chat its provider. */
export type InboxChatFaceView =
  | { readonly kind: "mate"; readonly mate: Pick<Mate, "id" | "kind" | "mascot"> }
  | {
      readonly kind: "provider";
      readonly provider: Parameters<typeof ProviderIcon>[0]["provider"];
    };

export interface InboxChatMessageView {
  readonly key: string;
  readonly face: InboxChatFaceView;
  readonly title: string | null;
  /** The other computer it ran on; null on this one. */
  readonly host: string | null;
  readonly outcome: ChatRecapOutcome;
  readonly needsYou: boolean;
  readonly recap: string;
  readonly at: string;
  readonly unread: boolean;
  /** Files the turn changed, when known. */
  readonly filesChanged: number | null;
  /** How long the turn ran, when known. */
  readonly durationMs: number | null;
}

export type InboxChatRowView =
  | { readonly kind: "day"; readonly key: string; readonly at: string }
  | ({ readonly kind: "message" } & InboxChatMessageView);

export interface InboxRunningView {
  readonly key: string;
  readonly face: InboxChatFaceView;
  readonly title: string | null;
  readonly host: string | null;
  readonly startedAt: string;
}

export type InboxWaitingKind = "approval" | "input" | "plan" | "waiting";

export interface InboxWaitingView {
  readonly key: string;
  readonly face: InboxChatFaceView;
  readonly title: string | null;
  readonly host: string | null;
  readonly kind: InboxWaitingKind;
}

/** The chat a reply goes to. */
export interface InboxReplyTarget {
  readonly key: string;
  readonly title: string | null;
}

/** The Inbox's own face where a mate shows its mascot. */
export function InboxFace({ large }: { readonly large?: boolean }) {
  return (
    <span className={cn("inbox-chat__face", large && "inbox-chat__face--large")} aria-hidden>
      <InboxIcon />
    </span>
  );
}

export function InboxChatFace({
  face,
  size,
}: {
  readonly face: InboxChatFaceView;
  readonly size: 14 | 20;
}) {
  if (face.kind === "mate") return <MateFace mate={face.mate} size={size} still />;
  return (
    <span className={cn("inbox-face", size === 14 && "inbox-face--small")} aria-hidden>
      <ProviderIcon provider={face.provider} />
    </span>
  );
}

/** "2m 14s", "45s", "1h 3m". */
function formatSpan(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}

function useStatus(message: InboxChatMessageView): { readonly label: string; readonly tone: Tone } {
  const { t } = useTranslation();
  if (message.needsYou) return { label: t("workspace:inboxChat_statusWaiting"), tone: "attention" };
  switch (message.outcome) {
    case "failed":
      return { label: t("workspace:inboxChat_statusFailed"), tone: "bad" };
    case "interrupted":
      return { label: t("workspace:inboxChat_statusStopped"), tone: "muted" };
    case "completed":
      return { label: t("workspace:inboxChat_statusDone"), tone: "good" };
  }
}

function Message({
  message,
  onOpen,
  onReply,
}: {
  readonly message: InboxChatMessageView;
  readonly onOpen: () => void;
  readonly onReply: () => void;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const status = useStatus(message);
  const title = message.title ?? t("workspace:inboxChat_untitled");
  const facts = [
    message.filesChanged !== null && message.filesChanged > 0
      ? t("workspace:inboxChat_files", { count: message.filesChanged })
      : null,
    message.durationMs !== null ? formatSpan(message.durationMs) : null,
    message.host,
  ].filter((fact): fact is string => fact !== null);
  return (
    <div className="row row--group row--mate">
      <div className="mate inbox-message-row">
        <button
          type="button"
          className="bubble bubble--mate inbox-message"
          title={t("workspace:inboxChat_openChat", { title })}
          onClick={onOpen}
        >
          <span className="inbox-message__head">
            <InboxChatFace face={message.face} size={20} />
            <span className="inbox-message__title">{title}</span>
            <StatusChip tone={status.tone} label={status.label} />
          </span>
          <span className="inbox-message__text">{message.recap}</span>
          {facts.length > 0 ? (
            <span className="inbox-message__facts">{facts.join(" · ")}</span>
          ) : null}
        </button>
        <div className="inbox-message__meta">
          {message.unread ? (
            <span className="inbox-message__unread" title={t("workspace:inboxChat_unread")} />
          ) : null}
          <span>{formatShortTimestamp(message.at, settings.timestampFormat)}</span>
          <span className="mate__actions inbox-message__actions">
            <MessageActionButton
              label={t("workspace:inboxChat_reply")}
              tooltip={t("workspace:inboxChat_reply")}
              onClick={onReply}
            >
              <ReplyIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
            </MessageActionButton>
            <MessageActionButton
              label={t("workspace:inboxChat_open")}
              tooltip={t("workspace:inboxChat_open")}
              onClick={onOpen}
            >
              <ArrowUpRightIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
            </MessageActionButton>
          </span>
        </div>
      </div>
    </div>
  );
}

function Running({ chat, nowMs }: { readonly chat: InboxRunningView; readonly nowMs: number }) {
  const { t } = useTranslation();
  const title = chat.title ?? t("workspace:inboxChat_untitled");
  const since = formatSpan(nowMs - (Date.parse(chat.startedAt) || nowMs));
  return (
    <Typing
      step={null}
      face={<InboxChatFace face={chat.face} size={14} />}
      label={t("workspace:inboxChat_working", {
        title,
        since: chat.host ? `${since} · ${chat.host}` : since,
      })}
    />
  );
}

function WaitingCards({
  waiting,
  onOpen,
}: {
  readonly waiting: readonly InboxWaitingView[];
  readonly onOpen: (key: string) => void;
}) {
  const { t } = useTranslation();
  if (waiting.length === 0) return null;
  const kindLabel: Record<InboxWaitingKind, string> = {
    approval: t("workspace:inboxChat_waitingApproval"),
    input: t("workspace:inboxChat_waitingInput"),
    plan: t("workspace:inboxChat_waitingPlan"),
    waiting: t("workspace:inboxChat_waitingReply"),
  };
  return (
    <section className="inbox-waiting" aria-label={t("workspace:inboxChat_waitingTitle")}>
      <p className="inbox-waiting__label">
        {t("workspace:inboxChat_waitingTitle")} · {waiting.length}
      </p>
      <div className="inbox-waiting__cards">
        {waiting.map((chat) => (
          <button
            key={chat.key}
            type="button"
            className="inbox-waiting__card"
            onClick={() => onOpen(chat.key)}
          >
            <InboxChatFace face={chat.face} size={20} />
            <span className="inbox-waiting__text">
              <span className="inbox-waiting__title">
                {chat.title ?? t("workspace:inboxChat_untitled")}
              </span>
              <span className="inbox-waiting__kind">
                {chat.host ? `${kindLabel[chat.kind]} · ${chat.host}` : kindLabel[chat.kind]}
              </span>
            </span>
            <span className="inbox-waiting__go">{t("workspace:inboxChat_open")}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** The floating composer: a reply goes to the chat chosen with Reply. */
function Composer({
  target,
  onClear,
  onSend,
  frameRef,
}: {
  readonly target: InboxReplyTarget | null;
  readonly onClear: () => void;
  readonly onSend: (text: string) => Promise<boolean>;
  readonly frameRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const title = target ? (target.title ?? t("workspace:inboxChat_untitled")) : null;
  useLayoutEffect(() => {
    if (target) field.current?.focus();
  }, [target]);
  const canSend = target !== null && text.trim().length > 0 && !sending;
  const send = () => {
    if (!canSend) return;
    setSending(true);
    // The container reports a failed send; the text stays for another try.
    void onSend(text.trim()).then((sent) => {
      setSending(false);
      if (sent) setText("");
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    } else if (event.key === "Escape" && target) {
      onClear();
    }
  };
  return (
    <div className="inbox-composer-frame" ref={frameRef}>
      <div
        className={cn(
          "chat-composer-surface inbox-composer border",
          RAISED_SURFACE_BORDER_CLASS_NAME,
          COMPOSER_SURFACE_SHADOW_CLASS_NAME,
        )}
      >
        {title ? (
          <div className="inbox-composer__reply">
            <ReplyIcon aria-hidden />
            <span className="inbox-composer__reply-text">
              {t("workspace:inboxChat_replyingTo")} <strong>{title}</strong>
            </span>
            <IconButton
              icon="close"
              kind="ghost"
              label={t("workspace:inboxChat_cancelReply")}
              onClick={onClear}
            />
          </div>
        ) : null}
        <div className="inbox-composer__row">
          <textarea
            ref={field}
            className="inbox-composer__field"
            rows={1}
            value={text}
            disabled={target === null}
            placeholder={
              title
                ? t("workspace:inboxChat_messagePlaceholder", { title })
                : t("workspace:inboxChat_pickPlaceholder")
            }
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <Button
            type="button"
            variant="prominent"
            size="icon-xs"
            className={COMPOSER_ACTION_CIRCLE_CLASS_NAME}
            disabled={!canSend}
            aria-label={t("chat:composer_sendMessage")}
            onClick={send}
          >
            <ComposerSendArrowIcon aria-hidden className="size-5 shrink-0 translate-y-px" />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function InboxChatView({
  rows,
  running,
  waiting,
  nowMs,
  placeholder,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
  onOpen,
  onOpenPage,
  replyTarget,
  onReply,
  onClearReply,
  onSend,
}: {
  readonly rows: readonly InboxChatRowView[];
  readonly running: readonly InboxRunningView[];
  readonly waiting: readonly InboxWaitingView[];
  readonly nowMs: number;
  /** Drawn instead of the conversation (loading, a failed load, no recaps on this host). */
  readonly placeholder: ReactNode | null;
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  readonly onLoadEarlier: () => void;
  readonly onOpen: (key: string) => void;
  readonly onOpenPage: () => void;
  readonly replyTarget: InboxReplyTarget | null;
  readonly onReply: (key: string) => void;
  readonly onClearReply: () => void;
  readonly onSend: (text: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const { isMobile } = useSidebar();
  const trafficLightGutter = useDesktopTopBarTrafficLightGutterClassName();
  const windowControlsGutter = useDesktopTopBarWindowControlsGutterClassName();
  const pane = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  useBarHeights(pane, top);
  const [edges, setEdges] = useState<TranscriptEdges>({ top: false, bottom: false });
  const [composerHeight, setComposerHeight] = useState(0);
  useLayoutEffect(() => {
    const el = composer.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setComposerHeight(el.offsetHeight));
    observer.observe(el);
    setComposerHeight(el.offsetHeight);
    return () => observer.disconnect();
  }, [placeholder]);

  const empty = rows.length === 0 && running.length === 0;
  return (
    <div className={cn("hb mates-shell inbox-chat", CHAT_CONTENT_CARD_CLASS_NAME)}>
      <section
        ref={pane}
        className="hb-pane hb-pane--fill thread-pane"
        aria-label={t("workspace:inboxChat_listLabel")}
        data-under-top={edges.top || undefined}
        data-under-bottom={edges.bottom || undefined}
      >
        <div className="thread-pane__top" ref={top}>
          <Strip
            className={cn("thread-strip", trafficLightGutter, windowControlsGutter)}
            leading={
              <>
                {isMobile ? (
                  <SidebarTrigger
                    aria-label={t("workspace:sidebar_toggleThreadSidebar")}
                    className="size-11 shrink-0"
                  />
                ) : (
                  <SidebarHeaderNavigationControls collapsedGapClassName="-me-[var(--hb-gap-sm)]" />
                )}
                <span className="thread-pill inbox-chat__pill">
                  <InboxFace />
                  <span className="thread-pill__name">{t("workspace:inboxChat_name")}</span>
                </span>
                <Badge variant="secondary" size="sm">
                  {t("workspace:beta")}
                </Badge>
              </>
            }
            trailing={
              <IconButton
                icon="arrow-right"
                kind="ghost"
                label={t("workspace:inboxChat_openPage")}
                title={t("workspace:inboxChat_openPage")}
                onClick={onOpenPage}
              />
            }
          />
          {placeholder ? null : <WaitingCards waiting={waiting} onOpen={onOpen} />}
        </div>
        <div className="thread-pane__chat">
          {placeholder ?? (
            <Transcript
              opens="inbox"
              watch={[rows, running, composerHeight]}
              bottomInsetPx={composerHeight}
              onEdges={setEdges}
            >
              {empty ? (
                <div className="first-use">
                  <InboxFace large />
                  <h1 className="text-ui-lg font-semibold leading-tight text-foreground">
                    {t("workspace:inboxChat_firstUseTitle")}
                  </h1>
                  <p className="text-ui-sm leading-normal text-muted-foreground">
                    {t("workspace:inboxChat_firstUseDetail")}
                  </p>
                </div>
              ) : null}
              {hasEarlier ? (
                <div className="inbox-chat__earlier">
                  <CapsuleButton
                    kind="normal"
                    small
                    disabled={loadingEarlier}
                    onClick={onLoadEarlier}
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
                    message={row}
                    onOpen={() => onOpen(row.key)}
                    onReply={() => onReply(row.key)}
                  />
                ),
              )}
              {running.map((chat) => (
                <Running key={chat.key} chat={chat} nowMs={nowMs} />
              ))}
            </Transcript>
          )}
        </div>
        {placeholder ? null : (
          <Composer
            target={replyTarget}
            onClear={onClearReply}
            onSend={onSend}
            frameRef={composer}
          />
        )}
      </section>
    </div>
  );
}
