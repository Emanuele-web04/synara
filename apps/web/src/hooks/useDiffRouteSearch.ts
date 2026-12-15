import { useSearch } from "@tanstack/react-router";

import {
  diffRouteSearchEquals,
  type DiffRouteSearch,
  parseDiffRouteSearch,
} from "../diffRouteSearch";

function createStableDiffRouteSearchSelector() {
  let previous: DiffRouteSearch | null = null;
  return (search: Record<string, unknown>): DiffRouteSearch => {
    const next = parseDiffRouteSearch(search);
    if (previous && diffRouteSearchEquals(previous, next)) {
      return previous;
    }
    previous = next;
    return next;
  };
}

const selectStableDiffRouteSearch = createStableDiffRouteSearchSelector();

// parseDiffRouteSearch returns a new object; keep one stable selector since TanStack structural sharing fails on the Effect-branded TurnId.
export function useDiffRouteSearch() {
  return useSearch({
    strict: false,
    select: selectStableDiffRouteSearch,
  });
}
