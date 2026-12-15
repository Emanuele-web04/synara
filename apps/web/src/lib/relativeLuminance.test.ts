import { describe, expect, it } from "vitest";

import { relativeLuminance } from "./relativeLuminance";

describe("relativeLuminance", () => {
  it("runs from 0 for black to 1 for white", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 10);
  });

  it("weighs green over red over blue", () => {
    expect(relativeLuminance("#00ff00")).toBeCloseTo(0.7152, 10);
    expect(relativeLuminance("#ff0000")).toBeCloseTo(0.2126, 10);
    expect(relativeLuminance("#0000ff")).toBeCloseTo(0.0722, 10);
  });

  it("reads a color without its #, in any case, with spaces around it", () => {
    expect(relativeLuminance(" FFFFFF ")).toBeCloseTo(1, 10);
  });

  it("is null for anything that is not six hex digits", () => {
    expect(relativeLuminance("#fff")).toBeNull();
    expect(relativeLuminance("red")).toBeNull();
    expect(relativeLuminance("")).toBeNull();
  });
});
