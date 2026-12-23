import {
  ApprovalRequestId,
  CommandId,
  EventId,
  MessageId,
  OrchestrationLatestTurn,
  OrchestrationMessage,
  OrchestrationPendingInteraction,
  OrchestrationProposedPlan,
  OrchestrationThreadActivity,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  approvalRequestKindFromRequestType,
  deriveThreadSummaryMetadata,
  maxIso,
} from "./threadSummary";

it.each([
  ["2026-01-01T00:00:00Z", "2026-01-01T00:00:00.500Z"],
  ["2026-01-01T00:00:00.5Z", "2026-01-01T00:00:00.5001Z"],
  ["2026-01-01T01:00:00+01:00", "2026-01-01T00:00:00.500Z"],
])("picks the later instant from %s and %s in either order", (earlier, later) => {
  expect(maxIso(earlier, later)).toBe(later);
  expect(maxIso(later, earlier)).toBe(later);
});

describe("approvalRequestKindFromRequestType", () => {
  it.each([
    ["command_execution_approval", "command"],
    ["exec_command_approval", "command"],
    ["file_read_approval", "file-read"],
    ["file_change_approval", "file-change"],
    ["apply_patch_approval", "file-change"],
    ["permissions_approval", "permissions"],
    ["tool_approval", "tool"],
    ["dynamic_tool_call", "tool"],
    ["unknown", null],
    [null, null],
  ] as const)("maps %s to %s", (requestType, expected) => {
    expect(approvalRequestKindFromRequestType(requestType)).toBe(expected);
  });
});

