import { useMemo } from "react";

import { inferCheckpointTurnCountByTurnId } from "../session-logic";
import type { Thread } from "../types";

const EMPTY_TURN_DIFF_SUMMARIES: Thread["turnDiffSummaries"] = [];

export function useTurnDiffSummaries(activeThread: Thread | undefined) {
  const turnDiffSummaries = activeThread
    ? activeThread.turnDiffSummaries
    : EMPTY_TURN_DIFF_SUMMARIES;

  // Memoized: the inference copies and sorts every summary into a fresh object, which invalidated ChatView memos on each streamed flush.
  const inferredCheckpointTurnCountByTurnId = useMemo(
    () => inferCheckpointTurnCountByTurnId(turnDiffSummaries),
    [turnDiffSummaries],
  );

  return { turnDiffSummaries, inferredCheckpointTurnCountByTurnId };
}
