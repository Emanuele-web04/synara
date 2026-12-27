import { Schema } from "effect";

import {
  boundedTrimmedNonEmptyString,
  EnvironmentId,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "./baseSchemas";

export const ACCOUNT_NAME_MAX_LENGTH = 200;
/** RFC 5321 caps a mail path at 256 octets; nothing longer is a deliverable address. */
export const ACCOUNT_EMAIL_MAX_LENGTH = 320;
export const ACCOUNT_ENDPOINT_URL_MAX_LENGTH = 2048;
export const ACCOUNT_HOST_ENDPOINTS_MAX = 16;
export const ACCOUNT_APP_VERSION_MAX_LENGTH = 64;
export const ACCOUNT_AUTH_TOKEN_MAX_LENGTH = 4096;

const AccountNameString = boundedTrimmedNonEmptyString(ACCOUNT_NAME_MAX_LENGTH);
const AccountEmailString = boundedTrimmedNonEmptyString(ACCOUNT_EMAIL_MAX_LENGTH);
const AccountAuthTokenString = boundedTrimmedNonEmptyString(ACCOUNT_AUTH_TOKEN_MAX_LENGTH);
const AccountAppVersionString = boundedTrimmedNonEmptyString(ACCOUNT_APP_VERSION_MAX_LENGTH);

export const DeleteAccountRequest = Schema.Struct({
  confirmation: Schema.Literal("delete"),
  email: AccountEmailString,
});
export type DeleteAccountRequest = typeof DeleteAccountRequest.Type;
export const DeleteAccountResponse = Schema.Struct({ status: Schema.Literal("pending") });
export const AccountDeleteInput = Schema.Struct({
  ...DeleteAccountRequest.fields,
  userId: Schema.String,
  accountAuthority: boundedTrimmedNonEmptyString(ACCOUNT_ENDPOINT_URL_MAX_LENGTH),
});
export type AccountDeleteInput = typeof AccountDeleteInput.Type;

export const AccountHostTransport = Schema.Literals(["lan", "tailscale", "cloudflare"]);
export type AccountHostTransport = typeof AccountHostTransport.Type;

export const AccountHostEndpoint = Schema.Struct({
  url: boundedTrimmedNonEmptyString(ACCOUNT_ENDPOINT_URL_MAX_LENGTH),
  transport: AccountHostTransport,
});
export type AccountHostEndpoint = typeof AccountHostEndpoint.Type;

export const TunnelStatus = Schema.Literals(["online", "offline"]);
export type TunnelStatus = typeof TunnelStatus.Type;

export const PublishedHostEndpoint = Schema.Struct({
  ...AccountHostEndpoint.fields,
  tunnelStatus: Schema.optional(TunnelStatus),
});
export type PublishedHostEndpoint = typeof PublishedHostEndpoint.Type;

export const AccountHostPlatform = Schema.Literals(["darwin", "linux", "windows"]);
export type AccountHostPlatform = typeof AccountHostPlatform.Type;

export const AccountHostKind = Schema.Literals(["local", "ssh-managed"]);
export type AccountHostKind = typeof AccountHostKind.Type;

export const OrganizationSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type OrganizationSummary = typeof OrganizationSummary.Type;

export const AccountHost = Schema.Struct({
  id: TrimmedNonEmptyString,
  environmentId: EnvironmentId,
  name: TrimmedNonEmptyString,
  platform: AccountHostPlatform,
  kind: AccountHostKind,
  endpoints: Schema.Array(PublishedHostEndpoint),
  appVersion: Schema.optional(TrimmedNonEmptyString),
  ownerUserId: TrimmedNonEmptyString,
  discoverable: Schema.Boolean,
  linked: Schema.Boolean,
  keyGeneration: NonNegativeInt,
  mine: Schema.optional(Schema.Boolean),
  createdAt: TrimmedNonEmptyString,
  lastSeenAt: TrimmedNonEmptyString,
});
export type AccountHost = typeof AccountHost.Type;

export const AccountProfileHandle = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/),
);
export type AccountProfileHandle = typeof AccountProfileHandle.Type;

/** Checked as a hex triplet, not against the web palette: the palette changes without an account service deploy. */
export const AccountProfileAvatarColor = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/));
export type AccountProfileAvatarColor = typeof AccountProfileAvatarColor.Type;

export const AccountProfileThemeAccent = Schema.Struct({
  light: AccountProfileAvatarColor,
  dark: AccountProfileAvatarColor,
});
export type AccountProfileThemeAccent = typeof AccountProfileThemeAccent.Type;

