import { MessageId, TurnId, type OrchestrationThreadActivity } from "@synara/contracts";
import type { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  deriveSubagentTaskEnds,
  deriveThreadBackgroundTasks,
  deriveTimelineEntries,
  deriveWorkLogEntries,
  isFileChangeWorkLogEntry,
  isProviderFileEditWorkLogEntry,
  omitRoutedSubagentWorkEntries,
} from "./workLog";
import type { ChatMessage } from "./types";
import { makeActivity } from "./storeTestFixtures";
import { isComputerToolName } from "./lib/computerToolPresentation";
import { isPlainRuntimeNoticeWorkEntry } from "./components/chat/agentActivity.logic";

const diagnostic = (
  level: string,
  fields: Record<string, unknown>,
  target = "codex_skills::interface",
) => JSON.stringify({ timestamp: "2026-10-15T20:05:38.509122Z", level, fields, target });
const mcpOAuthStartupError = (name: string) =>
  `The ${name} MCP server requires OAuth reauthentication. Run \`codex mcp login ${name}\`.`;

describe("deriveSubagentTaskEnds", () => {
  it("preserves settled invocations while a resumed task waits for its own completion", () => {
    const firstEnd = makeActivity({
      id: "done",
      kind: "task.completed",
      createdAt: "2026-10-10T00:00:08Z",
      payload: { toolUseId: "a", status: "completed" },
    });
    const restart = makeActivity({
      id: "resume",
      kind: "task.started",
      createdAt: "2026-10-10T00:01:00Z",
      payload: { toolUseId: "a" },
    });
    const latestEnd = makeActivity({
      id: "failed",
      kind: "task.completed",
      createdAt: "2026-10-10T00:01:03Z",
      payload: { toolUseId: "a", status: "failed" },
    });
    expect(deriveSubagentTaskEnds([firstEnd, restart, latestEnd]).get("a")).toEqual({
      outcome: "failed",
      endedAt: latestEnd.createdAt,
      previous: { outcome: "completed", endedAt: firstEnd.createdAt },
    });
  });

  it("resolves an end that names only its task through the open task's start", () => {
    const started = makeActivity({
      id: "started",
      kind: "task.started",
      createdAt: "2026-10-10T00:00:01Z",
      payload: { taskId: "task-bg", toolUseId: "toolu_bg" },
    });
    const stopped = makeActivity({
      id: "stopped",
      kind: "task.completed",
      createdAt: "2026-10-10T00:05:00Z",
      payload: { taskId: "task-bg", status: "stopped" },
    });
    expect(deriveSubagentTaskEnds([started, stopped]).get("toolu_bg")).toEqual({
      outcome: "stopped",
      endedAt: stopped.createdAt,
    });

    // A late stop for a task that already ended does not overwrite its outcome.
    const completed = makeActivity({
      id: "completed",
      kind: "task.completed",
      createdAt: "2026-10-10T00:02:00Z",
      payload: { taskId: "task-bg", toolUseId: "toolu_bg", status: "completed" },
    });
    expect(deriveSubagentTaskEnds([started, completed, stopped]).get("toolu_bg")).toEqual({
      outcome: "completed",
      endedAt: completed.createdAt,
    });

    const anonymous = makeActivity({
      id: "anonymous",
      kind: "task.started",
      createdAt: "2026-10-10T00:00:01Z",
      payload: { taskId: "task-bash" },
    });
    expect(
      deriveSubagentTaskEnds([
        anonymous,
        makeActivity({
          id: "bash-done",
          kind: "task.completed",
          payload: { taskId: "task-bash", status: "completed" },
        }),
      ]).size,
    ).toBe(0);
  });
});

const progress = (id: string, toolUseId: string, title: string) =>
  makeActivity({
    id,
    createdAt: "2026-02-23T00:00:01.000Z",
    kind: "task.progress",
    summary: "Subagent progress",
    tone: "info",
    payload: {
      taskId: `task-${toolUseId}`,
      detail: "Running sleep",
      toolUseId,
      subagentTitle: title,
    },
  });

const collabPayload = (status: string, extra: Record<string, unknown> = {}) => ({
  itemType: "collab_agent_tool_call",
  status,
  title: "Subagent task",
  data: {
    toolCallId: "toolu_background",
    toolName: "Agent",
    input: { description: "Background job", run_in_background: true },
    receiverThreadId: "toolu_background",
    nickname: "Background job",
    background: true,
    ...extra,
  },
});

const waitPayload = (status: string) => ({
  itemType: "collab_agent_tool_call",
  status,
  data: {
    item: {
      type: "collabAgentToolCall",
      id: "call_wait_1",
      tool: "wait",
      status,
      receiverThreadIds: [],
      agentsStates: {},
    },
  },
});

const heartbeat = (
  id: string,
  createdAt: string,
  toolUseId: string,
  toolName: string,
  elapsedSeconds: number,
  lastActivityAt?: string,
) =>
  makeActivity({
    id,
    createdAt,
    kind: "tool.updated",
    summary: toolName,
    payload: {
      itemType: "mcp_tool_call",
      title: "MCP tool call",
      data: { toolUseId, toolName, elapsedSeconds },
      ...(lastActivityAt ? { lastActivityAt } : {}),
    },
  });

const toolRows = (
  itemType: string,
  title: string,
  toolCallId: string,
  toolName: string,
  input: Record<string, string>,
) => [
  makeActivity({
    id: `${toolCallId}-start`,
    createdAt: "2026-11-15T14:52:01.000Z",
    kind: "tool.started",
    summary: `${title} started`,
    payload: { itemType, status: "inProgress", title, data: { toolCallId, toolName } },
  }),
  makeActivity({
    id: `${toolCallId}-input`,
    createdAt: "2026-11-15T14:52:02.000Z",
    kind: "tool.updated",
    summary: title,
    payload: { itemType, status: "inProgress", title, data: { toolCallId, toolName, input } },
  }),
];

const read = (id: string, data: Record<string, Schema.Json>, itemTitle = "Read") =>
  makeActivity({
    id,
    kind: "tool.completed",
    summary: itemTitle,
    payload: { itemType: "dynamic_tool_call", title: itemTitle, data },
  });

// ACP providers (Grok, Devin, Droid, OMP) restart their tool-call ids every
// turn; the server scopes the runtime item id and marks the raw id as
// `providerToolCallId`, but activity data still carries the raw `toolCallId`.
const call = (id: string, turnId: string, sequence: number, kind: string, command: string) =>
  makeActivity({
    id,
    createdAt: `2026-02-23T00:00:${String(sequence).padStart(2, "0")}.000Z`,
    sequence,
    turnId,
    kind,
    summary: "Ran command",
    payload: {
      itemType: "command_execution",
      title: "Ran command",
      data: { toolCallId: "call-1", providerToolCallId: "call-1", command },
    },
  });

const warning = (id: string, message: string, extra: Record<string, unknown> = {}) =>
  makeActivity({
    id,
    kind: "runtime.warning",
    summary: "Runtime warning",
    tone: "info",
    payload: { message, ...extra },
  });

const taskListActivity = (
  id: string,
  createdAt: string,
  sequence: number,
  tasks: Array<{ task: string; status: string }>,
) =>
  makeActivity({
    id,
    createdAt,
    sequence,
    kind: "turn.tasks.updated",
    summary: "Tasks updated",
    tone: "info",
    turnId: "turn-1",
    payload: { tasks },
  });

const monitorEvent = (id: string, at: string) =>
  makeActivity({
    id,
    createdAt: at,
    kind: "runtime.warning",
    summary: "Monitor event",
    tone: "info",
    turnId: "turn-bg",
    payload: {
      message: "CI checks: pass",
      nativeEventType: "monitor_event",
      data: { type: "system", subtype: "monitor_event", task_id: "monitor-ci", name: "CI" },
    },
  });

const turnCompleted = (at: string) =>
  makeActivity({
    id: `turn-bg-completed-${at}`,
    createdAt: at,
    kind: "turn.completed",
    summary: "Turn completed",
    tone: "info",
    turnId: "turn-bg",
    payload: { state: "completed" },
  });

const taskCompleted = (
  taskId: string,
  status: string,
  detail: string,
  at: string,
  reconcilesStop = false,
) =>
  makeActivity({
    id: `${taskId}-${status}`,
    createdAt: at,
    kind: "task.completed",
    summary: "Task completed",
    tone: "info",
    turnId: "turn-bg",
    payload: { taskId, status, detail, ...(reconcilesStop ? { reconcilesStop: true } : {}) },
  });

const taskStarted = (taskId: string, toolUseId: string, at: string) =>
  makeActivity({
    id: `${taskId}-started`,
    createdAt: at,
    kind: "task.started",
    summary: "local_bash task started",
    tone: "info",
    turnId: "turn-bg",
    payload: { taskId, taskType: "local_bash", toolUseId, detail: `Run ${taskId}` },
  });

// Shapes recorded from a real Claude session: the Bash call that launches
// the task, the "Moved to background" notice, and the task lifecycle.
const launchCall = (id: string, toolUseId: string, command: string, at: string) =>
  makeActivity({
    id,
    createdAt: at,
    kind: "tool.completed",
    summary: "Command run",
    tone: "tool",
    turnId: "turn-bg",
    payload: {
      itemType: "command_execution",
      status: "completed",
      title: "Command run",
      detail: `Bash: ${command}`,
      data: {
        toolCallId: toolUseId,
        toolName: "Bash",
        input: { command, description: `Run ${command}`, run_in_background: true },
      },
    },
  });

const unmapped = (id: string, payload: Record<string, unknown>) =>
  makeActivity({
    id,
    kind: "provider.event.unmapped",
    summary: "item/future/completed",
    payload: { nativeEventType: "item/future/completed", ...payload },
  });

const retry = (id: string, attempt: number, error = "overloaded") =>
  makeActivity({
    id,
    kind: "runtime.warning",
    summary: "Runtime warning",
    payload: {
      message: `Request retry ${attempt}/3 in 2s (HTTP 503).`,
      data: { type: "system", subtype: "api_retry", attempt, max_retries: 3, error },
    },
  });

const startupWarning = (name: string, error: string) =>
  makeActivity({
    id: name,
    kind: "runtime.warning",
    summary: "Runtime warning",
    payload: {
      message: `MCP server "${name}" failed to start: ${error}`,
      data: { name, status: "failed", error },
    },
  });

const stderr = (id: string, message: string, nativeEventType?: string) =>
  makeActivity({
    id,
    kind: "runtime.warning",
    summary: "Runtime warning",
    payload: { message, ...(nativeEventType ? { nativeEventType } : {}) },
  });

const utcSecondIso = (second: number) => new Date(Date.UTC(2026, 8, 8, 0, 0, second)).toISOString();

const backgroundNotice = (id: string, tasks: Array<[string, string]>, at: string) =>
  makeActivity({
    id,
    createdAt: at,
    kind: "runtime.warning",
    summary: "Moved to background",
    tone: "info",
    turnId: "turn-bg",
    payload: {
      message: tasks.map(([, description]) => description).join(", "),
      nativeEventType: "background_tasks_changed",
      data: {
        subtype: "background_tasks_changed",
        tasks: tasks.map(([taskId, description]) => ({
          task_id: taskId,
          task_type: "local_bash",
          description,
        })),
      },
    },
  });

