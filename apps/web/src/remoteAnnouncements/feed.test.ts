import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCEMENT_FEED_URL,
  fetchRemoteAnnouncementFeed,
  selectRemoteAnnouncement,
} from "./feed";

const notice = {
  id: "update-2026",
  title: "Update available",
  message: "Install the current version over your existing app.",
  url: "https://trysynara.com/docs/troubleshooting/desktop-and-updates",
  expiresAt: "2030-01-01T00:00:00Z",
  channels: ["production"],
  minVersion: "1.7.5",
  maxVersion: "1.8.0",
};
const feed = (item: unknown) => ({ schemaVersion: 1, announcements: [item] });
const select = (
  value: unknown,
  channel = "production" as const,
  version = "1.7.5",
  seen: readonly string[] = [],
) => selectRemoteAnnouncement(value, channel, version, seen, Date.parse("2026-01-01T00:00:00Z"));

afterEach(() => vi.unstubAllGlobals());

describe("remote announcement feed", () => {
  it("targets only unseen, unexpired notices within the specified channel and version range", () => {
    expect(select(feed(notice))?.id).toBe(notice.id);
    expect(select(feed(notice), "production", "1.8.0")?.id).toBe(notice.id);
    expect(select(feed(notice), "production", "1.8.1")).toBeNull();
    expect(select(feed(notice), "production", "1.7.4")).toBeNull();
    expect(
      selectRemoteAnnouncement(feed(notice), "beta", "1.7.5", [], Date.parse("2026-01-01")),
    ).toBeNull();
    expect(select(feed(notice), "production", "1.7.5", [notice.id])).toBeNull();
    expect(select(feed({ ...notice, expiresAt: "2025-01-01T00:00:00Z" }))).toBeNull();
  });

  it("rejects unsafe links and malformed or oversized content", () => {
    for (const url of [
      "javascript:alert(1)",
      "https://evil.example/",
      "https://trysynara.com.evil.example/",
      "https://user@trysynara.com/",
    ]) {
      expect(select(feed({ ...notice, url }))).toBeNull();
    }
    expect(select(feed({ ...notice, title: "x".repeat(101) }))).toBeNull();
    expect(select(feed({ ...notice, minVersion: "bad" }))).toBeNull();
    expect(select({ schemaVersion: 2, announcements: [notice] })).toBeNull();
    expect(select({ schemaVersion: 1, announcements: Array(21).fill(notice) })).toBeNull();
  });

  it("fetches without credentials or a referrer and bounds the response body", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(feed(notice))))
      .mockResolvedValueOnce(new Response("x".repeat(16_385)));
    vi.stubGlobal("fetch", fetchMock);
    const signal = new AbortController().signal;
    await expect(fetchRemoteAnnouncementFeed(signal)).resolves.toEqual(feed(notice));
    expect(fetchMock).toHaveBeenCalledWith(
      ANNOUNCEMENT_FEED_URL,
      expect.objectContaining({
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
      }),
    );
    await expect(fetchRemoteAnnouncementFeed(signal)).rejects.toThrow("too large");
  });
});
