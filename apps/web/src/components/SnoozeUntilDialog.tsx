import { parseFutureDateTimeLocalValue, toDateTimeLocalValue } from "../lib/threadSnooze";
import { RenameDialog } from "./RenameDialog";
import { useTranslation } from "~/i18n";

// Reads the clock outside render-pure code; open is an argument so each open recomputes "an hour from now".
function initialSnoozeValue(currentSnoozedUntil: string | null, _open: boolean): string {
  return toDateTimeLocalValue(
    currentSnoozedUntil !== null
      ? new Date(currentSnoozedUntil)
      : new Date(Date.now() + 60 * 60_000),
  );
}

export function SnoozeUntilDialog({
  open,
  currentSnoozedUntil,
  onOpenChange,
  onSnooze,
}: {
  open: boolean;
  currentSnoozedUntil: string | null;
  onOpenChange: (open: boolean) => void;
  onSnooze: (deadline: Date) => void;
}) {
  const { t } = useTranslation();

  const initialValue = initialSnoozeValue(currentSnoozedUntil, open);
  return (
    <RenameDialog
      open={open}
      title={t("common:snoozeUntil")}
      description={t("common:theChatReturnsWithAReminderAtThisTime")}
      initialValue={initialValue}
      inputType="datetime-local"
      saveLabel={t("workspace:snooze")}
      isValueValid={(value) => parseFutureDateTimeLocalValue(value, Date.now()) !== null}
      onOpenChange={onOpenChange}
      onSave={(value) => {
        const deadline = parseFutureDateTimeLocalValue(value, Date.now());
        if (deadline) onSnooze(deadline);
      }}
    />
  );
}
