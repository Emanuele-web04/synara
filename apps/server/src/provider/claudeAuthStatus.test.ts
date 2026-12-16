import { describe, expect, it } from "vitest";

import {
  claudeAccountIdentityFromSessionAccount,
  claudeAuthMetadata,
  claudeAuthStatusFromSessionAccount,
} from "./claudeAuthStatus";

describe("claudeAuthStatusFromSessionAccount", () => {
  it("reports a stored login without a token source as authenticated", () => {
    expect(
      claudeAuthStatusFromSessionAccount({
        subscriptionType: "Claude Team",
        apiProvider: "firstParty",
        email: "work@example.com",
      }),
    ).toBe("authenticated");
  });

  it("reports an emptied login as unauthenticated", () => {
    expect(
      claudeAuthStatusFromSessionAccount({
        tokenSource: "none",
        apiProvider: "firstParty",
      }),
    ).toBe("unauthenticated");
  });

  it("treats a token supplied through the environment as authenticated", () => {
    expect(
      claudeAuthStatusFromSessionAccount({
        tokenSource: "CLAUDE_CODE_OAUTH_TOKEN",
        apiProvider: "firstParty",
      }),
    ).toBe("authenticated");
  });

  it("treats an API key as authenticated even when no token is stored", () => {
    expect(
      claudeAuthStatusFromSessionAccount({
        tokenSource: "none",
        apiKeySource: "ANTHROPIC_API_KEY",
      }),
    ).toBe("authenticated");
    expect(
      claudeAuthStatusFromSessionAccount({
        tokenSource: "none",
        apiKeySource: "none",
      }),
    ).toBe("unauthenticated");
  });

  it("leaves third-party providers to their own credentials", () => {
    expect(
      claudeAuthStatusFromSessionAccount({
        tokenSource: "none",
        apiProvider: "bedrock",
      }),
    ).toBe("authenticated");
  });
});

describe("claudeAuthMetadata", () => {
  it("keeps the bare plan type when the session reports a display name", () => {
    expect(
      claudeAuthMetadata({ subscriptionType: "Claude Team", apiKeySource: undefined }),
    ).toEqual({ type: "team", label: "Claude Team Subscription" });
    expect(claudeAuthMetadata({ subscriptionType: "max", apiKeySource: "none" })).toEqual({
      type: "max",
      label: "Claude Max Subscription",
    });
  });

  it("labels API-key accounts", () => {
    expect(
      claudeAuthMetadata({ subscriptionType: undefined, apiKeySource: "ANTHROPIC_API_KEY" }),
    ).toEqual({ type: "apiKey", label: "Claude API Key" });
  });

  it("returns nothing without a plan or key", () => {
    expect(claudeAuthMetadata({ subscriptionType: undefined, apiKeySource: undefined })).toBe(
      undefined,
    );
  });
});

describe("claudeAccountIdentityFromSessionAccount", () => {
  it("names the account of a claude.ai login", () => {
    expect(
      claudeAccountIdentityFromSessionAccount({
        email: " work@example.com ",
        organization: "Example Org",
        apiProvider: "firstParty",
      }),
    ).toEqual({ email: "work@example.com", organization: "Example Org" });
  });

  it("names no account for an API key or a third-party provider", () => {
    expect(
      claudeAccountIdentityFromSessionAccount({
        email: "work@example.com",
        apiKeySource: "ANTHROPIC_API_KEY",
      }),
    ).toEqual({});
    expect(
      claudeAccountIdentityFromSessionAccount({
        email: "work@example.com",
        apiProvider: "bedrock",
      }),
    ).toEqual({});
  });
});
