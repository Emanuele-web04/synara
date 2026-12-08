// FILE: PendingCards.tsx
// Purpose: A question the bot's thread waits on the user for (`ask_user`), as HoloBot's
//          QuestionCard at its end: a page per question, lettered answers with their
//          descriptions (one to pick, or several: "Choose all that apply" then Next or Done),
//          Back between pages, dots for where it is, × to skip them all; Synara's composer
//          answers in words instead. It runs on ChatView's own pending interactions (its
//          transcript slot input). A question's letters answer only while its card has focus.
//          A pending approval is SynBot's one approval card (ApprovalCard.tsx).
// Layer: SynBot thread UI
// Exports: QuestionCard

import { useTranslation } from "~/i18n";

import { CapsuleButton, IconButton } from "../kit/controls";
import { letterKeysFor } from "./cardKeys";
import { ChoiceRows, InlineText, Pair, type ChoiceRow } from "./ChoiceParts";
import type { ChatTranscriptSlotInput } from "../../chat/chatTranscriptSlot";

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
