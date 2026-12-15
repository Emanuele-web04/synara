// FILE: useDesktopTopBarGutter.ts
// Purpose: Decide when desktop top bars must clear the window controls: macOS traffic
//          lights at the top-left, and the frameless caption buttons on either side.
// Layer: Shared web shell chrome
// Depends on: sidebar context, electron env detection.

import {
  DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR,
  resolveMacDesktopTopBarTrafficLightGutterCssPx,
} from "@synara/shared/desktopChrome";
import type { DesktopWindowState } from "@synara/contracts";
import { useLayoutEffect } from "react";

import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { useOptionalSidebar } from "~/components/ui/sidebar";
import {
  resolveDesktopWindowButtonLayout,
  useDesktopCustomTitleBarState,
} from "~/hooks/useDesktopCustomTitleBar";
import { readDesktopZoomFactor, subscribeDesktopZoomFactor } from "~/lib/desktopZoom";
import { isMacNavigatorPlatform } from "~/lib/utils";
import { useInsideSurface } from "~/lib/hostWindow";

/**
 * Class name backed by `index.css` (not Tailwind) so the gutter survives zoom
 * retuning via {@link DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR}.
 */
export const DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS = "desktop-top-bar-traffic-light-gutter";
export const MACOS_FULLSCREEN_ATTRIBUTE = "data-macos-fullscreen";

/**
 * Marks a route's top bar: route headers sit on the shell band
 * above the inset content block (`index.css` paints them in the shell tone). Every top bar
 * already takes one of the gutter class names below, so the gutter hooks carry the marker.
 */
export const RAIL_LAYOUT_TOP_BAR_CLASS = "app-top-bar";

function withTopBarClass(gutterClassName: string | null): string {
  return gutterClassName
    ? `${RAIL_LAYOUT_TOP_BAR_CLASS} ${gutterClassName}`
    : RAIL_LAYOUT_TOP_BAR_CLASS;
}

/** Width of one renderer-drawn caption button (see `DesktopWindowControls`). */
export const DESKTOP_CAPTION_BUTTON_WIDTH_PX = 46;

/**
 * Caption buttons the frameless window draws at its top-left. Only a desktop button
 * layout (GNOME on Linux) puts them there; the default keeps all of them on the right.
 */
export function useDesktopLeadingCaptionButtonCount(): number {
  const titleBar = useDesktopCustomTitleBarState();
  if (!isDesktopPresentation || !titleBar.active) return 0;
  return resolveDesktopWindowButtonLayout(titleBar).left.length;
}

/**
 * Whether window controls sit at the window's top-left: the macOS traffic lights, or
 * caption buttons a Linux desktop layout moved there. Both share the leading gutter.
 */
export function useHasDesktopLeadingWindowControls(): boolean {
  const leadingCaptionButtons = useDesktopLeadingCaptionButtonCount();
  return isMacNavigatorPlatform() || leadingCaptionButtons > 0;
}

/**
 * Pure helper: should a top bar at the left edge of the desktop window reserve
 * space for the window controls there (macOS traffic lights, or Linux caption
 * buttons a desktop layout placed on the left)?
 *
 * The traffic lights live in the renderer area (titleBarStyle = "hiddenInset"),
 * so any chrome surface that sits flush against the window's left edge needs a
 * gutter, or its leading controls will collide with the close/minimize/zoom
 * buttons. The sidebar always sits on the left and provides that gutter while it
 * is open; when it is collapsed — or on mobile, where the drawer floats over
 * content instead of reserving a column — the next surface to the right has to
 * provide it instead.
 */
export function shouldReserveDesktopTopBarTrafficLightGutter(input: {
  isElectron: boolean;
  hasLeadingWindowControls: boolean;
  sidebarOpen: boolean;
  isMobile: boolean;
}): boolean {
  if (!input.isElectron) return false;
  if (!input.hasLeadingWindowControls) return false;
  // Mobile drawers float above content rather than reserving a column,
  // so the chat header always owns the left edge in that mode.
  if (input.isMobile) return true;
  return !input.sidebarOpen;
}

