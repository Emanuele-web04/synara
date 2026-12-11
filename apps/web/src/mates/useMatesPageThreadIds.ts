// FILE: useMatesPageThreadIds.ts
// Purpose: The threads the Mates page has on screen (the selected mate's chat and the task open
//          beside it), for code that asks whether a thread is visible: the page shows them without
//          a `$threadId` route. None off the page, or where Mates is off.
// Layer: SynMate UI hooks
// Exports: useMatesPageThreadIds

import type { ThreadId } from "@synara/contracts";
import { useRouterState } from "@tanstack/react-router";
import { useMemo } from "react";

import { MATES_ON } from "../betaFeatures";
import { matesPageThreadIdsAt } from "./matesState.logic";
import { useMatesStore } from "./matesStore";

export function useMatesPageThreadIds(): readonly ThreadId[] {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const mate = useRouterState({
    select: (state) => (state.location.search as { readonly mate?: unknown }).mate,
  });
  const task = useRouterState({
    select: (state) => (state.location.search as { readonly task?: unknown }).task,
  });
  const mates = useMatesStore((store) => store.data.mates);
  return useMemo(
    () =>
      matesPageThreadIdsAt(
        { mates },
        { pathname: MATES_ON ? pathname : "", search: { mate, task } },
      ),
    [mates, mate, pathname, task],
  );
}
