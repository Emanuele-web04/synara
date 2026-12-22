import { JWT_CLOCK_TOLERANCE_SECONDS } from "@synara/contracts";

export class JwtReplayCache {
  readonly #entries = new Map<string, number>();

  /** Retain a jti through exp plus the verifier's clock tolerance, or the token replays after being swept */
  consume(
    jti: string,
    expiresAtSeconds: number,
    nowSeconds = Math.floor(Date.now() / 1_000),
  ): void {
    for (const [key, expiresAt] of this.#entries) {
      if (expiresAt < nowSeconds) this.#entries.delete(key);
    }
    if (this.#entries.has(jti)) throw new Error("JWT jti has already been used");
    this.#entries.set(jti, expiresAtSeconds + JWT_CLOCK_TOLERANCE_SECONDS);
  }
}
