import { ProjectId, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { LeafPane, Pane, SplitView } from "../../splitViewStore";
import { resolveSubagentOpenPlan, type SubagentOpenThreadInfo } from "./openSubagentThread.logic";

const project = ProjectId.makeUnsafe("project");
const parent = ThreadId.makeUnsafe("parent");
const childA = ThreadId.makeUnsafe("child-a");
const childB = ThreadId.makeUnsafe("child-b");
const other = ThreadId.makeUnsafe("other");
// Launched by child-a: a nested subagent of the same parent.
const grandchild = ThreadId.makeUnsafe("grandchild");

const threads: Record<string, SubagentOpenThreadInfo> = {
  parent: { parentThreadId: null, projectId: project },
  other: { parentThreadId: null, projectId: project },
  "child-a": { parentThreadId: parent, projectId: project },
  "child-b": { parentThreadId: parent, projectId: project },
  grandchild: { parentThreadId: parent, sourceThreadId: childA, projectId: project },
};
const readThread = (threadId: ThreadId) => threads[threadId] ?? null;

const leaf = (id: string, threadId: ThreadId | null): LeafPane => ({
  kind: "leaf",
  id,
  threadId,
  panel: {
    panel: null,
    diffTurnId: null,
    diffFilePath: null,
    hasOpenedPanel: false,
    lastOpenPanel: "diff",
  },
});

const splitView = (root: Pane): SplitView => ({
  id: "split",
  sourceThreadId: parent,
  ownerProjectId: project,
  root,
  focusedPaneId: "left",
  createdAt: "2026-11-12T00:00:00.000Z",
  updatedAt: "2026-11-12T00:00:00.000Z",
});

const horizontal = (first: Pane, second: Pane): Pane => ({
  kind: "split",
  id: "root",
  direction: "horizontal",
  first,
  second,
  ratio: 0.5,
});

describe("resolveSubagentOpenPlan", () => {
  it("opens a subagent in a split to the right of its full-width parent", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: childA,
        hostThreadId: parent,
        splitView: null,
        readThread,
      }),
    ).toEqual({
      kind: "create-split",
      sourceThreadId: parent,
      ownerProjectId: project,
      threadId: childA,
    });
  });

  it("puts the parent back on the left when opened from a full-width subagent", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: childB,
        hostThreadId: childA,
        splitView: null,
        readThread,
      }),
    ).toMatchObject({ kind: "create-split", sourceThreadId: parent, threadId: childB });
  });

  it("swaps the subagent pane instead of stacking another one", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: childB,
        hostThreadId: parent,
        splitView: splitView(horizontal(leaf("left", parent), leaf("right", childA))),
        readThread,
      }),
    ).toEqual({ kind: "replace-pane", splitViewId: "split", paneId: "right", threadId: childB });
  });

  it("uses the subagent pane itself when it asks to open a sibling", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: childB,
        hostThreadId: childA,
        splitView: splitView(horizontal(leaf("left", parent), leaf("right", childA))),
        readThread,
      }),
    ).toMatchObject({ kind: "replace-pane", paneId: "right" });
  });

  it("focuses a thread that is already on screen", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: parent,
        hostThreadId: childA,
        splitView: splitView(horizontal(leaf("left", parent), leaf("right", childA))),
        readThread,
      }),
    ).toEqual({ kind: "focus-pane", splitViewId: "split", paneId: "left", threadId: parent });
  });

  it("splits the host pane when the split has no subagent pane yet", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: childA,
        hostThreadId: parent,
        splitView: splitView({
          kind: "split",
          id: "root",
          direction: "vertical",
          first: leaf("left", parent),
          second: leaf("right", other),
          ratio: 0.5,
        }),
        readThread,
      }),
    ).toEqual({
      kind: "split-pane",
      splitViewId: "split",
      paneId: "left",
      direction: "horizontal",
      threadId: childA,
    });
  });

  it("opens the root chat's subagent in the pane beside it when no column is free", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: childA,
        hostThreadId: parent,
        splitView: splitView(horizontal(leaf("left", parent), leaf("right", other))),
        readThread,
      }),
    ).toEqual({ kind: "replace-pane", splitViewId: "split", paneId: "right", threadId: childA });
  });

  it("keeps the launcher and the two other chats when the adjacent column is split", () => {
    const adjacentColumn: Pane = {
      kind: "split",
      id: "adjacent",
      direction: "vertical",
      first: leaf("right-top", other),
      second: leaf("right-bottom", ThreadId.makeUnsafe("third")),
      ratio: 0.5,
    };

    expect(
      resolveSubagentOpenPlan({
        targetThreadId: childA,
        hostThreadId: parent,
        splitView: splitView(horizontal(leaf("left", parent), adjacentColumn)),
        readThread,
      }),
    ).toEqual({
      kind: "split-pane",
      splitViewId: "split",
      paneId: "left",
      direction: "vertical",
      threadId: childA,
    });
  });

  it("keeps a subagent on screen when it opens a subagent it launched", () => {
    // Opened full-width, the launcher goes on the left, not its own parent.
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: grandchild,
        hostThreadId: childA,
        splitView: null,
        readThread,
      }),
    ).toMatchObject({ kind: "create-split", sourceThreadId: childA, threadId: grandchild });
    // In the subagent slot, the launcher keeps its pane and shows its child under it.
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: grandchild,
        hostThreadId: childA,
        splitView: splitView(horizontal(leaf("left", parent), leaf("right", childA))),
        readThread,
      }),
    ).toEqual({
      kind: "split-pane",
      splitViewId: "split",
      paneId: "right",
      direction: "vertical",
      threadId: grandchild,
    });
    // Beside another subagent pane, that pane takes the child instead.
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: grandchild,
        hostThreadId: childA,
        splitView: splitView(horizontal(leaf("left", childA), leaf("right", childB))),
        readThread,
      }),
    ).toMatchObject({ kind: "replace-pane", paneId: "right", threadId: grandchild });
  });

  it("navigates normally to threads that are not subagents", () => {
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: parent,
        hostThreadId: childA,
        splitView: null,
        readThread,
      }),
    ).toEqual({ kind: "navigate", threadId: parent });
    expect(
      resolveSubagentOpenPlan({
        targetThreadId: ThreadId.makeUnsafe("unknown"),
        hostThreadId: parent,
        splitView: null,
        readThread,
      }),
    ).toEqual({ kind: "navigate", threadId: "unknown" });
  });
});

it("keeps the coordinator beside a linked worker without replacing unrelated panes", () => {
  const input = {
    hostThreadId: parent,
    targetThreadId: other,
    readThread,
    hubMemberIds: new Set([other, childB]),
  };
  expect(resolveSubagentOpenPlan({ ...input, splitView: null })).toMatchObject({
    kind: "create-split",
    sourceThreadId: parent,
    ownerProjectId: project,
  });
  expect(
    resolveSubagentOpenPlan({
      ...input,
      splitView: splitView(horizontal(leaf("left", parent), leaf("right", childB))),
    }),
  ).toMatchObject({ kind: "replace-pane", paneId: "right" });
  expect(
    resolveSubagentOpenPlan({
      ...input,
      splitView: splitView(horizontal(leaf("left", parent), leaf("right", childA))),
    }).kind,
  ).not.toBe("replace-pane");
});
