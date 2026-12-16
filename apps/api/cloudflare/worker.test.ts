import { randomUUID } from "node:crypto";
import { loadApiConfig } from "../src/config";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({
  Container: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
    envVars: Record<string, string> = {};
    onStart() {}
    renewActivityTimeout() {}
    async startAndWaitForPorts() {
      await (this.ctx as { start: (env: Record<string, string>) => Promise<void> }).start(
        this.envVars,
      );
      this.onStart();
    }
    stop(signal: string) {
      return (this.ctx as { stop: (signal: string) => Promise<void> }).stop(signal);
    }
    fetch(request: Request) {
      return (this.ctx as { forward: (request: Request) => Promise<Response> }).forward(request);
    }
  },
}));

import worker, { AccountApi } from "./worker";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  const fetch = vi.fn(async (_request: Request) => new Response("upstream", { status: 201 }));
  const getByName = vi.fn(() => ({ fetch }) as unknown as DurableObjectStub<AccountApi>);
  const namespace = {} as Cloudflare.Env["ACCOUNT_API"];
  const env = {
    ACCOUNT_BASE_URL: "https://synara-account-api-trial.synara-orgs.workers.dev",
    API_PUBLIC_URL: "https://synara-account-api-trial.synara-orgs.workers.dev/api/v1",
    DATABASE_URL: "postgres://test@localhost/test",
    WORKOS_API_KEY: "test",
    WORKOS_CLIENT_ID: "test",
    API_SIGNING_KEY: "test",
    ACCOUNT_API: Object.assign(namespace, { getByName }),
  } satisfies Cloudflare.Env;
  return { fetch, getByName, env };
}

