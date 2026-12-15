import { useNowMs } from "../hooks/useNowMs";
import { formatSnoozeRemainingTime } from "../lib/relativeTime";
import { formatSnoozeDeadline } from "../lib/threadSnooze";
import { useTranslation } from "~/i18n";

export function SnoozeCountdown({ snoozedUntil }: { snoozedUntil: string }) {
  const { t, formatLocale } = useTranslation();

  const nowMs = useNowMs(true, 15_000);
  return (
    <>
      {t("common:returns")} {formatSnoozeDeadline(snoozedUntil, formatLocale)} ·{" "}
      {formatSnoozeRemainingTime(snoozedUntil, nowMs, formatLocale)}
    </>
  );
}
