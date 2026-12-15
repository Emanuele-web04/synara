// The embedded Hex service accepts clips for every decoder. Decode one bounded
// snapshot at a time. Only a complete phrase or an exact last frame can replace
// the original recording, which stays available to the normal upload path.
import type { NativeApi } from "@synara/contracts";
import { encodeVoiceRecordingWav, type EncodedVoiceRecordingWav } from "./voiceRecorderEncoding";

type Decode = (wav: EncodedVoiceRecordingWav, signal: AbortSignal) => Promise<string>;
export const DICTATION_SAMPLE_RATE = 24_000;
const PAUSE_SECONDS = 0.42;
const WINDOW_SECONDS = 12;

// Adapted from Hex's SpeechFrames and join_pieces (MIT, see
// packages/hex-stt/ATTRIBUTION.md). The recorder supplies device-rate blocks.
function speechFrames(sampleRate: number) {
  const frameSize = Math.round(sampleRate / 50);
  let floor = -55;
  return (block: Float32Array) => {
    let speech = false;
    let quiet = true;
    for (let start = 0; start < block.length; start += frameSize) {
      const end = Math.min(start + frameSize, block.length);
      let sum = 0;
      let squares = 0;
      for (let i = start; i < end; i++) {
        const value = block[i]!;
        sum += value;
        squares += value * value;
      }
      const count = end - start;
      const energy = squares / count - (sum / count) ** 2;
      const db = 10 * Math.log10(Math.max(1e-18, energy));
      // The floor drops immediately and rises at most 3 dB per second.
      floor = Math.max(-90, Math.min(-55, db, floor + (3 * count) / sampleRate));
      if (db > Math.max(-55, floor + 12)) speech = true;
      if (db > Math.max(-70, floor + 4)) quiet = false;
    }
    return { speech, quiet };
  };
}

const spaceless = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
const wide = /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/u;
export function joinDictationPieces(pieces: readonly string[]): string {
  let result = "";
  for (const raw of pieces) {
    const text = raw.trim();
    if (!text) continue;
    if (result) {
      const before = result.slice(-2).match(/.$/u)?.[0] ?? "";
      const after = String.fromCodePoint(text.codePointAt(0)!);
      if (
        !(
          wide.test(before) ||
          wide.test(after) ||
          (spaceless.test(before) && spaceless.test(after))
        )
      )
        result += " ";
    }
    result += text;
  }
  return result;
}

// Overlap weight loading with microphone setup. A failed warm-up must not
// prevent the normal on-device request from attempting the full recording.
export function warmLocalDictation(server: NativeApi["server"] | undefined) {
  return server
    ?.prewarmVoice?.({ onDeviceOnly: true, provider: "codex", cwd: "." })
    .catch(() => undefined);
}

