import { describe, expect, it } from "vitest";
import { ThreadId } from "@synara/contracts";

import {
  closePaneInState,
  createDefaultRightDockState,
  findMissingSidechatPaneIds,
  isRightDockPaneKind,
  movePaneInState,
  openPaneInState,
  removePaneFromState,
  resolveVisibleDockSidechatThreadIds,
  sanitizeRightDockStateByThreadId,
  sanitizeRightDockThreadState,
  setDockOpenInState,
  setSidechatPaneThreadInState,
  toggleTerminalPaneInState,
  updatePaneInState,
  withoutUnavailableSites,
} from "./rightDockStore.logic";

describe("isRightDockPaneKind", () => {
  it("rejects unknown or malformed kinds", () => {
    expect(isRightDockPaneKind("plan")).toBe(false);
    expect(isRightDockPaneKind(undefined)).toBe(false);
    expect(isRightDockPaneKind(null)).toBe(false);
    expect(isRightDockPaneKind(42)).toBe(false);
  });
});

it("drops saved pinned panes when disabled, preserving any regular browser", () => {
  const browser = openPaneInState(createDefaultRightDockState(), { paneId: "b", kind: "browser" });
  const both = openPaneInState(browser, { paneId: "l", kind: "linear" });
  expect(withoutUnavailableSites(sanitizeRightDockThreadState(both), ["notion"])).toEqual(browser);
  expect(withoutUnavailableSites(closePaneInState(both, "b"), [])).toEqual({
    ...createDefaultRightDockState(),
    open: true,
  });
});

describe("pull request pane", () => {
  it("reuses the singleton pane and updates its PR identity", () => {
    const first = openPaneInState(createDefaultRightDockState(), {
      paneId: "pr-1",
      kind: "pullRequest",
      pullRequestProjectId: "project-1" as never,
      pullRequestRepository: "acme/one",
      pullRequestNumber: 12,
      pullRequestInitialTab: "summary",
    });
    const reopened = openPaneInState(first, {
      paneId: "pr-2",
      kind: "pullRequest",
      pullRequestProjectId: "project-2" as never,
      pullRequestRepository: "acme/two",
      pullRequestNumber: 24,
      pullRequestInitialTab: "code",
    });
    expect(reopened.panes).toHaveLength(1);
    expect(reopened.activePaneId).toBe("pr-1");
    expect(reopened.panes[0]?.pullRequestProjectId).toBe("project-2");
    expect(reopened.panes[0]?.pullRequestRepository).toBe("acme/two");
    expect(reopened.panes[0]?.pullRequestNumber).toBe(24);
    expect(reopened.panes[0]?.pullRequestInitialTab).toBe("code");
  });

  it("drops a non-integer persisted pull request number", () => {
    const sanitized = sanitizeRightDockThreadState({
      open: true,
      activePaneId: "pr-1",
      panes: [
        {
          paneId: "ignored",
          id: "pr-1",
          kind: "pullRequest",
          pullRequestNumber: 1.5,
        },
      ],
    });
    expect(sanitized.panes[0]?.pullRequestNumber).toBeNull();
  });
});

