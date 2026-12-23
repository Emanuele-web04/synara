import {
  type CanvasMediaItem,
  type CanvasMediaKind,
  INLINE_VISUAL_ACTIVITY_KIND,
  InlineVisualActivityPayload,
  ThreadId,
} from "@synara/contracts";
import { Effect, Layer, Option, Schema, ServiceMap } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { artifactOwner, artifactOwnerScope } from "./artifacts";
import { type PersistenceSqlError, toPersistenceSqlError } from "./persistence/Errors";

interface CanvasMediaRow {
  readonly kind: CanvasMediaKind;
  readonly id: string;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly title: string;
  readonly payload: string | null;
  readonly updatedAt: string;
  readonly total: number;
}

export interface CanvasMediaQueryShape {
  readonly list: (input: {
    readonly kind?: CanvasMediaKind | undefined;
    readonly search?: string | undefined;
    readonly limit: number;
  }) => Effect.Effect<
    { readonly items: readonly CanvasMediaItem[]; readonly total: number },
    PersistenceSqlError
  >;
}

export class CanvasMediaQuery extends ServiceMap.Service<CanvasMediaQuery, CanvasMediaQueryShape>()(
  "synara/canvasMediaQuery/CanvasMediaQuery",
) {}

const decodeVisual = Schema.decodeUnknownOption(Schema.fromJsonString(InlineVisualActivityPayload));

function toMediaItem(row: CanvasMediaRow): CanvasMediaItem[] {
  const source = {
    id: row.id,
    threadId: ThreadId.makeUnsafe(row.threadId),
    threadTitle: row.threadTitle,
    updatedAt: row.updatedAt,
  };
  if (row.kind !== "artifact") return [{ ...source, kind: row.kind, title: row.title }];
  const visual = Option.getOrNull(decodeVisual(row.payload));
  return visual ? [{ ...source, kind: "artifact", visual }] : [];
}

export const makeCanvasMediaQuery = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const list: CanvasMediaQueryShape["list"] = ({ kind, search, limit }) =>
    Effect.gen(function* () {
      const owner = artifactOwner();
      const ownerScope = owner ? artifactOwnerScope(owner) : null;
      const needle = search?.trim().toLowerCase() ?? "";
      const library = sql`
        WITH live_threads AS (
          SELECT threads.thread_id, threads.title
          FROM projection_threads AS threads
          INNER JOIN projection_projects AS projects ON projects.project_id = threads.project_id
          WHERE threads.deleted_at IS NULL
            AND threads.archived_at IS NULL
            AND projects.deleted_at IS NULL
        ),
        artifact_revisions AS (
          SELECT
            json_extract(payload_json, '$.artifactId') AS id,
            thread_id,
            json_extract(payload_json, '$.title') AS title,
            payload_json AS payload,
            created_at AS updated_at,
            ROW_NUMBER() OVER (
              PARTITION BY thread_id, json_extract(payload_json, '$.artifactId')
              ORDER BY sequence DESC, created_at DESC, activity_id DESC
            ) AS revision_rank
          FROM projection_thread_activities
          WHERE kind = ${INLINE_VISUAL_ACTIVITY_KIND}
            AND json_extract(payload_json, '$.artifactId') IS NOT NULL
            AND (
              json_extract(payload_json, '$.format') = 'website'
              OR (
                json_extract(payload_json, '$.format') = 'artifact'
                AND json_extract(payload_json, '$.artifactOwnerScope') = ${ownerScope}
              )
            )
        ),
        media AS (
          SELECT 'artifact' AS kind, id, thread_id, title, payload, updated_at
          FROM artifact_revisions
          WHERE revision_rank = 1
          UNION ALL
          SELECT
            CASE kind WHEN 'image' THEN 'image' ELSE 'pdf' END,
            attachment_id,
            owner_thread_id,
            original_name,
            NULL,
            claimed_at
          FROM managed_attachment_blobs
          WHERE state = 'claimed' AND (kind = 'image' OR mime_type = 'application/pdf')
        )
      `;
      // SQLite lower() is ASCII-only. Fold just the distinct non-ASCII names here so SQLite can still count and page the results.
      const names = needle
        ? yield* sql<{ readonly title: string }>`
            ${library}
            SELECT title FROM live_threads WHERE title GLOB '*[^ -~]*'
            UNION
            SELECT title FROM media WHERE title GLOB '*[^ -~]*'
          `.pipe(Effect.mapError(toPersistenceSqlError("CanvasMediaQuery.searchNames")))
        : [];
      const matches = JSON.stringify(
        names.flatMap(({ title }) => (title.toLowerCase().includes(needle) ? [title] : [])),
      );
      const rows = yield* sql<CanvasMediaRow>`
        ${library},
        matching_names AS (SELECT value FROM json_each(${matches}))
        SELECT
          media.kind,
          media.id,
          media.thread_id AS "threadId",
          live_threads.title AS "threadTitle",
          media.title,
          media.payload,
          media.updated_at AS "updatedAt",
          COUNT(*) OVER () AS total
        FROM media
        INNER JOIN live_threads ON live_threads.thread_id = media.thread_id
        WHERE (${kind ?? null} IS NULL OR media.kind = ${kind ?? null})
          AND (
            ${needle} = ''
            OR instr(lower(media.title), ${needle}) > 0
            OR instr(lower(live_threads.title), ${needle}) > 0
            OR media.title IN matching_names
            OR live_threads.title IN matching_names
          )
        ORDER BY media.updated_at DESC, media.id
        LIMIT ${limit}
      `.pipe(Effect.mapError(toPersistenceSqlError("CanvasMediaQuery.list")));
      return { items: rows.flatMap(toMediaItem), total: rows[0]?.total ?? 0 };
    });

  return { list } satisfies CanvasMediaQueryShape;
});

export const CanvasMediaQueryLive = Layer.effect(CanvasMediaQuery, makeCanvasMediaQuery);
