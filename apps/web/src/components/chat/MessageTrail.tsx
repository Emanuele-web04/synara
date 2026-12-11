// FILE: MessageTrail.tsx
// Purpose: Left-gutter message rail with macOS-Dock-style magnification. The tick
//   nearest the pointer grows longest (Gaussian falloff on its neighbours) and a
//   side tooltip shows that one focused message. Built on Synara's existing scroll
//   engine: `activeStore` carries the current + visible viewport highlights and
//   `onSelect` jumps (shadcn's scrollToMessage). The hot path writes tick width /
//   opacity straight to the DOM inside one coalesced rAF — no React state per move
//   — so it stays smooth and never re-renders the heavy timeline.
//   With `subscribeAudioLevel`, the resting ticks also ripple with sound (the
//   Mac's audio output and/or the microphone), outward from the middle of the
//   visible rail; pointer/keyboard magnification always wins over the wave.
// Layer: Chat transcript shell (presentation)
// Depends on: pure magnification math in messageTrail.logic.ts (unit-tested).

import { type MessageId } from "@synara/contracts";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent as ReactFocusEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { cn } from "~/lib/utils";
import { DISCLOSURE_CONTENT_MOTION_CLASS } from "~/lib/disclosureMotion";
import { APP_TOOLTIP_SURFACE_CLASS_NAME } from "./composerPickerStyles";
import {
  clampNumber,
  clampTooltipTop,
  computeFocusedIndex,
  computeGaussianWeights,
  computeRestStyles,
  computeSigma,
  computeTickStyles,
  computeTrailGeometry,
  computeTrailWindow,
  computeAudioTickWidths,
  createAudioLevelShaper,
  stepAudioEnvelope,
  type ActiveTrailStore,
  type MessageTrailItem,
  type TickStyle,
  type TrailGeometry,
} from "./messageTrail.logic";
import { useTranslation } from "~/i18n";

interface MessageTrailProps {
  items: readonly MessageTrailItem[];
  /** Stable holder for current + visible highlights; only this component re-renders on change. */
  activeStore: ActiveTrailStore;
  onSelect: (messageId: MessageId) => void;
  contentInsetRightPx?: number | undefined;
  /** Source of audio levels (0..1); omitted, the rail ignores sound. */
  subscribeAudioLevel?: ((listener: (level: number) => void) => () => void) | undefined;
}

// Leave breathing room between the rail and the selected chat column, including
// the space reserved by the transcript scrollbar.
const RAIL_CONTENT_CLEARANCE_PX = 16;
// Fixed rail box. Ticks grow rightward inside it (left-aligned, like the Dock).
const RAIL_WIDTH_PX = 56;
// Cap the scrollable tick viewport a bit below the full pane height so the rail
// reads as a centered band with breathing room; long histories scroll inside it
// (with top/bottom scroll-fade) instead of compressing to a tall solid block.
const RAIL_MAX_HEIGHT_RATIO = 0.8;
// Inset the ticks off the window edge so the rail isn't glued to the far left.
const TICK_LEFT_PAD_PX = 14;
const TICK_HEIGHT_PX = 2;
// Short at rest, long when magnified — a wide base→max gap is what reads as a
// real Dock magnification (left 14 + max 30 = 44px, clears the 56px rail).
const TICK_BASE_W = 6;
const TICK_MAX_W = 30;
// Vertical centre-to-centre gap — kept tight so the ticks read as one close
// stack at rest. The magnified width is independent of this gap (ticks grow
// sideways, not into each other), so tight spacing keeps full magnification.
const TICK_SPACING_PX = 10;
// Resting ticks stay faint; the reading-anchor tick is darker. Opacity is a fixed
// per-state colour — it never follows the cursor as a gradient.
const TICK_REST_OPACITY = 0.2;
const TICK_VISIBLE_OPACITY = 0.52;
const TICK_ANCHOR_OPACITY = 0.9;
// Only the single tick directly under the pointer/keyboard focus goes full black —
// its neighbours just grow in size, they don't darken (no opacity falloff).
const TICK_FOCUS_OPACITY = 1;
// Audio wave: each tick lags its inner neighbour by this many frames, and the
// envelope keeps this much of its height per frame once the sound drops.
const AUDIO_FRAMES_PER_TICK = 3;
const AUDIO_RELEASE_PER_FRAME = 0.82;
const AUDIO_HISTORY_FRAMES = 120;
const AUDIO_SILENCE_LEVEL = 0.002;
const TOOLTIP_ESTIMATED_H_PX = 56;
const TOOLTIP_OFFSET_X_PX = 8;

