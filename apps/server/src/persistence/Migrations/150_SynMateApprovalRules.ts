import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS mate_approval_rules (
      project_id TEXT NOT NULL,
      request_kind TEXT NOT NULL CHECK (request_kind = 'command'),
      command TEXT NOT NULL CHECK (length(command) > 0),
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, request_kind, command)
    )
  `;
});
