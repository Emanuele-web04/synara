// FILE: engineManifest.ts
// Purpose: The pinned Hex helper build Synara's dictation ships with, per platform.
// Layer: Vendored speech engine distribution
// Exports: HEX_ENGINE_VERSION, HEX_ENGINE_ARTIFACTS, findHexEngineArtifact

/**
 * Pinned helper release. Hex publishes the app and the helper in the same
 * signed artifact; `sha256` verifies the published download. When that
 * download is an archive, `executableSha256` verifies the unpacked binary
 * before Synara runs or ships it. Bump all three together, in a dedicated change.
 */
export const HEX_ENGINE_VERSION = "3.6.1";

export const HEX_ENGINE_RELEASE_BASE_URL = "https://anoma.ly/release/hex/files";

export interface HexEngineArtifact {
  /** `${platform}-${arch}` */
  readonly target: string;
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
  /** SHA-256 of the executable after unpacking; defaults to `sha256` for bare binaries. */
  readonly executableSha256?: string;
  /** Name the executable gets on disk inside the bundle. */
  readonly fileName: string;
}

/**
 * Figures come from Hex 3.6.1's stable release manifest
 * (`https://anoma.ly/release/hex/desktop/stable.json`), which is also where the
 * download URLs point. An unsupported target means dictation falls back to
 * cloud transcription instead of shipping an unverified binary.
 */
export const HEX_ENGINE_ARTIFACTS: readonly HexEngineArtifact[] = [
  {
    target: "darwin-arm64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/adc9d77c584cfe8bd7e5898b991640a1051160d0559d6d3cb776ef55b0dd4331/Hex.zip`,
    size: 41_610_646,
    sha256: "adc9d77c584cfe8bd7e5898b991640a1051160d0559d6d3cb776ef55b0dd4331",
    executableSha256: "bbaf0804fbd7aea8906775a01e24d88e47e0594a0d15d81519b0c8a2f2c64635",
    fileName: "Hex.zip",
  },
  {
    target: "linux-x64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/e0bd0e0806a1d644ac412c62795f12af441688d219904131957c23d5996ad41b/hex`,
    size: 123_621_984,
    sha256: "e0bd0e0806a1d644ac412c62795f12af441688d219904131957c23d5996ad41b",
    fileName: "hex",
  },
  {
    target: "linux-arm64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/b45da3ffec8e9e303627efec02133bc1a3da5f83a00dd6176f19a16f78a97fb2/hex`,
    size: 108_893_896,
    sha256: "b45da3ffec8e9e303627efec02133bc1a3da5f83a00dd6176f19a16f78a97fb2",
    fileName: "hex",
  },
  {
    target: "win32-x64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/f90e4092f45333ec9f06a1a4589a6428073167a44ad38ec9bee94555207a4238/hex.exe`,
    size: 112_178_104,
    sha256: "f90e4092f45333ec9f06a1a4589a6428073167a44ad38ec9bee94555207a4238",
    fileName: "hex.exe",
  },
  {
    target: "win32-arm64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/0c97ef1da6e95a5a2157c6b8ae20099a099d52786019c6a23c2af6dda613cda5/hex.exe`,
    size: 88_802_232,
    sha256: "0c97ef1da6e95a5a2157c6b8ae20099d52786019c6a23c2af6dda613cda5",
    fileName: "hex.exe",
  },
] as const;

/** The pinned artifact for the host running this code, if Synara builds one for it. */
export function findHexEngineArtifact(
  platform: string = process.platform,
  arch: string = process.arch,
): HexEngineArtifact | null {
  return HEX_ENGINE_ARTIFACTS.find((artifact) => artifact.target === `${platform}-${arch}`) ?? null;
}
