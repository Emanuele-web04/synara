import {
  DEFAULT_SERVER_SETTINGS_VIEW,
  type ProviderKind,
  type ServerProviderUsageSnapshot,
} from "@synara/contracts";
import { deriveProviderInstances } from "@synara/shared/providerInstances";
import { useQuery } from "@tanstack/react-query";

import { useAppSettings } from "~/appSettings";
import { resolveAccountUsage, useUsageWindowClock } from "~/hooks/useProviderUsageSummary";
import { useTranslation } from "~/i18n";
import { localizedProviderUsageNeedsAuthDetail } from "~/lib/providerUsageDisplay";
import { formatRateLimitRemainingPercent } from "~/lib/rateLimits";
import { formatRateLimitMessage, type RateLimitStatus } from "~/lib/rateLimitStatus";
import {
  serverAllProviderUsageQueryOptions,
  serverSettingsQueryOptions,
} from "~/lib/serverReactQuery";
import { cn } from "~/lib/utils";
import {
  getRailUsageAccounts,
  railUsageState,
  resolveRailUsageAccounts,
  type RailUsageAccount,
} from "./AppRailUsage.logic";
import { ProviderAccountDot } from "./ProviderAccountMark";
import { ProviderIcon } from "./ProviderIcon";
import { ProviderUsagePanelContent } from "./ProviderUsagePanelContent";
import {
  ENVIRONMENT_ROW_CLASS_NAME,
  EnvironmentLabeledSection,
} from "./chat/environment/EnvironmentRow";
import { resolveEnvironmentProviderUsageSummary } from "./chat/environment/EnvironmentUsageSection.logic";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { Button } from "./ui/button";

type UsageProps = {
  location: "composer" | "sidebar" | "environment";
  provider?: ProviderKind | null | undefined;
  instanceId?: string | null | undefined;
  model?: string | null | undefined;
  rateLimitStatus?: RateLimitStatus | null | undefined;
  onOpenUsageSettings?: (() => void) | undefined;
  deferUsage?: boolean | undefined;
};

export function UsageIndicator(props: UsageProps) {
  const { settings } = useAppSettings();
  if (settings.usageLocation !== props.location) return null;
  return <VisibleUsage {...props} />;
}

function VisibleUsage(props: UsageProps) {
  const { settings } = useAppSettings();
  const { t, formatLocale } = useTranslation();
  const server = useQuery(serverSettingsQueryOptions());
  const available = getRailUsageAccounts(
    deriveProviderInstances(server.data ?? DEFAULT_SERVER_SETTINGS_VIEW),
    settings.disabledProviders,
    t,
  );
  const matches = ({ instance }: RailUsageAccount) =>
    instance.driver === props.provider &&
    instance.instanceId === (props.instanceId ?? props.provider);
  const selected = settings.usageScope === "selected";
  const accounts = selected
    ? resolveRailUsageAccounts(
        settings.railUsageInstanceIds ?? settings.railUsageProviders,
        available,
      )
    : available.filter(matches);
  const other = useQuery(
    serverAllProviderUsageQueryOptions({
      enabled:
        !props.deferUsage && accounts.some(({ instance }) => instance.driver !== "antigravity"),
      scope: "other",
    }),
  );
  const antigravity = useQuery(
    serverAllProviderUsageQueryOptions({
      enabled:
        !props.deferUsage && accounts.some(({ instance }) => instance.driver === "antigravity"),
      scope: "antigravity",
    }),
  );
  const nowMs = useUsageWindowClock([...(other.data ?? []), ...(antigravity.data ?? [])]);
  if (!accounts.length) return null;
  const readings = accounts.map((account) => {
    const { driver: provider, instanceId } = account.instance;
    const query = provider === "antigravity" ? antigravity : other;
    const snapshot = query.data?.find(
      (s) => s.provider === provider && (s.instanceId ?? s.provider) === instanceId,
    );
    const active = matches(account);
    const { summary, overview } = resolveAccountUsage(
      provider,
      snapshot,
      t,
      nowMs,
      active ? (props.model ?? undefined) : undefined,
    );
    const warning =
      active && props.rateLimitStatus
        ? formatRateLimitMessage(props.rateLimitStatus, t, formatLocale)
        : null;
    return {
      account,
      snapshot,
      summary,
      overview,
      active,
      warning,
      loading: query.isPending,
      error: query.isError,
    };
  });
  // Multiple selected accounts share one composer slot. Never combine their quotas.
  if (props.location === "composer") {
    const primary = readings.find((r) => r.active) ?? readings[0]!;
    return (
      <UsageButton
        {...props}
        reading={primary}
        details={[primary, ...readings.filter((r) => r !== primary)]}
        showProvider={selected}
      />
    );
  }
  const buttons = readings.map((reading) => (
    <UsageButton
      {...props}
      key={reading.account.instance.instanceId}
      reading={reading}
      details={[reading]}
      showProvider
    />
  ));
  return props.location === "environment" ? (
    <EnvironmentLabeledSection label={t("chat:general_usage")}>{buttons}</EnvironmentLabeledSection>
  ) : (
    <>{buttons}</>
  );
}

type Reading = ReturnType<typeof resolveAccountUsage> & {
  account: RailUsageAccount;
  snapshot: ServerProviderUsageSnapshot | undefined;
  active: boolean;
  warning: string | null;
  loading: boolean;
  error: boolean;
};

