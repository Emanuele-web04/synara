import {
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
  type OrchestrationShellSnapshot,
  type OrchestrationShellStreamItem,
  type OrchestrationThreadDetailSnapshot,
  type OrchestrationThreadShell,
  type OrchestrationThreadStreamItem,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  createCompactShellStreamDecoder,
  createCompactShellStreamEncoder,
  createCompactThreadStreamDecoder,
  createCompactThreadStreamEncoder,
} from "./wsCompactWire";

const THREAD_ID = ThreadId.makeUnsafe("thread-compact-test-001");
const PROJECT_ID = ProjectId.makeUnsafe("project-compact-test-001");
const TURN_ID = TurnId.makeUnsafe("turn-compact-test-001");
const MSG_ID = MessageId.makeUnsafe("msg-compact-test-001");
const TS = "2026-12-15T12:00:00.000Z";

function makeThreadShell(overrides?: Record<string, unknown>): OrchestrationThreadShell {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Compact wire test thread",
    modelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
    runtimeMode: "full-access",
    interactionMode: "default",
    envMode: "local",
    branch: "main",
    worktreePath: null,
    workingDirectory: null,
    associatedWorktreePath: null,
    associatedWorktreeBranch: null,
    associatedWorktreeRef: null,
    createBranchFlowCompleted: false,
    isPinned: false,
    parentThreadId: null,
    creationSource: null,
    sourceThreadId: null,
    sourceTurnId: null,
    gatewayOperationId: null,
    gatewayOperationIndex: null,
    subagentAgentId: null,
    subagentNickname: null,
    subagentRole: null,
    forkSourceThreadId: null,
    sidechatSourceThreadId: null,
    sidechatContext: null,
    sidechatLastActivityAt: null,
    sidechatExpiredAt: null,
    lastKnownPr: null,
    pullRequests: [],
    latestTurn: {
      turnId: TURN_ID,
      state: "running",
      requestedAt: TS,
      startedAt: TS,
      completedAt: null,
      assistantMessageId: MSG_ID,
      sourceProposedPlan: null,
    },
    latestUserMessageAt: TS,
    latestHumanMessageAt: TS,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    createdAt: TS,
    updatedAt: TS,
    archivedAt: null,
    settledAt: null,
    usageLimitRecoverySource: null,
    usageLimitRecovery: null,
    usageLimitRecoveryCancelledAt: null,
    usageLimitRecoveryCancelledTurnId: null,
    usageLimitRecoveryLastResetAt: null,
    snoozedUntil: null,
    snoozeReminderAt: null,
    handoff: null,
    goal: "",
    goalStartedAt: null,
    goalPausedAt: null,
    session: {
      threadId: THREAD_ID,
      status: "running",
      providerName: "claudeAgent",
      runtimeMode: "full-access",
      activeTurnId: TURN_ID,
      lastError: null,
      updatedAt: TS,
    },
    pendingBackgroundTaskCount: 0,
    latestReplyPreview: "Working on wire compaction...",
    ...overrides,
  } as unknown as OrchestrationThreadShell;
}

