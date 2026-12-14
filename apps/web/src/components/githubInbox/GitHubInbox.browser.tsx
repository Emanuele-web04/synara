// FILE: GitHubInbox.browser.tsx
// Purpose: Browser coverage for the GitHub inbox page body: filter combinations (kind, several
//          projects, involvement, labels), persistence across remount and URL overrides,
//          selection and deep links, the loading / empty / unavailable / rate-limited states,
//          and focus returning to the row after the narrow layout's back control.
// Layer: GitHub inbox test

import "../../index.css";

import {
  SpaceId,
  DEFAULT_SERVER_SETTINGS_VIEW,
  type GitHubInboxItem,
  type GitHubInboxListInput,
  type GitHubInboxListResult,
  type GitHubIssueDetail,
  type NativeApi,
  type ProjectId,
  type PullRequestActor,
  type PullRequestDetail,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useState } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useSpacesUiStore } from "~/spacesUiStore";
import { useStore } from "~/store";
import type { Project } from "~/types";

vi.mock("~/hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread: vi.fn() }),
}));

import { GitHubInbox } from "./GitHubInbox";
import { mergeGitHubInboxSearch, type GitHubInboxSearch } from "./githubInbox.logic";

const projectA = "project-a" as ProjectId;
const projectB = "project-b" as ProjectId;
const NOW = "2026-09-29T08:00:00.000Z";

function actor(login: string): PullRequestActor {
  return { login, name: null, avatarUrl: null, url: null };
}

function project(id: ProjectId, name: string): Project {
  return {
    id,
    kind: "project",
    name,
    remoteName: name,
    folderName: name.toLowerCase(),
    localName: null,
    cwd: `/work/${name.toLowerCase()}`,
    defaultModelSelection: null,
    expanded: false,
    scripts: [],
  } as Project;
}

function context(projectId: ProjectId) {
  return [
    {
      projectId,
      projectTitle: projectId === projectA ? "Alpha" : "Beta",
      isPinned: false,
    },
  ];
}

const PULL_REQUEST_41: GitHubInboxItem = {
  kind: "pullRequest",
  projectId: projectA,
  projectTitle: "Alpha",
  projectContexts: context(projectA),
  repository: "acme/widgets",
  number: 41,
  title: "Fix login redirect",
  url: "https://github.com/acme/widgets/pull/41",
  author: actor("teammate"),
  headBranch: "fix/login",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  additions: 12,
  deletions: 3,
  createdAt: NOW,
  updatedAt: NOW,
  reviewDecision: null,
  viewerReviewRequested: true,
  isPinned: false,
  mergeability: "mergeable",
  stack: null,
  labels: [{ name: "kind:bug", color: "d73a4a" }],
  commentCount: 0,
  assignees: [],
  viewerInvolvement: { authored: false, assigned: false, involved: false },
};

const ISSUE_42: GitHubInboxItem = {
  kind: "issue",
  projectId: projectA,
  projectTitle: "Alpha",
  projectContexts: context(projectA),
  repository: "acme/widgets",
  number: 42,
  title: "Crash on launch",
  url: "https://github.com/acme/widgets/issues/42",
  author: actor("reporter"),
  state: "open",
  stateReason: null,
  labels: [
    { name: "kind:bug", color: "d73a4a" },
    { name: "area:ui", color: "0e8a16" },
  ],
  assignees: [actor("viewer")],
  commentCount: 1,
  createdAt: NOW,
  updatedAt: NOW,
  closedAt: null,
  isPinned: false,
  viewerInvolvement: { authored: false, assigned: true, involved: true },
};

const ISSUE_43: GitHubInboxItem = {
  ...ISSUE_42,
  projectId: projectB,
  projectTitle: "Beta",
  projectContexts: context(projectB),
  repository: "acme/gadgets",
  number: 43,
  title: "Docs typo",
  url: "https://github.com/acme/gadgets/issues/43",
  labels: [{ name: "docs", color: null }],
  assignees: [],
  commentCount: 0,
  viewerInvolvement: { authored: false, assigned: false, involved: false },
};

const PULL_REQUEST_44: GitHubInboxItem = {
  ...PULL_REQUEST_41,
  projectId: projectB,
  projectTitle: "Beta",
  projectContexts: context(projectB),
  repository: "acme/gadgets",
  number: 44,
  title: "Add gadget export",
  url: "https://github.com/acme/gadgets/pull/44",
  author: actor("viewer"),
  viewerReviewRequested: false,
  labels: [],
  viewerInvolvement: { authored: true, assigned: false, involved: true },
};

