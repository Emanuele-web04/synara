import type { ReactNode } from "react";

import {
  ENVIRONMENT_PANEL_MOTION_CLASS,
  ENVIRONMENT_PANEL_OVERLAY_WRAPPER_CLASS_NAME,
  ENVIRONMENT_PANEL_SURFACE_CLASS_NAME,
} from "~/components/chat/composerPickerStyles";
import { useInPageGlassOverlay } from "~/hooks/useInPageGlassOverlay";
import { cn } from "~/lib/utils";

export interface SidePanelOverlayProps {
  open: boolean;
  /**
   * Docked insets the transcript beside the card; floating lays the card over it. A floating
   * card has that content cut out from under it on a glass window (see glassOverlayCutout.ts).
   */
  variant: "docked" | "floating";
  className?: string | undefined;
  cardClassName?: string | undefined;
  children: ReactNode;
  trailing?: ReactNode;
}

export function SidePanelOverlay({
  open,
  variant,
  className,
  cardClassName,
  children,
  trailing,
}: SidePanelOverlayProps) {
  const glassOverlayRef = useInPageGlassOverlay<HTMLDivElement>(variant === "floating");
  return (
    <div
      ref={glassOverlayRef}
      className={cn(ENVIRONMENT_PANEL_OVERLAY_WRAPPER_CLASS_NAME, className)}
      data-environment-panel-variant={variant}
      aria-hidden={!open}
      inert={!open}
    >
      <div
        className={cn(
          ENVIRONMENT_PANEL_SURFACE_CLASS_NAME,
          ENVIRONMENT_PANEL_MOTION_CLASS,
          "flex min-w-0 max-w-full flex-col",
          cardClassName,
          open
            ? "pointer-events-auto translate-x-0 opacity-100"
            : "pointer-events-none translate-x-full opacity-0",
        )}
      >
        {children}
      </div>
      {trailing}
    </div>
  );
}
