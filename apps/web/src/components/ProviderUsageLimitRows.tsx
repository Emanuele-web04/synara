// Shared quota breakdown for settings, the sidebar and composer popovers.
import { useAppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";
import type { ProviderUsageDisplayRow } from "~/lib/providerUsageDisplay";
import { formatRateLimitRemainingPercent, rateLimitWindowDisplayLabel } from "~/lib/rateLimits";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import { UsageProgressTrack } from "./UsageProgressTrack";

export type ProviderUsageLimitRowsSurface = "settings" | "popover";

export function ProviderUsageLimitRows({
  rows,
  surface,
}: {
  rows: ReadonlyArray<ProviderUsageDisplayRow>;
  surface: ProviderUsageLimitRowsSurface;
}) {
  const { t, formatLocale } = useTranslation();
  const { settings } = useAppSettings();
  if (rows.length === 0) return null;
  const used = settings.usageDisplay === "used";
  const compact = surface === "popover";
  const now = new Date();

  return (
    <div className={compact ? "space-y-3 text-ui-sm" : "space-y-4 text-ui"}>
      {rows.map((row) => {
        const label = rateLimitWindowDisplayLabel(row.label, t);
        const percent = used ? 100 - row.remainingPercent : row.remainingPercent;
        const value = used
          ? t("chat:usageLimit_used", { usage: formatRateLimitRemainingPercent(percent) })
          : row.leftText;
        const exhausted = row.remainingPercent === 0;

        return (
          <div key={row.id} className="space-y-1.5 leading-snug tabular-nums">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="min-w-0 font-medium wrap-anywhere">{label}</span>
              <span className="ms-auto whitespace-nowrap">{value}</span>
            </div>
            <UsageProgressTrack
              label={
                used
                  ? t("chat:usageLimit_used", { usage: label })
                  : t("settings:usageRemaining", { window: label })
              }
              remainingPercent={percent}
              valueText={value}
              className="h-1 bg-foreground/10"
              fillClassName="bg-foreground/70 transition-none"
            />
            {exhausted || row.resetText ? (
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-ui-sm text-muted-foreground">
                {exhausted ? (
                  <span className="font-medium text-foreground">{t("common:usageExhausted")}</span>
                ) : null}
                {row.resetText && row.resetsAt ? (
                  <time dateTime={row.resetsAt}>
                    {row.resetText} ·{" "}
                    {formatDayAwareTimestamp(
                      row.resetsAt,
                      settings.timestampFormat,
                      now,
                      formatLocale,
                    )}
                  </time>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
