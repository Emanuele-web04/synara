import {
  statSync,
  readdirSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as host from "./vendor/hexSdk/host";
import type { HexHost, ModelInfo, Transcriber } from "./vendor/hexSdk/types";
import {
  LocalTranscription,
  LocalTranscriptionError,
  type LocalVoiceModelStatus,
} from "./localTranscription";

let root: string;
let enginePath: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "synara-hex-local-"));
  enginePath = join(root, "bin", "hex");
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(enginePath, "#!/bin/sh\necho 'hex 3.6.1'\n", "utf8");
  chmodSync(enginePath, 0o755);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function fakeTranscriber(transcribe: Transcriber["transcribe"]): Transcriber & {
  readonly close: ReturnType<typeof vi.fn>;
} {
  return {
    pid: 4242,
    model: "parakeet_unified_en",
    language: "en",
    transcribe,
    close: vi.fn(async () => undefined),
  } as unknown as Transcriber & { readonly close: ReturnType<typeof vi.fn> };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function status(models: Partial<LocalVoiceModelStatus>[]): readonly LocalVoiceModelStatus[] {
  return models.map((model) => ({
    id: "parakeet_unified_en",
    name: "Parakeet Unified English",
    installed: true,
    verified: true,
    downloadBytes: 731_357_568,
    languages: ["en"],
    detectsLanguage: false,
    realtime: "~163x",
    ...model,
  }));
}

class StubTranscription extends LocalTranscription {
  constructor(
    options: ConstructorParameters<typeof LocalTranscription>[0],
    private readonly models: readonly LocalVoiceModelStatus[],
  ) {
    super(options);
  }

  override async listModels(): Promise<readonly LocalVoiceModelStatus[]> {
    return this.models;
  }
}

describe("engine fallback", () => {
  it("reports engine-unavailable without ever spawning a transcription", async () => {
    const factory = vi.fn();
    const local = new LocalTranscription({
      stateDirectory: root,
      env: { PATH: "/nonexistent" },
      platform: "linux",
      transcriberFactory: factory,
    });
    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({ code: "engine-unavailable" });
    expect(factory).not.toHaveBeenCalled();
    const status = await local.getStatus({ model: "parakeet_unified_en", language: "en" });
    expect(status.available).toBe(false);
    expect(status.unavailableReason).toContain("not installed");
    expect(status.models).toEqual([]);
  });

  it("fails a prepare loudly and records why", async () => {
    const local = new LocalTranscription({
      stateDirectory: root,
      env: { PATH: "/nonexistent" },
      platform: "linux",
    });
    await expect(
      local.prepare({ model: "parakeet_unified_en", language: "en" }),
    ).rejects.toBeInstanceOf(LocalTranscriptionError);
    expect(local.downloadState.state).toBe("failed");
  });

  it("refuses to transcribe a model that is not downloaded instead of downloading it", async () => {
    const factory = vi.fn();
    const local = new StubTranscription(
      {
        stateDirectory: root,
        enginePath,
        platform: "linux",
        transcriberFactory: factory,
      },
      status([{ installed: false, verified: false }]),
    );
    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({ code: "model-missing" });
    expect(factory).not.toHaveBeenCalled();
    expect(local.downloadState).toEqual({ state: "idle" });
  });
});

describe("transcription", () => {
  it("refuses to prepare a model absent from the installed catalog", async () => {
    const factory = vi.fn();
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: factory },
      [],
    );

    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({ code: "model-missing" });
    expect(factory).not.toHaveBeenCalled();
  });

  it("reserves the helper while the first clip checks installed models", async () => {
    const local = new StubTranscription(
      {
        stateDirectory: root,
        enginePath,
        transcriberFactory: async () =>
          fakeTranscriber(async () => ({ transcript: "done", durationMs: 1 })),
      },
      status([{}]),
    );
    const catalog = deferred<readonly LocalVoiceModelStatus[]>();
    const listModels = vi.spyOn(local, "listModels").mockImplementationOnce(() => catalog.promise);
    const options = { model: "parakeet_unified_en", language: "en" };
    const first = local.transcribe(new Uint8Array(44), options);
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledOnce());

    await expect(local.transcribe(new Uint8Array(44), options)).rejects.toMatchObject({
      code: "busy",
    });
    await expect(local.prepare(options)).rejects.toMatchObject({ code: "busy" });
    catalog.resolve(status([{}]));
    await expect(first).resolves.toBe("done");
  });

  it("discards the cancelled helper before the next clip", async () => {
    const controller = new AbortController();
    const started = deferred();
    const interrupted = fakeTranscriber(
      (_audio, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
          started.resolve();
        }),
    );
    const next = fakeTranscriber(async () => ({ transcript: "ready again", durationMs: 1 }));
    const factory = vi.fn(async () => next).mockResolvedValueOnce(interrupted);
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: factory },
      status([{}]),
    );
    const options = { model: "parakeet_unified_en", language: "en" };
    const first = local.transcribe(new Uint8Array(44), { ...options, signal: controller.signal });
    await started.promise;
    controller.abort();

    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    expect(interrupted.close).toHaveBeenCalledOnce();
    await expect(local.transcribe(new Uint8Array(44), options)).resolves.toBe("ready again");
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("returns the trimmed transcript from a ready model", async () => {
    const transcriber = fakeTranscriber(async () => ({
      transcript: "  Open the settings panel.  ",
      durationMs: 900,
    }));
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: async () => transcriber },
      status([{}]),
    );
    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).resolves.toBe("Open the settings panel.");
  });

  it("writes the vocabulary into the helper's settings before the first clip", async () => {
    const transcriber = fakeTranscriber(async () => ({ transcript: "Hex", durationMs: 10 }));
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: async () => transcriber },
      status([{}]),
    );
    mkdirSync(local.supportDirectory, { recursive: true });
    writeFileSync(local.settingsPath, "old");
    chmodSync(local.settingsPath, 0o644);
    await local.transcribe(new Uint8Array(44), {
      model: "parakeet_unified_en",
      language: "en",
      vocabulary: [{ term: "Hex", soundsLike: ["hex", "hecs", "HECS"] }],
      vocabularyBoost: "strong",
    });
    const written = JSON.parse(
      await import("node:fs/promises").then((fs) => fs.readFile(local.settingsPath, "utf8")),
    ) as { vocabulary: unknown; vocabulary_boost: string };
    expect(written.vocabulary).toEqual([{ term: "Hex", sounds_like: ["hecs"] }]);
    if (process.platform !== "win32") expect(statSync(local.settingsPath).mode & 0o777).toBe(0o600);
    expect(written.vocabulary_boost).toBe("strong");
  });

  it("does not launch a helper with stale settings after a failed write", async () => {
    const factory = vi.fn();
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: factory },
      status([{}]),
    );
    mkdirSync(local.settingsPath, { recursive: true });
    await expect(
      local.prepare({ model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({ code: "engine-unavailable" });
    expect(factory).not.toHaveBeenCalled();
    expect(readdirSync(local.supportDirectory)).toEqual(["settings.json"]);
    await local.close();
  });

  it("keeps a failed shutdown visible and never starts a competing decoder", async () => {
    const helper = fakeTranscriber(async () => ({ transcript: "ok", durationMs: 1 }));
    helper.close.mockRejectedValue(new Error("still running"));
    const factory = vi.fn(async () => helper);
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: factory },
      status([{}]),
    );
    const input = { model: "parakeet_unified_en", language: "en" };
    await local.prepare(input);
    await expect(local.prepare({ ...input, vocabularyBoost: "light" })).rejects.toThrow(
      "still running",
    );
    await expect(local.prepare(input)).rejects.toThrow("still running");
    await expect(local.close()).rejects.toThrow("still running");
    expect(factory).toHaveBeenCalledOnce();
  });

  it("makes all close callers wait for the same helper exit", async () => {
    const helper = fakeTranscriber(async () => ({ transcript: "ok", durationMs: 1 }));
    const exit = deferred();
    helper.close.mockReturnValue(exit.promise);
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: async () => helper },
      status([{}]),
    );
    await local.prepare({ model: "parakeet_unified_en", language: "en" });
    const settled = vi.fn();
    const closing = [local.close().then(settled), local.close().then(settled)];
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).not.toHaveBeenCalled();
    exit.resolve();
    await Promise.all(closing);
    expect(helper.close).toHaveBeenCalledOnce();
  });

  it("rejects a second clip while one is running instead of queueing it", async () => {
    let release: (() => void) | undefined;
    const transcriber = fakeTranscriber(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ transcript: "done", durationMs: 1 });
        }),
    );
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: async () => transcriber },
      status([{}]),
    );
    const first = local.transcribe(new Uint8Array(44), {
      model: "parakeet_unified_en",
      language: "en",
    });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({ code: "busy" });
    release?.();
    await expect(first).resolves.toBe("done");
  });

  it("reports a cancelled clip as cancelled", async () => {
    const controller = new AbortController();
    const transcriber = fakeTranscriber(
      (_audio, options) =>
        new Promise((_resolve, reject) => {
          const fail = () => reject(new LocalTranscriptionError("cancelled", "stopped"));
          if (options?.signal?.aborted) {
            fail();
            return;
          }
          options?.signal?.addEventListener("abort", fail);
        }),
    );
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: async () => transcriber },
      status([{}]),
    );
    const pending = local.transcribe(new Uint8Array(44), {
      model: "parakeet_unified_en",
      language: "en",
      signal: controller.signal,
    });
    controller.abort(new Error("user cancelled"));
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });

  it("reports a timed-out clip as a timeout, not as a cancellation", async () => {
    const transcriber = fakeTranscriber(
      (_audio, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
        }),
    );
    const local = new StubTranscription(
      {
        stateDirectory: root,
        enginePath,
        transcribeTimeoutMs: 10,
        transcriberFactory: async () => transcriber,
      },
      status([{}]),
    );
    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({
      code: "timeout",
      message: "Local transcription timed out.",
    });
  });

  it("treats a dead helper as a crash so the next clip reloads the model", async () => {
    const transcriber = fakeTranscriber(async () => {
      throw Object.assign(new Error("Embedded HEX exited (1)"), { code: "service-exited" });
    });
    const factory = vi.fn(async () => transcriber);
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: factory },
      status([{}]),
    );
    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({ code: "engine-crashed" });
    // The dead helper is dropped, so the next clip starts a fresh one.
    await expect(
      local.transcribe(new Uint8Array(44), { model: "parakeet_unified_en", language: "en" }),
    ).rejects.toMatchObject({ code: "engine-crashed" });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("closes an unreachable helper and starts a new one on the next recording", async () => {
    const lost = fakeTranscriber(async () => {
      throw Object.assign(new Error("Could not reach the embedded HEX service"), {
        code: "request-failed",
      });
    });
    const next = fakeTranscriber(async () => ({ transcript: "recovered", durationMs: 1 }));
    const factory = vi.fn(async () => next).mockResolvedValueOnce(lost);
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: factory },
      status([{}]),
    );
    const options = { model: "parakeet_unified_en", language: "en" };
    await expect(local.transcribe(new Uint8Array(44), options)).rejects.toMatchObject({
      code: "engine-crashed",
    });
    expect(lost.close).toHaveBeenCalledOnce();
    await expect(local.transcribe(new Uint8Array(44), options)).resolves.toBe("recovered");
    await local.close();
  });

  it("rejects an unknown model id without touching the engine", async () => {
    const factory = vi.fn();
    const local = new StubTranscription(
      { stateDirectory: root, enginePath, transcriberFactory: factory },
      status([{}]),
    );
    await expect(
      local.transcribe(new Uint8Array(44), { model: "not-a-model", language: "en" }),
    ).rejects.toMatchObject({ code: "model-missing" });
    expect(factory).not.toHaveBeenCalled();
  });
});

