// FILE: ApprovalCard.tsx
// Purpose: SynMate's one approval card, wherever a request waits on the user: at the end of a
//          mate's chat (`chat`), inside a task card that waits for it (`task`), and over the
//          composer of a task's own thread in the right pane (`panel`). It asks in plain words
//          ("Frontend QA wants to run:"), shows the command as a person would type it (its
//          shell wrapper and working-directory noise gone; the raw line on hover), or Synara's
//          own approval detail for a file or a tool, then Approve, Decline (red words on a
//          neutral outline) and "Always allow ▾" (for the mate, as its rule, and for this
//          session) as capsules; "× Cancel turn" in its head, and "1/3" when more wait.
//          Answered (`answer`), it settles as HoloBot's ChoiceCard does: dimmed, the question
//          and command kept, the answer given with a check ("✕ Declined" or "✕ Turn
//          cancelled" for a refusal).
// Layer: SynMate thread UI
// Exports: ApprovalCard, ApprovalPlace, ApprovalRespond

import type { ApprovalRequestId, ProviderApprovalDecision, ThreadId } from "@synara/contracts";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { useRef } from "react";

import { useTranslation } from "~/i18n";
import type { PendingApproval } from "~/session-logic";
import {
  approvalAnswerKey,
  approvalAskKey,
  approvalCommand,
  readableCommand,
} from "~/mates/approvalCard.logic";

import { CapsuleButton } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { Menu, type MenuEntry } from "../kit/Menu";
import { ChoiceHead } from "./ChoiceParts";
import { useMateRuleAction } from "./useMateRuleOffer";
import {
  ApprovalDetail,
  approvalActionsFor,
  approvalPromptKey,
  parseApprovalDetail,
} from "../../chat/ComposerPendingApprovalPanel";

/** Where the card shows: a mate's chat, inside a task card, a task thread's composer. */
export type ApprovalPlace = "chat" | "task" | "panel";

export type ApprovalRespond = (
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  lifecycleGeneration?: string,
  requestKind?: PendingApproval["requestKind"],
) => Promise<void>;

const APPROVE_ONCE_KEY = "chat:approvalActions_approveOnce";

export function ApprovalCard({
  approval,
  place,
  asker,
  pendingCount = 1,
  responding = false,
  onRespond,
  threadId,
  answer,
}: {
  readonly approval: PendingApproval;
  readonly place: ApprovalPlace;
  /** Who asks (the mate's name): "<asker> wants to run:". Without one, Synara's question. */
  readonly asker?: string | null | undefined;
  /** How many approvals wait (this one is the first). */
  readonly pendingCount?: number | undefined;
  /** An answer is on its way. */
  readonly responding?: boolean | undefined;
  /** Answers a waiting request; absent once it is answered. */
  readonly onRespond?: ApprovalRespond | undefined;
  /** The thread it waits in (offers "Always allow ▾ For <mate>" on a command). */
  readonly threadId?: ThreadId | null | undefined;
  /** The answer it got: the card settles on it. */
  readonly answer?: ProviderApprovalDecision | null | undefined;
}) {
  const { t } = useTranslation();
  const parsed = parseApprovalDetail(approval.detail);
  const command = approvalCommand(approval, parsed);
  const askKey = approvalAskKey(approval);
  const question = askKey && asker ? t(askKey, { name: asker }) : t(approvalPromptKey(approval));
  // A command reads for itself; a tool's name says what the request is for.
  const toolName =
    approval.approvalScope || command ? null : (approval.toolName ?? parsed.tool ?? null);
  const answered = answer != null;
  const open = !answered && onRespond !== undefined;
  const answers = useApprovalAnswers(approval, responding, open ? onRespond : undefined, threadId);
  const cancel = open ? answers.actions.find((action) => action.decision === "cancel") : null;
  return (
    <div
      className={`choice approval approval--${place}${place === "chat" ? " squircle" : ""}${answered ? " choice--done" : ""}`}
      data-testid="mates-approval-card"
    >
      <ChoiceHead
        title={
          <>
            {question}
            {toolName ? <span className="choice__tool">{toolName}</span> : null}
            {open && pendingCount > 1 ? (
              <span className="choice__tool approval__count">1/{pendingCount}</span>
            ) : null}
          </>
        }
      >
        {cancel && place !== "task" ? (
          <CapsuleButton
            kind="ghost"
            small
            className="approval__cancel"
            title={t(cancel.descriptionKey)}
            disabled={responding}
            onClick={() => answers.respond("cancel")}
          >
            <Icon name="close" size="xs" />
            {t(cancel.labelKey)}
          </CapsuleButton>
        ) : null}
      </ChoiceHead>
      {command ? (
        <pre className="approval__command" title={command}>
          <code>{readableCommand(command)}</code>
        </pre>
      ) : (
        <div className="choice__request">
          <ApprovalDetail
            parsed={parsed}
            {...(approval.permissionProfile
              ? { permissionProfile: approval.permissionProfile }
              : {})}
            {...(approval.toolName ? { toolName: approval.toolName } : {})}
            {...(approval.toolParamsDisplay
              ? { toolParamsDisplay: approval.toolParamsDisplay }
              : {})}
          />
        </div>
      )}
      {answered ? (
        <p className="choice__chosen" data-refused={isRefusal(answer) ? "true" : undefined}>
          <Icon name={isRefusal(answer) ? "close" : "check"} size="xs" />
          {t(approvalAnswerKey(answer))}
        </p>
      ) : open ? (
        <ApprovalAnswers answers={answers} responding={responding} />
      ) : null}
    </div>
  );
}

