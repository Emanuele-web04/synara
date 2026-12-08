// FILE: browserExtension/pairing.ts
// Purpose: Pairing between one browser profile and this relay. A short single-use
//          code is exchanged once over ephemeral P-256 ECDH for a token of the
//          browser's own; every later connection proves that token with HMACs over
//          fresh nonces bound to this relay's endpoint. The shapes are
//          anomalyco/browse's (MIT, © opencode); the context string is Synara's, so
//          a browse relay can never accept a Synara token or the reverse.
// Layer: Desktop browser extension relay

import {
  base64url,
  ecdhExchange,
  hmac,
  hmacBase64url,
  pairingCodeKey,
  randomBytes,
  randomNonce,
  secretsEqual,
} from "./crypto.ts";
import {
  MAX_PAIRING_FAILURES,
  MAX_PENDING_CODES,
  PAIRING_CODE_TTL_MS,
  PAIRING_CONTEXT,
  formatPairingCode,
  newPairingCode,
  normalizePairingCode,
  pairingEndpoint,
  validToken,
} from "./wire.ts";
import type { PairingState, PairingStore } from "./store.ts";

/** One code exchange's binding: the same transcript on both sides. */
export interface HandshakeTranscript {
  readonly port: number;
  readonly extensionNonce: string;
  readonly relayNonce: string;
  readonly extensionKey: string;
  readonly relayKey: string;
}

export interface SessionKey {
  readonly key: Uint8Array;
  readonly transcript: HandshakeTranscript;
  /** The stored pending-code key this session proved, once found. */
  readonly codeKey?: string;
}

export type PairingResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: string; readonly exhausted: boolean };

/** `HMAC(token, context | role | endpoint | peer nonce | own nonce)`. */
export function pairingProof(
  token: string,
  role: "relay" | "extension",
  port: number,
  ownNonce: string,
  peerNonce: string,
): string {
  return hmacBase64url(token, [
    `${PAIRING_CONTEXT}|${role}|${pairingEndpoint(port)}|${peerNonce}|${ownNonce}`,
  ]);
}

/** The key a code exchange runs under: HMAC(code material, transcript | ecdh secret). */
export function pairingSessionKey(
  material: string,
  secret: Uint8Array,
  transcript: HandshakeTranscript,
): Uint8Array {
  const text = `${PAIRING_CONTEXT}|session|${pairingEndpoint(transcript.port)}|${transcript.extensionNonce}|${transcript.relayNonce}|${transcript.extensionKey}|${transcript.relayKey}|`;
  return new Uint8Array(hmac(Buffer.from(material, "utf8"), [text, secret]));
}

export function sessionProof(key: Uint8Array, role: "relay" | "extension"): string {
  return hmacBase64url(key, [`${PAIRING_CONTEXT}|proof|${role}`]);
}

/** The token masked for the extension: 32 bytes XOR HMAC(session, "wrap"). */
export function wrapToken(key: Uint8Array, token: string): string {
  const mask = hmac(key, [`${PAIRING_CONTEXT}|wrap`]);
  const bytes = Buffer.from(token, "base64url");
  return base64url(new Uint8Array(bytes.map((byte, index) => byte ^ (mask[index] ?? 0))));
}

export function unwrapToken(key: Uint8Array, wrapped: unknown): string | undefined {
  if (typeof wrapped !== "string") return undefined;
  const bytes = Buffer.from(wrapped, "base64url");
  if (bytes.length !== 32) return undefined;
  const mask = hmac(key, [`${PAIRING_CONTEXT}|wrap`]);
  return base64url(new Uint8Array(bytes.map((byte, index) => byte ^ (mask[index] ?? 0))));
}

export function isSessionKeyFor(
  transcript: HandshakeTranscript,
  secret: Uint8Array,
  session: SessionKey,
): boolean {
  return session.transcript.extensionKey === transcript.extensionKey;
}

export { ecdhExchange, randomNonce, secretsEqual };

export class PairingAuthority {
  constructor(
    private readonly store: PairingStore,
    private readonly context = PAIRING_CONTEXT,
  ) {}

  get file(): string {
    return this.store.path;
  }

