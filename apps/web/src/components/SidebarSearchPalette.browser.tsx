import "../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ComponentProps, useState } from "react";
import { render } from "vitest-browser-react";

import { SidebarSearchPalette, type SidebarSearchPaletteMode } from "./SidebarSearchPalette";
import type { SidebarSearchProject, SidebarSearchThread } from "./SidebarSearchPalette.logic";
import type { ThreadImportTarget } from "../lib/threadImport";

const searchThreads = vi.hoisted(() => vi.fn());
const importApi = vi.hoisted(() => ({
  findProjectImportSessions: vi.fn(),
  importProject: vi.fn(),
  getShellSnapshot: vi.fn(),
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({ orchestration: { searchThreads } }),
  ensureNativeApi: () => ({ orchestration: importApi, dialogs: { pickFolder: vi.fn() } }),
}));

beforeEach(() => {
  importApi.findProjectImportSessions
    .mockReset()
    .mockResolvedValue({ kind: "recent", hits: [], failedSources: [] });
  importApi.importProject.mockReset();
  importApi.getShellSnapshot.mockReset().mockRejectedValue(new Error("offline"));
});

const thread: SidebarSearchThread = {
  id: "thread-1",
  title: "Fix login flow",
  projectId: "project-1",
  projectName: "Dashboard",
  projectRemoteName: "acme/control-panel",
  spaceName: "Client work",
  provider: "codex",
  createdAt: "2026-09-16T12:00:00Z",
  messages: [{ text: "Check the expired session token" }],
};

async function renderPalette(
  searchThread: SidebarSearchThread = thread,
  overrides: Partial<ComponentProps<typeof SidebarSearchPalette>> = {},
) {
  const onOpenThread = vi.fn();
  const onOpenProject = vi.fn();
  const onOpenSettings = vi.fn();
  const onOpenChange = vi.fn();
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <SidebarSearchPalette
        open
        mode="search"
        onModeChange={vi.fn()}
        onOpenChange={onOpenChange}
        actions={[]}
        projects={overrides.projects ?? []}
        threads={overrides.threads ?? [searchThread]}
        onCreateChat={vi.fn()}
        onCreateThread={vi.fn()}
        onAddProjectPath={vi.fn().mockResolvedValue(undefined)}
        homeDir={null}
        onOpenSettings={onOpenSettings}
        onOpenFeedback={vi.fn()}
        onOpenUsageSettings={vi.fn()}
        onOpenProject={onOpenProject}
        onOpenThread={onOpenThread}
        importTargets={[]}
        onImportThread={vi.fn().mockResolvedValue(undefined)}
        onImportProjects={vi.fn()}
        onOpenImportedThread={vi.fn()}
        {...overrides}
      />
    </QueryClientProvider>,
  );
  return { onOpenThread, onOpenProject, onOpenSettings, onOpenChange };
}

const project: SidebarSearchProject = {
  id: thread.projectId,
  name: thread.projectName,
  remoteName: thread.projectRemoteName,
  folderName: "dashboard",
  localName: null,
  cwd: "/work/dashboard",
  spaceName: "",
};
const remoteHost = { environmentId: "mini", name: "Mac mini" };

it.each(["thread", "project"] as const)(
  "keeps colliding %s IDs on different computers independently selectable",
  async (kind) => {
    const callbacks = await renderPalette(thread, {
      threads: kind === "thread" ? [thread, { ...thread, host: remoteHost, messages: [] }] : [],
      projects: kind === "project" ? [project, { ...project, host: remoteHost }] : [],
    });
    await page
      .getByPlaceholder("Search chats or run a command")
      .fill(kind === "thread" ? "login" : "dashboard");
    const title = kind === "thread" ? thread.title : project.name;
    const results = page.getByRole("option", { name: new RegExp(title) });
    await expect.poll(() => results.elements()).toHaveLength(2);
    await page.getByRole("option", { name: new RegExp(`${title}.*Mac mini`) }).click();
    const onOpen = kind === "thread" ? callbacks.onOpenThread : callbacks.onOpenProject;
    const id = kind === "thread" ? thread.id : project.id;
    expect(onOpen).toHaveBeenLastCalledWith(id, remoteHost);
    await results.nth(0).click();
    expect(onOpen).toHaveBeenLastCalledWith(id);
  },
);

