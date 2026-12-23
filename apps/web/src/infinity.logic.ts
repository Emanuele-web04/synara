import type { ThreadId } from "@synara/contracts";

import { resolveProjectStatusIndicator, type ThreadStatusPill } from "./components/Sidebar.logic";
import { resolveActivityPriorityTier } from "./components/SidebarActivityView.logic";
import type { RightDockThreadState } from "./rightDockStore.logic";

/**
 * A pane's box at 100%: the cell of artboard "01" (three panes fill a 1440×900 window). The
 * width is the default; the panes' width is the user's (infinityCellWidth), one for all.
 */
export const INFINITY_CELL_WIDTH = 451;
export const INFINITY_CELL_HEIGHT = 772;
/** The range a pane's width can be dragged in, at 100%. */
export const INFINITY_MIN_CELL_WIDTH = 360;
export const INFINITY_MAX_CELL_WIDTH = 960;
/** Space between neighbouring cells at 100%. */
export const INFINITY_GUTTER = 8;
/** The column pitch at the default width (infinityPitchX is the current one). */
export const INFINITY_PITCH_X = INFINITY_CELL_WIDTH + INFINITY_GUTTER;
export const INFINITY_PITCH_Y = INFINITY_CELL_HEIGHT + INFINITY_GUTTER;

/**
 * The panes' width at 100%, the same for every pane, as the grid's columns are: the user's
 * choice (a pane's edge, dragged), applied by the Infinity store before it renders with it.
 * Every geometry here reads it, so the canvas, the camera and the minimap never disagree.
 */
let cellWidth = INFINITY_CELL_WIDTH;

export function clampInfinityCellWidth(width: number): number {
  if (!Number.isFinite(width)) return INFINITY_CELL_WIDTH;
  return Math.round(Math.min(INFINITY_MAX_CELL_WIDTH, Math.max(INFINITY_MIN_CELL_WIDTH, width)));
}

/** The panes' width at 100% (see cellWidth). */
export function infinityCellWidth(): number {
  return cellWidth;
}

/** The distance between neighbouring columns at 100%: the width and the gutter. */
export function infinityPitchX(): number {
  return cellWidth + INFINITY_GUTTER;
}

/** Sets the panes' width (clamped); returns the width it set. */
export function setInfinityCellWidth(width: number): number {
  cellWidth = clampInfinityCellWidth(width);
  return cellWidth;
}

/** Inset of the area panes are fitted into, from the canvas edges. */
export const INFINITY_CANVAS_PADDING = 8;
/**
 * Kept clear at the bottom of the fit area: the dock (its 40px pill, its 10px gap and a little
 * air), so fitting or centring a pane never puts its composer under it.
 */
export const INFINITY_BOTTOM_RESERVE = 56;

/** Zoom is one uniform scale of the world, like a design canvas: 10% to 200%. */
export const INFINITY_MIN_ZOOM = 0.1;
export const INFINITY_MAX_ZOOM = 2;
/** The −/+ buttons, ⌘−/⌘+ and the zoom menu step through these. */
export const INFINITY_ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2] as const;
/** "Fit all" shows every pane but never magnifies past real size. */
const FIT_ALL_MAX_ZOOM = 1;
/** Below this zoom a pane's own header is too small to read, so a title chip names it. */
export const INFINITY_TITLE_CHIP_BELOW_ZOOM = 0.6;
/**
 * From this zoom every live chat scrolls under a plain wheel; below it (an overview) only the
 * focused one does, and the wheel pans the canvas over the rest.
 */
export const INFINITY_CHAT_WHEEL_MIN_ZOOM = INFINITY_TITLE_CHIP_BELOW_ZOOM;
/**
 * Below this zoom the chat text of a static pane is under ~4 screen px, so it is drawn as
 * lines instead of glyphs (the way design tools greek small text).
 */
export const INFINITY_GREEK_BELOW_ZOOM = 0.3;
/** A new pane opened below this zoom is shown at 100%. */
export const INFINITY_NEW_PANE_MIN_ZOOM = 0.5;
/** The minimap shows once a desktop holds this many panes. */
export const INFINITY_MINIMAP_MIN_PANES = 5;
/**
 * At most this many panes run a live chat at once. Four is the most chats the app already
 * mounts side by side (the split view's 2×2 grid). Every other visible pane shows a static
 * copy of its chat.
 */
export const INFINITY_LIVE_PANE_CAP = 4;

const ZOOM_EPSILON = 0.005;

export interface InfinityCell {
  readonly col: number;
  readonly row: number;
}

export interface InfinityPane extends InfinityCell {
  readonly id: string;
  readonly threadId: ThreadId;
}

/**
 * The world layer is drawn at `translate(x, y) scale(zoom)`: `x`/`y` is where the world origin
 * sits on screen, in px from the canvas's top-left, and every pane keeps its 100% size inside.
 */
export interface InfinityCamera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface InfinityDesktop {
  readonly id: string;
  readonly name: string;
  readonly panes: readonly InfinityPane[];
  /** Exactly one pane is focused while the desktop has any. */
  readonly focusedPaneId: string | null;
  /** Null until the desktop is first shown; the canvas then places it (see placeInfinityCamera). */
  readonly camera: InfinityCamera | null;
  /**
   * Whether the inspector (the focused pane's side panel, docked right) is open on this
   * desktop. Canvas-level, not per thread; absent in layouts stored before it existed.
   */
  readonly inspectorOpen?: boolean;
  /**
   * One column (Tidy up, Stacked): new panes go under the others instead of beside them.
   * Absent in layouts stored before it existed.
   */
  readonly stacked?: boolean;
}

export interface InfinityLayoutState {
  readonly desktops: readonly InfinityDesktop[];
  readonly activeDesktopId: string;
}

export interface InfinityRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The canvas's size and the area commands fit panes into (inside the padding, above the dock). */
export interface InfinityMetrics {
  readonly width: number;
  readonly height: number;
  readonly fit: InfinityRect;
}

export function infinityMetrics(width: number, height: number): InfinityMetrics {
  const safeWidth = Math.max(0, width);
  const safeHeight = Math.max(0, height);
  return {
    width: safeWidth,
    height: safeHeight,
    fit: {
      left: INFINITY_CANVAS_PADDING,
      top: INFINITY_CANVAS_PADDING,
      width: Math.max(1, safeWidth - 2 * INFINITY_CANVAS_PADDING),
      height: Math.max(1, safeHeight - 2 * INFINITY_CANVAS_PADDING - INFINITY_BOTTOM_RESERVE),
    },
  };
}

export function clampInfinityZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(INFINITY_MAX_ZOOM, Math.max(INFINITY_MIN_ZOOM, zoom));
}

export function isSameInfinityZoom(a: number, b: number): boolean {
  return Math.abs(a - b) <= ZOOM_EPSILON;
}

/** A cell's box in world px (its size at 100%). */
export function infinityCellWorldRect(cell: InfinityCell): InfinityRect {
  return {
    left: cell.col * infinityPitchX(),
    top: cell.row * INFINITY_PITCH_Y,
    width: infinityCellWidth(),
    height: INFINITY_CELL_HEIGHT,
  };
}

