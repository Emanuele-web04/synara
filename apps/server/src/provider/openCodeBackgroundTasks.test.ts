import { describe, expect, it } from "vitest";

import {
  detectOpenCodeBackgroundShell,
  detectOpenCodeBackgroundShellFromToolResult,
  detectOpenCodeBackgroundTaskSettlement,
  detectOpenCodeBackgroundTaskStart,
  detectOpenCodeBackgroundTaskStartFromToolResult,
  type OpenCodeToolPart,
} from "./openCodeBackgroundTasks.ts";

function makeToolPart(input: {
  readonly tool: string;
  readonly status?: string;
  readonly output?: string;
  readonly metadata?: Record<string, unknown>;
  readonly partMetadata?: Record<string, unknown>;
  readonly title?: string;
  readonly toolInput?: Record<string, unknown>;
}): OpenCodeToolPart {
  return {
    id: "part-1",
    messageID: "message-1",
    sessionID: "opencode-session-1",
    type: "tool",
    tool: input.tool,
    callID: "call-1",
    ...(input.partMetadata ? { metadata: input.partMetadata } : {}),
    state: {
      status: input.status ?? "completed",
      output: input.output ?? "",
      title: input.title,
      input: input.toolInput ?? {},
      metadata: input.metadata,
      time: { start: 1, end: 2 },
    },
  } as unknown as OpenCodeToolPart;
}

describe("detectOpenCodeBackgroundTaskStart", () => {
  it("detects a native background task tool call", () => {
    const part = makeToolPart({
      tool: "task",
      metadata: {
        parentSessionId: "opencode-session-1",
        sessionId: "child-session-1",
        model: "openai/gpt-5.4",
        background: true,
        jobId: "child-session-1",
      },
      title: "Explore the codebase",
      toolInput: {
        description: "Explore the codebase",
        prompt: "Find where sessions are stored",
        subagent_type: "explore",
      },
      output:
        '<task id="child-session-1" state="running"><summary>Background task started</summary></task>',
    });

    expect(detectOpenCodeBackgroundTaskStart(part)).toEqual({
      taskId: "child-session-1",
      childSessionId: "child-session-1",
      description: "Explore the codebase",
      subagentType: "explore",
      source: "native-task",
    });
  });

  it("still detects the native 'updated' result for the same running task", () => {
    const part = makeToolPart({
      tool: "Task",
      metadata: { sessionId: "child-session-1", background: true, jobId: "child-session-1" },
      toolInput: { description: "Check on it" },
      output:
        '<task id="child-session-1" state="running"><summary>Background task updated</summary></task>',
    });

    expect(detectOpenCodeBackgroundTaskStart(part)).toMatchObject({
      taskId: "child-session-1",
      childSessionId: "child-session-1",
      source: "native-task",
    });
  });

  it("ignores a task tool call that is not backgrounded", () => {
    const part = makeToolPart({
      tool: "task",
      metadata: { sessionId: "child-session-1", background: false },
      toolInput: { description: "foreground" },
    });
    expect(detectOpenCodeBackgroundTaskStart(part)).toBeNull();
  });

  it("announces a background task from a part that is still running", () => {
    // The launcher returns while the child keeps working, so the live part is
    // already the background hand-off; waiting for its terminal state would
    // keep the task invisible for as long as it runs.
    const part = makeToolPart({
      tool: "task",
      status: "running",
      metadata: { sessionId: "child-session-1", background: true },
    });
    expect(detectOpenCodeBackgroundTaskStart(part)).toMatchObject({
      taskId: "child-session-1",
      childSessionId: "child-session-1",
    });
  });

  it("detects a delegate plugin background start", () => {
    const part = makeToolPart({
      tool: "delegate",
      output: "Delegation started: delegation-abc-123",
      toolInput: {
        agent: "researcher",
        prompt: "Summarize the release notes\nInclude breaking changes",
      },
    });

    expect(detectOpenCodeBackgroundTaskStart(part)).toEqual({
      taskId: "delegation-abc-123",
      childSessionId: null,
      description: "Summarize the release notes",
      subagentType: "researcher",
      source: "delegate-plugin",
    });
  });
});

