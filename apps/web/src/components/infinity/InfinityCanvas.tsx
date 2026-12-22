import type { ProjectId, ResolvedKeybindingsConfig, ThreadId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { useAppSettings } from "~/appSettings";
import { useComposerDraftStore } from "~/composerDraftStore";
import {
  requestComposerAction,
  takeComposerActionRequest,
  useComposerActionRequestStore,
} from "~/composerActionRequestStore";
import { infinityPaneScopeId } from "~/lib/chatPaneScope";
import { cancelPendingComposerFocus, requestComposerFocus } from "~/composerFocusRequestStore";
import { useContainerSize } from "~/hooks/useContainerSize";
import { setsEqual, useStableValue } from "~/hooks/useStableValue";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { isImeComposingKeyEvent } from "~/lib/keyboardEvents";
import { useTranslation } from "~/i18n";
import {
  INFINITY_CHAT_WHEEL_MIN_ZOOM,
  INFINITY_GREEK_BELOW_ZOOM,
  INFINITY_MINIMAP_MIN_PANES,
  infinityPitchX,
  INFINITY_PITCH_Y,
  activeInfinityDesktop,
  adjacentInfinityDesktopId,
  cycleInfinityPane,
  infinityCellRangeKey,
  infinityCellVisibleShare,
  infinityCellWorldRect,
  infinityChildConnectors,
  infinityPaneInDirection,
  infinityPanesInReadingOrder,
  infinityMetrics,
  infinityVisibleCellRange,
  isCellInRange,
  nearestFreeInfinityOffset,
  nextInfinityAttentionPane,
  offsetInfinityCell,
  sameInfinityCell,
  selectInfinityLivePaneIds,
  setInfinityCellWidth,
  snapInfinityCell,
  type InfinityCamera,
  type InfinityCell,
  type InfinityCellRange,
  type InfinityDesktop,
  type InfinityPane as InfinityPaneModel,
} from "~/infinity.logic";
import {
  clearInfinitySelection,
  toggleInfinityPaneSelection,
  useInfinitySelectionStore,
} from "~/infinitySelection";
import { resolveInfinityKey, type InfinityKeyCommand } from "~/infinityShortcuts";
import {
  infinityBackdropIntensity,
  infinityBackdropParallax,
  infinityDotLayers,
} from "~/infinityBackground";
import { openThreadInInfinity, useInfinityStore } from "~/infinityStore";
import {
  claimShortcuts,
  isShortcutDispatchSuspended,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "~/keybindings";
import {
  DISCLOSURE_FADE_MOTION_CLASS,
  DISCLOSURE_TRANSITION_MS,
  disclosureFadeClassName,
} from "~/lib/disclosureMotion";
import { noteCanvasMotion } from "~/lib/canvasMotion";
import { ensureHomeChatProject } from "~/lib/chatProjects";
import { hasOpenDismissibleOverlay, isEditableEventTarget } from "~/lib/editableEventTarget";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { requestShortcutsDialog } from "~/shortcutsDialogRequest";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { cn, isMacPlatform } from "~/lib/utils";
import { useStore } from "~/store";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { canvasKeyOf } from "../canvas/editor/canvasShortcuts";
import { RouteSurface } from "../RouteSurface";
import { EmptyChatBackdrop } from "../chat/EmptyChatBackdrop";
import { EmptyChatHero } from "../chat/EmptyChatHero";
import { toastManager } from "../ui/toast";
import { InfinityDesktopPager } from "./InfinityControls";
import { INFINITY_DOCK_WIDTH_PX, InfinityDock } from "./InfinityDock";
import { InfinityEdgeIndicators } from "./InfinityEdgeIndicators";
import {
  InfinityInspector,
  type InfinityDockAction,
  type InfinityInspectorHandle,
} from "./InfinityInspector";
import { INFINITY_MINIMAP_RESERVE_PX, InfinityMinimap } from "./InfinityMinimap";
import { InfinityPaneResizeHandles, infinityPaneWidthStyle } from "./InfinityPaneResize";
import {
  InfinityPane,
  type InfinityFullScreenFrame,
  type InfinityPaneHandlers,
} from "./InfinityPane";
import { draftThreadConnection } from "./connectThreads";
import { InfinitySearchPicker } from "./InfinitySearchPicker";
import { applyInfinityTitleCamera, InfinityTitleChips } from "./InfinityTitleChips";
import { cancelOnEscape, DRAG_SLOP_PX, followPointer } from "./followPointer";
import { startInfinityMarquee } from "./infinityMarquee";
import { closeInfinityPane } from "./infinityUndo";
import {
  runInfinityDesktopSlide,
  snapshotInfinityDesktopLayer,
  takeNextInfinityDesktopSlideVelocity,
} from "./infinityDesktopSlide";
import { springInfinityPaneHome } from "./infinityPaneDrop";
import { useInfinityCamera } from "./useInfinityCamera";
import {
  createInfinityListSelector,
  forgetInfinityRememberedMessages,
  infinityParentThreadId,
  readInfinityNeedsAttention,
  rememberInfinityRecentMessages,
  useInfinityMissingThreadIds,
} from "./useInfinityThreads";

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];
/** Pointer travel after which a middle-button press was a pan, not a middle click. */
const PAN_SLOP_PX = 3;
/** The tidy-up's curve (with the disclosures' duration). */
const CANVAS_MOTION_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
/** Cells of margin rendered while the camera moves, so a gesture rarely mounts a pane. */
const MOVING_OVERSCAN_CELLS = 3;

/**
 * The minimap stays out of the way of the panes' composers: it shows while the camera moves (and
 * this long after it rests), while the view is zoomed out below `MINIMAP_OVERVIEW_ZOOM`, and while
 * the pointer is on the bottom-right corner.
 */
const MINIMAP_AWAKE_MS = 1200;
const MINIMAP_OVERVIEW_ZOOM = 0.6;

const sameView = (a: InfinityCamera, b: InfinityCamera) =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.zoom - b.zoom) < 1e-4;

const rangeContains = (outer: InfinityCellRange, inner: InfinityCellRange) =>
  outer.minCol <= inner.minCol &&
  outer.maxCol >= inner.maxCol &&
  outer.minRow <= inner.minRow &&
  outer.maxRow >= inner.maxRow;

const prefersReducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A dot every background tile, in the text colour at low contrast (light and dark themes). */
const DOT_LAYER_STYLE = {
  backgroundImage:
    "radial-gradient(circle, color-mix(in srgb, var(--color-foreground) 24%, transparent) 1px, transparent 1.5px)",
} as const;

const lastDotLayer = new WeakMap<HTMLElement, { spacing: number; opacity: number }>();

/** Writes the dot grid's two layers for a view, outside React. */
function applyInfinityDots(
  fine: HTMLElement | null,
  coarse: HTMLElement | null,
  view: InfinityCamera,
): void {
  if (!fine && !coarse) return;
  const [fineLayer, coarseLayer] = infinityDotLayers(view);
  for (const [element, layer] of [
    [fine, fineLayer],
    [coarse, coarseLayer],
  ] as const) {
    if (!element) continue;
    const prev = lastDotLayer.get(element);
    if (!prev || prev.spacing !== layer.spacing) {
      element.style.backgroundSize = `${layer.spacing}px ${layer.spacing}px`;
    }
    if (!prev || prev.opacity !== layer.opacity) {
      element.style.opacity = String(layer.opacity);
    }
    if (!prev || prev.spacing !== layer.spacing || prev.opacity !== layer.opacity) {
      lastDotLayer.set(element, { spacing: layer.spacing, opacity: layer.opacity });
    }
    element.style.backgroundPosition = `${layer.offsetX}px ${layer.offsetY}px`;
  }
}
/** How long keys stay text for a composer that was asked for the caret and has not got it. */
const TYPING_WINDOW_MS = 1500;
/** The same while a new chat is created first (the composer exists only after that). */
const NEW_THREAD_TYPING_WINDOW_MS = 10_000;
/** A pane whose chat is gone this long leaves the canvas (a promoted draft is gone briefly). */
const MISSING_THREAD_GRACE_MS = 2000;

function releaseDockRequests(desktop: InfinityDesktop | null) {
  for (const request of Object.values(
    useComposerActionRequestStore.getState().requestsByThreadId,
  )) {
    const { threadId, paneScopeId, action } = request;
    if (
      desktop?.panes.some(
        (pane) =>
          pane.threadId === threadId && infinityPaneScopeId(desktop.id, pane.id) === paneScopeId,
      )
    )
      continue;
    if (!takeComposerActionRequest(request, paneScopeId) || action.kind !== "send") continue;
    const store = useComposerDraftStore.getState();
    const draft = store.draftsByThreadId[threadId]?.prompt?.trimEnd();
    store.setPrompt(threadId, draft ? `${draft}\n\n${action.text}` : action.text);
  }
}

function appendToDraft(threadId: ThreadId, text: string): void {
  const store = useComposerDraftStore.getState();
  store.setPrompt(threadId, `${store.draftsByThreadId[threadId]?.prompt ?? ""}${text}`);
}

