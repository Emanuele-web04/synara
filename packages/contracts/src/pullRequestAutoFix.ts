import { Schema } from "effect";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas";

export const PULL_REQUEST_AUTO_FIX_MAX_ATTEMPTS = 3;

export const PullRequestAutoFixStatus = Schema.Literals(["watching", "fixing", "paused"]);
export type PullRequestAutoFixStatus = typeof PullRequestAutoFixStatus.Type;

export const PullRequestAutoFixPauseReason = Schema.Literals([
  "attempt-limit",
  "no-push",
  "dispatch-interrupted",
]);
export type PullRequestAutoFixPauseReason = typeof PullRequestAutoFixPauseReason.Type;

export const PullRequestAutoFixState = Schema.Struct({
  threadId: ThreadId,
  pullRequestUrl: TrimmedNonEmptyString,
  requestedPullRequestUrl: Schema.optional(TrimmedNonEmptyString),
  status: PullRequestAutoFixStatus,
  pauseReason: Schema.NullOr(PullRequestAutoFixPauseReason),
  attempts: NonNegativeInt,
  lastHandledHeadSha: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
});
export type PullRequestAutoFixState = typeof PullRequestAutoFixState.Type;

export const PullRequestAutoFixGetInput = Schema.Struct({
  threadId: ThreadId,
});
export type PullRequestAutoFixGetInput = typeof PullRequestAutoFixGetInput.Type;

export const PullRequestAutoFixListResult = Schema.Struct({
  states: Schema.Array(PullRequestAutoFixState),
});
export type PullRequestAutoFixListResult = typeof PullRequestAutoFixListResult.Type;

export const PullRequestAutoFixSetInput = Schema.Struct({
  threadId: ThreadId,
  pullRequestUrl: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type PullRequestAutoFixSetInput = typeof PullRequestAutoFixSetInput.Type;

export const PullRequestAutoFixResult = Schema.Struct({
  state: Schema.NullOr(PullRequestAutoFixState),
});
export type PullRequestAutoFixResult = typeof PullRequestAutoFixResult.Type;
