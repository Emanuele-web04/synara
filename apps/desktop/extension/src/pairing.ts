// FILE: extension/src/pairing.ts
// Purpose: The extension's half of pairing: a short code is exchanged once over
//          ephemeral P-256 ECDH for this browser's own token, and every later
//          connection proves that token with HMACs over fresh nonces bound to the
//          relay's endpoint. Mirrors anomalyco/browse's browser pairing (MIT).
// Layer: Synara Browser extension

import { EXTENSION_PATH, PAIRING_CONTEXT } from "./protocol";

const CROCKFORD = "[0-9A-HJKMNP-TV-Z]";
const CODE = new RegExp(`^${CROCKFORD}{8}$`);
const encoder = new TextEncoder();

export type PairingCode = string;

/** A typed code in canonical form, or undefined when it cannot be one. */
export function normalizePairingCode(input: unknown): PairingCode | undefined {
  if (typeof input !== "string") return undefined;
  const code = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  return CODE.test(code) ? code : undefined;
}

export function randomNonce(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function pairingEndpoint(port: number): string {
  return `127.0.0.1:${port}${EXTENSION_PATH}`;
}

async function hmac(key: Uint8Array | string, message: string | Uint8Array): Promise<Uint8Array> {
  const raw = typeof key === "string" ? encoder.encode(key) : key;
  const imported = await crypto.subtle.importKey(
    "raw",
    raw as unknown as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const data = typeof message === "string" ? encoder.encode(message) : message;
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", imported, data as unknown as BufferSource),
  );
}

/** `HMAC(token, context | role | endpoint | peer nonce | own nonce)`. */
export async function pairingProof(
  token: string,
  role: "relay" | "extension",
  port: number,
  ownNonce: string,
  peerNonce: string,
): Promise<string> {
  return base64url(
    await hmac(
      token,
      `${PAIRING_CONTEXT}|${role}|${pairingEndpoint(port)}|${peerNonce}|${ownNonce}`,
    ),
  );
}

export function sameSecret(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  }
  return difference === 0;
}

/** The key material a code stands for (PBKDF2 hex, as the relay stores it). */
export async function pairingCodeMaterial(code: PairingCode): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(code), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: encoder.encode(`${PAIRING_CONTEXT}|code`),
      iterations: 100_000,
    },
    key,
    256,
  );
  return Array.from(new Uint8Array(bits), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface EcdhKeyPair {
  readonly publicKey: string;
  secret(peer: unknown): Promise<Uint8Array | undefined>;
}

export async function ecdhKeyPair(): Promise<EcdhKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const publicKey = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  return {
    publicKey,
    async secret(peer: unknown) {
      if (typeof peer !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(peer)) return undefined;
      try {
        const imported = await crypto.subtle.importKey(
          "raw",
          fromBase64url(peer) as unknown as BufferSource,
          { name: "ECDH", namedCurve: "P-256" },
          false,
          [],
        );
        return new Uint8Array(
          await crypto.subtle.deriveBits({ name: "ECDH", public: imported }, pair.privateKey, 256),
        );
      } catch {
        return undefined;
      }
    },
  };
}

export interface HandshakeTranscript {
  readonly port: number;
  readonly extensionNonce: string;
  readonly relayNonce: string;
  readonly extensionKey: string;
  readonly relayKey: string;
}

export async function pairingSessionKey(
  material: string,
  secret: Uint8Array,
  transcript: HandshakeTranscript,
): Promise<Uint8Array> {
  const text = encoder.encode(
    `${PAIRING_CONTEXT}|session|${pairingEndpoint(transcript.port)}|${transcript.extensionNonce}|${transcript.relayNonce}|${transcript.extensionKey}|${transcript.relayKey}|`,
  );
  const message = new Uint8Array(text.length + secret.length);
  message.set(text);
  message.set(secret, text.length);
  return hmac(encoder.encode(material), message);
}

export async function sessionProof(key: Uint8Array, role: "relay" | "extension"): Promise<string> {
  return base64url(await hmac(key, `${PAIRING_CONTEXT}|proof|${role}`));
}

export async function unwrapToken(
  sessionKey: Uint8Array,
  wrapped: unknown,
): Promise<string | undefined> {
  if (typeof wrapped !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(wrapped)) return undefined;
  const mask = await hmac(sessionKey, `${PAIRING_CONTEXT}|wrap`);
  const bytes = fromBase64url(wrapped);
  return base64url(bytes.map((byte, index) => byte ^ (mask[index] ?? 0)));
}

function fromBase64url(text: string): Uint8Array {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) =>
    char.charCodeAt(0),
  );
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
