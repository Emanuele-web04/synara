import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

export const BUTTON_GROUP_ACTIVE_CLASS_NAME =
  "bg-[color-mix(in_srgb,var(--color-text-accent)_16%,transparent)] text-[var(--color-text-accent)] [:hover,[data-pressed]]:bg-[color-mix(in_srgb,var(--color-text-accent)_22%,transparent)] [:hover,[data-pressed]]:text-[var(--color-text-accent)]";

export const BUTTON_GROUP_SURFACE_CLASS_NAME =
  "rounded-full border border-[color:var(--color-border)] bg-[var(--color-background-button-secondary)]";

export const TOOLBAR_ICON_BUTTON_TONE_CLASS_NAME = "text-muted-foreground hover:text-foreground";

export function ButtonGroup({
  className,
  label,
  ...props
}: Omit<ComponentProps<"div">, "aria-label"> & { label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      data-slot="button-group"
      className={cn(
        "inline-flex shrink-0 items-center gap-px p-px [-webkit-app-region:no-drag] [&_button]:!size-7 [&_button]:rounded-full",
        BUTTON_GROUP_SURFACE_CLASS_NAME,
        className,
      )}
      {...props}
    />
  );
}

export function ButtonGroupSeparator({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      data-slot="button-group-separator"
      className={cn("mx-0.5 h-4 w-px shrink-0 bg-border", className)}
      {...props}
    />
  );
}
