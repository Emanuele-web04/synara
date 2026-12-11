import type { KeybindingShortcut } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  QUICK_CHAT_WINDOW_SIZE,
  QuickChatController,
  quickChatWindowBounds,
  type QuickChatControllerOptions,
  type QuickChatWindow,
} from "./quickChatWindow";

const SHOWN = "quick-chat-shown";
const WORK_AREA = { x: 0, y: 25, width: 1512, height: 920 };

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

function fakeWindow() {
  let visible = false;
  let focused = false;
  let destroyed = false;
  const window = {
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    isFocused: () => focused,
    setBounds: vi.fn(),
    show: vi.fn(() => {
      visible = true;
    }),
    focus: vi.fn(() => {
      focused = true;
    }),
    hide: vi.fn(() => {
      visible = false;
      focused = false;
    }),
    destroy: vi.fn(() => {
      destroyed = true;
      visible = false;
    }),
    webContents: { send: vi.fn() },
    /** The user clicked another app: the window stays up but loses focus. */
    blur: () => {
      focused = false;
    },
  };
  return window satisfies QuickChatWindow;
}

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
  const windows: ReturnType<typeof fakeWindow>[] = [];
  const createWindow = vi.fn(() => {
    const window = fakeWindow();
    windows.push(window);
    return window;
  });
  const controller = new QuickChatController({
    available: true,
    platform: "darwin",
    shortcutRegistry: registry,
    createWindow,
    displayWorkArea: () => WORK_AREA,
    shownChannel: SHOWN,
    ...overrides,
  });
  const press = (accelerator: string) => {
    const handler = handlers.get(accelerator);
    if (!handler) throw new Error(`${accelerator} is not registered`);
    handler();
  };
  return { controller, registry, handlers, taken, windows, createWindow, press };
}

describe("quickChatWindowBounds", () => {
  it("centers the window a little under a fifth of the way down", () => {
    expect(quickChatWindowBounds(WORK_AREA)).toEqual({
      x: Math.round((1512 - QUICK_CHAT_WINDOW_SIZE.width) / 2),
      y: 25 + Math.round(920 * 0.18),
      width: QUICK_CHAT_WINDOW_SIZE.width,
      height: QUICK_CHAT_WINDOW_SIZE.height,
    });
  });

  it("stays on a secondary display and inside a short one", () => {
    const bounds = quickChatWindowBounds({ x: -1200, y: 100, width: 600, height: 500 });

    expect(bounds.x).toBe(-1200);
    expect(bounds.width).toBe(600);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(600);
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

  it("registers nothing and opens nothing where it is unavailable", () => {
    const { controller, registry, createWindow } = setup({ available: false });

    expect(controller.setShortcuts([DEFAULT_CHORD])).toEqual({ available: false, shortcuts: [] });
    controller.show();

    expect(registry.register).not.toHaveBeenCalled();
    expect(createWindow).not.toHaveBeenCalled();
  });

  it("releases its chords and closes the window when disposed", () => {
    const { controller, handlers, windows, press } = setup();
    controller.setShortcuts([DEFAULT_CHORD]);
    press("CmdOrCtrl+Shift+Space");

    controller.dispose();

    expect(handlers.size).toBe(0);
    expect(windows[0]?.destroy).toHaveBeenCalledOnce();
    controller.setShortcuts([chord("k", { metaKey: true, ctrlKey: true })]);
    expect(handlers.size).toBe(0);
  });
});

describe("QuickChatController window", () => {
  it("creates the window on first use, then shows, focuses and tells the page", () => {
    const { controller, windows, createWindow, press } = setup();
    controller.setShortcuts([DEFAULT_CHORD]);

    press("CmdOrCtrl+Shift+Space");

    expect(createWindow).toHaveBeenCalledOnce();
    const window = windows[0]!;
    expect(controller.owns(window)).toBe(true);
    expect(window.setBounds).toHaveBeenCalledWith(quickChatWindowBounds(WORK_AREA));
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
    expect(window.webContents.send).toHaveBeenCalledWith(SHOWN);
  });

  it("hides on the same shortcut and reuses the window next time", () => {
    const { controller, windows, createWindow, press } = setup();
    controller.setShortcuts([DEFAULT_CHORD]);

    press("CmdOrCtrl+Shift+Space");
    press("CmdOrCtrl+Shift+Space");
    expect(windows[0]!.hide).toHaveBeenCalledOnce();
    expect(windows[0]!.isVisible()).toBe(false);

    press("CmdOrCtrl+Shift+Space");
    expect(createWindow).toHaveBeenCalledOnce();
    expect(windows[0]!.show).toHaveBeenCalledTimes(2);
  });

  it("brings a visible but unfocused window back instead of hiding it", () => {
    const { controller, windows, press } = setup();
    controller.setShortcuts([DEFAULT_CHORD]);
    press("CmdOrCtrl+Shift+Space");
    windows[0]!.blur();

    press("CmdOrCtrl+Shift+Space");

    expect(windows[0]!.hide).not.toHaveBeenCalled();
    expect(windows[0]!.focus).toHaveBeenCalledTimes(2);
  });

  it("recreates a window that was destroyed", () => {
    const { controller, windows, createWindow } = setup();
    controller.show();
    windows[0]!.destroy();

    controller.show();

    expect(createWindow).toHaveBeenCalledTimes(2);
    expect(controller.owns(windows[0])).toBe(false);
    expect(controller.owns(windows[1])).toBe(true);
  });

  it("reports a window that cannot be created instead of throwing", () => {
    const onError = vi.fn();
    const { controller } = setup({
      createWindow: () => {
        throw new Error("no display");
      },
      onError,
    });

    expect(() => controller.show()).not.toThrow();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("no display"));
  });

  it("hide is a no-op before the window exists", () => {
    const { controller, createWindow } = setup();

    controller.hide();

    expect(createWindow).not.toHaveBeenCalled();
  });
});
