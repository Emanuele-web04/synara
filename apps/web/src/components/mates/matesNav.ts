// FILE: matesNav.ts
// Purpose: Moving around the Mates page: open a mate's thread (`?mate=`), open a task's thread
//          in the right pane (`?task=`, HoloBot's right-pane task thread), close it.
// Layer: SynMate UI hooks
// Exports: useOpenMate, useOpenTask

import type { Mate, ThreadId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";

import { matesPageSearch } from "~/mates/matesNotifications.logic";

import { useOptionalSidebar } from "../ui/sidebar";

/** Opens `mate`'s thread (SynMate's is the page without `?mate`). */
export function useOpenMate() {
  const navigate = useNavigate();
  const setOpenMobile = useOptionalSidebar()?.setOpenMobile;
  return useCallback(
    (mate: Pick<Mate, "id" | "kind">) => {
      setOpenMobile?.(false);
      void navigate({ to: "/mates", search: matesPageSearch(mate) });
    },
    [navigate, setOpenMobile],
  );
}

/** Opens a task's own thread in the right pane, or closes it (null). */
export function useOpenTask() {
  const navigate = useNavigate();
  return useCallback(
    (threadId: ThreadId | null) =>
      void navigate({
        to: "/mates",
        search: (previous: { readonly mate?: string; readonly task?: string }) => ({
          ...(previous.mate ? { mate: previous.mate } : {}),
          ...(threadId ? { task: threadId } : {}),
        }),
      }),
    [navigate],
  );
}
