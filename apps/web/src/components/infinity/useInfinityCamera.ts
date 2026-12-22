import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import { springStiffness } from "~/lib/spring";
import { noteCanvasMotion } from "~/lib/canvasMotion";
import { readCameraWheel, trackHeldCtrlKey } from "~/lib/cameraWheel";
import {
  INFINITY_NEW_PANE_MIN_ZOOM,
  infinityPitchX,
  INFINITY_PITCH_Y,
  activeInfinityDesktop,
  adjacentInfinityDesktopId,
  centreInfinityCamera,
  centreInfinityCameraOnPoint,
  fitAllInfinityCamera,
  infinityCellVisibleShare,
  infinityPaneInDirection,
  keepInfinityCellInView,
  newInfinityPaneCamera,
  nextInfinityZoomStep,
  placeInfinityCamera,
  zoomInfinityCameraAround,
  zoomInfinityCameraAt,
  zoomToInfinityPaneCamera,
  type InfinityCamera,
  type InfinityCell,
  type InfinityDesktop,
  type InfinityMetrics,
} from "~/infinity.logic";
import { useInfinityStore } from "~/infinityStore";
import {
  INFINITY_SWIPE_END_MS,
  INFINITY_SWIPE_RELEASE_MS,
  continueInfinitySwipe,
  decideInfinitySwipe,
  infinitySwipeOffset,
  releaseInfinitySwipe,
  startInfinitySwipe,
  type InfinitySwipe,
  type InfinitySwipeAxis,
} from "~/infinitySwipe";
import { createLiveCamera, type CanvasLiveCamera } from "../canvas/editor/canvasCamera";
import { CANVAS_WHEEL_SETTLE_MS } from "../canvas/editor/useCanvasCamera";
import {
  createInfinityCameraMotion,
  INFINITY_CAMERA_SPRING,
  type InfinityCameraVelocity,
} from "./infinityCameraMotion";
import { setNextInfinityDesktopSlideVelocity } from "./infinityDesktopSlide";
import {
  decideInfinityWheelAxis,
  infinityChatRegion,
  scrollsSideways,
} from "./infinityWheelRouting";

export interface InfinityCameraApi {
  readonly live: CanvasLiveCamera;
  /** The camera React renders with (the desktop's saved camera, or where it opens). */
  readonly committed: InfinityCamera;
  /** Moves to `target` over the canvas editor's short camera animation (instant if reduced). */
  readonly go: (target: InfinityCamera) => void;
  /** Ends a wheel gesture or a command's animation where it is, and commits it. */
  readonly settle: () => void;
  /** C, the arrows, N, 1…9: `cell` in the middle at the zoom the camera has. */
  readonly centre: (cell: InfinityCell) => void;
  /** −/+ and ⌘−/⌘+: the next zoom step, about the focused pane. */
  readonly zoomStep: (direction: 1 | -1) => void;
  /** ⇧0 and the zoom menu's steps: an exact zoom, about the focused pane. */
  readonly zoomTo: (zoom: number) => void;
  /** ⇧1 */
  readonly fitAll: () => void;
  /** ⇧2 */
  readonly zoomToPane: (cell: InfinityCell) => void;
  /** A new pane: centred, at 100% when the camera is zoomed out under 50%. */
  readonly revealNewPane: (cell: InfinityCell) => void;
  /**
   * Before typing in a pane: the least move that shows it in the fit area, or
   * centred at 100% when the camera is zoomed out too far to type (under 50%).
   */
  readonly revealForTyping: (cell: InfinityCell) => void;
  /** The minimap: a world point in the middle, at the zoom the camera has. */
  readonly centreOnWorldPoint: (x: number, y: number) => void;
  /** The least move that shows `cell` in the fit area (a header button's pane). */
  readonly keepInView: (cell: InfinityCell) => void;
  /** True while a pan owns the camera, so the wheel waits. */
  readonly setPanning: (panning: boolean) => void;
  /** A free pan (Space or middle drag, the minimap): Centered mode turns off. */
  readonly freePan: () => void;
}

/** Before the canvas has a size: nothing renders with it. */
const UNPLACED_CAMERA: InfinityCamera = { x: 0, y: 0, zoom: 1 };

/** Under Reduce Motion, how long a long camera move's crossfade at the destination takes. */
const REDUCED_MOTION_CROSSFADE_MS = 160;
/** The layer drops its promotion this long after the camera stops moving. */
const LAYER_DEMOTE_MS = 50;

const prefersReducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A move worth a promoted layer: more than ~2px from the committed camera, or a zoom. */
const isPromotableMove = (view: InfinityCamera, committed: InfinityCamera) =>
  Math.abs(view.x - committed.x) >= 2 ||
  Math.abs(view.y - committed.y) >= 2 ||
  Math.abs(view.zoom - committed.zoom) >= 1e-4;

const sameCamera = (a: InfinityCamera, b: InfinityCamera) =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.zoom - b.zoom) < 1e-4;

export function useInfinityCamera({
  desktop,
  metrics,
  viewportRef,
  worldRef,
  locked,
}: {
  locked: boolean;
  desktop: InfinityDesktop;
  metrics: InfinityMetrics | null;
  viewportRef: RefObject<HTMLElement | null>;
  worldRef: RefObject<HTMLElement | null>;
}): InfinityCameraApi | null {
  const setDesktopCamera = useInfinityStore((state) => state.setDesktopCamera);
  const centered = useInfinityStore((state) => state.centered);
  // The panes' width (the geometry reads it from infinity.logic): where a desktop opens and
  // where Centered mode keeps the focused pane both depend on it.
  const paneWidth = useInfinityStore((state) => state.paneWidth);
  const centeredRef = useRef(centered);
  centeredRef.current = centered;
  const placed = useMemo(
    () =>
      metrics && !desktop.camera
        ? placeInfinityCamera(desktop.panes, desktop.focusedPaneId, metrics)
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [desktop.camera, desktop.focusedPaneId, desktop.panes, metrics, paneWidth],
  );
  const committed = useMemo<InfinityCamera>(
    () => desktop.camera ?? placed ?? UNPLACED_CAMERA,
    [desktop.camera, placed],
  );
  const desktopId = desktop.id;
  /** Re-applies the live camera to the layer (drops the promotion once it is committed). */
  const refreshLayer = useRef<() => void>(() => {});

  const [live] = useState(() =>
    createLiveCamera(desktopId, committed, (key, viewport) => {
      useInfinityStore.getState().setDesktopCamera(key, viewport);
      refreshLayer.current();
    }),
  );

  // Every camera move is one spring (see infinityCameraMotion): retargeted mid-flight, it
  // keeps its velocity; any other camera write cancels it.
  const [motion] = useState(() =>
    createInfinityCameraMotion({
      live,
      centre: () => {
        const fit = metricsRef.current?.fit;
        return fit ? { x: fit.left + fit.width / 2, y: fit.top + fit.height / 2 } : { x: 0, y: 0 };
      },
      width: () => metricsRef.current?.width ?? 0,
      reducedMotion: prefersReducedMotion,
      crossfade: () => {
        worldRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: REDUCED_MOTION_CROSSFADE_MS,
          easing: "ease-out",
        });
      },
    }),
  );
  // Only the current input may commit a preview. In particular a wheel timeout
  // must never save a subsequent spring's intermediate frame or move another desktop.
  const interruptWheel = useRef<(armSwallow?: boolean) => void>(() => {});
  const swipeOrigin = useRef<{ paneId: string; camera: InfinityCamera } | null>(null);
  /** Springs to `target` and saves it on `id`'s desktop once it lands exactly there. */
  const glideOn = (id: string, target: InfinityCamera) => {
    interruptWheel.current();
    motion.to(target, (end) => {
      live.sync(id, end);
      setDesktopCamera(id, end);
      refreshLayer.current();
    });
  };

  // The live camera follows the committed one (a commit, a command, a desktop switch). A
  // preview still pending on the previous desktop is saved there first (see sync), unless a
  // Centered swipe was interrupted mid-pull, which reverts its stretched offset first.
  const committedRef = useRef(committed);
  const syncedDesktopIdRef = useRef(desktopId);
  const { x: committedX, y: committedY, zoom: committedZoom } = committed;
  useLayoutEffect(() => {
    const desktopSwitched = syncedDesktopIdRef.current !== desktopId;
    syncedDesktopIdRef.current = desktopId;
    committedRef.current = { x: committedX, y: committedY, zoom: committedZoom };
    motion.stop();
    if (desktopSwitched && swipeOrigin.current) {
      swipeOrigin.current = null;
      live.revert();
    }
    live.sync(desktopId, committedRef.current);
  }, [committedX, committedY, committedZoom, desktopId, live, motion]);

  // A desktop shown for the first time keeps where it opened.
  useLayoutEffect(() => {
    if (metrics && !desktop.camera && placed) setDesktopCamera(desktopId, placed);
  }, [desktop.camera, desktopId, metrics, placed, setDesktopCamera]);

  // The world layer's transform: one uniform scale, so panes keep their 100% layout and never
  // reflow. A gesture costs one style write per frame and no render. While the camera moves
  // the layer is promoted (fast, scaled from its last raster); once it rests on the committed
  // camera the promotion is dropped, so text re-rasterizes sharp at the new zoom.
  useLayoutEffect(() => {
    let demote: ReturnType<typeof setTimeout> | undefined;
    const apply = (view: InfinityCamera) => {
      const element = worldRef.current;
      if (!element) return;
      element.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
      clearTimeout(demote);
      // A move under ~2px never promotes the layer; a real one drops it as soon as the
      // camera stops moving (not when a wheel's commit comes later).
      if (isPromotableMove(view, committedRef.current)) {
        noteCanvasMotion();
        element.style.willChange = "transform";
        demote = setTimeout(() => {
          element.style.willChange = "";
        }, LAYER_DEMOTE_MS);
      } else {
        element.style.willChange = "";
      }
    };
    refreshLayer.current = () => apply(live.get());
    apply(live.get());
    const unsubscribe = live.subscribe(apply);
    return () => {
      unsubscribe();
      clearTimeout(demote);
      refreshLayer.current = () => {};
    };
  }, [live, worldRef]);

  const metricsRef = useRef(metrics);
  useLayoutEffect(() => {
    metricsRef.current = metrics;
  });
  const panningRef = useRef(false);
  const lockedRef = useRef(locked);
  useLayoutEffect(() => {
    lockedRef.current = locked;
    const interruptedSwipe = !centered ? swipeOrigin.current : null;
    interruptWheel.current();
    if (interruptedSwipe) {
      live.revert();
      refreshLayer.current();
    }
  }, [desktopId, locked, centered, live]);

  // The canvas changed size (the inspector opened, closed or was resized, the window too):
  // the focused pane, if it was on screen, stays in view with the least camera move. The
  // zoom and the panes' layout never change for it. Full screen covers the canvas anyway.
  const previousMetrics = useRef(metrics);
  const focusedCell = desktop.panes.find((pane) => pane.id === desktop.focusedPaneId) ?? null;
  const focusedCellRef = useRef(focusedCell);
  focusedCellRef.current = focusedCell;
  useEffect(() => {
    const before = previousMetrics.current;
    previousMetrics.current = metrics;
    const focus = focusedCellRef.current;
    // Centered mode keeps the pane in the middle itself (see below).
    if (!metrics || !before || !focus || lockedRef.current || centeredRef.current) return;
    if (before.width === metrics.width && before.height === metrics.height) return;
    const view = motion.target() ?? live.get();
    if (infinityCellVisibleShare(view, before, focus) <= 0) return;
    const fit = zoomToInfinityPaneCamera(focus, metrics);
    const next =
      view.zoom <= 1 && metrics.height < before.height && fit.zoom < view.zoom
        ? fit
        : keepInfinityCellInView(view, metrics, focus);
    if (next === view) return;
    glideOn(desktopId, next);
    // glideOn is this render's; it only closes over stable values.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [desktopId, live, metrics, setDesktopCamera]);
  // Centered mode: the focused pane in the middle, animating there when the mode turns on,
  // the focus moves or the canvas changes size. Another desktop opens on it at once (the
  // desktop slide shows it already there). A swipe owns the camera while it follows.
  const centredDesktopRef = useRef(desktopId);
  const focusId = focusedCell?.id ?? null;
  const focusCol = focusedCell?.col ?? 0;
  const focusRow = focusedCell?.row ?? 0;
  const metricsWidth = metrics?.width ?? 0;
  const metricsHeight = metrics?.height ?? 0;
  const previousHeight = useRef(metricsHeight);
  useLayoutEffect(() => {
    const shrank = metricsHeight < previousHeight.current;
    previousHeight.current = metricsHeight;
    const switched = centredDesktopRef.current !== desktopId;
    centredDesktopRef.current = desktopId;
    const view = metricsRef.current;
    const focus = focusedCellRef.current;
    if (!centered || !view || !focus || locked || panningRef.current) return;
    const from = motion.target() ?? live.get();
    if (swipeOrigin.current?.paneId === focus.id) return;
    const zoom =
      (shrank || switched) && from.zoom <= 1
        ? Math.min(from.zoom, zoomToInfinityPaneCamera(focus, view).zoom)
        : from.zoom;
    const target = centreInfinityCamera(focus, zoom, view);
    if (sameCamera(from, target)) return;
    if (switched) {
      motion.stop();
      live.sync(desktopId, target);
      setDesktopCamera(desktopId, target);
      refreshLayer.current();
      return;
    }
    glideOn(desktopId, target);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [
    centered,
    desktopId,
    focusCol,
    focusId,
    focusRow,
    locked,
    live,
    metricsHeight,
    metricsWidth,
    // A new width moves the focused pane's middle: Centered mode glides back to it.
    paneWidth,
    setDesktopCamera,
  ]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const ctrl = trackHeldCtrlKey();
    const shownDesktop = () => activeInfinityDesktop(useInfinityStore.getState());

    /**
     * The plain-wheel gesture under way: "chat" scrolls the chat under it natively, "canvas"
     * pans; "pending" is a gesture over the chat whose axis is not read yet (it scrolls the
     * chat meanwhile). Latched until the wheel goes quiet, inertia included.
     */
    let gesture:
      | { readonly route: "chat" | "canvas" }
      | { readonly route: "pending"; readonly dx: number; readonly dy: number }
      | null = null;
    let gestureEnd: ReturnType<typeof setTimeout> | undefined;
    let lastCanvasWheelAt = -Infinity;
    let swallowWheel = false;
    let swallowWheelEnd: ReturnType<typeof setTimeout> | undefined;
    const armSwallowWheel = () => {
      swallowWheel = true;
      clearTimeout(swallowWheelEnd);
      swallowWheelEnd = setTimeout(() => {
        swallowWheel = false;
      }, INFINITY_SWIPE_END_MS);
    };
    const clearSwallowWheel = () => {
      swallowWheel = false;
      lastCanvasWheelAt = -Infinity;
      clearTimeout(swallowWheelEnd);
    };
    const routeFreeWheel = (event: WheelEvent, dx: number, dy: number) => {
      clearTimeout(gestureEnd);
      gestureEnd = setTimeout(() => {
        gesture = null;
      }, INFINITY_SWIPE_END_MS);
      if (gesture && gesture.route !== "pending") return gesture.route;
      const region = infinityChatRegion(event.target);
      if (!region) {
        gesture = { route: "canvas" };
        return gesture.route;
      }
      const sumX = (gesture?.route === "pending" ? gesture.dx : 0) + dx;
      const sumY = (gesture?.route === "pending" ? gesture.dy : 0) + dy;
      const axis = decideInfinityWheelAxis(sumX, sumY, event.deltaMode !== 0);
      if (axis === null) {
        gesture = { route: "pending", dx: sumX, dy: sumY };
        return gesture.route;
      }
      gesture = {
        route:
          axis === "x" &&
          !(event.target instanceof Element && scrollsSideways(event.target, region))
            ? "canvas"
            : "chat",
      };
      return gesture.route;
    };

    const wheel = (event: WheelEvent) => {
      const zooming = event.ctrlKey || event.metaKey;
      if (lockedRef.current) {
        // Full screen: the chat scrolls natively; a pinch must not zoom the page instead.
        if (zooming) event.preventDefault();
        return;
      }
      const move = readCameraWheel(event, element, ctrl.held());
      if (move.kind === "pan" && routeFreeWheel(event, move.dx, move.dy) !== "canvas") return;
      event.preventDefault();
      if (move.kind === "zoom") interruptWheel.current(false);
      else lastCanvasWheelAt = performance.now();
      if (panningRef.current || !metricsRef.current) return;
      motion.stop();
      const view = live.get();
      live.preview(
        move.kind === "zoom"
          ? zoomInfinityCameraAt(view, move.x, move.y, view.zoom * move.factor)
          : { ...view, x: view.x + move.dx, y: view.y + move.dy },
      );
      clearTimeout(settle);
      settle = setTimeout(live.commit, CANVAS_WHEEL_SETTLE_MS);
    };

    /** The swipe under way: "native" while the chat under it scrolls itself. */
    let swipe: (InfinitySwipe & { readonly start: InfinityCamera }) | "native" | null = null;
    /** A swipe's travel over the chat before its axis is read (it scrolls the chat meanwhile). */
    let undecided: { dx: number; dy: number } | null = null;
    let swipeEnd: ReturnType<typeof setTimeout> | undefined;
    interruptWheel.current = (armSwallow = true) => {
      const hadCanvasWheel =
        gesture?.route === "canvas" ||
        gesture?.route === "pending" ||
        (swipe !== null && swipe !== "native") ||
        undecided !== null ||
        performance.now() - lastCanvasWheelAt <= INFINITY_SWIPE_END_MS;
      lastCanvasWheelAt = -Infinity;
      clearTimeout(settle);
      clearTimeout(gestureEnd);
      clearTimeout(swipeEnd);
      gesture = null;
      swipe = null;
      swipeOrigin.current = null;
      undecided = null;
      // Swallow any remaining momentum until the wheel goes quiet (across mode/command/desktop switches).
      if (armSwallow && hadCanvasWheel) armSwallowWheel();
    };
    const focusOf = () => {
      const current = shownDesktop();
      return current.panes.find((pane) => pane.id === current.focusedPaneId) ?? null;
    };
    const step = (axis: InfinitySwipeAxis, direction: 1 | -1) => {
      const current = shownDesktop();
      if (!current.panes.some((pane) => pane.id === current.focusedPaneId)) return null;
      return infinityPaneInDirection(
        current.panes,
        current.focusedPaneId,
        axis === "x" ? direction : 0,
        axis === "y" ? direction : 0,
      );
    };
    const hasDesktop = (direction: 1 | -1) =>
      adjacentInfinityDesktopId(useInfinityStore.getState(), direction) !== null;
    /** Springs the camera to `target`, saved on the desktop it belongs to when it lands. */
    const glide = (target: InfinityCamera, velocity: InfinityCameraVelocity) => {
      const id = shownDesktop().id;
      motion.to(
        target,
        (end) => {
          live.sync(id, end);
          setDesktopCamera(id, end);
          refreshLayer.current();
        },
        velocity,
      );
    };
    /** Acts on a decided swipe: the next pane, the next desktop, or back, with its velocity. */
    const finish = (
      current: InfinitySwipe & { readonly start: InfinityCamera },
      decision: ReturnType<typeof decideInfinitySwipe>,
    ) => {
      swipeOrigin.current = null;
      const metricsNow = metricsRef.current;
      // The content's release velocity (px per ms) is the camera's, along the swipe's axis.
      const speed = (current.release?.velocity ?? 0) * 1000;
      const velocity: InfinityCameraVelocity =
        current.axis === "x" ? { x: speed, y: 0, zoom: 0 } : { x: 0, y: speed, zoom: 0 };
      if (decision.kind === "pane" && metricsNow) {
        const target = step(current.axis, decision.direction);
        if (target) {
          const goal = centreInfinityCamera(target, current.start.zoom, metricsNow);
          const axis = current.axis;
          const distance = Math.abs(goal[axis] - live.get()[axis]);
          // A critically damped spring can still overshoot if released faster than ω × distance.
          const maxSpeed = Math.sqrt(springStiffness(INFINITY_CAMERA_SPRING)) * distance;
          const launch = Math.sign(speed) * Math.min(Math.abs(speed), maxSpeed);
          glide(goal, { ...velocity, [axis]: launch });
          useInfinityStore.getState().setFocusedPane(shownDesktop().id, target.id);
          return;
        }
      }
      if (decision.kind === "desktop") {
        const store = useInfinityStore.getState();
        const next = adjacentInfinityDesktopId(store, decision.direction);
        if (next) {
          // This desktop keeps its centred camera, not the stretched band; the slide carries
          // the swipe's velocity.
          motion.stop();
          live.preview(current.start);
          live.commit();
          setNextInfinityDesktopSlideVelocity(speed);
          store.setActiveDesktop(next);
          return;
        }
      }
      // Back (the rubber band too), with the release velocity.
      glide(current.start, velocity);
    };
    /** Decides a released swipe (or a notch) and swallows the rest of it. */
    const settleSwipe = (current: InfinitySwipe & { readonly start: InfinityCamera }) => {
      const pitch =
        (current.axis === "x" ? infinityPitchX() : INFINITY_PITCH_Y) * current.start.zoom;
      const decision = decideInfinitySwipe(current, {
        pitch,
        hasPane: (direction) => step(current.axis, direction) !== null,
        hasDesktop,
      });
      if (decision.kind === "follow") return false;
      swipe = { ...current, done: true };
      finish(current, decision);
      return true;
    };
    /** The wheel went quiet: the fallback release (mice, devices with no momentum). */
    const endSwipe = () => {
      const current = swipe;
      swipe = null;
      undecided = null;
      if (!current || current === "native" || current.done) return;
      if (!metricsRef.current) {
        swipeOrigin.current = null;
        return;
      }
      settleSwipe({ ...releaseInfinitySwipe(current, performance.now()), start: current.start });
      swipe = null;
    };
    const centeredWheel = (event: WheelEvent): boolean => {
      if (!centeredRef.current || lockedRef.current) {
        if (swipe) {
          swipe = null;
        }
        return false;
      }
      const metricsNow = metricsRef.current;
      if (event.ctrlKey || event.metaKey) {
        // A pinch or ⌘+wheel zooms about the focused pane's middle, so it stays centred.
        event.preventDefault();
        if (!metricsNow || panningRef.current) return true;
        const focus = focusOf();
        if (!focus) return true;
        interruptWheel.current(false);
        motion.stop();
        const move = readCameraWheel(event, element, ctrl.held());
        const view = live.get();
        if (move.kind === "zoom") {
          live.preview(centreInfinityCamera(focus, view.zoom * move.factor, metricsNow));
          clearTimeout(settle);
          settle = setTimeout(live.commit, CANVAS_WHEEL_SETTLE_MS);
        }
        return true;
      }
      const move = readCameraWheel(event, element, false);
      if (move.kind !== "pan") return true;
      if (swipe === null) {
        const notch = event.deltaMode !== 0;
        let axis: InfinitySwipeAxis = Math.abs(move.dx) > Math.abs(move.dy) ? "x" : "y";
        let travel = axis === "x" ? move.dx : move.dy;
        const region = infinityChatRegion(event.target);
        if (region) {
          // Over a chat: up and down scroll it, for the whole swipe; only a clearly
          // sideways swipe (once it has travelled enough to tell) moves to the next pane,
          // unless what is under the pointer scrolls sideways itself.
          const sumX = (undecided?.dx ?? 0) + move.dx;
          const sumY = (undecided?.dy ?? 0) + move.dy;
          const read = decideInfinityWheelAxis(sumX, sumY, notch);
          if (read === null) {
            undecided = { dx: sumX, dy: sumY };
            return true;
          }
          undecided = null;
          if (
            read === "y" ||
            (event.target instanceof Element && scrollsSideways(event.target, region))
          ) {
            swipe = "native";
            return true;
          }
          axis = "x";
          travel = sumX;
        }
        event.preventDefault();
        lastCanvasWheelAt = performance.now();
        const from = focusOf();
        if (!metricsNow || !from || panningRef.current) return true;
        clearTimeout(settle);
        // Follow from the actual presentation, including a half-finished glide.
        // The snap destination is still measured from the selected cell.
        const camera = live.get();
        swipeOrigin.current = { paneId: from.id, camera };
        const zoom = camera.zoom;
        motion.stop();
        swipe = {
          ...startInfinitySwipe(axis, event.timeStamp, travel, notch),
          start: centreInfinityCamera(from, zoom, metricsNow),
        };
      } else if (swipe === "native") {
        return true;
      } else {
        event.preventDefault();
        lastCanvasWheelAt = performance.now();
        // Decided: the rest of this swipe, its inertial tail included, moves nothing.
        if (swipe.done) return true;
        swipe = {
          ...continueInfinitySwipe(swipe, event.timeStamp, swipe.axis === "x" ? move.dx : move.dy),
          start: swipe.start,
        };
      }
      const current = swipe;
      // Released (the momentum tail began) or a notch: decided now, never mid-gesture.
      if (settleSwipe(current)) return true;
      const pitch =
        (current.axis === "x" ? infinityPitchX() : INFINITY_PITCH_Y) * current.start.zoom;
      const offset = infinitySwipeOffset(
        current,
        pitch,
        (direction) => step(current.axis, direction) !== null,
      );
      const origin = swipeOrigin.current?.camera ?? current.start;
      live.preview(
        current.axis === "x"
          ? { ...origin, x: origin.x + offset }
          : { ...origin, y: origin.y + offset },
      );
      return true;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented) return;
      if (swallowWheel && !lockedRef.current) {
        if (event.ctrlKey || event.metaKey) {
          clearSwallowWheel();
        } else {
          event.preventDefault();
          armSwallowWheel();
          return;
        }
      }
      if (!centeredWheel(event)) {
        wheel(event);
        return;
      }
      if (!swipe && !undecided) return;
      clearTimeout(swipeEnd);
      const tracking = swipe && swipe !== "native" && !swipe.done && !swipe.notch;
      swipeEnd = setTimeout(endSwipe, tracking ? INFINITY_SWIPE_RELEASE_MS : INFINITY_SWIPE_END_MS);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onWheel);
      ctrl.dispose();
      interruptWheel.current = () => {};
      motion.stop();
      clearTimeout(settle);
      clearTimeout(swipeEnd);
      clearTimeout(gestureEnd);
      clearTimeout(swallowWheelEnd);
      live.commit();
    };
  }, [live, motion, setDesktopCamera, viewportRef]);

  return useMemo(() => {
    if (!metrics) return null;
    const save = (target: InfinityCamera) => {
      setDesktopCamera(desktopId, target);
      refreshLayer.current();
    };
    const go = (target: InfinityCamera) => {
      interruptWheel.current();
      if (sameCamera(live.get(), target) && !motion.target()) {
        live.sync(desktopId, target);
        return save(target);
      }
      // A running move is retargeted, keeping its velocity (keys pressed quickly glide on).
      motion.to(target, (end) => {
        live.sync(desktopId, end);
        save(end);
      });
    };
    /** The camera a command starts from: a running move's end, else what shows. */
    const base = () => motion.target() ?? live.get();
    const focus = () => desktop.panes.find((pane) => pane.id === desktop.focusedPaneId) ?? null;
    /** Centered mode: zooms keep the focused pane in the middle. */
    const zoomAbout = (from: InfinityCamera, zoom: number) => {
      const focused = focus();
      return centered && focused
        ? centreInfinityCamera(focused, zoom, metrics)
        : zoomInfinityCameraAround(from, metrics, zoom, focused);
    };
    const freePan = () => useInfinityStore.getState().setCentered(false);
    return {
      live,
      committed,
      go,
      settle: () => {
        interruptWheel.current();
        motion.stop();
        live.preview(live.get());
        live.commit();
      },
      centre: (cell) => go(centreInfinityCamera(cell, base().zoom, metrics)),
      zoomStep: (direction) => {
        const from = base();
        const zoom = nextInfinityZoomStep(from.zoom, direction);
        if (zoom !== null) go(zoomAbout(from, zoom));
      },
      zoomTo: (zoom) => go(zoomAbout(base(), zoom)),
      // Fitting every pane cannot keep one in the middle: it leaves Centered mode.
      fitAll: () => {
        freePan();
        go(fitAllInfinityCamera(desktop.panes, metrics));
      },
      zoomToPane: (cell) => go(zoomToInfinityPaneCamera(cell, metrics)),
      revealNewPane: (cell) => go(newInfinityPaneCamera(base(), cell, metrics)),
      revealForTyping: (cell) => {
        const from = base();
        go(
          from.zoom < INFINITY_NEW_PANE_MIN_ZOOM
            ? newInfinityPaneCamera(from, cell, metrics)
            : centered
              ? centreInfinityCamera(cell, from.zoom, metrics)
              : keepInfinityCellInView(from, metrics, cell),
        );
      },
      centreOnWorldPoint: (x, y) => {
        freePan();
        go(centreInfinityCameraOnPoint(x, y, base().zoom, metrics));
      },
      // Centered mode shows a pane by putting it in the middle.
      keepInView: (cell) =>
        go(
          centered
            ? centreInfinityCamera(cell, base().zoom, metrics)
            : keepInfinityCellInView(base(), metrics, cell),
        ),
      setPanning: (panning) => {
        panningRef.current = panning;
        if (panning) {
          interruptWheel.current();
          motion.stop();
        }
      },
      freePan,
    } satisfies InfinityCameraApi;
  }, [
    centered,
    committed,
    desktop.focusedPaneId,
    desktop.panes,
    desktopId,
    live,
    metrics,
    motion,
    setDesktopCamera,
  ]);
}
