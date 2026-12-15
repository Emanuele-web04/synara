import { describe, expect, it } from "vitest";

import { MATES_ACCENT, mateAccent, userBubbleTint } from "./mascotTones";

describe("userBubbleTint", () => {
  it("tints the user's bubbles with a mate's colour", () => {
    expect(userBubbleTint({ kind: "mate", mascot: { color: "#14a3a3" } })).toBe("#14a3a3");
  });

  it("leaves SynMate's chat on the app's grey user bubble, while its accent stays themed", () => {
    const synmate = { kind: "main", mascot: { color: "#1a80fa" } };
    expect(userBubbleTint(synmate)).toBeNull();
    expect(mateAccent(synmate)).toBe(MATES_ACCENT);
  });
});
