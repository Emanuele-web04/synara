// FILE: worker.ts
// Purpose: Once a day (09:00 Europe/Rome) counts installer downloads served from the
//          downloads.trysynara.com R2 mirror and publishes a running total at
//          stats/downloads.json in the same bucket, for the marketing site's counter.
// Depends on: Cloudflare GraphQL Analytics (zone Analytics Read token), R2 binding.
// Privacy: client IPs are used only in memory to de-duplicate a day's downloads;
//          only aggregate per-day counts are stored.

export interface Env {
  readonly RELEASES: R2Bucket;
  readonly ZONE_ID: string;
  readonly DOWNLOAD_HOST: string;
  readonly CF_ANALYTICS_TOKEN?: string;
}

export interface DownloadStats {
  readonly total: number;
  readonly countedThrough: string;
  readonly days: Readonly<Record<string, number>>;
  readonly updatedAt: string;
}

export interface AnalyticsRow {
  readonly clientIP: string;
  readonly clientRequestPath: string;
}

export interface AnalyticsPage {
  readonly rows: AnalyticsRow[];
  // False when Cloudflare answered from sampled data and some rows may be missing.
  readonly exact: boolean;
}

export const STATS_KEY = "stats/downloads.json";
// /install switched from GitHub Releases to the R2 mirror at this time.
export const COUNT_START = "2026-11-30T10:40:00.000Z";
const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const INSTALLER_PATH = /^\/releases\/v[0-9A-Za-z.+-]{1,64}\/[^/]{1,200}\.(?:dmg|exe|AppImage)$/;
const DAY_MS = 86_400_000;
const MAX_ROWS = 10_000;
const MAX_STORED_DAYS = 400;
const LOCAL_UPDATE_HOUR = 9;
// Analytics keep 31 days. Each window costs up to 7 queries (see collectWindowRows), so a
// run catches up at most 3 days to stay well inside the Workers subrequest limit.
const MAX_WINDOWS_PER_RUN = 3;
const MAX_SPLIT_DEPTH = 2;

export function romeHour(date: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Rome",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(date),
  );
}

function isIsoTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function parseStats(value: unknown): DownloadStats | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const days = record.days;
  if (
    !isCount(record.total) ||
    !isIsoTime(record.countedThrough) ||
    !isIsoTime(record.updatedAt) ||
    typeof days !== "object" ||
    days === null ||
    Array.isArray(days)
  ) {
    return null;
  }
  for (const [day, count] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isCount(count)) return null;
  }
  return {
    total: record.total,
    countedThrough: record.countedThrough,
    days: days as Record<string, number>,
    updatedAt: record.updatedAt,
  };
}

// One download = one client IP fetching one installer file in a window (a UTC day).
// Range requests (206) from download managers and retries collapse into one.
// Every row is a real observation, so this is exact on unsampled data and a lower
// bound otherwise; it never overcounts.
export function countUniqueDownloads(rows: ReadonlyArray<AnalyticsRow>): number {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!INSTALLER_PATH.test(row.clientRequestPath)) continue;
    seen.add(`${row.clientIP} ${row.clientRequestPath}`);
  }
  return seen.size;
}

// Splits [countedThrough, start of today UTC) into UTC-day windows. Today stays
// open until tomorrow's run so a day is never counted twice.
export function pendingWindows(
  countedThrough: string,
  now: Date,
): Array<{ start: string; end: string; day: string }> {
  const todayStart = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const windows: Array<{ start: string; end: string; day: string }> = [];
  let cursor = Date.parse(countedThrough);
  while (cursor < todayStart) {
    const dayEnd = Math.min((Math.floor(cursor / DAY_MS) + 1) * DAY_MS, todayStart);
    const start = new Date(cursor).toISOString();
    windows.push({
      start,
      end: new Date(dayEnd).toISOString(),
      day: start.slice(0, 10),
    });
    cursor = dayEnd;
  }
  return windows;
}

const QUERY = `query ($zone: String!, $host: String!, $start: Time!, $end: Time!, $limit: Int!) {
  viewer {
    zones(filter: { zoneTag: $zone }) {
      httpRequestsAdaptiveGroups(
        limit: $limit
        filter: {
          datetime_geq: $start
          datetime_lt: $end
          clientRequestHTTPHost: $host
          clientRequestHTTPMethodName: "GET"
          requestSource: "eyeball"
          clientRequestPath_like: "/releases/v%"
        }
      ) {
        avg { sampleInterval }
        dimensions { clientIP clientRequestPath }
      }
    }
  }
}`;

