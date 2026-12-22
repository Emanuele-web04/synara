import type { ThreadId, TurnId } from "@synara/contracts";
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  INFINITY_GUTTER,
  infinityCellWorldRect,
  type InfinityPane as InfinityPaneModel,
} from "~/infinity.logic";
import { clearInfinitySelection } from "~/infinitySelection";
import { infinityShortcutLabel } from "~/infinityShortcuts";
import { useTranslation } from "~/i18n";
import { infinityPaneScopeId } from "~/lib/chatPaneScope";
import { CollapseToPaneIcon, DragDropVerticalIcon, LinkIcon, OpenFullSizeIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useDeviceSupport } from "~/hooks/useDeviceSupport";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { ShortcutTooltip } from "../canvas/editor/ShortcutTooltip";
import { ChatPaneBody } from "../chat/ChatPaneKeepAlive";
import { CHAT_BACKGROUND_CLASS_NAME } from "../chat/composerPickerStyles";
import {
  TranscriptReadingContext,
  type TranscriptReadingPosition,
} from "../chat/transcriptReadingContext";
import { ChatHeaderIconButton } from "../chat/chatHeaderControls";
import { DeferredChatView, noopChatSurfaceAction } from "../chat/ChatThreadSurfacePrimitives";
import { rightDockChatPanelState } from "../chat/ThreadRightDock";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { InfinityDockAction } from "./InfinityInspector";
import { InfinityStaticPane } from "./InfinityStaticPane";
import { INFINITY_PANE_WIDTH_VARIABLE } from "./InfinityPaneResize";
import { InfinityPaneStatus } from "./InfinityPaneStatus";
import { InfinityWorkingChildren } from "./InfinityWorkingChildren";
import { useInfinityPaneThread, useInfinityStatusColorClass } from "./useInfinityThreads";

export interface InfinityPaneHandlers {
  /** Selects the pane: no camera move, no caret in its composer. */
  readonly focus: (paneId: string) => void;
  /** Adds the pane to the panes selected together, or takes it out. */
  readonly toggleSelected: (paneId: string) => void;
  readonly close: (paneId: string) => void;
  readonly toggleFullScreen: (paneId: string) => void;
  /** Picks another chat on the canvas for this pane's agent to work with. */
  readonly connect: (paneId: string) => void;
  /** Starts dragging a pane; `immediate` for the move handle, else after a small slop. */
  readonly startDrag: (
    paneId: string,
    event: ReactPointerEvent<HTMLElement>,
    immediate: boolean,
  ) => void;
  /** Typing mode: the pane goes live (and into view) with the caret in its composer. */
  readonly type: (paneId: string) => void;
  /**
   * The chat header's side-panel buttons and the side-panel shortcuts: the pane becomes the
   * focused one (kept in view) and the inspector acts on its thread's dock.
   */
  readonly dock: (paneId: string, action: InfinityDockAction) => void;
  /**
   * A link in a pane's chat to another thread: it opens on the canvas (its pane, or a new one
   * beside), never by leaving it.
   */
  readonly openThread: (threadId: ThreadId) => void;
}

/**
 * Where a full-screen pane sits inside the world layer so it covers the canvas 1:1: the
 * canvas's top-left in world px, the canvas's size, and the inverse of the zoom.
 */
export interface InfinityFullScreenFrame {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

// Split panes take thread drops to split further; a canvas pane is one cell, so none.
const NO_DROP_DIRECTIONS = () => false;

function InfinityPaneHeaderControls({
  paneId,
  fullScreen,
  handlers,
}: {
  paneId: string;
  fullScreen: boolean;
  handlers: InfinityPaneHandlers;
}) {
  const { t } = useTranslation();
  const label = fullScreen
    ? t("workspace:infinityExitFullScreen")
    : t("workspace:infinityFullScreen");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ChatHeaderIconButton
            type="button"
            tone="surface"
            label={label}
            // Always shown: a control that appeared on hover left a hole in the row between
            // the side-panel button and close while hidden.
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              handlers.toggleFullScreen(paneId);
            }}
          >
            {fullScreen ? (
              <CollapseToPaneIcon className="size-4" />
            ) : (
              <OpenFullSizeIcon className="size-4" />
            )}
          </ChatHeaderIconButton>
        }
      />
      <TooltipPopup side="bottom">
        <ShortcutTooltip
          label={label}
          shortcut={infinityShortcutLabel(fullScreen ? "exitFullScreen" : "fullScreen")}
        />
      </TooltipPopup>
    </Tooltip>
  );
}

