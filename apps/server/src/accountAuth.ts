import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import OS from "node:os";
import path from "node:path";
import { exponentialBackoffMs, jitterMs } from "./backoff";
import { reportReliabilityIssue } from "./reliability";

import {
  type AccountHost,
  type AccountHostEndpoint,
  type AccountHostPlatform,
  EnvironmentId,
  type OrganizationSummary,
} from "@synara/contracts";
import {
  AccountApiError,
  ACCOUNT_URL_ENV_NAME,
  GRANT_REQUEST_TIMEOUT_MS,
  OrganizationRequiredError,
  resolveConfiguredAccountUrl,
  type AccountClient,
} from "@synara/shared/account";
import { Effect, Path } from "effect";

import { withCredentialFileLock } from "./accountCredentialLock";
import { createServerAccountClient } from "./accountHttp";
import { createFileStringExclusively, writeFileStringAtomically } from "./atomicWrite";
import { deriveServerPaths } from "./config";
import { PRIVATE_FILE_MODE } from "./privatePathPermissions";
import {
  deleteHostIdentity,
  generateAndPersistHostIdentity,
  mintHostLinkProof,
  mintHostProof,
  readHostIdentity,
} from "./hostIdentity";
import { decodeJwtClaims } from "./jwtClaims";
import { isLoopbackHost, isWildcardHost } from "./startupAccess";
import { resolveTailscaleEndpoint } from "./tailscaleEndpoint";
import serverPackageJson from "../package.json" with { type: "json" };

export { ACCOUNT_URL_ENV_NAME };

const CREDENTIALS_FILE_NAME = "account-credentials.json";

export function accountApiIssuer(accountUrl: string): string {
  return `${accountUrl.replace(/\/+$/, "")}/api/v1`;
}

export const SESSION_EXPIRED_MESSAGE = "Session expired — sign in again from the Synara app.";

export const WORKSPACE_CHANGED_MESSAGE =
  "Your workspace access changed — sign in again from the Synara app.";

export interface StoredAccountFile {
  readonly accountUrl: string;
  readonly workosClientId: string;
  readonly workosApiUrl: string;
  readonly organizationId?: string;
  readonly userId?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly refreshPendingTokenHash?: string | undefined;
  readonly deviceId?: string;
  readonly deviceJkt?: string;
  readonly hostId?: string;
  readonly hostOwnerUserId?: string;
  readonly hostKeyGeneration?: number;
  readonly remoteBillingPolicy?: {
    readonly apiIssuer: string;
    readonly hostId: string;
    readonly ownerUserId: string;
    readonly enforced: boolean;
  };
  readonly discoverabilityAcknowledgedByHostId?: Readonly<Record<string, true>>;
}

export interface AccountCredentials extends StoredAccountFile {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly organizationId: string;
}

type Stdout = (text: string) => void;

const defaultStdout: Stdout = (text) => {
  process.stdout.write(text);
};

const runWithPath = <A, E>(effect: Effect.Effect<A, E, Path.Path>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(Path.layer)));

export function accountStateDirectory(baseDir: string, devUrl?: URL): string {
  return devUrl === undefined ? baseDir : path.join(baseDir, "dev");
}

export function accountCredentialsPath(baseDir: string): string {
  return path.join(baseDir, CREDENTIALS_FILE_NAME);
}

export async function readAccountFile(
  baseDir: string,
  options?: { readonly throwOnReadError?: boolean },
): Promise<StoredAccountFile | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(accountCredentialsPath(baseDir), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    logAccountSession(baseDir, "credentials_unreadable", {
      failure: "read",
      code: code ?? "unknown",
    });
    if (options?.throwOnReadError) {
      throw new Error("Stored account credentials are temporarily unavailable.", { cause: error });
    }
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logAccountSession(baseDir, "credentials_unreadable", { failure: "parse" });
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) {
    logAccountSession(baseDir, "credentials_unreadable", { failure: "shape" });
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.deviceToken === "string") return undefined;
  try {
    if (
      typeof record.accountUrl !== "string" ||
      typeof record.workosClientId !== "string" ||
      typeof record.workosApiUrl !== "string"
    ) {
      logAccountSession(baseDir, "credentials_unreadable", { failure: "shape" });
      return undefined;
    }
    const hasLinkedHost =
      typeof record.hostId === "string" &&
      typeof record.hostOwnerUserId === "string" &&
      Number.isSafeInteger(record.hostKeyGeneration) &&
      Number(record.hostKeyGeneration) >= 0;
    const hasRegisteredDevice =
      typeof record.deviceId === "string" && typeof record.deviceJkt === "string";
    const hint = record.remoteBillingPolicy;
    const remoteBillingPolicy =
      hasLinkedHost &&
      typeof hint === "object" &&
      hint !== null &&
      "apiIssuer" in hint &&
      hint.apiIssuer === accountApiIssuer(record.accountUrl) &&
      "hostId" in hint &&
      hint.hostId === record.hostId &&
      "ownerUserId" in hint &&
      hint.ownerUserId === record.hostOwnerUserId &&
      "enforced" in hint &&
      typeof hint.enforced === "boolean"
        ? {
            apiIssuer: hint.apiIssuer as string,
            hostId: hint.hostId as string,
            ownerUserId: hint.ownerUserId as string,
            enforced: hint.enforced,
          }
        : undefined;
    const discoverabilityAcknowledgedByHostId =
      typeof record.discoverabilityAcknowledgedByHostId === "object" &&
      record.discoverabilityAcknowledgedByHostId !== null
        ? Object.fromEntries(
            Object.entries(record.discoverabilityAcknowledgedByHostId).filter(
              ([hostId, acknowledged]) => hostId.trim().length > 0 && acknowledged === true,
            ),
          )
        : undefined;
    return {
      accountUrl: record.accountUrl,
      workosClientId: record.workosClientId,
      workosApiUrl: record.workosApiUrl,
      ...(typeof record.organizationId === "string"
        ? { organizationId: record.organizationId }
        : {}),
      ...(typeof record.userId === "string" ? { userId: record.userId } : {}),
      ...(typeof record.accessToken === "string" ? { accessToken: record.accessToken } : {}),
      ...(typeof record.refreshToken === "string" ? { refreshToken: record.refreshToken } : {}),
      ...(typeof record.refreshPendingTokenHash === "string"
        ? { refreshPendingTokenHash: record.refreshPendingTokenHash }
        : {}),
      ...(hasRegisteredDevice
        ? { deviceId: record.deviceId as string, deviceJkt: record.deviceJkt as string }
        : {}),
      ...(remoteBillingPolicy ? { remoteBillingPolicy } : {}),
      ...(hasLinkedHost
        ? {
            hostId: record.hostId as string,
            hostOwnerUserId: record.hostOwnerUserId as string,
            hostKeyGeneration: record.hostKeyGeneration as number,
          }
        : {}),
      ...(discoverabilityAcknowledgedByHostId &&
      Object.keys(discoverabilityAcknowledgedByHostId).length > 0
        ? { discoverabilityAcknowledgedByHostId }
        : {}),
    };
  } catch {
    logAccountSession(baseDir, "credentials_unreadable", { failure: "shape" });
    return undefined;
  }
}

