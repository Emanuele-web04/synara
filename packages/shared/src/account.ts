import {
  ArtifactShareResult,
  type ArtifactShareRequest,
  AccountBillingStatus,
  AccountBillingRedirect,
  type AccountBillingCheckoutRequest,
  DeleteAccountResponse,
  type DeleteAccountRequest,
  RemoteTunnelResponse,
  SaveInboxRecapRequest,
  SavedInboxRecap,
  ListSavedInboxRecapsResponse,
  type ListSavedInboxRecapsInput,
  RemotePairingBundle,
  RemotePairingCodeResult,
  AccountErrorCode as AccountErrorCodeSchema,
  type AccountErrorCode,
  AccountErrorBody,
  AccountHost,
  type AccountHostEndpoint,
  type AccountMe,
  AccountMe as AccountMeSchema,
  type InstanceInfo,
  InstanceInfo as InstanceInfoSchema,
  type AuthTokensResponse,
  AuthTokensResponse as AuthTokensResponseSchema,
  type AuthorizeTokenRequest,
  type AuthorizeUrlRequest,
  type AuthorizeUrlResponse,
  AuthorizeUrlResponse as AuthorizeUrlResponseSchema,
  type ListHostsResponse,
  ListHostsResponse as ListHostsResponseSchema,
  OrganizationRequiredBody,
  type OrganizationMemberCountResponse,
  OrganizationMemberCountResponse as OrganizationMemberCountResponseSchema,
  type OrganizationSummary,
  type OtpAuthenticateRequest,
  type OtpSendRequest,
  type OtpSendResponse,
  OtpSendResponse as OtpSendResponseSchema,
  RefreshTokenResponse as RefreshTokenResponseSchema,
  type PublicProfile,
  PublicProfile as PublicProfileSchema,
  type PushUsageRequest,
  type PushUsageResponse,
  PushUsageResponse as PushUsageResponseSchema,
  type UsageSummary,
  UsageSummary as UsageSummarySchema,
  type ApiJwks,
  ApiJwks as ApiJwksSchema,
  type HostAuthorizationSnapshot,
  HostAuthorizationSnapshot as HostAuthorizationSnapshotSchema,
  type GrantResponse,
  GrantResponse as GrantResponseSchema,
  type ListDevicesResponse,
  ListDevicesResponse as ListDevicesResponseSchema,
  type LinkCompleteRequest,
  type LinkCompleteResponse,
  LinkCompleteResponse as LinkCompleteResponseSchema,
  type LinkDeviceApproveRequest,
  type LinkDeviceStartResponse,
  LinkDeviceStartResponse as LinkDeviceStartResponseSchema,
  type LinkDeviceTokenRequest,
  type LinkDeviceTokenResponse,
  LinkDeviceTokenResponse as LinkDeviceTokenResponseSchema,
  type LinkStartRequest,
  type LinkStartResponse,
  LinkStartResponse as LinkStartResponseSchema,
  type RegisterDeviceResponse,
  RegisterDeviceResponse as RegisterDeviceResponseSchema,
  type UpdateHostRequest,
  type UpdateOrganizationRequest,
  type UpdateProfileRequest,
  type GetHostSecretResponse,
  GetHostSecretResponse as GetHostSecretResponseSchema,
  type PutHostSecretRequest,
  type PutHostSecretResponse,
  PutHostSecretResponse as PutHostSecretResponseSchema,
  type PutSyncKeyWrapRequest,
  type PutSyncKeyWrapResponse,
  PutSyncKeyWrapResponse as PutSyncKeyWrapResponseSchema,
  type GetSyncKeyWrapResponse,
  GetSyncKeyWrapResponse as GetSyncKeyWrapResponseSchema,
} from "@synara/contracts";
import { Option, Schema } from "effect";

/** Environment variable that points every client at a different account service. */
export const ACCOUNT_URL_ENV_NAME = "SYNARA_ACCOUNT_URL";

/**
 * The hosted Synara account service. Declared here, once, because both callers
 * — the `synara auth` CLI flow and the server's in-app account session — must
 * agree on which service the stored credentials belong to; a second copy would
 * eventually point one of them somewhere else.
 */
export const DEFAULT_ACCOUNT_URL = "https://api.synara.vrbty.dev";