describe("sanitizeRightDockThreadState", () => {
  it("drops panes with an unknown kind and repoints the active tab", () => {
    const state = sanitizeRightDockThreadState({
      open: true,
      activePaneId: "legacy",
      panes: [
        { id: "legacy", kind: "scrabble", threadId: null, diffTurnId: null, diffFilePath: null },
        { id: "keep", kind: "git", threadId: null, diffTurnId: null, diffFilePath: null },
      ],
    });
    expect(state.panes.map((pane) => pane.id)).toEqual(["keep"]);
    expect(state.activePaneId).toBe("keep");
    expect(state.open).toBe(true);
  });

  it("preserves an open empty dock when no valid panes survive", () => {
    const state = sanitizeRightDockThreadState({
      open: true,
      activePaneId: "legacy",
      panes: [
        { id: "legacy", kind: "scrabble", threadId: null, diffTurnId: null, diffFilePath: null },
      ],
    });
    expect(state.panes).toEqual([]);
    expect(state.activePaneId).toBeNull();
    expect(state.open).toBe(true);
  });

  it("returns the default state for malformed input", () => {
    expect(sanitizeRightDockThreadState(null)).toEqual({
      open: false,
      panes: [],
      activePaneId: null,
    });
    expect(sanitizeRightDockThreadState({ panes: "nope" })).toEqual({
      open: false,
      panes: [],
      activePaneId: null,
    });
  });

  it("migrates multiple persisted sidechat tabs into one active destination", () => {
    const state = sanitizeRightDockThreadState({
      open: true,
      activePaneId: "side-b",
      panes: [
        { id: "side-a", kind: "sidechat", threadId: "thread-a" },
        { id: "side-b", kind: "sidechat", threadId: "thread-b" },
      ],
    });

    expect(state.panes).toHaveLength(1);
    expect(state.panes[0]?.id).toBe("side-b");
    expect(state.panes[0]?.threadId).toBe("thread-b");
    expect(state.activePaneId).toBe("side-b");
  });
});

describe("sidechat pane", () => {
  it("reuses the singleton destination and switches its embedded thread", () => {
    const first = openPaneInState(createDefaultRightDockState(), {
      paneId: "side-pane",
      kind: "sidechat",
      threadId: ThreadId.makeUnsafe("thread-a"),
    });
    const switched = openPaneInState(first, {
      paneId: "ignored",
      kind: "sidechat",
      threadId: ThreadId.makeUnsafe("thread-b"),
    });

    expect(switched.panes).toHaveLength(1);
    expect(switched.activePaneId).toBe("side-pane");
    expect(switched.panes[0]?.threadId).toBe("thread-b");
  });

  it("finds sidechat panes whose backing thread no longer exists", () => {
    const state = openPaneInState(createDefaultRightDockState(), {
      paneId: "side-pane",
      kind: "sidechat",
      threadId: ThreadId.makeUnsafe("missing-thread"),
    });

    expect(findMissingSidechatPaneIds(state, new Set())).toEqual(["side-pane"]);
    expect(
      findMissingSidechatPaneIds(state, new Set([ThreadId.makeUnsafe("missing-thread")])),
    ).toEqual([]);
  });
});

describe("resolveVisibleDockSidechatThreadIds", () => {
  const hostThreadId = ThreadId.makeUnsafe("host-thread");
  const sidechatThreadId = ThreadId.makeUnsafe("sidechat-thread");

  function dockWithSidechat(open: boolean) {
    const state = openPaneInState(createDefaultRightDockState(), {
      paneId: "side-pane",
      kind: "sidechat",
      threadId: sidechatThreadId,
    });
    return setDockOpenInState(state, open);
  }

  it("ignores hidden docks, inactive sidechat panes, other hosts, and non-sidechat panes", () => {
    expect(
      resolveVisibleDockSidechatThreadIds({
        dockRendered: false,
        dockStateByThreadId: { [hostThreadId]: dockWithSidechat(true) },
        hostThreadIds: [hostThreadId],
      }),
    ).toEqual([]);
    expect(
      resolveVisibleDockSidechatThreadIds({
        dockRendered: true,
        dockStateByThreadId: { [hostThreadId]: dockWithSidechat(false) },
        hostThreadIds: [hostThreadId],
      }),
    ).toEqual([]);
    expect(
      resolveVisibleDockSidechatThreadIds({
        dockRendered: true,
        dockStateByThreadId: { [hostThreadId]: dockWithSidechat(true) },
        hostThreadIds: [ThreadId.makeUnsafe("other-host")],
      }),
    ).toEqual([]);
    const explorerOnly = openPaneInState(createDefaultRightDockState(), {
      paneId: "explorer-pane",
      kind: "explorer",
    });
    expect(
      resolveVisibleDockSidechatThreadIds({
        dockRendered: true,
        dockStateByThreadId: { [hostThreadId]: explorerOnly },
        hostThreadIds: [hostThreadId],
      }),
    ).toEqual([]);
    const inactiveSidechat = openPaneInState(dockWithSidechat(true), {
      paneId: "explorer-pane",
      kind: "explorer",
    });
    expect(
      resolveVisibleDockSidechatThreadIds({
        dockRendered: true,
        dockStateByThreadId: { [hostThreadId]: inactiveSidechat },
        hostThreadIds: [hostThreadId],
      }),
    ).toEqual([]);
  });

  it("deduplicates against host threads and across hosts", () => {
    const selfEmbedding = openPaneInState(createDefaultRightDockState(), {
      paneId: "side-pane",
      kind: "sidechat",
      threadId: hostThreadId,
    });
    expect(
      resolveVisibleDockSidechatThreadIds({
        dockRendered: true,
        dockStateByThreadId: { [hostThreadId]: selfEmbedding },
        hostThreadIds: [hostThreadId],
      }),
    ).toEqual([]);

    const otherHostThreadId = ThreadId.makeUnsafe("other-host");
    expect(
      resolveVisibleDockSidechatThreadIds({
        dockRendered: true,
        dockStateByThreadId: {
          [hostThreadId]: dockWithSidechat(true),
          [otherHostThreadId]: dockWithSidechat(true),
        },
        hostThreadIds: [hostThreadId, otherHostThreadId],
      }),
    ).toEqual([sidechatThreadId]);
  });
});