describe("prepare", () => {
  it("cancels in-flight preparation and waits for it on close", async () => {
    const started = deferred();
    const cancelled = deferred();
    const finished = deferred();
    const local = new StubTranscription(
      {
        stateDirectory: root,
        enginePath,
        transcriberFactory: async ({ signal }) => {
          started.resolve();
          signal?.addEventListener("abort", () => cancelled.resolve(), { once: true });
          await finished.promise;
          return fakeTranscriber(async () => ({ transcript: "unreachable", durationMs: 1 }));
        },
      },
      status([{}]),
    );
    const prepare = local.prepare({ model: "parakeet_unified_en", language: "en" });
    await started.promise;
    const closed = vi.fn();
    const close = local.close().then(closed);
    await cancelled.promise;
    expect(closed).not.toHaveBeenCalled();
    finished.resolve();
    await expect(prepare).rejects.toMatchObject({ code: "cancelled" });
    await close;
    expect(closed).toHaveBeenCalledOnce();
  });

  it("streams download progress into the polled state", async () => {
    const transcriber = fakeTranscriber(async () => ({ transcript: "ok", durationMs: 1 }));
    const states: string[] = [];
    const local = new StubTranscription(
      {
        stateDirectory: root,
        enginePath,
        transcriberFactory: async (options) => {
          options.onProgress?.({ type: "downloading", downloadedBytes: 10, totalBytes: 100 });
          states.push(local.downloadState.state);
          options.onProgress?.({ type: "verifying" });
          states.push(local.downloadState.state);
          options.onProgress?.({ type: "loading" });
          states.push(local.downloadState.state);
          return transcriber;
        },
      },
      status([{ installed: false, verified: false }]),
    );
    await local.prepare({ model: "parakeet_unified_en", language: "en" });
    expect(states).toEqual(["downloading", "verifying", "loading"]);
    expect(local.downloadState).toEqual({ state: "ready", model: "parakeet_unified_en" });
  });
});

