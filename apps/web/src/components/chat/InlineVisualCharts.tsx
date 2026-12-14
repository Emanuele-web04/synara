// FILE: InlineVisualCharts.tsx
// Purpose: The chart blocks of a native inline visual: labeled horizontal bars (a before/after
//          item as one row, its old value faint behind the new one) and a measured, hoverable
//          line chart. Laid out by the visual's own width, and drawn at the column's real
//          pixel width so text and strokes stay crisp at every size.
// Layer: Chat transcript row content
// Exports: InlineVisualBarChart, InlineVisualLineChart

import type { InlineVisualBlock } from "@synara/contracts";
import { useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import {
  axisLabelIndexes,
  barDomains,
  barSpan,
  formatVisualNumber,
  isImprovement,
  niceAxisTicks,
  percentChange,
  type BarDomain,
} from "./inlineVisualBlocks.logic";
import { InlineVisualSurface, SeriesSwatch, seriesColor } from "./InlineVisualSurface";
import { useTranslation } from "~/i18n";

type BarChartBlock = Extract<InlineVisualBlock, { type: "bar-chart" }>;
type BarItem = BarChartBlock["items"][number];
type LineChartBlock = Extract<InlineVisualBlock, { type: "line-chart" }>;

export function InlineVisualBarChart({ block }: { readonly block: BarChartBlock }) {
  const { t } = useTranslation();

  const items =
    block.sort === "value" ? block.items.toSorted((a, b) => b.value - a.value) : block.items;
  const compared = items.some((item) => item.baseline !== undefined);
  const domains = barDomains(items);
  const anyHighlight = items.some((item) => item.highlight);
  return (
    <InlineVisualSurface
      title={block.title}
      aside={
        compared ? (
          <span className="flex items-center gap-3 text-chat-sm text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-full bg-[var(--chart-muted)]" />
              {block.baselineLabel ?? t("chat:toolCallDetails_before")}
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-full bg-[var(--chart-accent)]" />
              {block.valueLabel ?? t("chat:toolCallDetails_after")}
            </span>
          </span>
        ) : null
      }
    >
      <div
        role="list"
        className={cn(
          // Wide: label, bar, and figure columns shared by every row; narrow: the label
          // and figures share a line above a full-width bar.
          "flex flex-col gap-2.5 @md/visual:grid @md/visual:items-center @md/visual:gap-x-4 @md/visual:gap-y-2",
          compared
            ? "@md/visual:grid-cols-[fit-content(36%)_minmax(5rem,1fr)_max-content_max-content]"
            : "@md/visual:grid-cols-[fit-content(40%)_minmax(6rem,1fr)_max-content]",
        )}
      >
        {items.map((item, index) => (
          <BarRow
            key={`${item.label}:${index}`}
            item={item}
            domain={domains[index]!}
            compared={compared}
            dimmed={anyHighlight && !item.highlight}
            unit={block.unit}
            better={block.better}
          />
        ))}
      </div>
    </InlineVisualSurface>
  );
}

/**
 * One item on one row: its label, its bar, and its figures, joining the chart's shared
 * columns when the visual is wide. A before/after item draws the old value faintly
 * behind the new one and adds the change.
 */
function BarRow({
  item,
  domain,
  compared,
  dimmed,
  unit,
  better,
}: {
  readonly item: BarItem;
  readonly domain: BarDomain;
  readonly compared: boolean;
  readonly dimmed: boolean;
  readonly unit: string | undefined;
  readonly better: BarChartBlock["better"];
}) {
  const { formatLocale } = useTranslation();

  const emphasized = item.highlight || compared;
  return (
    <div
      role="listitem"
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5 @md/visual:grid-cols-subgrid @md/visual:items-center",
        compared ? "@md/visual:col-span-4" : "@md/visual:col-span-3",
      )}
    >
      <span className="min-w-0 text-chat-sm text-pretty [overflow-wrap:anywhere]">
        <span
          className={cn(
            emphasized ? "text-foreground" : "text-muted-foreground",
            item.highlight && "font-medium",
          )}
        >
          {item.label}
        </span>
        {item.detail ? (
          <span className="block text-muted-foreground opacity-80">{item.detail}</span>
        ) : null}
      </span>
      {/* One group beside the label when narrow; its own columns once the chart is wide. */}
      <span className="col-start-2 row-start-1 flex items-baseline justify-end gap-2 text-chat-sm whitespace-nowrap tabular-nums @md/visual:contents">
        <span
          className={cn(
            "text-right @md/visual:col-start-3 @md/visual:row-start-1",
            item.highlight ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {item.baseline !== undefined ? (
            <>
              {formatVisualNumber(item.baseline, {}, formatLocale)} →{" "}
              <span className="font-medium text-foreground">
                {formatVisualNumber(item.value, { unit }, formatLocale)}
              </span>
            </>
          ) : (
            formatVisualNumber(item.value, { unit }, formatLocale)
          )}
        </span>
        {item.baseline !== undefined ? (
          <ChangeBadge baseline={item.baseline} value={item.value} better={better} />
        ) : null}
      </span>
      <Track
        domain={domain}
        className="col-span-2 @md/visual:col-span-1 @md/visual:col-start-2 @md/visual:row-start-1"
      >
        {item.baseline !== undefined ? (
          <BarFill value={item.baseline} domain={domain} color="var(--chart-muted)" />
        ) : null}
        <BarFill
          value={item.value}
          domain={domain}
          color={dimmed && !compared ? "var(--chart-muted)" : "var(--chart-accent)"}
        />
        {item.baseline !== undefined && item.baseline > 0 && item.value > item.baseline ? (
          // The new value covers the old one; a notch keeps where it ended.
          <span
            aria-hidden
            className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-[var(--background)] opacity-80"
            style={{ left: `${barSpan(item.baseline, domain).size + barSpan(0, domain).zero}%` }}
          />
        ) : null}
      </Track>
    </div>
  );
}

/** Smallest drawn length of a non-zero bar, so a tiny value still shows where it sits. */
const MIN_BAR = "3px";

/** A bar's track, with a zero line over its bars when the domain crosses zero. */
function Track({
  domain,
  className,
  children,
}: {
  readonly domain: BarDomain;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "relative block h-2 min-w-0 overflow-hidden rounded-full bg-[var(--chart-grid)]",
        className,
      )}
    >
      {children}
      {domain.min < 0 ? (
        <span
          aria-hidden
          className="absolute inset-y-0 border-s border-foreground/40"
          style={{ left: `${barSpan(0, domain).zero}%` }}
        />
      ) : null}
    </span>
  );
}

