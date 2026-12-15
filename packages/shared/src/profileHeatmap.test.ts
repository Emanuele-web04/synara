import { describe, expect, it } from "vitest";

import { heatmapIntensity } from "./profileHeatmap";

function sorted(counts: readonly number[]): number[] {
  return counts.toSorted((left, right) => left - right);
}

describe("heatmapIntensity", () => {
  it("returns level 0 for empty days and for an empty distribution", () => {
    expect(heatmapIntensity(0, [1, 2, 3])).toBe(0);
    expect(heatmapIntensity(500, [])).toBe(0);
  });

  it("spreads skewed token counts across all levels instead of collapsing to level 1", () => {
    // One spike day plus many small days: percent-of-max bucketing would put every
    // day except the spike at level 1.
    const counts = [1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 4_000_000];
    const levels = counts.map((count) => heatmapIntensity(count, sorted(counts)));
    expect(levels).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("gives tied days the same level and renders a uniform window at full intensity", () => {
    const active = sorted([500, 500, 500, 500]);
    expect(active.map((count) => heatmapIntensity(count, active))).toEqual([4, 4, 4, 4]);
  });
});
