import "../../../index.css";

import {
  ThreadId,
  type ServerProviderStatus,
  type ServerProviderUsageSnapshot,
  type TerminalEvent,
  type TerminalOpenInput,
} from "@synara/contracts";
import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";
import { page, userEvent } from "vitest/browser";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { StrictMode, useState } from "react";

const harness = vi.hoisted(() => ({
  statuses: [] as ServerProviderStatus[],
  usage: [] as ServerProviderUsageSnapshot[],
  refresh: vi.fn(),
  invalidate: vi.fn(async () => {}),
  terminalListener: null as ((event: TerminalEvent) => void) | null,
  api: {
    terminal: {
      open: vi.fn(),
      write: vi.fn(async () => {}),
      resize: vi.fn(async () => {}),
      ackOutput: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      onEvent: vi.fn(),
    },
    shell: { openExternal: vi.fn(async () => {}) },
  },
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const queryClient = { invalidateQueries: harness.invalidate };
  return {
    ...(await importOriginal<typeof import("@tanstack/react-query")>()),
    useQueryClient: () => queryClient,
    useQuery: (options: { queryKey?: readonly string[] }) => ({
      data:
        options.queryKey?.[1] === "allProviderUsage"
          ? harness.usage
          : { providers: harness.statuses, cwd: "/tmp" },
      isPending: false,
    }),
  };
});
vi.mock("~/lib/serverReactQuery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/serverReactQuery")>()),
  serverConfigQueryOptions: () => ({}),
  serverQueryKeys: {
    config: () => ["config"],
    settings: () => ["settings"],
    allProviderUsage: () => ["server", "allProviderUsage"],
  },
}));
vi.mock("~/hooks/useProviderStatusesForLocalConfig", () => ({
  useProviderStatusesForLocalConfig: () => harness.statuses,
}));
vi.mock("~/hooks/useProviderStatusRefresh", () => ({
  useRefreshProviderStatusesNow: () => harness.refresh,
}));

// The account detail view shows the Usage page's card; its own data hooks are covered there.
vi.mock("../ProviderUsageSettingsPanel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ProviderUsageSettingsPanel")>()),
  ProviderUsageCard: (props: { accountLabel: string | null }) => (
    <div data-testid="account-usage-card">{props.accountLabel}</div>
  ),
}));

vi.mock("~/nativeApi", () => ({
  readNativeApi: () => harness.api,
  ensureNativeApi: () => harness.api,
  readNativeApiServerCapability: () => false,
  onNativeApiServerCapabilitiesChange: () => () => undefined,
}));

import { AppSettingsSchema, type AppSettings } from "~/appSettings";
import TerminalViewport from "../../terminal/TerminalViewport";
import { terminalRuntimeRegistry } from "../../terminal/terminalRuntimeRegistry";
import { AccountsSettingsPanel } from "./AccountsSettingsPanel";

// The terminal runtime subscribes once for the whole file and the sign-in window once per
// attempt; events reach every listener still subscribed.
const terminalListeners = new Set<(event: TerminalEvent) => void>();

const defaults = AppSettingsSchema.makeUnsafe({});
const props = {
  defaults,
  settings: defaults,
  updateSettings: vi.fn(),
  updateSettingsAndWait: vi.fn(async () => {}),
};

/** The Accounts page with its list ↔ account navigation held in local state. */
function AccountsHarness(harnessProps: {
  settings: AppSettings;
  defaults: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  updateSettingsAndWait: (patch: Partial<AppSettings>) => Promise<void>;
  initialAccountId?: string | null;
}) {
  const [accountId, setAccountId] = useState<string | null>(harnessProps.initialAccountId ?? null);
  return (
    <AccountsSettingsPanel
      active
      settings={harnessProps.settings}
      defaults={harnessProps.defaults}
      updateSettings={harnessProps.updateSettings}
      updateSettingsAndWait={harnessProps.updateSettingsAndWait}
      accountId={accountId}
      onOpenAccount={setAccountId}
    />
  );
}

