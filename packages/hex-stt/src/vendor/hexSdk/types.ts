// VENDORED from @kitlangton/hex 0.3.1 (anomalyco/hex sdk/typescript, MIT).
// Local changes: relative imports drop the `.js` extension, and host.ts
// spawns through @synara/shared/processRuntime. See ../../../ATTRIBUTION.md.
export const MODEL_IDS = [
  "parakeet_unified_en",
  "parakeet_v2",
  "parakeet_v3",
  "orukeet",
  "fluid_speech_pro",
  "whisper_large_v3_turbo",
  "qwen3_asr06_b",
  "qwen3_asr_1_7b",
  "qwencleo_asr_1_7b",
  "ivrit_whisper_large_v3_turbo",
  "sense_voice_small",
  "cohere_transcribe",
  "cohere_transcribe_2_nano",
  "underdog_bark_3_pro",
  "underdog_bark_3_clean",
  "parakeet_ultra",
  "nemotron_3_5_asr",
  "gigaam_v3",
  "nb_whisper_medium",
  "kb_whisper_medium",
  "granite_speech_5",
  "apple_speech",
] as const;

/** A model imported from a file, or found on this computer and used where it is. */
export type CustomModelId = `custom-${string}`;

export type ModelId = (typeof MODEL_IDS)[number] | CustomModelId;

export interface Health {
  readonly version: string;
  readonly apiVersion: "2";
}

export interface Capabilities {
  readonly audioFormats: readonly ["audio/wav"];
  readonly partialTranscripts: false;
  readonly serviceCapture: boolean;
  /**
   * Whether `process: "global"` would run on the running app (Labs › Process
   * API transcripts). Absent from hosts older than this field.
   */
  readonly outputProcessing?: boolean;
  /**
   * Whether `dictation.start({ partials: true })` streams the text so far.
   * Absent from hosts older than this field.
   */
  readonly dictationPartials?: boolean;
  /** Whether this host serves live `streams`. Absent from hosts older than this field. */
  readonly streams?: boolean;
}

export interface ModelInfo {
  readonly id: ModelId;
  readonly name: string;
  readonly installed: boolean;
  readonly verified: boolean;
  readonly managed: boolean;
  readonly downloadBytes: number | null;
  readonly languages: readonly string[];
  readonly supportsLanguageDetection: boolean;
  /**
   * Where the file is or comes from: `download`, `hex`, `imported`, or
   * `found: owner/name@abcdef1` (another app's Hugging Face download, used
   * where it is). `null` from hosts older than this field.
   */
  readonly source: string | null;
}

export type ModelProgress =
  | { readonly type: "downloading"; readonly downloadedBytes: number; readonly totalBytes: number }
  | { readonly type: "verifying" }
  | { readonly type: "loading" };

export interface RequestOptions {
  readonly signal?: AbortSignal;
}

export interface PrepareModelOptions extends RequestOptions {
  readonly language?: string;
  readonly onProgress?: (progress: ModelProgress) => void;
}

export interface ListModelsOptions extends RequestOptions {
  readonly language?: string;
}

export interface AudioClip {
  readonly data: ArrayBuffer | Uint8Array;
  readonly contentType: "audio/wav";
}

export interface TranscriptionRequest extends RequestOptions {
  readonly audio: AudioClip;
  readonly model: ModelId;
  readonly language?: string;
  /**
   * Ask the running desktop app for the text after its Global mode's output
   * processing (Labs › Process API transcripts). Absent, the transcript is
   * raw as before.
   */
  readonly process?: "global";
  /**
   * Ask for the speech model's own timings (Labs › Timestamps in API
   * transcripts). `segment` adds `segments`; `word` adds `segments` and
   * `words`. `none` and absent ask for none. A model without that level
   * answers `unsupported-timestamps`, and the timings are never estimated.
   */
  readonly timestamps?: "none" | TimestampGranularity;
}

