// Nothing here checks the signature, so these claims must never decide authorization.

import { decodeJwtPayloadUnsafe } from "./lazyJose";

export function decodeJwtClaims(jwt: string | undefined): Record<string, unknown> | undefined {
  if (jwt === undefined) return undefined;
  try {
    return decodeJwtPayloadUnsafe(jwt);
  } catch {
    return undefined;
  }
}
