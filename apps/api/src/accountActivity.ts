import { createHmac } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./db/schema";

type Database = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const activity = schema.accountActivity;
const currentHour = sql`date_trunc('hour', CURRENT_TIMESTAMP, 'UTC')`;
const windowStart = sql`${currentHour} - interval '167 hours'`;

function lockActivity(tx: Transaction, key: string) {
  return tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/** One short-lived receipt per account. The dedicated key cannot join product events. */
export function createAccountActivity(db: Database, secret: string) {
  if (!/^[0-9a-f]{64}$/i.test(secret)) throw new Error("Invalid account activity key");
  const secretBytes = Buffer.from(secret, "hex");
  const generation =
    createHmac("sha256", secretBytes).update("synara-account-opening:report").digest("hex") + ":";
  const accountKey = (userId: string) =>
    generation +
    createHmac("sha256", secretBytes)
      .update("synara-account-opening:v1\0")
      .update(userId)
      .digest("hex");

  return {
    async recordOpening(userId: string) {
      const key = accountKey(userId);
      await db.transaction(async (tx) => {
        await lockActivity(tx, key);
        await tx.execute(sql`
          INSERT INTO ${activity} (account_key, last_opened_hour)
          SELECT ${key}, ${currentHour}
          WHERE NOT EXISTS (
            SELECT 1 FROM ${schema.accountDeletions}
            WHERE ${schema.accountDeletions.userId} = ${userId}
          )
          ON CONFLICT (account_key) DO UPDATE
          SET last_opened_hour = excluded.last_opened_hour
          WHERE ${activity.lastOpenedHour} < excluded.last_opened_hour
        `);
      });
    },
    async weeklyOpenings() {
      const { rows } = await db.execute<{ count: string; from: string; through: string }>(sql`
        SELECT count(*) AS count, ${windowStart} AS "from", CURRENT_TIMESTAMP AS through
        FROM ${activity}
        WHERE ${activity.lastOpenedHour} >= ${windowStart}
          AND ${activity.lastOpenedHour} <= ${currentHour}
          AND starts_with(${activity.accountKey}, ${generation})
      `);
      const result = rows[0]!;
      return {
        weeklyActiveAccounts: Number(result.count),
        windowStart: new Date(result.from).toISOString(),
        asOf: new Date(result.through).toISOString(),
      };
    },
    async erase(tx: Transaction, userId: string) {
      const key = accountKey(userId);
      await lockActivity(tx, key);
      await tx.delete(activity).where(eq(activity.accountKey, key));
    },
  };
}

export type AccountActivity = ReturnType<typeof createAccountActivity>;

export async function pruneAccountActivity(db: Database): Promise<void> {
  await db.delete(activity).where(sql`${activity.lastOpenedHour} < ${windowStart}`);
}
