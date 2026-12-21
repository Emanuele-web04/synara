import { ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  addInfinityDesktop,
  arrangeInfinityPanes,
  createInfinityDesktop,
  deleteInfinityDesktop,
  findInfinityDesktop,
  moveInfinityPane,
  removeInfinityPane,
  renameInfinityDesktop,
  tidyInfinityCells,
  type InfinityDesktop,
  type InfinityLayoutState,
  type InfinityPane,
} from "./infinity.logic";
import {
  EMPTY_INFINITY_HISTORY,
  INFINITY_HISTORY_CAP,
  recordInfinityHistory,
  stepInfinityHistory,
  undoInfinityHistoryEntry,
  type InfinityHistory,
  type InfinityHistoryAction,
} from "./infinityHistory";

function pane(id: string, col: number, row: number): InfinityPane {
  return { id, threadId: ThreadId.makeUnsafe(`thread-${id}`), col, row };
}

function desktop(id: string, panes: InfinityPane[]): InfinityDesktop {
  return {
    ...createInfinityDesktop(id, id),
    panes,
    focusedPaneId: panes[0]?.id ?? null,
    camera: { x: 12, y: 34, zoom: 0.5 },
  };
}

function cells(state: InfinityLayoutState, desktopId: string) {
  return Object.fromEntries(
    findInfinityDesktop(state, desktopId)!.panes.map((entry) => [entry.id, [entry.col, entry.row]]),
  );
}

/** Applies an edit and records it, like the store does. */
function commit(
  current: { state: InfinityLayoutState; history: InfinityHistory },
  next: InfinityLayoutState,
  action: InfinityHistoryAction,
) {
  const recorded = recordInfinityHistory(current.history, action);
  return { state: next, history: recorded.history, id: recorded.id };
}

function step(
  current: { state: InfinityLayoutState; history: InfinityHistory },
  direction: "undo" | "redo",
) {
  const result = stepInfinityHistory(current.history, current.state, direction);
  expect(result).not.toBeNull();
  return result!;
}

