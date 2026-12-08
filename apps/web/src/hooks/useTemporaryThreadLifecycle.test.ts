import { CommandId, ProjectId, ThreadId, type ClientOrchestrationCommand } from "@synara/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerDraftStore } from "../composerDraftStore";
import { promoteThreadCreate } from "../lib/threadCreatePromotion";
import { useStore } from "../store";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { reactHookHarness } from "../test/reactHookHarness";
import { getThreadFromState } from "../threadDerivation";
import { useTemporaryThreadLifecycle } from "./useTemporaryThreadLifecycle";

const api = vi.hoisted(() => ({
  orchestration: { dispatchCommand: vi.fn() },
  terminal: { close: vi.fn() },
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("../test/reactHookHarness")).reactHookHarnessMock,
}));
vi.mock("../nativeApi", () => ({ readNativeApi: () => api }));

const threadId = ThreadId.makeUnsafe("temporary-thread");
const projectId = ProjectId.makeUnsafe("project");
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
    api.terminal.close.mockResolvedValue(undefined);
  });

  afterEach(() => {
    useStore.setState(useStore.getInitialState(), true);
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
    useTemporaryThreadStore.setState(useTemporaryThreadStore.getInitialState(), true);
    vi.resetAllMocks();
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
    let finishClose!: () => void;
    const terminalClosed = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    api.terminal.close.mockReturnValue(terminalClosed);
    renderThread(threadId);
    const create = startPromotion();
    renderThread(nextThreadId);
    create.acknowledge();
    await expect(create.promotion).resolves.toBe("created");
    await vi.waitFor(() => expect(api.terminal.close).toHaveBeenCalledTimes(1));

    renderThread(threadId);
    finishClose();
    await terminalClosed;
    await Promise.resolve();

    expect(api.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
    expect(useComposerDraftStore.getState().getDraftThread(threadId)?.promotedTo).toBe(threadId);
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
