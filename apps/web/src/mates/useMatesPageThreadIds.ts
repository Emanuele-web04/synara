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