function InfinityMoveHandle({
  paneId,
  handlers,
}: {
  paneId: string;
  handlers: InfinityPaneHandlers;
}) {
  const { t } = useTranslation();
  return (
    <span
      role="presentation"
      title={t("workspace:infinityMovePane")}
      // Over the header's start padding (the header is its containing block), so the grip,
      // shown on hover, never takes room from the project and the title.
      className="absolute inset-y-0 start-0 z-10 flex w-3 cursor-grab touch-none items-center justify-center text-muted-foreground opacity-0 transition-opacity group-hover/infinity-pane:opacity-100 active:cursor-grabbing"
      onPointerDown={(event) => {
        event.stopPropagation();
        handlers.startDrag(paneId, event, true);
      }}
    >
      <DragDropVerticalIcon className="size-3.5" />
    </span>
  );
}

const readingPositions = new WeakMap<InfinityPaneModel, TranscriptReadingPosition>();

function InfinityLivePane({
  desktopId,
  pane,
  focused,
  sidePanelOpen,
  fullScreen,
  handlers,
}: {
  desktopId: string;
  pane: InfinityPaneModel;
  focused: boolean;
  sidePanelOpen: boolean;
  fullScreen: boolean;
  handlers: InfinityPaneHandlers;
}) {
  const paneScopeId = infinityPaneScopeId(desktopId, pane.id);
  const [initial] = useState(() => readingPositions.get(pane));
  const pending = useRef(initial !== undefined);
  const restore = useMemo(
    () => ({
      isPending: () => pending.current,
      finish: () => {
        pending.current = false;
      },
    }),
    [],
  );
  const reading = useMemo(
    () => ({
      initial,
      restore,
      save: (position: TranscriptReadingPosition | null) => {
        if (pending.current) return;
        if (position) readingPositions.set(pane, position);
        else readingPositions.delete(pane);
      },
    }),
    [initial, pane, restore],
  );
  const threadId = pane.threadId;
  const hasDeviceSupport = useDeviceSupport();
  // The header's toggles show the thread's dock as the inspector shows it: open only on the
  // selected pane while the inspector is, whatever the thread's own flag says.
  const dockState = useRightDockStore(useMemo(() => selectRightDockState(threadId), [threadId]));
  const panelState = useMemo(
    () => rightDockChatPanelState({ ...dockState, open: sidePanelOpen }),
    [dockState, sidePanelOpen],
  );
  const dockActions = useMemo(() => {
    const act = (action: InfinityDockAction) => () => handlers.dock(pane.id, action);
    return {
      toggleRightDock: act("toggle-panel"),
      toggleDiff: act("toggle-diff"),
      toggleBrowser: act("toggle-browser"),
      toggleDevice: act("toggle-device"),
      toggleDockTerminal: act("toggle-terminal"),
      openBrowserUrl: act("open-browser"),
      openTurnDiff: (turnId: TurnId, filePath?: string) =>
        handlers.dock(pane.id, {
          kind: "open-turn-diff",
          turnId,
          ...(filePath !== undefined ? { filePath } : {}),
        }),
    };
  }, [handlers, pane.id]);
  const { t } = useTranslation();
  const emptyTitle = t("workspace:sections_newChat");
  const connectLabel = t("workspace:infinityConnect");
  const paneChrome = useMemo(
    () => ({
      // The status the sidebar shows, beside the title; a draft is still named.
      titleTrailing: <InfinityPaneStatus threadId={threadId} />,
      emptyTitle,
      // A narrow pane keeps the title's room: secondary actions sit behind "…".
      collapseActions: true,
      overflowAction: {
        label: connectLabel,
        icon: <LinkIcon className="size-4" />,
        onSelect: () => handlers.connect(pane.id),
      },
      leading: (
        <>
          {fullScreen ? null : <InfinityMoveHandle paneId={pane.id} handlers={handlers} />}
          {/* Its orchestration children still working, next to the handle. */}
          <InfinityWorkingChildren threadId={threadId} tooltip />
        </>
      ),
      trailing: (
        <InfinityPaneHeaderControls paneId={pane.id} fullScreen={fullScreen} handlers={handlers} />
      ),
    }),
    [connectLabel, emptyTitle, fullScreen, handlers, pane.id, threadId],
  );
  const onCloseThreadPane = useCallback(() => handlers.close(pane.id), [handlers, pane.id]);
  return (
    <ChatPaneBody
      fileOpener={null}
      dropOverlay={{
        paneScopeId,
        canDropInDirection: NO_DROP_DIRECTIONS,
        onDrop: noopChatSurfaceAction,
        className: "flex min-h-0 min-w-0 flex-1",
      }}
      inset={{
        className:
          "min-h-0 min-w-0 overflow-hidden overscroll-y-none bg-transparent text-foreground",
        surfaceClassName: CHAT_BACKGROUND_CLASS_NAME,
      }}
    >
      <TranscriptReadingContext.Provider value={reading}>
        <DeferredChatView
          threadId={threadId}
          paneScopeId={paneScopeId}
          deferMount={false}
          surfaceMode="split"
          isFocusedPane={focused}
          // Keys drive the canvas until you choose to type: a click on the composer, Enter,
          // or a new pane put the caret in it, never a pane taking focus.
          composerFocus="on-request"
          panelState={panelState}
          rightDockOpen={sidePanelOpen}
          // The side panel is the canvas inspector: these open it on this pane's thread.
          onToggleRightDock={dockActions.toggleRightDock}
          onToggleDiff={dockActions.toggleDiff}
          onToggleDockTerminal={dockActions.toggleDockTerminal}
          onToggleBrowser={dockActions.toggleBrowser}
          {...(hasDeviceSupport ? { onToggleDevice: dockActions.toggleDevice } : {})}
          onOpenBrowserUrl={dockActions.openBrowserUrl}
          onOpenTurnDiff={dockActions.openTurnDiff}
          onCloseThreadPane={onCloseThreadPane}
          onOpenLinkedThread={handlers.openThread}
          paneChrome={paneChrome}
        />
      </TranscriptReadingContext.Provider>
    </ChatPaneBody>
  );
}