export interface AccountUrlResolutionInput {
  readonly flag?: string | undefined;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * The account service the operator explicitly chose, or `undefined` when they
 * chose none. Distinct from {@link resolveAccountUrl} because the CLI has to
 * be able to tell "unconfigured" from "configured to the default": a flow that
 * silently fell back would tell a user they are not signed in to a service
 * they never meant to use.
 */
export function resolveConfiguredAccountUrl(input: AccountUrlResolutionInput): string | undefined {
  const env = input.env ?? process.env;
  const flag = input.flag?.trim();
  const configured = flag || env[ACCOUNT_URL_ENV_NAME]?.trim() || undefined;
  return configured === undefined ? undefined : accountIdentityUrl(configured, env);
}

/**
 * Environment variable naming the API issuer (`<origin>/api/v1`) of the
 * account service that {@link ACCOUNT_URL_ENV_NAME} serves, when the two
 * differ.
 *
 * Stored credentials, host links, device registrations and pairings are bound
 * to the issuer, which clients derive from the account URL they store. When an
 * account service moves to a new address but keeps its issuer, setting this
 * keeps every existing sign-in and pairing valid: the issuer's origin stays the
 * stored identity, and only requests go to the configured address. Operator
 * configuration is the only thing that can establish this alias; nothing an
 * account server returns does.
 */
export const ACCOUNT_ISSUER_ENV_NAME = "SYNARA_ACCOUNT_ISSUER";

const ACCOUNT_API_PATH = "/api/v1";

/** An account service origin without credentials, path, query or fragment. */
function accountOrigin(value: string): string | undefined {
  const url = URL.parse(value.trim());
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search ||
    url.hash
  ) {
    return undefined;
  }
  return url.origin;
}

/**
 * The configured address/identity pair, or `undefined` when no valid alias is
 * configured. Both must be plain origins; an invalid issuer disables the alias
 * rather than guessing, which leaves the configured address as the identity.
 */
export function resolveAccountUrlAlias(
  env: NodeJS.ProcessEnv = process.env,
): { readonly identityUrl: string; readonly transportUrl: string } | undefined {
  const issuer = env[ACCOUNT_ISSUER_ENV_NAME]?.trim();
  const configured = env[ACCOUNT_URL_ENV_NAME]?.trim();
  if (!issuer || !configured) return undefined;
  const issuerUrl = URL.parse(issuer.replace(/\/+$/, ""));
  if (
    !issuerUrl ||
    issuerUrl.pathname !== ACCOUNT_API_PATH ||
    issuerUrl.username ||
    issuerUrl.password ||
    issuerUrl.search ||
    issuerUrl.hash
  ) {
    return undefined;
  }
  const identityUrl = accountOrigin(issuerUrl.origin);
  const transportUrl = accountOrigin(configured);
  if (!identityUrl || !transportUrl || identityUrl === transportUrl) return undefined;
  // An alias never downgrades the transport below the identity's scheme.
  if (URL.parse(identityUrl)?.protocol === "https:" && !transportUrl.startsWith("https:")) {
    return undefined;
  }
  return { identityUrl, transportUrl };
}

/**
 * The account URL to store and derive the issuer from: the configured
 * address maps to its identity; every other URL is returned unchanged.
 */
export function accountIdentityUrl(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const alias = resolveAccountUrlAlias(env);
  return alias && accountOrigin(url) === alias.transportUrl ? alias.identityUrl : url;
}

/**
 * The address to send requests to for a stored account URL: the configured
 * identity maps to the configured address; every other URL is returned
 * unchanged, so self-hosted and legacy sessions keep their own server.
 */
export function accountTransportUrl(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const alias = resolveAccountUrlAlias(env);
  return alias && accountOrigin(url) === alias.identityUrl ? alias.transportUrl : url;
}

/** The account service to talk to, falling back to the hosted one. */
export function resolveAccountUrl(input: AccountUrlResolutionInput = {}): string {
  return resolveConfiguredAccountUrl(input) ?? DEFAULT_ACCOUNT_URL;
}

/**
 * Per-attempt deadline on cheap account-service requests. A connection that
 * is accepted and then stalls must fail the one attempt, not pin the caller
 * (a CLI command, a WebSocket RPC) forever.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Per-attempt deadline on the GRANT-consuming requests: OTP redemption, the
 * PKCE code exchange, and the one-off workspace exchange at sign-in.
 * Longer than {@link REQUEST_TIMEOUT_MS}, and deliberately longer than the
 * account service's own upstream grant deadline (45s): these requests spend a
 * single-use credential, so this client must never give up before the service
 * has — aborting first is how a slow-but-successful grant turns into "error"
 * shown to a user who is actually signed in.
 */
export const GRANT_REQUEST_TIMEOUT_MS = 60_000;

// Leave room for the API's 25-second WorkOS budget and for the desktop to
// dispatch a replay before WorkOS's 30-second grace period closes.
const SESSION_REFRESH_TIMEOUT_MS = 26_000;

type FetchLike = typeof fetch;

const UpdateHostResponse = Schema.Struct({ host: AccountHost });

