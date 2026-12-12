// FILE: rateLimits.ts
// Purpose: Centralizes rate-limit parsing, normalization, formatting, and row derivation
// for provider runtime events so UI components can stay presentation-only.

import { t } from "~/i18n";
import type { OrchestrationThread } from "@synara/contracts";
import { providerUsageLearnMoreHref } from "@synara/shared/providerUsage";

export interface RateLimitWindow {
  window: string;
  usedPercent?: number | undefined;
  utilization?: number | undefined;
  resetsAt?: string | undefined;
  windowDurationMins?: number | undefined;
}

export interface ProviderRateLimit {
  provider: string;
  instanceId?: string;
  updatedAt: string;
  limits?: ReadonlyArray<RateLimitWindow>;
  usedPercent?: number;
  utilization?: number;
  resetsAt?: string;
  windowDurationMins?: number;
  status?: string;
}

export interface VisibleRateLimitRow {
  id: string;
  label: string;
  remainingPercent: number;
  resetsAt?: string;
  windowDurationMins?: number;
}

/** Activity kinds that carry account rate-limit payloads. Shared with the store selector
 *  that narrows usage subscribers to these activities, so the two stay in sync. */
export const ACCOUNT_RATE_LIMIT_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  "account.rate-limits.updated",
  "account.rate-limited",
]);

