import { SPONSORS, type Sponsor } from "@/data/sponsors";
import { GITHUB_SPONSORS_URL } from "@/lib/seo";

export type SponsorGroup = {
  id: string;
  title: string;
  sponsors: Sponsor[];
};

function partitionByRecognition(sponsors: readonly Sponsor[]) {
  return {
    top: sponsors.filter((sponsor) => sponsor.top),
    rest: sponsors.filter((sponsor) => !sponsor.top),
  };
}

export function orderedSponsors(sponsors: readonly Sponsor[] = SPONSORS): Sponsor[] {
  const { top, rest } = partitionByRecognition(sponsors);
  return [...top, ...rest];
}

export function monthlyTierCheckoutUrl(amount: number) {
  return `${GITHUB_SPONSORS_URL}?frequency=recurring&amount=${amount}`;
}

export const ONE_TIME_CHECKOUT_URL = `${GITHUB_SPONSORS_URL}?frequency=one-time`;

export function sponsorMetaLabel(sponsor: Sponsor) {
  const parts: string[] = [];
  if (sponsor.name.trim().toLowerCase() !== sponsor.login.trim().toLowerCase()) {
    parts.push(`@${sponsor.login}`);
  }
  if (sponsor.since) {
    parts.push(`since ${sponsor.since}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function sponsorLink(sponsor: Sponsor) {
  return sponsor.websiteUrl ?? `https://github.com/${sponsor.login}`;
}

export function groupSponsors(sponsors: readonly Sponsor[] = SPONSORS): SponsorGroup[] {
  const { top, rest } = partitionByRecognition(sponsors);

  const groups: SponsorGroup[] = [
    { id: "top-donors", title: "Top donors", sponsors: top },
    { id: "donors", title: "Donors", sponsors: rest },
  ];

  return groups.filter((group) => group.sponsors.length > 0);
}
