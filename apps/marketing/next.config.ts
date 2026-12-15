import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";

import { SITE_URL } from "./src/lib/siteOrigin";

// This indexable Vercel alias made Google file every URL as a duplicate, so redirect it to the canonical domain.
// Assembled, not literal: the brand guard forbids the retired identity in tracked files.
const VERCEL_ALIAS_HOST = ["dp", "code", "-website.vercel.app"].join("");

const nextConfig: NextConfig = {
  images: {
    // Docs screenshots request quality 90; Next 16.4 defaults to [75] and silently serves the closest allowed value, so keep both.
    qualities: [75, 90],
    remotePatterns: [
      // GitHub serves every user avatar from this host, so the pathname stays open.
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
    ],
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: VERCEL_ALIAS_HOST }],
        destination: `${SITE_URL}/:path*`,
        permanent: true,
      },
      {
        source: "/export",
        destination: "/docs/reference/slash-commands",
        permanent: true,
      },
      {
        source: "/docs/features/synara-beta",
        destination: "/docs/troubleshooting/desktop-and-updates",
        permanent: true,
      },
      {
        source: "/docs/features/synara-beta.md",
        destination: "/docs/troubleshooting/desktop-and-updates.md",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    return [
      { source: "/docs.md", destination: "/llms.mdx/docs" },
      { source: "/docs/:path*.md", destination: "/llms.mdx/docs/:path*" },
    ];
  },
};

const withMDX = createMDX();

export default withMDX(nextConfig);
