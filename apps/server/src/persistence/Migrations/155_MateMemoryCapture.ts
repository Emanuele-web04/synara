// FILE: 155_MateMemoryCapture.ts
// Purpose: Mates (Stable with Alto, Beta label) automatic memory capture: per mate, the last user
//          message a background review covered, so each message is reviewed once, across restarts.
//          Purely additive, so Stable ignores it safely.
// Layer: Persistence migration

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // One row per mate (keyed by its Hub's project id).
  yield* sql`
    CREATE TABLE IF NOT EXISTS mate_memory_capture (
      project_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      message_created_at TEXT NOT NULL,
      reviewed_at TEXT NOT NULL
    )
  `;
});
