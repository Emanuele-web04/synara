// FILE: providerUsage/providers/claude.ts
// Purpose: Live Claude (Anthropic) usage fetcher. Reads the Claude Code OAuth token from
// ~/.claude/.credentials.json or the macOS keychain ("Claude Code-credentials", possibly
// hex-encoded) read-only, and calls the OAuth usage endpoint, mapping the 5h/weekly windows,
// the per-model weekly windows (Fable, Sonnet, Opus) + extra-usage credits.
//
// Token freshness is delegated to the Claude CLI (`claude auth status` under the shared
// auth-status lock). Anthropic rotates the single-use refresh token on every redemption, so
// this process must never call the OAuth token endpoint with a credential the CLI owns:
// consuming that refresh token without writing the rotation back to the CLI's store would
// invalidate the on-disk/keychain login and force the user to re-authenticate.

import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import nodePath from "node:path";
import { promisify } from "node:util";

import type {
  ServerProviderUsageLimit,
  ServerProviderUsageLine,
  ServerProviderUsageSnapshot,
} from "@synara/contracts";
import { execProcessFile } from "@synara/shared/processRuntime";

import { createLogger } from "../../logger";
import { acquireClaudeAuthStatusLock } from "../../provider/claudeAuthStatusLock";
import { buildClaudeProcessEnv } from "../../provider/claudeProcessEnv";
import { parseManagedWorktreeWorkspaceRoot } from "../../workspace/managedWorktree";
import {
  credentialFingerprint,
  decodeKeychainJson,
  readJsonFile,
  readKeychainPassword,
} from "../credentials";
import {
  fetchJson,
  isAuthFailureStatus,
  isEdgeBlockedResponse,
  isRateLimitStatus,
  parseRetryAfterMs,
} from "../http";
import {
  asFiniteNumber,
  asRecord,
  asString,
  buildSnapshot,
  clampPercent,
  errorSnapshot,
  formatUsd,
  isoFromString,
  needsAuthSnapshot,
  titleCase,
  unsupportedSnapshot,
} from "../parse";
import { createRateLimitResilience } from "../rateLimitResilience";
import type { ProviderUsageContext, ProviderUsageFetcher } from "../types";

const execFileAsync = promisify(execProcessFile);
const log = createLogger("provider-usage:claude");

const SOURCE = "claude-oauth-usage";
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const KEYCHAIN_SERVICE = "Claude Code-credentials";
const REFRESH_BUFFER_MS = 5 * 60 * 1000;
const AUTH_NUDGE_TIMEOUT_MS = 20_000;
// A successful CLI refresh keeps the token fresh for hours; the cooldown only bounds how often a
// *failing* nudge (logged-out user, missing binary) can re-spawn the CLI under steady polling.
const AUTH_NUDGE_COOLDOWN_MS = 5 * 60 * 1000;
const SESSION_WINDOW_MINS = 5 * 60;
const WEEKLY_WINDOW_MINS = 7 * 24 * 60;
// Legacy top-level per-model weekly keys, used only when `limits[]` lacks a scoped row for them.
const LEGACY_MODEL_WEEKLY_WINDOWS: ReadonlyArray<readonly [label: string, key: string]> = [
  ["Fable", "seven_day_fable"],
  ["Sonnet", "seven_day_sonnet"],
  ["Opus", "seven_day_opus"],
];

type ClaudeCredSource = { kind: "file"; path: string } | { kind: "keychain" };

interface ClaudeCreds {
  accessToken: string;
  refreshToken: string | undefined;
  expiresAtMs: number | undefined;
  subscriptionType: string | undefined;
  rateLimitTier: string | undefined;
  scopes: ReadonlyArray<string>;
  source: ClaudeCredSource;
}

function readScopes(oauth: Record<string, unknown> | null): ReadonlyArray<string> {
  if (Array.isArray(oauth?.scopes)) {
    return oauth.scopes.filter((scope): scope is string => typeof scope === "string");
  }
  const scopeText = asString(oauth?.scope);
  return scopeText ? scopeText.split(/\s+/u).filter((scope) => scope.length > 0) : [];
}