/** One timed span: `text` from `startMs` to `endMs`, from the audio's start. */
export interface TimedText {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

export type TimestampGranularity = "segment" | "word";

export interface TranscriptionResult {
  readonly transcript: string;
  readonly durationMs: number;
  /** Present only when the request asked for `process: "global"`. */
  readonly processed?: string;
  /** Present only when the request asked for timings. */
  readonly timestampGranularity?: TimestampGranularity;
  /** Native segments, in order; present with `segment` and `word`. */
  readonly segments?: readonly TimedText[];
  /** Native word timings; present with `word` only. */
  readonly words?: readonly TimedText[];
}

export interface DictationStartOptions {
  readonly source: string;
  /**
   * Also stream the text so far as `partials`, where the host supports it
   * (`capabilities().dictationPartials`).
   */
  readonly partials?: boolean;
}

/** The dictation's text so far: `stable` won't be revised; `tentative` may still change. */
export interface DictationPartial {
  readonly stable: string;
  readonly tentative: string;
}

export interface DictationLevel {
  readonly rmsDb: number;
  readonly peakDb: number;
}

export interface DictationHandle {
  readonly id: number;
  /** Unguessable owner credential required by every operation on this capture. */
  readonly ownerToken: string;
  /** Source sample rate for the optional mono Float32 PCM audio tap. */
  readonly sampleRate: number;
  readonly levels: AsyncIterable<DictationLevel>;
  /** Best-effort raw mono PCM from HEX's capture; no work occurs until iterated. */
  readonly audio: AsyncIterable<Float32Array>;
  /**
   * The text so far, each replacing the previous one. Ends without a value
   * unless the dictation started with `partials: true` on a host that
   * supports it; no work occurs until iterated.
   */
  readonly partials: AsyncIterable<DictationPartial>;
  finish(): Promise<TranscriptionResult>;
  cancel(): Promise<void>;
}

export interface HexClient {
  health(options?: RequestOptions): Promise<Health>;
  capabilities(options?: RequestOptions): Promise<Capabilities>;
  readonly models: {
    list(options?: ListModelsOptions): Promise<readonly ModelInfo[]>;
    prepare(id: ModelId, options?: PrepareModelOptions): Promise<void>;
  };
  transcribe(request: TranscriptionRequest): Promise<TranscriptionResult>;
  readonly dictation: {
    start(options: DictationStartOptions): Promise<DictationHandle>;
  };
  /** Live transcription of your own audio on the running app's dictation model. */
  readonly streams: {
    create(options: StreamCreateOptions): Promise<StreamHandle>;
  };
}

/** Little-endian 16 kHz mono samples: 32-bit floats in [-1, 1] or signed 16-bit integers. */
export type StreamSampleFormat = "f32le" | "s16le";

export interface StreamCreateOptions extends RequestOptions {
  readonly sampleFormat: StreamSampleFormat;
  /** When given, must match the model dictation holds, or `model-mismatch`. */
  readonly model?: ModelId;
  /** When given, must match the language dictation holds, or `model-mismatch`. */
  readonly language?: string;
}

/** One finished window's text, in milliseconds from the stream's start. */
export interface StreamSegment {
  readonly segment: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface StreamResult {
  readonly text: string;
  readonly segments: readonly StreamSegment[];
  readonly durationMs: number;
  /** Present only when `finish` asked for `process: "global"`. */
  readonly processed?: string;
}

export type StreamEvent =
  | {
      readonly type: "ready";
      readonly id: number;
      readonly model: ModelId;
      readonly language: string;
      readonly sampleFormat: StreamSampleFormat;
      readonly partials: boolean;
    }
  | {
      readonly type: "partial";
      readonly segment: number;
      readonly stable: string;
      readonly tentative: string;
    }
  | ({ readonly type: "segment" } & StreamSegment)
  | {
      readonly type: "final";
      readonly text: string;
      readonly segments: readonly StreamSegment[];
      readonly durationMs: number;
    }
  | { readonly type: "error"; readonly code: string; readonly message: string }
  | { readonly type: "cancelled" };

/** Samples in the stream's format, or raw little-endian bytes of whole samples. */
export type StreamSamples = Float32Array | Int16Array | ArrayBuffer | Uint8Array;

export interface StreamFinishOptions extends RequestOptions {
  /** Also return the text after Global mode's output processing (Labs › Process API transcripts). */
  readonly process?: "global";
}

export interface StreamHandle {
  readonly id: number;
  /** Unguessable owner credential sent with every operation on this stream. */
  readonly ownerToken: string;
  readonly model: ModelId;
  readonly language: string;
  readonly sampleRate: 16000;
  readonly sampleFormat: StreamSampleFormat;
  /** Whether `partial` events are sent; models that can't stream send segments only. */
  readonly partials: boolean;
  /** The stream ends after this long without audio or a heartbeat. */
  readonly leaseMs: number;
  /**
   * Every segment from the start, then live events, ending after `final`,
   * `error`, or `cancelled`. Each call opens a new subscription that
   * replaces the previous one; no work occurs until iterated.
   */
  events(): AsyncIterable<StreamEvent>;
  /** Queues samples, split into requests of at most 256 KiB. Renews the lease. */
  pushSamples(samples: StreamSamples, options?: RequestOptions): Promise<void>;
  /** Renews the lease while no audio is being pushed. */
  heartbeat(options?: RequestOptions): Promise<void>;
  finish(options?: StreamFinishOptions): Promise<StreamResult>;
  cancel(options?: RequestOptions): Promise<void>;
}

export interface CreateOptions {
  /** Omit the model for the low-level host. */
  readonly model?: never;
  /** Required until bundled native helper packages are published. */
  readonly command?: readonly [executable: string, ...arguments: readonly string[]];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly startupTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Platform transport override, primarily for tests and Electron adapters. */
  readonly fetch?: typeof globalThis.fetch;
}

/** Creates a ready, model-bound transcriber. Preparation may download the model. */
export interface TranscriberOptions extends Omit<CreateOptions, "model"> {
  readonly model: ModelId;
  /** Defaults to English, independently of the desktop app's settings. */
  readonly language?: string;
  readonly onProgress?: (progress: ModelProgress) => void;
}

export interface Transcriber {
  readonly pid: number;
  readonly model: ModelId;
  readonly language: string;
  /** PCM WAV bytes. Cancelling in-flight work closes this transcriber before rejecting. */
  transcribe(
    audio: ArrayBuffer | Uint8Array,
    options?: RequestOptions,
  ): Promise<TranscriptionResult>;
  close(): Promise<void>;
}

export interface ConnectOptions extends RequestOptions {
  /** Advanced discovery override for tests or isolated application instances. */
  readonly discoveryPath?: string;
  /** Platform transport override, primarily for tests and Electron adapters. */
  readonly fetch?: typeof globalThis.fetch;
}

export interface HexHost {
  readonly pid: number;
  readonly client: HexClient;
  close(): Promise<void>;
}
