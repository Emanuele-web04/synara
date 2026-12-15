import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { WorkosApiConfig } from "../config";

const KID = "fake-workos-key";

/**
 * The environment-scoped client id this server issues under, derived from the
 * app's so it can never accidentally equal it. Real WorkOS scopes `iss` to the
 * *environment's* client id, which differs from the AuthKit application's
 * whenever the app is not the environment default — a double that reused the
 * app id would let a hand-derived issuer pass and hide the bug discovery
 * exists to fix, so the difference must survive any caller's `clientId`.
 */
function environmentClientId(clientId: string): string {
  return `${clientId}_env`;
}

export type FakeWorkosRequest = {
  method: string;
  path: string;
  authorization: string | undefined;
  body: string;
};

export type FakeWorkosUser = {
  id: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  profile_picture_url?: string | null;
};

export type FakeWorkosOrganization = {
  id: string;
  name: string;
};

export type FakeWorkos = {
  origin: string;
  clientId: string;
  apiKey: string;
  issuer: string;
  config(overrides?: Partial<WorkosApiConfig>): WorkosApiConfig;
  addUser(user: Partial<FakeWorkosUser> & { id?: string }): FakeWorkosUser;
  addOrganization(organization?: { id?: string; name?: string }): FakeWorkosOrganization;
  addMembership(orgId: string, userId: string): void;
  removeMembership(orgId: string, userId: string): void;
  signAccessToken(claims: {
    sub: string;
    sid?: string;
    expiresIn?: string;
    issuer?: string;
    orgId?: string;
    clientId?: string | null;
    issuedAt?: number | null;
  }): Promise<string>;
  issueAuthorizationCode(email: string, params: { codeChallenge: string }): string;
  requireOrganizationSelectionOnNextAuthenticate(): void;
  currentMagicAuth(email: string): { code: string; expiresAt: string } | undefined;
  expireMagicAuth(email: string): void;
  requests: FakeWorkosRequest[];
  failNextSessionRevocation(): void;
  holdNext(method: string, path: string): { arrived: Promise<void>; release(): void };
  close(): Promise<void>;
};

export type StartFakeWorkosOptions = {
  apiKey?: string;
  clientId?: string;
  accessTokenTtl?: string;
  port?: number;
  ssoRequiredDomains?: readonly string[];
  onMagicAuth?: (email: string, code: string) => void;
  autoApproveAuthorizeAs?: string;
};

const MAGIC_AUTH_TTL_MS = 10 * 60 * 1000;

