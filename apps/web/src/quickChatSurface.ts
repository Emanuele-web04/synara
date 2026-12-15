// FILE: quickChatSurface.ts
// Purpose: Whether this host offers the global quick chat shortcut.
// Layer: Web app environment
// Exports: isQuickChatShortcutAvailable

import { QUICK_CHAT_ON } from "./betaFeatures";
import { isMacPlatform } from "./lib/utils";

/**
 * Whether Settings → Keybindings offers the global quick chat shortcut: the
 * desktop app on macOS. The desktop main process applies the same rule and wins.
 */
export function isQuickChatShortcutAvailable(platform: string): boolean {
  return (
    QUICK_CHAT_ON &&
    isMacPlatform(platform) &&
    typeof window !== "undefined" &&
    window.desktopBridge?.quickChat !== undefined
  );
}
