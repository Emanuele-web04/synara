// FILE: useComposerVoiceController.test.ts
// Purpose: Covers voice transcription request identity and recorder action guards.
// Layer: Chat composer hook tests

import { DEFAULT_SERVER_SETTINGS, ProjectId, ThreadId, type ProviderKind } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reactHarness = vi.hoisted(() => {
  interface HookSlot {
    value?: unknown;
    deps?: readonly unknown[];
    cleanup?: () => void;
  }

  let slots: HookSlot[] = [];
  let cursor = 0;

  const nextSlot = () => {
    const index = cursor;
    cursor += 1;
    slots[index] ??= {};
    return slots[index]!;
  };
  const depsEqual = (left: readonly unknown[] | undefined, right: readonly unknown[]) =>
    left !== undefined &&
    left.length === right.length &&
    left.every((value, index) => Object.is(value, right[index]));
  const runEffect = (effect: () => void | (() => void), deps: readonly unknown[]) => {
    const slot = nextSlot();
    if (depsEqual(slot.deps, deps)) {
      return;
    }
    slot.cleanup?.();
    slot.deps = deps;
    const cleanup = effect();
    if (cleanup) {
      slot.cleanup = cleanup;
    } else {
      delete slot.cleanup;
    }
  };

  return {
    beginRender() {
      cursor = 0;
    },
    reset() {
      slots = [];
      cursor = 0;
    },
    unmount() {
      for (const slot of slots.toReversed()) {
        slot.cleanup?.();
      }
    },
    useEffect: runEffect,
    useLayoutEffect: runEffect,
    useRef<T>(initialValue: T) {
      const slot = nextSlot();
      slot.value ??= { current: initialValue };
      return slot.value as { current: T };
    },
    useState<T>(initialValue: T) {
      const slot = nextSlot();
      if (!("value" in slot)) {
        slot.value = initialValue;
      }
      const setValue = (next: T | ((current: T) => T)) => {
        slot.value =
          typeof next === "function" ? (next as (current: T) => T)(slot.value as T) : next;
      };
      return [slot.value as T, setValue] as const;
    },
  };
});

const recorder = vi.hoisted(() => ({
  isRecording: true,
  startRecording: vi.fn<(options?: { canDecode: () => boolean }) => Promise<void>>(),
  stopRecording: vi.fn(),
  cancelRecording: vi.fn<() => Promise<void>>(),
}));

const nativeApi = vi.hoisted(() => ({
  prewarmVoice: vi.fn(),
  transcribeVoice: vi.fn(),
  available: true,
}));

const toast = vi.hoisted(() => ({ add: vi.fn(), reportIssue: vi.fn() }));
const voiceAvailability = vi.hoisted(() => ({
  canStartVoiceNotes: true,
  showVoiceNotesControl: true,
}));

vi.mock("react", () => ({
  useEffect: reactHarness.useEffect,
  useLayoutEffect: reactHarness.useLayoutEffect,
  useRef: reactHarness.useRef,
  useState: reactHarness.useState,
}));

vi.mock("../../hooks/useDictationPreferences", () => ({
  useDictationPreferences: () => [{ showWords: true }],
}));

vi.mock("../../lib/voiceRecorder", () => ({
  formatVoiceRecordingDuration: () => "0:00",
  isVoiceRecordingCancelledError: (error: unknown) =>
    error instanceof Error && error.name === "VoiceRecordingCancelledError",
  useVoiceRecorder: () => ({
    isRecording: recorder.isRecording,
    isStarting: false,
    hasAudioSignal: true,
    durationMs: 0,
    waveformLevels: [],
    startRecording: recorder.startRecording,
    stopRecording: recorder.stopRecording,
    cancelRecording: recorder.cancelRecording,
  }),
}));

vi.mock("../../nativeApi", () => ({
  readNativeApi: () =>
    nativeApi.available
      ? {
          server: {
            prewarmVoice: nativeApi.prewarmVoice,
            transcribeVoice: nativeApi.transcribeVoice,
          },
        }
      : null,
}));

