// FILE: ApprovalTray.tsx
// Purpose: Over a mate chat's composer, the mate's task threads that wait on an approval (in
//          place of Synara's list of their approval panels): one opaque surface as wide as the
//          chat's column, "2 threads need you", then a row per thread with the mate's face, the
//          task's name and the step it waits on in plain words ("Checking git status · needs
//          your OK"), and Review, which opens the thread in the task pane, where SynMate's
//          approval card answers it. The thread open in the task pane is left out.
// Layer: SynMate thread UI
// Exports: ApprovalTray

import type { Mate, ThreadId } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { approvalCommand, approvalStepWords } from "~/mates/approvalCard.logic";
import { useMatesStore } from "~/mates/matesStore";

import { MateFace } from "../MateFace";
import { CapsuleButton } from "../kit/controls";
import { CARD_FACE } from "./CardParts";
import { parseApprovalDetail } from "../../chat/ComposerPendingApprovalPanel";
import {
  type HubPendingApprovalsProps,
  useHubPendingApprovalThreadIds,
  useThreadPendingApprovals,
} from "../../chat/group/HubPendingApprovals";

export function ApprovalTray({ mate, ...hub }: HubPendingApprovalsProps & { readonly mate: Mate }) {
  const { t } = useTranslation();
  const threadIds = useHubPendingApprovalThreadIds(hub);
  if (threadIds.length === 0) return null;
  return (
    <section
      className="approval-tray squircle"
      aria-label={t("mates:trayTitle", { count: threadIds.length })}
    >
      <p className="approval-tray__title">{t("mates:trayTitle", { count: threadIds.length })}</p>
      {threadIds.map((threadId, index) => (
        <TrayRow
          key={threadId}
          mate={mate}
          threadId={threadId}
          first={index === 0}
          onReview={() => hub.onOpenThread(threadId)}
        />
      ))}
    </section>
  );
}

/** A waiting thread: who, which task, which step, and Review (the first one in ink). */
function TrayRow({
  mate,
  threadId,
  first,
  onReview,
}: {
  readonly mate: Mate;
  readonly threadId: ThreadId;
  readonly first: boolean;
  readonly onReview: () => void;
}) {
  const { t } = useTranslation();
  const { thread, approvals } = useThreadPendingApprovals(threadId);
  const taskTitle = useMatesStore(
    (store) => store.data.tasks.find((entry) => entry.task.workerThreadId === threadId)?.task.title,
  );
  const approval = approvals?.[0] ?? null;
  const parsed = approval ? parseApprovalDetail(approval.detail) : null;
  const step =
    approval && parsed
      ? approvalStepWords(approval, approvalCommand(approval, parsed), parsed.fileName)
      : null;
  const title = taskTitle ?? thread?.title ?? t("mates:task");
  return (
    <div className="approval-tray__row" data-first={first || undefined}>
      <MateFace mate={mate} size={CARD_FACE} mood="waiting" />
      <span className="approval-tray__text">
        <span className="approval-tray__name">{title}</span>
        <span className="approval-tray__step">
          {step ? `${step} · ${t("mates:needsYourOk")}` : t("mates:needsYourOk")}
        </span>
      </span>
      <CapsuleButton kind={first ? "primary" : "normal"} compact onClick={onReview}>
        {t("mates:review")}
      </CapsuleButton>
    </div>
  );
}
