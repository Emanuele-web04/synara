import { promisify } from "node:util";

import type { SDKAssistantMessageError } from "@anthropic-ai/claude-agent-sdk";
import { execProcessFile } from "@synara/shared/processRuntime";

import { acquireClaudeAuthStatusLock } from "./claudeAuthStatusLock.ts";
import { buildClaudeProcessEnv, CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS } from "./claudeProcessEnv.ts";

const execFileAsync = promisify(execProcessFile);

const CLAUDE_AUTH_STATUS_TIMEOUT_MS = 20_000;

export const CLAUDE_AUTH_REFRESH_TIMEOUT_MS = 30_000;

// Sent as a synthetic prompt: Claude Code drops its API-error message from the
// model's history, so the conversation resumes after the last real exchange.
export const CLAUDE_AUTH_REFRESH_CONTINUATION_PROMPT =
  "Your previous request failed because the Claude login token had expired before a response arrived. The login has been refreshed. Continue the task from where you left off.";

export function isClaudeExpiredLoginError(
  error: SDKAssistantMessageError | string,
  httpStatus: number | undefined,
): boolean {
  return error === "authentication_failed" && httpStatus === 401;
}

export const CLAUDE_LOGIN_EXPIRED_ERROR_CODE = "login_expired";

export const CLAUDE_LOGIN_EXPIRED_MESSAGE =
  "Claude login expired. Run `claude auth login`, then retry.";

// The CLI reports a rejected refresh token (HTTP 400) as a refresh still in progress, then exits before the first request.
export function isClaudeStartupLoginExpiredText(text: string): boolean {
  return /sign-in token was still being refreshed|your claude session has expired/i.test(text);
}

/** A direct credential (API key or CLAUDE_CODE_OAUTH_TOKEN) takes precedence over the stored login and cannot be refreshed. */
export function claudeLoginIsRefreshable(env: NodeJS.ProcessEnv): boolean {
  return CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS.every((key) => !env[key]?.trim());
}

function acquireClaudeAuthStatusLockWithSignal(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void acquireClaudeAuthStatusLock().then(
      (release) => {
        if (settled) {
          release();
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(release);
      },
      (cause) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(cause);
      },
    );
  });
}

// The only place Synara runs `claude auth status`: after a turn's 401, so the CLI renews its own login.
// Held under the shared lock: the refresh token it may redeem is single-use and two runs must not race.
export async function nudgeClaudeTokenRefresh(
  binaryPath: string,
  homeDir: string | undefined,
  signal: AbortSignal,
  processEnv: NodeJS.ProcessEnv | undefined,
): Promise<void> {
  const release = await acquireClaudeAuthStatusLockWithSignal(signal);
  try {
    await execFileAsync(binaryPath, ["auth", "status"], {
      encoding: "utf8",
      timeout: CLAUDE_AUTH_STATUS_TIMEOUT_MS,
      signal,
      env: processEnv ?? buildClaudeProcessEnv(homeDir ? { homeDir } : undefined),
      requireExecutable: true,
    });
  } finally {
    release();
  }
}
