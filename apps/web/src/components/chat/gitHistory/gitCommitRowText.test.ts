import { describe, expect, it } from "vitest";

import { authorColorIndex, authorInitials, splitCommitSubject } from "./gitCommitRowText";

describe("splitCommitSubject", () => {
  it("separates a scoped conventional prefix and a trailing pull-request number", () => {
    expect(splitCommitSubject("fix(web): resolve block direction (#2251)")).toEqual({
      prefix: "fix(web):",
      text: "resolve block direction",
      pullRequest: "2251",
    });
  });

  it("keeps a plain subject whole", () => {
    expect(splitCommitSubject("Release Synara 1.6.5 Stable")).toEqual({
      prefix: null,
      text: "Release Synara 1.6.5 Stable",
      pullRequest: null,
    });
  });

  it("keeps a breaking-change marker in the prefix", () => {
    expect(splitCommitSubject("feat!: drop the old pane").prefix).toBe("feat!:");
  });

  it("leaves a subject that is only a prefix or only a number as text", () => {
    expect(splitCommitSubject("chore:")).toEqual({
      prefix: null,
      text: "chore:",
      pullRequest: null,
    });
    expect(splitCommitSubject("(#12)").text).toBe("(#12)");
  });

  it("does not treat a mid-subject colon or number as a prefix or suffix", () => {
    expect(splitCommitSubject("Merge pull request #2241 from ci/start-lanes")).toEqual({
      prefix: null,
      text: "Merge pull request #2241 from ci/start-lanes",
      pullRequest: null,
    });
    expect(splitCommitSubject("Docs: note the 2:30 window").prefix).toBe("Docs:");
  });
});

describe("authorInitials", () => {
  it("takes the first and last word", () => {
    expect(authorInitials("Emanuele Di Pietro")).toBe("EP");
  });

  it("takes two letters of a single word and ignores punctuation", () => {
    expect(authorInitials("dependabot[bot]")).toBe("DE");
  });

  it("falls back to a question mark for an empty name", () => {
    expect(authorInitials("   ")).toBe("?");
  });
});

describe("authorColorIndex", () => {
  it("is stable across case and surrounding space", () => {
    expect(authorColorIndex(" Mohamad Khani ")).toBe(authorColorIndex("mohamad khani"));
    expect(authorColorIndex("a")).toBeGreaterThanOrEqual(0);
  });
});