export function MessageTrail({
  items,
  activeStore,
  onSelect,
  contentInsetRightPx = 0,
  subscribeAudioLevel,
}: MessageTrailProps) {
  const { t } = useTranslation();

  const rootRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const tooltipMessageRef = useRef<HTMLDivElement | null>(null);
  const tooltipResponseRef = useRef<HTMLDivElement | null>(null);
  const tickRefs = useRef(new Map<number, HTMLButtonElement>());
  const pendingFocusRef = useRef<number | null>(null);
  const tooltipId = useId();

  const [hasGutter, setHasGutter] = useState(false);
  const [rovingIndex, setRovingIndex] = useState(0);
  const [viewportBounds, setViewportBounds] = useState({ scrollTop: 0, height: 0 });

  // Reading-position highlights — fed by the timeline via a stable store so only
  // this rail re-renders when they change.
  const trailSnapshot = useSyncExternalStore(
    activeStore.subscribe,
    activeStore.get,
    activeStore.get,
  );
  const indexById = useMemo(() => new Map(items.map((item, index) => [item.id, index])), [items]);
  const anchorIndex =
    trailSnapshot.currentId === null ? -1 : (indexById.get(trailSnapshot.currentId) ?? -1);
  const visibleIndexes = trailSnapshot.visibleIds.flatMap((id) => {
    const index = indexById.get(id);
    return index === undefined ? [] : [index];
  });
  const visibleIndexSet = new Set(visibleIndexes);

  const visible = hasGutter && items.length > 1;

  // Tick layout depends only on the message count (fixed spacing, natural content
  // height) — never on the measured viewport — so the capped/scrolling viewport
  // can't feed its height back into the layout (no ResizeObserver loop).
  const geometry = useMemo(
    () => computeTrailGeometry({ count: items.length, spacingPx: TICK_SPACING_PX }),
    [items.length],
  );
  const trailWindow = computeTrailWindow(geometry, viewportBounds.scrollTop, viewportBounds.height);
  const trailWindowRef = useRef(trailWindow);
  const tabStop = clampNumber(rovingIndex, 0, Math.max(0, items.length - 1));
  const renderedIndexes = Array.from(
    { length: trailWindow.end - trailWindow.start },
    (_, index) => trailWindow.start + index,
  );
  // Keep exactly one tab stop mounted when the rail scrolls away from it.
  if (items.length > 0 && (tabStop < trailWindow.start || tabStop >= trailWindow.end)) {
    renderedIndexes.push(tabStop);
  }

  // --- Hot-path refs (read inside rAF; never trigger renders) ---------------
  const rafIdRef = useRef<number | null>(null);
  // Raw viewport-relative pointer Y at the last move; content Y is derived per
  // frame by adding the live scrollTop, so magnification follows rail scrolling.
  const latestPointerClientYRef = useRef<number | null>(null);
  const focusOverrideIndexRef = useRef<number | null>(null);
  const geometryRef = useRef<TrailGeometry | null>(geometry);
  const viewportTopRef = useRef(0);
  const tooltipIndexRef = useRef(-1);
  const reducedMotionRef = useRef(false);
  // Audio wave state: latest reported level, smoothed envelope, and its recent
  // history (newest first) that the travelling wave reads from.
  const audioTargetRef = useRef(0);
  const audioEnvelopeRef = useRef(0);
  const audioHistoryRef = useRef<number[]>([]);
  const audioRafIdRef = useRef<number | null>(null);
  // Mirror render values into refs so the rAF/handlers stay stable and current.
  // Mirrored in an effect (not during render) so the component stays eligible
  // for React Compiler; the rAF loop and handlers only fire post-commit.
  const itemsRef = useRef(items);
  const anchorIndexRef = useRef(anchorIndex);
  const visibleIndexesRef = useRef(visibleIndexes);
  const onSelectRef = useRef(onSelect);
  const visibleRef = useRef(visible);
  useEffect(() => {
    geometryRef.current = geometry;
    itemsRef.current = items;
    anchorIndexRef.current = anchorIndex;
    visibleIndexesRef.current = visibleIndexes;
    onSelectRef.current = onSelect;
    visibleRef.current = visible;
    trailWindowRef.current = trailWindow;
  }, [geometry, items, anchorIndex, visibleIndexes, onSelect, visible, trailWindow]);

  // --- Imperative writers ----------------------------------------------------
  const writeStyles = (styles: readonly TickStyle[]) => {
    const refs = tickRefs.current;
    for (let i = 0; i < styles.length; i += 1) {
      const el = refs.get(trailWindowRef.current.start + i);
      if (!el) {
        continue;
      }
      el.style.width = `${styles[i]!.width}px`;
      el.style.opacity = `${styles[i]!.opacity}`;
    }
  };

  const hideTooltip = () => {
    tooltipIndexRef.current = -1;
    const tip = tooltipRef.current;
    if (tip) {
      tip.style.visibility = "hidden";
    }
  };

  const showTooltip = (index: number, geometry: TrailGeometry) => {
    const tip = tooltipRef.current;
    const item = itemsRef.current[index];
    if (!tip || !item) {
      return;
    }
    if (tooltipIndexRef.current !== index) {
      tooltipIndexRef.current = index;
      const messageEl = tooltipMessageRef.current;
      const responseEl = tooltipResponseRef.current;
      if (messageEl) {
        messageEl.textContent = item.preview;
      }
      if (responseEl) {
        responseEl.textContent = item.responsePreview;
        // Collapse the gray reply line entirely when the turn has no reply yet.
        responseEl.style.display = item.responsePreview ? "" : "none";
      }
    }
    // Ticks live in scrolling content space; the tooltip is a non-scrolling sibling,
    // so map the tick's centre into the viewport (minus scrollTop) and offset by where
    // the centred viewport sits inside the full-height rail (viewport.offsetTop).
    const viewport = viewportRef.current;
    const viewportHeight = viewport?.clientHeight ?? 0;
    const tooltipHeight = tip.offsetHeight || TOOLTIP_ESTIMATED_H_PX;
    const centerY = geometry.centerYs[index] ?? viewportHeight / 2;
    const visibleY = centerY - (viewport?.scrollTop ?? 0);
    const offsetTop = viewport?.offsetTop ?? 0;
    tip.style.top = `${offsetTop + clampTooltipTop(visibleY, tooltipHeight, viewportHeight)}px`;
    tip.style.visibility = "visible";
  };

  const applyHighlightFloors = (styles: TickStyle[]) => {
    const anchorIndexValue = anchorIndexRef.current;
    for (const index of visibleIndexesRef.current) {
      const style = styles[index - trailWindowRef.current.start];
      if (style) {
        style.opacity = Math.max(style.opacity, TICK_VISIBLE_OPACITY);
      }
    }
    const anchorStyle = styles[anchorIndexValue - trailWindowRef.current.start];
    if (anchorStyle) {
      anchorStyle.opacity = Math.max(anchorStyle.opacity, TICK_ANCHOR_OPACITY);
    }
  };

  // Pointer/keyboard away: restore the resting rail (anchor tick highlighted).
  const applyRest = () => {
    const styles = computeRestStyles(
      trailWindowRef.current.end - trailWindowRef.current.start,
      anchorIndexRef.current - trailWindowRef.current.start,
      TICK_BASE_W,
      TICK_REST_OPACITY,
      TICK_ANCHOR_OPACITY,
    );
    applyHighlightFloors(styles);
    applyAudioWidths(styles);
    writeStyles(styles);
    hideTooltip();
  };

  // Resting ticks follow the audio wave, centred on the middle of the visible rail.
  const applyAudioWidths = (styles: TickStyle[]) => {
    const history = audioHistoryRef.current;
    const geometryValue = geometryRef.current;
    const viewport = viewportRef.current;
    if (history.length === 0 || !geometryValue || !viewport) {
      return;
    }
    const centerIndex = computeFocusedIndex(
      viewport.scrollTop + viewport.clientHeight / 2,
      geometryValue,
    );
    const widths = computeAudioTickWidths({
      count: styles.length,
      startIndex: trailWindowRef.current.start,
      centerIndex,
      history,
      framesPerTick: AUDIO_FRAMES_PER_TICK,
      baseW: TICK_BASE_W,
      maxW: TICK_MAX_W,
    });
    for (let i = 0; i < styles.length; i += 1) {
      const style = styles[i]!;
      style.width = Math.max(style.width, widths[i] ?? TICK_BASE_W);
    }
  };

  // One envelope step per frame; runs only while there is sound left to draw.
  const renderAudioFrame = () => {
    audioRafIdRef.current = null;
    const envelope = stepAudioEnvelope(
      audioEnvelopeRef.current,
      audioTargetRef.current,
      AUDIO_RELEASE_PER_FRAME,
    );
    audioEnvelopeRef.current = envelope < AUDIO_SILENCE_LEVEL ? 0 : envelope;
    const history = audioHistoryRef.current;
    history.unshift(audioEnvelopeRef.current);
    if (history.length > AUDIO_HISTORY_FRAMES) {
      history.length = AUDIO_HISTORY_FRAMES;
    }
    const settled = history.every((level) => level === 0);
    if (settled) {
      history.length = 0;
    }
    if (
      visibleRef.current &&
      latestPointerClientYRef.current === null &&
      focusOverrideIndexRef.current === null
    ) {
      applyRest();
    }
    if (!settled) {
      audioRafIdRef.current = requestAnimationFrame(renderAudioFrame);
    }
  };

  const cancelAudioFrame = () => {
    if (audioRafIdRef.current !== null) {
      cancelAnimationFrame(audioRafIdRef.current);
      audioRafIdRef.current = null;
    }
  };

  // Position the ticks vertically in content space and reset to rest when idle.
  // Width changes never reflow this, so it only runs when the layout changes.
  const layoutTicks = () => {
    const geometryValue = geometryRef.current;
    if (!geometryValue) {
      return;
    }
    for (const [i, el] of tickRefs.current) {
      if (!el) {
        continue;
      }
      const centerY = geometryValue.centerYs[i] ?? 0;
      el.style.top = `${centerY - TICK_HEIGHT_PX / 2}px`;
    }
    if (latestPointerClientYRef.current === null && focusOverrideIndexRef.current === null) {
      applyRest();
    }
  };

  // --- The magnification frame (single coalesced rAF) ------------------------
  const renderFrame = () => {
    rafIdRef.current = null;
    const geometry = geometryRef.current;
    if (!geometry || !visibleRef.current) {
      return;
    }
    const { start, end } = trailWindowRef.current;
    const count = end - start;
    if (count === 0) {
      return;
    }
    // Pointer wins over keyboard focus when both are present. The stored pointer Y
    // is viewport-relative; add the live scrollTop to land in tick content space.
    let activeY: number | null = null;
    const rawPointerY = latestPointerClientYRef.current;
    if (rawPointerY !== null) {
      activeY = rawPointerY + (viewportRef.current?.scrollTop ?? 0);
    } else if (focusOverrideIndexRef.current !== null) {
      activeY = geometry.centerYs[focusOverrideIndexRef.current] ?? null;
    }
    if (activeY === null) {
      applyRest();
      return;
    }
    const anchor = anchorIndexRef.current - start;
    const focusedIndex = computeFocusedIndex(activeY, geometry);

    let styles: TickStyle[];
    if (geometry.spacing === 0 || reducedMotionRef.current) {
      // Degenerate rail or reduced motion: the focused tick jumps to max width with
      // no continuous morphing (its colour is set below, same as the Gaussian branch).
      styles = computeRestStyles(
        count,
        anchor,
        TICK_BASE_W,
        TICK_REST_OPACITY,
        TICK_ANCHOR_OPACITY,
      );
      const focusedStyle = styles[focusedIndex - start];
      if (focusedStyle) {
        focusedStyle.width = TICK_MAX_W;
      }
    } else {
      // Width grows horizontally while ticks stack vertically (2px tall each), so
      // the focal tick reaches the full TICK_MAX_W regardless of how tight the
      // vertical spacing is — it never overlaps its neighbours.
      const sigma = computeSigma(geometry.spacing);
      const weights = computeGaussianWeights(geometry.centerYs.slice(start, end), activeY, sigma);
      styles = computeTickStyles(
        weights,
        anchor,
        TICK_BASE_W,
        TICK_MAX_W,
        TICK_REST_OPACITY,
        TICK_ANCHOR_OPACITY,
      );
    }
    applyHighlightFloors(styles);
    // Darken only the focused tick — neighbours keep their state colour.
    const focusedStyle = styles[focusedIndex - start];
    if (focusedStyle) {
      focusedStyle.opacity = TICK_FOCUS_OPACITY;
    }
    writeStyles(styles);
    showTooltip(focusedIndex, geometry);
  };

  const scheduleFrame = () => {
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(renderFrame);
    }
  };

  const cancelFrame = () => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  };

  // --- Gutter visibility: rail only shows when the pane is wide enough --------
  // Width-only ResizeObserver; the tick layout is count-driven (see `geometry`),
  // so observing size never feeds back into the layout.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") {
      return;
    }
    let pendingRaf: number | null = null;
    const measure = () => {
      pendingRaf = null;
      setHasGutter(root.clientWidth >= RAIL_WIDTH_PX);
    };
    const schedule = () => {
      if (pendingRaf === null) {
        pendingRaf = requestAnimationFrame(measure);
      }
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    return () => {
      if (pendingRaf !== null) {
        cancelAnimationFrame(pendingRaf);
      }
      observer.disconnect();
    };
  }, []);

  // Only this small rail window changes when its own viewport scrolls/resizes.
  // Fixed tick positions and the transcript scroll engine remain independent.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const updateBounds = () => {
      const scrollTop = viewport.scrollTop;
      const height = viewport.clientHeight;
      setViewportBounds((current) =>
        current.scrollTop === scrollTop && current.height === height
          ? current
          : { scrollTop, height },
      );
    };
    updateBounds();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateBounds);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const index = pendingFocusRef.current;
    if (index === null) return;
    const tick = tickRefs.current.get(index);
    if (tick) {
      pendingFocusRef.current = null;
      tick.focus({ preventScroll: true });
    }
  }, [rovingIndex, trailWindow.start, trailWindow.end]);

  // Reposition committed ticks, then repaint active magnification on the new window.
  // A scroll frame can run before React mounts that window and publishes its ref.
  useEffect(() => {
    layoutTicks();
    if (latestPointerClientYRef.current !== null || focusOverrideIndexRef.current !== null) {
      scheduleFrame();
    }
  }, [geometry, layoutTicks, scheduleFrame, trailWindow.start, trailWindow.end]);

  // Refresh idle highlights when the current anchor or visible-message set changes.
  useEffect(() => {
    if (latestPointerClientYRef.current === null && focusOverrideIndexRef.current === null) {
      applyRest();
    }
  }, [anchorIndex, applyRest, visibleIndexes]);

  // Read the motion preference once (continuous width morphing is motion).
  useEffect(() => {
    reducedMotionRef.current =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
  }, []);

  // The audio subscription must not churn with every render (each re-subscribe
  // can restart the native reader), so it reaches the frame writers via a ref.
  const audioFrameHandlersRef = useRef({ renderAudioFrame, cancelAudioFrame, applyRest });
  useEffect(() => {
    audioFrameHandlersRef.current = { renderAudioFrame, cancelAudioFrame, applyRest };
  });

  // Audio wave: listen only while the rail is on screen and motion is allowed.
  useEffect(() => {
    if (!subscribeAudioLevel || !visible || reducedMotionRef.current) {
      return;
    }
    const shapeLevel = createAudioLevelShaper();
    const unsubscribe = subscribeAudioLevel((level) => {
      const target = shapeLevel(level);
      audioTargetRef.current = target;
      if (audioRafIdRef.current === null && (target > 0 || audioHistoryRef.current.length > 0)) {
        audioRafIdRef.current = requestAnimationFrame(
          audioFrameHandlersRef.current.renderAudioFrame,
        );
      }
    });
    return () => {
      unsubscribe();
      audioFrameHandlersRef.current.cancelAudioFrame();
      audioTargetRef.current = 0;
      audioEnvelopeRef.current = 0;
      audioHistoryRef.current = [];
      audioFrameHandlersRef.current.applyRest();
    };
  }, [subscribeAudioLevel, visible]);

  // Going inert (narrow pane / N<=1): stop the loop and clear transient state.
  useEffect(() => {
    if (!visible) {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement && rootRef.current?.contains(activeElement)) {
        activeElement.blur();
      }
      cancelFrame();
      latestPointerClientYRef.current = null;
      focusOverrideIndexRef.current = null;
      hideTooltip();
    }
  }, [visible, cancelFrame, hideTooltip]);

  // Unmount: MessageTrail outlives thread switches (the timeline is keyed), so a
  // stray in-flight frame must be cancelled.
  useEffect(() => cancelFrame, [cancelFrame]);

  // --- Pointer handlers (mouse / pen only; touch must not hijack scroll) -----
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch" || !visibleRef.current) {
      return;
    }
    latestPointerClientYRef.current = event.clientY - viewportTopRef.current;
    scheduleFrame();
  };

  const handlePointerEnter = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch" || !visibleRef.current) {
      return;
    }
    const rect = viewportRef.current?.getBoundingClientRect();
    if (rect) {
      viewportTopRef.current = rect.top;
    }
    latestPointerClientYRef.current = event.clientY - viewportTopRef.current;
    scheduleFrame();
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      return;
    }
    latestPointerClientYRef.current = null;
    cancelFrame();
    // A keyboard-focused tick keeps its magnification; otherwise go to rest.
    if (focusOverrideIndexRef.current !== null) {
      scheduleFrame();
    } else {
      applyRest();
    }
  };

  // Rail scrolling under a stationary pointer changes which tick is focused, so
  // keep the magnification + tooltip in sync while the pointer/keyboard is engaged.
  const handleScroll = () => {
    const viewport = viewportRef.current;
    if (viewport)
      setViewportBounds({ scrollTop: viewport.scrollTop, height: viewport.clientHeight });
    if (latestPointerClientYRef.current !== null || focusOverrideIndexRef.current !== null) {
      scheduleFrame();
    }
  };

  // Big hit-area: clicking anywhere on the rail jumps to the nearest tick.
  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const geometryValue = geometryRef.current;
    const viewport = viewportRef.current;
    if (!geometryValue || !viewport) {
      return;
    }
    const contentY = event.clientY - viewport.getBoundingClientRect().top + viewport.scrollTop;
    const index = computeFocusedIndex(contentY, geometryValue);
    const item = itemsRef.current[index];
    if (item) {
      onSelectRef.current(item.id);
    }
  };

  // --- Keyboard: one tab stop (roving), arrows move, Enter jumps -------------
  const focusTick = (index: number) => {
    const viewport = viewportRef.current;
    const centerY = geometryRef.current?.centerYs[index];
    if (viewport && centerY !== undefined) {
      viewport.scrollTop = Math.max(0, centerY - viewport.clientHeight / 2);
      setViewportBounds({ scrollTop: viewport.scrollTop, height: viewport.clientHeight });
    }
    const mountedTick = tickRefs.current.get(index);
    pendingFocusRef.current = mountedTick ? null : index;
    setRovingIndex(index);
    mountedTick?.focus({ preventScroll: true });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const count = itemsRef.current.length;
    if (count === 0) {
      return;
    }
    const current = clampNumber(rovingIndex, 0, count - 1);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusTick(Math.min(count - 1, current + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        focusTick(Math.max(0, current - 1));
        break;
      case "Home":
        event.preventDefault();
        focusTick(0);
        break;
      case "End":
        event.preventDefault();
        focusTick(count - 1);
        break;
      case "Enter":
      case " ": {
        event.preventDefault();
        const item = itemsRef.current[current];
        if (item) {
          onSelectRef.current(item.id);
        }
        break;
      }
      case "Escape":
        tickRefs.current.get(current)?.blur();
        break;
      default:
        break;
    }
  };

  const handleTickFocus = (index: number) => {
    setRovingIndex(index);
    focusOverrideIndexRef.current = index;
    const geometry = geometryRef.current;
    if (geometry) {
      showTooltip(index, geometry); // synchronous for screen readers
    }
    scheduleFrame();
  };

  const handleRailBlur = (event: ReactFocusEvent<HTMLElement>) => {
    const root = rootRef.current;
    if (root && event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) {
      return; // focus moved between ticks — still inside the rail
    }
    focusOverrideIndexRef.current = null;
    if (latestPointerClientYRef.current === null) {
      applyRest();
    }
  };

  return (
    <nav
      ref={rootRef}
      aria-label={t("chat:messageTrail_messageNavigation")}
      aria-hidden={!visible}
      onKeyDown={handleKeyDown}
      onBlur={handleRailBlur}
      className={cn(
        "absolute inset-y-0 left-0 z-20 hidden flex-col justify-center sm:flex",
        DISCLOSURE_CONTENT_MOTION_CLASS,
        "transition-[opacity,translate,--message-trail-content-inset]",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
      style={
        {
          "--message-trail-content-inset": `${contentInsetRightPx}px`,
          width: RAIL_WIDTH_PX,
          // CSS resolves rem, percentage/full-width, and live preference changes.
          // Observe this constrained box, rather than assuming a fixed 46rem column.
          maxWidth: `max(0px, calc((100% - var(--app-chat-max-width, 46rem) - var(--message-trail-content-inset)) / 2 - ${RAIL_CONTENT_CLEARANCE_PX}px))`,
        } as CSSProperties
      }
    >
      {/* Capped, centered, scrollable viewport. `scroll-fade-y` masks the top/bottom
          edges only while there is overflow to scroll (auto-off when it all fits). */}
      {/* Pointer-only hit area: the roving tick keyboard path lives on the root. */}
      <div
        ref={viewportRef}
        role="presentation"
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onScroll={handleScroll}
        onClick={handleClick}
        className={cn(
          "scroll-fade-y relative w-full overflow-y-auto overscroll-contain [contain:layout] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          visible ? "pointer-events-auto" : "pointer-events-none",
        )}
        style={{ maxHeight: `${RAIL_MAX_HEIGHT_RATIO * 100}%` }}
      >
        <div ref={trackRef} className="relative w-full" style={{ height: geometry?.contentHeight }}>
          {renderedIndexes.map((index) => {
            const item = items[index]!;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  if (el) tickRefs.current.set(index, el);
                  else tickRefs.current.delete(index);
                }}
                type="button"
                tabIndex={visible && index === tabStop ? 0 : -1}
                aria-label={t("chat:message2", {
                  value0: item.ordinal,
                  value1: item.preview.slice(0, 60),
                })}
                aria-describedby={tooltipId}
                aria-current={index === anchorIndex ? "location" : undefined}
                onFocus={() => handleTickFocus(index)}
                className="absolute rounded-full transition-[width,opacity] duration-[90ms] ease-out outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-border)] motion-reduce:transition-none"
                style={{
                  left: TICK_LEFT_PAD_PX,
                  top: (geometry?.centerYs[index] ?? 0) - TICK_HEIGHT_PX / 2,
                  height: TICK_HEIGHT_PX,
                  width: TICK_BASE_W,
                  opacity:
                    index === anchorIndex
                      ? TICK_ANCHOR_OPACITY
                      : visibleIndexSet.has(index)
                        ? TICK_VISIBLE_OPACITY
                        : TICK_REST_OPACITY,
                  backgroundColor: "var(--color-text-foreground)",
                  willChange: "width, opacity",
                }}
              />
            );
          })}
        </div>
      </div>
      <div
        ref={tooltipRef}
        role="tooltip"
        id={tooltipId}
        className={cn(
          APP_TOOLTIP_SURFACE_CLASS_NAME,
          "pointer-events-none invisible absolute z-30 w-64 -translate-y-1/2 rounded-xl p-2",
        )}
        style={{
          left: RAIL_WIDTH_PX + TOOLTIP_OFFSET_X_PX,
          top: 0,
          // This inline preview sits inside the transcript's compositing layer;
          // backdrop blur alone cannot reliably obscure the message beneath it.
          backgroundColor: "var(--popover)",
        }}
      >
        {/* The sent message: dark, max two lines (matches the projects/threads card title). */}
        <div
          ref={tooltipMessageRef}
          className="line-clamp-2 text-ui leading-snug font-medium text-foreground"
        />
        {/* The turn's first reply: muted gray, max three lines. */}
        <div
          ref={tooltipResponseRef}
          className="mt-1 line-clamp-3 text-ui leading-snug text-muted-foreground"
        />
      </div>
    </nav>
  );
}
