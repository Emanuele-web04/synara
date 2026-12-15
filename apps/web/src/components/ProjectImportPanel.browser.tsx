import "../index.css";

import {
  ProjectImportProvider,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ListProjectImportsResult,
  type ProjectImportProject,
  type ProjectImportThread,
} from "@synara/contracts";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const api = vi.hoisted(() => ({
  updateSettingsAndWait: vi.fn(),
  listProjectImports: vi.fn(),
  listProjectImportThreads: vi.fn(),
  findProjectImportSessions: vi.fn(),
  importProject: vi.fn(),
  getShellSnapshot: vi.fn(),
  syncSnapshot: vi.fn(),
}));
vi.mock("../nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../nativeApi")>()),
  ensureNativeApi: () => ({ orchestration: api, dialogs: { pickFolder: vi.fn() } }),
}));
vi.mock("../appSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../appSettings")>()),
  useAppSettings: () => ({ settings: {}, updateSettingsAndWait: api.updateSettingsAndWait }),
}));
vi.mock("../store", () => ({
  useStore: (
    select: (state: {
      syncServerShellSnapshot: typeof api.syncSnapshot;
      projects: ReadonlyArray<{ id: string; name: string }>;
    }) => unknown,
  ) =>
    select({
      syncServerShellSnapshot: api.syncSnapshot,
      projects: [{ id: "synara", name: "Synara app" }],
    }),
}));

import { ProjectImportPanel } from "../projectImport/ProjectImportPanel";

const NOW = Date.now();
const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

function thread(key: string, overrides: Partial<ProjectImportThread> = {}): ProjectImportThread {
  return {
    key,
    provider: "codex",
    providerInstanceId: ProviderInstanceId.makeUnsafe("codex"),
    externalId: `${key}-native`,
    title: `${key} conversation`,
    cwd: "/code/synara",
    archived: false,
    alreadyImported: false,
    createdAt: daysAgo(2),
    updatedAt: daysAgo(2),
    ...overrides,
  };
}

function project(key: string, overrides: Partial<ProjectImportProject> = {}): ProjectImportProject {
  const threads = overrides.threads ?? [thread(`${key}-1`)];
  return {
    key,
    title: key,
    workspaceRoot: `/code/${key}`,
    directoryExists: true,
    existingProjectId: null,
    providers: ["codex"],
    lastActiveAt: daysAgo(2),
    threadCount: threads.length,
    archivedCount: 0,
    importedCount: 0,
    pendingByAccount: [
      {
        providerInstanceId: ProviderInstanceId.makeUnsafe("codex"),
        active: threads.length,
        archived: 0,
      },
    ],
    worktreeCount: 0,
    recommended: true,
    suggestedWorkspaceRoot: null,
    threads,
    ...overrides,
  };
}

