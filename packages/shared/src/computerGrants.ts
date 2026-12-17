import type {
  ComputerBuildSignature,
  ComputerPermission,
  DesktopAppSnapPermissionKind,
  DesktopAppSnapState,
} from "@synara/contracts";

export const COMPUTER_PERMISSIONS: readonly ComputerPermission[] = [
  "accessibility",
  "screenRecording",
  "inputMonitoring",
];

/** Alias kept because the desktop shell and web settings import the AppSnap vocabulary directly; drop it when they move. */
export const COMPUTER_PERMISSION_KINDS: readonly DesktopAppSnapPermissionKind[] =
  COMPUTER_PERMISSIONS;

export function missingComputerAppSnapPermissions(
  state: Pick<
    DesktopAppSnapState,
    "accessibilityPermission" | "screenRecordingPermission" | "inputMonitoringPermission"
  >,
): readonly ComputerPermission[] {
  const grants = {
    accessibility: state.accessibilityPermission,
    screenRecording: state.screenRecordingPermission,
    inputMonitoring: state.inputMonitoringPermission,
  };
  return COMPUTER_PERMISSIONS.filter((permission) => grants[permission] !== "granted");
}

export const COMPUTER_BLOCKING_PERMISSIONS: readonly ComputerPermission[] = [
  "accessibility",
  "inputMonitoring",
];

export function computerGrantsBlockControl(permissions: readonly ComputerPermission[]): boolean {
  return COMPUTER_BLOCKING_PERMISSIONS.some((permission) => permissions.includes(permission));
}

export const COMPUTER_PERMISSION_LABELS: Readonly<Record<ComputerPermission, string>> = {
  accessibility: "Accessibility",
  screenRecording: "Screen Recording",
  inputMonitoring: "Input Monitoring",
};

/** `tccutil` files Screen Recording as `ScreenCapture`, not its label; the macOS backend resets stale rows with the same names. */
export const TCC_SERVICE_NAMES: Readonly<Record<ComputerPermission, string>> = {
  accessibility: "Accessibility",
  screenRecording: "ScreenCapture",
  inputMonitoring: "ListenEvent",
};

export function sortComputerPermissions(
  permissions: readonly ComputerPermission[],
): readonly ComputerPermission[] {
  return COMPUTER_PERMISSIONS.filter((permission) => permissions.includes(permission));
}

export function listComputerPermissions(permissions: readonly ComputerPermission[]): string {
  const labels = sortComputerPermissions(permissions).map(
    (permission) => COMPUTER_PERMISSION_LABELS[permission],
  );
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0]!;
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/**
 * macOS pins an ad-hoc grant to the binary's cdhash, so a rebuild silently invalidates it; Developer ID survives, so withhold there.
 * Without the responsible bundle id, omit the tccutil sentence rather than reset another Synara's grants.
 */
export function computerStaleGrantAdvice(
  permissions: readonly ComputerPermission[],
  buildSignature: ComputerBuildSignature,
  bundleId?: string | undefined,
): string | null {
  if (buildSignature !== "adhoc") return null;
  const sorted = sortComputerPermissions(permissions);
  if (sorted.length === 0) return null;
  const base =
    "This is a locally built copy of Synara, so macOS may already list it with the switch on from " +
    "an earlier build. Remove this app from the permission list, add the current build again, " +
    "then fully quit and reopen it.";
  const responsibleBundleId = bundleId?.trim();
  if (!responsibleBundleId) return base;
  const commands = sorted
    .map((permission) => `tccutil reset ${TCC_SERVICE_NAMES[permission]} ${responsibleBundleId}`)
    .join(", then ");
  return `${base} To clear only this app's old grant, run \`${commands}\` in Terminal and grant access again.`;
}

export function computerPermissionSetupMessage(
  permissions: readonly ComputerPermission[],
  buildSignature: ComputerBuildSignature,
  bundleId?: string | undefined,
): string {
  const labels = listComputerPermissions(permissions);
  const base =
    labels.length > 0
      ? `Synara needs ${labels} to control this Mac. Turn Synara on in System Settings › Privacy & Security › ${labels}, then try again.`
      : "Synara needs a macOS privacy permission to control this Mac. Grant it in System Settings › Privacy & Security, then try again.";
  const advice = computerStaleGrantAdvice(permissions, buildSignature, bundleId);
  return advice ? `${base} ${advice}` : base;
}
