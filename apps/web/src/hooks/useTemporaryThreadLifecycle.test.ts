import { CommandId, ProjectId, ThreadId, type ClientOrchestrationCommand } from "@synara/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerDraftStore } from "../composerDraftStore";
import { resetThreadCreateReceipts } from "../threadCreateReceipts";
import { deferred } from "../lib/pullRequestReactQuery.testUtils";
import { promoteThreadCreate } from "../lib/threadCreatePromotion";
import { useStore } from "../store";
import { makeReadModelThread, makeShellSnapshot } from "../storeTestFixtures";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { reactHookHarness } from "../test/reactHookHarness";
import { getThreadFromState } from "../threadDerivation";
import {
  TEMPORARY_THREAD_DECISION_TIMEOUT_MS,
  useTemporaryThreadLifecycle,
} from "./useTemporaryThreadLifecycle";

const api = vi.hoisted(() => ({
  orchestration: { dispatchCommand: vi.fn() },
  terminal: { close: vi.fn() },
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("../test/reactHookHarness")).reactHookHarnessMock,
}));
vi.mock("../nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("../temporaryThreadStore", async (importOriginal) => {
  const { useTemporaryThreadStore: store } =
    await importOriginal<typeof import("../temporaryThreadStore")>();
  // Zustand's server render selects its initial state. The hook runs in the browser.
  return {
    useTemporaryThreadStore: Object.assign(
      <T>(select: (state: ReturnType<typeof store.getState>) => T) => select(store.getState()),
      store,
    ),
  };
});

const threadId = ThreadId.makeUnsafe("temporary-thread");
const projectId = ProjectId.makeUnsafe("project-1");
const nextThreadId = ThreadId.makeUnsafe("next-thread");

function renderThread(id: ThreadId): void {
  function Probe() {
    useTemporaryThreadLifecycle(id);
    return null;
  }
  reactHookHarness.beginRender();
  renderToStaticMarkup(createElement(Probe));
}

