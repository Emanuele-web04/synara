// FILE: SynbotNoticeRow.tsx
// Purpose: SynBot's cards where a bot's activity shows in Synara's own transcript: the "From
//          <bot>" line in a chat a bot wrote to or stopped, and, when a bot's thread opens in the
//          normal thread view, its delegation, choice and report cards and the "Message from"
//          row; in a task thread a bot started, its Hub brief as "Message from <bot>" and the
//          brief as that bot's bubble (the delegation protocol never shows). They are the SynBot
//          page's own cards (thread/SynbotCards.tsx, thread/HandoffLine.tsx), kit-scoped.
// Layer: SynBot UI (rendered by MessagesTimeline)
// Exports: SynbotNoticeRow, SynbotMessageFromRow, SynbotHubBriefRow, isSynbotDelegationMessageId,
//          useSynbotSourceBot, hubWorkBriefFromPrompt

import { BOT_DELEGATION_MESSAGE_PREFIX, type Bot, type ThreadId } from "@synara/contracts";

import { botByThreadId, delegationBrief } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import type { WorkLogSynbotNotice } from "~/workLog";

import "./kit/holobot.css";
import "./thread/thread.css";
import { HandoffMessage } from "./thread/HandoffLine";
import { MessageFromRow, SynbotCard } from "./thread/SynbotCards";

export { hubWorkBriefFromPrompt } from "~/synbot/botThread.logic";

export const isSynbotDelegationMessageId = (id: string) =>
  id.startsWith(BOT_DELEGATION_MESSAGE_PREFIX);

/** One SynBot card for a `synbot.*` work-log entry (activity id in `entryId`). */
export function SynbotNoticeRow({
  entryId,
  notice,
  threadId,
}: {
  readonly entryId: string;
  readonly notice: WorkLogSynbotNotice;
  readonly threadId: ThreadId | null;
}) {
  return (
    <div className="hb synbot-notice">
      <SynbotCard entryId={entryId} notice={notice} threadId={threadId} />
    </div>
  );
}

/** Replaces a delegation's long prompt in the target bot's chat with who asked and the brief. */
export function SynbotMessageFromRow({ messageId }: { readonly messageId: string }) {
  const delegationId = messageId.slice(BOT_DELEGATION_MESSAGE_PREFIX.length);
  const brief = useSynbotStore((store) => delegationBrief(store.data.delegations, delegationId));
  if (brief === null) return null;
  return (
    <div className="hb synbot-notice">
      <MessageFromRow delegationId={delegationId} brief={brief} />
    </div>
  );
}

/** The SynBot bot whose chat `threadId` is (a worker thread's source), or null: none on a host
 * without SynBot. */
export function useSynbotSourceBot(threadId: ThreadId | null): Bot | null {
  return useSynbotStore((store) => (threadId ? botByThreadId(store.data, threadId) : null));
}

/** A bot's Hub delegation at the top of the task thread it started: "Message from <bot>" (it
 * opens the message as a card) and the brief as the bot's bubble, never the protocol text. */
export function SynbotHubBriefRow({
  bot,
  brief,
  sentAt,
  threadId,
}: {
  readonly bot: Bot;
  readonly brief: string;
  readonly sentAt: string;
  readonly threadId: ThreadId | null;
}) {
  return (
    <div className="hb synbot-notice">
      <HandoffMessage side="to" other={bot} brief={brief} sentAt={sentAt} threadId={threadId} />
    </div>
  );
}
