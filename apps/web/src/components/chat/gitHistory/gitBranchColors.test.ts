import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  GIT_GRAPH_LANE_COLORS,
  GIT_GRAPH_LANE_COLOR_COUNT,
  gitGraphLaneColor,
} from "./gitBranchColors";

// The palette is a list of `var(--color-git-lane-N)` names, and the colours themselves
// live in the `@theme` block of index.css. Nothing connects the two lists, so one entry
// added on one side alone paints that lane with an undefined variable (a transparent
// line) instead of failing a test.
const INDEX_CSS = readFileSync(join(import.meta.dirname, "..", "..", "..", "index.css"), "utf8");

/** Every `--color-git-lane-N` the stylesheet actually declares. */
function declaredLaneTokens(): Set<string> {
  return new Set(
    [...INDEX_CSS.matchAll(/--color-git-lane-\d+\s*:/g)].map((match) =>
      match[0].slice(0, -1).trim(),
    ),
  );
}

/** `var(--color-git-lane-3)` -> `--color-git-lane-3`. */
function tokenOf(entry: string): string {
  return entry.slice("var(".length, -1);
}

describe("git lane palette", () => {
  it("lists one colour per lane", () => {
    expect(GIT_GRAPH_LANE_COLORS).toHaveLength(GIT_GRAPH_LANE_COLOR_COUNT);
    expect(new Set(GIT_GRAPH_LANE_COLORS).size).toBe(GIT_GRAPH_LANE_COLOR_COUNT);
  });

  it("declares every palette colour in index.css", () => {
    const declared = declaredLaneTokens();
    const missing = GIT_GRAPH_LANE_COLORS.map(tokenOf).filter((token) => !declared.has(token));

    expect(missing, `index.css is missing ${missing.join(", ")}`).toEqual([]);
    // A colour declared in the stylesheet but absent from the palette never paints a lane,
    // so the two lists have to agree in both directions.
    expect([...declared]).toHaveLength(GIT_GRAPH_LANE_COLOR_COUNT);
  });

  it("wraps an index past the palette", () => {
    expect(gitGraphLaneColor(0)).toBe(GIT_GRAPH_LANE_COLORS[0]);
    expect(gitGraphLaneColor(GIT_GRAPH_LANE_COLOR_COUNT)).toBe(GIT_GRAPH_LANE_COLORS[0]);
    expect(gitGraphLaneColor(-1)).toBe(GIT_GRAPH_LANE_COLORS[GIT_GRAPH_LANE_COLOR_COUNT - 1]);
  });
});
