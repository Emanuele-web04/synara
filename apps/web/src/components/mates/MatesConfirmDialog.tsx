// FILE: MatesConfirmDialog.tsx
// Purpose: SynMate's one confirmation for Stop all and Remove (the kit's AlertDialog), whichever
//          surface asked: the sidebar's foot, a mate's menu, the mate sheet or the desktop app
//          menu. It shows the question kept in matesActions.ts; after a removal it leaves the
//          removed mate's chat for SynMate's. Mounted once per window: by MatesDesktopBridge at
//          the app root, or by the mate sheet's host inside a workspace frame (no bridge there).
// Layer: SynMate UI
// Exports: MatesConfirmDialog

import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { useTranslation } from "~/i18n";
import {
  cancelMatesConfirm,
  confirmMatesAction,
  useMatesConfirm,
  type MatesConfirmRequest,
} from "~/mates/matesActions";

import { AlertDialog } from "./kit/Dialog";

export function MatesConfirmDialog() {
  const { t } = useTranslation();
  const router = useRouter();
  const request = useMatesConfirm((store) => store.request);
  const busy = useMatesConfirm((store) => store.busy);
  // The last question keeps its words while the dialog closes.
  const [shown, setShown] = useState<MatesConfirmRequest | null>(request);
  if (request !== null && request !== shown) setShown(request);

  const confirm = () => {
    void confirmMatesAction().then((removedId) => {
      if (removedId === null) return;
      // Its chat was open: SynMate's takes its place.
      const { pathname, search } = router.state.location;
      if (pathname === "/mates" && (search as { readonly mate?: string }).mate === removedId) {
        void router.navigate({ to: "/mates", search: {} });
      }
    });
  };

  const removing = shown?.kind === "remove" ? shown.mate : null;
  return (
    <AlertDialog
      open={request !== null}
      title={
        removing ? t("matesEditor:removeTitle", { value0: removing.name }) : t("mates:stopAllTitle")
      }
      message={removing ? t("matesEditor:removeMessage") : t("mates:stopAllDescription")}
      confirmLabel={removing ? t("matesEditor:remove") : t("mates:stopAll")}
      danger
      busy={busy}
      onConfirm={confirm}
      onCancel={cancelMatesConfirm}
    />
  );
}
