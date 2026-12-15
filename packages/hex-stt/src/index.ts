// FILE: index.ts
// Purpose: Public surface of Synara's vendored on-device speech engine.
// Layer: Vendored speech engine package root
// Exports: engine resolution, model catalog, local transcription, vocabulary

export {
  HEX_ENGINE_PATH_ENV,
  HEX_SUPPORT_DIR_ENV,
  bundledEngineDirectory,
  hexModelsDirectory,
  hexSettingsPath,
  hexSupportDirectory,
  probeHexEngine,
  resolveHexEngine,
  type HexEngineProbe,
  type HexEngineResolution,
  type HexEngineSource,
} from "./engine";
export {
  DEFAULT_HEX_LANGUAGE,
  DEFAULT_HEX_MODEL,
  HEX_MODEL_CATALOG,
  acceptsLanguageHint,
  describeHexModelForLanguage,
  findHexModel,
  languageDisplayName,
  recommendHexModel,
  resolveHexLanguage,
  type HexModelInfo,
} from "./modelCatalog";
export {
  LocalTranscription,
  LocalTranscriptionError,
  defaultLocalVoiceModel,
  isLocalTranscriptionError,
  type LocalTranscriptionErrorCode,
  type LocalTranscriptionOptions,
  type LocalVoiceDownloadState,
  type LocalVoiceModelStatus,
  type LocalVoiceStatus,
  type TranscribeLocalOptions,
} from "./localTranscription";
export {
  MAX_VOCABULARY_ENTRIES,
  MAX_VOCABULARY_TERM_CHARS,
  VOCABULARY_BOOSTS,
  formatVocabularyText,
  hexVocabularyDocument,
  normalizeVocabulary,
  parseVocabularyText,
  type VocabularyBoost,
  type VocabularyEntry,
} from "./vocabulary";
