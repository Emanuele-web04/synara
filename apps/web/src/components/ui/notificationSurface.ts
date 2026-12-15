import { FLOATING_OVERLAY_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { cn } from "~/lib/utils";

// [-webkit-app-region:no-drag] keeps the card clickable over Electron's draggable titlebar, where the OS captures clicks.
const NOTIFICATION_SURFACE_BASE_CLASS_NAME =
  "border border-border bg-popover/94 [--notification-fg:var(--popover-foreground)] text-[var(--notification-fg)] shadow-lg/10 backdrop-blur-xl before:hidden [-webkit-app-region:no-drag] dark:shadow-lg/15";

export const COMPACT_NOTIFICATION_SURFACE_CLASS_NAME = `w-max max-w-[min(calc(100vw-2rem),28rem)] rounded-xl ${NOTIFICATION_SURFACE_BASE_CLASS_NAME}`;

export const EXPANDED_NOTIFICATION_SURFACE_CLASS_NAME = `w-full rounded-2xl ${NOTIFICATION_SURFACE_BASE_CLASS_NAME}`;

export const NOTIFICATION_ICON_CLASS_NAME =
  "text-[var(--notification-icon-fg,var(--notification-fg))]/92";

export type NotificationTone = "default" | "error";

// Error copy keeps the theme foreground because the destructive role color reads muddy on the tint; the icon carries the red.
const ERROR_NOTIFICATION_TONE_CLASS_NAME =
  "border-[color-mix(in_srgb,var(--destructive)_16%,transparent)] bg-[color-mix(in_srgb,var(--destructive)_5%,var(--popover))] [--notification-icon-fg:var(--destructive)] dark:border-[color-mix(in_srgb,var(--destructive)_13%,transparent)] dark:bg-[color-mix(in_srgb,var(--destructive)_8%,var(--popover))]";

export function notificationSurfaceClassName(options: {
  compact: boolean;
  floating?: boolean;
  tone?: NotificationTone;
}): string {
  return cn(
    options.compact
      ? COMPACT_NOTIFICATION_SURFACE_CLASS_NAME
      : EXPANDED_NOTIFICATION_SURFACE_CLASS_NAME,
    options.floating && FLOATING_OVERLAY_SURFACE_CLASS_NAME,
    options.tone === "error" && ERROR_NOTIFICATION_TONE_CLASS_NAME,
    options.floating &&
      options.tone === "error" &&
      "[--app-overlay-surface:color-mix(in_srgb,var(--destructive)_5%,var(--popover))] dark:[--app-overlay-surface:color-mix(in_srgb,var(--destructive)_8%,var(--popover))]",
  );
}
