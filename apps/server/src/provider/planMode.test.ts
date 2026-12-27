import { describe, expect, it } from "vitest";

import { extractProposedPlanMarkdown } from "./planMode.ts";

describe("extractProposedPlanMarkdown", () => {
  it("preserves the first block and trims only its boundaries", () => {
    expect(
      extractProposedPlanMarkdown(
        "before </proposed_plan><Proposed_Plan>\n  # Plan\n  - step\t</PROPOSED_PLAN>after<proposed_plan>second</proposed_plan>",
      ),
    ).toBe("# Plan\n  - step");
  });

  it("does not fall through to a later plan when the first block is blank", () => {
    expect(
      extractProposedPlanMarkdown(
        "<proposed_plan> \n</proposed_plan><proposed_plan>later</proposed_plan>",
      ),
    ).toBeUndefined();
  });

  it("ignores an interrupted plan with a long whitespace tail", () => {
    expect(extractProposedPlanMarkdown("<proposed_plan>" + " ".repeat(512 * 1024))).toBeUndefined();
  });
});
