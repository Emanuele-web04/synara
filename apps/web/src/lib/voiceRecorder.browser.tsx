// FILE: voiceRecorder.browser.tsx
// Purpose: Verifies microphone startup cancellation against real React/browser scheduling.
// Layer: Web browser test
// Depends on: vitest browser hooks and mocked browser media/Web Audio primitives.

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import {
  isVoiceRecordingCancelledError,
  useVoiceRecorder,
  type VoiceRecordingPayload,
} from "./voiceRecorder";

const fakeAudioNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });

describe("useVoiceRecorder", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not activate recording after cancellation during AudioContext resume", async () => {
    let resolveResume!: () => void;
    const resume = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveResume = resolve;
        }),
    );
    const close = vi.fn(async () => undefined);

    class DeferredAudioContext {
      readonly resume = resume;
      readonly close = close;
    }

    const stopTrack = vi.fn();
    const stream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(stream);
    vi.stubGlobal("AudioContext", DeferredAudioContext);

    const hook = await renderHook(() => useVoiceRecorder());
    const starting = hook.result.current.startRecording();
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));

    await hook.result.current.cancelRecording();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    resolveResume();

    await expect(starting).rejects.toSatisfy(isVoiceRecordingCancelledError);
    expect(hook.result.current.isRecording).toBe(false);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);

    await hook.unmount();
  });

  it.each([
    {
      length: "sub-PCM silence",
      firstLevel: 0.000001,
      tail: 0,
      firstFrameSamples: 2048,
      expectedClipSamples: [],
    },
    { length: "short", tail: 0, firstFrameSamples: 2_048, expectedClipSamples: [4_096] },
    {
      length: "long",
      firstFrameSamples: 2_878_976,
      tail: 0.1,
      expectedClipSamples: [2_880_000, 1_024],
    },
    {
      length: "long with a silent final clip",
      firstFrameSamples: 2_878_976,
      tail: 0,
      expectedClipSamples: [2_880_000],
    },
  ])(
    "keeps $length recording audio after warm-up within the clip limit",
    async ({ firstLevel = 0.25, firstFrameSamples, expectedClipSamples, tail = 0 }) => {
      let processor!: { onaudioprocess: ((event: unknown) => void) | null };

      class FakeAudioContext {
        readonly sampleRate = 24_000;
        readonly destination = {};
        readonly resume = vi.fn(async () => undefined);
        readonly close = vi.fn(async () => undefined);
        createMediaStreamSource() {
          return fakeAudioNode();
        }
        createScriptProcessor() {
          processor = { ...fakeAudioNode(), onaudioprocess: null };
          return processor;
        }
        createGain() {
          return { ...fakeAudioNode(), gain: { value: 1 } };
        }
      }

      const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
      vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(stream);
      vi.stubGlobal("AudioContext", FakeAudioContext);
      const frame = (value: number, sampleCount = 2_048) => {
        const samples = new Float32Array(sampleCount).fill(value);
        processor.onaudioprocess?.({
          inputBuffer: {
            numberOfChannels: 1,
            length: samples.length,
            getChannelData: () => samples,
          },
        });
      };

      const hook = await renderHook(() => useVoiceRecorder());
      await hook.result.current.startRecording();
      await vi.waitFor(() => expect(hook.result.current.isRecording).toBe(true));
      expect(hook.result.current.isStarting).toBe(false);

      frame(0);
      frame(0);
      await hook.rerender();
      expect(hook.result.current.hasAudioSignal).toBe(false);
      expect(hook.result.current.waveformLevels).toEqual([]);

      frame(firstLevel, firstFrameSamples);
      await vi.waitFor(() => expect(hook.result.current.hasAudioSignal).toBe(true));
      frame(tail);

      const payload = await hook.result.current.stopRecording();
      if (typeof payload === "string") throw new Error("Expected audio clips");
      const clips: VoiceRecordingPayload[] = [];
      for await (const clip of payload ?? []) {
        clips.push(clip);
      }
      expect(clips).toHaveLength(expectedClipSamples.length);
      for (const [index, clip] of clips.entries()) {
        // Read the data length from each WAV header so a truncated upload cannot pass on metadata alone.
        const audio = atob(clip.audioBase64);
        const header = Uint8Array.from(audio.slice(0, 44), (byte) => byte.charCodeAt(0));
        const dataBytes = expectedClipSamples[index]! * 2;
        expect(new DataView(header.buffer).getUint32(40, true)).toBe(dataBytes);
        expect(audio.length).toBe(44 + dataBytes);
        expect(clip.durationMs).toBe(Math.round((expectedClipSamples[index]! * 1_000) / 24_000));
        expect(clip.durationMs).toBeLessThanOrEqual(120_000);
      }
      // A silent clip skips FileReader, so Stop may settle before React commits.
      await hook.rerender();
      expect(hook.result.current.hasAudioSignal).toBe(false);

      await hook.unmount();
    },
  );

  it("returns no clip when the device never delivers audio", async () => {
    let processor!: { onaudioprocess: ((event: unknown) => void) | null };

    class SilentAudioContext {
      readonly sampleRate = 24_000;
      readonly destination = {};
      readonly resume = vi.fn(async () => undefined);
      readonly close = vi.fn(async () => undefined);
      createMediaStreamSource() {
        return fakeAudioNode();
      }
      createScriptProcessor() {
        processor = { ...fakeAudioNode(), onaudioprocess: null };
        return processor;
      }
      createGain() {
        return { ...fakeAudioNode(), gain: { value: 1 } };
      }
    }

    const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(stream);
    vi.stubGlobal("AudioContext", SilentAudioContext);

    const hook = await renderHook(() => useVoiceRecorder());
    await hook.result.current.startRecording();
    const silence = new Float32Array(2_048);
    processor.onaudioprocess?.({
      inputBuffer: { numberOfChannels: 1, length: silence.length, getChannelData: () => silence },
    });

    await expect(hook.result.current.stopRecording()).resolves.toBeNull();

    await hook.unmount();
  });
});
