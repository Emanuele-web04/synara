import { deriveAgentActivityTimelineState } from "./agentActivity.logic";
import {
  CheckpointRef,
  EventId,
  MessageId,
  OrchestrationProposedPlanId,
  ThreadId,
  TurnId,
  type OrchestrationThreadActivity,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";
import {
  buildTurnDiffSummaryByAssistantMessageId,
  canSubmitUserMessageEdit,
  capOpenWorkEntryRenderChunks,
  chunkCollapsedTurnItems,
  collapsibleHiddenRowCount,
  computeMessageDurationStart,
  computeStableMessagesTimelineRows,
  collectAbsoluteFilePathsFromWorkEntries,
  collectInlineVisualEmbedOwners,
  collectInlineVisuals,
  deriveMessagesTimelineRows,
  deriveContinuedAssistantMessageIds,
  deriveTerminalAssistantMessageIds,
  deriveTurnDiffSummaryIndex,
  deriveTurnTimingByTurnId,
  findLiveToolCallTarget,
  formatTurnHeaderLabel,
  isWorkRowYieldedToLiveToolCall,
  withoutLiveToolCallRun,
  formatTurnResumedBy,
  isPinnedSubagentRunEntry,
  pickLiveToolCallDisplay,
  summarizeTurnFailureReason,
  planWorkEntryRenderChunks,
  resolveAssistantMessageCopyState,
  resolveAssistantMessageDisplayText,
  resolveLiveTailClaim,
  resolveThreadFindJumpTarget,
  type CollapsedTurnItem,
  type MessagesTimelineRow,
  type StableMessagesTimelineRowsState,
} from "./MessagesTimeline.logic";
import {
  deriveTimelineEntries,
  deriveWorkLogEntries,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import type { ChatMessage, TurnDiffSummary, WorktreeSetupSnapshot } from "../../types";

describe("canSubmitUserMessageEdit", () => {
  it("allows an empty edit only when hidden annotations remain attached", () => {
    expect(canSubmitUserMessageEdit({ draft: "", allowEmpty: true, disabled: false })).toBe(true);
    expect(canSubmitUserMessageEdit({ draft: "", allowEmpty: false, disabled: false })).toBe(false);
    expect(canSubmitUserMessageEdit({ draft: "", allowEmpty: true, disabled: true })).toBe(false);
  });
});

describe("turn header copy", () => {
  it("builds labels while preserving timing and provider text", () => {
    // Catalog-shaped provider text is data, even when it names a real UI message.
    const resumedBy = [{ description: "settings:accessibility", outcome: "finished" }] as const;
    const header = {
      elapsed: "20s",
      outcome: "completed",
      reason: null,
      resumedBy: null,
    } as const;
    const outcomes = ["finished", "failed", "stopped", "updated"] as const;
    expect([
      formatTurnHeaderLabel(header),
      formatTurnHeaderLabel({ ...header, elapsed: null }),
      formatTurnHeaderLabel({ ...header, outcome: "stopped" }),
      formatTurnHeaderLabel({ ...header, outcome: "stopped", elapsed: null }),
      formatTurnHeaderLabel({
        ...header,
        outcome: "interrupted",
        reason: "chat:taskInterrupted",
      }),
      formatTurnHeaderLabel({ ...header, outcome: "interrupted", elapsed: null }),
      formatTurnHeaderLabel({ ...header, resumedBy }),
      formatTurnHeaderLabel({ ...header, resumedBy, elapsed: null }),
      ...outcomes.map((outcome) => formatTurnResumedBy([{ ...resumedBy[0], outcome }])),
      ...outcomes.map((outcome) =>
        formatTurnResumedBy([
          { ...resumedBy[0], outcome },
          { ...resumedBy[0], outcome },
        ]),
      ),
      formatTurnResumedBy([{ description: null, outcome: "finished" }]),
      formatTurnResumedBy([
        { ...resumedBy[0], outcome: "finished" },
        { ...resumedBy[0], outcome: "failed" },
      ]),
    ]).toEqual([
      "Worked for 20s",
      "Details",
      "Stopped by you after 20s",
      "Stopped by you",
      "Interrupted after 20s · chat:taskInterrupted",
      "Interrupted",
      "Resumed: “settings:accessibility” finished · 20s",
      "Resumed: “settings:accessibility” finished",
      "“settings:accessibility” finished",
      "“settings:accessibility” failed",
      "“settings:accessibility” stopped",
      "“settings:accessibility” updated",
      "2 background tasks finished",
      "2 background tasks failed",
      "2 background tasks stopped",
      "2 background tasks updated",
      "“Background task” finished",
      "2 background tasks ended",
    ]);
  });
});

function makeSummary(
  overrides: Omit<Partial<TurnDiffSummary>, "turnId"> & { turnId: string },
): TurnDiffSummary {
  const { turnId, ...rest } = overrides;
  return {
    turnId: TurnId.makeUnsafe(turnId),
    status: "ready",
    completedAt: "2026-01-01T00:00:10Z",
    files: [{ path: "src/app.ts", kind: "modified", additions: 1, deletions: 0 }],
    checkpointRef: CheckpointRef.makeUnsafe(`checkpoint-${turnId}`),
    checkpointTurnCount: 1,
    assistantMessageId: null,
    ...rest,
  } as TurnDiffSummary;
}

describe("computeMessageDurationStart", () => {
  it("returns message createdAt when there is no preceding user message", () => {
    const result = computeMessageDurationStart([
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:05Z",
        completedAt: "2026-01-01T00:00:10Z",
      },
    ]);
    expect(result).toEqual(new Map([["a1", "2026-01-01T00:00:05Z"]]));
  });

  it("uses the previous assistant completedAt for subsequent assistant responses", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:30Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
      {
        id: "a2",
        role: "assistant",
        createdAt: "2026-01-01T00:00:55Z",
        completedAt: "2026-01-01T00:00:55Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
        ["a2", "2026-01-01T00:00:30Z"],
      ]),
    );
  });

  it("does not advance the boundary for a streaming message without completedAt", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      { id: "a1", role: "assistant", createdAt: "2026-01-01T00:00:30Z" },
      {
        id: "a2",
        role: "assistant",
        createdAt: "2026-01-01T00:00:55Z",
        completedAt: "2026-01-01T00:00:55Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
        ["a2", "2026-01-01T00:00:00Z"],
      ]),
    );
  });

  it("resets the boundary on a new user message", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:30Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
      { id: "u2", role: "user", createdAt: "2026-01-01T00:01:00Z" },
      {
        id: "a2",
        role: "assistant",
        createdAt: "2026-01-01T00:01:20Z",
        completedAt: "2026-01-01T00:01:20Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
        ["u2", "2026-01-01T00:01:00Z"],
        ["a2", "2026-01-01T00:01:00Z"],
      ]),
    );
  });

  it("handles system messages without affecting the boundary", () => {
    const result = computeMessageDurationStart([
      { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
      { id: "s1", role: "system", createdAt: "2026-01-01T00:00:01Z" },
      {
        id: "a1",
        role: "assistant",
        createdAt: "2026-01-01T00:00:30Z",
        completedAt: "2026-01-01T00:00:30Z",
      },
    ]);

    expect(result).toEqual(
      new Map([
        ["u1", "2026-01-01T00:00:00Z"],
        ["s1", "2026-01-01T00:00:00Z"],
        ["a1", "2026-01-01T00:00:00Z"],
      ]),
    );
  });
});

const emptyStableRows = (): StableMessagesTimelineRowsState => ({
  byId: new Map(),
  result: [],
});

const makeRow = (
  status: "active" | "done",
  open: boolean,
): Extract<MessagesTimelineRow, { kind: "worktree-setup" }> => ({
  kind: "worktree-setup",
  id: "worktree-setup-row",
  open,
  steps: [{ id: "create-worktree", label: "Creating worktree", status }],
});

describe("computeStableMessagesTimelineRows", () => {
  type MessageTimelineRow = Extract<MessagesTimelineRow, { kind: "message" }>;
  type WorkTimelineRow = Extract<MessagesTimelineRow, { kind: "work" }>;

  it.each(["failure", "settledAt", "nextLaunchedAt"] as const)(
    "refreshes a subagent card when %s arrives",
    (field) => {
      const member = {
        key: "a",
        launchedAt: "2026-10-10T00:00:00Z",
        latestStep: null,
        outcome: null,
        failure: null,
        settledAt: null,
      };
      const row: WorkTimelineRow = {
        kind: "work",
        id: "run",
        createdAt: member.launchedAt,
        groupedEntries: [
          {
            id: "run",
            createdAt: member.launchedAt,
            label: "Subagents",
            tone: "info",
            subagentRun: { members: [member] },
          },
        ],
      };
      const first = computeStableMessagesTimelineRows([row], emptyStableRows());
      const next: WorkTimelineRow = {
        ...row,
        groupedEntries: [
          {
            ...row.groupedEntries[0]!,
            subagentRun: {
              members: [
                {
                  ...member,
                  [field]: field === "failure" ? "Launch failed" : "2026-10-10T00:00:08Z",
                },
              ],
            },
          },
        ],
      };
      expect(computeStableMessagesTimelineRows([next], first).result[0]).toBe(next);
    },
  );

  it("refreshes a Code Mode row when a nested MCP call changes status", () => {
    const entry = {
      id: "execute",
      createdAt: "2026-12-11T10:00:00.000Z",
      label: "Execute",
      tone: "tool" as const,
      mcpServer: "linear",
      nestedToolCalls: [{ tool: "linear.list_issues", status: "running" }],
    };
    const row: WorkTimelineRow = {
      kind: "work",
      id: "execute",
      createdAt: entry.createdAt,
      groupedEntries: [entry],
    };
    const first = computeStableMessagesTimelineRows([row], emptyStableRows());
    const next: WorkTimelineRow = {
      ...row,
      groupedEntries: [
        { ...entry, nestedToolCalls: [{ tool: "linear.list_issues", status: "completed" }] },
      ],
    };
    expect(computeStableMessagesTimelineRows([next], first).result[0]).toBe(next);
    const unchanged: WorkTimelineRow = {
      ...next,
      groupedEntries: [{ ...next.groupedEntries[0]! }],
    };
    const settled = computeStableMessagesTimelineRows([next], first);
    expect(computeStableMessagesTimelineRows([unchanged], settled).result[0]).toBe(next);
  });

  const runningLiveActivity = {
    state: "running_tool" as const,
    label: "Bash",
    startedAt: "2026-05-09T10:00:00.000Z",
    lastActivityAt: "2026-05-09T10:00:01.000Z",
    detail: "Running",
    progress: 0.5,
    elapsedSeconds: 1,
  };
  it.each([
    [
      "later tool metadata adds visible details",
      { label: "Read", tone: "tool", itemType: "dynamic_tool_call", toolTitle: "Read" },
      {
        detail: "apps/server/src/orchestration/Layers/ProviderRuntimeIngestion.ts:12",
        changedFiles: ["apps/server/src/orchestration/Layers/ProviderRuntimeIngestion.ts"],
      },
    ],
    [
      "live activity settles without a final tool event",
      {
        label: "Bash",
        tone: "tool",
        itemType: "command_execution",
        liveActivity: runningLiveActivity,
      },
      {
        liveActivity: {
          state: "completed",
          label: "Bash completed",
          startedAt: "2026-05-09T10:00:00.000Z",
          lastActivityAt: "2026-05-09T10:00:05.000Z",
          detail: "Done",
          progress: 1,
          elapsedSeconds: 5,
        },
      },
    ],
    [
      "the activity kind changes",
      { label: "Needs input", tone: "info" },
      { activityKind: "user-input.requested" },
    ],
    [
      "automation card fields are added",
      { label: "Created automation", tone: "info" },
      { automation: { id: "automation-7", name: "Watch Synara PR 231", cadenceLabel: "Every 5m" } },
    ],
  ] as const)("replaces work rows when %s", (_case, base, patch) => {
    const firstRow = {
      kind: "work",
      id: "work-group-1",
      createdAt: "2026-05-09T10:00:00.000Z",
      groupedEntries: [{ id: "activity-1", createdAt: "2026-05-09T10:00:00.000Z", ...base }],
    } as WorkTimelineRow;
    const first = computeStableMessagesTimelineRows([firstRow], emptyStableRows());
    const enrichedRow = {
      ...firstRow,
      groupedEntries: [{ ...firstRow.groupedEntries[0]!, ...patch }],
    } as WorkTimelineRow;

    const second = computeStableMessagesTimelineRows([enrichedRow], first);

    expect(second).not.toBe(first);
    expect(second.result[0]).toBe(enrichedRow);
  });

  it("reuses worktree-setup rows until a step status or open state changes", () => {
    const first = computeStableMessagesTimelineRows([makeRow("active", true)], emptyStableRows());
    const unchanged = computeStableMessagesTimelineRows([makeRow("active", true)], first);
    expect(unchanged).toBe(first);

    const statusChanged = computeStableMessagesTimelineRows([makeRow("done", true)], unchanged);
    expect(statusChanged).not.toBe(unchanged);
    expect(statusChanged.result[0]).not.toBe(unchanged.result[0]);

    const openChanged = computeStableMessagesTimelineRows([makeRow("done", false)], statusChanged);
    expect(openChanged).not.toBe(statusChanged);
    expect(openChanged.result[0]).not.toBe(statusChanged.result[0]);
  });

  it("replaces assistant rows when inline tool metadata becomes richer", () => {
    const assistantMessage = {
      id: MessageId.makeUnsafe("assistant-1"),
      role: "assistant" as const,
      text: "Working on it.",
      createdAt: "2026-05-09T10:00:01.000Z",
      streaming: true,
    };
    const firstRows: MessageTimelineRow[] = [
      {
        kind: "message",
        id: "assistant-1",
        createdAt: "2026-05-09T10:00:01.000Z",
        message: assistantMessage,
        inlineWorkEntries: [
          {
            id: "activity-command",
            createdAt: "2026-05-09T10:00:00.000Z",
            label: "Ran command",
            tone: "tool",
            itemType: "command_execution",
            toolTitle: "Ran",
          },
        ],
        inlineWorkGroupId: "activity-command",
        durationStart: "2026-05-09T10:00:01.000Z",
        showAssistantCopyButton: false,
        assistantCopyStreaming: true,
      },
    ];
    const first = computeStableMessagesTimelineRows(firstRows, emptyStableRows());

    const enrichedRows: MessageTimelineRow[] = [
      {
        ...firstRows[0]!,
        inlineWorkEntries: [
          {
            id: "activity-command",
            createdAt: "2026-05-09T10:00:00.000Z",
            label: "Ran command",
            tone: "tool",
            itemType: "command_execution",
            toolTitle: "Ran",
            command: 'git grep -n "model.rerouted"',
            rawCommand: "/bin/zsh -lc 'git grep -n \"model.rerouted\"'",
            requestKind: "command",
          },
        ],
      },
    ];

    const second = computeStableMessagesTimelineRows(enrichedRows, first);

    expect(second).not.toBe(first);
    expect(second.result[0]).toBe(enrichedRows[0]);
  });
});

describe("deriveTerminalAssistantMessageIds", () => {
  it("treats assistant messages without turn ids as one response per user boundary", () => {
    expect(
      deriveTerminalAssistantMessageIds([
        { id: "u1", role: "user", createdAt: "2026-01-01T00:00:00Z" },
        { id: "a1", role: "assistant", createdAt: "2026-01-01T00:00:01Z" },
        { id: "a2", role: "assistant", createdAt: "2026-01-01T00:00:02Z" },
        { id: "u2", role: "user", createdAt: "2026-01-01T00:00:03Z" },
        { id: "a3", role: "assistant", createdAt: "2026-01-01T00:00:04Z" },
      ]),
    ).toEqual(new Set(["a2", "a3"]));
  });
});

describe("deriveContinuedAssistantMessageIds", () => {
  it("marks answers a wake carried on, but not ones a user message ended", () => {
    const messages = [
      { id: "u1", role: "user" as const, createdAt: "2026-01-01T00:00:00Z" },
      { id: "a1", role: "assistant" as const, createdAt: "2026-01-01T00:00:01Z" },
      { id: "wake", role: "user" as const, createdAt: "2026-01-01T00:00:02Z" },
      { id: "a2", role: "assistant" as const, createdAt: "2026-01-01T00:00:03Z" },
      { id: "u2", role: "user" as const, createdAt: "2026-01-01T00:00:04Z" },
      { id: "a3", role: "assistant" as const, createdAt: "2026-01-01T00:00:05Z" },
    ];

    expect(
      deriveContinuedAssistantMessageIds(
        messages,
        deriveTerminalAssistantMessageIds(messages),
        new Set(["wake"]),
      ),
    ).toEqual(new Set(["a1"]));
  });
});

