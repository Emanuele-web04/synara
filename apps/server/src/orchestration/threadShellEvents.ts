import type { OrchestrationEvent } from "@synara/contracts";
import { isBackgroundTaskActivity } from "@synara/shared/backgroundTasks";
import type { OrchestrationEventReplayFilter } from "../persistence/Services/OrchestrationEventStore.ts";

const THREAD_SHELL_SUMMARY_ACTIVITY_KINDS = new Set([
  "approval.requested",
  "approval.resolved",
  "provider.approval.respond.failed",
  "user-input.requested",
  "user-input.resolved",
  "provider.user-input.respond.failed",
]);

export const THREAD_PROJECTION_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.claude-cache-set",
  "thread.created",
  "thread.meta-updated",
  "thread.pinned-message-added",
  "thread.pinned-message-removed",
  "thread.pinned-message-done-set",
  "thread.pinned-message-label-set",
  "thread.runtime-mode-set",
  "thread.interaction-mode-set",
  "thread.turn-start-requested",
  "thread.turn-interrupt-requested",
  "thread.session-stop-requested",
  "thread.session-set",
  "thread.turn-diff-completed",
  "thread.deleted",
  "thread.archived",
  "thread.unarchived",
  "thread.sidechat-activity-recorded",
  "thread.sidechat-expired",
]);

const OTHER_THREAD_SHELL_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.proposed-plan-upserted",
  "thread.approval-response-requested",
  "thread.user-input-response-requested",
  "thread.reverted",
  "thread.conversation-rolled-back",
  "thread.session-set",
  "thread.turn-diff-completed",
]);

export const DEFERRED_THREAD_SHELL_SUMMARY_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "thread.message-sent",
  "thread.proposed-plan-upserted",
  "thread.reverted",
  "thread.conversation-rolled-back",
  "thread.session-set",
  "thread.turn-diff-completed",
]);

export function shouldApplyThreadsProjection(event: OrchestrationEvent): boolean {
  return THREAD_PROJECTION_EVENT_TYPES.has(event.type);
}

/** The pending-interaction projector owns settlement state and keeps counts atomically; keeping them out avoids rescanning activity history. */
export function shouldApplyDeferredThreadShellSummary(event: OrchestrationEvent): boolean {
  if (!DEFERRED_THREAD_SHELL_SUMMARY_EVENT_TYPES.has(event.type)) {
    return false;
  }
  return event.type !== "thread.message-sent" || event.payload.role === "user";
}

export function shouldPublishThreadShellForEvent(event: OrchestrationEvent): boolean {
  if (shouldApplyThreadsProjection(event) || OTHER_THREAD_SHELL_EVENT_TYPES.has(event.type)) {
    return true;
  }
  if (event.type === "thread.message-sent") {
    return event.payload.role === "user" || event.payload.streaming === false;
  }
  if (event.type === "thread.activity-appended") {
    const { activity } = event.payload;
    return (
      THREAD_SHELL_SUMMARY_ACTIVITY_KINDS.has(activity.kind) || isBackgroundTaskActivity(activity)
    );
  }
  return false;
}

const WORKSPACE_SHELL_EVENT_TYPES = new Set<OrchestrationEvent["type"]>([
  "space.created",
  "space.meta-updated",
  "space.order-updated",
  "space.deleted",
  "project.created",
  "project.meta-updated",
  "project.deleted",
]);

export function isShellRelevantEvent(event: OrchestrationEvent): boolean {
  return (
    WORKSPACE_SHELL_EVENT_TYPES.has(event.type) ||
    (event.aggregateKind === "thread" && shouldPublishThreadShellForEvent(event))
  );
}

/** Must let through every event `isShellRelevantEvent` keeps; it only spares a resume from decoding streamed text. */
export const SHELL_REPLAY_FILTER: OrchestrationEventReplayFilter = {
  eventTypes: [
    ...WORKSPACE_SHELL_EVENT_TYPES,
    ...THREAD_PROJECTION_EVENT_TYPES,
    ...OTHER_THREAD_SHELL_EVENT_TYPES,
    "thread.message-sent",
    "thread.activity-appended",
  ],
  activityKinds: [
    ...THREAD_SHELL_SUMMARY_ACTIVITY_KINDS,
    "task.updated",
    "task.completed",
    "runtime.warning",
  ],
  excludeStreamingReplies: true,
};

/** Every upsert carries the thread's current row, so only its last one matters; removals always stay. */
export function keepLatestShellEventPerThread(
  events: ReadonlyArray<OrchestrationEvent>,
): OrchestrationEvent[] {
  const seenThreadIds = new Set<string>();
  return events
    .toReversed()
    .filter((event) => {
      if (event.aggregateKind !== "thread" || event.type === "thread.deleted") return true;
      if (seenThreadIds.has(event.aggregateId)) return false;
      seenThreadIds.add(event.aggregateId);
      return true;
    })
    .toReversed();
}
