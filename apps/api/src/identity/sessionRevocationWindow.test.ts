// FILE: identity/sessionRevocationWindow.test.ts
// Purpose: The delivered-revocation fence may release only once no token it
// covers can verify again. Covered tokens were issued no later than delivery,
// and verification refuses them by age, so the window must outlast that age
// plus the clock allowance between provider, API host and database.

import { describe, expect, it } from "vitest";

import {
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  isAccessTokenAgeAcceptable,
  SESSION_FENCE_CLOCK_SKEW_SECONDS,
  SESSION_FENCE_WINDOW_SECONDS,
} from "./sessionRevocationWindow";

describe("session revocation window", () => {
  it("outlives every access token a delivered revocation covers", () => {
    expect(SESSION_FENCE_WINDOW_SECONDS).toBeGreaterThanOrEqual(
      ACCESS_TOKEN_MAX_AGE_SECONDS + SESSION_FENCE_CLOCK_SKEW_SECONDS,
    );

    // The latest token a revocation covers was issued at delivery. Even with
    // the provider clock ahead of the API host by the full allowance, that
    // token stops verifying before the fence releases.
    const deliveredAtSeconds = 1_800_000_000;
    const issuedAt = deliveredAtSeconds + SESSION_FENCE_CLOCK_SKEW_SECONDS;
    const fenceReleasesAtMs = (deliveredAtSeconds + SESSION_FENCE_WINDOW_SECONDS) * 1000;
    expect(isAccessTokenAgeAcceptable(issuedAt, fenceReleasesAtMs + 1000)).toBe(false);
    expect(isAccessTokenAgeAcceptable(issuedAt, fenceReleasesAtMs + 86_400_000)).toBe(false);
  });

  it("accepts a token up to the maximum age and refuses it after", () => {
    const issuedAt = 1_800_000_000;
    const at = (secondsAfterIssue: number) => (issuedAt + secondsAfterIssue) * 1000;
    expect(isAccessTokenAgeAcceptable(issuedAt, at(0))).toBe(true);
    expect(isAccessTokenAgeAcceptable(issuedAt, at(ACCESS_TOKEN_MAX_AGE_SECONDS))).toBe(true);
    expect(isAccessTokenAgeAcceptable(issuedAt, at(ACCESS_TOKEN_MAX_AGE_SECONDS + 1))).toBe(false);
    // A provider clock slightly ahead is drift, not a bad token.
    expect(isAccessTokenAgeAcceptable(issuedAt, at(-SESSION_FENCE_CLOCK_SKEW_SECONDS))).toBe(true);
    expect(isAccessTokenAgeAcceptable(issuedAt, at(-SESSION_FENCE_CLOCK_SKEW_SECONDS - 1))).toBe(
      false,
    );
  });

  it("refuses a token whose age cannot be bounded", () => {
    for (const issuedAt of [undefined, null, "1800000000", Number.NaN, Infinity]) {
      expect(isAccessTokenAgeAcceptable(issuedAt, Date.now())).toBe(false);
    }
  });
});
