// WebCrypto only: the same code runs in browser, Electron and Node; node:crypto would fork the byte layout stored ciphertext depends on.

import { DEVICE_USER_CODE_ALPHABET } from "@synara/contracts";

/** The account service does compare-and-swap on the version and it is bound into the AAD, so a stale ciphertext fails to open. */
export const HOST_SECRET_INITIAL_VERSION = 1;

export const HOST_SECRET_IV_BYTES = 12;

export const PAIRING_VERIFICATION_CODE_LENGTH = 6;

const SYNC_KEY_BITS = 256;
const GCM_TAG_BITS = 128;
const P256_COORDINATE_BYTES = 32;

/** Every hash and KDF is prefixed with a domain separator so pairing digests and key-derivation transcripts never substitute for each other. */
const SEAL_AAD_DOMAIN = "synara.hostSecret.aad.v1";
const PAIRING_KDF_DOMAIN = "synara.hostSecrets.pairing.kdf.v1";
const PAIRING_CODE_DOMAIN = "synara.hostSecrets.pairing.code.v1";

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** One coarse error reason: telling wrong host, owner, version, byte or key apart would turn rejections into an oracle. */
export class HostSecretsError extends Error {
  readonly reason: "invalid-input" | "open-failed" | "unwrap-failed";

  constructor(reason: HostSecretsError["reason"], message: string) {
    super(message);
    this.name = "HostSecretsError";
    this.reason = reason;
  }
}

export interface HostSecretEnvelope {
  readonly ciphertext: string;
  readonly iv: string;
  readonly version: number;
}

export interface HostSecretEntry {
  readonly hostId: string;
  readonly ownerUserId: string;
  readonly envelope: HostSecretEnvelope;
}

export interface PairingPublicJwk {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
}

export interface PairingKeyPair {
  /** Non-extractable: it only ever needs to derive, never to be copied out. */
  readonly privateKey: CryptoKey;
  readonly publicJwk: PairingPublicJwk;
}

/**
 * The pairing hand-off blob. Travels through the account service
 * (`GET/PUT /sync-key-wraps`), which cannot open it: the Sync Key is wrapped
 * under a key derived from an ECDH shared secret whose private halves never
 * leave the two devices.
 */
export interface WrappedSyncKey {
  readonly ephemeralPublicJwk: PairingPublicJwk;
  readonly recipientPublicJwk: PairingPublicJwk;
  readonly wrapped: string;
}

/** A bare Uint8Array may sit on a SharedArrayBuffer, which `subtle` rejects; typing it here avoids a cast at every call site. */
type Bytes = Uint8Array<ArrayBuffer>;

function subtle(): SubtleCrypto {
  const webcrypto = globalThis.crypto;
  if (webcrypto?.subtle === undefined) {
    // Reachable in practice: a renderer loaded over plain http is not a secure
    // context and has no `subtle`. Say so, rather than dying on a property read.
    throw new HostSecretsError(
      "invalid-input",
      "WebCrypto is unavailable — Host Secrets require a secure context (https, file, or app scheme).",
    );
  }
  return webcrypto.subtle;
}

function randomBytes(length: number): Bytes {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function utf8(text: string): Bytes {
  return TEXT_ENCODER.encode(text) as Bytes;
}

/** Exported as a pair with decodeBase64Url: a second hand-rolled codec is how padding disagreements corrupt a bytea column. */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Strict decode instead of `atob`, which accepts some malformed input: a guessing decoder lets two devices disagree about bytes. */
export function decodeBase64Url(text: string): Bytes {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) {
    throw new HostSecretsError("invalid-input", "Value is not base64url");
  }
  if (text.length % 4 === 1) {
    throw new HostSecretsError("invalid-input", "Value is not a valid base64url length");
  }
  const padding = "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/") + padding);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function requireIdentifier(value: string, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new HostSecretsError("invalid-input", `${field} must be a non-empty string`);
  }
  return value;
}

function requireVersion(version: number): number {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new HostSecretsError("invalid-input", "version must be a non-negative integer");
  }
  return version;
}

/** JSON-encoded, not separator-joined: a crafted hostId containing the separator could collide with another pair's AAD. */
function hostSecretAad(input: { hostId: string; ownerUserId: string; version: number }): Bytes {
  return utf8(JSON.stringify([SEAL_AAD_DOMAIN, input.hostId, input.ownerUserId, input.version]));
}

