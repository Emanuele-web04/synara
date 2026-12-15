// FILE: localTranscription.ts
// Purpose: Owns the on-device Hex helper for the composer: model preparation
//          with progress, cancel, serialized transcription, and fallback state.
// Layer: Vendored speech engine runtime
// Exports: LocalTranscription, LocalTranscriptionError, isLocalTranscriptionError

import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { create as createHost } from "./vendor/hexSdk/host";
import { create as createTranscriber } from "./vendor/hexSdk/host";
import type { ModelProgress, Transcriber } from "./vendor/hexSdk/types";
import type { HexEngineProbe, HexEngineResolution, HexEngineVerification } from "./engine";
import { probeHexEngine, resolveHexEngine, verifyHexEngineBinary } from "./engine";
import { HEX_ENGINE_VERSION, findHexEngineArtifact } from "./engineManifest";
import {
  DEFAULT_HEX_MODEL,
  type HexModelInfo,
  findHexModel,
  recommendHexModel,
  resolveHexLanguage,
} from "./modelCatalog";
import {
  applyVocabularySpellings,
  normalizeVocabulary,
  type VocabularyBoost,
  hexVocabularyDocument,
  type VocabularyEntry,
} from "./vocabulary";

export type LocalTranscriptionErrorCode =
  | "engine-unavailable"
  | "model-missing"
  | "model-not-ready"
  | "busy"
  | "cancelled"
  | "timeout"
  | "engine-crashed"
  | "empty-transcript";

export class LocalTranscriptionError extends Error {
  override readonly name = "LocalTranscriptionError";
  constructor(
    readonly code: LocalTranscriptionErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
  }
}

export function isLocalTranscriptionError(error: unknown): error is LocalTranscriptionError {
  return error instanceof LocalTranscriptionError;
}

export type LocalVoiceDownloadState =
  | { readonly state: "idle" }
  | {
      readonly state: "downloading";
      readonly model: string;
      readonly downloadedBytes: number;
      readonly totalBytes: number;
    }
  | { readonly state: "verifying"; readonly model: string }
  | { readonly state: "loading"; readonly model: string }
  | { readonly state: "ready"; readonly model: string }
  | { readonly state: "failed"; readonly model: string; readonly message: string };

export interface LocalVoiceModelStatus {
  readonly id: string;
  readonly name: string;
  readonly installed: boolean;
  readonly verified: boolean;
  readonly downloadBytes: number | null;
  readonly languages: readonly string[];
  readonly detectsLanguage: boolean;
  readonly realtime: string | null;
}

export interface LocalVoiceStatus {
  /** True when a helper was found and answered `--version`. */
  readonly available: boolean;
  readonly version: string | null;
  /** True when the running helper is byte-identical to the pinned release. */
  readonly verified: boolean;
  /** The pinned helper version this build expects, for a mismatch message. */
  readonly pinnedVersion: string;
  readonly engineSource: HexEngineResolution["source"];
  /** Why the engine is unavailable, when it is. */
  readonly unavailableReason: string | null;
  readonly models: readonly LocalVoiceModelStatus[];
  readonly selected: { readonly model: string; readonly language: string };
  readonly download: LocalVoiceDownloadState;
}

export interface LocalTranscriptionOptions {
  /** Synara's state directory; the helper's settings and models live under it. */
  readonly stateDirectory: string;
  /** Explicit helper path from settings. */
  readonly enginePath?: string | null;
  /** Packaged app resource directory holding `hex/<executable>`. */
  readonly bundledDirectory?: string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly startupTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
  /** Max wall clock one clip may take before it is cancelled. */
  readonly transcribeTimeoutMs?: number;
  /** How long a model catalog listing stays usable (the helper spawn is not cheap). */
  readonly catalogTtlMs?: number;
  readonly fetch?: typeof globalThis.fetch;
  /** Test seam: replaces the helper process with a controllable transcriber. */
  readonly transcriberFactory?: (options: {
    readonly model: string;
    readonly language: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: ModelProgress) => void;
  }) => Promise<Transcriber>;
}

export interface TranscribeLocalOptions {
  readonly model: string;
  readonly language: string;
  readonly vocabulary?: readonly VocabularyEntry[];
  readonly vocabularyBoost?: VocabularyBoost;
  readonly signal?: AbortSignal;
}

