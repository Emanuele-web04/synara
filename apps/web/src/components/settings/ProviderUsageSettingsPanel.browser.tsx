import "../../index.css";

import { DEFAULT_SERVER_SETTINGS } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { serverQueryKeys, setProviderUsageQueryData } from "~/lib/serverReactQuery";
import { ProviderUsageSettingsPanel } from "./ProviderUsageSettingsPanel";

const updateSettings = vi.hoisted(() => vi.fn());
vi.mock("~/appSettings", () => ({
  useAppSettings: () => ({
    settings: {
      disabledProviders: ["codex", "claudeAgent", "cursor", "antigravity"],
      railUsageProviders: ["codex", "claudeAgent", "cursor", "antigravity"],
      railUsageInstanceIds: null,
      usageLocation: "sidebar",
      usageScope: "selected",
      usageAppearance: "percentage",
      usageDisplay: "remaining",
    },
    updateSettings,
  }),
}));

it("keeps disabled sidebar preferences when selecting another provider", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS);
  setProviderUsageQueryData(client, []);
  await render(
    <QueryClientProvider client={client}>
      <ProviderUsageSettingsPanel />
    </QueryClientProvider>,
  );
  await page.getByRole("switch", { name: "Show OpenCode usage" }).click();
  expect(updateSettings).toHaveBeenCalledWith({
    railUsageInstanceIds: ["codex", "claudeAgent", "cursor", "antigravity", "opencode"],
  });
  for (const [label, option, patch] of [
    ["Appearance", "Compact bars", { usageAppearance: "bars" }],
    ["Display", "Used", { usageDisplay: "used" }],
    ["Scope", "Active account", { usageScope: "active" }],
    ["Location", "Composer", { usageLocation: "composer" }],
  ] as const) {
    await page.getByRole("combobox", { name: label }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
    expect(updateSettings).toHaveBeenLastCalledWith(patch);
  }
  client.clear();
});

it("shows remote provider usage without editing this app's usage preferences", async () => {
  const frame = Object.assign(document.createElement("iframe"), { synaraWorkspace: {} });
  const frameElement = vi.spyOn(window, "frameElement", "get").mockReturnValue(frame);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS);
  setProviderUsageQueryData(client, [
    {
      provider: "opencode",
      updatedAt: "2026-10-01T12:00:00.000Z",
      source: "test",
      status: "ok",
      limits: [],
      usageLines: [{ label: "Remote provider allowance", value: "7 credits" }],
    },
  ]);
  try {
    await render(
      <QueryClientProvider client={client}>
        <ProviderUsageSettingsPanel />
      </QueryClientProvider>,
    );
    await expect.element(page.getByText("Remote provider allowance")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Refresh" })).toBeVisible();
    expect(page.getByRole("switch").query()).toBeNull();
    expect(page.getByRole("combobox").query()).toBeNull();
  } finally {
    frameElement.mockRestore();
    client.clear();
  }
});
