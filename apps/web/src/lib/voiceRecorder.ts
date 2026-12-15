// FILE: voiceRecorder.ts
// Purpose: Captures microphone audio in the browser and normalizes it to Remodex-style WAV clips.
// Layer: Client utility hook
// Exports: useVoiceRecorder, formatVoiceRecordingDuration, isVoiceRecordingCancelledError
// Depends on: browser media devices, Web Audio API, the streaming WAV encoder, and FileReader.

import { SERVER_VOICE_TRANSCRIPTION_MAX_CLIP_DURATION_MS } from "@synara/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  encodeVoiceRecordingWav,
  splitVoiceRecordingWav,
  type EncodedVoiceRecordingWav,
} from "./voiceRecorderEncoding";

import { createLiveDictation, DICTATION_SAMPLE_RATE as TARGET_SAMPLE_RATE } from "./liveDictation";
import { decodeLocalVoice } from "./voiceUpload";
const BUFFER_SIZE = 2_048;

export interface VoiceRecordingPayload {
  readonly audioBase64: string;
  readonly mimeType: "audio/wav";
  readonly sampleRateHz: number;
  readonly durationMs: number;
}

interface RecorderRuntime {
  readonly audioContext: AudioContext;
  readonly sourceNode: MediaStreamAudioSourceNode;
  readonly processorNode: ScriptProcessorNode;
  readonly silentGainNode: GainNode;
  readonly stream: MediaStream;
  readonly chunks: Float32Array[];
  // Reset to the first frame with real signal, so the timer and the clip skip
  // the device warm-up (Bluetooth profile switches, cold built-in mics).
  startedAt: number;
  hasAudioSignal: boolean;
  sampleRateHz: number;
}

export const MAX_WAVEFORM_SAMPLES = 160;

class VoiceRecordingCancelledError extends Error {
  override readonly name = "VoiceRecordingCancelledError";
}

export function isVoiceRecordingCancelledError(error: unknown): boolean {
  return error instanceof VoiceRecordingCancelledError;
}

export function formatVoiceRecordingDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

// A background shortcut and a composer must never share a microphone session.
let microphoneOwner: symbol | null = null;

