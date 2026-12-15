// FILE: auth/installIdentity.ts
// Purpose: The stable, non-secret name of the desktop installation a request
//          reached, used to scope the browser session cookie to one app.
// Layer: Server auth (pure helper; env read at call time so tests can stub it).

import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";

/**
 * A short, stable label for this desktop app ("synara", "beta", "canary",
 * "cua", "remote", "dev"), or null when no shell named itself.
 *
 * The desktop app picks an ephemeral loopback port on every launch, and
 * cookies are keyed by host, not port, so the session cookie is named by the
 * install rather than the port: one name per app that survives restarts, and
 * still one name per app so Stable, Beta and Canary — which all serve from
 * 127.0.0.1 — can never present each other's session token. The bundle id is
 * the shell's own identity (`SYNARA_DESKTOP_BUNDLE_ID`); its last label is
 * the flavor.
 */
export function desktopInstallName(
  bundleId: string | null | undefined = process.env[SYNARA_DESKTOP_BUNDLE_ID_ENV],
): string | null {
  const flavor = bundleId?.trim().toLowerCase().split(".").pop() ?? "";
  return /^[a-z0-9][a-z0-9_-]{0,31}$/u.test(flavor) ? flavor : null;
}