const sources: ListProjectImportsResult["sources"] = [
  {
    provider: "codex",
    providerInstanceId: ProviderInstanceId.makeUnsafe("codex"),
    sourceHome: "~/.codex",
    enabled: true,
    sessionCount: 2,
    projectCount: 1,
    sharedWith: [],
    truncated: false,
    error: null,
    destinations: [{ providerInstanceId: ProviderInstanceId.makeUnsafe("codex") }],
  },
  {
    provider: "claudeAgent",
    providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent"),
    sourceHome: "~/.claude",
    enabled: true,
    sessionCount: 1,
    projectCount: 1,
    sharedWith: [],
    truncated: false,
    error: null,
    destinations: [{ providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent") }],
  },
  {
    provider: "claudeAgent",
    providerInstanceId: ProviderInstanceId.makeUnsafe("claude_work"),
    accountLabel: "Work",
    sourceHome: "~/.claude-work",
    enabled: false,
    sessionCount: 0,
    projectCount: 0,
    sharedWith: [],
    truncated: false,
    error: null,
    destinations: [
      { providerInstanceId: ProviderInstanceId.makeUnsafe("claude_work"), accountLabel: "Work" },
      { providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent") },
    ],
  },
];

const synara = project("synara", {
  existingProjectId: ProjectId.makeUnsafe("synara"),
  providers: ["codex", "claudeAgent"],
  threadCount: 3,
  importedCount: 1,
  pendingByAccount: [
    { providerInstanceId: ProviderInstanceId.makeUnsafe("codex"), active: 1, archived: 0 },
    { providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent"), active: 1, archived: 0 },
  ],
  threads: [
    thread("first"),
    thread("second", {
      provider: "claudeAgent",
      providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent"),
    }),
    thread("existing", { alreadyImported: true }),
  ],
});
const catalog: ListProjectImportsResult = {
  sources,
  projects: [synara, project("old-tool", { lastActiveAt: daysAgo(90), recommended: false })],
};
const imported = {
  projectId: ProjectId.makeUnsafe("synara"),
  threadId: ThreadId.makeUnsafe("copy"),
  status: "imported",
};

beforeEach(async () => {
  await page.viewport(1280, 800);
  api.updateSettingsAndWait.mockReset().mockResolvedValue(undefined);
  api.listProjectImports.mockReset().mockResolvedValue(catalog);
  api.listProjectImportThreads.mockReset().mockResolvedValue({ threads: [], nextCursor: null });
  api.findProjectImportSessions
    .mockReset()
    .mockResolvedValue({ kind: "id", hits: [], failedSources: [] });
  api.importProject.mockReset().mockResolvedValue(imported);
  api.getShellSnapshot.mockReset().mockResolvedValue({});
  api.syncSnapshot.mockReset();
});

describe("project import panel", () => {
  it("enables sync once before enrolling selected chats and keeps one-time imports separate", async () => {
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    api.updateSettingsAndWait.mockRejectedValueOnce(new Error("Settings unavailable"));
    await page.getByRole("button", { name: "Import & sync" }).click();
    await expect.element(page.getByText("Settings unavailable")).toBeVisible();
    expect(api.importProject).not.toHaveBeenCalled();
    await expect.element(page.getByRole("status")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Import & sync" }).click();
    await vi.waitFor(() => expect(api.importProject).toHaveBeenCalledTimes(2));
    expect(api.updateSettingsAndWait).toHaveBeenLastCalledWith(
      { syncImportedTranscripts: true },
      { requireServerAck: true },
    );
    expect(api.importProject.mock.calls.map(([input]) => input.sync)).toEqual([true, true]);
  });
  it("scans on open, preselects recommended projects and retries only failures", async () => {
    const onResult = vi.fn();
    await render(<ProjectImportPanel onBusyChange={vi.fn()} onResult={onResult} />);
    await expect.element(page.getByRole("checkbox", { name: "Select synara" })).toBeChecked();
    expect(api.listProjectImports).toHaveBeenCalledWith({
      providers: ProjectImportProvider.literals,
      threadLimit: 20,
    });
    await expect.element(page.getByRole("checkbox", { name: "Select old-tool" })).not.toBeChecked();
    await expect.element(page.getByText("Adds to Synara app")).toBeVisible();
    await expect.element(page.getByText("Older", { exact: true })).toBeVisible();
    await expect.element(page.getByText("1 project · 2 conversations")).toBeVisible();

    api.importProject
      .mockResolvedValueOnce(imported)
      .mockRejectedValueOnce(new Error("Temporary provider failure"));
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await expect.element(page.getByRole("button", { name: "Retry failed (1)" })).toBeVisible();
    expect(api.importProject.mock.calls.map(([input]) => input.threadKey)).toEqual([
      "first",
      "second",
    ]);
    expect(api.importProject.mock.calls[0]![0].session).toEqual({
      provider: "codex",
      providerInstanceId: "codex",
      externalId: "first-native",
    });
    // Each batch rescans so counts and "already imported" stay current.
    await vi.waitFor(() => expect(api.listProjectImports).toHaveBeenCalledTimes(2));
    await page.getByRole("button", { name: "Retry failed (1)" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("2 imported or already present");
    expect(api.importProject.mock.calls.map(([input]) => input.threadKey)).toEqual([
      "first",
      "second",
      "second",
    ]);
    expect(onResult).toHaveBeenCalledTimes(2);
  });

  it("keeps unattempted sync failures when stopping and restarting a retry", async () => {
    api.importProject
      .mockRejectedValueOnce(new Error("first failure"))
      .mockRejectedValueOnce(new Error("second failure"));
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    await page.getByRole("button", { name: "Import & sync" }).click();
    let finish: ((result: typeof imported) => void) | undefined;
    api.importProject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await page.getByRole("button", { name: "Retry failed (2)" }).click();
    await page.getByRole("button", { name: "Stop after current" }).click();
    finish?.(imported);
    await expect.element(page.getByText("second failure", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Retry failed (1)" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("2 imported or already present");
    expect(api.importProject.mock.calls.map(([input]) => [input.threadKey, input.sync])).toEqual([
      ["first", true],
      ["second", true],
      ["first", true],
      ["second", true],
    ]);
  });

  it("rejects a repeated page instead of silently syncing part of the selection", async () => {
    api.listProjectImports.mockResolvedValue({
      sources,
      projects: [{ ...synara, threadCount: 5 }],
    });
    api.listProjectImportThreads.mockResolvedValue({
      threads: synara.threads,
      nextCursor: "stuck",
    });
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    await page.getByRole("button", { name: "Import & sync" }).click();
    await expect.element(page.getByRole("list", { name: "Import failures" })).toBeVisible();
    expect(api.listProjectImportThreads).toHaveBeenCalledTimes(2);
    expect(api.importProject).not.toHaveBeenCalled();
    expect(api.updateSettingsAndWait).not.toHaveBeenCalled();
  });

  it("finishes the in-flight conversation before stopping and keeps the dialog busy until then", async () => {
    let finishImport: ((value: typeof imported) => void) | undefined;
    api.importProject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishImport = resolve;
        }),
    );
    const onBusyChange = vi.fn();
    await render(<ProjectImportPanel onBusyChange={onBusyChange} />);
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await page.getByRole("button", { name: "Stop after current" }).click();
    await expect.element(page.getByRole("status")).toHaveTextContent("Stopping after this");
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    finishImport?.(imported);
    await expect.element(page.getByRole("status")).toHaveTextContent("Import stopped");
    expect(api.importProject).toHaveBeenCalledTimes(1);
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("filters projects and imports by the checked sources and offers to enable a disabled one", async () => {
    const onEnableSource = vi.fn(async () => undefined);
    await render(<ProjectImportPanel onBusyChange={vi.fn()} onEnableSource={onEnableSource} />);
    await expect.element(page.getByRole("checkbox", { name: "Claude Code · Work" })).toBeDisabled();
    await page.getByRole("checkbox", { name: "Claude Code", exact: true }).click();
    await expect.element(page.getByText("1 project · 1 conversation")).toBeVisible();
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("1 imported or already present");
    expect(api.importProject.mock.calls.map(([input]) => input.threadKey)).toEqual(["first"]);

    await page.getByRole("button", { name: "Enable" }).click();
    expect(onEnableSource).toHaveBeenCalledWith(expect.objectContaining({ accountLabel: "Work" }));
    await vi.waitFor(() => expect(api.listProjectImports).toHaveBeenCalledTimes(3));
  });

  it("offers another account only where one exists and sends it for that store's chats", async () => {
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    await expect.element(page.getByRole("checkbox", { name: "Select synara" })).toBeChecked();
    await expect
      .element(page.getByRole("button", { name: /^Continues with/ }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Sync adds new messages every 5 minutes", { exact: false }))
      .toBeVisible();

    api.listProjectImports.mockResolvedValue({
      ...catalog,
      sources: sources.map((source) =>
        source.providerInstanceId === "claude_work"
          ? { ...source, enabled: true }
          : source.providerInstanceId === "claudeAgent"
            ? {
                ...source,
                destinations: [
                  { providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent") },
                  {
                    providerInstanceId: ProviderInstanceId.makeUnsafe("claude_work"),
                    accountLabel: "Work",
                  },
                ],
              }
            : source,
      ),
    });
    await page.getByRole("button", { name: "Refresh" }).click();
    const control = page.getByRole("button", { name: "Continues with Claude Code", exact: true });
    await expect.element(control).toBeVisible();
    // One control per store that has a choice: Codex has a single account here.
    await expect.element(page.getByRole("button", { name: /^Continues with/ })).toBeVisible();
    await control.click();
    await page.getByRole("menuitemradio", { name: "Claude Code · Work" }).click();
    await expect.element(page.getByRole("button", { name: "Continues with Work" })).toBeVisible();
    await expect
      .element(
        page.getByText("Each chat continues with the account set for its source.", {
          exact: false,
        }),
      )
      .toBeVisible();

    await page.getByRole("button", { name: "Import 1 project" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("2 imported or already present");
    expect(
      api.importProject.mock.calls.map(([input]) => [
        input.threadKey,
        input.destinationProviderInstanceId,
      ]),
    ).toEqual([
      ["first", undefined],
      ["second", "claude_work"],
    ]);
  });

  it("ignores a late page from before a refresh", async () => {
    api.listProjectImports.mockResolvedValueOnce({
      sources,
      projects: [{ ...synara, threadCount: 4 }],
    });
    let resolvePage: ((result: unknown) => void) | undefined;
    api.listProjectImportThreads.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
    );
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    await page.getByRole("button", { name: "Conversations in synara" }).click();
    await page.getByRole("button", { name: /Show 1 more conversation/ }).click();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.element(page.getByText("Older", { exact: true })).toBeVisible();
    resolvePage?.({ threads: [thread("outdated")], nextCursor: null });
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("2 imported or already present");
    expect(api.importProject.mock.calls.map(([input]) => input.threadKey)).toEqual([
      "first",
      "second",
    ]);
  });

  it("imports every conversation of a whole project, paging past the inline preview", async () => {
    const inline = Array.from({ length: 20 }, (_, index) => thread(`big-${index}`));
    const rest = Array.from({ length: 5 }, (_, index) => thread(`big-${20 + index}`));
    api.listProjectImports.mockResolvedValue({
      sources,
      projects: [
        project("big", {
          threads: inline,
          threadCount: 25,
          pendingByAccount: [
            { providerInstanceId: ProviderInstanceId.makeUnsafe("codex"), active: 25, archived: 0 },
          ],
        }),
      ],
    });
    api.listProjectImportThreads.mockResolvedValue({
      threads: [...inline, ...rest],
      nextCursor: null,
    });
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    await expect.element(page.getByText("1 project · 25 conversations")).toBeVisible();
    await page.getByRole("button", { name: "Conversations in big" }).click();
    await page.getByRole("button", { name: "Show 5 more conversations" }).click();
    await expect.element(page.getByText("big-24 conversation")).toBeVisible();
    await page.getByRole("checkbox", { name: "Import big-24 conversation" }).click();
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("24 imported or already present");
    expect(api.importProject).toHaveBeenCalledTimes(24);
    expect(api.importProject.mock.calls.map(([input]) => input.threadKey)).not.toContain("big-24");
  });

  it.each([true, false])(
    "imports a pasted ID outside the preview (catalog project: %s)",
    async (inCatalog) => {
      const externalId = "7f9c2f60-1111-4a2b-9c3d-8e5f6a7b8c9d";
      const matchedProject = project("old-tool", { lastActiveAt: daysAgo(90), recommended: false });
      const match = thread("exact-old", {
        provider: "claudeAgent",
        providerInstanceId: ProviderInstanceId.makeUnsafe("claudeAgent"),
        externalId,
      });
      api.listProjectImports.mockResolvedValue({
        sources,
        projects: [{ ...synara, recommended: false }, ...(inCatalog ? [matchedProject] : [])],
      });
      api.findProjectImportSessions.mockResolvedValue({
        kind: "id",
        hits: [
          {
            project: matchedProject,
            thread: match,
            location: "root",
            sourceHome: "~/.claude",
            destinations: [{ providerInstanceId: match.providerInstanceId }],
          },
        ],
        failedSources: [],
      });
      await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
      const search = page.getByRole("textbox", { name: "Search imported projects" });
      await expect.element(page.getByRole("checkbox", { name: "Select synara" })).toBeVisible();
      await search.fill(`claude --resume ${externalId}`);
      await expect.element(page.getByRole("checkbox", { name: "Select old-tool" })).toBeVisible();
      await expect
        .element(page.getByRole("checkbox", { name: "Select synara" }))
        .not.toBeInTheDocument();
      expect(api.findProjectImportSessions).toHaveBeenCalledWith({
        query: `claude --resume ${externalId}`,
      });
      await page.getByRole("button", { name: "Conversations in old-tool" }).click();
      await page.getByRole("checkbox", { name: "Import exact-old conversation" }).click();
      await search.fill("");
      await page.getByRole("button", { name: "Refresh" }).click();
      await page.getByRole("button", { name: "Import 1 project" }).click();
      await expect
        .element(page.getByRole("status"))
        .toHaveTextContent("1 imported or already present");
      expect(api.importProject.mock.calls.map(([input]) => input.session?.externalId)).toEqual([
        externalId,
      ]);
    },
  );

  it("pages the scanned conversations when an exact hit fills the preview count", async () => {
    const inline = Array.from({ length: 20 }, (_, index) => thread(`big-${index}`));
    const lastScanned = thread("big-20");
    const exact = thread("outside-scan", { externalId: "7f9c2f60-1111-4a2b-9c3d-8e5f6a7b8c9d" });
    const scanned = project("big", {
      threads: inline,
      threadCount: 21,
      recommended: false,
      pendingByAccount: [{ providerInstanceId: exact.providerInstanceId, active: 21, archived: 0 }],
    });
    api.listProjectImports.mockResolvedValue({ sources, projects: [scanned] });
    api.listProjectImportThreads.mockResolvedValue({
      threads: [...inline, lastScanned],
      nextCursor: null,
    });
    api.findProjectImportSessions.mockResolvedValue({
      kind: "id",
      hits: [
        {
          project: scanned,
          thread: exact,
          location: "root",
          sourceHome: "~/.codex",
          destinations: [],
        },
      ],
      failedSources: [],
    });
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    await page.getByRole("textbox", { name: "Search imported projects" }).fill(exact.externalId);
    await expect.element(page.getByRole("checkbox", { name: "Select big" })).toBeVisible();
    await page.getByRole("button", { name: "Conversations in big" }).click();
    await expect.element(page.getByText("outside-scan conversation")).toBeVisible();
    await page.getByRole("checkbox", { name: "Select big" }).click();
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("22 imported or already present");
    expect(api.importProject.mock.calls.map(([input]) => input.threadKey)).toEqual(
      [...inline, lastScanned, exact].map(({ key }) => key),
    );
  });

  it("relinks a moved folder to the suggested one", async () => {
    api.listProjectImports.mockResolvedValue({
      sources,
      projects: [
        { ...synara, directoryExists: false, suggestedWorkspaceRoot: "/code/elsewhere/synara" },
      ],
    });
    await render(<ProjectImportPanel onBusyChange={vi.fn()} />);
    await page.getByRole("button", { name: "Locate folder" }).click();
    await expect
      .element(page.getByLabelText("New folder for synara"))
      .toHaveValue("/code/elsewhere/synara");
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("2 imported or already present");
    expect(api.importProject.mock.calls.map(([input]) => input.workspaceRoot)).toEqual([
      "/code/elsewhere/synara",
      "/code/elsewhere/synara",
    ]);
  });
});

describe("project import dialog", () => {
  afterEach(async () => {
    const { useProjectImportDialogStore } =
      await import("../projectImport/projectImportDialogStore");
    useProjectImportDialogStore.setState(useProjectImportDialogStore.getInitialState(), true);
  });

  it.each([
    [1280, 800],
    [1280, 560],
  ])(
    "keeps the list and the footer buttons reachable with 60 projects and many failures at %ix%i",
    async (width, height) => {
      const { ProjectImportDialog } = await import("../projectImport/ProjectImportDialog");
      const { useProjectImportDialogStore } =
        await import("../projectImport/projectImportDialogStore");
      api.listProjectImports.mockResolvedValue({
        sources,
        projects: Array.from({ length: 60 }, (_, index) =>
          project(`project-${String(index).padStart(2, "0")}`, {
            recommended: index < 12,
          }),
        ),
      });
      api.importProject.mockRejectedValue(new Error("Provider unavailable"));
      await page.viewport(width, height);
      useProjectImportDialogStore.getState().openDialog();
      await render(<ProjectImportDialog />);
      await page.getByRole("button", { name: "Import 12 projects" }).click();
      await expect.element(page.getByRole("button", { name: "Retry failed (12)" })).toBeVisible();

      const dialog = page.getByRole("dialog").element().getBoundingClientRect();
      const list = page.getByRole("region", { name: "Projects available to import" }).element();
      const failures = page.getByRole("list", { name: "Import failures" }).element();
      const retry = page.getByRole("button", { name: "Retry failed (12)" }).element();
      const listBox = list.getBoundingClientRect();
      expect(dialog.bottom).toBeLessThanOrEqual(height);
      expect(listBox.height).toBeGreaterThan(80);
      expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
      expect(failures.scrollHeight).toBeGreaterThan(failures.clientHeight);
      for (const element of [failures, retry]) {
        const box = element.getBoundingClientRect();
        expect(box.top).toBeGreaterThanOrEqual(dialog.top);
        expect(box.bottom).toBeLessThanOrEqual(dialog.bottom);
      }
      list.scrollTop = list.scrollHeight;
      await expect
        .element(page.getByRole("checkbox", { name: "Select project-59" }))
        .toBeInViewport();
    },
  );

  it("keeps the dialog open during a durable import and permits closing afterwards", async () => {
    const [{ ProjectImportDialog }, { useProjectImportDialogStore }] = await Promise.all([
      import("../projectImport/ProjectImportDialog"),
      import("../projectImport/projectImportDialogStore"),
    ]);
    let finishImport: ((value: typeof imported) => void) | undefined;
    api.importProject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishImport = resolve;
        }),
    );
    useProjectImportDialogStore.getState().openDialog();
    await render(<ProjectImportDialog />);
    await page.getByRole("button", { name: "Import 1 project" }).click();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(useProjectImportDialogStore.getState().isOpen).toBe(true);
    finishImport?.(imported);
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("2 imported or already present");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(useProjectImportDialogStore.getState().isOpen).toBe(false);
  });
});
