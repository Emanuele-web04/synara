import type { KeybindingShortcut } from "@synara/contracts";

import { shortcutKeyFromEventCode } from "~/keybindings";
import { getNavigatorPlatform, isMacPlatform } from "~/lib/utils";

export function normalizeShortcutKeyToken(key: string): string | null {
  const normalized = key.toLowerCase();
  if (
    normalized === "meta" ||
    normalized === "control" ||
    normalized === "ctrl" ||
    normalized === "shift" ||
    normalized === "alt" ||
    normalized === "option"
  ) {
    return null;
  }
  if (normalized === " ") return "space";
  if (normalized === "escape") return "esc";
  if (normalized === "arrowup") return "arrowup";
  if (normalized === "arrowdown") return "arrowdown";
  if (normalized === "arrowleft") return "arrowleft";
  if (normalized === "arrowright") return "arrowright";
  if (normalized.length === 1) return normalized;
  if (/^f(?:[1-9]|1\d|2[0-4])$/.test(normalized)) return normalized;
  if (
    normalized === "enter" ||
    normalized === "tab" ||
    normalized === "backspace" ||
    normalized === "delete" ||
    normalized === "home" ||
    normalized === "end" ||
    normalized === "pageup" ||
    normalized === "pagedown"
  ) {
    return normalized;
  }
  return null;
}

/** Three tokens is the most the UI supports; reads the key like the recorder, so Option+S on macOS is "alt+s" rather than the "ß" it types. */
export function keybindingFromKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> &
    Partial<Pick<KeyboardEvent, "code">>,
  platform = getNavigatorPlatform(),
): string | null {
  const shortcut = shortcutFromKeyboardEvent(event, platform);
  if (!shortcut) return null;
  const modifiers = [
    shortcut.modKey,
    shortcut.metaKey,
    shortcut.ctrlKey,
    shortcut.altKey,
    shortcut.shiftKey,
  ].filter(Boolean).length;
  return modifiers <= 2 ? keybindingValueFromShortcut(shortcut) : null;
}

/** A plain typed letter or digit wins; otherwise use the physical key, since Option turns S into "ß", Space into NBSP and Shift 1 into "!". */
export function shortcutFromKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> &
    Partial<Pick<KeyboardEvent, "code">>,
  platform = getNavigatorPlatform(),
): KeybindingShortcut | null {
  const typedKey = event.key.toLowerCase();
  const key = /^[a-z0-9]$/.test(typedKey)
    ? typedKey
    : (shortcutKeyFromEventCode(event.code) ?? shortcutKeyFromToken(event.key));
  if (!key) return null;

  return { key, ...shortcutModifiersFromKeyboardEvent(event, platform) };
}

export function shortcutModifiersFromKeyboardEvent(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  platform = getNavigatorPlatform(),
): Omit<KeybindingShortcut, "key"> {
  const isMac = isMacPlatform(platform);
  return {
    modKey: isMac ? event.metaKey : event.ctrlKey,
    metaKey: isMac ? false : event.metaKey,
    ctrlKey: isMac ? event.ctrlKey : false,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  };
}

function shortcutKeyFromToken(key: string): string | null {
  const token = normalizeShortcutKeyToken(key);
  if (token === "space") return " ";
  if (token === "esc") return "escape";
  return token;
}

export function keybindingValueFromShortcut(shortcut: KeybindingShortcut): string {
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("mod");
  if (shortcut.ctrlKey) parts.push("ctrl");
  if (shortcut.metaKey) parts.push("meta");
  if (shortcut.altKey) parts.push("alt");
  if (shortcut.shiftKey) parts.push("shift");
  parts.push(shortcut.key === " " ? "space" : shortcut.key === "escape" ? "esc" : shortcut.key);
  return parts.join("+");
}
