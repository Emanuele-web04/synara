import { describe, expect, it, vi } from "vitest";

import { ServerSettings, ServerSettingsPatch, type VoiceSettings } from "@synara/contracts";
import { Schema } from "effect";
import {
  LocalTranscriptionError,
  type LocalTranscription,
  type LocalTranscriptionErrorCode,
  type LocalVoiceModelStatus,
} from "@synara/hex-stt";

import {
  LocalVoiceUnavailableError,
  cancelLocalVoiceModelDownload,
  getLocalVoiceStatus,
  getLocalVoiceEngine,
  closeLocalVoiceEngine,
  prewarmLocalVoice,
  resolveVoiceTranscriptionMode,
  routeVoiceTranscription,
  startLocalVoiceModelDownload,
  transcribeVoiceLocally,
  withFallbackReason,
} from "./localVoice";

const stateDirectory = "/tmp/synara-local-voice-test";

it("defaults to local-only and requires a distinguishable saved choice to permit cloud", () => {
  const decode = Schema.decodeUnknownSync(ServerSettings);
  expect(decode({}).voice.engine).toBe("on-device");
  expect(decode({ voice: { engine: "auto" } }).voice.engine).toBe("on-device");
  expect(decode({ voice: { engine: "cloud" } }).voice.engine).toBe("cloud");
  expect(decode({ voice: { engine: "auto-with-cloud-fallback" } }).voice.engine).toBe(
    "auto-with-cloud-fallback",
  );
  expect(Schema.decodeUnknownSync(ServerSettingsPatch)({ voice: { engine: "auto" } })).toEqual({
    voice: { engine: "on-device" },
  });
});

function voiceSettings(overrides: Partial<VoiceSettings> = {}): VoiceSettings {
  return {
    engine: "auto-with-cloud-fallback",
    model: "",
    language: "",
    vocabulary: [],
    vocabularyBoost: "normal",
    enginePath: "",
    ...overrides,
  };
}

function modelStatus(installed: boolean, id = "parakeet_unified_en"): LocalVoiceModelStatus {
  return {
    id,
    name: "Parakeet Unified English",
    installed,
    verified: installed,
    downloadBytes: 731_357_568,
    languages: ["en"],
    detectsLanguage: false,
    realtime: "~163x",
  };
}

function fakeEngine(input: {
  readonly available?: boolean;
  readonly installed?: boolean;
  readonly text?: string;
  readonly error?: Error;
  readonly modelId?: string;
}) {
  const transcribe = vi.fn(async () => {
    if (input.error) {
      throw input.error;
    }
    return input.text ?? "hello from the device";
  });
  const prepare = vi.fn(async () => undefined);
  const engine = {
    ensureEngine: async () => ({
      available: input.available ?? true,
      command:
        (input.available ?? true) ? (["/usr/bin/hex", "service", "--embedded"] as const) : null,
      executable: (input.available ?? true) ? "/usr/bin/hex" : null,
      source: "path" as const,
      reason: (input.available ?? true) ? ("ok" as const) : ("not-found" as const),
      searched: [],
    }),
    listModels: async () => [modelStatus(input.installed ?? true, input.modelId)],
    getStatus: async () => ({
      available: input.available ?? true,
      version: "3.6.1",
      verified: true,
      pinnedVersion: "3.6.1",
      engineSource: "path" as const,
      unavailableReason: (input.available ?? true) ? null : "not installed",
      models: [modelStatus(input.installed ?? true, input.modelId)],
      selected: { model: input.modelId ?? "parakeet_unified_en", language: "en" },
      download: { state: "idle" as const },
    }),
    transcribe,
    prepare,
    close: vi.fn(async () => undefined),
  };
  return { engine, transcribe, prepare };
}

const overrides = (engine: unknown) => ({
  createEngine: () => engine as LocalTranscription,
});

describe("resolveVoiceTranscriptionMode", () => {
  it("keeps the cloud path when the user chose cloud", async () => {
    const { engine } = fakeEngine({ available: true });
    const mode = await resolveVoiceTranscriptionMode({
      stateDirectory,
      settings: { voice: voiceSettings({ engine: "cloud" }) },
      overrides: overrides(engine),
    });
    expect(mode).toEqual({ mode: "cloud", reason: null });
  });

  it("falls back to cloud on auto when the engine is missing", async () => {
    const { engine } = fakeEngine({ available: false });
    const mode = await resolveVoiceTranscriptionMode({
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    });
    expect(mode).toEqual({ mode: "cloud", reason: "on-device-engine-missing" });
  });

  it("refuses to imply local when auto has no model downloaded", async () => {
    const { engine } = fakeEngine({ available: true, installed: false });
    const mode = await resolveVoiceTranscriptionMode({
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    });
    expect(mode).toEqual({ mode: "cloud", reason: "on-device-model-missing" });
  });

  it("stays on-device when the mode forbids upload and nothing is ready", async () => {
    const { engine } = fakeEngine({ available: false });
    const mode = await resolveVoiceTranscriptionMode({
      stateDirectory,
      settings: { voice: voiceSettings({ engine: "on-device" }) },
      overrides: overrides(engine),
    });
    expect(mode.mode).toBe("on-device");
    expect(mode.reason).toContain("not installed");
  });

  it("uses the on-device engine when the model is installed", async () => {
    const { engine } = fakeEngine({ available: true, installed: true });
    const mode = await resolveVoiceTranscriptionMode({
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    });
    expect(mode).toEqual({ mode: "on-device", reason: null });
  });
});

