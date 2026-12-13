// FILE: 157_MateParallelTasks.ts
// Purpose: Lift the caps that made mates run their tasks one at a time. Every mate was created
//          with its own Hub cap fixed at 1 (no UI ever exposed it, so 1 is never a user choice)
//          and Settings → Mates → Parallel tasks defaulted to 3. Only those exact old defaults
//          move: a mate cap of 1 becomes the mate ceiling (12) and a stored Parallel tasks of 3
//          becomes the new default (8). Any other stored value is kept. Ordinary Hubs and
//          damaged JSON are left untouched, and running the statements again changes nothing.
//          Builds that support at most migration 156 require a compatible backup to roll back.
// Layer: Persistence migration

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Frozen literals: this migration must keep meaning the same thing if the constants move.
const LEGACY_MATE_CAP = 1;
const MATE_CAP = 12;
const LEGACY_PARALLEL_TASKS = 3;
const PARALLEL_TASKS = 8;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // CASE keeps json_extract away from malformed rows, which would otherwise abort startup.
  yield* sql`
    UPDATE project_agent_configs
    SET limits_json = json_set(limits_json, '$.maxConcurrentWorkers', ${MATE_CAP})
    WHERE project_id IN (SELECT project_id FROM mate_profiles)
      AND CASE WHEN json_valid(limits_json)
        THEN json_type(limits_json, '$.maxConcurrentWorkers') = 'integer'
          AND json_extract(limits_json, '$.maxConcurrentWorkers') = ${LEGACY_MATE_CAP}
        ELSE 0 END
  `;

  yield* sql`
    UPDATE mate_settings
    SET settings_json = json_set(settings_json, '$.maxParallelTasks', ${PARALLEL_TASKS})
    WHERE CASE WHEN json_valid(settings_json)
      THEN json_type(settings_json, '$.maxParallelTasks') = 'integer'
        AND json_extract(settings_json, '$.maxParallelTasks') = ${LEGACY_PARALLEL_TASKS}
      ELSE 0 END
  `;
});
