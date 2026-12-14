import { ARTIFACT_MAX_HTML_BYTES } from "@synara/contracts/artifactLimits";
import { isArtifactObjectKey, verifyArtifactHtml } from "../src/artifactObject";
import { publicArtifactResponse } from "../src/artifactPage";
import { ARTIFACT_SITE_ORIGIN } from "../src/artifactSite";

type ViewerBucket = {
  head(key: string): Promise<Pick<R2Object, "size"> | null>;
  get(key: string): Promise<Pick<R2ObjectBody, "size" | "arrayBuffer"> | null>;
};

// No account credentials or caller-selected destination cross this boundary.
// A public request can only read an eligible snapshot by its random UUID.
type ViewerEnv = {
  ACCOUNT: Pick<Fetcher, "fetch">;
  ARTIFACTS?: ViewerBucket;
  VIEWS: Pick<RateLimit, "limit">;
};

const missing = (status = 404) =>
  new Response(null, {
    status,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
  });

async function readObjectHtml(bucket: ViewerBucket, key: string, head: boolean) {
  try {
    if (head) {
      const object = await bucket.head(key);
      return object && object.size <= ARTIFACT_MAX_HTML_BYTES ? "" : null;
    }
    const object = await bucket.get(key);
    if (!object || object.size > ARTIFACT_MAX_HTML_BYTES) return null;
    const html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      await object.arrayBuffer(),
    );
    return (await verifyArtifactHtml(key, html)) ? html : null;
  } catch {
    // When the account still supplies a Postgres copy, let it cover an R2 failure.
    return null;
  }
}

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
      const headers = new Headers();
      if (ip) headers.set("cf-connecting-ip", ip);
      if (env.ARTIFACTS) headers.set("x-synara-artifact-format", "r2-v1");
      const response = await env.ACCOUNT.fetch(
        new Request(`https://api.trysynara.com/api/v1/a/${id}`, {
          redirect: "manual",
          headers,
        }),
      );
      if (response.status === 404 || response.status === 429) return missing(response.status);
      if (
        response.status !== 200 ||
        response.headers.get("Content-Type")?.split(";")[0] !== "application/json"
      )
        return missing(503);
      const { title, html, objectKey } = await response.json<{
        title?: unknown;
        html?: unknown;
        objectKey?: unknown;
      }>();
      if (typeof title !== "string") return missing(503);
      const head = request.method === "HEAD";
      const r2Html =
        env.ARTIFACTS && isArtifactObjectKey(objectKey, id)
          ? await readObjectHtml(env.ARTIFACTS, objectKey, head)
          : null;
      const snapshot = r2Html ?? (typeof html === "string" ? html : null);
      if (snapshot === null) return missing(503);
      const page = publicArtifactResponse({ title, html: head ? "" : snapshot });
      return head ? new Response(null, { headers: page.headers }) : page;
    } catch {
      return missing(503);
    }
  },
} satisfies ExportedHandler<ViewerEnv>;
