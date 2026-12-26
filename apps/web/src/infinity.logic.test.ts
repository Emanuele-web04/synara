import { ThreadId } from "@synara/contracts";
import { afterEach, describe, expect, it } from "vitest";

import type { ThreadStatusPill } from "./components/Sidebar.logic";
import {
  INFINITY_CELL_HEIGHT,
  INFINITY_CELL_WIDTH,
  INFINITY_GUTTER,
  INFINITY_MAX_CELL_WIDTH,
  INFINITY_MIN_CELL_WIDTH,
  INFINITY_LIVE_PANE_CAP,
  INFINITY_MAX_ZOOM,
  INFINITY_MIN_ZOOM,
  INFINITY_PITCH_X,
  INFINITY_PITCH_Y,
  activeInfinityDesktop,
  addInfinityChildPane,
  addInfinityDesktop,
  addInfinityThreadPane,
  adjacentInfinityDesktopId,
  appendInfinityPanes,
  centreInfinityCamera,
  clampInfinityCellWidth,
  clampInfinityZoom,
  createInfinityDesktop,
  cycleInfinityPane,
  deleteInfinityDesktop,
  fitAllInfinityCamera,
  infinityCellScreenRect,
  infinityCellWidth,
  infinityCellWorldRect,
  infinityPitchX,
  infinityCellVisibleShare,
  infinityChildConnectors,
  infinityDesktopStatusPill,
  infinityEdgeIndicators,
  infinityMetrics,
  infinityLeasedThreadIds,
  infinityMinimapFrame,
  infinityMinimapPaneRect,
  infinityPaneInDirection,
  infinityPanesInReadingOrder,
  infinityTidyOrder,
  infinityVisibleCellRange,
  infinityVisibleDockStates,
  isCellInRange,
  keepInfinityCellInView,
  moveInfinityPane,
  infinityPanesInMarquee,
  nearestFreeInfinityCell,
  nearestFreeInfinityOffset,
  newInfinityPaneCamera,
  nextFreeInfinityCell,
  nextInfinityAttentionPane,
  nextInfinityZoomStep,
  placeInfinityCamera,
  removeInfinityPane,
  removeInfinityThread,
  renameInfinityDesktop,
  resetInfinityLayoutCameras,
  sanitizeInfinityLayout,
  setInfinityCellWidth,
  screenToInfinityWorld,
  selectInfinityLivePaneIds,
  setActiveInfinityDesktop,
  setInfinityDesktopCamera,
  setInfinityFocusedPane,
  setInfinityInspectorOpen,
  snapInfinityCell,
  summarizeInfinityStatuses,
  tidyInfinityCells,
  zoomInfinityCameraAround,
  zoomInfinityCameraAt,
  zoomToInfinityPaneCamera,
  type InfinityCamera,
  type InfinityCell,
  type InfinityLayoutState,
  type InfinityMetrics,
  type InfinityPane,
} from "./infinity.logic";

/** The canvas of artboard "01": the route block (the dock floats inside it). */
const REFERENCE = infinityMetrics(1385, 852);
const thread = (id: string) => ThreadId.makeUnsafe(id);
const pane = (id: string, col: number, row: number): InfinityPane => ({
  id,
  threadId: thread(`thread-${id}`),
  col,
  row,
});

function layoutWith(panes: InfinityPane[], focusedPaneId: string | null = null) {
  const desktop = { ...createInfinityDesktop("d1", "Desktop 1"), panes, focusedPaneId };
  return { desktops: [desktop], activeDesktopId: "d1" } satisfies InfinityLayoutState;
}