describe("detectOpenCodeBackgroundTaskSettlement", () => {
  it("detects a native completed settlement", () => {
    expect(
      detectOpenCodeBackgroundTaskSettlement(
        '<task id="child-session-1" state="completed"><summary>Background task completed: Explore the codebase</summary><task_result>done</task_result></task>',
      ),
    ).toEqual({
      taskId: "child-session-1",
      status: "completed",
      summary: "Background task completed: Explore the codebase",
    });
  });

  it("detects a native error settlement", () => {
    expect(
      detectOpenCodeBackgroundTaskSettlement(
        '<task id="child-session-1" state="error"><summary>Background task failed</summary><task_error>boom</task_error></task>',
      ),
    ).toEqual({
      taskId: "child-session-1",
      status: "failed",
      summary: "Background task failed",
    });
  });

  it("detects a plugin task-notification as completed", () => {
    expect(
      detectOpenCodeBackgroundTaskSettlement(
        "<task-notification>Delegation id: delegation-abc-123 completed successfully.</task-notification>",
      ),
    ).toEqual({
      taskId: "delegation-abc-123",
      status: "completed",
      summary: undefined,
    });
  });

  it("detects a plugin task-notification as failed", () => {
    expect(
      detectOpenCodeBackgroundTaskSettlement(
        "<task-notification>delegation_id=delegation-abc-123 failed with an error.</task-notification>",
      ),
    ).toEqual({
      taskId: "delegation-abc-123",
      status: "failed",
      summary: undefined,
    });
  });

  it("returns null for unrelated text", () => {
    expect(detectOpenCodeBackgroundTaskSettlement("The agent finished its work.")).toBeNull();
    expect(detectOpenCodeBackgroundTaskSettlement("<task>no attributes</task>")).toBeNull();
  });
});

describe("detectOpenCodeBackgroundTaskStartFromToolResult", () => {
  it("reads a background subagent from the structured tool result", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        tool: "task",
        input: { description: "Explore the codebase", subagent_type: "explore" },
        structured: { sessionID: "child-session-1", status: "running", background: true },
      }),
    ).toEqual({
      taskId: "child-session-1",
      childSessionId: "child-session-1",
      description: "Explore the codebase",
      subagentType: "explore",
      source: "native-task",
    });
  });

  it("reads a background subagent the result reports only as an open task tag", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        tool: "subagent",
        outputText:
          '<task id="child-session-2" state="running"><summary>Background task started</summary></task>',
      }),
    ).toMatchObject({ taskId: "child-session-2", childSessionId: null });
  });

  it("ignores a foreground subagent whose result already completed", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        tool: "task",
        structured: { sessionID: "child-session-3", status: "completed" },
        outputText: '<task id="child-session-3" state="completed"><summary>Done</summary></task>',
      }),
    ).toBeNull();
  });

  it("keeps the plugin delegation id", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        tool: "delegate",
        input: { prompt: "Inspect the changelog\nand report" },
        outputText: "Delegation started: delegation-abc-123",
      }),
    ).toMatchObject({ taskId: "delegation-abc-123", source: "delegate-plugin" });
  });
});

describe("detectOpenCodeBackgroundTaskStart on live parts", () => {
  it("does not treat a foreground subagent's running part as background work", () => {
    const part = makeToolPart({
      tool: "task",
      status: "running",
      metadata: { sessionId: "child-session-foreground" },
      toolInput: { description: "Read one file" },
    });
    expect(detectOpenCodeBackgroundTaskStart(part)).toBeNull();
  });
});

