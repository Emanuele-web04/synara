import { describe, expect, it } from "vitest";

import {
  DEFAULT_HEX_MODEL,
  hexLanguageChoices,
  acceptsLanguageHint,
  findHexModel,
  recommendHexModel,
  resolveHexLanguage,
} from "./modelCatalog";

describe("recommendHexModel", () => {
  it("defaults to the fast English model when there is no language", () => {
    expect(recommendHexModel(null).id).toBe(DEFAULT_HEX_MODEL);
    expect(recommendHexModel("").id).toBe(DEFAULT_HEX_MODEL);
    expect(recommendHexModel("en").id).toBe(DEFAULT_HEX_MODEL);
  });

  it("prefers Nano for supported languages and v3 for other European languages", () => {
    expect(recommendHexModel("de").id).toBe(DEFAULT_HEX_MODEL);
    expect(recommendHexModel("UK").id).toBe("parakeet_v3");
  });

  it("selects compatible verified weights from a partial helper catalog", () => {
    const v3 = { id: "parakeet_v3", installed: true, verified: true };
    const nano = { ...v3, id: DEFAULT_HEX_MODEL };
    expect(recommendHexModel("", [v3]).id).toBe(v3.id);
    expect(recommendHexModel("en", [v3, { ...nano, verified: false }]).id).toBe(v3.id);
    expect(recommendHexModel("en", [v3, nano]).id).toBe(nano.id);
    expect(recommendHexModel("zh", [v3, { ...nano, installed: false }]).id).toBe(nano.id);
    expect(recommendHexModel("th", [{ ...v3, id: "qwen3_asr06_b", installed: false }]).id).toBe(
      "qwen3_asr06_b",
    );
  });

  it("supports Chinese, Cantonese and Thai", () => {
    expect(recommendHexModel("zh").id).toBe(DEFAULT_HEX_MODEL);
    expect(recommendHexModel("yue").id).toBe("qwen3_asr06_b");
    expect(recommendHexModel("th").id).toBe("whisper_large_v3_turbo");
  });
});

describe("language hints", () => {
  it("only hints models that do not detect the language themselves", () => {
    expect(acceptsLanguageHint(findHexModel("parakeet_unified_en"))).toBe(true);
    expect(acceptsLanguageHint(findHexModel("parakeet_v3"))).toBe(false);
    expect(acceptsLanguageHint(findHexModel("whisper_large_v3_turbo"))).toBe(true);
    expect(acceptsLanguageHint(null)).toBe(false);
  });

  it("never sends a language to a model that would reject the hint", () => {
    expect(resolveHexLanguage(findHexModel("parakeet_v3"), "de")).toBe("auto");
    expect(resolveHexLanguage(findHexModel("whisper_large_v3_turbo"), "auto")).toBe("auto");
    expect(resolveHexLanguage(findHexModel("whisper_large_v3_turbo"), "FR")).toBe("fr");
  });
});

it("offers all supported hints and correctly defaults detection-only models", () => {
  expect(hexLanguageChoices(findHexModel("whisper_large_v3_turbo")!)).toHaveLength(101);
  expect(hexLanguageChoices(findHexModel("qwen3_asr06_b")!)).toHaveLength(31);
  expect(hexLanguageChoices(findHexModel("parakeet_ultra")!)).toEqual([""]);
  expect(resolveHexLanguage(findHexModel(DEFAULT_HEX_MODEL), "hi")).toBe("auto");
  expect(resolveHexLanguage(findHexModel("parakeet_unified_en"), "es")).toBe("en");
});
