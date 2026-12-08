// FILE: ThreadPane.tsx
// Purpose: A bot's thread on the SynBot page (HoloBot's thread/TopBar.tsx and ThreadPane.tsx):
//          the rows scroll under a floating top strip (on the left the name pill with the bot's
//          face and name, which opens and closes the bot's info panel docked on the right,
//          BotInfoPanel; on the right only the chat's model
//          and access controls, which ChatView draws there instead of under the composer; the
//          bot's default engine, projects and start mode live in its sheet) and Synara's own
//          composer floats over their end: the pane is Synara's ChatView for the bot's thread, with
//          HoloBot's rows (MessageList) in its transcript's place. The strip publishes its
//          height (--thread-top) and the composer's comes from ChatView, so the list keeps its
//          first and last rows clear of them and fades only where it runs under them; the
//          thread's error banner (Synara's own, drawn by the rows) sits under the strip.
//          Diffs and browser links open in the thread's own view, thread links in the SynBot
//          page. While open it keeps the bot's read mark current (useMarkBotReadWhileOpen),
//          having kept the mark it opened with for the rows' "New" divider.
// Layer: SynBot thread UI
// Exports: ThreadPane

import type { Bot, ThreadId } from "@synara/contracts";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import { useTranslation } from "~/i18n";
import { useSynbotStore } from "~/synbot/synbotStore";

import {
  DeferredChatView,
  EMBEDDED_CHAT_PANEL_STATE,
  noopChatSurfaceAction,
} from "../../chat/ChatThreadSurfacePrimitives";
import type { ChatTranscriptSlotInput } from "../../chat/chatTranscriptSlot";
import { SidebarTrigger } from "../../ui/sidebar";
import { BotFace, botMood } from "../BotFace";
import { BotInfoPanel } from "../info/BotInfoPanel";
import { Strip } from "../kit/controls";
import { botAccent } from "../kit/mascotTones";
import { useMarkBotReadWhileOpen } from "../useBotUnread";
import { useEmbeddedChatPanels, useOpenThreadLink } from "./chatLinks";
import { MessageList } from "./MessageList";
import { replyTo, useBotReplies } from "./replyStore";
import type { TranscriptEdges } from "./Transcript";
import { useBotAnswering } from "./useBotThread";
import "./thread.css";

/** The top strip's height, published on the pane: the list keeps its first row clear of it. */
function useBarHeights(pane: RefObject<HTMLElement | null>, top: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const [el, topEl] = [pane.current, top.current];
    if (!el || !topEl) return;
    const publish = () => el.style.setProperty("--thread-top", `${topEl.offsetHeight}px`);
    const observer = new ResizeObserver(publish);
    observer.observe(topEl);
    publish();
    return () => observer.disconnect();
  }, [pane, top]);
}

