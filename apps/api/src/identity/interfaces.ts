import type {
  AccountDevice,
  AccountErrorCode,
  AccountHost,
  AccountHostEndpoint,
  AccountSsoProvider,
  HostPublicKeyJwk,
  HostSecretEnvelope,
  InstanceInfo,
  LinkCompleteRequest,
  LinkCompleteResponse,
  LinkDeviceStartResponse,
  LinkDeviceTokenResponse,
  LinkStartRequest,
  LinkStartResponse,
  StoredHostSecret,
  SyncKeyWrap,
} from "@synara/contracts";
import type { ApiSigningService } from "./signing";

export type IdentityUser = {
  id: string;
  email: string;
  name?: string;
  avatarUrl?: string;
};

export type VerifiedAccessToken = {
  userId: string;
  sessionId: string;
  /** Absent on fresh sign-in tokens: the provider adds an organization claim only when authenticating into one, via the refresh grant. */
  orgId?: string;
};

export type OrganizationRef = {
  orgId: string;
  orgName: string;
};

export type AuthFailureReason =
  | "email_verification_required"
  | "sso_required"
  | "invalid_verification_code"
  | "verification_expired"
  | "organization_selection_required";

/** Carries only the classified reason, never the code or the provider's raw message, which can echo credentials. */
export class IdentityAuthError extends Error {
  constructor(readonly reason: AuthFailureReason) {
    super(reason);
    this.name = "IdentityAuthError";
  }
}

export class IdentityProviderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "IdentityProviderError";
  }
}

export type AuthRequestContext = {
  ipAddress?: string;
  userAgent?: string;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  user: IdentityUser;
};

export type RefreshedTokens = AuthTokens & { organizationId?: string };

export class RefreshRejectedError extends Error {
  constructor() {
    super("The refresh token was rejected");
    this.name = "RefreshRejectedError";
  }
}

/** Not the provider's whole response: it can contain the code, a credential that must never leave this module. */
export type OtpChallenge = {
  email: string;
  expiresAt: string;
};

/** Client id and provider origin are deprecated but kept for pre-proxy clients that poll the provider; field names are wire contract. */
export type InstanceAuthInfo = Omit<InstanceInfo, "version">;

export type AccountIdentityVerifier = {
  /** Tokens older than ACCESS_TOKEN_MAX_AGE_SECONDS or without iat reject: the session-revocation fence relies on that bound. */
  verifyAccessToken(token: string): Promise<VerifiedAccessToken>;
  getUser(userId: string): Promise<IdentityUser>;
  revokeSession(sessionId: string): Promise<void>;
  deleteUser?(userId: string): Promise<void>;
  buildAuthorizeUrl(input: {
    provider: AccountSsoProvider;
    redirectUri: string;
    codeChallenge: string;
    state: string;
  }): string;
  exchangeAuthorizationCode(input: {
    code: string;
    codeVerifier: string;
    context?: AuthRequestContext;
  }): Promise<AuthTokens>;
  refreshTokens(input: {
    refreshToken: string;
    organizationId?: string;
    context?: AuthRequestContext;
  }): Promise<RefreshedTokens>;
  createOtpChallenge(input: { email: string }): Promise<OtpChallenge>;
  authenticateWithOtp(input: {
    email: string;
    code: string;
    context?: AuthRequestContext;
  }): Promise<AuthTokens>;
  describeInstanceAuth(): InstanceAuthInfo;
};

export type EnvironmentScopeResolution =
  | { kind: "scoped"; organization: OrganizationRef }
  | {
      kind: "selection_required";
      why: "unscoped" | "not_a_member";
      organizations: OrganizationRef[];
    };

