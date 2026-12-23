import type { OrchestrationEvent } from "@synara/contracts";

type ThreadMessageSentEvent = Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

function mergeThreadMessageSentEvents(
  previous: ThreadMessageSentEvent,
  event: ThreadMessageSentEvent,
): ThreadMessageSentEvent {
  const { segmentStartedAt, segmentSequence } = previous.payload;
  return {
    ...event,
    payload: {
      ...event.payload,
      attachments: event.payload.attachments ?? previous.payload.attachments,
      skills: event.payload.skills ?? previous.payload.skills,
      mentions: event.payload.mentions ?? previous.payload.mentions,
      ...(segmentStartedAt !== undefined ? { segmentStartedAt } : {}),
      ...(segmentSequence !== undefined ? { segmentSequence } : {}),
      createdAt: previous.payload.createdAt,
      text: previous.payload.text + event.payload.text,
    },
  };
}

export function isDeferrableBackgroundDomainEvent(
  event: OrchestrationEvent,
  isThreadVisible: boolean,
): boolean {
  if (isThreadVisible) {
    return false;
  }
  if (event.type === "thread.message-sent") {
    return event.payload.streaming === true && event.payload.role === "assistant";
  }
  return event.type === "thread.activity-appended";
}

/** Only unrelated threads may intervene between merged deltas; other events in the same thread are ordering barriers. */
export function coalesceOrchestrationUiEvents(
  events: ReadonlyArray<OrchestrationEvent>,
): OrchestrationEvent[] {
  const coalesced: OrchestrationEvent[] = [];
  const lastSlotByThread = new Map<string, number>();
  for (const event of events) {
    if (!("threadId" in event.payload)) {
      lastSlotByThread.clear();
    } else {
      const threadId = event.payload.threadId;
      const slot = lastSlotByThread.get(threadId);
      const previous = slot === undefined ? undefined : coalesced[slot];
      if (
        event.type === "thread.message-sent" &&
        previous?.type === "thread.message-sent" &&
        previous.payload.messageId === event.payload.messageId &&
        previous.payload.turnId === event.payload.turnId &&
        previous.payload.role === event.payload.role &&
        previous.payload.streaming &&
        event.payload.streaming &&
        // A delta that opens a new text segment must stay its own event, or its
        // text would be filed under the previous segment.
        event.payload.segmentStartedAt === undefined
      ) {
        coalesced[slot!] = mergeThreadMessageSentEvents(previous, event);
        continue;
      }
      lastSlotByThread.set(threadId, coalesced.length);
    }
    coalesced.push(event);
  }
  return coalesced;
}
