// FILE: MessageList.tsx
// Purpose: The mate thread's rows in its transcript (HoloBot's thread/MessageList.tsx,
//          MessageRow.tsx and Typing.tsx): date separators, the user's bubble on the right in
//          the mate's color (gray in SynMate's own thread) with its images (they open in the
//          chat's image viewer), the mate's gray bubbles on the left (no face or name: it is the
//          mate you are talking to; Copy shows on hover; the pictures a reply links or embeds as
//          small previews under it, MateBubble), Reply and React on every message (React
//          picks one of five quick emoji; the user's emoji sit under the bubble with the mate's,
//          and a tap on one takes it back), the same on a right-click (MessageMenu: the emoji
//          row, Reply, Copy of the selection or the whole message), SynMate cards, task cards,
//          hand-offs as quiet "→ Asked" / "Message from" lines that open the message sent (the brief under a
//          "Message from" line as a bubble, then its Start / Not now), a report as the asked
//          mates' reply bubbles, worker notices as in Synara's own
//          transcript, failed turns with Continue, answered approvals (their card settled on
//          the answer, where it was asked); at the end the pending approval and question
//          cards (ChatView's own pending interactions), then the typing row (three dots and what
//          the mate is doing) while it answers. Only messages: no tool rows, commands or JSON. A
//          settled turn's earlier replies fold into one "N earlier messages" capsule (its last
//          reply stands), and a reply a stop cut off says "Stopped" under it. A "New" divider sits before the first row the
//          mate added since the user last read the chat (placed when the chat opens; it stays
//          put while the chat is marked read and is gone on the next open). The thread's error
//          shows under the top strip (`bannerTarget`). Until the thread's history has loaded, an empty thread
//          shows the loading state, not the first-use intro. ChatView draws this in its
//          transcript's place, under Synara's own composer.
// Layer: SynMate thread UI
// Exports: MessageList

