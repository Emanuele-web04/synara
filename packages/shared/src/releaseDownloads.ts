// FILE: releaseDownloads.ts
// Purpose: Maps a GitHub release's assets to the per-platform installer URLs used
//          by the marketing download page and its release snapshot.
// Layer: Pure shared module (no React, no server-only imports)

export interface ReleaseAsset {
  readonly name?: string;
  readonly browser_download_url?: string;
}

export interface GitHubReleaseAssets {
  readonly tag_name?: string;
  readonly html_url?: string;
  readonly assets?: ReadonlyArray<ReleaseAsset>;
}

export interface ReleaseDownloads {
  /** Tag for the latest release (for example "v1.5.1"), or null when unknown. */
  readonly version: string | null;
  /** Release page; used as the per-asset fallback target. */
  readonly releasesUrl: string;
  readonly mac: { readonly arm64: string; readonly x64: string };
  readonly windows: string;
  readonly linux: { readonly x64: string; readonly arm64: string };
}

/**
 * Asset-name patterns per target. Linux AppImages are named by architecture
 * (`Synara-<version>-x86_64.AppImage`, `Synara-<version>-arm64.AppImage`), so the
 * Intel pattern must not match the ARM build or vice versa.
 */
export const RELEASE_ASSET_PATTERNS = {
  macArm64: /arm64\.dmg$/i,
  macX64: /x64\.dmg$/i,
  windows: /\.exe$/i,
  linuxX64: /x86_64\.AppImage$/i,
  linuxArm64: /arm64\.AppImage$/i,
} as const;

export const RELEASE_DOWNLOADS_MIRROR_BASE_URL = "https://downloads.trysynara.com";
export const RELEASE_DOWNLOADS_MANIFEST_PATH = "releases/latest.json";
export const RELEASE_DOWNLOADS_MANIFEST_URL = `${RELEASE_DOWNLOADS_MIRROR_BASE_URL}/${RELEASE_DOWNLOADS_MANIFEST_PATH}`;

const RELEASE_ASSET_PATTERN_LIST = Object.values(RELEASE_ASSET_PATTERNS);
const SAFE_RELEASE_TAG_PATTERN = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function isInstallerAssetName(name: string): boolean {
  return RELEASE_ASSET_PATTERN_LIST.some((pattern) => pattern.test(name));
}