export const AccountProfileSocialLinks = Schema.Struct({
  x: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]{1,15}$/)))),
  linkedin: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]{2,99}$/))),
  ),
  github: Schema.optional(
    Schema.NullOr(
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/)),
    ),
  ),
  threads: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._]{1,30}$/))),
  ),
  youtube: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{3,30}$/))),
  ),
});
export type AccountProfileSocialLinks = typeof AccountProfileSocialLinks.Type;

export const AccountProfileAvatarSource = Schema.Literals(["sso", "uploaded", "placeholder"]);
export type AccountProfileAvatarSource = typeof AccountProfileAvatarSource.Type;

/** Excludes "uploaded": only the upload route may set it, since only it guarantees a stored object backs the claim. */
export const UpdatableAvatarSource = Schema.Literals(["sso", "placeholder"]);
export type UpdatableAvatarSource = typeof UpdatableAvatarSource.Type;

export const AccountProfile = Schema.Struct({
  handle: AccountProfileHandle,
  displayName: TrimmedNonEmptyString,
  avatarColor: AccountProfileAvatarColor,
  themeAccent: Schema.optional(Schema.NullOr(AccountProfileThemeAccent)),
  accentColor: Schema.optional(Schema.NullOr(AccountProfileAvatarColor)),
  socialLinks: Schema.optional(Schema.NullOr(AccountProfileSocialLinks)),
  public: Schema.optional(Schema.Boolean),
  avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  avatarSource: Schema.optional(AccountProfileAvatarSource),
});
export type AccountProfile = typeof AccountProfile.Type;

export const AccountMe = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  email: TrimmedNonEmptyString,
  image: Schema.optional(TrimmedNonEmptyString),
  organization: OrganizationSummary,
  profile: Schema.optional(Schema.NullOr(AccountProfile)),
  publicProfileAvailable: Schema.optional(Schema.Boolean),
});
export type AccountMe = typeof AccountMe.Type;

/** Renames carry the previous handle so a stale client or background sync cannot rename the profile back. */
export const UpdateProfileRequest = Schema.Struct({
  handle: AccountProfileHandle,
  previousHandle: Schema.optional(AccountProfileHandle),
  displayName: AccountNameString,
  avatarColor: AccountProfileAvatarColor,
  themeAccent: Schema.optional(Schema.NullOr(AccountProfileThemeAccent)),
  accentColor: Schema.optional(Schema.NullOr(AccountProfileAvatarColor)),
  socialLinks: Schema.optional(Schema.NullOr(AccountProfileSocialLinks)),
  public: Schema.optional(Schema.Boolean),
  utcOffsetMinutes: Schema.optional(Schema.Int),
  avatarSource: Schema.optional(UpdatableAvatarSource),
});
export type UpdateProfileRequest = typeof UpdateProfileRequest.Type;

export const UpdateOrganizationRequest = Schema.Struct({
  name: AccountNameString,
});
export type UpdateOrganizationRequest = typeof UpdateOrganizationRequest.Type;

/** The API may stop at two: clients only tell a personal workspace from one with more than one member. */
export const OrganizationMemberCountResponse = Schema.Struct({
  organizationMemberCount: NonNegativeInt,
});
export type OrganizationMemberCountResponse = typeof OrganizationMemberCountResponse.Type;

export const UpdateHostRequest = Schema.Struct({
  name: Schema.optional(AccountNameString),
  discoverable: Schema.optional(Schema.Boolean),
  endpoints: Schema.optional(
    Schema.Array(AccountHostEndpoint).check(Schema.isMaxLength(ACCOUNT_HOST_ENDPOINTS_MAX)),
  ),
  appVersion: Schema.optional(AccountAppVersionString),
});
export type UpdateHostRequest = typeof UpdateHostRequest.Type;

export const ReplaceHostEndpointsRequest = Schema.Struct({
  endpoints: Schema.Array(AccountHostEndpoint).check(
    Schema.isMaxLength(ACCOUNT_HOST_ENDPOINTS_MAX),
  ),
  appVersion: Schema.optional(AccountAppVersionString),
});

export const ListHostsResponse = Schema.Struct({
  hosts: Schema.Array(AccountHost),
});
export type ListHostsResponse = typeof ListHostsResponse.Type;

