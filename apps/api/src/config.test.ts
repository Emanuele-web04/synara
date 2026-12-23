import { generateKeyPairSync, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ApiConfigError, loadApiConfig, type WorkosApiConfig } from "./config";

function loadWorkosConfig(env: Record<string, string | undefined>): WorkosApiConfig {
  const config = loadApiConfig(env);
  if (config.identityProvider !== "workos") throw new Error("expected the workos provider");
  return config;
}

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  WORKOS_API_KEY: "sk_test_123",
  WORKOS_CLIENT_ID: "client_123",
  ACCOUNT_BASE_URL: "https://accounts.example.com",
  API_PUBLIC_URL: "https://accounts.example.com/api/v1",
  API_SIGNING_KEY: Buffer.alloc(32, 1).toString("base64url"),
  RELAY_SERVICE_TOKEN: "relay-secret",
};

const r2AccountId = "a".repeat(32);
const r2Origin = `https://${r2AccountId}.r2.cloudflarestorage.com`;
const artifactEnv = {
  ARTIFACT_R2_ENDPOINT: r2Origin,
  ARTIFACT_R2_BUCKET: "private-artifacts",
  ARTIFACT_R2_ACCESS_KEY_ID: "test-access",
  ARTIFACT_R2_SECRET_ACCESS_KEY: "test-secret",
};

describe("private artifact R2 configuration", () => {
  it("keeps R2 off when unset and defaults a complete configuration to read mode", () => {
    expect(loadApiConfig(base).artifactStorage).toBeUndefined();
    const config = loadApiConfig({ ...base, ...artifactEnv });
    expect(config.avatarStorage).toBeUndefined();
    expect(config.artifactStorage).toEqual({
      mode: "read",
      endpoint: r2Origin,
      bucket: artifactEnv.ARTIFACT_R2_BUCKET,
      accessKeyId: artifactEnv.ARTIFACT_R2_ACCESS_KEY_ID,
      secretAccessKey: artifactEnv.ARTIFACT_R2_SECRET_ACCESS_KEY,
    });
  });

  it.each(["read", "copy", "migrate", "restore"])("accepts explicit %s mode", (mode) => {
    expect(
      loadApiConfig({ ...base, ...artifactEnv, ARTIFACT_R2_MODE: mode }).artifactStorage?.mode,
    ).toBe(mode);
  });

  it.each(["eu", "us", "fedramp"])("accepts the %s jurisdiction origin", (jurisdiction) => {
    const origin = `https://${r2AccountId}.${jurisdiction}.r2.cloudflarestorage.com`;
    expect(
      loadApiConfig({ ...base, ...artifactEnv, ARTIFACT_R2_ENDPOINT: `${origin}/` }).artifactStorage
        ?.endpoint,
    ).toBe(origin);
  });

  it.each([
    r2Origin.replace("https", "http"),
    `${r2Origin}.example.com`,
    `${r2Origin}/bucket`,
    `${r2Origin}/a/..`,
    `${r2Origin}:443`,
    `${r2Origin}?`,
    `${r2Origin}#`,
    `${r2Origin}\n`,
    `https://user:password@${r2AccountId}.r2.cloudflarestorage.com`,
    "https://private-artifacts.r2.dev",
  ])("rejects non-origin or non-R2 destination %j", (endpoint) => {
    expect(() =>
      loadApiConfig({ ...base, ...artifactEnv, ARTIFACT_R2_ENDPOINT: endpoint }),
    ).toThrow("ARTIFACT_R2_ENDPOINT must be an HTTPS Cloudflare R2 account origin");
  });

  it("rejects partial, malformed, or ambiguous configuration without displaying credentials", () => {
    expect(() => loadApiConfig({ ...base, ARTIFACT_R2_MODE: "copy" })).toThrow(
      "ARTIFACT_R2_ACCESS_KEY_ID",
    );
    expect(() => loadApiConfig({ ...base, ...artifactEnv, ARTIFACT_R2_MODE: "" })).toThrow(
      "ARTIFACT_R2_MODE must be read, copy, migrate, or restore",
    );
    expect(() =>
      loadApiConfig({ ...base, ...artifactEnv, ARTIFACT_R2_BUCKET: "../private" }),
    ).toThrow("ARTIFACT_R2_BUCKET must be a Cloudflare R2 bucket name");
    expect(() =>
      loadApiConfig({ ...base, ...artifactEnv, ARTIFACT_R2_SECRET_ACCESS_KEY: "sensitive\n" }),
    ).toThrow("Invalid ARTIFACT_R2 credentials");
  });
});

