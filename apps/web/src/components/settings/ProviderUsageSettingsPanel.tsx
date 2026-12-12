// FILE: ProviderUsageSettingsPanel.tsx
// Purpose: Settings → Usage panel. One card per supported provider account showing live remaining
// quota/credits with linear progress meters, the provider brand icon, and plan/status pills.
// Usage is fetched read-only from each CLI's stored credentials by the server.

import { DEFAULT_SERVER_SETTINGS_VIEW, type ServerProviderUsageSnapshot } from "@synara/contracts";
import { deriveProviderInstances } from "@synara/shared/providerInstances";
import {
  providerUsageDisplayName,
  selectVisibleProviderUsageSnapshots,
} from "@synara/shared/providerUsage";
import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAppSettings } from "~/appSettings";
import {
  MAX_RAIL_USAGE_ACCOUNTS,
  getRailUsageAccounts,
  resolveRailUsageAccounts,
  toggleRailUsageAccount,
} from "~/components/AppRailUsage.logic";
import { ProviderAccountAvatar } from "~/components/ProviderAccountMark";
import { ProviderIcon } from "~/components/ProviderIcon";
import { ProviderUsageLimitRows } from "~/components/ProviderUsageLimitRows";
import { ProviderUsageLineList } from "~/components/ProviderUsageLineList";
import { ProviderUsageResetCredits } from "~/components/ProviderUsageResetCredits";
import {
  SettingsCard,
  SettingsListRow,
  SettingsSection,
  SettingsSectionShell,
} from "~/components/settings/SettingsPanelPrimitives";
import { SettingsSelectControl } from "~/components/settings/SettingControls";
import { Button } from "~/components/ui/button";
import { SelectItem } from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { resolveAccountUsage, useUsageWindowClock } from "~/hooks/useProviderUsageSummary";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { RotateCcwIcon, TriangleAlertIcon } from "~/lib/icons";
import { localizedProviderUsageNeedsAuthDetail } from "~/lib/providerUsageDisplay";
import {
  fetchAllProviderUsage,
  serverSettingsQueryOptions,
  setProviderUsageQueryData,
  useAllProviderUsage,
} from "~/lib/serverReactQuery";
import { cn } from "~/lib/utils";
import { t, useTranslation } from "~/i18n";

const usageOptions = [
  {
    key: "usageLocation",
    options: {
      composer: "settings:usageLocationComposer",
      sidebar: "settings:usageLocationSidebar",
      environment: "settings:usageLocationEnvironment",
      hidden: "settings:usageLocationHidden",
    },
  },
  {
    key: "usageAppearance",
    options: {
      percentage: "settings:usageAppearancePercentage",
      bars: "settings:usageAppearanceBars",
      both: "settings:both",
    },
  },
  {
    key: "usageDisplay",
    options: { remaining: "settings:usageDisplayRemaining", used: "settings:usageDisplayUsed" },
  },
  {
    key: "usageScope",
    options: { active: "settings:usageScopeActive", selected: "settings:usageScopeSelected" },
  },
] as const;

const PILL_CLASS_NAME = "shrink-0 rounded-full px-2 py-1 text-ui-sm font-medium leading-none";

interface StatusPill {
  label: string;
  className: string;
}

function statusPill(status: ServerProviderUsageSnapshot["status"]): StatusPill | null {
  switch (status) {
    case "needs-auth":
      return {
        label: t("settings:providerUsage_needsAuth"),
        className: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
      };
    case "unsupported":
      return {
        label: t("chat:providerUsage_unsupported"),
        className: "bg-muted text-muted-foreground",
      };
    case "error":
      return {
        label: t("chat:providerModelPicker_unavailable"),
        className: "bg-red-500/12 text-red-600 dark:text-red-400",
      };
    default:
      return null;
  }
}

/**
 * The account a usage card names under the agent: another account by its name; the
 * default account only by a name the user gave it, else "Default account" once the
 * snapshot names its instance. Shared by the Usage page and an account's detail view.
 */
