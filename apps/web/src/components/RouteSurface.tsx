import type { ReactNode } from "react";

import { SidebarHeaderNavigationControls } from "~/components/SidebarHeaderNavigationControls";
import {
  useDesktopTopBarTrafficLightGutterClassName,
  useDesktopTopBarWindowControlsGutterClassName,
} from "~/hooks/useDesktopTopBarGutter";
import { cn } from "~/lib/utils";
import {
  CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
  CHAT_SURFACE_HEADER_HEIGHT_CLASS,
  CHAT_SURFACE_HEADER_PADDING_X_CLASS,
} from "./chat/chatHeaderControls";
import { CHAT_BACKGROUND_CLASS_NAME } from "./chat/composerPickerStyles";

export function RouteSurface({ children }: { children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        CHAT_BACKGROUND_CLASS_NAME,
      )}
    >
      {children}
    </div>
  );
}

export function RouteSurfaceHeader({
  divider = true,
  windowControlsGutter = true,
  className,
  rowClassName,
  children,
}: {
  divider?: boolean;
  /** Off for a left column whose right neighbor already clears the window controls. */
  windowControlsGutter?: boolean;
  className?: string | undefined;
  rowClassName?: string | undefined;
  children?: ReactNode;
}) {
  const trafficLightGutterClassName = useDesktopTopBarTrafficLightGutterClassName();
  const windowControlsGutterClassName = useDesktopTopBarWindowControlsGutterClassName();
  return (
    <header
      className={cn(
        divider && CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
        CHAT_SURFACE_HEADER_PADDING_X_CLASS,
        "drag-region",
        trafficLightGutterClassName,
        windowControlsGutter && windowControlsGutterClassName,
        className,
      )}
    >
      <div
        className={cn(
          "flex items-center gap-2 sm:gap-3",
          CHAT_SURFACE_HEADER_HEIGHT_CLASS,
          rowClassName,
        )}
      >
        <SidebarHeaderNavigationControls collapsedGapClassName="-me-2 sm:-me-3" />
        {children}
      </div>
    </header>
  );
}
