// FILE: modelCatalog.ts
// Purpose: The subset of the Hex transcription catalog Synara offers, with the
//          metadata the settings picker shows and the defaults dictation uses.
// Layer: Vendored speech engine metadata
// Exports: HEX_MODEL_CATALOG, DEFAULT_HEX_MODEL, findHexModel, describeHexModelForLanguage

// Realtime and word-error-rate figures are Hex 3.8.1's own catalog metadata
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

const NANO: HexModelInfo = {
  id: "cohere_transcribe_2_nano",
  name: "Cohere Transcribe 2 Nano",
  downloadBytes: 527_797_280,
  detectsLanguage: true,
  acceptsLanguageHint: true,
  languages: ["en", "fr", "de", "es", "it", "pt", "nl", "pl", "el", "ar", "ja", "zh", "vi", "ko"],
  realtime: "~110x",
  wordErrorRate: 1.59,
  description: "Detects 14 languages. Uses saved spellings after transcription.",
};

const PARAKEET_V3: HexModelInfo = {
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
};

const QWEN_LANGUAGES = [
  "zh",
  "en",
  "yue",
  "ar",
  "de",
  "fr",
  "es",
  "pt",
  "id",
  "it",
  "ko",
  "ru",
  "th",
  "vi",
  "ja",
  "tr",
  "hi",
  "ms",
  "nl",
  "sv",
  "da",
  "fi",
  "pl",
  "cs",
  "fil",
  "fa",
  "el",
  "ro",
  "hu",
  "mk",
];

export const HEX_MODEL_CATALOG: readonly HexModelInfo[] = [
  NANO,
  {
    id: "parakeet_unified_en",
    name: "Parakeet Unified English",
    downloadBytes: 731_357_568,
    detectsLanguage: false,
    acceptsLanguageHint: true,
    languages: ["en"],
    realtime: "~163x",
    wordErrorRate: 1.6,
    description: "Fast English dictation with custom vocabulary.",
  },
  PARAKEET_V3,
  {
    ...PARAKEET_V3,
    id: "parakeet_ultra",
    name: "Parakeet Ultra",
    downloadBytes: 740_363_168,
    wordErrorRate: 1.8,
    description: "Fine-tuned Parakeet v3 with automatic language detection.",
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
    languages: QWEN_LANGUAGES,
    realtime: "~16x",
    wordErrorRate: 7.64,
    description: "Strong on Chinese, Cantonese, and mixed-language speech.",
  },
] as const;

// Keep saved installations usable without offering a second, larger Qwen download.
const LEGACY_QWEN: HexModelInfo = {
  id: "qwen3_asr_1_7b",
  name: "Qwen3-ASR 1.7B",
  downloadBytes: 2_185_030_624,
  detectsLanguage: true,
  acceptsLanguageHint: true,
  languages: QWEN_LANGUAGES,
  realtime: "~9x",
  wordErrorRate: 7.14,
  description:
    "More accurate Qwen3-ASR for Chinese and mixed-language speech, about half the speed.",
};

// Older helpers can still transcribe with an installed copy. Hex retired this download.
const LEGACY_SENSE_VOICE: HexModelInfo = {
  id: "sense_voice_small",
  name: "SenseVoice Small",
  downloadBytes: 252_684_608,
  detectsLanguage: false,
  acceptsLanguageHint: true,
  languages: ["zh", "yue", "en", "ja"],
  realtime: "~40x",
  wordErrorRate: null,
  description: "Available on older Hex helpers only.",
};

export const DEFAULT_HEX_MODEL = NANO.id;
/** Used when the host's engine is reachable but has no model installed yet. */
export const DEFAULT_HEX_LANGUAGE = "auto";

// Whisper large-v3 language tokens, in Hex's languages.rs order.
const WHISPER_LANGUAGES =
  "en zh yue ja ko es fr de pt it ar hi bn vi ru uk nl pl tr sv da no fi cs el ro hu id ms th fa he bg hr et lv lt mt sk sl mk km az ca nn ta ur la mi ml cy te sr kn br eu is hy ne mn bs kk sq sw gl mr pa si sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk sa lb my bo tl mg as tt haw ln ha ba jw su".split(
    " ",
  );
