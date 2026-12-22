import { describe, expect, it, vi } from "vitest";

import { DESKTOP_IPC_CHANNELS } from "./ipcChannels";
import { attachWindowSwipeForwarding, horizontalWindowSwipe } from "./windowSwipe";

function fakeWindow() {
  const listeners: ((event: unknown, direction: string) => void)[] = [];
  let destroyed = false;
  const window = {
    on: vi.fn((_event: "swipe", listener: (event: unknown, direction: string) => void) => {
      listeners.push(listener);
    }),
    isDestroyed: () => destroyed,
    webContents: { send: vi.fn() },
  };
  return {
    window,
    swipe: (direction: string) => {
      for (const listener of listeners) listener({}, direction);
    },
    destroy: () => {
      destroyed = true;
    },
  };
}

describe("attachWindowSwipeForwarding", () => {
  it("forwards left and right swipes to the renderer on macOS, not up or down", () => {
    const { window, swipe } = fakeWindow();
    attachWindowSwipeForwarding(window, "darwin");
    swipe("left");
    swipe("up");
    swipe("right");
    swipe("down");
    expect(window.webContents.send.mock.calls).toEqual([
      [DESKTOP_IPC_CHANNELS.windowSwipe, "left"],
      [DESKTOP_IPC_CHANNELS.windowSwipe, "right"],
    ]);
  });

  it("attaches nothing on Windows or Linux, and sends nothing to a destroyed window", () => {
    for (const platform of ["win32", "linux"] as const) {
      const { window } = fakeWindow();
      attachWindowSwipeForwarding(window, platform);
      expect(window.on).not.toHaveBeenCalled();
    }
    const { window, swipe, destroy } = fakeWindow();
    attachWindowSwipeForwarding(window, "darwin");
    destroy();
    swipe("left");
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it("reads only the horizontal directions", () => {
    expect(horizontalWindowSwipe("left")).toBe("left");
    expect(horizontalWindowSwipe("right")).toBe("right");
    expect(horizontalWindowSwipe("up")).toBeNull();
    expect(horizontalWindowSwipe(42)).toBeNull();
  });
});
