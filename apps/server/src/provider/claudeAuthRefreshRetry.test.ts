import { describe, expect, it } from "vitest";

import { claudeLoginIsRefreshable, isClaudeExpiredLoginError } from "./claudeAuthRefreshRetry.ts";

describe("isClaudeExpiredLoginError", () => {
  it("matches only an HTTP 401 authentication failure", () => {
    expect(isClaudeExpiredLoginError("authentication_failed", 401)).toBe(true);
    // A Cloudflare edge block (403) and a missing login (no API call) are not expiries.
    expect(isClaudeExpiredLoginError("authentication_failed", 403)).toBe(false);
    expect(isClaudeExpiredLoginError("authentication_failed", undefined)).toBe(false);
    expect(isClaudeExpiredLoginError("billing_error", 401)).toBe(false);
  });
});

describe("claudeLoginIsRefreshable", () => {
  it("refreshes a stored login", () => {
    expect(claudeLoginIsRefreshable({ HOME: "/home/user" })).toBe(true);
    expect(claudeLoginIsRefreshable({ ANTHROPIC_API_KEY: "  " })).toBe(true);
  });

  it("leaves a direct credential alone", () => {
    expect(claudeLoginIsRefreshable({ ANTHROPIC_API_KEY: "sk-test" })).toBe(false);
    expect(claudeLoginIsRefreshable({ ANTHROPIC_AUTH_TOKEN: "token" })).toBe(false);
    expect(claudeLoginIsRefreshable({ CLAUDE_CODE_OAUTH_TOKEN: "token" })).toBe(false);
  });
});
