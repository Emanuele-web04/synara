import { Schema } from "effect";

import { boundedTrimmedNonEmptyString } from "./baseSchemas";

export const FEEDBACK_DETAILS_MAX_LENGTH = 5_000;

export const FeedbackCategory = Schema.Literals([
  "bug",
  "session",
  "ui",
  "performance",
  "idea",
  "other",
]);
export type FeedbackCategory = typeof FeedbackCategory.Type;

// Struct decoding drops diagnostic fields sent by older clients.
export const FeedbackSubmission = Schema.Struct({
  category: Schema.NullOr(FeedbackCategory),
  details: boundedTrimmedNonEmptyString(FEEDBACK_DETAILS_MAX_LENGTH),
});
export type FeedbackSubmission = typeof FeedbackSubmission.Type;
