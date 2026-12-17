import "server-only";

import { unstable_cache } from "next/cache";
import { countInstallerDownloads } from "@synara/shared/installerDownloads";

export { countInstallerDownloads } from "@synara/shared/installerDownloads";

import storedInstallerDownloads from "@/data/installer-downloads.json";

const RELEASES_API_URL = "https://api.github.com/repos/Emanuele-web04/synara/releases?per_page=100";

// The visual baselines were captured with this count; it must not follow the daily snapshot or every refresh would invalidate them.
const VISUAL_TEST_INSTALLER_COUNT = 11_990;

export function getStoredInstallerCount(): number | null {
  if (process.env.VISUAL_TEST === "1") return VISUAL_TEST_INSTALLER_COUNT;
  return storedInstallerDownloads.count > 0 ? storedInstallerDownloads.count : null;
}

const INSTALLER_COUNT_CACHE_TTL_SECONDS = 24 * 60 * 60;

async function fetchLiveInstallerCount(): Promise<number> {
  const headers: HeadersInit = {
    Accept: "application/vnd.github+json",
  };

  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  // The releases payload (~3 MB) is over Next's 2 MB data-cache entry limit, so next.revalidate would silently never cache;
  // cache the computed count instead.
  const response = await fetch(RELEASES_API_URL, {
    headers,
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`GitHub releases request failed with status ${response.status}`);
  }

  const releases: unknown = await response.json();
  const count = countInstallerDownloads(releases);

  if (count <= 0) {
    throw new Error("GitHub releases reported no installer downloads");
  }
  return count;
}

// unstable_cache does not memoize a rejected call, so an outage retries on the next request instead of pinning the fallback.
const fetchCachedInstallerCount = unstable_cache(
  fetchLiveInstallerCount,
  ["synara-installer-count"],
  {
    revalidate: INSTALLER_COUNT_CACHE_TTL_SECONDS,
  },
);

export async function getInstallerCount(): Promise<number | null> {
  if (process.env.VISUAL_TEST === "1") return getStoredInstallerCount();

  try {
    return await fetchCachedInstallerCount();
  } catch {
    return getStoredInstallerCount();
  }
}
