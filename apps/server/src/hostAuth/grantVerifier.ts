import {
  GrantClaims,
  GRANT_JWT_TYP,
  GRANT_MAX_AGE_SECONDS,
  JWT_CLOCK_TOLERANCE_SECONDS,
  SYNARA_RELAY_AUDIENCE,
  type ApiJwks,
} from "@synara/contracts";
import { Schema } from "effect";
import type { JSONWebKeySet } from "jose";

import { loadJose } from "../lazyJose";
import { JwtReplayCache } from "./replayCache";

function isUnknownKidError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ERR_JWKS_NO_MATCHING_KEY"
  );
}

export class HostMintError extends Error {
  constructor(
    readonly code: "invalid_grant" | "invalid_mint_request" | "not_authorized",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "HostMintError";
  }
}

export class HostTokenIssuedInFutureError extends Error {}

export function assertBoundedLifetime(
  claims: { iat: number; exp: number },
  maximumSeconds: number,
  label: string,
  nowSeconds: number,
): void {
  if (claims.exp <= claims.iat || claims.exp - claims.iat > maximumSeconds) {
    throw new Error(`${label} lifetime exceeds ${maximumSeconds}s`);
  }
  if (claims.iat > nowSeconds + JWT_CLOCK_TOLERANCE_SECONDS) {
    throw new HostTokenIssuedInFutureError(`${label} iat is too far in the future`);
  }
  if (claims.exp < nowSeconds) {
    throw new Error(`${label} has expired`);
  }
}

export interface HostGrantVerifierOptions {
  readonly apiIssuer: string;
  readonly environmentId: string;
  readonly hostId: string;
  /** Owner recorded at link time; it changes only through a re-link needing this host's key, so cloud-side compromise cannot alter it. */
  readonly ownerUserId: string;
  readonly getApiJwks: () => Promise<ApiJwks>;
  readonly refreshApiJwksForUnknownKid?: () => Promise<ApiJwks | undefined>;
  readonly replayCache?: JwtReplayCache;
  readonly nowSeconds?: () => number;
}

export class HostGrantVerifier {
  readonly #replays: JwtReplayCache;

  constructor(readonly options: HostGrantVerifierOptions) {
    this.#replays = options.replayCache ?? new JwtReplayCache();
  }

  now(): number {
    return this.options.nowSeconds?.() ?? Math.floor(Date.now() / 1_000);
  }

  async verify(
    grantJwt: string,
    binding: { deviceJkt: string; subject?: string },
    now = this.now(),
  ): Promise<GrantClaims> {
    const { createLocalJWKSet, jwtVerify } = await loadJose();
    const verifyGrant = async (jwks: ApiJwks) =>
      jwtVerify(grantJwt, createLocalJWKSet(jwks as JSONWebKeySet), {
        algorithms: ["EdDSA"],
        audience: SYNARA_RELAY_AUDIENCE,
        issuer: this.options.apiIssuer,
        typ: GRANT_JWT_TYP,
        clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
      });
    let grantVerified: Awaited<ReturnType<typeof verifyGrant>>;
    try {
      grantVerified = await verifyGrant(await this.options.getApiJwks());
    } catch (cause) {
      // An unknown kid means a rotated API key; refetch, or every grant fails until the periodic refresh
      const rotated =
        isUnknownKidError(cause) && (await this.options.refreshApiJwksForUnknownKid?.());
      if (!rotated) throw cause;
      grantVerified = await verifyGrant(rotated);
    }
    const grant = Schema.decodeUnknownSync(GrantClaims)(grantVerified.payload);
    assertBoundedLifetime(grant, GRANT_MAX_AGE_SECONDS, "grant", now);
    if (
      grant.hostId !== this.options.hostId ||
      grant.environmentId !== this.options.environmentId ||
      (binding.subject !== undefined && grant.sub !== binding.subject) ||
      grant.cnf.jkt !== binding.deviceJkt
    ) {
      throw new Error("grant is not bound to this host, user, and device key");
    }
    if (grant.sub !== this.options.ownerUserId) {
      throw new HostMintError(
        "not_authorized",
        "Only the locally linked owner can access this host",
      );
    }
    return grant;
  }

  consume(grant: GrantClaims, now = this.now()): void {
    this.#replays.consume(grant.jti, grant.exp, now);
  }
}