describe("buildTurnDiffSummaryByAssistantMessageId", () => {
  it("keeps files from multiple mini-turn summaries on the final answer", () => {
    const result = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: [
        makeSummary({
          turnId: "turn-files",
          checkpointTurnCount: 1,
          files: [{ path: "a.ts", additions: 1, deletions: 0 }],
        }),
        makeSummary({
          turnId: "turn-final",
          checkpointTurnCount: 2,
          files: [{ path: "b.ts", additions: 0, deletions: 1 }],
        }),
      ],
      messages: [
        { id: MessageId.makeUnsafe("u-1"), role: "user", turnId: null },
        {
          id: MessageId.makeUnsafe("a-files"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-files"),
        },
        {
          id: MessageId.makeUnsafe("a-final"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-final"),
        },
      ],
    });

    expect(result.get(MessageId.makeUnsafe("a-final"))?.files.map((file) => file.path)).toEqual([
      "a.ts",
      "b.ts",
    ]);
    expect(result.get(MessageId.makeUnsafe("a-final"))?.checkpointTurnCounts).toEqual([1, 2]);
  });

  it("preserves Undo metadata when an empty placeholder follows file changes", () => {
    const result = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: [
        makeSummary({ turnId: "turn-files", checkpointTurnCount: 1 }),
        makeSummary({
          turnId: "turn-empty-placeholder",
          status: "missing",
          checkpointRef: CheckpointRef.makeUnsafe("provider-diff:event-empty"),
          files: [],
        }),
      ],
      messages: [
        { id: MessageId.makeUnsafe("u-1"), role: "user", turnId: null },
        {
          id: MessageId.makeUnsafe("a-files"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-files"),
        },
        {
          id: MessageId.makeUnsafe("a-empty-placeholder"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-empty-placeholder"),
        },
      ],
    });

    const summary = result.get(MessageId.makeUnsafe("a-empty-placeholder"));
    expect(summary?.checkpointTurnCounts).toEqual([1]);
    expect(summary?.status).toBe("ready");
    expect(summary?.checkpointRef).toBe(CheckpointRef.makeUnsafe("checkpoint-turn-files"));
  });

  it("excludes no-change and placeholder mini-turns from merged Undo targets", () => {
    const result = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: [
        makeSummary({ turnId: "turn-files", checkpointTurnCount: 1 }),
        makeSummary({ turnId: "turn-no-files", checkpointTurnCount: 2, files: [] }),
        makeSummary({
          turnId: "turn-placeholder",
          checkpointTurnCount: 3,
          checkpointRef: CheckpointRef.makeUnsafe("provider-diff:event-3"),
        }),
        makeSummary({
          turnId: "turn-missing",
          checkpointTurnCount: 4,
          status: "missing",
          checkpointRef: CheckpointRef.makeUnsafe("checkpoint-turn-missing"),
        }),
      ],
      messages: [
        { id: MessageId.makeUnsafe("u-1"), role: "user", turnId: null },
        {
          id: MessageId.makeUnsafe("a-files"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-files"),
        },
        {
          id: MessageId.makeUnsafe("a-no-files"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-no-files"),
        },
        {
          id: MessageId.makeUnsafe("a-placeholder"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-placeholder"),
        },
        {
          id: MessageId.makeUnsafe("a-missing"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-missing"),
        },
      ],
    });

    expect(result.has(MessageId.makeUnsafe("a-placeholder"))).toBe(false);
    expect(result.get(MessageId.makeUnsafe("a-missing"))?.checkpointTurnCounts).toEqual([]);
  });

  it("keeps separate cards for response segments split by user messages", () => {
    const result = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: [makeSummary({ turnId: "turn-1" }), makeSummary({ turnId: "turn-2" })],
      messages: [
        { id: MessageId.makeUnsafe("u-1"), role: "user", turnId: null },
        {
          id: MessageId.makeUnsafe("a-turn-1"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-1"),
        },
        { id: MessageId.makeUnsafe("u-2"), role: "user", turnId: null },
        {
          id: MessageId.makeUnsafe("a-turn-2"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-2"),
        },
      ],
    });

    expect(result.get(MessageId.makeUnsafe("a-turn-1"))?.turnId).toBe(TurnId.makeUnsafe("turn-1"));
    expect(result.get(MessageId.makeUnsafe("a-turn-2"))?.turnId).toBe(TurnId.makeUnsafe("turn-2"));
    expect(result.size).toBe(2);
  });

  it("does not leak a summary to an unrelated message even when ids look similar", () => {
    // Regression for the "Files changed on wrong thread" bug: before the fix,
    // the server synthesized `assistant:<turnId>` ids that could collide with
    // the real message id of a different turn. Anchoring by the matching turn's
    // response segment prevents the card from attaching to unrelated rows.
    const result = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: [makeSummary({ turnId: "turn-files-changed" })],
      messages: [
        {
          id: MessageId.makeUnsafe("a-unrelated"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-no-changes"),
        },
      ],
    });

    expect(result.size).toBe(0);
  });

  it("attaches the summary to the LAST assistant message of a turn when multiple exist", () => {
    const result = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: [makeSummary({ turnId: "turn-1" })],
      messages: [
        {
          id: MessageId.makeUnsafe("a-turn-1-first"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-1"),
        },
        {
          id: MessageId.makeUnsafe("a-turn-1-last"),
          role: "assistant",
          turnId: TurnId.makeUnsafe("turn-1"),
        },
      ],
    });

    expect(result.get(MessageId.makeUnsafe("a-turn-1-last"))?.turnId).toBe(
      TurnId.makeUnsafe("turn-1"),
    );
    expect(result.has(MessageId.makeUnsafe("a-turn-1-first"))).toBe(false);
    expect(result.size).toBe(1);
  });

  it("ignores assistant messages without a turnId", () => {
    const result = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: [makeSummary({ turnId: "turn-1" })],
      messages: [{ id: MessageId.makeUnsafe("a-nullturn"), role: "assistant", turnId: null }],
    });

    expect(result.size).toBe(0);
  });
});

describe("deriveTurnDiffSummaryIndex", () => {
  const message = (id: string, role: "user" | "assistant", turnId: string | null) => ({
    id: MessageId.makeUnsafe(id),
    role,
    turnId: turnId === null ? null : TurnId.makeUnsafe(turnId),
  });
  const settledMessages = () => [
    message("u-1", "user", null),
    message("a-1", "assistant", "turn-1"),
    message("u-2", "user", null),
    message("a-2", "assistant", "turn-2"),
  ];
  const inferred = (turnIds: string[]): Record<string, number | undefined> =>
    Object.fromEntries(turnIds.map((turnId, index) => [turnId, index + 1]));
  const deriveOn =
    (threadId: string) =>
    (input: {
      turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
      messages: ReturnType<typeof settledMessages>;
      inferredCheckpointTurnCountByTurnId: Record<string, number | undefined>;
    }) =>
      deriveTurnDiffSummaryIndex({ threadId: ThreadId.makeUnsafe(threadId), ...input });

  it("reuses the previous lookup while a streaming flush only rewrites message text", () => {
    const derive = deriveOn("diff-index-reuse");
    const turnDiffSummaries = [makeSummary({ turnId: "turn-1", checkpointTurnCount: 1 })];
    const checkpointCounts = inferred(["turn-1"]);
    const first = derive({
      turnDiffSummaries,
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: checkpointCounts,
    });
    // The store rebuilds the message array per flush; only the streaming message's
    // text moved, which nothing in the lookup reads.
    const second = derive({
      turnDiffSummaries,
      messages: settledMessages().map((entry) => (entry.id === "a-2" ? { ...entry } : entry)),
      inferredCheckpointTurnCountByTurnId: checkpointCounts,
    });

    expect(second).toBe(first);
    expect(second.byAssistantMessageId.get(MessageId.makeUnsafe("a-1"))?.turnId).toBe(
      TurnId.makeUnsafe("turn-1"),
    );
  });

  it("reuses the empty lookup for threads without diffs", () => {
    const derive = deriveOn("diff-index-empty");
    const first = derive({
      turnDiffSummaries: [],
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: {},
    });
    const second = derive({
      turnDiffSummaries: [],
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: {},
    });

    expect(second).toBe(first);
    expect(second.byAssistantMessageId.size).toBe(0);
  });

  it("re-derives when a settled turn's diff lands so revert availability appears", () => {
    const derive = deriveOn("diff-index-late-diff");
    const checkpointCounts = inferred(["turn-1", "turn-2"]);
    const before = derive({
      turnDiffSummaries: [makeSummary({ turnId: "turn-1", checkpointTurnCount: 1 })],
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: checkpointCounts,
    });

    const after = derive({
      turnDiffSummaries: [
        makeSummary({ turnId: "turn-1", checkpointTurnCount: 1 }),
        makeSummary({ turnId: "turn-2", checkpointTurnCount: 2 }),
      ],
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: checkpointCounts,
    });

    expect(after).not.toBe(before);
    expect(after.byAssistantMessageId.get(MessageId.makeUnsafe("a-2"))?.turnId).toBe(
      TurnId.makeUnsafe("turn-2"),
    );
  });

  it("re-derives when an inferred checkpoint count shifts the undo target", () => {
    const derive = deriveOn("diff-index-count-shift");
    const turnDiffSummaries = [makeSummary({ turnId: "turn-1", checkpointTurnCount: undefined })];
    const before = derive({
      turnDiffSummaries,
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: { "turn-1": 1 },
    });

    const after = derive({
      turnDiffSummaries,
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: { "turn-1": 3 },
    });

    expect(after).not.toBe(before);
    expect(after.byAssistantMessageId.get(MessageId.makeUnsafe("a-1"))?.checkpointTurnCount).toBe(
      3,
    );
  });

  it("re-derives when the live turn's terminal assistant message moves", () => {
    const derive = deriveOn("diff-index-terminal-moves");
    const turnDiffSummaries = [makeSummary({ turnId: "turn-2", checkpointTurnCount: 2 })];
    const before = derive({
      turnDiffSummaries,
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: inferred(["turn-2"]),
    });

    const after = derive({
      turnDiffSummaries,
      messages: [...settledMessages(), message("a-2-followup", "assistant", "turn-2")],
      inferredCheckpointTurnCountByTurnId: inferred(["turn-2"]),
    });

    expect(after).not.toBe(before);
    expect(after.byAssistantMessageId.has(MessageId.makeUnsafe("a-2"))).toBe(false);
    expect(after.byAssistantMessageId.get(MessageId.makeUnsafe("a-2-followup"))?.turnId).toBe(
      TurnId.makeUnsafe("turn-2"),
    );
  });

  it("keeps an earlier turn's undo target anchored when a new turn starts", () => {
    const derive = deriveOn("diff-index-new-turn");
    const turnDiffSummaries = [makeSummary({ turnId: "turn-1", checkpointTurnCount: 1 })];
    const before = derive({
      turnDiffSummaries,
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: inferred(["turn-1"]),
    });

    // The diff for turn-1 anchors on the last assistant row of its user segment, so a
    // later user message must not move it.
    const after = derive({
      turnDiffSummaries,
      messages: [...settledMessages(), message("u-3", "user", null)],
      inferredCheckpointTurnCountByTurnId: inferred(["turn-1"]),
    });

    // A new user turn with no assistant row yet moves nothing the lookup reads, so the
    // map survives the flush and the settled turn keeps its undo anchor.
    expect(after).toBe(before);
    expect(after.byAssistantMessageId.get(MessageId.makeUnsafe("a-1"))?.turnId).toBe(
      TurnId.makeUnsafe("turn-1"),
    );
  });

  it("never hands one thread's cached lookup to another", () => {
    const turnDiffSummaries = [makeSummary({ turnId: "turn-1", checkpointTurnCount: 1 })];
    const input = {
      turnDiffSummaries,
      messages: settledMessages(),
      inferredCheckpointTurnCountByTurnId: inferred(["turn-1"]),
    };
    const firstThread = deriveTurnDiffSummaryIndex({
      threadId: ThreadId.makeUnsafe("diff-index-cross-a"),
      ...input,
    });
    const otherThread = deriveTurnDiffSummaryIndex({
      threadId: ThreadId.makeUnsafe("diff-index-cross-b"),
      ...input,
    });
    const firstThreadAgain = deriveTurnDiffSummaryIndex({
      threadId: ThreadId.makeUnsafe("diff-index-cross-a"),
      ...input,
    });

    expect(otherThread).not.toBe(firstThread);
    expect(otherThread.byAssistantMessageId).not.toBe(firstThread.byAssistantMessageId);
    // Each thread keeps its own entry, so returning to one reuses what it built.
    expect(firstThreadAgain).toBe(firstThread);
  });

  it("matches the plain builder it replaces", () => {
    const derive = deriveOn("diff-index-equivalence");
    const turnDiffSummaries = [
      makeSummary({ turnId: "turn-1", checkpointTurnCount: undefined }),
      makeSummary({ turnId: "turn-2", checkpointTurnCount: 2, status: "missing" }),
    ];
    const messages = [
      ...settledMessages(),
      message("a-3", "assistant", "turn-3"),
      message("u-4", "user", null),
      message("a-4", "assistant", "turn-4"),
    ];
    const checkpointCounts: Record<string, number | undefined> = { "turn-1": 1, "turn-2": 2 };

    const index = derive({
      turnDiffSummaries,
      messages,
      inferredCheckpointTurnCountByTurnId: checkpointCounts,
    });
    const plain = buildTurnDiffSummaryByAssistantMessageId({
      turnDiffSummaries: turnDiffSummaries.map((summary) => ({
        ...summary,
        checkpointTurnCount: summary.checkpointTurnCount ?? checkpointCounts[summary.turnId],
      })),
      messages,
    });

    expect([...index.byAssistantMessageId.keys()]).toEqual([...plain.keys()]);
    for (const [messageId, summary] of plain) {
      expect(index.byAssistantMessageId.get(messageId)).toEqual(summary);
    }
  });
});

describe("resolveAssistantMessageCopyState", () => {
  it.each([
    [
      "shows copy for non-empty settled assistant text",
      "Hello",
      false,
      { text: "Hello", visible: true },
    ],
    [
      "hides copy while the active assistant response is still streaming",
      "Hello",
      true,
      { text: "Hello", visible: false },
    ],
    ["hides copy for empty responses", "   ", false, { text: null, visible: false }],
  ])("%s", (_case, text, streaming, expected) => {
    expect(resolveAssistantMessageCopyState({ text, showCopyButton: true, streaming })).toEqual(
      expected,
    );
  });
});

describe("resolveAssistantMessageDisplayText", () => {
  it("suppresses the empty placeholder when the turn visibly completed an image", () => {
    expect(
      resolveAssistantMessageDisplayText({
        message: { text: "", streaming: false },
        collapsedTurnItems: [
          {
            kind: "work",
            id: "generated-image",
            entry: {
              id: "generated-image",
              createdAt: "2026-07-08T10:00:00.000Z",
              label: "Generated image",
              tone: "tool",
              itemType: "image_generation",
              activityKind: "tool.completed",
            },
          },
        ],
      }),
    ).toBeNull();
  });

  it("keeps the placeholder when a settled turn produced no visible content", () => {
    expect(
      resolveAssistantMessageDisplayText({
        message: { text: "", streaming: false },
      }),
    ).toBe("(empty response)");
  });

  it("does not mistake an unfinished or failed image tool row for produced content", () => {
    const imageEntry = {
      id: "generated-image",
      createdAt: "2026-07-08T10:00:00.000Z",
      label: "Generating image",
      tone: "tool" as const,
      itemType: "image_generation" as const,
      activityKind: "tool.started",
    };
    expect(
      resolveAssistantMessageDisplayText({
        message: { text: "", streaming: false },
        leadingWorkEntries: [imageEntry],
      }),
    ).toBe("(empty response)");
    expect(
      resolveAssistantMessageDisplayText({
        message: { text: "", streaming: false },
        leadingWorkEntries: [
          { ...imageEntry, activityKind: "tool.completed", tone: "error" as const },
        ],
      }),
    ).toBe("(empty response)");
  });

  it("preserves real assistant text even when the same turn generated an image", () => {
    expect(
      resolveAssistantMessageDisplayText({
        message: { text: "Here is your image.", streaming: false },
        inlineWorkEntries: [
          {
            id: "generated-image",
            createdAt: "2026-07-08T10:00:00.000Z",
            label: "Generated image",
            tone: "tool",
            itemType: "image_generation",
            activityKind: "tool.completed",
          },
        ],
      }),
    ).toBe("Here is your image.");
  });
});

