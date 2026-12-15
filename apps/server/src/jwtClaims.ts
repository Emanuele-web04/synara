// Read the payload claims of a JWT that a provider CLI stores. Nothing
// here checks the signature, so the claims must never decide authorization.

import { decodeJwtPayloadUnsafe } from "./lazyJose";

/** The payload claims of a JWT, or undefined when the token cannot be read as one. */
export function decodeJwtClaims(jwt: string | undefined): Record<string, unknown> | undefined {
  if (jwt === undefined) return undefined;
  try {
    return decodeJwtPayloadUnsafe(jwt);
  } catch {
    return undefined;
  }
}