function listResult(overrides: Partial<GitHubInboxListResult> = {}): GitHubInboxListResult {
  return {
    viewer: "viewer",
    items: [PULL_REQUEST_41, ISSUE_42, ISSUE_43, PULL_REQUEST_44],
    errors: [],
    repositoryBatches: [],
    rateLimit: null,
    reviewRequestedCount: 1,
    reviewRequestedCountIncomplete: false,
    ...overrides,
  };
}

const ISSUE_42_DETAIL: GitHubIssueDetail = {
  projectId: projectA,
  projectTitle: "Alpha",
  workspaceRoot: "/work/alpha",
  repository: "acme/widgets",
  number: 42,
  title: "Crash on launch",
  url: "https://github.com/acme/widgets/issues/42",
  author: actor("reporter"),
  state: "open",
  stateReason: null,
  labels: ISSUE_42.labels,
  assignees: [actor("viewer")],
  commentCount: 1,
  createdAt: NOW,
  updatedAt: NOW,
  closedAt: null,
  body: "The app quits right after the splash screen.",
  comments: [
    {
      id: "comment-1",
      kind: "issue-comment",
      author: actor("teammate"),
      body: "Reproduced on the beta build.",
      createdAt: NOW,
      updatedAt: null,
      url: null,
      path: null,
      reviewState: null,
    },
  ],
  commentsTruncated: false,
};

const PULL_REQUEST_41_DETAIL: PullRequestDetail = {
  projectId: projectA,
  projectTitle: "Alpha",
  workspaceRoot: "/work/alpha",
  repository: "acme/widgets",
  number: 41,
  title: "Fix login redirect",
  body: "Sends people back where they came from.",
  url: "https://github.com/acme/widgets/pull/41",
  author: actor("teammate"),
  state: "open",
  isDraft: false,
  mergeable: "MERGEABLE",
  mergeability: "mergeable",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  additions: 12,
  deletions: 3,
  changedFiles: 2,
  headBranch: "fix/login",
  baseBranch: "main",
  createdAt: NOW,
  updatedAt: NOW,
  mergedAt: null,
  closedAt: null,
  maintainerCanModify: true,
  reviewers: [],
  labels: [],
  checks: [],
  comments: [],
  commentsTruncated: false,
  commentsIncomplete: false,
  commits: [],
  mergeCapabilities: {
    merge: true,
    squash: true,
    rebase: true,
    deleteBranchOnMerge: false,
  },
  stack: null,
  stackMetadataIncomplete: false,
};

const api = {
  list: vi.fn<(input: GitHubInboxListInput) => Promise<GitHubInboxListResult>>(),
  issueDetail: vi.fn(),
  pullRequestDetail: vi.fn(),
  editTitle: vi.fn(),
  openExternal: vi.fn(),
};

function installNativeApi() {
  window.nativeApi = {
    githubInbox: {
      list: api.list,
      issueDetail: api.issueDetail,
      issueComment: vi.fn(),
    },
    pullRequests: {
      detail: api.pullRequestDetail,
      setPinned: vi.fn(),
      comment: vi.fn(),
      editTitle: api.editTitle,
      action: vi.fn(),
      diff: vi.fn(),
    },
    server: {
      getSettings: () => Promise.resolve(DEFAULT_SERVER_SETTINGS_VIEW),
      updateSettings: () => Promise.resolve(DEFAULT_SERVER_SETTINGS_VIEW),
    },
    shell: { openExternal: api.openExternal },
  } as unknown as NativeApi;
}

let latestSearch: GitHubInboxSearch = {};

function Harness({ initialSearch }: { initialSearch: GitHubInboxSearch }) {
  const [search, setSearch] = useState(initialSearch);
  // Reports the committed search to the test.
  useLayoutEffect(() => {
    latestSearch = search;
  }, [search]);
  return (
    <GitHubInbox
      search={search}
      onSearchChange={(patch) => setSearch((previous) => mergeGitHubInboxSearch(previous, patch))}
    />
  );
}

function mount(initialSearch: GitHubInboxSearch = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness initialSearch={initialSearch} />
    </QueryClientProvider>,
  );
}

// Rows inside a folded section stay mounted but inert; only open sections count as visible.
function visibleRowNumbers(): number[] {
  return Array.from(document.querySelectorAll<HTMLElement>("button[data-pull-request-row]"))
    .filter((row) => row.closest("[inert]") === null)
    .map((row) => Number(row.dataset.pullRequestNumber));
}

