import {
  arrangeInfinityPanes,
  deleteInfinityDesktop,
  findInfinityDesktop,
  insertInfinityDesktop,
  moveInfinityPane,
  removeInfinityPane,
  renameInfinityDesktop,
  restoreInfinityPane,
  type InfinityCell,
  type InfinityDesktop,
  type InfinityLayoutState,
  type InfinityPane,
} from "./infinity.logic";

/** Each history keeps at most this many steps; the oldest go first. */
export const INFINITY_HISTORY_CAP = 50;

export type InfinityHistoryEntry =
  | {
      readonly kind: "move";
      readonly id: number;
      readonly desktopId: string;
      readonly paneId: string;
      readonly from: InfinityCell;
      readonly to: InfinityCell;
    }
  | {
      readonly kind: "close";
      readonly id: number;
      readonly desktopId: string;
      readonly pane: InfinityPane;
    }
  | {
      readonly kind: "add";
      readonly id: number;
      readonly desktopId: string;
      readonly pane: InfinityPane;
    }
  | {
      readonly kind: "arrange";
      readonly id: number;
      readonly desktopId: string;
      readonly before: Readonly<Record<string, InfinityCell>>;
      readonly after: Readonly<Record<string, InfinityCell>>;
      /** Whether the desktop was and became stacked, when the step changed that. */
      readonly stacked?: { readonly before: boolean; readonly after: boolean };
      /** The pane kept in view afterwards (the focused one when it ran). */
      readonly revealPaneId: string | null;
    }
  | {
      readonly kind: "delete-desktop";
      readonly id: number;
      readonly desktop: InfinityDesktop;
      readonly index: number;
    }
  | {
      readonly kind: "rename-desktop";
      readonly id: number;
      readonly desktopId: string;
      readonly from: string;
      readonly to: string;
    };

/** An entry before it is recorded (the history numbers it). */
export type InfinityHistoryAction = InfinityHistoryEntry extends infer Entry
  ? Entry extends { readonly id: number }
    ? Omit<Entry, "id">
    : never
  : never;

interface InfinityHistoryStack {
  readonly undo: readonly InfinityHistoryEntry[];
  readonly redo: readonly InfinityHistoryEntry[];
}

export interface InfinityHistory {
  readonly nextId: number;
  /** Pane steps, one history per desktop. */
  readonly byDesktop: Readonly<Record<string, InfinityHistoryStack>>;
  /** Desktop steps (delete, rename), across desktops. */
  readonly desktops: InfinityHistoryStack;
}

const EMPTY_STACK: InfinityHistoryStack = { undo: [], redo: [] };
export const EMPTY_INFINITY_HISTORY: InfinityHistory = {
  nextId: 1,
  byDesktop: {},
  desktops: EMPTY_STACK,
};

/** Where a step happened, for the canvas to bring back into view. */
export interface InfinityHistoryReveal {
  readonly desktopId: string;
  readonly paneId: string | null;
}

/** What an undo or redo leaves behind. */
export interface InfinityHistoryStep {
  readonly history: InfinityHistory;
  readonly state: InfinityLayoutState;
  readonly reveal: InfinityHistoryReveal | null;
}

type StackKey =
  | { readonly kind: "desktops" }
  | { readonly kind: "desktop"; readonly desktopId: string };

function stackKeyOf(entry: InfinityHistoryAction | InfinityHistoryEntry): StackKey {
  return entry.kind === "delete-desktop" || entry.kind === "rename-desktop"
    ? { kind: "desktops" }
    : { kind: "desktop", desktopId: entry.desktopId };
}

function readStack(history: InfinityHistory, key: StackKey): InfinityHistoryStack {
  return key.kind === "desktops"
    ? history.desktops
    : (history.byDesktop[key.desktopId] ?? EMPTY_STACK);
}

function writeStack(
  history: InfinityHistory,
  key: StackKey,
  stack: InfinityHistoryStack,
): InfinityHistory {
  return key.kind === "desktops"
    ? { ...history, desktops: stack }
    : { ...history, byDesktop: { ...history.byDesktop, [key.desktopId]: stack } };
}

/** Records a step: it becomes the newest to undo, and what could be redone there is dropped. */
export function recordInfinityHistory(
  history: InfinityHistory,
  action: InfinityHistoryAction,
): { history: InfinityHistory; id: number } {
  const id = history.nextId;
  const entry = { ...action, id } as InfinityHistoryEntry;
  const key = stackKeyOf(entry);
  const stack = readStack(history, key);
  const undo = [...stack.undo, entry].slice(-INFINITY_HISTORY_CAP);
  return { history: writeStack({ ...history, nextId: id + 1 }, key, { undo, redo: [] }), id };
}

