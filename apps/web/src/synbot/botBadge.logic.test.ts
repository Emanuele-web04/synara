import { describe, expect, it } from "vitest";

import { botBadgeState } from "./botBadge.logic";

describe("botBadgeState", () => {
  it("puts waiting for the user before work and unread news", () => {
    expect(botBadgeState({ status: "waiting", unread: true, star: true })).toBe("waiting");
    expect(botBadgeState({ status: "working", unread: true, star: true })).toBe("working");
  });

  it("shows unread news on an idle or paused bot", () => {
    expect(botBadgeState({ status: "idle", unread: true })).toBe("unread");
    expect(botBadgeState({ status: "paused", unread: true, star: true })).toBe("unread");
  });

  it("falls back to the star only where the face wears one", () => {
    expect(botBadgeState({ status: "idle", unread: false, star: true })).toBe("star");
    expect(botBadgeState({ status: "idle", unread: false })).toBeNull();
    expect(botBadgeState({ status: "paused", unread: false, star: false })).toBeNull();
  });
});
