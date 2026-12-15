import Script from "next/script";

/** @vercel/analytics only reports from a Vercel deployment; the token switch works on Workers and stays off in dev, tests and VISUAL_TEST. */
export function WebAnalytics() {
  const token = process.env.CLOUDFLARE_ANALYTICS_TOKEN;
  if (!token || process.env.VISUAL_TEST === "1") return null;

  return (
    <Script
      // afterInteractive: analytics must never sit on the critical path of a performance-gated page.
      strategy="afterInteractive"
      src="https://static.cloudflareinsights.com/beacon.min.js"
      data-cf-beacon={JSON.stringify({ token })}
    />
  );
}
