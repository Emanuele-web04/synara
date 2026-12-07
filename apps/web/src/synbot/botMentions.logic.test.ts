import { describe, expect, it } from "vitest";

import { linkBotMentions } from "./botMentions.logic";

const bots = [
  { name: "X Post Ideas", threadId: "t-ideas" },
  { name: "X", threadId: "t-x" },
  { name: "QA", threadId: "t-qa" },
];

describe("linkBotMentions", () => {
  it("links the first mention of each bot, longest name first", () => {
    expect(linkBotMentions("Ho passato tutto a X Post Ideas, poi a QA. QA dice ok.", bots)).toBe(
      "Ho passato tutto a [X Post Ideas](thread://t-ideas), poi a [QA](thread://t-qa). QA dice ok.",
    );
  });

  it("matches whole words only", () => {
    expect(linkBotMentions("QAT and XQA stay, @QA too", bots)).toBe("QAT and XQA stay, @QA too");
  });

  it("leaves code, links and URLs alone", () => {
    const text = "`QA` and ```\nQA\n``` and [QA](https://a.b) and https://x.com/QA then QA";
    expect(linkBotMentions(text, bots)).toBe(
      "`QA` and ```\nQA\n``` and [QA](https://a.b) and https://x.com/QA then [QA](thread://t-qa)",
    );
  });

  it("returns the text unchanged without bots", () => {
    expect(linkBotMentions("hello QA", [])).toBe("hello QA");
  });
});