/** A cell's box on screen, in px from the canvas's top-left. */
export function infinityCellScreenRect(camera: InfinityCamera, cell: InfinityCell): InfinityRect {
  const world = infinityCellWorldRect(cell);
  return {
    left: camera.x + world.left * camera.zoom,
    top: camera.y + world.top * camera.zoom,
    width: world.width * camera.zoom,
    height: world.height * camera.zoom,
  };
}

export function screenToInfinityWorld(
  camera: InfinityCamera,
  screenX: number,
  screenY: number,
): { x: number; y: number } {
  return { x: (screenX - camera.x) / camera.zoom, y: (screenY - camera.y) / camera.zoom };
}

/** Zooms to `zoom` (clamped) keeping the world point under (screenX, screenY) where it is. */
export function zoomInfinityCameraAt(
  camera: InfinityCamera,
  screenX: number,
  screenY: number,
  zoom: number,
): InfinityCamera {
  const nextZoom = clampInfinityZoom(zoom);
  const world = screenToInfinityWorld(camera, screenX, screenY);
  return { zoom: nextZoom, x: screenX - world.x * nextZoom, y: screenY - world.y * nextZoom };
}

/** A camera at `zoom` (clamped) with the world point (worldX, worldY) in the fit area's middle. */
export function centreInfinityCameraOnPoint(
  worldX: number,
  worldY: number,
  zoom: number,
  metrics: InfinityMetrics,
): InfinityCamera {
  const nextZoom = clampInfinityZoom(zoom);
  const fit = metrics.fit;
  return {
    zoom: nextZoom,
    x: fit.left + fit.width / 2 - worldX * nextZoom,
    y: fit.top + fit.height / 2 - worldY * nextZoom,
  };
}

/** A camera at `zoom` with `cell` in the middle of the fit area. */
export function centreInfinityCamera(
  cell: InfinityCell,
  zoom: number,
  metrics: InfinityMetrics,
): InfinityCamera {
  const world = infinityCellWorldRect(cell);
  return centreInfinityCameraOnPoint(
    world.left + world.width / 2,
    world.top + world.height / 2,
    zoom,
    metrics,
  );
}

/** ⇧2: the zoom at which one pane fills the fit area, capped at 200%, centred on `cell`. */
export function zoomToInfinityPaneCamera(
  cell: InfinityCell,
  metrics: InfinityMetrics,
): InfinityCamera {
  const zoom = Math.min(
    metrics.fit.width / infinityCellWidth(),
    metrics.fit.height / INFINITY_CELL_HEIGHT,
  );
  return centreInfinityCamera(cell, zoom, metrics);
}

interface CellBounds {
  readonly minCol: number;
  readonly maxCol: number;
  readonly minRow: number;
  readonly maxRow: number;
}

function cellBounds(cells: readonly InfinityCell[]): CellBounds | null {
  if (cells.length === 0) return null;
  let minCol = Infinity;
  let maxCol = -Infinity;
  let minRow = Infinity;
  let maxRow = -Infinity;
  for (const cell of cells) {
    minCol = Math.min(minCol, cell.col);
    maxCol = Math.max(maxCol, cell.col);
    minRow = Math.min(minRow, cell.row);
    maxRow = Math.max(maxRow, cell.row);
  }
  return { minCol, maxCol, minRow, maxRow };
}

/** The world box around a set of cells (no outer gutter). */
function boundsWorldRect(bounds: CellBounds, pitchX = infinityPitchX()): InfinityRect {
  return {
    left: bounds.minCol * pitchX,
    top: bounds.minRow * INFINITY_PITCH_Y,
    width: (bounds.maxCol - bounds.minCol + 1) * pitchX - INFINITY_GUTTER,
    height: (bounds.maxRow - bounds.minRow + 1) * INFINITY_PITCH_Y - INFINITY_GUTTER,
  };
}

/** ⇧1, "Zoom to fit all": every pane in view and centred, never past 100% nor under 10%. */
export function fitAllInfinityCamera(
  panes: readonly InfinityCell[],
  metrics: InfinityMetrics,
): InfinityCamera {
  const bounds = cellBounds(panes);
  if (!bounds) return centreInfinityCamera({ col: 0, row: 0 }, 1, metrics);
  const box = boundsWorldRect(bounds);
  const zoom = Math.min(
    FIT_ALL_MAX_ZOOM,
    metrics.fit.width / box.width,
    metrics.fit.height / box.height,
  );
  return centreInfinityCameraOnPoint(
    box.left + box.width / 2,
    box.top + box.height / 2,
    zoom,
    metrics,
  );
}

/**
 * How far a span [start, start + size) moves along one axis to sit inside the fit span, or,
 * when it is larger, to cover it without a gap.
 */
function shiftIntoSpan(start: number, size: number, fitStart: number, fitSize: number): number {
  const end = start + size;
  const fitEnd = fitStart + fitSize;
  if (size <= fitSize) {
    if (start < fitStart) return fitStart - start;
    if (end > fitEnd) return fitEnd - end;
    return 0;
  }
  if (start > fitStart) return fitStart - start;
  if (end < fitEnd) return fitEnd - end;
  return 0;
}

const clampToSpan = (value: number, start: number, size: number) =>
  Math.min(start + size, Math.max(start, value));

/**
 * Moves the camera the least so `cell` sits in the fit area. On an axis the pane is larger
 * than the area, it fills that axis instead (no empty gap beside it).
 */
