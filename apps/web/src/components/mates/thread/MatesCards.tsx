import {
  MateCard,
  type MateCardOutcome,
  MateControlNotice,
  MateDelegationNotice,
  type MateDraft,
  ProjectId,
  type ThreadId,
} from "@synara/contracts";
import { Option, Schema } from "effect";

import { useTranslation } from "~/i18n";
import { mateById, delegationById } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import type { WorkLogMatesNotice } from "~/workLog";

import { MateFace } from "../MateFace";
import { CapsuleButton, IconButton, StatusChip } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { useOpenMate } from "../matesNav";
import { LETTERS, letterKeysFor } from "./cardKeys";
import { ChoiceHead, ChoiceRows, InlineText, Pair, type ChoiceRow } from "./ChoiceParts";
import { useTimeAgo } from "./CardParts";
import { HandoffLine, type HandoffStart } from "./HandoffLine";
import { useCardAnswer } from "./useCardAnswer";

const decodeCard = Schema.decodeUnknownOption(MateCard);
const decodeDelegationNotice = Schema.decodeUnknownOption(MateDelegationNotice);
const decodeControlNotice = Schema.decodeUnknownOption(MateControlNotice);

function MateChoiceCard({
  card,
  threadId,
  resolution,
}: {
  readonly card: MateCard;
  readonly threadId: ThreadId | null;
  readonly resolution: WorkLogMatesNotice["resolution"];
}) {
  const { t } = useTranslation();
  const { pending, answered, answer } = useCardAnswer(card, threadId);
  const chosen = resolution ?? answered;
  const text = choiceCardText(card, t);
  const created = chosen ? createdDrafts(card, chosen.optionId) : [];
  if (created.length > 0) {
    return (
      <div className="mate-created-list">
        {created.map((draft) => (
          <MateCreatedCard key={draft.name} draft={draft} />
        ))}
      </div>
    );
  }
  const open = chosen === null && threadId !== null;
  const consent = isConsentCard(card);
  const close = consent ? undefined : card.options.find((option) => option.tone === "dismiss");
  const choices = consent
    ? card.options.toSorted(
        (left, right) => Number(left.tone === "primary") - Number(right.tone === "primary"),
      )
    : card.options.filter((option) => option.tone !== "dismiss");
  const rows: ChoiceRow[] = (open ? choices : card.options)
    .filter((option) => open || option.id === chosen?.optionId)
    .map((option) => {
      const place = choices.indexOf(option);
      return {
        id: option.id,
        label: text.labels.get(option.id) ?? option.label,
        danger: option.tone === "danger",
        primary: option.tone === "primary",
        picked: option.id === chosen?.optionId,
        letter: place >= 0 ? (LETTERS[place] ?? null) : null,
      };
    });
  const pick = (row: ChoiceRow) => answer(row.id, row.label);
  const pair = open && !close && choices.length === 2;
  const onKeyDown = letterKeysFor(rows, open && pending === null, pick);
  return (
    <div
      className={`squircle ${open ? (pair ? "choice choice--pair" : "choice") : "choice choice--done"}`}
      onKeyDown={open ? onKeyDown : undefined}
    >
      <ChoiceHead title={<InlineText text={text.title} />}>
        {close && open ? (
          <IconButton
            icon="close"
            kind="ghost"
            className="choice__close"
            label={text.labels.get(close.id) ?? close.label}
            disabled={pending !== null}
            onClick={() => answer(close.id, text.labels.get(close.id) ?? close.label)}
          />
        ) : null}
      </ChoiceHead>
      {card.body ? (
        <p className="choice__body">
          <InlineText text={card.body} />
        </p>
      ) : null}
      {pair ? (
        <Pair buttons={rows} disabled={pending !== null} onPick={pick} />
      ) : rows.length > 0 ? (
        <ChoiceRows rows={rows} open={open} disabled={pending !== null} onPick={pick} />
      ) : null}
      {chosen?.outcome ? (
        <p className="choice__note">{outcomeText(card, chosen.outcome, t)}</p>
      ) : null}
    </div>
  );
}

type Translate = ReturnType<typeof useTranslation>["t"];

function isConsentCard(card: MateCard): boolean {
  return card.kind === "ship-pr" && card.task !== undefined;
}

function choiceCardText(card: MateCard, t: Translate) {
  const task = card.kind === "ship-pr" ? card.task : undefined;
  if (task) {
    return {
      title: task.projectName
        ? t("mates:shipCard_titleInProject", { branch: task.branch, project: task.projectName })
        : t("mates:shipCard_title", { branch: task.branch }),
      labels: new Map([
        ["ship", t("mates:shipCard_yes")],
        ["not-now", t("mates:shipCard_notNow")],
      ]),
    };
  }
  const pr = card.kind === "merge-pr" ? card.pullRequest : undefined;
  if (!pr) return { title: card.title, labels: new Map<string, string>() };
  return {
    title: t("mates:mergeCard_title", { number: pr.number, base: pr.baseBranch }),
    labels: new Map([
      ["merge", t("mates:mergeCard_merge")],
      ["not-now", t("mates:mergeCard_notNow")],
    ]),
  };
}

function outcomeText(card: MateCard, outcome: MateCardOutcome, t: Translate) {
  switch (outcome.kind) {
    case "merged":
      return t("mates:mergeCard_merged", { base: card.pullRequest?.baseBranch ?? "" });
    case "enqueued":
      return t("mates:mergeCard_enqueued");
    case "refused":
      return outcome.message
        ? t("mates:mergeCard_refused", { reason: outcome.message })
        : t("mates:mergeCard_refusedNoReason");
  }
}