import type { Mate, TurnId } from "@synara/contracts";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import {
  memo,
  useCallback,
  useMemo,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { useAppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";
import { flashMessageRow } from "~/lib/flashMessageRow";
import { ReplyIcon, SmileIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { quoteOf } from "~/lib/replyQuote";
import { getAppTypographyScale } from "~/lib/appTypography";
import { foldEarlierReplies, stoppedReplyKeys, type MateThreadRow } from "~/mates/mateThread.logic";
import { reactToMessage } from "~/mates/matesActions";
import { reactionKey } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import type { ChatAttachment, ChatMessage } from "~/types";

import { MateFace } from "../MateFace";
import { useOpenTask } from "../matesNav";
import { userBubbleTint } from "../kit/mascotTones";
import { bubbleColors } from "./bubbleInk";
import { messageExtras, type ReplyView } from "./messageExtras";
import { newDividerRowKey } from "./newDivider";
import { replyTo } from "./replyStore";
import { MateArtifactCard, MateBubble } from "./MateBubble";
import {
  MessageMenu,
  QUICK_REACTIONS,
  useMessageMenu,
  type MessageMenuHandlers,
  type MessageMenuMessage,
} from "./MessageMenu";
import { ChatText } from "./ChatText";
import { ApprovalCard } from "./ApprovalCard";
import { QuestionCard } from "./PendingCards";
import type { HandoffStart } from "./HandoffLine";
import { MessageFromRow, MatesCard, delegationStartCard, isLineCard } from "./MatesCards";
import { TaskCard } from "./TaskCard";
import { Typing } from "./Typing";
import { Transcript, type TranscriptEdges } from "./Transcript";
import { useMateThread, type MateThread } from "./useMateThread";
import type { ChatTranscriptSlotInput } from "../../chat/chatTranscriptSlot";
import {
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../../chat/ExpandedImagePreview";
import {
  MESSAGE_ACTION_ICON_CLASS_NAME,
  MessageActionButton,
} from "../../chat/MessageActionButton";
import { MessageCopyButton } from "../../chat/MessageCopyButton";
import { ThreadDetailHydrationState } from "../../chat/ThreadDetailHydrationState";
import { ThreadErrorBanner } from "../../chat/ThreadErrorBanner";
import { TranscriptDividerRule } from "../../chat/TranscriptDividerRule";
import { UsageLimitPauseDivider } from "../../chat/UsageLimitPauseDivider";
import { CHAT_BUBBLE_CHROME_CLASS_NAME } from "../../chat/chatTypography";
import { UserMessageCollapsibleText } from "../../chat/UserMessageCollapsibleText";
import { WorkerMonitorNoticePill } from "../../chat/WorkerMonitorNoticePill";
import { DisclosureChevron } from "../../ui/DisclosureChevron";
import { DisclosureRegion } from "../../ui/DisclosureRegion";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";

type ImageAttachment = Extract<ChatAttachment, { type: "image" }>;

function imagesOf(message: ChatMessage): readonly ImageAttachment[] {
  return (message.attachments ?? []).filter(
    (attachment): attachment is ImageAttachment =>
      attachment.type === "image" && Boolean(attachment.previewUrl),
  );
}

/** The user's words: a bubble of the mate's colour with white text, darkened as far as white
 * needs to read on it (bubbleInk.ts), or the app's grey user bubble without a tint (SynMate's
 * chat); images above it, each opening the chat's image viewer. */
function UserBubble({
  message,
  tint,
  reply,
  quoteWho,
  onExpandImage,
}: {
  readonly message: ChatMessage;
  readonly tint: string | null;
  /** The message it replies to, drawn as a quote at its top. */
  readonly reply: ReplyView | null;
  readonly quoteWho: string | null;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const [expanded, setExpanded] = useState(false);
  const images = imagesOf(message);
  const colors = tint ? bubbleColors(tint) : null;
  const style = colors
    ? ({
        ["--bubble-tint" as string]: colors.fill,
        ["--bubble-ink" as string]: colors.ink,
      } as CSSProperties)
    : undefined;
  // thread.css sets the bubble's text at the chat size on the bubbles' compact leading.
  const lineHeightPx = getAppTypographyScale(settings.chatFontSizePx).chatPx * 1.38;
  const words = reply?.body ?? message.text;
  // The chat's own user bubble: a capsule on one line, squircle corners once it wraps, and
  // Show more past twelve lines; only its fill is the mate's color.
  const bubble = words.trim() ? (
    <UserMessageCollapsibleText
      bubble={{
        className: cn(
          "bubble bubble--user",
          tint && "bubble--tinted",
          CHAT_BUBBLE_CHROME_CLASS_NAME,
        ),
        findDocumentId: message.id,
        style,
        header: reply ? <ReplyQuote reply={reply} who={quoteWho} /> : null,
      }}
      text={words}
      expanded={expanded}
      lineHeightPx={lineHeightPx}
      toggleClassName="bubble__more"
      onToggle={() => setExpanded((value) => !value)}
    >
      <ChatText
        text={words}
        tone="user"
        {...(message.mentions ? { mentions: message.mentions } : {})}
      />
    </UserMessageCollapsibleText>
  ) : null;
  if (images.length === 0) return bubble;
  return (
    <div className="user-stack">
      <div className="message-images" data-count={images.length > 1 ? "many" : "one"}>
        {images.map((image) => (
          <button
            key={image.id}
            type="button"
            className="message-image"
            aria-label={t("chat:preview", { value0: image.name })}
            title={image.name}
            onClick={() => {
              const preview = buildExpandedImagePreview(images, image.id);
              if (preview) onExpandImage(preview);
            }}
          >
            <img src={image.previewUrl} alt={image.name} />
          </button>
        ))}
      </div>
      {bubble}
    </div>
  );
}

/** The message a reply answers, at the top of its bubble: who wrote it and its first lines; a
 * click brings it into view (it flashes). */
function ReplyQuote({ reply, who }: { readonly reply: ReplyView; readonly who: string | null }) {
  const { t } = useTranslation();
  const show = () => {
    if (reply.targetId) flashMessageRow(reply.targetId);
  };
  return (
    <button
      type="button"
      className="bubble__quote"
      disabled={!reply.targetId}
      onClick={show}
      aria-label={t("mates:showQuoted")}
    >
      {who ? <span className="bubble__quote-who">{who}</span> : null}
      <span className="bubble__quote-text">{reply.quote}</span>
    </button>
  );
}

/** The composer's next message answers this one (it quotes it); the caret goes there. */
function replyToMessage(thread: MateThread["threadId"], message: MessageMenuMessage) {
  replyTo(thread, {
    messageId: message.messageId,
    who: message.who,
    quote: quoteOf(message.words),
  });
  focusComposer();
}

/** Reply: the composer's next message answers this one (it quotes it). */
function ReplyButton({
  thread,
  messageId,
  who,
  words,
}: {
  readonly thread: MateThread["threadId"];
  readonly messageId: string;
  readonly who: string;
  readonly words: string;
}) {
  const { t } = useTranslation();
  return (
    <MessageActionButton
      label={t("mates:reply")}
      tooltip={t("mates:reply")}
      onClick={() => replyToMessage(thread, { messageId, who, words })}
    >
      <ReplyIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
    </MessageActionButton>
  );
}

const NO_EMOJI: readonly string[] = [];

/** React: a row of quick emoji over the message; one already yours is taken back. */
function ReactButton({
  onToggle,
  yours,
}: {
  readonly onToggle: (emoji: string, on: boolean) => void;
  readonly yours: readonly string[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <MessageActionButton label={t("mates:react")} tooltip={t("mates:react")}>
            <SmileIcon className={MESSAGE_ACTION_ICON_CLASS_NAME} />
          </MessageActionButton>
        }
      />
      <PopoverPopup side="top" tooltipStyle>
        <div role="group" aria-label={t("mates:react")} className="flex items-center gap-0.5">
          {QUICK_REACTIONS.map((emoji) => {
            const on = yours.includes(emoji);
            return (
              <button
                key={emoji}
                type="button"
                aria-pressed={on}
                aria-label={
                  on ? t("mates:takeBackReaction", { emoji }) : t("mates:reactWith", { emoji })
                }
                className={cn(
                  "inline-flex size-8 items-center justify-center rounded-md text-ui-lg leading-none outline-ring transition-colors hover:bg-accent focus-visible:outline-2",
                  on && "bg-accent",
                )}
                onClick={() => {
                  setOpen(false);
                  onToggle(emoji, !on);
                }}
              >
                {emoji}
              </button>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** A card on the mate's side of the thread: a proposal, an approval, a question. */
function MateCardRow({
  children,
  close,
}: {
  readonly children: ReactNode;
  readonly close?: boolean;
}) {
  return (
    <div className={close ? "row row--group row--mate row--close" : "row row--group row--mate"}>
      <div className="mate mate--card">{children}</div>
    </div>
  );
}

/** Puts the caret in the chat's composer (after Reply). */
function focusComposer() {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>("[data-chat-composer-surface] [contenteditable]")?.focus();
  });
}

/** Emoji on a message, under its bubble on its own side: the mate's, then the user's own (a
 * tap takes one back); each badge is filled like that bubble. */
function Reactions({
  emoji,
  yours,
  mine,
  fill,
  onTakeBack,
}: {
  /** The mate's. */
  readonly emoji: readonly string[];
  readonly yours: readonly string[];
  readonly mine: boolean;
  /** The user's bubble in the mate's colour: the badges take it too. */
  readonly fill?: string | null;
  readonly onTakeBack: ((emoji: string) => void) | null;
}) {
  const { t } = useTranslation();
  const theirs = emoji.filter((one) => !yours.includes(one));
  if (theirs.length === 0 && yours.length === 0) return null;
  return (
    <div
      className={mine ? "reactions reactions--user" : "reactions"}
      style={fill ? ({ ["--reaction-fill" as string]: fill } as CSSProperties) : undefined}
    >
      {theirs.map((one, index) => (
        <span key={`${one}:${index}`} className="reaction">
          {one}
        </span>
      ))}
      {yours.map((one) =>
        onTakeBack ? (
          <button
            key={`yours:${one}`}
            type="button"
            className="reaction reaction--yours"
            aria-label={t("mates:takeBackReaction", { emoji: one })}
            title={t("mates:takeBackReaction", { emoji: one })}
            onClick={() => onTakeBack(one)}
          >
            {one}
          </button>
        ) : (
          <span key={`yours:${one}`} className="reaction reaction--yours">
            {one}
          </span>
        ),
      )}
    </div>
  );
}

/** What a failed turn's row can do: Continue the latest one, change the model first. */
interface Recovery {
  readonly recoverableTurnId: TurnId | null;
  readonly disabled: boolean;
  readonly onContinue: (turnId: TurnId) => Promise<boolean>;
  readonly onChangeModel: () => void;
}

const Row = memo(function Row({
  row,
  mate,
  thread,
  tint,
  start,
  recovery,
  reply,
  mateReactions,
  yourReactions,
  onReact,
  onExpandImage,
  stopped,
  close,
  menu,
}: {
  readonly row: MateThreadRow;
  readonly mate: Mate;
  readonly thread: MateThread["threadId"];
  readonly tint: string | null;
  readonly start: HandoffStart | null;
  readonly recovery: Recovery;
  /** A user message that replies (the quote at its top). */
  readonly reply: ReplyView | null;
  /** The mate's emoji on a user message. */
  readonly mateReactions: readonly string[] | null;
  /** The user's own emoji on this message. */
  readonly yourReactions: readonly string[];
  /** Toggles the user's emoji on a message; null where the host keeps no reactions. */
  readonly onReact: ((messageId: string, emoji: string, on: boolean) => void) | null;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  /** A reply a stop cut off: a quiet "Stopped" under it. */
  readonly stopped: boolean;
  /** Right under an "earlier messages" capsule or a hand-off: sits close to it. */
  readonly close: boolean;
  /** Opens the thread's right-click menu on a message. */
  readonly menu: MessageMenuHandlers;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const openTask = useOpenTask();
  switch (row.kind) {
    case "separator":
      return (
        // When the next run was written, centered over it ("Today 1:39 PM").
        <div className="separator separator--time" role="separator">
          <span className="separator__label">
            {formatDayAwareTimestamp(row.at, settings.timestampFormat, undefined, undefined, {
              today: (time) => t("mates:separatorToday", { time }),
              yesterday: (time) => t("mates:separatorYesterday", { time }),
            })}
          </span>
        </div>
      );
    case "system": {
      const notice = row.entry.synaraWorkerNotice;
      if (!notice) return null;
      // As in Synara's own coordinator transcript: each worker linked (it opens in the task
      // pane here), its outcome, and Retry / Stop / Open when it needs you.
      return (
        <div className="row row--group row--mate">
          <div className="bubble bubble--mate worker-note">
            <WorkerMonitorNoticePill entry={row.entry} notice={notice} onOpenThread={openTask} />
          </div>
        </div>
      );
    }
    case "failure": {
      const failure = row.entry.turnFailure;
      if (!failure) return null;
      const turnId = row.entry.turnId ?? null;
      const recoverable = turnId !== null && turnId === recovery.recoverableTurnId;
      return (
        <div className="row row--group failure-row">
          {failure.usageLimit ? (
            <UsageLimitPauseDivider
              provider={failure.provider}
              createdAt={row.entry.createdAt}
              cause={failure.cause}
              timestampFormat={settings.timestampFormat}
              onContinue={recoverable ? () => void recovery.onContinue(turnId) : undefined}
              continueDisabled={recovery.disabled}
            />
          ) : (
            <ThreadErrorBanner
              title={t("chat:taskInterrupted")}
              error={failure.message}
              {...(recoverable
                ? {
                    onContinue: () => void recovery.onContinue(turnId),
                    onChangeModel: recovery.onChangeModel,
                  }
                : {})}
              recoveryDisabled={recovery.disabled}
            />
          )}
        </div>
      );
    }
    case "from":
      return (
        <MessageFromRow
          delegationId={row.delegationId}
          brief={row.brief}
          createdAt={row.at}
          start={start}
          threadId={thread}
        />
      );
    case "earlier":
      // Drawn by MessageList (EarlierReplies), around rows of its own.
      return null;
    case "approval":
      // An approval the user answered: its card settled on the answer.
      return (
        <MateCardRow close={close}>
          <ApprovalCard
            approval={row.answered.approval}
            place="chat"
            asker={mate.name}
            answer={row.answered.decision}
          />
        </MateCardRow>
      );
    case "card":
      // A quiet line (a control line, a hand-off) centers itself across the column.
      return isLineCard(row.notice) ? (
        <MatesCard entryId={row.entryId} notice={row.notice} threadId={thread} />
      ) : (
        <MateCardRow>
          <MatesCard entryId={row.entryId} notice={row.notice} threadId={thread} />
        </MateCardRow>
      );
    case "artifact":
      return (
        <MateCardRow>
          <MateArtifactCard threadId={thread} visual={row.visual} />
        </MateCardRow>
      );
    case "task":
      return (
        <div className="row row--group row--mate">
          <TaskCard task={row.task} mate={mate} />
        </div>
      );
    case "message": {
      const spacing = row.groupStart
        ? close
          ? "row row--group row--close"
          : "row row--group"
        : "row";
      // Bubbles of one run join: the corners facing a neighbour of the run turn tight.
      const joined = {
        "data-joined-above": row.groupStart ? undefined : "",
        "data-joined-below": row.joinedBelow ? "" : undefined,
      };
      const messageId = row.message.id;
      const react = onReact ? (emoji: string, on: boolean) => onReact(messageId, emoji, on) : null;
      const takeBack = react ? (emoji: string) => react(emoji, false) : null;
      if (row.message.role === "user") {
        const words = reply?.body ?? row.message.text;
        const quoteWho =
          reply?.fromUser === true ? t("mates:you") : reply?.fromUser === false ? mate.name : null;
        const who = t("mates:yourself");
        return (
          <div className={`${spacing} row--user`} data-message={row.message.id} {...joined}>
            <div className="user-turn">
              <div
                className="mate mate--reply mate--mine"
                {...(words.trim() || react
                  ? {
                      onMouseDown: menu.onMouseDown,
                      onContextMenu: (event: MouseEvent<HTMLElement>) =>
                        menu.open(event, { messageId, who, words }),
                    }
                  : {})}
              >
                {words.trim() || react ? (
                  <div className="mate__actions">
                    {react ? <ReactButton onToggle={react} yours={yourReactions} /> : null}
                    {words.trim() ? (
                      <ReplyButton
                        thread={thread}
                        messageId={row.message.id}
                        who={who}
                        words={words}
                      />
                    ) : null}
                  </div>
                ) : null}
                <UserBubble
                  message={row.message}
                  tint={tint}
                  reply={reply}
                  quoteWho={quoteWho}
                  onExpandImage={onExpandImage}
                />
              </div>
              <Reactions
                emoji={mateReactions ?? NO_EMOJI}
                yours={yourReactions}
                mine
                fill={tint ? bubbleColors(tint).fill : null}
                onTakeBack={takeBack}
              />
            </div>
          </div>
        );
      }
      const settled = !row.message.streaming && row.message.text.trim().length > 0;
      return (
        <div className={`${spacing} row--mate`} data-message={row.message.id} {...joined}>
          <div className="mate-turn">
            <div
              className="mate mate--reply"
              {...(settled
                ? {
                    onMouseDown: menu.onMouseDown,
                    onContextMenu: (event: MouseEvent<HTMLElement>) =>
                      menu.open(event, { messageId, who: mate.name, words: row.message.text }),
                  }
                : {})}
            >
              <MateBubble
                text={row.message.text}
                artifacts={row.artifacts}
                threadId={thread}
                streaming={row.message.streaming}
                attachments={row.message.attachments}
                onExpandImage={onExpandImage}
              />
              {settled ? (
                <div className="mate__actions">
                  <ReplyButton
                    thread={thread}
                    messageId={row.message.id}
                    who={mate.name}
                    words={row.message.text}
                  />
                  {react ? <ReactButton onToggle={react} yours={yourReactions} /> : null}
                  <MessageCopyButton text={row.message.text} />
                </div>
              ) : null}
            </div>
            {stopped ? (
              <p className="mate-turn__stopped text-ui-xs text-muted-foreground">
                <span className="mate-turn__stopped-mark" aria-hidden />
                {t("mates:replyStopped")}
              </p>
            ) : null}
            <Reactions emoji={NO_EMOJI} yours={yourReactions} mine={false} onTakeBack={takeBack} />
          </div>
        </div>
      );
    }
  }
});

/** Keep consecutive requests together as a pending approval settles into the transcript. */
function approvalSitsClose(above: MateThreadRow | null): boolean {
  return above?.kind === "approval" || above?.kind === "earlier";
}
function sitsClose(above: MateThreadRow | null, row: MateThreadRow): boolean {
  if (row.kind === "approval") return approvalSitsClose(above);
  if (row.kind !== "message" || row.message.role === "user" || above === null) return false;
  return approvalSitsClose(above) || above.kind === "from";
}

/** The replies a settled turn said before its last one: one quiet capsule on the mate's side,
 * "N earlier messages", that opens them in place with the shared disclosure motion. */
function EarlierReplies({
  count,
  open,
  onToggle,
  children,
}: {
  readonly count: number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="earlier">
      <div className="row row--group row--mate">
        <button
          type="button"
          className="earlier__toggle text-ui-xs font-medium text-muted-foreground"
          aria-expanded={open}
          onClick={onToggle}
        >
          {t("mates:earlierMessages", { count })}
          <DisclosureChevron open={open} />
        </button>
      </div>
      <DisclosureRegion open={open}>{children}</DisclosureRegion>
    </div>
  );
}

function FirstUse({ mate }: { readonly mate: Mate }) {
  const { t } = useTranslation();
  return (
    <div className="first-use">
      <MateFace mate={mate} size={72} mood="idle" />
      <h1 className="text-ui-lg font-semibold leading-tight text-foreground">{mate.name}</h1>
      <p className="text-ui-sm leading-normal text-muted-foreground">
        {mate.kind === "main" ? t("mates:firstUseMain") : mate.role || t("mates:firstUseMate")}
      </p>
    </div>
  );
}

/**
 * Each hand-off's Start card, answered under the hand-off's "Message from" line (so the hand-off
 * shows once) and hidden as its own card.
 */
function threadShape(rows: readonly MateThreadRow[], threadId: MateThread["threadId"]) {
  const fromIds = new Set<string>();
  for (const row of rows) {
    if (row.kind === "from") fromIds.add(row.delegationId);
  }
  const starts = new Map<string, HandoffStart>();
  const mergedCardKeys = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "card") continue;
    const card = delegationStartCard(row.notice);
    if (!card?.delegationId || !fromIds.has(card.delegationId)) continue;
    starts.set(card.delegationId, { card, threadId, resolution: row.notice.resolution });
    mergedCardKeys.add(row.key);
  }
  return { starts, mergedCardKeys };
}

/** The user's newest message (not a mate's delegation): a new one is a send. */
function newestUserMessageId(rows: readonly MateThreadRow[]): string | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "message" && row.message.role === "user") return row.message.id;
  }
  return null;
}

/** The rows already there once the thread has loaded: only rows that arrive later animate in, so
 * opening a chat never replays its history. */
function useArrivedRows(threadId: string, rows: readonly MateThreadRow[], hydrated: boolean) {
  const [seen, setSeen] = useState<{
    readonly threadId: string;
    readonly keys: ReadonlySet<string>;
  } | null>(null);
  if (hydrated && seen?.threadId !== threadId) {
    setSeen({ threadId, keys: new Set(rows.map((row) => row.key)) });
  }
  return (key: string) => seen !== null && seen.threadId === threadId && !seen.keys.has(key);
}

/** "New" before the first row the mate added since the user last read the chat: the day
 * separator's hairlines in the unread dot's blue. */
function NewDivider() {
  const { t } = useTranslation();
  return (
    <div
      className="separator separator--new"
      role="separator"
      aria-label={t("mates:newDividerLabel")}
    >
      <TranscriptDividerRule className={NEW_RULE_CLASS_NAME} />
      <span className="separator__label">{t("mates:newDivider")}</span>
      <TranscriptDividerRule className={NEW_RULE_CLASS_NAME} />
    </div>
  );
}

const NEW_RULE_CLASS_NAME =
  "bg-[color:color-mix(in_srgb,var(--color-text-accent)_45%,transparent)]";

/**
 * The row the "New" divider goes before, placed once per opening from the read mark the chat
 * opened with (`readAtOnOpen`, ThreadPane's), as soon as the thread's rows have loaded: it
 * neither moves nor vanishes while the chat is marked read, and replies that arrive while it is
 * open get none. The next opening places it afresh.
 */
function useNewDividerKey(input: {
  readonly threadId: string;
  readonly readAtOnOpen: string | null;
  readonly rows: readonly MateThreadRow[];
  readonly entryAt: ReadonlyMap<string, string>;
  readonly hydrated: boolean;
  readonly hidden: (key: string) => boolean;
}): string | null {
  const { threadId, readAtOnOpen, rows, entryAt, hydrated, hidden } = input;
  const [placed, setPlaced] = useState<{
    readonly threadId: string;
    readonly key: string | null;
  } | null>(null);
  if (hydrated && placed?.threadId !== threadId) {
    setPlaced({ threadId, key: newDividerRowKey(rows, readAtOnOpen, entryAt, hidden) });
  }
  return placed?.threadId === threadId ? placed.key : null;
}

/** Drawn by ChatView in its transcript's place: the composer above them is Synara's own. */
export function MessageList({
  mate,
  slot,
  readAtOnOpen,
  bannerTarget,
  onEdges,
}: {
  readonly mate: Mate;
  /** The mate's read mark when its chat opened (before opening marked it read). */
  readonly readAtOnOpen: string | null;
  readonly slot: ChatTranscriptSlotInput;
  /** Where the thread's error banner goes (under the pane's top strip). */
  readonly bannerTarget: HTMLElement | null;
  readonly onEdges: (edges: TranscriptEdges) => void;
}) {
  const {
    rows,
    entryAt,
    answering,
    step,
    activity,
    continuing,
    runningTurnId,
    stoppedTurnIds,
    threadId,
  } = useMateThread(mate, slot.hasPendingTurn);
  // The user's bubbles take the mate's colour; SynMate's chat keeps the app's grey bubble.
  const tint = userBubbleTint(mate);
  const approval = slot.pendingApprovals[0] ?? null;
  const asking = slot.pendingUserInput.input !== null;
  const { starts, mergedCardKeys } = useMemo(() => threadShape(rows, threadId), [rows, threadId]);
  const extras = useMemo(() => messageExtras(rows), [rows]);
  // HoloBot's message logic: a settled turn's earlier replies fold; only its last one stands.
  const shownRows = useMemo(
    () =>
      foldEarlierReplies(rows, {
        runningTurnId,
        skip: (key) => extras.reactionRowKeys.has(key),
      }),
    [extras, rows, runningTurnId],
  );
  const stoppedKeys = useMemo(() => stoppedReplyKeys(rows, stoppedTurnIds), [rows, stoppedTurnIds]);
  const [openEarlier, setOpenEarlier] = useState<ReadonlySet<string>>(() => new Set());
  const toggleEarlier = useCallback((key: string) => {
    setOpenEarlier((open) => {
      const next = new Set(open);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  const reactions = useMatesStore((store) => store.data.reactions);
  const canReact = useMatesStore((store) => store.data.messageState);
  const onReact = useCallback(
    (messageId: string, emoji: string, on: boolean) => {
      void reactToMessage({ threadId, messageId, emoji, on });
    },
    [threadId],
  );
  const messageMenu = useMessageMenu();
  const { recoverableTurnId, turnRecoveryDisabled, onContinueFailedTurn, onChangeRecoveryModel } =
    slot;
  const recovery = useMemo<Recovery>(
    () => ({
      recoverableTurnId,
      disabled: turnRecoveryDisabled,
      onContinue: onContinueFailedTurn,
      onChangeModel: onChangeRecoveryModel,
    }),
    [recoverableTurnId, turnRecoveryDisabled, onContinueFailedTurn, onChangeRecoveryModel],
  );
  const hydrated = slot.threadDetailHydration === "ready";
  const arrived = useArrivedRows(threadId, shownRows, hydrated);
  const hidden = (key: string) => mergedCardKeys.has(key) || extras.reactionRowKeys.has(key);
  const newKey = useNewDividerKey({
    threadId,
    readAtOnOpen,
    rows: shownRows,
    entryAt,
    hydrated,
    hidden,
  });
  // A failed turn already drawn in the rows carries the error: no second banner for it.
  const errorInRows =
    slot.threadError !== null &&
    rows.some((row) => row.kind === "failure" && row.entry.turnFailure?.cause === slot.threadError);
  const banner =
    slot.threadError && !errorInRows && bannerTarget
      ? createPortal(
          <div className="thread-banner">
            <ThreadErrorBanner
              error={slot.threadError}
              copyable={false}
              unblocking={slot.unblockingThread}
              onDismiss={slot.onDismissThreadError}
              onUnblock={slot.onUnblockThread}
            />
          </div>,
          bannerTarget,
        )
      : null;
  // The row drawn above the current one (hidden rows skipped), for `close`.
  let previousShown: MateThreadRow | null = null;
  return (
    <>
      {banner}
      <Transcript
        opens={threadId}
        watch={[shownRows, answering, step, approval, asking, hydrated, openEarlier]}
        followKey={newestUserMessageId(rows)}
        bottomInsetPx={slot.contentInsetBottomPx}
        onEdges={onEdges}
      >
        {rows.length === 0 && !answering ? (
          hydrated ? (
            <FirstUse mate={mate} />
          ) : (
            <div className="first-use">
              <ThreadDetailHydrationState
                state={slot.threadDetailHydration === "failed" ? "failed" : "loading"}
                onRetry={slot.onRetryThreadDetailSync}
              />
            </div>
          )
        ) : null}
        {shownRows.flatMap((row) => {
          if (hidden(row.key)) return [];
          const above = previousShown;
          previousShown = row;
          const draw = (one: MateThreadRow) => {
            const messageId = one.kind === "message" ? one.message.id : null;
            return (
              <Row
                key={one.key}
                row={one}
                mate={mate}
                thread={threadId}
                tint={tint}
                start={one.kind === "from" ? (starts.get(one.delegationId) ?? null) : null}
                recovery={recovery}
                reply={messageId ? (extras.replies.get(messageId) ?? null) : null}
                mateReactions={messageId ? (extras.mateReactions.get(messageId) ?? null) : null}
                yourReactions={
                  messageId ? (reactions[reactionKey(threadId, messageId)] ?? NO_EMOJI) : NO_EMOJI
                }
                onReact={canReact ? onReact : null}
                onExpandImage={slot.onExpandImage}
                stopped={stoppedKeys.has(one.key)}
                close={one === row && sitsClose(above, one)}
                menu={messageMenu.handlers}
              />
            );
          };
          const drawn =
            row.kind === "earlier" ? (
              <EarlierReplies
                key={row.key}
                count={row.rows.length}
                open={openEarlier.has(row.key)}
                onToggle={() => toggleEarlier(row.key)}
              >
                {row.rows.map(draw)}
              </EarlierReplies>
            ) : (
              draw(row)
            );
          const side = row.kind === "message" && row.message.role === "user" ? "user" : "mate";
          const shown = arrived(row.key) ? (
            <div key={row.key} className={`arrive arrive--${side}`}>
              {drawn}
            </div>
          ) : (
            drawn
          );
          return row.key === newKey ? [<NewDivider key="new-divider" />, shown] : [shown];
        })}
        {approval ? (
          <MateCardRow close={approvalSitsClose(previousShown)}>
            <ApprovalCard
              key={approval.requestId}
              approval={approval}
              place="chat"
              asker={mate.name}
              pendingCount={slot.pendingApprovals.length}
              responding={slot.respondingRequestKeys.includes(
                pendingRequestInstanceKey(approval.requestId, approval.lifecycleGeneration),
              )}
              onRespond={slot.onRespondToApproval}
              threadId={threadId}
            />
          </MateCardRow>
        ) : null}
        {asking ? (
          <MateCardRow>
            <QuestionCard pending={slot.pendingUserInput} />
          </MateCardRow>
        ) : null}
        {answering && approval === null && !asking ? (
          <Typing
            key={threadId}
            mate={mate}
            step={step}
            activity={activity}
            continuing={continuing}
          />
        ) : null}
      </Transcript>
      {messageMenu.target ? (
        <MessageMenu
          target={messageMenu.target}
          yours={reactions[reactionKey(threadId, messageMenu.target.messageId)] ?? NO_EMOJI}
          onReact={canReact ? onReact : null}
          onReply={(message) => replyToMessage(threadId, message)}
          onClose={messageMenu.close}
        />
      ) : null}
    </>
  );
}