const DEFAULT_TRANSCRIBE_TIMEOUT_MS = 120_000;
const DEFAULT_CATALOG_TTL_MS = 5 * 60_000;
const CATALOG_QUERY_TIMEOUT_MS = 15_000;

/**
 * One long-lived helper per Synara process. The model stays loaded between
 * clips (that is where most of the latency win is); the helper restarts only
 * when the model, language, or vocabulary changes, and a crash re-prepares on
 * the next call instead of failing dictation permanently.
 */
export class LocalTranscription {
  private readonly options: LocalTranscriptionOptions;
  private transcriber: Transcriber | null = null;
  private closingTranscriber: Promise<void> | null = null;
  private readonly queries = new Set<Promise<readonly LocalVoiceModelStatus[]>>();
  private transcriberKey: string | null = null;
  private settingsSignature: string | null = null;
  private resolution: HexEngineResolution | null = null;
  private probe: HexEngineProbe | null = null;
  private verification: HexEngineVerification | null = null;
  private download: LocalVoiceDownloadState = { state: "idle" };
  private catalog: {
    readonly at: number;
    readonly models: readonly LocalVoiceModelStatus[];
  } | null = null;
  private activeTranscription: {
    readonly controller: AbortController;
    readonly finished: Promise<void>;
  } | null = null;
  private warming: { key: string; promise: Promise<void> } | null = null;
  private closed = false;
  private readonly lifetime = new AbortController();
  private checking: Promise<HexEngineResolution> | null = null;
  private listing: Promise<readonly LocalVoiceModelStatus[]> | null = null;
  private catalogGeneration = 0;
  private preparing: {
    readonly controller: AbortController;
    readonly finished: Promise<void>;
  } | null = null;

  constructor(options: LocalTranscriptionOptions) {
    this.options = options;
  }

  get supportDirectory(): string {
    return join(this.options.stateDirectory, "hex");
  }

  get settingsPath(): string {
    return join(this.supportDirectory, "settings.json");
  }

  get modelsDirectory(): string {
    return join(this.supportDirectory, "models");
  }

  get downloadState(): LocalVoiceDownloadState {
    return this.download;
  }