export function createLiveDictation(
  sampleRate: number,
  decode: Decode,
  show: (text: string) => void,
  options: {
    readonly showWords: boolean;
    readonly canDecode?: () => boolean;
    readonly warmup?: Promise<unknown> | undefined;
    readonly model?: string | undefined;
  } = {
    showWords: true,
  },
) {
  const controller = new AbortController();
  const { signal } = controller;
  const canDecode = () => !signal.aborted && (options.canDecode?.() ?? true);
  // A transport may ignore cancellation. Stop must still settle on Escape.
  async function waitForDecode<T>(task: Promise<T>): Promise<T> {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      void task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }
  // Whisper can take seconds even on short clips. Prefer complete phrases
  // there, and skip speculative updates entirely when the user wants bars.
  const interval = !options.showWords
    ? Infinity
    : options.model === "whisper_large_v3_turbo"
      ? 4
      : 0.85;
  const windowSize = WINDOW_SECONDS * sampleRate;
  let pending: Promise<void> | undefined;
  // Keep measuring frames while the model loads. The first preview should
  // describe the current recording, not the first second queued behind startup.
  let loading = Boolean(options.warmup);
  const ready = () => {
    loading = false;
  };
  void options.warmup?.then(ready, ready);
  let misses = 0;
  let stopped = false;
  let samples = 0;
  const measure = speechFrames(sampleRate);
  let heardSpeech = false;
  let quietSamples = 0;
  let lastSound = 0;
  let nextPreview = interval * sampleRate;
  let committed = "";
  let start = 0;
  let committedSamples = 0;
  let last: { end: number; text: string } | undefined;

  function preview(chunks: readonly Float32Array[], pause: boolean) {
    const end = chunks.length;
    const snapshotSamples = samples;
    let from = end;
    let size = 0;
    while (from > start && size + chunks[from - 1]!.length <= windowSize) {
      size += chunks[--from]!.length;
    }
    const wav = encodeVoiceRecordingWav(chunks.slice(from), sampleRate, DICTATION_SAMPLE_RATE);
    if (!wav) return;
    const began = performance.now();
    nextPreview = samples + interval * sampleRate;
    pending = decode(wav, signal)
      .then((value) => {
        if (!canDecode()) return;
        const text = value.trim();
        // A very short first preview can be empty. Allow the next snapshot
        // to include more speech, without retrying a broken decoder forever.
        if (!text) {
          misses++;
          return;
        }
        misses = 0;
        const line = joinDictationPieces([committed, text]);
        if (!stopped && options.showWords) show(line);
        // A rolling tail may be shown, but cannot stand in for the full phrase.
        if (from !== start) return;
        last = { end, text: line };
        if (pause) {
          committed = line;
          start = end;
          committedSamples = snapshotSamples;
        }
      })
      .catch(() => {
        misses++;
      })
      .finally(() => {
        pending = undefined;
        // Never enqueue backlogged previews while the engine is warming up.
        const cooldown = Math.min(2, (performance.now() - began) / 2000);
        nextPreview = Math.max(nextPreview, samples + cooldown * sampleRate);
      });
  }

  return {
    push(chunks: readonly Float32Array[]) {
      if (stopped || signal.aborted || misses >= 2) return;
      const block = chunks[chunks.length - 1]!;
      samples += block.length;
      const { speech, quiet } = measure(block);
      if (speech) heardSpeech = true;
      if (!quiet) lastSound = chunks.length;
      quietSamples = quiet ? quietSamples + block.length : 0;
      // Do not let a long gap push earlier words out of the preview window.
      // Keep a block of pre-roll and all original samples for recovery.
      if (
        quiet &&
        !heardSpeech &&
        !pending &&
        !misses &&
        lastSound <= start &&
        samples - committedSamples > PAUSE_SECONDS * sampleRate
      ) {
        start = chunks.length - 1;
        committedSamples = samples - block.length;
        nextPreview = samples + interval * sampleRate;
      }
      const pause = heardSpeech && quietSamples >= PAUSE_SECONDS * sampleRate;
      if (loading || pending || !heardSpeech || (!pause && samples < nextPreview)) return;
      if (!canDecode()) return;
      if (pause) {
        heardSpeech = false;
        // A preview can finish while the pause is being confirmed. If only
        // silence followed it, reuse it instead of decoding those words twice.
        if (!misses && last && lastSound <= last.end) {
          committed = last.text;
          start = chunks.length;
          committedSamples = samples;
          return;
        }
      }
      preview(chunks, pause);
    },
    cancel() {
      controller.abort();
    },
    async finish(chunks: readonly Float32Array[]): Promise<string | null> {
      stopped = true;
      if (pending) await waitForDecode(pending);
      signal.throwIfAborted();
      if (!canDecode() || misses || !last) return null;
      if (last.end === chunks.length || lastSound <= last.end) return last.text;
      if (!committed) return null;
      // Keep every frame received during inference. An ambiguous or long
      // tail falls back to the original, including the committed prefix.
      if (!heardSpeech || samples - committedSamples > windowSize) return null;
      const wav = encodeVoiceRecordingWav(chunks.slice(start), sampleRate, DICTATION_SAMPLE_RATE);
      if (!wav || wav.sampleCount > WINDOW_SECONDS * DICTATION_SAMPLE_RATE) return null;
      const text = await waitForDecode(decode(wav, signal).catch(() => ""));
      signal.throwIfAborted();
      return canDecode() && text.trim() ? joinDictationPieces([committed, text]) : null;
    },
  };
}
