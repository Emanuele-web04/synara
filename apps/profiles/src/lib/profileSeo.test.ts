import { afterEach, describe, expect, it, vi } from "vitest";
import { profileJsonLd, profilesSitemapXml } from "./profileSeo";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));

const profile = {
  handle: "ada",
  displayName: "Ada",
  avatarUrl: "https://avatars.example.com/ada.png",
  createdAt: "2026-09-01T00:00:00.000Z",
  socialLinks: { github: "ada" },
};

describe("profileJsonLd", () => {
  it("describes the person behind the canonical profile URL", () => {
    expect(JSON.parse(profileJsonLd(profile))).toMatchObject({
      "@type": "ProfilePage",
      url: "https://www.trysynara.com/@ada",
      mainEntity: {
        "@type": "Person",
        name: "Ada",
        alternateName: "@ada",
        image: "https://avatars.example.com/ada.png",
        sameAs: ["https://github.com/ada"],
      },
    });
  });

  it("keeps a hostile display name inside the script tag", () => {
    const displayName = "</script><script>alert(1)</script><!--";
    const json = profileJsonLd({ ...profile, displayName });
    expect(json).not.toContain("<");
    expect(JSON.parse(json).mainEntity.name).toBe(displayName);
  });

  it("omits avatars and links that are missing or unsafe", () => {
    const { mainEntity } = JSON.parse(
      profileJsonLd({ ...profile, avatarUrl: "javascript:alert(1)", socialLinks: null }),
    );
    expect(mainEntity).not.toHaveProperty("image");
    expect(mainEntity).not.toHaveProperty("sameAs");
  });
});

describe("profilesSitemapXml", () => {
  it("lists canonical URLs and drops anything that is not a valid handle", () => {
    const xml = profilesSitemapXml(["ada", "grace-h", "x</loc>", "Ada", ""]);
    expect(xml.match(/<loc>.*?<\/loc>/g)).toEqual([
      "<loc>https://www.trysynara.com/@ada</loc>",
      "<loc>https://www.trysynara.com/@grace-h</loc>",
    ]);
  });
});

describe("GET /profiles-sitemap.xml", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function getSitemap(secret: string, upstream: () => Response) {
    vi.resetModules();
    vi.stubEnv("PROFILE_PROXY_SECRET", secret);
    const fetch = vi.fn(async () => upstream());
    vi.stubGlobal("fetch", fetch);
    const { GET } = await import("../app/profiles-sitemap.xml/route");
    return { response: await GET(), fetch };
  }

  it("serves the current public handles without caching them", async () => {
    const { response } = await getSitemap("test-secret", () => Response.json({ handles: ["ada"] }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const xml = await response.text();
    expect(xml).toContain("/@ada</loc>");
    expect(xml).not.toContain("test-secret");
  });

  it("reports an outage instead of an empty sitemap", async () => {
    const failed = await getSitemap("test-secret", () => new Response(null, { status: 503 }));
    expect(failed.response.status).toBe(503);
    const unconfigured = await getSitemap("", () => Response.json({ handles: [] }));
    expect(unconfigured.response.status).toBe(503);
    expect(unconfigured.fetch).not.toHaveBeenCalled();
  });
});
