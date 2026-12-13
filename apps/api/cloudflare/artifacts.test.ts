import { describe, expect, it, vi } from "vitest";
import viewer from "./artifacts";
import { ARTIFACT_SITE_ORIGIN } from "../src/artifactSite";

const id = "32de0e0a-c0f6-4064-99ec-5fe2ff1f5a94";
const url = `${ARTIFACT_SITE_ORIGIN}/a/${id}`;

function fixture(answer = () => Response.json({ title: "Report", html: "<button>Open</button>" })) {
  const fetch = vi.fn(async (_input: RequestInfo | URL) => answer());
  const limit = vi.fn(async (_options: { key: string }) => ({ success: true }));
  const env = { ACCOUNT: { fetch }, VIEWS: { limit } };
  return { fetch, limit, serve: (request: Request) => viewer.fetch(request, env) };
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
});
