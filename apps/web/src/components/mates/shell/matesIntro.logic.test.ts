import { describe, expect, it } from "vitest";

import { matesIntroState } from "./matesIntro.logic";

const main = { kind: "main" };
const helper = { kind: "mate" };

describe("matesIntroState", () => {
  it("shows the sheet to a user who has only SynMate", () => {
    expect(matesIntroState({ status: "ready", mates: [main], seen: false })).toBe("show");
  });

  it("never shows it again once seen", () => {
    expect(matesIntroState({ status: "ready", mates: [main], seen: true })).toBe("wait");
  });

  it("acknowledges it silently for a user who already has other mates", () => {
    expect(matesIntroState({ status: "ready", mates: [main, helper], seen: false })).toBe(
      "acknowledge",
    );
  });

  it("waits while the page is loading, locked or empty", () => {
    for (const status of [
      "idle",
      "loading",
      "subscription_required",
      "unavailable",
      "error",
    ] as const) {
      expect(matesIntroState({ status, mates: [main], seen: false })).toBe("wait");
    }
    expect(matesIntroState({ status: "ready", mates: [], seen: false })).toBe("wait");
  });
});