describe("detectOpenCodeBackgroundTaskStartFromToolResult without its launching call", () => {
  it("reads an open task tag when no tool name is known", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        outputText:
          '<task id="child-session-4" state="running"><summary>Background task started</summary></task>',
      }),
    ).toMatchObject({ taskId: "child-session-4", childSessionId: null });
  });

  it("reads the delegate plugin's launch line when no tool name is known", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        outputText: "Delegation started: delegation-abc-123",
      }),
    ).toMatchObject({ taskId: "delegation-abc-123", source: "delegate-plugin" });
  });

  it("does not invent a task from a structured result alone", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        structured: { sessionID: "child-session-5", status: "running" },
      }),
    ).toBeNull();
  });
});

describe("detectOpenCodeBackgroundTaskStartFromToolResult marker strictness", () => {
  it("ignores a marker quoted inside a tool's prose", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        outputText:
          "grep hit in docs/plugins.md:\nDelegation started: job_abc123\n-- 3 files scanned",
      }),
    ).toBeNull();
  });

  it("ignores a task tag that appears inside source code on a line with more text", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        outputText: 'export const example = `<task id="ses_9" state="running">`;',
      }),
    ).toBeNull();
  });

  it("ignores a marker line in an over-long result", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        outputText: `${"x".repeat(5_000)}\n<task id="ses_10" state="running">`,
      }),
    ).toBeNull();
  });

  it("still reads a result that is only the task tag", () => {
    expect(
      detectOpenCodeBackgroundTaskStartFromToolResult({
        outputText:
          '<task id="ses_11" state="running"><summary>Background task started</summary><task_result></task_result></task>',
      }),
    ).toEqual({
      taskId: "ses_11",
      childSessionId: null,
      description: undefined,
      subagentType: undefined,
      source: "native-task",
    });
  });

  it("does not claim an unverified tag id as the child session", () => {
    const start = detectOpenCodeBackgroundTaskStartFromToolResult({
      tool: "task",
      outputText:
        '<task id="ses_12" state="running"><summary>Background task started</summary></task>',
    });
    expect(start).toMatchObject({ taskId: "ses_12", childSessionId: null });
  });
});

describe("detectOpenCodeBackgroundShell", () => {
  it("reads the background shell id and command from a completed bash part", () => {
    const part = makeToolPart({
      tool: "bash",
      metadata: {
        status: "running",
        truncated: false,
        shellID: "sh_2657b4596001YwXxiIu78WXtfi",
      },
      toolInput: {
        background: true,
        command: "scripts/release.sh",
        workdir: "/repo/payments-v2",
      },
      output:
        "Command moved to the background (shell ID: sh_2657b4596001YwXxiIu78WXtfi).\n" +
        "PID: 1647233\n" +
        "Output is streaming to: /home/mohamad/.local/share/opencode/shell/abc/sh_1.out",
    });

    expect(detectOpenCodeBackgroundShell(part)).toEqual({
      taskId: "sh_2657b4596001YwXxiIu78WXtfi",
      command: "scripts/release.sh",
    });
  });

  it("does not treat an ordinary foreground bash call as a background shell", () => {
    const part = makeToolPart({
      tool: "bash",
      toolInput: { command: "bun run lint" },
      output: "ok",
    });

    expect(detectOpenCodeBackgroundShell(part)).toBeNull();
  });

  it("does not register a shell that already exited even if background was requested", () => {
    const part = makeToolPart({
      tool: "shell",
      toolInput: { background: true, command: "exit 7" },
      metadata: { shellID: "sh_exited", status: "running", exit: 7 },
      output: "Already exited",
    });
    expect(detectOpenCodeBackgroundShell(part)).toBeNull();
  });

  it("reads the live tool-result shape of the same hand-off", () => {
    expect(
      detectOpenCodeBackgroundShellFromToolResult({
        tool: "bash",
        input: { background: true, command: "scripts/release.sh" },
        structured: { status: "running", shellID: "sh_live" },
        outputText: "Command moved to the background (shell ID: sh_live).\nPID: 42",
      }),
    ).toMatchObject({
      taskId: "sh_live",
      command: "scripts/release.sh",
    });
  });
});
