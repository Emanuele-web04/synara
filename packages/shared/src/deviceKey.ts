/**
 * Device identity: the client half of the host-auth handshake.
 *
 * A device proves who it is with a keypair that never leaves the platform
 * keystore. Every proof this module mints — registration, DPoP, mint request —
 * is signed by that key, so the shapes have to match the verifiers in
 * `apps/api` and (Slice C) the host byte for byte. The claim schemas and `typ`
 * strings live in `@synara/contracts`; nothing here redefines them.
 *
 * Environment-agnostic on purpose: the browser, the Electron renderer, the
 * desktop main process and Node tests all run this same code, so it touches
 * only `globalThis.crypto` (WebCrypto) and `jose`. No `node:crypto`.
 *
 * ES256 (ECDSA P-256) rather than Ed25519, because neither the Secure Enclave
 * nor WebCrypto can do Ed25519. Slice A's device registry accepts either, and
 * the signing algorithm here is derived from the JWK so an EdDSA device key
 * from some future platform keystore still works.
 *
 * @module deviceKey
 */

import {
  DEVICE_REGISTER_JWT_TYP,
  DEVICE_REGISTER_MAX_AGE_SECONDS,
  DPOP_JWT_TYP,
  MINT_REQUEST_JWT_TYP,
  MINT_REQUEST_MAX_AGE_SECONDS,
  SYNARA_DEVICE_ISSUER,
  type AccountDevicePlatform,
  type DevicePublicKeyJwk,
  type Es256PublicKeyJwk,
} from "@synara/contracts";
import type { JWK } from "jose";

type JoseModule = typeof import("jose");
let josePromise: Promise<JoseModule> | undefined;
function loadJose(): Promise<JoseModule> {
  if (!josePromise) {
    josePromise = import("jose").catch((error) => {
      josePromise = undefined;
      throw error;
    });
  }
  return josePromise;
}

/** Exported so a platform keystore that mints the key itself (Secure Enclave, TPM) can be checked against the same curve. */
export const DEVICE_KEY_ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
export const DEVICE_KEY_JWS_ALGORITHM = "ES256" as const;

export function hostAudience(environmentId: string): string {
  return `synara-host:${environmentId}`;
}

export type DeviceSigningKey = CryptoKey | CryptoKeyPair;

function privateKeyOf(key: DeviceSigningKey): CryptoKey {
  return "privateKey" in key ? key.privateKey : key;
}

function publicKeyOf(key: CryptoKey | CryptoKeyPair): CryptoKey {
  return "publicKey" in key ? key.publicKey : key;
}

/** `extractable: false` covers the private key only; the public half stays exportable, and the private key can't be copied off. */
export interface GenerateDeviceKeyOptions {
  readonly extractable?: boolean;
}

export async function generateDeviceKey(
  options: GenerateDeviceKeyOptions = {},
): Promise<CryptoKeyPair> {
  return (await globalThis.crypto.subtle.generateKey(
    DEVICE_KEY_ALGORITHM,
    options.extractable ?? false,
    ["sign", "verify"],
  )) as CryptoKeyPair;
}

/** Strip `ext`, `key_ops` and `alg`: the API stores and RFC 7638-thumbprints this object verbatim, so extras could hash differently. */
export async function exportPublicJwk(key: CryptoKey | CryptoKeyPair): Promise<Es256PublicKeyJwk> {
  const jwk = await globalThis.crypto.subtle.exportKey("jwk", publicKeyOf(key));
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new Error("Device key is not an ECDSA P-256 key");
  }
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}

/** Delegated to jose: apps/api derives its `jkt` with the same call, and a one-byte canonicalization mismatch rejects every grant. */
export async function deviceThumbprint(jwk: DevicePublicKeyJwk): Promise<string> {
  const { calculateJwkThumbprint } = await loadJose();
  return calculateJwkThumbprint(jwk as JWK, "sha256");
}

function jwsAlgorithmFor(jwk: DevicePublicKeyJwk): string {
  return jwk.kty === "EC" ? DEVICE_KEY_JWS_ALGORITHM : "EdDSA";
}

