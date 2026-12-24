import {
  isSwarmTaskTerminal,
  SWARM_MAX_CONCURRENT_WORKERS,
  SwarmRecord,
  SwarmTaskRecord,
  type SwarmId,
} from "@synara/contracts";
import { Effect, Layer, Queue, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  SwarmRepository,
  SwarmRepositoryError,
  type SwarmRepositoryShape,
} from "../Services/SwarmRepository";

type RecordRow = { readonly recordJson: string };
const parseSwarm = Schema.decodeUnknownEffect(Schema.fromJsonString(SwarmRecord));
const parseTask = Schema.decodeUnknownEffect(Schema.fromJsonString(SwarmTaskRecord));

const unreadable = (cause: unknown) =>
  new SwarmRepositoryError({ message: "Could not read the saved swarm.", code: "storage", cause });
const decodeSwarm = (json: string) => parseSwarm(json).pipe(Effect.mapError(unreadable));
const decodeTask = (json: string) => parseTask(json).pipe(Effect.mapError(unreadable));

const storageError = (cause: unknown) =>
  cause instanceof SwarmRepositoryError
    ? cause
    : new SwarmRepositoryError({ message: "Could not persist the swarm.", code: "storage", cause });
const conflict = (message: string) => new SwarmRepositoryError({ message, code: "conflict" });
const notFound = (message: string) => new SwarmRepositoryError({ message, code: "not-found" });

const requireReadablePlan = (swarm: SwarmRecord, tasks: readonly SwarmTaskRecord[]) =>
  parseSwarm(JSON.stringify(swarm)).pipe(
    Effect.andThen(
      Effect.forEach(tasks, (task) => parseTask(JSON.stringify(task)), { discard: true }),
    ),
    Effect.mapError(
      (cause) =>
        new SwarmRepositoryError({
          message: `This swarm plan is invalid: ${cause.message}`,
          code: "invalid",
          cause,
        }),
    ),
  );

