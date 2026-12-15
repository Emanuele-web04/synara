import { useTranslation } from "~/i18n";

import { ThreadId, type OrchestrationThreadActivity, type TurnId } from "@synara/contracts";
import { useEffect, useMemo } from "react";

import { deriveWorkLogEntries, isLatestTurnSettled, type WorkLogEntry } from "../../session-logic";
import { useStore } from "../../store";
import { createThreadSelector } from "../../storeSelectors";
import { retainThreadDetailSubscription } from "../../threadDetailSubscriptionRetention";
import type { Thread } from "../../types";
import { enrichSubagentWorkEntries, resolveComposerStripWorkLogEntries } from "../ChatView.logic";
import { createRelevantWorkLogThreadsSelector } from "../ChatView.selectors";
import {
  deriveEnvironmentSubagentRoster,
  EMPTY_ENVIRONMENT_SUBAGENT_ROSTER,
  type EnvironmentSubagentRoster,
} from "./environment/EnvironmentSubagentsSection.logic";

const EMPTY_ACTIVITIES: OrchestrationThreadActivity[] = [];

export interface SubagentParentRow {
  readonly threadId: ThreadId;
  readonly label: string | null;
}

export interface SubagentStripSource {
  stripParentThread: Thread | undefined;
  stripSourceThreadId: ThreadId | null;
  stripSourceActivities: ReadonlyArray<OrchestrationThreadActivity>;
  stripLiveTurnId: TurnId | null;
  stripWorkLogEntries: WorkLogEntry[];
  stripRelevantWorkLogThreads: ReadonlyArray<Thread>;
  hasStripWorkLogSubagents: boolean;
  backgroundedSubagentToolUseIds: ReadonlySet<string>;
  subagentParentRow: SubagentParentRow | null;
  viewedSubagentThreadId: ThreadId | null;
}

function collectBackgroundedSubagentToolUseIds(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): Set<string> {
  const toolUseIds = new Set<string>();
  for (const activity of activities) {
    if (activity.kind !== "task.updated") {
      continue;
    }
    const payload =
      activity.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : null;
    const toolUseId = typeof payload?.toolUseId === "string" ? payload.toolUseId : null;
    if (!toolUseId || typeof payload?.isBackgrounded !== "boolean") {
      continue;
    }
    if (payload.isBackgrounded) {
      toolUseIds.add(toolUseId);
    } else {
      toolUseIds.delete(toolUseId);
    }
  }
  return toolUseIds;
}

