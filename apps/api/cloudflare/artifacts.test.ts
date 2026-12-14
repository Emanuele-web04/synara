import { ARTIFACT_MAX_HTML_BYTES } from "@synara/contracts/artifactLimits";
import { describe, expect, it, vi } from "vitest";
import { artifactObjectKey } from "../src/artifactObject";
import { ARTIFACT_SITE_ORIGIN } from "../src/artifactSite";
import viewer from "./artifacts";

const id = "32de0e0a-c0f6-4064-99ec-5fe2ff1f5a94";
const url = `${ARTIFACT_SITE_ORIGIN}/a/${id}`;
type ViewerBucket = NonNullable<Parameters<typeof viewer.fetch>[1]["ARTIFACTS"]>;

function fixture(
  answer = () => Response.json({ title: "Report", html: "<button>Open</button>" }),
  artifacts?: ViewerBucket,
) {
  const fetch = vi.fn(async (_input: RequestInfo | URL) => answer());
  const limit = vi.fn(async (_options: { key: string }) => ({ success: true }));
  const env = { ACCOUNT: { fetch }, VIEWS: { limit }, ...(artifacts && { ARTIFACTS: artifacts }) };
  return { fetch, limit, serve: (request: Request) => viewer.fetch(request, env) };
}

function bucketFixture(html: string) {
  const bytes = new TextEncoder().encode(html);
  const arrayBuffer = vi.fn(async () => new Uint8Array(bytes).buffer);
  const object = { size: bytes.byteLength, arrayBuffer };
  return {
    object,
    arrayBuffer,
    get: vi.fn<ViewerBucket["get"]>(async () => object),
    head: vi.fn<ViewerBucket["head"]>(async () => object),
  };
}

