import type { Part } from "@opencode-ai/sdk/v2";

export type OpenCodeToolPart = Extract<Part, { type: "tool" }>;

export interface OpenCodeBackgroundTaskStart {
  readonly taskId: string;
  readonly childSessionId: string | null;
  readonly description: string | undefined;
  readonly subagentType: string | undefined;
  readonly source: "native-task" | "delegate-plugin";
}

export interface OpenCodeBackgroundTaskSettlement {
  readonly taskId: string;
  readonly status: "completed" | "failed";
  readonly summary: string | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function toolOutputText(part: OpenCodeToolPart): string | undefined {
  const state = asRecord(part.state);
  return nonEmptyString(state?.output);
}

const DELEGATION_STARTED_REGEX = /^\s*Delegation started:\s*([A-Za-z0-9_.:-]{1,120})\s*$/m;
const DELEGATION_DESCRIPTION_MAX_LENGTH = 120;

function firstLine(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const line = value.split("\n", 1)[0]?.trim();
  if (!line) {
    return undefined;
  }
  return line.length > DELEGATION_DESCRIPTION_MAX_LENGTH
    ? line.slice(0, DELEGATION_DESCRIPTION_MAX_LENGTH)
    : line;
}

const BACKGROUND_TASK_STATES = new Set([
  "running",
  "pending",
  "queued",
  "background",
  "in_progress",
  "in-progress",
]);

const MARKER_OUTPUT_MAX_LENGTH = 4_000;
const DELEGATION_LINE_REGEX = /^Delegation started:\s*([A-Za-z0-9_.:-]{1,120})$/;
const TASK_TAG_LINE_REGEX = /^<task\b([^>]*)>[\s\S]*$/;

function singleLineOutput(text: string | undefined): string | undefined {
  if (text === undefined || text.length > MARKER_OUTPUT_MAX_LENGTH) {
    return undefined;
  }
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length === 1 ? lines[0] : undefined;
}

function standaloneTaskTag(line: string): { readonly id: string } | undefined {
  const attributes = TASK_TAG_LINE_REGEX.exec(line)?.[1];
  if (attributes === undefined) {
    return undefined;
  }
  TAG_ID_REGEX.lastIndex = 0;
  TAG_STATE_REGEX.lastIndex = 0;
  const id = TAG_ID_REGEX.exec(attributes)?.[1];
  const state = TAG_STATE_REGEX.exec(attributes)?.[1]?.toLowerCase();
  return id !== undefined && state !== undefined && BACKGROUND_TASK_STATES.has(state)
    ? { id }
    : undefined;
}

function taskTag(text: string): { readonly id?: string; readonly state?: string } | undefined {
  TASK_TAG_REGEX.lastIndex = 0;
  const match = TASK_TAG_REGEX.exec(text);
  if (!match) {
    return undefined;
  }
  const attributes = match[1] ?? "";
  TAG_ID_REGEX.lastIndex = 0;
  TAG_STATE_REGEX.lastIndex = 0;
  const id = TAG_ID_REGEX.exec(attributes)?.[1];
  const state = TAG_STATE_REGEX.exec(attributes)?.[1]?.toLowerCase();
  return {
    ...(id !== undefined ? { id } : {}),
    ...(state !== undefined ? { state } : {}),
  };
}

export interface OpenCodeToolResultStartInput {
  readonly tool?: string | undefined;
  readonly input?: Record<string, unknown> | undefined;
  readonly structured?: Record<string, unknown> | undefined;
  readonly outputText?: string | undefined;
  readonly title?: string | undefined;
}

export function detectOpenCodeBackgroundTaskStartFromToolResult(
  result: OpenCodeToolResultStartInput,
): OpenCodeBackgroundTaskStart | null {
  const toolName = result.tool?.trim().toLowerCase();
  const input = result.input;

  if (toolName === undefined) {
    // Only a marker that is the result's whole line counts, so a tool that greps docs cannot fabricate work; the id is a row key only.
    const line = singleLineOutput(result.outputText);
    if (line === undefined) {
      return null;
    }
    const tagged = standaloneTaskTag(line);
    if (tagged !== undefined) {
      return {
        taskId: tagged.id,
        childSessionId: null,
        description: undefined,
        subagentType: undefined,
        source: "native-task",
      };
    }
    const delegationId = DELEGATION_LINE_REGEX.exec(line)?.[1];
    return delegationId === undefined
      ? null
      : {
          taskId: delegationId,
          childSessionId: null,
          description: undefined,
          subagentType: undefined,
          source: "delegate-plugin",
        };
  }

  if (toolName === "task" || toolName === "subagent") {
    const structured = result.structured;
    const tag = result.outputText !== undefined ? taskTag(result.outputText) : undefined;
    const childSessionId =
      nonEmptyString(structured?.sessionID) ??
      nonEmptyString(structured?.sessionId) ??
      nonEmptyString(structured?.session_id);
    const status = (nonEmptyString(structured?.status) ?? tag?.state)?.toLowerCase();
    const background =
      structured?.background === true ||
      (status !== undefined && BACKGROUND_TASK_STATES.has(status));
    if (!background) {
      return null;
    }
    const taskId = nonEmptyString(structured?.jobId) ?? childSessionId ?? tag?.id ?? undefined;
    if (taskId === undefined) {
      return null;
    }
    return {
      taskId,
      childSessionId: childSessionId ?? null,
      description:
        nonEmptyString(structured?.description) ??
        nonEmptyString(result.title) ??
        nonEmptyString(input?.description),
      subagentType:
        nonEmptyString(input?.subagent_type) ??
        nonEmptyString(input?.agent) ??
        nonEmptyString(structured?.agent),
      source: "native-task",
    };
  }

  if (toolName === "delegate") {
    const delegationId = result.outputText?.match(DELEGATION_STARTED_REGEX)?.[1];
    if (!delegationId) {
      return null;
    }
    return {
      taskId: delegationId,
      childSessionId: null,
      description: firstLine(nonEmptyString(input?.prompt)),
      subagentType: nonEmptyString(input?.agent),
      source: "delegate-plugin",
    };
  }

  return null;
}

export function detectOpenCodeBackgroundTaskStart(
  part: OpenCodeToolPart,
): OpenCodeBackgroundTaskStart | null {
  const state = asRecord(part.state);
  if (state?.status !== "completed" && state?.status !== "running") {
    return null;
  }
  const toolName = typeof part.tool === "string" ? part.tool.trim().toLowerCase() : "";
  const input = asRecord(state.input);

  if (toolName === "task" || toolName === "subagent") {
    const metadata = asRecord(state.metadata) ?? asRecord(part.metadata);
    const outputText = toolOutputText(part);
    const tag = outputText !== undefined ? taskTag(outputText) : undefined;
    const childSessionId =
      nonEmptyString(metadata?.sessionId) ?? nonEmptyString(metadata?.sessionID);
    if (!childSessionId && tag?.id === undefined) {
      return null;
    }
    // Only the task tag's open state proves the child outlived its call; a foreground subagent's part is also running.
    const background =
      metadata?.background === true
        ? true
        : metadata?.background === false
          ? false
          : tag?.state !== undefined && BACKGROUND_TASK_STATES.has(tag.state);
    if (!background) {
      return null;
    }
    const taskId = nonEmptyString(metadata?.jobId) ?? childSessionId ?? tag?.id ?? undefined;
    if (taskId === undefined) {
      return null;
    }
    return {
      taskId,
      childSessionId: childSessionId ?? null,
      description:
        nonEmptyString(state?.title) ??
        nonEmptyString(metadata?.description) ??
        nonEmptyString(input?.description),
      subagentType: nonEmptyString(input?.subagent_type) ?? nonEmptyString(input?.agent),
      source: "native-task",
    };
  }

  if (toolName === "delegate") {
    const delegationId = DELEGATION_STARTED_REGEX.exec(toolOutputText(part) ?? "")?.[1];
    if (!delegationId) {
      return null;
    }
    return {
      taskId: delegationId,
      childSessionId: null,
      description: firstLine(nonEmptyString(input?.prompt)),
      subagentType: nonEmptyString(input?.agent),
      source: "delegate-plugin",
    };
  }

  return null;
}

export interface OpenCodeBackgroundShellStart {
  readonly taskId: string;
  readonly command: string;
}

const BACKGROUND_SHELL_NOTICE =
  /^Command moved to the background \(shell ID: ([A-Za-z0-9_.:-]+)\)\./i;

function backgroundShellResult(
  input: Record<string, unknown> | undefined,
  metadata: Record<string, unknown> | undefined,
  output: string,
): OpenCodeBackgroundShellStart | null {
  const notice = BACKGROUND_SHELL_NOTICE.exec(output.trimStart());
  const status = nonEmptyString(metadata?.status)?.toLowerCase();
  if (
    typeof metadata?.exit === "number" ||
    (status !== "running" && !(status === undefined && (metadata?.background === true || notice)))
  ) {
    return null;
  }

  const taskId =
    nonEmptyString(metadata?.shellID) ?? nonEmptyString(metadata?.shellId) ?? notice?.[1];
  const command = nonEmptyString(input?.command) ?? nonEmptyString(metadata?.command);
  return taskId && command ? { taskId, command } : null;
}

function isOpenCodeShellTool(name: string | undefined) {
  const normalized = name?.trim().toLowerCase();
  return normalized === "bash" || normalized === "shell";
}

export function detectOpenCodeBackgroundShell(
  part: OpenCodeToolPart,
): OpenCodeBackgroundShellStart | null {
  if (!isOpenCodeShellTool(part.tool) || part.state.status !== "completed") {
    return null;
  }
  return backgroundShellResult(part.state.input, part.state.metadata, part.state.output);
}

export interface OpenCodeToolResultShellInput {
  readonly tool?: string | undefined;
  readonly input?: Record<string, unknown> | undefined;
  readonly structured?: Record<string, unknown> | undefined;
  readonly outputText?: string | undefined;
}

export function detectOpenCodeBackgroundShellFromToolResult(
  result: OpenCodeToolResultShellInput,
): OpenCodeBackgroundShellStart | null {
  return isOpenCodeShellTool(result.tool)
    ? backgroundShellResult(result.input, result.structured, result.outputText ?? "")
    : null;
}

const TASK_TAG_REGEX = /<task\b([^>]*)>/gi;
const TAG_ID_REGEX = /\bid\s*=\s*"([^"]+)"/i;
const TAG_STATE_REGEX = /\bstate\s*=\s*"([^"]+)"/i;
const SUMMARY_REGEX = /<summary>([\s\S]*?)(?:<\/summary>|$)/i;
const TASK_NOTIFICATION_REGEX = /<task-notification>([\s\S]*?)(?:<\/task-notification>|$)/i;
const DELEGATION_ID_REGEX = /(?:delegation[_ ]?id|\bid)\s*[:=]?\s*"?'?([A-Za-z0-9_.:-]+)/i;
const NOTIFICATION_FAILED_REGEX = /(error|fail|timeout|cancel)/i;

