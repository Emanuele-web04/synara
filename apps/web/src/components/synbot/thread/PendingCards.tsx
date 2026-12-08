// FILE: PendingCards.tsx
// Purpose: What the bot's thread waits on the user for, as HoloBot's ask cards at its end: a
//          pending tool approval as a choice card answered through respondToThreadApproval, with
//          Synara's own approval panel's wording, Computer scopes, answers and parsed request
//          (the file, the command, the tool's parameters): Approve, Decline and "Always allow"
//          as three capsules ("Always allow" a menu of "for <bot>", on a command the bot's rules
//          can hold, and "this session"), Cancel turn as the ×, and "1/3" when more wait; and a
//          pending question (`ask_user`) as HoloBot's QuestionCard: a page per question,
//          lettered answers with their descriptions (one to pick, or several: "Choose all that
//          apply" then Next or Done), Back between pages, dots for where it is, × to skip them
//          all; Synara's composer answers in words instead. Both run on ChatView's own pending
//          interactions (its transcript slot input). A question's letters answer only while
//          its card has focus.
// Layer: SynBot thread UI
// Exports: ApprovalCard, QuestionCard

import type { ProviderApprovalDecision, ThreadId } from "@synara/contracts";
import { pendingRequestInstanceKey } from "@synara/shared/threadSummary";
import { useRef } from "react";

import { useTranslation } from "~/i18n";
import type { PendingApproval } from "~/session-logic";

import { CapsuleButton, IconButton } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { Menu } from "../kit/Menu";
import { letterKeysFor } from "./cardKeys";
import { ChoiceRows, InlineText, Pair, type ChoiceRow } from "./ChoiceParts";
import { useBotRuleAction } from "./useBotRuleOffer";
import type { ChatTranscriptSlotInput } from "../../chat/chatTranscriptSlot";
import {
  ApprovalDetail,
  approvalActionsFor,
  approvalPromptKey,
  parseApprovalDetail,
} from "../../chat/ComposerPendingApprovalPanel";

/** The row that makes the command the bot's rule, then approves it. */
const RULE_ROW_ID = "synbot-rule";
const APPROVE_ONCE_KEY = "chat:approvalActions_approveOnce";

export function ApprovalCard({
  approval,
  pendingCount,
  pending,
  threadId,
}: {
  readonly approval: PendingApproval;
  /** How many approvals wait (this one is the first). */
  readonly pendingCount: number;
  readonly pending: ChatTranscriptSlotInput;
  /** The bot thread it waits in (offers "Always allow for <bot>" on a command). */
  readonly threadId?: ThreadId;
}) {
  const { t } = useTranslation();
  const key = pendingRequestInstanceKey(approval.requestId, approval.lifecycleGeneration);
  const responding = pending.respondingRequestKeys.includes(key);
  // One answer per request attempt, also when a key and a click race.
  const sent = useRef<string | null>(null);
  const attempt = JSON.stringify([key, approval.responseAttemptKey ?? null]);
  const parsed = parseApprovalDetail(approval.detail);
  const toolName = approval.approvalScope ? null : (approval.toolName ?? parsed.tool);
  const rule = useBotRuleAction(threadId, approval, pending.onRespondToApproval);
  const rows: ChoiceRow[] = approvalActionsFor(approval).flatMap((action) => {
    const row: ChoiceRow = {
      id: action.decision,
      // Synara's "Approve once" reads as plain "Approve" next to "Always allow".
      label: t(action.labelKey === APPROVE_ONCE_KEY ? "synbot:approve" : action.labelKey),
      detail: t(
        action.decision === "acceptForSession"
          ? "synbot:alwaysAllowSessionDesc"
          : action.descriptionKey,
      ),
      primary: action.tone === "primary",
      danger: action.tone === "destructive",
    };
    return rule && action.decision === "accept"
      ? [row, { id: RULE_ROW_ID, label: rule.label, detail: rule.description }]
      : [row];
  });
  const respond = (row: ChoiceRow) => {
    if (responding || sent.current === attempt) return;
    sent.current = attempt;
    // The rule first: approving only once it is kept, so a refused rule leaves the card open.
    const answer =
      row.id === RULE_ROW_ID
        ? rule?.onSelect()
        : pending.onRespondToApproval(
            approval.requestId,
            row.id as ProviderApprovalDecision,
            approval.lifecycleGeneration,
            approval.requestKind,
          );
    void (answer ?? Promise.reject(new Error("No rule to keep."))).catch(() => {
      if (sent.current === attempt) sent.current = null;
    });
  };
  // The approval as three capsules: the answer, the refusal, and "Always allow" (a menu when
  // there is both the bot's rule and the session to pick from, a plain button for one). Cancel
  // turn is the ×.
  const main = rows.filter((row) => row.primary || row.danger);
  const always = rows.filter((row) => row.id === RULE_ROW_ID || row.id === "acceptForSession");
  const cancel = rows.find((row) => row.id === "cancel");
  const [onlyAlways] = always;
  return (
    <div className="choice">
      <div className="choice__head">
        <p className="choice__title">
          {t(approvalPromptKey(approval))}
          {toolName ? <span className="choice__tool">{toolName}</span> : null}
        </p>
        {pendingCount > 1 ? <span className="choice__count">1/{pendingCount}</span> : null}
        {cancel ? (
          <IconButton
            icon="close"
            kind="ghost"
            className="choice__close"
            label={cancel.label}
            disabled={responding}
            onClick={() => respond(cancel)}
          />
        ) : null}
      </div>
      <div className="choice__request">
        <ApprovalDetail
          parsed={parsed}
          {...(approval.permissionProfile ? { permissionProfile: approval.permissionProfile } : {})}
          {...(approval.toolName ? { toolName: approval.toolName } : {})}
          {...(approval.toolParamsDisplay ? { toolParamsDisplay: approval.toolParamsDisplay } : {})}
        />
      </div>
      <div className="choice__pair" role="group" aria-label={t("synbot:answers")}>
        {main.map((row) => (
          <CapsuleButton
            key={row.id}
            kind={row.primary ? "primary" : "danger"}
            disabled={responding}
            title={row.detail}
            onClick={() => respond(row)}
          >
            {row.label}
          </CapsuleButton>
        ))}
        {always.length > 1 ? (
          <Menu
            label={t("synbot:alwaysAllow")}
            place="below-start"
            items={always.map((row) => ({
              id: row.id,
              label: row.label,
              ...(row.detail ? { detail: row.detail } : {}),
              disabled: responding,
              onSelect: () => respond(row),
            }))}
            trigger={
              <CapsuleButton kind="normal" disabled={responding}>
                {t("synbot:alwaysAllow")}
                <Icon name="chevron-down" size="xs" />
              </CapsuleButton>
            }
          />
        ) : onlyAlways ? (
          <CapsuleButton
            kind="normal"
            disabled={responding}
            title={onlyAlways.detail}
            onClick={() => respond(onlyAlways)}
          >
            {onlyAlways.label}
          </CapsuleButton>
        ) : null}
      </div>
    </div>
  );
}

