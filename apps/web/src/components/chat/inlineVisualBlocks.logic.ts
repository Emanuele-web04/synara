// FILE: inlineVisualBlocks.logic.ts
// Purpose: Pure helpers for the native inline visual blocks: spec decoding, number formatting,
//          chart axis ticks and labels, bar scales, table sorting, and reader state that
//          survives a row remount.
// Layer: Chat transcript row logic
// Exports: decodeInlineVisualSpec, formatVisualNumber, niceAxisTicks, barDomains, barSpan,
//          percentChange, isImprovement, axisLabelIndexes, sortTableRows,
//          inlineVisualToMarkdown, useInlineVisualState

import { InlineVisualSpec, type InlineVisualBlock } from "@synara/contracts";
import { Schema } from "effect";
import { useCallback, useState, useSyncExternalStore } from "react";
import { getFormatLocale } from "~/i18n";

const decodeSpec = Schema.decodeUnknownOption(Schema.fromJsonString(InlineVisualSpec));

/** The stored spec, or null when it no longer decodes (a newer server's block type). */
export function decodeInlineVisualSpec(source: string): InlineVisualSpec | null {
  const decoded = decodeSpec(source);
  return decoded._tag === "Some" ? decoded.value : null;
}

const formatters = new Map<string, Intl.NumberFormat>();
const DEFAULT_NUMBER_LOCALE = new Intl.NumberFormat().resolvedOptions().locale;
function numberFormat(
  minimumFractionDigits: number,
  maximumFractionDigits: number,
  locale: string | undefined,
) {
  const resolvedLocale = locale ?? DEFAULT_NUMBER_LOCALE;
  const key = `${resolvedLocale}:${minimumFractionDigits}:${maximumFractionDigits}`;
  let format = formatters.get(key);
  if (format === undefined) {
    format = new Intl.NumberFormat(resolvedLocale, {
      minimumFractionDigits,
      maximumFractionDigits,
    });
    formatters.set(key, format);
  }
  return format;
}

/**
 * Grouped, locale-aware figures. Without explicit decimals, whole numbers stay
 * whole and fractions keep up to two places (more for values under one).
 */
export function formatVisualNumber(
  value: number,
  options: {
    readonly decimals?: number | undefined;
    readonly prefix?: string | undefined;
    readonly unit?: string | undefined;
  } = {},
  locale = getFormatLocale(),
): string {
  if (!Number.isFinite(value)) return "—";
  const maximum = options.decimals ?? (Number.isInteger(value) ? 0 : Math.abs(value) < 1 ? 4 : 2);
  const minimum = options.decimals ?? 0;
  const sign = value < 0 ? "-" : "";
  const digits = numberFormat(minimum, maximum, locale).format(Math.abs(value));
  const unit = options.unit ? (options.unit === "%" ? "%" : ` ${options.unit}`) : "";
  return `${sign}${options.prefix ?? ""}${digits}${unit}`;
}

/** Rounded axis ticks (1, 2, 2.5, 5 x 10^n) covering min..max, always including zero for bars. */
export function niceAxisTicks(min: number, max: number, targetCount = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    min -= pad;
    max += pad;
  }
  const rough = (max - min) / Math.max(1, targetCount);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((value) => value >= rough) ??
    10 * magnitude;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let value = start; value <= max + step * 1e-9; value += step) {
    ticks.push(Number(value.toPrecision(12)));
    if (ticks.length > 20) break;
  }
  if (ticks[ticks.length - 1]! < max)
    ticks.push(Number((start + step * ticks.length).toPrecision(12)));
  return ticks;
}

/** The value range one bar is drawn against; always includes zero. */
export interface BarDomain {
  readonly min: number;
  readonly max: number;
}

/** Rows spanning this many times each other's size read as slivers on a shared axis. */
const ROW_SCALE_SPREAD = 10;

/**
 * One domain per bar row. Bars share the chart's domain, except in a before/after
 * chart whose rows differ by an order of magnitude (often different units): each
 * row then spans its own values, so every change stays visible.
 */
export function barDomains(
  items: ReadonlyArray<{ readonly value: number; readonly baseline?: number | undefined }>,
): ReadonlyArray<BarDomain> {
  const rows = items.map((item) => ({
    min: Math.min(0, item.value, item.baseline ?? 0),
    max: Math.max(0, item.value, item.baseline ?? 0),
  }));
  const sizes = rows.map((row) => Math.max(-row.min, row.max)).filter((size) => size > 0);
  const perRow =
    items.length > 1 &&
    items.every((item) => item.baseline !== undefined) &&
    sizes.length > 0 &&
    Math.max(...sizes) / Math.min(...sizes) >= ROW_SCALE_SPREAD;
  if (perRow) return rows;
  const shared = {
    min: Math.min(0, ...rows.map((row) => row.min)),
    max: Math.max(0, ...rows.map((row) => row.max)),
  };
  return rows.map(() => shared);
}