beforeEach(() => {
  harness.usage = [];
  harness.refresh.mockReset();
  harness.api.terminal.open.mockReset().mockImplementation(async (input: TerminalOpenInput) => ({
    ...input,
    status: "running",
    history: "",
    pid: 1234,
    exitCode: null,
    exitSignal: null,
    updatedAt: "2026-10-02T12:00:00Z",
  }));
  harness.api.terminal.write.mockClear();
  harness.api.shell.openExternal.mockClear();
  harness.api.terminal.close.mockReset().mockResolvedValue(undefined);
  harness.terminalListener = (event) => {
    for (const listener of terminalListeners) listener(event);
  };
  harness.api.terminal.onEvent.mockImplementation((listener: (event: TerminalEvent) => void) => {
    terminalListeners.add(listener);
    return () => {
      terminalListeners.delete(listener);
    };
  });
  harness.statuses = PROVIDER_DESCRIPTORS.map(({ kind }) => ({
    provider: kind,
    instanceId: kind,
    driver: kind,
    status: kind === "opencode" ? "error" : "ready",
    available: kind !== "opencode",
    authStatus: kind === "claudeAgent" ? "unauthenticated" : "authenticated",
    checkedAt: "2026-09-16T21:46:18.000Z",
    ...(kind === "opencode"
      ? { message: "OpenCode CLI (`opencode`) is not installed or not on PATH." }
      : {}),
  }));
});

// --- Accounts page: one card per agent listing every account, default included; an
// account opens its own detail view with the editor. ---

const WORK_STATUS: ServerProviderStatus = {
  provider: "codex",
  instanceId: "codex_work",
  driver: "codex",
  displayName: "Work",
  status: "error",
  available: true,
  authStatus: "unauthenticated",
  checkedAt: "2026-09-16T21:46:18.000Z",
  message: "Codex CLI is not authenticated.",
};

function accountProps(settings: Partial<typeof defaults> = {}) {
  const updateSettings = vi.fn();
  return {
    updateSettings,
    props: {
      ...props,
      updateSettings,
      settings: {
        ...defaults,
        providerInstances: {
          codex_work: {
            driver: "codex",
            displayName: "Work",
            accentColor: "#16a34a",
            enabled: true,
            config: {},
          },
          codex_old: { driver: "codex", displayName: "Old", enabled: false, config: {} },
        },
        ...settings,
      },
    },
  };
}

function codexAccountRow(name: string) {
  return page
    .getByRole("button", { name: `Select ${name}`, exact: true })
    .element()
    .closest<HTMLElement>('[role="listitem"]')!;
}

it("keeps the default account name when restoring its account defaults", async () => {
  const { props: panelProps, updateSettings } = accountProps({
    providerInstances: {
      codex: { driver: "codex", displayName: "Personal", accentColor: "#16a34a", enabled: false },
    },
  });
  await render(<AccountsHarness {...panelProps} />);
  await page.getByRole("button", { name: "Select Personal", exact: true }).click();
  await page.getByRole("button", { name: /Reset Personal account/ }).click();
  expect(updateSettings).toHaveBeenLastCalledWith({
    providerInstances: {
      codex: { driver: "codex", displayName: "Personal" },
    },
  });
});

it("shows a Claude usage authentication failure beside a locally signed-in account", async () => {
  harness.statuses = harness.statuses.map((status) =>
    status.provider === "claudeAgent" ? { ...status, authStatus: "authenticated" } : status,
  );
  harness.statuses.push({
    ...WORK_STATUS,
    provider: "claudeAgent",
    driver: "claudeAgent",
    instanceId: "claude_work",
    authStatus: "authenticated",
    status: "ready",
  });
  harness.usage = [
    {
      provider: "claudeAgent",
      instanceId: "claudeAgent",
      status: "needs-auth",
      source: "claude-oauth-usage",
      updatedAt: new Date().toISOString(),
      limits: [],
      usageLines: [],
      detail: "Claude usage credentials were rejected. Sign in again.",
    },
  ];
  const { props: panelProps } = accountProps({
    providerInstances: { claude_work: { driver: "claudeAgent", displayName: "Work", config: {} } },
  });
  await render(<AccountsHarness {...panelProps} />);
  // The list already says so beside the account.
  expect(
    page
      .getByRole("button", { name: "Select Claude", exact: true })
      .element()
      .closest('[role="listitem"]')?.textContent,
  ).toContain("Usage needs attention");
  await page.getByRole("button", { name: "Select Claude", exact: true }).click();
  const editor = page.getByRole("group", { name: "Claude account", exact: true });
  await expect.element(editor.getByText("Usage needs attention", { exact: true })).toBeVisible();
  await expect
    .element(editor.getByText("Claude usage credentials were rejected. Sign in again."))
    .toBeVisible();
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  await page.getByRole("button", { name: "Select Work", exact: true }).click();
  await expect
    .element(
      page
        .getByRole("group", { name: "Work account", exact: true })
        .getByText("Signed in locally", { exact: true }),
    )
    .toBeVisible();
});