function TopBar({
  bot,
  answering,
  infoOpen,
  onToggleInfo,
  controlsRef,
}: {
  readonly bot: Bot;
  readonly answering: boolean;
  readonly infoOpen: boolean;
  readonly onToggleInfo: () => void;
  /** Where ChatView draws the chat's controls. */
  readonly controlsRef: (element: HTMLDivElement | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <Strip
      className="thread-strip"
      leading={
        <>
          <SidebarTrigger
            aria-label={t("workspace:sidebar_toggleThreadSidebar")}
            className="size-11 shrink-0 md:hidden"
          />
          <button
            type="button"
            className="thread-pill"
            title={t("synbot:aboutBot", { name: bot.name })}
            aria-expanded={infoOpen}
            onClick={onToggleInfo}
          >
            <BotFace bot={bot} size="pill" mood={answering ? "working" : botMood(bot.status)} />
            <span className="thread-pill__name">{bot.name}</span>
          </button>
        </>
      }
      trailing={<div className="thread-controls" ref={controlsRef} />}
    />
  );
}

/**
 * The bot's read mark as the chat opened, taken before opening marks it read (the pane is keyed
 * by bot): where the thread's "New" divider goes. A host that keeps no read marks has none; one
 * whose snapshot arrives after the chat opened fills it in (should that come after opening's
 * own mark, nothing reads as new, which is right for a bot never read before).
 */
function useReadAtOnOpen(bot: Bot): string | null {
  const messageState = useSynbotStore((store) => store.data.messageState);
  const readAt = messageState ? (bot.readAt ?? null) : null;
  const [opened, setOpened] = useState(readAt);
  if (opened === null && readAt !== null) setOpened(readAt);
  return opened ?? readAt;
}

export function ThreadPane({
  bot,
  openWorkerThreadId,
}: {
  readonly bot: Bot;
  readonly openWorkerThreadId: ThreadId | null;
}) {
  const { t } = useTranslation();
  const pane = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  useBarHeights(pane, top);
  const [edges, setEdges] = useState<TranscriptEdges>({ top: false, bottom: false });
  const answering = useBotAnswering(bot.threadId);
  const [infoOpen, setInfoOpen] = useState(false);
  const readAtOnOpen = useReadAtOnOpen(bot);
  useMarkBotReadWhileOpen(bot);
  const [controls, setControls] = useState<HTMLDivElement | null>(null);
  const [bannerTarget, setBannerTarget] = useState<HTMLDivElement | null>(null);
  const { openTurnDiff, openBrowserUrl } = useEmbeddedChatPanels(bot.threadId);
  const openThreadLink = useOpenThreadLink();
  const reply = useBotReplies((state) => state.byThread[bot.threadId] ?? null);
  const accent = botAccent(bot);
  const composerReply = useMemo(
    () =>
      reply
        ? {
            who: reply.who,
            quote: reply.quote,
            tint: accent,
            onClear: () => replyTo(bot.threadId, null),
          }
        : null,
    [reply, accent, bot.threadId],
  );
  // ChatView draws the composer (Synara's own) and hands its transcript's place to the rows.
  const renderTranscript = useCallback(
    (slot: ChatTranscriptSlotInput) => (
      <MessageList
        bot={bot}
        readAtOnOpen={readAtOnOpen}
        slot={slot}
        bannerTarget={bannerTarget}
        onEdges={setEdges}
      />
    ),
    [bannerTarget, bot, readAtOnOpen],
  );
  return (
    <>
      <section
        ref={pane}
        className="hb-pane hb-pane--fill thread-pane"
        data-under-top={edges.top || undefined}
        data-under-bottom={edges.bottom || undefined}
      >
        <div className="thread-pane__top" ref={top}>
          <TopBar
            bot={bot}
            answering={answering}
            infoOpen={infoOpen}
            onToggleInfo={() => setInfoOpen((open) => !open)}
            controlsRef={setControls}
          />
          <div className="thread-pane__banner" ref={setBannerTarget} />
        </div>
        <div className="thread-pane__chat">
          <DeferredChatView
            key={bot.threadId}
            threadId={bot.threadId}
            hideHeader
            paneScopeId={`synbot:${bot.id}`}
            deferMount={false}
            surfaceMode="single"
            isFocusedPane
            panelState={EMBEDDED_CHAT_PANEL_STATE}
            onToggleDiff={noopChatSurfaceAction}
            onToggleBrowser={noopChatSurfaceAction}
            onOpenBrowserUrl={openBrowserUrl}
            onOpenTurnDiff={openTurnDiff}
            onOpenLinkedThread={openThreadLink}
            openHubWorkerThreadId={openWorkerThreadId}
            renderTranscript={renderTranscript}
            composerPlaceholder={t("synbot:placeholder", { name: bot.name })}
            composerStatusTarget={controls}
            composerReply={composerReply}
          />
        </div>
      </section>
      <BotInfoPanel bot={bot} open={infoOpen} onClose={() => setInfoOpen(false)} />
    </>
  );
}
