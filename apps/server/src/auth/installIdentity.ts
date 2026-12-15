import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";

export function desktopInstallName(
  bundleId: string | null | undefined = process.env[SYNARA_DESKTOP_BUNDLE_ID_ENV],
): string | null {
  const flavor = bundleId?.trim().toLowerCase().split(".").pop() ?? "";
  return /^[a-z0-9][a-z0-9_-]{0,31}$/u.test(flavor) ? flavor : null;
}
