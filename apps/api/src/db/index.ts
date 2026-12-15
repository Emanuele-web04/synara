import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

/** Below the desktop client's 15 s request timeout so an exhausted pool answers instead of hanging; no statement timeout is set. */
export const POOL_CONNECTION_TIMEOUT_MS = 5_000;

/** Polls arrive further apart than pg's default 10 s, which closed and reopened a connection (pooler auth plus DISCARD ALL) for most of them. */
export const POOL_IDLE_TIMEOUT_MS = 60_000;

export function createDb(databaseUrl: string): {
  db: NodePgDatabase<typeof schema>;
  pool: pg.Pool;
} {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
    keepAlive: true,
  });
  // An idle client dropped by the server emits error; without a listener that crashes the process.
  // Only a fixed line is logged, as the text can carry connection details.
  pool.on("error", () => {
    console.error("[api] Idle database connection closed");
  });
  const db = drizzle(pool, { schema });
  return { db, pool };
}
