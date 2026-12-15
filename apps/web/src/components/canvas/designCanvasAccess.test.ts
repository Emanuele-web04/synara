import { describe, expect, it } from "vitest";

import { designCanvasAccessFromConfig } from "./designCanvasAccess";

describe("designCanvasAccessFromConfig", () => {
  it("shows the canvas only when the host says it is granted", () => {
    expect(designCanvasAccessFromConfig({ designCanvas: { access: "granted" } })).toBe("granted");
    expect(designCanvasAccessFromConfig({ designCanvas: { access: "locked" } })).toBe("locked");
  });

  it("treats a host that sends no access (older than the Pro gate) as locked", () => {
    expect(designCanvasAccessFromConfig({})).toBe("locked");
  });

  it("waits while the host config has not loaded", () => {
    expect(designCanvasAccessFromConfig(undefined)).toBe("pending");
  });
});
