// FILE: bottomTerminalRightDockMigration.test.ts
// Purpose: Verifies ownership migration from compact bottom-terminal tiles to right-dock terminal panes.
// Layer: Terminal UI state tests

import { ThreadId } from "@synara/contracts";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { BottomTerminalThreadState } from "~/bottomTerminalStore.logic";
import type { RightDockPane } from "~/rightDockStore.logic";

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

const {
  migrateAllBottomTerminalPanesToRightDock,
  migrateBottomTerminalPanesToRightDock,
  removeMigratedRightDockTerminalPane,
} = await import("./bottomTerminalRightDockMigration");
const { selectBottomTerminalState, useBottomTerminalStore } =
  await import("../bottomTerminalStore");
const { dockTerminalThreadId } = await import("./dockTerminalScope");
const { selectRightDockState, useRightDockStore } = await import("../rightDockStore");
const { createRightDockPane } = await import("../rightDockStore.logic");
const { selectThreadTerminalState, useTerminalStateStore } = await import("../terminalStateStore");

const THREAD_ID = ThreadId.makeUnsafe("thread-bottom-migration");
const SECOND_THREAD_ID = ThreadId.makeUnsafe("thread-bottom-migration-second");

function leaf(id: string, terminalId: string) {
  return { kind: "leaf" as const, id, terminalId };
}

function splitWithTwoLeaves() {
  return {
    kind: "split" as const,
    id: "split-1",
    direction: "horizontal" as const,
    ratio: 0.5,
    first: leaf("pane-a", "terminal-a"),
    second: leaf("pane-b", "terminal-b"),
  };
}

function setBottomState(state: BottomTerminalThreadState) {
  useBottomTerminalStore.setState((store) => ({
    byThreadId: { ...store.byThreadId, [THREAD_ID]: state },
  }));
}

function setRightDockPanes(input: {
  panes: RightDockPane[];
  open: boolean;
  activePaneId: string | null;
}) {
  useRightDockStore.setState((store) => ({
    dockStateByThreadId: {
      ...store.dockStateByThreadId,
      [THREAD_ID]: {
        open: input.open,
        panes: input.panes,
        activePaneId: input.activePaneId,
      },
    },
  }));
}

