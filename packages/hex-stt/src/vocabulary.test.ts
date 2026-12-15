import { describe, expect, it } from "vitest";

import {
  MAX_VOCABULARY_ENTRIES,
  formatVocabularyText,
  applyVocabularySpellings,
  hexVocabularyDocument,
  normalizeVocabulary,
  parseVocabularyText,
} from "./vocabulary";

describe("normalizeVocabulary", () => {
  it("accepts plain terms and entry objects", () => {
    expect(
      normalizeVocabulary(["Hex", { term: "OpenCode", soundsLike: ["open code", "open coat"] }]),
    ).toEqual([
      { term: "Hex", soundsLike: [] },
      { term: "OpenCode", soundsLike: ["open code", "open coat"] },
    ]);
  });

  it("dedupes case-insensitively and keeps the first spelling", () => {
    expect(normalizeVocabulary(["Hex", "hex", "HEX"])).toEqual([{ term: "Hex", soundsLike: [] }]);
  });

  it("drops blank terms, self-referential sounds-like, and over-long values", () => {
    const long = "x".repeat(200);
    const [entry] = normalizeVocabulary([
      { term: "  ", soundsLike: ["a"] },
      { term: "Rune", soundsLike: ["rune", "  ", long] },
    ]);
    expect(entry?.term).toBe("Rune");
    expect(entry?.soundsLike).toHaveLength(1);
    expect(entry?.soundsLike[0]).toHaveLength(64);
  });

  it("keeps Unicode intact at the term limit and bounds duplicate pronunciations", () => {
    const term = "x".repeat(63);
    const entries = normalizeVocabulary([
      { term: term + "🌐", soundsLike: Array.from({ length: 30 }, (_, i) => String(i)) },
      term + " => extra",
    ]);
    expect(entries[0]?.term).toBe(term);
    expect(entries[0]?.soundsLike).toHaveLength(16);
  });

  it("caps the list at Hex's own entry limit", () => {
    const entries = Array.from(
      { length: MAX_VOCABULARY_ENTRIES + 25 },
      (_, index) => `term-${index}`,
    );
    expect(normalizeVocabulary(entries)).toHaveLength(MAX_VOCABULARY_ENTRIES);
  });
});

describe("parseVocabularyText", () => {
  it("reads one term per line with optional sounds-like spellings", () => {
    const parsed = parseVocabularyText(
      ["# names we type every day", "Hex", "OpenCode => open code, open coat", ""].join("\n"),
    );
    expect(parsed).toEqual([
      { term: "Hex", soundsLike: [] },
      { term: "OpenCode", soundsLike: ["open code", "open coat"] },
    ]);
  });

  it("round-trips through the editor text", () => {
    const entries = [
      { term: "Hex", soundsLike: [] },
      { term: "Parakeet", soundsLike: ["para keet"] },
    ];
    expect(parseVocabularyText(formatVocabularyText(entries))).toEqual(entries);
  });
});

describe("hexVocabularyDocument", () => {
  it("writes the shape Hex's embedded service reads", () => {
    expect(
      hexVocabularyDocument({
        vocabulary: [
          { term: "Hex", soundsLike: [] },
          { term: "OpenCode", soundsLike: ["open code"] },
        ],
        boost: "strong",
      }),
    ).toEqual({
      labs: { parakeet_ultra: true },
      vocabulary: ["Hex", { term: "OpenCode", sounds_like: ["open code"] }],
      vocabulary_boost: "strong",
    });
  });
});

it("applies literal saved spellings once, preserving punctuation and whole words", () => {
  const vocabulary = parseVocabularyText(
    "Open => oh\nOpenCode => open code\nSynara => sin ara, OpenCode\nC++ => see plus plus\nCafé",
  );
  expect(
    applyVocabularySpellings("OPEN  code, open source! sin ara. C++ café cafés; oh.", vocabulary),
  ).toBe("OpenCode, Open source! Synara. C++ Café cafés; Open.");
});
