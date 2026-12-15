// FILE: CountTabs.tsx
// Purpose: Quiet text tabs at list size, each with its count: one radio group with arrow-key
//          selection, in the chat surface's control fill and ink. The GitHub inbox's kind tabs
//          and the Inbox triage feed's lists.
// Layer: Shared presentation
// Exports: CountTabs, CountTabOption

import {
  CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME,
  CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME,
  CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
} from "~/components/chat/chatHeaderControls";
import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { COARSE_HIT_AREA_TALL_CLASS_NAME, FOCUS_RING_CLASS_NAME } from "~/touchTargetStyles";

export interface CountTabOption<T extends string> {
  readonly value: T;
  /** The tab's full name, read with its count. */
  readonly label: string;
  /** What the tab shows, when shorter than its name. */
  readonly shortLabel?: string;
  /** Left out while unknown. */
  readonly count?: number | undefined;
}

export function CountTabs<T extends string>({
  value,
  options,
  ariaLabel,
  onChange,
}: {
  value: T;
  options: readonly CountTabOption<T>[];
  ariaLabel: string;
  onChange: (value: T) => void;
}) {
  const { t } = useTranslation();
  const radioItemProps = useRadioGroupKeyboardNav({
    values: options.map((option) => option.value),
    value,
    onValueChange: onChange,
  });
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex items-center gap-0.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={
              option.count === undefined
                ? option.label
                : t("workspace:symbol2", { value0: option.label, value1: option.count })
            }
            className={cn(
              "flex h-5 items-center gap-1 rounded-md px-1.5 text-ui-xs transition-colors",
              FOCUS_RING_CLASS_NAME,
              COARSE_HIT_AREA_TALL_CLASS_NAME,
              active
                ? CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME
                : cn(
                    CHAT_SURFACE_CONTROL_IDLE_TEXT_CLASS_NAME,
                    CHAT_SURFACE_CONTROL_HOVER_CLASS_NAME,
                  ),
            )}
            onClick={() => onChange(option.value)}
            {...radioItemProps(option.value)}
          >
            {option.shortLabel ?? option.label}
            {option.count === undefined ? null : (
              <span className="text-ui-xs font-normal tabular-nums text-muted-foreground">
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
