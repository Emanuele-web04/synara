// FILE: useTerminalSurfaceController.bottomMigration.test.ts
// Purpose: Verifies close ownership for bottom-terminal tiles that were migrated to the right dock.
// Layer: Terminal surface controller tests

import { ThreadId } from "@synara/contracts";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (index) => Array.from(data.keys())[index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, String(value));
    },
    removeItem: (key) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
  };
}

vi.stubGlobal("localStorage", createMemoryStorage());

const terminalSession = vi.hoisted(() => ({
  disposeAndClose: vi.fn(),
}));

vi.mock("~/nativeApi", () => ({ readNativeApi: () => ({}) }));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("~/components/terminal/terminalSession", () => ({
  disposeAndCloseTerminalSession: terminalSession.disposeAndClose,
}));

const { closeBottomTerminalPane } = await import("./useTerminalSurfaceController");
const { useBottomTerminalStore } = await import("../bottomTerminalStore");
const { dockTerminalThreadId } = await import("../lib/dockTerminalScope");
const { useRightDockStore } = await import("../rightDockStore");
const { createRightDockPane } = await import("../rightDockStore.logic");
const { selectThreadTerminalState, useTerminalStateStore } = await import("../terminalStateStore");

const THREAD_ID = ThreadId.makeUnsafe("thread-bottom-close-migration");

describe("closeBottomTerminalPane migration ownership", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    useBottomTerminalStore.setState(useBottomTerminalStore.getInitialState(), true);
    useRightDockStore.setState(useRightDockStore.getInitialState(), true);
    useTerminalStateStore.setState(useTerminalStateStore.getInitialState(), true);
    terminalSession.disposeAndClose.mockReset().mockResolvedValue(undefined);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("removes the migrated right-dock owner when an in-flight bottom close finishes", async () => {
    const scopeId = dockTerminalThreadId(THREAD_ID);
    useTerminalStateStore.getState().ensureDockTerminal(scopeId, "pane-a", "terminal-a");
    useBottomTerminalStore.setState((store) => ({
      byThreadId: {
        ...store.byThreadId,
        [THREAD_ID]: {
          open: true,
          maximized: false,
          heightPx: 220,
          activeTabId: "tab-1",
          tabs: [
            {
              id: "tab-1",
              root: { kind: "leaf", id: "pane-a", terminalId: "terminal-a" },
              focusedPaneId: "pane-a",
              zoomedPaneId: null,
            },
          ],
        },
      },
    }));
    useRightDockStore.setState((store) => ({
      dockStateByThreadId: {
        ...store.dockStateByThreadId,
        [THREAD_ID]: {
          open: true,
          activePaneId: "pane-a",
          panes: [createRightDockPane({ paneId: "pane-a", kind: "terminal" })],
        },
      },
    }));

    await expect(
      closeBottomTerminalPane({ hostThreadId: THREAD_ID, confirmationEnabled: false }),
    ).resolves.toBe(true);

    expect(terminalSession.disposeAndClose).toHaveBeenCalledWith({
      api: {},
      threadId: scopeId,
      terminalId: "terminal-a",
      requireStructuredClose: true,
    });
    expect(useBottomTerminalStore.getState().byThreadId[THREAD_ID]?.tabs).toEqual([]);
    expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]?.panes).toEqual([]);
    expect(
      selectThreadTerminalState(useTerminalStateStore.getState().terminalStateByThreadId, scopeId)
        .terminalIds,
    ).not.toContain("terminal-a");
  });
});
