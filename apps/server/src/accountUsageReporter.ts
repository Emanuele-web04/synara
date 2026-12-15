import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { accountStateDirectory } from "./accountAuth";
import { writeFileStringAtomically } from "./atomicWrite";
/**
 * accountUsageReporter - event-driven sync of per-minute usage buckets to the
 * account service (`POST /api/v1/usage`).
 *
 * The reporter never counts incrementally: every flush recomputes the buckets
 * for a recent window straight from the local projections and pushes ABSOLUTE
 * values, which the service upserts. Correctness therefore never depends on
 * exactly-once delivery — a retry, an overlap between two flushes, or the same
 * minute growing across pushes all land on the same rows.
 *
 * Fully inert when signed out, and silent best-effort when signed in: a failed
 * push records a backoff timestamp and waits for the next activity; it can
 * never break the server.
 *
 * Bucket derivation deliberately mirrors profileStats.ts (the canonical
 * sibling for token-delta and attribution SQL) and profileStatsArchive.ts,
 * adapted from local-day buckets to fixed UTC minutes.
 *
 * @module accountUsageReporter
 */
import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  EnvironmentId,
  USAGE_DIMENSION_MAX_LENGTH,
  USAGE_PUSH_MAX_BUCKETS,
  type PushUsageRequest,
  type UsageModelBucket,
  type UsageSkillBucket,
} from "@synara/contracts";
import { resolveAccountUrl, type AccountClient } from "@synara/shared/account";
import { createServerAccountClient } from "./accountHttp";

import {
  readAccountCredentials,
  readAccountFile,
  resolveEnvironmentId,
  withFreshAccessToken,
} from "./accountAuth";
import { aggregateProfileSkillUsageRows, tokenDeltaCtes } from "./profileStats";

const DEFAULT_DEBOUNCE_MS = 5_000;
const DEFAULT_FAILURE_BACKOFF_MS = 60_000;
const DEFAULT_BACKFILL_DAYS = 20 * 365;

/** The service budgets ~30 usage pushes a minute per client; pacing avoids burning retries on 429s. */
const MULTI_PUSH_PACE_MS = 2_100;
/** The lap absorbs projection writes that landed after the minute they belong to was already pushed. */
const WATERMARK_SAFETY_LAP_MS = 2 * 60_000;

/** Pace flushes at 10x the last local work so the reporter blocks the event loop about a tenth of the time. */
const LOCAL_WORK_PACING_MULTIPLE = 10;
const MAX_PACED_FLUSH_GAP_MS = 10 * 60_000;
const SLOW_LOCAL_WORK_MS = 1_000;
const SLOW_LOCAL_WORK_LOG_INTERVAL_MS = 10 * 60_000;

const USAGE_RELEVANT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "thread.turn-start-requested",
  "thread.message-sent",
  "thread.activity-appended",
]);

export function isAccountUsageRelevantEventType(eventType: string): boolean {
  return USAGE_RELEVANT_EVENT_TYPES.has(eventType);
}

export interface AccountUsageReporter {
  notifyActivity(): void;
  flushNow(): Promise<void>;
  stop(): void;
}

export interface AccountUsageReporterDeps {
  readonly sql: SqlClient.SqlClient;
  readonly baseDir: string;
  readonly devUrl?: URL | undefined;
  readonly accountUrl?: string | undefined;
  readonly client?: AccountClient;
  readonly push?: (request: PushUsageRequest) => Promise<void>;
  readonly isSignedIn?: () => Promise<boolean>;
  readonly environmentId?: () => Promise<string>;
  readonly accountIdentity?: () => Promise<string | null>;
  readonly debounceMs?: number;
  readonly failureBackoffMs?: number;
  readonly backfillDays?: number;
  readonly pushPaceMs?: number;
  readonly now?: () => number;
  readonly log?: (message: string, data?: Record<string, unknown>) => void;
}

export function minuteStartIso(ms: number): string {
  return `${new Date(ms - (ms % 60_000)).toISOString().slice(0, 17)}00Z`;
}

/** `IsoDateTime` is unchecked, so stored dates can trail SQLite's reading by under 5 days (offset, hour 24, day 31). */
const RAW_TIMESTAMP_DAY_LAG_MS = 5 * 86_400_000;

/** Day-prefix lower bound lets SQLite skip old rows; a plain `column >= fromMinute` would miss `...:00.123Z`. */
export function rawTimestampLowerBound(fromMinute: string): string {
  const boundMs = Date.parse(fromMinute) - RAW_TIMESTAMP_DAY_LAG_MS;
  if (!Number.isFinite(boundMs)) return "";
  const bound = new Date(boundMs);
  const year = bound.getUTCFullYear();
  // `toISOString` uses a signed six-digit year outside 0000-9999, which is no prefix; empty string excludes nothing.
  return year >= 0 && year <= 9999 ? bound.toISOString().slice(0, 10) : "";
}

