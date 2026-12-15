// Exercise the renderer and WAV upload with a generated Web Audio stream.
// No microphone permission, device recording, or external insertion.
import {
  DEFAULT_SERVER_SETTINGS,
  type DesktopBridge,
  type DesktopGlobalDictationCommand,
  type DesktopGlobalDictationReport,
} from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import GlobalDictationBridge from "./GlobalDictationBridge";

vi.mock("~/lib/hosts/executionContext", async (original) => ({
  ...(await original<typeof import("~/lib/hosts/executionContext")>()),
  readExecutionContext: () => ({ remote: null }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("sends generated audio to the local-only route and releases the mic on Escape", async () => {
  let command: ((message: DesktopGlobalDictationCommand) => void) | undefined;
  const reports: DesktopGlobalDictationReport[] = [];
  vi.stubGlobal("desktopBridge", {
    getWsUrl: () => "ws://127.0.0.1:19191",
    setGlobalDictationEnabled: async () => true,
    onGlobalDictationCommand: (callback) => {
      command = callback;
      return () => {
        command = undefined;
      };
    },
    reportGlobalDictation: async (report) => {
      reports.push(report);
      return true;
    },
  } satisfies Partial<DesktopBridge>);
  vi.stubGlobal("nativeApi", {
    server: {
      getSettings: async () => DEFAULT_SERVER_SETTINGS,
      getLocalVoiceStatus: async () => ({
        available: true,
        selected: { model: "synthetic" },
        models: [{ id: "synthetic", installed: true, verified: true }],
      }),
    },
  });
  const uploads: { path: string; header: string }[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (url, options) => {
    const bytes = options?.body as Uint8Array;
    uploads.push({
      path: new URL(String(url)).pathname,
      header: new TextDecoder().decode(bytes.subarray(0, 4)),
    });
    return Response.json({ text: "Synthetic transcript", engine: "on-device" });
  });
  const source = new AudioContext();
  const tone = source.createOscillator();
  const tracks: MediaStreamTrack[] = [];
  vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementation(async () => {
    const destination = source.createMediaStreamDestination();
    tone.connect(destination);
    tracks.push(...destination.stream.getTracks());
    return destination.stream;
  });
  const screen = await render(
    <>
      <button type="button">Enable synthetic audio</button>
      <GlobalDictationBridge setEnabled={vi.fn()} />
    </>,
  );
  try {
    await page.getByRole("button", { name: "Enable synthetic audio" }).click();
    tone.start();
    await source.resume();
    await expect.poll(() => typeof command).toBe("function");
    command!({ id: "composer", action: "composer" });
    expect(tracks).toHaveLength(0);
    for (const action of ["cancel", "stop"] as const) {
      command!({ id: action, action: "start" });
      await expect
        .poll(() =>
          reports.some(
            (report) =>
              report.id === action && report.phase === "recording" && (report.level ?? 0) > 0,
          ),
        )
        .toBe(true);
      if (action === "stop") {
        await expect
          .poll(() =>
            reports.some(
              (report) => report.phase === "recording" && report.preview === "Synthetic transcript",
            ),
          )
          .toBe(true);
        expect(reports.some((report) => report.phase === "done")).toBe(false);
      }
      command!({ id: action, action });
      await expect.poll(() => tracks.at(-1)?.readyState).toBe("ended");
      if (action === "cancel") expect(uploads).toHaveLength(0);
    }
    await expect
      .poll(() => reports.filter((report) => report.phase === "done"))
      .toEqual([{ id: "stop", phase: "done", text: "Synthetic transcript" }]);
    expect(uploads.length).toBeGreaterThan(0);
    for (const upload of uploads)
      expect(upload).toEqual({ path: "/api/voice/transcribe-on-device", header: "RIFF" });
  } finally {
    await screen.unmount();
    tone.stop();
    await source.close();
  }
});
