import { readdir, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { spawnProcess } from "@synara/shared/processRuntime";
import { teardownChildProcessTree } from "../../apps/server/src/platform/supervisedProcessTeardown.ts";
import type { NativeArmTrace } from "./native-pair-types.ts";

const neutralItems = new Set([
  "agent_message",
  "reasoning",
  "plan",
  "plan_update",
  "todo_list",
  "error",
]);
const otherTools = new Set([
  "command_execution",
  "file_change",
  "web_search",
  "collab_tool_call",
  "dynamic_tool_call",
]);
const statuses = new Set(["in_progress", "completed", "failed", "cancelled", "denied", "declined"]);

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toolLabel(item: Record<string, unknown>): string | undefined {
  if (item.type === "mcp_tool_call") {
    if (item.server === "cua_repl" && item.tool === "js") return "cua_repl.js";
    if (item.server === "node_repl" && item.tool === "js") return "node_repl.js";
    return "other_mcp_tool";
  }
  if (typeof item.type === "string") {
    if (neutralItems.has(item.type)) return undefined;
    if (otherTools.has(item.type)) return item.type;
  }
  // An unrecognized item cannot establish exclusive use of the selected route.
  return "unknown_tool";
}

function sumTokens(total: number | null, count: unknown): number | null {
  if (total === null || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
    return null;
  const sum = total + count;
  return Number.isSafeInteger(sum) ? sum : null;
}

export async function runInstalledTrial(options: {
  cli: string;
  workspace: string;
  model: string;
  effort: string;
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<NativeArmTrace> {
  const trace: NativeArmTrace = {
    terminal: "incomplete",
    dispatchToTerminalObservationMs: null,
    providerWallMs: null,
    turns: null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    approvalRequestsObserved: null,
    events: [],
    issues: [],
  };
  const issue = (message: string) => {
    if (!trace.issues.includes(message)) trace.issues.push(message);
  };
  const interruption = "The installed CLI trial was interrupted.";
  let child;
  try {
    options.signal?.throwIfAborted();
    const workspace = await stat(options.workspace);
    if (
      !workspace.isDirectory() ||
      (workspace.mode & 0o077) !== 0 ||
      (await readdir(options.workspace)).length !== 0
    ) {
      issue("The installed CLI requires an empty, private trial workspace.");
      return trace;
    }
    if (
      !Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs <= 0 ||
      options.timeoutMs > 2_147_483_647
    ) {
      issue("Invalid installed CLI trial deadline.");
      return trace;
    }
    options.signal?.throwIfAborted();
    child = spawnProcess(
      options.cli,
      [
        "exec",
        "--ephemeral",
        "--json",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--model",
        options.model,
        "-c",
        `model_reasoning_effort=${JSON.stringify(options.effort)}`,
        "-C",
        options.workspace,
        "-",
      ],
      { cwd: options.workspace, ownProcessGroup: true, stdio: "pipe" },
    );
  } catch {
    if (options.signal?.aborted) {
      trace.terminal = "interrupted";
      issue(interruption);
    } else {
      issue("The installed CLI or its trial workspace was unavailable.");
    }
    return trace;
  }

  let dispatchedAt: number | null = null;
  let start: number | null = null;
  let openTurn = false;
  let terminalCount = 0;
  let ambiguousWall = false;
  let ambiguousTotal = false;
  let failedTurn = false;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line: string) => {
    const now = performance.now();
    let event: Record<string, unknown>;
    try {
      event = record(JSON.parse(line));
    } catch {
      ambiguousWall = true;
      issue("The installed CLI emitted malformed JSONL.");
      return;
    }
    if (event.type === "turn.started") {
      if (openTurn) {
        ambiguousTotal = true;
        issue("A new provider turn started before the previous turn ended.");
      }
      openTurn = true;
      start ??= now;
      trace.turns = (trace.turns ?? 0) + 1;
    }
    if (event.type === "approval.requested") {
      trace.approvalRequestsObserved = (trace.approvalRequestsObserved ?? 0) + 1;
    }
    if (event.type === "thread.started" && start === null) return;
    // Keep only sanitized fields while the first turn's clock origin is unknown.
    // The final pass converts receipt times, including setup events, to offsets.
    const ms = now;
    if (event.type === "turn.completed" || event.type === "turn.failed") {
      if (!openTurn) {
        ambiguousWall = true;
        if (terminalCount > 0) ambiguousTotal = true;
        issue("A provider terminal event had no matching turn start.");
      }
      openTurn = false;
      failedTurn ||= event.type === "turn.failed";
      trace.providerWallMs = start === null ? null : Math.round(now - start);
      if (dispatchedAt !== null)
        trace.dispatchToTerminalObservationMs = Math.round(now - dispatchedAt);
      const usage = record(event.usage);
      const first = terminalCount++ === 0;
      trace.inputTokens = sumTokens(first ? 0 : trace.inputTokens, usage.input_tokens);
      trace.cachedInputTokens = sumTokens(
        first ? 0 : trace.cachedInputTokens,
        usage.cached_input_tokens,
      );
      trace.outputTokens = sumTokens(first ? 0 : trace.outputTokens, usage.output_tokens);
    }
    if (
      event.type === "item.started" ||
      event.type === "item.updated" ||
      event.type === "item.completed"
    ) {
      const item = record(event.item);
      const tool = toolLabel(item);
      if (tool && !openTurn) issue("The installed CLI used a tool outside an observed turn.");
      const status = item.error || record(item.result).isError === true ? "failed" : item.status;
      trace.events.push({
        ms,
        kind: tool ? event.type.replace("item.", "tool.") : event.type,
        ...(tool ? { tool } : {}),
        ...(typeof status === "string" && statuses.has(status) ? { status } : {}),
      });
    } else if (
      event.type === "turn.started" ||
      event.type === "turn.completed" ||
      event.type === "turn.failed" ||
      event.type === "error" ||
      event.type === "approval.requested"
    ) {
      trace.events.push({ ms, kind: event.type });
    } else {
      trace.events.push({ ms, kind: "unknown" });
      issue("The installed CLI emitted an unrecognized event.");
    }
  });

  type Outcome = "exited" | "process_error" | "timeout" | "interrupted";
  let onAbort: () => void;
  let timer: ReturnType<typeof setTimeout>;
  const outcome = await new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), options.timeoutMs);
    child.once("error", () => resolve("process_error"));
    child.stdin.once("error", () => resolve("process_error"));
    lines.once("error", () => resolve("process_error"));
    child.once("close", (code) => resolve(code === 0 ? "exited" : "process_error"));
    child.stderr.resume();
    onAbort = () => resolve("interrupted");
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    else {
      dispatchedAt = performance.now();
      child.stdin.end(options.prompt);
    }
  });
  options.signal?.removeEventListener("abort", onAbort!);
  clearTimeout(timer!);
  lines.close();

  if (outcome !== "exited") {
    trace.terminal = outcome;
    issue(
      {
        interrupted: interruption,
        timeout: "The installed CLI exceeded the trial deadline.",
        process_error: "The installed CLI process failed.",
      }[outcome],
    );
    if (child.pid !== undefined) {
      try {
        const result = await teardownChildProcessTree(child);
        if (!result.capturedBeforeRootExit)
          issue("Descendant cleanup could not be verified before process exit.");
      } catch {
        issue("Installed CLI process tree cleanup could not be verified.");
      }
    }
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  } else if (failedTurn) {
    trace.terminal = "failed";
  } else if (terminalCount > 0 && !openTurn) {
    trace.terminal = "completed";
  }

  if (trace.turns === null || openTurn) issue("The installed CLI turn stream was incomplete.");
  if (start === null) trace.events.length = 0;
  else for (const event of trace.events) event.ms = Math.round(event.ms - start);
  if (openTurn || ambiguousWall) trace.providerWallMs = null;
  if (trace.turns !== 1 || terminalCount !== 1 || trace.providerWallMs === null)
    trace.dispatchToTerminalObservationMs = null;
  if (ambiguousTotal || (openTurn && outcome !== "interrupted")) {
    trace.inputTokens = trace.cachedInputTokens = trace.outputTokens = null;
  } else if (openTurn && terminalCount > 0) {
    issue("Token counts cover only provider usage reported before interruption.");
  }
  return trace;
}
