import type { ArtifactStorage } from "../artifactStorage";
import { registerArtifactRoutes } from "./artifacts";
import { AccountBillingCheckoutRequest, AccountWebCheckoutRequest } from "@synara/contracts";
import { decideRemoteBillingAccess, isProfileBillingEntitled } from "../billing/accessPolicy";
import { BILLING_UNAVAILABLE, BillingError, type BillingService } from "../billing/service";
import {
  RegisterLiveActivity,
  RegisterTurnNotification,
  RemoveTurnNotifications,
  LiveActivityHostSnapshot,
} from "@synara/contracts";
import type { LiveActivityService } from "../liveActivities/service";
import type { AccountActivity } from "../accountActivity";
import { createAccountDeletionService, type AccountDeletionService } from "../accountDeletion";
import { DeleteAccountRequest } from "@synara/contracts";
import {
  SOCIAL_LINK_PLATFORMS,
  normalizeSocialUsername,
  sanitizeSocialLinks,
  type SocialLinks,
} from "@synara/shared/socialLinks";
import { createPairingRendezvous } from "../remote/pairing";
import { markAccessOutcome, type AccessOutcome } from "../remote/accessMetrics";
import { RemotePairingBundle, RedeemRemotePairingCode } from "@synara/contracts";
import type { TunnelCoordinator } from "../remote/tunnels";
import { CloudflareError } from "../remote/cloudflare";
import {
  RemoteTunnelRequest,
  type AccountErrorBody,
  type AccountErrorCode,
  AuthorizeTokenRequest,
  AuthorizeUrlRequest,
  type AuthorizeUrlResponse,
  type AccountMe,
  type AccountProfile,
  type AccountProfileAvatarColor,
  type AccountProfileHandle,
  type AuthTokensResponse,
  type InstanceInfo,
  type ListHostsResponse,
  type ListDevicesResponse,
  type OrganizationRequiredBody,
  type OrganizationSummary,
  type OtpSendResponse,
  OtpAuthenticateRequest,
  OtpSendRequest,
  type PublicProfile,
  type PublicProfileDirectory,
  PushUsageRequest,
  type PushUsageResponse,
  type UsageSummary,
  type UsageSummarySkill,
  RegisterDeviceRequest,
  type RegisterDeviceResponse,
  GrantRequest,
  type GrantResponse,
  BatchGrantRequest,
  type BatchGrantHostResult,
  type BatchGrantResponse,
  type GetHostSecretResponse,
  type GetSyncKeyWrapResponse,
  type HostSecretConflictBody,
  PutHostSecretRequest,
  type PutHostSecretResponse,
  PutSyncKeyWrapRequest,
  type PutSyncKeyWrapResponse,
  LinkCompleteRequest,
  LinkDeviceApproveRequest,
  LinkDeviceTokenRequest,
  LinkStartRequest,
  type HostAuthorizationSnapshot,
  SESSION_CREDENTIAL_MAX_AGE_SECONDS,
  RefreshTokenRequest,
  type RefreshTokenResponse,
  ReplaceHostEndpointsRequest,
  UpdateHostRequest,
  UpdateOrganizationRequest,
  UpdateProfileRequest,
  SaveInboxRecapRequest,
  type SavedInboxRecap,
  type ListSavedInboxRecapsResponse,
} from "@synara/contracts";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { unionAll } from "drizzle-orm/pg-core";
import { Schema } from "effect";
import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { createHash, timingSafeEqual } from "node:crypto";
import type { AvatarStorage } from "../avatarStorage";
import {
  clientIp,
  DEFAULT_TRUSTED_PROXY_HOPS,
  sanitizeForwardableIp,
  sanitizeForwardableUserAgent,
} from "../clientIp";
import { publicPeakDay, readUsageStats } from "../usageStats";
import type * as schema from "../db/schema";
import {
  deviceRevocationDeliveries,
  devices as deviceRows,
  hosts as hostRows,
  inboxRecaps,
  profiles,
  revocationEvents,
  usageModelStats,
  usageSkillStats,
} from "../db/schema";
import { isUniqueViolation, toAccountHost } from "../identity/hostRecords";
import {
  IdentityAuthError,
  IdentityProviderError,
  RefreshRejectedError,
  type AccountIdentityVerifier,
  type AuthFailureReason,
  type AuthTokens,
  type EnvironmentGrantIssuer,
  HostAuthDomainError,
  type DeviceRegistry,
  type HostGrantIssuer,
  type HostKeyRegistry,
  type HostSecretStore,
  type IdentityUser,
  type OrganizationRef,
} from "../identity/interfaces";
import type { ApiSigningService } from "../identity/signing";
import { hostRecordFromRow, isHostProofAuthorization } from "../identity/hostKeyRegistry";
import { deleteHostSecretRows } from "../identity/hostSecretStore";
import { writeRevocationEvents } from "../identity/revocationLog";
import { getCachedUser, invalidateUserCache, type UserCacheDeps } from "../identity/userCache";
import { createRateLimiter } from "../rateLimit";
import packageJson from "../../package.json" with { type: "json" };

const API_VERSION: string = packageJson.version;

export const AUTHORIZE_RATE_LIMIT_PER_MINUTE = 10;

export const OTP_AUTHENTICATE_RATE_LIMIT_PER_MINUTE = 5;

export const OTP_SEND_RATE_LIMIT_PER_MINUTE = 2;

export const PER_EMAIL_SEND_RATE_LIMIT_PER_HOUR = 10;

export const REFRESH_RATE_LIMIT_PER_MINUTE = 10;

export const USAGE_PUSH_RATE_LIMIT_PER_MINUTE = 30;

export const PUBLIC_PROFILE_RATE_LIMIT_PER_MINUTE = 60;

/** The sitemap protocol allows 50,000 URLs per file. */
const PUBLIC_PROFILE_DIRECTORY_LIMIT = 50_000;
export const LINK_DEVICE_RATE_LIMIT_PER_MINUTE = 10;
export const LINK_APPROVE_RATE_LIMIT_PER_MINUTE = 10;
export const GRANT_RATE_LIMIT_PER_MINUTE = 60;
export const DEVICE_MUTATION_RATE_LIMIT_PER_MINUTE = 10;
/** A recovery aid for missed push events, not the primary channel; the bound keeps revocation bursts from bloating every host's poll. */
const REVOKED_DEVICE_SNAPSHOT_LIMIT = 100;

export const HOST_SECRET_WRITE_RATE_LIMIT_PER_MINUTE = 30;

/** Avatars render at most ~128px and a 512x512 WebP is well under 100KB; 300KB keeps a hostile client's repeated uploads bounded. */
export const AVATAR_MAX_BYTES = 300 * 1024;

const AVATAR_CONTENT_TYPES: Record<string, string> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/png": "png",
};

/** The profiles app caches public-profile responses (old avatarUrl included) for 15s, so an immediate delete breaks images; 60s is past that. */
export const AVATAR_DELETE_DELAY_MS = 60_000;

function secretHeaderMatches(expected: string, presented: string | undefined): boolean {
  if (!presented) return false;
  const expectedBytes = Buffer.from(expected);
  const presentedBytes = Buffer.from(presented);
  return (
    expectedBytes.length === presentedBytes.length && timingSafeEqual(expectedBytes, presentedBytes)
  );
}

type ProfileRow = typeof profiles.$inferSelect;

function errorResponse(
  c: Context,
  status: ContentfulStatusCode,
  error: AccountErrorCode,
  message: string,
  outcome: AccessOutcome = error,
) {
  const body: AccountErrorBody = { error, message };
  markAccessOutcome(c, outcome);
  return c.json(body, status);
}

function membershipFailure(c: Context, error: unknown) {
  const outcome =
    error instanceof IdentityProviderError && error.status === 429
      ? "identity_rate_limited"
      : "identity_unavailable";
  console.error("[api] membership lookup failed", outcome);
  return errorResponse(c, 502, "internal_error", "Identity provider is unavailable", outcome);
}

// Sign-in routes supply a fixed message because schema errors can quote codes and tokens.
async function readRequestBody<T>(
  c: Context,
  schema: Schema.Decoder<T>,
  invalidMessage?: string,
): Promise<T | Response> {
  const json: unknown = await c.req.json().catch(() => null);
  if (json === null) return errorResponse(c, 400, "validation_failed", "Invalid JSON body");

  try {
    return Schema.decodeUnknownSync(schema)(json);
  } catch (error) {
    return errorResponse(
      c,
      400,
      "validation_failed",
      invalidMessage ?? (error instanceof Error ? error.message : String(error)),
    );
  }
}

function profileThemeAccent(row: ProfileRow): AccountProfile["themeAccent"] {
  return row.themeAccentLight !== null && row.themeAccentDark !== null
    ? { light: row.themeAccentLight, dark: row.themeAccentDark }
    : null;
}

function storedSocialLinks(value: unknown): SocialLinks | null {
  const links = sanitizeSocialLinks(value);
  return Object.keys(links).length > 0 ? links : null;
}

function normalizeProfileSocialLinks(json: unknown): unknown {
  if (typeof json !== "object" || json === null || !("socialLinks" in json)) return json;
  const value = json.socialLinks;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return json;
  const links = { ...value } as Record<string, unknown>;
  for (const platform of SOCIAL_LINK_PLATFORMS) {
    const input = links[platform];
    if (input === undefined || input === null) continue;
    const username = typeof input === "string" ? normalizeSocialUsername(platform, input) : null;
    if (username === null) throw new Error(`Invalid ${platform} social username`);
    links[platform] = username;
  }
  return { ...json, socialLinks: links };
}

function toAccountProfile(row: ProfileRow, avatarUrl: string | null): AccountProfile {
  return {
    handle: row.handle as AccountProfileHandle,
    displayName: row.displayName,
    avatarColor: row.avatarColor as AccountProfileAvatarColor,
    themeAccent: profileThemeAccent(row),
    accentColor: row.accentColor,
    socialLinks: storedSocialLinks(row.socialLinks),
    public: row.public,
    avatarUrl,
    avatarSource: row.avatarSource,
  };
}

/** Postgres raises on a malformed uuid comparison (a 500), so routes check first and answer their own not-found. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function toSavedInboxRecap(row: typeof inboxRecaps.$inferSelect): SavedInboxRecap {
  if (!row.recap) throw new Error("Deleted recaps cannot be serialized");
  return {
    id: row.id,
    sourceHostId: row.sourceHostId,
    sourceHostName: row.sourceHostName,
    day: row.day,
    timezone: row.timezone,
    savedAt: row.savedAt.toISOString(),
    recap: row.recap,
  };
}

function toOrganizationSummary(organization: OrganizationRef): OrganizationSummary {
  return { id: organization.orgId, name: organization.orgName };
}

function emailRateKey(email: string): string {
  return `email:${email.trim().toLowerCase()}`;
}

/** Loopback only: otherwise the authorize URL could deliver a user's authorization code to an attacker-chosen origin. */
export function isLoopbackRedirectUri(redirectUri: string): boolean {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
}

function authTokensBody(auth_: AuthTokens): AuthTokensResponse {
  return {
    accessToken: auth_.accessToken,
    refreshToken: auth_.refreshToken,
    user: {
      id: auth_.user.id,
      email: auth_.user.email,
      ...(auth_.user.name ? { name: auth_.user.name } : {}),
    },
  };
}

