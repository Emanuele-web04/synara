// FILE: localVoice.ts
// Purpose: Runs composer dictation on the host's on-device Hex engine, and
//          decides when audio may not leave the machine at all.
// Layer: Server utility
// Exports: resolveVoiceTranscriptionMode, transcribeVoiceLocally,
//          getLocalVoiceStatus, startLocalVoiceModelDownload, cancelLocalVoiceModelDownload

import type {
  ServerLocalVoiceStatus,
  ServerVoiceTranscriptionResult,
  VoiceSettings,
} from "@synara/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@synara/contracts";
import {
  LocalTranscription,
  isLocalTranscriptionError,
  findHexModel,
  recommendHexModel,
  resolveHexLanguage,
  type LocalVoiceStatus,
} from "@synara/hex-stt";

/**
 * The helper loads the model on first use; a cold start is seconds, so the
 * dictation request waits for it rather than telling the user to retry.
 */
const TRANSCRIBE_TIMEOUT_MS = 90_000;

export interface LocalVoiceEngineOverrides {
  /** Tests replace the engine; production resolves the real helper. */
  readonly createEngine?: (stateDirectory: string, settings: VoiceSettings) => LocalTranscription;
}

let processEngine: LocalTranscription | null = null;
let processStateDirectory: string | null = null;
let processEnginePath: string | null = null;
let retiring: Promise<void> | null = null;
let shutdownGeneration = 0;
let downloadCancellation = 0;

function retireEngine(): Promise<void> {
  if (retiring) return retiring;
  if (!processEngine) return Promise.resolve();
  retiring = processEngine.close().then(() => {
    processEngine = null;
    processStateDirectory = null;
    processEnginePath = null;
    retiring = null;
  });
  return retiring;
}

function defaultEngine(stateDirectory: string, settings: VoiceSettings): LocalTranscription {
  return new LocalTranscription({
    stateDirectory,
    enginePath: settings.enginePath.trim() || null,
    transcribeTimeoutMs: TRANSCRIBE_TIMEOUT_MS,
  });
}

/** One helper per server process, shared by the HTTP and WebSocket paths. */
export async function getLocalVoiceEngine(
  stateDirectory: string,
  settings: VoiceSettings,
  overrides: LocalVoiceEngineOverrides = {},
): Promise<LocalTranscription> {
  if (overrides.createEngine) {
    return overrides.createEngine(stateDirectory, settings);
  }
  const enginePath = settings.enginePath.trim() || null;
  const generation = shutdownGeneration;
  // A concurrent request may have selected a different helper during teardown.
  while (
    retiring ||
    (processEngine &&
      (processStateDirectory !== stateDirectory || processEnginePath !== enginePath))
  ) {
    await retireEngine();
    if (generation !== shutdownGeneration)
      throw new LocalVoiceUnavailableError("Local dictation is shut down.");
  }
  if (!processEngine) {
    processEngine = defaultEngine(stateDirectory, settings);
    processStateDirectory = stateDirectory;
    processEnginePath = enginePath;
  }
  return processEngine;
}

export async function closeLocalVoiceEngine(): Promise<void> {
  shutdownGeneration++;
  cancelLocalVoiceModelDownload();
  await Promise.all([activeDownload?.finished, retireEngine()]);
}

function voiceSettingsOf(settings: { readonly voice?: VoiceSettings | undefined }): VoiceSettings {
  return settings.voice ?? DEFAULT_SERVER_SETTINGS.voice;
}

/** The selected model and the language the engine should be told about. */
export function resolveLocalVoiceSelection(
  settings: VoiceSettings,
  models?: LocalVoiceStatus["models"],
): {
  readonly model: string;
  readonly language: string;
} {
  const model = settings.model.trim() || recommendHexModel(settings.language, models).id;
  return { model, language: resolveHexLanguage(findHexModel(model), settings.language) };
}

