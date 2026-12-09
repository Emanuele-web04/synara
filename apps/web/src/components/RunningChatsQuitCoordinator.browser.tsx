import "../index.css";

import {
  ORCHESTRATION_WS_METHODS,
  ThreadId,
  TurnId,
  type DesktopBridge,
  type DesktopQuitConfirmationReference,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { stopRunningChatsForQuit } from "~/lib/runningChatsQuitConfirmation";
import { getConnectionClients } from "~/lib/hosts/connectionClients";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { useStore } from "~/store";
import { makeReadModelThread } from "~/storeTestFixtures";
import { APP_SETTINGS_STORAGE_KEY } from "~/appSettingsStorage";

import { RunningChatsQuitCoordinator } from "./RunningChatsQuitCoordinator";

vi.mock("~/lib/wsHttpUrl", async (original) => ({
  ...(await original<typeof import("../lib/wsHttpUrl")>()),
  resolveWsHttpUrl: () => "",
}));

vi.mock("~/lib/runningChatsQuitConfirmation", async (original) => {
  const actual = await original<typeof import("../lib/runningChatsQuitConfirmation")>();
  return { ...actual, stopRunningChatsForQuit: vi.fn(actual.stopRunningChatsForQuit) };
});

vi.mock("~/lib/hosts/executionContext", async (original) => ({
  ...(await original<typeof import("~/lib/hosts/executionContext")>()),
  readExecutionContext: vi.fn(),
}));

vi.mock("~/lib/hosts/connectionClients", async (original) => {
  const actual = await original<typeof import("~/lib/hosts/connectionClients")>();
  return { ...actual, getConnectionClients: vi.fn(actual.getConnectionClients) };
});

const originalBridge = window.desktopBridge;
const originalState = useStore.getState();
const originalStoredSettings = window.localStorage.getItem(APP_SETTINGS_STORAGE_KEY);

beforeEach(() => {
  const request = vi.fn(async (method: string) => {
    if (method !== ORCHESTRATION_WS_METHODS.getShellSnapshot) return {};
    const state = useStore.getState();
    if (!state.threadsHydrated) throw new Error("controller not ready");
    return {
      threads: Object.values(state.sidebarThreadSummaryById).map((thread) => ({
        ...thread,
        pendingBackgroundTaskCount: thread.pendingBackgroundWorkCount,
        latestTurn: thread.hasLiveTailWork ? { state: "running" } : thread.latestTurn,
      })),
    };
  });
  vi.mocked(getConnectionClients).mockReturnValue({
    controller: { request },
    execution: { request: vi.fn() },
  } as unknown as ReturnType<typeof getConnectionClients>);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.mocked(readExecutionContext).mockReset();
  vi.mocked(getConnectionClients).mockReset();
  if (originalBridge) window.desktopBridge = originalBridge;
  else delete window.desktopBridge;
  if (originalNativeApi) window.nativeApi = originalNativeApi;
  else delete window.nativeApi;
  if (originalSettings === null) localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
  else localStorage.setItem(APP_SETTINGS_STORAGE_KEY, originalSettings);
  window.dispatchEvent(new StorageEvent("storage", { key: APP_SETTINGS_STORAGE_KEY }));
  useStore.setState(originalState, true);
  if (originalStoredSettings === null) window.localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
  else window.localStorage.setItem(APP_SETTINGS_STORAGE_KEY, originalStoredSettings);
});

function installBridge(options: { readonly beginQuit?: boolean | "reject" } = {}) {
  let request: ((payload: DesktopQuitConfirmationReference) => void) | undefined;
  let repeat: ((payload: DesktopQuitConfirmationReference) => void) | undefined;
  let withdrawn: ((payload: DesktopQuitConfirmationReference) => void) | undefined;
  const reply = vi.fn();
  const beginQuitConfirmation = vi.fn(async () => {
    if (options.beginQuit === "reject") throw new Error("IPC disconnected");
    return options.beginQuit !== false;
  });
  window.desktopBridge = {
    onQuitConfirmationRequest: (listener) => {
      request = listener;
      return () => {
        request = undefined;
      };
    },
    onQuitConfirmationRepeat: (listener) => {
      repeat = listener;
      return () => {
        repeat = undefined;
      };
    },
    onQuitConfirmationWithdrawn: (listener) => {
      withdrawn = listener;
      return () => {
        withdrawn = undefined;
      };
    },
    replyQuitConfirmation: reply,
    beginQuitConfirmation,
  } as Pick<
    DesktopBridge,
    | "onQuitConfirmationRequest"
    | "onQuitConfirmationRepeat"
    | "onQuitConfirmationWithdrawn"
    | "replyQuitConfirmation"
    | "beginQuitConfirmation"
  > as DesktopBridge;
  return {
    request: (requestId: string) => request?.({ requestId }),
    repeat: (requestId: string) => repeat?.({ requestId }),
    withdraw: (requestId: string) => withdrawn?.({ requestId }),
    reply,
    beginQuitConfirmation,
  };
}

async function renderCoordinator() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { enabled: false, retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RunningChatsQuitCoordinator />
    </QueryClientProvider>,
  );
}

