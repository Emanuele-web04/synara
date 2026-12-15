import type { DesktopAgentCursorStyle } from "@synara/contracts";
import { useEffect } from "react";

import {
  DEFAULT_AGENT_CURSOR_COLOR_MODE,
  resolveAgentCursorColors,
  useAppSettings,
} from "~/appSettings";
import { useTheme } from "~/hooks/useTheme";

export function pushAgentCursorStyleToDesktop(style: DesktopAgentCursorStyle | null): void {
  if (typeof window === "undefined") return;
  const bridge = window.desktopBridge?.computer;
  if (!bridge?.setCursorStyle) return;
  void bridge.setCursorStyle(style).catch(() => undefined);
}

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