export function useVoiceRecorder() {
  const liveRef = useRef<ReturnType<typeof createLiveDictation> | null>(null);
  const [liveText, setLiveText] = useState<string | null>(null);
  const ownerRef = useRef<symbol | null>(null);
  const runtimeRef = useRef<RecorderRuntime | null>(null);
  const startGenerationRef = useRef(0);
  const pendingRef = useRef<Pick<RecorderRuntime, "stream" | "audioContext"> | null>(null);
  const timerRef = useRef<number | null>(null);
  const waveformLevelsRef = useRef<number[]>([]);
  const waveformLastEmitAtRef = useRef(0);
  const [isRecording, setIsRecording] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [hasAudioSignal, setHasAudioSignal] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [waveformLevels, setWaveformLevels] = useState<number[]>([]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const teardownRuntime = useCallback(async () => {
    if (microphoneOwner === ownerRef.current) microphoneOwner = null;
    ownerRef.current = null;
    startGenerationRef.current += 1;
    // AudioContext.resume can stay pending while Electron is in the background.
    const pending = pendingRef.current;
    pendingRef.current = null;
    pending?.stream.getTracks().forEach((track) => track.stop());
    void pending?.audioContext.close().catch(() => undefined);
    const runtime = runtimeRef.current;
    runtimeRef.current = null;
    clearTimer();
    setIsRecording(false);
    setIsStarting(false);
    setHasAudioSignal(false);

    if (!runtime) {
      setDurationMs(0);
      return null;
    }

    runtime.processorNode.onaudioprocess = null;
    runtime.sourceNode.disconnect();
    runtime.processorNode.disconnect();
    runtime.silentGainNode.disconnect();
    runtime.stream.getTracks().forEach((track) => track.stop());
    // Never reset a newer session when an old AudioContext finishes closing.
    setDurationMs(0);
    await runtime.audioContext.close().catch(() => undefined);
    const sampleRateHz = runtime.sampleRateHz;

    return {
      chunks: runtime.chunks,
      sampleRateHz,
    };
  }, [clearTimer]);

  const startRecording = useCallback(
    async (local?: {
      showWords: boolean;
      warmup?: Promise<unknown> | undefined;
      model?: string | undefined;
      canDecode?: () => boolean;
    }) => {
      if (microphoneOwner) {
        throw new Error("Voice recording is already running.");
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone recording is unavailable in this browser.");
      }

      setLiveText(local?.showWords ? "" : null);
      const owner = Symbol();
      ownerRef.current = owner;
      microphoneOwner = owner;
      const startGeneration = startGenerationRef.current + 1;
      startGenerationRef.current = startGeneration;
      setIsStarting(true);
      const assertStartIsCurrent = () => {
        if (startGenerationRef.current !== startGeneration) {
          throw new VoiceRecordingCancelledError("Voice recording was cancelled.");
        }
      };

      let stream: MediaStream | null = null;
      let audioContext: AudioContext | null = null;
      let sourceNode: MediaStreamAudioSourceNode | null = null;
      let processorNode: ScriptProcessorNode | null = null;
      let silentGainNode: GainNode | null = null;

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            sampleRate: { ideal: TARGET_SAMPLE_RATE },
          },
        });
        assertStartIsCurrent();
        audioContext = createVoiceAudioContext();
        pendingRef.current = { stream, audioContext };
        await audioContext.resume();
        assertStartIsCurrent();

        sourceNode = audioContext.createMediaStreamSource(stream);
        processorNode = audioContext.createScriptProcessor(
          resolveVoiceProcessorBufferSize(audioContext.sampleRate),
          1,
          1,
        );
        silentGainNode = audioContext.createGain();
        silentGainNode.gain.value = 0;

        const runtime: RecorderRuntime = {
          audioContext,
          sourceNode,
          processorNode,
          silentGainNode,
          stream,
          chunks: [],
          startedAt: performance.now(),
          hasAudioSignal: false,
          sampleRateHz: audioContext.sampleRate,
        };

        let showingWords = false;
        const live = local
          ? createLiveDictation(
              runtime.sampleRateHz,
              async (wav, signal) => {
                if (local.canDecode && !local.canDecode())
                  throw new Error("Local host unavailable");
                return decodeLocalVoice(wav, signal);
              },
              (text) => {
                showingWords = true;
                setLiveText(text);
              },
              local,
            )
          : null;
        liveRef.current = live;
        processorNode.onaudioprocess = (event) => {
          const inputBuffer = event.inputBuffer;
          const channelCount = inputBuffer.numberOfChannels;
          const frameCount = inputBuffer.length;
          const monoSamples = new Float32Array(frameCount);

          let sumOfSquares = 0;
          if (channelCount === 1) {
            const channelData = inputBuffer.getChannelData(0);
            for (let sampleIndex = 0; sampleIndex < frameCount; sampleIndex += 1) {
              const sample = channelData[sampleIndex] ?? 0;
              monoSamples[sampleIndex] = sample;
              sumOfSquares += sample * sample;
            }
          } else {
            for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
              const channelData = inputBuffer.getChannelData(channelIndex);
              for (let sampleIndex = 0; sampleIndex < frameCount; sampleIndex += 1) {
                monoSamples[sampleIndex] =
                  (monoSamples[sampleIndex] ?? 0) + (channelData[sampleIndex] ?? 0);
              }
            }
            const normalizer = channelCount > 0 ? channelCount : 1;
            for (let sampleIndex = 0; sampleIndex < frameCount; sampleIndex += 1) {
              const sample = (monoSamples[sampleIndex] ?? 0) / normalizer;
              monoSamples[sampleIndex] = sample;
              sumOfSquares += sample * sample;
            }
          }

          // A device that is still warming up delivers exact digital silence;
          // real input always carries some noise. Drop those frames instead of
          // showing a live recorder that is not hearing anything yet.
          if (!runtime.hasAudioSignal) {
            if (sumOfSquares === 0) {
              return;
            }
            runtime.hasAudioSignal = true;
            runtime.startedAt = performance.now();
            setHasAudioSignal(true);
          }

          runtime.chunks.push(monoSamples);

          const rms = Math.sqrt(sumOfSquares / Math.max(1, monoSamples.length));
          live?.push(runtime.chunks);
          if (showingWords) return;
          const rmsLevel = Math.min(1, rms * 3.2);
          const now = performance.now();
          if (now - waveformLastEmitAtRef.current >= 45) {
            waveformLastEmitAtRef.current = now;
            const nextLevels = [...waveformLevelsRef.current, rmsLevel].slice(
              -MAX_WAVEFORM_SAMPLES,
            );
            waveformLevelsRef.current = nextLevels;
            setWaveformLevels(nextLevels);
          }
        };

        sourceNode.connect(processorNode);
        processorNode.connect(silentGainNode);
        silentGainNode.connect(audioContext.destination);

        // Publish the runtime only while this startup still owns the current
        // generation. This keeps future async setup additions cancellation-safe.
        assertStartIsCurrent();
        runtimeRef.current = runtime;
        pendingRef.current = null;
        setIsStarting(false);
        waveformLevelsRef.current = [];
        waveformLastEmitAtRef.current = 0;
        setWaveformLevels([]);
        setDurationMs(0);
        setIsRecording(true);
        timerRef.current = window.setInterval(() => {
          const activeRuntime = runtimeRef.current;
          if (!activeRuntime?.hasAudioSignal) {
            return;
          }
          setDurationMs(Math.max(0, performance.now() - activeRuntime.startedAt));
        }, 200);
      } catch (error) {
        if (microphoneOwner === owner) microphoneOwner = null;
        processorNode?.disconnect();
        sourceNode?.disconnect();
        silentGainNode?.disconnect();
        if (!audioContext || pendingRef.current?.audioContext === audioContext) {
          stream?.getTracks().forEach((track) => track.stop());
          if (audioContext) {
            pendingRef.current = null;
            await audioContext.close().catch(() => undefined);
          }
        }
        assertStartIsCurrent();
        setIsStarting(false);
        throw error;
      }
    },
    [],
  );

  const stopRecording = useCallback(async () => {
    const live = liveRef.current;
    const recorded = await teardownRuntime();
    if (live && recorded) {
      const transcript = await live.finish(recorded.chunks);
      if (liveRef.current === live) liveRef.current = null;
      if (transcript) return transcript;
    }
    if (!recorded) {
      return null;
    }

    const encoded = encodeVoiceRecordingWav(
      recorded.chunks,
      recorded.sampleRateHz,
      TARGET_SAMPLE_RATE,
    );
    return encoded ? readTranscriptionClips(encoded) : null;
  }, [teardownRuntime]);

  const cancelRecording = useCallback(async () => {
    liveRef.current?.cancel();
    liveRef.current = null;
    setLiveText(null);
    const closing = teardownRuntime();
    waveformLevelsRef.current = [];
    waveformLastEmitAtRef.current = 0;
    // Cancelling with nothing recorded (every thread switch) must not hand the host a
    // fresh empty array to re-render for.
    setWaveformLevels((current) => (current.length === 0 ? current : []));
    await closing;
  }, [teardownRuntime]);

  useEffect(
    () => () => {
      liveRef.current?.cancel();
      void teardownRuntime();
    },
    [teardownRuntime],
  );

  return {
    liveText,
    isRecording,
    isStarting,
    hasAudioSignal,
    durationMs,
    waveformLevels,
    startRecording,
    stopRecording,
    cancelRecording,
  };
}

