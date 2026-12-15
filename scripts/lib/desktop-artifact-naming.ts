export type DesktopArtifactPlatform = "linux" | "mac" | "win";
export type DesktopArtifactArch = "arm64" | "x64" | "universal";

/** electron-builder names AppImage payloads with the native x86_64 alias for Intel; other targets keep the matrix spelling. */
export function payloadArchLabel(
  platform: DesktopArtifactPlatform,
  arch: DesktopArtifactArch,
): string {
  if (platform === "linux") return arch === "x64" ? "x86_64" : arch;
  return arch;
}

export function stagedUpdaterManifestSource(platform: DesktopArtifactPlatform): string {
  if (platform === "mac") return "latest-mac.yml";
  if (platform === "linux") return "latest-linux.yml";
  return "latest.yml";
}

/** electron-builder already suffixes non-x64 Linux manifests, but macOS writes latest-mac.yml for any arch, so Intel is retargeted. */
export function stagedUpdaterManifestName(
  platform: DesktopArtifactPlatform,
  arch: DesktopArtifactArch,
): string {
  if (platform === "mac" && arch !== "arm64") return `latest-mac-${arch}.yml`;
  if (platform === "linux" && arch !== "x64") return `latest-linux-${arch}.yml`;
  return stagedUpdaterManifestSource(platform);
}

export function retargetStagedEntry(
  entry: string,
  platform: DesktopArtifactPlatform,
  arch: DesktopArtifactArch,
): string {
  return entry === stagedUpdaterManifestSource(platform)
    ? stagedUpdaterManifestName(platform, arch)
    : entry;
}
