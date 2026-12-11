import { getFormatLocale } from "./i18n";
import { type TimestampFormat } from "./appSettings";

export function getTimestampFormatOptions(
  timestampFormat: TimestampFormat,
  includeSeconds: boolean,
): Intl.DateTimeFormatOptions {
  const baseOptions: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
  };

  if (timestampFormat === "locale") {
    return baseOptions;
  }

  return {
    ...baseOptions,
    hour12: timestampFormat === "12-hour",
  };
}

const CALENDAR_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
};

const timestampFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getTimestampFormatter(
  timestampFormat: TimestampFormat,
  includeSeconds: boolean,
  includeDate = false,
  locale = getFormatLocale(),
): Intl.DateTimeFormat {
  const cacheKey = `${locale ?? "system"}:${timestampFormat}:${includeSeconds ? "seconds" : "minutes"}:${includeDate ? "date" : "time"}`;
  const cachedFormatter = timestampFormatterCache.get(cacheKey);
  if (cachedFormatter) {
    return cachedFormatter;
  }

  const formatter = new Intl.DateTimeFormat(locale, {
    ...(includeDate ? CALENDAR_DATE_OPTIONS : {}),
    ...getTimestampFormatOptions(timestampFormat, includeSeconds),
  });
  timestampFormatterCache.set(cacheKey, formatter);
  return formatter;
}

export function formatTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  locale = getFormatLocale(),
): string {
  return getTimestampFormatter(timestampFormat, true, false, locale).format(new Date(isoDate));
}

export function formatShortTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  locale = getFormatLocale(),
): string {
  return getTimestampFormatter(timestampFormat, false, false, locale).format(new Date(isoDate));
}

export function formatShortDateTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  locale = getFormatLocale(),
): string {
  return getTimestampFormatter(timestampFormat, false, true, locale).format(new Date(isoDate));
}

const dayLabelFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDayLabelFormatter(
  options: Intl.DateTimeFormatOptions,
  locale = getFormatLocale(),
): Intl.DateTimeFormat {
  const cacheKey = `${locale ?? "system"}:${JSON.stringify(options)}`;
  const cachedFormatter = dayLabelFormatterCache.get(cacheKey);
  if (cachedFormatter) {
    return cachedFormatter;
  }

  const formatter = new Intl.DateTimeFormat(locale, options);
  dayLabelFormatterCache.set(cacheKey, formatter);
  return formatter;
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** Local-midnight day difference, so "yesterday 23:59 → today 00:01" counts as one day apart. */
function calendarDaysBetween(from: Date, to: Date): number {
  const fromMidnight = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const toMidnight = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((toMidnight.getTime() - fromMidnight.getTime()) / DAY_IN_MS);
}

/**
 * Day-aware message timestamp: same-day messages show just the clock time;
 * messages from another day within the past week are prefixed with the weekday
 * name, and anything older with a short date (plus year once it differs).
 */
export function formatDayAwareTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  now: Date = new Date(),
  locale = getFormatLocale(),
  /** Names today and yesterday ("Today 1:39 PM"); without it today is the bare time and
   * yesterday its weekday. */
  relativeDay?: {
    readonly today: (time: string) => string;
    readonly yesterday: (time: string) => string;
  },
): string {
  const date = new Date(isoDate);
  const time = getTimestampFormatter(timestampFormat, false, false, locale).format(date);
  if (isSameCalendarDay(date, now)) {
    return relativeDay ? relativeDay.today(time) : time;
  }

  const daysAgo = calendarDaysBetween(date, now);
  if (daysAgo === 1 && relativeDay) return relativeDay.yesterday(time);
  const dayLabel =
    daysAgo > 0 && daysAgo < 7
      ? getDayLabelFormatter({ weekday: "long" }, locale).format(date)
      : getDayLabelFormatter(
          {
            month: "short",
            day: "numeric",
            ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
          },
          locale,
        ).format(date);
  return `${dayLabel} ${time}`;
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

export interface CalendarDay {
  /** Local `YYYY-MM-DD`, for grouping entries that fall on the same day. */
  readonly key: string;
  /** Whole local days before `now`: 0 today, 1 yesterday; negative in the future. */
  readonly daysAgo: number;
  /** Weekday and short date, with the year once it differs from `now`'s. */
  readonly label: string;
}

/**
 * The local calendar day an instant falls on, for list headers that group by day. The
 * caller names "today" and "yesterday" itself, so this stays free of translated copy.
 */
export function calendarDayOf(
  isoDate: string,
  now: Date = new Date(),
  locale = getFormatLocale(),
): CalendarDay {
  const date = new Date(isoDate);
  return {
    key: `${date.getFullYear()}-${padTwoDigits(date.getMonth() + 1)}-${padTwoDigits(date.getDate())}`,
    daysAgo: calendarDaysBetween(date, now),
    label: getDayLabelFormatter(
      {
        weekday: "long",
        month: "short",
        day: "numeric",
        ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
      },
      locale,
    ).format(date),
  };
}

/**
 * Compact timestamp for history rows: the clock time today, the weekday for the
 * last week, and a short date after that. A narrow list column has no room for
 * both, and past days are identified by their day, not their hour.
 */
export function formatHistoryTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  now: Date = new Date(),
  locale = getFormatLocale(),
): string {
  const date = new Date(isoDate);
  if (isSameCalendarDay(date, now)) {
    return getTimestampFormatter(timestampFormat, false, false, locale).format(date);
  }

  const daysAgo = calendarDaysBetween(date, now);
  if (daysAgo > 0 && daysAgo < 7) {
    return getDayLabelFormatter({ weekday: "short" }, locale).format(date);
  }

  return getDayLabelFormatter(
    {
      month: "short",
      day: "numeric",
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    },
    locale,
  ).format(date);
}
