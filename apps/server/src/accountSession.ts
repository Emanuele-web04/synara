import {
  WsRpcError,
  type ArtifactShareRequest,
  type ArtifactShareResult,
  type AccountSaveInboxRecapInput,
  type SavedInboxRecap,
  type ListSavedInboxRecapsInput,
  type ListSavedInboxRecapsResponse,
  type SavedInboxRecapIdInput,
} from "@synara/contracts";
import type { ProAccountIdentity } from "./proEntitlement";
import { ACCOUNT_INBOX_BETA_FEATURE } from "@synara/shared/betaFeatures";
import { isServerBetaFeatureEnabled } from "./betaFeatureGate";
import {
  remoteConnectionsUnavailableReason,
  requireAccountProfileSync,
  requireHostSecretsSync,
} from "./remoteFeaturePolicy";
import { deleteHostIdentity } from "./hostIdentity";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HOST_USAGE_POLICY_FILE } from "@synara/shared/hostUsage";
import OS from "node:os";

import type {
  AccountBillingStatus,
  AccountBillingCheckoutRequest,
  AccountBillingRedirect,
  AccountDeleteInput,
  AccountAuthenticateOtpInput,
  AccountDevice,
  AccountHost,
  AccountUsageSummaryInput,
  AccountBeginSsoInput,
  AccountBeginSsoResult,
  AccountCompleteSsoInput,
  AccountMe,
  AccountSendOtpInput,
  AccountSendOtpResult,
  AccountStatus,
  AccountUpdateProfileInput,
  AccountUploadAvatarInput,
  InstanceInfo,
  HostsEnrollmentResult,
  UsageSummary,
  ConfirmSyncKeyPairingRequest,
  SyncKeyPairingCode,
  SyncKeyPairingRequest,
} from "@synara/contracts";
import { AccountApiError, resolveAccountUrl, type AccountClient } from "@synara/shared/account";

import {
  accountApiIssuer,
  accountStateDirectory,
  ensureLocalAccountHostLinked,
  logAccountSession,
  type AccountCredentials,
  readAccountCredentials,
  readAccountFile,
  deleteAccountCredentials,
  runAuthLogout,
  scopeTokenToWorkspace,
  selectOrganization,
  SessionExpiredError,
  withFreshAccessToken,
  withLockedAccountFile,
  WorkspaceAccessChangedError,
  writeAccountCredentials,
  unlinkLocalAccountHost,
  toAccountHostPlatform,
} from "./accountAuth";
import {
  ensureAccountDeviceRegistration,
  recoverAccountDeviceRegistration,
  type AccountDeviceRegistrationScope,
  type RegisteredAccountDeviceIdentity,
} from "./accountDeviceRegistration";
import { deviceIdentityPath, loadOrCreateDeviceIdentity } from "./deviceIdentity";
import {
  createPkcePair,
  createSsoState,
  startSsoCallbackListener,
  type SsoCallbackListener,
} from "./accountSsoCallback";
import { createServerAccountClient } from "./accountHttp";
import { createSignInTiming, type SignInTiming } from "./accountSignInTiming";
import { nudgeAccountUsageReporter } from "./accountUsageReporterRegistry";
import { nudgeProEntitlement } from "./proEntitlementRegistry";
import { isAccountRefusal } from "./accountRefusal";
import { exponentialBackoffMs, jitterMs } from "./backoff";
import { noteRemoteAccessGranted, nudgeHostAuthorization } from "./hostConnectivitySignals";
import { Effect, Path as EffectPath } from "effect";
import { deriveServerPaths } from "./config";
import { HostSecretsCoordinator } from "./hostSecrets/coordinator";
import { hostSecretsSyncKeyPath } from "./hostSecrets/syncKeyStore";

function requireInboxRecaps(): void {
  if (!isServerBetaFeatureEnabled(ACCOUNT_INBOX_BETA_FEATURE)) {
    throw new WsRpcError({
      message: "Saved Inbox history is unavailable on this host.",
      code: "FEATURE_UNAVAILABLE",
      retryable: false,
    });
  }
}

const SIGNED_OUT: AccountStatus = { state: "signed-out" };

/** Each attempt holds an open HTTP listener, so the bound is tight; evicting the oldest closes its listener. */
const MAX_TRACKED_SSO_ATTEMPTS = 4;

/** Bounds the human leg (consent screen, account picker), so it is generous, unlike the grant request deadline. */
const SSO_CALLBACK_TIMEOUT_MS = 10 * 60 * 1000;

/** Enrollment is 2-3 account requests of 100-250 ms; a stalled one finishes in the background after this wait. */
const ENROLLMENT_WAIT_MS = 5_000;

const ENROLLMENT_RETRY_BASE_MS = 30_000;
const ENROLLMENT_RETRY_MAX_MS = 10 * 60_000;

/** Delay lets the usage reporter's first flush (sync SQLite over all history, hundreds of ms) follow the answer. */
const SIGN_IN_USAGE_NUDGE_DELAY_MS = 5_000;

const REFUSED_REGISTRATION_RETRY_BASE_MS = 60_000;
const REFUSED_REGISTRATION_RETRY_MAX_MS = 60 * 60_000;

/** Not "unavailable": the grant may have completed upstream, so promise neither failure nor a dead code. */
const PROVIDER_SLOW_MESSAGE =
  "The identity provider is responding slowly and the sign-in did not finish. It may still complete — if it doesn't, your code should still work; try again.";

/** Timeouts, 429 and 5xx mean the grant may have succeeded upstream; re-check persisted status before reporting. */
function isTransientSignInFailure(error: unknown): boolean {
  return (
    error instanceof AccountApiError &&
    (error.status === 408 || error.status === 429 || error.status >= 500)
  );
}

