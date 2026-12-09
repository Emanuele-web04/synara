import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

import type { TimestampFormat } from "~/appSettings";
import { gitBlameLineQueryOptions } from "~/lib/gitReactQuery";
import { CopyIcon, MessageCircleIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ELEVATED_HOVER_SURFACE_RAISED_TEXT_CLASS_NAME } from "~/surfaceStyles";
import { formatShortDateTimestamp } from "~/timestampFormat";
import { resolveTranscriptSelectionActionLayout } from "./chat/chatSelectionActions";
import type { DiffLineClickProps } from "./chat/FileDiffView";
import type { DiffEditBaseRev } from "~/lib/diffEditBaseRev";
import { useTranslation } from "~/i18n";

const BLAME_POPOVER_WIDTH_PX = 288;
const BLAME_POPOVER_HEIGHT_PX = 116;

export interface DiffLineBlameTarget {
  filePath: string;
  line: number;
  /** Deleted lines live in the diff's base tree; everything else is the working tree. */
  side: "base" | "workingTree";
  left: number;
  top: number;
}

function resolveBlameBaseInput(base: DiffEditBaseRev): { rev: string } | { base: "branch" } | {} {
  if ("rev" in base) {
    return { rev: base.rev };
  }
  // Blame cannot read the index; index-backed scopes never enable it.
  return base.base === "branch" ? { base: "branch" } : {};
}

function hasActiveTextSelection(): boolean {
  const selection = window.getSelection();
  return selection !== null && selection.rangeCount > 0 && !selection.isCollapsed;
}

export function resolveDiffLineBlameTarget(
  filePath: string,
  line: DiffLineClickProps,
): DiffLineBlameTarget | null {
  if (!Number.isFinite(line.lineNumber) || line.lineNumber < 1) {
    return null;
  }
  if (hasActiveTextSelection()) {
    return null;
  }
  const lineRect = line.lineElement.getBoundingClientRect();
  const layout = resolveTranscriptSelectionActionLayout({
    selectionRect: new DOMRect(line.event.clientX, lineRect.top, 0, lineRect.height),
    pointer: { x: line.event.clientX, y: line.event.clientY },
    size: { width: BLAME_POPOVER_WIDTH_PX, height: BLAME_POPOVER_HEIGHT_PX },
  });
  return {
    filePath,
    line: line.lineNumber,
    side: line.lineType === "change-deletion" ? "base" : "workingTree",
    left: layout.left,
    top: layout.top,
  };
}

function BlameActionButton(props: { label: string; icon: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-ui-sm text-muted-foreground",
        ELEVATED_HOVER_SURFACE_RAISED_TEXT_CLASS_NAME,
      )}
      onClick={props.onClick}
    >
      {props.icon}
      <span>{props.label}</span>
    </button>
  );
}

export function DiffLineBlamePopover(props: {
  target: DiffLineBlameTarget;
  cwd: string | null;
  /** The diff's base revision, used to blame deleted lines where they still exist. */
  base: DiffEditBaseRev;
  timestampFormat: TimestampFormat;
  onReferenceInChat: ((target: DiffLineBlameTarget) => void) | undefined;
  onClose: () => void;
}) {
  const { t, formatLocale } = useTranslation();

  const { onClose } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const blameQuery = useQuery(
    gitBlameLineQueryOptions({
      cwd: props.cwd,
      filePath: props.target.filePath,
      line: props.target.line,
      ...(props.target.side === "base" ? resolveBlameBaseInput(props.base) : {}),
    }),
  );

  // Subscribed once; the effect event always calls the latest `onClose`.
  const closePopover = useEffectEvent(() => onClose());
  useEffect(() => {
    const close = () => closePopover();
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && containerRef.current?.contains(target)) {
        return;
      }
      close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, []);

  const blame = props.cwd === null ? undefined : blameQuery.data;
  const isLoadingBlame = props.cwd !== null && blameQuery.isPending;
  const referenceInChat = props.onReferenceInChat;
  const handleReferenceInChat = referenceInChat
    ? () => {
        referenceInChat(props.target);
        onClose();
      }
    : undefined;

  return (
    <div
      ref={containerRef}
      data-diff-line-blame="true"
      role="dialog"
      aria-label={t("common:blameForLine", { value0: props.target.line })}
      className="fixed z-50 flex flex-col gap-1.5 rounded-md border border-border bg-[var(--color-background-elevated-primary-opaque)] p-2 shadow-xl backdrop-blur-xl"
      style={{ left: props.target.left, top: props.target.top, width: BLAME_POPOVER_WIDTH_PX }}
    >
      {isLoadingBlame ? (
        <p className="text-ui-sm text-muted-foreground">{t("common:loadingBlame")}</p>
      ) : !blame ? (
        <p className="text-ui-sm text-muted-foreground">{t("common:blameUnavailable")}</p>
      ) : blame.uncommitted ? (
        <p className="text-ui text-foreground">{t("common:notCommittedYet")}</p>
      ) : (
        <>
          <p className="line-clamp-2 text-ui leading-snug text-foreground">{blame.summary}</p>
          <p className="flex items-center gap-1.5 text-ui-sm text-muted-foreground">
            <span className="truncate">{blame.author}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{blame.shortSha}</span>
          </p>
          {blame.authorTime.length > 0 ? (
            <p className="text-ui-sm text-[var(--color-text-foreground-tertiary)]">
              {formatShortDateTimestamp(blame.authorTime, props.timestampFormat, formatLocale)}
            </p>
          ) : null}
        </>
      )}
      {handleReferenceInChat || (blame && !blame.uncommitted) ? (
        <div className="flex items-center gap-1 border-t border-border pt-1.5">
          {blame && !blame.uncommitted ? (
            <BlameActionButton
              label={t("common:copySha")}
              icon={<CopyIcon className="size-3.5 shrink-0" />}
              onClick={() => {
                void navigator.clipboard?.writeText(blame.sha);
                onClose();
              }}
            />
          ) : null}
          {handleReferenceInChat ? (
            <BlameActionButton
              label={t("common:referenceLineInChat")}
              icon={<MessageCircleIcon className="size-3.5 shrink-0" />}
              onClick={handleReferenceInChat}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
