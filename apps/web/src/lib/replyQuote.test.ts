import { describe, expect, it } from "vitest";

import { QUOTE_MAX, quoteOf, quotedMessageIndex, splitReply, withQuote } from "./replyQuote";

describe("replyQuote", () => {
  it("quotes every line and splits back into quote and body", () => {
    const sent = withQuote("Sure, do it", "Run the tests?\n\nThen deploy.");
    expect(sent).toBe("> Run the tests?\n>\n> Then deploy.\n\nSure, do it");
    expect(splitReply(sent)).toEqual({
      quote: "Run the tests?\n\nThen deploy.",
      body: "Sure, do it",
    });
  });

  it("leaves text without a quote as it is", () => {
    expect(withQuote("hi", null)).toBe("hi");
    expect(splitReply("hi")).toBeNull();
    // A quote with no words after it is a quote, not a reply.
    expect(splitReply("> only a quote")).toBeNull();
    expect(splitReply("> quote\nno blank line")).toBeNull();
  });

  it("cuts long quotes", () => {
    const quote = quoteOf("x".repeat(QUOTE_MAX + 10));
    expect(quote).toHaveLength(QUOTE_MAX);
    expect(quote.endsWith("…")).toBe(true);
  });

  it("finds the latest earlier message the quote matches, cut or whole", () => {
    const words = ["Run the tests?", "Done", "Run the tests?", "ok"];
    expect(quotedMessageIndex(words, 3, "Run the tests?")).toBe(2);
    expect(quotedMessageIndex(words, 2, "Run the tests?")).toBe(0);
    expect(quotedMessageIndex(["a long message here"], 1, "a long…")).toBe(0);
    expect(quotedMessageIndex(words, 4, "missing")).toBe(-1);
  });
});
