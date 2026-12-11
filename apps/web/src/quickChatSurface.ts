// FILE: quickChatSurface.ts
// Purpose: Whether this page is the desktop's quick chat window, which renders only the
//          quick chat and leaves the user's saved state to the main window.
// Layer: Web app environment
// Exports: IS_QUICK_CHAT_SURFACE, isQuickChatShortcutAvailable

import { isQuickChatSurfaceSearch } from "@synara/shared/quickChat";

import { QUICK_CHAT_ON } from "./betaFeatures";
import { isMacPlatform } from "./lib/utils";

/**
 * True in the floating quick chat window the desktop opens with `?surface=quick-chat`.
 * The bridge check keeps a plain browser tab with that query on the normal app.
 */
export const IS_QUICK_CHAT_SURFACE =
  typeof window !== "undefined" &&
  isQuickChatSurfaceSearch(window.location?.search) &&
  window.desktopBridge?.quickChat !== undefined;

/**
 * Whether Settings → Keybindings offers the global quick chat shortcut: Synara Beta's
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