export interface AccountSessionOptions {
  readonly baseDir: string;
  /** Defaults to the hosted account URL: clicking sign in opts in, where the CLI refuses a default. */
  readonly accountUrl?: string | undefined;
  readonly client?: AccountClient;
  readonly platform?: NodeJS.Platform | string;
  readonly hostname?: string;
  readonly appVersion?: string;
  readonly devUrl?: URL;
  readonly signInEnrollmentWaitMs?: number;
  readonly enrollmentRetryBaseMs?: number;
}

export interface AccountSession {
  status(): Promise<AccountStatus>;
  recordOpening(): Promise<void>;
  billingStatus(view?: "entitlement"): Promise<AccountBillingStatus>;
  remoteEntitlement(): Promise<{ readonly leaseSeconds: number }>;
  billingCheckout(input: AccountBillingCheckoutRequest): Promise<AccountBillingRedirect>;
  billingPortal(): Promise<AccountBillingRedirect>;
  sendOtp(input: AccountSendOtpInput): Promise<AccountSendOtpResult>;
  /** The emailed code is a credential; never log or persist the input. */
  authenticateOtp(input: AccountAuthenticateOtpInput): Promise<AccountStatus>;
  beginSso(input: AccountBeginSsoInput): Promise<AccountBeginSsoResult>;
  /** The server does the waiting so a dropped WebSocket cannot lose a sign-in that already succeeded. */
  completeSso(input: AccountCompleteSsoInput): Promise<AccountStatus>;
  cancelSso(input: AccountCompleteSsoInput): Promise<void>;
  updateProfile(input: AccountUpdateProfileInput): Promise<AccountMe>;
  artifactShare(
    input: ArtifactShareRequest,
    identity: ProAccountIdentity,
  ): Promise<ArtifactShareResult>;
  saveInboxRecap(input: AccountSaveInboxRecapInput): Promise<SavedInboxRecap>;
  listInboxRecaps(input: ListSavedInboxRecapsInput): Promise<ListSavedInboxRecapsResponse>;
  deleteInboxRecap(input: SavedInboxRecapIdInput): Promise<void>;
  uploadAvatar(input: AccountUploadAvatarInput): Promise<AccountMe>;
  deleteAvatar(): Promise<AccountMe>;
  usageSummary(input: AccountUsageSummaryInput): Promise<UsageSummary>;
  deleteAccount(input: AccountDeleteInput): Promise<void>;
  signOut(): Promise<void>;
  /** Only URLs of SSO attempts this session started, so this never becomes an "open any URL" primitive. */
  isVerificationUrlAllowed(url: string): Promise<boolean>;
}

export interface HostsAccountSession {
  listHosts(): Promise<{ readonly hosts: readonly AccountHost[] }>;
  updateHost(input: {
    readonly hostId: string;
    readonly discoverable?: boolean | undefined;
    readonly name?: string | undefined;
  }): Promise<AccountHost>;
  deleteHost(input: { readonly hostId: string }): Promise<void>;
  listDevices(): Promise<{ readonly devices: readonly AccountDevice[] }>;
  revokeDevice(input: { readonly deviceId: string }): Promise<void>;
  revokeDeviceAccountSessions(input: {
    readonly deviceId: string;
  }): Promise<{ confirmed: number; pending: number }>;
  approveDeviceLink(input: { readonly userCode: string }): Promise<void>;
  requestGrant(input: { readonly hostId: string }): Promise<{ readonly grant: string }>;
  enrollment(): Promise<HostsEnrollmentResult>;
  unlinkLocalHost(): Promise<void>;
  beginSyncKeyPairing(): Promise<SyncKeyPairingRequest>;
  offerSyncKey(input: SyncKeyPairingRequest): Promise<SyncKeyPairingCode>;
  receiveSyncKey(): Promise<SyncKeyPairingCode>;
  confirmSyncKey(input: ConfirmSyncKeyPairingRequest): Promise<void>;
  dialIdentity(input?: {
    readonly expectedAccount: AccountDeviceRegistrationScope;
    readonly revalidateRegistration?: boolean;
  }): Promise<{
    readonly userId: string;
    readonly accountUrl: string;
    readonly key: CryptoKey;
    readonly publicJwk: import("@synara/contracts").Es256PublicKeyJwk;
    readonly jkt: string;
  }>;
  recoverDeviceRegistration(input: {
    readonly expectedAccount: AccountDeviceRegistrationScope;
    readonly revokedJkt: string;
  }): Promise<RegisteredAccountDeviceIdentity>;
}

function isSignedOut(error: unknown): boolean {
  return error instanceof SessionExpiredError || error instanceof WorkspaceAccessChangedError;
}

