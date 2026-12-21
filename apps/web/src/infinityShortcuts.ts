import type { KeybindingShortcut } from "@synara/contracts";

import type { CanvasKey, CanvasShortcutPress } from "./components/canvas/editor/canvasShortcuts";
import { canvasShortcutLabel } from "./components/canvas/editor/canvasShortcuts";
import { formatShortcutLabel, resolveEventKeys } from "./keybindings";
import { isMacPlatform } from "./lib/utils";

export type InfinityKeyCommand =
  /** Space held: a drag anywhere pans. */
  | { readonly id: "hold-space" }
  /** ← → ↑ ↓: focus the nearest pane that way and centre it. */
  | { readonly id: "focus-direction"; readonly dCol: number; readonly dRow: number }
  /** N / ⇧N: the next / previous pane in reading order. */
  | { readonly id: "cycle"; readonly step: 1 | -1 }
  /** 1…9: the n-th pane in reading order (0-based here). */
  | { readonly id: "focus-index"; readonly index: number }
  /** C: centre the focused pane at the zoom it has. */
  | { readonly id: "centre" }
  /** ⇧1 */
  | { readonly id: "fit-all" }
  /** ⇧2 */
  | { readonly id: "zoom-to-pane" }
  /** ⇧0 (and ⌘0, so the app-wide zoom reset never fires on the canvas). */
  | { readonly id: "actual-size" }
  /** ⌘+ / ⌘−. */
  | { readonly id: "zoom-step"; readonly direction: 1 | -1 }
  /** F */
  | { readonly id: "toggle-full-screen" }
  /** Enter: the caret goes into the focused pane's composer. */
  | { readonly id: "type" }
  /** ⌘Z / ⇧⌘Z: the layout's undo and redo (moves, closes, adds, tidy-ups, desktops). */
  | { readonly id: "undo" }
  | { readonly id: "redo" }
  /** /: the pane picker (every pane on every desktop). */
  | { readonly id: "search" }
  /** ?: the app's shortcuts sheet. */
  | { readonly id: "help" }
  /** L: Centered mode on or off. */
  | { readonly id: "toggle-centered" };

const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  arrowleft: [-1, 0],
  arrowright: [1, 0],
  arrowup: [0, -1],
  arrowdown: [0, 1],
};

const digitOf = (code: string) => (/^(Digit|Numpad)[0-9]$/.test(code) ? Number(code.at(-1)) : null);

/**
 * The command a canvas-mode press means, or null when the canvas leaves it alone. While a pane
 * is full screen it reads like a normal chat: only F (back to the canvas) and Enter (type)
 * belong to the canvas, and the zoom keys keep their app-wide meaning.
 */
