import { ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { activeInfinityDesktop } from "./infinity.logic";
import {
  clearInfinitySelection,
  previewInfinitySelection,
  selectInfinityPanes,
  toggleInfinityPaneSelection,
  useInfinitySelectionStore,
} from "./infinitySelection";
import { INFINITY_LAYOUT_STORAGE_KEY, useInfinityStore } from "./infinityStore";
import { createMemoryStorage } from "./lib/storage";

const store = () => useInfinityStore.getState();
const desktop = () => activeInfinityDesktop(store());
const selected = () => [...useInfinitySelectionStore.getState().paneIds].toSorted();

describe("infinitySelection", () => {
  let a = "";
  let b = "";
  let c = "";

  beforeEach(() => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    useInfinityStore.setState(useInfinityStore.getInitialState(), true);
    useInfinitySelectionStore.setState(useInfinitySelectionStore.getInitialState(), true);
    [a, b, c] = ["a", "b", "c"].map(
      (name) => store().addThreadPane(ThreadId.makeUnsafe(`thread-${name}`)).paneId,
    ) as [string, string, string];
    store().setFocusedPane(desktop().id, a);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts from the focused pane and is empty again with one pane left", () => {
    toggleInfinityPaneSelection(a);
    expect(selected()).toEqual([]);
    toggleInfinityPaneSelection(b);
    expect(selected()).toEqual([a, b].toSorted());
    expect(desktop().focusedPaneId).toBe(a);
    // The focused pane taken out: the focus goes to the one that stays.
    toggleInfinityPaneSelection(a);
    expect(selected()).toEqual([]);
    expect(desktop().focusedPaneId).toBe(b);
  });

  it("brings the focus along, and only once the selection is made", () => {
    previewInfinitySelection(new Set([b, c]));
    expect(desktop().focusedPaneId).toBe(a);
    selectInfinityPanes(new Set([b, c]));
    expect(selected()).toEqual([b, c].toSorted());
    expect(desktop().focusedPaneId).toBe(b);
  });

  it("keeps one identity while nothing changes", () => {
    selectInfinityPanes(new Set([a, b]));
    const before = useInfinitySelectionStore.getState().paneIds;
    selectInfinityPanes(new Set([b, a]));
    store().setDesktopCamera(desktop().id, { x: 1, y: 2, zoom: 1 });
    expect(useInfinitySelectionStore.getState().paneIds).toBe(before);
  });

  it("clears when the focus leaves it or the desktop changes, and stays while focus is inside", () => {
    selectInfinityPanes(new Set([a, b]));
    store().setFocusedPane(desktop().id, b);
    expect(selected()).toHaveLength(2);
    store().setFocusedPane(desktop().id, c);
    expect(selected()).toEqual([]);
    selectInfinityPanes(new Set([a, b]));
    store().addDesktop();
    expect(selected()).toEqual([]);
    expect(clearInfinitySelection()).toBe(false);
  });

  it("drops a closed pane, and an undone close does not select it again", () => {
    selectInfinityPanes(new Set([a, b, c]));
    store().removePane(desktop().id, c);
    expect(selected()).toEqual([a, b].toSorted());
    store().removePane(desktop().id, a);
    expect(selected()).toEqual([]);
    store().undo();
    expect(selected()).toEqual([]);
  });

  it("is never stored with the layout", () => {
    selectInfinityPanes(new Set([a, b]));
    store().setCentered(true);
    const stored = JSON.parse(localStorage.getItem(INFINITY_LAYOUT_STORAGE_KEY)!);
    expect(Object.keys(stored.state).toSorted()).toEqual([
      "activeDesktopId",
      "centered",
      "desktops",
    ]);
  });
});