/** Relative change from a baseline in percent; null when there is no baseline to compare. */
export function percentChange(baseline: number, value: number): number | null {
  return baseline === 0 ? null : ((value - baseline) / Math.abs(baseline)) * 100;
}

/** Whether a change is an improvement, by the direction the agent called better. */
export function isImprovement(
  change: number | null,
  better: "lower" | "higher" | undefined,
): boolean | null {
  if (change === null || change === 0 || better === undefined) return null;
  return better === "lower" ? change < 0 : change > 0;
}

/** Where a bar starts and how long it is, in percent of its track, and where zero sits. */
export function barSpan(
  value: number,
  domain: BarDomain,
): { readonly start: number; readonly size: number; readonly zero: number } {
  // Normalize first so opposite, finite extreme values cannot overflow the span.
  const scale = Math.max(Math.abs(domain.min), Math.abs(domain.max)) || 1;
  const low = domain.min / scale;
  const range = domain.max / scale - low || 1;
  return {
    start: ((Math.min(0, value) / scale - low) / range) * 100,
    size: (Math.abs(value / scale) / range) * 100,
    zero: (-low / range) * 100,
  };
}

/**
 * Which x-axis labels to draw: the first, the last, and evenly stepped ones between,
 * never closer than `minGap` pixels so neighbors cannot overlap.
 */
export function axisLabelIndexes(count: number, plotWidth: number, minGap: number): Set<number> {
  if (count <= 1) return new Set([0]);
  const perIndex = plotWidth / (count - 1);
  const step = perIndex > 0 ? Math.max(1, Math.ceil(minGap / perIndex)) : count - 1;
  const indexes: number[] = [];
  for (let index = 0; index < count; index += step) indexes.push(index);
  const last = count - 1;
  if (indexes[indexes.length - 1] !== last) {
    // The last label is kept; the stepped one before it yields when they would touch.
    if (indexes.length > 1 && last - indexes[indexes.length - 1]! < step) indexes.pop();
    indexes.push(last);
  }
  return new Set(indexes);
}

export type TableCell = string | number | null;
export type TableSort = { readonly column: number; readonly direction: "asc" | "desc" } | null;

/** Numbers sort numerically, text by locale, and empty cells always last. */
export function sortTableRows(
  rows: ReadonlyArray<ReadonlyArray<TableCell>>,
  sort: TableSort,
  locale = getFormatLocale(),
): ReadonlyArray<{ readonly index: number; readonly cells: ReadonlyArray<TableCell> }> {
  const indexed = rows.map((cells, index) => ({ index, cells }));
  if (sort === null) return indexed;
  const direction = sort.direction === "asc" ? 1 : -1;
  return indexed.toSorted((left, right) => {
    const a = left.cells[sort.column] ?? null;
    const b = right.cells[sort.column] ?? null;
    if (a === null || b === null) return a === b ? left.index - right.index : a === null ? 1 : -1;
    const order =
      typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a).localeCompare(String(b), locale, { numeric: true });
    return order === 0 ? left.index - right.index : order * direction;
  });
}

/** Column names the data export needs in the reader's language. */
export interface InlineVisualExportLabels {
  readonly before: string;
  readonly after: string;
  readonly value: string;
  readonly change: string;
}

const markdownCell = (value: string | number | null | undefined): string =>
  value === null || value === undefined
    ? ""
    : String(value)
        .replace(/\|/g, "\\|")
        .replace(/\s*\n\s*/g, " ");

function markdownTable(
  header: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
  numeric: ReadonlyArray<boolean> = [],
): string {
  const align = header.map((_, index) => (numeric[index] ? "---:" : "---"));
  return [
    `| ${header.map(markdownCell).join(" | ")} |`,
    `| ${align.join(" | ")} |`,
    ...rows.map((row) => `| ${header.map((_, index) => markdownCell(row[index])).join(" | ")} |`),
  ].join("\n");
}

const withUnit = (label: string, unit: string | undefined) => (unit ? `${label} (${unit})` : label);

const titled = (title: string | undefined, body: string) =>
  title === undefined ? body : `**${title}**\n\n${body}`;

