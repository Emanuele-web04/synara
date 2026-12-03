// FILE: branchFilterList.ts
// Purpose: Pure rules for the filter popover's branch checklist: the local name filter
//          and the compact date shown next to each branch.
// Layer: Git history UI helper
// Exports: branchMatchesFilter, formatBranchDate, formatBranchDateFull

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
