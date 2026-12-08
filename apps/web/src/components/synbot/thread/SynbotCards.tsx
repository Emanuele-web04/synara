// FILE: SynbotCards.tsx
// Purpose: SynBot's cards in a bot's thread: choice cards (suggestions, proposals, git init)
//          answered through bots.cardAction (a confirmed bot proposal settles into the bot it
//          created: its face, "<name> created", Created, Open); a hand-off as a quiet line in both bots' threads,
//          "→ Asked <bot>" and "Message from <bot>" (the brief under it as a bubble), that opens
//          the message sent as a card (HandoffLine; a hand-off's Start / Not now sits under it);
//          the report that stands in for the requester's wake-up message, as each asked bot's
//          reply bubble under its face and name; and the quiet "From
//          <bot>" line in a chat a bot wrote to. The same cards render in Synara's transcript
//          when a bot thread opens there (SynbotNoticeRow). A choice card's letters answer it
//          while it has focus.
// Layer: SynBot thread UI
// Exports: SynbotCard, MessageFromRow, delegationStartCard, isLineCard, createdDrafts

import {
  BotCard,
  BotControlNotice,
  BotDelegationNotice,
  BotReportNotice,
  type BotDraft,
  ProjectId,
  type ThreadId,
} from "@synara/contracts";
import { Option, Schema } from "effect";

import { useTranslation } from "~/i18n";
import { botById, delegationById } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import type { WorkLogSynbotNotice } from "~/workLog";

import { BotFace } from "../BotFace";
import { CapsuleButton, Chip, IconButton } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { useOpenBot } from "../synbotNav";
import { LETTERS, letterKeysFor } from "./cardKeys";
import { ChoiceRows, InlineText, Pair, type ChoiceRow } from "./ChoiceParts";
import { BotBubble } from "./BotBubble";
import { useTimeAgo } from "./CardParts";
import { HandoffLine, type HandoffStart } from "./HandoffLine";
import { useCardAnswer } from "./useCardAnswer";

const decodeCard = Schema.decodeUnknownOption(BotCard);
const decodeDelegationNotice = Schema.decodeUnknownOption(BotDelegationNotice);
const decodeReportNotice = Schema.decodeUnknownOption(BotReportNotice);
const decodeControlNotice = Schema.decodeUnknownOption(BotControlNotice);

// ── Choice cards ─────────────────────────────────────────────────────

function BotChoiceCard({
  card,
  threadId,
  resolution,
}: {
  readonly card: BotCard;
  readonly threadId: ThreadId | null;
  readonly resolution: WorkLogSynbotNotice["resolution"];
}) {
  const { pending, answered, answer } = useCardAnswer(card, threadId);
  const chosen = resolution ?? answered;
  const created = chosen ? createdDrafts(card, chosen.optionId) : [];
  if (created.length > 0) {
    // Confirmed, the proposal becomes what it made: one settled card per new bot.
    return (
      <div className="bot-created-list">
        {created.map((draft) => (
          <BotCreatedCard key={draft.name} draft={draft} />
        ))}
      </div>
    );
  }
  const open = chosen === null && threadId !== null;
  const close = card.options.find((option) => option.tone === "dismiss");
  const choices = card.options.filter((option) => option.tone !== "dismiss");
  const rows: ChoiceRow[] = (open ? choices : card.options)
    .filter((option) => open || option.id === chosen?.optionId)
    .map((option) => {
      // Answered, the pick keeps the letter it had (a dismiss had none: a check).
      const place = choices.indexOf(option);
      return {
        id: option.id,
        label: option.label,
        danger: option.tone === "danger",
        primary: option.tone === "primary",
        picked: option.id === chosen?.optionId,
        letter: place >= 0 ? (LETTERS[place] ?? null) : null,
      };
    });
  const pick = (row: ChoiceRow) => answer(row.id, row.label);
  // Two answers and no ×: two small buttons under the question (HoloBot's pair).
  const pair = open && !close && choices.length === 2;
  const onKeyDown = letterKeysFor(rows, open && pending === null, pick);
  return (
    <div
      className={open ? (pair ? "choice choice--pair" : "choice") : "choice choice--done"}
      onKeyDown={open ? onKeyDown : undefined}
    >
      <div className="choice__head">
        <p className="choice__title">
          <InlineText text={card.title} />
        </p>
        {close && open ? (
          <IconButton
            icon="close"
            kind="ghost"
            className="choice__close"
            label={close.label}
            disabled={pending !== null}
            onClick={() => answer(close.id, close.label)}
          />
        ) : null}
      </div>
      {card.body ? (
        <p className="choice__body">
          <InlineText text={card.body} />
        </p>
      ) : null}
      {pair ? (
        <Pair buttons={rows} disabled={pending !== null} onPick={pick} />
      ) : rows.length > 0 ? (
        // Answered, only the pick stays, its letter filled dark on the dimmed card.
        <ChoiceRows rows={rows} open={open} disabled={pending !== null} onPick={pick} />
      ) : null}
    </div>
  );
}

