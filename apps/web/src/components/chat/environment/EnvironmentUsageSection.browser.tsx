// FILE: EnvironmentUsageSection.browser.tsx
// Purpose: Browser coverage for provider-account usage rows and multi-window summaries.

import "../../../index.css";

import { DEFAULT_SERVER_SETTINGS_VIEW, type ServerProviderUsageSnapshot } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const settings = vi.hoisted(() => ({
  codexHomePath: "",
  disabledProviders: [] as string[],
  usageLocation: "environment",
  usageScope: "active",
  usageAppearance: "percentage",
  usageDisplay: "remaining",
  railUsageInstanceIds: ["codex", "codex_work"],
}));

vi.mock("~/appSettings", () => ({
  useAppSettings: () => ({ settings }),
}));

import { serverQueryKeys, setProviderUsageQueryData } from "~/lib/serverReactQuery";

import { EnvironmentUsageSection } from "./EnvironmentUsageSection";

function snapshot(
  provider: ServerProviderUsageSnapshot["provider"],
  limits: ServerProviderUsageSnapshot["limits"],
  usageLines: ServerProviderUsageSnapshot["usageLines"] = [],
): ServerProviderUsageSnapshot {
  return {
    provider,
    updatedAt: new Date().toISOString(),
    limits,
    usageLines,
    source: "test",
    status: "ok",
  };
}

function createQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
}

