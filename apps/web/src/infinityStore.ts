import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { shallow } from "zustand/vanilla/shallow";

import { isSidechatThread } from "@synara/shared/sidechatThread";

import { INFINITY_ON } from "./betaFeatures";
import { t } from "./i18n";
import {
  EMPTY_INFINITY_HISTORY,
  recordInfinityHistory,
  stepInfinityHistory,
  undoInfinityHistoryEntry,
  type InfinityHistory,
  type InfinityHistoryAction,
  type InfinityHistoryStep,
} from "./infinityHistory";
import {
  activeInfinityDesktop,
  addInfinityChildPane,
  addInfinityDesktop,
  addInfinityThreadPane,
  appendInfinityPanes,
  arrangeInfinityPanes,
  clampInfinityCellWidth,
  createInfinityDesktop,
  INFINITY_CELL_WIDTH,
  deleteInfinityDesktop,
  findInfinityDesktop,
  moveInfinityPane,
  nearestFreeInfinityOffset,
  offsetInfinityCell,
  removeInfinityPane,
  removeInfinityThread,
  renameInfinityDesktop,
  resetInfinityLayoutCameras,
  sanitizeInfinityLayout,
  setActiveInfinityDesktop,
  setInfinityCellWidth,
  setInfinityDesktopCamera,
  setInfinityFocusedPane,
  setInfinityInspectorOpen,
  tidyInfinityCells,
  type InfinityCamera,
  type InfinityCell,
  type InfinityDesktop,
  type InfinityLayoutState,
} from "./infinity.logic";
import { executionStorage } from "./lib/hosts/executionStorage";
import { randomUUID } from "./lib/utils";
import { useStore } from "./store";

export const INFINITY_LAYOUT_STORAGE_KEY = "synara:infinity-layout:v1";
/**
 * 2: zoom became one uniform scale; version 1 cameras are dropped on load (the desktops, panes
 * and focus stay) and placed again, see resetInfinityLayoutCameras.
 */
export const INFINITY_LAYOUT_STORAGE_VERSION = 2;

const EMPTY_LIVE_THREAD_IDS: readonly ThreadId[] = [];

export interface InfinityRevealRequest {
  readonly desktopId: string;
  readonly paneId: string;
  readonly nonce: number;
  /**
   * "show" (Open in Infinity) centres a pane that is out of view; "keep" (after an undo or a
   * tidy-up) moves the camera the least that shows it.
   */
  readonly mode: "show" | "keep";
}

