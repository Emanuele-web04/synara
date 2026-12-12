import "../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import type { ServerCodexResetCredits } from "@synara/contracts";

import type { OpenUsageUsageLine } from "~/lib/openUsageRateLimits";
import type { ProviderRateLimit } from "~/lib/rateLimits";
import { ProviderUsagePanelContent } from "./ProviderUsagePanelContent";

const APP_SETTINGS_STORAGE_KEY = "synara:app-settings:v1";

const now = Date.now();
const rateLimits: ProviderRateLimit[] = [
  {
    provider: "codex",
    updatedAt: new Date(now).toISOString(),
    usedPercent: 86,
    windowDurationMins: 7 * 24 * 60,
    resetsAt: new Date(now + 21 * 60 * 60 * 1000).toISOString(),
  },
];
const resetCredits: ServerCodexResetCredits = {
  accountId: "panel-account",
  availableCount: 1,
  canUse: true,
  credits: [{ id: "reset-1", status: "available" }],
};
const usageLines: OpenUsageUsageLine[] = [
  { label: "24h", value: "942M tokens", subtitle: "191 recent sessions" },
];

const mount = (props: { rateLimits?: ProviderRateLimit[] } = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <div className="w-72 p-3">
        <ProviderUsagePanelContent
          provider="codex"
          rateLimits={props.rateLimits ?? rateLimits}
          usageLines={usageLines}
          resetCredits={resetCredits}
          showTitle={false}
        />
      </div>
    </QueryClientProvider>,
  );

beforeEach(() => {
  localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
});

afterEach(() => {
  localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
});

const tokenTotalElement = () => page.getByText("942M tokens").element();

describe("ProviderUsagePanelContent details", () => {
  it("shows the reset time and remaining quota before expanding details", async () => {
    await mount();
    const track = page.getByRole("progressbar", { name: "Weekly remaining" });
    await expect.element(track).toHaveAttribute("aria-valuenow", "14");
    await expect.element(track).toHaveAttribute("aria-valuetext", "14% left");
    const reset = page.getByText(/^Resets in /);
    await expect.element(reset).toHaveAttribute("datetime", rateLimits[0]!.resetsAt!);
    await expect.element(reset).toBeVisible();
    expect(reset.element().scrollWidth).toBeLessThanOrEqual(reset.element().clientWidth);
  });

  it("keeps the amount and track in sync in used mode", async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ usageDisplay: "used" }));
    await mount();
    const track = page.getByRole("progressbar", { name: "Weekly used" });
    await expect.element(track).toHaveAttribute("aria-valuenow", "86");
    await expect.element(track).toHaveAttribute("aria-valuetext", "86% used");
    await expect.element(page.getByText("86% used")).toBeVisible();
    expect(page.getByText("Limit reached").elements()).toHaveLength(0);
  });

  it("labels a spent limit without relying on color", async () => {
    await mount({ rateLimits: [{ ...rateLimits[0]!, usedPercent: 100 }] });
    await expect.element(page.getByText("Limit reached")).toBeVisible();
    await expect.element(page.getByText("0% left")).toBeVisible();
  });

  it("keeps details collapsed behind the toggle and remembers the choice", async () => {
    await mount();
    const toggle = page.getByRole("button", { name: "Details" });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    // The collapsed region stays mounted but inert, so its contents are unreachable.
    expect(tokenTotalElement().closest("[inert]")).not.toBeNull();

    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => tokenTotalElement().closest("[inert]")).toBeNull();
    await expect
      .poll(() => JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? "{}"))
      .toMatchObject({ usageDetailsDefaultOpen: true });
  });

  it("leaves out the sections turned off in settings", async () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ usageDetailsDefaultOpen: true, usagePopoverShowUsageLines: false }),
    );
    await mount();
    await expect.element(page.getByRole("button", { name: "Use reset" })).toBeInTheDocument();
    expect(page.getByText("942M tokens").elements()).toHaveLength(0);
  });

  it("drops the Details toggle when every section is turned off", async () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ usagePopoverShowResetCredits: false, usagePopoverShowUsageLines: false }),
    );
    await mount();
    await expect.element(page.getByText("Weekly")).toBeInTheDocument();
    expect(page.getByRole("button", { name: "Details" }).elements()).toHaveLength(0);
  });

  it("shows details directly when there are no limit rows", async () => {
    await mount({ rateLimits: [] });
    await expect.element(page.getByText("942M tokens")).toBeVisible();
    expect(page.getByRole("button", { name: "Details" }).elements()).toHaveLength(0);
  });
});