/** Error thrown by every {@link AccountClient} method on a non-2xx response. */
export class AccountApiError extends Error {
  readonly code: AccountErrorCode;
  readonly status: number;

  constructor(params: { code: AccountErrorCode; status: number; message: string }) {
    super(params.message);
    this.name = "AccountApiError";
    this.code = params.code;
    this.status = params.status;
  }
}

/**
 * Thrown when the account refuses a call because the token is not scoped to a
 * workspace the caller belongs to. Recoverable, unlike a plain
 * {@link AccountApiError}: `organizations` is what the caller may refresh
 * into, so the cure is a refresh carrying `organizationId` and a retry — never
 * a fresh sign-in.
 */
export class OrganizationRequiredError extends Error {
  readonly organizations: readonly OrganizationSummary[];

  constructor(params: { message: string; organizations: readonly OrganizationSummary[] }) {
    super(params.message);
    this.name = "OrganizationRequiredError";
    this.organizations = params.organizations;
  }
}

export interface AuthTokenSuccess {
  accessToken: string;
  refreshToken: string;
  user: { id: string; email: string; name?: string | undefined };
}

/**
 * Rewrites the 404 a proxied auth route gets from a pre-proxy account
 * service into an actionable answer. V1 has no capability negotiation
 * (deploy ordering is api-before-clients; see the design spec), so the one
 * skew that can happen — a new client against an old api during a rolling
 * deploy or rollback — must read as "the account service is out of date",
 * not as a mysterious unknown-route failure mid-sign-in.
 */
function withProxySkewError<A>(promise: Promise<A>): Promise<A> {
  return promise.catch((error: unknown) => {
    if (error instanceof AccountApiError && error.status === 404) {
      throw new AccountApiError({
        code: "internal_error",
        status: 404,
        message:
          "The account service does not support this sign-in flow yet — it is likely an older version. Update the account service (or wait for its deploy to finish) and try again.",
      });
    }
    throw error;
  });
}

function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function hostProofHeaders(proof: string): Record<string, string> {
  return { authorization: `HostProof ${proof}` };
}

export interface CreateAccountClientOptions {
  baseUrl: string;
  fetch?: FetchLike;
}

export interface RefreshAccessTokenOptions {
  refreshToken: string;
  /** Override for the one-off exchange that scopes a new sign-in. */
  timeoutMs?: number;
  /**
   * Which workspace to authenticate into. The resulting access token carries
   * the organization claim the account authorizes on — so a refresh without
   * this yields a token the host routes will refuse.
   */
  organizationId?: string;
}

export const RemoteEntitlement = Schema.Struct({
  admitted: Schema.Literal(true),
  leaseSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 })),
});
export type RemoteEntitlement = typeof RemoteEntitlement.Type;

