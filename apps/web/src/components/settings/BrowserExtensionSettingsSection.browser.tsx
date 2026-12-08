import "../../index.css";

import type { DesktopBridge, DesktopBrowserExtensionStatus } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { BrowserExtensionSettingsSection } from "./BrowserExtensionSettingsSection";

function setBridge(browserExtension: DesktopBridge["browserExtension"]): void {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: browserExtension ? { browserExtension } : undefined,
  });
}

afterEach(() => setBridge(undefined));

it("mints a code only on request and revokes a paired browser", async () => {
  let status: DesktopBrowserExtensionStatus = {
    pairingPending: false,
    browsers: [{ profileId: "test-profile", name: "Work Chrome", connected: false }],
  };
  const bridge = {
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
  };
  setBridge(bridge);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <BrowserExtensionSettingsSection />
    </QueryClientProvider>,
  );

  await expect.element(screen.getByText("Work Chrome")).toBeVisible();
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
