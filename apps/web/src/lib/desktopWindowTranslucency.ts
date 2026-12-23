import type { DesktopWindowTranslucency } from "@synara/contracts";
import { readWorkspaceFrame } from "./hosts/workspaceFrame";
import { isMacNavigatorPlatform } from "./utils";

export function readDesktopWindowTranslucency(): DesktopWindowTranslucency | null {
  if (typeof window === "undefined") return null;
  const frame = readWorkspaceFrame();
  // A Remote pane inherits only the controlling window's display metadata, not its native API.
  if (frame) {
    if (frame.controller.desktop !== true) return null;
    const readBacking = frame.controller.presentation?.readWindowTranslucency;
    // Older desktop controllers predate this getter; keep their Mac vibrancy only when it is absent, since an explicit null is authoritative.
    const value =
      readBacking === undefined ? (isMacNavigatorPlatform() ? "native" : null) : readBacking();
    return value === "native" || value === "compositor" ? value : null;
  }
  const value = window.desktopBridge?.windowTranslucency;
  return value === "native" || value === "compositor" ? value : null;
}