export interface AccountClient {
  instance(): Promise<InstanceInfo>;
  /**
   * Asks the account service to email a 6-digit sign-in code. Resolves with
   * the address echo and code expiry — deliberately the same answer whether
   * or not the address has an account.
   */
  sendOtp(request: OtpSendRequest): Promise<OtpSendResponse>;
  /**
   * In-app OTP sign-in: redeems the emailed 6-digit code. The code is a
   * credential forwarded to the account service and held nowhere: do not log
   * the argument, and do not retain it past the call. A refused code rejects
   * with `invalid_verification_code`.
   */
  authenticateOtp(request: OtpAuthenticateRequest): Promise<AuthTokensResponse>;
  me(token: string): Promise<AccountMe>;
  recordOpening(token: string): Promise<void>;
  /** A background entitlement refresh skips price cards on servers that support it. */
  billingStatus(token: string, view?: "entitlement"): Promise<AccountBillingStatus>;
  /**
   * Whether this account may use remote access now (Alto when enforced, otherwise the beta
   * allowlist). Desktop-managed SSH hosts never call the API, so their desktop asks (ADR 0017).
   * Refusals reject with `subscription_required`, `billing_unavailable` or `not_host_owner`.
   */
  remoteEntitlement(token: string): Promise<RemoteEntitlement>;
  billingCheckout(
    token: string,
    input: AccountBillingCheckoutRequest,
  ): Promise<AccountBillingRedirect>;
  billingPortal(token: string): Promise<AccountBillingRedirect>;
  deleteAccount(token: string, input: DeleteAccountRequest): Promise<void>;
  artifactShare(token: string, input: ArtifactShareRequest): Promise<ArtifactShareResult>;
  saveInboxRecap(token: string, request: SaveInboxRecapRequest): Promise<SavedInboxRecap>;
  /** Background upsert; respects deleted days instead of restoring them. */
  syncInboxRecap(token: string, request: SaveInboxRecapRequest): Promise<void>;
  listInboxRecaps(
    token: string,
    input: ListSavedInboxRecapsInput,
  ): Promise<ListSavedInboxRecapsResponse>;
  deleteInboxRecap(token: string, id: string): Promise<void>;
  /** Upserts the caller's profile. Rejects a changed handle; V1 handles are immutable. */
  updateProfile(token: string, request: UpdateProfileRequest): Promise<AccountMe>;
  /**
   * Uploads a profile avatar image (webp/jpeg/png, ≤300KB on the service
   * side) and switches the avatar source to "uploaded". Rejects with a 503
   * AccountApiError when the deployment has no S3-compatible avatar storage
   * configured, and 404 `profile_not_found` before onboarding.
   */
  uploadAvatar(token: string, bytes: Uint8Array, contentType: string): Promise<AccountMe>;
  /** Removes the uploaded avatar and reverts the source to "sso". */
  deleteAvatar(token: string): Promise<AccountMe>;
  /** Renames the workspace — the WorkOS organization the token is scoped to. */
  updateOrganization(token: string, request: UpdateOrganizationRequest): Promise<AccountMe>;
  /** Bounded at two: callers only distinguish personal from multi-member workspaces. */
  countOrganizationMembers(token: string): Promise<number>;
  listHosts(token: string): Promise<ListHostsResponse>;
  registerDevice(token: string, proof: string): Promise<RegisterDeviceResponse>;
  listDevices(token: string): Promise<ListDevicesResponse>;
  revokeDevice(token: string, deviceId: string): Promise<void>;
  revokeDeviceAccountSessions(
    token: string,
    deviceId: string,
  ): Promise<{ confirmed: number; pending: number }>;
  startHostLink(token: string, request: LinkStartRequest): Promise<LinkStartResponse>;
  completeHostLink(request: LinkCompleteRequest): Promise<LinkCompleteResponse>;
  startDeviceHostLink(): Promise<LinkDeviceStartResponse>;
  approveDeviceHostLink(token: string, request: LinkDeviceApproveRequest): Promise<void>;
  exchangeDeviceHostLink(request: LinkDeviceTokenRequest): Promise<LinkDeviceTokenResponse>;
  getApiJwks(): Promise<ApiJwks>;
  replaceHostEndpoints(
    hostProof: string,
    hostId: string,
    endpoints: readonly AccountHostEndpoint[],
    appVersion?: string,
  ): Promise<AccountHost>;
  publishRemotePairingCode(
    hostProof: string,
    hostId: string,
    bundle: RemotePairingBundle,
  ): Promise<typeof RemotePairingCodeResult.Type>;
  cancelRemotePairingCode(hostProof: string, hostId: string, inviteId: string): Promise<void>;
  redeemRemotePairingCode(
    token: string,
    input: { code: string; deviceJkt: string; proof: string },
  ): Promise<RemotePairingBundle>;
  provisionRemoteTunnel(
    hostProof: string,
    hostId: string,
    originPort: number,
    signal?: AbortSignal,
  ): Promise<RemoteTunnelResponse>;
  disableRemoteTunnel(hostProof: string, hostId: string, tunnelId?: string): Promise<void>;
  getHostAuthorization(
    hostProof: string,
    hostId: string,
    signal?: AbortSignal,
  ): Promise<HostAuthorizationSnapshot>;
  acknowledgeDeviceRevocations(
    hostProof: string,
    hostId: string,
    deviceJkts: readonly string[],
    signal?: AbortSignal,
  ): Promise<void>;
  unlinkHost(hostProof: string, hostId: string): Promise<AccountHost>;
  updateHost(token: string, hostId: string, request: UpdateHostRequest): Promise<AccountHost>;
  deleteHost(token: string, hostId: string): Promise<void>;
  requestGrant(token: string, hostId: string, deviceJkt: string): Promise<GrantResponse>;
  getHostSecret(token: string, hostId: string): Promise<GetHostSecretResponse>;
  putHostSecret(
    token: string,
    hostId: string,
    request: PutHostSecretRequest,
  ): Promise<PutHostSecretResponse>;
  putSyncKeyWrap(token: string, request: PutSyncKeyWrapRequest): Promise<PutSyncKeyWrapResponse>;
  takeSyncKeyWrap(token: string, deviceId: string): Promise<GetSyncKeyWrapResponse>;
  /**
   * Pushes a batch of per-minute usage buckets. Buckets carry ABSOLUTE
   * values and the service upserts, so re-pushing a bucket — a retry, or the
   * same minute growing across pushes — is idempotent. Authenticated with
   * the user access token: usage accrues to the person, not the machine.
   */
  pushUsage(token: string, request: PushUsageRequest): Promise<PushUsageResponse>;
  /**
   * The signed-in owner's account-wide usage, days/hours localized to
   * `utcOffsetMinutes` — the "Account" side of the usage tab's toggle.
   */
  getUsageSummary(token: string, utcOffsetMinutes: number): Promise<UsageSummary>;
  /**
   * The public profile behind a handle, or an AccountApiError with status
   * 404 when the handle is unknown OR its owner keeps the profile private —
   * deliberately indistinguishable, so this route is not a handle oracle
   * beyond what the owner chose to publish.
   */
  getPublicProfile(handle: string): Promise<PublicProfile>;
  /**
   * Asks the account service for the provider's PKCE authorize URL — the
   * desktop SSO path. Only the S256 challenge and state travel; the verifier
   * stays with the caller until the exchange.
   */
  requestAuthorizeUrl(request: AuthorizeUrlRequest): Promise<AuthorizeUrlResponse>;
  /**
   * Exchanges the loopback callback's authorization code for a token pair,
   * proving possession with the PKCE verifier. Both fields are single-use
   * credentials: do not log the argument, and do not retain it past the call.
   */
  exchangeAuthorizeCode(request: AuthorizeTokenRequest): Promise<AuthTokensResponse>;
  /**
   * Redeems the refresh token through the account service for a rotated
   * pair. A 401 means the session is terminally dead (only a fresh sign-in
   * recovers); a 5xx says nothing about the token.
   */
  refreshAccessToken(options: RefreshAccessTokenOptions): Promise<AuthTokenSuccess>;
}

