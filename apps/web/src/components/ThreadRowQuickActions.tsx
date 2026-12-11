import type { MouseEvent } from "react";
import type { ThreadId } from "@synara/contracts";

import { CircleCheckIcon, Undo2Icon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";
import { SidebarIconButton } from "./SidebarIconButton";
import { SIDEBAR_TRAILING_ICON_CLASS } from "./sidebarGlyphs";
import { ThreadArchiveActionButton } from "./ThreadArchiveActionButton";
import { ThreadPinToggleButton } from "./ThreadPinToggleButton";

function stopActivation(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/** The same pin, archive and completion controls serve local and remote thread rows. */
export function ThreadRowQuickActions({
  threadId,
  isPinned,
  isSettled,
  isSnoozed = false,
  disabled = false,
  archiveDisabled = false,
  toneClassName = "text-[var(--color-text-foreground-tertiary)]",
  onTogglePinned,
  onArchive,
  onDone,
}: {
  threadId: ThreadId;
  isPinned: boolean;
  isSettled: boolean;
  isSnoozed?: boolean;
  disabled?: boolean;
  archiveDisabled?: boolean;
  toneClassName?: string;
  onTogglePinned: () => void;
  onArchive: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();

  const doneLabel = isSnoozed
    ? t("workspace:returnNow")
    : isSettled
      ? t("workspace:toast_undo")
      : t("git:detail_done");
  return (
    <span
      className="pointer-events-auto inline-flex items-center gap-1"
      onDoubleClick={stopActivation}
      onPointerUp={(event) => event.stopPropagation()}
    >
      <ThreadPinToggleButton
        pinned={isPinned}
        presentation="inline"
        disabled={disabled}
        toneClassName={toneClassName}
        onToggle={(event) => {
          stopActivation(event);
          onTogglePinned();
        }}
      />
      <ThreadArchiveActionButton
        threadId={threadId}
        disabled={disabled || archiveDisabled}
        toneClassName={toneClassName}
        onArchive={onArchive}
      />
      <SidebarIconButton
        icon={isSnoozed || isSettled ? Undo2Icon : CircleCheckIcon}
        label={doneLabel}
        title={doneLabel}
        disabled={disabled}
        iconClassName={SIDEBAR_TRAILING_ICON_CLASS}
        className={cn("hover:text-foreground", toneClassName)}
        onMouseDown={stopActivation}
        onClick={(event) => {
          stopActivation(event);
          onDone();
        }}
      />
    </span>
  );
}
