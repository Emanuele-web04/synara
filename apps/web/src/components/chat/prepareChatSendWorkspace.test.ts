import {
  DEFAULT_MODEL_BY_PROVIDER,
  ProjectId,
  ThreadId,
  type GitListBranchesResult,
} from "@synara/contracts";
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { gitQueryKeys } from "~/lib/gitReactQuery";
import { useProjectEnvironmentStore } from "../../projectEnvironmentStore";
import type { Project, Thread } from "../../types";
import { prepareChatSendWorkspace } from "./prepareChatSendWorkspace";

const projectId = ProjectId.makeUnsafe("project");
const threadId = ThreadId.makeUnsafe("draft");
const project: Project = {
  id: projectId,
  kind: "project",
  name: "Project",
  remoteName: "Project",
  folderName: "project",
  localName: null,
  cwd: "/repo/project",
  defaultModelSelection: null,
  expanded: false,
  spaceId: null,
  scripts: [],
};

/** A checkout without a listed current branch is detached or unborn. */
function branchList(current: string | null): GitListBranchesResult {
  return {
    isRepo: true,
    hasOriginRemote: true,
    branches: [
      {
        name: "origin/main",
        isRemote: true,
        remoteName: "origin",
        current: false,
        isDefault: false,
        worktreePath: null,
      },
      { name: "main", current: current === "main", isDefault: true, worktreePath: null },
      { name: "topic", current: current === "topic", isDefault: false, worktreePath: null },
    ],
  };
}

function prepare(
  branch: string | null,
  cachedBranch: string | null,
  queryClient: QueryClient,
  settledLocal = false,
) {
  return prepareChatSendWorkspace({
    activeThread: {
      id: threadId,
      branch,
      worktreePath: null,
      settledAt: settledLocal ? "2026-01-01T00:00:00.000Z" : null,
    } as Thread,
    isServerThread: settledLocal,
    hasNativeUserMessages: settledLocal,
    composerImagesForSend: [],
    trimmedPromptForSend: "start a thread",
    composerFilesForSend: [],
    composerAssistantSelectionsForSend: [],
    composerBrowserAnnotationsForSend: [],
    sendableComposerTerminalContexts: [],
    composerFileCommentsForSend: [],
    sendableComposerPastedTexts: [],
    selectedModelSelectionForSend: { provider: "codex", model: DEFAULT_MODEL_BY_PROVIDER.codex },
    selectedModelForSend: DEFAULT_MODEL_BY_PROVIDER.codex,
    activeProject: project,
    chatWorkspaceRoot: null,
    isHomeChatContainer: false,
    isGroupContainer: false,
    resolvedThreadWorktreePath: null,
    runtimeModeForSend: "full-access",
    envModeForSend: settledLocal ? "local" : "worktree",
    resolvedThreadWorkingDirectory: null,
    currentActiveGitBranch: cachedBranch,
    isContainerLandingProject: false,
    api: {} as Parameters<typeof prepareChatSendWorkspace>[0]["api"],
    syncServerShellSnapshot: vi.fn(),
    clearProjectDraftThreadId: vi.fn(),
    setDraftThreadContext: vi.fn(),
    gitBranchSourceCwd: project.cwd,
    setStoreThreadError: vi.fn(),
    queryClient,
  });
}

beforeEach(() => {
  useProjectEnvironmentStore.setState(useProjectEnvironmentStore.getInitialState(), true);
});

describe("preparing a new worktree chat", () => {
  it("starts an unselected base from the project's last pick without checkout changes", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockResolvedValue(branchList("topic"));
    useProjectEnvironmentStore.getState().setProjectWorktreeBaseBranch(projectId, "main");

    await expect(prepare(null, "topic", queryClient)).resolves.toMatchObject({
      baseBranchForWorktree: "main",
      worktreeCopiesLocalChanges: false,
    });
  });

  it("copies checkout changes when Git supplies the base before the branch list loads", async () => {
    const queryClient = new QueryClient();
    const branchRead = vi.spyOn(queryClient, "fetchQuery").mockResolvedValue(branchList("main"));

    await expect(prepare(null, null, queryClient)).resolves.toMatchObject({
      baseBranchForWorktree: "main",
      worktreeCopiesLocalChanges: true,
    });
    expect(branchRead).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ queryKey: gitQueryKeys.branches(project.cwd), staleTime: 0 }),
    );
  });

  it("does not copy checkout changes for an explicitly different branch", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockResolvedValue(branchList("main"));

    await expect(prepare("topic", "main", queryClient)).resolves.toMatchObject({
      baseBranchForWorktree: "topic",
      worktreeCopiesLocalChanges: false,
    });
  });

  it("uses the current checkout rather than a stale branch list for an unselected base", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockResolvedValue(branchList("topic"));

    await expect(prepare(null, "main", queryClient)).resolves.toMatchObject({
      baseBranchForWorktree: "topic",
      worktreeCopiesLocalChanges: true,
    });
  });

  it("keeps an explicit base but does not copy edits from a different current checkout", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockResolvedValue(branchList("main"));

    await expect(prepare("topic", "topic", queryClient)).resolves.toMatchObject({
      baseBranchForWorktree: "topic",
      worktreeCopiesLocalChanges: false,
    });
  });

  it("copies edits for an explicit current base even when the branch list has not loaded", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockResolvedValue(branchList("main"));

    await expect(prepare("main", null, queryClient)).resolves.toMatchObject({
      baseBranchForWorktree: "main",
      worktreeCopiesLocalChanges: true,
    });
  });

  it("does not proceed without a base when the checkout branch is unavailable", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockRejectedValue(new Error("disconnected"));

    await expect(prepare(null, "main", queryClient)).resolves.toBe(false);
  });

  it("waits for the checkout branch before creating a worktree from an explicit base", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery")
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValue(branchList("main"));

    await expect(prepare("main", "main", queryClient)).resolves.toBe(false);
    await expect(prepare("main", "main", queryClient)).resolves.toMatchObject({
      baseBranchForWorktree: "main",
      worktreeCopiesLocalChanges: true,
    });
  });

  it("asks for a base when the checkout has a detached HEAD", async () => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery").mockResolvedValue(branchList(null));

    await expect(prepare(null, "main", queryClient)).resolves.toBe(false);
  });
});

describe("resuming a settled local chat", () => {
  it.each([
    { head: "unborn", statusBranch: "orphan", expectedBranch: "orphan" },
    { head: "detached", statusBranch: null, expectedBranch: "topic" },
  ])("keeps the correct thread branch on $head HEAD", async ({ statusBranch, expectedBranch }) => {
    const queryClient = new QueryClient();
    vi.spyOn(queryClient, "fetchQuery")
      .mockResolvedValueOnce(branchList(null))
      .mockResolvedValueOnce({ branch: statusBranch });

    await expect(prepare("topic", null, queryClient, true)).resolves.toMatchObject({
      baseBranchForWorktree: null,
      currentActiveGitBranchForSend: statusBranch,
      nextThreadBranch: expectedBranch,
    });
  });
});
