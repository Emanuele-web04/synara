// FILE: useSkillSubagentProgress.ts
// Purpose: Live progress of the subagent a running Claude `Skill` call forked
// (e.g. /code-review): its latest tool step and how many tool calls it made,
// so the Skill row shows the work instead of only a ticking clock.
// Layer: Chat transcript hook
// Exports: useSkillSubagentProgress, formatSkillSubagentProgress

import { ThreadId } from "@synara/contracts";
import { useEffect } from "react";

import { t as translate } from "~/i18n";

import { useStore } from "../../store";
import { selectThreadActivities } from "../../threadDerivation";
import { retainThreadDetailSubscription } from "../../threadDetailSubscriptionRetention";
import type { WorkLogEntry } from "../../session-logic";
import { localSubagentThreadId } from "../ChatView.selectors";
import { deriveSubagentToolProgress, type SubagentToolProgress } from "./SubagentRunCard.logic";

const EMPTY_ACTIVITIES: ReturnType<typeof selectThreadActivities> = [];

/**
 * The forked child is recorded as `subagent:<thread>:<tool call id>`. Skills
 * that run inline have no such thread, so they report no progress.
 */
export function useSkillSubagentProgress(input: {
  workEntry: Pick<WorkLogEntry, "toolName" | "toolCallId">;
  threadId: string | null | undefined;
  running: boolean;
}): SubagentToolProgress | null {
  const { workEntry, threadId, running } = input;
  const childThreadId =
    running && threadId && workEntry.toolName === "Skill" && workEntry.toolCallId
      ? localSubagentThreadId(ThreadId.makeUnsafe(threadId), workEntry.toolCallId)
      : null;

  // The child's activities only stream while something holds its detail.
  useEffect(() => {
    if (!childThreadId) return;
    return retainThreadDetailSubscription(childThreadId);
  }, [childThreadId]);

  const activities = useStore((state) =>
    childThreadId ? selectThreadActivities(state, childThreadId) : EMPTY_ACTIVITIES,
  );
  if (!childThreadId || activities.length === 0) {
    return null;
  }
  const progress = deriveSubagentToolProgress(activities);
  return progress.steps > 0 ? progress : null;
}

/** "23 steps · grep -n …": the count first, then the latest command or tool. */
export function formatSkillSubagentProgress(
  progress: SubagentToolProgress | null,
  t: typeof translate = translate,
): string | null {
  if (!progress) return null;
  return [
    t("chat:skillSubagentSteps", { count: progress.steps }),
    progress.action?.command ?? progress.action?.label,
  ]
    .filter(Boolean)
    .join(" · ");
}
