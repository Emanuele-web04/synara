import { describe, expect, it } from "vitest";

import { isMultiLineUserMessageHeight, userMessageLikelySingleLine } from "./userMessageCollapse";

describe("userMessageLikelySingleLine", () => {
  it("treats short messages without a newline as one line", () => {
    expect(userMessageLikelySingleLine("che altre pr sono state fatte?")).toBe(true);
  });

  it("treats messages with a newline as wrapped", () => {
    expect(userMessageLikelySingleLine("first\nsecond")).toBe(false);
  });

  it("treats long messages as wrapped", () => {
    expect(userMessageLikelySingleLine("x".repeat(61))).toBe(false);
  });
});

describe("isMultiLineUserMessageHeight", () => {
  const lineHeightPx = 21.125;

  it("keeps a one-line body single-line", () => {
    expect(isMultiLineUserMessageHeight(lineHeightPx, lineHeightPx)).toBe(false);
  });

  it("flags a two-line body as multi-line", () => {
    expect(isMultiLineUserMessageHeight(lineHeightPx * 2, lineHeightPx)).toBe(true);
  });
});
