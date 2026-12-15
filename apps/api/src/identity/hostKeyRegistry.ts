import {
  DEVICE_USER_CODE_ALPHABET,
  HOST_LINK_JWT_TYP,
  HOST_LINK_MAX_AGE_SECONDS,
  HOST_PROOF_JWT_TYP,
  HOST_PROOF_MAX_AGE_SECONDS,
  HostLinkClaims,
  HostProofClaims,
  LinkedAccountHost,
} from "@synara/contracts";
import { and, eq, exists, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { Schema } from "effect";
import { decodeJwt } from "jose";
import { createHash, randomBytes } from "node:crypto";
import type * as schema from "../db/schema";
import { hosts, linkChallenges, remoteTunnels } from "../db/schema";
import { isUniqueViolation, toAccountHost } from "./hostRecords";
import { hostEnvironmentLockKey } from "./environmentLock";
import { HostAuthDomainError, type HostKeyRegistry, type HostRecord } from "./interfaces";
import { verifyJwtWithEmbeddedJwk } from "./signing";
import { writeRevocationEvents } from "./revocationLog";

const LINK_CHALLENGE_TTL_MS = 10 * 60 * 1000;
const USER_CODE_ALPHABET = DEVICE_USER_CODE_ALPHABET;

function nonce(): string {
  return randomBytes(32).toString("base64url");
}

function userCode(): string {
  const bytes = randomBytes(8);
  return [...bytes].map((value) => USER_CODE_ALPHABET[value & 31]).join("");
}

function deviceCodeHash(deviceCode: string): string {
  return createHash("sha256").update(deviceCode).digest("hex");
}

/** Rows with a device code keep a grace period so a polling CLI is told challenge_expired, not a misleading challenge_consumed. */
const EXPIRED_CHALLENGE_GRACE_MS = 60 * 60 * 1000;
function expiredCleanupCutoff(): Date {
  return new Date(Date.now() - EXPIRED_CHALLENGE_GRACE_MS);
}

// Link-time appVersion was not refreshed on upgrade; keep every registration since Remote Connections shipped in Synara 1.5.0.
const FIRST_STABLE_REMOTE_DAY = new Date("2026-11-10T00:00:00Z");

const DAY_MS = 24 * 60 * 60 * 1000;
export const SUPERSEDED_HOST_IDLE_MS = 7 * DAY_MS;
export const ABANDONED_HOST_IDLE_MS = 30 * DAY_MS;
export const STALE_HOST_SWEEP_BATCH = 25;

/** Machine name as reinstalls report it: case-insensitive, mDNS `.local` suffix ignored. */
function normalizedHostName(name: AnyPgColumn) {
  return sql`regexp_replace(lower(${name}), '\\.local$', '')`;
}

function isLegacyRemoteHost(appVersion: AnyPgColumn) {
  return sql`coalesce(${appVersion}, '') ~ '^1[.]0[.]6-remote[.][0-9]+$'`;
}

export function hostRecordFromRow(row: HostRecord): HostRecord {
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    ownerOrgId: row.ownerOrgId,
    environmentId: row.environmentId,
    publicKeyJwk: row.publicKeyJwk,
    keyGeneration: row.keyGeneration,
    discoverable: row.discoverable,
  };
}

type LinkFailure = { ok: false; error: HostAuthDomainError };
const failed = (error: HostAuthDomainError): LinkFailure => ({ ok: false, error });

export function isHostProofAuthorization(authorization: string | undefined | null): boolean {
  return HOST_PROOF_SCHEME.test(authorization ?? "");
}
const HOST_PROOF_SCHEME = /^HostProof\s+(.+)$/i;

type UnlinkScope =
  | { hostId: string }
  | { hostIds: readonly string[] }
  | { environmentId: string; ownerUserId: string; excludeHostId: string };

