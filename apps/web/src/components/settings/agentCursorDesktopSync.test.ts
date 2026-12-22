import { afterEach, describe, expect, it, vi } from "vitest";

import { pushAgentCursorStyleToDesktop } from "./agentCursorDesktopSync";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pushAgentCursorStyleToDesktop", () => {
  it("forwards the resolved style to the desktop bridge", () => {
    const setCursorStyle = vi.fn(async () => undefined);
    vi.stubGlobal("window", { desktopBridge: { computer: { setCursorStyle } } });

    pushAgentCursorStyleToDesktop({ fill: "#aabbcc" });
    expect(setCursorStyle).toHaveBeenCalledWith({ fill: "#aabbcc" });

    pushAgentCursorStyleToDesktop(null);
    expect(setCursorStyle).toHaveBeenLastCalledWith(null);
  });

  it("is a no-op in a plain browser", () => {
    vi.stubGlobal("window", {});
    expect(() => pushAgentCursorStyleToDesktop({ fill: "#aabbcc" })).not.toThrow();

    vi.stubGlobal("window", { desktopBridge: {} });
    expect(() => pushAgentCursorStyleToDesktop({ fill: "#aabbcc" })).not.toThrow();
  });

  it("swallows a failed send instead of surfacing it", async () => {
    const setCursorStyle = vi.fn(async () => {
      throw new Error("host unavailable");
    });
    vi.stubGlobal("window", { desktopBridge: { computer: { setCursorStyle } } });

    expect(() => pushAgentCursorStyleToDesktop({ rim: "#112233" })).not.toThrow();
    await Promise.resolve();
    expect(setCursorStyle).toHaveBeenCalledTimes(1);
  });
});
