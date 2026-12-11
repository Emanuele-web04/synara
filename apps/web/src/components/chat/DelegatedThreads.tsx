// FILE: DelegatedThreads.tsx
// Purpose: Shared pieces for threads an agent created with synara_create_threads: the
//          provider logo with its live status badge, the stacked logos of a wave, one
//          thread row, and the summary line. The transcript card, the Environment panel
//          and the composer capsule all draw threads with these.
// Layer: Chat UI
// Exports: DelegatedThreadLogo, DelegatedThreadLogoStack, DelegatedThreadRow,
//          useDelegatedThreadCountsLabel

import type { ProviderKind } from "@synara/contracts";
import type { CSSProperties, ReactNode } from "react";

import { useTranslation } from "~/i18n";
import { countDelegatedThreadStatuses, type DelegatedThreadStatus } from "~/lib/delegatedThreads";
import { CheckIcon, ChevronRightIcon, StopIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ELEVATED_HOVER_SURFACE_CLASS_NAME } from "~/surfaceStyles";

import { ProviderIcon } from "../ProviderIcon";
import { Button } from "../ui/button";
import { LiveStatusSpinner } from "../ui/spinner";

type LogoSize = "row" | "stack" | "mini";

/** md (10px, with a glyph) sits under a row's logo; sm (an 8px dot, like the sidebar's
 *  unread dot) sits under stacked logos and beside a label. */
const STATUS_MARK_CLASS_NAME = { md: "size-2.5", sm: "size-2" } as const;

/**
 * A thread's live status as a small round mark: spinner while it runs, an amber dot while
 * it waits on the reader, then green, red or grey once it settled; at md those carry a
 * check, a cross or a stop square. Labelled for assistive technology, since no text names
 * the status beside it.
 */
export function DelegatedThreadStatusMark({
  status,
  size = "md",
  className,
}: {
  readonly status: DelegatedThreadStatus | null;
  readonly size?: "md" | "sm";
  readonly className?: string | undefined;
}) {
  const { t } = useTranslation();
  if (status === null) return null;
  const withGlyph = size === "md";
  const label = t(`chat:delegatedThreadStatus_${status}`);
  const glyph: Record<DelegatedThreadStatus, { className: string; content: ReactNode }> = {
    running: {
      className: "bg-[var(--color-background-elevated-primary)] text-foreground",
      // The icon's 24-unit stroke would be under a pixel at 8px; thicken it to stay legible.
      content: <LiveStatusSpinner className="size-2 stroke-[4]" />,
    },
    needsYou: { className: "bg-amber-500 dark:bg-amber-400", content: null },
    done: {
      className: "bg-emerald-600 text-white dark:bg-emerald-500",
      content: withGlyph ? <CheckIcon aria-hidden className="size-1.5" /> : null,
    },
    failed: {
      className: "bg-rose-600 text-white dark:bg-rose-500",
      content: withGlyph ? <XIcon aria-hidden className="size-1.5" /> : null,
    },
    stopped: {
      className: "bg-muted-foreground/55 text-white",
      content: withGlyph ? <StopIcon aria-hidden className="size-1" /> : null,
    },
  };
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full",
        STATUS_MARK_CLASS_NAME[size],
        glyph[status].className,
        className,
      )}
      title={label}
      data-delegated-thread-status={status}
    >
      {glyph[status].content}
      <span className="sr-only">{label}</span>
    </span>
  );
}

const LOGO_TILE_CLASS_NAME: Record<LogoSize, string> = {
  row: "size-9 rounded-[10px]",
  stack: "size-7 rounded-lg ring-2 ring-[var(--color-background-elevated-primary)]",
  mini: "size-5 rounded-md ring-2 ring-[var(--color-background-elevated-primary)]",
};
const LOGO_ICON_CLASS_NAME: Record<LogoSize, string> = {
  row: "size-5",
  stack: "size-4",
  mini: "size-3",
};

/**
 * Provider logo on a tile, with the thread's live status as a badge in its corner. The
 * badge rings in the card's own surface, so it reads as cut out of the logo.
 */
export function DelegatedThreadLogo({
  provider,
  status,
  size = "row",
  className,
  style,
}: {
  readonly provider: ProviderKind | null | undefined;
  readonly status: DelegatedThreadStatus | null;
  readonly size?: LogoSize;
  readonly className?: string | undefined;
  readonly style?: CSSProperties;
}) {
  return (
    <span className={cn("relative inline-flex shrink-0", className)} style={style}>
      <span
        className={cn(
          "flex items-center justify-center bg-[var(--color-background-elevated-secondary)] text-foreground",
          LOGO_TILE_CLASS_NAME[size],
        )}
      >
        <ProviderIcon provider={provider} className={LOGO_ICON_CLASS_NAME[size]} />
      </span>
      <DelegatedThreadStatusMark
        status={status}
        size={size === "row" ? "md" : "sm"}
        className="absolute -right-0.5 -bottom-0.5 ring-2 ring-[var(--color-background-elevated-primary)]"
      />
    </span>
  );
}

