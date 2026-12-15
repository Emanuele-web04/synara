import { deferred } from "../lib/pullRequestReactQuery.testUtils";
import { ProjectId, ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerDraftStore } from "../composerDraftStore";
import { executionStorage, executionSessionStorage } from "../lib/hosts/executionStorage";
import { runComposerSendOnce } from "../lib/composerSendOwnership";
import {
  cancelTemporaryThreadCleanup,
  leaveTemporaryThread,
  observeThreadWrite,
} from "../lib/temporaryThread";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import {
  disposeTemporaryThread,
  reopenDeletingTemporaryDraft,
} from "./useTemporaryThreadLifecycle";

const api = vi.hoisted(() => ({
  orchestration: { dispatchCommand: vi.fn() },
  terminal: { close: vi.fn() },
}));
vi.mock("../nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("../lib/deletedThreadClientReconciliation", () => ({
  reconcileDeletedThreadFromClient: vi.fn(),
}));

const id = ThreadId.makeUnsafe("temporary");
const clearTerminalState = vi.fn();
const leave = () =>
  leaveTemporaryThread(id, (stillCurrent) =>
    disposeTemporaryThread({
      temporaryThreadId: id,
      stillCurrent,
      clearDraftThread: useComposerDraftStore.getState().clearDraftThread,
      clearTemporaryThread: useTemporaryThreadStore.getState().clearTemporaryThread,
      removeThreadFromSplitViews: vi.fn(),
      clearTerminalState,
    }),
  );
const prompt = () => useComposerDraftStore.getState().draftsByThreadId[id]?.prompt;
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.spyOn(executionStorage, "getItem").mockReturnValue(null);
  vi.spyOn(executionSessionStorage, "getItem").mockReturnValue(null);
  api.terminal.close.mockReset().mockResolvedValue(undefined);
  api.orchestration.dispatchCommand.mockReset().mockResolvedValue({ sequence: 1 });
  clearTerminalState.mockReset();
  useTemporaryThreadStore.getState().markTemporaryThread(id);
  const draft = useComposerDraftStore.getState();
  draft.setProjectDraftThreadId(ProjectId.makeUnsafe("project"), id, { isTemporary: true });
  draft.setPrompt(id, "retry");
});
afterEach(() => {
  cancelTemporaryThreadCleanup(id);
  useTemporaryThreadStore.setState(useTemporaryThreadStore.getInitialState(), true);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("temporary thread cleanup", () => {
  it("preserves the retry even if it starts and fails entirely during terminal close", async () => {
    const close = deferred<void>();
    api.terminal.close.mockReturnValueOnce(close.promise);
    leave();
    await runComposerSendOnce(id, async () => {
      useComposerDraftStore.getState().setPrompt(id, "replacement");
      return false;
    });
    close.resolve();
    await flush();
    expect(prompt()).toBe("replacement");
    expect(clearTerminalState).not.toHaveBeenCalled();
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
  });

  it("waits for the whole send, including rollback after promotion", async () => {
    const result = deferred<boolean>();
    const send = runComposerSendOnce(id, () => result.promise);
    leave();
    useComposerDraftStore.getState().markDraftThreadPromoting(id);
    await flush();
    expect(api.terminal.close).not.toHaveBeenCalled();
    result.resolve(false);
    await send;
    await flush();
    expect(prompt()).toBe("retry");
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
  });

  it("waits for a replacement and deletes once even before the shell arrives", async () => {
    const close = deferred<void>();
    api.terminal.close.mockReturnValueOnce(close.promise);
    leave();
    const create = deferred<boolean>();
    observeThreadWrite(id, create.promise, Boolean);
    close.resolve();
    await flush();
    expect(prompt()).toBe("retry");
    useComposerDraftStore.getState().markDraftThreadPromoting(id);
    create.resolve(true);
    await flush();
    expect(api.orchestration.dispatchCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "thread.delete", threadId: id }),
    );
    expect(clearTerminalState).toHaveBeenCalledTimes(1);
    expect(prompt()).toBeUndefined();
  });

  it("keeps a newer edit even if the temporary marker has not changed", async () => {
    const close = deferred<void>();
    api.terminal.close.mockReturnValueOnce(close.promise);
    leave();
    useComposerDraftStore.getState().setPrompt(id, "new edit");
    close.resolve();
    await flush();
    expect(prompt()).toBe("new edit");
    expect(clearTerminalState).not.toHaveBeenCalled();
  });

  it("preserves a reopened draft and deletes it on the next departure", async () => {
    const close = deferred<void>();
    api.terminal.close.mockReturnValueOnce(close.promise);
    leave();
    cancelTemporaryThreadCleanup(id);
    close.resolve();
    await flush();
    expect(prompt()).toBe("retry");
    leave();
    await flush();
    expect(prompt()).toBeUndefined();
    expect(clearTerminalState).toHaveBeenCalledTimes(1);
  });

  it("does not delete a retry when delivery cannot be verified", async () => {
    vi.mocked(executionSessionStorage.getItem).mockReturnValueOnce("invalid");
    useComposerDraftStore.getState().markDraftThreadPromoting(id);
    leave();
    await flush();
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
    expect(prompt()).toBe("retry");
  });

  it("moves an unsent draft once and preserves its workspace even if deletion fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const deletion = deferred<void>();
    api.orchestration.dispatchCommand.mockReturnValueOnce(deletion.promise);
    const store = useComposerDraftStore.getState();
    store.setDraftThreadContext(id, { envMode: "worktree", branch: "topic" });
    store.markDraftThreadPromoting(id);
    const original = useComposerDraftStore.getState().draftsByThreadId[id];
    leave();
    await flush();
    const fresh = reopenDeletingTemporaryDraft(id);
    expect(fresh).toBeTruthy();
    if (!fresh) throw new Error("Missing replacement");
    expect(reopenDeletingTemporaryDraft(id)).toBe(fresh);
    deletion.reject(new Error("offline"));
    await flush();
    expect(warn).toHaveBeenCalledOnce();
    expect(reopenDeletingTemporaryDraft(id)).toBeNull();
    expect(useComposerDraftStore.getState().draftsByThreadId[fresh]).toBe(original);
    expect(store.getDraftThread(fresh)).toMatchObject({
      envMode: "worktree",
      branch: "topic",
      isTemporary: true,
    });
    expect(store.getDraftThread(fresh)?.promotedTo).toBeUndefined();
    expect(store.getDraftThreadByProjectId(ProjectId.makeUnsafe("project"))?.threadId).toBe(fresh);
    expect(useTemporaryThreadStore.getState().temporaryThreadIds[fresh]).toBe(true);
    expect(prompt()).toBeUndefined();
  });

  it("keeps local content and its marker when server deletion fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    useComposerDraftStore.getState().markDraftThreadPromoting(id);
    api.orchestration.dispatchCommand.mockRejectedValueOnce(new Error("offline"));
    leave();
    await flush();
    expect(warn).toHaveBeenCalledOnce();
    expect(prompt()).toBe("retry");
    expect(useTemporaryThreadStore.getState().temporaryThreadIds[id]).toBe(true);
    expect(clearTerminalState).not.toHaveBeenCalled();
  });
});
