import type {
  PublicProfileModelUsage,
  UsageSummaryDay,
  UsageSummaryEnvironment,
  UsageSummaryHour,
} from "@synara/contracts";
import { eq, and, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./db/schema";

type Database = NodePgDatabase<typeof schema>;
const stats = schema.usageModelStats;

// The key columns are NOT NULL in storage. GROUPING SETS nulls the keys
// outside each group. The all-null row covers days outside the heatmap.
type Group = {
  provider: string | null;
  model: string | null;
  reasoning: string | null;
  environment_id: string | null;
  day: string | null;
  hour: number | null;
  tokens: string;
  turns: string;
  prompts: string;
};

export async function readUsageStats(
  db: Database,
  userId: string,
  offsetMinutes: number,
  view: "owner" | "public",
) {
  // Compute local time once in the query text, so offset is a bound parameter.
  // Never group by a private environment identifier on the public path.
  const owner = view === "owner";
  const { rows } = await db.execute<Group>(sql`
    WITH input AS (
      SELECT provider, model, reasoning, tokens, turns, prompts, minute,
        ${owner ? sql`environment_id,` : sql.empty()}
        (minute + make_interval(mins => ${offsetMinutes}::int)) AT TIME ZONE 'UTC' AS local_time
      FROM ${stats} WHERE user_id = ${userId}
    ), buckets AS (
      SELECT *, CASE WHEN minute >= now() - interval '366 days' THEN local_time::date END AS local_day,
        extract(hour FROM local_time)::int AS local_hour
      FROM input
    )
    SELECT provider, model, reasoning,
      ${owner ? sql`environment_id` : sql`NULL::text AS environment_id`},
      to_char(local_day, 'YYYY-MM-DD') AS day, local_hour AS hour,
      sum(tokens) AS tokens, sum(turns) AS turns, sum(prompts) AS prompts
    FROM buckets
    GROUP BY GROUPING SETS (
      (provider, model, reasoning), (local_day), (local_hour)
      ${owner ? sql`, (environment_id)` : sql.empty()}
    )
    ORDER BY sum(tokens) DESC
  `);

  const models: PublicProfileModelUsage[] = [];
  const days: UsageSummaryDay[] = [];
  const hours: UsageSummaryHour[] = [];
  const environments: UsageSummaryEnvironment[] = [];
  for (const row of rows) {
    const tokens = Number(row.tokens);
    const prompts = Number(row.prompts);
    const turns = Number(row.turns);
    if (row.provider !== null && row.model !== null) {
      models.push({
        provider: row.provider,
        model: row.model,
        reasoning: row.reasoning || null,
        tokens,
        prompts,
        turns,
      });
    } else if (row.day !== null) {
      days.push({ day: row.day, tokens, prompts, turns });
    } else if (row.hour !== null) {
      hours.push({ hour: row.hour, prompts });
    } else if (row.environment_id !== null) {
      environments.push({ environmentId: row.environment_id, tokens, prompts });
    }
  }
  return { models, days, hours, environments };
}

// The public profile historically picked the first maximum from an unordered
// day query. Only consult that order on positive ties. A concurrent write must
// never introduce a peak outside the heatmap we are returning.
export async function publicPeakDay(
  db: Database,
  userId: string,
  offsetMinutes: number,
  days: readonly UsageSummaryDay[],
) {
  const best = days[0];
  if (!best || best.tokens === 0) return null;
  const tokens = best.tokens;
  if (days[1]?.tokens === tokens) {
    const tied = new Set(days.filter((d) => d.tokens === tokens).map((d) => d.day));
    const localDay = sql<string>`to_char((${stats.minute} + make_interval(mins => ${offsetMinutes}::int)) AT TIME ZONE 'UTC','YYYY-MM-DD')`;
    const ordered = await db
      .select({
        day: localDay,
        tokens: sql<string>`COALESCE(SUM(${stats.tokens}), 0)`,
        prompts: sql<string>`COALESCE(SUM(${stats.prompts}), 0)`,
      })
      .from(stats)
      .where(and(eq(stats.userId, userId), sql`${stats.minute} >= now() - interval '366 days'`))
      .groupBy(sql`1`);
    const match = ordered.find((d) => tied.has(d.day));
    if (match) return { day: match.day, tokens };
  }
  return { day: best.day, tokens };
}
