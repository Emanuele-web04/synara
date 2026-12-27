import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { toAsciiSource } from "./ascii-chunks";

describe("toAsciiSource", () => {
  it.each([
    `"dash — and emoji 🎉"`,
    `"\\\\— after an escaped backslash"`,
    `"\\— after a lone backslash"`,
    `\`line — \${"é" + "…"} end\``,
    `"a—b–c".replace(/[—–]/g, "-")`,
    `/^🎉$/u.test("🎉")`,
    `/^\\—$/.test("—")`,
    `({ "clé": 1, "→": 2 })["→"]`,
    `/* — */ "comment"`,
  ])("keeps the value of %s", (source) => {
    const ascii = toAsciiSource(source);
    expect(ascii).toMatch(/^\p{ASCII}*$/u);
    expect(runInNewContext(ascii)).toEqual(runInNewContext(source));
  });

  it("leaves ASCII source unchanged", () => {
    const source = `const pattern = /\\\\u[0-9a-f]{4}/; const text = "\\n\\\\";`;
    expect(toAsciiSource(source)).toBe(source);
  });
});
