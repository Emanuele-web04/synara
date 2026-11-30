import { describe, expect, it } from "vitest";

import { branchMatchesFilter, formatBranchDate, formatBranchDateFull } from "./branchFilterList";

describe("branchMatchesFilter", () => {
  it("matches anywhere in the name, ignoring case and surrounding space", () => {
    expect(branchMatchesFilter("origin/feature/x", "FEATURE")).toBe(true);
    expect(branchMatchesFilter("main", "  ain ")).toBe(true);
    expect(branchMatchesFilter("main", "master")).toBe(false);
    expect(branchMatchesFilter("anything", "")).toBe(true);
    expect(branchMatchesFilter("anything", "   ")).toBe(true);
  });
});

describe("formatBranchDate", () => {
  it("renders a compact date for an older tip, like the commit rows", () => {
    const date = formatBranchDate("2020-03-04T05:06:07Z", "locale", "en-US");
    expect(date).not.toBeNull();
    expect(date).toContain("2020");
    // A short label: month, day and year only, with no clock time.
    expect(date).not.toMatch(/\d{1,2}:\d{2}/);
  });

  it("renders today's tip as a clock time, like the commit rows", () => {
    const date = formatBranchDate(new Date().toISOString(), "locale", "en-US");
    expect(date).toMatch(/\d{1,2}:\d{2}/);
  });

  it("renders nothing for a missing or unparseable value", () => {
    expect(formatBranchDate(undefined, "locale", "en-US")).toBeNull();
    expect(formatBranchDate("", "locale", "en-US")).toBeNull();
    expect(formatBranchDate("not-a-date", "locale", "en-US")).toBeNull();
  });
});

describe("formatBranchDateFull", () => {
  it("always names the calendar date, for the hover title", () => {
    expect(formatBranchDateFull("2020-03-04T05:06:07Z", "en-US")).toContain("2020");
  });

  it("renders nothing for a missing or unparseable value", () => {
    expect(formatBranchDateFull(undefined, "en-US")).toBeNull();
    expect(formatBranchDateFull("not-a-date", "en-US")).toBeNull();
  });
});
