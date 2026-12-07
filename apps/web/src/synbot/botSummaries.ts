// FILE: botSummaries.ts
// Purpose: This computer's bots as another computer's SynBot sidebar lists them. A connected
//          computer runs in its own frame with its own SynBot store; the frame publishes these
//          in its workspace summary, so the controlling window lists every computer's bots
//          together (as the classic sidebar lists every computer's projects).
// Layer: SynBot hooks
// Exports: useFrameBotSummaries

import { useMemo } from "react";

import { SYNBOT_ON } from "~/betaFeatures";
import type { WorkspaceBotSummary } from "~/lib/hosts/workspaceFrame";
import { useStore } from "~/store";
import type { AppState } from "~/storeState";

import { latestBotPreview } from "./botPreview.logic";
import { isBotUnread, latestBotReplyAt } from "./botUnread.logic";
import { delegationBrief } from "./synbotState.logic";
import { useSynbotLiveSync, useSynbotStore } from "./synbotStore";

/** The bots to publish, or undefined while SynBot is off or not loaded. */
export function useFrameBotSummaries(): readonly WorkspaceBotSummary[] | undefined {
  useSynbotLiveSync();
  const status = useSynbotStore((store) => store.status);
  const data = useSynbotStore((store) => store.data);
  const messageIdsByThreadId = useStore((state) => state.messageIdsByThreadId);
  const messageByThreadId = useStore((state) => state.messageByThreadId);
  const threadTurnStateById = useStore((state) => state.threadTurnStateById);
  const sidebarThreadSummaryById = useStore((state) => state.sidebarThreadSummaryById);
  return useMemo(() => {
    if (!SYNBOT_ON || status !== "ready") return undefined;
    const state = {
      messageIdsByThreadId,
      messageByThreadId,
      threadTurnStateById,
      sidebarThreadSummaryById,
    } as AppState;
    const briefOf = (id: string) => delegationBrief(data.delegations, id);
    return data.bots.map((bot) => ({
      id: bot.id,
      kind: bot.kind,
      name: bot.name,
      role: bot.role,
      mascot: bot.mascot,
      pinned: bot.pinned,
      threadId: bot.threadId,
      status: bot.status,
      unread: data.messageState ? isBotUnread(bot, latestBotReplyAt(state, bot.threadId)) : false,
      preview: latestBotPreview(state, bot.threadId, briefOf)?.text ?? null,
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