/**
 * clientId and workosApiUrl are deprecated: every provider call is proxied, so clients need neither;
 * they stay in the wire contract, do not remove them.
 */
export const InstanceInfo = Schema.Struct({
  version: TrimmedNonEmptyString,
  remoteBillingEnforced: Schema.optional(Schema.Boolean),
  authMode: Schema.Literal("workos"),
  clientId: TrimmedNonEmptyString,
  workosApiUrl: TrimmedNonEmptyString,
});
export type InstanceInfo = typeof InstanceInfo.Type;

export const AccountErrorCode = Schema.Literals([
  "unauthorized",
  "host_not_found",
  /** One code for an unknown and a private handle, so the route reveals nothing an owner did not publish. */
  "profile_not_found",
  "token_revoked",
  "organization_required",
  "environment_already_linked",
  "not_host_owner",
  "subscription_required",
  "billing_unavailable",
  "host_not_linked",
  "device_revoked",
  "device_not_registered",
  "challenge_expired",
  "challenge_consumed",
  /** The client re-reads and re-seals; the body carries the current version. CAS makes a lost race visible (ADR 0004, spec slice E section 3). */
  "host_secret_version_conflict",
  /** One code for every reason, so the endpoint cannot be probed for which device ids or pairings exist. */
  "sync_key_wrap_not_found",
  "approval_pending",
  "bad_proof",
  "handle_taken",
  /** Not expected on the OTP path (a Magic Auth code proves email ownership); kept as a terse dead end should WorkOS ever answer it. */
  "email_verification_required",
  "sso_required",
  /** One code for wrong, expired or spent: WorkOS does not reliably distinguish them and the recovery is the same. */
  "invalid_verification_code",
  /** V1 is personal-org-only: fail closed rather than scope to whichever organization the provider listed first. */
  "multiple_organizations_unsupported",
  /** V1 limits rename to single-member organizations so one member cannot rename a workspace under the rest. */
  "organization_rename_not_allowed",
  "validation_failed",
  "rate_limited",
  "refresh_not_attempted",
  "internal_error",
]);
export type AccountErrorCode = typeof AccountErrorCode.Type;

export const AccountErrorBody = Schema.Struct({
  error: AccountErrorCode,
  message: TrimmedNonEmptyString,
});
export type AccountErrorBody = typeof AccountErrorBody.Type;

/**
 * Device-grant tokens carry no org_id (WorkOS mints them org-less), so the client must try this shape first
 * and refresh into one of the listed organizations.
 */
export const OrganizationRequiredBody = Schema.Struct({
  error: Schema.Literal("organization_required"),
  message: TrimmedNonEmptyString,
  organizations: Schema.Array(OrganizationSummary),
});
export type OrganizationRequiredBody = typeof OrganizationRequiredBody.Type;

export const EmailVerificationCode = Schema.String.check(Schema.isPattern(/^[0-9]{6}$/));
export type EmailVerificationCode = typeof EmailVerificationCode.Type;

export const OtpSendRequest = Schema.Struct({
  email: AccountEmailString,
});
export type OtpSendRequest = typeof OtpSendRequest.Type;

/** Identical whether or not the address maps to an existing account; the emailed code never appears. */
export const OtpSendResponse = Schema.Struct({
  email: TrimmedNonEmptyString,
  expiresAt: TrimmedNonEmptyString,
});
export type OtpSendResponse = typeof OtpSendResponse.Type;

export const OtpAuthenticateRequest = Schema.Struct({
  email: AccountEmailString,
  code: EmailVerificationCode,
});
export type OtpAuthenticateRequest = typeof OtpAuthenticateRequest.Type;

export const AccountSsoProvider = Schema.Literals(["google", "apple", "github"]);
export type AccountSsoProvider = typeof AccountSsoProvider.Type;

export const AuthorizeUrlRequest = Schema.Struct({
  provider: AccountSsoProvider,
  redirectUri: boundedTrimmedNonEmptyString(ACCOUNT_ENDPOINT_URL_MAX_LENGTH),
  codeChallenge: AccountAuthTokenString,
  state: AccountAuthTokenString,
});
export type AuthorizeUrlRequest = typeof AuthorizeUrlRequest.Type;

export const AuthorizeUrlResponse = Schema.Struct({
  authorizeUrl: TrimmedNonEmptyString,
});
export type AuthorizeUrlResponse = typeof AuthorizeUrlResponse.Type;

