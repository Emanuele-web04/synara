import { ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INFINITY_LAYOUT_STORAGE_KEY, INFINITY_LAYOUT_STORAGE_VERSION } from "./infinityStore";

const ORIGINAL_LOCAL_STORAGE = globalThis.localStorage;

function createMemoryStorage(): Storage {
  const storage = new Map<string, string>();
  return {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() {
      return storage.size;
    },
  } as Storage;
}

const STORED_LAYOUT = JSON.stringify({
  version: 1,
  state: {
    activeDesktopId: "release",
    desktops: [
      {
        id: "release",
        name: "Release",
        focusedPaneId: "p1",
        camera: { x: 8, y: 8, zoom: 1 },
        panes: [
          { id: "p1", threadId: "thread-1", col: 0, row: 0 },
          { id: "p2", threadId: "thread-2", col: 0, row: 0 },
        ],
      },
    ],
  },
});

async function freshStore() {
  vi.resetModules();
  return import("./infinityStore");
}

describe("infinityStore", () => {
  beforeEach(() => {
    globalThis.localStorage = createMemoryStorage();
  });

  afterEach(() => {
    vi.doUnmock("./betaFeatures");
    vi.resetModules();
    globalThis.localStorage = ORIGINAL_LOCAL_STORAGE;
  });

  it("hydrates a stored layout through the sanitizer", async () => {
    globalThis.localStorage.setItem(INFINITY_LAYOUT_STORAGE_KEY, STORED_LAYOUT);
    const { useInfinityStore } = await freshStore();
    const state = useInfinityStore.getState();
    expect(state.hasHydrated).toBe(true);
    expect(state.activeDesktopId).toBe("release");
    const [desktop] = state.desktops;
    expect(desktop?.name).toBe("Release");
    // Two panes never share a cell.
    expect(desktop?.panes.map((pane) => [pane.col, pane.row])).not.toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it("migrates a version 1 layout: desktops, panes and focus stay, cameras are placed again", async () => {
    globalThis.localStorage.setItem(
      INFINITY_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: {
          activeDesktopId: "release",
          desktops: [
            {
              id: "release",
              name: "Release",
              focusedPaneId: "p2",
              camera: { x: -900, y: 8, zoom: 3.03 },
              panes: [
                { id: "p1", threadId: "thread-1", col: 0, row: 0 },
                { id: "p2", threadId: "thread-2", col: 1, row: 0 },
              ],
            },
          ],
        },
      }),
    );
    const { useInfinityStore } = await freshStore();
    const [desktop] = useInfinityStore.getState().desktops;
    expect(desktop?.camera).toBeNull();
    expect(desktop?.focusedPaneId).toBe("p2");
    expect(desktop?.panes.map((pane) => pane.id)).toEqual(["p1", "p2"]);
    // The next write carries the new version, so the migration runs once.
    useInfinityStore.getState().setDesktopCamera("release", { x: 1, y: 2, zoom: 1 });
    const stored = JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!);
    expect(stored.version).toBe(INFINITY_LAYOUT_STORAGE_VERSION);
    expect(stored.state.desktops[0].camera).toEqual({ x: 1, y: 2, zoom: 1 });
  });

  it("keeps a current layout's cameras", async () => {
    globalThis.localStorage.setItem(
      INFINITY_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: INFINITY_LAYOUT_STORAGE_VERSION,
        state: JSON.parse(STORED_LAYOUT).state,
      }),
    );
    const { useInfinityStore } = await freshStore();
    expect(useInfinityStore.getState().desktops[0]?.camera).toEqual({ x: 8, y: 8, zoom: 1 });
  });

  it("persists Centered mode as an optional field, and loads layouts without it as off", async () => {
    globalThis.localStorage.setItem(INFINITY_LAYOUT_STORAGE_KEY, STORED_LAYOUT);
    const { useInfinityStore } = await freshStore();
    expect(useInfinityStore.getState().centered).toBe(false);
    // Off is not written at all, so the stored shape only grows when it is on.
    useInfinityStore.getState().setDesktopCamera("release", { x: 1, y: 2, zoom: 1 });
    expect(
      JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!).state,
    ).not.toHaveProperty("centered");
    useInfinityStore.getState().setCentered(true);
    const stored = JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!);
    expect(stored.state.centered).toBe(true);
    expect(stored.version).toBe(INFINITY_LAYOUT_STORAGE_VERSION);
    const reloaded = await freshStore();
    expect(reloaded.useInfinityStore.getState().centered).toBe(true);
  });

  it("persists the panes' width as an optional field, clamped, and loads layouts without it at the default", async () => {
    globalThis.localStorage.setItem(INFINITY_LAYOUT_STORAGE_KEY, STORED_LAYOUT);
    const { useInfinityStore } = await freshStore();
    const logic = await import("./infinity.logic");
    expect(useInfinityStore.getState().paneWidth).toBe(logic.INFINITY_CELL_WIDTH);
    // The default is not written at all.
    useInfinityStore.getState().setDesktopCamera("release", { x: 1, y: 2, zoom: 1 });
    expect(
      JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!).state,
    ).not.toHaveProperty("paneWidth");
    useInfinityStore.getState().setPaneWidth(600);
    // The geometry takes it at once, for the camera's callbacks outside React.
    expect(logic.infinityCellWidth()).toBe(600);
    const stored = JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!);
    expect(stored.state.paneWidth).toBe(600);
    stored.state.paneWidth = 99_999;
    globalThis.localStorage.setItem(INFINITY_LAYOUT_STORAGE_KEY, JSON.stringify(stored));
    const reloaded = await freshStore();
    const reloadedLogic = await import("./infinity.logic");
    expect(reloaded.useInfinityStore.getState().paneWidth).toBe(
      reloadedLogic.INFINITY_MAX_CELL_WIDTH,
    );
    expect(reloadedLogic.infinityCellWidth()).toBe(reloadedLogic.INFINITY_MAX_CELL_WIDTH);
  });

  it("persists each desktop's inspector, and loads layouts saved before it as closed", async () => {
    globalThis.localStorage.setItem(
      INFINITY_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: INFINITY_LAYOUT_STORAGE_VERSION,
        state: JSON.parse(STORED_LAYOUT).state,
      }),
    );
    const { useInfinityStore } = await freshStore();
    expect(useInfinityStore.getState().desktops[0]?.inspectorOpen ?? false).toBe(false);
    useInfinityStore.getState().setInspectorOpen("release", true);
    const stored = JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!);
    expect(stored.state.desktops[0].inspectorOpen).toBe(true);
    const reloaded = await freshStore();
    expect(reloaded.useInfinityStore.getState().desktops[0]?.inspectorOpen).toBe(true);
  });

  it("never reads or rewrites the stored layout when gated off", async () => {
    globalThis.localStorage.setItem(INFINITY_LAYOUT_STORAGE_KEY, STORED_LAYOUT);
    vi.doMock("./betaFeatures", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./betaFeatures")>()),
      INFINITY_ON: false,
    }));
    const { useInfinityStore } = await freshStore();
    const state = useInfinityStore.getState();
    expect(state.hasHydrated).toBe(false);
    expect(state.desktops.map((desktop) => desktop.id)).not.toContain("release");
    expect(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)).toBe(STORED_LAYOUT);
  });

  it("names new desktops uniquely and opens a thread on the chosen one", async () => {
    const { useInfinityStore, openThreadInInfinity } = await freshStore();
    const store = useInfinityStore.getState();
    const firstId = store.desktops[0]!.id;
    store.renameDesktop(firstId, "Desktop 2");
    const secondId = useInfinityStore.getState().addDesktop();
    const names = useInfinityStore.getState().desktops.map((desktop) => desktop.name);
    expect(new Set(names).size).toBe(names.length);
    expect(useInfinityStore.getState().activeDesktopId).toBe(secondId);

    const threadId = ThreadId.makeUnsafe("thread-open");
    expect(openThreadInInfinity(threadId, firstId)).toBe(firstId);
    const state = useInfinityStore.getState();
    expect(state.activeDesktopId).toBe(firstId);
    const desktop = state.desktops.find((entry) => entry.id === firstId)!;
    expect(desktop.panes.map((pane) => pane.threadId)).toEqual([threadId]);
    expect(desktop.focusedPaneId).toBe(desktop.panes[0]!.id);
    // Opening it again focuses the same pane instead of adding a second one.
    openThreadInInfinity(threadId, firstId);
    expect(
      useInfinityStore.getState().desktops.find((entry) => entry.id === firstId)!.panes,
    ).toHaveLength(1);
  });

  it("asks the canvas to show a pane opened from the sidebar, new or already there", async () => {
    const { useInfinityStore, openThreadInInfinity } = await freshStore();
    const desktopId = useInfinityStore.getState().desktops[0]!.id;
    openThreadInInfinity(ThreadId.makeUnsafe("thread-a"), desktopId);
    const paneId = useInfinityStore.getState().desktops[0]!.panes[0]!.id;
    const first = useInfinityStore.getState().revealRequest;
    expect(first).toMatchObject({ desktopId, paneId });
    openThreadInInfinity(ThreadId.makeUnsafe("thread-a"), desktopId);
    const second = useInfinityStore.getState().revealRequest;
    expect(second).toMatchObject({ desktopId, paneId });
    expect(second!.nonce).toBeGreaterThan(first!.nonce);
    useInfinityStore.getState().clearRevealRequest(first!.nonce);
    expect(useInfinityStore.getState().revealRequest).toBe(second);
    useInfinityStore.getState().clearRevealRequest(second!.nonce);
    expect(useInfinityStore.getState().revealRequest).toBeNull();
    // The request and the inspected thread are this session's: never persisted.
    useInfinityStore.getState().setInspectedThreadId(ThreadId.makeUnsafe("thread-a"));
    useInfinityStore.getState().requestReveal(desktopId, paneId);
    const stored = JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!);
    expect(stored.state).not.toHaveProperty("revealRequest");
    expect(stored.state).not.toHaveProperty("inspectedThreadId");
  });

  it("never gives a side chat a pane of its own", async () => {
    const { useInfinityStore, openThreadInInfinity } = await freshStore();
    const { useStore } = await import("./store");
    const sidechatId = ThreadId.makeUnsafe("thread-side");
    useStore.setState({
      sidebarThreadSummaryById: {
        [sidechatId]: { id: sidechatId, sidechatSourceThreadId: "thread-source" },
      },
    } as never);
    const desktopId = useInfinityStore.getState().desktops[0]!.id;
    expect(openThreadInInfinity(sidechatId, desktopId)).toBe(desktopId);
    expect(useInfinityStore.getState().desktops[0]!.panes).toEqual([]);
    expect(useInfinityStore.getState().revealRequest).toBeNull();
  });

  it("deletes only a desktop's layout and keeps the last one", async () => {
    const { useInfinityStore } = await freshStore();
    const store = useInfinityStore.getState();
    const onlyId = store.desktops[0]!.id;
    store.deleteDesktop(onlyId);
    expect(useInfinityStore.getState().desktops.map((desktop) => desktop.id)).toEqual([onlyId]);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(ThreadId.makeUnsafe("thread-kept"), secondId);
    useInfinityStore.getState().deleteDesktop(secondId);
    const state = useInfinityStore.getState();
    expect(state.desktops.map((desktop) => desktop.id)).toEqual([onlyId]);
    expect(state.activeDesktopId).toBe(onlyId);
  });

  it("undoes and redoes adds, moves and closes, and never persists the history", async () => {
    const { useInfinityStore } = await freshStore();
    const store = useInfinityStore.getState();
    const desktopId = store.desktops[0]!.id;
    const { paneId } = store.addThreadPane(ThreadId.makeUnsafe("thread-a"), desktopId);
    // Focusing an existing pane again is not a step.
    store.addThreadPane(ThreadId.makeUnsafe("thread-a"), desktopId);
    store.movePane(desktopId, paneId, { col: 2, row: 1 });
    const closeId = useInfinityStore.getState().removePane(desktopId, paneId);
    expect(closeId).not.toBeNull();
    expect(useInfinityStore.getState().desktops[0]!.panes).toEqual([]);

    expect(useInfinityStore.getState().undo()).toBe(true);
    expect(useInfinityStore.getState().desktops[0]!.panes[0]).toMatchObject({ col: 2, row: 1 });
    // After an undo the canvas keeps the pane in view (not a centring "show").
    expect(useInfinityStore.getState().revealRequest).toMatchObject({ paneId, mode: "keep" });
    expect(useInfinityStore.getState().undo()).toBe(true);
    expect(useInfinityStore.getState().desktops[0]!.panes[0]).toMatchObject({ col: 0, row: 0 });
    expect(useInfinityStore.getState().undo()).toBe(true);
    expect(useInfinityStore.getState().desktops[0]!.panes).toEqual([]);
    expect(useInfinityStore.getState().undo()).toBe(false);
    expect(useInfinityStore.getState().redo()).toBe(true);
    expect(useInfinityStore.getState().desktops[0]!.panes[0]?.id).toBe(paneId);

    const stored = JSON.parse(globalThis.localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!);
    expect(stored.state).not.toHaveProperty("history");
  });

  it("restores a deleted desktop at its place and switches to it", async () => {
    const { useInfinityStore } = await freshStore();
    const firstId = useInfinityStore.getState().desktops[0]!.id;
    const secondId = useInfinityStore.getState().addDesktop();
    const thirdId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(ThreadId.makeUnsafe("thread-b"), secondId);
    useInfinityStore.getState().setDesktopCamera(secondId, { x: 40, y: 50, zoom: 0.75 });
    const before = useInfinityStore.getState().desktops[1]!;
    useInfinityStore.getState().setActiveDesktop(thirdId);
    const deleteId = useInfinityStore.getState().deleteDesktop(secondId);
    expect(deleteId).not.toBeNull();
    // The toast's Undo for that step.
    expect(useInfinityStore.getState().undoEntry(deleteId!)).toBe(true);
    const state = useInfinityStore.getState();
    expect(state.desktops.map((desktop) => desktop.id)).toEqual([firstId, secondId, thirdId]);
    expect(state.desktops[1]).toEqual(before);
    expect(state.activeDesktopId).toBe(secondId);
    // A second Undo from a stale toast does nothing.
    expect(useInfinityStore.getState().undoEntry(deleteId!)).toBe(false);
  });

  it("tidies a desktop as one undoable step and keeps the focused pane in view", async () => {
    const { useInfinityStore } = await freshStore();
    const desktopId = useInfinityStore.getState().desktops[0]!.id;
    const ids = ["a", "b", "c"].map(
      (name) =>
        useInfinityStore.getState().addThreadPane(ThreadId.makeUnsafe(`thread-${name}`)).paneId,
    );
    useInfinityStore.getState().movePane(desktopId, ids[0]!, { col: 0, row: 3 });
    useInfinityStore.getState().setFocusedPane(desktopId, ids[1]!);
    const cellsOf = () =>
      useInfinityStore.getState().desktops[0]!.panes.map((pane) => [pane.col, pane.row]);
    const messy = cellsOf();
    expect(useInfinityStore.getState().tidyDesktop(desktopId, [ids[2]!, ids[1]!, ids[0]!])).toBe(
      true,
    );
    expect(useInfinityStore.getState().revealRequest).toMatchObject({
      paneId: ids[1],
      mode: "keep",
    });
    const tidy = cellsOf();
    expect(tidy).toEqual([
      [2, 0],
      [1, 0],
      [0, 0],
    ]);
    // Tidying a tidy desktop the same way changes nothing and records nothing.
    expect(useInfinityStore.getState().tidyDesktop(desktopId, [ids[2]!, ids[1]!, ids[0]!])).toBe(
      false,
    );
    useInfinityStore.getState().undo();
    expect(cellsOf()).toEqual(messy);
    useInfinityStore.getState().redo();
    expect(cellsOf()).toEqual(tidy);
  });

  it("stacks a desktop until it is tidied up another way, undo included", async () => {
    const { useInfinityStore } = await freshStore();
    const desktopId = useInfinityStore.getState().desktops[0]!.id;
    const add = (name: string) =>
      useInfinityStore.getState().addThreadPane(ThreadId.makeUnsafe(`thread-${name}`)).paneId;
    const cellsOf = () =>
      useInfinityStore.getState().desktops[0]!.panes.map((pane) => [pane.col, pane.row]);
    const ids = [add("a"), add("b")];
    useInfinityStore.getState().tidyDesktop(desktopId, ids, true);
    add("c");
    const column = [
      [0, 0],
      [0, 1],
      [0, 2],
    ];
    expect(cellsOf()).toEqual(column);
    useInfinityStore.getState().undo();
    useInfinityStore.getState().undo();
    // Before stacking: side by side, and new chats go right again.
    add("d");
    expect(cellsOf()).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
    ]);
  });

  it("moves panes together as one undoable step, without gliding them", async () => {
    const { useInfinityStore } = await freshStore();
    const desktopId = useInfinityStore.getState().desktops[0]!.id;
    const ids = ["a", "b", "c"].map(
      (name) =>
        useInfinityStore.getState().addThreadPane(ThreadId.makeUnsafe(`thread-${name}`)).paneId,
    );
    const cellsOf = () =>
      useInfinityStore.getState().desktops[0]!.panes.map((pane) => [pane.col, pane.row]);
    const nonce = useInfinityStore.getState().arrangeNonce;
    useInfinityStore
      .getState()
      .movePanes(desktopId, new Set([ids[0]!, ids[2]!]), { col: 0, row: 2 });
    expect(cellsOf()).toEqual([
      [0, 2],
      [1, 0],
      [2, 2],
    ]);
    expect(useInfinityStore.getState().arrangeNonce).toBe(nonce);
    useInfinityStore.getState().undo();
    expect(cellsOf()).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
    ]);
    useInfinityStore.getState().redo();
    expect(cellsOf()[2]).toEqual([2, 2]);
  });

  it("puts a new child below its parent without taking focus, as an undoable add", async () => {
    const { useInfinityStore } = await freshStore();
    const desktopId = useInfinityStore.getState().desktops[0]!.id;
    const parent = ThreadId.makeUnsafe("thread-parent");
    const other = ThreadId.makeUnsafe("thread-other");
    const { paneId: parentPaneId } = useInfinityStore.getState().addThreadPane(parent);
    useInfinityStore.getState().addThreadPane(other);
    useInfinityStore
      .getState()
      .movePane(desktopId, useInfinityStore.getState().desktops[0]!.panes[1]!.id, {
        col: 0,
        row: 1,
      });
    useInfinityStore.getState().setFocusedPane(desktopId, parentPaneId);
    const childId = useInfinityStore
      .getState()
      .addChildPane(ThreadId.makeUnsafe("thread-child"), parent);
    expect(childId).not.toBeNull();
    const desktop = useInfinityStore.getState().desktops[0]!;
    // Row below the parent; its column is taken, so the first free cell to the right.
    expect(desktop.panes.find((pane) => pane.id === childId)).toMatchObject({ col: 1, row: 1 });
    expect(desktop.focusedPaneId).toBe(parentPaneId);
    // Already on a desktop, or a parent on none: nothing.
    expect(
      useInfinityStore.getState().addChildPane(ThreadId.makeUnsafe("thread-child"), parent),
    ).toBeNull();
    expect(
      useInfinityStore
        .getState()
        .addChildPane(ThreadId.makeUnsafe("thread-x"), ThreadId.makeUnsafe("thread-nowhere")),
    ).toBeNull();
    useInfinityStore.getState().undo();
    expect(useInfinityStore.getState().desktops[0]!.panes.some((pane) => pane.id === childId)).toBe(
      false,
    );
  });

  describe("chats in the sidebar's Priority", () => {
    const chat = (id: string, turnId: string | null = "turn-1") => ({
      id: ThreadId.makeUnsafe(id),
      turnId,
    });

    it("get one pane each on the active desktop, without taking focus or an undo step", async () => {
      const { useInfinityStore } = await freshStore();
      const store = useInfinityStore.getState();
      const firstId = store.desktops[0]!.id;
      store.addThreadPane(ThreadId.makeUnsafe("elsewhere"), firstId);
      const secondId = store.addDesktop();
      const { paneId } = store.addThreadPane(ThreadId.makeUnsafe("open"), secondId);
      const panesOf = (desktopId: string) =>
        useInfinityStore
          .getState()
          .desktops.find((desktop) => desktop.id === desktopId)!
          .panes.map((pane) => pane.threadId);

      const priority = [chat("elsewhere"), chat("running"), chat("open"), chat("waiting", null)];
      store.addPriorityPanes(priority);
      store.addPriorityPanes(priority);
      expect(panesOf(firstId)).toEqual(["elsewhere"]);
      expect(panesOf(secondId)).toEqual(["open", "running", "waiting"]);
      expect(
        useInfinityStore.getState().desktops.find((desktop) => desktop.id === secondId)!
          .focusedPaneId,
      ).toBe(paneId);
      // The last step is still the user's own add.
      useInfinityStore.getState().undo();
      expect(panesOf(secondId)).toEqual(["running", "waiting"]);
    });

    it("stay off the canvas once closed, reload included, until they run again", async () => {
      const first = await freshStore();
      first.useInfinityStore.getState().addPriorityPanes([chat("a")]);
      const desktop = first.useInfinityStore.getState().desktops[0]!;
      first.useInfinityStore.getState().removePane(desktop.id, desktop.panes[0]!.id);

      const { useInfinityStore } = await freshStore();
      const threadsOnCanvas = () =>
        useInfinityStore.getState().desktops[0]!.panes.map((pane) => pane.threadId);
      useInfinityStore.getState().addPriorityPanes([chat("a")]);
      expect(threadsOnCanvas()).toEqual([]);
      useInfinityStore.getState().addPriorityPanes([chat("a", "turn-2")]);
      expect(threadsOnCanvas()).toEqual(["a"]);
    });

    it("come back after leaving Priority and entering it again", async () => {
      const { useInfinityStore } = await freshStore();
      const store = useInfinityStore.getState();
      store.addPriorityPanes([chat("a")]);
      const desktop = useInfinityStore.getState().desktops[0]!;
      store.removePane(desktop.id, desktop.panes[0]!.id);
      store.addPriorityPanes([]);
      store.addPriorityPanes([chat("a")]);
      expect(useInfinityStore.getState().desktops[0]!.panes).toHaveLength(1);
    });
  });
});
