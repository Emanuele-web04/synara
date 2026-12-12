import { CommandId, ProjectId, ThreadId, type ClientOrchestrationCommand } from "@synara/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerDraftStore } from "../composerDraftStore";
import { promoteThreadCreate } from "../lib/threadCreatePromotion";
import { useStore } from "../store";
import { makeReadModelThread, makeShellSnapshot } from "../storeTestFixtures";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { reactHookHarness } from "../test/reactHookHarness";
import { getThreadFromState } from "../threadDerivation";
import {
  disposeTemporaryThread,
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
  let acknowledge!: () => void;
  let reject!: (reason: Error) => void;
  const createAck = new Promise<{ sequence: number }>((resolve, rejectAck) => {
    acknowledge = () => resolve({ sequence: 1 });
    reject = rejectAck;
  });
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
  let finishClose!: () => void;
  const terminalClosed = new Promise<void>((resolve) => {
    finishClose = resolve;
  });
  api.terminal.close.mockReturnValue(terminalClosed);
  return async () => {
    finishClose();
    await terminalClosed;
    await Promise.resolve();
  };
}

function disposeDirectly(isThreadActive: () => boolean) {
  return disposeTemporaryThread({
    temporaryThreadId: threadId,
    isThreadActive,
    disposingThreadIds: new Set<ThreadId>(),
    clearDraftThread: (id) => useComposerDraftStore.getState().clearDraftThread(id),
    clearTerminalState: () => {},
    removeThreadFromSplitViews: () => {},
    clearTemporaryThread: (id) => useTemporaryThreadStore.getState().clearTemporaryThread(id),
  });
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
    await new Promise((resolve) => setTimeout(resolve, 0));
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

  it("reports a failure instead of waiting forever on a create that never settles", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const create = startPromotion();
    try {
      renderThread(threadId);
      // Promotion starts and never acknowledges: the disposal has to end anyway.
      renderThread(nextThreadId);
      const disposal = disposeDirectly(() => false);

      await vi.advanceTimersByTimeAsync(TEMPORARY_THREAD_DECISION_TIMEOUT_MS - 1);
      let settled = false;
      void disposal.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(disposal).resolves.toEqual({
        disposed: false,
        reason: "pending-create-timeout",
      });
    } finally {
      vi.useRealTimers();
      // Leave no pending create behind for the next test in the shuffled file.
      create.reject(new Error("cleanup"));
      await create.promotion.catch(() => undefined);
    }
  });

  it("drops the temporary marker when an inactive thread cannot be deleted", async () => {
    restorePersistedTemporaryThread();
    api.orchestration.dispatchCommand.mockReturnValueOnce(
      Promise.reject(new Error("delete failed")),
    );

    await expect(disposeDirectly(() => false)).resolves.toEqual({
      disposed: false,
      reason: "delete-failed",
    });

    // Nothing will retry a thread the reader has left, so it must not stay a
    // temporary thread: no marker, no draft claiming to be one.
    expect(useTemporaryThreadStore.getState().temporaryThreadIds[threadId]).toBeUndefined();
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

  it("retries disposal when the create it timed out on finally settles", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const create = startPromotion();
    try {
      renderThread(threadId);
      renderThread(nextThreadId);
      await vi.advanceTimersByTimeAsync(TEMPORARY_THREAD_DECISION_TIMEOUT_MS);

      // The deadline passed while the create was in flight: nothing is deleted yet.
      expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
      expect(useComposerDraftStore.getState().getDraftThread(threadId)?.isTemporary).toBe(true);

      create.acknowledge();
      await expect(create.promotion).resolves.toBe("created");
      // The retry settles through several linked promises before it clears the draft.
      for (let turn = 0; turn < 60; turn += 1) {
        if (useComposerDraftStore.getState().getDraftThread(threadId) === null) break;
        await Promise.resolve();
      }

      expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      );
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull();
      expect(useTemporaryThreadStore.getState().temporaryThreadIds[threadId]).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a create that started while the terminal was closing and missed the deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const finishClose = gateTerminalClose();
    try {
      renderThread(threadId);
      renderThread(nextThreadId);
      expect(api.terminal.close).toHaveBeenCalledTimes(1);

      // The send reaches thread creation while the terminal is closing, after
      // the disposal read the in-flight record: only the retry can consume the
      // deadline that this create now misses.
      const create = startPromotion();
      await finishClose();
      await vi.advanceTimersByTimeAsync(TEMPORARY_THREAD_DECISION_TIMEOUT_MS);
      expect(api.orchestration.dispatchCommand).not.toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      );
      expect(useComposerDraftStore.getState().getDraftThread(threadId)?.isTemporary).toBe(true);

      create.acknowledge();
      await expect(create.promotion).resolves.toBe("created");
      for (let turn = 0; turn < 60; turn += 1) {
        if (useComposerDraftStore.getState().getDraftThread(threadId) === null) break;
        await Promise.resolve();
      }

      expect(api.orchestration.dispatchCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "thread.delete", threadId }),
      );
      expect(useComposerDraftStore.getState().getDraftThread(threadId)).toBeNull();
      expect(useTemporaryThreadStore.getState().temporaryThreadIds[threadId]).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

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
