// FILE: browserExtension/pairing.test.ts
// Purpose: The pairing authority on its own: codes are normalized, single-use,
//          effort-limited and never stored in the clear; tokens are proof-checked
//          and revoked.
// Layer: Desktop browser extension relay

import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { base64url, randomBytes } from "./crypto.ts";
import {
  PairingAuthority,
  pairingProof,
  pairingSessionKey,
  sessionProof,
  unwrapToken,
  wrapToken,
} from "./pairing.ts";
import { PairingStore } from "./store.ts";
import { PAIRING_CONTEXT, formatPairingCode, normalizePairingCode } from "./wire.ts";

const directories: string[] = [];

function authority(): { pairing: PairingAuthority; file: string } {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-pairing-"));
  directories.push(directory);
  const file = Path.join(directory, "pairing.json");
  return { pairing: new PairingAuthority(new PairingStore(file)), file };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    FS.rmSync(directory, { recursive: true, force: true });
});

describe("pairing codes", () => {
  it("normalizes what a person types into canonical Crockford form", () => {
    expect(normalizePairingCode("abcd-efgh")).toBe("ABCDEFGH");
    expect(normalizePairingCode("oiL1 2345")).toBe("01112345");
    expect(normalizePairingCode("ABCDEFGU")).toBeUndefined();
    expect(normalizePairingCode("short")).toBeUndefined();
    expect(normalizePairingCode(12)).toBeUndefined();
    expect(formatPairingCode("ABCDEFGH")).toBe("ABCD-EFGH");
  });

  it("mints a code it never stores in the clear", () => {
    const { pairing, file } = authority();
    const minted = pairing.mint();
    expect(minted.formatted).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    const raw = FS.readFileSync(file, "utf8");
    expect(raw).not.toContain(minted.code);
    expect(raw).not.toContain(minted.formatted);
    expect(pairing.hasPendingCodes()).toBe(true);
  });

  it("spends a code exactly once", () => {
    const { pairing } = authority();
    const minted = pairing.mint();
    const secret = new Uint8Array(32).fill(7);
    const transcript = {
      port: 19_999,
      extensionNonce: "extension-nonce-value-32-bytes-a",
      relayNonce: "relay-nonce-value-32-bytes-aaaa",
      extensionKey: "extension-key",
      relayKey: "relay-key",
    };
    const key = pairingSessionKey(pairing.codeKeyFor(minted.code) ?? "", secret, transcript);
    const matched = pairing.matchPendingCode(secret, transcript, sessionProof(key, "extension"));
    expect(matched?.codeKey).toBeDefined();
    const issued = pairing.exchange(matched?.codeKey ?? "", "profile-1", { profileName: "Work" });
    expect(issued.ok).toBe(true);
    expect(pairing.hasPendingCodes()).toBe(false);
    const again = pairing.exchange(matched?.codeKey ?? "", "profile-2", {});
    expect(again.ok).toBe(false);
  });

  it("discards every pending code after five wrong tries", () => {
    const { pairing } = authority();
    pairing.mint();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(pairing.recordFailure().exhausted).toBe(false);
    }
    expect(pairing.recordFailure().exhausted).toBe(true);
    expect(pairing.hasPendingCodes()).toBe(false);
  });
});

describe("tokens", () => {
  it("proves a token with role-separated HMACs over fresh nonces", () => {
    const token = base64url(randomBytes(32));
    const relay = pairingProof(token, "relay", 19_999, "relay-nonce", "extension-nonce");
    const extension = pairingProof(token, "extension", 19_999, "extension-nonce", "relay-nonce");
    expect(relay).not.toBe(extension);
    expect(pairingProof(token, "relay", 20_000, "relay-nonce", "extension-nonce")).not.toBe(relay);
    expect(
      pairingProof(base64url(randomBytes(32)), "relay", 19_999, "relay-nonce", "extension-nonce"),
    ).not.toBe(relay);
  });

  it("wraps the token under the session key only", () => {
    const session = new Uint8Array(32).fill(3);
    const token = base64url(randomBytes(32));
    const wrapped = wrapToken(session, token);
    expect(unwrapToken(session, wrapped)).toBe(token);
    expect(unwrapToken(new Uint8Array(32).fill(4), wrapped)).not.toBe(token);
  });

  it("forgets a revoked browser", () => {
    const { pairing } = authority();
    const token = base64url(randomBytes(32));
    pairing.record("profile-1", token, { name: "Chrome" });
    expect(pairing.tokenFor("profile-1")).toBe(token);
    expect(pairing.revoke("profile-1")).toBe(true);
    expect(pairing.tokenFor("profile-1")).toBeUndefined();
    expect(pairing.revoke("profile-1")).toBe(false);
  });

  it("confirms only the current pairing for a profile", () => {
    const { pairing, file } = authority();
    const profileId = "test-profile";
    const previousToken = base64url(randomBytes(32));
    const currentToken = base64url(randomBytes(32));
    pairing.record(profileId, previousToken, {});
    expect(pairing.confirmToken(profileId, previousToken)).toBe(true);

    pairing.revoke(profileId);
    const restarted = new PairingAuthority(new PairingStore(file));
    expect(restarted.confirmToken(profileId, previousToken)).toBe(false);
    expect(restarted.list()).toEqual([]);

    restarted.record(profileId, currentToken, {});
    expect(restarted.confirmToken(profileId, previousToken)).toBe(false);
    expect(restarted.confirmToken(profileId, currentToken)).toBe(true);
  });
});

describe("pairing context", () => {
  it("is Synara's own, so a browse token can never be replayed here", () => {
    expect(PAIRING_CONTEXT).toBe("synara-browser-pairing-v1");
  });
});