describe("EnvironmentUsageSection", () => {
  beforeEach(() => {
    settings.usageScope = "active";
  });

  it("shows one live warning on its account even without a usage snapshot, then clears on recovery", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, []);
    queryClient.setQueryData(serverQueryKeys.settings(), {
      ...DEFAULT_SERVER_SETTINGS_VIEW,
      providerInstances: { claude_work: { driver: "claudeAgent", displayName: "Work" } },
    });
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection
          provider="claudeAgent"
          activeInstanceId="claude_work"
          rateLimitStatus={{ status: "allowed_warning", utilization: 0.91 }}
        />
      </QueryClientProvider>,
    );
    await expect
      .element(page.getByRole("button", { name: /Claude · Work usage:.*Approaching rate limit/ }))
      .toBeVisible();
    expect(
      page.getByText("Approaching rate limit (91% used).", { exact: true }).all(),
    ).toHaveLength(1);
    expect(page.getByRole("button", { name: /Claude usage:/ }).query()).toBeNull();
    await screen.rerender(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection
          provider="claudeAgent"
          activeInstanceId="claude_work"
          rateLimitStatus={null}
        />
      </QueryClientProvider>,
    );
    expect(
      page.getByText("Approaching rate limit (91% used).", { exact: true }).query(),
    ).toBeNull();
  });

  it("keeps a named default account visible when its login expires", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      {
        ...snapshot("codex", []),
        instanceId: "codex",
        status: "needs-auth",
        detail: "Sign in to Personal.",
      },
      {
        ...snapshot("codex", [{ window: "Weekly", usedPercent: 60, windowDurationMins: 10_080 }]),
        instanceId: "codex_work",
      },
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), {
      ...DEFAULT_SERVER_SETTINGS_VIEW,
      providerInstances: {
        codex: { driver: "codex", displayName: "Personal" },
        codex_work: { driver: "codex", displayName: "Work" },
      },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="codex" />
      </QueryClientProvider>,
    );

    const personal = page.getByRole("button", { name: "Codex · Personal usage: Sign in" });
    await expect.element(personal).toBeVisible();
    await personal.click();
    await expect.element(page.getByText("Sign in to Personal.", { exact: true })).toBeVisible();
    expect(page.getByText("40% left", { exact: true }).query()).toBeNull();
  });

  it("shows only the active provider's usage and updates when the provider changes", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      snapshot("codex", [
        { window: "Weekly", usedPercent: 18, windowDurationMins: 10_080 },
        { window: "5h", usedPercent: 5, windowDurationMins: 300 },
      ]),
      snapshot("claudeAgent", [{ window: "Weekly", usedPercent: 54, windowDurationMins: 10_080 }]),
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="codex" />
      </QueryClientProvider>,
    );

    const codex = page.getByRole("button", {
      name: "Codex usage: 5h 95% remaining, Weekly 82% remaining",
    });
    await expect.element(codex).toBeVisible();
    expect(page.getByRole("button", { name: /Claude usage:/ }).query()).toBeNull();
    await expect.element(codex).toHaveTextContent("82%");
    expect(codex.getByText("95%", { exact: true }).query()).toBeNull();
    expect(codex.getByText("5h", { exact: true }).query()).toBeNull();
    expect(codex.getByText("Weekly", { exact: true }).query()).toBeNull();

    await codex.click();

    await expect.element(page.getByText("95% left", { exact: true })).toBeVisible();
    await expect.element(page.getByText("82% left", { exact: true })).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await screen.rerender(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="claudeAgent" />
      </QueryClientProvider>,
    );
    await expect
      .element(page.getByRole("button", { name: "Claude usage: Weekly 46% remaining" }))
      .toBeVisible();
    expect(page.getByRole("button", { name: /Codex usage:/ }).query()).toBeNull();
  });

  it("shows a dash when only another provider has usage", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      snapshot("codex", [{ window: "Weekly", usedPercent: 18 }]),
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);

    await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="claudeAgent" />
      </QueryClientProvider>,
    );

    const claude = page.getByRole("button", { name: "Claude usage: No data" });
    await expect.element(claude).toHaveTextContent("—");
    expect(document.querySelector('button[aria-label^="Codex usage:"]')).toBeNull();
  });

  it("shows both selected accounts and opens each account's own usage", async () => {
    settings.usageScope = "selected";
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      {
        ...snapshot("codex", [{ window: "Weekly", usedPercent: 18, windowDurationMins: 10_080 }]),
        instanceId: "codex",
      },
      {
        ...snapshot("codex", [{ window: "Weekly", usedPercent: 60, windowDurationMins: 10_080 }]),
        instanceId: "codex_work",
      },
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), {
      ...DEFAULT_SERVER_SETTINGS_VIEW,
      providerInstances: {
        codex: { driver: "codex", displayName: "Personal" },
        codex_work: { driver: "codex", displayName: "Work" },
      },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="codex" />
      </QueryClientProvider>,
    );

    await expect
      .element(
        page.getByRole("button", {
          name: "Codex · Personal usage: Weekly 82% remaining",
        }),
      )
      .toBeVisible();
    const work = page.getByRole("button", {
      name: "Codex · Work usage: Weekly 40% remaining",
    });
    await expect.element(work).toBeVisible();
    await work.click();
    await expect.element(page.getByText("40% left", { exact: true })).toBeVisible();
    expect(page.getByText("82% left", { exact: true }).query()).toBeNull();
  });

  it("only shows an enabled sibling when it becomes active", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      {
        ...snapshot("codex", [{ window: "Weekly", usedPercent: 60, windowDurationMins: 10_080 }]),
        instanceId: "codex_work",
      },
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), {
      ...DEFAULT_SERVER_SETTINGS_VIEW,
      providers: {
        ...DEFAULT_SERVER_SETTINGS_VIEW.providers,
        codex: { ...DEFAULT_SERVER_SETTINGS_VIEW.providers.codex, enabled: false },
      },
      providerInstances: { codex_work: { driver: "codex", displayName: "Work", enabled: true } },
    });

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="codex" />
      </QueryClientProvider>,
    );

    expect(page.getByRole("button", { name: /Codex · Work usage:/ }).query()).toBeNull();
    await screen.rerender(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="codex" activeInstanceId="codex_work" />
      </QueryClientProvider>,
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Codex · Work usage: Weekly 40% remaining",
        }),
      )
      .toBeVisible();
  });

  it("shows an expired additional account without borrowing another account's usage", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      {
        ...snapshot("codex", [{ window: "Weekly", usedPercent: 18, windowDurationMins: 10_080 }]),
        instanceId: "codex",
      },
      {
        ...snapshot("codex", []),
        instanceId: "codex_work",
        status: "needs-auth",
        detail: "Sign in to Work.",
      },
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), {
      ...DEFAULT_SERVER_SETTINGS_VIEW,
      providerInstances: { codex_work: { driver: "codex", displayName: "Work" } },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="codex" activeInstanceId="codex_work" />
      </QueryClientProvider>,
    );

    const work = page.getByRole("button", { name: "Codex · Work usage: Sign in" });
    await expect.element(work).toBeVisible();
    await work.click();
    await expect.element(page.getByText("Sign in to Work.", { exact: true })).toBeVisible();
    expect(page.getByText("82% left", { exact: true }).query()).toBeNull();
  });

  it("shows the row from usage lines alone when the provider reports no limit windows", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      snapshot(
        "droid",
        [],
        [{ label: "Limits", value: "Remaining limits stay in the Droid CLI." }],
      ),
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);

    await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="droid" />
      </QueryClientProvider>,
    );

    await expect
      .element(page.getByRole("button", { name: "Droid usage: Connected" }))
      .toBeVisible();
  });

  it("hides the section when the active provider is disabled", async () => {
    const queryClient = createQueryClient();
    setProviderUsageQueryData(queryClient, [
      snapshot("cursor", [{ window: "Current", usedPercent: 30 }]),
      snapshot("codex", [{ window: "Weekly", usedPercent: 18 }]),
    ]);
    queryClient.setQueryData(serverQueryKeys.settings(), {
      ...DEFAULT_SERVER_SETTINGS_VIEW,
      providers: {
        ...DEFAULT_SERVER_SETTINGS_VIEW.providers,
        cursor: { ...DEFAULT_SERVER_SETTINGS_VIEW.providers.cursor, enabled: false },
      },
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentUsageSection provider="cursor" />
      </QueryClientProvider>,
    );

    expect(document.querySelector('button[aria-label^="Cursor usage:"]')).toBeNull();
    expect(page.getByText("Usage", { exact: true }).query()).toBeNull();
  });
});