export function resolveInfinityKey(
  press: CanvasKey,
  mode: { readonly fullScreen: boolean },
): InfinityKeyCommand | null {
  const plain = !press.mod && !press.alt && !press.ctrl && !press.shift;
  // Letters match as the app's keybindings do: the letter the layout types, and on layouts
  // without Latin letters (Russian, Greek, Hebrew) the physical key.
  const keys = resolveEventKeys({ key: press.key, code: press.code });
  if (mode.fullScreen) {
    if (plain && keys.has("f")) return { id: "toggle-full-screen" };
    if (plain && press.key === "enter") return { id: "type" };
    return null;
  }
  if (press.mod && !press.alt) {
    if (keys.has("z")) return { id: press.shift ? "redo" : "undo" };
    // "+" needs Shift on most layouts, so Shift is allowed for zooming in.
    if (press.key === "=" || press.key === "+" || press.code === "NumpadAdd") {
      return { id: "zoom-step", direction: 1 };
    }
    if (press.shift) return null;
    if (press.key === "-" || press.code === "NumpadSubtract") {
      return { id: "zoom-step", direction: -1 };
    }
    if (press.code === "Digit0" || press.code === "Numpad0") return { id: "actual-size" };
    return null;
  }
  if (press.mod || press.alt || press.ctrl) return null;
  // Matched by the character typed: "/" and "?" need Shift on some layouts, or not.
  if (press.key === "/") return { id: "search" };
  if (press.key === "?") return { id: "help" };
  const digit = digitOf(press.code);
  if (press.shift) {
    // Matched by key code: ⇧1 types "!" (or another sign, per layout).
    if (digit === 1) return { id: "fit-all" };
    if (digit === 2) return { id: "zoom-to-pane" };
    if (digit === 0) return { id: "actual-size" };
    if (keys.has("n")) return { id: "cycle", step: -1 };
    return null;
  }
  if (press.key === " ") return { id: "hold-space" };
  const arrow = ARROWS[press.key];
  if (arrow) return { id: "focus-direction", dCol: arrow[0], dRow: arrow[1] };
  if (digit !== null && digit >= 1) return { id: "focus-index", index: digit - 1 };
  if (keys.has("n")) return { id: "cycle", step: 1 };
  if (keys.has("c")) return { id: "centre" };
  if (keys.has("f")) return { id: "toggle-full-screen" };
  if (keys.has("l")) return { id: "toggle-centered" };
  if (press.key === "enter") return { id: "type" };
  return null;
}

type PressModifiers = Partial<Omit<KeybindingShortcut, "key">>;

/** The documented press of each command that a tooltip or menu row names. */
export const INFINITY_SHORTCUT_PRESSES = {
  zoomIn: { key: "+", modifiers: { modKey: true } },
  zoomOut: { key: "-", modifiers: { modKey: true } },
  actualSize: { key: "0", modifiers: { shiftKey: true } },
  fitAll: { key: "1", modifiers: { shiftKey: true } },
  zoomToPane: { key: "2", modifiers: { shiftKey: true } },
  fullScreen: { key: "f", modifiers: {} },
  exitFullScreen: { key: "escape", modifiers: {} },
  type: { key: "enter", modifiers: {} },
  centre: { key: "c", modifiers: {} },
  centered: { key: "l", modifiers: {} },
} as const satisfies Record<string, { key: string; modifiers: PressModifiers }>;

/** A documented press spelled for this platform ("⇧1" on macOS, "Shift+1" elsewhere). */
export function infinityShortcutLabel(name: keyof typeof INFINITY_SHORTCUT_PRESSES): string {
  const press = INFINITY_SHORTCUT_PRESSES[name];
  return canvasShortcutLabel(press.key, press.modifiers);
}

/** One row of the shortcuts sheet: what it does and the presses that do it (one or more). */
export interface InfinityShortcutGuideEntry {
  /** What the presses mean on the canvas; null for Esc in a composer (typing mode). */
  readonly command: InfinityKeyCommand | null;
  /** A `workspace:` (or `common:`) translation key naming what it does. */
  readonly label: string;
  readonly presses: readonly CanvasShortcutPress[];
  /** Between the presses' labels ("←↑→↓", "1–9"). */
  readonly joiner?: string;
}

const press = (key: string, modifiers: Omit<CanvasShortcutPress, "key"> = {}) => ({
  key,
  ...modifiers,
});

/**
 * Every canvas-mode key with the presses that mean it, for the shortcuts sheet. A test replays
 * each press through {@link resolveInfinityKey} and checks every command is listed, so the
 * sheet cannot drift from the keys.
 */
