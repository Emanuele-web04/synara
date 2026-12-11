import { describe, expect, it } from "vitest";

import { isClaudeEdgeBlockedError } from "./claudeEdgeBlock.ts";

describe("isClaudeEdgeBlockedError", () => {
  it.each([
    "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare",
    "Please run /login · API Error: 403 Just a moment...",
  ])("treats a Cloudflare 403 page as an edge block: %s", (text) => {
    expect(isClaudeEdgeBlockedError("authentication_failed", text)).toBe(true);
  });

  it.each([
    ["authentication_failed", "Not logged in · Please run /login"],
    ["authentication_failed", 'Failed to authenticate. API Error: 401 {"type":"error"}'],
    ["authentication_failed", "Failed to authenticate. API Error: 403 OAuth token revoked"],
    ["server_error", "API Error: 503 Service Unavailable | Cloudflare"],
  ] as const)("keeps %s for %s", (error, text) => {
    expect(isClaudeEdgeBlockedError(error, text)).toBe(false);
  });
});
