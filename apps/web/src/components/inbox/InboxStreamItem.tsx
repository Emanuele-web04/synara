// FILE: InboxStreamItem.tsx
// Purpose: One event of the Inbox stream. Its status glyph sits on the stream's rail; its head
//          is the title, then one toned status word · where · when (beside the title where
//          there is room, under it on a phone), and its Open, Done and Snooze, shown on hover
//          or when selected. An item that waits on the user carries its work below the head:
//          an approval answered in place, the agent's update, or the question it asked.
// Layer: Inbox UI
// Exports: InboxStreamItem, InboxStreamApproval, StreamWord

import type { ApprovalRequestId, ProviderApprovalDecision, ThreadId } from "@synara/contracts";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { useRef, type ComponentProps, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { SOFT_SURFACE_FILL_CLASS_NAME } from "~/surfaceStyles";
import {
  ApprovalDetail,
  approvalActionsFor,
  parseApprovalDetail,
} from "../chat/ComposerPendingApprovalPanel";
import {
  useThreadApprovalResponder,
  useThreadPendingApprovals,
} from "../chat/group/HubPendingApprovals";
import { PullRequestMetaLine } from "../pullRequest/PullRequestMetaLine";
import { TASK_META_TONE_CLASS } from "../tasks/TaskCardPrimitives";
import type { TaskMetaTone } from "../tasks/tasks.logic";

// The chat's "Approve once" reads as plain "Approve" here, as on SynMate's card.
const APPROVE_ONCE_KEY = "chat:approvalActions_approveOnce";

function answerRank(action: { tone: string; decision: ProviderApprovalDecision }): number {
  return action.tone === "primary" ? 0 : action.decision === "decline" ? 1 : 2;
}

/** The item's one status word, in the Tasks list's tones. */
export interface StreamWord {
  readonly text: string;
  readonly tone: TaskMetaTone;
  /** Work in progress shimmers, as on a Tasks row. */
  readonly live?: boolean | undefined;
}

export function InboxStreamItem({
  glyph,
  title,
  onOpenTitle,
  word,
  meta,
  actions,
  selected = false,
  last = false,
  children,
  className,
  onClick,
  ...props
}: Omit<ComponentProps<"li">, "title"> & {
  glyph: ReactNode;
  title: string;
  /** The title is the item's own control: it opens the thread, task or page. */
  onOpenTitle: () => void;
  word?: StreamWord | null | undefined;
  /** Quiet segments after the word (where, when), dot-separated. */
  meta?: ReactNode;
  /** Icon buttons, shown on hover, on keyboard focus and when the item is selected. */
  actions?: ReactNode;
  selected?: boolean | undefined;
  /** The last item draws no rail below its glyph. */
  last?: boolean | undefined;
  /** The item's work; an item without it is a one-line row. */
  children?: ReactNode;
}) {
  const heavy = children != null && children !== false;
  return (
    <li
      tabIndex={-1}
      data-selected={selected || undefined}
      className={cn(
        "group/item flex min-w-0 scroll-mt-6 gap-3 rounded-xl px-3 outline-hidden transition-colors",
        selected ? SOFT_SURFACE_FILL_CLASS_NAME : !heavy && "hover:bg-foreground/2",
        className,
      )}
      {...props}
      onClick={(event) => {
        // The item's own controls (its title, answers, links, Open, Done, Snooze) act alone.
        if (event.target instanceof Element && event.target.closest("button, a")) return;
        onClick?.(event);
      }}
    >
      <div aria-hidden className="flex w-4 shrink-0 flex-col items-center">
        <span className="flex h-10 items-center">{glyph}</span>
        {last ? null : <span className="w-px flex-1 bg-[var(--color-border)]" />}
      </div>
      <div className={cn("flex min-w-0 flex-1 flex-col", heavy && "pb-5")}>
        <div className="flex min-w-0 items-start gap-3 py-2.5">
          {/* An item with work reads its title whole, meta under it; a row keeps one line
              where there is room. */}
          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col gap-0.5",
              !heavy && "@xl:flex-row @xl:items-baseline @xl:gap-4",
            )}
          >
            <button
              type="button"
              onClick={onOpenTitle}
              className={cn(
                "min-w-0 shrink rounded-sm text-left text-ui-lg leading-5 font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
                heavy ? "line-clamp-2" : "truncate",
              )}
            >
              {title}
            </button>
            <PullRequestMetaLine
              className={cn(
                "text-ui-sm text-muted-foreground",
                !heavy && "@xl:ml-auto @xl:shrink-[4]",
              )}
            >
              {word ? (
                <span
                  key="word"
                  className={cn(
                    "shrink-0",
                    TASK_META_TONE_CLASS[word.tone],
                    word.live && "shimmer",
                  )}
                >
                  {word.text}
                </span>
              ) : null}
              {meta}
            </PullRequestMetaLine>
          </div>
          {actions ? (
            <div
              className={cn(
                "-my-0.5 flex shrink-0 items-center justify-end gap-0.5 text-muted-foreground transition-opacity sm:w-19",
                selected
                  ? "opacity-100"
                  : "opacity-0 group-focus-within/item:opacity-100 group-hover/item:opacity-100 max-sm:hidden",
              )}
            >
              {actions}
            </div>
          ) : null}
        </div>
        {heavy ? <div className="flex min-w-0 flex-col gap-3">{children}</div> : null}
      </div>
    </li>
  );
}