export function providerUsageAccountLabel(
  snapshot: Pick<ServerProviderUsageSnapshot, "provider" | "instanceId">,
  account: {
    /** The account's resolved name. */
    readonly label: string | undefined;
    /** The name the user saved for it, if any. */
    readonly customName: string | undefined;
  },
  translate: typeof t = t,
): string | null {
  const instanceId = snapshot.instanceId ?? snapshot.provider;
  if (instanceId !== snapshot.provider) return account.label ?? instanceId;
  return (
    account.customName?.trim() || (snapshot.instanceId ? translate("common:defaultAccount") : null)
  );
}

export function ProviderUsageCard({
  snapshot,
  accountLabel,
}: {
  snapshot: ServerProviderUsageSnapshot;
  accountLabel: string | null;
}) {
  const { t } = useTranslation();

  const provider = snapshot.provider;
  const status = snapshot.status ?? "ok";
  const {
    summary: usageSummary,
    overview: { rows: meterRows, stale, kind },
  } = resolveAccountUsage(provider, snapshot, t, useUsageWindowClock([snapshot]));
  const usageLines = usageSummary.usageLines;
  const resetCredits = provider === "codex" ? snapshot.resetCredits : undefined;
  const hasResetCredits = Boolean(resetCredits && resetCredits.availableCount > 0);
  const hasUsage =
    meterRows.length > 0 || usageLines.length > 0 || hasResetCredits || kind === "unlimited";
  const pill = status === "ok" ? null : statusPill(snapshot.status);

  return (
    <SettingsCard>
      <div className="space-y-3.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-[color:var(--color-border)] bg-muted/60">
              <ProviderIcon provider={provider} className="size-4" />
            </span>
            <div className="min-w-0 space-y-0.5">
              <span className="block truncate text-ui-lg font-semibold text-foreground">
                {providerUsageDisplayName(provider)}
              </span>
              {accountLabel ? (
                <p className="truncate text-ui-sm text-muted-foreground" title={accountLabel}>
                  {accountLabel}
                </p>
              ) : null}
            </div>
          </div>
          {status === "ok" &&
          snapshot.planName &&
          snapshot.planName.toLowerCase() !== "unlimited" ? (
            <span className={cn(PILL_CLASS_NAME, "bg-muted text-muted-foreground")}>
              {snapshot.planName}
            </span>
          ) : pill ? (
            <span className={cn(PILL_CLASS_NAME, pill.className)}>{pill.label}</span>
          ) : null}
        </div>

        {status === "ok" && hasUsage ? (
          <>
            {stale ? (
              <p className="text-ui-sm text-muted-foreground">{t("common:usageStale")}</p>
            ) : null}
            {kind === "unlimited" && !usageLines.length && !meterRows.length ? (
              <p className="text-ui">{t("common:usageUnlimited")}</p>
            ) : null}
            {usageSummary.usageNotice ? (
              <p className="flex items-start gap-1.5 text-ui leading-relaxed text-amber-600 dark:text-amber-300/90">
                <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{usageSummary.usageNotice}</span>
              </p>
            ) : null}
            {meterRows.length > 0 ? (
              <ProviderUsageLimitRows rows={meterRows} surface="settings" />
            ) : null}
            {hasResetCredits && resetCredits ? (
              <ProviderUsageResetCredits resetCredits={resetCredits} />
            ) : null}
            {usageLines.length > 0 ? (
              <ProviderUsageLineList
                className={cn(
                  (meterRows.length > 0 || hasResetCredits) &&
                    "border-t border-[color:var(--color-border)] pt-3",
                )}
                lines={usageLines}
                surface="settings"
              />
            ) : null}
          </>
        ) : (
          <p className="text-ui leading-relaxed text-muted-foreground">
            {status === "ok"
              ? t("settings:noUsageDataReportedYet")
              : (snapshot.detail ??
                (status === "needs-auth"
                  ? localizedProviderUsageNeedsAuthDetail(provider, t)
                  : t("common:usageIsCurrentlyUnavailable")))}
          </p>
        )}
      </div>
    </SettingsCard>
  );
}

