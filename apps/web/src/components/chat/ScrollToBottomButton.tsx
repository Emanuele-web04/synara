// FILE: ScrollToBottomButton.tsx
// Purpose: The round "scroll to bottom" arrow that floats over a transcript's end while the
//          reader is away from it, shared by the main chat (ChatTranscriptPane) and SynMate's mate
//          threads. It stays mounted and fades/drifts with the shared disclosure motion; hidden,
//          it is inert (no pointer events, out of the tab order, hidden from assistive tech).
// Layer: Chat transcript UI
// Exports: ScrollToBottomButton

import type { CSSProperties } from "react";

import { useTranslation } from "~/i18n";
import { DISCLOSURE_CONTENT_MOTION_CLASS } from "~/lib/disclosureMotion";
import { ArrowDownIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

export function ScrollToBottomButton({
  visible,
  onClick,
  frameStyle,
}: {
  readonly visible: boolean;
  readonly onClick: () => void;
  /** The frame's insets (the composer's height under it, a side panel's width beside it), so
   * the button centers in the visible chat column just above the composer. */
  readonly frameStyle?: CSSProperties | undefined;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center py-1",
        // Reuse the shared disclosure motion so the arrow fades + drifts in/out with
        // the same 220ms ease-out curve (and motion-reduce fallback) as every other
        // show/hide in the app. The wrapper stays pointer-events-none; only the
        // button re-enables pointer events while visible.
        DISCLOSURE_CONTENT_MOTION_CLASS,
        visible ? "translate-y-0 opacity-100" : "-translate-y-1 opacity-0",
      )}
      style={frameStyle}
    >
      <button
        type="button"
        onClick={onClick}
        data-scroll-anchor-ignore
        aria-label={t("common:terminal_scrollToBottom")}
        aria-hidden={!visible}
        tabIndex={visible ? 0 : -1}
        className={cn(
          "flex size-8 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[var(--color-background-elevated-primary-opaque)] text-[var(--color-text-foreground)] backdrop-blur-md hover:cursor-pointer",
          // The hover tint is layered over the opaque fill instead of replacing it: the
          // shared elevated hover is a thin ink wash, which alone would let the
          // transcript read through the button.
          "hover:bg-[image:linear-gradient(var(--color-background-elevated-secondary),var(--color-background-elevated-secondary))]",
          visible ? "pointer-events-auto" : "pointer-events-none",
        )}
      >
        <ArrowDownIcon className="size-3.5" />
      </button>
    </div>
  );
}
