import type { ComponentProps, CSSProperties } from "react";
import { CHAT_SURFACE_HEADER_HEIGHT_PX } from "@synara/shared/desktopChrome";
import { ShellTopBarProvider } from "./shellTopBarContext";
import { SidebarProvider } from "./ui/sidebar";

/** Local and remote content use the same shell surfaces and sidebar geometry. */
export function ChatShell({
  fullWidthTopBar,
  children,
  ...props
}: ComponentProps<typeof SidebarProvider> & { fullWidthTopBar?: boolean }) {
  const open = props.controls?.open ?? props.open ?? props.defaultOpen ?? true;
  return (
    <SidebarProvider
      {...props}
      className={
        fullWidthTopBar
          ? "h-svh flex-col overflow-hidden bg-[var(--app-rail-shell-background)]"
          : "h-svh overflow-hidden bg-[var(--app-rail-shell-background)]"
      }
      style={{ "--app-top-strip-height": `${CHAT_SURFACE_HEADER_HEIGHT_PX}px` } as CSSProperties}
      data-sidebar-side="left"
      data-sidebar-layout="rail"
      data-shell-sidebar-state={open ? "expanded" : "collapsed"}
      data-shell-top-bar={fullWidthTopBar ? "full" : undefined}
    >
      <ShellTopBarProvider hasFullWidthTopBar={Boolean(fullWidthTopBar)}>
        {children}
      </ShellTopBarProvider>
    </SidebarProvider>
  );
}