function paneBoxStyle(
  pane: InfinityPaneModel,
  fullScreen: InfinityFullScreenFrame | null,
): CSSProperties {
  if (fullScreen) {
    return {
      left: fullScreen.left,
      top: fullScreen.top,
      width: fullScreen.width,
      height: fullScreen.height,
      transform: `scale(${fullScreen.scale})`,
      transformOrigin: "0 0",
      zIndex: 20,
    };
  }
  // Across, from the panes' width variable (InfinityPaneResize), so a width change, dragged
  // or committed, moves and sizes every pane without rendering one.
  const box = infinityCellWorldRect(pane);
  return {
    left: `calc(${pane.col} * (var(${INFINITY_PANE_WIDTH_VARIABLE}) + ${INFINITY_GUTTER}px))`,
    top: box.top,
    width: `var(${INFINITY_PANE_WIDTH_VARIABLE})`,
    height: box.height,
  };
}

/** Whether a pane's thread can run a live chat (a saved thread or a draft, not a lost one). */
export function useInfinityPaneCanRunLive(threadId: ThreadId): boolean {
  return useInfinityPaneThread(threadId).kind !== "missing";
}

/** On the pane's own header (its first, never one inside the transcript), outside its buttons. */
function isPaneHeaderPress(event: ReactPointerEvent<HTMLElement>): boolean {
  const target = event.target instanceof Element ? event.target : null;
  const header = target?.closest("header");
  return (
    !!header &&
    header === event.currentTarget.querySelector("header") &&
    !target?.closest("button, a, input, textarea, select, [contenteditable]")
  );
}

