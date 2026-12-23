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

/** Class name backed by index.css, not Tailwind, so the gutter survives zoom retuning. */
export const DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CLASS = "desktop-top-bar-traffic-light-gutter";
export const MACOS_FULLSCREEN_ATTRIBUTE = "data-macos-fullscreen";

export const RAIL_LAYOUT_TOP_BAR_CLASS = "app-top-bar";

function withTopBarClass(gutterClassName: string | null): string {
  return gutterClassName
    ? `${RAIL_LAYOUT_TOP_BAR_CLASS} ${gutterClassName}`
    : RAIL_LAYOUT_TOP_BAR_CLASS;
}

export const DESKTOP_CAPTION_BUTTON_WIDTH_PX = 46;

export function useDesktopLeadingCaptionButtonCount(): number {
  const titleBar = useDesktopCustomTitleBarState();
  if (!isDesktopPresentation || !titleBar.active) return 0;
  return resolveDesktopWindowButtonLayout(titleBar).left.length;
}

export function useHasDesktopLeadingWindowControls(): boolean {
  const leadingCaptionButtons = useDesktopLeadingCaptionButtonCount();
  return isMacNavigatorPlatform() || leadingCaptionButtons > 0;
}

/** The traffic lights are in the renderer area; with the sidebar collapsed or on mobile, the next surface to the right provides the gutter. */
export function shouldReserveDesktopTopBarTrafficLightGutter(input: {
  isElectron: boolean;
  hasLeadingWindowControls: boolean;
  sidebarOpen: boolean;
  isMobile: boolean;
}): boolean {
  if (!input.isElectron) return false;
  if (!input.hasLeadingWindowControls) return false;
  if (input.isMobile) return true;
  return !input.sidebarOpen;
}

function applyTrafficLightGutterCssVar(zoomFactor: number): void {
  document.documentElement.style.setProperty(
    DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR,
    `${resolveMacDesktopTopBarTrafficLightGutterCssPx(zoomFactor)}px`,
  );
}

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

export function useDesktopTopBarTrafficLightGutterClassName(): string {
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

/** The ! modifier is required: host headers carry px-* padding that twMerge does not treat as conflicting with pr-*. */
export const DESKTOP_TOP_BAR_WINDOW_CONTROLS_GUTTER_CLASS = "pr-[138px]! sm:pr-[138px]!";

// Literal class names per trailing button count, so Tailwind can see each of them.
const WINDOW_CONTROLS_GUTTER_CLASS_BY_BUTTON_COUNT: Record<1 | 2 | 3, string> = {
  1: "pr-[46px]! sm:pr-[46px]!",
  2: "pr-[92px]! sm:pr-[92px]!",
  3: DESKTOP_TOP_BAR_WINDOW_CONTROLS_GUTTER_CLASS,
};

export function resolveDesktopTopBarWindowControlsGutterClassName(
  buttonCount: number,
): string | null {
  if (buttonCount <= 0) return null;
  if (buttonCount === 1 || buttonCount === 2) {
    return WINDOW_CONTROLS_GUTTER_CLASS_BY_BUTTON_COUNT[buttonCount];
  }
  return WINDOW_CONTROLS_GUTTER_CLASS_BY_BUTTON_COUNT[3];
}

export function shouldReserveDesktopTopBarWindowControlsGutter(input: {
  isElectron: boolean;
  customTitleBarActive: boolean;
}): boolean {
  return input.isElectron && input.customTitleBarActive;
}

export function useDesktopTopBarWindowControlsGutterClassName(): string {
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
