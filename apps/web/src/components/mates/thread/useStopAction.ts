import { useState } from "react";

import { useTranslation } from "~/i18n";

import { toastMatesError } from "../matesErrors";

export function useStopAction() {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState(false);
  const stop = (request: () => Promise<unknown> | undefined) => {
    const pending = request();
    if (!pending) return;
    setStopping(true);
    void pending
      .catch((error: unknown) => toastMatesError(t("mates:stopFailed"), error))
      .finally(() => setStopping(false));
  };
  return { stopping, stop };
}
