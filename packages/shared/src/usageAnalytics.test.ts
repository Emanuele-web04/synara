import { describe, expect, it } from "vitest";
import { usageTurnCategories } from "./usageAnalytics";

describe("usage model categories", () => {
  it.each([
    ["codex", "gpt-6.3-astra", "gpt-6.3-astra"],
    ["codex", "gpt-6.2-sol", "gpt-6.2-sol"],
    ["antigravity", "Gemini 4 Neon (High)", "gemini-4-neon"],
    ["antigravity", "gemini-4-hydrogen-tiered-high", "gemini-4-hydrogen"],
    ["antigravity", "gemini-4-argon", "gemini-4-argon"],
    ["antigravity", "gemini-4-carbon", "gemini-4-carbon"],
    ["antigravity", "Gemini 4 Neon (private)", "other"],
    ["codex", "gpt-6.3-astra-private", "other"],
    ["claudeAgent", "gpt-6.3-astra", "other"],
    ["codex", "gpt-6.4-astra", "other"],
  ])("restricts %s / %s to %s at every boundary", (provider, model, expected) => {
    const row = usageTurnCategories({ provider, model });
    expect(row.model).toBe(expected);
    expect(usageTurnCategories(row)).toEqual(row);
  });
});
