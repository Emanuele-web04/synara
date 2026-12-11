// FILE: MatesNoticeRow.tsx
// Purpose: SynMate's cards where a mate's activity shows in Synara's own transcript: the "From
//          <mate>" line in a chat a mate wrote to or stopped, and, when a mate's thread opens in the
//          normal thread view, its delegation, choice and report cards and the "Message from"
//          row; in a task thread a mate started, its Hub brief as "Message from <mate>" and the
//          brief as that mate's bubble (the delegation protocol never shows). They are the SynMate
//          page's own cards (thread/MatesCards.tsx, thread/HandoffLine.tsx), kit-scoped.
// Layer: SynMate UI (rendered by MessagesTimeline)
// Exports: MatesNoticeRow, MatesMessageFromRow, MatesHubBriefRow, isMatesDelegationMessageId,
//          useMatesSourceMate, hubWorkBriefFromPrompt

import { MATE_DELEGATION_MESSAGE_PREFIX, type Mate, type ThreadId } from "@synara/contracts";

import { mateByThreadId, delegationBrief } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import type { WorkLogMatesNotice } from "~/workLog";

import "./kit/holobot.css";
import "./thread/thread.css";
import { HandoffMessage } from "./thread/HandoffLine";
import { MessageFromRow, MatesCard } from "./thread/MatesCards";

export { hubWorkBriefFromPrompt } from "~/mates/mateThread.logic";

export const isMatesDelegationMessageId = (id: string) =>
  id.startsWith(MATE_DELEGATION_MESSAGE_PREFIX);

/** One SynMate card for a `mates.*` work-log entry (activity id in `entryId`). */
export function MatesNoticeRow({
  entryId,
  notice,
  threadId,
}: {
  readonly entryId: string;
  readonly notice: WorkLogMatesNotice;
  readonly threadId: ThreadId | null;
}) {
  return (
    <div className="hb mates-notice">
      <MatesCard entryId={entryId} notice={notice} threadId={threadId} />
    </div>
  );
}

/** Replaces a delegation's long prompt in the target mate's chat with who asked and the brief. */
export function MatesMessageFromRow({ messageId }: { readonly messageId: string }) {
  const delegationId = messageId.slice(MATE_DELEGATION_MESSAGE_PREFIX.length);
  const brief = useMatesStore((store) => delegationBrief(store.data.delegations, delegationId));
  if (brief === null) return null;
  return (
    <div className="hb mates-notice">
      <MessageFromRow delegationId={delegationId} brief={brief} />
    </div>
  );
}

/** The SynMate mate whose chat `threadId` is (a worker thread's source), or null: none on a host
 * without SynMate. */
export function useMatesSourceMate(threadId: ThreadId | null): Mate | null {
  return useMatesStore((store) => (threadId ? mateByThreadId(store.data, threadId) : null));
}

/** A mate's Hub delegation at the top of the task thread it started: "Message from <mate>" (it
 * opens the message as a card) and the brief as the mate's bubble, never the protocol text. */
export function MatesHubBriefRow({
  mate,
  brief,
  sentAt,
  threadId,
}: {
  readonly mate: Mate;
  readonly brief: string;
  readonly sentAt: string;
  readonly threadId: ThreadId | null;
}) {
  return (
    <div className="hb mates-notice">
      <HandoffMessage side="to" other={mate} brief={brief} sentAt={sentAt} threadId={threadId} />
    </div>
  );
}
