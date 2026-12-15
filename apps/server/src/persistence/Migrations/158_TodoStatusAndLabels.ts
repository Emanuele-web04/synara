// FILE: 158_TodoStatusAndLabels.ts
// Purpose: Give to-dos a status of their own and labels. Additive: two columns with defaults,
//          no table rebuild. Existing to-dos get the status their stored state already says:
//          finished ones are done, ones handed to a chat are in progress, the rest stay to do.
//          In progress is filled in only when the column is new, so a replay never rewrites a
//          status the user picked; a finished to-do with an open status is put right on every
//          run. Stable stores the columns but offers no way to set them.
//          Builds that support at most migration 157 require a compatible backup to roll back.
// Layer: Persistence migration

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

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
