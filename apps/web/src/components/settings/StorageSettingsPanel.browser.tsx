import "../../index.css";

import type { ServerStorageUsage, ServerStorageWorktreeStatus } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const harness = vi.hoisted(() => ({
  threads: [] as Array<Record<string, unknown>>,
  confirm: vi.fn(),
  getStorageUsage: vi.fn(),
  getWorktreeFolders: vi.fn(),
  cleanStorage: vi.fn(),
  removeWorktree: vi.fn(),
  deleteArchivedThreadsFromClient: vi.fn(),
}));

vi.mock("~/storeSelectors", () => ({
  createSidebarThreadSummariesSelector: () => () => harness.threads,
}));

vi.mock("~/store", () => ({
  useStore: (selector: (store: Record<string, unknown>) => unknown) =>
    selector({ removeDeletedThreadFromClientState: vi.fn() }),
}));

vi.mock("~/nativeApi", () => {
  const api = {
    dialogs: { confirm: harness.confirm },
    git: { removeWorktree: harness.removeWorktree },
    orchestration: { getShellSnapshot: async () => ({ threads: harness.threads }) },
    server: {
      getStorageUsage: harness.getStorageUsage,
      getWorktreeFolders: harness.getWorktreeFolders,
      cleanStorage: harness.cleanStorage,
    },
  };
  return { readNativeApi: () => api, ensureNativeApi: () => api };
});

vi.mock("~/lib/archivedThreadDelete", () => ({
  deleteArchivedThreadsFromClient: harness.deleteArchivedThreadsFromClient,
}));

import { StorageSettingsPanel } from "./StorageSettingsPanel";

const MEGABYTE = 1024 * 1024;

const worktree = (name: string, status: ServerStorageWorktreeStatus) => ({
  path: `/worktrees/${name}/app`,
  workspaceRoot: "/repos/app",
  project: "app",
  name,
  status,
  bytes: 10 * MEGABYTE,
});

const usage: ServerStorageUsage = {
  scannedAt: "2026-01-01T00:00:00.000Z",
  scan: null,
  scanError: null,
  freeBytes: 500 * MEGABYTE,
  categories: [{ id: "worktrees", bytes: 40 * MEGABYTE }],
  worktrees: [
    worktree("merged", "safe"),
    worktree("archived", "safe"),
    worktree("edited", "uncommitted-changes"),
    worktree("busy", "in-use"),
  ],
  removableLogBytes: 0,
  sharedDependenciesExcluded: false,
  cleanup: null,
};

const siteWorktree = (name: string, status: ServerStorageWorktreeStatus) => ({
  ...worktree(name, status),
  path: `/worktrees/${name}/site`,
  workspaceRoot: "/repos/site",
  project: "site",
});

const twoProjects: ServerStorageUsage = {
  ...usage,
  worktrees: [...usage.worktrees, siteWorktree("landing", "safe"), siteWorktree("blog", "recent")],
};

const runningCleanup = {
  id: "cleanup",
  target: "worktrees" as const,
  running: true,
  currentPath: "/worktrees/merged/app",
  completed: 0,
  total: 2,
  removed: 0,
  freedBytes: 0,
  failures: [],
};

const THREAD_DEFAULTS = {
  archivedAt: null,
  session: null,
  latestTurn: null,
  interactionMode: "default",
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  hasLiveTailWork: false,
  pendingBackgroundWorkCount: 0,
};

const renderPanel = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StorageSettingsPanel />
    </QueryClientProvider>,
  );

const deleteFromMenu = async (name: string) => {
  await userEvent.click(page.getByRole("button", { name: `Actions for app / ${name}` }));
  await userEvent.click(page.getByRole("menuitem", { name: "Delete" }));
};

