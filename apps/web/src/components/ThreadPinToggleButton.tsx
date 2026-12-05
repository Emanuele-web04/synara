// FILE: ThreadPinToggleButton.tsx
// Purpose: Shared pin/unpin icon button reused by sidebar thread rows.
// Layer: Sidebar UI primitive
// Exports: ThreadPinToggleButton
// Note: Uses IconButton (ghost) for row-hover background/text transitions.
//       SidebarIconButton is for section-header chrome; its flat `bg-transparent`
//       override suppresses the pin hover affordance.

import type React from "react";
import { PinStatusIcon, pinActionLabel } from "~/lib/pin";
import { cn } from "~/lib/utils";
import { IconButton } from "./ui/icon-button";
import { SIDEBAR_TRAILING_ICON_CLASS } from "./sidebarGlyphs";
import { useTranslation } from "~/i18n";

export function ThreadPinToggleButton({
  pinned,
  presentation,
  targetLabel: targetLabelProp,
  toneClassName,
  disabled,
  onToggle,
}: {
  pinned: boolean;
  presentation: "overlay" | "inline" | "leading";
  targetLabel?: string;
  toneClassName?: string;
  disabled?: boolean;
  onToggle: (event: React.MouseEvent<HTMLButtonElement> | React.MouseEvent) => void;
}) {
  const { t } = useTranslation();

  const targetLabel = targetLabelProp ?? t("common:thread");
  const label = pinActionLabel(targetLabel, pinned);

  return (
    <IconButton
      label={label}
      disabled={disabled}
      aria-pressed={pinned}
      title={label}
      size="icon-xs"
      variant="ghost"
      className={cn(
        "sidebar-icon-button pointer-events-auto size-5 rounded-sm border-transparent bg-transparent shadow-none transition-all hover:text-muted-foreground sm:size-5",
        toneClassName ?? "text-[var(--color-text-foreground-tertiary)]",
        presentation === "overlay"
          ? cn(
              "absolute left-1.5 top-1/2 z-30 -translate-y-1/2",
              // Hover/focus-only: the idle far-left slot shows the merge-status glyph
              // instead, and the pin only surfaces when the row is hovered/focused.
              "opacity-0 group-hover/thread-row:opacity-100 focus-visible:opacity-100",
            )
          : presentation === "leading"
            ? "relative z-10 shrink-0 text-[var(--color-text-foreground-tertiary)]"
            : "relative z-10 shrink-0",
      )}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={onToggle}
    >
      <PinStatusIcon pinned={pinned} className={SIDEBAR_TRAILING_ICON_CLASS} />
    </IconButton>
  );
}
