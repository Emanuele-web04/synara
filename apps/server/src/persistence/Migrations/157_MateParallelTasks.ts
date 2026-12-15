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