describe("empty launcher state", () => {
  it("opens the dock without creating a pane", () => {
    expect(setDockOpenInState(createDefaultRightDockState(), true)).toEqual({
      open: true,
      panes: [],
      activePaneId: null,
    });
  });

  it("keeps a remaining pane open and collapses the dock after the final close", () => {
    const browser = openPaneInState(createDefaultRightDockState(), {
      paneId: "browser-1",
      kind: "browser",
    });
    const both = openPaneInState(browser, { paneId: "device-1", kind: "device" });
    const remaining = closePaneInState(both, "device-1");

    expect(remaining).toEqual(browser);
    expect(closePaneInState(remaining, "browser-1")).toEqual(createDefaultRightDockState());
  });

  it("shows the launcher when background cleanup removes the final pane", () => {
    const open = openPaneInState(createDefaultRightDockState(), {
      paneId: "terminal-1",
      kind: "terminal",
    });

    expect(removePaneFromState(open, "terminal-1")).toEqual(
      setDockOpenInState(createDefaultRightDockState(), true),
    );
  });
});

describe("file panes", () => {
  it("opens another file in a new tab instead of swapping the existing pane", () => {
    const first = openPaneInState(createDefaultRightDockState(), {
      paneId: "f1",
      kind: "file",
      filePath: "src/page.tsx",
    });
    const second = openPaneInState(first, {
      paneId: "f2",
      kind: "file",
      filePath: "README.md",
    });
    expect(second.panes).toHaveLength(2);
    expect(second.panes[0]?.filePath).toBe("src/page.tsx");
    expect(second.panes[1]?.filePath).toBe("README.md");
    expect(second.activePaneId).toBe("f2");
  });

  it("focuses the existing tab when the same file is opened again", () => {
    const first = openPaneInState(createDefaultRightDockState(), {
      paneId: "f1",
      kind: "file",
      filePath: "src/page.tsx",
    });
    const second = openPaneInState(first, {
      paneId: "f2",
      kind: "file",
      filePath: "README.md",
    });
    const reopened = openPaneInState(second, {
      paneId: "f3",
      kind: "file",
      filePath: "src/page.tsx",
    });
    expect(reopened.panes).toHaveLength(2);
    expect(reopened.activePaneId).toBe("f1");
  });

  it("reuses an existing empty file pane on a bare open", () => {
    const first = openPaneInState(createDefaultRightDockState(), {
      paneId: "f1",
      kind: "file",
    });
    const reopened = openPaneInState({ ...first, open: false }, { paneId: "f2", kind: "file" });
    expect(reopened.open).toBe(true);
    expect(reopened.panes).toHaveLength(1);
    expect(reopened.activePaneId).toBe("f1");
  });

  it("adds a new empty tab on a bare open when every file pane is occupied", () => {
    const first = openPaneInState(createDefaultRightDockState(), {
      paneId: "f1",
      kind: "file",
      filePath: "src/page.tsx",
    });
    const second = openPaneInState(first, { paneId: "f2", kind: "file" });
    expect(second.panes).toHaveLength(2);
    expect(second.panes[1]?.filePath).toBeNull();
    expect(second.activePaneId).toBe("f2");
  });

  it("updates the file path through updatePaneInState", () => {
    const state = openPaneInState(createDefaultRightDockState(), {
      paneId: "f1",
      kind: "file",
      filePath: "src/page.tsx",
    });
    const updated = updatePaneInState(state, "f1", { filePath: "src/other.tsx" });
    expect(updated.panes[0]?.filePath).toBe("src/other.tsx");
    expect(updatePaneInState(updated, "f1", { filePath: "src/other.tsx" })).toBe(updated);
  });

  it("sanitizes persisted file panes, preserving the file path", () => {
    const state = sanitizeRightDockThreadState({
      open: true,
      activePaneId: "f1",
      panes: [
        {
          id: "f1",
          kind: "file",
          threadId: null,
          diffTurnId: null,
          diffFilePath: null,
          filePath: "src/page.tsx",
        },
      ],
    });
    expect(state.panes[0]?.kind).toBe("file");
    expect(state.panes[0]?.filePath).toBe("src/page.tsx");
  });
});