interface MinuteModelRow {
  readonly minute: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly reasoning: string | null;
  readonly count: number | bigint;
}

interface MinuteSkillMessageRow {
  readonly minute: string | null;
  readonly messageId: string | null;
  readonly text: string | null;
  readonly skillsJson: string | null;
  readonly mentionsJson: string | null;
}

interface SyncStateRow {
  readonly watermarkMinute: string | null;
  readonly lastFailureAt: string | null;
  readonly accountIdentity: string | null;
}

interface MinuteSkillRow {
  readonly minute: string | null;
  readonly name: string | null;
  readonly kind: string | null;
  readonly count: number | bigint;
}

function toCount(value: number | bigint): number {
  const numeric = typeof value === "bigint" ? Number(value) : value;
  return Number.isFinite(numeric) ? Math.max(0, Math.trunc(numeric)) : 0;
}

function dimension(value: string | null, fallback: string): string {
  const trimmed = value?.trim() ?? "";
  return (trimmed.length > 0 ? trimmed : fallback).slice(0, USAGE_DIMENSION_MAX_LENGTH);
}

function reasoningDimension(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed.slice(0, USAGE_DIMENSION_MAX_LENGTH) : null;
}

function modelBucketKey(
  minute: string,
  provider: string,
  model: string,
  reasoning: string | null,
): string {
  return [minute, provider, model, reasoning ?? "\u0000"].join("\u0000");
}

/** The API rejects bodies over 64 KiB and 500 long-string buckets would 413 forever; both streams share the cap. */
const USAGE_PUSH_MAX_STREAM_BYTES = 24 * 1024;

/** Chunk by whole minutes: splitting one lets the next request's minute-replacement delete the first half. */
function chunkByMinute<T extends { readonly minute: string }>(
  buckets: readonly T[],
  maxBuckets: number,
  maxBytes: number = USAGE_PUSH_MAX_STREAM_BYTES,
): T[][] {
  const bucketBytes = (bucket: T): number => Buffer.byteLength(JSON.stringify(bucket)) + 1;

  const chunks: T[][] = [];
  let currentChunk: T[] = [];
  let currentChunkBytes = 0;

  const appendMinuteGroup = (group: readonly T[], groupBytes: number): void => {
    const overflows =
      currentChunk.length + group.length > maxBuckets || currentChunkBytes + groupBytes > maxBytes;
    if (overflows && currentChunk.length > 0) {
      chunks.push(currentChunk);
      currentChunk = [...group];
      currentChunkBytes = groupBytes;
    } else {
      currentChunk.push(...group);
      currentChunkBytes += groupBytes;
    }
  };

  let minuteGroup: T[] = [];
  let minuteGroupBytes = 0;
  for (const bucket of buckets) {
    if (minuteGroup.length > 0 && minuteGroup[0]?.minute !== bucket.minute) {
      appendMinuteGroup(minuteGroup, minuteGroupBytes);
      minuteGroup = [];
      minuteGroupBytes = 0;
    }
    minuteGroup.push(bucket);
    minuteGroupBytes += bucketBytes(bucket);
  }
  if (minuteGroup.length > 0) appendMinuteGroup(minuteGroup, minuteGroupBytes);
  if (currentChunk.length > 0) chunks.push(currentChunk);

  return chunks;
}

export const chunkingForTesting = { chunkByMinute, USAGE_PUSH_MAX_STREAM_BYTES };

