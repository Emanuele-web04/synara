import { useTranslation } from "~/i18n";

export const ComposerAutomationSetupBanner = function ComposerAutomationSetupBanner({
  onCancel,
}: {
  onCancel: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-4 sm:px-6 sm:pt-4.5 sm:pb-5">
      <span className="text-ui-sm font-semibold text-[var(--color-text-foreground-tertiary)]">
        {t("automation:composerAutomation_settingUp")}
      </span>
      <button
        type="button"
        aria-label={t("automation:composerAutomation_cancelSetup")}
        onClick={onCancel}
        className="rounded-full border border-[color:var(--color-border-light)] px-3 py-1.5 text-ui leading-snug font-medium text-muted-foreground transition-colors duration-150 hover:bg-[var(--color-background-button-secondary-hover)] hover:text-[var(--color-text-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-border)]"
      >
        {t("common:form_cancel")}
      </button>
    </div>
  );
};