/**
 * The drafts a proposal's answer created: `create:<n>` one, `create:all` every one; none for any
 * other answer (or a card without drafts).
 */
export function createdDrafts(card: BotCard, optionId: string): readonly BotDraft[] {
  if (card.kind !== "bot-proposal" && card.kind !== "bot-suggestions") return [];
  const drafts = card.drafts ?? [];
  if (optionId === "create:all") return drafts;
  if (!optionId.startsWith("create:")) return [];
  const draft = drafts[Number(optionId.slice("create:".length))];
  return draft ? [draft] : [];
}

/** A confirmed proposal, settled: the new bot's face, "<name> created" and its role, a green
 * Created, then "Added to your bots · just now" and Open (its chat). Nothing left to answer. */
function BotCreatedCard({ draft }: { readonly draft: BotDraft }) {
  const { t } = useTranslation();
  const openBot = useOpenBot();
  // The bot the answer made (the newest of that name); the draft's look until it arrives.
  const bot = useSynbotStore(
    (store) => store.data.bots.findLast((candidate) => candidate.name === draft.name) ?? null,
  );
  const when = useTimeAgo(bot?.createdAt ?? null);
  const face =
    bot ??
    (draft.mascot
      ? { id: ProjectId.makeUnsafe(draft.name), kind: "bot" as const, mascot: draft.mascot }
      : null);
  return (
    <article className="choice bot-created">
      <div className="bot-created__head">
        <BotFace bot={face} size={CREATED_FACE} still />
        <span className="bot-created__text">
          <span className="bot-created__title">
            {t("synbot:botCreated", { name: bot?.name ?? draft.name })}
          </span>
          {draft.role ? <span className="bot-created__role">{draft.role}</span> : null}
        </span>
        <Chip tone="good" icon="check">
          {t("synbot:botCreatedChip")}
        </Chip>
      </div>
      <div className="bot-created__foot">
        <span className="bot-created__when">
          {when ? t("synbot:botAddedWhen", { when }) : t("synbot:botAdded")}
        </span>
        {bot ? (
          <CapsuleButton kind="normal" small onClick={() => openBot(bot)}>
            {t("synbot:openCreatedBot")}
            <Icon name="arrow-right" size="xs" />
          </CapsuleButton>
        ) : null}
      </div>
    </article>
  );
}

/** The new bot's face on its settled card. */
const CREATED_FACE = 28;

// ── Delegations ──────────────────────────────────────────────────────

/**
 * In the target's thread (and in Synara's transcript): the hand-off another bot sent, as its
 * "Message from" line. `start` is the delegation's start card when the thread shows it here
 * instead.
 */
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

/** A delegation's start card on its own (no hand-off message yet): the hand-off's line with
 * Start / Not now, its brief from the live delegation (the card's own text once the delegation
 * is gone). */
function StartLine({
  card,
  delegationId,
  threadId,
  resolution,
}: {
  readonly card: BotCard;
  readonly delegationId: string;
  readonly threadId: ThreadId | null;
  readonly resolution: WorkLogSynbotNotice["resolution"];
}) {
  const brief = useSynbotStore(
    (store) => delegationById(store.data, delegationId)?.brief ?? card.body ?? card.title,
  );
  return (
    <HandoffLine
      delegationId={delegationId}
      toBotId={card.botId}
      brief={brief}
      createdAt={card.createdAt}
      side="to"
      start={{ card, threadId, resolution }}
      threadId={threadId}
    />
  );
}

/** A `synbot.card` that is a delegation's Start / Not now, with the delegation it belongs to. */
export function delegationStartCard(notice: WorkLogSynbotNotice): BotCard | null {
  if (notice.kind !== "synbot.card") return null;
  const decoded = decodeCard(notice.payload);
  if (Option.isNone(decoded)) return null;
  const card = decoded.value;
  return card.kind === "delegation-start" && card.delegationId ? card : null;
}

// ── Reports ──────────────────────────────────────────────────────────

/** One hand-off's answer in a report: who did it and what it said back. */
interface ReportReply {
  readonly id: string;
  readonly toBotId: ProjectId;
  readonly resultSummary: string | null;
}

