import type { ProjectId, ThreadId } from "@synara/contracts";

import { canSubdividePane, collectLeaves, findParentSplitNode } from "../../splitView.logic";
import type { PaneId, SplitDirection, SplitView, SplitViewId } from "../../splitViewStore";

export type SubagentOpenPlan =
  | { kind: "navigate"; threadId: ThreadId }
  | { kind: "focus-pane"; splitViewId: SplitViewId; paneId: PaneId; threadId: ThreadId }
  | { kind: "replace-pane"; splitViewId: SplitViewId; paneId: PaneId; threadId: ThreadId }
  | {
      kind: "split-pane";
      splitViewId: SplitViewId;
      paneId: PaneId;
      direction: SplitDirection;
      threadId: ThreadId;
    }
  | {
      kind: "create-split";
      sourceThreadId: ThreadId;
      ownerProjectId: ProjectId;
      threadId: ThreadId;
    };

export interface SubagentOpenThreadInfo {
  readonly parentThreadId: ThreadId | null;
  readonly sourceThreadId?: ThreadId | null;
  readonly projectId: ProjectId | null;
}

export function resolveSubagentOpenPlan(input: {
  targetThreadId: ThreadId;
  hostThreadId: ThreadId | null;
  splitView: SplitView | null;
  hubMemberIds?: ReadonlySet<ThreadId> | undefined;
  readThread: (threadId: ThreadId) => SubagentOpenThreadInfo | null;
}): SubagentOpenPlan {
  const { targetThreadId, hostThreadId, splitView, readThread } = input;
  const navigate: SubagentOpenPlan = { kind: "navigate", threadId: targetThreadId };
  const leaves = splitView ? collectLeaves(splitView.root) : [];
  const targetLeaf = leaves.find((leaf) => leaf.threadId === targetThreadId);
  if (splitView && targetLeaf) {
    return {
      kind: "focus-pane",
      splitViewId: splitView.id,
      paneId: targetLeaf.id,
      threadId: targetThreadId,
    };
  }

  const target = readThread(targetThreadId);
  const hubMember = input.hubMemberIds?.has(targetThreadId) === true;
  if (input.hubMemberIds && !hubMember) return navigate;
  if (!target || (!hubMember && !target.parentThreadId)) return navigate;
  const isDetail = (threadId: ThreadId | null) =>
    threadId !== null &&
    (input.hubMemberIds?.has(threadId) ?? Boolean(readThread(threadId)?.parentThreadId));
  const hostLaunchedTarget =
    hostThreadId !== null &&
    (hubMember || (target.sourceThreadId ?? target.parentThreadId) === hostThreadId);

  if (splitView) {
    const hostLeaf = leaves.find((leaf) => leaf.threadId === hostThreadId) ?? null;
    const subagentLeaf =
      (hostLeaf && !hostLaunchedTarget && isDetail(hostLeaf.threadId) ? hostLeaf : null) ??
      leaves.find((leaf) => leaf !== hostLeaf && isDetail(leaf.threadId)) ??
      null;
    if (subagentLeaf) {
      return {
        kind: "replace-pane",
        splitViewId: splitView.id,
        paneId: subagentLeaf.id,
        threadId: targetThreadId,
      };
    }
    if (!hostLeaf) return navigate;
    if (canSubdividePane(splitView.root, hostLeaf.id, "horizontal")) {
      return {
        kind: "split-pane",
        splitViewId: splitView.id,
        paneId: hostLeaf.id,
        direction: "horizontal",
        threadId: targetThreadId,
      };
    }
    const parentNode = findParentSplitNode(splitView.root, hostLeaf.id);
    const sibling = parentNode
      ? parentNode.first.id === hostLeaf.id
        ? parentNode.second
        : parentNode.first
      : null;
    if (
      hostLaunchedTarget &&
      (isDetail(hostLeaf.threadId) || sibling?.kind === "split") &&
      canSubdividePane(splitView.root, hostLeaf.id, "vertical")
    ) {
      return {
        kind: "split-pane",
        splitViewId: splitView.id,
        paneId: hostLeaf.id,
        direction: "vertical",
        threadId: targetThreadId,
      };
    }
    if (!hubMember && sibling?.kind === "leaf") {
      return {
        kind: "replace-pane",
        splitViewId: splitView.id,
        paneId: sibling.id,
        threadId: targetThreadId,
      };
    }
    return navigate;
  }

  const host = hostThreadId ? readThread(hostThreadId) : null;
  const sourceThreadId = hostLaunchedTarget ? hostThreadId : (host?.parentThreadId ?? hostThreadId);
  if (!sourceThreadId || sourceThreadId === targetThreadId) return navigate;
  const ownerProjectId = readThread(sourceThreadId)?.projectId ?? target.projectId;
  if (!ownerProjectId) return navigate;
  return { kind: "create-split", sourceThreadId, ownerProjectId, threadId: targetThreadId };
}
