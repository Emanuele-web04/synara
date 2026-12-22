import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  if (!(yield* columnExists(sql, "project_agent_cursors", "processed_through_created_at"))) {
    yield* sql.unsafe(`
      ALTER TABLE project_agent_cursors
      ADD COLUMN processed_through_created_at TEXT
    `);
  }

  if (!(yield* columnExists(sql, "project_agent_cursors", "coordinator_busy_since"))) {
    yield* sql.unsafe(`
      ALTER TABLE project_agent_cursors
      ADD COLUMN coordinator_busy_since TEXT
    `);
  }

  yield* sql.unsafe(`
    UPDATE project_agent_cursors
    SET processed_through_created_at = (
      SELECT created_at FROM project_agent_event_inbox
      WHERE project_agent_event_inbox.inbox_id = project_agent_cursors.processed_through_inbox_id
    )
    WHERE processed_through_inbox_id IS NOT NULL
      AND processed_through_created_at IS NULL
  `);

  yield* sql.unsafe(`
    UPDATE project_agent_cursors
    SET coordinator_busy_since = updated_at
    WHERE coordinator_busy = 1
      AND coordinator_busy_since IS NULL
  `);
});
