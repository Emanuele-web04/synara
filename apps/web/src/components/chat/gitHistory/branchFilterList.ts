// FILE: branchFilterList.ts
// Purpose: Pure rules for the filter popover's branch checklist: the local name filter,
//          the compact date shown next to each branch, and the order branches appear in.
// Layer: Git history UI helper
// Exports: branchMatchesFilter, formatBranchDate, formatBranchDateFull,
//          sortBranchesForHistory

import type { GitBranch } from "@synara/contracts";
import type { TimestampFormat } from "~/appSettings";
import { formatHistoryTimestamp, formatShortDateTimestamp } from "~/timestampFormat";
import { getFormatLocale } from "~/i18n";

/** True when the query is blank or appears in the name, case-insensitively. */
export function branchMatchesFilter(name: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle.length === 0 || name.toLowerCase().includes(needle);
}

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
 */
const HISTORY_BRANCH_GROUP = {
  current: 0,
  default: 1,
  unmerged: 2,
  unknown: 3,
  merged: 4,
} as const;

function historyBranchGroup(branch: GitBranch, defaultBranch: string | null): number {
  if (branch.current) return HISTORY_BRANCH_GROUP.current;
  const isDefault =
    branch.isDefault ||
    (defaultBranch !== null &&
      (branch.name === defaultBranch ||
        (branch.isRemote === true && branch.name.endsWith(`/${defaultBranch}`))));
  if (isDefault) return HISTORY_BRANCH_GROUP.default;
  switch (branch.mergeState) {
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

/** Orders the history branch list so the branches still in flight come first. */
export function sortBranchesForHistory(
  branches: readonly GitBranch[],
  defaultBranch: string | null,
): GitBranch[] {
  return branches.toSorted(
    (left, right) =>
      historyBranchGroup(left, defaultBranch) - historyBranchGroup(right, defaultBranch),
  );
}