const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

export function languageDisplayName(code: string): string {
  if (code === "auto") return "Auto-detect";
  if (code === "yue") return "Cantonese";
  return (/^[a-z]{2,3}$/u.test(code) && names.of(code)) || code.toUpperCase();
}

export function hexLanguageChoices(model: HexModelInfo): readonly string[] {
  if (!model.acceptsLanguageHint) return [""];
  const languages = model.languages.includes("*") ? WHISPER_LANGUAGES : model.languages;
  const sorted = languages.toSorted((a, b) =>
    languageDisplayName(a).localeCompare(languageDisplayName(b)),
  );
  return model.detectsLanguage ? ["", ...sorted] : sorted;
}

export function findHexModel(id: string | null | undefined): HexModelInfo | null {
  if (!id) {
    return null;
  }
  if (id === LEGACY_QWEN.id) return LEGACY_QWEN;
  if (id === LEGACY_SENSE_VOICE.id) return LEGACY_SENSE_VOICE;
  return HEX_MODEL_CATALOG.find((model) => model.id === id) ?? null;
}

/** Keep the previous language choice for older helpers and existing installations. */
function languageDefault(language: string): HexModelInfo {
  if (!language || language === "en" || language === "auto") {
    return findHexModel("parakeet_unified_en")!;
  }
  const european = findHexModel("parakeet_v3")!;
  if (european.languages.includes(language)) return european;
  if (["zh", "yue", "ja", "ko"].includes(language)) return findHexModel("qwen3_asr06_b")!;
  return findHexModel("whisper_large_v3_turbo")!;
}

/** Prefer Nano when the helper advertises it. Keep a working language default installed. */
export function recommendHexModel(
  language: string | null | undefined,
  models?: readonly {
    readonly id: string;
    readonly installed: boolean;
    readonly verified: boolean;
  }[],
): HexModelInfo {
  const normalized = (language ?? "").trim().toLowerCase();
  const automatic = !normalized || normalized === "auto";
  const fallback = languageDefault(normalized);
  if (!models?.length) {
    return automatic || NANO.languages.includes(normalized) ? NANO : fallback;
  }
  // Older or custom helpers may omit both recommended models. Never
  // recommend a missing download when a compatible model is advertised.
  const candidates = [NANO, fallback, ...HEX_MODEL_CATALOG].filter((model) => {
    const languages = model.languages.includes("*") ? WHISPER_LANGUAGES : model.languages;
    return (
      (automatic || languages.includes(normalized)) && models.some((entry) => entry.id === model.id)
    );
  });
  const ready = candidates.find((model) =>
    models.some((entry) => entry.id === model.id && entry.installed && entry.verified),
  );
  return ready ?? candidates[0] ?? fallback;
}

/** Some language-detecting models can also accept a hint. */
export function acceptsLanguageHint(model: HexModelInfo | null): boolean {
  return model?.acceptsLanguageHint === true;
}

/** The language argument `models.prepare`/`transcribe` should receive. */
export function resolveHexLanguage(
  model: HexModelInfo | null,
  requested: string | null | undefined,
): string {
  const normalized = (requested ?? "").trim().toLowerCase();
  if (!model) return "en";
  const fallback = model.detectsLanguage ? DEFAULT_HEX_LANGUAGE : (model.languages[0] ?? "en");
  if (!model.acceptsLanguageHint || !normalized || normalized === "auto") return fallback;
  const languages = model.languages.includes("*") ? WHISPER_LANGUAGES : model.languages;
  return languages.includes(normalized) ? normalized : fallback;
}

export function describeHexModelForLanguage(model: HexModelInfo, language: string): string {
  return `${model.name} · ${languageDisplayName(language)}`;
}
