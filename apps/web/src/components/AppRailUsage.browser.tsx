import "../index.css";

import {
  DEFAULT_SERVER_SETTINGS_VIEW,
  type ServerListProviderUsageInput,
  type ServerProviderUsageSnapshot,
  type ServerSettingsView,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const settings = vi.hoisted(() => ({
  usageLocation: "sidebar",
  usageScope: "selected",
  usageAppearance: "both",
  usageDisplay: "remaining",
  codexHomePath: "",
  disabledProviders: [] as string[],
  railUsageProviders: ["codex"],
  railUsageInstanceIds: null as string[] | null,
}));
const updateSettings = vi.hoisted(() => vi.fn());

vi.mock("~/appSettings", () => ({ useAppSettings: () => ({ settings, updateSettings }) }));

import { serverQueryKeys, setProviderUsageQueryData } from "~/lib/serverReactQuery";
import {
  DEFAULT_THEME_STATE,
  buildThemeCssVariables,
  getAvailableCodeThemes,
  resolveThemePack,
  setThemeCodeThemeId,
  type ThemeVariant,
} from "~/theme/theme.logic";

import { AppRailUsage } from "./AppRailUsage";
import { ProviderUsageSettingsPanel } from "./settings/ProviderUsageSettingsPanel";

/** The app projects its theme pack into root variables on mount; the meter needs them. */
function applyTheme(variant: ThemeVariant, themeId?: string) {
  const root = document.documentElement;
  root.classList.toggle("dark", variant === "dark");
  const state = themeId
    ? setThemeCodeThemeId(DEFAULT_THEME_STATE, variant, themeId)
    : DEFAULT_THEME_STATE;
  const build = buildThemeCssVariables(resolveThemePack(state, variant), variant);
  for (const [name, value] of Object.entries(build.variables)) {
    root.style.setProperty(name, value);
  }
}

/** Paint the translucent meter over the sidebar before measuring WCAG contrast. */
function meterContrast(meter: Element, fill: Element, sidebar: Element) {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  function paint(element: Element) {
    context.fillStyle = getComputedStyle(element).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  }
  paint(sidebar);
  const track = paint(meter);
  const ink = paint(fill);
  return (Math.max(track, ink) + 0.05) / (Math.min(track, ink) + 0.05);
}

function expectMeter(button: Element, remaining: number) {
  expect(button).toHaveTextContent(`${remaining}%`);
  const fill = button.querySelector<HTMLElement>("[data-usage-meter] [data-usage-fill]");
  expect(fill?.style.width).toBe(`${remaining}%`);
}

function railSwitch(label: string) {
  return page.getByRole("switch", { name: `Show ${label} usage`, exact: true });
}

async function renderAccounts(
  snapshots: readonly ServerProviderUsageSnapshot[] | undefined,
  serverSettings: ServerSettingsView = DEFAULT_SERVER_SETTINGS_VIEW,
  showSettings = false,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  if (snapshots) setProviderUsageQueryData(client, snapshots);
  client.setQueryData(serverQueryKeys.settings(), serverSettings);
  const onOpenUsageSettings = vi.fn();
  const content = () => (
    <div data-sidebar-layout="rail">
      <QueryClientProvider client={client}>
        {showSettings ? (
          <div className="flex items-start gap-6 p-6">
            <div
              data-testid="usage-rail"
              className="flex w-12 shrink-0 flex-col items-center gap-1 rounded-lg bg-sidebar py-2"
            >
              <AppRailUsage onOpenUsageSettings={onOpenUsageSettings} />
            </div>
            <div className="w-[520px] space-y-6">
              <ProviderUsageSettingsPanel />
            </div>
          </div>
        ) : (
          <AppRailUsage onOpenUsageSettings={onOpenUsageSettings} />
        )}
      </QueryClientProvider>
    </div>
  );
  const view = await render(content());
  return { client, onOpenUsageSettings, rerender: () => view.rerender(content()) };
}

async function renderUsage(
  limits: ServerProviderUsageSnapshot["limits"],
  status: ServerProviderUsageSnapshot["status"] = "ok",
) {
  const { onOpenUsageSettings } = await renderAccounts([
    {
      provider: "codex",
      updatedAt: new Date().toISOString(),
      status,
      source: "test",
      limits,
      usageLines: [],
    } satisfies ServerProviderUsageSnapshot,
  ]);
  return onOpenUsageSettings;
}

const claudeSettings: ServerSettingsView = {
  ...DEFAULT_SERVER_SETTINGS_VIEW,
  providerInstances: {
    claude_work: { driver: "claudeAgent", displayName: "Work", accentColor: "#2563eb" },
  },
};
const claudeSnapshots: readonly ServerProviderUsageSnapshot[] = [
  {
    provider: "claudeAgent",
    instanceId: "claude_work",
    updatedAt: new Date().toISOString(),
    status: "ok",
    source: "test",
    limits: [{ window: "Weekly", usedPercent: 80 }],
    usageLines: [],
  },
  {
    provider: "claudeAgent",
    instanceId: "claudeAgent",
    updatedAt: new Date().toISOString(),
    status: "ok",
    source: "test",
    limits: [{ window: "Weekly", usedPercent: 25 }],
    usageLines: [],
  },
];

describe("AppRailUsage", () => {
  let previousStyle: string | null;
  let previousDark: boolean;
  beforeEach(() => {
    previousStyle = document.documentElement.getAttribute("style");
    previousDark = document.documentElement.classList.contains("dark");
    applyTheme("light");
    settings.disabledProviders = [];
    settings.railUsageProviders = ["codex"];
    settings.railUsageInstanceIds = null;
    updateSettings.mockReset().mockImplementation((patch) => Object.assign(settings, patch));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    const root = document.documentElement;
    root.classList.toggle("dark", previousDark);
    if (previousStyle === null) root.removeAttribute("style");
    else root.setAttribute("style", previousStyle);
  });

  it("advances to the next quota and expires cached readings without a poll", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const now = Date.now();
      await renderUsage([
        { window: "5h", usedPercent: 83, resetsAt: new Date(now + 1000).toISOString() },
        { window: "Weekly", usedPercent: 46, resetsAt: new Date(now + 5000).toISOString() },
      ]);
      const button = page.getByRole("button", { name: /^Codex usage:/ });
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      expectMeter(button.element(), 17);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      expectMeter(button.element(), 54);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(button.element()).toHaveAttribute("data-usage-state", "empty");
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("starts the selected account's usage query only after rail deferral ends", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);
    const listProviderUsage = vi.fn(async () => [
      {
        provider: "codex",
        updatedAt: new Date().toISOString(),
        source: "test",
        status: "ok",
        limits: [{ window: "Weekly", usedPercent: 20 }],
        usageLines: [],
      } satisfies ServerProviderUsageSnapshot,
    ]);
    vi.stubGlobal("nativeApi", { server: { listProviderUsage } });
    const openUsage = vi.fn();
    const rail = (deferUsage: boolean) => (
      <QueryClientProvider client={client}>
        <AppRailUsage onOpenUsageSettings={openUsage} deferUsage={deferUsage} />
      </QueryClientProvider>
    );
    const view = await render(rail(true));
    expect(listProviderUsage).not.toHaveBeenCalled();
    const codex = page.getByRole("button", { name: /^Codex usage:/ });
    await expect.element(codex).toHaveAttribute("data-usage-state", "empty");
    await view.rerender(rail(false));
    await expect.element(codex).toHaveTextContent("80%");
    expect(listProviderUsage).toHaveBeenCalledOnce();
  });

  it("shows Codex quotas while selected Antigravity quotas are still loading", async () => {
    settings.railUsageInstanceIds = ["codex", "antigravity"];
    const codex: ServerProviderUsageSnapshot = {
      provider: "codex",
      updatedAt: new Date().toISOString(),
      source: "test",
      status: "ok",
      limits: [{ window: "Weekly", usedPercent: 20 }],
      usageLines: [],
    };
    const antigravity = { ...codex, provider: "antigravity" } as const;
    let releaseQuota!: (snapshot: ServerProviderUsageSnapshot) => void;
    const slow = new Promise<ServerProviderUsageSnapshot>((resolve) => {
      releaseQuota = resolve;
    });
    const listProviderUsage = vi.fn(async (input: ServerListProviderUsageInput) => {
      if (input.excludeProvider === "antigravity") return [codex];
      const quota = await slow;
      return input.provider === "antigravity" ? [quota] : [codex, quota];
    });
    vi.stubGlobal("nativeApi", { server: { listProviderUsage } });

    try {
      await renderAccounts(undefined);
      const pending = page.getByRole("button", { name: /^Antigravity usage:/ });
      await expect
        .element(page.getByRole("button", { name: /^Codex usage:/ }))
        .toHaveTextContent("80%");
      await expect.element(pending).toHaveAttribute("data-usage-state", "empty");
      releaseQuota(antigravity);
      await expect.element(pending).toHaveTextContent("80%");
    } finally {
      releaseQuota(antigravity);
    }
  });

  it("hides globally disabled selected accounts without erasing their saved selection", async () => {
    settings.disabledProviders = ["codex"];
    await renderUsage([{ window: "Weekly", usedPercent: 35 }]);
    expect(page.getByRole("button", { name: /^Codex usage:/ }).elements()).toHaveLength(0);
    expect(settings.railUsageProviders).toEqual(["codex"]);
  });

  it("selects up to four accounts in Settings and shows each Claude account's meter and popover", async () => {
    settings.railUsageInstanceIds = [];
    const { rerender } = await renderAccounts(claudeSnapshots, claudeSettings, true);
    const personalSwitch = railSwitch("Claude · Default account");
    const workSwitch = railSwitch("Claude · Work");
    const fourAccounts = [personalSwitch, workSwitch, railSwitch("Codex"), railSwitch("Cursor")];
    for (const accountSwitch of fourAccounts) {
      await accountSwitch.click();
      await rerender();
    }
    expect(updateSettings).toHaveBeenLastCalledWith({
      railUsageInstanceIds: ["claudeAgent", "claude_work", "codex", "cursor"],
    });
    for (const accountSwitch of fourAccounts) {
      await expect.element(accountSwitch).toBeChecked();
    }
    await expect.element(railSwitch("OpenCode")).toBeDisabled();

    const personal = page.getByRole("button", { name: /^Claude · Default account usage:/ });
    const work = page.getByRole("button", { name: /^Claude · Work usage:/ });
    await expect.element(personal).toBeVisible();
    await expect.element(work).toBeVisible();
    expectMeter(personal.element(), 75);
    expectMeter(work.element(), 20);
    expect(work.element().querySelector('[data-accent="#2563eb"]')).not.toBeNull();
    await work.click();
    const popover = page.getByRole("dialog");
    await expect.element(popover.getByText("Claude · Work", { exact: true })).toBeVisible();
    await expect.element(popover.getByText("20% left", { exact: true })).toBeVisible();

    await work.click();
    await workSwitch.click();
    await rerender();
    await expect.element(work).not.toBeInTheDocument();
    await expect.element(railSwitch("OpenCode")).toBeEnabled();
  });

  it("never borrows a sibling's usage when the selected account has no matching snapshot", async () => {
    settings.railUsageInstanceIds = ["claudeAgent"];
    await renderAccounts(
      claudeSnapshots.filter((snapshot) => snapshot.instanceId === "claude_work"),
      claudeSettings,
    );
    const personal = page.getByRole("button", { name: /^Claude · Default account usage:/ });
    await expect.element(personal).toHaveAttribute("data-usage-state", "empty");
    await expect.element(personal).toHaveTextContent("—");
    expect(personal.element().querySelector("[data-usage-fill]")).toBeNull();
  });

  it("keeps the model picker's neutral marker for an additional account without an accent", async () => {
    settings.railUsageInstanceIds = ["claudeAgent", "claude_work"];
    await renderAccounts(claudeSnapshots, {
      ...claudeSettings,
      providerInstances: { claude_work: { driver: "claudeAgent", displayName: "Work" } },
    });
    const personal = page.getByRole("button", { name: /^Claude · Default account usage:/ });
    const work = page.getByRole("button", { name: /^Claude · Work usage:/ });
    expect(
      personal.element().querySelector('span.rounded-full.bg-muted-foreground[aria-hidden="true"]'),
    ).toBeNull();
    expect(
      work.element().querySelector('span.rounded-full.bg-muted-foreground[aria-hidden="true"]'),
    ).not.toBeNull();
  });

  it("preserves a disabled account selection when another tile is changed", async () => {
    settings.railUsageInstanceIds = ["claude_work", "codex"];
    const { client, rerender } = await renderAccounts(
      claudeSnapshots,
      {
        ...claudeSettings,
        providerInstances: {
          claude_work: { driver: "claudeAgent", displayName: "Work", enabled: false },
        },
      },
      true,
    );
    await railSwitch("Codex").click();
    await rerender();
    expect(settings.railUsageInstanceIds).toEqual(["claude_work"]);
    for (const label of ["Claude", "Cursor", "OpenCode", "Codex"]) {
      await railSwitch(label).click();
      await rerender();
    }
    const saved = ["claude_work", "claudeAgent", "cursor", "opencode", "codex"];
    expect(settings.railUsageInstanceIds).toEqual(saved);
    client.setQueryData(serverQueryKeys.settings(), claudeSettings);
    await rerender();
    await expect.element(railSwitch("Claude · Work")).toBeChecked();
    await expect.element(page.getByRole("button", { name: /^Claude · Work usage:/ })).toBeVisible();
    await expect.element(railSwitch("Codex")).not.toBeChecked();
    expect(settings.railUsageInstanceIds).toEqual(saved);
  });

  it("hides disabled and removed accounts even when their usage remains cached", async () => {
    settings.railUsageInstanceIds = ["claude_work", "claude_removed"];
    await renderAccounts(
      [...claudeSnapshots, { ...claudeSnapshots[0]!, instanceId: "claude_removed" }],
      {
        ...claudeSettings,
        providerInstances: { claude_work: { driver: "claudeAgent", enabled: false } },
      },
    );
    await expect
      .element(page.getByRole("button", { name: /Claude.*usage:/ }))
      .not.toBeInTheDocument();
  });

  it("shows the lowest quota and opens all three windows with resets on click", async () => {
    settings.railUsageProviders = ["opencode"];
    const now = Date.now();
    const resetsAt = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
    const { onOpenUsageSettings } = await renderAccounts([
      {
        provider: "opencode",
        updatedAt: new Date(now).toISOString(),
        status: "ok",
        source: "test",
        limits: [
          { window: "5h", usedPercent: 22, resetsAt: resetsAt(1) },
          { window: "Weekly", usedPercent: 57, resetsAt: resetsAt(72) },
          { window: "Monthly", usedPercent: 88, resetsAt: resetsAt(288) },
        ],
        usageLines: [],
      },
    ]);

    const button = page.getByRole("button", { name: /^OpenCode usage:/ });
    await expect.element(button).toBeVisible();
    expect(button.element().querySelectorAll("[data-usage-meter]")).toHaveLength(1);
    expectMeter(button.element(), 12);
    await expect.element(button).toHaveAttribute("data-usage-state", "low");
    await button.click();
    expect(onOpenUsageSettings).not.toHaveBeenCalled();
    await expect.element(page.getByText("78% left", { exact: true })).toBeVisible();
    await expect.element(page.getByText("43% left", { exact: true })).toBeVisible();
    await expect.element(page.getByText("12% left", { exact: true })).toBeVisible();
    expect(page.getByText(/^Resets in /).elements()).toHaveLength(3);
    await page.getByRole("button", { name: /Settings/i }).click();
    expect(onOpenUsageSettings).toHaveBeenCalledOnce();
  });

  it("uses the tighter named model limit when present", async () => {
    await renderUsage([
      { window: "seven_day", usedPercent: 57, windowDurationMins: 10_080 },
      { window: "five_hour", usedPercent: 22, windowDurationMins: 300 },
      { window: "seven_day_sonnet", usedPercent: 96, windowDurationMins: 10_080 },
    ]);
    const button = page.getByRole("button", { name: /^Codex usage:/ });
    await expect.element(button).toBeVisible();
    expectMeter(button.element(), 4);
  });

  it("shows remaining quota in each state and keeps the fill legible across themes", async () => {
    const cases = [
      { remaining: 43, state: "normal" },
      { remaining: 18, state: "low" },
      { remaining: 0, state: "exhausted" },
    ] as const;
    const clientFor = (remaining: number) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, enabled: false } },
      });
      setProviderUsageQueryData(client, [
        {
          provider: "codex",
          updatedAt: new Date().toISOString(),
          status: "ok",
          source: "test",
          limits: [{ window: "Weekly", usedPercent: 100 - remaining }],
          usageLines: [],
        } satisfies ServerProviderUsageSnapshot,
      ]);
      client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);
      return client;
    };
    await render(
      <div data-sidebar-layout="rail" className="flex items-start gap-4">
        {cases.map(({ remaining, state }) => (
          <div
            key={state}
            data-state={state}
            className="flex w-12 flex-col items-center gap-1 bg-sidebar py-2"
          >
            <QueryClientProvider client={clientFor(remaining)}>
              <AppRailUsage onOpenUsageSettings={() => {}} />
            </QueryClientProvider>
          </div>
        ))}
      </div>,
    );
    for (const { state, remaining } of cases) {
      const sidebar = document.querySelector(`[data-state="${state}"]`)!;
      const button = sidebar.querySelector("button")!;
      expect(button).toHaveAttribute("data-usage-state", state);
      expectMeter(button, remaining);
      const meter = button.querySelector("[data-usage-meter]")!;
      const fill = meter.querySelector("[data-usage-fill]")!;
      expect(getComputedStyle(fill).backgroundImage).toBe("none");
      expect(getComputedStyle(fill).backgroundColor).toBe(getComputedStyle(fill).color);
      if (remaining === 0) continue;
      for (const theme of ["light", "dark"] as const) {
        for (const { id } of getAvailableCodeThemes(theme)) {
          applyTheme(theme, id);
          expect(
            meterContrast(meter, fill, sidebar),
            `${id} ${theme} ${state}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it("gives the low tier its own tone so a nearly spent quota is not read as healthy", async () => {
    const clientFor = (remaining: number) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, enabled: false } },
      });
      setProviderUsageQueryData(client, [
        {
          provider: "codex",
          updatedAt: new Date().toISOString(),
          status: "ok",
          source: "test",
          limits: [{ window: "Weekly", usedPercent: 100 - remaining }],
          usageLines: [],
        } satisfies ServerProviderUsageSnapshot,
      ]);
      client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);
      return client;
    };
    const cases = [
      { remaining: 43, state: "normal" },
      { remaining: 18, state: "low" },
    ] as const;
    await render(
      <div data-sidebar-layout="rail" className="flex items-start gap-4">
        {cases.map(({ remaining, state }) => (
          <div
            key={state}
            data-state={state}
            className="flex w-12 flex-col items-center gap-1 bg-sidebar py-2"
          >
            <QueryClientProvider client={clientFor(remaining)}>
              <AppRailUsage onOpenUsageSettings={() => {}} />
            </QueryClientProvider>
          </div>
        ))}
      </div>,
    );

    const sidebarFor = (state: string) => document.querySelector(`[data-state="${state}"]`)!;
    const buttonFor = (state: string) => {
      const button = sidebarFor(state).querySelector("button")!;
      expect(button).toHaveAttribute("data-usage-state", state);
      return button;
    };
    const normalColor = getComputedStyle(buttonFor("normal")).color;
    const lowColor = getComputedStyle(buttonFor("low")).color;
    expect(lowColor).not.toBe(normalColor);
    const lowFill = sidebarFor("low").querySelector("[data-usage-fill]")!;
    expect(getComputedStyle(lowFill).backgroundColor).toBe(lowColor);
    for (const theme of ["light", "dark"] as const) {
      for (const { id } of getAvailableCodeThemes(theme)) {
        applyTheme(theme, id);
        for (const { state } of cases) {
          const sidebar = sidebarFor(state);
          const meter = sidebar.querySelector("[data-usage-meter]")!;
          const fill = meter.querySelector("[data-usage-fill]")!;
          expect(
            meterContrast(meter, fill, sidebar),
            `${id} ${theme} ${state}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it("lists every window, including an exhausted one, in the popover", async () => {
    await renderUsage([
      { window: "Weekly", usedPercent: 0 },
      { window: "5h", usedPercent: 100 },
    ]);
    const button = page.getByRole("button", {
      name: /^Codex usage: 5h 0% remaining, Weekly 100% remaining/,
    });
    await expect.element(button).toHaveAttribute("data-usage-state", "exhausted");
    expectMeter(button.element(), 0);
    await button.click();
    await expect.element(page.getByText("0% left", { exact: true }).last()).toBeVisible();
    await expect.element(page.getByText("100% left", { exact: true }).last()).toBeVisible();
  });

  it("distinguishes unavailable usage from an exhausted quota", async () => {
    await renderUsage([], "error");
    const button = page.getByRole("button", { name: /^Codex usage: Unavailable/ });
    await expect.element(button).toHaveAttribute("data-usage-state", "empty");
    await expect.element(button).toHaveTextContent("—");
    expect(button.element().querySelector("[data-usage-fill]")).toBeNull();
  });
});