function createVoiceAudioContext(): AudioContext {
  try {
    return new AudioContext({ latencyHint: "interactive", sampleRate: TARGET_SAMPLE_RATE });
  } catch {
    return new AudioContext({ latencyHint: "interactive" });
  }
}

function resolveVoiceProcessorBufferSize(sampleRateHz: number): number {
  return sampleRateHz > TARGET_SAMPLE_RATE * 1.5 ? BUFFER_SIZE * 2 : BUFFER_SIZE;
}

// Encode one upload at a time so long recordings do not retain all their base64 copies.
async function* readTranscriptionClips(
  wav: EncodedVoiceRecordingWav,
): AsyncIterable<VoiceRecordingPayload> {
  for (const clip of splitVoiceRecordingWav(
    wav,
    TARGET_SAMPLE_RATE,
    SERVER_VOICE_TRANSCRIPTION_MAX_CLIP_DURATION_MS,
  )) {
    // A silent chunk at a two-minute boundary can return "no speech" and
    // discard earlier successful chunks. Only skip exact digital silence.
    if (
      clip !== wav &&
      !new Int16Array(clip.bytes, clip.bytes.byteLength - clip.sampleCount * 2).some(
        (sample) => sample !== 0,
      )
    )
      continue;
    yield {
      audioBase64: await blobToBase64(new Blob([clip.bytes], { type: "audio/wav" })),
      mimeType: "audio/wav",
      sampleRateHz: TARGET_SAMPLE_RATE,
      durationMs: clip.durationMs,
    };
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
        return;
      }
      reject(new Error("Failed to read recorded audio."));
    });
    reader.addEventListener("error", () => {
      reject(reader.error ?? new Error("Failed to read recorded audio."));
    });
    reader.readAsDataURL(blob);
  });
  const commaIndex = dataUrl.indexOf(",");
  return commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
}
