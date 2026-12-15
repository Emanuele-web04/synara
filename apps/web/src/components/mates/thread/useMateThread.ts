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

const isRunningPhase = (phase: ReturnType<typeof derivePhase>) =>
  phase === "running" || phase === "connecting";

export function useMateAnswering(threadId: ThreadId): boolean {
  return useStore((state) =>
    isRunningPhase(derivePhase(state.threadSessionById?.[threadId] ?? null)),
  );
}

export function useMateThread(mate: Mate, hasPendingTurn = false) {
  const threadId: ThreadId = mate.threadId;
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

  // Some adapters briefly announce "ready" between connecting and starting the turn; hold only a local send that has no turn yet.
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
  const { answering, step, activity, continuing } = mateTyping({
    running,
    activeTurnId,
    messages: thread?.messages ?? EMPTY_MESSAGES,
    entries,
    work,
    rows,
    names: { mate: (mateId) => mates.find((candidate) => candidate.id === mateId)?.name ?? null },
  });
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
    runningTurnId: running ? activeTurnId : null,
    stoppedTurnIds,
  };
}

export type MateThread = ReturnType<typeof useMateThread>;