/** A v2 file without `organizationId` counts as signed out; renewing it gives org-less tokens the account refuses. */
export async function readAccountCredentials(
  baseDir: string,
  options?: Parameters<typeof readAccountFile>[1],
): Promise<AccountCredentials | undefined> {
  const stored = await readAccountFile(baseDir, options);
  if (!stored?.accessToken || !stored.refreshToken || !stored.organizationId) return undefined;
  return {
    ...stored,
    accessToken: stored.accessToken,
    refreshToken: stored.refreshToken,
    organizationId: stored.organizationId,
  };
}

export async function writeAccountCredentials(
  baseDir: string,
  credentials: StoredAccountFile,
): Promise<void> {
  await Effect.runPromise(
    writeFileStringAtomically({
      filePath: accountCredentialsPath(baseDir),
      contents: `${JSON.stringify(credentials, null, 2)}\n`,
      mode: PRIVATE_FILE_MODE,
    }),
  );
}

export async function deleteAccountCredentials(baseDir: string): Promise<void> {
  await fs.rm(accountCredentialsPath(baseDir), { force: true });
}

export interface UnlinkLocalAccountHostOptions {
  readonly baseDir: string;
  readonly devUrl?: URL | undefined;
  readonly client?: AccountClient;
}

export async function unlinkLocalAccountHost(
  options: UnlinkLocalAccountHostOptions,
): Promise<void> {
  await withLockedAccountFile(accountStateDirectory(options.baseDir, options.devUrl), async () => {
    const stored = await readAccountFile(accountStateDirectory(options.baseDir, options.devUrl));
    if (!stored?.hostId || stored.hostKeyGeneration === undefined) return;

    const { hostIdentityPath } = await runWithPath(
      deriveServerPaths(options.baseDir, options.devUrl),
    );
    const identity = await readHostIdentity(hostIdentityPath);
    if (!identity) {
      throw new Error("The local host identity is missing, so this machine cannot prove unlinking");
    }
    const environmentId = await resolveEnvironmentId(options.baseDir, options.devUrl);
    const hostProof = await mintHostProof({
      identity,
      apiIssuer: accountApiIssuer(stored.accountUrl),
      environmentId,
      hostId: stored.hostId,
      keyGeneration: stored.hostKeyGeneration,
    });
    await clientFor(stored.accountUrl, options.client).unlinkHost(hostProof, stored.hostId);

    const {
      hostId: _hostId,
      hostOwnerUserId: _hostOwnerUserId,
      hostKeyGeneration: _hostKeyGeneration,
      discoverabilityAcknowledgedByHostId,
      ...session
    } = stored;
    const remainingAcknowledgements = Object.fromEntries(
      Object.entries(discoverabilityAcknowledgedByHostId ?? {}).filter(
        ([acknowledgedHostId]) => acknowledgedHostId !== stored.hostId,
      ),
    ) as Record<string, true>;
    await writeAccountCredentials(accountStateDirectory(options.baseDir, options.devUrl), {
      ...session,
      ...(Object.keys(remainingAcknowledgements).length > 0
        ? { discoverabilityAcknowledgedByHostId: remainingAcknowledgements }
        : {}),
    });
    await deleteHostIdentity(hostIdentityPath);
  });
}

async function deleteAccountCredentialsIfPresent(baseDir: string): Promise<boolean> {
  try {
    await fs.rm(accountCredentialsPath(baseDir));
    return true;
  } catch {
    return false;
  }
}

/** No fallback to DEFAULT_ACCOUNT_URL, so `synara status` can report that account features are not configured. */
export function resolveAccountUrl(input: {
  readonly flag?: string | undefined;
  readonly env?: NodeJS.ProcessEnv;
}): string | undefined {
  return resolveConfiguredAccountUrl(input);
}

/** Create exclusively: `synara auth` and a starting server can race, and an overwrite registers an unpersisted id. */
export async function resolveEnvironmentId(
  baseDir: string,
  devUrl?: URL | undefined,
): Promise<string> {
  const { environmentIdPath } = await runWithPath(deriveServerPaths(baseDir, devUrl));
  const readPersisted = async (): Promise<string | undefined> => {
    try {
      const persisted = (await fs.readFile(environmentIdPath, "utf8")).trim();
      return persisted.length > 0 ? persisted : undefined;
    } catch {
      return undefined;
    }
  };

  const persisted = await readPersisted();
  if (persisted !== undefined) return persisted;

  const generated = randomUUID();
  const created = await Effect.runPromise(
    createFileStringExclusively({ filePath: environmentIdPath, contents: `${generated}\n` }),
  );
  if (created) return generated;
  const winner = await readPersisted();
  if (winner !== undefined) return winner;
  // The file exists but is empty/unreadable — a truncated write from a
  // crashed process. Fail loudly rather than mint an unpersisted id.
  throw new Error(`Environment id file at ${environmentIdPath} exists but holds no id`);
}

const SUPPORTED_PLATFORMS: Record<string, AccountHostPlatform> = {
  darwin: "darwin",
  linux: "linux",
  win32: "windows",
};

export function toAccountHostPlatform(
  platform: NodeJS.Platform | string,
): AccountHostPlatform | undefined {
  return SUPPORTED_PLATFORMS[platform];
}

/** Loopback and wildcard binds are unreachable from other devices, so they yield no endpoint. */
export async function resolveLanEndpoints(
  baseDir: string,
  devUrl?: URL | undefined,
): Promise<AccountHostEndpoint[]> {
  const { serverRuntimeStatePath } = await runWithPath(deriveServerPaths(baseDir, devUrl));
  let state: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(serverRuntimeStatePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return [];
    state = parsed as Record<string, unknown>;
  } catch {
    return [];
  }
  const host = typeof state.host === "string" ? state.host : undefined;
  const endpoints: AccountHostEndpoint[] = [];
  if (host && !isWildcardHost(host) && !isLoopbackHost(host) && typeof state.origin === "string") {
    endpoints.push({ url: state.origin, transport: "lan" });
  }
  if (typeof state.port === "number" && Number.isInteger(state.port)) {
    const tailscale = await resolveTailscaleEndpoint(state.port);
    if (tailscale) endpoints.push(tailscale);
  }
  return endpoints;
}

