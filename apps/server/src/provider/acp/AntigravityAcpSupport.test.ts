import type * as Acp from "@agentclientprotocol/sdk";
import { Effect, Exit } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  antigravityUpdateStepsPlan,
  antigravityPlanRequest,
  buildAntigravityAcpSpawnInput,
  chooseAntigravityAcpModel,
  isAntigravityUpdateStepsCall,
  normalizeAntigravityToolCallUpdate,
  presentAntigravityToolCall,
  readAntigravityAcpModels,
  resolveAntigravityAcpAuthMethodId,
  resolveAntigravityAcpModelId,
  withAntigravityToolSummary,
} from "./AntigravityAcpSupport.ts";

const toolUpdate = (update: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: { sessionId: "s1", update },
});

const updateOf = (message: unknown) =>
  (message as { params: { update: Record<string, unknown> } }).params.update;

const exited = (code: number) => ({
  output: `Command exited with code ${code}.\n\nCommand output:\nerror`,
});

const updateStepsCall = (rawInput: Record<string, unknown>) => ({
  toolCallId: "call-9",
  kind: "other",
  title: "update_steps",
  data: { rawInput: { ...rawInput, _toolName: "update_steps" } },
});

describe("Antigravity ACP support", () => {
  it.skipIf(process.platform === "win32")(
    "runs an additional account's chats as if over SSH, so agy stays on its sign-in file",
    () => {
      const additional = buildAntigravityAcpSpawnInput(
        { baseEnvironment: { HOME: "/accounts/work", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true" } },
        "/repo",
      );
      const standard = buildAntigravityAcpSpawnInput({ baseEnvironment: { HOME: "/me" } }, "/repo");
      expect(additional.env?.SSH_CONNECTION).toBeTruthy();
      expect(standard.env?.SSH_CONNECTION).toBeUndefined();
    },
  );

  it("passes guest paths to agy while retaining the WSL cwd for process launch", () => {
    vi.stubGlobal("process", { ...process, platform: "win32" });
    try {
      const cwd = "\\\\wsl.localhost\\Ubuntu\\repos\\primary";
      const spawn = buildAntigravityAcpSpawnInput(undefined, cwd, [
        "\\\\wsl$\\Ubuntu\\repos\\api",
        "\\\\wsl.localhost\\Ubuntu\\repos\\shared package",
      ]);
      expect(spawn.args).toEqual([
        "acp",
        "--add-dir",
        "/repos/api",
        "--add-dir",
        "/repos/shared package",
      ]);
      expect(spawn.cwd).toBe(cwd);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("names MCP calls server__tool using the session's server names", () => {
    const update = updateOf(
      normalizeAntigravityToolCallUpdate(
        toolUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "call-1",
          name: "mcp_probe_notes_connector_read_ideas",
          kind: "other",
          title: "Run mcp_probe_notes_connector_read_ideas",
          rawInput: { toolSummary: "Read saved ideas" },
        }),
        ["synara", "probe_notes", "probe_notes_connector"],
      ),
    );
    expect(update.title).toBe("mcp__probe_notes_connector__read_ideas");
    expect(update.rawInput).toEqual({
      toolSummary: "Read saved ideas",
      _toolName: "mcp__probe_notes_connector__read_ideas",
    });
  });

  it("names lazy call_mcp_tool calls and Synara tools the same way", () => {
    const lazy = updateOf(
      normalizeAntigravityToolCallUpdate(
        toolUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "call-2",
          name: "call_mcp_tool",
          title: "Run call_mcp_tool",
          rawInput: { ServerName: "notion", ToolName: "notion-search", Arguments: {} },
        }),
      ),
    );
    expect(lazy.title).toBe("mcp__notion__notion-search");
    const synara = updateOf(
      normalizeAntigravityToolCallUpdate(
        toolUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-3",
          name: "mcp_synara_computer_click",
          title: "Run mcp_synara_computer_click",
        }),
        ["synara"],
      ),
    );
    expect(synara.rawInput).toEqual({ _toolName: "mcp__synara__computer_click" });
  });

  it("exposes run_command lines and preserves the required initial title on located calls", () => {
    const command = updateOf(
      normalizeAntigravityToolCallUpdate(
        toolUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "call-4",
          name: "run_command",
          kind: "execute",
          title: "ls -la",
          rawInput: { CommandLine: "ls -la", toolSummary: "List files" },
        }),
      ),
    );
    expect(command.title).toBe("ls -la");
    expect(command.rawInput).toMatchObject({ CommandLine: "ls -la", command: "ls -la" });
    const read = updateOf(
      normalizeAntigravityToolCallUpdate(
        toolUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "call-5",
          name: "read_file",
          kind: "read",
          title: "File README.md",
          locations: [{ path: "/repo/README.md" }],
          rawInput: { Path: "/repo/README.md" },
        }),
      ),
    );
    expect(read.title).toBe("File README.md");
    expect(
      updateOf(
        normalizeAntigravityToolCallUpdate(
          toolUpdate({ ...read, sessionUpdate: "tool_call_update" }),
        ),
      ),
    ).not.toHaveProperty("title");
    const chunk = toolUpdate({ sessionUpdate: "agent_message_chunk", content: { text: "hi" } });
    expect(normalizeAntigravityToolCallUpdate(chunk)).toBe(chunk);
  });

  it("recognizes structured read-only requests without trusting display text or shell fragments", () => {
    const call = { toolCallId: "a", title: "exit_plan_mode", kind: "execute" as const };
    for (const command of ["pwd", "ls -la", "git status --short"]) {
      expect(antigravityPlanRequest({ ...call, rawInput: { CommandLine: command } }, false)).toBe(
        "read",
      );
    }
    for (const command of [
      "ls; touch x",
      "pwd > x",
      "git status && git add .",
      "ls\nwhoami",
      "echo hi",
    ]) {
      expect(
        antigravityPlanRequest({ ...call, rawInput: { CommandLine: command } }, true),
      ).toBeUndefined();
    }
    for (const tool of ["synara_context", "synara_create_todo"]) {
      const msg = normalizeAntigravityToolCallUpdate(
        {
          method: "session/request_permission",
          params: {
            toolCall: {
              toolCallId: "b",
              name: "call_mcp_tool",
              rawInput: { ServerName: "synara", ToolName: tool },
            },
          },
        },
        ["synara"],
      ) as { params: Acp.RequestPermissionRequest };
      expect(antigravityPlanRequest(msg.params.toolCall, false)).toBeUndefined();
      expect(antigravityPlanRequest(msg.params.toolCall, true)).toBe(
        tool === "synara_context" ? "gateway" : undefined,
      );
    }
  });

  it("previews a call with its toolSummary only when nothing better exists", () => {
    const base = {
      toolCallId: "call-6",
      title: "mcp__notion__notion-search",
      detail: "mcp__notion__notion-search",
      data: { rawInput: { toolSummary: "Search Notion for app ideas" } },
    };
    expect(withAntigravityToolSummary(base).detail).toBe("Search Notion for app ideas");
    expect(withAntigravityToolSummary({ ...base, detail: "3 results" }).detail).toBe("3 results");
  });

  it("shows a command that exited non-zero as failed, only once it has finished", () => {
    const command = (
      status: "inProgress" | "completed",
      output: unknown,
      toolName = "run_command",
    ) =>
      presentAntigravityToolCall({
        toolCallId: "call-7",
        kind: "execute",
        title: "bun run build",
        status,
        data: {
          rawInput: { CommandLine: "bun run build", _toolName: toolName },
          rawOutput: output,
        },
      }).status;
    expect(command("completed", exited(1))).toBe("failed");
    expect(command("completed", exited(0))).toBe("completed");
    expect(command("completed", { exitCode: 2 })).toBe("failed");
    expect(command("completed", { output: "Command is running in the background" })).toBe(
      "completed",
    );
    expect(command("inProgress", exited(1))).toBe("inProgress");
    expect(command("completed", exited(1), "read_file")).toBe("completed");
  });

  it("titles manage_task by what it does to the background task", () => {
    const manage = (Action: string, status: "inProgress" | "completed" | "failed") =>
      presentAntigravityToolCall({
        toolCallId: "call-8",
        kind: "other",
        title: "manage_task",
        detail: "manage_task",
        status,
        data: { rawInput: { Action, TaskId: "conv/task-1", _toolName: "manage_task" } },
      });
    expect(manage("status", "completed")).toEqual(
      expect.objectContaining({ title: "Checked background task" }),
    );
    expect(manage("status", "completed")).not.toHaveProperty("detail");
    expect(manage("status", "inProgress").title).toBe("Checking background task");
    expect(manage("list", "completed").title).toBe("Listed background tasks");
    expect(manage("KILL", "failed").title).toBe("Stopped background task");
    expect(manage("send_input", "completed").title).toBe("Managed background task");
    expect(manage("constructor", "completed").title).toBe("Managed background task");
    expect(manage("__proto__", "inProgress").title).toBe("Managing background task");
  });

  it("reads agy's update_steps checklist as a plan", () => {
    const call = updateStepsCall({
      steps: [
        { title: "Read the code", status: "done" },
        { title: " Fix the bug ", status: "in_progress" },
        { title: "Run the tests", status: "pending" },
        { title: "Update docs", status: "skipped" },
        { title: "Deploy", status: "failed" },
        { title: "  ", status: "pending" },
        "not a step",
      ],
    });
    expect(isAntigravityUpdateStepsCall(call)).toBe(true);
    expect(antigravityUpdateStepsPlan(call)).toEqual({
      plan: [
        { step: "Read the code", status: "completed" },
        { step: "Fix the bug", status: "inProgress" },
        { step: "Run the tests", status: "pending" },
        { step: "Update docs (skipped)", status: "completed" },
        { step: "Deploy (failed)", status: "completed" },
      ],
    });
    expect(
      antigravityUpdateStepsPlan(
        updateStepsCall({ Steps: [{ Title: "Ship it", Status: "DONE" }] }),
      ),
    ).toEqual({ plan: [{ step: "Ship it", status: "completed" }] });
    expect(antigravityUpdateStepsPlan(updateStepsCall({}))).toBeUndefined();
    expect(antigravityUpdateStepsPlan(updateStepsCall({ steps: [] }))).toBeUndefined();
    expect(
      isAntigravityUpdateStepsCall({ toolCallId: "c", data: { rawInput: { _toolName: "x" } } }),
    ).toBe(false);
  });

  it("reads the session model list and resolves CLI labels to model ids", () => {
    const models = readAntigravityAcpModels({
      sessionId: "s1",
      models: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
          { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        ],
      },
    });
    expect(models.currentModelId).toBe("gemini-4-neon-high");
    expect(resolveAntigravityAcpModelId(models.availableModels, "gemini 4 neon (high)")).toBe(
      "gemini-4-neon-high",
    );
    expect(resolveAntigravityAcpModelId(models.availableModels, "Orchestrator (Neon)")).toBe(
      "gemini-pro-orchestrator-neon",
    );
    expect(resolveAntigravityAcpModelId(models.availableModels, "Gemini 9")).toBeUndefined();
    expect(readAntigravityAcpModels({}).availableModels).toEqual([]);
  });

  it("keeps or defers the thinking level when a selection has none", () => {
    const models = [
      { modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
      { modelId: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    ];
    expect(chooseAntigravityAcpModel(models, "Gemini 3.8 Flash (Low)", undefined)).toEqual({
      kind: "model",
      modelId: "gemini-3.8-flash-low",
    });
    expect(chooseAntigravityAcpModel(models, "Gemini 3.8 Flash", "gemini-3.8-flash-low")).toEqual({
      kind: "model",
      modelId: "gemini-3.8-flash-low",
    });
    expect(chooseAntigravityAcpModel(models, "Gemini 3.8 Flash", "gemini-4-neon-high")).toEqual({
      kind: "base",
      baseName: "Gemini 3.8 Flash",
    });
    expect(chooseAntigravityAcpModel(models, "Gemini 9 Ultra", undefined)).toEqual({
      kind: "unavailable",
    });
  });

  it("resolves a saved Orchestrator selection without substituting another planner", () => {
    const models = [{ modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" }];
    expect(chooseAntigravityAcpModel(models, "Orchestrator (Carbon)", models[0]!.modelId)).toEqual({
      kind: "unavailable",
    });
    expect(chooseAntigravityAcpModel(models, "Orchestrator", undefined)).toEqual({
      kind: "model",
      modelId: "gemini-pro-orchestrator-neon",
    });
  });

  it("authenticates with a Gemini API key and otherwise asks for sign-in", () => {
    const initialize = {
      protocolVersion: 1,
      authMethods: [
        { id: "oauth-personal", name: "Log in with Google" },
        { id: "gemini-api-key", name: "Gemini API key" },
      ],
    } as Acp.InitializeResponse;
    expect(
      Effect.runSync(resolveAntigravityAcpAuthMethodId(initialize, { GEMINI_API_KEY: "key" })),
    ).toBe("gemini-api-key");
    const exit = Effect.runSyncExit(resolveAntigravityAcpAuthMethodId(initialize, {}));
    expect(Exit.isFailure(exit)).toBe(true);
  });
});
