// FILE: useMateStatusLine.ts
// Purpose: The one status line under a mate's name (HoloBot's row): what waits on the user,
//          how many tasks run, paused, or the mate's role when it is idle.
// Layer: SynMate UI hook
// Exports: useMateStatusLine

import type { Mate, HubWorkItem } from "@synara/contracts";
import { useCallback } from "react";

import { useTranslation } from "~/i18n";

const ACTIVE_STATES = new Set(["queued", "starting", "working"]);

export function useMateStatusLine() {
  const { t } = useTranslation();
  return useCallback(
    (mate: Mate, tasks: readonly HubWorkItem[]): string => {
      if (mate.status === "paused") return t("mates:status_paused");
      if (mate.status === "waiting") return t("mates:status_waiting");
      const running = tasks.filter((task) => ACTIVE_STATES.has(task.state)).length;
      if (mate.status === "working") {
        return running > 0
          ? t("mates:status_workingTasks", { count: running })
          : t("mates:status_working");
      }
      return mate.role || t("mates:status_idle");
    },
    [t],
  );
}