export function usageBucketQueries(sql: SqlClient.SqlClient, fromMinute: string) {
  const rawFrom = rawTimestampLowerBound(fromMinute);
  return {
    // Unary + keeps SQLite off the (kind, ...) index scan; materialized because the token CTEs read it repeatedly.
    tokens: sql<MinuteModelRow>`
      WITH usage_token_threads AS MATERIALIZED (
        SELECT t.thread_id
        FROM projection_threads t
        WHERE EXISTS (
          SELECT 1
          FROM projection_thread_activities a
          WHERE a.thread_id = t.thread_id
            AND a.created_at >= ${rawFrom}
            AND +a.kind IN ('context-window.updated', 'turn.completed')
            AND STRFTIME('%Y-%m-%dT%H:%M:00Z', a.created_at) >= ${fromMinute}
        )
      ),
      ${tokenDeltaCtes(sql, { threadIdsQuery: sql`SELECT thread_id FROM usage_token_threads` })}
      SELECT STRFTIME('%Y-%m-%dT%H:%M:00Z', created_at) AS minute,
        provider, model, reasoning, SUM(tokens) AS count
      FROM token_delta_rows
      WHERE STRFTIME('%Y-%m-%dT%H:%M:00Z', created_at) >= ${fromMinute}
        AND (dispatch_origin IS NULL OR dispatch_origin = 'user')
      GROUP BY minute, provider, model, reasoning
      HAVING SUM(tokens) > 0
    `,

    turns: sql<MinuteModelRow>`
      WITH per_turn AS (
        SELECT
          STRFTIME('%Y-%m-%dT%H:%M:00Z', e.occurred_at) AS minute,
          CASE
            WHEN json_type(e.payload_json, '$.modelSelection') = 'object'
            THEN COALESCE(json_extract(e.payload_json, '$.modelSelection.provider'),
                CASE WHEN json_extract(e.payload_json, '$.modelSelection.instanceId') = s.provider_instance_id
                THEN s.provider_name ELSE json_extract(e.payload_json, '$.modelSelection.instanceId') END)
            ELSE CASE
              WHEN t.model_selection_json IS NOT NULL AND json_valid(t.model_selection_json)
              THEN COALESCE(json_extract(t.model_selection_json, '$.provider'),
                CASE WHEN json_extract(t.model_selection_json, '$.instanceId') = s.provider_instance_id
                THEN s.provider_name ELSE json_extract(t.model_selection_json, '$.instanceId') END)
            END
          END AS provider,
          CASE
            WHEN json_type(e.payload_json, '$.modelSelection') = 'object'
            THEN json_extract(e.payload_json, '$.modelSelection.model')
            ELSE CASE
              WHEN t.model_selection_json IS NOT NULL AND json_valid(t.model_selection_json)
              THEN json_extract(t.model_selection_json, '$.model')
            END
          END AS model,
          CASE
            WHEN json_type(e.payload_json, '$.modelSelection') = 'object'
            THEN COALESCE(
              json_extract(e.payload_json, '$.modelSelection.options.reasoningEffort'),
              json_extract(e.payload_json, '$.modelSelection.options.effort')
            )
            ELSE CASE
              WHEN t.model_selection_json IS NOT NULL AND json_valid(t.model_selection_json)
              THEN COALESCE(
                json_extract(t.model_selection_json, '$.options.reasoningEffort'),
                json_extract(t.model_selection_json, '$.options.effort')
              )
            END
          END AS reasoning
        FROM orchestration_events e
        JOIN projection_threads t
          ON t.thread_id = COALESCE(json_extract(e.payload_json, '$.threadId'), e.stream_id)
        LEFT JOIN projection_thread_sessions s ON s.thread_id = t.thread_id
        LEFT JOIN projection_thread_messages um
          ON um.thread_id = COALESCE(json_extract(e.payload_json, '$.threadId'), e.stream_id)
         AND um.message_id = json_extract(e.payload_json, '$.messageId')
        WHERE e.event_type = 'thread.turn-start-requested'
          AND e.occurred_at >= ${rawFrom}
          AND (um.dispatch_origin IS NULL OR um.dispatch_origin = 'user')
      )
      SELECT minute, provider, model, reasoning, COUNT(*) AS count
      FROM per_turn
      WHERE minute >= ${fromMinute}
      GROUP BY minute, provider, model, reasoning
    `,

    // Matching stream_id too keeps the lookup on the (event_type, stream_id) index.
    prompts: sql<MinuteModelRow>`
      WITH per_prompt AS (
        SELECT
          STRFTIME('%Y-%m-%dT%H:%M:00Z', m.created_at) AS minute,
          COALESCE(
            MAX(CASE
              WHEN json_type(e.payload_json, '$.modelSelection') = 'object'
              THEN COALESCE(json_extract(e.payload_json, '$.modelSelection.provider'),
                CASE WHEN json_extract(e.payload_json, '$.modelSelection.instanceId') = s.provider_instance_id
                THEN s.provider_name ELSE json_extract(e.payload_json, '$.modelSelection.instanceId') END)
            END),
            CASE
              WHEN t.model_selection_json IS NOT NULL AND json_valid(t.model_selection_json)
              THEN COALESCE(json_extract(t.model_selection_json, '$.provider'),
                CASE WHEN json_extract(t.model_selection_json, '$.instanceId') = s.provider_instance_id
                THEN s.provider_name ELSE json_extract(t.model_selection_json, '$.instanceId') END)
            END
          ) AS provider,
          COALESCE(
            MAX(CASE
              WHEN json_type(e.payload_json, '$.modelSelection') = 'object'
              THEN json_extract(e.payload_json, '$.modelSelection.model')
            END),
            CASE
              WHEN t.model_selection_json IS NOT NULL AND json_valid(t.model_selection_json)
              THEN json_extract(t.model_selection_json, '$.model')
            END
          ) AS model,
          COALESCE(
            MAX(CASE
              WHEN json_type(e.payload_json, '$.modelSelection') = 'object'
              THEN COALESCE(
                json_extract(e.payload_json, '$.modelSelection.options.reasoningEffort'),
                json_extract(e.payload_json, '$.modelSelection.options.effort')
              )
            END),
            CASE
              WHEN t.model_selection_json IS NOT NULL AND json_valid(t.model_selection_json)
              THEN COALESCE(
                json_extract(t.model_selection_json, '$.options.reasoningEffort'),
                json_extract(t.model_selection_json, '$.options.effort')
              )
            END
          ) AS reasoning
        FROM projection_thread_messages m
        JOIN projection_threads t ON t.thread_id = m.thread_id
        LEFT JOIN projection_thread_sessions s ON s.thread_id = t.thread_id
        LEFT JOIN orchestration_events e
          ON e.event_type = 'thread.turn-start-requested'
         AND e.stream_id = m.thread_id
         AND COALESCE(json_extract(e.payload_json, '$.threadId'), e.stream_id) = m.thread_id
         AND json_extract(e.payload_json, '$.messageId') = m.message_id
        WHERE m.role = 'user'
          AND m.source = 'native'
          AND (m.dispatch_origin IS NULL OR m.dispatch_origin = 'user')
          AND m.created_at >= ${rawFrom}
          AND STRFTIME('%Y-%m-%dT%H:%M:00Z', m.created_at) >= ${fromMinute}
        GROUP BY m.thread_id, m.message_id
      )
      SELECT minute, provider, model, reasoning, COUNT(*) AS count
      FROM per_prompt
      GROUP BY minute, provider, model, reasoning
    `,

    skillMessages: sql<MinuteSkillMessageRow>`
      SELECT
        STRFTIME('%Y-%m-%dT%H:%M:00Z', m.created_at) AS minute,
        m.message_id AS messageId,
        CASE
          WHEN m.text GLOB '*$[A-Za-z0-9]*'
            OR m.text GLOB '*/[A-Za-z0-9]*'
          THEN m.text
          ELSE NULL
        END AS text,
        m.skills_json AS skillsJson,
        m.mentions_json AS mentionsJson
      FROM projection_thread_messages m
      JOIN projection_threads t ON t.thread_id = m.thread_id
      WHERE m.role = 'user'
        AND m.source = 'native'
        AND (m.dispatch_origin IS NULL OR m.dispatch_origin = 'user')
        AND m.created_at >= ${rawFrom}
        AND STRFTIME('%Y-%m-%dT%H:%M:00Z', m.created_at) >= ${fromMinute}
        AND (
          (m.skills_json IS NOT NULL AND TRIM(m.skills_json) NOT IN ('', '[]'))
          OR (m.mentions_json IS NOT NULL AND TRIM(m.mentions_json) NOT IN ('', '[]'))
          OR m.text GLOB '*$[A-Za-z0-9]*'
          OR m.text GLOB '*/[A-Za-z0-9]*'
        )
      ORDER BY m.created_at ASC, m.message_id ASC
    `,

    archivedTokens: sql<MinuteModelRow>`
      SELECT
        STRFTIME('%Y-%m-%dT%H:%M:00Z', a.created_at) AS minute,
        a.provider AS provider,
        a.model AS model,
        NULL AS reasoning,
        SUM(a.tokens) AS count
      FROM profile_stats_deleted_tokens a
      WHERE a.created_at >= ${rawFrom}
        AND STRFTIME('%Y-%m-%dT%H:%M:00Z', a.created_at) >= ${fromMinute}
      GROUP BY minute, a.provider, a.model
    `,

    archivedPrompts: sql<MinuteModelRow>`
      SELECT
        STRFTIME('%Y-%m-%dT%H:%M:00Z', d.created_at) AS minute,
        NULL AS provider,
        NULL AS model,
        NULL AS reasoning,
        COUNT(*) AS count
      FROM profile_stats_deleted_prompts d
      WHERE d.created_at >= ${rawFrom}
        AND STRFTIME('%Y-%m-%dT%H:%M:00Z', d.created_at) >= ${fromMinute}
      GROUP BY minute
    `,

    archivedTurns: sql<MinuteModelRow>`
      WITH thread_minute AS (
        SELECT
          d.thread_id AS thread_id,
          STRFTIME('%Y-%m-%dT%H:%M:00Z', COALESCE(
            (
              SELECT MAX(t.created_at)
              FROM profile_stats_deleted_tokens t
              WHERE t.thread_id = d.thread_id
            ),
            (
              SELECT MAX(p.created_at)
              FROM profile_stats_deleted_prompts p
              WHERE p.thread_id = d.thread_id
            )
          )) AS minute
        FROM (SELECT DISTINCT thread_id FROM profile_stats_deleted_turns) d
      )
      SELECT
        tm.minute AS minute,
        dt.provider AS provider,
        dt.model AS model,
        dt.reasoning AS reasoning,
        SUM(dt.turn_count) AS count
      FROM profile_stats_deleted_turns dt
      JOIN thread_minute tm ON tm.thread_id = dt.thread_id
      WHERE tm.minute IS NOT NULL
        AND tm.minute >= ${fromMinute}
      GROUP BY tm.minute, dt.provider, dt.model, dt.reasoning
    `,

    archivedSkills: sql<MinuteSkillRow>`
      WITH thread_minute AS (
        SELECT
          d.thread_id AS thread_id,
          STRFTIME('%Y-%m-%dT%H:%M:00Z', COALESCE(
            (
              SELECT MAX(t.created_at)
              FROM profile_stats_deleted_tokens t
              WHERE t.thread_id = d.thread_id
            ),
            (
              SELECT MAX(p.created_at)
              FROM profile_stats_deleted_prompts p
              WHERE p.thread_id = d.thread_id
            )
          )) AS minute
        FROM (SELECT DISTINCT thread_id FROM profile_stats_deleted_skills) d
      )
      SELECT
        tm.minute AS minute,
        ds.name AS name,
        ds.kind AS kind,
        SUM(ds.run_count) AS count
      FROM profile_stats_deleted_skills ds
      JOIN thread_minute tm ON tm.thread_id = ds.thread_id
      WHERE tm.minute IS NOT NULL
        AND tm.minute >= ${fromMinute}
      GROUP BY tm.minute, ds.name, ds.kind
    `,
  };
}