  /** Resolves the helper and proves it runs. Cached for the process lifetime. */
  async ensureEngine(): Promise<HexEngineResolution> {
    if (this.closed)
      throw new LocalTranscriptionError("engine-unavailable", "Local dictation is shut down.");
    if (this.checking) return this.checking;
    if (this.resolution?.available && this.probe?.ok) {
      return this.resolution;
    }
    this.checking = this.checkEngine().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async checkEngine(): Promise<HexEngineResolution> {
    const resolution = resolveHexEngine({
      explicitPath: this.options.enginePath ?? null,
      bundledDirectory: this.options.bundledDirectory ?? null,
      ...(this.options.env ? { env: this.options.env } : {}),
      ...(this.options.platform ? { platform: this.options.platform } : {}),
    });
    this.resolution = resolution;
    if (!resolution.available || !resolution.command) {
      this.probe = { ok: false, version: null, detail: describeMissingEngine(resolution) };
      return resolution;
    }
    this.verification = await this.verifyExecutable(resolution.executable);
    this.probe = await probeHexEngine(resolution.command, { signal: this.lifetime.signal });
    return resolution;
  }

  /** Hashes the helper once per resolved path; a failure leaves provenance unknown. */
  private async verifyExecutable(executable: string | null): Promise<HexEngineVerification | null> {
    if (!executable) {
      return null;
    }
    try {
      const artifact = findHexEngineArtifact(this.options.platform ?? process.platform);
      return await verifyHexEngineBinary(executable, artifact, HEX_ENGINE_VERSION);
    } catch {
      return null;
    }
  }

  get engineVerified(): boolean {
    return this.verification?.matchesPinnedArtifact === true;
  }

  async getStatus(input: TranscribeLocalOptions): Promise<LocalVoiceStatus> {
    const resolution = await this.ensureEngine();
    const selected = { model: input.model, language: input.language };
    if (!resolution.available || !resolution.command || !this.probe?.ok) {
      return {
        available: false,
        version: null,
        verified: false,
        pinnedVersion: HEX_ENGINE_VERSION,
        engineSource: null,
        unavailableReason: this.probe?.detail ?? describeMissingEngine(resolution),
        models: [],
        selected,
        download: this.download,
      };
    }
    return {
      available: true,
      version: this.probe?.version ?? null,
      verified: this.engineVerified,
      pinnedVersion: HEX_ENGINE_VERSION,
      engineSource: resolution.source,
      unavailableReason: null,
      models: await this.listModels(false, input.signal, input),
      selected,
      download: this.download,
    };
  }

  /** Lists installed models, caching the result so idle polling rarely respawns helpers. */
  async listModels(
    force = false,
    signal?: AbortSignal,
    settings?: Pick<TranscribeLocalOptions, "vocabulary" | "vocabularyBoost">,
  ): Promise<readonly LocalVoiceModelStatus[]> {
    const ttl = this.options.catalogTtlMs ?? DEFAULT_CATALOG_TTL_MS;
    signal?.throwIfAborted();
    if (this.closed) return [];
    if (!force && this.catalog && Date.now() - this.catalog.at < ttl) {
      return this.catalog.models;
    }
    if (!this.resolution?.command) return [];
    // Share idle polls, but never let a cached or failed poll authorize a
    // download during a transcription. That check always uses a fresh host.
    const shared = !force && !signal;
    if (shared && this.listing) return this.listing;
    const generation = this.catalogGeneration;
    const query = this.queryModels(force, signal, settings).finally(() => {
      this.queries.delete(query);
    });
    this.queries.add(query);
    const result = query.then((models) => {
      signal?.throwIfAborted();
      if (this.closed) return [];
      // A setup that finished during this poll invalidates the response too.
      if (generation !== this.catalogGeneration) return this.listModels(force, signal, settings);
      if (models.length && this.catalog?.models !== models)
        this.catalog = { at: Date.now(), models };
      return models;
    });
    if (!shared) return result;
    this.listing = result.finally(() => {
      if (generation === this.catalogGeneration) this.listing = null;
    });
    return this.listing;
  }

  private async queryModels(
    force: boolean,
    signal: AbortSignal | undefined,
    settings?: Pick<TranscribeLocalOptions, "vocabulary" | "vocabularyBoost">,
  ) {
    const resolution = this.resolution;
    if (!resolution?.command) return [];
    // Ultra is gated by the embedded helper at startup, including for catalog queries.
    // This is Synara's isolated settings file, never the standalone Hex installation.
    if (!this.settingsSignature && !this.preparing) {
      const vocabulary = normalizeVocabulary(settings?.vocabulary ?? []);
      const boost = settings?.vocabularyBoost ?? "normal";
      this.writeSettings(vocabulary, boost);
      this.settingsSignature = vocabularySignature(vocabulary, boost);
    }
    let host: Awaited<ReturnType<typeof createHost>> | null = null;
    const timeout = AbortSignal.timeout(CATALOG_QUERY_TIMEOUT_MS);
    const querySignal = AbortSignal.any([
      this.lifetime.signal,
      timeout,
      ...(signal ? [signal] : []),
    ]);
    try {
      host = await createHost({
        command: resolution.command,
        env: { HEX_APPLICATION_SUPPORT_DIR: this.supportDirectory },
        signal: querySignal,
        ...(this.options.startupTimeoutMs
          ? { startupTimeoutMs: this.options.startupTimeoutMs }
          : {}),
        ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
      });
      const listed = await host.client.models.list({ signal: querySignal });
      const models = listed.map((model) => ({
        id: model.id,
        name: findHexModel(model.id)?.name ?? model.name,
        installed: model.installed,
        verified: model.verified,
        downloadBytes: model.downloadBytes,
        languages: [...model.languages],
        detectsLanguage: model.supportsLanguageDetection,
        realtime: findHexModel(model.id)?.realtime ?? null,
      }));
      querySignal.throwIfAborted();
      return models;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "shutdown-failed") throw error;
      return force ? [] : (this.catalog?.models ?? []);
    } finally {
      await host?.close();
    }
  }

