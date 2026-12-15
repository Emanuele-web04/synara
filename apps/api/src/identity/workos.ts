import type { AccountSsoProvider } from "@synara/contracts";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { WorkosApiConfig } from "../config";
import {
  IdentityAuthError,
  IdentityProviderError,
  RefreshRejectedError,
  type AccountIdentityVerifier,
  type AuthFailureReason,
  type AuthRequestContext,
  type AuthTokens,
  type EnvironmentGrantIssuer,
  type IdentityUser,
  type OrganizationRef,
  type RefreshedTokens,
} from "./interfaces";
import {
  ensurePersonalOrg,
  invalidateOrgCacheForOrganization,
  listUserOrganizations,
} from "./orgProvisioning";
import { isAccessTokenAgeAcceptable } from "./sessionRevocationWindow";

type WorkosUserResponse = {
  id: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  profile_picture_url?: string | null;
};

/** WorkOS serves this per client id; iss is scoped to the environment's client id, which differs from the app's for non-default AuthKit apps. */
type OidcMetadata = {
  issuer?: unknown;
  jwks_uri?: unknown;
};

/** Without a timeout a stalled connection leaves the memoized promise pending forever, as the cache is only evicted on rejection. */
const DISCOVERY_TIMEOUT_MS = 10_000;

/**
 * Without a deadline a stalled connection would pin the request forever;
 * timeouts become a retryable 504 provider fault, never a credential refusal.
 */
export const WORKOS_REQUEST_TIMEOUT_MS = 15_000;

/** Grants spend a single-use credential: aborting one the provider completes leaves the user with a consumed code and an error. */
export const WORKOS_GRANT_TIMEOUT_MS = 45_000;

// WorkOS returns the same rotated pair for a replay within 30 s and 429s on contention; https://workos.com/docs/authkit/session-resilience
const REFRESH_REPLAY_BUDGET_MS = 25_000;
const REFRESH_ATTEMPT_MS = 10_000;
/** Backoff 250ms doubling to 4s with ±20% jitter; the cap keeps a down or rate-limited provider to about eight calls per refresh. */
const REFRESH_RETRY_BASE_MS = 250;
const REFRESH_RETRY_MAX_MS = 4_000;
const REFRESH_MIN_ATTEMPT_MS = 500;

function isRetryableRefreshFailure(error: unknown): boolean {
  return (
    error instanceof IdentityProviderError &&
    (error.status === 408 || error.status === 429 || (error.status >= 500 && error.status < 600))
  );
}

