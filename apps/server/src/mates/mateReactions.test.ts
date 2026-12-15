import { MATE_MESSAGE_REACTIONS_MAX } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { isReactionEmoji, toggleReaction } from "./mateReactions.ts";

describe("isReactionEmoji", () => {
  it("accepts the quick reactions and composed emoji", () => {
    for (const emoji of ["👍", "👎", "❤️", "😂", "🎉", "👍🏽", "👩‍💻", "🇮🇹", "1️⃣"]) {
      expect(isReactionEmoji(emoji), emoji).toBe(true);
    }
  });

  it("refuses text, digits and spaces", () => {
    for (const value of ["ok", "1", "#", "👍 ", "a👍", "", " "]) {
      expect(isReactionEmoji(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe("toggleReaction", () => {
  it("adds a new emoji and leaves a present one alone", () => {
    expect(toggleReaction([], "👍", true)).toEqual({ kind: "add" });
    expect(toggleReaction(["👍"], "👍", true)).toEqual({ kind: "unchanged" });
  });

  it("takes back a present emoji and ignores an absent one", () => {
    expect(toggleReaction(["👍", "🎉"], "👍", false)).toEqual({ kind: "remove" });
    expect(toggleReaction(["🎉"], "👍", false)).toEqual({ kind: "unchanged" });
  });

  it("refuses a new emoji past the per-message cap, but still takes one back", () => {
    const full = Array.from({ length: MATE_MESSAGE_REACTIONS_MAX }, (_, index) => `e${index}`);
    expect(toggleReaction(full, "👍", true)).toEqual({ kind: "limit" });
    expect(toggleReaction(full, "e0", true)).toEqual({ kind: "unchanged" });
    expect(toggleReaction(full, "e0", false)).toEqual({ kind: "remove" });
  });
});
