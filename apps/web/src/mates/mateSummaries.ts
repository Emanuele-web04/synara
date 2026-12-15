// FILE: mateSummaries.ts
// Purpose: This computer's mates as another computer's Mates sidebar lists them. A connected
//          computer runs in its own frame with its own SynMate store; the frame publishes these
//          in its workspace summary, so the controlling window lists every computer's mates
//          together (as the classic sidebar lists every computer's projects).
// Layer: SynMate hooks
// Exports: useFrameMateSummaries

import { useMemo } from "react";

import { MATES_ON } from "~/betaFeatures";
import type { WorkspaceMateSummary } from "~/lib/hosts/workspaceFrame";
import { useStore } from "~/store";
import type { AppState } from "~/storeState";

import { latestMateActivityAt, latestMatePreview } from "./matePreview.logic";
import { isMateUnread, latestMateReplyAt } from "./mateUnread.logic";
import { delegationBrief } from "./matesState.logic";
import { useMatesLiveSync, useMatesStore } from "./matesStore";

/** The mates to publish, or undefined while SynMate is off or not loaded. */
export function useFrameMateSummaries(): readonly WorkspaceMateSummary[] | undefined {
  useMatesLiveSync();
  const status = useMatesStore((store) => store.status);
  const data = useMatesStore((store) => store.data);
  const messageIdsByThreadId = useStore((state) => state.messageIdsByThreadId);
  const messageByThreadId = useStore((state) => state.messageByThreadId);
  const threadTurnStateById = useStore((state) => state.threadTurnStateById);
  const sidebarThreadSummaryById = useStore((state) => state.sidebarThreadSummaryById);
  return useMemo(() => {
    if (!MATES_ON || status !== "ready") return undefined;
    const state = {
      messageIdsByThreadId,
      messageByThreadId,
      threadTurnStateById,
      sidebarThreadSummaryById,
    } as AppState;
    const briefOf = (id: string) => delegationBrief(data.delegations, id);
    return data.mates.map((mate) => ({
      id: mate.id,
      kind: mate.kind,
      name: mate.name,
      role: mate.role,
      mascot: mate.mascot,
      pinned: mate.pinned,
      threadId: mate.threadId,
      status: mate.status,
      unread: data.messageState ? isMateUnread(mate, latestMateReplyAt(state, mate)) : false,
      preview: latestMatePreview(state, mate.threadId, briefOf)?.text ?? null,
      activityAt: latestMateActivityAt(state, mate, briefOf),
    }));
  }, [
    data,
    messageByThreadId,
    messageIdsByThreadId,
    sidebarThreadSummaryById,
    status,
    threadTurnStateById,
  ]);
}
