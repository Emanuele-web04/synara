// FILE: providerUsage/sqlite.ts
// Purpose: Read-only access to provider SQLite databases: key/value lookups from VS Code-style
// `ItemTable` databases (e.g. Cursor's state.vscdb), and a read-only connection for other
// stores (e.g. agy's conversations). Mirrors the bun:sqlite / node:sqlite runtime branching used
// in homeMigration.ts so it works under both runtimes. Lookups return {} on any failure.

import { pathToFileURL } from "node:url";

// Loaded dynamically so bundlers don't try to resolve the runtime-only "bun:sqlite" specifier.
const importRuntimeModule = (specifier: string): Promise<unknown> =>
  Function("specifier", "return import(specifier)")(specifier) as Promise<unknown>;

interface ReadonlyStatement {
  get: (...params: ReadonlyArray<unknown>) => unknown;
  all: (...params: ReadonlyArray<unknown>) => ReadonlyArray<unknown>;
}

export interface ReadonlyDatabase {
  query?: (sql: string) => ReadonlyStatement; // bun:sqlite
  prepare?: (sql: string) => ReadonlyStatement; // node:sqlite
  close: () => unknown;
}

/** A prepared statement on either runtime. */
export function readonlyStatement(database: ReadonlyDatabase, sql: string): ReadonlyStatement {
  const statement = database.query?.(sql) ?? database.prepare?.(sql);
  if (!statement) throw new Error("SQLite statement could not be prepared.");
  return statement;
}

/**
 * Opens a database read-only. `immutable` reads the file as it is, with no locks and no
 * `-wal`/`-shm` files: a read-only connection cannot always create those for a WAL database
 * its writer closed, and it must not leave them behind in another program's folder.
 */
export async function openReadOnlyDatabase(
  dbPath: string,
  options: { readonly immutable?: boolean } = {},
): Promise<ReadonlyDatabase> {
  const uri = options.immutable ? pathToFileURL(dbPath) : null;
  uri?.searchParams.set("immutable", "1");
  if (process.versions.bun !== undefined) {
    const { Database } = (await importRuntimeModule("bun:sqlite")) as {
      Database: new (path: string, options: { readonly: boolean }) => ReadonlyDatabase;
    };
    return new Database(uri?.href ?? dbPath, { readonly: true });
  }
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(uri ?? dbPath, { readOnly: true }) as unknown as ReadonlyDatabase;
}

function coerceCell(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString("utf8");
  }
  return undefined;
}

/**
 * Look up several keys from an `ItemTable(key, value)` SQLite DB in one open. Returns a map of
 * the keys that were found. Never throws; missing DB / locked DB / missing table -> {}.
 */
export async function readItemTableValues(input: {
  dbPath: string;
  keys: ReadonlyArray<string>;
}): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  let database: ReadonlyDatabase | null = null;
  try {
    database = await openReadOnlyDatabase(input.dbPath);
    const sql = "SELECT value FROM ItemTable WHERE key = ?";
    const statement = database.query?.(sql) ?? database.prepare?.(sql);
    if (!statement) {
      return result;
    }
    for (const key of input.keys) {
      const row = statement.get(key) as { value?: unknown } | null | undefined;
      const value = coerceCell(row?.value);
      if (value !== undefined) {
        result[key] = value;
      }
    }
  } catch {
    return result;
  } finally {
    try {
      database?.close();
    } catch {
      // ignore close failures
    }
  }
  return result;
}