export function useSubagentStripSource(input: {
  activeThread: Thread | undefined;
  latestTurnSettled: boolean;
  activeRawWorkLogEntries?: WorkLogEntry[] | undefined;
}): SubagentStripSource {
  const { t } = useTranslation();

  const { activeThread, latestTurnSettled, activeRawWorkLogEntries } = input;
  const stripParentThreadId = activeThread?.parentThreadId ?? null;
  const stripParentThread = useStore(
    useMemo(() => createThreadSelector(stripParentThreadId), [stripParentThreadId]),
  );
  useEffect(() => {
    if (!stripParentThreadId) {
      return;
    }
    return retainThreadDetailSubscription(stripParentThreadId);
  }, [stripParentThreadId]);
  const sourceThread = stripParentThread ?? activeThread;
  const stripSourceThreadId = sourceThread?.id ?? null;
  const stripSourceActivities = sourceThread?.activities ?? EMPTY_ACTIVITIES;
  const sourceLatestTurn = sourceThread?.latestTurn ?? null;
  const stripSourceLatestTurnId = sourceLatestTurn?.turnId ?? null;
  const stripSourceLatestTurnState = sourceLatestTurn?.state ?? null;
  const stripSourceLatestTurnStartedAt = sourceLatestTurn?.startedAt ?? null;
  const stripSourceLatestTurnCompletedAt = sourceLatestTurn?.completedAt ?? null;
  const sourceMessages = sourceThread?.messages;
  const stripVisibleTurnIds = useMemo(() => {
    const turnIds = new Set<TurnId>();
    for (const message of sourceMessages ?? []) {
      if (message.turnId) {
        turnIds.add(message.turnId);
      }
    }
    if (stripSourceLatestTurnId) {
      turnIds.add(stripSourceLatestTurnId);
    }
    return turnIds;
  }, [sourceMessages, stripSourceLatestTurnId]);
  const stripLiveTurnId = stripParentThread
    ? isLatestTurnSettled(stripParentThread.latestTurn, stripParentThread.session ?? null)
      ? null
      : stripSourceLatestTurnId
    : latestTurnSettled
      ? null
      : stripSourceLatestTurnId;
  const reusesActiveEntries =
    stripParentThread === undefined && activeRawWorkLogEntries !== undefined;
  const stripRawWorkLogEntries = useMemo(
    () =>
      resolveComposerStripWorkLogEntries({
        hasDistinctParentSource: !reusesActiveEntries,
        activeWorkLogEntries: activeRawWorkLogEntries ?? [],
        deriveParentWorkLogEntries: () =>
          deriveWorkLogEntries(stripSourceActivities, stripSourceLatestTurnId ?? undefined, {
            visibleTurnIds: stripVisibleTurnIds,
            activeTurnId: stripLiveTurnId,
            activeTurnStartedAt: stripSourceLatestTurnStartedAt,
            latestTurnState: stripSourceLatestTurnState,
            latestTurnCompletedAt: stripSourceLatestTurnCompletedAt,
            translate: t,
          }),
      }),
    [
      activeRawWorkLogEntries,
      reusesActiveEntries,
      stripLiveTurnId,
      stripSourceActivities,
      stripSourceLatestTurnCompletedAt,
      stripSourceLatestTurnId,
      stripSourceLatestTurnStartedAt,
      stripSourceLatestTurnState,
      stripVisibleTurnIds,
      t,
    ],
  );
  const hasStripWorkLogSubagents = useMemo(
    () => stripRawWorkLogEntries.some((entry) => (entry.subagents?.length ?? 0) > 0),
    [stripRawWorkLogEntries],
  );
  const stripRelevantWorkLogThreads = useStore(
    useMemo(
      () =>
        createRelevantWorkLogThreadsSelector({
          workEntries: stripRawWorkLogEntries,
          parentThreadId: stripSourceThreadId,
          enabled: hasStripWorkLogSubagents,
        }),
      [stripSourceThreadId, hasStripWorkLogSubagents, stripRawWorkLogEntries],
    ),
  );
  const stripWorkLogEntries = useMemo(
    () =>
      hasStripWorkLogSubagents
        ? enrichSubagentWorkEntries(
            stripRawWorkLogEntries,
            stripRelevantWorkLogThreads,
            stripSourceThreadId,
            stripSourceActivities,
          )
        : stripRawWorkLogEntries,
    [
      stripSourceThreadId,
      hasStripWorkLogSubagents,
      stripRawWorkLogEntries,
      stripRelevantWorkLogThreads,
      stripSourceActivities,
    ],
  );
  const liveSubagentThreadIdsKey = useMemo(() => {
    if (!hasStripWorkLogSubagents) {
      return "";
    }
    const threadIds = new Set<string>();
    for (const entry of stripWorkLogEntries) {
      for (const subagent of entry.subagents ?? []) {
        if (subagent.isActive && subagent.resolvedThreadId) {
          threadIds.add(subagent.resolvedThreadId);
        }
      }
    }
    return [...threadIds].toSorted().join("\n");
  }, [stripWorkLogEntries, hasStripWorkLogSubagents]);
  useEffect(() => {
    if (!liveSubagentThreadIdsKey) {
      return;
    }
    const releases = liveSubagentThreadIdsKey
      .split("\n")
      .map((threadId) => retainThreadDetailSubscription(ThreadId.makeUnsafe(threadId)));
    return () => {
      for (const release of releases) {
        release();
      }
    };
  }, [liveSubagentThreadIdsKey]);
  const backgroundedSubagentToolUseIds = useMemo(
    () => collectBackgroundedSubagentToolUseIds(stripSourceActivities),
    [stripSourceActivities],
  );
  const loadedStripParentThreadId = stripParentThread?.id ?? null;
  const stripParentThreadTitle = stripParentThread?.title ?? null;
  const subagentParentRow = useMemo(
    () =>
      loadedStripParentThreadId
        ? { threadId: loadedStripParentThreadId, label: stripParentThreadTitle }
        : null,
    [loadedStripParentThreadId, stripParentThreadTitle],
  );

  return {
    stripParentThread,
    stripSourceThreadId,
    stripSourceActivities,
    stripLiveTurnId,
    stripWorkLogEntries,
    stripRelevantWorkLogThreads,
    hasStripWorkLogSubagents,
    backgroundedSubagentToolUseIds,
    subagentParentRow,
    viewedSubagentThreadId: stripParentThread ? (activeThread?.id ?? null) : null,
  };
}

export function useSubagentRoster(source: SubagentStripSource): EnvironmentSubagentRoster {
  const {
    backgroundedSubagentToolUseIds,
    hasStripWorkLogSubagents,
    stripSourceActivities,
    stripWorkLogEntries,
    viewedSubagentThreadId,
  } = source;
  return useMemo(
    () =>
      hasStripWorkLogSubagents
        ? deriveEnvironmentSubagentRoster({
            workEntries: stripWorkLogEntries,
            activities: stripSourceActivities,
            backgroundedProviderThreadIds: backgroundedSubagentToolUseIds,
            viewedThreadId: viewedSubagentThreadId,
          })
        : EMPTY_ENVIRONMENT_SUBAGENT_ROSTER,
    [
      backgroundedSubagentToolUseIds,
      hasStripWorkLogSubagents,
      stripSourceActivities,
      stripWorkLogEntries,
      viewedSubagentThreadId,
    ],
  );
}

export function useThreadSubagentRoster(threadId: ThreadId): {
  roster: EnvironmentSubagentRoster;
  source: SubagentStripSource;
} {
  const thread = useStore(useMemo(() => createThreadSelector(threadId), [threadId]));
  const source = useSubagentStripSource({
    activeThread: thread,
    latestTurnSettled: isLatestTurnSettled(thread?.latestTurn ?? null, thread?.session ?? null),
  });
  const roster = useSubagentRoster(source);
  return { roster, source };
}
