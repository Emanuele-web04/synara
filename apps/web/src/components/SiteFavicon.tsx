import { type ReactNode, useEffect, useState } from "react";

import { GlobeIcon } from "~/lib/icons";
import {
  extractHostname,
  probeSiteFavicon,
  resolveSiteFaviconUrl,
  siteFaviconStatusCache,
} from "~/lib/siteFavicon";
import { cn } from "~/lib/utils";

export interface SiteFaviconProps {
  readonly url: string;
  readonly size?: number | undefined;
  readonly className?: string | undefined;
  readonly fallback?: ReactNode;
}

export const SiteFavicon = function SiteFavicon({
  url,
  size,
  className,
  fallback,
}: SiteFaviconProps) {
  const host = extractHostname(url) ?? (url.includes(".") ? url : null);
  const faviconSrc = host ? resolveSiteFaviconUrl(host) : null;

  // Keyed by src so a host change derives back to pending in the same render and the probe effect never sets state synchronously.
  const [probe, setProbe] = useState<{ src: string; status: "ok" | "fail" } | null>(() => {
    if (!faviconSrc) return null;
    const cached = siteFaviconStatusCache.get(faviconSrc);
    return cached === undefined ? null : { src: faviconSrc, status: cached };
  });
  const status: "ok" | "fail" | null = !faviconSrc
    ? "fail"
    : probe !== null && probe.src === faviconSrc
      ? probe.status
      : null;

  // Probe with Image() via the shared de-duped helper so Electron and file origins behave like the visible img.
  useEffect(() => {
    if (!faviconSrc) {
      return;
    }
    let cancelled = false;
    void probeSiteFavicon(faviconSrc).then((result) => {
      if (!cancelled) setProbe({ src: faviconSrc, status: result });
    });
    return () => {
      cancelled = true;
    };
  }, [faviconSrc]);

  const sizeStyle = size === undefined ? undefined : { width: `${size}px`, height: `${size}px` };

  if (status === "ok" && faviconSrc) {
    return (
      <img
        src={faviconSrc}
        alt=""
        aria-hidden="true"
        className={cn("shrink-0 rounded-[2px] object-contain", className)}
        style={sizeStyle}
        onError={() => {
          siteFaviconStatusCache.set(faviconSrc, "fail");
          setProbe({ src: faviconSrc, status: "fail" });
        }}
      />
    );
  }

  return fallback ?? <GlobeIcon aria-hidden="true" className={className} style={sizeStyle} />;
};
