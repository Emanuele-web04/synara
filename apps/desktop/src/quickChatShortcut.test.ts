import type { KeybindingShortcut } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  QuickChatController,
  quickChatWindowBounds,
  type QuickChatControllerOptions,
} from "./quickChatShortcut";

const WORK_AREA = { x: 0, y: 25, width: 1512, height: 920 };
const SIZE = { width: 620, height: 232 };

function chord(key: string, modifiers: Partial<KeybindingShortcut> = {}): KeybindingShortcut {
  return {
    key,
    modKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

const DEFAULT_CHORD = chord(" ", { modKey: true, shiftKey: true });

function setup(overrides: Partial<QuickChatControllerOptions> = {}) {
  const handlers = new Map<string, () => void>();
  const taken = new Set<string>();
  const registry = {
    register: vi.fn((accelerator: string, callback: () => void) => {
      if (taken.has(accelerator) || handlers.has(accelerator)) return false;
      handlers.set(accelerator, callback);
      return true;
    }),
    unregister: vi.fn((accelerator: string) => {
      handlers.delete(accelerator);
    }),
  };
  const onToggle = vi.fn();
  const controller = new QuickChatController({
    available: true,
    platform: "darwin",
    shortcutRegistry: registry,
    onToggle,
    ...overrides,
  });
  const press = (accelerator: string) => {
    const handler = handlers.get(accelerator);
    if (!handler) throw new Error(`${accelerator} is not registered`);
    handler();
  };
  return { controller, registry, handlers, taken, onToggle, press };
}

describe("quickChatWindowBounds", () => {
  it("centers the window a little under a fifth of the way down", () => {
    expect(quickChatWindowBounds(WORK_AREA, SIZE)).toEqual({
      x: Math.round((1512 - SIZE.width) / 2),
      y: 25 + Math.round(920 * 0.18),
      ...SIZE,
    });
  });

  it("stays on a secondary display and inside a short one", () => {
    const bounds = quickChatWindowBounds({ x: -1200, y: 100, width: 600, height: 200 }, SIZE);

    expect(bounds.x).toBe(-1200);
    expect(bounds.width).toBe(600);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(300);
    expect(bounds.y).toBeGreaterThanOrEqual(100);
  });
});

describe("QuickChatController shortcuts", () => {
  it("registers the default chord system-wide", () => {
    const { controller, handlers } = setup();

    const state = controller.setShortcuts([DEFAULT_CHORD]);

    expect([...handlers.keys()]).toEqual(["CmdOrCtrl+Shift+Space"]);
    expect(state).toEqual({
      available: true,
      shortcuts: [{ shortcut: DEFAULT_CHORD, status: "registered" }],
    });
  });

  it("reports a chord another app holds as taken", () => {
    const { controller, taken } = setup();
    taken.add("CmdOrCtrl+Shift+Space");

    expect(controller.setShortcuts([DEFAULT_CHORD]).shortcuts).toEqual([
      { shortcut: DEFAULT_CHORD, status: "taken" },
    ]);
  });

  it("refuses system chords without registering them", () => {
    const { controller, registry } = setup();
    const spotlight = chord(" ", { modKey: true });

    const state = controller.setShortcuts([spotlight]);

    expect(registry.register).not.toHaveBeenCalled();
    expect(state.shortcuts).toEqual([
      { shortcut: spotlight, status: "refused", reason: "macOS uses ⌘ Space for Spotlight." },
    ]);
  });

  it("replaces the previous chords and releases them when the command is unassigned", () => {
    const { controller, handlers } = setup();
    const other = chord("k", { metaKey: true, ctrlKey: true });

    controller.setShortcuts([DEFAULT_CHORD]);
    controller.setShortcuts([other]);
    expect([...handlers.keys()]).toEqual(["Ctrl+Cmd+K"]);

    expect(controller.setShortcuts([])).toEqual({ available: true, shortcuts: [] });
    expect(handlers.size).toBe(0);
  });

  it("does not re-register an unchanged report or a repeated chord", () => {
    const { controller, registry } = setup();

    controller.setShortcuts([DEFAULT_CHORD, DEFAULT_CHORD]);
    controller.setShortcuts([DEFAULT_CHORD, DEFAULT_CHORD]);

    expect(registry.register).toHaveBeenCalledTimes(1);
    expect(registry.unregister).not.toHaveBeenCalled();
  });

  it("keeps the current chords when a report is malformed", () => {
    const { controller, handlers } = setup();
    controller.setShortcuts([DEFAULT_CHORD]);

    controller.setShortcuts([{ key: 42 }]);
    controller.setShortcuts("mod+shift+space");

    expect([...handlers.keys()]).toEqual(["CmdOrCtrl+Shift+Space"]);
  });

  it("registers nothing where it is unavailable", () => {
    const { controller, registry } = setup({ available: false });

    expect(controller.setShortcuts([DEFAULT_CHORD])).toEqual({ available: false, shortcuts: [] });

    expect(registry.register).not.toHaveBeenCalled();
  });

  it("runs its action each time a registered chord is pressed", () => {
    const { controller, onToggle, press } = setup();
    controller.setShortcuts([DEFAULT_CHORD]);

    press("CmdOrCtrl+Shift+Space");
    press("CmdOrCtrl+Shift+Space");

    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("releases its chords when disposed and registers no more", () => {
    const { controller, handlers } = setup();
    controller.setShortcuts([DEFAULT_CHORD]);

    controller.dispose();

    expect(handlers.size).toBe(0);
    controller.setShortcuts([chord("k", { metaKey: true, ctrlKey: true })]);
    expect(handlers.size).toBe(0);
  });
});