/** Extractable because wrapKey refuses non-extractable keys and rotation compares key material; never log or serialize it. */
export async function generateSyncKey(): Promise<CryptoKey> {
  return subtle().generateKey({ name: "AES-GCM", length: SYNC_KEY_BITS }, true, [
    "encrypt",
    "decrypt",
  ]);
}

/** Typed unknown in and out: the config shape belongs to contracts, so callers decode the result with a Schema. */
export async function sealHostSecret(input: {
  syncKey: CryptoKey;
  hostId: string;
  ownerUserId: string;
  version: number;
  secret: unknown;
}): Promise<HostSecretEnvelope> {
  const hostId = requireIdentifier(input.hostId, "hostId");
  const ownerUserId = requireIdentifier(input.ownerUserId, "ownerUserId");
  const version = requireVersion(input.version);

  const plaintext = utf8(JSON.stringify(input.secret));
  // Fresh per write: AES-GCM loses confidentiality if an IV repeats under one key, so no derived or counter IV.
  const iv = randomBytes(HOST_SECRET_IV_BYTES);

  const ciphertext = await subtle().encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: hostSecretAad({ hostId, ownerUserId, version }),
      tagLength: GCM_TAG_BITS,
    },
    input.syncKey,
    plaintext,
  );

  return {
    ciphertext: encodeBase64Url(new Uint8Array(ciphertext)),
    iv: encodeBase64Url(iv),
    version,
  };
}

/** The AAD stops a ciphertext lifted from another host row, user or older version from supplying attacker-chosen SSH config. */
export async function openHostSecret(input: {
  syncKey: CryptoKey;
  hostId: string;
  ownerUserId: string;
  version: number;
  envelope: HostSecretEnvelope;
}): Promise<unknown> {
  const hostId = requireIdentifier(input.hostId, "hostId");
  const ownerUserId = requireIdentifier(input.ownerUserId, "ownerUserId");
  const version = requireVersion(input.version);

  // Only the caller's version is authenticated by the AAD; a disagreeing envelope.version means a mixed-up or tampered row, so fail closed.
  if (input.envelope.version !== version) {
    throw new HostSecretsError("open-failed", "Host secret could not be decrypted");
  }

  const iv = decodeBase64Url(input.envelope.iv);
  if (iv.length !== HOST_SECRET_IV_BYTES) {
    throw new HostSecretsError("open-failed", "Host secret could not be decrypted");
  }
  const ciphertext = decodeBase64Url(input.envelope.ciphertext);

  let plaintext: ArrayBuffer;
  try {
    plaintext = await subtle().decrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: hostSecretAad({ hostId, ownerUserId, version }),
        tagLength: GCM_TAG_BITS,
      },
      input.syncKey,
      ciphertext,
    );
  } catch {
    // Uniform message and swallowed DOMException so no call site branches on `OperationError`.
    throw new HostSecretsError("open-failed", "Host secret could not be decrypted");
  }

  try {
    return JSON.parse(TEXT_DECODER.decode(plaintext));
  } catch {
    throw new HostSecretsError("open-failed", "Host secret payload is not valid JSON");
  }
}

/** Re-encode through a decode: byte-identical keys can arrive as different base64url strings, causing code or transcript mismatches. */
function canonicalPairingJwk(jwk: PairingPublicJwk, field: string): string {
  if (jwk === null || typeof jwk !== "object") {
    throw new HostSecretsError("invalid-input", `${field} must be a public JWK`);
  }
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") {
    throw new HostSecretsError("invalid-input", `${field} must be an EC P-256 public key`);
  }
  const x = decodeBase64Url(requireIdentifier(jwk.x, `${field}.x`));
  const y = decodeBase64Url(requireIdentifier(jwk.y, `${field}.y`));
  if (x.length !== P256_COORDINATE_BYTES || y.length !== P256_COORDINATE_BYTES) {
    throw new HostSecretsError("invalid-input", `${field} coordinates are not P-256 sized`);
  }
  return `P-256.${encodeBase64Url(x)}.${encodeBase64Url(y)}`;
}

