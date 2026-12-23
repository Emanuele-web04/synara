import { UI_LOCALES } from "@synara/shared/uiLocale";
import { describe, expect, it } from "vitest";

import { loadUiCatalog, readLanguagePreference, resolveFormatLocale } from "./locale";

const storage = (value: string | null) => ({ getItem: () => value });

describe("interface language", () => {
  it("loads a catalog for every shipped language except the bundled English", async () => {
    expect(await loadUiCatalog("en")).toBeNull();
    for (const locale of UI_LOCALES.filter((value) => value !== "en"))
      expect(await loadUiCatalog(locale), locale).not.toBeNull();
  });

  it("follows the system when nothing valid is stored", () => {
    expect(readLanguagePreference(storage('{"language":"pt-BR"}'))).toBe("pt-BR");
    for (const value of [null, "broken", "[]", "{}", '{"language":"hi"}'])
      expect(readLanguagePreference(storage(value))).toBe("system");
  });

  it("keeps regional formats only within the interface language", () => {
    expect(resolveFormatLocale("en", "it-IT")).toBe("it-IT");
    expect(resolveFormatLocale("it", "it-CH")).toBe("it-CH");
    expect(resolveFormatLocale("ja", "it-IT")).toBe("ja");
  });
});
