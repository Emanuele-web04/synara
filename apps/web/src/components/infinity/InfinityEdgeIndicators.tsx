import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useTranslation } from "~/i18n";
import {
  infinityEdgeIndicators,
  type InfinityDesktop,
  type InfinityEdgeIndicator,
  type InfinityMetrics,
  type InfinityRect,
} from "~/infinity.logic";
import { ChevronRightIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { StatusDot } from "../ui/status-chip";
import type { InfinityCameraApi } from "./useInfinityCamera";
import { useInfinityAttentionThreadIds, useInfinityStatusPills } from "./useInfinityThreads";

/**
 * Space kept between a marker's centre and the canvas's edges: more than half a marker (with
 * a two-digit count) across, half its height and a little down.
 */
const EDGE_INSET_X_PX = 34;
const EDGE_INSET_Y_PX = 20;

/** Space kept around the minimap. */
const MINIMAP_GAP_PX = 6;
/** Markers closer than this merge into one. */
const MERGE_DISTANCE_PX = 36;

const NO_INDICATORS: readonly InfinityEdgeIndicator[] = [];

const keyOf = (indicators: readonly InfinityEdgeIndicator[]) =>
  indicators.map((indicator) => indicator.paneIds.join(",")).join("|");

/** Puts a marker where it belongs and turns its chevron toward its panes. */
function placeIndicator(
  node: { readonly element: HTMLElement; readonly chevron: HTMLElement | null },
  indicator: InfinityEdgeIndicator,
): void {
  node.element.style.transform = `translate3d(${indicator.x}px, ${indicator.y}px, 0) translate(-50%, -50%)`;
  if (node.chevron) node.chevron.style.transform = `rotate(${indicator.angle}rad)`;
}

export const InfinityEdgeIndicators = memo(function InfinityEdgeIndicators({
  desktop,
  camera,
  metrics,
  paneWidth,
  hidden,
  onReveal,
}: {
  desktop: InfinityDesktop;
  camera: InfinityCameraApi;
  metrics: InfinityMetrics;
  /** The panes' width (the geometry reads it itself): markers are placed again when it changes. */
  paneWidth: number;
  /** Full screen: no markers over the maximized pane. */
  hidden: boolean;
  onReveal: (paneId: string) => void;
}) {
  const { t } = useTranslation();
  const threadIds = useMemo(() => desktop.panes.map((pane) => pane.threadId), [desktop.panes]);
  const attention = useInfinityAttentionThreadIds(threadIds);
  const panes = useMemo(
    () => desktop.panes.filter((pane) => attention.has(pane.threadId)),
    [attention, desktop.panes],
  );
  const pills = useInfinityStatusPills(panes.map((pane) => pane.threadId));
  const layerRef = useRef<HTMLDivElement | null>(null);
  const elements = useRef(
    new Map<string, { readonly element: HTMLElement; readonly chevron: HTMLElement | null }>(),
  );
  const [indicators, setIndicators] = useState<readonly InfinityEdgeIndicator[]>(NO_INDICATORS);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (hidden || panes.length === 0 || !layer) {
      setIndicators(NO_INDICATORS);
      return;
    }
    const layerBox = layer.getBoundingClientRect();
    // The bottom-right corner (the minimap).
    const minimap = layer.parentElement
      ?.querySelector("[data-infinity-corner]")
      ?.getBoundingClientRect();
    const avoid: InfinityRect | null = minimap
      ? {
          left: minimap.left - layerBox.left - MINIMAP_GAP_PX,
          top: minimap.top - layerBox.top - MINIMAP_GAP_PX,
          width: minimap.width + 2 * MINIMAP_GAP_PX,
          height: minimap.height + 2 * MINIMAP_GAP_PX,
        }
      : null;
    const area: InfinityRect = {
      left: EDGE_INSET_X_PX,
      top: EDGE_INSET_Y_PX,
      width: Math.max(0, metrics.width - 2 * EDGE_INSET_X_PX),
      height: Math.max(0, metrics.height - 2 * EDGE_INSET_Y_PX),
    };
    let key: string | null = null;
    const update = (view: ReturnType<typeof camera.live.get>) => {
      const next = infinityEdgeIndicators({
        camera: view,
        metrics,
        panes,
        area,
        avoid,
        mergeDistance: MERGE_DISTANCE_PX,
      });
      const nextKey = keyOf(next);
      if (nextKey !== key) {
        // Markers came, went or merged: one render. Otherwise they only move, outside React.
        key = nextKey;
        setIndicators(next.length === 0 ? NO_INDICATORS : next);
        return;
      }
      for (const indicator of next) {
        const element = elements.current.get(indicator.paneIds[0]!);
        if (element) placeIndicator(element, indicator);
      }
    };
    update(camera.live.get());
    return camera.live.subscribe(update);
  }, [camera, hidden, metrics, paneWidth, panes]);

  const pillByPaneId = new Map(panes.map((pane, index) => [pane.id, pills[index] ?? null]));
  return (
    <div
      ref={layerRef}
      data-infinity-edge-indicators=""
      className={cn(
        "pointer-events-none absolute inset-0 z-20 overflow-hidden",
        // Out of the way while a pane is dragged, like the minimap.
        "[[data-canvas-dragging]_&]:opacity-0",
        hidden && "hidden",
      )}
    >
      {indicators.map((indicator) => {
        const paneId = indicator.paneIds[0]!;
        const pill = pillByPaneId.get(paneId) ?? null;
        const count = indicator.paneIds.length;
        return (
          <button
            key={paneId}
            ref={(element) => {
              if (!element) return;
              elements.current.set(paneId, {
                element,
                chevron: element.querySelector<HTMLElement>("[data-infinity-edge-chevron]"),
              });
              return () => {
                elements.current.delete(paneId);
              };
            }}
            type="button"
            data-infinity-edge-indicator={paneId}
            aria-label={
              count > 1
                ? t("workspace:infinityShowAttentionPanes", { count })
                : t("workspace:infinityShowAttentionPane")
            }
            className="pointer-events-auto absolute top-0 left-0 flex h-6 items-center gap-1 rounded-full border border-[var(--app-surface-divider)] bg-[var(--color-background-surface)] px-1.5 font-system-ui text-ui-xs text-foreground shadow-sm/5"
            style={{
              transform: `translate(${indicator.x}px, ${indicator.y}px) translate(-50%, -50%)`,
            }}
            onClick={() => onReveal(paneId)}
          >
            <span
              data-infinity-edge-chevron=""
              className="flex text-muted-foreground"
              style={{ transform: `rotate(${indicator.angle}rad)` }}
            >
              <ChevronRightIcon className="size-3.5" />
            </span>
            {pill ? <StatusDot className={pill.dotClass} /> : null}
            {count > 1 ? <span className="tabular-nums">{count}</span> : null}
          </button>
        );
      })}
    </div>
  );
});
