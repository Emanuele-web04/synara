import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('projection_thread_activities')
  `;
  if (!columns.some((column) => column.name === "sequence_source")) {
    yield* sql`
      ALTER TABLE projection_thread_activities
      ADD COLUMN sequence_source TEXT
    `;
  }

  yield* sql`DROP TABLE IF EXISTS temp_synara_orchestration_activity_sources`;

  yield* sql`
    CREATE TEMP TABLE temp_synara_orchestration_activity_sources (
      activity_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      PRIMARY KEY (activity_id, sequence)
    ) WITHOUT ROWID
  `;

  // Index orchestration-sourced activities once so read queries avoid probing orchestration_events per row.
  yield* sql`
    INSERT OR IGNORE INTO temp_synara_orchestration_activity_sources (activity_id, sequence)
    SELECT
      json_extract(payload_json, '$.activity.id') AS activity_id,
      sequence
    FROM orchestration_events
    WHERE event_type = 'thread.activity-appended'
      AND json_valid(payload_json)
      AND json_type(payload_json, '$.activity.id') = 'text'
      AND json_extract(payload_json, '$.activity.sequence') IS NULL
  `;

  yield* sql`
    UPDATE projection_thread_activities
    SET sequence_source = CASE
      WHEN EXISTS (
        SELECT 1
        FROM temp_synara_orchestration_activity_sources AS src
        WHERE src.activity_id = projection_thread_activities.activity_id
          AND src.sequence = projection_thread_activities.sequence
      ) THEN 'orchestration'
      ELSE 'runtime'
    END
    WHERE sequence IS NOT NULL
      AND sequence_source IS NULL
  `;

  yield* sql`DROP TABLE temp_synara_orchestration_activity_sources`;
});