function blockMarkdown(block: InlineVisualBlock, labels: InlineVisualExportLabels): string {
  switch (block.type) {
    case "markdown":
      return block.text;
    case "stats":
      return block.items
        .map(
          (item) => `- **${item.label}:** ${item.value}${item.detail ? ` (${item.detail})` : ""}`,
        )
        .join("\n");
    case "bar-chart": {
      const compared = block.items.some((item) => item.baseline !== undefined);
      const table = compared
        ? markdownTable(
            [
              "",
              withUnit(block.baselineLabel ?? labels.before, block.unit),
              withUnit(block.valueLabel ?? labels.after, block.unit),
              labels.change,
            ],
            block.items.map((item) => {
              const change =
                item.baseline === undefined ? null : percentChange(item.baseline, item.value);
              return [
                item.label,
                item.baseline,
                item.value,
                change === null ? null : `${change > 0 ? "+" : ""}${change.toFixed(1)}%`,
              ];
            }),
            [false, true, true, true],
          )
        : markdownTable(
            ["", withUnit(block.valueLabel ?? labels.value, block.unit)],
            block.items.map((item) => [item.label, item.value]),
            [false, true],
          );
      return titled(block.title, table);
    }
    case "line-chart":
      return titled(
        block.title === undefined ? undefined : withUnit(block.title, block.unit),
        markdownTable(
          [
            "",
            ...block.series.map((series) =>
              block.title === undefined ? withUnit(series.name, block.unit) : series.name,
            ),
          ],
          block.labels.map((label, index) => [
            label,
            ...block.series.map((series) => series.values[index] ?? null),
          ]),
          [false, ...block.series.map(() => true)],
        ),
      );
    case "table":
      return titled(
        block.title,
        markdownTable(
          block.columns.map((column) => column.label),
          block.rows.map((row) =>
            row.map((cell, index) =>
              typeof cell === "number" && block.columns[index]?.format === "percent"
                ? `${cell}%`
                : cell,
            ),
          ),
          block.columns.map((column) => column.format === "number" || column.format === "percent"),
        ),
      );
    case "list":
      return titled(
        block.title,
        block.items
          .map((item, index) => {
            const marker =
              block.style === "numbered" || block.style === "steps"
                ? `${index + 1}.`
                : block.style === "checklist"
                  ? `- [${item.status === "done" ? "x" : " "}]`
                  : "-";
            return `${marker} ${item.title}${item.detail ? ` - ${item.detail}` : ""}`;
          })
          .join("\n"),
      );
    case "callout":
      return `> ${block.title ? `**${block.title}** ` : ""}${block.text.replace(/\n/g, "\n> ")}`;
    case "compare": {
      const points = [
        ...new Set(block.options.flatMap((option) => option.points.map((point) => point.label))),
      ];
      return markdownTable(
        ["", ...block.options.map((option) => option.title)],
        points.map((point) =>
          [point].concat(
            block.options.map(
              (option) => option.points.find((entry) => entry.label === point)?.value ?? "",
            ),
          ),
        ),
      );
    }
    case "calculator":
      return titled(
        block.title,
        [
          ...block.inputs.map(
            (input) => `- ${input.label}: ${input.value}${input.unit ? ` ${input.unit}` : ""}`,
          ),
          ...block.outputs.map((output) => `- ${output.label} = ${output.formula}`),
        ].join("\n"),
      );
    case "choices":
      return "";
    case "tabs":
      return block.tabs
        .map((tab) =>
          [`#### ${tab.label}`, ...tab.blocks.map((child) => blockMarkdown(child, labels))]
            .filter(Boolean)
            .join("\n\n"),
        )
        .join("\n\n");
  }
}

/**
 * The visual's data as Markdown: its title, then each block as a table or list a
 * reader can paste into a document or spreadsheet. Follow-up choices are not data.
 */
export function inlineVisualToMarkdown(
  spec: InlineVisualSpec,
  title: string,
  labels: InlineVisualExportLabels,
): string {
  return [
    `### ${title}`,
    spec.subtitle,
    ...spec.blocks.map((block) => blockMarkdown(block, labels)),
    spec.footnote === undefined ? undefined : `_${spec.footnote}_`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// Inline and expanded panels share reader state by visual and block. Keep
// recent values for transcript rows that unmount while scrolling.
const READER_STATE_MAX = 2_000;
const readerState = new Map<string, unknown>();
const readerListeners = new Map<string, Set<() => void>>();

function pruneReaderState(): void {
  if (readerState.size <= READER_STATE_MAX) return;
  for (const key of readerState.keys()) {
    if (readerListeners.has(key)) continue;
    readerState.delete(key);
    if (readerState.size <= READER_STATE_MAX) return;
  }
}

export function useInlineVisualState<T>(
  key: string,
  initial: T | (() => T),
): readonly [T, (next: T | ((previous: T) => T)) => void] {
  const [fallback] = useState(initial);
  const getSnapshot = useCallback(
    () => (readerState.has(key) ? (readerState.get(key) as T) : fallback),
    [key, fallback],
  );
  const subscribe = useCallback(
    (listener: () => void) => {
      const listeners = readerListeners.get(key) ?? new Set<() => void>();
      listeners.add(listener);
      readerListeners.set(key, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          readerListeners.delete(key);
          pruneReaderState();
        }
      };
    },
    [key],
  );
  const value = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const update = useCallback(
    (next: T | ((previous: T) => T)) => {
      const resolved =
        typeof next === "function" ? (next as (previous: T) => T)(getSnapshot()) : next;
      readerState.delete(key);
      readerState.set(key, resolved);
      pruneReaderState();
      readerListeners.get(key)?.forEach((listener) => listener());
    },
    [key, getSnapshot],
  );
  return [value, update] as const;
}
