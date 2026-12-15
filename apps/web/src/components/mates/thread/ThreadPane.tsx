// FILE: ThreadPane.tsx
// Purpose: A mate's thread on the Mates page (HoloBot's thread/TopBar.tsx and ThreadPane.tsx):
//          the rows scroll under a floating top strip (on the left, in a narrow window, "‹" back
//          to the mate list, then the name pill with the mate's
//          face and name, which opens and closes the mate's info panel docked on the right,
//          MateInfoPanel; on the right only the chat's model
//          and access controls, which ChatView draws there instead of under the composer; the
//          mate's default engine, projects and start mode live in its sheet) and Synara's own
//          composer floats over their end: the pane is Synara's ChatView for the mate's thread, with
//          HoloBot's rows (MessageList) in its transcript's place and the mate's approval tray
//          (ApprovalTray) over the composer for its waiting task threads. The strip publishes its
//          height (--thread-top) and the composer's comes from ChatView, so the list keeps its
//          first and last rows clear of them and fades only where it runs under them; the
//          thread's error banner (Synara's own, drawn by the rows) sits under the strip.
//          Diffs and browser links open in the thread's own view, thread links in the SynMate
//          page. While open it keeps the mate's read mark current (useMarkMateReadWhileOpen),
//          having kept the mark it opened with for the rows' "New" divider. Until the mate's
//          thread reaches the app's threads (a new mate, SynMate on first launch) the chat shows
//          the loading state under the strip.
// Layer: SynMate thread UI
// Exports: ThreadPane, ThreadStrip, useBarHeights (the Inbox chat shares it)

import type { Mate, ThreadId } from "@synara/contracts";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { SidebarHeaderNavigationControls } from "../../SidebarHeaderNavigationControls";
import {
  useDesktopTopBarTrafficLightGutterClassName,
  useDesktopTopBarWindowControlsGutterClassName,
} from "~/hooks/useDesktopTopBarGutter";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";
import { useStore } from "~/store";
import { useMatesStore } from "~/mates/matesStore";

import {
  DeferredChatView,
  EMBEDDED_CHAT_PANEL_STATE,
  noopChatSurfaceAction,
} from "../../chat/ChatThreadSurfacePrimitives";
import type { ChatTranscriptSlotInput } from "../../chat/chatTranscriptSlot";
import type { HubPendingApprovalsProps } from "../../chat/group/HubPendingApprovals";
import { ThreadDetailHydrationState } from "../../chat/ThreadDetailHydrationState";
import { ChevronLeftIcon } from "~/lib/icons";

import { Button } from "../../ui/button";
import { useOptionalSidebar } from "../../ui/sidebar";
import { MateFace, mateMood } from "../MateFace";
import { MateInfoPanel } from "../info/MateInfoPanel";
import { Strip } from "../kit/controls";
import { mateAccent } from "../kit/mascotTones";
import { useMarkMateReadWhileOpen } from "../useMateUnread";
import { ApprovalTray } from "./ApprovalTray";
import { useEmbeddedChatPanels, useOpenThreadLink } from "./chatLinks";
import { MessageList } from "./MessageList";
import { replyTo, useMateReplies } from "./replyStore";
import type { TranscriptEdges } from "./Transcript";
import { useMateAnswering } from "./useMateThread";
import "./thread.css";
import { PopOutPageButton } from "~/surfaces/PopOutPageButton";

/** The top strip's height, published on the pane: the list keeps its first row clear of it. */
export function useBarHeights(
  pane: RefObject<HTMLElement | null>,
  top: RefObject<HTMLElement | null>,
) {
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

/** Inbox and Mates share the main header. The task pane beside them owns no navigation. */
export function ThreadStrip({
  mobileNavigation,
  leading,
  trailing,
}: {
  readonly mobileNavigation: ReactNode;
  readonly leading: ReactNode;
  readonly trailing: ReactNode;
}) {
  const sidebar = useOptionalSidebar();
  const trafficLights = useDesktopTopBarTrafficLightGutterClassName();
  const windowControls = useDesktopTopBarWindowControlsGutterClassName();
  return (
    <Strip
      className={cn("thread-strip", trafficLights, windowControls)}
      leading={
        <>
          {sidebar && !sidebar.isMobile ? (
            <SidebarHeaderNavigationControls collapsedGapClassName="-me-[var(--hb-gap-sm)]" />
          ) : (
            mobileNavigation
          )}
          {leading}
        </>
      }
      trailing={trailing}
    />
  );
}

/** In a narrow window, where the mate list is hidden: "‹" opens it again (HoloBot's back). */
function BackToMates() {
  const { t } = useTranslation();
  const sidebar = useOptionalSidebar();
  if (!sidebar) return null;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className="size-11 shrink-0 md:hidden"
      aria-label={t("mates:backToMates")}
      title={t("mates:backToMates")}
      onClick={sidebar.toggleSidebar}
    >
      <ChevronLeftIcon aria-hidden className="size-5" />
    </Button>
  );
}

