// FILE: providerUsageDisplay.ts
// Purpose: Single source of truth for provider usage rows shown in Settings,
// the chat header usage chip, and compact environment/Local popovers.

import type { ProviderKind, ServerGetProviderUsageSnapshotResult } from "@synara/contracts";
import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";
import { t } from "~/i18n";
import {
  deriveVisibleRateLimitRows,
  formatRateLimitRemainingPercent,
  formatRateLimitResetCountdown,
  rateLimitWindowDisplayLabel,
  type ProviderRateLimit,
  type VisibleRateLimitRow,
} from "~/lib/rateLimits";
import { isProviderUsageSnapshotNonOk, type ProviderUsageLine } from "~/lib/providerUsageSnapshot";
import { deriveUsagePace, type UsagePaceSummary } from "~/lib/usagePace";

export type ProviderUsageTone = "healthy" | "warning" | "danger";

export interface ProviderUsageDisplayRow extends VisibleRateLimitRow {
  remainingLabel: string;
  leftText: string;
  resetText: string | null;
  pace: UsagePaceSummary | null;
  markerPercent: number | null;
  remainingTone: ProviderUsageTone;
  paceTone: ProviderUsageTone;
}

export interface ProviderUsageProgressTrackProps {
  label: string;
  remainingPercent: number;
  markerPercent: number | null;
  fillClassName: string;
  markerClassName: string;
}

export interface ProviderUsagePaceDetails {
  amountText: string | null;
  etaText: string | null;
}

export const PROVIDER_USAGE_TONE_CLASS_NAME: Record<ProviderUsageTone, string> = {
  healthy: "bg-emerald-500",
  warning: "bg-amber-500",
  danger: "bg-red-500",
};

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function remainingTone(remainingPercent: number): ProviderUsageTone {
  if (remainingPercent <= 10) return "danger";
  if (remainingPercent <= 25) return "warning";
  return "healthy";
}

function paceTone(status: UsagePaceSummary["status"]): ProviderUsageTone {
  switch (status) {
    case "behind":
      return "danger";
    case "on-track":
      return "warning";
    case "ahead":
      return "healthy";
  }
}

function windowDurationMinsForRow(row: VisibleRateLimitRow): number | undefined {
  if (row.windowDurationMins !== undefined) {
    return row.windowDurationMins;
  }
  if (row.label === "5h" || row.label.endsWith(" 5h")) {
    return 300;
  }
  if (row.label === "Weekly" || row.label.endsWith(" Weekly")) {
    return 10_080;
  }
  if (row.label === "Daily") {
    return 1_440;
  }
  return undefined;
}

export function providerUsageToneClassName(tone: ProviderUsageTone): string {
  return PROVIDER_USAGE_TONE_CLASS_NAME[tone];
}

export function providerUsageProgressTrackProps(
  row: ProviderUsageDisplayRow,
): ProviderUsageProgressTrackProps {
  return {
    label: t("settings:usageRemaining", { window: rateLimitWindowDisplayLabel(row.label) }),
    remainingPercent: row.remainingPercent,
    markerPercent: row.markerPercent,
    fillClassName: providerUsageToneClassName(row.remainingTone),
    markerClassName: providerUsageToneClassName(row.paceTone),
  };
}

export function providerUsagePaceDetails(
  row: ProviderUsageDisplayRow,
): ProviderUsagePaceDetails | null {
  if (!row.pace?.amountText && !row.pace?.etaText) {
    return null;
  }
  return {
    amountText: row.pace.amountText,
    etaText: row.pace.etaText,
  };
}

export function deriveProviderUsageDisplayRow(
  row: VisibleRateLimitRow,
  translate: typeof t = t,
): ProviderUsageDisplayRow {
  const remainingPercent = clampPercent(row.remainingPercent);
  const pace = deriveUsagePace(
    {
      remainingPercent,
      resetsAt: row.resetsAt,
      windowDurationMins: windowDurationMinsForRow(row),
    },
    translate,
  );
  const remainingLabel = formatRateLimitRemainingPercent(remainingPercent);
  const usageRemainingTone = remainingTone(remainingPercent);
  const usagePaceTone = pace ? paceTone(pace.status) : usageRemainingTone;

  return {
    ...row,
    remainingPercent,
    remainingLabel,
    leftText: translate("settings:usageLeft", { amount: remainingLabel }),
    resetText: row.resetsAt ? formatRateLimitResetCountdown(row.resetsAt, translate) : null,
    pace,
    markerPercent: pace ? clampPercent(pace.expectedRemainingPercent) : null,
    remainingTone: usageRemainingTone,
    paceTone: usagePaceTone,
  };
}

export function deriveProviderUsageDisplayRows(
  rateLimits: ReadonlyArray<ProviderRateLimit>,
  translate: typeof t = t,
  nowMs = Date.now(),
): ProviderUsageDisplayRow[] {
  return deriveVisibleRateLimitRows(rateLimits, nowMs).map((row) =>
    deriveProviderUsageDisplayRow(row, translate),
  );
}