export function keepInfinityCellInView(
  camera: InfinityCamera,
  metrics: InfinityMetrics,
  cell: InfinityCell,
): InfinityCamera {
  const rect = infinityCellScreenRect(camera, cell);
  const fit = metrics.fit;
  const dx = shiftIntoSpan(rect.left, rect.width, fit.left, fit.width);
  const dy = shiftIntoSpan(rect.top, rect.height, fit.top, fit.height);
  return dx === 0 && dy === 0 ? camera : { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/**
 * The −/+ steps, ⌘−/⌘+, ⇧0 and the zoom menu: zooms about the focused pane (its centre on
 * screen, held inside the fit area) and keeps it in view; about the fit area's middle when
 * there is no focused pane.
 */
export function zoomInfinityCameraAround(
  camera: InfinityCamera,
  metrics: InfinityMetrics,
  zoom: number,
  focus: InfinityCell | null,
): InfinityCamera {
  const fit = metrics.fit;
  if (!focus) {
    return zoomInfinityCameraAt(camera, fit.left + fit.width / 2, fit.top + fit.height / 2, zoom);
  }
  const rect = infinityCellScreenRect(camera, focus);
  const anchorX = clampToSpan(rect.left + rect.width / 2, fit.left, fit.width);
  const anchorY = clampToSpan(rect.top + rect.height / 2, fit.top, fit.height);
  return keepInfinityCellInView(
    zoomInfinityCameraAt(camera, anchorX, anchorY, zoom),
    metrics,
    focus,
  );
}

/** The next step up (`direction` 1) or down (-1) from `zoom`, or null at the limit. */
export function nextInfinityZoomStep(zoom: number, direction: 1 | -1): number | null {
  if (direction > 0) return INFINITY_ZOOM_STEPS.find((step) => step > zoom + ZOOM_EPSILON) ?? null;
  return INFINITY_ZOOM_STEPS.toReversed().find((step) => step < zoom - ZOOM_EPSILON) ?? null;
}

/**
 * Where a desktop opens when it has no camera yet: the focused pane centred at 100%, or every
 * pane fitted when one pane does not fit the canvas at 100%; the origin at 100% when empty.
 */
export function placeInfinityCamera(
  panes: readonly InfinityPane[],
  focusedPaneId: string | null,
  metrics: InfinityMetrics,
): InfinityCamera {
  const focus = panes.find((pane) => pane.id === focusedPaneId) ?? panes[0] ?? null;
  if (!focus) return centreInfinityCamera({ col: 0, row: 0 }, 1, metrics);
  const fits =
    infinityCellWidth() <= metrics.fit.width + 0.5 &&
    INFINITY_CELL_HEIGHT <= metrics.fit.height + 0.5;
  return fits ? centreInfinityCamera(focus, 1, metrics) : fitAllInfinityCamera(panes, metrics);
}

/** Where the camera goes for a new pane: centred on it, at 100% when zoomed out under 50%. */
export function newInfinityPaneCamera(
  camera: InfinityCamera,
  cell: InfinityCell,
  metrics: InfinityMetrics,
): InfinityCamera {
  const zoom = camera.zoom < INFINITY_NEW_PANE_MIN_ZOOM - ZOOM_EPSILON ? 1 : camera.zoom;
  // Keep the header and composer clear of the dock in short windows.
  const fit = zoomToInfinityPaneCamera(cell, metrics);
  return zoom <= 1 && fit.zoom < zoom ? fit : centreInfinityCamera(cell, zoom, metrics);
}

export interface InfinityCellRange {
  readonly minCol: number;
  readonly maxCol: number;
  readonly minRow: number;
  readonly maxRow: number;
}

/** The cells whose boxes reach the canvas, widened by `overscan` cells on every side. */
export function infinityVisibleCellRange(
  camera: InfinityCamera,
  metrics: InfinityMetrics,
  overscan = 0,
): InfinityCellRange {
  const pitchX = infinityPitchX() * camera.zoom;
  const pitchY = INFINITY_PITCH_Y * camera.zoom;
  return {
    minCol: Math.floor((0 - camera.x) / pitchX) - overscan,
    maxCol: Math.floor((metrics.width - camera.x) / pitchX) + overscan,
    minRow: Math.floor((0 - camera.y) / pitchY) - overscan,
    maxRow: Math.floor((metrics.height - camera.y) / pitchY) + overscan,
  };
}

export function isCellInRange(cell: InfinityCell, range: InfinityCellRange): boolean {
  return (
    cell.col >= range.minCol &&
    cell.col <= range.maxCol &&
    cell.row >= range.minRow &&
    cell.row <= range.maxRow
  );
}

export function infinityCellRangeKey(range: InfinityCellRange): string {
  return `${range.minCol}:${range.maxCol}:${range.minRow}:${range.maxRow}`;
}

/** The share (0..1) of a cell's box that is on the canvas. */
export function infinityCellVisibleShare(
  camera: InfinityCamera,
  metrics: InfinityMetrics,
  cell: InfinityCell,
): number {
  const rect = infinityCellScreenRect(camera, cell);
  const visibleWidth = Math.max(
    0,
    Math.min(rect.left + rect.width, metrics.width) - Math.max(rect.left, 0),
  );
  const visibleHeight = Math.max(
    0,
    Math.min(rect.top + rect.height, metrics.height) - Math.max(rect.top, 0),
  );
  return rect.width <= 0 || rect.height <= 0
    ? 0
    : (visibleWidth * visibleHeight) / (rect.width * rect.height);
}

// A pinch can otherwise swap equally visible chats on subpixel rounding alone.
function comparePanePriority(a: number, b: number): number {
  return Math.abs(a - b) < 1e-6 ? 0 : a - b;
}

export function selectInfinityLivePaneIds(input: {
  readonly panes: readonly InfinityPane[];
  readonly focusedPaneId: string | null;
  readonly camera: InfinityCamera;
  readonly metrics: InfinityMetrics;
  readonly forcedPaneId?: string | null;
  readonly cap?: number;
}): Set<string> {
  const cap = input.cap ?? INFINITY_LIVE_PANE_CAP;
  if (cap <= 0) return new Set();
  const centreOf = (cell: InfinityCell) => {
    const rect = infinityCellScreenRect(input.camera, cell);
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };
  const canvasCentre = { x: input.metrics.width / 2, y: input.metrics.height / 2 };
  const focusedPane = input.panes.find((pane) => pane.id === input.focusedPaneId) ?? null;
  const focusCentre = focusedPane ? centreOf(focusedPane) : canvasCentre;
  const candidates = input.panes
    .map((pane) => {
      const centre = centreOf(pane);
      return {
        id: pane.id,
        forced: pane.id === input.forcedPaneId,
        share: infinityCellVisibleShare(input.camera, input.metrics, pane),
        focused: pane.id === input.focusedPaneId,
        fromFocus: Math.hypot(centre.x - focusCentre.x, centre.y - focusCentre.y),
        fromCentre: Math.hypot(centre.x - canvasCentre.x, centre.y - canvasCentre.y),
      };
    })
    .filter((candidate) => candidate.forced || candidate.share > 0)
    .toSorted(
      (a, b) =>
        Number(b.forced) - Number(a.forced) ||
        Number(b.focused) - Number(a.focused) ||
        comparePanePriority(b.share, a.share) ||
        comparePanePriority(a.fromFocus, b.fromFocus) ||
        comparePanePriority(a.fromCentre, b.fromCentre),
    );
  return new Set(candidates.slice(0, cap).map((candidate) => candidate.id));
}

/**
 * The threads whose detail streams the canvas needs: every live pane's, and the inspected one
 * (the open inspector's thread), even with its pane off screen.
 */
export function infinityLeasedThreadIds(
  liveThreadIds: readonly ThreadId[],
  inspectedThreadId: ThreadId | null,
): readonly ThreadId[] {
  return inspectedThreadId && !liveThreadIds.includes(inspectedThreadId)
    ? [...liveThreadIds, inspectedThreadId]
    : liveThreadIds;
}

/**
 * The docks on screen with the canvas: only the inspected thread's, shown open (the inspector
 * decides that, not the thread's own flag), so only its active side-chat tab is leased.
 */
export function infinityVisibleDockStates(
  dockStateByThreadId: Readonly<Record<string, RightDockThreadState | undefined>>,
  inspectedThreadId: ThreadId | null,
): {
  readonly hostThreadIds: readonly ThreadId[];
  readonly dockStateByThreadId: Readonly<Record<string, RightDockThreadState | undefined>>;
} {
  if (!inspectedThreadId) return { hostThreadIds: [], dockStateByThreadId };
  const state = dockStateByThreadId[inspectedThreadId];
  return {
    hostThreadIds: [inspectedThreadId],
    dockStateByThreadId:
      state && !state.open
        ? { ...dockStateByThreadId, [inspectedThreadId]: { ...state, open: true } }
        : dockStateByThreadId,
  };
}

/** The panes in reading order: row by row, left to right. */
export function infinityPanesInReadingOrder(
  panes: readonly InfinityPane[],
): readonly InfinityPane[] {
  return panes.toSorted((a, b) => a.row - b.row || a.col - b.col);
}

/** N / ⇧N: the pane after (1) or before (-1) the focused one in reading order, wrapping. */
export function cycleInfinityPane(
  panes: readonly InfinityPane[],
  focusedPaneId: string | null,
  step: 1 | -1,
): InfinityPane | null {
  const ordered = infinityPanesInReadingOrder(panes);
  if (ordered.length === 0) return null;
  const index = ordered.findIndex((pane) => pane.id === focusedPaneId);
  if (index < 0) return step > 0 ? ordered[0]! : ordered[ordered.length - 1]!;
  return ordered[(index + step + ordered.length) % ordered.length]!;
}

/**
 * The arrows: the nearest pane in that direction from the focused one, not only the cell next
 * to it. Off-axis distance counts double, so a pane in the same row (or column) wins over a
 * closer one far off to the side. Without a focused pane, the first in reading order.
 */
export function infinityPaneInDirection(
  panes: readonly InfinityPane[],
  focusedPaneId: string | null,
  dCol: number,
  dRow: number,
): InfinityPane | null {
  const from = panes.find((pane) => pane.id === focusedPaneId);
  if (!from) return infinityPanesInReadingOrder(panes)[0] ?? null;
  let best: InfinityPane | null = null;
  let bestScore = Infinity;
  let bestOffAxis = Infinity;
  for (const pane of infinityPanesInReadingOrder(panes)) {
    if (pane.id === from.id) continue;
    const along = (pane.col - from.col) * dCol + (pane.row - from.row) * dRow;
    if (along <= 0) continue;
    const offAxis = dCol !== 0 ? Math.abs(pane.row - from.row) : Math.abs(pane.col - from.col);
    const score = Math.hypot(along, 2 * offAxis);
    if (
      score < bestScore - 1e-9 ||
      (Math.abs(score - bestScore) <= 1e-9 && offAxis < bestOffAxis)
    ) {
      best = pane;
      bestScore = score;
      bestOffAxis = offAxis;
    }
  }
  return best;
}

/**
 * ⌘⌥A on the canvas: the next pane whose thread needs attention, after the focused one in
 * reading order on the active desktop, then on the desktops that follow (wrapping round).
 * `needsAttention` reads the sidebar's own rules (a pending approval or answer, unseen work).
 */
export function nextInfinityAttentionPane(
  state: InfinityLayoutState,
  needsAttention: (threadId: ThreadId) => boolean,
): { desktopId: string; pane: InfinityPane } | null {
  const active = activeInfinityDesktop(state);
  const ordered = infinityPanesInReadingOrder(active.panes);
  const focusedIndex = ordered.findIndex((pane) => pane.id === active.focusedPaneId);
  for (let step = 1; step <= ordered.length; step += 1) {
    const pane = ordered[(focusedIndex + step + ordered.length) % ordered.length];
    if (pane && pane.id !== active.focusedPaneId && needsAttention(pane.threadId)) {
      return { desktopId: active.id, pane };
    }
  }
  const activeIndex = state.desktops.findIndex((desktop) => desktop.id === active.id);
  for (let step = 1; step < state.desktops.length; step += 1) {
    const desktop = state.desktops[(activeIndex + step) % state.desktops.length]!;
    const pane = infinityPanesInReadingOrder(desktop.panes).find((entry) =>
      needsAttention(entry.threadId),
    );
    if (pane) return { desktopId: desktop.id, pane };
  }
  return null;
}

export interface InfinityEdgeIndicator {
  /** Every pane the indicator stands for, nearest first. */
  readonly paneIds: readonly string[];
  /** The indicator's centre, in px from the canvas's top-left. */
  readonly x: number;
  readonly y: number;
  /** Direction to the panes, radians (0 points right, π/2 down). */
  readonly angle: number;
}

/**
 * Indicators at the canvas's edge for panes fully out of view: each where the line from the
 * middle of `area` to the pane's middle leaves `area` (the canvas minus the zoom corner
 * and a margin). Indicators closer than `mergeDistance` merge into one, nearest pane first.
 */
export function infinityEdgeIndicators(input: {
  readonly camera: InfinityCamera;
  readonly metrics: InfinityMetrics;
  readonly panes: readonly InfinityPane[];
  readonly area: InfinityRect;
  /** Kept clear (the minimap): an indicator landing in it moves above it. */
  readonly avoid?: InfinityRect | null;
  readonly mergeDistance: number;
}): InfinityEdgeIndicator[] {
  const { area } = input;
  const centreX = area.left + area.width / 2;
  const centreY = area.top + area.height / 2;
  const points: { id: string; x: number; y: number; angle: number; distance: number }[] = [];
  for (const pane of input.panes) {
    if (infinityCellVisibleShare(input.camera, input.metrics, pane) > 0) continue;
    const rect = infinityCellScreenRect(input.camera, pane);
    const dx = rect.left + rect.width / 2 - centreX;
    const dy = rect.top + rect.height / 2 - centreY;
    if (dx === 0 && dy === 0) continue;
    // How far along the ray the area's edge is, horizontally and vertically.
    const tx = dx === 0 ? Infinity : area.width / 2 / Math.abs(dx);
    const ty = dy === 0 ? Infinity : area.height / 2 / Math.abs(dy);
    const t = Math.min(tx, ty, 1);
    let x = centreX + dx * t;
    let y = centreY + dy * t;
    const avoid = input.avoid;
    if (
      avoid &&
      x >= avoid.left &&
      x <= avoid.left + avoid.width &&
      y >= avoid.top &&
      y <= avoid.top + avoid.height
    ) {
      y = Math.max(area.top, avoid.top - input.mergeDistance / 2);
      x = Math.min(x, area.left + area.width);
    }
    points.push({ id: pane.id, x, y, angle: Math.atan2(dy, dx), distance: Math.hypot(dx, dy) });
  }
  points.sort((a, b) => a.distance - b.distance);
  const merged: { paneIds: string[]; x: number; y: number; angle: number }[] = [];
  for (const point of points) {
    const near = merged.find(
      (indicator) => Math.hypot(indicator.x - point.x, indicator.y - point.y) < input.mergeDistance,
    );
    if (near) near.paneIds.push(point.id);
    else merged.push({ paneIds: [point.id], x: point.x, y: point.y, angle: point.angle });
  }
  return merged;
}

export interface InfinityConnector {
  readonly key: string;
  /** World px: the parent's bottom edge middle to the child's top edge middle. */
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** A connector from each pane's parent pane (when both are on this desktop) to it. */
export function infinityChildConnectors(
  panes: readonly InfinityPane[],
  parentThreadIdOf: (threadId: ThreadId) => ThreadId | null,
): InfinityConnector[] {
  const byThread = new Map(panes.map((pane) => [pane.threadId as string, pane]));
  const connectors: InfinityConnector[] = [];
  for (const child of panes) {
    const parentThreadId = parentThreadIdOf(child.threadId);
    const parent = parentThreadId ? byThread.get(parentThreadId) : undefined;
    if (!parent || parent.id === child.id) continue;
    const from = infinityCellWorldRect(parent);
    const to = infinityCellWorldRect(child);
    connectors.push({
      key: `${parent.id}:${child.id}`,
      x1: from.left + from.width / 2,
      y1: from.top + from.height,
      x2: to.left + to.width / 2,
      y2: to.top,
    });
  }
  return connectors;
}

export interface InfinityMinimapFrame {
  /** Minimap px per world px. */
  readonly scale: number;
  /** The world point at the minimap's top-left corner. */
  readonly worldLeft: number;
  readonly worldTop: number;
  /** The minimap's size in px. */
  readonly width: number;
  readonly height: number;
}

/** Fits the panes (with a gutter of margin) into a minimap of at most maxWidth × maxHeight px. */
export function infinityMinimapFrame(
  panes: readonly InfinityCell[],
  maxWidth: number,
  maxHeight: number,
  paneWidth = infinityCellWidth(),
): InfinityMinimapFrame | null {
  const bounds = cellBounds(panes);
  if (!bounds) return null;
  const pitchX = paneWidth + INFINITY_GUTTER;
  const box = boundsWorldRect(bounds, pitchX);
  const margin = pitchX / 2;
  const worldWidth = box.width + 2 * margin;
  const worldHeight = box.height + 2 * margin;
  const scale = Math.min(maxWidth / worldWidth, maxHeight / worldHeight);
  return {
    scale,
    worldLeft: box.left - margin,
    worldTop: box.top - margin,
    width: worldWidth * scale,
    height: worldHeight * scale,
  };
}

/**
 * Where a pane's rect sits on the minimap, in whole pixels and inset so neighbouring panes
 * always keep at least a 1px gap, however small the map's scale makes the 8px gutter.
 */
export function infinityMinimapPaneRect(
  frame: InfinityMinimapFrame,
  cell: InfinityCell,
): InfinityRect {
  const box = infinityCellWorldRect(cell);
  const left = Math.round((box.left - frame.worldLeft) * frame.scale);
  const top = Math.round((box.top - frame.worldTop) * frame.scale);
  const right = Math.round((box.left + box.width - frame.worldLeft) * frame.scale) - 1;
  const bottom = Math.round((box.top + box.height - frame.worldTop) * frame.scale) - 1;
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

export function sameInfinityCell(a: InfinityCell, b: InfinityCell): boolean {
  return a.col === b.col && a.row === b.row;
}

export function infinityPaneAt(
  panes: readonly InfinityPane[],
  cell: InfinityCell,
  ignorePaneId?: string,
): InfinityPane | null {
  return panes.find((pane) => pane.id !== ignorePaneId && sameInfinityCell(pane, cell)) ?? null;
}

/** The first free cell under `anchor` in its column (a stacked desktop's new panes). */
function nextFreeInfinityCellBelow(
  panes: readonly InfinityPane[],
  anchor: InfinityCell,
): InfinityCell {
  let row = anchor.row + 1;
  while (infinityPaneAt(panes, { col: anchor.col, row })) row += 1;
  return { col: anchor.col, row };
}

/**
 * Where a new pane goes: the first free cell right of `anchor` in its row (a new thread joins
 * the focused pane's row), or the first free cell of row 0 without an anchor.
 */
export function nextFreeInfinityCell(
  panes: readonly InfinityPane[],
  anchor: InfinityCell | null,
): InfinityCell {
  const row = anchor?.row ?? 0;
  let col = anchor ? anchor.col + 1 : 0;
  while (infinityPaneAt(panes, { col, row })) col += 1;
  return { col, row };
}

/** The cell nearest `target` (itself included) that `fits`, up to `maxRadius` cells away. */
function nearestInfinityCellWhere(
  target: InfinityCell,
  maxRadius: number,
  fits: (cell: InfinityCell) => boolean,
): InfinityCell | null {
  if (fits(target)) return target;
  // Rings of growing Chebyshev distance; within a ring the straight-line nearest wins, then
  // the one further left/up, so the result never depends on iteration quirks.
  for (let radius = 1; radius <= maxRadius; radius += 1) {
    let best: InfinityCell | null = null;
    let bestDistance = Infinity;
    for (let dRow = -radius; dRow <= radius; dRow += 1) {
      for (let dCol = -radius; dCol <= radius; dCol += 1) {
        if (Math.max(Math.abs(dRow), Math.abs(dCol)) !== radius) continue;
        const cell = { col: target.col + dCol, row: target.row + dRow };
        if (!fits(cell)) continue;
        const distance = Math.hypot(dCol, dRow);
        if (distance < bestDistance - 1e-9) {
          best = cell;
          bestDistance = distance;
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/** The free cell nearest `target` (itself when free), ignoring the pane being moved. */
export function nearestFreeInfinityCell(
  panes: readonly InfinityPane[],
  target: InfinityCell,
  ignorePaneId?: string,
): InfinityCell {
  return (
    nearestInfinityCellWhere(
      target,
      panes.length + 1,
      (cell) => !infinityPaneAt(panes, cell, ignorePaneId),
    ) ?? nextFreeInfinityCell(panes, target)
  );
}

const infinityCellKey = (cell: InfinityCell) => `${cell.col}:${cell.row}`;

export function offsetInfinityCell(cell: InfinityCell, offset: InfinityCell): InfinityCell {
  return { col: cell.col + offset.col, row: cell.row + offset.row };
}

/**
 * The offset (in cells) nearest `offset` that lands every pane in `movingIds` on a cell no
 * other pane has, so panes moved together keep their shape.
 */
export function nearestFreeInfinityOffset(
  panes: readonly InfinityPane[],
  movingIds: ReadonlySet<string>,
  offset: InfinityCell,
): InfinityCell {
  const moving = panes.filter((pane) => movingIds.has(pane.id));
  const taken = new Set(panes.filter((pane) => !movingIds.has(pane.id)).map(infinityCellKey));
  // Never the fallback: the other panes rule out at most moving × others offsets, fewer than
  // the search visits.
  return (
    nearestInfinityCellWhere(offset, panes.length + 1, (candidate) =>
      moving.every((pane) => !taken.has(infinityCellKey(offsetInfinityCell(pane, candidate)))),
    ) ?? { col: 0, row: 0 }
  );
}

export function infinityPanesInMarquee(
  panes: readonly InfinityPane[],
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): string[] {
  const left = Math.min(from.x, to.x);
  const right = Math.max(from.x, to.x);
  const top = Math.min(from.y, to.y);
  const bottom = Math.max(from.y, to.y);
  return panes
    .filter((pane) => {
      const box = infinityCellWorldRect(pane);
      return (
        box.left < right &&
        box.left + box.width > left &&
        box.top < bottom &&
        box.top + box.height > top
      );
    })
    .map((pane) => pane.id);
}

/** The cell a pane dropped with its top-left corner at this world point snaps to. */
export function snapInfinityCell(worldX: number, worldY: number): InfinityCell {
  return {
    col: Math.round(worldX / infinityPitchX()),
    row: Math.round(worldY / INFINITY_PITCH_Y),
  };
}

export function createInfinityDesktop(id: string, name: string): InfinityDesktop {
  return { id, name, panes: [], focusedPaneId: null, camera: null };
}

export function findInfinityDesktop(
  state: InfinityLayoutState,
  desktopId: string,
): InfinityDesktop | null {
  return state.desktops.find((desktop) => desktop.id === desktopId) ?? null;
}

export function activeInfinityDesktop(state: InfinityLayoutState): InfinityDesktop {
  return findInfinityDesktop(state, state.activeDesktopId) ?? state.desktops[0]!;
}

function updateDesktop(
  state: InfinityLayoutState,
  desktopId: string,
  update: (desktop: InfinityDesktop) => InfinityDesktop,
): InfinityLayoutState {
  let changed = false;
  const desktops = state.desktops.map((desktop) => {
    if (desktop.id !== desktopId) return desktop;
    const next = update(desktop);
    if (next !== desktop) changed = true;
    return next;
  });
  return changed ? { ...state, desktops } : state;
}

export function addInfinityDesktop(
  state: InfinityLayoutState,
  desktop: InfinityDesktop,
): InfinityLayoutState {
  return { desktops: [...state.desktops, desktop], activeDesktopId: desktop.id };
}

export function renameInfinityDesktop(
  state: InfinityLayoutState,
  desktopId: string,
  name: string,
): InfinityLayoutState {
  const trimmed = name.trim();
  if (trimmed.length === 0) return state;
  return updateDesktop(state, desktopId, (desktop) =>
    desktop.name === trimmed ? desktop : { ...desktop, name: trimmed },
  );
}

/** Removes a desktop's layout (its threads stay as they are). The last desktop stays. */
export function deleteInfinityDesktop(
  state: InfinityLayoutState,
  desktopId: string,
): InfinityLayoutState {
  const index = state.desktops.findIndex((desktop) => desktop.id === desktopId);
  if (index < 0 || state.desktops.length <= 1) return state;
  const desktops = state.desktops.filter((desktop) => desktop.id !== desktopId);
  const activeDesktopId =
    state.activeDesktopId === desktopId
      ? desktops[Math.min(index, desktops.length - 1)]!.id
      : state.activeDesktopId;
  return { desktops, activeDesktopId };
}

export function setActiveInfinityDesktop(
  state: InfinityLayoutState,
  desktopId: string,
): InfinityLayoutState {
  if (state.activeDesktopId === desktopId || !findInfinityDesktop(state, desktopId)) return state;
  return { ...state, activeDesktopId: desktopId };
}

/** The desktop before (-1) or after (1) the active one; null at either end (no wrap). */
export function adjacentInfinityDesktopId(
  state: InfinityLayoutState,
  direction: 1 | -1,
): string | null {
  const index = state.desktops.findIndex((desktop) => desktop.id === state.activeDesktopId);
  return state.desktops[index + direction]?.id ?? null;
}

/**
 * Puts a thread on a desktop in the next free cell after the focused pane (under it on a
 * stacked desktop) and focuses it. A thread already on the desktop is focused where it is instead of added twice.
 */
export function addInfinityThreadPane(
  state: InfinityLayoutState,
  desktopId: string,
  threadId: ThreadId,
  paneId: string,
): { state: InfinityLayoutState; paneId: string } {
  const desktop = findInfinityDesktop(state, desktopId);
  if (!desktop) return { state, paneId };
  const existing = desktop.panes.find((pane) => pane.threadId === threadId);
  if (existing) {
    return { state: setInfinityFocusedPane(state, desktopId, existing.id), paneId: existing.id };
  }
  const anchor =
    desktop.panes.find((pane) => pane.id === desktop.focusedPaneId) ??
    desktop.panes[desktop.panes.length - 1] ??
    null;
  const cell =
    desktop.stacked && anchor
      ? nextFreeInfinityCellBelow(desktop.panes, anchor)
      : nextFreeInfinityCell(desktop.panes, anchor);
  return {
    state: updateDesktop(state, desktopId, (current) => ({
      ...current,
      panes: [...current.panes, { id: paneId, threadId, col: cell.col, row: cell.row }],
      focusedPaneId: paneId,
    })),
    paneId,
  };
}

/**
 * Puts a child thread (an orchestration child) next to its parent's pane: in the row below
 * the parent, from the parent's column, in the first free cell to the right (on a stacked
 * desktop, the first free cell under the parent). Focus and the camera stay as they are. Null when the parent is not on the desktop or the child already is.
 */
export function addInfinityChildPane(
  state: InfinityLayoutState,
  desktopId: string,
  threadId: ThreadId,
  paneId: string,
  parentThreadId: ThreadId,
): { state: InfinityLayoutState; pane: InfinityPane } | null {
  const desktop = findInfinityDesktop(state, desktopId);
  const parent = desktop?.panes.find((pane) => pane.threadId === parentThreadId);
  if (!desktop || !parent || desktop.panes.some((pane) => pane.threadId === threadId)) {
    return null;
  }
  const cell = desktop.stacked
    ? nextFreeInfinityCellBelow(desktop.panes, parent)
    : nextFreeInfinityCell(desktop.panes, { col: parent.col - 1, row: parent.row + 1 });
  const pane: InfinityPane = { id: paneId, threadId, col: cell.col, row: cell.row };
  return {
    state: updateDesktop(state, desktopId, (current) => ({
      ...current,
      panes: [...current.panes, pane],
      focusedPaneId: current.focusedPaneId ?? pane.id,
    })),
    pane,
  };
}

/**
 * Puts threads on a desktop after its last pane in reading order, wrapping at Tidy up's width
 * (on a stacked desktop, under its last pane). Focus and the camera stay as they are.
 */
export function appendInfinityPanes(
  state: InfinityLayoutState,
  desktopId: string,
  added: readonly Pick<InfinityPane, "id" | "threadId">[],
): InfinityLayoutState {
  if (added.length === 0) return state;
  return updateDesktop(state, desktopId, (desktop) => {
    const panes = [...desktop.panes];
    const bounds = cellBounds(panes) ?? { minCol: 0, maxRow: 0 };
    const columns = tidyColumns(panes, desktop.stacked);
    const last = infinityPanesInReadingOrder(panes).at(-1);
    let col = last ? last.col + 1 : bounds.minCol;
    let row = bounds.maxRow;
    for (const pane of added) {
      if (col >= bounds.minCol + columns) {
        col = bounds.minCol;
        row += 1;
      }
      panes.push({ id: pane.id, threadId: pane.threadId, col, row });
      col += 1;
    }
    return { ...desktop, panes, focusedPaneId: desktop.focusedPaneId ?? panes[0]!.id };
  });
}

/**
 * Puts a pane back (undoing a close, redoing an add): at its cell, or the nearest free one if
 * that is taken. Nothing when its thread is already on the desktop or the desktop is gone.
 */
export function restoreInfinityPane(
  state: InfinityLayoutState,
  desktopId: string,
  pane: InfinityPane,
): InfinityLayoutState {
  return updateDesktop(state, desktopId, (desktop) => {
    if (desktop.panes.some((entry) => entry.id === pane.id || entry.threadId === pane.threadId)) {
      return desktop;
    }
    const cell = nearestFreeInfinityCell(desktop.panes, pane);
    return {
      ...desktop,
      panes: [...desktop.panes, { ...pane, col: cell.col, row: cell.row }],
      focusedPaneId: desktop.focusedPaneId ?? pane.id,
    };
  });
}

/** Puts a desktop back at `index` (undoing its deletion), with its panes and camera. */
export function insertInfinityDesktop(
  state: InfinityLayoutState,
  desktop: InfinityDesktop,
  index: number,
): InfinityLayoutState {
  if (findInfinityDesktop(state, desktop.id)) return state;
  const desktops = [...state.desktops];
  desktops.splice(Math.max(0, Math.min(index, desktops.length)), 0, desktop);
  return { desktops, activeDesktopId: desktop.id };
}

/**
 * Moves the listed panes to their cells (tidy up, or undoing it). A cell taken by a pane not
 * in the list sends the moved pane to the nearest free cell instead. `stacked`, when given,
 * is how the desktop takes new panes from then on.
 */
export function arrangeInfinityPanes(
  state: InfinityLayoutState,
  desktopId: string,
  cells: Readonly<Record<string, InfinityCell>>,
  stacked?: boolean,
): InfinityLayoutState {
  return updateDesktop(state, desktopId, (current) => {
    const desktop =
      stacked === undefined || stacked === (current.stacked ?? false)
        ? current
        : { ...current, stacked };
    const moving = desktop.panes.filter((pane) => cells[pane.id] !== undefined);
    if (moving.length === 0) return desktop;
    const placed: InfinityPane[] = desktop.panes.filter((pane) => cells[pane.id] === undefined);
    for (const pane of moving) {
      const cell = nearestFreeInfinityCell(placed, cells[pane.id]!);
      placed.push({ ...pane, col: cell.col, row: cell.row });
    }
    const byId = new Map(placed.map((pane) => [pane.id, pane]));
    const panes = desktop.panes.map((pane) => byId.get(pane.id) ?? pane);
    return panes.every((pane, index) => sameInfinityCell(pane, desktop.panes[index]!))
      ? desktop
      : { ...desktop, panes };
  });
}

/**
 * Tidy up: the panes in `order` laid row by row from the top-left of their current bounds,
 * each row as wide as the widest current row (at least three columns), or one under the other
 * when `stacked`. Panes left out of `order` follow in reading order.
 */
export function tidyInfinityCells(
  panes: readonly InfinityPane[],
  order: readonly string[],
  stacked = false,
): Record<string, InfinityCell> {
  const bounds = cellBounds(panes);
  if (!bounds) return {};
  const columns = tidyColumns(panes, stacked);
  const known = new Set(order);
  const ids = [
    ...order.filter((id) => panes.some((pane) => pane.id === id)),
    ...infinityPanesInReadingOrder(panes)
      .filter((pane) => !known.has(pane.id))
      .map((pane) => pane.id),
  ];
  const cells: Record<string, InfinityCell> = {};
  ids.forEach((id, index) => {
    cells[id] = {
      col: bounds.minCol + (index % columns),
      row: bounds.minRow + Math.floor(index / columns),
    };
  });
  return cells;
}

const TIDY_MIN_COLUMNS = 3;

function tidyColumns(panes: readonly InfinityPane[], stacked = false): number {
  if (stacked) return 1;
  const perRow = new Map<number, number>();
  for (const pane of panes) perRow.set(pane.row, (perRow.get(pane.row) ?? 0) + 1);
  return Math.max(TIDY_MIN_COLUMNS, ...perRow.values());
}

/** The orders Tidy up lays a desktop's panes out in. */
export type InfinityTidyMode = "compact" | "stacked" | "status" | "recent";

/**
 * The pane order a Tidy up lays out: reading order ("compact", "stacked"); grouped by status rank,
 * reading order within each group ("status"); or most recently active first, panes with no
 * known activity after them in reading order ("recent").
 */
export function infinityTidyOrder(
  panes: readonly InfinityPane[],
  mode: InfinityTidyMode,
  input: {
    /** Lower first: 0 needs attention, 1 working, 2 idle, 3 done. */
    readonly statusRank: (threadId: ThreadId) => number;
    /** Threads, most recently active first. */
    readonly recentThreadIds: readonly ThreadId[];
  },
): string[] {
  const reading = infinityPanesInReadingOrder(panes);
  if (mode === "status") {
    const rank = new Map(reading.map((pane) => [pane.id, input.statusRank(pane.threadId)]));
    return reading.toSorted((a, b) => rank.get(a.id)! - rank.get(b.id)!).map((pane) => pane.id);
  }
  if (mode === "recent") {
    const recency = new Map(input.recentThreadIds.map((threadId, index) => [threadId, index]));
    const rankOf = (pane: InfinityPane) => recency.get(pane.threadId) ?? Number.MAX_SAFE_INTEGER;
    return reading.toSorted((a, b) => rankOf(a) - rankOf(b)).map((pane) => pane.id);
  }
  return reading.map((pane) => pane.id);
}

/** Moves a pane to the free cell nearest `target`. */
export function moveInfinityPane(
  state: InfinityLayoutState,
  desktopId: string,
  paneId: string,
  target: InfinityCell,
): InfinityLayoutState {
  return updateDesktop(state, desktopId, (desktop) => {
    const pane = desktop.panes.find((entry) => entry.id === paneId);
    if (!pane) return desktop;
    const cell = nearestFreeInfinityCell(desktop.panes, target, paneId);
    if (sameInfinityCell(pane, cell)) return desktop;
    return {
      ...desktop,
      panes: desktop.panes.map((entry) =>
        entry.id === paneId ? { ...entry, col: cell.col, row: cell.row } : entry,
      ),
    };
  });
}

/** The pane that takes focus when `removed` leaves: the nearest remaining one. */
function nearestPane(panes: readonly InfinityPane[], removed: InfinityCell): InfinityPane | null {
  let best: InfinityPane | null = null;
  let bestDistance = Infinity;
  for (const pane of panes) {
    const distance = Math.hypot(pane.col - removed.col, pane.row - removed.row);
    if (distance < bestDistance) {
      best = pane;
      bestDistance = distance;
    }
  }
  return best;
}

/** Takes a pane off its desktop. The thread is untouched: closing never archives or deletes. */
export function removeInfinityPane(
  state: InfinityLayoutState,
  desktopId: string,
  paneId: string,
): InfinityLayoutState {
  return updateDesktop(state, desktopId, (desktop) => {
    const pane = desktop.panes.find((entry) => entry.id === paneId);
    if (!pane) return desktop;
    const panes = desktop.panes.filter((entry) => entry.id !== paneId);
    return {
      ...desktop,
      panes,
      focusedPaneId:
        desktop.focusedPaneId === paneId
          ? (nearestPane(panes, pane)?.id ?? null)
          : desktop.focusedPaneId,
    };
  });
}

export function setInfinityFocusedPane(
  state: InfinityLayoutState,
  desktopId: string,
  paneId: string,
): InfinityLayoutState {
  return updateDesktop(state, desktopId, (desktop) =>
    desktop.focusedPaneId === paneId || !desktop.panes.some((pane) => pane.id === paneId)
      ? desktop
      : { ...desktop, focusedPaneId: paneId },
  );
}

export function setInfinityDesktopCamera(
  state: InfinityLayoutState,
  desktopId: string,
  camera: InfinityCamera,
): InfinityLayoutState {
  return updateDesktop(state, desktopId, (desktop) =>
    desktop.camera &&
    desktop.camera.x === camera.x &&
    desktop.camera.y === camera.y &&
    desktop.camera.zoom === camera.zoom
      ? desktop
      : { ...desktop, camera: { x: camera.x, y: camera.y, zoom: camera.zoom } },
  );
}

export function setInfinityInspectorOpen(
  state: InfinityLayoutState,
  desktopId: string,
  open: boolean,
): InfinityLayoutState {
  return updateDesktop(state, desktopId, (desktop) =>
    (desktop.inspectorOpen ?? false) === open ? desktop : { ...desktop, inspectorOpen: open },
  );
}

/** Drops every pane showing a thread that no longer exists, on all desktops. */
export function removeInfinityThread(
  state: InfinityLayoutState,
  threadId: ThreadId,
): InfinityLayoutState {
  let next = state;
  for (const desktop of state.desktops) {
    for (const pane of desktop.panes) {
      if (pane.threadId === threadId) next = removeInfinityPane(next, desktop.id, pane.id);
    }
  }
  return next;
}

/** The statuses the top strip counts, in the order it lists them. */
export const INFINITY_STATUS_LABELS = [
  "Working",
  "Pending Approval",
  "Awaiting Input",
  "Completed",
] as const satisfies readonly ThreadStatusPill["label"][];
export type InfinityStatusLabel = (typeof INFINITY_STATUS_LABELS)[number];

export interface InfinityStatusCount {
  readonly label: InfinityStatusLabel;
  readonly count: number;
  /** The first pill with this label, for its colours. */
  readonly pill: ThreadStatusPill;
}

/**
 * The status a desktop chip's dot shows, in the thread's own colour as on the minimap: a
 * thread that needs you wins over one that works, which wins over finished work.
 */
export function infinityDesktopStatusPill(
  pills: readonly (ThreadStatusPill | null)[],
): ThreadStatusPill | null {
  const needsYou = pills.filter(
    (pill) =>
      pill !== null &&
      pill.label !== "Completed" &&
      resolveActivityPriorityTier(pill) !== "working",
  );
  return resolveProjectStatusIndicator(needsYou.length > 0 ? needsYou : pills);
}

/** Counts the desktop's thread statuses the top strip shows; other statuses are left out. */
export function summarizeInfinityStatuses(
  pills: readonly (ThreadStatusPill | null)[],
): InfinityStatusCount[] {
  const counts = new Map<InfinityStatusLabel, { count: number; pill: ThreadStatusPill }>();
  for (const pill of pills) {
    if (!pill) continue;
    const label = INFINITY_STATUS_LABELS.find((candidate) => candidate === pill.label);
    if (!label) continue;
    const current = counts.get(label);
    counts.set(label, { count: (current?.count ?? 0) + 1, pill: current?.pill ?? pill });
  }
  return INFINITY_STATUS_LABELS.flatMap((label) => {
    const entry = counts.get(label);
    return entry ? [{ label, count: entry.count, pill: entry.pill }] : [];
  });
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1_000_000;

function sanitizeCamera(value: unknown): InfinityCamera | null {
  if (!value || typeof value !== "object") return null;
  const camera = value as Record<string, unknown>;
  if (!finite(camera.x) || !finite(camera.y) || !finite(camera.zoom) || camera.zoom <= 0) {
    return null;
  }
  return { x: camera.x, y: camera.y, zoom: clampInfinityZoom(camera.zoom) };
}

function sanitizeDesktop(value: unknown): InfinityDesktop | null {
  if (!value || typeof value !== "object") return null;
  const desktop = value as Record<string, unknown>;
  if (typeof desktop.id !== "string" || desktop.id.length === 0) return null;
  const name = typeof desktop.name === "string" ? desktop.name.trim() : "";
  const panes: InfinityPane[] = [];
  const seenPaneIds = new Set<string>();
  const seenThreadIds = new Set<string>();
  for (const entry of Array.isArray(desktop.panes) ? desktop.panes : []) {
    if (!entry || typeof entry !== "object") continue;
    const pane = entry as Record<string, unknown>;
    if (
      typeof pane.id !== "string" ||
      typeof pane.threadId !== "string" ||
      pane.threadId.length === 0 ||
      !Number.isInteger(pane.col) ||
      !Number.isInteger(pane.row) ||
      seenPaneIds.has(pane.id) ||
      seenThreadIds.has(pane.threadId)
    ) {
      continue;
    }
    const threadId = pane.threadId as ThreadId;
    // Two panes never share a cell: a duplicate moves to the nearest free one.
    const cell = nearestFreeInfinityCell(panes, {
      col: pane.col as number,
      row: pane.row as number,
    });
    panes.push({ id: pane.id, threadId, col: cell.col, row: cell.row });
    seenPaneIds.add(pane.id);
    seenThreadIds.add(threadId);
  }
  const focusedPaneId =
    typeof desktop.focusedPaneId === "string" && seenPaneIds.has(desktop.focusedPaneId)
      ? desktop.focusedPaneId
      : (panes[0]?.id ?? null);
  return {
    id: desktop.id,
    name: name.length > 0 ? name : desktop.id,
    panes,
    focusedPaneId,
    camera: sanitizeCamera(desktop.camera),
    // Optional: older layouts have no inspector state, and anything but `true` is closed.
    ...(desktop.inspectorOpen === true ? { inspectorOpen: true } : {}),
    ...(desktop.stacked === true ? { stacked: true } : {}),
  };
}

/** A stored layout made safe to show, or null when nothing in it is usable. */
export function sanitizeInfinityLayout(value: unknown): InfinityLayoutState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const desktops: InfinityDesktop[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw.desktops) ? raw.desktops : []) {
    const desktop = sanitizeDesktop(entry);
    if (!desktop || seen.has(desktop.id)) continue;
    seen.add(desktop.id);
    desktops.push(desktop);
  }
  if (desktops.length === 0) return null;
  const activeDesktopId =
    typeof raw.activeDesktopId === "string" && seen.has(raw.activeDesktopId)
      ? raw.activeDesktopId
      : desktops[0]!.id;
  return { desktops, activeDesktopId };
}

/**
 * Layout version 1 stored cameras whose zoom meant a per-axis layout scale; under the uniform
 * zoom they would open somewhere else. The migration keeps every desktop, pane and focus and
 * drops each camera, so the canvas places it again (see placeInfinityCamera). Anything that is
 * not a layout passes through for the sanitizer to judge.
 */
export function resetInfinityLayoutCameras(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.desktops)) return value;
  const desktops: unknown[] = [];
  for (const desktop of raw.desktops as unknown[]) {
    desktops.push(
      desktop && typeof desktop === "object"
        ? Object.assign({}, desktop, { camera: null })
        : desktop,
    );
  }
  return { ...raw, desktops };
}
