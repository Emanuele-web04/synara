import { type ComponentProps, type ReactNode } from "react";
import { ChevronDownIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { COMPOSER_PICKER_TRIGGER_TEXT_CLASS_NAME } from "./composerPickerStyles";

export function PickerTriggerButton(
  props: {
    icon: ReactNode;
    label: ReactNode;
    compact?: boolean;
    hideLabel?: boolean;
    // Extra classes for the visible label, e.g. a container query that folds it to
    // `sr-only` where the strip is narrow (the label stays the accessible name).
    labelClassName?: string;
    // Drop the trailing chevron so the trigger reads as a plain label (e.g. the
    // folder picker) instead of an obvious dropdown.
    hideChevron?: boolean;
  } & Omit<ComponentProps<typeof Button>, "children" | "size">,
) {
  const {
    icon,
    label,
    compact,
    hideLabel,
    labelClassName,
    hideChevron,
    className,
    variant = "chrome",
    ...buttonProps
  } = props;

  return (
    <Button
      {...buttonProps}
      size="sm"
      variant={variant}
      {...(hideLabel && typeof label === "string" ? { title: label } : {})}
      className={cn(
        "min-w-0 justify-start overflow-hidden whitespace-nowrap px-1.5 text-[var(--color-text-foreground)] [&_svg]:mx-0",
        COMPOSER_PICKER_TRIGGER_TEXT_CLASS_NAME,
        compact ? "max-w-52 shrink-0" : "max-w-56 shrink sm:max-w-64 sm:px-1.5",
        className,
      )}
    >
      <span
        className={cn(
          "flex min-w-0 w-full items-center gap-1.5 overflow-hidden",
          hideLabel ? "gap-1" : compact ? "max-w-44" : undefined,
        )}
      >
        {icon ? (
          <span className="inline-flex size-3.5 shrink-0 items-center justify-center">{icon}</span>
        ) : null}
        {hideLabel ? (
          <span className="sr-only">{label}</span>
        ) : (
          <span className={cn("min-w-0 flex-1 truncate", labelClassName)}>{label}</span>
        )}
        {hideChevron ? null : (
          <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-60" />
        )}
      </span>
    </Button>
  );
}
