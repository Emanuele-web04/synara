import type { ProviderKind, ServerGetProviderUsageSnapshotResult } from "@synara/contracts";
import { useEffect, useState } from "react";
import { deriveProviderUsageOverview } from "~/lib/providerUsageDisplay";
import type { t } from "~/i18n";
import {
  isProviderUsageSnapshotNonOk,
  normalizeServerProviderUsageLines,
  normalizeServerProviderUsageRateLimit,
} from "~/lib/providerUsageSnapshot";
import { deriveProviderUsageLearnMoreHref, deriveRateLimitLearnMoreHref } from "~/lib/rateLimits";

// A cached snapshot can outlive its quota window. Pass time explicitly to
// the selectors so memoized results also expire without a network update.
export function useUsageWindowClock(
  snapshots: readonly (ServerGetProviderUsageSnapshotResult | undefined)[],
) {
  const [nowMs, setNowMs] = useState(Date.now);
  let nextReset = Infinity;
  for (const snapshot of snapshots) {
    for (const limit of snapshot?.limits ?? []) {
      if (!limit.resetsAt) continue;
      const reset = Date.parse(limit.resetsAt);
      if (reset > nowMs && reset < nextReset) nextReset = reset;
    }
  }
  useEffect(() => {
    if (!Number.isFinite(nextReset)) return;
    const timer = setTimeout(
      () => setNowMs(Date.now()),
      Math.min(2_147_483_647, Math.max(0, nextReset - Date.now()) + 1),
    );
    return () => clearTimeout(timer);
  }, [nextReset, nowMs]);
  return nowMs;
}

// A live account snapshot must never inherit unscoped thread or archive balances.
export function resolveAccountUsage(
  provider: ProviderKind,
  snapshot: ServerGetProviderUsageSnapshotResult | undefined,
  translate: typeof t,
  nowMs: number,
  model?: string | undefined,
) {
  const account = snapshot?.provider === provider ? snapshot : undefined;
  const live = isProviderUsageSnapshotNonOk(account) ? undefined : account;
  const limit = normalizeServerProviderUsageRateLimit(live);
  const rateLimits = limit ? [limit] : [];
  const usageLines = normalizeServerProviderUsageLines(live);
  const summary = {
    learnMoreHref:
      deriveRateLimitLearnMoreHref(rateLimits) ?? deriveProviderUsageLearnMoreHref(provider),
    rateLimits,
    usageLines,
    usageNotice: live?.detail?.trim() || undefined,
    resetCredits: live?.provider === "codex" ? live.resetCredits : undefined,
  };
  const overview = deriveProviderUsageOverview(
    { provider, snapshot: account, model, rateLimits, usageLines },
    translate,
    nowMs,
  );
  return { summary, overview };
}
