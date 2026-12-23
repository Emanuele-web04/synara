import { profilesSitemapXml } from "../../lib/profileSeo";
import { fetchPublicHandles } from "../../lib/publicProfile";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return new Response(profilesSitemapXml(await fetchPublicHandles()), {
      headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" },
    });
  } catch {
    // An empty sitemap would tell crawlers that every profile is gone.
    return new Response("Sitemap temporarily unavailable", {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "3600" },
    });
  }
}