it("lists every account of a provider, default included, with a status title and a switch", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  await render(<AccountsHarness {...accountProps().props} />);

  await expect
    .element(page.getByRole("list", { name: "Codex accounts", exact: true }))
    .toBeVisible();
  expect(codexAccountRow("Codex").textContent).toContain("Authenticated");
  expect(codexAccountRow("Work").textContent).toContain("Not authenticated");
  expect(codexAccountRow("Old").textContent).toContain("Disabled");
  // Names tell the accounts apart; an accent washes the icon of the one that has it.
  expect(codexAccountRow("Work").querySelector<HTMLElement>("[data-accent]")?.dataset.accent).toBe(
    "#16a34a",
  );
  expect(codexAccountRow("Codex").querySelector("[data-accent]")).toBeNull();

  await expect
    .element(page.getByRole("switch", { name: "Enable Codex", exact: true }))
    .toBeChecked();
  await expect
    .element(page.getByRole("switch", { name: "Enable Old", exact: true }))
    .not.toBeChecked();

  // The default account keeps its own sign-in folder; the binary path and other CLI
  // options are provider-wide and live under Providers. It cannot be removed.
  await page.getByRole("button", { name: "Select Codex", exact: true }).click();
  const editor = page.getByRole("group", { name: "Codex account", exact: true });
  await expect.element(editor.getByText("CODEX_HOME path")).toBeVisible();
  expect(editor.getByText("Codex binary path", { exact: true }).elements()).toHaveLength(0);
  await expect.element(editor.getByText(/other CLI options are under Providers/u)).toBeVisible();
  expect(editor.getByRole("button", { name: "Remove" }).elements()).toHaveLength(0);
});

it("enables accounts from the list and edits one in its own view with one-click sign-in", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  const { props: panelProps, updateSettings } = accountProps();
  await render(<AccountsHarness {...panelProps} />);

  // Unsigned accounts offer sign-in right in the list.
  await expect
    .element(page.getByRole("button", { name: "Sign in to Work", exact: true }))
    .toBeVisible();
  await page.getByRole("switch", { name: "Enable Work", exact: true }).click();
  expect(updateSettings).toHaveBeenLastCalledWith({
    providerInstances: expect.objectContaining({
      codex_work: expect.objectContaining({ enabled: false, displayName: "Work" }),
    }),
  });

  await page.getByRole("button", { name: "Select Work", exact: true }).click();
  const editor = page.getByRole("group", { name: "Work account", exact: true });
  await expect.element(editor.getByText("Not authenticated", { exact: true })).toBeVisible();
  await expect.element(editor.getByText(/Use Sign in to authenticate/u)).toBeVisible();
  await expect
    .element(editor.getByRole("button", { name: "Sign in to Work", exact: true }))
    .toBeVisible();
  await expect.element(editor.getByText("Environment variables")).toBeVisible();

  await editor.getByRole("button", { name: "Remove" }).click();
  const removal = updateSettings.mock.lastCall?.[0] as typeof defaults;
  expect(Object.keys(removal.providerInstances)).toEqual(["codex_old"]);
  // Removing an account returns to the list.
  await expect
    .element(page.getByRole("list", { name: "Codex accounts", exact: true }))
    .toBeVisible();
});

it("leaves Artifacts to the default Claude account and keeps another account's binary path", async () => {
  harness.statuses = [
    ...harness.statuses,
    { ...WORK_STATUS, provider: "claudeAgent", instanceId: "claude_work", driver: "claudeAgent" },
  ];
  const { props: panelProps } = accountProps({
    claudeEnableArtifacts: true,
    providerInstances: {
      claude_work: {
        driver: "claudeAgent",
        displayName: "Work",
        enabled: true,
        config: { binaryPath: "/opt/claude-2.1/bin/claude" },
      },
    },
  });
  await render(<AccountsHarness {...panelProps} />);

  await page.getByRole("button", { name: "Select Work", exact: true }).click();
  const editor = page.getByRole("group", { name: "Work account", exact: true });
  await editor.getByRole("button", { name: "Advanced" }).click();
  await expect
    .element(editor.getByRole("textbox", { name: "Claude binary path" }))
    .toHaveValue("/opt/claude-2.1/bin/claude");
  // The server reads Artifacts from the Claude provider setting for every account.
  expect(editor.getByRole("switch", { name: /^Artifacts/u }).elements()).toHaveLength(0);
});

