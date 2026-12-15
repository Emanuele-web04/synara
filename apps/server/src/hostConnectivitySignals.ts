let remoteAccessGranted: (() => void) | undefined;
let hostAuthorizationNudge: (() => void) | undefined;

export function registerRemoteAccessGrantedWake(wake: (() => void) | undefined): void {
  remoteAccessGranted = wake;
}

export function noteRemoteAccessGranted(): void {
  try {
    remoteAccessGranted?.();
  } catch {}
}

export function registerHostAuthorizationNudge(nudge: () => void): () => void {
  hostAuthorizationNudge = nudge;
  return () => {
    if (hostAuthorizationNudge === nudge) hostAuthorizationNudge = undefined;
  };
}

export function nudgeHostAuthorization(): void {
  try {
    hostAuthorizationNudge?.();
  } catch {}
}
