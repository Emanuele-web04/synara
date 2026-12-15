// FILE: claudeAuthRefreshRetry.ts
// Purpose: Decide when a Claude turn that failed on an expired login is retried once in place.
// Layer: Provider utility used by the Claude adapter.
//
// The Claude OAuth access token lasts a few hours and its refresh token is single-use. When
// several Claude processes share one account, one of them can lose the refresh and send the
// next request with the expired token: the API answers HTTP 401 and Claude Code reports
// `authentication_failed`. Claude Code re-reads the stored token after a 401, so once
// `claude auth status` has refreshed it, re-prompting the same CLI continues the turn.
import type { SDKAssistantMessageError } from "@anthropic-ai/claude-agent-sdk";

import { CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS } from "./claudeProcessEnv.ts";

// Bounds the refresh before the turn is re-prompted; a slow refresh then fails like before.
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

/**
 * True when `claude auth status` can renew the login this environment runs with.
 * A direct credential (API key or `CLAUDE_CODE_OAUTH_TOKEN`) takes precedence over the
 * stored login and cannot be refreshed, so a retry would fail the same way.
 */
export function claudeLoginIsRefreshable(env: NodeJS.ProcessEnv): boolean {
  return CLAUDE_DIRECT_CREDENTIAL_ENV_KEYS.every((key) => !env[key]?.trim());
}
