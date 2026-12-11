// FILE: branchFilterList.ts
// Purpose: Pure rules for the branch checklist's rows: the compact date shown next to each
//          branch and the order rows appear in.
// Layer: Git history UI helper
// Exports: formatBranchDate, formatBranchDateFull, sortBranchEntriesForHistory

import type { TimestampFormat } from "~/appSettings";
import { formatHistoryTimestamp, formatShortDateTimestamp } from "~/timestampFormat";
import { getFormatLocale } from "~/i18n";
import type { GitHistoryBranchEntry } from "./gitHistoryBranchEntries";
import { entryIsDefault } from "./gitHistoryBranchEntries";

/**
 * The branch tip's date in the same compact form the commit rows use — a short date for an
 * older tip, only a clock time for one committed today — so a branch row and a commit row
 * read alike far better than one row carrying a long calendar date. Null when git reported no
 * date: the row then shows nothing, no `—` placeholder.
 */
export function formatBranchDate(
  isoDate: string | undefined,
  timestampFormat: TimestampFormat,
  locale = getFormatLocale(),
): string | null {
  if (!isoDate) return null;
  // Validate here so an unparseable value renders nothing; the shared formatter would
  // otherwise print "Invalid Date" straight into the row.
  if (Number.isNaN(new Date(isoDate).getTime())) return null;
  return formatHistoryTimestamp(isoDate, timestampFormat, new Date(), locale);
}

/** The full calendar date for a row's hover title, or null when git reported none. */
export function formatBranchDateFull(
  isoDate: string | undefined,
  locale = getFormatLocale(),
): string | null {
  if (!isoDate) return null;
  // Validate here so an unparseable value renders nothing; the shared formatter would
  // otherwise print "Invalid Date" straight into the row.
  if (Number.isNaN(new Date(isoDate).getTime())) return null;
  return formatShortDateTimestamp(isoDate, "locale", locale);
}

/**
 * Group order for the history branch list: the checked-out branch, the default branch, then
 * branches git still sees outside the default, then ones whose state could not be read, then
 * merged branches. Merged, rebased, and squashed branches share a group because each means
 * "already in the default branch". The sort is stable, so git's recency order survives
 * inside a group.
 *
 * With `groupByMergeState` off, only the checked-out and default branches keep their place;
 * every other row uses git's recency order. A reader who thinks in "what did I touch last"
 * gets the list they expect, while those two reference rows stay findable.
 */
const HISTORY_BRANCH_GROUP = {
  current: 0,
  default: 1,
  unmerged: 2,
  unknown: 3,
  merged: 4,
} as const;

/** The single bucket below the pinned rows when merge-state grouping is off. */
const RECENT_ORDER_GROUP = 2;

function historyBranchEntryGroup(
  entry: GitHistoryBranchEntry,
  defaultBranch: string | null,
  groupByMergeState: boolean,
): number {
  if (entry.current) return HISTORY_BRANCH_GROUP.current;
  if (entryIsDefault(entry, defaultBranch)) return HISTORY_BRANCH_GROUP.default;
  if (!groupByMergeState) return RECENT_ORDER_GROUP;
  switch (entry.mergeState) {
    case "unmerged":
      return HISTORY_BRANCH_GROUP.unmerged;
    case "merged":
    case "rebase-merged":
    case "squash-merged":
      return HISTORY_BRANCH_GROUP.merged;
    default:
      return HISTORY_BRANCH_GROUP.unknown;
  }
}

/** Orders the history branch list; merge-state grouping is the default display. */
export function sortBranchEntriesForHistory(
  entries: readonly GitHistoryBranchEntry[],
  defaultBranch: string | null,
  groupByMergeState = true,
): GitHistoryBranchEntry[] {
  return entries.toSorted(
    (left, right) =>
      historyBranchEntryGroup(left, defaultBranch, groupByMergeState) -
      historyBranchEntryGroup(right, defaultBranch, groupByMergeState),
  );
}
