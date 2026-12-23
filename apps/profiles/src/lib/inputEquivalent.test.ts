import { describe, it, expect } from "vitest";
import { summarizeModelUsage } from "./modelUsage";
import { formatInputUsd } from "./profileFormat";

const row = (model: string, tokens: number) => ({
  model,
  tokens,
  provider: "codex",
  reasoning: null,
  turns: 1,
  prompts: 1,
});
describe("API input equivalent", () => {
  it("prices each build before merging and includes models beyond the first ten", () => {
    const rates = new Map([
      ["demo", 0.000002],
      ["demo-20250101", 0.000001],
    ]);
    const usage = summarizeModelUsage(
      [
        row("demo-20250101", 1000000),
        row("DEMO", 1000000),
        ...Array.from({ length: 11 }, (_, i) => ({ ...row("demo", 500000), provider: String(i) })),
      ],
      rates,
    );
    expect(usage.models[0]).toMatchObject({ tokens: 2000000, inputUsd: 3 });
    expect(usage.inputUsd).toBe(14);
    expect(usage.pricedTokens).toBe(7500000);
  });
  it("keeps a partial model unpriced and distinguishes a zero rate from missing data", () => {
    const usage = summarizeModelUsage(
      [row("x-20250202", 200), row("x-20250101", 100), row("free", 20), row("unknown", 10)],
      new Map([
        ["x-20250101", 0.01],
        ["free", 0],
      ]),
    );
    expect(usage.models.map((m) => m.inputUsd)).toEqual([null, 0, null]);
    expect(usage.pricedTokens).toBe(120);
    expect(usage.inputUsd).toBe(1);
  });
  it("does not round small positive costs down to zero", () => {
    expect([null, 0, 0.001, 12.34, 1234].map((v) => formatInputUsd(v))).toEqual([
      "—",
      "$0.00",
      "<$0.01",
      "$12.34",
      "$1,234.00",
    ]);
    expect(formatInputUsd(12345, true)).toBe("$12.3K");
  });
});
