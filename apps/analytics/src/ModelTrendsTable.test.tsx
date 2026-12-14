import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ModelTrendsTable } from "./ModelTrendsTable";

describe("model trend display", () => {
  it("distinguishes measured zero from unknown and reports changes in percentage points", () => {
    const row = {
      provider: "codex",
      providerLabel: "Codex",
      model: "gpt-6-astra",
      turns: 20,
      previous: 10,
      daily: [8, 12],
      inputTokens: 0,
      outputTokens: null,
      inputSamples: 10,
      outputSamples: 0,
      share: 40,
      changePoints: -10,
    };
    const html = renderToStaticMarkup(
      <ModelTrendsTable
        trends={{
          previousFrom: "2026-10-01",
          previousTo: "2026-10-02",
          count: 2,
          currentDays: 2,
          rows: [row],
        }}
      />,
    );
    expect(html).toContain("-10 pp");
    expect(html).toContain("0 / —");
    expect(html).toContain("50% / 0%");
    expect(html).toContain("8 · 12");
  });
});
