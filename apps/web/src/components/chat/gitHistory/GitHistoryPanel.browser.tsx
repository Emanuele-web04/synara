// FILE: GitHistoryPanel.browser.tsx
// Purpose: Exercises the Git Graph panel's interactive paths: the branch list behind the
//          header's scope button, day labels, the working-tree row, commit search, the
//          remote-branch checkout confirmation, the detail maximize toggle, and the menus.
// Layer: Browser UI test

import "../../../index.css";

import { DEFAULT_SERVER_SETTINGS_VIEW, type GitHistoryCommit } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { serverQueryKeys } from "~/lib/serverReactQuery";

const clipboard = vi.hoisted(() => ({ copy: vi.fn() }));

const harness = vi.hoisted(() => ({
  listBranches: vi.fn(),
  refineBranchMergeStates: vi.fn(),
  listCommitHistory: vi.fn(),
  status: vi.fn(),
  workingTreeDiffStats: vi.fn(),
  githubRepository: vi.fn(),
  readCommitDiff: vi.fn(),
  checkoutRemoteBranch: vi.fn(),
  checkout: vi.fn(),
  checkoutCommit: vi.fn(),
  cherryPickCommit: vi.fn(),
  revertCommit: vi.fn(),
  createBranch: vi.fn(),
  createTag: vi.fn(),
  deleteBranchRef: vi.fn(),
  pushBranch: vi.fn(),
  pullBranch: vi.fn(),
  mergeBranch: vi.fn(),
  rebaseBranch: vi.fn(),
  stashCreate: vi.fn(),
  stashList: vi.fn(),
  stashApply: vi.fn(),
  stashDrop: vi.fn(),
  confirm: vi.fn(),
  contextMenuShow: vi.fn(),
  listWorktrees: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("~/nativeApi", () => {
  const api = {
    git: {
      listBranches: harness.listBranches,
      refineBranchMergeStates: harness.refineBranchMergeStates,
      listCommitHistory: harness.listCommitHistory,
      status: harness.status,
      workingTreeDiffStats: harness.workingTreeDiffStats,
      githubRepository: harness.githubRepository,
      readCommitDiff: harness.readCommitDiff,
      checkoutRemoteBranch: harness.checkoutRemoteBranch,
      checkout: harness.checkout,
      checkoutCommit: harness.checkoutCommit,
      cherryPickCommit: harness.cherryPickCommit,
      revertCommit: harness.revertCommit,
      createBranch: harness.createBranch,
      createTag: harness.createTag,
      deleteBranchRef: harness.deleteBranchRef,
      pushBranch: harness.pushBranch,
      pullBranch: harness.pullBranch,
      mergeBranch: harness.mergeBranch,
      rebaseBranch: harness.rebaseBranch,
      stashCreate: harness.stashCreate,
      stashList: harness.stashList,
      stashApply: harness.stashApply,
      stashDrop: harness.stashDrop,
    },
    server: { listWorktrees: harness.listWorktrees },
    dialogs: { confirm: harness.confirm },
    contextMenu: { show: harness.contextMenuShow },
  };
  return { readNativeApi: () => api, ensureNativeApi: () => api };
});
vi.mock("../../ui/toast", () => ({ toastManager: { add: harness.toastAdd } }));
vi.mock("~/hooks/useCopyToClipboard", () => ({
  copyTextToClipboard: clipboard.copy,
  useCopyToClipboard: () => ({ copyToClipboard: clipboard.copy, isCopied: false }),
}));

import { GitHistoryPanel } from "./GitHistoryPanel";
import { gitGraphLaneColor } from "./gitBranchColors";
import { GIT_HISTORY_SELECTION_STORAGE_KEY } from "./gitHistorySelection";
import { GIT_HISTORY_GROUP_BY_MERGE_STATE_STORAGE_KEY } from "./useGitHistoryBranchGrouping";
import { GIT_GRAPH_LANE_WIDTH, GIT_GRAPH_ROW_HEIGHT } from "./gitGraphLayout";
import { DEFAULT_TIMESTAMP_FORMAT } from "~/appSettings";
import { formatHistoryTimestamp } from "~/timestampFormat";

const commit: GitHistoryCommit = {
  sha: "a".repeat(40),
  shortSha: "aaaaaaa",
  parents: [],
  subject: "Add feature",
  authorName: "Ada",
  authorEmail: "ada@example.com",
  committedAt: "2025-01-02T03:04:05+02:00",
  refs: [
    { name: "feature/local", kind: "branch", checkedOut: false },
    { name: "origin/feature", kind: "remote", checkedOut: false },
  ],
};

const clients: QueryClient[] = [];

/** The branch scope button's text: the first walked branch and the "+N" for the rest. */
function branchScopeText(): string | null {
  return document.querySelector("[data-git-branch-scope]")?.textContent ?? null;
}

/** Opens the branch list from the header's scope button. */
async function openBranchList() {
  await page.getByRole("button", { name: "Filter branches" }).click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="group"][aria-label="Filter branches"]')).not.toBeNull(),
  );
}

/** A row of the open branch list. */
async function branchRow(name: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>(`[data-branch-checklist-item="${name}"]`);
    expect(element).not.toBeNull();
    return element!;
  });
}

/** Right-clicks a row of the open branch list, which opens the branch menu. */
async function rightClickBranchRow(name: string) {
  const row = await branchRow(name);
  row.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
  );
}

/** The names listed in the open branch list, in order. */
function listedBranchNames(): Array<string | null> {
  return Array.from(
    document.querySelectorAll(
      '[role="group"][aria-label="Filter branches"] [data-branch-checklist-item]',
    ),
  ).map((item) => item.getAttribute("data-branch-checklist-item"));
}

/** A promise a test resolves to release a mocked read at a chosen moment. */
function deferredVoid() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

interface BranchFixture {
  name: string;
  isRemote?: boolean;
  remoteName?: string;
  current?: boolean;
  isDefault?: boolean;
  lastCommitAt?: string;
  tipSha?: string;
  mergeState?: "merged" | "rebase-merged" | "squash-merged" | "unmerged" | "unknown";
}

/** Replaces the branch list the panel reads, before it mounts. */
function setBranches(branches: BranchFixture[], remoteNames: string[] = ["origin"]) {
  harness.listBranches.mockResolvedValue({
    branches: branches.map((entry) => ({
      name: entry.name,
      ...(entry.isRemote === true ? { isRemote: true } : {}),
      ...(entry.remoteName ? { remoteName: entry.remoteName } : {}),
      current: entry.current === true,
      isDefault: entry.isDefault === true,
      worktreePath: null,
      ...(entry.lastCommitAt ? { lastCommitAt: entry.lastCommitAt } : {}),
      ...(entry.tipSha ? { tipSha: entry.tipSha } : {}),
      ...(entry.mergeState ? { mergeState: entry.mergeState } : {}),
    })),
    isRepo: true,
    hasOriginRemote: true,
    remoteNames,
  });
}

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  client.setQueryData(serverQueryKeys.settings(), DEFAULT_SERVER_SETTINGS_VIEW);
  return render(
    <QueryClientProvider client={client}>
      {/* A grid wrapper stretches the panel to a real height, so the graph has the viewport
          geometry it has in the app (the promotion and row-count tests depend on it). */}
      <div style={{ display: "grid", height: 480 }}>
        <GitHistoryPanel activeCwd="/repo" primaryCwd="/repo" theme="light" />
      </div>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await page.viewport(1024, 800);
  // Skip the one-time settings migration so `useAppSettings` never reaches the server.
  localStorage.setItem("synara:server-settings-migrated:v1", "1");
  harness.listBranches.mockResolvedValue({
    branches: [{ name: "main", current: true, isDefault: true, worktreePath: null }],
    isRepo: true,
    hasOriginRemote: true,
    remoteNames: ["origin"],
  });
  harness.listCommitHistory.mockResolvedValue({ commits: [commit], hasMore: false });
  // The refinement is a badge read after the first paint; an empty answer draws nothing and
  // leaves every row with its ancestry badge.
  harness.refineBranchMergeStates.mockReset();
  harness.refineBranchMergeStates.mockResolvedValue({ entries: [] });
  harness.status.mockReset();
  harness.status.mockResolvedValue({
    branch: "main",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
    hasUpstream: true,
    upstreamBranch: "origin/main",
    aheadCount: 0,
    behindCount: 0,
    pr: null,
  });
  harness.workingTreeDiffStats.mockResolvedValue({ additions: 0, deletions: 0, fileCount: 0 });
  harness.githubRepository.mockResolvedValue({ repository: null, repositories: [] });
  harness.readCommitDiff.mockResolvedValue({
    commit,
    message: commit.subject,
    patch: "",
    truncated: false,
  });
  harness.checkoutRemoteBranch.mockResolvedValue({
    branch: "feature",
    created: true,
    updated: true,
  });
  harness.checkout.mockResolvedValue(undefined);
  harness.checkoutCommit.mockResolvedValue(undefined);
  harness.cherryPickCommit.mockResolvedValue({ commitSha: "b".repeat(40), subject: "picked" });
  harness.revertCommit.mockResolvedValue({ commitSha: "b".repeat(40), subject: "reverted" });
  harness.createBranch.mockResolvedValue(undefined);
  harness.createTag.mockResolvedValue({ ok: true });
  harness.deleteBranchRef.mockResolvedValue({ remoteName: null, requiresForce: false });
  harness.pushBranch.mockResolvedValue({ ok: true });
  harness.pullBranch.mockResolvedValue({
    status: "pulled",
    branch: "main",
    upstreamBranch: "origin/main",
  });
  harness.mergeBranch.mockResolvedValue({ ok: true });
  harness.rebaseBranch.mockResolvedValue({ ok: true });
  harness.stashCreate.mockReset();
  harness.stashCreate.mockResolvedValue({ message: "wip" });
  harness.stashList.mockReset();
  harness.stashList.mockResolvedValue({ stashes: [] });
  harness.stashApply.mockReset();
  harness.stashApply.mockResolvedValue({ status: "applied" });
  harness.stashDrop.mockReset();
  harness.stashDrop.mockResolvedValue(undefined);
  harness.confirm.mockResolvedValue(false);
  harness.contextMenuShow.mockReset();
  harness.contextMenuShow.mockResolvedValue(undefined);
  harness.listWorktrees.mockResolvedValue({ worktrees: [] });
  harness.toastAdd.mockReset();
  clipboard.copy.mockReset();
});

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  document.body.innerHTML = "";
  localStorage.removeItem("synara:server-settings-migrated:v1");
  localStorage.removeItem("synara:app-settings:v1");
  localStorage.removeItem(GIT_HISTORY_SELECTION_STORAGE_KEY);
  localStorage.removeItem(GIT_HISTORY_GROUP_BY_MERGE_STATE_STORAGE_KEY);
});