async function unlinkHostRows(
  tx: {
    update: NodePgDatabase<typeof schema>["update"];
    insert: NodePgDatabase<typeof schema>["insert"];
  },
  scope: UnlinkScope,
): Promise<(typeof hosts.$inferSelect)[]> {
  // Only a linked row is unlinkable: re-unlinking would bump key_generation
  // and emit another event for no state change.
  const where =
    "hostId" in scope
      ? and(eq(hosts.id, scope.hostId), isNotNull(hosts.publicKeyJwk))
      : "hostIds" in scope
        ? and(inArray(hosts.id, [...scope.hostIds]), isNotNull(hosts.publicKeyJwk))
        : and(
            eq(hosts.environmentId, scope.environmentId),
            eq(hosts.ownerUserId, scope.ownerUserId),
            ne(hosts.id, scope.excludeHostId),
            isNotNull(hosts.publicKeyJwk),
          );
  const unlinked = await tx
    .update(hosts)
    .set({
      publicKeyJwk: null,
      discoverable: false,
      keyGeneration: sql`${hosts.keyGeneration} + 1`,
    })
    .where(where)
    .returning();
  if (unlinked.length > 0) {
    await writeRevocationEvents(
      tx,
      unlinked.map((host) => ({ hostId: host.id, kind: "host_unlinked" as const })),
    );
  }
  return unlinked;
}

