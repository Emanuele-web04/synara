import { Schema } from "effect";

export const UI_LOCALES = [
  "en",
  "it",
  "pl",
  "es",
  "fr",
  "de",
  "pt-BR",
  "ja",
  "ru",
  "zh-CN",
  "zh-TW",
  "ko",
  "tr",
  "es-419",
  "uk",
  "th",
  "sv",
] as const;
export type UiLocale = (typeof UI_LOCALES)[number];
export const UI_LANGUAGE_PREFERENCES = ["system", ...UI_LOCALES] as const;
export const UiLanguagePreference = Schema.Literals(UI_LANGUAGE_PREFERENCES);
export type UiLanguagePreference = typeof UiLanguagePreference.Type;

export const UI_LOCALE_REGISTRY: Readonly<
  Record<
    UiLocale,
    {
      nativeName: string;
      englishName: string;
      aliases: readonly string[];
    }
  >
> = {
  en: { nativeName: "English", englishName: "English", aliases: ["en"] },
  it: { nativeName: "Italiano", englishName: "Italian", aliases: ["it"] },
  pl: { nativeName: "Polski", englishName: "Polish", aliases: ["pl"] },
  es: { nativeName: "Español", englishName: "Spanish", aliases: ["es-ES"] },
  fr: { nativeName: "Français", englishName: "French", aliases: ["fr"] },
  de: { nativeName: "Deutsch", englishName: "German", aliases: ["de"] },
  "pt-BR": {
    nativeName: "Português (Brasil)",
    englishName: "Brazilian Portuguese",
    aliases: ["pt", "pt-BR"],
  },
  ja: { nativeName: "日本語", englishName: "Japanese", aliases: ["ja"] },
  ru: { nativeName: "Русский", englishName: "Russian", aliases: ["ru"] },
  "zh-CN": {
    nativeName: "简体中文",
    englishName: "Simplified Chinese",
    aliases: ["zh", "zh-Hans", "zh-CN", "zh-SG"],
  },
  "zh-TW": {
    nativeName: "繁體中文",
    englishName: "Traditional Chinese",
    aliases: ["zh-Hant", "zh-TW", "zh-HK", "zh-MO"],
  },
  ko: { nativeName: "한국어", englishName: "Korean", aliases: ["ko"] },
  tr: { nativeName: "Türkçe", englishName: "Turkish", aliases: ["tr"] },
  "es-419": {
    nativeName: "Español (Latinoamérica)",
    englishName: "Latin American Spanish",
    aliases: [
      "es-419",
      "es-AR",
      "es-BO",
      "es-CL",
      "es-CO",
      "es-CR",
      "es-CU",
      "es-DO",
      "es-EC",
      "es-GT",
      "es-HN",
      "es-MX",
      "es-NI",
      "es-PA",
      "es-PE",
      "es-PR",
      "es-PY",
      "es-SV",
      "es-US",
      "es-UY",
      "es-VE",
    ],
  },
  uk: { nativeName: "Українська", englishName: "Ukrainian", aliases: ["uk"] },
  th: { nativeName: "ไทย", englishName: "Thai", aliases: ["th"] },
  sv: { nativeName: "Svenska", englishName: "Swedish", aliases: ["sv"] },
};
