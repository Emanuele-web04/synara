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

const DELEGATION_STARTED_REGEX = /Delegation started:\s*([A-Za-z0-9_.:-]+)/;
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

// A subagent tool result that keeps the child running after the launching call
// returns. OpenCode reports the background hand-off in the tool metadata, in the
// result's structured state, or only in the `<task state="running">` tag its
// output carries, depending on the protocol version.
const BACKGROUND_TASK_STATES = new Set([
  "running",
  "pending",
  "queued",
  "background",
  "in_progress",
  "in-progress",
]);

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
  // Absent when the result arrived without its launching call (a resubscribed
  // stream, or a launch that began before this turn's cache): only the result's
  // own explicit markers are trusted then.
  readonly tool?: string | undefined;
  readonly input?: Record<string, unknown> | undefined;
  readonly structured?: Record<string, unknown> | undefined;
  readonly outputText?: string | undefined;
  readonly title?: string | undefined;
}

/**
 * A background subagent launch as a single tool result reports it. The legacy
 * `session.next.tool.*` event stream carries no tool parts, so the launch has to
 * be read from the same markers the part path uses: the structured result, or
 * the task tag in the output.
 */
export function detectOpenCodeBackgroundTaskStartFromToolResult(
  result: OpenCodeToolResultStartInput,
): OpenCodeBackgroundTaskStart | null {
  const toolName = result.tool?.trim().toLowerCase();
  const input = result.input;

  if (toolName === undefined) {
    // No cached call to name the tool: require a marker only a subagent launch
    // writes, never a bare structured session id that any tool could report.
    const tag = result.outputText !== undefined ? taskTag(result.outputText) : undefined;
    if (tag?.id !== undefined && tag.state !== undefined && BACKGROUND_TASK_STATES.has(tag.state)) {
      return {
        taskId: tag.id,
        childSessionId: tag.id,
        description: undefined,
        subagentType: undefined,
        source: "native-task",
      };
    }
    const delegationId = result.outputText?.match(DELEGATION_STARTED_REGEX)?.[1];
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
      nonEmptyString(structured?.session_id) ??
      tag?.id;
    if (!childSessionId) {
      return null;
    }
    const status = (nonEmptyString(structured?.status) ?? tag?.state)?.toLowerCase();
    const background =
      structured?.background === true ||
      (status !== undefined && BACKGROUND_TASK_STATES.has(status));
    if (!background) {
      return null;
    }
    const taskId = nonEmptyString(structured?.jobId) ?? childSessionId;
    return {
      taskId,
      childSessionId,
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
  // A call that is still running can already own a backgrounded child: the
  // launcher returns as soon as the child starts, so waiting for the terminal
  // state keeps live work invisible while it runs.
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
      nonEmptyString(metadata?.sessionId) ?? nonEmptyString(metadata?.sessionID) ?? tag?.id;
    if (!childSessionId) {
      return null;
    }
    // An explicit flag wins; otherwise only the task tag's own open state proves
    // the child outlived its launching call. A foreground subagent's part is
    // also "running" while it works, so the part's status is not evidence.
    const background =
      metadata?.background === true
        ? true
        : metadata?.background === false
          ? false
          : tag?.state !== undefined && BACKGROUND_TASK_STATES.has(tag.state);
    if (!background) {
      return null;
    }
    const taskId = nonEmptyString(metadata?.jobId) ?? childSessionId;
    return {
      taskId,
      childSessionId,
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
  // A task-notification marks the end of a delegation; default to completed
  // unless the body reads as a failure.
  const status = NOTIFICATION_FAILED_REGEX.test(body) ? "failed" : "completed";
  return { taskId, status, summary: undefined };
}

export function detectOpenCodeBackgroundTaskSettlement(
  text: string,
): OpenCodeBackgroundTaskSettlement | null {
  return detectNativeSettlement(text) ?? detectPluginSettlement(text);
}
