import type { MouseEventHandler, ReactNode } from "react";
import { getFormatLocale } from "~/i18n";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CANVAS_SURFACE_CLASS_NAME } from "./CanvasFrameStrip";

export type LibraryView = "grid" | "list";
export type LibrarySheet = "wide" | "page";

export function LibraryUpdatedAt({
  value,
  view,
  onOpen,
}: {
  value: string;
  view: LibraryView;
  onOpen: () => void;
}) {
  const grid = view === "grid";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={value}
            data-canvas-work-updated=""
            className={cn("tabular-nums", grid && "relative")}
            onClick={grid ? onOpen : undefined}
          />
        }
      >
        {formatRelativeTime(value)}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {new Date(value).toLocaleString(getFormatLocale(), {
          dateStyle: "medium",
          timeStyle: "short",
        })}
      </TooltipPopup>
    </Tooltip>
  );
}

interface LibraryEntryProps {
  title: string;
  openLabel?: string | undefined;
  subtitle?: ReactNode;
  indicator?: ReactNode;
  preview: ReactNode;
  sheet?: LibrarySheet;
  menu: ReactNode;
  onOpen: () => void;
  onContextMenu: MouseEventHandler;
  "data-canvas-work"?: string;
  "data-canvas-folder"?: string;
  "data-canvas-media"?: string;
}

export function LibraryGridCard({
  title,
  openLabel,
  subtitle,
  indicator,
  preview,
  sheet,
  menu,
  onOpen,
  ...attributes
}: LibraryEntryProps) {
  return (
    <article className="group/work-card relative" {...attributes}>
      <button
        className="block w-full rounded-2xl text-start outline-none after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpen}
        aria-label={openLabel}
      >
        <span
          className={cn(
            "relative block aspect-[16/9] overflow-hidden rounded-2xl",
            CANVAS_SURFACE_CLASS_NAME,
          )}
        >
          <span
            className={cn(
              "absolute top-[19%] -bottom-1 overflow-hidden rounded-t-xl bg-background shadow-lg ring-1 ring-foreground/10 transition-transform duration-200 ease-out group-hover/work-card:-translate-y-1 motion-reduce:transition-none",
              sheet === "page" ? "inset-x-1/4" : "inset-x-[7%]",
            )}
          >
            {preview}
          </span>
        </span>
      </button>
      <div className="mt-3 flex items-start gap-2 ps-2.5 pe-1">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h2 className="min-w-0 truncate text-ui font-medium">{title}</h2>
            {indicator}
          </div>
          <p className="mt-1 truncate text-ui-sm text-muted-foreground">{subtitle}</p>
        </div>
        <div className="relative opacity-0 transition-opacity group-focus-within/work-card:opacity-100 group-hover/work-card:opacity-100 pointer-coarse:opacity-100 [&:has([data-popup-open])]:opacity-100">
          {menu}
        </div>
      </div>
    </article>
  );
}

export function LibraryListRow({
  title,
  openLabel,
  subtitle,
  indicator,
  preview,
  sheet: _sheet,
  menu,
  onOpen,
  ...attributes
}: LibraryEntryProps) {
  return (
    <li
      className="flex items-center gap-4 rounded-md p-2 hover:bg-[var(--color-background-button-secondary-hover)]"
      {...attributes}
    >
      <button
        className="flex min-w-0 flex-1 items-center gap-4 rounded-md text-start outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onClick={onOpen}
        aria-label={openLabel}
      >
        <span
          className={cn(
            "flex aspect-[256/168] w-24 shrink-0 items-center justify-center overflow-hidden rounded-md",
            CANVAS_SURFACE_CLASS_NAME,
          )}
        >
          {preview}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 truncate text-ui-sm font-medium">{title}</span>
            {indicator}
          </span>
          {subtitle && (
            <span className="block truncate text-ui-xs text-muted-foreground">{subtitle}</span>
          )}
        </span>
      </button>
      {menu}
    </li>
  );
}
