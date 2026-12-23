import { describe, expect, it } from "vitest";

import { isImeComposingKeyEvent } from "./keyboardEvents";

describe("isImeComposingKeyEvent", () => {
  it.each([
    ["a plain Enter", { isComposing: false, keyCode: 13 }, false],
    ["a key during composition", { isComposing: true, keyCode: 13 }, true],
    ["Safari's composition-ending Enter", { isComposing: false, keyCode: 229 }, true],
  ])("classifies %s", (_label, event, expected) => {
    expect(isImeComposingKeyEvent(event)).toBe(expected);
  });
});
