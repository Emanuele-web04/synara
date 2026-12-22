import { describe, expect, it } from "vitest";

import {
  claudeLoginIsRefreshable,
  isClaudeExpiredLoginError,
  isClaudeStartupLoginExpiredText,
} from "./claudeAuthRefreshRetry.ts";

describe("isClaudeExpiredLoginError", () => {
  it("matches only an HTTP 401 authentication failure", () => {
    expect(isClaudeExpiredLoginError("authentication_failed", 401)).toBe(true);
    expect(isClaudeExpiredLoginError("authentication_failed", 403)).toBe(false);
    expect(isClaudeExpiredLoginError("authentication_failed", undefined)).toBe(false);
    expect(isClaudeExpiredLoginError("billing_error", 401)).toBe(false);
  });
});

describe("isClaudeStartupLoginExpiredText", () => {
  it.each([
    [
      "Claude Code couldn't verify your sign-in with Anthropic yet (its sign-in token was still being refreshed, often by another Claude Code process), so it couldn't load your organization's settings.",
      true,
    ],
    ["Your Claude session has expired. Sign in again to continue (claude auth login).", true],
    [
      "Claude Code couldn't reach Anthropic to load your organization's settings (could not connect).",
      false,
    ],
    ["Claude Code process exited with code 1", false],
  ])("classifies %s", (text, expected) => {
    expect(isClaudeStartupLoginExpiredText(text)).toBe(expected);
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
