import {
  ApprovalRequestId,
  CommandId,
  ThreadId,
  TurnId,
  type OrchestrationPendingInteraction,
  type OrchestrationThreadActivity,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  deriveAnsweredApprovals,
  derivePendingApprovals,
  derivePendingUserInputs,
} from "./pendingInteractionDerivation";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "./pendingUserInput";
import { makeActivity } from "./storeTestFixtures";
import { deriveWorkLogEntries } from "./workLog";

function makePendingInteraction(
  interactionKind: OrchestrationPendingInteraction["interactionKind"],
  status: OrchestrationPendingInteraction["status"],
  overrides: Partial<OrchestrationPendingInteraction> = {},
): OrchestrationPendingInteraction {
  return {
    interactionKind,
    requestId: ApprovalRequestId.makeUnsafe("req-settlement"),
    threadId: ThreadId.makeUnsafe("thread-settlement"),
    turnId: null,
    lifecycleGeneration: "generation-settlement",
    status,
    decision: null,
    responseCommandId: null,
    responseRequestedAt: null,
    createdAt: "2026-02-23T00:00:01.000Z",
    resolvedAt: null,
    ...overrides,
  };
}

describe("derivePendingApprovals", () => {
  it("preserves the task consent scope of a gateway Computer approval", () => {
    const approvals = derivePendingApprovals([
      makeActivity({
        kind: "approval.requested",
        summary: "Allow Computer for this task",
        tone: "approval",
        payload: {
          requestId: "computer:task",
          requestKind: "tool",
          approvalScope: "computer-task",
          sessionApprovalAvailable: false,
        },
      }),
    ]);
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      approvalScope: "computer-task",
      sessionApprovalAvailable: false,
    });
  });
  it("preserves the visible-use scope of a gateway Computer approval", () => {
    const approvals = derivePendingApprovals([
      makeActivity({
        kind: "approval.requested",
        summary: "Show Computer on screen for this task",
        tone: "approval",
        payload: {
          requestId: "computer:foreground",
          requestKind: "tool",
          approvalScope: "computer-foreground",
          sessionApprovalAvailable: false,
        },
      }),
    ]);
    expect(approvals[0]).toMatchObject({ approvalScope: "computer-foreground" });
  });
  it("shows only actionable durable approval settlements", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-settlement",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-settlement",
          lifecycleGeneration: "generation-settlement",
          requestKind: "command",
        },
      }),
    ];

    expect(
      derivePendingApprovals(activities, [makePendingInteraction("approval", "responding")]),
    ).toEqual([]);
    expect(
      derivePendingApprovals(activities, [makePendingInteraction("approval", "uncertain")]),
    ).toEqual([]);
    const retryable = derivePendingApprovals(activities, [
      makePendingInteraction("approval", "retryable", {
        responseCommandId: CommandId.makeUnsafe("approval-response-attempt-1"),
        responseRequestedAt: "2026-02-23T00:00:02.000Z",
      }),
    ]);
    expect(retryable).toHaveLength(1);
    expect(retryable[0]?.responseAttemptKey).toBe(
      JSON.stringify(["approval-response-attempt-1", "2026-02-23T00:00:02.000Z"]),
    );
    expect(
      derivePendingApprovals(activities, [makePendingInteraction("approval", "pending")], {
        authoritativeHasPending: false,
        latestTurnId: undefined,
      }),
    ).toHaveLength(1);
  });

  it("bounds aggregate-only approval replay to the newest turn with requests", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-legacy-stale",
        createdAt: "2026-02-23T00:00:01.000Z",
        turnId: "turn-old",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-legacy-stale",
          requestKind: "command",
        },
      }),
    ];
    const options = {
      authoritativeHasPending: false,
      latestTurnId: TurnId.makeUnsafe("turn-current"),
    };

    expect(derivePendingApprovals(activities, undefined, options)).toEqual([]);
    expect(
      derivePendingApprovals(activities, undefined, {
        ...options,
        authoritativeHasPending: undefined,
      }),
    ).toEqual([]);
    expect(
      derivePendingApprovals(activities, undefined, {
        ...options,
        authoritativeHasPending: true,
      }).map((pending) => pending.requestId),
    ).toEqual(["req-legacy-stale"]);

    const freshActivities = [
      ...activities,
      makeActivity({
        id: "approval-current",
        createdAt: "2026-02-23T00:00:02.000Z",
        turnId: "turn-current",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-current",
          requestKind: "command",
        },
      }),
      makeActivity({
        id: "approval-current-concurrent",
        createdAt: "2026-02-23T00:00:03.000Z",
        turnId: "turn-current",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-current-concurrent",
          requestKind: "command",
        },
      }),
    ];
    expect(
      derivePendingApprovals(freshActivities, undefined, {
        ...options,
        authoritativeHasPending: true,
      }).map((pending) => pending.requestId),
    ).toEqual(["req-current", "req-current-concurrent"]);
    expect(
      derivePendingApprovals(freshActivities, undefined, {
        ...options,
        authoritativeHasPending: undefined,
      }).map((pending) => pending.requestId),
    ).toEqual(["req-current", "req-current-concurrent"]);
  });

  it("tracks open approvals and removes resolved ones", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-1",
          requestKind: "command",
          detail: "bun run lint",
        },
      }),
      makeActivity({
        id: "approval-close",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "approval.resolved",
        summary: "Approval resolved",
        tone: "info",
        payload: { requestId: "req-2" },
      }),
      makeActivity({
        id: "approval-closed-request",
        createdAt: "2026-02-23T00:00:01.500Z",
        kind: "approval.requested",
        summary: "File-change approval requested",
        tone: "approval",
        payload: { requestId: "req-2", requestKind: "file-change" },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "req-1",
        requestKind: "command",
        createdAt: "2026-02-23T00:00:01.000Z",
        detail: "bun run lint",
      },
    ]);
  });

  it("maps canonical requestType payloads into pending approvals", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open-request-type",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-request-type",
          requestType: "command_execution_approval",
          detail: "pwd",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "req-request-type",
        requestKind: "command",
        createdAt: "2026-02-23T00:00:01.000Z",
        detail: "pwd",
      },
    ]);
  });

  it("preserves the requested permission profile for approval rendering", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "permission-approval-open",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Permission approval requested",
        tone: "approval",
        payload: {
          requestId: "permission-request-1",
          requestKind: "permissions",
          detail: "Needs package metadata",
          sessionApprovalAvailable: false,
          permissionProfile: {
            network: { enabled: true },
            fileSystem: { read: ["/tmp/example"] },
          },
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "permission-request-1",
        requestKind: "permissions",
        createdAt: "2026-02-23T00:00:01.000Z",
        detail: "Needs package metadata",
        sessionApprovalAvailable: false,
        permissionProfile: {
          network: { enabled: true },
          fileSystem: { read: ["/tmp/example"] },
        },
      },
    ]);
  });

  it("preserves MCP tool approval display data", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-approval-open",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Tool approval requested",
        tone: "approval",
        payload: {
          requestId: "tool-request-1",
          requestKind: "tool",
          detail: "Allow Synara to launch the calculator?",
          toolName: "computer_launch_app",
          toolParamsDisplay: [{ name: "app", value: "kcalc", display_name: "app" }],
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "tool-request-1",
        requestKind: "tool",
        createdAt: "2026-02-23T00:00:01.000Z",
        detail: "Allow Synara to launch the calculator?",
        toolName: "computer_launch_app",
        toolParamsDisplay: [{ name: "app", value: "kcalc", displayName: "app" }],
      },
    ]);
  });

  it("clears stale pending approvals when provider reports unknown pending request", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open-stale",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-stale-1",
          requestKind: "command",
        },
      }),
      makeActivity({
        id: "approval-failed-stale",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.approval.respond.failed",
        summary: "Provider approval response failed",
        tone: "error",
        payload: {
          requestId: "req-stale-1",
          detail: "Unknown pending permission request: req-stale-1",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([]);
  });

  it("clears restart-stale approvals even when the request has a higher runtime sequence", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open-stale-restart",
        sequence: 1_000,
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-stale-restart-1",
          requestKind: "command",
        },
      }),
      makeActivity({
        id: "approval-failed-stale-restart",
        sequence: 100,
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.approval.respond.failed",
        summary: "Provider approval response failed",
        tone: "error",
        payload: {
          requestId: "req-stale-restart-1",
          detail:
            "Stale pending approval request: req-stale-restart-1. Provider callback state does not survive app restarts or recovered sessions. Restart the turn to continue.",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([]);
  });

  it("does not let an old generation resolve a replacement approval with the same request id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-generation-a",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-reused",
          lifecycleGeneration: "generation-a",
          requestKind: "command",
        },
      }),
      makeActivity({
        id: "approval-generation-b",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-reused",
          lifecycleGeneration: "generation-b",
          requestKind: "command",
        },
      }),
      makeActivity({
        id: "approval-generation-a-resolved",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "approval.resolved",
        summary: "Approval resolved",
        tone: "info",
        payload: {
          requestId: "req-reused",
          lifecycleGeneration: "generation-a",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "req-reused",
        lifecycleGeneration: "generation-b",
        requestKind: "command",
        createdAt: "2026-02-23T00:00:02.000Z",
      },
    ]);
  });
});

