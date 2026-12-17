import type { MessageId } from "@synara/contracts";
import { useMemo } from "react";

import { useAppSettings } from "../appSettings";
import { deriveAgentActivityTimelineState } from "../components/chat/agentActivity.logic";
import {
  collectInlineVisualEmbedOwners,
  deriveTurnTimingByTurnId,
  type MessagesTimelineRowsInput,
} from "../components/chat/MessagesTimeline.logic";
import { useChatWorkLog } from "../components/chat/useChatWorkLog";
import { useTimelineRows } from "../components/chat/useTimelineRows";
import { resolveWorkingLabel } from "../components/ChatView.logic";
import {
  canSessionAnswerPendingRequests,
  deriveLatestTurnLiveness,
  derivePendingUserInputs,
  derivePhase,
  deriveTimelineEntries,
} from "../session-logic";
import type { Thread, TurnDiffSummary } from "../types";

const NO_DIFF_SUMMARIES: ReadonlyMap<MessageId, TurnDiffSummary> = new Map();
const NO_REVERT_COUNTS: ReadonlyMap<MessageId, number> = new Map();

export function useNotchIslandTimeline(thread: Thread, awaitingApproval: boolean) {
  const { settings } = useAppSettings();
  const { activities, latestTurn, messages, proposedPlans, session, turnDiffSummaries } = thread;

  const { settled, live, activeTurnId, workStartedAt } = deriveLatestTurnLiveness(thread);
  const working = derivePhase(session) === "running";
  const activeTurnInProgress = working || !settled;

  const { workLogEntries, subagentCardScan } = useChatWorkLog({
    activeThread: thread,
    latestTurnSettled: settled,
    latestTurnLive: live,
    keepMissingCheckpointNotices: false,
  });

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
      activeTurnStartedAt: workStartedAt,
      turnDiffSummaryByAssistantMessageId: NO_DIFF_SUMMARIES,
      revertTurnCountByUserMessageId: NO_REVERT_COUNTS,
      turnTimingByTurnId,
      embeddedVisualOwners: collectInlineVisualEmbedOwners(timelineEntries),
    }),
    [
      activeTurnId,
      activeTurnInProgress,
      collapseFinishedTurns,
      timelineEntries,
      turnTimingByTurnId,
      workStartedAt,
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
    liveSubagentRunEntryIds: subagentCardScan.liveCardEntryIds,
    workingLabel: resolveWorkingLabel({
      isSendBusy: false,
      turnTakenOver: true,
      awaitingApproval,
      awaitingUserInput,
    }),
  };
}
