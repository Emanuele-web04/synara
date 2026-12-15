// FILE: markdownPlainText.test.ts
// Purpose: Verifies the Markdown-to-one-line reduction and grapheme-safe cap shared by
//          notification bodies and thread reply previews.
// Layer: Shared runtime utility tests

import { describe, expect, it } from "vitest";
import {
  markdownFirstLine,
  markdownToPlainText,
  truncatePlainText,
  truncatePlainTextAtWord,
} from "./markdownPlainText";

describe("markdownToPlainText", () => {
  it("drops headings, emphasis, list markers and link targets, keeping readable text", () => {
    expect(
      markdownToPlainText(
        "## Summary\n\nFixed **6** off-scale paddings across the _settings_ screens:\n- [x] `SettingsView`\n- See [the PR](https://github.com/acme/app/pull/2186)",
      ),
    ).toBe(
      "Summary Fixed 6 off-scale paddings across the settings screens: · SettingsView · See the PR",
    );
  });

  it("removes code-fence markup but keeps the code as text", () => {
    expect(markdownToPlainText("Run this:\n```bash\nbun run test\n```\nThen ship.")).toBe(
      "Run this: bun run test Then ship.",
    );
  });

  it("collapses every run of whitespace and newlines into one space and trims", () => {
    expect(markdownToPlainText("  first line\r\n\r\n\tsecond   line \n")).toBe(
      "first line second line",
    );
  });

  it("drops images and returns an empty string when nothing readable is left", () => {
    expect(markdownToPlainText("![screenshot](./shot.png)")).toBe("");
    expect(markdownToPlainText("![before](./a.png)\n\n![after](./b.png)")).toBe("");
    expect(markdownToPlainText(" \n\t ")).toBe("");
  });
});

describe("truncatePlainText", () => {
  it("returns text within the cap unchanged", () => {
    expect(truncatePlainText("All four PRs are merged.", 24)).toBe("All four PRs are merged.");
  });

  it("caps at the limit, ellipsis included, without a dangling space", () => {
    const capped = truncatePlainText("All four PRs are merged into main.", 18);
    expect(capped).toBe("All four PRs are…");
    expect(capped.length).toBeLessThanOrEqual(18);
  });

  it("never splits a grapheme: emoji, ZWJ sequences, flags and combining marks stay whole", () => {
    const family = "👨‍👩‍👧";
    expect(truncatePlainText(`ab${family}cd`, 6)).toBe("ab…");
    expect(truncatePlainText(`ab${family}cd`, 11)).toBe(`ab${family}…`);
    expect(truncatePlainText("ok 🇮🇹🇮🇹", 6)).toBe("ok…");
    expect(truncatePlainText("ok 🇮🇹🇮🇹", 8)).toBe("ok 🇮🇹…");
    expect(truncatePlainText("café au lait", 6)).toBe("café…");
  });
});

describe("markdownFirstLine", () => {
  it("keeps only the opening line, without Markdown", () => {
    expect(
      markdownFirstLine("**Done:** the [login flow](https://x.dev) is fixed.\n\n- one\n- two"),
    ).toBe("Done: the login flow is fixed.");
  });

  it("reads a heading or a list item as its text", () => {
    expect(markdownFirstLine("## Shipped `v2`\nmore")).toBe("Shipped v2");
    expect(markdownFirstLine("- [x] Tests pass\n- Lint passes")).toBe("Tests pass");
  });

  it("skips leading code blocks, rules, tables and blank lines", () => {
    expect(
      markdownFirstLine(
        "\n```ts\nconst a = 1;\n```\n---\n| a | b |\n|---|---|\n\nAll green now.\nNext line",
      ),
    ).toBe("All green now.");
  });

  it("resolves reference links and images against the whole message's definitions", () => {
    expect(
      markdownFirstLine(
        "See [the release][release] and [notes].\n\n[release]: https://x.dev/r\n[notes]: https://x.dev/n",
      ),
    ).toBe("See the release and notes.");
    expect(
      markdownFirstLine(
        "![build result][img]\n\nThe build is green.\n\n[img]: https://x.dev/b.png",
      ),
    ).toBe("The build is green.");
  });

  it("leaves a bracket that no definition names, or that only code defines, as written", () => {
    expect(markdownFirstLine("Use [x] here.\n\n```\n[x]: https://x.dev\n```")).toBe(
      "Use [x] here.",
    );
  });

  it("is empty when there is no prose line", () => {
    expect(markdownFirstLine("```\ncode only\n```")).toBe("");
    expect(markdownFirstLine("  \n\n")).toBe("");
  });
});

describe("truncatePlainTextAtWord", () => {
  it("leaves short text alone", () => {
    expect(truncatePlainTextAtWord("Short reply.", 40)).toBe("Short reply.");
  });

  it("stops after the last whole sentence that fits", () => {
    expect(
      truncatePlainTextAtWord("I fixed the flaky test. Then I reran the whole suite twice.", 40),
    ).toBe("I fixed the flaky test.");
  });

  it("cuts at a word boundary, dropping trailing punctuation, when no sentence fits", () => {
    expect(
      truncatePlainTextAtWord("Refactored the notification pipeline, the icon cache and more", 40),
    ).toBe("Refactored the notification pipeline…");
  });

  it("falls back to a grapheme cut for one long word", () => {
    const result = truncatePlainTextAtWord("a".repeat(80), 20);
    expect(result).toBe(`${"a".repeat(19)}…`);
  });
});
