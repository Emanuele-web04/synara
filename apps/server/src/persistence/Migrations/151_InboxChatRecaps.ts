// FILE: 151_InboxChatRecaps.ts
// Purpose: Inbox chat recaps (Beta): the short AI recap the server writes when a chat's turn
//          ends, one row per chat, replaced by the next turn's recap and marked read from the
//          Inbox panel. Purely additive (a new table and its index), so Stable ignores it safely.
// Layer: Persistence migration

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // `turn_id` is the turn the recap covers; `outcome` how that turn ended. `needs_you` is 1 when
  // the chat waits on the user (an approval, a question, a plan to approve). `read_at` is null
  // until the user reads it; a newer recap of the same chat clears it again. The `outcome` check
  // mirrors `ChatRecapOutcome` in packages/contracts/src/chatRecaps.ts: a new outcome there needs
  // a migration that rebuilds this table.
  yield* sql`
    CREATE TABLE IF NOT EXISTS inbox_chat_recaps (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      turn_id TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'failed', 'interrupted')),
      recap TEXT NOT NULL CHECK (length(recap) > 0),
      needs_you INTEGER NOT NULL DEFAULT 0 CHECK (needs_you IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      read_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_inbox_chat_recaps_updated_at
    ON inbox_chat_recaps(updated_at DESC, thread_id DESC)
  `;
});
