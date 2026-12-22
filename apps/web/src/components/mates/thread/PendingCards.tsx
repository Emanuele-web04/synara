import { useTranslation } from "~/i18n";

import { CapsuleButton, IconButton } from "../kit/controls";
import { letterKeysFor } from "./cardKeys";
import { ChoiceHead, ChoiceRows, InlineText, Pair, type ChoiceRow } from "./ChoiceParts";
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
    <ChoiceHead title={<InlineText text={question.question} />}>
      <IconButton
        icon="close"
        kind="ghost"
        className="choice__close"
        label={t("mates:skipQuestions")}
        disabled={sending}
        onClick={skipAll}
      />
    </ChoiceHead>
  );
  const describes = rows.some((row) => row.detail);
  if (!paged && !question.multiSelect && question.options.length === 2 && !describes) {
    return (
      <>
        <div className="squircle choice choice--pair" onKeyDown={onKeyDown}>
          {head}
          <Pair buttons={rows} disabled={sending} onPick={choose} />
        </div>
        <p className="choice__aside">{t("mates:orAnswerInChat")}</p>
      </>
    );
  }
  const footer = paged || question.multiSelect;
  return (
    <>
      <div className="squircle choice" onKeyDown={onKeyDown}>
        {head}
        {question.multiSelect ? <p className="choice__hint">{t("mates:chooseAll")}</p> : null}
        <ChoiceRows rows={rows} open disabled={sending} label={question.question} onPick={choose} />
        {footer ? (
          <div className="choice__foot">
            {paged ? (
              <span
                className="choice__dots"
                aria-label={t("mates:questionPage", { page: page + 1, count })}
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
                {t("mates:back")}
              </CapsuleButton>
            ) : null}
            {question.multiSelect || paged ? (
              <CapsuleButton
                kind="primary"
                className="min-w-20"
                disabled={sending || !progress.canAdvance}
                onClick={() => pending.onAdvance()}
              >
                {progress.isLastQuestion ? t("mates:done") : t("mates:next")}
              </CapsuleButton>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="choice__aside">{t("mates:orAnswerInChat")}</p>
    </>
  );
}