describe("deriveWorkLogEntries", () => {
  it("keeps mixed-case provider activity IDs in the established order when timestamps tie", () => {
    const upperId = "provider-tool-summary:claudeAgent:thread-1:turn-1:toolu_B000";
    const lowerId = "provider-tool-summary:claudeAgent:thread-1:turn-1:toolu_a000";
    const createdAt = "2026-02-23T00:00:00.000Z";
    const rows = [
      makeActivity({
        id: upperId,
        createdAt,
        kind: "tool.summary",
        tone: "info",
        summary: "Tool summary",
        payload: { detail: "Read the configuration" },
        sequence: 42,
      }),
      makeActivity({
        id: lowerId,
        createdAt,
        kind: "tool.summary",
        tone: "info",
        summary: "Tool summary",
        payload: { detail: "Checked the build" },
        sequence: 42,
      }),
    ];

    expect(deriveWorkLogEntries(rows, undefined).map(({ id }) => id)).toEqual([lowerId, upperId]);
  });

  it("keeps a rejected child message visible after the child turn completes", () => {
    const activity = makeActivity({
      id: "child-message-not-delivered",
      kind: "provider.turn.start.failed",
      tone: "error",
      summary: "Provider turn start failed",
      payload: { messageId: "child-message", detail: "Your message was not sent to the subagent." },
    });
    for (const options of [
      { latestTurnId: TurnId.makeUnsafe("completed-child-turn") },
      { visibleTurnIds: new Set([TurnId.makeUnsafe("completed-child-turn")]) },
    ]) {
      const entries = deriveWorkLogEntries(
        [activity],
        "latestTurnId" in options ? options.latestTurnId : undefined,
        "visibleTurnIds" in options ? options : {},
      );
      expect(entries).toEqual([
        expect.objectContaining({
          id: activity.id,
          tone: "error",
          label: "Provider turn start failed",
          detail: "Your message was not sent to the subagent.",
        }),
      ]);
    }
  });

  it("derives generated task and agent summaries without rewriting provider or user data", () => {
    const activities = [
      makeActivity({
        id: "localized-tasks",
        kind: "turn.tasks.updated",
        summary: "Tasks updated",
        turnId: "turn-language",
        payload: {
          tasks: [
            { task: "Settings", status: "completed" },
            { task: "Open", status: "inProgress" },
          ],
        },
      }),
      makeActivity({
        id: "localized-agent",
        kind: "tool.updated",
        summary: "Spawn agent",
        payload: {
          itemType: "collab_agent_tool_call",
          title: "Spawn agent",
          data: {
            item: {
              tool: "spawnAgent",
              prompt: "Settings",
              receiverAgents: [
                { threadId: "child-1", agentNickname: "Open" },
                { threadId: "child-2", agentNickname: "Save" },
              ],
            },
          },
        },
      }),
      makeActivity({
        id: "localized-read",
        kind: "tool.completed",
        summary: "Read",
        payload: {
          itemType: "command_execution",
          title: "Read",
          data: { item: { command: "cat Settings" } },
        },
      }),
      makeActivity({
        id: "localized-file-default",
        kind: "tool.completed",
        summary: "Tool",
        payload: { requestKind: "file-read", title: "Tool", detail: "/repo/Settings" },
      }),
      makeActivity({
        id: "localized-question",
        sequence: 4,
        kind: "user-input.requested",
        summary: "Question from the provider",
        payload: {
          requestId: "question-language",
          questions: [
            {
              id: "choice",
              header: "Settings",
              question: "Open",
              options: [{ label: "Save", description: "Settings" }],
            },
          ],
        },
      }),
      makeActivity({
        id: "localized-answer",
        sequence: 5,
        kind: "user-input.resolved",
        summary: "Answer from the provider",
        payload: { requestId: "question-language", answers: { choice: "Save" } },
      }),
    ];
    const sourceSnapshot = structuredClone(activities);
    const entries = deriveWorkLogEntries(activities, undefined);
    const computer = makeActivity({
      id: "localized-computer",
      kind: "tool.completed",
      summary: "Computer Click",
      payload: {
        itemType: "mcp_tool_call",
        title: "computer_click",
        data: {
          item: { tool: "computer_click", arguments: { label: "Save", app: "Settings" } },
        },
      },
    });
    expect(deriveWorkLogEntries([computer], undefined)).toMatchObject([
      { toolTitle: "Click on “Save” in Settings" },
    ]);
    expect(entries.find((entry) => entry.id === "localized-tasks")).toMatchObject({
      label: "1 of 2 tasks",
      detail: "Open",
    });
    expect(entries.find((entry) => entry.id === "localized-agent")).toMatchObject({
      toolTitle: "Spawn agent",
      subagentAction: { tool: "spawnAgent", prompt: "Settings" },
      subagents: [{ nickname: "Open" }, { nickname: "Save" }],
    });
    expect(entries.find((entry) => entry.id === "localized-read")).toMatchObject({
      toolTitle: "Read",
      command: "cat Settings",
    });
    const defaultFileEntry = entries.find((entry) => entry.id === "localized-file-default");
    expect(defaultFileEntry).toMatchObject({ toolTitle: "Read", detail: "/repo/Settings" });
    expect(defaultFileEntry?.displayToolTitle).toBeUndefined();
    expect(entries.find((entry) => entry.id === "localized-answer")?.userInputExchange).toEqual([
      { id: "choice", header: "Settings", question: "Open", options: ["Save"], answer: "Save" },
    ]);
    expect(activities).toEqual(sourceSnapshot);
  });

  it("pairs an answered question with its answers in one exchange row", () => {
    const questions = [
      {
        id: "icon",
        header: "Icon",
        question: "Which icon should mark background work?",
        options: [
          { label: "Tray", description: "Tray icon" },
          { label: "Dimmed spinner", description: "Spinner at reduced opacity" },
        ],
      },
      {
        id: "scope",
        header: "Scope",
        question: "Where should it apply?",
        options: [{ label: "Sidebar", description: "Sidebar rows" }],
        multiSelect: true,
      },
    ];
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "asked",
          sequence: 1,
          kind: "user-input.requested",
          summary: "User input requested",
          payload: { requestId: "req-1", questions },
        }),
        makeActivity({
          id: "answered",
          sequence: 2,
          kind: "user-input.resolved",
          summary: "User input submitted",
          // Claude keys answers by question text; Codex and Synara by question id.
          payload: {
            requestId: "req-1",
            answers: {
              "Which icon should mark background work?": "Dimmed spinner",
              scope: ["Sidebar", "Menu"],
            },
          },
        }),
      ],
      undefined,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "answered",
      activityKind: "user-input.resolved",
      userInputExchange: [
        {
          id: "icon",
          header: "Icon",
          question: "Which icon should mark background work?",
          options: ["Tray", "Dimmed spinner"],
          answer: "Dimmed spinner",
        },
        { id: "scope", options: ["Sidebar"], answer: "Sidebar, Menu" },
      ],
    });
  });

  it.each([undefined, "generation-one"])(
    "keeps a reused request ID paired with its original question (%s)",
    (lifecycleGeneration) => {
      const entries = deriveWorkLogEntries(
        [
          makeActivity({
            id: "first-question",
            sequence: 1,
            kind: "user-input.requested",
            payload: {
              requestId: "reused",
              ...(lifecycleGeneration ? { lifecycleGeneration } : {}),
              questions: [{ id: "q", header: "Q", question: "First question?", options: [] }],
            },
          }),
          makeActivity({
            id: "first-answer",
            sequence: 2,
            kind: "user-input.resolved",
            payload: {
              requestId: "reused",
              ...(lifecycleGeneration ? { lifecycleGeneration } : {}),
              answers: { q: "First answer" },
            },
          }),
          makeActivity({
            id: "second-question",
            sequence: 3,
            kind: "user-input.requested",
            payload: {
              requestId: "reused",
              ...(lifecycleGeneration ? { lifecycleGeneration: "generation-two" } : {}),
              questions: [{ id: "q", header: "Q", question: "Second question?", options: [] }],
            },
          }),
        ],
        undefined,
      );
      expect(entries).toHaveLength(2);
      expect(entries[0]).toMatchObject({
        id: "first-answer",
        userInputExchange: [{ question: "First question?", answer: "First answer" }],
      });
      expect(entries[1]).toMatchObject({
        id: "second-question",
        activityKind: "user-input.requested",
      });
    },
  );

  it("does not settle a question from another lifecycle generation", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "asked",
          sequence: 1,
          kind: "user-input.requested",
          payload: {
            requestId: "reused",
            lifecycleGeneration: "new",
            questions: [{ id: "q", header: "Q", question: "New question?", options: [] }],
          },
        }),
        makeActivity({
          id: "stale-answer",
          sequence: 2,
          kind: "user-input.resolved",
          payload: {
            requestId: "reused",
            lifecycleGeneration: "old",
            answers: { q: "Old answer" },
          },
        }),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.id)).toEqual(["asked", "stale-answer"]);
    expect(entries[1]?.userInputExchange).toBeUndefined();
  });

  it("refreshes a cached exchange when its requested activity is hydrated", () => {
    const requested = makeActivity({
      id: "asked",
      sequence: 1,
      kind: "user-input.requested",
      payload: {
        requestId: "req",
        questions: [{ id: "q", header: "Q", question: "Original?", options: [] }],
      },
    });
    const resolved = makeActivity({
      id: "answered",
      sequence: 2,
      kind: "user-input.resolved",
      payload: { requestId: "req", answers: { q: "Yes" } },
    });
    const first = deriveWorkLogEntries([requested, resolved], undefined);
    expect(first[0]?.userInputExchange?.[0]?.question).toBe("Original?");
    const hydrated = {
      ...requested,
      payload: {
        requestId: "req",
        questions: [{ id: "q", header: "Q", question: "Hydrated question?", options: [] }],
      },
    };
    expect(
      deriveWorkLogEntries([hydrated, resolved], undefined)[0]?.userInputExchange?.[0]?.question,
    ).toBe("Hydrated question?");
  });

  it("keeps an unanswered question as a plain row", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "asked",
          kind: "user-input.requested",
          summary: "User input requested",
          payload: {
            requestId: "req-1",
            questions: [{ id: "q", header: "Q", question: "Continue?", options: [] }],
          },
        }),
      ],
      undefined,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: "asked", activityKind: "user-input.requested" });
    expect(entries[0]?.userInputExchange).toBeUndefined();
  });

  it("keeps checkpoint status out of tool history before a provider turn id exists", () => {
    const activities: OrchestrationThreadActivity[] = [
      {
        ...makeActivity({
          id: "baseline-skipped",
          kind: "checkpoint.baseline.skipped",
          tone: "info",
          summary: "Turn continued without a checkpoint baseline",
          payload: { detail: "Checkpoint diff and file undo are unavailable." },
        }),
        turnId: null,
      },
      {
        ...makeActivity({
          id: "hidden-other",
          kind: "tool.completed",
          summary: "Hidden tool",
        }),
        turnId: null,
      },
    ];
    const entries = deriveWorkLogEntries(activities, TurnId.makeUnsafe("visible-turn"), {
      visibleTurnIds: new Set([TurnId.makeUnsafe("visible-turn")]),
    });
    expect(entries).toEqual([]);
    expect(deriveTimelineEntries([], [], entries)).toEqual([]);
    expect(
      deriveWorkLogEntries(activities, TurnId.makeUnsafe("visible-turn"), {
        visibleTurnIds: new Set([TurnId.makeUnsafe("visible-turn")]),
        keepMissingCheckpointNotices: true,
      }),
    ).toMatchObject([{ id: "baseline-skipped" }]);
  });

  it("preserves Hub-only preparation failures independently of the checkpoint baseline", () => {
    const activity = makeActivity({
      id: "hub-baseline-skipped",
      kind: "checkpoint.baseline.skipped",
      tone: "info",
      summary: "Turn continued without Hub baseline",
      payload: { checkpointBaseline: "captured", studioPreparation: "unavailable" },
    });
    const turnId = TurnId.makeUnsafe("visible-turn");
    const entries = deriveWorkLogEntries([activity], turnId, {
      visibleTurnIds: new Set([turnId]),
    });
    expect(entries).toMatchObject([{ id: "hub-baseline-skipped" }]);
  });

  it("reuses unchanged entry objects across passes over the same activities", () => {
    const activities = [
      makeActivity({
        id: "read-completed",
        sequence: 1,
        kind: "tool.completed",
        summary: "Read file",
        turnId: "turn-1",
        payload: { itemType: "dynamic_tool_call", data: { toolCallId: "read", toolName: "Read" } },
      }),
      makeActivity({
        id: "command-completed",
        sequence: 2,
        kind: "tool.completed",
        summary: "Ran checks",
        turnId: "turn-1",
        payload: {
          itemType: "command_execution",
          data: { toolCallId: "checks", command: "bun run lint" },
        },
      }),
    ];
    // A streamed text flush rebuilds the visible-turn Set with the same members.
    const derive = () =>
      deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-1"), {
        visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1")]),
      });
    const first = derive();
    const second = derive();

    expect(first).toHaveLength(2);
    expect(second).toEqual(first);
    second.forEach((entry, index) => expect(entry).toBe(first[index]));
    expect(first[0]).not.toHaveProperty("collapseKey");
    expect(first[1]).toMatchObject({ toolTitle: "Ran", command: "bun run lint" });
    expect(first[1]?.displayToolTitle).toBeUndefined();
  });

  it("omits routine approval resolutions between tool lifecycle updates", () => {
    const activities = [
      makeActivity({
        id: "command-start",
        sequence: 1,
        kind: "tool.started",
        summary: "Running checks",
        payload: {
          itemType: "command_execution",
          data: { toolCallId: "checks", command: "bun run lint" },
        },
      }),
      ...Array.from({ length: 12 }, (_, index) =>
        makeActivity({
          id: `approval-${index}`,
          sequence: index + 2,
          kind: "approval.resolved",
          summary: "Approval resolved",
          tone: "approval",
          payload: {
            requestId: `req-${index}`,
            requestType: "command_execution_approval",
            decision: "accept",
          },
        }),
      ),
      makeActivity({
        id: "command-completed",
        sequence: 14,
        kind: "tool.completed",
        summary: "Checks passed",
        payload: {
          itemType: "command_execution",
          data: { toolCallId: "checks", command: "bun run lint" },
        },
      }),
    ];
    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toMatchObject([
      { id: "command-start", label: "Checks passed", activityKind: "tool.completed" },
    ]);
    expect(entries).toHaveLength(1);
    expect(deriveTimelineEntries([], [], entries)).toHaveLength(1);
    expect(activities.filter((activity) => activity.kind === "approval.resolved")).toHaveLength(12);
  });

  it.each([
    ["declined command", { decision: "decline" }],
    ["cancelled command", { decision: "cancel" }],
    ["session-wide grant", { decision: "acceptForSession" }],
    ["unknown outcome", {}],
    ["clipboard consent", { decision: "accept", toolName: "computer_read_clipboard" }],
    [
      "wrapped clipboard consent",
      { decision: "accept", toolName: "mcp__synara__computer_read_clipboard" },
    ],
    ["scoped consent", { decision: "accept", approvalScope: "device-task" }],
  ])("keeps the %s outcome visible", (_name, payload) => {
    const activity = makeActivity({
      id: "approval-outcome",
      kind: "approval.resolved",
      summary: "Approval resolved",
      tone: "info",
      payload: { requestId: "request-outcome", ...payload },
    });
    expect(deriveWorkLogEntries([activity], undefined).map((entry) => entry.id)).toEqual([
      "approval-outcome",
    ]);
  });

  it("keeps pending approvals, questions and errors alongside quiet resolutions", () => {
    const activities = [
      makeActivity({
        id: "approval-pending",
        sequence: 1,
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: { requestId: "req-pending", requestKind: "command", detail: "bun run lint" },
      }),
      makeActivity({
        id: "question-pending",
        sequence: 2,
        kind: "user-input.requested",
        summary: "User input requested",
        payload: { requestId: "question-pending" },
      }),
      makeActivity({
        id: "approval-quiet",
        sequence: 3,
        kind: "approval.resolved",
        summary: "Approval resolved",
        tone: "info",
        payload: { requestId: "req-other", decision: "accept" },
      }),
      makeActivity({
        id: "approval-error",
        sequence: 4,
        kind: "approval.resolved",
        summary: "Approval failed",
        tone: "error",
      }),
      makeActivity({
        id: "turn-error",
        sequence: 5,
        kind: "turn.completed",
        summary: "Turn failed",
        tone: "error",
      }),
    ];
    expect(deriveWorkLogEntries(activities, undefined).map((entry) => entry.id)).toEqual([
      "approval-pending",
      "question-pending",
      "approval-error",
      "turn-error",
    ]);
  });

  it.each([false, true])(
    "keeps the latest authentication state visible between turns (finished: %s)",
    (finished) => {
      const rows = deriveWorkLogEntries(
        [
          makeActivity({
            id: "auth-start",
            sequence: 1,
            tone: "info",
            kind: "auth.status",
            summary: "Claude authentication started",
            payload: { provider: "claudeAgent" },
          }),
          makeActivity({
            id: "auth-error",
            sequence: 2,
            kind: "auth.status",
            summary: "Claude authentication needs attention.",
            tone: "error",
            payload: { provider: "claudeAgent", detail: "Check your Claude account in Settings." },
          }),
          ...(finished
            ? [
                makeActivity({
                  id: "auth-finished",
                  sequence: 3,
                  tone: "info",
                  kind: "auth.status",
                  summary: "Claude authentication finished",
                  payload: { provider: "claudeAgent" },
                }),
              ]
            : []),
        ],
        TurnId.makeUnsafe("turn-1"),
        { visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1")]) },
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject(
        finished
          ? { label: "Claude authentication finished", tone: "info" }
          : {
              label: "Claude authentication needs attention.",
              detail: "Check your Claude account in Settings.",
              tone: "error",
            },
      );
      if (finished) expect(rows[0]?.detail).toBeUndefined();
    },
  );

  it("strips terminal formatting from persisted details and notices without losing bracketed content", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "pi-plugin-status",
          kind: "tool.updated",
          summary: "Pi plugin",
          payload: {
            itemType: "mcp_tool_call",
            title: "MCP tool call",
            detail: "\u001b[38;2;215;119;87mTransmuting...\u001b[0m",
          },
        }),
        makeActivity({
          id: "pi-notice",
          kind: "runtime.warning",
          summary: "Pi extension",
          payload: { message: "\u001b[31mEnabled [full] mode\u001b[0m" },
        }),
      ],
      undefined,
    );

    const detail = entries.find((entry) => entry.id === "pi-plugin-status");
    const notice = entries.find((entry) => entry.id === "pi-notice");
    expect(detail?.detail).toBe("Transmuting...");
    expect(notice?.detail).toBe("Enabled [full] mode");
    expect(notice?.label).toBe("Pi extension");
  });

  it("hides persisted Pi unsupported-UI warnings but keeps extension notifications", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "pi-info",
          kind: "runtime.warning",
          summary: "Pi extension",
          payload: { message: "Indexing finished", nativeEventType: "info" },
        }),
        makeActivity({
          id: "pi-unsupported",
          kind: "runtime.warning",
          summary: "Runtime warning",
          payload: { message: "Pi extension UI API 'setWidget' is not supported in Synara yet." },
        }),
        makeActivity({
          id: "pi-warning",
          kind: "runtime.warning",
          summary: "Runtime warning",
          payload: { message: "Extension could not load its config", nativeEventType: "warning" },
        }),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.id).toSorted()).toEqual(["pi-info", "pi-warning"]);
  });

  it("keeps Codex stderr out of the transcript and preserves other providers' warnings", () => {
    const entries = deriveWorkLogEntries(
      [
        stderr("codex-structured-error", "Quota exceeded", "codex.process/stderr"),
        stderr("codex-error", "fatal: permission denied", "codex.process/stderr"),
        stderr("other-provider", "Bash was denied: outside workspace"),
        stderr("other-plain", "Falling back to the default model"),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.id).toSorted()).toEqual(["other-plain", "other-provider"]);
  });

  it("hides saved Codex MCP startup warnings while keeping failed tool calls", () => {
    const entries = deriveWorkLogEntries(
      [
        startupWarning("stripe", mcpOAuthStartupError("stripe")),
        startupWarning("polar", mcpOAuthStartupError("polar")),
        startupWarning("stripe_connector", mcpOAuthStartupError("stripe_connector")),
        startupWarning(
          "superx",
          'HTTP 403: {"error":"subscription_required: An active subscription is required"}',
        ),
        makeActivity({
          id: "stripe-tool",
          kind: "tool.completed",
          summary: "MCP tool call failed",
          payload: {
            itemType: "mcp_tool_call",
            status: "failed",
            detail: mcpOAuthStartupError("stripe"),
          },
        }),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.id)).toEqual(["stripe-tool"]);
  });

  it("hides stored Claude warnings the adapter now only logs", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "unhandled",
          kind: "runtime.warning",
          summary: "Runtime warning",
          payload: { message: "Unhandled Claude system message subtype 'notification'." },
        }),
        makeActivity({
          id: "attachment-missing",
          kind: "runtime.warning",
          summary: "Runtime warning",
          payload: {
            message: "Unhandled Claude system message subtype 'file_attachments_missing'.",
          },
        }),
        makeActivity({
          id: "uncached",
          kind: "runtime.warning",
          summary: "Runtime warning",
          payload: {
            message:
              "Claude reported ~60k input tokens outside cache in one request, plus ~2k cache writes and ~0 cache reads.",
          },
        }),
        retry("retry-1", 1),
        retry("retry-2-rate-limit", 2, "rate_limit"),
        retry("retry-3", 3),
        makeActivity({
          id: "denied",
          kind: "runtime.warning",
          summary: "Runtime warning",
          payload: { message: "Bash was denied: outside the workspace" },
        }),
      ],
      undefined,
    );

    expect(entries.map((entry) => entry.id).toSorted()).toEqual([
      "attachment-missing",
      "denied",
      "retry-2-rate-limit",
      "retry-3",
    ]);
  });

  it("does not expose unmapped diagnostic data or generic raw tool output as a transcript preview", () => {
    const entries = deriveWorkLogEntries(
      [
        unmapped("unmapped-provider-event", {
          detail: "Safe provider summary",
          data: { arbitrary: "must-not-render" },
        }),
        unmapped("unmapped-provider-output", {
          data: { rawOutput: { stdout: "must-not-render", error: "must-not-render-error" } },
        }),
      ],
      undefined,
    );

    expect(entries.map((entry) => [entry.id, entry.detail, entry.preview])).toEqual([
      ["unmapped-provider-event", "Safe provider summary", undefined],
      ["unmapped-provider-output", undefined, undefined],
    ]);
  });

  it("omits task start and completion lifecycle entries", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "task-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "task.started",
        summary: "default task started",
        tone: "info",
      }),
      makeActivity({
        id: "task-progress",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "task.progress",
        summary: "Updating files",
        tone: "info",
      }),
      makeActivity({
        id: "task-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "task.completed",
        summary: "Task completed",
        tone: "info",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["task-progress"]);
  });

  it("adds a visible row when a task moved to the background finishes", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "moved",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "runtime.warning",
        summary: "Moved to background",
        tone: "info",
        turnId: "turn-1",
        payload: {
          message: "Server startup",
          detail: "Server startup",
          nativeEventType: "background_tasks_changed",
          data: {
            subtype: "background_tasks_changed",
            tasks: [
              { task_id: "agent-1", task_type: "local_agent", description: "Server startup" },
            ],
          },
        },
      }),
      // A foreground command task finishing must not add a row.
      makeActivity({
        id: "bash-done",
        createdAt: "2026-02-23T00:00:30.000Z",
        kind: "task.completed",
        summary: "Task completed",
        tone: "info",
        payload: { taskId: "bash-1", status: "completed" },
      }),
      makeActivity({
        id: "agent-done",
        createdAt: "2026-02-23T00:01:00.000Z",
        kind: "task.completed",
        summary: "Task completed",
        tone: "info",
        payload: { taskId: "agent-1", status: "completed", detail: "Report" },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined, {
      visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1")]),
    });
    const completion = entries.find((entry) => entry.backgroundTaskCompletion);
    expect(entries.map((entry) => entry.id)).toEqual(["moved", "agent-done"]);
    expect(completion?.label).toBe("Subagent finished: Server startup");
    expect(completion?.backgroundTaskCompletion).toEqual({
      taskId: "agent-1",
      taskType: "local_agent",
      description: "Server startup",
      outcome: "finished",
    });
    expect(completion?.turnId).toBe(TurnId.makeUnsafe("turn-1"));
  });

  describe("background command rows", () => {
    const options = { visibleTurnIds: new Set([TurnId.makeUnsafe("turn-bg")]) };

    it("replaces the launch call and notice with one running row", () => {
      const entries = deriveWorkLogEntries(
        [
          launchCall("launch", "toolu_1", "sleep 20 && echo done", "2026-10-10T00:09:57.641Z"),
          backgroundNotice("moved", [["task-1", "Sleep 20 seconds"]], "2026-10-10T00:09:57.642Z"),
          taskStarted("task-1", "toolu_1", "2026-10-10T00:09:57.643Z"),
        ],
        undefined,
        options,
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]?.id).toBe("launch");
      expect(entries[0]?.backgroundTask).toEqual({
        taskId: "task-1",
        taskType: "local_bash",
        description: "Sleep 20 seconds",
        command: "sleep 20 && echo done",
        status: "running",
        // The notice is the first word of the task; it starts the clock.
        startedAt: "2026-10-10T00:09:57.642Z",
        completedAt: null,
        exitCode: null,
      });
    });

    it("keeps a single task row when a running command is manually backgrounded", () => {
      const entries = deriveWorkLogEntries(
        [
          launchCall("launch", "toolu_1", "sleep 20", "2026-10-10T00:09:57.000Z"),
          taskStarted("task-1", "toolu_1", "2026-10-10T00:09:57.000Z"),
          makeActivity({
            id: "manual-background",
            kind: "task.updated",
            createdAt: "2026-10-10T00:10:00.000Z",
            turnId: "turn-bg",
            payload: { taskId: "task-1", isBackgrounded: true },
          }),
        ],
        undefined,
        options,
      );
      expect(entries.filter((entry) => entry.backgroundTask)).toMatchObject([
        {
          id: "launch",
          backgroundTask: {
            taskId: "task-1",
            status: "running",
            command: "sleep 20",
            description: "Run task-1",
          },
        },
      ]);
    });

    // The Environment panel and the right-dock list read the thread's tasks
    // without transcript rows; they must describe the same tasks the same way.
    it("lists the thread's tasks with their launch commands, matching the transcript rows", () => {
      const activities = [
        launchCall("launch-a", "toolu_a", "sleep 4 && echo a", "2026-10-10T00:15:20.000Z"),
        launchCall("launch-b", "toolu_b", "false", "2026-10-10T00:15:20.100Z"),
        backgroundNotice(
          "moved",
          [
            ["task-a", "a"],
            ["task-b", "b"],
          ],
          "2026-10-10T00:15:20.300Z",
        ),
        taskStarted("task-a", "toolu_a", "2026-10-10T00:15:20.301Z"),
        taskStarted("task-b", "toolu_b", "2026-10-10T00:15:20.302Z"),
        taskCompleted(
          "task-b",
          "failed",
          'Background command "b" failed with exit code 1',
          "2026-10-10T00:15:21.302Z",
        ),
      ];
      const rowTasks = deriveWorkLogEntries(activities, undefined, options).flatMap((entry) =>
        entry.backgroundTask ? [entry.backgroundTask] : [],
      );
      expect(rowTasks.map((task) => [task.command, task.status, task.exitCode])).toEqual([
        ["sleep 4 && echo a", "running", null],
        ["false", "failed", 1],
      ]);
      expect(deriveThreadBackgroundTasks(activities)).toEqual(rowTasks);
    });

    it("updates the same row in place when the task finishes, fails or is stopped", () => {
      const entries = deriveWorkLogEntries(
        [
          launchCall("launch-a", "toolu_a", "sleep 4 && echo a", "2026-10-10T00:15:20.000Z"),
          launchCall("launch-b", "toolu_b", "false", "2026-10-10T00:15:20.100Z"),
          launchCall("launch-c", "toolu_c", "sleep 120 && echo c", "2026-10-10T00:15:20.200Z"),
          backgroundNotice(
            "moved",
            [
              ["task-a", "a"],
              ["task-b", "b"],
              ["task-c", "c"],
            ],
            "2026-10-10T00:15:20.300Z",
          ),
          taskStarted("task-a", "toolu_a", "2026-10-10T00:15:20.301Z"),
          taskStarted("task-b", "toolu_b", "2026-10-10T00:15:20.302Z"),
          taskStarted("task-c", "toolu_c", "2026-10-10T00:15:20.303Z"),
          turnCompleted("2026-10-10T00:15:20.400Z"),
          taskCompleted(
            "task-a",
            "completed",
            'Background command "a" completed (exit code 0)',
            "2026-10-10T00:15:24.301Z",
          ),
          taskCompleted(
            "task-b",
            "failed",
            'Background command "b" failed with exit code 1',
            "2026-10-10T00:15:21.302Z",
          ),
          taskCompleted("task-c", "stopped", "c", "2026-10-10T00:16:14.403Z"),
        ],
        undefined,
        options,
      );
      const rows = entries.filter((entry) => entry.backgroundTask);
      expect(rows.map((entry) => entry.id)).toEqual(["launch-a", "launch-b", "launch-c"]);
      expect(
        rows.map((entry) => [
          entry.backgroundTask?.status,
          entry.backgroundTask?.exitCode,
          entry.backgroundTask?.completedAt,
        ]),
      ).toEqual([
        ["finished", 0, "2026-10-10T00:15:24.301Z"],
        ["failed", 1, "2026-10-10T00:15:21.302Z"],
        ["stopped", null, "2026-10-10T00:16:14.403Z"],
      ]);
      // No "Moved to background" notice and no launch command row remain; the
      // completions, which arrive after the turn ended, stay only as the
      // boundary of the response they wake.
      expect(entries.some((entry) => entry.nativeEventType === "background_tasks_changed")).toBe(
        false,
      );
      expect(
        entries
          .filter((entry) => entry.backgroundTaskCompletion)
          .map((entry) => entry.backgroundTaskCompletion?.outcome),
      ).toEqual(["failed", "finished", "stopped"]);
    });

    it("keeps the exact wake activity when task.updated settles the command before task.completed", () => {
      const finishedAt = "2026-10-10T00:15:24.000Z";
      const completion = taskCompleted(
        "task-a",
        "completed",
        "Build finished",
        "2026-10-10T00:15:25.000Z",
      );
      const entries = deriveWorkLogEntries(
        [
          launchCall("launch", "toolu_a", "bun run build", "2026-10-10T00:15:20.000Z"),
          backgroundNotice("moved", [["task-a", "Build"]], "2026-10-10T00:15:20.100Z"),
          taskStarted("task-a", "toolu_a", "2026-10-10T00:15:20.200Z"),
          turnCompleted("2026-10-10T00:15:21.000Z"),
          makeActivity({
            id: "native-exit",
            createdAt: finishedAt,
            kind: "task.updated",
            turnId: "turn-bg",
            payload: { taskId: "task-a", status: "completed" },
          }),
          completion,
        ],
        undefined,
        options,
      );
      const task = entries.find((entry) => entry.backgroundTask)?.backgroundTask;
      const wake = entries.find((entry) => entry.backgroundTaskCompletion);
      expect(task).toMatchObject({
        status: "finished",
        completedAt: finishedAt,
        completionActivityId: completion.id,
      });
      expect(wake?.id).toBe(task?.completionActivityId);
      expect(wake?.createdAt).not.toBe(task?.completedAt);
    });

    it.each([undefined, "unknown"])(
      "does not associate an unrecognized completion outcome (%s) with a settled task",
      (status) => {
        const entries = deriveWorkLogEntries(
          [
            launchCall("launch", "toolu_a", "bun run build", "2026-10-10T00:15:20.000Z"),
            backgroundNotice("moved", [["task-a", "Build"]], "2026-10-10T00:15:20.100Z"),
            taskStarted("task-a", "toolu_a", "2026-10-10T00:15:20.200Z"),
            turnCompleted("2026-10-10T00:15:21.000Z"),
            makeActivity({
              id: "exit",
              createdAt: "2026-10-10T00:15:24.000Z",
              kind: "task.updated",
              turnId: "turn-bg",
              payload: { taskId: "task-a", status: "completed" },
            }),
            makeActivity({
              id: "unknown-completion",
              createdAt: "2026-10-10T00:15:25.000Z",
              kind: "task.completed",
              turnId: "turn-bg",
              payload: { taskId: "task-a", ...(status ? { status } : {}) },
            }),
          ],
          undefined,
          options,
        );
        expect(
          entries.find((entry) => entry.backgroundTask)?.backgroundTask?.completionActivityId,
        ).toBeUndefined();
      },
    );

    it.each([
      { status: "completed", confirmed: true, expected: "finished" },
      { status: "running", confirmed: true, expected: "running" },
      { status: "running", confirmed: false, expected: "stopped" },
    ] as const)(
      "reconciles a stopped task with $status, confirmed=$confirmed",
      ({ status, confirmed, expected }) => {
        const nativeUpdate =
          status === "completed"
            ? taskCompleted(
                "task-late",
                "completed",
                "Build finished",
                "2026-10-10T00:09:59.000Z",
                true,
              )
            : makeActivity({
                id: "native-replayed-running",
                createdAt: "2026-10-10T00:09:59.000Z",
                kind: "task.updated",
                summary: "Task running",
                tone: "info",
                turnId: "turn-bg",
                payload: {
                  taskId: "task-late",
                  status: "running",
                  isBackgrounded: true,
                  reconcilesStop: confirmed,
                },
              });
        const entries = deriveWorkLogEntries(
          [
            launchCall("launch", "toolu_late", "bun run build", "2026-10-10T00:09:57.000Z"),
            taskStarted("task-late", "toolu_late", "2026-10-10T00:09:57.100Z"),
            makeActivity({
              id: "task-late-background",
              createdAt: "2026-10-10T00:09:57.200Z",
              kind: "task.updated",
              summary: "Task running in background",
              tone: "info",
              turnId: "turn-bg",
              payload: { taskId: "task-late", status: "running", isBackgrounded: true },
            }),
            taskCompleted("task-late", "stopped", "Build stopped", "2026-10-10T00:09:58.000Z"),
            nativeUpdate,
          ],
          undefined,
          options,
        );

        expect(entries.filter((entry) => entry.backgroundTask)).toMatchObject([
          {
            id: "launch",
            backgroundTask: {
              taskId: "task-late",
              status: expected,
              completedAt:
                expected === "running"
                  ? null
                  : expected === "stopped"
                    ? "2026-10-10T00:09:58.000Z"
                    : "2026-10-10T00:09:59.000Z",
            },
          },
        ]);
        const task = entries.find((entry) => entry.backgroundTask)?.backgroundTask;
        expect(task?.completionActivityId).toBe(
          expected === "finished"
            ? nativeUpdate.id
            : expected === "running"
              ? undefined
              : "task-late-stopped",
        );
      },
    );

    it("treats completions and Monitor events inside a working turn as updates, not wake-ups", () => {
      const entries = deriveWorkLogEntries(
        [
          launchCall("launch-a", "toolu_a", "bun run dev", "2026-10-10T00:15:20.000Z"),
          backgroundNotice("moved", [["task-a", "dev server"]], "2026-10-10T00:15:20.100Z"),
          taskStarted("task-a", "toolu_a", "2026-10-10T00:15:20.101Z"),
          monitorEvent("monitor-mid-turn", "2026-10-10T00:15:30.000Z"),
          // The agent stops its own server before the turn ends.
          launchCall("stop", "toolu_stop", "kill 123", "2026-10-10T00:16:00.000Z"),
          taskCompleted(
            "task-a",
            "failed",
            'Background command "dev server" failed with exit code 143',
            "2026-10-10T00:16:00.500Z",
          ),
          turnCompleted("2026-10-10T00:16:10.000Z"),
          monitorEvent("monitor-after-turn", "2026-10-10T00:17:00.000Z"),
        ],
        undefined,
        options,
      );
      // The task's own row still settles in place.
      expect(entries.find((entry) => entry.id === "launch-a")?.backgroundTask).toMatchObject({
        status: "failed",
        exitCode: 143,
      });
      expect(entries.some((entry) => entry.backgroundTaskCompletion)).toBe(false);
      expect(
        entries
          .filter((entry) => entry.monitorNotification)
          .map((entry) => [entry.id, entry.monitorNotification?.midTurn ?? false]),
      ).toEqual([
        ["monitor-mid-turn", true],
        ["monitor-after-turn", false],
      ]);
    });

    it("anchors the row at the notice when the launching call is not visible", () => {
      const entries = deriveWorkLogEntries(
        [
          backgroundNotice("moved", [["task-1", "Build docs"]], "2026-10-10T00:09:57.642Z"),
          taskStarted("task-1", "toolu_hidden", "2026-10-10T00:09:57.643Z"),
        ],
        undefined,
        options,
      );
      expect(entries.map((entry) => entry.id)).toEqual(["moved:task-1"]);
      expect(entries[0]?.backgroundTask?.command).toBeNull();
      expect(entries[0]?.backgroundTask?.description).toBe("Build docs");
    });

    it.each(["update-first", "notice-first", "start-last"])(
      "keeps manually backgrounded subagents and their notice (%s)",
      (order) => {
        const entries = deriveWorkLogEntries(
          [
            launchCall("launch", "toolu_1", "sleep 20", "2026-10-10T00:09:57.641Z"),
            backgroundNotice("moved", [["task-1", "Sleep"]], "2026-10-10T00:09:57.642Z"),
            taskStarted("task-1", "toolu_1", "2026-10-10T00:09:57.643Z"),
            makeActivity({
              id: "launch-agent",
              createdAt: "2026-10-10T00:09:58.000Z",
              kind: "tool.completed",
              turnId: "turn-bg",
              payload: {
                itemType: "collab_agent_tool_call",
                status: "completed",
                data: {
                  toolCallId: "toolu_agent",
                  toolName: "Agent",
                  receiverThreadId: "toolu_agent",
                  nickname: "Research",
                  agentStates: { toolu_agent: { status: "running" } },
                },
              },
            }),
            makeActivity({
              id: "agent-started",
              createdAt:
                order === "start-last" ? "2026-10-10T00:10:01.000Z" : "2026-10-10T00:09:58.001Z",
              kind: "task.started",
              turnId: "turn-bg",
              payload: { taskId: "agent-1", taskType: "local_agent", toolUseId: "toolu_agent" },
            }),
            makeActivity({
              id: "manual-agent-background",
              createdAt:
                order === "notice-first" ? "2026-10-10T00:10:01.000Z" : "2026-10-10T00:09:59.000Z",
              kind: "task.updated",
              turnId: "turn-bg",
              // The runtime activity projection does not repeat taskType here.
              payload: { taskId: "agent-1", toolUseId: "toolu_agent", isBackgrounded: true },
            }),
            makeActivity({
              id: "moved-agent",
              createdAt: "2026-10-10T00:10:00.000Z",
              kind: "runtime.warning",
              summary: "Moved to background",
              tone: "info",
              turnId: "turn-bg",
              payload: {
                message: "Research",
                nativeEventType: "background_tasks_changed",
                data: {
                  tasks: [
                    { task_id: "task-1", task_type: "local_bash", description: "Sleep" },
                    { task_id: "agent-1", task_type: "local_agent", description: "Research" },
                  ],
                },
              },
            }),
          ],
          undefined,
          options,
        );
        expect(entries[1]?.subagents).toMatchObject([
          { threadId: "toolu_agent", rawStatus: "running" },
        ]);
        expect(entries.map((entry) => entry.id)).toEqual(["launch", "launch-agent", "moved-agent"]);
        expect(
          entries
            .filter((entry) => entry.backgroundTask)
            .map((entry) => entry.backgroundTask?.taskId),
        ).toEqual(["task-1"]);
      },
    );
  });

  it("keeps a stopped turn's late subagent completions in that turn", () => {
    const stoppedTurn = TurnId.makeUnsafe("stopped-turn");
    const nextTurn = TurnId.makeUnsafe("next-turn");
    const workEntries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "moved",
          createdAt: "2026-10-09T19:55:49.698Z",
          kind: "runtime.warning",
          summary: "Moved to background",
          tone: "info",
          turnId: stoppedTurn,
          payload: {
            message: "Run sleep 60 (1)",
            nativeEventType: "background_tasks_changed",
            data: {
              tasks: [
                { task_id: "agent-1", task_type: "local_agent", description: "Run sleep 60 (1)" },
              ],
            },
          },
        }),
        // Legacy rows took the turn that was active when the stop arrived.
        makeActivity({
          id: "agent-stopped",
          createdAt: "2026-10-09T19:56:10.000Z",
          kind: "task.completed",
          summary: "Task stopped",
          tone: "info",
          turnId: nextTurn,
          payload: { taskId: "agent-1", status: "stopped" },
        }),
      ],
      nextTurn,
      { visibleTurnIds: new Set([stoppedTurn, nextTurn]) },
    );
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.makeUnsafe("request"),
          role: "user",
          text: "Launch two subagents",
          turnId: stoppedTurn,
          createdAt: "2026-10-09T19:55:36.000Z",
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("next-request"),
          role: "user",
          text: "Say hi",
          turnId: nextTurn,
          createdAt: "2026-10-09T19:56:05.000Z",
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("next-answer"),
          role: "assistant",
          text: "Hi",
          turnId: nextTurn,
          createdAt: "2026-10-09T19:56:12.000Z",
          streaming: false,
        },
      ],
      [],
      workEntries,
    );

    expect(entries.map((entry) => entry.id)).toEqual([
      "request",
      "moved",
      "agent-stopped",
      "next-request",
      "next-answer",
    ]);
  });

  it("shows a Claude Monitor event as the row that starts the response it woke", () => {
    const message = "CI checks on PR #1699 — Collect PR targets: pass · Detect code changes: pass";
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "monitor-event",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "runtime.warning",
        summary: "Monitor event",
        tone: "info",
        turnId: "turn-1",
        payload: {
          message,
          detail: message,
          nativeEventType: "monitor_event",
          data: { type: "system", subtype: "monitor_event", task_id: "bu336ro2k" },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined, {
      visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1")]),
    });
    expect(entry).toMatchObject({
      id: "monitor-event",
      label: "Monitor updated",
      detail: message,
      nativeEventType: "monitor_event",
      monitorNotification: { taskId: "bu336ro2k", name: "", output: message, outcome: "updated" },
    });
    expect(isPlainRuntimeNoticeWorkEntry(entry!)).toBe(false);
  });

  it.each(["updated", "completed", "failed", "stopped"] as const)(
    "keeps Monitor %s state and multiline details separate from background completion",
    (outcome) => {
      const [entry] = deriveWorkLogEntries(
        [
          makeActivity({
            kind: "runtime.warning",
            summary: "Monitor event",
            tone: "info",
            payload: {
              nativeEventType: "monitor_event",
              message: "CI checks — first · second",
              data: { task_id: "monitor-ci", name: "CI checks", output: "first\nsecond", outcome },
            },
          }),
        ],
        undefined,
      );
      expect(entry?.label).toBe(
        `Monitor · CI checks ${outcome === "completed" ? "finished" : outcome}`,
      );
      expect(entry?.monitorNotification).toEqual({
        taskId: "monitor-ci",
        name: "CI checks",
        output: "first\nsecond",
        outcome,
      });
      expect(entry?.backgroundTaskCompletion).toBeUndefined();
      expect(entry?.tone).toBe(outcome === "failed" ? "error" : "info");
    },
  );

  it("collapses task-list snapshots into one progressing row per turn", () => {
    const activities: OrchestrationThreadActivity[] = [
      taskListActivity("tasks-1", "2026-02-23T00:00:01.000Z", 1, [
        { task: "Implement inline editing", status: "inProgress" },
        { task: "Run verification", status: "pending" },
      ]),
      makeActivity({
        id: "tool-between",
        createdAt: "2026-02-23T00:00:02.000Z",
        sequence: 2,
        kind: "tool.started",
        summary: "Tool call",
        turnId: "turn-1",
      }),
      taskListActivity("tasks-2", "2026-02-23T00:00:03.000Z", 3, [
        { task: "Implement inline editing", status: "completed" },
        { task: "Run verification", status: "inProgress" },
      ]),
      taskListActivity("tasks-3", "2026-02-23T00:00:04.000Z", 4, [
        { task: "Implement inline editing", status: "completed" },
        { task: "Run verification", status: "completed" },
      ]),
    ];

    const entries = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-1"));
    const taskListEntries = entries.filter((entry) => entry.activityKind === "turn.tasks.updated");
    expect(taskListEntries).toHaveLength(1);
    // Anchored at the first snapshot (stable id/createdAt), showing the latest state.
    expect(taskListEntries[0]?.id).toBe("tasks-1");
    expect(taskListEntries[0]?.createdAt).toBe("2026-02-23T00:00:01.000Z");
    expect(taskListEntries[0]?.sequence).toBe(1);
    expect(taskListEntries[0]?.label).toBe("2 of 2 tasks");
    expect(taskListEntries[0]?.detail).toBeUndefined();
    expect(entries.map((entry) => entry.id)).toEqual(["tasks-1", "tool-between"]);
  });

  it("keeps separate task-list rows for separate turns", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tasks-turn-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "turn.tasks.updated",
        summary: "Tasks updated",
        tone: "info",
        turnId: "turn-1",
        payload: { tasks: [{ task: "First turn work", status: "completed" }] },
      }),
      makeActivity({
        id: "tasks-turn-2",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "turn.tasks.updated",
        summary: "Tasks updated",
        tone: "info",
        turnId: "turn-2",
        payload: { tasks: [{ task: "Second turn work", status: "inProgress" }] },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined, {
      visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1"), TurnId.makeUnsafe("turn-2")]),
    });
    expect(entries.map((entry) => entry.id)).toEqual(["tasks-turn-1", "tasks-turn-2"]);
  });

  it("keeps turnless task-list snapshots independent across unknown turn boundaries", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tasks-turnless-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "turn.tasks.updated",
        summary: "Tasks updated",
        tone: "info",
        payload: { tasks: [{ task: "First turn work", status: "completed" }] },
      }),
      makeActivity({
        id: "tasks-turnless-2",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "turn.tasks.updated",
        summary: "Tasks updated",
        tone: "info",
        payload: { tasks: [{ task: "Later turn work", status: "inProgress" }] },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["tasks-turnless-1", "tasks-turnless-2"]);
  });

  it("keeps the generic label for a task-list snapshot without readable tasks", () => {
    const [entry] = deriveWorkLogEntries(
      [
        makeActivity({
          id: "tasks-empty",
          kind: "turn.tasks.updated",
          summary: "Tasks updated",
          tone: "info",
          turnId: "turn-1",
          payload: { tasks: [] },
        }),
      ],
      TurnId.makeUnsafe("turn-1"),
    );

    expect(entry?.label).toBe("Tasks updated");
  });

  it("keeps the progressed label when a later snapshot clears the task list", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tasks-progressed",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "turn.tasks.updated",
        summary: "Tasks updated",
        tone: "info",
        turnId: "turn-1",
        payload: {
          tasks: [
            { task: "Implement inline editing", status: "completed" },
            { task: "Run verification", status: "inProgress" },
          ],
        },
      }),
      makeActivity({
        id: "tasks-cleared",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "turn.tasks.updated",
        summary: "Tasks updated",
        tone: "info",
        turnId: "turn-1",
        payload: { tasks: [] },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-1"));
    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe("tasks-progressed");
    expect(entries[0]?.label).toBe("1 of 2 tasks");
    expect(entries[0]?.detail).toBe("Run verification");
  });

  it("omits quiet turn lifecycle entries while keeping failed turn state visible", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "turn-model",
        kind: "turn.started",
        payload: { provider: "codex", model: "gpt-6-luna" },
      }),
      makeActivity({ id: "user-stop", kind: "turn.stop-requested", payload: {} }),
      makeActivity({
        id: "turn-success",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "turn.completed",
        summary: "Turn completed",
        tone: "info",
        payload: {
          state: "completed",
        },
      }),
      makeActivity({
        id: "turn-aborted",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "turn.aborted",
        summary: "Turn aborted",
        tone: "info",
        payload: {
          state: "cancelled",
        },
      }),
      makeActivity({
        id: "turn-failed",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "turn.completed",
        summary: "Turn failed",
        tone: "error",
        payload: {
          state: "failed",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["turn-failed"]);
  });

  it("keeps work for every visible transcript turn when requested", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({ id: "turn-1", turnId: "turn-1", summary: "First tool", kind: "tool.started" }),
      makeActivity({
        id: "turn-2",
        turnId: "turn-2",
        summary: "Second tool complete",
        kind: "tool.completed",
      }),
      makeActivity({
        id: "turn-3",
        turnId: "turn-3",
        summary: "Hidden tool",
        kind: "tool.started",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-2"), {
      visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1"), TurnId.makeUnsafe("turn-2")]),
    });

    expect(entries.map((entry) => [entry.id, entry.turnId])).toEqual([
      ["turn-1", TurnId.makeUnsafe("turn-1")],
      ["turn-2", TurnId.makeUnsafe("turn-2")],
    ]);
  });

  it("keeps durable session-context evidence when its turn is outside the visibility filter", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "context-restart",
        turnId: "turn-hidden",
        kind: "provider.context.changed",
        summary: "The session's history was lost, so the model continues from a summary.",
        tone: "error",
        payload: {
          provider: "opencode",
          nativeHistory: "unavailable",
          sessionRestarted: true,
          restartReason: "native-resume-failed",
          recapInjected: true,
          recapCharacters: 12_000,
          recapPreview: "x".repeat(1_000),
          recapPreviewTruncated: false,
        },
      }),
      makeActivity({
        id: "hidden-tool",
        turnId: "turn-hidden",
        kind: "tool.completed",
        summary: "Hidden tool",
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-visible"), {
      visibleTurnIds: new Set([TurnId.makeUnsafe("turn-visible")]),
    });

    expect(entry).toMatchObject({
      id: "context-restart",
      turnId: TurnId.makeUnsafe("turn-hidden"),
      tone: "error",
      providerContextLifecycle: {
        provider: "opencode",
        nativeHistory: "unavailable",
        sessionRestarted: true,
        restartReason: "native-resume-failed",
        recapInjected: true,
        recapCharacters: 12_000,
        recapPreviewTruncated: true,
      },
    });
    expect(entry?.providerContextLifecycle?.recapPreview?.length).toBeLessThanOrEqual(600);
  });

  it("marks each side of a handoff with the fast mode state its own session reported", () => {
    const handoffPayload = {
      sourceProvider: "claudeAgent",
      sourceModel: "claude-opus-4-6",
      targetProvider: "claudeAgent",
      targetModel: "claude-opus-4-6",
    };
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "fast-blocked",
          kind: "fast-mode.state",
          createdAt: "2026-10-10T00:00:01.000Z",
          payload: { state: "off", disabledReason: "extra_usage_disabled" },
        }),
        makeActivity({
          id: "handoff-1",
          kind: "provider.handoff",
          createdAt: "2026-10-10T00:00:02.000Z",
          payload: handoffPayload,
        }),
        makeActivity({
          id: "fast-on",
          kind: "fast-mode.state",
          createdAt: "2026-10-10T00:00:03.000Z",
          payload: { state: "on" },
        }),
        makeActivity({
          id: "handoff-2",
          kind: "provider.handoff",
          createdAt: "2026-10-10T00:00:04.000Z",
          payload: handoffPayload,
        }),
        makeActivity({
          id: "fast-cooldown",
          kind: "fast-mode.state",
          createdAt: "2026-10-10T00:00:05.000Z",
          payload: { state: "cooldown" },
        }),
      ],
      TurnId.makeUnsafe("turn-visible"),
      { visibleTurnIds: new Set([TurnId.makeUnsafe("turn-visible")]) },
    );

    expect(
      entries.map((entry) => [
        entry.id,
        entry.providerHandoff?.sourceFastModeNotice?.kind ?? null,
        entry.providerHandoff?.targetFastModeNotice?.kind ?? null,
      ]),
    ).toEqual([
      ["handoff-1", "blocked", null],
      ["handoff-2", null, "cooldown"],
    ]);
  });

  it("derives same-thread handoff rows with source, target, and transferred context", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "provider-handoff",
          kind: "provider.handoff",
          summary: "Handed off from Codex (gpt-5.4) to Claude (claude-sonnet-4-6)",
          tone: "info",
          payload: {
            sourceProvider: "codex",
            sourceModel: "gpt-5.4",
            targetProvider: "claudeAgent",
            targetModel: "claude-sonnet-4-6",
            contextText: "User:\nfix the flaky test",
            contextCharacters: 24,
          },
        }),
        makeActivity({
          id: "provider-handoff-failed",
          kind: "provider.handoff.failed",
          summary: "Handoff to Claude (claude-sonnet-4-6) failed",
          tone: "error",
          payload: {
            sourceProvider: "codex",
            sourceModel: "gpt-5.4",
            targetProvider: "claudeAgent",
            targetModel: "claude-sonnet-4-6",
            detail: "Claude could not start.",
          },
        }),
      ],
      TurnId.makeUnsafe("turn-visible"),
      { visibleTurnIds: new Set([TurnId.makeUnsafe("turn-visible")]) },
    );

    expect(entries.map((entry) => entry.providerHandoff)).toEqual([
      {
        status: "completed",
        sourceProvider: "codex",
        sourceModel: "gpt-5.4",
        targetProvider: "claudeAgent",
        targetModel: "claude-sonnet-4-6",
        sourceModelSelection: { provider: "codex", model: "gpt-5.4" },
        targetModelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
        contextText: "User:\nfix the flaky test",
        failureDetail: null,
      },
      {
        status: "failed",
        sourceProvider: "codex",
        sourceModel: "gpt-5.4",
        targetProvider: "claudeAgent",
        targetModel: "claude-sonnet-4-6",
        sourceModelSelection: { provider: "codex", model: "gpt-5.4" },
        targetModelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
        contextText: null,
        failureDetail: "Claude could not start.",
      },
    ]);
  });

  it("keeps native-history loss visible when the provider sent no recap", () => {
    const [entry] = deriveWorkLogEntries(
      [
        makeActivity({
          id: "context-restart-without-recap",
          turnId: "turn-2",
          kind: "provider.context.changed",
          summary: "The session restarted without its previous history.",
          tone: "error",
          payload: {
            provider: "codex",
            nativeHistory: "unavailable",
            sessionRestarted: true,
            restartReason: "native-history-unavailable",
            recapInjected: false,
            recapCharacters: 0,
            recapPreview: null,
            recapPreviewTruncated: false,
          },
        }),
      ],
      TurnId.makeUnsafe("turn-2"),
    );

    expect(entry?.providerContextLifecycle).toEqual({
      provider: "codex",
      nativeHistory: "unavailable",
      sessionRestarted: true,
      restartReason: "native-history-unavailable",
      recapInjected: false,
      recapCharacters: 0,
      recapPreview: null,
      recapPreviewTruncated: false,
    });
  });

  it("falls back to the latest-turn filter when visible turn ids are empty", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({ id: "turn-1", turnId: "turn-1", summary: "First tool", kind: "tool.started" }),
      makeActivity({
        id: "turn-2",
        turnId: "turn-2",
        summary: "Second tool complete",
        kind: "tool.completed",
      }),
    ];

    const filtered = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-2"), {
      visibleTurnIds: new Set(),
    });
    expect(filtered.map((entry) => entry.id)).toEqual(["turn-2"]);

    const unfiltered = deriveWorkLogEntries(activities, undefined, {
      visibleTurnIds: new Set(),
    });
    expect(unfiltered.map((entry) => entry.id)).toEqual(["turn-1", "turn-2"]);
  });

  it("keeps created-automation milestones and exposes their card fields despite a null turn id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "turn-1",
        turnId: "turn-1",
        summary: "First tool",
        kind: "tool.started",
      }),
      makeActivity({
        id: "automation-created",
        createdAt: "2026-02-23T00:00:05.000Z",
        kind: "automation.created",
        summary: "Created automation: Watch Synara PR 231 - Every 5m",
        tone: "info",
        payload: {
          source: "chat-composer",
          automationId: "automation-7",
          automationName: "Watch Synara PR 231",
          cadenceLabel: "Every 5m",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-1"), {
      visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1")]),
    });

    const automationEntry = entries.find((entry) => entry.id === "automation-created");
    expect(automationEntry).toBeDefined();
    expect(automationEntry?.automation).toEqual({
      id: "automation-7",
      name: "Watch Synara PR 231",
      cadenceLabel: "Every 5m",
    });
  });

  it("keeps a SynMate rule's approval line past its turn, with the command it allowed", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "rule-allowed",
        turnId: "turn-1",
        kind: "mate-rule.allowed",
        summary: "Allowed by a rule: bun run test",
        tone: "info",
        payload: { mateId: "mate-a", mateName: "QA", command: "bun run test", requestId: "r1" },
      }),
      makeActivity({ id: "turn-2", turnId: "turn-2", kind: "tool.started" }),
    ];

    const entries = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-2"));

    const rule = entries.find((entry) => entry.id === "rule-allowed");
    expect(rule?.ruleAllowedCommand).toBe("bun run test");
    expect(rule?.label).toBe("Allowed by a rule: bun run test");
  });

  it("carries pending proposal state into automation transcript cards", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "automation-proposal",
        createdAt: "2026-02-23T00:00:05.000Z",
        kind: "automation.created",
        summary: "Suggested automation: Watch CI",
        tone: "info",
        payload: {
          source: "agent-gateway",
          automationId: "automation-proposal-1",
          automationName: "Watch CI",
          cadenceLabel: "Every 5m",
          proposalState: "pending",
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)[0]?.automation).toEqual({
      id: "automation-proposal-1",
      name: "Watch CI",
      cadenceLabel: "Every 5m",
      proposalState: "pending",
    });
  });

  it("keeps connector approval cards visible when later turns have messages", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "connector",
          kind: "mcp.connector.proposed",
          tone: "info",
          summary: "Add connector: Paper",
          payload: { proposalId: "proposal-1" },
        }),
        makeActivity({ id: "newer", turnId: "turn-2", kind: "tool.started", summary: "Working" }),
      ],
      TurnId.makeUnsafe("turn-2"),
      { visibleTurnIds: new Set([TurnId.makeUnsafe("turn-2")]) },
    );
    expect(entries.find((entry) => entry.id === "connector")?.connectorProposalId).toBe(
      "proposal-1",
    );
  });

  it("renders a secret request as a card and applies its resolution", () => {
    const requested = makeActivity({
      id: "secret-open",
      turnId: "turn-1",
      kind: "secret.requested",
      tone: "info",
      summary: "Asking for a secret: sudo password",
      payload: { requestId: "secret:1", label: "sudo password", reason: "Install a package." },
    });
    const pending = deriveWorkLogEntries([requested], TurnId.makeUnsafe("turn-1"));
    expect(pending.map((entry) => entry.secretRequest)).toEqual([
      { requestId: "secret:1", label: "sudo password", reason: "Install a package." },
    ]);

    const resolved = deriveWorkLogEntries(
      [
        requested,
        makeActivity({
          id: "secret-closed",
          turnId: "turn-1",
          kind: "secret.resolved",
          tone: "info",
          summary: "Secret request saved",
          payload: { requestId: "secret:1", status: "saved" },
        }),
      ],
      TurnId.makeUnsafe("turn-1"),
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.secretRequest?.status).toBe("saved");
  });

  it("exposes a provider-independent Synara thread creation recap", () => {
    const threads = [
      {
        threadId: "thread-terra",
        title: "Explain the repository with Terra",
        provider: "codex",
        model: "gpt-5.6-terra",
        environment: "local",
        status: "task_dispatched",
      },
      {
        threadId: "thread-claude",
        title: "Explain the repository with Claude",
        provider: "claudeAgent",
        model: "claude-sonnet-5",
        environment: "worktree",
        status: "task_dispatched",
      },
    ];
    const [entry] = deriveWorkLogEntries(
      [
        makeActivity({
          id: "synara-created-threads",
          createdAt: "2026-02-23T00:00:05.000Z",
          turnId: "turn-1",
          kind: "synara.threads.created",
          summary: "Created 2 Synara threads",
          tone: "info",
          payload: {
            operationId: "gateway:create:two-workers",
            requestedCount: 2,
            createdCount: 2,
            threads,
          },
        }),
      ],
      TurnId.makeUnsafe("turn-1"),
    );
    expect(entry?.synaraThreadCreation).toEqual({
      operationId: "gateway:create:two-workers",
      requestedCount: 2,
      createdCount: 2,
      threads,
    });
  });

  it("keeps the owning computer of a remote Synara thread creation recap", () => {
    const thread = {
      threadId: "remote-thread",
      title: "Say hi",
      provider: "codex",
      model: "gpt-5.6-terra",
      environment: "local",
      status: "task_dispatched",
    };
    const recap = (payload: Record<string, unknown>) =>
      deriveWorkLogEntries(
        [
          makeActivity({
            id: "synara-created-remote-thread",
            createdAt: "2026-02-23T00:00:05.000Z",
            turnId: "turn-1",
            kind: "synara.threads.created",
            summary: "Created 1 Synara thread",
            tone: "info",
            payload: { operationId: "gateway:create:remote", threads: [thread], ...payload },
          }),
        ],
        TurnId.makeUnsafe("turn-1"),
      )[0]?.synaraThreadCreation;

    expect(recap({ environmentId: "mini", hostName: " Mac mini " })).toEqual({
      operationId: "gateway:create:remote",
      requestedCount: 1,
      createdCount: 1,
      threads: [thread],
      environmentId: "mini",
      hostName: "Mac mini",
    });
    expect(recap({ environmentId: "mini" })).not.toHaveProperty("hostName");
    expect(recap({ hostName: "Mac mini" })).not.toHaveProperty("hostName");
  });

  it("exposes deterministic worker monitor notices for coordinator rows", () => {
    const activities: OrchestrationThreadActivity[] = [
      // Monitor rows are posted with no turn id and must survive the
      // visible-turn filter a coordinator conversation always applies.
      makeActivity({
        id: "worker-settled",
        createdAt: "2026-02-23T00:00:05.000Z",
        kind: "synara.worker.settled",
        summary: "✓ Mars rocket research finished",
        tone: "info",
        payload: {
          source: "worker_monitor",
          eventType: "thread.turn-diff-completed",
          marker: "✓",
          phrase: "finished",
          thread: {
            threadId: "thread-mars",
            title: "Mars rocket research",
            outcome: "completed",
          },
        },
      }),
      makeActivity({
        id: "worker-stuck",
        createdAt: "2026-02-23T00:00:06.000Z",
        kind: "synara.worker.stuck",
        summary: "⚠ Quiet worker has not reported for over 10 minutes",
        tone: "approval",
        payload: {
          source: "worker_monitor",
          eventType: "worker.silent",
          marker: "⚠",
          phrase: "has not reported for over 10 minutes",
          thread: { threadId: "thread-quiet", title: "Quiet worker", outcome: null },
        },
      }),
      makeActivity({
        id: "workers-rollup",
        createdAt: "2026-02-23T00:00:07.000Z",
        kind: "synara.workers.settled",
        summary: "All 3 threads settled: A ✓, B ✓, C ⚠ needs approval",
        tone: "approval",
        payload: {
          source: "worker_monitor",
          batchId: "batch-1",
          threads: [
            { threadId: "thread-a", title: "A", outcome: "completed" },
            { threadId: "thread-b", title: "B", outcome: "completed" },
            { threadId: "thread-c", title: "C", outcome: "waiting-approval" },
          ],
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, TurnId.makeUnsafe("turn-1"), {
      visibleTurnIds: new Set(["turn-other"]),
    });
    const settled = entries.find((entry) => entry.id === "worker-settled");
    expect(settled?.synaraWorkerNotice).toEqual({
      kind: "settled",
      marker: "✓",
      phrase: "finished",
      threads: [
        {
          threadId: "thread-mars",
          title: "Mars rocket research",
          outcome: "completed",
          result: null,
          pr: null,
          projectId: null,
        },
      ],
    });
    const stuck = entries.find((entry) => entry.id === "worker-stuck");
    expect(stuck?.synaraWorkerNotice?.kind).toBe("stuck");
    const rollup = entries.find((entry) => entry.id === "workers-rollup");
    expect(rollup?.synaraWorkerNotice).toEqual({
      kind: "rollup",
      marker: null,
      phrase: null,
      threads: [
        ["thread-a", "A", "completed"],
        ["thread-b", "B", "completed"],
        ["thread-c", "C", "waiting-approval"],
      ].map(([threadId, title, outcome]) => ({
        threadId,
        title,
        outcome,
        result: null,
        pr: null,
        projectId: null,
      })),
    });
  });

  it("omits checkpoint captured and passive rate-limit refresh entries", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({ id: "checkpoint", summary: "Checkpoint captured", tone: "info" }),
        makeActivity({
          id: "rate-limits-updated",
          kind: "account.rate-limits.updated",
          summary: "Rate limits updated",
          tone: "info",
        }),
        makeActivity({
          id: "tool-complete",
          summary: "Ran command",
          tone: "tool",
          kind: "tool.completed",
        }),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.id)).toEqual(["tool-complete"]);
  });

  it("omits persisted Codex diagnostic noise while retaining errors and retry notices", () => {
    const noise = diagnostic("WARN", { message: "ignoring interface.icon_small" });
    const entries = deriveWorkLogEntries(
      [
        warning("old-skill-warning", noise),
        warning(
          "old-oauth-warning",
          diagnostic(
            "ERROR",
            { error: "failed to refresh OAuth tokens for server stripe: invalid_grant" },
            "codex_rmcp_client::oauth::refresh_transaction",
          ),
        ),
        warning(
          "real-error",
          diagnostic(
            "ERROR",
            { message: "Permission denied opening the working directory" },
            "codex_core::runtime",
          ),
        ),
        warning("retry", noise, { willRetry: true }),
        warning("json-not-log", '{"level":"WARN","message":"Check the project configuration"}'),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.id).toSorted()).toEqual([
      "json-not-log",
      "real-error",
      "retry",
    ]);
    expect(entries.find((entry) => entry.id === "real-error")).toMatchObject({
      label: "Permission denied opening the working directory",
      detail: "Permission denied opening the working directory",
    });
  });

  it("omits approaching-limit and Codex unstable-feature notices while retaining blocked limits and failures", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "approaching",
          kind: "account.rate-limited",
          payload: { status: "allowed_warning" },
        }),
        makeActivity({
          id: "unstable",
          kind: "runtime.warning",
          payload: {
            message:
              "Under-development features enabled: default_mode_request_user_input. Under-development features are incomplete and may behave unpredictably. To suppress this warning, set `suppress_unstable_features_warning = true` in /tmp/codex/config.toml.",
            nativeEventType: "codex.warning",
          },
        }),
        makeActivity({
          id: "blocked",
          kind: "account.rate-limited",
          tone: "error",
          payload: { status: "rejected" },
        }),
        makeActivity({ id: "checkpoint-failed", kind: "checkpoint.capture.failed", tone: "error" }),
        makeActivity({
          id: "real-warning",
          kind: "runtime.warning",
          payload: {
            message: "Cannot parse config.toml: invalid TOML",
            nativeEventType: "codex.warning",
          },
        }),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.id)).toEqual([
      "blocked",
      "checkpoint-failed",
      "real-warning",
    ]);
  });

  it("shows runtime warning messages and collapses repeated identical warning rows", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "opencode-retry-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        sequence: 1,
        kind: "runtime.warning",
        summary: "OpenCode retrying",
        tone: "info",
        payload: {
          message: "Provider request failed; retrying.",
        },
      }),
      makeActivity({
        id: "opencode-retry-2",
        createdAt: "2026-02-23T00:00:02.000Z",
        sequence: 2,
        kind: "runtime.warning",
        summary: "OpenCode retrying",
        tone: "info",
        payload: {
          message: "Provider request failed; retrying.",
        },
      }),
      makeActivity({
        id: "opencode-retry-3",
        createdAt: "2026-02-23T00:00:03.000Z",
        sequence: 3,
        kind: "runtime.warning",
        summary: "OpenCode retrying",
        tone: "info",
        payload: {
          message: "Provider request failed; retrying.",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "opencode-retry-1",
      createdAt: "2026-02-23T00:00:01.000Z",
      sequence: 1,
      label: "OpenCode retrying",
      detail: "3 notices - Provider request failed; retrying.",
      preview: "3 notices - Provider request failed; retrying.",
    });
  });

  it("keeps thread-level runtime warnings visible alongside turn-scoped messages", () => {
    const currentTurn = TurnId.makeUnsafe("current-turn");
    const activities = [
      makeActivity({
        id: "thread-warning",
        kind: "runtime.warning",
        tone: "info",
        payload: {
          message: "Automatic approval review is unavailable.",
          nativeEventType: "codex.guardianWarning",
        },
      }),
      makeActivity({
        id: "old-turn-warning",
        kind: "runtime.warning",
        tone: "info",
        turnId: "old-turn",
        payload: { message: "Earlier turn warning" },
      }),
      makeActivity({ id: "turnless-tool", kind: "tool.completed", tone: "tool" }),
      makeActivity({
        id: "unrelated-thread-warning",
        kind: "runtime.warning",
        tone: "info",
        payload: { message: "Other provider notice", nativeEventType: "other-provider" },
      }),
    ];
    for (const visibleTurnIds of [undefined, new Set([currentTurn])]) {
      const entries = deriveWorkLogEntries(
        activities,
        currentTurn,
        visibleTurnIds ? { visibleTurnIds } : {},
      );
      expect(entries.map((entry) => entry.id)).toEqual(["thread-warning"]);
      expect(entries[0]?.detail).toBe("Automatic approval review is unavailable.");
    }
  });

  it("does not collapse identical runtime warnings across turn boundaries", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "turn-1-retry",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "runtime.warning",
        summary: "OpenCode retrying",
        tone: "info",
        turnId: "turn-1",
        payload: {
          message: "Provider request failed; retrying.",
        },
      }),
      makeActivity({
        id: "turn-2-retry",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "runtime.warning",
        summary: "OpenCode retrying",
        tone: "info",
        turnId: "turn-2",
        payload: {
          message: "Provider request failed; retrying.",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["turn-1-retry", "turn-2-retry"]);
    expect(entries.map((entry) => entry.detail)).toEqual([
      "Provider request failed; retrying.",
      "Provider request failed; retrying.",
    ]);
  });

  it("hides repeated non-adjacent recovery rows for the same provider turn", () => {
    const recoveryPayload = {
      provider: "codex",
      action: "settle-terminal-projection",
      projectedTurnId: "turn-stale",
      runtimeTurnId: null,
    };
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "recovery-first",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Synara recovered a stale running state",
        turnId: "turn-stale",
        payload: recoveryPayload,
      }),
      makeActivity({
        id: "unrelated-progress",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "task.progress",
        summary: "Continuing work",
      }),
      makeActivity({
        id: "recovery-repeat",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Synara recovered a stale running state",
        turnId: "turn-stale",
        payload: recoveryPayload,
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries.map((entry) => entry.id)).toEqual(["recovery-first", "unrelated-progress"]);
  });

  it("folds stale-turn settlement refinements without hiding distinct recoveries", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "settle-turn-a",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Recovered turn A",
        payload: {
          provider: "codex",
          action: "settle-interrupted",
          projectedTurnId: "turn-a",
          runtimeTurnId: null,
        },
      }),
      makeActivity({
        id: "settle-turn-b",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Recovered turn B",
        payload: {
          provider: "codex",
          action: "settle-interrupted",
          projectedTurnId: "turn-b",
          runtimeTurnId: null,
        },
      }),
      makeActivity({
        id: "terminal-turn-b",
        createdAt: "2026-02-23T00:00:02.250Z",
        kind: "provider.runtime.reconciled",
        summary: "Terminal turn B",
        payload: {
          provider: "codex",
          action: "settle-terminal-projection",
          projectedTurnId: "turn-b",
          runtimeTurnId: null,
        },
      }),
      makeActivity({
        id: "error-turn-b",
        createdAt: "2026-02-23T00:00:02.500Z",
        kind: "provider.runtime.reconciled",
        summary: "Errored turn B",
        payload: {
          provider: "codex",
          action: "settle-error",
          projectedTurnId: "turn-b",
          runtimeTurnId: null,
        },
      }),
      makeActivity({
        id: "align-turn-b",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Realigned turn B",
        payload: {
          provider: "codex",
          action: "align-running-turn",
          projectedTurnId: "turn-b",
          runtimeTurnId: "turn-live-1",
        },
      }),
      makeActivity({
        id: "align-turn-b-new-runtime",
        createdAt: "2026-02-23T00:00:04.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Realigned turn B again",
        payload: {
          provider: "codex",
          action: "align-running-turn",
          projectedTurnId: "turn-b",
          runtimeTurnId: "turn-live-2",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries.map((entry) => entry.id)).toEqual([
      "settle-turn-a",
      "settle-turn-b",
      "align-turn-b",
      "align-turn-b-new-runtime",
    ]);
  });

  it("does not collapse recovery rows whose identity payload is incomplete", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "malformed-recovery-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Recovered an unknown turn",
        payload: {
          provider: "codex",
          action: "settle-interrupted",
        },
      }),
      makeActivity({
        id: "malformed-recovery-2",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Recovered an unknown turn",
        payload: {
          provider: "codex",
          action: "settle-interrupted",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries.map((entry) => entry.id)).toEqual([
      "malformed-recovery-1",
      "malformed-recovery-2",
    ]);
  });

  it("keeps reconciliation rows with delimiter-shaped but distinct turn ids", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "recovery-delimited-projected",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Realigned a delimited projected turn",
        payload: {
          provider: "codex",
          action: "align-running-turn",
          projectedTurnId: "turn:a",
          runtimeTurnId: "turn-b",
        },
      }),
      makeActivity({
        id: "recovery-delimited-runtime",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.runtime.reconciled",
        summary: "Realigned a delimited runtime turn",
        payload: {
          provider: "codex",
          action: "align-running-turn",
          projectedTurnId: "turn",
          runtimeTurnId: "a:turn-b",
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined).map((entry) => entry.id)).toEqual([
      "recovery-delimited-projected",
      "recovery-delimited-runtime",
    ]);
  });

  it("omits ExitPlanMode lifecycle entries once the plan card is shown", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "exit-plan-updated",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          detail: 'ExitPlanMode: {"allowedPrompts":[{"tool":"Bash","prompt":"run tests"}]}',
        },
      }),
      makeActivity({
        id: "exit-plan-completed",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          detail: "ExitPlanMode: {}",
        },
      }),
      makeActivity({
        id: "real-work-log",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          detail: "Bash: bun test",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["real-work-log"]);
  });

  it("collapses interleaved parallel tool calls into one row per tool-call id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "a-started",
        createdAt: "2026-02-23T00:00:00.000Z",
        sequence: 10,
        kind: "tool.started",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: "Workflow: {}",
          data: { toolCallId: "toolu_a", toolName: "Workflow", input: {} },
        },
      }),
      makeActivity({
        id: "b-started",
        createdAt: "2026-02-23T00:00:01.000Z",
        sequence: 20,
        kind: "tool.started",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: "WebFetch: {}",
          data: { toolCallId: "toolu_b", toolName: "WebFetch", input: {} },
        },
      }),
      makeActivity({
        id: "a-completed",
        createdAt: "2026-02-23T00:00:02.000Z",
        sequence: 30,
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: 'Workflow: {"script":"x"}',
          data: { toolCallId: "toolu_a", toolName: "Workflow", input: { script: "x" } },
        },
      }),
      makeActivity({
        id: "b-completed",
        createdAt: "2026-02-23T00:00:03.000Z",
        sequence: 40,
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: 'WebFetch: {"url":"https://x.dev"}',
          data: { toolCallId: "toolu_b", toolName: "WebFetch", input: { url: "https://x.dev" } },
        },
      }),
    ];

    // Without id-based collapse this is 4 rows (a started, b started, a completed,
    // b completed); each tool call must merge to one row, kept at its start position.
    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["a-started", "b-started"]);
    expect(entries.map((entry) => entry.createdAt)).toEqual([
      "2026-02-23T00:00:00.000Z",
      "2026-02-23T00:00:01.000Z",
    ]);
    expect(entries.map((entry) => entry.sequence)).toEqual([10, 20]);
    expect(entries.map((entry) => entry.toolName)).toEqual(["Workflow", "WebFetch"]);
  });

  it("keeps a tool at its original timeline anchor when a later turn updates it", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-command-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        sequence: 10,
        turnId: "turn-1",
        kind: "tool.started",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            toolCallId: "background-command",
            command: "sleep 10",
          },
        },
      }),
      makeActivity({
        id: "intervening-warning",
        createdAt: "2026-02-23T00:00:02.000Z",
        sequence: 15,
        turnId: "turn-1",
        kind: "runtime.warning",
        summary: "Runtime warning",
        tone: "info",
        payload: { message: "The command is still running." },
      }),
      makeActivity({
        id: "codex-command-update",
        createdAt: "2026-02-23T00:00:03.000Z",
        sequence: 20,
        turnId: "turn-2",
        kind: "tool.updated",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          detail: "Process exited with code 0",
          data: {
            toolCallId: "background-command",
            summary: "Process exited with code 0",
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined, {
      visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1"), TurnId.makeUnsafe("turn-2")]),
    });

    expect(entries[0]).toMatchObject({
      id: "codex-command-start",
      createdAt: "2026-02-23T00:00:01.000Z",
      sequence: 10,
      turnId: TurnId.makeUnsafe("turn-2"),
      activityKind: "tool.updated",
      detail: "Process exited with code 0",
    });
    expect(deriveTimelineEntries([], [], entries).map((entry) => entry.id)).toEqual([
      "codex-command-start",
      "intervening-warning",
    ]);
  });

  it.each([["completed", "turn.completed", "info"]] as const)(
    "keeps a cross-turn tool running after its original turn %s",
    (_state, terminalKind, terminalTone) => {
      const oldTurn = TurnId.makeUnsafe("turn-1");
      const activeTurn = TurnId.makeUnsafe("turn-2");
      const tool = (
        id: string,
        second: number,
        kind: OrchestrationThreadActivity["kind"],
        turnId: TurnId | null,
      ) =>
        makeActivity({
          id,
          createdAt: utcSecondIso(second),
          sequence: second,
          kind,
          ...(turnId !== null ? { turnId } : {}),
          summary: "Read file",
          payload: { itemType: "dynamic_tool_call", data: { toolCallId: "background-tool" } },
        });
      const activities = [
        tool("tool-start", 1, "tool.started", oldTurn),
        makeActivity({
          id: "turn-terminal",
          createdAt: utcSecondIso(2),
          sequence: 2,
          turnId: oldTurn,
          kind: terminalKind,
          tone: terminalTone,
        }),
        tool("tool-next-turn", 3, "tool.updated", activeTurn),
        tool("tool-progress", 4, "tool.updated", activeTurn),
        // Some provider updates omit ownership; retain the latest known turn.
        tool("tool-turnless-progress", 5, "tool.updated", null),
      ];
      const options = { activeTurnId: activeTurn, activeTurnStartedAt: utcSecondIso(3) };
      const findTool = (input: OrchestrationThreadActivity[]) =>
        deriveWorkLogEntries(input, undefined, options).find((entry) => entry.id === "tool-start");
      const running = findTool(activities);
      expect(running).toMatchObject({
        id: "tool-start",
        createdAt: utcSecondIso(1),
        sequence: 1,
        turnId: activeTurn,
        toolStatus: "running",
        liveActivity: { state: "running_tool", lastActivityAt: utcSecondIso(5) },
      });

      const completed = findTool([...activities, tool("tool-complete", 6, "tool.completed", null)]);
      expect(completed).toMatchObject({
        id: "tool-start",
        createdAt: utcSecondIso(1),
        sequence: 1,
        turnId: activeTurn,
        toolStatus: "completed",
        liveActivity: { state: "completed", lastActivityAt: utcSecondIso(6) },
      });
    },
  );

  it("keeps per-turn provider tool ids from merging calls of different turns", () => {
    const entries = deriveWorkLogEntries(
      [
        call("turn-1-start", "turn-1", 1, "tool.started", "ls"),
        call("turn-1-done", "turn-1", 2, "tool.completed", "ls"),
        call("turn-2-start", "turn-2", 3, "tool.started", "pwd"),
        call("turn-2-done", "turn-2", 4, "tool.completed", "pwd"),
      ],
      undefined,
      { visibleTurnIds: new Set([TurnId.makeUnsafe("turn-1"), TurnId.makeUnsafe("turn-2")]) },
    );
    expect(entries.map((entry) => [entry.id, entry.turnId, entry.command])).toEqual([
      ["turn-1-start", TurnId.makeUnsafe("turn-1"), "ls"],
      ["turn-2-start", TurnId.makeUnsafe("turn-2"), "pwd"],
    ]);
  });

  it("keeps distinct calls of the same tool separate by tool-call id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "first-started",
        createdAt: "2026-02-23T00:00:00.000Z",
        kind: "tool.started",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: "Workflow: {}",
          data: { toolCallId: "toolu_1", toolName: "Workflow", input: {} },
        },
      }),
      makeActivity({
        id: "second-started",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: "Workflow: {}",
          data: { toolCallId: "toolu_2", toolName: "Workflow", input: {} },
        },
      }),
      makeActivity({
        id: "first-completed",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: "Workflow: {}",
          data: { toolCallId: "toolu_1", toolName: "Workflow", input: {} },
        },
      }),
      makeActivity({
        id: "second-completed",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          detail: "Workflow: {}",
          data: { toolCallId: "toolu_2", toolName: "Workflow", input: {} },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["first-started", "second-started"]);
  });

  it("orders work log by activity sequence when present", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "second",
        createdAt: "2026-02-23T00:00:03.000Z",
        sequence: 2,
        summary: "Tool call complete",
        kind: "tool.completed",
      }),
      makeActivity({
        id: "first",
        createdAt: "2026-02-23T00:00:04.000Z",
        sequence: 1,
        summary: "Tool call complete",
        kind: "tool.completed",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["first", "second"]);
  });

  it("keeps full command output details for command tool activities", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool-details",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            toolCallId: "command-detail-1",
            item: {
              command: `/bin/zsh -lc 'rg -n "toolDetails" apps/web/src'`,
            },
            rawOutput: {
              stdout: "apps/web/src/session-logic.ts:55: toolDetails\nsecond line",
              stderr: "warning: ignored binary file",
              exitCode: 2,
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.toolDetails).toEqual({
      kind: "command",
      title: "Searched",
      command: `/bin/zsh -lc 'rg -n "toolDetails" apps/web/src'`,
      output: {
        stdout: "apps/web/src/session-logic.ts:55: toolDetails\nsecond line",
        stderr: "warning: ignored binary file",
        exitCode: 2,
      },
    });
  });

  it("keeps command output details when rawOutput is stored as a string", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool-string-output",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            item: {
              command: "agy --version",
            },
            rawOutput: "agy 1.2.3\n",
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.toolDetails).toEqual({
      kind: "command",
      title: "Ran",
      command: "agy --version",
      output: {
        output: "agy 1.2.3\n",
      },
    });
  });

  it("merges command detail payloads across started and completed lifecycle rows", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            toolCallId: "command-merge-1",
            command: "bun run --cwd apps/web test session-logic.test.ts",
          },
        },
      }),
      makeActivity({
        id: "command-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            toolCallId: "command-merge-1",
            rawOutput: {
              stdout: "passed",
              exitCode: 0,
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.id).toBe("command-start");
    expect(entry?.toolDetails).toMatchObject({
      kind: "command",
      command: "bun run --cwd apps/web test session-logic.test.ts",
      output: { stdout: "passed", exitCode: 0 },
    });
  });

  it("falls back to command-like detail when structured command metadata is missing", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool-detail-only",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          detail: `/bin/zsh -lc "sed -n '240,520p' src/components/provider-card.tsx"`,
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.command).toBe(
      `/bin/zsh -lc "sed -n '240,520p' src/components/provider-card.tsx"`,
    );
    expect(entry?.toolTitle).toBe("Read");
  });

  it("recovers Cursor tool details from stored rawOutput when rawInput is empty", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "cursor-find",
        kind: "tool.completed",
        summary: "Find",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Find",
          data: {
            kind: "search",
            rawInput: {},
            rawOutput: {
              totalFiles: 33,
              truncated: false,
            },
          },
        },
      }),
      makeActivity({
        id: "cursor-read",
        kind: "tool.completed",
        summary: "Read File",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read File",
          data: {
            kind: "read",
            rawInput: {},
            rawOutput: {
              content: "one\ntwo\n",
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toMatchObject([
      {
        id: "cursor-find",
        toolTitle: "Search",
        detail: "33 files found",
      },
      {
        id: "cursor-read",
        toolTitle: "Read",
        detail: "Read 2 lines",
      },
    ]);
  });

  it("recovers readable Cursor labels from older generic Tool projections", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "cursor-tool-find",
        kind: "tool.updated",
        summary: "Tool",
        payload: {
          itemType: "dynamic_tool_call",
          status: "inProgress",
          data: {
            toolCallId: "find-1",
            kind: "search",
            rawInput: {},
          },
        },
      }),
      makeActivity({
        id: "cursor-tool-read",
        kind: "tool.completed",
        summary: "Tool",
        payload: {
          itemType: "dynamic_tool_call",
          status: "completed",
          title: "Tool",
          detail: "Read 2 lines",
          data: {
            toolCallId: "read-1",
            kind: "read",
            rawInput: {},
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "cursor-tool-find",
        toolTitle: "Search",
      },
      {
        id: "cursor-tool-read",
        toolTitle: "Read",
        detail: "Read 2 lines",
      },
    ]);
  });

  it("recovers Codex tool identity from item and nested invocation metadata", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-mcp-item",
        createdAt: "2026-09-11T20:00:00.000Z",
        kind: "tool.completed",
        summary: "MCP tool call",
        payload: {
          itemType: "mcp_tool_call",
          title: "MCP tool call",
          data: {
            item: {
              type: "mcpToolCall",
              server: "computer-use",
              tool: "get_app_state",
            },
          },
        },
      }),
      makeActivity({
        id: "codex-mcp-invocation",
        createdAt: "2026-09-11T20:00:01.000Z",
        kind: "tool.started",
        summary: "Tool",
        payload: {
          itemType: "mcp_tool_call",
          requestKind: "tool",
          data: {
            invocation: {
              server: "computer-use",
              tool: "screenshot",
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "codex-mcp-item",
        toolName: "get_app_state",
        toolTitle: "Computer Use: Get App State",
      },
      {
        id: "codex-mcp-invocation",
        toolName: "screenshot",
        toolTitle: "Computer Use: Screenshot",
      },
    ]);
  });

  it("names the MCP calls a Code Mode execute script ran", () => {
    const activity = makeActivity({
      id: "code-mode-execute",
      createdAt: "2026-12-11T09:00:00.000Z",
      kind: "tool.completed",
      summary: "execute",
      payload: {
        itemType: "dynamic_tool_call",
        status: "completed",
        title: "execute",
        detail: "page body",
        data: {
          tool: "execute",
          toolName: "execute",
          toolCallId: "call-code-mode",
          callID: "call-code-mode",
          input: { code: "await tools.searxng.web_url_read({ url: 'https://example.com' })" },
          state: {
            status: "completed",
            metadata: {
              toolCalls: [
                {
                  tool: "searxng.web_url_read",
                  status: "completed",
                  input: { url: "https://example.com" },
                },
              ],
            },
          },
        },
      },
    });

    expect(deriveWorkLogEntries([activity], undefined)).toMatchObject([
      {
        id: "code-mode-execute",
        toolName: "execute",
        toolTitle: "Searxng: Web Url Read",
        mcpServer: "searxng",
        nestedToolCalls: [
          {
            tool: "searxng.web_url_read",
            status: "completed",
            input: { url: "https://example.com" },
          },
        ],
      },
    ]);
  });

  it("lists the distinct MCP calls when one execute script ran several", () => {
    const activity = makeActivity({
      id: "code-mode-mixed",
      createdAt: "2026-12-11T09:01:00.000Z",
      kind: "tool.completed",
      summary: "execute",
      payload: {
        itemType: "dynamic_tool_call",
        status: "completed",
        title: "execute",
        data: {
          tool: "execute",
          toolName: "execute",
          toolCallId: "call-code-mode-mixed",
          state: {
            status: "completed",
            metadata: {
              toolCalls: [
                { tool: "searxng.web_url_read", status: "completed" },
                { tool: "gitea-mcp.issue_create", status: "completed" },
                { tool: "searxng.web_url_read", status: "completed" },
              ],
            },
          },
        },
      },
    });

    expect(deriveWorkLogEntries([activity], undefined)).toMatchObject([
      {
        id: "code-mode-mixed",
        toolTitle: "Searxng: Web Url Read, Gitea MCP: Issue Create",
      },
    ]);
  });

  it("renders contextual Computer titles from current and historical argument envelopes", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "computer-item-arguments",
        kind: "tool.completed",
        summary: "Computer Click",
        payload: {
          itemType: "mcp_tool_call",
          title: "computer_click",
          data: {
            toolCallId: "computer-click-1",
            item: {
              tool: "computer_click",
              arguments: { x: 12, y: 34, app: "Safari" },
            },
          },
        },
      }),
      makeActivity({
        id: "computer-item-input",
        kind: "tool.completed",
        summary: "Computer Type Text",
        payload: {
          itemType: "dynamic_tool_call",
          data: {
            toolCallId: "computer-type-1",
            item: {
              tool: "computer_type_text",
              input: {
                arguments: { label: "Password", text: "private value", app_name: "Notes" },
              },
            },
          },
        },
      }),
      makeActivity({
        id: "computer-invocation-arguments",
        kind: "tool.started",
        summary: "Tool",
        payload: {
          itemType: "mcp_tool_call",
          data: {
            toolCallId: "computer-window-1",
            invocation: {
              tool: "computer_activate_window",
              arguments: { app_name: "Finder" },
            },
          },
        },
      }),
      makeActivity({
        id: "computer-historical-approval",
        kind: "tool.started",
        summary: "Tool approval requested",
        payload: {
          requestKind: "tool",
          toolName: "computer_launch_app",
          toolParamsDisplay: JSON.stringify({ app: "Calculator" }),
        },
      }),
      makeActivity({
        id: "computer-historical-param-rows",
        kind: "tool.completed",
        summary: "Tool",
        payload: {
          requestKind: "tool",
          toolName: "computer_click",
          toolParamsDisplay: [
            { name: "label", value: "Save" },
            { display_name: "app", value: "TextEdit" },
          ],
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "computer-item-arguments",
          toolTitle: "Click in Safari",
        }),
        expect.objectContaining({
          id: "computer-item-input",
          toolTitle: "Type in “Password” in Notes",
        }),
        expect.objectContaining({
          id: "computer-invocation-arguments",
          toolTitle: "Switch to Finder",
        }),
        expect.objectContaining({
          id: "computer-historical-approval",
          toolTitle: "Open Calculator",
        }),
        expect.objectContaining({
          id: "computer-historical-param-rows",
          toolTitle: "Click on “Save” in TextEdit",
        }),
      ]),
    );
    expect(entries.find((entry) => entry.id === "computer-item-input")?.toolTitle).not.toContain(
      "private value",
    );
  });

  it("recognizes normalized ACP Computer calls without exposing typed or clipboard values", () => {
    const activities = [
      makeActivity({
        id: "acp-computer-typing",
        kind: "tool.started",
        summary: "Tool",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool",
          data: {
            toolCallId: "acp-typing-call",
            toolName: "computer_type_text",
            rawInput: {
              _toolName: "mcp__synara__computer_type_text",
              app_name: "Notes",
              label: "Message",
              text: "private typed value",
            },
          },
        },
      }),
      makeActivity({
        id: "acp-computer-inspection",
        kind: "tool.completed",
        summary: "Tool",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool",
          data: {
            toolCallId: "acp-inspection-call",
            toolName: "computer_inspect",
            rawInput: {
              toolName: "synara_computer_inspect",
              tool: "computer_read_clipboard",
              arguments: {},
            },
            rawOutput: { text: "private clipboard value" },
          },
        },
      }),
    ];
    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toMatchObject([
      { toolName: "computer_type_text", toolTitle: "Type in “Message” in Notes" },
      { toolName: "computer_inspect", toolTitle: "Read the clipboard" },
    ]);
    for (const entry of entries) {
      expect(isComputerToolName(entry.toolName)).toBe(true);
      expect(entry.toolTitle).not.toContain("private typed value");
      expect(entry.toolTitle).not.toContain("private clipboard value");
    }
  });

  it("preserves meaningful provider and progress titles for Computer calls", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "computer-custom-title",
        kind: "tool.started",
        summary: "Tool",
        payload: {
          title: "Clicking the primary action",
          toolName: "computer_click",
          input: { label: "Continue" },
        },
      }),
      makeActivity({
        id: "computer-progress-title",
        kind: "tool.updated",
        summary: "Waiting for Safari",
        payload: {
          title: "Tool",
          toolName: "computer_wait",
          input: { duration_ms: 2_000 },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      { id: "computer-custom-title", toolTitle: "Clicking the primary action" },
      { id: "computer-progress-title", toolTitle: "Waiting for Safari" },
    ]);
  });

  it("labels Computer consent apart from an executed click, and visible-use consent apart from routine consent", () => {
    let seq = 1;
    const consent = (
      id: string,
      kind: "approval.requested" | "approval.resolved",
      payload: Record<string, string>,
    ) =>
      makeActivity({
        id,
        createdAt: `2026-02-23T00:00:0${seq++}.000Z`,
        kind,
        summary: "Computer approval",
        payload,
      });
    expect(
      deriveWorkLogEntries(
        [
          consent("task-request", "approval.requested", {
            approvalScope: "computer-task",
            toolName: "computer_click",
          }),
          consent("task-accepted", "approval.resolved", {
            approvalScope: "computer-task",
            toolName: "computer_click",
            decision: "accept",
          }),
          consent("foreground-request", "approval.requested", {
            approvalScope: "computer-foreground",
            toolName: "computer_activate_window",
          }),
          consent("foreground-declined", "approval.resolved", {
            approvalScope: "computer-foreground",
            toolName: "computer_activate_window",
            decision: "decline",
          }),
        ],
        undefined,
      ).map((entry) => entry.toolTitle),
    ).toEqual([
      "Computer task approval requested",
      "Computer task approved",
      "Asked to show Computer on screen",
      "Computer kept in the background",
    ]);
  });

  it("collapses Cursor tool lifecycle rows by toolCallId even when titles and details change", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "cursor-searching",
        createdAt: "2026-05-05T15:39:01.000Z",
        kind: "tool.started",
        summary: "Searching",
        payload: {
          itemType: "dynamic_tool_call",
          status: "inProgress",
          title: "Searching",
          data: {
            toolCallId: "cursor-find-1",
            kind: "search",
            rawInput: {},
          },
        },
      }),
      makeActivity({
        id: "cursor-searched",
        createdAt: "2026-05-05T15:39:02.000Z",
        kind: "tool.completed",
        summary: "Searched",
        payload: {
          itemType: "dynamic_tool_call",
          status: "completed",
          title: "Searched",
          data: {
            toolCallId: "cursor-find-1",
            kind: "search",
            rawOutput: {
              totalFiles: 52,
              truncated: false,
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "cursor-searching",
        toolTitle: "Searched",
        detail: "52 files found",
        itemType: "dynamic_tool_call",
      },
    ]);
  });

  it("recovers Codex command text from nested JSON tool arguments", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-command-json-args",
        kind: "tool.started",
        summary: "Ran command started",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            item: {
              type: "command_execution",
              arguments: JSON.stringify({
                command: 'rg -n "thread.create" apps/server/src',
              }),
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "codex-command-json-args",
        command: 'rg -n "thread.create" apps/server/src',
        toolTitle: "Searching",
      },
    ]);
  });

  it("recovers Codex command text from rawInput command payloads", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-command-raw-input",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            rawInput: {
              command: ["git", "status", "--short"],
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "codex-command-raw-input",
        command: "git status --short",
        toolTitle: "Checked",
      },
    ]);
  });

  it("prefers Codex commandActions over the shell wrapper command", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-command-actions",
        kind: "tool.updated",
        summary: "Ran command started",
        payload: {
          itemType: "command_execution",
          status: "inProgress",
          title: "Ran command",
          detail: `/bin/zsh -lc "sed -n '1,220p' README.md"`,
          data: {
            item: {
              type: "commandExecution",
              command: `/bin/zsh -lc "sed -n '1,220p' README.md"`,
              commandActions: [
                {
                  type: "read",
                  command: "sed -n '1,220p' README.md",
                  name: "README.md",
                  path: "/Users/emanueledipietro/Developer/Testing/synara/README.md",
                },
              ],
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "codex-command-actions",
        command: "sed -n '1,220p' README.md",
        rawCommand: `/bin/zsh -lc "sed -n '1,220p' README.md"`,
        toolTitle: "Reading",
        preview: "README.md",
      },
    ]);
  });

  it("collapses generic Codex start rows into completed rows by item id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-start-generic",
        createdAt: "2026-05-08T21:00:00.000Z",
        kind: "tool.started",
        summary: "Ran command started",
        payload: {
          itemType: "command_execution",
          status: "inProgress",
          title: "Ran command",
          data: {
            item: {
              type: "commandExecution",
              id: "call_same_item_id",
              status: "inProgress",
            },
          },
        },
      }),
      makeActivity({
        id: "codex-completed-rich",
        createdAt: "2026-05-08T21:00:01.000Z",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          status: "completed",
          title: "Ran command",
          detail: "/bin/zsh -lc 'git status --short'",
          data: {
            item: {
              type: "commandExecution",
              id: "call_same_item_id",
              command: "/bin/zsh -lc 'git status --short'",
              status: "completed",
              commandActions: [{ type: "unknown", command: "git status --short" }],
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "codex-start-generic",
        command: "git status --short",
        rawCommand: "/bin/zsh -lc 'git status --short'",
        toolTitle: "Checked",
      },
    ]);
  });

  it("omits uninformative generic Codex command start rows", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-start-no-command",
        kind: "tool.started",
        summary: "Ran command started",
        payload: {
          itemType: "command_execution",
          status: "inProgress",
          title: "Ran command",
          data: {
            item: {
              type: "commandExecution",
              id: "call_no_command_yet",
              status: "inProgress",
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toEqual([]);
  });

  it("keeps a named Anti-Gravity command visible before arguments are available", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "antigravity-command-start",
        createdAt: "2026-05-08T21:00:00.000Z",
        kind: "tool.started",
        summary: "run_command started",
        payload: {
          itemType: "command_execution",
          status: "inProgress",
          title: "run_command",
          data: {
            toolCallId: "antigravity-tool-1",
            toolName: "run_command",
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "antigravity-command-start",
        itemType: "command_execution",
        toolName: "run_command",
        toolStatus: "running",
        liveActivity: {
          state: "running_tool",
          startedAt: "2026-05-08T21:00:00.000Z",
        },
      },
    ]);
  });

  it("retains a filtered Codex command start timestamp after lifecycle correlation", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-start-no-command",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Ran command started",
        payload: {
          itemType: "command_execution",
          status: "inProgress",
          title: "Ran command",
          data: {
            item: {
              type: "commandExecution",
              id: "call_command_arrives_later",
              status: "inProgress",
            },
          },
        },
      }),
      makeActivity({
        id: "codex-command-update",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          status: "inProgress",
          title: "Ran command",
          data: {
            item: {
              type: "commandExecution",
              id: "call_command_arrives_later",
              command: "git status --short",
              status: "inProgress",
            },
          },
        },
      }),
      makeActivity({
        id: "codex-command-complete",
        createdAt: "2026-02-23T00:00:06.000Z",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          status: "completed",
          title: "Ran command",
          data: {
            item: {
              type: "commandExecution",
              id: "call_command_arrives_later",
              command: "git status --short",
              status: "completed",
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      command: "git status --short",
      liveActivity: {
        state: "completed",
        startedAt: "2026-02-23T00:00:01.000Z",
        lastActivityAt: "2026-02-23T00:00:06.000Z",
        elapsedSeconds: 5,
      },
    });
  });

  it("does not correlate placeholder command starts through ambiguous adjacency", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "parallel-placeholder-a",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.started",
          summary: "Ran command started",
          payload: {
            itemType: "command_execution",
            title: "Ran command",
            data: {
              item: {
                type: "commandExecution",
                id: "parallel-call-a",
                status: "inProgress",
              },
            },
          },
        }),
        makeActivity({
          id: "parallel-placeholder-b",
          createdAt: "2026-02-23T00:00:02.000Z",
          kind: "tool.started",
          summary: "Ran command started",
          payload: {
            itemType: "command_execution",
            title: "Ran command",
            data: {
              item: {
                type: "commandExecution",
                id: "parallel-call-b",
                status: "inProgress",
              },
            },
          },
        }),
        makeActivity({
          id: "ambiguous-command-update",
          createdAt: "2026-02-23T00:00:03.000Z",
          kind: "tool.updated",
          summary: "Ran command",
          payload: {
            itemType: "command_execution",
            title: "Ran command",
            data: {
              item: {
                type: "commandExecution",
                command: "echo ambiguous",
                status: "inProgress",
              },
            },
          },
        }),
      ],
      undefined,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.command).toBe("echo ambiguous");
    expect(entries[0]?.liveActivity?.startedAt).toBeUndefined();
  });

  it("does not revive turnless historical activity during a later active turn", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "historical-turnless-tool",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.started",
          summary: "Historical tool",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Historical tool",
            data: {
              toolCallId: "historical-turnless-call",
            },
          },
        }),
        makeActivity({
          id: "current-turnless-tool",
          createdAt: "2026-02-23T00:00:11.000Z",
          kind: "tool.started",
          summary: "Current tool",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Current tool",
            data: {
              toolCallId: "current-turnless-call",
            },
          },
        }),
      ],
      undefined,
      {
        activeTurnId: TurnId.makeUnsafe("later-turn"),
        activeTurnStartedAt: "2026-02-23T00:00:10.000Z",
        latestTurnState: "running",
      },
    );

    expect(entries).toHaveLength(2);
    expect(entries[0]?.liveActivity?.state).toBe("cancelled");
    expect(entries[1]?.liveActivity?.state).toBe("running_tool");
  });

  it("reads Codex commandActions from the raw data envelope", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-direct-command-actions",
        kind: "tool.updated",
        summary: "Ran command started",
        payload: {
          itemType: "command_execution",
          status: "inProgress",
          title: "Ran command",
          data: {
            type: "commandExecution",
            command: `/bin/zsh -lc "ls -la"`,
            commandActions: [
              {
                type: "list_files",
                command: "ls -la",
                path: ".",
              },
            ],
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
      {
        id: "codex-direct-command-actions",
        command: "ls -la",
        rawCommand: `/bin/zsh -lc "ls -la"`,
        toolTitle: "Listing",
        preview: "current directory",
      },
    ]);
  });

  it("keeps compact Codex tool metadata used for icons and labels", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-with-metadata",
        kind: "tool.completed",
        summary: "bash",
        payload: {
          itemType: "command_execution",
          title: "bash",
          status: "completed",
          detail: '{ "dev": "vite dev --port 3000" } <exited with exit code 0>',
          data: {
            item: {
              command: ["bun", "run", "dev"],
              result: {
                content: '{ "dev": "vite dev --port 3000" } <exited with exit code 0>',
                exitCode: 0,
              },
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry).toMatchObject({
      command: "bun run dev",
      detail: '{ "dev": "vite dev --port 3000" }',
      itemType: "command_execution",
      toolTitle: "bash",
    });
  });

  it("extracts changed file paths for file-change tool activities", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "file-tool",
        kind: "tool.completed",
        summary: "File change",
        payload: {
          itemType: "file_change",
          data: {
            item: {
              changes: [
                { path: "apps/web/src/components/ChatView.tsx" },
                { filename: "apps/web/src/session-logic.ts" },
              ],
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.changedFiles).toEqual([
      "apps/web/src/components/ChatView.tsx",
      "apps/web/src/session-logic.ts",
    ]);
    expect(entry?.toolDetails).toBeUndefined();
  });

  it("does not create tool details from a path-only file-change input", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "file-tool-path-only-input",
        kind: "tool.completed",
        summary: "File change",
        payload: {
          itemType: "file_change",
          data: {
            rawInput: {
              path: "apps/web/src/session-logic.ts",
            },
            item: {
              changes: [{ path: "apps/web/src/session-logic.ts" }],
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.changedFiles).toEqual(["apps/web/src/session-logic.ts"]);
    expect(entry?.toolDetails).toBeUndefined();
  });

  it("keeps edit diff details for file-change tool activities", () => {
    const unifiedDiff = [
      "diff --git a/apps/web/src/session-logic.ts b/apps/web/src/session-logic.ts",
      "--- a/apps/web/src/session-logic.ts",
      "+++ b/apps/web/src/session-logic.ts",
      "@@ -1,1 +1,1 @@",
      "-old line",
      "+new line",
    ].join("\n");
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "file-tool-details",
        kind: "tool.completed",
        summary: "File change",
        payload: {
          itemType: "file_change",
          title: "File change",
          data: {
            unifiedDiff,
            rawInput: {
              path: "apps/web/src/session-logic.ts",
              oldText: "old line",
              newText: "new line",
            },
            edits: [
              {
                path: "apps/web/src/session-logic.ts",
                oldText: "old line",
                newText: "new line",
              },
            ],
            files: [{ path: "apps/web/src/session-logic.ts" }],
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.toolDetails).toEqual({
      kind: "file-change",
      title: "Edited",
      diff: unifiedDiff,
      edits: [
        {
          path: "apps/web/src/session-logic.ts",
          oldText: "old line",
          newText: "new line",
        },
      ],
      files: ["apps/web/src/session-logic.ts"],
    });
  });

  it("identifies file-change work by lifecycle metadata, not any changedFiles array", () => {
    const readEntryWithFileMetadata = {
      itemType: "dynamic_tool_call" as const,
      changedFiles: ["apps/web/src/session-logic.ts"],
    };

    expect(isFileChangeWorkLogEntry({ itemType: "file_change" })).toBe(true);
    expect(isFileChangeWorkLogEntry({ requestKind: "file-change" })).toBe(true);
    expect(isFileChangeWorkLogEntry(readEntryWithFileMetadata)).toBe(false);
  });

  it("identifies provider file edits without counting bare file-change approvals", () => {
    expect(isProviderFileEditWorkLogEntry({ itemType: "file_change" })).toBe(true);
    expect(
      isProviderFileEditWorkLogEntry({
        requestKind: "file-change",
        changedFiles: ["apps/web/src/session-logic.ts"],
      }),
    ).toBe(true);
    expect(isProviderFileEditWorkLogEntry({ requestKind: "file-change" })).toBe(false);
  });

  it("extracts read targets from rawInput, ACP locations and root-level names, but not arbitrary rawOutput strings", () => {
    const entriesById = new Map(
      deriveWorkLogEntries(
        [
          read("raw-input", {
            kind: "read",
            rawInput: { file_path: "apps/web/src/session-logic.ts" },
          }),
          read("location", {
            kind: "read",
            locations: [{ path: "apps/server/src/provider/acp/AcpRuntimeModel.ts", line: 12 }],
          }),
          read("root", { rawInput: { file_path: "package.json" } }),
          read(
            "search-output",
            {
              kind: "search",
              rawOutput: { file: "no results", path: "not a path", totalFiles: 0 },
            },
            "Searched",
          ),
        ],
        undefined,
      ).map((entry) => [entry.id, entry]),
    );
    expect(entriesById.get("raw-input")?.changedFiles).toEqual(["apps/web/src/session-logic.ts"]);
    expect(entriesById.get("location")?.changedFiles).toEqual([
      "apps/server/src/provider/acp/AcpRuntimeModel.ts",
    ]);
    expect(entriesById.get("root")?.changedFiles).toEqual(["package.json"]);
    expect(entriesById.get("search-output")?.changedFiles).toBeUndefined();
  });

  it("does not collapse fallback lifecycle rows for different files without toolCallId", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "read-one",
        createdAt: "2026-05-05T15:41:01.000Z",
        kind: "tool.updated",
        summary: "Read",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read",
          data: {
            rawInput: {
              file_path: "apps/web/src/session-logic.ts",
            },
          },
        },
      }),
      makeActivity({
        id: "read-two",
        createdAt: "2026-05-05T15:41:02.000Z",
        kind: "tool.completed",
        summary: "Read",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read",
          data: {
            rawInput: {
              file_path: "apps/web/src/lib/contextWindow.ts",
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined).map((entry) => entry.id)).toEqual([
      "read-one",
      "read-two",
    ]);
  });

  it("collapses repeated lifecycle updates for the same tool call into one entry", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-update-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-update-2",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
          data: {
            item: {
              command: ["sed", "-n", "1,40p", "/tmp/app.ts"],
            },
          },
        },
      }),
      makeActivity({
        id: "tool-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Tool call completed",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "tool-update-1",
      createdAt: "2026-02-23T00:00:01.000Z",
      label: "Tool call completed",
      detail: 'Read: {"file_path":"/tmp/app.ts"}',
      command: "sed -n 1,40p /tmp/app.ts",
      itemType: "dynamic_tool_call",
      toolTitle: "Tool call",
    });
  });

  it("merges provider tool lifecycle updates into one universal live activity", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "activity-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Bash started",
        payload: {
          itemType: "command_execution",
          title: "Bash",
          data: {
            toolCallId: "install-dependencies",
            command: "bun install",
          },
        },
      }),
      makeActivity({
        id: "activity-progress",
        createdAt: "2026-02-23T00:02:15.000Z",
        kind: "tool.updated",
        summary: "Bash",
        payload: {
          itemType: "command_execution",
          title: "Bash",
          detail: "Resolving packages",
          data: {
            toolCallId: "install-dependencies",
            summary: "Resolving packages",
            elapsedSeconds: 134,
            progress: 0.42,
          },
        },
      }),
      makeActivity({
        id: "activity-complete",
        createdAt: "2026-02-23T00:02:16.000Z",
        kind: "tool.completed",
        summary: "Bash completed",
        payload: {
          itemType: "command_execution",
          title: "Bash",
          status: "completed",
          data: {
            toolCallId: "install-dependencies",
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.liveActivity).toEqual({
      state: "completed",
      label: "Bash",
      startedAt: "2026-02-23T00:00:01.000Z",
      lastActivityAt: "2026-02-23T00:02:16.000Z",
      detail: "Resolving packages",
      progress: 0.42,
      elapsedSeconds: 135,
    });
  });

  it("correlates Claude progress events by toolUseId with the surrounding lifecycle", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "claude-tool-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Bash started",
        payload: {
          itemType: "command_execution",
          title: "Bash",
          data: {
            toolCallId: "claude-bash-call",
            command: "sleep 1",
          },
        },
      }),
      makeActivity({
        id: "claude-tool-progress",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Bash",
        payload: {
          itemType: "mcp_tool_call",
          title: "Bash",
          detail: "Still running",
          data: {
            toolUseId: "claude-bash-call",
            toolName: "Bash",
          },
        },
      }),
      makeActivity({
        id: "claude-tool-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Bash completed",
        payload: {
          itemType: "command_execution",
          title: "Bash",
          status: "completed",
          data: {
            toolCallId: "claude-bash-call",
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.liveActivity).toMatchObject({
      state: "completed",
      startedAt: "2026-02-23T00:00:01.000Z",
      lastActivityAt: "2026-02-23T00:00:03.000Z",
      detail: "Still running",
      elapsedSeconds: 2,
    });
  });

  describe("Claude tool heartbeats", () => {
    const command = () =>
      toolRows("command_execution", "Command run", "bash-call", "Bash", {
        command: "until [ -f done ]; do sleep 10; done && gh pr checks 2156",
      });

    it("keeps a running command's row, title and latest heartbeat time", () => {
      const [withoutHeartbeat] = deriveWorkLogEntries(command(), undefined);
      // One progress row updated in place: anchored at the first heartbeat,
      // stamped with the latest one.
      const entries = deriveWorkLogEntries(
        [
          ...command(),
          heartbeat(
            "bash-progress",
            "2026-11-15T14:52:32.000Z",
            "bash-call",
            "Bash",
            540,
            "2026-11-15T15:01:02.000Z",
          ),
        ],
        undefined,
      );

      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        itemType: "command_execution",
        label: withoutHeartbeat?.label,
        toolTitle: withoutHeartbeat?.toolTitle,
        command: "until [ -f done ]; do sleep 10; done && gh pr checks 2156",
        liveActivity: {
          state: "running_tool",
          startedAt: "2026-11-15T14:52:01.000Z",
          lastActivityAt: "2026-11-15T15:01:02.000Z",
          elapsedSeconds: 540,
        },
      });
    });

    it("folds heartbeat rows stored under per-heartbeat ids into their command", () => {
      const entries = deriveWorkLogEntries(
        [
          ...command(),
          heartbeat("hb-0", "2026-11-15T14:52:32.000Z", "bash-call-heartbeat-0", "Bash", 30),
          heartbeat("hb-1", "2026-11-15T14:53:02.000Z", "bash-call-heartbeat-1", "Bash", 60),
        ],
        undefined,
      );

      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        itemType: "command_execution",
        toolCallId: "bash-call",
        liveActivity: { lastActivityAt: "2026-11-15T14:53:02.000Z", elapsedSeconds: 60 },
      });
    });

    it("keeps a subagent task's title when its heartbeat refreshes it", () => {
      const task = () =>
        toolRows("collab_agent_tool_call", "Subagent task", "task-call", "Agent", {
          description: "Study web app renderer",
          prompt: "Read the renderer",
          subagent_type: "Explore",
        });
      const [withoutHeartbeat] = deriveWorkLogEntries(task(), undefined);
      const entries = deriveWorkLogEntries(
        [
          ...task(),
          heartbeat("task-progress", "2026-11-15T14:52:32.000Z", "task-call", "Agent", 30),
        ],
        undefined,
      );

      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        itemType: "collab_agent_tool_call",
        label: withoutHeartbeat?.label,
        toolTitle: withoutHeartbeat?.toolTitle,
        liveActivity: { elapsedSeconds: 30 },
      });
    });
  });

  it("settles orphaned tool activity when its owning turn completes", () => {
    const turnId = TurnId.makeUnsafe("turn-with-orphaned-tool");
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "orphaned-command-start",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.started",
          summary: "Bash started",
          turnId,
          payload: {
            itemType: "command_execution",
            title: "Bash",
            data: {
              toolCallId: "orphaned-command",
              command: "sleep 5",
            },
          },
        }),
        makeActivity({
          id: "owning-turn-complete",
          createdAt: "2026-02-23T00:00:06.000Z",
          kind: "turn.completed",
          summary: "Turn completed",
          tone: "info",
          turnId,
        }),
      ],
      turnId,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.liveActivity).toMatchObject({
      state: "completed",
      startedAt: "2026-02-23T00:00:01.000Z",
      lastActivityAt: "2026-02-23T00:00:06.000Z",
      elapsedSeconds: 5,
    });
    expect(entries[0]?.toolStatus).toBe("completed");
  });

  it("preserves cancellation when an owning turn aborts", () => {
    const turnId = TurnId.makeUnsafe("turn-with-cancelled-synara-tool");
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "cancelled-synara-start",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.started",
          summary: "Synara create thread",
          turnId,
          payload: {
            itemType: "mcp_tool_call",
            title: "Synara create thread",
            data: {
              toolCallId: "cancelled-synara-call",
              toolName: "mcp__synara__synara_create_thread",
            },
          },
        }),
        makeActivity({
          id: "owning-turn-aborted",
          createdAt: "2026-02-23T00:00:04.000Z",
          kind: "turn.aborted",
          summary: "Turn aborted",
          tone: "info",
          turnId,
        }),
      ],
      turnId,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.liveActivity?.state).toBe("cancelled");
    expect(entries[0]?.toolStatus).toBe("cancelled");
  });

  it("treats an explicitly interrupted tool completion as cancelled", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "interrupted-tool",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.completed",
          summary: "Synara create thread",
          payload: {
            itemType: "mcp_tool_call",
            title: "Synara create thread",
            status: "interrupted",
            data: {
              toolCallId: "interrupted-synara-call",
              toolName: "mcp__synara__synara_create_thread",
            },
          },
        }),
      ],
      undefined,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.liveActivity?.state).toBe("cancelled");
    expect(entries[0]?.toolStatus).toBe("cancelled");
    expect(entries[0]?.toolDeclined).toBeUndefined();
  });

  it("marks a command the user declined as declined, not only cancelled", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "declined-command",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.completed",
          summary: "Command",
          payload: {
            itemType: "command_execution",
            title: "Command",
            status: "declined",
            data: { toolCallId: "declined-call", command: "git status --short" },
          },
        }),
      ],
      undefined,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.toolStatus).toBe("cancelled");
    expect(entries[0]?.toolDeclined).toBe(true);
  });

  // ACP agents (Grok, Cursor…) report a declined call as failed; the approval
  // names the call through `toolCallId`.
  it("marks a failed ACP call whose approval was declined as declined", () => {
    const turnId = "turn-acp-decline";
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "acp-tool-start",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.started",
          summary: "Command",
          payload: acpCommandToolPayload("inProgress"),
          turnId,
        }),
        makeActivity({
          id: "acp-approval-requested",
          createdAt: "2026-02-23T00:00:02.000Z",
          kind: "approval.requested",
          summary: "Command approval requested",
          tone: "approval",
          payload: {
            requestId: "acp-request",
            requestKind: "command",
            requestType: "exec_command_approval",
            detail: "rm -rf build",
            toolCallId: "acp-call",
          },
          turnId,
        }),
        makeActivity({
          id: "acp-approval-resolved",
          createdAt: "2026-02-23T00:00:03.000Z",
          kind: "approval.resolved",
          summary: "Approval resolved",
          tone: "approval",
          // Linked through the request: the resolution itself names no call.
          payload: {
            requestId: "acp-request",
            requestKind: "command",
            requestType: "exec_command_approval",
            decision: "decline",
          },
          turnId,
        }),
        makeActivity({
          id: "acp-tool-failed",
          createdAt: "2026-02-23T00:00:04.000Z",
          kind: "tool.completed",
          summary: "Command",
          payload: acpCommandToolPayload("failed"),
          turnId,
        }),
      ],
      undefined,
    );

    const toolEntry = entries.find((entry) => entry.toolCallId === "acp-call");
    expect(toolEntry?.toolStatus).toBe("cancelled");
    expect(toolEntry?.toolDeclined).toBe(true);
    expect(toolEntry?.liveActivity?.state).not.toBe("failed");
  });

  it("keeps a failed ACP call failed when its approval was granted or names another call", () => {
    const turnId = "turn-acp-accept";
    const approval = (id: string, requestId: string, decision: string, toolCallId: string) =>
      makeActivity({
        id,
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "approval.resolved",
        summary: "Approval resolved",
        tone: "approval",
        payload: { requestId, requestKind: "command", decision, toolCallId },
        turnId,
      });
    const failedTool = (id: string, toolCallId: string) =>
      makeActivity({
        id,
        createdAt: "2026-02-23T00:00:04.000Z",
        kind: "tool.completed",
        summary: "Command",
        payload: {
          itemType: "command_execution",
          title: "Command",
          status: "failed",
          data: { toolCallId, command: "false" },
        },
        turnId,
      });
    const entries = deriveWorkLogEntries(
      [
        approval("accepted", "request-accepted", "accept", "call-accepted"),
        approval("declined-other", "request-other", "decline", "call-other"),
        failedTool("tool-accepted", "call-accepted"),
        failedTool("tool-unrelated", "call-unrelated"),
      ],
      undefined,
    );

    for (const toolCallId of ["call-accepted", "call-unrelated"]) {
      const toolEntry = entries.find((entry) => entry.toolCallId === toolCallId);
      expect(toolEntry?.toolStatus).toBe("failed");
      expect(toolEntry?.toolDeclined).toBeUndefined();
    }
  });

  it("does not revive a terminal tool when late progress arrives", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "late-progress-start",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.started",
          summary: "Deploy",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Deploy",
            data: {
              toolCallId: "late-progress-call",
            },
          },
        }),
        makeActivity({
          id: "late-progress-complete",
          createdAt: "2026-02-23T00:00:03.000Z",
          kind: "tool.completed",
          summary: "Deploy completed",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Deploy",
            status: "completed",
            data: {
              toolCallId: "late-progress-call",
            },
          },
        }),
        makeActivity({
          id: "late-progress-update",
          createdAt: "2026-02-23T00:00:04.000Z",
          kind: "tool.updated",
          summary: "Deploy",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Deploy",
            detail: "Late metadata",
            data: {
              toolCallId: "late-progress-call",
              summary: "Late metadata",
            },
          },
        }),
      ],
      undefined,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.toolStatus).toBe("completed");
    expect(entries[0]?.liveActivity).toMatchObject({
      state: "completed",
      lastActivityAt: "2026-02-23T00:00:03.000Z",
      elapsedSeconds: 2,
      detail: "Late metadata",
    });
  });

  it("settles orphaned activity from latest-turn state after a reconnect gap", () => {
    const turnId = TurnId.makeUnsafe("turn-with-reconnect-gap");
    const payload = {
      itemType: "command_execution",
      title: "Bash",
      data: {
        toolCallId: "reconnected-command",
        command: "sleep 5",
      },
    };
    const activity = makeActivity({
      id: "reconnected-command-start",
      createdAt: "2026-02-23T00:00:01.000Z",
      kind: "tool.started",
      summary: "Bash started",
      turnId,
      payload,
    });
    const running = deriveWorkLogEntries([activity], turnId, { activeTurnId: turnId });
    expect(running[0]?.toolStatus).toBe("running");
    const entries = deriveWorkLogEntries([activity], turnId, {
      activeTurnId: null,
      latestTurnState: "error",
      latestTurnCompletedAt: "2026-02-23T00:00:04.000Z",
    });

    expect(entries[0]?.liveActivity).toMatchObject({
      state: "failed",
      lastActivityAt: "2026-02-23T00:00:04.000Z",
      elapsedSeconds: 3,
    });
    expect(entries[0]?.toolStatus).toBe("failed");
    // Reconciliation belongs to the current thread projection, not the retained
    // activity: recovering the running projection must not keep a cached failure.
    expect(deriveWorkLogEntries([activity], turnId, { activeTurnId: turnId })).toEqual(running);
    // A replacement of the same event id carries fresh provider metadata.
    const replacement = {
      ...activity,
      payload: { ...payload, detail: "Provider resumed the command" },
    };
    expect(deriveWorkLogEntries([replacement], turnId, { activeTurnId: turnId })[0]?.detail).toBe(
      "Provider resumed the command",
    );
  });

  it("keeps tools running while the session still runs a turn marked completed", () => {
    const turnId = TurnId.makeUnsafe("turn-with-mid-turn-message");
    const activity = makeActivity({
      id: "mid-turn-command-start",
      createdAt: "2026-02-23T00:00:01.000Z",
      kind: "tool.started",
      summary: "Bash started",
      turnId,
      payload: {
        itemType: "command_execution",
        title: "Bash",
        data: { toolCallId: "mid-turn-command", command: "sleep 15" },
      },
    });
    const entries = deriveWorkLogEntries([activity], turnId, {
      activeTurnId: turnId,
      latestTurnState: "completed",
      latestTurnCompletedAt: "2026-02-23T00:00:02.000Z",
    });

    expect(entries[0]?.toolStatus).toBe("running");
  });

  it("advances retained elapsed time across metadata-only updates", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "elapsed-progress",
          createdAt: "2026-02-23T00:00:10.000Z",
          kind: "tool.updated",
          summary: "Deploy",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Deploy",
            data: {
              toolCallId: "deploy-with-sparse-elapsed",
              elapsedSeconds: 10,
            },
          },
        }),
        makeActivity({
          id: "metadata-only-progress",
          createdAt: "2026-02-23T00:00:15.000Z",
          kind: "tool.updated",
          summary: "Deploy",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Deploy",
            data: {
              toolCallId: "deploy-with-sparse-elapsed",
              summary: "Still working",
            },
          },
        }),
      ],
      undefined,
    );

    expect(entries[0]?.liveActivity).toMatchObject({
      state: "running_tool",
      lastActivityAt: "2026-02-23T00:00:15.000Z",
      elapsedSeconds: 15,
    });
  });

  it("preserves terminal failure detail in live activity metadata", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "failed-tool",
          createdAt: "2026-02-23T00:00:03.000Z",
          kind: "tool.completed",
          summary: "Deploy failed",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Deploy",
            status: "failed",
            detail: "Permission denied",
            data: {
              toolCallId: "failed-deploy",
            },
          },
        }),
      ],
      undefined,
    );

    expect(entries[0]?.liveActivity).toMatchObject({
      state: "failed",
      detail: "Permission denied",
    });
  });

  it("leaves completion-only tool duration unknown without start evidence", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "completion-only-tool",
          createdAt: "2026-02-23T00:00:03.000Z",
          kind: "tool.completed",
          summary: "Deploy completed",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Deploy",
            status: "completed",
            data: {
              toolCallId: "completion-only-deploy",
            },
          },
        }),
      ],
      undefined,
    );

    expect(entries[0]?.liveActivity).toEqual({
      state: "completed",
      label: "Deploy",
      lastActivityAt: "2026-02-23T00:00:03.000Z",
    });
  });

  it("normalizes canonical declined status and percentage fields", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "activity-declined",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.completed",
        summary: "Tool call declined",
        payload: {
          itemType: "dynamic_tool_call",
          status: "declined",
          title: "Deploy",
          data: {
            toolCallId: "declined-deploy",
            percent: 1,
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.liveActivity).toMatchObject({
      state: "cancelled",
      progress: 0.01,
    });
    expect(entry?.toolStatus).toBe("cancelled");
  });

  it("uses MCP tool names from preserved payload data", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "mcp-progress",
        kind: "tool.updated",
        summary: "mcp__codex_apps__github_fetch_pr",
        payload: {
          itemType: "mcp_tool_call",
          title: "MCP tool call",
          detail: "Fetching PR details",
          data: {
            toolName: "mcp__codex_apps__github_fetch_pr",
            summary: "Fetching PR details",
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry).toMatchObject({
      id: "mcp-progress",
      itemType: "mcp_tool_call",
      toolTitle: "Codex Apps: Github Fetch Pr",
      detail: "Fetching PR details",
    });
  });

  it("presents Synara MCP activity consistently across provider item shapes", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "synara-mcp-create-thread-progress",
        kind: "tool.updated",
        summary: "MCP tool call",
        payload: {
          itemType: "mcp_tool_call",
          title: "MCP tool call",
          data: {
            toolCallId: "synara-mcp-create",
            toolName: "mcp__synara__synara_create_thread",
          },
        },
      }),
      makeActivity({
        id: "synara-dynamic-send-message-progress",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Synara__synara_send_message",
          data: {
            toolCallId: "synara-dynamic-send",
          },
        },
      }),
      makeActivity({
        id: "synara-file-change-list-threads-progress",
        kind: "tool.updated",
        summary: "File change",
        payload: {
          itemType: "file_change",
          title: "mcp__Synara__synara_list_threads",
          data: {
            toolCallId: "synara-file-change-list",
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => [entry.itemType, entry.toolTitle])).toEqual(
      expect.arrayContaining([
        ["mcp_tool_call", "Synara is creating a thread"],
        ["dynamic_tool_call", "Synara is sending a message"],
        ["file_change", "Synara is listing threads"],
      ]),
    );
    expect(entries).toHaveLength(3);
  });

  it("preserves a failed Synara MCP result as a failed activity sentence", () => {
    const [entry] = deriveWorkLogEntries(
      [
        makeActivity({
          id: "synara-create-threads-failed",
          kind: "tool.completed",
          summary: "synara__synara_create_threads",
          payload: {
            itemType: "mcp_tool_call",
            status: "failed",
            data: {
              toolCallId: "synara-create-failed",
              toolName: "mcp__synara__synara_create_threads",
              rawOutput: {
                is_error: 1,
                output: { Error: "Invalid target options\n  at target.options" },
              },
            },
          },
        }),
      ],
      undefined,
    );

    expect(entry).toMatchObject({
      toolStatus: "failed",
      toolTitle: "Synara couldn't create threads",
      detail: "Invalid target options",
    });
  });

  it("collapses Claude-style partial tool-input updates into the final lifecycle row", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "claude-update-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Read file",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read file",
          detail: 'Read: {"file_path":"',
          data: {
            toolName: "Read",
            input: {},
          },
        },
      }),
      makeActivity({
        id: "claude-update-2",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Read file",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read file",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
          data: {
            toolName: "Read",
            input: {
              file_path: "/tmp/app.ts",
            },
          },
        },
      }),
      makeActivity({
        id: "claude-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Read file",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read file",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
          data: {
            toolName: "Read",
            input: {
              file_path: "/tmp/app.ts",
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "claude-update-1",
      label: "Read file",
      detail: 'Read: {"file_path":"/tmp/app.ts"}',
      itemType: "dynamic_tool_call",
      toolTitle: "Read",
      // toolName must survive derivation so the timeline can pick the file-read
      // (search) icon instead of the generic wrench fallback.
      toolName: "Read",
    });
  });

  it("uses ACP inference-tool metadata as the native tool name", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "fast-context-activity",
          kind: "tool.completed",
          summary: "Fast Context: Searched for spawn arguments",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Fast Context: Searched for spawn arguments",
            status: "completed",
            data: {
              toolCallId: "fast-context-1",
              inferenceToolName: "find_code_context",
            },
          },
        }),
      ],
      undefined,
    );
    expect(entries[0]).toMatchObject({
      itemType: "dynamic_tool_call",
      toolName: "find_code_context",
    });
  });

  it.each(["_toolName", "toolName", "tool_name"] as const)(
    "surfaces the ACP native tool name from rawInput.%s",
    (nameKey) => {
      // Grok/ACP read calls arrive with the native name only in rawInput —
      // data.toolName is reserved for Computer tools — so reads stayed
      // indistinguishable from generic tool calls.
      const activities: OrchestrationThreadActivity[] = [
        makeActivity({
          id: "acp-read",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.completed",
          summary: "Read src/app.ts",
          payload: {
            itemType: "dynamic_tool_call",
            title: "Read src/app.ts",
            data: {
              toolCallId: "acp-read-call",
              kind: "read",
              rawInput: { [nameKey]: "read_file", path: "src/app.ts" },
            },
          },
        }),
      ];

      expect(deriveWorkLogEntries(activities, undefined)).toMatchObject([
        { itemType: "dynamic_tool_call", toolName: "read_file" },
      ]);
    },
  );

  it("keeps a persisted ACP read distinct from a real shell command", () => {
    const activities = [
      makeActivity({
        id: "persisted-acp-read",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Read `src/app.ts`",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read `src/app.ts`",
          data: {
            toolCallId: "read-call",
            providerToolCallId: "read-call",
            command: "src/app.ts",
          },
        },
      }),
      makeActivity({
        id: "persisted-acp-read-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Read `src/app.ts`",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read `src/app.ts`",
          data: {
            toolCallId: "read-call",
            providerToolCallId: "read-call",
            kind: "read",
            command: "src/app.ts",
            rawInput: { _toolName: "read_file", path: "src/app.ts" },
          },
        },
      }),
      makeActivity({
        id: "acp-execute",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Read `src/app.ts`",
        payload: {
          itemType: "command_execution",
          title: "Read `src/app.ts`",
          data: {
            toolCallId: "run-call",
            providerToolCallId: "run-call",
            kind: "execute",
            command: "cat src/app.ts | head -n 5",
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      id: "persisted-acp-read",
      itemType: "dynamic_tool_call",
      toolName: "read_file",
      toolTitle: "Read `src/app.ts`",
    });
    expect(entries[0]).not.toHaveProperty("command");
    expect(entries[1]).toMatchObject({
      id: "acp-execute",
      command: "cat src/app.ts | head -n 5",
    });
  });

  it("keeps separate tool entries when an identical call starts after the prior one completed", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-1-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-1-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool call completed",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-2-update",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-2-complete",
        createdAt: "2026-02-23T00:00:04.000Z",
        kind: "tool.completed",
        summary: "Tool call completed",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries.map((entry) => entry.id)).toEqual(["tool-1-update", "tool-2-update"]);
  });

  it("collapses same-timestamp lifecycle rows even when completed sorts before updated by id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "z-update-earlier",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "a-complete-same-timestamp",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "z-update-same-timestamp",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe("z-update-earlier");
  });

  it("omits routed collab subagent tool lifecycle rows from the transcript", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "collab-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Spawn subagents",
        payload: {
          itemType: "collab_agent_tool_call",
          title: "Spawn agent",
          data: {
            item: {
              receiverAgents: [
                {
                  threadId: "subagent:thread-1:agent-1",
                  agentNickname: "Locke",
                  agentRole: "explorer",
                },
                {
                  threadId: "subagent:thread-1:agent-2",
                  agentNickname: "Ada",
                  agentRole: "worker",
                },
              ],
            },
          },
        },
      }),
      makeActivity({
        id: "collab-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Spawn subagents",
        payload: {
          itemType: "collab_agent_tool_call",
          title: "Spawn agent",
          data: {
            item: {
              receiverThreadIds: ["subagent:thread-1:agent-1", "subagent:thread-1:agent-2"],
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(omitRoutedSubagentWorkEntries(entries)).toEqual([]);
  });

  // Providers stream the agent tool call before its receivers, so the routed
  // entry only becomes recognizable once the later update merges into it.
  it("omits routed collab entries that gain their receivers from a merged update", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "collab-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Agent",
        payload: {
          itemType: "collab_agent_tool_call",
          title: "Agent",
          status: "inProgress",
          data: {
            toolCallId: "toolu_merge",
            callId: "toolu_merge",
            toolName: "Agent",
            input: {},
          },
        },
      }),
      makeActivity({
        id: "collab-receivers",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Agent",
        payload: {
          itemType: "collab_agent_tool_call",
          title: "Agent",
          status: "inProgress",
          data: {
            toolName: "Agent",
            receiverThreadId: "toolu_merge",
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.subagents).toHaveLength(1);
    expect(omitRoutedSubagentWorkEntries(entries)).toEqual([]);
  });

  it("folds Codex wait and subagent-settled collab calls into subagent state", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "wait-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.started",
        summary: "Tool started",
        payload: waitPayload("inProgress"),
      }),
      makeActivity({
        id: "wait-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool",
        payload: waitPayload("completed"),
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.subagentAction?.tool).toBe("wait");
    expect(omitRoutedSubagentWorkEntries(entries)).toEqual([]);
  });

  it("takes a background subagent's late final state over its launch completion", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "bg-start",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.started",
          payload: collabPayload("inProgress"),
        }),
        makeActivity({
          id: "bg-launched",
          createdAt: "2026-02-23T00:00:02.000Z",
          kind: "tool.completed",
          payload: collabPayload("completed"),
        }),
        makeActivity({
          id: "bg-final-state",
          createdAt: "2026-02-23T00:00:30.000Z",
          kind: "tool.updated",
          payload: collabPayload("completed", {
            agentStates: { toolu_background: { status: "failed" } },
          }),
        }),
      ],
      undefined,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.subagents?.[0]?.rawStatus).toBe("failed");
  });

  it("records a subagent's final outcome on its progress rows", () => {
    const activities: OrchestrationThreadActivity[] = [
      progress("progress-stopped", "toolu_stopped", "Waiter A"),
      progress("progress-failed", "toolu_failed", "Waiter B"),
      progress("progress-running", "toolu_running", "Waiter C"),
      // The launching call closed with the subagent stopped (parent interrupted).
      makeActivity({
        id: "launch-stopped",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "failed",
          data: {
            toolCallId: "toolu_stopped",
            toolName: "Agent",
            receiverThreadId: "toolu_stopped",
            agentStates: { toolu_stopped: { status: "stopped" } },
          },
        },
      }),
      makeActivity({
        id: "task-failed",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "task.completed",
        tone: "error",
        payload: { taskId: "task-toolu_failed", status: "failed", toolUseId: "toolu_failed" },
      }),
    ];
    const entries = deriveWorkLogEntries(activities, undefined);
    const outcomeOf = (id: string) =>
      entries.find((entry) => entry.id === id)?.subagentProgress?.outcome;
    expect(entries.find((entry) => entry.id === "progress-failed")?.subagentProgress).toMatchObject(
      {
        toolUseId: "toolu_failed",
        title: "Waiter B",
      },
    );
    expect(outcomeOf("progress-stopped")).toBe("stopped");
    expect(outcomeOf("progress-failed")).toBe("failed");
    expect(outcomeOf("progress-running")).toBeUndefined();

    // SendMessage resumes the same native task/tool id in a new invocation.
    const resumedStart = makeActivity({
      id: "resumed-start",
      createdAt: "2026-02-23T00:00:04.000Z",
      turnId: TurnId.makeUnsafe("turn-resumed"),
      kind: "task.started",
      payload: { taskId: "task-toolu_stopped", toolUseId: "toolu_stopped" },
    });
    const resumedActivities = [
      ...activities,
      resumedStart,
      {
        ...progress("progress-resumed", "toolu_stopped", "Waiter A"),
        createdAt: "2026-02-23T00:00:05.000Z",
        turnId: TurnId.makeUnsafe("turn-resumed"),
      },
      // A repeated live start must not discard progress already in this run.
      makeActivity({
        id: "resumed-start-repeat",
        createdAt: "2026-02-23T00:00:06.000Z",
        turnId: "turn-resumed",
        kind: "task.started",
        payload: resumedStart.payload,
      }),
      // The background task can keep running into another parent turn.
      {
        ...progress("progress-background", "toolu_stopped", "Waiter A"),
        createdAt: "2026-02-23T00:00:07.000Z",
        turnId: TurnId.makeUnsafe("turn-next-parent"),
      },
    ];
    const runningEntries = deriveWorkLogEntries(resumedActivities, undefined);
    expect(
      runningEntries.find((entry) => entry.id === "progress-stopped")?.subagentProgress?.outcome,
    ).toBe("stopped");
    expect(
      runningEntries.find((entry) => entry.id === "progress-resumed")?.subagentProgress?.outcome,
    ).toBeUndefined();

    const settledEntries = deriveWorkLogEntries(
      [
        ...resumedActivities,
        makeActivity({
          id: "resumed-completed",
          createdAt: "2026-02-23T00:00:08.000Z",
          turnId: TurnId.makeUnsafe("turn-next-parent"),
          kind: "task.completed",
          payload: {
            taskId: "task-toolu_stopped",
            toolUseId: "toolu_stopped",
            status: "completed",
          },
        }),
      ],
      undefined,
    );
    expect(
      settledEntries.find((entry) => entry.id === "progress-stopped")?.subagentProgress?.outcome,
    ).toBe("stopped");
    for (const id of ["progress-resumed", "progress-background"]) {
      expect(settledEntries.find((entry) => entry.id === id)?.subagentProgress?.outcome).toBe(
        "completed",
      );
    }
  });

  it("keeps the native subagent cap notice visible outside rendered turns", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "native-child-overflow",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "subagent.materialization.capped",
          summary: "Subagent limit reached: Synara shows up to 20 subagents per turn.",
          tone: "error",
          payload: { source: "provider_native", cap: 20 },
        }),
      ],
      TurnId.makeUnsafe("turn-visible"),
      { visibleTurnIds: new Set([TurnId.makeUnsafe("turn-visible")]) },
    );
    expect(entries.map((entry) => entry.id)).toEqual(["native-child-overflow"]);
  });

  it("keeps generic OpenCode task tool rows when no subagent route is available", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "opencode-task-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Find changelog implementation",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "inProgress",
          title: "Find changelog implementation",
          detail: "Find changelog implementation",
          data: {
            tool: "task",
            toolName: "task",
            toolCallId: "toolu_017R8ZQcmmYKgXqNpXxC3tXa",
            callID: "toolu_017R8ZQcmmYKgXqNpXxC3tXa",
            input: {
              description: "Find changelog implementation",
              prompt: "Explore this codebase to find the changelog feature.",
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)).toEqual([
      expect.objectContaining({
        id: "opencode-task-update",
        itemType: "collab_agent_tool_call",
        label: "Find changelog implementation",
        toolCallId: "toolu_017R8ZQcmmYKgXqNpXxC3tXa",
        toolTitle: "Find changelog implementation",
        subagentAction: expect.objectContaining({
          prompt: "Explore this codebase to find the changelog feature.",
        }),
      }),
    ]);
    expect(deriveWorkLogEntries(activities, undefined)[0]?.detail).toBeUndefined();
  });

  it("renders Cursor ACP subagent task rows with the description heading and prompt", () => {
    // Shape emitted by AcpRuntimeModel for Cursor's `Task` tool (kind "agent").
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "cursor-task-start",
        createdAt: "2026-09-10T21:26:57.180Z",
        kind: "tool.started",
        summary: "Explore composer model/effort UI",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "inProgress",
          title: "Explore composer model/effort UI",
          data: {
            toolCallId: "toolu_012fsSN5hrdndPjxoWQjZswu",
            kind: "agent",
            tool: "task",
            prompt: "Explore the Synara web app and report back with file paths.",
            rawInput: {
              _toolName: "task",
              description: "Explore composer model/effort UI",
              prompt: "Explore the Synara web app and report back with file paths.",
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toEqual([
      expect.objectContaining({
        itemType: "collab_agent_tool_call",
        toolCallId: "toolu_012fsSN5hrdndPjxoWQjZswu",
        toolTitle: "Explore composer model/effort UI",
        subagentAction: expect.objectContaining({
          tool: "task",
          prompt: "Explore the Synara web app and report back with file paths.",
        }),
        liveActivity: expect.objectContaining({ state: "running_tool" }),
      }),
    ]);
    expect(entries[0]?.subagents).toBeUndefined();
    expect(entries[0]?.detail).toBeUndefined();
  });

  it("preserves the OpenCode task description when the generic completion row collapses", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "opencode-task-started",
        createdAt: "2026-02-23T00:00:00.000Z",
        kind: "tool.started",
        summary: "task started",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "inProgress",
          title: "task",
          data: {
            tool: "task",
            toolName: "task",
            toolCallId: "task-call",
            callID: "task-call",
            input: {},
          },
        },
      }),
      makeActivity({
        id: "opencode-task-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Find changelog implementation",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "inProgress",
          title: "Find changelog implementation",
          detail: "Find changelog implementation",
          data: {
            tool: "task",
            toolName: "task",
            toolCallId: "task-call",
            callID: "task-call",
            input: {
              description: "Find changelog implementation",
              prompt: "Explore the changelog implementation.",
            },
          },
        },
      }),
      makeActivity({
        id: "opencode-task-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "task",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "completed",
          title: "task",
          detail: '<task id="task-call" state="completed">...',
          data: {
            tool: "task",
            toolName: "task",
            toolCallId: "task-call",
            callID: "task-call",
            input: {
              description: "Find changelog implementation",
              prompt: "Explore the changelog implementation.",
            },
            state: {
              status: "completed",
              output:
                '<task id="task-call" state="completed">\n<task_result>\nFull changelog report\nwith file references.\n</task_result>\n</task>',
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual(
      expect.objectContaining({
        id: "opencode-task-started",
        itemType: "collab_agent_tool_call",
        toolTitle: "Find changelog implementation",
        detail: "Full changelog report\nwith file references.",
        subagentAction: expect.objectContaining({
          prompt: "Explore the changelog implementation.",
        }),
      }),
    );
  });

  it("collapses an OpenCode task across an interleaved runtime error by tool-call id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "opencode-task-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Find changelog implementation",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "inProgress",
          title: "Find changelog implementation",
          data: {
            tool: "task",
            toolName: "task",
            toolCallId: "task-call",
            input: {
              description: "Find changelog implementation",
              prompt: "Explore the changelog implementation.",
            },
          },
        },
      }),
      makeActivity({
        id: "runtime-error",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "runtime.error",
        summary: "Provider runtime error",
        tone: "error",
      }),
      makeActivity({
        id: "opencode-task-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "task",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "failed",
          title: "task",
          detail: "Tool execution aborted",
          data: {
            tool: "task",
            toolName: "task",
            toolCallId: "task-call",
            input: {
              description: "Find changelog implementation",
              prompt: "Explore the changelog implementation.",
            },
            state: {
              title: "Find changelog implementation",
              status: "error",
            },
          },
        },
      }),
    ];

    // The task update + completion share a tool-call id and merge into one row even
    // though a runtime error arrived between them; the runtime error stays separate.
    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.itemType === "collab_agent_tool_call")).toEqual(
      expect.objectContaining({
        id: "opencode-task-update",
        itemType: "collab_agent_tool_call",
        toolTitle: "Find changelog implementation",
        detail: "Tool execution aborted",
      }),
    );
    expect(entries.some((entry) => entry.tone === "error")).toBe(true);
  });

  it("uses completed Claude task result content for generic agent task rows", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "claude-task-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Subagent task",
        payload: {
          itemType: "collab_agent_tool_call",
          status: "completed",
          title: "Subagent task",
          detail: 'Task: {"description":"Review the database layer"}',
          data: {
            toolName: "Task",
            input: {
              description: "Review the database layer",
              prompt: "Audit the SQL changes",
              subagent_type: "code-reviewer",
            },
            result: {
              type: "tool_result",
              content: [
                {
                  type: "text",
                  text: "Claude subagent found two issues.",
                },
              ],
            },
          },
        },
      }),
    ];

    expect(deriveWorkLogEntries(activities, undefined)[0]).toEqual(
      expect.objectContaining({
        id: "claude-task-complete",
        itemType: "collab_agent_tool_call",
        detail: "Claude subagent found two issues.",
        subagentAction: expect.objectContaining({
          prompt: "Audit the SQL changes",
        }),
      }),
    );
  });
});