describe("GitHistoryPanel", () => {
  it("does not check out a remote branch when the confirmation is declined", async () => {
    harness.contextMenuShow.mockResolvedValue("checkout-branch");
    harness.confirm.mockResolvedValue(false);
    await mount();

    await page.getByTitle("Remote branch origin/feature").click({ button: "right" });

    await vi.waitFor(() => expect(harness.confirm).toHaveBeenCalledOnce());
    expect(harness.checkoutRemoteBranch).not.toHaveBeenCalled();
  });

  it("checks out the remote branch after confirmation", async () => {
    harness.contextMenuShow.mockResolvedValue("checkout-branch");
    harness.confirm.mockResolvedValue(true);
    await mount();

    await page.getByTitle("Remote branch origin/feature").click({ button: "right" });

    await vi.waitFor(() =>
      expect(harness.checkoutRemoteBranch).toHaveBeenCalledWith({
        cwd: "/repo",
        remoteBranch: "origin/feature",
      }),
    );
  });

  it("toggles the selected commit into the expanded detail layout", async () => {
    await mount();

    await page.getByTitle("Add feature").click();
    await expect.element(page.getByRole("button", { name: "Expand details" })).toBeVisible();
    await page.getByRole("button", { name: "Expand details" }).click();
    await expect.element(page.getByRole("button", { name: "Collapse details" })).toBeVisible();
  });

  it("runs the commit action chosen from the row context menu", async () => {
    harness.contextMenuShow.mockResolvedValue("cherry-pick");
    await mount();

    await page.getByTitle("Add feature").click({ button: "right" });

    await vi.waitFor(() =>
      expect(harness.cherryPickCommit).toHaveBeenCalledWith({ cwd: "/repo", sha: commit.sha }),
    );
  });

  it("groups the commit copy actions in one row and runs a child from it", async () => {
    harness.contextMenuShow.mockResolvedValue("copy-subject");
    await mount();

    await page.getByTitle("Add feature").click({ button: "right" });

    const items = await vi.waitFor(() => {
      const shown = harness.contextMenuShow.mock.calls.at(-1)?.[0] as
        | readonly MenuItemLike[]
        | undefined;
      expect(shown).toBeDefined();
      return shown!;
    });
    const copyRow = items.find((item) => item.id === "copy");
    expect(copyRow?.separatorBefore).toBe(true);
    expect(copyRow?.children?.map((child) => child.id)).toEqual(["copy-subject", "copy-sha"]);
    expect(copyRow?.children?.every((child) => child.separatorBefore !== true)).toBe(true);
    expect(items.some((item) => item.id === "copy-sha" || item.id === "copy-subject")).toBe(false);

    await vi.waitFor(() => expect(clipboard.copy).toHaveBeenCalledWith(commit.subject, undefined));
  });

  it("copies the commit subject from the detail actions submenu", async () => {
    await mount();

    await page.getByTitle("Add feature").click();
    await page.getByRole("button", { name: "Commit actions" }).click();
    await page.getByRole("menuitem", { name: "Copy", exact: true }).hover();
    const copySubject = page.getByRole("menuitem", { name: "Copy commit subject", exact: true });
    await expect.element(copySubject).toBeVisible();
    await copySubject.click();

    await vi.waitFor(() => expect(clipboard.copy).toHaveBeenCalledWith(commit.subject, undefined));
  });

  it("opens the delete dialog from a branch ref context menu", async () => {
    harness.contextMenuShow.mockResolvedValue("delete-branch");
    const screen = await mount();

    await page.getByTitle("Local branch feature/local").click({ button: "right" });

    await expect.element(page.getByRole("button", { name: "Delete" })).toBeVisible();
    expect(harness.deleteBranchRef).not.toHaveBeenCalled();
    // Unmount with the dialog still open: leaving the portal behind for afterEach's
    // body reset makes React remove nodes that are no longer its children.
    await screen.unmount();
  });

  it("keeps the commit subject readable next to the graph column", async () => {
    // The graph column is a fixed width now, so this is the guard that it did not eat the
    // row: a commit row must still show a readable subject at a normal pane width.
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: "1".repeat(40),
          subject: "Improve project cache warmup and staged orchestration review fixes",
          parents: ["2".repeat(40)],
          refs: [{ name: "feat/readable", kind: "branch", checkedOut: true }],
        },
        {
          ...commit,
          sha: "2".repeat(40),
          subject: "Second commit with a reasonably long subject line for measuring",
          parents: [],
          refs: [],
        },
      ],
      hasMore: false,
    });
    const screen = await mount();

    const row = page.getByTitle(
      "Improve project cache warmup and staged orchestration review fixes",
    );
    await expect.element(row).toBeVisible();
    const subject = Array.from(row.element().querySelectorAll("span")).find(
      (span) =>
        span.textContent === "Improve project cache warmup and staged orchestration review fixes",
    )!;
    // Assert it is actually laid out with room: the test fails if the column leaves the
    // subject zero width or one glyph.
    expect(subject).not.toBeUndefined();
    expect(subject.getBoundingClientRect().width).toBeGreaterThan(120);
    await screen.unmount();
  });

  it("fades the graph at the scroll edges instead of cutting the lanes", async () => {
    const screen = await mount();

    const scroller = document.querySelector<HTMLElement>("[data-git-history-scroll]")!;
    expect(getComputedStyle(scroller).maskImage).toContain("linear-gradient");
    await screen.unmount();
  });

  it("keeps every lane clear of the list's scrollbar and of its right edge", async () => {
    // Many lanes and enough rows to overflow: the vertical scrollbar is on screen, and a
    // pane-sized row used to run underneath it, chopping the right-hand lanes. The graph
    // column is a fixed, capped width now, and the svg ends flush with its last lane.
    const parentNames = Array.from({ length: 40 }, (_value, index) => `w${index}`);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: "1".repeat(40),
          subject: "wide tip",
          parents: parentNames.map((name) => name.padEnd(40, "x")),
          refs: [],
        },
        ...parentNames.map((name) => ({
          ...commit,
          sha: name.padEnd(40, "x"),
          subject: `leaf ${name}`,
          parents: [],
          refs: [],
        })),
        ...Array.from({ length: 40 }, (_value, index) => ({
          ...commit,
          sha: `f${index}`.padEnd(40, "x"),
          subject: `filler ${index}`,
          parents: [],
          refs: [],
        })),
      ],
      hasMore: false,
    });
    const screen = await mount();

    const row = page.getByTitle("wide tip");
    await expect.element(row).toBeVisible();
    const scroller = document.querySelector<HTMLElement>("[data-git-history-scroll]")!;
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);

    const svg = row.element().querySelector("svg")!;
    const scrollerRight = scroller.getBoundingClientRect().right;
    const scrollbarWidth = scroller.offsetWidth - scroller.clientWidth;
    const lastLaneX =
      svg.getBoundingClientRect().left + 39 * GIT_GRAPH_LANE_WIDTH + GIT_GRAPH_LANE_WIDTH;
    // Every lane, including the last, is left of where the scrollbar starts.
    expect(lastLaneX).toBeLessThanOrEqual(scrollerRight - scrollbarWidth);
    expect(svg.getBoundingClientRect().right).toBeLessThanOrEqual(scrollerRight);
    await screen.unmount();
  });

  it("lists every ref in the commit detail, without a +N summary", async () => {
    // Five refs on one commit: the row caps at two chips, the detail pane must not.
    const refs = [
      {
        name: "origin/synara/macos-drag-drop-permissions",
        kind: "remote" as const,
        checkedOut: false,
      },
      {
        name: "origin/synara/fix-worktree-branch-selection",
        kind: "remote" as const,
        checkedOut: false,
      },
      { name: "origin/main", kind: "remote" as const, checkedOut: false },
      { name: "origin/HEAD", kind: "remote" as const, checkedOut: false },
      { name: "v1.6.5", kind: "tag" as const, checkedOut: false },
    ];
    harness.listCommitHistory.mockResolvedValue({
      commits: [{ ...commit, refs }],
      hasMore: false,
    });
    const screen = await mount();

    await page.getByTitle(commit.subject).first().click();

    await vi.waitFor(() => {
      const chips = document.querySelectorAll('[data-git-ref-chip="true"]');
      if (chips.length < 4) throw new Error("waiting for the detail pane");
    });
    // origin/HEAD is not a branch and is never listed; the other four are.
    const labels = Array.from(document.querySelectorAll('[data-git-ref-chip="true"]')).map(
      (chip) => chip.textContent,
    );
    expect(labels.join(" ")).not.toContain("HEAD");
    expect(labels).toHaveLength(4);
    expect(document.body.textContent).not.toMatch(/\+\d+\s*(more|refs|others)/i);
    await screen.unmount();
  });

  it("draws every lane a wide row carries, with no cap", async () => {
    // Forty parents are all loaded, so each really needs a lane. The row draws all forty
    // columns: no clipping and no "simplified" banner.
    const parentNames = Array.from({ length: 40 }, (_value, index) => `q${index}`);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: "1".repeat(40),
          subject: "deep row",
          parents: parentNames.map((name) => name.padEnd(40, "x")),
          refs: [],
        },
        ...parentNames.map((name) => ({
          ...commit,
          sha: name.padEnd(40, "x"),
          subject: name,
          parents: [],
          refs: [],
        })),
      ],
      hasMore: false,
    });
    const screen = await mount();

    const row = page.getByTitle("deep row");
    await expect.element(row).toBeVisible();
    const svg = row.element().querySelector("svg");
    // The svg holds exactly the lanes; the row adds the gutter after it.
    expect(Number(svg?.getAttribute("width"))).toBe(40 * GIT_GRAPH_LANE_WIDTH);
    expect(row.element().querySelectorAll("path").length).toBe(40);
    expect(row.element().querySelector("circle")?.getAttribute("fill")).toContain(
      "var(--color-git-lane-",
    );
    await expect.element(page.getByText(/parallel branches/)).not.toBeInTheDocument();
    await screen.unmount();
  });

  it("walks the current branch and its upstream by default", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "feature/x" },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
      { name: "origin/feature/x", isRemote: true, remoteName: "origin" },
    ]);
    const screen = await mount();

    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["main", "origin/main"] }),
      ),
    );
    // The scope button names the first row and counts the rest. A local branch and its
    // same-named remotes are one row, so `main` is not counted twice.
    await vi.waitFor(() => expect(branchScopeText()).toBe("main"));
    await openBranchList();
    await expect.element(page.getByText("1 of 24 in the graph")).toBeVisible();
    await screen.unmount();
  });

  it("waits for the branch selection before the first history walk", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    harness.listCommitHistory.mockClear();
    const screen = await mount();

    await vi.waitFor(() => expect(harness.listCommitHistory).toHaveBeenCalled());
    // The all-refs fallback never runs: the first walk already uses the smart selection.
    expect(harness.listCommitHistory.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ refs: ["main", "origin/main"] }),
    );
    await screen.unmount();
  });

  it("toggles a branch into the walk from the branch list", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "feature/x" },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    const screen = await mount();

    await openBranchList();
    await page.getByRole("button", { name: "Toggle feature/x in the graph" }).click();

    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["feature/x", "main", "origin/main"] }),
      ),
    );
    await vi.waitFor(() => expect(branchScopeText()).toContain("+1"));
    await screen.unmount();
  });

  it("shows only one branch from a row's Only button", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "feature/x" },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    const screen = await mount();

    await openBranchList();
    // "Only" takes the row's trailing column while the pointer is on the row.
    await page.elementLocator(await branchRow("feature/x")).hover();
    await page.getByRole("button", { name: "Only", exact: true }).click();

    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["feature/x"] }),
      ),
    );
    await screen.unmount();
  });

  it("drops remote branches and remote refs when the switch turns off", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "feature/x" },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
      { name: "origin/topic", isRemote: true, remoteName: "origin" },
    ]);
    const screen = await mount();

    await openBranchList();
    // The paired `main` row and the remote-only row are both listed while the switch is on.
    await branchRow("main");
    await branchRow("origin/topic");
    await page.getByRole("switch", { name: "Show remote branches" }).click();

    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["main"], includeRemoteBranches: false }),
      ),
    );
    await branchRow("main");
    await vi.waitFor(() =>
      expect(document.querySelector('[data-branch-checklist-item="origin/topic"]')).toBeNull(),
    );
    await screen.unmount();
  });

  it("opens the branch menu from a list row and runs the row it returns", async () => {
    setBranches([{ name: "main", current: true, isDefault: true }, { name: "feature/x" }]);
    harness.contextMenuShow.mockResolvedValue("branch-show-only");
    const screen = await mount();

    await openBranchList();
    await rightClickBranchRow("feature/x");

    await vi.waitFor(() => {
      const ids = harness.contextMenuShow.mock.calls
        .at(-1)?.[0]
        ?.map((item: { id: string }) => item.id);
      // The selection rows are all present and in order.
      expect(ids).toContain("branch-show-only");
      expect(ids.indexOf("branch-show-only")).toBeLessThan(ids.indexOf("branch-hide-rest"));
      expect(ids.indexOf("branch-hide-rest")).toBeLessThan(ids.indexOf("branch-show-all"));
    });
    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["feature/x"] }),
      ),
    );
    await screen.unmount();
  });

  it("merges a local branch and its same-named remotes into one row", async () => {
    setBranches(
      [
        { name: "main", current: true, isDefault: true },
        { name: "origin/main", isRemote: true, remoteName: "origin" },
        { name: "fork/main", isRemote: true, remoteName: "fork" },
      ],
      ["origin", "fork"],
    );
    const screen = await mount();

    await openBranchList();
    // One row, labelled with the local name; the remote refs are not listed separately.
    expect(listedBranchNames()).toEqual(["main"]);
    const row = await branchRow("main");
    expect(row.textContent).toContain("main");
    expect(row.textContent).not.toContain("origin/");
    expect(row.textContent).not.toContain("fork/");
    // Selecting the row walks the local branch and both remotes, so remote-only commits stay.
    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["fork/main", "main", "origin/main"] }),
      ),
    );
    await expect.element(page.getByText("1 of 24 in the graph")).toBeVisible();
    await screen.unmount();
  });

  it("turns merge-state grouping off and keeps git's order below the pinned rows", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "feature/merged", mergeState: "merged" },
      { name: "feature/open", mergeState: "unmerged" },
    ]);
    const screen = await mount();

    await openBranchList();
    // Default: unmerged above merged, below the current/default row.
    expect(listedBranchNames()).toEqual(["main", "feature/open", "feature/merged"]);
    await page.getByRole("switch", { name: "Group by merge state" }).click();
    await vi.waitFor(() =>
      expect(listedBranchNames()).toEqual(["main", "feature/merged", "feature/open"]),
    );
    // The preference is global and persisted, not tied to the repository.
    expect(localStorage.getItem(GIT_HISTORY_GROUP_BY_MERGE_STATE_STORAGE_KEY)).toBe("false");
    await screen.unmount();
  });

  it("marks a branch junction with a dark centre in its dot", async () => {
    const mergeSha = "a".repeat(40);
    const leftSha = "b".repeat(40);
    const plainSha = "c".repeat(40);
    const rootSha = "d".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: mergeSha,
          subject: "merge tip",
          parents: [leftSha, plainSha],
          refs: [],
        },
        { ...commit, sha: leftSha, subject: "left root", parents: [], refs: [] },
        { ...commit, sha: plainSha, subject: "plain commit", parents: [rootSha], refs: [] },
        { ...commit, sha: rootSha, subject: "right root", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    const screen = await mount();

    const mergeDot = `[data-git-graph-dot="${mergeSha}"]`;
    await vi.waitFor(() => expect(document.querySelector(mergeDot)).not.toBeNull());
    expect(document.querySelector(`[data-git-graph-dot-center="${mergeSha}"]`)).not.toBeNull();
    const plainDot = `[data-git-graph-dot="${plainSha}"]`;
    await vi.waitFor(() => expect(document.querySelector(plainDot)).not.toBeNull());
    expect(document.querySelector(`[data-git-graph-dot-center="${plainSha}"]`)).toBeNull();
    await screen.unmount();
  });

  it("draws a dashed hint from a squash-merged branch to the commit that landed it", async () => {
    const squashSha = "a".repeat(40);
    const featureSha = "b".repeat(40);
    const rootSha = "c".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: squashSha,
          subject: "squash feature/x",
          parents: [rootSha],
          refs: [{ name: "main", kind: "branch", checkedOut: true }],
        },
        {
          ...commit,
          sha: featureSha,
          subject: "feature work",
          parents: [rootSha],
          refs: [{ name: "feature/x", kind: "branch" }],
        },
        { ...commit, sha: rootSha, subject: "root", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    setBranches([
      { name: "main", current: true, isDefault: true, mergeState: "merged" },
      // Phase one knows the row is outside the base at most; the landing commit comes from
      // the refinement, which is the only read that resolves it.
      { name: "feature/x", mergeState: "unmerged", tipSha: featureSha },
    ]);
    harness.refineBranchMergeStates.mockResolvedValue({
      entries: [{ ref: "feature/x", mergeState: "squash-merged", mergeTargetSha: squashSha }],
    });
    const screen = await mount();
    await vi.waitFor(() => expect(harness.refineBranchMergeStates).toHaveBeenCalled());

    await vi.waitFor(() => {
      const link = document.querySelector('[data-git-squash-link=""]');
      expect(link).not.toBeNull();
      expect(link?.getAttribute("stroke-dasharray")).toBe("3 4");
      expect(link?.getAttribute("d")).toContain(`M `);
      expect(document.querySelectorAll('[data-git-squash-link=""]')).toHaveLength(1);
    });
    await screen.unmount();
  });

  it("applies a refinement badge from the short ref names it sent", async () => {
    // The request names each ref the way the branch payload does (`feature/x`), and the
    // response echoes that name, so the panel can map a proof back to a row without the
    // server having to guess the full ref. A ref that fell into the tree check and came out
    // unmerged must leave a squash badge alone, not clear it.
    const featureSha = "b".repeat(40);
    const rootSha = "c".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: featureSha,
          subject: "feature work",
          parents: [rootSha],
          refs: [{ name: "feature/x", kind: "branch" }],
        },
        { ...commit, sha: rootSha, subject: "root", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    setBranches([
      { name: "main", current: true, isDefault: true, mergeState: "merged" },
      { name: "feature/x", mergeState: "unmerged", tipSha: featureSha },
    ]);
    harness.refineBranchMergeStates.mockResolvedValue({
      entries: [{ ref: "feature/x", mergeState: "rebase-merged" }],
    });

    const screen = await mount();
    // The refinement lands after the first paint; once it has, the list shows the upgraded
    // badge for the row the response named.
    await vi.waitFor(() =>
      expect(harness.refineBranchMergeStates).toHaveBeenCalledWith(
        expect.objectContaining({ includeSquashTargets: true }),
      ),
    );
    await openBranchList();
    const row = await branchRow("feature/x");
    await vi.waitFor(() => expect(row.textContent).toContain("Rebased"));
    await screen.unmount();
  });

  it("keeps the graph and its scroll position when the refinement resolves", async () => {
    const mainSha = "1".repeat(40);
    const featureSha = "2".repeat(40);
    const squashSha = "3".repeat(40);
    const rootSha = "4".repeat(40);
    const commits = [
      {
        ...commit,
        sha: featureSha,
        subject: "feature work",
        parents: [rootSha],
        refs: [{ name: "feature/x", kind: "branch" as const, checkedOut: false }],
      },
      { ...commit, sha: squashSha, subject: "squash feature/x", parents: [rootSha], refs: [] },
      {
        ...commit,
        sha: mainSha,
        subject: "main",
        parents: [rootSha],
        refs: [{ name: "main", kind: "branch" as const, checkedOut: true }],
      },
      ...Array.from({ length: 30 }, (_value, index) => ({
        ...commit,
        sha: String(index).padStart(4, "0").repeat(10),
        subject: `older ${String(index)}`,
        parents:
          index === 0
            ? [rootSha]
            : [
                String(index - 1)
                  .padStart(4, "0")
                  .repeat(10),
              ],
      })),
      { ...commit, sha: rootSha, subject: "root", parents: [] },
    ];
    harness.listCommitHistory.mockResolvedValue({ commits, hasMore: false });
    // Phase one knows only the ancestry: both topic branches have commits outside the base,
    // which is what the selection reads.
    setBranches([
      // Each row reports its tip, which is what the refinement request names.
      { name: "main", current: true, isDefault: true, mergeState: "merged", tipSha: mainSha },
      { name: "feature/x", mergeState: "unmerged", tipSha: featureSha },
      { name: "feature/y", mergeState: "unmerged", tipSha: "5".repeat(40) },
    ]);
    // The refinement resolves only after the graph has painted, proving both branches merged.
    const refinement = deferredVoid();
    harness.refineBranchMergeStates.mockImplementation(async () => {
      await refinement.promise;
      return {
        entries: [
          { ref: "feature/x", mergeState: "squash-merged", mergeTargetSha: squashSha },
          { ref: "feature/y", mergeState: "rebase-merged" },
        ],
      };
    });

    const screen = await mount();
    await vi.waitFor(() =>
      expect(document.querySelector(`[data-git-graph-dot="${mainSha}"]`)).not.toBeNull(),
    );
    const dotsBefore = Array.from(document.querySelectorAll("[data-git-graph-dot]")).map((dot) =>
      dot.getAttribute("data-git-graph-dot"),
    );
    const scroller = document.querySelector<HTMLElement>("[data-git-history-scroll]")!;
    scroller.scrollTop = 120;
    scroller.dispatchEvent(new Event("scroll"));
    const scrollBefore = scroller.scrollTop;
    expect(dotsBefore.length).toBeGreaterThan(2);

    refinement.resolve();
    // The refinement changes the badges, so wait until one of them has landed.
    await vi.waitFor(() => {
      expect(document.querySelector('[data-git-squash-link=""]')).not.toBeNull();
    });

    // Same rows in the same order, and the reader's position is untouched: a refinement that
    // reordered or reselected rows would re-walk the graph and move both. The virtualizer's
    // overscan re-measures after the badge re-render and can render a few more rows past the
    // visible window, so the shared prefix is what proves the order; a row that moved would
    // break it at the row that moved.
    const dotsAfter = Array.from(document.querySelectorAll("[data-git-graph-dot]")).map((dot) =>
      dot.getAttribute("data-git-graph-dot"),
    );
    expect(dotsAfter).toHaveLength(Math.max(dotsBefore.length, dotsAfter.length));
    expect(dotsAfter.slice(0, dotsBefore.length)).toEqual(dotsBefore);
    expect(scroller.scrollTop).toBe(scrollBefore);
    await screen.unmount();
  });

  it("draws no squash hint for a merged branch without a landing commit", async () => {
    const squashSha = "a".repeat(40);
    const featureSha = "b".repeat(40);
    const rootSha = "c".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: squashSha,
          subject: "squash feature/x",
          parents: [rootSha],
          refs: [{ name: "main", kind: "branch", checkedOut: true }],
        },
        {
          ...commit,
          sha: featureSha,
          subject: "feature work",
          parents: [rootSha],
          refs: [{ name: "feature/x", kind: "branch" }],
        },
        { ...commit, sha: rootSha, subject: "root", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    setBranches([
      { name: "main", current: true, isDefault: true, mergeState: "merged" },
      { name: "feature/x", mergeState: "unmerged" },
    ]);
    const screen = await mount();

    await vi.waitFor(() =>
      expect(document.querySelector(`[data-git-graph-dot="${featureSha}"]`)).not.toBeNull(),
    );
    expect(document.querySelector('[data-git-squash-link=""]')).toBeNull();
    await screen.unmount();
  });

  it("keeps a one-parent tip plain when it joins an existing lane", async () => {
    const qSha = "a".repeat(40);
    const pSha = "b".repeat(40);
    const rSha = "c".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        { ...commit, sha: pSha, subject: "first tip", parents: [qSha], refs: [] },
        { ...commit, sha: rSha, subject: "second tip", parents: [qSha], refs: [] },
        { ...commit, sha: qSha, subject: "shared parent", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    const screen = await mount();

    for (const sha of [pSha, rSha]) {
      const dot = `[data-git-graph-dot="${sha}"]`;
      await vi.waitFor(() => expect(document.querySelector(dot)).not.toBeNull());
      expect(document.querySelector(`[data-git-graph-dot-center="${sha}"]`)).toBeNull();
    }
    // The shared parent is a fork (two children), so it is a junction and gets the centre.
    await vi.waitFor(() =>
      expect(document.querySelector(`[data-git-graph-dot-center="${qSha}"]`)).not.toBeNull(),
    );
    await screen.unmount();
  });

  it("keeps the first parent edge on the commit's colour across a lane handoff", async () => {
    const aSha = "a".repeat(40);
    const bSha = "b".repeat(40);
    const cSha = "c".repeat(40);
    const dSha = "d".repeat(40);
    const eSha = "e".repeat(40);
    const fSha = "f".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        { ...commit, sha: aSha, subject: "tip", parents: [bSha], refs: [] },
        { ...commit, sha: bSha, subject: "branch", parents: [cSha, dSha], refs: [] },
        { ...commit, sha: dSha, subject: "side", parents: [cSha], refs: [] },
        { ...commit, sha: cSha, subject: "join", parents: [eSha], refs: [] },
        { ...commit, sha: eSha, subject: "middle", parents: [fSha], refs: [] },
        { ...commit, sha: fSha, subject: "root", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    const screen = await mount();

    const dDot = `[data-git-graph-dot="${dSha}"]`;
    await vi.waitFor(() => expect(document.querySelector(dDot)).not.toBeNull());
    // `d` sits on lane 1 (colour 1); its first parent `c` already waits on lane 0 (colour 0),
    // so the edge down to it must keep `d`'s own colour, not the waiting lane's.
    const parentEdge = document
      .querySelector(dDot)
      ?.closest("button")
      ?.querySelector('[data-git-parent-edge="0"]');
    expect(parentEdge?.getAttribute("stroke")).toBe(gitGraphLaneColor(1));
    expect(parentEdge?.getAttribute("stroke")).not.toBe(gitGraphLaneColor(0));
    await screen.unmount();
  });

  it("marks a lane handoff into the dot column as a junction", async () => {
    const dSha = "d".repeat(40);
    const eSha = "e".repeat(40);
    const fSha = "f".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        { ...commit, sha: dSha, subject: "merge", parents: [eSha, fSha], refs: [] },
        { ...commit, sha: eSha, subject: "first parent", parents: [], refs: [] },
        { ...commit, sha: fSha, subject: "second parent", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    const screen = await mount();

    // `e` is neither a merge nor a fork: the `f` lane shifts into the column `e` vacates.
    const eDot = `[data-git-graph-dot="${eSha}"]`;
    await vi.waitFor(() => expect(document.querySelector(eDot)).not.toBeNull());
    expect(document.querySelector(`[data-git-graph-dot-center="${eSha}"]`)).not.toBeNull();
    await screen.unmount();
  });

  it("uses the light theme background for the junction centre", async () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    root.classList.remove("dark");
    const mergeSha = "a".repeat(40);
    const leftSha = "b".repeat(40);
    const rightSha = "c".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: mergeSha,
          subject: "merge tip",
          parents: [leftSha, rightSha],
          refs: [],
        },
        { ...commit, sha: leftSha, subject: "left root", parents: [], refs: [] },
        { ...commit, sha: rightSha, subject: "right root", parents: [], refs: [] },
      ],
      hasMore: false,
    });
    const screen = await mount();

    const center = `[data-git-graph-dot-center="${mergeSha}"]`;
    await vi.waitFor(() => expect(document.querySelector(center)).not.toBeNull());
    const centerElement = document.querySelector<SVGCircleElement>(center)!;
    expect(getComputedStyle(centerElement).fill).toBe("rgb(252, 252, 252)");
    root.classList.add("dark");
    expect(getComputedStyle(centerElement).fill).toBe("rgb(14, 14, 14)");
    root.classList.remove("dark");
    if (wasDark) root.classList.add("dark");
    await screen.unmount();
  });

  it("pushes and pulls the current branch from its row's context menu", async () => {
    harness.listBranches.mockResolvedValue({
      branches: [
        {
          name: "main",
          current: true,
          isDefault: true,
          worktreePath: null,
          upstreamRemote: "origin",
        },
      ],
      isRepo: true,
      hasOriginRemote: true,
      remoteNames: ["origin"],
    });
    harness.contextMenuShow.mockResolvedValue("branch-pull");
    const screen = await mount();

    await openBranchList();
    await rightClickBranchRow("main");

    const ids = await vi.waitFor(() => {
      const items = harness.contextMenuShow.mock.calls.at(-1)?.[0] as
        | readonly MenuItemLike[]
        | undefined;
      expect(items).toBeDefined();
      return contextMenuIds(items!);
    });
    expect(ids.indexOf("branch-pull")).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf("branch-pull")).toBeLessThan(ids.indexOf("branch-push"));
    expect(ids.indexOf("branch-push")).toBeLessThan(ids.indexOf("branch-show-only"));

    // Same dialog the commit row's ref menu opens for the same branch and command.
    await expect.element(page.getByText("Pull branch", { exact: true })).toBeVisible();
    await expect.element(page.getByText("git pull origin main")).toBeVisible();
    await page.getByRole("button", { name: "Pull" }).click();

    await vi.waitFor(() =>
      expect(harness.pullBranch).toHaveBeenCalledWith({
        cwd: "/repo",
        remote: "origin",
        branch: "main",
        rebase: false,
      }),
    );
    await screen.unmount();
  });

  it("hides pull on a row that is not the current branch, and still runs its push", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "feature/x" },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    harness.contextMenuShow.mockResolvedValue("branch-push");
    const screen = await mount();

    await openBranchList();
    await rightClickBranchRow("feature/x");

    const ids = await vi.waitFor(() => {
      const items = harness.contextMenuShow.mock.calls.at(-1)?.[0] as
        | readonly MenuItemLike[]
        | undefined;
      expect(items).toBeDefined();
      return contextMenuIds(items!);
    });
    // Pull only runs on the current branch; push opens for any local branch, as in the
    // commit row's ref menu. The selection rows stay.
    expect(ids).toEqual(["branch-push", "branch-show-only", "branch-hide-rest", "branch-show-all"]);

    // The row must do what it says: choosing it opens the push dialog for that branch.
    await expect.element(page.getByText("Push branch", { exact: true })).toBeVisible();
    await screen.unmount();
  });

  it("offers neither push nor pull on a remote row", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "origin/feature/x", isRemote: true, remoteName: "origin" },
    ]);
    harness.contextMenuShow.mockResolvedValue(undefined);
    const screen = await mount();

    await openBranchList();
    await rightClickBranchRow("origin/feature/x");

    const ids = await vi.waitFor(() => {
      const items = harness.contextMenuShow.mock.calls.at(-1)?.[0] as
        | readonly MenuItemLike[]
        | undefined;
      expect(items).toBeDefined();
      return contextMenuIds(items!);
    });
    // A remote ref is not something this checkout pushes; only the selection rows apply.
    expect(ids).toEqual(["branch-show-only", "branch-hide-rest", "branch-show-all"]);
    await screen.unmount();
  });

  it("drops the least relevant branch over the budget and says so on its row", async () => {
    const added = Array.from({ length: 24 }, (_value, index) => `a${index + 1}`);
    setBranches([
      { name: "main", current: true, isDefault: true },
      ...added.map((name) => ({ name })),
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    const screen = await mount();

    await openBranchList();
    // The default selects the `main` row (which walks `origin/main` too); a1..a23 fill the
    // budget of 24 rows.
    for (const name of added.slice(0, 23)) {
      await page.getByRole("button", { name: `Toggle ${name} in the graph` }).click();
    }
    await expect
      .element(page.getByRole("button", { name: "Toggle a23 in the graph" }))
      .toHaveAttribute("aria-pressed", "true");

    // The 25th add drops a23, the least relevant already-selected row.
    await page.getByRole("button", { name: "Toggle a24 in the graph" }).click();

    await vi.waitFor(async () =>
      expect((await branchRow("a23")).textContent).toContain("removed · max 24"),
    );
    await expect
      .element(page.getByRole("button", { name: "Toggle a24 in the graph" }))
      .toHaveAttribute("aria-pressed", "true");
    await screen.unmount();
  });

  it("resets the branch list to the smart selection and disables the button", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "feature/x" },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    const screen = await mount();

    await openBranchList();
    const reset = page.getByRole("button", { name: "Reset" });
    // The default is already the smart selection, so there is nothing to undo.
    await expect.element(reset).toBeDisabled();

    await page.getByRole("button", { name: "Toggle feature/x in the graph" }).click();
    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["feature/x", "main", "origin/main"] }),
      ),
    );
    await expect.element(reset).not.toBeDisabled();

    await reset.click();
    // The earlier key for the smart selection is still cached, so the pane reuses it
    // instead of refetching; assert the rows and the count, which are what the reader sees.
    await expect
      .element(page.getByRole("button", { name: "Toggle feature/x in the graph" }))
      .toHaveAttribute("aria-pressed", "false");
    await expect.element(page.getByText("1 of 24 in the graph")).toBeVisible();
    await expect.element(reset).toBeDisabled();
    await screen.unmount();
  });

  it("gives a branch row the same colour as its line in the graph", async () => {
    // Two unselected branches sit before feature/x in candidate order, so a row coloured by
    // candidate position would hand feature/x a different hue than the lane it draws.
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "aa" },
      { name: "bb" },
      { name: "feature/x" },
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    const base = "3".repeat(40);
    const featureSha = "2".repeat(40);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: "1".repeat(40),
          shortSha: "1111111",
          parents: [base],
          subject: "Main tip",
          refs: [
            { name: "main", kind: "branch", checkedOut: true },
            { name: "origin/main", kind: "remote", checkedOut: false },
          ],
        },
        {
          ...commit,
          sha: featureSha,
          shortSha: "2222222",
          parents: [base],
          subject: "Feature tip",
          refs: [{ name: "feature/x", kind: "branch", checkedOut: false }],
        },
        {
          ...commit,
          sha: base,
          shortSha: "3333333",
          parents: [],
          subject: "Shared base",
          refs: [],
        },
      ],
      hasMore: false,
    });
    const screen = await mount();

    await openBranchList();
    await page.getByRole("button", { name: "Toggle feature/x in the graph" }).click();
    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({
          refs: ["feature/x", "main", "origin/main"],
        }),
      ),
    );

    const row = await branchRow("feature/x");
    const ring = row.querySelector<HTMLElement>("[data-branch-ring]")!;
    const graphDot = await vi.waitFor(() => {
      const dot = document.querySelector<SVGCircleElement>(`[data-git-graph-dot="${featureSha}"]`);
      expect(dot).not.toBeNull();
      return dot!;
    });
    // The checkbox's inner square paints the branch colour. The ring names the palette
    // variable and the lane resolves it, so compare the resolved values instead of strings.
    const ringColor = ring.style.boxShadow.split("px ").at(-1);
    const probe = document.createElement("span");
    probe.style.color = ringColor!;
    document.body.appendChild(probe);
    expect(getComputedStyle(probe).color).toBe(getComputedStyle(graphDot).fill);
    probe.remove();
    await screen.unmount();
  });

  it("keeps the graph scroll position when the branch selection changes", async () => {
    setBranches([{ name: "main", current: true, isDefault: true }, { name: "feature/x" }]);
    const many = Array.from({ length: 60 }, (_value, index) => ({
      ...commit,
      sha: `${index}`.padStart(40, "0"),
      shortSha: `${index}`.padStart(7, "0"),
      parents: index === 59 ? [] : [`${index + 1}`.padStart(40, "0")],
      subject: `Commit ${index}`,
      refs: index === 0 ? [{ name: "main", kind: "branch" as const, checkedOut: true }] : [],
    }));
    harness.listCommitHistory.mockResolvedValue({ commits: many, hasMore: false });
    const screen = await mount();

    const scroller = document.querySelector<HTMLElement>("[data-git-history-scroll]")!;
    await vi.waitFor(() =>
      expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight * 2),
    );
    scroller.scrollTop = 20 * GIT_GRAPH_ROW_HEIGHT;
    scroller.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(scroller.scrollTop).toBe(20 * GIT_GRAPH_ROW_HEIGHT));

    await openBranchList();
    await page.getByRole("button", { name: "Toggle feature/x in the graph" }).click();

    // The new walk keeps the previous pages rendered while it loads, so the list never
    // collapses and the reader is not thrown back to the newest commit.
    await expect
      .element(page.getByRole("button", { name: "Toggle feature/x in the graph" }))
      .toHaveAttribute("aria-pressed", "true");
    await vi.waitFor(() =>
      expect(harness.listCommitHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ refs: ["feature/x", "main"] }),
      ),
    );
    expect(scroller.scrollTop).toBe(20 * GIT_GRAPH_ROW_HEIGHT);
    await screen.unmount();
  });

  it("keeps the branch scope label stable while the graph scrolls", async () => {
    // Naming the scope by what is on screen would move the header under the pointer while
    // scrolling; it names the walked selection instead.
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "a1" },
      { name: "zzz" },
    ]);
    const commits = Array.from({ length: 40 }, (_value, index) => ({
      ...commit,
      sha: `${index}`.padStart(40, "0"),
      shortSha: `${index}`.padStart(7, "0"),
      parents: [],
      subject: `Commit ${index}`,
      refs:
        index === 0
          ? [{ name: "zzz", kind: "branch" as const, checkedOut: false }]
          : index === 30
            ? [{ name: "a1", kind: "branch" as const, checkedOut: false }]
            : [],
    }));
    harness.listCommitHistory.mockResolvedValue({ commits, hasMore: false });
    const screen = await mount();

    await vi.waitFor(() => expect(branchScopeText()).toBe("main"));

    const scroller = document.querySelector<HTMLElement>("[data-git-history-scroll]")!;
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(branchScopeText()).toBe("main");
    await screen.unmount();
  });

  it("keeps the header to one row and lists every branch in the branch list", async () => {
    // 26 refs, but 25 rows: `main` and `origin/main` share theirs. The header never grows a
    // chip row; the branch list is the vertical, scrolling list of every row.
    setBranches([
      { name: "main", current: true, isDefault: true },
      ...Array.from({ length: 24 }, (_value, index) => ({
        name: `branch-${String(index).padStart(2, "0")}`,
      })),
      { name: "origin/main", isRemote: true, remoteName: "origin" },
    ]);
    const screen = await mount();

    const scope = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-git-branch-scope]");
      expect(element).not.toBeNull();
      return element!;
    });
    const header = scope.parentElement!;
    expect(header.getBoundingClientRect().height).toBeLessThan(2 * GIT_GRAPH_ROW_HEIGHT);
    await openBranchList();
    const checklist = document.querySelector('[role="group"][aria-label="Filter branches"]')!;
    expect(checklist.querySelectorAll("[data-branch-checklist-item]").length).toBe(25);
    await screen.unmount();
  });

  it("lists unmerged branches first and labels each merge state", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true, mergeState: "merged" },
      { name: "done", mergeState: "merged" },
      { name: "rebased", mergeState: "rebase-merged" },
      { name: "squashed", mergeState: "squash-merged" },
      { name: "waiting", mergeState: "unmerged" },
      { name: "unread", mergeState: "unknown" },
    ]);
    const screen = await mount();

    await openBranchList();

    // Current first, then unmerged, then the state that could not be read, then merged,
    // rebased, and squashed branches in git's order.
    expect(listedBranchNames()).toEqual([
      "main",
      "waiting",
      "unread",
      "done",
      "rebased",
      "squashed",
    ]);
    expect((await branchRow("waiting")).textContent).toContain("Unmerged");
    expect((await branchRow("rebased")).textContent).toContain("Rebased");
    expect((await branchRow("squashed")).textContent).toContain("Squashed");
    expect((await branchRow("done")).textContent).toContain("Merged");
    // The default branch is the baseline, so it carries no status word of its own.
    expect((await branchRow("main")).textContent).not.toContain("Merged");

    await screen.unmount();
  });

  it("filters the branch-list rows without touching the selection or the walk", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "alpha" },
      { name: "beta" },
      { name: "gamma" },
    ]);
    const screen = await mount();
    await vi.waitFor(() => expect(harness.listCommitHistory).toHaveBeenCalled());
    const walksBeforeFilter = harness.listCommitHistory.mock.calls.length;

    await openBranchList();
    expect(listedBranchNames()).toHaveLength(4);

    // Case-insensitive substring: "ALPH" still keeps alpha.
    await page.getByLabelText("Filter branches by name").fill("ALPH");
    expect(listedBranchNames()).toEqual(["alpha"]);

    // Filtering is local view state: the selection and the graph walk are untouched.
    expect(harness.listCommitHistory.mock.calls.length).toBe(walksBeforeFilter);
    const rowToggle = (name: string) =>
      document.querySelector(`[data-branch-checklist-item="${name}"] button[aria-pressed]`);
    await vi.waitFor(() => expect(rowToggle("alpha")).not.toBeNull());
    expect(rowToggle("alpha")!.getAttribute("aria-pressed")).toBe("false");
    // main is selected but hidden by the filter: filtering only hides rows.
    expect(rowToggle("main")).toBeNull();
    expect(branchScopeText()).toBe("main");
    const selectedInGraph = harness.listCommitHistory.mock.calls.at(-1)![0] as {
      refs: readonly string[];
    };
    expect(selectedInGraph.refs).toContain("main");

    await screen.unmount();
  });

  it("restores every branch-list row when the search is cleared", async () => {
    setBranches([
      { name: "main", current: true, isDefault: true },
      { name: "alpha" },
      { name: "beta" },
    ]);
    const screen = await mount();

    await openBranchList();
    const search = page.getByLabelText("Filter branches by name");

    await search.fill("beta");
    expect(listedBranchNames()).toEqual(["beta"]);

    await search.fill("");
    expect(listedBranchNames()).toEqual(["main", "alpha", "beta"]);
    await screen.unmount();
  });

  it("labels each day once and draws the lanes straight through the label", async () => {
    const today = new Date();
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          sha: "1".repeat(40),
          parents: ["2".repeat(40)],
          subject: "fix(web): newest (#12)",
          committedAt: today.toISOString(),
          refs: [{ name: "main", kind: "branch", checkedOut: true }],
        },
        {
          ...commit,
          sha: "2".repeat(40),
          parents: ["3".repeat(40)],
          subject: "Same day",
          committedAt: today.toISOString(),
          refs: [],
        },
        {
          ...commit,
          sha: "3".repeat(40),
          parents: [],
          subject: "Older",
          committedAt: yesterday.toISOString(),
          refs: [],
        },
      ],
      hasMore: false,
    });
    const screen = await mount();

    await vi.waitFor(() =>
      expect(
        Array.from(document.querySelectorAll("[data-git-day-header]")).map((header) =>
          header.getAttribute("data-git-day-header"),
        ),
      ).toEqual(["Today", "Yesterday"]),
    );
    // The first label has nothing above it; the second carries the lane down to "Older".
    const [first, second] = Array.from(document.querySelectorAll("[data-git-day-header]"));
    expect(first!.querySelectorAll("path").length).toBe(0);
    expect(second!.querySelectorAll("path").length).toBe(1);
    // The prefix and the pull-request number step back; the subject words stay in full.
    const row = page.getByTitle("fix(web): newest (#12)");
    await expect.element(row).toHaveTextContent("fix(web): newest #12");
    await screen.unmount();
  });

  it("shows staged and unstaged work as one row and switches scope in its detail", async () => {
    harness.workingTreeDiffStats.mockResolvedValue({ additions: 2, deletions: 1, fileCount: 1 });
    harness.listCommitHistory.mockResolvedValue({
      commits: [{ ...commit, refs: [{ name: "main", kind: "branch", checkedOut: true }] }],
      hasMore: false,
    });
    const screen = await mount();

    const row = page.getByTitle("Uncommitted changes", { exact: true });
    await expect.element(row).toHaveTextContent("1 staged · 1 unstaged");
    // The checked-out commit is the next row, so a dashed line joins the two.
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-git-working-tree-link]").length).toBeGreaterThan(0),
    );

    await row.click();
    const unstaged = page.getByRole("radio", { name: "Unstaged changes", exact: true });
    const staged = page.getByRole("radio", { name: "Staged changes", exact: true });
    // Unstaged work is what a reader usually opens first, so the detail starts there.
    await expect.element(unstaged).toHaveAttribute("aria-checked", "true");
    await staged.click();
    await expect.element(staged).toHaveAttribute("aria-checked", "true");
    await expect.element(unstaged).toHaveAttribute("aria-checked", "false");
    await screen.unmount();
  });

  it("keeps the working-tree dashed link through stash rows", async () => {
    harness.workingTreeDiffStats.mockResolvedValue({ additions: 2, deletions: 1, fileCount: 1 });
    harness.stashList.mockResolvedValue({
      stashes: [
        {
          stashRef: "stash@{0}",
          message: "wip",
          sha: "e".repeat(40),
          createdAt: new Date().toISOString(),
        },
      ],
    });
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        {
          ...commit,
          refs: [
            { name: "HEAD", kind: "head", checkedOut: false },
            { name: "main", kind: "branch", checkedOut: true },
          ],
        },
      ],
      hasMore: false,
    });
    const screen = await mount();

    await expect.element(page.getByTitle("stash@{0}: wip")).toBeVisible();
    // One continuous path over the whole list, not a segment per row: the dash phase and
    // the stash icon cannot cut it.
    const link = document.querySelector<SVGPathElement>("[data-git-working-tree-link]");
    expect(link).not.toBeNull();
    expect(document.querySelectorAll("[data-git-working-tree-link]").length).toBe(1);
    // Measure the rendered geometry instead of recomputing the overlay's constants, so a
    // padding or inset mismatch between the rows and the overlay fails here.
    await vi.waitFor(() => {
      const overlay = link!.ownerSVGElement;
      const workingDot = document.querySelector<SVGCircleElement>("[data-git-working-tree-dot]");
      const headDot = document.querySelector<SVGCircleElement>(
        `[data-git-graph-dot="${commit.sha}"]`,
      );
      expect(overlay).not.toBeNull();
      expect(workingDot).not.toBeNull();
      expect(headDot).not.toBeNull();

      const overlayRect = overlay!.getBoundingClientRect();
      const workingRect = workingDot!.getBoundingClientRect();
      const headRect = headDot!.getBoundingClientRect();
      const workingRadius = Number(workingDot!.getAttribute("r"));
      const headRadius = Number(headDot!.getAttribute("r"));
      const x = workingRect.left + workingRect.width / 2 - overlayRect.left;
      const startY = workingRect.top + workingRect.height / 2 - overlayRect.top + workingRadius;
      const endY = headRect.top + headRect.height / 2 - overlayRect.top - headRadius;

      const numbers = (link!.getAttribute("d") ?? "").match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      expect(numbers).toHaveLength(4);
      const [lineX, lineStartY, lineEndX, lineEndY] = numbers;
      const headX = headRect.left + headRect.width / 2 - overlayRect.left;
      expect(Math.abs(headX - x)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(lineX! - x)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(lineEndX! - x)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(lineStartY! - startY)).toBeLessThanOrEqual(0.75);
      expect(Math.abs(lineEndY! - endY)).toBeLessThanOrEqual(0.75);
    });
    await screen.unmount();
  });

  it("opens commit search from the header and clears it on Escape", async () => {
    harness.listCommitHistory.mockResolvedValue({
      commits: [
        { ...commit, sha: "1".repeat(40), subject: "Alpha change", refs: [] },
        { ...commit, sha: "2".repeat(40), subject: "Beta change", refs: [] },
      ],
      hasMore: false,
    });
    const screen = await mount();

    await expect
      .element(page.getByRole("textbox", { name: "Filter commits" }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Filter commits" }).click();
    const field = page.getByRole("textbox", { name: "Filter commits" });
    await field.fill("beta");
    await expect.element(page.getByTitle("Alpha change")).not.toBeInTheDocument();
    await expect.element(page.getByTitle("Beta change")).toBeVisible();

    await field.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    await expect.element(page.getByTitle("Alpha change")).toBeVisible();
    await screen.unmount();
  });

  it("shows the tip date of a branch in the commit rows' compact form, nothing without one", async () => {
    // Far back enough that the compact label is a calendar date in every reader's time zone.
    const oldTip = "2021-03-04T05:06:07Z";
    setBranches([
      { name: "main", current: true, isDefault: true, lastCommitAt: oldTip },
      { name: "undated" },
    ]);
    const screen = await mount();

    await page.getByRole("button", { name: "Filter branches" }).click();
    const date = document.querySelector<HTMLElement>('[data-branch-date="main"]');
    expect(date).not.toBeNull();
    expect(date!.textContent).toBe(
      formatHistoryTimestamp(oldTip, DEFAULT_TIMESTAMP_FORMAT, new Date()),
    );
    expect(document.querySelector('[data-branch-date="undated"]')).toBeNull();
    await screen.unmount();
  });

  it("shows the short remote name on the chip and the full ref on hover", async () => {
    const screen = await mount();

    const chip = page.getByTitle("Remote branch origin/feature");
    await expect.element(chip).toBeVisible();
    await expect.element(chip).toHaveTextContent("feature");
    expect(chip.element().textContent).not.toContain("origin/");
    await screen.unmount();
  });

  it("stashes the staged changes from the working-tree row with the typed title", async () => {
    harness.workingTreeDiffStats.mockResolvedValue({ additions: 1, deletions: 0, fileCount: 1 });
    harness.contextMenuShow.mockResolvedValue("stash-staged");
    const screen = await mount();

    await page.getByTitle("Uncommitted changes", { exact: true }).click({ button: "right" });

    const ids = contextMenuIds(
      harness.contextMenuShow.mock.calls.at(-1)![0] as readonly MenuItemLike[],
    );
    // One row holds both scopes, so its menu offers a stash for each one that has files.
    expect(ids).toEqual(["stash-unstaged", "stash-staged"]);

    await expect.element(page.getByText("Stash staged changes", { exact: true })).toBeVisible();
    await page.getByLabelText("Stash title").fill("before the refactor");
    await page.getByRole("button", { name: "Stash" }).click();

    await vi.waitFor(() =>
      expect(harness.stashCreate).toHaveBeenCalledWith({
        cwd: "/repo",
        message: "before the refactor",
        scope: "staged",
        includeUnstaged: false,
      }),
    );
    await screen.unmount();
  });

  it("stashes the unstaged changes from the working-tree row without the staged scope", async () => {
    harness.workingTreeDiffStats.mockImplementation(async (input: { scope: string }) =>
      input.scope === "unstaged"
        ? { additions: 1, deletions: 0, fileCount: 1 }
        : { additions: 0, deletions: 0, fileCount: 0 },
    );
    harness.contextMenuShow.mockResolvedValue("stash-unstaged");
    const screen = await mount();

    await page.getByTitle("Uncommitted changes", { exact: true }).click({ button: "right" });

    const ids = contextMenuIds(
      harness.contextMenuShow.mock.calls.at(-1)![0] as readonly MenuItemLike[],
    );
    // No staged files, so the row offers only the unstaged stash.
    expect(ids).toEqual(["stash-unstaged"]);

    await expect.element(page.getByText("Stash unstaged changes", { exact: true })).toBeVisible();
    await page.getByLabelText("Stash title").fill("scratch edits");
    await page.getByRole("button", { name: "Stash" }).click();

    await vi.waitFor(() =>
      expect(harness.stashCreate).toHaveBeenCalledWith({
        cwd: "/repo",
        message: "scratch edits",
        scope: "unstaged",
        includeStaged: false,
      }),
    );
    await screen.unmount();
  });

  it("lists stashes and runs pop and delete from their context menu", async () => {
    harness.stashList.mockResolvedValue({
      stashes: [
        {
          stashRef: "stash@{0}",
          message: "On main: wip one",
          sha: "c".repeat(40),
          createdAt: "2026-11-26T10:00:00Z",
        },
      ],
    });
    harness.contextMenuShow.mockResolvedValue("stash-pop");
    const screen = await mount();

    const stashRow = page.getByTitle("stash@{0}: On main: wip one");
    await expect.element(stashRow).toBeVisible();
    await stashRow.click({ button: "right" });

    const ids = contextMenuIds(
      harness.contextMenuShow.mock.calls.at(-1)![0] as readonly MenuItemLike[],
    );
    expect(ids).toEqual(["stash-apply", "stash-pop", "stash-delete"]);

    await vi.waitFor(() =>
      expect(harness.stashApply).toHaveBeenCalledWith({
        cwd: "/repo",
        stashRef: "stash@{0}",
        mode: "pop",
      }),
    );

    harness.contextMenuShow.mockResolvedValue("stash-delete");
    await stashRow.click({ button: "right" });

    await expect.element(page.getByText("Delete stash", { exact: true })).toBeVisible();
    expect(harness.stashDrop).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Delete" }).click();

    await vi.waitFor(() =>
      expect(harness.stashDrop).toHaveBeenCalledWith({ cwd: "/repo", stashRef: "stash@{0}" }),
    );
    await screen.unmount();
  });

  it("applies a stash without dropping it when the menu asks for apply", async () => {
    harness.stashList.mockResolvedValue({
      stashes: [
        {
          stashRef: "stash@{1}",
          message: "On main: parked",
          sha: "d".repeat(40),
          createdAt: "2026-11-26T09:00:00Z",
        },
      ],
    });
    harness.contextMenuShow.mockResolvedValue("stash-apply");
    const screen = await mount();

    await page.getByTitle("stash@{1}: On main: parked").click({ button: "right" });

    await vi.waitFor(() =>
      expect(harness.stashApply).toHaveBeenCalledWith({
        cwd: "/repo",
        stashRef: "stash@{1}",
        mode: "apply",
      }),
    );
    await screen.unmount();
  });

  it("offers push, merge, and rebase for a local branch and runs the push it confirms", async () => {
    harness.contextMenuShow.mockResolvedValue("branch-push");
    const screen = await mount();

    await page.getByTitle("Local branch feature/local").click({ button: "right" });

    const ids = contextMenuIds(
      harness.contextMenuShow.mock.calls.at(-1)![0] as readonly MenuItemLike[],
    );
    expect(ids).toContain("checkout-branch");
    expect(ids).toContain("branch-push");
    expect(ids).toContain("branch-merge");
    expect(ids).toContain("branch-rebase");

    await expect.element(page.getByText("Push branch", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("git push --set-upstream origin feature/local"))
      .toBeVisible();
    await page.getByRole("button", { name: "Push" }).click();

    await vi.waitFor(() =>
      expect(harness.pushBranch).toHaveBeenCalledWith({
        cwd: "/repo",
        branch: "feature/local",
        remote: "origin",
        setUpstream: true,
        forceWithLease: false,
      }),
    );
    await screen.unmount();
  });

  it("drops checkout and offers pull for the checked-out branch that tracks an upstream", async () => {
    harness.listCommitHistory.mockResolvedValue({
      commits: [{ ...commit, refs: [{ name: "main", kind: "branch", checkedOut: true }] }],
      hasMore: false,
    });
    harness.listBranches.mockResolvedValue({
      branches: [
        {
          name: "main",
          current: true,
          isDefault: true,
          worktreePath: null,
          upstreamRemote: "origin",
        },
      ],
      isRepo: true,
      hasOriginRemote: true,
      remoteNames: ["origin"],
    });
    harness.contextMenuShow.mockResolvedValue("branch-pull");
    const screen = await mount();

    await page.getByTitle("Checked-out branch main").click({ button: "right" });

    const ids = contextMenuIds(
      harness.contextMenuShow.mock.calls.at(-1)![0] as readonly MenuItemLike[],
    );
    expect(ids).not.toContain("checkout-branch");
    expect(ids).toContain("branch-push");
    expect(ids).toContain("branch-pull");
    expect(ids).not.toContain("branch-merge");

    await expect.element(page.getByText("Pull branch", { exact: true })).toBeVisible();
    await expect.element(page.getByText("git pull origin main")).toBeVisible();
    await page.getByRole("button", { name: "Pull" }).click();

    await vi.waitFor(() =>
      expect(harness.pullBranch).toHaveBeenCalledWith({
        cwd: "/repo",
        remote: "origin",
        branch: "main",
        rebase: false,
      }),
    );
    await screen.unmount();
  });

  it("hides pull for the checked-out branch when it has no upstream", async () => {
    harness.listCommitHistory.mockResolvedValue({
      commits: [{ ...commit, refs: [{ name: "main", kind: "branch", checkedOut: true }] }],
      hasMore: false,
    });
    harness.contextMenuShow.mockResolvedValue(undefined);
    await mount();

    await page.getByTitle("Checked-out branch main").click({ button: "right" });

    const ids = contextMenuIds(
      harness.contextMenuShow.mock.calls.at(-1)![0] as readonly MenuItemLike[],
    );
    expect(ids).toContain("branch-push");
    expect(ids).not.toContain("branch-pull");
  });

  it("offers merge and rebase for a non-current remote branch", async () => {
    harness.contextMenuShow.mockResolvedValue("branch-rebase");
    const screen = await mount();

    await page.getByTitle("Remote branch origin/feature").click({ button: "right" });

    const ids = contextMenuIds(
      harness.contextMenuShow.mock.calls.at(-1)![0] as readonly MenuItemLike[],
    );
    expect(ids).toContain("branch-merge");
    expect(ids).toContain("branch-rebase");
    expect(ids).not.toContain("branch-pull");

    await expect.element(page.getByText("Rebase branch", { exact: true })).toBeVisible();
    await expect.element(page.getByText("git rebase origin/feature")).toBeVisible();
    await page.getByRole("button", { name: "Rebase" }).click();

    await vi.waitFor(() =>
      expect(harness.rebaseBranch).toHaveBeenCalledWith({
        cwd: "/repo",
        ref: "origin/feature",
        autosquash: false,
      }),
    );
    await screen.unmount();
  });
});

interface MenuItemLike {
  id: string;
  separatorBefore?: boolean;
  children?: readonly MenuItemLike[];
}

/** Every id in a context menu, including the rows nested in submenus. */
function contextMenuIds(items: readonly MenuItemLike[]): string[] {
  const ids: string[] = [];
  for (const item of items) {
    ids.push(item.id);
    if (item.children) ids.push(...contextMenuIds(item.children));
  }
  return ids;
}