// Antigravity's unqualified windows belong to Gemini. A named pool can
// include multiple families (for example "Claude and GPT models Weekly").
function applicableUsageRows(
  rows: ReadonlyArray<ProviderUsageDisplayRow>,
  provider: ProviderKind,
  model: string | undefined,
) {
  if (!model) return rows;
  const modelKey = model.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (provider === "antigravity") {
    const named = rows.filter(({ label }) => {
      const group = label.toLowerCase().replace(/(?:^| )(5h|weekly|monthly|daily)$/, "");
      return group.split(/ and |[,/]/).some((part) => {
        const name = part.replace(/models?$/, "").replace(/[^a-z0-9]/g, "");
        return name.length > 0 && modelKey.includes(name);
      });
    });
    if (named.length || !modelKey.includes("gemini")) return named;
    return rows.filter(({ label }) => /^(5h|Weekly|Daily|Monthly)$/.test(label));
  }
  if (provider === "claudeAgent") {
    return rows.filter(
      ({ label }) =>
        /^(5h|Weekly|Daily|Monthly|Current|Usage credits)$/.test(label) ||
        modelKey.includes(label.toLowerCase().replace(/[^a-z0-9]/g, "")),
    );
  }
  return rows;
}

export function selectPrimaryProviderUsageDisplayRow(
  rows: ReadonlyArray<ProviderUsageDisplayRow>,
): ProviderUsageDisplayRow | null {
  return rows.reduce<ProviderUsageDisplayRow | null>((selected, row) => {
    if (!selected || row.remainingPercent < selected.remainingPercent) {
      return row;
    }
    return selected;
  }, null);
}

export interface ProviderUsageOverview {
  applicable: readonly ProviderUsageDisplayRow[];
  rows: ProviderUsageDisplayRow[];
  primaryRow: ProviderUsageDisplayRow | null;
  kind: "quota" | "credits" | "spending" | "unlimited" | "unknown" | "unavailable";
  balanceLine: ProviderUsageLine | null;
  stale: boolean;
}

function balanceKind(line: ProviderUsageLine) {
  if (line.kind) return line.kind;
  // Legacy snapshots provide only a display value. Never parse a localized
  // amount or a cap out of text, or treat a sign-in message as a balance.
  if (/^unlimited$/i.test(line.value.trim())) return "unlimited";
  if (!/\d/.test(line.value)) return undefined;
  if (/^(credits|prompt credits|flex credits|acu|extra usage balance)$/i.test(line.label))
    return "credits";
  if (/^(extra usage|on-demand|spending limit)$/i.test(line.label)) return "spending";
  return undefined;
}

export function deriveProviderUsageOverview(
  input: {
    provider: ProviderKind;
    rateLimits: ReadonlyArray<ProviderRateLimit>;
    usageLines: ReadonlyArray<ProviderUsageLine>;
    snapshot?: ServerGetProviderUsageSnapshotResult | undefined;
    model?: string | undefined;
  },
  translate: typeof t = t,
  nowMs = Date.now(),
): ProviderUsageOverview {
  const { provider, snapshot, model } = input;
  if (isProviderUsageSnapshotNonOk(snapshot)) {
    return {
      applicable: [],
      rows: [],
      primaryRow: null,
      kind: "unavailable",
      balanceLine: null,
      stale: false,
    };
  }
  const limits = input.rateLimits.filter(
    (limit) =>
      limit.provider === provider &&
      (!snapshot?.instanceId || (limit.instanceId ?? provider) === snapshot.instanceId),
  );
  const rows = deriveProviderUsageDisplayRows(limits, translate, nowMs);
  const applicable = applicableUsageRows(rows, provider, model);
  const primaryRow = selectPrimaryProviderUsageDisplayRow(applicable);
  const stale =
    snapshot?.stale === true ||
    (rows.length === 0 &&
      limits.some((limit) =>
        limit.limits?.some((window) => window.resetsAt && Date.parse(window.resetsAt) <= nowMs),
      ));
  if (primaryRow) return { applicable, rows, primaryRow, kind: "quota", balanceLine: null, stale };

  // Devin adds a reset-only Current window for the plan end on credit-only accounts.
  const planEndOnly =
    provider === "devin" &&
    !stale &&
    limits.every((limit) => limit.limits?.every((window) => window.window === "Current"));
  // An expired, unmeasured or unrelated quota must not turn into a paid balance.
  if (limits.length > 0 && !planEndOnly) {
    return { applicable, rows, primaryRow: null, kind: "unknown", balanceLine: null, stale };
  }

  let balanceLine: ProviderUsageLine | null = null;
  let kind: ProviderUsageOverview["kind"] = "unknown";
  for (const line of input.usageLines) {
    const lineKind = balanceKind(line);
    if (!lineKind) continue;
    if (!balanceLine || (line.usedPercent ?? -1) > (balanceLine.usedPercent ?? -1)) {
      balanceLine = line;
      kind = lineKind;
    }
  }
  if (!balanceLine && snapshot?.planName?.toLowerCase() === "unlimited") kind = "unlimited";
  if (balanceLine?.usedPercent !== undefined && Number.isFinite(balanceLine.usedPercent)) {
    const balanceRow = deriveProviderUsageDisplayRow(
      {
        id: `${snapshot?.instanceId ?? provider}-balance`,
        label: balanceLine.label,
        remainingPercent: 100 - balanceLine.usedPercent,
      },
      translate,
    );
    return {
      applicable: [balanceRow],
      rows: [...rows, balanceRow],
      primaryRow: balanceRow,
      kind,
      balanceLine,
      stale,
    };
  }
  return { applicable, rows, primaryRow: null, kind, balanceLine, stale };
}

/** App-owned sign-in guidance; CLI commands come verbatim from provider metadata. */
export function localizedProviderUsageNeedsAuthDetail(
  provider: string | null | undefined,
  translate: typeof t = t,
): string {
  const command = PROVIDER_DESCRIPTORS.find((descriptor) => descriptor.kind === provider)?.usage
    ?.signInCommand;
  return command
    ? translate("settings:usageSignInCommand", { command })
    : translate("settings:usageSignInProviderCli");
}
