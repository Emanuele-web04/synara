import "../../index.css";
import { DEFAULT_SERVER_SETTINGS } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import type { AppSettingsBinding } from "~/appSettings";
import { DictationSettingsSection } from "./DictationSettingsSection";

vi.mock("~/hooks/useLocalVoiceDictation", () => ({
  useLocalVoiceDictation: () => ({
    status: {
      available: true,
      verified: true,
      version: "3.8.1",
      engine: "on-device",
      selected: { model: "cohere_transcribe_2_nano" },
      download: { state: "idle" },
      models: [
        { id: "cohere_transcribe_2_nano", installed: true, verified: true },
        { id: "parakeet_ultra", installed: false, verified: false },
      ],
    },
  }),
  localVoiceDownloadPercent: () => null,
}));
vi.mock("~/appSettings", () => ({ useGlobalDictationEnabled: () => [false, vi.fn()] }));
afterEach(() => {
  localStorage.removeItem("synara:dictation-preferences:v1");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("switches the display independently of the host and saves aliases and a model", async () => {
  const updateSettings = vi.fn();
  const binding = {
    settings: { voice: DEFAULT_SERVER_SETTINGS.voice },
    updateSettings,
  } as unknown as AppSettingsBinding;
  const screen = await render(
    <div
      style={{
        width: 690,
        maxWidth: "100%",
        padding: 20,
        background: "var(--background)",
        color: "var(--foreground)",
      }}
    >
      <DictationSettingsSection {...binding} />
    </div>,
  );
  try {
    const bars = page.getByRole("radio", { name: "Waveform" });
    await bars.click();
    await expect.element(bars).toHaveAttribute("aria-checked", "true");
    expect(updateSettings).not.toHaveBeenCalled();
    const vocabulary = page.getByRole("textbox", { name: "Dictation vocabulary" });
    await vocabulary.fill("OpenCode => open code");
    await page.getByRole("radio", { name: "Live words" }).click();
    expect(updateSettings).toHaveBeenCalledWith({
      voice: expect.objectContaining({
        vocabulary: [{ term: "OpenCode", soundsLike: ["open code"] }],
      }),
    });
    await page.getByRole("combobox", { name: "Dictation model" }).click();
    await page.getByRole("option", { name: /Parakeet Ultra/ }).click();
    expect(updateSettings).toHaveBeenCalledWith({
      voice: expect.objectContaining({ model: "parakeet_ultra" }),
    });
  } finally {
    await screen.unmount();
  }
});

it("records a local Mac accelerator and rejects a single modifier", async () => {
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  vi.stubGlobal("desktopBridge", { onGlobalDictationCommand: vi.fn() });
  const updateSettings = vi.fn();
  const binding = {
    settings: { voice: DEFAULT_SERVER_SETTINGS.voice },
    updateSettings,
  } as unknown as AppSettingsBinding;
  const screen = await render(<DictationSettingsSection {...binding} />);
  try {
    const record = page.getByRole("button", { name: /Change dictation shortcut/ });
    await record.click();
    const press = (altKey: boolean) =>
      record.element().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "j",
          code: "KeyJ",
          ctrlKey: true,
          altKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    press(false);
    await expect.element(record).toHaveAttribute("aria-pressed", "true");
    press(true);
    await expect.element(record).toHaveAttribute("aria-pressed", "false");
    expect(JSON.parse(localStorage.getItem("synara:dictation-preferences:v1")!)).toMatchObject({
      shortcut: { ctrlKey: true, altKey: true, key: "j" },
    });
    expect(updateSettings).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});
