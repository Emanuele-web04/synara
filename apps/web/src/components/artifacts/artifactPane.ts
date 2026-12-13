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
  return isVisual(payload) &&
    (payload.format === "artifact" || payload.format === "website") &&
    payload.artifactId
    ? payload
    : null;
}

// Cards and the open dock subscribe to the same immutable thread history.
// Only scan once per activity change, even while the response is streaming.
export function artifactVisibleToOwner(
  site: InlineVisualActivityPayload,
  ownerScope: string | undefined,
) {
  return site.format !== "artifact" || (!!ownerScope && site.artifactOwnerScope === ownerScope);
}

const siteIndexes = new WeakMap<
  object,
  {
    ids: readonly string[];
    ownerScope: string | undefined;
    sites: Map<string, InlineVisualActivityPayload>;
  }
>();
export function latestArtifact(
  state: AppState,
  threadId: ThreadId,
  artifactId: string,
  ownerScope: string | undefined,
) {
  const ids = state.activityIdsByThreadId?.[threadId];
  const activities = state.activityByThreadId?.[threadId];
  if (!ids || !activities) return null;
  let index = siteIndexes.get(activities);
  if (index?.ids !== ids || index.ownerScope !== ownerScope) {
    const sites = new Map<string, InlineVisualActivityPayload>();
    for (const id of ids) {
      const site = artifactFromActivity(activities[id]);
      if (site?.artifactId && artifactVisibleToOwner(site, ownerScope))
        sites.set(site.artifactId, site);
    }
    index = { ids, ownerScope, sites };
    siteIndexes.set(activities, index);
  }
  return index.sites.get(artifactId) ?? null;
}

// A conversion copies the same local page. Keep its confirmation open across
// that one transition, but dismiss it on edits or an account change.
export function artifactPageKey(site: InlineVisualActivityPayload) {
  return site.format === "website" || site.converted ? site.artifactId : site.visualId;
}

export function openArtifactPane(threadId: ThreadId, artifactId: string) {
  useRightDockStore.getState().openPane(threadId, { kind: "artifact", artifactId });
}

// Only a live write asks to open the pane. Snapshots and replay still update
// the open document, and closing a pane lasts for the rest of that turn.
export function createArtifactPaneOpener() {
  const surfaced = new Map<ThreadId, string>();
  return (
    threadId: ThreadId,
    activity: OrchestrationThreadActivity,
    ownerScope: string | undefined,
  ) => {
    const site = artifactFromActivity(activity);
    if (
      site?.format !== "artifact" ||
      !artifactVisibleToOwner(site, ownerScope) ||
      site.converted ||
      !site.artifactId ||
      !activity.turnId ||
      surfaced.get(threadId) === activity.turnId
    )
      return;
    if (surfaced.size >= 256) surfaced.delete(surfaced.keys().next().value!);
    surfaced.set(threadId, activity.turnId);
    openArtifactPane(threadId, site.artifactId);
  };
}
