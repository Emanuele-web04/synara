// Never renew a Claude login here, by token call or by starting a CLI command: an interrupted renewal invalidates the saved login.
// When the stored token cannot be used, usage is asked of a short Claude session, which owns its token.

import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import nodePath from "node:path";

import type {
  ServerProviderUsageLimit,
  ServerProviderUsageLine,
  ServerProviderUsageSnapshot,
} from "@synara/contracts";

import { createLogger } from "../../logger";
import { isClaudeStartupLoginExpiredText } from "../../provider/claudeAuthRefreshRetry.ts";
import { buildClaudeProcessEnv } from "../../provider/claudeProcessEnv";
import { withClaudeProbeSession } from "../../provider/claudeProbeSession.ts";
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

const log = createLogger("provider-usage:claude");

const SOURCE = "claude-oauth-usage";
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const KEYCHAIN_SERVICE = "Claude Code-credentials";
const SESSION_WINDOW_MINS = 5 * 60;
const WEEKLY_WINDOW_MINS = 7 * 24 * 60;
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

  // Claude keys custom config dirs by the first eight SHA-256 hex chars of their NFC spelling; HOME alone does not scope Keychain.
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

// Native global config stores immutable OAuth account and org UUIDs, so alternate auth modes cannot adopt a stale native profile.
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

// Claude Code and other tools pre-create the profile home, so an empty one is common and must not force manual-only recovery.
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
  if (managedSettings === null) return null;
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

function hasProfileScope(creds: ClaudeCreds): boolean {
  return creds.scopes.length === 0 || creds.scopes.includes("user:profile");
}

function isExpiredClaudeCreds(creds: ClaudeCreds, nowMs: number): boolean {
  return creds.expiresAtMs !== undefined && creds.expiresAtMs <= nowMs;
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

const claudeRateLimit = createRateLimitResilience({
  provider: "claudeAgent",
  source: SOURCE,
  detail: (retryMins) =>
    `Anthropic is rate-limiting usage checks — showing your last values, retrying in ~${retryMins}m. Manual refreshes only extend the limit.`,
});

const CLAUDE_EDGE_BLOCK_COOLDOWN_MS = 60 * 1000;
const claudeEdgeBlockDetail = (retryMins: number) =>
  `Anthropic's network edge temporarily blocked the usage check (HTTP 403) — showing your last values, retrying in ~${retryMins}m. Your Claude login is fine.`;

export function __resetClaudeUsageRateLimitState(): void {
  claudeRateLimit.reset();
  expiredLoginByAccount.clear();
}

// Account to the credentials whose renewal failed: asking again only repeats the failure until they change.
const expiredLoginByAccount = new Map<string, string>();

const usageAccountKey = (ctx: ProviderUsageContext) =>
  `${ctx.instanceId ?? "claudeAgent"}:${ctx.homeDir}`;

const storedLoginKey = (credentials: ReadonlyArray<ClaudeCreds>) =>
  credentials
    .map((creds) => credentialFingerprint(`${creds.accessToken}:${creds.refreshToken ?? ""}`))
    .join("|");

const SESSION_USAGE_TIMEOUT_MS = 20_000;

interface ClaudeSessionUsage {
  readonly rateLimits: unknown;
  readonly subscriptionType?: string | undefined;
}

type ClaudeSessionUsageReader = (ctx: ProviderUsageContext) => Promise<ClaudeSessionUsage | null>;

const readClaudeSessionUsageFromCli: ClaudeSessionUsageReader = async (ctx) => {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), SESSION_USAGE_TIMEOUT_MS);
  try {
    return await withClaudeProbeSession(
      {
        binaryPath: ctx.claudeBinaryPath,
        env: buildClaudeProcessEnv({
          env: ctx.env,
          ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
        }),
        signal: timeout.signal,
      },
      async (query) => {
        await query.initializationResult();
        // Only the rate limits are read; skip the local transcript scan.
        const usage = await query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
          skipBehaviors: true,
        });
        return usage.rate_limits_available && usage.rate_limits
          ? {
              rateLimits: usage.rate_limits,
              subscriptionType: usage.subscription_type ?? undefined,
            }
          : null;
      },
    );
  } finally {
    clearTimeout(timer);
  }
};

