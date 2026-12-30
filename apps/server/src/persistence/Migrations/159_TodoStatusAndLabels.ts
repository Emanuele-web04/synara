import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Backfilled only with the new column, so a replay never rewrites a status the user picked.
  if (!(yield* columnExists(sql, "todos", "status"))) {
    yield* sql`
      ALTER TABLE todos ADD COLUMN status TEXT NOT NULL DEFAULT 'todo'
        CHECK (status IN ('backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled'))
    `;
    yield* sql`
      UPDATE todos SET status = 'in_progress' WHERE completed_at IS NULL AND thread_id IS NOT NULL
    `;
  }
  yield* sql`
    UPDATE todos SET status = 'done'
    WHERE completed_at IS NOT NULL AND status NOT IN ('done', 'canceled')
  `;
  if (!(yield* columnExists(sql, "todos", "labels_json"))) {
    yield* sql`
      ALTER TABLE todos ADD COLUMN labels_json TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(labels_json))
    `;
  }
});
