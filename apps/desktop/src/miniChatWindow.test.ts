import { DESKTOP_MINI_CHAT_WINDOW_NAME } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  MINI_CHAT_COMPACT_SIZE,
  MINI_CHAT_WINDOW_SIZE,
  miniChatBoundsOver,
  resolveMiniChatWindowOptions,
  setMiniChatCompact,
  setMiniChatCompactHeight,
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
  it("gives the mini chat a floating see-through window without a frame", () => {
    expect(request()).toMatchObject({
      ...MINI_CHAT_WINDOW_SIZE,
      type: "panel",
      frame: false,
      transparent: true,
      resizable: true,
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

  it("opens in the frame it is given, and lets the system place it otherwise", () => {
    const openAt = { x: 120, y: 80, width: 672, height: 120 };
    expect(request({ openAt })).toMatchObject({ ...openAt, resizable: false });
    expect(request()).not.toHaveProperty("x");
  });
});

describe("miniChatBoundsOver", () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };

  it("keeps the top edge and centre of the frame it takes over from", () => {
    expect(miniChatBoundsOver({ x: 384, y: 196, width: 672, height: 120 }, workArea)).toEqual({
      x: 384 + (672 - MINI_CHAT_WINDOW_SIZE.width) / 2,
      y: 196,
      ...MINI_CHAT_WINDOW_SIZE,
    });
  });

  it("stays inside the display", () => {
    expect(miniChatBoundsOver({ x: 1300, y: 700, width: 720, height: 460 }, workArea)).toEqual({
      x: 1440 - MINI_CHAT_WINDOW_SIZE.width,
      y: 25 + 875 - MINI_CHAT_WINDOW_SIZE.height,
      ...MINI_CHAT_WINDOW_SIZE,
    });
    expect(
      miniChatBoundsOver({ x: -900, y: -50, width: 720, height: 460 }, workArea),
    ).toMatchObject({ x: 0, y: 25 });
  });
});

describe("setMiniChatCompact", () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };

  function fakeChild(bounds: { x: number; y: number; width: number; height: number }) {
    const calls: string[] = [];
    return {
      calls,
      getBounds: () => bounds,
      setBounds: vi.fn(() => {
        calls.push("bounds");
      }),
      setMinimumSize: vi.fn(() => {
        calls.push("min");
      }),
      setResizable: vi.fn(),
    };
  }

  it("grows from the composer to the full chat in place, once the chat has started", () => {
    const child = fakeChild({ x: 410, y: 190, ...MINI_CHAT_COMPACT_SIZE });

    setMiniChatCompact({ child, compact: false, workArea });

    expect(child.setBounds).toHaveBeenCalledWith(
      {
        x: 410 + (MINI_CHAT_COMPACT_SIZE.width - MINI_CHAT_WINDOW_SIZE.width) / 2,
        y: 190,
        ...MINI_CHAT_WINDOW_SIZE,
      },
      false,
    );
    expect(child.setResizable).toHaveBeenCalledWith(true);
    // The full minimum only fits once the window has grown.
    expect(child.calls).toEqual(["bounds", "min"]);
  });

  it("shrinks to the composer for a new chat, at the frame it is given", () => {
    const child = fakeChild({ x: 500, y: 100, ...MINI_CHAT_WINDOW_SIZE });
    const at = { x: 410, y: 190, ...MINI_CHAT_COMPACT_SIZE };

    setMiniChatCompact({ child, compact: true, workArea, at });

    expect(child.setBounds).toHaveBeenCalledWith(at, false);
    // The smaller minimum has to be there before the window can shrink to it.
    expect(child.calls).toEqual(["min", "bounds"]);
  });

  it("shrinks in place when no frame is given", () => {
    const child = fakeChild({ x: 500, y: 100, ...MINI_CHAT_WINDOW_SIZE });

    setMiniChatCompact({ child, compact: true, workArea });

    expect(child.setBounds).toHaveBeenCalledWith(
      {
        x: 500 + (MINI_CHAT_WINDOW_SIZE.width - MINI_CHAT_COMPACT_SIZE.width) / 2,
        y: 100,
        ...MINI_CHAT_COMPACT_SIZE,
      },
      false,
    );
  });
});

it("shrinks to where the line sits in the open window", () => {
  const child = {
    getBounds: () => ({ x: 500, y: 100, ...MINI_CHAT_WINDOW_SIZE }),
    setBounds: vi.fn(),
    setMinimumSize: vi.fn(),
    setResizable: vi.fn(),
  };
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };

  setMiniChatCompact({ child, compact: true, workArea, lineTop: 160 });

  expect(child.setBounds).toHaveBeenCalledWith(
    { x: 500, y: 260, ...MINI_CHAT_COMPACT_SIZE },
    false,
  );
});

describe("setMiniChatCompactHeight", () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };
  function compactChild(bounds: { x: number; y: number; width: number; height: number }) {
    return { getBounds: vi.fn(() => bounds), setBounds: vi.fn() };
  }

  it("fits the window to the composer from its top edge, without animating", () => {
    const child = compactChild({ x: 410, y: 190, width: 620, height: 214 });

    setMiniChatCompactHeight({ child, height: 256.4, workArea });

    expect(child.setBounds).toHaveBeenCalledWith(
      { x: 410, y: 190, width: 620, height: 256 },
      false,
    );
  });

  it("leaves a window that already fits alone", () => {
    const child = compactChild({ x: 410, y: 190, width: 620, height: 214 });

    setMiniChatCompactHeight({ child, height: 214, workArea });

    expect(child.setBounds).not.toHaveBeenCalled();
  });

  it("moves up when it would pass the bottom of the display, and stops at a floor", () => {
    const low = compactChild({ x: 410, y: 800, width: 620, height: 44 });
    setMiniChatCompactHeight({ child: low, height: 222, workArea });
    expect(low.setBounds).toHaveBeenCalledWith({ x: 410, y: 678, width: 620, height: 222 }, false);

    const tall = compactChild({ x: 410, y: 700, width: 620, height: 214 });
    setMiniChatCompactHeight({ child: tall, height: 900, workArea });
    expect(tall.setBounds).toHaveBeenCalledWith({ x: 410, y: 25, width: 620, height: 875 }, false);

    const tiny = compactChild({ x: 410, y: 190, width: 620, height: 214 });
    setMiniChatCompactHeight({ child: tiny, height: 10, workArea });
    expect(tiny.setBounds).toHaveBeenCalledWith({ x: 410, y: 190, width: 620, height: 44 }, false);
  });
});
