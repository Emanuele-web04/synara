// FILE: remotePairing.ts
// Purpose: Pure pairing-code helpers shared by the Connections settings and the
//          `synara remote code` CLI: the link a phone scans, the root fingerprint
//          groups both screens compare, and the requests still waiting for the owner.
// Layer: Shared remote-access logic
// Exports: remotePairingLink, fingerprintGroups, pendingApprovals, PendingApproval

import type {
  RemoteAccessResult,
  RemotePairingDevice,
  RemotePairingStatus,
} from "@synara/contracts";

type RemoteHostState = Extract<RemoteAccessResult, { kind: "host-state" }>;

/** A short-lived invitation, never an account credential or an authorization grant. */
export function remotePairingLink(
  authority: string | undefined,
  invitation: { code: string; rootFingerprint: string; expiresAt: string },
): string | null {
  if (!authority) return null;
  try {
    const account = new URL(authority);
    if (
      account.protocol !== "https:" ||
      account.username ||
      account.password ||
      account.search ||
      account.hash ||
      !["", "/", "/api/v1"].includes(account.pathname)
    )
      return null;
    const payload = new URLSearchParams({
      v: "1",
      account: account.origin,
      code: invitation.code,
      fingerprint: invitation.rootFingerprint,
      expires: invitation.expiresAt,
    });
    return `synara://connect#${payload}`;
  } catch {
    return null;
  }
}

/** A root fingerprint split into eight-character groups for side-by-side comparison. */
export function fingerprintGroups(
  value: string,
): readonly { readonly offset: number; readonly text: string }[] {
  const groups: { offset: number; text: string }[] = [];
  for (let offset = 0; offset < value.length; offset += 8)
    groups.push({ offset, text: value.slice(offset, offset + 8) });
  return groups;
}

/** Requests from devices that still need a manual owner approval (no account grant). */
export type PendingApproval = RemotePairingStatus & { readonly pendingDevice: RemotePairingDevice };

export function pendingApprovals(
  state: RemoteHostState | null,
  now: number,
): readonly PendingApproval[] {
  return (
    state?.invitations.filter(
      (entry): entry is PendingApproval =>
        !entry.revoked &&
        !entry.approved &&
        entry.pendingDevice !== null &&
        Date.parse(entry.expiresAt) > now,
    ) ?? []
  );
}
