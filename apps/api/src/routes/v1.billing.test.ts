import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../db";
import { ARTIFACT_SITE_ORIGIN } from "../artifactSite";
import { createIsolatedTestDatabase } from "../testing/isolatedDatabase";
import { createV1Routes } from "./v1";
import { createWorkosIdentityProvider } from "../identity/workos";
import { createApiSigningService } from "../identity/signing";
import { createDeviceRegistry } from "../identity/deviceRegistry";
import { createHostKeyRegistry } from "../identity/hostKeyRegistry";
import { createHostGrantIssuer } from "../identity/grantIssuer";
import { createHostSecretStore } from "../identity/hostSecretStore";
import { startFakeWorkos } from "../testing/fakeWorkos";
import { BillingCatalogUnavailableError, type BillingProvider } from "../billing/polar";
import { createBillingService } from "../billing/service";

const url = process.env.TEST_DATABASE_URL;
const webOrigin = "https://www.trysynara.com";
describe.skipIf(!url)("authenticated sandbox billing API", () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  let database: ReturnType<typeof createDb>;
  let workos: Awaited<ReturnType<typeof startFakeWorkos>>;
  let deps: Parameters<typeof createV1Routes>[0];
  beforeAll(async () => {
    isolated = await createIsolatedTestDatabase(url!);
    database = createDb(isolated.url);
    workos = await startFakeWorkos();
    const config = workos.config({ databaseUrl: isolated.url });
    const { verifier, grants } = createWorkosIdentityProvider(config);
    const signing = await createApiSigningService({
      issuer: config.apiPublicUrl,
      seed: config.apiSigningKey,
    });
    deps = {
      verifier,
      grants,
      signing,
      hostKeys: createHostKeyRegistry(database.db, config.apiPublicUrl),
      devices: createDeviceRegistry(database.db, config.apiPublicUrl),
      hostGrants: createHostGrantIssuer(signing),
      hostSecrets: createHostSecretStore(database.db),
      accountBaseUrl: config.baseUrl,
      db: database.db,
    };
  });
  beforeEach(() =>
    database.pool.query(
      "TRUNCATE billing_environment,billing_accounts,billing_webhook_events,account_deletions,artifact_publications",
    ),
  );
  afterAll(async () => {
    await workos?.close();
    await database?.pool.end();
    await isolated?.close();
  });
  async function login() {
    const user = workos.addUser({ first_name: "Sandbox" });
    const token = await workos.signAccessToken({ sub: user.id, sid: `session_${randomUUID()}` });
    return {
      user,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    };
  }
  function fixture(environment: BillingProvider["environment"] = "sandbox", hosted = false) {
    const provider: BillingProvider = {
      environment,
      plans: vi.fn(async () => [
        { interval: "month" as const, amountMinor: 1500, currency: "EUR" },
      ]),
      state: vi.fn(async () => null),
      productId: () => "test-product",
      preflightCheckout: vi.fn(async () => {}),
      recoverCheckout: vi.fn(async () => null),
      checkout: vi.fn(async () => ({
        checkoutId: randomUUID(),
        status: "open" as const,
        url: "https://sandbox.polar.sh/checkout/test",
        productId: "test-product",
        expiresAt: "2027-01-01T00:00:00Z",
      })),
      portal: vi.fn(async () => "https://sandbox.polar.sh/test/portal"),
      cancelRenewals: vi.fn(async () => {}),
      verify: vi.fn(async () => null),
    };
    const billing = createBillingService({ pool: database.pool, provider });
    const app = new Hono().route(
      "/api/v1",
      createV1Routes({
        ...deps,
        billing,
        webCheckoutOrigin: webOrigin,
        ...(hosted ? { artifactPublicOrigin: ARTIFACT_SITE_ORIGIN } : {}),
      }),
    );
    return { app, provider, billing };
  }

  it("reports the rollout only for the authenticated account", async () => {
    const { app, provider } = fixture();
    const allowed = await login();
    const other = await login();
    provider.canSwitchPlan = (userId) => userId === allowed.user.id;
    for (const [headers, expected] of [
      [allowed.headers, "enabled"],
      [other.headers, "disabled"],
      [{}, null],
    ] as const) {
      const response = await app.request("/api/v1/billing/status", { headers });
      expect(response.headers.get("X-Synara-Plan-Switch")).toBe(expected);
    }
  });
  it.each([true, false])(
    "publishes only with Alto, isolates owners, updates the same link and retires revoked URLs (hosted=%s)",
    async (hosted) => {
      const { app, provider } = fixture("sandbox", hosted);
      const creator = await login();
      const other = await login();
      vi.mocked(provider.state).mockImplementation(async (userId) =>
        userId === creator.user.id
          ? {
              customerId: "artifact-customer",
              accessGranted: true,
              subscriptionStatus: "active",
              validUntil: new Date(Date.now() + 60_000).toISOString(),
              cancelAtPeriodEnd: false,
              hasSubscription: true,
              productIds: ["test-product"],
              settledCheckoutAttempts: [],
            }
          : null,
      );
      const path = "/api/v1/artifacts/" + "a".repeat(32);
      const request = (
        method: string,
        headers: Record<string, string>,
        content = "First draft",
        expectedPublicationUrl: string | null = null,
      ) =>
        app.request(path, {
          method,
          headers,
          ...(method === "PUT"
            ? {
                body: JSON.stringify({
                  title: "Report",
                  revision: "vis_" + "1".repeat(32),
                  html: content,
                  expectedPublicationUrl,
                }),
              }
            : {}),
        });
      expect((await request("PUT", {})).status).toBe(401);
      expect((await request("PUT", other.headers)).status).toBe(403);
      const currentPublicationUrl = async () => {
        const { publication } = (await (await request("GET", creator.headers)).json()) as {
          publication: { url: string } | null;
        };
        return publication?.url ?? null;
      };
      const publish = async (content: string) => {
        const result = await request(
          "PUT",
          creator.headers,
          content,
          await currentPublicationUrl(),
        );
        expect(result.status).toBe(200);
        const { publication } = (await result.json()) as { publication: { url: string } };
        const url = new URL(publication.url);
        if (hosted) {
          expect(url.origin).toBe(ARTIFACT_SITE_ORIGIN);
          expect(url.pathname).toMatch(/^\/a\/[a-f0-9-]{36}$/);
          return "/api/v1" + url.pathname;
        }
        return url.pathname;
      };
      const link = await publish("First public page");
      const firstPublicationUrl = await currentPublicationUrl();
      expect(await (await request("GET", other.headers)).json()).toEqual({ publication: null });
      expect(await (await request("DELETE", other.headers)).json()).toEqual({ publication: null });
      expect((await app.request(link, { method: "PUT" })).status).toBe(404);
      const page = await app.request(link);
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toContain("no-store");
      if (hosted) {
        expect(page.headers.get("content-type")).toContain("application/json");
        expect(page.headers.get("x-content-type-options")).toBe("nosniff");
        expect(await page.json()).toEqual({ title: "Report", html: "First public page" });
      } else {
        expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
        expect(await page.text()).toContain("First public page");
      }
      expect(await publish("New public page")).toBe(link);
      expect(await (await app.request(link)).text()).toContain("New public page");
      await database.pool.query(
        "UPDATE billing_accounts SET access_granted=false WHERE user_id=$1",
        [creator.user.id],
      );
      expect((await app.request(link)).status).toBe(404);
      expect((await request("DELETE", creator.headers)).status).toBe(200);
      await database.pool.query(
        "UPDATE billing_accounts SET access_granted=true WHERE user_id=$1",
        [creator.user.id],
      );
      expect(
        (await request("PUT", creator.headers, "Stale update", firstPublicationUrl)).status,
      ).toBe(409);
      expect(await currentPublicationUrl()).toBeNull();
      expect(await publish("New link")).not.toBe(link);
      expect(
        (await request("PUT", creator.headers, "Stale update", firstPublicationUrl)).status,
      ).toBe(409);
      expect((await app.request(link)).status).toBe(404);
      await database.pool.query(
        "INSERT INTO artifact_publications (user_id,artifact_id,title,html,revision) SELECT $1, md5(n::text), 'Title','page','rev' FROM generate_series(1,99) n",
        [creator.user.id],
      );
      expect(
        (await request("PUT", creator.headers, "At limit", await currentPublicationUrl())).status,
      ).toBe(200);
      expect((await request("DELETE", creator.headers)).status).toBe(200);
      await database.pool.query(
        "INSERT INTO artifact_publications (user_id,artifact_id,title,html,revision) VALUES ($1,md5('extra'),'Title','page','rev')",
        [creator.user.id],
      );
      expect((await request("PUT", creator.headers)).status).toBe(409);
    },
  );

  it("starts website checkout for the email-code account and never returns account tokens", async () => {
    const { app, provider } = fixture();
    const { user } = await login();
    const codePath = "/api/v1/billing/web-checkout/code";
    const startPath = "/api/v1/billing/web-checkout/start";
    const headers = { origin: webOrigin, "content-type": "application/json" };
    const send = (origin: string) =>
      app.request(codePath, {
        method: "POST",
        headers: { ...headers, origin },
        body: JSON.stringify({ email: user.email }),
      });

    expect((await send("https://attacker.invalid")).status).toBe(403);
    expect(workos.currentMagicAuth(user.email)).toBeUndefined();
    const preflight = await app.request(startPath, {
      method: "OPTIONS",
      headers: { origin: webOrigin, "access-control-request-method": "POST" },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBe(webOrigin);
    expect((await send(webOrigin)).status).toBe(202);
    const { code } = workos.currentMagicAuth(user.email)!;
    const body = {
      email: user.email,
      code,
      interval: "month",
      userId: "forged-user",
      successUrl: "https://attacker.invalid",
    };
    const start = () =>
      app.request(startPath, { method: "POST", headers, body: JSON.stringify(body) });
    const response = await start();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      url: "https://sandbox.polar.sh/checkout/test",
      environment: "sandbox",
    });
    expect((await start()).status).toBe(401);
    expect(provider.checkout).toHaveBeenCalledExactlyOnceWith(
      user.id,
      user.email,
      "month",
      expect.any(String),
      undefined,
    );
  });
  it("requires a verified session even when disabled, and labels disabled sandbox status", async () => {
    const app = new Hono().route("/api/v1", createV1Routes(deps));
    expect((await app.request("/api/v1/billing/status")).status).toBe(401);
    const { headers } = await login();
    const response = await app.request("/api/v1/billing/status", { headers });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({
      environment: "sandbox",
      available: false,
      canCheckout: false,
      canManage: false,
      plans: [],
    });
    expect(
      (
        await app.request("/api/v1/billing/checkout", {
          method: "POST",
          headers,
          body: JSON.stringify({ interval: "month" }),
        })
      ).status,
    ).toBe(503);
  });
  it("uses the same authenticated no-store route for background checks and full prices by default", async () => {
    const { app, provider } = fixture();
    const { headers } = await login();
    const path = "/api/v1/billing/status";
    const poll = path + "?view=entitlement";
    expect((await app.request(poll)).status).toBe(401);
    const light = await app.request(poll, { headers });
    expect(light.status).toBe(200);
    expect(light.headers.get("cache-control")).toBe("private, no-store");
    expect(await light.json()).toMatchObject({
      available: true,
      access: "none",
      canCheckout: false,
      plans: [],
    });
    expect(provider.state).toHaveBeenCalledOnce();
    expect(provider.plans).not.toHaveBeenCalled();
    for (const suffix of ["", "?view=unknown"]) {
      const full = await app.request(path + suffix, { headers });
      expect(await full.json()).toMatchObject({
        canCheckout: true,
        plans: [{ amountMinor: 1500 }],
      });
    }
    expect(provider.plans).toHaveBeenCalledTimes(2);
    vi.mocked(provider.state).mockRejectedValueOnce(new Error("private provider error"));
    const failed = await app.request(poll, { headers });
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private provider error");
  });

  it("preserves paid access and management while rejecting checkout on catalog failure", async () => {
    const { app, provider } = fixture();
    const subscriber = await login();
    const buyer = await login();
    vi.mocked(provider.plans).mockRejectedValue(
      new BillingCatalogUnavailableError("Polar catalog is temporarily unavailable"),
    );
    vi.mocked(provider.state).mockImplementation(async (userId) =>
      userId === subscriber.user.id
        ? {
            customerId: "paid-customer",
            accessGranted: true,
            subscriptionStatus: "active",
            validUntil: new Date(Date.now() + 60_000).toISOString(),
            cancelAtPeriodEnd: false,
            hasSubscription: true,
            productIds: ["test-product"],
            settledCheckoutAttempts: [],
          }
        : null,
    );

    const paidStatus = await app.request("/api/v1/billing/status", { headers: subscriber.headers });
    expect(paidStatus.status).toBe(200);
    expect(await paidStatus.json()).toMatchObject({
      available: true,
      access: "granted",
      subscriptionStatus: "active",
      canManage: true,
      canCheckout: false,
      plans: [],
    });
    const portal = await app.request("/api/v1/billing/portal", {
      method: "POST",
      headers: subscriber.headers,
    });
    expect(portal.status).toBe(200);
    expect(await portal.json()).toEqual({
      url: "https://sandbox.polar.sh/test/portal",
      environment: "sandbox",
    });
    expect(provider.portal).toHaveBeenCalledWith(subscriber.user.id);

    const buyerStatus = await app.request("/api/v1/billing/status", { headers: buyer.headers });
    expect(buyerStatus.status).toBe(200);
    expect(await buyerStatus.json()).toMatchObject({
      access: "none",
      canManage: false,
      canCheckout: false,
      plans: [],
    });
    const checkout = await app.request("/api/v1/billing/checkout", {
      method: "POST",
      headers: buyer.headers,
      body: JSON.stringify({ interval: "month" }),
    });
    expect(checkout.status).toBe(503);
    expect(provider.checkout).not.toHaveBeenCalled();
  });

  it("does not recover from unexpected catalog errors", async () => {
    const { billing, provider } = fixture();
    const error = new TypeError("unexpected catalog error");
    vi.mocked(provider.plans).mockRejectedValue(error);

    await expect(billing.status(randomUUID())).rejects.toBe(error);
    expect(provider.state).not.toHaveBeenCalled();
  });

  it("ignores attacker-selected account/email/product/redirect fields and binds all calls to caller A", async () => {
    const { app, provider } = fixture();
    const a = await login(),
      b = await login();
    const response = await app.request("/api/v1/billing/checkout", {
      method: "POST",
      headers: a.headers,
      body: JSON.stringify({
        interval: "month",
        userId: b.user.id,
        email: b.user.email,
        productId: randomUUID(),
        successUrl: "https://attacker.invalid",
      }),
    });
    expect(response.status).toBe(200);
    expect(provider.checkout).toHaveBeenCalledWith(
      a.user.id,
      a.user.email,
      "month",
      expect.any(String),
      undefined,
    );
    expect(provider.state).not.toHaveBeenCalledWith(b.user.id, expect.anything());
    expect((await database.pool.query("SELECT user_id FROM billing_accounts")).rows).toEqual([
      { user_id: a.user.id },
    ]);
    expect(
      (await app.request("/api/v1/billing/portal", { method: "POST", headers: b.headers })).status,
    ).toBe(409);
    expect(provider.portal).not.toHaveBeenCalled();
  });
  it("returns sanitized unavailable errors and refuses invalid checkout interval", async () => {
    const { app, provider } = fixture();
    const { headers } = await login();
    const invalid = await app.request("/api/v1/billing/checkout", {
      method: "POST",
      headers,
      body: JSON.stringify({ interval: "lifetime" }),
    });
    expect(invalid.status).toBe(400);
    vi.mocked(provider.plans).mockRejectedValue(new Error("secret-upstream-token"));
    const response = await app.request("/api/v1/billing/status", { headers });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret-upstream-token");
  });
  it("refuses a mixed billing environment before purchases or webhook acknowledgement", async () => {
    await fixture().billing.initialize();
    const { app, provider } = fixture("production");
    const { headers } = await login();
    const checkout = await app.request("/api/v1/billing/checkout", {
      method: "POST",
      headers,
      body: JSON.stringify({ interval: "month" }),
    });
    expect(checkout.status).toBe(503);
    const webhook = await app.request("/api/v1/billing/webhook", { method: "POST", body: "{}" });
    expect(webhook.status).toBe(503);
    expect(provider.plans).not.toHaveBeenCalled();
    expect(provider.checkout).not.toHaveBeenCalled();
    expect(provider.verify).not.toHaveBeenCalled();
    expect(
      (await database.pool.query("SELECT count(*) FROM billing_webhook_events")).rows[0].count,
    ).toBe("0");
  });
  it("keeps webhook auth independent of user bearer tokens and only acknowledges durable acceptance", async () => {
    const { app, provider } = fixture();
    vi.mocked(provider.verify).mockRejectedValueOnce(new Error("signature mismatch"));
    const invalid = await app.request("/api/v1/billing/webhook", { method: "POST", body: "{}" });
    expect(invalid.status).toBe(400);
    const valid = await app.request("/api/v1/billing/webhook", { method: "POST", body: "{}" });
    expect(valid.status).toBe(202);
    vi.mocked(provider.verify).mockResolvedValueOnce({
      eventId: randomUUID(),
      userId: randomUUID(),
    });
    const query = vi
      .spyOn(database.pool, "query")
      .mockRejectedValueOnce(new Error("sensitive DB address"));
    const failed = await app.request("/api/v1/billing/webhook", { method: "POST", body: "{}" });
    query.mockRestore();
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("sensitive DB address");
  });
});
