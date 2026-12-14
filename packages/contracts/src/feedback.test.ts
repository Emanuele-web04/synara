import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { FEEDBACK_DETAILS_MAX_LENGTH, FeedbackSubmission } from "./feedback";

const decodeFeedback = Schema.decodeUnknownSync(FeedbackSubmission);

describe("FeedbackSubmission", () => {
  it("keeps only the reporter-selected category and entered text from a legacy payload", () => {
    expect(
      decodeFeedback({
        category: "bug",
        details: "  Synthetic report.  ",
        diagnostics: { provider: "synthetic provider" },
        summary: "synthetic summary",
      }),
    ).toEqual({ category: "bug", details: "Synthetic report." });
  });

  it.each([
    { category: "constructor", details: "Synthetic report." },
    { category: null, details: "   " },
    { category: null, details: "a".repeat(FEEDBACK_DETAILS_MAX_LENGTH + 1) },
  ])("rejects invalid submitted data", (submission) => {
    expect(() => decodeFeedback(submission)).toThrow();
  });
});
