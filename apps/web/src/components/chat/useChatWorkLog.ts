import { useTranslation } from "~/i18n";
import { OrchestrationThreadActivity, type TurnId } from "@synara/contracts";
import { useMemo } from "react";
import { setsEqual, useStableValue } from "../../hooks/useStableValue";
import {
  deriveSubagentTaskEnds,
  deriveWorkLogEntries,
  isSessionRuntimeRetired,
} from "../../session-logic";
import { useStore } from "../../store";
import type { Thread } from "../../types";
import { useWorkflowRunUiThreadState } from "../../workflowRunUiStore";
import { enrichSubagentWorkEntries } from "../ChatView.logic";
import { createRelevantWorkLogThreadsSelector } from "../ChatView.selectors";
import { deriveComposerSubagentStripItems } from "./ComposerSubagentStrip.logic";
import {
  findLatestSubagentThreadRun,
  foldSubagentRunWorkEntries,
  scanSubagentRunCards,
} from "./SubagentRunCard.logic";
import { useSubagentRoster, useSubagentStripSource } from "./useSubagentStripSource";
import { deriveWorkflowRunState, type WorkflowSubagentThreadRef } from "./WorkflowRunCard.logic";
const EMPTY_ACTIVITIES: OrchestrationThreadActivity[] = [];
interface ChatWorkLogInput {
  activeThread: Thread | undefined;
  latestTurnSettled: boolean;
  latestTurnLive: boolean;
  keepMissingCheckpointNotices: boolean;
}

