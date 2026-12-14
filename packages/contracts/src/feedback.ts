import { Schema } from "effect";

import { DesktopDiagnosticIssue } from "./ipc";
import { WS_METHODS } from "./ws";
import { ORCHESTRATION_WS_METHODS } from "./orchestration";
import { NonNegativeInt, boundedTrimmedNonEmptyString } from "./baseSchemas";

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

export const FEEDBACK_LOG_LIMIT = 40;
export const FeedbackLogEntry = Schema.Struct({
  second: NonNegativeInt,
  // Only the fixed error class and first numeric location from sanitizeDiagnosticError.
  location: Schema.optional(
    Schema.String.check(
      Schema.isPattern(
        /^(?:Error|TypeError|RangeError|ReferenceError|SyntaxError|URIError|EvalError|AggregateError)(?: at renderer:\d{1,8}:\d{1,8})?$/,
      ),
    ),
  ),
  code: Schema.Union([
    DesktopDiagnosticIssue.fields.code,
    Schema.Literals([
      "renderer.error",
      "renderer.rejection",
      ...Object.values(WS_METHODS),
      ...Object.values(ORCHESTRATION_WS_METHODS),
    ]),
  ]),
  reason: DesktopDiagnosticIssue.fields.reason,
});
export type FeedbackLogEntry = typeof FeedbackLogEntry.Type;

// Struct decoding drops diagnostic fields sent by older clients.
export const FeedbackSubmission = Schema.Struct({
  submissionId: Schema.optional(Schema.String.check(Schema.isUUID(4))),
  logs: Schema.optional(
    Schema.Array(FeedbackLogEntry).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(FEEDBACK_LOG_LIMIT),
    ),
  ),
  category: Schema.NullOr(FeedbackCategory),
  details: boundedTrimmedNonEmptyString(FEEDBACK_DETAILS_MAX_LENGTH),
});
export type FeedbackSubmission = typeof FeedbackSubmission.Type;
