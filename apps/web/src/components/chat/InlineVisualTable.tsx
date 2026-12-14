// FILE: InlineVisualTable.tsx
// Purpose: The table block of a native inline visual: hairline rows, tabular numbers,
//          click-to-sort headers, an emphasized row, status pills, long tables folded to ten
//          rows, and rows stacked as labeled cards when a wide table meets a narrow visual.
// Layer: Chat transcript row content
// Exports: InlineVisualTable

import type { InlineVisualBlock, InlineVisualTone } from "@synara/contracts";

import { ArrowDownIcon, ArrowUpIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import {
  formatVisualNumber,
  sortTableRows,
  useInlineVisualState,
  type TableCell,
  type TableSort,
} from "./inlineVisualBlocks.logic";
import { StatusChip } from "../ui/status-chip";
import { InlineVisualSurface } from "./InlineVisualSurface";
import { useTranslation } from "~/i18n";

type TableBlock = Extract<InlineVisualBlock, { type: "table" }>;
type TableColumn = TableBlock["columns"][number];
type ColumnFormat = TableColumn["format"];

const FOLDED_ROWS = 10;
/** About how many characters of small text fit across a phone-width visual. */
const NARROW_ROW_CHARACTERS = 40;

/** The sum of each column's longest text: how wide the table's widest row reads. */
function widestRowLength(block: TableBlock): number {
  return block.columns.reduce(
    (sum, column, index) =>
      sum +
      Math.max(column.label.length, ...block.rows.map((row) => String(row[index] ?? "").length)),
    0,
  );
}

export function InlineVisualTable({
  block,
  stateKey,
}: {
  readonly block: TableBlock;
  readonly stateKey: string;
}) {
  const { t, formatLocale } = useTranslation();

  const [sort, setSort] = useInlineVisualState<TableSort>(`${stateKey}:sort`, null);
  const [expanded, setExpanded] = useInlineVisualState(`${stateKey}:expanded`, false);
  const rows = sortTableRows(block.rows, sort, formatLocale);
  const foldable = rows.length > FOLDED_ROWS + 2;
  const shown = foldable && !expanded ? rows.slice(0, FOLDED_ROWS) : rows;
  // Numeric columns right-align: declared, or every non-empty cell is a number.
  const numeric = block.columns.map(
    (column, index) =>
      column.format === "number" ||
      column.format === "percent" ||
      (column.format === undefined &&
        block.rows.every((row) => row[index] === null || typeof row[index] === "number")),
  );
  const toggleSort = (column: number) =>
    setSort((previous) =>
      previous?.column !== column
        ? { column, direction: numeric[column] ? "desc" : "asc" }
        : previous.direction === (numeric[column] ? "desc" : "asc")
          ? { column, direction: numeric[column] ? "asc" : "desc" }
          : null,
    );

  // Three or more columns of real text stop fitting a narrow visual: each row then becomes
  // a small card, its first cell as the heading and every other cell under its column's
  // label. Short columns (ids, a word, a status) still fit side by side and stay a table.
  const stacks = block.columns.length >= 3 && widestRowLength(block) > NARROW_ROW_CHARACTERS;
  const stacked = (className: string) => (stacks ? className : undefined);
  // Wide tables of prose keep readable columns and scroll rather than crush them.
  const textMinWidth = block.columns.length >= 4 ? "min-w-28" : undefined;

  return (
    <InlineVisualSurface title={block.title} className="-mb-2">
      <div className="-mx-(--visual-inset) overflow-x-auto px-(--visual-inset)">
        <table
          role="table"
          className={cn(
            "w-full border-collapse text-chat-sm tabular-nums",
            stacked("@max-lg/visual:block"),
          )}
        >
          <thead role="rowgroup" className={stacked("@max-lg/visual:block")}>
            <tr
              role="row"
              className={stacked(
                "@max-lg/visual:flex @max-lg/visual:flex-wrap @max-lg/visual:gap-x-4 @max-lg/visual:gap-y-1 @max-lg/visual:border-b @max-lg/visual:border-(--rule) @max-lg/visual:pb-2",
              )}
            >
              {block.columns.map((column, index) => {
                const active = sort?.column === index ? sort.direction : null;
                return (
                  <th
                    key={`${column.label}:${index}`}
                    role="columnheader"
                    scope="col"
                    aria-sort={
                      active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined
                    }
                    className={cn(
                      "border-b border-[var(--rule)] p-0 pb-2 align-bottom font-medium text-muted-foreground",
                      numeric[index] ? "text-right" : cn("text-left", textMinWidth),
                      index > 0 && "ps-4",
                      stacked("@max-lg/visual:min-w-0 @max-lg/visual:border-0 @max-lg/visual:p-0"),
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(index)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-0 text-pretty hover:text-foreground focus-visible:outline-2 focus-visible:outline-[var(--ring)]",
                        numeric[index] ? "flex-row-reverse text-right" : "text-left",
                        active && "text-foreground",
                      )}
                    >
                      {column.label}
                      {active === "asc" ? (
                        <ArrowUpIcon className="size-3 shrink-0" aria-hidden />
                      ) : active === "desc" ? (
                        <ArrowDownIcon className="size-3 shrink-0" aria-hidden />
                      ) : null}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody role="rowgroup" className={stacked("@max-lg/visual:block")}>
            {shown.map((row) => (
              <tr
                key={row.index}
                role="row"
                className={cn(
                  "border-b border-[var(--rule)] last:border-b-0",
                  row.index === block.highlightRow &&
                    "bg-[color:color-mix(in_srgb,var(--chart-accent)_8%,transparent)] font-medium",
                  stacked(
                    "@max-lg/visual:flex @max-lg/visual:flex-col @max-lg/visual:gap-1 @max-lg/visual:py-2",
                  ),
                )}
              >
                {block.columns.map((column, index) => (
                  <td
                    key={index}
                    role="cell"
                    data-label={index === 0 ? undefined : column.label}
                    className={cn(
                      "py-2 align-top text-foreground",
                      index > 0 && "ps-4",
                      index === 0 && "font-medium",
                      numeric[index]
                        ? "text-right whitespace-nowrap"
                        : cn("text-left text-pretty", textMinWidth),
                      stacked(
                        index === 0
                          ? "@max-lg/visual:block @max-lg/visual:min-w-0 @max-lg/visual:py-0 @max-lg/visual:pb-0.5"
                          : "@max-lg/visual:grid @max-lg/visual:min-w-0 @max-lg/visual:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @max-lg/visual:gap-x-3 @max-lg/visual:py-0 @max-lg/visual:ps-0 @max-lg/visual:text-left @max-lg/visual:whitespace-normal @max-lg/visual:before:text-muted-foreground @max-lg/visual:before:content-[attr(data-label)]",
                      ),
                    )}
                  >
                    <TableCellContent
                      cell={row.cells[index] ?? null}
                      column={column}
                      formatLocale={formatLocale}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {foldable ? (
        <div className="-mx-(--visual-inset) mt-0.5 mb-1 border-t border-[var(--rule)] px-(--visual-inset) pt-2">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="rounded text-chat-sm text-muted-foreground hover:text-foreground"
          >
            {expanded ? t("chat:showFewerRows") : t("chat:showAllRows", { value0: rows.length })}
          </button>
        </div>
      ) : null}
    </InlineVisualSurface>
  );
}

function TableCellContent({
  cell,
  column,
  formatLocale,
}: {
  readonly cell: TableCell;
  readonly column: TableColumn;
  readonly formatLocale: string;
}) {
  if (column.tones !== undefined && typeof cell === "string") {
    const tone = column.tones[cell] ?? column.tones[cell.trim().toLowerCase()];
    return <StatusPill text={cell} tone={tone} />;
  }
  return formatCell(cell, column.format, formatLocale);
}

/** Status tints as the app's own status pills draw them (Tasks, accounts). */
const STATUS_PILL_CLASS_NAME: Record<InlineVisualTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  accent: "bg-info/12 text-info",
  success: "bg-success/12 text-success",
  warning: "bg-warning/14 text-warning",
  danger: "bg-destructive/12 text-destructive",
};

/** A status cell: the app's status pill, tinted by its tone. */
function StatusPill({
  text,
  tone,
}: {
  readonly text: string;
  readonly tone: InlineVisualTone | undefined;
}) {
  return (
    <StatusChip
      variant="pill"
      className={cn(
        "w-fit justify-self-start whitespace-nowrap",
        STATUS_PILL_CLASS_NAME[tone ?? "neutral"],
      )}
    >
      {text}
    </StatusChip>
  );
}

function formatCell(cell: TableCell, format: ColumnFormat, formatLocale: string): string {
  if (cell === null) return "—";
  if (typeof cell === "string") return cell;
  return format === "percent"
    ? formatVisualNumber(cell, { unit: "%" }, formatLocale)
    : formatVisualNumber(cell, {}, formatLocale);
}
