import { COARSE_HIT_AREA_CLASS_NAME, FOCUS_RING_CLASS_NAME } from "~/touchTargetStyles";
import { CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME } from "~/components/chat/chatHeaderControls";
import { cn } from "~/lib/utils";

export function FilterPillGroup<T extends string>({
  value,
  options,
  onChange,
  onIntent,
  ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  onIntent?: (value: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="flex items-center gap-1 text-ui">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onFocus={() => onIntent?.(option.value)}
          onPointerEnter={() => onIntent?.(option.value)}
          onClick={() => onChange(option.value)}
          // The elevated-secondary tint is a 2-4% hover wash that disappears on dark surfaces, so use the control-active token.
          className={cn(
            "rounded-md px-2.5 py-1 transition-colors",
            FOCUS_RING_CLASS_NAME,
            COARSE_HIT_AREA_CLASS_NAME,
            option.value === value
              ? CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