describe("deriveThreadSummaryMetadata", () => {
  it("retains the latest send and edit across mixed timestamp precision", () => {
    const later = "2026-01-01T00:00:00.500Z";
    const earlier = "2026-01-01T00:00:00Z";
    const summary = deriveThreadSummaryMetadata({
      messages: [
        { role: "user", createdAt: later, updatedAt: earlier },
        { role: "user", createdAt: earlier },
      ],
      activities: [],
      proposedPlans: [],
      latestTurn: null,
    });
    expect(summary.latestUserMessageAt).toBe(later);
    expect(summary.latestHumanMessageAt).toBe(later);
  });

  it("separates human sends from agent and automation messages, including legacy origins", () => {
    const messages = [
      { role: "user" as const, createdAt: "2026-09-17T10:00:00.000Z" },
      {
        role: "user" as const,
        dispatchOrigin: "user" as const,
        createdAt: "2026-09-17T10:01:00.000Z",
      },
      {
        role: "user" as const,
        dispatchOrigin: "agent" as const,
        createdAt: "2026-09-17T10:02:00.000Z",
      },
      {
        role: "user" as const,
        dispatchOrigin: "automation" as const,
        createdAt: "2026-09-17T10:03:00.000Z",
      },
    ];
    const summarize = (items: typeof messages) =>
      deriveThreadSummaryMetadata({
        messages: items,
        activities: [],
        proposedPlans: [],
        latestTurn: null,
      });
    expect(summarize(messages)).toMatchObject({
      latestUserMessageAt: "2026-09-17T10:03:00.000Z",
      latestHumanMessageAt: "2026-09-17T10:01:00.000Z",
    });
    expect(summarize(messages.slice(0, 1))).toMatchObject({
      latestHumanMessageAt: "2026-09-17T10:00:00.000Z",
    });
    expect(summarize(messages.slice(2))).toMatchObject({ latestHumanMessageAt: null });
  });

  it("derives sidebar summary metadata from thread state", () => {
    const messages: OrchestrationMessage[] = [
      {
        id: MessageId.makeUnsafe("message-1"),
        role: "assistant",
        text: "hello",
        turnId: TurnId.makeUnsafe("turn-1"),
        streaming: false,
        source: "native",
        createdAt: "2026-02-27T00:01:00.000Z",
        updatedAt: "2026-02-27T00:01:00.000Z",
      },
      {
        id: MessageId.makeUnsafe("message-2"),
        role: "user",
        text: "ship it",
        turnId: TurnId.makeUnsafe("turn-2"),
        streaming: false,
        source: "native",
        createdAt: "2026-02-27T00:03:00.000Z",
        updatedAt: "2026-02-27T00:03:00.000Z",
      },
    ];
    const activities: OrchestrationThreadActivity[] = [
      {
        id: EventId.makeUnsafe("activity-1"),
        tone: "approval",
        kind: "approval.requested",
        summary: "Approval requested",
        payload: {
          requestId: "approval-1",
          requestKind: "command",
        },
        sequence: 1,
        turnId: TurnId.makeUnsafe("turn-2"),
        createdAt: "2026-02-27T00:04:00.000Z",
      },
      {
        id: EventId.makeUnsafe("activity-2"),
        tone: "info",
        kind: "user-input.requested",
        summary: "Questions requested",
        payload: {
          requestId: "input-1",
          questions: [
            {
              id: "question-1",
              header: "Confirm",
              question: "Ship now?",
              options: [{ label: "Yes", description: "Ship it." }],
            },
          ],
        },
        sequence: 2,
        turnId: TurnId.makeUnsafe("turn-2"),
        createdAt: "2026-02-27T00:05:00.000Z",
      },
    ];
    const proposedPlans: OrchestrationProposedPlan[] = [
      {
        id: "plan-1",
        turnId: TurnId.makeUnsafe("turn-2"),
        planMarkdown: "- Ship it",
        implementedAt: null,
        implementationThreadId: null,
        createdAt: "2026-02-27T00:06:00.000Z",
        updatedAt: "2026-02-27T00:06:00.000Z",
      },
    ];
    const latestTurn: OrchestrationLatestTurn = {
      turnId: TurnId.makeUnsafe("turn-2"),
      state: "completed",
      requestedAt: "2026-02-27T00:02:00.000Z",
      startedAt: "2026-02-27T00:02:05.000Z",
      completedAt: "2026-02-27T00:06:30.000Z",
      assistantMessageId: null,
    };

    expect(
      deriveThreadSummaryMetadata({
        messages,
        activities,
        proposedPlans,
        latestTurn,
      }),
    ).toEqual({
      latestUserMessageAt: "2026-02-27T00:03:00.000Z",
      latestHumanMessageAt: "2026-02-27T00:03:00.000Z",
      hasPendingApprovals: true,
      hasPendingUserInput: true,
      hasActionableProposedPlan: true,
    });
  });

  it("drops stale pending requests once failure events mark them obsolete", () => {
    const activities: OrchestrationThreadActivity[] = [
      {
        id: EventId.makeUnsafe("activity-1"),
        tone: "approval",
        kind: "approval.requested",
        summary: "Approval requested",
        payload: {
          requestId: "approval-1",
          requestType: "exec_command_approval",
        },
        sequence: 1,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:01:00.000Z",
      },
      {
        id: EventId.makeUnsafe("activity-2"),
        tone: "error",
        kind: "provider.approval.respond.failed",
        summary: "Approval response failed",
        payload: {
          requestId: "approval-1",
          detail: "stale pending approval request",
        },
        sequence: 2,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:02:00.000Z",
      },
      {
        id: EventId.makeUnsafe("activity-3"),
        tone: "info",
        kind: "user-input.requested",
        summary: "Questions requested",
        payload: {
          requestId: "input-1",
          questions: [
            {
              id: "question-1",
              header: "Confirm",
              question: "Continue?",
              options: [{ label: "Yes", description: "Continue." }],
            },
          ],
        },
        sequence: 3,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:03:00.000Z",
      },
      {
        id: EventId.makeUnsafe("activity-4"),
        tone: "error",
        kind: "provider.user-input.respond.failed",
        summary: "User input response failed",
        payload: {
          requestId: "input-1",
          detail: "unknown pending user-input request",
        },
        sequence: 4,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:04:00.000Z",
      },
    ];

    expect(
      deriveThreadSummaryMetadata({
        messages: [],
        activities,
        proposedPlans: [],
        latestTurn: null,
      }),
    ).toEqual({
      latestUserMessageAt: null,
      latestHumanMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    });
  });

  it("orders unsorted activity arrays by sequence before replaying request lifecycles", () => {
    const activities: OrchestrationThreadActivity[] = [
      {
        id: EventId.makeUnsafe("activity-2"),
        tone: "approval",
        kind: "approval.resolved",
        summary: "Approval resolved",
        payload: { requestId: "approval-1" },
        sequence: 2,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:02:00.000Z",
      },
      {
        id: EventId.makeUnsafe("activity-1"),
        tone: "approval",
        kind: "approval.requested",
        summary: "Approval requested",
        payload: {
          requestId: "approval-1",
          requestType: "exec_command_approval",
        },
        sequence: 1,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:01:00.000Z",
      },
    ];

    expect(
      deriveThreadSummaryMetadata({
        messages: [],
        activities,
        proposedPlans: [],
        latestTurn: null,
      }),
    ).toMatchObject({ hasPendingApprovals: false });
  });

  it("keeps replacement requests open when an older runtime generation resolves", () => {
    const question = {
      id: "question-1",
      header: "Confirm",
      question: "Continue?",
      options: [{ label: "Yes", description: "Continue." }],
    };
    const activities: OrchestrationThreadActivity[] = [
      {
        id: EventId.makeUnsafe("approval-a"),
        tone: "approval",
        kind: "approval.requested",
        summary: "Approval requested",
        payload: {
          requestId: "reused-approval",
          requestKind: "command",
          lifecycleGeneration: "generation-a",
        },
        sequence: 1,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:01:00.000Z",
      },
      {
        id: EventId.makeUnsafe("approval-b"),
        tone: "approval",
        kind: "approval.requested",
        summary: "Approval requested",
        payload: {
          requestId: "reused-approval",
          requestKind: "command",
          lifecycleGeneration: "generation-b",
        },
        sequence: 2,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:02:00.000Z",
      },
      {
        id: EventId.makeUnsafe("approval-a-resolved"),
        tone: "info",
        kind: "approval.resolved",
        summary: "Approval resolved",
        payload: {
          requestId: "reused-approval",
          lifecycleGeneration: "generation-a",
        },
        sequence: 3,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:03:00.000Z",
      },
      {
        id: EventId.makeUnsafe("input-a"),
        tone: "info",
        kind: "user-input.requested",
        summary: "Questions requested",
        payload: {
          requestId: "reused-input",
          lifecycleGeneration: "generation-a",
          questions: [question],
        },
        sequence: 4,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:04:00.000Z",
      },
      {
        id: EventId.makeUnsafe("input-b"),
        tone: "info",
        kind: "user-input.requested",
        summary: "Questions requested",
        payload: {
          requestId: "reused-input",
          lifecycleGeneration: "generation-b",
          questions: [question],
        },
        sequence: 5,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:05:00.000Z",
      },
      {
        id: EventId.makeUnsafe("input-a-resolved"),
        tone: "info",
        kind: "user-input.resolved",
        summary: "User input resolved",
        payload: {
          requestId: "reused-input",
          lifecycleGeneration: "generation-a",
        },
        sequence: 6,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:06:00.000Z",
      },
    ];

    expect(
      deriveThreadSummaryMetadata({
        messages: [],
        activities,
        proposedPlans: [],
        latestTurn: null,
      }),
    ).toMatchObject({
      hasPendingApprovals: true,
      hasPendingUserInput: true,
    });
  });

  it("ignores malformed user-input questions that the UI could not render", () => {
    const activities: OrchestrationThreadActivity[] = [
      {
        id: EventId.makeUnsafe("activity-1"),
        tone: "info",
        kind: "user-input.requested",
        summary: "Questions requested",
        payload: {
          requestId: "input-1",
          questions: [
            {
              id: "question-1",
              header: "Confirm",
              question: "Continue?",
              options: [{ label: "Yes" }],
            },
          ],
        },
        sequence: 1,
        turnId: TurnId.makeUnsafe("turn-1"),
        createdAt: "2026-02-27T00:01:00.000Z",
      },
    ];

    expect(
      deriveThreadSummaryMetadata({
        messages: [],
        activities,
        proposedPlans: [],
        latestTurn: null,
      }),
    ).toEqual({
      latestUserMessageAt: null,
      latestHumanMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    });
  });

  it("uses a present interaction projection as authority across every request kind", () => {
    const requestId = ApprovalRequestId.makeUnsafe("approval-mixed-sequence");
    const threadId = ThreadId.makeUnsafe("thread-mixed-sequence");
    const activities: OrchestrationThreadActivity[] = [
      {
        id: EventId.makeUnsafe("approval-requested-high-runtime-sequence"),
        tone: "approval",
        kind: "approval.requested",
        summary: "Approval requested",
        payload: { requestId, requestKind: "command" },
        sequence: 1_695_339,
        turnId: TurnId.makeUnsafe("turn-mixed-sequence"),
        createdAt: "2026-02-27T00:01:00.000Z",
      },
      {
        id: EventId.makeUnsafe("stale-failure-low-orchestration-sequence"),
        tone: "error",
        kind: "provider.approval.respond.failed",
        summary: "Approval response failed",
        payload: {
          requestId,
          detail:
            "Stale pending approval request: approval-mixed-sequence. Provider callback state does not survive app restarts.",
        },
        sequence: 667_085,
        turnId: null,
        createdAt: "2026-02-27T00:02:00.000Z",
      },
      {
        id: EventId.makeUnsafe("user-input-without-settlement-row"),
        tone: "info",
        kind: "user-input.requested",
        summary: "User input requested",
        payload: {
          requestId: "input-without-settlement-row",
          questions: [
            {
              id: "confirm",
              header: "Confirm",
              question: "Continue?",
              options: [{ label: "Yes", description: "Continue the turn." }],
            },
          ],
        },
        sequence: 1_695_340,
        turnId: TurnId.makeUnsafe("turn-mixed-sequence"),
        createdAt: "2026-02-27T00:03:00.000Z",
      },
    ];
    const pendingInteractions: OrchestrationPendingInteraction[] = [
      {
        interactionKind: "approval",
        requestId,
        threadId,
        turnId: TurnId.makeUnsafe("turn-mixed-sequence"),
        lifecycleGeneration: null,
        status: "uncertain",
        decision: null,
        responseCommandId: CommandId.makeUnsafe("restart-reconcile-command"),
        responseRequestedAt: null,
        createdAt: "2026-02-27T00:01:00.000Z",
        resolvedAt: "2026-02-27T00:02:00.000Z",
      },
    ];

    expect(
      deriveThreadSummaryMetadata({
        messages: [],
        activities,
        pendingInteractions,
        proposedPlans: [],
        latestTurn: null,
      }),
    ).toMatchObject({
      hasPendingApprovals: false,
      hasPendingUserInput: false,
    });
  });
});