export function createAccountClient(options: CreateAccountClientOptions): AccountClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchFn = options.fetch ?? fetch;

  /**
   * The error a failed response represents. Tried in order of specificity:
   * `organization_required` also decodes as the generic error body (it is a
   * real error code), so checking it second would collapse a recoverable
   * workspace prompt into an opaque 403.
   */
  async function toRequestError(
    response: Response,
  ): Promise<AccountApiError | OrganizationRequiredError> {
    const raw: unknown = await response.json().catch(() => null);

    const organizationRequired = Schema.decodeUnknownOption(OrganizationRequiredBody)(raw);
    if (Option.isSome(organizationRequired)) {
      return new OrganizationRequiredError({
        message: organizationRequired.value.message,
        organizations: organizationRequired.value.organizations,
      });
    }

    const decoded = Schema.decodeUnknownOption(AccountErrorBody)(raw);
    if (Option.isSome(decoded)) {
      return new AccountApiError({
        code: decoded.value.error,
        status: response.status,
        message: decoded.value.message,
      });
    }

    if (raw !== null && typeof raw === "object") {
      const obj = raw as Record<string, unknown>;
      const message =
        typeof obj.message === "string"
          ? obj.message
          : typeof obj.error_description === "string"
            ? obj.error_description
            : undefined;
      if (message !== undefined) {
        const code = typeof obj.error === "string" ? obj.error : undefined;
        return new AccountApiError({
          code:
            code !== undefined && Schema.is(AccountErrorCodeSchema)(code) ? code : "internal_error",
          status: response.status,
          message,
        });
      }
    }

    return new AccountApiError({
      code: "internal_error",
      status: response.status,
      message: `Request failed with status ${response.status}`,
    });
  }

  /**
   * One bounded attempt. A timeout becomes a 408 {@link AccountApiError} —
   * the transient classification (`withFreshAccessToken` treats 408 as "the
   * provider did not answer", never as a refusal of the stored session), and
   * a message that names only the path, since request bodies on credential
   * routes carry secrets.
   */
  async function boundedFetch(
    path: string,
    init: RequestInit,
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    try {
      return await fetchFn(`${baseUrl}${path}`, {
        ...init,
        signal: init.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (
        error instanceof DOMException &&
        (error.name === "TimeoutError" || error.name === "AbortError")
      ) {
        throw new AccountApiError({
          code: "internal_error",
          status: 408,
          message: `Request to ${path} timed out`,
        });
      }
      throw error;
    }
  }

  async function requestJson<S extends Schema.Top & { readonly DecodingServices: never }>(
    path: string,
    init: RequestInit,
    schema: S,
    timeoutMs?: number,
  ): Promise<S["Type"]> {
    const response = await boundedFetch(path, init, timeoutMs);
    if (!response.ok) {
      throw await toRequestError(response);
    }
    const json: unknown = await response.json();
    return Schema.decodeUnknownSync(schema)(json);
  }

  async function requestEmpty(
    path: string,
    init: RequestInit,
    expectedStatus?: number,
  ): Promise<void> {
    const response = await boundedFetch(path, init);
    if (!response.ok) {
      throw await toRequestError(response);
    }
    if (expectedStatus !== undefined && response.status !== expectedStatus) {
      throw new AccountApiError({
        code: "internal_error",
        status: 502,
        message: "The account service did not acknowledge the save.",
      });
    }
  }

  return {
    async instance() {
      return requestJson("/api/v1/instance", { method: "GET" }, InstanceInfoSchema);
    },

    async sendOtp(request) {
      return requestJson(
        "/api/v1/auth/otp/send",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        OtpSendResponseSchema,
      );
    },

    async authenticateOtp(request) {
      return requestJson(
        "/api/v1/auth/otp/authenticate",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        AuthTokensResponseSchema,
        // Grant-consuming: never abort before the service's upstream deadline.
        GRANT_REQUEST_TIMEOUT_MS,
      );
    },

    async requestAuthorizeUrl(request) {
      return withProxySkewError(
        requestJson(
          "/api/v1/auth/authorize",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request),
          },
          AuthorizeUrlResponseSchema,
        ),
      );
    },

    async exchangeAuthorizeCode(request) {
      return withProxySkewError(
        requestJson(
          "/api/v1/auth/authorize/token",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request),
          },
          AuthTokensResponseSchema,
          // Grant-consuming: the authorization code is single-use.
          GRANT_REQUEST_TIMEOUT_MS,
        ),
      );
    },

    async me(token) {
      return requestJson(
        "/api/v1/me",
        { method: "GET", headers: authHeaders(token) },
        AccountMeSchema,
      );
    },

    async artifactShare(token, input) {
      return requestJson(
        `/api/v1/artifacts/${encodeURIComponent(input.artifactId)}`,
        input.action === "publish"
          ? {
              method: "PUT",
              headers: { ...authHeaders(token), "content-type": "application/json" },
              body: JSON.stringify(input.snapshot),
            }
          : { method: input.action === "status" ? "GET" : "DELETE", headers: authHeaders(token) },
        ArtifactShareResult,
      );
    },
    async saveInboxRecap(token, request) {
      return requestJson(
        "/api/v1/inbox/recaps",
        {
          method: "PUT",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        SavedInboxRecap,
      );
    },
    async syncInboxRecap(token, request) {
      await requestEmpty(
        "/api/v1/inbox/recaps/sync",
        {
          method: "POST",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        204,
      );
    },
    async listInboxRecaps(token, input) {
      const query = new URLSearchParams();
      if (input.limit !== undefined) query.set("limit", String(input.limit));
      if (input.cursor !== undefined) query.set("cursor", input.cursor);
      return requestJson(
        `/api/v1/inbox/recaps?${query}`,
        {
          method: "GET",
          headers: authHeaders(token),
        },
        ListSavedInboxRecapsResponse,
      );
    },
    async deleteInboxRecap(token, id) {
      await requestEmpty(`/api/v1/inbox/recaps/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: authHeaders(token),
      });
    },

    async updateProfile(token, request) {
      return requestJson(
        "/api/v1/profile",
        {
          method: "PUT",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        AccountMeSchema,
      );
    },

    async recordOpening(token) {
      await requestJson(
        "/api/v1/account-activity/open",
        { method: "POST", headers: authHeaders(token), redirect: "error" },
        Schema.Struct({ recorded: Schema.Literal(true) }),
        8_000,
      );
    },
    billingStatus(token, view) {
      // Older servers ignore the query and return the normal, compatible status.
      return requestJson(
        view === "entitlement"
          ? "/api/v1/billing/status?view=entitlement"
          : "/api/v1/billing/status",
        { method: "GET", headers: authHeaders(token) },
        AccountBillingStatus,
      );
    },
    remoteEntitlement(token) {
      return requestJson(
        "/api/v1/remote/entitlement",
        { method: "GET", headers: authHeaders(token) },
        RemoteEntitlement,
      );
    },
    billingCheckout(token, input) {
      return requestJson(
        "/api/v1/billing/checkout",
        {
          method: "POST",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(input),
        },
        AccountBillingRedirect,
      );
    },
    billingPortal(token) {
      return requestJson(
        "/api/v1/billing/portal",
        { method: "POST", headers: authHeaders(token) },
        AccountBillingRedirect,
      );
    },

    async uploadAvatar(token, bytes, contentType) {
      return requestJson(
        "/api/v1/profile/avatar",
        {
          method: "PUT",
          headers: { ...authHeaders(token), "content-type": contentType },
          // A plain ArrayBuffer-backed copy of exactly the view's bytes:
          // fetch implementations disagree about Uint8Array views over
          // SharedArrayBuffer or offset views, and slicing the view (not its
          // buffer) never leaks a pooled Buffer's neighboring bytes.
          body: new Uint8Array(bytes).buffer,
        },
        AccountMeSchema,
      );
    },

    async deleteAccount(token, input) {
      await requestJson(
        "/api/v1/me",
        {
          method: "DELETE",
          headers: authHeaders(token),
          body: JSON.stringify(input),
        },
        DeleteAccountResponse,
      );
    },

    async deleteAvatar(token) {
      return requestJson(
        "/api/v1/profile/avatar",
        { method: "DELETE", headers: authHeaders(token) },
        AccountMeSchema,
      );
    },

    async updateOrganization(token, request) {
      return requestJson(
        "/api/v1/organization",
        {
          method: "PATCH",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        AccountMeSchema,
      );
    },

    async countOrganizationMembers(token) {
      const response: OrganizationMemberCountResponse = await requestJson(
        "/api/v1/organization/member-count",
        { method: "GET", headers: authHeaders(token) },
        OrganizationMemberCountResponseSchema,
      );
      return response.organizationMemberCount;
    },

    async listHosts(token) {
      return requestJson(
        "/api/v1/hosts",
        { method: "GET", headers: authHeaders(token) },
        ListHostsResponseSchema,
      );
    },

    async registerDevice(token, proof) {
      return requestJson(
        "/api/v1/devices",
        {
          method: "POST",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify({ proof }),
        },
        RegisterDeviceResponseSchema,
      );
    },

    async listDevices(token) {
      return requestJson(
        "/api/v1/devices",
        { method: "GET", headers: authHeaders(token) },
        ListDevicesResponseSchema,
      );
    },

    async revokeDeviceAccountSessions(token, deviceId) {
      return requestJson(
        `/api/v1/devices/${encodeURIComponent(deviceId)}/account-sessions`,
        { method: "DELETE", headers: authHeaders(token) },
        Schema.Struct({
          confirmed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          pending: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        }),
      );
    },

    async revokeDevice(token, deviceId) {
      await requestEmpty(`/api/v1/devices/${encodeURIComponent(deviceId)}`, {
        method: "DELETE",
        headers: authHeaders(token),
      });
    },

    async startHostLink(token, request) {
      return requestJson(
        "/api/v1/hosts/link/start",
        {
          method: "POST",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        LinkStartResponseSchema,
      );
    },

    async completeHostLink(request) {
      return requestJson(
        "/api/v1/hosts/link/complete",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        LinkCompleteResponseSchema,
      );
    },

    async startDeviceHostLink() {
      return requestJson(
        "/api/v1/hosts/link/device",
        { method: "POST" },
        LinkDeviceStartResponseSchema,
      );
    },

    async approveDeviceHostLink(token, request) {
      await requestEmpty("/api/v1/hosts/link/approve", {
        method: "POST",
        headers: { ...authHeaders(token), "content-type": "application/json" },
        body: JSON.stringify(request),
      });
    },

    async exchangeDeviceHostLink(request) {
      return requestJson(
        "/api/v1/hosts/link/device/token",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        LinkDeviceTokenResponseSchema,
      );
    },

    async getApiJwks() {
      return requestJson("/api/v1/keys/jwks", { method: "GET" }, ApiJwksSchema);
    },

    async replaceHostEndpoints(hostProof, hostId, endpoints, appVersion) {
      const decoded = await requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/endpoints`,
        {
          method: "PUT",
          headers: { ...hostProofHeaders(hostProof), "content-type": "application/json" },
          body: JSON.stringify({ endpoints, appVersion }),
        },
        UpdateHostResponse,
      );
      return decoded.host;
    },

    async publishRemotePairingCode(hostProof, hostId, bundle) {
      return requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/pairing-codes`,
        {
          method: "POST",
          headers: { ...hostProofHeaders(hostProof), "content-type": "application/json" },
          body: JSON.stringify(bundle),
        },
        RemotePairingCodeResult,
      );
    },
    async cancelRemotePairingCode(hostProof, hostId, inviteId) {
      await requestEmpty(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/pairing-codes/${encodeURIComponent(inviteId)}`,
        { method: "DELETE", headers: hostProofHeaders(hostProof) },
      );
    },
    async redeemRemotePairingCode(token, input) {
      return requestJson(
        "/api/v1/remote/pairing-codes/redeem",
        {
          method: "POST",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(input),
        },
        RemotePairingBundle,
      );
    },
    async provisionRemoteTunnel(hostProof, hostId, originPort, signal) {
      return requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/tunnel`,
        {
          method: "POST",
          headers: { ...hostProofHeaders(hostProof), "content-type": "application/json" },
          body: JSON.stringify({ originPort }),
          ...(signal ? { signal } : {}),
        },
        RemoteTunnelResponse,
        90_000,
      );
    },
    async disableRemoteTunnel(hostProof, hostId, tunnelId) {
      await requestEmpty(`/api/v1/hosts/${encodeURIComponent(hostId)}/tunnel`, {
        method: "DELETE",
        headers: { ...hostProofHeaders(hostProof), "content-type": "application/json" },
        body: JSON.stringify(tunnelId ? { tunnelId } : {}),
      });
    },

    async acknowledgeDeviceRevocations(hostProof, hostId, deviceJkts, signal) {
      await requestEmpty(`/api/v1/hosts/${encodeURIComponent(hostId)}/device-revocations/ack`, {
        method: "POST",
        headers: { ...hostProofHeaders(hostProof), "content-type": "application/json" },
        body: JSON.stringify({ deviceJkts }),
        ...(signal ? { signal } : {}),
      });
    },

    async getHostAuthorization(hostProof, hostId, signal) {
      return requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/authorization`,
        { method: "GET", headers: hostProofHeaders(hostProof), ...(signal ? { signal } : {}) },
        HostAuthorizationSnapshotSchema,
      );
    },

    async unlinkHost(hostProof, hostId) {
      const decoded = await requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/unlink`,
        { method: "POST", headers: hostProofHeaders(hostProof) },
        UpdateHostResponse,
      );
      return decoded.host;
    },

    async updateHost(token, hostId, request) {
      const decoded = await requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}`,
        {
          method: "PATCH",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        UpdateHostResponse,
      );
      return decoded.host;
    },

    async deleteHost(token, hostId) {
      await requestEmpty(`/api/v1/hosts/${encodeURIComponent(hostId)}`, {
        method: "DELETE",
        headers: authHeaders(token),
      });
    },

    async requestGrant(token, hostId, deviceJkt) {
      return requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/grant`,
        {
          method: "POST",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify({ deviceJkt }),
        },
        GrantResponseSchema,
      );
    },

    async getHostSecret(token, hostId) {
      return requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/secrets`,
        { method: "GET", headers: authHeaders(token) },
        GetHostSecretResponseSchema,
      );
    },

    async putHostSecret(token, hostId, request) {
      return requestJson(
        `/api/v1/hosts/${encodeURIComponent(hostId)}/secrets`,
        {
          method: "PUT",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        PutHostSecretResponseSchema,
      );
    },

    async putSyncKeyWrap(token, request) {
      return requestJson(
        "/api/v1/sync-key-wraps",
        {
          method: "PUT",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        PutSyncKeyWrapResponseSchema,
      );
    },

    async takeSyncKeyWrap(token, deviceId) {
      return requestJson(
        `/api/v1/sync-key-wraps/${encodeURIComponent(deviceId)}`,
        { method: "GET", headers: authHeaders(token) },
        GetSyncKeyWrapResponseSchema,
      );
    },

    async pushUsage(token, request) {
      return requestJson(
        "/api/v1/usage",
        {
          method: "POST",
          headers: { ...authHeaders(token), "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        PushUsageResponseSchema,
      );
    },

    async getUsageSummary(token, utcOffsetMinutes) {
      return requestJson(
        `/api/v1/usage/summary?utcOffsetMinutes=${encodeURIComponent(utcOffsetMinutes)}`,
        { method: "GET", headers: authHeaders(token) },
        UsageSummarySchema,
      );
    },

    async getPublicProfile(handle) {
      return requestJson(
        `/api/v1/profiles/${encodeURIComponent(handle)}`,
        { method: "GET" },
        PublicProfileSchema,
      );
    },

    async refreshAccessToken(refreshOptions) {
      const refreshed = await withProxySkewError(
        requestJson(
          "/api/v1/auth/refresh",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              refreshToken: refreshOptions.refreshToken,
              ...(refreshOptions.organizationId
                ? { organizationId: refreshOptions.organizationId }
                : {}),
            }),
          },
          RefreshTokenResponseSchema,
          refreshOptions.timeoutMs ?? SESSION_REFRESH_TIMEOUT_MS,
        ),
      );
      // Only meaningful when the service echoed the field; an absent echo is
      // not evidence of a mismatch.
      if (
        refreshOptions.organizationId !== undefined &&
        refreshOptions.organizationId.length > 0 &&
        typeof refreshed.organizationId === "string" &&
        refreshed.organizationId !== refreshOptions.organizationId
      ) {
        throw new AccountApiError({
          code: "internal_error",
          status: 502,
          message: `Refresh returned a token for organization ${refreshed.organizationId}, not the requested ${refreshOptions.organizationId}`,
        });
      }
      return {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        user: refreshed.user,
      };
    },
  };
}
