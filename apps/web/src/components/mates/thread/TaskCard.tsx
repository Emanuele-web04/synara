// FILE: TaskCard.tsx
// Purpose: A Hub task in a mate's thread (HoloBot's thread/TaskCard.tsx): the head (who works on
//          it, its title, when it started, its state chip), then what its state calls for, read
//          from the same state as the chip (stateWords' taskPhase): while it runs, HoloBot's live
//          line (a pulsing dot, what it does now in plain words, "· 2m 4s · 14 steps"); while it
//          waits on an approval, SynMate's approval card right in the card; once it ended, its
//          plan as a checklist (long plans fold their finished lines) and its summary. The foot
//          says where the plan is ("Step 1 of 1", or "1 of 1 step" once ended) or why it is
//          queued, with small Stop (projectAgent.resolveWorker, as the Hub's own stop does) and
//          Open (its own thread in the right pane) capsules.
// Layer: SynMate thread UI
// Exports: TaskCard

import type { Mate, HubWorkItem, HubWorkProgressStep } from "@synara/contracts";
import { ProjectId, ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";
import { deriveActiveWorkStartedAt } from "~/session-logic";
import { useStore } from "~/store";
import { latestStep } from "~/mates/mateThread.logic";
import { OPEN_TASK_STATES } from "~/mates/matesState.logic";
import { deriveWorkLogEntries, type TimelineEntry } from "~/workLog";

import { MateFace, taskMood } from "../MateFace";
import { StatusDot } from "../../ui/status-chip";
import { CapsuleButton, StatusChip } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { useOpenTask } from "../matesNav";
import { ApprovalCard } from "./ApprovalCard";
import { useStopAction } from "./useStopAction";
import { CARD_FACE, CardHead, StatusMark, useTimeAgo } from "./CardParts";
import { InlineText } from "./ChoiceParts";
import {
  liveStepWords,
  queueReasonKey,
  taskPhase,
  taskStateKey,
  taskStepWords,
  taskTone,
} from "./stateWords";
import { LiveElapsedTimer } from "../../chat/LiveElapsedTimer";
import {
  useThreadApprovalResponder,
  useThreadPendingApprovals,
} from "../../chat/group/HubPendingApprovals";

/** Checklist lines a card shows before the finished ones fold into "N earlier steps done". */
const MAX_STEPS = 6;

type StepStatus = HubWorkProgressStep["status"];

function stepClass(status: StepStatus): "done" | "current" | "todo" {
  return status === "completed" ? "done" : status === "inProgress" ? "current" : "todo";
}

/** A checklist mark: filled check when done, a ring with a dot while running, an empty ring. */
function StepMark({ status }: { readonly status: StepStatus }) {
  const kind = stepClass(status);
  return kind === "done" ? (
    <StatusMark shape="check" />
  ) : kind === "current" ? (
    <StatusMark shape="dot" />
  ) : (
    <StatusMark shape="ring" tone="muted" />
  );
}

/**
 * The worker thread at work, for the live line (read while the task runs; no subscription of
 * its own): its newest tool step and how many tool steps its running turn took, when its
 * activity is loaded, and since when the turn runs.
 */
function useWorkerLive(threadId: ThreadId | null, enabled: boolean) {
  const on = enabled && threadId !== null;
  const ids = useStore((state) => (on ? (state.activityIdsByThreadId?.[threadId] ?? null) : null));
  const byId = useStore((state) => (on ? (state.activityByThreadId?.[threadId] ?? null) : null));
  const activeTurnId = useStore((state) =>
    on ? (state.threadSessionById?.[threadId]?.activeTurnId ?? null) : null,
  );
  const startedAt = useStore((state) => {
    const summary = on ? state.sidebarThreadSummaryById[threadId] : undefined;
    return summary ? deriveActiveWorkStartedAt(summary.latestTurn, summary.session, null) : null;
  });
  const work = useMemo(() => {
    if (!ids || !byId || !activeTurnId) return { step: null, count: null };
    const activities = ids.flatMap((id) => (byId[id] ? [byId[id]] : []));
    const entries: TimelineEntry[] = deriveWorkLogEntries(activities, activeTurnId, {
      activeTurnId,
      latestTurnState: "running",
    }).map((entry) => ({ id: entry.id, kind: "work", createdAt: entry.createdAt, entry }));
    const step = latestStep(entries, activeTurnId);
    const count = entries.filter(
      (item) =>
        item.kind === "work" && item.entry.tone === "tool" && item.entry.turnId === activeTurnId,
    ).length;
    return { step, count };
  }, [ids, byId, activeTurnId]);
  return { ...work, startedAt };
}

export function TaskCard({ task, mate }: { readonly task: HubWorkItem; readonly mate: Mate }) {
  const { t } = useTranslation();
  const openTask = useOpenTask();
  const { stopping, stop: runStop } = useStopAction();
  // One state for the chip and for what the card shows under its head.
  const phase = taskPhase(task.state);
  const steps = task.progress?.steps ?? [];
  const worker = task.workerThreadId;
  const progressLine = task.progress?.summary?.trim() || null;
  const live = useWorkerLive(worker, phase === "live");
  // What it does now: its own progress line, else its newest tool step, else its plan's step.
  const liveText =
    progressLine ??
    live.step ??
    steps.find((step) => step.status === "inProgress")?.text ??
    t(taskStateKey(task.state));
  // Waiting: the approval it waits on, answered right here.
  const waiting = useThreadPendingApprovals(phase === "waiting" ? worker : null);
  const approval = waiting.approvals?.[0] ?? null;
  const responder = useThreadApprovalResponder(waiting.thread);
  // Long plans keep their last few lines; the finished ones before them fold into one line.
  const firstOpen = steps.findIndex((step) => step.status !== "completed");
  const leadingDone = firstOpen === -1 ? steps.length : firstOpen;
  const hiddenDone =
    steps.length > MAX_STEPS ? Math.min(steps.length - MAX_STEPS + 1, leadingDone) : 0;
  const stepWords = taskStepWords(task.state, steps);
  const reasonKey = phase === "queued" ? queueReasonKey(task.queueReason) : null;
  const meta = [
    stepWords ? t(stepWords.key, stepWords.values) : null,
    // The chip already says Queued: only a known reason adds a line.
    reasonKey && reasonKey !== taskStateKey("queued") ? t(reasonKey) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const summary = phase === "ended" ? (task.resultSummary ?? progressLine) : null;
  const when = useTimeAgo(task.createdAt);
  const canStop = OPEN_TASK_STATES.has(task.state);
  // The approval card is the card's answer: no foot under it. A finished task with nothing to
  // count is one compact card whose head opens it (an arrow says so).
  const hasFoot = !approval && (canStop || meta.length > 0);
  const stop = () =>
    runStop(() => {
      const api = readNativeApi();
      if (!api) return undefined;
      if (worker) {
        return api.projectAgent.resolveWorker({
          requestId: `mates-task-stop:${task.id}:${task.revision}`,
          projectId: ProjectId.makeUnsafe(mate.id),
          threadId: ThreadId.makeUnsafe(worker),
          action: "stop",
        });
      }
      return api.mates.stopAll({ mateId: mate.id, taskId: task.id });
    });
  const liveCount = live.count !== null && live.count > 0 ? liveStepWords(live.count) : null;
  return (
    <article className="squircle task-card">
      <button
        type="button"
        className="task-card__head"
        title={t("mates:openTask")}
        disabled={!worker}
        onClick={() => worker && openTask(worker)}
      >
        <CardHead
          faces={<MateFace mate={mate} size={CARD_FACE} mood={taskMood(task.state)} />}
          title={task.title}
          sub={`${mate.name} · ${when}`}
          status={<StatusChip tone={taskTone(task.state)} label={t(taskStateKey(task.state))} />}
        />
        {!hasFoot && !approval && worker ? (
          <span className="task-card__go">
            <Icon name="arrow-right" size="xs" />
          </span>
        ) : null}
      </button>
      {phase === "live" ? (
        <p className="task-card__live">
          <StatusDot
            aria-hidden
            pulse
            className="bg-[var(--hb-tone-active-text)] motion-reduce:animate-none"
          />
          <span className="task-card__live-text">
            <InlineText text={liveText} />
          </span>
          {live.startedAt || liveCount ? (
            <span className="task-card__progress">
              {live.startedAt ? <LiveElapsedTimer startedAt={live.startedAt} /> : null}
              {live.startedAt && liveCount ? " · " : null}
              {liveCount ? t(liveCount.key, liveCount.values) : null}
            </span>
          ) : null}
        </p>
      ) : null}
      {approval && worker ? (
        <ApprovalCard
          key={approval.requestId}
          approval={approval}
          place="task"
          asker={mate.name}
          pendingCount={waiting.approvals?.length ?? 1}
          responding={responder.responding}
          onRespond={responder.respond}
          threadId={worker}
        />
      ) : null}
      {phase === "ended" && steps.length > 0 ? (
        <ol className="steps" aria-label={meta}>
          {hiddenDone > 0 ? (
            <li className="steps__item steps__item--done">
              <StepMark status="completed" />
              <span className="steps__text">
                {t("mates:stepsEarlierDone", { count: hiddenDone })}
              </span>
            </li>
          ) : null}
          {steps.slice(hiddenDone).map((step) => (
            <li key={step.id} className={`steps__item steps__item--${stepClass(step.status)}`}>
              <StepMark status={step.status} />
              <span className="steps__text">
                <InlineText text={step.text} />
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {summary ? (
        <p className="task-card__text">
          <InlineText text={summary} />
        </p>
      ) : null}
      {hasFoot ? (
        <div className="task-card__foot">
          <p className="task-card__meta">{meta}</p>
          <div className="task-card__actions">
            {canStop ? (
              <CapsuleButton kind="danger" small disabled={stopping} onClick={stop}>
                {t("mates:stop")}
              </CapsuleButton>
            ) : null}
            {worker ? (
              <CapsuleButton kind="normal" small onClick={() => openTask(worker)}>
                {t("mates:open")}
                <Icon name="arrow-right" size="xs" />
              </CapsuleButton>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}
