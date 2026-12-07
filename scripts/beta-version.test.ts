import { describe, expect, it } from "vitest";
import {
  compareVersions,
  higherBaseBetaTag,
  highestStableTag,
  latestBetaTag,
  nextBetaBase,
  nextBetaNumber,
} from "./lib/beta-version";

describe("beta version", () => {
  it("finds the highest stable tag numerically", () => {
    expect(highestStableTag(["v1.7.9", "v1.7.10", "v1.8.0-beta.1", "v1.6.0"])).toBe("v1.7.10");
    expect(highestStableTag(["v1.8.0-beta.1"])).toBeNull();
    expect(highestStableTag([])).toBeNull();
  });
  it.each([
    ["1.7.5", null, "1.7.6"],
    ["1.7.5", "1.7.5", "1.7.6"],
    ["1.7.5", "1.8.0", "1.8.0"],
    ["1.7.5", "2.0.0", "2.0.0"],
    ["1.7.5", "not-a-version", "1.7.6"],
    ["1.7.5", "1.7.4", "1.7.6"],
  ])("next base for stable %s and checkout %s is %s", (stable, checkedOut, expected) => {
    expect(nextBetaBase(stable, checkedOut)).toBe(expected);
  });
  it("rejects a prerelease stable version", () => {
    expect(() => nextBetaBase("1.7.5-beta.1", null)).toThrow();
  });
  it("continues the beta series for a base", () => {
    const tags = ["v1.7.6-beta.1", "v1.7.6-beta.10", "v1.7.5-beta.9", "v1.8.0-beta.1"];
    expect(latestBetaTag(tags, "1.7.6")).toBe("v1.7.6-beta.10");
    expect(nextBetaNumber(tags, "1.7.6")).toBe(11);
    expect(nextBetaNumber(tags, "1.9.0")).toBe(1);
  });
  it("finds a beta for a higher base", () => {
    expect(higherBaseBetaTag(["v1.7.6-beta.2", "v1.8.0-beta.1"], "1.7.6")).toBe("v1.8.0-beta.1");
    expect(higherBaseBetaTag(["v1.7.6-beta.2"], "1.7.6")).toBeNull();
    expect(higherBaseBetaTag([], "1.7.6")).toBeNull();
  });
  it("compares numeric segments", () => {
    expect(compareVersions("1.7.10", "1.7.9")).toBeGreaterThan(0);
    expect(compareVersions("1.7.5", "1.7.5")).toBe(0);
    expect(compareVersions("1.7.5", "1.8.0")).toBeLessThan(0);
  });
});
