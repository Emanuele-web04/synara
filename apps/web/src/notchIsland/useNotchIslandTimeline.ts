import type { MessageId } from "@synara/contracts";
import { useMemo } from "react";

import { useAppSettings } from "../appSettings";
import { deriveAgentActivityTimelineState } from "../components/chat/agentActivity.logic";
import {
  collectInlineVisualEmbedOwners,
  deriveTurnTimingByTurnId,
  type MessagesTimelineRowsInput,
} from "../components/chat/MessagesTimeline.logic";
import { scanSubagentRunCards } from "../components/chat/SubagentRunCard.logic";
import { useChatWorkLog } from "../components/chat/useChatWorkLog";
import { useTimelineRows } from "../components/chat/useTimelineRows";
import { resolveWorkingLabel } from "../components/ChatView.logic";
import {
  canSessionAnswerPendingRequests,
  deriveActiveWorkStartedAt,
  derivePendingUserInputs,
  derivePhase,
  deriveTimelineEntries,
  hasLiveTurnTailWork,
  isLatestTurnSettled,
} from "../session-logic";
import type { Thread, TurnDiffSummary } from "../types";

const NO_DIFF_SUMMARIES: ReadonlyMap<MessageId, TurnDiffSummary> = new Map();
const NO_REVERT_COUNTS: ReadonlyMap<MessageId, number> = new Map();

export function useNotchIslandTimeline(thread: Thread, awaitingApproval: boolean) {
  const { settings } = useAppSettings();
  const { activities, latestTurn, messages, proposedPlans, session, turnDiffSummaries } = thread;

  const hasLiveTail = hasLiveTurnTailWork({ latestTurn, messages, activities, session });
  const settled = isLatestTurnSettled(latestTurn, session) && !hasLiveTail;
  const latestTurnLive = Boolean(latestTurn?.startedAt) && !settled;
  const working = derivePhase(session) === "running";
  const activeTurnInProgress = working || !settled;
  const activeTurnId = settled ? null : (session?.activeTurnId ?? latestTurn?.turnId ?? null);
  const activeTurnStartedAt = hasLiveTail
    ? (latestTurn?.startedAt ?? null)
    : working
      ? deriveActiveWorkStartedAt(latestTurn, session, null)
      : null;

  const {
    workLogEntries,
    subagentRunThreads,
    subagentTaskEnds,
    backgroundedSubagentToolUseIds,
    subagentRuntimeRetired,
  } = useChatWorkLog({
    activeThread: thread,
    latestTurnSettled: settled,
    latestTurnLive,
    keepMissingCheckpointNotices: false,
  });
  const liveTurnId = latestTurnLive ? (latestTurn?.turnId ?? null) : null;
  const parentThreadId = thread.parentThreadId ?? thread.id;
  const liveSubagentRunEntryIds = useMemo(
    () =>
      scanSubagentRunCards({
        entries: workLogEntries,
        threads: subagentRunThreads,
        parentThreadId,
        liveTurnId,
        taskEndByToolUseId: subagentTaskEnds,
        backgroundedProviderThreadIds: backgroundedSubagentToolUseIds,
        runtimeRetired: subagentRuntimeRetired,
      }).liveCardEntryIds,
    [
      backgroundedSubagentToolUseIds,
      liveTurnId,
      parentThreadId,
      subagentRunThreads,
      subagentRuntimeRetired,
      subagentTaskEnds,
      workLogEntries,
    ],
  );

  const provider = session?.provider ?? thread.modelSelection.provider;
  const timelineEntries = useMemo(
    () =>
      deriveTimelineEntries(
        messages,
        proposedPlans,
        deriveAgentActivityTimelineState(workLogEntries, provider).timelineWorkEntries,
      ),
    [messages, proposedPlans, provider, workLogEntries],
  );
  const turnTimingByTurnId = useMemo(
    () => deriveTurnTimingByTurnId({ turnDiffSummaries, latestTurn, activities }),
    [activities, latestTurn, turnDiffSummaries],
  );
  const { collapseFinishedTurns } = settings;
  const rowsInput = useMemo<MessagesTimelineRowsInput>(
    () => ({
      timelineEntries,
      isWorking: working,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnInProgress,
      collapseFinishedTurns,
      activeTurnId,
      activeTurnStartedAt,
      turnDiffSummaryByAssistantMessageId: NO_DIFF_SUMMARIES,
      revertTurnCountByUserMessageId: NO_REVERT_COUNTS,
      turnTimingByTurnId,
      embeddedVisualOwners: collectInlineVisualEmbedOwners(timelineEntries),
    }),
    [
      activeTurnId,
      activeTurnInProgress,
      activeTurnStartedAt,
      collapseFinishedTurns,
      timelineEntries,
      turnTimingByTurnId,
      working,
    ],
  );
  const timelineRows = useTimelineRows(rowsInput, thread.id);

  const awaitingUserInput = useMemo(
    () =>
      canSessionAnswerPendingRequests(session) &&
      derivePendingUserInputs(activities, thread.pendingInteractions, {
        authoritativeHasPending: thread.hasPendingUserInput,
        latestTurnId: latestTurn?.turnId,
      }).length > 0,
    [
      activities,
      latestTurn?.turnId,
      session,
      thread.hasPendingUserInput,
      thread.pendingInteractions,
    ],
  );
  return {
    timelineRows,
    working,
    activeTurnInProgress,
    liveSubagentRunEntryIds,
    workingLabel: resolveWorkingLabel({
      isSendBusy: false,
      turnTakenOver: true,
      awaitingApproval,
      awaitingUserInput,
    }),
  };
}