/** Use the host's catalog for every implicit selection, including custom and older helpers. */
async function voiceStatusForSettings(
  engine: LocalTranscription,
  voice: VoiceSettings,
): Promise<LocalVoiceStatus> {
  const status = await engine.getStatus(voice);
  return { ...status, selected: resolveLocalVoiceSelection(voice, status.models) };
}

/** Opening the mic may load verified weights, never download them or call a provider. */
export async function prewarmLocalVoice(input: {
  readonly stateDirectory: string;
  readonly settings: { readonly voice: VoiceSettings };
  readonly signal: AbortSignal;
  readonly overrides?: LocalVoiceEngineOverrides;
}): Promise<{ ready: boolean }> {
  const voice = input.settings.voice;
  if (voice.engine !== "on-device") return { ready: false };
  const engine = await getLocalVoiceEngine(input.stateDirectory, voice, input.overrides);
  const { selected } = await voiceStatusForSettings(engine, voice);
  input.signal.throwIfAborted();
  await engine.prewarm({
    ...selected,
    vocabulary: voice.vocabulary,
    vocabularyBoost: voice.vocabularyBoost,
    signal: input.signal,
  });
  return { ready: true };
}

export type VoiceTranscriptionMode = "on-device" | "cloud";

/**
 * Decides the engine for the next dictation without downloading anything.
 * "on-device" means the host must not upload the clip; "cloud" is the existing
 * ChatGPT session upload.
 */
export async function resolveVoiceTranscriptionMode(input: {
  readonly stateDirectory: string;
  readonly settings: { readonly voice?: VoiceSettings | undefined };
  readonly overrides?: LocalVoiceEngineOverrides;
}): Promise<{ readonly mode: VoiceTranscriptionMode; readonly reason: string | null }> {
  const voice = voiceSettingsOf(input.settings);
  if (voice.engine === "cloud") {
    return { mode: "cloud", reason: null };
  }
  const engine = await getLocalVoiceEngine(input.stateDirectory, voice, input.overrides);
  const status = await voiceStatusForSettings(engine, voice);
  return resolveVoiceModeFromStatus(voice, status);
}

function resolveVoiceModeFromStatus(
  voice: VoiceSettings,
  status: LocalVoiceStatus,
): { readonly mode: VoiceTranscriptionMode; readonly reason: string | null } {
  if (voice.engine === "cloud") {
    return { mode: "cloud", reason: null };
  }
  if (!status.available) {
    return voice.engine !== "auto-with-cloud-fallback"
      ? {
          mode: "on-device",
          reason:
            "The Hex on-device speech engine is not installed. Install Hex, then set its path in Settings › Chats › Dictation.",
        }
      : { mode: "cloud", reason: "on-device-engine-missing" };
  }
  const installed = status.models.some(
    (model) => model.id === status.selected.model && model.installed && model.verified,
  );
  if (!installed) {
    return voice.engine !== "auto-with-cloud-fallback"
      ? {
          mode: "on-device",
          reason: "Download a dictation model in Settings › Chats › Dictation before recording.",
        }
      : { mode: "cloud", reason: "on-device-model-missing" };
  }
  return { mode: "on-device", reason: null };
}

export class LocalVoiceUnavailableError extends Error {
  override readonly name = "LocalVoiceUnavailableError";
  /** The HTTP route reports this as a conflict, not a server fault. */
  readonly status = 409;
}

/**
 * Transcribes a validated WAV clip on the host. Returns `null` when the caller
 * should fall back to cloud transcription; throws only when settings forbid an
 * upload ("on-device") or the local engine failed while it was allowed to run.
 */
/** What one dictation request did locally, so the caller never guesses from an error. */
export type LocalVoiceAttempt =
  | { readonly outcome: "transcribed"; readonly result: ServerVoiceTranscriptionResult }
  /** The user chose cloud; nothing was attempted locally, so nothing degraded. */
  | { readonly outcome: "cloud" }
  | {
      /** The user enabled cloud fallback and the local engine could not run. */
      readonly outcome: "fallback";
      readonly reason: string;
    };

/**
 * The transports' only decision: local text, or cloud with the reason the local
 * attempt gave up. Kept as a pure function so both transports share one rule and
 * a fallback can never be silent.
 */