function applyTrafficLightGutterCssVar(zoomFactor: number): void {
  document.documentElement.style.setProperty(
    DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR,
    `${resolveMacDesktopTopBarTrafficLightGutterCssPx(zoomFactor)}px`,
  );
}

/**
 * Keeps the leading gutter in step with the controls at the window's
 * top-left: the macOS traffic lights (tracked through fullscreen and zoom), or the caption
 * buttons a Linux desktop layout puts there. Mount once near the app root (see `__root.tsx`).
 */
export function useSyncDesktopTopBarTrafficLightGutterZoom(): void {
  const isMacDesktop = isMacNavigatorPlatform();
  const leadingCaptionButtons = useDesktopLeadingCaptionButtonCount();

  // Caption buttons are renderer CSS pixels, so they already scale with zoom.
  useLayoutEffect(() => {
    if (isMacDesktop || leadingCaptionButtons === 0) {
      return;
    }
    document.documentElement.style.setProperty(
      DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR,
      `${leadingCaptionButtons * DESKTOP_CAPTION_BUTTON_WIDTH_PX}px`,
    );
    return () => {
      document.documentElement.style.removeProperty(DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR);
    };
  }, [isMacDesktop, leadingCaptionButtons]);

  useLayoutEffect(() => {
    if (!isDesktopPresentation || !isMacDesktop) {
      return;
    }

    applyTrafficLightGutterCssVar(readDesktopZoomFactor());

    const unsubscribeZoom = subscribeDesktopZoomFactor(applyTrafficLightGutterCssVar);
    const root = document.documentElement;
    const controls = window.desktopBridge?.windowControls;
    let receivedWindowEvent = false;
    let disposed = false;
    const applyWindowState = ({ isFullscreen }: DesktopWindowState) => {
      root.toggleAttribute(MACOS_FULLSCREEN_ATTRIBUTE, isFullscreen);
    };
    const unsubscribeWindow = controls?.onState((state) => {
      receivedWindowEvent = true;
      applyWindowState(state);
    });
    // A live transition outranks a possibly stale startup snapshot.
    void controls?.getState().then(
      (state) => {
        if (!disposed && !receivedWindowEvent) applyWindowState(state);
      },
      () => {},
    );

    // Preload can attach after the first layout pass; re-apply on the next frame.
    const frame = requestAnimationFrame(() => {
      applyTrafficLightGutterCssVar(readDesktopZoomFactor());
    });

    return () => {
      cancelAnimationFrame(frame);
      disposed = true;
      unsubscribeZoom();
      unsubscribeWindow?.();
      root.removeAttribute(MACOS_FULLSCREEN_ATTRIBUTE);
      root.style.removeProperty(DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR);
    };
  }, [isMacDesktop]);
}

/**
 * React hook variant of {@link shouldReserveDesktopTopBarTrafficLightGutter}
 * that returns the gutter className (or `null` when no gutter is needed).
 *
 * Use this for any chrome surface whose top bar can sit flush against the
 * window's left edge: chat header, settings header, workspace header, etc.
 */
/** No traffic-light gutter in a pop-out window: its own header sits where they would be. */
export function useDesktopTopBarTrafficLightGutterClassName(): string {
  const className = useMainWindowTrafficLightGutterClassName();
  return useInsideSurface() ? "" : className;
}

function useMainWindowTrafficLightGutterClassName(): string {
  // Surfaces such as the right dock can render outside a SidebarProvider; with no
  // sidebar there is nothing covering the window's left edge, so it reads as closed.
  const sidebar = useOptionalSidebar();
  const isMobile = sidebar?.isMobile ?? false;
  const open = sidebar?.open ?? false;
  const hasLeadingWindowControls = useHasDesktopLeadingWindowControls();
  const gutterClassName = shouldReserveDesktopTopBarTrafficLightGutter({
    isElectron: isDesktopPresentation,
    hasLeadingWindowControls,
    sidebarOpen: open,
    isMobile,
  })
    ? DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS
    : null;
  return withTopBarClass(gutterClassName);
}