describe("loadApiConfig", () => {
  it("accepts only an exact digest and canonical UTC expiry for complimentary access", () => {
    const digest = "a".repeat(64);
    const expiry = "2027-01-01T00:00:00.000Z";
    expect(
      loadApiConfig({ ...base, ALTO_COMPLIMENTARY_ACCESS: digest + ":" + expiry })
        .complimentaryAccess,
    ).toEqual(new Map([[digest, new Date(expiry)]]));
    const first = digest + ":" + expiry;
    const second = "b".repeat(64) + ":" + expiry;
    expect(
      loadApiConfig({ ...base, ALTO_COMPLIMENTARY_ACCESS: first + "," + second })
        .complimentaryAccess?.size,
    ).toBe(2);
    expect(loadApiConfig(base).complimentaryAccess).toBeUndefined();
    for (const value of [
      first + "," + first,
      first + ",invalid",
      "*:" + expiry,
      digest + ":never",
      digest + ":2027-02-31T00:00:00.000Z",
    ]) {
      expect(() => loadApiConfig({ ...base, ALTO_COMPLIMENTARY_ACCESS: value })).toThrow(
        "ALTO_COMPLIMENTARY_ACCESS",
      );
    }
  });
  it("requires explicit configured billing for paid Remote access in both identity modes", () => {
    expect(loadApiConfig(base).remoteBillingEnforced).toBe(false);
    expect(
      loadApiConfig({ ...base, POLAR_REMOTE_ACCESS_ENFORCED: "false" }).remoteBillingEnforced,
    ).toBe(false);
    for (const invalid of ["", "1", "yes", "TRUE"]) {
      expect(() => loadApiConfig({ ...base, POLAR_REMOTE_ACCESS_ENFORCED: invalid })).toThrow(
        "POLAR_REMOTE_ACCESS_ENFORCED",
      );
    }
    expect(() => loadApiConfig({ ...base, POLAR_REMOTE_ACCESS_ENFORCED: "true" })).toThrow(
      "requires configured Polar billing",
    );
    const billing = {
      POLAR_REMOTE_ACCESS_ENFORCED: "true",
      POLAR_BILLING_ENABLED: "true",
      POLAR_ENVIRONMENT: "sandbox",
      POLAR_ACCESS_TOKEN: "test-only-token",
      POLAR_WEBHOOK_SECRET: "test-only-secret",
      POLAR_ORGANIZATION_ID: randomUUID(),
      POLAR_MONTHLY_PRODUCT_ID: randomUUID(),
      POLAR_YEARLY_PRODUCT_ID: randomUUID(),
      POLAR_DESKTOP_BENEFIT_ID: randomUUID(),
      POLAR_CHECKOUT_SUCCESS_URL: "http://127.0.0.1:8788/billing/return",
      POLAR_PORTAL_RETURN_URL: "http://127.0.0.1:8788/settings",
      REMOTE_BETA_ACCESS_ENABLED: "true",
    };
    for (const identityProvider of ["workos", "dev"]) {
      const config = loadApiConfig({
        ...base,
        ...billing,
        IDENTITY_PROVIDER: identityProvider,
        ...(identityProvider === "dev" ? { WORKOS_API_KEY: undefined } : {}),
      });
      expect(config).toMatchObject({
        remoteBillingEnforced: true,
        remoteBetaAccessEnabled: true,
        polarBilling: { environment: "sandbox" },
      });
    }
  });

  it("requires explicit configured billing for paid public profiles", () => {
    expect(loadApiConfig(base).profileBillingEnforced).toBe(false);
    expect(
      loadApiConfig({ ...base, POLAR_PROFILE_ACCESS_ENFORCED: "false" }).profileBillingEnforced,
    ).toBe(false);
    for (const invalid of ["", "1", "yes", "TRUE"]) {
      expect(() => loadApiConfig({ ...base, POLAR_PROFILE_ACCESS_ENFORCED: invalid })).toThrow(
        "POLAR_PROFILE_ACCESS_ENFORCED",
      );
    }
    expect(() => loadApiConfig({ ...base, POLAR_PROFILE_ACCESS_ENFORCED: "true" })).toThrow(
      "requires configured Polar billing",
    );
    const config = loadApiConfig({
      ...base,
      POLAR_PROFILE_ACCESS_ENFORCED: "true",
      POLAR_BILLING_ENABLED: "true",
      POLAR_ENVIRONMENT: "sandbox",
      POLAR_ACCESS_TOKEN: "test-only-token",
      POLAR_WEBHOOK_SECRET: "test-only-secret",
      POLAR_ORGANIZATION_ID: randomUUID(),
      POLAR_MONTHLY_PRODUCT_ID: randomUUID(),
      POLAR_YEARLY_PRODUCT_ID: randomUUID(),
      POLAR_DESKTOP_BENEFIT_ID: randomUUID(),
      POLAR_CHECKOUT_SUCCESS_URL: "http://127.0.0.1:8788/billing/return",
      POLAR_PORTAL_RETURN_URL: "http://127.0.0.1:8788/settings",
    });
    expect(config).toMatchObject({ profileBillingEnforced: true, remoteBillingEnforced: false });
  });

  it("opens remote beta access only through an explicit valid deployment setting", () => {
    expect(loadWorkosConfig(base).remoteBetaAccessEnabled).not.toBe(true);
    for (const value of ["true", "false"]) {
      expect(
        loadWorkosConfig({ ...base, REMOTE_BETA_ACCESS_ENABLED: value }).remoteBetaAccessEnabled ===
          true,
      ).toBe(value === "true");
    }
    for (const value of ["", "1", "yes", "TRUE"]) {
      expect(() => loadWorkosConfig({ ...base, REMOTE_BETA_ACCESS_ENABLED: value })).toThrow(
        /REMOTE_BETA_ACCESS_ENABLED/,
      );
    }
  });

  it("accepts only destination-bound, one-to-one identity migration pairs", () => {
    const mapping = {
      clientId: base.WORKOS_CLIENT_ID,
      users: { user_old: "user_new" },
      organizations: { org_old: "org_new" },
    };
    expect(
      loadWorkosConfig({ ...base, WORKOS_IDENTITY_MAP: JSON.stringify(mapping) }).workosIdentityMap,
    ).toEqual(mapping);
    for (const invalid of [
      "invalid JSON",
      JSON.stringify({ ...mapping, clientId: "client_wrong" }),
      JSON.stringify({ ...mapping, users: { user_a: "user_new", user_b: "user_new" } }),
      JSON.stringify({ ...mapping, users: { user_old: "user_old" } }),
      JSON.stringify({ ...mapping, users: { user_a: "user_b", user_b: "user_c" } }),
      JSON.stringify({ ...mapping, organizations: { org_old: "user_new" } }),
      JSON.stringify({ clientId: base.WORKOS_CLIENT_ID }),
    ])
      expect(() => loadApiConfig({ ...base, WORKOS_IDENTITY_MAP: invalid })).toThrow(
        /WORKOS_IDENTITY_MAP/,
      );
  });
  it("loads multiline and dashboard-escaped APNs keys, rejecting partial and wrong-environment configurations", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const metadata = {
      APNS_KEY_ID: "ABCD123456",
      APNS_TEAM_ID: "TESTTEAM12",
      APNS_BUNDLE_ID: "com.example.synara",
      APNS_ENVIRONMENT: "sandbox",
    };
    for (const key of [pem, pem.replace(/\n/g, "\\n")]) {
      expect(loadApiConfig({ ...base, ...metadata, APNS_PRIVATE_KEY: key }).apns).toMatchObject({
        privateKey: pem,
        environment: "sandbox",
      });
    }
    expect(
      loadApiConfig({ ...base, ...metadata, APNS_PRIVATE_KEY: pem, APNS_ENVIRONMENT: "both" }).apns
        ?.environment,
    ).toBe("both");
    expect(() => loadApiConfig({ ...base, ...metadata })).toThrow(/APNS_PRIVATE_KEY/);
    expect(() =>
      loadApiConfig({ ...base, ...metadata, APNS_PRIVATE_KEY: pem, APNS_ENVIRONMENT: "test" }),
    ).toThrow(/APNs/);
    const production = {
      APNS_PRODUCTION_PRIVATE_KEY: pem.replace(/\n/g, "\\n"),
      APNS_PRODUCTION_KEY_ID: "PROD123456",
    };
    expect(
      loadApiConfig({
        ...base,
        ...metadata,
        APNS_PRIVATE_KEY: pem,
        APNS_ENVIRONMENT: "both",
        ...production,
      }).apns?.productionCredentials,
    ).toEqual({ privateKey: pem, keyId: "PROD123456" });
    for (const invalid of [
      { APNS_PRODUCTION_PRIVATE_KEY: pem },
      { APNS_PRODUCTION_KEY_ID: "PROD123456" },
      { ...production, APNS_PRODUCTION_PRIVATE_KEY: "not a private key" },
      { ...production, APNS_PRODUCTION_KEY_ID: "invalid" },
    ])
      expect(() =>
        loadApiConfig({ ...base, ...metadata, APNS_PRIVATE_KEY: pem, ...invalid }),
      ).toThrow(/APNS_|APNs/);
  });
  it("throws listing every missing required var", () => {
    expect(() => loadApiConfig({})).toThrow(ApiConfigError);
    expect(() => loadApiConfig({})).toThrow(
      /DATABASE_URL.*WORKOS_API_KEY.*WORKOS_CLIENT_ID.*ACCOUNT_BASE_URL.*API_PUBLIC_URL/s,
    );
  });

  it("reads the required vars", () => {
    expect(loadApiConfig(base)).toMatchObject({
      databaseUrl: base.DATABASE_URL,
      workosApiKey: base.WORKOS_API_KEY,
      workosClientId: base.WORKOS_CLIENT_ID,
      baseUrl: base.ACCOUNT_BASE_URL,
      apiPublicUrl: base.API_PUBLIC_URL,
      apiSigningKey: base.API_SIGNING_KEY,
    });
  });

  it("requires signing but works without the retired relay service key", () => {
    const { API_SIGNING_KEY: _signing, ...withoutSigning } = base;
    expect(() => loadApiConfig(withoutSigning)).toThrow(/API_SIGNING_KEY/);
    const { RELAY_SERVICE_TOKEN: _relay, ...withoutRelay } = base;
    expect(loadApiConfig(withoutRelay)).toMatchObject({ apiSigningKey: base.API_SIGNING_KEY });
  });

  it("reads the previous signing key for rotation", () => {
    expect(
      loadApiConfig({
        ...base,
        API_SIGNING_KEY_PREVIOUS: Buffer.alloc(32, 2).toString("base64url"),
      }).apiSigningKeyPrevious,
    ).toBe(Buffer.alloc(32, 2).toString("base64url"));
  });

  it("generates an ephemeral signing key with a warning only for the dev provider", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const config = loadApiConfig({
        IDENTITY_PROVIDER: "dev",
        DATABASE_URL: base.DATABASE_URL,
        ACCOUNT_BASE_URL: "http://localhost:8788",
        API_PUBLIC_URL: "http://localhost:8788/api/v1",
      });
      expect(Buffer.from(config.apiSigningKey, "base64url")).toHaveLength(32);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining("ephemeral signing key"));
    } finally {
      warning.mockRestore();
    }
  });

  it("leaves the issuer and JWKS url unset so they are discovered", () => {
    const config = loadWorkosConfig(base);
    expect(config.workosIssuer).toBeUndefined();
    expect(config.workosJwksUrl).toBeUndefined();
  });

  it("defaults trusted proxy hops to zero and honours an explicit value", () => {
    expect(loadApiConfig(base).trustedProxyHops).toBe(0);
    expect(loadApiConfig({ ...base, TRUSTED_PROXY_HOPS: "1" }).trustedProxyHops).toBe(1);
  });

  it("leaves the profile proxy secret unset by default and reads a configured one", () => {
    expect(loadApiConfig(base).profileProxySecret).toBeUndefined();
    expect(loadApiConfig({ ...base, PROFILE_PROXY_SECRET: "" }).profileProxySecret).toBeUndefined();
    expect(loadApiConfig({ ...base, PROFILE_PROXY_SECRET: "s3cret" }).profileProxySecret).toBe(
      "s3cret",
    );
  });

  it("ignores a trailing slash on the API url so derived paths stay single-slashed", () => {
    const config = loadWorkosConfig({ ...base, WORKOS_API_URL: "https://api.workos.com/" });
    expect(config.workosApiUrl).toBe("https://api.workos.com");
  });
});
