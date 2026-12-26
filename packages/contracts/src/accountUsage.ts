import { Schema } from "effect";

import {
  AccountProfileAvatarColor,
  AccountProfileSocialLinks,
  AccountProfileThemeAccent,
} from "./account";

import { boundedTrimmedNonEmptyString, EnvironmentId, NonNegativeInt } from "./baseSchemas";

export const USAGE_DIMENSION_MAX_LENGTH = 200;

const UsageDimensionString = boundedTrimmedNonEmptyString(USAGE_DIMENSION_MAX_LENGTH);

/**
 * The pattern pins the shape, the filter the calendar: an impossible date would decode into an Invalid Date,
 * so require a toISOString round trip.
 */
export const UsageMinute = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?Z$/),
  Schema.makeFilter((value: string) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return false;
    // toISOString always spells milliseconds; normalize the bare-Z form.
    const canonical = value.endsWith(".000Z") ? value : value.replace(/Z$/, ".000Z");
    return date.toISOString() === canonical;
  }),
);
export type UsageMinute = typeof UsageMinute.Type;

export const UsageModelBucket = Schema.Struct({
  minute: UsageMinute,
  provider: UsageDimensionString,
  model: UsageDimensionString,
  reasoning: Schema.NullOr(UsageDimensionString),
  tokens: NonNegativeInt,
  turns: NonNegativeInt,
  prompts: NonNegativeInt,
});
export type UsageModelBucket = typeof UsageModelBucket.Type;

/** Never served publicly: which skills someone runs reveals what they are working on. */
export const UsageSkillBucket = Schema.Struct({
  minute: UsageMinute,
  name: UsageDimensionString,
  kind: Schema.Literals(["skill", "agent"]),
  runs: NonNegativeInt,
});
export type UsageSkillBucket = typeof UsageSkillBucket.Type;

export const USAGE_PUSH_MAX_BUCKETS = 500;

/** Authenticated with the user token so usage is attributed to the person and an expired machine session stops accruing. */
export const PushUsageRequest = Schema.Struct({
  environmentId: EnvironmentId,
  models: Schema.Array(UsageModelBucket).check(Schema.isMaxLength(USAGE_PUSH_MAX_BUCKETS)),
  skills: Schema.Array(UsageSkillBucket).check(Schema.isMaxLength(USAGE_PUSH_MAX_BUCKETS)),
});
export type PushUsageRequest = typeof PushUsageRequest.Type;

export const PushUsageResponse = Schema.Struct({
  written: NonNegativeInt,
});
export type PushUsageResponse = typeof PushUsageResponse.Type;

export const UsageSummaryHour = Schema.Struct({
  hour: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(23)),
  prompts: NonNegativeInt,
});
export type UsageSummaryHour = typeof UsageSummaryHour.Type;

/** Environment ids never appear in a public payload: which machines someone owns is not public. */
export const PublicProfileModelUsage = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  reasoning: Schema.NullOr(Schema.String),
  tokens: NonNegativeInt,
  turns: NonNegativeInt,
  prompts: NonNegativeInt,
});
export type PublicProfileModelUsage = typeof PublicProfileModelUsage.Type;

export const PublicProfileHeatmapDay = Schema.Struct({
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  tokens: NonNegativeInt,
  prompts: NonNegativeInt,
});
export type PublicProfileHeatmapDay = typeof PublicProfileHeatmapDay.Type;

export const PublicProfile = Schema.Struct({
  handle: Schema.String,
  displayName: Schema.String,
  avatarColor: Schema.String,
  themeAccent: Schema.optional(Schema.NullOr(AccountProfileThemeAccent)),
  accentColor: Schema.optional(Schema.NullOr(AccountProfileAvatarColor)),
  socialLinks: Schema.optional(Schema.NullOr(AccountProfileSocialLinks)),
  /** Sso avatars are served from a URL cached at the owner's /me reads, because the public route must stay provider-free. */
  avatarUrl: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  lifetimeTokens: NonNegativeInt,
  lifetimePrompts: NonNegativeInt,
  lifetimeTurns: NonNegativeInt,
  models: Schema.Array(PublicProfileModelUsage),
  /** Most recent days first is NOT guaranteed; consumers sort by day. */
  heatmap: Schema.Array(PublicProfileHeatmapDay),
  /** Anchors the heatmap on the owner's offset; the viewer's or server's clock would skew the grid by a day near midnight. */
  localToday: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  peakDay: Schema.NullOr(
    Schema.Struct({
      day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
      tokens: NonNegativeInt,
    }),
  ),
  hours: Schema.Array(UsageSummaryHour),
  currentStreakDays: NonNegativeInt,
  longestStreakDays: NonNegativeInt,
});
export type PublicProfile = typeof PublicProfile.Type;

/** Handles only: the directory must not reveal more than the published pages do. */
export const PublicProfileDirectory = Schema.Struct({
  handles: Schema.Array(Schema.String),
});
export type PublicProfileDirectory = typeof PublicProfileDirectory.Type;

export const UsageSummaryDay = Schema.Struct({
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  tokens: NonNegativeInt,
  prompts: NonNegativeInt,
  turns: NonNegativeInt,
});
export type UsageSummaryDay = typeof UsageSummaryDay.Type;

export const UsageSummarySkill = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["skill", "agent"]),
  runs: NonNegativeInt,
});
export type UsageSummarySkill = typeof UsageSummarySkill.Type;

export const UsageSummaryEnvironment = Schema.Struct({
  environmentId: Schema.String,
  tokens: NonNegativeInt,
  prompts: NonNegativeInt,
});
export type UsageSummaryEnvironment = typeof UsageSummaryEnvironment.Type;

export const UsageSummary = Schema.Struct({
  lifetimeTokens: NonNegativeInt,
  lifetimePrompts: NonNegativeInt,
  lifetimeTurns: NonNegativeInt,
  models: Schema.Array(PublicProfileModelUsage),
  days: Schema.Array(UsageSummaryDay),
  hours: Schema.Array(UsageSummaryHour),
  skills: Schema.Array(UsageSummarySkill),
  environments: Schema.Array(UsageSummaryEnvironment),
});
export type UsageSummary = typeof UsageSummary.Type;

export const AccountUsageSummaryInput = Schema.Struct({
  utcOffsetMinutes: Schema.Int,
});
export type AccountUsageSummaryInput = typeof AccountUsageSummaryInput.Type;
