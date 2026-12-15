import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app } from "electron";
import { registerGlobalDictation } from "./globalDictation";
import { DESKTOP_IPC_CHANNELS } from "./ipcChannels";

const state = vi.hoisted(() => ({
  keys: new Map<string, () => void>(),
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => boolean>(),
  overlay: { show: vi.fn(), hide: vi.fn(), dispose: vi.fn() },
  focus: vi.fn(),
  visible: () => {},
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    BrowserWindow: { getFocusedWindow: state.focus },
    systemPreferences: {
      getMediaAccessStatus: () => "granted",
      isTrustedAccessibilityClient: () => true,
    },
    ipcMain: {
      handle: state.handlers.set.bind(state.handlers),
      removeHandler: state.handlers.delete.bind(state.handlers),
    },
    globalShortcut: {
      isRegistered: state.keys.has.bind(state.keys),
      register: (key: string, toggle: () => void) => {
        state.keys.set(key, toggle);
        return true;
      },
      unregister: state.keys.delete.bind(state.keys),
    },
  };
});
vi.mock("./voiceOverlay", () => ({
  createVoiceOverlay: (_: unknown, visible: () => void) => {
    state.visible = visible;
    return state.overlay;
  },
}));

const { setEnabled, report } = DESKTOP_IPC_CHANNELS.globalDictation;
let dispose: () => void;
beforeEach(() => {
  state.keys.clear();
  state.handlers.clear();
  vi.clearAllMocks();
  state.focus.mockReturnValue(null);
});
afterEach(() => {
  dispose();
  vi.restoreAllMocks();
});

function setup() {
  const sender = Object.assign(new EventEmitter(), {
    isCrashed: () => false,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    send: vi.fn(),
  });
  const addon = {
    setBackgroundBlurRadius: () => true,
    readScreenLocked: () => false,
    beginDictation: vi.fn(() => true),
    endDictation: vi.fn(() => true),
  };
  dispose = registerGlobalDictation({
    loadAddon: () => addon,
    isTrusted: (event) => Object.is(event.sender, sender),
  });
  const invoke = (channel: string, ...data: unknown[]) =>
    state.handlers.get(channel)!({ sender }, ...data);
  return { sender, addon, invoke };
}

it("routes a saved shortcut to the focused composer without an external panel or target", () => {
  const { sender, addon, invoke } = setup();
  expect(invoke(setEnabled, true, { key: "q", modKey: true })).toBe(false);
  expect(invoke(setEnabled, true, { key: "j", ctrlKey: true, shiftKey: true })).toBe(true);
  state.focus.mockReturnValue({ webContents: sender });
  state.keys.get("Control+Shift+J")!();
  expect(sender.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ action: "composer" }),
  );
  expect(state.overlay.show).not.toHaveBeenCalled();
  expect(addon.beginDictation).not.toHaveBeenCalled();
  expect(invoke(setEnabled, false)).toBe(true);
  expect(state.keys.size).toBe(0);
});

it("does not drop Command from a saved Mac shortcut", () => {
  const { invoke } = setup();
  expect(invoke(setEnabled, true, { key: "q", ctrlKey: true, metaKey: true, altKey: true })).toBe(
    true,
  );
  expect(state.keys.has("Control+Option+Command+Q")).toBe(true);
});

it("releases Escape after a native failure and rejects malformed initial previews", () => {
  const { sender, addon, invoke } = setup();
  invoke(setEnabled, true);
  const toggle = state.keys.get("Control+Option+D")!;
  addon.beginDictation.mockImplementationOnce(() => {
    throw new Error("unavailable");
  });
  toggle();
  expect(state.keys.has("Escape")).toBe(false);
  sender.send.mockClear();
  toggle();
  state.visible();
  const { id } = sender.send.mock.calls[0]![1];
  expect(invoke(report, { id, phase: "recording", preview: "a".repeat(513) })).toBe(false);
  toggle();
  expect(sender.send).toHaveBeenLastCalledWith(expect.anything(), { id, action: "cancel" });
  expect(state.keys.has("Escape")).toBe(false);
});

it("waits for the external indicator, rejects stale previews and never inserts a partial", () => {
  const { sender, addon, invoke } = setup();
  invoke(setEnabled, true);
  const toggle = state.keys.get("Control+Option+D")!;
  toggle();
  expect(sender.send).not.toHaveBeenCalled();
  state.visible();
  const { id } = sender.send.mock.calls[0]![1];
  expect(invoke(report, { id: "old", phase: "recording", preview: "ignored" })).toBe(false);
  expect(invoke(report, { id, phase: "recording", preview: "words" })).toBe(true);
  expect(state.overlay.show).toHaveBeenLastCalledWith("recording", 0, "words", undefined);
  expect(invoke(report, { id, phase: "done", text: "early" })).toBe(false);
  expect(addon.endDictation).not.toHaveBeenCalled();
  toggle();
  expect(invoke(report, { id, phase: "recording", preview: "too late" })).toBe(false);
  expect(invoke(report, { id, phase: "done", text: "final" })).toBe(true);
  expect(addon.endDictation).toHaveBeenCalledWith("final");
  expect(state.keys.has("Escape")).toBe(false);
});

it("keeps copy fallback after a return to Synara even if focus leaves again before decoding finishes", () => {
  const { sender, addon, invoke } = setup();
  invoke(setEnabled, true);
  state.keys.get("Control+Option+D")!();
  state.visible();
  const { id } = sender.send.mock.calls[0]![1];
  invoke(report, { id, phase: "recording" });
  state.focus.mockReturnValue({ webContents: sender });
  app.emit("browser-window-focus");
  expect(sender.send).toHaveBeenLastCalledWith(expect.anything(), { id, action: "stop" });
  state.focus.mockReturnValue(null);
  expect(invoke(report, { id, phase: "done", text: "do not paste" })).toBe(false);
  expect(addon.endDictation).toHaveBeenCalledWith(undefined);
  expect(state.keys.has("Escape")).toBe(false);
});