  /**
   * Downloads (if not installed), verifies, and loads a model. Progress is in
   * `downloadState` for polling clients; `signal` cancels the download and
   * leaves no partial model behind (Hex verifies before it accepts a file).
   */
  async prepare(input: {
    readonly model: string;
    readonly language: string;
    readonly vocabulary?: readonly VocabularyEntry[];
    readonly vocabularyBoost?: VocabularyBoost;
    readonly signal?: AbortSignal;
  }): Promise<void> {
    if (this.closed) {
      throw new LocalTranscriptionError("engine-unavailable", "Local dictation is shut down.");
    }
    if (this.preparing) {
      throw new LocalTranscriptionError("busy", "A model download is already running.");
    }
    if (this.activeTranscription) {
      const message = "Wait for the current dictation to finish before downloading a model.";
      this.download = { state: "failed", model: input.model, message };
      throw new LocalTranscriptionError("busy", message);
    }
    const info = findHexModel(input.model);
    if (!info || info.id === "sense_voice_small") {
      const message = `Unknown dictation model '${input.model}'.`;
      this.download = { state: "failed", model: input.model, message };
      throw new LocalTranscriptionError("model-missing", message);
    }
    const language = resolveHexLanguage(info, input.language);
    const controller = new AbortController();
    const signal = input.signal
      ? AbortSignal.any([controller.signal, input.signal])
      : controller.signal;
    this.download = {
      state: "downloading",
      model: info.id,
      downloadedBytes: 0,
      totalBytes: info.downloadBytes,
    };
    const run = (async () => {
      try {
        await this.requireEngine(signal);
        await this.ensureTranscriber({
          model: info.id,
          language,
          vocabulary: normalizeVocabulary(input.vocabulary ?? []),
          vocabularyBoost: input.vocabularyBoost ?? "normal",
          signal,
          onProgress: (progress) => {
            this.download = progressState(info.id, progress);
          },
        });
        signal.throwIfAborted();
        this.download = { state: "ready", model: info.id };
      } catch (error) {
        if (signal.aborted) {
          this.download = { state: "idle" };
          throw new LocalTranscriptionError("cancelled", "Model download was cancelled.", {
            cause: error,
          });
        }
        this.download = {
          state: "failed",
          model: info.id,
          message: error instanceof Error ? error.message : String(error),
        };
        throw error;
      }
    })();
    const finished = run.finally(() => {
      // Cancellation and failed verification can change files too. An older
      // status poll must not repopulate the cache after setup completes.
      this.catalogGeneration++;
      this.listing = null;
      this.catalog = null;
      this.preparing = null;
    });
    this.preparing = { controller, finished };
    return finished;
  }

  /**
   * Transcribes one 24 kHz mono WAV clip. Never downloads: a model that is not
   * installed raises `model-missing` so the caller can fall back to cloud
   * transcription instead of blocking dictation on a gigabyte.
   */
  async transcribe(wav: Uint8Array, options: TranscribeLocalOptions): Promise<string> {
    // A microphone opening may have already started loading the same model.
    // Recheck the selection and cancellation before handing over any audio.
    const signal = options.signal;
    if (signal?.aborted) throw new LocalTranscriptionError("cancelled", "Dictation was cancelled.");
    if (this.warming) {
      // One cancelled waiter must not cancel another owner's model load.
      const warm = this.warming.promise;
      await new Promise<void>((resolve, reject) => {
        const abort = () =>
          reject(new LocalTranscriptionError("cancelled", "Dictation was cancelled."));
        const done = () => {
          signal?.removeEventListener("abort", abort);
          resolve();
        };
        signal?.addEventListener("abort", abort, { once: true });
        void warm.then(done, done);
      });
    }
    return this.runInstalled(wav, options);
  }

  prewarm(options: TranscribeLocalOptions): Promise<void> {
    if (options.signal?.aborted)
      return Promise.reject(new LocalTranscriptionError("cancelled", "Dictation was cancelled."));
    const key = JSON.stringify([
      options.model,
      options.language,
      options.vocabulary ?? [],
      options.vocabularyBoost ?? "normal",
    ]);
    if (this.warming) {
      if (this.warming.key === key) return this.warming.promise;
      return Promise.reject(new LocalTranscriptionError("busy", "Another model is still loading."));
    }
    const promise = this.runInstalled(null, options)
      .then(() => undefined)
      .finally(() => {
        this.warming = null;
      });
    this.warming = { key, promise };
    return promise;
  }

