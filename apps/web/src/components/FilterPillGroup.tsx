// FILE: FilterPillGroup.tsx
// Purpose: Plain text pill group for list scope filters (chip background on the active
//          option only) — the pull requests involvement/state tabs, the Tasks filters and the
//          Mates sidebar's computers. An option may end in a mark (a status dot).
// Layer: Shared list presentation
// Exports: FilterPillGroup

import type { ReactNode } from "react";

import { COARSE_HIT_AREA_CLASS_NAME, FOCUS_RING_CLASS_NAME } from "~/touchTargetStyles";
import { CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME } from "~/components/chat/chatHeaderControls";
import { cn } from "~/lib/utils";

export function FilterPillGroup<T extends string>({
  value,
  options,
  onChange,
  onIntent,
  ariaLabel,
  className,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; mark?: ReactNode }>;
  onChange: (value: T) => void;
  onIntent?: (value: T) => void;
  ariaLabel?: string;
  /** Lets the pills wrap where there is no room for one line (a narrow sidebar). */
  className?: string;
}) {
  return (
    // Sized off the shared UI font var so the pills track the user's font-size setting like
    // every Button-based control.
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn("flex items-center gap-1 text-ui", className)}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onFocus={() => onIntent?.(option.value)}
          onPointerEnter={() => onIntent?.(option.value)}
          onClick={() => onChange(option.value)}
          // Active uses the shared control-active token (real contrast in both modes) — the
          // elevated-secondary tint is a 2–4% hover wash and disappears on dark surfaces.
          className={cn(
            "rounded-md px-2.5 py-1 transition-colors",
            option.mark ? "inline-flex items-center gap-1.5" : null,
            FOCUS_RING_CLASS_NAME,
            COARSE_HIT_AREA_CLASS_NAME,
            option.value === value
              ? CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
          {option.mark}
        </button>
      ))}
    </div>
  );
}
