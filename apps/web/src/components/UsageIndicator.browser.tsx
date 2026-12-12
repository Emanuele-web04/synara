import "../index.css";
import { DEFAULT_SERVER_SETTINGS_VIEW, type ServerProviderUsageSnapshot } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { serverQueryKeys, setProviderUsageQueryData } from "~/lib/serverReactQuery";
import { UsageIndicator } from "./UsageIndicator";

const settings = vi.hoisted(() => ({
  usageLocation: "composer",
  usageAppearance: "percentage",
  usageDisplay: "remaining",
  usageScope: "active",
  railUsageInstanceIds: ["claudeAgent", "claude_work"],
}));
vi.mock("~/appSettings", () => ({ useAppSettings: () => ({ settings }) }));
beforeEach(() => {
  Object.assign(settings, {
    usageLocation: "composer",
    usageAppearance: "percentage",
    usageDisplay: "remaining",
    usageScope: "active",
  });
});

function setup(snapshots: readonly ServerProviderUsageSnapshot[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(serverQueryKeys.settings(), {
    ...DEFAULT_SERVER_SETTINGS_VIEW,
    providerInstances: { claude_work: { driver: "claudeAgent", displayName: "Work" } },
  });
  setProviderUsageQueryData(client, snapshots);
  return (
    provider: ServerProviderUsageSnapshot["provider"],
    model: string,
    instanceId: string = provider,
  ) => (
    <QueryClientProvider client={client}>
      {(["composer", "sidebar", "environment"] as const).map((location) => (
        <UsageIndicator
          key={location}
          location={location}
          provider={provider}
          model={model}
          instanceId={instanceId}
        />
      ))}
    </QueryClientProvider>
  );
}

it("moves one indicator, keeps selected accounts distinct, and supports keyboard dismissal", async () => {
  await page.viewport(360, 580);
  const snapshot: ServerProviderUsageSnapshot = {
    provider: "claudeAgent",
    source: "test",
    status: "ok",
    updatedAt: new Date().toISOString(),
    usageLines: [],
    limits: [
      { window: "5h", usedPercent: 28, resetsAt: new Date(Date.now() + 8100000).toISOString() },
      {
        window: "Weekly",
        usedPercent: 62,
        resetsAt: new Date(Date.now() + 259200000).toISOString(),
      },
      {
        window: "Monthly",
        usedPercent: 14,
        resetsAt: new Date(Date.now() + 1209600000).toISOString(),
      },
      { window: "seven_day_sonnet", usedPercent: 98 },
    ],
  };
  const content = setup([
    snapshot,
    { ...snapshot, instanceId: "claude_work", limits: [{ window: "5h", usedPercent: 9.5 }] },
  ]);
  const view = await render(content("claudeAgent", "claude-opus-4"));
  const button = page.getByRole("button", { name: /Claude .*usage/ });
  expect(button.elements()).toHaveLength(1);
  expect(button.element()).toHaveTextContent("38%");
  await userEvent.keyboard("{Tab}{Enter}");
  const popup = page.getByRole("dialog");
  await expect.element(popup).toBeVisible();
  expect(popup.getByRole("progressbar").elements()).toHaveLength(4);
  expect(popup.element().querySelectorAll("time")).toHaveLength(3);
  expect(popup.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  await userEvent.keyboard("{Escape}");
  await expect.element(button).toHaveFocus();
  await view.rerender(content("claudeAgent", "claude-sonnet-4"));
  expect(button.element()).toHaveTextContent("2%");
  settings.usageScope = "selected";
  settings.usageDisplay = "used";
  settings.usageAppearance = "bars";
  await view.rerender(content("claudeAgent", "claude-sonnet-4", "claude_work"));
  expect(button.elements()).toHaveLength(1);
  expect(button.element()).toHaveAccessibleName(/Work usage:.*9.5%/);
  expect(button.element().querySelector<HTMLElement>("[data-usage-fill]")?.style.width).toBe(
    "9.5%",
  );
  await button.click();
  await expect.element(popup.getByText("Claude · Work", { exact: true })).toBeVisible();
  await expect.element(popup.getByText("Claude · Default account", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  settings.usageScope = "active";
  for (const location of ["environment", "sidebar", "hidden"]) {
    settings.usageLocation = location;
    await view.rerender(content("claudeAgent", "claude-sonnet-4", "claude_work"));
    expect(button.elements()).toHaveLength(location === "hidden" ? 0 : 1);
  }
});

it("keeps antigravity pools separate and never invents a quota for an unknown model", async () => {
  const content = setup([
    {
      provider: "antigravity",
      source: "test",
      updatedAt: new Date().toISOString(),
      status: "ok",
      usageLines: [],
      limits: [
        { window: "5h", usedPercent: 18 },
        { window: "Claude and GPT models Weekly", usedPercent: 97 },
      ],
    },
  ]);
  const view = await render(content("antigravity", "gemini-4-hydrogen"));
  const button = page.getByRole("button");
  expect(button.element()).toHaveTextContent("82%");
  expect(button.element()).toHaveAccessibleName(/82% remaining/);
  expect(button.element()).not.toHaveAccessibleName(/3% remaining/);
  await view.rerender(content("antigravity", "claude-opus"));
  expect(button.element()).toHaveTextContent("3%");
  await view.rerender(content("antigravity", "unmapped"));
  expect(button.element()).toHaveTextContent("—");
  expect(button.element()).not.toHaveAccessibleName(/%/);
});

it("distinguishes a stale spending cap, credits, unlimited, and an expired window", async () => {
  const base = {
    source: "test",
    updatedAt: new Date().toISOString(),
    status: "ok",
    limits: [],
  } as const;
  const content = setup([
    {
      ...base,
      provider: "cursor",
      stale: true,
      usageLines: [{ kind: "spending", label: "Spending", value: "$2", usedPercent: 40 }],
    },
    {
      ...base,
      provider: "claudeAgent",
      usageLines: [{ kind: "credits", label: "Credits", value: "12" }],
    },
    {
      ...base,
      provider: "codex",
      usageLines: [{ kind: "unlimited", label: "Credits", value: "Unlimited" }],
    },
    {
      ...base,
      provider: "opencode",
      limits: [
        { window: "5h", usedPercent: 100, resetsAt: new Date(Date.now() - 60000).toISOString() },
      ],
      usageLines: [],
    },
  ]);
  const view = await render(content("cursor", "auto"));
  const button = page.getByRole("button");
  expect(button.element()).toHaveTextContent("~60%");
  await view.rerender(content("claudeAgent", "sonnet"));
  expect(button.element()).toHaveTextContent("12");
  await view.rerender(content("codex", "auto"));
  expect(button.element()).toHaveTextContent("∞");
  await view.rerender(content("opencode", "auto"));
  expect(button.element()).not.toHaveTextContent("0%");
});
