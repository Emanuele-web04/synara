// FILE: engineManifest.ts
// Purpose: The pinned Hex helper build Synara's dictation ships with, per platform.
// Layer: Vendored speech engine distribution
// Exports: HEX_ENGINE_VERSION, HEX_ENGINE_ARTIFACTS, findHexEngineArtifact

/**
 * Pinned helper release. Hex publishes the app and the helper in the same
 * signed artifact; `sha256` verifies the published download. When that
 * download is an archive, `executableSha256` verifies the unpacked binary
 * before Synara runs or ships it. Update the artifact and notices checksums together.
 */
export const HEX_ENGINE_VERSION = "3.8.1";
export const HEX_ENGINE_NOTICES_SHA256 =
  "aa46d537105200f01c4da49a775ad33d18e6db7af18fc4f5b92840953cbebc75";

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
 * Figures pin Hex 3.8.1's content-addressed release artifacts. An unsupported
 * target ships without a bundled helper rather than shipping an unverified binary.
 */
export const HEX_ENGINE_ARTIFACTS: readonly HexEngineArtifact[] = [
  {
    target: "darwin-arm64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/dc6046879d69053b1766a3e4dd67eaa85726104b294eae6ef82be9555740a648/Hex.zip`,
    size: 45_254_970,
    sha256: "dc6046879d69053b1766a3e4dd67eaa85726104b294eae6ef82be9555740a648",
    executableSha256: "8ba4f8682552d7d6261ccf4f9dd08b995e76e771e7ac122522ce02be7204e796",
    fileName: "Hex.zip",
  },
  {
    target: "linux-x64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/95f8b500691be908c9e501f2ba20cc875debd729abd9f74bab2aa457cb2cc7e5/hex`,
    size: 138_463_968,
    sha256: "95f8b500691be908c9e501f2ba20cc875debd729abd9f74bab2aa457cb2cc7e5",
    fileName: "hex",
  },
  {
    target: "linux-arm64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/60733e20d879cfe44ada96ee476768c6061d27dc683183b7efb361104a32c792/hex`,
    size: 121_175_688,
    sha256: "60733e20d879cfe44ada96ee476768c6061d27dc683183b7efb361104a32c792",
    fileName: "hex",
  },
  {
    target: "win32-x64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/dcfac5e5398d33fd76aa79f3a5a11a1bd777ff235cd90aa2d28587403234b3a0/hex.exe`,
    size: 123_918_776,
    sha256: "dcfac5e5398d33fd76aa79f3a5a11a1bd777ff235cd90aa2d28587403234b3a0",
    fileName: "hex.exe",
  },
  {
    target: "win32-arm64",
    url: `${HEX_ENGINE_RELEASE_BASE_URL}/79f060885fbb157d33f486ac922d203a5cca5e88876697adc7b07eaf8f9e33d0/hex.exe`,
    size: 97_746_872,
    sha256: "79f060885fbb157d33f486ac922d203a5cca5e88876697adc7b07eaf8f9e33d0",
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