async function expectRows(numbers: number[]) {
  await expect.poll(visibleRowNumbers).toEqual(numbers);
}

async function closeMenu() {
  // An open submenu takes its own Escape before the menu's.
  await expect
    .poll(async () => {
      if (document.querySelector('[role="menu"]')) await userEvent.keyboard("{Escape}");
      return document.querySelector('[role="menu"]');
    })
    .toBeNull();
}

const ALL_SECTIONS_OPEN = JSON.stringify({
  githubInboxExpandedSections: ["authored", "reviewRequested", "involved", "others"],
});

beforeEach(async () => {
  localStorage.clear();
  // Sections past the first two start folded; most tests want every row in view.
  localStorage.setItem("synara:app-settings:v1", ALL_SECTIONS_OPEN);
  latestSearch = {};
  api.list
    .mockReset()
    .mockImplementation(({ state }) =>
      Promise.resolve(state === "open" ? listResult() : listResult({ items: [] })),
    );
  api.issueDetail.mockReset().mockResolvedValue(ISSUE_42_DETAIL);
  api.pullRequestDetail.mockReset().mockResolvedValue(PULL_REQUEST_41_DETAIL);
  api.editTitle.mockReset().mockResolvedValue({
    projectId: projectA,
    repository: "acme/widgets",
    number: 41,
    workspaceRoot: "/work/alpha",
    mergeOutcome: null,
  });
  api.openExternal.mockReset().mockResolvedValue(undefined);
  installNativeApi();
  useStore.setState({
    projects: [project(projectA, "Alpha"), project(projectB, "Beta")],
  });
  await page.viewport(1280, 800);
});

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as { nativeApi?: NativeApi }).nativeApi;
  useStore.setState(useStore.getInitialState(), true);
  useSpacesUiStore.setState(useSpacesUiStore.getInitialState(), true);
});

