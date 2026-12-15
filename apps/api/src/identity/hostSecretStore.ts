import {
  HOST_SECRET_HISTORY_LIMIT,
  type StoredHostSecret,
  type SyncKeyWrap,
} from "@synara/contracts";
import { and, desc, eq, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema";
import { hostSecretVersions, hostSecrets, syncKeyWraps } from "../db/schema";
import type { HostSecretStore } from "./interfaces";

/** Pairing is hands-on, so an uncollected wrap is abandoned; the short TTL limits exposure of a wrap sent to the wrong device. */
export const SYNC_KEY_WRAP_TTL_MS = 60 * 60 * 1000;

type HostSecretRow = typeof hostSecrets.$inferSelect;

type HostSecretDeleter = Pick<NodePgDatabase<typeof schema>, "delete">;

/** No FK to hosts, so nothing deletes these implicitly; the host-delete transaction removes them explicitly through this helper. */
export async function deleteHostSecretRows(
  writer: HostSecretDeleter,
  hostId: string,
): Promise<void> {
  await writer.delete(hostSecrets).where(eq(hostSecrets.hostId, hostId));
  await writer.delete(hostSecretVersions).where(eq(hostSecretVersions.hostId, hostId));
}

/** An absent row reports version 0, so create and update share one compare-and-swap. */
export const HOST_SECRET_ABSENT_VERSION = 0;

function toStoredHostSecret(row: HostSecretRow): StoredHostSecret {
  return {
    ciphertext: row.ciphertext,
    iv: row.iv,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createHostSecretStore(db: NodePgDatabase<typeof schema>): HostSecretStore {
  return {
    async read(hostId, ownerUserId) {
      const [row] = await db
        .select()
        .from(hostSecrets)
        .where(and(eq(hostSecrets.hostId, hostId), eq(hostSecrets.ownerUserId, ownerUserId)))
        .limit(1);
      return row ? toStoredHostSecret(row) : null;
    },

    async write(input) {
      return db.transaction(async (tx) => {
        // FOR UPDATE, not an optimistic UPDATE: the write also archives and trims history, and interleaved writers would make it order-dependent.
        const [current] = await tx
          .select()
          .from(hostSecrets)
          .where(eq(hostSecrets.hostId, input.hostId))
          .limit(1)
          .for("update");

        // A row owned by someone else is reported as a stale-version conflict: ownership transferred between the host check and the write.
        const currentVersion = current?.version ?? HOST_SECRET_ABSENT_VERSION;
        if (
          currentVersion !== input.expectedVersion ||
          (current !== undefined && current.ownerUserId !== input.ownerUserId)
        ) {
          return { ok: false as const, currentVersion };
        }

        if (current) {
          // Archive before overwriting in the same transaction so a failed trim or insert takes the overwrite down with it.
          await tx.insert(hostSecretVersions).values({
            hostId: current.hostId,
            ownerUserId: current.ownerUserId,
            ciphertext: current.ciphertext,
            iv: current.iv,
            version: current.version,
            updatedAt: current.updatedAt,
          });
          // Trim by version: unique and ordered per host, unlike timestamps that can tie or ids that depend on insertion order across a restore.
          const [cutoff] = await tx
            .select({ version: hostSecretVersions.version })
            .from(hostSecretVersions)
            .where(eq(hostSecretVersions.hostId, current.hostId))
            .orderBy(desc(hostSecretVersions.version))
            .limit(1)
            .offset(HOST_SECRET_HISTORY_LIMIT - 1);
          if (cutoff) {
            await tx
              .delete(hostSecretVersions)
              .where(
                and(
                  eq(hostSecretVersions.hostId, current.hostId),
                  lt(hostSecretVersions.version, cutoff.version),
                ),
              );
          }
        }

        const values = {
          hostId: input.hostId,
          ownerUserId: input.ownerUserId,
          ciphertext: input.envelope.ciphertext,
          iv: input.envelope.iv,
          version: input.envelope.version,
          updatedAt: new Date(),
        };
        // Upsert, not a branch on current: an absent row has nothing to lock, so two first writers can both reach here.
        const [row] = await tx
          .insert(hostSecrets)
          .values(values)
          .onConflictDoUpdate({
            target: hostSecrets.hostId,
            set: {
              ownerUserId: values.ownerUserId,
              ciphertext: values.ciphertext,
              iv: values.iv,
              version: values.version,
              updatedAt: values.updatedAt,
            },
            // Guards the race the lock cannot: a concurrent first write inserted between the SELECT and here.
            setWhere: eq(hostSecrets.version, input.expectedVersion),
          })
          .returning();
        if (!row) {
          // Re-read to report the winning version; answering expectedVersion would hand the client its stale value and loop.
          const [winner] = await tx
            .select({ version: hostSecrets.version })
            .from(hostSecrets)
            .where(eq(hostSecrets.hostId, input.hostId))
            .limit(1);
          return {
            ok: false as const,
            currentVersion: winner?.version ?? HOST_SECRET_ABSENT_VERSION,
          };
        }
        return { ok: true as const, secret: toStoredHostSecret(row) };
      });
    },

    async history(hostId, ownerUserId) {
      const rows = await db
        .select()
        .from(hostSecretVersions)
        .where(
          and(
            eq(hostSecretVersions.hostId, hostId),
            eq(hostSecretVersions.ownerUserId, ownerUserId),
          ),
        )
        .orderBy(desc(hostSecretVersions.version))
        .limit(HOST_SECRET_HISTORY_LIMIT);
      return rows.map((row) => ({
        ciphertext: row.ciphertext,
        iv: row.iv,
        version: row.version,
        updatedAt: row.updatedAt.toISOString(),
      }));
    },

    async putWrap(input) {
      const expiresAt = new Date(Date.now() + SYNC_KEY_WRAP_TTL_MS);
      await db.delete(syncKeyWraps).where(lt(syncKeyWraps.expiresAt, new Date()));
      await db
        .insert(syncKeyWraps)
        .values({
          recipientDeviceId: input.recipientDeviceId,
          ownerUserId: input.ownerUserId,
          wrap: input.wrap,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: syncKeyWraps.recipientDeviceId,
          set: {
            ownerUserId: input.ownerUserId,
            wrap: input.wrap,
            createdAt: new Date(),
            expiresAt,
          },
        });
      return { expiresAt: expiresAt.toISOString() };
    },

    async takeWrap(recipientDeviceId, ownerUserId) {
      // DELETE ... RETURNING makes fetch and consume one statement, so racing readers cannot both receive the wrap.
      const rows = await db
        .delete(syncKeyWraps)
        .where(
          and(
            eq(syncKeyWraps.recipientDeviceId, recipientDeviceId),
            eq(syncKeyWraps.ownerUserId, ownerUserId),
          ),
        )
        .returning();
      const row = rows[0];
      if (!row) return null;
      // Expired rows are consumed but not served: an abandoned pairing must not complete later.
      if (row.expiresAt.getTime() <= Date.now()) return null;
      return { wrap: row.wrap as SyncKeyWrap, createdAt: row.createdAt.toISOString() };
    },
  };
}