/** A pending approval answered in place: what it asks to run, then Approve, Decline and
 *  Always allow (Synara's own answers for the request). Cancel turn stays in the chat. */
export function InboxStreamApproval({
  threadId,
  onAnswered,
}: {
  threadId: ThreadId;
  onAnswered: (decision: ProviderApprovalDecision) => void;
}) {
  const { t } = useTranslation();
  const { thread, approvals } = useThreadPendingApprovals(threadId);
  const { responding, respond } = useThreadApprovalResponder(thread);
  // One answer per request attempt: a key and a click can race.
  const sentRef = useRef<string | null>(null);
  const approval = approvals?.[0];
  if (!approval) {
    return <p className="text-ui-sm text-muted-foreground">{t("workspace:loadingApproval")}</p>;
  }
  const attempt = JSON.stringify([
    pendingRequestInstanceKey(approval.requestId, approval.lifecycleGeneration),
    approval.responseAttemptKey ?? null,
  ]);
  const answer = (requestId: ApprovalRequestId, decision: ProviderApprovalDecision) => {
    if (responding || sentRef.current === attempt) return;
    sentRef.current = attempt;
    // A failed answer toasts and rethrows; the request is answerable again.
    void respond(requestId, decision, approval.lifecycleGeneration, approval.requestKind).then(
      () => onAnswered(decision),
      () => {
        if (sentRef.current === attempt) sentRef.current = null;
      },
    );
  };
  // Approve, Decline, then the quieter answers; Cancel turn stays in the chat.
  const actions = approvalActionsFor(approval)
    .filter((action) => action.decision !== "cancel")
    .toSorted((left, right) => answerRank(left) - answerRank(right));
  return (
    <div data-inbox-approval className="flex min-w-0 flex-col gap-3">
      <ApprovalDetail
        parsed={parseApprovalDetail(approval.detail)}
        {...(approval.permissionProfile ? { permissionProfile: approval.permissionProfile } : {})}
        {...(approval.toolName ? { toolName: approval.toolName } : {})}
        {...(approval.toolParamsDisplay ? { toolParamsDisplay: approval.toolParamsDisplay } : {})}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {actions.map((action) => (
          <Button
            key={action.decision}
            size="xs"
            variant={
              action.tone === "primary"
                ? "default"
                : action.decision === "decline"
                  ? "outline"
                  : "ghost"
            }
            data-approval-decision={action.decision}
            title={t(action.descriptionKey)}
            disabled={responding}
            onClick={() => answer(approval.requestId, action.decision)}
          >
            {t(action.labelKey === APPROVE_ONCE_KEY ? "mates:approve" : action.labelKey)}
          </Button>
        ))}
        {approvals.length > 1 ? (
          <span className="ml-1 text-ui-sm tabular-nums text-muted-foreground">
            1/{approvals.length}
          </span>
        ) : null}
      </div>
    </div>
  );
}
