import type { ThreadId } from "@synara/contracts";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useAppSettings } from "../../appSettings";
import {
  selectThreadComputerPreviewFloating,
  selectThreadComputerPreviewSession,
  useComputerPreviewStore,
} from "../../computerPreviewStore";
import { selectThreadComputerState, useComputerStateStore } from "../../computerStateStore";
import { useComputerDesktopControl } from "../../hooks/useComputerDesktopControl";
import { useThreadComputerStateSeed } from "../../hooks/useThreadComputerStateSeed";
import { disclosurePopClassName } from "../../lib/disclosureMotion";
import { PanelCollapseIcon, PanelExpandIcon, XIcon } from "../../lib/icons";
import { cn } from "../../lib/utils";
import { StatusDot } from "../ui/status-chip";
import { computerCanvasLabel, shouldSubscribeToComputerStream } from "../ComputerPanel.logic";
import { useComputerImageStream } from "../computer/useComputerImageStream";
import {
  type ComputerPreviewFloat,
  useComputerPreviewFloat,
} from "../computer/useComputerPreviewFloat";
import { useComputerPreviewTap } from "../computer/useComputerPreviewTap";
import {
  computerPreviewCardCaps,
  computerPreviewCardFitWidth,
  computerPreviewCardOpen,
  computerPreviewFrameSource,
  computerPreviewStatusLabel,
  type ComputerPreviewCardSize,
  type ComputerPreviewSession,
} from "./ComputerPreviewPopover.logic";
import { useTranslation } from "~/i18n";

const FALLBACK_ASPECT_RATIO = "16 / 10";
const SLOT_FALLBACK_WIDTH_PX = 320;
const SLOT_FALLBACK_HEIGHT_PX = 616;

export function ComputerPreviewPopover(props: {
  readonly threadId: ThreadId;
  readonly maxWidthPx?: number | undefined;
  readonly size?: ComputerPreviewCardSize | undefined;
}) {
  const session = useComputerPreviewStore(selectThreadComputerPreviewSession(props.threadId));
  const { settings } = useAppSettings();
  if (!settings.autoOpenComputerPane || session === undefined) {
    return null;
  }
  return (
    <ComputerPreviewPopoverCard
      threadId={props.threadId}
      session={session}
      maxWidthPx={props.maxWidthPx}
      size={props.size ?? "compact"}
    />
  );
}

