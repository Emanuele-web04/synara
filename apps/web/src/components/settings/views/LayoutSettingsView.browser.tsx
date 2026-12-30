import "../../../index.css";

import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import { type AppSettings, AppSettingsSchema } from "~/appSettings";
import { LayoutSettingsView } from "./LayoutSettingsView";

afterEach(cleanup);

it.each([
  ["Report a bug button", "showSidebarBugReport"],
  ["Help button", "showSidebarHelp"],
] as const)("shows the %s by default and can hide it independently", async (label, setting) => {
  const defaults = AppSettingsSchema.makeUnsafe({});
  const updateSettings = vi.fn<(patch: Partial<AppSettings>) => void>();
  await render(
    <LayoutSettingsView settings={defaults} defaults={defaults} updateSettings={updateSettings} />,
  );
  const control = page.getByRole("switch", { name: label, exact: true });
  await expect.element(control).toBeChecked();
  await control.click();
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ [setting]: false });
});
