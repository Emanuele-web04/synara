// FILE: providerUsage/providers/codex.ts
// Purpose: Live Codex (ChatGPT/OpenAI) usage fetcher. Reads usage through the installed Codex
// CLI's app-server (`account/read` + `account/rateLimits/read`), mapping rate-limit windows,
// credit balance and banked reset credits into the shared snapshot shape.
//
// The Codex CLI owns its credentials: it loads, refreshes and persists them itself. This
// fetcher only reads auth.json (or the macOS keychain) to detect whether a login exists and to
// key the cache by account; it never sends tokens anywhere or writes the credential store.

import nodePath from "node:path";

import type { ServerProviderUsageLimit, ServerProviderUsageLine } from "@synara/contracts";

import { createLogger } from "../../logger";
import { codexResetCreditsForAccount, readCodexAccountUsage } from "../codexResetCredits";
import {
  credentialFingerprint,
  decodeKeychainJson,
  readJsonFile,
  readKeychainPassword,
} from "../credentials";
import {
  asFiniteNumber,
  asRecord,
  asString,
  buildSnapshot,
  clampPercent,
  errorSnapshot,
  formatUsd,
  isoFromUnixSeconds,
  needsAuthSnapshot,
  titleCase,
  unsupportedSnapshot,
} from "../parse";
import type { ProviderUsageContext, ProviderUsageFetcher } from "../types";

const log = createLogger("provider-usage:codex");

const SOURCE = "codex-app-server";
const KEYCHAIN_SERVICE = "Codex Auth";

// The balance is a count of Codex credits, not dollars. OpenAI sells them in packs of 1,000 for
// $40, so the dollar figure is only an estimate at that list price.
const CREDIT_LIST_PRICE_USD = 0.04;

const WINDOW_LABELS_BY_MINS: ReadonlyMap<number, string> = new Map([
  [300, "5h"],
  [10_080, "Weekly"],
  [43_200, "Monthly"],
]);

interface CodexOAuthState {
  kind: "oauth";
  accessToken: string;
  refreshToken: string | undefined;
  accountId: string | undefined;
}

type CodexAuth = CodexOAuthState | { kind: "api-key" };

function authFilePaths(ctx: ProviderUsageContext): string[] {
  const paths: string[] = [];
  const push = (value: string) => {
    if (!paths.includes(value)) paths.push(value);
  };
  if (ctx.env.CODEX_HOME) {
    push(nodePath.join(ctx.env.CODEX_HOME, "auth.json"));
  }
  if (ctx.isolateCredentials) {
    return paths;
  }
  const configHome = ctx.env.XDG_CONFIG_HOME?.trim();
  if (configHome) {
    push(nodePath.join(configHome, "codex", "auth.json"));
  }
  push(nodePath.join(ctx.homeDir, ".config", "codex", "auth.json"));
  push(nodePath.join(ctx.homeDir, ".codex", "auth.json"));
  return paths;
}

function readCodexAuthRecord(
  record: Record<string, unknown> | null,
): CodexAuth | "api-key-only" | null {
  if (!record) {
    return null;
  }
  const tokens = asRecord(record.tokens);
  const accessToken = asString(tokens?.access_token);
  if (accessToken) {
    return {
      kind: "oauth",
      accessToken,
      refreshToken: asString(tokens?.refresh_token),
      accountId: asString(tokens?.account_id),
    };
  }
  return asString(record.OPENAI_API_KEY) ? "api-key-only" : null;
}

async function resolveCodexAuth(ctx: ProviderUsageContext): Promise<CodexAuth | null> {
  let sawApiKeyOnly = false;

  for (const path of authFilePaths(ctx)) {
    const parsed = readCodexAuthRecord(asRecord(await readJsonFile(path)));
    if (parsed && parsed !== "api-key-only") {
      return parsed;
    }
    if (parsed === "api-key-only") {
      sawApiKeyOnly = true;
    }
  }

  const keychain = ctx.isolateCredentials
    ? null
    : await readKeychainPassword({
        service: KEYCHAIN_SERVICE,
        platform: ctx.platform,
      });
  if (keychain) {
    const parsed = readCodexAuthRecord(asRecord(decodeKeychainJson(keychain)));
    if (parsed && parsed !== "api-key-only") {
      return parsed;
    }
    if (parsed === "api-key-only") {
      sawApiKeyOnly = true;
    }
  }

  return sawApiKeyOnly ? { kind: "api-key" } : null;
}

function codexAuthCacheKey(ctx: ProviderUsageContext, auth: CodexAuth | null): string {
  if (!auth) {
    return `${ctx.homeDir}:none`;
  }
  if (auth.kind === "api-key") {
    return `${ctx.homeDir}:api-key`;
  }
  const stableIdentity = auth.accountId ?? auth.refreshToken ?? auth.accessToken;
  return `${ctx.homeDir}:${credentialFingerprint(stableIdentity)}`;
}