/** Applies an entry one way, returning the layout, the entry as it now stands, and the reveal. */
function applyEntry(
  state: InfinityLayoutState,
  entry: InfinityHistoryEntry,
  direction: "undo" | "redo",
): {
  state: InfinityLayoutState;
  entry: InfinityHistoryEntry;
  reveal: InfinityHistoryReveal | null;
} {
  const undo = direction === "undo";
  switch (entry.kind) {
    case "move":
      return {
        state: moveInfinityPane(state, entry.desktopId, entry.paneId, undo ? entry.from : entry.to),
        entry,
        reveal: { desktopId: entry.desktopId, paneId: entry.paneId },
      };
    case "close":
    case "add": {
      const puttingBack = (entry.kind === "close") === undo;
      if (puttingBack) {
        return {
          state: restoreInfinityPane(state, entry.desktopId, entry.pane),
          entry,
          reveal: { desktopId: entry.desktopId, paneId: entry.pane.id },
        };
      }
      // Taking it off again: remember where it is now, so putting it back returns it there.
      const current = findInfinityDesktop(state, entry.desktopId)?.panes.find(
        (pane) => pane.id === entry.pane.id,
      );
      return {
        state: removeInfinityPane(state, entry.desktopId, entry.pane.id),
        entry: current ? { ...entry, pane: current } : entry,
        reveal: { desktopId: entry.desktopId, paneId: null },
      };
    }
    case "arrange":
      return {
        state: arrangeInfinityPanes(
          state,
          entry.desktopId,
          undo ? entry.before : entry.after,
          undo ? entry.stacked?.before : entry.stacked?.after,
        ),
        entry,
        reveal: { desktopId: entry.desktopId, paneId: entry.revealPaneId },
      };
    case "delete-desktop": {
      if (undo) {
        return {
          state: insertInfinityDesktop(state, entry.desktop, entry.index),
          entry,
          reveal: { desktopId: entry.desktop.id, paneId: entry.desktop.focusedPaneId },
        };
      }
      const index = state.desktops.findIndex((desktop) => desktop.id === entry.desktop.id);
      const desktop = state.desktops[index];
      const next = deleteInfinityDesktop(state, entry.desktop.id);
      return {
        state: next,
        entry: desktop ? { ...entry, desktop, index } : entry,
        reveal: null,
      };
    }
    case "rename-desktop":
      return {
        state: renameInfinityDesktop(state, entry.desktopId, undo ? entry.from : entry.to),
        entry,
        reveal: null,
      };
  }
}

export function stepInfinityHistory(
  history: InfinityHistory,
  state: InfinityLayoutState,
  direction: "undo" | "redo",
): InfinityHistoryStep | null {
  const from = direction === "undo" ? "undo" : "redo";
  const to = direction === "undo" ? "redo" : "undo";
  const desktopKey: StackKey = { kind: "desktop", desktopId: state.activeDesktopId };
  const desktopsKey: StackKey = { kind: "desktops" };
  let current = history;
  for (;;) {
    const paneTop = readStack(current, desktopKey)[from].at(-1);
    const desktopTop = readStack(current, desktopsKey)[from].at(-1);
    const pick =
      paneTop &&
      (!desktopTop ||
        (direction === "undo" ? paneTop.id > desktopTop.id : paneTop.id < desktopTop.id))
        ? { key: desktopKey, entry: paneTop }
        : desktopTop
          ? { key: desktopsKey, entry: desktopTop }
          : null;
    if (!pick) return null;
    const applied = applyEntry(state, pick.entry, direction);
    const stack = readStack(current, pick.key);
    const changed = applied.state !== state;
    const nextStack = {
      ...stack,
      [from]: stack[from].slice(0, -1),
      [to]: changed ? [...stack[to], applied.entry].slice(-INFINITY_HISTORY_CAP) : stack[to],
    } as InfinityHistoryStack;
    current = writeStack(current, pick.key, nextStack);
    if (changed) return { history: current, state: applied.state, reveal: applied.reveal };
  }
}

/**
 * An undo toast's Undo: that step undone even when newer ones followed it (a close or a delete
 * stands on its own). Null when it was already undone or has expired from the history.
 */
export function undoInfinityHistoryEntry(
  history: InfinityHistory,
  state: InfinityLayoutState,
  id: number,
): InfinityHistoryStep | null {
  const keys: StackKey[] = [
    { kind: "desktops" },
    ...Object.keys(history.byDesktop).map(
      (desktopId): StackKey => ({ kind: "desktop", desktopId }),
    ),
  ];
  for (const key of keys) {
    const stack = readStack(history, key);
    const entry = stack.undo.find((candidate) => candidate.id === id);
    if (!entry) continue;
    const applied = applyEntry(state, entry, "undo");
    return {
      history: writeStack(history, key, {
        undo: stack.undo.filter((candidate) => candidate.id !== id),
        redo: [...stack.redo, applied.entry].slice(-INFINITY_HISTORY_CAP),
      }),
      state: applied.state,
      reveal: applied.reveal,
    };
  }
  return null;
}
