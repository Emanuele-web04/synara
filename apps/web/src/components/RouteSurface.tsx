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
  center,
  trailing,
}: {
  divider?: boolean;
  windowControlsGutter?: boolean;
  className?: string | undefined;
  rowClassName?: string | undefined;
  children?: ReactNode;
  /**
   * Content in the middle of the bar (Synara Infinity's desktops, like macOS Spaces). It
   * shrinks first, so it never covers the leading content or `trailing`.
   */
  center?: ReactNode;
  /** Content at the bar's end (actions), never shrunk. */
  trailing?: ReactNode;
}) {
  const trafficLightGutterClassName = useDesktopTopBarTrafficLightGutterClassName();
  const windowControlsGutterClassName = useDesktopTopBarWindowControlsGutterClassName();
  const sections = center !== undefined || trailing !== undefined;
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
      {sections ? (
        <div
          className={cn(
            // Leading content, the middle (shrinks to nothing first), the end (never shrinks).
            "grid grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-2 sm:gap-3",
            CHAT_SURFACE_HEADER_HEIGHT_CLASS,
            rowClassName,
          )}
        >
          <div className="flex min-w-0 items-center gap-2 overflow-hidden sm:gap-3">
            <SidebarHeaderNavigationControls collapsedGapClassName="-me-2 sm:-me-3" />
            {children}
          </div>
          <div className="flex min-w-0 items-center justify-center">{center}</div>
          <div className="flex items-center justify-end gap-1">{trailing}</div>
        </div>
      ) : (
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
      )}
    </header>
  );
}