export async function queryWindow(
  env: Env,
  token: string,
  start: string,
  end: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AnalyticsPage> {
  const response = await fetchImpl(GRAPHQL_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: QUERY,
      variables: {
        zone: env.ZONE_ID,
        host: env.DOWNLOAD_HOST,
        start,
        end,
        limit: MAX_ROWS,
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Analytics request failed with HTTP ${response.status}`);
  const body = (await response.json()) as {
    data?: {
      viewer?: { zones?: Array<{ httpRequestsAdaptiveGroups?: unknown }> };
    };
    errors?: unknown;
  };
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    throw new Error("Analytics query returned errors");
  }
  const groups = body.data?.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups;
  if (!Array.isArray(groups)) throw new Error("Analytics response has no groups");
  // A full page means rows were cut off; refuse rather than undercount.
  if (groups.length >= MAX_ROWS) throw new Error("Analytics window exceeds the row limit");
  let exact = true;
  const rows = groups.map(
    (group: { avg?: { sampleInterval?: unknown }; dimensions?: Partial<AnalyticsRow> }) => {
      if (group.avg?.sampleInterval !== 1) exact = false;
      const ip = group.dimensions?.clientIP;
      const path = group.dimensions?.clientRequestPath;
      if (typeof ip !== "string" || typeof path !== "string") {
        throw new Error("Analytics row is missing dimensions");
      }
      return { clientIP: ip, clientRequestPath: path };
    },
  );
  return { rows, exact };
}

// Cloudflare picks a sample rate per query, so a sampled answer is retried as two
// half windows (then quarters). Rows from every answer are real, so their union is
// the best available lower bound when no split comes back exact.
export async function collectWindowRows(
  env: Env,
  token: string,
  start: string,
  end: string,
  fetchImpl: typeof fetch = fetch,
  depth = 0,
): Promise<AnalyticsRow[]> {
  const page = await queryWindow(env, token, start, end, fetchImpl);
  if (page.exact || depth >= MAX_SPLIT_DEPTH) return page.rows;
  const middle = new Date((Date.parse(start) + Date.parse(end)) / 2).toISOString();
  const halves = await Promise.all([
    collectWindowRows(env, token, start, middle, fetchImpl, depth + 1),
    collectWindowRows(env, token, middle, end, fetchImpl, depth + 1),
  ]);
  return [...page.rows, ...halves.flat()];
}

export async function loadStats(bucket: R2Bucket): Promise<DownloadStats | null> {
  const object = await bucket.get(STATS_KEY);
  if (!object) return null;
  const stats = parseStats(await object.json());
  // Never reset a published total because of an unreadable file.
  if (!stats) throw new Error(`${STATS_KEY} is not a valid stats document`);
  return stats;
}

export async function updateStats(
  env: Env,
  token: string,
  now: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<DownloadStats | null> {
  const previous = await loadStats(env.RELEASES);
  const windows = pendingWindows(previous?.countedThrough ?? COUNT_START, now).slice(
    0,
    MAX_WINDOWS_PER_RUN,
  );
  if (windows.length === 0) return previous;

  const days: Record<string, number> = { ...previous?.days };
  let total = previous?.total ?? 0;
  for (const window of windows) {
    const rows = await collectWindowRows(env, token, window.start, window.end, fetchImpl);
    const count = countUniqueDownloads(rows);
    days[window.day] = (days[window.day] ?? 0) + count;
    total += count;
  }
  const keptDays = Object.keys(days).sort().slice(-MAX_STORED_DAYS);
  const stats: DownloadStats = {
    total,
    countedThrough: windows[windows.length - 1]!.end,
    days: Object.fromEntries(keptDays.map((day) => [day, days[day]!])),
    updatedAt: now.toISOString(),
  };
  // Written only after every window succeeded, so a failed run retries the same days.
  await env.RELEASES.put(STATS_KEY, JSON.stringify(stats), {
    httpMetadata: {
      contentType: "application/json",
      cacheControl: "public, max-age=300",
    },
  });
  return stats;
}

export default {
  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },

  async scheduled(controller, env): Promise<void> {
    if (romeHour(new Date(controller.scheduledTime)) !== LOCAL_UPDATE_HOUR) return;
    const token = env.CF_ANALYTICS_TOKEN?.trim();
    if (!token) {
      console.warn("CF_ANALYTICS_TOKEN is not set; download stats were not updated");
      return;
    }
    const stats = await updateStats(env, token, new Date(controller.scheduledTime));
    console.log(`Download stats: total=${stats?.total ?? 0} through=${stats?.countedThrough}`);
  },
} satisfies ExportedHandler<Env>;