describe("transcribeVoiceLocally", () => {
  it("returns on-device text with the elapsed time", async () => {
    const { engine, transcribe } = fakeEngine({ text: "ship the patch" });
    const result = await transcribeVoiceLocally({
      wav: new Uint8Array(96),
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    });
    expect(result).toMatchObject({
      outcome: "transcribed",
      result: { text: "ship the patch", engine: "on-device" },
    });
    expect(result.outcome === "transcribed" && result.result.durationMs).toBeGreaterThanOrEqual(0);
    expect(transcribe).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.objectContaining({ model: "parakeet_unified_en", language: "en" }),
    );
  });

  it("passes the vocabulary and boost through to the engine", async () => {
    const { engine, transcribe } = fakeEngine({});
    await transcribeVoiceLocally({
      wav: new Uint8Array(96),
      stateDirectory,
      settings: {
        voice: voiceSettings({
          vocabulary: [{ term: "OpenCode", soundsLike: ["open code"] }],
          vocabularyBoost: "strong",
        }),
      },
      overrides: overrides(engine),
    });
    expect(transcribe).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.objectContaining({
        vocabulary: [{ term: "OpenCode", soundsLike: ["open code"] }],
        vocabularyBoost: "strong",
      }),
    );
  });

  it("does not forward untrusted error codes or upload a cancelled recording", async () => {
    const run = (error: Error) =>
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings() },
        overrides: overrides(fakeEngine({ error }).engine),
      });
    await expect(run(Object.assign(new Error(), { code: "private filename" }))).resolves.toEqual({
      outcome: "fallback",
      reason: "on-device-unknown",
    });
    await expect(run(new DOMException("cancelled", "AbortError"))).rejects.toThrow("cancelled");
    await expect(run(Object.assign(new Error(), { code: "ABORT_ERR" }))).rejects.toThrow(
      "cancelled",
    );
  });

  it("reports a named fallback so the caller can upload, and says why", async () => {
    const { engine, transcribe } = fakeEngine({
      installed: false,
      error: new LocalTranscriptionError("model-missing", "not downloaded"),
    });
    const result = await transcribeVoiceLocally({
      wav: new Uint8Array(96),
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    });
    expect(result).toEqual({ outcome: "fallback", reason: "on-device-model-missing" });
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it("never uploads in on-device mode, even when the model is missing", async () => {
    const { engine } = fakeEngine({
      installed: false,
      error: new LocalTranscriptionError("model-missing", "not downloaded"),
    });
    await expect(
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings({ engine: "on-device" }) },
        overrides: overrides(engine),
      }),
    ).rejects.toBeInstanceOf(LocalVoiceUnavailableError);
  });

  it("surfaces an engine crash instead of silently uploading the clip", async () => {
    const { engine } = fakeEngine({
      error: new LocalTranscriptionError("engine-crashed", "Embedded HEX exited"),
    });
    await expect(
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings({ engine: "on-device" }) },
        overrides: overrides(engine),
      }),
    ).rejects.toMatchObject({
      message:
        "On-device dictation failed. Record again, or switch Settings › Chats › Dictation to cloud.",
    });
  });

  // Every local failure code, not just the anticipated ones: on-device is a
  // privacy promise, so none of them may reach the network.
  const failureCodes: readonly LocalTranscriptionErrorCode[] = [
    "empty-transcript",
    "model-not-ready",
    "busy",
    "cancelled",
    "timeout",
    "model-missing",
    "engine-unavailable",
    "engine-crashed",
  ];

  it.each(failureCodes)("refuses instead of uploading when on-device hits %s", async (code) => {
    const { engine, transcribe } = fakeEngine({
      error: new LocalTranscriptionError(code, `local ${code}`),
    });
    await expect(
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings({ engine: "on-device" }) },
        overrides: overrides(engine),
      }),
    ).rejects.toBeInstanceOf(LocalVoiceUnavailableError);
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it.each(failureCodes.filter((code) => code !== "busy" && code !== "cancelled"))(
    "falls back with a reason when auto hits %s",
    async (code) => {
      const { engine } = fakeEngine({
        error: new LocalTranscriptionError(code, `local ${code}`),
      });
      await expect(
        transcribeVoiceLocally({
          wav: new Uint8Array(96),
          stateDirectory,
          settings: { voice: voiceSettings() },
          overrides: overrides(engine),
        }),
      ).resolves.toEqual({ outcome: "fallback", reason: `on-device-${code}` });
    },
  );

  it.each(["busy", "cancelled"] as const)(
    "does not upload in auto when local dictation is %s",
    async (code) => {
      const { engine } = fakeEngine({ error: new LocalTranscriptionError(code, code) });
      await expect(
        transcribeVoiceLocally({
          wav: new Uint8Array(96),
          stateDirectory,
          settings: { voice: voiceSettings() },
          overrides: overrides(engine),
        }),
      ).rejects.toBeInstanceOf(LocalVoiceUnavailableError);
    },
  );

  // A timeout is the engine giving up, not the user changing their mind: the
  // opted-in fallback still applies, and on-device still says what happened.
  it("falls back when the on-device engine times out", async () => {
    const { engine, transcribe } = fakeEngine({
      error: new LocalTranscriptionError("timeout", "Local transcription timed out."),
    });
    await expect(
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings() },
        overrides: overrides(engine),
      }),
    ).resolves.toEqual({ outcome: "fallback", reason: "on-device-timeout" });
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it("refuses a timed-out clip on-device without calling it a cancellation", async () => {
    const { engine, transcribe } = fakeEngine({
      error: new LocalTranscriptionError("timeout", "Local transcription timed out."),
    });
    const failure = await transcribeVoiceLocally({
      wav: new Uint8Array(96),
      stateDirectory,
      settings: { voice: voiceSettings({ engine: "on-device" }) },
      overrides: overrides(engine),
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LocalVoiceUnavailableError);
    expect((failure as Error).message).toBe(
      "The on-device dictation engine took too long to finish. Record a shorter clip, or switch Settings › Chats › Dictation to cloud.",
    );
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it("rejects already-cancelled audio before selecting even an explicit cloud engine", async () => {
    await expect(
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings({ engine: "cloud" }) },
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow("Dictation was cancelled.");
  });

  it("reports cloud mode as chosen, not as a fallback, without touching the engine", async () => {
    const { engine, transcribe } = fakeEngine({});
    await expect(
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings({ engine: "cloud" }) },
        overrides: overrides(engine),
      }),
    ).resolves.toEqual({ outcome: "cloud" });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("wraps an unexpected error object in on-device mode too", async () => {
    const { engine } = fakeEngine({ error: new Error("something new broke") });
    await expect(
      transcribeVoiceLocally({
        wav: new Uint8Array(96),
        stateDirectory,
        settings: { voice: voiceSettings({ engine: "on-device" }) },
        overrides: overrides(engine),
      }),
    ).rejects.toBeInstanceOf(LocalVoiceUnavailableError);
  });
});

