import type { NextConfig } from "next";

// Production proxies only the DOCUMENT via the marketing rewrite, so PROFILES_ASSET_PREFIX routes /_next assets back here;
// in dev the project owns the domain and the prefix stays unset.
const assetPrefix = process.env.PROFILES_ASSET_PREFIX;
const nextConfig: NextConfig = {
  poweredByHeader: false,
  ...(assetPrefix ? { assetPrefix } : {}),
};

export default nextConfig;
