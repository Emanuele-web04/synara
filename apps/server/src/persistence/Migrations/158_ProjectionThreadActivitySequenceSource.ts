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

  yield* sql`
    UPDATE projection_thread_activities AS activity
    SET sequence_source = CASE
      WHEN EXISTS (
        SELECT 1 FROM orchestration_events AS event
        WHERE event.sequence = activity.sequence
          AND json_valid(event.payload_json)
          AND (
            (event.event_type = 'thread.activity-appended'
              AND json_extract(event.payload_json, '$.activity.id') = activity.activity_id
              AND json_extract(event.payload_json, '$.activity.sequence') IS NULL)
            OR (event.event_type = 'thread.turn-interrupt-requested'
              AND event.event_id = activity.activity_id
              AND json_extract(event.payload_json, '$.requestedBy') = 'user')
          )
      ) THEN 'orchestration'
      ELSE 'runtime'
    END
    WHERE sequence IS NOT NULL AND sequence_source IS NULL
  `;
});
