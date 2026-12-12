import {
  INLINE_VISUAL_ACTIVITY_KIND,
  InlineVisualActivityPayload,
  type OrchestrationThreadActivity,
  type ThreadId,
} from "@synara/contracts";
import { Schema } from "effect";
import type { AppState } from "~/storeState";
import { useRightDockStore } from "~/rightDockStore";

const isVisual = Schema.is(InlineVisualActivityPayload);
function artifactFromActivity(activity: OrchestrationThreadActivity | undefined) {
  if (activity?.kind !== INLINE_VISUAL_ACTIVITY_KIND) return null;
  const { payload } = activity;
  return isVisual(payload) && payload.format === "artifact" && payload.artifactId ? payload : null;
}

export function latestArtifact(state: AppState, threadId: ThreadId, artifactId: string) {
  const ids = state.activityIdsByThreadId?.[threadId];
  const activities = state.activityByThreadId?.[threadId];
  if (!ids || !activities) return null;
  for (let i = ids.length - 1; i >= 0; i--) {
    const site = artifactFromActivity(activities[ids[i]!]);
    if (site?.artifactId === artifactId) return site;
  }
  return null;
}

export function openArtifactPane(threadId: ThreadId, artifactId: string) {
  useRightDockStore.getState().openPane(threadId, { kind: "artifact", artifactId });
}

// Only a live write asks to open the pane. Snapshots and replay still update
// the open document, and closing a pane lasts for the rest of that turn.
export function createArtifactPaneOpener() {
  const surfaced = new Map<ThreadId, string>();
  return (threadId: ThreadId, activity: OrchestrationThreadActivity) => {
    const site = artifactFromActivity(activity);
    if (!site?.artifactId || !activity.turnId || surfaced.get(threadId) === activity.turnId) return;
    if (surfaced.size >= 256) surfaced.delete(surfaced.keys().next().value!);
    surfaced.set(threadId, activity.turnId);
    openArtifactPane(threadId, site.artifactId);
  };
}