function TopBar({
  mate,
  answering,
  infoOpen,
  onToggleInfo,
  controlsRef,
}: {
  readonly mate: Mate;
  readonly answering: boolean;
  readonly infoOpen: boolean;
  readonly onToggleInfo: () => void;
  /** Where ChatView draws the chat's controls. */
  readonly controlsRef: (element: HTMLDivElement | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <ThreadStrip
      mobileNavigation={<BackToMates />}
      leading={
        <button
          type="button"
          className="thread-pill"
          title={t("mates:aboutMate", { name: mate.name })}
          aria-expanded={infoOpen}
          onClick={onToggleInfo}
        >
          <MateFace mate={mate} size="pill" mood={answering ? "working" : mateMood(mate.status)} />
          <span className="thread-pill__name">{mate.name}</span>
        </button>
      }
      trailing={
        <>
          <div className="thread-controls" ref={controlsRef} />
          <PopOutPageButton />
        </>
      }
    />
  );
}

/**
 * The mate's read mark as the chat opened, taken before opening marks it read (the pane is keyed
 * by mate): where the thread's "New" divider goes. A host that keeps no read marks has none; one
 * whose snapshot arrives after the chat opened fills it in (should that come after opening's
 * own mark, nothing reads as new, which is right for a mate never read before).
 */
function useReadAtOnOpen(mate: Mate): string | null {
  const messageState = useMatesStore((store) => store.data.messageState);
  const readAt = messageState ? (mate.readAt ?? null) : null;
  const [opened, setOpened] = useState(readAt);
  if (opened === null && readAt !== null) setOpened(readAt);
  return opened ?? readAt;
}

export function ThreadPane({
  mate,
  openWorkerThreadId,
}: {
  readonly mate: Mate;
  readonly openWorkerThreadId: ThreadId | null;
}) {
  const { t } = useTranslation();
  const pane = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  useBarHeights(pane, top);
  const [edges, setEdges] = useState<TranscriptEdges>({ top: false, bottom: false });
  const answering = useMateAnswering(mate.threadId);
  const [infoOpen, setInfoOpen] = useState(false);
  const readAtOnOpen = useReadAtOnOpen(mate);
  useMarkMateReadWhileOpen(mate);
  const [controls, setControls] = useState<HTMLDivElement | null>(null);
  const [bannerTarget, setBannerTarget] = useState<HTMLDivElement | null>(null);
  const { openTurnDiff, openBrowserUrl } = useEmbeddedChatPanels(mate.threadId);
  const openThreadLink = useOpenThreadLink();
  const reply = useMateReplies((state) => state.byThread[mate.threadId] ?? null);
  const accent = mateAccent(mate);
  // A mate's thread reaches the app's threads a moment after the mate itself (SynMate's own on
  // first launch): until then the chat waits, rather than ChatView's "no thread" state.
  const threadKnown = useStore((state) => state.threadShellById?.[mate.threadId] != null);
  const composerReply = useMemo(
    () =>
      reply
        ? {
            who: reply.who,
            quote: reply.quote,
            tint: accent,
            onClear: () => replyTo(mate.threadId, null),
          }
        : null,
    [reply, accent, mate.threadId],
  );
  // ChatView draws the composer (Synara's own) and hands its transcript's place to the rows.
  const renderTranscript = useCallback(
    (slot: ChatTranscriptSlotInput) => (
      <MessageList
        mate={mate}
        readAtOnOpen={readAtOnOpen}
        slot={slot}
        bannerTarget={bannerTarget}
        onEdges={setEdges}
      />
    ),
    [bannerTarget, mate, readAtOnOpen],
  );
  // The mate's task threads waiting on an approval: its tray over the composer.
  const renderHubApprovals = useCallback(
    (hub: HubPendingApprovalsProps) => <ApprovalTray mate={mate} {...hub} />,
    [mate],
  );
  return (
    <>
      <section
        ref={pane}
        className="hb-pane hb-pane--fill thread-pane"
        style={{ ["--mate-link-accent" as string]: accent }}
        data-under-top={edges.top || undefined}
        data-under-bottom={edges.bottom || undefined}
      >
        {/* A stop's result shows at its top-right corner (matesActions' cornerNotice). */}
        <div className="thread-pane__top" ref={top} data-mates-toast-anchor="">
          <TopBar
            mate={mate}
            answering={answering}
            infoOpen={infoOpen}
            onToggleInfo={() => setInfoOpen((open) => !open)}
            controlsRef={setControls}
          />
          <div className="thread-pane__banner" ref={setBannerTarget} />
        </div>
        <div className="thread-pane__chat">
          {threadKnown ? (
            <DeferredChatView
              key={mate.threadId}
              threadId={mate.threadId}
              hideHeader
              paneScopeId={`mates:${mate.id}`}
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
              renderHubApprovals={renderHubApprovals}
              composerPlaceholder={t("mates:placeholder", { name: mate.name })}
              composerStatusTarget={controls}
              composerReply={composerReply}
              mateEngine={mate}
            />
          ) : (
            <div className="first-use">
              <ThreadDetailHydrationState state="loading" onRetry={noopChatSurfaceAction} />
            </div>
          )}
        </div>
      </section>
      <MateInfoPanel mate={mate} open={infoOpen} onClose={() => setInfoOpen(false)} />
    </>
  );
}
