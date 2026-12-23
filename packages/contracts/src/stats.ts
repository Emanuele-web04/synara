import { Schema } from "effect";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas";
import { ProviderKind } from "./orchestration";
import { ProviderInstanceId } from "./providerInstance";

export const StatsGetProfileStatsInput = Schema.Struct({
  utcOffsetMinutes: Schema.Int,
});
export type StatsGetProfileStatsInput = typeof StatsGetProfileStatsInput.Type;

export const StatsGetProfileTokenStatsInput = StatsGetProfileStatsInput;
export type StatsGetProfileTokenStatsInput = typeof StatsGetProfileTokenStatsInput.Type;

export const ProfileHeatmapCell = Schema.Struct({
  day: TrimmedNonEmptyString,
  count: NonNegativeInt,
  weekday: Schema.Int,
  intensity: NonNegativeInt,
});
export type ProfileHeatmapCell = typeof ProfileHeatmapCell.Type;

export const ProfileProviderUsage = Schema.Struct({
  provider: Schema.Union([ProviderKind, Schema.Literal("unknown")]),
  instanceId: Schema.Union([ProviderInstanceId, Schema.Literal("unknown")]),
  model: TrimmedNonEmptyString,
  turnCount: NonNegativeInt,
  percent: Schema.Number,
});
export type ProfileProviderUsage = typeof ProfileProviderUsage.Type;

export const ProfileTokenModelUsage = Schema.Struct({
  provider: Schema.Union([ProviderKind, Schema.Literal("unknown")]),
  instanceId: Schema.Union([ProviderInstanceId, Schema.Literal("unknown")]),
  model: TrimmedNonEmptyString,
  tokens: NonNegativeInt,
  percent: Schema.Number,
});
export type ProfileTokenModelUsage = typeof ProfileTokenModelUsage.Type;

export const ProfileSkillUsage = Schema.Struct({
  name: TrimmedNonEmptyString,
  displayName: TrimmedNonEmptyString,
  kind: Schema.Literals(["skill", "agent"]),
  runCount: NonNegativeInt,
});
export type ProfileSkillUsage = typeof ProfileSkillUsage.Type;

export const ProfileMostWorkedProject = Schema.Struct({
  projectId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  promptCount: NonNegativeInt,
  threadCount: NonNegativeInt,
  activeDays: NonNegativeInt,
  lastWorkedAt: IsoDateTime,
});
export type ProfileMostWorkedProject = typeof ProfileMostWorkedProject.Type;

export const ProfileQuota = Schema.Struct({
  status: Schema.Literals(["available", "unavailable"]),
  provider: Schema.NullOr(ProviderKind),
  window: Schema.NullOr(Schema.String),
  usedPercent: Schema.NullOr(Schema.Number),
  resetsAt: Schema.NullOr(IsoDateTime),
  planName: Schema.NullOr(Schema.String),
});
export type ProfileQuota = typeof ProfileQuota.Type;

export const ProfileActivity = Schema.Struct({
  currentStreakDays: NonNegativeInt,
  longestStreakDays: NonNegativeInt,
  totalPromptsSent: NonNegativeInt,
  totalThreads: NonNegativeInt,
  promptsToday: NonNegativeInt,
  heatmapMetric: Schema.Literal("prompts"),
  heatmap: Schema.Array(ProfileHeatmapCell),
});
export type ProfileActivity = typeof ProfileActivity.Type;

export const ProfileActiveHours = Schema.Struct({
  startHour: Schema.NullOr(Schema.Int),
  endHour: Schema.NullOr(Schema.Int),
  turnCount: NonNegativeInt,
  label: Schema.NullOr(Schema.String),
});
export type ProfileActiveHours = typeof ProfileActiveHours.Type;

export const ProfileInsights = Schema.Struct({
  topProvider: Schema.NullOr(ProviderKind),
  topProviderPercent: Schema.NullOr(Schema.Number),
  topReasoning: Schema.NullOr(Schema.String),
  topReasoningPercent: Schema.NullOr(Schema.Number),
  skillsExplored: NonNegativeInt,
  totalSkillsUsed: NonNegativeInt,
});
export type ProfileInsights = typeof ProfileInsights.Type;

export const ProfileIdentity = Schema.Struct({
  homeDirBasename: Schema.String,
  initials: Schema.String,
  defaultHandle: Schema.String,
});
export type ProfileIdentity = typeof ProfileIdentity.Type;