function detectNativeSettlement(text: string): OpenCodeBackgroundTaskSettlement | null {
  TASK_TAG_REGEX.lastIndex = 0;
  for (const match of text.matchAll(TASK_TAG_REGEX)) {
    const attributes = match[1] ?? "";
    const taskId = TAG_ID_REGEX.exec(attributes)?.[1];
    const state = TAG_STATE_REGEX.exec(attributes)?.[1]?.toLowerCase();
    if (!taskId || (state !== "completed" && state !== "error" && state !== "failed")) {
      continue;
    }
    const summary = SUMMARY_REGEX.exec(text.slice((match.index ?? 0) + match[0].length))?.[1];
    return {
      taskId,
      status: state === "completed" ? "completed" : "failed",
      summary: nonEmptyString(summary),
    };
  }
  return null;
}

function detectPluginSettlement(text: string): OpenCodeBackgroundTaskSettlement | null {
  const body = TASK_NOTIFICATION_REGEX.exec(text)?.[1];
  if (body === undefined) {
    return null;
  }
  const taskId = DELEGATION_ID_REGEX.exec(body)?.[1];
  if (!taskId) {
    return null;
  }
  const status = NOTIFICATION_FAILED_REGEX.test(body) ? "failed" : "completed";
  return { taskId, status, summary: undefined };
}

export function detectOpenCodeBackgroundTaskSettlement(
  text: string,
): OpenCodeBackgroundTaskSettlement | null {
  return detectNativeSettlement(text) ?? detectPluginSettlement(text);
}
