import { describe, expect, it } from "vitest";

import type { CanvasKey } from "./components/canvas/editor/canvasShortcuts";
import {
  INFINITY_SHORTCUT_GUIDE,
  infinityGestureSheetRows,
  infinityShortcutSheetRows,
  resolveInfinityKey,
  type InfinityKeyCommand,
} from "./infinityShortcuts";

const CODES: Readonly<Record<string, string>> = {
  " ": "Space",
  "=": "Equal",
  "+": "Equal",
  "-": "Minus",
  "/": "Slash",
  "?": "Slash",
  escape: "Escape",
  enter: "Enter",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
};

function press(key: string, modifiers: Partial<Omit<CanvasKey, "key" | "code">> = {}): CanvasKey {
  const code = CODES[key] ?? (/^[0-9]$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`);
  return { key, code, mod: false, shift: false, alt: false, ctrl: false, ...modifiers };
}

const canvas = { fullScreen: false };
const fullScreen = { fullScreen: true };

describe("resolveInfinityKey in canvas mode", () => {
  it("moves focus with the arrows, N / ⇧N and the digits", () => {
    expect(resolveInfinityKey(press("arrowright"), canvas)).toEqual({
      id: "focus-direction",
      dCol: 1,
      dRow: 0,
    });
    expect(resolveInfinityKey(press("arrowup"), canvas)).toEqual({
      id: "focus-direction",
      dCol: 0,
      dRow: -1,
    });
    expect(resolveInfinityKey(press("n"), canvas)).toEqual({ id: "cycle", step: 1 });
    expect(resolveInfinityKey(press("n", { shift: true }), canvas)).toEqual({
      id: "cycle",
      step: -1,
    });
    expect(resolveInfinityKey(press("1"), canvas)).toEqual({ id: "focus-index", index: 0 });
    expect(resolveInfinityKey(press("9"), canvas)).toEqual({ id: "focus-index", index: 8 });
    expect(resolveInfinityKey(press("0"), canvas)).toBeNull();
  });

  it("centres, fits and zooms like a design canvas", () => {
    expect(resolveInfinityKey(press("c"), canvas)).toEqual({ id: "centre" });
    // ⇧1 types "!" (or another sign per layout): matched by the key code.
    expect(resolveInfinityKey({ ...press("1", { shift: true }), key: "!" }, canvas)).toEqual({
      id: "fit-all",
    });
    expect(resolveInfinityKey({ ...press("2", { shift: true }), key: "@" }, canvas)).toEqual({
      id: "zoom-to-pane",
    });
    expect(resolveInfinityKey({ ...press("0", { shift: true }), key: ")" }, canvas)).toEqual({
      id: "actual-size",
    });
    expect(resolveInfinityKey(press("=", { mod: true }), canvas)).toEqual({
      id: "zoom-step",
      direction: 1,
    });
    // "+" needs Shift on most layouts.
    expect(resolveInfinityKey(press("+", { mod: true, shift: true }), canvas)).toEqual({
      id: "zoom-step",
      direction: 1,
    });
    expect(resolveInfinityKey(press("-", { mod: true }), canvas)).toEqual({
      id: "zoom-step",
      direction: -1,
    });
    expect(resolveInfinityKey(press("0", { mod: true }), canvas)).toEqual({ id: "actual-size" });
  });

  it("holds Space to pan, F for full screen, Enter to type", () => {
    expect(resolveInfinityKey(press(" "), canvas)).toEqual({ id: "hold-space" });
    expect(resolveInfinityKey(press("f"), canvas)).toEqual({ id: "toggle-full-screen" });
    expect(resolveInfinityKey(press("enter"), canvas)).toEqual({ id: "type" });
  });

  it("finds N, C and F by their physical keys on layouts without Latin letters", () => {
    // Russian ЙЦУКЕН: N types "т", C types "с", F types "а".
    expect(resolveInfinityKey({ ...press("n"), key: "т" }, canvas)).toEqual({
      id: "cycle",
      step: 1,
    });
    expect(resolveInfinityKey({ ...press("n", { shift: true }), key: "т" }, canvas)).toEqual({
      id: "cycle",
      step: -1,
    });
    expect(resolveInfinityKey({ ...press("c"), key: "с" }, canvas)).toEqual({ id: "centre" });
    expect(resolveInfinityKey({ ...press("f"), key: "а" }, canvas)).toEqual({
      id: "toggle-full-screen",
    });
    expect(resolveInfinityKey({ ...press("f"), key: "а" }, fullScreen)).toEqual({
      id: "toggle-full-screen",
    });
    // A Latin layout that moves letters keeps the letter it types (AZERTY's "a" key is Q).
    expect(resolveInfinityKey({ ...press("n"), code: "KeyB" }, canvas)).toEqual({
      id: "cycle",
      step: 1,
    });
    expect(resolveInfinityKey({ ...press("a"), code: "KeyN" }, canvas)).toBeNull();
  });

  it("leaves modified presses to the app (⌘N, ⌘⌥ arrows, ⌃ arrows, ⌥ letters)", () => {
    expect(resolveInfinityKey(press("n", { mod: true }), canvas)).toBeNull();
    expect(resolveInfinityKey(press("arrowright", { mod: true, alt: true }), canvas)).toBeNull();
    expect(resolveInfinityKey(press("arrowright", { ctrl: true }), canvas)).toBeNull();
    expect(resolveInfinityKey(press("f", { alt: true }), canvas)).toBeNull();
    expect(resolveInfinityKey(press("x"), canvas)).toBeNull();
  });
});

describe("resolveInfinityKey: undo, the picker and the sheet", () => {
  it("undoes and redoes the layout with ⌘Z and ⇧⌘Z", () => {
    expect(resolveInfinityKey(press("z", { mod: true }), canvas)).toEqual({ id: "undo" });
    expect(resolveInfinityKey(press("z", { mod: true, shift: true }), canvas)).toEqual({
      id: "redo",
    });
    // A plain Z, or ⌥⌘Z, is not the canvas's.
    expect(resolveInfinityKey(press("z"), canvas)).toBeNull();
    expect(resolveInfinityKey(press("z", { mod: true, alt: true }), canvas)).toBeNull();
  });

  it("opens the picker with / and the shortcuts sheet with ?, with or without Shift", () => {
    expect(resolveInfinityKey(press("/"), canvas)).toEqual({ id: "search" });
    expect(resolveInfinityKey(press("?", { shift: true }), canvas)).toEqual({ id: "help" });
    // Layouts where "/" needs Shift (German ⇧7) still type "/".
    expect(resolveInfinityKey({ ...press("/", { shift: true }), code: "Digit7" }, canvas)).toEqual({
      id: "search",
    });
    expect(resolveInfinityKey(press("/", { mod: true }), canvas)).toBeNull();
  });

  it("turns Centered mode on and off with L, not in full screen", () => {
    expect(resolveInfinityKey(press("l"), canvas)).toEqual({ id: "toggle-centered" });
    expect(resolveInfinityKey(press("l"), fullScreen)).toBeNull();
    expect(resolveInfinityKey(press("l", { mod: true }), canvas)).toBeNull();
  });

  it("lists the three-finger swipe, with what macOS needs for it, only on macOS", () => {
    const mac = infinityGestureSheetRows("MacIntel");
    expect(mac.map((row) => row.id)).toEqual([
      "infinity:gesture:select",
      "infinity:gesture:two-finger",
      "infinity:gesture:three-finger",
    ]);
    expect(mac[2]?.note).toBe("workspace:infinityGestureThreeFingerSwipeNote");
    expect(infinityGestureSheetRows("Win32").map((row) => row.id)).toEqual([
      "infinity:gesture:select",
      "infinity:gesture:two-finger",
    ]);
  });

  it("leaves all of them to the chat while a pane is full screen", () => {
    for (const key of [press("z", { mod: true }), press("/"), press("?", { shift: true })]) {
      expect(resolveInfinityKey(key, fullScreen)).toBeNull();
    }
  });
});

const sameCommand = (a: InfinityKeyCommand | null, b: InfinityKeyCommand | null) =>
  a !== null && b !== null && a.id === b.id;

describe("the shortcuts sheet's Infinity guide", () => {
  it("lists presses that mean what the guide says, and every canvas command", () => {
    const listed = new Set<string>();
    for (const entry of INFINITY_SHORTCUT_GUIDE) {
      for (const pressed of entry.presses) {
        const resolved = resolveInfinityKey(
          press(pressed.key, {
            mod: pressed.mod ?? false,
            shift: pressed.shift ?? false,
            alt: pressed.alt ?? false,
          }),
          canvas,
        );
        if (entry.command === null) {
          // Esc: typing mode's way out, never a canvas command.
          expect(resolved).toBeNull();
        } else {
          expect(sameCommand(resolved, entry.command), `${entry.label} ${pressed.key}`).toBe(true);
          listed.add(resolved!.id);
        }
      }
    }
    const every: InfinityKeyCommand["id"][] = [
      "hold-space",
      "focus-direction",
      "cycle",
      "focus-index",
      "centre",
      "fit-all",
      "zoom-to-pane",
      "actual-size",
      "zoom-step",
      "toggle-full-screen",
      "type",
      "undo",
      "redo",
      "search",
      "help",
      "toggle-centered",
    ];
    expect([...listed].toSorted()).toEqual(every.toSorted());
  });

  it("spells the presses for the platform", () => {
    const mac = new Map(infinityShortcutSheetRows("MacIntel").map((row) => [row.label, row]));
    expect(mac.get("workspace:infinityShortcutUndo")?.shortcutLabel).toBe("⌘Z");
    expect(mac.get("workspace:infinityShortcutRedo")?.shortcutLabel).toBe("⇧⌘Z");
    expect(mac.get("workspace:infinityShortcutPaneByNumber")?.shortcutLabel).toBe("1–9");
    expect(mac.get("workspace:infinityShortcutLeaveComposer")?.shortcutLabel).toBe("Esc");
    const windows = new Map(infinityShortcutSheetRows("Win32").map((row) => [row.label, row]));
    expect(windows.get("workspace:infinityShortcutRedo")?.shortcutLabel).toBe("Ctrl+Shift+Z");
  });
});

describe("resolveInfinityKey with a pane full screen", () => {
  it("keeps only F (back to the canvas) and Enter (type)", () => {
    expect(resolveInfinityKey(press("f"), fullScreen)).toEqual({ id: "toggle-full-screen" });
    expect(resolveInfinityKey(press("enter"), fullScreen)).toEqual({ id: "type" });
    for (const key of [press(" "), press("arrowleft"), press("n"), press("c"), press("1")]) {
      expect(resolveInfinityKey(key, fullScreen)).toBeNull();
    }
    // The zoom keys mean the app's zoom again, like in a normal chat.
    expect(resolveInfinityKey(press("=", { mod: true }), fullScreen)).toBeNull();
  });
});