async function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise.then(
        () => {},
        () => {},
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createAccountSession(
  options: AccountSessionOptions,
): AccountSession & HostsAccountSession {
  const { baseDir } = options;
  const credentialDir = accountStateDirectory(baseDir, options.devUrl);
  const configuredUrl = options.accountUrl ?? resolveAccountUrl();
  let deviceRegistrationAttempt:
    | {
        readonly sessionKey: string;
        readonly promise: Promise<RegisteredAccountDeviceIdentity>;
      }
    | undefined;
  let hostSecretsCoordinator:
    | { readonly sessionKey: string; readonly value: HostSecretsCoordinator }
    | undefined;
  let enrollmentInFlight: { readonly userId: string; readonly promise: Promise<void> } | undefined;
  let enrollmentRetry:
    | {
        readonly userId: string;
        readonly failures: number;
        readonly timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  let billingAccessGranted: boolean | undefined;
  let registrationRefusal:
    | { readonly identity: string; readonly refusals: number; readonly retryAt: number }
    | undefined;

  const pendingSsoAttempts = new Map<
    string,
    {
      readonly listener: SsoCallbackListener;
      readonly authorizeUrl: string;
      readonly codeVerifier: string;
      /** The authorization code is single-use; cache the redeemed pair until persisted so a retry recovers it. */
      redeemedToken?: { accessToken: string; refreshToken: string };
    }
  >();

  function rememberSsoAttempt(
    ssoId: string,
    attempt: {
      listener: SsoCallbackListener;
      authorizeUrl: string;
      codeVerifier: string;
    },
  ): void {
    pendingSsoAttempts.set(ssoId, attempt);
    while (pendingSsoAttempts.size > MAX_TRACKED_SSO_ATTEMPTS) {
      const oldest = pendingSsoAttempts.entries().next();
      if (oldest.done) break;
      oldest.value[1].listener.close();
      pendingSsoAttempts.delete(oldest.value[0]);
    }
  }

  function clientFor(accountUrl: string): AccountClient {
    return options.client ?? createServerAccountClient(accountUrl);
  }

  let openingInFlight = false;
  let lastOpening: { scope: string; nextAt: number } | undefined;

  async function productConsentGeneration(): Promise<string | undefined> {
    const directory = join(baseDir, "product-analytics");
    const policy = await readFile(join(directory, HOST_USAGE_POLICY_FILE), "utf8")
      .then(
        (text) => JSON.parse(text),
        () => null,
      )
      .catch(() => null);
    if (policy?.enabled !== true || typeof policy.policyId !== "string") return undefined;
    // A separately saved opt-out also wins when desktop could not remove the policy file.
    try {
      const current = JSON.parse(await readFile(join(directory, "consent.json"), "utf8"));
      if (current?.enabled !== true) return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    }
    return policy.policyId;
  }

  async function recordOpening(): Promise<void> {
    if (openingInFlight) return;
    openingInFlight = true;
    try {
      const consent = await productConsentGeneration();
      if (!consent) return;
      const credentials = await readAccountCredentials(credentialDir);
      if (!credentials?.userId) return;
      const scope = JSON.stringify([credentials.accountUrl, credentials.userId, consent]);
      if (lastOpening?.scope === scope && Date.now() < lastOpening.nextAt) return;
      lastOpening = { scope, nextAt: Date.now() + 60_000 };
      const client = clientFor(credentials.accountUrl);
      await withFreshAccessToken({ baseDir: credentialDir, client, credentials }, async (token) => {
        const current = await readAccountCredentials(credentialDir);
        if (
          current?.accessToken !== token ||
          current.accountUrl !== credentials.accountUrl ||
          current.userId !== credentials.userId ||
          (await productConsentGeneration()) !== consent
        )
          return;
        await client.recordOpening(token);
        lastOpening = {
          scope,
          nextAt: (Math.floor(Date.now() / 3_600_000) + 1) * 3_600_000,
        };
      });
    } catch {
      // The next foreground can retry. Analytics must never affect account or app use.
    } finally {
      openingInFlight = false;
    }
  }

  async function withSession<A>(
    fn: (accessToken: string, client: AccountClient, userId: string | undefined) => Promise<A>,
    snapshot?: AccountCredentials,
  ) {
    const credentials = snapshot ?? (await readAccountCredentials(credentialDir));
    if (!credentials) throw new SessionExpiredError();
    const client = clientFor(credentials.accountUrl);
    return withFreshAccessToken(
      { baseDir: credentialDir, client, credentials },
      (accessToken, userId) => fn(accessToken, client, userId),
    );
  }

  // Checkout/portal links belong to one identity. Never return an earlier
  // account's billing result after another renderer changes the session.
  async function withBillingSession<A>(
    fn: (token: string, client: AccountClient) => Promise<A>,
    identity?: ProAccountIdentity,
  ) {
    const expected = await readAccountCredentials(credentialDir);
    if (!expected) throw new SessionExpiredError();
    if (
      identity &&
      (accountApiIssuer(expected.accountUrl) !== identity.apiIssuer ||
        expected.userId !== identity.userId ||
        (expected.organizationId ?? null) !== identity.organizationId)
    )
      throw new WorkspaceAccessChangedError();
    const client = clientFor(expected.accountUrl);
    const assertCurrentAccount = async (accessToken: string) => {
      const current = await readAccountCredentials(credentialDir);
      if (
        !current ||
        current.accountUrl !== expected.accountUrl ||
        current.organizationId !== expected.organizationId ||
        (expected.userId === undefined
          ? current.accessToken !== accessToken
          : current.userId !== expected.userId)
      ) {
        throw new WorkspaceAccessChangedError();
      }
    };
    const { result, accessToken } = await withFreshAccessToken(
      { baseDir: credentialDir, client, credentials: expected },
      async (token) => {
        await assertCurrentAccount(token);
        return { result: await fn(token, client), accessToken: token };
      },
    );
    await assertCurrentAccount(accessToken);
    return result;
  }

  function deviceRegistrationOptions(accountUrl: string) {
    const platform = toAccountHostPlatform(options.platform ?? process.platform);
    if (!platform) {
      throw new Error(
        `Unsupported device platform: ${String(options.platform ?? process.platform)}`,
      );
    }
    return {
      baseDir,
      accountUrl,
      client: clientFor(accountUrl),
      displayName: (options.hostname ?? OS.hostname()).slice(0, 200),
      platform,
      ...(options.devUrl ? { devUrl: options.devUrl } : {}),
    };
  }

  type ScopedDeviceRegistration = RegisteredAccountDeviceIdentity & {
    readonly account: AccountDeviceRegistrationScope;
  };

  async function ensureShellDevice(
    knownUserId?: string,
    input?: Parameters<HostsAccountSession["dialIdentity"]>[0],
  ): Promise<ScopedDeviceRegistration> {
    const stored = await readAccountCredentials(credentialDir);
    if (!stored) throw new SessionExpiredError();
    const expected = input?.expectedAccount;
    if (
      expected &&
      (stored.accountUrl !== expected.accountUrl ||
        stored.organizationId !== expected.organizationId ||
        stored.userId !== expected.userId)
    ) {
      throw new WorkspaceAccessChangedError();
    }
    let userId = knownUserId ?? stored.userId;
    if (!userId) {
      const client = clientFor(stored.accountUrl);
      const me = await withFreshAccessToken(
        { baseDir: credentialDir, client, credentials: stored },
        (token) => client.me(token),
      );
      if (me.organization.id !== stored.organizationId) throw new WorkspaceAccessChangedError();
      userId = me.id;
    }
    const account = {
      accountUrl: stored.accountUrl,
      organizationId: stored.organizationId,
      userId,
    };
    const sessionKey = `${account.accountUrl}\0${account.organizationId}\0${account.userId}`;
    if (
      !input?.revalidateRegistration &&
      stored.deviceId &&
      stored.deviceJkt &&
      deviceRegistrationAttempt?.sessionKey === sessionKey
    ) {
      const cached = await deviceRegistrationAttempt.promise;
      if (cached.deviceId === stored.deviceId && cached.jkt === stored.deviceJkt)
        return { ...cached, account };
    }

    const promise = ensureAccountDeviceRegistration({
      ...deviceRegistrationOptions(stored.accountUrl),
      expectedAccount: account,
      ...(stored.userId === undefined ? { legacyRefreshToken: stored.refreshToken } : {}),
    });
    deviceRegistrationAttempt = { sessionKey, promise };
    try {
      return { ...(await promise), account };
    } catch (error) {
      if (deviceRegistrationAttempt?.promise === promise) deviceRegistrationAttempt = undefined;
      throw error;
    }
  }

  async function readRegisteredAccount(registration: ScopedDeviceRegistration) {
    const current = await readAccountCredentials(credentialDir);
    if (!current) throw new SessionExpiredError();
    if (
      current.accountUrl !== registration.account.accountUrl ||
      current.organizationId !== registration.account.organizationId ||
      current.userId !== registration.account.userId ||
      current.deviceId !== registration.deviceId ||
      current.deviceJkt !== registration.jkt
    ) {
      throw new WorkspaceAccessChangedError();
    }
    return current;
  }

  async function withRegisteredAccount<A>(
    registration: ScopedDeviceRegistration,
    use: (token: string, client: AccountClient) => Promise<A>,
  ): Promise<A> {
    const credentials = await readRegisteredAccount(registration);
    const client = clientFor(credentials.accountUrl);
    return withFreshAccessToken({ baseDir: credentialDir, client, credentials }, async (token) => {
      await readRegisteredAccount(registration);
      try {
        return await use(token, client);
      } finally {
        await readRegisteredAccount(registration);
      }
    });
  }

  async function currentHostSecretsCoordinator(
    registration: ScopedDeviceRegistration,
  ): Promise<HostSecretsCoordinator> {
    const { account, deviceId, jkt } = registration;
    const sessionKey = JSON.stringify([
      account.accountUrl,
      account.organizationId,
      account.userId,
      deviceId,
      jkt,
    ]);
    if (hostSecretsCoordinator?.sessionKey === sessionKey) return hostSecretsCoordinator.value;

    const { secretsDir } = await Effect.runPromise(
      deriveServerPaths(baseDir, options.devUrl).pipe(Effect.provide(EffectPath.layer)),
    );
    const withDevice = <A>(use: (token: string, client: AccountClient) => Promise<A>) =>
      withRegisteredAccount(registration, use);
    const value = new HostSecretsCoordinator({
      accountUrl: account.accountUrl,
      userId: account.userId,
      deviceId,
      syncKeyFilePath: hostSecretsSyncKeyPath(secretsDir),
      persistForAccount: (write) =>
        withLockedAccountFile(credentialDir, async () => {
          await readRegisteredAccount(registration);
          await write();
        }),
      api: {
        listHosts: () => withDevice((token, client) => client.listHosts(token)),
        listDevices: () => withDevice((token, client) => client.listDevices(token)),
        getHostSecret: (hostId) =>
          withDevice((token, client) => client.getHostSecret(token, hostId)),
        putHostSecret: (hostId, request) =>
          withDevice((token, client) => client.putHostSecret(token, hostId, request)),
        putSyncKeyWrap: (request) =>
          withDevice((token, client) => client.putSyncKeyWrap(token, request)),
        takeSyncKeyWrap: (deviceId) =>
          withDevice((token, client) => client.takeSyncKeyWrap(token, deviceId)),
        revokeDevice: (deviceId) =>
          withDevice((token, client) => client.revokeDevice(token, deviceId)),
      },
    });
    hostSecretsCoordinator = { sessionKey, value };
    return value;
  }

  async function withHostSecretsCoordinator<A>(
    use: (coordinator: HostSecretsCoordinator) => Promise<A>,
  ): Promise<A> {
    requireHostSecretsSync();
    const registration = await ensureShellDevice();
    const coordinator = await currentHostSecretsCoordinator(registration);
    await readRegisteredAccount(registration);
    try {
      return await use(coordinator);
    } finally {
      await readRegisteredAccount(registration);
    }
  }

  /** One enrollment runs at a time so a background sign-in never races a status read into two host links. */
  function ensureDesktopEnrollment(knownUserId: string, timing?: SignInTiming): Promise<void> {
    const running = enrollmentInFlight;
    if (running && running.userId === knownUserId && !timing) return running.promise;
    const promise = (running?.promise ?? Promise.resolve())
      .then(() => enrollDesktop(knownUserId, timing))
      .then((retry) => scheduleEnrollmentRetry(knownUserId, retry));
    const entry = { userId: knownUserId, promise };
    enrollmentInFlight = entry;
    void promise.finally(() => {
      if (enrollmentInFlight === entry) enrollmentInFlight = undefined;
    });
    return promise;
  }

  function scheduleEnrollmentRetry(userId: string, retry: boolean): void {
    const previous = enrollmentRetry;
    if (previous) clearTimeout(previous.timer);
    enrollmentRetry = undefined;
    if (!retry) return;
    const failures = (previous?.userId === userId ? previous.failures : 0) + 1;
    const timer = setTimeout(
      () => {
        void readAccountCredentials(credentialDir)
          .catch(() => undefined)
          .then((stored) => {
            if (stored?.userId === userId) return ensureDesktopEnrollment(userId);
            if (enrollmentRetry?.timer === timer) enrollmentRetry = undefined;
          });
      },
      jitterMs(
        exponentialBackoffMs(
          failures,
          options.enrollmentRetryBaseMs ?? ENROLLMENT_RETRY_BASE_MS,
          ENROLLMENT_RETRY_MAX_MS,
        ),
      ),
    );
    timer.unref?.();
    enrollmentRetry = { userId, failures, timer };
  }

  async function registerShellDeviceUnlessRefused(knownUserId: string): Promise<void> {
    const stored = await readAccountCredentials(credentialDir);
    if (!stored) return;
    const identity = JSON.stringify([
      stored.accountUrl,
      stored.organizationId,
      knownUserId,
      stored.deviceId ?? null,
      stored.deviceJkt ?? null,
    ]);
    const refused = registrationRefusal?.identity === identity ? registrationRefusal : undefined;
    if (refused && performance.now() < refused.retryAt) return;
    try {
      await ensureShellDevice(knownUserId);
      registrationRefusal = undefined;
    } catch (error) {
      if (isAccountRefusal(error)) {
        const refusals = (refused?.refusals ?? 0) + 1;
        registrationRefusal = {
          identity,
          refusals,
          retryAt:
            performance.now() +
            jitterMs(
              exponentialBackoffMs(
                refusals,
                REFUSED_REGISTRATION_RETRY_BASE_MS,
                REFUSED_REGISTRATION_RETRY_MAX_MS,
              ),
              { towards: "shorter" },
            ),
        };
      }
      throw error;
    }
  }

  async function enrollDesktop(knownUserId: string, timing?: SignInTiming): Promise<boolean> {
    if (remoteConnectionsUnavailableReason()) return false;
    const measure: SignInTiming["measure"] = timing
      ? (step, run) => timing.measure(step, run)
      : (_step, run) => run();
    let retry = false;
    try {
      await measure("device_registration", () => registerShellDeviceUnlessRefused(knownUserId));
    } catch (error) {
      retry = !isAccountRefusal(error);
    }
    try {
      const stored = await readAccountCredentials(credentialDir);
      if (!stored) return false;
      await measure("host_link", () =>
        ensureLocalAccountHostLinked({
          accountUrl: stored.accountUrl,
          baseDir,
          client: clientFor(stored.accountUrl),
          ...(options.devUrl ? { devUrl: options.devUrl } : {}),
          ...(options.platform ? { platform: options.platform } : {}),
          ...(options.hostname ? { hostname: options.hostname } : {}),
          ...(options.appVersion ? { appVersion: options.appVersion } : {}),
        }),
      );
    } catch (error) {
      retry ||= !isAccountRefusal(error);
    }
    return retry;
  }

  async function signedInStatus(me: AccountMe): Promise<AccountStatus> {
    const current = await readAccountCredentials(credentialDir, { throwOnReadError: true });
    if (!current || current.userId !== me.id || current.organizationId !== me.organization.id)
      return SIGNED_OUT;
    return { state: "signed-in", me, accountAuthority: accountApiIssuer(current.accountUrl) };
  }

  async function establishSession(
    token: { accessToken: string; refreshToken: string },
    context: {
      accountUrl: string;
      client: AccountClient;
      instance: InstanceInfo;
      timing: SignInTiming;
      /** Retire the pending authorization only once persisted; earlier loses the user with a spent code and no session. */
      onPersisted?: () => void;
    },
  ): Promise<AccountStatus> {
    const { accountUrl, client, instance, timing } = context;

    const scoped = await scopeTokenToWorkspace(token, {
      client,
      chooseOrganization: selectOrganization,
      measure: (step, run) => timing.measure(step, run),
    });

    // Expiry keeps the host's owner; only that owner recovers the link, other members enroll a fresh identity.
    await timing.measure("credentials", () =>
      withLockedAccountFile(credentialDir, async () => {
        const previous = await readAccountFile(credentialDir);
        const sameAccountAndWorkspace =
          previous?.accountUrl === accountUrl &&
          previous.hostOwnerUserId === scoped.userId &&
          (previous.organizationId === scoped.organizationId ||
            (previous?.organizationId === undefined && previous?.hostId !== undefined));
        await writeAccountCredentials(credentialDir, {
          accountUrl,
          workosClientId: instance.clientId,
          workosApiUrl: instance.workosApiUrl,
          organizationId: scoped.organizationId,
          userId: scoped.userId,
          accessToken: scoped.accessToken,
          refreshToken: scoped.refreshToken,
          ...(sameAccountAndWorkspace && previous?.hostId ? { hostId: previous.hostId } : {}),
          ...(sameAccountAndWorkspace && previous?.hostOwnerUserId
            ? { hostOwnerUserId: previous.hostOwnerUserId }
            : {}),
          ...(sameAccountAndWorkspace && previous?.hostKeyGeneration !== undefined
            ? { hostKeyGeneration: previous.hostKeyGeneration }
            : {}),
          ...(sameAccountAndWorkspace && previous?.discoverabilityAcknowledgedByHostId
            ? {
                discoverabilityAcknowledgedByHostId: previous.discoverabilityAcknowledgedByHostId,
              }
            : {}),
        });
        if (previous && !sameAccountAndWorkspace) {
          const { hostIdentityPath } = await Effect.runPromise(
            deriveServerPaths(baseDir, options.devUrl).pipe(Effect.provide(EffectPath.layer)),
          );
          await deleteHostIdentity(hostIdentityPath);
        }
      }),
    );

    context.onPersisted?.();
    registrationRefusal = undefined;
    billingAccessGranted = undefined;

    const enrollment = ensureDesktopEnrollment(scoped.userId, timing);
    timing.waitFor(enrollment);

    try {
      // Not redundant: scoping's probe `/me` ran on the org-less token and was refused, so this is the first scoped one.
      const [me] = await Promise.all([
        timing.measure("final_me", () => withSession((accessToken, c) => c.me(accessToken))),
        settleWithin(enrollment, options.signInEnrollmentWaitMs ?? ENROLLMENT_WAIT_MS),
      ]);
      return await signedInStatus(me);
    } finally {
      // Deferred so the reporter's synchronous SQLite backfill cannot delay the sign-in answer.
      setTimeout(nudgeAccountUsageReporter, SIGN_IN_USAGE_NUDGE_DELAY_MS).unref?.();
      nudgeProEntitlement();
    }
  }

  async function afterEnrollment(): Promise<void> {
    await enrollmentInFlight?.promise;
  }

  async function readStatus(): Promise<AccountStatus> {
    const credentialReadOptions = { throwOnReadError: true };
    const credentials = await readAccountCredentials(credentialDir, credentialReadOptions);
    if (!credentials) return SIGNED_OUT;

    let checkedToken = credentials.accessToken;
    let checkedUserId = credentials.userId;
    try {
      const me = await withSession(async (token, client, userId) => {
        checkedToken = token;
        checkedUserId = userId;
        const verified = await client.me(token);
        await withLockedAccountFile(credentialDir, async () => {
          const current = await readAccountCredentials(credentialDir, credentialReadOptions);
          const changed = !current
            ? "session"
            : current.accountUrl !== credentials.accountUrl
              ? "accountUrl"
              : current.organizationId !== verified.organization.id
                ? "organizationId"
                : current.userId
                  ? current.userId !== verified.id && "userId"
                  : current.accessToken !== token && "accessToken";
          if (!current || changed) {
            logAccountSession(credentialDir, "identity_fence", {
              fence: "status_verified_identity",
              field: changed || "session",
            });
            throw new SessionExpiredError();
          }
          if (!current.userId)
            await writeAccountCredentials(credentialDir, { ...current, userId: verified.id });
        });
        return verified;
      }, credentials);
      await settleWithin(
        ensureDesktopEnrollment(me.id),
        options.signInEnrollmentWaitMs ?? ENROLLMENT_WAIT_MS,
      );
      return await signedInStatus(me);
    } catch (error) {
      const unauthorized =
        error instanceof AccountApiError && error.status === 401 && error.code === "unauthorized";
      if (!unauthorized && !isSignedOut(error)) throw error;

      const latest = await readAccountCredentials(credentialDir, credentialReadOptions);
      if (
        latest &&
        latest.accessToken !== checkedToken &&
        latest.accountUrl === credentials.accountUrl &&
        latest.organizationId === credentials.organizationId &&
        ((unauthorized && latest.userId === checkedUserId) ||
          (error instanceof WorkspaceAccessChangedError &&
            checkedUserId === undefined &&
            latest.userId !== undefined))
      ) {
        throw new Error("The account session changed during verification.");
      }
      if (unauthorized) {
        logAccountSession(credentialDir, "status_unauthorized", {
          status: error.status,
          code: error.code,
        });
      }
      return SIGNED_OUT;
    }
  }

  async function signInWithRecovery(perform: () => Promise<AccountStatus>): Promise<AccountStatus> {
    try {
      return await perform();
    } catch (error) {
      if (!isTransientSignInFailure(error)) throw error;
      try {
        const recovered = await readStatus();
        if (recovered.state === "signed-in") return recovered;
      } catch {}
      throw new AccountApiError({
        code: "internal_error",
        status: (error as AccountApiError).status,
        message: PROVIDER_SLOW_MESSAGE,
      });
    }
  }

  return {
    status: readStatus,

    async beginSso(input) {
      const client = clientFor(configuredUrl);
      const pkce = createPkcePair();
      const state = createSsoState();
      const listener = await startSsoCallbackListener({
        state,
        timeoutMs: SSO_CALLBACK_TIMEOUT_MS,
      });

      let authorizeUrl: string;
      try {
        authorizeUrl = (
          await client.requestAuthorizeUrl({
            provider: input.provider,
            redirectUri: listener.redirectUri,
            codeChallenge: pkce.codeChallenge,
            state,
          })
        ).authorizeUrl;
      } catch (error) {
        listener.close();
        throw error;
      }

      const ssoId = randomUUID();
      rememberSsoAttempt(ssoId, { listener, authorizeUrl, codeVerifier: pkce.codeVerifier });
      return { ssoId, authorizeUrl };
    },

    completeSso(input) {
      const timing = createSignInTiming(credentialDir, "sso");
      const result = signInWithRecovery(async () => {
        const pending = pendingSsoAttempts.get(input.ssoId);
        if (!pending) {
          throw new Error("This sign-in attempt has expired. Start a new one.");
        }

        const accountUrl = configuredUrl;
        const client = clientFor(accountUrl);
        const instance = await timing.measure("instance", () => client.instance());

        // Cache the redeemed pair: a failure after exchange must recover on retry, not strand a spent code.
        let token = pending.redeemedToken;
        if (!token) {
          const code = await timing.measure("browser", () => pending.listener.waitForCode());
          try {
            token = await timing.measure("code_exchange", () =>
              client.exchangeAuthorizeCode({ code, codeVerifier: pending.codeVerifier }),
            );
          } catch (error) {
            if (error instanceof AccountApiError && error.status === 401) {
              pending.listener.close();
              pendingSsoAttempts.delete(input.ssoId);
            }
            throw error;
          }
        }
        pending.redeemedToken = token;

        return establishSession(token, {
          accountUrl,
          client,
          instance,
          timing,
          onPersisted: () => {
            pending.listener.close();
            pendingSsoAttempts.delete(input.ssoId);
          },
        });
      });
      return timing.settle(result);
    },

    async cancelSso(input) {
      const pending = pendingSsoAttempts.get(input.ssoId);
      if (!pending) return;
      pending.listener.close();
      pendingSsoAttempts.delete(input.ssoId);
    },

    async sendOtp(input) {
      const client = clientFor(configuredUrl);
      return client.sendOtp(input);
    },

    authenticateOtp(input) {
      const timing = createSignInTiming(credentialDir, "otp");
      const result = signInWithRecovery(async () => {
        const accountUrl = configuredUrl;
        const client = clientFor(accountUrl);
        // Fetch `/instance` before spending the single-use code; in Promise.all its failure would discard the redemption.
        const instance = await timing.measure("instance", () => client.instance());
        const token = await timing.measure("code_exchange", () => client.authenticateOtp(input));
        return establishSession(token, { accountUrl, client, instance, timing });
      });
      return timing.settle(result);
    },

    artifactShare(input, identity) {
      return withBillingSession((token, client) => client.artifactShare(token, input), identity);
    },
    saveInboxRecap(input) {
      requireInboxRecaps();
      return withSession(async (token, client) => {
        const me = await client.me(token);
        if (me.id !== input.expectedUserId || me.organization.id !== input.expectedOrganizationId) {
          throw new WsRpcError({
            message: "Your account changed. Reload the recap before saving it.",
            code: "INVALID_INPUT",
          });
        }
        return client.saveInboxRecap(token, input.request);
      });
    },
    listInboxRecaps(input) {
      requireInboxRecaps();
      return withSession((token, client) => client.listInboxRecaps(token, input));
    },
    deleteInboxRecap(input) {
      requireInboxRecaps();
      return withSession((token, client) => client.deleteInboxRecap(token, input.id));
    },

    /** Profile first so `handle_taken` changes nothing; renaming first would leave a permanent partial rename. */
    async updateProfile(input) {
      requireAccountProfileSync();
      const { workspaceName, ...profile } = input;
      return withSession(async (token, client) => {
        const written = await client.updateProfile(token, profile);
        if (workspaceName !== undefined && written.organization.name !== workspaceName) {
          return client.updateOrganization(token, { name: workspaceName });
        }
        return written;
      });
    },

    async uploadAvatar(input) {
      requireAccountProfileSync();
      const bytes = Uint8Array.from(Buffer.from(input.bytes, "base64"));
      return withSession((token, client) => client.uploadAvatar(token, bytes, input.contentType));
    },

    async deleteAvatar() {
      requireAccountProfileSync();
      return withSession((token, client) => client.deleteAvatar(token));
    },

    async usageSummary(input) {
      requireAccountProfileSync();
      return withSession((token, client) => client.getUsageSummary(token, input.utcOffsetMinutes));
    },

    recordOpening,
    async billingStatus(view) {
      const status = await withBillingSession((token, client) => client.billingStatus(token, view));
      const granted = status.access === "granted";
      if (granted) {
        if (billingAccessGranted !== true) registrationRefusal = undefined;
        noteRemoteAccessGranted();
      }
      billingAccessGranted = granted;
      return status;
    },
    remoteEntitlement() {
      return withBillingSession((token, client) => client.remoteEntitlement(token));
    },
    billingCheckout(input) {
      return withBillingSession((token, client) => client.billingCheckout(token, input));
    },
    billingPortal() {
      return withBillingSession((token, client) => client.billingPortal(token));
    },

    async listHosts() {
      await afterEnrollment();
      return withSession((token, client) => client.listHosts(token));
    },

    async updateHost(input) {
      const { hostId, ...update } = input;
      const host = await withSession((token, client) => client.updateHost(token, hostId, update));
      if (input.discoverable !== undefined) {
        await withLockedAccountFile(credentialDir, async () => {
          const stored = await readAccountFile(credentialDir);
          if (!stored) return;
          await writeAccountCredentials(credentialDir, {
            ...stored,
            discoverabilityAcknowledgedByHostId: {
              ...stored.discoverabilityAcknowledgedByHostId,
              [hostId]: true,
            },
          });
        });
      }
      return host;
    },

    deleteHost(input) {
      return withSession((token, client) => client.deleteHost(token, input.hostId));
    },

    async listDevices() {
      await afterEnrollment();
      return withSession((token, client) => client.listDevices(token));
    },

    revokeDeviceAccountSessions(input) {
      return withSession((token, client) =>
        client.revokeDeviceAccountSessions(token, input.deviceId),
      );
    },

    async revokeDevice(input) {
      await withSession((token, client) => client.revokeDevice(token, input.deviceId));
      nudgeHostAuthorization();
      await withLockedAccountFile(credentialDir, async () => {
        const stored = await readAccountFile(credentialDir);
        if (!stored || stored.deviceId !== input.deviceId) return;
        const { deviceId: _deviceId, deviceJkt: _deviceJkt, ...remaining } = stored;
        await writeAccountCredentials(credentialDir, remaining);
        deviceRegistrationAttempt = undefined;
        registrationRefusal = undefined;
      });
    },

    approveDeviceLink(input) {
      return withSession((token, client) => client.approveDeviceHostLink(token, input));
    },

    async requestGrant(input) {
      const registration = await ensureShellDevice();
      return withRegisteredAccount(registration, (token, client) =>
        client.requestGrant(token, input.hostId, registration.jkt),
      );
    },

    async enrollment() {
      await afterEnrollment();
      const stored = await readAccountFile(credentialDir);
      const hostId = stored?.hostId;
      const discoverabilityAcknowledged =
        hostId !== undefined && stored?.discoverabilityAcknowledgedByHostId?.[hostId] === true;
      return withSession(async (token, client) => {
        const { hosts } = await client.listHosts(token);
        const host = hostId ? (hosts.find((candidate) => candidate.id === hostId) ?? null) : null;
        const organizationMemberCount =
          host && !discoverabilityAcknowledged
            ? await client.countOrganizationMembers(token).catch(() => null)
            : null;
        return { host, organizationMemberCount, discoverabilityAcknowledged };
      });
    },

    unlinkLocalHost() {
      return unlinkLocalAccountHost({
        baseDir,
        devUrl: options.devUrl,
        ...(options.client ? { client: options.client } : {}),
      });
    },

    async beginSyncKeyPairing() {
      return withHostSecretsCoordinator((coordinator) => coordinator.beginPairing());
    },

    async offerSyncKey(input) {
      return withHostSecretsCoordinator((coordinator) => coordinator.offerSyncKey(input));
    },

    async receiveSyncKey() {
      return withHostSecretsCoordinator((coordinator) => coordinator.receiveSyncKey());
    },

    async dialIdentity(input) {
      const registration = await ensureShellDevice(undefined, input);
      const { secretsDir } = await Effect.runPromise(
        deriveServerPaths(baseDir, options.devUrl).pipe(Effect.provide(EffectPath.layer)),
      );
      const identity = await loadOrCreateDeviceIdentity(deviceIdentityPath(secretsDir));
      if (identity.jkt !== registration.jkt) {
        throw new Error("This shell's device key does not match its registered device");
      }
      await readRegisteredAccount(registration);
      return {
        userId: registration.account.userId,
        accountUrl: registration.account.accountUrl,
        key: identity.key,
        publicJwk: identity.publicJwk,
        jkt: identity.jkt,
      };
    },

    async recoverDeviceRegistration({ expectedAccount, revokedJkt }) {
      deviceRegistrationAttempt = undefined;
      registrationRefusal = undefined;
      hostSecretsCoordinator = undefined;
      try {
        return await recoverAccountDeviceRegistration(
          { ...deviceRegistrationOptions(expectedAccount.accountUrl), expectedAccount },
          revokedJkt,
        );
      } finally {
        deviceRegistrationAttempt = undefined;
        registrationRefusal = undefined;
        hostSecretsCoordinator = undefined;
      }
    },

    async confirmSyncKey(input) {
      return withHostSecretsCoordinator((coordinator) => coordinator.confirmSyncKey(input));
    },

    async deleteAccount(input) {
      const expected = await readAccountCredentials(credentialDir);
      if (
        !expected ||
        expected.userId !== input.userId ||
        accountApiIssuer(expected.accountUrl) !== input.accountAuthority
      )
        throw new WorkspaceAccessChangedError();
      const client = clientFor(expected.accountUrl);
      await withFreshAccessToken(
        { baseDir: credentialDir, client, expectedIdentity: expected },
        (token) =>
          client.deleteAccount(token, { confirmation: input.confirmation, email: input.email }),
      );
      await withLockedAccountFile(credentialDir, async () => {
        const current = await readAccountFile(credentialDir);
        if (
          !current ||
          current.accountUrl !== expected.accountUrl ||
          current.userId !== expected.userId
        )
          return;
        await deleteAccountCredentials(credentialDir);
        const { hostIdentityPath } = await Effect.runPromise(
          deriveServerPaths(baseDir, options.devUrl).pipe(Effect.provide(EffectPath.layer)),
        );
        await deleteHostIdentity(hostIdentityPath);
        deviceRegistrationAttempt = undefined;
        registrationRefusal = undefined;
        hostSecretsCoordinator = undefined;
      });
      nudgeProEntitlement({ signedOut: true });
    },

    async signOut() {
      await runAuthLogout({
        baseDir,
        devUrl: options.devUrl,
        ...(options.client ? { client: options.client } : {}),
        stdout: () => {},
      });
      deviceRegistrationAttempt = undefined;
      registrationRefusal = undefined;
      hostSecretsCoordinator = undefined;
      nudgeProEntitlement({ signedOut: true });
    },

    isVerificationUrlAllowed(url) {
      // The authorize host varies by provider setup, so only URLs this process issued are allowed, not a host list.
      for (const attempt of pendingSsoAttempts.values()) {
        if (attempt.authorizeUrl === url) return Promise.resolve(true);
      }
      return Promise.resolve(false);
    },
  };
}