function isAbortTimeout(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function discoveryUrl(config: WorkosApiConfig): string {
  return `${config.workosApiUrl}/user_management/${encodeURIComponent(config.workosClientId)}/.well-known/openid-configuration`;
}

type VerificationKeys = {
  issuer: string;
  jwks: JWTVerifyGetKey;
};

type WorkosMembershipWire = {
  organization_id?: unknown;
  organization_name?: unknown;
};

type WorkosMembershipListWire = {
  data?: unknown;
  list_metadata?: unknown;
};

type WorkosOrganizationWire = {
  id?: unknown;
  name?: unknown;
};

/** How many memberships one listing request asks for. WorkOS caps it at 100. */
const MEMBERSHIP_PAGE_LIMIT = 100;

/** A malformed row fails the request: a partial list narrows access and an empty one provisions a duplicate personal org. */
function toOrganization(entry: unknown): OrganizationRef {
  if (typeof entry !== "object" || entry === null) {
    throw new IdentityProviderError(
      502,
      "WorkOS returned a membership entry that is not an object",
    );
  }
  const { organization_id: orgId, organization_name: orgName } = entry as WorkosMembershipWire;
  if (typeof orgId !== "string" || orgId.length === 0) {
    throw new IdentityProviderError(502, "WorkOS returned a membership with no organization id");
  }
  return {
    orgId,
    orgName: typeof orgName === "string" && orgName.trim().length > 0 ? orgName : orgId,
  };
}

function contextFields(context: AuthRequestContext | undefined): Record<string, string> {
  return {
    ...(context?.ipAddress ? { ip_address: context.ipAddress } : {}),
    ...(context?.userAgent ? { user_agent: context.userAgent } : {}),
  };
}

/** For logging only: free-form provider strings could echo a submitted secret, so logs carry labels from this allowlist, never the raw field. */
const LOGGABLE_REFUSAL_SPELLINGS: ReadonlySet<string> = new Set([
  "email_verification_required",
  "sso_required",
  "organization_authentication_methods_required",
  "organization_selection_required",
  "invalid_one_time_code",
  "invalid_code",
  "invalid_credentials",
  "invalid_grant",
  "invalid_client",
  "invalid_request",
  "unsupported_grant_type",
  "one_time_code_expired",
  "magic_auth_expired",
  "email_verification_code_incorrect",
  "email_verification_code_expired",
  "pending_authentication_token_expired",
  "invalid_pending_authentication_token",
  "authorization_pending",
  "slow_down",
  "expired_token",
  "access_denied",
]);

function loggableRefusalLabel(value: unknown): string {
  if (typeof value !== "string") return "-";
  return LOGGABLE_REFUSAL_SPELLINGS.has(value) ? value : "unrecognized";
}

function fullName(user: WorkosUserResponse): string | undefined {
  const parts = [user.first_name, user.last_name].filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0,
  );
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/**
 * WorkOS puts the reason in code or error inconsistently, so check both;
 * invalid_grant and invalid_credentials mean the emailed code was refused.
 */
export function classifyMagicAuthFailure(raw: unknown): AuthFailureReason | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const body = raw as Record<string, unknown>;
  const code = typeof body.code === "string" ? body.code : undefined;
  const error = typeof body.error === "string" ? body.error : undefined;

  // Magic Auth implicitly verifies the email, so this challenge should never arrive; if it does it surfaces as a terse dead-end.
  if (code === "email_verification_required") return "email_verification_required";
  if (error === "sso_required" || code === "sso_required") return "sso_required";
  if (error === "organization_authentication_methods_required") return "sso_required";
  if (error === "organization_selection_required" || code === "organization_selection_required") {
    return "organization_selection_required";
  }
  if (code === "invalid_one_time_code" || code === "invalid_code") {
    return "invalid_verification_code";
  }
  if (error === "invalid_grant" || code === "invalid_credentials") {
    return "invalid_verification_code";
  }
  if (code === "one_time_code_expired" || code === "magic_auth_expired") {
    return "verification_expired";
  }
  return undefined;
}

const WORKOS_AUTHORIZE_PROVIDERS: Record<AccountSsoProvider, string> = {
  google: "GoogleOAuth",
  apple: "AppleOAuth",
  github: "GitHubOAuth",
};

export function classifyAuthorizationCodeFailure(raw: unknown): AuthFailureReason | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const body = raw as Record<string, unknown>;
  const code = typeof body.code === "string" ? body.code : undefined;
  const error = typeof body.error === "string" ? body.error : undefined;

  if (code === "email_verification_required") return "email_verification_required";
  if (error === "organization_selection_required" || code === "organization_selection_required") {
    return "organization_selection_required";
  }
  if (error === "invalid_grant" || code === "invalid_grant") return "verification_expired";
  return undefined;
}

/** Decoded rather than cast so a shape change fails loudly instead of persisting undefined as an access token. */
function toAuthTokens(raw: unknown): AuthTokens {
  if (typeof raw !== "object" || raw === null) {
    throw new IdentityProviderError(502, "WorkOS authenticate returned a non-object body");
  }
  const body = raw as Record<string, unknown>;
  const accessToken = body.access_token;
  const refreshToken = body.refresh_token;
  if (typeof accessToken !== "string" || typeof refreshToken !== "string") {
    throw new IdentityProviderError(502, "WorkOS authenticate returned no token pair");
  }
  const user = (body.user ?? {}) as WorkosUserResponse;
  if (typeof user.id !== "string" || typeof user.email !== "string") {
    throw new IdentityProviderError(502, "WorkOS authenticate returned no user");
  }
  const name = fullName(user);
  return {
    accessToken,
    refreshToken,
    user: {
      id: user.id,
      email: user.email,
      ...(name ? { name } : {}),
      ...(user.profile_picture_url ? { avatarUrl: user.profile_picture_url } : {}),
    },
  };
}

export type WorkosOrganizationsApi = {
  listUserOrganizationMemberships(userId: string): Promise<OrganizationRef[]>;
  createOrganization(name: string): Promise<OrganizationRef>;
  createOrganizationMembership(orgId: string, userId: string): Promise<void>;
};