function storeOneRunningChat(title: string) {
  const threadId = ThreadId.makeUnsafe("thread-running");
  useStore.setState({
    sidebarThreadSummaryById: {
      [threadId]: {
        id: threadId,
        projectId: "project-1" as never,
        title,
        modelSelection: { provider: "codex", model: "gpt-5.4" },
        interactionMode: "default",
        envMode: "local",
        branch: null,
        worktreePath: null,
        session: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
        latestTurn: null,
        latestUserMessageAt: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        hasLiveTailWork: true,
        pendingBackgroundWorkCount: 0,
      },
    },
    threadSessionById: {},
    threadShellById: {},
    threadsHydrated: true,
  });
}

function installRemoteQuitController(
  hasLocalWork: boolean,
  options: { readonly failSnapshotAttempts?: number } = {},
) {
  const localThreadId = ThreadId.makeUnsafe("local-quit-thread");
  const localThread = makeReadModelThread({
    id: localThreadId,
    title: "Local job still running",
    session: {
      threadId: localThreadId,
      providerName: "codex",
      runtimeMode: "auto",
      status: "starting",
      activeTurnId: null,
      lastError: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
  let snapshotAttempts = 0;
  const controllerRequest = vi.fn(async (method: string) => {
    if (method === ORCHESTRATION_WS_METHODS.getShellSnapshot) {
      snapshotAttempts += 1;
      if (snapshotAttempts <= (options.failSnapshotAttempts ?? 0)) {
        throw new Error("local controller snapshot unavailable");
      }
      return { threads: hasLocalWork ? [localThread] : [] };
    }
    return {};
  });
  const executionRequest = vi.fn();
  vi.mocked(readExecutionContext).mockReturnValue({ remote: {} } as NonNullable<
    ReturnType<typeof readExecutionContext>
  >);
  vi.mocked(getConnectionClients).mockReturnValue({
    controller: { request: controllerRequest },
    execution: { request: executionRequest },
  } as unknown as ReturnType<typeof getConnectionClients>);
  return { controllerRequest, executionRequest, localThreadId };
}

it("quits without prompting for jobs running only on the selected remote host", async () => {
  const bridge = installBridge();
  const { controllerRequest, executionRequest } = installRemoteQuitController(false);
  storeOneRunningChat("Remote job still running");

  const screen = await renderCoordinator();
  try {
    bridge.request("remote-only");
    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({
        requestId: "remote-only",
        phase: "decision",
        allow: true,
      });
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(controllerRequest).toHaveBeenCalledTimes(1);
    expect(executionRequest).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it.each([false, true])("quits only local work from a remote view (resume: %s)", async (resume) => {
  const bridge = installBridge();
  const { controllerRequest, executionRequest, localThreadId } = installRemoteQuitController(true);
  storeOneRunningChat("Remote job still running");
  window.localStorage.setItem(
    APP_SETTINGS_STORAGE_KEY,
    JSON.stringify({ resumeChatsAfterQuit: resume }),
  );

  const screen = await renderCoordinator();
  try {
    bridge.request("local-work");
    await expect.element(page.getByText("Local job still running")).toBeVisible();
    await expect.element(page.getByText("Remote job still running")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Quit", exact: true }).click();
    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({
        requestId: "local-work",
        phase: "decision",
        allow: true,
      });
    expect(controllerRequest).toHaveBeenCalledTimes(3);
    expect(controllerRequest).toHaveBeenNthCalledWith(
      2,
      ORCHESTRATION_WS_METHODS.getShellSnapshot,
      undefined,
      { timeoutMs: 750 },
    );
    expect(controllerRequest).toHaveBeenNthCalledWith(
      3,
      ORCHESTRATION_WS_METHODS.prepareQuitResume,
      expect.objectContaining({ threadIds: [localThreadId], resume }),
    );
    expect(executionRequest).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it("rechecks an initially unavailable local controller before allowing a remote-view quit", async () => {
  const bridge = installBridge();
  const { controllerRequest, localThreadId } = installRemoteQuitController(true, {
    failSnapshotAttempts: 1,
  });

  const screen = await renderCoordinator();
  try {
    bridge.request("remote-retry");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "Quit", exact: true }).click();
    await expect.element(page.getByText("Local job still running")).toBeVisible();
    expect(bridge.beginQuitConfirmation).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Quit", exact: true }).click();

    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "remote-retry", phase: "decision", allow: true });
    expect(controllerRequest).toHaveBeenCalledTimes(4);
    expect(controllerRequest).toHaveBeenNthCalledWith(
      4,
      ORCHESTRATION_WS_METHODS.prepareQuitResume,
      expect.objectContaining({ threadIds: [localThreadId] }),
    );
  } finally {
    await screen.unmount();
  }
});

it("ignores a stale snapshot, repeat, and withdrawal after a newer request replaces it", async () => {
  const bridge = installBridge();
  const { controllerRequest } = installRemoteQuitController(true);
  let resolveFirstSnapshot!: (snapshot: Awaited<ReturnType<typeof controllerRequest>>) => void;
  controllerRequest.mockImplementationOnce(
    () =>
      new Promise<Awaited<ReturnType<typeof controllerRequest>>>((resolve) => {
        resolveFirstSnapshot = resolve;
      }),
  );

  const screen = await renderCoordinator();
  try {
    bridge.request("request-a");
    await expect.poll(() => controllerRequest.mock.calls.length).toBe(1);

    bridge.request("request-b");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    bridge.withdraw("request-a");
    bridge.repeat("request-a");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();

    resolveFirstSnapshot({ threads: [] });
    await page.getByRole("button", { name: "Quit", exact: true }).click();

    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "request-b", phase: "decision", allow: true });
    expect(
      bridge.reply.mock.calls.some(
        ([message]) => message.requestId === "request-a" && message.phase === "decision",
      ),
    ).toBe(false);
  } finally {
    await screen.unmount();
  }
});

it("quits on an explicit confirmation when the desktop-owned local state stays unavailable", async () => {
  const bridge = installBridge();
  const { controllerRequest } = installRemoteQuitController(true, { failSnapshotAttempts: 2 });

  const screen = await renderCoordinator();
  try {
    bridge.request("remote-unavailable");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "Quit", exact: true }).click();

    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "remote-unavailable", phase: "decision", allow: true });
    expect(controllerRequest).toHaveBeenCalledTimes(2);
    expect(bridge.beginQuitConfirmation).not.toHaveBeenCalled();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});

it("shows newly discovered local work before letting the user stop it", async () => {
  const bridge = installBridge();
  useStore.setState({
    sidebarThreadSummaryById: {},
    threadSessionById: {},
    threadShellById: {},
    threadsHydrated: false,
  });

  const screen = await renderCoordinator();
  try {
    bridge.request("local-hydrating");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();

    storeOneRunningChat("Appeared during hydration");
    bridge.repeat("local-hydrating");
    await expect.element(page.getByText("Appeared during hydration")).toBeVisible();
    expect(bridge.beginQuitConfirmation).not.toHaveBeenCalled();
    expect(bridge.reply.mock.calls.map(([reply]) => reply.phase)).toEqual(["ready", "ready"]);
    await page.getByRole("button", { name: "Quit", exact: true }).click();

    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "local-hydrating", phase: "decision", allow: true });
    expect(stopRunningChatsForQuit).toHaveBeenCalledWith(
      expect.objectContaining({
        chats: [{ id: "thread-running", title: "Appeared during hydration" }],
        record: expect.any(Object),
      }),
    );
  } finally {
    await screen.unmount();
  }
});