function UsageButton({
  location,
  reading,
  details,
  showProvider,
  onOpenUsageSettings,
}: UsageProps & {
  reading: Reading;
  details: Reading[];
  showProvider: boolean;
}) {
  const { settings } = useAppSettings();
  const { t } = useTranslation();
  const { account, overview, snapshot, summary, warning } = reading;
  const sidebar = location === "sidebar";
  const environment = location === "environment";
  const stale = overview.stale || (reading.error && !!snapshot);
  const remaining = overview.primaryRow?.remainingPercent;
  const used = settings.usageDisplay === "used";
  const percent = remaining === undefined ? undefined : used ? 100 - remaining : remaining;
  const value =
    percent !== undefined
      ? formatRateLimitRemainingPercent(percent)
      : overview.kind === "unlimited"
        ? "∞"
        : (overview.balanceLine?.value ?? "—");
  const status = resolveEnvironmentProviderUsageSummary(
    {
      providerName: account.label,
      rows: overview.applicable,
      snapshot,
      hasUsageLines: summary.usageLines.length > 0,
    },
    t,
  );
  const label =
    warning ??
    (overview.kind === "unlimited"
      ? t("common:usageUnlimited")
      : percent !== undefined && used
        ? t("chat:usageLimit_used", { usage: value })
        : overview.balanceLine && percent === undefined
          ? overview.balanceLine.label + " " + value
          : reading.error && !snapshot
            ? t("common:usageIsCurrentlyUnavailable")
            : null);
  const aria = label
    ? t("settings:usageProviderSummary", { provider: account.label, summary: label })
    : status.ariaLabel;
  const state = railUsageState(remaining);
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label={stale ? aria + ", " + t("common:usageStale") : aria}
        aria-busy={reading.loading}
        data-usage-state={state}
        className={cn(
          "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-ui-sm tabular-nums text-foreground hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-ring",
          sidebar
            ? "min-h-10 w-11 flex-col gap-0.5 py-1"
            : environment
              ? ENVIRONMENT_ROW_CLASS_NAME
              : "min-h-8 min-w-8 px-1.5 pointer-coarse:min-h-11",
          state === "exhausted" && !stale && "font-semibold",
          sidebar && state === "low" && !stale && "text-amber-700 dark:text-amber-300",
        )}
      >
        {showProvider && (
          <span className="relative shrink-0">
            <ProviderIcon provider={account.instance.driver} className="size-4" />
            <ProviderAccountDot
              accentColor={account.instance.raw.accentColor}
              always={account.dotted}
              className="absolute -right-1 -bottom-0.5"
            />
          </span>
        )}
        {environment && <span className="min-w-0 flex-1 truncate text-left">{account.label}</span>}
        {percent !== undefined && settings.usageAppearance !== "percentage" && (
          <span
            aria-hidden
            data-usage-meter=""
            className="relative h-1.5 w-8 overflow-hidden rounded-sm bg-foreground/15 [mask-image:repeating-linear-gradient(to_right,black_0_calc(25%_-_1px),transparent_calc(25%_-_1px)_25%)]"
          >
            <span
              data-usage-fill=""
              className="block h-full bg-current"
              style={{ width: percent + "%" }}
            />
          </span>
        )}
        {(percent === undefined ||
          settings.usageAppearance !== "bars" ||
          state === "exhausted" ||
          stale) && (
          <span className={cn("truncate", sidebar ? "max-w-full" : "max-w-24")}>
            {stale && value !== "—" ? "~" : ""}
            {value}
          </span>
        )}
        {environment && warning && <span className="min-w-0 text-ui-sm">{warning}</span>}
      </PopoverTrigger>
      <PopoverPopup
        side={sidebar ? "right" : "top"}
        align={environment ? "start" : "end"}
        className="w-80 max-w-[calc(100vw-1rem)]"
      >
        <PopoverTitle className="sr-only">{t("chat:general_usage")}</PopoverTitle>
        <div className="space-y-5">
          {details.map((item) => (
            <UsageBreakdown key={item.account.instance.instanceId} reading={item} />
          ))}
          {onOpenUsageSettings && (
            <Button variant="ghost" size="sm" onClick={onOpenUsageSettings}>
              {t("workspace:searchPalette_usageSettings")}
            </Button>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function UsageBreakdown({ reading }: { reading: Reading }) {
  const { t } = useTranslation();
  const { account, snapshot, summary, overview, loading, error } = reading;
  const provider = account.instance.driver;
  const stale = overview.stale || (error && !!snapshot);
  const emptyMessage =
    (overview.kind === "unlimited" ? t("common:usageUnlimited") : undefined) ??
    snapshot?.detail ??
    (snapshot?.status === "needs-auth"
      ? localizedProviderUsageNeedsAuthDetail(provider, t)
      : snapshot?.status === "unsupported"
        ? t("common:liveUsageIsNotAvailableForThisProviderConfiguration")
        : error || snapshot?.status === "error"
          ? t("common:usageIsCurrentlyUnavailable")
          : t("settings:usageNoData"));
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2 text-ui font-medium">
        <ProviderIcon provider={provider} className="size-4 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{account.label}</span>
      </div>
      {stale && <p className="text-ui-sm text-muted-foreground">{t("common:usageStale")}</p>}
      <ProviderUsagePanelContent
        provider={provider}
        rows={overview.rows}
        rateLimits={summary.rateLimits}
        usageLines={summary.usageLines}
        notice={summary.usageNotice}
        isLoading={loading}
        emptyMessage={emptyMessage}
        resetCredits={summary.resetCredits}
        resetCreditsSurface="popover"
        showTitle={false}
        showLearnMore={false}
      />
    </section>
  );
}