const tool = (id: string, turnId: TurnId, createdAt: string, sequence: number) => ({
  id,
  turnId,
  sequence,
  createdAt: `2026-10-09T19:49:${createdAt}Z`,
  tone: "tool" as const,
  label: id,
});

const message = (
  id: string,
  role: "user" | "assistant",
  turnId: TurnId,
  createdAt: string,
): ChatMessage => ({
  id: MessageId.makeUnsafe(id),
  role,
  text: id,
  turnId,
  createdAt: `2026-10-09T19:49:${createdAt}Z`,
  streaming: false,
});

const octoberEighthAt = (time: string) => `2026-10-08T${time}Z`;

describe("deriveTimelineEntries", () => {
  it.each(["adjacent", "reply-between", "different-outcome"] as const)(
    "preserves Monitor wake boundaries while avoiding a duplicate terminal notice: %s",
    (caseKind) => {
      const work = deriveWorkLogEntries(
        [
          makeActivity({
            id: "move",
            createdAt: "2026-03-17T19:12:00.000Z",
            kind: "runtime.warning",
            tone: "info",
            payload: {
              nativeEventType: "background_tasks_changed",
              data: { tasks: [{ task_id: "ci", task_type: "monitor", description: "CI checks" }] },
            },
          }),
          makeActivity({
            id: "sdk-end",
            createdAt: "2026-03-17T19:12:01.000Z",
            kind: "task.completed",
            tone: "info",
            payload: { taskId: "ci", status: "completed" },
          }),
          makeActivity({
            id: "monitor-end",
            createdAt: "2026-03-17T19:12:02.000Z",
            kind: "runtime.warning",
            tone: "info",
            payload: {
              nativeEventType: "monitor_event",
              message: "CI checks — final output",
              data: {
                task_id: "ci",
                name: "CI checks",
                output: "final output",
                outcome: caseKind === "different-outcome" ? "failed" : "completed",
              },
            },
          }),
        ],
        undefined,
      );
      const messages: ChatMessage[] =
        caseKind === "reply-between"
          ? [
              {
                id: MessageId.makeUnsafe("wake-answer"),
                role: "assistant",
                text: "First wake reply",
                createdAt: "2026-03-17T19:12:01.500Z",
                streaming: false,
              },
            ]
          : [];
      const timeline = deriveTimelineEntries(messages, [], work);
      const terminal = timeline.filter(
        (row) =>
          row.kind === "work" &&
          (row.entry.monitorNotification || row.entry.backgroundTaskCompletion),
      );
      expect(terminal).toHaveLength(caseKind === "adjacent" ? 1 : 2);
      expect(terminal.at(-1)).toMatchObject({
        kind: "work",
        entry: {
          monitorNotification: {
            output: "final output",
            outcome: caseKind === "different-outcome" ? "failed" : "completed",
          },
        },
      });
      if (caseKind === "adjacent") expect(terminal[0]?.createdAt).toBe("2026-03-17T19:12:01.000Z");
      if (caseKind === "reply-between")
        expect(timeline.map((row) => row.id)).toEqual([
          "move",
          "sdk-end",
          "wake-answer",
          "monitor-end",
        ]);
    },
  );

  it.each([false, true])(
    "keeps tools and plans after repeated steering messages (later narration: %s)",
    (hasLaterNarration) => {
      const turnId = TurnId.makeUnsafe("steered-turn");
      const messages = [
        {
          id: MessageId.makeUnsafe("request"),
          role: "user" as const,
          text: "Investigate usage",
          createdAt: "2026-09-11T00:00:00Z",
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("preamble"),
          role: "assistant" as const,
          turnId,
          text: "Checking usage",
          createdAt: "2026-09-11T00:00:01Z",
          streaming: false,
        },
        ...[2, 4].map((second) => ({
          id: MessageId.makeUnsafe(`steer-${second}`),
          role: "user" as const,
          dispatchMode: "steer" as const,
          startsNewTurn: false,
          text: "Only Codex",
          createdAt: `2026-09-11T00:00:0${second}Z`,
          streaming: false,
        })),
        ...(hasLaterNarration
          ? [
              {
                id: MessageId.makeUnsafe("continued"),
                role: "assistant" as const,
                turnId,
                text: "Continuing the investigation",
                createdAt: "2026-09-11T00:00:05Z",
                streaming: false,
              },
            ]
          : []),
      ];
      const entries = deriveTimelineEntries(
        messages,
        [
          {
            id: "steered-plan",
            turnId,
            planMarkdown: "# Fix usage",
            implementedAt: null,
            implementationThreadId: null,
            createdAt: "2026-09-11T00:00:07Z",
            updatedAt: "2026-09-11T00:00:07Z",
          },
        ],
        [3, 6].map((second) => ({
          id: `tool-${second}`,
          turnId,
          createdAt: `2026-09-11T00:00:0${second}Z`,
          tone: "tool" as const,
          label: "Running command",
        })),
      );

      expect(entries.map((entry) => entry.id)).toEqual([
        "request",
        "preamble",
        "steer-2",
        "tool-3",
        "steer-4",
        ...(hasLaterNarration ? ["continued"] : []),
        "tool-6",
        "steered-plan",
      ]);
    },
  );

  it("keeps a block chronological when a server-written row carries an unrelated low sequence", () => {
    // Provider rows carry the runtime journal sequence; server-written rows
    // (checkpoint feedback) carry the orchestration sequence, which here is
    // lower although the row is the latest one of the block.
    const questionTurnId = TurnId.makeUnsafe("question-turn");
    const backgroundTurnId = TurnId.makeUnsafe("background-subagent-turn");
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.makeUnsafe("request"),
          role: "user",
          text: "Do steps 8 and 9",
          createdAt: octoberEighthAt("09:40:09.000"),
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("progress"),
          role: "assistant",
          turnId: questionTurnId,
          text: "Starting step 8",
          createdAt: octoberEighthAt("09:42:23.000"),
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("final-summary"),
          role: "assistant",
          turnId: backgroundTurnId,
          text: "Steps 8 and 9 are done",
          createdAt: octoberEighthAt("09:57:07.000"),
          streaming: false,
        },
      ],
      [],
      [
        {
          id: "question",
          turnId: questionTurnId,
          createdAt: octoberEighthAt("09:40:20.239"),
          sequence: 155_732,
          tone: "info",
          label: "Asked a question",
        },
        {
          id: "answer",
          turnId: questionTurnId,
          createdAt: octoberEighthAt("09:40:48.588"),
          sequence: 155_739,
          tone: "info",
          label: "Answered",
        },
        {
          id: "tool",
          turnId: questionTurnId,
          createdAt: octoberEighthAt("09:44:00.000"),
          sequence: 156_000,
          tone: "tool",
          label: "Ran command",
        },
        {
          id: "checkpoint-baseline-skipped",
          turnId: backgroundTurnId,
          createdAt: octoberEighthAt("09:57:12.611"),
          sequence: 145_293,
          tone: "info",
          label: "Checkpoint baseline unavailable for this turn",
        },
      ],
    );

    expect(entries.map((entry) => entry.id)).toEqual([
      "request",
      "question",
      "answer",
      "progress",
      "tool",
      "final-summary",
      "checkpoint-baseline-skipped",
    ]);
  });

  it("keeps late interrupted-turn tools before a non-native steer turn", () => {
    const interruptedTurnId = TurnId.makeUnsafe("interrupted-turn");
    const queuedSteerTurnId = TurnId.makeUnsafe("queued-steer-turn");
    const messages = [
      {
        id: MessageId.makeUnsafe("initial-request"),
        role: "user" as const,
        turnId: interruptedTurnId,
        text: "Investigate usage",
        createdAt: "2026-09-11T00:00:00Z",
        streaming: false,
      },
      {
        id: MessageId.makeUnsafe("initial-preamble"),
        role: "assistant" as const,
        turnId: interruptedTurnId,
        text: "Checking usage",
        createdAt: "2026-09-11T00:00:01Z",
        streaming: false,
      },
      {
        id: MessageId.makeUnsafe("queued-steer"),
        role: "user" as const,
        dispatchMode: "steer" as const,
        startsNewTurn: true,
        turnId: null,
        text: "Switch to tests",
        createdAt: "2026-09-11T00:00:02Z",
        streaming: false,
      },
      {
        id: MessageId.makeUnsafe("steer-answer"),
        role: "assistant" as const,
        turnId: queuedSteerTurnId,
        text: "Checking tests",
        createdAt: "2026-09-11T00:00:03Z",
        streaming: true,
      },
    ];
    const entries = deriveTimelineEntries(
      messages,
      [],
      [
        {
          id: "new-turn-tool",
          turnId: queuedSteerTurnId,
          createdAt: "2026-09-11T00:00:04Z",
          tone: "tool",
          label: "New turn tool",
        },
        {
          id: "late-interrupted-tool",
          turnId: interruptedTurnId,
          createdAt: "2026-09-11T00:00:05Z",
          tone: "tool",
          label: "Late interrupted tool",
        },
      ],
    );

    expect(entries.map((entry) => entry.id)).toEqual([
      "initial-request",
      "initial-preamble",
      "late-interrupted-tool",
      "queued-steer",
      "steer-answer",
      "new-turn-tool",
    ]);
  });

  it("keeps late earlier-turn tool updates before the next user request", () => {
    const oldTurn = TurnId.makeUnsafe("old-turn");
    const newTurn = TurnId.makeUnsafe("new-turn");
    const messages = [
      {
        id: MessageId.makeUnsafe("first-user"),
        role: "user" as const,
        text: "First request",
        createdAt: "2026-09-07T00:00:00Z",
        streaming: false,
      },
      {
        id: MessageId.makeUnsafe("first-answer"),
        role: "assistant" as const,
        turnId: oldTurn,
        text: "Done",
        createdAt: "2026-09-07T00:01:00Z",
        streaming: false,
      },
      {
        id: MessageId.makeUnsafe("second-user"),
        role: "user" as const,
        text: "Next request",
        createdAt: "2026-09-07T00:02:00Z",
        streaming: false,
      },
      {
        id: MessageId.makeUnsafe("second-answer"),
        role: "assistant" as const,
        turnId: newTurn,
        text: "Working",
        createdAt: "2026-09-07T00:02:01Z",
        streaming: true,
      },
    ];
    const oldWork = Array.from({ length: 79 }, (_, index) => ({
      id: `old-tool-${index}`,
      turnId: oldTurn,
      sequence: 200 + index,
      createdAt: "2026-09-07T00:03:00Z",
      tone: "tool" as const,
      label: "Earlier tool",
    }));
    const entries = deriveTimelineEntries(
      messages,
      [],
      [
        ...oldWork,
        {
          id: "new-tool",
          turnId: newTurn,
          sequence: 100,
          createdAt: "2026-09-07T00:02:02Z",
          tone: "tool",
          label: "Current tool",
        },
        { id: "legacy", createdAt: "2026-09-07T00:02:03Z", tone: "info", label: "Legacy status" },
      ],
    );
    const boundary = entries.findIndex((entry) => entry.id === "second-user");
    expect(entries.slice(0, boundary).filter((entry) => entry.kind === "work")).toHaveLength(79);
    expect(
      entries
        .slice(boundary)
        .filter((entry) => entry.kind === "work")
        .map((entry) => entry.id),
    ).toEqual(["new-tool", "legacy"]);
    expect(
      entries
        .filter((entry) => entry.kind === "work" && entry.entry.turnId === oldTurn)
        .map((entry) => entry.createdAt),
    ).toEqual(oldWork.map((entry) => entry.createdAt));
  });

  it("groups each answer and its tools under the request whose turn produced them", () => {
    // Shape of a live thread: the 2nd and 3rd requests were sent (and queued)
    // while the previous turn was still running.
    const turn1 = TurnId.makeUnsafe("turn-1");
    const turn2 = TurnId.makeUnsafe("turn-2");
    const turn3 = TurnId.makeUnsafe("turn-3");
    const entries = deriveTimelineEntries(
      [
        message("request-1", "user", turn1, "02.121"),
        message("request-2", "user", turn2, "11.783"),
        message("answer-1", "assistant", turn1, "16.419"),
        message("request-3", "user", turn3, "23.512"),
        message("answer-2", "assistant", turn2, "25.685"),
        message("answer-3", "assistant", turn3, "33.462"),
      ],
      [],
      [
        tool("tool-1a", turn1, "05.000", 10),
        tool("tool-1b", turn1, "12.000", 20),
        tool("tool-2a", turn2, "18.000", 30),
        tool("tool-2b", turn2, "24.000", 40),
        tool("tool-3", turn3, "28.000", 50),
      ],
    );

    expect(entries.map((entry) => entry.id)).toEqual([
      "request-1",
      "tool-1a",
      "tool-1b",
      "answer-1",
      "request-2",
      "tool-2a",
      "tool-2b",
      "answer-2",
      "request-3",
      "tool-3",
      "answer-3",
    ]);
  });

  it("keeps the running turn above a queued request that has not started yet", () => {
    const runningTurn = TurnId.makeUnsafe("running-turn");
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.makeUnsafe("request"),
          role: "user",
          text: "Run the slow task",
          turnId: runningTurn,
          createdAt: "2026-10-09T19:49:00.000Z",
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("queued-request"),
          role: "user",
          text: "Then summarize",
          dispatchMode: "queue",
          startsNewTurn: true,
          turnId: null,
          createdAt: "2026-10-09T19:49:05.000Z",
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("running-answer"),
          role: "assistant",
          text: "Still working",
          turnId: runningTurn,
          createdAt: "2026-10-09T19:49:08.000Z",
          streaming: true,
        },
      ],
      [],
      [
        {
          id: "late-running-tool",
          turnId: runningTurn,
          sequence: 7,
          createdAt: "2026-10-09T19:49:06.000Z",
          tone: "tool",
          label: "sleep 15",
        },
      ],
    );

    expect(entries.map((entry) => entry.id)).toEqual([
      "request",
      "late-running-tool",
      "running-answer",
      "queued-request",
    ]);
  });

  it("shows a queued goal command only when its turn starts, in the execution position", () => {
    const runningTurn = TurnId.makeUnsafe("running-turn");
    const goalTurn = TurnId.makeUnsafe("goal-turn");
    const goalMessage = (turnId: TurnId | null): ChatMessage => ({
      id: MessageId.makeUnsafe("queued-goal"),
      role: "user",
      text: "/goal inspect the repository",
      dispatchMode: "queue",
      startsNewTurn: true,
      turnId,
      createdAt: "2026-10-09T19:49:05.000Z",
      streaming: false,
    });
    const originalRequest: ChatMessage = {
      id: MessageId.makeUnsafe("original-request"),
      role: "user",
      text: "Explain the repository",
      turnId: runningTurn,
      createdAt: "2026-10-09T19:49:00.000Z",
      streaming: false,
    };
    const originalAnswer: ChatMessage = {
      id: MessageId.makeUnsafe("original-answer"),
      role: "assistant",
      text: "Original answer",
      turnId: runningTurn,
      createdAt: "2026-10-09T19:49:08.000Z",
      streaming: false,
    };
    const goalAnswer: ChatMessage = {
      id: MessageId.makeUnsafe("goal-answer"),
      role: "assistant",
      text: "Goal answer",
      turnId: goalTurn,
      createdAt: "2026-10-09T19:49:12.000Z",
      streaming: false,
    };

    expect(
      deriveTimelineEntries([originalRequest, goalMessage(null), originalAnswer], [], []).map(
        (entry) => entry.id,
      ),
    ).toEqual(["original-request", "original-answer"]);

    expect(
      deriveTimelineEntries(
        [originalRequest, goalMessage(goalTurn), originalAnswer, goalAnswer],
        [],
        [],
      ).map((entry) => entry.id),
    ).toEqual(["original-request", "original-answer", "queued-goal", "goal-answer"]);
  });

  it("orders server-created rows by time so a late checkpoint cannot lift the final answer", () => {
    const turnId = TurnId.makeUnsafe("question-turn");
    // Provider rows carry provider runtime sequences; the server-created row
    // carries its orchestration event sequence, a different (here lower) counter.
    const activities = [
      makeActivity({
        id: "question",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        turnId,
        sequence: 900,
        createdAt: "2026-10-09T20:45:10.000Z",
        payload: {
          requestId: "req-1",
          questions: [{ id: "pick", header: "Pick", question: "Which one?", options: [] }],
        },
      }),
      makeActivity({
        id: "answer",
        kind: "user-input.resolved",
        summary: "User input submitted",
        tone: "info",
        turnId,
        sequence: 905,
        createdAt: "2026-10-09T20:45:11.000Z",
        payload: { requestId: "req-1", answers: { pick: "First" } },
      }),
      makeActivity({
        id: "tool",
        kind: "tool.completed",
        summary: "Ran command",
        tone: "tool",
        turnId,
        sequence: 910,
        createdAt: "2026-10-09T20:45:12.000Z",
        payload: { itemType: "command_execution", detail: "ls" },
      }),
      makeActivity({
        id: "baseline-skipped",
        kind: "checkpoint.baseline.skipped",
        summary: "Checkpoint skipped",
        tone: "info",
        turnId,
        sequence: 120,
        sequenceSource: "orchestration",
        createdAt: "2026-10-09T20:45:37.000Z",
        payload: {},
      }),
    ];
    const workEntries = deriveWorkLogEntries(activities, turnId);
    expect(workEntries.find((entry) => entry.id === "baseline-skipped")?.sequence).toBeUndefined();
    expect(workEntries.find((entry) => entry.id === "tool")?.sequence).toBe(910);

    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.makeUnsafe("request"),
          role: "user",
          text: "Ask me first",
          turnId,
          createdAt: "2026-10-09T20:45:00.000Z",
          streaming: false,
        },
        {
          id: MessageId.makeUnsafe("final-answer"),
          role: "assistant",
          text: "Done",
          turnId,
          createdAt: "2026-10-09T20:45:30.000Z",
          streaming: false,
        },
      ],
      [],
      workEntries,
    );
    expect(entries.map((entry) => entry.id)).toEqual(["request", "answer", "tool", "final-answer"]);
  });

  it("keeps timestamp ties in message, proposed-plan, then work order", () => {
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.makeUnsafe("message-same-time"),
          role: "assistant",
          text: "same time",
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
      ],
      [
        {
          id: "plan:thread-1:turn:turn-same-time",
          turnId: TurnId.makeUnsafe("turn-same-time"),
          planMarkdown: "# Same time",
          implementedAt: null,
          implementationThreadId: null,
          createdAt: "2026-02-23T00:00:01.000Z",
          updatedAt: "2026-02-23T00:00:01.000Z",
        },
      ],
      [
        {
          id: "work-same-time",
          createdAt: "2026-02-23T00:00:01.000Z",
          label: "Ran command",
          tone: "tool",
        },
      ],
    );

    expect(entries.map((entry) => entry.kind)).toEqual(["message", "proposed-plan", "work"]);
  });

  it("hides tagged plan markdown from the assistant row when a proposed plan exists", () => {
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.makeUnsafe("message-plan"),
          role: "assistant",
          text: "Here is the plan:\n<proposed_plan>\n# Ship it\n\n- step\n</proposed_plan>",
          turnId: TurnId.makeUnsafe("turn-plan"),
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
      ],
      [
        {
          id: "plan:thread-1:turn:turn-plan",
          turnId: TurnId.makeUnsafe("turn-plan"),
          planMarkdown: "# Ship it\n\n- step",
          implementedAt: null,
          implementationThreadId: null,
          createdAt: "2026-02-23T00:00:02.000Z",
          updatedAt: "2026-02-23T00:00:02.000Z",
        },
      ],
      [],
    );

    expect(entries[0]).toMatchObject({
      kind: "message",
      message: {
        text: "Here is the plan:",
      },
    });
    expect(entries[1]).toMatchObject({
      kind: "proposed-plan",
    });
  });

  it("omits empty assistant rows that only contain a captured proposed plan block", () => {
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.makeUnsafe("message-plan-only"),
          role: "assistant",
          text: "<proposed_plan>\n# Ship it\n\n- step\n</proposed_plan>",
          turnId: TurnId.makeUnsafe("turn-plan-only"),
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
      ],
      [
        {
          id: "plan:thread-1:turn:turn-plan-only",
          turnId: TurnId.makeUnsafe("turn-plan-only"),
          planMarkdown: "# Ship it\n\n- step",
          implementedAt: null,
          implementationThreadId: null,
          createdAt: "2026-02-23T00:00:02.000Z",
          updatedAt: "2026-02-23T00:00:02.000Z",
        },
      ],
      [],
    );

    expect(entries.map((entry) => entry.kind)).toEqual(["proposed-plan"]);
  });

  it("splits completed assistant messages with interleaved text segments into per-segment rows", () => {
    const messageId = MessageId.makeUnsafe("assistant-segmented");
    const entries = deriveTimelineEntries(
      [
        {
          id: messageId,
          role: "assistant",
          text: "Plan: scan files.Found the largest test file: ClaudeAdapter.test.ts (~357KB).",
          textSegments: [
            {
              sequence: 10,
              startedAt: "2026-02-23T00:00:01.000Z",
              endedAt: "2026-02-23T00:00:03.000Z",
              text: "Plan: scan files.",
            },
            {
              startedAt: "2026-02-23T00:00:01.000Z",
              endedAt: "2026-02-23T00:00:25.000Z",
              sequence: 30,
              text: "Found the largest test file: ClaudeAdapter.test.ts (~357KB).",
            },
          ],
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
      ],
      [],
      [
        {
          id: "work-fd",
          createdAt: "2026-02-23T00:00:01.000Z",
          sequence: 20,
          label: "fd",
          tone: "tool",
        },
        {
          id: "work-wc",
          createdAt: "2026-02-23T00:00:01.000Z",
          sequence: 40,
          label: "wc",
          tone: "tool",
        },
      ],
    );

    // The whole-message row is replaced by one row per segment, each anchored
    // at its own start time, and the tool rows interleave between them exactly
    // like the CLI execution order.
    expect(entries.map((entry) => entry.kind)).toEqual([
      "message-segment",
      "work",
      "message-segment",
      "work",
    ]);
    expect(entries[0]).toMatchObject({
      kind: "message-segment",
      segmentIndex: 0,
      createdAt: "2026-02-23T00:00:01.000Z",
      message: { id: messageId },
    });
    expect(entries[2]).toMatchObject({
      kind: "message-segment",
      segmentIndex: 1,
      createdAt: "2026-02-23T00:00:01.000Z",
      message: { id: messageId },
    });
  });

  it.each([true, false])(
    "renders tokenized CJK Markdown as one document (streaming=%s)",
    (streaming) => {
      const text = "知道。\n\n- 前端 Web 项目：`/project/web`\n- `erp-code` 通常指 C# ERP 项目。";
      const message: ChatMessage = {
        id: MessageId.makeUnsafe("assistant-cjk"),
        role: "assistant",
        text,
        createdAt: "2026-02-23T00:00:01.000Z",
        streaming,
        textSegments: Array.from(text, (text, index) => ({
          sequence: index + 1,
          startedAt: "2026-02-23T00:00:01.000Z",
          endedAt: "2026-02-23T00:00:01.000Z",
          text,
        })),
      };
      // The same shape arrives from both a live detail update and a reopened snapshot.
      for (const incoming of [message, JSON.parse(JSON.stringify(message)) as ChatMessage]) {
        expect(deriveTimelineEntries([incoming], [], [])).toEqual([
          { id: message.id, kind: "message", createdAt: message.createdAt, message: incoming },
        ]);
      }
      expect(message.textSegments).toHaveLength(Array.from(text).length);
    },
  );

  it("coalesces token runs while preserving warning boundaries and other messages", () => {
    const message: ChatMessage = {
      id: MessageId.makeUnsafe("assistant-cjk-warning"),
      role: "assistant",
      text: "前端`web`后端`erp`",
      createdAt: "2026-02-23T00:00:01.000Z",
      streaming: false,
      textSegments: ["前端", "`web`", "后端", "`erp`"].map((text, index) => ({
        sequence: (index + 1) * 10,
        startedAt: "2026-02-23T00:00:01.000Z",
        endedAt: "2026-02-23T00:00:01.000Z",
        text,
      })),
    };
    const other: ChatMessage = {
      id: MessageId.makeUnsafe("assistant-other"),
      role: "assistant",
      text: message.text,
      streaming: false,
      createdAt: "2026-02-23T00:00:02.000Z",
    };
    const entries = deriveTimelineEntries(
      [message, other],
      [],
      [
        {
          id: "warning",
          createdAt: message.createdAt,
          sequence: 25,
          tone: "info",
          label: "Check workspace",
        },
      ],
    );
    expect(entries.map((entry) => entry.kind)).toEqual([
      "message-segment",
      "work",
      "message-segment",
      "message",
    ]);
    const segments = entries.filter((entry) => entry.kind === "message-segment");
    expect(segments.map((entry) => entry.message.textSegments?.[entry.segmentIndex]?.text)).toEqual(
      ["前端`web`", "后端`erp`"],
    );
    expect(message.textSegments).toHaveLength(4);
  });

  it("reuses coalesced history during live appends and invalidates changed boundaries", () => {
    const createdAt = "2026-02-23T00:00:01.000Z";
    const history: ChatMessage = {
      id: MessageId.makeUnsafe("assistant-history"),
      role: "assistant",
      text: "before tool after tool",
      createdAt,
      streaming: false,
      textSegments: ["before ", "tool", " after ", "tool"].map((text, index) => ({
        sequence: (index + 1) * 10,
        startedAt: createdAt,
        endedAt: createdAt,
        text,
      })),
    };
    const work = {
      id: "tool",
      createdAt,
      sequence: 25,
      tone: "tool" as const,
      label: "Read file",
    };
    const originalRows = deriveTimelineEntries([history], [], [work]);
    const original = originalRows.find((entry) => entry.kind === "message-segment");
    expect(original?.message.textSegments?.map((segment) => segment.text)).toEqual([
      "before tool",
      " after tool",
    ]);
    const live: ChatMessage = {
      id: MessageId.makeUnsafe("assistant-live"),
      role: "assistant",
      text: "new output",
      createdAt: "2026-02-23T00:00:02.000Z",
      streaming: true,
    };
    for (const text of ["new output", "new output continues"]) {
      const rows = deriveTimelineEntries([history, { ...live, text }], [], [work]);
      const segments = rows.filter((entry) => entry.kind === "message-segment");
      expect(segments).toHaveLength(2);
      for (const segment of segments) expect(segment.message).toBe(original?.message);
    }
    const changedRows = deriveTimelineEntries(
      [history, live],
      [],
      [work, { ...work, id: "earlier-warning", sequence: 15, tone: "info", label: "Warning" }],
    );
    const changed = changedRows.find((entry) => entry.kind === "message-segment");
    expect(changed?.message).not.toBe(original?.message);
    expect(changed?.message.textSegments?.map((segment) => segment.text)).toEqual([
      "before ",
      "tool",
      " after tool",
    ]);
  });
});

