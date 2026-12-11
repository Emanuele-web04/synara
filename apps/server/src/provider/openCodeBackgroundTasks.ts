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

// A named delegate tool's launch line, anchored to its own line so prose that
// quotes the marker is not mistaken for a launch.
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

const MARKER_OUTPUT_MAX_LENGTH = 4_000;
// A launch line is only evidence when it is a whole result on its own line.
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
    // No cached call to name the tool, so nothing ties this result to a subagent
    // launch. Only a marker that is the result's entire line counts: a tool that
    // greps provider docs or reads a launcher's source must not fabricate work.
    // The id is a row key here, never claimed as the child session: an id this
    // path cannot verify must not be able to absorb another child as its alias.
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
    // Only a field opencode names as the session is trusted as the child session.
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
    // As on the result path, a tag id keys the row but is never claimed as the
    // child session id, which only a metadata field can establish.
    const childSessionId =
      nonEmptyString(metadata?.sessionId) ?? nonEmptyString(metadata?.sessionID);
    if (!childSessionId && tag?.id === undefined) {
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
  readonly shellId: string | null;
  readonly command: string;
  readonly workdir: string | undefined;
  readonly pid: number | null;
  readonly logPath: string | null;
}

const BACKGROUND_SHELL_ID_REGEX = /shell ID:\s*([A-Za-z0-9_.:-]+)/i;
const BACKGROUND_SHELL_PID_REGEX = /^PID:\s*(\d+)\s*$/m;
const BACKGROUND_SHELL_LOG_REGEX = /Output is streaming to:\s*(\S+)/i;

function positiveInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

function backgroundShellFields(source: {
  readonly state: Record<string, unknown> | undefined;
  readonly stateStatus: string | undefined;
  readonly metadata: Record<string, unknown> | undefined;
  readonly toolInput: Record<string, unknown> | undefined;
  readonly output: string;
  readonly fallbackId: string;
  readonly toolResult?: boolean;
}): OpenCodeBackgroundShellStart | null {
  const { state, metadata, toolInput, output } = source;
  const shellId =
    nonEmptyString(metadata?.shellID) ??
    nonEmptyString(metadata?.shellId) ??
    nonEmptyString(state?.shellID) ??
    BACKGROUND_SHELL_ID_REGEX.exec(output)?.[1] ??
    null;
  const status = nonEmptyString(metadata?.status)?.toLowerCase();
  const movedToBackground = /command moved to the background/i.test(output);
  const background =
    toolInput?.background === true ||
    metadata?.background === true ||
    movedToBackground ||
    (status === "running" &&
      shellId !== null &&
      (source.toolResult === true || source.stateStatus === "completed"));
  if (!background) {
    return null;
  }
  const command =
    nonEmptyString(toolInput?.command) ??
    nonEmptyString(state?.command) ??
    nonEmptyString(metadata?.command);
  if (!command) {
    return null;
  }
  const pid =
    positiveInteger(metadata?.pid) ??
    positiveInteger(metadata?.processId) ??
    positiveInteger((BACKGROUND_SHELL_PID_REGEX.exec(output) ?? [])[1]);
  const logPath =
    nonEmptyString(metadata?.logPath) ??
    nonEmptyString((BACKGROUND_SHELL_LOG_REGEX.exec(output) ?? [])[1]) ??
    null;
  return {
    taskId: shellId ?? source.fallbackId,
    shellId,
    command,
    workdir: nonEmptyString(toolInput?.workdir),
    pid,
    logPath,
  };
}

/** A `bash` tool result that handed a still-running process to OpenCode's shell. */
export function detectOpenCodeBackgroundShell(
  part: OpenCodeToolPart,
): OpenCodeBackgroundShellStart | null {
  const toolName = part.tool.trim().toLowerCase();
  if (toolName !== "bash" && toolName !== "shell") {
    return null;
  }
  const state = asRecord(part.state);
  return backgroundShellFields({
    state,
    stateStatus: nonEmptyString(state?.status)?.toLowerCase(),
    metadata: asRecord(state?.metadata),
    toolInput: asRecord(state?.input),
    output: nonEmptyString(state?.output) ?? "",
    fallbackId: part.callID,
  });
}

export interface OpenCodeToolResultShellInput {
  readonly tool?: string | undefined;
  readonly input?: Record<string, unknown> | undefined;
  readonly structured?: Record<string, unknown> | undefined;
  readonly outputText?: string | undefined;
  readonly fallbackId: string;
}

/** The live `session.next.tool.*` result shape of the same background hand-off. */
export function detectOpenCodeBackgroundShellFromToolResult(
  result: OpenCodeToolResultShellInput,
): OpenCodeBackgroundShellStart | null {
  const toolName = result.tool?.trim().toLowerCase();
  if (toolName !== "bash" && toolName !== "shell") {
    return null;
  }
  return backgroundShellFields({
    state: undefined,
    stateStatus: undefined,
    metadata: result.structured,
    toolInput: result.input,
    output: result.outputText ?? "",
    fallbackId: result.fallbackId,
    toolResult: true,
  });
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
