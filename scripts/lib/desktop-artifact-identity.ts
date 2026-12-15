import {
  synaraDesktopIdentity,
  type SynaraPackagedDesktopFlavor,
} from "@synara/shared/desktopIdentity";

export function createDesktopArtifactIdentity(input: {
  readonly platform: "mac" | "linux" | "win";
  readonly flavor: SynaraPackagedDesktopFlavor;
}) {
  // Stable's NSIS GUID survives bundle ID changes, so an experimental installer must not reuse it; Remote has its own.
  if (input.platform === "win" && !["production", "remote"].includes(input.flavor)) {
    throw new Error("Isolated desktop flavors are currently supported on macOS and Linux only.");
  }
  const identity = synaraDesktopIdentity(input.flavor);
  const suffix = input.flavor === "production" ? "" : `-${input.flavor}`;
  return {
    identity,
    packageMetadata: {
      name: `synara-desktop${suffix}`,
      productName: identity.displayName,
      synaraDesktopFlavor: input.flavor,
      // Electron takes Wayland app_id and X11 WM_CLASS from desktopName; pin it to the desktop-entry name so GNOME matches the window.
      ...(input.platform === "linux"
        ? { desktopName: `${identity.userDataDirectoryName}.desktop` }
        : {}),
    },
    buildConfig: {
      appId: identity.bundleId,
      productName: identity.displayName,
      artifactName: `${identity.displayName.replaceAll(" ", "-")}-\${version}-\${arch}.\${ext}`,
      ...(input.flavor !== "production"
        ? { protocols: [{ name: identity.displayName, schemes: [identity.scheme] }] }
        : {}),
    },
    releaseDirectoryName: `release${suffix}`,
  };
}
