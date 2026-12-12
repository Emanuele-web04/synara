// FILE: useProviderUsageSummary.ts
// Purpose: Merge usage signals from thread activities, server-side local archives,
// and provider-specific snapshots into one UI-friendly summary.

import type {
  OrchestrationThread,
  ProviderInstanceId,
  ProviderKind,
  ServerCodexResetCredits,
  ServerGetProviderUsageSnapshotResult,
} from "@synara/contracts";
import { useEffect, useState } from "react";
import { deriveProviderUsageOverview } from "~/lib/providerUsageDisplay";
import type { t } from "~/i18n";
import { useQuery } from "@tanstack/react-query";

import {
  normalizeOpenUsageSnapshot,
  normalizeOpenUsageUsageLines,
  type OpenUsageUsageLine,
} from "~/lib/openUsageRateLimits";
import { openUsageProviderSnapshotQueryOptions } from "~/lib/openUsageReactQuery";
import {
  isProviderUsageSnapshotNonOk,
  normalizeServerProviderUsageLines,
  normalizeServerProviderUsageRateLimit,
} from "~/lib/providerUsageSnapshot";
import {
  deriveProviderUsageLearnMoreHref,
  deriveRateLimitLearnMoreHref,
  deriveAccountRateLimits,
  mergeProviderRateLimits,
  type ProviderRateLimit,
} from "~/lib/rateLimits";
import {
  serverAllProviderUsageQueryOptions,
  serverProviderUsageSnapshotQueryOptions,
} from "~/lib/serverReactQuery";

export interface ProviderUsageSummaryData {
  readonly learnMoreHref: string | null;
  readonly rateLimits: ReadonlyArray<ProviderRateLimit>;
  readonly usageLines: ReadonlyArray<OpenUsageUsageLine>;
  readonly usageNotice: string | undefined;
  readonly resetCredits?: ServerCodexResetCredits | undefined;
}

export function resolveProviderUsageSummary(input: {
  provider: ProviderKind | null;
  accountRateLimits: ReadonlyArray<ProviderRateLimit>;
  authoritativeLiveSnapshot: ServerGetProviderUsageSnapshotResult;
  localUsageSnapshot?: ServerGetProviderUsageSnapshotResult | undefined;
  openUsageSnapshot?: unknown;
}): ProviderUsageSummaryData {
  const blocksFallback = isProviderUsageSnapshotNonOk(input.authoritativeLiveSnapshot);
  if (blocksFallback) {
    return {
      learnMoreHref: deriveProviderUsageLearnMoreHref(input.provider),
      rateLimits: [],
      usageLines: [],
      usageNotice: undefined,
      resetCredits: undefined,
    };
  }

  const derivedRateLimits = input.accountRateLimits.filter((rateLimit) =>
    input.provider ? rateLimit.provider === input.provider : true,
  );
  const liveUsageRateLimit = normalizeServerProviderUsageRateLimit(input.authoritativeLiveSnapshot);
  const localUsageRateLimit = normalizeServerProviderUsageRateLimit(input.localUsageSnapshot);
  const openUsageRateLimit = normalizeOpenUsageSnapshot(input.openUsageSnapshot, input.provider);
  const rateLimits = mergeProviderRateLimits(
    derivedRateLimits,
    mergeProviderRateLimits(
      liveUsageRateLimit ? [liveUsageRateLimit] : [],
      mergeProviderRateLimits(
        localUsageRateLimit ? [localUsageRateLimit] : [],
        openUsageRateLimit ? [openUsageRateLimit] : [],
      ),
    ),
  );

  const liveUsageLines = normalizeServerProviderUsageLines(input.authoritativeLiveSnapshot);
  const localUsageLines = normalizeServerProviderUsageLines(input.localUsageSnapshot);
  const usageLines =
    liveUsageLines.length > 0
      ? liveUsageLines
      : localUsageLines.length > 0
        ? localUsageLines
        : normalizeOpenUsageUsageLines(input.openUsageSnapshot);
  const detail = input.authoritativeLiveSnapshot?.detail?.trim();

  return {
    learnMoreHref:
      deriveRateLimitLearnMoreHref(rateLimits) ?? deriveProviderUsageLearnMoreHref(input.provider),
    rateLimits,
    usageLines,
    usageNotice: detail ? detail : undefined,
    resetCredits:
      input.authoritativeLiveSnapshot?.provider === "codex"
        ? input.authoritativeLiveSnapshot.resetCredits
        : undefined,
  };
}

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
  const summary = resolveProviderUsageSummary({
    provider,
    accountRateLimits: [],
    authoritativeLiveSnapshot: snapshot ?? null,
  });
  const overview = deriveProviderUsageOverview(
    { provider, snapshot, model, rateLimits: summary.rateLimits, usageLines: summary.usageLines },
    translate,
    nowMs,
  );
  return { summary, overview };
}