describe("deriveWorkLogEntries context window handling", () => {
  it("excludes context window updates from the work log", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "context-1",
          turnId: "turn-1",
          kind: "context-window.updated",
          summary: "Context window updated",
          tone: "info",
        }),
        makeActivity({
          id: "context-2",
          turnId: "turn-1",
          kind: "context-window.configured",
          summary: "Context window configured",
          tone: "info",
        }),
        makeActivity({
          id: "tool-1",
          turnId: "turn-1",
          kind: "tool.completed",
          summary: "Ran command",
          tone: "tool",
        }),
      ],
      TurnId.makeUnsafe("turn-1"),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe("Ran command");
  });

  it.each(["pull-request.auto-fix.paused", "pull-request.auto-fix.stopped"])(
    "keeps thread-level %s notices in a turn-filtered transcript",
    (kind) => {
      const entries = deriveWorkLogEntries(
        [makeActivity({ id: kind, kind, summary: "Auto-fix CI needs attention" })],
        TurnId.makeUnsafe("visible-turn"),
        { visibleTurnIds: new Set([TurnId.makeUnsafe("visible-turn")]) },
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]?.label).toBe("Auto-fix CI needs attention");
    },
  );
  it("keeps thread-level compaction progress entries visible without a turn id", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "compaction-progress-1",
          kind: "context-compaction",
          summary: "Compacting context",
          tone: "info",
        }),
      ],
      TurnId.makeUnsafe("turn-1"),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe("Compacting context");
  });

  it.each(["Compacting context", "Compacting conversation..."])(
    "collapses a %s progress row into its terminal row",
    (summary) => {
      const entries = deriveWorkLogEntries(
        [
          makeActivity({
            id: "compaction-progress-1",
            createdAt: "2026-02-23T00:00:00.000Z",
            kind: "context-compaction",
            summary,
            tone: "info",
          }),
          makeActivity({
            id: "compaction-completed-1",
            createdAt: "2026-02-23T00:00:01.000Z",
            kind: "context-compaction",
            summary: "Context compacted",
            tone: "info",
          }),
        ],
        TurnId.makeUnsafe("turn-1"),
      );

      expect(entries).toHaveLength(1);
      expect(entries[0]?.label).toBe("Context compacted");
      expect(entries[0]?.id).toBe("compaction-progress-1");
      expect(entries[0]?.createdAt).toBe("2026-02-23T00:00:00.000Z");
    },
  );

  it("collapses same-timestamp compaction rows regardless of event id order", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "a-compaction-completed",
          createdAt: "2026-02-23T00:00:00.000Z",
          kind: "context-compaction",
          summary: "Context compacted",
          tone: "info",
        }),
        makeActivity({
          id: "b-compaction-progress",
          createdAt: "2026-02-23T00:00:00.000Z",
          kind: "context-compaction",
          summary: "Compacting context",
          tone: "info",
        }),
      ],
      TurnId.makeUnsafe("turn-1"),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe("Context compacted");
  });

  it("does not merge a new compaction progress row into an earlier terminal row", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "compaction-completed-1",
          createdAt: "2026-02-23T00:00:00.000Z",
          kind: "context-compaction",
          summary: "Context compacted",
          tone: "info",
        }),
        makeActivity({
          id: "compaction-progress-2",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "context-compaction",
          summary: "Compacting conversation...",
          tone: "info",
        }),
      ],
      TurnId.makeUnsafe("turn-1"),
    );

    expect(entries).toHaveLength(2);
    expect(entries[0]?.label).toBe("Context compacted");
    expect(entries[1]?.label).toBe("Compacting conversation...");
  });
});

