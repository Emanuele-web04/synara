import { describe, expect, it } from "vitest";

import { linkMateMentions } from "./mateMentions.logic";

const mates = [
  { name: "X Post Ideas", threadId: "t-ideas" },
  { name: "X", threadId: "t-x" },
  { name: "QA", threadId: "t-qa" },
];

describe("linkMateMentions", () => {
  it("links the first mention of each mate, longest name first", () => {
    expect(linkMateMentions("Ho passato tutto a X Post Ideas, poi a QA. QA dice ok.", mates)).toBe(
      "Ho passato tutto a [X Post Ideas](thread://t-ideas), poi a [QA](thread://t-qa). QA dice ok.",
    );
  });

  it("matches whole words only", () => {
    expect(linkMateMentions("QAT and XQA stay, @QA too", mates)).toBe("QAT and XQA stay, @QA too");
  });

  it("leaves code, links and URLs alone", () => {
    const text = "`QA` and ```\nQA\n``` and [QA](https://a.b) and https://x.com/QA then QA";
    expect(linkMateMentions(text, mates)).toBe(
      "`QA` and ```\nQA\n``` and [QA](https://a.b) and https://x.com/QA then [QA](thread://t-qa)",
    );
  });

  it("returns the text unchanged without mates", () => {
    expect(linkMateMentions("hello QA", [])).toBe("hello QA");
  });
});
