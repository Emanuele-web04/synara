// FILE: releases.ts
// Purpose: Fetches the latest GitHub release and maps its assets to a per-platform
//          download map (macOS arm64/x64, Windows, Linux x64/arm64) for /install.
// Layer: Server utility
// Depends on: GitHub Releases API, optional GITHUB_TOKEN, shared asset mapping
// Note: The repo was renamed from its previous identity to synara. We hit the
//       canonical "synara" slug
//       directly so we don't depend on the API following GitHub's 301 redirect.

import "server-only";

import {
  mapReleaseAssets,
  mergeMirrorReleaseDownloads,
  parseReleaseDownloadsSnapshot,
  RELEASE_DOWNLOADS_MANIFEST_URL,
  type GitHubReleaseAssets,
  type ReleaseDownloads,
} from "@synara/shared/releaseDownloads";
import storedLatestReleaseDownloads from "@/data/latest-release-downloads.json";

const REPO = "Emanuele-web04/synara";
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const MIRROR_MANIFEST_URL =
  process.env.SYNARA_RELEASE_DOWNLOADS_MANIFEST_URL?.trim() || RELEASE_DOWNLOADS_MANIFEST_URL;
const REVALIDATE_SECONDS = 300;
const MIRROR_FETCH_TIMEOUT_MS = 4_000;

export const RELEASES_URL = `https://github.com/${REPO}/releases`;

export type { ReleaseDownloads };

const STORED_FALLBACK: unknown = storedLatestReleaseDownloads;

// Last-resort fallback: the public release listing is better than a broken href.
const FALLBACK: ReleaseDownloads = {
  version: null,
  releasesUrl: RELEASES_URL,
  mac: { arm64: RELEASES_URL, x64: RELEASES_URL },
  windows: RELEASES_URL,
  linux: { x64: RELEASES_URL, arm64: RELEASES_URL },
};

// Uses the checked-in snapshot before the generic releases page so installer
// links remain direct even when GitHub's API blocks the production server.
function getFallbackDownloads(): ReleaseDownloads {
  return parseReleaseDownloadsSnapshot(STORED_FALLBACK) ?? FALLBACK;
}

async function fetchGitHubReleaseDownloads(): Promise<ReleaseDownloads | null> {
  try {
    const headers: HeadersInit = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }

    const response = await fetch(LATEST_RELEASE_API_URL, {
      headers,
      // Keep fresh releases quick to appear on /install while bounding API traffic.
      next: { revalidate: REVALIDATE_SECONDS },
    });

    if (!response.ok) return null;

    return mapReleaseAssets((await response.json()) as GitHubReleaseAssets, RELEASES_URL);
  } catch {
    return null;
  }
}

async function fetchMirrorReleaseDownloads(): Promise<ReleaseDownloads | null> {
  try {
    const response = await fetch(MIRROR_MANIFEST_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(MIRROR_FETCH_TIMEOUT_MS),
      next: { revalidate: REVALIDATE_SECONDS },
    });

    if (!response.ok) return null;

    return parseReleaseDownloadsSnapshot(await response.json());
  } catch {
    return null;
  }
}

export async function getReleaseDownloads(): Promise<ReleaseDownloads> {
  if (process.env.VISUAL_TEST === "1") return getFallbackDownloads();

  const [github, mirror] = await Promise.all([
    fetchGitHubReleaseDownloads(),
    fetchMirrorReleaseDownloads(),
  ]);

  return mergeMirrorReleaseDownloads(github, mirror, getFallbackDownloads());
}