describe("getLocalVoiceStatus", () => {
  it("reports the selected model and the engine the next dictation will use", async () => {
    const { engine } = fakeEngine({ installed: true, modelId: "parakeet_v3" });
    const status = await getLocalVoiceStatus({
      stateDirectory,
      settings: { voice: voiceSettings({ language: "de", model: "parakeet_v3" }) },
      overrides: overrides(engine),
    });
    expect(status.engine).toBe("on-device");
    expect(status.selected).toEqual({ model: "parakeet_v3", language: "auto" });
    expect(status.version).toBe("3.6.1");
    expect(status.models[0]?.installed).toBe(true);
  });
});

describe("transport routing", () => {
  it("keeps local text when the attempt transcribed", () => {
    expect(
      routeVoiceTranscription({
        outcome: "transcribed",
        result: { text: "local", engine: "on-device", durationMs: 12 },
      }),
    ).toEqual({
      kind: "local",
      result: { text: "local", engine: "on-device", durationMs: 12 },
    });
  });

  it("sends the fallback reason with the cloud request", () => {
    expect(routeVoiceTranscription({ outcome: "fallback", reason: "on-device-busy" })).toEqual({
      kind: "cloud",
      fallbackReason: "on-device-busy",
    });
  });

  it("does not claim a fallback when the user chose cloud", () => {
    expect(routeVoiceTranscription({ outcome: "cloud" })).toEqual({
      kind: "cloud",
      fallbackReason: null,
    });
  });

  it("labels a cloud result with why it ran", () => {
    expect(withFallbackReason({ text: "cloud text" }, "on-device-empty-transcript")).toEqual({
      text: "cloud text",
      fallbackReason: "on-device-empty-transcript",
    });
  });
});

