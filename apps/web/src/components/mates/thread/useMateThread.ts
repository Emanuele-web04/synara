// FILE: useMateThread.ts
// Purpose: What a mate's thread on the Mates page reads from Synara: the thread (its detail
//          subscribed while it shows), its rows (mateThread.logic.ts over Synara's timeline
//          entries, the mate's Hub tasks and the approvals it answered), whether the mate is
//          answering and what it is doing (one step in plain words), the turn still at work (its
//          replies stay open), the turns a stop ended, and when each activity happened (by its
//          entry id: a SynMate card's time).
//          An automation check-in runs quietly (its SILENT reply never shows) until it does
//          something: then its typing row and step show like any turn's.
//          Sending, stopping and the queue are Synara's composer's (ChatView).
// Layer: SynMate thread hooks
// Exports: MateThread, useMateThread, useMateAnswering

import type { Mate, HubWorkItem, ThreadId, TurnId } from "@synara/contracts";
import { useEffect, useMemo, useState } from "react";

import { derivePhase } from "~/session-logic";
import { useStore } from "~/store";
import { createThreadSelector } from "~/storeSelectors";
import {
  answeredApprovalsOf,
  buildMateThreadRows,
  mateTyping,
  type MateThreadRow,
} from "~/mates/mateThread.logic";
import { delegationBrief } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";
import { retainThreadDetailSubscription } from "~/threadDetailSubscriptionRetention";
import type { ChatMessage } from "~/types";
import { deriveTimelineEntries, deriveWorkLogEntries, type WorkLogEntry } from "~/workLog";

import { deriveTurnTimingByTurnId } from "../../chat/MessagesTimeline.logic";

const EMPTY_TASKS: readonly HubWorkItem[] = [];
const EMPTY_TURN_IDS: ReadonlySet<TurnId> = new Set();
const EMPTY_WORK: WorkLogEntry[] = [];
const EMPTY_MESSAGES: readonly ChatMessage[] = [];

/** A session that runs a turn, or is starting one. */
const isRunningPhase = (phase: ReturnType<typeof derivePhase>) =>
  phase === "running" || phase === "connecting";

/** The mate's chat runs a turn (the face works, the typing row shows). */
export function useMateAnswering(threadId: ThreadId): boolean {
  return useStore((state) =>
    isRunningPhase(derivePhase(state.threadSessionById?.[threadId] ?? null)),
  );
}

export function useMateThread(mate: Mate, hasPendingTurn = false) {
  const threadId: ThreadId = mate.threadId;
  // Messages and activities stream only for subscribed threads.
  useEffect(() => retainThreadDetailSubscription(threadId), [threadId]);
  const thread = useStore(useMemo(() => createThreadSelector(threadId), [threadId]));
  const allTasks = useMatesStore((store) => store.data.tasks);
  const delegations = useMatesStore((store) => store.data.delegations);
  const mates = useMatesStore((store) => store.data.mates);
  const tasks = useMemo(() => {
    const own = allTasks
      .filter((entry) => entry.task.sourceThreadId === threadId)
      .map((entry) => entry.task);
    return own.length > 0 ? own : EMPTY_TASKS;
  }, [allTasks, threadId]);

  const activeTurnId = thread?.session?.activeTurnId ?? null;
  const work = useMemo(
    () =>
      thread
        ? deriveWorkLogEntries(thread.activities, thread.latestTurn?.turnId, {
            activeTurnId,
            latestTurnState: thread.latestTurn?.state ?? null,
          })
        : EMPTY_WORK,
    [activeTurnId, thread],
  );
  const entries = useMemo(
    () =>
      thread
        ? deriveTimelineEntries(thread.messages, thread.proposedPlans, work, {
            suppressCoordinatorCheckins: true,
          })
        : [],
    [thread, work],
  );
  const entryAt = useMemo(() => {
    const times = new Map<string, string>();
    for (const entry of entries) {
      if (entry.kind === "work") times.set(entry.entry.id, entry.createdAt);
    }
    return times;
  }, [entries]);
  const activities = thread?.activities;
  const answered = useMemo(() => (activities ? answeredApprovalsOf(activities) : []), [activities]);
  const rows: MateThreadRow[] = useMemo(
    () =>
      buildMateThreadRows({
        entries,
        activeTurnId,
        tasks,
        briefOf: (id) => delegationBrief(delegations, id),
        answered,
      }),
    [activeTurnId, answered, delegations, entries, tasks],
  );

  // Some adapters briefly announce "ready" between connecting and starting the turn.
  // Hold only a local send that has not acquired a turn yet, never a finished reply.
  const phase = derivePhase(thread?.session ?? null);
  const tail = thread?.messages.at(-1);
  const starting = hasPendingTurn && !activeTurnId && phase !== "running";
  const [startingThread, setStartingThread] = useState<ThreadId | null>(null);
  const between =
    phase === "ready" &&
    !activeTurnId &&
    tail?.role === "user" &&
    !tail.turnId &&
    !thread?.error &&
    !thread?.session?.lastError;
  useEffect(() => {
    if (starting) {
      setStartingThread(threadId);
    } else if (startingThread !== null) {
      if (!between || startingThread !== threadId) {
        setStartingThread(null);
        return;
      }
      const timer = window.setTimeout(() => setStartingThread(null), 1500);
      return () => window.clearTimeout(timer);
    }
  }, [between, starting, startingThread, threadId]);
  const running =
    hasPendingTurn || isRunningPhase(phase) || (between && startingThread === threadId);
  // Dots while it answers (a check-in once it does something), with its step: a hand-off's step
  // names the mate it asks.
  const { answering, step, activity, continuing } = mateTyping({
    running,
    activeTurnId,
    messages: thread?.messages ?? EMPTY_MESSAGES,
    entries,
    work,
    rows,
    names: { mate: (mateId) => mates.find((candidate) => candidate.id === mateId)?.name ?? null },
  });
  // The turns a stop ended: their last reply says so.
  const stoppedTurnIds = useMemo(() => {
    if (!thread) return EMPTY_TURN_IDS;
    const timings = deriveTurnTimingByTurnId({
      turnDiffSummaries: thread.turnDiffSummaries,
      latestTurn: thread.latestTurn,
      activities: thread.activities,
    });
    const stopped = new Set<TurnId>();
    for (const [turnId, timing] of timings) {
      if (timing.interrupted && !timing.failed) stopped.add(turnId);
    }
    return stopped.size > 0 ? stopped : EMPTY_TURN_IDS;
  }, [thread]);
  return {
    threadId,
    rows,
    entryAt,
    answering,
    continuing,
    step,
    activity,
    /** The turn at work: its replies stay open until it is over. */
    runningTurnId: running ? activeTurnId : null,
    stoppedTurnIds,
  };
}

export type MateThread = ReturnType<typeof useMateThread>;
