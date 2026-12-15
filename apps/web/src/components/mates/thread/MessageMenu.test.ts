import { describe, expect, it } from "vitest";

import { selectedTextIn, type SelectionLike } from "./MessageMenu";

const row = { id: "row" } as unknown as Node;
const otherRow = { id: "other" } as unknown as Node;

/** A selection whose one range covers `covers`. */
function selection(text: string, covers: readonly Node[]): SelectionLike {
  return {
    isCollapsed: text.length === 0,
    rangeCount: 1,
    getRangeAt: () => ({ intersectsNode: (node: Node) => covers.includes(node) }),
    toString: () => text,
  };
}

describe("selectedTextIn", () => {
  it("copies the text selected in the message", () => {
    expect(selectedTextIn(row, selection("the second sentence", [row]))).toBe(
      "the second sentence",
    );
  });

  it("keeps a selection that runs on into the next message", () => {
    expect(selectedTextIn(row, selection("end of one\nstart of two", [row, otherRow]))).toBe(
      "end of one\nstart of two",
    );
  });

  it("ignores a selection in another message", () => {
    expect(selectedTextIn(row, selection("elsewhere", [otherRow]))).toBeNull();
  });

  it("is null with no selection, a caret or only whitespace", () => {
    expect(selectedTextIn(row, null)).toBeNull();
    expect(selectedTextIn(row, selection("", [row]))).toBeNull();
    expect(selectedTextIn(row, selection(" \n ", [row]))).toBeNull();
  });
});
