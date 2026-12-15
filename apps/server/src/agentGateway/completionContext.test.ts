import { describe, expect, it } from "vitest";

import { delegatedResultCapacity, renderDelegatedResults } from "./completionContext.ts";

const result = (id: string, summaryChars: number) =>
  JSON.stringify({
    childThreadId: id,
    status: "completed",
    summary: "s".repeat(summaryChars),
    summaryTruncated: false,
    error: null,
    readThread: { tool: "synara_read_thread", arguments: { threadId: id } },
  });

describe("delegated result context", () => {
  it("keeps stored results untouched when the wave fits", () => {
    const results = [result("a", 2_000), result("b", 40)];
    const blocks = renderDelegatedResults(results, 16_000);
    expect(blocks.map((block) => block.includes(results[blocks.indexOf(block)]!))).toEqual([
      true,
      true,
    ]);
  });

  it("shortens only the long summaries of a wave too large to fit", () => {
    const results = [
      ...Array.from({ length: 9 }, (_, index) => result(`long-${index}`, 2_000)),
      result("short", 40),
    ];
    const blocks = renderDelegatedResults(results, 16_000);
    expect(blocks.join("").length).toBeLessThanOrEqual(16_000);
    // Every result still arrives, identifiable and readable in full on request.
    for (const [index, block] of blocks.entries()) {
      const id = index === 9 ? "short" : `long-${index}`;
      const parsed = JSON.parse(block.slice(block.indexOf("{"))) as {
        childThreadId: string;
        summary: string;
        summaryTruncated: boolean;
      };
      expect(parsed.childThreadId).toBe(id);
      expect(parsed.summaryTruncated).toBe(id !== "short");
      expect(parsed.summary.length).toBeGreaterThan(id === "short" ? 39 : 1_000);
    }
    expect(blocks[9]).toContain(results[9]!);
  });

  it("renders the same context again for the same results", () => {
    const results = Array.from({ length: 12 }, (_, index) => result(`r-${index}`, 1_500 + index));
    expect(renderDelegatedResults(results, 16_000)).toEqual(
      renderDelegatedResults(results, 16_000),
    );
  });

  it("caps how many results one send carries", () => {
    expect(delegatedResultCapacity(16_000)).toBe(20);
    expect(delegatedResultCapacity(1)).toBe(0);
  });
});
