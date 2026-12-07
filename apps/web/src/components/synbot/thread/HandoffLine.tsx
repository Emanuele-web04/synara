// FILE: HandoffLine.tsx
// Purpose: A hand-off between two bots, in HoloBot's quiet style (thread/MessageFrom.tsx): a
//          centered muted line, "Messaged [face] QA" in the asking bot's thread and "Message
//          from [face] SynBot" in the receiving bot's, with where it stands as one quiet word
//          (Working, Finished, Failed...). While the receiving bot waits for the user's Start,
//          Not now and Start sit under its line (A / B answer them while it has focus). A click
//          on the line opens the exchange over the thread: a floating capsule with both bots,
//          the brief the asking bot wrote (its bubble), the receiving bot's replies from its own
//          thread (the delegation's result once they are gone), Stop while it runs, and Close
//          chat (Esc closes it too).
// Layer: SynBot thread UI
// Exports: HandoffLine, HandoffStart

import {
  BOT_DELEGATION_TERMINAL_STATES,
  type Bot,
  type BotCard,
  type ProjectId,
  type ThreadId,
} from "@synara/contracts";
import { useMemo, useRef, useState } from "react";

import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import {
  exchangeReplies,
  handoffState,
  withinHandoffGrace,
  type HandoffState,
} from "~/synbot/botThread.logic";
import { botById, delegationById } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import type { WorkLogSynbotNotice } from "~/workLog";

import { Dialog as DialogRoot, DialogPopup } from "../../ui/dialog";
import { BotFace, delegationMood } from "../BotFace";
import { CapsuleButton, type Tone } from "../kit/controls";
import { useOpenBot } from "../synbotNav";
import { letterKeysFor } from "./cardKeys";
import { ChatText } from "./ChatText";
import { delegationStateKey, delegationTone } from "./stateWords";
import { Typing } from "./Typing";
import { useBotThread } from "./useBotThread";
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

const isRunning = (state: HandoffState) => state === "sent" || state === "working";

export function HandoffLine({
  delegationId,
  fromBotId,
  toBotId,
  brief,
  createdAt,
  side,
  start,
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
}) {
  const { t } = useTranslation();
  const data = useSynbotStore((store) => store.data);
  const snapshotReady = useSynbotStore((store) => store.status === "ready");
  const delegation = delegationById(data, delegationId);
  const from = botById(data, fromBotId ?? delegation?.fromBotId ?? null);
  const to = botById(data, toBotId ?? delegation?.toBotId ?? null);
  const [open, setOpen] = useState(false);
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
    <div className="handoff" onKeyDown={answerable ? onKeyDown : undefined}>
      <button
        type="button"
        className="from-line"
        title={t("synbot:openExchange")}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span>{side === "from" ? t("synbot:messaged") : t("synbot:messageFrom")}</span>
        <BotFace
          bot={other}
          size="card"
          mood={side === "from" && !settled ? delegationMood(state) : "idle"}
          still={side === "to"}
        />
        <span className="from-line__name">{other?.name ?? t("synbot:removedBot")}</span>
        {word ? (
          <span className="from-line__state" data-tone={tone}>
            {word}
          </span>
        ) : null}
      </button>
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
      <ExchangeOverlay
        open={open}
        onClose={() => setOpen(false)}
        delegationId={delegationId}
        from={from}
        to={to}
        brief={brief}
        result={delegation?.resultSummary ?? null}
        state={state}
        // Not now answers a hand-off still waiting for its Start in the receiving bot's thread.
        canStop={!settled && !BOT_DELEGATION_TERMINAL_STATES.has(state) && !startOpen}
      />
    </div>
  );
}

