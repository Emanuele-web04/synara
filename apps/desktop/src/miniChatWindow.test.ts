import { DESKTOP_MINI_CHAT_WINDOW_NAME } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  MINI_CHAT_WINDOW_SIZE,
  miniChatPositionOver,
  resolveMiniChatWindowOptions,
} from "./miniChatWindow";

const request = (overrides: Partial<Parameters<typeof resolveMiniChatWindowOptions>[0]> = {}) =>
  resolveMiniChatWindowOptions({
    url: "about:blank",
    frameName: DESKTOP_MINI_CHAT_WINDOW_NAME,
    platform: "darwin",
    available: true,
    alreadyOpen: false,
    ...overrides,
  });

describe("resolveMiniChatWindowOptions", () => {
  it("gives the mini chat a floating native window with traffic lights", () => {
    expect(request()).toMatchObject({
      ...MINI_CHAT_WINDOW_SIZE,
      titleBarStyle: "hiddenInset",
      alwaysOnTop: true,
      fullscreenable: false,
    });
  });

  it("refuses anything but the one blank window, where the mini chat is available", () => {
    expect(request({ url: "https://example.com" })).toBeNull();
    expect(request({ url: "about:blank#x" })).toBeNull();
    expect(request({ frameName: "" })).toBeNull();
    expect(request({ frameName: "_blank" })).toBeNull();
    expect(request({ platform: "win32" })).toBeNull();
    expect(request({ available: false })).toBeNull();
    expect(request({ alreadyOpen: true })).toBeNull();
  });

  it("opens where it is told to, and lets the system place it otherwise", () => {
    expect(request({ position: { x: 120, y: 80 } })).toMatchObject({ x: 120, y: 80 });
    expect(request()).not.toHaveProperty("x");
  });
});

describe("miniChatPositionOver", () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };

  it("keeps the top edge and centre of the window it takes over from", () => {
    expect(miniChatPositionOver({ x: 360, y: 180, width: 720, height: 460 }, workArea)).toEqual({
      x: 360 + (720 - MINI_CHAT_WINDOW_SIZE.width) / 2,
      y: 180,
    });
  });

  it("stays inside the display", () => {
    expect(miniChatPositionOver({ x: 1300, y: 700, width: 720, height: 460 }, workArea)).toEqual({
      x: 1440 - MINI_CHAT_WINDOW_SIZE.width,
      y: 25 + 875 - MINI_CHAT_WINDOW_SIZE.height,
    });
    expect(miniChatPositionOver({ x: -900, y: -50, width: 720, height: 460 }, workArea)).toEqual({
      x: 0,
      y: 25,
    });
  });
});
