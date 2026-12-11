import { describe, expect, it } from "vitest";
import type { RemoteAccessResult } from "@synara/contracts";

import { fingerprintGroups, pendingApprovals, remotePairingLink } from "./remotePairing";

type RemoteHostState = Extract<RemoteAccessResult, { kind: "host-state" }>;

describe("remotePairingLink", () => {
  const invitation = {
    code: "ABCD-2345",
    rootFingerprint: "f1e2d3c4",
    expiresAt: "2026-12-11T12:09:00.000Z",
  };

  it("encodes the fields the phone scanner reads, using only the account origin", () => {
    expect(remotePairingLink("https://api.example.com/api/v1", invitation)).toBe(
      "synara://connect#v=1&account=https%3A%2F%2Fapi.example.com&code=ABCD-2345&fingerprint=f1e2d3c4&expires=2026-12-11T12%3A09%3A00.000Z",
    );
  });

  it.each([
    undefined,
    "http://api.example.com",
    "https://user:secret@api.example.com",
    "https://api.example.com/other",
    "https://api.example.com/?next=x",
    "not a url",
  ])("refuses an account authority that is not a plain HTTPS origin (%s)", (authority) => {
    expect(remotePairingLink(authority, invitation)).toBeNull();
  });
});

describe("pendingApprovals", () => {
  const now = Date.parse("2026-10-06T12:00:00Z");
  const pendingDevice = { deviceJkt: "jkt", label: "MacBook", publicKey: {} };
  const state = {
    kind: "host-state",
    devices: [],
    rootExpiresAt: null,
    rootNeedsRepair: false,
    invitations: [
      {
        inviteId: "a",
        expiresAt: "2026-10-06T12:05:00Z",
        approved: false,
        revoked: false,
        pendingDevice,
      },
      {
        inviteId: "b",
        expiresAt: "2026-10-06T11:59:00Z",
        approved: false,
        revoked: false,
        pendingDevice,
      },
      {
        inviteId: "c",
        expiresAt: "2026-10-06T12:05:00Z",
        approved: true,
        revoked: false,
        pendingDevice,
      },
      {
        inviteId: "d",
        expiresAt: "2026-10-06T12:05:00Z",
        approved: false,
        revoked: false,
        pendingDevice: null,
      },
    ],
  } as unknown as RemoteHostState;

  it("keeps only live requests that still need the owner", () => {
    expect(pendingApprovals(state, now).map((entry) => entry.inviteId)).toEqual(["a"]);
    expect(pendingApprovals(null, now)).toEqual([]);
  });
});

it("splits a root fingerprint into comparable groups", () => {
  const groups = fingerprintGroups(`${"a".repeat(60)}bcde`);
  expect(groups).toHaveLength(8);
  expect(groups.at(-1)).toEqual({ offset: 56, text: "aaaabcde" });
});