/** One bot of the exchange in its capsule: its face and name, which open its thread. */
function ExchangeBot({ bot, onOpen }: { readonly bot: Bot | null; readonly onOpen: () => void }) {
  const { t } = useTranslation();
  const openBot = useOpenBot();
  if (!bot) {
    return (
      <span className="exchange__bot">
        <BotFace bot={null} size="pill" />
        <span className="exchange__name">{t("synbot:removedBot")}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="exchange__bot"
      title={t("synbot:openBot", { name: bot.name })}
      onClick={() => {
        onOpen();
        openBot(bot);
      }}
    >
      <BotFace bot={bot} size="pill" still />
      <span className="exchange__name">{bot.name}</span>
    </button>
  );
}

/** The exchange over the thread: both bots in a floating capsule, what they said, its buttons. */
function ExchangeOverlay({
  open,
  onClose,
  delegationId,
  from,
  to,
  brief,
  result,
  state,
  canStop,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly delegationId: string;
  readonly from: Bot | null;
  readonly to: Bot | null;
  readonly brief: string | null;
  readonly result: string | null;
  readonly state: HandoffState;
  readonly canStop: boolean;
}) {
  const { t } = useTranslation();
  const { stopping, stop } = useStopAction();
  const closeButton = useRef<HTMLButtonElement>(null);
  const removed = t("synbot:removedBot");
  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup
        fullScreen
        showCloseButton={false}
        className="hb exchange motion-reduce:transition-none"
        backdropClassName="hb hb-dialog__scrim"
        initialFocus={closeButton}
        aria-label={t("synbot:exchangeLabel", {
          to: to?.name ?? removed,
          from: from?.name ?? removed,
        })}
      >
        <div className="thread-pane exchange__pane">
          <div className="exchange__head">
            <ExchangeBot bot={to} onOpen={onClose} />
            <svg
              className="exchange__swap"
              width="14"
              height="12"
              viewBox="0 0 14 12"
              fill="none"
              aria-hidden
            >
              <path d="M2 3.5h9.5M9 1l2.5 2.5L9 6" strokeWidth="1.3" strokeLinecap="round" />
              <path d="M12 8.5H2.5M5 6 2.5 8.5 5 11" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
            <ExchangeBot bot={from} onOpen={onClose} />
          </div>
          <div className="exchange__scroll">
            <div className="exchange__column">
              {to ? (
                <LiveExchange
                  delegationId={delegationId}
                  from={from}
                  to={to}
                  brief={brief}
                  result={result}
                  running={isRunning(state)}
                />
              ) : (
                <ExchangeTurns from={from} to={null} brief={brief} replies={null} result={result} />
              )}
            </div>
          </div>
          <div className="exchange__foot">
            {canStop ? (
              <CapsuleButton
                kind="danger"
                disabled={stopping}
                onClick={() => stop(() => readNativeApi()?.bots.cancelDelegation({ delegationId }))}
              >
                {t("synbot:stop")}
              </CapsuleButton>
            ) : null}
            <CapsuleButton ref={closeButton} kind="normal" onClick={onClose}>
              {t("synbot:closeChat")}
            </CapsuleButton>
          </div>
        </div>
      </DialogPopup>
    </DialogRoot>
  );
}

/** The exchange read from the receiving bot's own thread (subscribed while it shows). */
function LiveExchange({
  delegationId,
  from,
  to,
  brief,
  result,
  running,
}: {
  readonly delegationId: string;
  readonly from: Bot | null;
  readonly to: Bot;
  readonly brief: string | null;
  readonly result: string | null;
  readonly running: boolean;
}) {
  const { rows, answering, step, startedAt, threadId } = useBotThread(to);
  const replies = useMemo(() => exchangeReplies(rows, delegationId), [rows, delegationId]);
  return (
    <>
      <ExchangeTurns
        from={from}
        to={to}
        brief={brief}
        replies={replies}
        result={result}
        threadId={threadId}
      />
      {running && answering ? <Typing bot={to} step={step} startedAt={startedAt} /> : null}
    </>
  );
}

interface Said {
  readonly id: string;
  readonly text: string;
  readonly streaming: boolean;
}

/** The brief as the asking bot's bubble, then the receiving bot's replies (its result when its
 * thread no longer holds them); a bot's face sits by the last bubble of its run. */
function ExchangeTurns({
  from,
  to,
  brief,
  replies,
  result,
  threadId = null,
}: {
  readonly from: Bot | null;
  readonly to: Bot | null;
  readonly brief: string | null;
  readonly replies: readonly Said[] | null;
  readonly result: string | null;
  readonly threadId?: ThreadId | null;
}) {
  const said: readonly Said[] =
    replies && replies.length > 0
      ? replies
      : result
        ? [{ id: "result", text: result, streaming: false }]
        : [];
  return (
    <>
      {brief ? <ExchangeTurn bot={from} text={brief} streaming={false} face group /> : null}
      {said.map((reply, index) => (
        <ExchangeTurn
          key={reply.id}
          bot={to}
          text={reply.text}
          streaming={reply.streaming}
          threadId={threadId}
          face={index === said.length - 1}
          group={index === 0}
        />
      ))}
    </>
  );
}

function ExchangeTurn({
  bot,
  text,
  streaming,
  threadId = null,
  face,
  group,
}: {
  readonly bot: Bot | null;
  readonly text: string;
  readonly streaming: boolean;
  readonly threadId?: ThreadId | null;
  readonly face: boolean;
  readonly group: boolean;
}) {
  return (
    <div
      className={group ? "row row--group row--bot exchange__turn" : "row row--bot exchange__turn"}
    >
      <span className="exchange__face" aria-hidden>
        {face ? <BotFace bot={bot} size="card" still /> : null}
      </span>
      <div className="bubble bubble--bot">
        <ChatText text={text} threadId={threadId} streaming={streaming} />
      </div>
    </div>
  );
}