describe("deriveWorkLogEntries Codex find regression", () => {
  it("humanizes Codex find commands from real DB payload (regression)", () => {
    const command =
      "/bin/zsh -lc \"find apps packages -maxdepth 2 -name package.json -print -exec sed -n '1,120p' {} \\\\;\"";
    const action =
      "find apps packages -maxdepth 2 -name package.json -print -exec sed -n '1,120p' '{}' \";\"";
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "6631825b-af15-4f7e-bb9a-891dcb98fd2a",
          kind: "tool.completed",
          summary: "Ran command",
          payload: {
            itemType: "command_execution",
            status: "completed",
            title: "Ran command",
            detail: command,
            data: {
              item: {
                type: "commandExecution",
                id: "call_UmQKQmLCCrj9PF82rupLIFDO",
                command,
                status: "completed",
                commandActions: [
                  { type: "search", command: action, query: "package.json", path: "apps" },
                ],
              },
            },
          },
        }),
      ],
      undefined,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      toolTitle: "Searched",
      command: action,
      preview: "for package.json in apps",
      itemType: "command_execution",
      toolCallId: "call_UmQKQmLCCrj9PF82rupLIFDO",
    });
  });
});

describe("deriveTimelineEntries coordinator check-in suppression", () => {
  const checkinTurnId = TurnId.makeUnsafe("turn-checkin-1");
  const ordinaryTurnId = TurnId.makeUnsafe("turn-ordinary-1");
  const messages: ChatMessage[] = [
    {
      id: MessageId.makeUnsafe("human-1"),
      role: "user",
      text: "Keep an eye on the workers",
      createdAt: "2026-09-20T00:00:00Z",
      streaming: false,
    },
    {
      id: MessageId.makeUnsafe("checkin-prompt"),
      role: "user",
      text: "Automation: Hourly heartbeat",
      dispatchOrigin: "automation",
      turnId: checkinTurnId,
      createdAt: "2026-09-20T01:00:00Z",
      streaming: false,
    },
    {
      id: MessageId.makeUnsafe("checkin-reply"),
      role: "assistant",
      text: "SILENT",
      turnId: checkinTurnId,
      createdAt: "2026-09-20T01:00:30Z",
      streaming: false,
    },
    {
      id: MessageId.makeUnsafe("ordinary-reply"),
      role: "assistant",
      text: "On it",
      turnId: ordinaryTurnId,
      createdAt: "2026-09-20T02:00:00Z",
      streaming: false,
    },
  ];
  const checkinTool = {
    id: "checkin-tool",
    turnId: checkinTurnId,
    createdAt: "2026-09-20T01:00:10Z",
    tone: "tool" as const,
    label: "Read inbox",
  };
  const ordinaryTool = {
    id: "ordinary-tool",
    turnId: ordinaryTurnId,
    createdAt: "2026-09-20T02:00:10Z",
    tone: "tool" as const,
    label: "Listed workers",
  };
  const checkinPlan = {
    id: "checkin-plan",
    turnId: checkinTurnId,
    planMarkdown: "# Check-in plan",
    implementedAt: null,
    implementationThreadId: null,
    createdAt: "2026-09-20T01:00:20Z",
    updatedAt: "2026-09-20T01:00:20Z",
  };

  it("hides the whole silent check-in turn — prompt, reply, work and plan rows", () => {
    const entries = deriveTimelineEntries(messages, [checkinPlan], [checkinTool, ordinaryTool], {
      suppressCoordinatorCheckins: true,
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      "human-1",
      "ordinary-reply",
      "ordinary-tool",
    ]);
  });

  it("keeps a non-silent check-in reply as a bare coordinator message", () => {
    const withReport: ChatMessage[] = messages.map((message) =>
      message.id === MessageId.makeUnsafe("checkin-reply")
        ? { ...message, text: "Worker beta failed — needs a look." }
        : message,
    );
    const entries = deriveTimelineEntries(withReport, [checkinPlan], [checkinTool], {
      suppressCoordinatorCheckins: true,
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      "human-1",
      "checkin-reply",
      "ordinary-reply",
    ]);
  });

  it("keeps a failed check-in's failure row while hiding its other work", () => {
    const checkinFailure = {
      id: `turn-failure:${checkinTurnId}`,
      turnId: checkinTurnId,
      createdAt: "2026-09-20T01:00:40Z",
      tone: "error" as const,
      label: "Turn failed",
      turnFailure: { cause: "Provider crashed", message: "The task was interrupted." },
    };
    const entries = deriveTimelineEntries(messages, [], [checkinTool, checkinFailure], {
      suppressCoordinatorCheckins: true,
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      "human-1",
      `turn-failure:${checkinTurnId}`,
      "ordinary-reply",
    ]);
  });

  it("treats a usage-limit resume as ordinary work: only its prompt stays hidden", () => {
    const resumeTurnId = TurnId.makeUnsafe("turn-resume-1");
    const resumed: ChatMessage[] = [
      messages[0]!,
      {
        id: MessageId.makeUnsafe("usage-limit:recovery-1"),
        role: "user",
        text: "I hit my usage limit while you were working, but it has reset now.",
        dispatchOrigin: "automation",
        turnId: resumeTurnId,
        createdAt: "2026-09-20T01:00:00Z",
        streaming: false,
      },
      {
        id: MessageId.makeUnsafe("resume-reply"),
        role: "assistant",
        text: "Picked the migration back up.",
        turnId: resumeTurnId,
        createdAt: "2026-09-20T01:00:30Z",
        streaming: false,
      },
    ];
    const resumeTool = { ...checkinTool, id: "resume-tool", turnId: resumeTurnId };
    const entries = deriveTimelineEntries(resumed, [], [resumeTool], {
      suppressCoordinatorCheckins: true,
    });
    expect(entries.map((entry) => entry.id)).toEqual(["human-1", "resume-tool", "resume-reply"]);
  });

  it("leaves every row alone without the suppression option", () => {
    const entries = deriveTimelineEntries(messages, [checkinPlan], [checkinTool]);
    expect(new Set(entries.map((entry) => entry.id))).toEqual(
      new Set([
        "human-1",
        "checkin-prompt",
        "checkin-reply",
        "checkin-tool",
        "checkin-plan",
        "ordinary-reply",
      ]),
    );
  });
});

function acpCommandToolPayload(status: string) {
  return {
    itemType: "command_execution",
    title: "Command",
    status,
    data: { toolCallId: "acp-call", command: "rm -rf build" },
  };
}

describe("Mates reports in the work log", () => {
  it("draws nothing for a hand-off's report, while its hand-off line stays", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "mates:delegation:d1:from",
          kind: "mates.delegation",
          summary: "Calc is on it",
          tone: "info",
          payload: { delegationId: "d1" },
        }),
        makeActivity({
          id: "mates:report:r1",
          kind: "mates.report",
          summary: "Calc replied",
          tone: "info",
          payload: { delegationIds: ["d1"] },
          turnId: "turn-1",
        }),
      ],
      undefined,
    );
    expect(entries.map((entry) => entry.matesNotice?.kind)).toEqual(["mates.delegation"]);
  });
});
