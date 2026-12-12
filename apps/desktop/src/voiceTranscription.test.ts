import { EventEmitter } from "node:events";

import { outboundHttp, type OutboundHttpResponse } from "@synara/shared/outboundHttp";
import { afterEach, describe, expect, it, vi } from "vitest";

const { signalOwnedChildProcess } = vi.hoisted(() => ({ signalOwnedChildProcess: vi.fn() }));

vi.mock("electron", () => ({
  app: { getVersion: () => "0.0.0-test" },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
}));

vi.mock("@synara/shared/processRuntime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synara/shared/processRuntime")>();
  return { ...actual, signalOwnedChildProcess };
});

import { requestDesktopVoiceTranscription, stopVoiceDiscoveryChild } from "./voiceTranscription";

const successResponse: OutboundHttpResponse = {
  status: 200,
  headers: new Headers({ "content-type": "application/json" }),
  body: new TextEncoder().encode(JSON.stringify({ text: "hello" })),
  url: "https://chatgpt.com/backend-api/transcribe",
};

/** A discovery child that only reports the exit a test chooses to emit. */
class FakeDiscoveryChild extends EventEmitter {
  readonly pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn();

  exit(code = 0): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  signalOwnedChildProcess.mockReset();
});

describe("desktop voice outbound policy", () => {
  it("uses the shared bounded multipart transport", async () => {
    const request = vi.spyOn(outboundHttp, "request").mockResolvedValue(successResponse);

    await requestDesktopVoiceTranscription({
      audioBuffer: Buffer.from("RIFF0000WAVE", "ascii"),
      mimeType: "audio/wav",
      token: "chatgpt-token",
      transcriptionUrl: "https://chatgpt.com/backend-api/transcribe",
    });

    const outbound = request.mock.calls[0]?.[0];
    expect(outbound?.policy.allowedOrigins).toEqual(["https://chatgpt.com"]);
    expect(new Headers(outbound?.headers).get("authorization")).toBe("Bearer chatgpt-token");
    expect(outbound?.body).toBeInstanceOf(Uint8Array);
  });

  it("rejects a provider-returned origin before forwarding the bearer", async () => {
    await expect(
      requestDesktopVoiceTranscription({
        audioBuffer: Buffer.from("RIFF0000WAVE", "ascii"),
        mimeType: "audio/wav",
        token: "chatgpt-token",
        transcriptionUrl: "https://attacker.example/transcribe",
      }),
    ).rejects.toThrow(/not allowed/u);
  });
});

describe("voice discovery teardown", () => {
  it("signals the owned tree on Windows instead of the cmd.exe wrapper", async () => {
    const child = new FakeDiscoveryChild();
    let settled = false;
    const stopping = stopVoiceDiscoveryChild(child, "win32").then(() => {
      settled = true;
    });

    expect(signalOwnedChildProcess).toHaveBeenCalledWith(child, "SIGTERM", "win32");
    expect(child.kill).not.toHaveBeenCalled();

    // The teardown is not done until the child's exit is observed.
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    child.exit();
    await stopping;
    expect(settled).toBe(true);
  });

  it("hands the platform to the shared boundary instead of choosing a signal itself", async () => {
    const child = new FakeDiscoveryChild();
    const stopping = stopVoiceDiscoveryChild(child, "linux");

    expect(signalOwnedChildProcess).toHaveBeenCalledWith(child, "SIGTERM", "linux");

    child.exit();
    await stopping;
  });

  it("escalates to SIGKILL when the child ignores the first signal", async () => {
    vi.useFakeTimers();
    const child = new FakeDiscoveryChild();
    const stopping = stopVoiceDiscoveryChild(child, "win32");
    expect(signalOwnedChildProcess).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1_000);
    expect(signalOwnedChildProcess).toHaveBeenLastCalledWith(child, "SIGKILL", "win32");

    // A child that never reports exit must not hold the voice message open.
    vi.advanceTimersByTime(5_000);
    await stopping;
    vi.useRealTimers();
  });
});
