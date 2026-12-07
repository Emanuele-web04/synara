import { describe, expect, it } from "vitest";

import { bubbleInk } from "./bubbleInk";

describe("bubbleInk", () => {
  it("keeps white text on the accents it reads on, and turns dark on light ones", () => {
    expect(bubbleInk("#1a80fa")).toBe("#ffffff");
    expect(bubbleInk("#8b5cf6")).toBe("#ffffff");
    expect(bubbleInk("#d9a400")).toBe("#111111");
    expect(bubbleInk("#ff6b0d")).toBe("#111111");
  });

  it("falls back to white for a value that is not a hex color", () => {
    expect(bubbleInk("blue")).toBe("#ffffff");
  });
});
