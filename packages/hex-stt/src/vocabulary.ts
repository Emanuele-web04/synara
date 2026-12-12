// FILE: vocabulary.ts
// Purpose: Normalizes the user's dictation vocabulary and writes the Hex
//          settings file the embedded helper reads before it decodes.
// Layer: Vendored speech engine configuration
// Exports: normalizeVocabulary, parseVocabularyText, formatVocabularyText,
//          hexVocabularyDocument

import { unicodeSafeEndOffset } from "@synara/shared/text";

/**
 * One entry as Hex stores it. A term without "sounds like" spellings is a
 * plain string in Hex's settings file; with them it is an object.
 */
export interface VocabularyEntry {
  readonly term: string;
  readonly soundsLike: readonly string[];
}

/** Hex's own limits (`src/dictation/vocabulary.rs`). */
export const MAX_VOCABULARY_ENTRIES = 500;
export const MAX_VOCABULARY_TERM_CHARS = 64;
export const MAX_SOUNDS_LIKE_PER_ENTRY = 16;

export type VocabularyBoost = "off" | "light" | "normal" | "strong";
export const VOCABULARY_BOOSTS: readonly VocabularyBoost[] = ["off", "light", "normal", "strong"];

function cleanValue(value: string): string {
  const text = value.trim().replace(/\s+/gu, " ");
  return text.slice(0, unicodeSafeEndOffset(text, MAX_VOCABULARY_TERM_CHARS)).trimEnd();
}

/**
 * Accepts `Term`, `Term => sounds like, alternative` or an entry object, and
 * returns the deduplicated list Hex can bias on. Empty terms are dropped and
 * the count is capped, so a paste of a whole glossary cannot make a decode
 * unbounded.
 */
export function normalizeVocabulary(
  entries: ReadonlyArray<string | VocabularyEntry>,
): readonly VocabularyEntry[] {
  const byTerm = new Map<string, { term: string; soundsLike: string[] }>();
  for (const raw of entries) {
    const [name, hints] = typeof raw === "string" ? raw.split("=>", 2) : [raw.term];
    const term = cleanValue(name ?? "");
    if (!term) continue;
    const key = term.toLowerCase();
    const existing = byTerm.get(key) ?? { term, soundsLike: [] };
    const extras = typeof raw === "string" ? (hints?.split(",") ?? []) : raw.soundsLike;
    for (const extra of extras) {
      if (existing.soundsLike.length >= MAX_SOUNDS_LIKE_PER_ENTRY) break;
      const cleaned = cleanValue(extra);
      if (
        cleaned &&
        cleaned.toLowerCase() !== key &&
        !existing.soundsLike.some((entry) => entry.toLowerCase() === cleaned.toLowerCase())
      ) {
        existing.soundsLike.push(cleaned);
      }
    }
    byTerm.set(key, existing);
    if (byTerm.size >= MAX_VOCABULARY_ENTRIES) {
      break;
    }
  }
  return [...byTerm.values()];
}

/** One entry per line: `Term` or `Term => how it sounds, other spelling`. */
export function parseVocabularyText(text: string): readonly VocabularyEntry[] {
  return normalizeVocabulary(
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#")),
  );
}

export function formatVocabularyText(entries: readonly VocabularyEntry[]): string {
  return entries
    .map((entry) =>
      entry.soundsLike.length > 0 ? `${entry.term} => ${entry.soundsLike.join(", ")}` : entry.term,
    )
    .join("\n");
}

/**
 * The subset of Hex's `settings.json` Synara writes. Hex's embedded service
 * reads the file once at startup (`AppSettings::apply_for_embedded_service`)
 * and biases Parakeet through `transcription_bias` and Whisper/Qwen through
 * `transcription_prompt`, so the vocabulary has to be on disk before the
 * helper starts.
 */
export function hexVocabularyDocument(input: {
  readonly vocabulary: readonly VocabularyEntry[];
  readonly boost: VocabularyBoost;
}): Record<string, unknown> {
  return {
    vocabulary: input.vocabulary.map((entry) =>
      entry.soundsLike.length > 0
        ? { term: entry.term, sounds_like: [...entry.soundsLike] }
        : entry.term,
    ),
    vocabulary_boost: input.boost,
  };
}