function toPairingPublicJwk(jwk: {
  readonly kty?: string | undefined;
  readonly crv?: string | undefined;
  readonly x?: string | undefined;
  readonly y?: string | undefined;
}): PairingPublicJwk {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || jwk.x === undefined || jwk.y === undefined) {
    throw new HostSecretsError("invalid-input", "Generated pairing key is not EC P-256");
  }
  // Drop `ext`, `key_ops` and extras: only the curve point belongs in the transcript, and extras vary by engine.
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}

async function importPairingPublicKey(jwk: PairingPublicJwk, field: string): Promise<CryptoKey> {
  canonicalPairingJwk(jwk, field);
  return subtle().importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
}

/** P-256 rather than X25519 (ADR 0004 fallback): device keys use it, Secure Enclave holds only P-256, WebCrypto X25519 isn't universal. */
export async function generatePairingKeyPair(): Promise<PairingKeyPair> {
  const pair = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  return {
    privateKey: pair.privateKey,
    publicJwk: toPairingPublicJwk(await subtle().exportKey("jwk", pair.publicKey)),
  };
}

/**
 * HKDF over the raw ECDH x-coordinate with the full transcript as info, so a wrap for one recipient can't be re-pointed.
 * AES-KW is built for key wrapping, deterministic and nonce-free, so nonce reuse can't happen.
 */
async function derivePairingKek(input: {
  privateKey: CryptoKey;
  peerPublicKey: CryptoKey;
  ephemeralPublicJwk: PairingPublicJwk;
  recipientPublicJwk: PairingPublicJwk;
  usages: readonly ("unwrapKey" | "wrapKey")[];
}): Promise<CryptoKey> {
  const sharedSecret = await subtle().deriveBits(
    { name: "ECDH", public: input.peerPublicKey },
    input.privateKey,
    256,
  );
  const hkdfKey = await subtle().importKey("raw", sharedSecret, "HKDF", false, ["deriveKey"]);
  const transcript = utf8(
    JSON.stringify([
      PAIRING_KDF_DOMAIN,
      canonicalPairingJwk(input.ephemeralPublicJwk, "ephemeralPublicJwk"),
      canonicalPairingJwk(input.recipientPublicJwk, "recipientPublicJwk"),
    ]),
  );
  return subtle().deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      // A fixed non-secret salt for domain separation, not entropy: the ephemeral key is already in `info`.
      salt: utf8(PAIRING_KDF_DOMAIN),
      info: transcript,
    },
    hkdfKey,
    { name: "AES-KW", length: 256 },
    false,
    [...input.usages],
  );
}

/** Adopt the unwrapped key only after the user confirms matching verification codes; unwrapping first defeats the check. */
export async function wrapSyncKey(input: {
  syncKey: CryptoKey;
  recipientPublicJwk: PairingPublicJwk;
}): Promise<WrappedSyncKey> {
  const recipientPublicKey = await importPairingPublicKey(
    input.recipientPublicJwk,
    "recipientPublicJwk",
  );
  const ephemeral = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const ephemeralPublicJwk = toPairingPublicJwk(
    await subtle().exportKey("jwk", ephemeral.publicKey),
  );

  const kek = await derivePairingKek({
    privateKey: ephemeral.privateKey,
    peerPublicKey: recipientPublicKey,
    ephemeralPublicJwk,
    recipientPublicJwk: input.recipientPublicJwk,
    usages: ["wrapKey"],
  });

  const wrapped = await subtle().wrapKey("raw", input.syncKey, kek, "AES-KW");
  return {
    ephemeralPublicJwk,
    recipientPublicJwk: input.recipientPublicJwk,
    wrapped: encodeBase64Url(new Uint8Array(wrapped)),
  };
}

/** The recipient JWK is read from the blob and untrusted: a tampered echo derives another KEK and the unwrap fails closed. */
export async function unwrapSyncKey(input: {
  wrapped: WrappedSyncKey;
  recipientPrivateKey: CryptoKey;
}): Promise<CryptoKey> {
  const ephemeralPublicKey = await importPairingPublicKey(
    input.wrapped.ephemeralPublicJwk,
    "ephemeralPublicJwk",
  );
  const kek = await derivePairingKek({
    privateKey: input.recipientPrivateKey,
    peerPublicKey: ephemeralPublicKey,
    ephemeralPublicJwk: input.wrapped.ephemeralPublicJwk,
    recipientPublicJwk: input.wrapped.recipientPublicJwk,
    usages: ["unwrapKey"],
  });

  try {
    return await subtle().unwrapKey(
      "raw",
      decodeBase64Url(input.wrapped.wrapped),
      kek,
      "AES-KW",
      { name: "AES-GCM", length: SYNC_KEY_BITS },
      true,
      ["encrypt", "decrypt"],
    );
  } catch {
    throw new HostSecretsError("unwrap-failed", "Sync key could not be unwrapped");
  }
}