export const INFINITY_SHORTCUT_GUIDE: readonly InfinityShortcutGuideEntry[] = [
  {
    command: { id: "focus-direction", dCol: 0, dRow: 0 },
    label: "workspace:infinityShortcutFocusDirection",
    presses: [press("arrowleft"), press("arrowup"), press("arrowright"), press("arrowdown")],
    joiner: " ",
  },
  {
    command: { id: "cycle", step: 1 },
    label: "workspace:infinityShortcutNextPane",
    presses: [press("n")],
  },
  {
    command: { id: "cycle", step: -1 },
    label: "workspace:infinityShortcutPreviousPane",
    presses: [press("n", { shift: true })],
  },
  {
    command: { id: "focus-index", index: 0 },
    label: "workspace:infinityShortcutPaneByNumber",
    presses: [press("1"), press("9")],
    joiner: "–",
  },
  { command: { id: "centre" }, label: "workspace:infinityShortcutCentre", presses: [press("c")] },
  {
    command: { id: "fit-all" },
    label: "workspace:infinityZoomToFitAll",
    presses: [press("1", { shift: true })],
  },
  {
    command: { id: "zoom-to-pane" },
    label: "workspace:infinityZoomToPane",
    presses: [press("2", { shift: true })],
  },
  {
    command: { id: "actual-size" },
    label: "workspace:canvasZoom100",
    presses: [press("0", { shift: true })],
  },
  {
    command: { id: "zoom-step", direction: 1 },
    label: "common:viewerToolbar_zoomIn",
    presses: [press("+", { mod: true })],
  },
  {
    command: { id: "zoom-step", direction: -1 },
    label: "common:viewerToolbar_zoomOut",
    presses: [press("-", { mod: true })],
  },
  {
    command: { id: "toggle-full-screen" },
    label: "workspace:infinityFullScreen",
    presses: [press("f")],
  },
  {
    command: { id: "toggle-centered" },
    label: "workspace:infinityShortcutCentered",
    presses: [press("l")],
  },
  { command: { id: "hold-space" }, label: "workspace:canvasShortcutPan", presses: [press(" ")] },
  { command: { id: "type" }, label: "workspace:infinityShortcutType", presses: [press("enter")] },
  { command: null, label: "workspace:infinityShortcutLeaveComposer", presses: [press("escape")] },
  {
    command: { id: "undo" },
    label: "workspace:infinityShortcutUndo",
    presses: [press("z", { mod: true })],
  },
  {
    command: { id: "redo" },
    label: "workspace:infinityShortcutRedo",
    presses: [press("z", { mod: true, shift: true })],
  },
  { command: { id: "search" }, label: "workspace:infinityShortcutSearch", presses: [press("/")] },
  { command: { id: "help" }, label: "workspace:infinityShortcutHelp", presses: [press("?")] },
];

/** The guide as rows of the app's shortcuts sheet, its presses spelled for `platform`. */
export function infinityShortcutSheetRows(
  platform: string,
): { id: string; label: string; shortcutLabel: string }[] {
  return INFINITY_SHORTCUT_GUIDE.map((item) => ({
    id: `infinity:${item.label}`,
    label: item.label,
    shortcutLabel: item.presses
      .map((pressed) =>
        formatShortcutLabel(
          {
            key: pressed.key,
            metaKey: false,
            ctrlKey: false,
            shiftKey: pressed.shift ?? false,
            altKey: pressed.alt ?? false,
            modKey: pressed.mod ?? false,
          },
          platform,
        ),
      )
      .join(item.joiner ?? " "),
  }));
}

/**
 * Trackpad gestures, for the shortcuts sheet: what they do, how they are done, and what macOS
 * needs for them. The three-finger swipe reaches the app only from the macOS desktop app.
 */
export function infinityGestureSheetRows(platform: string): {
  id: string;
  label: string;
  gesture: string;
  note?: string;
}[] {
  return [
    {
      id: "infinity:gesture:two-finger",
      label: "workspace:infinityShortcutSwipePane",
      gesture: "workspace:infinityGestureTwoFingerSwipe",
    },
    ...(isMacPlatform(platform)
      ? [
          {
            id: "infinity:gesture:three-finger",
            label: "workspace:infinityShortcutSwipeDesktop",
            gesture: "workspace:infinityGestureThreeFingerSwipe",
            note: "workspace:infinityGestureThreeFingerSwipeNote",
          },
        ]
      : []),
  ];
}
