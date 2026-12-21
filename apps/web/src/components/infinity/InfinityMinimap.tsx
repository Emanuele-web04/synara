import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  infinityMinimapFrame,
  infinityMinimapPaneRect,
  type InfinityCamera,
  type InfinityDesktop,
  type InfinityMetrics,
} from "~/infinity.logic";
import { useTranslation } from "~/i18n";
import { DISCLOSURE_FADE_MOTION_CLASS } from "~/lib/disclosureMotion";
import { cn } from "~/lib/utils";
import {
  COMPOSER_COMMAND_MENU_SURFACE_CLASS_NAME,
  COMPOSER_PICKER_RADIUS_CLASS_NAME,
} from "../chat/composerPickerStyles";
import { followPointer } from "./followPointer";
import type { InfinityCameraApi } from "./useInfinityCamera";
import { useInfinityStatusPills } from "./useInfinityThreads";

const MINIMAP_MAX_WIDTH = 168;
const MINIMAP_MAX_HEIGHT = 104;
/** The map's corner beside the centred dock, on each side: its width, its border and its inset. */
export const INFINITY_MINIMAP_RESERVE_PX = MINIMAP_MAX_WIDTH + 2 + 8;
/** Pointer travel before a press on the view rect is a drag rather than a click. */
const DRAG_SLOP_PX = 2;

export const InfinityMinimap = memo(function InfinityMinimap({
  desktop,
  camera,
  metrics,
  paneWidth,
}: {
  desktop: InfinityDesktop;
  camera: InfinityCameraApi;
  metrics: InfinityMetrics;
  /** The panes' width (the geometry reads it itself): the map is redrawn when it changes. */
  paneWidth: number;
}) {
  const { t } = useTranslation();
  const frame = useMemo(
    () => infinityMinimapFrame(desktop.panes, MINIMAP_MAX_WIDTH, MINIMAP_MAX_HEIGHT),
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [desktop.panes, paneWidth],
  );
  const pills = useInfinityStatusPills(desktop.panes.map((pane) => pane.threadId));
  const cancelDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cancelDrag.current?.(), [desktop.id]);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const live = camera.live;

  useLayoutEffect(() => {
    if (!frame) return;
    let lastWidth = -1;
    let lastHeight = -1;
    const apply = (view: InfinityCamera) => {
      const element = viewRef.current;
      if (!element) return;
      const x = (-view.x / view.zoom - frame.worldLeft) * frame.scale;
      const y = (-view.y / view.zoom - frame.worldTop) * frame.scale;
      element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      const width = (metrics.width / view.zoom) * frame.scale;
      const height = (metrics.height / view.zoom) * frame.scale;
      if (width !== lastWidth) {
        lastWidth = width;
        element.style.width = `${width}px`;
      }
      if (height !== lastHeight) {
        lastHeight = height;
        element.style.height = `${height}px`;
      }
    };
    apply(live.get());
    return live.subscribe(apply);
  }, [frame, live, metrics]);

  if (!frame) return null;

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || cancelDrag.current) return;
    event.preventDefault();
    // Moving the view by the map is a free pan: Centered mode turns off.
    camera.freePan();
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    const onView = viewRef.current?.contains(event.target as Node) ?? false;
    if (!onView) {
      camera.centreOnWorldPoint(
        frame.worldLeft + (event.clientX - rect.left) / frame.scale,
        frame.worldTop + (event.clientY - rect.top) / frame.scale,
      );
      return;
    }
    // Dragging the view rect pans the canvas with it, live; the pointer is captured, so a
    // release anywhere (an embedded frame included) ends the drag.
    const startX = event.clientX;
    const startY = event.clientY;
    const start = live.get();
    let dragging = false;
    const end = () => {
      cancelDrag.current = null;
      if (!dragging) return;
      camera.setPanning(false);
      live.commit();
    };
    const stop = followPointer(element, event.pointerId, {
      move: (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (!dragging) {
          if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
          dragging = true;
          camera.setPanning(true);
        }
        live.preview({
          ...start,
          x: start.x - (dx / frame.scale) * start.zoom,
          y: start.y - (dy / frame.scale) * start.zoom,
        });
      },
      end,
    });
    cancelDrag.current = () => {
      stop();
      end();
    };
  };

  return (
    <div
      // Placed by the canvas's corner, beside the dock.
      className="pointer-events-none"
    >
      <div
        role="group"
        aria-label={t("workspace:infinityMinimap")}
        data-infinity-minimap=""
        className={cn(
          COMPOSER_COMMAND_MENU_SURFACE_CLASS_NAME,
          COMPOSER_PICKER_RADIUS_CLASS_NAME,
          DISCLOSURE_FADE_MOTION_CLASS,
          "pointer-events-auto relative box-content touch-none overflow-hidden p-0 opacity-90 hover:opacity-100",
          // Out of the way while a pane is dragged.
          "[[data-canvas-dragging]_&]:pointer-events-none [[data-canvas-dragging]_&]:opacity-0",
        )}
        style={{ width: frame.width, height: frame.height }}
        onPointerDown={onPointerDown}
      >
        {desktop.panes.map((pane, index) => {
          const rect = infinityMinimapPaneRect(frame, pane);
          const pill = pills[index] ?? null;
          const focused = pane.id === desktop.focusedPaneId;
          return (
            <span
              key={pane.id}
              aria-hidden
              data-infinity-minimap-pane={pane.id}
              data-focused={focused ? "" : undefined}
              className={cn(
                "pointer-events-none absolute rounded-[2px]",
                // Status colour (the sidebar's dots); the focused pane is the brightest fill,
                // never an outline that could read as the view rect.
                pill
                  ? cn(pill.dotClass, focused ? "opacity-100" : "opacity-55")
                  : focused
                    ? "bg-foreground/70"
                    : "bg-muted-foreground/30",
              )}
              style={rect}
            />
          );
        })}
        <div
          ref={viewRef}
          data-infinity-minimap-view=""
          className="absolute top-0 left-0 cursor-grab rounded-[3px] border border-foreground/55 bg-foreground/5 active:cursor-grabbing"
        />
      </div>
    </div>
  );
});
