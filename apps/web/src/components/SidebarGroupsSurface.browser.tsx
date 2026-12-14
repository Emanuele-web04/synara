// FILE: SidebarGroupsSurface.browser.tsx
// Purpose: Verifies the Groups sidebar surface — empty state, group expansion,
//          coordinator row ordering, and legacy Studio container adoption.
// Layer: Browser UI test

import "../index.css";

import { ProjectId, ThreadId, type ProjectAgentSummary } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

const harness = vi.hoisted(() => ({
  configure: vi.fn(),

  dispatchCommand: vi.fn(async (_command: unknown) => ({ sequence: 1 })),
  listSummaries: vi.fn(
    async (): Promise<{ summaries: ProjectAgentSummary[] }> => ({ summaries: [] }),
  ),
  automationListeners: new Set<(event: unknown) => void>(),
}));

const api = {
  projectAgent: {
    configure: harness.configure,
    listSummaries: harness.listSummaries,
    onEvent: () => () => {},
  },
  automation: {
    onEvent: (listener: (event: unknown) => void) => {
      harness.automationListeners.add(listener);
      return () => {
        harness.automationListeners.delete(listener);
      };
    },
  },
  orchestration: {
    dispatchCommand: harness.dispatchCommand,
    getShellSnapshot: async () => {
      const created = harness.dispatchCommand.mock.calls.at(-1)?.[0] as { projectId: ProjectId };
      return {
        projects: [
          {
            id: created.projectId,
            kind: "group",
            title: "Atlas",
            workspaceRoot: GROUPS_ROOT + "/atlas",
          },
        ],
        threads: [],
        snapshotSequence: 1,
      };
    },
  },
};

vi.mock("../nativeApi", () => ({
  readNativeApi: () => api,
  ensureNativeApi: () => api,
  readNativeApiServerCapability: () => false,
  onNativeApiServerCapabilitiesChange: () => () => {},
}));

import { useStore } from "../store";
import { usePinnedProjectAgentsStore } from "../pinnedProjectAgentsStore";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import { useProjectAgentSummariesStore } from "./chat/project/useProjectAgentSummaries";

import { isGroupContainerProject } from "../lib/groupProjects";
import type { Project, SidebarThreadSummary } from "../types";
import { SidebarProvider } from "./ui/sidebar";
import {
  resetStudioAdoptionDispatchedIdsForTests,
  SidebarGroupsSurface,
} from "./SidebarGroupsSurface";
import type { SidebarDerivedProjectData } from "./Sidebar.logic";

const GROUPS_ROOT = "/Users/tester/Groups";
const GROUP_A_ID = ProjectId.makeUnsafe("group-a");
const GROUP_B_ID = ProjectId.makeUnsafe("group-b");
const STUDIO_ID = ProjectId.makeUnsafe("studio-legacy");
const THREAD_A = ThreadId.makeUnsafe("thread-a");

function makeGroupProject(input: {
  id: ProjectId;
  kind: Project["kind"];
  name: string;
  cwd: string;
  expanded?: boolean;
}): Project {
  return {
    id: input.id,
    kind: input.kind,
    name: input.name,
    remoteName: input.name,
    folderName: input.name,
    localName: null,
    cwd: input.cwd,
    defaultModelSelection: null,
    expanded: input.expanded ?? false,
    scripts: [],
  };
}

function makeThreadSummary(
  id: ThreadId,
  projectId: ProjectId,
  title: string,
): SidebarThreadSummary {
  return {
    id,
    projectId,
    title,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    latestUserMessageAt: null,
    lastVisitedAt: null,
    archivedAt: null,
    sidechatSourceThreadId: null,
  } as unknown as SidebarThreadSummary;
}

function projectData(thread: SidebarThreadSummary): SidebarDerivedProjectData {
  return {
    allProjectThreadCount: 1,
    projectThreads: [thread],
    orderedProjectThreadIds: [thread.id],
    visibleEntries: [{ kind: "thread", rowId: thread.id, thread }],
    threadListExtraPages: 0,
    canShowMoreThreads: false,
    canShowLessThreads: false,
    activeEntryId: null,
    projectStatus: null,
  };
}

function emptyProjectData(): SidebarDerivedProjectData {
  return {
    allProjectThreadCount: 0,
    projectThreads: [],
    orderedProjectThreadIds: [],
    visibleEntries: [],
    threadListExtraPages: 0,
    canShowMoreThreads: false,
    canShowLessThreads: false,
    activeEntryId: null,
    projectStatus: null,
  };
}