describe("deriveAnsweredApprovals", () => {
  const asked = (requestId: string, createdAt: string, generation?: string) =>
    makeActivity({
      kind: "approval.requested",
      tone: "approval",
      createdAt,
      payload: {
        requestId,
        requestKind: "command",
        detail: "/bin/zsh -lc 'git status'",
        ...(generation ? { lifecycleGeneration: generation } : {}),
      },
    });
  const resolved = (requestId: string, createdAt: string, decision?: string, generation?: string) =>
    makeActivity({
      kind: "approval.resolved",
      tone: "approval",
      createdAt,
      payload: {
        requestId,
        ...(decision ? { decision } : {}),
        ...(generation ? { lifecycleGeneration: generation } : {}),
      },
    });

  it("pairs each answered request with its decision, oldest first", () => {
    const answered = deriveAnsweredApprovals([
      resolved("b", "2026-02-23T00:00:04.000Z", "decline"),
      asked("a", "2026-02-23T00:00:01.000Z"),
      resolved("a", "2026-02-23T00:00:02.000Z", "accept"),
      asked("b", "2026-02-23T00:00:03.000Z"),
    ]);
    expect(answered.map((entry) => [entry.approval.requestId, entry.decision])).toEqual([
      ["a", "accept"],
      ["b", "decline"],
    ]);
    expect(answered[0]).toMatchObject({
      answeredAt: "2026-02-23T00:00:02.000Z",
      approval: { requestKind: "command", detail: "/bin/zsh -lc 'git status'" },
    });
  });

  it("leaves out a request that is still open, expired without a decision, or of another lifecycle", () => {
    expect(
      deriveAnsweredApprovals([
        asked("open", "2026-02-23T00:00:01.000Z"),
        asked("expired", "2026-02-23T00:00:02.000Z"),
        resolved("expired", "2026-02-23T00:00:03.000Z"),
        asked("old", "2026-02-23T00:00:04.000Z", "g1"),
        resolved("old", "2026-02-23T00:00:05.000Z", "accept", "g2"),
        resolved("orphan", "2026-02-23T00:00:06.000Z", "accept"),
      ]),
    ).toEqual([]);
  });
});