it("asks before quitting while the local state is unknown, and stops nothing on confirmation", async () => {
  const bridge = installBridge();
  useStore.setState({
    sidebarThreadSummaryById: {},
    threadSessionById: {},
    threadShellById: {},
    threadsHydrated: false,
  });

  const screen = await renderCoordinator();
  try {
    bridge.request("local-unknown");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "Quit", exact: true }).click();

    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "local-unknown", phase: "decision", allow: true });
    expect(bridge.beginQuitConfirmation).not.toHaveBeenCalled();
    expect(stopRunningChatsForQuit).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it("asks even with questions disabled when local state is unknown", async () => {
  const bridge = installBridge();
  window.localStorage.setItem(
    APP_SETTINGS_STORAGE_KEY,
    JSON.stringify({ askBeforeQuitting: false }),
  );
  useStore.setState({
    sidebarThreadSummaryById: {},
    threadSessionById: {},
    threadShellById: {},
    threadsHydrated: false,
  });

  const screen = await renderCoordinator();
  try {
    bridge.request("quiet-unknown");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    expect(bridge.reply.mock.lastCall?.[0]).toEqual({
      requestId: "quiet-unknown",
      phase: "ready",
    });
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "quiet-unknown", phase: "decision", allow: false });
  } finally {
    await screen.unmount();
  }
});

