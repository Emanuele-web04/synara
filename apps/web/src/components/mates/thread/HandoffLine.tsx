import {
  MATE_DELEGATION_TERMINAL_STATES,
  type Mate,
  type MateCard,
  type ProjectId,
  type ThreadId,
} from "@synara/contracts";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import { handoffState, withinHandoffGrace } from "~/mates/mateThread.logic";
import { mateById, delegationById } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import type { WorkLogMatesNotice } from "~/workLog";

import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { MateFace, delegationMood } from "../MateFace";
import { CapsuleButton, StatusChip, type Tone } from "../kit/controls";
import type { MascotMood as Mood } from "../kit/Mascot";
import { useOpenMate } from "../matesNav";
import { MateBubble } from "./MateBubble";
import { CARD_FACE, CardHead, useTimeAgo } from "./CardParts";
import { letterKeysFor } from "./cardKeys";
import { ChatText } from "./ChatText";
import { delegationStateKey, delegationTone } from "./stateWords";
import { useCardAnswer } from "./useCardAnswer";
import { useStopAction } from "./useStopAction";

export interface HandoffStart {
  readonly card: MateCard;
  readonly threadId: ThreadId | null;
  readonly resolution: WorkLogMatesNotice["resolution"];
}

const GRACE_TICK_MS = 15_000;

export function HandoffLine({
  delegationId,
  fromMateId,
  toMateId,
  brief,
  createdAt,
  side,
  start,
  threadId = null,
}: {
  readonly delegationId: string;
  readonly fromMateId?: ProjectId | null;
  readonly toMateId?: ProjectId | null;
  readonly brief: string | null;
  readonly createdAt?: string | null;
  readonly side: "from" | "to";
  readonly start?: HandoffStart | null;
  readonly threadId?: ThreadId | null;
}) {
  const { t } = useTranslation();
  const data = useMatesStore((store) => store.data);
  const snapshotReady = useMatesStore((store) => store.status === "ready");
  const delegation = delegationById(data, delegationId);
  const from = mateById(data, fromMateId ?? delegation?.fromMateId ?? null);
  const to = mateById(data, toMateId ?? delegation?.toMateId ?? null);
  const startOpen = side === "to" && start != null && !start.resolution;
  const { pending, answered, answer } = useCardAnswer(
    startOpen ? start.card : null,
    start?.threadId ?? null,
  );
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
  const word =
    startOpen && answered
      ? answered.label
      : settled
        ? (start?.resolution?.label ?? null)
        : t(delegationStateKey(state));
  const other = side === "from" ? to : from;
  const ended =
    state === "failed" || state === "cancelled"
      ? { tone: delegationTone(state), label: t(delegationStateKey(state)) }
      : null;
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
      onStop={
        !settled && !MATE_DELEGATION_TERMINAL_STATES.has(state) && !startOpen
          ? () => readNativeApi()?.mates.cancelDelegation({ delegationId })
          : null
      }
      onKeyDown={answerable ? onKeyDown : undefined}
    >
      {answerable ? (
        <div className="handoff__answers" role="group" aria-label={t("mates:answers")}>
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
  readonly other: Mate | null;
  readonly mood?: Mood;
  readonly brief: string | null;
  readonly sentAt: string | null;
  readonly threadId: ThreadId | null;
  readonly status?: { readonly tone: Tone; readonly label: string } | null;
  readonly ended?: { readonly tone: Tone; readonly label: string } | null;
  readonly onStop?: (() => Promise<unknown> | undefined) | null;
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLDivElement>) => void) | undefined;
  readonly children?: ReactNode;
}) {
  const { t } = useTranslation();
  const name = other?.name ?? t("mates:removedMate");
  const title =
    side === "from" ? t("mates:askedMate", { name }) : t("mates:messageFromMate", { name });
  return (
    <div className="handoff" onKeyDown={onKeyDown}>
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              className="from-line"
              title={t("mates:openHandoffMessage")}
              aria-label={ended ? `${title}, ${ended.label}` : title}
            >
              {side === "from" ? <span aria-hidden>→</span> : null}
              <span>{side === "from" ? t("mates:asked") : t("mates:messageFrom")}</span>
              <MateFace mate={other} size="card" mood={mood} still={side === "to"} />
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
        <div className="row row--mate handoff__brief">
          <div className="mate mate--reply">
            <MateBubble text={brief} threadId={threadId} />
          </div>
        </div>
      ) : null}
      {children}
    </div>
  );
}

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
  readonly other: Mate | null;
  readonly brief: string | null;
  readonly sentAt: string | null;
  readonly threadId: ThreadId | null;
  readonly status: { readonly tone: Tone; readonly label: string } | null;
  readonly onStop: (() => Promise<unknown> | undefined) | null;
}) {
  const { t } = useTranslation();
  const openMate = useOpenMate();
  const { stopping, stop } = useStopAction();
  const when = useTimeAgo(sentAt);
  return (
    <article className="handoff-card">
      <CardHead
        faces={<MateFace mate={other} size={CARD_FACE} still />}
        title={title}
        sub={when}
        status={status ? <StatusChip tone={status.tone} label={status.label} /> : null}
      />
      <div className="handoff-card__brief">
        {brief ? (
          <ChatText text={brief} threadId={threadId} />
        ) : (
          <p className="handoff-card__none">{t("mates:handoffNoBrief")}</p>
        )}
      </div>
      {other || onStop ? (
        <div className="handoff-card__foot">
          {onStop ? (
            <CapsuleButton kind="danger" small disabled={stopping} onClick={() => stop(onStop)}>
              {t("mates:stop")}
            </CapsuleButton>
          ) : null}
          {other ? (
            <CapsuleButton kind="normal" small onClick={() => openMate(other)}>
              {t("mates:openMate", { name: other.name })}
            </CapsuleButton>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
