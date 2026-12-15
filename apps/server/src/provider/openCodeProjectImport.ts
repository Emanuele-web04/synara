// Read the local OpenCode database without starting a server, loading plugins or running migrations.
import { lstat } from "node:fs/promises";
import path from "node:path";
import { Predicate } from "effect";
import {
  openReadOnlyDatabase,
  statement,
  transcriptRows,
  type ReadonlyDatabase,
} from "./historySqlite";
import { visibleText } from "./exportProjectImport";
import type { NativeImportSession, NativeProjectImportCatalog } from "./projectImportTypes";

type Row = Record<string, unknown>;
const sessionSelect = `SELECT id, directory, title, time_created, time_updated, time_archived
  FROM session WHERE parent_id IS NULL AND revert IS NULL`;

// A user summary contains file diffs. Only an assistant summary is hidden.
// A provisional answer can be rewritten in place, which would permanently
// break prefix matching on the next sync. Older rows may lack timing metadata.
const settledAssistant = `json_extract(m.data,'$.summary') IS NOT 1 AND (
  json_extract(m.data,'$.time.created') IS NULL OR
  json_extract(m.data,'$.time.completed') IS NOT NULL OR
  json_extract(m.data,'$.finish') IS NOT NULL OR
  json_extract(m.data,'$.error') IS NOT NULL
)`;

async function snapshot<T>(file: string, read: (db: ReadonlyDatabase) => T) {
  const db = await openReadOnlyDatabase(file);
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    try {
      return read(db);
    } finally {
      db.exec("ROLLBACK");
    }
  } finally {
    db.close();
  }
}

export async function discoverOpenCodeStore(
  sourceHome: string,
  limit: number,
  externalId?: string,
): Promise<NativeProjectImportCatalog> {
  const info = await lstat(sourceHome).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  if (!info) return { sourceHome, sessions: [], projects: [] };
  if (!info.isFile()) throw new Error("Expected a local OpenCode database.");
  return snapshot(sourceHome, (db) => {
    const rows =
      externalId === undefined
        ? statement(db, sessionSelect + " ORDER BY time_updated DESC,id LIMIT ?").all(limit + 1)
        : statement(db, sessionSelect + " AND id=?").all(externalId);
    const sessions: NativeImportSession[] = [];
    for (const row of rows.slice(0, limit) as Row[]) {
      if (
        typeof row.id !== "string" ||
        !row.id.trim() ||
        row.id.includes("\0") ||
        typeof row.directory !== "string" ||
        !path.isAbsolute(row.directory)
      )
        continue;
      const created = new Date(Number(row.time_created));
      const updated = new Date(Number(row.time_updated));
      if (!Number.isFinite(+created) || !Number.isFinite(+updated)) continue;
      sessions.push({
        id: row.id,
        cwd: row.directory,
        title: typeof row.title === "string" && row.title.trim() ? row.title.trim() : row.id,
        createdAt: created.toISOString(),
        updatedAt: updated.toISOString(),
        projectId: null,
        archived: row.time_archived != null,
        transcriptFile: ".",
      });
    }
    return { sourceHome, projects: [], sessions, truncated: rows.length > limit };
  });
}

export async function readOpenCodeStore(file: string, session: string) {
  if (!(await lstat(file)).isFile()) throw new Error("Expected a local OpenCode database.");
  return snapshot(file, (db) => {
    const info = statement(db, sessionSelect + " AND id=?").get(session) as Row | undefined;
    if (typeof info?.directory !== "string")
      throw new Error("OpenCode session changed. Refresh and retry.");
    const messages: { role: "user" | "assistant"; text: string; createdAt: string }[] = [];
    const modern = statement(
      db,
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_message'",
    ).get()
      ? transcriptRows(
          db,
          `SELECT type,data,time_created FROM session_message m
        WHERE session_id=? AND type IN ('user','assistant','location-switched')
          AND (type != 'assistant' OR (${settledAssistant}))
        ORDER BY seq LIMIT 10001`,
          session,
          "data",
        )
      : [];
    let count = 0;
    for (const row of modern) {
      if (++count > 10000) throw new Error("OpenCode history is too large.");
      if (row.type === "location-switched")
        throw new Error("This conversation changed workspaces.");
      const message: unknown = JSON.parse(String(row.data));
      if (!Predicate.isObject(message)) throw new Error();
      const role = row.type;
      if (role !== "user" && role !== "assistant") continue;
      const text = visibleText(role === "user" ? message.text : message.content);
      if (text.trim())
        messages.push({ role, text, createdAt: new Date(Number(row.time_created)).toISOString() });
    }
    // The current release can have both layouts, even in a newly created store.
    if (!count) {
      const parts = transcriptRows(
        db,
        `SELECT m.id,m.time_created,json_extract(m.data,'$.role') AS role,p.data
        FROM message m JOIN part p ON p.message_id=m.id AND p.session_id=m.session_id
        WHERE m.session_id=? AND json_extract(p.data,'$.type')='text'
          AND json_extract(m.data,'$.role') IN ('user','assistant')
          AND (json_extract(m.data,'$.role')='user' OR (${settledAssistant}))
        ORDER BY m.time_created,m.id,p.id LIMIT 10001`,
        session,
        "data",
      );
      let previous: unknown;
      for (const row of parts) {
        if (++count > 10000) throw new Error("OpenCode history is too large.");
        const role = row.role;
        if (role !== "user" && role !== "assistant") continue;
        const text = visibleText([JSON.parse(String(row.data))]);
        if (!text.trim()) continue;
        if (previous === row.id && messages.length) messages.at(-1)!.text += "\n" + text;
        else
          messages.push({
            role,
            text,
            createdAt: new Date(Number(row.time_created)).toISOString(),
          });
        previous = row.id;
      }
    }
    return { session, cwd: info.directory, messages };
  });
}