/** Controls a keyboard user reached with Tab: Space and Enter activate them, not the canvas. */
const ACTIVATABLE_CONTROL_SELECTOR =
  "button, a[href], summary, [role=button], [role=link], [role=checkbox], [role=switch]";
/** Widgets whose own arrow keys move within them. */
const ARROW_WIDGET_SELECTOR =
  "[role=tab], [role=slider], [role=radio], [role=option], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=treeitem], [role=gridcell], [role=spinbutton], [role=scrollbar]";

/** A menu, dialog or popover takes the keys; a toast (some have actions) never does. */
const canvasOverlayOpen = () => hasOpenDismissibleOverlay(null, document, { ignoreToasts: true });

/** Where keys go: the canvas area, and whether the inspector was the last thing pressed. */
interface InfinityKeyContext {
  readonly root: HTMLElement;
  /** A press inside the inspector moved focus nowhere (to the page): its keys stay its own. */
  readonly inspectorEngaged: boolean;
}

/**
 * Which mode a key press is in: "typing" while an editable element (a composer) inside the
 * canvas has the caret, "canvas" for any other focus on the canvas (or none), null elsewhere
 * (the inspector, the sidebar, dialogs).
 */
function infinityKeyScope(
  event: KeyboardEvent,
  context: InfinityKeyContext,
): "canvas" | "typing" | null {
  const target = event.target;
  const onPage = target === document.body || target === document.documentElement;
  const onCanvas =
    (onPage && !context.inspectorEngaged) ||
    (target instanceof Node && context.root.contains(target));
  if (!onCanvas) return null;
  return isEditableEventTarget(event) ? "typing" : "canvas";
}

/** The canvas command a press means where it was pressed, or null when it is not the canvas's. */
function canvasCommandFor(
  event: KeyboardEvent,
  context: InfinityKeyContext,
  fullScreen: boolean,
): InfinityKeyCommand | null {
  if (isImeComposingKeyEvent(event)) return null;
  if (infinityKeyScope(event, context) !== "canvas" || canvasOverlayOpen()) return null;
  const command = resolveInfinityKey(canvasKeyOf(event, isMacPlatform(navigator.platform)), {
    fullScreen,
  });
  if (!command) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (
    (command.id === "hold-space" || command.id === "type") &&
    target?.matches(":focus-visible") &&
    target.closest(ACTIVATABLE_CONTROL_SELECTOR)
  ) {
    return null;
  }
  if (command.id === "focus-direction" && target?.closest(ARROW_WIDGET_SELECTOR)) return null;
  return command;
}

/** A key that types a character (what a composer would receive). */
function isTypedCharacter(event: KeyboardEvent): boolean {
  return event.key.length === 1 && !event.ctrlKey && !event.metaKey;
}

/** Focus can scroll an overflow-hidden ancestor to reveal a composer; the camera owns that. */
function keepUnscrolled(event: React.UIEvent<HTMLElement>) {
  const element = event.currentTarget;
  if (element.scrollLeft !== 0) element.scrollLeft = 0;
  if (element.scrollTop !== 0) element.scrollTop = 0;
}

/** A pane being dragged and the cell it would land in. */
interface PaneDrag {
  readonly paneId: string;
  readonly cell: InfinityCell;
}

interface FullScreenState {
  readonly desktopId: string;
  readonly paneId: string;
}

/** Where the canvas puts its controls in the route's top bar. */
export interface InfinityHeaderSlots {
  /** The desktop pager, for the middle of the bar. */
  readonly center: ReactNode;
}

