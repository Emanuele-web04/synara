// FILE: SkillSubagentProgress.tsx
// Purpose: Show live tool progress for the child a running Claude Skill forked.
// Layer: Chat transcript presentation
// Depends on: Native child ownership in ProviderRuntimeIngestion and thread detail retention.

import { ThreadId } from "@synara/contracts";
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { useTranslation } from "~/i18n";

import type { WorkLogEntry } from "../../session-logic";
import { useStore } from "../../store";
import { selectThreadActivities } from "../../threadDerivation";
import { retainThreadDetailSubscription } from "../../threadDetailSubscriptionRetention";
import { localSubagentThreadId } from "../ChatView.selectors";
import { deriveSubagentToolProgress } from "./SubagentRunCard.logic";

const NO_CHILD = {
  childThreadId: null,
  activities: [] as ReturnType<typeof selectThreadActivities>,
};

// Only a running Skill row needs to listen to the streaming store.
export function SkillSubagentProgress({
  workEntry,
  threadId,
  running,
}: {
  workEntry: Pick<WorkLogEntry, "toolName" | "toolCallId">;
  threadId: string | null | undefined;
  running: boolean;
}) {
  if (!running || !threadId || workEntry.toolName !== "Skill" || !workEntry.toolCallId) {
    return null;
  }
  return (
    <RunningSkillSubagentProgress
      threadId={ThreadId.makeUnsafe(threadId)}
      toolCallId={workEntry.toolCallId}
    />
  );
}

function RunningSkillSubagentProgress({
  threadId,
  toolCallId,
}: {
  threadId: ThreadId;
  toolCallId: string;
}) {
  const { t } = useTranslation();
  const { childThreadId, activities } = useStore(
    useShallow((state) => {
      const launcher = state.threadShellById?.[threadId];
      // Native descendants share the provider's root namespace. Other child
      // chats, such as Hub workers, own their provider runtime.
      const rootThreadId =
        launcher?.creationSource === "provider_native" || threadId.startsWith("subagent:")
          ? launcher?.parentThreadId
          : threadId;
      if (!rootThreadId) return NO_CHILD;

      const childThreadId = localSubagentThreadId(rootThreadId, toolCallId);
      const child = state.threadShellById?.[childThreadId];
      if (!child || child.parentThreadId !== rootThreadId) return NO_CHILD;

      // Ingestion can fall back to the root before it learns a nested launcher.
      if (
        child.sourceThreadId &&
        child.sourceThreadId !== rootThreadId &&
        child.sourceThreadId !== threadId
      ) {
        return NO_CHILD;
      }
      return { childThreadId, activities: selectThreadActivities(state, childThreadId) };
    }),
  );

  // Inline Skills never materialize a child and do not need a detail lease.
  useEffect(() => {
    if (!childThreadId) return;
    return retainThreadDetailSubscription(childThreadId);
  }, [childThreadId]);

  const { action, steps } = deriveSubagentToolProgress(activities);
  if (steps === 0) return null;
  const detail = action?.command ?? action?.label;
  return (
    <span data-skill-subagent-progress="true">
      {" · "}
      {t("chat:skillSubagentSteps", { count: steps })}
      {detail ? ` · ${detail}` : null}
    </span>
  );
}