it("overlaps warm-up with recording, keeps Nano spelling corrections and loads only once", async () => {
  const loading = deferred<Transcriber>();
  const factory = vi.fn(() => loading.promise);
  const local = new StubTranscription(
    { stateDirectory: root, enginePath, transcriberFactory: factory },
    status([{ id: "cohere_transcribe_2_nano" }]),
  );
  const options = {
    model: "cohere_transcribe_2_nano",
    language: "auto",
    vocabulary: [{ term: "OpenCode", soundsLike: ["open code"] }],
  };
  const warm = local.prewarm(options);
  expect(local.prewarm({ ...options })).toBe(warm);
  await expect(local.prewarm({ ...options, language: "fr" })).rejects.toMatchObject({
    code: "busy",
  });
  const recording = local.transcribe(new Uint8Array(44), options);
  const transcriber = fakeTranscriber(async () => ({
    transcript: "Use open code.",
    durationMs: 1,
  }));
  loading.resolve(transcriber);
  await warm;
  expect(await recording).toBe("Use OpenCode.");
  expect(factory).toHaveBeenCalledOnce();
  await local.close();
  expect(transcriber.close).toHaveBeenCalledOnce();
});

it("never downloads a model during microphone warm-up", async () => {
  const factory = vi.fn();
  const local = new StubTranscription(
    { stateDirectory: root, enginePath, transcriberFactory: factory },
    [],
  );
  await expect(local.prewarm({ model: "parakeet_ultra", language: "auto" })).rejects.toMatchObject({
    code: "model-missing",
  });
  expect(factory).not.toHaveBeenCalled();
  await local.close();
});

