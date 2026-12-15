import { Schema } from "effect";

import {
  AccountProfileAvatarColor,
  AccountProfileSocialLinks,
  AccountProfileThemeAccent,
} from "./account";

import { boundedTrimmedNonEmptyString, EnvironmentId, NonNegativeInt } from "./baseSchemas";

// ── Account usage sync ───────────────────────────────────────────────
//
// The account-side mirror of the local profile stats: per-minute counters
// keyed by every dimension the local dashboard can attribute — provider,
// model, reasoning effort, and (separately) skill runs — with NO content.
// No prompts, no diffs, no titles, no trace of what was said ever travels;
// a bucket is a key and a handful of monotonically grown counters.
//
// Buckets carry ABSOLUTE values, not increments. A minute-bucket for one
// environment has exactly one writer (that environment's server), which
// recomputes the bucket locally and re-pushes it as it grows. The service
// upserts (`ON CONFLICT DO UPDATE`), so re-pushing a bucket — a retry after
// a network failure, or the same minute growing across two pushes — is
// idempotent where an increment API would double-count.

export const USAGE_DIMENSION_MAX_LENGTH = 200;

const UsageDimensionString = boundedTrimmedNonEmptyString(USAGE_DIMENSION_MAX_LENGTH);

/**
 * A UTC minute, ISO-8601 with seconds zeroed — `2026-08-11T21:34:00Z`.
 * Fixed-format so the service can index and range-scan it without parsing
 * anything looser, and so one minute has exactly one spelling.
 *
 * The pattern pins the shape; the filter pins the calendar. A shape-valid
 * impossible date (`2026-99-99T99:99:00Z`) would otherwise decode and hand
 * the service an Invalid Date, so the value must survive a Date round trip:
 * parse it, and require `toISOString()` to reproduce the same minute.
 */
export const UsageMinute = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?Z$/),
  Schema.makeFilter((value: string) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return false;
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

/**
 * One minute of skill/agent runs. Synced so the owner's account-side
 * dashboard matches the local one — but NEVER served publicly: which skills
 * someone runs reveals what they are working on, where the model mix only
 * reveals how much.
 */
export const UsageSkillBucket = Schema.Struct({
  minute: UsageMinute,
  name: UsageDimensionString,
  kind: Schema.Literals(["skill", "agent"]),
  runs: NonNegativeInt,
});
export type UsageSkillBucket = typeof UsageSkillBucket.Type;

export const USAGE_PUSH_MAX_BUCKETS = 500;

/**
 * The body of `POST /api/v1/usage`. Authenticated with the USER access token
 * — usage is attributed to the person, not the machine, and a machine whose
 * session expired must stop accruing to them — while `environmentId` names
 * which linked machine produced it, so multi-device usage stays separable.
 */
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

/**
 * One row of the public model split, aggregated across all of the profile's
 * environments. Reasoning is kept — the depth is the point — but environment
 * ids never appear in a public payload: which machines someone owns is not
 * public information.
 */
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
  /**
   * The owner's light/dark theme accents, or null when not published.
   * Optional for wire compat with pre-accent servers; absent means null.
   */
  themeAccent: Schema.optional(Schema.NullOr(AccountProfileThemeAccent)),
  accentColor: Schema.optional(Schema.NullOr(AccountProfileAvatarColor)),
  socialLinks: Schema.optional(Schema.NullOr(AccountProfileSocialLinks)),
  /**
   * The avatar image URL, or null when the owner chose a placeholder (or has
   * an sso avatar the service has not seen yet). Always resolvable without an
   * identity-provider call: sso avatars are served from a URL cached at the
   * owner's own /me reads, because the public route must stay provider-free.
   */
  avatarUrl: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  lifetimeTokens: NonNegativeInt,
  lifetimePrompts: NonNegativeInt,
  lifetimeTurns: NonNegativeInt,
  models: Schema.Array(PublicProfileModelUsage),
  heatmap: Schema.Array(PublicProfileHeatmapDay),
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

export const UsageSummaryDay = Schema.Struct({
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  tokens: NonNegativeInt,
  prompts: NonNegativeInt,
  turns: NonNegativeInt,
});
export type UsageSummaryDay = typeof UsageSummaryDay.Type;

/** Lifetime skill/agent runs, owner-only — never part of a public payload. */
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

/**
 * What `GET /api/v1/usage/summary` answers. Model rows reuse the public
 * shape — same depth, same aggregation — because the account view IS the
 * public view plus the owner-only extras (skills, environments, localized
 * hours).
 */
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