describe("model downloads", () => {
  it("waits for an old engine to exit before resolving concurrent replacements", async () => {
    const first = await getLocalVoiceEngine(stateDirectory, voiceSettings());
    let release!: () => void;
    const exit = new Promise<void>((resolve) => {
      release = resolve;
    });
    const close = vi.spyOn(first, "close").mockReturnValue(exit);
    try {
      const changed = voiceSettings({ enginePath: "/different/hex" });
      const ready = vi.fn();
      const second = getLocalVoiceEngine(stateDirectory, changed);
      const third = getLocalVoiceEngine(stateDirectory, changed);
      void second.then(ready);
      await new Promise((resolve) => setImmediate(resolve));
      expect(ready).not.toHaveBeenCalled();
      release();
      expect(await second).toBe(await third);
      expect(await second).not.toBe(first);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      release();
      close.mockRestore();
      await closeLocalVoiceEngine();
    }
  });

  it("honors cancellation during engine selection", async () => {
    const { engine, prepare } = fakeEngine({});
    const download = startLocalVoiceModelDownload({
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    });
    cancelLocalVoiceModelDownload();
    await expect(download).rejects.toThrow("cancelled");
    expect(prepare).not.toHaveBeenCalled();
  });
  it("restarts the same model download when the local engine is replaced", async () => {
    let finish!: () => void;
    const stopped = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const originalPrepare = vi.fn(async (_input: { signal?: AbortSignal }) => stopped);
    const replacementPrepare = vi.fn(async () => undefined);
    const original = { ...fakeEngine({}).engine, prepare: originalPrepare };
    const replacement = { ...fakeEngine({}).engine, prepare: replacementPrepare };
    const request = { stateDirectory, settings: { voice: voiceSettings() }, model: "same-model" };

    try {
      await startLocalVoiceModelDownload({ ...request, overrides: overrides(original) });
      await expect(
        startLocalVoiceModelDownload({ ...request, overrides: overrides(original) }),
      ).resolves.toMatchObject({ started: false });
      await expect(
        startLocalVoiceModelDownload({ ...request, overrides: overrides(replacement) }),
      ).resolves.toEqual({ started: true, model: "same-model" });
      expect(originalPrepare.mock.calls[0]?.[0].signal?.aborted).toBe(true);
      expect(replacementPrepare).not.toHaveBeenCalled();
    } finally {
      finish();
    }
    await vi.waitFor(() => expect(replacementPrepare).toHaveBeenCalledOnce());
  });

  it("waits for a cancelled model download before starting its replacement", async () => {
    let finish!: () => void;
    const stopped = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const prepare = vi.fn(async (input: { model: string; signal?: AbortSignal }) => {
      if (input.model === "first") await stopped;
    });
    const engine = { ...fakeEngine({}).engine, prepare };
    const input = {
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    };
    await startLocalVoiceModelDownload({ ...input, model: "first" });
    await startLocalVoiceModelDownload({ ...input, model: "second" });

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    finish();
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    expect(prepare.mock.calls[1]?.[0].model).toBe("second");
  });

  it("starts a background download that cancel aborts", async () => {
    let received: AbortSignal | undefined;
    const prepare = vi.fn(async (input: { signal?: AbortSignal }) => {
      received = input.signal;
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const engine = { ...fakeEngine({}).engine, prepare };
    const started = await startLocalVoiceModelDownload({
      stateDirectory,
      settings: { voice: voiceSettings() },
      overrides: overrides(engine),
    });
    expect(started).toEqual({ started: true, model: "parakeet_unified_en" });
    expect(received?.aborted).toBe(false);
    cancelLocalVoiceModelDownload();
    expect(received?.aborted).toBe(true);
  });
});

it("warms the actual local selection and refuses a mode change", async () => {
  const prewarm = vi.fn(async () => undefined);
  const { engine } = fakeEngine({ modelId: "cohere_transcribe_2_nano" });
  const input = {
    stateDirectory,
    signal: new AbortController().signal,
    overrides: overrides({ ...engine, prewarm }),
  };
  await expect(
    prewarmLocalVoice({ ...input, settings: { voice: voiceSettings({ engine: "cloud" }) } }),
  ).resolves.toEqual({ ready: false });
  expect(prewarm).not.toHaveBeenCalled();
  await expect(
    prewarmLocalVoice({ ...input, settings: { voice: voiceSettings({ engine: "on-device" }) } }),
  ).resolves.toEqual({ ready: true });
  expect(prewarm).toHaveBeenCalledWith(
    expect.objectContaining({ model: "cohere_transcribe_2_nano", language: "auto" }),
  );
});