export const ProfileTimezone = Schema.Struct({
  utcOffsetMinutes: Schema.Int,
  today: TrimmedNonEmptyString,
});
export type ProfileTimezone = typeof ProfileTimezone.Type;

export const ProfileStats = Schema.Struct({
  generatedAt: IsoDateTime,
  timezone: ProfileTimezone,
  identity: ProfileIdentity,
  activity: ProfileActivity,
  activeHours: ProfileActiveHours,
  insights: ProfileInsights,
  providerModels: Schema.Array(ProfileProviderUsage),
  skills: Schema.Array(ProfileSkillUsage),
  mostUsedSkill: Schema.NullOr(ProfileSkillUsage),
  mostWorkedProject: Schema.NullOr(ProfileMostWorkedProject),
  quota: ProfileQuota,
});
export type ProfileStats = typeof ProfileStats.Type;

export const StatsGetProfileStatsResult = ProfileStats;
export type StatsGetProfileStatsResult = typeof StatsGetProfileStatsResult.Type;

export const ProfileTokenStats = Schema.Struct({
  available: Schema.Boolean,
  lifetimeTotalTokens: Schema.NullOr(NonNegativeInt),
  peakDayTokens: Schema.NullOr(NonNegativeInt),
  peakDay: Schema.NullOr(TrimmedNonEmptyString),
  providers: Schema.Array(ProviderKind),
  unavailableProviders: Schema.Array(ProviderKind),
  topProvider: Schema.NullOr(ProviderKind),
  topProviderPercent: Schema.NullOr(Schema.Number),
  models: Schema.Array(ProfileTokenModelUsage),
  heatmapMetric: Schema.Literal("tokens"),
  heatmap: Schema.Array(ProfileHeatmapCell),
});
export type ProfileTokenStats = typeof ProfileTokenStats.Type;

export const StatsGetProfileTokenStatsResult = ProfileTokenStats;
export type StatsGetProfileTokenStatsResult = typeof StatsGetProfileTokenStatsResult.Type;

export const STATS_RECAP_MAX_SLOT_BOUNDARIES = 24;
export const STATS_RECAP_MAX_WINDOW_MS = 48 * 60 * 60 * 1000;

export const StatsGetRecapInput = Schema.Struct({
  from: IsoDateTime,
  to: IsoDateTime,
  slotBoundaries: Schema.Array(IsoDateTime).check(
    Schema.isMaxLength(STATS_RECAP_MAX_SLOT_BOUNDARIES),
  ),
});
export type StatsGetRecapInput = typeof StatsGetRecapInput.Type;

export const StatsRecapTokens = Schema.Struct({
  user: NonNegativeInt,
  automation: NonNegativeInt,
  agent: NonNegativeInt,
});
export type StatsRecapTokens = typeof StatsRecapTokens.Type;

export const StatsRecapSlot = Schema.Struct({
  from: IsoDateTime,
  to: IsoDateTime,
  prompts: NonNegativeInt,
  chats: NonNegativeInt,
  turns: NonNegativeInt,
  failedTurns: NonNegativeInt,
  agentWorkMs: NonNegativeInt,
  tokens: StatsRecapTokens,
  cacheReadTokens: Schema.optional(NonNegativeInt),
});
export type StatsRecapSlot = typeof StatsRecapSlot.Type;

export const StatsRecapProject = Schema.Struct({
  projectId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  prompts: NonNegativeInt,
  chats: NonNegativeInt,
  tokens: NonNegativeInt,
});
export type StatsRecapProject = typeof StatsRecapProject.Type;

export const StatsRecapModel = Schema.Struct({
  provider: Schema.Union([ProviderKind, Schema.Literal("unknown")]),
  model: TrimmedNonEmptyString,
  turns: NonNegativeInt,
  tokens: NonNegativeInt,
});
export type StatsRecapModel = typeof StatsRecapModel.Type;

export const StatsGetRecapResult = Schema.Struct({
  generatedAt: IsoDateTime,
  totals: StatsRecapSlot,
  slots: Schema.Array(StatsRecapSlot),
  projects: Schema.Array(StatsRecapProject),
  models: Schema.Array(StatsRecapModel),
  unavailableProviders: Schema.Array(ProviderKind),
});
export type StatsGetRecapResult = typeof StatsGetRecapResult.Type;

