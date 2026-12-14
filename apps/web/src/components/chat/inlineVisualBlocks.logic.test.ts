import { describe, expect, it } from "vitest";

import {
  axisLabelIndexes,
  barDomains,
  decodeInlineVisualSpec,
  formatVisualNumber,
  inlineVisualToMarkdown,
  niceAxisTicks,
  sortTableRows,
} from "./inlineVisualBlocks.logic";

describe("decodeInlineVisualSpec", () => {
  it("reads a stored spec and rejects one this client cannot draw", () => {
    expect(
      decodeInlineVisualSpec(JSON.stringify({ blocks: [{ type: "markdown", text: "Hi" }] })),
    ).toEqual({ blocks: [{ type: "markdown", text: "Hi" }] });
    expect(decodeInlineVisualSpec(JSON.stringify({ blocks: [{ type: "map" }] }))).toBeNull();
    expect(decodeInlineVisualSpec("<html>")).toBeNull();
  });
});

describe("formatVisualNumber", () => {
  it("preserves custom prefixes and units and accepts an explicit locale", () => {
    const amount = new Intl.NumberFormat("en", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(12345.67);
    expect(formatVisualNumber(-12345.67, { prefix: "$", decimals: 2, unit: "KB" })).toBe(
      `-$${amount} KB`,
    );
    expect(formatVisualNumber(1234567, {}, "en-IN")).toBe("12,34,567");
  });

  it("groups digits, keeps whole numbers whole, and places units", () => {
    expect(formatVisualNumber(1840, { unit: "KB" })).toBe("1,840 KB");
    expect(formatVisualNumber(14.567, { unit: "%" })).toBe("14.57%");
    expect(formatVisualNumber(-3.5, { prefix: "$", decimals: 2 })).toBe("-$3.50");
    expect(formatVisualNumber(0.01234)).toBe("0.0123");
    expect(formatVisualNumber(Number.NaN)).toBe("—");
  });
});

describe("niceAxisTicks", () => {
  it("covers the range with round steps", () => {
    expect(niceAxisTicks(1.4, 4.8)).toEqual([1, 2, 3, 4, 5]);
    expect(niceAxisTicks(0, 1840)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(niceAxisTicks(5, 5)).toEqual([4.5, 4.75, 5, 5.25, 5.5]);
  });
});

describe("barDomains", () => {
  it("shares one scale unless before/after rows differ by an order of magnitude", () => {
    const shared = barDomains([
      { value: 279, baseline: 329 },
      { value: 674, baseline: 459 },
    ]);
    expect(shared[0]).toEqual({ min: 0, max: 674 });
    expect(shared[1]).toEqual({ min: 0, max: 674 });

    // 270 ms next to 21.68 ms: on one axis the smaller row would be a sliver.
    const perRow = barDomains([
      { value: 0.04, baseline: 21.68 },
      { value: 0, baseline: 270 },
    ]);
    expect(perRow).toEqual([
      { min: 0, max: 21.68 },
      { min: 0, max: 270 },
    ]);

    // Plain bars stay comparable however far apart they are.
    const plain = barDomains([{ value: 1 }, { value: 1000 }]);
    expect(plain[0]).toEqual({ min: 0, max: 1000 });
  });
});

describe("inlineVisualToMarkdown", () => {
  it("includes the unit in the series header when a line chart has no title", () => {
    const markdown = inlineVisualToMarkdown(
      {
        blocks: [
          {
            type: "line-chart",
            unit: "ms",
            labels: ["Before", "After"],
            series: [{ name: "Latency", values: [120, 80] }],
          },
        ],
      },
      "Latency comparison",
      { before: "Before", after: "After", value: "Value", change: "Change" },
    );
    expect(markdown).toContain("|  | Latency (ms) |");
    expect(markdown).toContain("| Before | 120 |");
  });

  it("exports the visual's data as Markdown tables and lists, without follow-up choices", () => {
    const labels = { before: "Before", after: "After", value: "Value", change: "Change" };
    const markdown = inlineVisualToMarkdown(
      {
        subtitle: "main vs this branch",
        footnote: "M4 Max, median of 5 runs",
        blocks: [
          {
            type: "stats",
            items: [{ label: "Cold start", value: "-63%", detail: "1.2 s → 0.4 s" }],
          },
          {
            type: "bar-chart",
            unit: "ms",
            items: [{ label: "Open", value: 279, baseline: 329 }],
          },
          {
            type: "table",
            columns: [{ label: "PR" }, { label: "Share", format: "percent" }],
            rows: [["a | b", 12]],
          },
          { type: "choices", options: [{ label: "Ship it" }] },
        ],
      },
      "Startup",
      labels,
    );
    expect(markdown).toBe(
      [
        "### Startup",
        "main vs this branch",
        "- **Cold start:** -63% (1.2 s → 0.4 s)",
        "|  | Before (ms) | After (ms) | Change |\n| --- | ---: | ---: | ---: |\n| Open | 329 | 279 | -15.2% |",
        "| PR | Share |\n| --- | ---: |\n| a \\| b | 12% |",
        "_M4 Max, median of 5 runs_",
      ].join("\n\n"),
    );
  });
});

describe("axisLabelIndexes", () => {
  it("keeps the first and last labels and never places two closer than the gap", () => {
    for (const [count, width, gap] of [
      [10, 600, 80],
      [200, 320, 60],
      [7, 900, 40],
      [3, 100, 90],
    ] as const) {
      const indexes = [...axisLabelIndexes(count, width, gap)];
      expect(indexes[0]).toBe(0);
      expect(indexes.at(-1)).toBe(count - 1);
      const perIndex = width / (count - 1);
      for (let at = 1; at < indexes.length; at += 1) {
        expect((indexes[at]! - indexes[at - 1]!) * perIndex).toBeGreaterThanOrEqual(gap);
      }
    }
  });
});

describe("sortTableRows", () => {
  const rows = [
    ["b", 2],
    ["a", null],
    ["c", 10],
  ] as const;

  it("sorts numbers numerically and keeps empty cells last in both directions", () => {
    const order = (column: number, direction: "asc" | "desc") =>
      sortTableRows(rows, { column, direction }).map((row) => row.index);
    expect(order(1, "asc")).toEqual([0, 2, 1]);
    expect(order(1, "desc")).toEqual([2, 0, 1]);
    expect(order(0, "desc")).toEqual([2, 0, 1]);
    expect(sortTableRows(rows, null).map((row) => row.index)).toEqual([0, 1, 2]);
  });
});
