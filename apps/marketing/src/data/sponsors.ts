// List only public GitHub sponsors and never store contribution amounts, which GitHub does not publish.

export type Sponsor = {
  login: string;
  name: string;
  avatarUrl: string;
  top?: boolean;
  since?: string;
  websiteUrl?: string;
  logoUrl?: string;
};

export const SPONSORS: readonly Sponsor[] = [
  {
    login: "sandeshapparala",
    name: "Sandesh Apparala",
    avatarUrl: "https://avatars.githubusercontent.com/u/138796263?v=4",
    since: "Aug 4, 2026",
  },
  {
    login: "aristotl-dylan",
    name: "aristotl-dylan",
    avatarUrl: "https://avatars.githubusercontent.com/u/247120692?v=4",
    top: true,
    since: "Aug 3, 2026",
  },
  {
    login: "lassejlv",
    name: "Lasse",
    avatarUrl: "https://avatars.githubusercontent.com/u/77295879?v=4",
    since: "Aug 3, 2026",
    websiteUrl: "https://lassejlv.dk",
  },
  {
    login: "Howardedu",
    name: "Howardedu",
    avatarUrl: "https://avatars.githubusercontent.com/u/99465200?v=4",
    top: true,
    since: "Aug 3, 2026",
  },
  {
    login: "m-vts",
    name: "m-vts",
    avatarUrl: "https://avatars.githubusercontent.com/u/43476645?v=4",
    top: true,
    since: "Aug 2, 2026",
  },
];