export type EnvironmentGrantIssuer = {
  /**
   * Membership is an authorization input: fail rather than return an empty list.
   * Reads may use cached membership (at most 60 s stale); privileged calls pass freshMembership.
   */
  resolveEnvironmentScope(
    session: VerifiedAccessToken,
    email: string | (() => Promise<string>),
    options?: { freshMembership?: boolean },
  ): Promise<EnvironmentScopeResolution>;
  renameOrganization(orgId: string, name: string): Promise<OrganizationRef>;
  /** May stop counting at atLeast; being an authorization input, it must fail rather than guess. */
  countOrganizationMembers(orgId: string, atLeast: number): Promise<number>;
  listUserOrganizations(
    userId: string,
    options?: { freshMembership?: boolean },
  ): Promise<OrganizationRef[]>;
};

export class HostAuthDomainError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 428 | 502,
    readonly code: AccountErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HostAuthDomainError";
  }
}

export type HostRecord = {
  id: string;
  ownerUserId: string;
  ownerOrgId: string;
  environmentId: string;
  publicKeyJwk: HostPublicKeyJwk | null;
  keyGeneration: number;
  discoverable: boolean;
};

export type HostKeyRegistry = {
  startLink(
    owner: { userId: string; orgId: string },
    request: LinkStartRequest,
  ): Promise<LinkStartResponse>;
  completeLink(request: LinkCompleteRequest): Promise<LinkCompleteResponse>;
  startDeviceLink(verificationUri: string): Promise<LinkDeviceStartResponse>;
  approveDeviceLink(owner: { userId: string; orgId: string }, userCode: string): Promise<void>;
  exchangeDeviceCode(deviceCode: string): Promise<LinkDeviceTokenResponse>;
  withAuthenticatedHost<T>(
    authorization: string | undefined | null,
    expectedHostId: string,
    action: (host: HostRecord) => Promise<T>,
  ): Promise<T>;
  readAuthenticatedHost(
    authorization: string | undefined | null,
    expectedHostId: string,
  ): Promise<HostRecord>;
  replaceEndpoints(
    authorization: string | undefined | null,
    hostId: string,
    endpoints: readonly AccountHostEndpoint[],
    appVersion?: string,
  ): Promise<AccountHost>;
  unlink(hostId: string): Promise<AccountHost>;
  unlinkWithProof(authorization: string | undefined | null, hostId: string): Promise<AccountHost>;
  retireStaleHosts(): Promise<{ superseded: number; abandoned: number }>;
};

export type DeviceRegistry = {
  register(userId: string, proof: string, verifiedSessionId: string): Promise<AccountDevice>;
  revokeSessions(
    userId: string,
    deviceId: string,
    deliver: (sessionId: string) => Promise<void>,
  ): Promise<{ confirmed: number; pending: number } | undefined>;
  list(userId: string): Promise<AccountDevice[]>;
  revoke(
    userId: string,
    deviceId: string,
    affectedOrgIds: readonly string[],
  ): Promise<AccountDevice | undefined>;
};

export type HostGrantIssuer = {
  issueGrant(input: { userId: string; host: HostRecord; deviceJkt: string }): Promise<string>;
};

export type HostSecretWriteResult =
  | { ok: true; secret: StoredHostSecret }
  | { ok: false; currentVersion: number };

export type HostSecretStore = {
  read(hostId: string, ownerUserId: string): Promise<StoredHostSecret | null>;
  write(input: {
    hostId: string;
    ownerUserId: string;
    expectedVersion: number;
    envelope: HostSecretEnvelope;
  }): Promise<HostSecretWriteResult>;
  history(hostId: string, ownerUserId: string): Promise<StoredHostSecret[]>;
  putWrap(input: {
    recipientDeviceId: string;
    ownerUserId: string;
    wrap: SyncKeyWrap;
  }): Promise<{ expiresAt: string }>;
  takeWrap(
    recipientDeviceId: string,
    ownerUserId: string,
  ): Promise<{ wrap: SyncKeyWrap; createdAt: string } | null>;
};

export type IdentityAdapters = {
  verifier: AccountIdentityVerifier;
  grants: EnvironmentGrantIssuer;
  signing: ApiSigningService;
  hostKeys: HostKeyRegistry;
  devices: DeviceRegistry;
  hostGrants: HostGrantIssuer;
  hostSecrets: HostSecretStore;
  close(): Promise<void>;
};
