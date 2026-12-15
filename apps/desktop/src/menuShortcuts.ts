import {
  DESKTOP_MENU_SHORTCUT_COMMANDS,
  DesktopMenuShortcuts,
  type DesktopMenuShortcutCommand,
  type KeybindingShortcut,
} from "@synara/contracts";
import { Schema } from "effect";
import type { MenuItemConstructorOptions } from "electron";

export interface DesktopKeyboardInput {
  type: string;
  key: string;
  code?: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

export type DesktopPhysicalZoomAction = "zoomOut" | null;

export type DesktopZoomShortcutAction = "zoomIn" | "zoomOut" | "resetZoom";

export interface DesktopNativeZoomTarget {
  getZoomLevel(): number;
  setZoomLevel(level: number): void;
}

export function resolveDesktopPhysicalZoomAction(
  platform: NodeJS.Platform,
  input: DesktopKeyboardInput,
): DesktopPhysicalZoomAction {
  if (
    platform !== "win32" ||
    input.type !== "keyDown" ||
    !input.control ||
    input.meta ||
    input.shift ||
    input.alt
  ) {
    return null;
  }

  const isMinusKey = input.key === "-" || input.code === "Minus" || input.code === "NumpadSubtract";
  return isMinusKey ? "zoomOut" : null;
}

export function applyDesktopPhysicalZoomAction(
  target: DesktopNativeZoomTarget,
  action: Exclude<DesktopPhysicalZoomAction, null>,
): void {
  if (action === "zoomOut") {
    // Electron's native zoomOut role subtracts half a zoom level; reuse that step so native and fallback zoom cannot drift.
    target.setZoomLevel(target.getZoomLevel() - 0.5);
  }
}

export function resolveDesktopZoomShortcutAction(
  platform: NodeJS.Platform,
  input: DesktopKeyboardInput,
): DesktopZoomShortcutAction | null {
  // Linux registers no native zoom accelerators (noisy desktop notifications), so main applies the chords; macOS/Windows keep native roles.
  if (
    platform !== "linux" ||
    input.type !== "keyDown" ||
    !input.control ||
    input.meta ||
    input.alt
  ) {
    return null;
  }

  // Numpad keys report dedicated codes; the key guard stops NumLock-off presses (Insert etc.) from zooming.
  if (input.code === "NumpadAdd" && input.key === "Add") return "zoomIn";
  if (input.code === "NumpadSubtract" && input.key === "Subtract") {
    return input.shift ? null : "zoomOut";
  }
  // "+" needs Shift on most layouts (including Italian), so Shift stays allowed for zoom-in; "-" and "0" are left alone with Shift.
  if (input.key === "+" || input.key === "=") return "zoomIn";
  if ((input.key === "-" || input.key === "_") && !input.shift) return "zoomOut";
  if (input.key === "0" && !input.shift) return "resetZoom";
  return null;
}

export function resolveDesktopMenuAccelerator(
  platform: NodeJS.Platform,
  accelerator: MenuItemConstructorOptions["accelerator"],
): MenuItemConstructorOptions["accelerator"] | undefined {
  return platform === "linux" ? undefined : accelerator;
}

export type DesktopMenuAccelerators = Readonly<Record<DesktopMenuShortcutCommand, string | null>>;

export const DEFAULT_DESKTOP_MENU_ACCELERATORS: DesktopMenuAccelerators = {
  "terminal.new": "CmdOrCtrl+T",
  "sidebar.toggle": "CmdOrCtrl+B",
  "browser.toggle": "CmdOrCtrl+Shift+B",
};

const NAMED_ACCELERATOR_KEYS = new Map<string, string>([
  [" ", "Space"],
  ["+", "Plus"],
  ["escape", "Escape"],
  ["enter", "Enter"],
  ["tab", "Tab"],
  ["backspace", "Backspace"],
  ["delete", "Delete"],
  ["insert", "Insert"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "PageUp"],
  ["pagedown", "PageDown"],
  ["arrowup", "Up"],
  ["arrowdown", "Down"],
  ["arrowleft", "Left"],
  ["arrowright", "Right"],
]);
const FUNCTION_KEY_PATTERN = /^f([1-9]|1\d|2[0-4])$/;
const LITERAL_ACCELERATOR_KEY_PATTERN = /^[0-9`~!@#$%^&*()\-_=[\]{}\\|;:'",.<>/?]$/;

function acceleratorKey(key: string): string | null {
  const named = NAMED_ACCELERATOR_KEYS.get(key);
  if (named) return named;
  if (/^[a-z]$/.test(key) || FUNCTION_KEY_PATTERN.test(key)) return key.toUpperCase();
  return LITERAL_ACCELERATOR_KEY_PATTERN.test(key) ? key : null;
}

/** Chords without Cmd/Ctrl/Alt (except F-keys) map to null: as menu accelerators they would swallow plain typing in the in-app browser. */
export function keybindingShortcutToAccelerator(
  shortcut: KeybindingShortcut,
  platform: NodeJS.Platform,
  { displayOnly = false }: { displayOnly?: boolean } = {},
): string | null {
  const key = acceleratorKey(shortcut.key);
  if (!key) return null;
  const hasCommandModifier =
    shortcut.modKey || shortcut.metaKey || shortcut.ctrlKey || shortcut.altKey;
  if (!displayOnly && !hasCommandModifier && !FUNCTION_KEY_PATTERN.test(shortcut.key)) return null;

  const isMac = platform === "darwin";
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("CmdOrCtrl");
  if (shortcut.ctrlKey && (isMac || !shortcut.modKey)) parts.push("Ctrl");
  if (shortcut.altKey) parts.push("Alt");
  if (shortcut.shiftKey) parts.push("Shift");
  if (shortcut.metaKey && !(isMac && shortcut.modKey)) parts.push(isMac ? "Cmd" : "Super");
  parts.push(key);
  return parts.join("+");
}

const isDesktopMenuShortcuts = Schema.is(DesktopMenuShortcuts);

export function resolveReportedMenuAccelerators(
  payload: unknown,
  platform: NodeJS.Platform,
): DesktopMenuAccelerators | null {
  if (!isDesktopMenuShortcuts(payload)) return null;
  const accelerators: Record<DesktopMenuShortcutCommand, string | null> = {
    ...DEFAULT_DESKTOP_MENU_ACCELERATORS,
  };
  for (const command of DESKTOP_MENU_SHORTCUT_COMMANDS) {
    const shortcut = payload[command];
    accelerators[command] = shortcut ? keybindingShortcutToAccelerator(shortcut, platform) : null;
  }
  return accelerators;
}

export function sameDesktopMenuAccelerators(
  left: DesktopMenuAccelerators,
  right: DesktopMenuAccelerators,
): boolean {
  return DESKTOP_MENU_SHORTCUT_COMMANDS.every((command) => left[command] === right[command]);
}

export function shouldUseNativeZoomMenuRoles(platform: NodeJS.Platform): boolean {
  return platform !== "linux";
}

/** macOS only: on Windows Ctrl+Alt is AltGr on many layouts (Hungarian AltGr+B types "{"); Linux has no native accelerators. */
export function resolveMatesMenuAccelerator(
  platform: NodeJS.Platform,
): MenuItemConstructorOptions["accelerator"] | undefined {
  return platform === "darwin" ? "Cmd+Alt+B" : undefined;
}

export function resolveKeyboardShortcutsMenuAccelerator(
  platform: NodeJS.Platform,
): MenuItemConstructorOptions["accelerator"] | undefined {
  // Windows Electron can treat Ctrl+- as Ctrl+/ on some layouts, stealing the native zoom-out accelerator before the page sees it.
  return platform === "darwin" ? "Cmd+/" : undefined;
}