const userEntry = (id: string, createdAt: string, turnId?: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "message",
  createdAt,
  message: {
    id: MessageId.makeUnsafe(id),
    role: "user",
    text: "ask",
    createdAt,
    streaming: false,
    ...(turnId ? { turnId: TurnId.makeUnsafe(turnId) } : {}),
  },
});

const assistantEntry = (
  id: string,
  createdAt: string,
  opts: { turnId?: string; text?: string; streaming?: boolean; completedAt?: string },
): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "message",
  createdAt,
  message: {
    id: MessageId.makeUnsafe(id),
    role: "assistant",
    text: opts.text ?? "reply",
    createdAt,
    streaming: opts.streaming ?? false,
    ...(opts.turnId ? { turnId: TurnId.makeUnsafe(opts.turnId) } : {}),
    ...(opts.completedAt ? { completedAt: opts.completedAt } : {}),
  },
});

const workEntry = (
  id: string,
  createdAt: string,
  label: string,
  tone: "thinking" | "tool" | "info" | "error" = "tool",
): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: { id, createdAt, label, tone },
});

const proposedPlanEntry = (id: string, createdAt: string, turnId: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "proposed-plan",
  createdAt,
  proposedPlan: {
    id: OrchestrationProposedPlanId.makeUnsafe(id),
    turnId: TurnId.makeUnsafe(turnId),
    planMarkdown: "# Plan",
    implementedAt: null,
    implementationThreadId: null,
    createdAt,
    updatedAt: createdAt,
  },
});

const collapsedSignature = (row: Extract<MessagesTimelineRow, { kind: "message" }>): string[] =>
  (row.collapsedTurnItems ?? []).map((item) => `${item.kind}:${String(item.id)}`);

const backgroundCompletionEntry = (
  id: string,
  createdAt: string,
  description: string,
): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: {
    id,
    createdAt,
    label: `Subagent finished: ${description}`,
    tone: "info",
    backgroundTaskCompletion: { taskId: id, taskType: "local_agent", description },
  },
});

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();

const stoppedWork = (id: string, createdAt: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: { id, createdAt, label: "Agent", tone: "tool", turnId: TurnId.makeUnsafe("t1") },
});

const turnActivity = (
  id: string,
  turnId: string,
  kind: string,
  payload: OrchestrationThreadActivity["payload"],
  createdAt: string,
  tone: "info" | "error" = "info",
) => ({
  id: EventId.makeUnsafe(id),
  tone,
  kind,
  summary: kind,
  payload,
  turnId: TurnId.makeUnsafe(turnId),
  createdAt,
});

const visualActivity = (
  id: string,
  createdAt: string,
  payload: unknown,
): OrchestrationThreadActivity => ({
  id: EventId.makeUnsafe(id),
  tone: "info",
  kind: "visual.shown",
  summary: "Visual: Build time by package",
  payload: payload as OrchestrationThreadActivity["payload"],
  turnId: TurnId.makeUnsafe("t1"),
  createdAt,
});

const workerMonitorEntry = (id: string, createdAt: string, label: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: {
    id,
    createdAt,
    label,
    tone: "info",
    synaraWorkerNotice: {
      kind: "settled",
      marker: "✓",
      phrase: "finished",
      threads: [
        {
          threadId: "thread-1",
          title: "Worker",
          outcome: "completed",
          result: null,
          pr: null,
          projectId: null,
        },
      ],
    },
  },
});

const entry = (id: string, entryIds?: string[]) => ({
  id,
  createdAt: "2026-01-01T00:00:00Z",
  label: "Subagents",
  tone: "info" as const,
  subagentRun: { members: [], ...(entryIds ? { entryIds } : {}) },
});

const launch = (id: string, child: string, time: string): TimelineEntry => ({
  kind: "work",
  id,
  createdAt: time,
  entry: {
    id,
    createdAt: time,
    turnId: TurnId.makeUnsafe("t1"),
    label: "Subagents",
    tone: "info",
    subagents: [{ threadId: child, rawStatus: "running" }],
    subagentRun: {
      members: [
        {
          key: child,
          launchedAt: time,
          latestStep: null,
          outcome: null,
          failure: null,
          settledAt: null,
        },
      ],
    },
  },
});

const visualEntry = (id: string, createdAt: string, turnId: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: {
    id,
    createdAt,
    label: `Visual: ${id}`,
    tone: "info",
    activityKind: "visual.shown",
    turnId: TurnId.makeUnsafe(turnId),
    inlineVisual: {
      visualId: `vis_${id.padEnd(32, "0").slice(0, 32)}`,
      title: id,
      height: 200,
      byteLength: 100,
      sha256: "b".repeat(64),
    },
  },
});

