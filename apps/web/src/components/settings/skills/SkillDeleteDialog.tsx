// FILE: SkillDeleteDialog.tsx
// Purpose: Confirm moving a skill folder to Synara's app-managed trash.
// Layer: Settings UI components

import { useSkillSubmission } from "~/lib/skillsReactQuery";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import type { SkillManagerEntry } from "../skillsSettingsModel";
import { useTranslation } from "~/i18n";

export function SkillDeleteDialog(props: {
  readonly entry: SkillManagerEntry;
  readonly onClose: () => void;
  readonly onDelete: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { saving: deleting, error, submit } = useSkillSubmission();
  const copy = props.entry.actionCopy;
  const confirm = () =>
    submit(async () => {
      await props.onDelete();
      props.onClose();
    });

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !deleting) props.onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("settings:skillsManager_deleteTitle", { name: props.entry.displayName })}
          </AlertDialogTitle>
          <AlertDialogDescription>{t("settings:skillsManager_deleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-3 px-4 pb-2">
          <code className="block break-all rounded-lg border border-border bg-[var(--color-background-elevated-primary-opaque)] p-3 font-mono text-ui-sm text-muted-foreground">
            {copy?.directory ?? copy?.path}
          </code>
          <p className="text-ui-sm text-muted-foreground">
            {t("settings:skillsManager_deleteHint")}
          </p>
          {error ? <p className="text-ui-sm text-destructive">{error}</p> : null}
        </div>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
            {t("common:form_cancel")}
          </AlertDialogClose>
          <Button variant="destructive" onClick={confirm} disabled={deleting}>
            {deleting
              ? t("settings:skillsManager_deleting")
              : t("settings:skillsManager_deleteConfirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
