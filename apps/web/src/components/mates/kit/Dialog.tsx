// FILE: Dialog.tsx
// Purpose: SynMate's dialogs in Synara's own dialog chrome (ui/dialog, ui/alert-dialog): the rest
//          of the window is inert and focus stays inside, and Synara's menus open over it. Esc,
//          a click on the scrim and the close button close it only when `closable`; on a
//          phone-width window it is ui/dialog's bottom sheet. The popup carries `.hb`, so the
//          kit's tokens reach its content through the portal.
//          AlertDialog: a question before something that cannot be taken back.
// Layer: SynMate kit
// Exports: Dialog, AlertDialog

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
  /** Asked to close (Esc, the scrim, the close button): the owner sets `open` false. */
  readonly onClose: () => void;
  readonly title?: ReactNode;
  /** Esc, the scrim and the close button close it (default true). */
  readonly closable?: boolean;
  /** The close button in the corner (default: when closable). */
  readonly closeButton?: boolean;
  /** ui/dialog's wider card. */
  readonly wide?: boolean;
  /** Buttons, right-aligned under the body. */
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

/** A title, one or two lines, Cancel and the answer (primary, or danger for a removal). Cancel
 * has the focus, so Enter right after it opens does not confirm. */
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
          <CapsuleButton kind={danger ? "danger" : "primary"} disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </CapsuleButton>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialogRoot>
  );
}
