import { ThreadId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useInfinityStore } from "~/infinityStore";
import { useStore } from "~/store";
import type { SidebarThreadSummary } from "~/types";
import { startInfinityChildPlacement } from "./InfinityChildPlacement";

const id = (value: string) => ThreadId.makeUnsafe(value);

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  } as Storage;
}

function summary(threadId: string, fields: Partial<SidebarThreadSummary> = {}) {
  return { id: id(threadId), ...fields } as SidebarThreadSummary;
}

function setSummaries(...summaries: SidebarThreadSummary[]) {
  useStore.setState({
    threadIds: summaries.map((entry) => entry.id),
    sidebarThreadSummaryById: Object.fromEntries(summaries.map((entry) => [entry.id, entry])),
  });
}

const panesOf = () =>
  useInfinityStore.getState().desktops[0]!.panes.map((pane) => [pane.threadId, pane.col, pane.row]);

describe("startInfinityChildPlacement", () => {
  let stop: (() => void) | null = null;

  beforeEach(() => {
    // The layout store persists itself; each test writes to a storage of its own.
    vi.stubGlobal("localStorage", memoryStorage());
    useStore.setState(useStore.getInitialState(), true);
    useInfinityStore.setState(useInfinityStore.getInitialState(), true);
    useInfinityStore.setState({ hasHydrated: true });
    const parent = id("parent");
    useInfinityStore.getState().addThreadPane(parent);
  });

  afterEach(() => {
    stop?.();
    stop = null;
    useStore.setState(useStore.getInitialState(), true);
    useInfinityStore.setState(useInfinityStore.getInitialState(), true);
    vi.unstubAllGlobals();
  });

  it("places a child created this session below its parent, as an undoable add", () => {
    // Already there when the threads loaded: never placed.
    setSummaries(summary("parent"), summary("old-child", { parentThreadId: id("parent") }));
    useStore.setState({ threadsHydrated: true });
    stop = startInfinityChildPlacement();
    expect(panesOf()).toEqual([["parent", 0, 0]]);
    const focused = useInfinityStore.getState().desktops[0]!.focusedPaneId;

    setSummaries(
      summary("parent"),
      summary("old-child", { parentThreadId: id("parent") }),
      summary("child", { parentThreadId: id("parent") }),
      summary("side", { parentThreadId: id("parent"), sidechatSourceThreadId: id("parent") }),
      summary("orphan", { parentThreadId: id("not-on-canvas") }),
      summary("plain"),
    );
    expect(panesOf()).toEqual([
      ["parent", 0, 0],
      ["child", 0, 1],
    ]);
    expect(useInfinityStore.getState().desktops[0]!.focusedPaneId).toBe(focused);
    // No camera move asked for.
    expect(useInfinityStore.getState().revealRequest?.paneId).not.toBe(
      useInfinityStore.getState().desktops[0]!.panes[1]!.id,
    );
    useInfinityStore.getState().undo();
    expect(panesOf()).toEqual([["parent", 0, 0]]);
  });

  it("places a thread an agent created through Synara's tools below the thread that made it", () => {
    setSummaries(summary("parent"));
    useStore.setState({ threadsHydrated: true });
    stop = startInfinityChildPlacement();

    setSummaries(
      summary("parent"),
      summary("made-by-agent", { creationSource: "synara_mcp", sourceThreadId: id("parent") }),
      // Other creation sources are not the parent's children.
      summary("automation", { creationSource: "automation_run", sourceThreadId: id("parent") }),
    );
    expect(panesOf()).toEqual([
      ["parent", 0, 0],
      ["made-by-agent", 0, 1],
    ]);
  });

  it("places a new child in a batch that also removed a thread", () => {
    setSummaries(summary("parent"), summary("removed"));
    useStore.setState({ threadsHydrated: true });
    stop = startInfinityChildPlacement();
    setSummaries(summary("parent"), summary("child", { parentThreadId: id("parent") }));
    expect(panesOf()).toEqual([
      ["parent", 0, 0],
      ["child", 0, 1],
    ]);
  });

  it("waits for the threads to load before taking note of what is there", () => {
    stop = startInfinityChildPlacement();
    // Loading: the first summaries are the ones that were there.
    setSummaries(summary("parent"), summary("child", { parentThreadId: id("parent") }));
    useStore.setState({ threadsHydrated: true });
    expect(panesOf()).toEqual([["parent", 0, 0]]);
  });
});
