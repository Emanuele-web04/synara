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
import { promoteThreadCreate } from "./threadCreatePromotion";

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
    expect(hasThreadCreateReceiptAfter(threadId, 1)).toBe(true);
    remove(5);
    expect(hasThreadCreateReceiptAfter(threadId, 1)).toBe(false);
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
    await create;
    expect(hasThreadCreateReceiptAfter(command.threadId, 1)).toBe(false);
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

  it.each(["stale", "deleted"])(
    "leaves a draft retryable when the duplicate is %s",
    async (reason) => {
      const command = makeThreadCreateCommand("thread-duplicate-rejected");
      const { threadId, projectId } = command;
      const snapshot = makeShellSnapshot(makeReadModelThread({ id: threadId, projectId }));
      const error = new Error(
        `Orchestration command invariant failed (thread.create): Thread '${threadId}' already exists and cannot be created twice.`,
      );
      useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId);
      useStore.setState(
        reason === "stale"
          ? { shellSnapshotSequence: snapshot.snapshotSequence + 1 }
          : { deletedThreadIdsById: { [threadId]: snapshot.snapshotSequence } },
      );
      const api = makeApi({
        dispatchCommand: vi.fn().mockRejectedValue(error),
        getShellSnapshot: vi.fn().mockResolvedValue(snapshot),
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