it("uses the backend even when a hydrated renderer shows no local work", async () => {
  const bridge = installBridge();
  const { controllerRequest, executionRequest } = installRemoteQuitController(true);
  vi.mocked(readExecutionContext).mockReturnValue(undefined);
  useStore.setState({ sidebarThreadSummaryById: {}, threadsHydrated: true });
  const screen = await renderCoordinator();
  try {
    bridge.request("stale-local");
    await expect.element(page.getByText("Local job still running")).toBeVisible();
    expect(controllerRequest).toHaveBeenCalledTimes(1);
    expect(executionRequest).not.toHaveBeenCalled();
    expect(bridge.reply.mock.lastCall?.[0]).toEqual({
      requestId: "stale-local",
      phase: "ready",
    });
  } finally {
    await screen.unmount();
  }
});

it("does not offer to resume background-only work", async () => {
  const bridge = installBridge();
  const thread = makeReadModelThread({
    id: ThreadId.makeUnsafe("background-only"),
    title: "Background task",
    session: null,
  });
  vi.mocked(getConnectionClients).mockReturnValue({
    controller: {
      request: vi.fn(async () => ({
        threads: [{ ...thread, pendingBackgroundTaskCount: 1 }],
      })),
    },
    execution: { request: vi.fn() },
  } as unknown as ReturnType<typeof getConnectionClients>);
  const screen = await renderCoordinator();
  try {
    bridge.request("background-quit");
    await expect.element(page.getByText("Background task")).toBeVisible();
    await expect.element(page.getByText(/will not resume automatically/)).toBeVisible();
    await expect
      .element(page.getByRole("checkbox", { name: /resume chat/i }))
      .not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});

it("quits a desktop with nothing running without showing a question", async () => {
  const bridge = installBridge();
  useStore.setState({
    sidebarThreadSummaryById: {},
    threadSessionById: {},
    threadShellById: {},
    threadsHydrated: true,
  });

  const screen = await renderCoordinator();
  try {
    bridge.request("q1");
    await expect.poll(() => bridge.reply.mock.calls.length).toBeGreaterThan(0);
    expect(bridge.reply).toHaveBeenCalledWith({
      requestId: "q1",
      phase: "decision",
      allow: true,
    });
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});

it("asks while a chat is running, and remembers turning the question off only once the quit is taken", async () => {
  const title = "A chat is still running";
  const bridge = installBridge();
  storeOneRunningChat("Fix the tray");

  const screen = await renderCoordinator();
  try {
    bridge.request("q1");
    await expect
      .element(page.getByRole("alertdialog", { name: title }), { timeout: 5000 })
      .toBeVisible();
    expect(bridge.reply).toHaveBeenCalledWith({ requestId: "q1", phase: "ready" });
    await expect.element(page.getByText("Fix the tray")).toBeVisible();

    await page.getByRole("checkbox", { name: "Quit without asking" }).click();
    await userEvent.keyboard("{Escape}");
    expect(bridge.reply).toHaveBeenCalledWith({ requestId: "q1", phase: "decision", allow: false });
    expect(window.localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? "").not.toContain(
      '"askBeforeQuitting":false',
    );

    bridge.request("q2");
    await expect
      .element(page.getByRole("alertdialog", { name: title }), { timeout: 5000 })
      .toBeVisible();
    await page.getByRole("checkbox", { name: "Quit without asking" }).click();
    await page.getByRole("button", { name: "Quit", exact: true }).click();
    await expect
      .poll(() => window.localStorage.getItem(APP_SETTINGS_STORAGE_KEY))
      .toContain('"askBeforeQuitting":false');
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

    bridge.request("q3");
    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "q3", phase: "decision", allow: true });
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});

it.each(["{Enter}", "{Meta>}{Enter}{/Meta}"])(
  "confirms the running-chat quit request with %s immediately after opening",
  async (keys) => {
    const bridge = installBridge();
    storeOneRunningChat("Fix the tray");
    const screen = await renderCoordinator();
    try {
      bridge.request("keyboard-quit");
      const quit = page.getByRole("button", { name: "Quit", exact: true });
      await expect.element(quit).toHaveFocus();
      await userEvent.keyboard(keys);
      await expect
        .poll(() => bridge.reply.mock.lastCall?.[0])
        .toEqual({ requestId: "keyboard-quit", phase: "decision", allow: true });
      expect(bridge.beginQuitConfirmation).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
  },
);

it("confirms with plain Return after a checkbox takes focus", async () => {
  const bridge = installBridge();
  storeOneRunningChat("Fix the tray");
  const screen = await renderCoordinator();
  try {
    bridge.request("checkbox-return");
    const quiet = page.getByRole("checkbox", { name: "Quit without asking" });
    await quiet.click();
    await expect.element(quiet).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "checkbox-return", phase: "decision", allow: true });
    await expect.element(quiet).not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});

it("quits through the interrupt path whether the question is clicked or answered by a repeat", async () => {
  for (const answer of ["click", "repeat"] as const) {
    const bridge = installBridge();
    storeOneRunningChat("Fix the tray");
    window.localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ resumeChatsAfterQuit: false }),
    );

    const screen = await renderCoordinator();
    try {
      bridge.request("q1");
      await expect.element(page.getByRole("alertdialog"), { timeout: 5000 }).toBeVisible();

      await page.getByRole("checkbox", { name: "Quit without asking" }).click();
      if (answer === "click") {
        await page.getByRole("button", { name: "Quit", exact: true }).click();
      } else {
        bridge.repeat("q1");
      }
      await expect
        .poll(() => bridge.reply.mock.calls.filter(([reply]) => reply.phase === "decision").length)
        .toBe(1);
      expect(bridge.reply).toHaveBeenCalledWith({
        requestId: "q1",
        phase: "decision",
        allow: true,
      });
      expect(window.localStorage.getItem(APP_SETTINGS_STORAGE_KEY)).toContain(
        '"askBeforeQuitting":false',
      );
      await expect
        .element(page.getByRole("alertdialog"), { timeout: 5000 })
        .not.toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  }
});

