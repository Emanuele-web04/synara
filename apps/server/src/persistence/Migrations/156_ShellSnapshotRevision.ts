// FILE: 156_ShellSnapshotRevision.ts
// Purpose: One counter the shell snapshot memo keys on for the writes to shell rows that do
//          not move a projection cursor: the session activity clamp (touchLastActivity) and
//          project import provenance. Triggers bump it in the writing statement itself, so
//          every writer is covered and the bump commits or rolls back with the row.
//          Purely additive (a new table and triggers), so every flavor applies it safely.
// Layer: Persistence migration

import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS shell_snapshot_revision (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL
    )
  `;
  yield* sql`INSERT OR IGNORE INTO shell_snapshot_revision (id, revision) VALUES (1, 0)`;

  // Only a real change counts: the clamp is a MAX, so most calls leave the pair as it was.
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_shell_snapshot_revision_session_activity
    AFTER UPDATE OF last_activity_at, last_progress_at ON projection_thread_sessions
    WHEN OLD.last_activity_at IS NOT NEW.last_activity_at
      OR OLD.last_progress_at IS NOT NEW.last_progress_at
    BEGIN
      INSERT INTO shell_snapshot_revision (id, revision) VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_shell_snapshot_revision_import_origin_insert
    AFTER INSERT ON project_import_origins
    BEGIN
      INSERT INTO shell_snapshot_revision (id, revision) VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_shell_snapshot_revision_import_origin_update
    AFTER UPDATE ON project_import_origins
    BEGIN
      INSERT INTO shell_snapshot_revision (id, revision) VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_shell_snapshot_revision_import_origin_delete
    AFTER DELETE ON project_import_origins
    BEGIN
      INSERT INTO shell_snapshot_revision (id, revision) VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
    END
  `;
});