describe("deriveMessagesTimelineRows", () => {
  type MessageTimelineRow = Extract<MessagesTimelineRow, { kind: "message" }>;

  const baseInput = {
    isWorking: false,
    worktreeSetup: null as WorktreeSetupSnapshot | null,
    worktreeSetupOpen: false,
    activeTurnStartedAt: null as string | null,
    turnDiffSummaryByAssistantMessageId: new Map(),
    revertTurnCountByUserMessageId: new Map(),
  };

  const messageRow = (rows: MessagesTimelineRow[], id: string): MessageTimelineRow | undefined =>
    rows.find(
      (row): row is MessageTimelineRow =>
        row.kind === "message" && row.message.id === MessageId.makeUnsafe(id),
    );

  it("treats an untagged reply after the last request as part of the live turn", () => {
    const entries = [
      userEntry("u1", "2026-01-01T00:00:00Z", "t1"),
      assistantEntry("earlier", "2026-01-01T00:00:01Z", { completedAt: "2026-01-01T00:00:01Z" }),
      userEntry("u2", "2026-01-01T00:00:02Z", "t2"),
      assistantEntry("untagged", "2026-01-01T00:00:03Z", {}),
      assistantEntry("other-turn", "2026-01-01T00:00:04Z", { turnId: "t1" }),
    ];
    const live = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("t2"),
      timelineEntries: entries,
    });
    expect(messageRow(live, "untagged")).toMatchObject({
      assistantTurnInProgress: true,
      assistantCopyStreaming: true,
    });
    // Before the last request, or tagged with another turn: settled chrome.
    expect(messageRow(live, "earlier")?.assistantTurnInProgress).toBe(false);
    expect(messageRow(live, "other-turn")?.assistantTurnInProgress).toBe(false);

    // Without a turn id yet (revert, reconnect, a follow-up before its turn
    // exists) nothing changes.
    const noTurnId = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: null,
      timelineEntries: entries,
    });
    expect(messageRow(noTurnId, "untagged")?.assistantTurnInProgress).toBe(false);
    const idle = deriveMessagesTimelineRows({
      ...baseInput,
      activeTurnInProgress: false,
      activeTurnId: TurnId.makeUnsafe("t2"),
      transcriptDetail: "full",
      timelineEntries: entries,
    });
    expect(messageRow(idle, "untagged")?.assistantTurnInProgress).toBe(false);
  });

  it("keeps an untagged live reply as the terminal answer of its unfolded turn", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("t1"),
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z", "t1"),
        workEntry("w1", "2026-01-01T00:00:01Z", "tool w1"),
        assistantEntry("untagged", "2026-01-01T00:00:02Z", {
          completedAt: "2026-01-01T00:00:02Z",
        }),
      ],
    });
    const row = messageRow(rows, "untagged");
    // Terminal, so it owns the turn's chrome once the turn ends, but it does not
    // fold or show that chrome while the turn is still live.
    expect(row?.showAssistantCopyButton).toBe(true);
    expect(row?.assistantTurnInProgress).toBe(true);
    expect(row?.collapsedTurnItems).toBeUndefined();
  });

  it("folds adjacent child groups into the settled turn without crossing narration", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        launch("a", "a", "2026-01-01T00:00:01Z"),
        launch("b", "b", "2026-01-01T00:00:02Z"),
        assistantEntry("narration", "2026-01-01T00:00:03Z", { turnId: "t1", text: "Next task" }),
        launch("c", "c", "2026-01-01T00:00:04Z"),
        assistantEntry("done", "2026-01-01T00:00:05Z", {
          turnId: "t1",
          text: "Done",
          completedAt: "2026-01-01T00:00:06Z",
        }),
      ],
    });
    // The Environment panel and Subagents dock list them; the transcript keeps
    // them inside "Worked for", still one row per launch group.
    expect(rows.filter((row) => row.kind === "work")).toEqual([]);
    const done = messageRow(rows, "done")!;
    expect(collapsedSignature(done)).toEqual(["work:a", "narration:narration", "work:c"]);
    expect(
      (done.collapsedTurnItems ?? []).flatMap((item) =>
        item.kind === "work" ? [item.entry.subagentRun?.entryIds ?? [item.entry.id]] : [],
      ),
    ).toEqual([["a", "b"], ["c"]]);
  });

  it("pins only subagent rows that still have a child at work", () => {
    expect(isPinnedSubagentRunEntry(entry("a"), new Set(["a"]))).toBe(true);
    expect(isPinnedSubagentRunEntry(entry("a", ["a", "b"]), new Set(["b"]))).toBe(true);
    expect(isPinnedSubagentRunEntry(entry("a"), new Set(["b"]))).toBe(false);
    expect(isPinnedSubagentRunEntry(entry("a"), undefined)).toBe(false);
    expect(
      isPinnedSubagentRunEntry(
        { id: "w", createdAt: "2026-01-01T00:00:00Z", label: "Read", tone: "tool" },
        new Set(["w"]),
      ),
    ).toBe(false);
  });

  it("keeps async question cards visible after their originating turn settles", () => {
    const question = assistantEntry("question", "2026-01-01T00:00:01Z", {
      turnId: "t1",
      text: "Which action?",
    });
    if (question.kind !== "message") throw new Error("Expected a message");
    question.message.asyncUserInput = { questions: [{ title: "Which action?" }] };
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        question,
        workEntry("w1", "2026-01-01T00:00:02Z", "Inspecting code"),
        assistantEntry("done", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "Done.",
          completedAt: "2026-01-01T00:00:04Z",
        }),
      ],
    });
    expect(messageRow(rows, "question")?.message.asyncUserInput?.questions).toEqual([
      { title: "Which action?" },
    ]);
    expect(
      messageRow(rows, "done")?.collapsedTurnItems?.some((item) => item.id === "question"),
    ).not.toBe(true);
  });

  // Launch turn, then two responses woken by background subagents finishing.
  const wokenResponseEntries = (options: { lastStreaming: boolean }): TimelineEntry[] => [
    userEntry("u1", "2026-01-01T00:00:00Z"),
    assistantEntry("plan", "2026-01-01T00:00:01Z", { turnId: "t1", text: "Launching" }),
    workEntry("launch", "2026-01-01T00:00:02Z", "Agent"),
    assistantEntry("launched", "2026-01-01T00:00:03Z", {
      turnId: "t1",
      text: "Launched 2 subagents.",
      completedAt: "2026-01-01T00:00:04Z",
    }),
    backgroundCompletionEntry("done-1", "2026-01-01T00:01:00Z", "First"),
    workEntry("check-1", "2026-01-01T00:01:01Z", "Read file"),
    assistantEntry("report-1", "2026-01-01T00:01:02Z", {
      turnId: "t2",
      text: "Report 1",
      completedAt: "2026-01-01T00:01:03Z",
    }),
    backgroundCompletionEntry("done-2", "2026-01-01T00:02:00Z", "Second"),
    workEntry("check-2", "2026-01-01T00:02:01Z", "Read file"),
    assistantEntry("report-2", "2026-01-01T00:02:02Z", {
      turnId: "turn-3",
      text: "Report 2",
      streaming: options.lastStreaming,
      ...(options.lastStreaming ? {} : { completedAt: "2026-01-01T00:02:03Z" }),
    }),
  ];

  it("folds each settled woken response on its own, names the task in its header, and ends the reply once", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: wokenResponseEntries({ lastStreaming: false }),
    });

    expect(collapsedSignature(messageRow(rows, "launched")!)).toEqual([
      "narration:plan",
      "work:launch",
    ]);
    expect(collapsedSignature(messageRow(rows, "report-1")!)).toEqual([
      "work:done-1",
      "work:check-1",
    ]);
    expect(collapsedSignature(messageRow(rows, "report-2")!)).toEqual([
      "work:done-2",
      "work:check-2",
    ]);
    // The completion line is gone: the woken turn's header says what woke it.
    expect(rows.some((row) => row.kind === "work")).toBe(false);
    expect(messageRow(rows, "launched")?.turnHeader?.resumedBy).toBeNull();
    expect(messageRow(rows, "report-1")?.turnHeader?.resumedBy).toEqual([
      { description: "First", outcome: "finished" },
    ]);
    expect(formatTurnHeaderLabel(messageRow(rows, "report-2")!.turnHeader!)).toBe(
      "Resumed: “Second” finished · 3.0s",
    );
    // A woken response's clock starts when the subagent finished, not when the
    // previous reply did.
    expect(messageRow(rows, "report-1")?.durationStart).toBe("2026-01-01T00:01:00Z");

    // A reply the background tasks carried on ends only once, on its last answer.
    expect(messageRow(rows, "launched")?.assistantResponseContinues).toBe(true);
    expect(messageRow(rows, "report-1")?.assistantResponseContinues).toBe(true);
    expect(messageRow(rows, "report-2")?.assistantResponseContinues).toBeUndefined();
    // Each response still owns its terminal answer (turn header, changed files).
    expect(messageRow(rows, "launched")?.showAssistantCopyButton).toBe(true);
    expect(messageRow(rows, "report-2")?.showAssistantCopyButton).toBe(true);
    // Copy takes the whole reply from its last answer.
    expect(messageRow(rows, "report-2")?.assistantReplyCopyText).toBe(
      "Launched 2 subagents.\n\nReport 1\n\nReport 2",
    );
    expect(messageRow(rows, "launched")?.assistantReplyCopyText).toBeUndefined();
  });

  it.each(["task", "monitor"])(
    "opens a live turn woken by a %s with a Resumed header",
    (wakeKind) => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        isWorking: true,
        activeTurnInProgress: true,
        activeTurnId: TurnId.makeUnsafe("turn-3"),
        activeTurnStartedAt: "2026-01-01T00:02:00.500Z",
        timelineEntries: wokenResponseEntries({ lastStreaming: true }).map((row) => {
          if (wakeKind !== "monitor" || row.kind !== "work" || !row.entry.backgroundTaskCompletion)
            return row;
          const { backgroundTaskCompletion: completion, ...entry } = row.entry;
          return {
            ...row,
            entry: {
              ...entry,
              monitorNotification: {
                taskId: completion.taskId,
                name: completion.description ?? "Monitor",
                output: "CI finished",
                outcome: "completed" as const,
              },
            },
          };
        }),
      });

      const headerIndex = rows.findIndex((row) => row.kind === "working-header");
      const header = rows[headerIndex];
      expect(header?.kind === "working-header" && header.resumedBy).toEqual([
        { description: "Second", outcome: "finished" },
      ]);
      // It sits right after the previous turn, where the completion line was.
      const previous = rows[headerIndex - 1];
      expect(previous?.kind === "message" && previous.message.id).toBe("report-1");
      expect(rows.some((row) => row.kind === "work" && row.id === "entry-done-2")).toBe(false);
    },
  );

  it("keeps earlier responses folded while a background task wakes a new one", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("turn-3"),
      timelineEntries: wokenResponseEntries({ lastStreaming: true }),
    });

    expect(collapsedSignature(messageRow(rows, "launched")!)).toEqual([
      "narration:plan",
      "work:launch",
    ]);
    expect(collapsedSignature(messageRow(rows, "report-1")!)).toEqual([
      "work:done-1",
      "work:check-1",
    ]);
    expect(messageRow(rows, "report-2")?.collapsedTurnItems).toBeUndefined();
  });

  it("keeps the previous footer until the woken response writes an answer", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("turn-3"),
      timelineEntries: wokenResponseEntries({ lastStreaming: false }).slice(0, -1),
    });

    expect(messageRow(rows, "report-1")?.assistantResponseContinues).toBeUndefined();
  });

  it("keeps the previous response folded before the woken response writes anything", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("turn-3"),
      timelineEntries: wokenResponseEntries({ lastStreaming: false }).slice(0, -2),
    });

    expect(collapsedSignature(messageRow(rows, "report-1")!)).toEqual([
      "work:done-1",
      "work:check-1",
    ]);
  });

  it("keeps one response when a Monitor event arrives mid-turn", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("watching", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Watching CI",
          completedAt: "2026-01-01T00:00:02Z",
        }),
        {
          id: "entry-ci",
          kind: "work",
          createdAt: "2026-01-01T00:00:03Z",
          entry: {
            id: "ci",
            createdAt: "2026-01-01T00:00:03Z",
            label: "Monitor · CI updated",
            tone: "info",
            monitorNotification: {
              taskId: "ci",
              name: "CI",
              output: "build passed",
              outcome: "updated",
              midTurn: true,
            },
          },
        },
        workEntry("read", "2026-01-01T00:00:04Z", "Read file"),
        assistantEntry("done", "2026-01-01T00:00:05Z", {
          turnId: "t1",
          text: "CI is green.",
          completedAt: "2026-01-01T00:00:06Z",
        }),
      ],
    });

    expect(collapsedSignature(messageRow(rows, "done")!)).toEqual([
      "narration:watching",
      "work:ci",
      "work:read",
    ]);
    expect(messageRow(rows, "watching")).toBeUndefined();
    expect(messageRow(rows, "done")?.turnHeader?.resumedBy).toBeNull();
  });

  const outlivingTaskEntries = (
    options: {
      status?: "running" | "finished" | "failed" | "stopped";
      streaming?: boolean;
      reuseLaunchTurn?: boolean;
      completionId?: string;
      completionAt?: string;
      completionEventId?: string;
      completionType?: string;
      completionTurnId?: string;
      userBoundary?: boolean;
      omitWake?: boolean;
    } = {},
  ): TimelineEntry[] => {
    const startedAt = "2026-01-01T00:00:01Z";
    const completedAt = "2026-01-01T00:01:00Z";
    const status = options.status ?? "finished";
    const launch = workEntry("launch", startedAt, "Build app");
    if (launch.kind !== "work") throw new Error("Expected work entry");
    launch.entry.turnId = TurnId.makeUnsafe("launch-turn");
    launch.entry.backgroundTask = {
      taskId: "task",
      taskType: "local_bash",
      description: "Build app",
      command: "bun run build",
      startedAt,
      completedAt: status === "running" ? null : completedAt,
      status,
      completionActivityId: "task",
      exitCode: status === "finished" ? 0 : null,
    };
    const completion = backgroundCompletionEntry(
      options.completionId ?? "task",
      options.completionAt ?? completedAt,
      "Build app",
    );
    if (completion.kind !== "work" || !completion.entry.backgroundTaskCompletion)
      throw new Error("Expected completion");
    completion.entry.id = options.completionEventId ?? completion.entry.id;
    completion.entry.turnId = TurnId.makeUnsafe(options.completionTurnId ?? "launch-turn");
    completion.entry.backgroundTaskCompletion.taskType = options.completionType ?? "local_bash";
    completion.entry.backgroundTaskCompletion.outcome = status === "running" ? "finished" : status;
    return [
      userEntry("u1", "2026-01-01T00:00:00Z"),
      launch,
      assistantEntry("launched", "2026-01-01T00:00:02Z", {
        turnId: "launch-turn",
        text: "Build launched",
        completedAt: "2026-01-01T00:00:03Z",
      }),
      ...(options.omitWake ? [] : [completion]),
      ...(options.userBoundary ? [userEntry("u2", "2026-01-01T00:01:00.500Z")] : []),
      workEntry("check", "2026-01-01T00:01:01Z", "Check output"),
      assistantEntry("report", "2026-01-01T00:01:02Z", {
        turnId: options.reuseLaunchTurn ? "launch-turn" : "followup-turn",
        text: "App ready",
        streaming: options.streaming ?? false,
        ...(options.streaming ? {} : { completedAt: "2026-01-01T00:01:03Z" }),
      }),
    ];
  };

  it("times consecutive native task wakes from the first without accepting a stale turn end", () => {
    const turnId = TurnId.makeUnsafe("same-turn");
    const activity = (
      id: string,
      kind: string,
      payload: OrchestrationThreadActivity["payload"],
      seconds: number,
    ): OrchestrationThreadActivity => ({
      id: EventId.makeUnsafe(id),
      kind,
      payload,
      turnId,
      createdAt: at(seconds),
      summary: id,
      tone: "info",
    });
    const work = deriveWorkLogEntries(
      [
        activity(
          "moved",
          "runtime.warning",
          {
            nativeEventType: "background_tasks_changed",
            data: {
              tasks: ["a", "b"].map((id) => ({
                task_id: id,
                task_type: "local_bash",
                description: `Build ${id}`,
              })),
            },
          },
          1,
        ),
        activity("launch-end", "turn.completed", { state: "completed" }, 5),
        activity("done-a", "task.completed", { taskId: "a", status: "completed" }, 10),
        activity("done-b", "task.completed", { taskId: "b", status: "completed" }, 20),
      ],
      undefined,
    );
    const messages = [
      userEntry("request", at(0), "same-turn"),
      assistantEntry("launch", at(4), { turnId: "same-turn", completedAt: at(5) }),
      assistantEntry("report", at(30), { turnId: "same-turn", completedAt: at(30) }),
    ].flatMap((entry) => (entry.kind === "message" ? [entry.message] : []));
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: deriveTimelineEntries(messages, [], work),
      turnTimingByTurnId: new Map([
        [turnId, { startedAt: at(0), completedAt: at(15), interrupted: false }],
      ]),
    });

    const liveRows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: turnId,
      activeTurnStartedAt: at(10),
      timelineEntries: deriveTimelineEntries(
        messages.map((message) =>
          message.id === MessageId.makeUnsafe("report")
            ? { ...message, streaming: true, completedAt: undefined }
            : message,
        ),
        [],
        work,
      ),
    });
    expect(liveRows.find((row) => row.kind === "working-header")?.createdAt).toBe(at(10));

    // The stale end lies between the two wakes: validate against the latest
    // wake first, then extend only the start to include both completed tasks.
    expect(messageRow(rows, "report")?.turnHeader).toMatchObject({
      elapsed: "20s",
      endedAt: at(30),
      outcome: "completed",
      resumedBy: [
        { description: "Build a", outcome: "finished" },
        { description: "Build b", outcome: "finished" },
      ],
    });
    expect(
      rows.filter((row) => row.kind === "message" && row.message.role === "assistant"),
    ).toHaveLength(2);
  });

  it("keeps the launch row when its task's wake settles the follow-up", () => {
    const entries = outlivingTaskEntries({ streaming: true });
    const first = computeStableMessagesTimelineRows(
      deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: entries,
        activeTurnInProgress: true,
        isWorking: true,
        activeTurnId: TurnId.makeUnsafe("followup-turn"),
      }),
      { result: [], byId: new Map() },
    );
    const settledEntries = [...entries.slice(0, -1), ...outlivingTaskEntries().slice(-1)];
    const second = computeStableMessagesTimelineRows(
      deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: settledEntries,
      }),
      first,
    );
    const firstLaunch = messageRow(first.result, "launched")!;
    const secondLaunch = messageRow(second.result, "launched")!;
    expect(secondLaunch).toBe(firstLaunch);
    expect(collapsedSignature(secondLaunch)).toEqual(["work:launch"]);
    expect(collapsedSignature(messageRow(second.result, "report")!)).toEqual([
      "work:task",
      "work:check",
    ]);
    expect(messageRow(second.result, "report")?.turnHeader?.elapsed).toBe("3.0s");
    expect(messageRow(second.result, "u1")).toBe(messageRow(first.result, "u1"));
    const unchanged = computeStableMessagesTimelineRows(
      deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: settledEntries,
      }),
      second,
    );
    expect(unchanged).toBe(second);
  });

  it("folds a settled turn's narration and work into one collapsed group on the terminal message", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Looking into it",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        assistantEntry("a2", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "Almost there",
          completedAt: "2026-01-01T00:00:03Z",
        }),
        workEntry("w2", "2026-01-01T00:00:04Z", "tool 2"),
        assistantEntry("a3", "2026-01-01T00:00:05Z", {
          turnId: "t1",
          text: "All done",
          completedAt: "2026-01-01T00:00:06Z",
        }),
      ],
    });

    const visibleMessageIds = rows
      .filter((row): row is MessageTimelineRow => row.kind === "message")
      .map((row) => String(row.message.id));
    expect(visibleMessageIds).toEqual(["u1", "a3"]);

    const terminal = messageRow(rows, "a3");
    expect(terminal).toBeDefined();
    expect(collapsedSignature(terminal!)).toEqual([
      "narration:a1",
      "work:w1",
      "narration:a2",
      "work:w2",
    ]);
    expect(terminal!.inlineWorkEntries).toBeUndefined();
    // Timed from the user message, not from the last intermediate narration.
    expect(terminal!.turnHeader?.elapsed).toBe("6.0s");
    expect(rows.some((row) => row.kind === "work")).toBe(false);
  });

  it("folds settled message-segments into the collapsed group instead of stranding the turn", () => {
    // Streaming delivery splits a settled assistant message whose deltas were
    // interleaved with tool rows into message-segment slices. Those slices must
    // not stop the fold scan, or everything earlier in the turn renders above
    // the "Worked for..." disclosure.
    const segmented: ChatMessage = {
      id: MessageId.makeUnsafe("seg-msg"),
      role: "assistant",
      text: "part one part two",
      createdAt: "2026-01-01T00:00:03Z",
      streaming: false,
      turnId: TurnId.makeUnsafe("t1"),
      textSegments: [
        {
          startedAt: "2026-01-01T00:00:03Z",
          endedAt: "2026-01-01T00:00:03Z",
          sequence: 1,
          text: "part one ",
        },
        {
          startedAt: "2026-01-01T00:00:05Z",
          endedAt: "2026-01-01T00:00:05Z",
          sequence: 2,
          text: "part two",
        },
      ],
    };
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Looking into it",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        {
          id: "entry-seg-msg#seg:0",
          kind: "message-segment",
          createdAt: "2026-01-01T00:00:03Z",
          sequence: 1,
          message: segmented,
          segmentIndex: 0,
        },
        workEntry("w2", "2026-01-01T00:00:04Z", "tool 2"),
        {
          id: "entry-seg-msg#seg:1",
          kind: "message-segment",
          createdAt: "2026-01-01T00:00:05Z",
          sequence: 2,
          message: segmented,
          segmentIndex: 1,
        },
        assistantEntry("a2", "2026-01-01T00:00:06Z", {
          turnId: "t1",
          text: "All done",
          completedAt: "2026-01-01T00:00:07Z",
        }),
      ],
    });

    expect(rows.map((row) => row.kind)).toEqual(["message", "message"]);
    const terminal = messageRow(rows, "a2");
    expect(terminal).toBeDefined();
    expect(collapsedSignature(terminal!)).toEqual([
      "narration:a1",
      "work:w1",
      "narration:seg-msg",
      "work:w2",
    ]);
    // The segmented message folds once and keeps its original reference.
    const narration = terminal!.collapsedTurnItems!.find(
      (item) => item.kind === "narration" && item.id === "seg-msg",
    );
    expect(narration?.kind === "narration" && narration.message).toBe(segmented);
    expect(terminal!.turnHeader?.elapsed).toBe("7.0s");
  });

  it("resolves a folded assistant match to the terminal row that now owns it", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Looking into the error",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        assistantEntry("a2", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "All done",
          completedAt: "2026-01-01T00:00:04Z",
        }),
      ],
    });

    const terminalIndex = rows.findIndex(
      (row) => row.kind === "message" && row.message.id === MessageId.makeUnsafe("a2"),
    );
    expect(
      rows.some((row) => row.kind === "message" && row.message.id === MessageId.makeUnsafe("a1")),
    ).toBe(false);
    expect(resolveThreadFindJumpTarget(rows, { messageId: MessageId.makeUnsafe("a1") })).toEqual({
      rowIndex: terminalIndex,
      visibleMessageId: MessageId.makeUnsafe("a2"),
      expandCollapsedWorkMessageId: MessageId.makeUnsafe("a2"),
      collapsedNarrationMessageId: MessageId.makeUnsafe("a1"),
    });
    expect(resolveThreadFindJumpTarget(rows, { messageId: MessageId.makeUnsafe("a2") })).toEqual({
      rowIndex: terminalIndex,
      visibleMessageId: MessageId.makeUnsafe("a2"),
    });
  });

  it("times the collapsed disclosure from the turn start, not the last intermediate assistant message", () => {
    // Mirrors a provider failure + retry: the first attempt's assistant message
    // completes 22m20s in, the retry answers 40s later. The disclosure folds
    // the whole run, so the timer must cover it too — not just the retry tail.
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        workEntry("w1", "2026-01-01T00:00:05Z", "long tool work"),
        assistantEntry("a1", "2026-01-01T00:22:20Z", {
          turnId: "t1",
          text: "The provider run failed",
          completedAt: "2026-01-01T00:22:20Z",
        }),
        workEntry("w2", "2026-01-01T00:22:30Z", "retry work"),
        assistantEntry("a2", "2026-01-01T00:23:00Z", {
          turnId: "t2",
          text: "All done",
          completedAt: "2026-01-01T00:23:00Z",
        }),
      ],
    });

    const terminal = messageRow(rows, "a2");
    expect(terminal).toBeDefined();
    expect(collapsedSignature(terminal!)).toEqual(["work:w1", "narration:a1", "work:w2"]);
    expect(terminal!.turnHeader?.elapsed).toBe("23m");
  });

  it("times a request-less subagent run from its turn, not from its single message", () => {
    // A subagent child thread has no user message: the message clock spans 1ms.
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        workEntry("sleep", "2026-01-01T00:00:01Z", "sleep 8"),
        assistantEntry("child-answer", "2026-01-01T00:00:08.999Z", {
          turnId: "child-turn",
          completedAt: "2026-01-01T00:00:09Z",
        }),
      ],
      turnTimingByTurnId: deriveTurnTimingByTurnId({
        turnDiffSummaries: [],
        latestTurn: {
          turnId: TurnId.makeUnsafe("child-turn"),
          state: "completed",
          startedAt: "2026-01-01T00:00:00.500Z",
          completedAt: "2026-01-01T00:00:09.000Z",
        },
        activities: [],
      }),
    });

    expect(messageRow(rows, "child-answer")?.turnHeader?.elapsed).toBe("8.5s");
    expect(messageRow(rows, "child-answer")?.turnHeader?.outcome).toBe("completed");
  });

  it("times a stopped turn to its interruption and marks it stopped", () => {
    // The preamble settles 5.8s in; the user stops the turn 16s in.
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("preamble", "2026-01-01T00:00:01Z", {
          turnId: "stopped-turn",
          completedAt: "2026-01-01T00:00:05.800Z",
        }),
        workEntry("agents", "2026-01-01T00:00:06Z", "Agent"),
        userEntry("u2", "2026-01-01T00:00:30Z"),
        assistantEntry("next", "2026-01-01T00:00:31Z", {
          turnId: "next-turn",
          completedAt: "2026-01-01T00:00:32Z",
        }),
      ],
      turnTimingByTurnId: deriveTurnTimingByTurnId({
        turnDiffSummaries: [
          makeSummary({
            turnId: "stopped-turn",
            startedAt: "2026-01-01T00:00:00.200Z",
            completedAt: "2026-01-01T00:00:16.200Z",
            status: "missing",
          }),
        ],
        latestTurn: {
          turnId: TurnId.makeUnsafe("next-turn"),
          state: "completed",
          startedAt: "2026-01-01T00:00:30.100Z",
          completedAt: "2026-01-01T00:00:32Z",
        },
        activities: [
          {
            id: EventId.makeUnsafe("turn-stopped"),
            tone: "info",
            kind: "turn.completed",
            summary: "Turn interrupted",
            payload: { state: "interrupted" },
            turnId: TurnId.makeUnsafe("stopped-turn"),
            createdAt: "2026-01-01T00:00:16.200Z",
          },
        ],
      }),
    });

    const stopped = messageRow(rows, "preamble");
    expect(stopped?.turnHeader?.elapsed).toBe("16s");
    expect(stopped?.turnHeader?.outcome).toBe("interrupted");
    expect(messageRow(rows, "next")?.turnHeader?.outcome).toBe("completed");
  });

  it("marks a turn stopped before it wrote anything on its last work row", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        stoppedWork("agent-1", "2026-01-01T00:00:01Z"),
        stoppedWork("agent-2", "2026-01-01T00:00:02Z"),
      ],
      turnTimingByTurnId: deriveTurnTimingByTurnId({
        turnDiffSummaries: [],
        latestTurn: {
          turnId: TurnId.makeUnsafe("t1"),
          state: "interrupted",
          startedAt: "2026-01-01T00:00:00.500Z",
          completedAt: "2026-01-01T00:00:16.500Z",
        },
        activities: [],
      }),
    });

    const work = rows.filter((row) => row.kind === "work");
    expect(work).toHaveLength(1);
    expect(work[0]).toMatchObject({
      turnEndMarker: { elapsed: "16s", outcome: "interrupted", reason: null },
    });
  });

  it("ends a turn stopped after publishing a visual below that visual", () => {
    const turnId = TurnId.makeUnsafe("t1");
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        {
          id: "entry-tool",
          kind: "work",
          createdAt: "2026-01-01T00:00:01Z",
          entry: {
            id: "tool",
            createdAt: "2026-01-01T00:00:01Z",
            label: "Agent",
            tone: "tool",
            turnId,
          },
        },
        {
          id: "entry-visual",
          kind: "work",
          createdAt: "2026-01-01T00:00:02Z",
          entry: {
            id: "visual",
            createdAt: "2026-01-01T00:00:02Z",
            label: "Visual: Budget",
            tone: "info",
            activityKind: "visual.shown",
            turnId,
            inlineVisual: {
              visualId: `vis_${"c".repeat(32)}`,
              title: "Budget",
              height: 200,
              byteLength: 100,
              sha256: "d".repeat(64),
            },
          },
        },
      ],
      turnTimingByTurnId: deriveTurnTimingByTurnId({
        turnDiffSummaries: [],
        latestTurn: {
          turnId,
          state: "interrupted",
          startedAt: "2026-01-01T00:00:00.500Z",
          completedAt: "2026-01-01T00:00:16.500Z",
        },
        activities: [],
      }),
    });

    // The stop line closes the turn after everything it showed.
    expect(rows.map((row) => row.kind)).toEqual(["message", "work", "inline-visual"]);
    expect(rows[1]).not.toHaveProperty("turnEndMarker");
    expect(rows[2]).toMatchObject({
      turnEndMarker: { elapsed: "16s", outcome: "interrupted", reason: null },
    });
  });

  it("anchors the live header to the running turn's request, above queued requests", () => {
    const request = userEntry("u1", "2026-01-01T00:00:00Z");
    if (request.kind !== "message") throw new Error("Expected a message");
    request.message.turnId = TurnId.makeUnsafe("live-turn");
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("live-turn"),
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      timelineEntries: [
        request,
        workEntry("sleep", "2026-01-01T00:00:02Z", "sleep 15"),
        userEntry("queued", "2026-01-01T00:00:05Z"),
      ],
    });

    expect(rows.map((row) => row.kind)).toEqual([
      "message",
      "working-header",
      "work",
      "message",
      "working",
    ]);
  });

  it("times a response woken by a background task from its own turn", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: wokenResponseEntries({ lastStreaming: false }),
      turnTimingByTurnId: deriveTurnTimingByTurnId({
        turnDiffSummaries: [
          makeSummary({
            turnId: "t1",
            startedAt: "2026-01-01T00:00:00.100Z",
            completedAt: "2026-01-01T00:00:04Z",
          }),
          // The provider opens the woken turn only when it replies, in a burst.
          makeSummary({
            turnId: "t2",
            startedAt: "2026-01-01T00:01:02.900Z",
            completedAt: "2026-01-01T00:01:02.901Z",
          }),
        ],
        latestTurn: null,
        activities: [],
      }),
    });

    expect(messageRow(rows, "launched")?.turnHeader?.elapsed).toBe("3.9s");
    expect(messageRow(rows, "report-1")?.turnHeader?.elapsed).toBe("2.9s");
  });

  it.each([false, true])(
    "keeps both durations when the provider reuses the launching turn id (latest timing=%s)",
    (latestTiming) => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: [
          userEntry("request", "2026-01-01T00:00:00Z"),
          assistantEntry("launch", "2026-01-01T00:00:04Z", {
            turnId: "same-turn",
            completedAt: "2026-01-01T00:00:04Z",
          }),
          backgroundCompletionEntry("done", "2026-01-01T00:00:21Z", "Delayed echo"),
          assistantEntry("resumed", "2026-01-01T00:00:24Z", {
            turnId: "same-turn",
            completedAt: "2026-01-01T00:00:24Z",
          }),
        ],
        turnTimingByTurnId: new Map([
          [
            TurnId.makeUnsafe("same-turn"),
            {
              startedAt: latestTiming ? "2026-01-01T00:00:21Z" : "2026-01-01T00:00:00Z",
              completedAt: latestTiming ? "2026-01-01T00:00:24Z" : "2026-01-01T00:00:04Z",
              interrupted: false,
            },
          ],
        ]),
      });
      expect(messageRow(rows, "resumed")?.turnHeader?.elapsed).toBe("3.0s");
      expect(messageRow(rows, "resumed")?.turnHeader?.endedAt).toBe("2026-01-01T00:00:24Z");
      expect(messageRow(rows, "launch")?.turnHeader?.elapsed).toBe("4.0s");
      expect(messageRow(rows, "launch")?.turnHeader?.endedAt).toBe("2026-01-01T00:00:04Z");
    },
  );

  it.each([true, false])(
    "preserves the settled launch and live resumed boundary for a reused turn id (streaming=%s)",
    (streaming) => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        isWorking: true,
        activeTurnInProgress: true,
        activeTurnId: TurnId.makeUnsafe("same-turn"),
        activeTurnStartedAt: "2026-01-01T00:00:00Z",
        timelineEntries: [
          userEntry("request", "2026-01-01T00:00:00Z", "same-turn"),
          assistantEntry("launch", "2026-01-01T00:00:04Z", {
            turnId: "same-turn",
            completedAt: "2026-01-01T00:00:04Z",
          }),
          backgroundCompletionEntry("done", "2026-01-01T00:00:21Z", "Delayed echo"),
          ...(streaming
            ? [
                assistantEntry("resumed", "2026-01-01T00:00:22Z", {
                  turnId: "same-turn",
                  streaming: true,
                }),
              ]
            : []),
        ],
        turnTimingByTurnId: new Map([
          [
            TurnId.makeUnsafe("same-turn"),
            {
              startedAt: "2026-01-01T00:00:00Z",
              completedAt: "2026-01-01T00:00:04Z",
              interrupted: false,
            },
          ],
        ]),
      });
      expect(messageRow(rows, "launch")?.turnHeader?.elapsed).toBe("4.0s");
      expect(messageRow(rows, "launch")?.assistantTurnInProgress).toBe(false);
      expect(rows.map((row) => row.id)).toEqual([
        "entry-request",
        "entry-launch",
        "working-header-row",
        ...(streaming ? ["entry-resumed"] : []),
        "working-indicator-row",
      ]);
      expect(rows.find((row) => row.kind === "working-header")).toMatchObject({
        createdAt: "2026-01-01T00:00:21Z",
        resumedBy: [{ description: "Delayed echo", outcome: "finished" }],
      });
    },
  );

  it("keeps a bound live request when a background notification arrives during its response", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("live-turn"),
      activeTurnStartedAt: "2026-01-01T00:00:01Z",
      timelineEntries: [
        userEntry("request", "2026-01-01T00:00:00Z", "live-turn"),
        assistantEntry("stream", "2026-01-01T00:00:02Z", { turnId: "live-turn", streaming: true }),
        backgroundCompletionEntry("done", "2026-01-01T00:00:21Z", "Other work"),
      ],
    });
    expect(rows[1]).toMatchObject({ kind: "working-header", createdAt: "2026-01-01T00:00:01Z" });
    expect(rows[1]?.kind === "working-header" && rows[1].resumedBy).toBeUndefined();
  });

  describe("turn headers", () => {
    it.each([
      { state: "interrupted", stopRequested: true, outcome: "stopped" },
      { state: "interrupted", stopRequested: false, outcome: "interrupted" },
      { state: "failed", stopRequested: true, outcome: "interrupted" },
    ] as const)(
      "gives an empty $state turn its own $outcome header without marking queued requests",
      ({ state, stopRequested, outcome }) => {
        const rows = deriveMessagesTimelineRows({
          ...baseInput,
          timelineEntries: [
            userEntry("request", "2026-01-01T00:00:00Z", "empty-turn"),
            userEntry("queued", "2026-01-01T00:00:01Z"),
          ],
          turnTimingByTurnId: deriveTurnTimingByTurnId({
            turnDiffSummaries: [],
            latestTurn: null,
            activities: [
              turnActivity("start", "empty-turn", "turn.started", {}, "2026-01-01T00:00:00Z"),
              ...(stopRequested
                ? [
                    turnActivity(
                      "stop",
                      "empty-turn",
                      "turn.stop-requested",
                      { requestedBy: "user" },
                      "2026-01-01T00:00:01Z",
                    ),
                  ]
                : []),
              turnActivity(
                "done",
                "empty-turn",
                "turn.completed",
                { state },
                "2026-01-01T00:00:02Z",
              ),
            ],
          }),
        });
        expect(messageRow(rows, "request")?.turnHeader).toEqual({
          elapsed: "2.0s",
          endedAt: "2026-01-01T00:00:02Z",
          outcome,
          reason: null,
          resumedBy: null,
        });
        expect(messageRow(rows, "queued")?.turnHeader).toBeUndefined();
        expect(messageRow(rows, "queued")?.turnEndMarker).toBeUndefined();
      },
    );

    it("keeps an empty live request without a terminal header after Stop intent", () => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: [userEntry("request", "2026-01-01T00:00:00Z", "empty-turn")],
        turnTimingByTurnId: deriveTurnTimingByTurnId({
          turnDiffSummaries: [],
          latestTurn: null,
          activities: [
            turnActivity("start", "empty-turn", "turn.started", {}, "2026-01-01T00:00:00Z"),
            turnActivity(
              "stop",
              "empty-turn",
              "turn.stop-requested",
              { requestedBy: "user" },
              "2026-01-01T00:00:01Z",
            ),
          ],
        }),
      });
      expect(messageRow(rows, "request")?.turnHeader).toBeUndefined();
    });
    const threeTurns = [
      userEntry("u1", "2026-01-01T00:00:00Z"),
      assistantEntry("a1", "2026-01-01T00:00:05Z", {
        turnId: "t1",
        text: "One",
        completedAt: "2026-01-01T00:00:06Z",
      }),
      userEntry("u2", "2026-01-01T00:01:00Z"),
      workEntry("w2", "2026-01-01T00:01:01Z", "Ran ls"),
      assistantEntry("a2", "2026-01-01T00:01:05Z", {
        turnId: "t2",
        text: "Two",
        completedAt: "2026-01-01T00:01:06Z",
      }),
      userEntry("u3", "2026-01-01T00:02:00Z"),
      assistantEntry("a3", "2026-01-01T00:02:05Z", {
        turnId: "turn-third",
        text: "Three",
        completedAt: "2026-01-01T00:02:20Z",
      }),
    ];
    const timings = (activities: ReturnType<typeof turnActivity>[]) =>
      deriveTurnTimingByTurnId({
        turnDiffSummaries: [
          makeSummary({
            turnId: "t1",
            startedAt: "2026-01-01T00:00:00.500Z",
            completedAt: "2026-01-01T00:00:06Z",
          }),
          makeSummary({
            turnId: "t2",
            startedAt: "2026-01-01T00:01:00.500Z",
            completedAt: "2026-01-01T00:01:06Z",
          }),
        ],
        latestTurn: {
          turnId: TurnId.makeUnsafe("turn-third"),
          state: "completed",
          startedAt: "2026-01-01T00:02:00.500Z",
          completedAt: "2026-01-01T00:02:20Z",
        },
        activities,
      });

    it("gives every settled turn a header, with or without folded work", () => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: threeTurns,
        turnTimingByTurnId: timings([]),
      });

      expect(messageRow(rows, "a1")?.collapsedTurnItems).toBeUndefined();
      expect(messageRow(rows, "a1")?.turnHeader).toEqual({
        elapsed: "5.5s",
        endedAt: "2026-01-01T00:00:06Z",
        outcome: "completed",
        reason: null,
        resumedBy: null,
      });
      expect(formatTurnHeaderLabel(messageRow(rows, "a2")!.turnHeader!)).toBe("Worked for 5.5s");
      expect(collapsedSignature(messageRow(rows, "a2")!)).toEqual(["work:w2"]);
    });

    it("says who ended a turn early: the user or the provider, with its reason", () => {
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: threeTurns,
        turnTimingByTurnId: timings([
          turnActivity(
            "stop-request",
            "t2",
            "turn.stop-requested",
            { requestedBy: "user" },
            "2026-01-01T00:01:04Z",
          ),
          turnActivity(
            "stop",
            "t2",
            "turn.completed",
            { state: "interrupted" },
            "2026-01-01T00:01:06Z",
          ),
          turnActivity(
            "fail",
            "turn-third",
            "turn.completed",
            {
              state: "failed",
              errorMessage: "You've hit your usage limit. Upgrade or try again later.",
            },
            "2026-01-01T00:02:20Z",
            "error",
          ),
        ]),
      });

      expect(formatTurnHeaderLabel(messageRow(rows, "a2")!.turnHeader!)).toBe(
        "Stopped by you after 5.5s",
      );
      expect(messageRow(rows, "a3")?.turnHeader?.outcome).toBe("interrupted");
      expect(formatTurnHeaderLabel(messageRow(rows, "a3")!.turnHeader!)).toBe(
        "Interrupted after 20s · usage limit reached",
      );
    });

    it("ignores a runtime error the turn recovered from", () => {
      const timing = timings([
        turnActivity(
          "err",
          "t2",
          "runtime.error",
          { message: "Transient network error" },
          "2026-01-01T00:01:02Z",
          "error",
        ),
        turnActivity(
          "done",
          "t2",
          "turn.completed",
          { state: "completed" },
          "2026-01-01T00:01:06Z",
        ),
      ]);
      expect(timing.get(TurnId.makeUnsafe("t2"))?.failed).toBeUndefined();
    });

    it("attributes an interrupted turn to the user only after a Stop request for that turn", () => {
      const timing = timings([
        turnActivity(
          "stop",
          "t2",
          "turn.stop-requested",
          { requestedBy: "user" },
          "2026-01-01T00:01:04Z",
        ),
        turnActivity(
          "done2",
          "t2",
          "turn.completed",
          { state: "interrupted" },
          "2026-01-01T00:01:06Z",
        ),
        turnActivity(
          "done3",
          "turn-third",
          "turn.completed",
          { state: "interrupted" },
          "2026-01-01T00:02:20Z",
        ),
      ]);
      expect(timing.get(TurnId.makeUnsafe("t2"))?.stoppedByUser).toBe(true);
      expect(timing.get(TurnId.makeUnsafe("turn-third"))?.stoppedByUser).not.toBe(true);
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: threeTurns,
        turnTimingByTurnId: timing,
      });
      expect(messageRow(rows, "a2")?.turnHeader?.outcome).toBe("stopped");
      expect(messageRow(rows, "a3")?.turnHeader?.outcome).toBe("interrupted");
    });

    it.each([{}, { requestedBy: "agent" }, { requestedBy: "system" }] as const)(
      "keeps an interrupted turn neutral without explicit user provenance: %j",
      (payload) => {
        const timing = timings([
          turnActivity("stop", "t2", "turn.stop-requested", payload, "2026-01-01T00:01:04Z"),
          turnActivity(
            "done",
            "t2",
            "turn.completed",
            { state: "interrupted" },
            "2026-01-01T00:01:06Z",
          ),
        ]);
        expect(timing.get(TurnId.makeUnsafe("t2"))?.stoppedByUser).not.toBe(true);
      },
    );

    it("keeps a provider failure attributed to the provider despite a Stop request", () => {
      const timing = timings([
        turnActivity(
          "stop",
          "t2",
          "turn.stop-requested",
          { requestedBy: "user" },
          "2026-01-01T00:01:04Z",
        ),
        turnActivity(
          "failed",
          "t2",
          "turn.completed",
          { state: "failed", errorMessage: "Usage limit reached" },
          "2026-01-01T00:01:06Z",
          "error",
        ),
      ]);
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: threeTurns,
        turnTimingByTurnId: timing,
      });
      expect(formatTurnHeaderLabel(messageRow(rows, "a2")!.turnHeader!)).toBe(
        "Interrupted after 5.5s · usage limit reached",
      );
    });

    it("does not attribute an already interrupted turn to a later stale Stop request", () => {
      const timing = timings([
        turnActivity(
          "interrupted",
          "t2",
          "turn.completed",
          { state: "interrupted" },
          "2026-01-01T00:01:06Z",
        ),
        turnActivity(
          "late-stop",
          "t2",
          "turn.stop-requested",
          { requestedBy: "user" },
          "2026-01-01T00:01:07Z",
        ),
      ]);
      expect(timing.get(TurnId.makeUnsafe("t2"))?.stoppedByUser).not.toBe(true);
    });

    it("times historical turns from their lifecycle even without a checkpoint", () => {
      const timing = deriveTurnTimingByTurnId({
        turnDiffSummaries: [],
        latestTurn: null,
        activities: [
          turnActivity(
            "start",
            "t1",
            "turn.started",
            { model: "gpt-6-luna", provider: "codex" },
            "2026-01-01T00:00:00.500Z",
          ),
          turnActivity(
            "done",
            "t1",
            "turn.completed",
            { state: "completed" },
            "2026-01-01T00:00:06Z",
          ),
        ],
      });
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: threeTurns,
        turnTimingByTurnId: timing,
      });
      expect(messageRow(rows, "a1")?.turnHeader?.elapsed).toBe("5.5s");
    });

    it("marks a provider failure without an assistant response on its last work row", () => {
      const entry = workEntry("running", "2026-01-01T00:00:01Z", "Running command");
      if (entry.kind !== "work") throw new Error("Expected work");
      entry.entry.turnId = TurnId.makeUnsafe("t1");
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        timelineEntries: [userEntry("u1", "2026-01-01T00:00:00Z"), entry],
        turnTimingByTurnId: new Map([
          [
            TurnId.makeUnsafe("t1"),
            {
              startedAt: "2026-01-01T00:00:00Z",
              completedAt: "2026-01-01T00:00:16Z",
              interrupted: false,
              failed: true,
              failureReason: "usage limit reached",
            },
          ],
        ]),
      });
      expect(rows.at(-1)).toMatchObject({
        turnEndMarker: { outcome: "interrupted", elapsed: "16s", reason: "usage limit reached" },
      });
    });

    it("clips unknown provider reasons to one short line", () => {
      expect(summarizeTurnFailureReason({ errorCode: "server_overloaded" })).toBe(
        "model at capacity",
      );
      expect(summarizeTurnFailureReason({ message: `Boom\n${"x".repeat(200)}` })).toBe("Boom");
      expect(summarizeTurnFailureReason({ message: "y".repeat(200) })?.length).toBe(80);
      expect(summarizeTurnFailureReason({ message: "" })).toBeNull();
    });
  });

  it("keeps the live turn expanded instead of collapsing while it streams", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("t1"),
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Looking into it",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        assistantEntry("a3", "2026-01-01T00:00:05Z", {
          turnId: "t1",
          text: "still going",
          streaming: true,
        }),
      ],
    });

    expect(messageRow(rows, "a1")).toBeDefined();
    const terminal = messageRow(rows, "a3");
    expect(terminal).toBeDefined();
    expect(terminal!.collapsedTurnItems).toBeUndefined();
  });

  it("keeps pre-existing tool work above the new live narration text", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("t1"),
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "I will inspect it.",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "read files"),
        assistantEntry("a2", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "Here is what I found so far.",
          streaming: true,
        }),
        workEntry("w2", "2026-01-01T00:00:04Z", "search files"),
      ],
    });

    const streamingNarration = messageRow(rows, "a2");

    expect(streamingNarration?.leadingWorkEntries?.map((entry) => entry.id)).toEqual(["w1"]);
    expect(streamingNarration?.leadingWorkGroupId).toBe("entry-w1");
    expect(streamingNarration?.inlineWorkEntries?.map((entry) => entry.id)).toEqual(["w2"]);
    expect(streamingNarration?.inlineWorkGroupId).toBe("entry-w2");
  });

  it("folds a settled turn while background subagents are still running", () => {
    // SYN-143: an idle parent with live background subagents used to stay
    // half-folded, leaving a "Used N tools" summary above its answer.
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      activeTurnId: TurnId.makeUnsafe("t1"),
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Launching agents",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        assistantEntry("a2", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "Waiting for the agents",
          completedAt: "2026-01-01T00:00:04Z",
        }),
      ],
    });

    const visibleMessageIds = rows
      .filter((row): row is MessageTimelineRow => row.kind === "message")
      .map((row) => String(row.message.id));
    expect(visibleMessageIds).toEqual(["u1", "a2"]);
    expect(rows.some((row) => row.kind === "work")).toBe(false);
    expect(messageRow(rows, "a2")!.collapsedTurnItems?.map((item) => item.id)).toEqual([
      "a1",
      "w1",
    ]);
  });

  it("recomputes finished rows when the detail level changes", () => {
    const input = {
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Looking into it",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        assistantEntry("a2", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "All done",
          completedAt: "2026-01-01T00:00:04Z",
        }),
      ],
    };
    const folded = deriveMessagesTimelineRows({ ...input, transcriptDetail: "standard" });
    expect(messageRow(folded, "a2")?.collapsedTurnItems?.map((item) => item.id)).toEqual([
      "a1",
      "w1",
    ]);

    const rows = deriveMessagesTimelineRows({ ...input, transcriptDetail: "full" });

    const visibleMessageIds = rows
      .filter((row): row is MessageTimelineRow => row.kind === "message")
      .map((row) => String(row.message.id));
    expect(visibleMessageIds).toEqual(["u1", "a1", "a2"]);
    expect(messageRow(rows, "a2")!.collapsedTurnItems).toBeUndefined();
    expect(messageRow(rows, "a1")?.turnHeader?.elapsed).toBe("4.0s");
    expect(messageRow(rows, "a2")?.turnHeader).toBeUndefined();
  });

  it("keeps a just-settled tail assistant expanded when the active turn id is briefly unavailable", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        workEntry("w1", "2026-01-01T00:00:01Z", "tool 1"),
        assistantEntry("a1", "2026-01-01T00:00:02Z", {
          turnId: "t1",
          text: "All done",
          completedAt: "2026-01-01T00:00:03Z",
        }),
      ],
    });

    const terminal = messageRow(rows, "a1");
    expect(terminal).toBeDefined();
    expect(terminal!.leadingWorkEntries?.map((entry) => entry.id)).toEqual(["w1"]);
    expect(terminal!.inlineWorkEntries).toBeUndefined();
    expect(terminal!.collapsedTurnItems).toBeUndefined();
    expect(rows.some((row) => row.kind === "work")).toBe(false);
  });

  it("collapses an older settled turn when a follow-up user message is waiting for output", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnStartedAt: "2026-01-01T00:00:05Z",
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        workEntry("w1", "2026-01-01T00:00:01Z", "tool 1"),
        assistantEntry("a1", "2026-01-01T00:00:02Z", {
          turnId: "t1",
          text: "All done",
          completedAt: "2026-01-01T00:00:03Z",
        }),
        userEntry("u2", "2026-01-01T00:00:05Z"),
      ],
    });

    const previousAssistant = messageRow(rows, "a1");
    expect(previousAssistant).toBeDefined();
    expect(collapsedSignature(previousAssistant!)).toEqual(["work:w1"]);
    expect(previousAssistant!.inlineWorkEntries).toBeUndefined();
    expect(messageRow(rows, "u2")).toBeDefined();
    expect(rows.some((row) => row.kind === "work")).toBe(false);
  });

  it("collapses adjacent provider mini-turns into the same user-visible response", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "first preamble",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        assistantEntry("a2", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "first final",
          completedAt: "2026-01-01T00:00:03Z",
        }),
        assistantEntry("a3", "2026-01-01T00:00:04Z", {
          turnId: "t2",
          text: "second preamble",
          completedAt: "2026-01-01T00:00:04Z",
        }),
        workEntry("w2", "2026-01-01T00:00:05Z", "tool 2"),
        assistantEntry("a4", "2026-01-01T00:00:06Z", {
          turnId: "t2",
          text: "second final",
          completedAt: "2026-01-01T00:00:06Z",
        }),
      ],
    });

    const visibleMessageIds = rows
      .filter((row): row is MessageTimelineRow => row.kind === "message")
      .map((row) => String(row.message.id));
    expect(visibleMessageIds).toEqual(["u1", "a4"]);

    expect(collapsedSignature(messageRow(rows, "a4")!)).toEqual([
      "narration:a1",
      "work:w1",
      "narration:a2",
      "narration:a3",
      "work:w2",
    ]);
  });

  it("collapses turn work across an intervening proposed plan card", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "I have a plan",
          completedAt: "2026-01-01T00:00:01Z",
        }),
        workEntry("w1", "2026-01-01T00:00:02Z", "tool 1"),
        proposedPlanEntry("plan-1", "2026-01-01T00:00:03Z", "t1"),
        assistantEntry("a2", "2026-01-01T00:00:04Z", {
          turnId: "t1",
          text: "final",
          completedAt: "2026-01-01T00:00:05Z",
        }),
      ],
    });

    expect(rows.some((row) => row.kind === "proposed-plan")).toBe(true);
    expect(collapsedSignature(messageRow(rows, "a2")!)).toEqual(["narration:a1", "work:w1"]);
  });

  it.each(["messages", "standard", "full"] as const)(
    "puts MCP proposals in the answer recap at detail level %s",
    (transcriptDetail) => {
      const createdAt = "2026-01-01T00:00:02Z";
      const proposal: TimelineEntry = {
        id: "entry-mcp",
        kind: "work",
        createdAt,
        entry: {
          id: "mcp",
          createdAt,
          label: "Connect Paper",
          tone: "info",
          connectorProposalId: "paper",
        },
      };
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        transcriptDetail,
        timelineEntries: [
          userEntry("u1", "2026-01-01T00:00:00Z"),
          workEntry("w1", "2026-01-01T00:00:01Z", "List connectors"),
          proposal,
          workEntry("w2", "2026-01-01T00:00:03Z", "Read connector docs"),
          assistantEntry("a1", "2026-01-01T00:00:04Z", {
            turnId: "t1",
            text: "Review the connection to continue.",
            completedAt: "2026-01-01T00:00:05Z",
          }),
        ],
      });

      const answer = messageRow(rows, "a1")!;
      expect(answer.connectorProposalIds).toEqual(["paper"]);
      expect(rows.some((row) => row.id === proposal.id)).toBe(false);
      expect(collapsedSignature(answer)).toEqual(
        transcriptDetail === "standard" ? ["work:w1", "work:w2"] : [],
      );
    },
  );

  it("keeps a published visual visible while the rest of its turn collapses", () => {
    const visualPayload = {
      visualId: `vis_${"1".repeat(32)}`,
      title: "Build time by package",
      height: 360,
      byteLength: 2048,
      sha256: "a".repeat(64),
    };
    // From the persisted activities, as the transcript receives them: the
    // provider's own record of the tool call while its arguments still stream
    // in, the server's record once the visual is stored, and a record whose
    // payload no client could render (a path, not a visual id).
    const streamingCall: OrchestrationThreadActivity = {
      id: EventId.makeUnsafe("tool-call"),
      tone: "tool",
      kind: "tool.started",
      summary: "synara_show_visual started",
      payload: {
        itemType: "mcp_tool_call",
        title: "synara_show_visual",
        data: { toolName: "synara_show_visual", input: { title: "Build", html: "<svg><rect" } },
      },
      turnId: TurnId.makeUnsafe("t1"),
      createdAt: "2026-01-01T00:00:02.500Z",
    };
    const derived = deriveWorkLogEntries(
      [
        streamingCall,
        visualActivity("visual-1", "2026-01-01T00:00:03Z", visualPayload),
        visualActivity("visual-bad", "2026-01-01T00:00:03.500Z", {
          ...visualPayload,
          visualId: "../../etc/passwd",
        }),
      ],
      TurnId.makeUnsafe("t1"),
    );
    // Partial input never renders; only the stored visual does.
    expect(derived.map((entry) => [entry.id, entry.inlineVisual !== undefined])).toEqual([
      ["tool-call", false],
      ["visual-1", true],
    ]);
    const visualEntry = derived.find((entry) => entry.inlineVisual !== undefined)!;

    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        workEntry("w1", "2026-01-01T00:00:01Z", "tool 1"),
        assistantEntry("a0", "2026-01-01T00:00:02Z", {
          turnId: "t1",
          text: "Measuring",
          completedAt: "2026-01-01T00:00:02Z",
        }),
        {
          id: "entry-visual-1",
          kind: "work",
          createdAt: "2026-01-01T00:00:03Z",
          entry: visualEntry,
        },
        workEntry("w2", "2026-01-01T00:00:04Z", "tool 2"),
        assistantEntry("a1", "2026-01-01T00:00:05Z", {
          turnId: "t1",
          text: "Webpack dominates.",
          completedAt: "2026-01-01T00:00:06Z",
        }),
      ],
    });

    expect(rows.map((row) => row.kind)).toEqual(["message", "inline-visual", "message"]);
    expect(rows[1]).toMatchObject({ kind: "inline-visual", visual: visualPayload });
    // Narration and work on both sides of the visual still fold into the header.
    expect(collapsedSignature(messageRow(rows, "a1")!)).toEqual([
      "work:w1",
      "narration:a0",
      "work:w2",
    ]);
  });

  it("opens each settled response with its header above the visuals it kept", () => {
    const settled = [
      userEntry("u1", "2026-01-01T00:00:00Z", "t1"),
      workEntry("w1", "2026-01-01T00:00:01Z", "tool 1"),
      assistantEntry("a0", "2026-01-01T00:00:01.500Z", {
        turnId: "t1",
        text: "Measuring",
        completedAt: "2026-01-01T00:00:01.500Z",
      }),
      visualEntry("chart", "2026-01-01T00:00:02Z", "t1"),
      visualEntry("table", "2026-01-01T00:00:03Z", "t1"),
      assistantEntry("a1", "2026-01-01T00:00:04Z", {
        turnId: "t1",
        text: "Web dominates.",
        completedAt: "2026-01-01T00:00:05Z",
      }),
      userEntry("u2", "2026-01-01T00:01:00Z", "t2"),
      workEntry("w2", "2026-01-01T00:01:01Z", "tool 2"),
      visualEntry("trend", "2026-01-01T00:01:02Z", "t2"),
      assistantEntry("a2", "2026-01-01T00:01:03Z", {
        turnId: "t2",
        text: "It got faster.",
        completedAt: "2026-01-01T00:01:04Z",
      }),
      userEntry("u3", "2026-01-01T00:02:00Z", "turn-3"),
      workEntry("w3", "2026-01-01T00:02:01Z", "tool 3"),
      assistantEntry("a3", "2026-01-01T00:02:02Z", {
        turnId: "turn-3",
        text: "Text only.",
        completedAt: "2026-01-01T00:02:03Z",
      }),
    ];
    const rows = deriveMessagesTimelineRows({ ...baseInput, timelineEntries: settled });

    // Chronology holds: each turn's visuals, then its answer, then the next request.
    expect(rows.map((row) => (row.kind === "message" ? String(row.message.id) : row.id))).toEqual([
      "u1",
      "entry-chart",
      "entry-table",
      "a1",
      "u2",
      "entry-trend",
      "a2",
      "u3",
      "a3",
    ]);
    const visualRow = (id: string) =>
      rows.find(
        (row): row is Extract<MessagesTimelineRow, { kind: "inline-visual" }> =>
          row.kind === "inline-visual" && row.id === `entry-${id}`,
      )!;
    // The first visual of each turn renders that turn's header; later visuals
    // and the answer follow it, and the answer no longer renders it.
    expect(visualRow("chart").turnHeaderSource?.message.id).toBe(MessageId.makeUnsafe("a1"));
    expect(visualRow("table").turnHeaderSource).toBeUndefined();
    expect(messageRow(rows, "a1")).toMatchObject({ turnHeaderRowId: "entry-chart" });
    expect(visualRow("trend").turnHeaderSource?.message.id).toBe(MessageId.makeUnsafe("a2"));
    expect(messageRow(rows, "a2")).toMatchObject({ turnHeaderRowId: "entry-trend" });
    // Tool details stay in the header's disclosure.
    expect(collapsedSignature(messageRow(rows, "a1")!)).toEqual(["work:w1", "narration:a0"]);
    // A text-only turn keeps its header on its answer.
    expect(messageRow(rows, "a3")!.turnHeaderRowId).toBeUndefined();
    expect(messageRow(rows, "a3")!.turnHeader?.elapsed).toBeTruthy();
    expect(collapsedSignature(messageRow(rows, "a3")!)).toEqual(["work:w3"]);
    // Find opens folded narration on the row that renders the disclosure.
    expect(resolveThreadFindJumpTarget(rows, { messageId: MessageId.makeUnsafe("a0") })).toEqual({
      rowIndex: rows.indexOf(visualRow("chart")),
      visibleMessageId: MessageId.makeUnsafe("a1"),
      expandCollapsedWorkMessageId: MessageId.makeUnsafe("a1"),
      collapsedNarrationMessageId: MessageId.makeUnsafe("a0"),
    });

    // While a turn runs, a visual its reply has not placed yet waits for that
    // reply instead of showing above it and then moving into the text.
    const live = deriveMessagesTimelineRows({
      ...baseInput,
      isWorking: true,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("t4"),
      activeTurnStartedAt: "2026-01-01T00:03:00Z",
      timelineEntries: [
        ...settled,
        userEntry("u4", "2026-01-01T00:03:00Z", "t4"),
        visualEntry("live", "2026-01-01T00:03:01Z", "t4"),
        assistantEntry("a4", "2026-01-01T00:03:02Z", { turnId: "t4", streaming: true }),
      ],
    });
    expect(live.find((row) => row.id === "entry-live")).toBeUndefined();
    expect(messageRow(live, "a4")!.turnHeaderRowId).toBeUndefined();
  });

  it("draws a visual inside the reply that places it, with no row of its own", () => {
    const visualId = `vis_${"d".repeat(32)}`;
    const placed: TimelineEntry = {
      id: "entry-placed",
      kind: "work",
      createdAt: "2026-01-01T00:00:02Z",
      entry: {
        id: "placed",
        createdAt: "2026-01-01T00:00:02Z",
        label: "Visual: placed",
        tone: "info",
        activityKind: "visual.shown",
        turnId: TurnId.makeUnsafe("t1"),
        inlineVisual: {
          visualId,
          format: "components",
          title: "placed",
          height: 200,
          byteLength: 100,
          sha256: "b".repeat(64),
        },
      },
    };
    const entries = [
      userEntry("u1", "2026-01-01T00:00:00Z", "t1"),
      workEntry("w1", "2026-01-01T00:00:01Z", "tool 1"),
      placed,
      assistantEntry("a1", "2026-01-01T00:00:03Z", {
        turnId: "t1",
        text: `Before.\n\n\`\`\`synara-visual\n${visualId}\n\`\`\`\n\nAfter.`,
        completedAt: "2026-01-01T00:00:04Z",
      }),
    ];
    const rows = deriveMessagesTimelineRows({ ...baseInput, timelineEntries: entries });

    expect(rows.find((row) => row.kind === "inline-visual")).toBeUndefined();
    // The answer keeps its own turn header, as a text-only turn does.
    expect(messageRow(rows, "a1")!.turnHeaderRowId).toBeUndefined();
    expect(messageRow(rows, "a1")!.turnHeader?.elapsed).toBeTruthy();
    expect(collectInlineVisuals(entries).get(visualId)?.title).toBe("placed");
    // A quotation in another turn cannot move or suppress the original figure.
    const quoted = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        ...entries.slice(0, -1),
        assistantEntry("a1", "2026-01-01T00:00:03Z", { turnId: "t1", text: "Original answer." }),
        userEntry("u2", "2026-01-01T00:01:00Z", "t2"),
        assistantEntry("a2", "2026-01-01T00:01:01Z", {
          turnId: "t2",
          text: `\`\`\`synara-visual\n${visualId}\n\`\`\``,
        }),
      ],
    });
    expect(quoted.find((row) => row.kind === "inline-visual")?.id).toBe("entry-placed");
    // An intermediate narration that will be folded cannot own the visible placement.
    const narrated = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        ...entries,
        assistantEntry("a-final", "2026-01-01T00:00:05Z", { turnId: "t1", text: "Finished." }),
      ],
    });
    expect(narrated.find((row) => row.kind === "inline-visual")?.id).toBe("entry-placed");
  });

  it("keeps an answered question visible while the rest of the turn collapses", () => {
    const answered: TimelineEntry = {
      id: "entry-answered",
      kind: "work",
      createdAt: "2026-01-01T00:00:03Z",
      entry: {
        id: "answered",
        createdAt: "2026-01-01T00:00:03Z",
        label: "User input submitted",
        tone: "info",
        activityKind: "user-input.resolved",
        userInputExchange: [
          { id: "q", header: "Color", question: "Which color?", options: [], answer: "Amber" },
        ],
      },
    };
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        workEntry("w1", "2026-01-01T00:00:01Z", "tool 1"),
        answered,
        workEntry("w2", "2026-01-01T00:00:04Z", "tool 2"),
        assistantEntry("a1", "2026-01-01T00:00:05Z", {
          turnId: "t1",
          text: "final",
          completedAt: "2026-01-01T00:00:06Z",
        }),
      ],
    });

    expect(rows.map((row) => row.kind)).toEqual(["message", "user-input", "message"]);
    expect(collapsedSignature(messageRow(rows, "a1")!)).toEqual(["work:w1", "work:w2"]);
  });

  it.each(["before", "after"] as const)(
    "keeps a thread warning visible %s a settled reply",
    (position) => {
      const warning: TimelineEntry = {
        id: "thread-warning",
        kind: "work",
        createdAt: "2026-01-01T00:00:02Z",
        entry: {
          id: "thread-warning",
          createdAt: "2026-01-01T00:00:02Z",
          label: "Runtime warning",
          detail: "Approval review is unavailable.",
          tone: "info",
          activityKind: "runtime.warning",
          nativeEventType: "codex.guardianWarning",
        },
      };
      const assistant = assistantEntry("a1", "2026-01-01T00:00:03Z", {
        turnId: "t1",
        text: "Finished.",
        completedAt: "2026-01-01T00:00:04Z",
      });
      const rows = deriveMessagesTimelineRows({
        ...baseInput,
        conversationOnly: true,
        transcriptDetail: "standard",
        timelineEntries: [
          userEntry("u1", "2026-01-01T00:00:00Z"),
          ...(position === "before" ? [warning, assistant] : [assistant, warning]),
        ],
      });
      expect(
        rows.some(
          (row) =>
            row.kind === "work" &&
            row.groupedEntries.some((entry) => entry.id === "thread-warning"),
        ),
      ).toBe(true);
    },
  );

  it("keeps a worker-monitor row standalone before an assistant message", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        workEntry("w1", "2026-01-01T00:00:01Z", "tool 1"),
        workerMonitorEntry("m1", "2026-01-01T00:00:02Z", "✓ Worker finished"),
        assistantEntry("a1", "2026-01-01T00:00:03Z", {
          turnId: "t1",
          text: "All done.",
          completedAt: "2026-01-01T00:00:04Z",
        }),
      ],
    });

    // The monitor pill must stay its own work row: merging it into the
    // assistant's leading/inline work entries (or its collapsed turn) hides it
    // on conversation-only surfaces.
    const monitorRow = rows.find(
      (row): row is Extract<MessagesTimelineRow, { kind: "work" }> =>
        row.kind === "work" &&
        row.groupedEntries.some((entry) => entry.synaraWorkerNotice !== undefined),
    );
    expect(monitorRow?.id).toBe("entry-m1");
    const assistant = messageRow(rows, "a1")!;
    expect(
      (assistant.leadingWorkEntries ?? []).some(
        (entry) => entry.synaraWorkerNotice !== undefined,
      ) ||
        (assistant.inlineWorkEntries ?? []).some(
          (entry) => entry.synaraWorkerNotice !== undefined,
        ) ||
        (assistant.collapsedTurnItems ?? []).some(
          (item) => item.kind === "work" && item.entry.synaraWorkerNotice !== undefined,
        ),
    ).toBe(false);
  });

  it("keeps a worker-monitor row standalone after an assistant message", () => {
    const rows = deriveMessagesTimelineRows({
      ...baseInput,
      timelineEntries: [
        userEntry("u1", "2026-01-01T00:00:00Z"),
        assistantEntry("a1", "2026-01-01T00:00:01Z", {
          turnId: "t1",
          text: "Working on it.",
          completedAt: "2026-01-01T00:00:02Z",
        }),
        workerMonitorEntry("m1", "2026-01-01T00:00:03Z", "⚠ Worker is waiting for approval"),
      ],
    });

    const monitorRow = rows.find(
      (row): row is Extract<MessagesTimelineRow, { kind: "work" }> =>
        row.kind === "work" &&
        row.groupedEntries.some((entry) => entry.synaraWorkerNotice !== undefined),
    );
    expect(monitorRow?.id).toBe("entry-m1");
    expect(
      (messageRow(rows, "a1")?.inlineWorkEntries ?? []).some(
        (entry) => entry.synaraWorkerNotice !== undefined,
      ),
    ).toBe(false);
  });
});