/** A cell's middle on screen. */
function screenCentre(camera: InfinityCamera, cell: InfinityCell) {
  const rect = infinityCellScreenRect(camera, cell);
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

const fitCentre = (metrics: InfinityMetrics) => ({
  x: metrics.fit.left + metrics.fit.width / 2,
  y: metrics.fit.top + metrics.fit.height / 2,
});

/** Whether a cell's whole box is inside the fit area (to the half pixel). */
function inFitArea(camera: InfinityCamera, metrics: InfinityMetrics, cell: InfinityCell) {
  const rect = infinityCellScreenRect(camera, cell);
  const fit = metrics.fit;
  return (
    rect.left >= fit.left - 0.5 &&
    rect.top >= fit.top - 0.5 &&
    rect.left + rect.width <= fit.left + fit.width + 0.5 &&
    rect.top + rect.height <= fit.top + fit.height + 0.5
  );
}

describe("grid and zoom limits on the reference window", () => {
  it("fits three 451×772 cells with 8px gutters above the dock", () => {
    expect(REFERENCE.fit).toEqual({ left: 8, top: 8, width: 1369, height: 780 });
    expect(3 * INFINITY_CELL_WIDTH + 2 * 8).toBe(1369);
    // A pane at 100% fits, with a little room above and below.
    expect(INFINITY_CELL_HEIGHT).toBeLessThanOrEqual(REFERENCE.fit.height);
  });

  it("keeps zoom between 10% and 200%", () => {
    expect(clampInfinityZoom(10)).toBe(INFINITY_MAX_ZOOM);
    expect(INFINITY_MAX_ZOOM).toBe(2);
    expect(clampInfinityZoom(0.01)).toBe(INFINITY_MIN_ZOOM);
    expect(INFINITY_MIN_ZOOM).toBe(0.1);
    expect(clampInfinityZoom(Number.NaN)).toBe(1);
  });
});

describe("the panes' width", () => {
  afterEach(() => {
    setInfinityCellWidth(INFINITY_CELL_WIDTH);
  });

  it("is one width for every pane, and moves the columns with it", () => {
    expect(infinityCellWidth()).toBe(INFINITY_CELL_WIDTH);
    expect(setInfinityCellWidth(551)).toBe(551);
    expect(infinityPitchX()).toBe(551 + INFINITY_GUTTER);
    expect(infinityCellWorldRect({ col: 2, row: 1 })).toEqual({
      left: 2 * (551 + INFINITY_GUTTER),
      top: INFINITY_PITCH_Y,
      width: 551,
      height: INFINITY_CELL_HEIGHT,
    });
    // Centred, the wider pane's middle is in the fit area's middle.
    const camera = centreInfinityCamera({ col: 1, row: 0 }, 1, REFERENCE);
    const box = infinityCellScreenRect(camera, { col: 1, row: 0 });
    expect(box.left + box.width / 2).toBeCloseTo(REFERENCE.fit.left + REFERENCE.fit.width / 2);
  });

  it("stays within its range, in whole px", () => {
    expect(clampInfinityCellWidth(10)).toBe(INFINITY_MIN_CELL_WIDTH);
    expect(clampInfinityCellWidth(5000)).toBe(INFINITY_MAX_CELL_WIDTH);
    expect(clampInfinityCellWidth(500.6)).toBe(501);
    expect(clampInfinityCellWidth(Number.NaN)).toBe(INFINITY_CELL_WIDTH);
    expect(setInfinityCellWidth(5000)).toBe(INFINITY_MAX_CELL_WIDTH);
  });
});

describe("camera", () => {
  it("scales a pane uniformly: it never stretches or reflows at any zoom", () => {
    for (const zoom of [0.1, 0.33, 1, 1.5, 2]) {
      const rect = infinityCellScreenRect({ x: 10, y: 20, zoom }, { col: 1, row: 1 });
      expect(rect.width).toBeCloseTo(INFINITY_CELL_WIDTH * zoom, 10);
      expect(rect.height).toBeCloseTo(INFINITY_CELL_HEIGHT * zoom, 10);
      expect(rect.left).toBeCloseTo(10 + INFINITY_PITCH_X * zoom, 10);
      expect(rect.top).toBeCloseTo(20 + INFINITY_PITCH_Y * zoom, 10);
    }
  });

  it("zooms about the pointer, keeping the world point under it, within the limits", () => {
    const camera = { x: 8, y: 8, zoom: 1 };
    const before = screenToInfinityWorld(camera, 600, 300);
    for (const zoom of [0.3, 0.8, 1.7]) {
      const next = zoomInfinityCameraAt(camera, 600, 300, zoom);
      expect(next.zoom).toBe(zoom);
      const after = screenToInfinityWorld(next, 600, 300);
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
    }
    expect(zoomInfinityCameraAt(camera, 0, 0, 100).zoom).toBe(INFINITY_MAX_ZOOM);
    expect(zoomInfinityCameraAt(camera, 0, 0, 0.001).zoom).toBe(INFINITY_MIN_ZOOM);
  });

  it("steps through 10, 25, 50, 75, 100, 150 and 200%, stopping at either end", () => {
    expect(nextInfinityZoomStep(1, 1)).toBe(1.5);
    expect(nextInfinityZoomStep(1, -1)).toBe(0.75);
    expect(nextInfinityZoomStep(0.6, -1)).toBe(0.5);
    expect(nextInfinityZoomStep(0.3, 1)).toBe(0.5);
    expect(nextInfinityZoomStep(1.5, 1)).toBe(2);
    expect(nextInfinityZoomStep(0.1, -1)).toBeNull();
    expect(nextInfinityZoomStep(2, 1)).toBeNull();
  });

  it("centres a pane in the area above the dock at the zoom asked for", () => {
    for (const zoom of [0.25, 1, 2]) {
      const camera = centreInfinityCamera({ col: 3, row: -2 }, zoom, REFERENCE);
      expect(camera.zoom).toBe(zoom);
      const centre = screenCentre(camera, { col: 3, row: -2 });
      expect(centre.x).toBeCloseTo(fitCentre(REFERENCE).x, 6);
      expect(centre.y).toBeCloseTo(fitCentre(REFERENCE).y, 6);
    }
  });

  it("steps the zoom about the focused pane and keeps it in view", () => {
    const focus = { col: 2, row: 0 };
    // Centred at 100%: zooming out keeps it where it is.
    const centred = centreInfinityCamera(focus, 1, REFERENCE);
    const out = zoomInfinityCameraAround(centred, REFERENCE, 0.5, focus);
    expect(out.zoom).toBe(0.5);
    expect(screenCentre(out, focus).x).toBeCloseTo(screenCentre(centred, focus).x, 6);
    expect(screenCentre(out, focus).y).toBeCloseTo(screenCentre(centred, focus).y, 6);
    // Half off the right edge: after the step it is fully in view.
    const edge = { ...centred, x: centred.x + 700 };
    expect(inFitArea(edge, REFERENCE, focus)).toBe(false);
    expect(
      inFitArea(zoomInfinityCameraAround(edge, REFERENCE, 0.75, focus), REFERENCE, focus),
    ).toBe(true);
    // Larger than the area at 200%: it fills the height instead of leaving a gap.
    const big = zoomInfinityCameraAround(centred, REFERENCE, 2, focus);
    const rect = infinityCellScreenRect(big, focus);
    expect(rect.top).toBeLessThanOrEqual(REFERENCE.fit.top + 1e-6);
    expect(rect.top + rect.height).toBeGreaterThanOrEqual(
      REFERENCE.fit.top + REFERENCE.fit.height - 1e-6,
    );
    // Without a focused pane: about the middle of the area.
    const middle = fitCentre(REFERENCE);
    const plain = zoomInfinityCameraAround(centred, REFERENCE, 0.25, null);
    const before = screenToInfinityWorld(centred, middle.x, middle.y);
    const after = screenToInfinityWorld(plain, middle.x, middle.y);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it("keeps a camera that already shows the pane exactly where it is", () => {
    const camera = centreInfinityCamera({ col: 0, row: 0 }, 0.5, REFERENCE);
    expect(keepInfinityCellInView(camera, REFERENCE, { col: 0, row: 0 })).toBe(camera);
  });

  it("fits all panes centred, never past 100% nor under 10%", () => {
    const panes = [pane("a", 0, 0), pane("b", 5, 0), pane("c", 2, 2)];
    const all = fitAllInfinityCamera(panes, REFERENCE);
    expect(all.zoom).toBeLessThan(1);
    for (const entry of panes) expect(inFitArea(all, REFERENCE, entry)).toBe(true);
    const single = fitAllInfinityCamera([pane("a", 0, 0)], REFERENCE);
    expect(single.zoom).toBe(1);
    expect(screenCentre(single, { col: 0, row: 0 }).x).toBeCloseTo(fitCentre(REFERENCE).x, 6);
    expect(fitAllInfinityCamera([pane("a", 0, 0), pane("z", 400, 0)], REFERENCE).zoom).toBe(
      INFINITY_MIN_ZOOM,
    );
  });

  it("zooms to a pane so it fills the fit area, capped at 200%", () => {
    // The fit area is 780px tall, the pane 772px: it fills the height.
    expect(zoomToInfinityPaneCamera({ col: 1, row: 0 }, REFERENCE).zoom).toBeCloseTo(780 / 772, 10);
    const tall = infinityMetrics(1385, 1800);
    const capped = zoomToInfinityPaneCamera({ col: 1, row: 0 }, tall);
    expect(capped.zoom).toBe(2);
    const small = infinityMetrics(700, 500);
    const fitted = zoomToInfinityPaneCamera({ col: 1, row: 0 }, small);
    expect(inFitArea(fitted, small, { col: 1, row: 0 })).toBe(true);
  });

  it("opens a desktop on its focused pane at 100%, or fits all when a pane cannot fit", () => {
    const two = [pane("a", 0, 0), pane("b", 1, 0)];
    const placed = placeInfinityCamera(two, "b", REFERENCE);
    expect(placed.zoom).toBe(1);
    expect(screenCentre(placed, two[1]!).x).toBeCloseTo(fitCentre(REFERENCE).x, 6);
    const small = infinityMetrics(900, 600);
    expect(placeInfinityCamera(two, "b", small)).toEqual(fitAllInfinityCamera(two, small));
    const empty = placeInfinityCamera([], null, REFERENCE);
    expect(empty.zoom).toBe(1);
  });

  it("centres a new pane, at 100% when zoomed out under 50%", () => {
    const cell = { col: 4, row: 1 };
    const far = newInfinityPaneCamera({ x: 0, y: 0, zoom: 0.25 }, cell, REFERENCE);
    expect(far.zoom).toBe(1);
    expect(screenCentre(far, cell).x).toBeCloseTo(fitCentre(REFERENCE).x, 6);
    expect(newInfinityPaneCamera({ x: 0, y: 0, zoom: 0.75 }, cell, REFERENCE).zoom).toBe(0.75);
  });
});

describe("visibility and live chats", () => {
  const camera = { x: 8, y: 8, zoom: 1 };

  it("finds the cells on the canvas, with overscan", () => {
    const range = infinityVisibleCellRange(camera, REFERENCE);
    expect(range).toEqual({ minCol: -1, maxCol: 3, minRow: -1, maxRow: 1 });
    expect(isCellInRange({ col: 2, row: 0 }, range)).toBe(true);
    expect(isCellInRange({ col: 4, row: 0 }, range)).toBe(false);
    expect(isCellInRange({ col: 4, row: 0 }, infinityVisibleCellRange(camera, REFERENCE, 1))).toBe(
      true,
    );
    expect(infinityCellVisibleShare(camera, REFERENCE, { col: 0, row: 0 })).toBe(1);
    expect(infinityCellVisibleShare(camera, REFERENCE, { col: 5, row: 0 })).toBe(0);
  });

  it("keeps chats live at any zoom, within the cap, focused pane first", () => {
    const three = [pane("a", 0, 0), pane("b", 1, 0), pane("c", 2, 0)];
    const far = selectInfinityLivePaneIds({
      panes: three,
      focusedPaneId: "a",
      camera: { x: 8, y: 8, zoom: 0.1 },
      metrics: REFERENCE,
    });
    expect([...far].toSorted()).toEqual(["a", "b", "c"]);
    const row = [0, 1, 2, 3, 4, 5].map((col) => pane(`p${col}`, col, 0));
    const live = selectInfinityLivePaneIds({
      panes: row,
      focusedPaneId: "p5",
      camera: { x: 8, y: 8, zoom: 0.5 },
      metrics: REFERENCE,
    });
    expect(live.size).toBe(INFINITY_LIVE_PANE_CAP);
    expect([...live].toSorted()).toEqual(["p2", "p3", "p4", "p5"]);
    const atHundred = selectInfinityLivePaneIds({
      panes: row,
      focusedPaneId: "p0",
      camera,
      metrics: REFERENCE,
    });
    expect([...atHundred].toSorted()).toEqual(["p0", "p1", "p2"]);
  });

  it("keeps the same live neighbours during a pinch around the middle pane", () => {
    const panes = [0, 1, 2, 3, 4].map((col) => pane(String(col), col, 0));
    const metrics = infinityMetrics(1674, 1037);
    for (const zoom of [1, 1.02, 1.12, 1.2, 0.99, 0.91, 1]) {
      const live = selectInfinityLivePaneIds({
        panes,
        focusedPaneId: "2",
        camera: centreInfinityCamera(panes[2]!, zoom, metrics),
        metrics,
      });
      expect([...live].toSorted()).toEqual(["0", "1", "2", "3"]);
    }
  });

  it("breaks ties in visibility by nearness to the focused pane, then to the middle", () => {
    // Six panes, all fully on the canvas at 25%: the focused one's neighbours run live.
    const row = [0, 1, 2, 3, 4, 5].map((col) => pane(`p${col}`, col, 0));
    const camera25 = { x: 8, y: 8, zoom: 0.25 };
    for (const entry of row) {
      expect(infinityCellVisibleShare(camera25, REFERENCE, entry)).toBe(1);
    }
    const fromFirst = selectInfinityLivePaneIds({
      panes: row,
      focusedPaneId: "p0",
      camera: camera25,
      metrics: REFERENCE,
    });
    expect([...fromFirst].toSorted()).toEqual(["p0", "p1", "p2", "p3"]);
    const fromMiddle = selectInfinityLivePaneIds({
      panes: row,
      focusedPaneId: "p2",
      camera: camera25,
      metrics: REFERENCE,
    });
    // p1 and p3 are as near p2; then p4 (nearer the canvas's middle) beats p0.
    expect([...fromMiddle].toSorted()).toEqual(["p1", "p2", "p3", "p4"]);
    // A more visible pane still wins over a nearer, half-hidden one.
    const shifted = { x: 8 - 60, y: 8, zoom: 0.25 };
    expect(infinityCellVisibleShare(shifted, REFERENCE, row[0]!)).toBeLessThan(1);
    const withPartial = selectInfinityLivePaneIds({
      panes: row,
      focusedPaneId: "p1",
      camera: shifted,
      metrics: REFERENCE,
    });
    expect([...withPartial].toSorted()).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it("always runs the full-screen pane's chat, even off the canvas", () => {
    const panes = [pane("a", 0, 0), pane("far", 40, 0)];
    const live = selectInfinityLivePaneIds({
      panes,
      focusedPaneId: "a",
      camera,
      metrics: REFERENCE,
      forcedPaneId: "far",
    });
    expect(live.has("far")).toBe(true);
  });
});

describe("detail-stream leases", () => {
  const a = thread("a");
  const b = thread("b");
  const c = thread("c");

  it("leases every live pane's thread and the inspected one, even off screen", () => {
    expect(infinityLeasedThreadIds([a, b], null)).toEqual([a, b]);
    expect(infinityLeasedThreadIds([a, b], b)).toEqual([a, b]);
    expect(infinityLeasedThreadIds([a, b], c)).toEqual([a, b, c]);
  });

  it("shows only the inspected thread's dock, open, for its side-chat tab", () => {
    const closed = { open: false, panes: [], activePaneId: null };
    const states = { [a]: closed, [b]: { ...closed, open: true } };
    expect(infinityVisibleDockStates(states, null)).toEqual({
      hostThreadIds: [],
      dockStateByThreadId: states,
    });
    const shown = infinityVisibleDockStates(states, a);
    expect(shown.hostThreadIds).toEqual([a]);
    expect(shown.dockStateByThreadId[a]?.open).toBe(true);
    // The stored states are not changed.
    expect(states[a]?.open).toBe(false);
    expect(infinityVisibleDockStates(states, c).dockStateByThreadId).toBe(states);
  });
});

describe("moving focus between panes", () => {
  const panes = [pane("a", 0, 0), pane("b", 3, 0), pane("c", 1, 2), pane("d", 0, 1)];

  it("reads panes row by row, left to right", () => {
    expect(infinityPanesInReadingOrder(panes).map((entry) => entry.id)).toEqual([
      "a",
      "b",
      "d",
      "c",
    ]);
  });

  it("cycles through the reading order with N and ⇧N, wrapping", () => {
    expect(cycleInfinityPane(panes, "a", 1)?.id).toBe("b");
    expect(cycleInfinityPane(panes, "c", 1)?.id).toBe("a");
    expect(cycleInfinityPane(panes, "a", -1)?.id).toBe("c");
    expect(cycleInfinityPane(panes, null, 1)?.id).toBe("a");
    expect(cycleInfinityPane([], null, 1)).toBeNull();
  });

  it("finds the nearest pane in an arrow's direction, not only the next cell", () => {
    // Three cells away in the same row beats one column over two rows down.
    expect(infinityPaneInDirection(panes, "a", 1, 0)?.id).toBe("b");
    expect(infinityPaneInDirection(panes, "a", 0, 1)?.id).toBe("d");
    expect(infinityPaneInDirection(panes, "a", -1, 0)).toBeNull();
    expect(infinityPaneInDirection(panes, "d", 0, 1)?.id).toBe("c");
    expect(infinityPaneInDirection(panes, "c", 0, -1)?.id).toBe("d");
    // Nothing focused: the first pane in reading order.
    expect(infinityPaneInDirection(panes, null, 1, 0)?.id).toBe("a");
  });
});

describe("minimap", () => {
  it("fits every pane, with a margin, into the map's box", () => {
    const panes = [pane("a", 0, 0), pane("b", 6, 0), pane("c", 2, 1)];
    const frame = infinityMinimapFrame(panes, 168, 104)!;
    expect(frame.width).toBeLessThanOrEqual(168 + 1e-9);
    expect(frame.height).toBeLessThanOrEqual(104 + 1e-9);
    for (const entry of panes) {
      const left = (entry.col * INFINITY_PITCH_X - frame.worldLeft) * frame.scale;
      const top = (entry.row * INFINITY_PITCH_Y - frame.worldTop) * frame.scale;
      expect(left).toBeGreaterThan(0);
      expect(top).toBeGreaterThan(0);
      expect(left + INFINITY_CELL_WIDTH * frame.scale).toBeLessThan(frame.width);
      expect(top + INFINITY_CELL_HEIGHT * frame.scale).toBeLessThan(frame.height);
    }
    expect(infinityMinimapFrame([], 168, 104)).toBeNull();
  });

  it("keeps at least a pixel between neighbouring panes at any scale", () => {
    // A long row: the 8px gutter scales far below a pixel.
    const row = Array.from({ length: 30 }, (_, col) => pane(`p${col}`, col, col % 2));
    const frame = infinityMinimapFrame(row, 168, 104)!;
    expect(INFINITY_GUTTER * frame.scale).toBeLessThan(1);
    for (let col = 0; col < 29; col += 1) {
      const left = infinityMinimapPaneRect(frame, { col, row: 0 });
      const right = infinityMinimapPaneRect(frame, { col: col + 1, row: 0 });
      expect(right.left - (left.left + left.width)).toBeGreaterThanOrEqual(1);
      const below = infinityMinimapPaneRect(frame, { col, row: 1 });
      expect(below.top - (left.top + left.height)).toBeGreaterThanOrEqual(1);
      expect(left.width).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("cells", () => {
  it("puts a new pane in the next free cell of the focused pane's row", () => {
    const panes = [pane("a", 0, 0), pane("b", 1, 0), pane("c", 3, 0)];
    expect(nextFreeInfinityCell(panes, panes[0]!)).toEqual({ col: 2, row: 0 });
    expect(nextFreeInfinityCell(panes, panes[1]!)).toEqual({ col: 2, row: 0 });
    expect(nextFreeInfinityCell(panes, null)).toEqual({ col: 2, row: 0 });
    expect(nextFreeInfinityCell([], null)).toEqual({ col: 0, row: 0 });
  });

  it("snaps a dropped pane to the nearest cell and the nearest free one", () => {
    expect(snapInfinityCell(INFINITY_PITCH_X * 1.4, INFINITY_PITCH_Y * 0.6)).toEqual({
      col: 1,
      row: 1,
    });
    expect(snapInfinityCell(-INFINITY_PITCH_X * 0.6, 0)).toEqual({ col: -1, row: 0 });
    const panes = [pane("a", 0, 0), pane("b", 1, 0), pane("c", 0, 1)];
    expect(nearestFreeInfinityCell(panes, { col: 2, row: 0 })).toEqual({ col: 2, row: 0 });
    expect(nearestFreeInfinityCell(panes, { col: 1, row: 0 })).toEqual({ col: 1, row: -1 });
    // The moving pane's own cell counts as free.
    expect(nearestFreeInfinityCell(panes, { col: 1, row: 0 }, "b")).toEqual({ col: 1, row: 0 });
  });
});

describe("several panes at once", () => {
  const panes = [pane("a", 0, 0), pane("b", 1, 0), pane("c", 2, 0), pane("d", 0, 1)];

  it("moves a group by the offset asked for when every pane lands on a free cell", () => {
    // Onto cells the group itself leaves.
    expect(nearestFreeInfinityOffset(panes, new Set(["b", "c"]), { col: 1, row: 0 })).toEqual({
      col: 1,
      row: 0,
    });
    expect(nearestFreeInfinityOffset(panes, new Set(["a", "d"]), { col: 0, row: 2 })).toEqual({
      col: 0,
      row: 2,
    });
  });

  it("takes the nearest offset that fits the whole group when one pane has no room", () => {
    // Down and left puts b on d; straight down is the nearest that clears it for both.
    expect(nearestFreeInfinityOffset(panes, new Set(["b", "c"]), { col: -1, row: 1 })).toEqual({
      col: 0,
      row: 1,
    });
    const offset = nearestFreeInfinityOffset(panes, new Set(["a", "d"]), { col: 1, row: 0 });
    const others = ["1:0", "2:0"];
    expect(others).not.toContain(`${offset.col}:${offset.row}`);
    expect(others).not.toContain(`${offset.col}:${1 + offset.row}`);
    expect(Math.max(Math.abs(offset.col - 1), Math.abs(offset.row))).toBe(1);
  });

  it("places a single pane where nearestFreeInfinityCell does", () => {
    for (let col = -1; col <= 3; col += 1) {
      for (let row = -1; row <= 2; row += 1) {
        const cell = nearestFreeInfinityCell(panes, { col, row }, "b");
        const offset = nearestFreeInfinityOffset(panes, new Set(["b"]), { col: col - 1, row });
        expect([1 + offset.col, offset.row]).toEqual([cell.col, cell.row]);
      }
    }
  });

  it("picks the panes a marquee touches, drawn in any direction", () => {
    const inB = { x: INFINITY_PITCH_X + 10, y: 10 };
    const inD = { x: 10, y: INFINITY_PITCH_Y + 10 };
    expect(infinityPanesInMarquee(panes, inB, inD)).toEqual(["a", "b", "d"]);
    expect(infinityPanesInMarquee(panes, inD, inB)).toEqual(["a", "b", "d"]);
    // The gutter between two panes touches neither.
    expect(
      infinityPanesInMarquee(
        panes,
        { x: INFINITY_PITCH_X - 7, y: 10 },
        { x: INFINITY_PITCH_X - 1, y: 40 },
      ),
    ).toEqual([]);
  });
});

describe("desktop and pane edits", () => {
  it("puts a new pane in the first free cell right of the focused pane, in its row", () => {
    const panes = [pane("a", 0, 0), pane("b", 1, 0), pane("c", 3, 0), pane("d", 0, 1)];
    const fromRow1 = addInfinityThreadPane(layoutWith(panes, "d"), "d1", thread("new"), "n");
    expect(activeInfinityDesktop(fromRow1.state).panes.at(-1)).toMatchObject({ col: 1, row: 1 });
    expect(activeInfinityDesktop(fromRow1.state).focusedPaneId).toBe("n");
    const fromA = addInfinityThreadPane(layoutWith(panes, "a"), "d1", thread("new"), "n");
    expect(activeInfinityDesktop(fromA.state).panes.at(-1)).toMatchObject({ col: 2, row: 0 });
    const fromC = addInfinityThreadPane(layoutWith(panes, "c"), "d1", thread("new"), "n");
    expect(activeInfinityDesktop(fromC.state).panes.at(-1)).toMatchObject({ col: 4, row: 0 });
  });

  it("adds a thread once, focusing the existing pane the second time", () => {
    const first = addInfinityThreadPane(layoutWith([]), "d1", thread("t1"), "p1");
    const desktop = activeInfinityDesktop(first.state);
    expect(desktop.panes).toEqual([{ id: "p1", threadId: thread("t1"), col: 0, row: 0 }]);
    expect(desktop.focusedPaneId).toBe("p1");
    const second = addInfinityThreadPane(first.state, "d1", thread("t2"), "p2");
    expect(activeInfinityDesktop(second.state).panes[1]).toMatchObject({ col: 1, row: 0 });
    const again = addInfinityThreadPane(
      setInfinityFocusedPane(second.state, "d1", "p2"),
      "d1",
      thread("t1"),
      "p3",
    );
    expect(again.paneId).toBe("p1");
    expect(activeInfinityDesktop(again.state).panes).toHaveLength(2);
    expect(activeInfinityDesktop(again.state).focusedPaneId).toBe("p1");
  });

  it("moves a pane to the free cell nearest the drop", () => {
    const state = layoutWith([pane("a", 0, 0), pane("b", 1, 0)]);
    expect(
      activeInfinityDesktop(moveInfinityPane(state, "d1", "a", { col: 3, row: 2 })).panes[0],
    ).toMatchObject({ col: 3, row: 2 });
    const onto = activeInfinityDesktop(moveInfinityPane(state, "d1", "a", { col: 1, row: 0 }));
    expect(onto.panes[0]).not.toMatchObject({ col: 1, row: 0 });
    expect(moveInfinityPane(state, "d1", "a", { col: 0, row: 0 })).toBe(state);
  });

  it("closes a pane without touching its thread and refocuses the nearest", () => {
    const state = layoutWith([pane("a", 0, 0), pane("b", 1, 0), pane("c", 5, 0)], "b");
    const next = activeInfinityDesktop(removeInfinityPane(state, "d1", "b"));
    expect(next.panes.map((entry) => entry.id)).toEqual(["a", "c"]);
    expect(next.focusedPaneId).toBe("a");
    const empty = activeInfinityDesktop(
      removeInfinityPane(layoutWith([pane("a", 0, 0)], "a"), "d1", "a"),
    );
    expect(empty.focusedPaneId).toBeNull();
    expect(
      activeInfinityDesktop(removeInfinityThread(state, thread("thread-c"))).panes,
    ).toHaveLength(2);
  });

  it("adds, renames, switches and deletes desktops, always keeping one", () => {
    let state: InfinityLayoutState = layoutWith([]);
    state = addInfinityDesktop(state, createInfinityDesktop("d2", "Desktop 2"));
    expect(state.activeDesktopId).toBe("d2");
    expect(renameInfinityDesktop(state, "d2", "  Release  ").desktops[1]!.name).toBe("Release");
    expect(renameInfinityDesktop(state, "d2", "   ")).toBe(state);
    expect(adjacentInfinityDesktopId(state, -1)).toBe("d1");
    expect(adjacentInfinityDesktopId(state, 1)).toBeNull();
    state = setActiveInfinityDesktop(state, "d1");
    expect(state.activeDesktopId).toBe("d1");
    expect(setActiveInfinityDesktop(state, "missing")).toBe(state);
    const deleted = deleteInfinityDesktop(state, "d1");
    expect(deleted.desktops.map((entry) => entry.id)).toEqual(["d2"]);
    expect(deleted.activeDesktopId).toBe("d2");
    expect(deleteInfinityDesktop(deleted, "d2")).toBe(deleted);
  });

  it("opens and closes a desktop's inspector, and only when it changes", () => {
    const state = layoutWith([]);
    expect(activeInfinityDesktop(state).inspectorOpen ?? false).toBe(false);
    const opened = setInfinityInspectorOpen(state, "d1", true);
    expect(activeInfinityDesktop(opened).inspectorOpen).toBe(true);
    expect(setInfinityInspectorOpen(opened, "d1", true)).toBe(opened);
    expect(setInfinityInspectorOpen(state, "d1", false)).toBe(state);
    expect(activeInfinityDesktop(setInfinityInspectorOpen(opened, "d1", false)).inspectorOpen).toBe(
      false,
    );
  });

  it("stores the camera only when it changed", () => {
    const state = layoutWith([]);
    const withCamera = setInfinityDesktopCamera(state, "d1", { x: 1, y: 2, zoom: 0.5 });
    expect(activeInfinityDesktop(withCamera).camera).toEqual({ x: 1, y: 2, zoom: 0.5 });
    expect(setInfinityDesktopCamera(withCamera, "d1", { x: 1, y: 2, zoom: 0.5 })).toBe(withCamera);
  });
});

const pill = (label: ThreadStatusPill["label"]): ThreadStatusPill => ({
  label,
  colorClass: `text-${label}`,
  dotClass: `bg-${label}`,
  pulse: false,
});

describe("status summary", () => {
  it("counts the four top-strip statuses in order and leaves the rest out", () => {
    expect(
      summarizeInfinityStatuses([
        pill("Completed"),
        pill("Working"),
        null,
        pill("Working"),
        pill("Plan Ready"),
        pill("Pending Approval"),
      ]).map(({ label, count }) => [label, count]),
    ).toEqual([
      ["Working", 2],
      ["Pending Approval", 1],
      ["Completed", 1],
    ]);
    expect(summarizeInfinityStatuses([null, pill("Connecting")])).toEqual([]);
  });
});

describe("sanitizeInfinityLayout", () => {
  it("keeps valid desktops and panes and repairs the rest", () => {
    const layout = sanitizeInfinityLayout({
      activeDesktopId: "missing",
      desktops: [
        {
          id: "d1",
          name: "  ",
          focusedPaneId: "gone",
          camera: { x: 1, y: 2, zoom: -1 },
          panes: [
            { id: "a", threadId: "thread-1", col: 0, row: 0 },
            { id: "b", threadId: "thread-2", col: 0, row: 0 },
            { id: "c", threadId: "thread-1", col: 2, row: 0 },
            { id: "d", threadId: "thread-3", col: 1.5, row: 0 },
            null,
          ],
        },
        { id: "d1", name: "duplicate", panes: [] },
        { name: "no id" },
      ],
    });
    expect(layout?.activeDesktopId).toBe("d1");
    expect(layout?.desktops).toHaveLength(1);
    const desktop = layout!.desktops[0]!;
    expect(desktop.name).toBe("d1");
    expect(desktop.camera).toBeNull();
    expect(desktop.focusedPaneId).toBe("a");
    expect(desktop.panes.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(desktop.panes[1]).not.toMatchObject({ col: 0, row: 0 });
  });

  it("keeps a desktop's open inspector, and reads layouts without it as closed", () => {
    const layout = sanitizeInfinityLayout({
      activeDesktopId: "d1",
      desktops: [
        { id: "d1", name: "One", panes: [], inspectorOpen: true },
        { id: "d2", name: "Two", panes: [] },
        { id: "d3", name: "Three", panes: [], inspectorOpen: "yes" },
      ],
    })!;
    expect(layout.desktops.map((desktop) => desktop.inspectorOpen ?? false)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("keeps a stored camera inside the zoom limits", () => {
    const layout = sanitizeInfinityLayout({
      activeDesktopId: "d1",
      desktops: [{ id: "d1", name: "One", panes: [], camera: { x: 1, y: 2, zoom: 9 } }],
    });
    expect(layout?.desktops[0]?.camera).toEqual({ x: 1, y: 2, zoom: INFINITY_MAX_ZOOM });
  });

  it("returns null when nothing is usable", () => {
    expect(sanitizeInfinityLayout(null)).toBeNull();
    expect(sanitizeInfinityLayout({ desktops: [] })).toBeNull();
    expect(sanitizeInfinityLayout("x")).toBeNull();
  });
});

describe("resetInfinityLayoutCameras (layout version 1 -> 2)", () => {
  const stored = {
    activeDesktopId: "release",
    desktops: [
      {
        id: "release",
        name: "Release",
        focusedPaneId: "p2",
        camera: { x: 8, y: 8, zoom: 2.4 },
        panes: [
          { id: "p1", threadId: "thread-1", col: 0, row: 0 },
          { id: "p2", threadId: "thread-2", col: 1, row: 0 },
        ],
      },
      { id: "empty", name: "Empty", panes: [], camera: { x: 0, y: 0, zoom: 0.5 } },
    ],
  };

  it("keeps desktops, panes and focus and drops every camera to be placed again", () => {
    const layout = sanitizeInfinityLayout(resetInfinityLayoutCameras(stored))!;
    expect(layout.activeDesktopId).toBe("release");
    expect(layout.desktops.map((desktop) => desktop.camera)).toEqual([null, null]);
    expect(layout.desktops[0]!.focusedPaneId).toBe("p2");
    expect(layout.desktops[0]!.panes.map((entry) => [entry.id, entry.col, entry.row])).toEqual([
      ["p1", 0, 0],
      ["p2", 1, 0],
    ]);
  });

  it("passes anything that is not a layout through to the sanitizer", () => {
    expect(resetInfinityLayoutCameras(null)).toBeNull();
    expect(resetInfinityLayoutCameras("x")).toBe("x");
    expect(resetInfinityLayoutCameras({ desktops: "nope" })).toEqual({ desktops: "nope" });
    expect(sanitizeInfinityLayout(resetInfinityLayoutCameras({ desktops: [null] }))).toBeNull();
  });
});

describe("tidy up", () => {
  const panes = [
    pane("a", 5, 0),
    pane("b", 0, 0),
    pane("c", 1, 0),
    pane("d", 2, 3),
    pane("e", 7, 3),
  ];

  it("lays panes row by row from the layout's top-left, as wide as its widest row", () => {
    // Rows of 3 and 2 panes: three columns (the minimum, and the widest row).
    const cells = tidyInfinityCells(panes, ["e", "d", "c", "b", "a"]);
    expect(cells).toEqual({
      e: { col: 0, row: 0 },
      d: { col: 1, row: 0 },
      c: { col: 2, row: 0 },
      b: { col: 0, row: 1 },
      a: { col: 1, row: 1 },
    });
    // A wider row keeps its width; panes left out of the order follow in reading order.
    const wide = [
      pane("a", 0, 0),
      pane("b", 1, 0),
      pane("c", 2, 0),
      pane("d", 3, 0),
      pane("e", 0, 4),
    ];
    expect(tidyInfinityCells(wide, ["e"])).toEqual({
      e: { col: 0, row: 0 },
      a: { col: 1, row: 0 },
      b: { col: 2, row: 0 },
      c: { col: 3, row: 0 },
      d: { col: 0, row: 1 },
    });
  });

  it("orders compact by reading order, by status in groups, and by recent activity", () => {
    const rank: Record<string, number> = {
      "thread-a": 3,
      "thread-b": 1,
      "thread-c": 0,
      "thread-d": 2,
      "thread-e": 0,
    };
    const input = {
      statusRank: (threadId: string) => rank[threadId] ?? 2,
      recentThreadIds: [thread("thread-d"), thread("thread-a")],
    };
    expect(infinityTidyOrder(panes, "compact", input)).toEqual(["b", "c", "a", "d", "e"]);
    // Attention (c, e), working (b), idle (d), done (a); reading order within each.
    expect(infinityTidyOrder(panes, "status", input)).toEqual(["c", "e", "b", "d", "a"]);
    // Most recent first; panes with no known activity after them in reading order.
    expect(infinityTidyOrder(panes, "recent", input)).toEqual(["d", "a", "b", "c", "e"]);
  });
});

describe("a stacked desktop", () => {
  const stackedLayout = (panes: InfinityPane[], focusedPaneId: string) => {
    const state = layoutWith(panes, focusedPaneId);
    return { ...state, desktops: [{ ...state.desktops[0]!, stacked: true }] };
  };

  it("tidies into one column from the layout's top-left", () => {
    const panes = [pane("a", 1, 2), pane("b", 3, 2), pane("c", 2, 5)];
    expect(tidyInfinityCells(panes, ["a", "b", "c"], true)).toEqual({
      a: { col: 1, row: 2 },
      b: { col: 1, row: 3 },
      c: { col: 1, row: 4 },
    });
  });

  it("adds new chats and children under the column, leaving every pane where it is", () => {
    const panes = [pane("a", 0, 0), pane("b", 0, 1), pane("c", 0, 2)];
    const state = stackedLayout(panes, "a");
    const added = addInfinityThreadPane(state, "d1", thread("thread-n"), "n").state.desktops[0]!;
    expect(added.panes.slice(0, 3)).toEqual(panes);
    expect(added.panes[3]).toMatchObject({ id: "n", col: 0, row: 3 });
    const child = addInfinityChildPane(state, "d1", thread("thread-k"), "k", thread("thread-b"));
    expect(child?.pane).toMatchObject({ col: 0, row: 3 });
  });

  it("is kept in a stored layout, and any other value reads as off", () => {
    const stored = stackedLayout([pane("a", 0, 0)], "a");
    expect(sanitizeInfinityLayout(stored)!.desktops[0]!.stacked).toBe(true);
    const odd = { ...stored, desktops: [{ ...stored.desktops[0]!, stacked: "yes" }] };
    expect(sanitizeInfinityLayout(odd)!.desktops[0]).not.toHaveProperty("stacked");
  });
});

describe("chats added without the user placing them", () => {
  const added = (...ids: string[]) => ids.map((id) => ({ id, threadId: thread(`thread-${id}`) }));
  const cells = (state: InfinityLayoutState) =>
    state.desktops[0]!.panes.map((entry) => [entry.id, entry.col, entry.row]);

  it("follow the last pane and wrap, leaving panes, focus and camera alone", () => {
    const panes = [pane("a", 2, 1), pane("b", 3, 1)];
    const state = layoutWith(panes, "b");
    const next = appendInfinityPanes(state, "d1", added("n", "m", "o"));
    expect(cells(next)).toEqual([
      ["a", 2, 1],
      ["b", 3, 1],
      ["n", 4, 1],
      ["m", 2, 2],
      ["o", 3, 2],
    ]);
    expect(next.desktops[0]).toMatchObject({ focusedPaneId: "b", camera: null });
  });

  it("fill an empty desktop from its first cell and focus the first of them", () => {
    const next = appendInfinityPanes(layoutWith([]), "d1", added("n", "m", "o", "p"));
    expect(cells(next)).toEqual([
      ["n", 0, 0],
      ["m", 1, 0],
      ["o", 2, 0],
      ["p", 0, 1],
    ]);
    expect(next.desktops[0]!.focusedPaneId).toBe("n");
  });

  it("join under the column of a stacked desktop", () => {
    const state = layoutWith([pane("a", 0, 0), pane("b", 0, 1)], "a");
    const stacked = { ...state, desktops: [{ ...state.desktops[0]!, stacked: true }] };
    expect(cells(appendInfinityPanes(stacked, "d1", added("n", "m"))).slice(2)).toEqual([
      ["n", 0, 2],
      ["m", 0, 3],
    ]);
  });
});

describe("children next to their parent", () => {
  it("adds a child in the row below its parent, from its column, without taking focus", () => {
    const state = layoutWith([pane("p", 2, 0), pane("x", 2, 1), pane("y", 3, 1)], "x");
    const result = addInfinityChildPane(state, "d1", thread("thread-k"), "k", thread("thread-p"));
    expect(result?.pane).toMatchObject({ col: 4, row: 1 });
    expect(result?.state.desktops[0]!.focusedPaneId).toBe("x");
    // A parent on no desktop, or a child already on it: nothing.
    expect(addInfinityChildPane(state, "d1", thread("thread-k"), "k", thread("nope"))).toBeNull();
    expect(
      addInfinityChildPane(state, "d1", thread("thread-y"), "k", thread("thread-p")),
    ).toBeNull();
  });

  it("draws a connector from each parent's bottom edge to its child's top edge", () => {
    const parentOf = (threadId: string) =>
      threadId === "thread-k"
        ? thread("thread-p")
        : threadId === "thread-z"
          ? thread("gone")
          : null;
    const connectors = infinityChildConnectors(
      [pane("p", 0, 0), pane("k", 1, 1), pane("z", 2, 2)],
      parentOf,
    );
    expect(connectors).toEqual([
      {
        key: "p:k",
        x1: INFINITY_CELL_WIDTH / 2,
        y1: INFINITY_CELL_HEIGHT,
        x2: INFINITY_PITCH_X + INFINITY_CELL_WIDTH / 2,
        y2: INFINITY_PITCH_Y,
      },
    ]);
  });
});

const needing = (ids: string[]) => (threadId: string) => ids.includes(threadId);

describe("attention", () => {
  const panes = [pane("a", 0, 0), pane("b", 1, 0), pane("c", 2, 0)];
  const second = {
    ...createInfinityDesktop("d2", "Desktop 2"),
    panes: [pane("q", 0, 0), pane("r", 1, 0)],
  };

  it("takes the next pane needing attention after the focused one, wrapping on the desktop", () => {
    const state = layoutWith(panes, "b");
    expect(nextInfinityAttentionPane(state, needing(["thread-a", "thread-c"]))?.pane.id).toBe("c");
    expect(
      nextInfinityAttentionPane(layoutWith(panes, "c"), needing(["thread-a", "thread-c"]))?.pane.id,
    ).toBe("a");
    // The focused pane alone is not "next".
    expect(nextInfinityAttentionPane(state, needing(["thread-b"]))).toBeNull();
  });

  it("goes on to the following desktops when the active one has none", () => {
    const state: InfinityLayoutState = {
      desktops: [...layoutWith(panes, "a").desktops, second],
      activeDesktopId: "d1",
    };
    expect(nextInfinityAttentionPane(state, needing(["thread-r"]))).toMatchObject({
      desktopId: "d2",
      pane: { id: "r" },
    });
  });

  it("marks panes out of view at the canvas's edge, toward them, merging close ones", () => {
    const camera = { x: 0, y: 0, zoom: 1 };
    const area = { left: 20, top: 20, width: REFERENCE.width - 40, height: REFERENCE.height - 92 };
    const far = [pane("right", 6, 0), pane("right2", 7, 0), pane("down", 0, 4), pane("seen", 0, 0)];
    const markers = infinityEdgeIndicators({
      camera,
      metrics: REFERENCE,
      panes: far,
      area,
      mergeDistance: 36,
    });
    // The pane in view gets none; the two to the right merge, nearest first.
    expect(markers.map((marker) => marker.paneIds)).toEqual(
      expect.arrayContaining([["right", "right2"], ["down"]]),
    );
    expect(markers).toHaveLength(2);
    for (const marker of markers) {
      expect(marker.x).toBeGreaterThanOrEqual(area.left - 0.5);
      expect(marker.x).toBeLessThanOrEqual(area.left + area.width + 0.5);
      expect(marker.y).toBeGreaterThanOrEqual(area.top - 0.5);
      expect(marker.y).toBeLessThanOrEqual(area.top + area.height + 0.5);
    }
    const right = markers.find((marker) => marker.paneIds[0] === "right")!;
    expect(right.x).toBeCloseTo(area.left + area.width, 0);
    expect(Math.abs(right.angle)).toBeLessThan(Math.PI / 4);
    const down = markers.find((marker) => marker.paneIds[0] === "down")!;
    expect(down.y).toBeCloseTo(area.top + area.height, 0);
    // A marker landing on the minimap moves above it.
    const avoid = { left: right.x - 50, top: right.y - 50, width: 100, height: 100 };
    const moved = infinityEdgeIndicators({
      camera,
      metrics: REFERENCE,
      panes: [pane("right", 6, 0)],
      area,
      avoid,
      mergeDistance: 36,
    });
    expect(moved[0]!.y).toBeLessThan(avoid.top);
  });
});

describe("desktop chip dots", () => {
  it.each([
    [[null], null],
    [[null, "Completed"], "Completed"],
    [["Completed", "Working"], "Working"],
    [["Working", "Awaiting Input"], "Awaiting Input"],
    [["Awaiting Input", "Pending Approval"], "Pending Approval"],
    [["Working", "Plan Ready"], "Plan Ready"],
    [["In Background", "Reminder"], "Reminder"],
  ] as const)("shows the most pressing status of %j: %s", (labels, expected) => {
    const pills = labels.map((label) => (label ? pill(label) : null));
    expect(infinityDesktopStatusPill(pills)?.label ?? null).toBe(expected);
  });
});
