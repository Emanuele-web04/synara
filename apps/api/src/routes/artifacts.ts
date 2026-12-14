import { ArtifactId, ArtifactSnapshot, ARTIFACT_MAX_HTML_BYTES } from "@synara/contracts";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Schema } from "effect";
import type { Context, Hono } from "hono";
import { publicArtifactResponse } from "../artifactPage";
import { readArtifactObject } from "../artifactMigration";
import { isArtifactObjectKey } from "../artifactObject";
import type { ArtifactStorage } from "../artifactStorage";
import { isProfileBillingEntitled } from "../billing/accessPolicy";
import type * as schema from "../db/schema";
import {
  accountDeletions,
  artifactPublications as sites,
  billingAccounts as accounts,
} from "../db/schema";
import { createRateLimiter } from "../rateLimit";

const MAX_PUBLICATIONS_PER_USER = 100;

const limited = (c: Context) =>
  c.json({ error: "validation_failed", message: "Try again in a minute." }, 429);

export function registerArtifactRoutes(
  v1: Hono,
  deps: {
    db: NodePgDatabase<typeof schema>;
    apiIssuer: string;
    publicOrigin?: string;
    session: (c: Context) => Promise<{ userId: string } | Response>;
    requireAlto: (c: Context, userId: string) => Promise<Response | null>;
    initializeBilling?: () => Promise<void>;
    storage?: ArtifactStorage;
    callerIp: (c: Context) => string;
  },
) {
  const views = createRateLimiter({ limit: 120, windowMs: 60_000 });
  const writes = createRateLimiter({ limit: 20, windowMs: 60_000 });
  const { db } = deps;
  const validId = Schema.is(ArtifactId);
  const validPublicId = Schema.is(Schema.String.check(Schema.isUUID(4)));

  const fields = { id: sites.id, revision: sites.revision };
  const url = (id: string) =>
    deps.publicOrigin
      ? new URL(`/a/${id}`, deps.publicOrigin).href
      : new URL(`/api/v1/a/${id}`, deps.apiIssuer).href;
  const describe = (row?: { id: string; revision: string }) => ({
    publication: row ? { url: url(row.id), revision: row.revision } : null,
  });

  v1.get("/a/:id", async (c) => {
    const id = c.req.param("id");
    if (!views.tryConsume(deps.callerIp(c))) return limited(c);
    c.header("Cache-Control", "no-store");
    if (!validPublicId(id)) return c.notFound();
    if (!deps.initializeBilling) return c.notFound();
    await deps.initializeBilling();
    // Read the live grant and the publication in a single database snapshot.
    // The viewer never calls Polar or authorizes using a cached object.
    const [site] = await db
      .select({
        id: sites.id,
        title: sites.title,
        html: sites.html,
        objectKey: sites.objectKey,
        accessGranted: accounts.accessGranted,
        validUntil: accounts.validUntil,
      })
      .from(sites)
      .innerJoin(accounts, eq(accounts.userId, sites.userId))
      .where(and(eq(sites.id, id), isNull(accounts.deletedAt)))
      .limit(1);
    if (
      !site ||
      !isProfileBillingEntitled({
        enforcementEnabled: true,
        stored: {
          accessGranted: site.accessGranted,
          validUntil: site.validUntil?.toISOString() ?? null,
        },
      })
    )
      return c.notFound();

    const { title, objectKey } = site;
    if (deps.publicOrigin) {
      c.header("X-Content-Type-Options", "nosniff");
      c.header("X-Robots-Tag", "noindex, nofollow");
      if (
        c.req.header("x-synara-artifact-format") === "r2-v1" &&
        isArtifactObjectKey(objectKey, site.id)
      ) {
        return c.json({ title, objectKey, ...(site.html === null ? {} : { html: site.html }) });
      }
    }
    // Older viewers and self-hosted links retain their original contract.
    let html = site.html;
    if (html === null && objectKey && deps.storage) {
      html = await readArtifactObject(deps.storage, site.id, objectKey).catch(() => null);
    }
    if (html === null) return c.body(null, 503);
    return deps.publicOrigin ? c.json({ title, html }) : publicArtifactResponse({ title, html });
  });

  v1.on(["GET", "PUT", "DELETE"], "/artifacts/:artifactId", async (c) => {
    const owner = await deps.session(c);
    if (owner instanceof Response) return owner;
    const { userId } = owner;
    const artifactId = c.req.param("artifactId");
    if (!validId(artifactId)) return c.notFound();
    const owned = and(eq(sites.userId, userId), eq(sites.artifactId, artifactId));
    c.header("Cache-Control", "no-store");
    if (c.req.method === "GET") {
      const [row] = await db.select(fields).from(sites).where(owned).limit(1);
      return c.json(describe(row));
    }
    // A lapsed creator must still be able to remove their public content.
    if (c.req.method === "DELETE") {
      await db.delete(sites).where(owned);
      return c.json(describe());
    }
    if (!writes.tryConsume(userId)) return limited(c);
    const snapshot: unknown = await c.req.json().catch(() => null);
    if (
      !Schema.is(ArtifactSnapshot)(snapshot) ||
      Buffer.byteLength(snapshot.html) > ARTIFACT_MAX_HTML_BYTES ||
      snapshot.html.includes("\0") ||
      /\p{Cc}/u.test(snapshot.title)
    ) {
      return c.json({ error: "validation_failed", message: "Invalid or oversized artifact." }, 400);
    }
    const denied = await deps.requireAlto(c, userId);
    if (denied) return denied;
    const { html, title, revision, expectedPublicationUrl } = snapshot;
    return db.transaction(async (tx) => {
      // Serialize with the account erasure fence and concurrent creates. Recheck
      // after the external billing round-trip, without holding a lock across it.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:${userId}`}, 0))`,
      );
      const [deleting] = await tx
        .select({ id: accountDeletions.userId })
        .from(accountDeletions)
        .where(eq(accountDeletions.userId, userId));
      if (deleting) return c.json({ error: "unauthorized", message: "Account unavailable" }, 401);
      const stalePublication = () =>
        c.json(
          { error: "validation_failed", message: "The publication changed. Refresh and retry." },
          409,
        );
      const [existing] = await tx.select(fields).from(sites).where(owned);
      if (expectedPublicationUrl !== (existing ? url(existing.id) : null))
        return stalePublication();

      if (existing) {
        // A DELETE after the check must win over an in-flight update.
        const [updated] = await tx
          .update(sites)
          .set({ html, title, revision, objectKey: null, storageAttemptAt: null })
          .where(and(owned, eq(sites.id, existing.id)))
          .returning(fields);
        return updated ? c.json(describe(updated)) : stalePublication();
      }

      const [total] = await tx.select({ n: count() }).from(sites).where(eq(sites.userId, userId));
      if ((total?.n ?? 0) >= MAX_PUBLICATIONS_PER_USER)
        return c.json(
          {
            error: "validation_failed",
            message: "Revoke an existing link before publishing another page.",
          },
          409,
        );

      const [saved] = await tx
        .insert(sites)
        .values({ userId, artifactId, html, title, revision })
        .returning(fields);
      return c.json(describe(saved));
    });
  });
}