const toolItem = (
  id: string,
  overrides: Partial<WorkLogEntry> = {},
): Extract<CollapsedTurnItem, { kind: "work" }> => ({
  kind: "work",
  id,
  entry: {
    id,
    createdAt: "2026-01-01T00:00:00Z",
    label: `tool ${id}`,
    tone: "tool",
    ...overrides,
  },
});

const narrationItem = (id: string): CollapsedTurnItem => ({
  kind: "narration",
  id,
  message: {
    id: MessageId.makeUnsafe(id),
    role: "assistant",
    text: "narration",
    createdAt: "2026-01-01T00:00:00Z",
    streaming: false,
  },
});

const chunkSignature = (items: ReadonlyArray<CollapsedTurnItem>): string[] =>
  chunkCollapsedTurnItems(items).map((chunk) =>
    chunk.kind === "tool-group"
      ? `group:${chunk.id}:${chunk.entries.map((entry) => entry.id).join("+")}`
      : `item:${chunk.item.kind}:${String(chunk.item.id)}`,
  );

describe("chunkCollapsedTurnItems", () => {
  it("folds consecutive tool runs and lets narration split them", () => {
    expect(
      chunkSignature([
        toolItem("w1"),
        toolItem("w2"),
        narrationItem("a1"),
        toolItem("w3"),
        toolItem("w4"),
        toolItem("w5"),
      ]),
    ).toEqual(["group:w1:w1+w2", "item:narration:a1", "group:w3:w3+w4+w5"]);
  });

  it("lets non-summarizable work rows split runs and render individually", () => {
    expect(
      chunkSignature([
        toolItem("w1"),
        toolItem("w2"),
        toolItem("err", { tone: "error" }),
        toolItem("w3"),
        toolItem("w4"),
      ]),
    ).toEqual(["group:w1:w1+w2", "item:work:err", "group:w3:w3+w4"]);
  });

  it("folds background task launches into the surrounding tool run", () => {
    const background = (id: string, status: "running" | "finished" | "stopped") =>
      toolItem(id, {
        backgroundTask: {
          taskId: id,
          taskType: "local_bash",
          description: id,
          command: `sleep 5 && echo ${id}`,
          status,
          startedAt: "2026-01-01T00:00:00Z",
          completedAt: status === "running" ? null : "2026-01-01T00:00:05Z",
          exitCode: status === "finished" ? 0 : null,
        },
      });
    expect(
      chunkSignature([
        toolItem("w1"),
        background("b1", "finished"),
        background("b2", "stopped"),
        narrationItem("a1"),
        background("b3", "running"),
        toolItem("w2"),
      ]),
    ).toEqual(["group:w1:w1+b1+b2", "item:narration:a1", "group:b3:b3+w2"]);
  });
});