export function createdDrafts(card: MateCard, optionId: string): readonly MateDraft[] {
  if (card.kind !== "mate-proposal" && card.kind !== "mate-suggestions") return [];
  const drafts = card.drafts ?? [];
  if (optionId === "create:all") return drafts;
  if (!optionId.startsWith("create:")) return [];
  const draft = drafts[Number(optionId.slice("create:".length))];
  return draft ? [draft] : [];
}

function MateCreatedCard({ draft }: { readonly draft: MateDraft }) {
  const { t } = useTranslation();
  const openMate = useOpenMate();
  const mate = useMatesStore(
    (store) => store.data.mates.findLast((candidate) => candidate.name === draft.name) ?? null,
  );
  const when = useTimeAgo(mate?.createdAt ?? null);
  const face =
    mate ??
    (draft.mascot
      ? { id: ProjectId.makeUnsafe(draft.name), kind: "mate" as const, mascot: draft.mascot }
      : null);
  return (
    <article className="squircle choice mate-created">
      <div className="mate-created__head">
        <MateFace mate={face} size={CREATED_FACE} still />
        <span className="mate-created__text">
          <span className="mate-created__title">
            {t("mates:mateCreated", { name: mate?.name ?? draft.name })}
          </span>
          {draft.role ? <span className="mate-created__role">{draft.role}</span> : null}
        </span>
        <StatusChip tone="good" label={t("mates:mateCreatedChip")} />
      </div>
      <div className="mate-created__foot">
        <span className="mate-created__when">
          {when ? t("mates:mateAddedWhen", { when }) : t("mates:mateAdded")}
        </span>
        {mate ? (
          <CapsuleButton kind="normal" small onClick={() => openMate(mate)}>
            {t("mates:open")}
            <Icon name="arrow-right" size="xs" />
          </CapsuleButton>
        ) : null}
      </div>
    </article>
  );
}

const CREATED_FACE = 28;

export function MessageFromRow({
  delegationId,
  brief,
  createdAt,
  start,
  threadId = null,
}: {
  readonly delegationId: string;
  readonly brief: string | null;
  readonly createdAt?: string | null;
  readonly start?: HandoffStart | null;
  readonly threadId?: ThreadId | null;
}) {
  return (
    <HandoffLine
      delegationId={delegationId}
      brief={brief}
      createdAt={createdAt ?? null}
      side="to"
      start={start ?? null}
      threadId={threadId}
    />
  );
}

function StartLine({
  card,
  delegationId,
  threadId,
  resolution,
}: {
  readonly card: MateCard;
  readonly delegationId: string;
  readonly threadId: ThreadId | null;
  readonly resolution: WorkLogMatesNotice["resolution"];
}) {
  const brief = useMatesStore(
    (store) => delegationById(store.data, delegationId)?.brief ?? card.body ?? card.title,
  );
  return (
    <HandoffLine
      delegationId={delegationId}
      toMateId={card.mateId}
      brief={brief}
      createdAt={card.createdAt}
      side="to"
      start={{ card, threadId, resolution }}
      threadId={threadId}
    />
  );
}

export function delegationStartCard(notice: WorkLogMatesNotice): MateCard | null {
  if (notice.kind !== "mates.card") return null;
  const decoded = decodeCard(notice.payload);
  if (Option.isNone(decoded)) return null;
  const card = decoded.value;
  return card.kind === "delegation-start" && card.delegationId ? card : null;
}

export function ControlLine({ notice }: { readonly notice: MateControlNotice }) {
  const { t } = useTranslation();
  const mate = useMatesStore((store) => mateById(store.data, notice.mateId));
  return (
    <p className="system-line">
      <MateFace mate={mate} size="card" still />
      <span className="system-line__text">
        {notice.action === "interrupt"
          ? t("mates:controlInterrupted", { name: notice.mateName })
          : t("mates:controlMessage", { name: notice.mateName })}
      </span>
    </p>
  );
}

export function MatesCard({
  entryId,
  notice,
  threadId,
}: {
  readonly entryId: string;
  readonly notice: WorkLogMatesNotice;
  readonly threadId: ThreadId | null;
}) {
  switch (notice.kind) {
    case "mates.delegation": {
      if (entryId.endsWith(":to")) return null;
      const decoded = decodeDelegationNotice(notice.payload);
      return Option.isSome(decoded) ? (
        <HandoffLine
          delegationId={decoded.value.delegationId}
          fromMateId={decoded.value.fromMateId}
          toMateId={decoded.value.toMateId}
          brief={decoded.value.brief}
          createdAt={decoded.value.createdAt}
          side="from"
          threadId={threadId}
        />
      ) : null;
    }
    case "mates.card": {
      const decoded = decodeCard(notice.payload);
      if (Option.isNone(decoded)) return null;
      const card = decoded.value;
      if (card.kind === "delegation-start" && card.delegationId) {
        return (
          <StartLine
            card={card}
            delegationId={card.delegationId}
            threadId={threadId}
            resolution={notice.resolution}
          />
        );
      }
      return <MateChoiceCard card={card} threadId={threadId} resolution={notice.resolution} />;
    }
    case "mates.control": {
      const decoded = decodeControlNotice(notice.payload);
      return Option.isSome(decoded) ? <ControlLine notice={decoded.value} /> : null;
    }
    default:
      return null;
  }
}

export function isLineCard(notice: WorkLogMatesNotice): boolean {
  return (
    notice.kind === "mates.control" ||
    notice.kind === "mates.delegation" ||
    delegationStartCard(notice) !== null
  );
}