it("lets an individual clip cancel without waiting for or killing shared warm-up", async () => {
  const loading = deferred<Transcriber>();
  const transcriber = fakeTranscriber(async () => ({ transcript: "ok", durationMs: 1 }));
  const local = new StubTranscription(
    { stateDirectory: root, enginePath, transcriberFactory: () => loading.promise },
    status([{}]),
  );
  const options = { model: "parakeet_unified_en", language: "en" };
  const warm = local.prewarm(options);
  const controller = new AbortController();
  const waiting = local.transcribe(new Uint8Array(44), { ...options, signal: controller.signal });
  controller.abort();
  try {
    await expect(waiting).rejects.toMatchObject({ code: "cancelled" });
  } finally {
    loading.resolve(transcriber);
    await warm;
    await local.close();
  }
  expect(transcriber.close).toHaveBeenCalledOnce();
});

it("refreshes an outstanding catalog query when setup finishes before its result", async () => {
  const pending = deferred<readonly ModelInfo[]>();
  const model: ModelInfo = {
    id: "parakeet_unified_en",
    name: "English",
    installed: true,
    verified: true,
    managed: true,
    downloadBytes: null,
    languages: ["en"],
    supportsLanguageDetection: false,
    source: null,
  };
  const list = vi
    .fn(async (): Promise<readonly ModelInfo[]> => [model])
    .mockReturnValueOnce(pending.promise);
  const close = vi.fn(async () => undefined);
  vi.spyOn(host, "create").mockResolvedValue({
    client: { models: { list } },
    close,
  } as unknown as HexHost);
  const local = new LocalTranscription({
    stateDirectory: root,
    enginePath,
    transcriberFactory: async () =>
      fakeTranscriber(async () => ({ transcript: "ok", durationMs: 1 })),
  });
  const options = { model: model.id, language: "en" };
  await local.ensureEngine();
  const before = local.getStatus(options);
  await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
  await local.prepare(options);
  pending.resolve([{ ...model, installed: false, verified: false }]);
  expect((await before).models[0]?.verified).toBe(true);
  expect((await local.getStatus(options)).models[0]?.verified).toBe(true);
  expect(list).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);
  await local.close();
});

it("shares simultaneous discovery and rejects discovery after shutdown", async () => {
  const log = join(root, "invocations");
  writeFileSync(enginePath, `#!/bin/sh\necho "$1" >> "${log}"\necho 'hex 3.8.1'\n`);
  const local = new LocalTranscription({ stateDirectory: root, enginePath });
  const request = { model: "parakeet_unified_en", language: "en" };
  await Promise.all([local.getStatus(request), local.getStatus(request)]);
  await local.close();
  await expect(local.getStatus(request)).rejects.toMatchObject({ code: "engine-unavailable" });
  const { readFileSync } = await import("node:fs");
  expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["--version", "service"]);
});
