import { memo, type Ref } from "react";

import {
  INFINITY_GUTTER,
  INFINITY_TITLE_CHIP_BELOW_ZOOM,
  infinityCellWorldRect,
  type InfinityCamera,
  type InfinityPane,
} from "~/infinity.logic";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { StatusDot } from "../ui/status-chip";
import { INFINITY_PANE_WIDTH_VARIABLE } from "./InfinityPaneResize";
import { InfinityWorkingChildren } from "./InfinityWorkingChildren";
import { useInfinityPaneThread, useInfinityStatusPill } from "./useInfinityThreads";

const lastTitleZoom = new WeakMap<HTMLElement, number>();

/**
 * Writes the live camera to the chip layer: pans via GPU transform on its track and only writes
 * `--infinity-zoom` when zoom changes, so panning zoomed out triggers zero layout or chip recalcs.
 */
export function applyInfinityTitleCamera(layer: HTMLElement, view: InfinityCamera): void {
  if (view.zoom >= INFINITY_TITLE_CHIP_BELOW_ZOOM) {
    if (layer.dataset.titles !== "off") layer.dataset.titles = "off";
    return;
  }
  const track = layer.firstElementChild as HTMLElement | null;
  if (track) {
    track.style.transform = `translate3d(${view.x}px, ${view.y}px, 0)`;
  }
  if (lastTitleZoom.get(layer) !== view.zoom) {
    lastTitleZoom.set(layer, view.zoom);
    layer.style.setProperty("--infinity-zoom", String(view.zoom));
  }
  if (layer.dataset.titles !== "on") layer.dataset.titles = "on";
}

const TitleChip = memo(function TitleChip({ pane }: { pane: InfinityPane }) {
  const { t } = useTranslation();
  const thread = useInfinityPaneThread(pane.threadId);
  const status = useInfinityStatusPill(pane.threadId);
  const title = thread.kind === "missing" ? t("workspace:infinityPaneUnavailable") : thread.title;
  const box = infinityCellWorldRect(pane);
  return (
    <div
      data-infinity-title-chip={pane.id}
      className="absolute top-0 left-0 flex min-w-0 p-1"
      style={{
        // Across, from the panes' width variable (InfinityPaneResize), like the panes.
        transform: `translate3d(calc(${pane.col} * (var(${INFINITY_PANE_WIDTH_VARIABLE}) + ${INFINITY_GUTTER}px) * var(--infinity-zoom)), calc(${box.top}px * var(--infinity-zoom)), 0)`,
        maxWidth: `calc(var(${INFINITY_PANE_WIDTH_VARIABLE}) * var(--infinity-zoom))`,
        maxHeight: `calc(${box.height}px * var(--infinity-zoom))`,
      }}
    >
      <span className="flex min-w-0 items-center gap-1.5 overflow-hidden rounded-md border border-[var(--app-surface-divider)] bg-[var(--color-background-surface)] px-1.5 py-0.5 font-system-ui text-ui-xs text-foreground">
        {status ? <StatusDot className={status.dotClass} /> : null}
        <span className="min-w-0 truncate">{title}</span>
        <InfinityWorkingChildren threadId={pane.threadId} />
      </span>
    </div>
  );
});

export const InfinityTitleChips = memo(function InfinityTitleChips({
  layerRef,
  panes,
  hidden,
}: {
  layerRef: Ref<HTMLDivElement>;
  /** The panes in (or near) view. */
  panes: readonly InfinityPane[];
  /** Full screen: no chips over the maximized pane. */
  hidden: boolean;
}) {
  return (
    <div
      ref={layerRef}
      aria-hidden
      data-infinity-title-layer=""
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden data-[titles=off]:hidden",
        hidden && "hidden",
      )}
    >
      <div className="absolute top-0 left-0 h-0 w-0">
        {panes.map((pane) => (
          <TitleChip key={pane.id} pane={pane} />
        ))}
      </div>
    </div>
  );
});
