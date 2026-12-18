import "../../index.css";

import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const harness = vi.hoisted(() => ({
  worktrees: [
    {
      workspaceRoot: "/repo",
      path: "/repo/.worktrees/feature",
    },
  ],
  selectThreads: vi.fn(),
  checkQuery: vi.fn(),
  threadShells: [] as Array<Record<string, unknown>>,
  projects: [{ id: "project-1", name: "Project One" }],
  removeDeletedThreadFromClientState: vi.fn(),
  mutateAsync: vi.fn(),
  invalidateQueries: vi.fn(),
  confirm: vi.fn(async (_message: string) => true),
  deleteArchivedThreadsFromClient: vi.fn(async (_input: { threadIds: string[] }) => {}),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { enabled?: boolean }) => {
    harness.checkQuery(options.enabled);
    return { data: { worktrees: harness.worktrees }, isLoading: false, isError: false };
  },
  useMutation: () => ({ isPending: false, mutateAsync: harness.mutateAsync }),
  useQueryClient: () => ({ invalidateQueries: harness.invalidateQueries }),
}));

vi.mock("~/lib/serverReactQuery", () => ({
  serverQueryKeys: { worktrees: () => ["worktrees"] },
  serverWorktreesQueryOptions: () => ({ queryKey: ["worktrees"] }),
}));

vi.mock("~/lib/gitReactQuery", () => ({
  gitRemoveWorktreeMutationOptions: () => ({}),
}));

vi.mock("~/storeSelectors", () => ({
  createThreadShellsSelector: () => () => {
    harness.selectThreads();
    return harness.threadShells;
  },
}));

vi.mock("~/store", () => ({
  useStore: (selector: (store: Record<string, unknown>) => unknown) =>
    selector({
      projects: harness.projects,
      removeDeletedThreadFromClientState: harness.removeDeletedThreadFromClientState,
    }),
}));

vi.mock("~/nativeApi", () => {
  const api = { dialogs: { confirm: harness.confirm }, orchestration: {} };
  return { readNativeApi: () => api, ensureNativeApi: () => api };
});

vi.mock("~/lib/archivedThreadDelete", () => ({
  deleteArchivedThreadsFromClient: harness.deleteArchivedThreadsFromClient,
}));

import { ArchivedSettingsPanel, WorktreesSettingsPanel } from "./ConversationStorageSettingsPanels";

function thread(overrides: Record<string, unknown>) {
  return {
    id: "thread",
    title: "Thread",
    projectId: "project-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    worktreePath: null,
    associatedWorktreePath: null,
    ...overrides,
  };
}

function createdBy(sourceThreadId: string) {
  return { creationSource: "synara_mcp", sourceThreadId };
}