/** A declined request or a cancelled turn settles with a cross, not a check. */
function isRefusal(answer: ProviderApprovalDecision): boolean {
  return answer === "decline" || answer === "cancel";
}

const NO_ANSWER: ApprovalRespond = () => Promise.reject(new Error("Already answered."));

/**
 * How a waiting request is answered: once per request attempt (a key and a click can race),
 * a failed send making it answerable again; "For <mate>" keeps the command as the mate's rule
 * first, so a refused rule leaves the card open. An answered card (no `onRespond`) offers
 * nothing.
 */
function useApprovalAnswers(
  approval: PendingApproval,
  responding: boolean,
  onRespond: ApprovalRespond | undefined,
  threadId: ThreadId | null | undefined,
) {
  const sent = useRef<string | null>(null);
  const key = pendingRequestInstanceKey(approval.requestId, approval.lifecycleGeneration);
  const attempt = JSON.stringify([key, approval.responseAttemptKey ?? null]);
  const send = onRespond ?? NO_ANSWER;
  const rule = useMateRuleAction(onRespond ? threadId : null, approval, send);
  const once = (answer: () => Promise<void>) => {
    if (!onRespond || responding || sent.current === attempt) return;
    sent.current = attempt;
    void answer().catch(() => {
      if (sent.current === attempt) sent.current = null;
    });
  };
  return {
    actions: approvalActionsFor(approval),
    rule,
    once,
    respond: (decision: ProviderApprovalDecision) =>
      once(() =>
        send(approval.requestId, decision, approval.lifecycleGeneration, approval.requestKind),
      ),
  };
}

/** Approve, Decline (red words on a neutral outline) and "Always allow ▾": one option set
 * everywhere, for the mate (its rule) and for this session, as the request offers them. */
function ApprovalAnswers({
  answers,
  responding,
}: {
  readonly answers: ReturnType<typeof useApprovalAnswers>;
  readonly responding: boolean;
}) {
  const { t } = useTranslation();
  const { actions, rule, once, respond } = answers;
  const approve = actions.find((action) => action.decision === "accept");
  const decline = actions.find((action) => action.decision === "decline");
  const session = actions.find((action) => action.decision === "acceptForSession");
  const always: MenuEntry[] = [
    ...(rule
      ? [
          {
            id: "rule",
            label: t("mates:alwaysAllowForMate", { name: rule.mateName }),
            detail: rule.description,
            disabled: responding,
            onSelect: () => once(rule.onSelect),
          },
        ]
      : []),
    ...(session
      ? [
          {
            id: session.decision,
            label: t("mates:alwaysAllowForSession"),
            detail: t("mates:alwaysAllowSessionDesc"),
            disabled: responding,
            onSelect: () => respond("acceptForSession"),
          },
        ]
      : []),
  ];
  return (
    <div className="choice__pair approval__answers" role="group" aria-label={t("mates:answers")}>
      {approve ? (
        <CapsuleButton
          kind="primary"
          disabled={responding}
          title={t(approve.descriptionKey)}
          onClick={() => respond("accept")}
        >
          {t(approve.labelKey === APPROVE_ONCE_KEY ? "mates:approve" : approve.labelKey)}
        </CapsuleButton>
      ) : null}
      {decline ? (
        <CapsuleButton
          kind="danger"
          disabled={responding}
          title={t(decline.descriptionKey)}
          onClick={() => respond("decline")}
        >
          {t(decline.labelKey)}
        </CapsuleButton>
      ) : null}
      {always.length > 0 ? (
        <Menu
          label={t("mates:alwaysAllow")}
          place="below-start"
          items={always}
          trigger={
            <CapsuleButton kind="normal" disabled={responding}>
              {t("mates:alwaysAllow")}
              <Icon name="chevron-down" size="xs" />
            </CapsuleButton>
          }
        />
      ) : null}
    </div>
  );
}