/**
 * The report that woke the requester, as HoloBot shows an answer: each bot that was asked
 * replies as a bubble under its face and name (its name opens its chat). Live delegations first;
 * the notice's own copy covers ones that left the snapshot. No state words: the asking line
 * ("→ Asked") and its card say where a hand-off stands.
 */
function ReportReplies({
  notice,
  threadId,
}: {
  readonly notice: BotReportNotice;
  readonly threadId: ThreadId | null;
}) {
  const { t } = useTranslation();
  const openBot = useOpenBot();
  const data = useSynbotStore((store) => store.data);
  const replies = notice.delegationIds.flatMap((id): ReportReply[] => {
    const live = delegationById(data, id);
    if (live) return [{ id, toBotId: live.toBotId, resultSummary: live.resultSummary }];
    const kept = notice.entries?.find((entry) => entry.delegationId === id);
    return kept ? [{ id, toBotId: kept.toBotId, resultSummary: kept.resultSummary }] : [];
  });
  return (
    <>
      {replies.map((reply) => {
        const bot = botById(data, reply.toBotId);
        return (
          <div key={reply.id} className="row row--group row--bot report-reply">
            <div className="bot">
              {bot ? (
                <button
                  type="button"
                  className="report-reply__who"
                  title={t("synbot:openBot", { name: bot.name })}
                  onClick={() => openBot(bot)}
                >
                  <BotFace bot={bot} size="card" still />
                  <span className="report-reply__name">{bot.name}</span>
                </button>
              ) : (
                <span className="report-reply__who">
                  <BotFace bot={null} size="card" still />
                  <span className="report-reply__name">{t("synbot:removedBot")}</span>
                </span>
              )}
              <div className="bot bot--reply">
                <BotBubble
                  text={reply.resultSummary?.trim() || t("synbot:reportNoReply")}
                  threadId={threadId}
                />
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}

// ── Control lines ────────────────────────────────────────────────────

/** "From <bot>" or "Stopped by <bot>" in a chat a bot wrote to or stopped. */
export function ControlLine({ notice }: { readonly notice: BotControlNotice }) {
  const { t } = useTranslation();
  const bot = useSynbotStore((store) => botById(store.data, notice.botId));
  return (
    <p className="system-line">
      <BotFace bot={bot} size="card" still />
      <span className="system-line__text">
        {notice.action === "interrupt"
          ? t("synbot:controlInterrupted", { name: notice.botName })
          : t("synbot:controlMessage", { name: notice.botName })}
      </span>
    </p>
  );
}

/** One SynBot card for a `synbot.*` work-log entry (activity id in `entryId`). */
export function SynbotCard({
  entryId,
  notice,
  threadId,
}: {
  readonly entryId: string;
  readonly notice: WorkLogSynbotNotice;
  readonly threadId: ThreadId | null;
}) {
  switch (notice.kind) {
    case "synbot.delegation": {
      // The target chat shows the delegation as its "Message from" row instead.
      if (entryId.endsWith(":to")) return null;
      const decoded = decodeDelegationNotice(notice.payload);
      return Option.isSome(decoded) ? (
        <HandoffLine
          delegationId={decoded.value.delegationId}
          fromBotId={decoded.value.fromBotId}
          toBotId={decoded.value.toBotId}
          brief={decoded.value.brief}
          createdAt={decoded.value.createdAt}
          side="from"
          threadId={threadId}
        />
      ) : null;
    }
    case "synbot.card": {
      const decoded = decodeCard(notice.payload);
      if (Option.isNone(decoded)) return null;
      const card = decoded.value;
      // A hand-off waiting for its Start reaches the receiving bot as this card alone: it is
      // drawn as that hand-off's line, with Start / Not now under it.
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
      return <BotChoiceCard card={card} threadId={threadId} resolution={notice.resolution} />;
    }
    case "synbot.report": {
      const decoded = decodeReportNotice(notice.payload);
      return Option.isSome(decoded) ? (
        <ReportReplies notice={decoded.value} threadId={threadId} />
      ) : null;
    }
    case "synbot.control": {
      const decoded = decodeControlNotice(notice.payload);
      return Option.isSome(decoded) ? <ControlLine notice={decoded.value} /> : null;
    }
    default:
      return null;
  }
}

/** Card kinds that are not a card in the bot's column but lay out their own rows: control
 * lines, hand-offs (a delegation, or its Start card on its own) and a report's reply bubbles. */
export function isLineCard(notice: WorkLogSynbotNotice): boolean {
  return (
    notice.kind === "synbot.control" ||
    notice.kind === "synbot.delegation" ||
    notice.kind === "synbot.report" ||
    delegationStartCard(notice) !== null
  );
}
