import { EventId, MessageId, OrchestrationEventType, ThreadId } from "@synara/contracts";
import type { OrchestrationEvent, OrchestrationThreadActivity } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  isShellRelevantEvent,
  keepLatestShellEventPerThread,
  SHELL_REPLAY_FILTER,
  shouldApplyDeferredThreadShellSummary,
  shouldPublishThreadShellForEvent,
} from "./threadShellEvents.ts";

const threadId = ThreadId.makeUnsafe("thread-shell-events");
const createdAt = "2026-07-09T00:00:00.000Z";

function event<TType extends OrchestrationEvent["type"]>(
  type: TType,
  payload: Extract<OrchestrationEvent, { type: TType }>["payload"],
): Extract<OrchestrationEvent, { type: TType }> {
  return {
    type,
    payload,
    sequence: 1,
    eventId: EventId.makeUnsafe(`event-${type}`),
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: createdAt,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
  } as Extract<OrchestrationEvent, { type: TType }>;
}

function activityEvent(
  kind: string,
  payload: OrchestrationThreadActivity["payload"] = {},
): Extract<OrchestrationEvent, { type: "thread.activity-appended" }> {
  return event("thread.activity-appended", {
    threadId,
    activity: {
      id: EventId.makeUnsafe(`activity-${kind}`),
      tone: "info",
      kind,
      summary: kind,
      payload,
      turnId: null,
      createdAt,
    },
  });
}

function messageEvent(input: {
  role: "user" | "assistant";
  streaming: boolean;
}): Extract<OrchestrationEvent, { type: "thread.message-sent" }> {
  return event("thread.message-sent", {
    threadId,
    messageId: MessageId.makeUnsafe(`message-${input.role}-${input.streaming}`),
    role: input.role,
    text: "text",
    turnId: null,
    streaming: input.streaming,
    source: "native",
    createdAt,
    updatedAt: createdAt,
  });
}

describe("thread shell event relevance", () => {
  it("drops telemetry and tool progress that cannot change the shell", () => {
    expect(shouldPublishThreadShellForEvent(activityEvent("context-window.updated"))).toBe(false);
    expect(shouldPublishThreadShellForEvent(activityEvent("account.rate-limits.updated"))).toBe(
      false,
    );
    expect(shouldPublishThreadShellForEvent(activityEvent("tool.updated"))).toBe(false);
    expect(
      shouldPublishThreadShellForEvent(messageEvent({ role: "assistant", streaming: true })),
    ).toBe(false);
  });

  it("keeps events that update shell fields or summary state", () => {
    expect(shouldPublishThreadShellForEvent(activityEvent("approval.requested"))).toBe(true);
    expect(shouldApplyDeferredThreadShellSummary(activityEvent("approval.requested"))).toBe(false);
    expect(shouldPublishThreadShellForEvent(messageEvent({ role: "user", streaming: false }))).toBe(
      true,
    );
    expect(
      shouldApplyDeferredThreadShellSummary(messageEvent({ role: "user", streaming: false })),
    ).toBe(true);
    expect(
      shouldPublishThreadShellForEvent(messageEvent({ role: "assistant", streaming: false })),
    ).toBe(true);
  });

  it("publishes activities that can change the pending background task count", () => {
    const backgroundNotice = activityEvent("runtime.warning", {
      nativeEventType: "background_tasks_changed",
      data: { tasks: [{ task_id: "task-1" }] },
    });
    const taskUpdated = activityEvent("task.updated", { taskId: "task-1", isBackgrounded: true });
    const taskCompleted = activityEvent("task.completed", { taskId: "task-1" });
    for (const relevant of [backgroundNotice, taskUpdated, taskCompleted]) {
      expect(shouldPublishThreadShellForEvent(relevant)).toBe(true);
      expect(shouldApplyDeferredThreadShellSummary(relevant)).toBe(false);
    }
  });

  it("does not publish per-delta task progress or unrelated runtime warnings", () => {
    expect(
      shouldPublishThreadShellForEvent(
        activityEvent("task.progress", { taskId: "task-1", isBackgrounded: true }),
      ),
    ).toBe(false);
    expect(
      shouldPublishThreadShellForEvent(activityEvent("runtime.warning", { message: "retrying" })),
    ).toBe(false);
    expect(shouldPublishThreadShellForEvent(activityEvent("task.started"))).toBe(false);
  });
});

describe("shell resume", () => {
  it("lets the journal read keep every event type the shell shows", () => {
    for (const type of OrchestrationEventType.literals) {
      const relevant = isShellRelevantEvent({
        type,
        aggregateKind: "thread",
        payload: { role: "user", activity: { kind: "approval.requested" } },
      } as unknown as OrchestrationEvent);
      if (relevant) expect(SHELL_REPLAY_FILTER.eventTypes).toContain(type);
    }
  });

  it("keeps the last upsert of each thread in place, and every removal and workspace event", () => {
    const at = (sequence: number, type: OrchestrationEvent["type"], id: string) =>
      ({
        sequence,
        type,
        aggregateKind: type.startsWith("project") ? "project" : "thread",
        aggregateId: id,
      }) as OrchestrationEvent;
    const events = [
      at(1, "project.created", "p"),
      at(2, "thread.created", "a"),
      at(3, "thread.created", "b"),
      at(4, "thread.meta-updated", "a"),
      at(5, "thread.deleted", "a"),
      at(6, "project.meta-updated", "p"),
      at(7, "thread.meta-updated", "b"),
      at(8, "thread.session-set", "c"),
    ];
    expect(keepLatestShellEventPerThread(events).map((entry) => entry.sequence)).toEqual([
      1, 4, 5, 6, 7, 8,
    ]);
  });
});