const PATHS = {
  homeDir: "/Users/tester",
  chatWorkspaceRoot: "/Users/tester/Chats",
  studioWorkspaceRoot: "/Users/tester/Studio",
  groupsWorkspaceRoot: GROUPS_ROOT,
};

function Harness(props: { threadsHydrated: boolean; callbacks: Callbacks }) {
  const projects = useStore((state) => state.projects);
  const groupProjects = projects.filter((project) => isGroupContainerProject(project, PATHS));
  return (
    <SidebarProvider>
      <SidebarGroupsSurface
        defaultModelSelection={{ provider: "codex", model: "gpt-5-codex" }}
        groupProjects={groupProjects}
        projectSidebarDataById={props.callbacks.dataById}
        threadsHydrated={props.threadsHydrated}
        visualActiveThreadId={null}
        threadSortMenuProps={{
          threadSortOrder: "updated_at",
          onThreadSortOrderChange: () => {},
          threadAttentionFirst: true,
          onThreadAttentionFirstChange: () => {},
        }}
        renderThreadRow={(thread) => (
          <li key={thread.id} data-testid={`thread-row-${thread.id}`}>
            {thread.title}
          </li>
        )}
        renderListSectionHeader={(label) => <div data-testid="section-header">{label}</div>}
        renderPinnedThreadsSection={() => null}
        onOpenThread={props.callbacks.onOpenThread}
        onOpenGroupSettings={props.callbacks.onOpenGroupSettings}
        onProjectContextMenu={props.callbacks.onProjectContextMenu}
      />
    </SidebarProvider>
  );
}

interface Callbacks {
  dataById: ReadonlyMap<ProjectId, SidebarDerivedProjectData>;
  onOpenThread: (threadId: ThreadId) => void;
  onOpenGroupSettings: (projectId: ProjectId, mode: "onboarding" | "edit") => void;
  onProjectContextMenu: (projectId: ProjectId, position: { x: number; y: number }) => void;
}

function makeCallbacks(
  dataById: ReadonlyMap<ProjectId, SidebarDerivedProjectData> = new Map(),
): Callbacks {
  return {
    dataById,
    onOpenThread: vi.fn(),
    onOpenGroupSettings: vi.fn(),
    onProjectContextMenu: vi.fn(),
  };
}

async function waitForText(text: string): Promise<HTMLElement> {
  let found: HTMLElement | null = null;
  await vi.waitFor(
    () => {
      found =
        Array.from(document.querySelectorAll<HTMLElement>("*")).find(
          (el) => el.children.length === 0 && el.textContent?.trim() === text,
        ) ?? null;
      expect(found, document.body.innerHTML.slice(0, 2500)).not.toBeNull();
    },
    { timeout: 5000 },
  );
  return found!;
}

async function mount(props: {
  projects: Project[];
  threadsHydrated: boolean;
  dataById?: ReadonlyMap<ProjectId, SidebarDerivedProjectData>;
}) {
  const callbacks = makeCallbacks(
    props.dataById ??
      new Map(
        props.projects.map((project) => [
          project.id,
          project.id === GROUP_A_ID
            ? projectData(makeThreadSummary(THREAD_A, GROUP_A_ID, "Chat one"))
            : emptyProjectData(),
        ]),
      ),
  );
  useStore.setState({ projects: props.projects, threadsHydrated: props.threadsHydrated });
  if (mountedRoot) {
    await mountedRoot.unmount();
    mountedRoot = null;
  }
  mountedRoot = await render(
    <Harness threadsHydrated={props.threadsHydrated} callbacks={callbacks} />,
  );
  return { mounted: mountedRoot, callbacks };
}

let mountedRoot: { unmount(): void | Promise<void> } | null = null;

