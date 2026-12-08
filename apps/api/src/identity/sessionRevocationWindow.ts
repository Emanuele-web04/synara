// FILE: identity/sessionRevocationWindow.ts
// Purpose: How long a revocation keeps fencing requests after the identity
//          provider confirmed it, shared by the request fence and the device
//          registry's registration check.
// Layer: API identity (one SQL interval, no behaviour of its own).

import { sql } from "drizzle-orm";

/**
 * Access tokens are verified statelessly, so a revocation the identity
 * provider has already carried out stops the next refresh but not a token
 * that is already in hand: the fence starts at provider delivery and has to
 * outlive that token, and nothing
 * longer. Past this window the provider refuses the credential itself, and a
 * tombstone kept any longer would permanently refuse a `(device, session id)`
 * pair the provider may legitimately reissue to the same device.
 */
export const SESSION_FENCE_WINDOW_SQL = sql.raw("interval '1 hour'");