function ComputerPreviewPopoverCard(props: {
  readonly threadId: ThreadId;
  readonly session: ComputerPreviewSession;
  readonly maxWidthPx?: number | undefined;
  readonly size?: ComputerPreviewCardSize | undefined;
}) {
  const { t } = useTranslation();

  const { threadId, session } = props;
  const caps = computerPreviewCardCaps(props.size ?? "compact");
  const cardMaxWidth = Math.min(props.maxWidthPx ?? caps.maxWidthPx, caps.maxWidthPx);
  const open = computerPreviewCardOpen(session.phase);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const threadState = useComputerStateStore(selectThreadComputerState(threadId));
  const markPreviewLive = useComputerPreviewStore((store) => store.markPreviewLive);
  const notePreviewLayout = useComputerPreviewStore((store) => store.notePreviewLayout);
  const floating = useComputerPreviewStore(selectThreadComputerPreviewFloating(threadId));
  const desktopControl = useComputerDesktopControl(threadId);
  const inputStopped = useComputerStateStore((store) => store.inputStopped);
  const statusLabel = computerPreviewStatusLabel({
    agentActive: desktopControl.agentActive,
    inputStopped: inputStopped || threadState?.inputStopped === true,
    currentActivity: threadState?.activity ?? null,
    lastActionLabel: session.lastActionLabel ?? null,
  });
  // In the env rail height comes from the full-height wrapper; width comes from the rail budget (the shrink-fit wrapper cannot measure it).
  const slotSize = useObservedSize(cardRef, { offsetParent: true });

  useThreadComputerStateSeed(threadId);

  useEffect(() => {
    if (session.phase === "armed") {
      markPreviewLive(threadId);
    }
  }, [markPreviewLive, session.phase, threadId]);

  const streamWanted = shouldSubscribeToComputerStream({
    runtimeMode: "live",
    isVisible: open,
    threadState,
  });
  const tap = useComputerPreviewTap({ canvasRef, threadId, enabled: streamWanted });
  const frameSource = computerPreviewFrameSource({
    streamWanted,
    tapActive: tap.active,
    tapHasFrame: tap.frameSize !== null,
  });
  const { status: streamStatus, dimensions } = useComputerImageStream({
    canvasRef,
    computerId: streamWanted && threadState ? threadState.computerId : null,
    enabled: frameSource === "stills",
  });

  const frameSignal = tap.active || tap.frameSize !== null || streamStatus.kind === "streaming";
  // The hidden canvas stays mounted because both frame sources decode into canvasRef; unmounting it would starve the latch's signal.
  const [hasFrame, setHasFrame] = useState(() => frameSignal);
  if (frameSignal && !hasFrame) {
    setHasFrame(true);
  }
  const hasVisibleStatus =
    !hasFrame && (streamStatus.kind === "error" || streamStatus.kind === "unsupported");
  const visuallyOpen = open && (hasFrame || hasVisibleStatus);

  const decodedDims = tap.frameSize ?? dimensions ?? null;
  const [heldFrameDims, setHeldFrameDims] = useState(decodedDims);
  if (
    decodedDims !== null &&
    (heldFrameDims === null ||
      decodedDims.width !== heldFrameDims.width ||
      decodedDims.height !== heldFrameDims.height)
  ) {
    setHeldFrameDims({ width: decodedDims.width, height: decodedDims.height });
  }
  const frameDims = heldFrameDims ?? threadState?.screenSize ?? undefined;
  const frameAspect =
    frameDims && frameDims.height > 0 ? frameDims.width / frameDims.height : 16 / 10;
  const fitWidth = computerPreviewCardFitWidth({
    floating: floating !== undefined,
    caps,
    railBudgetPx: props.maxWidthPx,
    slotWidthPx: slotSize.width > 0 ? slotSize.width : SLOT_FALLBACK_WIDTH_PX,
    slotHeightPx: slotSize.height > 0 ? slotSize.height : SLOT_FALLBACK_HEIGHT_PX,
    frameAspect,
    viewportWidthPx: typeof window === "undefined" ? cardMaxWidth : window.innerWidth,
    viewportHeightPx: typeof window === "undefined" ? SLOT_FALLBACK_HEIGHT_PX : window.innerHeight,
  });
  const float = useComputerPreviewFloat({
    threadId,
    cardRef,
    cardWidthPx: fitWidth,
    cardHeightPx: frameDims ? fitWidth / frameAspect : fitWidth * 0.625,
  });
  const clampedFloating = float.position;
  useEffect(() => {
    notePreviewLayout(threadId, {
      hasFrame,
      hasVisibleStatus,
      width: fitWidth,
      floating: floating !== undefined,
    });
  }, [notePreviewLayout, threadId, hasFrame, hasVisibleStatus, fitWidth, floating]);
  const card = (
    <div
      ref={cardRef}
      role="region"
      aria-label={t("computer:computerPreview")}
      aria-hidden={visuallyOpen ? undefined : true}
      inert={!visuallyOpen}
      data-computer-preview-popover={threadId}
      className={cn(
        "group pointer-events-auto flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-popover/95 text-foreground shadow-[0_16px_56px_-16px_rgb(0_0_0/0.5),0_2px_12px_-2px_rgb(0_0_0/0.3)] backdrop-blur-xl",
        floating !== undefined && "fixed z-50",
        disclosurePopClassName(visuallyOpen),
      )}
      style={
        clampedFloating !== undefined
          ? { width: fitWidth, left: clampedFloating.x, top: clampedFloating.y }
          : { width: fitWidth, maxWidth: "calc(100vw - 2rem)" }
      }
    >
      <ComputerPreviewViewport
        threadId={threadId}
        floating={floating !== undefined}
        frameDims={frameDims}
        hasFrame={hasFrame}
        streamStatus={streamStatus}
        statusLabel={statusLabel}
        float={float}
      >
        <canvas
          ref={canvasRef}
          aria-label={computerCanvasLabel({
            availability: threadState?.availability,
            visibleDesktop: desktopControl.visibleDesktop,
          })}
          tabIndex={-1}
          className="absolute inset-0 h-full w-full object-contain"
        />
      </ComputerPreviewViewport>
    </div>
  );
  // Portaled to body: the rail's translate transitions would otherwise become the fixed containing block and pin the card in the gutter.
  if (floating !== undefined && typeof document !== "undefined") {
    return createPortal(card, document.body);
  }
  return card;
}