// Every time zone offset is a multiple of 15 minutes, so quarter-hour rows bucket into local days; the extra week allows whole local days.
export const STATS_USAGE_ANALYTICS_MAX_WINDOW_MS = 373 * 24 * 60 * 60 * 1000;

export const StatsUsageAnalyticsScope = Schema.Literals(["synara", "mac"]);
export type StatsUsageAnalyticsScope = typeof StatsUsageAnalyticsScope.Type;

export const StatsGetUsageAnalyticsInput = Schema.Struct({
  from: IsoDateTime,
  to: IsoDateTime,
  scope: Schema.optional(StatsUsageAnalyticsScope),
});
export type StatsGetUsageAnalyticsInput = typeof StatsGetUsageAnalyticsInput.Type;

const StatsUsageAnalyticsProvider = Schema.Union([ProviderKind, Schema.Literal("unknown")]);

export const StatsUsageAnalyticsOrigin = Schema.Literals(["user", "automation", "agent"]);
export type StatsUsageAnalyticsOrigin = typeof StatsUsageAnalyticsOrigin.Type;

export const StatsUsageAnalyticsTokenRow = Schema.Struct({
  hour: IsoDateTime,
  provider: StatsUsageAnalyticsProvider,
  model: TrimmedNonEmptyString,
  projectId: Schema.NullOr(TrimmedNonEmptyString),
  origin: Schema.NullOr(StatsUsageAnalyticsOrigin),
  tokens: NonNegativeInt,
  cacheReadTokens: NonNegativeInt,
  unpricedTokens: NonNegativeInt,
  unsplitTokens: NonNegativeInt,
});
export type StatsUsageAnalyticsTokenRow = typeof StatsUsageAnalyticsTokenRow.Type;

export const StatsUsageAnalyticsTurnRow = Schema.Struct({
  hour: IsoDateTime,
  provider: StatsUsageAnalyticsProvider,
  model: TrimmedNonEmptyString,
  projectId: Schema.NullOr(TrimmedNonEmptyString),
  turns: NonNegativeInt,
  failedTurns: NonNegativeInt,
});
export type StatsUsageAnalyticsTurnRow = typeof StatsUsageAnalyticsTurnRow.Type;

export const StatsUsageAnalyticsCostSource = Schema.Literals(["reported", "estimated"]);
export type StatsUsageAnalyticsCostSource = typeof StatsUsageAnalyticsCostSource.Type;

export const StatsUsageAnalyticsCostRow = Schema.Struct({
  hour: IsoDateTime,
  provider: StatsUsageAnalyticsProvider,
  model: TrimmedNonEmptyString,
  projectId: Schema.NullOr(TrimmedNonEmptyString),
  source: StatsUsageAnalyticsCostSource,
  costUsd: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  turns: NonNegativeInt,
});
export type StatsUsageAnalyticsCostRow = typeof StatsUsageAnalyticsCostRow.Type;

export const StatsUsageAnalyticsProject = Schema.Struct({
  projectId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
});
export type StatsUsageAnalyticsProject = typeof StatsUsageAnalyticsProject.Type;

export const StatsUsageAnalyticsPricingStatus = Schema.Literals(["fresh", "cached", "unavailable"]);
export type StatsUsageAnalyticsPricingStatus = typeof StatsUsageAnalyticsPricingStatus.Type;

export const StatsUsageAnalyticsPricing = Schema.Struct({
  status: StatsUsageAnalyticsPricingStatus,
  fetchedAt: Schema.NullOr(IsoDateTime),
});
export type StatsUsageAnalyticsPricing = typeof StatsUsageAnalyticsPricing.Type;

export const StatsGetUsageAnalyticsResult = Schema.Struct({
  generatedAt: IsoDateTime,
  from: IsoDateTime,
  to: IsoDateTime,
  tokens: Schema.Array(StatsUsageAnalyticsTokenRow),
  turns: Schema.Array(StatsUsageAnalyticsTurnRow),
  costs: Schema.Array(StatsUsageAnalyticsCostRow),
  pricing: StatsUsageAnalyticsPricing,
  scope: StatsUsageAnalyticsScope,
  sessionFileProviders: Schema.Array(ProviderKind),
  projects: Schema.Array(StatsUsageAnalyticsProject),
  unavailableProviders: Schema.Array(ProviderKind),
});
export type StatsGetUsageAnalyticsResult = typeof StatsGetUsageAnalyticsResult.Type;