export const InfinityPane = memo(function InfinityPane({
  covered,
  desktopId,
  pane,
  focused,
  selected,
  live,
  scrolls,
  greek,
  fullScreen,
  sidePanelOpen,
  handlers,
}: {
  desktopId: string;
  pane: InfinityPaneModel;
  focused: boolean;
  /** One of several panes selected together. */
  selected: boolean;
  covered: boolean;
  /** Runs the live chat; otherwise the static copy. */
  live: boolean;
  /** A plain wheel over its live chat scrolls it (any chat at a readable zoom, the focused one always). */
  scrolls: boolean;
  /** The static copy draws lines instead of text (far zoom). */
  greek: boolean;
  /** Set while this pane is full screen: where it covers the canvas. */
  fullScreen: InfinityFullScreenFrame | null;
  /** The inspector is open on this pane (it is the selected one). */
  sidePanelOpen: boolean;
  handlers: InfinityPaneHandlers;
}) {
  const canRunLive = useInfinityPaneCanRunLive(pane.threadId);
  const showLive = live && canRunLive;
  const statusColorClass = useInfinityStatusColorClass(pane.threadId);
  return (
    <div
      data-infinity-pane={pane.id}
      inert={covered}
      // Which panes take a plain wheel (React Flow's `nowheel` idea, without the dependency):
      // a live chat scrolls under it (any at a readable zoom, the focused or full-screen one
      // always), focused or not; over a static copy or the canvas the wheel pans, and pinch or
      // ⌘/Ctrl+wheel always zooms. The camera routes each gesture once (infinityWheelRouting).
      data-infinity-wheel={showLive && (scrolls || fullScreen) ? "native" : undefined}
      // The focused pane is marked by its own border (index.css), not by its composer's
      // outline as in a split view: the whole chat is what the keys and the wheel act on.
      // Panes selected with it wear the same border.
      data-split-pane-focused={focused || selected ? "true" : undefined}
      data-infinity-full-screen={fullScreen ? "" : undefined}
      data-infinity-status-border={statusColorClass ? "" : undefined}
      className={cn(
        "group/infinity-pane infinity-pane-surface absolute flex overflow-hidden [contain:layout_style_paint]",
        // The border reads it as currentColor; the pane's content sets its own text colour.
        statusColorClass,
      )}
      style={paneBoxStyle(pane, fullScreen)}
      onPointerDownCapture={(event) => {
        // The dock toggle needs the pre-click selection to distinguish opening from closing.
        if (
          event.button === 1 ||
          (event.target instanceof Element && event.target.closest("[data-chat-dock-toggle]"))
        )
          return;
        const onHeader = isPaneHeaderPress(event);
        if (event.button === 0 && event.shiftKey && !fullScreen) {
          // A live chat's body keeps Shift+click for its text selection.
          const target = event.target instanceof Element ? event.target : null;
          if (onHeader || (!showLive && !target?.closest("header"))) {
            event.preventDefault();
            event.stopPropagation();
            handlers.toggleSelected(pane.id);
            return;
          }
        }
        handlers.focus(pane.id);
        // A press on a selected pane's header may drag them all: startDrag tells a click apart.
        if (event.button === 0 && !event.shiftKey && !(selected && onHeader)) {
          clearInfinitySelection();
        }
      }}
      onPointerDown={(event) => {
        if (fullScreen) return;
        // Dragging the chat header (outside its controls) moves the pane, like the handle.
        if (!isPaneHeaderPress(event)) return;
        handlers.startDrag(pane.id, event, false);
      }}
    >
      {showLive ? (
        <InfinityLivePane
          desktopId={desktopId}
          pane={pane}
          focused={focused}
          sidePanelOpen={sidePanelOpen}
          fullScreen={fullScreen !== null}
          handlers={handlers}
        />
      ) : (
        <InfinityStaticPane
          threadId={pane.threadId}
          greek={greek}
          onHeaderPointerDown={(event) => {
            if (fullScreen) return;
            event.stopPropagation();
            handlers.startDrag(pane.id, event, false);
          }}
          onComposerPress={() => handlers.type(pane.id)}
          onClose={() => handlers.close(pane.id)}
        />
      )}
    </div>
  );
});
