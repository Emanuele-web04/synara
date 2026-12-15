import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS mate_message_reactions (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, message_id, emoji)
    )
  `;

  // One row per mate (keyed by its Hub's project id): when its chat was last read, and whether
  // the user marked it unread since.
  yield* sql`
    CREATE TABLE IF NOT EXISTS mate_read_marks (
      project_id TEXT PRIMARY KEY,
      read_at TEXT NOT NULL,
      marked_unread INTEGER NOT NULL DEFAULT 0
    )
  `;
});
