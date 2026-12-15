import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CommandId,
  ProjectId,
  ThreadId,
  type ClientOrchestrationCommand,
  type NativeApi,
} from "@synara/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  collectRestorableChatDraftProjects,
  resolveChatIndexRestoreRoute,
} from "../routes/-chatIndexRoute.logic";
import { useStore } from "../store";
import { applyShellEvent } from "../storeProjection";
import { hasThreadCreateReceiptAfter, resetThreadCreateReceipts } from "../threadCreateReceipts";
import { getThreadFromState } from "../threadDerivation";
import { makeReadModelThread, makeShellSnapshot } from "../storeTestFixtures";
import { deferred } from "./pullRequestReactQuery.testUtils";
import { promoteThreadCreate, readPendingThreadCreate } from "./threadCreatePromotion";

const initialStoreState = useStore.getState();
const initialComposerDraftState = useComposerDraftStore.getState();

afterEach(() => {
  resetThreadCreateReceipts();
  useStore.setState(initialStoreState, true);
  useComposerDraftStore.setState(initialComposerDraftState, true);
});

function makeApi(input: {
  dispatchCommand: ReturnType<typeof vi.fn>;
  getShellSnapshot?: ReturnType<typeof vi.fn>;
}): NativeApi {
  return {
    orchestration: {
      dispatchCommand: input.dispatchCommand,
      getShellSnapshot: input.getShellSnapshot ?? vi.fn(),
    },
  } as unknown as NativeApi;
}