function useObservedSize(
  ref: RefObject<HTMLElement | null>,
  options?: { readonly offsetParent?: boolean },
) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const measureParent = options?.offsetParent === true;
  useEffect(() => {
    const element = measureParent ? (ref.current?.offsetParent as HTMLElement | null) : ref.current;
    if (!element) return;
    const update = () => {
      setSize((previous) => {
        const width = element.clientWidth;
        const height = element.clientHeight;
        return previous.width === width && previous.height === height
          ? previous
          : { width, height };
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, measureParent]);
  return size;
}

function ComputerPreviewViewport(props: {
  readonly children: ReactNode;
  readonly threadId: ThreadId;
  readonly floating: boolean;
  readonly frameDims: { readonly width: number; readonly height: number } | undefined;
  readonly hasFrame: boolean;
  readonly streamStatus: ReturnType<typeof useComputerImageStream>["status"];
  readonly statusLabel: string | null;
  readonly float: ComputerPreviewFloat;
}) {
  const { t } = useTranslation();

  const { children, threadId, floating, frameDims, hasFrame, streamStatus, statusLabel, float } =
    props;
  return (
    <div
      className={cn(
        "relative w-full overflow-hidden bg-black",
        floating && "cursor-grab touch-none select-none active:cursor-grabbing",
      )}
      onPointerDown={float.onFloatPointerDown}
      onPointerMove={float.onFloatPointerMove}
      onPointerUp={float.onFloatPointerEnd}
      onPointerCancel={float.onFloatPointerEnd}
      style={{
        aspectRatio: frameDims ? `${frameDims.width} / ${frameDims.height}` : FALLBACK_ASPECT_RATIO,
      }}
    >
      {children}
      {/* A 1px inner stroke masks the captured window's antialiased edge fringe (pale corner specks). */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.45)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[45%] bg-gradient-to-b from-white/[0.09] via-white/[0.02] to-transparent"
      />
      {!hasFrame ? (
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-center px-3 text-center"
          role="status"
        >
          <ComputerPreviewStreamStatus status={streamStatus} />
        </div>
      ) : null}
      {statusLabel ? (
        <div className="pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%_-_1rem)] items-center gap-1.5 rounded-full border border-white/15 bg-black/55 px-2.5 py-1 text-ui-xs font-medium text-white shadow-sm backdrop-blur-md">
          <StatusDot aria-hidden="true" className="bg-muted-foreground" />
          <span className="truncate">{statusLabel}</span>
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute top-2 right-2 translate-y-1 opacity-0 transition-[opacity,translate] duration-200 ease-out group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100 motion-reduce:translate-y-0 motion-reduce:transition-none pointer-coarse:translate-y-0 pointer-coarse:opacity-100">
          <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/20 bg-gradient-to-b from-white/25 via-white/10 to-white/[0.06] p-1 shadow-[inset_0_1px_0_rgb(255_255_255/0.28),0_8px_24px_-8px_rgb(0_0_0/0.45)] backdrop-blur-md backdrop-saturate-150">
            {floating ? (
              <button
                type="button"
                onClick={float.dock}
                title={t("computer:dockThePreviewBackIntoTheChatRail")}
                aria-label={t("computer:dockTheComputerPreviewBackIntoTheChatRail")}
                className="grid size-7 place-items-center rounded-full text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.6)] transition-colors duration-150 hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:outline-none"
              >
                <PanelCollapseIcon className="size-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={float.popOut}
                title={t("computer:floatThePreviewAsADraggableWindow")}
                aria-label={t("computer:floatTheComputerPreviewAsADraggableWindow")}
                className="grid size-7 place-items-center rounded-full text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.6)] transition-colors duration-150 hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:outline-none"
              >
                <PanelExpandIcon className="size-4" />
              </button>
            )}
            <ComputerPreviewHideButton threadId={threadId} />
          </div>
        </div>
      </div>
    </div>
  );
}

function ComputerPreviewHideButton(props: { readonly threadId: ThreadId }) {
  const { t } = useTranslation();

  const hidePreviewForTask = useComputerPreviewStore((store) => store.hidePreviewForTask);
  return (
    <button
      type="button"
      onClick={() => hidePreviewForTask(props.threadId)}
      title={t("computer:hideThePreviewForTheRestOfThisTask")}
      aria-label={t("computer:hideTheComputerPreviewForTheRestOfThis")}
      className="grid size-7 place-items-center rounded-full text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.6)] transition-colors duration-150 hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:outline-none"
    >
      <XIcon className="size-4" />
    </button>
  );
}

function ComputerPreviewStreamStatus(props: {
  status: ReturnType<typeof useComputerImageStream>["status"];
}) {
  const { t } = useTranslation();

  if (props.status.kind === "connecting") {
    return (
      <span className="text-ui-sm text-muted-foreground" role="status">
        {t("computer:connectingToTheDesktop")}
      </span>
    );
  }
  if (props.status.kind === "unsupported") {
    return (
      <span className="text-ui-sm text-muted-foreground">
        {t("computer:thisBrowserCannotDecodeDesktopFrames")}
      </span>
    );
  }
  if (props.status.kind === "error") {
    return <span className="text-ui-sm text-muted-foreground">{props.status.message}</span>;
  }
  return (
    <span className="text-ui-sm text-muted-foreground">
      {t("computer:waitingForTheWindowTheAgentIsUsing")}
    </span>
  );
}