  private async runInstalled(
    wav: Uint8Array | null,
    options: TranscribeLocalOptions,
  ): Promise<string> {
    if (this.closed) {
      throw new LocalTranscriptionError("engine-unavailable", "Local dictation is shut down.");
    }
    if (this.activeTranscription || this.preparing) {
      throw new LocalTranscriptionError("busy", "Another local dictation is still running.");
    }
    const info = findHexModel(options.model);
    if (!info) {
      throw new LocalTranscriptionError(
        "model-missing",
        `Unknown dictation model '${options.model}'.`,
      );
    }
    const language = resolveHexLanguage(info, options.language);
    const vocabulary = normalizeVocabulary(options.vocabulary ?? []);
    const vocabularyBoost = options.vocabularyBoost ?? "normal";
    const controller = new AbortController();
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.activeTranscription = { controller, finished };
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const timeoutError = new Error("Local transcription timed out.");
    const timeout = setTimeout(
      () => controller.abort(timeoutError),
      this.options.transcribeTimeoutMs ?? DEFAULT_TRANSCRIBE_TIMEOUT_MS,
    );
    try {
      await this.requireEngine(signal);
      const alreadyLoaded =
        this.transcriberKey === `${info.id}\u0000${language}` &&
        this.settingsSignature === vocabularySignature(vocabulary, vocabularyBoost);
      if (!alreadyLoaded) {
        const models = await this.listModels(true, signal, options);
        signal.throwIfAborted();
        // Hex prepare can replace an invalid file. Only an explicit setup may download it.
        if (!models.some((model) => model.id === info.id && model.installed && model.verified)) {
          throw new LocalTranscriptionError(
            "model-missing",
            `The ${info.name} dictation model needs setup.`,
          );
        }
      }
      const transcriber = await this.ensureTranscriber({
        model: info.id,
        language,
        vocabulary,
        vocabularyBoost,
        signal,
      });
      signal.throwIfAborted();
      if (!wav) return "";
      const result = await transcriber.transcribe(wav, { signal });
      signal.throwIfAborted();
      const text = result.transcript.trim();
      if (!text) {
        throw new LocalTranscriptionError("empty-transcript", "The dictation was silent.");
      }
      return vocabularyBoost === "off" && info.id !== DEFAULT_HEX_MODEL
        ? text
        : applyVocabularySpellings(text, vocabulary);
    } catch (error) {
      if (signal.aborted || (error as { code?: unknown } | null)?.code === "cancelled") {
        await this.closeTranscriber();
        // Our own watchdog is not the caller cancelling: only a timeout carries
        // its reason, so the caller can fall back or report it honestly.
        if (signal.reason === timeoutError) {
          throw new LocalTranscriptionError("timeout", timeoutError.message, { cause: error });
        }
        throw new LocalTranscriptionError("cancelled", "Dictation was cancelled.", {
          cause: error,
        });
      }
      const failure = this.toTranscriptionError(error);
      if (failure.code === "engine-crashed") await this.closeTranscriber();
      throw failure;
    } finally {
      clearTimeout(timeout);
      this.activeTranscription = null;
      finish();
    }
  }

  /** Cancels an in-flight clip: the SDK closes the helper, so it reloads next time. */
  async cancel(): Promise<void> {
    const recording = this.activeTranscription;
    if (recording) {
      recording.controller.abort();
      await recording.finished;
      return;
    }
    await this.closeTranscriber();
  }

  /** Closes the helper. Idempotent; model files stay on disk. */
  async close(): Promise<void> {
    this.closed = true;
    this.lifetime.abort();
    const preparing = this.preparing;
    preparing?.controller.abort();
    await Promise.all([
      this.cancel(),
      this.checking,
      ...this.queries,
      preparing?.finished.catch(() => undefined),
    ]);
    // A preparation or cancelled transcription may have raced shutdown.
    await this.closeTranscriber();
  }