describe("StorageSettingsPanel", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    localStorage.clear();
    await page.viewport(420, 900);
    harness.threads = [];
    harness.confirm.mockResolvedValue(true);
    harness.getStorageUsage.mockResolvedValue(usage);
    harness.getWorktreeFolders.mockResolvedValue({ folders: [], otherBytes: 0 });
    harness.cleanStorage.mockResolvedValue(usage);
  });

  it("deletes only the safe worktrees in bulk", async () => {
    await renderPanel();
    await userEvent.click(page.getByRole("button", { name: /^Delete 2 safe/ }));

    await vi.waitFor(() => expect(harness.cleanStorage).toHaveBeenCalledOnce());
    const input = harness.cleanStorage.mock.calls[0]![0];
    expect(input.target).toBe("worktrees");
    expect(input.paths.toSorted()).toEqual(["/worktrees/archived/app", "/worktrees/merged/app"]);
    expect(harness.removeWorktree).not.toHaveBeenCalled();
  });

  it("warns about linked chats and keeps the branch when deleting a worktree that is not safe", async () => {
    harness.threads = [
      {
        ...THREAD_DEFAULTS,
        id: "active",
        title: "Active chat",
        worktreePath: "/worktrees/edited/app",
      },
      {
        ...THREAD_DEFAULTS,
        id: "archived",
        title: "Archived chat",
        archivedAt: "2026-01-01T00:00:00.000Z",
        associatedWorktreePath: "/worktrees/edited/app",
      },
    ];
    await renderPanel();
    await deleteFromMenu("edited");

    await vi.waitFor(() => expect(harness.removeWorktree).toHaveBeenCalledOnce());
    expect(harness.confirm.mock.calls[0]![0]).toContain("1 active chat");
    expect(harness.deleteArchivedThreadsFromClient.mock.calls[0]![0].threadIds).toEqual([
      "archived",
    ]);
    expect(harness.removeWorktree.mock.calls[0]![0]).toMatchObject({
      path: "/worktrees/edited/app",
      force: true,
      reclaimTemporaryBranch: false,
    });
  });

  it("deletes nothing when the confirmation is dismissed", async () => {
    harness.confirm.mockResolvedValue(false);
    await renderPanel();
    await userEvent.click(page.getByRole("button", { name: /^Delete 2 safe/ }));
    await deleteFromMenu("edited");

    await vi.waitFor(() => expect(harness.confirm).toHaveBeenCalledTimes(2));
    expect(harness.cleanStorage).not.toHaveBeenCalled();
    expect(harness.removeWorktree).not.toHaveBeenCalled();
    expect(harness.deleteArchivedThreadsFromClient).not.toHaveBeenCalled();
  });

  describe("graph", () => {
    const graph = () => page.getByRole("group", { name: "Worktrees by size" });
    const bubbles = (name: RegExp) => graph().getByRole("button", { name });

    beforeEach(() => page.viewport(1_100, 900));

    it("names the live chat and frees only the safe worktrees", async () => {
      harness.threads = [
        {
          ...THREAD_DEFAULTS,
          id: "live",
          title: "Fix checkout race",
          worktreePath: "/worktrees/busy/app",
          hasLiveTailWork: true,
        },
      ];
      await renderPanel();
      await expect
        .element(graph().getByRole("button", { name: /app \/ busy, Fix checkout race.*Working/ }))
        .toBeVisible();
      await userEvent.click(graph().getByRole("button", { name: /^Free up/ }));

      await vi.waitFor(() => expect(harness.cleanStorage).toHaveBeenCalledOnce());
      expect(harness.cleanStorage.mock.calls[0]![0].paths.toSorted()).toEqual([
        "/worktrees/archived/app",
        "/worktrees/merged/app",
      ]);
    });

    it("asks before deleting a worktree from its bubble", async () => {
      harness.confirm.mockResolvedValue(false);
      await renderPanel();
      await userEvent.click(bubbles(/app \/ edited/));
      await userEvent.click(page.getByRole("button", { name: "Delete", exact: true }));

      await vi.waitFor(() => expect(harness.confirm).toHaveBeenCalledOnce());
      expect(harness.removeWorktree).not.toHaveBeenCalled();
    });

    it("marks worktrees as freed in place while a cleanup runs", async () => {
      const remaining = usage.worktrees.filter(({ name }) => name !== "merged");
      harness.getStorageUsage
        .mockResolvedValueOnce({ ...usage, cleanup: runningCleanup })
        .mockResolvedValue({
          ...usage,
          worktrees: remaining,
          cleanup: {
            ...runningCleanup,
            currentPath: "/worktrees/archived/app",
            completed: 1,
            removed: 1,
          },
        });
      await renderPanel();
      await expect.element(graph().getByText("Deleting", { exact: true })).toBeInTheDocument();
      await expect.element(graph().getByText("Freed", { exact: true })).toBeInTheDocument();
      expect(
        graph()
          .getByRole("button", { name: /app \/ merged/ })
          .query(),
      ).toBeNull();
      await expect.element(graph().getByText("Deleting 1 of 2")).toBeVisible();
    });

    it("zooms into a project, frees only what is in it, and zooms back out", async () => {
      harness.getStorageUsage.mockResolvedValue(twoProjects);
      harness.cleanStorage.mockResolvedValue(twoProjects);
      await renderPanel();
      await expect.element(bubbles(/site \/ landing/)).toBeVisible();
      await userEvent.click(bubbles(/^app, .*Zoom in$/));
      await vi.waitFor(() => expect(bubbles(/site \/ /).elements()).toHaveLength(0));
      await expect.element(bubbles(/app \/ busy/)).toBeVisible();

      await userEvent.click(bubbles(/^Free up/));
      await vi.waitFor(() => expect(harness.cleanStorage).toHaveBeenCalledOnce());
      expect(harness.cleanStorage.mock.calls[0]![0].paths.toSorted()).toEqual([
        "/worktrees/archived/app",
        "/worktrees/merged/app",
      ]);

      await userEvent.click(graph().getByRole("button", { name: "Back", exact: true }));
      await expect.element(bubbles(/site \/ landing/)).toBeVisible();
    });

    it("opens a group inside its project and closes one step at a time with Escape", async () => {
      harness.getStorageUsage.mockResolvedValue({
        ...usage,
        worktrees: [
          ...Array.from({ length: 60 }, (_, index) => worktree(`many-${index}`, "safe")),
          siteWorktree("landing", "recent"),
        ],
      });
      await renderPanel();
      const group = bubbles(/smaller ones/);
      await expect.element(group).toBeVisible();
      const grouped = Number.parseInt(group.element().getAttribute("aria-label")!, 10);
      expect(grouped).toBeLessThan(60);
      await userEvent.click(group);
      const path = page.getByRole("navigation", { name: "Where you are in the graph" });
      await expect.element(path.getByRole("button", { name: "app", exact: true })).toBeVisible();
      await vi.waitFor(() => expect(bubbles(/^app \/ many-/).elements()).toHaveLength(grouped));

      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => expect(bubbles(/^app \/ many-/).elements()).toHaveLength(60));
      await userEvent.keyboard("{Escape}");
      await expect.element(path).not.toBeInTheDocument();
    });

    it("shows what takes up space in a worktree, or says when it cannot", async () => {
      harness.getWorktreeFolders.mockImplementation(async ({ path }: { path: string }) => {
        if (path !== "/worktrees/edited/app") throw new Error("gone");
        return {
          folders: [{ path: "apps/desktop/dist", bytes: 8 * MEGABYTE }],
          otherBytes: 2 * MEGABYTE,
        };
      });
      await renderPanel();
      await userEvent.click(bubbles(/app \/ edited/));
      const card = page.getByRole("dialog");
      await expect.element(card.getByText("apps/desktop/dist")).toBeVisible();
      await expect.element(card.getByText("Everything else")).toBeVisible();

      await userEvent.keyboard("{Escape}");
      await expect.element(card).not.toBeInTheDocument();
      await userEvent.click(bubbles(/app \/ busy/));
      await expect.element(card.getByText("Could not read its folders.")).toBeVisible();
    });

    it("opens the other files from the total and deletes old logs there", async () => {
      harness.getStorageUsage.mockResolvedValue({
        ...usage,
        categories: [
          ...usage.categories,
          { id: "database", bytes: 5 * MEGABYTE },
          { id: "logs", bytes: 3 * MEGABYTE },
        ],
        removableLogBytes: 2 * MEGABYTE,
      });
      await renderPanel();
      await userEvent.click(bubbles(/Show other files$/));
      await expect.element(bubbles(/^Database, /)).toBeVisible();
      await userEvent.click(bubbles(/^Logs, /));
      await userEvent.click(page.getByRole("dialog").getByRole("button", { name: /^Delete old/ }));

      await vi.waitFor(() => expect(harness.cleanStorage).toHaveBeenCalledOnce());
      expect(harness.cleanStorage.mock.calls[0]![0]).toEqual({ target: "logs" });
    });

    it("fades everything but the status picked in the legend", async () => {
      await renderPanel();
      const visibility = (name: RegExp) => {
        let opacity = 1;
        for (let node: Element | null = bubbles(name).element(); node; node = node.parentElement) {
          opacity *= Number(getComputedStyle(node).opacity);
        }
        return opacity;
      };
      const safe = page.getByRole("button", { name: /^Safe to delete/ });
      await userEvent.click(safe);
      await expect.poll(() => visibility(/app \/ edited/)).toBeLessThan(0.5);
      await expect.poll(() => visibility(/app \/ merged/)).toBe(1);

      await userEvent.click(safe);
      await expect.poll(() => visibility(/app \/ edited/)).toBe(1);
    });

    it("returns on its own from an emptied project without taking focus from another field", async () => {
      let current: ServerStorageUsage = {
        ...twoProjects,
        categories: [...usage.categories, { id: "database", bytes: 5 * MEGABYTE }],
        worktrees: twoProjects.worktrees.filter(
          ({ project, status }) => project === "site" || status === "safe",
        ),
      };
      harness.getStorageUsage.mockImplementation(async () => current);
      harness.cleanStorage.mockImplementation(async () => {
        current = { ...current, cleanup: runningCleanup };
        return current;
      });
      await render(
        <QueryClientProvider client={new QueryClient()}>
          <input aria-label="Search settings" />
          <StorageSettingsPanel />
        </QueryClientProvider>,
      );
      await userEvent.click(bubbles(/^app, .*Zoom in$/));
      await userEvent.click(bubbles(/^Free up/));
      await expect.element(graph().getByText("Deleting 0 of 2")).toBeVisible();
      const search = page.getByRole("textbox", { name: "Search settings" });
      await userEvent.click(search);
      current = {
        ...current,
        worktrees: current.worktrees.filter(({ project }) => project === "site"),
        cleanup: { ...runningCleanup, running: false, currentPath: null, completed: 2, removed: 2 },
      };

      await expect.element(bubbles(/site \/ landing/)).toBeVisible();
      await expect
        .element(page.getByRole("navigation", { name: "Where you are in the graph" }))
        .not.toBeInTheDocument();
      await expect.element(search).toHaveFocus();
    });

    it("remembers the list view", async () => {
      const first = await renderPanel();
      await userEvent.click(page.getByText("List", { exact: true }));
      await expect.element(page.getByRole("button", { name: /^Delete 2 safe/ })).toBeVisible();
      await first.unmount();

      await renderPanel();
      await expect.element(page.getByRole("radio", { name: "List" })).toBeChecked();
    });
  });
});
