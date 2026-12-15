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
