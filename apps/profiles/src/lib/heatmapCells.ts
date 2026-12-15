import type { HeatmapCell } from "@synara/profile-ui/heatmap";
import { HEATMAP_WINDOW_DAYS, heatmapIntensity } from "@synara/shared/profileHeatmap";

import type { PublicProfileHeatmapDay } from "./publicProfile";

const DAY_MS = 86_400_000;

function utcMsOf(day: string): number {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return Date.UTC(year, month - 1, date);
}

/**
 * The anchor is the owner's local today: the server's UTC today skews a day around midnight;
 * the window ends at the later of anchor and newest bucket so no bucket is truncated.
 */
export function buildHeatmapCells(
  days: readonly PublicProfileHeatmapDay[],
  localToday?: string,
  windowDays: number = HEATMAP_WINDOW_DAYS,
): HeatmapCell[] {
  const tokensByDay = new Map(days.map((entry) => [entry.day, entry.tokens]));
  const now = new Date();
  const todayMs = localToday
    ? utcMsOf(localToday)
    : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const newestBucketMs = days.reduce((max, entry) => Math.max(max, utcMsOf(entry.day)), 0);
  const endMs = Math.max(todayMs, newestBucketMs);
  const startMs = endMs - (windowDays - 1) * DAY_MS;

  const activeCounts = days
    .filter((entry) => entry.tokens > 0 && utcMsOf(entry.day) >= startMs)
    .map((entry) => entry.tokens)
    .toSorted((left, right) => left - right);

  const cells: HeatmapCell[] = [];
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const date = new Date(ms);
    const day = date.toISOString().slice(0, 10);
    const count = tokensByDay.get(day) ?? 0;
    cells.push({
      day,
      count,
      weekday: date.getUTCDay(),
      intensity: heatmapIntensity(count, activeCounts),
    });
  }
  return cells;
}

export function buildCalendarYearCells(
  days: readonly PublicProfileHeatmapDay[],
  today: string,
): HeatmapCell[] {
  const year = Number(today.slice(0, 4));
  const start = `${year}-01-01`;
  const length = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY_MS;
  return buildHeatmapCells(
    days.filter((entry) => entry.day >= start && entry.day <= today),
    `${year}-12-31`,
    length,
  );
}

export function weeklyTotals(cells: readonly HeatmapCell[]): { start: string; tokens: number }[] {
  const weeks: { start: string; tokens: number }[] = [];
  for (const cell of cells) {
    const last = weeks.at(-1);
    if (last === undefined || cell.weekday === 0) {
      const start = new Date(utcMsOf(cell.day) - cell.weekday * DAY_MS).toISOString().slice(0, 10);
      weeks.push({ start, tokens: cell.count });
    } else {
      last.tokens += cell.count;
    }
  }
  return weeks;
}