/**
 * Tailwind padding that clears the frameless caption-button cluster.
 *
 * On Windows/Linux the Electron shell can be frameless (`frame: false`, see
 * apps/desktop main) and the renderer owns the minimize/maximize/close buttons.
 * They are rendered ONCE as a viewport-fixed cluster pinned to the window's
 * top-right corner (see {@link DesktopWindowControls} mounted in the root route),
 * mirroring how macOS insets its traffic lights at the top-left.
 *
 * Each caption button is 46px wide (the native Windows caption-button width) and as
 * tall as the top bar ({@link CHAT_SURFACE_HEADER_HEIGHT_PX}), so the default
 * three-button cluster spans 138px. A Linux desktop button layout can show fewer on the
 * right (see {@link resolveDesktopTopBarWindowControlsGutterClassName}). Any top bar
 * that can sit flush against
 * the window's right edge reserves that width here so its trailing controls never
 * slide underneath the floating buttons.
 *
 * The `!` (important) modifier is required for the same reason as the traffic-light
 * gutter: host headers carry their own `px-*` padding that `twMerge` does not treat
 * as conflicting with `pr-*`, so the override must win the cascade outright. Both the
 * base and `sm:` variants are emitted so it also beats `sm:px-*`.
 */
export const DESKTOP_TOP_BAR_WINDOW_CONTROLS_GUTTER_CLASS = "pr-[138px]! sm:pr-[138px]!";

// Literal class names per trailing button count, so Tailwind can see each of them.
const WINDOW_CONTROLS_GUTTER_CLASS_BY_BUTTON_COUNT: Record<1 | 2 | 3, string> = {
  1: "pr-[46px]! sm:pr-[46px]!",
  2: "pr-[92px]! sm:pr-[92px]!",
  3: DESKTOP_TOP_BAR_WINDOW_CONTROLS_GUTTER_CLASS,
};

/** Trailing gutter for the caption buttons on the right, or `null` when there are none. */
export function resolveDesktopTopBarWindowControlsGutterClassName(
  buttonCount: number,
): string | null {
  if (buttonCount <= 0) return null;
  if (buttonCount === 1 || buttonCount === 2) {
    return WINDOW_CONTROLS_GUTTER_CLASS_BY_BUTTON_COUNT[buttonCount];
  }
  return WINDOW_CONTROLS_GUTTER_CLASS_BY_BUTTON_COUNT[3];
}

/**
 * Pure helper: should a top bar at the right edge of the desktop window reserve
 * space for the custom caption buttons? Unlike the macOS traffic lights (whose
 * column is usually owned by the sidebar), the caption cluster always floats at
 * the window's top-right, so every right-flush chrome surface reserves the gutter
 * whenever the live window is frameless.
 */
export function shouldReserveDesktopTopBarWindowControlsGutter(input: {
  isElectron: boolean;
  customTitleBarActive: boolean;
}): boolean {
  return input.isElectron && input.customTitleBarActive;
}

/**
 * React hook variant of {@link shouldReserveDesktopTopBarWindowControlsGutter}
 * that returns the gutter className (or `null` when no gutter is needed).
 *
 * Use this for any chrome surface whose top bar can sit flush against the window's
 * right edge: chat header, workspace header, plugin nav, the right dock header, etc.
 */
/** No window-controls gutter in a pop-out window, whose own header has none. */
export function useDesktopTopBarWindowControlsGutterClassName(): string {
  const className = useMainWindowControlsGutterClassName();
  return useInsideSurface() ? "" : className;
}

function useMainWindowControlsGutterClassName(): string {
  const titleBar = useDesktopCustomTitleBarState();
  const gutterClassName = shouldReserveDesktopTopBarWindowControlsGutter({
    isElectron: isDesktopPresentation,
    customTitleBarActive: titleBar.active,
  })
    ? resolveDesktopTopBarWindowControlsGutterClassName(
        resolveDesktopWindowButtonLayout(titleBar).right.length,
      )
    : null;
  return withTopBarClass(gutterClassName);
}
