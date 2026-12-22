import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS mate_memory_capture (
      project_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      message_created_at TEXT NOT NULL,
      reviewed_at TEXT NOT NULL
    )
  `;
});
