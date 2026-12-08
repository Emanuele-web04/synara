// FILE: modelCatalog.ts
// Purpose: The subset of the Hex transcription catalog Synara offers, with the
//          metadata the settings picker shows and the defaults dictation uses.
// Layer: Vendored speech engine metadata
// Exports: HEX_MODEL_CATALOG, DEFAULT_HEX_MODEL, findHexModel, describeHexModelForLanguage

// Realtime and word-error-rate figures are Hex 3.6.1's own catalog metadata
// (src/transcription/definitions.rs): realtime is machine-relative throughput,
// WER is LibriSpeech test-clean unless noted. They pick a default; Synara does
// not re-measure per model on every host.

export interface HexModelInfo {
  readonly id: string;
  readonly name: string;
  /** Approximate on-disk download size reported by Hex's catalog. */
  readonly downloadBytes: number;
  /** Whether the model auto-detects the spoken language. */
  readonly detectsLanguage: boolean;
  /** Whether `models.prepare`/`transcribe` accept a language hint for it. */
  readonly acceptsLanguageHint: boolean;
  /** `*` means every language Whisper supports. */
  readonly languages: readonly string[];
  /** Hex's throughput figure, e.g. "~163x" (audio seconds per compute second). */
  readonly realtime: string;
  /** Hex's LibriSpeech test-clean word error rate in percent, when published. */
  readonly wordErrorRate: number | null;
  readonly description: string;
}

export const HEX_MODEL_CATALOG: readonly HexModelInfo[] = [
  {
    id: "parakeet_unified_en",
    name: "Parakeet Unified English",
    downloadBytes: 731_357_568,
    detectsLanguage: false,
    acceptsLanguageHint: true,
    languages: ["en"],
    realtime: "~163x",
    wordErrorRate: 1.6,
    description: "Fastest and most accurate English dictation. English only.",
  },
  {
    id: "parakeet_v3",
    name: "Parakeet v3",
    downloadBytes: 739_508_576,
    detectsLanguage: true,
    acceptsLanguageHint: false,
    languages: [
      "bg",
      "hr",
      "cs",
      "da",
      "nl",
      "en",
      "et",
      "fi",
      "fr",
      "de",
      "el",
      "hu",
      "it",
      "lv",
      "lt",
      "mt",
      "pl",
      "pt",
      "ro",
      "ru",
      "sk",
      "sl",
      "es",
      "sv",
      "uk",
    ],
    realtime: "~33x",
    wordErrorRate: 1.94,
    description: "25 European languages, detects the language itself. No language hint needed.",
  },
  {
    id: "whisper_large_v3_turbo",
    name: "Whisper large-v3-turbo",
    downloadBytes: 886_381_824,
    detectsLanguage: true,
    acceptsLanguageHint: true,
    languages: ["*"],
    realtime: "~19x",
    wordErrorRate: 2.01,
    description: "Widest language coverage, including auto-detection. Good general default.",
  },
  {
    id: "qwen3_asr06_b",
    name: "Qwen3-ASR 0.6B",
    downloadBytes: 850_423_456,
    detectsLanguage: true,
    acceptsLanguageHint: true,
    languages: ["zh", "en", "yue", "ar", "de", "fr", "es", "it", "ja", "ko", "pt", "ru"],
    realtime: "~16x",
    wordErrorRate: 7.64,
    description: "Strong on Chinese, Cantonese, and mixed-language speech.",
  },
  {
    id: "qwen3_asr_1_7b",
    name: "Qwen3-ASR 1.7B",
    downloadBytes: 2_185_030_624,
    detectsLanguage: true,
    acceptsLanguageHint: true,
    languages: ["zh", "en", "yue", "ar", "de", "fr", "es", "it", "ja", "ko", "pt", "ru"],
    realtime: "~9x",
    wordErrorRate: 7.14,
    description:
      "More accurate Qwen3-ASR for Chinese and mixed-language speech, about half the speed.",
  },
  {
    id: "sense_voice_small",
    name: "SenseVoice Small",
    downloadBytes: 252_684_608,
    detectsLanguage: false,
    acceptsLanguageHint: true,
    languages: ["zh", "yue", "en", "ja"],
    realtime: "~40x",
    wordErrorRate: null,
    description: "Small and quick for Chinese, Cantonese, English, and Japanese.",
  },
] as const;

/** English dictation default: the fastest, lowest-error local model. */
export const DEFAULT_HEX_MODEL = "parakeet_unified_en";
/** Used when the host's engine is reachable but has no model installed yet. */
export const DEFAULT_HEX_LANGUAGE = "en";

const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  nl: "Dutch",
  pl: "Polish",
  ru: "Russian",
  uk: "Ukrainian",
  zh: "Chinese",
  yue: "Cantonese",
  ja: "Japanese",
  ko: "Korean",
  ar: "Arabic",
  he: "Hebrew",
  hi: "Hindi",
  tr: "Turkish",
  sv: "Swedish",
  da: "Danish",
  no: "Norwegian",
  fi: "Finnish",
  cs: "Czech",
  el: "Greek",
  hu: "Hungarian",
  ro: "Romanian",
  auto: "Auto-detect",
};

export function languageDisplayName(code: string): string {
  return LANGUAGE_NAMES[code] ?? code.toUpperCase();
}

export function findHexModel(id: string | null | undefined): HexModelInfo | null {
  if (!id) {
    return null;
  }
  return HEX_MODEL_CATALOG.find((model) => model.id === id) ?? null;
}

/**
 * Picks the model a fresh install should download. English (or no language
 * preference) gets the fast English model; a non-English language that a
 * European model covers gets that, and anything else lands on Whisper.
 */
export function recommendHexModel(language: string | null | undefined): HexModelInfo {
  const normalized = (language ?? "").trim().toLowerCase();
  if (!normalized || normalized === "en" || normalized === "auto") {
    return findHexModel(DEFAULT_HEX_MODEL) ?? HEX_MODEL_CATALOG[0]!;
  }
  const european = HEX_MODEL_CATALOG.find((model) => model.id === "parakeet_v3");
  if (european && european.languages.includes(normalized)) {
    return european;
  }
  const qwen = findHexModel("qwen3_asr06_b");
  if (qwen && ["zh", "yue", "ja", "ko"].includes(normalized)) {
    return qwen;
  }
  return findHexModel("whisper_large_v3_turbo") ?? HEX_MODEL_CATALOG[0]!;
}

/**
 * Whether a language hint should be sent for a model. Models that detect the
 * language from audio accept no hint; sending one is a model-mismatch error.
 */
export function acceptsLanguageHint(model: HexModelInfo | null): boolean {
  return model?.acceptsLanguageHint === true;
}

/** The language argument `models.prepare`/`transcribe` should receive. */
export function resolveHexLanguage(
  model: HexModelInfo | null,
  requested: string | null | undefined,
): string {
  const normalized = (requested ?? "").trim().toLowerCase();
  if (!acceptsLanguageHint(model)) {
    return "en";
  }
  if (!normalized || normalized === "auto") {
    return "en";
  }
  return normalized;
}

export function describeHexModelForLanguage(model: HexModelInfo, language: string): string {
  return `${model.name} · ${languageDisplayName(language)}`;
}