describe("artifact viewer", () => {
  it("only requests the selected snapshot, without copying credentials, query strings or upstream headers", async () => {
    const { serve, fetch, limit } = fixture(() =>
      Response.json(
        { title: "Report", html: "<button>Open</button>" },
        { headers: { "set-cookie": "bad=1" } },
      ),
    );
    const page = await serve(
      new Request(url + "?private=1", {
        headers: {
          cookie: "session=test",
          authorization: "Bearer test",
          "cf-connecting-ip": "192.0.2.1",
          "x-forwarded-for": "192.0.2.2",
          "x-synara-artifact-format": "r2-v1",
        },
      }),
    );
    expect(limit).toHaveBeenCalledWith({ key: "192.0.2.1" });
    const request = fetch.mock.calls[0]![0] as Request;
    expect(request.url).toBe(`https://api.trysynara.com/api/v1/a/${id}`);
    expect(request.redirect).toBe("manual");
    expect(Object.fromEntries(request.headers)).toEqual({ "cf-connecting-ip": "192.0.2.1" });
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBeNull();
    expect(page.headers.get("cache-control")).toContain("no-store");
    expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    expect(await page.text()).toContain("&lt;button&gt;Open");
    const head = await serve(new Request(url, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
  });
  it("refuses other origins, paths, writes and over-budget requests before any API read", async () => {
    const { serve, fetch, limit } = fixture();
    for (const request of [
      new Request(url.replace("artifacts.", "api.")),
      new Request(url + "a"),
      new Request(url.replace("/a/", "/s/")),
      new Request(url, { method: "PUT" }),
      new Request(url, { method: "DELETE" }),
    ]) {
      expect((await serve(request)).status).toBe(404);
    }
    limit.mockResolvedValueOnce({ success: false });
    expect((await serve(new Request(url))).status).toBe(429);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([404, 429, 302, 500, 200])(
    "does not render a raw upstream response (%d)",
    async (status) => {
      const { serve } = fixture(() => new Response("internal error", { status }));
      const page = await serve(new Request(url));
      expect(page.status).toBe(status === 404 || status === 429 ? status : 503);
      expect(await page.text()).toBe("");
      expect(page.headers.get("cache-control")).toContain("no-store");
    },
  );

  it("requests and verifies the private object, and uses only metadata for HEAD", async () => {
    const html = "<button>R2 café</button>";
    const objectKey = await artifactObjectKey(id, html);
    const bucket = bucketFixture(html);
    const { serve, fetch } = fixture(
      () => Response.json({ title: "Report", objectKey, html: "<p>Postgres copy</p>" }),
      bucket,
    );
    const page = await serve(
      new Request(url, { headers: { "x-synara-artifact-format": "client-selected" } }),
    );
    const accountRequest = fetch.mock.calls[0]![0] as Request;
    expect(Object.fromEntries(accountRequest.headers)).toEqual({
      "x-synara-artifact-format": "r2-v1",
    });
    expect(bucket.get).toHaveBeenCalledExactlyOnceWith(objectKey);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    const text = await page.text();
    expect(text).toContain("&lt;button&gt;R2 café");
    expect(text).not.toContain("Postgres copy");
    expect(text).not.toContain(objectKey);

    const head = await serve(new Request(url, { method: "HEAD" }));
    expect(bucket.head).toHaveBeenCalledExactlyOnceWith(objectKey);
    expect(bucket.get).toHaveBeenCalledTimes(1);
    expect(bucket.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect(Object.fromEntries(head.headers)).toEqual(Object.fromEntries(page.headers));
  });

  it("serves legacy views and checks entitlement or revocation before contacting R2", async () => {
    const html = "<button>Postgres</button>";
    const bucket = bucketFixture(html);
    const { serve, fetch } = fixture(() => Response.json({ title: "Report", html }), bucket);
    const page = await serve(new Request(url));
    expect(await page.text()).toContain("&lt;button&gt;Postgres");

    const payload = { objectKey: await artifactObjectKey(id, html) };
    fetch.mockResolvedValueOnce(Response.json(payload, { status: 404 }));
    expect((await serve(new Request(url))).status).toBe(404);

    fetch.mockResolvedValueOnce(Response.json(payload, { status: 429 }));
    expect((await serve(new Request(url, { method: "HEAD" }))).status).toBe(429);
    expect(bucket.get).not.toHaveBeenCalled();
    expect(bucket.head).not.toHaveBeenCalled();
  });

  it("rejects malformed or cross-publication keys without requesting them", async () => {
    const html = "<p>Other publication</p>";
    const bucket = bucketFixture(html);
    const otherKey = await artifactObjectKey("94a4f858-151a-4675-9acc-bcba909e221d", html);
    const { serve, fetch } = fixture(
      () => Response.json({ title: "Report", objectKey: otherKey }),
      bucket,
    );
    expect((await serve(new Request(url))).status).toBe(503);

    fetch.mockResolvedValueOnce(Response.json({ title: "Report", objectKey: "../latest" }));
    expect((await serve(new Request(url, { method: "HEAD" }))).status).toBe(503);
    expect(bucket.get).not.toHaveBeenCalled();
    expect(bucket.head).not.toHaveBeenCalled();
  });

  it.each(["missing", "oversized", "corrupt", "unavailable"] as const)(
    "uses the account copy for a %s object when available and otherwise fails closed",
    async (failure) => {
      const html = "<p>Postgres</p>";
      const objectKey = await artifactObjectKey(id, html);
      const bucket = bucketFixture("<p>Wrong object body</p>");
      switch (failure) {
        case "missing":
          bucket.get.mockResolvedValue(null);
          break;
        case "oversized":
          bucket.get.mockResolvedValue({ ...bucket.object, size: ARTIFACT_MAX_HTML_BYTES + 1 });
          break;
        case "unavailable":
          bucket.get.mockRejectedValue(new Error("R2 private error"));
          break;
      }
      const { serve, fetch } = fixture(
        () => Response.json({ title: "Report", objectKey, html }),
        bucket,
      );
      const shadow = await serve(new Request(url));
      expect(shadow.status).toBe(200);
      expect(await shadow.text()).toContain("&lt;p&gt;Postgres");
      fetch.mockResolvedValueOnce(Response.json({ title: "Report", objectKey }));
      const page = await serve(new Request(url));
      expect(page.status).toBe(503);
      expect(await page.text()).toBe("");
      expect(page.headers.get("cache-control")).toBe("no-store");
      expect(bucket.arrayBuffer).toHaveBeenCalledTimes(failure === "corrupt" ? 2 : 0);
    },
  );
});
