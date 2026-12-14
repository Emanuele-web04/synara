// FILE: identity/sessionFence.test.ts
// Purpose: An account-session revocation fences requests until the identity
// provider has carried it out and the token it was asked to revoke has had
// time to expire — a stateless access token already in hand outlives the
// revocation itself. Past that window the provider refuses the credential, and
// keeping the tombstone longer would refuse a `(device, session id)` pair the
// provider may legitimately reissue: a device locked out of registering for
// good, which is a sign-out nothing recovers from. Needs TEST_DATABASE_URL;
// skips without it like the other DB suites.

import { exportJWK, generateKeyPair } from "jose";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAccountDeletionService } from "../accountDeletion";
import { createDb } from "../db";
import { runMigrations } from "../db/migrate";
import { deviceAccountSessions, devices } from "../db/schema";
import { createDeviceRegistry } from "./deviceRegistry";
import { ACCESS_TOKEN_MAX_AGE_SECONDS, SESSION_FENCE_WINDOW_SQL } from "./sessionRevocationWindow";
import type { DevicePublicKeyJwk } from "@synara/contracts";
import { signDeviceRegistration } from "@synara/shared/deviceKey";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_DATABASE_URL)("account session fence", () => {
  const databaseUrl = TEST_DATABASE_URL as string;
  const apiIssuer = "https://api.example.test/api/v1";
  const userId = `user_fence_${crypto.randomUUID()}`;
  let resources: ReturnType<typeof createDb>;
  let deviceId: string;

  async function keyPair() {
    const keys = await generateKeyPair("EdDSA", { extractable: true });
    const jwk = await exportJWK(keys.publicKey);
    return {
      key: keys.privateKey,
      publicJwk: { kty: "OKP", crv: "Ed25519", x: jwk.x as string } as DevicePublicKeyJwk,
    };
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    resources = createDb(databaseUrl);
  });

  afterAll(async () => {
    if (!resources) return;
    const { db, pool } = resources;
    if (deviceId)
      await db
        .delete(deviceAccountSessions)
        .where(eq(deviceAccountSessions.deviceId, deviceId as never));
    await db.delete(devices).where(eq(devices.userId, userId));
    await pool.end();
  });

  it("fences a delivered revocation for one token lifetime, then releases it", async () => {
    const { db } = resources;
    const registry = createDeviceRegistry(db, apiIssuer);
    const fence = createAccountDeletionService({
      db,
      verifier: {
        verifyAccessToken: async () => {
          throw new Error("not used");
        },
      } as unknown as Parameters<typeof createAccountDeletionService>[0]["verifier"],
    });
    const { key, publicJwk } = await keyPair();

    const sessionId = "session_before_revoke";
    const register = async () =>
      registry.register(
        userId,
        await signDeviceRegistration({
          key,
          publicJwk,
          userId,
          displayName: "Fence test",
          platform: "linux",
          audience: apiIssuer,
        }),
        sessionId,
      );

    const registered = await register();
    deviceId = registered.id;
    const bindingFilter = and(
      eq(deviceAccountSessions.deviceId, registered.id),
      eq(deviceAccountSessions.sessionId, sessionId),
    );
    expect(await fence.isSessionFenced(userId, sessionId)).toBe(false);

    // The fence protects the credential even through a long provider outage.
    const pending = await registry.revokeSessions(userId, registered.id, async () => {
      throw new Error("identity provider unreachable");
    });
    expect(pending).toEqual({ confirmed: 0, pending: 1 });
    await db
      .update(deviceAccountSessions)
      .set({ revokedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
      .where(bindingFilter);
    expect(await fence.isSessionFenced(userId, sessionId)).toBe(true);

    // An access token issued during the outage can still be valid. Measure
    // the fence from delivery, even though the revocation request is old.
    const delivered = await registry.revokeSessions(userId, registered.id, async () => {});
    expect(delivered).toEqual({ confirmed: 1, pending: 0 });
    expect(await fence.isSessionFenced(userId, sessionId)).toBe(true);
    await expect(register()).rejects.toThrow(/Account session was revoked/u);

    // A token issued at delivery verifies for up to the maximum access-token
    // age, so the fence still holds at that age, inside the clock allowance.
    await db
      .update(deviceAccountSessions)
      .set({
        deliveredAt: sql`now() - make_interval(secs => ${ACCESS_TOKEN_MAX_AGE_SECONDS})`,
      })
      .where(bindingFilter);
    expect(await fence.isSessionFenced(userId, sessionId)).toBe(true);
    await expect(register()).rejects.toThrow(/Account session was revoked/u);

    await db
      .update(deviceAccountSessions)
      .set({ deliveredAt: sql`now() - ${SESSION_FENCE_WINDOW_SQL} - interval '1 second'` })
      .where(bindingFilter);
    expect(await fence.isSessionFenced(userId, sessionId)).toBe(false);

    // A provider may now legitimately reuse the ID. The new binding must
    // support another revocation instead of keeping the delivered tombstone.
    expect((await register()).id).toBe(registered.id);
    const [rebound] = await db.select().from(deviceAccountSessions).where(bindingFilter);
    expect(rebound).toMatchObject({ revokedAt: null, deliveredAt: null });
    const deliveredAgain: string[] = [];
    expect(
      await registry.revokeSessions(userId, registered.id, async (id) => {
        deliveredAgain.push(id);
      }),
    ).toEqual({ confirmed: 1, pending: 0 });
    expect(deliveredAgain).toEqual([sessionId]);
    expect(await fence.isSessionFenced(userId, sessionId)).toBe(true);
  });
});