function readClaudeCreds(
  record: Record<string, unknown> | null,
  source: ClaudeCredSource,
): ClaudeCreds | null {
  const oauth = asRecord(record?.claudeAiOauth);
  const accessToken = asString(oauth?.accessToken);
  if (!accessToken) {
    return null;
  }
  return {
    accessToken,
    refreshToken: asString(oauth?.refreshToken),
    expiresAtMs: asFiniteNumber(oauth?.expiresAt),
    subscriptionType: asString(oauth?.subscriptionType),
    rateLimitTier: asString(oauth?.rateLimitTier),
    scopes: readScopes(oauth),
    source,
  };
}

async function resolveClaudeCredCandidates(ctx: ProviderUsageContext): Promise<ClaudeCreds[]> {
  const candidates: ClaudeCreds[] = [];
  const paths: string[] = [];
  const secureStorageDir = ctx.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  const strictCredentials = ctx.isolateCredentials || secureStorageDir !== undefined;
  if (strictCredentials) {
    const credentialDir =
      secureStorageDir !== undefined
        ? secureStorageDir || nodePath.join(ctx.homeDir, ".claude")
        : (ctx.env.CLAUDE_CONFIG_DIR ?? nodePath.join(ctx.homeDir, ".claude"));
    paths.push(nodePath.join(credentialDir.normalize("NFC"), ".credentials.json"));
  } else if (ctx.env.CLAUDE_CONFIG_DIR) {
    paths.push(nodePath.join(ctx.env.CLAUDE_CONFIG_DIR, ".credentials.json"));
  }
  if (!strictCredentials) {
    paths.push(nodePath.join(ctx.homeDir, ".claude", ".credentials.json"));
  }

  for (const path of paths) {
    const record = asRecord(await readJsonFile(path));
    const creds = readClaudeCreds(record, { kind: "file", path });
    if (creds) {
      candidates.push(creds);
    }
  }

  // Claude keys custom secure/config directories by the first eight SHA-256 hex
  // characters of their NFC spelling. HOME alone does not scope its Keychain item.
  const keychainDirectory =
    secureStorageDir !== undefined ? secureStorageDir : ctx.env.CLAUDE_CONFIG_DIR;
  if (strictCredentials && keychainDirectory === undefined) {
    return candidates;
  }
  const keychainService = keychainDirectory
    ? `${KEYCHAIN_SERVICE}-${createHash("sha256").update(keychainDirectory.normalize("NFC")).digest("hex").slice(0, 8)}`
    : KEYCHAIN_SERVICE;
  const keychainAccount = asString(ctx.env.USER) ?? asString(ctx.env.LOGNAME);
  const accountKeychain =
    keychainAccount === undefined
      ? null
      : await readKeychainPassword({
          service: keychainService,
          account: keychainAccount,
          platform: ctx.platform,
        });
  const keychain =
    accountKeychain ??
    (await readKeychainPassword({
      service: keychainService,
      platform: ctx.platform,
    }));
  if (keychain) {
    const creds = readClaudeCreds(asRecord(decodeKeychainJson(keychain)), { kind: "keychain" });
    if (creds) {
      candidates.push(creds);
    }
  }
  return candidates;
}

// Native global configuration stores immutable OAuth account and organization UUIDs.
// Alternate auth modes cannot adopt a stale native OAuth profile for recovery.
const CLAUDE_RECOVERY_AUTH_OVERRIDES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_UNIX_SOCKET",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CCR_OAUTH_TOKEN_FILE",
  "CLAUDE_CODE_REMOTE",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_GATEWAY",
  "CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_CODE_CUSTOM_OAUTH_URL",
  "USE_LOCAL_OAUTH",
  "USE_STAGING_OAUTH",
  "CLAUDE_LOCAL_OAUTH_API_BASE",
  "CLAUDE_BG_AUTH_SNAPSHOT_PATH",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  "CLAUDE_CODE_HOST_CREDS_FILE",
  "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
  "ANTHROPIC_PROFILE",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "CLAUDE_CODE_SETTINGS_FILE",
  "CLAUDE_CODE_MANAGED_SETTINGS_PATH",
  "CLAUDE_CODE_REMOTE_SETTINGS_PATH",
] as const;

