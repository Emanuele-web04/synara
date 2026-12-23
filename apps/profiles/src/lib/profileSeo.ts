import {
  sanitizeSocialLinks,
  SOCIAL_LINK_PLATFORMS,
  socialProfileUrl,
} from "@synara/shared/socialLinks";
import { handleFromParam } from "./handleParam";
import type { PublicProfile } from "./publicProfile";

// The apex redirects to www, and a canonical URL must not redirect.
export const PUBLIC_ORIGIN = process.env.PROFILES_PUBLIC_ORIGIN ?? "https://www.trysynara.com";

export function profileUrl(handle: string): string {
  return new URL(`/@${handle}`, PUBLIC_ORIGIN).href;
}

type JsonLdProfile = Pick<
  PublicProfile,
  "handle" | "displayName" | "avatarUrl" | "createdAt" | "socialLinks"
>;

export function profileJsonLd(profile: JsonLdProfile): string {
  const url = profileUrl(profile.handle);
  const usernames = sanitizeSocialLinks(profile.socialLinks);
  const sameAs = SOCIAL_LINK_PLATFORMS.flatMap((platform) => {
    const username = usernames[platform];
    return username ? [socialProfileUrl(platform, username)] : [];
  });
  const data = {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    url,
    dateCreated: profile.createdAt,
    mainEntity: {
      "@type": "Person",
      name: profile.displayName,
      alternateName: `@${profile.handle}`,
      identifier: profile.handle,
      url,
      ...(profile.avatarUrl?.startsWith("https://") ? { image: profile.avatarUrl } : {}),
      ...(sameAs.length > 0 ? { sameAs } : {}),
    },
  };
  // Display names are user input: an unescaped "</script>" would end the tag and run as HTML.
  return JSON.stringify(data).replaceAll("<", "\\u003c");
}

export function profilesSitemapXml(handles: readonly string[]): string {
  const entries = handles
    .filter((handle) => handleFromParam(`@${handle}`) === handle)
    .map((handle) => `  <url><loc>${profileUrl(handle)}</loc></url>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}
