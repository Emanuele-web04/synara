// FILE: useBotThread.ts
// Purpose: What a bot's thread on the SynBot page reads from Synara: the thread (its detail
//          subscribed while it shows), its rows (botThread.logic.ts over Synara's timeline
//          entries and the bot's Hub tasks), whether the bot is
//          answering, what it is doing and since when (and which turn runs: its steps are not
//          folded yet), and when each activity happened (by its entry id: a SynBot card's time).
//          An automation check-in runs quietly: its SILENT reply never shows, so no typing row.
//          Sending, stopping and the queue are Synara's composer's (ChatView).
// Layer: SynBot thread hooks
// Exports: BotThread, useBotThread, useBotAnswering

import type { Bot, HubWorkItem, ThreadId } from "@synara/contracts";
import { useEffect, useMemo } from "react";

import { deriveActiveWorkStartedAt, derivePhase } from "~/session-logic";
import { useStore } from "~/store";
import { createThreadSelector } from "~/storeSelectors";
import {
  buildBotThreadRows,
  checkinTurnRunning,
  latestWorkEntry,
  replyStreaming,
  workingAfterReply,
  type BotThreadRow,
} from "~/synbot/botThread.logic";
import { delegationBrief } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import { retainThreadDetailSubscription } from "~/threadDetailSubscriptionRetention";
import { deriveTimelineEntries, deriveWorkLogEntries } from "~/workLog";

import { useResolvedInteractions } from "./useResolvedInteractions";

const EMPTY_TASKS: readonly HubWorkItem[] = [];

/** The bot's chat runs a turn (the face works, the typing row shows). */
export function useBotAnswering(threadId: ThreadId): boolean {
  return useStore((state) => {
    const phase = derivePhase(state.threadSessionById?.[threadId] ?? null);
    return phase === "running" || phase === "connecting";
  });
}

export function useBotThread(bot: Bot) {
  const threadId: ThreadId = bot.threadId;
  // Messages and activities stream only for subscribed threads.
  useEffect(() => retainThreadDetailSubscription(threadId), [threadId]);
  const thread = useStore(useMemo(() => createThreadSelector(threadId), [threadId]));
  const allTasks = useSynbotStore((store) => store.data.tasks);
  const delegations = useSynbotStore((store) => store.data.delegations);
  const tasks = useMemo(() => {
    const own = allTasks
      .filter((entry) => entry.task.sourceThreadId === threadId)
      .map((entry) => entry.task);
    return own.length > 0 ? own : EMPTY_TASKS;
  }, [allTasks, threadId]);

  const activeTurnId = thread?.session?.activeTurnId ?? null;
  const entries = useMemo(() => {
    if (!thread) return [];
    const work = deriveWorkLogEntries(thread.activities, thread.latestTurn?.turnId, {
      activeTurnId,
      latestTurnState: thread.latestTurn?.state ?? null,
    });
    return deriveTimelineEntries(thread.messages, thread.proposedPlans, work, {
      suppressCoordinatorCheckins: true,
    });
  }, [activeTurnId, thread]);
  const entryAt = useMemo(() => {
    const times = new Map<string, string>();
    for (const entry of entries) {
      if (entry.kind === "work") times.set(entry.entry.id, entry.createdAt);
    }
    return times;
  }, [entries]);
  // Answered approvals and questions, collapsed where their card was.
  const resolved = useResolvedInteractions(thread);
  const rows: BotThreadRow[] = useMemo(
    () =>
      buildBotThreadRows({
        entries,
        tasks,
        briefOf: (id) => delegationBrief(delegations, id),
        resolved,
      }),
    [delegations, entries, tasks, resolved],
  );

  const phase = derivePhase(thread?.session ?? null);
  const running = phase === "running" || phase === "connecting";
  const checkin = running && checkinTurnRunning(thread?.messages ?? [], activeTurnId);
  const step = running && !checkin ? latestWorkEntry(entries, activeTurnId) : null;
  // Dots while it answers, also under words it already said when it went on working after them.
  const answering =
    running && !checkin && (!replyStreaming(rows) || workingAfterReply(entries, activeTurnId));
  // When the running turn started (the typing row's clock, as the main chat's "Working for").
  const startedAt = answering
    ? deriveActiveWorkStartedAt(thread?.latestTurn ?? null, thread?.session ?? null, null)
    : null;
  // The turn running now: its steps are the typing row's, not folded yet.
  const liveTurnId = running ? activeTurnId : null;
  return { threadId, rows, entryAt, answering, step, startedAt, liveTurnId };
}

export type BotThread = ReturnType<typeof useBotThread>;
