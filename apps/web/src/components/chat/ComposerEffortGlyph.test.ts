import { describe, expect, it } from "vitest";

import { effortBarHeights } from "./ComposerEffortGlyph";

describe("effortBarHeights", () => {
  it.each([2, 3, 4, 5, 6, 7])(
    "rises by one whole-pixel step and ends at full height: %i bars",
    (count) => {
      const heights = effortBarHeights(count, 10);
      expect(heights).toHaveLength(count);
      expect(heights.at(-1)).toBe(10);
      const steps = new Set(heights.slice(1).map((height, index) => height - heights[index]!));
      expect(steps.size).toBe(1);
      const [step] = steps;
      expect(Number.isInteger(step) && step! > 0).toBe(true);
    },
  );
});
