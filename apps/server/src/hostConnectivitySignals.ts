let remoteAccessGranted: (() => void) | undefined;
let hostAuthorizationNudge: (() => void) | undefined;

export function registerRemoteAccessGrantedWake(wake: (() => void) | undefined): void {
  remoteAccessGranted = wake;
}

/** A billing read reported remote access as granted. Never throws. */
export function noteRemoteAccessGranted(): void {
  try {
    remoteAccessGranted?.();
  } catch {
    // Billing reads must not fail because connectivity is unavailable.
  }
}

export function registerHostAuthorizationNudge(nudge: () => void): () => void {
  hostAuthorizationNudge = nudge;
  return () => {
    if (hostAuthorizationNudge === nudge) hostAuthorizationNudge = undefined;
  };
}

/**
 * This app revoked a device: check host authorization now, so the host applies
 * the tombstone and confirms delivery without waiting for an idle poll. Never throws.
 */
export function nudgeHostAuthorization(): void {
  try {
    hostAuthorizationNudge?.();
  } catch {
    // Revocation already succeeded at the account service.
  }
}