export function createHostKeyRegistry(
  db: NodePgDatabase<typeof schema>,
  apiIssuer: string,
  /** Fail closed (start private) for a shared org or a failing probe: ADR 0002 requires consent before a team can reach a machine. */
  isSharedWorkspace?: (orgId: string) => Promise<boolean>,
): HostKeyRegistry {
  async function initialDiscoverability(orgId: string): Promise<boolean> {
    if (!isSharedWorkspace) return true;
    try {
      return !(await isSharedWorkspace(orgId));
    } catch {
      return false;
    }
  }

  type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

  const hostProofColumns = {
    id: hosts.id,
    ownerUserId: hosts.ownerUserId,
    ownerOrgId: hosts.ownerOrgId,
    environmentId: hosts.environmentId,
    publicKeyJwk: hosts.publicKeyJwk,
    keyGeneration: hosts.keyGeneration,
    discoverable: hosts.discoverable,
    lastSeenAt: hosts.lastSeenAt,
  };
  type HostProofRow = HostRecord & { lastSeenAt: Date };

  function parseHostProof(authorization: string | undefined | null, expectedHostId: string) {
    const match = authorization ? /^HostProof\s+(.+)$/i.exec(authorization) : null;
    const proof = match?.[1];
    if (!proof) throw new HostAuthDomainError(401, "unauthorized", "Host proof required");
    let claims: typeof HostProofClaims.Type;
    try {
      claims = Schema.decodeUnknownSync(HostProofClaims)(decodeJwt(proof));
    } catch {
      throw new HostAuthDomainError(401, "bad_proof", "Host proof is invalid");
    }
    if (claims.sub !== expectedHostId) {
      throw new HostAuthDomainError(401, "unauthorized", "Host proof does not match this host");
    }
    return { proof, claims };
  }

  async function verifyHostProof(
    proof: string,
    claims: typeof HostProofClaims.Type,
    row: HostProofRow | undefined,
  ): Promise<HostProofRow> {
    if (!row?.publicKeyJwk) {
      throw new HostAuthDomainError(401, "host_not_linked", "Host is not linked");
    }
    try {
      await verifyJwtWithEmbeddedJwk(proof, {
        typ: HOST_PROOF_JWT_TYP,
        audience: apiIssuer,
        issuer: `synara-host:${row.environmentId}`,
        algorithms: ["EdDSA"],
        maxAgeSeconds: HOST_PROOF_MAX_AGE_SECONDS,
        publicKeyJwk: row.publicKeyJwk,
      });
    } catch {
      throw new HostAuthDomainError(401, "bad_proof", "Host proof is invalid");
    }
    if (claims.keyGeneration !== row.keyGeneration) {
      throw new HostAuthDomainError(401, "bad_proof", "Host proof key generation is stale");
    }
    return row;
  }

  // Fleet hosts poll constantly; rewriting the row each time is MVCC churn, so lastSeenAt has one-minute granularity.
  const LAST_SEEN_GRANULARITY_MS = 60_000;

  const proofHints = new Map<string, HostRecord>();
  const MAX_PROOF_HINTS = 1024;

  async function readProofRow(id: string): Promise<HostProofRow | undefined> {
    const hint = proofHints.get(id);
    if (hint?.publicKeyJwk) {
      const [match] = await db
        .select({ lastSeenAt: hosts.lastSeenAt })
        .from(hosts)
        .where(
          and(
            eq(hosts.id, id),
            eq(hosts.ownerUserId, hint.ownerUserId),
            eq(hosts.ownerOrgId, hint.ownerOrgId),
            eq(hosts.environmentId, hint.environmentId),
            eq(hosts.publicKeyJwk, hint.publicKeyJwk),
            eq(hosts.keyGeneration, hint.keyGeneration),
            eq(hosts.discoverable, hint.discoverable),
          ),
        );
      if (match) return { ...hint, ...match };
      proofHints.delete(id);
    }
    const [row] = await db.select(hostProofColumns).from(hosts).where(eq(hosts.id, id)).limit(1);
    return row;
  }

  async function withAuthenticatedHost<T>(
    authorization: string | undefined | null,
    expectedHostId: string,
    action: (tx: Transaction, host: HostRecord) => Promise<T>,
  ): Promise<T> {
    const { proof, claims } = parseHostProof(authorization, expectedHostId);
    return db.transaction(async (tx) => {
      // The lock is held through the protected action. A relink/unlink cannot
      // land after proof verification but before the effect or signed ticket.
      const [selected] = await tx
        .select(hostProofColumns)
        .from(hosts)
        .where(eq(hosts.id, claims.sub))
        .limit(1)
        .for("update");
      const row = await verifyHostProof(proof, claims, selected);
      const now = new Date();
      if (row.lastSeenAt.getTime() < now.getTime() - LAST_SEEN_GRANULARITY_MS) {
        await tx.update(hosts).set({ lastSeenAt: now }).where(eq(hosts.id, row.id));
      }
      return action(tx, hostRecordFromRow(row));
    });
  }

  async function readAuthenticatedHost(
    authorization: string | undefined | null,
    expectedHostId: string,
  ): Promise<HostRecord> {
    const { proof, claims } = parseHostProof(authorization, expectedHostId);
    const row = await verifyHostProof(proof, claims, await readProofRow(claims.sub));
    if (!proofHints.has(row.id)) {
      if (proofHints.size >= MAX_PROOF_HINTS) proofHints.delete(proofHints.keys().next().value!);
      proofHints.set(row.id, hostRecordFromRow(row));
    }
    const now = new Date();
    const staleBefore = new Date(now.getTime() - LAST_SEEN_GRANULARITY_MS);
    if (row.lastSeenAt.getTime() < staleBefore.getTime()) {
      // Without the row lock, the condition is what keeps this to one write a
      // minute under concurrent polls, and off a row unlinked or relinked
      // since it was read.
      await db
        .update(hosts)
        .set({ lastSeenAt: now })
        .where(
          and(
            eq(hosts.id, row.id),
            lt(hosts.lastSeenAt, staleBefore),
            eq(hosts.keyGeneration, row.keyGeneration),
            isNotNull(hosts.publicKeyJwk),
          ),
        );
    }
    return hostRecordFromRow(row);
  }

  return {
    async startLink(owner, request) {
      const expiresAt = new Date(Date.now() + LINK_CHALLENGE_TTL_MS);
      // Opportunistic expiry cleanup runs before the transaction so a backlog
      // sweep never extends the advisory-lock hold below.
      await db
        .delete(linkChallenges)
        .where(
          or(
            and(lt(linkChallenges.expiresAt, new Date()), isNull(linkChallenges.deviceCodeHash)),
            lt(linkChallenges.expiresAt, expiredCleanupCutoff()),
          ),
        );
      return db.transaction(async (tx) => {
        let hostId: string | undefined;
        if (request.environmentId) {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${hostEnvironmentLockKey(request.environmentId)}, 0))`,
          );
          const [existing] = await tx
            .select()
            .from(hosts)
            .where(
              and(
                eq(hosts.ownerOrgId, owner.orgId),
                eq(hosts.environmentId, request.environmentId),
              ),
            )
            .limit(1);
          if (existing) {
            if (existing.ownerUserId !== owner.userId) {
              throw new HostAuthDomainError(
                409,
                "environment_already_linked",
                "This environment belongs to another user",
              );
            }
            hostId = existing.id;
          } else {
            if (
              request.name === undefined ||
              request.platform === undefined ||
              request.kind === undefined
            ) {
              throw new HostAuthDomainError(
                400,
                "validation_failed",
                "name, platform, and kind are required when creating a host row",
              );
            }
            const [inserted] = await tx
              .insert(hosts)
              .values({
                ownerUserId: owner.userId,
                ownerOrgId: owner.orgId,
                environmentId: request.environmentId,
                name: request.name,
                platform: request.platform,
                kind: request.kind,
                endpoints: [],
                discoverable: await initialDiscoverability(owner.orgId),
                publicKeyJwk: null,
                keyGeneration: 0,
              })
              .returning({ id: hosts.id });
            if (!inserted) throw new Error("Host insert returned no row");
            hostId = inserted.id;
          }
        }

        const [challenge] = await tx
          .insert(linkChallenges)
          .values({
            nonce: nonce(),
            ownerUserId: owner.userId,
            ownerOrgId: owner.orgId,
            hostId: hostId ?? null,
            environmentId: request.environmentId ?? null,
            expiresAt,
          })
          .returning();
        if (!challenge) throw new Error("Challenge insert returned no row");
        return {
          challengeId: challenge.id,
          nonce: challenge.nonce,
          ...(hostId ? { hostId } : {}),
          expiresAt: challenge.expiresAt.toISOString(),
        };
      });
    },

    async completeLink(request) {
      const outcome = await db.transaction(async (tx) => {
        const now = new Date();
        const [challenge] = await tx
          .update(linkChallenges)
          .set({ consumedAt: now })
          .where(
            and(
              eq(linkChallenges.id, request.challengeId),
              isNull(linkChallenges.consumedAt),
              gt(linkChallenges.expiresAt, now),
            ),
          )
          .returning();
        if (!challenge) {
          const [existing] = await tx
            .select()
            .from(linkChallenges)
            .where(eq(linkChallenges.id, request.challengeId))
            .limit(1);
          return failed(
            existing?.consumedAt
              ? new HostAuthDomainError(409, "challenge_consumed", "Challenge was already used")
              : new HostAuthDomainError(400, "challenge_expired", "Challenge expired"),
          );
        }

        let claims: typeof HostLinkClaims.Type;
        try {
          claims = Schema.decodeUnknownSync(HostLinkClaims)(decodeJwt(request.proof));
          await verifyJwtWithEmbeddedJwk(request.proof, {
            typ: HOST_LINK_JWT_TYP,
            audience: apiIssuer,
            issuer: `synara-host:${claims.sub}`,
            algorithms: ["EdDSA"],
            maxAgeSeconds: HOST_LINK_MAX_AGE_SECONDS,
            publicKeyJwk: claims.publicKeyJwk,
          });
        } catch {
          return failed(new HostAuthDomainError(401, "bad_proof", "Host link proof is invalid"));
        }
        if (claims.challengeId !== request.challengeId || claims.nonce !== challenge.nonce) {
          return failed(
            new HostAuthDomainError(401, "bad_proof", "Host link proof does not match challenge"),
          );
        }
        if (
          !challenge.ownerUserId ||
          !challenge.ownerOrgId ||
          (!challenge.approvedAt && challenge.deviceCodeHash !== null)
        ) {
          return failed(
            new HostAuthDomainError(428, "approval_pending", "Device link is not approved"),
          );
        }
        const environmentId = challenge.environmentId ?? claims.sub;
        if (challenge.environmentId && challenge.environmentId !== claims.sub) {
          return failed(
            new HostAuthDomainError(401, "bad_proof", "Host environment does not match challenge"),
          );
        }

        await tx.execute(
          // Globally exclusive per machine identity: otherwise two cross-org completes could each see
          // the other's placeholder as unlinked and leave two live keys.
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${hostEnvironmentLockKey(environmentId)}, 0))`,
        );
        let target = challenge.hostId
          ? (await tx.select().from(hosts).where(eq(hosts.id, challenge.hostId)).limit(1))[0]
          : undefined;
        if (challenge.hostId && !target)
          return failed(new HostAuthDomainError(409, "challenge_expired", "Start a new host link"));
        target ??= (
          await tx
            .select()
            .from(hosts)
            .where(
              and(
                eq(hosts.ownerOrgId, challenge.ownerOrgId),
                eq(hosts.environmentId, environmentId),
              ),
            )
            .limit(1)
        )[0];
        if (target && target.ownerUserId !== challenge.ownerUserId) {
          return failed(
            new HostAuthDomainError(
              409,
              "environment_already_linked",
              "This environment belongs to another user",
            ),
          );
        }
        if (!target) {
          const [inserted] = await tx
            .insert(hosts)
            .values({
              ownerUserId: challenge.ownerUserId,
              ownerOrgId: challenge.ownerOrgId,
              environmentId,
              name: claims.name,
              platform: claims.platform,
              kind: "local",
              endpoints: [],
              discoverable: await initialDiscoverability(challenge.ownerOrgId),
              keyGeneration: 0,
            })
            .returning();
          target = inserted;
        }
        if (!target) throw new Error("Host resolution returned no row");

        // Scoped to the same user: environment id is self-asserted, so a cross-user sweep would let anyone force-unlink another user's host.
        await unlinkHostRows(tx, {
          environmentId,
          ownerUserId: challenge.ownerUserId,
          excludeHostId: target.id,
        });

        const [linked] = await tx
          .update(hosts)
          .set({
            publicKeyJwk: claims.publicKeyJwk,
            keyGeneration: sql`GREATEST(${hosts.keyGeneration}, 0) + 1`,
            name: claims.name,
            platform: claims.platform,
            appVersion: claims.appVersion ?? null,
            lastSeenAt: now,
          })
          .where(eq(hosts.id, target.id))
          .returning();
        if (!linked) throw new Error("Host link update returned no row");
        return {
          ok: true as const,
          response: {
            host: Schema.decodeUnknownSync(LinkedAccountHost)(toAccountHost(linked)),
          },
        };
      });
      if (!outcome.ok) throw outcome.error;
      return outcome.response;
    },

    async startDeviceLink(verificationUri) {
      await db
        .delete(linkChallenges)
        .where(
          or(
            and(lt(linkChallenges.expiresAt, new Date()), isNull(linkChallenges.deviceCodeHash)),
            lt(linkChallenges.expiresAt, expiredCleanupCutoff()),
          ),
        );
      const expiresAt = new Date(Date.now() + LINK_CHALLENGE_TTL_MS);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const credential = randomBytes(32).toString("base64url");
        try {
          const [challenge] = await db
            .insert(linkChallenges)
            .values({
              nonce: nonce(),
              deviceCodeHash: deviceCodeHash(credential),
              userCode: userCode(),
              expiresAt,
            })
            .returning();
          if (!challenge?.userCode) throw new Error("Device challenge insert returned no code");
          return {
            deviceCode: credential,
            userCode: challenge.userCode,
            verificationUri,
            expiresAt: challenge.expiresAt.toISOString(),
            interval: 5 as const,
          };
        } catch (error) {
          if (!isUniqueViolation(error) || attempt === 4) throw error;
        }
      }
      throw new Error("Could not reserve a device code");
    },

    async approveDeviceLink(owner, code) {
      const now = new Date();
      const [approved] = await db
        .update(linkChallenges)
        .set({ ownerUserId: owner.userId, ownerOrgId: owner.orgId, approvedAt: now })
        .where(
          and(
            eq(linkChallenges.userCode, code),
            gt(linkChallenges.expiresAt, now),
            isNull(linkChallenges.approvedAt),
            isNull(linkChallenges.consumedAt),
          ),
        )
        .returning();
      if (!approved)
        throw new HostAuthDomainError(400, "challenge_expired", "Code is invalid or expired");
    },

    async exchangeDeviceCode(deviceCode) {
      const hash = deviceCodeHash(deviceCode);
      const now = new Date();
      const [challenge] = await db
        .update(linkChallenges)
        .set({ deviceCodeHash: null })
        .where(
          and(
            eq(linkChallenges.deviceCodeHash, hash),
            gt(linkChallenges.expiresAt, now),
            isNotNull(linkChallenges.approvedAt),
            isNull(linkChallenges.consumedAt),
          ),
        )
        .returning();
      if (challenge) return { challengeId: challenge.id, nonce: challenge.nonce };
      const [pending] = await db
        .select()
        .from(linkChallenges)
        .where(eq(linkChallenges.deviceCodeHash, hash))
        .limit(1);
      if (pending && pending.expiresAt > now && !pending.approvedAt) {
        throw new HostAuthDomainError(428, "approval_pending", "Device link approval is pending");
      }
      throw new HostAuthDomainError(
        pending ? 400 : 409,
        pending ? "challenge_expired" : "challenge_consumed",
        pending ? "Device code expired" : "Device code was already exchanged",
      );
    },

    readAuthenticatedHost,
    withAuthenticatedHost(authorization, expectedHostId, action) {
      return withAuthenticatedHost(authorization, expectedHostId, async (_tx, host) =>
        action(host),
      );
    },

    replaceEndpoints(authorization, hostId, endpoints, appVersion) {
      return withAuthenticatedHost(authorization, hostId, async (tx) => {
        const [row] = await tx
          .update(hosts)
          .set({
            endpoints: [...endpoints],
            lastSeenAt: new Date(),
            ...(appVersion === undefined ? {} : { appVersion }),
          })
          .where(eq(hosts.id, hostId))
          .returning();
        if (!row) throw new HostAuthDomainError(404, "host_not_found", "Host not found");
        return toAccountHost(row);
      });
    },

    async unlink(hostId) {
      const row = await db.transaction(async (tx) => {
        const [unlinked] = await unlinkHostRows(tx, { hostId });
        if (unlinked) return unlinked;
        const [existing] = await tx.select().from(hosts).where(eq(hosts.id, hostId)).limit(1);
        return existing;
      });
      if (!row) throw new HostAuthDomainError(404, "host_not_found", "Host not found");
      return toAccountHost(row);
    },

    unlinkWithProof(authorization, hostId) {
      return withAuthenticatedHost(authorization, hostId, async (tx) => {
        const [updated] = await unlinkHostRows(tx, { hostId });
        if (!updated) throw new HostAuthDomainError(404, "host_not_found", "Host not found");
        return toAccountHost(updated);
      });
    },

    async retireStaleHosts() {
      const now = Date.now();
      const supersededBefore = new Date(now - SUPERSEDED_HOST_IDLE_MS);
      const abandonedBefore = new Date(now - ABANDONED_HOST_IDLE_MS);
      const newer = alias(hosts, "newer");
      const abandonedRule = and(
        lt(hosts.lastSeenAt, abandonedBefore),
        exists(
          db
            .select({ id: remoteTunnels.id })
            .from(remoteTunnels)
            .where(and(eq(remoteTunnels.hostId, hosts.id), eq(remoteTunnels.desired, true))),
        ),
      );
      const supersededRule = and(
        lt(hosts.lastSeenAt, supersededBefore),
        exists(
          db
            .select({ id: newer.id })
            .from(newer)
            .where(
              and(
                eq(newer.ownerUserId, hosts.ownerUserId),
                ne(newer.id, hosts.id),
                eq(newer.platform, hosts.platform),
                isNotNull(newer.publicKeyJwk),
                gt(newer.createdAt, hosts.createdAt),
                gt(newer.lastSeenAt, supersededBefore),
                sql`NOT ${isLegacyRemoteHost(newer.appVersion)}`,
                sql`coalesce(${newer.appVersion}, '') <> ''`,
                sql`${normalizedHostName(newer.name)} = ${normalizedHostName(hosts.name)}`,
              ),
            ),
        ),
      );
      return db.transaction(async (tx) => {
        // SKIP LOCKED leaves a host that is heartbeating or relinking now to the next pass; the lock re-checks the idle cutoff.
        const stale = await tx
          .select({ id: hosts.id, abandoned: sql<boolean>`coalesce(${abandonedRule}, false)` })
          .from(hosts)
          .where(
            and(
              isNotNull(hosts.publicKeyJwk),
              isLegacyRemoteHost(hosts.appVersion),
              lt(hosts.lastSeenAt, FIRST_STABLE_REMOTE_DAY),
              or(abandonedRule, supersededRule),
            ),
          )
          .orderBy(hosts.lastSeenAt)
          .limit(STALE_HOST_SWEEP_BATCH)
          .for("update", { skipLocked: true });
        if (stale.length === 0) return { superseded: 0, abandoned: 0 };
        const unlinked = new Set(
          (await unlinkHostRows(tx, { hostIds: stale.map((host) => host.id) })).map(
            (host) => host.id,
          ),
        );
        const retired = stale.filter((host) => unlinked.has(host.id));
        const abandoned = retired.filter((host) => host.abandoned).length;
        return { superseded: retired.length - abandoned, abandoned };
      });
    },
  };
}