describe("infinityHistory", () => {
  const twoDesktops: InfinityLayoutState = {
    desktops: [
      desktop("a", [pane("p1", 0, 0), pane("p2", 1, 0)]),
      desktop("b", [pane("q1", 0, 0)]),
    ],
    activeDesktopId: "a",
  };

  it("undoes and redoes a move, revealing the pane each time", () => {
    let current = { state: twoDesktops, history: EMPTY_INFINITY_HISTORY };
    current = commit(current, moveInfinityPane(current.state, "a", "p1", { col: 0, row: 2 }), {
      kind: "move",
      desktopId: "a",
      paneId: "p1",
      from: { col: 0, row: 0 },
      to: { col: 0, row: 2 },
    });
    const undone = step(current, "undo");
    expect(cells(undone.state, "a").p1).toEqual([0, 0]);
    expect(undone.reveal).toEqual({ desktopId: "a", paneId: "p1" });
    const redone = step(undone, "redo");
    expect(cells(redone.state, "a").p1).toEqual([0, 2]);
    expect(stepInfinityHistory(redone.history, redone.state, "redo")).toBeNull();
  });

  it("puts a closed pane back at its cell, or the nearest free one when it was taken", () => {
    let current = { state: twoDesktops, history: EMPTY_INFINITY_HISTORY };
    const closed = findInfinityDesktop(current.state, "a")!.panes[0]!;
    current = commit(current, removeInfinityPane(current.state, "a", "p1"), {
      kind: "close",
      desktopId: "a",
      pane: closed,
    });
    // Something else took its cell meanwhile (not history: a pane added outside it).
    const occupied = {
      ...current,
      state: {
        ...current.state,
        desktops: current.state.desktops.map((entry) =>
          entry.id === "a" ? { ...entry, panes: [...entry.panes, pane("p3", 0, 0)] } : entry,
        ),
      },
    };
    const back = step(current, "undo");
    expect(cells(back.state, "a").p1).toEqual([0, 0]);
    expect(back.reveal).toEqual({ desktopId: "a", paneId: "p1" });
    const nearest = step(occupied, "undo");
    expect(cells(nearest.state, "a").p1).not.toEqual([0, 0]);
    expect(Object.keys(cells(nearest.state, "a")).toSorted()).toEqual(["p1", "p2", "p3"]);
  });

  it("keeps one pane history per desktop and one shared history for desktops", () => {
    let current = { state: twoDesktops, history: EMPTY_INFINITY_HISTORY };
    // A move on desktop b, then a rename (desktops), then a move on desktop a.
    current = commit(current, moveInfinityPane(current.state, "b", "q1", { col: 3, row: 0 }), {
      kind: "move",
      desktopId: "b",
      paneId: "q1",
      from: { col: 0, row: 0 },
      to: { col: 3, row: 0 },
    });
    current = commit(current, renameInfinityDesktop(current.state, "b", "Renamed"), {
      kind: "rename-desktop",
      desktopId: "b",
      from: "b",
      to: "Renamed",
    });
    current = commit(current, moveInfinityPane(current.state, "a", "p2", { col: 5, row: 5 }), {
      kind: "move",
      desktopId: "a",
      paneId: "p2",
      from: { col: 1, row: 0 },
      to: { col: 5, row: 5 },
    });
    // On desktop a: its own move first (newest), then the rename; b's move is not a's.
    const first = step(current, "undo");
    expect(cells(first.state, "a").p2).toEqual([1, 0]);
    const second = step(first, "undo");
    expect(findInfinityDesktop(second.state, "b")!.name).toBe("b");
    expect(stepInfinityHistory(second.history, second.state, "undo")).toBeNull();
    expect(cells(second.state, "b").q1).toEqual([3, 0]);
    const redoRename = step(second, "redo");
    expect(findInfinityDesktop(redoRename.state, "b")!.name).toBe("Renamed");
    expect(cells(redoRename.state, "a").p2).toEqual([1, 0]);
    expect(cells(step(redoRename, "redo").state, "a").p2).toEqual([5, 5]);
    // Switching to desktop b reaches its move.
    const onB = { ...second, state: { ...second.state, activeDesktopId: "b" } };
    expect(cells(step(onB, "undo").state, "b").q1).toEqual([0, 0]);
  });

  it("brings a deleted desktop back at its place with its panes and camera", () => {
    const state: InfinityLayoutState = addInfinityDesktop(twoDesktops, desktop("c", []));
    let current = { state: { ...state, activeDesktopId: "b" }, history: EMPTY_INFINITY_HISTORY };
    const deleted = findInfinityDesktop(current.state, "b")!;
    current = commit(current, deleteInfinityDesktop(current.state, "b"), {
      kind: "delete-desktop",
      desktop: deleted,
      index: 1,
    });
    expect(current.state.desktops.map((entry) => entry.id)).toEqual(["a", "c"]);
    const back = step(current, "undo");
    expect(back.state.desktops.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(back.state.activeDesktopId).toBe("b");
    expect(findInfinityDesktop(back.state, "b")).toEqual(deleted);
    expect(back.reveal).toEqual({ desktopId: "b", paneId: "q1" });
    const again = step(back, "redo");
    expect(again.state.desktops.map((entry) => entry.id)).toEqual(["a", "c"]);
  });

  it("undoes a tidy-up and its redo in one step each", () => {
    const messy: InfinityLayoutState = {
      desktops: [desktop("a", [pane("p1", 4, 2), pane("p2", 0, 0), pane("p3", 2, 5)])],
      activeDesktopId: "a",
    };
    const panes = findInfinityDesktop(messy, "a")!.panes;
    const after = tidyInfinityCells(panes, ["p3", "p1", "p2"]);
    const before = Object.fromEntries(
      panes.map((entry) => [entry.id, { col: entry.col, row: entry.row }]),
    );
    let current = { state: messy, history: EMPTY_INFINITY_HISTORY };
    current = commit(current, arrangeInfinityPanes(messy, "a", after), {
      kind: "arrange",
      desktopId: "a",
      before,
      after,
      revealPaneId: "p1",
    });
    expect(cells(current.state, "a")).toEqual({ p1: [1, 0], p2: [2, 0], p3: [0, 0] });
    const undone = step(current, "undo");
    expect(cells(undone.state, "a")).toEqual({ p1: [4, 2], p2: [0, 0], p3: [2, 5] });
    expect(undone.reveal).toEqual({ desktopId: "a", paneId: "p1" });
    expect(cells(step(undone, "redo").state, "a")).toEqual(cells(current.state, "a"));
  });

  it("caps each history, and a new step drops what could be redone", () => {
    let history = EMPTY_INFINITY_HISTORY;
    for (let index = 0; index < INFINITY_HISTORY_CAP + 10; index += 1) {
      history = recordInfinityHistory(history, {
        kind: "move",
        desktopId: "a",
        paneId: "p1",
        from: { col: index, row: 0 },
        to: { col: index + 1, row: 0 },
      }).history;
    }
    expect(history.byDesktop.a!.undo).toHaveLength(INFINITY_HISTORY_CAP);
    // The oldest went first.
    expect(history.byDesktop.a!.undo[0]).toMatchObject({ from: { col: 10, row: 0 } });

    let current = { state: twoDesktops, history: EMPTY_INFINITY_HISTORY };
    current = commit(current, moveInfinityPane(current.state, "a", "p1", { col: 0, row: 1 }), {
      kind: "move",
      desktopId: "a",
      paneId: "p1",
      from: { col: 0, row: 0 },
      to: { col: 0, row: 1 },
    });
    const undone = step(current, "undo");
    const recorded = recordInfinityHistory(undone.history, {
      kind: "rename-desktop",
      desktopId: "a",
      from: "a",
      to: "Other",
    });
    // The pane history's redo survives a desktop step; a pane step on a would drop it.
    expect(recorded.history.byDesktop.a!.redo).toHaveLength(1);
    const paneStep = recordInfinityHistory(undone.history, {
      kind: "move",
      desktopId: "a",
      paneId: "p2",
      from: { col: 1, row: 0 },
      to: { col: 1, row: 1 },
    });
    expect(paneStep.history.byDesktop.a!.redo).toHaveLength(0);
  });

  it("skips a step that no longer changes anything", () => {
    let current = { state: twoDesktops, history: EMPTY_INFINITY_HISTORY };
    current = commit(current, moveInfinityPane(current.state, "a", "p1", { col: 0, row: 1 }), {
      kind: "move",
      desktopId: "a",
      paneId: "p1",
      from: { col: 0, row: 0 },
      to: { col: 0, row: 1 },
    });
    const added = pane("p9", 3, 3);
    current = commit(
      current,
      {
        ...current.state,
        desktops: current.state.desktops.map((entry) =>
          entry.id === "a" ? { ...entry, panes: [...entry.panes, added] } : entry,
        ),
      },
      { kind: "add", desktopId: "a", pane: added },
    );
    // Its thread went away (the pane with it), so undoing the add has nothing to take off.
    current = { ...current, state: removeInfinityPane(current.state, "a", "p9") };
    const undone = step(current, "undo");
    expect(cells(undone.state, "a").p1).toEqual([0, 0]);
    expect(undone.history.byDesktop.a!.redo.map((entry) => entry.kind)).toEqual(["move"]);
  });

  it("lets an undo toast undo its own step even after newer ones", () => {
    let current = { state: twoDesktops, history: EMPTY_INFINITY_HISTORY };
    const closed = findInfinityDesktop(current.state, "a")!.panes[0]!;
    const closing = commit(current, removeInfinityPane(current.state, "a", "p1"), {
      kind: "close",
      desktopId: "a",
      pane: closed,
    });
    current = commit(closing, moveInfinityPane(closing.state, "a", "p2", { col: 4, row: 0 }), {
      kind: "move",
      desktopId: "a",
      paneId: "p2",
      from: { col: 1, row: 0 },
      to: { col: 4, row: 0 },
    });
    const undone = undoInfinityHistoryEntry(current.history, current.state, closing.id);
    expect(undone).not.toBeNull();
    expect(cells(undone!.state, "a")).toEqual({ p1: [0, 0], p2: [4, 0] });
    // The move is still the newest step to undo; the close is gone from the undo side.
    expect(undone!.history.byDesktop.a!.undo.map((entry) => entry.kind)).toEqual(["move"]);
    expect(undoInfinityHistoryEntry(undone!.history, undone!.state, closing.id)).toBeNull();
  });
});
