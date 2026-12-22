import { sql } from "drizzle-orm";

/**
 * Token lifetime is a provider dashboard setting nothing here controls, so verification enforces this max age
 * and refuses older tokens like expired ones.
 */
export const ACCESS_TOKEN_MAX_AGE_SECONDS = 60 * 60;

export const SESSION_FENCE_CLOCK_SKEW_SECONDS = 5 * 60;

/**
 * The window outlives the max token age by the clock allowance so no covered token is accepted again;
 * longer would lock a reissued (device, session id) out.
 */
export const SESSION_FENCE_WINDOW_SECONDS =
  ACCESS_TOKEN_MAX_AGE_SECONDS + SESSION_FENCE_CLOCK_SKEW_SECONDS + 1;

export const SESSION_FENCE_WINDOW_SQL = sql.raw(
  `interval '${SESSION_FENCE_WINDOW_SECONDS} seconds'`,
);

/** A missing or non-numeric iat fails since its age cannot be bounded; an iat slightly ahead passes because exp still bounds it. */
export function isAccessTokenAgeAcceptable(issuedAt: unknown, nowMs: number = Date.now()): boolean {
  if (typeof issuedAt !== "number" || !Number.isFinite(issuedAt)) return false;
  const age = nowMs / 1000 - issuedAt;
  return age >= -SESSION_FENCE_CLOCK_SKEW_SECONDS && age <= ACCESS_TOKEN_MAX_AGE_SECONDS;
}