export type VoiceTranscriptionRouting =
  | { readonly kind: "local"; readonly result: ServerVoiceTranscriptionResult }
  | {
      readonly kind: "cloud";
      /** Null when cloud was the chosen engine; a reason when it is a fallback. */
      readonly fallbackReason: string | null;
    };

export function routeVoiceTranscription(attempt: LocalVoiceAttempt): VoiceTranscriptionRouting {
  switch (attempt.outcome) {
    case "transcribed":
      return { kind: "local", result: attempt.result };
    case "cloud":
      return { kind: "cloud", fallbackReason: null };
    case "fallback":
      return { kind: "cloud", fallbackReason: attempt.reason };
  }
}

/** Cloud results carry why they ran, so the client can tell the user. */
export function withFallbackReason(
  result: ServerVoiceTranscriptionResult,
  fallbackReason: string,
): ServerVoiceTranscriptionResult {
  return { ...result, fallbackReason };
}

/** User-facing text for a local failure that must not upload the clip. */
function describeLocalFailure(code: string): string {
  switch (code) {
    case "model-missing":
      return "Download a dictation model in Settings › Chats › Dictation before recording.";
    case "engine-unavailable":
      return "The Hex on-device speech engine is not available on this host.";
    case "empty-transcript":
      return "No speech was detected in that recording.";
    case "busy":
      return "Another dictation is still running.";
    case "cancelled":
      return "Dictation was cancelled.";
    case "timeout":
      return "The on-device dictation engine took too long to finish. Record a shorter clip, or switch Settings › Chats › Dictation to cloud.";
    default:
      return "On-device dictation failed. Record again, or switch Settings › Chats › Dictation to cloud.";
  }
}

/**
 * Attempts on-device dictation and reports the outcome explicitly.
 *
 * On-device is a privacy promise, not a preference: when `voice.engine` is
 * "on-device" **every** failure throws `LocalVoiceUnavailableError` so the
 * transports cannot fall through to an upload. Only opt-in fallback may return
 * `fallback`, and the reason travels with it so the response is not silent.
 */
