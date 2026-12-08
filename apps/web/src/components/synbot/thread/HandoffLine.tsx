// FILE: HandoffLine.tsx
// Purpose: A hand-off between two bots, in HoloBot's quiet style (thread/MessageFrom.tsx): a
//          centered muted line, "→ Asked [face] QA" in the asking bot's thread and "Message from
//          [face] SynBot" in the receiving bot's (the asking bot's face shows while it runs); its
//          only state word is how it ended badly ("· Failed", "· Stopped"), so a hand-off that
//          did not finish never reads like one that did. In the receiving bot's thread the brief
//          follows the line as that
//          bot's bubble. While the receiving bot waits for the user's Start, Not now and Start sit
//          under it (A / B answer them while it has focus). A click on the line opens the message
//          that was sent as a card in a popover: who, when, where it stands, the brief in full,
//          Open (the other bot's chat) and Stop while it runs. HandoffMessage is the same line,
//          bubble and card without a delegation (a bot's brief at the top of its task thread).
// Layer: SynBot thread UI
// Exports: HandoffLine, HandoffMessage, HandoffStart

import {
  BOT_DELEGATION_TERMINAL_STATES,
  type Bot,
  type BotCard,
  type ProjectId,
  type ThreadId,
} from "@synara/contracts";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import { handoffState, withinHandoffGrace } from "~/synbot/botThread.logic";
import { botById, delegationById } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import type { WorkLogSynbotNotice } from "~/workLog";

import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { BotFace, delegationMood } from "../BotFace";
import { CapsuleButton, type Tone } from "../kit/controls";
import type { MascotMood as Mood } from "../kit/Mascot";
import { useOpenBot } from "../synbotNav";
import { BotBubble } from "./BotBubble";
import { CARD_FACE, CardHead, StatusChip, useTimeAgo } from "./CardParts";
import { letterKeysFor } from "./cardKeys";
import { ChatText } from "./ChatText";
import { delegationStateKey, delegationTone } from "./stateWords";
import { useCardAnswer } from "./useCardAnswer";
import { useStopAction } from "./useStopAction";

/** The delegation's start card, answered under the line in the receiving bot's thread. */
export interface HandoffStart {
  readonly card: BotCard;
  readonly threadId: ThreadId | null;
  readonly resolution: WorkLogSynbotNotice["resolution"];
}

/** How often a line without its delegation checks whether its grace has run out. */
const GRACE_TICK_MS = 15_000;

export function HandoffLine({
  delegationId,
  fromBotId,
  toBotId,
  brief,
  createdAt,
  side,
  start,
  threadId = null,
}: {
  readonly delegationId: string;
  readonly fromBotId?: ProjectId | null;
  readonly toBotId?: ProjectId | null;
  /** What was asked; null when no brief is known (the internal prompt never shows). */
  readonly brief: string | null;
  /** When the hand-off was sent, for a delegation the snapshot no longer has. */
  readonly createdAt?: string | null;
  /** Whose thread it sits in: the asking bot's or the receiving bot's. */
  readonly side: "from" | "to";
  readonly start?: HandoffStart | null;
  /** The thread it is drawn in (links in the brief resolve against it). */
  readonly threadId?: ThreadId | null;
}) {
  const { t } = useTranslation();
  const data = useSynbotStore((store) => store.data);
  const snapshotReady = useSynbotStore((store) => store.status === "ready");
  const delegation = delegationById(data, delegationId);
  const from = botById(data, fromBotId ?? delegation?.fromBotId ?? null);
  const to = botById(data, toBotId ?? delegation?.toBotId ?? null);
  const startOpen = side === "to" && start != null && !start.resolution;
  const { pending, answered, answer } = useCardAnswer(
    startOpen ? start.card : null,
    start?.threadId ?? null,
  );
  // Only a hand-off sent moments ago and not yet in the snapshot needs the clock (its grace
  // after sending); an old one settles at once and never ticks.
  const [mountedAt] = useState(Date.now);
  const now = useNowMs(
    delegation === null && withinHandoffGrace(createdAt ?? null, mountedAt),
    GRACE_TICK_MS,
  );
  const state = handoffState({
    live: delegation?.state ?? null,
    startOpen,
    startAnswered: Boolean(start?.resolution),
    snapshotReady,
    createdAt: createdAt ?? null,
    nowMs: now,
  });
  const settled = state === "settled";
  const tone: Tone = settled ? "muted" : delegationTone(state);
  // Answered, the choice stands until the card's resolution reaches the thread.
  const word =
    startOpen && answered
      ? answered.label
      : settled
        ? (start?.resolution?.label ?? null)
        : t(delegationStateKey(state));
  const other = side === "from" ? to : from;
  // A hand-off that failed or was stopped says so on the line too; one that finished does not.
  const ended =
    state === "failed" || state === "cancelled"
      ? { tone: delegationTone(state), label: t(delegationStateKey(state)) }
      : null;
  // Not now first, Start (primary) last on the right; A / B too.
  const options = startOpen
    ? start.card.options.toSorted(
        (left, right) => Number(left.tone === "primary") - Number(right.tone === "primary"),
      )
    : [];
  const answerable = startOpen && answered === null;
  const onKeyDown = letterKeysFor(options, answerable && pending === null, (option) =>
    answer(option.id, option.label),
  );
  return (
    <HandoffMessage
      side={side}
      other={other}
      mood={side === "from" && !settled ? delegationMood(state) : "idle"}
      brief={brief}
      sentAt={delegation?.createdAt ?? createdAt ?? null}
      threadId={threadId}
      status={word ? { tone, label: word } : null}
      ended={ended}
      // Not now answers a hand-off still waiting for its Start in the receiving bot's thread.
      onStop={
        !settled && !BOT_DELEGATION_TERMINAL_STATES.has(state) && !startOpen
          ? () => readNativeApi()?.bots.cancelDelegation({ delegationId })
          : null
      }
      onKeyDown={answerable ? onKeyDown : undefined}
    >
      {answerable ? (
        <div className="handoff__answers" role="group" aria-label={t("synbot:answers")}>
          {options.map((option) => (
            <CapsuleButton
              key={option.id}
              kind={option.tone === "primary" ? "primary" : "normal"}
              small
              disabled={pending !== null}
              onClick={() => answer(option.id, option.label)}
            >
              {option.label}
            </CapsuleButton>
          ))}
        </div>
      ) : null}
    </HandoffMessage>
  );
}