/** Deltas use each thread's full history and are windowed after, or the first in-window row counts the whole total. */
export function collectUsageBuckets(
  sql: SqlClient.SqlClient,
  fromMinute: string,
): Effect.Effect<
  { readonly models: UsageModelBucket[]; readonly skills: UsageSkillBucket[] },
  unknown
> {
  return Effect.gen(function* () {
    const queries = usageBucketQueries(sql, fromMinute);
    const tokenRows = yield* queries.tokens;
    const turnRows = yield* queries.turns;
    const promptRows = yield* queries.prompts;
    const skillMessageRows = yield* queries.skillMessages;
    const archivedTokenRows = yield* queries.archivedTokens;
    const archivedPromptRows = yield* queries.archivedPrompts;
    const archivedTurnRows = yield* queries.archivedTurns;
    const archivedSkillRows = yield* queries.archivedSkills;

    const modelBuckets = new Map<
      string,
      { minute: string; provider: string; model: string; reasoning: string | null } & {
        tokens: number;
        turns: number;
        prompts: number;
      }
    >();
    const add = (row: MinuteModelRow, field: "tokens" | "turns" | "prompts"): void => {
      const minute = row.minute;
      const count = toCount(row.count);
      if (!minute || count <= 0) return;
      const provider = dimension(row.provider, "unknown");
      const model = dimension(row.model, "unknown");
      const reasoning = reasoningDimension(row.reasoning);
      const key = modelBucketKey(minute, provider, model, reasoning);
      const bucket = modelBuckets.get(key) ?? {
        minute,
        provider,
        model,
        reasoning,
        tokens: 0,
        turns: 0,
        prompts: 0,
      };
      bucket[field] += count;
      modelBuckets.set(key, bucket);
    };
    for (const row of tokenRows) add(row, "tokens");
    for (const row of turnRows) add(row, "turns");
    for (const row of promptRows) add(row, "prompts");
    for (const row of archivedTokenRows) add(row, "tokens");
    for (const row of archivedTurnRows) add(row, "turns");
    for (const row of archivedPromptRows) add(row, "prompts");

    const models: UsageModelBucket[] = [...modelBuckets.values()]
      .toSorted((left, right) => left.minute.localeCompare(right.minute))
      .map((bucket) => ({
        minute: bucket.minute,
        provider: bucket.provider,
        model: bucket.model,
        reasoning: bucket.reasoning,
        tokens: bucket.tokens,
        turns: bucket.turns,
        prompts: bucket.prompts,
      }));

    const skillRowsByMinute = new Map<string, MinuteSkillMessageRow[]>();
    for (const row of skillMessageRows) {
      if (!row.minute) continue;
      const rows = skillRowsByMinute.get(row.minute) ?? [];
      rows.push(row);
      skillRowsByMinute.set(row.minute, rows);
    }
    const skillBuckets = new Map<
      string,
      { minute: string; name: string; kind: "skill" | "agent"; runs: number }
    >();
    const addSkill = (
      minute: string,
      name: string,
      kind: "skill" | "agent",
      runs: number,
    ): void => {
      if (runs <= 0) return;
      const boundedName = name.slice(0, USAGE_DIMENSION_MAX_LENGTH);
      const key = [minute, boundedName, kind].join("\u0000");
      const bucket = skillBuckets.get(key) ?? { minute, name: boundedName, kind, runs: 0 };
      bucket.runs += runs;
      skillBuckets.set(key, bucket);
    };
    for (const [minute, rows] of skillRowsByMinute) {
      for (const usage of aggregateProfileSkillUsageRows(rows)) {
        addSkill(minute, usage.name, usage.kind, usage.runCount);
      }
    }
    for (const row of archivedSkillRows) {
      const name = row.name?.trim();
      if (!row.minute || !name || (row.kind !== "skill" && row.kind !== "agent")) continue;
      addSkill(row.minute, name, row.kind, toCount(row.count));
    }
    const skills: UsageSkillBucket[] = [...skillBuckets.values()].toSorted((left, right) =>
      left.minute.localeCompare(right.minute),
    );

    return { models, skills };
  });
}