describe("GitHubInbox list", () => {
  it("keeps counts and rows in the selected Space, including an empty Space", async () => {
    const id = SpaceId.makeUnsafe("work");
    const empty = SpaceId.makeUnsafe("empty");
    useStore.setState({
      projects: [{ ...project(projectA, "Alpha"), spaceId: id }, project(projectB, "Beta")],
      spaces: [id, empty].map((key, index) => ({
        id: key,
        name: key,
        icon: "bag",
        sortOrder: index,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      })),
    });
    useSpacesUiStore.setState({ allProjects: false, activeSpaceId: id });
    await mount();
    await expectRows([42, 41]);
    await expect.element(page.getByRole("radio", { name: "All, 2" })).toBeChecked();
    useSpacesUiStore.setState({ activeSpaceId: empty });
    await expectRows([]);
    useSpacesUiStore.setState({ activeSpaceId: null });
    await expectRows([44, 43]);
    useSpacesUiStore.setState({ allProjects: true });
    await expectRows([44, 43, 42, 41]);
  });
  it("defaults to newest and persists the chosen sort across refresh and remount", async () => {
    api.list.mockResolvedValue(
      listResult({
        items: [
          { ...PULL_REQUEST_41, createdAt: "2026-09-28T08:00:00.000Z" },
          { ...ISSUE_42, updatedAt: "2026-09-28T08:00:00.000Z" },
        ],
      }),
    );
    const first = await mount();
    await expectRows([42, 41]);
    expect(
      document.querySelector('[data-pull-request-number="41"] time')?.getAttribute("datetime"),
    ).toBe("2026-09-28T08:00:00.000Z");
    expect(api.list).toHaveBeenCalledWith({ state: "open", sort: "created" });
    await page.getByRole("button", { name: "Sort: Newest" }).click();
    await page.getByRole("menuitemradio", { name: "Recently updated" }).click();
    await closeMenu();
    await expectRows([41, 42]);
    expect(
      document.querySelector('[data-pull-request-number="41"] time')?.getAttribute("datetime"),
    ).toBe(NOW);
    expect(api.list).toHaveBeenCalledWith({ state: "open", sort: "updated" });
    await page.getByRole("button", { name: "More code review actions" }).click();
    await page.getByRole("menuitem", { name: "Refresh", exact: true }).click();
    await closeMenu();
    await expect
      .poll(() =>
        api.list.mock.calls.some(
          ([input]) => input.sort === "updated" && input.forceRefresh === true,
        ),
      )
      .toBe(true);
    await first.unmount();
    await mount();
    await expectRows([41, 42]);
    await expect
      .element(page.getByRole("button", { name: "Sort: Recently updated" }))
      .toBeVisible();
  });

  it("combines kind, project, involvement, and label filters, then clears them", async () => {
    await mount();
    await expectRows([44, 43, 42, 41]);
    // Each kind segment counts what it would show under the other filters.
    await expect.element(page.getByRole("radio", { name: "All, 4" })).toBeChecked();
    await expect.element(page.getByRole("radio", { name: "Pull requests, 2" })).toBeVisible();
    // No filter is away from its default, so no chips and nothing to clear.
    expect(document.querySelector('[aria-label="Active filters"]')).toBeNull();

    await page.getByRole("radio", { name: "Issues, 2" }).click();
    await expectRows([43, 42]);

    // One Filter menu holds every filter; projects and labels are submenus.
    await page.getByRole("button", { name: /^Filter/ }).click();
    await expect.element(page.getByText("Status", { exact: true })).toBeVisible();
    await page.getByRole("menuitem", { name: /^Projects/ }).click();
    await page.getByRole("menuitemcheckbox", { name: "Beta" }).click();
    await expectRows([43]);
    await expect.element(page.getByRole("radio", { name: "Pull requests, 1" })).toBeVisible();
    await page.getByRole("menuitemcheckbox", { name: "Alpha" }).click();
    await expectRows([43, 42]);
    await closeMenu();
    // Each active filter is a removable chip; two projects in view means rows name theirs.
    await expect.element(page.getByRole("button", { name: "Remove filter: Alpha" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Remove filter: Beta" })).toBeVisible();
    expect(document.querySelector('[data-pull-request-number="43"]')?.textContent).toContain(
      "Beta",
    );

    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByRole("menuitemradio", { name: "Assigned to me" }).click();
    await expectRows([42]);
    await closeMenu();
    await expect.element(page.getByRole("button", { name: "Filter (2 active)" })).toBeVisible();

    // A chip removes just its own filter.
    await page.getByRole("button", { name: "Remove filter: Assigned to me" }).click();
    await expectRows([43, 42]);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expectRows([44, 43, 42, 41]);

    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByRole("menuitem", { name: /^Labels/ }).click();
    await page.getByRole("menuitemcheckbox", { name: /kind:bug/ }).click();
    await expectRows([42, 41]);
    await closeMenu();

    await page.getByRole("radio", { name: /^Pull requests/ }).click();
    await expectRows([41]);
    await page
      .getByRole("textbox", { name: "Search pull requests and issues" })
      .fill("nothing matches");
    await expect.element(page.getByText("No pull requests found")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expectRows([44, 43, 42, 41]);
    expect(latestSearch.q).toBeUndefined();
  });

  it("keeps filters across a remount, while a URL override wins for one visit", async () => {
    const first = await mount();
    await expectRows([44, 43, 42, 41]);
    await page.getByRole("radio", { name: /^Issues/ }).click();
    await expectRows([43, 42]);
    await first.unmount();

    const second = await mount();
    await expectRows([43, 42]);
    await expect.element(page.getByRole("radio", { name: /^Issues/ })).toBeChecked();
    await second.unmount();

    // The sidebar's per-project button: one project for this visit, saved filters untouched.
    await mount({ type: "pullRequest", projectId: projectB });
    await expectRows([44]);
    await expect.element(page.getByRole("button", { name: "Remove filter: Beta" })).toBeVisible();
    const saved = JSON.parse(localStorage.getItem("synara:app-settings:v1") ?? "{}");
    expect(saved.githubInboxKind).toBe("issue");
    expect(saved.githubInboxProjectIds ?? []).toEqual([]);
  });

  it("switches the list to the closed state, which its chip undoes", async () => {
    await mount();
    await expectRows([44, 43, 42, 41]);
    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByRole("menuitemradio", { name: "Closed" }).click();
    await expect.element(page.getByText("No pull requests and issues found")).toBeVisible();
    expect(api.list).toHaveBeenCalledWith({ state: "closed", sort: "created" });
    await closeMenu();

    await page.getByRole("button", { name: "Remove filter: Closed" }).click();
    await expectRows([44, 43, 42, 41]);
    expect(document.querySelector('[aria-label="Active filters"]')).toBeNull();
  });

  it("shares the closed cache with Merged and persists it while URL overrides stay temporary", async () => {
    api.list.mockImplementation(({ state }) =>
      Promise.resolve(
        state === "open"
          ? listResult()
          : listResult({
              repositoryBatches: [
                {
                  repository: "acme/widgets",
                  projectIds: [projectA],
                  truncatedPullRequests: false,
                  truncatedIssues: true,
                  fetchedAt: NOW,
                },
              ],
              items: [
                { ...PULL_REQUEST_41, state: "merged" },
                { ...PULL_REQUEST_44, state: "closed" },
                { ...ISSUE_42, state: "closed" },
              ],
            }),
      ),
    );
    const first = await mount();
    await expectRows([44, 43, 42, 41]);
    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByRole("menuitemradio", { name: "Closed", exact: true }).click();
    await closeMenu();
    await expectRows([44, 42, 41]);
    const closedReads = api.list.mock.calls.length;
    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByRole("menuitemradio", { name: "Merged", exact: true }).click();
    await closeMenu();
    await expectRows([41]);
    expect(api.list.mock.calls.length).toBe(closedReads);
    await expect.element(page.getByText(/^Showing the 50/)).not.toBeInTheDocument();
    await expect.element(page.getByRole("radio", { name: /^Issues/ })).toHaveTextContent("0");
    await page.getByRole("button", { name: "More code review actions" }).click();
    await page.getByRole("menuitem", { name: "Refresh", exact: true }).click();
    await closeMenu();
    await expect
      .poll(() =>
        api.list.mock.calls.some(
          ([input]) =>
            input.state === "closed" && input.sort === "created" && input.forceRefresh === true,
        ),
      )
      .toBe(true);
    await first.unmount();
    const second = await mount();
    await expectRows([41]);
    await expect.element(page.getByRole("button", { name: "Remove filter: Merged" })).toBeVisible();
    await second.unmount();
    await mount({ state: "closed" });
    await expectRows([44, 42, 41]);
    expect(
      JSON.parse(localStorage.getItem("synara:app-settings:v1") ?? "{}").githubInboxState,
    ).toBe("merged");
  });

  it("moves the kind selection with the arrow keys", async () => {
    await mount();
    await expectRows([44, 43, 42, 41]);

    (document.querySelector('[role="radio"][aria-checked="true"]') as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expectRows([44, 41]);
    await expect.element(page.getByRole("radio", { name: /^Pull requests/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await expectRows([43, 42]);
  });
});

describe("GitHubInbox selection", () => {
  it("opens an issue from the list and puts the selection in the URL", async () => {
    await mount();
    await expectRows([44, 43, 42, 41]);

    await page
      .getByRole("button", { name: /Crash on launch/ })
      .first()
      .click();

    expect(latestSearch).toMatchObject({
      kind: "issue",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 42,
    });
    await expect.element(page.getByRole("heading", { name: "Crash on launch" })).toBeVisible();
    await expect.element(page.getByText("widgets #42")).toBeVisible();
    await expect.element(page.getByText("Reproduced on the beta build.")).toBeVisible();
    await expect
      .element(document.querySelector<HTMLElement>('[data-pull-request-number="42"]')!)
      .toHaveAttribute("aria-current", "true");

    await page.getByRole("button", { name: "Open on GitHub" }).click();
    expect(api.openExternal).toHaveBeenCalledWith("https://github.com/acme/widgets/issues/42");

    // The same tab row as a pull request: Summary, then the issue's Timeline.
    await page.getByRole("radio", { name: "Timeline" }).click();
    await expect.element(page.getByText(/opened this issue/)).toBeVisible();
  });

  it("opens a pull request deep link from the old page, which carried no kind", async () => {
    await mount({
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });

    await expect.element(page.getByRole("heading", { name: "Fix login redirect" })).toBeVisible();
    await expect.element(page.getByText("widgets #41")).toBeVisible();
    await expect.element(page.getByRole("radio", { name: "Summary" })).toBeVisible();
    expect(api.pullRequestDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: projectA,
        repository: "acme/widgets",
        number: 41,
      }),
    );
  });

  it("switches PR detail tabs with the keyboard while keeping the diff stats visible", async () => {
    await mount({
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });

    const tabs = page.getByRole("radiogroup", { name: "Pull request detail tabs" });
    const summary = tabs.getByRole("radio", { name: "Summary" });
    const changes = tabs.getByRole("radio", { name: /^Changes/ });
    const timeline = tabs.getByRole("radio", { name: "Timeline" });
    await expect.element(summary).toHaveAttribute("aria-checked", "true");
    await expect.element(summary).toHaveAttribute("tabindex", "0");
    await expect.element(changes).toHaveAttribute("tabindex", "-1");
    await expect.element(changes.getByText("+12", { exact: true })).toBeVisible();
    await expect.element(changes.getByText("-3", { exact: true })).toBeVisible();

    (summary.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(changes).toHaveFocus();
    await expect.element(changes).toHaveAttribute("aria-checked", "true");
    await expect.element(changes).toHaveAttribute("tabindex", "0");
    await expect.element(summary).toHaveAttribute("tabindex", "-1");

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(timeline).toHaveFocus();
    await expect.element(timeline).toHaveAttribute("aria-checked", "true");
    await expect.element(changes.getByText("+12", { exact: true })).toBeVisible();
    await expect.element(changes.getByText("-3", { exact: true })).toBeVisible();

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(summary).toHaveFocus();
    await expect.element(summary).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(timeline).toHaveFocus();
    await expect.element(timeline).toHaveAttribute("aria-checked", "true");
  });

  it("returns focus to the row after going back on a narrow window", async () => {
    await page.viewport(500, 800);
    await mount();
    await expectRows([44, 43, 42, 41]);

    await page
      .getByRole("button", { name: /Crash on launch/ })
      .first()
      .click();
    await expect.element(page.getByRole("heading", { name: "Crash on launch" })).toBeVisible();
    // The detail takes the list's place.
    expect(visibleRowNumbers()).toEqual([]);

    await page.getByRole("button", { name: "Back to code review" }).first().click();
    await expectRows([44, 43, 42, 41]);
    await expect
      .poll(() => (document.activeElement as HTMLElement | null)?.dataset.pullRequestNumber)
      .toBe("42");
    expect(latestSearch.number).toBeUndefined();
  });
});

describe("GitHubInbox states", () => {
  it("shows the reset time when the first load is rate limited", async () => {
    api.list.mockRejectedValue({
      _tag: "PullRequestsUnavailableError",
      reason: "rate-limited",
      message: "API rate limit exceeded",
      retryAt: "2026-09-29T09:30:00.000Z",
    });
    await mount();

    await expect.element(page.getByText("GitHub rate limit reached")).toBeVisible();
    await expect
      .element(page.getByText(/Synara pauses GitHub requests until the limit resets at/))
      .toBeVisible();
  });

  it("keeps cached rows with a note when a repository is rate limited", async () => {
    api.list.mockResolvedValue(
      listResult({
        errors: [
          {
            projectId: projectA,
            projectTitle: "Alpha",
            repository: "acme/widgets",
            message: "API rate limit exceeded",
            reason: "rate-limited",
            retryAt: "2026-09-29T09:30:00.000Z",
            showingCachedData: true,
          },
        ],
      }),
    );
    await mount();

    await expectRows([44, 43, 42, 41]);
    await expect
      .element(page.getByText(/GitHub rate limit reached\. Showing the last loaded items\./))
      .toBeVisible();
  });
});

describe("GitHubInbox sections", () => {
  it("lists every row by latest activity in one open list, own rows included", async () => {
    localStorage.setItem("synara:app-settings:v1", JSON.stringify({ githubInboxSort: "updated" }));
    // The viewer's own pull request is the oldest; it sits last, not in a section above the rest.
    api.list.mockResolvedValue(
      listResult({
        items: [
          PULL_REQUEST_41,
          ISSUE_42,
          ISSUE_43,
          { ...PULL_REQUEST_44, updatedAt: "2026-07-02T10:44:16.000Z" },
        ],
      }),
    );
    await mount();

    await expectRows([43, 42, 41, 44]);
    expect(document.querySelectorAll("h2")).toHaveLength(0);
  });

  it("puts pinned rows first under their own heading", async () => {
    api.list.mockResolvedValue(
      listResult({
        items: [
          {
            ...PULL_REQUEST_41,
            isPinned: true,
            projectContexts: context(projectA).map((entry) => ({ ...entry, isPinned: true })),
          },
          ISSUE_42,
          ISSUE_43,
        ],
      }),
    );
    await mount();

    await expectRows([41, 43, 42]);
    const headers = Array.from(document.querySelectorAll("h2")).map((node) => node.textContent);
    expect(headers).toEqual(["Pinned", "All"]);
  });

  it("shows ten rows per section, ten more on each Show more, and ten fewer on Show less", async () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      ...PULL_REQUEST_44,
      number: 100 + index,
      title: `Authored change ${index}`,
      url: `https://github.com/acme/gadgets/pull/${100 + index}`,
      updatedAt: new Date(Date.parse(NOW) - index * 60_000).toISOString(),
    }));
    api.list.mockResolvedValue(listResult({ items: many }));
    await mount();

    await expect.poll(() => visibleRowNumbers().length).toBe(10);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect.poll(() => visibleRowNumbers().length).toBe(20);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect.poll(() => visibleRowNumbers().length).toBe(25);
    expect(document.body.textContent).not.toContain("Show more");
    // Paged like the sidebar's lists: Show less takes a page back.
    await page.getByRole("button", { name: "Show less" }).click();
    await expect.poll(() => visibleRowNumbers().length).toBe(20);
  });
});

function paste(text: string) {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search pull requests and issues"]',
  )!;
  const data = new DataTransfer();
  data.setData("text", text);
  input.dispatchEvent(
    new ClipboardEvent("paste", {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    }),
  );
}

describe("GitHubInbox search box", () => {
  it("selects the loaded item a pasted PR link or #number names", async () => {
    await mount();
    await expectRows([44, 43, 42, 41]);

    paste("https://github.com/acme/widgets/pull/41");
    await expect.poll(() => latestSearch.number).toBe(41);
    expect(latestSearch).toMatchObject({
      kind: "pullRequest",
      selectedRepo: "acme/widgets",
    });
    expect(latestSearch.q).toBeUndefined();

    paste("#43");
    await expect.poll(() => latestSearch.number).toBe(43);
    expect(latestSearch.kind).toBe("issue");
  });

  it("leaves a link to a repository outside the list as search text", async () => {
    await mount();
    await expectRows([44, 43, 42, 41]);
    paste("https://github.com/elsewhere/project/pull/9");
    expect(latestSearch.number).toBeUndefined();
  });
});

describe("GitHubInbox detail layout", () => {
  async function expectInfoCardUnderHeader() {
    const heading = page.getByRole("heading", { name: "Fix login redirect" });
    await expect.element(heading).toBeVisible();
    await expect
      .poll(() => document.querySelector("[data-github-item-info]")?.checkVisibility())
      .toBe(true);
    const card = document.querySelector("[data-github-item-info]");
    expect(
      heading.element().compareDocumentPosition(card!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(card?.textContent).toContain("Request review");
    expect(card?.textContent).toContain("No checks");
    expect(card?.textContent).toContain("No labels");
    expect(document.querySelector("aside[aria-label='Details']")).toBeNull();
  }

  it("keeps the info in a card under the header when the pane is wide", async () => {
    await page.viewport(1400, 800);
    await mount({
      kind: "pullRequest",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });
    await expectInfoCardUnderHeader();
  });

  it("keeps the info in a card under the header when the pane is narrow", async () => {
    await page.viewport(900, 800);
    await mount({
      kind: "pullRequest",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });
    await expectInfoCardUnderHeader();
  });

  it("adds a conflicts row while the branch conflicts with its base", async () => {
    api.pullRequestDetail.mockResolvedValue({
      ...PULL_REQUEST_41_DETAIL,
      mergeable: "CONFLICTING",
      mergeability: "conflicting",
    });
    await mount({
      kind: "pullRequest",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });
    await expect.element(page.getByText("Conflicts with main")).toBeVisible();
  });

  it("renames the pull request from the pencil beside the title", async () => {
    // GitHub keeps the new title, so the detail refetched after the rename carries it.
    api.editTitle.mockImplementation(async (input: { title: string }) => {
      api.pullRequestDetail.mockResolvedValue({ ...PULL_REQUEST_41_DETAIL, title: input.title });
      return {
        projectId: projectA,
        repository: "acme/widgets",
        number: 41,
        workspaceRoot: "/work/alpha",
        mergeOutcome: null,
      };
    });
    await mount({
      kind: "pullRequest",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });
    await page.getByRole("button", { name: "Edit title" }).click();
    const field = page.getByRole("textbox", { name: "Pull request title" });
    await expect.element(field).toHaveValue("Fix login redirect");
    await field.fill("  Fix the login redirect  ");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(page.getByRole("heading", { name: "Fix the login redirect" }))
      .toBeVisible();
    expect(api.editTitle).toHaveBeenCalledWith({
      projectId: projectA,
      repository: "acme/widgets",
      number: 41,
      title: "Fix the login redirect",
    });
  });

  it("keeps the old title when the edit is cancelled with Escape", async () => {
    await mount({
      kind: "pullRequest",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });
    await page.getByRole("button", { name: "Edit title" }).click();
    await page.getByRole("textbox", { name: "Pull request title" }).fill("Something else");
    await userEvent.keyboard("{Escape}");

    await expect.element(page.getByRole("heading", { name: "Fix login redirect" })).toBeVisible();
    expect(api.editTitle).not.toHaveBeenCalled();
  });

  it("shows assignees, labels, and comments for an issue, and no merge or title edit", async () => {
    await page.viewport(1400, 800);
    await mount({
      kind: "issue",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 42,
    });
    await expect.element(page.getByRole("heading", { name: "Crash on launch" })).toBeVisible();

    await expect.element(page.getByRole("region", { name: "Assignees" })).toBeVisible();
    await expect.element(page.getByRole("region", { name: "Labels" })).toBeVisible();
    await expect.element(page.getByText("Reproduced on the beta build.")).toBeVisible();
    expect(page.getByRole("button", { name: "Edit title" }).elements()).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Merge");
  });

  it("offers the merge options in the split button and opens the request page for reviews", async () => {
    await page.viewport(1400, 800);
    await mount({
      kind: "pullRequest",
      selectedProjectId: projectA,
      selectedRepo: "acme/widgets",
      number: 41,
    });
    await expect.element(page.getByRole("button", { name: "Merge", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "More actions" }).click();
    await expect.element(page.getByRole("menuitemradio", { name: "Squash" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Close pull request" })).toBeVisible();
    await closeMenu();

    await page.getByRole("button", { name: "Request review" }).click();
    expect(api.openExternal).toHaveBeenCalledWith("https://github.com/acme/widgets/pull/41");
  });
});

describe("GitHubInbox GitLab issues", () => {
  const GITLAB_ISSUE_7: GitHubInboxItem = {
    ...ISSUE_42,
    repository: "gitlab.example.com/group/sub/app",
    number: 7,
    title: "Upload stalls on large files",
    url: "https://gitlab.example.com/group/sub/app/-/issues/7",
    labels: [{ name: "bug", color: null }],
    assignees: [],
    commentCount: 3,
    viewerInvolvement: { authored: false, assigned: false, involved: false },
  };
  const GITLAB_ISSUE_7_DETAIL: GitHubIssueDetail = {
    ...ISSUE_42_DETAIL,
    repository: GITLAB_ISSUE_7.repository,
    number: 7,
    title: GITLAB_ISSUE_7.title,
    url: GITLAB_ISSUE_7.url,
    labels: GITLAB_ISSUE_7.labels,
    assignees: [],
    commentCount: 3,
    body: "Uploads over **2 GB** stop at 99%.\n\n<img src=x onerror=alert(1)>",
    comments: [],
    commentsTruncated: true,
  };

  it("lists a GitLab issue without a pin and opens its read-only detail", async () => {
    api.list.mockResolvedValue(listResult({ items: [GITLAB_ISSUE_7] }));
    api.issueDetail.mockResolvedValue(GITLAB_ISSUE_7_DETAIL);
    await mount();
    await expectRows([7]);
    const row = document.querySelector<HTMLElement>('[data-pull-request-number="7"]')!;
    expect(row.parentElement?.querySelector("button[aria-pressed]")).toBeNull();

    await page.getByRole("button", { name: /Upload stalls on large files/ }).click();
    expect(latestSearch).toMatchObject({
      kind: "issue",
      selectedRepo: "gitlab.example.com/group/sub/app",
      number: 7,
    });
    await expect
      .element(page.getByRole("heading", { name: "Upload stalls on large files" }))
      .toBeVisible();
    await expect.element(page.getByText("2 GB")).toBeVisible();
    // The description is markdown, never raw HTML.
    expect(document.querySelector('img[src="x"]')).toBeNull();
    await expect.element(page.getByText(/Comments are not shown for GitLab issues/)).toBeVisible();
    expect(document.body.textContent).not.toContain("Leave a comment");
    expect(document.querySelector('button[aria-label^="Pin "]')).toBeNull();

    await page.getByRole("button", { name: "Open in GitLab" }).click();
    expect(api.openExternal).toHaveBeenCalledWith(
      "https://gitlab.example.com/group/sub/app/-/issues/7",
    );
  });

  it("shows the glab fix for a GitLab project that could not be listed", async () => {
    api.list.mockResolvedValue(
      listResult({
        items: [],
        errors: [
          {
            projectId: projectA,
            projectTitle: "Alpha",
            repository: "gitlab.example.com/group/sub/app",
            message:
              "GitLab CLI is not signed in to gitlab.example.com. Run `glab auth login --hostname gitlab.example.com`, then retry.",
            reason: "unavailable",
            retryAt: null,
            showingCachedData: false,
          },
        ],
      }),
    );
    await mount();

    await expect
      .element(page.getByText(/glab auth login --hostname gitlab\.example\.com/))
      .toBeVisible();
    expect(document.body.textContent).not.toContain("project repository was unavailable");
  });
});
