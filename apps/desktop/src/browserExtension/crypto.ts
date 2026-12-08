// FILE: browserExtension/crypto.ts
// Purpose: The primitives the pairing handshake needs: base64url, HMAC-SHA256,
//          PBKDF2 for the short code, a P-256 ECDH exchange and constant-time compares.
// Layer: Desktop browser extension relay

import * as Crypto from "node:crypto";

export function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function fromBase64url(text: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : undefined;
}

export function randomBytes(length: number): Uint8Array {
  return new Uint8Array(Crypto.randomBytes(length));
}

export function randomNonce(): string {
  return base64url(randomBytes(32));
}

export function hmac(key: Uint8Array | string, parts: readonly (Uint8Array | string)[]): Buffer {
  const mac = Crypto.createHmac("sha256", key);
  for (const part of parts) mac.update(typeof part === "string" ? Buffer.from(part, "utf8") : part);
  return mac.digest();
}

export function hmacBase64url(
  key: Uint8Array | string,
  parts: readonly (Uint8Array | string)[],
): string {
  return base64url(hmac(key, parts));
}

/**
 * The slow hash a short pairing code stands for: PBKDF2-SHA256 with the pairing
 * context as salt. The relay stores only this, so the code file is not the code.
 */
export function pairingCodeKey(code: string, context: string): string {
  return Crypto.pbkdf2Sync(code, `${context}|code`, 100_000, 32, "sha256").toString("hex");
}

export function secretsEqual(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || actual.length !== expected.length) return false;
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(actual, "utf8");
  return left.length === right.length && Crypto.timingSafeEqual(left, right);
}

export interface EcdhExchange {
  /** The relay's ephemeral public key, uncompressed SEC1, base64url. */
  readonly publicKey: string;
  /** The shared secret with the extension's key. */
  readonly secret: Uint8Array;
}

/** The relay's half of an ephemeral P-256 exchange with `peerPublicKey` (65-byte SEC1, base64url). */
export function ecdhExchange(peerPublicKey: unknown): EcdhExchange | undefined {
  if (typeof peerPublicKey !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(peerPublicKey))
    return undefined;
  const peer = fromBase64url(peerPublicKey);
  if (!peer || peer.length !== 65 || peer[0] !== 4) return undefined;
  try {
    const ecdh = Crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    const secret = ecdh.computeSecret(peer);
    return { publicKey: base64url(ecdh.getPublicKey()), secret: new Uint8Array(secret) };
  } catch {
    return undefined;
  }
}
