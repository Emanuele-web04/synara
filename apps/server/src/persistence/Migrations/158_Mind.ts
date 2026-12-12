import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * FTS5 is a compile-time option, and not every SQLite build ships it. When it
 * is missing, `CREATE VIRTUAL TABLE ... USING fts5` fails while the statement
 * is prepared, which would abort the entire migration chain: every user of
 * such a build could not start the server, Mind or not. Probe inside a
 * savepoint and roll it back so a build without the module is left with no
 * residue, then record the answer durably — a missing index on its own is
 * indistinguishable from a dropped one, and Mind's contract is that a dropped
 * index surfaces instead of masquerading as an empty result.
 */
const probeFts5 = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* sql`SAVEPOINT mind_fts5_probe`;
    const created = yield* sql`CREATE VIRTUAL TABLE temp.mind_fts5_probe USING fts5(text)`.pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    );
    yield* sql`ROLLBACK TO mind_fts5_probe`.pipe(Effect.ignore);
    yield* sql`RELEASE mind_fts5_probe`.pipe(Effect.ignore);
    return created;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "Mind: the FTS5 probe could not run; installing without the memory search index.",
        { error: error.message },
      ).pipe(Effect.as(false)),
    ),
  );

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS mind_memories (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
    type TEXT NOT NULL CHECK (type IN ('semantic','episodic','procedural','decision')),
    text_hash TEXT NOT NULL,
    peak_weight REAL NOT NULL CHECK (peak_weight BETWEEN 0 AND 1),
    access_count INTEGER NOT NULL DEFAULT 0 CHECK (access_count >= 0),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    created_at TEXT NOT NULL,
    last_accessed_at TEXT NOT NULL,
    source_thread_id TEXT,
    source_provider TEXT,
    UNIQUE (project_id, text_hash)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_mind_memories_project ON mind_memories(project_id, pinned, last_accessed_at)`;
  yield* sql`CREATE TABLE IF NOT EXISTS mind_journal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    op TEXT NOT NULL CHECK (op IN ('remember','confirm','forget','pin','unpin','prune')),
    actor TEXT NOT NULL,
    thread_id TEXT,
    turn_id TEXT,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_mind_journal_turn ON mind_journal(memory_id, op, turn_id)`;

  yield* sql`CREATE TABLE IF NOT EXISTS mind_capabilities (
    name TEXT PRIMARY KEY NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
  )`;
  const fts5Available = yield* probeFts5(sql);
  // Single row, replaced on every replay: a partial rerun can neither duplicate
  // it nor leave the recorded capability out of step with the probe.
  yield* sql`
    INSERT INTO mind_capabilities (name, enabled) VALUES ('fts5', ${fts5Available ? 1 : 0})
    ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled
  `;
  if (!fts5Available) {
    yield* Effect.logWarning(
      "Mind: this SQLite build has no FTS5 module; search and recall answer from the fallback.",
    );
    return;
  }

  yield* sql`CREATE VIRTUAL TABLE IF NOT EXISTS mind_memories_fts USING fts5(text, content='mind_memories', content_rowid='rowid', tokenize='unicode61')`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS mind_memories_fts_insert AFTER INSERT ON mind_memories BEGIN INSERT INTO mind_memories_fts(rowid, text) VALUES (new.rowid, new.text); END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS mind_memories_fts_update AFTER UPDATE OF text ON mind_memories BEGIN INSERT INTO mind_memories_fts(mind_memories_fts, rowid, text) VALUES ('delete', old.rowid, old.text); INSERT INTO mind_memories_fts(rowid, text) VALUES (new.rowid, new.text); END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS mind_memories_fts_delete AFTER DELETE ON mind_memories BEGIN INSERT INTO mind_memories_fts(mind_memories_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END`;
});