const WINDOW_ORDER = new Map([
  ["5h", 0],
  ["Daily", 1],
  ["Weekly", 2],
  ["Monthly", 3],
  ["Fable", 4],
  ["Sonnet", 5],
  ["Opus", 6],
  ["Usage credits", 7],
  ["Current", 8],
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function clampPercent(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(100, Math.max(0, value));
}

function toUsedPercent(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return clampPercent(value <= 1 ? value * 100 : value);
}

function resolveUsedPercent(values: {
  usedPercent?: unknown;
  utilization?: unknown;
}): number | undefined {
  if (typeof values.usedPercent === "number") return clampPercent(values.usedPercent);
  if (typeof values.utilization === "number") return toUsedPercent(values.utilization);
  return undefined;
}

function isUpcomingReset(resetsAt: string | undefined, nowMs: number): boolean {
  if (!resetsAt) return true;
  const resetMs = Date.parse(resetsAt);
  return Number.isNaN(resetMs) || resetMs > nowMs;
}

function toResetString(value: unknown): string | undefined {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return value;
  return undefined;
}

function toIsoReset(value: unknown): string | undefined {
  if (typeof value === "number") {
    const date = new Date(value * 1000);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  }
  return toResetString(value);
}

function windowLabelFromDuration(windowDurationMins: number | undefined): string | undefined {
  if (windowDurationMins === 300) return "5h";
  if (windowDurationMins === 1_440) return "Daily";
  if (windowDurationMins === 10_080) return "Weekly";
  if (windowDurationMins === 43_200) return "Monthly";
  return undefined;
}

export function normalizeRateLimitLabel(
  label: string | undefined,
  windowDurationMins?: number,
): string {
  if (!label?.trim()) return windowLabelFromDuration(windowDurationMins) ?? "Current";

  const normalized = label
    .trim()
    .toLowerCase()
    .replace(/[_\s-]+/g, "_");
  // Named pools can share the same duration as standard limits. Keep the pool prefix so
  // `Core 5h` (Droid) or `Claude 5h` (Antigravity) and `5h` render as separate meters
  // instead of collapsing into one row.
  if (normalized.startsWith("core_") || normalized.startsWith("claude_")) {
    return humanizeLabel(label);
  }
  // Claude Code calls `seven_day_overage_included` the Fable limit. It is a model
  // sublimit, distinct from both the account's weekly limit and paid usage credits.
  // Resolve named buckets before duration so all weekly models keep their identity.
  if (
    normalized === "seven_day_fable" ||
    normalized === "weekly_fable" ||
    normalized === "fable" ||
    normalized === "seven_day_overage_included" ||
    normalized === "weekly_overage_included" ||
    normalized === "weekly_overage" ||
    normalized === "weekly_(overage)"
  ) {
    return "Fable";
  }
  if (
    normalized === "seven_day_sonnet" ||
    normalized === "weekly_sonnet" ||
    normalized === "sonnet"
  ) {
    return "Sonnet";
  }
  if (normalized === "seven_day_opus" || normalized === "weekly_opus" || normalized === "opus") {
    return "Opus";
  }
  if (normalized === "overage" || normalized === "usage_credits") {
    return "Usage credits";
  }
  // Only generic windows may inherit a duration label. A named model can have
  // the same duration as the account quota without sharing its balance.
  const durationLabel = windowLabelFromDuration(windowDurationMins);
  if (
    durationLabel &&
    /^(current|session|five_hour|5h|daily|weekly|seven_day|7d|monthly|30d)$/.test(normalized)
  ) {
    return durationLabel;
  }
  if (normalized === "monthly" || normalized === "30d") return "Monthly";
  if (normalized === "session" || normalized === "five_hour" || normalized === "5h") {
    return "5h";
  }
  if (normalized === "weekly" || normalized === "seven_day" || normalized === "7d") {
    return "Weekly";
  }
  return humanizeLabel(label);
}

function humanizeLabel(label: string): string {
  return label
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function compareWindowLabels(a: string, b: string): number {
  return (WINDOW_ORDER.get(a) ?? 99) - (WINDOW_ORDER.get(b) ?? 99);
}

function normalizeLimitWindow(
  label: string,
  rawWindow: Record<string, unknown>,
): RateLimitWindow | null {
  const usedPercent = resolveUsedPercent(rawWindow);
  const windowDurationMins =
    typeof rawWindow.windowDurationMins === "number" ? rawWindow.windowDurationMins : undefined;
  const resetsAt = toIsoReset(rawWindow.resetsAt);

  if (usedPercent === undefined && !resetsAt) return null;

  const window: RateLimitWindow = {
    window: normalizeRateLimitLabel(label, windowDurationMins),
  };
  if (usedPercent !== undefined) {
    window.usedPercent = usedPercent;
  }
  if (resetsAt) {
    window.resetsAt = resetsAt;
  }
  if (windowDurationMins !== undefined) {
    window.windowDurationMins = windowDurationMins;
  }
  return window;
}

function extractLimitsFromById(payload: Record<string, unknown>): RateLimitWindow[] | undefined {
  const rateLimitsByLimitId = asRecord(payload.rateLimitsByLimitId);
  if (!rateLimitsByLimitId) return undefined;

  const limits = Object.values(rateLimitsByLimitId)
    .map((entry) => asRecord(entry))
    .flatMap((entry) => {
      if (!entry) return [];
      const primary = asRecord(entry.primary);
      const secondary = asRecord(entry.secondary);
      const label =
        typeof entry.label === "string"
          ? entry.label
          : typeof entry.window === "string"
            ? entry.window
            : "";
      return [
        primary && normalizeLimitWindow(label, primary),
        secondary && normalizeLimitWindow(label || "Weekly", secondary),
      ].filter((limit) => limit !== null);
    });

  return limits.length > 0 ? limits : undefined;
}

function extractLimitsFromArray(payload: Record<string, unknown>): RateLimitWindow[] | undefined {
  if (!Array.isArray(payload.limits)) return undefined;

  const limits = payload.limits
    .map((entry) => asRecord(entry))
    .flatMap((entry) => {
      if (!entry || typeof entry.window !== "string") return [];
      const normalized = normalizeLimitWindow(entry.window, entry);
      return normalized ? [normalized] : [];
    });

  return limits.length > 0 ? limits : undefined;
}

function extractLimitsFromCodexPayload(
  payload: Record<string, unknown>,
): RateLimitWindow[] | undefined {
  const rateLimitsRoot = asRecord(payload.rateLimits);
  const nestedRateLimits =
    rateLimitsRoot && asRecord(rateLimitsRoot.rateLimits)
      ? asRecord(rateLimitsRoot.rateLimits)
      : (rateLimitsRoot ?? payload);
  if (!nestedRateLimits) return undefined;

  const primary = asRecord(nestedRateLimits.primary);
  const secondary = asRecord(nestedRateLimits.secondary);
  const limits: RateLimitWindow[] = [];

  if (primary) {
    const normalized = normalizeLimitWindow("Session", {
      usedPercent: primary.usedPercent,
      resetsAt: primary.resetsAt,
      windowDurationMins: primary.windowDurationMins,
    });
    if (normalized) limits.push(normalized);
  }

  if (secondary) {
    const normalized = normalizeLimitWindow("Weekly", {
      usedPercent: secondary.usedPercent,
      resetsAt: secondary.resetsAt,
      windowDurationMins: secondary.windowDurationMins,
    });
    if (normalized) limits.push(normalized);
  }

  return limits.length > 0 ? limits : undefined;
}

function extractLimitsFromClaudePayload(
  payload: Record<string, unknown>,
): { limits?: RateLimitWindow[]; status?: string } | undefined {
  const info = asRecord(payload.rate_limit_info);
  if (!info) return undefined;

  const rateLimitType = typeof info.rateLimitType === "string" ? info.rateLimitType : undefined;
  const label = normalizeRateLimitLabel(rateLimitType);
  const windowDurationMins =
    label === "5h"
      ? 300
      : label === "Weekly" || label === "Fable" || label === "Sonnet" || label === "Opus"
        ? 10_080
        : undefined;
  const normalized = normalizeLimitWindow(label, {
    utilization: info.utilization,
    resetsAt: info.resetsAt,
    windowDurationMins,
  });

  return {
    ...(normalized ? { limits: [normalized] } : {}),
    ...(typeof info.status === "string" ? { status: info.status } : {}),
  };
}

function extractFallbackLimits(payload: Record<string, unknown>): RateLimitWindow[] | undefined {
  const usedPercent = resolveUsedPercent(payload);
  const resetsAt = toIsoReset(payload.resetsAt);
  const windowDurationMins =
    typeof payload.windowDurationMins === "number" ? payload.windowDurationMins : undefined;

  if (usedPercent === undefined && !resetsAt) return undefined;

  return [
    {
      window: normalizeRateLimitLabel(undefined, windowDurationMins),
      ...(usedPercent !== undefined ? { usedPercent } : {}),
      ...(resetsAt ? { resetsAt } : {}),
      ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
    },
  ];
}

export function deriveAccountRateLimits(
  threads: ReadonlyArray<Pick<OrchestrationThread, "activities">>,
): ProviderRateLimit[] {
  const byProvider = new Map<string, ProviderRateLimit>();
  const nowMs = Date.now();

  for (const thread of threads) {
    for (const activity of thread.activities) {
      if (!ACCOUNT_RATE_LIMIT_ACTIVITY_KINDS.has(activity.kind)) {
        continue;
      }

      const payload = asRecord(activity.payload);
      if (!payload) continue;

      const provider = typeof payload.provider === "string" ? payload.provider : "unknown";
      const existing = byProvider.get(provider);
      if (existing && existing.updatedAt > activity.createdAt) continue;

      const claudePayload = extractLimitsFromClaudePayload(payload);
      const limits = (
        extractLimitsFromById(payload) ??
        extractLimitsFromArray(payload) ??
        extractLimitsFromCodexPayload(payload) ??
        claudePayload?.limits ??
        extractFallbackLimits(payload)
      )
        ?.filter((limit) => isUpcomingReset(limit.resetsAt, nowMs))
        .toSorted((a, b) => compareWindowLabels(a.window, b.window));

      if (!limits || limits.length === 0) continue;

      byProvider.set(provider, {
        provider,
        updatedAt: activity.createdAt,
        limits,
        ...(claudePayload?.status ? { status: claudePayload.status } : {}),
      });
    }
  }

  return Array.from(byProvider.values());
}

export function deriveVisibleRateLimitRows(
  rateLimits: ReadonlyArray<ProviderRateLimit>,
): VisibleRateLimitRow[] {
  const rowsByKey = new Map<string, VisibleRateLimitRow & { usedPercent: number }>();
  const nowMs = Date.now();

  for (const rateLimit of rateLimits) {
    const limits =
      rateLimit.limits && rateLimit.limits.length > 0
        ? rateLimit.limits
        : [
            {
              window: normalizeRateLimitLabel(undefined, rateLimit.windowDurationMins),
              ...(() => {
                const usedPercent = resolveUsedPercent(rateLimit);
                return usedPercent !== undefined ? { usedPercent } : {};
              })(),
              ...(rateLimit.resetsAt ? { resetsAt: rateLimit.resetsAt } : {}),
              ...(typeof rateLimit.windowDurationMins === "number"
                ? { windowDurationMins: rateLimit.windowDurationMins }
                : {}),
            },
          ];

    for (const limit of limits) {
      const usedPercent = resolveUsedPercent(limit);
      if (usedPercent === undefined || !isUpcomingReset(limit.resetsAt, nowMs)) continue;
      const resetsAt = toResetString(limit.resetsAt);
      const label = normalizeRateLimitLabel(limit.window, limit.windowDurationMins);
      const row = {
        id: `${rateLimit.instanceId ?? rateLimit.provider}-${label}`,
        label,
        remainingPercent: 100 - usedPercent,
        ...(resetsAt ? { resetsAt } : {}),
        ...(typeof limit.windowDurationMins === "number"
          ? { windowDurationMins: limit.windowDurationMins }
          : {}),
        usedPercent,
      };

      // Legacy summaries combine unscoped windows. Explicit accounts stay separate.
      const key = rateLimit.instanceId ? row.id : label;
      const existing = rowsByKey.get(key);
      if (!existing || usedPercent > existing.usedPercent) {
        rowsByKey.set(key, row);
      }
    }
  }

  return Array.from(rowsByKey.values())
    .toSorted((a, b) => compareWindowLabels(a.label, b.label))
    .map(({ usedPercent: _usedPercent, ...row }) => row);
}

export function formatRateLimitRemainingPercent(remainingPercent: number | undefined): string {
  const percent = clampPercent(remainingPercent);
  if (percent === undefined) return "—";
  const rounded = Math.round(percent * 10) / 10;
  if (rounded === 0 && percent > 0) return "<0.1%";
  if (rounded === 100 && percent < 100) return ">99.9%";
  return `${rounded}%`;
}

/** Relative reset countdown, e.g. "Resets in 2h 16m" / "Resets in 5d 11h". */
export function formatRateLimitResetCountdown(resetsAt: string, translate: typeof t = t): string {
  const resetMs = Date.parse(resetsAt);
  if (Number.isNaN(resetMs)) {
    return "";
  }
  const diffMs = resetMs - Date.now();
  if (diffMs <= 0) {
    return translate("settings:usageResetsSoon");
  }
  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return translate("settings:usageResetsDaysHours", { days, hours });
  }
  if (hours > 0) {
    return translate("settings:usageResetsHoursMinutes", { hours, minutes });
  }
  if (minutes > 0) {
    return translate("settings:usageResetsMinutes", { minutes });
  }
  return translate("settings:usageResetsSoon");
}

export function deriveRateLimitLearnMoreHref(
  rateLimits: ReadonlyArray<ProviderRateLimit>,
): string | null {
  const providers = new Set(rateLimits.map((rateLimit) => rateLimit.provider));
  if (providers.size !== 1) return null;

  const [provider] = providers;
  return deriveProviderUsageLearnMoreHref(provider);
}

export function deriveProviderUsageLearnMoreHref(
  provider: string | null | undefined,
): string | null {
  return providerUsageLearnMoreHref(provider);
}

function timestampMs(value: string | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function mergeRateLimitWindowSets(
  preferred: ReadonlyArray<RateLimitWindow>,
  fallback: ReadonlyArray<RateLimitWindow>,
  preferredUpdatedAt?: string,
  fallbackUpdatedAt?: string,
): RateLimitWindow[] {
  const merged = new Map<string, RateLimitWindow>();
  const preferredIsNewerOrSame = timestampMs(preferredUpdatedAt) >= timestampMs(fallbackUpdatedAt);

  for (const limit of fallback) {
    const label = normalizeRateLimitLabel(limit.window, limit.windowDurationMins);
    merged.set(label, {
      ...limit,
      window: label,
    });
  }

  for (const limit of preferred) {
    const label = normalizeRateLimitLabel(limit.window, limit.windowDurationMins);
    const existing = merged.get(label);
    if (existing && !preferredIsNewerOrSame) {
      merged.set(label, {
        ...limit,
        ...existing,
        window: label,
      });
      continue;
    }
    merged.set(label, {
      ...existing,
      ...limit,
      window: label,
    });
  }

  return Array.from(merged.values()).toSorted((a, b) => compareWindowLabels(a.window, b.window));
}

function mergeProviderRateLimit(
  preferred: ProviderRateLimit,
  fallback: ProviderRateLimit | undefined,
): ProviderRateLimit {
  if (!fallback) return preferred;

  return {
    provider: preferred.provider,
    ...(preferred.instanceId ? { instanceId: preferred.instanceId } : {}),
    updatedAt:
      timestampMs(preferred.updatedAt) >= timestampMs(fallback.updatedAt)
        ? preferred.updatedAt
        : fallback.updatedAt,
    limits: mergeRateLimitWindowSets(
      preferred.limits ?? [],
      fallback.limits ?? [],
      preferred.updatedAt,
      fallback.updatedAt,
    ),
    ...((preferred.status ?? fallback.status)
      ? { status: preferred.status ?? fallback.status }
      : {}),
  };
}

export function mergeProviderRateLimits(
  preferred: ReadonlyArray<ProviderRateLimit>,
  fallback: ReadonlyArray<ProviderRateLimit>,
): ProviderRateLimit[] {
  const merged = new Map<string, ProviderRateLimit>();

  for (const rateLimit of fallback) {
    merged.set(rateLimit.instanceId ?? rateLimit.provider, rateLimit);
  }

  for (const rateLimit of preferred) {
    const key = rateLimit.instanceId ?? rateLimit.provider;
    merged.set(key, mergeProviderRateLimit(rateLimit, merged.get(key)));
  }

  return Array.from(merged.values());
}

/** Presentation only: canonical quota labels above also identify and order windows. */
export function rateLimitWindowDisplayLabel(label: string, translate: typeof t = t): string {
  const keys: Readonly<Record<string, string>> = {
    "5h": "settings:usageWindowFiveHours",
    Weekly: "settings:usageWindowWeekly",
    Daily: "settings:usageWindowDaily",
    Current: "settings:usageWindowCurrent",
    "Usage credits": "settings:usageWindowCredits",
  };
  const key = Object.hasOwn(keys, label) ? keys[label] : undefined;
  return key ? translate(key) : label;
}
