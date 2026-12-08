import { ApprovalRequestId, EventId } from "@synara/contracts";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useStore } from "~/store";
import { makeReadModelThread } from "~/storeTestFixtures";
import type { SidebarThreadSummary } from "~/types";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(),
  activity: vi.fn(),
  respond: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
}));
vi.mock("~/hooks/useActivityThreads", () => ({ useActivityThreads: fixture.activity }));
vi.mock("../chat/respondToThreadApproval", () => ({ respondToThreadApproval: fixture.respond }));
vi.mock("~/appSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/appSettings")>()),
  useAppSettings: () => ({
    settings: { showAutomationRunThreads: false },
    updateSettings: vi.fn(),
  }),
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

import DecisionsView from "./DecisionsView";

function thread(
  id: string,
  title: string,
  inboxState: SidebarThreadSummary["inboxState"],
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id,
    projectId: "project-1",
    title,
    modelSelection: { provider: "codex", model: "gpt-5" },
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    session: null,
    createdAt: "2026-09-01T08:00:00.000Z",
    updatedAt: "2026-09-01T09:00:00.000Z",
    latestTurn: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    hasLiveTailWork: false,
    pendingBackgroundWorkCount: 0,
    ...(inboxState ? { inboxState } : {}),
    ...overrides,
  } as SidebarThreadSummary;
}

const THREADS: SidebarThreadSummary[] = [
  thread("ask", "Ship the migration", {
    reason: "approval",
    action: "approve",
    since: "2026-09-01T09:40:00.000Z",
  }),
  thread("run", "Refactor billing", {
    reason: "running",
    action: "none",
    since: "2026-09-01T09:45:00.000Z",
  }),
  thread("done", "Write the release notes", {
    reason: "completed",
    action: "open",
    since: "2026-09-01T09:50:00.000Z",
  }),
  thread("quiet", "Old spike", {
    reason: "idle",
    action: "none",
    since: "2026-09-01T08:00:00.000Z",
  }),
];

