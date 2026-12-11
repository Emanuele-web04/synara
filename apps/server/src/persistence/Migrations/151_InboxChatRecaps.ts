// FILE: 151_InboxChatRecaps.ts
// Purpose: Inbox chat recaps (Beta): the short AI recap the server writes when a chat's turn
//          ends, one row per finished turn (a message in the Inbox chat), marked read from the
//          Inbox. Purely additive (a new table and its indexes), so Stable ignores it safely.
// Layer: Persistence migration

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // `turn_id` is the turn the recap covers (one recap per turn); `outcome` how that turn ended.
  // `needs_you` is 1 when the chat waits on the user (an approval, a question, a plan to
  // approve). `files_changed` is how many files the turn's diff touched and `duration_ms` how
  // long the turn ran, each null when unknown. `read_at` is null until the user reads it. The `outcome` check mirrors
  // `ChatRecapOutcome` in packages/contracts/src/chatRecaps.ts: a new outcome there needs a
  // migration that rebuilds this table.
  yield* sql`
    CREATE TABLE IF NOT EXISTS inbox_chat_recaps (
      recap_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'failed', 'interrupted')),
      recap TEXT NOT NULL CHECK (length(recap) > 0),
      needs_you INTEGER NOT NULL DEFAULT 0 CHECK (needs_you IN (0, 1)),
      files_changed INTEGER CHECK (files_changed IS NULL OR files_changed >= 0),
      duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
      created_at TEXT NOT NULL,
      read_at TEXT,
      UNIQUE (thread_id, turn_id)
    )
  `;

  // The Inbox chat's pages, newest first.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_inbox_chat_recaps_created_at
    ON inbox_chat_recaps(created_at DESC, recap_id DESC)
  `;

  // A chat's newest recap, and its recaps to mark read or remove.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_inbox_chat_recaps_thread
    ON inbox_chat_recaps(thread_id, created_at DESC, recap_id DESC)
  `;

  // The unread ones: the badge's count and the read marks touch only these.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_inbox_chat_recaps_unread
    ON inbox_chat_recaps(thread_id) WHERE read_at IS NULL
  `;
});