it("takes a withdrawn question down without quitting, and asks again on the next request", async () => {
  const bridge = installBridge();
  storeOneRunningChat("Fix the tray");

  const screen = await renderCoordinator();
  try {
    bridge.request("q1");
    await expect.element(page.getByRole("alertdialog"), { timeout: 5000 }).toBeVisible();
    expect(bridge.reply).toHaveBeenCalledWith({ requestId: "q1", phase: "ready" });

    bridge.withdraw("q1");
    await expect.element(page.getByRole("alertdialog"), { timeout: 5000 }).not.toBeInTheDocument();
    expect(bridge.reply).toHaveBeenCalledTimes(1);

    bridge.request("q2");
    await expect.element(page.getByRole("alertdialog"), { timeout: 5000 }).toBeVisible();
    expect(bridge.reply).toHaveBeenCalledWith({ requestId: "q2", phase: "ready" });
  } finally {
    await screen.unmount();
  }
});

it("stops nothing when the desktop has already closed the question", async () => {
  const bridge = installBridge({ beginQuit: false });
  storeOneRunningChat("Fix the tray");

  const screen = await renderCoordinator();
  try {
    bridge.request("q1");
    await expect.element(page.getByRole("alertdialog"), { timeout: 5000 }).toBeVisible();

    await page.getByRole("checkbox", { name: "Quit without asking" }).click();
    await page.getByRole("button", { name: "Quit", exact: true }).click();

    await expect
      .poll(() => bridge.beginQuitConfirmation.mock.calls.length, { timeout: 5000 })
      .toBe(1);
    expect(bridge.beginQuitConfirmation).toHaveBeenCalledWith({ requestId: "q1" });
    expect(stopRunningChatsForQuit).not.toHaveBeenCalled();
    expect(bridge.reply).not.toHaveBeenCalledWith({
      requestId: "q1",
      phase: "decision",
      allow: true,
    });
    await expect.element(page.getByRole("alertdialog"), { timeout: 5000 }).not.toBeInTheDocument();

    expect(window.localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? "").not.toContain(
      '"askBeforeQuitting":false',
    );

    bridge.request("q2");
    await expect.element(page.getByRole("alertdialog"), { timeout: 5000 }).toBeVisible();
    expect(bridge.reply).toHaveBeenCalledWith({ requestId: "q2", phase: "ready" });
  } finally {
    await screen.unmount();
  }
});