export function createV1Routes(deps: {
  accountDeletion?: AccountDeletionService;
  accountActivity?: AccountActivity;
  billing?: BillingService;
  webCheckoutOrigin?: string;
  liveActivities?: LiveActivityService;
  tunnels?: TunnelCoordinator;
  apiIssuer?: string;
  artifactPublicOrigin?: string;
  artifactStorage?: ArtifactStorage;
  remoteTestUserIds?: readonly string[];
  remoteBetaAccessEnabled?: boolean;
  remoteBillingEnforced?: boolean;
  profileBillingEnforced?: boolean;
  verifier: AccountIdentityVerifier;
  grants: EnvironmentGrantIssuer;
  signing: ApiSigningService;
  hostKeys: HostKeyRegistry;
  devices: DeviceRegistry;
  hostGrants: HostGrantIssuer;
  hostSecrets: HostSecretStore;
  accountBaseUrl: string;
  db: NodePgDatabase<typeof schema>;
  avatarStorage?: AvatarStorage;
  trustedProxyHops?: number;
  profileProxySecret?: string;
  scheduleDeferred?: (task: () => Promise<void>, delayMs: number) => void;
}): Hono {
  const {
    verifier,
    grants,
    signing,
    hostKeys,
    devices,
    hostGrants,
    hostSecrets,
    accountBaseUrl,
    db,
    avatarStorage,
  } = deps;
  const trustedProxyHops = deps.trustedProxyHops ?? DEFAULT_TRUSTED_PROXY_HOPS;
  const profileProxySecret = deps.profileProxySecret;
  const accountDeletion =
    deps.accountDeletion ??
    createAccountDeletionService({
      db,
      verifier,
      ...(deps.billing ? { billing: deps.billing } : {}),
      ...(deps.accountActivity ? { accountActivity: deps.accountActivity } : {}),
      ...(avatarStorage ? { avatarStorage } : {}),
    });
  const scheduleDeferred =
    deps.scheduleDeferred ??
    ((task: () => Promise<void>, delayMs: number) => {
      setTimeout(() => void task(), delayMs).unref?.();
    });
  const v1 = new Hono();
  async function requireFreshAltoAccess(
    c: Context,
    userId: string,
    messages: { readonly subscriptionRequired: string; readonly unavailable: string },
  ): Promise<Response | null> {
    let status: Awaited<ReturnType<BillingService["access"]>> | undefined;
    try {
      status = await deps.billing?.access(userId);
    } catch {}
    const decision = decideRemoteBillingAccess({ enforcementEnabled: true, status });
    if (decision.allowed) return null;
    return decision.reason === "subscription_required"
      ? errorResponse(c, 403, "subscription_required", messages.subscriptionRequired)
      : errorResponse(c, 503, "billing_unavailable", messages.unavailable);
  }

  async function requireRemoteAccess(c: Context, userId: string): Promise<Response | null> {
    if (deps.remoteBillingEnforced === true) {
      return requireFreshAltoAccess(c, userId, {
        subscriptionRequired: "Remote access requires an active Synara Alto subscription",
        unavailable: "Remote access verification is temporarily unavailable",
      });
    }
    if (deps.remoteBetaAccessEnabled === true || deps.remoteTestUserIds?.includes(userId) === true)
      return null;
    return errorResponse(
      c,
      403,
      "not_host_owner",
      "Remote test access is not enabled for this account",
    );
  }

  async function profileOwnerEntitled(userId: string): Promise<boolean> {
    if (deps.profileBillingEnforced !== true) return true;
    try {
      const stored = (await deps.billing?.storedAccess(userId)) ?? null;
      return isProfileBillingEntitled({ enforcementEnabled: true, stored });
    } catch {
      return false;
    }
  }

  async function requireProfilePublishAccess(c: Context, userId: string): Promise<Response | null> {
    if (deps.profileBillingEnforced !== true) return null;
    return requireFreshAltoAccess(c, userId, {
      subscriptionRequired: "Public profiles require an active Synara Alto subscription",
      unavailable: "Subscription verification is temporarily unavailable",
    });
  }

  /**
   * Delete after the profiles app's 15s response cache expires; fire-and-forget (a restart leaks one object).
   * At fire time re-read the current key: keys are content-hashed, so a re-upload makes the old key current again.
   */
  function scheduleAvatarObjectDelete(userId: string, key: string): void {
    const storage = avatarStorage;
    if (!storage) return;
    scheduleDeferred(async () => {
      try {
        const [row] = await db
          .select({ avatarKey: profiles.avatarKey })
          .from(profiles)
          .where(eq(profiles.userId, userId))
          .limit(1);
        if (row?.avatarKey === key) return;
        await storage.delete(key);
      } catch (error) {
        console.error("[api] deferred avatar delete failed:", error);
      }
    }, AVATAR_DELETE_DELAY_MS);
  }

  const callerIp = (c: Context): string => clientIp(c, trustedProxyHops);

  const authContext = (c: Context) => {
    const ipAddress = sanitizeForwardableIp(callerIp(c));
    const userAgent = sanitizeForwardableUserAgent(c.req.header("user-agent"));
    return {
      ...(ipAddress ? { ipAddress } : {}),
      ...(userAgent ? { userAgent } : {}),
    };
  };

  const authorizeRateLimiter = createRateLimiter({
    limit: AUTHORIZE_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });

  const otpAuthenticateRateLimiter = createRateLimiter({
    limit: OTP_AUTHENTICATE_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });

  const otpSendRateLimiter = createRateLimiter({
    limit: OTP_SEND_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });

  const refreshRateLimiter = createRateLimiter({
    limit: REFRESH_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });

  const usagePushRateLimiter = createRateLimiter({
    limit: USAGE_PUSH_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });

  const publicProfileRateLimiter = createRateLimiter({
    limit: PUBLIC_PROFILE_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });

  const linkDeviceRateLimiter = createRateLimiter({
    limit: LINK_DEVICE_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });
  const linkApproveRateLimiter = createRateLimiter({
    limit: LINK_APPROVE_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });
  const grantRateLimiter = createRateLimiter({
    limit: GRANT_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });
  // Each revoke fans out to many hosts; a tight per-user budget stops one org member saturating the shared revocation feed.
  const deviceMutationRateLimiter = createRateLimiter({
    limit: DEVICE_MUTATION_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });
  const hostSecretWriteRateLimiter = createRateLimiter({
    limit: HOST_SECRET_WRITE_RATE_LIMIT_PER_MINUTE,
    windowMs: 60_000,
  });

  const perEmailSendRateLimiter = createRateLimiter({
    limit: PER_EMAIL_SEND_RATE_LIMIT_PER_HOUR,
    windowMs: 60 * 60_000,
  });

  async function verifyDeviceSession(
    token: string,
  ): Promise<{ userId: string; sessionId: string; orgId?: string } | null> {
    let verified: Awaited<ReturnType<typeof verifier.verifyAccessToken>>;
    try {
      verified = await verifier.verifyAccessToken(token);
    } catch (error) {
      if (error instanceof IdentityProviderError) throw error;
      return null;
    }
    // A database outage must fail closed as a server failure, without telling clients to discard a valid sign-in session.
    return (await accountDeletion.isSessionFenced(verified.userId, verified.sessionId))
      ? null
      : verified;
  }

  async function getDeviceSession(c: Context) {
    const authorization = c.req.header("authorization");
    const token = authorization ? /^Bearer\s+(.+)$/i.exec(authorization)?.[1] : undefined;
    return token ? verifyDeviceSession(token) : null;
  }

  const userLookup: UserCacheDeps = { getUser: (userId) => verifier.getUser(userId) };

  /** Request-scoped rather than a field on OrgSession: routes spread the session into service calls and the email must not ride along. */
  const requestUsers = new WeakMap<Context, { userId: string; user: IdentityUser }>();

  type OrgSession = {
    userId: string;
    orgId: string;
    organization: OrganizationSummary;
  };

  function organizationRequired(
    c: Context,
    message: string,
    organizations: readonly OrganizationRef[],
  ) {
    const body: OrganizationRequiredBody = {
      error: "organization_required",
      message,
      organizations: organizations.map(toOrganizationSummary),
    };
    markAccessOutcome(c, body.error);
    return c.json(body, 403);
  }

  async function requireOrgSession(
    c: Context,
    options?: { freshMembership?: boolean },
  ): Promise<OrgSession | Response> {
    const session = await getDeviceSession(c);
    if (!session) return errorResponse(c, 401, "unauthorized", "Not authenticated");

    let user: IdentityUser;
    let scope: Awaited<ReturnType<EnvironmentGrantIssuer["resolveEnvironmentScope"]>>;
    try {
      if (options?.freshMembership === true) {
        const userRead = getCachedUser(userLookup, session.userId, { fresh: true });
        const scopeRead = grants.resolveEnvironmentScope(
          session,
          async () => (await userRead).email,
          options,
        );
        scopeRead.catch(() => {});
        user = await userRead;
        requestUsers.set(c, { userId: session.userId, user });
        scope = await scopeRead;
      } else {
        user = await getCachedUser(userLookup, session.userId, { fresh: false });
        requestUsers.set(c, { userId: session.userId, user });
        scope = await grants.resolveEnvironmentScope(session, user.email, options);
      }
    } catch (error) {
      if (error instanceof IdentityProviderError && error.status === 404) {
        return errorResponse(c, 401, "unauthorized", "This account no longer exists");
      }
      return membershipFailure(c, error);
    }

    if (scope.kind === "selection_required") {
      return organizationRequired(
        c,
        scope.why === "unscoped"
          ? "This token is not scoped to a workspace. Refresh it with an organization_id and retry."
          : "You are not a member of the workspace this token names. Refresh it with one of these and retry.",
        scope.organizations,
      );
    }

    return {
      userId: session.userId,
      orgId: scope.organization.orgId,
      organization: toOrganizationSummary(scope.organization),
    };
  }

  async function requireUserSession(
    c: Context,
  ): Promise<{ userId: string; sessionId: string } | Response> {
    const session = await getDeviceSession(c);
    if (!session) return errorResponse(c, 401, "unauthorized", "Not authenticated");
    return { userId: session.userId, sessionId: session.sessionId };
  }

  function hostDomainError(c: Context, error: unknown): Response {
    if (error instanceof HostAuthDomainError) {
      return errorResponse(c, error.status, error.code, error.message);
    }
    throw error;
  }

  async function requireHostOwner(
    c: Context,
    hostId: string,
  ): Promise<{ session: OrgSession; host: typeof hostRows.$inferSelect } | Response> {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    if (!isUuid(hostId)) return errorResponse(c, 404, "host_not_found", "Host not found");
    const [host] = await db.select().from(hostRows).where(eq(hostRows.id, hostId)).limit(1);
    if (!host) return errorResponse(c, 404, "host_not_found", "Host not found");
    if (host.ownerUserId !== session.userId) {
      // A host the caller cannot see must look missing; only visible-but-not-owned hosts get the honest 403.
      const visible = host.ownerOrgId === session.orgId && host.discoverable;
      if (!visible) return errorResponse(c, 404, "host_not_found", "Host not found");
      return errorResponse(c, 403, "not_host_owner", "Only the host owner may do that");
    }
    return { session, host };
  }

  async function readProfileRow(userId: string): Promise<ProfileRow | null> {
    const [row] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
    return row ?? null;
  }

  /** Lock the profile row: from an unlocked snapshot two racing writes schedule the same old key and orphan the other object. */
  async function lockProfileAvatar(
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    userId: string,
  ) {
    const [locked] = await tx
      .select({ avatarSource: profiles.avatarSource, avatarKey: profiles.avatarKey })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1)
      .for("update");
    return locked;
  }

  function resolvedAvatarUrl(row: ProfileRow, ssoUrl: string | null | undefined): string | null {
    switch (row.avatarSource) {
      case "uploaded":
        return row.avatarKey && avatarStorage ? avatarStorage.publicUrl(row.avatarKey) : null;
      case "sso":
        return ssoUrl ?? null;
      case "placeholder":
        return null;
    }
  }

  async function accountMe(
    user: IdentityUser,
    organization: OrganizationSummary,
  ): Promise<AccountMe> {
    const row = await readProfileRow(user.id);
    const ssoAvatarUrl = user.avatarUrl ?? row?.avatarSsoUrl ?? undefined;
    if (
      row &&
      row.avatarSource === "sso" &&
      user.avatarUrl &&
      row.avatarSsoUrl !== user.avatarUrl
    ) {
      await db
        .update(profiles)
        .set({ avatarSsoUrl: user.avatarUrl })
        .where(eq(profiles.userId, user.id))
        .catch((error: unknown) => {
          console.error("[api] avatar sso-url cache write failed:", error);
        });
    }
    return {
      id: user.id,
      name: user.name ?? user.email,
      email: user.email,
      ...(ssoAvatarUrl ? { image: ssoAvatarUrl } : {}),
      organization,
      profile: row ? toAccountProfile(row, resolvedAvatarUrl(row, ssoAvatarUrl)) : null,
      publicProfileAvailable: Boolean(row?.public && (await profileOwnerEntitled(user.id))),
    };
  }

  async function loadSessionUser(c: Context, userId: string): Promise<IdentityUser | Response> {
    const known = requestUsers.get(c);
    if (known?.userId === userId) return known.user;
    try {
      return await getCachedUser(userLookup, userId, { fresh: true });
    } catch (error) {
      if (error instanceof IdentityProviderError && error.status === 404) {
        return errorResponse(c, 401, "unauthorized", "This account no longer exists");
      }
      // Logged because the response says nothing: a rejected API key, an outage and a mapping bug are one opaque 502.
      console.error("[api] user lookup failed:", error);
      return errorResponse(c, 502, "internal_error", "Identity provider is unavailable");
    }
  }

  const billingLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 });
  const billingMutationLimiter = createRateLimiter({ limit: 5, windowMs: 60_000 });
  v1.use("/billing/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  if (deps.webCheckoutOrigin) {
    v1.use(
      "/billing/web-checkout/*",
      cors({
        origin: deps.webCheckoutOrigin,
        allowMethods: ["POST"],
        allowHeaders: ["Content-Type"],
      }),
    );
  }
  async function billingAction(
    c: Context,
    userId: string,
    action: (userId: string) => Promise<unknown>,
  ) {
    const limiter = c.req.method === "GET" ? billingLimiter : billingMutationLimiter;
    if (!limiter.tryConsume(userId))
      return errorResponse(c, 429, "rate_limited", "Too many billing requests");
    try {
      return c.json(await action(userId));
    } catch (error) {
      if (error instanceof BillingError)
        return errorResponse(c, error.status, "validation_failed", error.message);
      return errorResponse(c, 503, "internal_error", "Billing is temporarily unavailable");
    }
  }
  async function billingRequest(c: Context, action: (userId: string) => Promise<unknown>) {
    const session = await requireUserSession(c);
    return session instanceof Response ? session : billingAction(c, session.userId, action);
  }
  registerArtifactRoutes(v1, {
    db,
    apiIssuer: deps.apiIssuer ?? accountBaseUrl,
    ...(deps.artifactPublicOrigin ? { publicOrigin: deps.artifactPublicOrigin } : {}),
    session: requireUserSession,
    callerIp,
    requireAlto: (c, userId) =>
      requireFreshAltoAccess(c, userId, {
        subscriptionRequired: "Publishing artifacts requires Synara Alto.",
        unavailable: "Unable to verify Synara Alto right now.",
      }),
    ...(deps.billing ? { initializeBilling: deps.billing.initialize } : {}),
    ...(deps.artifactStorage ? { storage: deps.artifactStorage } : {}),
  });
  v1.get("/billing/status", (c) =>
    billingRequest(c, (userId) => {
      if (!deps.billing) return Promise.resolve(BILLING_UNAVAILABLE);
      c.header("X-Synara-Plan-Switch", deps.billing.canSwitchPlan(userId) ? "enabled" : "disabled");
      return deps.billing.status(
        userId,
        c.req.query("view") === "entitlement" ? "entitlement" : undefined,
      );
    }),
  );
  v1.post("/billing/checkout", (c) =>
    billingRequest(c, async (userId) => {
      if (!deps.billing) throw new BillingError(503, "Billing is not configured");
      const body = await c.req.json().catch(() => null);
      if (!Schema.is(AccountBillingCheckoutRequest)(body))
        throw new BillingError(400, "Choose a monthly or yearly plan");
      const user = await loadSessionUser(c, userId);
      if (user instanceof Response) throw new BillingError(503, "Account details are unavailable");
      return deps.billing.checkout(
        userId,
        user.email,
        body.interval,
        sanitizeForwardableIp(clientIp(c, trustedProxyHops)),
      );
    }),
  );
  v1.post("/billing/portal", (c) =>
    billingRequest(c, async (userId) => {
      if (!deps.billing) throw new BillingError(503, "Billing is not configured");
      return deps.billing.portal(userId);
    }),
  );
  v1.post("/billing/webhook", async (c) => {
    if (!deps.billing) return errorResponse(c, 503, "internal_error", "Billing is not configured");
    try {
      await deps.billing.webhook(await c.req.text(), {
        "webhook-id": c.req.header("webhook-id") ?? "",
        "webhook-signature": c.req.header("webhook-signature") ?? "",
        "webhook-timestamp": c.req.header("webhook-timestamp") ?? "",
      });
      return c.body(null, 202);
    } catch (error) {
      if (error instanceof BillingError)
        return errorResponse(c, error.status, "validation_failed", error.message);
      return errorResponse(c, 503, "internal_error", "Billing webhook could not be saved");
    }
  });

  v1.get("/me", async (c) => {
    const session = await requireOrgSession(c);
    if (session instanceof Response) return session;

    const user = await loadSessionUser(c, session.userId);
    if (user instanceof Response) return user;

    return c.json(await accountMe(user, session.organization));
  });

  v1.post("/account-activity/open", async (c) => {
    if (!deps.accountActivity) return c.notFound();
    const session = await requireUserSession(c);
    if (session instanceof Response) return session;
    try {
      await deps.accountActivity.recordOpening(session.userId);
      return c.json({ recorded: true as const });
    } catch {
      return errorResponse(c, 503, "internal_error", "Account activity is temporarily unavailable");
    }
  });

  v1.delete("/me", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const body = await c.req.json().catch(() => null);
    if (!Schema.is(DeleteAccountRequest)(body))
      return errorResponse(c, 400, "validation_failed", "Confirm account deletion with your email");
    const user = await loadSessionUser(c, session.userId);
    if (user instanceof Response) return user;
    if (body.email.trim().toLowerCase() !== user.email.trim().toLowerCase())
      return errorResponse(c, 400, "validation_failed", "The email does not match this account");
    if (!accountDeletion.supported)
      return errorResponse(c, 503, "internal_error", "Account deletion is not configured");
    await accountDeletion.request(session.userId);
    invalidateUserCache(session.userId);
    c.header("Cache-Control", "private, no-store");
    return c.json({ status: "pending" }, 202);
  });

  v1.use("/inbox/recaps", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  v1.use("/inbox/recaps/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  const recapWriteRateLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });

  const saveRecap = async (c: Context, automatic: boolean) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    if (!recapWriteRateLimiter.tryConsume(`user:${session.userId}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many recap saves — try again shortly");
    }
    let parsed: SaveInboxRecapRequest;
    try {
      parsed = Schema.decodeUnknownSync(SaveInboxRecapRequest)(await c.req.json());
    } catch {
      return errorResponse(c, 400, "validation_failed", "Invalid saved recap");
    }
    const stored = await db.transaction(async (tx) => {
      // Lock the source while saving so a concurrent removal or visibility change cannot race the check. Historical rows have no FK.
      const [host] = await tx
        .select({ id: hostRows.id, name: hostRows.name })
        .from(hostRows)
        .where(
          and(
            eq(hostRows.id, parsed.sourceHostId),
            eq(hostRows.ownerOrgId, session.orgId),
            automatic
              ? eq(hostRows.ownerUserId, session.userId)
              : or(eq(hostRows.ownerUserId, session.userId), eq(hostRows.discoverable, true)),
          ),
        )
        .limit(1)
        .for("share");
      if (!host) return undefined;
      const upsert = tx
        .insert(inboxRecaps)
        .values({
          userId: session.userId,
          orgId: session.orgId,
          sourceHostId: host.id,
          sourceHostName: host.name,
          day: parsed.day,
          timezone: parsed.timezone,
          recap: parsed.recap,
        })
        .onConflictDoUpdate({
          target: [
            inboxRecaps.userId,
            inboxRecaps.orgId,
            inboxRecaps.sourceHostId,
            inboxRecaps.day,
            inboxRecaps.timezone,
          ],
          set: {
            sourceHostName: host.name,
            recap: parsed.recap,
            savedAt: new Date(),
            deletedAt: null,
          },
          ...(automatic ? { setWhere: isNull(inboxRecaps.deletedAt) } : {}),
        });
      if (automatic) {
        await upsert;
        return null;
      }
      const [row] = await upsert.returning();
      return row ?? null;
    });
    if (stored === undefined)
      return errorResponse(c, 404, "host_not_found", "Source host not found");
    if (automatic || !stored) return c.body(null, 204);
    return c.json(toSavedInboxRecap(stored));
  };
  v1.put("/inbox/recaps", (c) => saveRecap(c, false));
  v1.post("/inbox/recaps/sync", (c) => saveRecap(c, true));

  v1.get("/inbox/recaps", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const limitText = c.req.query("limit") ?? "20";
    if (!/^\d{1,2}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 50) {
      return errorResponse(c, 400, "validation_failed", "Limit must be between 1 and 50");
    }
    const limit = Number(limitText);
    const cursorText = c.req.query("cursor");
    let cursor: { savedAt: Date; id: string } | undefined;
    if (cursorText !== undefined) {
      try {
        if (cursorText.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursorText)) throw new Error();
        const value: unknown = JSON.parse(Buffer.from(cursorText, "base64url").toString("utf8"));
        if (
          !Array.isArray(value) ||
          value.length !== 2 ||
          typeof value[0] !== "string" ||
          typeof value[1] !== "string" ||
          !isUuid(value[1])
        )
          throw new Error();
        const savedAt = new Date(value[0]);
        if (!Number.isFinite(savedAt.getTime()) || savedAt.toISOString() !== value[0])
          throw new Error();
        cursor = { savedAt, id: value[1] };
      } catch {
        return errorResponse(c, 400, "validation_failed", "Invalid recap cursor");
      }
    }
    const rows = await db
      .select()
      .from(inboxRecaps)
      .where(
        and(
          eq(inboxRecaps.userId, session.userId),
          eq(inboxRecaps.orgId, session.orgId),
          isNull(inboxRecaps.deletedAt),
          cursor
            ? or(
                lt(inboxRecaps.savedAt, cursor.savedAt),
                and(eq(inboxRecaps.savedAt, cursor.savedAt), lt(inboxRecaps.id, cursor.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(inboxRecaps.savedAt), desc(inboxRecaps.id))
      .limit(limit + 1);
    const recaps = rows.slice(0, limit).map(toSavedInboxRecap);
    const last = recaps.at(-1);
    const response: ListSavedInboxRecapsResponse = {
      recaps,
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(JSON.stringify([last.savedAt, last.id])).toString("base64url")
          : null,
    };
    return c.json(response);
  });

  v1.get("/inbox/recaps/:id", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const id = c.req.param("id");
    if (!isUuid(id)) return errorResponse(c, 404, "validation_failed", "Saved recap not found");
    const [row] = await db
      .select()
      .from(inboxRecaps)
      .where(
        and(
          eq(inboxRecaps.id, id),
          eq(inboxRecaps.userId, session.userId),
          eq(inboxRecaps.orgId, session.orgId),
          isNull(inboxRecaps.deletedAt),
        ),
      )
      .limit(1);
    if (!row) return errorResponse(c, 404, "validation_failed", "Saved recap not found");
    return c.json(toSavedInboxRecap(row));
  });

  v1.delete("/inbox/recaps/:id", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const id = c.req.param("id");
    if (!isUuid(id)) return errorResponse(c, 404, "validation_failed", "Saved recap not found");
    const [deleted] = await db
      .update(inboxRecaps)
      .set({ recap: null, sourceHostName: "", deletedAt: new Date() })
      .where(
        and(
          eq(inboxRecaps.id, id),
          eq(inboxRecaps.userId, session.userId),
          eq(inboxRecaps.orgId, session.orgId),
          isNull(inboxRecaps.deletedAt),
        ),
      )
      .returning({ id: inboxRecaps.id });
    if (!deleted) return errorResponse(c, 404, "validation_failed", "Saved recap not found");
    return c.body(null, 204);
  });

  v1.put("/profile", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;

    const json = await c.req.json().catch(() => null);
    if (json === null) return errorResponse(c, 400, "validation_failed", "Invalid JSON body");

    let parsed: UpdateProfileRequest;
    try {
      parsed = Schema.decodeUnknownSync(UpdateProfileRequest)(normalizeProfileSocialLinks(json));
    } catch (error) {
      return errorResponse(
        c,
        400,
        "validation_failed",
        error instanceof Error ? error.message : String(error),
      );
    }

    const user = await loadSessionUser(c, session.userId);
    if (user instanceof Response) return user;

    const existing = await readProfileRow(session.userId);
    if (
      (existing && existing.handle !== (parsed.previousHandle ?? parsed.handle)) ||
      (!existing && parsed.previousHandle !== undefined)
    ) {
      return errorResponse(
        c,
        400,
        "validation_failed",
        "Your profile handle changed. Reload your profile before saving.",
      );
    }

    if (parsed.public === true && existing?.public !== true) {
      const denied = await requireProfilePublishAccess(c, session.userId);
      if (denied) return denied;
    }

    const themeAccentColumns =
      parsed.themeAccent !== undefined
        ? {
            themeAccentLight: parsed.themeAccent?.light ?? null,
            themeAccentDark: parsed.themeAccent?.dark ?? null,
          }
        : {};
    const accentColumns =
      parsed.accentColor !== undefined ? { accentColor: parsed.accentColor } : {};
    const socialLinksColumns =
      parsed.socialLinks !== undefined
        ? { socialLinks: storedSocialLinks(parsed.socialLinks) }
        : {};
    let displacedAvatarKey: string | null = null;
    let profileWritten = false;
    try {
      const clampedOffset =
        parsed.utcOffsetMinutes !== undefined
          ? Math.max(-720, Math.min(840, parsed.utcOffsetMinutes))
          : undefined;

      displacedAvatarKey = await db.transaction(async (tx) => {
        const locked = await lockProfileAvatar(tx, session.userId);

        const shouldClearAvatar =
          parsed.avatarSource !== undefined &&
          locked !== undefined &&
          locked.avatarSource === "uploaded" &&
          locked.avatarKey !== null;

        const written = await tx
          .insert(profiles)
          .values({
            userId: session.userId,
            handle: parsed.handle,
            displayName: parsed.displayName,
            avatarColor: parsed.avatarColor,
            ...themeAccentColumns,
            ...accentColumns,
            ...socialLinksColumns,
            ...(parsed.public !== undefined ? { public: parsed.public } : {}),
            ...(clampedOffset !== undefined ? { utcOffsetMinutes: clampedOffset } : {}),
            ...(parsed.avatarSource !== undefined ? { avatarSource: parsed.avatarSource } : {}),
          })
          .onConflictDoUpdate({
            target: profiles.userId,
            set: {
              handle: parsed.handle,
              displayName: parsed.displayName,
              avatarColor: parsed.avatarColor,
              ...themeAccentColumns,
              ...accentColumns,
              ...socialLinksColumns,
              ...(parsed.public !== undefined ? { public: parsed.public } : {}),
              ...(clampedOffset !== undefined ? { utcOffsetMinutes: clampedOffset } : {}),
              ...(parsed.avatarSource !== undefined ? { avatarSource: parsed.avatarSource } : {}),
              ...(shouldClearAvatar ? { avatarKey: null } : {}),
              updatedAt: new Date(),
            },
            // Guards stale renames and racing first-time inserts: a rejected write must not change name, visibility or avatar.
            setWhere: sql`${profiles.handle} = ${parsed.previousHandle ?? parsed.handle}`,
          })
          .returning({ userId: profiles.userId });

        profileWritten = written.length > 0;
        return profileWritten && shouldClearAvatar ? locked.avatarKey : null;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return errorResponse(c, 409, "handle_taken", "That handle is already taken");
      }
      throw error;
    }

    // RETURNING tells a committed edit from a compare-and-set no-op, even if another writer chose the same new handle.
    if (!profileWritten) {
      return errorResponse(
        c,
        400,
        "validation_failed",
        "Your profile handle changed. Reload your profile before saving.",
      );
    }

    if (displacedAvatarKey !== null) {
      scheduleAvatarObjectDelete(session.userId, displacedAvatarKey);
    }

    return c.json(await accountMe(user, session.organization));
  });

  v1.put("/profile/avatar", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;

    if (!avatarStorage) {
      return errorResponse(
        c,
        503,
        "internal_error",
        "Avatar storage is not configured on this deployment — S3-compatible object storage (the S3_* environment variables) is required for avatar uploads",
      );
    }

    const contentType = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const extension = AVATAR_CONTENT_TYPES[contentType];
    if (!extension) {
      return errorResponse(
        c,
        400,
        "validation_failed",
        "Avatars must be image/webp, image/jpeg, or image/png",
      );
    }

    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.byteLength === 0) {
      return errorResponse(c, 400, "validation_failed", "The avatar image body is empty");
    }
    if (body.byteLength > AVATAR_MAX_BYTES) {
      return errorResponse(
        c,
        400,
        "validation_failed",
        `Avatars are limited to ${Math.floor(AVATAR_MAX_BYTES / 1024)}KB — resize or re-encode the image`,
      );
    }

    const user = await loadSessionUser(c, session.userId);
    if (user instanceof Response) return user;

    const existing = await readProfileRow(session.userId);
    if (!existing) {
      return errorResponse(
        c,
        404,
        "profile_not_found",
        "Create your profile before uploading an avatar",
      );
    }

    // 16 hex chars are 64 bits of the digest: a collision within one user's uploads is not a real event.
    const digest = createHash("sha256").update(body).digest("hex").slice(0, 16);
    const key = `avatars/${session.userId}/${digest}.${extension}`;

    try {
      await avatarStorage.put(key, body, contentType);
    } catch (error) {
      console.error("[api] avatar upload failed:", error);
      return errorResponse(c, 502, "internal_error", "Storing the avatar failed — try again");
    }

    const saved = await db.transaction(async (tx) => {
      const locked = await lockProfileAvatar(tx, session.userId);
      if (!locked) return { kind: "missing" } as const;
      await tx
        .update(profiles)
        .set({ avatarSource: "uploaded", avatarKey: key, updatedAt: new Date() })
        .where(eq(profiles.userId, session.userId));
      return { kind: "updated", displacedKey: locked.avatarKey } as const;
    });

    // Erasure can remove the profile during PUT; an unretained object must be removed.
    if (saved.kind === "missing") {
      try {
        await avatarStorage.delete(key);
      } catch (error) {
        console.error("[api] avatar upload cleanup failed:", error);
        return errorResponse(c, 502, "internal_error", "Storing the avatar failed — try again");
      }
      return errorResponse(
        c,
        404,
        "profile_not_found",
        "Create your profile before uploading an avatar",
      );
    }

    const { displacedKey } = saved;
    if (displacedKey && displacedKey !== key) {
      scheduleAvatarObjectDelete(session.userId, displacedKey);
    }

    return c.json(await accountMe(user, session.organization));
  });

  v1.delete("/profile/avatar", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;

    const user = await loadSessionUser(c, session.userId);
    if (user instanceof Response) return user;

    const existing = await readProfileRow(session.userId);
    if (!existing) {
      return errorResponse(c, 404, "profile_not_found", "You have no profile yet");
    }

    const displacedKey = await db.transaction(async (tx) => {
      const locked = await lockProfileAvatar(tx, session.userId);
      await tx
        .update(profiles)
        .set({ avatarSource: "sso", avatarKey: null, updatedAt: new Date() })
        .where(eq(profiles.userId, session.userId));
      return locked?.avatarKey ?? null;
    });

    if (displacedKey) {
      scheduleAvatarObjectDelete(session.userId, displacedKey);
    }

    return c.json(await accountMe(user, session.organization));
  });

  v1.patch("/organization", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;

    const parsed = await readRequestBody(c, UpdateOrganizationRequest);
    if (parsed instanceof Response) return parsed;

    const user = await loadSessionUser(c, session.userId);
    if (user instanceof Response) return user;

    try {
      // Exactly 1 required: more is a shared team; 0 means membership was revoked after requireOrgSession's check, so fail closed.
      const members = await grants.countOrganizationMembers(session.orgId, 2);
      if (members !== 1) {
        return errorResponse(
          c,
          403,
          "organization_rename_not_allowed",
          "Only a personal workspace can be renamed",
        );
      }
    } catch (error) {
      console.error("[api] organization member count failed:", error);
      return errorResponse(c, 502, "internal_error", "Identity provider is unavailable");
    }

    let renamed: OrganizationRef;
    try {
      renamed = await grants.renameOrganization(session.orgId, parsed.name);
    } catch (error) {
      console.error("[api] organization rename failed:", error);
      return errorResponse(c, 502, "internal_error", "Identity provider is unavailable");
    }

    return c.json(await accountMe(user, toOrganizationSummary(renamed)));
  });

  v1.get("/organization/member-count", async (c) => {
    const session = await requireOrgSession(c);
    if (session instanceof Response) return session;

    try {
      const organizationMemberCount = await grants.countOrganizationMembers(session.orgId, 2);
      return c.json({ organizationMemberCount });
    } catch (error) {
      console.error("[api] organization member count failed:", error);
      return errorResponse(c, 502, "internal_error", "Identity provider is unavailable");
    }
  });

  v1.get("/keys/jwks", (c) => c.json(signing.jwks));

  v1.post("/hosts/link/start", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const parsed = await readRequestBody(c, LinkStartRequest);
    if (parsed instanceof Response) return parsed;
    try {
      return c.json(await hostKeys.startLink(session, parsed), 201);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/hosts/link/complete", async (c) => {
    const parsed = await readRequestBody(c, LinkCompleteRequest);
    if (parsed instanceof Response) return parsed;
    try {
      return c.json(await hostKeys.completeLink(parsed));
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/hosts/link/device", async (c) => {
    if (!linkDeviceRateLimiter.tryConsume(callerIp(c))) {
      return errorResponse(c, 429, "rate_limited", "Too many link attempts — wait a minute");
    }
    return c.json(await hostKeys.startDeviceLink(new URL("/link", accountBaseUrl).toString()), 201);
  });

  v1.post("/hosts/link/approve", async (c) => {
    if (!linkApproveRateLimiter.tryConsume(callerIp(c))) {
      return errorResponse(c, 429, "rate_limited", "Too many approval attempts — wait a minute");
    }
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const parsed = await readRequestBody(c, LinkDeviceApproveRequest);
    if (parsed instanceof Response) return parsed;
    try {
      await hostKeys.approveDeviceLink(session, parsed.userCode);
      return c.body(null, 204);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/hosts/link/device/token", async (c) => {
    const parsed = await readRequestBody(c, LinkDeviceTokenRequest);
    if (parsed instanceof Response) return parsed;
    try {
      return c.json(await hostKeys.exchangeDeviceCode(parsed.deviceCode));
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/devices", async (c) => {
    const session = await requireUserSession(c);
    if (session instanceof Response) return session;
    if (!deviceMutationRateLimiter.tryConsume(`user:${session.userId}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many device changes — slow down");
    }
    const parsed = await readRequestBody(c, RegisterDeviceRequest);
    if (parsed instanceof Response) return parsed;
    try {
      const body: RegisterDeviceResponse = {
        device: await devices.register(session.userId, parsed.proof, session.sessionId),
      };
      return c.json(body, 201);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.get("/devices", async (c) => {
    const session = await requireUserSession(c);
    if (session instanceof Response) return session;
    const body: ListDevicesResponse = { devices: await devices.list(session.userId) };
    return c.json(body);
  });

  v1.delete("/devices/:id", async (c) => {
    const session = await requireUserSession(c);
    if (session instanceof Response) return session;
    if (!deviceMutationRateLimiter.tryConsume(`user:${session.userId}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many device changes — slow down");
    }
    // Revocation must not depend on the provider: the org list only feeds over-notification, so an outage degrades the notification only.
    let organizations: OrganizationRef[] = [];
    try {
      organizations = await grants.listUserOrganizations(session.userId, {
        freshMembership: true,
      });
    } catch (error) {
      console.error("[api] device revocation membership lookup failed:", error);
    }
    const device = await devices.revoke(
      session.userId,
      c.req.param("id"),
      organizations.map((organization) => organization.orgId),
    );
    if (!device) {
      return errorResponse(c, 404, "device_not_registered", "Device not found or already revoked");
    }
    return c.body(null, 204);
  });

  v1.delete("/devices/:id/account-sessions", async (c) => {
    const session = await requireUserSession(c);
    if (session instanceof Response) return session;
    if (!deviceMutationRateLimiter.tryConsume(`user:${session.userId}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many device changes — slow down");
    }
    if (!isUuid(c.req.param("id")))
      return errorResponse(c, 404, "device_not_registered", "Device not found");
    const result = await devices.revokeSessions(session.userId, c.req.param("id"), (id) =>
      verifier.revokeSession(id),
    );
    if (!result) return errorResponse(c, 404, "device_not_registered", "Device not found");
    return c.json(result, result.pending > 0 ? 202 : 200);
  });

  v1.get("/hosts", async (c) => {
    const session = await requireOrgSession(c);
    if (session instanceof Response) return session;

    // Org-independent owner clause: a user's fleet follows them across workspaces (ADR 0002);
    // org members only see discoverable rows of the active org.
    const rows = await db
      .select()
      .from(hostRows)
      .where(
        or(
          eq(hostRows.ownerUserId, session.userId),
          and(eq(hostRows.ownerOrgId, session.orgId), eq(hostRows.discoverable, true)),
        ),
      );
    const managedEndpoints = await deps.tunnels?.endpoints(rows.map((row) => row.id));
    const body: ListHostsResponse = {
      hosts: rows.map((row) => ({
        ...toAccountHost(row),
        endpoints: [
          ...row.endpoints.filter((endpoint) => endpoint.transport !== "cloudflare"),
          ...(managedEndpoints?.has(row.id) ? [managedEndpoints.get(row.id)!] : []),
        ],
        mine: row.ownerUserId === session.userId,
      })),
    };
    return c.json(body);
  });

  v1.patch("/hosts/:id", async (c) => {
    const id = c.req.param("id");
    const parsed = await readRequestBody(c, UpdateHostRequest);
    if (parsed instanceof Response) return parsed;

    if (parsed.endpoints?.some((endpoint) => endpoint.transport === "cloudflare"))
      return errorResponse(
        c,
        400,
        "validation_failed",
        "Managed endpoints are assigned by the account service",
      );
    const owned = await requireHostOwner(c, id);
    if (owned instanceof Response) return owned;
    const updated = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(hostRows)
        .where(eq(hostRows.id, id))
        .limit(1)
        .for("update");
      if (!locked) return undefined;
      const [row] = await tx
        .update(hostRows)
        .set({
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.discoverable !== undefined ? { discoverable: parsed.discoverable } : {}),
          ...(parsed.endpoints !== undefined ? { endpoints: [...parsed.endpoints] } : {}),
          ...(parsed.appVersion !== undefined ? { appVersion: parsed.appVersion } : {}),
        })
        .where(eq(hostRows.id, id))
        .returning();
      if (row && parsed.discoverable === false && locked.discoverable) {
        await writeRevocationEvents(tx, [
          {
            hostId: id,
            kind: "discoverability_off",
            subject: owned.session.userId,
          },
        ]);
      }
      return row;
    });
    if (!updated) return errorResponse(c, 404, "host_not_found", "Host not found");

    return c.json({ host: toAccountHost(updated) });
  });

  v1.put("/hosts/:id/endpoints", async (c) => {
    const id = c.req.param("id");
    const parsed = await readRequestBody(c, ReplaceHostEndpointsRequest);
    if (parsed instanceof Response) return parsed;
    if (parsed.endpoints.some((endpoint) => endpoint.transport === "cloudflare"))
      return errorResponse(
        c,
        400,
        "validation_failed",
        "Managed endpoints are assigned by the account service",
      );
    try {
      return c.json({
        host: await hostKeys.replaceEndpoints(
          c.req.header("authorization"),
          id,
          parsed.endpoints,
          parsed.appVersion,
        ),
      });
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  async function requireRemoteHostMembership(
    host: { ownerUserId: string; ownerOrgId: string },
    freshness: { freshMembership: boolean },
  ) {
    let memberships: OrganizationRef[];
    try {
      memberships = await grants.listUserOrganizations(host.ownerUserId, freshness);
    } catch {
      throw new HostAuthDomainError(502, "internal_error", "Identity provider is unavailable");
    }
    if (!memberships.some((org) => org.orgId === host.ownerOrgId))
      throw new HostAuthDomainError(
        403,
        "not_host_owner",
        "The host owner no longer belongs to this workspace",
      );
  }

  // Desktop-managed SSH hosts never contact this API, so the desktop asks here before each SSH dial and lease (ADR 0017).
  v1.get("/remote/entitlement", async (c) => {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const denied = await requireRemoteAccess(c, session.userId);
    if (denied) return denied;
    return c.json({ admitted: true, leaseSeconds: 60 });
  });

  const liveActivityLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 });
  v1.put("/live-activities", async (c) => {
    if (!deps.liveActivities)
      return errorResponse(c, 503, "internal_error", "Live Activity push is not configured");
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const deviceSession = await getDeviceSession(c);
    if (!deviceSession || deviceSession.userId !== session.userId)
      return errorResponse(c, 401, "unauthorized", "Session changed");
    if (deps.remoteBillingEnforced === true) {
      const denied = await requireRemoteAccess(c, session.userId);
      if (denied) return denied;
    }
    if (!liveActivityLimiter.tryConsume(session.userId))
      return errorResponse(c, 429, "rate_limited", "Too many activity updates");
    const body = await c.req.json().catch(() => null);
    if (!Schema.is(RegisterLiveActivity)(body))
      return errorResponse(c, 400, "validation_failed", "Invalid Live Activity registration");
    try {
      await deps.liveActivities.register({ ...session, sessionId: deviceSession.sessionId }, body);
      return c.json({ ok: true });
    } catch (error) {
      return hostDomainError(c, error);
    }
  });
  v1.delete("/live-activities/:id", async (c) => {
    const session = await getDeviceSession(c);
    if (!session?.orgId) return errorResponse(c, 401, "unauthorized", "Not authenticated");
    if (!isUuid(c.req.param("id")))
      return errorResponse(c, 400, "validation_failed", "Invalid activity");
    await deps.liveActivities?.remove({ ...session, orgId: session.orgId }, c.req.param("id"));
    return c.json({ ok: true });
  });
  v1.put("/notification-subscriptions", async (c) => {
    if (!deps.liveActivities)
      return errorResponse(c, 503, "internal_error", "Completion push is not configured");
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const deviceSession = await getDeviceSession(c);
    if (!deviceSession || deviceSession.userId !== session.userId)
      return errorResponse(c, 401, "unauthorized", "Session changed");
    if (deps.remoteBillingEnforced === true) {
      const denied = await requireRemoteAccess(c, session.userId);
      if (denied) return denied;
    }
    if (!liveActivityLimiter.tryConsume(session.userId))
      return errorResponse(c, 429, "rate_limited", "Too many push updates");
    const body = await c.req.json().catch(() => null);
    if (!Schema.is(RegisterTurnNotification)(body))
      return errorResponse(c, 400, "validation_failed", "Invalid completion push registration");
    try {
      await deps.liveActivities.registerNotification(
        { ...session, sessionId: deviceSession.sessionId },
        body,
      );
      return c.json({ ok: true });
    } catch (error) {
      return hostDomainError(c, error);
    }
  });
  v1.delete("/notification-subscriptions", async (c) => {
    const session = await getDeviceSession(c);
    if (!session?.orgId) return errorResponse(c, 401, "unauthorized", "Not authenticated");
    const body = await c.req.json().catch(() => null);
    if (!Schema.is(RemoveTurnNotifications)(body))
      return errorResponse(c, 400, "validation_failed", "Invalid completion push removal");
    await deps.liveActivities?.removeNotifications({ ...session, orgId: session.orgId }, body);
    return c.json({ ok: true });
  });
  v1.delete("/notification-subscriptions/:id", async (c) => {
    const session = await getDeviceSession(c);
    if (!session?.orgId) return errorResponse(c, 401, "unauthorized", "Not authenticated");
    if (!isUuid(c.req.param("id")))
      return errorResponse(c, 400, "validation_failed", "Invalid completion push subscription");
    await deps.liveActivities?.remove(
      { ...session, orgId: session.orgId },
      c.req.param("id"),
      "notification",
    );
    return c.json({ ok: true });
  });
  v1.get("/hosts/:id/live-activities", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!deps.liveActivities) return c.json({ turns: [] });
    try {
      const host = await hostKeys.readAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
      );
      await requireRemoteHostMembership(host, { freshMembership: false });
      if (deps.remoteBillingEnforced === true) {
        const denied = await requireRemoteAccess(c, host.ownerUserId);
        if (denied) return denied;
      }
      const { turns, previews } = await deps.liveActivities.watches(host);
      return c.json({ turns, ...(previews.length > 0 ? { previews } : {}) });
    } catch (error) {
      return hostDomainError(c, error);
    }
  });
  v1.put("/hosts/:id/live-activities", async (c) => {
    if (!deps.liveActivities)
      return errorResponse(c, 503, "internal_error", "Live Activity push is not configured");
    const body = await c.req.json().catch(() => null);
    if (!Schema.is(LiveActivityHostSnapshot)(body))
      return errorResponse(c, 400, "validation_failed", "Invalid activity snapshot");
    try {
      const host = await hostKeys.withAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
        async (host) => host,
      );
      if (!liveActivityLimiter.tryConsume(`host:${host.id}`))
        return errorResponse(c, 429, "rate_limited", "Too many snapshots");
      await requireRemoteHostMembership(host, { freshMembership: true });
      if (deps.remoteBillingEnforced === true) {
        const denied = await requireRemoteAccess(c, host.ownerUserId);
        if (denied) return denied;
      }
      await deps.liveActivities.publish(host, body);
      return c.json({ ok: true });
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  const rendezvous = createPairingRendezvous(db, deps.apiIssuer ?? "");
  v1.post("/hosts/:id/pairing-codes", async (c) => {
    c.header("Cache-Control", "no-store");
    const bundle = await c.req.json().catch(() => null);
    if (!Schema.is(RemotePairingBundle)(bundle))
      return errorResponse(c, 400, "validation_failed", "Invalid pairing invitation");
    try {
      const host = await hostKeys.withAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
        async (host) => host,
      );
      const accessDenied = await requireRemoteAccess(c, host.ownerUserId);
      if (accessDenied) return accessDenied;
      if (!(await rendezvous.consumeBudget(`publish:${host.id}`, 5)))
        return errorResponse(c, 429, "rate_limited", "Wait before creating another pairing code");
      await requireRemoteHostMembership(host, { freshMembership: true });
      return c.json(await rendezvous.publish(host, bundle));
    } catch (error) {
      return hostDomainError(c, error);
    }
  });
  v1.delete("/hosts/:id/pairing-codes/:inviteId", async (c) => {
    try {
      const host = await hostKeys.withAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
        async (host) => host,
      );
      if (!isUuid(c.req.param("inviteId")))
        return errorResponse(c, 400, "validation_failed", "Invalid invitation");
      await rendezvous.cancel(host, c.req.param("inviteId"));
      return c.body(null, 204);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });
  v1.post("/remote/pairing-codes/redeem", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!(await rendezvous.consumeBudget(`redeem-ip:${callerIp(c)}`, 10)))
      return errorResponse(c, 429, "rate_limited", "Too many pairing attempts; wait a minute");
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const accessDenied = await requireRemoteAccess(c, session.userId);
    if (accessDenied) return accessDenied;
    if (!(await rendezvous.consumeBudget(`redeem-user:${session.userId}`, 5)))
      return errorResponse(c, 429, "rate_limited", "Too many pairing attempts; wait a minute");
    const input = await c.req.json().catch(() => null);
    if (!Schema.is(RedeemRemotePairingCode)(input))
      return errorResponse(c, 400, "validation_failed", "Invalid pairing code");
    if (!(await rendezvous.consumeBudget(`redeem-code:${session.userId}:${input.code}`, 5)))
      return errorResponse(c, 429, "rate_limited", "Too many attempts for this code");
    try {
      return c.json(await rendezvous.redeem(session, input.code, input.deviceJkt, input.proof));
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/hosts/:id/tunnel", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!deps.tunnels)
      return errorResponse(c, 503, "internal_error", "Remote tunnel service is not configured");
    const input = await c.req.json().catch(() => null);
    if (!Schema.is(RemoteTunnelRequest)(input))
      return errorResponse(c, 400, "validation_failed", "Invalid remote ingress port");
    try {
      const host = await hostKeys.withAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
        async (host) => host,
      );
      const accessDenied = await requireRemoteAccess(c, host.ownerUserId);
      if (accessDenied) return accessDenied;
      if (!(await rendezvous.consumeBudget(`tunnel:${host.id}`, 10)))
        return errorResponse(c, 429, "rate_limited", "Wait before retrying remote setup");
      await requireRemoteHostMembership(host, { freshMembership: true });
      return c.json(await deps.tunnels.provision(host, input.originPort));
    } catch (error) {
      if (error instanceof CloudflareError)
        return errorResponse(
          c,
          502,
          "internal_error",
          error.message,
          error.status === 429 ? "cloudflare_rate_limited" : "cloudflare_error",
        );
      return hostDomainError(c, error);
    }
  });
  v1.delete("/hosts/:id/tunnel", async (c) => {
    try {
      const host = await hostKeys.withAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
        async (host) => host,
      );
      const input = await c.req.json().catch(() => ({}));
      if (
        !Schema.is(
          Schema.Struct({
            tunnelId: Schema.optional(
              Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9-]{1,64}$/)),
            ),
          }),
        )(input)
      )
        return errorResponse(c, 400, "validation_failed", "Invalid tunnel identity");
      await deps.tunnels?.disable(host, input.tunnelId);
      return c.body(null, 204);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/hosts/:id/relay-ticket", (c) =>
    errorResponse(
      c,
      410,
      "validation_failed",
      "The relay transport has been retired; update Synara",
    ),
  );

  v1.post("/hosts/:id/device-revocations/ack", async (c) => {
    try {
      const body = await c.req.json().catch(() => null);
      if (
        !body ||
        !Array.isArray(body.deviceJkts) ||
        body.deviceJkts.length > 256 ||
        body.deviceJkts.some((key: unknown) => typeof key !== "string" || key.length > 128)
      )
        return errorResponse(
          c,
          400,
          "validation_failed",
          "Invalid device revocation acknowledgement",
        );
      await hostKeys.withAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
        async (host) => {
          const own = await db
            .select({ id: deviceRows.id })
            .from(deviceRows)
            .where(
              and(
                eq(deviceRows.userId, host.ownerUserId),
                inArray(deviceRows.jkt, body.deviceJkts),
                isNotNull(deviceRows.revokedAt),
              ),
            );
          if (own.length)
            await db
              .update(deviceRevocationDeliveries)
              .set({ confirmedAt: new Date() })
              .where(
                and(
                  eq(deviceRevocationDeliveries.hostId, host.id),
                  inArray(
                    deviceRevocationDeliveries.deviceId,
                    own.map((device) => device.id),
                  ),
                  isNull(deviceRevocationDeliveries.confirmedAt),
                ),
              );
        },
      );
      return c.body(null, 204);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.get("/hosts/:id/authorization", async (c) => {
    const receivedAt = performance.now();
    try {
      // No host row lock: a WorkOS round trip can take its 15s timeout and a lock would stall every grant, patch and unlink;
      // the snapshot is advisory.
      const host = await hostKeys.readAuthenticatedHost(
        c.req.header("authorization"),
        c.req.param("id"),
      );
      const membershipRead = grants.listUserOrganizations(host.ownerUserId, {
        freshMembership: true,
      });
      // Only revocations within the session-credential lifetime matter; older ones cannot have a live session,
      // and hosts recover missed events from this list.
      const revokedSince = new Date(Date.now() - SESSION_CREDENTIAL_MAX_AGE_SECONDS * 1_000);
      // Only owner and host-scoped org events are combined, so unrelated tenants' churn cannot leak into or consume the bounded snapshot.
      const revocationsQuery = unionAll(
        db
          .select({
            jkt: sql<string | null>`${deviceRows.jkt}`,
            revokedAt: sql<Date | string | null>`${deviceRevocationDeliveries.revokedAt}`,
            source: sql<number>`0`,
          })
          .from(deviceRevocationDeliveries)
          .innerJoin(deviceRows, eq(deviceRows.id, deviceRevocationDeliveries.deviceId))
          .where(
            and(
              eq(deviceRevocationDeliveries.hostId, host.id),
              eq(deviceRows.userId, host.ownerUserId),
              isNull(deviceRevocationDeliveries.confirmedAt),
            ),
          )
          .orderBy(desc(deviceRevocationDeliveries.revokedAt))
          .limit(REVOKED_DEVICE_SNAPSHOT_LIMIT),
        db
          .select({
            jkt: deviceRows.jkt,
            revokedAt: deviceRows.revokedAt,
            source: sql<number>`1`,
          })
          .from(deviceRows)
          .where(
            and(
              eq(deviceRows.userId, host.ownerUserId),
              isNotNull(deviceRows.revokedAt),
              gte(deviceRows.revokedAt, revokedSince),
            ),
          )
          .orderBy(desc(deviceRows.revokedAt))
          .limit(REVOKED_DEVICE_SNAPSHOT_LIMIT),
        db
          .select({
            jkt: revocationEvents.subject,
            revokedAt: sql<Date>`max(${revocationEvents.createdAt})`,
            source: sql<number>`2`,
          })
          .from(revocationEvents)
          .where(
            and(
              eq(revocationEvents.hostId, host.id),
              eq(revocationEvents.kind, "device_revoked"),
              isNotNull(revocationEvents.subject),
              gte(revocationEvents.createdAt, revokedSince),
            ),
          )
          .groupBy(revocationEvents.subject)
          .orderBy(desc(sql`max(${revocationEvents.createdAt})`))
          .limit(REVOKED_DEVICE_SNAPSHOT_LIMIT),
      );
      // Drizzle queries are lazy; resolving it starts the statement now.
      const revocationsRead = Promise.resolve(revocationsQuery);
      // Awaited below in precedence order; neither may reject unobserved meanwhile.
      for (const pending of [membershipRead, revocationsRead]) pending.catch(() => {});
      let organizations: OrganizationRef[];
      try {
        organizations = await membershipRead;
      } catch (error) {
        return membershipFailure(c, error);
      }
      const revocations = await revocationsRead;
      const revokedDeviceJkts: string[] = [];
      const seenRevokedDevices = new Set<string>();
      // Raw timestamp/aggregate expressions can arrive as strings, unlike Drizzle column reads; normalize before comparing.
      const revokedAtMs = (value: unknown): number => {
        if (value instanceof Date) return value.getTime();
        if (typeof value === "string" || typeof value === "number") {
          const parsed = new Date(value).getTime();
          return Number.isNaN(parsed) ? 0 : parsed;
        }
        return 0;
      };
      // UNION ALL does not promise branch order; keep pending -> owner -> member precedence on equal timestamps before the cap.
      const orderedRevocations = revocations.toSorted(
        (left, right) =>
          revokedAtMs(right.revokedAt) - revokedAtMs(left.revokedAt) || left.source - right.source,
      );
      for (const revoked of orderedRevocations) {
        if (revoked.jkt === null || seenRevokedDevices.has(revoked.jkt)) continue;
        seenRevokedDevices.add(revoked.jkt);
        revokedDeviceJkts.push(revoked.jkt);
        if (revokedDeviceJkts.length >= REVOKED_DEVICE_SNAPSHOT_LIMIT) break;
      }
      const body: HostAuthorizationSnapshot = {
        remoteBillingEnforced: deps.remoteBillingEnforced === true,
        revokedDeviceJkts,
        pendingRevocationDeviceJkts: orderedRevocations
          .filter((entry) => entry.source === 0)
          .map((entry) => entry.jkt)
          .filter((jkt): jkt is string => jkt !== null && seenRevokedDevices.has(jkt)),
        discoverable: host.discoverable,
        ownerUserId: host.ownerUserId,
        orgId: host.ownerOrgId,
        ownerInOrg: organizations.some((organization) => organization.orgId === host.ownerOrgId),
      };
      if (body.ownerInOrg) {
        const accessDenied = await requireRemoteAccess(c, host.ownerUserId);
        if (accessDenied) return accessDenied;
        const status = c.req.header("X-Synara-Tunnel-Status");
        const generation = c.req.header("X-Synara-Tunnel-Generation");
        if ((status === "online" || status === "offline") && generation && generation.length <= 64)
          deps.tunnels?.reportStatus(host, generation, status, receivedAt);
      } else {
        markAccessOutcome(c, "owner_not_member");
      }
      return c.json(body);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  async function requireGrantSession(c: Context): Promise<OrgSession | Response> {
    // Limited by IP before the session gate, which makes two live WorkOS calls: one caller could otherwise burn the provider quota for everyone.
    if (!grantRateLimiter.tryConsume(`ip:${callerIp(c)}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many grant requests — slow down");
    }
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    const accessDenied = await requireRemoteAccess(c, session.userId);
    if (accessDenied) return accessDenied;
    if (!grantRateLimiter.tryConsume(`user:${session.userId}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many grant requests — slow down");
    }
    return session;
  }

  v1.post("/hosts/grants", async (c) => {
    const session = await requireGrantSession(c);
    if (session instanceof Response) return session;
    const parsed = await readRequestBody(c, BatchGrantRequest);
    if (parsed instanceof Response) return parsed;
    const uniqueHostIds = [...new Set(parsed.hostIds)];
    const validUuidHostIds = uniqueHostIds.filter(isUuid).toSorted();
    try {
      const { results, grantedHostIds } = await db.transaction(async (tx) => {
        const [device] = await tx
          .select()
          .from(deviceRows)
          .where(
            and(
              eq(deviceRows.userId, session.userId),
              eq(deviceRows.jkt, parsed.deviceJkt),
              isNull(deviceRows.revokedAt),
            ),
          )
          .limit(1)
          .for("update");
        if (!device) {
          throw new HostAuthDomainError(
            403,
            "device_not_registered",
            "The device is not registered or was revoked",
          );
        }
        const rows =
          validUuidHostIds.length > 0
            ? await tx
                .select()
                .from(hostRows)
                .where(inArray(hostRows.id, validUuidHostIds))
                .orderBy(hostRows.id)
                .for("update")
            : [];
        const rowsById = new Map(rows.map((row) => [row.id, row]));
        const out: Record<string, BatchGrantHostResult> = {};
        const grantedIds: string[] = [];
        let issuedAny = false;
        for (const hostId of uniqueHostIds) {
          const row = rowsById.get(hostId);
          const visible =
            row &&
            (row.ownerUserId === session.userId ||
              (row.ownerOrgId === session.orgId && row.discoverable));
          if (!row || !visible) {
            out[hostId] = { ok: false, status: 404, error: "host_not_found" };
            continue;
          }
          if (!row.publicKeyJwk) {
            out[hostId] = { ok: false, status: 409, error: "host_not_linked" };
            continue;
          }
          if (row.ownerUserId !== session.userId) {
            out[hostId] = { ok: false, status: 403, error: "not_host_owner" };
            continue;
          }
          const grant = await hostGrants.issueGrant({
            userId: session.userId,
            host: hostRecordFromRow(row),
            deviceJkt: device.jkt,
          });
          issuedAny = true;
          grantedIds.push(row.id);
          out[hostId] = {
            ok: true,
            grant,
            environmentId: row.environmentId,
            endpoints: row.endpoints.filter((endpoint) => endpoint.transport !== "cloudflare"),
          };
        }
        if (issuedAny) {
          await tx
            .update(deviceRows)
            .set({ lastUsedAt: new Date() })
            .where(eq(deviceRows.id, device.id));
        }
        return { results: out, grantedHostIds: grantedIds };
      });
      if (grantedHostIds.length > 0) {
        const managedEndpoints = await deps.tunnels?.endpoints(grantedHostIds);
        if (managedEndpoints) {
          for (const hostId of grantedHostIds) {
            const entry = results[hostId];
            const endpoint = managedEndpoints.get(hostId);
            if (entry?.ok && endpoint) {
              results[hostId] = {
                ...entry,
                endpoints: [...entry.endpoints, endpoint],
              };
            }
          }
        }
      }
      const body: BatchGrantResponse = { results };
      if (grantedHostIds.length < uniqueHostIds.length)
        markAccessOutcome(c, grantedHostIds.length === 0 ? "no_grants" : "partial_grant");
      return c.json(body);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/hosts/:id/grant", async (c) => {
    const session = await requireGrantSession(c);
    if (session instanceof Response) return session;
    const parsed = await readRequestBody(c, GrantRequest);
    if (parsed instanceof Response) return parsed;
    const hostId = c.req.param("id");
    if (!isUuid(hostId)) return errorResponse(c, 404, "host_not_found", "Host not found");
    // A WorkOS round trip must not run under row locks: read once, ask the provider, then re-verify under FOR UPDATE below.
    const [candidateHost] = await db
      .select()
      .from(hostRows)
      .where(eq(hostRows.id, hostId))
      .limit(1);
    const visible =
      candidateHost &&
      (candidateHost.ownerUserId === session.userId ||
        (candidateHost.ownerOrgId === session.orgId && candidateHost.discoverable));
    if (!candidateHost || !visible) {
      return errorResponse(c, 404, "host_not_found", "Host not found");
    }
    if (!candidateHost.publicKeyJwk) {
      return errorResponse(c, 409, "host_not_linked", "Host is not linked");
    }
    if (candidateHost.ownerUserId !== session.userId) {
      return errorResponse(
        c,
        403,
        "not_host_owner",
        "Remote access is available only to the host owner",
      );
    }
    try {
      const grant = await db.transaction(async (tx) => {
        const [device] = await tx
          .select()
          .from(deviceRows)
          .where(
            and(
              eq(deviceRows.userId, session.userId),
              eq(deviceRows.jkt, parsed.deviceJkt),
              isNull(deviceRows.revokedAt),
            ),
          )
          .limit(1)
          .for("update");
        if (!device) {
          throw new HostAuthDomainError(
            403,
            "device_not_registered",
            "The device is not registered or was revoked",
          );
        }
        const [row] = await tx
          .select()
          .from(hostRows)
          .where(eq(hostRows.id, candidateHost.id))
          .limit(1)
          .for("update");
        if (!row?.publicKeyJwk) {
          throw new HostAuthDomainError(409, "host_not_linked", "Host is not linked");
        }
        if (row.ownerUserId !== session.userId) {
          throw new HostAuthDomainError(
            403,
            "not_host_owner",
            "Host is not available to this user",
          );
        }
        await tx
          .update(deviceRows)
          .set({ lastUsedAt: new Date() })
          .where(eq(deviceRows.id, device.id));
        return hostGrants.issueGrant({
          userId: session.userId,
          host: hostRecordFromRow(row),
          deviceJkt: device.jkt,
        });
      });
      const body: GrantResponse = { grant };
      return c.json(body);
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.post("/hosts/:id/unlink", async (c) => {
    const id = c.req.param("id");
    const authorization = c.req.header("authorization");
    if (isHostProofAuthorization(authorization)) {
      try {
        return c.json({ host: await hostKeys.unlinkWithProof(authorization, id) });
      } catch (error) {
        return hostDomainError(c, error);
      }
    }
    const owned = await requireHostOwner(c, id);
    if (owned instanceof Response) return owned;
    try {
      return c.json({ host: await hostKeys.unlink(id) });
    } catch (error) {
      return hostDomainError(c, error);
    }
  });

  v1.delete("/hosts/:id", async (c) => {
    const id = c.req.param("id");
    const owned = await requireHostOwner(c, id);
    if (owned instanceof Response) return owned;
    await db.transaction(async (tx) => {
      // Keep the lock order host then revocation event so concurrent unlink and PATCH cannot deadlock in the opposite order.
      const [locked] = await tx
        .select({ id: hostRows.id })
        .from(hostRows)
        .where(eq(hostRows.id, id))
        .limit(1)
        .for("update");
      if (!locked) return;
      await writeRevocationEvents(tx, [
        {
          hostId: id,
          kind: "host_unlinked",
          subject: owned.session.userId,
        },
      ]);
      await deleteHostSecretRows(tx, id);
      await tx.delete(hostRows).where(eq(hostRows.id, id));
    });

    return c.body(null, 204);
  });

  /**
   * Not requireHostOwner: that gives an org-mate an honest 403 for a visible host,
   * but secrets never cross users, so non-owners get the same 404.
   */
  async function requireHostSecretsOwner(
    c: Context,
    hostId: string,
  ): Promise<{ session: OrgSession; hostId: string } | Response> {
    const session = await requireOrgSession(c, { freshMembership: true });
    if (session instanceof Response) return session;
    if (!isUuid(hostId)) return errorResponse(c, 404, "host_not_found", "Host not found");
    const [host] = await db
      .select({ ownerUserId: hostRows.ownerUserId })
      .from(hostRows)
      .where(eq(hostRows.id, hostId))
      .limit(1);
    if (!host || host.ownerUserId !== session.userId) {
      return errorResponse(c, 404, "host_not_found", "Host not found");
    }
    return { session, hostId };
  }

  v1.get("/hosts/:id/secrets", async (c) => {
    const owned = await requireHostSecretsOwner(c, c.req.param("id"));
    if (owned instanceof Response) return owned;
    const body: GetHostSecretResponse = {
      secret: await hostSecrets.read(owned.hostId, owned.session.userId),
    };
    return c.json(body);
  });

  v1.put("/hosts/:id/secrets", async (c) => {
    const parsed = await readRequestBody(c, PutHostSecretRequest);
    if (parsed instanceof Response) return parsed;
    // The sealed version is bound into the ciphertext AAD and the service cannot verify it, so reject a mismatched envelope version here.
    if (parsed.envelope.version !== parsed.expectedVersion + 1) {
      return errorResponse(
        c,
        400,
        "validation_failed",
        "Envelope version must be exactly one greater than expectedVersion",
      );
    }

    const owned = await requireHostSecretsOwner(c, c.req.param("id"));
    if (owned instanceof Response) return owned;
    if (!hostSecretWriteRateLimiter.tryConsume(`user:${owned.session.userId}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many secret writes — slow down");
    }

    const result = await hostSecrets.write({
      hostId: owned.hostId,
      ownerUserId: owned.session.userId,
      expectedVersion: parsed.expectedVersion,
      envelope: parsed.envelope,
    });
    if (!result.ok) {
      const body: HostSecretConflictBody = {
        error: "host_secret_version_conflict",
        message: "Host secrets changed since the version you read — re-read and retry",
        currentVersion: result.currentVersion,
      };
      return c.json(body, 409);
    }
    const body: PutHostSecretResponse = { secret: result.secret };
    return c.json(body);
  });

  v1.put("/sync-key-wraps", async (c) => {
    const session = await requireUserSession(c);
    if (session instanceof Response) return session;
    if (!hostSecretWriteRateLimiter.tryConsume(`user:${session.userId}`)) {
      return errorResponse(c, 429, "rate_limited", "Too many pairing uploads — slow down");
    }
    const parsed = await readRequestBody(c, PutSyncKeyWrapRequest);
    if (parsed instanceof Response) return parsed;

    const [recipient] = await db
      .select({ id: deviceRows.id })
      .from(deviceRows)
      .where(
        and(
          eq(deviceRows.id, parsed.recipientDeviceId),
          eq(deviceRows.userId, session.userId),
          isNull(deviceRows.revokedAt),
        ),
      )
      .limit(1);
    if (!recipient) {
      return errorResponse(c, 404, "sync_key_wrap_not_found", "No such device");
    }

    const { expiresAt } = await hostSecrets.putWrap({
      recipientDeviceId: recipient.id,
      ownerUserId: session.userId,
      wrap: parsed.wrap,
    });
    const body: PutSyncKeyWrapResponse = {
      recipientDeviceId: recipient.id,
      createdAt: new Date().toISOString(),
      expiresAt,
    };
    return c.json(body, 201);
  });

  v1.get("/sync-key-wraps/:deviceId", async (c) => {
    const session = await requireUserSession(c);
    if (session instanceof Response) return session;
    const deviceId = c.req.param("deviceId");
    // A malformed id would hit Postgres as a uuid comparison (a 500); it takes the same 404 as every miss
    // so a 400 does not hint at well-formed ids.
    if (!isUuid(deviceId)) {
      return errorResponse(
        c,
        404,
        "sync_key_wrap_not_found",
        "No wrapped sync key for this device",
      );
    }
    const taken = await hostSecrets.takeWrap(deviceId, session.userId);
    if (!taken) {
      return errorResponse(
        c,
        404,
        "sync_key_wrap_not_found",
        "No wrapped sync key for this device",
      );
    }
    const body: GetSyncKeyWrapResponse = { wrap: taken.wrap, createdAt: taken.createdAt };
    return c.json(body);
  });

  /** Minute replacement, not row upsert: a re-keyed minute (backfill re-attributing a deleted thread to unknown) would otherwise double-count. */
  v1.post("/usage", async (c) => {
    if (!usagePushRateLimiter.tryConsume(callerIp(c))) {
      return errorResponse(c, 429, "rate_limited", "Too many usage pushes — slow down");
    }

    // Deliberately cached membership: pushes are frequent, so a live provider call would put WorkOS on the hot path for no security gain.
    const session = await requireOrgSession(c);
    if (session instanceof Response) return session;

    const parsed = await readRequestBody(c, PushUsageRequest);
    if (parsed instanceof Response) return parsed;

    const uniqueMinutes = (minutes: readonly string[]): Date[] => [
      ...new Map(minutes.map((minute) => [new Date(minute).getTime(), new Date(minute)])).values(),
    ];
    const modelMinutes = uniqueMinutes(parsed.models.map((bucket) => bucket.minute));
    const skillMinutes = uniqueMinutes(parsed.skills.map((bucket) => bucket.minute));

    await db.transaction(async (tx) => {
      if (modelMinutes.length > 0) {
        await tx
          .delete(usageModelStats)
          .where(
            and(
              eq(usageModelStats.userId, session.userId),
              eq(usageModelStats.environmentId, parsed.environmentId),
              inArray(usageModelStats.minute, modelMinutes),
            ),
          );
      }
      if (parsed.models.length > 0) {
        await tx.insert(usageModelStats).values(
          parsed.models.map((bucket) => ({
            userId: session.userId,
            orgId: session.orgId,
            environmentId: parsed.environmentId,
            minute: new Date(bucket.minute),
            provider: bucket.provider,
            model: bucket.model,
            // '' not NULL: NULLs are distinct under the unique index and would duplicate the bucket on every push.
            reasoning: bucket.reasoning ?? "",
            tokens: bucket.tokens,
            turns: bucket.turns,
            prompts: bucket.prompts,
          })),
        );
      }
      if (skillMinutes.length > 0) {
        await tx
          .delete(usageSkillStats)
          .where(
            and(
              eq(usageSkillStats.userId, session.userId),
              eq(usageSkillStats.environmentId, parsed.environmentId),
              inArray(usageSkillStats.minute, skillMinutes),
            ),
          );
      }
      if (parsed.skills.length > 0) {
        await tx.insert(usageSkillStats).values(
          parsed.skills.map((bucket) => ({
            userId: session.userId,
            orgId: session.orgId,
            environmentId: parsed.environmentId,
            minute: new Date(bucket.minute),
            name: bucket.name,
            kind: bucket.kind,
            runs: bucket.runs,
          })),
        );
      }
    });

    const body: PushUsageResponse = { written: parsed.models.length + parsed.skills.length };
    return c.json(body, 202);
  });

  v1.get("/usage/summary", async (c) => {
    const session = await requireOrgSession(c);
    if (session instanceof Response) return session;

    // Clamped to real UTC offsets (UTC-12 to UTC+14) rather than refused: a 400 would hide the whole dashboard.
    const rawOffset = Number.parseInt(c.req.query("utcOffsetMinutes") ?? "0", 10);
    const offsetMinutes = Number.isFinite(rawOffset) ? Math.max(-720, Math.min(840, rawOffset)) : 0;
    const {
      models: modelRows,
      days: dayRows,
      hours: hourRows,
      environments: environmentRows,
    } = await readUsageStats(db, session.userId, offsetMinutes, "owner");

    const skills = await db
      .select({
        name: usageSkillStats.name,
        kind: usageSkillStats.kind,
        runs: sql<string>`COALESCE(SUM(${usageSkillStats.runs}), 0)`,
      })
      .from(usageSkillStats)
      .where(eq(usageSkillStats.userId, session.userId))
      .groupBy(usageSkillStats.name, usageSkillStats.kind)
      .orderBy(sql`SUM(${usageSkillStats.runs}) DESC`);

    const skillRows: UsageSummarySkill[] = skills.map((entry) => ({
      name: entry.name,
      kind: entry.kind,
      runs: Number(entry.runs),
    }));
    const body: UsageSummary = {
      lifetimeTokens: modelRows.reduce((total, entry) => total + entry.tokens, 0),
      lifetimePrompts: modelRows.reduce((total, entry) => total + entry.prompts, 0),
      lifetimeTurns: modelRows.reduce((total, entry) => total + entry.turns, 0),
      models: modelRows,
      days: dayRows,
      hours: hourRows,
      skills: skillRows,
      environments: environmentRows,
    };
    return c.json(body);
  });

  v1.get("/profiles", async (c) => {
    // The secret keeps the account list from being an open bulk endpoint; the 404 matches an unknown profile.
    if (
      profileProxySecret === undefined ||
      !secretHeaderMatches(profileProxySecret, c.req.header("x-synara-proxy-secret"))
    ) {
      return errorResponse(c, 404, "profile_not_found", "No public profile by that handle");
    }
    c.header("Cache-Control", "no-store");
    const rows = await db
      .select({ userId: profiles.userId, handle: profiles.handle })
      .from(profiles)
      .where(
        and(
          eq(profiles.public, true),
          sql`NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = ${profiles.userId})`,
        ),
      )
      .orderBy(profiles.createdAt, profiles.userId)
      .limit(PUBLIC_PROFILE_DIRECTORY_LIMIT);
    let listed = rows;
    if (deps.profileBillingEnforced === true) {
      try {
        if (!deps.billing) throw new Error("Billing is not configured");
        const access = await deps.billing.storedAccessByUser(rows.map((row) => row.userId));
        listed = rows.filter((row) =>
          isProfileBillingEntitled({ enforcementEnabled: true, stored: access.get(row.userId) }),
        );
      } catch {
        return errorResponse(
          c,
          503,
          "billing_unavailable",
          "Subscription verification is temporarily unavailable",
        );
      }
    }
    const body: PublicProfileDirectory = { handles: listed.map((row) => row.handle) };
    return c.json(body);
  });

  v1.get("/profiles/:handle", async (c) => {
    // x-synara-viewer-ip is client-controlled: it may only influence keying for the authenticated profiles app, or forged values bypass the limit.
    const rateKey = (() => {
      if (
        profileProxySecret !== undefined &&
        secretHeaderMatches(profileProxySecret, c.req.header("x-synara-proxy-secret"))
      ) {
        const viewer = c.req.header("x-synara-viewer-ip");
        const forwardable = viewer ? sanitizeForwardableIp(viewer) : undefined;
        if (forwardable) return `viewer:${forwardable}`;
      }
      return callerIp(c);
    })();
    if (!publicProfileRateLimiter.tryConsume(rateKey)) {
      return errorResponse(c, 429, "rate_limited", "Too many requests — slow down");
    }

    // Handles are stored lowercase, and a leading @ is tolerated because the public URL spells it that way.
    const handle = c.req.param("handle").replace(/^@/, "").toLowerCase();
    const [row] = await db.select().from(profiles).where(eq(profiles.handle, handle)).limit(1);
    let visible = false;
    if (row?.public) {
      const [deleting, entitled] = await Promise.all([
        accountDeletion.isDeleting(row.userId),
        profileOwnerEntitled(row.userId),
      ]);
      visible = !deleting && entitled;
    }
    if (!row || !visible) {
      return errorResponse(c, 404, "profile_not_found", "No public profile by that handle");
    }

    const {
      models: modelRows,
      days,
      hours: hourRows,
    } = await readUsageStats(db, row.userId, row.utcOffsetMinutes, "public");
    const heatmapRows = days.map(({ day, tokens, prompts }) => ({ day, tokens, prompts }));

    const peak = await publicPeakDay(db, row.userId, row.utcOffsetMinutes, days);
    const activeDays = heatmapRows
      .filter((entry) => entry.tokens > 0 || entry.prompts > 0)
      .map((entry) => entry.day)
      .sort();
    const dayMs = 24 * 60 * 60 * 1000;
    let longestStreakDays = 0;
    let run = 0;
    let previous: number | null = null;
    for (const day of activeDays) {
      const at = Date.parse(`${day}T00:00:00Z`);
      run = previous !== null && at - previous === dayMs ? run + 1 : 1;
      longestStreakDays = Math.max(longestStreakDays, run);
      previous = at;
    }
    const ownerToday = new Date(Date.now() + row.utcOffsetMinutes * 60_000)
      .toISOString()
      .slice(0, 10);
    const lastActive = activeDays[activeDays.length - 1];
    const currentStreakDays =
      lastActive !== undefined &&
      Date.parse(`${ownerToday}T00:00:00Z`) - Date.parse(`${lastActive}T00:00:00Z`) <= dayMs
        ? run
        : 0;

    const body: PublicProfile = {
      handle: row.handle,
      displayName: row.displayName,
      avatarColor: row.avatarColor,
      themeAccent: profileThemeAccent(row),
      accentColor: row.accentColor,
      socialLinks: storedSocialLinks(row.socialLinks),
      avatarUrl: resolvedAvatarUrl(row, row.avatarSsoUrl),
      createdAt: row.createdAt.toISOString(),
      lifetimeTokens: modelRows.reduce((total, entry) => total + entry.tokens, 0),
      lifetimePrompts: modelRows.reduce((total, entry) => total + entry.prompts, 0),
      lifetimeTurns: modelRows.reduce((total, entry) => total + entry.turns, 0),
      models: modelRows,
      heatmap: heatmapRows,
      localToday: ownerToday,
      peakDay: peak,
      hours: hourRows,
      currentStreakDays,
      longestStreakDays,
    };
    return c.json(body);
  });

  v1.get("/instance", (c) => {
    c.header("Cache-Control", "no-store");
    const body: InstanceInfo = {
      version: API_VERSION,
      ...verifier.describeInstanceAuth(),
      remoteBillingEnforced: deps.remoteBillingEnforced === true,
    };
    return c.json(body);
  });

  /** The OTP grant needs the client secret so this service proxies it; the emailed code is never written to a database, log or error. */
  const authFailureResponses: Record<
    AuthFailureReason,
    { status: ContentfulStatusCode; code: AccountErrorCode; message: string }
  > = {
    email_verification_required: {
      status: 403,
      code: "email_verification_required",
      message: "This account's email isn't verified — sign in with an emailed code instead",
    },
    sso_required: {
      status: 403,
      code: "sso_required",
      message: "That email's domain uses single sign-on — continue with your provider instead",
    },
    invalid_verification_code: {
      status: 401,
      code: "invalid_verification_code",
      message: "That code didn't work — check it and try again",
    },
    verification_expired: {
      status: 401,
      code: "invalid_verification_code",
      message: "That code has expired — request a new one and try again",
    },
    organization_selection_required: {
      status: 403,
      code: "multiple_organizations_unsupported",
      message: "Multiple workspaces aren't supported yet",
    },
  };

  function authErrorResponse(c: Context, error: unknown): Response {
    if (error instanceof IdentityAuthError) {
      const mapped = authFailureResponses[error.reason];
      return errorResponse(c, mapped.status, mapped.code, mapped.message);
    }
    // No body, no cause: the log line must not become the place a credential ends up.
    console.error("[api] authentication failed upstream");
    return errorResponse(c, 502, "internal_error", "Identity provider is unavailable");
  }

  async function sendOtp(c: Context) {
    if (!otpSendRateLimiter.tryConsume(callerIp(c))) {
      return errorResponse(c, 429, "rate_limited", "Too many code requests — wait a minute");
    }

    const parsed = await readRequestBody(c, OtpSendRequest, "An email address is required");
    if (parsed instanceof Response) return parsed;

    if (!perEmailSendRateLimiter.tryConsume(emailRateKey(parsed.email))) {
      return errorResponse(c, 429, "rate_limited", "Too many code requests — wait a minute");
    }

    try {
      const challenge = await verifier.createOtpChallenge({ email: parsed.email });
      const body: OtpSendResponse = { email: challenge.email, expiresAt: challenge.expiresAt };
      return c.json(body, 202);
    } catch (error) {
      return authErrorResponse(c, error);
    }
  }
  v1.post("/auth/otp/send", sendOtp);

  v1.post("/auth/otp/authenticate", async (c) => {
    if (!otpAuthenticateRateLimiter.tryConsume(callerIp(c))) {
      return errorResponse(c, 429, "rate_limited", "Too many attempts — wait a minute and retry");
    }

    const parsed = await readRequestBody(
      c,
      OtpAuthenticateRequest,
      "An email and 6-digit code are required",
    );
    if (parsed instanceof Response) return parsed;

    try {
      return c.json(
        authTokensBody(await verifier.authenticateWithOtp({ ...parsed, context: authContext(c) })),
      );
    } catch (error) {
      return authErrorResponse(c, error);
    }
  });

  function isWebCheckoutOrigin(c: Context): boolean {
    return Boolean(deps.webCheckoutOrigin && c.req.header("origin") === deps.webCheckoutOrigin);
  }

  v1.post("/billing/web-checkout/code", async (c) => {
    if (!isWebCheckoutOrigin(c))
      return errorResponse(c, 403, "unauthorized", "Checkout origin is not allowed");
    if (!deps.billing) return errorResponse(c, 503, "internal_error", "Billing is not configured");
    return sendOtp(c);
  });

  v1.post("/billing/web-checkout/start", async (c) => {
    if (!isWebCheckoutOrigin(c))
      return errorResponse(c, 403, "unauthorized", "Checkout origin is not allowed");
    const billing = deps.billing;
    if (!billing) return errorResponse(c, 503, "internal_error", "Billing is not configured");
    if (!otpAuthenticateRateLimiter.tryConsume(callerIp(c)))
      return errorResponse(c, 429, "rate_limited", "Too many attempts — wait a minute and retry");
    const body = await c.req.json().catch(() => null);
    if (!Schema.is(AccountWebCheckoutRequest)(body))
      return errorResponse(c, 400, "validation_failed", "An email, code and plan are required");

    let auth: AuthTokens;
    try {
      auth = await verifier.authenticateWithOtp({
        email: body.email,
        code: body.code,
        context: authContext(c),
      });
    } catch (error) {
      return authErrorResponse(c, error);
    }
    const session = await verifyDeviceSession(auth.accessToken);
    if (!session || session.userId !== auth.user.id)
      return errorResponse(c, 401, "unauthorized", "Not authenticated");

    return billingAction(c, session.userId, (userId) =>
      billing.checkout(userId, auth.user.email, body.interval, sanitizeForwardableIp(callerIp(c))),
    );
  });

  v1.post("/auth/authorize", async (c) => {
    if (!authorizeRateLimiter.tryConsume(callerIp(c))) {
      return errorResponse(c, 429, "rate_limited", "Too many sign-in requests");
    }

    const parsed = await readRequestBody(
      c,
      AuthorizeUrlRequest,
      "A provider, loopback redirect URI, code challenge, and state are required",
    );
    if (parsed instanceof Response) return parsed;

    if (!isLoopbackRedirectUri(parsed.redirectUri)) {
      return errorResponse(
        c,
        400,
        "validation_failed",
        "The redirect URI must be an http loopback address",
      );
    }

    const body: AuthorizeUrlResponse = { authorizeUrl: verifier.buildAuthorizeUrl(parsed) };
    return c.json(body);
  });

  v1.post("/auth/authorize/token", async (c) => {
    if (!otpAuthenticateRateLimiter.tryConsume(callerIp(c))) {
      return errorResponse(c, 429, "rate_limited", "Too many attempts — wait a minute and retry");
    }

    const parsed = await readRequestBody(
      c,
      AuthorizeTokenRequest,
      "An authorization code and its PKCE verifier are required",
    );
    if (parsed instanceof Response) return parsed;

    try {
      return c.json(
        authTokensBody(
          await verifier.exchangeAuthorizationCode({ ...parsed, context: authContext(c) }),
        ),
      );
    } catch (error) {
      return authErrorResponse(c, error);
    }
  });

  v1.post("/auth/refresh", async (c) => {
    if (!refreshRateLimiter.tryConsume(callerIp(c))) {
      // This token never reached the identity provider, unlike an upstream 429 whose rotation outcome the client cannot infer.
      c.header("Retry-After", "60");
      return errorResponse(
        c,
        429,
        "refresh_not_attempted",
        "Too many refresh attempts — wait a minute",
      );
    }

    const parsed = await readRequestBody(c, RefreshTokenRequest, "A refresh token is required");
    if (parsed instanceof Response) return parsed;

    try {
      const refreshed = await verifier.refreshTokens({
        refreshToken: parsed.refreshToken,
        ...(parsed.organizationId ? { organizationId: parsed.organizationId } : {}),
        context: authContext(c),
      });
      // The provider can still rotate a session while sign-out delivery is pending; check the verified session identity first.
      const session = await verifier.verifyAccessToken(refreshed.accessToken);
      if (session.userId !== refreshed.user.id)
        throw new IdentityProviderError(502, "Refreshed account identity did not match");
      if (await accountDeletion.isSessionFenced(session.userId, session.sessionId))
        throw new RefreshRejectedError();
      const body: RefreshTokenResponse = {
        ...authTokensBody(refreshed),
        ...(refreshed.organizationId ? { organizationId: refreshed.organizationId } : {}),
      };
      return c.json(body);
    } catch (error) {
      if (error instanceof RefreshRejectedError) {
        return errorResponse(c, 401, "unauthorized", "The session has expired — sign in again");
      }
      // Upstream 408/429 must not imply the refresh was rejected; only the terminal mapping lets a client discard its session.
      if (
        error instanceof IdentityProviderError &&
        (error.status === 408 || error.status === 429)
      ) {
        return errorResponse(
          c,
          error.status,
          error.status === 429 ? "rate_limited" : "internal_error",
          "Identity provider did not answer — retry shortly",
        );
      }
      return authErrorResponse(c, error);
    }
  });

  return v1;
}
