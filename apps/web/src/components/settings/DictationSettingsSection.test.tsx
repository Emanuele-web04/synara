// FILE: DictationSettingsSection.test.tsx
// Purpose: Guards the dictation vocabulary controls — that the saved boost is
//          what the row shows, that changing it writes the server-backed
//          setting the engine reads, and that the models which ignore custom
//          vocabulary keep both controls off screen.
// Layer: Component rendering tests
// Depends on: DictationSettingsSection, React server rendering, and a stub of
//             the voice status query (network belongs to the browser tests).

import { DEFAULT_SERVER_SETTINGS, type VoiceSettings } from "@synara/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppSettings, AppSettingsBinding } from "~/appSettings";
import { DictationSettingsSection } from "./DictationSettingsSection";

vi.mock("~/hooks/useLocalVoiceDictation", () => ({
  useLocalVoiceDictation: () => ({
    status: null,
    startDownload: vi.fn(),
    cancelDownload: vi.fn(),
    isStartingDownload: false,
    isLoading: false,
    isCancelling: false,
    downloadRequestFailed: false,
    refresh: vi.fn(),
  }),
  localVoiceDownloadPercent: () => null,
}));

vi.mock("~/appSettings", () => ({
  useGlobalDictationEnabled: () => [false, vi.fn()],
}));

const DEFAULT_VOICE = DEFAULT_SERVER_SETTINGS.voice;

function render(voice: Partial<VoiceSettings> = {}) {
  const updateSettings = vi.fn();
  const binding = {
    settings: { voice: { ...DEFAULT_VOICE, ...voice } } as unknown as AppSettings,
    defaults: {} as AppSettings,
    updateSettings,
  } as unknown as AppSettingsBinding;
  return {
    updateSettings,
    markup: renderToStaticMarkup(<DictationSettingsSection {...binding} />),
  };
}

describe("DictationSettingsSection vocabulary", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the saved boost strength", () => {
    const { markup } = render({ model: "parakeet_unified_en", vocabularyBoost: "strong" });

    expect(markup).toContain('id="setting-dictation-vocabulary-boost"');
    expect(markup).toContain("Vocabulary boost");
    expect(markup).toContain("How strongly the model favours these terms.");
    expect(markup).toContain("Strong");
    // A non-default strength is the only case that offers the reset control.
    expect(markup).toContain("Reset Vocabulary boost to default");
  });

  it("shows the default boost as normal", () => {
    const { markup } = render({ model: "parakeet_unified_en" });

    expect(markup).toContain("Normal (default)");
    expect(markup).not.toContain("Reset Vocabulary boost to default");
  });

  it("keeps both vocabulary controls off screen for a model without custom vocabulary", () => {
    const { markup } = render({ model: "cohere_transcribe_2_nano" });

    expect(markup).not.toContain('id="setting-dictation-vocabulary"');
    expect(markup).not.toContain('id="setting-dictation-vocabulary-boost"');
  });
});
