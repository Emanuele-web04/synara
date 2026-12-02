import "../../index.css";

import { ThreadId, TurnId } from "@synara/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { appHistory } from "../../appNavigation";
import {
  addWorkspaceSession,
  readWorkspaceSessions,
  removeWorkspaceSession,
  updateWorkspaceSession,
} from "../../lib/hosts/workspaceSessions";
import { useStore } from "../../store";
import type { SidebarThreadSummary } from "../../types";
import type { WorkLogSynaraThreadCreation } from "../../workLog";
import { SynaraThreadCreationCard } from "./SynaraThreadCreationCard";

vi.mock("~/lib/hosts/executionContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/hosts/executionContext")>()),
  readExecutionContext: () => ({
    controller: { environmentId: "book", capabilities: { remoteConnections: true } },
    execution: { environmentId: "book" },
    remote: null,
  }),
}));

const creation: WorkLogSynaraThreadCreation = {
  operationId: "gateway:create:remote",
  requestedCount: 1,
  createdCount: 1,
  threads: [
    {
      threadId: "remote-thread",
      title: "Say hi",
      provider: "codex",
      model: "gpt-5.6-terra",
      environment: "local",
      status: "task_dispatched",
    },
  ],
};
const remoteCreation = { ...creation, environmentId: "mini", hostName: "Mac mini" };

const wave: WorkLogSynaraThreadCreation = {
  operationId: "gateway:create:wave",
  requestedCount: 2,
  createdCount: 2,
  threads: [
    {
      threadId: "thread-backfill",
      title: "Backfill invoice totals",
      provider: "codex",
      model: "gpt-5.6-terra",
      environment: "local",
      status: "task_dispatched",
    },
    {
      threadId: "thread-approval",
      title: "Touch the probe file",
      provider: "claudeAgent",
      model: "claude-sonnet-5",
      environment: "worktree",
      status: "task_dispatched",
    },
  ],
};

function liveSummary(
  id: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id: ThreadId.makeUnsafe(id),
    title: id,
    createdAt: "2026-12-01T10:00:00.000Z",
    session: { status: "running" },
    latestTurn: {
      turnId: TurnId.makeUnsafe(`turn-${id}`),
      state: "running",
      requestedAt: "2026-12-01T10:00:00.000Z",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: null,
      assistantMessageId: null,
    },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasLiveTailWork: false,
    ...overrides,
  } as SidebarThreadSummary;
}

function connectMini() {
  addWorkspaceSession({
    hostId: "paired-mini",
    hostName: "Mac mini",
    wsPath: "/ws/remote/paired-mini",
    executionScope: {
      environmentId: "mini",
      accountAuthority: "https://account.example",
      userId: "alice",
      organizationId: "org",
      channel: "dev",
    },
  });
  updateWorkspaceSession("mini", {
    navigation: {
      browseFolders: vi.fn(),
      createProject: vi.fn(),
      newChat: vi.fn(),
      createChat: vi.fn(),
      openTerminal: vi.fn(),
      openProject: vi.fn(),
      navigate: vi.fn(),
      recover: vi.fn(),
    },
    summary: { state: "open", path: "/", projects: [], threads: [] },
  });
}

afterEach(async () => {
  await cleanup();
  for (const session of readWorkspaceSessions()) removeWorkspaceSession(session.host.hostId);
  useStore.setState(useStore.getInitialState(), true);
  vi.restoreAllMocks();
});

it("opens a local thread from its row", async () => {
  const onOpenThread = vi.fn();
  const screen = await render(
    <SynaraThreadCreationCard creation={creation} onOpenThread={onOpenThread} />,
  );
  await screen.getByRole("button", { name: /Say hi/ }).click();
  expect(onOpenThread).toHaveBeenCalledWith("remote-thread");
});

it("names the computer and opens nothing until that computer is connected", async () => {
  const onOpenThread = vi.fn();
  const screen = await render(
    <SynaraThreadCreationCard creation={remoteCreation} onOpenThread={onOpenThread} />,
  );
  await expect.element(screen.getByText("On Mac mini")).toBeVisible();
  expect(screen.container.querySelector("button")).toBeNull();
});

it("opens a remote creation in its computer's workspace, not as a local id", async () => {
  connectMini();
  const push = vi.spyOn(appHistory, "push").mockImplementation(() => {});
  const onOpenThread = vi.fn();
  const screen = await render(
    <SynaraThreadCreationCard creation={remoteCreation} onOpenThread={onOpenThread} />,
  );
  await screen.getByRole("button", { name: /Say hi/ }).click();
  await vi.waitFor(() =>
    expect(push).toHaveBeenCalledWith("/remote?environment=mini&path=%2Fremote-thread"),
  );
  expect(onOpenThread).not.toHaveBeenCalled();
});

it("starts a wave as one line and opens it into a row per thread", async () => {
  useStore.setState({
    sidebarThreadSummaryById: {
      "thread-backfill": liveSummary("thread-backfill", {
        title: "Backfill invoice totals",
        latestReplyPreview: "Running the dry run on 40k rows",
      }),
      "thread-approval": liveSummary("thread-approval", {
        title: "Touch the probe file",
        latestTurn: {
          turnId: TurnId.makeUnsafe("turn-done"),
          state: "completed",
          requestedAt: "2026-12-01T10:00:00.000Z",
          startedAt: "2026-12-01T10:00:00.000Z",
          completedAt: "2026-12-01T10:00:52.000Z",
          assistantMessageId: null,
        },
        session: { status: "ready" } as SidebarThreadSummary["session"],
      }),
    },
  });
  const onOpenThread = vi.fn();
  const screen = await render(
    <SynaraThreadCreationCard creation={wave} onOpenThread={onOpenThread} />,
  );
  // The dots on the logos carry the status; the counts are spoken only.
  const header = screen.getByRole("button", { name: /^2 threads ?, 1 running, 1 done/ });
  await expect.element(header).toBeVisible();
  const dots = [...header.element().querySelectorAll("[data-delegated-thread-status]")].map((dot) =>
    dot.getAttribute("data-delegated-thread-status"),
  );
  expect(dots).toEqual(["running", "done"]);
  await expect.element(header).toHaveAttribute("aria-expanded", "false");
  // Closed, the rows are out of reach: hidden from assistive technology and inert.
  const row = screen.getByRole("button", { name: /Backfill invoice totals/ });
  expect(row.query()).toBeNull();

  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "true");
  await expect.element(row).toHaveTextContent("Running the dry run on 40k rows");
  await row.click();
  expect(onOpenThread).toHaveBeenCalledWith("thread-backfill");
});

it("puts a Review button on the line for a thread that waits on the reader", async () => {
  useStore.setState({
    sidebarThreadSummaryById: {
      "thread-backfill": liveSummary("thread-backfill"),
      "thread-approval": liveSummary("thread-approval", {
        title: "Touch the probe file",
        hasPendingApprovals: true,
      }),
    },
  });
  const onOpenThread = vi.fn();
  const screen = await render(
    <SynaraThreadCreationCard creation={wave} onOpenThread={onOpenThread} />,
  );
  await expect
    .element(screen.getByRole("button", { name: /^2 threads ?, 1 needs you, 1 running/ }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Review Touch the probe file" }).click();
  expect(onOpenThread).toHaveBeenCalledWith("thread-approval");
});