export const makeSwarmRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const wake = yield* Queue.sliding<void>(1);

  const readSwarm = (swarmId: SwarmId) =>
    sql<RecordRow>`SELECT record_json AS "recordJson" FROM swarms WHERE swarm_id = ${swarmId}`.pipe(
      Effect.flatMap((rows) => (rows[0] ? decodeSwarm(rows[0].recordJson) : Effect.succeed(null))),
    );
  const readTask = (taskId: string) =>
    sql<RecordRow>`SELECT record_json AS "recordJson" FROM swarm_tasks WHERE task_id = ${taskId}`.pipe(
      Effect.flatMap((rows) => (rows[0] ? decodeTask(rows[0].recordJson) : Effect.succeed(null))),
    );
  const readTasks = (swarmId: SwarmId) =>
    sql<RecordRow>`
      SELECT record_json AS "recordJson" FROM swarm_tasks
      WHERE swarm_id = ${swarmId} ORDER BY task_index
    `.pipe(Effect.flatMap((rows) => Effect.forEach(rows, (row) => decodeTask(row.recordJson))));
  const writeSwarm = (current: SwarmRecord, next: SwarmRecord) => {
    const stored = {
      ...next,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    return sql`
      UPDATE swarms SET status = ${stored.status}, wake_pending = ${stored.pendingWake ? 1 : 0},
        revision = ${stored.revision}, record_json = ${JSON.stringify(stored)}
      WHERE swarm_id = ${stored.id}
    `.pipe(Effect.as(stored));
  };
  const writeTask = (current: SwarmTaskRecord, next: SwarmTaskRecord) => {
    const stored = {
      ...next,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    return sql`
      UPDATE swarm_tasks SET state = ${stored.state}, slot_held = ${stored.slotHeld ? 1 : 0},
        worker_thread_id = ${stored.workerThreadId}, verifier_thread_id = ${stored.verifierThreadId},
        revision = ${stored.revision}, record_json = ${JSON.stringify(stored)}
      WHERE task_id = ${stored.id}
    `.pipe(Effect.as(stored));
  };

  const repository: SwarmRepositoryShape = {
    wake,

    propose: ({ swarm, tasks }) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const existing = yield* readSwarm(swarm.id);
            if (existing) {
              if (existing.fingerprint !== swarm.fingerprint) {
                return yield* Effect.fail(
                  conflict("This request ID already belongs to a different swarm plan."),
                );
              }
              return existing;
            }
            yield* requireReadablePlan(swarm, tasks);
            const inProgress = yield* sql`
              SELECT 1 FROM swarms
              WHERE thread_id = ${swarm.threadId} AND status IN ('running', 'paused') LIMIT 1
            `;
            if (inProgress.length > 0) {
              return yield* Effect.fail(
                conflict(
                  "This chat already has a swarm in progress. Stop it or let it finish first.",
                ),
              );
            }
            // Dismissed in SQL so a plan this version cannot decode never blocks the chat.
            yield* sql`
              UPDATE swarms SET status = 'dismissed', revision = revision + 1,
                record_json = json_set(record_json, '$.status', 'dismissed',
                  '$.revision', revision + 1, '$.updatedAt', ${new Date().toISOString()})
              WHERE thread_id = ${swarm.threadId} AND status = 'proposed'
            `;
            yield* sql`
              INSERT INTO swarms (swarm_id, thread_id, status, wake_pending, revision, record_json, created_at)
              VALUES (${swarm.id}, ${swarm.threadId}, ${swarm.status}, 0, ${swarm.revision},
                ${JSON.stringify(swarm)}, ${swarm.createdAt})
            `;
            for (const task of tasks) {
              yield* sql`
                INSERT INTO swarm_tasks
                  (task_id, swarm_id, task_index, state, slot_held, worker_thread_id, verifier_thread_id, revision, record_json)
                VALUES (${task.id}, ${task.swarmId}, ${task.taskIndex}, ${task.state}, 0, NULL, NULL,
                  ${task.revision}, ${JSON.stringify(task)})
              `;
            }
            return swarm;
          }),
        )
        .pipe(Effect.mapError(storageError)),

    get: (swarmId) => readSwarm(swarmId).pipe(Effect.mapError(storageError)),

    latestForThread: (threadId) =>
      sql<RecordRow>`
        SELECT record_json AS "recordJson" FROM swarms WHERE thread_id = ${threadId}
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      `.pipe(
        Effect.flatMap((rows) =>
          rows[0] ? decodeSwarm(rows[0].recordJson) : Effect.succeed(null),
        ),
        Effect.mapError(storageError),
      ),

    listLive: () =>
      sql<RecordRow>`
        SELECT record_json AS "recordJson" FROM swarms
        WHERE status = 'running' OR wake_pending = 1
          OR swarm_id IN (SELECT swarm_id FROM swarm_tasks WHERE slot_held = 1)
        ORDER BY created_at
      `.pipe(
        Effect.flatMap((rows) => Effect.forEach(rows, (row) => decodeSwarm(row.recordJson))),
        Effect.mapError(storageError),
      ),

    tasks: (swarmId) => readTasks(swarmId).pipe(Effect.mapError(storageError)),

    getTask: (taskId) => readTask(taskId).pipe(Effect.mapError(storageError)),

    findTaskByThread: (threadId) =>
      sql<RecordRow>`
        SELECT record_json AS "recordJson" FROM swarm_tasks
        WHERE worker_thread_id = ${threadId} OR verifier_thread_id = ${threadId} LIMIT 1
      `.pipe(
        Effect.flatMap((rows) => (rows[0] ? decodeTask(rows[0].recordJson) : Effect.succeed(null))),
        Effect.mapError(storageError),
      ),

    resolve: ({ swarmId, resolution }) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const current = yield* readSwarm(swarmId);
            if (!current) return yield* Effect.fail(notFound("Swarm was not found."));
            const status = resolution === "approved" ? "running" : "dismissed";
            if (current.status === status) return current;
            if (current.status !== "proposed") {
              return yield* Effect.fail(
                conflict("This swarm plan is no longer awaiting approval."),
              );
            }
            return yield* writeSwarm(current, { ...current, status });
          }),
        )
        .pipe(
          Effect.tap(() => Queue.offer(wake, undefined)),
          Effect.mapError(storageError),
        ),

    resumePaused: (swarmId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const current = yield* readSwarm(swarmId);
            if (!current) return yield* Effect.fail(notFound("Swarm was not found."));
            if (current.status !== "paused") {
              return yield* Effect.fail(conflict("Only a paused swarm can be resumed."));
            }
            return yield* writeSwarm(current, {
              ...current,
              status: "running",
              probeCleared: true,
              pendingWake: null,
            });
          }),
        )
        .pipe(
          Effect.tap(() => Queue.offer(wake, undefined)),
          Effect.mapError(storageError),
        ),

    stop: (swarmId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const current = yield* readSwarm(swarmId);
            if (!current) return yield* Effect.fail(notFound("Swarm was not found."));
            const isOpen = ["proposed", "running", "paused"].includes(current.status);
            if (!isOpen && !current.pendingWake) return current;
            for (const task of isOpen ? yield* readTasks(swarmId) : []) {
              if (isSwarmTaskTerminal(task)) continue;
              yield* writeTask(task, {
                ...task,
                state: "cancelled",
                slotHeld: task.slotHeld && task.workerThreadId !== null,
              });
            }
            return yield* writeSwarm(current, {
              ...current,
              status: isOpen ? "stopped" : current.status,
              usageHolds: [],
              pendingWake: null,
            });
          }),
        )
        .pipe(
          Effect.tap(() => Queue.offer(wake, undefined)),
          Effect.mapError(storageError),
        ),

    remove: (swarmId) =>
      sql
        .withTransaction(
          sql`DELETE FROM swarm_tasks WHERE swarm_id = ${swarmId}`.pipe(
            Effect.andThen(sql`DELETE FROM swarms WHERE swarm_id = ${swarmId}`),
            Effect.asVoid,
          ),
        )
        .pipe(Effect.mapError(storageError)),

    claim: (taskId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const [open] = yield* sql<{ readonly taskId: string }>`
              SELECT task.task_id AS "taskId" FROM swarm_tasks task
              JOIN swarms swarm ON swarm.swarm_id = task.swarm_id
              WHERE task.task_id = ${taskId} AND swarm.status = 'running' AND task.slot_held = 0
                AND (task.state = 'queued'
                  OR (task.state = 'verifying' AND task.verifier_thread_id IS NULL))
                AND (SELECT COUNT(*) FROM swarm_tasks held WHERE held.slot_held = 1)
                  < ${SWARM_MAX_CONCURRENT_WORKERS}
                AND (SELECT COUNT(*) FROM swarm_tasks held
                  WHERE held.swarm_id = task.swarm_id AND held.slot_held = 1)
                  < json_extract(swarm.record_json, '$.limits.maxConcurrentWorkers')
            `;
            const current = open ? yield* readTask(taskId) : null;
            if (!current) return null;
            return yield* writeTask(current, {
              ...current,
              state: current.state === "queued" ? "starting" : current.state,
              slotHeld: true,
            });
          }),
        )
        .pipe(Effect.mapError(storageError)),

    updateSwarm: (swarmId, change) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const current = yield* readSwarm(swarmId);
            if (!current) return yield* Effect.fail(notFound("Swarm was not found."));
            const next = change(current);
            return next ? yield* writeSwarm(current, next) : current;
          }),
        )
        .pipe(Effect.mapError(storageError)),

    updateTask: (taskId, change) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const current = yield* readTask(taskId);
            if (!current) return yield* Effect.fail(notFound("Swarm task was not found."));
            const next = change(current);
            return next ? yield* writeTask(current, next) : current;
          }),
        )
        .pipe(Effect.mapError(storageError)),
  };
  return repository;
});

export const SwarmRepositoryLive = Layer.effect(SwarmRepository, makeSwarmRepository);
