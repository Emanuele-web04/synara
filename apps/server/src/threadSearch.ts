import {
  ORCHESTRATION_SEARCH_THREADS_MAX_EXCERPT_LENGTH,
  ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT,
  type OrchestrationSearchThreadsInput,
  type OrchestrationSearchThreadsResult,
  ThreadId,
} from "@synara/contracts";
import { Effect, Layer, ServiceMap } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { type PersistenceSqlError, toPersistenceSqlError } from "./persistence/Errors.ts";

const DEFAULT_LIMIT = 20;
const EXCERPT_CONTEXT_BEFORE = 80;
const ELLIPSIS = "...";

interface SearchRow {
  readonly threadId: string;
  readonly body: string;
  readonly matchCount: number;
}

function normalizeWhitespace(value: string): string {
  return value.trim().replaceAll(/\s+/g, " ");
}

export function tokenizeThreadSearchQuery(query: string): string[] {
  const tokens = normalizeWhitespace(query)
    .toLowerCase()
    .split(" ")
    .filter((token) => token.length > 0);
  return [...new Set(tokens)];
}

export function buildThreadSearchExcerpt(
  text: string,
  query: string,
  tokens: readonly string[],
): string {
  const display = normalizeWhitespace(text);
  const maxBody = ORCHESTRATION_SEARCH_THREADS_MAX_EXCERPT_LENGTH - ELLIPSIS.length * 2;
  if (display.length <= ORCHESTRATION_SEARCH_THREADS_MAX_EXCERPT_LENGTH) {
    return display;
  }
  const lower = display.toLowerCase();
  let hitIndex = lower.indexOf(normalizeWhitespace(query).toLowerCase());
  if (hitIndex < 0) {
    const tokenIndexes = tokens.map((token) => lower.indexOf(token)).filter((index) => index >= 0);
    hitIndex = tokenIndexes.length > 0 ? Math.min(...tokenIndexes) : 0;
  }
  const start = Math.min(
    Math.max(0, hitIndex - EXCERPT_CONTEXT_BEFORE),
    Math.max(0, display.length - maxBody),
  );
  const end = Math.min(display.length, start + maxBody);
  const prefix = start > 0 ? ELLIPSIS : "";
  const suffix = end < display.length ? ELLIPSIS : "";
  return `${prefix}${display.slice(start, end).trim()}${suffix}`;
}

export interface ThreadSearchQueryShape {
  readonly searchThreads: (
    input: OrchestrationSearchThreadsInput,
  ) => Effect.Effect<OrchestrationSearchThreadsResult, PersistenceSqlError>;
}

export class ThreadSearchQuery extends ServiceMap.Service<
  ThreadSearchQuery,
  ThreadSearchQueryShape
>()("synara/threadSearch/ThreadSearchQuery") {}

export const makeThreadSearchQuery = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const searchThreads: ThreadSearchQueryShape["searchThreads"] = (input) =>
    Effect.gen(function* () {
      const tokens = tokenizeThreadSearchQuery(input.query);
      if (tokens.length === 0) {
        return { matches: [] };
      }
      const limit = Math.min(input.limit ?? DEFAULT_LIMIT, ORCHESTRATION_SEARCH_THREADS_MAX_LIMIT);
      // Prefilter plain-text rows with escaped LIKE (longest token first) so misses avoid lower() allocations,
      // then confirm with exact instr(lower(...)) for NUL/text_json fidelity.
      const tokensBySelectivity = tokens.toSorted((left, right) => right.length - left.length);
      const bodyExpr = sql`CASE WHEN messages.text_json IS NOT NULL THEN json_extract(messages.text_json, '$') ELSE messages.text END`;
      const likePrefilters = tokensBySelectivity
        .filter((token) => !token.includes("\0"))
        .map((token) => {
          const escaped = token
            .replaceAll("\\", "\\\\")
            .replaceAll("%", "\\%")
            .replaceAll("_", "\\_");
          return sql`(messages.text_json IS NOT NULL OR messages.text LIKE ${`%${escaped}%`} ESCAPE '\\')`;
        });
      // Literal substring matching avoids LIKE wildcards and truncation at NUL; text_json holds bodies with NULs or lone surrogates.
      const tokenPredicates = sql.join(
        " AND ",
        false,
      )([
        ...likePrefilters,
        ...tokensBySelectivity.map((token) => sql`instr(lower(${bodyExpr}), ${token}) > 0`),
      ]);
      const rows = yield* sql<SearchRow>`
        WITH hits AS (
          SELECT
            messages.rowid AS message_rowid,
            messages.thread_id,
            messages.message_id,
            messages.role,
            messages.created_at,
            threads.updated_at AS thread_updated_at
          FROM projection_thread_messages AS messages
          INNER JOIN projection_threads AS threads
            ON threads.thread_id = messages.thread_id
          INNER JOIN projection_projects AS projects
            ON projects.project_id = threads.project_id
          WHERE threads.deleted_at IS NULL
            AND threads.archived_at IS NULL
            AND threads.parent_thread_id IS NULL
            AND projects.deleted_at IS NULL
            AND messages.is_streaming = 0
            AND messages.role IN ('user', 'assistant')
            AND ${tokenPredicates}
        ),
        ranked AS (
          SELECT
            message_rowid,
            thread_id,
            thread_updated_at,
            COUNT(*) OVER (PARTITION BY thread_id) AS match_count,
            ROW_NUMBER() OVER (
              PARTITION BY thread_id
              ORDER BY CASE role WHEN 'user' THEN 0 ELSE 1 END, created_at DESC, message_id
            ) AS thread_rank
          FROM hits
        ),
        top_matches AS (
          SELECT message_rowid, thread_id, thread_updated_at, match_count
          FROM ranked
          WHERE thread_rank = 1
          ORDER BY thread_updated_at DESC, thread_id
          LIMIT ${limit}
        )
        SELECT
          top_matches.thread_id AS "threadId",
          CASE WHEN messages.text_json IS NOT NULL THEN json_extract(messages.text_json, '$') ELSE messages.text END AS body,
          top_matches.match_count AS "matchCount"
        FROM top_matches
        INNER JOIN projection_thread_messages AS messages
          ON messages.rowid = top_matches.message_rowid
        ORDER BY top_matches.thread_updated_at DESC, top_matches.thread_id
      `.pipe(Effect.mapError(toPersistenceSqlError("ThreadSearchQuery.searchThreads")));

      return {
        matches: rows.map((row) => ({
          threadId: ThreadId.makeUnsafe(row.threadId),
          excerpt: buildThreadSearchExcerpt(row.body, input.query, tokens),
          matchCount: row.matchCount,
        })),
      };
    });

  return { searchThreads } satisfies ThreadSearchQueryShape;
});

export const ThreadSearchQueryLive = Layer.effect(ThreadSearchQuery, makeThreadSearchQuery);
