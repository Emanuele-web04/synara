import "../../index.css";

import type {
  DesktopBridge,
  DesktopBrowserExtensionSettings,
  DesktopBrowserExtensionStatus,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { BrowserExtensionSettingsSection } from "./BrowserExtensionSettingsSection";

const DEFAULT_SETTINGS: DesktopBrowserExtensionSettings = {
  idleMinutes: 30,
  blockedHosts: [],
  allowedHosts: [],
};

function setBridge(browserExtension: DesktopBridge["browserExtension"]): void {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: browserExtension ? { browserExtension } : undefined,
  });
}

afterEach(() => setBridge(undefined));

it("mints a code only on request and revokes a paired browser", async () => {
  let status: DesktopBrowserExtensionStatus = {
    permissionCount: 2,
    pairingPending: false,
    settings: DEFAULT_SETTINGS,
    browsers: [{ profileId: "test-profile", name: "Work Chrome", connected: false }],
  };
  const bridge = {
    openFolder: vi.fn(async () => {}),
    clearPermissions: vi.fn(async () => {}),
    connectFirefox: vi.fn(async () => "firefox"),
    getStatus: vi.fn(async () => status),
    pair: vi.fn(async () => {
      status = { ...status, pairingPending: true };
      return {
        formatted: "ABCD-EFGH",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        port: 51002,
      };
    }),
    revoke: vi.fn(async () => {
      status = { ...status, browsers: [] };
      return true;
    }),
    updateSettings: vi.fn(async () => DEFAULT_SETTINGS),
  };
  setBridge(bridge);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <BrowserExtensionSettingsSection />
    </QueryClientProvider>,
  );

  await expect.element(screen.getByText("Work Chrome")).toBeVisible();
  await screen.getByRole("button", { name: "Open extension folder" }).click();
  expect(bridge.openFolder).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Clear saved permissions" }).click();
  expect(bridge.clearPermissions).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Set default" }).click();
  expect(bridge.updateSettings).toHaveBeenCalledWith({ preferredProfileId: "test-profile" });
  await screen.getByText("Firefox and remote browsers").click();
  await screen.getByRole("button", { name: "Connect Firefox" }).click();
  expect(bridge.connectFirefox).toHaveBeenCalledWith(9222);
  expect(bridge.pair).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Pair Extension" }).click();
  await expect.element(screen.getByText("ABCD-EFGH")).toBeVisible();
  await expect.element(screen.getByText(/port 51002/)).toBeVisible();
  await screen.getByRole("button", { name: "Revoke access for Work Chrome" }).click();
  expect(bridge.revoke).toHaveBeenCalledWith("test-profile");
  await expect.element(screen.getByText("Work Chrome")).not.toBeInTheDocument();
  await screen.unmount();
  client.clear();
});

it("edits the site policy and idle cleanup the relay enforces", async () => {
  let settings: DesktopBrowserExtensionSettings = DEFAULT_SETTINGS;
  const bridge = {
    getStatus: vi.fn(async () => ({ pairingPending: false, settings, browsers: [] })),
    pair: vi.fn(async () => ({ formatted: "ABCD-EFGH", expiresAt: "2030-01-01", port: 51002 })),
    revoke: vi.fn(async () => true),
    updateSettings: vi.fn(async (patch: Partial<DesktopBrowserExtensionSettings>) => {
      settings = { ...settings, ...patch };
      return settings;
    }),
  };
  setBridge(bridge);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <BrowserExtensionSettingsSection />
    </QueryClientProvider>,
  );

  await screen.getByRole("textbox", { name: "Blocked sites" }).fill("example.com, *.ads.example");
  await vi.waitFor(() =>
    expect(bridge.updateSettings).toHaveBeenCalledWith({
      blockedHosts: ["example.com", "*.ads.example"],
    }),
  );

  await screen.getByRole("textbox", { name: "Allowed sites" }).fill("docs.example");
  await vi.waitFor(() =>
    expect(bridge.updateSettings).toHaveBeenCalledWith({ allowedHosts: ["docs.example"] }),
  );

  await screen.getByRole("spinbutton", { name: "Minutes before an idle tab closes" }).fill("5");
  await vi.waitFor(() => expect(bridge.updateSettings).toHaveBeenCalledWith({ idleMinutes: 5 }));

  await screen.unmount();
  client.clear();
});