it("edits a Devin account's launch options and clears what cloud execution cannot use", async () => {
  const updateSettings = vi.fn();
  // The writer is a patch callback in production too; hold the settings in state so the
  // editor re-renders from what each write merged.
  function StatefulDevinAccount() {
    const [settings, setSettings] = useState<AppSettings>({
      ...defaults,
      providerInstances: {
        devin_work: {
          driver: "devin",
          displayName: "Work",
          enabled: true,
          config: { processModel: "daemon", sandbox: true },
        },
      },
    } as AppSettings);
    const [accountId, setAccountId] = useState<string | null>("devin_work");
    return (
      <AccountsSettingsPanel
        active
        settings={settings}
        defaults={defaults}
        updateSettings={(patch) => {
          updateSettings(patch);
          setSettings((current) => ({ ...current, ...patch }));
        }}
        updateSettingsAndWait={async () => {}}
        accountId={accountId}
        onOpenAccount={setAccountId}
      />
    );
  }
  await render(<StatefulDevinAccount />);
  const editor = page.getByRole("group", { name: "Work account", exact: true });
  const lastDevinWorkConfig = (): Record<string, unknown> => {
    const patch = updateSettings.mock.lastCall?.[0] as Partial<AppSettings> | undefined;
    const config = patch?.providerInstances?.devin_work?.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("expected a devin_work config write");
    }
    return config as Record<string, unknown>;
  };

  // The mainstream launch choices render in the Runtime band; the config drives them.
  const execution = editor.getByRole("combobox", { name: "Execution target for Work" });
  const processModel = editor.getByRole("combobox", { name: "Process model for Work" });
  const sandbox = editor.getByRole("switch", { name: "Sandbox for Work" });
  await expect.element(execution).toBeVisible();
  await expect.element(processModel).toHaveTextContent("Daemon");
  await expect.element(processModel).not.toBeDisabled();
  await expect.element(sandbox).toBeChecked();
  expect(editor.getByText(/Cloud execution does not use/u).elements()).toHaveLength(0);

  // Cloud cannot use a process model or the sandbox and disables both controls, so the
  // same write clears them; otherwise the account could never leave the combination.
  await execution.click();
  await page.getByRole("option", { name: "Cloud", exact: true }).click();
  const cloudConfig = lastDevinWorkConfig();
  expect(cloudConfig.execution).toBe("cloud");
  expect(Object.hasOwn(cloudConfig, "processModel")).toBe(true);
  expect(cloudConfig.processModel).toBeUndefined();
  expect(Object.hasOwn(cloudConfig, "sandbox")).toBe(true);
  expect(cloudConfig.sandbox).toBeUndefined();
  await expect.element(processModel).toBeDisabled();
  await expect.element(sandbox).not.toBeChecked();
  await expect.element(sandbox).toBeDisabled();
  await expect.element(editor.getByText(/Cloud execution does not use/u)).toBeVisible();

  // The agent type stays editable under cloud: picking Default is how a conflict clears.
  await editor.getByRole("combobox", { name: "Agent type for Work" }).click();
  await page.getByRole("option", { name: "Review", exact: true }).click();
  expect(lastDevinWorkConfig()).toMatchObject({ agentType: "review" });

  // Rarely changed details stay behind Advanced.
  expect(editor.getByRole("combobox", { name: "Verbosity for Work" }).elements()).toHaveLength(0);
  await editor.getByRole("button", { name: "Advanced" }).click();
  await editor.getByRole("combobox", { name: "Verbosity for Work" }).click();
  await page.getByRole("option", { name: "Verbose", exact: true }).click();
  expect(lastDevinWorkConfig()).toMatchObject({ verbosity: "verbose" });
  await editor.getByRole("textbox", { name: "Refusal fallback" }).fill("claude-sonnet, gpt-5.5");
  await userEvent.tab();
  expect(lastDevinWorkConfig()).toMatchObject({ refusalFallback: ["claude-sonnet", "gpt-5.5"] });
});

