import { describe, expect, it } from "vitest";
import { pinnedSiteLink } from "../pinnedSites";

import {
  describeLinkChip,
  normalizeComposerLinkUrl,
  parseBareComposerLink,
  trimTrailingLinkPunctuation,
} from "./linkChips";

it("preserves issue links but never claims unrelated origins or credentials", () => {
  const href = "https://linear.app/acme/issue/ENG-12?view=all#comment";
  expect(pinnedSiteLink(href)).toEqual({ id: "linear", href });
  expect(pinnedSiteLink(href.replace("https:", "http:"))).toEqual({ id: "linear", href });
  for (const origin of ["https://app.notion.com", "https://www.notion.so", "https://notion.so"]) {
    const page = origin + "/example/plan?v=1#notes";
    expect(pinnedSiteLink(page)).toEqual({ id: "notion", href: page });
  }
  expect(pinnedSiteLink("https://mcp.notion.com/")).toBeUndefined();
  expect(pinnedSiteLink("https://www.notion.so.example.org/")).toBeUndefined();
  expect(pinnedSiteLink("https://linear.app.example.org/")).toBeUndefined();
  expect(pinnedSiteLink("https://other.example@linear.app/")).toBeUndefined();
  expect(pinnedSiteLink("https://linear.app:8443/")).toBeUndefined();
  expect(pinnedSiteLink("about:blank")).toBeUndefined();
});

describe("parseBareComposerLink", () => {
  it("ignores surrounding whitespace and trailing punctuation", () => {
    expect(parseBareComposerLink("  https://example.com/path.  ")).toBe("https://example.com/path");
  });

  it("returns null for prose, multiple tokens, or non-URLs", () => {
    expect(parseBareComposerLink("see https://example.com here")).toBeNull();
    expect(parseBareComposerLink("https://a.com https://b.com")).toBeNull();
    expect(parseBareComposerLink("just text")).toBeNull();
    expect(parseBareComposerLink("AGENTS.md")).toBeNull();
    expect(parseBareComposerLink("")).toBeNull();
  });
});

describe("normalizeComposerLinkUrl", () => {
  it("adds https:// for public-looking bare domains", () => {
    expect(normalizeComposerLinkUrl("linear.app/team/issue/ENG-12")).toBe(
      "https://linear.app/team/issue/ENG-12",
    );
    expect(normalizeComposerLinkUrl("linear.app")).toBe("https://linear.app");
  });

  it("does not treat common local filenames as bare domains", () => {
    expect(normalizeComposerLinkUrl("AGENTS.md")).toBeNull();
    expect(normalizeComposerLinkUrl("index.ts")).toBeNull();
  });

  it("avoids uncommon single-token dotted prose unless it has a path", () => {
    expect(normalizeComposerLinkUrl("foo.bar")).toBeNull();
    expect(normalizeComposerLinkUrl("foo.bar/docs")).toBe("https://foo.bar/docs");
  });
});

describe("describeLinkChip", () => {
  it("keeps the pull reference when extra path segments follow", () => {
    expect(describeLinkChip("https://github.com/openai/codex/pull/9/files")).toEqual({
      label: "openai/codex#9",
      isGitHub: true,
    });
  });

  it("shortens GitHub commit URLs to a 7-character sha", () => {
    expect(describeLinkChip("https://github.com/openai/codex/commit/abcdef1234567890")).toEqual({
      label: "openai/codex@abcdef1",
      isGitHub: true,
    });
  });

  it("shortens GitHub repository roots to owner/repo and strips .git", () => {
    expect(describeLinkChip("https://github.com/openai/codex")).toEqual({
      label: "openai/codex",
      isGitHub: true,
    });
    expect(describeLinkChip("https://github.com/openai/codex.git")).toEqual({
      label: "openai/codex",
      isGitHub: true,
    });
  });

  it("treats uncommon GitHub paths as a plain globe link", () => {
    expect(describeLinkChip("https://github.com/openai/codex/tree/main")).toEqual({
      label: "github.com/openai/codex/tree/main",
      isGitHub: false,
    });
  });

  it("renders non-GitHub URLs as a de-schemed globe link", () => {
    expect(describeLinkChip("https://linear.app/team/issue/ENG-12")).toEqual({
      label: "linear.app/team/issue/ENG-12",
      isGitHub: false,
    });
    expect(describeLinkChip("https://www.example.com/")).toEqual({
      label: "example.com",
      isGitHub: false,
    });
  });

  it("recognizes bare GitHub domains after normalization", () => {
    expect(describeLinkChip("github.com/openai/codex/pull/12")).toEqual({
      label: "openai/codex#12",
      isGitHub: true,
    });
  });
});

describe("trimTrailingLinkPunctuation", () => {
  it("removes trailing sentence punctuation", () => {
    expect(trimTrailingLinkPunctuation("https://example.com.")).toBe("https://example.com");
    expect(trimTrailingLinkPunctuation("https://example.com/path),")).toBe(
      "https://example.com/path)",
    );
  });
});