const localVoice = vi.hoisted(() => ({ ready: false }));

vi.mock("../../localVoiceStatusStore", () => ({
  useLocalVoiceStatusSync: () => {},
  useOnDeviceDictationReady: () => localVoice.ready,
}));

vi.mock("../ui/toast", () => ({ toastManager: toast, reportToastIssue: toast.reportIssue }));

vi.mock("../ChatView.logic", () => ({
  deriveComposerVoiceState: () => ({ ...voiceAvailability }),
  describeVoiceRecordingStartError: (error: unknown) => String(error),
  isVoiceAuthExpiredMessage: (message: string) => message.includes("expired"),
  sanitizeVoiceErrorMessage: (message: string) => message,
}));

import type { Project } from "../../types";
import {
  useComposerVoiceController,
  type UseComposerVoiceControllerOptions,
  type UseComposerVoiceControllerResult,
} from "./useComposerVoiceController";

const THREAD_A = ThreadId.makeUnsafe("thread-a");
const THREAD_B = ThreadId.makeUnsafe("thread-b");
const PROJECT: Project = {
  id: ProjectId.makeUnsafe("project-a"),
  kind: "project",
  name: "Project",
  remoteName: "Project",
  folderName: "project",
  localName: null,
  cwd: "/workspace/project",
  defaultModelSelection: null,
  expanded: true,
  scripts: [],
};
const AUDIO_PAYLOAD = {
  audioBase64: "audio",
  mimeType: "audio/wav" as const,
  sampleRateHz: 24_000,
  durationMs: 500,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("useComposerVoiceController", () => {
  let options: UseComposerVoiceControllerOptions;
  let result: UseComposerVoiceControllerResult;

  const render = (overrides: Partial<UseComposerVoiceControllerOptions> = {}) => {
    options = { ...options, ...overrides };
    reactHarness.beginRender();
    result = useComposerVoiceController(options);
    return result;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    reactHarness.reset();
    recorder.isRecording = true;
    recorder.startRecording.mockReset().mockResolvedValue(undefined);
    recorder.stopRecording.mockReset().mockResolvedValue([AUDIO_PAYLOAD]);
    recorder.cancelRecording.mockReset().mockResolvedValue(undefined);
    nativeApi.prewarmVoice.mockReset().mockResolvedValue({ ready: true });
    nativeApi.transcribeVoice.mockReset().mockResolvedValue({ text: "transcribed once" });
    nativeApi.available = true;
    voiceAvailability.canStartVoiceNotes = true;
    voiceAvailability.showVoiceNotesControl = true;
    localVoice.ready = false;
    toast.add.mockReset();
    toast.reportIssue.mockReset();
    options = {
      activeProject: PROJECT,
      activeThreadId: THREAD_A,
      threadId: THREAD_A,
      selectedProvider: "codex",
      selectedProviderInstanceId: "codex",
      voiceProviderInstanceId: "codex",
      activeProviderStatus: null,
      voice: { ...DEFAULT_SERVER_SETTINGS.voice, engine: "auto-with-cloud-fallback" },
      pendingUserInputCount: 0,
      onTranscriptReady: vi.fn(),
      refreshVoiceStatus: vi.fn(),
    };
    render();
    await Promise.resolve();
    recorder.cancelRecording.mockClear();
  });

  it("inserts one transcript with the text from every clip in recording order", async () => {
    recorder.stopRecording.mockResolvedValueOnce([
      AUDIO_PAYLOAD,
      { ...AUDIO_PAYLOAD, audioBase64: "second clip" },
    ]);
    nativeApi.transcribeVoice
      .mockResolvedValueOnce({ text: "First clip." })
      .mockResolvedValueOnce({ text: "Second clip." });

    await expect(result.submitComposerVoiceRecording()).resolves.toBe(true);
    expect(nativeApi.transcribeVoice).toHaveBeenCalledTimes(2);
    expect(options.onTranscriptReady).toHaveBeenCalledTimes(1);
    expect(options.onTranscriptReady).toHaveBeenCalledWith("First clip. Second clip.");
  });

  it.each([null, "   ", [], [AUDIO_PAYLOAD]].map((clips) => ({ clips })))(
    "does not submit a draft for an empty result from $clips",
    async ({ clips }) => {
      recorder.stopRecording.mockResolvedValueOnce(clips);
      nativeApi.transcribeVoice.mockResolvedValueOnce({ text: "  " });
      await expect(result.submitComposerVoiceRecording()).resolves.toBe(false);
      expect(options.onTranscriptReady).not.toHaveBeenCalled();
      expect(toast.add).toHaveBeenCalledWith({ type: "warning", title: "No audio was captured." });
    },
  );

  it("ignores duplicate starts and a stale microphone grant after navigation", async () => {
    recorder.isRecording = false;
    render();
    const startup = deferred<void>();
    recorder.startRecording.mockReturnValueOnce(startup.promise);
    const first = result.startComposerVoiceRecording();
    const duplicate = result.startComposerVoiceRecording();
    render({ threadId: THREAD_B });
    startup.resolve();
    await Promise.all([first, duplicate]);
    expect(recorder.startRecording).toHaveBeenCalledOnce();
    expect(nativeApi.prewarmVoice).not.toHaveBeenCalled();
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("keeps local audio across refreshes and drops stale previews after a language change", async () => {
    recorder.isRecording = false;
    localVoice.ready = true;
    render({ voice: DEFAULT_SERVER_SETTINGS.voice });
    await result.startComposerVoiceRecording();
    const { canDecode } = recorder.startRecording.mock.calls[0]![0]!;
    recorder.isRecording = true;
    localVoice.ready = false;
    voiceAvailability.canStartVoiceNotes = false;
    render({ voice: { ...DEFAULT_SERVER_SETTINGS.voice } });
    expect(canDecode()).toBe(true);
    render({ voice: { ...DEFAULT_SERVER_SETTINGS.voice, language: "ja" } });
    expect(canDecode()).toBe(false);
    render({ voice: { ...DEFAULT_SERVER_SETTINGS.voice, engine: "cloud" } });
    expect(recorder.cancelRecording).not.toHaveBeenCalled();
    await expect(result.submitComposerVoiceRecording()).resolves.toBe(true);
    expect(nativeApi.transcribeVoice.mock.calls[0]![0].onDeviceOnly).toBe(true);
  });

  it("only drains a recording once for two simultaneous stops", async () => {
    const first = result.submitComposerVoiceRecording();
    const duplicate = result.submitComposerVoiceRecording();
    expect(await Promise.all([first, duplicate])).toEqual([true, false]);
    expect(recorder.stopRecording).toHaveBeenCalledOnce();
    expect(options.onTranscriptReady).toHaveBeenCalledOnce();
  });

  it("announces when a recording fell back to cloud transcription", async () => {
    nativeApi.transcribeVoice.mockResolvedValueOnce({
      text: "cloud transcript",
      engine: "cloud",
      fallbackReason: "on-device-model-missing",
    });

    await expect(result.submitComposerVoiceRecording()).resolves.toBe(true);

    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "Transcribed with ChatGPT",
      }),
    );
  });

  it("discards the active recording without stopping or transcribing it", () => {
    result.cancelComposerVoiceRecording();

    expect(recorder.cancelRecording).toHaveBeenCalledTimes(1);
    expect(recorder.stopRecording).not.toHaveBeenCalled();
    expect(nativeApi.transcribeVoice).not.toHaveBeenCalled();
    expect(options.onTranscriptReady).not.toHaveBeenCalled();
  });

  it("starts a local-only voice note without contacting the cloud adapter", async () => {
    recorder.isRecording = false;
    localVoice.ready = true;
    render({ voice: DEFAULT_SERVER_SETTINGS.voice });

    await result.startComposerVoiceRecording();

    expect(recorder.startRecording).toHaveBeenCalledWith({
      showWords: true,
      model: "",
      canDecode: expect.any(Function),
      warmup: expect.any(Promise),
    });
    expect(nativeApi.prewarmVoice).toHaveBeenCalledWith({
      onDeviceOnly: true,
      provider: "codex",
      cwd: ".",
    });
  });

  it.each(["thread", "provider", "instance", "cancel"] as const)(
    "ignores a stale transcription after %s changes",
    async (staleCause) => {
      const transcription = deferred<{ text: string }>();
      recorder.stopRecording.mockResolvedValueOnce([AUDIO_PAYLOAD, AUDIO_PAYLOAD]);
      nativeApi.transcribeVoice.mockReturnValueOnce(transcription.promise);

      const submission = result.submitComposerVoiceRecording();
      await vi.waitFor(() => expect(nativeApi.transcribeVoice).toHaveBeenCalledTimes(1));

      if (staleCause === "thread") {
        render({ activeThreadId: THREAD_B, threadId: THREAD_B });
      } else if (staleCause === "provider") {
        render({
          selectedProvider: "claudeAgent" as ProviderKind,
          selectedProviderInstanceId: "claudeAgent",
        });
      } else if (staleCause === "instance") {
        render({ selectedProviderInstanceId: "codex_work" });
      } else {
        result.cancelComposerVoiceRecording();
      }

      expect(nativeApi.transcribeVoice.mock.calls[0]![1].signal.aborted).toBe(true);
      transcription.resolve({ text: "stale" });
      await expect(submission).resolves.toBe(false);
      expect(nativeApi.transcribeVoice).toHaveBeenCalledTimes(1);
      render();

      expect(options.onTranscriptReady).not.toHaveBeenCalled();
      expect(result.isVoiceTranscribing).toBe(false);
    },
  );

  it("does not surface recorder startup cancellation as an error", async () => {
    recorder.isRecording = false;
    recorder.startRecording.mockRejectedValueOnce(
      Object.assign(new Error("Voice recording was cancelled."), {
        name: "VoiceRecordingCancelledError",
      }),
    );
    render();

    await result.startComposerVoiceRecording();

    expect(toast.add).not.toHaveBeenCalled();
    expect(toast.reportIssue).not.toHaveBeenCalled();
    expect(nativeApi.prewarmVoice).not.toHaveBeenCalled();
  });

  it("surfaces a genuine browser AbortError from microphone startup", async () => {
    recorder.isRecording = false;
    recorder.startRecording.mockRejectedValueOnce(
      new DOMException("The microphone could not start.", "AbortError"),
    );
    render();

    await result.startComposerVoiceRecording();

    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not start recording" }),
    );
  });

  it("invalidates an in-flight transcript when the composer unmounts", async () => {
    const transcription = deferred<{ text: string }>();
    nativeApi.transcribeVoice.mockReturnValueOnce(transcription.promise);

    const submission = result.submitComposerVoiceRecording();
    await vi.waitFor(() => expect(nativeApi.transcribeVoice).toHaveBeenCalledTimes(1));
    reactHarness.unmount();
    transcription.resolve({ text: "stale after unmount" });
    await submission;

    expect(options.onTranscriptReady).not.toHaveBeenCalled();
  });

  it("blocks submit and cancel until the configured action-arm delay elapses", async () => {
    let now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    recorder.isRecording = false;
    render({ actionArmDelayMs: 250, onGuardWarning: vi.fn() });

    await result.startComposerVoiceRecording();
    recorder.isRecording = true;
    render();
    recorder.cancelRecording.mockClear();
    now = 1_100;

    await result.submitComposerVoiceRecording();
    result.cancelComposerVoiceRecording();

    expect(recorder.stopRecording).not.toHaveBeenCalled();
    expect(recorder.cancelRecording).not.toHaveBeenCalled();
    expect(options.onGuardWarning).toHaveBeenCalledTimes(2);
  });

  it("refreshes status for expired auth and keeps the refresh action available", async () => {
    nativeApi.transcribeVoice.mockRejectedValueOnce(new Error("session expired"));

    await expect(result.submitComposerVoiceRecording()).resolves.toBe(false);

    expect(toast.reportIssue).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        code: "voice.transcribe.failed",
        reason: "auth",
      }),
    );
    expect(options.refreshVoiceStatus).toHaveBeenCalledTimes(1);
    const failureToast = toast.add.mock.calls.at(-1)?.[0];
    expect(failureToast).toMatchObject({
      title: "Sign in to ChatGPT again",
      actionProps: { children: "Refresh status" },
    });
    failureToast?.actionProps?.onClick();
    expect(options.refreshVoiceStatus).toHaveBeenCalledTimes(2);
  });

  it("cancels and invalidates transcription when voice becomes unavailable", async () => {
    const transcription = deferred<{ text: string }>();
    nativeApi.transcribeVoice.mockReturnValueOnce(transcription.promise);
    recorder.cancelRecording.mockImplementationOnce(async () => {
      recorder.isRecording = false;
    });

    const submission = result.submitComposerVoiceRecording();
    await vi.waitFor(() => expect(nativeApi.transcribeVoice).toHaveBeenCalledTimes(1));

    voiceAvailability.canStartVoiceNotes = false;
    render({
      activeProviderStatus: {
        provider: "codex",
        driver: "codex",
        instanceId: "codex",
        status: "error",
        available: false,
        authStatus: "unauthenticated",
        voiceTranscriptionAvailable: false,
        checkedAt: "2026-07-20T00:00:00.000Z",
      },
    });
    await vi.waitFor(() => expect(recorder.cancelRecording).toHaveBeenCalledTimes(1));
    render();

    expect(result.isVoiceRecording).toBe(false);
    expect(result.isVoiceTranscribing).toBe(false);

    transcription.resolve({ text: "stale after availability loss" });
    await submission;
    expect(options.onTranscriptReady).not.toHaveBeenCalled();
  });

  it("does not let an older availability cancellation clear a newer transcription", async () => {
    const firstTranscription = deferred<{ text: string }>();
    const secondTranscription = deferred<{ text: string }>();
    const cancellation = deferred<void>();
    nativeApi.transcribeVoice
      .mockReturnValueOnce(firstTranscription.promise)
      .mockReturnValueOnce(secondTranscription.promise);
    recorder.cancelRecording.mockReturnValueOnce(cancellation.promise);

    const firstSubmission = result.submitComposerVoiceRecording();
    await vi.waitFor(() => expect(nativeApi.transcribeVoice).toHaveBeenCalledTimes(1));

    voiceAvailability.canStartVoiceNotes = false;
    render();
    await vi.waitFor(() => expect(recorder.cancelRecording).toHaveBeenCalledTimes(1));

    voiceAvailability.canStartVoiceNotes = true;
    render();
    const secondSubmission = result.submitComposerVoiceRecording();
    await vi.waitFor(() => expect(nativeApi.transcribeVoice).toHaveBeenCalledTimes(2));

    cancellation.resolve();
    await cancellation.promise;
    render();
    expect(result.isVoiceTranscribing).toBe(true);

    firstTranscription.resolve({ text: "stale first transcript" });
    secondTranscription.resolve({ text: "current second transcript" });
    await expect(Promise.all([firstSubmission, secondSubmission])).resolves.toEqual([false, true]);

    expect(options.onTranscriptReady).toHaveBeenCalledTimes(1);
    expect(options.onTranscriptReady).toHaveBeenCalledWith("current second transcript");
  });
});