/**
 * A message one bot sent another, as it reads in a thread: the quiet centered line ("→ Asked
 * [face] QA" on the asking side, "Message from [face] SynBot" on the receiving one) that opens
 * the message as a card, then (receiving side) the brief as the sender's bubble, then
 * `children` (a hand-off's Start / Not now). Also a bot's brief at the top of its task thread.
 */
export function HandoffMessage({
  side,
  other,
  mood = "idle",
  brief,
  sentAt,
  threadId,
  status = null,
  ended = null,
  onStop = null,
  onKeyDown,
  children,
}: {
  readonly side: "from" | "to";
  /** The bot on the other end: the one asked, or the sender. */
  readonly other: Bot | null;
  readonly mood?: Mood;
  readonly brief: string | null;
  readonly sentAt: string | null;
  readonly threadId: ThreadId | null;
  /** Where it stands, shown on the card. */
  readonly status?: { readonly tone: Tone; readonly label: string } | null;
  /** How it ended badly (Failed, Stopped), shown on the line after the bot's name. */
  readonly ended?: { readonly tone: Tone; readonly label: string } | null;
  /** Stop on the card while the work runs: returns the stop request. */
  readonly onStop?: (() => Promise<unknown> | undefined) | null;
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLDivElement>) => void) | undefined;
  readonly children?: ReactNode;
}) {
  const { t } = useTranslation();
  const name = other?.name ?? t("synbot:removedBot");
  const title =
    side === "from" ? t("synbot:askedBot", { name }) : t("synbot:messageFromBot", { name });
  return (
    <div className="handoff" onKeyDown={onKeyDown}>
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              className="from-line"
              title={t("synbot:openHandoffMessage")}
              aria-label={ended ? `${title}, ${ended.label}` : title}
            >
              {side === "from" ? <span aria-hidden>→</span> : null}
              <span>{side === "from" ? t("synbot:asked") : t("synbot:messageFrom")}</span>
              <BotFace bot={other} size="card" mood={mood} still={side === "to"} />
              <span className="from-line__name">{name}</span>
              {ended ? (
                <span className="from-line__ended" data-tone={ended.tone}>
                  <span aria-hidden>·</span>
                  {ended.label}
                </span>
              ) : null}
            </button>
          }
        />
        <PopoverPopup className="hb handoff-popup" side="bottom" align="center">
          <HandoffCard
            title={title}
            other={other}
            brief={brief}
            sentAt={sentAt}
            threadId={threadId}
            status={status}
            onStop={onStop}
          />
        </PopoverPopup>
      </Popover>
      {side === "to" && brief ? (
        <div className="row row--bot handoff__brief">
          <div className="bot bot--reply">
            <BotBubble text={brief} threadId={threadId} />
          </div>
        </div>
      ) : null}
      {children}
    </div>
  );
}

/** The message that was sent, as a card: the other bot and when, where it stands, the brief in
 * full, Stop while it runs and Open (that bot's chat). */
function HandoffCard({
  title,
  other,
  brief,
  sentAt,
  threadId,
  status,
  onStop,
}: {
  readonly title: string;
  readonly other: Bot | null;
  readonly brief: string | null;
  readonly sentAt: string | null;
  readonly threadId: ThreadId | null;
  readonly status: { readonly tone: Tone; readonly label: string } | null;
  readonly onStop: (() => Promise<unknown> | undefined) | null;
}) {
  const { t } = useTranslation();
  const openBot = useOpenBot();
  const { stopping, stop } = useStopAction();
  const when = useTimeAgo(sentAt);
  return (
    <article className="handoff-card">
      <CardHead
        faces={<BotFace bot={other} size={CARD_FACE} still />}
        title={title}
        sub={when}
        status={status ? <StatusChip tone={status.tone} label={status.label} /> : null}
      />
      <div className="handoff-card__brief">
        {brief ? (
          <ChatText text={brief} threadId={threadId} />
        ) : (
          <p className="handoff-card__none">{t("synbot:handoffNoBrief")}</p>
        )}
      </div>
      {other || onStop ? (
        <div className="handoff-card__foot">
          {onStop ? (
            <CapsuleButton kind="danger" small disabled={stopping} onClick={() => stop(onStop)}>
              {t("synbot:stop")}
            </CapsuleButton>
          ) : null}
          {other ? (
            <CapsuleButton kind="normal" small onClick={() => openBot(other)}>
              {t("synbot:openBot", { name: other.name })}
            </CapsuleButton>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
