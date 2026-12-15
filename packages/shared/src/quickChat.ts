// FILE: quickChat.ts
// Purpose: What the desktop main process and the web app agree on for the quick chat window:
//          how the window's page is addressed, where it runs, and which chords it may take
//          system-wide.
// Layer: Shared runtime utility (desktop main + web)

import type { KeybindingShortcut } from "@synara/contracts";

import { appSnapShortcutSystemConflict } from "./appSnapShortcut";
import { isBetaFeatureEnabled, QUICK_CHAT_BETA_FEATURE } from "./betaFeatures";
import type { SynaraDesktopFlavor } from "./desktopIdentity";

/** Search parameter the desktop adds to the app URL it loads in the quick chat window. */
export const QUICK_CHAT_SURFACE_SEARCH_PARAM = "surface";
export const QUICK_CHAT_SURFACE_SEARCH_VALUE = "quick-chat";

/** Whether a page URL's search string names the quick chat surface. */
export function isQuickChatSurfaceSearch(search: string | undefined): boolean {
  if (!search) return false;
  return (
    new URLSearchParams(search).get(QUICK_CHAT_SURFACE_SEARCH_PARAM) ===
    QUICK_CHAT_SURFACE_SEARCH_VALUE
  );
}

/**
 * Where the quick chat window runs. macOS only: Wayland compositors do not deliver
 * Electron's global shortcuts (portal registration reports success without a binding),
 * and the floating window is unverified on Windows. Available in every flavor.
 */
export function isQuickChatAvailable(input: {
  readonly platform: string;
  readonly flavor: SynaraDesktopFlavor | "unknown";
}): boolean {
  return input.platform === "darwin" && isBetaFeatureEnabled(QUICK_CHAT_BETA_FEATURE, input.flavor);
}

// Keys appSnapShortcutSystemConflict knows, in its KeyboardEvent.code form.
function appSnapKeyCode(key: string): string | null {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (key === " ") return "Space";
  if (key === "tab") return "Tab";
  return null;
}

type Modifier = "command" | "control" | "option" | "shift";

// macOS chords that already do something everywhere, beyond the single-modifier ones
// AppSnap refuses. Keyed by sorted modifiers + key.
const MAC_SYSTEM_CHORDS: Readonly<Record<string, string>> = {
  "command+option+ ": "macOS uses ⌥⌘Space for the Finder search window.",
  "command+control+ ": "macOS uses ⌃⌘Space for Emoji & Symbols.",
  "control+option+ ": "macOS uses ⌃⌥Space to switch input sources.",
  "control+ ": "macOS uses ⌃Space to switch input sources.",
  "command+control+q": "macOS uses ⌃⌘Q to lock the screen.",
  "command+shift+q": "macOS uses ⇧⌘Q to log out.",
  "command+shift+3": "macOS uses ⇧⌘3 for screenshots.",
  "command+shift+4": "macOS uses ⇧⌘4 for screenshots.",
  "command+shift+5": "macOS uses ⇧⌘5 for screenshots.",
  "command+control+f": "⌃⌘F enters full screen in almost every app.",
  "command+shift+z": "⇧⌘Z is Redo in almost every app.",
  "command+,": "⌘, opens Settings in almost every app.",
  "command+`": "macOS uses ⌘` to switch windows.",
};

/**
 * Why `shortcut` must not be reserved system-wide for the quick chat window, or null
 * when it can be. A global shortcut fires in every app, so a chord that types a
 * character or runs a universal action would stop working everywhere else.
 */
export function quickChatShortcutConflict(shortcut: KeybindingShortcut): string | null {
  const modifiers: Modifier[] = [];
  if (shortcut.modKey || shortcut.metaKey) modifiers.push("command");
  if (shortcut.ctrlKey) modifiers.push("control");
  if (shortcut.altKey) modifiers.push("option");
  if (shortcut.shiftKey) modifiers.push("shift");
  if (!modifiers.includes("command") && !modifiers.includes("control")) {
    return "A shortcut for every app needs ⌘ or ⌃: ⌥ and ⇧ chords type characters.";
  }
  // Pushed in alphabetical order, the order the table keys use.
  const system = MAC_SYSTEM_CHORDS[`${modifiers.join("+")}+${shortcut.key}`];
  if (system) return system;
  const code = appSnapKeyCode(shortcut.key);
  if (modifiers.length !== 1 || code === null) return null;
  return appSnapShortcutSystemConflict({ kind: "key-chord", modifier: modifiers[0]!, key: code });
}
