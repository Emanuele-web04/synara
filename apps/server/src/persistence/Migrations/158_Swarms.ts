import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarms (
      swarm_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      status TEXT NOT NULL,
      wake_pending INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL,
      record_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_swarms_thread ON swarms (thread_id, created_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_swarms_live ON swarms (status, wake_pending)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarm_tasks (
      task_id TEXT PRIMARY KEY,
      swarm_id TEXT NOT NULL,
      task_index INTEGER NOT NULL,
      state TEXT NOT NULL,
      slot_held INTEGER NOT NULL DEFAULT 0,
      worker_thread_id TEXT,
      verifier_thread_id TEXT,
      revision INTEGER NOT NULL,
      record_json TEXT NOT NULL,
      UNIQUE (swarm_id, task_index)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_swarm_tasks_slots ON swarm_tasks (slot_held)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_swarm_tasks_worker
    ON swarm_tasks (worker_thread_id) WHERE worker_thread_id IS NOT NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_swarm_tasks_verifier
    ON swarm_tasks (verifier_thread_id) WHERE verifier_thread_id IS NOT NULL
  `;
});