function makeThreadCreateCommand(threadId = "thread-promote") {
  return {
    type: "thread.create",
    commandId: CommandId.makeUnsafe(`cmd-${threadId}`),
    threadId: ThreadId.makeUnsafe(threadId),
    projectId: ProjectId.makeUnsafe("project-promote"),
    title: "Promoted thread",
    modelSelection: {
      provider: "codex",
      model: "gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: null,
    worktreePath: null,
    createdAt: "2026-05-06T20:00:00.000Z",
  } satisfies Extract<ClientOrchestrationCommand, { type: "thread.create" }>;
}

describe("threadCreatePromotion", () => {
  it("restores an acknowledged draft from home until an authoritative shell says it is absent", async () => {
    const command = makeThreadCreateCommand("acknowledged-before-shell");
    const { threadId, projectId } = command;
    const knownThreadId = ThreadId.makeUnsafe("earlier-registered-chat");
    useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
    useStore.setState({ shellSnapshotSequence: 1 });
    const restore = () =>
      resolveChatIndexRestoreRoute({
        lastThreadRoute: { threadId },
        availableSplitViewIds: new Set(),
        threadIds: [knownThreadId],
        sidebarThreadSummaryById: { [knownThreadId]: { projectId } },
        groupProjectIds: new Set(),
        draftProjectIdByThreadId: collectRestorableChatDraftProjects(
          useComposerDraftStore.getState().draftThreadsByThreadId,
          {
            shellSequence: useStore.getState().shellSnapshotSequence ?? 0,
            deletedThreadIds: useStore.getState().deletedThreadIdsById,
          },
        ),
        rememberedSplitViewThreadIds: undefined,
        landingSpace: null,
      });
    expect(restore()).toEqual({ threadId });
    await promoteThreadCreate(
      command,
      makeApi({ dispatchCommand: vi.fn().mockResolvedValue({ sequence: 4 }) }),
    );
    expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBe(threadId);
    expect(getThreadFromState(useStore.getState(), threadId)).toBeUndefined();

    useStore.setState({ shellSnapshotSequence: 3 });
    expect(restore()).toEqual({ threadId });

    useStore.setState({ deletedThreadIdsById: { [threadId]: 4 } });
    expect(restore()).toBeNull();

    useStore.getState().syncServerShellSnapshot({
      snapshotSequence: 4,
      spaces: [],
      projects: [],
      threads: [],
      updatedAt: command.createdAt,
    });
    expect(restore()).toBeNull();
  });

  it("reuses an acknowledged create when a retry beats the sidebar", async () => {
    const command = makeThreadCreateCommand("retry-before-shell");
    useComposerDraftStore.getState().setProjectDraftThreadId(command.projectId, command.threadId);
    const dispatchCommand = vi.fn().mockResolvedValue({ sequence: 12 });
    const api = makeApi({ dispatchCommand });
    await expect(promoteThreadCreate(command, api)).resolves.toBe("created");
    await expect(
      promoteThreadCreate({ ...command, commandId: CommandId.makeUnsafe("retry") }, api),
    ).resolves.toBe("exists");
    expect(dispatchCommand).toHaveBeenCalledOnce();
    const moved = ProjectId.makeUnsafe("another-project");
    useComposerDraftStore.getState().setDraftThreadContext(command.threadId, { projectId: moved });
    expect(
      collectRestorableChatDraftProjects(useComposerDraftStore.getState().draftThreadsByThreadId, {
        shellSequence: 0,
        deletedThreadIds: undefined,
      }).has(command.threadId),
    ).toBe(false);
  });

  it("excludes deleted drafts and retires acknowledgements with their project", async () => {
    const command = makeThreadCreateCommand();
    const { threadId, projectId } = command;
    useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
    const drafts = useComposerDraftStore.getState().draftThreadsByThreadId;
    expect(
      collectRestorableChatDraftProjects(drafts, {
        shellSequence: 0,
        deletedThreadIds: { [threadId]: 3 },
      }).has(threadId),
    ).toBe(false);
    expect(
      collectRestorableChatDraftProjects(drafts, {
        shellSequence: 0,
        deletedThreadIds: undefined,
        deletedProjectIds: { [projectId]: 3 },
      }).has(threadId),
    ).toBe(false);
    await promoteThreadCreate(
      command,
      makeApi({ dispatchCommand: vi.fn().mockResolvedValue({ sequence: 4 }) }),
    );
    useStore.getState().applyShellEvent({ kind: "project-removed", projectId, sequence: 5 });
    expect(hasThreadCreateReceiptAfter(threadId, projectId, 0)).toBe(false);
  });

  it("forgets an acknowledged create on local deletion even if the sidebar lags", async () => {
    const command = makeThreadCreateCommand();
    const { threadId, projectId } = command;
    useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
    await promoteThreadCreate(
      command,
      makeApi({ dispatchCommand: vi.fn().mockResolvedValue({ sequence: 12 }) }),
    );
    useStore.getState().removeDeletedThreadFromClientState(threadId);
    expect(hasThreadCreateReceiptAfter(threadId, projectId, 0)).toBe(false);
  });

  it("retires a create acknowledgement when the shell catches up through events", async () => {
    const command = makeThreadCreateCommand("promoted-before-removal");
    const { threadId, projectId } = command;
    useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
    await promoteThreadCreate(
      command,
      makeApi({ dispatchCommand: vi.fn().mockResolvedValue({ sequence: 4 }) }),
    );
    const remove = (sequence: number) =>
      applyShellEvent(useStore.getState(), { kind: "thread-removed", threadId, sequence });
    remove(3);
    expect(hasThreadCreateReceiptAfter(threadId, projectId, 1)).toBe(true);
    remove(5);
    expect(hasThreadCreateReceiptAfter(threadId, projectId, 1)).toBe(false);
  });

  it.each(["move", "thread removal", "project removal", "newer snapshot"])(
    "ignores a late acknowledgement after a %s",
    async (change) => {
      const command = makeThreadCreateCommand();
      const { threadId, projectId } = command;
      const drafts = useComposerDraftStore.getState();
      drafts.setProjectDraftThreadId(projectId, threadId);
      const reply = deferred<{ sequence: number }>();
      const create = promoteThreadCreate(
        command,
        makeApi({ dispatchCommand: vi.fn(() => reply.promise) }),
      );
      const state = useStore.getState();
      switch (change) {
        case "move":
          drafts.setDraftThreadContext(threadId, {
            projectId: ProjectId.makeUnsafe("another-project"),
          });
          break;
        case "thread removal":
          state.applyShellEvent({ kind: "thread-removed", threadId, sequence: 6 });
          break;
        case "project removal":
          state.applyShellEvent({ kind: "project-removed", projectId, sequence: 6 });
          break;
        case "newer snapshot":
          state.syncServerShellSnapshot({
            snapshotSequence: 6,
            spaces: [],
            projects: [],
            threads: [],
            updatedAt: command.createdAt,
          });
      }
      reply.resolve({ sequence: 5 });
      await expect(create).rejects.toMatchObject({ name: "AbortError" });
      expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBeUndefined();
      expect(hasThreadCreateReceiptAfter(threadId, projectId, 0)).toBe(false);
    },
  );

  it("accepts a newer create that overtakes an older removal", async () => {
    const command = makeThreadCreateCommand();
    const { threadId, projectId } = command;
    useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
    const reply = deferred<{ sequence: number }>();
    const create = promoteThreadCreate(
      command,
      makeApi({ dispatchCommand: vi.fn(() => reply.promise) }),
    );
    useStore.getState().applyShellEvent({ kind: "thread-removed", threadId, sequence: 3 });
    reply.resolve({ sequence: 4 });
    await expect(create).resolves.toBe("created");
    expect(hasThreadCreateReceiptAfter(threadId, projectId, 0)).toBe(true);
  });

  it("does not dispatch a create for an explicitly deleted draft", async () => {
    const command = makeThreadCreateCommand();
    useStore.getState().removeDeletedThreadFromClientState(command.threadId);
    const dispatchCommand = vi.fn();
    await expect(promoteThreadCreate(command, makeApi({ dispatchCommand }))).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("does not restore a removed thread from an older duplicate lookup", async () => {
    const command = makeThreadCreateCommand();
    const { threadId, projectId } = command;
    const snapshot = makeShellSnapshot(makeReadModelThread({ id: threadId, projectId }));
    const error = new Error(
      `Orchestration command invariant failed (thread.create): Thread '${threadId}' already exists and cannot be created twice.`,
    );
    const api = makeApi({
      dispatchCommand: vi.fn().mockRejectedValue(error),
      getShellSnapshot: vi.fn(async () => {
        useStore.getState().applyShellEvent({
          kind: "thread-removed",
          threadId,
          sequence: snapshot.snapshotSequence + 1,
        });
        return snapshot;
      }),
    });
    await expect(promoteThreadCreate(command, api)).rejects.toBe(error);
    expect(getThreadFromState(useStore.getState(), threadId)).toBeUndefined();
  });

  it("joins concurrent promotions for the same thread id", async () => {
    let resolveDispatch: (() => void) | null = null;
    const dispatchCommand = vi.fn(
      () =>
        new Promise<{ sequence: number }>((resolve) => {
          resolveDispatch = () => resolve({ sequence: 1 });
        }),
    );
    const api = makeApi({ dispatchCommand });
    const command = makeThreadCreateCommand("thread-concurrent");

    const first = promoteThreadCreate(command, api);
    const second = promoteThreadCreate(
      { ...command, commandId: CommandId.makeUnsafe("cmd-thread-concurrent-second") },
      api,
    );
    expect(resolveDispatch).not.toBeNull();
    (resolveDispatch as unknown as () => void)();

    await expect(first).resolves.toBe("created");
    await expect(second).resolves.toBe("exists");
    expect(dispatchCommand).toHaveBeenCalledTimes(1);
  });

  it("does not retain a create receipt from the previous execution generation", async () => {
    let resolve!: (receipt: { sequence: number }) => void;
    const promise = new Promise<{ sequence: number }>((complete) => {
      resolve = complete;
    });
    const command = makeThreadCreateCommand("create-receipt-old-server");
    useComposerDraftStore.getState().setProjectDraftThreadId(command.projectId, command.threadId);
    const create = promoteThreadCreate(command, makeApi({ dispatchCommand: vi.fn(() => promise) }));
    resetThreadCreateReceipts();
    resolve({ sequence: 4 });
    await expect(create).rejects.toThrow();
    expect(
      useComposerDraftStore.getState().getDraftThread(command.threadId)?.promotedTo,
    ).toBeUndefined();
    expect(hasThreadCreateReceiptAfter(command.threadId, command.projectId, 1)).toBe(false);
  });

  it("does not join a create on a previous server or let its reply clear a newer request", async () => {
    const command = makeThreadCreateCommand("new-server-create");
    const oldAck = deferred<{ sequence: number }>();
    const nextAck = deferred<{ sequence: number }>();
    const old = promoteThreadCreate(
      command,
      makeApi({ dispatchCommand: vi.fn(() => oldAck.promise) }),
    );
    resetThreadCreateReceipts();
    const dispatchCommand = vi.fn(() => nextAck.promise);
    const next = promoteThreadCreate(command, makeApi({ dispatchCommand }));
    oldAck.resolve({ sequence: 98 });
    const previous = await Promise.allSettled([old]);
    const pending = readPendingThreadCreate(command.threadId);
    nextAck.resolve({ sequence: 1 });
    await expect(next).resolves.toBe("created");
    expect(previous[0]?.status).toBe("rejected");
    expect(dispatchCommand).toHaveBeenCalledOnce();
    expect(pending).toBeDefined();
  });

  it("discards a duplicate lookup from a previous server before applying the snapshot", async () => {
    const command = makeThreadCreateCommand("late-duplicate");
    const { threadId, projectId } = command;
    const snapshot = makeShellSnapshot(makeReadModelThread({ id: threadId, projectId }));
    const error = new Error(
      `Orchestration command invariant failed (thread.create): Thread '${threadId}' already exists and cannot be created twice.`,
    );
    const api = makeApi({
      dispatchCommand: vi.fn().mockRejectedValue(error),
      getShellSnapshot: vi.fn(async () => {
        resetThreadCreateReceipts();
        return snapshot;
      }),
    });
    await expect(promoteThreadCreate(command, api)).rejects.toBe(error);
    expect(getThreadFromState(useStore.getState(), threadId)).toBeUndefined();
  });

  it("marks the draft as promoted when the thread already exists locally", async () => {
    const threadId = ThreadId.makeUnsafe("thread-existing-local");
    const projectId = ProjectId.makeUnsafe("project-promote");
    useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
    useStore.getState().syncServerShellSnapshot({
      snapshotSequence: 1,
      spaces: [],
      projects: [
        {
          id: projectId,
          kind: "project",
          title: "Project",
          workspaceRoot: "/tmp/project",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-05-06T20:00:00.000Z",
          updatedAt: "2026-05-06T20:00:00.000Z",
        },
      ],
      threads: [
        {
          id: threadId,
          projectId,
          title: "Promoted thread",
          modelSelection: {
            provider: "codex",
            model: "gpt-5",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          envMode: "local",
          branch: null,
          worktreePath: null,
          associatedWorktreePath: null,
          associatedWorktreeBranch: null,
          associatedWorktreeRef: null,
          createBranchFlowCompleted: false,
          parentThreadId: null,
          subagentAgentId: null,
          subagentNickname: null,
          subagentRole: null,
          forkSourceThreadId: null,
          sidechatSourceThreadId: null,
          lastKnownPr: null,
          latestTurn: null,
          createdAt: "2026-05-06T20:00:00.000Z",
          updatedAt: "2026-05-06T20:00:00.000Z",
          archivedAt: null,
          handoff: null,
          session: null,
        },
      ],
      updatedAt: "2026-05-06T20:00:00.000Z",
    });
    const api = makeApi({ dispatchCommand: vi.fn() });

    await expect(promoteThreadCreate(makeThreadCreateCommand(threadId), api)).resolves.toBe(
      "exists",
    );

    expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBe(threadId);
  });

  it("recovers duplicate promotions by syncing the shell snapshot", async () => {
    const threadId = ThreadId.makeUnsafe("thread-duplicate-recovered");
    const projectId = ProjectId.makeUnsafe("project-promote");
    const dispatchCommand = vi.fn(() =>
      Promise.reject(
        new Error(
          `Orchestration command invariant failed (thread.create): Thread '${threadId}' already exists and cannot be created twice.`,
        ),
      ),
    );
    const getShellSnapshot = vi.fn(() =>
      Promise.resolve({
        snapshotSequence: 1,
        spaces: [],
        projects: [
          {
            id: projectId,
            kind: "project",
            title: "Project",
            workspaceRoot: "/tmp/project",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-05-06T20:00:00.000Z",
            updatedAt: "2026-05-06T20:00:00.000Z",
          },
        ],
        threads: [
          {
            id: threadId,
            projectId,
            title: "Promoted thread",
            modelSelection: {
              provider: "codex",
              model: "gpt-5",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            envMode: "local",
            branch: null,
            worktreePath: null,
            associatedWorktreePath: null,
            associatedWorktreeBranch: null,
            associatedWorktreeRef: null,
            createBranchFlowCompleted: false,
            parentThreadId: null,
            subagentAgentId: null,
            subagentNickname: null,
            subagentRole: null,
            forkSourceThreadId: null,
            sidechatSourceThreadId: null,
            lastKnownPr: null,
            latestTurn: null,
            createdAt: "2026-05-06T20:00:00.000Z",
            updatedAt: "2026-05-06T20:00:00.000Z",
            archivedAt: null,
            handoff: null,
            session: null,
          },
        ],
        updatedAt: "2026-05-06T20:00:00.000Z",
      }),
    );
    const api = makeApi({ dispatchCommand, getShellSnapshot });

    await expect(promoteThreadCreate(makeThreadCreateCommand(threadId), api)).resolves.toBe(
      "exists",
    );
    expect(getShellSnapshot).toHaveBeenCalledTimes(1);
    expect(getThreadFromState(useStore.getState(), threadId)?.id).toBe(threadId);
  });

  it.each(["stale", "deleted", "in another project"])(
    "leaves a draft retryable when the duplicate is %s",
    async (reason) => {
      const command = makeThreadCreateCommand("thread-duplicate-rejected");
      const { threadId, projectId } = command;
      const snapshot = makeShellSnapshot(
        makeReadModelThread({
          id: threadId,
          projectId:
            reason === "in another project" ? ProjectId.makeUnsafe("other-project") : projectId,
        }),
      );
      const error = new Error(
        `Orchestration command invariant failed (thread.create): Thread '${threadId}' already exists and cannot be created twice.`,
      );
      useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
      if (reason === "stale") {
        useStore.setState({ shellSnapshotSequence: snapshot.snapshotSequence + 1 });
      }
      const api = makeApi({
        dispatchCommand: vi.fn().mockRejectedValue(error),
        getShellSnapshot: vi.fn(async () => {
          if (reason === "deleted")
            useStore.getState().removeDeletedThreadFromClientState(threadId);
          return snapshot;
        }),
      });

      await expect(promoteThreadCreate(command, api)).rejects.toBe(error);
      expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBeUndefined();
    },
  );

  it("keeps the duplicate-create failure when the recovered snapshot lacks the thread", async () => {
    const threadId = ThreadId.makeUnsafe("thread-duplicate-missing");
    const duplicateError = new Error(
      `Orchestration command invariant failed (thread.create): Thread '${threadId}' already exists and cannot be created twice.`,
    );
    const dispatchCommand = vi.fn(() => Promise.reject(duplicateError));
    const getShellSnapshot = vi.fn(() =>
      Promise.resolve({
        snapshotSequence: 1,
        spaces: [],
        projects: [],
        threads: [],
        updatedAt: "2026-05-06T20:00:00.000Z",
      }),
    );
    const api = makeApi({ dispatchCommand, getShellSnapshot });

    await expect(promoteThreadCreate(makeThreadCreateCommand(threadId), api)).rejects.toBe(
      duplicateError,
    );
    expect(getShellSnapshot).toHaveBeenCalledTimes(1);
    expect(getThreadFromState(useStore.getState(), threadId)).toBeUndefined();
  });
});