describe("Cloudflare account API ingress", () => {
  it("preserves the body and auth while replacing a forged proxy chain", async () => {
    const { env, fetch, getByName } = setup();
    const response = await worker.fetch(
      new Request("https://api.example/api/v1/profile", {
        method: "PATCH",
        body: '{"displayName":"Test"}',
        headers: {
          authorization: "Bearer test-token",
          "cf-connecting-ip": "2001:db8::1",
          "x-forwarded-for": "forged, 192.0.2.1",
        },
      }),
      env,
    );
    expect(response.status).toBe(201);
    expect(getByName).toHaveBeenCalledWith("account-api");
    const forwarded = fetch.mock.calls[0]![0];
    expect(forwarded.method).toBe("PATCH");
    expect(forwarded.headers.get("authorization")).toBe("Bearer test-token");
    expect(forwarded.headers.get("x-forwarded-for")).toBe("2001:db8::1");
    expect(await forwarded.text()).toBe('{"displayName":"Test"}');
  });

  it.each([undefined, "invalid", "192.0.2.1, 192.0.2.2"])(
    "does not trust a supplied chain when the edge address is %s",
    async (ip) => {
      const { env, fetch } = setup();
      await worker.fetch(
        new Request("https://api.example/", {
          headers: { "x-forwarded-for": "forged", ...(ip ? { "cf-connecting-ip": ip } : {}) },
        }),
        env,
      );
      expect(fetch.mock.calls[0]![0].headers.has("x-forwarded-for")).toBe(false);
    },
  );

  it("returns a retryable error without exposing startup credentials", async () => {
    const { env, fetch } = setup();
    fetch.mockRejectedValue(new Error("postgres://secret@db"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await worker.fetch(new Request("https://api.example/"), env);
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("retry-after")).toBe("5");
    expect(await response.text()).not.toContain("secret");
    expect(log).toHaveBeenCalledExactlyOnceWith("[account-api] Container unavailable", {
      failure: "durable_object_error",
    });
  });

  it.each([500, 429, 503])(
    "hides raw SDK transport errors returned with status %s",
    async (status) => {
      const { env, fetch } = setup();
      fetch.mockResolvedValue(
        new Response("Failed to start container: synthetic-private-startup-detail", { status }),
      );
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await worker.fetch(new Request("https://api.example/api/v1/me"), env);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("synthetic-private");
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["/api/v1/auth/refresh", "/api/v1/usage"])(
    "does not replay a POST to %s after the SDK loses the container",
    async (path) => {
      const { env, fetch } = setup();
      fetch.mockResolvedValue(
        new Response("Error proxying request to container: synthetic-private-detail", {
          status: 500,
        }),
      );
      vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await worker.fetch(refresh("POST", path), env);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: "internal_error" });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["durable object", "container socket"] as const)(
    "recovers a host authorization read after a transient %s failure",
    async (transport) => {
      const { env, fetch, getByName } = setup();
      const request = new Request<unknown, IncomingRequestCfProperties>(
        "https://api.example/api/v1/hosts/test-host/authorization",
        {
          headers: {
            authorization: "Bearer synthetic-host-key",
            "cf-connecting-ip": "192.0.2.1",
            "x-forwarded-for": "forged",
          },
        },
      );
      if (transport === "durable object") {
        fetch.mockRejectedValueOnce(
          Object.assign(new Error("synthetic-private-detail"), {
            retryable: true,
          }),
        );
      } else {
        fetch.mockResolvedValueOnce(
          new Response("Container suddenly disconnected, try again", { status: 500 }),
        );
      }
      const upstream = Response.json({ authorized: true });
      fetch.mockResolvedValueOnce(upstream);
      const log = vi.spyOn(console, "warn").mockImplementation(() => {});

      expect(await worker.fetch(request, env)).toBe(upstream);
      expect(getByName.mock.calls).toEqual([["account-api"], ["account-api"]]);
      expect(getByName.mock.results[0]?.value).not.toBe(getByName.mock.results[1]?.value);
      expect(
        fetch.mock.calls.map(([forwarded]) => [
          forwarded.url,
          forwarded.headers.get("authorization"),
          forwarded.headers.get("x-forwarded-for"),
        ]),
      ).toEqual(
        Array.from({ length: 2 }, () => [request.url, "Bearer synthetic-host-key", "192.0.2.1"]),
      );
      expect(log).toHaveBeenCalledExactlyOnceWith("[account-api] Retrying container request", {
        failure:
          transport === "durable object" ? "durable_object_retryable" : "container_disconnected",
      });
    },
  );

  it.each([
    { name: "persistent failure", attempts: 2, upgrade: false, overloaded: false },
    { name: "overload", attempts: 1, upgrade: false, overloaded: true },
    {
      name: "a WebSocket upgrade",
      attempts: 1,
      upgrade: true,
      overloaded: false,
    },
  ])("bounds requests during $name", async ({ attempts, upgrade, overloaded }) => {
    const { env, fetch } = setup();
    fetch.mockRejectedValue(
      Object.assign(new Error("synthetic-private-detail"), {
        retryable: true,
        overloaded,
      }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await worker.fetch(
      new Request(
        "https://api.example/api/v1/hosts",
        upgrade ? { headers: { upgrade: "websocket" } } : undefined,
      ),
      env,
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(fetch).toHaveBeenCalledTimes(attempts);
  });

  it.each([400, 401, 403, 429, 500, 503])(
    "preserves application JSON errors with status %s",
    async (status) => {
      const { env, fetch } = setup();
      const upstream = Response.json(
        { error: "billing_unavailable", message: "Safe application response" },
        { status },
      );
      fetch.mockResolvedValue(upstream);
      expect(await worker.fetch(new Request("https://api.example/api/v1/me"), env)).toBe(upstream);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("does not consume or rewrite a WebSocket upgrade response", async () => {
    const { env, fetch } = setup();
    const upgrade = { status: 101, headers: new Headers() } as Response;
    fetch.mockResolvedValue(upgrade);
    expect(await worker.fetch(new Request("https://api.example/"), env)).toBe(upgrade);
  });

  it.each([
    ["relay-key", "2001:db8::7", "2001:db8::7"],
    ["forged", "2001:db8::7", "2a06:98c0:3600::103"],
    ["relay-key", "invalid", "2a06:98c0:3600::103"],
    ["rélaÿ-kéy", "2001:db8::7", "2a06:98c0:3600::103"],
  ])(
    "accepts the original client IP only from the authenticated relay (%s)",
    async (proof, ip, expected) => {
      const { env, fetch } = setup();
      await worker.fetch(
        new Request("https://api.example/api/v1/me", {
          headers: {
            "cf-connecting-ip": "2a06:98c0:3600::103",
            "x-synara-client-ip": ip,
            "x-synara-migration-secret": proof,
          },
        }),
        { ...env, MIGRATION_PROXY_SECRET: "relay-key" },
      );
      const forwarded = fetch.mock.calls[0]![0];
      expect(forwarded.headers.get("x-forwarded-for")).toBe(expected);
      expect(forwarded.headers.has("x-synara-migration-secret")).toBe(false);
      expect(forwarded.headers.has("x-synara-client-ip")).toBe(false);
    },
  );
});

function billingBindings(environment: "sandbox" | "production") {
  return {
    POLAR_BILLING_ENABLED: "true",
    POLAR_ENVIRONMENT: environment,
    POLAR_PLAN_SWITCH_ENABLED: "false",
    POLAR_PLAN_SWITCH_USER_ID: "user_test",
    POLAR_PRODUCTION_PAYMENTS_ENABLED: environment === "production" ? "true" : "false",
    POLAR_REMOTE_ACCESS_ENFORCED: "true",
    POLAR_RETURN_ORIGINS: "https://billing.example.com",
    POLAR_ACCESS_TOKEN: "synthetic-worker-billing-token",
    POLAR_WEBHOOK_SECRET: "synthetic-worker-webhook-secret",
    POLAR_ORGANIZATION_ID: randomUUID(),
    POLAR_MONTHLY_PRODUCT_ID: randomUUID(),
    POLAR_YEARLY_PRODUCT_ID: randomUUID(),
    POLAR_DESKTOP_BENEFIT_ID: randomUUID(),
    POLAR_CHECKOUT_SUCCESS_URL: "https://billing.example.com/return",
    POLAR_PORTAL_RETURN_URL: "https://billing.example.com/settings",
    POLAR_EXPECTED_CURRENCY: "USD",
    POLAR_EXPECTED_MONTHLY_AMOUNT_MINOR: "799",
    POLAR_EXPECTED_YEARLY_AMOUNT_MINOR: "7999",
    POLAR_EXPECTED_TAX_BEHAVIOR: "exclusive",
  };
}

function refresh(
  method = "POST",
  path = "/api/v1/auth/refresh",
): Request<unknown, IncomingRequestCfProperties> {
  return new Request(`https://api.example${path}`, {
    method,
    ...(method === "POST" ? { body: '{"refreshToken":"synthetic-refresh-token"}' } : {}),
    headers: { "content-type": "application/json" },
  });
}

function instance(method = "GET") {
  return new Request("https://api.example/api/v1/instance", { method });
}

function runtime(running = false) {
  const values = new Map<string, string>();
  let resolveExit: (() => void) | undefined;
  const process = {
    running,
    monitor: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveExit = resolve;
        }),
    ),
  };
  const exit = () => {
    process.running = false;
    resolveExit?.();
  };
  const start = vi.fn(async (_env: Record<string, string>) => {
    process.running = true;
  });
  const stop = vi.fn(async (_signal: string) => {
    exit();
  });
  const forward = vi.fn(async (_request: Request) => new Response("runtime", { status: 200 }));
  const get = vi.fn(async (key: string) => values.get(key));
  const put = vi.fn(async (key: string, value: string) => {
    values.set(key, value);
  });
  const remove = vi.fn(async (key: string) => values.delete(key));
  const context = {
    container: process,
    storage: { get, put, delete: remove },
    start,
    stop,
    forward,
  } as unknown as ConstructorParameters<typeof AccountApi>[0];
  return { context, values, process, start, stop, forward, get, put, remove, exit };
}

describe("Cloudflare account API container configuration", () => {
  const ctx = {} as ConstructorParameters<typeof AccountApi>[0];

  it.each([
    [undefined, "user_mini, user_macbook", undefined],
    ["user_simulator", "user_mini, user_macbook,user_simulator", "true"],
    ["user_simulator", "user_mini, user_macbook,user_simulator", "false"],
  ])("preserves enrollment and forwards beta policy (%s)", (additional, expected, beta) => {
    const { env } = setup();
    const container = new AccountApi(ctx, {
      ...env,
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      CLOUDFLARE_ZONE_ID: "b".repeat(32),
      CLOUDFLARE_API_TOKEN: "test-tunnel-token",
      CLOUDFLARE_TUNNEL_DOMAIN: "example.com",
      REMOTE_TEST_USER_IDS: "user_mini, user_macbook",
      WORKOS_IDENTITY_MAP: '{"clientId":"test","users":{},"organizations":{}}',
      APNS_PRODUCTION_PRIVATE_KEY: "test-production-private-key",
      APNS_PRODUCTION_KEY_ID: "PROD123456",
      ...(additional ? { REMOTE_TEST_ADDITIONAL_USER_IDS: additional } : {}),
      ...(beta ? { REMOTE_BETA_ACCESS_ENABLED: beta } : {}),
    });

    expect(container.envVars).toMatchObject({
      NODE_ENV: "production",
      ARTIFACT_PUBLIC_ORIGIN: "https://artifacts.trysynara.com",
      POLAR_PLAN_SWITCH_ENABLED: "false",
      IDENTITY_PROVIDER: "workos",
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      CLOUDFLARE_ZONE_ID: "b".repeat(32),
      CLOUDFLARE_API_TOKEN: "test-tunnel-token",
      CLOUDFLARE_TUNNEL_DOMAIN: "example.com",
      REMOTE_TEST_USER_IDS: expected,
      WORKOS_IDENTITY_MAP: '{"clientId":"test","users":{},"organizations":{}}',
      APNS_PRODUCTION_PRIVATE_KEY: "test-production-private-key",
      APNS_PRODUCTION_KEY_ID: "PROD123456",
    });
    if (beta) expect(container.envVars).toHaveProperty("REMOTE_BETA_ACCESS_ENABLED", beta);
    else expect(container.envVars).not.toHaveProperty("REMOTE_BETA_ACCESS_ENABLED");
  });

  it.each(["sandbox", "production"] as const)(
    "passes complete %s billing policy through the real API config parser",
    (environment) => {
      const { env } = setup();
      const bindings = billingBindings(environment);
      const container = new AccountApi(ctx, {
        ...env,
        ...bindings,
        API_SIGNING_KEY: Buffer.alloc(32, 1).toString("base64url"),
      });
      expect(container.envVars).toMatchObject(bindings);
      expect(loadApiConfig(container.envVars)).toMatchObject({
        remoteBillingEnforced: true,
        polarBilling: {
          environment,
          planSwitchUserId: bindings.POLAR_PLAN_SWITCH_USER_ID,
          accessToken: bindings.POLAR_ACCESS_TOKEN,
          webhookSecret: bindings.POLAR_WEBHOOK_SECRET,
          expectedCatalog: {
            currency: "USD",
            monthlyAmountMinor: 799,
            yearlyAmountMinor: 7999,
            taxBehavior: "exclusive",
          },
        },
      });
    },
  );

  it("forwards only configured private R2 bindings, including empty values for validation", () => {
    const { env } = setup();
    const base = { ...env, API_SIGNING_KEY: Buffer.alloc(32, 1).toString("base64url") };
    expect(loadApiConfig(new AccountApi(ctx, base).envVars).artifactStorage).toBeUndefined();
    const bindings = {
      ARTIFACT_R2_MODE: "copy",
      ARTIFACT_R2_ENDPOINT: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
      ARTIFACT_R2_BUCKET: "private-artifacts",
      ARTIFACT_R2_ACCESS_KEY_ID: "test-access",
      ARTIFACT_R2_SECRET_ACCESS_KEY: "test-secret",
    };
    const container = new AccountApi(ctx, { ...base, ...bindings });
    expect(container.envVars).toMatchObject(bindings);
    expect(loadApiConfig(container.envVars).artifactStorage).toEqual({
      mode: "copy",
      endpoint: bindings.ARTIFACT_R2_ENDPOINT,
      bucket: bindings.ARTIFACT_R2_BUCKET,
      accessKeyId: bindings.ARTIFACT_R2_ACCESS_KEY_ID,
      secretAccessKey: bindings.ARTIFACT_R2_SECRET_ACCESS_KEY,
    });
    const invalid = new AccountApi(ctx, { ...base, ...bindings, ARTIFACT_R2_MODE: "" });
    expect(invalid.envVars).toMatchObject({ ARTIFACT_R2_MODE: "" });
    expect(() => loadApiConfig(invalid.envVars)).toThrow("ARTIFACT_R2_MODE");
  });

  it("keeps billing off by default and preserves invalid or partial policy for fail-closed validation", () => {
    const { env } = setup();
    const base = { ...env, API_SIGNING_KEY: Buffer.alloc(32, 1).toString("base64url") };
    const disabled = new AccountApi(ctx, base);
    expect(disabled.envVars).toMatchObject({
      POLAR_BILLING_ENABLED: "false",
      POLAR_PRODUCTION_PAYMENTS_ENABLED: "false",
      POLAR_REMOTE_ACCESS_ENFORCED: "false",
    });
    expect(loadApiConfig(disabled.envVars)).toMatchObject({ remoteBillingEnforced: false });
    const partial = new AccountApi(ctx, {
      ...base,
      POLAR_BILLING_ENABLED: "true",
      POLAR_ENVIRONMENT: "sandbox",
      POLAR_REMOTE_ACCESS_ENFORCED: "true",
    });
    expect(() => loadApiConfig(partial.envVars)).toThrow("Missing required environment variables");
    const invalid = new AccountApi(ctx, { ...base, POLAR_REMOTE_ACCESS_ENFORCED: "" });
    expect(() => loadApiConfig(invalid.envVars)).toThrow("POLAR_REMOTE_ACCESS_ENFORCED");
  });

  it("restarts the warm API when only the plan switch account changes", async () => {
    const { env } = setup();
    const state = runtime();
    const bindings = billingBindings("production");
    await new AccountApi(state.context, { ...env, ...bindings }).fetch(instance());
    await new AccountApi(state.context, {
      ...env,
      ...bindings,
      POLAR_PLAN_SWITCH_USER_ID: "user_next",
    }).fetch(instance());
    expect(state.stop).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    expect(state.start.mock.calls[1]![0]).toMatchObject({
      POLAR_PLAN_SWITCH_USER_ID: "user_next",
      POLAR_PLAN_SWITCH_ENABLED: "false",
    });
  });
  it("starts once and replaces a warm old policy before forwarding, persisting only its hash", async () => {
    const { env } = setup();
    const state = runtime();
    const first = new AccountApi(state.context, env);
    await first.fetch(new Request("https://api.example/api/v1/instance"));
    expect(state.start).toHaveBeenCalledTimes(1);
    const oldFingerprint = [...state.values.values()][0];
    expect(oldFingerprint).toMatch(/^[a-f0-9]{64}$/);
    const bindings = billingBindings("sandbox");
    const next = new AccountApi(state.context, { ...env, ...bindings });
    await next.fetch(new Request("https://api.example/api/v1/hosts/test/authorization"));
    expect(state.stop).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    expect(state.start).toHaveBeenCalledTimes(2);
    expect(state.start.mock.calls[1]![0]).toMatchObject(bindings);
    const fingerprint = [...state.values.values()][0];
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(fingerprint).not.toBe(oldFingerprint);
    expect([...state.values.values()].join()).not.toContain(bindings.POLAR_ACCESS_TOKEN);
    await new AccountApi(state.context, { ...env, ...bindings }).fetch(
      new Request("https://api.example/"),
    );
    expect(state.stop).toHaveBeenCalledTimes(1);
    expect(state.start).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent handovers and never forwards to the warm unverified process", async () => {
    const { env } = setup();
    const state = runtime(true);
    state.stop.mockImplementation(async () => {});
    const container = new AccountApi(state.context, { ...env, ...billingBindings("sandbox") });
    const pending = [
      container.fetch(new Request("https://api.example/one")),
      container.fetch(new Request("https://api.example/two")),
    ];
    await vi.waitFor(() => expect(state.stop).toHaveBeenCalledTimes(1));
    expect(state.forward).not.toHaveBeenCalled();
    expect(state.start).not.toHaveBeenCalled();
    state.exit();
    await Promise.all(pending);
    expect(state.process.monitor).toHaveBeenCalledTimes(1);
    expect(state.start).toHaveBeenCalledTimes(1);
    expect(state.put).toHaveBeenCalledTimes(1);
    expect(state.forward).toHaveBeenCalledTimes(2);
  });

  it("shares a readiness check before replaying reads after the SDK proxy fails", async () => {
    const { env, fetch } = setup();
    const state = runtime();
    const container = new AccountApi(state.context, env);
    fetch.mockImplementation(async (request) => {
      const response = await container.fetch(request);
      return request.method === "HEAD" ? new Response(null, response) : response;
    });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await worker.fetch(new Request("https://api.example/api/v1/hosts"), env);
    expect(state.start).toHaveBeenCalledTimes(1);
    state.forward.mockClear();

    let finishReadiness: (() => void) | undefined;
    const readiness = new Promise<void>((resolve) => {
      finishReadiness = resolve;
    });
    state.start.mockImplementationOnce(() => readiness);
    for (let failure = 0; failure < 2; failure += 1) {
      state.forward.mockResolvedValueOnce(
        new Response("Error proxying request to container: synthetic-private-detail", {
          status: 500,
        }),
      );
    }
    const reads = [
      ["GET", "/api/v1/hosts"],
      ["HEAD", "/api/v1/hosts/test-host/authorization"],
    ] as const;
    const pending = reads.map(([method, path]) =>
      worker.fetch(new Request(`https://api.example${path}`, { method }), env),
    );
    try {
      await vi.waitFor(() => expect(state.start).toHaveBeenCalledTimes(2));
      expect(state.process.running).toBe(true);
      expect(state.forward).toHaveBeenCalledTimes(2);
    } finally {
      finishReadiness?.();
    }

    const responses = await Promise.all(pending);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const routed = state.forward.mock.calls.map(
      ([request]) => `${request.method} ${new URL(request.url).pathname}`,
    );
    expect(routed).toHaveLength(4);
    for (const [method, path] of reads)
      expect(routed.filter((entry) => entry === `${method} ${path}`)).toHaveLength(2);
    expect(
      state.forward.mock.calls.every(
        ([request]) => !request.headers.has("x-synara-container-retry"),
      ),
    ).toBe(true);

    await worker.fetch(
      new Request("https://api.example/api/v1/hosts", {
        headers: { "x-synara-container-retry": "1" },
      }),
      env,
    );
    expect(state.forward.mock.lastCall?.[0].headers.has("x-synara-container-retry")).toBe(false);
    expect(state.start).toHaveBeenCalledTimes(2);
  });

  it("returns retryable 503 without forwarding or marking a stalled handover ready", async () => {
    vi.useFakeTimers();
    const { env, fetch } = setup();
    const state = runtime(true);
    state.stop.mockImplementation(async () => {});
    const container = new AccountApi(state.context, env);
    fetch.mockImplementation((request) => container.fetch(request));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const pending = worker.fetch(
      new Request("https://api.example/api/v1/hosts/test/authorization"),
      env,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(state.stop).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    expect(state.forward).not.toHaveBeenCalled();
    expect(state.start).not.toHaveBeenCalled();
    expect(state.put).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith("[account-api] Container unavailable", {
      failure: "durable_object_error",
    });
  });

  it.each([false, true])(
    "checks readiness after sleep even with a previously verified config (new object: %s)",
    async (newObject) => {
      const { env, fetch } = setup();
      const state = runtime();
      const first = new AccountApi(state.context, env);
      await first.fetch(new Request("https://api.example/"));
      state.process.running = false;
      state.start.mockRejectedValue(new Error("synthetic-private-startup-detail"));
      // The real SDK returns a raw 500 if its automatic restart fails inside fetch.
      state.forward.mockImplementation(
        async () =>
          new Response("Failed to start container: synthetic-private-startup-detail", {
            status: 500,
          }),
      );
      const container = newObject ? new AccountApi(state.context, env) : first;
      fetch.mockImplementation((request) => container.fetch(request));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await worker.fetch(new Request("https://api.example/api/v1/instance"), env);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("synthetic-private");
      expect(state.forward).toHaveBeenCalledTimes(1);
      expect(state.start).toHaveBeenCalledTimes(2);
      expect(state.stop).not.toHaveBeenCalled();
      expect(state.put).toHaveBeenCalledTimes(1);
      expect(state.remove).toHaveBeenCalledTimes(1);
      expect(state.values.size).toBe(0);
    },
  );

  describe("a refresh that never reached the API process", () => {
    async function expectNotAttempted(response: Response) {
      expect(response.status).toBe(429);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("retry-after")).toBe("5");
      const body = await response.text();
      expect(JSON.parse(body)).toMatchObject({ error: "refresh_not_attempted" });
      expect(body).not.toContain("synthetic-private");
      expect(body).not.toContain("synthetic-refresh-token");
    }

    it.each([false, true])(
      "is answered as not attempted when the restart fails, keeping the cleanup (new object: %s)",
      async (newObject) => {
        const { env, fetch } = setup();
        const state = runtime();
        const first = new AccountApi(state.context, env);
        await first.fetch(new Request("https://api.example/"));
        state.process.running = false;
        state.start.mockRejectedValue(new Error("synthetic-private-startup-detail"));
        const container = newObject ? new AccountApi(state.context, env) : first;
        fetch.mockImplementation((request) => container.fetch(request));
        vi.spyOn(console, "error").mockImplementation(() => {});

        await expectNotAttempted(await worker.fetch(refresh(), env));
        expect(state.forward).toHaveBeenCalledTimes(1);
        expect(state.remove).toHaveBeenCalledTimes(1);
        expect(state.values.size).toBe(0);
      },
    );

    it("is answered as not attempted when the configuration handover stalls", async () => {
      vi.useFakeTimers();
      const { env, fetch } = setup();
      const state = runtime(true);
      state.stop.mockImplementation(async () => {});
      const container = new AccountApi(state.context, env);
      fetch.mockImplementation((request) => container.fetch(request));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const pending = worker.fetch(refresh(), env);
      await vi.advanceTimersByTimeAsync(15_000);

      await expectNotAttempted(await pending);
      expect(state.forward).not.toHaveBeenCalled();
      expect(state.put).not.toHaveBeenCalled();
    });

    it.each([
      ["GET", "/api/v1/auth/refresh"],
      ["POST", "/api/v1/auth/refresh/"],
      ["POST", "/api/v1/auth/authorize/token"],
    ])("leaves %s %s on the generic retryable 503", async (method, path) => {
      const { env, fetch } = setup();
      const state = runtime();
      state.start.mockRejectedValue(new Error("synthetic-private-startup-detail"));
      const container = new AccountApi(state.context, env);
      fetch.mockImplementation((request) => container.fetch(request));
      vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await worker.fetch(refresh(method, path), env);
      expect(response.status).toBe(503);
      expect(state.forward).not.toHaveBeenCalled();
    });

    it.each([
      [
        "throws a transient error",
        () =>
          Promise.reject(
            Object.assign(new Error("synthetic-private-transport-detail"), {
              retryable: true,
            }),
          ),
      ],
      [
        "loses the container connection",
        async () => new Response("Container suddenly disconnected, try again", { status: 500 }),
      ],
    ] as const)("stays a retryable 503 when forwarding %s", async (_name, forward) => {
      const { env, fetch } = setup();
      const state = runtime();
      state.forward.mockImplementation(forward);
      const container = new AccountApi(state.context, env);
      fetch.mockImplementation((request) => container.fetch(request));
      vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await worker.fetch(refresh(), env);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("synthetic-private");
      expect(state.forward).toHaveBeenCalledTimes(1);
    });
  });

  describe("GET /api/v1/instance", () => {
    const instanceBody = '{"version":"1","authMode":"workos","remoteBillingEnforced":false}';
    function instanceRuntime() {
      vi.spyOn(console, "info").mockImplementation(() => {});
      const state = runtime();
      state.forward.mockImplementation(async () =>
        Response.json(JSON.parse(instanceBody), {
          headers: { "Cache-Control": "no-store", "Server-Timing": "app;dur=1" },
        }),
      );
      return state;
    }
    async function expectInstance(response: Response) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.text()).toBe(instanceBody);
    }

    it("is answered from the Durable Object after the first read", async () => {
      const { env } = setup();
      const state = instanceRuntime();
      const container = new AccountApi(state.context, env);
      const renew = vi.spyOn(container, "renewActivityTimeout");
      for (let read = 0; read < 3; read += 1)
        await expectInstance(await container.fetch(instance()));
      expect(state.forward).toHaveBeenCalledTimes(1);
      expect(state.start).toHaveBeenCalledTimes(1);
      expect(renew).toHaveBeenCalledTimes(2);
      await container.fetch(instance("HEAD"));
      await container.fetch(new Request("https://api.example/api/v1/instance/"));
      await container.fetch(new Request("https://api.example/api/v1/me"));
      expect(state.forward).toHaveBeenCalledTimes(4);
    });

    it("is fetched again after the configuration fingerprint changes", async () => {
      const { env } = setup();
      const state = instanceRuntime();
      await expectInstance(await new AccountApi(state.context, env).fetch(instance()));
      const next = new AccountApi(state.context, { ...env, ...billingBindings("sandbox") });
      await expectInstance(await next.fetch(instance()));
      await expectInstance(await next.fetch(instance()));
      expect(state.stop).toHaveBeenCalledTimes(1);
      expect(state.forward).toHaveBeenCalledTimes(2);
    });

    it("is fetched again after the container restarts", async () => {
      const { env } = setup();
      const state = instanceRuntime();
      const container = new AccountApi(state.context, env);
      await expectInstance(await container.fetch(instance()));
      state.process.running = false;
      await expectInstance(await container.fetch(instance()));
      expect(state.start).toHaveBeenCalledTimes(2);
      expect(state.forward).toHaveBeenCalledTimes(2);
      container.onStart();
      await expectInstance(await container.fetch(instance()));
      expect(state.forward).toHaveBeenCalledTimes(3);
    });

    it("does not keep an answer from a process that restarted while it was in flight", async () => {
      const { env } = setup();
      const state = instanceRuntime();
      const container = new AccountApi(state.context, env);
      const forward = state.forward.getMockImplementation()!;
      state.forward.mockImplementationOnce(async (request) => {
        container.onStart();
        return forward(request);
      });
      await expectInstance(await container.fetch(instance()));
      await expectInstance(await container.fetch(instance()));
      expect(state.forward).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["a 503", () => Response.json({ error: "internal_error" }, { status: 503 })],
      ["a 429", () => Response.json({ error: "rate_limited" }, { status: 429 })],
      ["a raw transport error", () => new Response("Failed to start container", { status: 500 })],
      ["a non-JSON 200", () => new Response("Synara account API", { status: 200 })],
    ])("never caches %s", async (_name, answer) => {
      const { env } = setup();
      const state = instanceRuntime();
      state.forward.mockImplementationOnce(async () => answer());
      const container = new AccountApi(state.context, env);
      const first = await container.fetch(instance());
      expect(first.status).toBe(answer().status);
      expect(await first.text()).toBe(await answer().text());
      await expectInstance(await container.fetch(instance()));
      await expectInstance(await container.fetch(instance()));
      expect(state.forward).toHaveBeenCalledTimes(2);
    });
  });

  it("does not persist or forward a configuration whose API process cannot become ready", async () => {
    const { env } = setup();
    const state = runtime();
    state.start.mockRejectedValue(new Error("Synthetic startup refused"));
    const container = new AccountApi(state.context, env);
    await expect(container.fetch(new Request("https://api.example/"))).rejects.toThrow(
      "Synthetic startup refused",
    );
    expect(state.put).not.toHaveBeenCalled();
    expect(state.forward).not.toHaveBeenCalled();
  });

  it("keeps remote access unconfigured and unrelated bindings out of the container", () => {
    const { env } = setup();
    const bindings = { ...env, MIGRATION_PROXY_SECRET: "worker-only-secret" };
    const container = new AccountApi(ctx, bindings);
    expect(container.envVars).not.toHaveProperty("CLOUDFLARE_ACCOUNT_ID");
    expect(container.envVars).not.toHaveProperty("CLOUDFLARE_ZONE_ID");
    expect(container.envVars).not.toHaveProperty("CLOUDFLARE_API_TOKEN");
    expect(container.envVars).not.toHaveProperty("CLOUDFLARE_TUNNEL_DOMAIN");
    expect(container.envVars).not.toHaveProperty("REMOTE_TEST_USER_IDS");
    expect(container.envVars).not.toHaveProperty("REMOTE_BETA_ACCESS_ENABLED");
    expect(container.envVars).not.toHaveProperty("MIGRATION_PROXY_SECRET");
    expect(container.envVars).not.toHaveProperty("ACCOUNT_API");
    expect(container.envVars).not.toHaveProperty("APNS_PRODUCTION_PRIVATE_KEY");
    expect(container.envVars).not.toHaveProperty("APNS_PRODUCTION_KEY_ID");
  });
});