export function createWorkosIdentityProvider(config: WorkosApiConfig): {
  verifier: AccountIdentityVerifier;
  grants: EnvironmentGrantIssuer;
  organizations: WorkosOrganizationsApi;
} {
  const usersToWorkos = new Map(Object.entries(config.workosIdentityMap?.users ?? {}));
  const orgsToWorkos = new Map(Object.entries(config.workosIdentityMap?.organizations ?? {}));
  const usersToSynara = new Map(
    [...usersToWorkos].map(([previous, current]) => [current, previous]),
  );
  const orgsToSynara = new Map([...orgsToWorkos].map(([previous, current]) => [current, previous]));
  const workosUser = (id: string) => usersToWorkos.get(id) ?? id;
  const workosOrg = (id: string) => orgsToWorkos.get(id) ?? id;
  const synaraUser = (id: string) => usersToSynara.get(id) ?? id;
  const synaraOrg = (id: string) => orgsToSynara.get(id) ?? id;
  const synaraTokens = (raw: unknown): AuthTokens => {
    const tokens = toAuthTokens(raw);
    return { ...tokens, user: { ...tokens.user, id: synaraUser(tokens.user.id) } };
  };
  /**
   * The promise is cached so concurrent first requests share one discovery fetch;
   * a failed attempt is dropped so an outage does not poison the process.
   */
  let verificationKeys: Promise<VerificationKeys> | undefined;

  async function discoverVerificationKeys(): Promise<VerificationKeys> {
    if (config.workosIssuer && config.workosJwksUrl) {
      return {
        issuer: config.workosIssuer,
        jwks: createRemoteJWKSet(new URL(config.workosJwksUrl)),
      };
    }

    const url = discoveryUrl(config);
    let metadata: OidcMetadata;
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`responded ${response.status}`);
      }
      metadata = (await response.json()) as OidcMetadata;
    } catch (cause) {
      throw new Error(
        `Could not load WorkOS OIDC metadata from ${url}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }

    const issuer = config.workosIssuer ?? metadata.issuer;
    const jwksUrl = config.workosJwksUrl ?? metadata.jwks_uri;
    // Without a trusted issuer verification would accept tokens from any tenancy sharing the JWKS, so an unusable document is fatal.
    if (typeof issuer !== "string" || typeof jwksUrl !== "string") {
      throw new Error(
        `WorkOS OIDC metadata from ${url} is missing issuer or jwks_uri; set WORKOS_ISSUER and WORKOS_JWKS_URL to override`,
      );
    }
    return { issuer, jwks: createRemoteJWKSet(new URL(jwksUrl)) };
  }

  function resolveVerificationKeys(): Promise<VerificationKeys> {
    if (!verificationKeys) {
      const pending = discoverVerificationKeys();
      verificationKeys = pending;
      pending.catch(() => {
        if (verificationKeys === pending) verificationKeys = undefined;
      });
    }
    return verificationKeys;
  }

  const requestTimeoutMs = config.workosRequestTimeoutMs ?? WORKOS_REQUEST_TIMEOUT_MS;
  const grantTimeoutMs = config.workosGrantTimeoutMs ?? WORKOS_GRANT_TIMEOUT_MS;

  /**
   * A stalled connection must fail this call with a retryable 504 naming only the path,
   * since request fields on credential paths include the secret.
   */
  async function fetchWithDeadline(
    url: string,
    path: string,
    init: RequestInit,
    timeoutMs: number = requestTimeoutMs,
  ): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      if (isAbortTimeout(error)) {
        throw new IdentityProviderError(504, `WorkOS ${path} timed out`);
      }
      throw error;
    }
  }

  async function exchangeRefreshToken(
    init: RequestInit,
    timeoutMs: number,
  ): Promise<RefreshedTokens> {
    const path = "/user_management/authenticate";
    try {
      const response = await fetchWithDeadline(
        `${config.workosApiUrl}${path}`,
        path,
        init,
        timeoutMs,
      );
      if (response.ok) {
        const raw: unknown = await response.json();
        const tokens = synaraTokens(raw);
        const echoed = (raw as Record<string, unknown>).organization_id;
        return {
          ...tokens,
          ...(typeof echoed === "string" && echoed.length > 0
            ? { organizationId: synaraOrg(echoed) }
            : {}),
        };
      }

      if (response.status === 400) {
        const raw: unknown = await response.json().catch(() => null);
        if (
          typeof raw === "object" &&
          raw !== null &&
          "error" in raw &&
          raw.error === "invalid_grant"
        )
          throw new RefreshRejectedError();
      } else {
        void response.body?.cancel().catch(() => {});
      }
      console.error(`[api] WorkOS refresh grant failed upstream: status=${response.status}`);
      throw new IdentityProviderError(
        response.status,
        `WorkOS refresh grant failed with ${response.status}`,
      );
    } catch (error) {
      if (isAbortTimeout(error)) throw new IdentityProviderError(504, `WorkOS ${path} timed out`);
      if (error instanceof TypeError)
        throw new IdentityProviderError(502, "WorkOS refresh response was interrupted");
      if (error instanceof SyntaxError) throw new Error("WorkOS returned invalid refresh data");
      throw error;
    }
  }

  async function workosFetch(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetchWithDeadline(`${config.workosApiUrl}${path}`, path, {
      ...init,
      headers: {
        ...init?.headers,
        authorization: `Bearer ${config.workosApiKey}`,
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new IdentityProviderError(
        response.status,
        `WorkOS ${path} failed with ${response.status}${body ? `: ${body}` : ""}`,
      );
    }
    return response.json();
  }

  /** Not workosFetch: it puts the upstream body in the error message and WorkOS echoes offending fields, so a mistyped code could reach a log. */
  async function sensitiveFetch(
    path: string,
    body: Record<string, string>,
    classify: (raw: unknown) => AuthFailureReason | undefined,
    timeoutMs?: number,
  ): Promise<unknown> {
    const response = await fetchWithDeadline(
      `${config.workosApiUrl}${path}`,
      path,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.workosApiKey}`,
        },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );

    if (response.ok) return response.json();

    const raw = await response.json().catch(() => null);
    const failure = classify(raw);
    if (failure) throw new IdentityAuthError(failure);
    // Log status plus allowlisted labels only: on a credential route upstream could echo the submitted secret into the code fields.
    const refusal = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    console.error(
      `[api] unclassified WorkOS auth failure: status=${response.status}` +
        ` code=${loggableRefusalLabel(refusal.code)}` +
        ` error=${loggableRefusalLabel(refusal.error)}`,
    );
    throw new IdentityProviderError(
      response.status,
      `WorkOS ${path} failed with ${response.status}`,
    );
  }

  async function listUserOrganizationMemberships(userId: string): Promise<OrganizationRef[]> {
    const memberships: OrganizationRef[] = [];
    let after: string | undefined;
    const seenCursors = new Set<string>();
    do {
      const response = (await workosFetch(
        `/user_management/organization_memberships?user_id=${encodeURIComponent(workosUser(userId))}&limit=${MEMBERSHIP_PAGE_LIMIT}${after ? `&after=${encodeURIComponent(after)}` : ""}`,
      )) as WorkosMembershipListWire;
      if (!Array.isArray(response.data)) {
        throw new IdentityProviderError(502, "WorkOS membership listing returned no data array");
      }
      memberships.push(
        ...response.data.map((entry) => {
          const organization = toOrganization(entry);
          return { ...organization, orgId: synaraOrg(organization.orgId) };
        }),
      );
      const metadata = response.list_metadata;
      if (typeof metadata !== "object" || metadata === null) {
        throw new IdentityProviderError(502, "WorkOS membership listing returned no metadata");
      }
      const next = (metadata as { after?: unknown }).after;
      if (next !== null && next !== undefined && typeof next !== "string") {
        throw new IdentityProviderError(502, "WorkOS membership listing returned a bad cursor");
      }
      after = typeof next === "string" && next.length > 0 ? next : undefined;
      if (after && seenCursors.has(after)) {
        throw new IdentityProviderError(502, "WorkOS membership listing repeated a cursor");
      }
      if (after) seenCursors.add(after);
    } while (after);
    return memberships;
  }

  // Organizations live on the top-level Organizations API, not under
  // /user_management — the one endpoint here that breaks that pattern.
  async function createOrganization(name: string): Promise<OrganizationRef> {
    const response = (await workosFetch("/organizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    })) as WorkosOrganizationWire;
    if (typeof response.id !== "string" || response.id.length === 0) {
      throw new Error("WorkOS organization creation returned no id");
    }
    return {
      orgId: response.id,
      orgName: typeof response.name === "string" && response.name ? response.name : name,
    };
  }

  async function createOrganizationMembership(orgId: string, userId: string): Promise<void> {
    await workosFetch("/user_management/organization_memberships", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organization_id: workosOrg(orgId), user_id: workosUser(userId) }),
    });
  }

  const verifier: AccountIdentityVerifier = {
    async revokeSession(sessionId) {
      const response = await fetchWithDeadline(
        `${config.workosApiUrl}/user_management/sessions/revoke`,
        "/user_management/sessions/revoke",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${config.workosApiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ session_id: sessionId }),
        },
      );
      if (!response.ok) {
        throw new IdentityProviderError(response.status, "Account session revocation failed");
      }
    },

    async verifyAccessToken(token) {
      const { issuer, jwks } = await resolveVerificationKeys().catch(() => {
        throw new IdentityProviderError(503, "Account verification keys are unavailable");
      });
      const verifiedKey: JWTVerifyGetKey = async (...args) => {
        try {
          return await jwks(...args);
        } catch (error) {
          // A failed key service says nothing about the caller's credentials, unlike an unknown or ambiguous key or algorithm.
          if (
            error instanceof joseErrors.JWKSNoMatchingKey ||
            error instanceof joseErrors.JWKSMultipleMatchingKeys ||
            error instanceof joseErrors.JOSENotSupported
          )
            throw error;
          throw new IdentityProviderError(503, "Account verification keys are unavailable");
        }
      };
      const { payload } = await jwtVerify(token, verifiedKey, { issuer });
      const { sub, sid, org_id: orgId, client_id: clientId } = payload;
      // One WorkOS environment shares issuer and JWKS across AuthKit apps, so client_id is the only claim showing the token was meant for us.
      if (clientId !== config.workosClientId) {
        throw new Error("Access token was not issued for this application");
      }
      if (typeof sub !== "string" || typeof sid !== "string") {
        throw new Error("Access token is missing the sub or sid claim");
      }
      // The fence is only sound if no earlier token still verifies;
      // token lifetime is a provider setting, so bound the age here instead of trusting exp.
      if (!isAccessTokenAgeAcceptable(payload.iat)) {
        throw new Error("Access token is older than the accepted age");
      }
      // `org_id` is genuinely optional — a device-grant token has none — so its
      // absence is a routing fact for the caller, not a verification failure.
      return {
        userId: synaraUser(sub),
        sessionId: sid,
        ...(typeof orgId === "string" ? { orgId: synaraOrg(orgId) } : {}),
      };
    },

    async getUser(userId) {
      const user = (await workosFetch(
        `/user_management/users/${encodeURIComponent(workosUser(userId))}`,
      )) as WorkosUserResponse;
      const name = fullName(user);
      return {
        id: synaraUser(user.id),
        email: user.email,
        ...(name ? { name } : {}),
        ...(user.profile_picture_url ? { avatarUrl: user.profile_picture_url } : {}),
      } satisfies IdentityUser;
    },

    async deleteUser(userId) {
      // Use the operator-approved identity map, never email matching. DELETE
      // is idempotent after an uncertain response or a restarted erasure job.
      const response = await fetchWithDeadline(
        `${config.workosApiUrl}/user_management/users/${encodeURIComponent(workosUser(userId))}`,
        "/user_management/users/:id",
        { method: "DELETE", headers: { authorization: `Bearer ${config.workosApiKey}` } },
      );
      if (!response.ok && response.status !== 404)
        throw new IdentityProviderError(response.status, "Identity deletion is pending");
    },

    async refreshTokens({ refreshToken, organizationId, context }) {
      const request: RequestInit = {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.workosApiKey}`,
        },
        body: JSON.stringify({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: config.workosClientId,
          client_secret: config.workosApiKey,
          ...(organizationId ? { organization_id: workosOrg(organizationId) } : {}),
          ...contextFields(context),
        }),
      };
      const budget = Math.min(grantTimeoutMs, REFRESH_REPLAY_BUDGET_MS);
      const deadline = performance.now() + budget;
      let attemptMs = Math.min(budget, REFRESH_ATTEMPT_MS);
      for (let attempt = 1; ; attempt++) {
        try {
          return await exchangeRefreshToken(request, attemptMs);
        } catch (error) {
          if (!isRetryableRefreshFailure(error)) throw error;
          const delay =
            Math.min(REFRESH_RETRY_MAX_MS, REFRESH_RETRY_BASE_MS * 2 ** (attempt - 1)) *
            (0.8 + 0.4 * Math.random());
          if (deadline - performance.now() - delay < REFRESH_MIN_ATTEMPT_MS) throw error;
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
          const remaining = Math.floor(deadline - performance.now());
          if (remaining <= 0) throw error;
          attemptMs = Math.min(remaining, REFRESH_ATTEMPT_MS);
        }
      }
    },

    async createOtpChallenge({ email }) {
      // The response contains the emailed code: only the address echo and expiry leave this function, and the raw body is never logged.
      const raw = await sensitiveFetch(
        "/user_management/magic_auth",
        { email },
        classifyMagicAuthFailure,
      );
      if (typeof raw !== "object" || raw === null) {
        throw new IdentityProviderError(502, "WorkOS magic auth returned a non-object body");
      }
      const body = raw as Record<string, unknown>;
      if (typeof body.email !== "string" || body.email.length === 0) {
        throw new IdentityProviderError(502, "WorkOS magic auth named no email");
      }
      if (typeof body.expires_at !== "string" || body.expires_at.length === 0) {
        throw new IdentityProviderError(502, "WorkOS magic auth named no expiry");
      }
      return { email: body.email, expiresAt: body.expires_at };
    },

    async authenticateWithOtp({ email, code, context }) {
      const raw = await sensitiveFetch(
        "/user_management/authenticate",
        {
          grant_type: "urn:workos:oauth:grant-type:magic-auth:code",
          code,
          email,
          client_id: config.workosClientId,
          client_secret: config.workosApiKey,
          ...contextFields(context),
        },
        classifyMagicAuthFailure,
        grantTimeoutMs,
      );
      return synaraTokens(raw);
    },

    buildAuthorizeUrl({ provider, redirectUri, codeChallenge, state }) {
      const params = new URLSearchParams({
        client_id: config.workosClientId,
        redirect_uri: redirectUri,
        response_type: "code",
        provider: WORKOS_AUTHORIZE_PROVIDERS[provider],
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state,
      });
      return `${config.workosApiUrl}/user_management/authorize?${params.toString()}`;
    },

    async exchangeAuthorizationCode({ code, codeVerifier, context }) {
      const raw = await sensitiveFetch(
        "/user_management/authenticate",
        {
          grant_type: "authorization_code",
          code,
          code_verifier: codeVerifier,
          client_id: config.workosClientId,
          client_secret: config.workosApiKey,
          ...contextFields(context),
        },
        classifyAuthorizationCodeFailure,
        grantTimeoutMs,
      );
      return synaraTokens(raw);
    },

    describeInstanceAuth() {
      return {
        authMode: "workos",
        clientId: config.workosClientId,
        workosApiUrl: config.workosApiUrl,
      };
    },
  };

  const grants: EnvironmentGrantIssuer = {
    async resolveEnvironmentScope(session, email, options) {
      const memberships = await ensurePersonalOrg(
        { listUserOrganizationMemberships, createOrganization, createOrganizationMembership },
        session.userId,
        options?.freshMembership
          ? email
          : async () => (await verifier.getUser(session.userId)).email,
        options?.freshMembership ? { fresh: true } : undefined,
      );
      if (!session.orgId) {
        return { kind: "selection_required", why: "unscoped", organizations: memberships };
      }
      const active = memberships.find((membership) => membership.orgId === session.orgId);
      if (!active) {
        return { kind: "selection_required", why: "not_a_member", organizations: memberships };
      }
      return { kind: "scoped", organization: active };
    },

    async countOrganizationMembers(orgId, atLeast) {
      const response = (await workosFetch(
        `/user_management/organization_memberships?organization_id=${encodeURIComponent(workosOrg(orgId))}&limit=${Math.max(1, atLeast)}`,
      )) as WorkosMembershipListWire;
      if (!Array.isArray(response.data)) {
        throw new IdentityProviderError(
          502,
          "WorkOS organization membership listing returned no data array",
        );
      }
      return response.data.length;
    },

    async renameOrganization(orgId, name) {
      const response = (await workosFetch(
        `/organizations/${encodeURIComponent(workosOrg(orgId))}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name }),
        },
      )) as WorkosOrganizationWire;
      if (typeof response.id !== "string" || response.id.length === 0) {
        throw new IdentityProviderError(502, "WorkOS organization update returned no id");
      }
      invalidateOrgCacheForOrganization(orgId);
      return {
        orgId: synaraOrg(response.id),
        orgName: typeof response.name === "string" && response.name ? response.name : name,
      };
    },

    listUserOrganizations(userId, options) {
      return listUserOrganizations(
        { listUserOrganizationMemberships, createOrganization, createOrganizationMembership },
        userId,
        options?.freshMembership ? { fresh: true } : undefined,
      );
    },
  };

  return {
    verifier,
    grants,
    organizations: {
      listUserOrganizationMemberships,
      createOrganization,
      createOrganizationMembership,
    },
  };
}
