import { useMemo, useRef, type RefObject } from "react";

import {
  computeStableMessagesTimelineRows,
  deriveMessagesTimelineRowsIncremental,
  type MessagesTimelineRow,
  type MessagesTimelineRowsCache,
  type MessagesTimelineRowsInput,
  type StableMessagesTimelineRowsState,
} from "./MessagesTimeline.logic";

export function useTimelineRows(
  input: MessagesTimelineRowsInput,
  scopeKey: string | undefined,
): MessagesTimelineRow[] {
  const rowsCacheRef = useRef<TimelineRowsCache>({
    derivation: null,
    stable: { byId: new Map<string, MessagesTimelineRow>(), result: [] },
  });

  return useMemo(() => reconcileTimelineRows(rowsCacheRef, input, scopeKey), [input, scopeKey]);
}

type TimelineRowsCache = {
  derivation: MessagesTimelineRowsCache | null;
  stable: StableMessagesTimelineRowsState;
};

// The caches read and rewrite their ref during the memo, which React Compiler rejects; a module helper (not compiled) holds that.
function reconcileTimelineRows(
  rowsCacheRef: RefObject<TimelineRowsCache>,
  input: MessagesTimelineRowsInput,
  scopeKey: string | undefined,
): MessagesTimelineRow[] {
  const cache = rowsCacheRef.current;
  const derivation = deriveMessagesTimelineRowsIncremental(input, cache.derivation, scopeKey);
  const stable = computeStableMessagesTimelineRows(derivation.rows, cache.stable);
  cache.derivation = derivation.cache;
  cache.stable = stable;
  return stable.result;
}