function describeError(error: unknown): string {
  if (error instanceof AccountApiError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export interface AccountFlowOptions {
  readonly accountUrl: string;
  readonly baseDir: string;
  readonly client?: AccountClient;
  readonly stdout?: Stdout;
  readonly devUrl?: URL | undefined;
  readonly platform?: NodeJS.Platform | string;
  readonly hostname?: string;
  readonly appVersion?: string;
  readonly devicePollDelayMs?: number;
}

function clientFor(accountUrl: string, injected: AccountClient | undefined): AccountClient {
  return injected ?? createServerAccountClient(accountUrl);
}

export class SessionExpiredError extends Error {
  constructor() {
    super(SESSION_EXPIRED_MESSAGE);
    this.name = "SessionExpiredError";
  }
}

export class WorkspaceAccessChangedError extends Error {
  constructor() {
    super(WORKSPACE_CHANGED_MESSAGE);
    this.name = "WorkspaceAccessChangedError";
  }
}

function isUnauthorized(error: unknown): boolean {
  if (!(error instanceof AccountApiError)) return false;
  if (error.status === 401) return error.code !== "bad_proof";
  return (
    error.status === 403 &&
    error.code !== "subscription_required" &&
    error.code !== "not_host_owner" &&
    error.code !== "device_not_registered" &&
    error.code !== "organization_rename_not_allowed"
  );
}

function isGrantRejected(error: unknown): boolean {
  return error instanceof AccountApiError && error.status === 401 && error.code === "unauthorized";
}

export type AccountSessionLogReason =
  | "refresh_rejected"
  | "workspace_refused"
  | "identity_fence"
  | "status_unauthorized"
  | "credentials_unreadable"
  | "refresh_failed"
  | "sign_in_timing";

type AccountSessionLogDetail = Readonly<Record<string, string | number | boolean>>;

const SESSION_LOG_REPEAT_MS = 10 * 60_000;
const sessionLogWrittenAt = new Map<string, number>();

export function logAccountSession(
  baseDir: string,
  reason: AccountSessionLogReason,
  detail: AccountSessionLogDetail = {},
): void {
  const key = `${baseDir}\0${reason}\0${JSON.stringify(detail)}`;
  const now = performance.now();
  const written = sessionLogWrittenAt.get(key);
  if (written !== undefined && now - written < SESSION_LOG_REPEAT_MS) return;
  for (const [writtenKey, at] of sessionLogWrittenAt)
    if (now - at >= SESSION_LOG_REPEAT_MS) sessionLogWrittenAt.delete(writtenKey);
  sessionLogWrittenAt.set(key, now);
  console.warn(`[account] session ${reason}`, detail);
}

function failureDetail(error: unknown): AccountSessionLogDetail {
  if (error instanceof AccountApiError) return { status: error.status, code: error.code };
  return { failure: error instanceof Error ? error.name : typeof error };
}

const IDENTITY_FIELDS = ["accountUrl", "organizationId", "userId", "hostId"] as const;
type IdentityFields = Readonly<
  Partial<Record<(typeof IDENTITY_FIELDS)[number], string | undefined>>
>;

function identityFenceRefused(
  baseDir: string,
  fence: string,
  current: IdentityFields,
  expected: IdentityFields,
): WorkspaceAccessChangedError {
  const field = IDENTITY_FIELDS.find((name) => current[name] !== expected[name]) ?? "none";
  logAccountSession(baseDir, "identity_fence", { fence, field });
  return new WorkspaceAccessChangedError();
}

export interface WithFreshAccessTokenOptions {
  readonly baseDir: string;
  readonly client: AccountClient;
  readonly credentials?: AccountCredentials;
  readonly expectedIdentity?: Pick<
    StoredAccountFile,
    "accountUrl" | "userId" | "organizationId" | "hostId"
  >;
}

function withoutSession(credentials: StoredAccountFile): StoredAccountFile {
  const {
    accessToken: _accessToken,
    refreshToken: _refreshToken,
    refreshPendingTokenHash: _refreshPendingTokenHash,
    organizationId: _organizationId,
    userId: _userId,
    ...rest
  } = credentials;
  return rest;
}

export function withLockedAccountFile<A>(baseDir: string, fn: () => Promise<A>): Promise<A> {
  return withCredentialFileLock(accountCredentialsPath(baseDir), fn);
}

export async function recordRemoteBillingPolicy(
  baseDir: string,
  expected: { readonly accountUrl: string; readonly hostId: string; readonly ownerUserId: string },
  enforced: boolean,
): Promise<boolean> {
  return withLockedAccountFile(baseDir, async () => {
    const current = await readAccountFile(baseDir);
    const apiIssuer = accountApiIssuer(expected.accountUrl);
    if (
      !current ||
      accountApiIssuer(current.accountUrl) !== apiIssuer ||
      current.hostId !== expected.hostId ||
      current.hostOwnerUserId !== expected.ownerUserId
    )
      return false;
    if (current.remoteBillingPolicy?.enforced === enforced) return true;
    await writeAccountCredentials(baseDir, {
      ...current,
      remoteBillingPolicy: {
        apiIssuer,
        hostId: expected.hostId,
        ownerUserId: expected.ownerUserId,
        enforced,
      },
    });
    return true;
  });
}

function generateHostIdentityForLink(
  baseDir: string,
  hostIdentityPath: string,
  expected?: Pick<StoredAccountFile, "accountUrl" | "organizationId" | "userId">,
) {
  return withLockedAccountFile(baseDir, async () => {
    const current = expected ? await readAccountFile(baseDir) : undefined;
    if (
      expected &&
      (!current ||
        current.accountUrl !== expected.accountUrl ||
        current.organizationId !== expected.organizationId ||
        current.userId !== expected.userId)
    )
      throw new WorkspaceAccessChangedError();
    return generateAndPersistHostIdentity(hostIdentityPath);
  });
}

/** Clear only if the disk token is still the rejected one; a stale caller must not wipe a freshly rotated pair. */
async function clearStoredSessionIfCurrent(
  baseDir: string,
  consumedRefreshToken: string,
): Promise<boolean> {
  return withLockedAccountFile(baseDir, async () => {
    const current = await readAccountFile(baseDir);
    if (!current || current.refreshToken !== consumedRefreshToken) return false;
    await writeAccountCredentials(baseDir, withoutSession(current));
    return true;
  });
}

type SessionRenewal =
  | { kind: "renewed"; accessToken: string; refreshToken: string; userId: string | undefined }
  | { kind: "expired" };

/** WorkOS answers a replay within its 30 s grace with the rotated pair, so retrying the same token recovers. */
const RENEWAL_ATTEMPTS = 4;
const RENEWAL_RETRY_BASE_MS = 1_000;
const RENEWAL_RETRY_MAX_MS = 4_000;
const RENEWAL_RETRY_WINDOW_MS = 28_000;

/** After a failed series later renewals wait (5 s doubling to 1 min), so pollers do not hammer a downed service. */
const RENEWAL_COOLDOWN_BASE_MS = 5_000;
const RENEWAL_COOLDOWN_MAX_MS = 60_000;

type RenewalCooldown = {
  readonly tokenHash: string;
  readonly failedSeries: number;
  readonly until: number;
  readonly error: unknown;
  readonly signature: string;
  readonly serviceUnreachable: boolean;
  readonly probed: boolean;
};

const renewalCooldowns = new Map<string, RenewalCooldown>();

function isAccountServiceUnreachable(error: unknown): boolean {
  return !(error instanceof AccountApiError) || error.status === 408 || error.status === 503;
}

function classifyRefreshFailure(
  error: unknown,
): "rejected" | "transient" | "not-attempted" | "refused" {
  if (!(error instanceof AccountApiError)) return "transient";
  if (isGrantRejected(error)) return "rejected";
  if (error.status === 429 && error.code === "refresh_not_attempted") return "not-attempted";
  if (error.status === 408 || error.status === 429 || error.status >= 500) return "transient";
  return "refused";
}

/** Re-read inside the lock: refresh tokens are single-use, so the loser of a race must use the winner's pair. */
async function renewSession(
  baseDir: string,
  client: AccountClient,
  consumed: AccountCredentials,
  answeredDuring: RenewalCooldown | undefined,
): Promise<SessionRenewal> {
  return withLockedAccountFile(baseDir, async (): Promise<SessionRenewal> => {
    const current = await readAccountFile(baseDir, { throwOnReadError: true });
    if (!current?.refreshToken || !current.organizationId) return { kind: "expired" };
    if (
      current.accountUrl !== consumed.accountUrl ||
      current.organizationId !== consumed.organizationId ||
      (current.userId !== consumed.userId &&
        (consumed.userId !== undefined || current.refreshToken !== consumed.refreshToken))
    )
      throw identityFenceRefused(
        baseDir,
        "renewal_stored_account",
        {
          accountUrl: current.accountUrl,
          organizationId: current.organizationId,
          userId: current.userId,
        },
        {
          accountUrl: consumed.accountUrl,
          organizationId: consumed.organizationId,
          userId: consumed.userId,
        },
      );
    if (current.refreshToken !== consumed.refreshToken) {
      return current.accessToken
        ? {
            kind: "renewed",
            accessToken: current.accessToken,
            refreshToken: current.refreshToken,
            userId: current.userId,
          }
        : { kind: "expired" };
    }

    const { refreshToken, organizationId } = current;
    const tokenHash = createHash("sha256").update(refreshToken).digest("hex");
    const cooldown = renewalCooldowns.get(baseDir);
    const previous = cooldown?.tokenHash === tokenHash ? cooldown : undefined;
    const coolingDown = previous !== undefined && performance.now() < previous.until;
    // A cooldown from an unreachable service ends early once for a caller the service just answered.
    const probing =
      coolingDown && previous === answeredDuring && previous.serviceUnreachable && !previous.probed;
    if (coolingDown && !probing) throw previous.error;

    const startedAt = performance.now();
    let refreshed;
    for (let attempt = 1; ; attempt++) {
      try {
        refreshed = await client.refreshAccessToken({ refreshToken, organizationId });
        break;
      } catch (refreshError) {
        const failure = classifyRefreshFailure(refreshError);
        if (failure === "rejected") {
          renewalCooldowns.delete(baseDir);
          reportReliabilityIssue("account.refresh_rejected");
          logAccountSession(baseDir, "refresh_rejected", {
            ...failureDetail(refreshError),
            attempt,
            failedSeriesBefore: previous?.failedSeries ?? 0,
            legacyPendingMarker: current.refreshPendingTokenHash !== undefined,
          });
          await writeAccountCredentials(baseDir, withoutSession(current));
          return { kind: "expired" };
        }
        const delay = jitterMs(
          exponentialBackoffMs(attempt, RENEWAL_RETRY_BASE_MS, RENEWAL_RETRY_MAX_MS),
        );
        if (
          failure === "transient" &&
          attempt < RENEWAL_ATTEMPTS &&
          performance.now() - startedAt + delay <= RENEWAL_RETRY_WINDOW_MS
        ) {
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
          if (performance.now() - startedAt <= RENEWAL_RETRY_WINDOW_MS) continue;
        }
        reportReliabilityIssue(
          failure === "not-attempted"
            ? "account.refresh_rate_limited"
            : "account.refresh_uncertain",
        );
        const failedSeries = (previous?.failedSeries ?? 0) + 1;
        const cooldownMs = jitterMs(
          exponentialBackoffMs(failedSeries, RENEWAL_COOLDOWN_BASE_MS, RENEWAL_COOLDOWN_MAX_MS),
        );
        const detail = { ...failureDetail(refreshError), outcome: failure };
        const signature = JSON.stringify(detail);
        renewalCooldowns.set(baseDir, {
          tokenHash,
          failedSeries,
          until: performance.now() + cooldownMs,
          error: refreshError,
          signature,
          serviceUnreachable: isAccountServiceUnreachable(refreshError),
          probed: probing,
        });
        if ((failedSeries & (failedSeries - 1)) === 0 || previous?.signature !== signature)
          logAccountSession(baseDir, "refresh_failed", {
            ...detail,
            attempts: attempt,
            failedSeries,
            retryInMs: Math.round(cooldownMs),
            legacyPendingMarker: current.refreshPendingTokenHash !== undefined,
          });
        throw refreshError;
      }
    }
    renewalCooldowns.delete(baseDir);

    if (current.userId !== undefined && refreshed.user.id !== current.userId)
      throw identityFenceRefused(
        baseDir,
        "renewal_refreshed_user",
        { userId: refreshed.user.id },
        { userId: current.userId },
      );
    const { refreshPendingTokenHash: _legacyPendingMarker, ...stored } = current;
    await writeAccountCredentials(baseDir, {
      ...stored,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      userId: refreshed.user.id,
    });
    return {
      kind: "renewed",
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      userId: refreshed.user.id,
    };
  });
}

export async function withFreshAccessToken<A>(
  options: WithFreshAccessTokenOptions,
  fn: (accessToken: string, userId: string | undefined) => Promise<A>,
): Promise<A> {
  const { baseDir, client } = options;
  const credentials = options.credentials ?? (await readAccountCredentials(baseDir));
  if (!credentials) throw new SessionExpiredError();
  const assertIdentity = (current: StoredAccountFile, fence: string) => {
    const expected = options.expectedIdentity;
    if (
      expected &&
      (current.accountUrl !== expected.accountUrl ||
        current.userId !== expected.userId ||
        current.organizationId !== expected.organizationId ||
        current.hostId !== expected.hostId)
    )
      throw identityFenceRefused(baseDir, fence, current, expected);
  };
  assertIdentity(credentials, "expected_identity_before_send");
  const send = async (
    accessToken: string,
    refreshToken: string,
    userId: string | undefined,
  ): Promise<A> => {
    try {
      return await fn(accessToken, userId);
    } catch (error) {
      if (!(error instanceof OrganizationRequiredError)) throw error;
      const cleared = await clearStoredSessionIfCurrent(baseDir, refreshToken);
      logAccountSession(baseDir, "workspace_refused", {
        cleared,
        organizations: error.organizations.length,
      });
      throw new WorkspaceAccessChangedError();
    }
  };
  let answeredDuring: RenewalCooldown | undefined;
  if (!accessTokenOutlived(baseDir, credentials.accessToken)) {
    try {
      return await send(credentials.accessToken, credentials.refreshToken, credentials.userId);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      answeredDuring = renewalCooldowns.get(baseDir);
    }
  }

  const renewal = await renewSession(baseDir, client, credentials, answeredDuring);
  if (renewal.kind === "expired") throw new SessionExpiredError();
  const current = await readAccountCredentials(baseDir, { throwOnReadError: true });
  if (!current) throw new SessionExpiredError();
  if (
    current.accountUrl !== credentials.accountUrl ||
    current.organizationId !== credentials.organizationId ||
    current.userId !== renewal.userId
  )
    throw identityFenceRefused(
      baseDir,
      "after_renewal",
      {
        accountUrl: current.accountUrl,
        organizationId: current.organizationId,
        userId: current.userId,
      },
      {
        accountUrl: credentials.accountUrl,
        organizationId: credentials.organizationId,
        userId: renewal.userId,
      },
    );
  assertIdentity(current, "expected_identity_after_renewal");
  accessTokenOutlived(baseDir, renewal.accessToken);
  return send(renewal.accessToken, renewal.refreshToken, renewal.userId);
}

const accessTokenFirstSeen = new Map<string, { readonly tokenHash: string; readonly at: number }>();

function accessTokenOutlived(baseDir: string, accessToken: string): boolean {
  const claims = decodeJwtClaims(accessToken);
  const exp = claims?.exp;
  const iat = claims?.iat;
  if (typeof exp !== "number" || typeof iat !== "number" || !(exp > iat)) return false;
  const tokenHash = createHash("sha256").update(accessToken).digest("hex");
  const seen = accessTokenFirstSeen.get(baseDir);
  if (seen?.tokenHash !== tokenHash) {
    accessTokenFirstSeen.set(baseDir, { tokenHash, at: performance.now() });
    return false;
  }
  return performance.now() - seen.at >= (exp - iat) * 1_000;
}

export async function selectOrganization(
  organizations: readonly OrganizationSummary[],
): Promise<OrganizationSummary> {
  const first = organizations[0];
  if (!first) {
    throw new Error(
      "Your account has no workspace to sign in to. Contact your administrator, or create one in the WorkOS dashboard.",
    );
  }
  if (organizations.length > 1) {
    throw new AccountApiError({
      code: "multiple_organizations_unsupported",
      status: 403,
      message: "Multiple workspaces aren't supported yet",
    });
  }
  return first;
}

/** Re-read credentials after the link; writing back a stale pair over a rotated one would spend the session. */
async function linkThisHost(
  options: AccountFlowOptions,
  client: AccountClient,
  stdout: Stdout,
): Promise<void> {
  const platform = toAccountHostPlatform(options.platform ?? process.platform);
  if (!platform) {
    stdout(
      `Signed in, but this host was not registered: platform "${String(options.platform ?? process.platform)}" is not supported for remote hosts (darwin, linux, windows).\n`,
    );
    return;
  }

  const environmentId = await resolveEnvironmentId(options.baseDir, options.devUrl);
  const name = options.hostname ?? OS.hostname();
  const appVersion = options.appVersion ?? serverPackageJson.version;
  const { hostIdentityPath } = await runWithPath(
    deriveServerPaths(options.baseDir, options.devUrl),
  );

  const expected = await withLockedAccountFile(
    accountStateDirectory(options.baseDir, options.devUrl),
    async () => {
      const current = await readAccountCredentials(
        accountStateDirectory(options.baseDir, options.devUrl),
      );
      if (!current) throw new SessionExpiredError();
      if (current.accountUrl !== options.accountUrl) throw new WorkspaceAccessChangedError();
      if (!current.userId || !current.hostOwnerUserId || current.hostOwnerUserId === current.userId)
        return current;
      const {
        hostId: _hostId,
        hostOwnerUserId: _hostOwnerUserId,
        hostKeyGeneration: _hostKeyGeneration,
        remoteBillingPolicy: _remoteBillingPolicy,
        discoverabilityAcknowledgedByHostId: _discoverabilityAcknowledgedByHostId,
        ...session
      } = current;
      await writeAccountCredentials(
        accountStateDirectory(options.baseDir, options.devUrl),
        session,
      );
      await deleteHostIdentity(hostIdentityPath);
      return session;
    },
  );

  let linked;
  let linkedPublicKeyPem: string | undefined;
  try {
    const challenge = await withFreshAccessToken(
      {
        baseDir: accountStateDirectory(options.baseDir, options.devUrl),
        client,
        expectedIdentity: expected,
      },
      (accessToken) =>
        client.startHostLink(accessToken, {
          environmentId: EnvironmentId.makeUnsafe(environmentId),
          name,
          platform,
          kind: "local",
        }),
    );
    // Persist the key before completing so the account never accepts a public key this process did not keep.
    const identity = await generateHostIdentityForLink(
      accountStateDirectory(options.baseDir, options.devUrl),
      hostIdentityPath,
      expected,
    );
    linkedPublicKeyPem = identity.publicKeyPem;
    const proof = await mintHostLinkProof({
      identity,
      apiIssuer: accountApiIssuer(options.accountUrl),
      environmentId,
      challengeId: challenge.challengeId,
      nonce: challenge.nonce,
      name,
      platform,
      appVersion,
    });
    linked = await client.completeHostLink({ challengeId: challenge.challengeId, proof });
  } catch (error) {
    stdout(
      `Signed in, but linking this host failed: ${describeError(error)}\nRun \`synara auth\` to try again.\n`,
    );
    return;
  }

  const endpoints = await resolveLanEndpoints(options.baseDir, options.devUrl);
  const saved = await withLockedAccountFile(
    accountStateDirectory(options.baseDir, options.devUrl),
    async () => {
      const current = await readAccountFile(accountStateDirectory(options.baseDir, options.devUrl));
      if (!current) return "missing" as const;
      if (
        current.accountUrl !== expected.accountUrl ||
        current.organizationId !== expected.organizationId ||
        current.userId !== expected.userId ||
        (current.userId !== undefined && current.userId !== linked.host.ownerUserId)
      )
        throw new WorkspaceAccessChangedError();
      const persistedIdentity = await readHostIdentity(hostIdentityPath);
      if (!persistedIdentity || persistedIdentity.publicKeyPem !== linkedPublicKeyPem) {
        return "superseded" as const;
      }
      await writeAccountCredentials(accountStateDirectory(options.baseDir, options.devUrl), {
        ...current,
        hostId: linked.host.id,
        hostOwnerUserId: linked.host.ownerUserId,
        hostKeyGeneration: linked.host.keyGeneration,
      });
      return "saved" as const;
    },
  );
  if (saved === "missing") {
    stdout(
      `Linked this host as "${linked.host.name}" (${linked.host.id}), but the local credentials file disappeared before the link could be saved.\nRun \`synara auth\` again; unlink the stale host if it lingers.\n`,
    );
    return;
  }
  if (saved === "superseded") {
    stdout(
      "Another host link completed with a newer local key, so this link result was not stored.\n",
    );
    return;
  }

  if (endpoints.length > 0) {
    try {
      const { hostIdentityPath } = await runWithPath(
        deriveServerPaths(options.baseDir, options.devUrl),
      );
      const identity = await readHostIdentity(hostIdentityPath);
      if (identity) {
        const hostProof = await mintHostProof({
          identity,
          apiIssuer: accountApiIssuer(options.accountUrl),
          environmentId,
          hostId: linked.host.id,
          keyGeneration: linked.host.keyGeneration,
        });
        await client.replaceHostEndpoints(hostProof, linked.host.id, endpoints);
      }
    } catch {}
  }

  stdout(
    [
      `Signed in to ${options.accountUrl}.`,
      `Linked this host as "${linked.host.name}" (${linked.host.platform}, ${linked.host.id}).`,
      endpoints.length === 0
        ? "No reachable endpoint was advertised — start the server on a LAN address to make this host reachable."
        : `Advertising ${endpoints.map((endpoint) => endpoint.url).join(", ")}.`,
      "",
    ].join("\n"),
  );
}

export async function ensureLocalAccountHostLinked(options: AccountFlowOptions): Promise<void> {
  const existing = await readAccountCredentials(
    accountStateDirectory(options.baseDir, options.devUrl),
  );
  if (!existing) return;
  const { hostIdentityPath } = await runWithPath(
    deriveServerPaths(options.baseDir, options.devUrl),
  );
  if (
    existing.hostId &&
    existing.hostOwnerUserId &&
    existing.hostOwnerUserId === existing.userId &&
    existing.hostKeyGeneration !== undefined &&
    (await readHostIdentity(hostIdentityPath))
  ) {
    return;
  }
  await linkThisHost(
    options,
    clientFor(existing.accountUrl, options.client),
    options.stdout ?? (() => {}),
  );
}

export async function resolveAuthLoginAccountUrl(options: {
  readonly baseDir: string;
  readonly explicitUrl: string | undefined;
  readonly devUrl?: URL;
}): Promise<string | undefined> {
  const stored = await readAccountCredentials(
    accountStateDirectory(options.baseDir, options.devUrl),
  );
  if (!stored) return options.explicitUrl;
  if (options.explicitUrl !== undefined && options.explicitUrl !== stored.accountUrl) {
    throw new Error(
      `This machine is signed in to ${stored.accountUrl}, but ${options.explicitUrl} was requested. Run \`synara auth logout\` first to link against a different account service.`,
    );
  }
  return stored.accountUrl;
}

export async function runAuthLogin(options: AccountFlowOptions): Promise<void> {
  const stdout = options.stdout ?? defaultStdout;
  const existing = await readAccountCredentials(
    accountStateDirectory(options.baseDir, options.devUrl),
  );
  if (!existing) {
    stdout(
      "Not signed in — sign in from the Synara app first (account menu), then run `synara auth` to link this machine.\n",
    );
    return;
  }

  const { hostIdentityPath } = await runWithPath(
    deriveServerPaths(options.baseDir, options.devUrl),
  );
  if (
    existing.hostId &&
    existing.hostOwnerUserId &&
    existing.hostOwnerUserId === existing.userId &&
    existing.hostKeyGeneration !== undefined &&
    (await readHostIdentity(hostIdentityPath))
  ) {
    stdout(
      `Already signed in to ${existing.accountUrl} and this host is linked.\nRun \`synara auth logout\` first to link as someone else.\n`,
    );
    return;
  }

  const client = clientFor(options.accountUrl, options.client);
  stdout("Signed in — completing host link.\n");
  await linkThisHost(options, client, stdout);
}

export async function runDeviceCodeHostLink(options: AccountFlowOptions): Promise<void> {
  const stdout = options.stdout ?? defaultStdout;
  const client = clientFor(options.accountUrl, options.client);
  const platform = toAccountHostPlatform(options.platform ?? process.platform);
  if (!platform)
    throw new Error(`Unsupported host platform: ${options.platform ?? process.platform}`);
  const code = await client.startDeviceHostLink();
  stdout(
    "On another computer, sign in to the Synara desktop app.\n" +
      "Go to Settings → Connections → Devices → SSH → Enter a code.\n" +
      `Enter ${code.userCode} and select Approve.\nWaiting for approval…\n`,
  );
  const expiresAt = new Date(code.expiresAt).getTime();
  let challenge: Awaited<ReturnType<AccountClient["exchangeDeviceHostLink"]>>;
  while (true) {
    if (Date.now() >= expiresAt) throw new Error("The device link code expired");
    try {
      challenge = await client.exchangeDeviceHostLink({ deviceCode: code.deviceCode });
      break;
    } catch (error) {
      if (!(error instanceof AccountApiError) || error.code !== "approval_pending") throw error;
      await new Promise<void>((resolve) =>
        setTimeout(resolve, options.devicePollDelayMs ?? code.interval * 1_000),
      );
    }
  }
  const environmentId = await resolveEnvironmentId(options.baseDir, options.devUrl);
  const name = options.hostname ?? OS.hostname();
  const { hostIdentityPath } = await runWithPath(
    deriveServerPaths(options.baseDir, options.devUrl),
  );
  const identity = await generateHostIdentityForLink(
    accountStateDirectory(options.baseDir, options.devUrl),
    hostIdentityPath,
  );
  const proof = await mintHostLinkProof({
    identity,
    apiIssuer: accountApiIssuer(options.accountUrl),
    environmentId,
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    name,
    platform,
    appVersion: options.appVersion ?? serverPackageJson.version,
  });
  const linked = await client.completeHostLink({ challengeId: challenge.challengeId, proof });
  const instance = await client.instance();
  await withLockedAccountFile(accountStateDirectory(options.baseDir, options.devUrl), async () => {
    const persistedIdentity = await readHostIdentity(hostIdentityPath);
    if (!persistedIdentity || persistedIdentity.publicKeyPem !== identity.publicKeyPem) {
      throw new Error("Another host link superseded this device-code link with a newer local key");
    }
    const previous = await readAccountFile(accountStateDirectory(options.baseDir, options.devUrl));
    await writeAccountCredentials(accountStateDirectory(options.baseDir, options.devUrl), {
      ...(previous?.accountUrl === options.accountUrl ? previous : {}),
      accountUrl: options.accountUrl,
      workosClientId: instance.clientId,
      workosApiUrl: instance.workosApiUrl,
      hostId: linked.host.id,
      hostOwnerUserId: linked.host.ownerUserId,
      hostKeyGeneration: linked.host.keyGeneration,
    });
  });
  await refreshHostRegistration({
    baseDir: options.baseDir,
    client,
    ...(options.devUrl ? { devUrl: options.devUrl } : {}),
  }).catch(() => {});
  stdout(`Linked this host as "${linked.host.name}" (${linked.host.id}).\n`);
}

export interface ScopedSessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly organizationId: string;
  readonly userId: string;
}

export interface ScopeTokenToWorkspaceOptions {
  readonly client: AccountClient;
  readonly chooseOrganization: (
    organizations: readonly OrganizationSummary[],
  ) => Promise<OrganizationSummary>;
  readonly onOrganizationChosen?: (organization: OrganizationSummary) => void;
  readonly measure?: <A>(
    step: "workspace_probe" | "workspace_refresh",
    run: () => Promise<A>,
  ) => Promise<A>;
}

/** WorkOS sign-in tokens lack `org_id`, so the `/me` probe 403s with memberships (and provisions a first workspace). */
export async function scopeTokenToWorkspace(
  token: { accessToken: string; refreshToken: string },
  options: ScopeTokenToWorkspaceOptions,
): Promise<ScopedSessionTokens> {
  const { client, chooseOrganization, onOrganizationChosen } = options;
  const measure = options.measure ?? (<A>(_step: string, run: () => Promise<A>) => run());

  let organizations: readonly OrganizationSummary[];
  try {
    const me = await measure("workspace_probe", () => client.me(token.accessToken));
    return {
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      organizationId: me.organization.id,
      userId: me.id,
    };
  } catch (error) {
    if (!(error instanceof OrganizationRequiredError)) throw error;
    organizations = error.organizations;
  }

  const organization = await chooseOrganization(organizations);
  // Redeeming the refresh token spends it; persist the rotated pair, not the one passed in.
  const refreshed = await measure("workspace_refresh", () =>
    client.refreshAccessToken({
      refreshToken: token.refreshToken,
      organizationId: organization.id,
      timeoutMs: GRANT_REQUEST_TIMEOUT_MS,
    }),
  );

  onOrganizationChosen?.(organization);
  return {
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken,
    organizationId: organization.id,
    userId: refreshed.user.id,
  };
}

export interface RefreshHostRegistrationOptions {
  readonly baseDir: string;
  readonly client?: AccountClient;
  readonly devUrl?: URL | undefined;
  readonly appVersion?: string;
}

export async function refreshHostRegistration(
  options: RefreshHostRegistrationOptions,
): Promise<void> {
  const credentials = await readAccountFile(accountStateDirectory(options.baseDir, options.devUrl));
  if (!credentials?.hostId || credentials.hostKeyGeneration === undefined) return;

  const client = clientFor(credentials.accountUrl, options.client);
  const endpoints = await resolveLanEndpoints(options.baseDir, options.devUrl);
  const environmentId = await resolveEnvironmentId(options.baseDir, options.devUrl);
  const { hostIdentityPath } = await runWithPath(
    deriveServerPaths(options.baseDir, options.devUrl),
  );
  const identity = await readHostIdentity(hostIdentityPath);
  if (!identity) return;
  const hostProof = await mintHostProof({
    identity,
    apiIssuer: accountApiIssuer(credentials.accountUrl),
    environmentId,
    hostId: credentials.hostId,
    keyGeneration: credentials.hostKeyGeneration,
  });
  await client.replaceHostEndpoints(
    hostProof,
    credentials.hostId,
    endpoints,
    options.appVersion ?? serverPackageJson.version,
  );
}

/** Sign-out uses the account the credentials were minted against, never an ambient `SYNARA_ACCOUNT_URL`. */
export interface LogoutOptions {
  readonly baseDir: string;
  readonly devUrl?: URL | undefined;
  readonly client?: AccountClient;
  readonly stdout?: Stdout;
}

export async function runAuthLogout(options: LogoutOptions): Promise<void> {
  const stdout = options.stdout ?? defaultStdout;
  // Whole logout runs under the credential lock so a slow refresh cannot recreate the file after deletion.
  await withLockedAccountFile(accountStateDirectory(options.baseDir, options.devUrl), async () => {
    const credentials = await readAccountFile(
      accountStateDirectory(options.baseDir, options.devUrl),
    );
    if (!credentials) {
      const stale = await deleteAccountCredentialsIfPresent(
        accountStateDirectory(options.baseDir, options.devUrl),
      );
      stdout(
        stale
          ? "Removed stale credentials from a previous version. The host record may need manual removal.\n"
          : "Not signed in — nothing to do.\n",
      );
      return;
    }

    // Remote calls are best effort so local credentials are dropped even when the network is down.
    const client = clientFor(credentials.accountUrl, options.client);

    if (credentials.hostId && credentials.hostKeyGeneration !== undefined) {
      try {
        const environmentId = await resolveEnvironmentId(options.baseDir, options.devUrl);
        const { hostIdentityPath } = await runWithPath(
          deriveServerPaths(options.baseDir, options.devUrl),
        );
        const identity = await readHostIdentity(hostIdentityPath);
        if (identity) {
          const hostProof = await mintHostProof({
            identity,
            apiIssuer: accountApiIssuer(credentials.accountUrl),
            environmentId,
            hostId: credentials.hostId,
            keyGeneration: credentials.hostKeyGeneration,
          });
          await client.unlinkHost(hostProof, credentials.hostId);
          stdout(`Unlinked host ${credentials.hostId} from the account.\n`);
        }
      } catch (error) {
        stdout(`Could not unlink host ${credentials.hostId}: ${describeError(error)}\n`);
      }
    }

    await deleteAccountCredentials(accountStateDirectory(options.baseDir, options.devUrl));
    const { hostIdentityPath } = await runWithPath(
      deriveServerPaths(options.baseDir, options.devUrl),
    );
    await deleteHostIdentity(hostIdentityPath);
    stdout(
      `Signed out of ${credentials.accountUrl}. Local credentials deleted.\nThe browser session at the identity provider expires on its own.\n`,
    );
  });
}

export interface StatusOptions {
  readonly accountUrl?: string | undefined;
  readonly baseDir: string;
  readonly client?: AccountClient;
  readonly stdout?: Stdout;
  readonly devUrl?: URL | undefined;
}

function formatEndpoints(host: AccountHost): string {
  return host.endpoints.length === 0
    ? "—"
    : host.endpoints.map((endpoint) => `${endpoint.url} (${endpoint.transport})`).join(", ");
}

function renderHostTable(hosts: readonly AccountHost[], thisHostId: string | undefined): string {
  const header = ["", "NAME", "PLATFORM", "KIND", "ENDPOINTS", "LAST SEEN"];
  const rows = hosts.map((host) => [
    host.id === thisHostId ? "*" : "",
    host.name,
    host.platform,
    host.kind,
    formatEndpoints(host),
    host.lastSeenAt,
  ]);
  const widths = header.map((_, column) =>
    Math.max(header[column]?.length ?? 0, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const renderRow = (cells: string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd();
  return [renderRow(header), ...rows.map(renderRow)].join("\n");
}

export async function runStatus(options: StatusOptions): Promise<void> {
  const stdout = options.stdout ?? defaultStdout;
  if (!options.accountUrl) {
    stdout(
      `Account features are not configured — set ${ACCOUNT_URL_ENV_NAME} (or pass --account-url) to point at a Synara account server.\n`,
    );
    return;
  }

  const credentials = await readAccountCredentials(
    accountStateDirectory(options.baseDir, options.devUrl),
  );
  if (!credentials) {
    stdout(`Not signed in to ${options.accountUrl} — sign in from the Synara app.\n`);
    return;
  }

  const client = clientFor(credentials.accountUrl, options.client);
  let sessionCredentials = credentials;
  const withToken = <A>(fn: (accessToken: string) => Promise<A>) =>
    withFreshAccessToken(
      {
        baseDir: accountStateDirectory(options.baseDir, options.devUrl),
        client,
        credentials: sessionCredentials,
      },
      fn,
    );

  let me;
  try {
    me = await withToken((accessToken) => client.me(accessToken));
    const current = await readAccountCredentials(
      accountStateDirectory(options.baseDir, options.devUrl),
    );
    if (!current) throw new SessionExpiredError();
    if (
      current.accountUrl !== credentials.accountUrl ||
      current.organizationId !== credentials.organizationId ||
      (current.userId !== (credentials.userId ?? me.id) &&
        !(
          credentials.userId === undefined &&
          current.userId === undefined &&
          current.refreshToken === credentials.refreshToken
        ))
    )
      throw new WorkspaceAccessChangedError();
    sessionCredentials = current;
  } catch (error) {
    if (error instanceof SessionExpiredError) {
      stdout(`${SESSION_EXPIRED_MESSAGE}\n`);
      return;
    }
    if (error instanceof WorkspaceAccessChangedError) {
      stdout(`${WORKSPACE_CHANGED_MESSAGE}\n`);
      return;
    }
    const rejected =
      error instanceof AccountApiError && (error.status === 401 || error.status === 403);
    stdout(
      rejected
        ? `Signed in to ${credentials.accountUrl}, but the account rejected the stored token: ${describeError(error)}\nRun \`synara auth logout\`, then sign in again from the Synara app.\n`
        : `Signed in to ${credentials.accountUrl}, but could not reach the account: ${describeError(error)}\n`,
    );
    return;
  }

  stdout(
    `Account:  ${credentials.accountUrl}\nSigned in: ${me.name} <${me.email}>\nWorkspace: ${me.organization.name}\n`,
  );

  let hosts: readonly AccountHost[];
  try {
    hosts = (await withToken((accessToken) => client.listHosts(accessToken))).hosts;
  } catch (error) {
    stdout(`Could not list hosts: ${describeError(error)}\n`);
    return;
  }

  const thisHost = credentials.hostId
    ? hosts.find((host) => host.id === credentials.hostId)
    : undefined;
  stdout(
    thisHost
      ? `This host: ${thisHost.name} (${thisHost.platform}, ${thisHost.kind}) — ${formatEndpoints(thisHost)}\n`
      : "This host: not registered — run `synara auth` to register it.\n",
  );

  stdout(
    hosts.length === 0
      ? "\nNo hosts registered on this account.\n"
      : `\nHosts (${hosts.length}):\n${renderHostTable(hosts, credentials.hostId)}\n`,
  );
}
