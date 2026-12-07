// FILE: ResolvedInteractionRow.tsx
// Purpose: An approval or question the user already answered, kept in the bot's thread where
//          its card was as one muted line: "Answers sent · <question> → <picks>",
//          "Questions skipped", "Allowed: <command>", "Always allowed: …", "Declined: …",
//          "Cancelled: …", "Expired: …". Its chevron opens the card it was, read-only (the
//          request's detail; each question with its pick filled), in the shared disclosure
//          motion (reduced motion: no transition).
// Layer: SynBot thread UI
// Exports: ResolvedInteractionRow, resolvedSummary

import { Fragment, useState } from "react";

import { useTranslation } from "~/i18n";
import type { ResolvedInteraction } from "~/synbot/resolvedInteractions.logic";

import { Icon } from "../kit/Icon";
import { ChoiceRows, InlineText, type ChoiceRow } from "./ChoiceParts";
import {
  ApprovalDetail,
  approvalPromptKey,
  parseApprovalDetail,
} from "../../chat/ComposerPendingApprovalPanel";
import { DisclosureChevron } from "../../ui/DisclosureChevron";
import { DisclosureRegion } from "../../ui/DisclosureRegion";

type Translate = ReturnType<typeof useTranslation>["t"];
type ResolvedApproval = Extract<ResolvedInteraction, { kind: "approval" }>;
type ResolvedQuestion = Extract<ResolvedInteraction, { kind: "question" }>;

/** What an approval asked for, in a few words: its command, file or tool, else its prompt. */
function approvalSubject(t: Translate, entry: ResolvedApproval): string {
  const { approval } = entry;
  const parsed = parseApprovalDetail(approval.detail);
  return (
    parsed.command ??
    parsed.fileName ??
    approval.toolName ??
    parsed.tool ??
    parsed.fallback ??
    t(approvalPromptKey(approval))
  );
}

const APPROVAL_SUMMARY_KEY = {
  allowed: "synbot:resolvedAllowed",
  "always-allowed": "synbot:resolvedAlwaysAllowed",
  declined: "synbot:resolvedDeclined",
  cancelled: "synbot:resolvedCancelled",
  answered: "synbot:resolvedAnswered",
  expired: "synbot:resolvedExpired",
} as const satisfies Record<ResolvedApproval["outcome"], string>;

/** The collapsed line's words. */
export function resolvedSummary(t: Translate, entry: ResolvedInteraction): string {
  if (entry.kind === "approval") {
    return t(APPROVAL_SUMMARY_KEY[entry.outcome], { what: approvalSubject(t, entry) });
  }
  const first = entry.input.questions[0]?.question ?? "";
  if (entry.outcome === "expired") return t("synbot:resolvedQuestionExpired", { question: first });
  if (entry.outcome === "skipped") return t("synbot:resolvedSkipped");
  const pairs = entry.input.questions.flatMap((question, index) => {
    const picks = entry.answers[index] ?? [];
    return picks.length > 0
      ? [t("synbot:resolvedPair", { question: question.question, picks: picks.join(", ") })]
      : [];
  });
  return t("synbot:resolvedAnswers", { answers: pairs.join("; ") });
}

function ApprovalRecord({ entry }: { readonly entry: ResolvedApproval }) {
  const { t } = useTranslation();
  const { approval } = entry;
  const parsed = parseApprovalDetail(approval.detail);
  const toolName = approval.approvalScope ? null : (approval.toolName ?? parsed.tool);
  return (
    <div className="choice choice--done">
      <div className="choice__head">
        <p className="choice__title">
          {t(approvalPromptKey(approval))}
          {toolName ? <span className="choice__tool">{toolName}</span> : null}
        </p>
      </div>
      <div className="choice__request">
        <ApprovalDetail
          parsed={parsed}
          {...(approval.permissionProfile ? { permissionProfile: approval.permissionProfile } : {})}
          {...(approval.toolName ? { toolName: approval.toolName } : {})}
          {...(approval.toolParamsDisplay ? { toolParamsDisplay: approval.toolParamsDisplay } : {})}
        />
      </div>
    </div>
  );
}

const NO_PICK = () => {};

function QuestionRecord({ entry }: { readonly entry: ResolvedQuestion }) {
  return (
    <div className="choice choice--done">
      {entry.input.questions.map((question, index) => {
        const picks = entry.answers[index] ?? [];
        const labels = new Set(question.options.map((option) => option.label));
        const rows: ChoiceRow[] = question.options.map((option) => ({
          id: option.label,
          label: option.label,
          picked: picks.includes(option.label),
        }));
        // Words typed in the composer instead of a pick.
        const typed = [...new Set(picks.filter((pick) => !labels.has(pick)))];
        return (
          <Fragment key={question.id}>
            <div className="choice__head">
              <p className="choice__title">
                <InlineText text={question.question} />
              </p>
            </div>
            <ChoiceRows rows={rows} open={false} label={question.question} onPick={NO_PICK} />
            {typed.map((words) => (
              <p key={words} className="choice__chosen">
                <Icon name="check" size="sm" />
                {words}
              </p>
            ))}
          </Fragment>
        );
      })}
    </div>
  );
}

/** One answered ask on the bot's side of the thread: its line, and the card it was under it. */
export function ResolvedInteractionRow({
  interaction,
}: {
  readonly interaction: ResolvedInteraction;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // The card mounts on the first open (most records are never opened) and stays for the
  // close's motion.
  const [shown, setShown] = useState(false);
  const summary = resolvedSummary(t, interaction);
  return (
    <div className="row row--group row--bot">
      <div className="bot bot--card resolved">
        <button
          type="button"
          className="resolved__line"
          aria-expanded={open}
          title={summary}
          onClick={() => {
            setShown(true);
            setOpen((value) => !value);
          }}
        >
          <span className="resolved__text">
            <InlineText text={summary} />
          </span>
          <DisclosureChevron open={open} className="turn-fold__chevron" />
        </button>
        <DisclosureRegion open={open} contentClassName="resolved__card">
          {!shown ? null : interaction.kind === "approval" ? (
            <ApprovalRecord entry={interaction} />
          ) : (
            <QuestionRecord entry={interaction} />
          )}
        </DisclosureRegion>
      </div>
    </div>
  );
}