it("groups chats into Needs you, Running, Done since last visit, and Idle", async () => {
  fixture.activity.mockReturnValue({ visibleNonGroupThreads: THREADS });
  useStore.setState({ projects: [], threadsHydrated: true });
  const view = await render(<DecisionsView />);
  try {
    await expect.element(view.getByRole("status")).toHaveTextContent("1 thread needs you");
    await expect.element(view.getByText("Waiting for your approval to continue")).toBeVisible();
    await expect.element(view.getByRole("heading", { name: "Needs you" })).toBeVisible();
    await expect.element(view.getByRole("heading", { name: "Running" })).toBeVisible();
    await expect
      .element(view.getByRole("heading", { name: "Done since last visit" }))
      .toBeVisible();
    await expect.element(view.getByRole("heading", { name: "Idle" })).toBeVisible();
    await expect.element(view.getByText("Ship the migration", { exact: false })).toBeVisible();
    await expect.element(view.getByText("Finished", { exact: true }).first()).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("moves between cards with the arrow keys and opens one with Enter", async () => {
  fixture.navigate.mockReset();
  fixture.activity.mockReturnValue({ visibleNonGroupThreads: THREADS });
  useStore.setState({ projects: [], threadsHydrated: true });
  const view = await render(<DecisionsView />);
  try {
    const cards = view.getByRole("listitem");
    const first = cards.first();
    const firstEl = first.element() as HTMLElement;
    firstEl.focus();
    await expect.element(first).toHaveFocus();

    firstEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const second = cards.nth(1);
    await expect.element(second).toHaveFocus();

    (second.element() as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(fixture.navigate).toHaveBeenLastCalledWith({
      to: "/$threadId",
      params: { threadId: "run" },
    });
  } finally {
    await view.unmount();
  }
});

it("keeps keyboard navigation on visible idle cards until the list expands", async () => {
  fixture.activity.mockReturnValue({
    visibleNonGroupThreads: Array.from({ length: 12 }, (_, index) =>
      thread(`idle-${String(index).padStart(2, "0")}`, `Idle ${index}`, {
        reason: "idle",
        action: "none",
        since: "2026-09-01T08:00:00.000Z",
      }),
    ),
  });
  useStore.setState({ projects: [], threadsHydrated: true });
  const view = await render(<DecisionsView />);
  try {
    const cards = view.getByRole("listitem");
    (cards.first().element() as HTMLElement).focus();
    await userEvent.keyboard("{End}");
    await expect.element(cards.nth(7)).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(cards.nth(7)).toHaveFocus();
    expect(cards.nth(7).element()?.getAttribute("tabindex")).toBe("0");

    await view.getByRole("button", { name: "Show all 12 idle" }).click();
    (cards.first().element() as HTMLElement).focus();
    await userEvent.keyboard("{End}");
    await expect.element(cards.nth(11)).toHaveFocus();
  } finally {
    await view.unmount();
  }
});

it.each([
  ["Approve once", "accept"],
  ["Decline", "decline"],
] as const)("activates an inline %s button with Enter", async (label, decision) => {
  fixture.respond.mockReset().mockResolvedValue(undefined);
  const requestId = ApprovalRequestId.makeUnsafe("decisions-approval");
  const ask = THREADS[0]!;
  fixture.activity.mockReturnValue({ visibleNonGroupThreads: [ask] });
  const originalStore = useStore.getState();
  useStore.setState({ projects: [], threadsHydrated: true });
  useStore.getState().syncServerThreadDetail(
    makeReadModelThread({
      id: ask.id,
      title: ask.title,
      hasPendingApprovals: true,
      activities: [
        {
          id: EventId.makeUnsafe("decisions-approval-requested"),
          createdAt: ask.createdAt,
          kind: "approval.requested",
          summary: "Command approval requested",
          tone: "approval",
          turnId: null,
          sequence: 1,
          payload: { requestId, requestKind: "command", detail: "Command: git status" },
        },
      ],
    }),
  );
  const view = await render(<DecisionsView />);
  try {
    (view.getByRole("listitem").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const button = view.getByRole("button", { name: new RegExp(label, "i") });
    await expect.element(button).toBeVisible();
    (button.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");

    expect(fixture.respond).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ threadId: ask.id, requestId, decision }),
    );
  } finally {
    await view.unmount();
    useStore.setState(originalStore, true);
  }
});

it("dismisses a result at its completion time", async () => {
  fixture.activity.mockReturnValue({ visibleNonGroupThreads: THREADS });
  useStore.setState({ projects: [], threadsHydrated: true });
  const markThreadVisited = vi.spyOn(useStore.getState(), "markThreadVisited");
  const view = await render(<DecisionsView />);
  try {
    const doneCard = view.getByRole("listitem").filter({ hasText: "Write the release notes" });
    const card = doneCard.element() as HTMLElement;
    const dismiss = Array.from(card.querySelectorAll("button")).find(
      (button) => button.textContent === "Dismiss",
    );
    expect(dismiss).toBeDefined();
    dismiss!.click();
    expect(markThreadVisited).toHaveBeenCalledWith("done", "2026-09-01T09:50:00.000Z");
  } finally {
    await view.unmount();
    markThreadVisited.mockRestore();
  }
});

it("keeps an open pull request visible without offering a no-op dismissal", async () => {
  fixture.activity.mockReturnValue({
    visibleNonGroupThreads: [
      thread("pr", "Open pull request", {
        reason: "pull-request",
        action: "open",
        since: "2026-09-01T09:10:00.000Z",
      }),
    ],
  });
  useStore.setState({ projects: [], threadsHydrated: true });
  const view = await render(<DecisionsView />);
  try {
    await expect.element(view.getByText("Open pull request", { exact: true })).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    await expect
      .element(view.getByRole("button", { name: "Mark all read" }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("offers to open the thread when a pending ask outlived its session", async () => {
  fixture.activity.mockReturnValue({
    visibleNonGroupThreads: [
      thread(
        "dead",
        "Abandoned migration",
        { reason: "approval", action: "approve", since: "2026-09-01T09:40:00.000Z" },
        { session: { status: "closed" } as SidebarThreadSummary["session"] },
      ),
    ],
  });
  useStore.setState({ projects: [], threadsHydrated: true });
  const view = await render(<DecisionsView />);
  try {
    await expect
      .element(
        view.getByText("Waiting for your approval — open the thread to reconnect and answer", {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect.element(view.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    await expect.element(view.getByRole("heading", { name: "Needs you" })).toBeVisible();
  } finally {
    await view.unmount();
  }
});
