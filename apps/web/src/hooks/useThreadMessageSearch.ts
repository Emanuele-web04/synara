import {
  ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT,
  ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH,
} from "@synara/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import {
  buildSidebarSearchServerThreadMatches,
  type SidebarSearchServerThreadMatch,
} from "~/components/SidebarSearchPalette.logic";
import { readNativeApi } from "~/nativeApi";

const THREAD_SEARCH_DEBOUNCE_MS = 150;
const THREAD_SEARCH_STALE_TIME_MS = 10_000;

/** Message bodies are only loaded for recently opened threads, so message matches for the rest come from the server's persisted history. */
export function useThreadMessageSearch(
  query: string,
  enabled: boolean,
): ReadonlyMap<string, SidebarSearchServerThreadMatch> | undefined {
  const [debouncedQuery] = useDebouncedValue(query, { wait: THREAD_SEARCH_DEBOUNCE_MS });
  const { data } = useQuery({
    queryKey: ["sidebar-palette-thread-search", debouncedQuery],
    queryFn: async () => {
      const api = readNativeApi();
      if (!api) return null;
      const result = await api.orchestration.searchThreads({
        query: debouncedQuery,
        limit: ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT,
      });
      return { query: debouncedQuery, matches: result.matches };
    },
    enabled: enabled && debouncedQuery.length >= ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH,
    staleTime: THREAD_SEARCH_STALE_TIME_MS,
    placeholderData: (previous) => previous,
  });
  return useMemo(
    () =>
      query.length >= ORCHESTRATION_SEARCH_THREADS_MIN_QUERY_LENGTH
        ? buildSidebarSearchServerThreadMatches(data, query)
        : undefined,
    [data, query],
  );
}