export const AuthorizeTokenRequest = Schema.Struct({
  code: AccountAuthTokenString,
  codeVerifier: AccountAuthTokenString,
});
export type AuthorizeTokenRequest = typeof AuthorizeTokenRequest.Type;

export const AuthTokensResponse = Schema.Struct({
  accessToken: TrimmedNonEmptyString,
  refreshToken: TrimmedNonEmptyString,
  user: Schema.Struct({
    id: TrimmedNonEmptyString,
    email: TrimmedNonEmptyString,
    name: Schema.optional(TrimmedNonEmptyString),
  }),
});
export type AuthTokensResponse = typeof AuthTokensResponse.Type;

export const RefreshTokenRequest = Schema.Struct({
  refreshToken: AccountAuthTokenString,
  /** A refresh without this yields a token lacking the organization claim that host routes authorize on. */
  organizationId: Schema.optional(AccountAuthTokenString),
});
export type RefreshTokenRequest = typeof RefreshTokenRequest.Type;

export const RefreshTokenResponse = Schema.Struct({
  ...AuthTokensResponse.fields,
  organizationId: Schema.optional(TrimmedNonEmptyString),
});
export type RefreshTokenResponse = typeof RefreshTokenResponse.Type;

export const AccountStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("signed-out") }),
  Schema.Struct({
    state: Schema.Literal("signed-in"),
    me: AccountMe,
    accountAuthority: Schema.optional(TrimmedNonEmptyString),
  }),
]);
export type AccountStatus = typeof AccountStatus.Type;

export const AccountSendOtpInput = OtpSendRequest;
export type AccountSendOtpInput = typeof AccountSendOtpInput.Type;

export const AccountSendOtpResult = OtpSendResponse;
export type AccountSendOtpResult = typeof AccountSendOtpResult.Type;

export const AccountAuthenticateOtpInput = OtpAuthenticateRequest;
export type AccountAuthenticateOtpInput = typeof AccountAuthenticateOtpInput.Type;

export const AccountBeginSsoInput = Schema.Struct({
  provider: AccountSsoProvider,
});
export type AccountBeginSsoInput = typeof AccountBeginSsoInput.Type;

export const AccountBeginSsoResult = Schema.Struct({
  ssoId: TrimmedNonEmptyString,
  authorizeUrl: TrimmedNonEmptyString,
});
export type AccountBeginSsoResult = typeof AccountBeginSsoResult.Type;

export const AccountCompleteSsoInput = Schema.Struct({
  ssoId: TrimmedNonEmptyString,
});
export type AccountCompleteSsoInput = typeof AccountCompleteSsoInput.Type;

export const AccountUpdateProfileInput = Schema.Struct({
  ...UpdateProfileRequest.fields,
  workspaceName: Schema.optional(AccountNameString),
});
export type AccountUpdateProfileInput = typeof AccountUpdateProfileInput.Type;

/** Base64 inflates bytes 4/3: 400k characters decode to at most 300,000 bytes, the service's AVATAR_MAX_BYTES cap. */
export const ACCOUNT_AVATAR_BASE64_MAX_LENGTH = 400_000;

export const AccountAvatarContentType = Schema.Literals(["image/webp", "image/jpeg", "image/png"]);
export type AccountAvatarContentType = typeof AccountAvatarContentType.Type;

export const AccountUploadAvatarInput = Schema.Struct({
  bytes: Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(ACCOUNT_AVATAR_BASE64_MAX_LENGTH),
  ),
  contentType: AccountAvatarContentType,
});
export type AccountUploadAvatarInput = typeof AccountUploadAvatarInput.Type;

/** Constrained to the authorize URL of an SSO attempt this server started, so it cannot become an open-any-URL primitive. */
export const AccountOpenVerificationUrlInput = Schema.Struct({
  url: TrimmedNonEmptyString,
});
export type AccountOpenVerificationUrlInput = typeof AccountOpenVerificationUrlInput.Type;

export const RemoteTunnelRequest = Schema.Struct({
  originPort: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1024),
    Schema.isLessThanOrEqualTo(65535),
  ),
});
export const RemoteTunnelResponse = Schema.Struct({
  tunnelId: boundedTrimmedNonEmptyString(64),
  hostname: boundedTrimmedNonEmptyString(253),
  connectorToken: boundedTrimmedNonEmptyString(8192),
  connectorGeneration: Schema.optional(boundedTrimmedNonEmptyString(64)),
});
export type RemoteTunnelResponse = typeof RemoteTunnelResponse.Type;
