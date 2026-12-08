import { describe, expect, it } from "vitest";

import {
  DEFAULT_HEX_MODEL,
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

  it("uses the European model for a language it covers", () => {
    expect(recommendHexModel("de").id).toBe("parakeet_v3");
    expect(recommendHexModel("PL").id).toBe("parakeet_v3");
  });

  it("uses Qwen for Chinese and Cantonese and Whisper otherwise", () => {
    expect(recommendHexModel("zh").id).toBe("qwen3_asr06_b");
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
    expect(resolveHexLanguage(findHexModel("parakeet_v3"), "de")).toBe("en");
    expect(resolveHexLanguage(findHexModel("whisper_large_v3_turbo"), "auto")).toBe("en");
    expect(resolveHexLanguage(findHexModel("whisper_large_v3_turbo"), "FR")).toBe("fr");
  });
});