export function ProviderUsageSettingsPanel() {
  const { t } = useTranslation();

  const queryClient = useQueryClient();
  const { settings, updateSettings } = useAppSettings();
  const serverSettingsQuery = useQuery(serverSettingsQueryOptions());
  const providerInstances = useMemo(
    () =>
      new Map(
        deriveProviderInstances(serverSettingsQuery.data ?? DEFAULT_SERVER_SETTINGS_VIEW).map(
          (instance) => [instance.instanceId, instance],
        ),
      ),
    [serverSettingsQuery.data],
  );
  const railUsageAccounts = getRailUsageAccounts(
    [...providerInstances.values()],
    settings.disabledProviders,
    t,
  );
  // Disabled accounts keep their saved choice; only deleted accounts are discarded.
  const savedRailUsageInstanceIds = (
    settings.railUsageInstanceIds ?? settings.railUsageProviders
  ).filter((instanceId) => providerInstances.has(instanceId));
  const railUsageInstanceIds = resolveRailUsageAccounts(
    settings.railUsageInstanceIds ?? settings.railUsageProviders,
    railUsageAccounts,
  ).map((account) => account.instance.instanceId);
  const railUsageFull = railUsageInstanceIds.length >= MAX_RAIL_USAGE_ACCOUNTS;
  const usageQuery = useAllProviderUsage();
  const refreshMutation = useMutation({
    mutationFn: () => fetchAllProviderUsage({ forceRefresh: true }),
    onSuccess: (data) => {
      // The batch owns account membership. Keeping omitted previous snapshots
      // would restore accounts that were removed or disabled since the last fetch.
      setProviderUsageQueryData(queryClient, data);
    },
  });

  // Use the live payload only. Inventing error placeholders for omitted providers
  // would count as "connected" and hide unsigned cards.
  // Loaded settings remove stale cached accounts immediately while a fresh
  // batch is still in flight. Keep cached usage visible until settings arrive.
  const activeSnapshots = serverSettingsQuery.data
    ? (usageQuery.data ?? []).filter((snapshot) => {
        const instance = providerInstances.get(snapshot.instanceId ?? snapshot.provider);
        return instance?.enabled === true && instance.driver === snapshot.provider;
      })
    : (usageQuery.data ?? []);
  const disabledProviders = new Set(settings.disabledProviders);
  const cards = selectVisibleProviderUsageSnapshots(
    activeSnapshots.filter((snapshot) => !disabledProviders.has(snapshot.provider)),
  );

  const showInitialLoading = usageQuery.isPending && !usageQuery.data;

  const isRefreshing = usageQuery.isFetching || refreshMutation.isPending;

  const appUsageSettings = (
    <>
      <SettingsSection title="settings:usageIndicator">
        {usageOptions.map(({ key, options }) => {
          if (key !== "usageLocation" && settings.usageLocation === "hidden") return null;
          const label = t(`settings:${key}`);
          const labels: Record<string, string> = options;
          return (
            <SettingsListRow
              key={key}
              title={label}
              actions={
                <SettingsSelectControl
                  ariaLabel={label}
                  value={settings[key]}
                  valueContent={t(labels[settings[key]]!)}
                  onValueChange={(value) => {
                    if (Object.hasOwn(options, value)) updateSettings({ [key]: value });
                  }}
                >
                  {Object.entries(options).map(([value, name]) => (
                    <SelectItem key={value} value={value}>
                      {t(name)}
                    </SelectItem>
                  ))}
                </SettingsSelectControl>
              }
            />
          );
        })}
      </SettingsSection>
      {settings.usageLocation !== "hidden" &&
      settings.usageScope === "selected" &&
      railUsageAccounts.length > 0 ? (
        <SettingsSection
          translateTitle={false}
          title={t("settings:usageAccountLimit", { count: MAX_RAIL_USAGE_ACCOUNTS })}
        >
          {railUsageAccounts.map(({ instance, label }) => {
            const checked = railUsageInstanceIds.includes(instance.instanceId);
            return (
              <SettingsListRow
                key={instance.instanceId}
                title={
                  <span className="flex items-center gap-2">
                    <ProviderAccountAvatar
                      provider={instance.driver}
                      accentColor={instance.raw.accentColor}
                      className="size-6"
                    />
                    <span className="truncate">{label}</span>
                  </span>
                }
                actions={
                  <Switch
                    checked={checked}
                    disabled={!serverSettingsQuery.data || (!checked && railUsageFull)}
                    onCheckedChange={(next) =>
                      updateSettings({
                        railUsageInstanceIds: toggleRailUsageAccount(
                          savedRailUsageInstanceIds,
                          instance.instanceId,
                          Boolean(next),
                          railUsageAccounts,
                        ),
                      })
                    }
                    aria-label={t("settings:showAccountUsage", {
                      value0: label,
                    })}
                  />
                }
              />
            );
          })}
        </SettingsSection>
      ) : null}
      <SettingsSection title="settings:usagePopovers">
        <SettingsListRow
          title={t("settings:showDetailsByDefault")}
          description={t("settings:openTheDetailsBelowTheLimitsWhenOffThey")}
          actions={
            <Switch
              checked={settings.usageDetailsDefaultOpen}
              onCheckedChange={(next) => updateSettings({ usageDetailsDefaultOpen: Boolean(next) })}
              aria-label={t("settings:showUsageDetailsByDefaultInUsagePopovers")}
            />
          }
        />
        {!settings.disabledProviders.includes("codex") ? (
          <SettingsListRow
            title={t("common:bankedResets")}
            description={t("settings:includeCodexBankedResetsInTheDetails")}
            actions={
              <Switch
                checked={settings.usagePopoverShowResetCredits}
                onCheckedChange={(next) =>
                  updateSettings({ usagePopoverShowResetCredits: Boolean(next) })
                }
                aria-label={t("settings:showBankedResetsInUsagePopovers")}
              />
            }
          />
        ) : null}
        <SettingsListRow
          title={t("settings:creditsAndTokenTotals")}
          description={t("settings:includeCreditBalancesAndRecentTokenTotals24h7d")}
          actions={
            <Switch
              checked={settings.usagePopoverShowUsageLines}
              onCheckedChange={(next) =>
                updateSettings({ usagePopoverShowUsageLines: Boolean(next) })
              }
              aria-label={t("settings:showCreditsAndTokenTotalsInUsagePopovers")}
            />
          }
        />
      </SettingsSection>
    </>
  );

  return (
    <>
      {/* Presentation preferences belong to the controlling app, not the selected host. */}
      {!readWorkspaceFrame() ? appUsageSettings : null}
      <SettingsSectionShell
        title="settings:providerUsage"
        action={
          <Button
            size="xs"
            variant="outline"
            className="shrink-0"
            disabled={isRefreshing}
            onClick={() => refreshMutation.mutate()}
          >
            <RotateCcwIcon className={cn("size-3.5", isRefreshing && "animate-spin")} />
            {t("chat:list_refreshAriaLabel")}
          </Button>
        }
      >
        {showInitialLoading ? (
          <SettingsCard>
            <div className="px-4 py-3.5 text-ui leading-snug text-muted-foreground">
              {t("settings:loadingProviderUsage")}
            </div>
          </SettingsCard>
        ) : cards.length === 0 ? (
          <p className="px-2 text-ui text-muted-foreground">
            {usageQuery.data
              ? t("settings:noUsageDataReportedYet")
              : t("common:usageIsCurrentlyUnavailable")}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {cards.map((snapshot) => {
              const instanceId = snapshot.instanceId ?? snapshot.provider;
              const instance = providerInstances.get(instanceId);
              const accountLabel = providerUsageAccountLabel(
                snapshot,
                { label: instance?.displayName, customName: instance?.raw.displayName },
                t,
              );
              return (
                <ProviderUsageCard
                  key={instanceId}
                  snapshot={snapshot}
                  accountLabel={accountLabel}
                />
              );
            })}
          </div>
        )}

        <p className="px-2 text-ui-sm leading-relaxed text-muted-foreground">
          {t("settings:usageIsReadLocallyFromEachProviderCLIS")}
        </p>
      </SettingsSectionShell>
    </>
  );
}