interface InfinityStore extends InfinityLayoutState {
  hasHydrated: boolean;
  /**
   * Threads whose chat is mounted on the canvas right now. Not persisted: the root route
   * leases their detail streams, exactly like split-view panes, and frees them on leave.
   */
  liveThreadIds: readonly ThreadId[];
  setLiveThreadIds: (threadIds: readonly ThreadId[]) => void;
  /**
   * The thread the open inspector shows (the focused pane's). Not persisted: the root route
   * leases its detail stream and its side-chat tabs' streams even when its pane is off screen.
   */
  inspectedThreadId: ThreadId | null;
  setInspectedThreadId: (threadId: ThreadId | null) => void;
  /**
   * "Show this pane" (Open in Infinity): the canvas brings it into view once it has a size,
   * then clears it. Not persisted.
   */
  revealRequest: InfinityRevealRequest | null;
  requestReveal: (desktopId: string, paneId: string, mode?: "show" | "keep") => void;
  clearRevealRequest: (nonce: number) => void;
  /**
   * Undo/redo for moves, closes, adds and tidy-ups (one history per desktop) and desktop
   * deletes and renames. Not persisted: this session's only.
   */
  history: InfinityHistory;
  /**
   * Bumped when panes move as one arrangement (a tidy-up, an undo or redo): the canvas
   * animates them to their new cells. A dropped pane or a new one simply lands.
   */
  arrangeNonce: number;
  /** ⌘Z / ⇧⌘Z: false when there was nothing to step through. */
  undo: () => boolean;
  redo: () => boolean;
  /** An undo toast's Undo for that one step; false when it is no longer in the history. */
  undoEntry: (id: number) => boolean;
  /** Adds an empty desktop after the others and switches to it. */
  addDesktop: () => string;
  renameDesktop: (desktopId: string, name: string) => void;
  /**
   * Removes the desktop's layout only; its threads are untouched. The last one stays. Returns
   * the history step (for its undo toast), or null when nothing was deleted.
   */
  deleteDesktop: (desktopId: string) => number | null;
  setActiveDesktop: (desktopId: string) => void;
  /** Puts a thread on a desktop (the active one by default) and focuses its pane. */
  addThreadPane: (threadId: ThreadId, desktopId?: string) => { desktopId: string; paneId: string };
  /**
   * An orchestration child next to its parent's pane (below it), without taking focus. Null
   * when its parent is on no desktop or the child already is on one.
   */
  addChildPane: (threadId: ThreadId, parentThreadId: ThreadId) => string | null;
  /**
   * The turn each chat in the sidebar's Priority was on when it was last offered a pane, so a
   * pane closed (or a desktop deleted) during that turn stays away until the chat runs again.
   */
  priorityTurns: InfinityPriorityTurns;
  /**
   * Gives every chat in Priority that is on no desktop a pane on the active one, without taking
   * focus. Not an undo step: the user did not make it.
   */
  addPriorityPanes: (
    threads: readonly { readonly id: ThreadId; readonly turnId: string | null }[],
  ) => void;
  movePane: (desktopId: string, paneId: string, cell: InfinityCell) => void;
  /** Moves panes together by one offset (the nearest that fits them all), as one step. */
  movePanes: (desktopId: string, paneIds: ReadonlySet<string>, offset: InfinityCell) => void;
  /** Takes a pane off its desktop; returns the history step (for its undo toast). */
  removePane: (desktopId: string, paneId: string) => number | null;
  /**
   * Tidy up: lays the panes out in `order` (pane ids), row by row, or as one column that new
   * panes then join from below (`stacked`). False when nothing changed.
   */
  tidyDesktop: (desktopId: string, order: readonly string[], stacked?: boolean) => boolean;
  setFocusedPane: (desktopId: string, paneId: string) => void;
  setDesktopCamera: (desktopId: string, camera: InfinityCamera) => void;
  /** Opens or closes a desktop's inspector (the focused pane's side panel). */
  setInspectorOpen: (desktopId: string, open: boolean) => void;
  removeThread: (threadId: ThreadId) => void;
  setHasHydrated: (hasHydrated: boolean) => void;
  /**
   * Centered mode (L, the dock's toggle), for every desktop: the focused pane stays in the
   * middle of the canvas and a two-finger swipe moves one pane (or desktop) at a time.
   * Persisted as an optional field, so older layouts load with it off.
   */
  centered: boolean;
  setCentered: (centered: boolean) => void;
  /**
   * The panes' width at 100%, one for every pane on every desktop (the grid's columns): a
   * pane's edge, dragged, sets it; a double click on it brings back the default. Persisted
   * as an optional field, written only when it differs from the default.
   */
  paneWidth: number;
  setPaneWidth: (width: number) => void;
}

function desktopName(index: number): string {
  return t("workspace:infinityDesktopName", { value0: index });
}

/** A unique "Desktop N" for the next desktop. */
function nextDesktopName(desktops: readonly InfinityDesktop[]): string {
  const names = new Set(desktops.map((desktop) => desktop.name));
  let index = desktops.length + 1;
  while (names.has(desktopName(index))) index += 1;
  return desktopName(index);
}

function initialLayout(): InfinityLayoutState {
  const desktop = createInfinityDesktop(randomUUID(), desktopName(1));
  return { desktops: [desktop], activeDesktopId: desktop.id };
}

type InfinityPriorityTurns = Readonly<Record<string, string | null>>;

const NO_PRIORITY_TURNS: InfinityPriorityTurns = {};

function sanitizePriorityTurns(value: unknown): InfinityPriorityTurns {
  if (!value || typeof value !== "object" || Array.isArray(value)) return NO_PRIORITY_TURNS;
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string | null] =>
        entry[1] === null || typeof entry[1] === "string",
    ),
  );
}

type PersistedInfinityLayout = InfinityLayoutState & {
  readonly priorityTurns?: InfinityPriorityTurns;
  readonly centered?: boolean;
  readonly paneWidth?: number;
};