  private toTranscriptionError(error: unknown): LocalTranscriptionError {
    if (isLocalTranscriptionError(error)) {
      return error;
    }
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: unknown } | null)?.code;
    const crash =
      code === "service-exited" ||
      (code === "request-failed" && (error as { status?: number }).status === undefined) ||
      code === "exit" ||
      /service-exited|ECONNREFUSED|fetch failed|socket|EPIPE/iu.test(message);
    return new LocalTranscriptionError(crash ? "engine-crashed" : "model-not-ready", message, {
      cause: error,
    });
  }

  private async requireEngine(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const resolution = await this.ensureEngine();
    signal.throwIfAborted();
    if (!resolution.available || !resolution.command || !this.probe?.ok) {
      throw new LocalTranscriptionError(
        "engine-unavailable",
        this.probe?.detail ?? describeMissingEngine(resolution),
      );
    }
  }

  private async ensureTranscriber(input: {
    readonly model: string;
    readonly language: string;
    readonly vocabulary: readonly VocabularyEntry[];
    readonly vocabularyBoost: VocabularyBoost;
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: ModelProgress) => void;
  }): Promise<Transcriber> {
    input.signal?.throwIfAborted();
    if (this.closed) {
      throw new LocalTranscriptionError("engine-unavailable", "Local dictation is shut down.");
    }
    const signature = vocabularySignature(input.vocabulary, input.vocabularyBoost);
    const key = `${input.model}\u0000${input.language}`;
    if (this.transcriber && this.transcriberKey === key && this.settingsSignature === signature) {
      return this.transcriber;
    }
    await this.closeTranscriber();
    input.signal?.throwIfAborted();
    // The helper reads its vocabulary once at startup.
    this.writeSettings(input.vocabulary, input.vocabularyBoost);
    this.settingsSignature = signature;
    const resolution = this.resolution;
    if (!resolution?.command) {
      throw new LocalTranscriptionError("engine-unavailable", "The Hex helper is unavailable.");
    }
    const options = {
      model: input.model,
      language: input.language,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    };
    const transcriber = this.options.transcriberFactory
      ? await this.options.transcriberFactory(options)
      : await createTranscriber({
          ...options,
          model: options.model as never,
          command: resolution.command,
          env: { HEX_APPLICATION_SUPPORT_DIR: this.supportDirectory },
          ...(this.options.startupTimeoutMs
            ? { startupTimeoutMs: this.options.startupTimeoutMs }
            : {}),
          ...(this.options.shutdownTimeoutMs
            ? { shutdownTimeoutMs: this.options.shutdownTimeoutMs }
            : {}),
          ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
        });
    this.transcriber = transcriber;
    if (this.closed || input.signal?.aborted) {
      await this.closeTranscriber();
      input.signal?.throwIfAborted();
      throw new LocalTranscriptionError("engine-unavailable", "Local dictation is shut down.");
    }
    this.transcriberKey = key;
    return transcriber;
  }

  private async closeTranscriber(): Promise<void> {
    if (this.closingTranscriber) return this.closingTranscriber;
    const transcriber = this.transcriber;
    if (!transcriber) return;
    // A failed shutdown must never authorize a second native decoder.
    this.transcriberKey = null;
    this.closingTranscriber = transcriber.close().then(() => {
      this.transcriber = null;
      this.closingTranscriber = null;
    });
    return this.closingTranscriber;
  }

  private writeSettings(vocabulary: readonly VocabularyEntry[], boost: VocabularyBoost): void {
    const temporary = this.settingsPath + "." + randomUUID();
    try {
      mkdirSync(this.supportDirectory, { recursive: true, mode: 0o700 });
      writeFileSync(
        temporary,
        `${JSON.stringify(hexVocabularyDocument({ vocabulary, boost }), null, 2)}\n`,
        { encoding: "utf8", mode: 0o600, flag: "wx" },
      );
      renameSync(temporary, this.settingsPath);
    } catch (cause) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Preserve the original write failure.
      }
      // Never start using a stale vocabulary after a failed edit or deletion.
      throw new LocalTranscriptionError(
        "engine-unavailable",
        "Could not save local dictation settings.",
        { cause },
      );
    }
  }
}

function vocabularySignature(
  vocabulary: readonly VocabularyEntry[],
  boost: VocabularyBoost,
): string {
  return JSON.stringify({ vocabulary, boost });
}

function describeMissingEngine(resolution: HexEngineResolution): string {
  if (resolution.reason === "not-executable") {
    return `The Hex helper at ${resolution.searched.join(", ")} is not executable.`;
  }
  return "The Hex on-device speech engine is not installed. Install Hex, then set its path in Settings › Chats › Dictation.";
}

function progressState(model: string, progress: ModelProgress): LocalVoiceDownloadState {
  switch (progress.type) {
    case "downloading":
      return {
        state: "downloading",
        model,
        downloadedBytes: progress.downloadedBytes,
        totalBytes: progress.totalBytes,
      };
    case "verifying":
      return { state: "verifying", model };
    case "loading":
      return { state: "loading", model };
    default:
      return { state: "idle" };
  }
}

export function defaultLocalVoiceModel(language: string | null | undefined): HexModelInfo {
  return recommendHexModel(language);
}