describe("ConversationStorageSettingsPanels", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    harness.threadShells = [];
    harness.projects = [{ id: "project-1", name: "Project One" }];
    harness.selectThreads.mockClear();
    harness.checkQuery.mockClear();
    harness.confirm.mockClear();
    harness.deleteArchivedThreadsFromClient.mockClear();
  });

  it("skips hidden selectors and worktree reads, then resumes with current data and search", async () => {
    const panels = (active: boolean) => (
      <>
        <ArchivedSettingsPanel active={active} />
        <WorktreesSettingsPanel active={active} />
      </>
    );
    const screen = await render(panels(false));
    expect(harness.checkQuery).toHaveBeenLastCalledWith(false);
    expect(harness.selectThreads).not.toHaveBeenCalled();
    harness.threadShells = [
      thread({ title: "New archive", archivedAt: "2026-01-02T00:00:00.000Z" }),
    ];
    await screen.rerender(panels(true));
    expect(harness.checkQuery).toHaveBeenLastCalledWith(true);
    await screen.getByRole("searchbox").fill("archive");
    await screen.rerender(panels(false));
    harness.threadShells = [
      thread({ title: "Updated archive", archivedAt: "2026-01-02T00:00:00.000Z" }),
    ];
    await screen.rerender(panels(true));
    await expect.element(screen.getByRole("searchbox")).toHaveValue("archive");
    await expect.element(screen.getByText("Updated archive")).toBeVisible();
  });

  it("uses one association rule for direct and associated worktree paths", async () => {
    harness.threadShells = [
      thread({
        id: "direct",
        title: "Direct link",
        worktreePath: "/repo/.worktrees/feature",
      }),
      thread({
        id: "associated",
        title: "Associated link",
        associatedWorktreePath: "/repo/.worktrees/feature",
      }),
      thread({ id: "other", title: "Other worktree", worktreePath: "/repo/.worktrees/other" }),
    ];

    await render(<WorktreesSettingsPanel active />);

    expect(document.body.textContent).toContain("Direct link");
    expect(document.body.textContent).toContain("Associated link");
    expect(document.body.textContent).not.toContain("Other worktree");
  });

  it("sorts archived threads once and keeps orphaned projects visible", async () => {
    harness.threadShells = [
      thread({
        id: "older",
        title: "Older archived",
        archivedAt: "2026-01-02T00:00:00.000Z",
      }),
      thread({
        id: "newer",
        title: "Newer archived",
        archivedAt: "2026-01-03T00:00:00.000Z",
      }),
      thread({
        id: "orphan",
        title: "Orphan archived",
        projectId: "missing-project",
        archivedAt: "2026-01-04T00:00:00.000Z",
      }),
    ];

    await render(<ArchivedSettingsPanel active />);

    const text = document.body.textContent ?? "";
    expect(text.indexOf("Newer archived")).toBeLessThan(text.indexOf("Older archived"));
    expect(text).toContain("Unknown project");
    expect(text).toContain("Orphan archived");
  });

  it("lists each archived subtree once and exposes a child archived without its parent", async () => {
    harness.threadShells = [
      thread({ id: "active-parent", title: "Active parent" }),
      thread({
        id: "recoverable-child",
        title: "Recoverable archived child",
        parentThreadId: "active-parent",
        archivedAt: "2026-01-02T00:00:00.000Z",
      }),
      thread({
        id: "archived-parent",
        title: "Archived parent",
        archivedAt: "2026-01-03T00:00:00.000Z",
      }),
      thread({
        id: "represented-child",
        title: "Represented archived child",
        parentThreadId: "archived-parent",
        archivedAt: "2026-01-03T00:00:00.000Z",
      }),
    ];

    await render(<ArchivedSettingsPanel active />);

    const text = document.body.textContent ?? "";
    expect(text).toContain("Recoverable archived child");
    expect(text).toContain("Archived parent");
    expect(text).not.toContain("Represented archived child");
  });

  it("deletes every archived subtree, children before parents, after one confirmation", async () => {
    harness.threadShells = [
      thread({ id: "active", title: "Active thread" }),
      thread({ id: "first", title: "First archived", archivedAt: "2026-01-02T00:00:00.000Z" }),
      thread({
        id: "first-child",
        title: "First child",
        parentThreadId: "first",
        archivedAt: "2026-01-02T00:00:00.000Z",
      }),
      thread({
        id: "second",
        title: "Second archived",
        projectId: "missing-project",
        archivedAt: "2026-01-03T00:00:00.000Z",
      }),
    ];

    const screen = await render(<ArchivedSettingsPanel active />);
    await expect.element(screen.getByText("2 archived threads")).toBeVisible();
    await screen.getByRole("button", { name: "Delete all" }).click();

    await vi.waitFor(() => expect(harness.deleteArchivedThreadsFromClient).toHaveBeenCalledOnce());
    expect(harness.confirm).toHaveBeenCalledOnce();
    expect(harness.confirm.mock.calls[0]?.[0]).toContain("all 2 archived threads");
    expect(harness.deleteArchivedThreadsFromClient.mock.calls[0]?.[0]).toMatchObject({
      threadIds: ["first-child", "first", "second"],
    });
  });

  it("rolls children archived with their creator into its row and deletes them with it", async () => {
    harness.threadShells = [
      thread({ id: "creator", title: "Coordinator", archivedAt: "2026-01-03T00:00:00.000Z" }),
      thread({
        id: "with-creator",
        title: "Worker archived with it",
        archivedAt: "2026-01-03T00:00:00.000Z",
        ...createdBy("creator"),
      }),
      thread({
        id: "alone",
        title: "Worker archived alone",
        archivedAt: "2026-01-02T00:00:00.000Z",
        ...createdBy("creator"),
      }),
    ];

    const screen = await render(<ArchivedSettingsPanel active />);

    await expect.element(screen.getByText("3 archived threads")).toBeVisible();
    await expect.element(screen.getByText(/with 1 child thread$/)).toBeVisible();
    expect(document.body.textContent).not.toContain("Worker archived with it");
    expect(document.body.textContent).toContain("Worker archived alone");

    await screen.getByRole("searchbox").fill("archived with it");
    await expect.element(screen.getByText("Worker archived alone")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Coordinator")).toBeVisible();

    await screen.getByRole("button", { name: "Delete", exact: true }).click();
    await vi.waitFor(() => expect(harness.deleteArchivedThreadsFromClient).toHaveBeenCalledOnce());
    expect(harness.confirm.mock.calls[0]?.[0]).toContain(
      'Permanently delete "Coordinator" and its 1 child thread?',
    );
    expect(harness.deleteArchivedThreadsFromClient.mock.calls[0]?.[0]).toMatchObject({
      threadIds: ["with-creator", "creator"],
    });
  });

  it("filters archived threads by title or project name and hides delete all meanwhile", async () => {
    harness.projects = [
      { id: "project-1", name: "Project One" },
      { id: "project-2", name: "Second Project" },
    ];
    harness.threadShells = [
      thread({ id: "login", title: "Fix login bug", archivedAt: "2026-01-02T00:00:00.000Z" }),
      thread({ id: "docs", title: "Write docs", archivedAt: "2026-01-03T00:00:00.000Z" }),
      thread({
        id: "parser",
        title: "Refactor parser",
        projectId: "project-2",
        archivedAt: "2026-01-04T00:00:00.000Z",
      }),
      thread({
        id: "deps",
        title: "Bump dependencies",
        projectId: "project-2",
        archivedAt: "2026-01-05T00:00:00.000Z",
      }),
    ];

    const screen = await render(<ArchivedSettingsPanel active />);
    const search = screen.getByRole("searchbox", { name: "Search archived threads" });

    await search.fill("  LOGIN ");
    await expect.element(screen.getByText("1 of 4 archived threads")).toBeVisible();
    let text = document.body.textContent ?? "";
    expect(text).toContain("Fix login bug");
    expect(text).not.toContain("Write docs");
    expect(text).not.toContain("Second Project");
    await expect
      .element(screen.getByRole("button", { name: "Delete all" }))
      .not.toBeInTheDocument();

    await search.fill("second");
    await expect.element(screen.getByText("2 of 4 archived threads")).toBeVisible();
    text = document.body.textContent ?? "";
    expect(text).toContain("Refactor parser");
    expect(text).toContain("Bump dependencies");
    expect(text).not.toContain("Project One");
    expect(text).not.toContain("Fix login bug");
  });

  it("explains an empty search and restores the full list when escape clears it", async () => {
    harness.threadShells = [
      thread({ id: "first", title: "First archived", archivedAt: "2026-01-02T00:00:00.000Z" }),
      thread({ id: "second", title: "Second archived", archivedAt: "2026-01-03T00:00:00.000Z" }),
    ];

    const screen = await render(<ArchivedSettingsPanel active />);
    const search = screen.getByRole("searchbox", { name: "Search archived threads" });

    await search.fill("missing");
    await expect.element(screen.getByText("No archived threads match “missing”.")).toBeVisible();
    await expect.element(screen.getByText("0 of 2 archived threads")).toBeVisible();
    expect(document.body.textContent).not.toContain("First archived");

    await search.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    await expect.element(screen.getByText("2 archived threads")).toBeVisible();
    await expect.element(screen.getByText("First archived")).toBeVisible();
    await expect.element(screen.getByText("Second archived")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Delete all" })).toBeVisible();
  });

  it("does not delete anything when delete all is cancelled", async () => {
    harness.threadShells = [
      thread({ id: "only", title: "Only archived", archivedAt: "2026-01-02T00:00:00.000Z" }),
    ];
    harness.confirm.mockResolvedValueOnce(false);

    const screen = await render(<ArchivedSettingsPanel active />);
    await screen.getByRole("button", { name: "Delete all" }).click();

    await vi.waitFor(() => expect(harness.confirm).toHaveBeenCalledOnce());
    expect(harness.deleteArchivedThreadsFromClient).not.toHaveBeenCalled();
  });
});
