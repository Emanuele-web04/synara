// VENDORED from @kitlangton/hex 0.3.1 (anomalyco/hex sdk/typescript, MIT).
// Local changes: relative imports drop the `.js` extension, and host.ts
// spawns through @synara/shared/processRuntime. See ../../../ATTRIBUTION.md.
export { HexError, isHexError, type HexErrorCode } from "./errors";
export { connect, create } from "./host";
export { MODEL_IDS } from "./types";
export type {
  AudioClip,
  Capabilities,
  ConnectOptions,
  CreateOptions,
  CustomModelId,
  DictationHandle,
  DictationLevel,
  DictationPartial,
  DictationStartOptions,
  Health,
  HexClient,
  HexHost,
  ListModelsOptions,
  ModelId,
  ModelInfo,
  ModelProgress,
  PrepareModelOptions,
  RequestOptions,
  StreamCreateOptions,
  StreamEvent,
  StreamFinishOptions,
  StreamHandle,
  StreamResult,
  StreamSampleFormat,
  StreamSamples,
  StreamSegment,
  TimedText,
  TimestampGranularity,
  TranscriptionRequest,
  TranscriptionResult,
  Transcriber,
  TranscriberOptions,
} from "./types";