/** `crypto.randomUUID` is absent in insecure browser contexts; `getRandomValues` exists wherever `subtle` does. */
function newJti(): string {
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Clamp the lifetime to the contract cap: a proof one second over gets an opaque 401 from every verifier long after the mistake. */
export interface ProofTiming {
  readonly nowSeconds?: number;
  readonly lifetimeSeconds?: number;
}

interface ProofWindow {
  readonly iat: number;
  readonly exp: number;
}

function proofWindow(timing: ProofTiming, capSeconds: number): ProofWindow {
  const iat = Math.floor(timing.nowSeconds ?? Date.now() / 1000);
  const requested = timing.lifetimeSeconds ?? capSeconds;
  const lifetime = Math.min(Math.max(Math.floor(requested), 1), capSeconds);
  return { iat, exp: iat + lifetime };
}

export interface DeviceRegistrationInput extends ProofTiming {
  readonly key: DeviceSigningKey;
  readonly publicJwk: DevicePublicKeyJwk;
  readonly userId: string;
  readonly displayName: string;
  readonly platform: AccountDevicePlatform;
  readonly audience: string;
}

export async function signDeviceRegistration(input: DeviceRegistrationInput): Promise<string> {
  const { SignJWT } = await loadJose();
  const { iat, exp } = proofWindow(input, DEVICE_REGISTER_MAX_AGE_SECONDS);
  return new SignJWT({
    publicKeyJwk: input.publicJwk,
    displayName: input.displayName,
    platform: input.platform,
  })
    .setProtectedHeader({
      alg: jwsAlgorithmFor(input.publicJwk),
      typ: DEVICE_REGISTER_JWT_TYP,
    })
    .setIssuer(SYNARA_DEVICE_ISSUER)
    .setSubject(input.userId)
    .setAudience(input.audience)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .setJti(newJti())
    .sign(privateKeyOf(input.key));
}

/** Built from protocol+host+path because the relay is dialed over `wss:` and `URL.origin` is only reliable for http(s). */
export function dpopHttpUri(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
}

export async function credentialHash(credential: string): Promise<string> {
  const [{ base64url }, digest] = await Promise.all([
    loadJose(),
    globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential)),
  ]);
  return base64url.encode(new Uint8Array(digest));
}

export interface DpopProofInput extends Pick<ProofTiming, "nowSeconds"> {
  readonly key: DeviceSigningKey;
  readonly publicJwk: DevicePublicKeyJwk;
  readonly method: string;
  readonly url: string;
  readonly accessToken?: string;
}

/** No `exp`: DPoP proofs are bounded by `iat` plus the verifier's window, and the `jwk` header binds the proof to `cnf.jkt`. */
export async function signDpopProof(input: DpopProofInput): Promise<string> {
  const { SignJWT } = await loadJose();
  const iat = Math.floor(input.nowSeconds ?? Date.now() / 1000);
  const claims: Record<string, unknown> = {
    htu: dpopHttpUri(input.url),
    htm: input.method.toUpperCase(),
    jti: newJti(),
    iat,
  };
  if (input.accessToken !== undefined) {
    claims.ath = await credentialHash(input.accessToken);
  }
  return new SignJWT(claims)
    .setProtectedHeader({
      alg: jwsAlgorithmFor(input.publicJwk),
      typ: DPOP_JWT_TYP,
      jwk: input.publicJwk as JWK,
    })
    .sign(privateKeyOf(input.key));
}

export interface MintRequestInput extends ProofTiming {
  readonly key: DeviceSigningKey;
  readonly publicJwk: DevicePublicKeyJwk;
  readonly userId: string;
  readonly grant: string;
  readonly environmentId: string;
}

/** The grant is echoed verbatim: the host verifies its signature against the API's JWKS, so client claims about it are untrusted. */
export async function signMintRequest(input: MintRequestInput): Promise<string> {
  const { SignJWT } = await loadJose();
  const { iat, exp } = proofWindow(input, MINT_REQUEST_MAX_AGE_SECONDS);
  return new SignJWT({ publicKeyJwk: input.publicJwk, grant: input.grant })
    .setProtectedHeader({
      alg: jwsAlgorithmFor(input.publicJwk),
      typ: MINT_REQUEST_JWT_TYP,
    })
    .setIssuer(SYNARA_DEVICE_ISSUER)
    .setSubject(input.userId)
    .setAudience(hostAudience(input.environmentId))
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .setJti(newJti())
    .sign(privateKeyOf(input.key));
}
