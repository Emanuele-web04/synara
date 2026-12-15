import type { AccountProfileSocialLinks } from "@synara/contracts";
import {
  normalizeSocialUsername,
  SOCIAL_LINK_PLATFORMS,
  type SocialLinkPlatform,
  type SocialLinks,
} from "@synara/shared/socialLinks";

export function seedSocialLinkDrafts(
  links: AccountProfileSocialLinks | null | undefined,
): Record<SocialLinkPlatform, string> {
  return Object.fromEntries(
    SOCIAL_LINK_PLATFORMS.map((platform) => [platform, links?.[platform] ?? ""]),
  ) as Record<SocialLinkPlatform, string>;
}

export function parseSocialLinkDrafts(drafts: Record<SocialLinkPlatform, string>): {
  usernames: SocialLinks;
  invalid: SocialLinkPlatform[];
} {
  const usernames: SocialLinks = {};
  const invalid: SocialLinkPlatform[] = [];
  for (const platform of SOCIAL_LINK_PLATFORMS) {
    const text = drafts[platform].trim();
    if (text.length === 0) continue;
    const username = normalizeSocialUsername(platform, text);
    if (username === null) {
      invalid.push(platform);
    } else {
      usernames[platform] = username;
    }
  }
  return { usernames, invalid };
}