export async function transcribeVoiceLocally(input: {
  readonly wav: Uint8Array;
  readonly onDeviceOnly?: boolean | undefined;
  readonly stateDirectory: string;
  readonly settings: { readonly voice?: VoiceSettings | undefined };
  readonly signal?: AbortSignal;
  readonly overrides?: LocalVoiceEngineOverrides;
}): Promise<LocalVoiceAttempt> {
  if (input.signal?.aborted) {
    throw new LocalVoiceUnavailableError(describeLocalFailure("cancelled"));
  }
  const voice = voiceSettingsOf(input.settings);
  if (input.onDeviceOnly && voice.engine !== "on-device") {
    throw new LocalVoiceUnavailableError(
      "Dictation settings changed. Record again to use the new settings.",
    );
  }
  if (voice.engine === "cloud") {
    return { outcome: "cloud" };
  }
  const startedAt = Date.now();
  let code: string = "unknown";
  // One catch for everything, including failures outside the engine call (a
  // missing helper, a bad state directory): on-device must not leak a clip
  // because of an error nobody anticipated.
  try {
    const engine = await getLocalVoiceEngine(input.stateDirectory, voice, input.overrides);
    const selection = voice.model.trim()
      ? resolveLocalVoiceSelection(voice)
      : (await voiceStatusForSettings(engine, voice)).selected;
    const text = await engine.transcribe(input.wav, {
      model: selection.model,
      language: selection.language,
      vocabulary: voice.vocabulary,
      vocabularyBoost: voice.vocabularyBoost,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    input.signal?.throwIfAborted();
    return {
      outcome: "transcribed",
      result: { text, engine: "on-device", durationMs: Date.now() - startedAt },
    };
  } catch (error) {
    // Cancellation and contention never authorize an upload. Do not pass
    // arbitrary helper or filesystem error strings into the cloud response.
    const rawCode = (error as { readonly code?: unknown } | null)?.code;
    if (
      input.signal?.aborted ||
      rawCode === "cancelled" ||
      rawCode === "ABORT_ERR" ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      code = "cancelled";
    } else if (rawCode === "busy" || rawCode === "shutdown-failed") {
      code = "busy";
    } else if (isLocalTranscriptionError(error)) {
      code = error.code;
    }
  }
  if (voice.engine !== "auto-with-cloud-fallback" || code === "cancelled" || code === "busy") {
    throw new LocalVoiceUnavailableError(describeLocalFailure(code));
  }
  return { outcome: "fallback", reason: `on-device-${code}` };
}

export async function getLocalVoiceStatus(input: {
  readonly stateDirectory: string;
  readonly settings: { readonly voice?: VoiceSettings | undefined };
  readonly overrides?: LocalVoiceEngineOverrides;
}): Promise<ServerLocalVoiceStatus> {
  const voice = voiceSettingsOf(input.settings);
  const engine = await getLocalVoiceEngine(input.stateDirectory, voice, input.overrides);
  const status = await voiceStatusForSettings(engine, voice);
  const mode = resolveVoiceModeFromStatus(voice, status);
  return {
    available: status.available,
    version: status.version,
    verified: status.verified,
    pinnedVersion: status.pinnedVersion,
    engineSource: status.engineSource,
    unavailableReason: status.unavailableReason,
    models: status.models.map((model) => ({
      id: model.id,
      name: model.name,
      installed: model.installed,
      verified: model.verified,
      downloadBytes: model.downloadBytes,
      languages: model.languages,
      detectsLanguage: model.detectsLanguage,
      realtime: model.realtime,
    })),
    selected: status.selected,
    engine: mode.mode,
    download: status.download,
  };
}

let activeDownload: {
  readonly controller: AbortController;
  readonly engine: LocalTranscription;
  readonly requested: string;
  readonly model: Promise<string>;
  readonly finished: Promise<void>;
} | null = null;

/**
 * Starts a model download in the background. The settings screen polls
 * `getLocalVoiceStatus` for progress; `cancelLocalVoiceModelDownload` aborts.
 */
export async function startLocalVoiceModelDownload(input: {
  readonly stateDirectory: string;
  readonly settings: { readonly voice?: VoiceSettings | undefined };
  readonly model?: string;
  readonly overrides?: LocalVoiceEngineOverrides;
}): Promise<{ readonly started: boolean; readonly model: string }> {
  const voice = voiceSettingsOf(input.settings);
  const cancellation = downloadCancellation;
  const engine = await getLocalVoiceEngine(input.stateDirectory, voice, input.overrides);
  if (cancellation !== downloadCancellation)
    throw new LocalVoiceUnavailableError(describeLocalFailure("cancelled"));
  const requested = input.model?.trim() || voice.model.trim();
  const prior = activeDownload;
  if (
    prior?.engine === engine &&
    prior.requested === requested &&
    !prior.controller.signal.aborted
  ) {
    return { started: false, model: await prior.model };
  }
  prior?.controller.abort();
  const controller = new AbortController();
  // Register cancellation before waiting for an older helper's catalog.
  const selection = requested
    ? Promise.resolve(requested)
    : voiceStatusForSettings(engine, voice).then((status) => status.selected.model);
  const finished = (async () => {
    const model = await selection;
    if (prior) await prior.finished;
    if (controller.signal.aborted) return;
    await engine.prepare({
      model,
      language: resolveHexLanguage(findHexModel(model), voice.language),
      vocabulary: voice.vocabulary,
      vocabularyBoost: voice.vocabularyBoost,
      signal: controller.signal,
    });
  })()
    .catch(() => undefined)
    .finally(() => {
      if (activeDownload?.controller === controller) {
        activeDownload = null;
      }
    });
  activeDownload = { controller, engine, requested, model: selection, finished };
  return { started: true, model: await selection };
}

export function cancelLocalVoiceModelDownload(): void {
  downloadCancellation++;
  activeDownload?.controller.abort();
}
