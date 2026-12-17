import { MATE_DELEGATION_MESSAGE_PREFIX, type Mate, type ThreadId } from "@synara/contracts";

import { delegationBrief } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import type { WorkLogMatesNotice } from "~/workLog";

import "./kit/holobot.css";
import "./thread/thread.css";
import { HandoffMessage } from "./thread/HandoffLine";
import { MessageFromRow, MatesCard } from "./thread/MatesCards";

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