describe("wsCompactWire", () => {
  it("round-trips shell snapshots and sparse thread-upserted patches losslessly", () => {
    const encoder = createCompactShellStreamEncoder();
    const decoder = createCompactShellStreamDecoder();
    const baseThread = makeThreadShell();
    const snapshot: OrchestrationShellSnapshot = {
      snapshotSequence: 100,
      spaces: [],
      projects: [
        {
          id: PROJECT_ID,
          title: "synara",
          workspaceRoot: "/code/synara",
          defaultModelSelection: { provider: "claudeAgent", model: "claude-opus-4-6" },
          scripts: [],
          createdAt: TS,
          updatedAt: TS,
        },
      ],
      threads: [baseThread],
      updatedAt: TS,
    } as unknown as OrchestrationShellSnapshot;

    const snapItem: OrchestrationShellStreamItem = { kind: "snapshot", snapshot };
    const encodedSnap = encoder.encode(snapItem);
    const decodedSnap = decoder.decode(JSON.parse(JSON.stringify(encodedSnap)));
    expect(decodedSnap).toStrictEqual(snapItem);
    expect(JSON.stringify(encodedSnap).length).toBeLessThan(JSON.stringify(snapItem).length * 0.55);

    const updatedThread = makeThreadShell({
      updatedAt: "2026-12-15T12:00:05.000Z",
      session: {
        ...baseThread.session,
        status: "ready",
        activeTurnId: null,
        updatedAt: "2026-12-15T12:00:05.000Z",
      },
      latestTurn: {
        ...baseThread.latestTurn,
        state: "completed",
        completedAt: "2026-12-15T12:00:05.000Z",
      },
    });
    const upsertItem: OrchestrationShellStreamItem = {
      kind: "thread-upserted",
      sequence: 105,
      thread: updatedThread,
    };
    const encodedPatch = encoder.encode(upsertItem);
    const decodedPatch = decoder.decode(JSON.parse(JSON.stringify(encodedPatch)));
    expect(decodedPatch).toStrictEqual(upsertItem);
    expect(JSON.stringify(encodedPatch).length).toBeLessThan(
      JSON.stringify(upsertItem).length * 0.2,
    );
  });

  it("preserves omitted optional keys distinct from explicit default null values", () => {
    const encoder = createCompactShellStreamEncoder();
    const decoder = createCompactShellStreamDecoder();
    const sparseThread = {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Sparse",
      updatedAt: TS,
      createdAt: TS,
      // Intentionally omit worktreePath/parentThreadId/etc.
    } as unknown as OrchestrationThreadShell;
    const item: OrchestrationShellStreamItem = {
      kind: "thread-upserted",
      sequence: 10,
      thread: sparseThread,
    };
    const decoded = decoder.decode(JSON.parse(JSON.stringify(encoder.encode(item))));
    expect(decoded).toStrictEqual(item);
  });

  it("deduplicates message text/textSegments and repeated tool inputs in thread detail snapshots", () => {
    const encoder = createCompactThreadStreamEncoder(THREAD_ID);
    const decoder = createCompactThreadStreamDecoder(THREAD_ID);
    const seg1 = "First long assistant paragraph. ".repeat(40);
    const seg2 = "Second long assistant paragraph. ".repeat(40);
    const sharedToolInput = {
      file_path: "/code/synara/apps/server/src/wsRpc.ts",
      old_string: "x".repeat(600),
      new_string: "y".repeat(600),
    };
    const snapshot: OrchestrationThreadDetailSnapshot = {
      snapshotSequence: 200,
      historyRevisionSequence: 200,
      thread: {
        ...makeThreadShell(),
        messages: [
          {
            id: MSG_ID,
            role: "assistant",
            text: seg1 + seg2,
            textSegments: [
              { sequence: 0, startedAt: TS, endedAt: TS, text: seg1 },
              { sequence: 1, startedAt: TS, endedAt: TS, text: seg2 },
            ],
            turnId: TURN_ID,
            streaming: false,
            source: "native",
            createdAt: TS,
            updatedAt: TS,
          },
          // Mismatched text vs segments must still round-trip losslessly
          {
            id: MessageId.makeUnsafe("msg-mismatch"),
            role: "assistant",
            text: "custom-override",
            textSegments: [{ sequence: 0, startedAt: TS, endedAt: TS, text: "different" }],
            turnId: TURN_ID,
            streaming: false,
            source: "native",
            createdAt: TS,
            updatedAt: TS,
          },
        ],
        activities: [
          {
            id: EventId.makeUnsafe("act-1"),
            tone: "tool",
            kind: "tool.started",
            summary: "Edit wsRpc.ts",
            payload: { toolCallId: "toolu_1", input: sharedToolInput, status: "inProgress" },
            turnId: TURN_ID,
            sequence: 198,
            createdAt: TS,
          },
          {
            id: EventId.makeUnsafe("act-2"),
            tone: "tool",
            kind: "tool.updated",
            summary: "Edit wsRpc.ts",
            payload: { toolCallId: "toolu_1", input: sharedToolInput, status: "inProgress" },
            turnId: TURN_ID,
            sequence: 199,
            createdAt: TS,
          },
          {
            id: EventId.makeUnsafe("act-3"),
            tone: "tool",
            kind: "tool.completed",
            summary: "Edit wsRpc.ts",
            payload: { toolCallId: "toolu_1", input: sharedToolInput, status: "completed" },
            turnId: TURN_ID,
            sequence: 200,
            createdAt: TS,
          },
        ],
        proposedPlans: [],
        checkpoints: [],
        pinnedMessages: [],
        pendingInteractions: [],
      },
    } as unknown as OrchestrationThreadDetailSnapshot;

    const item: OrchestrationThreadStreamItem = { kind: "snapshot", snapshot };
    const encoded = encoder.encode(item);
    const decoded = decoder.decode(JSON.parse(JSON.stringify(encoded)));
    expect(decoded).toStrictEqual(item);
    expect(JSON.stringify(encoded).length).toBeLessThan(JSON.stringify(item).length * 0.55);
  });

  it("delta-encodes cumulative reasoning previews and elides repeated assistant completion text", () => {
    const encoder = createCompactThreadStreamEncoder(THREAD_ID);
    const decoder = createCompactThreadStreamDecoder(THREAD_ID);
    const reasoningId = EventId.makeUnsafe("act-reasoning");

    let rawBytes = 0;
    let compactBytes = 0;

    // 20 cumulative reasoning previews
    let reasoning = "";
    for (let i = 0; i < 20; i += 1) {
      reasoning += `Thinking step ${i}: analyzing transport protocol framing details. `;
      const event: OrchestrationEvent = {
        sequence: 300 + i,
        eventId: EventId.makeUnsafe(`evt-r-${i}`),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: TS,
        commandId: `cmd-r-${i}`,
        causationEventId: null,
        correlationId: `cmd-r-${i}`,
        metadata: {},
        type: "thread.activity-appended",
        payload: {
          threadId: THREAD_ID,
          activity: {
            id: reasoningId,
            tone: "info",
            kind: "task.progress",
            summary: "Thinking",
            payload: { itemType: "reasoning", status: "inProgress", detail: reasoning },
            turnId: TURN_ID,
            sequence: 300 + i,
            createdAt: TS,
          },
        },
      } as unknown as OrchestrationEvent;
      const item: OrchestrationThreadStreamItem = { kind: "event", event };
      const encoded = encoder.encode(item);
      rawBytes += JSON.stringify(item).length;
      compactBytes += JSON.stringify(encoded).length;
      expect(decoder.decode(JSON.parse(JSON.stringify(encoded)))).toStrictEqual(item);
    }

    // 10 streaming assistant deltas + final completion resending full text
    let fullText = "";
    for (let i = 0; i < 10; i += 1) {
      const delta = `Assistant delta chunk #${i} with technical explanation. `;
      fullText += delta;
      const event: OrchestrationEvent = {
        sequence: 320 + i,
        eventId: EventId.makeUnsafe(`evt-d-${i}`),
        aggregateKind: "thread",
        aggregateId: THREAD_ID,
        occurredAt: TS,
        commandId: `cmd-d-${i}`,
        causationEventId: null,
        correlationId: `cmd-d-${i}`,
        metadata: {},
        type: "thread.message-sent",
        payload: {
          threadId: THREAD_ID,
          messageId: MSG_ID,
          role: "assistant",
          text: delta,
          turnId: TURN_ID,
          streaming: true,
          source: "native",
          createdAt: TS,
          updatedAt: TS,
        },
      } as unknown as OrchestrationEvent;
      const item: OrchestrationThreadStreamItem = { kind: "event", event };
      const encoded = encoder.encode(item);
      rawBytes += JSON.stringify(item).length;
      compactBytes += JSON.stringify(encoded).length;
      expect(decoder.decode(JSON.parse(JSON.stringify(encoded)))).toStrictEqual(item);
    }

    const completeEvent: OrchestrationEvent = {
      sequence: 330,
      eventId: EventId.makeUnsafe("evt-complete"),
      aggregateKind: "thread",
      aggregateId: THREAD_ID,
      occurredAt: TS,
      commandId: "cmd-complete",
      causationEventId: null,
      correlationId: "cmd-complete",
      metadata: {},
      type: "thread.message-sent",
      payload: {
        threadId: THREAD_ID,
        messageId: MSG_ID,
        role: "assistant",
        text: fullText,
        turnId: TURN_ID,
        streaming: false,
        source: "native",
        createdAt: TS,
        updatedAt: TS,
      },
    } as unknown as OrchestrationEvent;
    const completeItem: OrchestrationThreadStreamItem = { kind: "event", event: completeEvent };
    const encodedComplete = encoder.encode(completeItem);
    rawBytes += JSON.stringify(completeItem).length;
    compactBytes += JSON.stringify(encodedComplete).length;
    expect(JSON.stringify(encodedComplete)).not.toContain(fullText);
    expect(decoder.decode(JSON.parse(JSON.stringify(encodedComplete)))).toStrictEqual(completeItem);

    expect(compactBytes).toBeLessThan(rawBytes * 0.35);
  });

  it("preserves arbitrary activity.payload keys named $ir or $dd without collision", () => {
    const encoder = createCompactThreadStreamEncoder(THREAD_ID);
    const decoder = createCompactThreadStreamDecoder(THREAD_ID);
    const sharedInput = { file: "wsCompactWire.ts", $ir: "user-val", $dd: 42 };
    const mkEvent = (seq: number, detail: string): OrchestrationThreadStreamItem =>
      ({
        kind: "event",
        event: {
          sequence: seq,
          eventId: EventId.makeUnsafe(`evt-col-${seq}`),
          aggregateKind: "thread",
          aggregateId: THREAD_ID,
          occurredAt: TS,
          commandId: `cmd-${seq}`,
          causationEventId: null,
          correlationId: `cmd-${seq}`,
          metadata: {},
          type: "thread.activity-appended",
          payload: {
            threadId: THREAD_ID,
            activity: {
              id: EventId.makeUnsafe("act-col"),
              tone: "tool",
              kind: "tool.updated",
              summary: "Inspect",
              payload: {
                toolCallId: "toolu_col",
                input: sharedInput,
                detail,
                $ir: "keep-me",
                $dd: "keep-me-too",
              },
              turnId: TURN_ID,
              sequence: seq,
              createdAt: TS,
            },
          },
        },
      }) as unknown as OrchestrationThreadStreamItem;

    const first = mkEvent(1, "prefix");
    const second = mkEvent(2, "prefix-and-more");
    expect(decoder.decode(JSON.parse(JSON.stringify(encoder.encode(first))))).toStrictEqual(first);
    expect(decoder.decode(JSON.parse(JSON.stringify(encoder.encode(second))))).toStrictEqual(
      second,
    );
  });
});