export function InfinityCanvas({
  header,
}: {
  /** The route's top bar, given the canvas's controls to place in it. */
  header?: (slots: InfinityHeaderSlots) => ReactNode;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const desktops = useInfinityStore((state) => state.desktops);
  const activeDesktopId = useInfinityStore((state) => state.activeDesktopId);
  const desktop = activeInfinityDesktop({ desktops, activeDesktopId });
  useLayoutEffect(() => {
    const unsubscribe = useInfinityStore.subscribe((state, previous) => {
      const current = activeInfinityDesktop(state);
      if (
        current.id !== previous.activeDesktopId ||
        current.panes !== activeInfinityDesktop(previous).panes
      )
        releaseDockRequests(current);
    });
    return () => {
      unsubscribe();
      releaseDockRequests(null);
    };
  }, []);
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;

  const rootRef = useRef<HTMLDivElement | null>(null);
  /** The canvas and the inspector side by side: the inspector's dock measures against it. */
  const rowRef = useRef<HTMLDivElement | null>(null);
  const inspectorEngaged = useRef(false);
  const keyContext = useCallback((): InfinityKeyContext | null => {
    const root = rootRef.current;
    return root ? { root, inspectorEngaged: inspectorEngaged.current } : null;
  }, []);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const slideRef = useRef<HTMLDivElement | null>(null);
  const titlesRef = useRef<HTMLDivElement | null>(null);
  const dotsFineRef = useRef<HTMLDivElement | null>(null);
  const minimapSlotRef = useRef<HTMLDivElement | null>(null);
  const dotsCoarseRef = useRef<HTMLDivElement | null>(null);
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    viewportRef.current = element;
    setViewportElement(element);
  }, []);
  const observedSize = useContainerSize(viewportElement);
  // The observer's first size lands a frame or two after mount; measuring once before the first
  // paint lets the panes appear with the canvas instead of popping in after it.
  const [initialSize, setInitialSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!viewportElement) return;
    setInitialSize({ width: viewportElement.clientWidth, height: viewportElement.clientHeight });
  }, [viewportElement]);
  const size = observedSize ?? initialSize;
  const metrics = useMemo(
    () =>
      size && size.width > 40 && size.height > 40 ? infinityMetrics(size.width, size.height) : null,
    [size],
  );
  // The panes' width (one for all): the geometry reads it from infinity.logic, kept in step
  // with the store here, before anything in this render measures with it.
  const paneWidth = setInfinityCellWidth(useInfinityStore((state) => state.paneWidth));
  const [fullScreen, setFullScreen] = useState<FullScreenState | null>(null);
  const activeFullScreen =
    fullScreen &&
    fullScreen.desktopId === desktop.id &&
    fullScreen.paneId === desktop.focusedPaneId &&
    desktop.panes.some((pane) => pane.id === fullScreen.paneId)
      ? fullScreen
      : null;
  useLayoutEffect(() => {
    if (fullScreen && !activeFullScreen) setFullScreen(null);
  }, [activeFullScreen, fullScreen]);
  const camera = useInfinityCamera({
    desktop,
    metrics,
    viewportRef,
    worldRef,
    locked: activeFullScreen !== null,
  });
  const live = camera?.live ?? null;

  const [range, setRange] = useState<InfinityCellRange | null>(null);
  const rangeRef = useRef<InfinityCellRange | null>(null);
  const backdropKey = `${settings.showAsciiBackground}:${settings.emptyChatBackdropStyle}:${desktop.panes.length === 0}`;
  useLayoutEffect(() => {
    if (!live || !metrics) return;
    // Pans and zooms preview outside React; only a change of the visible cells renders. The
    // title chips follow the camera through their layer's variables, without a render.
    // While the camera moves, panes mount or unmount only when the view leaves the cells
    // rendered (then with a generous margin); once it rests, exactly what shows, plus one.
    // The wallpaper's parallax is decoration: none under Reduce Motion.
    const parallax = !prefersReducedMotion();
    let backdrop: HTMLElement | null = null;
    let lastParallax = "";
    let lastView: InfinityCamera | null = null;
    let awakeSlot: HTMLElement | null = null;
    let minimapSleep: ReturnType<typeof setTimeout> | undefined;
    const wakeMinimap = (view: InfinityCamera) => {
      const slot = minimapSlotRef.current;
      const moved = lastView !== null && !sameView(view, lastView);
      lastView = view;
      if (!slot || !moved) return;
      awakeSlot = slot;
      if (!slot.hasAttribute("data-awake")) slot.dataset.awake = "";
      clearTimeout(minimapSleep);
      minimapSleep = setTimeout(() => {
        delete slot.dataset.awake;
      }, MINIMAP_AWAKE_MS);
    };
    const update = (view: InfinityCamera) => {
      if (titlesRef.current) applyInfinityTitleCamera(titlesRef.current, view);
      applyInfinityDots(dotsFineRef.current, dotsCoarseRef.current, view);
      wakeMinimap(view);
      if (parallax) {
        // The backdrop remounts (hero shown or not): found again when it is not this one.
        if (!backdrop?.isConnected) {
          backdrop =
            rootRef.current?.querySelector<HTMLElement>(":scope > [data-empty-chat-backdrop]") ??
            null;
          lastParallax = "";
        }
        const shift = infinityBackdropParallax(view, metrics);
        const nextParallax = `translate(${shift.x}px, ${shift.y}px) scale(${shift.scale})`;
        if (backdrop && nextParallax !== lastParallax) {
          lastParallax = nextParallax;
          backdrop.style.setProperty("--infinity-parallax", nextParallax);
        }
      }
      const exact = infinityVisibleCellRange(view, metrics, 1);
      const resting = sameView(view, latest.current.camera?.committed ?? view);
      const previous = rangeRef.current;
      let next: InfinityCellRange;
      if (!previous) {
        next = exact;
      } else if (resting) {
        next = infinityCellRangeKey(previous) === infinityCellRangeKey(exact) ? previous : exact;
      } else {
        next = rangeContains(previous, exact)
          ? previous
          : infinityVisibleCellRange(view, metrics, MOVING_OVERSCAN_CELLS);
      }
      if (next !== previous) {
        rangeRef.current = next;
        setRange(next);
      }
    };
    update(live.get());
    const unsubscribe = live.subscribe(update);
    return () => {
      unsubscribe();
      clearTimeout(minimapSleep);
      if (awakeSlot) delete awakeSlot.dataset.awake;
    };
    // `backdropKey`: a remounted backdrop takes the current parallax at once, not on the next move.
    // `paneWidth`: the columns moved, so the visible cells are others.
  }, [backdropKey, live, metrics, paneWidth]);

  // Panes whose chat is gone never run live: they leave the canvas after a short grace (see
  // below) and meanwhile take no place in the live budget.
  const allThreadIds = useMemo(
    () => [...new Set(desktops.flatMap((entry) => entry.panes.map((pane) => pane.threadId)))],
    [desktops],
  );
  const missingThreadIds = useInfinityMissingThreadIds(allThreadIds);
  const runnablePanes = useMemo(() => {
    if (missingThreadIds.length === 0) return desktop.panes;
    const missing = new Set<string>(missingThreadIds);
    return desktop.panes.filter((pane) => !missing.has(pane.threadId));
  }, [desktop.panes, missingThreadIds]);
  const committed = camera?.committed ?? null;
  const livePaneIds = useMemo(
    () =>
      committed && metrics
        ? selectInfinityLivePaneIds({
            panes: runnablePanes,
            focusedPaneId: desktop.focusedPaneId,
            camera: committed,
            metrics,
            forcedPaneId: activeFullScreen?.paneId ?? null,
          })
        : new Set<string>(),
    // `paneWidth`: wider panes show less of their neighbours.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [activeFullScreen?.paneId, committed, desktop.focusedPaneId, metrics, paneWidth, runnablePanes],
  );
  // The root route leases a detail stream per mounted chat: without it a pane's transcript
  // never syncs and stays on the loading state. Before releasing a demoted thread, snapshot its
  // recent messages so immediate byte-budget eviction never blanks its static copy.
  const previousLiveThreadIdsRef = useRef<readonly ThreadId[]>([]);
  useEffect(() => {
    const threadIds = desktop.panes
      .filter((pane) => livePaneIds.has(pane.id))
      .map((pane) => pane.threadId);
    const nextSet = new Set(threadIds);
    for (const previousId of previousLiveThreadIdsRef.current) {
      if (!nextSet.has(previousId)) rememberInfinityRecentMessages(previousId);
    }
    previousLiveThreadIdsRef.current = threadIds;
    useInfinityStore.getState().setLiveThreadIds(threadIds);
  }, [desktop.panes, livePaneIds]);
  useEffect(
    () => () => {
      for (const previousId of previousLiveThreadIdsRef.current) {
        rememberInfinityRecentMessages(previousId);
      }
      previousLiveThreadIdsRef.current = [];
      useInfinityStore.getState().setLiveThreadIds([]);
    },
    [],
  );
  const greek = committed ? committed.zoom < INFINITY_GREEK_BELOW_ZOOM : false;
  const chatsScroll = committed ? committed.zoom >= INFINITY_CHAT_WHEEL_MIN_ZOOM : true;
  // The panes show the focus and the live set a beat behind: the camera glides off the urgent
  // render (cheap, the panes' props unchanged) while React re-renders the chats that gain or
  // lose the focus, and mounts the ones that went live, in an interruptible background
  // render. Switching the selected pane no longer waits on those chats, nor stutters as the
  // glide lands. Focus requests made meanwhile are kept until the composer mounts.
  const paneFocusId = useDeferredValue(desktop.focusedPaneId);
  const deferredLivePaneIds = useDeferredValue(livePaneIds);
  // Mounting all four ChatViews in the same frame can stall a slide.
  const [desktopSlideActive, setDesktopSlideActive] = useState(false);
  const [promotedLivePaneIds, setPromotedLivePaneIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const immediatePaneId = activeFullScreen?.paneId ?? paneFocusId;
  const targets = useStableValue(deferredLivePaneIds, setsEqual<string>);
  const paneLiveIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of targets) {
      if (promotedLivePaneIds.has(id) || id === immediatePaneId) next.add(id);
    }
    return next.size === targets.size ? targets : next;
  }, [targets, immediatePaneId, promotedLivePaneIds]);
  const lastPromotion = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (desktopSlideActive) return;
    const nextId = Array.from(targets).find((id) => !paneLiveIds.has(id));
    if (nextId === undefined) {
      lastPromotion.current = targets;
      if (!setsEqual(promotedLivePaneIds, targets)) {
        startTransition(() => setPromotedLivePaneIds(targets));
      }
      return;
    }
    const promote = () => {
      lastPromotion.current = targets;
      startTransition(() => setPromotedLivePaneIds(new Set(paneLiveIds).add(nextId)));
    };
    if (lastPromotion.current !== targets && !prefersReducedMotion()) {
      const timer = window.setTimeout(promote, 60);
      return () => window.clearTimeout(timer);
    }
    const frame = window.requestAnimationFrame(promote);
    return () => window.cancelAnimationFrame(frame);
  }, [targets, desktopSlideActive, paneLiveIds, promotedLivePaneIds]);

  // Inside the world layer, `translate(-camera / zoom) scale(1 / zoom)` cancels the camera:
  // the pane covers the canvas 1:1 and lays its chat out at full width.
  const fullScreenFrame = useMemo<InfinityFullScreenFrame | null>(
    () =>
      activeFullScreen && committed && metrics
        ? {
            left: -committed.x / committed.zoom,
            top: -committed.y / committed.zoom,
            width: metrics.width,
            height: metrics.height,
            scale: 1 / committed.zoom,
          }
        : null,
    [activeFullScreen, committed, metrics],
  );

  const cancelDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cancelDrag.current?.(), [desktop.id, activeFullScreen]);
  const [drag, setDrag] = useState<readonly PaneDrag[] | null>(null);
  const selectedPaneIds = useInfinitySelectionStore((state) => state.paneIds);
  const [newThreadPending, setNewThreadPending] = useState(false);

  // Handlers read the latest state through a ref, so they stay one identity and the memoized
  // panes (and their chats) do not re-render when the camera or another pane changes.
  const latest = useRef({
    desktop,
    camera,
    metrics,
    fullScreen: activeFullScreen,
    livePaneIds,
  });
  useLayoutEffect(() => {
    latest.current = { desktop, camera, metrics, fullScreen: activeFullScreen, livePaneIds };
  });

  const focusViewport = useCallback(() => {
    viewportRef.current?.focus({ preventScroll: true });
  }, []);

  const exitFullScreen = useCallback(() => {
    if (!latest.current.fullScreen) return false;
    // The camera never moved: the canvas is exactly where full screen was entered from.
    setFullScreen(null);
    focusViewport();
    return true;
  }, [focusViewport]);

  // Typing mode for a pane that is not live yet: its composer takes the caret once it is.
  const pendingTypingPaneId = useRef<string | null>(null);
  // Between asking for the caret (Enter, a new pane, a press on a static composer) and the
  // caret landing, the keyboard still sits on the canvas: keys typed then are text for that
  // composer, never canvas commands. `threadId` is null while a new chat is still created.
  const typingWindow = useRef<{ until: number; threadId: ThreadId | null; text: string } | null>(
    null,
  );
  const openTypingWindow = useCallback((threadId: ThreadId | null, durationMs: number) => {
    const text = typingWindow.current?.text ?? "";
    typingWindow.current = { until: performance.now() + durationMs, threadId, text: "" };
    if (threadId && text) appendToDraft(threadId, text);
  }, []);
  const requestTyping = useCallback(
    (paneId: string, knownThreadId?: ThreadId) => {
      const current = latest.current;
      const pane = current.desktop.panes.find((entry) => entry.id === paneId);
      openTypingWindow(knownThreadId ?? pane?.threadId ?? null, TYPING_WINDOW_MS);
      if (pane && current.livePaneIds.has(paneId)) {
        pendingTypingPaneId.current = null;
        requestComposerFocus(pane.threadId);
        return;
      }
      // Not live yet, or a pane added since the last render: the effect below finishes it.
      pendingTypingPaneId.current = paneId;
    },
    [openTypingWindow],
  );
  /** Canvas mode: no composer (live yet or not) takes the caret on its own after this. */
  const leaveTyping = useCallback(() => {
    pendingTypingPaneId.current = null;
    typingWindow.current = null;
    cancelPendingComposerFocus();
  }, []);
  useEffect(() => {
    // The caret landed in a composer: the keyboard is the composer's again.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (
        typingWindow.current &&
        target instanceof HTMLElement &&
        rootRef.current?.contains(target) &&
        (target.isContentEditable || target.closest("input, textarea"))
      ) {
        typingWindow.current = null;
      }
    };
    window.addEventListener("focusin", onFocusIn, true);
    return () => window.removeEventListener("focusin", onFocusIn, true);
  }, []);
  useEffect(() => {
    const paneId = pendingTypingPaneId.current;
    if (!paneId || !livePaneIds.has(paneId)) return;
    pendingTypingPaneId.current = null;
    const pane = desktop.panes.find((entry) => entry.id === paneId);
    if (pane) requestComposerFocus(pane.threadId);
  }, [desktop.panes, livePaneIds]);

  const inspectorHandle = useRef<InfinityInspectorHandle | null>(null);
  const pendingDockAction = useRef<{ threadId: ThreadId; action: InfinityDockAction } | null>(null);
  useLayoutEffect(() => {
    return () => {
      pendingTypingPaneId.current = null;
      typingWindow.current = null;
      pendingDockAction.current = null;
    };
  }, [desktop.id]);
  const inspectorOpen = desktop.inspectorOpen ?? false;
  const focusedThreadId =
    desktop.panes.find((pane) => pane.id === desktop.focusedPaneId)?.threadId ?? null;
  // The root route leases the inspected thread (and its side-chat tab) while it shows.
  useEffect(() => {
    useInfinityStore.getState().setInspectedThreadId(inspectorOpen ? focusedThreadId : null);
  }, [focusedThreadId, inspectorOpen]);
  useEffect(() => () => useInfinityStore.getState().setInspectedThreadId(null), []);

  const [connectFrom, setConnectFrom] = useState<InfinityPaneModel | null>(null);
  const connectedPaneId = useRef<string | null>(null);
  const handlers = useMemo<InfinityPaneHandlers>(() => {
    const store = () => useInfinityStore.getState();
    return {
      focus: (paneId) => store().setFocusedPane(latest.current.desktop.id, paneId),
      toggleSelected: (paneId) => {
        leaveTyping();
        focusViewport();
        toggleInfinityPaneSelection(paneId);
      },
      close: (paneId) => {
        const current = latest.current;
        if (current.fullScreen?.paneId === paneId) setFullScreen(null);
        // Takes the pane off the desktop only (the chat is never archived or deleted), with
        // an Undo toast.
        closeInfinityPane(current.desktop.id, paneId);
      },
      toggleFullScreen: (paneId) => {
        const current = latest.current;
        if (current.fullScreen?.paneId === paneId) {
          exitFullScreen();
          return;
        }
        const pane = current.desktop.panes.find((entry) => entry.id === paneId);
        if (!pane || !current.camera) return;
        store().setFocusedPane(current.desktop.id, paneId);
        clearInfinitySelection();
        // A wheel gesture or animation still moving the camera ends here, so the pane is
        // placed against the camera that stays put while it is full screen.
        current.camera.settle();
        setFullScreen({ desktopId: current.desktop.id, paneId });
      },
      connect: (paneId) => {
        const pane = latest.current.desktop.panes.find((entry) => entry.id === paneId);
        if (pane) setConnectFrom(pane);
      },
      type: (paneId) => {
        const current = latest.current;
        const pane = current.desktop.panes.find((entry) => entry.id === paneId);
        if (!pane || !current.camera) return;
        store().setFocusedPane(current.desktop.id, paneId);
        // A pane too small to type in, or partly off screen, comes into view first.
        if (!current.fullScreen) current.camera.revealForTyping(pane);
        requestTyping(paneId);
      },
      dock: (paneId, action) => {
        const current = latest.current;
        const pane = current.desktop.panes.find((entry) => entry.id === paneId);
        if (!pane) return;
        const focusedAlready = current.desktop.focusedPaneId === paneId;
        if (!focusedAlready) {
          // The pane becomes the selection; the camera moves only to keep it in view.
          store().setFocusedPane(current.desktop.id, paneId);
          if (!current.fullScreen) current.camera?.keepInView(pane);
        }
        // The side-panel button on another pane brings the inspector to it, open.
        const resolved = action === "toggle-panel" && !focusedAlready ? "open-panel" : action;
        const inspector = inspectorHandle.current;
        if (focusedAlready && inspector?.threadId === pane.threadId) {
          inspector.run(resolved);
          return;
        }
        // Runs once the inspector shows the newly focused pane's thread.
        pendingDockAction.current = { threadId: pane.threadId, action: resolved };
      },
      openThread: (threadId) => {
        const state = store();
        // Its pane, on the active desktop first, then on the others.
        const desktopsInOrder = [
          ...state.desktops.filter((entry) => entry.id === state.activeDesktopId),
          ...state.desktops.filter((entry) => entry.id !== state.activeDesktopId),
        ];
        for (const entry of desktopsInOrder) {
          const found = entry.panes.find((candidate) => candidate.threadId === threadId);
          if (!found) continue;
          if (state.activeDesktopId !== entry.id) state.setActiveDesktop(entry.id);
          state.setFocusedPane(entry.id, found.id);
          state.requestReveal(entry.id, found.id, "show");
          return;
        }
        // Else a new pane right of this one, focused and shown (an undoable add).
        openThreadInInfinity(threadId, state.activeDesktopId);
      },
      startDrag: (paneId, event: ReactPointerEvent<HTMLElement>, immediate) => {
        if (event.button !== 0) return;
        const current = latest.current;
        if (current.fullScreen) return;
        const pane = current.desktop.panes.find((entry) => entry.id === paneId);
        const cameraApi = current.camera;
        const viewport = viewportRef.current;
        if (!pane || !cameraApi || !viewport) return;
        const panes = current.desktop.panes;
        // A selected pane takes the others with it.
        const selection = useInfinitySelectionStore.getState().paneIds;
        const grouped = selection.size > 1 && selection.has(paneId);
        const moving = grouped ? panes.filter((entry) => selection.has(entry.id)) : [pane];
        const movingIds = new Set(moving.map((entry) => entry.id));
        // Panes out of view have no element: they only land.
        const dragged = moving.flatMap((entry) => {
          const element = viewport.querySelector<HTMLElement>(
            `[data-infinity-pane="${CSS.escape(entry.id)}"]`,
          );
          return element ? [{ pane: entry, element }] : [];
        });
        if (dragged.length === 0) return;
        if (cancelDrag.current) return;
        if (immediate) event.preventDefault();
        const desktopId = current.desktop.id;
        const startX = event.clientX;
        const startY = event.clientY;
        // One screen px is 1 / zoom world px: the pane follows the pointer at any zoom.
        const zoom = cameraApi.live.get().zoom;
        let dragging = false;
        let travelled = false;
        let shift: InfinityCell = { col: 0, row: 0 };
        const showLanding = () =>
          setDrag(
            moving.map((entry) => ({ paneId: entry.id, cell: offsetInfinityCell(entry, shift) })),
          );
        const previousUserSelect = document.body.style.userSelect;
        const begin = () => {
          dragging = true;
          cameraApi.setPanning(true);
          document.body.style.userSelect = "none";
          for (const { element } of dragged) {
            element.style.zIndex = "10";
            element.style.willChange = "transform";
          }
          showLanding();
        };
        let lastDx = 0;
        let lastDy = 0;
        const move = (moveEvent: PointerEvent) => {
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          lastDx = dx;
          lastDy = dy;
          if (Math.hypot(dx, dy) >= DRAG_SLOP_PX) travelled = true;
          if (!dragging) {
            if (!travelled) return;
            begin();
          }
          noteCanvasMotion();
          const transform = `translate(${dx / zoom}px, ${dy / zoom}px)`;
          for (const { element } of dragged) element.style.transform = transform;
          const snapped = snapInfinityCell(
            pane.col * infinityPitchX() + dx / zoom,
            pane.row * INFINITY_PITCH_Y + dy / zoom,
          );
          const next = nearestFreeInfinityOffset(panes, movingIds, {
            col: snapped.col - pane.col,
            row: snapped.row - pane.row,
          });
          if (!sameInfinityCell(next, shift)) {
            shift = next;
            showLanding();
          }
        };
        const finish = (commit: boolean) => {
          cancelDrag.current = null;
          stopFollowing();
          stopEscape();
          // A plain click on a selected pane leaves it alone selected.
          if (commit && grouped && !travelled) clearInfinitySelection();
          if (!dragging) return;
          dragging = false;
          document.body.style.userSelect = previousUserSelect;
          cameraApi.setPanning(false);
          setDrag(null);
          // Where the pointer left the panes, from their cells (world px).
          const offset = { x: lastDx / zoom, y: lastDy / zoom };
          if (commit && (shift.col !== 0 || shift.row !== 0)) {
            // Spring into the new cells once rendered there (see the drop effect).
            pendingDrop.current = dragged.map((entry) => ({
              paneId: entry.pane.id,
              element: entry.element,
              x: entry.pane.col * infinityPitchX() + offset.x,
              y: entry.pane.row * INFINITY_PITCH_Y + offset.y,
            }));
            if (grouped) store().movePanes(desktopId, movingIds, shift);
            else store().movePane(desktopId, paneId, offsetInfinityCell(pane, shift));
            return;
          }
          // Esc, or dropped on their own cells: back home.
          for (const { element } of dragged) {
            springInfinityPaneHome(element, offset, prefersReducedMotion());
          }
        };
        if (immediate) begin();
        // Captured on the canvas: a release over the inspector's browser or any embedded
        // frame still ends the drag, and another pointer never moves this pane.
        const stopFollowing = followPointer(viewport, event.pointerId, {
          move,
          end: (released) => finish(released),
        });
        cancelDrag.current = () => finish(false);
        const stopEscape = cancelOnEscape(
          () => dragging,
          () => finish(false),
        );
      },
    };
  }, [exitFullScreen, focusViewport, leaveTyping, requestTyping]);

  /** Focuses a pane and centres it at the zoom the camera has (arrows, N, 1…9). */
  const focusAndCentre = useCallback((pane: InfinityPaneModel | null) => {
    const current = latest.current;
    if (!pane || !current.camera) return;
    useInfinityStore.getState().setFocusedPane(current.desktop.id, pane.id);
    current.camera.centre(pane);
  }, []);

  const { handleNewThread } = useHandleNewThread();
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const newThreadPendingRef = useRef(false);
  /**
   * A new pane (⌘N, the dock's New chat), with the caret in its composer; with `firstMessage`
   * (the dock's field on an empty desktop), that message is its chat's first, sent at once.
   */
  const onNewThread = async (firstMessage?: string) => {
    if (newThreadPendingRef.current) return;
    newThreadPendingRef.current = true;
    setNewThreadPending(true);
    // The caret goes to the new pane's composer: keys typed meanwhile are kept for it.
    if (firstMessage === undefined) openTypingWindow(null, NEW_THREAD_TYPING_WINDOW_MS);
    const opening = typingWindow.current;
    const startDesktop = latest.current.desktop;
    try {
      // The focused pane's project, like a new thread from its header; else a home chat.
      const focused =
        startDesktop.panes.find((pane) => pane.id === startDesktop.focusedPaneId) ?? null;
      const focusedProjectId: ProjectId | null = focused
        ? (useStore.getState().threadShellById?.[focused.threadId]?.projectId ??
          useComposerDraftStore.getState().draftThreadsByThreadId[focused.threadId]?.projectId ??
          null)
        : null;
      const projectId =
        focusedProjectId ?? (await ensureHomeChatProject({ homeDir, chatWorkspaceRoot }));
      if (!projectId) {
        typingWindow.current = null;
        toastManager.add({ type: "error", title: t("chat:unableToPrepareANewChat") });
        return;
      }
      // A draft of its own (the project's draft slot stays as it is), without leaving the canvas.
      const threadId = await handleNewThread(
        projectId,
        { fresh: true },
        { deferNavigation: true, standalone: true },
      );
      if (!threadId) {
        typingWindow.current = null;
        return;
      }
      // The first free cell right of the focused pane (under it when stacked); it takes focus.
      const { desktopId, paneId } = useInfinityStore
        .getState()
        .addThreadPane(threadId, startDesktop.id);
      const pane = useInfinityStore
        .getState()
        .desktops.find((entry) => entry.id === desktopId)
        ?.panes.find((entry) => entry.id === paneId);
      if (
        !pane ||
        useInfinityStore.getState().activeDesktopId !== desktopId ||
        !viewportRef.current
      ) {
        // Never send later from a different surface. Preserve text as an unsent draft.
        const buffered = firstMessage ?? opening?.text;
        if (buffered) appendToDraft(threadId, buffered);
        return;
      }
      setFullScreen(null);
      latest.current.camera?.revealNewPane(pane);
      if (firstMessage !== undefined)
        requestComposerAction({
          threadId,
          paneScopeId: infinityPaneScopeId(desktopId, paneId),
          action: { kind: "send", text: firstMessage },
        });
      else if (typingWindow.current === opening) requestTyping(paneId, threadId);
      else if (opening?.text) appendToDraft(threadId, opening.text);
    } catch {
      if (typingWindow.current === opening) typingWindow.current = null;
      toastManager.add({ type: "error", title: t("chat:unableToPrepareANewChat") });
    } finally {
      newThreadPendingRef.current = false;
      setNewThreadPending(false);
    }
  };
  const newThreadRef = useRef(onNewThread);
  useLayoutEffect(() => {
    newThreadRef.current = onNewThread;
  });

  // Panes whose chat was deleted leave every desktop.
  const deletedThreadIdsById = useStore((state) => state.deletedThreadIdsById);
  useEffect(() => {
    if (!deletedThreadIdsById) return;
    const store = useInfinityStore.getState();
    for (const candidate of store.desktops.flatMap((entry) => entry.panes)) {
      if (deletedThreadIdsById[candidate.threadId] !== undefined) {
        store.removeThread(candidate.threadId as ThreadId);
        forgetInfinityRememberedMessages(candidate.threadId);
      }
    }
  }, [deletedThreadIdsById]);
  // A deletion seen while the canvas was closed (or missed between snapshots): once the
  // threads have arrived, a pane whose chat is still gone after a short grace (a draft being
  // promoted is gone for a moment) leaves every desktop.
  useEffect(() => {
    if (missingThreadIds.length === 0) return;
    const timer = window.setTimeout(() => {
      const store = useInfinityStore.getState();
      for (const threadId of missingThreadIds) {
        store.removeThread(threadId);
        forgetInfinityRememberedMessages(threadId);
      }
    }, MISSING_THREAD_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [missingThreadIds]);

  // "Open in Infinity": the pane (new or already there) comes into view once the canvas has
  // a size, the way a new pane does.
  const revealRequest = useInfinityStore((state) => state.revealRequest);
  useEffect(() => {
    if (!revealRequest || revealRequest.desktopId !== desktop.id || !camera || !metrics) return;
    useInfinityStore.getState().clearRevealRequest(revealRequest.nonce);
    const pane = desktop.panes.find((entry) => entry.id === revealRequest.paneId);
    if (!pane) return;
    setFullScreen(null);
    // Centered mode keeps the focused pane in the middle: the pane shown becomes it.
    if (useInfinityStore.getState().centered) {
      useInfinityStore.getState().setFocusedPane(desktop.id, pane.id);
      camera.centre(pane);
      return;
    }
    // After an undo or a tidy-up the camera moves the least that shows the pane; a pane opened
    // or jumped to that is out of view comes to the middle, the way a new one does.
    if (
      revealRequest.mode === "keep" ||
      infinityCellVisibleShare(camera.live.get(), metrics, pane) > 0
    ) {
      camera.keepInView(pane);
    } else {
      camera.revealNewPane(pane);
    }
  }, [camera, desktop.id, desktop.panes, metrics, revealRequest]);

  const pendingDrop = useRef<
    | {
        paneId: string;
        element: HTMLElement;
        /** Where it was let go, world px (its top-left). */
        x: number;
        y: number;
      }[]
    | null
  >(null);
  useLayoutEffect(() => {
    const drops = pendingDrop.current;
    if (!drops) return;
    pendingDrop.current = null;
    for (const drop of drops) {
      const pane = desktop.panes.find((entry) => entry.id === drop.paneId);
      if (!pane) continue;
      springInfinityPaneHome(
        drop.element,
        { x: drop.x - pane.col * infinityPitchX(), y: drop.y - pane.row * INFINITY_PITCH_Y },
        prefersReducedMotion(),
      );
    }
  }, [desktop.panes]);

  const arrangeNonce = useInfinityStore((state) => state.arrangeNonce);
  const previousCells = useRef<{ desktopId: string; cells: Map<string, InfinityCell> } | null>(
    null,
  );
  const seenArrangeNonce = useRef(arrangeNonce);
  useLayoutEffect(() => {
    const before = previousCells.current;
    previousCells.current = {
      desktopId: desktop.id,
      cells: new Map(desktop.panes.map((pane) => [pane.id, { col: pane.col, row: pane.row }])),
    };
    if (seenArrangeNonce.current === arrangeNonce) return;
    seenArrangeNonce.current = arrangeNonce;
    const world = worldRef.current;
    if (!before || before.desktopId !== desktop.id || !world || prefersReducedMotion()) return;
    for (const pane of desktop.panes) {
      const from = before.cells.get(pane.id);
      if (!from || sameInfinityCell(from, pane)) continue;
      const element = world.querySelector<HTMLElement>(
        `[data-infinity-pane="${CSS.escape(pane.id)}"]:not([data-infinity-full-screen])`,
      );
      // From where it was (an offset in world px, the layer scales it) to its new cell.
      element?.animate(
        [
          {
            transform: `translate(${(from.col - pane.col) * infinityPitchX()}px, ${(from.row - pane.row) * INFINITY_PITCH_Y}px)`,
          },
          { transform: "translate(0, 0)" },
        ],
        { duration: DISCLOSURE_TRANSITION_MS, easing: CANVAS_MOTION_EASING },
      );
    }
  }, [arrangeNonce, desktop.id, desktop.panes]);

  // The outgoing desktop is copied the moment the switch is asked for (the store notifies
  // before React renders the incoming one), then slides out as the new one slides in.
  const previousDesktopIndex = useRef<number | null>(null);
  const outgoingDesktop = useRef<HTMLElement | null>(null);
  const stopDesktopSlide = useRef<(() => void) | null>(null);
  useEffect(() => {
    const unsubscribe = useInfinityStore.subscribe((state, previous) => {
      if (state.activeDesktopId === previous.activeDesktopId) return;
      const layer = slideRef.current;
      if (!layer?.parentElement) return;
      stopDesktopSlide.current?.();
      // Two switches can arrive before React commits the first destination.
      if (
        state.activeDesktopId === latest.current.desktop.id ||
        state.desktops.findIndex((item) => item.id === state.activeDesktopId) ===
          previousDesktopIndex.current
      ) {
        outgoingDesktop.current?.remove();
        outgoingDesktop.current = null;
        takeNextInfinityDesktopSlideVelocity();
        setDesktopSlideActive(false);
        return;
      }
      if (outgoingDesktop.current) return;
      const viewportRect = viewportRef.current?.getBoundingClientRect() ?? null;
      outgoingDesktop.current = snapshotInfinityDesktopLayer(layer, viewportRect);
      if (!prefersReducedMotion() && (viewportRef.current?.clientWidth ?? 0) > 0) {
        setDesktopSlideActive(true);
      }
    });
    return () => {
      unsubscribe();
      stopDesktopSlide.current?.();
      outgoingDesktop.current?.remove();
    };
  }, []);
  const desktopIndex = desktops.findIndex((entry) => entry.id === desktop.id);
  useLayoutEffect(() => {
    const previous = previousDesktopIndex.current;
    previousDesktopIndex.current = desktopIndex;
    const outgoing = outgoingDesktop.current;
    outgoingDesktop.current = null;
    const element = slideRef.current;
    const velocity = takeNextInfinityDesktopSlideVelocity();
    if (previous === null || previous === desktopIndex || !element || !outgoing) {
      outgoing?.remove();
      if (!stopDesktopSlide.current) setDesktopSlideActive(false);
      return;
    }
    const reducedMotion = prefersReducedMotion();
    const stop = runInfinityDesktopSlide({
      onFinish: () => {
        stopDesktopSlide.current = null;
        setDesktopSlideActive(false);
      },
      incoming: element,
      outgoing,
      direction: desktopIndex > previous ? 1 : -1,
      width: viewportRef.current?.clientWidth ?? 0,
      velocity,
      reducedMotion,
    });
    stopDesktopSlide.current = stop;
  }, [desktop.id, desktopIndex]);

  const [searchOpen, setSearchOpen] = useState(false);
  /** Switches desktop if need be, focuses the pane and brings it into view, in canvas mode. */
  const jumpToPane = useCallback(
    (desktopId: string, paneId: string) => {
      const store = useInfinityStore.getState();
      if (store.activeDesktopId !== desktopId) store.setActiveDesktop(desktopId);
      store.setFocusedPane(desktopId, paneId);
      store.requestReveal(desktopId, paneId, "show");
      leaveTyping();
      focusViewport();
    },
    [focusViewport, leaveTyping],
  );

  /**
   * The dock's field: through the pane's own composer. A pane off screen has no chat mounted to
   * take it, so it comes into view first (and the message is sent once its chat is there).
   */
  const actFromDock = useCallback((paneId: string, threadId: ThreadId, text?: string) => {
    const { desktop: current, livePaneIds: live } = latest.current;
    const accepted = requestComposerAction({
      threadId,
      paneScopeId: infinityPaneScopeId(current.id, paneId),
      action: text === undefined ? { kind: "interrupt" } : { kind: "send", text },
    });
    if (!live.has(paneId)) useInfinityStore.getState().requestReveal(current.id, paneId, "show");
    return accepted;
  }, []);

  const [spaceHeld, setSpaceHeld] = useState(false);
  const enterHeld = useRef(false);
  useEffect(
    () =>
      // The app's shortcuts see every key first; the canvas keeps the presses it handles.
      claimShortcuts((event) => {
        const context = keyContext();
        return context
          ? canvasCommandFor(event, context, latest.current.fullScreen !== null) !== null
          : false;
      }),
    [keyContext],
  );
  useEffect(() => {
    // Keys follow the last press: in the inspector they are its own even when that press left
    // focus on the page; a press anywhere else gives them back to the canvas.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      // The inspector is the row's dock (its sidebar wrapper); the route's top bar is not it.
      const inspector = rowRef.current?.querySelector(":scope > [data-slot='sidebar-wrapper']");
      inspectorEngaged.current = Boolean(target && inspector?.contains(target));
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, []);
  useEffect(() => {
    // A three-finger swipe (macOS desktop app, when the Trackpad settings send it): the
    // previous (left) or next (right) desktop, in either mode, never from full screen.
    const subscribe =
      typeof window === "undefined" ? undefined : window.desktopBridge?.onWindowSwipe;
    if (typeof subscribe !== "function") return;
    return subscribe((direction) => {
      if (latest.current.fullScreen || canvasOverlayOpen()) return;
      const state = useInfinityStore.getState();
      const next = adjacentInfinityDesktopId(state, direction === "left" ? -1 : 1);
      if (next) state.setActiveDesktop(next);
    });
  }, []);
  useEffect(() => {
    // Next/previous desktop reuse the Space switcher's commands (⌘⌥←/→ by default) and New
    // thread (⌘N) opens a pane here while the canvas is open; capture runs before the
    // sidebar's handler, which skips a handled event.
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isShortcutDispatchSuspended() || isImeComposingKeyEvent(event))
        return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: isTerminalFocused(), terminalOpen: false },
      });
      if (!command || canvasOverlayOpen()) return;
      if (command === "chat.new") {
        event.preventDefault();
        event.stopPropagation();
        void newThreadRef.current();
        return;
      }
      if (command === "chat.attention.next") {
        // The next pane needing attention after the focused one, here and then on the other
        // desktops; with none, the canvas stays (the sidebar would open a chat elsewhere).
        event.preventDefault();
        event.stopPropagation();
        const next = nextInfinityAttentionPane(
          useInfinityStore.getState(),
          readInfinityNeedsAttention,
        );
        if (next) jumpToPane(next.desktopId, next.pane.id);
        return;
      }
      if (command !== "space.next" && command !== "space.previous") return;
      event.preventDefault();
      event.stopPropagation();
      const state = useInfinityStore.getState();
      const next = adjacentInfinityDesktopId(state, command === "space.next" ? 1 : -1);
      if (next) state.setActiveDesktop(next);
    };
    /** Acts on Esc once the event has run its course: whoever took it keeps it. */
    const afterEscape = (event: KeyboardEvent, action: () => void) => {
      const overlayOpen = canvasOverlayOpen();
      window.setTimeout(() => {
        if (!event.defaultPrevented && !overlayOpen) action();
      }, 0);
    };
    const run = (command: InfinityKeyCommand, event: KeyboardEvent) => {
      const current = latest.current;
      const cameraApi = current.camera;
      if (!cameraApi) return;
      const panes = current.desktop.panes;
      const focusedPaneId = current.desktop.focusedPaneId;
      const focused = panes.find((pane) => pane.id === focusedPaneId) ?? null;
      switch (command.id) {
        case "hold-space":
          if (!event.repeat) setSpaceHeld(true);
          return;
        case "focus-direction":
          return focusAndCentre(
            infinityPaneInDirection(panes, focusedPaneId, command.dCol, command.dRow),
          );
        case "cycle":
          return focusAndCentre(cycleInfinityPane(panes, focusedPaneId, command.step));
        case "focus-index":
          return focusAndCentre(infinityPanesInReadingOrder(panes)[command.index] ?? null);
        case "centre":
          if (focused) cameraApi.centre(focused);
          return;
        case "fit-all":
          return cameraApi.fitAll();
        case "zoom-to-pane":
          if (focused) cameraApi.zoomToPane(focused);
          return;
        case "actual-size":
          return cameraApi.zoomTo(1);
        case "zoom-step":
          return cameraApi.zoomStep(command.direction);
        case "toggle-full-screen":
          if (focused) handlers.toggleFullScreen(focused.id);
          return;
        case "type":
          if (focused) handlers.type(focused.id);
          return;
        // The step brings what it changed back into view (a reveal request).
        case "undo":
          useInfinityStore.getState().undo();
          return;
        case "redo":
          useInfinityStore.getState().redo();
          return;
        case "search":
          setSearchOpen(true);
          return;
        case "help":
          requestShortcutsDialog();
          return;
        case "toggle-centered": {
          const store = useInfinityStore.getState();
          store.setCentered(!store.centered);
          return;
        }
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isShortcutDispatchSuspended()) return;
      // An input method's keys (Esc cancelling a CJK composition included) are its own.
      if (isImeComposingKeyEvent(event)) return;
      const context = keyContext();
      if (!context) return;
      const current = latest.current;
      const pendingTyping = typingWindow.current;
      if (pendingTyping && performance.now() > pendingTyping.until) typingWindow.current = null;
      if (event.key === "Escape") {
        const scope = infinityKeyScope(event, context);
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (scope === "typing" && target?.closest("[data-infinity-pane]")) {
          // Typing mode -> canvas mode, unless a popup, a suggestion list or the composer
          // itself used this Esc.
          afterEscape(event, () => {
            const active = document.activeElement;
            if (!(active instanceof HTMLElement) || !target.contains(active)) return;
            leaveTyping();
            active.blur();
            focusViewport();
          });
          return;
        }
        if (scope !== "canvas") return;
        // Canvas mode, also when a composer just lost the caret to a remount (a new chat's
        // first send): a focus it still owes is called off, and the canvas has the keys.
        afterEscape(event, () => {
          if (clearInfinitySelection()) return;
          leaveTyping();
          if (!exitFullScreen()) focusViewport();
        });
        return;
      }
      const typing = typingWindow.current;
      if (typing && infinityKeyScope(event, context) === "canvas") {
        // The caret is on its way: a typed character goes to that composer's draft, and no
        // canvas key runs (or calls the typing off) meanwhile.
        if (isTypedCharacter(event)) {
          event.preventDefault();
          if (typing.threadId) appendToDraft(typing.threadId, event.key);
          else typing.text += event.key;
          return;
        }
        if (canvasCommandFor(event, context, current.fullScreen !== null)) event.preventDefault();
        return;
      }
      const command = canvasCommandFor(event, context, current.fullScreen !== null);
      if (!command) return;
      event.preventDefault();
      // Held down, only moving between panes repeats; F, Enter, C, the zooms act once.
      if (event.repeat && command.id !== "focus-direction" && command.id !== "cycle") return;
      if (command.id === "type") enterHeld.current = true;
      // Any canvas key but Enter means the canvas: no composer takes the caret back later.
      if (command.id !== "type") leaveTyping();
      run(command, event);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") setSpaceHeld(false);
      if (event.key === "Enter") enterHeld.current = false;
    };
    // Enter held on the canvas: its repeats must not reach the composer it just opened.
    const onRepeatCapture = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.repeat && enterHeld.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onBlur = () => {
      setSpaceHeld(false);
      enterHeld.current = false;
    };
    window.addEventListener("keydown", onShortcut, { capture: true });
    window.addEventListener("keydown", onRepeatCapture, { capture: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onShortcut, { capture: true });
      window.removeEventListener("keydown", onRepeatCapture, { capture: true });
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    exitFullScreen,
    focusAndCentre,
    focusViewport,
    handlers,
    jumpToPane,
    keyContext,
    keybindings,
    leaveTyping,
  ]);

  const pannedRef = useRef(false);
  const beginPan = (event: ReactPointerEvent<HTMLElement>) => {
    const cameraApi = latest.current.camera;
    const viewport = viewportRef.current;
    if (!cameraApi || !viewport || latest.current.fullScreen || cancelDrag.current) return;
    event.preventDefault();
    event.stopPropagation();
    // A free pan: Centered mode turns off.
    cameraApi.freePan();
    const startX = event.clientX;
    const startY = event.clientY;
    const view = cameraApi.live.get();
    // Captured on the canvas itself (the Space overlay may go away mid-drag): the pan holds
    // over panes, the controls, embedded frames and outside the canvas, for this pointer only.
    viewport.dataset.gesture = "pan";
    pannedRef.current = false;
    cameraApi.setPanning(true);
    const end = () => {
      cancelDrag.current = null;
      delete viewport.dataset.gesture;
      cameraApi.setPanning(false);
      cameraApi.live.commit();
    };
    const stop = followPointer(viewport, event.pointerId, {
      move: (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (Math.hypot(dx, dy) >= PAN_SLOP_PX) pannedRef.current = true;
        cameraApi.live.preview({ ...view, x: view.x + dx, y: view.y + dy });
      },
      end,
    });
    cancelDrag.current = () => {
      stop();
      end();
    };
  };

  const beginMarquee = (event: ReactPointerEvent<HTMLElement>) => {
    const cameraApi = latest.current.camera;
    const viewport = viewportRef.current;
    if (!cameraApi || !viewport || latest.current.fullScreen || cancelDrag.current) return;
    event.preventDefault();
    cancelDrag.current = startInfinityMarquee({
      viewport,
      press: event,
      camera: cameraApi,
      onEnd: () => {
        cancelDrag.current = null;
      },
    });
  };

  // Orchestration children: a line from each parent's pane to its child's, under the panes.
  const parentThreadIdsSelector = useMemo(
    () =>
      createInfinityListSelector("sidebarThreadSummaryById", (summaries) =>
        desktop.panes.map((pane) => {
          const summary = summaries[pane.threadId];
          return summary ? infinityParentThreadId(summary) : null;
        }),
      ),
    [desktop.panes],
  );
  const parentThreadIds = useStore(parentThreadIdsSelector);
  const connectors = useMemo(() => {
    const parentOf = new Map(
      desktop.panes.map((pane, index) => [pane.threadId as string, parentThreadIds[index]]),
    );
    return infinityChildConnectors(desktop.panes, (threadId) => parentOf.get(threadId) ?? null);
    // `paneWidth`: the connectors run between the panes' edges.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop.panes, paneWidth, parentThreadIds]);

  const isEmpty = desktop.panes.length === 0;
  // The minimap sits in the corner beside the dock, only with enough panes.
  const minimapShown =
    !activeFullScreen && desktop.panes.length >= INFINITY_MINIMAP_MIN_PANES && metrics !== null;
  const visiblePanes = useMemo(
    () => (range && committed ? desktop.panes.filter((pane) => isCellInRange(pane, range)) : []),
    [committed, desktop.panes, range],
  );
  const handleDockNewChat = useCallback((firstMessage?: string) => {
    void newThreadRef.current(firstMessage);
  }, []);
  const handleDockLeave = useCallback(() => {
    leaveTyping();
    focusViewport();
  }, [focusViewport, leaveTyping]);
  const handleDockToggleInspector = useCallback(() => {
    const focusedId = latest.current.desktop.focusedPaneId;
    if (focusedId) handlers.dock(focusedId, "toggle-panel");
  }, [handlers]);
  const newThreadShortcut = shortcutLabelForCommand(keybindings, "chat.new");

  return (
    // The route (its top bar and the canvas) shrinks beside the inspector, like a design
    // tool's right panel or a chat beside its side panel: the panes, the dock and the minimap
    // live in the canvas area; the inspector is never zoomed.
    <div ref={rowRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <RouteSurface>
        {header?.({ center: <InfinityDesktopPager /> })}
        <div
          ref={rootRef}
          data-infinity-canvas-area=""
          // Square on the right beside the inspector (index.css rounds the canvas's corners).
          data-inspector-open={inspectorOpen && focusedThreadId !== null ? "" : undefined}
          className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
          // The corner controls fade out of the way while a pane is dragged.
          data-canvas-dragging={drag ? "" : undefined}
          onScroll={keepUnscrolled}
        >
          {settings.showAsciiBackground ? (
            // Remounted when the hero comes or goes, so its quiet zone is measured again. Its
            // layers drift behind the camera (parallax, see index.css); dimmed behind panes.
            <EmptyChatBackdrop
              key={isEmpty ? "empty" : "panes"}
              style={settings.emptyChatBackdropStyle}
              intensity={infinityBackdropIntensity(settings.emptyChatBackdropIntensity, !isEmpty)}
            />
          ) : null}
          <div
            ref={attachViewport}
            tabIndex={-1}
            role="region"
            aria-label={t("workspace:infinityCanvas")}
            data-infinity-viewport=""
            className={cn(
              "absolute inset-0 overflow-hidden outline-none data-[gesture=pan]:cursor-grabbing",
              spaceHeld && "cursor-grab",
            )}
            onScroll={keepUnscrolled}
            onPointerDownCapture={(event) => {
              // The middle button pans from anywhere, over panes too.
              if (event.button === 1) beginPan(event);
            }}
            onAuxClickCapture={(event) => {
              // A middle-button pan is no middle click (no link opens where it ended).
              if (event.button === 1 && pannedRef.current) {
                event.preventDefault();
                event.stopPropagation();
                pannedRef.current = false;
              }
            }}
            onPointerDown={(event) => {
              // A press on the canvas itself (not a pane or a control) takes keyboard focus: canvas
              // mode, out of any composer, and no composer takes the caret back later.
              if (event.target === event.currentTarget || event.target === slideRef.current) {
                leaveTyping();
                event.currentTarget.focus({ preventScroll: true });
                if (event.button !== 0) return;
                if (event.shiftKey) beginMarquee(event);
                else clearInfinitySelection();
              }
            }}
          >
            <div
              ref={slideRef}
              className="absolute inset-0"
              // The panes' and their title chips' width; a resize handle writes it directly
              // while it drags (InfinityPaneResize).
              style={infinityPaneWidthStyle(paneWidth)}
            >
              {/* The world's dot grid, only on a plain canvas (no wallpaper: the two patterns
                  together are hard on the eyes). It pans and scales with the camera, so the space
                  behind the panes reads as a canvas; inside the slide layer, it leaves with its
                  desktop. */}
              {settings.showAsciiBackground ? null : (
                <div
                  aria-hidden
                  data-infinity-dots=""
                  className="pointer-events-none absolute inset-0"
                >
                  <div ref={dotsFineRef} className="absolute inset-0" style={DOT_LAYER_STYLE} />
                  <div ref={dotsCoarseRef} className="absolute inset-0" style={DOT_LAYER_STYLE} />
                </div>
              )}
              <div
                ref={worldRef}
                data-infinity-world=""
                // The backdrop behind the canvas keeps clear zones for the canvas's own hero,
                // never for the landings inside panes (they move with the camera).
                data-empty-chat-backdrop-ignore=""
                className="absolute top-0 left-0 origin-top-left"
                style={
                  {
                    width: 0,
                    height: 0,
                    // The settled zoom, so the selected pane's ring keeps one screen pixel
                    // when the canvas is zoomed out (index.css).
                    "--infinity-world-zoom": committed?.zoom ?? 1,
                  } as CSSProperties
                }
              >
                {connectors.length > 0 ? (
                  <svg
                    aria-hidden
                    data-infinity-connectors=""
                    className="pointer-events-none absolute top-0 left-0 overflow-visible text-foreground/25"
                    width={1}
                    height={1}
                  >
                    {connectors.map((connector) => (
                      <path
                        key={connector.key}
                        data-infinity-connector={connector.key}
                        // Down from the parent, across in the gutter, down into the child.
                        d={`M ${connector.x1} ${connector.y1} V ${(connector.y1 + connector.y2) / 2} H ${connector.x2} V ${connector.y2}`}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.5}
                        // As thin on screen at any zoom.
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </svg>
                ) : null}
                {committed && metrics
                  ? desktop.panes.map((pane) => {
                      const isLive = paneLiveIds.has(pane.id);
                      const isFullScreen = activeFullScreen?.paneId === pane.id;
                      if (!isLive && !isFullScreen && !(range && isCellInRange(pane, range))) {
                        return null;
                      }
                      return (
                        <InfinityPane
                          key={pane.id}
                          desktopId={desktop.id}
                          pane={pane}
                          covered={!!activeFullScreen && !isFullScreen}
                          focused={pane.id === paneFocusId}
                          selected={selectedPaneIds.has(pane.id)}
                          live={isLive}
                          scrolls={chatsScroll || pane.id === paneFocusId}
                          // A live chat ignores it: kept constant so a zoom never re-renders it.
                          greek={isLive ? false : greek}
                          fullScreen={isFullScreen ? fullScreenFrame : null}
                          // Not deferred: with the inspector open, the selected pane's header
                          // shows it open in the same frame as the inspector shows its thread.
                          sidePanelOpen={inspectorOpen && pane.id === desktop.focusedPaneId}
                          handlers={handlers}
                        />
                      );
                    })
                  : null}
                {camera && !activeFullScreen && !drag ? (
                  <InfinityPaneResizeHandles
                    panes={visiblePanes}
                    focusedPaneId={paneFocusId}
                    camera={camera}
                    widthHost={slideRef}
                  />
                ) : null}
                {drag?.map(({ paneId, cell }) => (
                  <div
                    key={`drop:${paneId}`}
                    aria-hidden
                    data-infinity-drop=""
                    className="pointer-events-none absolute rounded-[var(--app-rail-inset-radius,calc(var(--radius)*1.3))] bg-info/18 ring-1 ring-info/65 ring-inset"
                    style={infinityCellWorldRect(cell)}
                  />
                ))}
              </div>
              <InfinityTitleChips
                layerRef={titlesRef}
                panes={visiblePanes}
                hidden={activeFullScreen !== null}
              />
            </div>
            {isEmpty ? (
              // Centred above the dock, whose field starts the first chat.
              <div className="pointer-events-none absolute inset-x-0 top-0 bottom-16 flex items-center justify-center">
                <EmptyChatHero heading={t("chat:emptyState_whatToWorkOn")} />
              </div>
            ) : null}
            {spaceHeld && camera && !activeFullScreen ? (
              // While Space is held the canvas takes every press, over panes too: a drag pans.
              <div
                aria-hidden
                data-infinity-pan-overlay=""
                className="absolute inset-0 z-30 cursor-grab touch-none data-[gesture=pan]:cursor-grabbing"
                onPointerDown={(event) => {
                  if (event.button === 0 || event.button === 1) beginPan(event);
                }}
              />
            ) : null}
          </div>
          {camera && metrics ? (
            <InfinityDock
              desktop={desktop}
              camera={camera}
              hidden={activeFullScreen !== null}
              newChatPending={newThreadPending}
              newChatShortcut={newThreadShortcut}
              onNewChat={handleDockNewChat}
              onSend={actFromDock}
              onStop={actFromDock}
              onLeave={handleDockLeave}
              inspectorOpen={inspectorOpen}
              onToggleInspector={handleDockToggleInspector}
            />
          ) : null}
          {camera && metrics && minimapShown ? (
            // The bottom-right corner, beside the dock: the minimap; above the dock's row when the
            // canvas is too narrow for both side by side (the inspector open, a small window).
            <div
              data-infinity-corner=""
              data-above-dock={
                metrics.width < INFINITY_DOCK_WIDTH_PX + 2 * INFINITY_MINIMAP_RESERVE_PX
                  ? ""
                  : undefined
              }
              aria-hidden={activeFullScreen !== null || undefined}
              inert={activeFullScreen !== null}
              className={disclosureFadeClassName(
                activeFullScreen === null,
                cn(
                  "group/corner absolute end-2 bottom-2.5 z-20 flex flex-col items-end data-[above-dock]:bottom-[58px]",
                  activeFullScreen !== null && "[&_*]:pointer-events-none",
                ),
              )}
            >
              {/* Hidden (and out of reach) unless the camera is moving, the view is zoomed out
                  or the pointer is on this corner, so it never sits on a composer while you
                  read. */}
              <div
                ref={minimapSlotRef}
                data-infinity-minimap-slot=""
                // Zoomed out, where finding your way matters, it stays (from the camera at
                // rest; a moving camera wakes it on its own).
                data-overview={committed && committed.zoom < MINIMAP_OVERVIEW_ZOOM ? "" : undefined}
                className={cn(
                  DISCLOSURE_FADE_MOTION_CLASS,
                  "invisible opacity-0 transition-[opacity,visibility]",
                  "group-hover/corner:visible group-hover/corner:opacity-100",
                  "data-[awake]:visible data-[awake]:opacity-100",
                  "data-[overview]:visible data-[overview]:opacity-100",
                )}
              >
                <InfinityMinimap
                  desktop={desktop}
                  camera={camera}
                  metrics={metrics}
                  paneWidth={paneWidth}
                />
              </div>
            </div>
          ) : null}
          {camera && metrics ? (
            <InfinityEdgeIndicators
              desktop={desktop}
              camera={camera}
              metrics={metrics}
              paneWidth={paneWidth}
              hidden={activeFullScreen !== null}
              onReveal={(paneId) => jumpToPane(desktop.id, paneId)}
            />
          ) : null}
        </div>
      </RouteSurface>
      <InfinitySearchPicker
        open={searchOpen}
        title={t("workspace:infinitySearchPanes")}
        onClose={() => setSearchOpen(false)}
        onChoose={({ desktopId, paneId }) => {
          setSearchOpen(false);
          jumpToPane(desktopId, paneId);
        }}
      />
      <InfinitySearchPicker
        open={connectFrom !== null}
        title={t("workspace:infinityConnectPick")}
        connectFrom={connectFrom?.threadId ?? null}
        finalFocus={() => {
          const paneId = connectedPaneId.current;
          connectedPaneId.current = null;
          // Only now: the open picker would take the caret back from the composer.
          if (paneId === null) focusViewport();
          else handlers.type(paneId);
          return false;
        }}
        onClose={() => setConnectFrom(null)}
        onChoose={({ threadId }) => {
          setConnectFrom(null);
          if (connectFrom && draftThreadConnection(connectFrom.threadId, threadId)) {
            connectedPaneId.current = connectFrom.id;
          }
        }}
      />
      {focusedThreadId ? (
        <InfinityInspector
          desktopId={desktop.id}
          threadId={focusedThreadId}
          open={inspectorOpen}
          handleRef={inspectorHandle}
          pendingActionRef={pendingDockAction}
        />
      ) : null}
    </div>
  );
}
