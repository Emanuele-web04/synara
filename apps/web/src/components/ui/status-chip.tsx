import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";

export const STATUS_GLYPH_CUTOUT_STROKE = "var(--color-background-surface, white)";

export function StatusDot({
  pulse = false,
  className,
  ...props
}: ComponentProps<"span"> & {
  pulse?: boolean;
}) {
  return (
    <span
      className={cn("size-1.5 shrink-0 rounded-full", pulse && "animate-pulse", className)}
      {...props}
    />
  );
}

const statusChipVariants = cva("flex items-center gap-1.5", {
  variants: {
    variant: {
      pill: "h-5.5 shrink-0 rounded-full px-2 text-ui-xs font-medium",
      inline: "min-w-0 text-ui-sm",
    },
  },
  defaultVariants: { variant: "inline" },
});

export function StatusChip({
  variant,
  dotClassName = "bg-current",
  pulse = false,
  className,
  children,
}: VariantProps<typeof statusChipVariants> & {
  dotClassName?: string;
  pulse?: boolean;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <span className={cn(statusChipVariants({ variant }), className)}>
      <StatusDot aria-hidden className={dotClassName} pulse={pulse} />
      {children}
    </span>
  );
}
