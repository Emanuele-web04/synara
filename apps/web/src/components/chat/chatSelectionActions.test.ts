import { describe, expect, it } from "vitest";

import { appendQuoteToPrompt, formatSelectionAsMarkdownQuote } from "./chatSelectionActions";

describe("formatSelectionAsMarkdownQuote", () => {
  it("prefixes every line and keeps blank lines inside the quote", () => {
    expect(formatSelectionAsMarkdownQuote("First line\r\n\nSecond line  \n")).toBe(
      "> First line\n>\n> Second line\n\n",
    );
  });

  it("collapses runs of blank lines from block boundaries into one", () => {
    expect(
      formatSelectionAsMarkdownQuote("Default to 300 seconds\n\n\nconst ttl = 300;\n  \n\nDone."),
    ).toBe("> Default to 300 seconds\n>\n> const ttl = 300;\n>\n> Done.\n\n");
  });
});

describe("appendQuoteToPrompt", () => {
  it("starts an empty prompt with the quote and a blank reply line", () => {
    expect(appendQuoteToPrompt("   ", "Cache TTL is 5 minutes")).toBe(
      "> Cache TTL is 5 minutes\n\n",
    );
  });

  it("separates the quote from existing draft text with a blank line", () => {
    expect(appendQuoteToPrompt("Thanks.\n\n\n", "Use the shared helper")).toBe(
      "Thanks.\n\n> Use the shared helper\n\n",
    );
  });

  it("stacks a second quote under an earlier one", () => {
    const first = appendQuoteToPrompt("", "one")!;
    expect(appendQuoteToPrompt(first, "two")).toBe("> one\n\n> two\n\n");
  });

  it("ignores whitespace-only selections", () => {
    expect(appendQuoteToPrompt("draft", " \n ")).toBeNull();
  });
});