it("adds an account from a dialog that derives its id from the label", async () => {
  const { props: panelProps, updateSettings } = accountProps();
  await render(<AccountsHarness {...panelProps} />);

  await page.getByRole("button", { name: "Add account", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add account" });
  await expect.element(dialog).toBeVisible();

  // An id that is already taken is refused when submitting.
  await dialog.getByRole("textbox", { name: "Label" }).fill("Work");
  await expect
    .element(dialog.getByRole("textbox", { name: "Account ID" }))
    .toHaveValue("codex_work");
  await dialog.getByRole("button", { name: "Add account", exact: true }).click();
  await expect
    .element(dialog.getByText("An account with the ID 'codex_work' already exists."))
    .toBeVisible();
  expect(updateSettings).not.toHaveBeenCalled();

  await dialog.getByRole("textbox", { name: "Label" }).fill("Team EU");
  await expect
    .element(dialog.getByRole("textbox", { name: "Account ID" }))
    .toHaveValue("codex_team_eu");
  await dialog.getByRole("button", { name: /^Accent color #7c3aed/u }).click();
  await dialog.getByRole("textbox", { name: "CODEX_HOME path" }).fill("~/.codex-team");
  await dialog.getByRole("button", { name: "Add account", exact: true }).click();

  const added = updateSettings.mock.lastCall?.[0] as typeof defaults;
  expect(added.providerInstances.codex_team_eu).toEqual({
    driver: "codex",
    displayName: "Team EU",
    accentColor: "#7c3aed",
    enabled: true,
    config: { homePath: "~/.codex-team" },
  });
  // Existing accounts are left as they were.
  expect(added.providerInstances.codex_work).toEqual(
    panelProps.settings.providerInstances.codex_work,
  );
});

it("goes straight on to sign-in after adding an account without its own folder", async () => {
  const { props: panelProps, updateSettings } = accountProps();
  const save = vi.fn(async () => {});
  await render(<AccountsHarness {...panelProps} updateSettingsAndWait={save} />);

  await page.getByRole("button", { name: "Add account", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add account" });
  await dialog.getByRole("textbox", { name: "Label" }).fill("Team EU");
  await dialog.getByRole("button", { name: "Add account", exact: true }).click();

  const added = updateSettings.mock.lastCall?.[0] as typeof defaults;
  expect(added.providerInstances.codex_team_eu?.displayName).toBe("Team EU");
  // The new account's settings are saved before its sign-in starts.
  await expect.poll(() => save.mock.calls.length).toBeGreaterThan(0);
  await expect
    .element(page.getByRole("dialog", { name: "Finish signing in to Team EU in your browser" }))
    .toBeVisible();
});

it("routes a migrated Codex account's rename to its saved account entry", async () => {
  const { props: panelProps, updateSettings } = accountProps({
    providerInstances: {},
    codexAccounts: [{ id: "work", label: "Work", homePath: "", shadowHomePath: "" }],
  });
  await render(<AccountsHarness {...panelProps} />);

  await page.getByRole("button", { name: "Select Work", exact: true }).click();
  const editor = page.getByRole("group", { name: "Work account", exact: true });
  const name = editor.getByRole("textbox", { name: "Display name" });
  await name.fill("Office");
  await userEvent.tab();

  expect(updateSettings).toHaveBeenLastCalledWith({
    codexAccounts: [{ id: "work", label: "Office", homePath: "", shadowHomePath: "" }],
  });
  // Its route depends on that entry, so it gets no environment of its own.
  expect(editor.getByText("Environment variables").elements()).toHaveLength(0);
});

it("survives StrictMode, waits for account edits, and verifies selected-account auth rather than trusting CLI exit", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  let finishSave!: () => void;
  const save = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  await render(
    <StrictMode>
      <AccountsHarness {...accountProps().props} updateSettingsAndWait={save} />
    </StrictMode>,
  );
  await page.getByRole("button", { name: "Select Work", exact: true }).click();
  const signIn = page.getByRole("button", { name: "Sign in to Work", exact: true });
  await signIn.click();
  await expect.element(signIn).toBeDisabled();
  expect(harness.api.terminal.open).not.toHaveBeenCalled();
  finishSave();
  await expect
    .element(page.getByRole("dialog", { name: "Finish signing in to Work in your browser" }))
    .toBeVisible();
  // The window's title follows the sign-in's state, so the dialog is addressed by role.
  const dialog = page.getByRole("dialog");
  await expect.poll(() => harness.api.terminal.open.mock.calls.length).toBeGreaterThan(0);
  const input = harness.api.terminal.open.mock.calls[0]![0] as TerminalOpenInput;
  expect(input.providerAuthInstanceId).toBe("codex_work");
  expect(input.env).toBeUndefined();
  await expect.poll(() => dialog.element().querySelector(".xterm-screen")).not.toBeNull();
  expect(harness.api.terminal.close).not.toHaveBeenCalledWith(
    expect.objectContaining({ threadId: input.threadId }),
  );
  const emit = (threadId: string, event: { type: "output"; data: string } | { type: "exited" }) =>
    harness.terminalListener?.({
      threadId,
      terminalId: "sign-in",
      createdAt: "2026-10-02T12:00:00Z",
      ...(event.type === "exited" ? { ...event, exitCode: 0, exitSignal: null } : event),
    });

  // The window reads the login's own output: the link becomes an action, not a wall of text.
  const signInUrlPrefix = "https://auth.openai.com/oauth/authorize?state=abc";
  emit(input.threadId, {
    type: "output",
    data: `Starting local login server on http://localhost:1455.\r\nIf your browser did not open, navigate to this URL to authenticate:\r\n\r\n${signInUrlPrefix}`,
  });
  await expect.element(dialog.getByText("Browser tab opened")).toBeVisible();
  emit(input.threadId, { type: "output", data: "def\r\n" });
  await dialog.getByRole("button", { name: "Open again" }).click();
  expect(harness.api.shell.openExternal).toHaveBeenCalledWith(`${signInUrlPrefix}def`);

  // A login that closes without an account says so and offers another go.
  harness.refresh.mockResolvedValue([WORK_STATUS]);
  emit(input.threadId, { type: "exited" });
  await expect.element(dialog.getByText("The sign-in stopped early")).toBeVisible();
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => harness.api.terminal.open.mock.calls.length).toBeGreaterThan(1);
  const retry = harness.api.terminal.open.mock.calls.at(-1)![0] as TerminalOpenInput;
  expect(retry.threadId).not.toBe(input.threadId);
  expect(harness.api.terminal.close).toHaveBeenCalledWith({
    threadId: input.threadId,
    terminalId: input.terminalId,
    deleteHistory: true,
  });

  harness.refresh.mockResolvedValue([
    { ...WORK_STATUS, authStatus: "authenticated", accountEmail: "work@example.com" },
  ]);
  emit(retry.threadId, { type: "exited" });
  await expect.element(dialog.getByText("Work is connected")).toBeVisible();
  await expect.element(dialog.getByText(/Signed in as work@example\.com/u)).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(harness.api.terminal.close).toHaveBeenCalledWith({
    threadId: retry.threadId,
    terminalId: retry.terminalId,
    deleteHistory: true,
  });
});

it.each([
  [true, 1],
  [false, 0],
])(
  "opens a printed sign-in link itself only when the server asks (%s)",
  async (clientOpensSignInLink, opens) => {
    harness.statuses = [...harness.statuses, WORK_STATUS];
    await render(<AccountsHarness {...accountProps().props} />);
    await page.getByRole("button", { name: "Select Work", exact: true }).click();
    await page.getByRole("button", { name: "Sign in to Work", exact: true }).click();
    await expect.poll(() => harness.api.terminal.open.mock.calls.length).toBeGreaterThan(0);
    const input = harness.api.terminal.open.mock.calls[0]![0] as TerminalOpenInput;
    const base = {
      threadId: input.threadId,
      terminalId: "sign-in",
      createdAt: "2026-10-02T12:00:00Z",
    };
    harness.terminalListener?.({
      ...base,
      type: "started",
      snapshot: {
        threadId: input.threadId,
        terminalId: "sign-in",
        cwd: "/tmp",
        status: "running",
        pid: 1234,
        history: "",
        exitCode: null,
        exitSignal: null,
        updatedAt: "2026-10-02T12:00:00Z",
        ...(clientOpensSignInLink ? { clientOpensSignInLink } : {}),
      },
    });
    const link = "https://auth.openai.com/oauth/authorize?state=abc";
    // The link may still be streaming in: nothing opens before the code prompt follows it.
    harness.terminalListener?.({ ...base, type: "output", data: `Open this link:\r\n${link}` });
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Browser tab opened")).toBeVisible();
    expect(harness.api.shell.openExternal).not.toHaveBeenCalled();
    harness.terminalListener?.({
      ...base,
      type: "output",
      data: "def\r\n\r\nThen paste the authorization code here:\r\n",
    });
    harness.terminalListener?.({ ...base, type: "output", data: "\r\n" });

    await expect
      .poll(() => harness.api.shell.openExternal.mock.calls)
      .toEqual(Array.from({ length: opens }, () => [`${link}def`]));
  },
);

it("rechecks authentication after the CLI exits during an earlier status check", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  let finishFirstCheck!: (statuses: ServerProviderStatus[]) => void;
  harness.refresh
    .mockResolvedValue([{ ...WORK_STATUS, authStatus: "authenticated" }])
    .mockImplementationOnce(
      () =>
        new Promise<ServerProviderStatus[]>((resolve) => {
          finishFirstCheck = resolve;
        }),
    );
  await render(<AccountsHarness {...accountProps().props} initialAccountId="codex_work" />);
  const signIn = page.getByRole("button", { name: "Sign in to Work", exact: true });
  await signIn.click();
  const dialog = page.getByRole("dialog");
  await expect.poll(() => dialog.element().querySelector(".xterm-screen")).not.toBeNull();
  const { threadId, terminalId = "sign-in" } = harness.api.terminal.open.mock
    .calls[0]![0] as TerminalOpenInput;
  const terminal = { threadId, terminalId, createdAt: "2026-10-02T12:00:00Z" };
  harness.terminalListener?.({ ...terminal, type: "output", data: "Paste the code:\r\n" });
  await dialog.getByRole("textbox").fill("fixture-code");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect.poll(() => finishFirstCheck).toBeDefined();
  harness.terminalListener?.({ ...terminal, type: "exited", exitCode: 0, exitSignal: null });
  // TerminalViewport notifies its owner on the next task, after flushing output.
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  finishFirstCheck([WORK_STATUS]);
  await expect.element(dialog.getByText("Work is connected")).toBeVisible();
});

it("keeps the current attempt open when retry cannot close its terminal", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  harness.refresh.mockResolvedValue([WORK_STATUS]);
  await render(<AccountsHarness {...accountProps().props} initialAccountId="codex_work" />);
  await page.getByRole("button", { name: "Sign in to Work", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect.poll(() => dialog.element().querySelector(".xterm-screen")).not.toBeNull();
  const { threadId, terminalId = "sign-in" } = harness.api.terminal.open.mock
    .calls[0]![0] as TerminalOpenInput;
  harness.terminalListener?.({
    type: "error",
    threadId,
    terminalId,
    message: "Login terminal failed",
    createdAt: "2026-10-02T12:00:00Z",
  });
  harness.api.terminal.close.mockRejectedValueOnce(new Error("Server disconnected; retry closing"));
  const retry = dialog.getByRole("button", { name: "Try again", exact: true });
  await retry.click();
  await expect.element(dialog.getByText("Server disconnected; retry closing")).toBeVisible();
  expect(
    new Set(
      harness.api.terminal.open.mock.calls.map(([input]) => (input as TerminalOpenInput).threadId),
    ),
  ).toEqual(new Set([threadId]));

  await retry.click();
  await expect
    .poll(() =>
      harness.api.terminal.open.mock.calls.some(
        ([input]) => (input as TerminalOpenInput).threadId !== threadId,
      ),
    )
    .toBe(true);
});

it("keeps a signed-in but unavailable account out of the connected state", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  const message = "The agent reports no models available for this account.";
  harness.refresh.mockResolvedValue([
    { ...WORK_STATUS, available: false, authStatus: "authenticated", message },
  ]);
  await render(<AccountsHarness {...accountProps().props} initialAccountId="codex_work" />);
  await page.getByRole("button", { name: "Sign in to Work", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect.poll(() => dialog.element().querySelector(".xterm-screen")).not.toBeNull();
  const { threadId, terminalId = "sign-in" } = harness.api.terminal.open.mock
    .calls[0]![0] as TerminalOpenInput;
  harness.terminalListener?.({
    type: "exited",
    threadId,
    terminalId,
    exitCode: 0,
    exitSignal: null,
    createdAt: "2026-10-02T12:00:00Z",
  });
  await expect.element(dialog.getByRole("alert")).toHaveTextContent(message);
  await expect.element(dialog.getByText("Work is connected")).not.toBeInTheDocument();
});

it("sends Pi's login selector only after startup and keeps cancellation failures visible", async () => {
  const instanceId = "pi_work";
  const panelProps = {
    ...props,
    settings: {
      ...defaults,
      providerInstances: { [instanceId]: { driver: "pi", displayName: "Pi work", config: {} } },
    },
  };
  await render(<AccountsHarness {...panelProps} />);
  await page.getByRole("button", { name: "Select Pi work", exact: true }).click();
  await page.getByRole("button", { name: "Sign in to Pi work", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Sign in to Pi work" });
  const options = dialog.getByRole("button", { name: "Sign-in options" });
  await expect.element(options).toBeEnabled();
  expect(harness.api.terminal.write).not.toHaveBeenCalled();
  await options.click();
  expect(harness.api.terminal.write).toHaveBeenCalledWith(
    expect.objectContaining({ data: "/login\r" }),
  );
  await expect.element(options).toBeDisabled();
  harness.api.terminal.close.mockRejectedValueOnce(new Error("Server disconnected; retry closing"));
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(dialog.getByText("Server disconnected; retry closing")).toBeVisible();
  expect(harness.api.terminal.write).not.toHaveBeenCalledWith(
    expect.objectContaining({ data: "exit\n" }),
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("closes a late authentication open after the settings dialog is cancelled", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  let finishOpen!: (snapshot: unknown) => void;
  harness.api.terminal.open.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishOpen = resolve;
      }),
  );
  await render(<AccountsHarness {...accountProps().props} />);
  await page.getByRole("button", { name: "Select Work", exact: true }).click();
  await page.getByRole("button", { name: "Sign in to Work", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Finish signing in to Work in your browser" });
  await expect.poll(() => harness.api.terminal.open.mock.calls.length).toBeGreaterThan(0);
  const input = harness.api.terminal.open.mock.calls[0]![0] as TerminalOpenInput;
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  const beforeLate = harness.api.terminal.close.mock.calls.length;
  finishOpen({
    ...input,
    status: "running",
    history: "",
    pid: 1234,
    exitCode: null,
    exitSignal: null,
  });
  await expect.poll(() => harness.api.terminal.close.mock.calls.length).toBeGreaterThan(beforeLate);
});

it.each(["ready", "error", "exited"] as const)(
  "reports a retained %s authentication terminal when its viewport remounts",
  async (status) => {
    const threadId = ThreadId.makeUnsafe(`provider-auth-remount-${status}`);
    const terminalId = "sign-in";
    const onRuntimeStatusChange = vi.fn();
    const viewport = (
      <TerminalViewport
        threadId={threadId}
        terminalId={terminalId}
        terminalLabel="Sign in"
        cwd="/tmp"
        providerAuthInstanceId="pi_work"
        onRuntimeStatusChange={onRuntimeStatusChange}
        onSessionExited={() => {}}
        onTerminalMetadataChange={() => {}}
        onTerminalActivityChange={() => {}}
        focusRequestId={0}
        autoFocus={false}
        isVisible
      />
    );
    try {
      const mounted = await render(viewport);
      await expect.poll(() => onRuntimeStatusChange.mock.calls.at(-1)?.[0]).toBe("ready");
      await mounted.unmount();
      if (status === "error") {
        harness.terminalListener?.({
          type: "error",
          threadId,
          terminalId,
          message: "Authentication failed",
          createdAt: "2026-10-02T12:00:00Z",
        });
      } else if (status === "exited") {
        harness.terminalListener?.({
          type: "exited",
          threadId,
          terminalId,
          exitCode: 0,
          exitSignal: null,
          createdAt: "2026-10-02T12:00:00Z",
        });
      }
      onRuntimeStatusChange.mockClear();
      const reopened = await render(viewport);
      await expect.poll(() => onRuntimeStatusChange.mock.calls.at(-1)?.[0]).toBe(status);
      await reopened.unmount();
    } finally {
      terminalRuntimeRegistry.disposeTerminal(threadId, terminalId);
    }
  },
);

it("summarizes an account's limits in its row and names it on its usage card", async () => {
  harness.statuses = [...harness.statuses, WORK_STATUS];
  harness.usage = [
    {
      provider: "codex",
      instanceId: "codex_work",
      status: "ok",
      source: "test",
      updatedAt: new Date().toISOString(),
      limits: [
        { window: "5h", usedPercent: 42, windowDurationMins: 300 },
        { window: "Weekly", usedPercent: 61, windowDurationMins: 10080 },
      ],
      usageLines: [],
    },
  ];
  await render(<AccountsHarness {...accountProps().props} />);
  expect(codexAccountRow("Work").textContent).toMatch(/58% left · .*39% left/u);
  await page.getByRole("button", { name: "Select Work", exact: true }).click();
  await expect.element(page.getByTestId("account-usage-card")).toHaveTextContent("Work");
});