const planSignature = (entries: ReadonlyArray<WorkLogEntry>): string[] =>
  planWorkEntryRenderChunks(entries).map((chunk) => {
    const ids = chunk.entries.map((entry) => entry.id).join("+");
    return chunk.summary === null ? `open:${ids}` : `collapsed:${ids}`;
  });

describe("planWorkEntryRenderChunks", () => {
  it("folds a run with running work behind a summary that counts it", () => {
    const entries = [
      toolItem("w1", { toolStatus: "running" }).entry,
      toolItem("w2").entry,
      toolItem("think", { tone: "thinking" }).entry,
      toolItem("w3").entry,
      toolItem("w4").entry,
    ];
    expect(planSignature(entries)).toEqual(["collapsed:w1+w2", "open:think", "collapsed:w3+w4"]);
    const [runningRun, , settledRun] = planWorkEntryRenderChunks(entries);
    expect(runningRun?.summary).toMatchObject({ runningCount: 1, runningLabel: "1 running" });
    expect(settledRun?.summary).toMatchObject({ runningCount: 0, runningLabel: null });
  });

  it("keeps singleton runs open, a running one too: nothing to summarize", () => {
    expect(
      planSignature([
        toolItem("w1", { toolStatus: "running" }).entry,
        toolItem("think", { tone: "thinking" }).entry,
        toolItem("w2").entry,
      ]),
    ).toEqual(["open:w1", "open:think", "open:w2"]);
  });
});

