import "../../../index.css";

import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import { type AppSettings, AppSettingsSchema } from "~/appSettings";
import { ChatsSettingsView } from "./ChatsSettingsView";

afterEach(cleanup);

async function mount(overrides: Partial<AppSettings> = {}) {
  const defaults = AppSettingsSchema.makeUnsafe({});
  const updateSettings = vi.fn<(patch: Partial<AppSettings>) => void>();
  await render(
    <ChatsSettingsView
      settings={{ ...defaults, ...overrides }}
      defaults={defaults}
      updateSettings={updateSettings}
    />,
  );
  return updateSettings;
}

describe("background compaction", () => {
  it("starts off and saves the opt-in", async () => {
    const updateSettings = await mount();
    const control = page.getByRole("switch", { name: "Background compaction", exact: true });
    await expect.element(control).not.toBeChecked();
    await control.click();
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ backgroundCompactionEnabled: true });
  });

  it("resets an enabled preference to off", async () => {
    const updateSettings = await mount({ backgroundCompactionEnabled: true });
    await expect.element(page.getByRole("switch", { name: "Background compaction" })).toBeChecked();
    await page.getByRole("button", { name: "Reset Background compaction to default" }).click();
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ backgroundCompactionEnabled: false });
  });
});
