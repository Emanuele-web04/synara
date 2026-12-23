import { create } from "zustand";

import { setsEqual } from "./hooks/useStableValue";
import { activeInfinityDesktop, infinityPanesInReadingOrder } from "./infinity.logic";
import { useInfinityStore } from "./infinityStore";

const NOTHING_SELECTED: ReadonlySet<string> = new Set();

/**
 * The panes of the active desktop selected together; empty while only the focused pane is.
 * Its own store because every change of infinityStore writes the layout to storage.
 */
export const useInfinitySelectionStore = create<{ readonly paneIds: ReadonlySet<string> }>()(
  () => ({ paneIds: NOTHING_SELECTED }),
);

/** Marks panes as selected without touching the focus (a marquee still being drawn). */
export function previewInfinitySelection(paneIds: ReadonlySet<string>): void {
  const { panes } = activeInfinityDesktop(useInfinityStore.getState());
  const next = new Set(panes.filter((pane) => paneIds.has(pane.id)).map((pane) => pane.id));
  if (setsEqual(useInfinitySelectionStore.getState().paneIds, next)) return;
  useInfinitySelectionStore.setState({ paneIds: next.size > 0 ? next : NOTHING_SELECTED });
}

/** Selects panes. The focus joins them, and a single pane is simply the focused one. */
export function selectInfinityPanes(paneIds: ReadonlySet<string>): void {
  const store = useInfinityStore.getState();
  const desktop = activeInfinityDesktop(store);
  const selected = infinityPanesInReadingOrder(desktop.panes).filter((pane) =>
    paneIds.has(pane.id),
  );
  previewInfinitySelection(selected.length > 1 ? paneIds : NOTHING_SELECTED);
  if (selected[0] && !selected.some((pane) => pane.id === desktop.focusedPaneId)) {
    store.setFocusedPane(desktop.id, selected[0].id);
  }
}

/** Shift+click: adds a pane to the selection (starting from the focused pane) or takes it out. */
export function toggleInfinityPaneSelection(paneId: string): void {
  const { paneIds } = useInfinitySelectionStore.getState();
  const { focusedPaneId } = activeInfinityDesktop(useInfinityStore.getState());
  const next = new Set(paneIds);
  if (next.size === 0 && focusedPaneId) next.add(focusedPaneId);
  if (!next.delete(paneId)) next.add(paneId);
  selectInfinityPanes(next);
}

/** Back to the focused pane alone; false when nothing more was selected. */
export function clearInfinitySelection(): boolean {
  if (useInfinitySelectionStore.getState().paneIds.size === 0) return false;
  previewInfinitySelection(NOTHING_SELECTED);
  return true;
}

useInfinityStore.subscribe((state, previous) => {
  const { paneIds } = useInfinitySelectionStore.getState();
  if (paneIds.size === 0) return;
  const desktop = activeInfinityDesktop(state);
  const before = activeInfinityDesktop(previous);
  if (desktop === before) return;
  // Focus that moves because its pane closed is not the user picking another pane.
  const focusMovedAway =
    desktop.focusedPaneId !== before.focusedPaneId &&
    desktop.panes.some((pane) => pane.id === before.focusedPaneId) &&
    !(desktop.focusedPaneId && paneIds.has(desktop.focusedPaneId));
  if (desktop.id !== before.id || focusMovedAway) {
    clearInfinitySelection();
  } else if (desktop.panes !== before.panes) {
    const left = desktop.panes.filter((pane) => paneIds.has(pane.id));
    previewInfinitySelection(left.length > 1 ? paneIds : NOTHING_SELECTED);
  }
});
