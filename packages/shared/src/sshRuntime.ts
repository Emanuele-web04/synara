// FILE: sshRuntime.ts
// Purpose: Names and locates the self-contained runtime that a desktop copies to an
//          SSH host: the official Node 24 binary plus the packed CLI with native dependencies.
// Layer: Shared release/runtime contract (release script and desktop server agree on it)
// Exports: SSH_RUNTIME_ARCHES, SshRuntimeArch, sshRuntimeArch, sshRuntimeAssetName,
//          sshRuntimeReleaseUrl, SSH_RUNTIME_MAX_BYTES

export const SSH_RUNTIME_PLATFORMS = ["linux", "darwin"] as const;
export type SshRuntimePlatform = (typeof SSH_RUNTIME_PLATFORMS)[number];

export const SSH_RUNTIME_ARCHES = ["x64", "arm64"] as const;
export type SshRuntimeArch = (typeof SSH_RUNTIME_ARCHES)[number];

/** Upper bound for a downloaded or uploaded runtime archive. */
export const SSH_RUNTIME_MAX_BYTES = 512 * 1024 * 1024;

const RELEASE_REPOSITORY = "Emanuele-web04/synara";

/** Map `uname -m` to a runtime architecture, or undefined when none is published. */
export function sshRuntimeArch(machine: string): SshRuntimeArch | undefined {
  switch (machine.trim()) {
    case "x86_64":
    case "amd64":
      return "x64";
    case "aarch64":
    case "arm64":
      return "arm64";
    default:
      return undefined;
  }
}

export function sshRuntimeAssetName(
  version: string,
  arch: SshRuntimeArch,
  platform: SshRuntimePlatform,
): string {
  return `synara-ssh-runtime-${version}-${platform}-${arch}.tar.gz`;
}

/** The GitHub release that shipped this desktop version carries its runtime and checksum. */
export function sshRuntimeReleaseUrl(version: string, assetName: string): string {
  return `https://github.com/${RELEASE_REPOSITORY}/releases/download/v${version}/${assetName}`;
}