/** Download targets are rendered as hrefs, so only absolute HTTPS URLs pass. */
function isSafeDownloadUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export function buildMirrorAssetUrl(
  mirrorBaseUrl: string,
  tag: string,
  assetName: string,
): string | null {
  if (!isSafeDownloadUrl(mirrorBaseUrl) || !SAFE_RELEASE_TAG_PATTERN.test(tag)) {
    return null;
  }
  const normalizedBase = mirrorBaseUrl.replace(/\/+$/, "");
  return `${normalizedBase}/releases/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
}

export function buildMirrorReleaseDownloads(
  release: GitHubReleaseAssets,
  mirrorBaseUrl: string,
  fallbackUrl: string,
): ReleaseDownloads {
  const tag = release.tag_name;
  const assets = release.assets ?? [];
  const releasesUrl = isSafeDownloadUrl(release.html_url) ? release.html_url : fallbackUrl;
  const urlFor = (pattern: RegExp): string => {
    const match = assets.find((asset) => asset.name && pattern.test(asset.name));
    if (!match?.name || !tag) return releasesUrl;
    return buildMirrorAssetUrl(mirrorBaseUrl, tag, match.name) ?? releasesUrl;
  };

  return {
    version: tag ?? null,
    releasesUrl,
    mac: {
      arm64: urlFor(RELEASE_ASSET_PATTERNS.macArm64),
      x64: urlFor(RELEASE_ASSET_PATTERNS.macX64),
    },
    windows: urlFor(RELEASE_ASSET_PATTERNS.windows),
    linux: {
      x64: urlFor(RELEASE_ASSET_PATTERNS.linuxX64),
      arm64: urlFor(RELEASE_ASSET_PATTERNS.linuxArm64),
    },
  };
}

/**
 * Prefers the R2 mirror when it matches the latest GitHub release version (or when
 * GitHub is unavailable), while falling back immediately to GitHub during the brief
 * post-release mirror upload window so newly published versions are never delayed.
 */
export function mergeMirrorReleaseDownloads(
  github: ReleaseDownloads | null,
  mirror: ReleaseDownloads | null,
  fallback: ReleaseDownloads,
): ReleaseDownloads {
  if (github && mirror && github.version !== null && mirror.version === github.version) {
    const pick = (mirrorUrl: string, githubUrl: string): string =>
      mirrorUrl !== mirror.releasesUrl ? mirrorUrl : githubUrl;
    return {
      version: github.version,
      releasesUrl: github.releasesUrl,
      mac: {
        arm64: pick(mirror.mac.arm64, github.mac.arm64),
        x64: pick(mirror.mac.x64, github.mac.x64),
      },
      windows: pick(mirror.windows, github.windows),
      linux: {
        x64: pick(mirror.linux.x64, github.linux.x64),
        arm64: pick(mirror.linux.arm64, github.linux.arm64),
      },
    };
  }
  if (github) return github;
  if (mirror) return mirror;
  return fallback;
}

export function mapReleaseAssets(
  release: GitHubReleaseAssets,
  fallbackUrl: string,
): ReleaseDownloads {
  const assets = release.assets ?? [];
  const releasesUrl = isSafeDownloadUrl(release.html_url) ? release.html_url : fallbackUrl;
  // First asset whose name matches wins; the release page is the fallback.
  const urlFor = (pattern: RegExp): string => {
    const match = assets.find(
      (asset) =>
        asset.name && pattern.test(asset.name) && isSafeDownloadUrl(asset.browser_download_url),
    );
    return match?.browser_download_url ?? releasesUrl;
  };

  return {
    version: release.tag_name ?? null,
    releasesUrl,
    mac: {
      arm64: urlFor(RELEASE_ASSET_PATTERNS.macArm64),
      x64: urlFor(RELEASE_ASSET_PATTERNS.macX64),
    },
    windows: urlFor(RELEASE_ASSET_PATTERNS.windows),
    linux: {
      x64: urlFor(RELEASE_ASSET_PATTERNS.linuxX64),
      arm64: urlFor(RELEASE_ASSET_PATTERNS.linuxArm64),
    },
  };
}

/**
 * Narrows a stored offline snapshot. Older snapshots stored `linux` as a single
 * URL string and predate the arm64 build; those are rejected rather than
 * rendered as an install page with a missing architecture link.
 */
export function parseReleaseDownloadsSnapshot(value: unknown): ReleaseDownloads | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<Omit<ReleaseDownloads, "linux">> & {
    linux?: Partial<ReleaseDownloads["linux"]> | null;
  };
  const { version, releasesUrl, windows } = candidate;
  const macArm64 = candidate.mac?.arm64;
  const macX64 = candidate.mac?.x64;
  const linuxX64 = candidate.linux?.x64;
  const linuxArm64 = candidate.linux?.arm64;
  if (
    typeof version !== "string" ||
    version.length === 0 ||
    !isSafeDownloadUrl(releasesUrl) ||
    !isSafeDownloadUrl(macArm64) ||
    !isSafeDownloadUrl(macX64) ||
    !isSafeDownloadUrl(windows) ||
    !isSafeDownloadUrl(linuxX64) ||
    !isSafeDownloadUrl(linuxArm64)
  ) {
    return null;
  }
  return {
    version,
    releasesUrl,
    mac: { arm64: macArm64, x64: macX64 },
    windows,
    linux: { x64: linuxX64, arm64: linuxArm64 },
  };
}