export const useInfinityStore = create<InfinityStore>()(
  persist(
    (set, get) => {
      /** Sets a layout an undoable step produced, and records the step. */
      const commitWithHistory = (
        next: InfinityLayoutState,
        action: InfinityHistoryAction,
      ): number => {
        const recorded = recordInfinityHistory(get().history, action);
        set({
          desktops: next.desktops,
          activeDesktopId: next.activeDesktopId,
          history: recorded.history,
        });
        return recorded.id;
      };
      const arrangePanes = (
        desktop: InfinityDesktop,
        after: Readonly<Record<string, InfinityCell>>,
        stacked = desktop.stacked ?? false,
      ): boolean => {
        const state = get();
        const next = arrangeInfinityPanes(state, desktop.id, after, stacked);
        if (next === state) return false;
        const before = Object.fromEntries(
          desktop.panes
            .filter((pane) => after[pane.id] !== undefined)
            .map((pane) => [pane.id, { col: pane.col, row: pane.row }]),
        );
        commitWithHistory(next, {
          kind: "arrange",
          desktopId: desktop.id,
          before,
          after,
          stacked: { before: desktop.stacked ?? false, after: stacked },
          revealPaneId: desktop.focusedPaneId,
        });
        return true;
      };
      /** Sets the outcome of an undo or redo and brings what it changed back into view. */
      const applyHistoryStep = (step: InfinityHistoryStep | null): boolean => {
        if (!step) return false;
        set((state) => ({
          desktops: step.state.desktops,
          activeDesktopId: step.state.activeDesktopId,
          history: step.history,
          arrangeNonce: state.arrangeNonce + 1,
        }));
        const reveal = step.reveal;
        if (reveal && findInfinityDesktop(step.state, reveal.desktopId)) {
          if (get().activeDesktopId !== reveal.desktopId) get().setActiveDesktop(reveal.desktopId);
          if (reveal.paneId) get().requestReveal(reveal.desktopId, reveal.paneId, "keep");
        }
        return true;
      };
      return {
        ...initialLayout(),
        hasHydrated: false,
        liveThreadIds: EMPTY_LIVE_THREAD_IDS,
        setLiveThreadIds: (threadIds) => {
          const current = get().liveThreadIds;
          if (
            current.length === threadIds.length &&
            current.every((threadId, index) => threadId === threadIds[index])
          ) {
            return;
          }
          set({ liveThreadIds: threadIds.length === 0 ? EMPTY_LIVE_THREAD_IDS : threadIds });
        },
        setHasHydrated: (hasHydrated) => set({ hasHydrated }),
        centered: false,
        setCentered: (centered) => {
          if (get().centered !== centered) set({ centered });
        },
        paneWidth: INFINITY_CELL_WIDTH,
        setPaneWidth: (width) => {
          // The geometry reads it at once (camera callbacks run outside React).
          const next = setInfinityCellWidth(width);
          if (get().paneWidth !== next) set({ paneWidth: next });
        },
        inspectedThreadId: null,
        setInspectedThreadId: (threadId) => {
          if (get().inspectedThreadId !== threadId) set({ inspectedThreadId: threadId });
        },
        revealRequest: null,
        requestReveal: (desktopId, paneId, mode = "show") =>
          set((state) => ({
            revealRequest: {
              desktopId,
              paneId,
              mode,
              nonce: (state.revealRequest?.nonce ?? 0) + 1,
            },
          })),
        history: EMPTY_INFINITY_HISTORY,
        arrangeNonce: 0,
        undo: () => applyHistoryStep(stepInfinityHistory(get().history, get(), "undo")),
        redo: () => applyHistoryStep(stepInfinityHistory(get().history, get(), "redo")),
        undoEntry: (id) => applyHistoryStep(undoInfinityHistoryEntry(get().history, get(), id)),
        clearRevealRequest: (nonce) => {
          if (get().revealRequest?.nonce === nonce) set({ revealRequest: null });
        },
        addDesktop: () => {
          const desktop = createInfinityDesktop(randomUUID(), nextDesktopName(get().desktops));
          set((state) => addInfinityDesktop(state, desktop));
          return desktop.id;
        },
        renameDesktop: (desktopId, name) => {
          const state = get();
          const before = findInfinityDesktop(state, desktopId);
          const next = renameInfinityDesktop(state, desktopId, name);
          const after = findInfinityDesktop(next, desktopId);
          if (next === state || !before || !after || before.name === after.name) return;
          commitWithHistory(next, {
            kind: "rename-desktop",
            desktopId,
            from: before.name,
            to: after.name,
          });
        },
        deleteDesktop: (desktopId) => {
          const state = get();
          const index = state.desktops.findIndex((desktop) => desktop.id === desktopId);
          const desktop = state.desktops[index];
          const next = deleteInfinityDesktop(state, desktopId);
          if (next === state || !desktop) return null;
          return commitWithHistory(next, { kind: "delete-desktop", desktop, index });
        },
        setActiveDesktop: (desktopId) => set((state) => setActiveInfinityDesktop(state, desktopId)),
        addThreadPane: (threadId, desktopId) => {
          const state = get();
          const targetId = desktopId ?? activeInfinityDesktop(state).id;
          const result = addInfinityThreadPane(state, targetId, threadId, randomUUID());
          const existed = findInfinityDesktop(state, targetId)?.panes.some(
            (pane) => pane.id === result.paneId,
          );
          const added = findInfinityDesktop(result.state, targetId)?.panes.find(
            (pane) => pane.id === result.paneId,
          );
          if (added && !existed) {
            commitWithHistory(result.state, { kind: "add", desktopId: targetId, pane: added });
          } else {
            set({ desktops: result.state.desktops, activeDesktopId: result.state.activeDesktopId });
          }
          return { desktopId: targetId, paneId: result.paneId };
        },
        addChildPane: (threadId, parentThreadId) => {
          const state = get();
          const onDesktop = (id: ThreadId) =>
            state.desktops.find((desktop) => desktop.panes.some((pane) => pane.threadId === id));
          if (onDesktop(threadId)) return null;
          const desktop = onDesktop(parentThreadId);
          if (!desktop) return null;
          const result = addInfinityChildPane(
            state,
            desktop.id,
            threadId,
            randomUUID(),
            parentThreadId,
          );
          if (!result) return null;
          commitWithHistory(result.state, {
            kind: "add",
            desktopId: desktop.id,
            pane: result.pane,
          });
          return result.pane.id;
        },
        priorityTurns: NO_PRIORITY_TURNS,
        addPriorityPanes: (threads) => {
          const state = get();
          const priorityTurns = Object.fromEntries(
            threads.map((thread) => [thread.id, thread.turnId]),
          );
          const placed = new Set(
            state.desktops.flatMap((desktop) => desktop.panes.map((pane) => pane.threadId)),
          );
          const added = threads
            .filter(({ id, turnId }) => !placed.has(id) && state.priorityTurns[id] !== turnId)
            .map(({ id }) => ({ id: randomUUID(), threadId: id }));
          if (added.length === 0) {
            if (!shallow(state.priorityTurns, priorityTurns)) set({ priorityTurns });
            return;
          }
          const desktop = activeInfinityDesktop(state);
          const next = appendInfinityPanes(state, desktop.id, added);
          set({ desktops: next.desktops, priorityTurns });
          if (desktop.panes.length === 0) get().requestReveal(desktop.id, added[0]!.id);
        },
        movePane: (desktopId, paneId, cell) => {
          const state = get();
          const before = findInfinityDesktop(state, desktopId)?.panes.find(
            (pane) => pane.id === paneId,
          );
          const next = moveInfinityPane(state, desktopId, paneId, cell);
          const after = findInfinityDesktop(next, desktopId)?.panes.find(
            (pane) => pane.id === paneId,
          );
          if (next === state || !before || !after) return;
          if (before.col === after.col && before.row === after.row) return;
          commitWithHistory(next, {
            kind: "move",
            desktopId,
            paneId,
            from: { col: before.col, row: before.row },
            to: { col: after.col, row: after.row },
          });
        },
        movePanes: (desktopId, paneIds, offset) => {
          const desktop = findInfinityDesktop(get(), desktopId);
          if (!desktop) return;
          const fitting = nearestFreeInfinityOffset(desktop.panes, paneIds, offset);
          arrangePanes(
            desktop,
            Object.fromEntries(
              desktop.panes
                .filter((pane) => paneIds.has(pane.id))
                .map((pane) => [pane.id, offsetInfinityCell(pane, fitting)]),
            ),
          );
        },
        removePane: (desktopId, paneId) => {
          const state = get();
          const pane = findInfinityDesktop(state, desktopId)?.panes.find(
            (entry) => entry.id === paneId,
          );
          const next = removeInfinityPane(state, desktopId, paneId);
          if (next === state || !pane) return null;
          return commitWithHistory(next, { kind: "close", desktopId, pane });
        },
        tidyDesktop: (desktopId, order, stacked = false) => {
          const desktop = findInfinityDesktop(get(), desktopId);
          if (!desktop) return false;
          const cells = tidyInfinityCells(desktop.panes, order, stacked);
          if (!arrangePanes(desktop, cells, stacked)) return false;
          set((current) => ({ arrangeNonce: current.arrangeNonce + 1 }));
          // The focused pane stays in view (a desktop tidied from its chip, not shown, waits).
          if (desktop.focusedPaneId && get().activeDesktopId === desktopId) {
            get().requestReveal(desktopId, desktop.focusedPaneId, "keep");
          }
          return true;
        },
        setFocusedPane: (desktopId, paneId) =>
          set((state) => setInfinityFocusedPane(state, desktopId, paneId)),
        setDesktopCamera: (desktopId, camera) =>
          set((state) => setInfinityDesktopCamera(state, desktopId, camera)),
        setInspectorOpen: (desktopId, open) =>
          set((state) => setInfinityInspectorOpen(state, desktopId, open)),
        removeThread: (threadId) => set((state) => removeInfinityThread(state, threadId)),
      };
    },
    {
      name: INFINITY_LAYOUT_STORAGE_KEY,
      version: INFINITY_LAYOUT_STORAGE_VERSION,
      storage: createJSONStorage(() => executionStorage),
      // Gated off, the stored layout is never read, and since nothing there edits it, never
      // rewritten either: it is still there when Infinity comes back.
      skipHydration: !INFINITY_ON,
      // `merge` sanitizes whatever comes out, so the migration only drops the old cameras.
      migrate: (persistedState, version) =>
        (version < 2
          ? resetInfinityLayoutCameras(persistedState)
          : persistedState) as PersistedInfinityLayout,
      partialize: (state): PersistedInfinityLayout => ({
        desktops: state.desktops,
        activeDesktopId: state.activeDesktopId,
        ...(state.priorityTurns === NO_PRIORITY_TURNS
          ? {}
          : { priorityTurns: state.priorityTurns }),
        // Written only when on: a layout without it reads as off.
        ...(state.centered ? { centered: true } : {}),
        // Written only when changed: a layout without it has the default width.
        ...(state.paneWidth !== INFINITY_CELL_WIDTH ? { paneWidth: state.paneWidth } : {}),
      }),
      merge: (persistedState, currentState) => {
        const layout = sanitizeInfinityLayout(persistedState);
        if (!layout) return currentState;
        const centered =
          typeof persistedState === "object" &&
          persistedState !== null &&
          (persistedState as { centered?: unknown }).centered === true;
        const storedWidth = (persistedState as { paneWidth?: unknown }).paneWidth;
        const paneWidth =
          typeof storedWidth === "number"
            ? clampInfinityCellWidth(storedWidth)
            : currentState.paneWidth;
        setInfinityCellWidth(paneWidth);
        const priorityTurns = sanitizePriorityTurns(
          (persistedState as { priorityTurns?: unknown }).priorityTurns,
        );
        return { ...currentState, ...layout, centered, paneWidth, priorityTurns };
      },
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
    },
  ),
);

export function selectActiveInfinityDesktop(state: InfinityLayoutState): InfinityDesktop {
  return activeInfinityDesktop(state);
}

/**
 * "Open in Infinity": puts the thread on the given desktop (the active one by default),
 * focuses its pane and makes that desktop active. The caller navigates to `/infinity`.
 */
export function openThreadInInfinity(threadId: ThreadId, desktopId?: string): string {
  const store = useInfinityStore.getState();
  // A side chat lives in its source chat's side panel (the inspector, on the canvas); a pane
  // of its own would mount the same chat twice.
  const summary = useStore.getState().sidebarThreadSummaryById[threadId];
  if (summary && isSidechatThread(summary)) {
    return desktopId ?? store.activeDesktopId;
  }
  const result = store.addThreadPane(threadId, desktopId);
  store.setActiveDesktop(result.desktopId);
  // New or already there, the canvas shows it once it has a size.
  store.requestReveal(result.desktopId, result.paneId, "show");
  return result.desktopId;
}