it("finds a computer by name and opens its thread with the keyboard", async () => {
  const { onOpenThread } = await renderPalette({ ...thread, host: remoteHost, messages: [] });
  await page.getByPlaceholder("Search chats or run a command").fill("mac mini");
  await expect
    .element(page.getByRole("option", { name: /Fix login flow.*Mac mini/ }))
    .toHaveTextContent("Computer match");
  await userEvent.keyboard("{Enter}");
  expect(onOpenThread).toHaveBeenCalledWith(thread.id, remoteHost);
});

it("keeps unavailable remote results visible without opening or dismissing the palette", async () => {
  const host = { ...remoteHost, unavailable: true };
  const { onOpenThread, onOpenProject, onOpenChange } = await renderPalette(thread, {
    threads: [{ ...thread, host, messages: [] }],
    projects: [{ ...project, host }],
  });
  await page.getByPlaceholder("Search chats or run a command").fill("mac mini");
  const unavailable = page.getByRole("option", { name: /Mac mini.*Unavailable/ });
  await expect.poll(() => unavailable.elements()).toHaveLength(2);
  for (const result of unavailable.elements()) {
    expect(result).toHaveAttribute("aria-disabled", "true");
    result.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  await userEvent.keyboard("{Enter}");
  expect(onOpenThread).not.toHaveBeenCalled();
  expect(onOpenProject).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
});

it("searches settings and opens the matching section and row", async () => {
  const { onOpenSettings, onOpenChange } = await renderPalette();
  await page.getByRole("combobox").fill("base font size");
  const result = page.getByRole("option", { name: /Base font size/ });
  await expect.element(result).toHaveTextContent("Appearance");
  await userEvent.keyboard("{Enter}");
  expect(onOpenSettings).toHaveBeenCalledWith("appearance", {
    target: "setting-base-font-size",
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("opens Keyboard shortcuts from the old keybindings search term without an anchor", async () => {
  const { onOpenSettings } = await renderPalette();
  await page.getByPlaceholder("Search chats or run a command").fill("keybindings");
  await page
    .getByRole("option", { name: "Keyboard shortcuts Keyboard shortcuts", exact: true })
    .click();
  expect(onOpenSettings).toHaveBeenCalledWith("shortcuts", undefined);
});

it("announces no results when nothing matches", async () => {
  await renderPalette();
  await page.getByPlaceholder("Search chats or run a command").fill("zzzzunmatchedzzzz");
  await expect.element(page.getByRole("status")).toHaveTextContent("No results");
  expect(page.getByRole("option").length).toBe(0);
});

it("runs a space command and closes the palette", async () => {
  const run = vi.fn();
  const { onOpenChange } = await renderPalette(thread, {
    actions: [
      {
        id: "switch-space-work",
        label: "Switch to Work",
        description: "Switch space",
        requiresQuery: true,
        run,
      },
    ],
  });
  expect(page.getByRole("option", { name: "Switch to Work" }).length).toBe(0);
  await page.getByPlaceholder("Search chats or run a command").fill("work");
  await page.getByRole("option", { name: "Switch to Work" }).click();
  expect(run).toHaveBeenCalledOnce();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it.each(["control-panel", "Client work"])(
  "explains a thread found by project or space metadata: %s",
  async (query) => {
    const { onOpenThread } = await renderPalette();
    await page.getByPlaceholder("Search chats or run a command").fill(query);

    const result = page.getByRole("option", { name: /Fix login flow/ });
    await expect.element(result).toBeVisible();
    await expect.element(result).toHaveTextContent("Project match");
    // These matches have no message snippet. The matching metadata must still
    // be shown and highlighted instead of returning an unexplained chat title.
    await expect.element(result).toHaveTextContent(query);
    const highlighted = result.element().querySelectorAll("mark");
    expect(Array.from(highlighted, (mark) => mark.textContent).join(" ")).toContain(query);
    await result.click();
    expect(onOpenThread).toHaveBeenCalledWith(thread.id);
  },
);

it("keeps recent and title matches compact, while retaining message snippets", async () => {
  await renderPalette();
  const result = page.getByRole("option", { name: /Fix login flow/ });
  await expect.element(result).toBeVisible();
  await expect.element(result).not.toHaveTextContent(thread.spaceName);
  await expect.element(result).not.toHaveTextContent("Project match");

  const input = page.getByPlaceholder("Search chats or run a command");
  await input.fill("login");
  await expect.element(result).not.toHaveTextContent(thread.spaceName);
  await input.fill("expired");
  await expect.element(result).toHaveTextContent("Check the expired session token");
  await expect.element(result).toHaveTextContent("Chat match");
});

it("finds a thread through server message hits when its messages are not loaded", async () => {
  searchThreads.mockResolvedValue({
    matches: [
      {
        threadId: thread.id,
        excerpt: "The refund webhook retries three times before giving up.",
        matchCount: 2,
      },
    ],
  });
  const { onOpenThread } = await renderPalette({ ...thread, messages: [] });
  await page.getByPlaceholder("Search chats or run a command").fill("webhook retries");

  const result = page.getByRole("option", { name: /Fix login flow/ });
  await expect.element(result).toHaveTextContent("refund webhook retries three times");
  await expect.element(result).toHaveTextContent("2 chat hits");
  expect(searchThreads).toHaveBeenCalledWith({ query: "webhook retries", limit: 50 });
  await result.click();
  expect(onOpenThread).toHaveBeenCalledWith(thread.id);
});

it("shows only unique matching metadata so a space match is not buried behind project names", async () => {
  await renderPalette({ ...thread, projectRemoteName: thread.projectName });
  const input = page.getByPlaceholder("Search chats or run a command");
  await input.fill("Dashboard");
  const result = page.getByRole("option", { name: /Fix login flow/ });
  await expect.element(result).toHaveTextContent("Project match");
  // One occurrence in the compact header, one highlighted match explanation.
  expect(result.element().textContent?.match(/Dashboard/g)).toHaveLength(2);
  await expect.element(result).not.toHaveTextContent(thread.spaceName);
  await input.fill("  cLiEnT   work  ");
  await expect.element(result).toHaveTextContent("Client work");
  expect(result.element().textContent?.match(/Dashboard/g)).toHaveLength(1);
});

it("opens a source page for importing projects and hands the chosen source to the caller", async () => {
  const onImportProjects = vi.fn();
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient();
  function StatefulPalette() {
    const [mode, setMode] = useState<SidebarSearchPaletteMode>("search");
    return (
      <QueryClientProvider client={queryClient}>
        <SidebarSearchPalette
          open
          mode={mode}
          onModeChange={setMode}
          onOpenChange={onOpenChange}
          actions={[
            {
              id: "import-projects",
              label: "Import projects from…",
              description: "Bring Codex and Claude Code projects into Synara.",
              keywords: ["import"],
            },
          ]}
          projects={[]}
          threads={[]}
          onCreateChat={vi.fn()}
          onCreateThread={vi.fn()}
          onAddProjectPath={vi.fn().mockResolvedValue(undefined)}
          homeDir={null}
          onOpenSettings={vi.fn()}
          onOpenFeedback={vi.fn()}
          onOpenUsageSettings={vi.fn()}
          onOpenProject={vi.fn()}
          onOpenThread={vi.fn()}
          importTargets={[]}
          onImportThread={vi.fn().mockResolvedValue(undefined)}
          onImportProjects={onImportProjects}
          onOpenImportedThread={vi.fn()}
        />
      </QueryClientProvider>
    );
  }
  await render(<StatefulPalette />);

  await page.getByRole("option", { name: "Import projects from…" }).click();
  // Entering the page must not close the palette or start an import yet.
  expect(onOpenChange).not.toHaveBeenCalled();
  await expect.element(page.getByPlaceholder("Import projects from…")).toBeVisible();
  await expect.element(page.getByRole("option", { name: "From Codex", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "From Claude Code and Codex" }))
    .toBeVisible();

  await page.getByRole("option", { name: "From Claude Code", exact: true }).click();
  expect(onImportProjects).toHaveBeenCalledWith(["claudeAgent"]);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

// Import targets of the other agents must stay readable when several provider
// accounts share a narrow command palette. Codex and Claude Code accounts are
// not listed: their chats are found by the project-import lookup.
const MANY_IMPORT_TARGETS = [
  { provider: "codex", instanceId: "codex", label: "Personal Codex" },
  { provider: "claudeAgent", instanceId: "claude_work", label: "Work Claude" },
  { provider: "cursor", instanceId: "cursor", label: "Default Cursor" },
  { provider: "cursor", instanceId: "cursor_work", label: "Work Cursor" },
  { provider: "cursor", instanceId: "cursor_client", label: "Client Cursor" },
  { provider: "droid", instanceId: "droid", label: "Default Droid" },
  { provider: "droid", instanceId: "droid_work", label: "Work Droid" },
  { provider: "opencode", instanceId: "opencode", label: "Default OpenCode" },
  { provider: "opencode", instanceId: "opencode_work", label: "Work OpenCode" },
  { provider: "omp", instanceId: "omp", label: "Default Oh My Pi" },
] as const satisfies ReadonlyArray<ThreadImportTarget>;
const LEGACY_IMPORT_TARGET_COUNT = 8;

const IMPORT_TARGET_VIEWPORTS = [
  { width: 320, height: 700, expectedColumns: 1 },
  { width: 800, height: 700, expectedColumns: 2 },
] as const;

describe("SidebarSearchPalette import targets", () => {
  for (const viewport of IMPORT_TARGET_VIEWPORTS) {
    it(`keeps many account identities usable at ${viewport.width}px`, async () => {
      await page.viewport(viewport.width, viewport.height);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const screen = await render(
        <QueryClientProvider client={queryClient}>
          <SidebarSearchPalette
            open
            mode="import"
            onModeChange={vi.fn()}
            onOpenChange={vi.fn()}
            actions={[]}
            projects={[]}
            threads={[]}
            onCreateChat={vi.fn()}
            onCreateThread={vi.fn()}
            onAddProjectPath={async () => {}}
            homeDir={null}
            onOpenSettings={vi.fn()}
            onOpenFeedback={vi.fn()}
            onOpenUsageSettings={vi.fn()}
            onOpenProject={vi.fn()}
            onOpenThread={vi.fn()}
            importTargets={MANY_IMPORT_TARGETS}
            onImportThread={vi.fn()}
            onImportProjects={vi.fn()}
            onOpenImportedThread={vi.fn()}
          />
        </QueryClientProvider>,
      );

      try {
        await page.getByRole("option", { name: /Other agents \(Cursor, Droid, OpenCode/ }).click();
        const targetGroup = page.getByRole("radiogroup", { name: "Provider account" });
        await expect.element(targetGroup).toBeInTheDocument();
        expect(page.getByRole("radio").length).toBe(LEGACY_IMPORT_TARGET_COUNT);
        for (const label of ["Default Cursor", "Work Droid", "Work OpenCode"]) {
          await expect.element(page.getByText(label, { exact: true })).toBeInTheDocument();
        }
        expect(page.getByText("Personal Codex", { exact: true }).length).toBe(0);

        const groupElement = targetGroup.element();
        const groupRect = groupElement.getBoundingClientRect();
        const gridTrackWidths = getComputedStyle(groupElement)
          .gridTemplateColumns.split(" ")
          .map((track) => Number.parseFloat(track));
        expect(gridTrackWidths).toHaveLength(viewport.expectedColumns);
        expect(groupElement.scrollWidth).toBeLessThanOrEqual(groupElement.clientWidth + 1);
        expect(groupElement.scrollHeight).toBeGreaterThan(groupElement.clientHeight);
        const options = groupElement.querySelectorAll<HTMLElement>("[role='radio']");
        for (const [index, option] of Array.from(options).entries()) {
          const optionRect = option.getBoundingClientRect();
          const trackWidth = gridTrackWidths[index % viewport.expectedColumns];
          if (trackWidth === undefined) {
            throw new Error("Missing computed import-target grid track");
          }
          expect(Math.abs(optionRect.width - trackWidth)).toBeLessThanOrEqual(1);
          expect(optionRect.height).toBeGreaterThanOrEqual(44);
          expect(optionRect.left).toBeGreaterThanOrEqual(groupRect.left - 1);
          expect(optionRect.right).toBeLessThanOrEqual(groupRect.right + 1);
        }

        const workCursor = page.getByRole("radio", { name: /Work Cursor.*Cursor/ });
        const workOpenCode = page.getByRole("radio", { name: /Work OpenCode.*OpenCode/ });
        await workCursor.click();
        await expect.element(workCursor).toHaveAttribute("aria-checked", "true");
        await workOpenCode.click();
        await expect.element(workOpenCode).toHaveAttribute("aria-checked", "true");
        await expect.element(workCursor).toHaveAttribute("aria-checked", "false");
      } finally {
        await screen.unmount();
        queryClient.clear();
        await page.viewport(1280, 720);
      }
    });
  }
});

const CHAT_ID = "7f9c2f60-1111-4a2b-9c3d-8e5f6a7b8c9d";

function importHit(overrides: {
  providerInstanceId?: string;
  accountLabel?: string;
  sourceHome?: string;
  directoryExists?: boolean;
  location?: "root" | "subfolder" | "worktree" | "elsewhere";
  destinations?: ReadonlyArray<{ providerInstanceId: string; accountLabel?: string }>;
}) {
  const providerInstanceId = overrides.providerInstanceId ?? "claudeAgent";
  return {
    thread: {
      key: `claudeAgent:${providerInstanceId}:${CHAT_ID}`,
      provider: "claudeAgent",
      providerInstanceId,
      ...(overrides.accountLabel ? { accountLabel: overrides.accountLabel } : {}),
      externalId: CHAT_ID,
      title: "Fix reconnect loop",
      cwd: "/code/synara/apps/web",
      createdAt: "2026-11-20T10:00:00.000Z",
      updatedAt: "2026-11-29T10:00:00.000Z",
      archived: false,
      alreadyImported: false,
    },
    sourceHome: overrides.sourceHome ?? "~/.claude",
    project: {
      key: "folder:/code/synara",
      title: "synara",
      workspaceRoot: "/code/synara",
      directoryExists: overrides.directoryExists ?? true,
      existingProjectId: null,
    },
    location: overrides.location ?? "subfolder",
    destinations: overrides.destinations ?? [
      {
        providerInstanceId,
        ...(overrides.accountLabel ? { accountLabel: overrides.accountLabel } : {}),
      },
    ],
  };
}

describe("SidebarSearchPalette chat import", () => {
  async function renderImport() {
    const onOpenImportedThread = vi.fn();
    const onOpenChange = vi.fn();
    const onImportProjects = vi.fn();
    await renderPalette(thread, {
      mode: "import",
      importTargets: [{ provider: "claudeAgent", instanceId: "claudeAgent", label: "Claude" }],
      onOpenImportedThread,
      onOpenChange,
      onImportProjects,
    });
    return { onOpenImportedThread, onOpenChange, onImportProjects };
  }

  it("lists recent conversations, then resolves a resume command and imports it with Enter", async () => {
    importApi.findProjectImportSessions.mockImplementation(async ({ query }: { query: string }) =>
      query
        ? { kind: "id", hits: [importHit({})], failedSources: [] }
        : { kind: "recent", hits: [importHit({ location: "root" })], failedSources: [] },
    );
    importApi.importProject.mockResolvedValue({
      projectId: "project",
      threadId: "imported-thread",
      status: "imported",
    });
    const { onOpenImportedThread, onOpenChange } = await renderImport();
    await expect
      .element(page.getByRole("option", { name: /Fix reconnect loop.*Claude Code · synara/ }))
      .toBeVisible();
    expect(page.getByRole("option", { name: /Other agents/ }).length).toBe(0);

    await page.getByRole("combobox").fill(`claude --resume ${CHAT_ID}`);
    await expect.element(page.getByText("Found in 1 account")).toBeVisible();
    await expect.element(page.getByText("~/.claude", { exact: true })).toBeVisible();
    await expect.element(page.getByText("/code/synara/apps/web")).toBeVisible();
    await expect.element(page.getByText("subfolder")).toBeVisible();
    await expect.element(page.getByText("synara (new project)")).toBeVisible();
    // A single possible account offers no choice.
    expect(page.getByRole("button", { name: /^Continues with/ }).elements()).toHaveLength(0);
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => expect(onOpenImportedThread).toHaveBeenCalledWith("imported-thread"));
    expect(importApi.importProject).toHaveBeenCalledWith({
      projectKey: "folder:/code/synara",
      threadKey: `claudeAgent:claudeAgent:${CHAT_ID}`,
      session: { provider: "claudeAgent", providerInstanceId: "claudeAgent", externalId: CHAT_ID },
    });
    expect(importApi.findProjectImportSessions).toHaveBeenLastCalledWith({
      query: `claude --resume ${CHAT_ID}`,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("lists one row per account when an ID lives in several stores", async () => {
    importApi.findProjectImportSessions.mockImplementation(async ({ query }: { query: string }) =>
      query
        ? {
            kind: "id",
            hits: [
              importHit({}),
              importHit({
                providerInstanceId: "claude_work",
                accountLabel: "Work",
                sourceHome: "~/.claude-work",
              }),
            ],
            failedSources: [],
          }
        : { kind: "recent", hits: [], failedSources: [] },
    );
    await renderImport();
    await page.getByRole("combobox").fill(CHAT_ID);
    await page.getByRole("option", { name: /Claude Code · Work/ }).click();
    await expect.element(page.getByText("Found in 2 accounts")).toBeVisible();
    await expect.element(page.getByText("~/.claude-work", { exact: true })).toBeVisible();
  });

  it("lets the copy continue with another account from the card's Account row", async () => {
    importApi.findProjectImportSessions.mockImplementation(async ({ query }: { query: string }) =>
      query
        ? {
            kind: "id",
            hits: [
              importHit({
                destinations: [
                  { providerInstanceId: "claudeAgent" },
                  { providerInstanceId: "claude_work", accountLabel: "Work" },
                ],
              }),
            ],
            failedSources: [],
          }
        : { kind: "recent", hits: [], failedSources: [] },
    );
    importApi.importProject.mockResolvedValue({
      projectId: "project",
      threadId: "imported-thread",
      status: "imported",
    });
    const { onOpenImportedThread } = await renderImport();
    await page.getByRole("combobox").fill(CHAT_ID);
    await page.getByRole("button", { name: "Continues with Claude Code", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Claude Code · Work" }).click();
    await expect.element(page.getByRole("button", { name: "Continues with Work" })).toBeVisible();
    // The account it was found in, and its store, stay shown.
    await expect.element(page.getByText("~/.claude", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Import chat/ }).click();

    await vi.waitFor(() => expect(onOpenImportedThread).toHaveBeenCalledWith("imported-thread"));
    expect(importApi.importProject).toHaveBeenCalledWith({
      projectKey: "folder:/code/synara",
      threadKey: `claudeAgent:claudeAgent:${CHAT_ID}`,
      session: { provider: "claudeAgent", providerInstanceId: "claudeAgent", externalId: CHAT_ID },
      destinationProviderInstanceId: "claude_work",
    });
  });

  it("offers to locate a moved folder or import the history alone", async () => {
    importApi.findProjectImportSessions.mockImplementation(async ({ query }: { query: string }) =>
      query
        ? { kind: "id", hits: [importHit({ directoryExists: false })], failedSources: [] }
        : { kind: "recent", hits: [], failedSources: [] },
    );
    importApi.importProject.mockResolvedValue({
      projectId: "project",
      threadId: "history-only",
      status: "imported",
    });
    const { onOpenImportedThread } = await renderImport();
    await page.getByRole("combobox").fill(CHAT_ID);
    await expect.element(page.getByRole("button", { name: "Locate folder" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Import chat/ })).toBeDisabled();
    await page.getByRole("button", { name: "History only" }).click();
    await vi.waitFor(() => expect(onOpenImportedThread).toHaveBeenCalledWith("history-only"));
    expect(importApi.importProject.mock.calls[0]![0]).not.toHaveProperty("workspaceRoot");
  });
});
