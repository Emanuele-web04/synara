import {
  selectMessageTextChunks,
  encodeMessageTextFallback,
  selectSegmentEndedAt,
  joinMessageTextChunks,
} from "../messageTextChunks.ts";
import { MessageId } from "@synara/contracts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";
import { Effect, Layer, Option, Schema } from "effect";

import {
  toPersistenceSqlError,
  toPersistenceSqlOrDecodeError,
  type ProjectionRepositoryError,
} from "../Errors.ts";
import {
  ProjectionThreadMessageDbRowSchema,
  projectionThreadMessageFromRow,
  type ProjectionThreadMessageDbRow,
} from "../projectionThreadMessageRow.ts";
import {
  GetNewestProjectionThreadMessageIdByTurnInput,
  GetProjectionThreadMessageInput,
  ProjectionThreadMessageRepository,
  type ProjectionThreadMessageRepositoryShape,
  DeleteProjectionThreadMessagesInput,
  ListProjectionThreadMessagesInput,
  ProjectionThreadMessage,
  ProjectionThreadMessageSegmentDbRow,
  type ProjectionThreadMessageTextSegment,
} from "../Services/ProjectionThreadMessages.ts";

const MessageTimestampRowSchema = Schema.Struct({
  messageAt: Schema.String,
});

const MessageIdRowSchema = Schema.Struct({
  messageId: MessageId,
});

const makeProjectionThreadMessageRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const upsertProjectionThreadMessageRow = SqlSchema.void({
    Request: ProjectionThreadMessage,
    execute: (row) => {
      const nextAttachmentsJson =
        row.attachments !== undefined ? JSON.stringify(row.attachments) : null;
      const nextSkillsJson = row.skills !== undefined ? JSON.stringify(row.skills) : null;
      const nextMentionsJson = row.mentions !== undefined ? JSON.stringify(row.mentions) : null;
      return sql`
        INSERT INTO projection_thread_messages (
          message_id,
          thread_id,
          turn_id,
          role,
          text,
          text_json,
          attachments_json,
          skills_json,
          mentions_json,
          async_user_input_json,
          dispatch_mode,
          dispatch_origin,
          starts_new_turn,
          is_streaming,
          source,
          sequence,
          created_at,
          updated_at
        )
        VALUES (
          ${row.messageId},
          ${row.threadId},
          ${row.turnId},
          ${row.role},
          ${row.text},
          ${encodeMessageTextFallback(row.text)},
          ${nextAttachmentsJson},
          ${nextSkillsJson},
          ${nextMentionsJson},
          ${row.asyncUserInput !== undefined ? JSON.stringify(row.asyncUserInput) : null},
          ${row.dispatchMode ?? null},
          ${row.dispatchOrigin ?? null},
          ${row.startsNewTurn === undefined ? null : row.startsNewTurn ? 1 : 0},
          ${row.isStreaming ? 1 : 0},
          ${row.source},
          ${row.sequence ?? null},
          ${row.createdAt},
          ${row.updatedAt}
        )
        ON CONFLICT (thread_id, message_id)
        DO UPDATE SET
          turn_id = excluded.turn_id,
          role = excluded.role,
          text = excluded.text,
          text_json = excluded.text_json,
          attachments_json = COALESCE(
            excluded.attachments_json,
            projection_thread_messages.attachments_json
          ),
          skills_json = COALESCE(
            excluded.skills_json,
            projection_thread_messages.skills_json
          ),
          mentions_json = COALESCE(
            excluded.mentions_json,
            projection_thread_messages.mentions_json
          ),
          async_user_input_json = COALESCE(excluded.async_user_input_json, projection_thread_messages.async_user_input_json),
          dispatch_mode = COALESCE(
            excluded.dispatch_mode,
            projection_thread_messages.dispatch_mode
          ),
          dispatch_origin = COALESCE(
            excluded.dispatch_origin,
            projection_thread_messages.dispatch_origin
          ),
          starts_new_turn = COALESCE(
            excluded.starts_new_turn,
            projection_thread_messages.starts_new_turn
          ),
          is_streaming = excluded.is_streaming,
          source = excluded.source,
          sequence = COALESCE(projection_thread_messages.sequence, excluded.sequence),
          created_at = excluded.created_at,
          updated_at = excluded.updated_at
      `;
    },
  });

  const listProjectionThreadMessageRows = SqlSchema.findAll({
    Request: ListProjectionThreadMessagesInput,
    Result: ProjectionThreadMessageDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          message_id AS "messageId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          role,
          text,
          text_json AS "encodedText",
          ${selectMessageTextChunks(sql, "projection_thread_messages")},
          attachments_json AS "attachments",
          skills_json AS "skills",
          mentions_json AS "mentions",
          async_user_input_json AS "asyncUserInput",
          dispatch_mode AS "dispatchMode",
          dispatch_origin AS "dispatchOrigin",
          starts_new_turn AS "startsNewTurn",
          is_streaming AS "isStreaming",
          source,
          sequence,
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM projection_thread_messages
        WHERE thread_id = ${threadId}
        ORDER BY
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
          sequence ASC,
          created_at ASC,
          message_id ASC
      `,
  });

  const getLatestProjectionThreadUserMessageAtRow = SqlSchema.findOneOption({
    Request: ListProjectionThreadMessagesInput,
    Result: MessageTimestampRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          created_at AS "messageAt"
        FROM projection_thread_messages
        WHERE thread_id = ${threadId}
          AND role = 'user'
        ORDER BY
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
          sequence DESC,
          created_at DESC,
          message_id DESC
        LIMIT 1
      `,
  });

  // Served by idx_projection_thread_messages_turn_activity (thread_id, turn_id).
  const getNewestProjectionThreadMessageIdByTurnRow = SqlSchema.findOneOption({
    Request: GetNewestProjectionThreadMessageIdByTurnInput,
    Result: MessageIdRowSchema,
    execute: ({ threadId, turnId, role }) =>
      sql`
        SELECT
          message_id AS "messageId"
        FROM projection_thread_messages
        WHERE thread_id = ${threadId}
          AND turn_id = ${turnId}
          AND role = ${role}
        ORDER BY
          CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
          sequence DESC,
          created_at DESC,
          message_id DESC
        LIMIT 1
      `,
  });

  const getLatestHumanMessageAtRow = SqlSchema.findOneOption({
    Request: ListProjectionThreadMessagesInput,
    Result: MessageTimestampRowSchema,
    execute: ({ threadId }) => sql`
      SELECT MAX(created_at, updated_at) AS "messageAt"
      FROM projection_thread_messages
      WHERE thread_id = ${threadId}
        AND role = 'user'
        AND (dispatch_origin IS NULL OR dispatch_origin = 'user')
      ORDER BY "messageAt" DESC
      LIMIT 1
    `,
  });

  // Mirrors `isSilentCoordinatorCheckinReply`: trim, drop trailing whitespace, `.`, `!` and `…`,
  // then compare case-insensitively. A finished message's `text` column holds its whole text.
  const getLatestSpokenAssistantMessageAtRow = SqlSchema.findOneOption({
    Request: ListProjectionThreadMessagesInput,
    Result: MessageTimestampRowSchema,
    execute: ({ threadId }) => sql`
      SELECT created_at AS "messageAt"
      FROM projection_thread_messages
      WHERE thread_id = ${threadId}
        AND role = 'assistant'
        AND is_streaming = 0
        AND UPPER(
          LTRIM(
            RTRIM(text, char(32, 9, 10, 11, 12, 13, 160, 46, 33, 8230)),
            char(32, 9, 10, 11, 12, 13, 160)
          )
        ) NOT IN ('', 'SILENT')
      ORDER BY
        CASE WHEN sequence IS NULL THEN 0 ELSE 1 END DESC,
        sequence DESC,
        created_at DESC,
        message_id DESC
      LIMIT 1
    `,
  });

  const getProjectionThreadMessageRow = SqlSchema.findOneOption({
    Request: GetProjectionThreadMessageInput,
    Result: ProjectionThreadMessageDbRowSchema,
    execute: ({ threadId, messageId }) =>
      sql`
        SELECT
          message_id AS "messageId",
          thread_id AS "threadId",
          turn_id AS "turnId",
          role,
          text,
          text_json AS "encodedText",
          ${selectMessageTextChunks(sql, "projection_thread_messages")},
          attachments_json AS "attachments",
          skills_json AS "skills",
          mentions_json AS "mentions",
          async_user_input_json AS "asyncUserInput",
          dispatch_mode AS "dispatchMode",
          dispatch_origin AS "dispatchOrigin",
          starts_new_turn AS "startsNewTurn",
          is_streaming AS "isStreaming",
          source,
          sequence,
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM projection_thread_messages
        WHERE thread_id = ${threadId}
          AND message_id = ${messageId}
        LIMIT 1
      `,
  });

  const deleteProjectionThreadMessageRows = SqlSchema.void({
    Request: DeleteProjectionThreadMessagesInput,
    execute: ({ threadId }) =>
      sql`
        DELETE FROM projection_thread_messages
        WHERE thread_id = ${threadId}
      `,
  });

  const deleteMessageTextSegmentRows = SqlSchema.void({
    Request: DeleteProjectionThreadMessagesInput,
    execute: ({ threadId }) =>
      sql`
        DELETE FROM message_text_segments
        WHERE thread_id = ${threadId}
      `,
  });

  const listMessageTextSegmentRowsQuery = SqlSchema.findAll({
    Request: ListProjectionThreadMessagesInput,
    Result: ProjectionThreadMessageSegmentDbRow,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          message_id AS "messageId",
          sequence,
          started_at AS "startedAt",
          ${selectSegmentEndedAt(sql, "message_text_segments")},
          text,
          text_json AS "encodedText",
          ${selectMessageTextChunks(sql, "message_text_segments", true)}
        FROM message_text_segments
        WHERE thread_id = ${threadId}
        ORDER BY sequence ASC, message_id ASC
      `,
  });

  const getMessageTextSegmentRowsQuery = SqlSchema.findAll({
    Request: GetProjectionThreadMessageInput,
    Result: ProjectionThreadMessageSegmentDbRow,
    execute: ({ threadId, messageId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          message_id AS "messageId",
          sequence,
          started_at AS "startedAt",
          ${selectSegmentEndedAt(sql, "message_text_segments")},
          text,
          text_json AS "encodedText",
          ${selectMessageTextChunks(sql, "message_text_segments", true)}
        FROM message_text_segments
        WHERE thread_id = ${threadId}
          AND message_id = ${messageId}
        ORDER BY sequence ASC
      `,
  });

  const listMessageTextSegmentRows = (
    input: ListProjectionThreadMessagesInput,
  ): Effect.Effect<
    ReadonlyArray<ProjectionThreadMessageSegmentDbRow>,
    ProjectionRepositoryError,
    never
  > =>
    listMessageTextSegmentRowsQuery(input).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionThreadMessageRepository.listMessageTextSegments:query",
          "ProjectionThreadMessageRepository.listMessageTextSegments:decodeRows",
        ),
      ),
    );

  const attachTextSegmentsToRows = (
    rows: ReadonlyArray<ProjectionThreadMessageDbRow>,
    segments: ReadonlyArray<ProjectionThreadMessageSegmentDbRow>,
  ): ReadonlyArray<ProjectionThreadMessageDbRow> => {
    if (segments.length === 0) {
      return rows;
    }
    const segmentsByMessage = new Map<string, ProjectionThreadMessageTextSegment[]>();
    for (const segment of segments) {
      const key = JSON.stringify([segment.threadId, segment.messageId]);
      const existing = segmentsByMessage.get(key);
      const entry = {
        sequence: segment.sequence,
        startedAt: segment.startedAt,
        endedAt: segment.endedAt,
        text: joinMessageTextChunks(segment),
      };
      if (existing) {
        existing.push(entry);
      } else {
        segmentsByMessage.set(key, [entry]);
      }
    }
    return rows.map((row) => {
      const rowSegments = segmentsByMessage.get(JSON.stringify([row.threadId, row.messageId]));
      return rowSegments ? { ...row, textSegments: rowSegments } : row;
    });
  };

  const upsert: ProjectionThreadMessageRepositoryShape["upsert"] = (row) =>
    sql
      .withTransaction(
        upsertProjectionThreadMessageRow(row).pipe(
          Effect.andThen(
            sql`DELETE FROM message_text_chunks WHERE thread_id = ${row.threadId} AND message_id = ${row.messageId}`,
          ),
        ),
      )
      .pipe(
        Effect.mapError(toPersistenceSqlError("ProjectionThreadMessageRepository.upsert:query")),
      );

  const getByThreadAndMessageId: ProjectionThreadMessageRepositoryShape["getByThreadAndMessageId"] =
    (input) =>
      getProjectionThreadMessageRow(input).pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectionThreadMessageRepository.getByThreadAndMessageId:query"),
        ),
        Effect.flatMap((row) =>
          getMessageTextSegmentRowsQuery(input).pipe(
            Effect.mapError(
              toPersistenceSqlOrDecodeError(
                "ProjectionThreadMessageRepository.getMessageTextSegments:query",
                "ProjectionThreadMessageRepository.getMessageTextSegments:decodeRows",
              ),
            ),
            Effect.map((segments) =>
              Option.map(row, (messageRow) =>
                projectionThreadMessageFromRow(
                  attachTextSegmentsToRows([messageRow], segments)[0]!,
                ),
              ),
            ),
          ),
        ),
      );

  const listByThreadId: ProjectionThreadMessageRepositoryShape["listByThreadId"] = (input) =>
    listProjectionThreadMessageRows(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.listByThreadId:query"),
      ),
      Effect.flatMap((rows) =>
        listMessageTextSegmentRows(input).pipe(
          Effect.map((segments) =>
            attachTextSegmentsToRows(rows, segments).map(projectionThreadMessageFromRow),
          ),
        ),
      ),
    );

  const getNewestIdByThreadTurnRole: ProjectionThreadMessageRepositoryShape["getNewestIdByThreadTurnRole"] =
    (input) =>
      getNewestProjectionThreadMessageIdByTurnRow(input).pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionThreadMessageRepository.getNewestIdByThreadTurnRole:query",
            "ProjectionThreadMessageRepository.getNewestIdByThreadTurnRole:decodeRow",
          ),
        ),
        Effect.map(Option.map((row) => row.messageId)),
      );

  const getLatestUserMessageAt: ProjectionThreadMessageRepositoryShape["getLatestUserMessageAt"] = (
    input,
  ) =>
    getLatestProjectionThreadUserMessageAtRow(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.getLatestUserMessageAt:query"),
      ),
      Effect.map(Option.match({ onNone: () => null, onSome: (row) => row.messageAt })),
    );

  const getLatestHumanMessageAt: ProjectionThreadMessageRepositoryShape["getLatestHumanMessageAt"] =
    (input) =>
      getLatestHumanMessageAtRow(input).pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectionThreadMessageRepository.getLatestHumanMessageAt:query"),
        ),
        Effect.map(Option.match({ onNone: () => null, onSome: (row) => row.messageAt })),
      );

  const getLatestSpokenAssistantMessageAt: ProjectionThreadMessageRepositoryShape["getLatestSpokenAssistantMessageAt"] =
    (input) =>
      getLatestSpokenAssistantMessageAtRow(input).pipe(
        Effect.mapError(
          toPersistenceSqlError(
            "ProjectionThreadMessageRepository.getLatestSpokenAssistantMessageAt:query",
          ),
        ),
        Effect.map(Option.match({ onNone: () => null, onSome: (row) => row.messageAt })),
      );

  const deleteByThreadId: ProjectionThreadMessageRepositoryShape["deleteByThreadId"] = (input) =>
    deleteProjectionThreadMessageRows(input).pipe(
      Effect.flatMap(() => deleteMessageTextSegmentRows(input)),
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadMessageRepository.deleteByThreadId:query"),
      ),
    );

  return {
    upsert,
    getByThreadAndMessageId,
    getNewestIdByThreadTurnRole,
    listByThreadId,
    getLatestUserMessageAt,
    getLatestHumanMessageAt,
    getLatestSpokenAssistantMessageAt,
    deleteByThreadId,
  } satisfies ProjectionThreadMessageRepositoryShape;
});

export const ProjectionThreadMessageRepositoryLive = Layer.effect(
  ProjectionThreadMessageRepository,
  makeProjectionThreadMessageRepository,
);
