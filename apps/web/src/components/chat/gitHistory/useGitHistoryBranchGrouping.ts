// FILE: useGitHistoryBranchGrouping.ts
// Purpose: Persist whether the branch list groups unmerged rows first or follows git's
//          recency order with only the current and default branches pinned.
// Layer: Git history UI hook
// Exports: GIT_HISTORY_GROUP_BY_MERGE_STATE_STORAGE_KEY, useGitHistoryBranchGrouping

import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";

/**
 * Global, not per repository: this is a reading preference, not repository state. The
 * branch selection stays per repository because what you walk belongs to that repository.
 */
export const GIT_HISTORY_GROUP_BY_MERGE_STATE_STORAGE_KEY =
  "synara:git-history:group-by-merge-state:v1";

/** True when the list groups unmerged branches first; the default reading order. */
export function useGitHistoryBranchGrouping(): [boolean, (value: boolean) => void] {
  return useLocalStorage(GIT_HISTORY_GROUP_BY_MERGE_STATE_STORAGE_KEY, true, Schema.Boolean);
}