export function useProviderUsageSummary(input: {
  provider: ProviderKind | null | undefined;
  instanceId?: ProviderInstanceId | undefined;
  threads?: ReadonlyArray<Pick<OrchestrationThread, "activities">>;
  threadRateLimits?: ReadonlyArray<ProviderRateLimit> | undefined;
  codexHomePath?: string | null;
  providerSnapshot?: ServerGetProviderUsageSnapshotResult | undefined;
  fetchOpenUsageData?: boolean | undefined;
}) {
  const provider = input.provider ?? null;
  const instanceId = input.instanceId ?? input.providerSnapshot?.instanceId;
  const shouldFetchLiveProviderUsage = provider !== null && input.providerSnapshot === undefined;
  const allProviderUsageQuery = useQuery(
    serverAllProviderUsageQueryOptions({
      enabled: shouldFetchLiveProviderUsage,
      scope: provider === "antigravity" ? "antigravity" : "other",
    }),
  );
  const matchesAccount = (snapshot: ServerGetProviderUsageSnapshotResult) =>
    snapshot !== null &&
    snapshot.provider === provider &&
    (snapshot.instanceId ?? snapshot.provider) === (instanceId ?? provider);
  const authoritativeLiveSnapshot =
    input.providerSnapshot === undefined
      ? (allProviderUsageQuery.data?.find(matchesAccount) ?? null)
      : matchesAccount(input.providerSnapshot)
        ? input.providerSnapshot
        : null;
  // Thread, local and OpenUsage fallbacks identify only the driver. They cannot be
  // attributed to a selected account, even when that account is the default one.
  const accountScoped =
    instanceId !== undefined || authoritativeLiveSnapshot?.instanceId !== undefined;
  const shouldFetchLocalProviderUsage = shouldFetchLiveProviderUsage && !accountScoped;
  const localUsageSnapshotQuery = useQuery(
    serverProviderUsageSnapshotQueryOptions({
      provider,
      homePath: provider === "codex" ? input.codexHomePath || null : null,
      enabled: shouldFetchLocalProviderUsage,
    }),
  );
  const openUsageSnapshotQuery = useQuery(
    openUsageProviderSnapshotQueryOptions(provider, {
      enabled: !accountScoped && (input.fetchOpenUsageData ?? true),
    }),
  );
  const accountRateLimits = accountScoped
    ? []
    : (input.threadRateLimits ?? deriveAccountRateLimits(input.threads ?? []));
  const summary = resolveProviderUsageSummary({
    provider,
    accountRateLimits,
    authoritativeLiveSnapshot,
    localUsageSnapshot: accountScoped ? null : (localUsageSnapshotQuery.data ?? null),
    openUsageSnapshot: accountScoped ? undefined : openUsageSnapshotQuery.data,
  });

  const isLoading =
    shouldFetchLiveProviderUsage &&
    allProviderUsageQuery.isPending &&
    (!shouldFetchLocalProviderUsage || localUsageSnapshotQuery.isPending) &&
    summary.rateLimits.length === 0 &&
    summary.usageLines.length === 0;

  return {
    isLoading,
    ...summary,
  } as const;
}