/**
 * Keys are sorted before hashing so role confusion shows no spurious mismatch, yet a MITM still needs a key outside the set.
 * Six chars of a 32-symbol alphabet give 30 bits, sliced 5 per character with no modulo bias.
 */
export async function pairingVerificationCode(input: {
  senderPublicJwk: PairingPublicJwk;
  recipientPublicJwk: PairingPublicJwk;
}): Promise<string> {
  const sender = canonicalPairingJwk(input.senderPublicJwk, "senderPublicJwk");
  const recipient = canonicalPairingJwk(input.recipientPublicJwk, "recipientPublicJwk");
  // Default sort compares UTF-16 code units, which is engine-independent here
  // (both operands are ASCII base64url).
  const ordered = [sender, recipient].toSorted();

  const digest = new Uint8Array(
    await subtle().digest("SHA-256", utf8(JSON.stringify([PAIRING_CODE_DOMAIN, ...ordered]))),
  );
  let remaining = new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0) >>> 2;

  const characters: string[] = [];
  for (let index = 0; index < PAIRING_VERIFICATION_CODE_LENGTH; index += 1) {
    characters.push(DEVICE_USER_CODE_ALPHABET.charAt(remaining % DEVICE_USER_CODE_ALPHABET.length));
    remaining = Math.floor(remaining / DEVICE_USER_CODE_ALPHABET.length);
  }
  return characters.toReversed().join("");
}

async function exportSyncKeyBytes(key: CryptoKey, field: string): Promise<Bytes> {
  try {
    return new Uint8Array(await subtle().exportKey("raw", key));
  } catch {
    throw new HostSecretsError(
      "invalid-input",
      `${field} must be an extractable AES-GCM sync key (see generateSyncKey)`,
    );
  }
}

function bytesEqual(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}

/** All-or-nothing: a half-rotated set would leave some hosts readable by the removed device with nothing recording which. */
export async function rotateHostSecrets(input: {
  oldSyncKey: CryptoKey;
  newSyncKey: CryptoKey;
  entries: readonly HostSecretEntry[];
}): Promise<readonly HostSecretEntry[]> {
  const seen = new Set<string>();
  for (const entry of input.entries) {
    const hostId = requireIdentifier(entry.hostId, "hostId");
    requireIdentifier(entry.ownerUserId, "ownerUserId");
    requireVersion(entry.envelope.version);
    if (seen.has(hostId)) {
      // Two rows for one host would make the upload's compare-and-swap order-dependent and silently drop the loser.
      throw new HostSecretsError("invalid-input", `Duplicate hostId in rotation: ${hostId}`);
    }
    seen.add(hostId);
  }

  // Rotating onto the same key looks successful but leaves the removed device's key working.
  const oldBytes = await exportSyncKeyBytes(input.oldSyncKey, "oldSyncKey");
  const newBytes = await exportSyncKeyBytes(input.newSyncKey, "newSyncKey");
  if (bytesEqual(oldBytes, newBytes)) {
    throw new HostSecretsError("invalid-input", "newSyncKey must differ from oldSyncKey");
  }

  return Promise.all(
    input.entries.map(async (entry): Promise<HostSecretEntry> => {
      const secret = await openHostSecret({
        syncKey: input.oldSyncKey,
        hostId: entry.hostId,
        ownerUserId: entry.ownerUserId,
        version: entry.envelope.version,
        envelope: entry.envelope,
      });
      return {
        hostId: entry.hostId,
        ownerUserId: entry.ownerUserId,
        envelope: await sealHostSecret({
          syncKey: input.newSyncKey,
          hostId: entry.hostId,
          ownerUserId: entry.ownerUserId,
          version: entry.envelope.version + 1,
          secret,
        }),
      };
    }),
  );
}
