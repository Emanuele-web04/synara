// FILE: identity/sessionRevocationWindow.ts
// Purpose: How long a revocation keeps fencing requests after the identity
//          provider confirmed it, and the access-token age bound that makes
//          that window safe. Shared by the request fence, the device
//          registry's registration check, and access-token verification.
// Layer: API identity (constants and one pure check, no I/O).

import { sql } from "drizzle-orm";

/**
 * The oldest access token, by its `iat`, that verification accepts.
 *
 * Access tokens are verified statelessly, so a revocation the identity
 * provider has carried out stops the next refresh but not a token already in
 * hand. Their lifetime is a provider dashboard setting that nothing in this
 * repository controls, so the fence cannot assume it: verification enforces
 * this bound instead. A token past it is refused like an expired one, and the
 * client renews; with the provider's short default lifetime it is never hit.
 */
export const ACCESS_TOKEN_MAX_AGE_SECONDS = 60 * 60;

/**
 * Clock difference tolerated between the identity provider (which stamps
 * `iat`), the API host (which checks the age), and the database (which stamps
 * `delivered_at` and evaluates the fence).
 */
export const SESSION_FENCE_CLOCK_SKEW_SECONDS = 5 * 60;

/**
 * How long a delivered revocation keeps fencing. Every token the revocation
 * covers was issued before the provider confirmed it, so it stops verifying
 * {@link ACCESS_TOKEN_MAX_AGE_SECONDS} after delivery at the latest; the
 * window outlives that by the clock allowance, so no covered token is ever
 * accepted again. Past the window the fence only refuses a `(device, session
 * id)` pair the provider has issued a fresh token for since it confirmed the
 * revocation — keeping it would lock that device out of registering for good.
 */
export const SESSION_FENCE_WINDOW_SECONDS =
  // Verification accepts the exact maximum age. Release on the next second.
  ACCESS_TOKEN_MAX_AGE_SECONDS + SESSION_FENCE_CLOCK_SKEW_SECONDS + 1;

export const SESSION_FENCE_WINDOW_SQL = sql.raw(
  `interval '${SESSION_FENCE_WINDOW_SECONDS} seconds'`,
);

/**
 * Whether an access token's `iat` is recent enough to accept. A missing or
 * non-numeric `iat` fails: the age of such a token cannot be bounded, so the
 * revocation window could not be shown to cover it. An `iat` slightly ahead
 * of this clock passes — the token's own `exp` still bounds it.
 */
export function isAccessTokenAgeAcceptable(issuedAt: unknown, nowMs: number = Date.now()): boolean {
  if (typeof issuedAt !== "number" || !Number.isFinite(issuedAt)) return false;
  const age = nowMs / 1000 - issuedAt;
  return age >= -SESSION_FENCE_CLOCK_SKEW_SECONDS && age <= ACCESS_TOKEN_MAX_AGE_SECONDS;
}
