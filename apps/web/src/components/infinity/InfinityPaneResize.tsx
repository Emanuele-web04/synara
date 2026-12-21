import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  INFINITY_CELL_HEIGHT,
  INFINITY_CELL_WIDTH,
  INFINITY_GUTTER,
  INFINITY_PITCH_Y,
  clampInfinityCellWidth,
  infinityCellWidth,
  type InfinityCamera,
  type InfinityPane,
} from "~/infinity.logic";
import { useInfinityStore } from "~/infinityStore";
import { useTranslation } from "~/i18n";
import { followPointer } from "./followPointer";
import type { InfinityCameraApi } from "./useInfinityCamera";

/** The CSS variable the panes' boxes (and their title chips) take their width from. */
export const INFINITY_PANE_WIDTH_VARIABLE = "--infinity-pane-width";

/** The style that sets the panes' width variable on the layer around them. */
export function infinityPaneWidthStyle(width: number): CSSProperties {
  return { [INFINITY_PANE_WIDTH_VARIABLE]: `${width}px` } as CSSProperties;
}

/**
 * How far a handle reaches past the gutter into the panes on either side: 3 screen px at any
 * zoom (the world layer sets `--infinity-world-zoom`), so it stays easy to catch zoomed out.
 */
const HANDLE_OVERLAP = "calc(3px / var(--infinity-world-zoom, 1))";

/** The camera that keeps column `col`'s left edge in place when the width goes `from` → `to`. */
function keepColumnInPlace(
  camera: InfinityCamera,
  col: number,
  from: number,
  to: number,
): InfinityCamera {
  return { ...camera, x: camera.x - col * (to - from) * camera.zoom };
}

export const InfinityPaneResizeHandles = memo(function InfinityPaneResizeHandles({
  panes,
  focusedPaneId,
  camera,
  widthHost,
}: {
  /** The panes in (or near) view: each gets a handle on its right edge. */
  panes: readonly InfinityPane[];
  /** Its handle shows the grip without a hover. */
  focusedPaneId: string | null;
  camera: InfinityCameraApi;
  /** The layer that carries the width variable, written directly while a handle drags. */
  widthHost: { readonly current: HTMLElement | null };
}) {
  const { t } = useTranslation();
  const setPaneWidth = useInfinityStore((state) => state.setPaneWidth);
  const [resizingPaneId, setResizingPaneId] = useState<string | null>(null);

  const cancelResize = useRef<(() => void) | null>(null);
  const desktopId = useInfinityStore((state) => state.activeDesktopId);
  useLayoutEffect(() => () => cancelResize.current?.(), [desktopId]);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>, pane: InfinityPane) => {
    if (event.button !== 0) return;
    const host = widthHost.current;
    if (!host) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    cancelResize.current?.();
    // A glide under way ends where it is: the drag measures from a camera at rest.
    camera.settle();
    camera.setPanning(true);
    const start = camera.live.get();
    const startWidth = infinityCellWidth();
    const startX = event.clientX;
    let width = startWidth;
    setResizingPaneId(pane.id);
    const finish = (released: boolean) => {
      cancelResize.current = null;
      camera.setPanning(false);
      setResizingPaneId(null);
      if (!released) {
        host.style.setProperty(INFINITY_PANE_WIDTH_VARIABLE, `${startWidth}px`);
        if (useInfinityStore.getState().activeDesktopId === desktopId) camera.live.revert();
        return;
      }
      if (width !== startWidth) setPaneWidth(width);
      camera.settle();
    };
    const stop = followPointer(handle, pointerId, {
      move: (moveEvent) => {
        width = clampInfinityCellWidth(startWidth + (moveEvent.clientX - startX) / start.zoom);
        host.style.setProperty(INFINITY_PANE_WIDTH_VARIABLE, `${width}px`);
        camera.live.preview(keepColumnInPlace(start, pane.col, startWidth, width));
      },
      end: finish,
    });
    cancelResize.current = () => {
      stop();
      finish(false);
    };
  };

  const resetWidth = (pane: InfinityPane) => {
    const startWidth = infinityCellWidth();
    if (startWidth === INFINITY_CELL_WIDTH) return;
    camera.settle();
    const start = camera.live.get();
    setPaneWidth(INFINITY_CELL_WIDTH);
    camera.live.preview(keepColumnInPlace(start, pane.col, startWidth, INFINITY_CELL_WIDTH));
    camera.settle();
  };

  const label = t("workspace:infinityPaneWidth");
  const hint = t("workspace:infinityPaneWidthHint");
  return (
    <>
      {panes.map((pane) => (
        <div
          key={pane.id}
          role="separator"
          aria-orientation="vertical"
          aria-label={label}
          title={hint}
          data-infinity-pane-resize={pane.id}
          data-active={resizingPaneId === pane.id ? "" : undefined}
          data-focused={pane.id === focusedPaneId ? "" : undefined}
          className="group/pane-resize absolute z-10 flex cursor-col-resize touch-none items-center justify-center"
          style={{
            left: `calc(${pane.col} * (var(${INFINITY_PANE_WIDTH_VARIABLE}) + ${INFINITY_GUTTER}px) + var(${INFINITY_PANE_WIDTH_VARIABLE}) - ${HANDLE_OVERLAP})`,
            top: pane.row * INFINITY_PITCH_Y,
            width: `calc(${INFINITY_GUTTER}px + 2 * ${HANDLE_OVERLAP})`,
            height: INFINITY_CELL_HEIGHT,
          }}
          onPointerDown={(event) => startResize(event, pane)}
          onDoubleClick={(event) => {
            event.stopPropagation();
            resetWidth(pane);
          }}
        >
          {/* A hairline down the gutter while hovered or dragged. */}
          <span
            aria-hidden
            className="absolute inset-y-6 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-transparent transition-colors duration-150 group-hover/pane-resize:bg-info/50 group-data-[active]/pane-resize:bg-info motion-reduce:transition-none"
          />
          {/* The grip, the same size on screen at any zoom: the focused pane's always, the
              others' on hover; the hairline stands in for it while it drags. */}
          {resizingPaneId === pane.id ? null : (
            <span
              aria-hidden
              data-infinity-pane-resize-grip=""
              className="relative rounded-full bg-muted-foreground/40 opacity-0 transition-opacity duration-150 group-hover/pane-resize:opacity-100 group-data-[focused]/pane-resize:opacity-100 motion-reduce:transition-none"
              style={{
                width: "calc(4px / var(--infinity-world-zoom, 1))",
                height: "calc(36px / var(--infinity-world-zoom, 1))",
              }}
            />
          )}
        </div>
      ))}
    </>
  );
});