describe("SidebarGroupsSurface", () => {
  beforeEach(() => {
    harness.configure.mockReset();

    harness.dispatchCommand.mockClear();
    harness.listSummaries.mockReset();
    harness.listSummaries.mockResolvedValue({ summaries: [] });
    harness.automationListeners.clear();
    resetStudioAdoptionDispatchedIdsForTests();
    useStore.setState({ projects: [], threadsHydrated: true });
    useProjectAgentSummariesStore.setState({ summariesByProjectId: new Map(), loaded: true });
    usePinnedProjectAgentsStore.setState({ pinnedProjectAgentIds: [] });
    useWorkspacePathsStore.setState(PATHS);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await page.viewport(1280, 800);
    await mountedRoot?.unmount();
    mountedRoot = null;
  });

  it.each([false, true])(
    "creates one container without starting a turn (retry after lost setup reply: %s)",
    async (retry) => {
      const { callbacks } = await mount({ projects: [], threadsHydrated: true });
      vi.spyOn(useStore.getState(), "syncServerShellSnapshot").mockImplementation(() => {});
      harness.configure.mockImplementation(async ({ projectId }) => ({
        projectId,
        config: { projectId, coordinatorThreadId: THREAD_A, coordinatorName: "Atlas", revision: 1 },
        linkedProjectIds: [],
        coordinatorStatus: "idle",
      }));
      if (retry) harness.configure.mockRejectedValueOnce(new Error("Connection lost"));
      await page.getByRole("button", { name: "New hub", exact: true }).click();
      await page.getByRole("textbox", { name: "New hub" }).fill("Atlas");
      await page.getByRole("textbox", { name: "Goal (optional)" }).fill("Ship the guide");
      await page.getByRole("textbox", { name: "Instructions (optional)" }).fill("Keep it short");
      await page.getByRole("button", { name: "Create hub" }).click();
      if (retry) {
        await vi.waitFor(() => expect(harness.configure).toHaveBeenCalledTimes(1));
        expect(callbacks.onOpenThread).not.toHaveBeenCalled();
        await page.getByRole("button", { name: "Create hub" }).click();
        await vi.waitFor(() =>
          expect(harness.configure.mock.calls[1]).toEqual(harness.configure.mock.calls[0]),
        );
      }
      await vi.waitFor(() => expect(callbacks.onOpenThread).toHaveBeenCalledWith(THREAD_A));
      expect(harness.configure).toHaveBeenCalledTimes(retry ? 2 : 1);
      expect(harness.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          goal: "Ship the guide",
          importedInstructions: "Keep it short",
          expectedRevision: 0,
          coordinatorModelSelection: { provider: "codex", model: "gpt-5-codex" },
        }),
      );
      expect(callbacks.onOpenGroupSettings).not.toHaveBeenCalled();
      expect(harness.dispatchCommand).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: "project.create", title: "Atlas" }),
      );
    },
  );

  it("finishes the Hub it already created when setup is retried under a new name", async () => {
    const { callbacks } = await mount({ projects: [], threadsHydrated: true });
    vi.spyOn(useStore.getState(), "syncServerShellSnapshot").mockImplementation(() => {});
    harness.configure.mockImplementation(async ({ projectId }) => ({
      projectId,
      config: { projectId, coordinatorThreadId: THREAD_A, coordinatorName: "Atlas", revision: 1 },
      linkedProjectIds: [],
      coordinatorStatus: "idle",
    }));
    harness.configure.mockRejectedValueOnce(new Error("Connection lost"));
    await page.getByRole("button", { name: "New hub", exact: true }).click();
    await page.getByRole("textbox", { name: "New hub" }).fill("Atlas");
    await page.getByRole("button", { name: "Create hub" }).click();
    await vi.waitFor(() => expect(harness.configure).toHaveBeenCalledTimes(1));
    await page.getByRole("textbox", { name: "New hub" }).fill("Atlas Docs");
    await page.getByRole("button", { name: "Create hub" }).click();
    await vi.waitFor(() => expect(callbacks.onOpenThread).toHaveBeenCalledWith(THREAD_A));

    const commands = harness.dispatchCommand.mock.calls.map(
      ([command]) => command as { type: string; projectId: ProjectId; title: string },
    );
    const projectId = commands[0]!.projectId;
    expect(commands.map(({ type, projectId, title }) => ({ type, projectId, title }))).toEqual([
      { type: "project.create", projectId, title: "Atlas" },
      { type: "project.meta.update", projectId, title: "Atlas Docs" },
    ]);
    expect(harness.configure.mock.calls.map(([input]) => input.projectId)).toEqual([
      projectId,
      projectId,
    ]);
  });

  it("shows the Hubs empty state before and after hydration", async () => {
    await mount({ projects: [], threadsHydrated: false });
    await waitForText("Loading hubs…");

    await mount({ projects: [], threadsHydrated: true });
    await waitForText("No hubs yet");
  });

  it("shows the coordinator as the hub row and expands its chats from the chevron", async () => {
    const group = makeGroupProject({
      id: GROUP_A_ID,
      kind: "group",
      name: "Team Alpha",
      cwd: `${GROUPS_ROOT}/team-alpha`,
    });
    await mount({ projects: [group], threadsHydrated: true });

    let toggle: HTMLButtonElement | null = null;
    await vi.waitFor(
      () => {
        toggle = document.querySelector<HTMLButtonElement>(
          'button[aria-label="Show threads in Team Alpha"]',
        );
        expect(toggle).not.toBeNull();
      },
      { timeout: 5000 },
    );
    expect(toggle!.getAttribute("aria-expanded")).toBe("false");

    // The group row itself is the (unconfigured) coordinator: no folder row.
    const headerLabel = await waitForText("Team Alpha");
    const headerRow = headerLabel.closest<HTMLElement>("button");
    expect(headerRow?.getAttribute("aria-label")).toBe("Set up coordinator for Team Alpha");
    expect(headerRow?.closest("[inert]")).toBeNull();

    // Chats stay mounted but inert while collapsed.
    const collapsedChat = await waitForText("Chat one");
    expect(collapsedChat.closest("[inert]")).not.toBeNull();

    toggle!.click();
    await vi.waitFor(() => {
      expect(
        useStore.getState().projects.find((project) => project.id === GROUP_A_ID)?.expanded,
      ).toBe(true);
    });
    const chat = await waitForText("Chat one");
    expect(chat.closest("[inert]")).toBeNull();
    expect(
      headerRow!.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("labels a configured coordinator and opens its thread", async () => {
    const coordinatorThreadId = ThreadId.makeUnsafe("coordinator-thread");
    const group = makeGroupProject({
      id: GROUP_A_ID,
      kind: "group",
      name: "Team Alpha",
      cwd: `${GROUPS_ROOT}/team-alpha`,
      expanded: true,
    });
    harness.listSummaries.mockResolvedValue({
      summaries: [
        {
          projectId: GROUP_A_ID,
          configured: true,
          coordinatorName: "Team lead",
          coordinatorThreadId,
          coordinatorIcon: null,
          coordinatorColor: null,
          coordinatorStatus: "idle",
          revision: 1,
        },
      ],
    });
    const { callbacks } = await mount({ projects: [group], threadsHydrated: true });

    const coordinatorRow = await waitForText("Team lead");
    coordinatorRow.click();
    await vi.waitFor(() => {
      expect(callbacks.onOpenThread).toHaveBeenCalledWith(coordinatorThreadId);
    });
  });

  it.each([390, 1280])(
    "keeps a collapsed hub expandable by pointer at %i pixels",
    async (width) => {
      await page.viewport(width, 800);
      const group = makeGroupProject({
        id: GROUP_A_ID,
        kind: "group",
        name: "Team Alpha",
        cwd: `${GROUPS_ROOT}/team-alpha`,
        expanded: false,
      });
      const data = projectData(makeThreadSummary(THREAD_A, GROUP_A_ID, "Chat one"));
      // Collapsed hubs omit their rows when no thread inside them is active.
      data.visibleEntries = [];
      await mount({
        projects: [group],
        threadsHydrated: true,
        dataById: new Map([[GROUP_A_ID, data]]),
      });

      await waitForText("Team Alpha");
      const toggle = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Show threads in Team Alpha"]',
      );
      expect(toggle).not.toBeNull();
      expect(getComputedStyle(toggle!).visibility).toBe("visible");
      expect(toggle!.tabIndex).toBe(0);
      expect(toggle!.getAttribute("aria-expanded")).toBe("false");
      if (width >= 768) await userEvent.hover(toggle!.parentElement!);
      await page.getByRole("button", { name: "Show threads in Team Alpha", exact: true }).click();
      await vi.waitFor(() => {
        expect(toggle!.getAttribute("aria-expanded")).toBe("true");
        expect(
          useStore.getState().projects.find((project) => project.id === GROUP_A_ID)?.expanded,
        ).toBe(true);
      });
    },
  );

  it("shows just the coordinator row for a hub with no chats", async () => {
    const group = makeGroupProject({
      id: GROUP_B_ID,
      kind: "group",
      name: "Empty Team",
      cwd: `${GROUPS_ROOT}/empty-team`,
      expanded: true,
    });
    await mount({ projects: [group], threadsHydrated: true });

    const coordinatorRow = await waitForText("Empty Team");
    expect(coordinatorRow.closest("[inert]")).toBeNull();
    // With no chats the expand chevron is hidden.
    const toggle = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Hide threads in Empty Team"]',
    );
    expect(toggle?.classList.contains("invisible")).toBe(true);
    // The coordinator starts a group's threads — no per-group new-chat affordance
    // and no empty-list placeholder row below it.
    expect(
      Array.from(document.querySelectorAll<HTMLElement>("*")).find(
        (el) => el.children.length === 0 && el.textContent?.trim() === "New hub chat",
      ),
    ).toBeUndefined();
    expect(
      Array.from(document.querySelectorAll<HTMLElement>("*")).find(
        (el) => el.children.length === 0 && el.textContent?.trim() === "No hub chats yet",
      ),
    ).toBeUndefined();
    expect(
      document.querySelector<HTMLButtonElement>('button[aria-label*="New hub chat"]'),
    ).toBeNull();
  });

  it("announces the needs-you dot through the row's accessible name", async () => {
    const group = makeGroupProject({
      id: GROUP_A_ID,
      kind: "group",
      name: "Team Alpha",
      cwd: `${GROUPS_ROOT}/team-alpha`,
    });
    const waiting = makeThreadSummary(THREAD_A, GROUP_A_ID, "Chat one");
    waiting.hasPendingApprovals = true;
    useStore.setState({ sidebarThreadSummaryById: { [THREAD_A]: waiting } });
    await mount({ projects: [group], threadsHydrated: true });

    await vi.waitFor(() => {
      const row = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent?.includes("A thread needs you"),
      );
      expect(row, document.body.innerHTML.slice(0, 2500)).not.toBeUndefined();
      expect(row?.textContent).toContain("Team Alpha");
    });
  });

  it.each(["approval", "recovery"] as const)(
    "tracks %s attention from owned workers in linked repositories",
    async (attention) => {
      const group = makeGroupProject({
        id: GROUP_A_ID,
        kind: "group",
        name: "Team Alpha",
        cwd: `${GROUPS_ROOT}/team-alpha`,
      });
      const repoId = ProjectId.makeUnsafe("linked-repository");
      const workerId = ThreadId.makeUnsafe("linked-worker");
      const worker = makeThreadSummary(workerId, repoId, "Fix login");
      worker.hasPendingApprovals = attention === "approval";
      const unrelated = makeThreadSummary(THREAD_A, repoId, "Unrelated work");
      unrelated.hasPendingApprovals = true;
      harness.listSummaries.mockResolvedValue({
        summaries: [
          {
            projectId: GROUP_A_ID,
            configured: true,
            coordinatorName: "Team Alpha",
            coordinatorThreadId: ThreadId.makeUnsafe("coordinator-thread"),
            coordinatorIcon: null,
            coordinatorColor: null,
            coordinatorStatus: "idle",
            revision: 1,
            memberThreadIds: [workerId],
            needsYouThreadIds: attention === "recovery" ? [workerId] : [],
          },
        ],
      });
      useStore.setState({
        sidebarThreadSummaryById: { [workerId]: worker, [THREAD_A]: unrelated },
      });
      await mount({ projects: [group], threadsHydrated: true });
      await waitForText("A thread needs you");

      useStore.setState({
        sidebarThreadSummaryById: {
          [workerId]: { ...worker, archivedAt: "2026-01-02T00:00:00.000Z" },
          [THREAD_A]: unrelated,
        },
      });
      await vi.waitFor(() => {
        expect(document.querySelector('[title="A thread needs you"]')).toBeNull();
      });
    },
  );

  it("re-lists summaries when a coordinator automation event lands while closed", async () => {
    const group = makeGroupProject({
      id: GROUP_A_ID,
      kind: "group",
      name: "Team Alpha",
      cwd: `${GROUPS_ROOT}/team-alpha`,
      expanded: true,
    });
    await mount({ projects: [group], threadsHydrated: true });
    await vi.waitFor(() => expect(harness.listSummaries).toHaveBeenCalledOnce());

    vi.useFakeTimers();
    try {
      const emit = (type: string) => {
        harness.automationListeners.forEach((listener) => listener({ type }));
      };
      emit("run-upserted");
      // A burst of events coalesces into a single re-list.
      emit("definition-upserted");
      emit("run-upserted");
      await vi.advanceTimersByTimeAsync(600);
      expect(harness.listSummaries).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("adopts the legacy Studio container by retitling it Hubs once across remounts", async () => {
    const legacyStudio = makeGroupProject({
      id: STUDIO_ID,
      kind: "studio",
      name: "Studio",
      cwd: "/Users/tester/Studio",
    });
    await mount({ projects: [legacyStudio], threadsHydrated: true });

    await vi.waitFor(() => {
      expect(harness.dispatchCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "project.meta.update",
          projectId: STUDIO_ID,
          title: "Hubs",
        }),
      );
    });

    // The adoption marks the id for the session, so unmounting and remounting the
    // surface must not re-dispatch the rename.
    await mount({ projects: [legacyStudio], threadsHydrated: true });

    const calls = harness.dispatchCommand.mock.calls as ReadonlyArray<[unknown]>;
    const renameCalls = calls.filter(
      (call) => (call[0] as { type?: string } | undefined)?.type === "project.meta.update",
    );
    expect(renameCalls).toHaveLength(1);
  });
});
