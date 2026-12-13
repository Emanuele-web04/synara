// FILE: RenameDialog.tsx
// Purpose: Shared single-field dialog for thread/project rename and snooze date entry.
// Layer: Shared UI component
// Exports: RenameDialog

import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { useTranslation } from "~/i18n";

export interface RenameDialogProps {
  children?: React.ReactNode;
  open: boolean;
  title: string;
  description?: string | undefined;
  initialValue: string;
  /** Projects pass empty names to clear the local alias and fall back to folder name. */
  allowEmpty?: boolean | undefined;
  placeholder?: string | undefined;
  maxLength?: number | undefined;
  saveLabel?: string | undefined;
  /** Snooze reuses this dialog with a native date-time field. */
  inputType?: "text" | "datetime-local" | undefined;
  /** Extra gate on Save beyond the empty check, e.g. a date in the future. */
  isValueValid?: ((value: string) => boolean) | undefined;
  onOpenChange: (open: boolean) => void;
  onSave: (next: string) => Promise<void> | void;
}

/**
 * Minimal centered rename dialog with a single text field and Cancel/Save
 * actions. Shared by chat-thread and project rename so both flows look and
 * behave identically instead of one being an inline input.
 */
export function RenameDialog({
  open,
  title,
  description,
  initialValue,
  allowEmpty: allowEmptyProp,
  placeholder,
  maxLength,
  saveLabel: saveLabelProp,
  inputType,
  isValueValid,
  onOpenChange,
  children,
  onSave,
}: RenameDialogProps) {
  const { t } = useTranslation();

  const allowEmpty = allowEmptyProp ?? false;
  const saveLabel = saveLabelProp ?? t("computer:form_save");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {/* Field state lives below DialogPopup, which unmounts its children
            after the close transition — each open seeds a fresh value from
            initialValue without a reset effect. */}
        <RenameDialogForm
          inputLabel={title}
          initialValue={initialValue}
          allowEmpty={allowEmpty}
          placeholder={placeholder}
          maxLength={maxLength}
          saveLabel={saveLabel}
          inputType={inputType ?? "text"}
          isValueValid={isValueValid}
          onOpenChange={onOpenChange}
          onSave={onSave}
        >
          {children}
        </RenameDialogForm>
      </DialogPopup>
    </Dialog>
  );
}

function RenameDialogForm({
  inputLabel,
  initialValue,
  allowEmpty,
  placeholder,
  maxLength,
  saveLabel,
  inputType,
  isValueValid,
  onOpenChange,
  children,
  onSave,
}: {
  children?: React.ReactNode;
  inputLabel: string;
  initialValue: string;
  allowEmpty: boolean;
  placeholder: string | undefined;
  maxLength: number | undefined;
  saveLabel: string;
  inputType: "text" | "datetime-local";
  isValueValid: ((value: string) => boolean) | undefined;
  onOpenChange: (open: boolean) => void;
  onSave: (value: string) => Promise<void> | void;
}) {
  const { t } = useTranslation();

  const [value, setValue] = useState(initialValue);
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);

  const trimmed = value.trim();
  const canSave =
    (allowEmpty || trimmed.length > 0) && (isValueValid?.(trimmed) ?? true) && !isSaving;

  const handleSubmit = async () => {
    if (!canSave) return;
    setIsSaving(true);
    try {
      await onSave(trimmed);
      onOpenChange(false);
    } catch {
      setIsSaving(false);
    }
  };

  return (
    <>
      <DialogPanel>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <Input
            ref={inputRef}
            aria-label={inputLabel}
            type={inputType}
            size="lg"
            value={value}
            placeholder={placeholder}
            maxLength={maxLength}
            disabled={isSaving}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onOpenChange(false);
              }
            }}
          />
          {children}
        </form>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={isSaving}>
          {t("common:form_cancel")}
        </Button>
        <Button size="sm" onClick={() => void handleSubmit()} disabled={!canSave}>
          {isSaving ? t("common:saving2") : saveLabel}
        </Button>
      </DialogFooter>
    </>
  );
}