describe("derivePendingUserInputs", () => {
  it.each([
    { typedText: null, answers: { q1: "2" }, label: "Pear" },
    { typedText: "2", answers: { q1_other: "2" }, label: "2" },
  ])(
    "keeps the selected ID and free-form response distinct ($label)",
    ({ typedText, answers, label }) => {
      const request = makeActivity({
        id: "question",
        sequence: 1,
        kind: "user-input.requested",
        payload: {
          requestId: "req-antigravity",
          questions: [
            {
              id: "q1",
              header: "Fruit",
              question: "Which fruit?",
              options: [{ value: "2", label: "Pear", description: "Pear" }],
              customAnswerId: "q1_other",
            },
          ],
        },
      });
      const [pending] = derivePendingUserInputs([request]);
      expect(pending).toBeDefined();
      const question = pending!.questions[0]!;
      const pear = question.options[0]!;
      const draft =
        typedText === null
          ? togglePendingUserInputOptionSelection(question, undefined, pear.value ?? pear.label)
          : setPendingUserInputCustomAnswer(undefined, typedText);
      const submitted = buildPendingUserInputAnswers(pending!.questions, { q1: draft });
      expect(submitted).toEqual(answers);

      const resolved = makeActivity({
        id: "answer",
        sequence: 2,
        kind: "user-input.resolved",
        payload: { requestId: "req-antigravity", answers: submitted },
      });
      expect(deriveWorkLogEntries([request, resolved], undefined)).toMatchObject([
        { id: "answer", userInputExchange: [{ id: "q1", answer: label }] },
      ]);
    },
  );

  it.each([
    {
      name: "current generation stale failure",
      generation: "generation-settlement",
      failedAt: "2026-02-23T00:00:02.000Z",
      detail: "Stale pending user-input request: req-settlement.",
      expected: 0,
    },
    {
      name: "old generation stale failure",
      generation: "generation-old",
      failedAt: "2026-02-23T00:00:02.000Z",
      detail: "Stale pending user-input request: req-settlement.",
      expected: 1,
    },
    {
      name: "legacy stale failure before request-ID reuse",
      generation: undefined,
      failedAt: "2026-02-22T00:00:02.000Z",
      detail: "Stale pending user-input request: req-settlement.",
      expected: 1,
    },
    {
      name: "legacy stale failure after this request",
      generation: undefined,
      failedAt: "2026-02-23T00:00:02.000Z",
      detail: "Stale pending user-input request: req-settlement.",
      expected: 0,
    },
    {
      name: "ambiguous transport failure with a live callback",
      generation: "generation-settlement",
      failedAt: "2026-02-23T00:00:02.000Z",
      detail: "Transport timeout; response outcome unknown.",
      expected: 1,
    },
  ])(
    "handles $name independently of mixed activity sequence counters",
    ({ generation, failedAt, detail, expected }) => {
      const activities = [
        makeActivity({
          id: "input-request-high-sequence",
          sequence: 1_000,
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "user-input.requested",
          summary: "Question",
          tone: "info",
          payload: {
            requestId: "req-settlement",
            lifecycleGeneration: "generation-settlement",
            questions: [
              {
                id: "continue",
                header: "Continue",
                question: "Continue?",
                options: [{ label: "Yes", description: "Continue" }],
              },
            ],
          },
        }),
        makeActivity({
          id: "input-response-low-sequence",
          sequence: 100,
          createdAt: failedAt,
          kind: "provider.user-input.respond.failed",
          summary: "Response failed",
          tone: "error",
          payload: {
            requestId: "req-settlement",
            ...(generation === undefined ? {} : { lifecycleGeneration: generation }),
            detail,
          },
        }),
      ];
      for (const ordered of [activities, activities.toReversed()]) {
        expect(
          derivePendingUserInputs(ordered, [makePendingInteraction("userInput", "uncertain")], {
            authoritativeHasPending: false,
            latestTurnId: undefined,
            responseClaimReferenceAt: "2026-02-23T00:01:00.000Z",
          }),
        ).toHaveLength(expected);
      }
    },
  );

  it("shows only actionable durable user-input settlements", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-settlement",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-settlement",
          lifecycleGeneration: "generation-settlement",
          questions: [
            {
              id: "mode",
              header: "Mode",
              question: "Which mode?",
              options: [{ label: "safe", description: "Use safe mode" }],
            },
          ],
        },
      }),
    ];

    expect(
      derivePendingUserInputs(activities, [makePendingInteraction("userInput", "responding")]),
    ).toEqual([]);
    expect(
      derivePendingUserInputs(activities, [makePendingInteraction("userInput", "uncertain")]),
    ).toEqual([]);
    expect(
      derivePendingUserInputs(activities, [makePendingInteraction("userInput", "pending")]),
    ).toHaveLength(1);
    expect(
      derivePendingUserInputs(activities, [makePendingInteraction("userInput", "pending")], {
        authoritativeHasPending: false,
        latestTurnId: undefined,
      }),
    ).toHaveLength(1);
  });

  it("restores retry access after rehydrating uncertain and orphaned user-input responses", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-retry-recovery",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-settlement",
          lifecycleGeneration: "generation-settlement",
          questions: [
            {
              id: "continue",
              header: "Continue",
              question: "Continue after context recovery?",
              options: [{ label: "Yes", description: "Retry the response" }],
            },
          ],
        },
      }),
    ];
    const options = {
      authoritativeHasPending: false,
      latestTurnId: undefined,
      responseClaimReferenceAt: "2026-02-23T00:01:00.000Z",
    };

    expect(
      derivePendingUserInputs(
        activities,
        [makePendingInteraction("userInput", "uncertain")],
        options,
      ),
    ).toHaveLength(1);
    expect(
      derivePendingUserInputs(
        activities,
        [
          makePendingInteraction("userInput", "responding", {
            responseRequestedAt: "2026-02-23T00:00:45.000Z",
          }),
        ],
        options,
      ),
    ).toHaveLength(0);
    expect(
      derivePendingUserInputs(
        activities,
        [
          makePendingInteraction("userInput", "responding", {
            responseRequestedAt: "2026-02-23T00:00:30.000Z",
          }),
        ],
        options,
      ),
    ).toHaveLength(1);
  });

  it("uses explicit aggregate input as evidence for the newest unresolved question", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-legacy-stale",
        createdAt: "2026-02-23T00:00:01.000Z",
        turnId: "turn-old",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-legacy-stale",
          questions: [
            {
              id: "mode",
              header: "Mode",
              question: "Which mode?",
              options: [{ label: "safe", description: "Use safe mode" }],
            },
          ],
        },
      }),
    ];
    const options = {
      authoritativeHasPending: false,
      latestTurnId: TurnId.makeUnsafe("turn-current"),
    };

    expect(derivePendingUserInputs(activities, undefined, options)).toEqual([]);
    expect(
      derivePendingUserInputs(activities, undefined, {
        ...options,
        authoritativeHasPending: undefined,
      }),
    ).toEqual([]);
    expect(
      derivePendingUserInputs(activities, undefined, {
        ...options,
        authoritativeHasPending: true,
      }).map((pending) => pending.requestId),
    ).toEqual(["req-user-input-legacy-stale"]);

    const freshActivities = [
      ...activities,
      makeActivity({
        id: "user-input-current",
        createdAt: "2026-02-23T00:00:02.000Z",
        turnId: "turn-current",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-current",
          questions: [
            {
              id: "mode",
              header: "Mode",
              question: "Which mode?",
              options: [{ label: "safe", description: "Use safe mode" }],
            },
          ],
        },
      }),
    ];
    expect(
      derivePendingUserInputs(freshActivities, undefined, {
        ...options,
        authoritativeHasPending: true,
      }).map((pending) => pending.requestId),
    ).toEqual(["req-user-input-current"]);
    expect(
      derivePendingUserInputs(freshActivities, undefined, {
        ...options,
        authoritativeHasPending: undefined,
      }).map((pending) => pending.requestId),
    ).toEqual(["req-user-input-current"]);
  });

  it("keeps the newest unresolved background question visible across later turns", () => {
    const activities = [
      makeActivity({
        id: "user-input-background",
        createdAt: "2026-02-23T00:00:02.000Z",
        turnId: "turn-completed",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-background",
          questions: [
            {
              id: "environment",
              header: "Environment",
              question: "Which environment?",
              options: [{ label: "staging", description: "Use staging" }],
            },
          ],
        },
      }),
    ];

    expect(
      derivePendingUserInputs(activities, undefined, {
        authoritativeHasPending: true,
        latestTurnId: TurnId.makeUnsafe("turn-newer"),
      }).map((pending) => pending.requestId),
    ).toEqual(["req-user-input-background"]);
  });

  it("clears a latest-turn question with a thread-scoped stale response failure", () => {
    const activities = [
      makeActivity({
        id: "user-input-current-stale",
        createdAt: "2026-02-23T00:00:01.000Z",
        turnId: "turn-current",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-current-stale",
          questions: [
            {
              id: "environment",
              header: "Environment",
              question: "Which environment?",
              options: [{ label: "staging", description: "Use staging" }],
            },
          ],
        },
      }),
      makeActivity({
        id: "user-input-current-stale-failure",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.user-input.respond.failed",
        summary: "Provider user input response failed",
        tone: "error",
        payload: {
          requestId: "req-user-input-current-stale",
          detail: "Unknown pending user-input request: req-user-input-current-stale",
        },
      }),
    ];

    expect(
      derivePendingUserInputs(activities, undefined, {
        authoritativeHasPending: true,
        latestTurnId: TurnId.makeUnsafe("turn-current"),
      }),
    ).toEqual([]);
  });

  it("tracks open structured prompts and removes resolved ones", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-open",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-1",
          questions: [
            {
              id: "sandbox_mode",
              header: "Sandbox",
              question: "Which mode should be used?",
              options: [
                {
                  label: "workspace-write",
                  description: "Allow workspace writes only",
                },
              ],
            },
          ],
        },
      }),
      makeActivity({
        id: "user-input-resolved",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "user-input.resolved",
        summary: "User input submitted",
        tone: "info",
        payload: {
          requestId: "req-user-input-2",
          answers: {
            sandbox_mode: "workspace-write",
          },
        },
      }),
      makeActivity({
        id: "user-input-open-2",
        createdAt: "2026-02-23T00:00:01.500Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-2",
          questions: [
            {
              id: "approval",
              header: "Approval",
              question: "Continue?",
              options: [
                {
                  label: "yes",
                  description: "Continue execution",
                },
              ],
            },
          ],
        },
      }),
    ];

    expect(derivePendingUserInputs(activities)).toEqual([
      {
        requestId: "req-user-input-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        questions: [
          {
            id: "sandbox_mode",
            header: "Sandbox",
            question: "Which mode should be used?",
            options: [
              {
                label: "workspace-write",
                description: "Allow workspace writes only",
              },
            ],
          },
        ],
      },
    ]);
  });

  it("clears stale pending user-input prompts when the provider reports an orphaned request", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-open-stale",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-stale-1",
          questions: [
            {
              id: "sandbox_mode",
              header: "Sandbox",
              question: "Which mode should be used?",
              options: [
                {
                  label: "workspace-write",
                  description: "Allow workspace writes only",
                },
              ],
            },
          ],
        },
      }),
      makeActivity({
        id: "user-input-failed-stale",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.user-input.respond.failed",
        summary: "Provider user input response failed",
        tone: "error",
        payload: {
          requestId: "req-user-input-stale-1",
          detail:
            "Stale pending user-input request: req-user-input-stale-1. Provider callback state does not survive app restarts or recovered sessions. Restart the turn to continue.",
        },
      }),
    ];

    expect(derivePendingUserInputs(activities)).toEqual([]);
  });

  it("does not let an old generation resolve a replacement user-input request", () => {
    const question = {
      id: "mode",
      header: "Mode",
      question: "Which mode?",
      options: [{ label: "safe", description: "Use safe mode" }],
    };
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-generation-a",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-reused",
          lifecycleGeneration: "generation-a",
          questions: [question],
        },
      }),
      makeActivity({
        id: "user-input-generation-b",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-reused",
          lifecycleGeneration: "generation-b",
          questions: [question],
        },
      }),
      makeActivity({
        id: "user-input-generation-a-resolved",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "user-input.resolved",
        summary: "User input submitted",
        tone: "info",
        payload: {
          requestId: "req-user-input-reused",
          lifecycleGeneration: "generation-a",
        },
      }),
    ];

    expect(derivePendingUserInputs(activities)).toEqual([
      {
        requestId: "req-user-input-reused",
        lifecycleGeneration: "generation-b",
        createdAt: "2026-02-23T00:00:02.000Z",
        questions: [question],
      },
    ]);
  });

  it("preserves multi-select user-input question metadata", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-open-multi",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-multi-1",
          questions: [
            {
              id: "scope",
              header: "Scope",
              question: "Which areas should change?",
              multiSelect: true,
              options: [
                {
                  label: "Server",
                  description: "Update server behavior",
                },
              ],
            },
          ],
        },
      }),
    ];

    expect(derivePendingUserInputs(activities)[0]?.questions[0]?.multiSelect).toBe(true);
  });

  it("keeps text-only user-input questions so the composer can collect the answer", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-open-text",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-text-1",
          questions: [
            {
              id: "input",
              header: "Pi plugin",
              question: "Type a response.",
              options: [],
            },
          ],
        },
      }),
    ];

    expect(derivePendingUserInputs(activities)[0]?.questions[0]?.options).toEqual([]);
  });
});