let readClaudeSessionUsage: ClaudeSessionUsageReader = readClaudeSessionUsageFromCli;

export function __setClaudeSessionUsageReaderForTests(
  reader: ClaudeSessionUsageReader | null,
): void {
  readClaudeSessionUsage = reader ?? readClaudeSessionUsageFromCli;
}

async function fetchClaudeSessionUsageSnapshot(
  ctx: ProviderUsageContext,
  credentials: ReadonlyArray<ClaudeCreds>,
): Promise<ServerProviderUsageSnapshot | null> {
  const account = ctx.instanceId ?? "claudeAgent";
  const accountKey = usageAccountKey(ctx);
  const loginKey = storedLoginKey(credentials);
  if (credentials.length > 0 && expiredLoginByAccount.get(accountKey) === loginKey) return null;
  expiredLoginByAccount.delete(accountKey);
  const startedAtMs = Date.now();
  try {
    const usage = await readClaudeSessionUsage(ctx);
    log.info("claude session usage", {
      account,
      outcome: usage ? "available" : "unavailable",
      durationMs: Date.now() - startedAtMs,
    });
    if (!usage) return null;
    return parseClaudeUsage({
      json: usage.rateLimits,
      nowMs: ctx.nowMs,
      ...(usage.subscriptionType ? { planName: titleCase(usage.subscriptionType) } : {}),
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (isClaudeStartupLoginExpiredText(message)) expiredLoginByAccount.set(accountKey, loginKey);
    log.warn("claude session usage", {
      account,
      outcome: "failed",
      durationMs: Date.now() - startedAtMs,
      message,
    });
    return null;
  }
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
      const sessionSnapshot = await fetchClaudeSessionUsageSnapshot(ctx, candidates);
      if (sessionSnapshot) return sessionSnapshot;
      return {
        ...needsAuthSnapshot("claudeAgent", ctx.nowMs, SOURCE),
        detail:
          "No Claude usage credentials were found. A token supplied by a wrapper may support chats without access to usage. Sign in with `claude auth login` for this account to enable usage.",
      };
    }

    let inferenceOnlySnapshot: ReturnType<typeof buildSnapshot> | null = null;
    let lastErrorSnapshot: ServerProviderUsageSnapshot | null = null;
    // Set when a stored token was expired or rejected: only a session can still report usage.
    let storedTokenUnusable = false;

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

      const activeCreds = original;
      if (isExpiredClaudeCreds(activeCreds, ctx.nowMs)) {
        storedTokenUnusable = true;
        continue;
      }

      const rateLimitKey = claudeCredentialCacheKey(ctx, activeCreds);
      const cooldownSnapshot = claudeRateLimit.serveDuringCooldown(rateLimitKey, ctx.nowMs);
      if (cooldownSnapshot) {
        return cooldownSnapshot;
      }

      try {
        const result = await fetchClaudeUsage(activeCreds.accessToken);
        if (isEdgeBlockedResponse(result)) {
          log.warn("claude usage request blocked by Cloudflare edge", { status: result.status });
          return claudeRateLimit.enterCooldown(
            claudeCredentialCacheKey(ctx, activeCreds),
            ctx.nowMs,
            parseRetryAfterMs(result.headers, ctx.nowMs) ?? CLAUDE_EDGE_BLOCK_COOLDOWN_MS,
            claudeEdgeBlockDetail,
          );
        }
        if (isAuthFailureStatus(result.status)) {
          log.warn("claude usage request unauthorized; trying next source", {
            status: result.status,
            source: activeCreds.source.kind,
          });
          storedTokenUnusable = true;
          continue;
        }
        if (isRateLimitStatus(result.status)) {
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

    if (storedTokenUnusable) {
      const sessionSnapshot = await fetchClaudeSessionUsageSnapshot(ctx, candidates);
      if (sessionSnapshot) return sessionSnapshot;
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
