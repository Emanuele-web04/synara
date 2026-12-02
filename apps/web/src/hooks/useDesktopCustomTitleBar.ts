// FILE: useDesktopCustomTitleBar.ts
// Purpose: Track whether the live Electron window is using the frameless custom title bar.
// Layer: Shared web shell chrome
// Depends on: desktop bridge customTitleBar IPC.

import { useEffect, useState } from "react";

import type { DesktopCustomTitleBarState, DesktopWindowButtonLayout } from "@synara/contracts";

import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { getNavigatorPlatform, isLinuxPlatform, isWindowsPlatform } from "~/lib/utils";

const DEFAULT_STATE: DesktopCustomTitleBarState = {
  supported: false,
  preference: true,
  active: false,
  roundedCornersPreference: true,
  roundedCornersActive: true,
  restartRequired: false,
};

/** Caption buttons when the desktop has no layout of its own (Windows, non-GNOME Linux). */
export const DEFAULT_DESKTOP_WINDOW_BUTTON_LAYOUT: DesktopWindowButtonLayout = {
  left: [],
  right: ["minimize", "maximize", "close"],
};

/**
 * Last layout the bridge reported. The main process reads it once per run, so later
 * mounts (route headers, gutters) start from it instead of flashing the default.
 */
let lastWindowButtonLayout: DesktopWindowButtonLayout | null = null;

/**
 * Optimistic default before the bridge replies. Matches the shared platform
 * default (custom title bar on for Windows/Linux) so gutters and caption
 * buttons appear without a one-frame flash on the common path.
 */
export function initialDesktopCustomTitleBarActive(): boolean {
  if (!isDesktopPresentation) return false;
  const platform = getNavigatorPlatform();
  return isWindowsPlatform(platform) || isLinuxPlatform(platform);
}

export function useDesktopCustomTitleBarState(): DesktopCustomTitleBarState {
  const [state, setState] = useState<DesktopCustomTitleBarState>(() => {
    const active = initialDesktopCustomTitleBarActive();
    return {
      ...DEFAULT_STATE,
      active,
      supported: active,
      ...(lastWindowButtonLayout ? { windowButtonLayout: lastWindowButtonLayout } : {}),
    };
  });

  useEffect(() => {
    const presentation = readWorkspaceFrame()?.controller.presentation;
    const nextState = presentation
      ? presentation.readCustomTitleBarState()
      : window.desktopBridge?.customTitleBar?.getState();
    if (!nextState) return;
    let cancelled = false;

    void nextState.then((next) => {
      lastWindowButtonLayout = next.windowButtonLayout ?? null;
      if (!cancelled) setState(next);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}

export function useDesktopCustomTitleBarActive(): boolean {
  return useDesktopCustomTitleBarState().active;
}

export function resolveDesktopWindowButtonLayout(
  state: Pick<DesktopCustomTitleBarState, "windowButtonLayout">,
): DesktopWindowButtonLayout {
  return state.windowButtonLayout ?? DEFAULT_DESKTOP_WINDOW_BUTTON_LAYOUT;
}