describe("movePaneInState", () => {
  it("moves a dragged tab into the slot of the tab it is dropped on", () => {
    const state = ["a.md", "b.md", "c.md"].reduce(
      (current, filePath) => openPaneInState(current, { paneId: filePath, kind: "file", filePath }),
      createDefaultRightDockState(),
    );
    const moved = movePaneInState(state, "a.md", "c.md");
    expect(moved.panes.map((pane) => pane.id)).toEqual(["b.md", "c.md", "a.md"]);
    expect(moved.activePaneId).toBe("c.md");
    expect(movePaneInState(state, "c.md", "a.md").panes.map((pane) => pane.id)).toEqual([
      "c.md",
      "a.md",
      "b.md",
    ]);
    expect(movePaneInState(state, "b.md", "b.md")).toBe(state);
    expect(movePaneInState(state, "b.md", "missing")).toBe(state);
  });
});

describe("sanitizeRightDockStateByThreadId", () => {
  it("sanitizes every thread entry and skips undefined values", () => {
    const result = sanitizeRightDockStateByThreadId({
      t1: {
        open: true,
        activePaneId: "x",
        panes: [{ id: "x", kind: "browser", threadId: null, diffTurnId: null, diffFilePath: null }],
      },
      t2: undefined,
    });
    expect(Object.keys(result)).toEqual(["t1"]);
    expect(result.t1?.panes).toHaveLength(1);
  });
});

describe("setSidechatPaneThreadInState", () => {
  const first = ThreadId.makeUnsafe("sidechat-first");
  const second = ThreadId.makeUnsafe("sidechat-second");

  it("adds the side chat pane without opening a closed dock", () => {
    const next = setSidechatPaneThreadInState(createDefaultRightDockState(), {
      paneId: "pane-1",
      threadId: first,
    });
    expect(next.open).toBe(false);
    expect(next.panes).toMatchObject([{ id: "pane-1", kind: "sidechat", threadId: first }]);
    expect(next.activePaneId).toBe("pane-1");
  });

  it("repoints the existing pane and keeps an open dock open", () => {
    const opened = setDockOpenInState(
      setSidechatPaneThreadInState(createDefaultRightDockState(), {
        paneId: "pane-1",
        threadId: first,
      }),
      true,
    );
    const next = setSidechatPaneThreadInState(opened, { paneId: "pane-2", threadId: second });
    expect(next.open).toBe(true);
    expect(next.panes).toMatchObject([{ id: "pane-1", threadId: second }]);
    expect(setSidechatPaneThreadInState(next, { paneId: "pane-3", threadId: second })).toBe(next);
  });

  it("removes the pane for null and leaves an open dock on its launcher", () => {
    const opened = setDockOpenInState(
      setSidechatPaneThreadInState(createDefaultRightDockState(), {
        paneId: "pane-1",
        threadId: first,
      }),
      true,
    );
    const next = setSidechatPaneThreadInState(opened, { paneId: "pane-2", threadId: null });
    expect(next).toMatchObject({ open: true, panes: [], activePaneId: null });
    const empty = createDefaultRightDockState();
    expect(setSidechatPaneThreadInState(empty, { paneId: "p", threadId: null })).toBe(empty);
  });
});

