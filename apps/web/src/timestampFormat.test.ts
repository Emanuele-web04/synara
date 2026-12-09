import { describe, expect, it } from "vitest";

import {
  calendarDayOf,
  formatDayAwareTimestamp,
  formatHistoryTimestamp,
  formatShortTimestamp,
} from "./timestampFormat";

// Build ISO strings from local wall-clock components so expectations are
// stable regardless of the timezone the test runner uses.
function localIso(
  year: number,
  monthIndex: number,
  day: number,
  hours: number,
  minutes: number,
): string {
  return new Date(year, monthIndex, day, hours, minutes).toISOString();
}

describe("formatDayAwareTimestamp", () => {
  const now = new Date(2026, 2, 17, 23, 0); // Tuesday, March 17 2026, 23:00 local

  it("shows only the clock time for same-day messages", () => {
    const isoDate = localIso(2026, 2, 17, 9, 5);
    expect(formatDayAwareTimestamp(isoDate, "24-hour", now)).toBe(
      formatShortTimestamp(isoDate, "24-hour"),
    );
  });

  it("prefixes the weekday name for messages from earlier this week", () => {
    const isoDate = localIso(2026, 2, 16, 23, 59); // Monday, one calendar day earlier
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(
      new Date(isoDate),
    );
    expect(formatDayAwareTimestamp(isoDate, "24-hour", now)).toBe(
      `${weekday} ${formatShortTimestamp(isoDate, "24-hour")}`,
    );
  });

  it("names today and yesterday when given their labels, and keeps the weekday before that", () => {
    const relativeDay = {
      today: (time: string) => `Today ${time}`,
      yesterday: (time: string) => `Yesterday ${time}`,
    };
    const today = localIso(2026, 2, 17, 9, 5);
    const yesterday = localIso(2026, 2, 16, 23, 59);
    const older = localIso(2026, 2, 15, 8, 0);
    expect(formatDayAwareTimestamp(today, "24-hour", now, undefined, relativeDay)).toBe(
      `Today ${formatShortTimestamp(today, "24-hour")}`,
    );
    expect(formatDayAwareTimestamp(yesterday, "24-hour", now, undefined, relativeDay)).toBe(
      `Yesterday ${formatShortTimestamp(yesterday, "24-hour")}`,
    );
    expect(formatDayAwareTimestamp(older, "24-hour", now, undefined, relativeDay)).not.toMatch(
      /^(Today|Yesterday)/,
    );
  });

  it("uses the weekday name up to six calendar days back", () => {
    const isoDate = localIso(2026, 2, 11, 8, 30); // Wednesday, six days earlier
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(
      new Date(isoDate),
    );
    expect(formatDayAwareTimestamp(isoDate, "24-hour", now)).toBe(
      `${weekday} ${formatShortTimestamp(isoDate, "24-hour")}`,
    );
  });

  it("switches to a short date once the weekday name becomes ambiguous", () => {
    const isoDate = localIso(2026, 2, 10, 8, 30); // seven days earlier, same weekday as `now`
    const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
      new Date(isoDate),
    );
    expect(formatDayAwareTimestamp(isoDate, "24-hour", now)).toBe(
      `${dayLabel} ${formatShortTimestamp(isoDate, "24-hour")}`,
    );
  });

  it("includes the year for messages from another year", () => {
    const isoDate = localIso(2025, 11, 31, 18, 45);
    const dayLabel = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(isoDate));
    expect(formatDayAwareTimestamp(isoDate, "24-hour", now)).toBe(
      `${dayLabel} ${formatShortTimestamp(isoDate, "24-hour")}`,
    );
  });

  it("dates future days instead of borrowing a weekday name", () => {
    const isoDate = localIso(2026, 2, 19, 10, 0); // two days ahead of `now`
    const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
      new Date(isoDate),
    );
    expect(formatDayAwareTimestamp(isoDate, "24-hour", now)).toBe(
      `${dayLabel} ${formatShortTimestamp(isoDate, "24-hour")}`,
    );
  });
});

describe("formatHistoryTimestamp", () => {
  const now = new Date(2026, 2, 17, 23, 0); // Tuesday, March 17 2026, 23:00 local

  it("shows the clock time for commits made today", () => {
    const isoDate = localIso(2026, 2, 17, 9, 5);
    expect(formatHistoryTimestamp(isoDate, "24-hour", now)).toBe(
      formatShortTimestamp(isoDate, "24-hour"),
    );
  });

  it("shows the short weekday instead of the hour for the last week", () => {
    const isoDate = localIso(2026, 2, 14, 8, 30);
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(
      new Date(isoDate),
    );
    expect(formatHistoryTimestamp(isoDate, "24-hour", now)).toBe(weekday);
  });

  it("shows a short date for older commits", () => {
    const isoDate = localIso(2026, 2, 9, 8, 30);
    const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
      new Date(isoDate),
    );
    expect(formatHistoryTimestamp(isoDate, "24-hour", now)).toBe(date);
  });

  it("adds the year when the commit is from another year", () => {
    const isoDate = localIso(2025, 11, 31, 18, 45);
    const date = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(isoDate));
    expect(formatHistoryTimestamp(isoDate, "24-hour", now)).toBe(date);
  });
});

describe("calendarDayOf", () => {
  const now = new Date(2026, 2, 17, 0, 30); // Tuesday, March 17 2026, 00:30 local

  it("groups by local calendar day and counts days back from now", () => {
    const lateYesterday = calendarDayOf(localIso(2026, 2, 16, 23, 59), now);
    expect(lateYesterday.key).toBe("2026-03-16");
    expect(lateYesterday.daysAgo).toBe(1);
    expect(calendarDayOf(localIso(2026, 2, 17, 0, 1), now).daysAgo).toBe(0);
  });

  it("adds the year to the label only when it differs from now", () => {
    const sameYear = calendarDayOf(localIso(2026, 0, 5, 12, 0), now, "en-US");
    const lastYear = calendarDayOf(localIso(2025, 11, 30, 12, 0), now, "en-US");
    expect(sameYear.label).not.toContain("2026");
    expect(lastYear.label).toContain("2025");
  });
});
