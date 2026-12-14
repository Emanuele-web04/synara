import {
  DEFAULT_PROJECT_AGENT_LIMITS,
  HubWorkRecord,
  MATE_MAX_CONCURRENT_WORKERS,
  MATE_PARALLEL_TASKS_DEFAULT,
  MATE_PARALLEL_TASKS_MAX,
  ProjectId,
} from "@synara/contracts";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  HubWorkRepository,
  HubWorkRepositoryError,
  type HubWorkRepositoryShape,
} from "../Services/HubWorkRepository";

type RecordRow = { readonly recordJson: string };
const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(HubWorkRecord));
const storageError = (cause: unknown) =>
  cause instanceof HubWorkRepositoryError
    ? cause
    : new HubWorkRepositoryError({
        message: "Could not persist hub work.",
        code: "storage",
        cause,
      });
const conflict = (message: string) => new HubWorkRepositoryError({ message, code: "conflict" });

// Ordinary Hubs keep their hard ceiling; mates may go up to the Parallel tasks ceiling.
const HUB_MAX_CONCURRENT_WORKERS = DEFAULT_PROJECT_AGENT_LIMITS.maxConcurrentWorkers;

export const makeHubWorkRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const decodeRows = (rows: readonly RecordRow[]) =>
    Effect.forEach(rows, (row) => decodeRecord(row.recordJson));
  const readOne = (rows: readonly RecordRow[]) =>
    rows[0] ? decodeRecord(rows[0].recordJson) : Effect.succeed(null);
  const readScope = (projectId: ProjectId, scopeKey: string) =>
    sql<RecordRow>`
      SELECT record_json AS "recordJson" FROM project_agent_work_items
      WHERE project_id = ${projectId} AND scope_key = ${scopeKey}
      ORDER BY task_index
    `.pipe(Effect.flatMap(decodeRows), Effect.mapError(storageError));

  const availableCapacity = sql`(
              (SELECT COUNT(*) FROM project_agent_work_items held
                WHERE held.project_id = queued.project_id AND held.slot_held = 1)
              + (SELECT COUNT(*) FROM (
                  SELECT assigned_thread_id AS thread_id FROM project_agent_tasks
                    WHERE project_id = queued.project_id AND status = 'running' AND archived_at IS NULL
                      AND assigned_thread_id IS NOT NULL
                  UNION
                  SELECT thread_id FROM project_agent_managed_workers
                    WHERE project_id = queued.project_id AND settled_at IS NULL
                ) legacy WHERE NOT EXISTS (
                  SELECT 1 FROM project_agent_work_items tracked WHERE tracked.worker_thread_id = legacy.thread_id
                ))
            ) < MIN(
              CASE WHEN EXISTS (SELECT 1 FROM mate_profiles mate WHERE mate.project_id = queued.project_id)
                THEN ${MATE_MAX_CONCURRENT_WORKERS} ELSE ${HUB_MAX_CONCURRENT_WORKERS} END,
              COALESCE(json_extract(config.limits_json, '$.maxConcurrentWorkers'), ${HUB_MAX_CONCURRENT_WORKERS})
            )
            -- SynMate: mates also share one cap across every mate (Settings → Mates → Parallel tasks).
            -- Count legacy untracked mate workers the same way the per-Hub cap above does.
            AND (
              NOT EXISTS (SELECT 1 FROM mate_profiles mate WHERE mate.project_id = queued.project_id)
              OR (
                  (SELECT COUNT(*) FROM project_agent_work_items held
                    JOIN mate_profiles held_mate ON held_mate.project_id = held.project_id
                    WHERE held.slot_held = 1)
                  + (SELECT COUNT(*) FROM (
                      SELECT t.assigned_thread_id AS thread_id FROM project_agent_tasks t
                        JOIN mate_profiles mp ON mp.project_id = t.project_id
                        WHERE t.status = 'running' AND t.archived_at IS NULL
                          AND t.assigned_thread_id IS NOT NULL
                      UNION
                      SELECT w.thread_id FROM project_agent_managed_workers w
                        JOIN mate_profiles mp ON mp.project_id = w.project_id
                        WHERE w.settled_at IS NULL
                    ) legacy_mates WHERE NOT EXISTS (
                      SELECT 1 FROM project_agent_work_items tracked WHERE tracked.worker_thread_id = legacy_mates.thread_id
                    ))
                )
                < MIN(${MATE_PARALLEL_TASKS_MAX}, COALESCE(
                    -- Damaged or non-integer settings fall back to the default, as the settings
                    -- read does; json_extract on malformed JSON would fail every claim instead.
                    (SELECT CASE WHEN json_valid(settings_json)
                        THEN CASE WHEN json_type(settings_json, '$.maxParallelTasks') = 'integer'
                          THEN json_extract(settings_json, '$.maxParallelTasks') END
                      END FROM mate_settings WHERE id = 1),
                    ${MATE_PARALLEL_TASKS_DEFAULT}
                  ))
            )`;

  const repository: HubWorkRepositoryShape = {
    submit: (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            // A request id freezes its source scope and task set; extending the
            // plan requires a new request id, including after a restart.
            const [request] = yield* sql<{
              readonly scopeKey: string;
              readonly fingerprint: string;
            }>`
              SELECT scope_key AS "scopeKey", fingerprint FROM project_agent_work_requests
              WHERE project_id = ${input.projectId} AND request_id = ${input.requestId}
            `;
            if (
              request &&
              (request.scopeKey !== input.scopeKey ||
                (request.fingerprint !== input.fingerprint &&
                  request.fingerprint !== input.legacyFingerprint))
            ) {
              return yield* Effect.fail(
                conflict("This request ID already belongs to a different hub work plan."),
              );
            }
            const existing = yield* readScope(input.projectId, input.scopeKey);
            const frozen = new Map(existing.map((record) => [record.id, record]));
            // Recheck the decision under the write transaction: the service's
            // earlier scope read may have raced another coordinator submission.
            for (const record of input.records) {
              const previous = frozen.get(record.id);
              if (
                record.projectId !== input.projectId ||
                record.requestId !== input.requestId ||
                record.scopeKey !== input.scopeKey ||
                record.fingerprint !== input.fingerprint ||
                (previous &&
                  (previous.taskFingerprint ?? previous.fingerprint) !==
                    (record.taskFingerprint ?? record.fingerprint))
              ) {
                return yield* Effect.fail(
                  conflict("This task already belongs to a different frozen hub work plan."),
                );
              }
            }
            // Already frozen under this scope: keep the first decision instead of
            // forking a second worker for the same task.
            const records = input.records.filter((record) => !frozen.has(record.id));
            let taskIndex = existing.reduce(
              (highest, record) => Math.max(highest, record.taskIndex),
              -1,
            );
            for (const record of records) {
              // Only the transaction can allocate an append position safely.
              const stored = { ...record, taskIndex: ++taskIndex };
              yield* sql`
                INSERT INTO project_agent_work_items
                  (work_item_id, project_id, scope_key, task_index, state, worker_thread_id, slot_held, revision, record_json)
                VALUES (${stored.id}, ${stored.projectId}, ${stored.scopeKey}, ${stored.taskIndex},
                  ${stored.state}, ${stored.workerThreadId}, ${stored.slotHeld ? 1 : 0}, ${stored.revision}, ${JSON.stringify(stored)})
              `;
            }
            const items = yield* readScope(input.projectId, input.scopeKey);
            yield* sql`
              INSERT OR IGNORE INTO project_agent_work_requests (project_id, request_id, scope_key, fingerprint)
              VALUES (${input.projectId}, ${input.requestId}, ${input.scopeKey}, ${input.fingerprint})
            `;
            return { items, replayed: records.length === 0 };
          }),
        )
        .pipe(Effect.mapError(storageError)),

    list: (projectId) =>
      sql<RecordRow>`
      SELECT record_json AS "recordJson" FROM project_agent_work_items
      WHERE project_id = ${projectId} ORDER BY sequence
    `.pipe(Effect.flatMap(decodeRows), Effect.mapError(storageError)),

    listByScope: (projectId, scopeKey) => readScope(projectId, scopeKey),

    get: (id) =>
      sql<RecordRow>`
      SELECT record_json AS "recordJson" FROM project_agent_work_items WHERE work_item_id = ${id}
    `.pipe(Effect.flatMap(readOne), Effect.mapError(storageError)),

    findByWorker: (threadId) =>
      sql<RecordRow>`
      SELECT record_json AS "recordJson" FROM project_agent_work_items WHERE worker_thread_id = ${threadId}
    `.pipe(Effect.flatMap(readOne), Effect.mapError(storageError)),

    listQueuedProjects: () =>
      sql<{ readonly projectId: string }>`
      SELECT DISTINCT project_id AS "projectId" FROM project_agent_work_items WHERE state = 'queued'
    `.pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => Schema.decodeUnknownEffect(ProjectId)(row.projectId)),
        ),
        Effect.mapError(storageError),
      ),

    listPendingProjects: () =>
      sql<{ readonly projectId: string }>`
      SELECT DISTINCT project_id AS "projectId" FROM project_agent_work_items WHERE state IN ('queued', 'starting', 'working', 'waiting', 'idle')
    `.pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => Schema.decodeUnknownEffect(ProjectId)(row.projectId)),
        ),
        Effect.mapError(storageError),
      ),

    countActiveWorkersForTarget: (targetProjectId) =>
      sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM project_agent_work_items
        WHERE state IN ('starting', 'working', 'waiting')
          AND json_extract(record_json, '$.targetProjectId') = ${targetProjectId}
      `.pipe(
        Effect.map((rows) => rows[0]?.count ?? 0),
        Effect.mapError(storageError),
      ),

    claimNext: (projectId) => {
      const now = new Date().toISOString();
      return sql<RecordRow>`
        UPDATE project_agent_work_items
        SET state = 'starting', slot_held = 1, revision = revision + 1,
          record_json = json_set(record_json, '$.state', 'starting', '$.slotHeld', json('true'),
            '$.queueReason', NULL, '$.revision', revision + 1, '$.updatedAt', ${now}, '$.admittedAt', ${now})
        WHERE work_item_id = (
          SELECT queued.work_item_id FROM project_agent_work_items queued
          JOIN project_agent_configs config ON config.project_id = queued.project_id
          WHERE queued.project_id = ${projectId} AND queued.state = 'queued'
            AND config.enabled = 1 AND config.paused_at IS NULL AND config.archived_at IS NULL
            AND (
              json_extract(queued.record_json, '$.targetProjectId') = queued.project_id
              OR EXISTS (
                SELECT 1 FROM project_agent_linked_projects linked
                WHERE linked.project_id = queued.project_id
                  AND linked.linked_project_id = json_extract(queued.record_json, '$.targetProjectId')
              )
            )
            AND ${availableCapacity}
          ORDER BY queued.sequence LIMIT 1
        )
        RETURNING record_json AS "recordJson"
      `.pipe(Effect.flatMap(readOne), Effect.mapError(storageError));
    },

    reserveWorker: (input) => {
      const now = new Date().toISOString();
      return sql<RecordRow>`
        UPDATE project_agent_work_items
        SET state = 'starting', slot_held = 1, revision = revision + 1,
          record_json = json_set(record_json, '$.state', 'starting', '$.slotHeld', json('true'),
            '$.queueReason', NULL, '$.revision', revision + 1, '$.updatedAt', ${now}, '$.admittedAt', ${now},
            '$.admissionCommandId', ${input.commandId}, '$.admissionMessageId', ${input.messageId},
            '$.admissionPreviousState', state, '$.admissionPreviousSlotHeld', json(CASE WHEN slot_held = 1 THEN 'true' ELSE 'false' END))
        WHERE work_item_id = (
          SELECT queued.work_item_id FROM project_agent_work_items queued
          JOIN project_agent_configs config ON config.project_id = queued.project_id
          WHERE queued.worker_thread_id = ${input.threadId}
            AND (queued.state != 'starting' OR json_extract(queued.record_json, '$.admissionCommandId') IS NULL)
            AND queued.state IN ('idle', 'completed', 'failed', 'waiting', 'working', 'starting')
            AND config.enabled = 1 AND config.paused_at IS NULL AND config.archived_at IS NULL
            AND (
              json_extract(queued.record_json, '$.targetProjectId') = queued.project_id
              OR EXISTS (SELECT 1 FROM project_agent_linked_projects linked
                WHERE linked.project_id = queued.project_id
                AND linked.linked_project_id = json_extract(queued.record_json, '$.targetProjectId'))
            )
            AND (queued.slot_held = 1 OR ${availableCapacity})
        ) RETURNING record_json AS "recordJson"
      `.pipe(Effect.flatMap(readOne), Effect.mapError(storageError));
    },

    save: ({ record, expectedRevision }) => {
      if (record.revision !== expectedRevision + 1)
        return Effect.fail(conflict("Hub work revisions must advance once."));
      return sql<RecordRow>`
        UPDATE project_agent_work_items
        SET state = ${record.state}, worker_thread_id = ${record.workerThreadId},
          slot_held = ${record.slotHeld ? 1 : 0}, revision = ${record.revision}, record_json = ${JSON.stringify(record)}
        WHERE work_item_id = ${record.id} AND revision = ${expectedRevision}
        RETURNING record_json AS "recordJson"
      `.pipe(
        Effect.mapError(storageError),
        Effect.flatMap(
          (rows): Effect.Effect<HubWorkRecord, HubWorkRepositoryError> =>
            rows[0]
              ? decodeRecord(rows[0].recordJson).pipe(Effect.mapError(storageError))
              : Effect.fail(conflict("Hub work changed. Reload and retry.")),
        ),
      );
    },

    deleteProject: (projectId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM project_agent_work_requests WHERE project_id = ${projectId}`;
            yield* sql`DELETE FROM project_agent_work_items WHERE project_id = ${projectId}`;
          }),
        )
        .pipe(Effect.mapError(storageError)),
  };
  return repository;
});

export const HubWorkRepositoryLive = Layer.effect(HubWorkRepository, makeHubWorkRepository);