export interface DelegatedThreadLogoItem {
  readonly threadId: string;
  readonly provider: ProviderKind | null | undefined;
  readonly status: DelegatedThreadStatus | null;
}

/**
 * A wave's logos side by side, overlapping; the earlier ones sit on top so every badge
 * shows. Hidden from assistive technology: the line beside it speaks the counts.
 */
export function DelegatedThreadLogoStack({
  threads,
  max = 4,
  size = "stack",
}: {
  readonly threads: ReadonlyArray<DelegatedThreadLogoItem>;
  readonly max?: number;
  readonly size?: "stack" | "mini";
}) {
  const shown = threads.slice(0, max);
  const hiddenCount = threads.length - shown.length;
  return (
    <span aria-hidden className="flex shrink-0 items-center">
      {shown.map((thread, index) => (
        <DelegatedThreadLogo
          key={thread.threadId}
          provider={thread.provider}
          status={thread.status}
          size={size}
          className={index > 0 ? (size === "mini" ? "-ml-1" : "-ml-1.5") : undefined}
          style={{ zIndex: shown.length - index }}
        />
      ))}
      {hiddenCount > 0 ? (
        <span
          className={cn(
            "flex items-center justify-center bg-[var(--color-background-elevated-secondary)] text-ui-xs font-medium tabular-nums text-muted-foreground",
            LOGO_TILE_CLASS_NAME[size],
            size === "mini" ? "-ml-1" : "-ml-1.5",
          )}
        >
          +{hiddenCount}
        </span>
      ) : null}
    </span>
  );
}

/** "2 running, 1 done": the wave's non-zero counts, what needs the reader first. */
export function useDelegatedThreadCountsLabel(
  statuses: ReadonlyArray<DelegatedThreadStatus | null>,
): string {
  const { t } = useTranslation();
  return countDelegatedThreadStatuses(statuses)
    .map(({ status, count }) => t(`chat:delegatedThreads_${status}`, { count }))
    .join(", ");
}

/**
 * One created thread: logo and status, title, what it is doing, model and elapsed time.
 * The row opens the thread; a thread waiting on the reader gets a Review button instead
 * of the chevron. Without an opener (a computer that is not connected) it only informs.
 */
export function DelegatedThreadRow({
  title,
  detail,
  provider,
  status,
  model,
  elapsed,
  onOpen,
}: {
  readonly title: string;
  readonly detail: string | null;
  readonly provider: ProviderKind | null | undefined;
  readonly status: DelegatedThreadStatus | null;
  readonly model: string | null;
  readonly elapsed: string | null;
  readonly onOpen?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const needsYou = status === "needsYou";
  const body = (
    <>
      <DelegatedThreadLogo provider={provider} status={status} />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate font-system-ui text-ui font-medium",
            status === "done" ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {title}
        </span>
        {detail ? (
          <span className="block truncate font-system-ui text-ui-sm text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {model ? (
        <span className="hidden max-w-40 shrink-0 truncate text-ui-sm text-[var(--color-text-foreground-tertiary)] sm:block">
          {model}
        </span>
      ) : null}
      {elapsed ? (
        <span className="w-14 shrink-0 text-right text-ui-sm tabular-nums text-[var(--color-text-foreground-tertiary)]">
          {elapsed}
        </span>
      ) : null}
      {onOpen && !needsYou ? (
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-[var(--color-text-foreground-tertiary)]"
        />
      ) : null}
    </>
  );
  const bodyClassName = "flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2.5 py-2 text-left";
  return (
    <div className="flex min-w-0 items-center gap-1" data-delegated-thread-row="">
      {onOpen ? (
        <button
          type="button"
          className={cn(
            bodyClassName,
            ELEVATED_HOVER_SURFACE_CLASS_NAME,
            "outline-none focus-visible:bg-[var(--color-background-elevated-secondary)]",
          )}
          onClick={onOpen}
        >
          {body}
        </button>
      ) : (
        <div className={bodyClassName}>{body}</div>
      )}
      {onOpen && needsYou ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="mr-2 shrink-0"
          aria-label={t("chat:delegatedThreads_reviewThread", { title })}
          onClick={onOpen}
        >
          {t("chat:delegatedThreads_review")}
        </Button>
      ) : null}
    </div>
  );
}