describe("migrateBottomTerminalPanesToRightDock", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    useBottomTerminalStore.setState(useBottomTerminalStore.getInitialState(), true);
    useRightDockStore.setState(useRightDockStore.getInitialState(), true);
    useTerminalStateStore.setState(useTerminalStateStore.getInitialState(), true);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("moves every tile into the right dock with its live terminal id and clears the tiled layout", () => {
    setBottomState({
      open: true,
      maximized: true,
      heightPx: 333,
      activeTabId: "tab-1",
      tabs: [
        {
          id: "tab-1",
          root: splitWithTwoLeaves(),
          focusedPaneId: "pane-b",
          zoomedPaneId: null,
        },
        {
          id: "tab-2",
          root: leaf("pane-c", "terminal-c"),
          focusedPaneId: "pane-c",
          zoomedPaneId: null,
        },
      ],
    });
    setRightDockPanes({
      open: false,
      activePaneId: "pane-explorer",
      panes: [createRightDockPane({ paneId: "pane-explorer", kind: "explorer" })],
    });

    expect(migrateBottomTerminalPanesToRightDock(THREAD_ID)).toBe(3);

    const dock = selectRightDockState(THREAD_ID)(useRightDockStore.getState());
    expect(dock.open).toBe(true);
    expect(dock.activePaneId).toBe("pane-b");
    expect(dock.panes.map((pane) => pane.id)).toEqual([
      "pane-explorer",
      "pane-a",
      "pane-b",
      "pane-c",
    ]);
    expect(dock.panes.slice(1).map((pane) => pane.kind)).toEqual([
      "terminal",
      "terminal",
      "terminal",
    ]);

    const scopeId = dockTerminalThreadId(THREAD_ID);
    const terminalState = selectThreadTerminalState(
      useTerminalStateStore.getState().terminalStateByThreadId,
      scopeId,
    );
    expect(terminalState.dockTerminalIdsByPaneId).toMatchObject({
      "pane-a": "terminal-a",
      "pane-b": "terminal-b",
      "pane-c": "terminal-c",
    });
    expect(terminalState.terminalIds).toEqual(
      expect.arrayContaining(["terminal-a", "terminal-b", "terminal-c"]),
    );
    expect(terminalState.activeTerminalId).toBe("terminal-b");

    expect(selectBottomTerminalState(THREAD_ID)(useBottomTerminalStore.getState())).toMatchObject({
      open: false,
      maximized: false,
      heightPx: 333,
      tabs: [],
      activeTabId: null,
    });
  });

  it("keeps a closed dock closed while preserving the last focused hidden terminal", () => {
    setBottomState({
      open: false,
      maximized: false,
      heightPx: 220,
      activeTabId: "tab-1",
      tabs: [
        {
          id: "tab-1",
          root: splitWithTwoLeaves(),
          focusedPaneId: "pane-b",
          zoomedPaneId: null,
        },
      ],
    });

    expect(migrateBottomTerminalPanesToRightDock(THREAD_ID)).toBe(2);

    const dock = selectRightDockState(THREAD_ID)(useRightDockStore.getState());
    expect(dock.open).toBe(false);
    expect(dock.activePaneId).toBe("pane-b");
    expect(dock.panes.map((pane) => pane.id)).toEqual(["pane-a", "pane-b"]);
    const terminalState = selectThreadTerminalState(
      useTerminalStateStore.getState().terminalStateByThreadId,
      dockTerminalThreadId(THREAD_ID),
    );
    expect(terminalState.activeTerminalId).toBe("terminal-b");
  });

  it("does not duplicate a terminal pane that already owns a migrated tile", () => {
    setBottomState({
      open: true,
      maximized: false,
      heightPx: 220,
      activeTabId: "tab-1",
      tabs: [
        {
          id: "tab-1",
          root: splitWithTwoLeaves(),
          focusedPaneId: "pane-b",
          zoomedPaneId: null,
        },
      ],
    });
    setRightDockPanes({
      open: true,
      activePaneId: "pane-a",
      panes: [createRightDockPane({ paneId: "pane-a", kind: "terminal" })],
    });

    expect(migrateBottomTerminalPanesToRightDock(THREAD_ID)).toBe(1);

    const dock = selectRightDockState(THREAD_ID)(useRightDockStore.getState());
    expect(dock.panes.map((pane) => pane.id)).toEqual(["pane-a", "pane-b"]);
    expect(dock.activePaneId).toBe("pane-b");
  });

  it("is a no-op when the thread has no bottom terminal tiles", () => {
    expect(migrateBottomTerminalPanesToRightDock(THREAD_ID)).toBe(0);
    expect(useRightDockStore.getState().dockStateByThreadId[THREAD_ID]).toBeUndefined();
  });

  it("removes a migrated dock pane when its terminal session exits after the tile layout cleared", () => {
    setBottomState({
      open: false,
      maximized: false,
      heightPx: 220,
      activeTabId: "tab-1",
      tabs: [
        {
          id: "tab-1",
          root: leaf("pane-a", "terminal-a"),
          focusedPaneId: "pane-a",
          zoomedPaneId: null,
        },
      ],
    });
    migrateBottomTerminalPanesToRightDock(THREAD_ID);
    expect(selectRightDockState(THREAD_ID)(useRightDockStore.getState()).panes).toHaveLength(1);

    expect(removeMigratedRightDockTerminalPane(THREAD_ID, "terminal-a")).toBe(true);

    expect(selectRightDockState(THREAD_ID)(useRightDockStore.getState()).panes).toEqual([]);
    expect(removeMigratedRightDockTerminalPane(THREAD_ID, "terminal-a")).toBe(false);
  });

  it("migrates every persisted bottom-terminal thread when the compact layout is disabled", () => {
    for (const [threadId, paneId, terminalId] of [
      [THREAD_ID, "pane-a", "terminal-a"],
      [SECOND_THREAD_ID, "pane-b", "terminal-b"],
    ] as const) {
      useBottomTerminalStore.setState((store) => ({
        byThreadId: {
          ...store.byThreadId,
          [threadId]: {
            open: false,
            maximized: false,
            heightPx: 220,
            activeTabId: "tab-1",
            tabs: [
              {
                id: "tab-1",
                root: leaf(paneId, terminalId),
                focusedPaneId: paneId,
                zoomedPaneId: null,
              },
            ],
          },
        },
      }));
    }

    expect(migrateAllBottomTerminalPanesToRightDock()).toBe(2);

    for (const [threadId, paneId] of [
      [THREAD_ID, "pane-a"],
      [SECOND_THREAD_ID, "pane-b"],
    ] as const) {
      expect(selectBottomTerminalState(threadId)(useBottomTerminalStore.getState()).tabs).toEqual(
        [],
      );
      expect(
        selectRightDockState(threadId)(useRightDockStore.getState()).panes.map((pane) => pane.id),
      ).toEqual([paneId]);
    }
  });
});