it("leaves the chats running and clears the question if the commit request rejects", async () => {
  const bridge = installBridge({ beginQuit: "reject" });
  storeOneRunningChat("Fix the tray");
  const screen = await renderCoordinator();
  try {
    bridge.request("q1");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "Quit", exact: true }).click();
    await expect
      .poll(() => bridge.reply.mock.lastCall?.[0])
      .toEqual({ requestId: "q1", phase: "decision", allow: false });
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(stopRunningChatsForQuit).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it.each([
  { remote: false, mode: "plain retry" },
  { remote: true, mode: "plain retry" },
  { remote: false, mode: "resume retry" },
  { remote: true, mode: "resume retry" },
  { remote: false, mode: "switch to plain" },
  { remote: true, mode: "switch to plain" },
  { remote: false, mode: "switch to plain, then back to resume" },
  { remote: false, mode: "stay and quit with no chats" },
  { remote: false, mode: "stay and prepare a new resume" },
])(
  "handles a missing stop acknowledgment (remote view: $remote, $mode)",
  async ({ remote, mode }) => {
    const resume = mode !== "plain retry";
    const reopenWithNoChats = mode === "stay and quit with no chats";
    const reopenWithResume = mode === "stay and prepare a new resume";
    const reopen = reopenWithNoChats || reopenWithResume;
    const reselectResume = mode === "switch to plain, then back to resume";
    const cancelPrevious = mode === "switch to plain" || reopen || reselectResume;
    let request: ((payload: DesktopQuitConfirmationRequest) => void) | undefined;
    const reply = vi.fn();
    window.desktopBridge = {
      onQuitConfirmationRequest: (listener) => {
        request = listener;
        return () => {
          request = undefined;
        };
      },
      replyQuitConfirmation: reply,
    } as Pick<
      DesktopBridge,
      "onQuitConfirmationRequest" | "replyQuitConfirmation"
    > as DesktopBridge;
    let acknowledge!: (result: { sequence: number }) => void;
    const pendingStop = new Promise<{ sequence: number }>((resolve) => {
      acknowledge = resolve;
    });
    const dispatchCommand = vi
      .fn<NativeApi["orchestration"]["dispatchCommand"]>()
      .mockRejectedValueOnce(new Error("The acknowledgment was lost"));
    if (reselectResume) {
      dispatchCommand.mockRejectedValueOnce(new Error("The plain stop acknowledgment was lost"));
    } else {
      dispatchCommand.mockReturnValueOnce(pendingStop);
    }
    const prepareQuitResume = vi
      .fn<NativeApi["orchestration"]["prepareQuitResume"]>()
      .mockRejectedValue(new Error("Could not confirm the resume record"));
    if (cancelPrevious) {
      prepareQuitResume.mockReturnValueOnce(new Promise(() => {}));
    }
    let confirmCancellation!: (result: { canceled: true }) => void;
    const cancellation = new Promise<{ canceled: true }>((resolve) => {
      confirmCancellation = resolve;
    });
    const cancelQuitResume = vi
      .fn<NativeApi["orchestration"]["cancelQuitResume"]>()
      .mockRejectedValueOnce(new Error("Could not confirm resume cancellation"))
      .mockReturnValueOnce(cancellation);
    const remoteRequest = vi.fn();
    window.nativeApi = {
      orchestration: { dispatchCommand, prepareQuitResume, cancelQuitResume },
    } as unknown as NativeApi;
    const threadId = ThreadId.makeUnsafe("thread-running");
    const turnId = TurnId.makeUnsafe("turn-running");
    const renderedThreadId = remote ? ThreadId.makeUnsafe("remote-thread") : threadId;
    if (remote) {
      vi.mocked(readExecutionContext).mockReturnValue({ remote: {} } as NonNullable<
        ReturnType<typeof readExecutionContext>
      >);
      const controllerRequest = vi.fn((method: string, input?: unknown) => {
        if (method === ORCHESTRATION_WS_METHODS.getShellSnapshot) {
          return Promise.resolve({
            threads: [
              {
                id: threadId,
                title: "Local chat still running",
                latestTurn: { state: "running", turnId },
                session: { status: "running" },
              },
            ],
          });
        }
        if (method === ORCHESTRATION_WS_METHODS.dispatchCommand) {
          return dispatchCommand(
            (input as { command: Parameters<typeof dispatchCommand>[0] }).command,
          );
        }
        if (method === ORCHESTRATION_WS_METHODS.prepareQuitResume) {
          return prepareQuitResume(input as Parameters<typeof prepareQuitResume>[0]);
        }
        if (method === ORCHESTRATION_WS_METHODS.cancelQuitResume) {
          return cancelQuitResume(input as Parameters<typeof cancelQuitResume>[0]);
        }
        throw new Error("Unexpected controller request");
      });
      vi.mocked(getConnectionClients).mockReturnValue({
        controller: { request: controllerRequest },
        execution: { request: remoteRequest },
      } as unknown as ReturnType<typeof getConnectionClients>);
    }
    useStore.setState({
      sidebarThreadSummaryById: {
        [renderedThreadId]: {
          id: renderedThreadId,
          title: remote ? "Remote chat still running" : "Local chat still running",
          hasLiveTailWork: true,
          latestTurn: { state: "running", turnId },
          session: null,
        } as (typeof originalState.sidebarThreadSummaryById)[string],
      },
      threadSessionById: {},
      threadShellById: {},
    });
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ resumeChatsAfterQuit: resume }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: APP_SETTINGS_STORAGE_KEY }));

    const queryClient = new QueryClient({
      defaultOptions: { queries: { enabled: false, retry: false } },
    });
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <RunningChatsQuitCoordinator />
      </QueryClientProvider>,
    );
    try {
      const firstRequestId = "quit-with-running-chat";
      const nextRequestId = reopen ? "quit-after-stay" : firstRequestId;
      request?.({ requestId: firstRequestId, presentation: "in-app" });
      const dialog = page.getByRole("alertdialog");
      const quit = page.getByRole("button", { name: "Quit", exact: true });
      await expect.element(dialog).toBeVisible();
      await expect.element(page.getByText("Local chat still running")).toBeVisible();
      await expect.element(page.getByText("Remote chat still running")).not.toBeInTheDocument();
      await quit.click();
      await expect.poll(() => dispatchCommand.mock.calls.length, { timeout: 5_000 }).toBe(1);
      await expect.element(quit).toBeEnabled();
      expect(reply).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "decision" }));
      const firstConfirmationId = prepareQuitResume.mock.calls[0]?.[0].confirmationId;
      if (resume) {
        expect(firstConfirmationId).toEqual(expect.any(String));
        expect(firstConfirmationId).not.toBe(firstRequestId);
      }

      if (cancelPrevious) {
        if (reopen) {
          await userEvent.keyboard("{Escape}");
          expect(reply).toHaveBeenCalledWith({
            requestId: firstRequestId,
            phase: "decision",
            allow: false,
          });
          reply.mockClear();
          if (reopenWithNoChats) {
            useStore.setState({
              sidebarThreadSummaryById: {},
              threadSessionById: {},
              threadShellById: {},
            });
          } else {
            prepareQuitResume.mockResolvedValue({
              recordedThreadIds: [threadId],
              recordedAt: new Date().toISOString(),
            });
          }
          request?.({ requestId: nextRequestId, presentation: "in-app" });
          await expect.element(dialog).toBeVisible();
        } else {
          await page.getByRole("checkbox").click();
        }
        await quit.click();
        await expect.poll(() => cancelQuitResume.mock.calls.length).toBe(1);
        await expect.element(quit).toBeEnabled();
        expect(dispatchCommand).toHaveBeenCalledTimes(1);
        expect(reply).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "decision" }));
      }

      await quit.click();
      if (cancelPrevious) {
        await expect.poll(() => cancelQuitResume.mock.calls.length).toBe(2);
        expect(cancelQuitResume.mock.calls).toEqual([
          [{ confirmationId: firstConfirmationId }],
          [{ confirmationId: firstConfirmationId }],
        ]);
        expect(prepareQuitResume).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ confirmationId: firstConfirmationId, threadIds: [threadId] }),
        );
        expect(dispatchCommand).toHaveBeenCalledTimes(1);
        expect(reply).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "decision" }));
        await expect.element(dialog).toBeVisible();
        confirmCancellation({ canceled: true });
        if (reopen) {
          await expect
            .poll(() => reply.mock.lastCall?.[0])
            .toEqual({ requestId: nextRequestId, phase: "decision", allow: true });
          expect(dispatchCommand).toHaveBeenCalledTimes(1);
          if (reopenWithResume) {
            expect(prepareQuitResume).toHaveBeenCalledTimes(2);
            expect(prepareQuitResume).toHaveBeenLastCalledWith(
              expect.objectContaining({
                confirmationId: expect.any(String),
                threadIds: [threadId],
              }),
            );
            expect(prepareQuitResume.mock.lastCall?.[0].confirmationId).not.toBe(
              firstConfirmationId,
            );
          } else {
            expect(prepareQuitResume).toHaveBeenCalledTimes(1);
          }
          return;
        }
      } else {
        expect(cancelQuitResume).not.toHaveBeenCalled();
      }
      await expect.poll(() => dispatchCommand.mock.calls.length).toBe(2);
      expect(dispatchCommand.mock.calls[0]).toEqual(dispatchCommand.mock.calls[1]);
      expect(dispatchCommand.mock.calls[0]?.[0].commandId).not.toMatch(/^quit-resume-interrupt:/);
      expect(dispatchCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "thread.turn.interrupt",
          threadId,
          turnId,
        }),
      );
      await expect.element(dialog).toBeVisible();
      expect(reply).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "decision" }));
      if (resume) {
        expect(prepareQuitResume).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ confirmationId: firstConfirmationId, threadIds: [threadId] }),
        );
      } else {
        expect(prepareQuitResume).not.toHaveBeenCalled();
      }
      expect(remoteRequest).not.toHaveBeenCalled();

      if (reselectResume) {
        await expect.element(quit).toBeEnabled();
        prepareQuitResume.mockResolvedValue({
          recordedThreadIds: [threadId],
          recordedAt: new Date().toISOString(),
        });
        await page.getByRole("checkbox").click();
        await quit.click();
        await expect.poll(() => prepareQuitResume.mock.calls.length).toBe(2);
        expect(prepareQuitResume).toHaveBeenLastCalledWith(
          expect.objectContaining({ confirmationId: expect.any(String), threadIds: [threadId] }),
        );
        expect(prepareQuitResume.mock.lastCall?.[0].confirmationId).not.toBe(firstConfirmationId);
        expect(cancelQuitResume).toHaveBeenCalledTimes(2);
        expect(dispatchCommand).toHaveBeenCalledTimes(2);
      } else {
        acknowledge({ sequence: 7 });
      }
      await expect
        .poll(() => reply.mock.lastCall?.[0])
        .toEqual({
          requestId: nextRequestId,
          phase: "decision",
          allow: true,
        });
    } finally {
      await screen.unmount();
    }
  },
);