export async function startFakeWorkos(options: StartFakeWorkosOptions = {}): Promise<FakeWorkos> {
  const apiKey = options.apiKey ?? "sk_test_fake";
  const clientId = options.clientId ?? "client_01FAKE";
  const accessTokenTtl = options.accessTokenTtl ?? "5m";

  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const publicJwk = { ...(await exportJWK(publicKey)), kid: KID, alg: "RS256", use: "sig" };

  const users = new Map<string, FakeWorkosUser>();
  const organizations = new Map<string, FakeWorkosOrganization>();
  const memberships: Array<{ orgId: string; userId: string }> = [];
  const requests: FakeWorkosRequest[] = [];
  let organizationSelectionNext = false;
  const refreshTokens = new Map<string, { userId: string; sessionId: string }>();
  const revokedSessions = new Set<string>();
  let failSessionRevocation = false;
  const holds: Array<{
    method: string;
    path: string;
    arrive: () => void;
    released: Promise<void>;
  }> = [];
  const magicAuths = new Map<string, { code: string; expiresAtMs: number }>();
  const authorizationCodes = new Map<string, { userId: string; codeChallenge: string }>();
  let nextVerificationCode = 0;

  function mintVerificationCode(): string {
    nextVerificationCode += 1;
    return String(nextVerificationCode).padStart(6, "0");
  }

  const ssoRequiredDomains = new Set(options.ssoRequiredDomains ?? []);

  const hasMembership = (orgId: string, userId: string): boolean =>
    memberships.some((entry) => entry.orgId === orgId && entry.userId === userId);

  function addMembership(orgId: string, userId: string): void {
    if (!hasMembership(orgId, userId)) memberships.push({ orgId, userId });
  }

  let origin = "";
  let issuer = "";

  function addUser(user: Partial<FakeWorkosUser> & { id?: string }): FakeWorkosUser {
    const id = user.id ?? `user_fake_${randomUUID()}`;
    const provided = Object.fromEntries(
      Object.entries(user).filter(([, value]) => value !== undefined),
    );
    const record: FakeWorkosUser = {
      id,
      email: `${id}@example.com`,
      ...provided,
    };
    users.set(record.id, record);
    return record;
  }

  function addOrganization(
    organization: { id?: string; name?: string } = {},
  ): FakeWorkosOrganization {
    const id = organization.id ?? `org_fake_${randomUUID()}`;
    const record: FakeWorkosOrganization = { id, name: organization.name ?? `Organization ${id}` };
    organizations.set(id, record);
    return record;
  }

  function signAccessToken({
    sub,
    sid,
    expiresIn = accessTokenTtl,
    issuer: issuerOverride,
    orgId,
    clientId: clientIdClaim,
    issuedAt,
  }: {
    sub: string;
    sid?: string;
    expiresIn?: string;
    issuer?: string;
    orgId?: string;
    clientId?: string | null;
    issuedAt?: number | null;
  }): Promise<string> {
    const claims: Record<string, unknown> = { sub };
    if (sid !== undefined) claims.sid = sid;
    if (orgId !== undefined) claims.org_id = orgId;
    if (clientIdClaim !== null) claims.client_id = clientIdClaim ?? clientId;
    const jwt = new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: KID })
      .setIssuer(issuerOverride ?? issuer)
      .setExpirationTime(expiresIn);
    if (issuedAt !== null) jwt.setIssuedAt(issuedAt);
    return jwt.sign(privateKey);
  }

  async function issueTokenPair(
    userId: string,
    orgId?: string,
    sessionId = `session_${randomUUID()}`,
  ) {
    const user = users.get(userId) ?? addUser({ id: userId });
    const refreshToken = `rt_fake_${randomUUID()}`;
    refreshTokens.set(refreshToken, { userId: user.id, sessionId });
    return {
      access_token: await signAccessToken({
        sub: user.id,
        sid: sessionId,
        ...(orgId !== undefined ? { orgId } : {}),
      }),
      refresh_token: refreshToken,
      ...(orgId !== undefined ? { organization_id: orgId } : {}),
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name ?? null,
        last_name: user.last_name ?? null,
      },
    };
  }

  function issueAuthorizationCode(email: string, params: { codeChallenge: string }): string {
    const record = [...users.values()].find((user) => user.email === email) ?? addUser({ email });
    const code = `authz_fake_${randomUUID()}`;
    authorizationCodes.set(code, { userId: record.id, codeChallenge: params.codeChallenge });
    return code;
  }

  const app = new Hono();
  app.use("*", async (c, next) => {
    requests.push({
      method: c.req.method,
      path: c.req.path,
      authorization: c.req.header("authorization"),
      body: c.req.method === "GET" ? "" : await c.req.raw.clone().text(),
    });
    const hold = holds.findIndex(
      (entry) => entry.method === c.req.method && entry.path === c.req.path,
    );
    if (hold !== -1) {
      const [entry] = holds.splice(hold, 1);
      entry!.arrive();
      await entry!.released;
    }
    await next();
  });

  app.get(`/sso/jwks/${clientId}`, (c) => c.json({ keys: [publicJwk] }));

  app.get(`/user_management/${clientId}/.well-known/openid-configuration`, (c) =>
    c.json({
      issuer,
      jwks_uri: `${origin}/sso/jwks/${clientId}`,
      token_endpoint: `${origin}/user_management/authenticate`,
    }),
  );

  app.get("/user_management/authorize", (c) => {
    const redirectUri = c.req.query("redirect_uri") ?? "";
    const codeChallenge = c.req.query("code_challenge") ?? "";
    const state = c.req.query("state") ?? "";
    if (
      c.req.query("client_id") !== clientId ||
      c.req.query("response_type") !== "code" ||
      c.req.query("code_challenge_method") !== "S256" ||
      !redirectUri ||
      !codeChallenge
    ) {
      return c.json({ error: "invalid_request", error_description: "Malformed authorize" }, 400);
    }
    const approveAs = options.autoApproveAuthorizeAs;
    if (!approveAs) {
      return c.json(
        { error: "access_denied", error_description: "No auto-approval configured" },
        403,
      );
    }
    const code = issueAuthorizationCode(approveAs, { codeChallenge });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    if (state) target.searchParams.set("state", state);
    return c.redirect(target.toString(), 302);
  });

  app.post("/user_management/authenticate", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const grantType = typeof body?.grant_type === "string" ? body.grant_type : "";

    if (organizationSelectionNext) {
      organizationSelectionNext = false;
      return c.json(
        {
          error: "organization_selection_required",
          pending_authentication_token: `pat_fake_${randomUUID()}`,
          organizations: [...organizations.values()].map((organization) => ({
            id: organization.id,
            name: organization.name,
          })),
        },
        400,
      );
    }

    if (grantType === "urn:workos:oauth:grant-type:magic-auth:code") {
      if (body?.client_secret !== apiKey) {
        return c.json(
          { error: "invalid_client", error_description: "Missing or invalid client secret" },
          401,
        );
      }
      const email = typeof body?.email === "string" ? body.email : "";
      const submitted = typeof body?.code === "string" ? body.code : "";
      const live = magicAuths.get(email);
      if (!live || live.code !== submitted) {
        return c.json({ error: "invalid_grant", error_description: "Invalid code" }, 401);
      }
      if (live.expiresAtMs <= Date.now()) {
        magicAuths.delete(email);
        return c.json({ error: "invalid_grant", error_description: "The code has expired" }, 401);
      }
      magicAuths.delete(email);
      const record = [...users.values()].find((user) => user.email === email) ?? addUser({ email });
      return c.json(await issueTokenPair(record.id));
    }

    if (grantType === "authorization_code") {
      const code = typeof body?.code === "string" ? body.code : "";
      const codeVerifier = typeof body?.code_verifier === "string" ? body.code_verifier : "";
      const grant = authorizationCodes.get(code);
      if (!grant) {
        return c.json(
          { error: "invalid_grant", error_description: "Authorization code is invalid or spent" },
          400,
        );
      }
      const hashed = createHash("sha256").update(codeVerifier).digest("base64url");
      if (hashed !== grant.codeChallenge) {
        authorizationCodes.delete(code);
        return c.json(
          { error: "invalid_grant", error_description: "PKCE verification failed" },
          400,
        );
      }
      authorizationCodes.delete(code);
      return c.json(await issueTokenPair(grant.userId));
    }

    if (grantType === "refresh_token") {
      const refreshToken = typeof body?.refresh_token === "string" ? body.refresh_token : "";
      const binding = refreshTokens.get(refreshToken);
      const userId = binding?.userId;
      if (!binding || !userId || revokedSessions.has(binding.sessionId)) {
        return c.json(
          { error: "invalid_grant", error_description: "Refresh token is invalid or spent" },
          400,
        );
      }
      refreshTokens.delete(refreshToken);
      const orgId = typeof body?.organization_id === "string" ? body.organization_id : undefined;
      if (orgId !== undefined && !hasMembership(orgId, userId)) {
        return c.json(
          {
            error: "invalid_grant",
            error_description: "User is not a member of the requested organization",
          },
          400,
        );
      }
      return c.json(await issueTokenPair(userId, orgId, binding.sessionId));
    }

    return c.json(
      { error: "unsupported_grant_type", error_description: `Unsupported grant: ${grantType}` },
      400,
    );
  });

  app.post("/user_management/sessions/revoke", async (c) => {
    if (failSessionRevocation) {
      failSessionRevocation = false;
      return c.json({ error: "unavailable" }, 503);
    }
    if (c.req.header("authorization") !== `Bearer ${apiKey}`)
      return c.json({ error: "unauthorized" }, 401);
    const body = (await c.req.json()) as { session_id?: string };
    if (!body.session_id) return c.json({ error: "invalid_request" }, 400);
    revokedSessions.add(body.session_id);
    return c.body(null, 204);
  });

  app.post("/user_management/magic_auth", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const email = typeof body?.email === "string" ? body.email : "";
    if (!email) return c.json({ message: "email is required" }, 422);
    const domain = email.split("@")[1] ?? "";
    if (ssoRequiredDomains.has(domain)) {
      return c.json(
        {
          error: "sso_required",
          error_description: "User must authenticate using one of the matching connections.",
        },
        400,
      );
    }
    const code = mintVerificationCode();
    const expiresAtMs = Date.now() + MAGIC_AUTH_TTL_MS;
    magicAuths.set(email, { code, expiresAtMs });
    options.onMagicAuth?.(email, code);
    return c.json(
      {
        object: "magic_auth",
        id: `magic_auth_fake_${randomUUID()}`,
        user_id: [...users.values()].find((user) => user.email === email)?.id ?? null,
        email,
        expires_at: new Date(expiresAtMs).toISOString(),
        code,
      },
      201,
    );
  });

  app.get("/user_management/users/:id", (c) => {
    const user = users.get(c.req.param("id"));
    if (!user) return c.json({ message: "User not found" }, 404);
    return c.json(user);
  });

  app.delete("/user_management/users/:id", (c) => {
    const id = c.req.param("id");
    if (!users.delete(id)) return c.json({ message: "User not found" }, 404);
    for (let index = memberships.length - 1; index >= 0; index--)
      if (memberships[index]!.userId === id) memberships.splice(index, 1);
    return c.body(null, 204);
  });

  app.get("/user_management/organization_memberships", (c) => {
    const userId = c.req.query("user_id");
    const orgId = c.req.query("organization_id");
    const after = c.req.query("after");
    const limitParam = Number.parseInt(c.req.query("limit") ?? "", 10);
    const limit = Number.isInteger(limitParam) && limitParam > 0 ? limitParam : 100;
    const matching = memberships.filter(
      (entry) =>
        (userId === undefined || entry.userId === userId) &&
        (orgId === undefined || entry.orgId === orgId),
    );
    const start = after
      ? Math.max(
          0,
          matching.findIndex((entry) => `om_fake_${entry.orgId}_${entry.userId}` === after) + 1,
        )
      : 0;
    const page = matching.slice(start, start + limit);
    const data = page.map((entry) => ({
      object: "organization_membership",
      id: `om_fake_${entry.orgId}_${entry.userId}`,
      user_id: entry.userId,
      organization_id: entry.orgId,
      organization_name: organizations.get(entry.orgId)?.name ?? null,
      status: "active",
    }));
    const next = start + page.length < matching.length ? (data.at(-1)?.id ?? null) : null;
    return c.json({ object: "list", data, list_metadata: { before: null, after: next } });
  });

  app.post("/organizations", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const name = typeof body?.name === "string" ? body.name : "";
    if (!name) return c.json({ message: "name is required" }, 422);
    const organization = addOrganization({ name });
    return c.json({ object: "organization", ...organization }, 201);
  });

  app.put("/organizations/:id", async (c) => {
    const organization = organizations.get(c.req.param("id"));
    if (!organization) return c.json({ message: "Organization not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const name = typeof body?.name === "string" ? body.name : "";
    if (!name) return c.json({ message: "name is required" }, 422);
    const updated = { ...organization, name };
    organizations.set(updated.id, updated);
    return c.json({ object: "organization", ...updated });
  });

  app.post("/user_management/organization_memberships", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const orgId = typeof body?.organization_id === "string" ? body.organization_id : "";
    const userId = typeof body?.user_id === "string" ? body.user_id : "";
    if (!orgId || !userId) {
      return c.json({ message: "organization_id and user_id are required" }, 422);
    }
    if (hasMembership(orgId, userId)) {
      return c.json({ code: "entity_already_exists", message: "Membership already exists" }, 409);
    }
    addMembership(orgId, userId);
    return c.json(
      {
        object: "organization_membership",
        id: `om_fake_${orgId}_${userId}`,
        user_id: userId,
        organization_id: orgId,
        organization_name: organizations.get(orgId)?.name ?? null,
        status: "active",
      },
      201,
    );
  });

  // Dev identity accepts test accounts, so it must never listen outside loopback.
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: options.port ?? 0 });
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fake WorkOS server failed to bind a port");
  }
  origin = `http://127.0.0.1:${address.port}`;
  issuer = `${origin}/user_management/${environmentClientId(clientId)}`;

  return {
    origin,
    clientId,
    apiKey,
    issuer,
    requests,
    failNextSessionRevocation: () => {
      failSessionRevocation = true;
    },
    holdNext(method, path) {
      let arrive!: () => void;
      let release!: () => void;
      const arrived = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      holds.push({ method, path, arrive, released });
      return { arrived, release };
    },
    addUser,
    addOrganization,
    addMembership,
    signAccessToken,

    currentMagicAuth(email) {
      const live = magicAuths.get(email);
      return live
        ? { code: live.code, expiresAt: new Date(live.expiresAtMs).toISOString() }
        : undefined;
    },

    expireMagicAuth(email) {
      const live = magicAuths.get(email);
      if (live) magicAuths.set(email, { ...live, expiresAtMs: Date.now() - 1 });
    },

    removeMembership(orgId, userId) {
      const index = memberships.findIndex(
        (entry) => entry.orgId === orgId && entry.userId === userId,
      );
      if (index >= 0) memberships.splice(index, 1);
    },

    config(overrides = {}) {
      return {
        identityProvider: "workos",
        databaseUrl: "postgres://unused",
        baseUrl: "http://localhost:8788",
        apiPublicUrl: "http://localhost:8788/api/v1",
        apiSigningKey: Buffer.alloc(32, 1).toString("base64url"),
        port: 8788,
        trustedProxyHops: 1,
        workosApiKey: apiKey,
        workosClientId: clientId,
        workosApiUrl: origin,
        ...overrides,
      };
    },

    issueAuthorizationCode,

    requireOrganizationSelectionOnNextAuthenticate() {
      organizationSelectionNext = true;
    },

    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
