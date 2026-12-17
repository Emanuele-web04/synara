import type { ReactNode } from "react";
import { cn } from "~/lib/utils";

export function TurnPreviewCard({
  preview,
  title,
  summary,
  indicator,
  children,
  canvasId,
  note,
  className,
  footerClassName,
}: {
  preview: ReactNode;
  title: string;
  summary: ReactNode;
  indicator?: ReactNode;
  children: ReactNode;
  canvasId?: string;
  note?: ReactNode;
  className?: string;
  footerClassName?: string;
}) {
  return (
    <div
      className={cn(
        "group/turn-card flex w-full max-w-[300px] flex-col overflow-clip rounded-lg border border-border bg-card",
        className,
      )}
      data-canvas-turn-card={canvasId}
    >
      {preview}
      <div
        className={cn(
          "flex h-11 shrink-0 items-center gap-1.5 border-t border-border ps-3 pe-1.5 transition-colors group-hover/turn-card:bg-[var(--color-background-button-secondary-hover)]",
          footerClassName,
        )}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-ui-sm leading-tight font-medium text-foreground">
              {title}
            </span>
            {indicator}
          </span>
          <span className="truncate text-ui-xs leading-tight text-muted-foreground">{summary}</span>
        </div>
        {children}
      </div>
      {note}
    </div>
  );
}