describe("capOpenWorkEntryRenderChunks", () => {
  const singletonRuns = [
    toolItem("w1").entry,
    toolItem("w2").entry,
    toolItem("think1", { tone: "thinking" }).entry,
    toolItem("w3").entry,
    toolItem("think2", { tone: "thinking" }).entry,
    toolItem("w4").entry,
    toolItem("think3", { tone: "thinking" }).entry,
    toolItem("w5").entry,
  ];

  it("preserves collapsed summaries and uncapped boundaries while limiting open entries", () => {
    const result = capOpenWorkEntryRenderChunks(planWorkEntryRenderChunks(singletonRuns), {
      expanded: false,
      maxVisibleEntries: 0,
      keep: "last",
      shouldCapEntry: (entry) => entry.tone === "tool",
    });

    expect(result.chunks.map((chunk) => chunk.entries.map((entry) => entry.id))).toEqual([
      ["w1", "w2"],
      ["think1"],
      [],
      ["think2"],
      [],
      ["think3"],
      [],
    ]);
    expect(result.hasOverflow).toBe(true);
    expect(result.hiddenEntryCount).toBe(3);
  });

  it("never hides one or two rows behind a Show more toggle", () => {
    for (const maxVisibleEntries of [1, 2]) {
      const result = capOpenWorkEntryRenderChunks(planWorkEntryRenderChunks(singletonRuns), {
        expanded: false,
        maxVisibleEntries,
        keep: "last",
        shouldCapEntry: (entry) => entry.tone === "tool",
      });
      expect(result.hasOverflow).toBe(false);
      expect(result.hiddenEntryCount).toBe(0);
      expect(result.chunks.flatMap((chunk) => chunk.entries.map((entry) => entry.id))).toEqual(
        singletonRuns.map((entry) => entry.id),
      );
    }
  });

  it("collapses only when at least three rows would hide", () => {
    expect(collapsibleHiddenRowCount(7, 6)).toBe(0);
    expect(collapsibleHiddenRowCount(8, 6)).toBe(0);
    expect(collapsibleHiddenRowCount(9, 6)).toBe(3);
    expect(collapsibleHiddenRowCount(4, 6)).toBe(0);
  });

  it("never caps a folded run: it already renders as one line", () => {
    const chunks = planWorkEntryRenderChunks([
      toolItem("w1").entry,
      toolItem("w2").entry,
      toolItem("w3").entry,
    ]);

    const result = capOpenWorkEntryRenderChunks(chunks, {
      expanded: false,
      maxVisibleEntries: 2,
      keep: "last",
    });

    expect(result.chunks).toEqual(chunks);
    expect(result.hasOverflow).toBe(false);
  });

  it("restores every open entry when expanded while retaining overflow state", () => {
    const result = capOpenWorkEntryRenderChunks(planWorkEntryRenderChunks(singletonRuns), {
      expanded: true,
      maxVisibleEntries: 0,
      keep: "last",
    });

    expect(result.chunks.flatMap((chunk) => chunk.entries.map((entry) => entry.id))).toEqual(
      singletonRuns.map((entry) => entry.id),
    );
    expect(result.hasOverflow).toBe(true);
    expect(result.hiddenEntryCount).toBe(0);
  });
});

describe("multi-file edit folding", () => {
  const patch = toolItem("patch", {
    itemType: "file_change",
    changedFiles: ["a.swift", "b.swift", "c.swift"],
  }).entry;

  it("folds a lone patch that would list a column of edited-file rows", () => {
    const [settled] = planWorkEntryRenderChunks([patch]);

    expect(settled?.summary?.label).toBe("Edited 3 files");
    expect(settled?.entries).toEqual([patch]);
  });

  it("leaves a single-file edit as a plain row", () => {
    const edit = toolItem("edit", { itemType: "file_change", changedFiles: ["a.swift"] }).entry;
    const [chunk] = planWorkEntryRenderChunks([edit]);

    expect(chunk?.summary).toBeNull();
  });
});

const messageRowOf = (
  id: string,
  role: "user" | "assistant",
  groups: { leadingWorkGroupId?: string; inlineWorkGroupId?: string } = {},
): MessagesTimelineRow => ({
  kind: "message",
  id: `row-${id}`,
  createdAt: "2026-01-01T00:00:00Z",
  message: {
    id: MessageId.makeUnsafe(id),
    role,
    text: "text",
    createdAt: "2026-01-01T00:00:00Z",
    streaming: false,
  },
  durationStart: "2026-01-01T00:00:00Z",
  showAssistantCopyButton: false,
  assistantCopyStreaming: false,
  ...groups,
});

const workingRow: MessagesTimelineRow = {
  kind: "working",
  id: "working-indicator-row",
  createdAt: null,
};

