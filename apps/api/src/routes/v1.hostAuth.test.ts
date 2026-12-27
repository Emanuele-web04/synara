import { createLiveActivityService } from "../liveActivities/service";
import { randomBytes, randomUUID } from "node:crypto";
import {
  GRANT_JWT_TYP,
  GRANT_MAX_AGE_SECONDS,
  GrantClaims,
  type HostPublicKeyJwk,
} from "@synara/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { Schema } from "effect";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT, type GenerateKeyPairResult } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkosApiConfig } from "../config";
import { createDb } from "../db";
import { runMigrations } from "../db/migrate";
import { devices, hosts, linkChallenges, revocationEvents } from "../db/schema";
import { createDeviceRegistry } from "../identity/deviceRegistry";
import { createHostGrantIssuer } from "../identity/grantIssuer";
import { createHostKeyRegistry } from "../identity/hostKeyRegistry";
import { createHostSecretStore } from "../identity/hostSecretStore";
import { clearOrgCache } from "../identity/orgProvisioning";
import { createApiSigningService, type ApiSigningService } from "../identity/signing";
import { clearUserCache } from "../identity/userCache";
import { createWorkosIdentityProvider } from "../identity/workos";
import { startFakeWorkos, type FakeWorkos } from "../testing/fakeWorkos";
import { createBillingService } from "../billing/service";
import type { BillingProvider, BillingSnapshot } from "../billing/polar";
import { createPerfRecorder } from "../perf";
import { createAccessMetrics } from "../remote/accessMetrics";
import { CloudflareError } from "../remote/cloudflare";
import { createV1Routes, LINK_APPROVE_RATE_LIMIT_PER_MINUTE } from "./v1";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

type Session = { token: string; userId: string; orgId: string };
type HostKeyPair = GenerateKeyPairResult & { publicJwk: HostPublicKeyJwk };

const authHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

