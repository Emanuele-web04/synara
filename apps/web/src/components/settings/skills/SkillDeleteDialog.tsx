// FILE: SkillDeleteDialog.tsx
// Purpose: Confirm moving a skill folder to Synara's app-managed trash.
// Layer: Settings UI components

import { skillMutationErrorMessage } from "~/lib/skillsReactQuery";
import { useEffect, useState } from "react";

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
  readonly entry: SkillManagerEntry | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDelete: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = props.entry?.actionCopy?.directory ?? props.entry?.actionCopy?.path ?? "";

  // The dialog stays mounted between rows; a failure from the last delete must
  // not greet the next one.
  useEffect(() => {
    if (props.open) setError(null);
  }, [props.open, props.entry?.key]);

  const confirm = async () => {
    setDeleting(true);
    setError(null);
    try {
      await props.onDelete();
      props.onOpenChange(false);
    } catch (cause) {
      setError(skillMutationErrorMessage(cause));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("settings:skillsManager_deleteTitle", {
              name: props.entry?.displayName ?? "",
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>{t("settings:skillsManager_deleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-3 px-4 pb-2">
          <code className="block break-all rounded-lg border border-border bg-[var(--color-background-elevated-primary-opaque)] p-3 font-mono text-ui-sm text-muted-foreground">
            {path}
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
