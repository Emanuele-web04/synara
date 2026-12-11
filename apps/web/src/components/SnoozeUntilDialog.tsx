// FILE: SnoozeUntilDialog.tsx
// Purpose: Custom snooze date-time entry, shared by the sidebar menu and the in-chat notice.
// Layer: Shared UI component
// Exports: SnoozeUntilDialog

import { parseFutureDateTimeLocalValue, toDateTimeLocalValue } from "../lib/threadSnooze";
import { RenameDialog } from "./RenameDialog";
import { useTranslation } from "~/i18n";

// Reads the clock outside render-pure code. `open` is part of the arguments so
// a memoized result is recomputed on every open: the form below seeds its
// field once per open, and "an hour from now" must be measured at that moment.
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