describe.skipIf(!TEST_DATABASE_URL)("Slice A host account API", () => {
  const databaseUrl = TEST_DATABASE_URL as string;
  let database: ReturnType<typeof createDb>;
  let pool: ReturnType<typeof createDb>["pool"];
  let workos: FakeWorkos;
  let config: WorkosApiConfig;
  let signing: ApiSigningService;
  const remoteTestUserIds: string[] = [];

  async function signIn(existing?: { userId: string; orgId: string }): Promise<Session> {
    const user = existing ? workos.addUser({ id: existing.userId }) : workos.addUser({});
    const org = existing
      ? workos.addOrganization({ id: existing.orgId })
      : workos.addOrganization({ name: `Workspace ${user.id}` });
    workos.addMembership(org.id, user.id);
    remoteTestUserIds.push(user.id);
    return {
      userId: user.id,
      orgId: org.id,
      token: await workos.signAccessToken({ sub: user.id, sid: randomUUID(), orgId: org.id }),
    };
  }

  async function teammate(owner: Session): Promise<Session> {
    const user = workos.addUser({});
    workos.addMembership(owner.orgId, user.id);
    remoteTestUserIds.push(user.id);
    return {
      userId: user.id,
      orgId: owner.orgId,
      token: await workos.signAccessToken({
        sub: user.id,
        sid: randomUUID(),
        orgId: owner.orgId,
      }),
    };
  }

  function buildApp(
    tunnels?: Parameters<typeof createV1Routes>[0]["tunnels"],
    remoteBetaAccessEnabled = false,
    billingOptions: Pick<
      Parameters<typeof createV1Routes>[0],
      "billing" | "remoteBillingEnforced"
    > = {},
  ) {
    const { db } = database;
    const { verifier, grants } = createWorkosIdentityProvider(config);
    const app = new Hono();
    const metrics = createAccessMetrics();
    app.use("*", metrics.middleware);
    app.route(
      "/api/v1",
      createV1Routes({
        liveActivities: createLiveActivityService({
          pool,
          environment: "sandbox",
          send: async () => "delivered",
          sendNotification: async () => "delivered",
          isMember: async (userId, orgId) =>
            (await grants.listUserOrganizations(userId, { freshMembership: true })).some(
              (org) => org.orgId === orgId,
            ),
        }),
        remoteTestUserIds,
        remoteBetaAccessEnabled,
        ...billingOptions,
        apiIssuer: config.apiPublicUrl,
        ...(tunnels ? { tunnels } : {}),
        verifier,
        grants,
        signing,
        hostKeys: createHostKeyRegistry(
          db,
          config.apiPublicUrl,
          async (orgId) => (await grants.countOrganizationMembers(orgId, 2)) > 1,
        ),
        devices: createDeviceRegistry(db, config.apiPublicUrl),
        hostGrants: createHostGrantIssuer(signing),
        hostSecrets: createHostSecretStore(db),
        accountBaseUrl: config.baseUrl,
        db,
        trustedProxyHops: 1,
      }),
    );
    return { app, db, metrics };
  }

  async function hostKeyPair(): Promise<HostKeyPair> {
    const keys = await generateKeyPair("EdDSA", { extractable: true });
    const jwk = await exportJWK(keys.publicKey);
    return {
      ...keys,
      publicJwk: { kty: "OKP", crv: "Ed25519", x: jwk.x as string },
    };
  }

  async function linkProof(
    key: HostKeyPair,
    challenge: { challengeId: string; nonce: string },
    environmentId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      challengeId: challenge.challengeId,
      nonce: challenge.nonce,
      publicKeyJwk: key.publicJwk,
      name: "Linked host",
      platform: "darwin",
      ...overrides,
    })
      .setProtectedHeader({ alg: "EdDSA", typ: "synara-host-link+jwt" })
      .setIssuer(`synara-host:${environmentId}`)
      .setSubject(environmentId)
      .setAudience(config.apiPublicUrl)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .setJti(randomUUID())
      .sign(key.privateKey);
  }

  async function hostProof(
    key: HostKeyPair,
    host: { id: string; environmentId: string; keyGeneration: number },
    overrides: {
      audience?: string;
      issuedAt?: number;
      expiresAt?: number;
      keyGeneration?: number;
    } = {},
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ keyGeneration: overrides.keyGeneration ?? host.keyGeneration })
      .setProtectedHeader({ alg: "EdDSA", typ: "synara-host-proof+jwt" })
      .setIssuer(`synara-host:${host.environmentId}`)
      .setSubject(host.id)
      .setAudience(overrides.audience ?? config.apiPublicUrl)
      .setIssuedAt(overrides.issuedAt ?? now)
      .setExpirationTime(overrides.expiresAt ?? now + 60)
      .setJti(randomUUID())
      .sign(key.privateKey);
  }

  async function linkHost(
    app: Hono,
    owner: Session,
    options: { environmentId?: string; key?: HostKeyPair } = {},
  ) {
    const environmentId = options.environmentId ?? randomUUID();
    const key = options.key ?? (await hostKeyPair());
    const start = await app.request("/api/v1/hosts/link/start", {
      method: "POST",
      headers: authHeaders(owner.token),
      body: JSON.stringify(
        options.environmentId === undefined
          ? {}
          : {
              environmentId,
              name: "Started host",
              platform: "darwin",
              kind: "local",
            },
      ),
    });
    expect(start.status).toBe(201);
    const challenge = (await start.json()) as {
      challengeId: string;
      nonce: string;
      hostId?: string;
    };
    const complete = await app.request("/api/v1/hosts/link/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challengeId: challenge.challengeId,
        proof: await linkProof(key, challenge, environmentId),
      }),
    });
    expect(complete.status).toBe(200);
    const body = (await complete.json()) as {
      host: { id: string; environmentId: string; keyGeneration: number; linked: boolean };
    };
    return { ...body.host, key, challenge };
  }

  async function linkSharedHost(
    app: Hono,
    owner: Session,
    options: { environmentId?: string; key?: HostKeyPair } = {},
  ) {
    const host = await linkHost(app, owner, options);
    const response = await app.request(`/api/v1/hosts/${host.id}`, {
      method: "PATCH",
      headers: authHeaders(owner.token),
      body: JSON.stringify({ discoverable: true }),
    });
    expect(response.status).toBe(200);
    return host;
  }

  async function deviceProof(
    key: GenerateKeyPairResult,
    userId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const publicKeyJwk = await exportJWK(key.publicKey);
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      publicKeyJwk,
      displayName: "Test device",
      platform: "ios",
      ...overrides,
    })
      .setProtectedHeader({
        alg: publicKeyJwk.kty === "EC" ? "ES256" : "EdDSA",
        typ: "synara-device-register+jwt",
      })
      .setIssuer("synara-device")
      .setSubject(userId)
      .setAudience(config.apiPublicUrl)
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .setJti(randomUUID())
      .sign(key.privateKey);
  }

  async function registerDevice(app: Hono, session: Session, suppliedKey?: GenerateKeyPairResult) {
    const key = suppliedKey ?? (await generateKeyPair("ES256", { extractable: true }));
    const response = await app.request("/api/v1/devices", {
      method: "POST",
      headers: authHeaders(session.token),
      body: JSON.stringify({ proof: await deviceProof(key, session.userId) }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { device: { id: string; jkt: string } };
    return { ...body.device, key };
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    workos = await startFakeWorkos();
    config = workos.config({ databaseUrl });
    signing = await createApiSigningService({
      issuer: config.apiPublicUrl,
      seed: config.apiSigningKey,
    });
    database = createDb(databaseUrl);
    pool = database.pool;
  });

  afterAll(async () => {
    await pool?.end();
    await workos?.close();
  });

  beforeEach(() => {
    clearOrgCache();
    clearUserCache();
  });

  it.each([undefined, false, true])(
    "publishes only uncached deployment policy without authentication (enforced: %s)",
    async (enforced) => {
      const { app } = buildApp(
        undefined,
        false,
        enforced === undefined ? {} : { remoteBillingEnforced: enforced },
      );
      const response = await app.request("/api/v1/instance");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ remoteBillingEnforced: enforced === true });
      expect(Object.keys(body).toSorted()).toEqual([
        "authMode",
        "clientId",
        "remoteBillingEnforced",
        "version",
        "workosApiUrl",
      ]);
    },
  );

  it.each(["liveactivity", "notification", "notification preview"])(
    "authenticates $0 registration and host publication at the HTTP boundary",
    async (kind) => {
      const isNotification = kind !== "liveactivity";
      const preview =
        kind === "notification preview"
          ? { key: "B" + "a".repeat(86), proof: "header.payload.signature" }
          : undefined;
      const { app } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner);
      const device = await registerDevice(app, owner);
      remoteTestUserIds.splice(remoteTestUserIds.indexOf(owner.userId), 1);
      const source = {
        hostId: host.id,
        threadId: randomUUID(),
        turnId: randomUUID(),
        displayId: randomUUID(),
      };
      const request = {
        activityId: randomUUID(),
        deviceJkt: device.jkt,
        revision: 1,
        token: randomBytes(32).toString("hex"),
        environment: "sandbox",
        sources: [source],
      };
      const put = (token: string) =>
        app.request(
          isNotification ? "/api/v1/notification-subscriptions" : "/api/v1/live-activities",
          {
            method: "PUT",
            headers: authHeaders(token),
            body: JSON.stringify(
              isNotification
                ? {
                    notificationId: request.activityId,
                    deviceJkt: request.deviceJkt,
                    revision: request.revision,
                    token: request.token,
                    environment: request.environment,
                    source,
                    ...(preview ? { preview } : {}),
                  }
                : request,
            ),
          },
        );
      expect((await put("")).status).toBe(401);
      expect((await put(owner.token)).status).toBe(200);
      const foreign = await signIn();
      expect((await put(foreign.token)).status).toBe(403);
      const proof = await hostProof(host.key, host);
      const url = `/api/v1/hosts/${host.id}/live-activities`;
      expect((await app.request(url, { headers: authHeaders(owner.token) })).status).toBe(401);
      const watches = await app.request(url, { headers: { authorization: `HostProof ${proof}` } });
      expect(watches.status).toBe(200);
      expect(watches.headers.get("cache-control")).toBe("no-store");
      const expectedWatches = {
        turns: [{ threadId: source.threadId, turnId: source.turnId }],
        ...(preview
          ? {
              previews: [
                {
                  notificationId: request.activityId,
                  deviceJkt: device.jkt,
                  threadId: source.threadId,
                  turnId: source.turnId,
                  displayId: source.displayId,
                  preview,
                },
              ],
            }
          : {}),
      };
      expect(await watches.json()).toEqual(expectedWatches);
      const published = await app.request(url, {
        method: "PUT",
        headers: { authorization: `HostProof ${proof}`, "content-type": "application/json" },
        body: JSON.stringify({
          sequence: 1,
          turns: [
            {
              threadId: source.threadId,
              turnId: source.turnId,
              state: "running",
              startedAt: 1790000000,
            },
          ],
        }),
      });
      expect(published.status).toBe(200);
      if (isNotification) {
        const remove = (token: string) =>
          app.request("/api/v1/notification-subscriptions", {
            method: "DELETE",
            headers: authHeaders(token),
            body: JSON.stringify({ deviceJkt: device.jkt }),
          });
        expect((await remove("")).status).toBe(401);
        expect((await remove(foreign.token)).status).toBe(200);
        expect(
          await (
            await app.request(url, { headers: { authorization: `HostProof ${proof}` } })
          ).json(),
        ).toEqual(expectedWatches);
        expect((await remove(owner.token)).status).toBe(200);
        expect(
          await (
            await app.request(url, { headers: { authorization: `HostProof ${proof}` } })
          ).json(),
        ).toEqual({ turns: [] });
      }
      await linkHost(app, owner, { environmentId: host.environmentId });
      expect(
        (await app.request(url, { headers: { authorization: `HostProof ${proof}` } })).status,
      ).toBe(401);
    },
  );

  describe("1. link", () => {
    it("links with both bound and host-reported environment ids", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const boundId = randomUUID();
      const bound = await linkHost(app, owner, { environmentId: boundId });
      const unbound = await linkHost(app, owner);
      expect(bound).toMatchObject({ environmentId: boundId, keyGeneration: 1, linked: true });
      expect(unbound).toMatchObject({ keyGeneration: 1, linked: true });
    });

    it("consumes a challenge atomically so a double complete has one winner", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const environmentId = randomUUID();
      const key = await hostKeyPair();
      const start = await app.request("/api/v1/hosts/link/start", {
        method: "POST",
        headers: authHeaders(owner.token),
        body: JSON.stringify({ environmentId, name: "Race", platform: "linux", kind: "local" }),
      });
      const challenge = (await start.json()) as { challengeId: string; nonce: string };
      const body = JSON.stringify({
        challengeId: challenge.challengeId,
        proof: await linkProof(key, challenge, environmentId),
      });
      const complete = () =>
        app.request("/api/v1/hosts/link/complete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
      const statuses = (await Promise.all([complete(), complete()])).map(
        (response) => response.status,
      );
      expect(statuses.toSorted()).toEqual([200, 409]);
    });

    it("burns bad signatures and nonce mismatches and classifies expired challenges", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      for (const failure of ["bad-signature", "bad-nonce", "expired"] as const) {
        const environmentId = randomUUID();
        const key = await hostKeyPair();
        const start = await app.request("/api/v1/hosts/link/start", {
          method: "POST",
          headers: authHeaders(owner.token),
          body: JSON.stringify({ environmentId, name: "Bad", platform: "darwin", kind: "local" }),
        });
        const challenge = (await start.json()) as { challengeId: string; nonce: string };
        if (failure === "expired") {
          await db
            .update(linkChallenges)
            .set({ expiresAt: new Date(Date.now() - 1) })
            .where(eq(linkChallenges.id, challenge.challengeId));
        }
        const signingKey = failure === "bad-signature" ? await hostKeyPair() : key;
        const proof = await linkProof(signingKey, challenge, environmentId, {
          ...(failure === "bad-nonce" ? { nonce: "wrong" } : {}),
          publicKeyJwk: key.publicJwk,
        });
        const response = await app.request("/api/v1/hosts/link/complete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ challengeId: challenge.challengeId, proof }),
        });
        expect(response.status).toBe(failure === "expired" ? 400 : 401);
      }
    });

    it("refuses same-org takeover without changing the victim generation", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const member = await teammate(owner);
      const environmentId = randomUUID();
      const victim = await linkHost(app, owner, { environmentId });
      const response = await app.request("/api/v1/hosts/link/start", {
        method: "POST",
        headers: authHeaders(member.token),
        body: JSON.stringify({ environmentId, name: "Takeover", platform: "linux", kind: "local" }),
      });
      expect(response.status).toBe(409);
      const [row] = await db.select().from(hosts).where(eq(hosts.id, victim.id));
      expect(row?.keyGeneration).toBe(victim.keyGeneration);
    });

    it("relink bumps generation and invalidates the old HostProof", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const environmentId = randomUUID();
      const first = await linkHost(app, owner, { environmentId });
      const oldProof = await hostProof(first.key, first);
      const nextKey = await hostKeyPair();
      const start = await app.request("/api/v1/hosts/link/start", {
        method: "POST",
        headers: authHeaders(owner.token),
        body: JSON.stringify({ environmentId }),
      });
      expect(start.status).toBe(201);
      const challenge = (await start.json()) as { challengeId: string; nonce: string };
      const complete = await app.request("/api/v1/hosts/link/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          challengeId: challenge.challengeId,
          proof: await linkProof(nextKey, challenge, environmentId),
        }),
      });
      expect(complete.status).toBe(200);
      const second = (await complete.json()) as {
        host: { id: string; environmentId: string; keyGeneration: number };
      };
      expect(second.host.keyGeneration).toBe(first.keyGeneration + 1);
      expect(
        (
          await app.request(`/api/v1/hosts/${first.id}/authorization`, {
            headers: { authorization: `HostProof ${oldProof}` },
          })
        ).status,
      ).toBe(401);
    });

    it("re-linking the same environment under another of the OWNER's orgs sweeps their old row", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const secondOrg = workos.addOrganization({ name: "Second workspace" });
      workos.addMembership(secondOrg.id, owner.userId);
      const ownerInSecondOrg: Session = {
        userId: owner.userId,
        orgId: secondOrg.id,
        token: await workos.signAccessToken({
          sub: owner.userId,
          sid: randomUUID(),
          orgId: secondOrg.id,
        }),
      };
      const environmentId = randomUUID();
      const first = await linkHost(app, owner, { environmentId });
      await linkHost(app, ownerInSecondOrg, { environmentId });
      const [old] = await db.select().from(hosts).where(eq(hosts.id, first.id));
      expect(old).toMatchObject({ publicKeyJwk: null, discoverable: false });
      expect(
        await db
          .select()
          .from(revocationEvents)
          .where(
            and(eq(revocationEvents.hostId, first.id), eq(revocationEvents.kind, "host_unlinked")),
          ),
      ).toHaveLength(1);
    });

    it("linking an environmentId NEVER touches another user's rows (no cross-user unlink DoS)", async () => {
      const { app, db } = buildApp();
      const victim = await signIn();
      const attacker = await signIn();
      const environmentId = randomUUID();
      const victimHost = await linkHost(app, victim, { environmentId });
      await linkHost(app, attacker, { environmentId });
      const [untouched] = await db.select().from(hosts).where(eq(hosts.id, victimHost.id));
      expect(untouched?.publicKeyJwk).not.toBeNull();
      expect(untouched).toMatchObject({ discoverable: true, ownerUserId: victim.userId });
      expect(
        await db.select().from(revocationEvents).where(eq(revocationEvents.hostId, victimHost.id)),
      ).toHaveLength(0);
    });
  });

  describe("2. device code", () => {
    it("mints, waits for approval, delivers once, and completes through the common proof", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const minted = await app.request("/api/v1/hosts/link/device", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.10" },
      });
      const code = (await minted.json()) as {
        deviceCode: string;
        userCode: string;
        verificationUri: string;
        interval: number;
      };
      expect(code.verificationUri).toBe(new URL("/link", config.baseUrl).toString());
      const tokenRequest = () =>
        app.request("/api/v1/hosts/link/device/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceCode: code.deviceCode }),
        });
      expect((await tokenRequest()).status).toBe(428);
      expect(
        (
          await app.request("/api/v1/hosts/link/approve", {
            method: "POST",
            headers: { ...authHeaders(owner.token), "x-forwarded-for": "203.0.113.11" },
            body: JSON.stringify({ userCode: code.userCode }),
          })
        ).status,
      ).toBe(204);
      const delivered = await tokenRequest();
      expect(delivered.status).toBe(200);
      expect((await tokenRequest()).status).toBe(409);
      const challenge = (await delivered.json()) as { challengeId: string; nonce: string };
      const environmentId = randomUUID();
      const key = await hostKeyPair();
      const complete = await app.request("/api/v1/hosts/link/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          challengeId: challenge.challengeId,
          proof: await linkProof(key, challenge, environmentId),
        }),
      });
      expect(complete.status).toBe(200);
      expect(code.interval).toBe(5);
    });

    it("rejects expired codes and rate-limits user-code guessing", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const minted = await app.request("/api/v1/hosts/link/device", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.12" },
      });
      const code = (await minted.json()) as { deviceCode: string; userCode: string };
      await db
        .update(linkChallenges)
        .set({ expiresAt: new Date(Date.now() - 1) })
        .where(eq(linkChallenges.userCode, code.userCode));
      const expired = await app.request("/api/v1/hosts/link/approve", {
        method: "POST",
        headers: { ...authHeaders(owner.token), "x-forwarded-for": "203.0.113.13" },
        body: JSON.stringify({ userCode: code.userCode }),
      });
      expect(expired.status).toBe(400);

      for (let attempt = 0; attempt < LINK_APPROVE_RATE_LIMIT_PER_MINUTE; attempt += 1) {
        await app.request("/api/v1/hosts/link/approve", {
          method: "POST",
          headers: { ...authHeaders(owner.token), "x-forwarded-for": "203.0.113.14" },
          body: JSON.stringify({ userCode: "AAAAAAAA" }),
        });
      }
      expect(
        (
          await app.request("/api/v1/hosts/link/approve", {
            method: "POST",
            headers: { ...authHeaders(owner.token), "x-forwarded-for": "203.0.113.14" },
            body: JSON.stringify({ userCode: "BBBBBBBB" }),
          })
        ).status,
      ).toBe(429);
    });

    it("reserves unique user codes among live challenges", async () => {
      const { app } = buildApp();
      const codes = await Promise.all(
        Array.from({ length: 20 }, async (_, index) => {
          const response = await app.request("/api/v1/hosts/link/device", {
            method: "POST",
            headers: { "x-forwarded-for": `203.0.114.${index + 1}` },
          });
          return ((await response.json()) as { userCode: string }).userCode;
        }),
      );
      expect(new Set(codes).size).toBe(codes.length);
    });
  });

  describe("3. HostProof", () => {
    it("retains old pending revocations until acknowledgement and prioritizes them at the snapshot cap", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner);
      const device = await registerDevice(app, owner);
      const headers = { authorization: `HostProof ${await hostProof(host.key, host)}` };
      const snapshot = async () => {
        const response = await app.request(`/api/v1/hosts/${host.id}/authorization`, { headers });
        expect(response.status).toBe(200);
        return response.json() as Promise<{
          revokedDeviceJkts: string[];
          pendingRevocationDeviceJkts: string[];
        }>;
      };
      await pool.query("UPDATE devices SET revoked_at=now()-interval '30 days' WHERE id=$1", [
        device.id,
      ]);
      await pool.query(
        `INSERT INTO device_revocation_deliveries(device_id,host_id,revoked_at)
        VALUES($1,$2,now()-interval '30 days')`,
        [device.id, host.id],
      );
      expect(await snapshot()).toMatchObject({
        revokedDeviceJkts: [device.jkt],
        pendingRevocationDeviceJkts: [device.jkt],
      });
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/device-revocations/ack`, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ deviceJkts: [device.jkt] }),
          })
        ).status,
      ).toBe(204);
      expect(await snapshot()).toMatchObject({
        revokedDeviceJkts: [],
        pendingRevocationDeviceJkts: [],
      });

      const at = new Date();
      await pool.query(
        `INSERT INTO devices(user_id,public_key_jwk,jkt,display_name,platform,revoked_at)
        SELECT $1,'{}',$2 || n::text,'Test','ios',$3 FROM generate_series(1,102) n`,
        [owner.userId, `${device.jkt}-`, at],
      );
      await pool.query(
        `INSERT INTO device_revocation_deliveries(device_id,host_id,revoked_at)
        SELECT id,$1,$2 FROM devices WHERE user_id=$3 AND jkt=$4`,
        [host.id, at, owner.userId, `${device.jkt}-102`],
      );
      await pool.query(
        `UPDATE device_revocation_deliveries SET confirmed_at=NULL,revoked_at=$1 WHERE device_id=$2 AND host_id=$3`,
        [new Date(at.getTime() + 1), device.id, host.id],
      );
      await pool.query(
        "INSERT INTO revocation_events(host_id,kind,subject,created_at) VALUES($1,'device_revoked',$2,$3)",
        [host.id, `${device.jkt}-102`, at],
      );
      const bounded = await snapshot();
      expect(bounded.revokedDeviceJkts).toHaveLength(100);
      expect(new Set(bounded.revokedDeviceJkts).size).toBe(100);
      expect(bounded.revokedDeviceJkts.slice(0, 2)).toEqual([device.jkt, `${device.jkt}-102`]);
      expect(bounded.pendingRevocationDeviceJkts).toEqual([device.jkt, `${device.jkt}-102`]);
    });

    it("returns revoked device thumbprints only for users who could reach this host", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const member = await teammate(owner);
      const host = await linkSharedHost(app, owner, { environmentId: randomUUID() });
      const ownerDevice = await registerDevice(app, owner);
      await db.update(devices).set({ revokedAt: new Date() }).where(eq(devices.id, ownerDevice.id));
      const memberDevice = await registerDevice(app, member);
      await app.request(`/api/v1/devices/${memberDevice.id}`, {
        method: "DELETE",
        headers: authHeaders(member.token),
      });

      const unrelatedOwner = await signIn();
      await linkSharedHost(app, unrelatedOwner, { environmentId: randomUUID() });
      const unrelatedDevice = await registerDevice(app, unrelatedOwner);
      await app.request(`/api/v1/devices/${unrelatedDevice.id}`, {
        method: "DELETE",
        headers: authHeaders(unrelatedOwner.token),
      });

      const response = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
        headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
      });
      expect(response.status).toBe(200);
      const snapshot = (await response.json()) as { revokedDeviceJkts: string[] };
      expect(snapshot.revokedDeviceJkts).toContain(ownerDevice.jkt);
      expect(snapshot.revokedDeviceJkts).toContain(memberDevice.jkt);
      expect(snapshot.revokedDeviceJkts).not.toContain(unrelatedDevice.jkt);
    });

    it("reads the revocation snapshot while the live membership read is outstanding", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const query = vi.spyOn(pool, "query");
      const statements = () =>
        query.mock.calls.map(([first]) =>
          typeof first === "string" ? first : ((first as { text?: string }).text ?? ""),
        );
      const membership = workos.holdNext("GET", "/user_management/organization_memberships");
      try {
        const pending = app.request(`/api/v1/hosts/${host.id}/authorization`, {
          headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
        });
        await membership.arrived;
        await vi.waitFor(() =>
          expect(statements().some((text) => /\bunion all\b/i.test(text))).toBe(true),
        );
        membership.release();
        const response = await pending;
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ ownerInOrg: true });
      } finally {
        membership.release();
        query.mockRestore();
      }
    });

    it("verifies the read polls in one round trip without waiting on the host row lock", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      await db.update(hosts).set({ lastSeenAt: new Date() }).where(eq(hosts.id, host.id));
      const proof = `HostProof ${await hostProof(host.key, host)}`;

      const perf = createPerfRecorder();
      const counted = createDb(databaseUrl);
      perf.instrumentPool(counted.pool);
      try {
        const registry = createHostKeyRegistry(counted.db, config.apiPublicUrl);
        await perf.job("read", () => registry.readAuthenticatedHost(proof, host.id));
        const repeat = await perf.job("repeat", () =>
          registry.readAuthenticatedHost(proof, host.id),
        );
        expect(repeat.ownerUserId).toBe(owner.userId);
        await perf.job("locked", () =>
          registry.withAuthenticatedHost(proof, host.id, async (verified) => verified),
        );
        const rows = Object.fromEntries(
          perf.snapshot().rows.map((row) => [row.key, row.dbRoundTripsPerCall]),
        );
        expect(rows).toEqual({ "job:read": 1, "job:repeat": 1, "job:locked": 3 });
        const bytes = Object.fromEntries(
          perf.snapshot().rows.map((row) => [row.key, row.dbResponseBytes]),
        );
        expect(bytes["job:repeat"]).toBeGreaterThan(0);
        expect(bytes["job:repeat"]).toBeLessThan(bytes["job:read"]! / 2);
      } finally {
        await counted.pool.end();
      }

      const holder = await pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM hosts WHERE id=$1 FOR UPDATE", [host.id]);
        for (const path of ["authorization", "live-activities"]) {
          const response = await app.request(`/api/v1/hosts/${host.id}/${path}`, {
            headers: { authorization: proof },
          });
          expect(response.status).toBe(200);
        }
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    it("cannot use a previously verified host when the database is unavailable", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const proof = `HostProof ${await hostProof(host.key, host)}`;
      const isolated = createDb(databaseUrl);
      const registry = createHostKeyRegistry(isolated.db, config.apiPublicUrl);
      const read = () => registry.readAuthenticatedHost(proof, host.id);
      try {
        expect((await read()).id).toBe(host.id);
      } finally {
        await isolated.pool.end();
      }
      await expect(read()).rejects.toThrow();
    });

    it("observes visibility and key changes on the very next read even without a generation bump", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const proof = `HostProof ${await hostProof(host.key, host)}`;
      const registry = createHostKeyRegistry(db, config.apiPublicUrl);
      const read = () => registry.readAuthenticatedHost(proof, host.id);
      expect((await read()).discoverable).toBe(true);
      await db.update(hosts).set({ discoverable: false }).where(eq(hosts.id, host.id));
      expect((await read()).discoverable).toBe(false);
      const replacement = await hostKeyPair();
      await db
        .update(hosts)
        .set({ publicKeyJwk: replacement.publicJwk })
        .where(eq(hosts.id, host.id));
      await expect(read()).rejects.toMatchObject({ status: 401 });
    });

    it("accepts valid proof and rejects stale expiry, audience, generation, and unlink", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const valid = await hostProof(host.key, host);
      const staleSeenAt = new Date(Date.now() - 61_000);
      await db.update(hosts).set({ lastSeenAt: staleSeenAt }).where(eq(hosts.id, host.id));
      expect(
        await Promise.all(
          [0, 1].map(
            async () =>
              (
                await app.request(`/api/v1/hosts/${host.id}/authorization`, {
                  headers: { authorization: `HostProof ${valid}` },
                })
              ).status,
          ),
        ),
      ).toEqual([200, 200]);
      const [seen] = await db
        .select({ at: hosts.lastSeenAt })
        .from(hosts)
        .where(eq(hosts.id, host.id));
      expect(seen!.at.getTime()).toBeGreaterThan(staleSeenAt.getTime());
      await app.request(`/api/v1/hosts/${host.id}/authorization`, {
        headers: { authorization: `HostProof ${valid}` },
      });
      const [seenAgain] = await db
        .select({ at: hosts.lastSeenAt })
        .from(hosts)
        .where(eq(hosts.id, host.id));
      expect(seenAgain!.at).toEqual(seen!.at);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/endpoints`, {
            method: "PUT",
            headers: { authorization: `HostProof ${valid}`, "content-type": "application/json" },
            body: JSON.stringify({
              endpoints: [{ url: "http://192.168.1.10:48090", transport: "lan" }],
              appVersion: "1.6.4",
            }),
          })
        ).status,
      ).toBe(200);
      const [updatedHost] = await db.select().from(hosts).where(eq(hosts.id, host.id));
      expect(updatedHost?.appVersion).toBe("1.6.4");
      const authorization = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
        headers: { authorization: `HostProof ${valid}` },
      });
      expect(await authorization.json()).toMatchObject({
        discoverable: true,
        ownerUserId: owner.userId,
        orgId: owner.orgId,
        ownerInOrg: true,
      });
      expect((await app.request(`/api/v1/hosts/${host.id}/authorization`)).status).toBe(401);
      const malformedSubject = await new SignJWT({ keyGeneration: host.keyGeneration })
        .setProtectedHeader({ alg: "EdDSA", typ: "synara-host-proof+jwt" })
        .setIssuer(`synara-host:${host.environmentId}`)
        .setSubject("not-a-uuid")
        .setAudience(config.apiPublicUrl)
        .setIssuedAt()
        .setExpirationTime("60s")
        .setJti(randomUUID())
        .sign(host.key.privateKey);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/authorization`, {
            headers: { authorization: `HostProof ${malformedSubject}` },
          })
        ).status,
      ).toBe(401);
      const now = Math.floor(Date.now() / 1000);
      for (const proof of [
        await hostProof(host.key, host, { issuedAt: now - 122, expiresAt: now - 62 }),
        await hostProof(host.key, host, { audience: "https://wrong.example" }),
        await hostProof(host.key, host, { keyGeneration: host.keyGeneration - 1 }),
      ]) {
        expect(
          (
            await app.request(`/api/v1/hosts/${host.id}/authorization`, {
              headers: { authorization: `HostProof ${proof}` },
            })
          ).status,
        ).toBe(401);
      }
      await db.update(hosts).set({ publicKeyJwk: null }).where(eq(hosts.id, host.id));
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/authorization`, {
            headers: { authorization: `HostProof ${valid}` },
          })
        ).status,
      ).toBe(401);
    });
  });

  describe("4. devices", () => {
    it("registers, lists, and removes devices with an org-less user session", async () => {
      const { app } = buildApp();
      const user = workos.addUser({});
      const token = await workos.signAccessToken({ sub: user.id, sid: randomUUID() });
      const key = await generateKeyPair("ES256", { extractable: true });
      const registered = await app.request("/api/v1/devices", {
        method: "POST",
        headers: authHeaders(token),
        body: JSON.stringify({ proof: await deviceProof(key, user.id) }),
      });
      expect(registered.status).toBe(201);
      const device = (await registered.json()) as { device: { id: string } };
      expect(
        (
          (await (
            await app.request("/api/v1/devices", { headers: authHeaders(token) })
          ).json()) as { devices: Array<{ id: string }> }
        ).devices,
      ).toEqual(expect.arrayContaining([expect.objectContaining({ id: device.device.id })]));
      expect(
        (
          await app.request(`/api/v1/devices/${device.device.id}`, {
            method: "DELETE",
            headers: authHeaders(token),
          })
        ).status,
      ).toBe(204);
    });

    it("requires PoP, scopes identical jkt per user, and refuses re-register after revoke", async () => {
      const { app } = buildApp();
      const a = await signIn();
      const b = await signIn();
      const key = await generateKeyPair("ES256", { extractable: true });
      const publicKeyJwk = await exportJWK(key.publicKey);
      const impostor = await generateKeyPair("ES256", { extractable: true });
      const bad = await app.request("/api/v1/devices", {
        method: "POST",
        headers: authHeaders(a.token),
        body: JSON.stringify({
          proof: await deviceProof(impostor, a.userId, { publicKeyJwk }),
        }),
      });
      expect(bad.status).toBe(401);
      const first = await registerDevice(app, a, key);
      expect(
        (
          (await (
            await app.request("/api/v1/devices", { headers: authHeaders(a.token) })
          ).json()) as { devices: Array<{ id: string; publicKeyJwk: unknown }> }
        ).devices,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: first.id, publicKeyJwk: expect.any(Object) }),
        ]),
      );
      expect(
        (
          await app.request(`/api/v1/devices/${first.id}`, {
            method: "DELETE",
            headers: authHeaders(b.token),
          })
        ).status,
      ).toBe(404);
      const second = await registerDevice(app, b, key);
      expect(second.id).not.toBe(first.id);
      expect(second.jkt).toBe(first.jkt);
      expect(
        (
          await app.request(`/api/v1/devices/${first.id}`, {
            method: "DELETE",
            headers: authHeaders(a.token),
          })
        ).status,
      ).toBe(204);
      const replacement = await app.request("/api/v1/devices", {
        method: "POST",
        headers: authHeaders(a.token),
        body: JSON.stringify({ proof: await deviceProof(key, a.userId) }),
      });
      expect(replacement.status).toBe(403);
      expect(await replacement.json()).toMatchObject({ error: "device_not_registered" });
    });

    it("binds verified sessions and independently revokes account access with retryable provider delivery", async () => {
      const { app, db } = buildApp();
      const { verifier } = createWorkosIdentityProvider(config);
      const email = `device-sign-out-${randomUUID()}@example.com`;
      await verifier.createOtpChallenge({ email });
      const challenge = workos.currentMagicAuth(email);
      if (!challenge) throw new Error("Test identity provider did not issue a code");
      const { accessToken, refreshToken, user } = await verifier.authenticateWithOtp({
        email,
        code: challenge.code,
      });
      const owner = {
        token: accessToken,
        userId: user.id,
        orgId: workos.addOrganization({ name: "Device sign-out test" }).id,
      };
      const other = await signIn(owner);
      const outsider = await signIn();
      const device = await registerDevice(app, owner);
      const path = `/api/v1/devices/${device.id}/account-sessions`;
      expect(
        (await app.request(path, { method: "DELETE", headers: authHeaders(outsider.token) }))
          .status,
      ).toBe(404);
      workos.failNextSessionRevocation();
      const pending = await app.request(path, {
        method: "DELETE",
        headers: authHeaders(other.token),
      });
      expect(pending.status).toBe(202);
      expect(await pending.json()).toEqual({ confirmed: 0, pending: 1 });
      expect(
        (await app.request("/api/v1/devices", { headers: authHeaders(owner.token) })).status,
      ).toBe(401);
      const refreshed = await app.request("/api/v1/auth/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      expect(refreshed.status).toBe(401);
      expect(await refreshed.json()).toMatchObject({ error: "unauthorized" });
      const retried = await app.request(path, {
        method: "DELETE",
        headers: authHeaders(other.token),
      });
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual({ confirmed: 1, pending: 0 });
      expect(
        (await db.select().from(devices).where(eq(devices.id, device.id)))[0]?.revokedAt,
      ).toBeNull();
    });

    it("revocation over-notifies every host in the user's organizations", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const mate = await teammate(owner);
      const ownHost = await linkSharedHost(app, owner, { environmentId: randomUUID() });
      const mateHost = await linkSharedHost(app, mate, { environmentId: randomUUID() });
      const device = await registerDevice(app, owner);
      await app.request(`/api/v1/devices/${device.id}`, {
        method: "DELETE",
        headers: authHeaders(owner.token),
      });
      const events = await db
        .select()
        .from(revocationEvents)
        .where(
          and(
            inArray(revocationEvents.hostId, [ownHost.id, mateHost.id]),
            eq(revocationEvents.kind, "device_revoked"),
          ),
        );
      expect(new Set(events.map((event) => event.hostId))).toEqual(
        new Set([ownHost.id, mateHost.id]),
      );
    });

    it("reports host revocation as pending until that host proves durable delivery", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const first = await linkHost(app, owner, { environmentId: randomUUID() });
      const second = await linkHost(app, owner, { environmentId: randomUUID() });
      const device = await registerDevice(app, owner);
      expect(
        (
          await app.request(`/api/v1/devices/${device.id}`, {
            method: "DELETE",
            headers: authHeaders(owner.token),
          })
        ).status,
      ).toBe(204);
      const read = async () => {
        const response = await app.request("/api/v1/devices", {
          headers: authHeaders(owner.token),
        });
        const body = (await response.json()) as {
          devices: Array<{
            id: string;
            revocationDeliveries: Array<{ hostId: string; confirmedAt: string | null }>;
          }>;
        };
        return body.devices.find((entry) => entry.id === device.id)!.revocationDeliveries;
      };
      expect(await read()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ hostId: first.id, confirmedAt: null }),
          expect.objectContaining({ hostId: second.id, confirmedAt: null }),
        ]),
      );
      const endpoint = `/api/v1/hosts/${first.id}/device-revocations/ack`;
      const body = JSON.stringify({ deviceJkts: [device.jkt] });
      expect(
        (await app.request(endpoint, { method: "POST", headers: authHeaders(owner.token), body }))
          .status,
      ).toBe(401);
      expect(
        (
          await app.request(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `HostProof ${await hostProof(second.key, second)}`,
            },
            body,
          })
        ).status,
      ).not.toBe(204);
      expect(
        (
          await app.request(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `HostProof ${await hostProof(first.key, first)}`,
            },
            body,
          })
        ).status,
      ).toBe(204);
      const delivered = await read();
      expect(delivered.find((entry) => entry.hostId === first.id)!.confirmedAt).toEqual(
        expect.any(String),
      );
      expect(delivered.find((entry) => entry.hostId === second.id)!.confirmedAt).toBeNull();
    });
  });

  describe("5. grants", () => {
    it("issues owner grants with device binding and denies discoverable members", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const member = await teammate(owner);
      const host = await linkSharedHost(app, owner, { environmentId: randomUUID() });
      for (const session of [owner, member]) {
        const device = await registerDevice(app, session);
        const response = await app.request(`/api/v1/hosts/${host.id}/grant`, {
          method: "POST",
          headers: authHeaders(session.token),
          body: JSON.stringify({ deviceJkt: device.jkt }),
        });
        if (session === member) {
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ error: "not_host_owner" });
          continue;
        }
        expect(response.status).toBe(200);
        const { grant } = (await response.json()) as { grant: string };
        const payload = await signing.verify(grant, {
          typ: GRANT_JWT_TYP,
          audience: "synara-relay",
          maxAgeSeconds: GRANT_MAX_AGE_SECONDS,
        });
        expect(Schema.decodeUnknownSync(GrantClaims)(payload).cnf.jkt).toBe(device.jkt);
      }
    });

    it("refuses hidden/nonmember, unregistered/revoked, and unlinked combinations", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const member = await teammate(owner);
      const outsider = await signIn();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const memberDevice = await registerDevice(app, member);
      const outsiderDevice = await registerDevice(app, outsider);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(owner.token),
            body: JSON.stringify({ deviceJkt: memberDevice.jkt }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(owner.token),
            body: JSON.stringify({ deviceJkt: "not-registered" }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(outsider.token),
            body: JSON.stringify({ deviceJkt: outsiderDevice.jkt }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}`, {
            method: "PATCH",
            headers: authHeaders(owner.token),
            body: JSON.stringify({ discoverable: false }),
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(member.token),
            body: JSON.stringify({ deviceJkt: memberDevice.jkt }),
          })
        ).status,
      ).toBe(404);
      await app.request(`/api/v1/devices/${memberDevice.id}`, {
        method: "DELETE",
        headers: authHeaders(member.token),
      });
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(member.token),
            body: JSON.stringify({ deviceJkt: memberDevice.jkt }),
          })
        ).status,
      ).toBe(404);
      const ownerDevice = await registerDevice(app, owner);
      await app.request(`/api/v1/hosts/${host.id}/unlink`, {
        method: "POST",
        headers: authHeaders(owner.token),
      });
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(owner.token),
            body: JSON.stringify({ deviceJkt: ownerDevice.jkt }),
          })
        ).status,
      ).toBe(409);
    });

    it("does not mint across a concurrent device revoke or host unlink", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const device = await registerDevice(app, owner);
      const requestGrant = () =>
        app.request(`/api/v1/hosts/${host.id}/grant`, {
          method: "POST",
          headers: authHeaders(owner.token),
          body: JSON.stringify({ deviceJkt: device.jkt }),
        });

      const revoking = await pool.connect();
      try {
        await revoking.query("BEGIN");
        await revoking.query("UPDATE devices SET revoked_at = now() WHERE id = $1", [device.id]);
        const pending = requestGrant();
        await Promise.resolve();
        await revoking.query("COMMIT");
        expect((await pending).status).toBe(403);
      } finally {
        await revoking.query("ROLLBACK").catch(() => {});
        revoking.release();
      }

      const replacement = await registerDevice(app, owner);
      const unlinking = await pool.connect();
      try {
        await unlinking.query("BEGIN");
        await unlinking.query("UPDATE hosts SET public_key_jwk = NULL WHERE id = $1", [host.id]);
        const pending = app.request(`/api/v1/hosts/${host.id}/grant`, {
          method: "POST",
          headers: authHeaders(owner.token),
          body: JSON.stringify({ deviceJkt: replacement.jkt }),
        });
        await Promise.resolve();
        await unlinking.query("COMMIT");
        expect((await pending).status).toBe(409);
      } finally {
        await unlinking.query("ROLLBACK").catch(() => {});
        unlinking.release();
      }
    });
  });

  describe("6. host management", () => {
    it("returns host_not_found instead of a database error for malformed host ids", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const device = await registerDevice(app, owner);
      const malformedHostUrl = "/api/v1/hosts/not-a-uuid";
      const responses = await Promise.all([
        app.request(malformedHostUrl, {
          method: "PATCH",
          headers: authHeaders(owner.token),
          body: JSON.stringify({ name: "Typo" }),
        }),
        app.request(malformedHostUrl, {
          method: "DELETE",
          headers: authHeaders(owner.token),
        }),
        app.request(`${malformedHostUrl}/unlink`, {
          method: "POST",
          headers: authHeaders(owner.token),
        }),
        app.request(`${malformedHostUrl}/grant`, {
          method: "POST",
          headers: authHeaders(owner.token),
          body: JSON.stringify({ deviceJkt: device.jkt }),
        }),
      ]);

      expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404]);
      for (const response of responses) {
        await expect(response.json()).resolves.toMatchObject({ error: "host_not_found" });
      }
    });

    it("enforces visibility/owner writes and emits durable management events", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      const member = await teammate(owner);
      const outsider = await signIn();
      const host = await linkSharedHost(app, owner, { environmentId: randomUUID() });
      const otherOrg = workos.addOrganization({ name: "Owner's other workspace" });
      workos.addMembership(otherOrg.id, owner.userId);
      const ownerOtherOrgToken = await workos.signAccessToken({
        sub: owner.userId,
        sid: randomUUID(),
        orgId: otherOrg.id,
      });
      clearOrgCache();
      expect(
        (
          (await (
            await app.request("/api/v1/hosts", { headers: authHeaders(owner.token) })
          ).json()) as { hosts: Array<{ mine: boolean }> }
        ).hosts.find((entry) => entry.mine),
      ).toBeTruthy();
      expect(
        (
          (await (
            await app.request("/api/v1/hosts", { headers: authHeaders(member.token) })
          ).json()) as { hosts: unknown[] }
        ).hosts,
      ).not.toHaveLength(0);
      expect(
        (
          (await (
            await app.request("/api/v1/hosts", { headers: authHeaders(outsider.token) })
          ).json()) as { hosts: Array<{ id: string }> }
        ).hosts.find((entry) => entry.id === host.id),
      ).toBeUndefined();
      expect(
        (
          (await (
            await app.request("/api/v1/hosts", { headers: authHeaders(ownerOtherOrgToken) })
          ).json()) as { hosts: Array<{ id: string; mine: boolean }> }
        ).hosts,
      ).toEqual(expect.arrayContaining([expect.objectContaining({ id: host.id, mine: true })]));
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}`, {
            method: "PATCH",
            headers: authHeaders(member.token),
            body: JSON.stringify({ discoverable: false }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/unlink`, {
            method: "POST",
            headers: authHeaders(member.token),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}`, {
            method: "DELETE",
            headers: authHeaders(member.token),
          })
        ).status,
      ).toBe(403);
      await app.request(`/api/v1/hosts/${host.id}`, {
        method: "PATCH",
        headers: authHeaders(owner.token),
        body: JSON.stringify({ discoverable: false }),
      });
      expect(
        (
          (await (
            await app.request("/api/v1/hosts", { headers: authHeaders(member.token) })
          ).json()) as { hosts: Array<{ id: string }> }
        ).hosts.find((entry) => entry.id === host.id),
      ).toBeUndefined();
      const selfProof = await hostProof(host.key, host);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}/unlink`, {
            method: "POST",
            headers: { authorization: `HostProof ${selfProof}` },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}`, {
            method: "DELETE",
            headers: authHeaders(owner.token),
          })
        ).status,
      ).toBe(204);
      const kinds = (
        await db.select().from(revocationEvents).where(eq(revocationEvents.hostId, host.id))
      ).map((event) => event.kind);
      expect(kinds.filter((kind) => kind === "discoverability_off")).toHaveLength(1);
      expect(kinds.filter((kind) => kind === "host_unlinked")).toHaveLength(2);
      expect(await db.select().from(hosts).where(eq(hosts.id, host.id))).toHaveLength(0);
    });
  });

  describe("managed remote token isolation", () => {
    describe("paid remote admission", () => {
      function billingFixture(billingPool = pool) {
        const states = new Map<string, BillingSnapshot>();
        const provider: BillingProvider = {
          environment: "sandbox",
          plans: vi.fn(async () => [
            { interval: "month" as const, amountMinor: 799, currency: "USD" },
          ]),
          state: vi.fn(async (userId) => states.get(userId) ?? null),
          productId: () => "fixture-month",
          preflightCheckout: vi.fn(async () => {}),
          recoverCheckout: vi.fn(async () => null),
          checkout: vi.fn(async () => ({
            checkoutId: randomUUID(),
            productId: "fixture-month",
            status: "open" as const,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            url: "https://sandbox.polar.sh/checkout/fixture",
          })),
          portal: vi.fn(async () => "https://sandbox.polar.sh/portal/fixture"),
          cancelRenewals: vi.fn(async () => {}),
          verify: vi.fn(async () => null),
        };
        const billing = createBillingService({ pool: billingPool, provider });
        const paid = (userId: string) =>
          states.set(userId, {
            customerId: randomUUID(),
            productIds: ["fixture-month"],
            settledCheckoutAttempts: [],
            accessGranted: true,
            subscriptionStatus: "active",
            validUntil: new Date(Date.now() + 86_400_000).toISOString(),
            cancelAtPeriodEnd: false,
            hasSubscription: true,
          });
        return { billing, provider, paid, unpaid: (userId: string) => states.delete(userId) };
      }

      it.each([false, true])(
        "requires an Alto subscription despite the beta flag and tester allowlist (beta: %s)",
        async (beta) => {
          const { billing } = billingFixture();
          const { app } = buildApp(undefined, beta, { billing, remoteBillingEnforced: true });
          const owner = await signIn();
          expect(remoteTestUserIds).toContain(owner.userId);
          const host = await linkHost(app, owner);
          const device = await registerDevice(app, owner);
          const authorization = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
            headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
          });
          expect(authorization.status).toBe(403);
          expect(await authorization.json()).toMatchObject({
            error: "subscription_required",
            message: "Remote access requires an active Synara Alto subscription",
          });
          const grant = await app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(owner.token),
            body: JSON.stringify({ deviceJkt: device.jkt }),
          });
          expect(grant.status).toBe(403);
          expect(await grant.json()).toMatchObject({ error: "subscription_required" });
        },
      );

      it("grants the SSH host remote entitlement only under the remote access policy", async () => {
        const { billing, paid, unpaid: removeAlto } = billingFixture();
        const enforced = buildApp(undefined, true, { billing, remoteBillingEnforced: true }).app;
        const owner = await signIn();
        const entitlement = (app: typeof enforced) =>
          app.request("/api/v1/remote/entitlement", { headers: authHeaders(owner.token) });

        const unpaid = await entitlement(enforced);
        expect(unpaid.status).toBe(403);
        expect(await unpaid.json()).toMatchObject({ error: "subscription_required" });
        paid(owner.userId);
        await billing.status(owner.userId);
        const admitted = await entitlement(enforced);
        expect(admitted.status).toBe(200);
        expect(await admitted.json()).toEqual({ admitted: true, leaseSeconds: 60 });
        removeAlto(owner.userId);
        await billing.status(owner.userId);
        expect((await entitlement(enforced)).status).toBe(403);
        paid(owner.userId);
        await billing.status(owner.userId);
        expect((await entitlement(enforced)).status).toBe(200);

        expect((await entitlement(buildApp(undefined, true).app)).status).toBe(200);
        remoteTestUserIds.splice(remoteTestUserIds.indexOf(owner.userId), 1);
        expect((await entitlement(buildApp(undefined, false).app)).status).toBe(403);
        expect((await enforced.request("/api/v1/remote/entitlement")).status).toBe(401);
      });

      it("admits a freshly granted owner and binds the grant to its registered device", async () => {
        const { billing, paid } = billingFixture();
        const { app } = buildApp(undefined, false, { billing, remoteBillingEnforced: true });
        const owner = await signIn();
        remoteTestUserIds.splice(remoteTestUserIds.indexOf(owner.userId), 1);
        paid(owner.userId);
        const host = await linkHost(app, owner);
        const device = await registerDevice(app, owner);
        const authorization = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
          headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
        });
        expect(authorization.status).toBe(200);
        expect(await authorization.json()).toMatchObject({
          ownerInOrg: true,
          remoteBillingEnforced: true,
        });
        const response = await app.request(`/api/v1/hosts/${host.id}/grant`, {
          method: "POST",
          headers: authHeaders(owner.token),
          body: JSON.stringify({ deviceJkt: device.jkt }),
        });
        expect(response.status).toBe(200);
        const { grant } = (await response.json()) as { grant: string };
        const payload = await signing.verify(grant, {
          typ: GRANT_JWT_TYP,
          audience: "synara-relay",
          maxAgeSeconds: GRANT_MAX_AGE_SECONDS,
        });
        expect(Schema.decodeUnknownSync(GrantClaims)(payload)).toMatchObject({
          hostId: host.id,
          sub: owner.userId,
          cnf: { jkt: device.jkt },
        });
      });

      it.each(
        ["liveactivity", "notification"].flatMap((kind) =>
          ["unpaid", "unavailable"].map((state) => ({ kind, state })),
        ),
      )(
        "pauses $kind registration and host publication when billing is $state, keeping cleanup free",
        async ({ kind, state }) => {
          const { billing, paid } = billingFixture();
          const { app } = buildApp(undefined, true, { billing, remoteBillingEnforced: true });
          const owner = await signIn();
          paid(owner.userId);
          const host = await linkHost(app, owner);
          const device = await registerDevice(app, owner);
          const source = {
            hostId: host.id,
            threadId: randomUUID(),
            turnId: randomUUID(),
            displayId: randomUUID(),
          };
          const id = randomUUID();
          const request = {
            deviceJkt: device.jkt,
            revision: 1,
            token: randomBytes(32).toString("hex"),
            environment: "sandbox",
            ...(kind === "notification"
              ? { notificationId: id, source }
              : { activityId: id, sources: [source] }),
          };
          const path =
            kind === "notification"
              ? "/api/v1/notification-subscriptions"
              : "/api/v1/live-activities";
          const register = (revision: number) =>
            app.request(path, {
              method: "PUT",
              headers: authHeaders(owner.token),
              body: JSON.stringify({ ...request, revision }),
            });
          expect((await register(1)).status).toBe(200);
          const before = (
            await pool.query("SELECT request,expires_at,ended FROM live_activities WHERE id=$1", [
              id,
            ])
          ).rows[0];
          const access = vi.spyOn(billing, "access");
          if (state === "unavailable")
            access.mockRejectedValue(new Error("private provider details"));
          else
            access.mockResolvedValue({
              available: true,
              access: "none",
              checkedAt: new Date().toISOString(),
              validUntil: null,
            });
          const expectedStatus = state === "unavailable" ? 503 : 403;
          const expectedError =
            state === "unavailable" ? "billing_unavailable" : "subscription_required";
          const rejected = await register(2);
          expect(rejected.status).toBe(expectedStatus);
          expect(await rejected.json()).toMatchObject({ error: expectedError });
          const proof = await hostProof(host.key, host);
          const hostUrl = `/api/v1/hosts/${host.id}/live-activities`;
          const hostHeaders = {
            authorization: `HostProof ${proof}`,
            "content-type": "application/json",
          };
          const snapshot = {
            sequence: 1,
            turns: [
              {
                threadId: source.threadId,
                turnId: source.turnId,
                state: "ready",
                startedAt: 1790000000,
              },
            ],
          };
          for (const method of ["GET", "PUT"]) {
            const response = await app.request(hostUrl, {
              method,
              headers: hostHeaders,
              ...(method === "PUT" ? { body: JSON.stringify(snapshot) } : {}),
            });
            expect(response.status).toBe(expectedStatus);
            expect(await response.json()).toMatchObject({ error: expectedError });
          }
          expect(
            (
              await pool.query("SELECT request,expires_at,ended FROM live_activities WHERE id=$1", [
                id,
              ])
            ).rows[0],
          ).toEqual(before);
          expect(
            (
              await pool.query("SELECT count(*) FROM live_activity_hosts WHERE host_id=$1", [
                host.id,
              ])
            ).rows[0].count,
          ).toBe("0");
          access.mockResolvedValue({
            available: true,
            access: "granted",
            checkedAt: new Date().toISOString(),
            validUntil: null,
          });
          expect((await register(2)).status).toBe(200);
          expect((await app.request(hostUrl, { headers: hostHeaders })).status).toBe(200);
          expect(
            (
              await app.request(hostUrl, {
                method: "PUT",
                headers: hostHeaders,
                body: JSON.stringify(snapshot),
              })
            ).status,
          ).toBe(200);
          access.mockRejectedValue(new Error("unavailable again"));
          const callsBeforeCleanup = access.mock.calls.length;
          expect(
            (
              await app.request(`${path}/${id}`, {
                method: "DELETE",
                headers: authHeaders(owner.token),
              })
            ).status,
          ).toBe(200);
          expect(access).toHaveBeenCalledTimes(callsBeforeCleanup);
          expect(
            (
              await pool.query(
                "SELECT ended,request->>'token' AS token FROM live_activities WHERE id=$1",
                [id],
              )
            ).rows[0],
          ).toEqual({ ended: true, token: "" });
        },
      );

      it("checks host membership before commercial push admission", async () => {
        const { billing } = billingFixture();
        const access = vi.spyOn(billing, "access").mockRejectedValue(new Error("must not be used"));
        const { app } = buildApp(undefined, true, { billing, remoteBillingEnforced: true });
        const owner = await signIn();
        const host = await linkHost(app, owner);
        workos.removeMembership(owner.orgId, owner.userId);
        clearOrgCache();
        const response = await app.request(`/api/v1/hosts/${host.id}/live-activities`, {
          headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ error: "not_host_owner" });
        expect(access).not.toHaveBeenCalled();
      });

      it("reports commercial outages as unavailable without returning provider details", async () => {
        const { billing } = billingFixture();
        vi.spyOn(billing, "access").mockRejectedValue(new Error("private billing failure"));
        const { app } = buildApp(undefined, true, { billing, remoteBillingEnforced: true });
        const owner = await signIn();
        const host = await linkHost(app, owner);
        const response = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
          headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
        });
        expect(response.status).toBe(503);
        const body = await response.text();
        expect(JSON.parse(body)).toMatchObject({ error: "billing_unavailable" });
        expect(body).not.toContain("private billing failure");
      });

      it("reports lost ownership before billing and never consults the commercial provider", async () => {
        const { billing } = billingFixture();
        const access = vi
          .spyOn(billing, "access")
          .mockRejectedValue(new Error("billing unavailable"));
        const { app } = buildApp(undefined, true, { billing, remoteBillingEnforced: true });
        const owner = await signIn();
        const host = await linkHost(app, owner);
        workos.removeMembership(owner.orgId, owner.userId);
        const response = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
          headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          ownerInOrg: false,
          remoteBillingEnforced: true,
        });
        expect(access).not.toHaveBeenCalled();
      });

      it("serves repeat host polls with no Polar call or billing transaction, and watch polls with no WorkOS call", async () => {
        const billingDb = createDb(databaseUrl);
        try {
          const { billing, provider, paid } = billingFixture(billingDb.pool);
          const { app } = buildApp(undefined, false, { billing, remoteBillingEnforced: true });
          const owner = await signIn();
          paid(owner.userId);
          const host = await linkHost(app, owner);
          clearOrgCache();
          clearUserCache();
          vi.mocked(provider.state).mockClear();
          const poll = async (suffix: "authorization" | "live-activities") =>
            app.request(`/api/v1/hosts/${host.id}/${suffix}`, {
              headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
            });
          const providerReads = (since: number) =>
            workos.requests
              .slice(since)
              .filter(
                (request) =>
                  request.method === "GET" &&
                  (request.path === "/user_management/organization_memberships" ||
                    request.path.startsWith("/user_management/users/")),
              ).length;

          const cold = workos.requests.length;
          const first = await poll("authorization");
          expect(first.status).toBe(200);
          expect(await first.json()).toMatchObject({ ownerInOrg: true });
          expect(providerReads(cold)).toBe(1);
          expect(provider.state).toHaveBeenCalledTimes(1);

          const checkouts = vi.spyOn(billingDb.pool, "connect");
          const statements = vi.spyOn(billingDb.pool, "query");
          const polls = ["authorization", "live-activities", "authorization", "live-activities"];
          for (const suffix of polls as Array<"authorization" | "live-activities">) {
            const before = workos.requests.length;
            expect((await poll(suffix)).status).toBe(200);
            expect(providerReads(before)).toBe(suffix === "authorization" ? 1 : 0);
          }
          expect(provider.state).toHaveBeenCalledTimes(1);
          expect(statements).toHaveBeenCalledTimes(polls.length);
          for (const [text] of statements.mock.calls)
            expect(String(text)).not.toMatch(
              /\b(insert|update|delete|for update|pg_advisory\w*)\b/i,
            );
          expect(checkouts.mock.calls.filter((args) => typeof args[0] !== "function")).toEqual([]);
        } finally {
          await billingDb.pool.end();
        }
      });

      it("preserves beta admission and skips billing entirely when enforcement is off", async () => {
        const { billing } = billingFixture();
        const access = vi.spyOn(billing, "access").mockRejectedValue(new Error("must not be used"));
        const { app } = buildApp(undefined, true, { billing, remoteBillingEnforced: false });
        const owner = await signIn();
        remoteTestUserIds.splice(remoteTestUserIds.indexOf(owner.userId), 1);
        const host = await linkHost(app, owner);
        const device = await registerDevice(app, owner);
        expect(
          (
            await app.request(`/api/v1/hosts/${host.id}/authorization`, {
              headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await app.request(`/api/v1/hosts/${host.id}/grant`, {
              method: "POST",
              headers: authHeaders(owner.token),
              body: JSON.stringify({ deviceJkt: device.jkt }),
            })
          ).status,
        ).toBe(200);
        expect(access).not.toHaveBeenCalled();
      });

      it("keeps unpaid account setup and billing available while blocking remote pairing and tunnels", async () => {
        const { billing } = billingFixture();
        const reportStatus = vi.fn();
        const provision = vi.fn(async () => ({
          hostname: "paid.example.test",
          tunnelId: randomUUID(),
          connectorToken: "fixture-connector",
          connectorGeneration: "generation",
        }));
        const { app, metrics } = buildApp(
          {
            provision,
            reportStatus,
            disable: async () => {},
            cleanup: async () => {},
            endpoints: async () => new Map(),
          },
          true,
          { billing, remoteBillingEnforced: true },
        );
        const owner = await signIn();
        const host = await linkHost(app, owner);
        const device = await registerDevice(app, owner);
        expect(
          (await app.request("/api/v1/me", { headers: authHeaders(owner.token) })).status,
        ).toBe(200);
        expect(
          (await app.request("/api/v1/hosts", { headers: authHeaders(owner.token) })).status,
        ).toBe(200);
        expect(
          (await app.request("/api/v1/devices", { headers: authHeaders(owner.token) })).status,
        ).toBe(200);
        const status = await app.request("/api/v1/billing/status", {
          headers: authHeaders(owner.token),
        });
        expect(status.status).toBe(200);
        expect(await status.json()).toMatchObject({ access: "none", canCheckout: true });
        const hostRequest = async (suffix: string, body: unknown) =>
          app.request(`/api/v1/hosts/${host.id}/${suffix}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `HostProof ${await hostProof(host.key, host)}`,
            },
            body: JSON.stringify(body),
          });
        const bundle = {
          v: 2,
          environmentId: host.environmentId,
          rootFingerprint: "a".repeat(64),
          accountAuthority: config.apiPublicUrl,
          userId: owner.userId,
          organizationId: owner.orgId,
          channel: "dev",
          rootCertificate: "fixture root",
          hostId: host.id,
          label: "Unpaid host",
          inviteId: randomUUID(),
          secret: "s".repeat(43),
          expiresAt: new Date(Date.now() + 590_000).toISOString(),
        };
        const publish = await hostRequest("pairing-codes", bundle);
        expect(publish.status).toBe(403);
        expect(await publish.json()).toMatchObject({ error: "subscription_required" });
        const tunnel = await hostRequest("tunnel", { originPort: 34567 });
        expect(tunnel.status).toBe(403);
        expect(await tunnel.json()).toMatchObject({ error: "subscription_required" });
        expect(provision).not.toHaveBeenCalled();
        const poll = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
          headers: {
            authorization: `HostProof ${await hostProof(host.key, host)}`,
            "X-Synara-Tunnel-Status": "online",
            "X-Synara-Tunnel-Generation": "generation",
          },
        });
        expect(poll.status).toBe(403);
        expect(reportStatus).not.toHaveBeenCalled();
        const { app: betaApp } = buildApp(undefined, true);
        const invitation = await betaApp.request(`/api/v1/hosts/${host.id}/pairing-codes`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `HostProof ${await hostProof(host.key, host)}`,
          },
          body: JSON.stringify(bundle),
        });
        expect(invitation.status).toBe(200);
        const { code } = (await invitation.json()) as { code: string };
        const proof = await new SignJWT({ code })
          .setProtectedHeader({ alg: "ES256", typ: "synara-pairing-code+jwt" })
          .setIssuer("synara-device")
          .setSubject(owner.userId)
          .setAudience(config.apiPublicUrl)
          .setIssuedAt()
          .setExpirationTime("60s")
          .setJti(randomUUID())
          .sign(device.key.privateKey);
        const redeem = await app.request("/api/v1/remote/pairing-codes/redeem", {
          method: "POST",
          headers: authHeaders(owner.token),
          body: JSON.stringify({ code, deviceJkt: device.jkt, proof }),
        });
        expect(redeem.status).toBe(403);
        expect(await redeem.json()).toMatchObject({ error: "subscription_required" });
        const write = vi.fn();
        metrics.flush(write);
        expect(JSON.parse(write.mock.calls[0]![0]).rows).toEqual([
          expect.objectContaining({ stage: "register_device", status: 201, outcome: "ok" }),
          ...["publish_code", "provision_tunnel", "authorize_host", "redeem_code"].map((stage) =>
            expect.objectContaining({ stage, status: 403, outcome: "subscription_required" }),
          ),
        ]);
        expect(
          (
            await app.request("/api/v1/billing/checkout", {
              method: "POST",
              headers: authHeaders(owner.token),
              body: JSON.stringify({ interval: "month" }),
            })
          ).status,
        ).toBe(200);
      });
    });

    it.each([false, true])(
      "allows unlisted beta owners without relaxing account, device or membership checks (beta: %s)",
      async (beta) => {
        const provision = vi.fn(async () => ({
          hostname: "beta.example.test",
          tunnelId: randomUUID(),
          connectorToken: "fixture-beta-connector-token",
          connectorGeneration: "generation",
        }));
        const { app } = buildApp(
          {
            provision,
            reportStatus: vi.fn(),
            disable: async () => {},
            cleanup: async () => {},
            endpoints: async () => new Map(),
          },
          beta,
        );
        const owner = await signIn();
        const host = await linkHost(app, owner, { environmentId: randomUUID() });
        const device = await registerDevice(app, owner);
        remoteTestUserIds.splice(remoteTestUserIds.indexOf(owner.userId), 1);
        const hostRequest = async (suffix: string, body?: unknown) =>
          app.request(`/api/v1/hosts/${host.id}/${suffix}`, {
            method: body === undefined ? "GET" : "POST",
            headers: {
              "content-type": "application/json",
              authorization: `HostProof ${await hostProof(host.key, host)}`,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
        const grantRequest = (token: string, deviceJkt: string) =>
          app.request(`/api/v1/hosts/${host.id}/grant`, {
            method: "POST",
            headers: authHeaders(token),
            body: JSON.stringify({ deviceJkt }),
          });
        const expected = beta ? 200 : 403;
        expect((await hostRequest("authorization")).status).toBe(expected);
        expect((await hostRequest("tunnel", { originPort: 34567 })).status).toBe(expected);
        expect(provision).toHaveBeenCalledTimes(beta ? 1 : 0);
        expect((await grantRequest(owner.token, device.jkt)).status).toBe(expected);
        const bundle = {
          v: 2,
          environmentId: host.environmentId,
          rootFingerprint: "a".repeat(64),
          accountAuthority: config.apiPublicUrl,
          userId: owner.userId,
          organizationId: owner.orgId,
          channel: "dev",
          rootCertificate: "fixture root",
          hostId: host.id,
          label: "Beta host",
          inviteId: randomUUID(),
          secret: "s".repeat(43),
          expiresAt: new Date(Date.now() + 590_000).toISOString(),
        };
        const published = await hostRequest("pairing-codes", bundle);
        expect(published.status).toBe(expected);
        if (!beta) return;
        const { code } = (await published.json()) as { code: string };
        const proof = await new SignJWT({ code })
          .setProtectedHeader({ alg: "ES256", typ: "synara-pairing-code+jwt" })
          .setIssuer("synara-device")
          .setSubject(owner.userId)
          .setAudience(config.apiPublicUrl)
          .setIssuedAt()
          .setExpirationTime("60s")
          .setJti(randomUUID())
          .sign(device.key.privateKey);
        const redeem = (token: string) =>
          app.request("/api/v1/remote/pairing-codes/redeem", {
            method: "POST",
            headers: authHeaders(token),
            body: JSON.stringify({ code, deviceJkt: device.jkt, proof }),
          });
        expect((await redeem("")).status).toBe(401);
        const foreign = await signIn();
        expect((await grantRequest(foreign.token, device.jkt)).status).toBe(404);
        expect((await redeem(foreign.token)).status).toBe(400);
        const paired = await redeem(owner.token);
        expect(paired.status).toBe(200);
        expect(await paired.json()).toEqual(bundle);
        expect((await grantRequest(owner.token, "unregistered-device")).status).toBe(403);
        workos.removeMembership(owner.orgId, owner.userId);
        expect((await hostRequest("tunnel", { originPort: 34567 })).status).toBe(403);
        const authorization = await hostRequest("authorization");
        expect(await authorization.json()).toMatchObject({ ownerInOrg: false });
        expect(provision).toHaveBeenCalledTimes(1);
      },
    );

    it("distinguishes upstream tunnel throttling without changing the public error contract", async () => {
      const { app, metrics } = buildApp({
        provision: vi
          .fn()
          .mockRejectedValueOnce(new CloudflareError(429))
          .mockRejectedValueOnce(new CloudflareError(504)),
        disable: async () => {},
        cleanup: async () => {},
        endpoints: async () => new Map(),
        reportStatus: vi.fn(),
      });
      const host = await linkHost(app, await signIn());
      for (const status of [429, 504]) {
        const response = await app.request(`/api/v1/hosts/${host.id}/tunnel`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `HostProof ${await hostProof(host.key, host)}`,
          },
          body: JSON.stringify({ originPort: 34567 }),
        });
        expect(response.status).toBe(502);
        expect(await response.json()).toEqual({
          error: "internal_error",
          message: `Cloudflare tunnel operation failed (${status})`,
        });
      }
      const write = vi.fn();
      metrics.flush(write);
      expect(JSON.parse(write.mock.calls[0]![0]).rows).toEqual(
        ["cloudflare_rate_limited", "cloudflare_error"].map((outcome) =>
          expect.objectContaining({ stage: "provision_tunnel", status: 502, outcome, count: 1 }),
        ),
      );
    });

    it("accepts authenticated heartbeats and publishes only the route and status to account clients", async () => {
      const reportStatus = vi.fn();
      const provision = vi.fn(async () => ({
        hostname: "managed.example.test",
        tunnelId: randomUUID(),
        connectorToken: "fixture-private-connector-token",
        connectorGeneration: "fixture-generation",
      }));
      const endpoint = {
        transport: "cloudflare",
        url: "https://managed.example.test",
        tunnelStatus: "online",
      } as const;
      const { app } = buildApp({
        provision,
        reportStatus,
        disable: async () => {},
        cleanup: async () => {},
        endpoints: async (ids) => new Map(ids.map((id) => [id, endpoint])),
      });
      const owner = await signIn();
      const host = await linkHost(app, owner);
      const path = `/api/v1/hosts/${host.id}/tunnel`;
      const denied = await app.request(path, {
        method: "POST",
        headers: authHeaders(owner.token),
        body: JSON.stringify({ originPort: 34567 }),
      });
      expect(denied.status).toBe(401);
      expect(provision).not.toHaveBeenCalled();
      const accepted = await app.request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `HostProof ${await hostProof(host.key, host)}`,
        },
        body: JSON.stringify({ originPort: 34567 }),
      });
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get("cache-control")).toBe("no-store");
      expect(await accepted.json()).toHaveProperty(
        "connectorToken",
        "fixture-private-connector-token",
      );
      const poll = async (
        authorization: string,
        status = "online",
        generation = "fixture-generation",
      ) =>
        app.request(`/api/v1/hosts/${host.id}/authorization`, {
          headers: {
            authorization,
            "X-Synara-Tunnel-Status": status,
            "X-Synara-Tunnel-Generation": generation,
          },
        });
      const proof = async () => `HostProof ${await hostProof(host.key, host)}`;
      expect((await poll("HostProof invalid")).status).toBe(401);
      expect((await poll(await proof(), "unrecognized")).status).toBe(200);
      expect((await poll(await proof(), "online", "x".repeat(65))).status).toBe(200);
      expect(reportStatus).not.toHaveBeenCalled();
      expect((await poll(await proof())).status).toBe(200);
      expect(reportStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: host.id }),
        "fixture-generation",
        "online",
        expect.any(Number),
      );
      const directory = await app.request("/api/v1/hosts", { headers: authHeaders(owner.token) });
      const text = await directory.text();
      expect(text).toContain("managed.example.test");
      expect(text).toContain('"tunnelStatus":"online"');
      expect(text).not.toContain("fixture-generation");
      expect(text).not.toContain("connector-token");
      const device = await registerDevice(app, owner);
      const batch = await app.request("/api/v1/hosts/grants", {
        method: "POST",
        headers: authHeaders(owner.token),
        body: JSON.stringify({ deviceJkt: device.jkt, hostIds: [host.id] }),
      });
      expect(await batch.json()).toMatchObject({
        results: { [host.id]: { ok: true, endpoints: [endpoint] } },
      });
      const injection = await app.request(`/api/v1/hosts/${host.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `HostProof ${await hostProof(host.key, host)}`,
        },
        body: JSON.stringify({
          endpoints: [{ transport: "cloudflare", url: "https://attacker.invalid" }],
        }),
      });
      expect(injection.status).toBe(400);
      workos.removeMembership(owner.orgId, owner.userId);
      const removed = await app.request(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `HostProof ${await hostProof(host.key, host)}`,
        },
        body: JSON.stringify({ originPort: 34567 }),
      });
      expect(removed.status).toBe(403);
      expect(provision).toHaveBeenCalledTimes(1);
      const snapshot = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
        headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
      });
      expect(await snapshot.json()).toMatchObject({ ownerInOrg: false });
    });
    it("keeps the authorization snapshot and host publication live while the watch poll may answer from cache", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner);
      const hostHeaders = async () => ({
        authorization: `HostProof ${await hostProof(host.key, host)}`,
        "content-type": "application/json",
      });
      const snapshot = async () =>
        (
          await app.request(`/api/v1/hosts/${host.id}/authorization`, {
            headers: await hostHeaders(),
          })
        ).json();
      const watches = async () =>
        (
          await app.request(`/api/v1/hosts/${host.id}/live-activities`, {
            headers: await hostHeaders(),
          })
        ).status;

      expect(await watches()).toBe(200);
      workos.removeMembership(owner.orgId, owner.userId);
      expect(await watches()).toBe(200);
      clearOrgCache();
      expect(await watches()).toBe(403);

      workos.addMembership(owner.orgId, owner.userId);
      clearOrgCache();
      expect(await watches()).toBe(200);
      workos.removeMembership(owner.orgId, owner.userId);
      expect(await watches()).toBe(200);
      expect(await snapshot()).toMatchObject({ ownerInOrg: false });
      expect(await watches()).toBe(403);

      workos.addMembership(owner.orgId, owner.userId);
      clearOrgCache();
      expect(await watches()).toBe(200);
      workos.removeMembership(owner.orgId, owner.userId);
      const published = await app.request(`/api/v1/hosts/${host.id}/live-activities`, {
        method: "PUT",
        headers: await hostHeaders(),
        body: JSON.stringify({ sequence: 1, turns: [] }),
      });
      expect(published.status).toBe(403);
      expect(await published.json()).toMatchObject({ error: "not_host_owner" });
      expect(await watches()).toBe(403);
    });
    it("refuses grants and authorization snapshots when the account loses the explicit test entitlement", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const host = await linkHost(app, owner);
      remoteTestUserIds.splice(remoteTestUserIds.indexOf(owner.userId), 1);
      const grant = await app.request(`/api/v1/hosts/${host.id}/grant`, {
        method: "POST",
        headers: authHeaders(owner.token),
        body: "{}",
      });
      expect(grant.status).toBe(403);
      const authorization = await app.request(`/api/v1/hosts/${host.id}/authorization`, {
        headers: { authorization: `HostProof ${await hostProof(host.key, host)}` },
      });
      expect(authorization.status).toBe(403);
    });
  });

  describe("8. JWKS", () => {
    it("serves a stable current kid and the configured previous key publicly", async () => {
      const { db } = buildApp();
      const rotated = await createApiSigningService({
        issuer: config.apiPublicUrl,
        seed: config.apiSigningKey,
        previousSeed: Buffer.alloc(32, 2).toString("base64url"),
      });
      const { verifier, grants } = createWorkosIdentityProvider(config);
      const app = new Hono();
      app.route(
        "/api/v1",
        createV1Routes({
          remoteTestUserIds,
          verifier,
          grants,
          signing: rotated,
          hostKeys: createHostKeyRegistry(
            db,
            config.apiPublicUrl,
            async (orgId) => (await grants.countOrganizationMembers(orgId, 2)) > 1,
          ),
          devices: createDeviceRegistry(db, config.apiPublicUrl),
          hostGrants: createHostGrantIssuer(rotated),
          hostSecrets: createHostSecretStore(db),
          accountBaseUrl: config.baseUrl,
          db,
        }),
      );
      const response = await app.request("/api/v1/keys/jwks");
      expect(response.status).toBe(200);
      const body = (await response.json()) as { keys: Array<{ kid: string }> };
      expect(body.keys).toHaveLength(2);
      expect(body.keys[0]?.kid).toBe(signing.currentKid);
    });
  });

  describe("9. cutover", () => {
    it("removes legacy registration and rejects synhost bearer credentials", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const registered = await app.request("/api/v1/hosts", {
        method: "POST",
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          environmentId: randomUUID(),
          name: "Legacy",
          platform: "darwin",
          kind: "local",
          endpoints: [],
        }),
      });
      expect(registered.status).toBe(404);
      expect(
        (
          await app.request(`/api/v1/hosts/${randomUUID()}`, {
            method: "PATCH",
            headers: authHeaders("synhost_removed"),
            body: JSON.stringify({ name: "Must not apply" }),
          })
        ).status,
      ).toBe(401);
    });

    it("does not let an org-mate relink the owner's environment", async () => {
      const { app } = buildApp();
      const owner = await signIn();
      const member = await teammate(owner);
      const environmentId = randomUUID();
      const host = await linkSharedHost(app, owner, { environmentId });
      const takeover = await app.request("/api/v1/hosts/link/start", {
        method: "POST",
        headers: authHeaders(member.token),
        body: JSON.stringify({
          environmentId,
          name: "Legacy takeover",
          platform: "darwin",
          kind: "local",
        }),
      });
      expect(takeover.status).toBe(409);
      expect(
        (
          await app.request(`/api/v1/hosts/${host.id}`, {
            method: "DELETE",
            headers: authHeaders(member.token),
          })
        ).status,
      ).toBe(403);
    });
  });

  describe("10. consent before discoverability (ADR 0002)", () => {
    it("starts a host PRIVATE when the workspace has other members", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      await teammate(owner);
      clearOrgCache();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const [row] = await db.select().from(hosts).where(eq(hosts.id, host.id));
      expect(row?.discoverable).toBe(false);
    });

    it("keeps a solo workspace frictionless", async () => {
      const { app, db } = buildApp();
      const owner = await signIn();
      clearOrgCache();
      const host = await linkHost(app, owner, { environmentId: randomUUID() });
      const [row] = await db.select().from(hosts).where(eq(hosts.id, host.id));
      expect(row?.discoverable).toBe(true);
    });
  });

  describe("11. multi-host batch grants", () => {
    it("issues per-host grants and endpoints in one call while isolating missing hosts", async () => {
      const { app, metrics } = buildApp();
      const owner = await signIn();
      const device = await registerDevice(app, owner);
      const first = await linkHost(app, owner, { environmentId: randomUUID() });
      const second = await linkHost(app, owner, { environmentId: randomUUID() });
      const missingId = randomUUID();

      const response = await app.request("/api/v1/hosts/grants", {
        method: "POST",
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          deviceJkt: device.jkt,
          hostIds: [first.id, second.id, missingId],
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        results: Record<
          string,
          | {
              ok: true;
              grant: string;
              environmentId: string;
              endpoints: Array<{ transport: string; url: string }>;
            }
          | { ok: false; status: number; error: string }
        >;
      };
      expect(body.results[first.id]).toMatchObject({
        ok: true,
        environmentId: first.environmentId,
      });
      expect(body.results[second.id]).toMatchObject({
        ok: true,
        environmentId: second.environmentId,
      });
      expect(body.results[missingId]).toEqual({
        ok: false,
        status: 404,
        error: "host_not_found",
      });
      const write = vi.fn();
      metrics.flush(write);
      expect(JSON.parse(write.mock.calls[0]![0]).rows).toContainEqual(
        expect.objectContaining({ stage: "batch_grant", status: 200, outcome: "partial_grant" }),
      );
    });
  });
});
