// Loaded dynamically so bundlers don't try to resolve the runtime-only
// "bun:sqlite" specifier (same pattern as providerUsage/sqlite.ts).
const importRuntimeModule = (specifier: string): Promise<unknown> =>
  Function("specifier", "return import(specifier)")(specifier) as Promise<unknown>;

interface ReadonlyStatement {
  get: (...params: ReadonlyArray<unknown>) => unknown;
  all: (...params: ReadonlyArray<unknown>) => ReadonlyArray<unknown>;
}

export interface ReadonlyDatabase {
  query?: (sql: string) => ReadonlyStatement; // bun:sqlite
  prepare?: (sql: string) => ReadonlyStatement; // node:sqlite
  exec: (sql: string) => unknown;
  close: () => unknown;
}

export async function openBunDatabase(
  dbPath: string,
  readonly: boolean,
): Promise<ReadonlyDatabase> {
  const { Database } = (await importRuntimeModule("bun:sqlite")) as {
    Database: new (path: string, options: { readonly: boolean }) => ReadonlyDatabase;
  };
  return new Database(dbPath, { readonly });
}

export async function openReadOnlyDatabase(dbPath: string): Promise<ReadonlyDatabase> {
  if (process.versions.bun !== undefined) {
    return openBunDatabase(dbPath, true);
  }
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(dbPath, { readOnly: true }) as unknown as ReadonlyDatabase;
}

export function statement(database: ReadonlyDatabase, sql: string): ReadonlyStatement {
  const prepared = database.prepare?.(sql) ?? database.query?.(sql);
  if (!prepared) throw new Error("SQLite reader is unavailable on this runtime.");
  return prepared;
}
