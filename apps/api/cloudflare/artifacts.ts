import { ARTIFACT_SITE_ORIGIN } from "../src/artifactSite";
import { publicArtifactResponse } from "../src/artifactPage";

// No account credentials or caller-selected destination cross this boundary.
// A public request can only read an eligible snapshot by its random UUID.
type ViewerEnv = {
  ACCOUNT: Pick<Fetcher, "fetch">;
  VIEWS: Pick<RateLimit, "limit">;
};

const missing = (status = 404) =>
  new Response(null, {
    status,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
  });

export default {
  async fetch(request: Request, env: ViewerEnv) {
    const url = new URL(request.url);
    const id = /^\/a\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(
      url.pathname,
    )?.[1];
    if (
      url.origin !== ARTIFACT_SITE_ORIGIN ||
      !id ||
      (request.method !== "GET" && request.method !== "HEAD")
    )
      return missing();

    try {
      const ip = request.headers.get("cf-connecting-ip");
      if (!(await env.VIEWS.limit({ key: ip ?? "unknown" })).success) return missing(429);
      const response = await env.ACCOUNT.fetch(
        new Request(`https://api.trysynara.com/api/v1/a/${id}`, {
          redirect: "manual",
          headers: ip ? { "cf-connecting-ip": ip } : {},
        }),
      );
      if (response.status === 404 || response.status === 429) return missing(response.status);
      if (
        response.status !== 200 ||
        response.headers.get("Content-Type")?.split(";")[0] !== "application/json"
      )
        return missing(503);
      const { title, html } = await response.json<{ title?: unknown; html?: unknown }>();
      if (typeof title !== "string" || typeof html !== "string") return missing(503);
      const page = publicArtifactResponse({ title, html });
      return request.method === "HEAD" ? new Response(null, { headers: page.headers }) : page;
    } catch {
      return missing(503);
    }
  },
} satisfies ExportedHandler<ViewerEnv>;
