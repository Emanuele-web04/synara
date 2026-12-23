import { ThreadId } from "@synara/contracts";
import { PINNED_SITES_BETA_FEATURE } from "@synara/shared/betaFeatures";
import {
  PINNED_SITE_SCOPE_PREFIX,
  pinnedSiteForUrl,
  type PinnedSiteId,
} from "@synara/shared/browserSession";
import type { AppSettings } from "./appSettings";
import { isBetaFeatureOn } from "./betaFeatures";
import { readExecutionContext } from "./lib/hosts/executionContext";

export function pinnedSitesAvailable(): boolean {
  return (
    isBetaFeatureOn(PINNED_SITES_BETA_FEATURE) &&
    typeof window !== "undefined" &&
    Boolean(window.desktopBridge?.browser) &&
    !readExecutionContext()?.remote
  );
}

const NO_SITES: readonly PinnedSiteId[] = [];

export function activePinnedSiteIds(settings: Pick<AppSettings, "pinnedSites" | "pinnedSiteIds">) {
  return settings.pinnedSites && pinnedSitesAvailable() ? settings.pinnedSiteIds : NO_SITES;
}

export function pinnedSiteScope(id: PinnedSiteId): ThreadId {
  return ThreadId.makeUnsafe(PINNED_SITE_SCOPE_PREFIX + id);
}

export function pinnedSiteLink(href: string) {
  const url = URL.parse(href);
  if (!url) return;
  // Respect a registered loopback server's actual protocol and port before
  // upgrading plain HTTP links to a registered HTTPS app.
  let id = pinnedSiteForUrl(url);
  if (!id && url.protocol === "http:") {
    url.protocol = "https:";
    id = pinnedSiteForUrl(url);
  }
  if (id) return { id, href: url.href };
}

// The shell owns navigation. Plain anchors, link chips and terminal links share the
// same decision. Explicit external opens (including OAuth) bypass it.
let opener: ((id: PinnedSiteId, href: string) => boolean) | undefined;

export function openPinnedSiteLink(href: string): boolean {
  if (!opener) return false;
  const link = pinnedSiteLink(href);
  return link ? opener(link.id, link.href) : false;
}

export function registerPinnedSiteLinks(
  ids: readonly PinnedSiteId[],
  open: (id: PinnedSiteId, href: string) => void,
) {
  const openSelected = (id: PinnedSiteId, href: string) => {
    if (!ids.includes(id)) return false;
    open(id, href);
    return true;
  };
  opener = openSelected;
  const handleClick = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    )
      return;
    const anchor = event.target.closest<HTMLAnchorElement>("a[href]:not([download])");
    if (anchor && openPinnedSiteLink(anchor.href)) event.preventDefault();
  };
  document.addEventListener("click", handleClick);
  return () => {
    document.removeEventListener("click", handleClick);
    if (opener === openSelected) opener = undefined;
  };
}