function startPromotion() {
  const { promise: createAck, resolve, reject } = deferred<{ sequence: number }>();
  const acknowledge = () => resolve({ sequence: 1 });
  api.orchestration.dispatchCommand.mockImplementation((command: ClientOrchestrationCommand) =>
    command.type === "thread.create" ? createAck : Promise.resolve({ sequence: 2 }),
  );
  const promotion = promoteThreadCreate({
    type: "thread.create",
    commandId: CommandId.makeUnsafe("create-temporary-thread"),
    threadId,
    projectId,
    title: "Temporary thread",
    modelSelection: { provider: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: null,
    worktreePath: null,
    createdAt: "2026-05-06T20:00:00.000Z",
  });
  return { acknowledge, reject, promotion };
}

function gateTerminalClose() {
  const { promise: terminalClosed, resolve: finishClose } = deferred<void>();
  api.terminal.close.mockReturnValue(terminalClosed);
  return async () => {
    finishClose();
    await terminalClosed;
    await Promise.resolve();
  };
}

function restorePersistedTemporaryThread() {
  useComposerDraftStore.getState().clearDraftThread(threadId);
  useTemporaryThreadStore.getState().markTemporaryThread(threadId);
  useStore
    .getState()
    .syncServerShellSnapshot(makeShellSnapshot(makeReadModelThread({ id: threadId, projectId })));
  expect(getThreadFromState(useStore.getState(), threadId)).toBeDefined();
}

describe("useTemporaryThreadLifecycle", () => {
  beforeEach(() => {
    reactHookHarness.reset();
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: vi.fn(),
      removeItem: vi.fn(),
      length: 0,
    });
    useComposerDraftStore.getState().setProjectDraftThreadId(projectId, threadId, {
      isTemporary: true,
    });
    api.orchestration.dispatchCommand.mockResolvedValue({ sequence: 2 });
    api.terminal.close.mockResolvedValue(undefined);
  });

  afterEach(() => {
    useStore.setState(useStore.getInitialState(), true);
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
    useTemporaryThreadStore.setState(useTemporaryThreadStore.getInitialState(), true);
    resetThreadCreateReceipts();
    reactHookHarness.unmount();
    vi.useRealTimers();
    vi.resetAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("deletes an acknowledged temporary thread even when its shell has not arrived", async () => {
    renderThread(threadId);
    const create = startPromotion();
    renderThread(nextThreadId);
    const closedBeforeAcknowledgment = api.terminal.close.mock.calls.length;

    create.acknowledge();
    await expect(create.promotion).resolves.toBe("created");
    expect(getThreadFromState(useStore.getState(), threadId)).toBeUndefined();
    expect(closedBeforeAcknowledgment).toBe(0);
    await vi.waitFor(() => {
      expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(2);
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull();
    });
    expect(api.terminal.close).toHaveBeenCalledWith({ threadId, deleteHistory: true });
    expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "thread.delete", threadId }),
    );
  });

  it("recognizes promotion that completed before focus left and before shell hydration", async () => {
    renderThread(threadId);
    const create = startPromotion();
    create.acknowledge();
    await expect(create.promotion).resolves.toBe("created");

    renderThread(nextThreadId);
    await vi.waitFor(() =>
      expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      ),
    );
  });

  it.each(["returning to it", "making it permanent"])(
    "preserves a temporary thread after %s while promotion is pending",
    async (action) => {
      renderThread(threadId);
      const create = startPromotion();
      renderThread(nextThreadId);

      if (action === "returning to it") {
        renderThread(threadId);
      } else {
        useComposerDraftStore.getState().setDraftThreadContext(threadId, { isTemporary: false });
        useTemporaryThreadStore.getState().clearTemporaryThread(threadId);
      }

      create.acknowledge();
      await expect(create.promotion).resolves.toBe("created");
      expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
      expect(api.terminal.close).not.toHaveBeenCalled();
      expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBe(threadId);
    },
  );

  it("does not delete the thread if focus returns while the terminal is closing", async () => {
    const finishClose = gateTerminalClose();
    renderThread(threadId);
    const create = startPromotion();
    renderThread(nextThreadId);
    create.acknowledge();
    await expect(create.promotion).resolves.toBe("created");
    await vi.waitFor(() => expect(api.terminal.close).toHaveBeenCalledTimes(1));

    renderThread(threadId);
    await finishClose();

    expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
    expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBe(threadId);
  });

  it.each(["reopened", "made permanent"])(
    "preserves a persisted temporary thread %s while the terminal closes",
    async (action) => {
      restorePersistedTemporaryThread();
      const finishClose = gateTerminalClose();
      renderThread(threadId);
      renderThread(nextThreadId);
      expect(api.terminal.close).toHaveBeenCalledTimes(1);

      if (action === "reopened") {
        renderThread(threadId);
      } else {
        useTemporaryThreadStore.getState().clearTemporaryThread(threadId);
      }
      await finishClose();

      expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
      expect(getThreadFromState(useStore.getState(), threadId)).toBeDefined();
    },
  );

  it("does not delete again when a removal overtakes terminal cleanup", async () => {
    const finishClose = gateTerminalClose();
    renderThread(threadId);
    const create = startPromotion();
    renderThread(nextThreadId);
    create.acknowledge();
    await create.promotion;
    await vi.waitFor(() => expect(api.terminal.close).toHaveBeenCalledOnce());
    useStore.getState().applyShellEvent({ kind: "thread-removed", threadId, sequence: 2 });
    await finishClose();
    await vi.waitFor(() =>
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull(),
    );
    expect(api.orchestration.dispatchCommand).toHaveBeenCalledOnce();
  });

  it("allows cleanup on the current server while an old terminal close is pending", async () => {
    restorePersistedTemporaryThread();
    const finishClose = gateTerminalClose();
    renderThread(threadId);
    renderThread(nextThreadId);
    resetThreadCreateReceipts();
    api.terminal.close.mockResolvedValue(undefined);
    renderThread(threadId);
    renderThread(nextThreadId);
    await finishClose();
    expect(api.terminal.close).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(api.orchestration.dispatchCommand).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      ),
    );
  });

  it("deletes a persisted temporary thread that remains inactive", async () => {
    restorePersistedTemporaryThread();
    renderThread(threadId);
    renderThread(nextThreadId);

    await vi.waitFor(() => {
      expect(api.orchestration.dispatchCommand).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      );
      expect(useTemporaryThreadStore.getState().temporaryThreadIds[threadId]).toBeUndefined();
    });
  });

  it("never treats a persisted draft flag as a delete receipt after restart", async () => {
    useComposerDraftStore.getState().markDraftThreadPromoting(threadId);
    renderThread(threadId);
    renderThread(nextThreadId);
    await vi.waitFor(() =>
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull(),
    );
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
  });

  it("does not close or remove a thread in a different project", () => {
    useStore
      .getState()
      .syncServerShellSnapshot(
        makeShellSnapshot(
          makeReadModelThread({ id: threadId, projectId: ProjectId.makeUnsafe("other-project") }),
        ),
      );
    renderThread(threadId);
    renderThread(nextThreadId);
    expect(api.terminal.close).not.toHaveBeenCalled();
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
  });

  it("does not delete a chat on a new server when an old terminal finishes closing", async () => {
    restorePersistedTemporaryThread();
    const finishClose = gateTerminalClose();
    renderThread(threadId);
    renderThread(nextThreadId);
    resetThreadCreateReceipts();
    await finishClose();
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
    expect(getThreadFromState(useStore.getState(), threadId)).toBeDefined();
  });

  it("preserves an unpromoted draft reopened while the terminal closes", async () => {
    const finishClose = gateTerminalClose();
    renderThread(threadId);
    renderThread(nextThreadId);
    expect(api.terminal.close).toHaveBeenCalledTimes(1);

    renderThread(threadId);
    await finishClose();

    expect(useComposerDraftStore.getState().getDraftThread(threadId)?.isTemporary).toBe(true);
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
  });

  it("preserves an active draft after its pending deletion is rejected", async () => {
    renderThread(threadId);
    const create = startPromotion();
    create.acknowledge();
    await expect(create.promotion).resolves.toBe("created");

    let rejectDelete!: (reason: Error) => void;
    const deleteAck = new Promise<never>((_, reject) => {
      rejectDelete = reject;
    });
    api.orchestration.dispatchCommand.mockReturnValueOnce(deleteAck);
    renderThread(nextThreadId);
    await vi.waitFor(() =>
      expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      ),
    );

    renderThread(threadId);
    const failure = new Error("delete rejected");
    rejectDelete(failure);
    await expect(deleteAck).rejects.toBe(failure);

    expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBe(threadId);
    expect(useTemporaryThreadStore.getState().temporaryThreadIds[threadId]).toBe(true);
  });

  it.each(["before", "after"] as const)(
    "deletes a thread whose promotion began during cleanup and completes %s terminal close",
    async (acknowledgmentTiming) => {
      const finishClose = gateTerminalClose();
      renderThread(threadId);
      renderThread(nextThreadId);
      expect(api.terminal.close).toHaveBeenCalledTimes(1);

      const create = startPromotion();
      if (acknowledgmentTiming === "before") {
        create.acknowledge();
        await expect(create.promotion).resolves.toBe("created");
      }
      await finishClose();
      if (acknowledgmentTiming === "after") {
        const draftBeforeAcknowledgment = useComposerDraftStore.getState().getDraftThread(threadId);
        create.acknowledge();
        await expect(create.promotion).resolves.toBe("created");
        expect(draftBeforeAcknowledgment?.isTemporary).toBe(true);
      }

      await vi.waitFor(() => {
        expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(2);
        expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
          expect.objectContaining({ type: "thread.delete", threadId }),
        );
        expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull();
      });
    },
  );

  it("waits for a replacement create when the initial send failed during cleanup", async () => {
    const finishClose = gateTerminalClose();
    renderThread(threadId);
    const first = startPromotion();
    renderThread(nextThreadId);
    first.reject(new Error("offline"));
    await expect(first.promotion).rejects.toThrow("offline");
    await vi.waitFor(() => expect(api.terminal.close).toHaveBeenCalledOnce());
    const replacement = startPromotion();
    await finishClose();
    await Promise.resolve();
    const preserved = useComposerDraftStore.getState().getDraftThread(threadId)?.isTemporary;
    replacement.acknowledge();
    await replacement.promotion;
    expect(preserved).toBe(true);
    await vi.waitFor(() =>
      expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      ),
    );
    expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull();
  });

  it("records a temporary thread it could not delete while leaving it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    restorePersistedTemporaryThread();
    api.orchestration.dispatchCommand.mockReturnValueOnce(
      Promise.reject(new Error("delete failed")),
    );

    renderThread(threadId);
    renderThread(nextThreadId);

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        "[temporary-thread] Temporary thread disposal did not complete",
        { threadId, reason: "delete-failed" },
      ),
    );
    // The marker is gone, so nothing will try again: the log is the only record.
    expect(useTemporaryThreadStore.getState().temporaryThreadIds[threadId]).toBeUndefined();
  });

  it.each(["before", "during"])(
    "handles a slow create started %s terminal close once",
    async (timing) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      renderThread(threadId);
      const finishClose = gateTerminalClose();
      const first = timing === "before" ? startPromotion() : null;
      renderThread(nextThreadId);
      const create = first ?? startPromotion();
      await finishClose();
      await vi.advanceTimersByTimeAsync(TEMPORARY_THREAD_DECISION_TIMEOUT_MS);
      expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
      expect(useComposerDraftStore.getState().getDraftThread(threadId)?.isTemporary).toBe(true);

      renderThread(threadId);
      renderThread(nextThreadId);
      create.acknowledge();
      await create.promotion;
      await vi.advanceTimersByTimeAsync(0);
      expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(2);
      expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      );
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull();
    },
  );

  it("cleans up the local draft without deleting an unconfirmed server thread", async () => {
    renderThread(threadId);
    const create = startPromotion();
    renderThread(nextThreadId);

    const failure = new Error("creation rejected");
    create.reject(failure);
    await expect(create.promotion).rejects.toBe(failure);
    await vi.waitFor(() => {
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull();
    });
    expect(api.terminal.close).toHaveBeenCalledWith({ threadId, deleteHistory: true });
    expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
  });
});