describe("terminal panes", () => {
  it("adds and activates a new tab on every open", () => {
    let state = createDefaultRightDockState();
    for (const paneId of ["terminal-a", "terminal-b", "terminal-c"]) {
      state = openPaneInState(state, { paneId, kind: "terminal" });
      expect(state.activePaneId).toBe(paneId);
    }
    expect(state.panes.map((pane) => pane.id)).toEqual(["terminal-a", "terminal-b", "terminal-c"]);
  });

  it("preserves every terminal tab and the selection when restoring the dock", () => {
    const state = sanitizeRightDockThreadState({
      open: true,
      activePaneId: "terminal-b",
      panes: ["terminal-a", "terminal-b", "terminal-c"].map((id) => ({ id, kind: "terminal" })),
    });
    expect(state.panes.map((pane) => pane.id)).toEqual(["terminal-a", "terminal-b", "terminal-c"]);
    expect(state.activePaneId).toBe("terminal-b");
  });
});

describe("toggleTerminalPaneInState", () => {
  it("adds a terminal pane and opens the dock when there is none", () => {
    const state = toggleTerminalPaneInState(
      openPaneInState(createDefaultRightDockState(), { paneId: "browser", kind: "browser" }),
      { paneId: "terminal-new" },
    );
    expect(state.open).toBe(true);
    expect(state.activePaneId).toBe("terminal-new");
    expect(state.panes.map((pane) => [pane.id, pane.kind])).toEqual([
      ["browser", "browser"],
      ["terminal-new", "terminal"],
    ]);
  });

  it("hides the dock and keeps every tab when a terminal is the visible pane", () => {
    const shown = openPaneInState(createDefaultRightDockState(), {
      paneId: "terminal-a",
      kind: "terminal",
    });
    const hidden = toggleTerminalPaneInState(shown, { paneId: "unused" });
    expect(hidden).toEqual({ ...shown, open: false });
  });

  it("shows the hidden active terminal instead of adding another", () => {
    let state = openPaneInState(createDefaultRightDockState(), {
      paneId: "terminal-a",
      kind: "terminal",
    });
    state = openPaneInState(state, { paneId: "terminal-b", kind: "terminal" });
    state = setDockOpenInState({ ...state, activePaneId: "terminal-a" }, false);
    const shown = toggleTerminalPaneInState(state, { paneId: "unused" });
    expect(shown.open).toBe(true);
    expect(shown.activePaneId).toBe("terminal-a");
    expect(shown.panes).toHaveLength(2);
  });

  it("switches from another pane to the newest terminal tab", () => {
    let state = openPaneInState(createDefaultRightDockState(), {
      paneId: "terminal-a",
      kind: "terminal",
    });
    state = openPaneInState(state, { paneId: "terminal-b", kind: "terminal" });
    state = openPaneInState(state, { paneId: "diff", kind: "diff" });
    const shown = toggleTerminalPaneInState(state, { paneId: "unused" });
    expect(shown.open).toBe(true);
    expect(shown.activePaneId).toBe("terminal-b");
    expect(shown.panes).toHaveLength(3);
  });
});

describe("swarm pane", () => {
  it("keeps one pane, shows the swarm opened last and restores it", () => {
    const first = openPaneInState(createDefaultRightDockState(), {
      paneId: "a",
      kind: "swarm",
      swarmId: "one",
    });
    const second = openPaneInState(first, { paneId: "b", kind: "swarm", swarmId: "two" });
    expect(second.panes.map((pane) => [pane.id, pane.swarmId])).toEqual([["a", "two"]]);
    expect(sanitizeRightDockThreadState(JSON.parse(JSON.stringify(second)))).toEqual(second);
  });
});