function BarFill({
  value,
  domain,
  color,
}: {
  readonly value: number;
  readonly domain: BarDomain;
  readonly color: string;
}) {
  const span = barSpan(value, domain);
  const length = value === 0 ? "0px" : `max(${span.size}%, ${MIN_BAR})`;
  return (
    <span
      className="absolute inset-y-0 rounded-full"
      // A loss ends at zero; a gain starts there.
      style={
        value < 0
          ? { right: `${100 - span.zero}%`, width: length, background: color }
          : { left: `${span.start}%`, width: length, background: color }
      }
    />
  );
}

/** Whole percents, except small changes and near-total drops (-99.8% is not -100%). */
function changeDecimals(change: number): number {
  const size = Math.abs(change);
  return size < 10 || (size >= 99.5 && size < 100) ? 1 : 0;
}

/** The relative change, green or red when the agent said which way is better. */
function ChangeBadge({
  baseline,
  value,
  better,
}: {
  readonly baseline: number;
  readonly value: number;
  readonly better: BarChartBlock["better"];
}) {
  const { formatLocale } = useTranslation();

  const change = percentChange(baseline, value);
  if (change === null) return <span className="@md/visual:col-start-4" />;
  const improved = isImprovement(change, better);
  return (
    <Badge
      variant={improved === null ? "secondary" : improved ? "success" : "error"}
      className="tabular-nums @md/visual:col-start-4 @md/visual:row-start-1 @md/visual:justify-self-end"
    >
      {change > 0 ? "+" : ""}
      {formatVisualNumber(change, { decimals: changeDecimals(change), unit: "%" }, formatLocale)}
    </Badge>
  );
}

const PLOT_TOP = 8;
const PLOT_RIGHT = 8;
/** Points are marked while there are few enough of them to tell apart. */
const MARKED_POINTS = 16;

