import { SpaceId, ProjectId, ThreadId, type ProjectAgentSummary } from "@synara/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AppState } from "../store";
import type { SidebarThreadSummary } from "../types";

const harness = vi.hoisted(() => ({
  spaceId: undefined as SpaceId | null | undefined,
  state: {} as AppState,
  coordinatorIds: new Set<string>(),
  summaries: new Map<ProjectId, Pick<ProjectAgentSummary, "memberThreadIds">>(),
  mateIds: new Set<ProjectId>() as ReadonlySet<ProjectId> | null,
}));

// Exercise the hook's real selectors and derivation without mounting unrelated UI.
vi.mock("react", async () => ({
  ...(await vi.importActual<typeof import("react")>("react")),
  useMemo: <T>(factory: () => T) => factory(),
}));
vi.mock("./useSpacesEnabled", () => ({ useSpacesEnabled: () => true }));
vi.mock("../spacesUiStore", () => ({ useSpaceFilter: () => harness.spaceId }));
vi.mock("../store", () => ({
  useStore: (selector: (state: AppState) => unknown) => selector(harness.state),
}));
vi.mock("../workspacePathsStore", () => ({
  useWorkspacePathsStore: (selector: (state: Record<string, string | null>) => unknown) =>
    selector({
      homeDir: "/tmp/snooze-test",
      chatWorkspaceRoot: null,
      studioWorkspaceRoot: null,
      groupsWorkspaceRoot: null,
    }),
}));
vi.mock("../components/chat/project/useProjectAgentSummaries", () => ({
  useCoordinatorThreadIds: () => harness.coordinatorIds,
  useProjectAgentSummariesStore: (selector: (state: unknown) => unknown) =>
    selector({ summariesByProjectId: harness.summaries }),
}));

vi.mock("../mates/mateHubs", () => ({
  useMateProjectIds: () => harness.mateIds,
}));

vi.mock("../betaFeatures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../betaFeatures")>()),
  GROUPS_ON: true,
}));

import { useActivityThreads } from "./useActivityThreads";

function makeThread(
  id: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id: ThreadId.makeUnsafe(id),
    projectId: ProjectId.makeUnsafe("project"),
    title: id,
    modelSelection: { provider: "codex", model: "gpt-5" },
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    session: null,
    createdAt: "2026-10-02T10:00:00.000Z",
    latestTurn: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    hasLiveTailWork: false,
    pendingBackgroundWorkCount: 0,
    ...overrides,
  };
}

function setThreads(threads: SidebarThreadSummary[]) {
  harness.state = {
    threadIds: threads.map((thread) => thread.id),
    sidebarThreadSummaryById: Object.fromEntries(threads.map((thread) => [thread.id, thread])),
    projects: [],
  } as unknown as AppState;
}

beforeEach(() => {
  harness.spaceId = undefined;
  harness.coordinatorIds = new Set();
  harness.summaries = new Map();
  harness.mateIds = new Set();
});

describe("useActivityThreads snooze visibility", () => {
  it("changes both activity and the bell without dropping projects from global search", () => {
    const spaceId = SpaceId.makeUnsafe("work");
    const a = makeThread("a"),
      b = makeThread("b", { projectId: ProjectId.makeUnsafe("b") });
    setThreads([a, b]);
    harness.state.projects = [
      { id: a.projectId, spaceId, kind: "project", cwd: "/a" },
      { id: b.projectId, kind: "project", cwd: "/b" },
    ] as AppState["projects"];
    for (const [scope, expected] of [
      [spaceId, ["a"]],
      [null, ["b"]],
      [undefined, ["a", "b"]],
    ] as const) {
      harness.spaceId = scope;
      const result = useActivityThreads({ hideAutomationRunThreads: true });
      expect(result.visibleNonGroupThreads.map((t) => t.id)).toEqual(expected);
      expect(result.activityNonGroupThreads.map((t) => t.id)).toEqual(expected);
      expect(result.sidebarThreads).toHaveLength(2);
    }
  });
  it("retains an overdue snoozed pin for its section while excluding it from ordinary lists", () => {
    setThreads([
      makeThread("normal"),
      makeThread("snoozed", { snoozedUntil: "2026-10-01T08:00:00.000Z", isPinned: true }),
    ]);
    const result = useActivityThreads({ hideAutomationRunThreads: true });
    expect(result.activityNonGroupThreads.map((thread) => thread.id)).toEqual([
      "normal",
      "snoozed",
    ]);
    expect(result.visibleNonGroupThreads.map((thread) => thread.id)).toEqual(["normal"]);
    expect(useActivityThreads({ hideAutomationRunThreads: true })).toBe(result);
  });

  it("keeps hidden coordinators and sidechats hidden and restores a server-cleared snooze", () => {
    harness.coordinatorIds = new Set(["coordinator"]);
    const snoozedUntil = "2026-10-02T12:00:00.000Z";
    setThreads([
      makeThread("coordinator", { snoozedUntil }),
      makeThread("sidechat", {
        snoozedUntil,
        sidechatSourceThreadId: ThreadId.makeUnsafe("normal"),
      }),
      makeThread("returned", { snoozedUntil: null, snoozeReminderAt: "2026-10-02T11:00:00.000Z" }),
    ]);
    const result = useActivityThreads({ hideAutomationRunThreads: true });
    expect(result.activityNonGroupThreads.map((thread) => thread.id)).toEqual(["returned"]);
    expect(result.visibleNonGroupThreads.map((thread) => thread.id)).toEqual(["returned"]);
  });
});

it("updates Home candidates when a repository thread becomes a hub member", () => {
  const hubId = ProjectId.makeUnsafe("hub");
  const worker = makeThread("worker");
  const ordinary = makeThread("ordinary");
  setThreads([worker, ordinary]);
  harness.state.projects = [{ id: hubId, kind: "group", cwd: "/tmp/hub" }] as AppState["projects"];
  const before = useActivityThreads({ hideAutomationRunThreads: true });
  expect(before.visibleNonGroupThreads).toEqual([worker, ordinary]);
  harness.summaries = new Map([[hubId, { memberThreadIds: [worker.id] }]]);
  const after = useActivityThreads({ hideAutomationRunThreads: true });
  expect(after.visibleNonGroupThreads).toEqual([ordinary]);
  expect(after.activityNonGroupThreads).toEqual([ordinary]);
  expect(after.groupThreads).toEqual([worker]);
});

it("lists a mate's task in Activity but leaves it out of the bell, Inbox and Home", () => {
  const mateId = ProjectId.makeUnsafe("mate");
  const task = makeThread("task");
  const ordinary = makeThread("ordinary");
  setThreads([task, ordinary]);
  harness.state.projects = [
    { id: mateId, kind: "group", cwd: "/tmp/mate" },
  ] as AppState["projects"];
  harness.summaries = new Map([[mateId, { memberThreadIds: [task.id] }]]);
  harness.mateIds = new Set([mateId]);
  const result = useActivityThreads({ hideAutomationRunThreads: true });
  expect(result.activityNonGroupThreads).toEqual([task, ordinary]);
  expect(result.visibleNonGroupThreads).toEqual([ordinary]);
  expect(result.groupThreads).toEqual([]);
});
