import { ARTIFACT_MAX_HTML_BYTES } from "@synara/contracts";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { artifactObjectKey, isArtifactObjectKey, verifyArtifactHtml } from "./artifactObject";
import type { ArtifactStorage } from "./artifactStorage";
import type { ArtifactStorageConfig } from "./config";
import type * as schema from "./db/schema";
import { artifactObjectCleanup as cleanup, artifactPublications as sites } from "./db/schema";

type Database = NodePgDatabase<typeof schema>;
type Site = Pick<typeof sites.$inferSelect, "id" | "html" | "objectKey">;
type Mode = ArtifactStorageConfig["mode"];

export async function readArtifactObject(storage: ArtifactStorage, id: string, key: string) {
  if (!isArtifactObjectKey(key, id)) throw new Error("Invalid artifact key");
  const html = await storage.get(key);
  if (!(await verifyArtifactHtml(key, html))) throw new Error("Artifact integrity check failed");
  return html;
}

// No lock spans a network request. Compare both sources so a late upload,
// restore or retry cannot undo a replacement, a revocation or another sweep.
async function transfer(db: Database, storage: ArtifactStorage, mode: Mode, site: Site) {
  const { id, html, objectKey } = site;
  const unchanged = and(
    eq(sites.id, id),
    html === null ? isNull(sites.html) : eq(sites.html, html),
    objectKey === null ? isNull(sites.objectKey) : eq(sites.objectKey, objectKey),
  );
  if (mode === "restore") {
    if (!objectKey) return;
    const body = html ?? (await readArtifactObject(storage, id, objectKey));
    await db
      .update(sites)
      .set({ html: body, objectKey: null, storageAttemptAt: null })
      .where(unchanged);
    return;
  }
  if (html === null || Buffer.byteLength(html) > ARTIFACT_MAX_HTML_BYTES) return;
  if (objectKey) {
    // At cutover re-read every shadow copy before dropping the SQL body.
    if (mode !== "migrate") return;
    if ((await readArtifactObject(storage, id, objectKey)) !== html)
      throw new Error("Artifact copy mismatch");
    await db.update(sites).set({ html: null, storageAttemptAt: null }).where(unchanged);
    return;
  }

  const key = await artifactObjectKey(id, html);
  // A crash even *during* PUT leaves a durable cleanup ticket. Its deadline
  // exceeds the bounded PUT/GET timeouts by a wide margin.
  await db
    .insert(cleanup)
    .values({ key, uploading: true, deleteAfter: sql`now() + interval '1 hour'` });
  await storage.put(key, html);
  if ((await readArtifactObject(storage, id, key)) !== html)
    throw new Error("Artifact upload mismatch");
  await db.transaction(async (tx) => {
    const [ticket] = await tx
      .delete(cleanup)
      .where(
        and(
          eq(cleanup.key, key),
          eq(cleanup.uploading, true),
          sql`${cleanup.deleteAfter} > clock_timestamp()`,
        ),
      )
      .returning({ key: cleanup.key });
    if (!ticket) return;
    const [attached] = await tx
      .update(sites)
      .set({ objectKey: key, html: mode === "copy" ? html : null, storageAttemptAt: null })
      .where(unchanged)
      .returning({ id: sites.id });
    if (!attached) await tx.insert(cleanup).values({ key });
  });
}

// Claim durably before I/O. Extending the retry deadline must never allow a
// delayed uploader to attach an expired object, even if DELETE fails.
async function collect(db: Database, storage: ArtifactStorage) {
  const due = db
    .select({ key: cleanup.key })
    .from(cleanup)
    .where(sql`${cleanup.deleteAfter} <= now()`)
    .orderBy(cleanup.deleteAfter)
    .limit(16)
    .for("update", { skipLocked: true });
  const retired = await db
    .update(cleanup)
    .set({ uploading: false, deleteAfter: sql`now() + interval '5 minutes'` })
    .where(sql`${cleanup.key} in (${due})`)
    .returning({ key: cleanup.key });
  const outcomes = await Promise.allSettled(
    retired.map(async ({ key }) => {
      if (!isArtifactObjectKey(key)) throw new Error("Invalid cleanup key");
      await storage.delete(key);
      await db.delete(cleanup).where(eq(cleanup.key, key));
    }),
  );
  if (outcomes.some((result) => result.status === "rejected"))
    throw new Error("Artifact cleanup pending");
}

export async function sweepArtifactStorage(db: Database, storage: ArtifactStorage, mode: Mode) {
  const jobs: Promise<void>[] = [];
  if (mode !== "read") {
    const pending =
      mode === "restore"
        ? isNotNull(sites.objectKey)
        : mode === "copy"
          ? isNull(sites.objectKey)
          : isNotNull(sites.html);
    // Claim a bounded batch. A failed transfer backs off so the next rows
    // can still progress. Process restarts automatically release stale claims.
    const ids = db
      .select({ id: sites.id })
      .from(sites)
      .where(
        and(
          pending,
          or(
            isNull(sites.storageAttemptAt),
            sql`${sites.storageAttemptAt} < now() - interval '5 minutes'`,
          ),
        ),
      )
      .orderBy(sql`${sites.storageAttemptAt} nulls first`, sites.id)
      .limit(8)
      .for("update", { skipLocked: true });
    const batch = await db
      .update(sites)
      .set({ storageAttemptAt: sql`now()` })
      .where(sql`${sites.id} in (${ids})`)
      .returning({ id: sites.id, html: sites.html, objectKey: sites.objectKey });
    jobs.push(...batch.map((row) => transfer(db, storage, mode, row)));
  }
  jobs.push(collect(db, storage));
  const results = await Promise.allSettled(jobs);
  if (results.some((result) => result.status === "rejected"))
    throw new Error("Artifact storage work pending");
}
