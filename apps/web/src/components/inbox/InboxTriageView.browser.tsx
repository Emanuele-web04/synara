import { ApprovalRequestId, ProjectId, ThreadId } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { PendingApproval } from "~/session-logic";
import { useStore } from "~/store";
import type { SidebarThreadSummary, ThreadSession } from "~/types";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(),
  activity: vi.fn(),
  respond: vi.fn(async () => {}),
  snooze: vi.fn(async () => true),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({ automation: { list: async () => ({ runs: [] }) } }),
}));
vi.mock("~/hooks/useActivityThreads", () => ({ useActivityThreads: fixture.activity }));
vi.mock("~/lib/threadSnooze", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/threadSnooze")>()),
  dispatchThreadSnoozedUntil: fixture.snooze,
}));
const approval: PendingApproval = {
  requestId: ApprovalRequestId.makeUnsafe("approval-1"),
  lifecycleGeneration: "generation-1",
  requestKind: "command",
  createdAt: "2026-09-30T08:50:00.000Z",
  detail: 'Bash: {"command":"bun run lint"}',
};
vi.mock("../chat/group/HubPendingApprovals", () => ({
  useThreadPendingApprovals: () => ({ thread: null, approvals: [approval] }),
  useThreadApprovalResponder: () => ({ responding: false, respond: fixture.respond }),
}));
vi.mock("../RouteInsetSurface", () => ({
  RouteInsetSurface: ({ children }: { children: import("react").ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("../RouteSurface", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../RouteSurface")>()),
  RouteSurfaceHeader: () => null,
}));

import { InboxTriageView } from "./InboxTriageView";

function makeThread(
  id: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id: ThreadId.makeUnsafe(id),
    projectId: ProjectId.makeUnsafe("project-1"),
    title: `Thread ${id}`,
    modelSelection: { provider: "codex", model: "gpt-5" },
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    session: {
      provider: "codex",
      status: "ready",
      createdAt: "2026-09-30T08:00:00.000Z",
      updatedAt: "2026-09-30T08:00:00.000Z",
      orchestrationStatus: "idle",
    } as ThreadSession,
    createdAt: "2026-09-30T08:00:00.000Z",
    updatedAt: "2026-09-30T09:00:00.000Z",
    latestTurn: {
      turnId: `turn-${id}`,
      state: "completed",
      requestedAt: "2026-09-30T08:30:00.000Z",
      startedAt: "2026-09-30T08:30:00.000Z",
      completedAt: "2026-09-30T08:45:00.000Z",
    } as SidebarThreadSummary["latestTurn"],
    lastVisitedAt: "2026-09-30T09:00:00.000Z",
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    hasLiveTailWork: false,
    pendingBackgroundWorkCount: 0,
    ...overrides,
  } satisfies SidebarThreadSummary;
}

afterEach(async () => {
  vi.restoreAllMocks();
  fixture.navigate.mockReset();
  fixture.respond.mockClear();
  fixture.snooze.mockClear();
  await page.viewport(414, 896);
});

it("triages from the keyboard and keeps agents' own work out", async () => {
  await page.viewport(1440, 900);
  const unseen = { lastVisitedAt: "2026-09-30T08:00:00.000Z" };
  const asking = makeThread("asking", { title: "Run lint across the workspace?" });
  const askingWithApproval = { ...asking, hasPendingApprovals: true };
  const failed = makeThread("failed", {
    ...unseen,
    title: "Typecheck failed on main",
    latestTurn: {
      turnId: "turn-failed",
      state: "error",
      requestedAt: "2026-09-30T08:30:00.000Z",
      startedAt: "2026-09-30T08:30:00.000Z",
      completedAt: "2026-09-30T08:45:00.000Z",
    } as SidebarThreadSummary["latestTurn"],
  });
  const agentFinished = makeThread("agent-finished", {
    ...unseen,
    title: "Worker finished quietly",
    creationSource: "synara_mcp",
  });
  const threads = [askingWithApproval, failed, agentFinished];
  fixture.activity.mockReturnValue({
    visibleNonGroupThreads: threads,
    displaySidebarThreads: threads,
  });
  const markThreadVisited = vi.spyOn(useStore.getState(), "markThreadVisited");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <InboxTriageView />
    </QueryClientProvider>,
  );
  try {
    await expect.element(view.getByRole("radio", { name: "Needs you, 2" })).toBeVisible();
    await expect.element(view.getByRole("radio", { name: "Done, 0" })).toBeVisible();
    await expect.element(view.getByText("Run lint across the workspace?").first()).toBeVisible();
    await expect.element(view.getByText("Typecheck failed on main").first()).toBeVisible();
    expect(document.body.textContent).not.toContain("Worker finished quietly");

    // The approval is answered in its item: what it runs, then its answers.
    await expect.element(view.getByText("bun run lint")).toBeVisible();
    await expect.element(view.getByText("Approve this command?")).toBeVisible();
    // Until a row is picked, no bare key acts on one.
    for (const key of ["1", "{Enter}", "e", "s", "a"]) await userEvent.keyboard(key);
    expect(fixture.respond).not.toHaveBeenCalled();
    expect(fixture.navigate).not.toHaveBeenCalled();
    expect(fixture.snooze).not.toHaveBeenCalled();
    expect(document.querySelector("[data-inbox-receipt]")).toBeNull();
    await userEvent.keyboard("j");
    // `a` reaches the item's Approve; pressing it approves and leaves a receipt.
    await userEvent.keyboard("a");
    await expect
      .poll(() => document.activeElement?.getAttribute("data-approval-decision"))
      .toBe("accept");
    await userEvent.keyboard("{Enter}");
    expect(fixture.respond).toHaveBeenCalledWith(
      approval.requestId,
      "accept",
      approval.lifecycleGeneration,
      approval.requestKind,
    );
    await expect
      .poll(() => document.querySelector("[data-inbox-receipt]")?.textContent)
      .toBe("Run lint across the workspace?Approved");

    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.activeElement?.getAttribute("data-inbox-item"))
      .toBe(asking.id);
    await userEvent.keyboard("j");
    await expect
      .poll(() =>
        document.querySelector("[data-inbox-item][data-selected]")?.getAttribute("data-inbox-item"),
      )
      .toBe(failed.id);
    await userEvent.keyboard("e");
    expect(markThreadVisited).toHaveBeenCalledWith(failed.id, failed.latestTurn?.completedAt);
    await expect
      .poll(() => document.querySelector("[data-inbox-receipt]")?.textContent)
      .toBe("Typecheck failed on mainDone");
    await userEvent.keyboard("s");
    expect(fixture.snooze).toHaveBeenCalledWith(failed.id, expect.any(String));
    // A one-line row opens on click, but its own Done acts alone.
    markThreadVisited.mockClear();
    const done = document.querySelector<HTMLElement>(
      `[data-inbox-item="${failed.id}"] button[aria-label="Done"]`,
    );
    await userEvent.click(done!);
    expect(markThreadVisited).toHaveBeenCalledWith(failed.id, failed.latestTurn?.completedAt);
    expect(fixture.navigate).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Enter}");
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: "/$threadId",
      params: { threadId: failed.id },
    });
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("selects nothing when the picked item leaves by itself", async () => {
  await page.viewport(1440, 900);
  const finished = ["first", "second"].map((id) =>
    makeThread(id, {
      hasPendingUserInput: true,
      title: `Question ${id}`,
    }),
  );
  const show = (threads: SidebarThreadSummary[]) =>
    fixture.activity.mockReturnValue({
      visibleNonGroupThreads: threads,
      displaySidebarThreads: threads,
    });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <InboxTriageView key="view" />
    </QueryClientProvider>
  );
  const selected = () =>
    document.querySelector("[data-inbox-item][data-selected]")?.getAttribute("data-inbox-item") ??
    null;
  show(finished);
  const view = await render(tree());
  try {
    await expect.element(view.getByText("Question first").first()).toBeVisible();
    await userEvent.keyboard("j");
    await expect.poll(selected).toBe("first");
    show(finished.slice(1));
    await view.rerender(tree());
    await expect.poll(() => document.body.textContent).not.toContain("Question first");
    expect(selected()).toBeNull();
    await userEvent.keyboard("s");
    expect(fixture.snooze).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    client.clear();
  }
});