  /** Mints a single-use code for the person to type into the extension. */
  mint(ttlMs = PAIRING_CODE_TTL_MS): { code: string; formatted: string; expiresAt: string } {
    const code = newPairingCode(randomBytes);
    const now = Date.now();
    const key = pairingCodeKey(code, this.context);
    this.store.update((state) => ({
      ...state,
      failures: 0,
      pendingCodes: [
        ...state.pendingCodes.slice(
          Math.max(0, state.pendingCodes.length - (MAX_PENDING_CODES - 1)),
        ),
        { key, createdAt: now, expiresAt: now + ttlMs },
      ],
    }));
    return {
      code,
      formatted: formatPairingCode(code),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
  }

  hasPendingCodes(): boolean {
    return this.store.prune().pendingCodes.length > 0;
  }

  /** Drops every pending code; the next pairing needs a fresh one. */
  clearPendingCodes(): void {
    this.store.update((state) => ({ ...state, pendingCodes: [], failures: 0 }));
  }

  tokenFor(profileId: string): string | undefined {
    const record = this.store.read().browsers[profileId];
    return record && validToken(record.token) ? record.token : undefined;
  }

  /** Remembers who a browser is, so the UI can name it and revocation can address it. */
  record(profileId: string, token: string, profile: { name?: string; profileName?: string }): void {
    const now = new Date().toISOString();
    this.store.update((state) => ({
      ...state,
      failures: 0,
      browsers: {
        ...state.browsers,
        [profileId]: {
          token,
          pairedAt: state.browsers[profileId]?.pairedAt ?? now,
          lastSeenAt: now,
          ...(profile.name ? { name: profile.name.slice(0, 64) } : {}),
          ...(profile.profileName ? { profileName: profile.profileName.slice(0, 64) } : {}),
        },
      },
    }));
  }

  confirmToken(profileId: string, token: string): boolean {
    const state = this.store.read();
    const existing = state.browsers[profileId];
    if (!existing || !validToken(existing.token) || !secretsEqual(existing.token, token)) {
      return false;
    }
    this.store.update((current) => ({
      ...current,
      browsers: {
        ...current.browsers,
        [profileId]: { ...existing, lastSeenAt: new Date().toISOString() },
      },
    }));
    return true;
  }

  /** Deletes a browser's token. Its live socket is closed by the relay, not here. */
  revoke(profileId: string): boolean {
    const state = this.store.read();
    if (!(profileId in state.browsers)) return false;
    this.store.update((current) => {
      const browsers = { ...current.browsers };
      delete browsers[profileId];
      return { ...current, browsers };
    });
    return true;
  }

  list(): ReadonlyArray<{
    profileId: string;
    name?: string;
    profileName?: string;
    pairedAt: string;
    lastSeenAt?: string;
  }> {
    return Object.entries(this.store.read().browsers).map(([profileId, record]) => ({
      profileId,
      pairedAt: record.pairedAt,
      ...(record.name ? { name: record.name } : {}),
      ...(record.profileName ? { profileName: record.profileName } : {}),
      ...(record.lastSeenAt ? { lastSeenAt: record.lastSeenAt } : {}),
    }));
  }

  /**
   * Finds which pending code a session proof belongs to, in one pass over every
   * live code. Comparing each candidate in constant time keeps the answer from
   * widening with the number of tries.
   */
  matchPendingCode(
    secret: Uint8Array,
    transcript: HandshakeTranscript,
    proof: unknown,
  ): SessionKey | undefined {
    for (const entry of this.store.prune().pendingCodes) {
      const key = pairingSessionKey(entry.key, secret, transcript);
      if (secretsEqual(sessionProof(key, "extension"), proof)) {
        return { key, transcript, codeKey: entry.key };
      }
    }
    return undefined;
  }

  /** Uses up the code a session proved, then issues the browser's token. */
  exchange(
    codeKey: string,
    profileId: string,
    profile: { name?: string; profileName?: string },
  ): PairingResult {
    const state = this.store.read();
    if (!state.pendingCodes.some((entry) => entry.key === codeKey)) {
      return { ok: false, reason: "That code was already used or has expired.", exhausted: false };
    }
    const token = base64url(randomBytes(32));
    this.store.update((current) => ({
      ...current,
      pendingCodes: current.pendingCodes.filter((entry) => entry.key !== codeKey),
      failures: 0,
    }));
    this.record(profileId, token, profile);
    return { ok: true, token };
  }

  /** Counts a wrong code; at the limit every pending code is discarded. */
  recordFailure(): { readonly exhausted: boolean; readonly remaining: number } {
    const state = this.store.prune();
    const failures = state.failures + 1;
    const exhausted = failures >= MAX_PAIRING_FAILURES;
    const next: PairingState = exhausted
      ? { ...state, failures: 0, pendingCodes: [] }
      : { ...state, failures };
    this.store.update(() => next);
    return { exhausted, remaining: Math.max(0, MAX_PAIRING_FAILURES - failures) };
  }

  codeKeyFor(code: unknown): string | undefined {
    const normalized = normalizePairingCode(code);
    return normalized === undefined ? undefined : pairingCodeKey(normalized, this.context);
  }
}