export function createAccountUsageReporter(deps: AccountUsageReporterDeps): AccountUsageReporter {
  const { sql, baseDir } = deps;
  const credentialDir = accountStateDirectory(baseDir, deps.devUrl);
  const debounceMs = deps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const failureBackoffMs = deps.failureBackoffMs ?? DEFAULT_FAILURE_BACKOFF_MS;
  const backfillMs = (deps.backfillDays ?? DEFAULT_BACKFILL_DAYS) * 86_400_000;
  const now = deps.now ?? Date.now;
  const log =
    deps.log ??
    ((message: string, data?: Record<string, unknown>) => {
      console.warn(message, data ?? {});
    });

  const isSignedIn =
    deps.isSignedIn ?? (async () => (await readAccountCredentials(credentialDir)) !== undefined);

  const resolveEnvironment =
    deps.environmentId ?? (() => resolveEnvironmentId(baseDir, deps.devUrl));

  // Watermark is per account, workspace and user; any switch forces a full backfill, which is idempotent.
  const resolveAccountIdentity =
    deps.accountIdentity ??
    (async (): Promise<string | null> => {
      const stored = await readAccountFile(credentialDir);
      if (!stored?.organizationId || !stored.userId) return null;
      return `${stored.accountUrl}#${stored.organizationId}#${stored.userId}`;
    });

  const push =
    deps.push ??
    (async (request: PushUsageRequest, expectedIdentity: string | null) => {
      // The URL stored at sign-in wins so the reporter talks to the session's account; configured URL is the fallback.
      const stored = await readAccountCredentials(credentialDir);
      if (
        !stored ||
        `${stored.accountUrl}#${stored.organizationId}#${stored.userId}` !== expectedIdentity
      )
        throw new Error("Usage account changed");
      const accountUrl = stored.accountUrl ?? deps.accountUrl ?? resolveAccountUrl();
      const client = deps.client ?? createServerAccountClient(accountUrl);
      await withFreshAccessToken(
        { baseDir: credentialDir, client, expectedIdentity: stored },
        async (accessToken) => {
          await client.pushUsage(accessToken, request);
        },
      );
    });

  const readSyncState = () =>
    Effect.runPromise(
      sql<SyncStateRow>`
        SELECT
          watermark_minute AS watermarkMinute,
          last_failure_at AS lastFailureAt,
          account_identity AS accountIdentity
        FROM account_usage_sync
        WHERE id = 1
      `.pipe(Effect.map((rows) => rows[0])),
    );

  const writeSuccess = (watermarkMinute: string, accountIdentity: string | null) =>
    Effect.runPromise(
      sql`
        INSERT INTO account_usage_sync (id, watermark_minute, last_failure_at, account_identity)
        VALUES (1, ${watermarkMinute}, NULL, ${accountIdentity})
        ON CONFLICT (id) DO UPDATE SET
          watermark_minute = ${watermarkMinute},
          last_failure_at = NULL,
          account_identity = ${accountIdentity}
      `,
    );

  const writeFailure = (lastFailureAt: string) =>
    Effect.runPromise(
      sql`
        INSERT INTO account_usage_sync (id, watermark_minute, last_failure_at)
        VALUES (1, NULL, ${lastFailureAt})
        ON CONFLICT (id) DO UPDATE SET last_failure_at = ${lastFailureAt}
      `,
    );

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let rerunAfterFlight = false;
  let inFlightBypassesBackoff = false;
  let bypassAfterFlight:
    | { readonly promise: Promise<void>; readonly resolve: () => void }
    | undefined;
  let failureStreak = 0;
  let cachedEnvironmentId: string | undefined;
  let localWorkStartedAtMs: number | undefined;
  let lastLocalWorkMs = 0;
  let lastLocalWorkEndedAtMs: number | undefined;
  let lastSlowLocalWorkLogAtMs: number | undefined;

  function finishLocalWork(fromMinute: string | undefined): void {
    if (localWorkStartedAtMs === undefined) return;
    const endedAtMs = now();
    const durationMs = Math.max(0, endedAtMs - localWorkStartedAtMs);
    localWorkStartedAtMs = undefined;
    lastLocalWorkMs = durationMs;
    lastLocalWorkEndedAtMs = endedAtMs;
    if (
      durationMs >= SLOW_LOCAL_WORK_MS &&
      (lastSlowLocalWorkLogAtMs === undefined ||
        endedAtMs - lastSlowLocalWorkLogAtMs >= SLOW_LOCAL_WORK_LOG_INTERVAL_MS)
    ) {
      lastSlowLocalWorkLogAtMs = endedAtMs;
      log("account usage flush spent a long time on local work; pacing later flushes", {
        durationMs,
        ...(fromMinute !== undefined ? { fromMinute } : {}),
      });
    }
  }

  function nextFlushDelayMs(): number {
    if (lastLocalWorkEndedAtMs === undefined) return debounceMs;
    const gapMs = Math.min(LOCAL_WORK_PACING_MULTIPLE * lastLocalWorkMs, MAX_PACED_FLUSH_GAP_MS);
    // Clamped to the gap itself so a clock step backwards cannot stall syncing.
    const remainingMs = Math.min(gapMs, lastLocalWorkEndedAtMs + gapMs - now());
    return Math.max(debounceMs, remainingMs);
  }

  async function flush(options: { readonly bypassBackoff: boolean }): Promise<void> {
    let windowFromMinute: string | undefined;
    try {
      if (!(await isSignedIn())) return;

      const state = await readSyncState();
      if (!options.bypassBackoff && state?.lastFailureAt) {
        const failedAtMs = Date.parse(state.lastFailureAt);
        if (Number.isFinite(failedAtMs) && now() - failedAtMs < failureBackoffMs) {
          // Skipping loses nothing: the next flush recomputes from the watermark.
          return;
        }
      }

      const flushStartedAtMs = now();
      localWorkStartedAtMs = flushStartedAtMs;
      // A watermark from another identity, or with none, proves nothing; ignore it and backfill (buckets are idempotent).
      const currentIdentity = await resolveAccountIdentity();
      const watermarkIsForCurrentIdentity =
        state?.accountIdentity != null && state.accountIdentity === currentIdentity;
      const watermarkMs =
        watermarkIsForCurrentIdentity && state?.watermarkMinute
          ? Date.parse(state.watermarkMinute)
          : Number.NaN;
      let fromMinute = Number.isFinite(watermarkMs)
        ? minuteStartIso(watermarkMs - WATERMARK_SAFETY_LAP_MS)
        : minuteStartIso(flushStartedAtMs - backfillMs);

      if (currentIdentity != null) {
        // Imports carry historical timestamps the watermark cannot detect, so keep an identity-scoped scan checkpoint.
        const checkpointPath = join(
          credentialDir,
          "usage-sync",
          `${createHash("sha256").update(currentIdentity).digest("hex")}.json`,
        );
        let eventSequence = 0;
        try {
          const saved: unknown = JSON.parse(await readFile(checkpointPath, "utf8"));
          if (typeof saved !== "number" || !Number.isSafeInteger(saved) || saved < 0)
            throw new Error("Invalid usage event checkpoint");
          eventSequence = saved;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const [projection] = await Effect.runPromise(sql<{ sequence: number }>`
          SELECT last_applied_sequence AS sequence FROM projection_state WHERE projector = 'projection.hot'
        `);
        const projectedSequence = projection?.sequence ?? 0;
        const messages = await Effect.runPromise(sql<{ sequence: number; createdAt: string }>`
          SELECT sequence, json_extract(payload_json, '$.createdAt') AS createdAt
          FROM orchestration_events
          WHERE sequence > ${eventSequence}
            AND sequence <= ${projectedSequence}
            AND event_type = 'thread.message-sent'
            AND json_extract(payload_json, '$.role') = 'user'
            AND json_extract(payload_json, '$.source') = 'native'
            AND (json_extract(payload_json, '$.dispatchOrigin') IS NULL
              OR json_extract(payload_json, '$.dispatchOrigin') = 'user')
          ORDER BY sequence LIMIT 1000
        `);
        const scannedEvents = projectedSequence > eventSequence;
        for (const message of messages) {
          const createdAt = Date.parse(message.createdAt);
          if (Number.isFinite(createdAt)) {
            const minute = minuteStartIso(createdAt);
            if (minute < fromMinute) fromMinute = minute;
          }
          eventSequence = message.sequence;
        }
        if (messages.length < 1000) eventSequence = Math.max(eventSequence, projectedSequence);
        if (scannedEvents) {
          // Hand repair to the durable watermark before acking events; a crash between writes only repeats safe upserts.
          if (
            !Number.isFinite(watermarkMs) ||
            fromMinute < minuteStartIso(watermarkMs - WATERMARK_SAFETY_LAP_MS)
          )
            await writeSuccess(fromMinute, currentIdentity);
          await Effect.runPromise(
            writeFileStringAtomically({
              filePath: checkpointPath,
              contents: JSON.stringify(eventSequence),
            }),
          );
        }
      }

      windowFromMinute = fromMinute;
      const { models, skills } = await Effect.runPromise(collectUsageBuckets(sql, fromMinute));
      finishLocalWork(fromMinute);

      if (models.length > 0 || skills.length > 0) {
        cachedEnvironmentId ??= await resolveEnvironment();
        const environmentId = EnvironmentId.makeUnsafe(cachedEnvironmentId);
        const modelChunks = chunkByMinute(models, USAGE_PUSH_MAX_BUCKETS);
        const skillChunks = chunkByMinute(skills, USAGE_PUSH_MAX_BUCKETS);
        const pushCount = Math.max(modelChunks.length, skillChunks.length);
        // A minute can straddle chunks, so progress is the minute before the next chunk's first bucket.
        const chunkProgressMs = (
          chunks: readonly (readonly { readonly minute: string }[])[],
          index: number,
        ): number => {
          const nextMinute = chunks[index + 1]?.[0]?.minute;
          return nextMinute === undefined
            ? Number.POSITIVE_INFINITY
            : Date.parse(nextMinute) - 60_000;
        };
        for (let index = 0; index < pushCount; index += 1) {
          if (stopped) return;
          if (index > 0) {
            await new Promise<void>((resolve) =>
              setTimeout(resolve, deps.pushPaceMs ?? MULTI_PUSH_PACE_MS),
            );
            if (stopped) return;
          }
          await push(
            {
              environmentId,
              models: modelChunks[index] ?? [],
              skills: skillChunks[index] ?? [],
            },
            currentIdentity,
          );
          // Persist progress per chunk so a mid-backfill 429 resumes from the failed chunk instead of replaying history.
          if (index < pushCount - 1 && currentIdentity != null) {
            const progressMs = Math.min(
              chunkProgressMs(modelChunks, index),
              chunkProgressMs(skillChunks, index),
            );
            if (Number.isFinite(progressMs)) {
              await writeSuccess(minuteStartIso(progressMs), currentIdentity);
            }
          }
        }
      }

      // The current minute is still growing; the next flush's safety lap recovers it.
      if (currentIdentity != null) {
        await writeSuccess(minuteStartIso(flushStartedAtMs - 60_000), currentIdentity);
      }
      failureStreak = 0;
    } catch (error) {
      finishLocalWork(windowFromMinute);
      failureStreak += 1;
      if (failureStreak === 1) {
        log("account usage push failed; backing off until new activity", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      try {
        await writeFailure(new Date(now()).toISOString());
      } catch {}
    }
  }

  function runFlush(options: { readonly bypassBackoff: boolean }): Promise<void> {
    if (inFlight) {
      if (!options.bypassBackoff || inFlightBypassesBackoff) {
        rerunAfterFlight = true;
        return inFlight;
      }
      // Backoff may make the running flush skip, so run a bypassing flush after it and settle the caller then.
      if (!bypassAfterFlight) {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => {
          resolve = done;
        });
        bypassAfterFlight = { promise, resolve };
      }
      return bypassAfterFlight.promise;
    }
    inFlightBypassesBackoff = options.bypassBackoff;
    inFlight = flush(options).finally(() => {
      inFlight = undefined;
      inFlightBypassesBackoff = false;
      const bypass = bypassAfterFlight;
      bypassAfterFlight = undefined;
      if (bypass) {
        if (stopped) {
          bypass.resolve();
          return;
        }
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        rerunAfterFlight = false;
        void runFlush({ bypassBackoff: true }).then(bypass.resolve, bypass.resolve);
        return;
      }
      // A timer armed during the flush predates its cost; re-arm it so the pacing gap applies.
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
        rerunAfterFlight = true;
      }
      if (rerunAfterFlight && !stopped) {
        rerunAfterFlight = false;
        schedule();
      }
    });
    return inFlight;
  }

  function schedule(): void {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void runFlush({ bypassBackoff: false });
    }, nextFlushDelayMs());
    timer.unref?.();
  }

  const reporter: AccountUsageReporter = {
    notifyActivity() {
      if (stopped) return;
      try {
        schedule();
      } catch {
        // notifyActivity must never throw into event-dispatch paths.
      }
    },
    async flushNow() {
      if (stopped) return;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      await runFlush({ bypassBackoff: true });
    },
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };

  // Startup catch-up: activity from downtime sits behind the safety lap; signed out, the reporter stays inert.
  void isSignedIn()
    .then((signedIn) => {
      if (signedIn) reporter.notifyActivity();
    })
    .catch(() => {});

  return reporter;
}