const groupRow = (id: string, entries: WorkLogEntry[]): MessagesTimelineRow => ({
  kind: "work",
  id,
  createdAt: "2026-01-01T00:00:00Z",
  groupedEntries: entries,
});

const target = (rows: MessagesTimelineRow[]) => {
  const found = findLiveToolCallTarget(rows);
  return found
    ? {
        groupId: found.groupId,
        chunkId: found.chunkId,
        entryOnly: found.entryOnly === true,
        entry: found.display?.entry.id ?? null,
        tone: found.display?.tone ?? null,
      }
    : null;
};

const workTimelineEntry = (id: string, createdAt: string): TimelineEntry => ({
  id: `entry-${id}`,
  kind: "work",
  createdAt,
  entry: { id, createdAt, label: `tool ${id}`, tone: "tool", toolStatus: "running" },
});

const workingRowOf = (rows: MessagesTimelineRow[]) => rows.find((row) => row.kind === "working");

describe("findLiveToolCallTarget", () => {
  const tool = (id: string, overrides: Partial<WorkLogEntry> = {}) => toolItem(id, overrides).entry;
  const running = { toolStatus: "running" } as const;

  it("wears only the running call and leaves the rest of its run in history", () => {
    expect(
      target([
        messageRowOf("u1", "user"),
        groupRow("g1", [
          tool("w1"),
          tool("think", { tone: "thinking" }),
          tool("w2"),
          tool("w3", running),
        ]),
        workingRow,
      ]),
    ).toEqual({ groupId: "g1", chunkId: "w3", entryOnly: true, entry: "w3", tone: "running" });
  });

  it("prefers a running earlier call over a finished later one", () => {
    expect(
      target([groupRow("g1", [tool("w1", running), tool("w2", running), tool("w3")]), workingRow]),
    ).toEqual({ groupId: "g1", chunkId: "w2", entryOnly: true, entry: "w2", tone: "running" });
  });

  it("leaves the whole run in history once every call finished", () => {
    expect(target([groupRow("g1", [tool("w1"), tool("w2")]), workingRow])).toBeNull();
    expect(
      target([groupRow("g1", [tool("w1", { toolStatus: "completed" })]), workingRow]),
    ).toBeNull();
  });

  it("wears the newest call when it failed, until another call runs", () => {
    const failed = tool("w2", {
      tone: "error",
      toolStatus: "failed",
      activityKind: "tool.completed",
    });
    expect(target([groupRow("g1", [tool("w1"), failed]), workingRow])).toEqual({
      groupId: "g1",
      chunkId: "w2",
      entryOnly: true,
      entry: "w2",
      tone: "failed",
    });
    expect(
      target([groupRow("g1", [tool("w1"), failed, tool("w3", running)]), workingRow]),
    ).toMatchObject({ chunkId: "w3", entry: "w3", tone: "running" });
    // A failure older than the newest finished call no longer speaks.
    expect(target([groupRow("g1", [failed, tool("w3")]), workingRow])).toBeNull();
  });

  it("shows a Codex status only while it is the newest entry", () => {
    const status = tool("status", { itemType: "command_execution", label: "Command execution" });
    expect(target([groupRow("g1", [tool("w1"), status]), workingRow])).toMatchObject({
      chunkId: "status",
      entry: "status",
      tone: "status",
    });
    expect(target([groupRow("g1", [status, tool("w2")]), workingRow])).toBeNull();
    expect(target([groupRow("g1", [status, tool("w2", running)]), workingRow])).toMatchObject({
      chunkId: "w2",
      entry: "w2",
      tone: "running",
    });
  });

  it("claims a lone call that would render as a plain row", () => {
    expect(
      target([
        messageRowOf("u1", "user"),
        groupRow("g1", [tool("think", { tone: "thinking" }), tool("w1", running)]),
        workingRow,
      ]),
    ).toEqual({ groupId: "g1", chunkId: "w1", entryOnly: true, entry: "w1", tone: "running" });
  });

  it("claims an assistant message's inline run, never its leading one", () => {
    const withInline: MessagesTimelineRow = {
      ...messageRowOf("a1", "assistant", { inlineWorkGroupId: "g1" }),
      inlineWorkEntries: [tool("w1"), tool("w2", running)],
    } as MessagesTimelineRow;
    const withLeading: MessagesTimelineRow = {
      ...messageRowOf("a1", "assistant", { leadingWorkGroupId: "g1" }),
      leadingWorkEntries: [tool("w1"), tool("w2", running)],
    } as MessagesTimelineRow;

    expect(target([withInline, workingRow])).toEqual({
      groupId: "g1",
      chunkId: "w2",
      entryOnly: true,
      entry: "w2",
      tone: "running",
    });
    expect(target([withLeading, workingRow])).toBeNull();
  });

  it("returns null once assistant text follows the run", () => {
    expect(
      target([
        groupRow("g1", [tool("w1"), tool("w2", running)]),
        messageRowOf("a1", "assistant"),
        workingRow,
      ]),
    ).toBeNull();
  });

  it("returns null without a working row", () => {
    expect(target([groupRow("g1", [tool("w1"), tool("w2", running)])])).toBeNull();
  });

  it("returns null when narration or a rich card closes the group", () => {
    expect(
      target([groupRow("g1", [tool("w1"), tool("think", { tone: "thinking" })]), workingRow]),
    ).toBeNull();
    expect(
      target([
        groupRow("g1", [tool("w1"), tool("sub", { subagents: [{ threadId: "thread-1" }] })]),
        workingRow,
      ]),
    ).toBeNull();
    expect(
      target([groupRow("g1", [tool("w1"), tool("err", { tone: "error" })]), workingRow]),
    ).toBeNull();
  });

  it("is attached to the derived working row only while the indicator shows", () => {
    const input = {
      timelineEntries: [
        {
          id: "entry-u1",
          kind: "message",
          createdAt: "2026-01-01T00:00:00Z",
          message: {
            id: MessageId.makeUnsafe("u1"),
            role: "user",
            text: "ask",
            createdAt: "2026-01-01T00:00:00Z",
            streaming: false,
            turnId: TurnId.makeUnsafe("turn-1"),
          },
        } satisfies TimelineEntry,
        workTimelineEntry("w1", "2026-01-01T00:00:01Z"),
        workTimelineEntry("w2", "2026-01-01T00:00:02Z"),
      ],
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnStartedAt: null,
      activeTurnInProgress: true,
      activeTurnId: TurnId.makeUnsafe("turn-1"),
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    };
    const live = deriveMessagesTimelineRows({ ...input, isWorking: true });
    const idle = deriveMessagesTimelineRows({ ...input, isWorking: false });

    expect(workingRowOf(live)).toMatchObject({
      liveToolCall: {
        chunkId: "w2",
        entryOnly: true,
        display: { tone: "running", entry: { id: "w2" } },
      },
    });
    expect(workingRowOf(idle)).toBeUndefined();
    expect(findLiveToolCallTarget(idle)).toBeNull();
  });
});

describe("pickLiveToolCallDisplay", () => {
  const tool = (id: string, overrides: Partial<WorkLogEntry> = {}) => toolItem(id, overrides).entry;

  it("reads Thinking for an empty or finished run", () => {
    expect(pickLiveToolCallDisplay([])).toBeNull();
    expect(
      pickLiveToolCallDisplay([tool("w1"), tool("w2", { toolStatus: "completed" })]),
    ).toBeNull();
  });

  it("treats a failed tool-tone call like a failed error-tone one", () => {
    expect(pickLiveToolCallDisplay([tool("w1", { toolStatus: "failed" })])).toMatchObject({
      tone: "failed",
    });
  });
});

describe("live tail claim", () => {
  const tool = (id: string, overrides: Partial<WorkLogEntry> = {}) => toolItem(id, overrides).entry;
  const claim = { groupId: "g1", chunkId: "w1", display: null };
  const claimingWorkingRow: MessagesTimelineRow = { ...workingRow, liveToolCall: claim };

  it("removes the claimed entry, or the whole run when asked", () => {
    const entries = [tool("w1"), tool("think", { tone: "thinking" }), tool("w2"), tool("w3")];
    expect(withoutLiveToolCallRun(entries, "w2").map((entry) => entry.id)).toEqual(["w1", "think"]);
    expect(withoutLiveToolCallRun(entries, "w2", true).map((entry) => entry.id)).toEqual([
      "w1",
      "think",
      "w3",
    ]);
    expect(withoutLiveToolCallRun(entries, null)).toBe(entries);
    expect(withoutLiveToolCallRun(entries, "missing")).toBe(entries);
  });

  it("marks a work row emptied by the claim so it leaves no gap", () => {
    const row: MessagesTimelineRow = {
      kind: "work",
      id: "g1",
      createdAt: "2026-01-01T00:00:00Z",
      groupedEntries: [tool("w1"), tool("w2")],
    };
    expect(isWorkRowYieldedToLiveToolCall(row, { groupId: "g1", chunkId: "w1" })).toBe(true);
    expect(
      isWorkRowYieldedToLiveToolCall(row, { groupId: "g1", chunkId: "w1", entryOnly: true }),
    ).toBe(false);
    expect(isWorkRowYieldedToLiveToolCall(row, { groupId: "g1", chunkId: "w2" })).toBe(false);
    expect(isWorkRowYieldedToLiveToolCall(row, { groupId: "g2", chunkId: "w1" })).toBe(false);
    expect(isWorkRowYieldedToLiveToolCall(row, null)).toBe(false);
  });

  it("is the working row's claim, only while the indicator reads Thinking", () => {
    const rows = [messageRowOf("u1", "user"), claimingWorkingRow];
    expect(resolveLiveTailClaim(rows, true)).toBe(claim);
    // Loading, startup, delivery checks and waiting labels claim nothing: the
    // run renders settled in history.
    expect(resolveLiveTailClaim(rows, false)).toBeNull();
    // No working row (turn over, or worktree setup replacing it): nothing is live.
    expect(resolveLiveTailClaim([messageRowOf("u1", "user")], true)).toBeNull();
    expect(resolveLiveTailClaim([claimingWorkingRow, messageRowOf("u1", "user")], true)).toBeNull();
  });

  it("re-renders the working row when its line changes, not when it only re-flushes", () => {
    const entry = tool("w1", { toolStatus: "running" });
    const prev: MessagesTimelineRow = {
      ...workingRow,
      liveToolCall: { groupId: "g1", chunkId: "w1", display: { entry, tone: "running" } },
    };
    const sameContent: MessagesTimelineRow = {
      ...workingRow,
      liveToolCall: {
        groupId: "g1",
        chunkId: "w1",
        display: { entry: { ...entry }, tone: "running" },
      },
    };
    const finished: MessagesTimelineRow = {
      ...workingRow,
      liveToolCall: { groupId: "g1", chunkId: "w1", display: null },
    };
    const stable = computeStableMessagesTimelineRows([prev], {
      byId: new Map([[prev.id, prev]]),
      result: [prev],
    });
    expect(computeStableMessagesTimelineRows([sameContent], stable).result[0]).toBe(prev);
    expect(computeStableMessagesTimelineRows([finished], stable).result[0]).toBe(finished);
  });

  it("reuses derived rows and empty inline-visual maps across thread switches", () => {
    const makeTestMessage = (
      id: string,
      role: "user" | "assistant",
      createdAt: string,
      text: string,
    ): ChatMessage => ({
      id: MessageId.makeUnsafe(id),
      role,
      text,
      createdAt,
      streaming: false,
    });
    const messages = [
      makeTestMessage("u1", "user", "2026-01-01T00:00:00.000Z", "Hello"),
      makeTestMessage("a1", "assistant", "2026-01-01T00:00:01.000Z", "World"),
    ];
    const proposedPlans: [] = [];
    const makeWork = (id: string): WorkLogEntry[] => [
      {
        id,
        label: "Read file",
        tone: "tool",
        createdAt: "2026-01-01T00:00:00.500Z",
      },
    ];
    const workA = makeWork("file-a");
    const prepare = (entries: WorkLogEntry[]) =>
      deriveAgentActivityTimelineState(entries).timelineWorkEntries;
    const timelineA = deriveTimelineEntries(messages, proposedPlans, prepare(workA));
    const timelineB = deriveTimelineEntries(
      [makeTestMessage("u2", "user", "2026-01-01T00:01:00.000Z", "Other")],
      [],
      prepare(makeWork("file-b")),
    );
    expect(deriveTimelineEntries(messages, proposedPlans, prepare(workA))).toBe(timelineA);
    expect(collectInlineVisuals(timelineA)).toBe(collectInlineVisuals(timelineB));
    expect(collectInlineVisualEmbedOwners(timelineA)).toBe(
      collectInlineVisualEmbedOwners(timelineB),
    );

    const rowsA1 = deriveMessagesTimelineRows({
      timelineEntries: timelineA,
      isWorking: false,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    deriveMessagesTimelineRows({
      timelineEntries: timelineB,
      isWorking: false,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    const rowsA2 = deriveMessagesTimelineRows({
      timelineEntries: timelineA,
      isWorking: false,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnStartedAt: null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
    });
    expect(rowsA2).toBe(rowsA1);
  });

  it("keeps a derivation for every thread whose detail is still held", () => {
    // The caches follow the input arrays, so nothing is dropped by a fixed
    // capacity and nothing outlives the thread detail that owns those arrays.
    const threads = Array.from({ length: 12 }, (_, index) => {
      const messages: ChatMessage[] = [
        {
          id: MessageId.makeUnsafe(`held-${index}`),
          role: "user",
          text: `Thread ${index}`,
          createdAt: "2026-01-01T00:00:00.000Z",
          streaming: false,
        },
      ];
      const activities: OrchestrationThreadActivity[] = [];
      const proposedPlans: [] = [];
      const work = deriveWorkLogEntries(activities, undefined);
      const timeline = deriveTimelineEntries(messages, proposedPlans, work);
      const rowsInput = {
        timelineEntries: timeline,
        isWorking: false,
        worktreeSetup: null,
        worktreeSetupOpen: false,
        activeTurnStartedAt: null,
        turnDiffSummaryByAssistantMessageId: new Map<MessageId, TurnDiffSummary>(),
        revertTurnCountByUserMessageId: new Map<MessageId, number>(),
      };
      const rows = deriveMessagesTimelineRows(rowsInput);
      return { messages, activities, proposedPlans, work, timeline, rowsInput, rows };
    });

    for (const thread of threads) {
      expect(deriveWorkLogEntries(thread.activities, undefined)).toBe(thread.work);
      expect(deriveTimelineEntries(thread.messages, thread.proposedPlans, thread.work)).toBe(
        thread.timeline,
      );
      expect(deriveMessagesTimelineRows({ ...thread.rowsInput })).toBe(thread.rows);
    }
  });
});

const pathCollectionEntry = (over: Partial<WorkLogEntry>): WorkLogEntry => ({
  id: "w1",
  createdAt: "2026-01-01T00:00:00Z",
  label: "Ran tool",
  tone: "tool",
  ...over,
});

describe("collectAbsoluteFilePathsFromWorkEntries", () => {
  it("collects single-line absolute paths from details, commands, and changed files", () => {
    expect(
      collectAbsoluteFilePathsFromWorkEntries([
        pathCollectionEntry({
          detail: "/Users/tester/src/alpha.ts",
          command: "/Users/tester/bin/run.sh",
          changedFiles: ["/Users/tester/src/beta.ts", "src/relative.ts"],
        }),
      ]),
    ).toEqual([
      "/Users/tester/src/beta.ts",
      "/Users/tester/src/alpha.ts",
      "/Users/tester/bin/run.sh",
    ]);
  });

  it("does not treat multi-line tool output as a path but keeps embedded path lines", () => {
    expect(
      collectAbsoluteFilePathsFromWorkEntries([
        pathCollectionEntry({
          detail:
            "// render because it closes over the message's mention references).\nconst X = [remarkGfm];\n/Users/r/src/components/chat/ChatPaneKeepAlive.browser.tsx",
        }),
      ]),
    ).toEqual(["/Users/r/src/components/chat/ChatPaneKeepAlive.browser.tsx"]);
  });

  it("collects each bare path line from path-listing tool output", () => {
    expect(
      collectAbsoluteFilePathsFromWorkEntries([
        pathCollectionEntry({
          command: "/Users/r/src/a.ts\n/Users/r/src/b.ts\n2 matches",
        }),
      ]),
    ).toEqual(["/Users/r/src/a.ts", "/Users/r/src/b.ts"]);
  });

  it("ignores output lines that mix a path into surrounding text", () => {
    expect(
      collectAbsoluteFilePathsFromWorkEntries([
        pathCollectionEntry({ detail: "wrote /Users/r/src/a.ts\n// see /Users/r/src/b.ts" }),
      ]),
    ).toEqual([]);
  });
});