export function parseCodexUsage(input: { json: unknown; nowMs: number }) {
  const root = asRecord(input.json);
  // Prefer the ordinary Codex bucket; other model quotas are not the account's main limits.
  const rateLimit =
    asRecord(asRecord(root?.rateLimitsByLimitId)?.codex) ?? asRecord(root?.rateLimits);
  const limits: ServerProviderUsageLimit[] = [];
  const usageLines: ServerProviderUsageLine[] = [];

  const pushWindow = (
    fallbackLabel: string,
    windowValue: unknown,
    fallbackDurationMins: number,
  ): void => {
    const window = asRecord(windowValue);
    if (!window) {
      return;
    }
    const usedPercent = clampPercent(asFiniteNumber(window.usedPercent));
    const resetsAt = isoFromUnixSeconds(window.resetsAt);
    const windowDurationMins = asFiniteNumber(window.windowDurationMins) ?? fallbackDurationMins;
    if (usedPercent === undefined && !resetsAt) {
      return;
    }
    // Plans differ: some report only a weekly window in the primary slot. Label by the
    // reported duration so a weekly window never shows as the 5h one.
    limits.push({
      window: WINDOW_LABELS_BY_MINS.get(windowDurationMins) ?? fallbackLabel,
      ...(usedPercent !== undefined ? { usedPercent } : {}),
      ...(resetsAt ? { resetsAt } : {}),
      windowDurationMins,
    });
  };

  pushWindow("5h", rateLimit?.primary, 300);
  pushWindow("Weekly", rateLimit?.secondary, 10_080);

  const credits = asRecord(rateLimit?.credits);
  const balance = asFiniteNumber(credits?.balance);
  if (credits?.unlimited === true) {
    usageLines.push({ label: "Credits", value: "Unlimited", kind: "unlimited" });
  } else if (balance !== undefined && (credits?.hasCredits !== false || balance > 0)) {
    const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(balance);
    const estimate = formatUsd(balance * CREDIT_LIST_PRICE_USD);
    usageLines.push({ label: "Credits", value: `${count} remaining (≈ ${estimate})` });
  }

  const planType = asString(rateLimit?.planType);
  return buildSnapshot({
    provider: "codex",
    nowMs: input.nowMs,
    status: "ok",
    source: SOURCE,
    limits,
    usageLines,
    ...(planType && planType !== "unknown" ? { planName: titleCase(planType) } : {}),
  });
}

export const codexUsageFetcher: ProviderUsageFetcher = {
  provider: "codex",
  async cacheKey(ctx) {
    return codexAuthCacheKey(ctx, await resolveCodexAuth(ctx));
  },
  async recoveryIdentity(ctx) {
    // API-key overrides do not identify the native ChatGPT account that refused a turn.
    if (ctx.env.OPENAI_API_KEY?.trim() || ctx.env.CODEX_API_KEY?.trim()) return null;
    const auth = await resolveCodexAuth(ctx);
    const accountId = auth?.kind === "oauth" ? auth.accountId?.trim() : undefined;
    return accountId ? `codex-account:${accountId}` : null;
  },
  async fetch(ctx) {
    const auth = await resolveCodexAuth(ctx);
    if (!auth) {
      return needsAuthSnapshot("codex", ctx.nowMs, SOURCE);
    }
    if (auth.kind === "api-key") {
      return apiKeySnapshot(ctx.nowMs);
    }

    let usage: Awaited<ReturnType<typeof readCodexAccountUsage>>;
    try {
      usage = await readCodexAccountUsage({
        binaryPath: ctx.codexBinaryPath,
        env: ctx.env,
        cwd: ctx.homeDir,
      });
    } catch (cause) {
      log.warn("codex app-server usage read unavailable", {
        message: cause instanceof Error ? cause.message : String(cause),
      });
      return errorSnapshot("codex", ctx.nowMs, SOURCE, "Could not read usage from the Codex CLI.");
    }

    const account = asRecord(asRecord(usage.account)?.account);
    if (!account) {
      return needsAuthSnapshot("codex", ctx.nowMs, SOURCE);
    }
    if (account.type !== "chatgpt") {
      return apiKeySnapshot(ctx.nowMs);
    }

    const reportedAccountId = asString(asRecord(usage.rateLimits)?.accountId);
    if (auth.accountId && reportedAccountId && reportedAccountId !== auth.accountId) {
      // The login changed between reading auth.json and the CLI's read: never cache another
      // account's usage under this account's key.
      log.warn("codex usage reported a different account than the stored login");
      return errorSnapshot(
        "codex",
        ctx.nowMs,
        SOURCE,
        "The Codex account changed during the usage check; retrying shortly.",
      );
    }

    const snapshot = parseCodexUsage({ json: usage.rateLimits, nowMs: ctx.nowMs });
    const resetCredits = codexResetCreditsForAccount(usage.rateLimits, auth.accountId);
    return resetCredits ? { ...snapshot, resetCredits } : snapshot;
  },
};

function apiKeySnapshot(nowMs: number) {
  return unsupportedSnapshot(
    "codex",
    nowMs,
    SOURCE,
    "Codex API-key auth has no usage endpoint. Sign in with ChatGPT to see usage.",
  );
}
