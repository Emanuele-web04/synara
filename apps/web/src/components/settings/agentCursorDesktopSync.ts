// FILE: agentCursorDesktopSync.ts
// Purpose: Mirror the agent cursor colors to the desktop main process, which
//          persists them and pushes them to the running Cua driver. A plain
//          browser has no bridge, so every path here is a no-op there.
// Layer: Settings UI wiring

import type { DesktopAgentCursorStyle } from "@synara/contracts";
import { useEffect } from "react";

import {
  DEFAULT_AGENT_CURSOR_COLOR_MODE,
  resolveAgentCursorColors,
  useAppSettings,
} from "~/appSettings";
import { useTheme } from "~/hooks/useTheme";

/**
 * Send one cursor-style value to the desktop main process. A rejected send is
 * swallowed: main already holds the last durable value, and a background
 * mirror failing must not surface as an error in the settings UI.
 */
export function pushAgentCursorStyleToDesktop(style: DesktopAgentCursorStyle | null): void {
  if (typeof window === "undefined") return;
  const bridge = window.desktopBridge?.computer;
  if (!bridge?.setCursorStyle) return;
  void bridge.setCursorStyle(style).catch(() => undefined);
}

/**
 * Mirror the agent cursor colors on mount and on every change, app-wide, so a
 * theme accent change anywhere (including a system appearance switch) reaches
 * the desktop cursor without opening Settings.
 */
export function AgentCursorDesktopSync(): null {
  const { settings } = useAppSettings();
  const accent = useTheme().activeTheme.theme.accent;
  const mode = settings.agentCursorColorMode ?? DEFAULT_AGENT_CURSOR_COLOR_MODE;
  const fill = settings.agentCursorFillColor ?? "";
  const rim = settings.agentCursorRimColor ?? "";
  useEffect(() => {
    pushAgentCursorStyleToDesktop(
      resolveAgentCursorColors(
        {
          agentCursorColorMode: mode,
          agentCursorFillColor: fill,
          agentCursorRimColor: rim,
        },
        accent,
      ),
    );
  }, [accent, mode, fill, rim]);
  return null;
}
