import { ServerVoiceTranscriptionResult, type NativeApi } from "@synara/contracts";
import { Schema } from "effect";
import { fetchExecutionResource } from "./wsHttpUrl";
import { DICTATION_SAMPLE_RATE } from "./liveDictation";
import type { EncodedVoiceRecordingWav } from "./voiceRecorderEncoding";

// No base64 round trip, cloud fallback, thread, or project metadata for previews.
export async function decodeLocalVoice(wav: EncodedVoiceRecordingWav, signal: AbortSignal) {
  const result = await uploadVoiceBytes(
    {
      provider: "codex",
      cwd: ".",
      onDeviceOnly: true,
      mimeType: "audio/wav",
      sampleRateHz: DICTATION_SAMPLE_RATE,
      durationMs: wav.durationMs,
    },
    new Uint8Array(wav.bytes),
    signal,
  );
  return result.text;
}

export async function requestVoiceTranscriptionUpload(
  input: Parameters<NativeApi["server"]["transcribeVoice"]>[0],
  signal?: AbortSignal,
) {
  const decoded = atob(input.audioBase64);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return uploadVoiceBytes(input, bytes, signal);
}

async function uploadVoiceBytes(
  input: Omit<Parameters<NativeApi["server"]["transcribeVoice"]>[0], "audioBase64">,
  bytes: Uint8Array<ArrayBuffer>,
  signal?: AbortSignal,
) {
  const response = await fetchExecutionResource(
    {
      kind: input.onDeviceOnly ? "on-device-voice-upload" : "voice-upload",
      provider: input.provider,
      cwd: input.cwd,
      mimeType: input.mimeType,
      sampleRateHz: input.sampleRateHz,
      durationMs: input.durationMs,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
    },
    {
      body: bytes,
      ...(signal ? { signal } : {}),
    },
  );
  if (response.status === 404 || response.status === 405) {
    void response.body?.cancel().catch(() => undefined);
    throw new VoiceUploadRouteUnavailableError();
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || !Schema.is(ServerVoiceTranscriptionResult)(payload)) {
    const message =
      payload !== null &&
      typeof payload === "object" &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error
        : response.ok
          ? "The voice transcription service returned an invalid response. Please try again."
          : `Voice transcription failed with status ${response.status}.`;
    throw new Error(message);
  }
  if (input.onDeviceOnly && payload.engine !== "on-device") {
    throw new Error("Unexpected transcription engine");
  }
  return payload;
}

export class VoiceUploadRouteUnavailableError extends Error {}
