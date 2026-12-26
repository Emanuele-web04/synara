import "../../index.css";

import type { ServerProviderStatus, TerminalEvent, TerminalOpenInput } from "@synara/contracts";
import { page } from "vitest/browser";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const harness = vi.hoisted(() => ({
  refresh: vi.fn(),
  listeners: new Set<(event: TerminalEvent) => void>(),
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
  const queryClient = { invalidateQueries: vi.fn(async () => {}) };
  return {
    ...(await importOriginal<typeof import("@tanstack/react-query")>()),
    useQueryClient: () => queryClient,
    useQuery: () => ({ data: { providers: [], cwd: "/tmp" }, isPending: false }),
  };
});
vi.mock("~/appSettings", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/appSettings")>();
  const settings = original.AppSettingsSchema.makeUnsafe({});
  return {
    ...original,
    useAppSettings: () => ({ settings, updateSettingsAndWait: async () => {} }),
  };
});
vi.mock("~/hooks/useProviderStatusRefresh", () => ({
  useRefreshProviderStatusesNow: () => harness.refresh,
}));
vi.mock("~/nativeApi", () => ({
  readNativeApi: () => harness.api,
  ensureNativeApi: () => harness.api,
  readNativeApiServerCapability: () => false,
  onNativeApiServerCapabilitiesChange: () => () => undefined,
}));

import { ClaudeLoginExpiredDivider } from "./ClaudeLoginExpiredDivider";

// The stored token is dead, yet the account still reads as signed in.
const claudeStatus: ServerProviderStatus = {
  provider: "claudeAgent",
  instanceId: "claudeAgent",
  driver: "claudeAgent",
  status: "ready",
  available: true,
  authStatus: "authenticated",
  checkedAt: "2026-12-22T12:00:00.000Z",
};

beforeAll(async () => {
  // Load the terminal chunk before starting the login clock on a cold browser.
  await import("../settings/accounts/ProviderSignInDialog");
});

beforeEach(() => {
  // A previous dialog can still refresh after its asynchronous terminal cleanup.
  // Give each test its own callback so that call stays with the previous test.
  harness.refresh = vi.fn().mockResolvedValue([claudeStatus]);
  harness.api.terminal.open.mockReset().mockImplementation(async (input: TerminalOpenInput) => ({
    ...input,
    status: "running",
    history: "",
    pid: 1234,
    exitCode: null,
    exitSignal: null,
    updatedAt: "2026-12-22T12:00:00Z",
  }));
  harness.api.terminal.onEvent
    .mockReset()
    .mockImplementation((listener: (event: TerminalEvent) => void) => {
      harness.listeners.add(listener);
      return () => {
        harness.listeners.delete(listener);
      };
    });
});

afterEach(async () => {
  vi.useRealTimers();
  await cleanup();
  // The shared dispatcher unsubscribes only after the asynchronous terminal close.
  // Clearing its listener early leaves the next dialog subscribed to a dead callback.
  await expect.poll(() => harness.listeners.size).toBe(0);
});

async function runLogin() {
  await page.getByRole("button", { name: "Run claude auth login", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect.poll(() => harness.api.terminal.open.mock.calls.length).toBeGreaterThan(0);
  await expect.poll(() => dialog.element().querySelector(".xterm-screen")).not.toBeNull();
  const input = harness.api.terminal.open.mock.calls[0]![0] as TerminalOpenInput;
  const exit = (exitCode: number) => {
    for (const listener of harness.listeners) {
      listener({
        type: "exited",
        threadId: input.threadId,
        terminalId: "sign-in",
        exitCode,
        exitSignal: null,
        createdAt: "2026-12-22T12:00:10Z",
      });
    }
  };
  return { dialog, input, exit };
}

it("continues the task once the login command succeeds", async () => {
  const onContinue = vi.fn();
  await render(<ClaudeLoginExpiredDivider threadId={null} onContinue={onContinue} />);
  const { dialog, input, exit } = await runLogin();
  expect(input).toMatchObject({ providerAuthInstanceId: "claudeAgent" });

  exit(0);
  await expect.element(dialog.getByText("Claude is connected")).toBeVisible();
  expect(onContinue).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(() => onContinue.mock.calls.length).toBe(1);
});

it("does not take the expired login for a new one while the command runs", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await render(<ClaudeLoginExpiredDivider threadId={null} onContinue={vi.fn()} />);
  const { dialog } = await runLogin();
  await expect.element(dialog.getByText("0:00")).toBeVisible();

  await vi.advanceTimersByTimeAsync(20_000);
  await expect.element(dialog.getByText("0:20")).toBeVisible();
  expect(harness.refresh).not.toHaveBeenCalled();
});

it("leaves the task stopped when the login command fails", async () => {
  const onContinue = vi.fn();
  await render(<ClaudeLoginExpiredDivider threadId={null} onContinue={onContinue} />);
  const { dialog, exit } = await runLogin();

  exit(1);
  await expect.element(dialog.getByText("The sign-in stopped early")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.poll(() => page.getByRole("dialog").elements().length).toBe(0);
  expect(onContinue).not.toHaveBeenCalled();
  await expect
    .element(page.getByRole("button", { name: "Run claude auth login", exact: true }))
    .toBeEnabled();
});

it("offers no command on an older failure the task already moved past", async () => {
  await render(<ClaudeLoginExpiredDivider threadId={null} />);
  await expect.element(page.getByText("Claude login expired")).toBeVisible();
  expect(page.getByRole("button").elements()).toHaveLength(0);
});