export function InlineVisualLineChart({ block }: { readonly block: LineChartBlock }) {
  const { formatLocale } = useTranslation();

  const containerRef = useRef<HTMLDivElement>(null);
  const gradientId = useId();
  const [width, setWidth] = useState(0);
  // The axis font (the chat's small size, set in Settings) measures the labels.
  const [font, setFont] = useState({ shorthand: "", size: 13 });
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const readFont = () => {
      const style = getComputedStyle(container);
      const size = Number.parseFloat(style.fontSize) || 13;
      setFont((previous) =>
        previous.shorthand === style.font && previous.size === size
          ? previous
          : { shorthand: style.font, size },
      );
    };
    setWidth(container.clientWidth);
    readFont();
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
      readFont();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const values = block.series.flatMap((series) =>
    series.values.filter((value): value is number => value !== null),
  );
  const ticks = niceAxisTicks(Math.min(...values), Math.max(...values));
  const low = ticks[0]!;
  const high = ticks[ticks.length - 1]!;
  const tickLabels = ticks.map((tick) => formatVisualNumber(tick, {}, formatLocale));
  const measure = (text: string) => measureTextWidth(text, font.shorthand, font.size);
  const plotLeft = Math.ceil(Math.max(...tickLabels.map(measure))) + 10;
  const plotWidth = Math.max(0, width - plotLeft - PLOT_RIGHT);
  // Wide charts stay low and narrow ones keep enough height to read a trend.
  const height = Math.round(Math.min(240, Math.max(160, width * 0.36)));
  const plotBottom = Math.ceil(font.size * 2);
  const plotHeight = height - PLOT_TOP - plotBottom;
  const count = block.labels.length;
  const x = (index: number) => plotLeft + (count === 1 ? 0 : (index / (count - 1)) * plotWidth);
  const y = (value: number) =>
    PLOT_TOP + plotHeight - ((value - low) / (high - low || 1)) * plotHeight;

  // The first, the last, and evenly stepped labels between that do not touch.
  const widestLabel = Math.max(...block.labels.map(measure));
  const labelIndexes = axisLabelIndexes(count, plotWidth, widestLabel * 1.5 + 12);
  const single = block.series.length === 1;

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const offset = event.clientX - bounds.left - plotLeft;
    const index = Math.round((offset / (plotWidth || 1)) * (count - 1));
    setHover(Math.min(count - 1, Math.max(0, index)));
  };

  return (
    <InlineVisualSurface
      title={block.title}
      aside={
        block.series.length > 1 ? (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {block.series.map((series, index) => (
              <span
                key={series.name}
                className="flex items-center gap-1.5 text-chat-sm text-muted-foreground"
              >
                <SeriesSwatch index={index} />
                {series.name}
              </span>
            ))}
          </span>
        ) : null
      }
    >
      <div ref={containerRef} className="relative text-chat-sm">
        {width > 0 ? (
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            className="block touch-pan-y overflow-visible"
            role="img"
            aria-label={block.title ?? block.series.map((series) => series.name).join(", ")}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHover(null)}
          >
            {single ? (
              <defs>
                <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={seriesColor(0)} stopOpacity={0.16} />
                  <stop offset="100%" stopColor={seriesColor(0)} stopOpacity={0} />
                </linearGradient>
              </defs>
            ) : null}
            {ticks.map((tick, index) => (
              <g key={tick}>
                <line
                  x1={plotLeft}
                  x2={plotLeft + plotWidth}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke="var(--chart-grid)"
                />
                <text
                  x={plotLeft - 10}
                  y={y(tick)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-muted-foreground tabular-nums"
                >
                  {tickLabels[index]}
                </text>
              </g>
            ))}
            {block.labels.map((label, index) =>
              labelIndexes.has(index) ? (
                <text
                  key={`${label}:${index}`}
                  x={x(index)}
                  y={height - font.size * 0.45}
                  textAnchor={index === 0 ? "start" : index === count - 1 ? "end" : "middle"}
                  className="fill-muted-foreground"
                >
                  {label}
                </text>
              ) : null,
            )}
            {single ? (
              <path
                d={areaPath(block.series[0]!.values, x, y, y(Math.max(low, Math.min(0, high))))}
                fill={`url(#${gradientId})`}
              />
            ) : null}
            {block.series.map((series, seriesIndex) => (
              <path
                key={series.name}
                d={linePath(series.values, x, y)}
                fill="none"
                stroke={seriesColor(seriesIndex)}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))}
            {count <= MARKED_POINTS
              ? block.series.map((series, seriesIndex) => (
                  <path
                    key={series.name}
                    d={pointsPath(series.values, x, y, 2.5, hover)}
                    fill={seriesColor(seriesIndex)}
                  />
                ))
              : null}
            {hover !== null ? (
              <g>
                <line
                  x1={x(hover)}
                  x2={x(hover)}
                  y1={PLOT_TOP}
                  y2={PLOT_TOP + plotHeight}
                  stroke="var(--rule)"
                />
                {block.series.map((series, seriesIndex) => {
                  const value = series.values[hover];
                  return value === null || value === undefined ? null : (
                    <circle
                      key={series.name}
                      cx={x(hover)}
                      cy={y(value)}
                      r={4}
                      fill="var(--background)"
                      stroke={seriesColor(seriesIndex)}
                      strokeWidth={2}
                    />
                  );
                })}
              </g>
            ) : null}
          </svg>
        ) : (
          <div style={{ height: 160 }} />
        )}
        {hover !== null ? (
          <div
            className="pointer-events-none absolute top-0 z-10 max-w-[min(16rem,70%)] min-w-28 rounded-lg border border-border bg-popover px-2.5 py-1.5 shadow-md"
            style={
              x(hover) > width / 2 ? { right: width - x(hover) + 10 } : { left: x(hover) + 10 }
            }
          >
            <div className="mb-0.5 text-muted-foreground">{block.labels[hover]}</div>
            {block.series.map((series, seriesIndex) => (
              <div key={series.name} className="flex items-center gap-2">
                {block.series.length > 1 ? <SeriesSwatch index={seriesIndex} /> : null}
                <span className="min-w-0 flex-1 truncate">
                  {block.series.length > 1 ? series.name : null}
                </span>
                <span className="font-medium whitespace-nowrap tabular-nums">
                  {formatVisualNumber(
                    series.values[hover] ?? Number.NaN,
                    { unit: block.unit },
                    formatLocale,
                  )}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </InlineVisualSurface>
  );
}

/** A dot of radius `r` at every value, skipping gaps and the hovered point. */
function pointsPath(
  values: ReadonlyArray<number | null>,
  x: (index: number) => number,
  y: (value: number) => number,
  r: number,
  skip: number | null,
): string {
  let path = "";
  values.forEach((value, index) => {
    if (value === null || index === skip) return;
    const cx = x(index);
    const cy = y(value);
    path += `M${(cx - r).toFixed(1)},${cy.toFixed(1)}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
  });
  return path;
}

let measureContext: CanvasRenderingContext2D | null | undefined;

/** A label's drawn width in the given CSS font; an estimate until the font is known. */
function measureTextWidth(text: string, font: string, size: number): number {
  measureContext ??= document.createElement("canvas").getContext("2d");
  if (measureContext === null || font === "") return text.length * size * 0.6;
  measureContext.font = font;
  return measureContext.measureText(text).width;
}

/** The filled region under each unbroken run of a line, down to the baseline. */
function areaPath(
  values: ReadonlyArray<number | null>,
  x: (index: number) => number,
  y: (value: number) => number,
  baseline: number,
): string {
  let path = "";
  let runStart: number | null = null;
  const close = (end: number) => {
    if (runStart === null) return;
    path += `L${x(end).toFixed(1)},${baseline.toFixed(1)}L${x(runStart).toFixed(1)},${baseline.toFixed(1)}Z`;
    runStart = null;
  };
  values.forEach((value, index) => {
    if (value === null) {
      close(index - 1);
      return;
    }
    path += `${runStart === null ? "M" : "L"}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
    runStart ??= index;
  });
  close(values.length - 1);
  return path;
}

/** A polyline that breaks at null values instead of bridging the gap. */
function linePath(
  values: ReadonlyArray<number | null>,
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  let path = "";
  let drawing = false;
  values.forEach((value, index) => {
    if (value === null) {
      drawing = false;
      return;
    }
    path += `${drawing ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
    drawing = true;
  });
  return path;
}