async function recoveryFileExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
      throw error;
    },
  );
}

// A profile home can only select credentials through something inside it. Claude Code
// and other Anthropic tools create the directory ahead of use, so an empty one is common
// and must not turn every turn on this computer into a manual-only recovery.
async function recoveryProfileHomeInUse(path: string): Promise<boolean> {
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (info === null) return false;
  if (!info.isDirectory()) return true;
  return (await readdir(path)).length > 0;
}

function hasRecoveryAuthOverride(record: Record<string, unknown>): boolean {
  if (record.apiKeyHelper != null && record.apiKeyHelper !== "") return true;
  const environment = asRecord(record.env);
  return (
    environment != null &&
    [
      ...CLAUDE_RECOVERY_AUTH_OVERRIDES,
      "CLAUDE_CONFIG_DIR",
      "CLAUDE_SECURESTORAGE_CONFIG_DIR",
    ].some((name) => environment[name] != null && environment[name] !== "")
  );
}

// Match the existing CLI health snapshot locally. A chat launch needs no
// credential-store read, login refresh or usage request for this check.
export async function hasNativeClaudeChatProfile(
  ctx: ProviderUsageContext,
  accountEmail: string,
): Promise<boolean> {
  return (await claudeNativeIdentity(ctx, { accountEmail })) !== null;
}

