import type { ReactNode } from "react";

import {
  AlertDialog as AlertDialogRoot,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import {
  Dialog as DialogRoot,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

import { CapsuleButton } from "./controls";

interface DialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title?: ReactNode;
  readonly closable?: boolean;
  readonly closeButton?: boolean;
  readonly wide?: boolean;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  closable = true,
  closeButton = closable,
  wide,
  footer,
  children,
}: DialogProps) {
  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next && closable) onClose();
      }}
      disablePointerDismissal={!closable}
    >
      <DialogPopup className={cn("hb hb-dialog", wide && "max-w-xl")} showCloseButton={closeButton}>
        {title ? (
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
        ) : null}
        <DialogPanel className="flex flex-col gap-3 text-ui leading-normal">{children}</DialogPanel>
        {footer ? <DialogFooter>{footer}</DialogFooter> : null}
      </DialogPopup>
    </DialogRoot>
  );
}

/** Cancel has the focus, so pressing Enter right after the dialog opens does not confirm. */
export function AlertDialog({
  open,
  title,
  message,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly title: ReactNode;
  readonly message?: ReactNode;
  readonly confirmLabel: string;
  readonly danger?: boolean;
  readonly busy?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <AlertDialogPopup className="hb">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {message ? <AlertDialogDescription>{message}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <CapsuleButton kind="normal" autoFocus disabled={busy} onClick={onCancel}>
            {t("common:form_cancel")}
          </CapsuleButton>
          <CapsuleButton kind={danger ? "danger" : "primary"} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </CapsuleButton>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialogRoot>
  );
}
