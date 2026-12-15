import { ComputerActionCard } from "./ComputerActionCard";
import { useTranslation } from "~/i18n";

export function ComputerControlDeniedCard({
  computerControlEnabled,
  textFontSizePx,
  metaFontSizePx,
  onEnable,
}: {
  readonly computerControlEnabled?: boolean;
  readonly textFontSizePx?: number;
  readonly metaFontSizePx?: number;
  readonly onEnable?: () => void;
}) {
  const { t } = useTranslation();

  const enabled = computerControlEnabled === true;
  return (
    <ComputerActionCard
      tone={enabled ? "success" : "warning"}
      title={
        enabled ? t("computer:computerControlIsOnForThisChat") : t("computer:computerControlIsOff")
      }
      textFontSizePx={textFontSizePx}
      metaFontSizePx={metaFontSizePx}
      action={onEnable && !enabled ? { label: t("computer:enable"), onClick: onEnable } : undefined}
    >
      <p>
        {enabled
          ? t("computer:queuedDesktopTurnsStayCancelledSendAFreshMessage")
          : t("computer:turnItOnInSettingsToLetTheAgent")}
      </p>
    </ComputerActionCard>
  );
}