export function useChatWorkLog({
  activeThread,
  latestTurnSettled,
  latestTurnLive,
  keepMissingCheckpointNotices,
}: ChatWorkLogInput) {
  const { t } = useTranslation();

  const activeThreadId = activeThread?.id ?? null;
  const activeLatestTurn = activeThread?.latestTurn ?? null;
  const activeLatestTurnId = activeLatestTurn?.turnId ?? null;
  const activeLatestTurnStartedAt = activeLatestTurn?.startedAt ?? null;
  const activeLatestTurnState = activeLatestTurn?.state ?? null;
  const activeLatestTurnCompletedAt = activeLatestTurn?.completedAt ?? null;
  const threadActivities = activeThread?.activities ?? EMPTY_ACTIVITIES;
  // Memoized: an inline Set changes identity each render and cascades into the virtualized list, which resets in a loop on unstable data.
  const derivedWorkLogVisibleTurnIds = useMemo(() => {
    const turnIds = new Set<TurnId>();
    for (const message of activeThread?.messages ?? []) {
      if (message.turnId) {
        turnIds.add(message.turnId);
      }
    }
    if (activeLatestTurnId) {
      turnIds.add(activeLatestTurnId);
    }
    return turnIds;
  }, [activeLatestTurnId, activeThread?.messages]);
  const workLogVisibleTurnIds = useStableValue<ReadonlySet<TurnId>>(
    derivedWorkLogVisibleTurnIds,
    setsEqual,
  );
  const rawWorkLogEntries = useMemo(
    () =>
      deriveWorkLogEntries(threadActivities, activeLatestTurnId ?? undefined, {
        visibleTurnIds: workLogVisibleTurnIds,
        activeTurnId: latestTurnLive ? activeLatestTurnId : null,
        activeTurnStartedAt: activeLatestTurnStartedAt,
        latestTurnState: activeLatestTurnState,
        latestTurnCompletedAt: activeLatestTurnCompletedAt,
        translate: t,
        keepMissingCheckpointNotices,
      }),
    [
      activeLatestTurnCompletedAt,
      activeLatestTurnId,
      activeLatestTurnStartedAt,
      activeLatestTurnState,
      latestTurnLive,
      keepMissingCheckpointNotices,
      threadActivities,
      workLogVisibleTurnIds,
      t,
    ],
  );
  const hasWorkLogSubagents = useMemo(
    () => rawWorkLogEntries.some((entry) => (entry.subagents?.length ?? 0) > 0),
    [rawWorkLogEntries],
  );
  const relevantWorkLogThreads = useStore(
    useMemo(
      () =>
        createRelevantWorkLogThreadsSelector({
          workEntries: rawWorkLogEntries,
          parentThreadId: activeThread?.id ?? null,
          enabled: hasWorkLogSubagents,
        }),
      [activeThread?.id, hasWorkLogSubagents, rawWorkLogEntries],
    ),
  );
  const enrichedWorkLogEntries = useMemo(
    () =>
      hasWorkLogSubagents
        ? enrichSubagentWorkEntries(
            rawWorkLogEntries,
            relevantWorkLogThreads,
            activeThread?.id ?? null,
            threadActivities,
          )
        : rawWorkLogEntries,
    [
      activeThread?.id,
      hasWorkLogSubagents,
      rawWorkLogEntries,
      relevantWorkLogThreads,
      threadActivities,
    ],
  );
  const workLogEntries = useMemo(
    () => foldSubagentRunWorkEntries(enrichedWorkLogEntries),
    [enrichedWorkLogEntries],
  );
  const subagentSource = useSubagentStripSource({
    activeThread,
    latestTurnSettled,
    activeRawWorkLogEntries: rawWorkLogEntries,
  });
  const {
    backgroundedSubagentToolUseIds,
    stripLiveTurnId,
    stripSourceThreadId,
    stripWorkLogEntries,
    subagentParentRow,
    viewedSubagentThreadId,
  } = subagentSource;
  const composerSubagentStripItems = useMemo(
    () =>
      deriveComposerSubagentStripItems({
        workEntries: stripWorkLogEntries,
        liveTurnId: stripLiveTurnId,
        backgroundedProviderThreadIds: backgroundedSubagentToolUseIds,
        viewedThreadId: viewedSubagentThreadId,
        parentRow: subagentParentRow,
      }),
    [
      backgroundedSubagentToolUseIds,
      stripLiveTurnId,
      stripWorkLogEntries,
      subagentParentRow,
      viewedSubagentThreadId,
    ],
  );
  const subagentRoster = useSubagentRoster(subagentSource);
  const subagentRootSessionStatus =
    (subagentSource.stripParentThread ?? activeThread)?.session?.orchestrationStatus ?? null;
  const subagentRuntimeRetired = isSessionRuntimeRetired(subagentRootSessionStatus);
  const stripTaskEnds = useMemo(
    () => deriveSubagentTaskEnds(subagentSource.stripSourceActivities),
    [subagentSource.stripSourceActivities],
  );
  const isSubagentThreadView = Boolean(activeThread?.parentThreadId);
  const subagentRunParentId = activeThread?.parentThreadId ?? activeThreadId;
  const subagentRunLiveTurnId = latestTurnLive ? activeLatestTurnId : null;
  const subagentTaskEnds = useMemo(() => {
    if (!isSubagentThreadView || threadActivities === subagentSource.stripSourceActivities) {
      return stripTaskEnds;
    }
    const ownTaskEnds = deriveSubagentTaskEnds(threadActivities);
    return ownTaskEnds.size === 0 ? stripTaskEnds : new Map([...stripTaskEnds, ...ownTaskEnds]);
  }, [isSubagentThreadView, stripTaskEnds, subagentSource.stripSourceActivities, threadActivities]);
  const subagentCardScan = useMemo(
    () =>
      scanSubagentRunCards({
        entries: workLogEntries,
        threads: relevantWorkLogThreads,
        parentThreadId: subagentRunParentId,
        liveTurnId: subagentRunLiveTurnId,
        taskEndByToolUseId: subagentTaskEnds,
        backgroundedProviderThreadIds: backgroundedSubagentToolUseIds,
        runtimeRetired: subagentRuntimeRetired,
      }),
    [
      backgroundedSubagentToolUseIds,
      relevantWorkLogThreads,
      subagentRunLiveTurnId,
      subagentRunParentId,
      subagentRuntimeRetired,
      subagentTaskEnds,
      workLogEntries,
    ],
  );
  const subagentThreadRunRow = useMemo(
    () =>
      activeThread?.parentThreadId && activeThreadId
        ? findLatestSubagentThreadRun({
            entries: foldSubagentRunWorkEntries(stripWorkLogEntries),
            threads: subagentSource.stripRelevantWorkLogThreads,
            parentThreadId: stripSourceThreadId,
            liveTurnId: stripLiveTurnId,
            childThreadId: activeThreadId,
            taskEndByToolUseId: stripTaskEnds,
            backgroundedProviderThreadIds: backgroundedSubagentToolUseIds,
            runtimeRetired: subagentRuntimeRetired,
          })
        : null,
    [
      activeThread?.parentThreadId,
      activeThreadId,
      stripWorkLogEntries,
      subagentSource.stripRelevantWorkLogThreads,
      stripSourceThreadId,
      stripLiveTurnId,
      stripTaskEnds,
      backgroundedSubagentToolUseIds,
      subagentRuntimeRetired,
    ],
  );
  const workflowSubagentThreadsByToolUseId = useMemo(() => {
    const refs = new Map<string, WorkflowSubagentThreadRef>();
    for (const entry of enrichedWorkLogEntries) {
      for (const subagent of entry.subagents ?? []) {
        if (!subagent.providerThreadId) {
          continue;
        }
        refs.set(subagent.providerThreadId, {
          threadId: subagent.resolvedThreadId ?? subagent.threadId,
          model: subagent.model,
          effort: subagent.effort,
        });
      }
    }
    return refs;
  }, [enrichedWorkLogEntries]);
  const workflowRunUiThreadState = useWorkflowRunUiThreadState(activeThreadId);
  const pausedWorkflowTaskIds = useMemo(
    () => new Set(workflowRunUiThreadState.pausedByUser),
    [workflowRunUiThreadState.pausedByUser],
  );
  const dismissedWorkflowTaskIds = useMemo(
    () => new Set(workflowRunUiThreadState.dismissed),
    [workflowRunUiThreadState.dismissed],
  );
  const workflowRunState = useMemo(
    () =>
      deriveWorkflowRunState({
        activities: threadActivities,
        subagentThreadsByToolUseId: workflowSubagentThreadsByToolUseId,
        pausedByUserTaskIds: pausedWorkflowTaskIds,
        dismissedTaskIds: dismissedWorkflowTaskIds,
      }),
    [
      threadActivities,
      workflowSubagentThreadsByToolUseId,
      pausedWorkflowTaskIds,
      dismissedWorkflowTaskIds,
    ],
  );
  return {
    workLogEntries,
    subagentRunThreads: relevantWorkLogThreads,
    backgroundedSubagentToolUseIds,
    subagentTaskEnds,
    subagentRuntimeRetired,
    subagentRunParentId,
    subagentRunLiveTurnId,
    subagentCardScan,
    subagentRootSessionStatus,
    subagentThreadRunRow,
    composerSubagentStripItems,
    subagentRoster,
    stripSourceThreadId,
    workflowRunState,
  };
}