export function QuestionCard({
  pending,
}: {
  readonly pending: ChatTranscriptSlotInput["pendingUserInput"];
}) {
  const { t } = useTranslation();
  const { input, progress, question } = pending;
  if (!input || !progress || !question) return null;
  const sending = pending.isResponding;
  const count = input.questions.length;
  const page = progress.questionIndex;
  const paged = count > 1;
  const picked = new Set(progress.selectedOptionLabels);
  const choose = (row: ChoiceRow) => {
    if (sending) return;
    if (question.multiSelect) {
      pending.onToggleOption(question.id, row.id);
      return;
    }
    // One answer to pick: the click is the answer (and moves on).
    pending.onAdvance({ [question.id]: { selectedOptionLabels: [row.id] } });
  };
  const rows: ChoiceRow[] = question.options.map((option) => ({
    id: option.label,
    label: option.label,
    detail: option.description === option.label ? undefined : option.description,
    picked: picked.has(option.label),
  }));
  const skipAll = () => pending.onCancel();
  const onKeyDown = letterKeysFor(rows, !sending, choose);
  const head = (
    <div className="choice__head">
      <p className="choice__title">
        <InlineText text={question.question} />
      </p>
      <IconButton
        icon="close"
        kind="ghost"
        className="choice__close"
        label={t("synbot:skipQuestions")}
        disabled={sending}
        onClick={skipAll}
      />
    </div>
  );
  // One question with two short answers: the question and two buttons (an answer with its own
  // description keeps the lettered rows, where the description shows).
  const describes = rows.some((row) => row.detail);
  if (!paged && !question.multiSelect && question.options.length === 2 && !describes) {
    return (
      <>
        <div className="choice choice--pair" onKeyDown={onKeyDown}>
          {head}
          <Pair buttons={rows} disabled={sending} onPick={choose} />
        </div>
        <p className="choice__aside">{t("synbot:orAnswerInChat")}</p>
      </>
    );
  }
  const footer = paged || question.multiSelect;
  return (
    <>
      <div className="choice" onKeyDown={onKeyDown}>
        {head}
        {question.multiSelect ? <p className="choice__hint">{t("synbot:chooseAll")}</p> : null}
        <ChoiceRows rows={rows} open disabled={sending} label={question.question} onPick={choose} />
        {footer ? (
          <div className="choice__foot">
            {paged ? (
              <span
                className="choice__dots"
                aria-label={t("synbot:questionPage", { page: page + 1, count })}
              >
                {input.questions.map((entry, index) => (
                  <span
                    key={entry.id}
                    className="choice__dot"
                    data-on={index === page || undefined}
                  />
                ))}
              </span>
            ) : null}
            {page > 0 ? (
              <CapsuleButton kind="normal" disabled={sending} onClick={() => pending.onPrevious()}>
                {t("synbot:back")}
              </CapsuleButton>
            ) : null}
            {question.multiSelect || paged ? (
              <CapsuleButton
                kind="primary"
                className="min-w-20"
                disabled={sending || !progress.canAdvance}
                onClick={() => pending.onAdvance()}
              >
                {progress.isLastQuestion ? t("synbot:done") : t("synbot:next")}
              </CapsuleButton>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="choice__aside">{t("synbot:orAnswerInChat")}</p>
    </>
  );
}
