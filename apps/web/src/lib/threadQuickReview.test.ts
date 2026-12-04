import { ProjectId, ThreadId, type NativeApi } from "@synara/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useComposerDraftStore } from "../composerDraftStore";
import { useStore } from "../store";
import type { Thread } from "../types";
import {
  buildQuickReviewThreadTitle,
  canQuickReviewThread,
  dispatchThreadQuickReview,
  QUICK_REVIEW_PROMPT,
} from "./threadQuickReview";

afterEach(() => {
  useStore.setState(useStore.getInitialState(), true);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("canQuickReviewThread", () => {
  const workspaceHandoff = { providerHandoff: true, workspaceHandoff: true };

  it("offers Quick Review only for Devin threads", () => {
    expect(
      canQuickReviewThread({
        thread: { modelSelection: { provider: "devin", model: "devin" } },
        handoffAvailability: workspaceHandoff,
      } as Parameters<typeof canQuickReviewThread>[0]),
    ).toBe(true);
    expect(
      canQuickReviewThread({
        thread: { modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" } },
        handoffAvailability: workspaceHandoff,
      } as Parameters<typeof canQuickReviewThread>[0]),
    ).toBe(false);
    expect(
      canQuickReviewThread({
        thread: { modelSelection: { provider: "codex", model: "gpt-5" } },
        handoffAvailability: workspaceHandoff,
      } as Parameters<typeof canQuickReviewThread>[0]),
    ).toBe(false);
  });

  it("withholds Quick Review from threads without a workspace of their own", () => {
    // Hub containers and coordinators resolve workspaceHandoff to false; a loose
    // review thread inside a group project would sit outside the hub's membership.
    expect(
      canQuickReviewThread({
        thread: { modelSelection: { provider: "devin", model: "devin" } },
        handoffAvailability: { providerHandoff: true, workspaceHandoff: false },
      } as Parameters<typeof canQuickReviewThread>[0]),
    ).toBe(false);
  });
});

describe("buildQuickReviewThreadTitle", () => {
  it("prefixes the source title", () => {
    expect(buildQuickReviewThreadTitle({ title: "Fix the parser" })).toBe("Review: Fix the parser");
  });

  it("collapses whitespace in the source title", () => {
    expect(buildQuickReviewThreadTitle({ title: "  Fix\n  the   parser " })).toBe(
      "Review: Fix the parser",
    );
  });

  it("falls back for an empty source title", () => {
    expect(buildQuickReviewThreadTitle({ title: "   " })).toBe("Review");
  });
});

describe("dispatchThreadQuickReview", () => {
  // Overrides are a plain record so tests may explicitly clear optional fields to
  // undefined under exactOptionalPropertyTypes, which Partial<Thread> forbids.
  function makeSourceThread(overrides: Record<string, unknown> = {}): Thread {
    return {
      id: ThreadId.makeUnsafe("thread-source"),
      projectId: ProjectId.makeUnsafe("project-1"),
      title: "Fix the parser",
      modelSelection: { provider: "devin", instanceId: "devin", model: "devin" },
      runtimeMode: "full-access",
      interactionMode: "default",
      envMode: "worktree",
      branch: "synara/fix-parser",
      worktreePath: "/tmp/project/.worktrees/fix-parser",
      workingDirectory: null,
      associatedWorktreePath: "/tmp/project/.worktrees/fix-parser",
      associatedWorktreeBranch: "synara/fix-parser",
      associatedWorktreeRef: "synara/fix-parser",
      createBranchFlowCompleted: true,
      messages: [],
      ...overrides,
    } as unknown as Thread;
  }

  function makeApi() {
    const dispatchCommand = vi.fn(async (_command: unknown) => undefined);
    return {
      api: { orchestration: { dispatchCommand } } as unknown as NativeApi,
      dispatchCommand,
    };
  }

  it("creates the review thread in the source workspace, then sends the review scope", async () => {
    const { api, dispatchCommand } = makeApi();
    const sourceThread = makeSourceThread();

    const nextThreadId = await dispatchThreadQuickReview({ api, sourceThread });

    expect(dispatchCommand).toHaveBeenCalledTimes(2);
    const createCommand = dispatchCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createCommand).toMatchObject({
      type: "thread.create",
      threadId: nextThreadId,
      projectId: sourceThread.projectId,
      title: "Review: Fix the parser",
      modelSelection: {
        ...sourceThread.modelSelection,
        options: { agentType: "review" },
      },
      runtimeMode: "approval-required",
      interactionMode: "default",
      envMode: "worktree",
      branch: "synara/fix-parser",
      worktreePath: "/tmp/project/.worktrees/fix-parser",
      associatedWorktreePath: "/tmp/project/.worktrees/fix-parser",
      associatedWorktreeBranch: "synara/fix-parser",
      associatedWorktreeRef: "synara/fix-parser",
      createBranchFlowCompleted: true,
    });

    const turnCommand = dispatchCommand.mock.calls[1]?.[0] as Record<string, unknown>;
    expect(turnCommand).toMatchObject({
      type: "thread.turn.start",
      threadId: nextThreadId,
      runtimeMode: "approval-required",
      interactionMode: "default",
    });
    expect((turnCommand.message as { text: string }).text).toBe(QUICK_REVIEW_PROMPT);
  });

  it("does not inherit full-access or plan interaction mode from the source thread", async () => {
    const { api, dispatchCommand } = makeApi();
    const sourceThread = makeSourceThread({
      runtimeMode: "full-access",
      interactionMode: "plan",
      modelSelection: {
        provider: "devin",
        instanceId: "devin",
        model: "devin",
        options: { speed: "ultrafast" },
      },
    });

    await dispatchThreadQuickReview({ api, sourceThread });

    const createCommand = dispatchCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    const turnCommand = dispatchCommand.mock.calls[1]?.[0] as Record<string, unknown>;
    expect(createCommand.runtimeMode).toBe("approval-required");
    expect(createCommand.interactionMode).toBe("default");
    expect(turnCommand.runtimeMode).toBe("approval-required");
    expect(turnCommand.interactionMode).toBe("default");
    expect(createCommand.modelSelection).toMatchObject({
      options: { speed: "ultrafast", agentType: "review" },
    });
  });

  it("derives the worktree env mode from the worktree path when the source has none recorded", async () => {
    const { api, dispatchCommand } = makeApi();
    const sourceThread = makeSourceThread({ envMode: undefined });

    await dispatchThreadQuickReview({ api, sourceThread });

    const createCommand = dispatchCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createCommand.envMode).toBe("worktree");
  });

  it("falls back to local for a thread without a worktree", async () => {
    const { api, dispatchCommand } = makeApi();
    const sourceThread = makeSourceThread({
      envMode: undefined,
      branch: null,
      worktreePath: null,
      associatedWorktreePath: null,
      associatedWorktreeBranch: null,
      associatedWorktreeRef: null,
    });

    await dispatchThreadQuickReview({ api, sourceThread });

    const createCommand = dispatchCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createCommand.envMode).toBe("local");
    expect(createCommand.worktreePath).toBeNull();
  });

  it("does not invent a worktree association for a local thread with a branch", async () => {
    const { api, dispatchCommand } = makeApi();
    const sourceThread = makeSourceThread({
      envMode: "local",
      branch: "synara/fix-parser",
      worktreePath: null,
      associatedWorktreePath: undefined,
      associatedWorktreeBranch: undefined,
      associatedWorktreeRef: undefined,
    });

    await dispatchThreadQuickReview({ api, sourceThread });

    const createCommand = dispatchCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createCommand.associatedWorktreePath).toBeNull();
    expect(createCommand.associatedWorktreeBranch).toBeNull();
    expect(createCommand.associatedWorktreeRef).toBeNull();
  });

  it("derives the association from branch and worktree for a legacy worktree thread", async () => {
    const { api, dispatchCommand } = makeApi();
    const sourceThread = makeSourceThread({
      associatedWorktreePath: undefined,
      associatedWorktreeBranch: undefined,
      associatedWorktreeRef: undefined,
    });

    await dispatchThreadQuickReview({ api, sourceThread });

    const createCommand = dispatchCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createCommand.associatedWorktreePath).toBe("/tmp/project/.worktrees/fix-parser");
    expect(createCommand.associatedWorktreeBranch).toBe("synara/fix-parser");
    expect(createCommand.associatedWorktreeRef).toBe("synara/fix-parser");
  });

  it("does not send the review turn when the thread creation fails", async () => {
    const dispatchCommand = vi.fn(async (_command: unknown) => {
      throw new Error("server unavailable");
    });
    const api = { orchestration: { dispatchCommand } } as unknown as NativeApi;

    await expect(
      dispatchThreadQuickReview({ api, sourceThread: makeSourceThread() }),
    ).rejects.toThrow("server unavailable");
    expect(dispatchCommand).toHaveBeenCalledTimes(1);
  });
});
