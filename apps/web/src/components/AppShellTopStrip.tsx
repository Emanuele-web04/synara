import { isElectron } from "~/env";
import {
  DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS,
  useHasDesktopLeadingWindowControls,
} from "~/hooks/useDesktopTopBarGutter";
import { cn, isMacNavigatorPlatform } from "~/lib/utils";
import { CHAT_SURFACE_HEADER_HEIGHT_CLASS } from "./chat/chatHeaderControls";
import { SidebarLeadingControlsSlot } from "./SidebarHeaderNavigationControls";
import { useSidebar } from "./ui/sidebar";

export function AppShellTopStrip() {
  const { open } = useSidebar();
  const hasLeadingWindowControls = useHasDesktopLeadingWindowControls();
  const keepFallback = isElectron && isMacNavigatorPlatform();
  return (
    // Padding lives on the inner row: a box's own padding counts toward its width and would widen the column past the rail when collapsed.
    <header
      className={cn(
        "drag-region flex w-0 min-w-full shrink-0 overflow-hidden font-system-ui",
        CHAT_SURFACE_HEADER_HEIGHT_CLASS,
      )}
    >
      <div
        className={cn(
          "app-shell-top-strip flex shrink-0 items-center ps-4 pe-3",
          isElectron && hasLeadingWindowControls && DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS,
        )}
      >
        {open || keepFallback ? <SidebarLeadingControlsSlot fallback={!open} /> : null}
      </div>
    </header>
  );
}