async function claudeNativeIdentity(
  ctx: ProviderUsageContext,
  chat?: { readonly accountEmail: string },
): Promise<string | null> {
  if (CLAUDE_RECOVERY_AUTH_OVERRIDES.some((name) => ctx.env[name]?.trim())) return null;
  const conflictsWithChat = (env: Record<string, unknown> | null) =>
    chat !== undefined &&
    (env?.CLAUDE_CODE_ENTRYPOINT != null ||
      env?.CLAUDE_AGENT_SDK_CLIENT_APP != null ||
      env?.ANTHROPIC_CUSTOM_HEADERS != null ||
      env?.CLAUDE_CODE_CLIENT_CERT != null ||
      env?.CLAUDE_CODE_CLIENT_KEY != null);
  if (conflictsWithChat(ctx.env)) return null;
  if (ctx.env.CLAUDE_CODE_ENTRYPOINT === "claude-desktop-3p") return null;
  if (!ctx.workingDirectory || !nodePath.isAbsolute(ctx.workingDirectory)) return null;
  if (ctx.projectRoot !== undefined && !nodePath.isAbsolute(ctx.projectRoot)) return null;
  const selectedConfig = ctx.env.CLAUDE_CONFIG_DIR;
  const secureStorage = ctx.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  if (
    selectedConfig !== undefined &&
    (!selectedConfig.trim() || !nodePath.isAbsolute(selectedConfig))
  )
    return null;
  const configHome = (selectedConfig ?? nodePath.join(ctx.homeDir, ".claude")).normalize("NFC");
  if (
    secureStorage !== undefined &&
    (!nodePath.isAbsolute(secureStorage) || secureStorage.normalize("NFC") !== configHome)
  )
    return null;
  // Unified Anthropic profiles can select federation or non-native credentials.
  const profileHomes = new Set([
    nodePath.join(ctx.homeDir, ".config", "anthropic"),
    ...(ctx.env.XDG_CONFIG_HOME ? [nodePath.join(ctx.env.XDG_CONFIG_HOME, "anthropic")] : []),
  ]);
  for (const path of profileHomes) if (await recoveryProfileHomeInUse(path)) return null;
  const settingsPaths = new Set([
    nodePath.join(configHome, "settings.json"),
    nodePath.join(configHome, "settings.local.json"),
  ]);
  let linkedCheckout = false;
  let knownMainCheckout = false;
  const linkedRoots: string[] = [];
  const mainCheckouts: string[] = [];
  for (const start of new Set([
    ctx.workingDirectory,
    ...(ctx.projectRoot ? [ctx.projectRoot] : []),
  ])) {
    let directory = start;
    for (;;) {
      settingsPaths.add(nodePath.join(directory, ".claude", "settings.json"));
      settingsPaths.add(nodePath.join(directory, ".claude", "settings.local.json"));
      const gitPath = nodePath.join(directory, ".git");
      if (await recoveryFileExists(gitPath)) {
        const git = chat ? await lstat(gitPath) : await stat(gitPath);
        if (git.isDirectory()) {
          knownMainCheckout = true;
          mainCheckouts.push(directory);
        } else {
          linkedCheckout = true;
          if (chat) {
            // The pointer is only compared to the server's project below, never read from.
            if (!ctx.projectRoot || !git.isFile() || git.size > 4096) return null;
            const root = parseManagedWorktreeWorkspaceRoot({
              gitPointerFileContents: await readFile(gitPath, "utf8"),
              path: nodePath,
              worktreePath: directory,
            });
            if (root === null) return null;
            linkedRoots.push(root);
          }
        }
        break;
      }
      const parent = nodePath.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  // Gitdir file contents cannot grant reads outside authoritative task/project roots.
  if (linkedCheckout && !knownMainCheckout) return null;
  if (linkedRoots.length > 0) {
    // The pointer must name the checkout found from the server's project root.
    // Git records a resolved path, and a project may sit in a repository subfolder.
    const canonical = (path: string) => realpath(path).catch(() => null);
    const known = new Set(await Promise.all(mainCheckouts.map(canonical)));
    for (const root of linkedRoots) {
      const resolved = await canonical(root);
      if (resolved === null || !known.has(resolved)) return null;
    }
  }
  const managedSettings =
    ctx.platform === "darwin"
      ? "/Library/Application Support/ClaudeCode/managed-settings.json"
      : ctx.platform === "linux"
        ? "/etc/claude-code/managed-settings.json"
        : null;
  // Managed settings precedence on other platforms is not proven by this reader.
  if (managedSettings === null) return null;
  // Fragment policies have separate precedence; their presence is outside
  // this local identity proof rather than permission to ignore their settings.
  if (
    await recoveryFileExists(nodePath.join(nodePath.dirname(managedSettings), "managed-settings.d"))
  )
    return null;
  settingsPaths.add(managedSettings);
  for (const path of settingsPaths) {
    if (!(await recoveryFileExists(path))) continue;
    const settings = asRecord(await readJsonFile(path));
    if (
      settings === null ||
      hasRecoveryAuthOverride(settings) ||
      conflictsWithChat(asRecord(settings.env))
    )
      return null;
  }
  if (!chat && (await resolveClaudeCredCandidates(ctx)).length === 0) return null;
  // The native legacy profile wins over .claude.json; malformed legacy state
  // stays manual rather than falling through to a different account profile.
  const legacyPath = nodePath.join(configHome, ".config.json");
  const profilePath = (await recoveryFileExists(legacyPath))
    ? legacyPath
    : nodePath.join(selectedConfig ?? ctx.homeDir, ".claude.json");
  const profile = asRecord(await readJsonFile(profilePath));
  if (profile === null || hasRecoveryAuthOverride(profile)) return null;
  const oauthAccount = asRecord(profile.oauthAccount);
  if (
    chat &&
    (profile.primaryApiKey ||
      conflictsWithChat(asRecord(profile.env)) ||
      !chat.accountEmail.trim() ||
      asString(oauthAccount?.emailAddress)?.toLowerCase() !==
        chat.accountEmail.trim().toLowerCase())
  )
    return null;
  const accountUuid = asString(oauthAccount?.accountUuid);
  const organizationUuid = asString(oauthAccount?.organizationUuid);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
  if (!accountUuid || !organizationUuid || !uuid.test(accountUuid) || !uuid.test(organizationUuid))
    return null;
  return JSON.stringify([accountUuid.toLowerCase(), organizationUuid.toLowerCase()]);
}

function sameCredSource(a: ClaudeCredSource, b: ClaudeCredSource): boolean {
  if (a.kind === "file" && b.kind === "file") {
    return a.path === b.path;
  }
  return a.kind === "keychain" && b.kind === "keychain";
}

function hasProfileScope(creds: ClaudeCreds): boolean {
  return creds.scopes.length === 0 || creds.scopes.includes("user:profile");
}

function isStaleClaudeCreds(creds: ClaudeCreds, nowMs: number): boolean {
  return creds.expiresAtMs !== undefined && creds.expiresAtMs <= nowMs + REFRESH_BUFFER_MS;
}

function claudePlanName(creds: ClaudeCreds): string | undefined {
  if (!creds.subscriptionType) {
    return undefined;
  }
  let name = titleCase(creds.subscriptionType);
  const tier = creds.rateLimitTier?.match(/(\d+x)/iu)?.[1];
  if (tier) {
    name += ` (${tier.toLowerCase()})`;
  }
  return name;
}

// Builds a non-secret cooldown key tied to the credential currently resolved from disk/keychain.
function claudeCredentialCacheKey(ctx: ProviderUsageContext, creds: ClaudeCreds): string {
  const stableSecret = creds.refreshToken ?? creds.accessToken;
  return `${ctx.homeDir}:${credentialFingerprint(stableSecret)}`;
}

function claudeCredentialsCacheKey(
  ctx: ProviderUsageContext,
  credentials: ReadonlyArray<ClaudeCreds>,
): string {
  if (credentials.length === 0) {
    return `${ctx.homeDir}:none`;
  }
  return credentials.map((creds) => claudeCredentialCacheKey(ctx, creds)).join("|");
}

// --- CLI-delegated token refresh ------------------------------------------------------------------
// `claude auth status` validates the stored OAuth token and, when it is at/near expiry, redeems the
// refresh token and persists the rotated pair back to its own store (file or keychain, with the
// CLI's own keychain ACL). Serialized through the shared lock so it can never race the credential
// keepalive, a provider-health probe, or a session start redeeming the same single-use token.

interface ClaudeAuthNudgeDeps {
  acquireLock: () => Promise<() => void>;
  runAuthStatus: (input: {
    binaryPath: string;
    homeDir: string;
    env: NodeJS.ProcessEnv;
  }) => Promise<void>;
}

const defaultAuthNudgeDeps: ClaudeAuthNudgeDeps = {
  acquireLock: acquireClaudeAuthStatusLock,
  async runAuthStatus(input) {
    // `execProcessFile` (rather than node's `execFile`) resolves the CLI through
    // the shared platform boundary and keeps its console window hidden, so this
    // background probe cannot flash a terminal on Windows.
    await execFileAsync(input.binaryPath, ["auth", "status"], {
      encoding: "utf8",
      timeout: AUTH_NUDGE_TIMEOUT_MS,
      env: buildClaudeProcessEnv({
        env: input.env,
        ...(input.homeDir ? { homeDir: input.homeDir } : {}),
      }),
    });
  },
};

let authNudgeDeps: ClaudeAuthNudgeDeps = defaultAuthNudgeDeps;
const authNudgeNotBeforeMs = new Map<string, number>();

function authNudgeKey(ctx: ProviderUsageContext): string {
  return `${ctx.homeDir}:${ctx.env.CLAUDE_CONFIG_DIR ?? ""}`;
}

/** Let the Claude CLI refresh its own credential. Resolves true when the nudge ran (successfully
 * or not, the stored credential may have changed and should be re-read). */
async function nudgeClaudeCliAuthRefresh(ctx: ProviderUsageContext): Promise<boolean> {
  const key = authNudgeKey(ctx);
  const notBefore = authNudgeNotBeforeMs.get(key) ?? 0;
  if (ctx.nowMs < notBefore) {
    return false;
  }
  authNudgeNotBeforeMs.set(key, ctx.nowMs + AUTH_NUDGE_COOLDOWN_MS);
  const release = await authNudgeDeps.acquireLock();
  try {
    await authNudgeDeps.runAuthStatus({
      binaryPath: ctx.claudeBinaryPath?.trim() || "claude",
      homeDir: ctx.homeDir,
      env: ctx.env,
    });
    return true;
  } catch (cause) {
    // A missing binary or a genuinely logged-out user: keep going with the stored credential
    // (an expired token surfaces as needs-auth downstream). Logged so a silent auth decay is
    // diagnosable without a debug build.
    log.warn("claude auth status nudge failed; using stored credentials as-is", {
      message: cause instanceof Error ? cause.message : String(cause),
    });
    return true;
  } finally {
    release();
  }
}

/** Test-only: replace the CLI nudge (lock + exec) and clear its cooldown memory. */
export function __setClaudeAuthNudgeDepsForTests(deps: Partial<ClaudeAuthNudgeDeps> | null): void {
  authNudgeDeps = { ...defaultAuthNudgeDeps, ...(deps ?? {}) };
  authNudgeNotBeforeMs.clear();
}

export function parseClaudeUsage(input: { json: unknown; nowMs: number; planName?: string }) {
  const root = asRecord(input.json);
  const limits: ServerProviderUsageLimit[] = [];
  const usageLines: ServerProviderUsageLine[] = [];

  const pushLimit = (
    label: string,
    percent: number | undefined,
    resetsAtValue: unknown,
    windowDurationMins: number,
  ): void => {
    const usedPercent = clampPercent(percent);
    const resetsAt = isoFromString(resetsAtValue);
    if (usedPercent === undefined && !resetsAt) {
      return;
    }
    limits.push({
      window: label,
      ...(usedPercent !== undefined ? { usedPercent } : {}),
      ...(resetsAt ? { resetsAt } : {}),
      windowDurationMins,
    });
  };

  const pushWindow = (label: string, windowValue: unknown, windowDurationMins: number): void => {
    const window = asRecord(windowValue);
    if (!window) {
      return;
    }
    pushLimit(label, asFiniteNumber(window.utilization), window.resets_at, windowDurationMins);
  };

  pushWindow("5h", root?.five_hour, SESSION_WINDOW_MINS);
  pushWindow("Weekly", root?.seven_day, WEEKLY_WINDOW_MINS);

  // Per-model weekly windows. Anthropic moved these off the legacy top-level `seven_day_<model>`
  // keys (which now come back null) into `limits[]` as `weekly_scoped` rows named by
  // `scope.model.display_name` (e.g. "Fable"). Read the array first, then fall back to the legacy
  // keys for any model the array did not cover so older responses keep working.
  const scopedLabels = new Set<string>();
  for (const entry of Array.isArray(root?.limits) ? root.limits : []) {
    const scoped = asRecord(entry);
    if (scoped?.kind !== "weekly_scoped") {
      continue;
    }
    const label = asString(asRecord(asRecord(scoped.scope)?.model)?.display_name)?.trim();
    if (!label || scopedLabels.has(label)) {
      continue;
    }
    scopedLabels.add(label);
    pushLimit(label, asFiniteNumber(scoped.percent), scoped.resets_at, WEEKLY_WINDOW_MINS);
  }
  for (const [label, key] of LEGACY_MODEL_WEEKLY_WINDOWS) {
    if (!scopedLabels.has(label)) {
      pushWindow(label, root?.[key], WEEKLY_WINDOW_MINS);
    }
  }

  const extra = asRecord(root?.extra_usage);
  if (extra && extra.is_enabled !== false) {
    const usedCredits = asFiniteNumber(extra.used_credits);
    const monthlyLimit = asFiniteNumber(extra.monthly_limit);
    if (usedCredits !== undefined) {
      const usedUsd = formatUsd(usedCredits / 100);
      const value =
        monthlyLimit && monthlyLimit > 0
          ? `${usedUsd} of ${formatUsd(monthlyLimit / 100)}`
          : `${usedUsd} spent`;
      usageLines.push({ label: "Extra usage", value });
    }
  }

  return buildSnapshot({
    provider: "claudeAgent",
    nowMs: input.nowMs,
    status: "ok",
    source: SOURCE,
    limits,
    usageLines,
    ...(input.planName ? { planName: input.planName } : {}),
  });
}

// --- Rate-limit resilience ------------------------------------------------------------------------
// Anthropic throttles the usage endpoint for heavy Claude Code users; a bare 429 (or a transient
// blip) must not blank the usage panel. The shared helper remembers the last clean fetch per account
// and keeps serving it — with a staleness note — while backing off. Keyed by a credential fingerprint
// so a removed or switched Claude login can't be served another account's cached numbers.
const claudeRateLimit = createRateLimitResilience({
  provider: "claudeAgent",
  source: SOURCE,
  detail: (retryMins) =>
    `Anthropic is rate-limiting usage checks — showing your last values, retrying in ~${retryMins}m. Manual refreshes only extend the limit.`,
});

// Cloudflare edge blocks usually clear within seconds, so back off briefly instead of the 429 default.
const CLAUDE_EDGE_BLOCK_COOLDOWN_MS = 60 * 1000;
const claudeEdgeBlockDetail = (retryMins: number) =>
  `Anthropic's network edge temporarily blocked the usage check (HTTP 403) — showing your last values, retrying in ~${retryMins}m. Your Claude login is fine.`;

/** Test-only: clear the cross-call last-good/cooldown memory so cases start from a cold state. */
export function __resetClaudeUsageRateLimitState(): void {
  claudeRateLimit.reset();
}

export const claudeUsageFetcher: ProviderUsageFetcher = {
  provider: "claudeAgent",
  async cacheKey(ctx) {
    if (ctx.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) {
      return `environment:${credentialFingerprint(ctx.env.CLAUDE_CODE_OAUTH_TOKEN)}`;
    }
    return claudeCredentialsCacheKey(ctx, await resolveClaudeCredCandidates(ctx));
  },
  recoveryIdentity: (ctx) => claudeNativeIdentity(ctx),
  async fetch(ctx) {
    if (ctx.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) {
      return unsupportedSnapshot(
        "claudeAgent",
        ctx.nowMs,
        SOURCE,
        "Live usage is unavailable for environment-token authentication. Tokens from `claude setup-token` support chats but do not include the user:profile scope needed for usage.",
      );
    }
    const candidates = await resolveClaudeCredCandidates(ctx);
    if (candidates.length === 0) {
      return {
        ...needsAuthSnapshot("claudeAgent", ctx.nowMs, SOURCE),
        detail:
          "No Claude usage credentials were found. A token supplied by a wrapper may support chats without access to usage. Sign in with `claude auth login` for this account to enable usage.",
      };
    }

    // At most one CLI nudge per fetch, shared by the proactive (near-expiry) and reactive (401)
    // paths; the re-read candidate set is memoized so every source retries against it.
    let nudgedCandidates: ReadonlyArray<ClaudeCreds> | null | undefined;
    const nudgeOnce = async (): Promise<ReadonlyArray<ClaudeCreds> | null> => {
      if (nudgedCandidates !== undefined) {
        return nudgedCandidates;
      }
      nudgedCandidates = (await nudgeClaudeCliAuthRefresh(ctx))
        ? await resolveClaudeCredCandidates(ctx)
        : null;
      return nudgedCandidates;
    };

    let inferenceOnlySnapshot: ReturnType<typeof buildSnapshot> | null = null;
    let lastErrorSnapshot: ServerProviderUsageSnapshot | null = null;

    for (const original of candidates) {
      if (!hasProfileScope(original)) {
        const planName = claudePlanName(original);
        inferenceOnlySnapshot = buildSnapshot({
          provider: "claudeAgent",
          nowMs: ctx.nowMs,
          status: "unsupported",
          source: SOURCE,
          detail:
            "This Claude login cannot report usage: its token lacks the user:profile scope. Tokens from `claude setup-token` can still be used for chats.",
          ...(planName ? { planName } : {}),
        });
        continue;
      }

      let activeCreds = original;
      if (isStaleClaudeCreds(activeCreds, ctx.nowMs)) {
        const refreshed = await nudgeOnce();
        const updated = refreshed?.find((creds) => sameCredSource(creds.source, original.source));
        if (updated) {
          activeCreds = updated;
        }
        if (activeCreds.expiresAtMs !== undefined && activeCreds.expiresAtMs <= ctx.nowMs) {
          // Still expired after the CLI had its chance to refresh: the token can only 401.
          continue;
        }
      }

      // Inside an active rate-limit cooldown, skip only for the credential that originally hit it.
      const rateLimitKey = claudeCredentialCacheKey(ctx, activeCreds);
      const cooldownSnapshot = claudeRateLimit.serveDuringCooldown(rateLimitKey, ctx.nowMs);
      if (cooldownSnapshot) {
        return cooldownSnapshot;
      }

      try {
        let result = await fetchClaudeUsage(activeCreds.accessToken);
        if (!isEdgeBlockedResponse(result) && isAuthFailureStatus(result.status)) {
          // The stored expiry can lag reality (revocation, clock skew). Let the CLI refresh its
          // credential, re-read, and retry once with a genuinely different token.
          const refreshed = await nudgeOnce();
          const updated = refreshed?.find((creds) => sameCredSource(creds.source, original.source));
          if (updated && updated.accessToken !== activeCreds.accessToken) {
            activeCreds = updated;
            result = await fetchClaudeUsage(activeCreds.accessToken);
          }
        }
        if (isEdgeBlockedResponse(result)) {
          // Not a token problem: no nudge, no next source; keep the last values and back off.
          log.warn("claude usage request blocked by Cloudflare edge", { status: result.status });
          return claudeRateLimit.enterCooldown(
            claudeCredentialCacheKey(ctx, activeCreds),
            ctx.nowMs,
            parseRetryAfterMs(result.headers, ctx.nowMs) ?? CLAUDE_EDGE_BLOCK_COOLDOWN_MS,
            claudeEdgeBlockDetail,
          );
        }
        if (isAuthFailureStatus(result.status)) {
          log.warn("claude usage request unauthorized after CLI refresh; trying next source", {
            status: result.status,
            source: activeCreds.source.kind,
          });
          continue;
        }
        if (isRateLimitStatus(result.status)) {
          // Account/IP-level throttle: back off (respecting Retry-After) and keep the last values
          // instead of blanking. Trying the next credential would only earn more 429s.
          return claudeRateLimit.enterCooldown(
            claudeCredentialCacheKey(ctx, activeCreds),
            ctx.nowMs,
            parseRetryAfterMs(result.headers, ctx.nowMs),
          );
        }
        if (!result.ok) {
          log.warn("claude usage request failed", { status: result.status });
          lastErrorSnapshot = errorSnapshot(
            "claudeAgent",
            ctx.nowMs,
            SOURCE,
            `Claude usage request failed (${result.status}).`,
          );
          continue;
        }
        const planName = claudePlanName(activeCreds);
        const snapshot = parseClaudeUsage({
          json: result.json,
          nowMs: ctx.nowMs,
          ...(planName ? { planName } : {}),
        });
        claudeRateLimit.rememberLastGood(
          claudeCredentialCacheKey(ctx, activeCreds),
          snapshot,
          ctx.nowMs,
        );
        return snapshot;
      } catch (cause) {
        log.warn("claude usage endpoint unreachable", {
          message: cause instanceof Error ? cause.message : String(cause),
        });
        lastErrorSnapshot = errorSnapshot(
          "claudeAgent",
          ctx.nowMs,
          SOURCE,
          "Could not reach the Claude usage endpoint.",
        );
        continue;
      }
    }

    return (
      inferenceOnlySnapshot ??
      lastErrorSnapshot ??
      needsAuthSnapshot("claudeAgent", ctx.nowMs, SOURCE)
    );
  },
};

function fetchClaudeUsage(accessToken: string) {
  return fetchJson({
    service: "provider-usage-claude",
    url: USAGE_URL,
    allowedOrigins: [new URL(USAGE_URL).origin],
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": "claude-code/2.1.69",
    },
  });
}
