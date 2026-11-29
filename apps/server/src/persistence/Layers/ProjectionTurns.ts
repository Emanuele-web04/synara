import { MessageId, OrchestrationCheckpointFile, ThreadId, TurnId } from "@synara/contracts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";
import { Effect, Layer, Option, Schema, Struct } from "effect";
import * as SchemaGetter from "effect/SchemaGetter";

import { toPersistenceSqlError, toPersistenceSqlOrDecodeError } from "../Errors.ts";
import {
  ClearCheckpointTurnConflictInput,
  DeleteProjectionTurnsByThreadInput,
  GetProjectionPendingTurnStartInput,
  GetProjectionTurnByTurnIdInput,
  ListProjectionTurnsByThreadInput,
  ProjectionAgentWaitSnapshot,
  ProjectionAgentWaitTarget,
  ProjectionPendingTurnStart,
  ProjectionTurn,
  ProjectionTurnById,
  ProjectionTurnState,
  ProjectionTurnRepository,
  type ProjectionTurnRepositoryShape,
} from "../Services/ProjectionTurns.ts";

const SqliteBoolean = Schema.Number.pipe(
  Schema.decodeTo(Schema.Boolean, {
    decode: SchemaGetter.transform((value) => value !== 0),
    encode: SchemaGetter.transform((value) => (value ? 1 : 0)),
  }),
);

const ProjectionTurnDbRowSchema = Schema.Struct({
  ...ProjectionTurn.fields,
  startedWithoutGitWorkspace: SqliteBoolean,
  checkpointFiles: Schema.fromJsonString(Schema.Array(OrchestrationCheckpointFile)),
});

const ProjectionTurnByIdRequestSchema = ProjectionTurnById.mapFields(
  Struct.assign({
    checkpointFiles: Schema.fromJsonString(Schema.Array(OrchestrationCheckpointFile)),
  }),
);

const ProjectionTurnByIdDbRowSchema = Schema.Struct({
  ...ProjectionTurnById.fields,
  startedWithoutGitWorkspace: SqliteBoolean,
  checkpointFiles: Schema.fromJsonString(Schema.Array(OrchestrationCheckpointFile)),
});

const ProjectionPendingTurnStartDbRowSchema = Schema.Struct({
  ...ProjectionPendingTurnStart.fields,
  startedWithoutGitWorkspace: SqliteBoolean,
});

const ProjectionWaitTurnDbRowSchema = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.NullOr(TurnId),
  state: Schema.NullOr(ProjectionTurnState),
});

const makeProjectionTurnRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const upsertProjectionTurnById = SqlSchema.void({
    Request: ProjectionTurnByIdRequestSchema,
    execute: (row) =>
      sql`
        INSERT INTO projection_turns (
          thread_id,
          turn_id,
          pending_message_id,
          source_proposed_plan_thread_id,
          source_proposed_plan_id,
          assistant_message_id,
          state,
          requested_at,
          started_at,
          completed_at,
          started_without_git_workspace,
          checkpoint_turn_count,
          checkpoint_ref,
          checkpoint_status,
          checkpoint_files_json
        )
        VALUES (
          ${row.threadId},
          ${row.turnId},
          ${row.pendingMessageId},
          ${row.sourceProposedPlanThreadId},
          ${row.sourceProposedPlanId},
          ${row.assistantMessageId},
          ${row.state},
          ${row.requestedAt},
          ${row.startedAt},
          ${row.completedAt},
          ${row.startedWithoutGitWorkspace === true ? 1 : 0},
          ${row.checkpointTurnCount},
          ${row.checkpointRef},
          ${row.checkpointStatus},
          ${row.checkpointFiles}
        )
        ON CONFLICT (thread_id, turn_id)
        DO UPDATE SET
          pending_message_id = excluded.pending_message_id,
          source_proposed_plan_thread_id = excluded.source_proposed_plan_thread_id,
          source_proposed_plan_id = excluded.source_proposed_plan_id,
          assistant_message_id = excluded.assistant_message_id,
          state = excluded.state,
          requested_at = excluded.requested_at,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          started_without_git_workspace = CASE
            WHEN projection_turns.started_without_git_workspace <> 0
              OR excluded.started_without_git_workspace <> 0
            THEN 1
            ELSE 0
          END,
          checkpoint_turn_count = excluded.checkpoint_turn_count,
          checkpoint_ref = excluded.checkpoint_ref,
          checkpoint_status = excluded.checkpoint_status,
          checkpoint_files_json = excluded.checkpoint_files_json
      `,
  });

  const clearPendingProjectionTurnsByThread = SqlSchema.void({
    Request: DeleteProjectionTurnsByThreadInput,
    execute: ({ threadId }) =>
      sql`
        DELETE FROM projection_turns
        WHERE thread_id = ${threadId}
          AND turn_id IS NULL
          AND state = 'pending'
          AND checkpoint_turn_count IS NULL
      `,
  });

  const insertPendingProjectionTurn = SqlSchema.void({
    Request: ProjectionPendingTurnStart,
    execute: (row) =>
      sql`
        INSERT INTO projection_turns (
          thread_id,
          turn_id,
          pending_message_id,
          source_proposed_plan_thread_id,
          source_proposed_plan_id,
          assistant_message_id,
          state,
          requested_at,
          started_at,
          completed_at,
          started_without_git_workspace,
          checkpoint_turn_count,
          checkpoint_ref,
          checkpoint_status,
          checkpoint_files_json
        )
        VALUES (
          ${row.threadId},
          NULL,
          ${row.messageId},
          ${row.sourceProposedPlanThreadId},
          ${row.sourceProposedPlanId},
          NULL,
          'pending',
          ${row.requestedAt},
          NULL,
          NULL,
          ${row.startedWithoutGitWorkspace === true ? 1 : 0},
          NULL,
          NULL,
          NULL,
          '[]'
        )
      `,
  });

  const getPendingWorkspaceMarker = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: ThreadId }),
    Result: Schema.Struct({
      messageId: MessageId,
      startedWithoutGitWorkspace: SqliteBoolean,
    }),
    execute: ({ threadId }) =>
      sql`
        SELECT
          pending_message_id AS "messageId",
          started_without_git_workspace AS "startedWithoutGitWorkspace"
        FROM projection_turns
        WHERE thread_id = ${threadId}
          AND turn_id IS NULL
          AND state = 'pending'
          AND pending_message_id IS NOT NULL
          AND checkpoint_turn_count IS NULL
        ORDER BY requested_at DESC
        LIMIT 1
      `,
  });

  const getPendingProjectionTurn = SqlSchema.findOneOption({
    Request: GetProjectionPendingTurnStartInput,
    Result: ProjectionPendingTurnStartDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          pending_message_id AS "messageId",
          source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          source_proposed_plan_id AS "sourceProposedPlanId",
          requested_at AS "requestedAt",
          started_without_git_workspace AS "startedWithoutGitWorkspace"
        FROM projection_turns
        WHERE thread_id = ${threadId}
          AND turn_id IS NULL
          AND state = 'pending'
          AND pending_message_id IS NOT NULL
          AND checkpoint_turn_count IS NULL
        ORDER BY requested_at DESC
        LIMIT 1
      `,
  });

  const listProjectionTurnsByThread = SqlSchema.findAll({
    Request: ListProjectionTurnsByThreadInput,
    Result: ProjectionTurnDbRowSchema,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          pending_message_id AS "pendingMessageId",
          source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          source_proposed_plan_id AS "sourceProposedPlanId",
          assistant_message_id AS "assistantMessageId",
          state,
          requested_at AS "requestedAt",
          started_at AS "startedAt",
          completed_at AS "completedAt",
          started_without_git_workspace AS "startedWithoutGitWorkspace",
          checkpoint_turn_count AS "checkpointTurnCount",
          checkpoint_ref AS "checkpointRef",
          checkpoint_status AS "checkpointStatus",
          checkpoint_files_json AS "checkpointFiles"
        FROM projection_turns
        WHERE thread_id = ${threadId}
        ORDER BY
          CASE
            WHEN checkpoint_turn_count IS NULL THEN 1
            ELSE 0
          END ASC,
          checkpoint_turn_count ASC,
          requested_at ASC,
          turn_id ASC
      `,
  });

  const getProjectionTurnByTurnId = SqlSchema.findOneOption({
    Request: GetProjectionTurnByTurnIdInput,
    Result: ProjectionTurnByIdDbRowSchema,
    execute: ({ threadId, turnId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          pending_message_id AS "pendingMessageId",
          source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          source_proposed_plan_id AS "sourceProposedPlanId",
          assistant_message_id AS "assistantMessageId",
          state,
          requested_at AS "requestedAt",
          started_at AS "startedAt",
          completed_at AS "completedAt",
          started_without_git_workspace AS "startedWithoutGitWorkspace",
          checkpoint_turn_count AS "checkpointTurnCount",
          checkpoint_ref AS "checkpointRef",
          checkpoint_status AS "checkpointStatus",
          checkpoint_files_json AS "checkpointFiles"
        FROM projection_turns
        WHERE thread_id = ${threadId}
          AND turn_id = ${turnId}
        LIMIT 1
      `,
  });

  const getProjectionTurnsByTurnId = SqlSchema.findAll({
    Request: Schema.Array(GetProjectionTurnByTurnIdInput),
    Result: ProjectionTurnByIdDbRowSchema,
    execute: (input) =>
      sql`
        SELECT
          thread_id AS "threadId",
          turn_id AS "turnId",
          pending_message_id AS "pendingMessageId",
          source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          source_proposed_plan_id AS "sourceProposedPlanId",
          assistant_message_id AS "assistantMessageId",
          state,
          requested_at AS "requestedAt",
          started_at AS "startedAt",
          completed_at AS "completedAt",
          started_without_git_workspace AS "startedWithoutGitWorkspace",
          checkpoint_turn_count AS "checkpointTurnCount",
          checkpoint_ref AS "checkpointRef",
          checkpoint_status AS "checkpointStatus",
          checkpoint_files_json AS "checkpointFiles"
        FROM projection_turns
        WHERE thread_id IN ${sql.in([...new Set(input.map((entry) => entry.threadId))])}
          AND turn_id IN ${sql.in([...new Set(input.map((entry) => entry.turnId))])}
      `,
  });

  const getProjectionWaitSnapshot = SqlSchema.findAll({
    Request: Schema.Struct({
      threadIds: Schema.Array(ThreadId),
      turnIds: Schema.Array(TurnId),
    }),
    Result: ProjectionWaitTurnDbRowSchema,
    execute: ({ threadIds, turnIds }) =>
      turnIds.length > 0
        ? sql`
            SELECT
              threads.thread_id AS "threadId",
              turns.turn_id AS "turnId",
              turns.state
            FROM projection_threads AS threads
            LEFT JOIN projection_turns AS turns
              ON turns.thread_id = threads.thread_id
             AND turns.turn_id IN ${sql.in(turnIds)}
            WHERE threads.thread_id IN ${sql.in(threadIds)}
              AND threads.deleted_at IS NULL
          `
        : sql`
            SELECT
              threads.thread_id AS "threadId",
              NULL AS "turnId",
              NULL AS state
            FROM projection_threads AS threads
            WHERE threads.thread_id IN ${sql.in(threadIds)}
              AND threads.deleted_at IS NULL
          `,
  });

  const getAgentWaitSnapshots = SqlSchema.findAll({
    Request: Schema.Struct({
      targets: Schema.Array(ProjectionAgentWaitTarget),
      resolveUnpinned: Schema.Boolean,
    }),
    Result: Schema.Struct({
      ...ProjectionAgentWaitSnapshot.fields,
      threadExists: SqliteBoolean,
    }),
    execute: ({ targets, resolveUnpinned }) => sql`
      WITH targets (position, thread_id, turn_id, pending_message_id) AS (
        VALUES ${sql.csv(
          targets.map(
            (target, index) =>
              sql`(${index}, ${target.threadId}, ${target.turnId}, ${target.pendingMessageId})`,
          ),
        )}
      )
      SELECT
        targets.thread_id AS "threadId",
        threads.thread_id IS NOT NULL AS "threadExists",
        turns.turn_id AS "turnId",
        turns.pending_message_id AS "pendingMessageId",
        CASE
          WHEN startup.status = 'error' THEN 'error'
          WHEN startup.status IN ('stopped', 'interrupted') THEN 'interrupted'
          ELSE turns.state
        END AS state,
        startup.last_error AS error
      FROM targets
      LEFT JOIN projection_threads AS threads
        ON threads.thread_id = targets.thread_id AND threads.deleted_at IS NULL
      LEFT JOIN projection_turns AS turns ON turns.row_id = CASE
        WHEN targets.turn_id IS NOT NULL THEN (
          SELECT turn.row_id FROM projection_turns AS turn
          WHERE turn.thread_id = threads.thread_id AND turn.turn_id = targets.turn_id
        )
        WHEN targets.pending_message_id IS NOT NULL THEN (
          SELECT turn.row_id FROM projection_turns AS turn
          WHERE turn.thread_id = threads.thread_id
            AND turn.pending_message_id = targets.pending_message_id
          ORDER BY turn.turn_id IS NOT NULL DESC, turn.requested_at DESC, turn.row_id DESC
          LIMIT 1
        )
        WHEN ${resolveUnpinned ? 1 : 0} = 1 THEN (
          SELECT turn.row_id FROM projection_turns AS turn
          WHERE turn.thread_id = threads.thread_id
            AND (turn.turn_id IS NOT NULL OR (
              turn.state = 'pending' AND turn.pending_message_id IS NOT NULL
              AND turn.checkpoint_turn_count IS NULL
            ))
          ORDER BY turn.requested_at DESC, (turn.turn_id IS NULL) DESC, turn.turn_id DESC, turn.row_id DESC
          LIMIT 1
        )
      END
      LEFT JOIN projection_thread_sessions AS startup
        ON startup.thread_id = threads.thread_id AND turns.turn_id IS NULL
        AND turns.pending_message_id IS NOT NULL AND startup.active_turn_id IS NULL
        AND startup.updated_at >= turns.requested_at
      ORDER BY targets.position
    `,
  });

  const clearCheckpointTurnConflictRow = SqlSchema.void({
    Request: ClearCheckpointTurnConflictInput,
    execute: ({ threadId, turnId, checkpointTurnCount }) =>
      sql`
        UPDATE projection_turns
        SET
          checkpoint_turn_count = NULL,
          checkpoint_ref = NULL,
          checkpoint_status = NULL,
          checkpoint_files_json = '[]'
        WHERE thread_id = ${threadId}
          AND checkpoint_turn_count = ${checkpointTurnCount}
          AND (turn_id IS NULL OR turn_id <> ${turnId})
      `,
  });

  const deleteProjectionTurnsByThread = SqlSchema.void({
    Request: DeleteProjectionTurnsByThreadInput,
    execute: ({ threadId }) =>
      sql`
        DELETE FROM projection_turns
        WHERE thread_id = ${threadId}
      `,
  });

  const upsertByTurnId: ProjectionTurnRepositoryShape["upsertByTurnId"] = (row) =>
    upsertProjectionTurnById(row).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionTurnRepository.upsertByTurnId:query",
          "ProjectionTurnRepository.upsertByTurnId:encodeRequest",
        ),
      ),
    );

  const replacePendingTurnStart: ProjectionTurnRepositoryShape["replacePendingTurnStart"] = (row) =>
    sql
      .withTransaction(
        getPendingWorkspaceMarker({ threadId: row.threadId }).pipe(
          Effect.flatMap((previous) =>
            clearPendingProjectionTurnsByThread({ threadId: row.threadId }).pipe(
              Effect.flatMap(() =>
                insertPendingProjectionTurn({
                  ...row,
                  // The checkpoint reactor may record the workspace
                  // classification before the projector reaches this event.
                  // Preserve that fact only for the same pending message; a
                  // newer turn must start with a clean marker.
                  startedWithoutGitWorkspace:
                    row.startedWithoutGitWorkspace === true ||
                    (Option.isSome(previous) &&
                      previous.value.messageId === row.messageId &&
                      previous.value.startedWithoutGitWorkspace),
                }),
              ),
            ),
          ),
        ),
      )
      .pipe(
        Effect.mapError(
          toPersistenceSqlOrDecodeError(
            "ProjectionTurnRepository.replacePendingTurnStart:query",
            "ProjectionTurnRepository.replacePendingTurnStart:encodeRequest",
          ),
        ),
      );

  const markStartedWithoutGitWorkspace: ProjectionTurnRepositoryShape["markStartedWithoutGitWorkspace"] =
    ({ threadId, messageId }) =>
      sql`
        UPDATE projection_turns
        SET started_without_git_workspace = 1
        WHERE thread_id = ${threadId}
          AND pending_message_id = ${messageId}
      `.pipe(
        Effect.asVoid,
        Effect.mapError(
          toPersistenceSqlError("ProjectionTurnRepository.markStartedWithoutGitWorkspace:query"),
        ),
      );

  const getPendingTurnStartByThreadId: ProjectionTurnRepositoryShape["getPendingTurnStartByThreadId"] =
    (input) =>
      getPendingProjectionTurn(input).pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectionTurnRepository.getPendingTurnStartByThreadId:query"),
        ),
      );

  const deletePendingTurnStartByThreadId: ProjectionTurnRepositoryShape["deletePendingTurnStartByThreadId"] =
    (input) =>
      clearPendingProjectionTurnsByThread(input).pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectionTurnRepository.deletePendingTurnStartByThreadId:query"),
        ),
      );

  const listByThreadId: ProjectionTurnRepositoryShape["listByThreadId"] = (input) =>
    listProjectionTurnsByThread(input).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionTurnRepository.listByThreadId:query",
          "ProjectionTurnRepository.listByThreadId:decodeRows",
        ),
      ),
      Effect.map((rows) => rows as ReadonlyArray<Schema.Schema.Type<typeof ProjectionTurn>>),
    );

  const getByTurnId: ProjectionTurnRepositoryShape["getByTurnId"] = (input) =>
    getProjectionTurnByTurnId(input).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionTurnRepository.getByTurnId:query",
          "ProjectionTurnRepository.getByTurnId:decodeRow",
        ),
      ),
      Effect.flatMap((rowOption) =>
        Option.match(rowOption, {
          onNone: () => Effect.succeed(Option.none()),
          onSome: (row) =>
            Effect.succeed(Option.some(row as Schema.Schema.Type<typeof ProjectionTurnById>)),
        }),
      ),
    );

  const getManyByTurnId: ProjectionTurnRepositoryShape["getManyByTurnId"] = (input) => {
    if (input.length === 0) return Effect.succeed([]);
    const requested = new Set(input.map((entry) => `${entry.threadId}\u0000${entry.turnId}`));
    return getProjectionTurnsByTurnId(input).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionTurnRepository.getManyByTurnId:query",
          "ProjectionTurnRepository.getManyByTurnId:decodeRows",
        ),
      ),
      Effect.map((rows) =>
        rows.filter((row) => requested.has(`${row.threadId}\u0000${row.turnId}`)),
      ),
      Effect.map((rows) => rows as ReadonlyArray<Schema.Schema.Type<typeof ProjectionTurnById>>),
    );
  };

  const getManyWaitSnapshot: ProjectionTurnRepositoryShape["getManyWaitSnapshot"] = (input) => {
    if (input.threadIds.length === 0) {
      return Effect.succeed({ existingThreadIds: [], turns: [] });
    }
    const requested = new Set(input.turns.map((entry) => `${entry.threadId}\u0000${entry.turnId}`));
    return getProjectionWaitSnapshot({
      threadIds: [...new Set(input.threadIds)],
      turnIds: [...new Set(input.turns.map((entry) => entry.turnId))],
    }).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "ProjectionTurnRepository.getManyWaitSnapshot:query",
          "ProjectionTurnRepository.getManyWaitSnapshot:decodeRows",
        ),
      ),
      Effect.map((rows) => ({
        existingThreadIds: [...new Set(rows.map((row) => row.threadId))],
        turns: rows.flatMap((row) =>
          row.turnId !== null &&
          row.state !== null &&
          requested.has(`${row.threadId}\u0000${row.turnId}`)
            ? [{ threadId: row.threadId, turnId: row.turnId, state: row.state }]
            : [],
        ),
      })),
    );
  };

  const getManyAgentWaitSnapshots: ProjectionTurnRepositoryShape["getManyAgentWaitSnapshots"] = (
    input,
  ) =>
    input.targets.length === 0
      ? Effect.succeed([])
      : getAgentWaitSnapshots(input).pipe(
          Effect.mapError(
            toPersistenceSqlOrDecodeError(
              "ProjectionTurnRepository.getManyAgentWaitSnapshots:query",
              "ProjectionTurnRepository.getManyAgentWaitSnapshots:decodeRows",
            ),
          ),
          Effect.map((rows) => rows.map(({ threadExists, ...row }) => (threadExists ? row : null))),
        );

  const clearCheckpointTurnConflict: ProjectionTurnRepositoryShape["clearCheckpointTurnConflict"] =
    (input) =>
      clearCheckpointTurnConflictRow(input).pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectionTurnRepository.clearCheckpointTurnConflict:query"),
        ),
      );

  const deleteByThreadId: ProjectionTurnRepositoryShape["deleteByThreadId"] = (input) =>
    deleteProjectionTurnsByThread(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionTurnRepository.deleteByThreadId:query")),
    );

  return {
    upsertByTurnId,
    replacePendingTurnStart,
    markStartedWithoutGitWorkspace,
    getPendingTurnStartByThreadId,
    deletePendingTurnStartByThreadId,
    listByThreadId,
    getByTurnId,
    findCompletedNonGitTurnId: ({ threadId, messageId, completedAt }) =>
      sql<{ readonly turnId: TurnId }>`
        SELECT turn_id AS "turnId" FROM projection_turns
        WHERE thread_id = ${threadId}
          AND pending_message_id = ${messageId}
          AND completed_at = ${completedAt}
          AND state = 'completed'
          AND started_without_git_workspace = 1
          AND turn_id IS NOT NULL
        LIMIT 2
      `.pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectionTurnRepository.findCompletedNonGitTurnId"),
        ),
        Effect.map(([turn, other]) => (turn && !other ? Option.some(turn.turnId) : Option.none())),
      ),
    getManyByTurnId,
    getManyWaitSnapshot,
    getManyAgentWaitSnapshots,
    clearCheckpointTurnConflict,
    deleteByThreadId,
  } satisfies ProjectionTurnRepositoryShape;
});

export const ProjectionTurnRepositoryLive = Layer.effect(
  ProjectionTurnRepository,
  makeProjectionTurnRepository,
);
